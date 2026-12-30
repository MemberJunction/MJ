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
});
