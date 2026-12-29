import { BaseEntitySaveQueue, LogError } from '@memberjunction/core';
import { BaseSingleton, NormalizeUUID, UUIDMap, type SerialTaskFlushResult } from '@memberjunction/global';
import type { MJAIAgentRunEntityExtended } from '@memberjunction/ai-core-plus';
import type { AgentRunTokenStats } from './AgentTreeBudgetTracker';

/**
 * Recorded token/cost totals for a completed child `AIAgentRun` whose `ParentRunID` points at an
 * active ancestor run. Stored in memory on {@link AgentRunPersistenceCoordinator} so the parent's
 * final `calculateTokenStats()` includes action-started child runs with zero extra DB round-trips.
 */
export interface RecordedChildRunTotals {
    ChildRunID: string;
    Stats: AgentRunTokenStats;
}

/**
 * Aggregate flush diagnostics across an entire root-to-leaf agent execution tree.
 */
export interface AgentTreePersistenceFlushResult {
    /** Total step/prompt/child flusher failures (used to annotate `ErrorMessage` when > 0). */
    StepFailures: number;
    /** Number of `AIAgentRun` INSERT/UPDATE failures on the run save queue. */
    RunFailures: number;
    /** Total rejected promises across all queues. */
    Rejections: number;
}

type TreeFlusher = () => Promise<{ failures?: number; rejections?: number } | void>;

/**
 * Process-local registry mapping each currently executing `AIAgentRun.ID` (normalized UUID) to the
 * {@link AgentRunPersistenceCoordinator} of its execution tree.
 *
 * Allows any child run started with `parentRun` — whether through `BaseAgent.ExecuteSubAgent` or
 * through an Action calling `AgentRunner.RunAgent({ parentRun })` — to automatically join its
 * ancestor's persistence tree for:
 * 1. FK-safe non-blocking `AIAgentRun` INSERT ordering (`FK_AIAgentRun_ParentRunID`)
 * 2. Deferred tree-wide flush (child runs return immediately after LLM completion; the root run
 *    flushes all queued run, step, and prompt-run writes in parallel before returning)
 * 3. In-memory `ParentRunID` child-run token/cost roll-up (eliminating post-finalize DB re-queries)
 */
export class ActiveAgentRunTreeRegistry extends BaseSingleton<ActiveAgentRunTreeRegistry> {
    private readonly _activeByRunId = new Map<string, AgentRunPersistenceCoordinator>();

    public constructor() {
        super();
    }

    public static get Instance(): ActiveAgentRunTreeRegistry {
        return ActiveAgentRunTreeRegistry.getInstance<ActiveAgentRunTreeRegistry>();
    }

    /** Associates an active `AIAgentRun.ID` with its tree persistence coordinator. */
    public Register(runId: string, coordinator: AgentRunPersistenceCoordinator): void {
        if (!runId) {
            return;
        }
        this._activeByRunId.set(NormalizeUUID(runId), coordinator);
    }

    /** Removes `runId` from the active registry when owned by `coordinator`. */
    public Unregister(runId: string, coordinator: AgentRunPersistenceCoordinator): void {
        if (!runId) {
            return;
        }
        const key = NormalizeUUID(runId);
        if (this._activeByRunId.get(key) === coordinator) {
            this._activeByRunId.delete(key);
        }
    }

    /** Looks up the active tree coordinator for a `parentRun.ID`, or `undefined` if not active. */
    public Find(runId: string | null | undefined): AgentRunPersistenceCoordinator | undefined {
        if (!runId) {
            return undefined;
        }
        return this._activeByRunId.get(NormalizeUUID(runId));
    }
}

/**
 * Coordinates non-blocking `AIAgentRun` persistence, FK readiness gates, tree-wide flushing, and
 * in-memory `ParentRunID` child token/cost roll-up across a root agent and all of its descendants.
 */
export class AgentRunPersistenceCoordinator {
    private readonly _runQueue: BaseEntitySaveQueue;
    private readonly _registeredRunIds = new Set<string>();
    private readonly _insertReadyByRunId = new Map<string, Promise<void>>();
    private readonly _runEntitiesById = new Map<string, MJAIAgentRunEntityExtended>();
    private readonly _stepFlushers: TreeFlusher[] = [];
    private readonly _promptFlushers: TreeFlusher[] = [];
    private readonly _childTotalsByParentId = new Map<string, UUIDMap<AgentRunTokenStats>>();
    private readonly _onError?: (message: string) => void;

    constructor(opts?: { onError?: (message: string) => void }) {
        this._onError = opts?.onError;
        this._runQueue = new BaseEntitySaveQueue({
            saveReturnMode: 'datestamps_only',
            onError: opts?.onError,
        });
    }

