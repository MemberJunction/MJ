import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseProviderBase, RunView, UserInfo, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import type { MJTaskEntity } from '@memberjunction/core-entities';
import { SQLServerDialect } from '@memberjunction/sql-dialect';
import { TaskClaimStore } from '../TaskClaimStore';
import { TaskGraphWaitingSteps } from '../TaskGraphWaitingSteps';
import { WaitingStepRunner } from '../WaitingStepRunner';
import { ForEachEnqueueCoordinator } from '../enqueue-fanout';
import { TaskGraphQueueRegistry, type TaskGraphWorkQueuePublishRequest } from '../queue-dispatch';
import { WAITING_STEP_MARKER } from '../waiting-steps';

const TEST_USER = new UserInfo(null, {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Owner',
    Type: 'Owner',
});
const PARENT_ID = '22222222-2222-4222-8222-222222222222';
const STEP_ID = '33333333-3333-4333-8333-333333333333';
let failNextSettle = false;
let failNextSave = false;
const NOW = new Date('2026-12-22T10:00:00.000Z');

interface StoredStepRow {
    ID: string;
    ParentID: string;
    Name: string;
    Status: MJTaskEntity['Status'];
    StepType: MJTaskEntity['StepType'];
    ClaimedBy: string | null;
    DueAt: Date | null;
    CorrelationKey: string | null;
    OutputPayload: string | null;
    ErrorMessage: string | null;
    Configuration: string;
    PercentComplete: number;
}

