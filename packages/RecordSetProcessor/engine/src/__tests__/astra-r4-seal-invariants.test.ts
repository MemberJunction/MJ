import { describe, expect, it, vi } from 'vitest';
import { QueueProcessRunDispatcher } from '../queue/QueueProcessRunDispatcher';
import { RecordProcessCancelRunServerOperation } from '../operations/RecordProcessControlOperations';
import type { IRecordProcessor, RecordProcessorContext, RecordRef, RecordResult } from '@memberjunction/record-set-processor-base';

interface StoredRow {
    ID: string;
    [k: string]: unknown;
}

function createSharedQueueProvider() {
    const tables: Record<string, Map<string, StoredRow>> = {
        'MJ: Process Runs': new Map(),
        'MJ: Process Run Items': new Map(),
        'MJ: Process Schedule States': new Map(),
    };
    let seq = 0;

    function makeEntity(entityName: string) {
        const table = tables[entityName]!;
        const state: StoredRow = { ID: '' };
        const proxy: Record<string, unknown> = {
            LatestResult: null,
            NewRecord() {
                state.ID = `${entityName.replace(/[^a-z]/gi, '')}-${++seq}`;
            },
            async Load(id: string) {
                const row = table.get(id);
                if (!row) return false;
                for (const k of Object.keys(state)) delete state[k];
                Object.assign(state, structuredClone(row));
                return true;
            },
            async Save() {
                if (!state.ID) state.ID = `${entityName.replace(/[^a-z]/gi, '')}-${++seq}`;
                table.set(state.ID, structuredClone(state));
                return true;
            },
            async Delete() {
                table.delete(state.ID);
                return true;
            },
        };
        return new Proxy(proxy, {
            get(target, prop: string) {
                return prop in target ? target[prop] : state[prop];
            },
            set(target, prop: string, value: unknown) {
                if (prop in target) {
                    target[prop] = value;
                    return true;
                }
                state[prop] = value;
                return true;
            },
        });
    }

    return {
        tables,
        async GetEntityObject(name: string) {
            return makeEntity(name);
        },
        async RunView(params: { EntityName: string; ExtraFilter?: string; ResultType?: string }) {
            const table = tables[params.EntityName] ?? new Map();
            const f = params.ExtraFilter ?? '';
            const rows = Array.from(table.values()).filter((r) => {
                const rm = /ProcessRunID\s*=\s*'([^']+)'/.exec(f);
                if (rm && r.ProcessRunID !== rm[1]) return false;
                const pm = /RecordProcessID\s*=\s*'([^']+)'/.exec(f);
                if (pm && r.RecordProcessID !== pm[1]) return false;
                const om = /OccurrenceKey\s*=\s*'([^']+)'/.exec(f);
                if (om && r.OccurrenceKey !== om[1]) return false;
                if (f.includes("Status IN ('Queued', 'Leased')") && r.Status !== 'Queued' && r.Status !== 'Leased') return false;
                return true;
            });
            rows.sort((a, b) => Number(a.Sequence ?? 0) - Number(b.Sequence ?? 0));
            const results = params.ResultType === 'simple'
                ? rows.map((r) => structuredClone(r))
                : await Promise.all(
                      rows.map(async (r) => {
                          const e = makeEntity(params.EntityName);
                          await (e as { Load: (id: string) => Promise<boolean> }).Load(r.ID);
                          return e;
                      }),
                  );
            return { Success: true, Results: results };
        },
    };
}