    /**
     * Resolves or creates the coordinator for a run.
     *
     * When `parentRunId` belongs to an active ancestor in {@link ActiveAgentRunTreeRegistry}, joins
     * that tree (`IsOwner: false`) so child runs do not block their parent on DB flush/save RTTs.
     * Otherwise creates a new coordinator owned by this run (`IsOwner: true`).
     */
    public static AcquireForRun(parentRunId?: string | null): {
        Coordinator: AgentRunPersistenceCoordinator;
        IsOwner: boolean;
    } {
        const existing = ActiveAgentRunTreeRegistry.Instance.Find(parentRunId);
        if (existing) {
            return { Coordinator: existing, IsOwner: false };
        }
        return { Coordinator: new AgentRunPersistenceCoordinator(), IsOwner: true };
    }

    /**
     * Registers a run ID as active on this coordinator even when its initial INSERT ran
     * synchronously (e.g., checkpoint resume or a test stub without client-side PK generation).
     */
    public RegisterActiveRun(run: MJAIAgentRunEntityExtended): void {
        if (!run.ID) {
            return;
        }
        const key = NormalizeUUID(run.ID);
        this._registeredRunIds.add(key);
        this._runEntitiesById.set(key, run);
        ActiveAgentRunTreeRegistry.Instance.Register(run.ID, this);
    }

    /**
     * Fires `run`'s initial INSERT non-blockingly on the shared `BaseEntitySaveQueue`.
     *
     * - When `parentRunId` has an in-flight INSERT on this coordinator, chains `run`'s INSERT after
     *   it via `InsertWhen` to satisfy `FK_AIAgentRun_ParentRunID`.
     * - Returns a readiness promise (`Promise<void>`) that resolves once `run`'s INSERT has landed,
     *   for downstream `AgentRunStepSaveQueue.SetRunReady(...)` and external-FK writers.
     */
    public QueueRunInsert(
        run: MJAIAgentRunEntityExtended,
        opts?: {
            parentRunId?: string | null;
            onInserted?: (saved: boolean) => void;
        },
    ): Promise<void> {
        const key = NormalizeUUID(run.ID);
        this.RegisterActiveRun(run);

        const parentInsertReady = opts?.parentRunId
            ? this._insertReadyByRunId.get(NormalizeUUID(opts.parentRunId))
            : undefined;

        if (parentInsertReady) {
            this._runQueue.InsertWhen(run, parentInsertReady);
        } else {
            this._runQueue.Insert(run);
        }

        const insertSettled = this._runQueue.Settled(run).then(() => {
            if (this._insertReadyByRunId.get(key) === insertSettled) {
                this._insertReadyByRunId.delete(key);
            }
            if (opts?.onInserted) {
                try {
                    opts.onInserted(run.IsSaved === true);
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    this.reportError(`AgentRunPersistenceCoordinator.onInserted failed: ${msg}`);
                }
            }
        });
        this._insertReadyByRunId.set(key, insertSettled);
        return insertSettled;
    }

    /**
     * Queues a force-persisted terminal/checkpoint UPDATE for `run`, serialized strictly after its
     * initial INSERT (and any earlier queued UPDATE). `applyMutation` runs INSIDE the post-INSERT
     * task so `finalizeSave`'s reload can never revert finalized fields.
     *
     * Returns a promise resolving once this UPDATE has settled (never rejects).
     */
    public QueueRunUpdate(
        run: MJAIAgentRunEntityExtended,
        applyMutation: (target: MJAIAgentRunEntityExtended) => void,
    ): Promise<void> {
        this._runQueue.Update(run, (entity) => applyMutation(entity as MJAIAgentRunEntityExtended));
        return this._runQueue.Settled(run);
    }

    /**
     * Waits for any queued prior saves (including initial INSERT) on `run`, applies `applyMutation`,
     * and awaits a confirmed `Save()` returning `true` ONLY when durable persistence succeeded.
     * Used for child-run `AwaitingFeedback` pauses where callers must not publish `success: true`
     * before checkpoint and pause status have durably landed.
     */
    public async SaveRunUpdateConfirmed(
        run: MJAIAgentRunEntityExtended,
        applyMutation: (target: MJAIAgentRunEntityExtended) => void,
    ): Promise<boolean> {
        await this._runQueue.Settled(run);
        applyMutation(run);
        try {
            return Boolean(await run.Save({ SaveReturnMode: 'datestamps_only' }));
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.reportError(`AgentRunPersistenceCoordinator.SaveRunUpdateConfirmed failed: ${msg}`);
            return false;
        }
    }

    /**
     * Resolves once `runId`'s queued initial INSERT has landed in the database, or immediately if
     * it already landed (or was persisted synchronously). Never rejects.
     */
    public WaitForRunInsert(runId: string | null | undefined): Promise<void> {
        if (!runId) {
            return Promise.resolve();
        }
        return this._insertReadyByRunId.get(NormalizeUUID(runId)) ?? Promise.resolve();
    }