function createWaitingStepHarness(initial: Partial<StoredStepRow>) {
    const row: StoredStepRow = {
        ID: STEP_ID,
        ParentID: PARENT_ID,
        Name: 'Waiting Step',
        Status: 'Pending',
        StepType: 'External',
        ClaimedBy: null,
        DueAt: null,
        CorrelationKey: null,
        OutputPayload: null,
        ErrorMessage: null,
        Configuration: '{}',
        PercentComplete: 0,
        ...initial,
    };

    let saves = 0;
    const wrapSnapshot = (source: StoredStepRow): MJTaskEntity => {
        const snap: StoredStepRow = { ...source };
        return {
            get ID() { return snap.ID; },
            set ID(v: string) { snap.ID = v; },
            get ParentID() { return snap.ParentID; },
            get Name() { return snap.Name; },
            get Status() { return snap.Status; },
            set Status(v: MJTaskEntity['Status']) { snap.Status = v; },
            get StepType() { return snap.StepType; },
            get ClaimedBy() { return snap.ClaimedBy; },
            set ClaimedBy(v: string | null) { snap.ClaimedBy = v; },
            get DueAt() { return snap.DueAt; },
            set DueAt(v: Date | null) { snap.DueAt = v; },
            get CorrelationKey() { return snap.CorrelationKey; },
            set CorrelationKey(v: string | null) { snap.CorrelationKey = v; },
            get OutputPayload() { return snap.OutputPayload; },
            set OutputPayload(v: string | null) { snap.OutputPayload = v; },
            get ErrorMessage() { return snap.ErrorMessage; },
            set ErrorMessage(v: string | null) { snap.ErrorMessage = v; },
            get Configuration() { return snap.Configuration; },
            set Configuration(v: string) { snap.Configuration = v; },
            get PercentComplete() { return snap.PercentComplete; },
            set PercentComplete(v: number) { snap.PercentComplete = v; },
            LatestResult: { CompleteMessage: '' },
            Load: async (id: string) => {
                if (id.toLowerCase() !== row.ID.toLowerCase()) return false;
                Object.assign(snap, row);
                return true;
            },
            // Simulates real BaseEntity.Save() full-row UPDATE semantics: overwrites every column from snap.
            Save: async () => {
                saves++;
                if (failNextSave) {
                    failNextSave = false;
                    return false;
                }
                Object.assign(row, snap);
                return true;
            },
        } as unknown as MJTaskEntity;
    };

    const dialect = new SQLServerDialect();
    let onMarkWaitingAfterCommit: (() => void) | null = null;
    const publishedBatches: Array<TaskGraphWorkQueuePublishRequest<unknown>[]> = [];

    const provider = {
        MJCoreSchemaName: '__mj',
        PlatformKey: 'sqlserver',
        Dialect: dialect,
        BuildParameterPlaceholder: (i: number) => `@p${i}`,
        GetEntityObject: async <T>(entityName: string): Promise<T> => {
            if (entityName === 'MJ: Tasks') {
                return wrapSnapshot({ ...row }) as unknown as T;
            }
            throw new Error(`Unexpected entity ${entityName}`);
        },
        RunView: async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Tasks') {
                return { Success: true, Results: [wrapSnapshot({ ...row })] };
            }
            return { Success: true, Results: [] };
        },
        ExecuteSQL: async (sql: string, args: unknown[] = []) => {
            if (sql.includes('spTaskGraphMarkWaiting')) {
                const [, marker, dueAt, correlationKey, payloadAtStart, inputTainted] = args as [
                    string,
                    string,
                    Date | null,
                    string | null,
                    string | null,
                    boolean,
                ];
                if (row.Status !== 'Pending' || row.ClaimedBy) {
                    return [{ AffectedRows: 0 }];
                }
                row.ClaimedBy = marker;
                row.DueAt = dueAt;
                row.CorrelationKey = correlationKey ?? row.CorrelationKey;
                const cfg = JSON.parse(row.Configuration || '{}') as Record<string, unknown>;
                const rt = (cfg.runtime && typeof cfg.runtime === 'object' ? cfg.runtime : {}) as Record<string, unknown>;
                rt.payloadAtStart = payloadAtStart ? JSON.parse(payloadAtStart) : undefined;
                rt.isInputTainted = inputTainted;
                cfg.runtime = rt;
                row.Configuration = JSON.stringify(cfg);
                onMarkWaitingAfterCommit?.();
                return [{ AffectedRows: 1 }];
            }
            if (sql.includes('spTaskGraphCompleteWaitingStep')) {
                if (failNextSettle) {
                    failNextSettle = false;
                    throw new Error('deadlock victim');
                }
                const [, marker, status, outputPayload, errorMessage] = args as [
                    string,
                    string,
                    MJTaskEntity['Status'],
                    string | null,
                    string | null,
                ];
                if (row.Status !== 'Pending' || row.ClaimedBy !== marker) {
                    return [{ AffectedRows: 0, Outcome: 'Refused' }];
                }
                row.Status = status;
                row.OutputPayload = outputPayload;
                row.ErrorMessage = errorMessage;
                row.ClaimedBy = null;
                row.PercentComplete = status === 'Complete' ? 100 : 0;
                return [{ AffectedRows: 1, Outcome: 'Completed' }];
            }
            if (sql.includes('spTaskGraphCancelTask')) {
                if (['Complete', 'Failed', 'Cancelled', 'Skipped', 'Blocked'].includes(row.Status)) {
                    return [{ AffectedRows: 0 }];
                }
                row.Status = 'Cancelled';
                row.ClaimedBy = null;
                return [{ AffectedRows: 1 }];
            }
            return [{ AffectedRows: 1 }];
        },
    } as unknown as IMetadataProvider;

    vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async <T>(params: RunViewParams) => {
        if (params.EntityName === 'MJ: Tasks') {
            return { Success: true, Results: [wrapSnapshot({ ...row }) as unknown as T], RowCount: 1, ExecutionTime: 0, ErrorMessage: '' };
        }
        return { Success: true, Results: [], RowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
    });

    TaskGraphQueueRegistry.Instance.RegisterPublisher({
        Publish: async (reqs) => {
            publishedBatches.push(reqs as TaskGraphWorkQueuePublishRequest<unknown>[]);
            return reqs.map((r, i) => ({ WorkItemId: `w-${i}`, Status: 'Accepted', MessageId: r.IdempotencyKey }));
        },
    });

    return {
        row,
        provider,
        publishedBatches,
        saveCount: () => saves,
        createStaleTaskSnapshot: () => wrapSnapshot({ ...row }),
        setOnMarkWaitingAfterCommit: (fn: (() => void) | null) => { onMarkWaitingAfterCommit = fn; },
    };
}