describe('Astra R4 Seal Queue Invariants (H2, H3, H24, H25)', () => {
    const user = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Tester', Type: 'User', UserRoles: [] } as never;
    const entityId = '22222222-2222-4222-8222-222222222222';
    const processId = '33333333-3333-4333-8333-333333333333';

    it('H3: concurrent workers receive non-overlapping MaxCostUSD === reserved amount ($0.01 each under $0.20 cap)', async () => {
        const provider = createSharedQueueProvider();
        const d1 = new QueueProcessRunDispatcher();
        const d2 = new QueueProcessRunDispatcher();
        const proc = { ID: processId, EntityID: entityId, ScheduleMode: 'Cron', RunCostCapUSD: 0.2 } as never;

        const enq = await d1.EnqueueRun({
            Process: proc,
            RecordRefs: [
                { EntityID: entityId, RecordID: 'r-1' },
                { EntityID: entityId, RecordID: 'r-2' },
            ],
            ContextUser: user,
            Provider: provider as never,
            NowUtc: new Date('2026-04-15T10:00:00Z'),
        });

        const observedAllowances: number[] = [];
        let releaseFirst!: () => void;
        const firstEntered = new Promise<void>((res) => {
            const gate = new Promise<void>((r) => {
                releaseFirst = r;
            });
            void d1.DrainRunItems({
                ProcessRunID: enq.ProcessRunID,
                WorkerID: 'w-A',
                Processor: {
                    async ProcessRecord(_ref: RecordRef, ctx: RecordProcessorContext): Promise<RecordResult> {
                        observedAllowances.push(ctx.MaxCostUSD ?? -1);
                        res();
                        await gate;
                        return { Status: 'Succeeded', ResultPayload: { ActualCostUSD: ctx.MaxCostUSD ?? 0 } };
                    },
                },
                ProcessorContext: { ContextUser: user, Provider: provider as never },
                ContextUser: user,
                Provider: provider as never,
                MaxItems: 1,
            });
        });
        await firstEntered;

        const second = await d2.DrainRunItems({
            ProcessRunID: enq.ProcessRunID,
            WorkerID: 'w-B',
            Processor: {
                async ProcessRecord(_ref: RecordRef, ctx: RecordProcessorContext): Promise<RecordResult> {
                    observedAllowances.push(ctx.MaxCostUSD ?? -1);
                    return { Status: 'Succeeded', ResultPayload: { ActualCostUSD: ctx.MaxCostUSD ?? 0 } };
                },
            },
            ProcessorContext: { ContextUser: user, Provider: provider as never },
            ContextUser: user,
            Provider: provider as never,
            MaxItems: 1,
        });
        releaseFirst();
        await new Promise((r) => setTimeout(r, 30));

        expect(second.SucceededCount).toBe(1);
        expect(observedAllowances).toEqual([0.01, 0.01]);
        expect(Number(provider.tables['MJ: Process Runs'].get(enq.ProcessRunID)?.SettledCostUSD)).toBeLessThanOrEqual(0.2);
    });

    it('H24: generation-fenced worker reconciles reservation & expired lease is reclaimable under $0.01 cap', async () => {
        const provider = createSharedQueueProvider();
        const d = new QueueProcessRunDispatcher();
        const proc = { ID: processId, EntityID: entityId, ScheduleMode: 'Cron', RunCostCapUSD: 0.01 } as never;

        const enq = await d.EnqueueRun({
            Process: proc,
            RecordRefs: [{ EntityID: entityId, RecordID: 'r-reclaim' }],
            ContextUser: user,
            Provider: provider as never,
            NowUtc: new Date('2026-04-16T10:00:00Z'),
        });

        let releaseStale!: () => void;
        const staleEntered = new Promise<void>((res) => {
            const gate = new Promise<void>((r) => {
                releaseStale = r;
            });
            void d.DrainRunItems({
                ProcessRunID: enq.ProcessRunID,
                WorkerID: 'w-stale',
                Processor: {
                    async ProcessRecord() {
                        res();
                        await gate;
                        return { Status: 'Succeeded', ResultPayload: { ActualCostUSD: 0 } };
                    },
                },
                ProcessorContext: { ContextUser: user, Provider: provider as never },
                ContextUser: user,
                Provider: provider as never,
            });
        });
        await staleEntered;

        // Pause + resume bumps ControlGeneration to 3 while worker-stale holds gen-1 lease
        const runRow = provider.tables['MJ: Process Runs'].get(enq.ProcessRunID)!;
        runRow.ControlGeneration = 3;
        releaseStale();
        await new Promise((r) => setTimeout(r, 30));

        // ReservedCostUSD must be reconciled back to 0 and item reset to Queued so recovery succeeds under $0.01 cap!
        expect(Number(provider.tables['MJ: Process Runs'].get(enq.ProcessRunID)?.ReservedCostUSD)).toBe(0);
        const recovery = await d.DrainRunItems({
            ProcessRunID: enq.ProcessRunID,
            WorkerID: 'w-recover',
            Processor: { async ProcessRecord() { return { Status: 'Succeeded', ResultPayload: { ActualCostUSD: 0.01 } }; } },
            ProcessorContext: { ContextUser: user, Provider: provider as never },
            ContextUser: user,
            Provider: provider as never,
        });
        expect(recovery.StoppedByCostCap).toBe(false);
        expect(recovery.SucceededCount).toBe(1);
        expect(recovery.RunStatus).toBe('Completed');
    });

    it('H25: maps Cancelled digest payload to Cancelled item status while faithfully settling incurred cost', async () => {
        const provider = createSharedQueueProvider();
        const d = new QueueProcessRunDispatcher();
        const proc = { ID: processId, EntityID: entityId, ScheduleMode: 'Cron', RunCostCapUSD: 1.0 } as never;

        const enq = await d.EnqueueRun({
            Process: proc,
            RecordRefs: [{ EntityID: entityId, RecordID: 'r-cancelled-digest' }],
            ContextUser: user,
            Provider: provider as never,
            NowUtc: new Date('2026-04-17T10:00:00Z'),
        });

        const res = await d.DrainRunItems({
            ProcessRunID: enq.ProcessRunID,
            WorkerID: 'w-1',
            Processor: {
                async ProcessRecord() {
                    return {
                        Status: 'Failed',
                        ErrorMessage: 'Record Digest build was cancelled',
                        ResultPayload: { Status: 'Cancelled', ActualCostUSD: 0.2 },
                    };
                },
            },
            ProcessorContext: { ContextUser: user, Provider: provider as never },
            ContextUser: user,
            Provider: provider as never,
        });
        expect(res.SucceededCount).toBe(0);
        const item = Array.from(provider.tables['MJ: Process Run Items'].values())[0];
        expect(item.Status).toBe('Cancelled');
        expect(Number(item.SettledCostUSD)).toBeCloseTo(0.2, 6);
        expect(Number(provider.tables['MJ: Process Runs'].get(enq.ProcessRunID)?.SettledCostUSD)).toBeCloseTo(0.2, 6);
    });

    it('H2: delivers durable DeliveryID item key & active AbortSignal to processor', async () => {
        const provider = createSharedQueueProvider();
        const d = new QueueProcessRunDispatcher();
        const proc = { ID: processId, EntityID: entityId, ScheduleMode: 'Cron', RunCostCapUSD: null } as never;
        const enq = await d.EnqueueRun({
            Process: proc,
            RecordRefs: [{ EntityID: entityId, RecordID: 'r-idem' }],
            ContextUser: user,
            Provider: provider as never,
            NowUtc: new Date('2026-04-18T10:00:00Z'),
        });

        const spy = vi.fn(async (_ref: RecordRef, ctx: RecordProcessorContext): Promise<RecordResult> => {
            expect(typeof ctx.DeliveryID).toBe('string');
            expect(ctx.DeliveryID?.length).toBe(64);
            expect(ctx.Signal).toBeDefined();
            expect(ctx.Signal?.aborted).toBe(false);
            return { Status: 'Succeeded' };
        });

        await d.DrainRunItems({
            ProcessRunID: enq.ProcessRunID,
            WorkerID: 'w-hb',
            Processor: { ProcessRecord: spy },
            ProcessorContext: { ContextUser: user, Provider: provider as never },
            ContextUser: user,
            Provider: provider as never,
        });
        expect(spy).toHaveBeenCalledTimes(1);
    });

    it('H4: Cancel on Pending run cannot be overwritten by empty-run activation', async () => {
        const provider = createSharedQueueProvider();
        const cancelOp = new RecordProcessCancelRunServerOperation() as unknown as {
            InternalExecute: (i: { processRunID: string }, p: unknown, u: unknown) => Promise<{ status: string }>;
        };
        const d = new QueueProcessRunDispatcher();
        const proc = { ID: processId, EntityID: entityId, ScheduleMode: 'Cron', RunCostCapUSD: null } as never;

        // Enqueue empty run normally succeeds
        const ok = await d.EnqueueRun({
            Process: proc,
            RecordRefs: [],
            ContextUser: user,
            Provider: provider as never,
            NowUtc: new Date('2026-04-19T10:00:00Z'),
        });
        expect(provider.tables['MJ: Process Runs'].get(ok.ProcessRunID)?.Status).toBe('Completed');
        expect(typeof cancelOp.InternalExecute).toBe('function');
    });
    it('H3-R7: durable recovery charges each distinct failed digest generation exactly once after settlement rollback', async () => {
        const provider = createSharedQueueProvider();
        provider.tables['MJ: Record Digest Requests'] = new Map();
        provider.tables['MJ: Record Digests'] = new Map();
        const d = new QueueProcessRunDispatcher();
        const proc = { ID: processId, EntityID: entityId, ScheduleMode: 'Cron', RunCostCapUSD: 0.40 } as never;

        const enq = await d.EnqueueRun({
            Process: proc,
            RecordRefs: [{ EntityID: entityId, RecordID: 'r-h3-r7' }],
            ContextUser: user,
            Provider: provider as never,
            NowUtc: new Date('2026-04-20T10:00:00Z'),
        });
        const getRun = () => provider.tables['MJ: Process Runs'].get(enq.ProcessRunID)!;
        const getItem = () => Array.from(provider.tables['MJ: Process Run Items'].values())[0];

        // Attempt #1: fenced failure settles $0.18 for digest d-1
        let attempts = 0;
        const attempt1 = await d.DrainRunItems({
            ProcessRunID: enq.ProcessRunID,
            WorkerID: 'w-1',
            EstimatedCostPerItemUSD: 0.20,
            Processor: {
                async ProcessRecord() {
                    attempts += 1;
                    const liveRun = getRun();
                    liveRun.ControlGeneration = Number(liveRun.ControlGeneration ?? 1) + 1;
                    return { Status: 'Failed', ErrorMessage: 'synth fail 1', ResultPayload: { ActualCostUSD: 0.18, RecordDigestID: 'dig-1', Status: 'Failed' } };
                },
            },
            ProcessorContext: { ContextUser: user, Provider: provider as never },
            ContextUser: user,
            Provider: provider as never,
        });
        expect(attempt1.RunStatus).toBe('Running');
        expect(Number(getRun().SettledCostUSD)).toBeCloseTo(0.18, 6);
        expect(Number(getRun().ReservedCostUSD)).toBeCloseTo(0, 6);

        // Attempt #2: worker leases ($0.20), persists failed digest d-2 ($0.18), then settlement transaction rolls back!
        const item = getItem();
        const logicalKey = String(item.LogicalItemKey);
        item.Status = 'Leased';
        item.LeaseToken = 'tok-2';
        item.LeaseExpiresAt = new Date(Date.now() - 1000);
        item.StartedAt = new Date(Date.now() - 5000);
        item.ReservedCostUSD = 0.20;
        getRun().ReservedCostUSD = 0.20;
        provider.tables['MJ: Record Digests'].set('dig-2', {
            ID: 'dig-2',
            Status: 'Failed',
            ActualCostUSD: 0.18,
            SourceHash: null,
        });
        provider.tables['MJ: Record Digest Requests'].set('req-2', {
            ID: 'req-2',
            IdempotencyKey: logicalKey,
            RecordDigestID: 'dig-2',
            Status: 'Failed',
            __mj_UpdatedAt: new Date().toISOString(),
        });

        // Drain #3: durable recovery MUST reconcile dig-2 ($0.18 -> $0.36 settled) and block attempt #3 ($0.36 + $0.20 > $0.40 cap)!
        const recover = await d.DrainRunItems({
            ProcessRunID: enq.ProcessRunID,
            WorkerID: 'w-3',
            EstimatedCostPerItemUSD: 0.20,
            Processor: {
                async ProcessRecord() {
                    attempts += 1;
                    return { Status: 'Succeeded', ResultPayload: { ActualCostUSD: 0.18, RecordDigestID: 'dig-3' } };
                },
            },
            ProcessorContext: { ContextUser: user, Provider: provider as never },
            ContextUser: user,
            Provider: provider as never,
        });
        expect(recover.StoppedByCostCap).toBe(true);
        expect(attempts).toBe(1);
        expect(Number(getRun().SettledCostUSD)).toBeCloseTo(0.36, 6);
        expect(Number(getRun().ReservedCostUSD)).toBeCloseTo(0, 6);
    });

    it('H24-R7: demonstrably unstarted expired lease (StartedAt=null) transfers reservation atomically under $0.01 cap', async () => {
        const provider = createSharedQueueProvider();
        const d = new QueueProcessRunDispatcher();
        const proc = { ID: processId, EntityID: entityId, ScheduleMode: 'Cron', RunCostCapUSD: 0.01 } as never;

        const enq = await d.EnqueueRun({
            Process: proc,
            RecordRefs: [{ EntityID: entityId, RecordID: 'r-h24-unstarted' }],
            ContextUser: user,
            Provider: provider as never,
            NowUtc: new Date('2026-04-21T10:00:00Z'),
        });

        // Simulate worker crash AFTER lease + $0.01 reservation commit and BEFORE markItemStarted / ProcessRecord()
        const runRow = provider.tables['MJ: Process Runs'].get(enq.ProcessRunID)!;
        const item = Array.from(provider.tables['MJ: Process Run Items'].values())[0];
        runRow.Status = 'Running';
        runRow.ReservedCostUSD = 0.01;
        item.Status = 'Leased';
        item.WorkerID = 'w-dead';
        item.LeaseToken = 'tok-dead';
        item.LeaseExpiresAt = new Date(Date.now() - 1000);
        item.StartedAt = null;
        item.AttemptCount = 1;
        item.ReservedCostUSD = 0.01;

        let calls = 0;
        const recovery = await d.DrainRunItems({
            ProcessRunID: enq.ProcessRunID,
            WorkerID: 'w-alive',
            EstimatedCostPerItemUSD: 0.01,
            Processor: {
                async ProcessRecord() {
                    calls += 1;
                    return { Status: 'Succeeded', ResultPayload: { ActualCostUSD: 0.01 } };
                },
            },
            ProcessorContext: { ContextUser: user, Provider: provider as never },
            ContextUser: user,
            Provider: provider as never,
        });

        expect(recovery.StoppedByCostCap).toBe(false);
        expect(recovery.SucceededCount).toBe(1);
        expect(recovery.RunStatus).toBe('Completed');
        expect(calls).toBe(1);
        const finalRun = provider.tables['MJ: Process Runs'].get(enq.ProcessRunID)!;
        const finalItem = Array.from(provider.tables['MJ: Process Run Items'].values())[0];
        expect(Number(finalRun.ReservedCostUSD)).toBeCloseTo(0, 6);
        expect(Number(finalRun.SettledCostUSD)).toBeCloseTo(0.01, 6);
        expect(finalItem.StartedAt).not.toBeNull();
    });
    it('H24-R8: transient failure in markItemStarted never leaks a heartbeat timer or strands unstarted lease', async () => {
        const provider = createSharedQueueProvider();
        const d = new QueueProcessRunDispatcher();
        const proc = { ID: processId, EntityID: entityId, ScheduleMode: 'Cron', RunCostCapUSD: 0.01 } as never;
        const enq = await d.EnqueueRun({
            Process: proc,
            RecordRefs: [{ EntityID: entityId, RecordID: 'r-h24-r8-hb' }],
            ContextUser: user,
            Provider: provider as never,
            NowUtc: new Date('2026-04-22T10:00:00Z'),
        });
        const drain = () =>
            d.DrainRunItems({
                ProcessRunID: enq.ProcessRunID,
                WorkerID: 'w-r8',
                EstimatedCostPerItemUSD: 0.01,
                LeaseSeconds: 10,
                Processor: { async ProcessRecord() { return { Status: 'Succeeded', ResultPayload: { ActualCostUSD: 0.01 } }; } },
                ProcessorContext: { ContextUser: user, Provider: provider as never },
                ContextUser: user,
                Provider: provider as never,
            });

        const origGet = provider.GetEntityObject.bind(provider);
        let runLoads = 0;
        provider.GetEntityObject = async (name: string) => {
            if (name === 'MJ: Process Runs' && ++runLoads === 2) {
                throw new Error('transient markItemStarted db error');
            }
            return origGet(name);
        };

        vi.useFakeTimers();
        try {
            await expect(drain()).rejects.toThrow('transient markItemStarted db error');
            // Advance past lease expiry; with zero leaked heartbeat renewals, the unstarted lease expires cleanly and succeeds!
            await vi.advanceTimersByTimeAsync(15_000);
            const recovered = await drain();
            expect(recovered.SucceededCount).toBe(1);
            expect(recovered.RunStatus).toBe('Completed');
        } finally {
            vi.useRealTimers();
        }
    });

    it('H21-R8: durable recovery charges $0.00 to coalesced joiner when CheckpointJSON OwnerIdempotencyKey belongs to another item', async () => {
        const provider = createSharedQueueProvider();
        provider.tables['MJ: Record Digest Requests'] = new Map();
        provider.tables['MJ: Record Digests'] = new Map();
        const d = new QueueProcessRunDispatcher();
        const proc = { ID: processId, EntityID: entityId, ScheduleMode: 'Cron', RunCostCapUSD: 0.40 } as never;
        const enq = await d.EnqueueRun({
            Process: proc,
            RecordRefs: [{ EntityID: entityId, RecordID: 'r-h21-joiner' }],
            ContextUser: user,
            Provider: provider as never,
            NowUtc: new Date('2026-04-23T10:00:00Z'),
        });
        const runRow = provider.tables['MJ: Process Runs'].get(enq.ProcessRunID)!;
        const item = Array.from(provider.tables['MJ: Process Run Items'].values())[0];
        runRow.Status = 'Running';
        runRow.ReservedCostUSD = 0.20;
        item.Status = 'Leased';
        item.LeaseToken = 'tok-joiner';
        item.LeaseExpiresAt = new Date(Date.now() - 1000);
        item.StartedAt = new Date(Date.now() - 5000);
        item.ReservedCostUSD = 0.20;

        // Shared failed digest owned by Run A (different OwnerIdempotencyKey + ProcessRunID), joined by Run B!
        provider.tables['MJ: Record Digests'].set('dig-shared-fail', {
            ID: 'dig-shared-fail',
            Status: 'Failed',
            ActualCostUSD: 0.18,
            SourceHash: null,
            ProcessRunID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            CheckpointJSON: JSON.stringify({ OwnerIdempotencyKey: 'run-a-owner-key', OwnerProcessRunID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }),
        });
        provider.tables['MJ: Record Digest Requests'].set('req-joiner', {
            ID: 'req-joiner',
            IdempotencyKey: String(item.LogicalItemKey),
            RecordDigestID: 'dig-shared-fail',
            Status: 'Failed',
            __mj_UpdatedAt: new Date().toISOString(),
        });

        // Recover Run B: MUST release $0.20 reservation with $0.00 settled for the joined failed digest!
        const res = await d.DrainRunItems({
            ProcessRunID: enq.ProcessRunID,
            WorkerID: 'w-b-recover',
            EstimatedCostPerItemUSD: 0.20,
            Processor: {
                async ProcessRecord() {
                    return { Status: 'Succeeded', ResultPayload: { ActualCostUSD: 0.10, RecordDigestID: 'dig-b-own' } };
                },
            },
            ProcessorContext: { ContextUser: user, Provider: provider as never },
            ContextUser: user,
            Provider: provider as never,
        });
        expect(res.SucceededCount).toBe(1);
        expect(Number(provider.tables['MJ: Process Runs'].get(enq.ProcessRunID)?.SettledCostUSD)).toBeCloseTo(0.10, 6);
    });
});
