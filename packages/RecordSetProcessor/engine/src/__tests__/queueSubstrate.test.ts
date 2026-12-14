import { describe, expect, it, vi } from 'vitest';
import {
    IProcessRunTracker,
    IRecordProcessor,
    IRecordSetSource,
    ProcessCursor,
    RecordBatch,
    RecordProcessorContext,
    RecordProcessorRegistry,
    RecordProgressReport,
    RecordRef,
    RecordResult,
    RecordScopeResolution,
    SourceDescriptor,
} from '@memberjunction/record-set-processor-base';
import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RecordSetProcessor } from '../RecordSetProcessor.js';
import { RecordProcessExecutor } from '../RecordProcessExecutor.js';
import { GenericProcessRunTracker } from '../trackers/GenericProcessRunTracker.js';

const FAKE_USER = { ID: 'user-1', Name: 'Test' } as unknown as UserInfo;
const FAKE_PROVIDER = {
    EntityByID: () => ({ ID: 'ent-1', Name: 'MJ: Content Items' }),
    EntityByName: () => ({ ID: 'ent-1', Name: 'MJ: Content Items' }),
} as unknown as IMetadataProvider;

function makeNoOpTracker(): IProcessRunTracker {
    return {
        async BeginRun() { return { ProcessRunID: 'run-1' }; },
        async RecordResult() {},
        async Checkpoint() { return true; },
        async CompleteRun() {},
        async LoadResumeCursor() { return undefined; },
    };
}

function makeCapturingTracker(recorded: RecordResult[]): IProcessRunTracker {
    const inner = makeNoOpTracker();
    return {
        BeginRun: (meta, user, provider) => inner.BeginRun(meta, user, provider),
        async RecordResult(handle, rec, res, user, provider) {
            recorded.push(res);
            await inner.RecordResult(handle, rec, res, user, provider);
        },
        Checkpoint: (h, c, counts, u, p) => inner.Checkpoint(h, c, counts, u, p),
        CompleteRun: (h, s, u, p) => inner.CompleteRun(h, s, u, p),
        LoadResumeCursor: (h, u, p) => inner.LoadResumeCursor(h, u, p),
    };
}