afterEach(() => {
    failNextSettle = false;
    failNextSave = false;
    vi.restoreAllMocks();
    ForEachEnqueueCoordinator.Instance.ResetState();
    TaskGraphQueueRegistry.Instance.RegisterPublisher(null);
});

describe('WaitingStepRunner & ForEachEnqueueCoordinator — guarded updates preserve DueAt and terminal status', () => {
    it('Enqueue step Reach preserves DueAt written by TryMarkWaiting (never zeroes it back to null)', async () => {
        const h = createWaitingStepHarness({
            StepType: 'External',
            Configuration: JSON.stringify({
                enqueue: { topic: 'mj.steps', expiresInHours: 4, correlationKey: 'enq-due-test' },
            }),
        });
        const staleTask = h.createStaleTaskSnapshot();
        const runner = new WaitingStepRunner(new TaskClaimStore('disp-1', 60), () => TEST_USER, () => NOW);

        await runner.Reach(
            { Task: staleTask, Payload: { orderId: 7 }, OwnerUserID: TEST_USER.ID, InputTainted: false },
            h.provider,
        );

        const expectedDueAt = new Date(NOW.getTime() + 4 * 3_600_000);
        expect(h.row.DueAt).toEqual(expectedDueAt);
        expect(staleTask.DueAt).toEqual(expectedDueAt);
        expect(h.publishedBatches).toHaveLength(1);
    });

    it('Enqueue step Reach never reverts a concurrent Cancel back to Pending or publishes after cancellation', async () => {
        const h = createWaitingStepHarness({
            StepType: 'External',
            Configuration: JSON.stringify({
                enqueue: { topic: 'mj.steps', expiresInHours: 2, correlationKey: 'enq-cancel-race' },
            }),
        });
        // Simulate external TryCancelTask landing immediately after TryMarkWaiting commits.
        h.setOnMarkWaitingAfterCommit(() => {
            h.row.Status = 'Cancelled';
            h.row.ClaimedBy = null;
        });

        const staleTask = h.createStaleTaskSnapshot();
        const runner = new WaitingStepRunner(new TaskClaimStore('disp-1', 60), () => TEST_USER, () => NOW);

        await runner.Reach(
            { Task: staleTask, Payload: { orderId: 8 }, OwnerUserID: TEST_USER.ID, InputTainted: false },
            h.provider,
        );

        expect(h.row.Status).toBe('Cancelled');
        expect(h.publishedBatches).toHaveLength(0);
    });

    it('ForEachEnqueue StartFanOut preserves DueAt and never reverts a concurrent Cancel back to Pending', async () => {
        const h = createWaitingStepHarness({
            StepType: 'ForEach',
            Configuration: JSON.stringify({
                forEach: {
                    collectionPath: 'payload.items',
                    enqueue: { topic: 'mj.steps', expiresInHours: 3, correlationKey: 'fanout-due' },
                },
            }),
        });
        const staleTask = h.createStaleTaskSnapshot();
        const runner = new WaitingStepRunner(new TaskClaimStore('disp-1', 60), () => TEST_USER, () => NOW);

        await runner.Reach(
            { Task: staleTask, Payload: { items: ['a', 'b'] }, OwnerUserID: TEST_USER.ID, InputTainted: false },
            h.provider,
        );

        const expectedDueAt = new Date(NOW.getTime() + 3 * 3_600_000);
        expect(h.row.DueAt).toEqual(expectedDueAt);
        expect(h.publishedBatches).toHaveLength(1);

        // Now test Cancel landing immediately after TryMarkWaiting before persistInitialFanOutState.
        const hCancel = createWaitingStepHarness({
            StepType: 'ForEach',
            Configuration: JSON.stringify({
                forEach: {
                    collectionPath: 'payload.items',
                    enqueue: { topic: 'mj.steps', expiresInHours: 3, correlationKey: 'fanout-cancel' },
                },
            }),
        });
        hCancel.setOnMarkWaitingAfterCommit(() => {
            hCancel.row.Status = 'Cancelled';
            hCancel.row.ClaimedBy = null;
        });

        const staleTask2 = hCancel.createStaleTaskSnapshot();
        await runner.Reach(
            { Task: staleTask2, Payload: { items: ['a', 'b'] }, OwnerUserID: TEST_USER.ID, InputTainted: false },
            hCancel.provider,
        );

        expect(hCancel.row.Status).toBe('Cancelled');
        expect(hCancel.publishedBatches).toHaveLength(0);
    });

    it('ForEachEnqueue RecordItemCompletion never reverts external Cancel or Failed via stale cached task state', async () => {
        const h = createWaitingStepHarness({
            StepType: 'ForEach',
            Configuration: JSON.stringify({
                forEach: {
                    collectionPath: 'payload.items',
                    enqueue: { topic: 'mj.steps', correlationKey: 'fanout-cached-cancel' },
                },
            }),
        });
        const runner = new WaitingStepRunner(new TaskClaimStore('disp-1', 60), () => TEST_USER, () => NOW);
        await runner.Reach(
            { Task: h.createStaleTaskSnapshot(), Payload: { items: ['a', 'b', 'c'] }, OwnerUserID: TEST_USER.ID, InputTainted: false },
            h.provider,
        );

        // Complete item 0 so any local cache would hold a Pending snapshot.
        const first = await ForEachEnqueueCoordinator.Instance.RecordItemCompletion({
            TaskID: STEP_ID,
            ItemIndex: 0,
            Status: 'Complete',
            Payload: { ok: 0 },
            Provider: h.provider,
            ContextUser: TEST_USER,
        });
        expect(first.Success).toBe(true);
        expect(first.FanOutSettled).toBe(false);

        // Externally cancel the waiting step in DB (e.g., via TryCancelTask or ExpireWaitingSteps).
        h.row.Status = 'Cancelled';
        h.row.ClaimedBy = null;

        // Subsequent item completion must NOT overwrite DB Status back to Pending.
        const second = await ForEachEnqueueCoordinator.Instance.RecordItemCompletion({
            TaskID: STEP_ID,
            ItemIndex: 1,
            Status: 'Complete',
            Payload: { ok: 1 },
            Provider: h.provider,
            ContextUser: TEST_USER,
        });
        expect(second.DuplicateIgnored).toBe(true);
        expect(second.FanOutSettled).toBe(true);
        expect(h.row.Status).toBe('Cancelled');
    });

    it('ForEachEnqueue coordinates multi-host bitmap updates in DB without losing another host completion', async () => {
        const h = createWaitingStepHarness({
            StepType: 'ForEach',
            Configuration: JSON.stringify({
                forEach: {
                    collectionPath: 'payload.items',
                    enqueue: { topic: 'mj.steps', correlationKey: 'fanout-multihost' },
                },
            }),
        });
        const runner = new WaitingStepRunner(new TaskClaimStore('disp-1', 60), () => TEST_USER, () => NOW);
        await runner.Reach(
            { Task: h.createStaleTaskSnapshot(), Payload: { items: ['a', 'b', 'c'] }, OwnerUserID: TEST_USER.ID, InputTainted: false },
            h.provider,
        );

        // Host A records item 0.
        await ForEachEnqueueCoordinator.Instance.RecordItemCompletion({
            TaskID: STEP_ID,
            ItemIndex: 0,
            Status: 'Complete',
            Provider: h.provider,
            ContextUser: TEST_USER,
        });

        // Simulate Host B (separate process) recording item 1 directly in DB.
        const dbCfg = JSON.parse(h.row.Configuration) as {
            runtime: { enqueueFanOut: { completedCount: number; completedBitmapHex: string } };
        };
        const byte0 = Number.parseInt(dbCfg.runtime.enqueueFanOut.completedBitmapHex.slice(0, 2), 16);
        dbCfg.runtime.enqueueFanOut.completedBitmapHex = (byte0 | (1 << 1)).toString(16).padStart(2, '0');
        dbCfg.runtime.enqueueFanOut.completedCount = 2;
        h.row.Configuration = JSON.stringify(dbCfg);
        expect(h.row.ClaimedBy).toBe(WAITING_STEP_MARKER);

        // Host A now records item 2 — must see Host B's item 1 from DB and settle Complete (3/3)!
        const finalRes = await ForEachEnqueueCoordinator.Instance.RecordItemCompletion({
            TaskID: STEP_ID,
            ItemIndex: 2,
            Status: 'Complete',
            Provider: h.provider,
            ContextUser: TEST_USER,
        });

        expect(finalRes.Success).toBe(true);
        expect(finalRes.FanOutSettled).toBe(true);
        expect(finalRes.FanOutStatus).toBe('Complete');
        expect(h.row.Status).toBe('Complete');
    });
});

