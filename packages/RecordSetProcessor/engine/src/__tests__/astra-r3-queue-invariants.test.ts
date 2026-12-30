import { describe, expect, it, vi } from 'vitest';
import { QueueProcessRunDispatcher } from '../queue/QueueProcessRunDispatcher';
import { GenericProcessRunTracker } from '../trackers/GenericProcessRunTracker';
import {
    RecordProcessPauseRunServerOperation,
    RecordProcessCancelRunServerOperation,
    RecordProcessResumeRunServerOperation,
} from '../operations/RecordProcessControlOperations';
import { RunWithProcessRunLock } from '../queue/ProcessRunLock';
import type { IRecordProcessor, RecordProcessorContext, RecordRef, RecordResult } from '@memberjunction/record-set-processor-base';

interface StoredRow {
    ID: string;
    [k: string]: unknown;
}

/** Shared in-memory provider simulating MJ: Process Runs, Items, and Schedule States across independent dispatchers. */
function createInMemoryQueueProvider() {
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
            EntityInfo: {
                Fields: [{ Name: 'SourceType', EntityFieldValues: [{ Value: 'Queue' }, { Value: 'View' }, { Value: 'Array' }] }],
            },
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
                if (entityName === 'MJ: Process Schedule States') {
                    for (const [k, existing] of table.entries()) {
                        if (k !== state.ID && existing.RecordProcessID === state.RecordProcessID && existing.OccurrenceKey === state.OccurrenceKey) {
                            return false;
                        }
                    }
                }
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
                if (prop in target) return target[prop];
                return state[prop];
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

    const provider = {
        tables,
        async GetEntityObject(entityName: string) {
            return makeEntity(entityName);
        },
        async RunView(params: { EntityName: string; ExtraFilter?: string; ResultType?: string }) {
            const table = tables[params.EntityName] ?? new Map();
            const rows = Array.from(table.values()).filter((row) => {
                const filter = params.ExtraFilter ?? '';
                const runMatch = /ProcessRunID\s*=\s*'([^']+)'/.exec(filter);
                if (runMatch && row.ProcessRunID !== runMatch[1]) return false;
                const procMatch = /RecordProcessID\s*=\s*'([^']+)'/.exec(filter);
                if (procMatch && row.RecordProcessID !== procMatch[1]) return false;
                const occMatch = /OccurrenceKey\s*=\s*'([^']+)'/.exec(filter);
                if (occMatch && row.OccurrenceKey !== occMatch[1]) return false;
                if (filter.includes("Status IN ('Queued', 'Leased')")) {
                    if (row.Status !== 'Queued' && row.Status !== 'Leased') return false;
                }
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
    return provider;
}