describe('RecordSetProcessor S0–S2 & N4 substrate', () => {
    it('S0: never requests more than remaining MaxRecords from a claiming source', async () => {
        const requestedSizes: number[] = [];
        const allIds = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10'];
        let cursor = 0;
        let closed = false;

        const source: IRecordSetSource = {
            Describe(): SourceDescriptor {
                return { SourceType: 'Queue', EntityID: 'ent-1' };
            },
            async NextBatch(_cursor: ProcessCursor | undefined, batchSize: number): Promise<RecordBatch> {
                requestedSizes.push(batchSize);
                const slice = allIds.slice(cursor, cursor + batchSize);
                cursor += slice.length;
                return {
                    Records: slice.map((id) => ({ EntityID: 'ent-1', RecordID: id })),
                    NextCursor: cursor < allIds.length ? { Offset: cursor } : undefined,
                    Exhausted: cursor >= allIds.length,
                };
            },
            async Close(): Promise<void> {
                closed = true;
            },
        };

        const processor: IRecordProcessor = {
            async ProcessRecord(): Promise<RecordResult> {
                return { Status: 'Succeeded', AttemptCount: 1 };
            },
        };

        const result = await RecordSetProcessor.Instance.Process({
            Source: source,
            Processor: processor,
            Tracker: makeNoOpTracker(),
            BatchSize: 4,
            MaxRecords: 6,
            ContextUser: FAKE_USER,
            Provider: FAKE_PROVIDER,
        });

        expect(result.Processed).toBe(6);
        expect(requestedSizes).toEqual([4, 2]);
        expect(cursor).toBe(6);
        expect(closed).toBe(true);
    });

    it('S1: forwards per-record Signal, Attempt, MaxAttempts, DeliveryID, ReportProgress and copies DeliveryID onto RecordResult', async () => {
        const perRecordController = new AbortController();
        const progressEvents: RecordProgressReport[] = [];
        const observedContexts: Array<{
            Attempt?: number;
            MaxAttempts?: number;
            DeliveryID?: string;
            SignalAborted: boolean;
        }> = [];
        const recordedResults: RecordResult[] = [];
        let emitted = false;

        const source: IRecordSetSource = {
            Describe(): SourceDescriptor {
                return { SourceType: 'Queue', EntityID: 'ent-1' };
            },
            async NextBatch(): Promise<RecordBatch> {
                if (emitted) {
                    return { Records: [], Exhausted: true };
                }
                emitted = true;
                return {
                    Records: [
                        {
                            EntityID: 'ent-1',
                            RecordID: 'rec-1',
                            DeliveryID: 'del-99',
                            Attempt: 2,
                            MaxAttempts: 5,
                            Signal: perRecordController.signal,
                            ReportProgress: (report) => progressEvents.push(report),
                        },
                    ],
                    Exhausted: true,
                };
            },
        };

        const processor: IRecordProcessor = {
            async ProcessRecord(_record: RecordRef, context: RecordProcessorContext): Promise<RecordResult> {
                context.ReportProgress?.({ Message: 'halfway', Percent: 50 });
                perRecordController.abort(new Error('lease cancelled'));
                observedContexts.push({
                    Attempt: context.Attempt,
                    MaxAttempts: context.MaxAttempts,
                    DeliveryID: context.DeliveryID,
                    SignalAborted: context.Signal?.aborted === true,
                });
                return { Status: 'Failed', AttemptCount: 1, FailureKind: 'Transient', ErrorMessage: 'cancelled' };
            },
        };

        await RecordSetProcessor.Instance.Process({
            Source: source,
            Processor: processor,
            Tracker: makeCapturingTracker(recordedResults),
            BatchSize: 5,
            ContextUser: FAKE_USER,
            Provider: FAKE_PROVIDER,
        });

        expect(observedContexts).toEqual([
            { Attempt: 2, MaxAttempts: 5, DeliveryID: 'del-99', SignalAborted: true },
        ]);
        expect(progressEvents).toEqual([{ Message: 'halfway', Percent: 50 }]);
        expect(recordedResults).toHaveLength(1);
        expect(recordedResults[0].DeliveryID).toBe('del-99');
        expect(recordedResults[0].AttemptCount).toBe(2);
    });

    it('S1: calls source.Close() even when NextBatch throws', async () => {
        const closeSpy = vi.fn(async () => {});
        const source: IRecordSetSource = {
            Describe(): SourceDescriptor {
                return { SourceType: 'Queue', EntityID: 'ent-1' };
            },
            async NextBatch(): Promise<RecordBatch> {
                throw new Error('transport boom');
            },
            Close: closeSpy,
        };
        const processor: IRecordProcessor = {
            async ProcessRecord(): Promise<RecordResult> {
                return { Status: 'Succeeded', AttemptCount: 1 };
            },
        };

        const result = await RecordSetProcessor.Instance.Process({
            Source: source,
            Processor: processor,
            Tracker: makeNoOpTracker(),
            ContextUser: FAKE_USER,
            Provider: FAKE_PROVIDER,
        });
        expect(result.Status).toBe('Failed');
        expect(closeSpy).toHaveBeenCalledTimes(1);
    });

    it('S2: RecordProcessExecutor resolves registered Queue scope override and composes WrapTracker', async () => {
        const registry = RecordProcessorRegistry.Instance;
        const settled: string[] = [];
        let emitted = false;

        registry.RegisterScope('Queue', (ctx): RecordScopeResolution => ({
            Source: {
                Describe(): SourceDescriptor {
                    return { SourceType: 'Queue', EntityID: ctx.EntityID };
                },
                async NextBatch(): Promise<RecordBatch> {
                    if (emitted) {
                        return { Records: [], Exhausted: true };
                    }
                    emitted = true;
                    return {
                        Records: [{ EntityID: ctx.EntityID, RecordID: 'item-1', DeliveryID: 'del-1' }],
                        Exhausted: true,
                    };
                },
            },
            WrapTracker: (inner) => ({
                BeginRun: (meta, u, p) => inner.BeginRun(meta, u, p),
                async RecordResult(handle, rec, res, u, p) {
                    await inner.RecordResult(handle, rec, res, u, p);
                    settled.push(`${rec.RecordID}:${res.DeliveryID}:${res.Status}`);
                },
                Checkpoint: (h, c, counts, u, p) => inner.Checkpoint(h, c, counts, u, p),
                CompleteRun: (h, s, u, p) => inner.CompleteRun(h, s, u, p),
                LoadResumeCursor: (h, u, p) => inner.LoadResumeCursor(h, u, p),
            }),
        }));

        const workType = 'TestQueueSubstrateProc';
        registry.Register(workType, () => ({
            async ProcessRecord(): Promise<RecordResult> {
                return { Status: 'Succeeded', AttemptCount: 1 };
            },
        }));

        try {
            const executor = new RecordProcessExecutor();
            const fakeProcess = {
                ID: 'proc-1',
                Name: 'Queue Test Process',
                EntityID: 'ent-1',
                ScopeType: 'Filter',
                ScopeFilter: null,
                ScopeListID: null,
                ScopeViewID: null,
                ScopeQueryID: null,
                WorkType: workType,
                Configuration: '{}',
                BatchSize: 10,
                MaxConcurrency: 1,
                MaxRecords: 5,
                ErrorThresholdPercent: 50,
                SkipUnchanged: false,
                WatermarkStrategy: 'None',
                DryRun: false,
            };

            const result = await executor.Run(fakeProcess as never, {
                ContextUser: FAKE_USER,
                Provider: FAKE_PROVIDER,
                Tracker: makeNoOpTracker(),
                MaxRecords: 1,
                Scope: { Kind: 'queue', SubscriptionName: 'content.extract' },
            });

            expect(result.Processed).toBe(1);
            expect(result.Success).toBe(1);
            expect(settled).toEqual(['item-1:del-1:Succeeded']);
        } finally {
            registry.UnregisterScope('Queue');
            registry.Unregister(workType);
        }
    });

    it('S2: RecordProcessExecutor supports open custom runtime scope kinds via RecordProcessorRegistry without code changes', async () => {
        const registry = RecordProcessorRegistry.Instance;
        let emitted = false;
        registry.RegisterScope('stream', (ctx): RecordScopeResolution => ({
            Source: {
                Describe(): SourceDescriptor {
                    return { SourceType: 'Array', EntityID: ctx.EntityID };
                },
                async NextBatch(): Promise<RecordBatch> {
                    if (emitted) return { Records: [], Exhausted: true };
                    emitted = true;
                    return { Records: [{ EntityID: ctx.EntityID, RecordID: 's-1' }], Exhausted: true };
                },
            },
        }));
        const workType = 'TestCustomScopeProc';
        registry.Register(workType, () => ({
            async ProcessRecord(): Promise<RecordResult> { return { Status: 'Succeeded', AttemptCount: 1 }; },
        }));

        try {
            const result = await new RecordProcessExecutor().Run(
                { ID: 'p2', Name: 'Custom Scope', EntityID: 'ent-1', ScopeType: 'Filter', WorkType: workType, BatchSize: 5 } as never,
                {
                    ContextUser: FAKE_USER,
                    Provider: FAKE_PROVIDER,
                    Tracker: makeNoOpTracker(),
                    Scope: { Kind: 'stream', StreamName: 'audit-events' },
                },
            );
            expect(result.Processed).toBe(1);
            expect(result.Success).toBe(1);
        } finally {
            registry.UnregisterScope('stream');
            registry.Unregister(workType);
        }
    });

    it('GenericProcessRunTracker maps Queue SourceType safely on pre-S3 schemas and preserves DeliveryID in ResultPayload', async () => {
        const savedRun: Record<string, unknown> = {};
        const savedDetail: Record<string, unknown> = {};
        const provider = {
            EntityByName: () => ({ ID: 'ent-1' }),
            GetEntityObject: vi.fn(async (name: string) => {
                if (name === 'MJ: Process Runs') {
                    return Object.assign(savedRun, {
                        ID: 'run-1',
                        NewRecord: vi.fn(),
                        Save: vi.fn(async () => true),
                    });
                }
                return Object.assign(savedDetail, {
                    ID: 'det-1',
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => true),
                });
            }),
        } as unknown as IMetadataProvider;

        const tracker = new GenericProcessRunTracker();

        const handle = await tracker.BeginRun(
            {
                SourceType: 'Queue',
                TriggeredBy: 'Manual',
                EntityID: 'ent-1',
                BatchSize: 5,
            },
            FAKE_USER,
            provider,
        );
        expect(savedRun.SourceType).toBe('Array');

        await tracker.RecordResult(
            handle,
            { EntityID: 'ent-1', RecordID: 'rec-1', DeliveryID: 'del-abc' },
            { Status: 'Succeeded', AttemptCount: 1, DeliveryID: 'del-abc', ResultPayload: { Stage: 'Extract' } },
            FAKE_USER,
            provider,
        );
        expect(JSON.parse(savedDetail.ResultPayload as string)).toEqual({
            Stage: 'Extract',
            DeliveryID: 'del-abc',
        });
    });

    it('rejects DryRun on Queue scopes before claiming any queue delivery', async () => {
        const registry = RecordProcessorRegistry.Instance;
        const nextBatchSpy = vi.fn(async (): Promise<RecordBatch> => ({ Records: [], Exhausted: true }));
        registry.RegisterScope('Queue', (ctx): RecordScopeResolution => ({
            Source: {
                Describe(): SourceDescriptor {
                    return { SourceType: 'Queue', EntityID: ctx.EntityID };
                },
                NextBatch: nextBatchSpy,
            },
        }));
        const workType = 'TestQueueDryRunProc';
        registry.Register(workType, () => ({
            async ProcessRecord(): Promise<RecordResult> {
                return { Status: 'Succeeded', AttemptCount: 1 };
            },
        }));

        try {
            const executor = new RecordProcessExecutor();
            await expect(
                executor.Run(
                    { ID: 'p-dry', Name: 'Queue DryRun', EntityID: 'ent-1', ScopeType: 'Filter', WorkType: workType, BatchSize: 5 } as never,
                    {
                        ContextUser: FAKE_USER,
                        Provider: FAKE_PROVIDER,
                        Tracker: makeNoOpTracker(),
                        DryRun: true,
                        Scope: { Kind: 'queue', SubscriptionName: 'content.extract' },
                    },
                ),
            ).rejects.toThrow(/DryRun is not supported on Queue scopes/i);
            expect(nextBatchSpy).not.toHaveBeenCalled();
        } finally {
            registry.UnregisterScope('Queue');
            registry.Unregister(workType);
        }
    });

    it('settles per-record lease aborts immediately as Skipped without incrementing Error or tripping ErrorThresholdPercent', async () => {
        const recorded: RecordResult[] = [];
        const controllers = [new AbortController(), new AbortController(), new AbortController()];
        let emitted = false;

        const source: IRecordSetSource = {
            Describe(): SourceDescriptor {
                return { SourceType: 'Queue', EntityID: 'ent-1' };
            },
            async NextBatch(): Promise<RecordBatch> {
                if (emitted) return { Records: [], Exhausted: true };
                emitted = true;
                return {
                    Records: controllers.map((ctrl, i) => ({
                        EntityID: 'ent-1',
                        RecordID: `rec-${i}`,
                        DeliveryID: `del-${i}`,
                        Signal: ctrl.signal,
                    })),
                    Exhausted: true,
                };
            },
        };

        const processor: IRecordProcessor = {
            async ProcessRecord(rec: RecordRef): Promise<RecordResult> {
                if (rec.RecordID === 'rec-0') {
                    controllers[0].abort('Cancelled');
                    return { Status: 'Failed', AttemptCount: 1, FailureKind: 'Transient', ErrorMessage: 'cancelled' };
                }
                if (rec.RecordID === 'rec-1') {
                    controllers[1].abort('LeaseLost');
                    throw new Error('aborted on lease loss');
                }
                return { Status: 'Succeeded', AttemptCount: 1 };
            },
        };

        const result = await RecordSetProcessor.Instance.Process({
            Source: source,
            Processor: processor,
            Tracker: makeCapturingTracker(recorded),
            BatchSize: 5,
            ErrorThresholdPercent: 10, // Would trip if per-record aborts counted as Errors
            ContextUser: FAKE_USER,
            Provider: FAKE_PROVIDER,
        });

        expect(result.Status).toBe('Completed');
        expect(result.Error).toBe(0);
        expect(result.Skipped).toBe(2);
        expect(result.Success).toBe(1);
        expect(recorded.map((r) => ({ DeliveryID: r.DeliveryID, Status: r.Status }))).toEqual([
            { DeliveryID: 'del-0', Status: 'Skipped' },
            { DeliveryID: 'del-1', Status: 'Skipped' },
            { DeliveryID: 'del-2', Status: 'Succeeded' },
        ]);
    });

    it('batch path looks up results by DeliveryID before RecordID when duplicate RecordIDs share a batch', async () => {
        const recorded: RecordResult[] = [];
        let emitted = false;
        const source: IRecordSetSource = {
            Describe(): SourceDescriptor {
                return { SourceType: 'Queue', EntityID: 'ent-1' };
            },
            async NextBatch(): Promise<RecordBatch> {
                if (emitted) return { Records: [], Exhausted: true };
                emitted = true;
                return {
                    Records: [
                        { EntityID: 'ent-1', RecordID: 'same-rec', DeliveryID: 'del-A' },
                        { EntityID: 'ent-1', RecordID: 'same-rec', DeliveryID: 'del-B' },
                    ],
                    Exhausted: true,
                };
            },
        };
        const processor: IRecordProcessor = {
            async ProcessRecord(): Promise<RecordResult> {
                return { Status: 'Succeeded', AttemptCount: 1 };
            },
            async ProcessBatch(records: RecordRef[]): Promise<Map<string, RecordResult>> {
                const map = new Map<string, RecordResult>();
                for (const rec of records) {
                    map.set(rec.DeliveryID!, {
                        Status: rec.DeliveryID === 'del-A' ? 'Succeeded' : 'Failed',
                        AttemptCount: 1,
                        DeliveryID: rec.DeliveryID,
                        ErrorMessage: rec.DeliveryID === 'del-B' ? 'second failed' : undefined,
                    });
                }
                return map;
            },
        };

        await RecordSetProcessor.Instance.Process({
            Source: source,
            Processor: processor,
            Tracker: makeCapturingTracker(recorded),
            BatchSize: 5,
            ContextUser: FAKE_USER,
            Provider: FAKE_PROVIDER,
        });

        expect(recorded.map((r) => ({ DeliveryID: r.DeliveryID, Status: r.Status }))).toEqual([
            { DeliveryID: 'del-A', Status: 'Succeeded' },
            { DeliveryID: 'del-B', Status: 'Failed' },
        ]);
    });

    it('batch graceful shutdown (options.Signal.aborted) skips RecordResult on suppressed failures so source.Close() releases deliveries', async () => {
        const runController = new AbortController();
        const recorded: RecordResult[] = [];
        const closeSpy = vi.fn(async () => {});
        let emitted = false;

        const source: IRecordSetSource = {
            Describe(): SourceDescriptor {
                return { SourceType: 'Queue', EntityID: 'ent-1' };
            },
            async NextBatch(): Promise<RecordBatch> {
                if (emitted) return { Records: [], Exhausted: true };
                emitted = true;
                return {
                    Records: [
                        { EntityID: 'ent-1', RecordID: 'r1', DeliveryID: 'del-1' },
                        { EntityID: 'ent-1', RecordID: 'r2', DeliveryID: 'del-2' },
                    ],
                    Exhausted: true,
                };
            },
            Close: closeSpy,
        };

        const processor: IRecordProcessor = {
            async ProcessRecord(): Promise<RecordResult> {
                return { Status: 'Succeeded', AttemptCount: 1 };
            },
            async ProcessBatch(): Promise<Map<string, RecordResult>> {
                // Simulate run-level shutdown firing mid-batch: r1 succeeded before stop, r2 returned suppressed Transient Failed
                runController.abort('Shutdown');
                return new Map<string, RecordResult>([
                    ['del-1', { Status: 'Succeeded', AttemptCount: 1, DeliveryID: 'del-1' }],
                    ['del-2', { Status: 'Failed', FailureKind: 'Transient', ErrorMessage: 'stopped: Shutdown', DeliveryID: 'del-2' }],
                ]);
            },
        };

        const runResult = await RecordSetProcessor.Instance.Process({
            Source: source,
            Processor: processor,
            Tracker: makeCapturingTracker(recorded),
            BatchSize: 5,
            Signal: runController.signal,
            ContextUser: FAKE_USER,
            Provider: FAKE_PROVIDER,
        });

        expect(runResult.Error).toBe(0);
        expect(runResult.Success).toBe(1);
        expect(recorded.map((r) => ({ DeliveryID: r.DeliveryID, Status: r.Status }))).toEqual([
            { DeliveryID: 'del-1', Status: 'Succeeded' },
        ]);
        expect(closeSpy).toHaveBeenCalledTimes(1);
    });
});