describe('ForEachEnqueueCoordinator — a settle write that fails', () => {
    async function startFanOut(items: string[], continueOnError = false) {
        const h = createWaitingStepHarness({
            StepType: 'ForEach',
            Configuration: JSON.stringify({
                forEach: { collectionPath: 'payload.items', continueOnError, enqueue: { topic: 'mj.steps', correlationKey: 'fanout-settle' } },
            }),
        });
        const runner = new WaitingStepRunner(new TaskClaimStore('disp-1', 60), () => TEST_USER, () => NOW);
        const reach = () => runner.Reach(
            { Task: h.createStaleTaskSnapshot(), Payload: { items }, OwnerUserID: TEST_USER.ID, InputTainted: false },
            h.provider,
        );
        const deliver = (status: 'Complete' | 'Failed') => ForEachEnqueueCoordinator.Instance.RecordItemCompletion({
            TaskID: STEP_ID, ItemIndex: 0, Status: status, ErrorMessage: status === 'Failed' ? 'item failed' : null,
            Provider: h.provider, ContextUser: TEST_USER,
        });
        const sweep = () => runner.Sweep(h.provider, PARENT_ID, [h.createStaleTaskSnapshot()]);
        return { h, reach, deliver, sweep };
    }

    it('rejects the last item completion, and settles the step when it is delivered again', async () => {
        const { h, reach, deliver } = await startFanOut(['a']);
        await reach();
        failNextSettle = true;
        await expect(deliver('Complete')).rejects.toThrow(STEP_ID);

        const second = await deliver('Complete');
        expect(second).toMatchObject({ Success: true, FanOutSettled: true, FanOutStatus: 'Complete' });
        expect(h.row.Status).toBe('Complete');
        expect(JSON.parse(h.row.OutputPayload ?? '{}')).toMatchObject({ totalItems: 1, completedItems: 1, failedItems: 0 });
    });

    it('settles a failed fan-out as Failed when the failing item is delivered again', async () => {
        const { h, reach, deliver } = await startFanOut(['a', 'b']);
        await reach();
        failNextSettle = true;
        await expect(deliver('Failed')).rejects.toThrow(STEP_ID);

        await deliver('Failed');
        expect(h.row.Status).toBe('Failed');
        expect(h.row.ErrorMessage).toBe('item failed');
    });

    it('keeps an item that finished before publishing ended, and settles the step on the next sweep', async () => {
        const { h, reach, sweep } = await startFanOut(['a']);
        vi.spyOn(TaskGraphQueueRegistry.Instance, 'PublishWithRetry').mockImplementation(async () => {
            const state = JSON.parse(h.row.Configuration ?? '{}').runtime.enqueueFanOut;
            ForEachEnqueueCoordinator.Instance.BufferEarlyCompletion({
                CorrelationKey: state.correlationKey, ItemIndex: 0, Status: 'Complete', ReceivedAt: NOW.toISOString(),
            });
            return [];
        });
        failNextSettle = true;
        await reach();
        expect(h.row.Status).toBe('Pending');

        expect(await sweep()).toBe(1);
        expect(h.row.Status).toBe('Complete');
    });

    it('settles an empty collection on the next sweep', async () => {
        const { h, reach, sweep } = await startFanOut([]);
        failNextSettle = true;
        await reach();
        expect(h.row.Status).toBe('Pending');

        expect(await sweep()).toBe(1);
        expect(h.row.Status).toBe('Complete');
    });

    it('fails the step on the next sweep when its items could not be published', async () => {
        const { h, reach, sweep } = await startFanOut(['a']);
        vi.spyOn(TaskGraphQueueRegistry.Instance, 'PublishWithRetry').mockRejectedValue(new Error('broker is down'));
        failNextSettle = true;
        await reach();
        expect(h.row.Status).toBe('Pending');

        expect(await sweep()).toBe(1);
        expect(h.row.Status).toBe('Failed');
        expect(h.row.ErrorMessage).toContain('broker is down');
    });
});