describe('Astra R3 Queue & RSP invariants (H1, H2, H3, H4, H6, H16)', () => {
    const user = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Tester', Type: 'User', UserRoles: [] } as never;
    const entityId = '22222222-2222-4222-8222-222222222222';
    const processId = '33333333-3333-4333-8333-333333333333';

    it('H1: refuses to pause, resume, or drain an unmaterialized Pending run', async () => {
        const provider = createInMemoryQueueProvider();
        provider.tables['MJ: Process Runs'].set('run-pending', {
            ID: 'run-pending',
            RecordProcessID: processId,
            EntityID: entityId,
            ExecutionMode: 'Queue',
            Status: 'Pending',
            ControlIntent: 'None',
            ControlGeneration: 1,
            TotalItemCount: null,
            DryRun: false,
            ReservedCostUSD: 0,
            SettledCostUSD: 0,
        });
        provider.tables['MJ: Process Run Items'].set('item-1', {
            ID: 'item-1',
            ProcessRunID: 'run-pending',
            EntityID: entityId,
            RecordID: 'rec-1',
            Sequence: 1,
            Status: 'Queued',
            FencedGeneration: 1,
        });

        const pauseOp = new RecordProcessPauseRunServerOperation() as unknown as {
            InternalExecute: (i: { processRunID: string }, p: unknown, u: unknown) => Promise<{ status: string }>;
        };
        const resumeOp = new RecordProcessResumeRunServerOperation() as unknown as {
            InternalExecute: (i: { processRunID: string }, p: unknown, u: unknown) => Promise<{ status: string }>;
        };
        await pauseOp.InternalExecute({ processRunID: 'run-pending' }, provider, user);
        expect(provider.tables['MJ: Process Runs'].get('run-pending')?.Status).toBe('Pending');
        expect(provider.tables['MJ: Process Runs'].get('run-pending')?.ControlIntent).toBe('None');

        await resumeOp.InternalExecute({ processRunID: 'run-pending' }, provider, user);
        expect(provider.tables['MJ: Process Runs'].get('run-pending')?.Status).toBe('Pending');

        const processorSpy = vi.fn(async (): Promise<RecordResult> => ({ Status: 'Succeeded' }));
        const dispatcher = new QueueProcessRunDispatcher();
        const drained = await dispatcher.DrainRunItems({
            ProcessRunID: 'run-pending',
            WorkerID: 'w-1',
            Processor: { ProcessRecord: processorSpy },
            ProcessorContext: { ContextUser: user, Provider: provider as never },
            ContextUser: user,
            Provider: provider as never,
        });
        expect(drained.RunStatus).toBe('Pending');
        expect(processorSpy).not.toHaveBeenCalled();
    });

    it('H2: two independent dispatchers execute each queued item exactly once, and stale generation-1 worker is fenced out after pause/resume', async () => {
        const provider = createInMemoryQueueProvider();
        const proc = { ID: processId, EntityID: entityId, ScheduleMode: 'Cron', RunCostCapUSD: null } as never;
        const d1 = new QueueProcessRunDispatcher();
        const d2 = new QueueProcessRunDispatcher();

        const enq = await d1.EnqueueRun({
            Process: proc,
            RecordRefs: [{ EntityID: entityId, RecordID: 'rec-only' }],
            ContextUser: user,
            Provider: provider as never,
            NowUtc: new Date('2026-04-10T10:00:00Z'),
        });

        let executions = 0;
        const slowProcessor: IRecordProcessor = {
            async ProcessRecord(): Promise<RecordResult> {
                executions += 1;
                await new Promise((r) => setTimeout(r, 25));
                return { Status: 'Succeeded' };
            },
        };

        await Promise.all([
            d1.DrainRunItems({
                ProcessRunID: enq.ProcessRunID,
                WorkerID: 'worker-A',
                Processor: slowProcessor,
                ProcessorContext: { ContextUser: user, Provider: provider as never },
                ContextUser: user,
                Provider: provider as never,
            }),
            d2.DrainRunItems({
                ProcessRunID: enq.ProcessRunID,
                WorkerID: 'worker-B',
                Processor: slowProcessor,
                ProcessorContext: { ContextUser: user, Provider: provider as never },
                ContextUser: user,
                Provider: provider as never,
            }),
        ]);
        expect(executions).toBe(1);

        // Stale generation-1 lease fenced out after Pause (gen 2) + Resume (gen 3)
        const enq2 = await d1.EnqueueRun({
            Process: proc,
            RecordRefs: [{ EntityID: entityId, RecordID: 'rec-gen' }],
            ContextUser: user,
            Provider: provider as never,
            NowUtc: new Date('2026-04-11T10:00:00Z'),
        });
        let releaseWork!: () => void;
        const workStarted = new Promise<void>((res) => {
            const gate = new Promise<void>((r) => {
                releaseWork = r;
            });
            void d1.DrainRunItems({
                ProcessRunID: enq2.ProcessRunID,
                WorkerID: 'worker-stale',
                Processor: {
                    async ProcessRecord() {
                        res();
                        await gate;
                        return { Status: 'Succeeded', ResultPayload: { ActualCostUSD: 0.05 } };
                    },
                },
                ProcessorContext: { ContextUser: user, Provider: provider as never },
                ContextUser: user,
                Provider: provider as never,
            }).then((r) => {
                expect(r.ProcessedCount).toBe(0);
            });
        });
        await workStarted;
        // Advance run ControlGeneration (Pause -> Resume -> gen 3) while worker-stale holds gen-1 lease
        const runRow = provider.tables['MJ: Process Runs'].get(enq2.ProcessRunID)!;
        runRow.ControlGeneration = 3;
        releaseWork();
        await new Promise((r) => setTimeout(r, 30));
        expect(provider.tables['MJ: Process Runs'].get(enq2.ProcessRunID)?.ProcessedItems).toBe(0);
    });

    it('H3: zero cost cap blocks paid execution when EstimatedCostPerItemUSD is omitted, and preserves actual spend when overCap occurs', async () => {
        const provider = createInMemoryQueueProvider();
        const d = new QueueProcessRunDispatcher();
        const proc = { ID: processId, EntityID: entityId, ScheduleMode: 'Cron', RunCostCapUSD: 0 } as never;
        const enq = await d.EnqueueRun({
            Process: proc,
            RecordRefs: [{ EntityID: entityId, RecordID: 'rec-zero-cap' }],
            ContextUser: user,
            Provider: provider as never,
            NowUtc: new Date('2026-04-12T10:00:00Z'),
        });

        const paidSpy = vi.fn(async (): Promise<RecordResult> => ({
            Status: 'Succeeded',
            ResultPayload: { ActualCostUSD: 0.2 },
        }));

        const res = await d.DrainRunItems({
            ProcessRunID: enq.ProcessRunID,
            WorkerID: 'w-zero',
            Processor: { ProcessRecord: paidSpy },
            ProcessorContext: { ContextUser: user, Provider: provider as never },
            ContextUser: user,
            Provider: provider as never,
            // EstimatedCostPerItemUSD intentionally omitted!
        });

        expect(res.StoppedByCostCap).toBe(true);
        expect(paidSpy).not.toHaveBeenCalled();

        // Even if caller explicitly passes EstimatedCostPerItemUSD: 0 and processor illegitimately spends $0.20,
        // actual spend MUST be accounted in SettledCostUSD (never discarded as $0.00!)
        const resExplicit = await d.DrainRunItems({
            ProcessRunID: enq.ProcessRunID,
            WorkerID: 'w-explicit-zero',
            Processor: { ProcessRecord: paidSpy },
            ProcessorContext: { ContextUser: user, Provider: provider as never },
            ContextUser: user,
            Provider: provider as never,
            EstimatedCostPerItemUSD: 0,
        });
        expect(resExplicit.StoppedByCostCap).toBe(true);
        expect(Number(provider.tables['MJ: Process Runs'].get(enq.ProcessRunID)?.SettledCostUSD)).toBeCloseTo(0.2, 6);
    });

    it('H4: concurrent Cancel always wins over Completed finalization under shared RunWithProcessRunLock', async () => {
        const provider = createInMemoryQueueProvider();
        const d = new QueueProcessRunDispatcher();
        const proc = { ID: processId, EntityID: entityId, ScheduleMode: 'Cron', RunCostCapUSD: null } as never;
        const enq = await d.EnqueueRun({
            Process: proc,
            RecordRefs: [{ EntityID: entityId, RecordID: 'rec-cancel' }],
            ContextUser: user,
            Provider: provider as never,
            NowUtc: new Date('2026-04-13T10:00:00Z'),
        });

        const cancelOp = new RecordProcessCancelRunServerOperation() as unknown as {
            InternalExecute: (i: { processRunID: string }, p: unknown, u: unknown) => Promise<{ status: string }>;
        };
        const drainRes = await d.DrainRunItems({
            ProcessRunID: enq.ProcessRunID,
            WorkerID: 'w-cancel',
            Processor: {
                async ProcessRecord() {
                    await cancelOp.InternalExecute({ processRunID: enq.ProcessRunID }, provider, user);
                    return { Status: 'Succeeded' };
                },
            },
            ProcessorContext: { ContextUser: user, Provider: provider as never },
            ContextUser: user,
            Provider: provider as never,
        });
        expect(drainRes.RunStatus).toBe('Cancelled');
        expect(provider.tables['MJ: Process Runs'].get(enq.ProcessRunID)?.Status).toBe('Cancelled');
        // Verify RunWithProcessRunLock serializes cleanly
        await RunWithProcessRunLock(enq.ProcessRunID, provider as never, user, async () => {
            expect(provider.tables['MJ: Process Runs'].get(enq.ProcessRunID)?.ControlIntent).toBe('Cancel');
        });
    });

    it('H6: GenericProcessRunTracker rejects incompatible ExecutionMode, omitted DryRun, SourceType, and Configuration on resume', async () => {
        const provider = createInMemoryQueueProvider();
        provider.tables['MJ: Process Runs'].set('run-paused-queue', {
            ID: 'run-paused-queue',
            RecordProcessID: processId,
            EntityID: entityId,
            ExecutionMode: 'Queue',
            SourceType: 'Queue',
            SourceID: null,
            SourceFilter: null,
            Status: 'Paused',
            ControlIntent: 'Pause',
            ControlGeneration: 2,
            TotalItemCount: 5,
            DryRun: true,
            Configuration: null,
        });

        const tracker = new GenericProcessRunTracker();
        // Exact Astra R3 H6 reproduction: Queue run with DryRun=true, null Configuration; generic BeginRun with SourceType='View', new config, omitted DryRun
        await expect(
            tracker.BeginRun(
                {
                    ResumeProcessRunID: 'run-paused-queue',
                    RecordProcessID: processId,
                    EntityID: entityId,
                    TriggeredBy: 'Manual',
                    SourceType: 'View',
                    Configuration: { DigestTypeKey: 'sales.prospect' },
                },
                user,
                provider as never,
            ),
        ).rejects.toThrow(/ExecutionMode/i);

        // Even with ExecutionMode='Queue' and SourceType='Queue', omitted DryRun (effective false !== true) must fail!
        await expect(
            tracker.BeginRun(
                {
                    ResumeProcessRunID: 'run-paused-queue',
                    RecordProcessID: processId,
                    EntityID: entityId,
                    TriggeredBy: 'Manual',
                    ExecutionMode: 'Queue',
                    SourceType: 'Queue',
                },
                user,
                provider as never,
            ),
        ).rejects.toThrow(/DryRun/i);
    });

    it('H16: derives DryRun from persisted run header (overriding DryRun=false worker) and rejects DryRun=true worker on live run', async () => {
        const provider = createInMemoryQueueProvider();
        const d = new QueueProcessRunDispatcher();
        const proc = { ID: processId, EntityID: entityId, ScheduleMode: 'Cron', RunCostCapUSD: null } as never;

        // Enqueue preview run with DryRun=true
        const dryEnq = await d.EnqueueRun({
            Process: proc,
            RecordRefs: [{ EntityID: entityId, RecordID: 'rec-dry' }],
            ContextUser: user,
            Provider: provider as never,
            NowUtc: new Date('2026-04-14T10:00:00Z'),
            DryRun: true,
        });

        let observedDryRun: boolean | undefined;
        await d.DrainRunItems({
            ProcessRunID: dryEnq.ProcessRunID,
            WorkerID: 'w-ordinary',
            Processor: {
                async ProcessRecord(_ref: RecordRef, ctx: RecordProcessorContext): Promise<RecordResult> {
                    observedDryRun = ctx.DryRun;
                    return { Status: 'Succeeded', ResultPayload: { DryRun: ctx.DryRun, ActualCostUSD: 0 } };
                },
            },
            ProcessorContext: { ContextUser: user, Provider: provider as never, DryRun: false },
            ContextUser: user,
            Provider: provider as never,
        });
        expect(observedDryRun).toBe(true);

        // Live run (DryRun=false) rejects DryRun=true worker context
        const liveEnq = await d.EnqueueRun({
            Process: proc,
            RecordRefs: [{ EntityID: entityId, RecordID: 'rec-live' }],
            ContextUser: user,
            Provider: provider as never,
            NowUtc: new Date('2026-04-14T10:00:00Z'),
            DryRun: false,
        });
        await expect(
            d.DrainRunItems({
                ProcessRunID: liveEnq.ProcessRunID,
                WorkerID: 'w-preview-spoof',
                Processor: { async ProcessRecord() { return { Status: 'Succeeded' }; } },
                ProcessorContext: { ContextUser: user, Provider: provider as never, DryRun: true },
                ContextUser: user,
                Provider: provider as never,
            }),
        ).rejects.toThrow(/Incompatible worker context/i);
    });
});