    /**
     * Resolves once every save queued so far for `run` has settled (INSERT + any UPDATEs).
     */
    public WaitForRunSettled(run: MJAIAgentRunEntityExtended): Promise<void> {
        return this._runQueue.Settled(run);
    }

    /** Registers a child run's step-queue flusher to be drained when the tree root flushes. */
    public RegisterStepFlusher(flusher: TreeFlusher): void {
        this._stepFlushers.push(flusher);
    }

    /** Registers a child run's prompt-runner flusher to be drained when the tree root flushes. */
    public RegisterPromptFlusher(flusher: TreeFlusher): void {
        this._promptFlushers.push(flusher);
    }

    /**
     * Records a completed child run's token/cost totals under its `parentRunId`. Overwrites any
     * prior entry for the same `childRunId` (idempotent).
     */
    public RecordChildRunTotals(parentRunId: string, childRunId: string, stats: AgentRunTokenStats): void {
        if (!parentRunId || !childRunId) {
            return;
        }
        const parentKey = NormalizeUUID(parentRunId);
        let children = this._childTotalsByParentId.get(parentKey);
        if (!children) {
            children = new UUIDMap<AgentRunTokenStats>();
            this._childTotalsByParentId.set(parentKey, children);
        }
        children.Set(childRunId, { ...stats });
    }

    /** Returns all recorded child-run token/cost totals for `parentRunId`. */
    public GetChildRunTotals(parentRunId: string | null | undefined): RecordedChildRunTotals[] {
        if (!parentRunId) {
            return [];
        }
        const children = this._childTotalsByParentId.get(NormalizeUUID(parentRunId));
        if (!children || children.Size === 0) {
            return [];
        }
        const results: RecordedChildRunTotals[] = [];
        for (const [childRunId, stats] of children) {
            results.push({ ChildRunID: childRunId, Stats: stats });
        }
        return results;
    }

    /**
     * Drains every pending `AIAgentRun`, `AIAgentRunStep`, and `AIPromptRun` save across the entire
     * execution tree in parallel. Call on the tree's root run before returning to callers.
     */
    public async FlushAll(): Promise<AgentTreePersistenceFlushResult> {
        let stepFailures = 0;
        let runFailures = 0;
        let rejections = 0;

        // Drain in a short loop in case a flusher or queued task enqueues follow-up work while flushing.
        for (let pass = 0; pass < 4; pass++) {
            const stepFlushers = this._stepFlushers.splice(0, this._stepFlushers.length);
            const promptFlushers = this._promptFlushers.splice(0, this._promptFlushers.length);

            const [runResult, stepResults, promptResults] = await Promise.all([
                this._runQueue.Flush(),
                Promise.allSettled(stepFlushers.map((fn) => fn())),
                Promise.allSettled(promptFlushers.map((fn) => fn())),
            ]);

            runFailures += runResult.failures;
            rejections += runResult.rejections;

            for (const settled of stepResults) {
                if (settled.status === 'fulfilled') {
                    const val = settled.value as SerialTaskFlushResult | void;
                    if (val && typeof val.failures === 'number') {
                        stepFailures += val.failures;
                        rejections += val.rejections ?? 0;
                    }
                } else {
                    stepFailures++;
                    rejections++;
                    this.reportError(`AgentRunPersistenceCoordinator step flush threw: ${settled.reason}`);
                }
            }

            for (const settled of promptResults) {
                if (settled.status === 'rejected') {
                    rejections++;
                    this.reportError(`AgentRunPersistenceCoordinator prompt flush threw: ${settled.reason}`);
                }
            }

            if (this._stepFlushers.length === 0 && this._promptFlushers.length === 0) {
                break;
            }
        }

        return { StepFailures: stepFailures, RunFailures: runFailures, Rejections: rejections };
    }

    /**
     * Unregisters a single run ID from the active registry (safe to call on child exit when
     * no further descendants will attach to that child).
     */
    public UnregisterRun(runId: string | null | undefined): void {
        if (!runId) {
            return;
        }
        const key = NormalizeUUID(runId);
        this._registeredRunIds.delete(key);
        this._runEntitiesById.delete(key);
        ActiveAgentRunTreeRegistry.Instance.Unregister(runId, this);
    }

    /** Unregisters all run IDs owned by this coordinator and clears in-memory tracking maps. */
    public Dispose(): void {
        for (const key of this._registeredRunIds) {
            ActiveAgentRunTreeRegistry.Instance.Unregister(key, this);
        }
        this._registeredRunIds.clear();
        this._insertReadyByRunId.clear();
        this._runEntitiesById.clear();
        this._childTotalsByParentId.clear();
        this._stepFlushers.length = 0;
        this._promptFlushers.length = 0;
    }

    private reportError(message: string): void {
        if (this._onError) {
            this._onError(message);
        } else {
            LogError(message);
        }
    }
}