describe('ForEachEnqueueCoordinator — completions that arrive together', () => {
    const ITEMS = Array.from({ length: 50 }, (_, i) => `item-${i}`);

    async function startFanOut(whilePublishing: (correlationKey: string) => void = () => undefined) {
        const h = createWaitingStepHarness({
            StepType: 'ForEach',
            Configuration: JSON.stringify({
                forEach: { collectionPath: 'payload.items', enqueue: { topic: 'mj.steps', correlationKey: 'fanout-together' } },
            }),
        });
        vi.spyOn(TaskGraphQueueRegistry.Instance, 'PublishWithRetry').mockImplementation(async () => {
            whilePublishing(readState(h).correlationKey);
            return [];
        });
        await new WaitingStepRunner(new TaskClaimStore('disp-1', 60), () => TEST_USER, () => NOW).Reach(
            { Task: h.createStaleTaskSnapshot(), Payload: { items: ITEMS }, OwnerUserID: TEST_USER.ID, InputTainted: false },
            h.provider,
        );
        const savesAtStart = h.saveCount();
        const deliver = (itemIndex: number, status: 'Complete' | 'Failed' = 'Complete', provider: IMetadataProvider = h.provider) =>
            ForEachEnqueueCoordinator.Instance.RecordItemCompletion({
                TaskID: STEP_ID, ItemIndex: itemIndex, Status: status, Payload: { itemIndex },
                ErrorMessage: status === 'Failed' ? 'item failed' : null, Provider: provider, ContextUser: TEST_USER,
            });
        return { h, deliver, writes: () => h.saveCount() - savesAtStart };
    }

    function readState(h: ReturnType<typeof createWaitingStepHarness>): { correlationKey: string; completedCount: number; failedCount: number } {
        return JSON.parse(h.row.Configuration).runtime.enqueueFanOut;
    }

    /** A SQL provider over the same row. `InCallerTransaction`: the caller has a transaction open on it. */
    function sqlProvider(h: ReturnType<typeof createWaitingStepHarness>, inCallerTransaction: boolean) {
        const provider: DatabaseProviderBase = Object.create(DatabaseProviderBase.prototype);
        const commit = vi.fn(async () => undefined);
        Object.defineProperty(provider, 'PlatformKey', { value: 'sqlserver' });
        Object.defineProperty(provider, 'TransactionScopeCacheKey', { value: inCallerTransaction ? 'tx:1:1' : null });
        Object.assign(provider, {
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            GetEntityObject: h.provider.GetEntityObject,
            BeginEntityTransaction: async () => ({ IsNested: inCallerTransaction, Commit: commit, Rollback: async () => undefined }),
            ExecuteSQL: async () => [{ LockResult: 0 }],
        });
        return { provider, commit };
    }

    it('are stored in one write, and each caller gets its own outcome', async () => {
        const { h, deliver, writes } = await startFanOut();
        const outcomes = await Promise.all([...ITEMS.map((_, i) => deliver(i)), deliver(0)]);

        expect(writes()).toBeLessThanOrEqual(2);
        expect(outcomes[0]).toEqual({ Success: true, DuplicateIgnored: false, FanOutSettled: false });
        expect(outcomes[49]).toEqual({ Success: true, DuplicateIgnored: false, FanOutSettled: true, FanOutStatus: 'Complete' });
        expect(outcomes[50]).toMatchObject({ Success: true, DuplicateIgnored: true });
        expect(h.row.Status).toBe('Complete');
        expect(JSON.parse(h.row.OutputPayload ?? '{}')).toMatchObject({ completedItems: 50, failedItems: 0, lastPayload: { itemIndex: 49 } });
    });

    it('stop at a failed item, which is stored with the items before it', async () => {
        const { h, deliver, writes } = await startFanOut();
        const outcomes = await Promise.all([deliver(0), deliver(1, 'Failed'), deliver(2)]);

        expect(writes()).toBe(1);
        expect(outcomes).toEqual([
            { Success: true, DuplicateIgnored: false, FanOutSettled: false },
            { Success: true, DuplicateIgnored: false, FanOutSettled: true, FanOutStatus: 'Failed' },
            { Success: true, DuplicateIgnored: true, FanOutSettled: true, FanOutStatus: 'Failed' },
        ]);
        expect(readState(h)).toMatchObject({ completedCount: 1, failedCount: 1 });
        expect(h.row.Status).toBe('Failed');
    });

    it('are all rejected when their write fails, and are stored when they are delivered again', async () => {
        const { h, deliver } = await startFanOut();
        failNextSave = true;
        const first = await Promise.allSettled([deliver(0), deliver(1), deliver(2)]);
        expect(first.map((r) => r.status)).toEqual(['rejected', 'rejected', 'rejected']);
        expect(readState(h).completedCount).toBe(0);

        await Promise.all([deliver(0), deliver(1), deliver(2)]);
        expect(readState(h).completedCount).toBe(3);
    });

    it('do not share a write with a completion inside a transaction of its caller', async () => {
        const { h, deliver } = await startFanOut();
        const shared = sqlProvider(h, false);
        const own = sqlProvider(h, true);
        await Promise.all([deliver(0, 'Complete', shared.provider), deliver(1, 'Complete', own.provider), deliver(2, 'Complete', shared.provider)]);

        expect(shared.commit).toHaveBeenCalledTimes(1);
        expect(own.commit).toHaveBeenCalledTimes(1);
    });

    it('are stored in one write when they were held in memory until publishing ended', async () => {
        const { h } = await startFanOut((correlationKey) => {
            for (let i = 0; i < ITEMS.length; i++) {
                ForEachEnqueueCoordinator.Instance.BufferEarlyCompletion({
                    CorrelationKey: `${correlationKey}:item:${i}`, ItemIndex: i, Status: 'Complete', Payload: { itemIndex: i }, ReceivedAt: NOW.toISOString(),
                });
            }
        });
        // One save for the start, one for the end of publishing, one for the fifty items.
        expect(h.saveCount()).toBe(3);
        expect(h.row.Status).toBe('Complete');
        expect(JSON.parse(h.row.OutputPayload ?? '{}')).toMatchObject({ completedItems: 50, lastPayload: { itemIndex: 49 } });
    });

    it('are matched to their step without a read of its whole row', async () => {
        const { h } = await startFanOut();
        const key = `${readState(h).correlationKey}:item:0`;
        await TaskGraphWaitingSteps.CompleteWaitingStep({ CorrelationKey: key }, h.provider, TEST_USER);

        expect(vi.mocked(RunView.prototype.RunView).mock.lastCall?.[0]).toMatchObject({ ResultType: 'simple', Fields: ['ID'] });
        expect(readState(h).completedCount).toBe(1);
    });

    it('are rejected when the lookup of their step fails, so that they are delivered again', async () => {
        const { h } = await startFanOut();
        const key = `${readState(h).correlationKey}:item:0`;
        const complete = () => TaskGraphWaitingSteps.CompleteWaitingStep({ CorrelationKey: key }, h.provider, TEST_USER);
        vi.mocked(RunView.prototype.RunView).mockResolvedValueOnce({
            Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: 'request timed out', UserViewRunID: '',
        });
        await expect(complete()).rejects.toThrow('request timed out');

        await complete();
        expect(readState(h).completedCount).toBe(1);
    });

    it('are refused when their item is not part of the fan-out', async () => {
        const { h } = await startFanOut();
        const key = `${readState(h).correlationKey}:item:${ITEMS.length}`;
        const result = await TaskGraphWaitingSteps.CompleteWaitingStep({ CorrelationKey: key }, h.provider, TEST_USER);

        expect(result).toMatchObject({ Success: false, Completed: [], Buffered: [] });
        expect(readState(h).completedCount).toBe(0);
    });
});
