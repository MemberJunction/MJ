/**
 * @fileoverview Coordinates `Enqueue` steps, early-completion reconciliation, bounded WorkQueue
 * fan-out publishing (`ForEach` + `Enqueue`), idempotent deduplication, and bounded isolated
 * runner execution pools.
 *
 * @module @memberjunction/task-graph
 */
import {
    DatabaseProviderBase,
    IMetadataProvider,
    LimitsConfigResolver,
    LogError,
    LogStatus,
    RunView,
    UserInfo,
} from '@memberjunction/core';
import { MJTaskEntity } from '@memberjunction/core-entities';
import {
    BuildEnqueueCorrelationKey,
    GetValueFromPath,
    type ForEachEnqueueOperation,
    type ForEachOperation,
} from '@memberjunction/ai-core-plus';
import { BaseSingleton, EscapeSQLString, NormalizeUUID } from '@memberjunction/global';
import type { TaskStepConfiguration } from './decision-node';
import { SharedWriteQueue } from './shared-write-queue';
import { TaskClaimStore } from './TaskClaimStore';
import { KickTaskGraphDispatchers } from './task-graph-kick';
import {
    ComposeWaitingStepOutput,
    ParseStepConfiguration,
    PayloadAtStartOf,
    WAITING_STEP_MARKER,
    WaitingStepOutputTaint,
} from './waiting-steps';
import {
    TaskGraphQueueRegistry,
    ResolveServiceUser,
    SaveTaskWithAuthority,
    type TaskGraphEnqueueFanOutItemPayload,
    type TaskGraphWorkQueuePublishRequest,
} from './queue-dispatch';
import {
    RunUnderEnrollmentLock,
    TaskGraphWaitingStepLockResource,
} from './workflow-enrollment-lock';

/** Durable progress of one fan-out, stored in the step's `Configuration.runtime`. */
type FanOutState = NonNullable<NonNullable<TaskStepConfiguration['runtime']>['enqueueFanOut']>;

/** Outcome of a guarded configuration update on a waiting task row. */
export interface GuardedWaitingStepConfigUpdateResult<T> {
    Applied: boolean;
    Task: MJTaskEntity | null;
    Value?: T;
}

/**
 * Reloads a waiting step inside a per-task transactional lock, verifies it is still
 * `Status === 'Pending'` and `ClaimedBy === WAITING_STEP_MARKER`, applies `mutator` to its
 * fresh `Configuration`, and saves the row. `BeforeCommit` then runs under the same lock; when it
 * throws, the save is rolled back on a provider that supports transactions.
 */
export async function UpdateWaitingStepConfigurationGuarded<T>(
    provider: IMetadataProvider,
    taskID: string,
    contextUser: UserInfo,
    mutator: (
        freshTask: MJTaskEntity,
        freshConfig: TaskStepConfiguration,
    ) => { Save: boolean; NextConfig?: TaskStepConfiguration; Value?: T; BeforeCommit?: () => Promise<void> },
): Promise<GuardedWaitingStepConfigUpdateResult<T>> {
    const serviceUser = ResolveServiceUser(contextUser);
    return RunUnderEnrollmentLock(
        provider,
        serviceUser,
        TaskGraphWaitingStepLockResource(taskID),
        async () => {
            const freshTask = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', serviceUser);
            if (!(await freshTask.Load(taskID))) {
                return { Applied: false, Task: null };
            }
            if (freshTask.Status !== 'Pending' || freshTask.ClaimedBy !== WAITING_STEP_MARKER) {
                return { Applied: false, Task: freshTask };
            }
            const freshConfig = ParseStepConfiguration(freshTask.Configuration);
            const decision = mutator(freshTask, freshConfig);
            if (decision.Save) {
                freshTask.Configuration = JSON.stringify(decision.NextConfig ?? freshConfig);
                const saved = await SaveTaskWithAuthority(freshTask, serviceUser);
                if (!saved) {
                    throw new Error(`Could not persist waiting step configuration for '${taskID}'.`);
                }
            }
            await decision.BeforeCommit?.();
            return { Applied: true, Task: freshTask, Value: decision.Value };
        },
    );
}

/** Early completion entry buffered when a completion arrives before waiting-state persistence finishes. */
export interface EarlyCompletionEntry {
    CorrelationKey: string;
    ItemIndex?: number;
    Status: 'Complete' | 'Failed';
    Payload?: Record<string, unknown> | null;
    ErrorMessage?: string | null;
    ReceivedAt: string;
}

/** One finished item of a fan-out. */
interface FanOutItemCompletion {
    /** The key the completion is held under when the step has no fan-out state yet. */
    CorrelationKey?: string;
    ItemIndex: number;
    Status: 'Complete' | 'Failed';
    Payload?: Record<string, unknown> | null;
    ErrorMessage?: string | null;
}

/** Result of processing one `ForEach` + `Enqueue` fan-out item completion. */
export interface FanOutItemCompletionOutcome {
    Success: boolean;
    DuplicateIgnored: boolean;
    FanOutSettled: boolean;
    FanOutStatus?: 'Complete' | 'Failed';
    ErrorMessage?: string;
}

/** Compact bitset stored as lowercase hex so 10,000 items occupy only ~2.5 KB in JSON. */
export class CompactCompletionBitmap {
    private readonly bytes: Uint8Array;

    public constructor(public readonly TotalBits: number, hex?: string) {
        const byteLen = Math.max(0, Math.ceil(TotalBits / 8));
        this.bytes = new Uint8Array(byteLen);
        if (hex && hex.length >= 2 && byteLen > 0) {
            const limit = Math.min(byteLen, Math.floor(hex.length / 2));
            const decoded = Buffer.from(hex.slice(0, limit * 2), 'hex');
            this.bytes.set(decoded.subarray(0, limit));
        }
    }

    /** Returns `true` if bit `index` was unset and is now marked `1`, or `false` if already set (duplicate). */
    public Mark(index: number): boolean {
        if (index < 0 || index >= this.TotalBits) return false;
        const byteIdx = index >> 3;
        const mask = 1 << (index & 7);
        if ((this.bytes[byteIdx] & mask) !== 0) {
            return false;
        }
        this.bytes[byteIdx] |= mask;
        return true;
    }

    /** Checks whether bit `index` is currently marked `1`. */
    public Has(index: number): boolean {
        if (index < 0 || index >= this.TotalBits) return false;
        return (this.bytes[index >> 3] & (1 << (index & 7))) !== 0;
    }

    /** Serializes the bitmap as compact lowercase hex. */
    public ToHex(): string {
        return Buffer.from(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength).toString('hex');
    }
}

/**
 * Host-wide bounded concurrency gate ensuring high-volume WorkQueue fan-outs never spawn
 * unbounded simultaneous isolated workers/runners.
 */
export class BoundedRunnerSemaphore extends BaseSingleton<BoundedRunnerSemaphore> {
    private activeCount = 0;
    private peakCount = 0;
    private queue: Array<() => void> = [];

    public constructor() {
        super();
    }

    public static get Instance(): BoundedRunnerSemaphore {
        return super.getInstance<BoundedRunnerSemaphore>();
    }

    /** Maximum concurrent executions observed since last {@link ResetMetrics}. */
    public get PeakActiveCount(): number {
        return this.peakCount;
    }

    /** Current active isolated runner executions. */
    public get ActiveCount(): number {
        return this.activeCount;
    }

    /** Resets instrumentation counters (for tests). */
    public ResetMetrics(): void {
        this.peakCount = this.activeCount;
    }

    /** Runs `work` once an execution slot below the resolved runner ceiling is available. */
    public async RunBounded<T>(requestedLimit: number | undefined, work: () => Promise<T>): Promise<T> {
        const limit = EffectiveIsolatedRunnerLimit(requestedLimit);
        await this.acquire(limit);
        try {
            return await work();
        } finally {
            this.release();
        }
    }

    private acquire(limit: number): Promise<void> {
        if (this.activeCount < limit) {
            this.activeCount++;
            if (this.activeCount > this.peakCount) this.peakCount = this.activeCount;
            return Promise.resolve();
        }
        return new Promise<void>((resolve) => {
            this.queue.push(() => {
                this.activeCount++;
                if (this.activeCount > this.peakCount) this.peakCount = this.activeCount;
                resolve();
            });
        });
    }

    private release(): void {
        this.activeCount = Math.max(0, this.activeCount - 1);
        const next = this.queue.shift();
        if (next) next();
    }
}

/** Resolves effective bounded isolated runner concurrency against configured ceiling. */
export function EffectiveIsolatedRunnerLimit(requested?: number): number {
    const ceiling = LimitsConfigResolver.Resolve().Limits.TaskGraphQueue.MaxConcurrentIsolatedRunners;
    if (typeof requested === 'number' && Number.isInteger(requested) && requested >= 1) {
        return Math.min(requested, ceiling);
    }
    return ceiling;
}

/** Resolves effective publish concurrency for `ForEach` + `Enqueue` against configured ceiling. */
export function EffectivePublishConcurrency(requested?: number): number {
    const ceiling = LimitsConfigResolver.Resolve().Limits.TaskGraphQueue.MaxEnqueuePublishConcurrency;
    if (typeof requested === 'number' && Number.isInteger(requested) && requested >= 1) {
        return Math.min(requested, ceiling);
    }
    return ceiling;
}

/**
 * Coordinates durable waiting registration, early-completion reconciliation, bounded 10k-item
 * WorkQueue batch publishing, and idempotent item settlement for `ForEach` + `Enqueue`.
 */
export class ForEachEnqueueCoordinator extends BaseSingleton<ForEachEnqueueCoordinator> {
    private earlyByKey = new Map<string, EarlyCompletionEntry[]>();
    private readonly completionWrites = new SharedWriteQueue<FanOutItemCompletion, FanOutItemCompletionOutcome>();
    private peakPublishConcurrency = 0;

    public constructor() {
        super();
    }

    public static get Instance(): ForEachEnqueueCoordinator {
        return super.getInstance<ForEachEnqueueCoordinator>();
    }

    /** Highest concurrent batch publish count observed across fan-out operations. */
    public get PeakPublishConcurrency(): number {
        return this.peakPublishConcurrency;
    }

    /** Clears in-memory early-completion buffers and instrumentation counters (for tests). */
    public ResetState(): void {
        this.earlyByKey.clear();
        this.peakPublishConcurrency = 0;
    }

    /** Buffers an early completion arriving before waiting-state persistence or publish finishes. */
    public BufferEarlyCompletion(entry: EarlyCompletionEntry): void {
        const list = this.earlyByKey.get(entry.CorrelationKey) ?? [];
        list.push(entry);
        this.earlyByKey.set(entry.CorrelationKey, list);
    }

    /** Consumes and returns buffered early completions for `correlationKey` (empty array when none). */
    public ConsumeEarlyCompletions(correlationKey: string): EarlyCompletionEntry[] {
        const list = this.earlyByKey.get(correlationKey) ?? [];
        this.earlyByKey.delete(correlationKey);
        return list;
    }

    /**
     * Parses a per-item correlation key formatted as `<baseKey>:item:<index>` into `{ BaseKey, ItemIndex }`,
     * or returns `null` when the key is not a fan-out item key.
     */
    public ParseFanOutItemCorrelationKey(correlationKey: string): { BaseKey: string; ItemIndex: number } | null {
        const marker = ':item:';
        const idx = correlationKey.lastIndexOf(marker);
        if (idx <= 0) return null;
        const baseKey = correlationKey.slice(0, idx);
        const rawIndex = correlationKey.slice(idx + marker.length);
        const itemIndex = Number(rawIndex);
        if (!Number.isInteger(itemIndex) || itemIndex < 0) return null;
        return { BaseKey: baseKey, ItemIndex: itemIndex };
    }

    /**
     * Initiates bounded `ForEach` + `Enqueue` fan-out when a `ForEach` step with `enqueue` is reached:
     * registers durable fan-out state BEFORE publishing items, publishes in bounded batches, and
     * reconciles any early completions that arrived before waiting registration or mid-publish.
     */
    public async StartFanOut(params: {
        Task: MJTaskEntity;
        Payload: Record<string, unknown>;
        InputTainted: boolean;
        Provider: IMetadataProvider;
        ContextUser: UserInfo;
    }): Promise<boolean> {
        const config = ParseStepConfiguration(params.Task.Configuration);
        const forEach = config.forEach as ForEachOperation | undefined;
        const enqueue = forEach?.enqueue;
        if (!forEach || !enqueue) {
            return false;
        }

        const queueLimits = LimitsConfigResolver.Resolve().Limits.TaskGraphQueue;
        const items = Array.isArray(forEach.items)
            ? forEach.items
            : resolveCollectionItems(forEach.collectionPath ?? '', params.Payload);
        const graphRunID = params.Task.ParentID ?? params.Task.ID;
        const correlationKey = resolveBaseCorrelationKey(graphRunID, params.Task.ID, enqueue.correlationKey, params.Payload);
        const topic = enqueue.topic?.trim() || queueLimits.DefaultEnqueueTopicName;
        const maxRetries = resolveMaxRetries(enqueue.maxRetries, queueLimits.MaxEnqueueRedeliveryAttempts);
        if (items.length > queueLimits.MaxEnqueueItemsPerFanOut) {
            return this.failFanOutStep(
                params.Provider,
                params.Task,
                params.ContextUser,
                { ...newFanOutState(correlationKey, topic, 0), status: 'Publishing' },
                `ForEach + Enqueue collection length (${items.length}) exceeds MaxEnqueueItemsPerFanOut (${queueLimits.MaxEnqueueItemsPerFanOut}).`,
            );
        }

        const initialState = newFanOutState(correlationKey, topic, items.length);
        const persisted = await this.persistInitialFanOutState(
            params.Provider,
            params.Task,
            initialState,
            params.Payload,
            params.InputTainted,
            params.ContextUser,
        );
        if (!persisted) {
            return true;
        }

        if (items.length === 0) {
            await this.SettleRecordedFanOut({ TaskID: params.Task.ID, Provider: params.Provider, ContextUser: params.ContextUser });
            return true;
        }

        const publishResult = await this.publishFanOutItemsBounded(
            params.Task,
            forEach,
            enqueue,
            items,
            graphRunID,
            correlationKey,
            topic,
            maxRetries,
            params.Payload,
            params.ContextUser,
            params.Provider,
        );
        if (!publishResult.Success) {
            return this.failFanOutStep(
                params.Provider,
                params.Task,
                params.ContextUser,
                initialState,
                publishResult.ErrorMessage ?? 'Failed publishing queued fan-out items.',
            );
        }

        const stillWaiting = await this.markPublishFinished(
            params.Task.ID,
            publishResult.BatchCount,
            publishResult.PeakConcurrency,
            params.Provider,
            params.ContextUser,
        );
        if (stillWaiting) {
            await this.reconcileEarlyCompletions(params.Task.ID, correlationKey, items.length, params.Provider, params.ContextUser);
        }
        return true;
    }

    /**
     * Records completion or failure of one item in a `ForEach` + `Enqueue` fan-out idempotently.
     * Duplicate deliveries and repeated `CompleteWaitingStep` calls with the same item index are
     * deduplicated via the durable bitmap so `completedCount` is never double-counted.
     *
     * Items of one step that finish at the same time are stored by one write. The promise resolves
     * after that write is committed, and rejects when it failed, so the item can be delivered again.
     */
    public async RecordItemCompletion(params: {
        TaskID?: string;
        CorrelationKey?: string;
        ItemIndex?: number;
        Status: 'Complete' | 'Failed';
        Payload?: Record<string, unknown> | null;
        ErrorMessage?: string | null;
        Provider: IMetadataProvider;
        ContextUser: UserInfo;
    }): Promise<FanOutItemCompletionOutcome> {
        const resolved = await this.resolveTargetTask(params);
        if (!resolved) {
            if (params.CorrelationKey) {
                const parsed = this.ParseFanOutItemCorrelationKey(params.CorrelationKey);
                this.BufferEarlyCompletion({
                    CorrelationKey: parsed ? parsed.BaseKey : params.CorrelationKey,
                    ItemIndex: params.ItemIndex ?? parsed?.ItemIndex,
                    Status: params.Status,
                    Payload: params.Payload,
                    ErrorMessage: params.ErrorMessage,
                    ReceivedAt: new Date().toISOString(),
                });
                return { Success: true, DuplicateIgnored: false, FanOutSettled: false };
            }
            return refusedOutcome('Fan-out task could not be located.');
        }

        const itemIndex = resolved.ItemIndex ?? params.ItemIndex;
        if (itemIndex === undefined || !Number.isInteger(itemIndex) || itemIndex < 0) {
            return refusedOutcome('ItemIndex could not be determined.');
        }

        const { CorrelationKey, Status, Payload, ErrorMessage, Provider, ContextUser } = params;
        const completion: FanOutItemCompletion = { CorrelationKey, ItemIndex: itemIndex, Status, Payload, ErrorMessage };
        const store = (completions: FanOutItemCompletion[]) =>
            this.storeCompletions({ TaskID: resolved.TaskID, Completions: completions, Provider, ContextUser });
        if (callerHasOpenTransaction(Provider)) {
            return (await store([completion]))[0];
        }
        return this.completionWrites.Store(completionWriteKey(Provider, resolved.TaskID, ContextUser), completion, store);
    }

    /**
     * Stores completions of one fan-out in a single guarded write, in the given order, and settles the
     * step when they finish the fan-out. Returns one outcome per completion. When the write fails it
     * throws, and none of them is stored.
     */
    private async storeCompletions(params: {
        TaskID: string;
        Completions: FanOutItemCompletion[];
        /** Stores a finished fan-out without settling the step. The caller then calls `SettleRecordedFanOut`. */
        DeferSettle?: boolean;
        Provider: IMetadataProvider;
        ContextUser: UserInfo;
    }): Promise<FanOutItemCompletionOutcome[]> {
        const { TaskID, Completions, Provider, ContextUser } = params;
        const update = await UpdateWaitingStepConfigurationGuarded(Provider, TaskID, ContextUser, (task, config) => {
            const state = config.runtime?.enqueueFanOut;
            if (!state) {
                return { Save: false, Value: Completions.map((c) => this.holdCompletion(task, c)) };
            }
            const progress = new FanOutProgress(state, Boolean(config.forEach?.continueOnError));
            const outcomes = Completions.map((c) => progress.Apply(c));
            const settledBy = params.DeferSettle ? null : progress.SettledBy;
            return {
                Save: progress.Changed,
                NextConfig: config,
                Value: outcomes,
                BeforeCommit: async () => {
                    if (settledBy) await this.settleWaitingFanOutTask(Provider, task, config, state, settledBy.Payload ?? null, ContextUser);
                },
            };
        });
        if (!update.Applied) {
            return Completions.map(() => notWaitingOutcome(update.Task));
        }
        const outcomes = update.Value ?? [];
        if (!params.DeferSettle && outcomes.some((o) => o.FanOutSettled)) {
            KickTaskGraphDispatchers();
        }
        return outcomes;
    }

    /** Holds a completion in memory until the step has its fan-out state. */
    private holdCompletion(task: MJTaskEntity, completion: FanOutItemCompletion): FanOutItemCompletionOutcome {
        this.BufferEarlyCompletion({
            ...completion,
            CorrelationKey: completion.CorrelationKey ?? `${task.ParentID ?? task.ID}:${task.ID}`,
            ReceivedAt: new Date().toISOString(),
        });
        return { Success: true, DuplicateIgnored: false, FanOutSettled: false };
    }

    /**
     * Settles a waiting fan-out step whose recorded state is already `Complete` or `Failed`. A write
     * that fails is logged and leaves the step waiting, so the dispatcher's next sweep tries again.
     *
     * @returns true when this call changed the step's status
     */
    public async SettleRecordedFanOut(params: {
        TaskID: string;
        LastPayload?: Record<string, unknown> | null;
        Provider: IMetadataProvider;
        ContextUser: UserInfo;
    }): Promise<boolean> {
        let settled = false;
        try {
            await UpdateWaitingStepConfigurationGuarded(params.Provider, params.TaskID, params.ContextUser, (task, config) => {
                const state = config.runtime?.enqueueFanOut;
                if (!state || !IsFanOutFinished(state)) {
                    return { Save: false };
                }
                return {
                    Save: false,
                    BeforeCommit: async () => {
                        settled = await this.settleWaitingFanOutTask(params.Provider, task, config, state, params.LastPayload ?? null, params.ContextUser);
                    },
                };
            });
        } catch (err) {
            LogError(`[ForEachEnqueue] ${err instanceof Error ? err.message : String(err)}`);
            return false;
        }
        if (settled) {
            KickTaskGraphDispatchers();
        }
        return settled;
    }

    private async persistInitialFanOutState(
        provider: IMetadataProvider,
        task: MJTaskEntity,
        initialState: FanOutState,
        payload: Record<string, unknown>,
        inputTainted: boolean,
        contextUser: UserInfo,
    ): Promise<boolean> {
        const res = await UpdateWaitingStepConfigurationGuarded(
            provider,
            task.ID,
            contextUser,
            (_freshTask, freshConfig) => ({
                Save: true,
                NextConfig: {
                    ...freshConfig,
                    runtime: {
                        ...(freshConfig.runtime ?? {}),
                        payloadAtStart: freshConfig.runtime?.payloadAtStart ?? payload,
                        isInputTainted: freshConfig.runtime?.isInputTainted ?? inputTainted,
                        enqueueFanOut: initialState,
                    },
                },
            }),
        );
        if (res.Applied && res.Task) {
            task.Configuration = res.Task.Configuration;
        }
        return res.Applied;
    }

    private async publishFanOutItemsBounded(
        task: MJTaskEntity,
        forEach: ForEachOperation,
        enqueue: ForEachEnqueueOperation,
        items: unknown[],
        graphRunID: string,
        correlationKey: string,
        topic: string,
        maxRetries: number,
        payload: Record<string, unknown>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<{ Success: boolean; BatchCount: number; PeakConcurrency: number; ErrorMessage?: string }> {
        const limits = LimitsConfigResolver.Resolve().Limits.TaskGraphQueue;
        const publishConcurrency = EffectivePublishConcurrency(enqueue.publishConcurrency);
        const batchSize = Math.max(1, limits.EnqueuePublishBatchSize);
        const itemVar = forEach.itemVariable?.trim() || 'item';
        const handlerKey = enqueue.handlerKey?.trim() || 'TaskGraph.EnqueueItem';
        const publishedAt = new Date().toISOString();
        // Omit the fanned-out collection array from per-item messages so 10,000 items NEVER
        // multiply into 10,000 x 10,000 = 100M objects or blow broker payload ceilings.
        const itemBasePayload = {
            ...stripCollectionRoot(payload, forEach.collectionPath ?? ''),
            ...(enqueue.payloadTemplate ?? {}),
        };

        const batches: Array<TaskGraphWorkQueuePublishRequest<TaskGraphEnqueueFanOutItemPayload>[]> = [];
        for (let start = 0; start < items.length; start += batchSize) {
            const end = Math.min(items.length, start + batchSize);
            const batch: TaskGraphWorkQueuePublishRequest<TaskGraphEnqueueFanOutItemPayload>[] = [];
            for (let i = start; i < end; i++) {
                const itemCorrelationKey = BuildEnqueueCorrelationKey(graphRunID, task.ID, correlationKey, i);
                batch.push({
                    Topic: topic,
                    HandlerKey: handlerKey,
                    CorrelationId: itemCorrelationKey,
                    IdempotencyKey: itemCorrelationKey,
                    SubjectType: 'MJ: Tasks',
                    SubjectId: task.ID,
                    MaxAttempts: maxRetries + 1,
                    Payload: {
                        Kind: 'TaskGraph.EnqueueFanOutItem',
                        GraphRunID: graphRunID,
                        StepInvocationID: task.ID,
                        TaskID: task.ID,
                        TaskName: task.Name,
                        CorrelationKey: correlationKey,
                        ItemCorrelationKey: itemCorrelationKey,
                        ItemIndex: i,
                        ItemKey: String(i),
                        ItemVariable: itemVar,
                        IndexVariable: forEach.indexVariable,
                        ItemValue: items[i],
                        Topic: topic,
                        HandlerKey: enqueue.handlerKey,
                        ActionName: enqueue.actionName,
                        SubAgentName: enqueue.subAgentName,
                        ContinueOnError: Boolean(forEach.continueOnError),
                        Payload: itemBasePayload,
                        MaxRetries: maxRetries,
                        PublishedAt: publishedAt,
                    },
                });
            }
            batches.push(batch);
        }

        let active = 0;
        let peak = 0;
        let nextIdx = 0;
        let publishError: string | undefined;

        const worker = async (): Promise<void> => {
            while (!publishError) {
                const current = nextIdx++;
                if (current >= batches.length) return;
                active++;
                if (active > peak) peak = active;
                if (peak > this.peakPublishConcurrency) this.peakPublishConcurrency = peak;
                try {
                    await TaskGraphQueueRegistry.Instance.PublishWithRetry(batches[current], contextUser, provider);
                } catch (err) {
                    publishError = err instanceof Error ? err.message : String(err);
                    return;
                } finally {
                    active--;
                }
            }
        };

        const workerCount = Math.min(publishConcurrency, batches.length);
        await Promise.all(Array.from({ length: workerCount }, () => worker()));
        if (publishError) {
            return { Success: false, BatchCount: batches.length, PeakConcurrency: peak, ErrorMessage: publishError };
        }
        return { Success: true, BatchCount: batches.length, PeakConcurrency: peak };
    }

    private async markPublishFinished(
        taskID: string,
        batchCount: number,
        peakConcurrency: number,
        provider: IMetadataProvider,
        contextUser: UserInfo,
    ): Promise<boolean> {
        const res = await UpdateWaitingStepConfigurationGuarded<boolean>(
            provider,
            taskID,
            contextUser,
            (_freshTask, cfg) => {
                const fanOut = cfg.runtime?.enqueueFanOut;
                if (!fanOut || fanOut.status === 'Complete' || fanOut.status === 'Failed') {
                    return { Save: false, Value: false };
                }
                if (fanOut.status === 'Publishing') {
                    fanOut.status = 'Waiting';
                }
                fanOut.publishBatchCount = batchCount;
                fanOut.peakPublishConcurrency = peakConcurrency;
                return { Save: true, NextConfig: cfg, Value: true };
            },
        );
        return res.Applied && res.Value === true;
    }

    /**
     * Applies completions held in memory. Their messages are already acknowledged and are not sent
     * again, so they are stored before the step is settled.
     */
    private async reconcileEarlyCompletions(
        taskID: string,
        correlationKey: string,
        totalItems: number,
        provider: IMetadataProvider,
        contextUser: UserInfo,
    ): Promise<void> {
        const earlyEntries: EarlyCompletionEntry[] = [
            ...this.ConsumeEarlyCompletions(correlationKey),
        ];
        for (let i = 0; i < totalItems; i++) {
            const itemKey = `${correlationKey}:item:${i}`;
            earlyEntries.push(...this.ConsumeEarlyCompletions(itemKey));
        }
        const completions: FanOutItemCompletion[] = earlyEntries.flatMap((entry) =>
            entry.ItemIndex === undefined ? [] : [{ ...entry, CorrelationKey: correlationKey, ItemIndex: entry.ItemIndex }],
        );
        if (completions.length === 0) return;

        const outcomes = await this.storeCompletions({ TaskID: taskID, Completions: completions, DeferSettle: true, Provider: provider, ContextUser: contextUser });
        const finishedBy = completions[outcomes.findIndex((o) => o.FanOutSettled && !o.DuplicateIgnored)];
        if (finishedBy) {
            await this.SettleRecordedFanOut({ TaskID: taskID, LastPayload: finishedBy.Payload, Provider: provider, ContextUser: contextUser });
        }
    }

    /** Writes the step's terminal status from its finished fan-out state. Throws when the write did not run. */
    private async settleWaitingFanOutTask(
        provider: IMetadataProvider,
        task: MJTaskEntity,
        config: TaskStepConfiguration,
        state: FanOutState,
        lastPayload: Record<string, unknown> | null,
        contextUser: UserInfo,
    ): Promise<boolean> {
        const failed = state.status === 'Failed';
        const ownOutput = failed ? null : {
            fanOutCorrelationKey: state.correlationKey,
            totalItems: state.totalItems,
            completedItems: state.completedCount,
            failedItems: state.failedCount,
            lastPayload,
        };
        const errorMessage = failed ? (state.errorMessage ?? 'Fan-out failed.') : null;
        const outcome = await new TaskClaimStore('enqueue-fanout', 0).TryCompleteWaitingStep(
            provider,
            task.ID,
            WAITING_STEP_MARKER,
            failed ? 'Failed' : 'Complete',
            failed ? null : JSON.stringify(ComposeWaitingStepOutput(PayloadAtStartOf(config), ownOutput)),
            errorMessage,
            '{}',
            WaitingStepOutputTaint(config, ownOutput),
            ResolveServiceUser(contextUser),
        );
        if (outcome === null) {
            throw new Error(`Could not settle fan-out step '${task.ID}'.`);
        }
        if (outcome === 'Completed' && failed) {
            LogStatus(`[ForEachEnqueue] Fan-out task '${task.ID}' failed terminally: ${errorMessage}`);
        }
        return outcome === 'Completed';
    }

    /** Records the fan-out as failed, then settles the step. `newState` is used when no state is stored yet. */
    private async failFanOutStep(
        provider: IMetadataProvider,
        task: MJTaskEntity,
        contextUser: UserInfo,
        newState: FanOutState,
        message: string,
    ): Promise<boolean> {
        LogError(`[ForEachEnqueue] ${message}`);
        await UpdateWaitingStepConfigurationGuarded(provider, task.ID, contextUser, (_freshTask, config) => {
            const state = config.runtime?.enqueueFanOut ?? newState;
            if (IsFanOutFinished(state)) {
                return { Save: false };
            }
            const failedState: FanOutState = { ...state, status: 'Failed', errorMessage: message, completedAt: new Date().toISOString() };
            return { Save: true, NextConfig: { ...config, runtime: { ...(config.runtime ?? {}), enqueueFanOut: failedState } } };
        });
        await this.SettleRecordedFanOut({ TaskID: task.ID, Provider: provider, ContextUser: contextUser });
        return true;
    }

    /** Finds the step an item belongs to, or `null` when no step waits for it. Throws when the lookup fails. */
    private async resolveTargetTask(params: {
        TaskID?: string;
        CorrelationKey?: string;
        ItemIndex?: number;
        Provider: IMetadataProvider;
        ContextUser: UserInfo;
    }): Promise<{ TaskID: string; ItemIndex?: number } | null> {
        if (params.TaskID) {
            return { TaskID: params.TaskID, ItemIndex: params.ItemIndex };
        }
        if (!params.CorrelationKey) return null;
        const parsed = this.ParseFanOutItemCorrelationKey(params.CorrelationKey);
        const lookupKey = parsed ? parsed.BaseKey : params.CorrelationKey;
        const serviceUser = ResolveServiceUser(params.ContextUser);
        // Only the ID: the row also holds the whole collection, and this runs once per item.
        const res = await RunView.FromMetadataProvider(params.Provider).RunView<Pick<MJTaskEntity, 'ID'>>(
            {
                EntityName: 'MJ: Tasks',
                ExtraFilter: `CorrelationKey='${EscapeSQLString(lookupKey)}' AND StepType='ForEach' AND Status='Pending'`,
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            serviceUser,
        );
        if (!res.Success) {
            throw new Error(`Could not look up the fan-out step for '${lookupKey}': ${res.ErrorMessage}`);
        }
        const found = res.Results?.[0];
        if (!found) return null;
        return { TaskID: found.ID, ItemIndex: params.ItemIndex ?? parsed?.ItemIndex };
    }
}

/** True when every item of the fan-out is accounted for, or the fan-out has failed. */
export function IsFanOutFinished(state: FanOutState): boolean {
    return state.status === 'Complete' || state.status === 'Failed';
}

/** Applies item completions to the stored state of a fan-out, one after the other. */
class FanOutProgress {
    private readonly completed: CompactCompletionBitmap;
    private readonly failed: CompactCompletionBitmap;
    /** True when an item was counted, so the state has to be saved. */
    public Changed = false;
    /** The first completion that finished the fan-out or found it finished. The step is settled with its payload. */
    public SettledBy: FanOutItemCompletion | null = null;

    public constructor(
        private readonly state: FanOutState,
        private readonly continueOnError: boolean,
    ) {
        this.completed = new CompactCompletionBitmap(state.totalItems, state.completedBitmapHex);
        this.failed = new CompactCompletionBitmap(state.totalItems, state.failedBitmapHex);
    }

    /** Counts one completion, unless its item is already counted or the fan-out is finished. */
    public Apply(completion: FanOutItemCompletion): FanOutItemCompletionOutcome {
        if (this.SettledBy) {
            return this.settledOutcome(true);
        }
        if (!IsFanOutFinished(this.state)) {
            const { ItemIndex } = completion;
            if (ItemIndex >= this.state.totalItems) {
                return refusedOutcome(`Item ${ItemIndex} is not part of this fan-out of ${this.state.totalItems} item(s).`);
            }
            if (this.completed.Has(ItemIndex) || this.failed.Has(ItemIndex)) {
                return { Success: true, DuplicateIgnored: true, FanOutSettled: false };
            }
            this.count(completion);
        }
        if (!IsFanOutFinished(this.state)) {
            return { Success: true, DuplicateIgnored: false, FanOutSettled: false };
        }
        this.SettledBy = completion;
        return this.settledOutcome(false);
    }

    private count(completion: FanOutItemCompletion): void {
        this.Changed = true;
        if (completion.Status === 'Failed') {
            this.countFailure(completion);
        } else {
            this.completed.Mark(completion.ItemIndex);
            this.state.completedCount += 1;
            this.state.completedBitmapHex = this.completed.ToHex();
        }
        if (!IsFanOutFinished(this.state) && this.state.completedCount + this.state.failedCount >= this.state.totalItems) {
            this.finish('Complete');
        }
    }

    private countFailure(completion: FanOutItemCompletion): void {
        this.failed.Mark(completion.ItemIndex);
        this.state.failedCount += 1;
        this.state.failedBitmapHex = this.failed.ToHex();
        this.state.failedDetails = [
            ...(this.state.failedDetails ?? []).slice(-19),
            { itemIndex: completion.ItemIndex, errorMessage: completion.ErrorMessage ?? 'Queued item failed.' },
        ];
        if (!this.continueOnError) {
            this.state.errorMessage = completion.ErrorMessage ?? `Fan-out item ${completion.ItemIndex} failed.`;
            this.finish('Failed');
        }
    }

    private finish(status: 'Complete' | 'Failed'): void {
        this.state.status = status;
        this.state.completedAt = new Date().toISOString();
    }

    private settledOutcome(duplicate: boolean): FanOutItemCompletionOutcome {
        return {
            Success: true,
            DuplicateIgnored: duplicate,
            FanOutSettled: true,
            FanOutStatus: this.state.status === 'Failed' ? 'Failed' : 'Complete',
        };
    }
}

/** The outcome of a completion that was not accepted. */
function refusedOutcome(reason: string): FanOutItemCompletionOutcome {
    return { Success: false, DuplicateIgnored: false, FanOutSettled: false, ErrorMessage: reason };
}

/** The outcome of a completion for a step that no longer waits. `task` is `null` when the step is gone. */
function notWaitingOutcome(task: MJTaskEntity | null): FanOutItemCompletionOutcome {
    if (!task) return refusedOutcome('Fan-out task disappeared.');
    return { Success: true, DuplicateIgnored: true, FanOutSettled: true, FanOutStatus: task.Status === 'Complete' ? 'Complete' : 'Failed' };
}

/** Completions share a write when they are for the same step in the same database, stored as the same user. */
function completionWriteKey(provider: IMetadataProvider, taskID: string, contextUser: UserInfo): string {
    return [provider.InstanceConnectionString, NormalizeUUID(taskID), NormalizeUUID(ResolveServiceUser(contextUser).ID)].join('|');
}

/** True when the caller has a transaction open. Its completion then belongs to that transaction, not to a shared write. */
function callerHasOpenTransaction(provider: IMetadataProvider): boolean {
    return provider instanceof DatabaseProviderBase && provider.TransactionScopeCacheKey !== null;
}

/** The state of a fan-out before any item is published. A fan-out with no items is already complete. */
function newFanOutState(correlationKey: string, topic: string, totalItems: number): FanOutState {
    const emptyBitmapHex = new CompactCompletionBitmap(totalItems).ToHex();
    return {
        correlationKey,
        topic,
        totalItems,
        completedCount: 0,
        failedCount: 0,
        publishBatchCount: 0,
        peakPublishConcurrency: 0,
        completedBitmapHex: emptyBitmapHex,
        failedBitmapHex: emptyBitmapHex,
        status: totalItems === 0 ? 'Complete' : 'Publishing',
        startedAt: new Date().toISOString(),
    };
}

function resolveCollectionItems(collectionPath: string, payload: Record<string, unknown>): unknown[] {
    const trimmed = collectionPath.trim();
    const cleaned = trimmed.startsWith('payload.') ? trimmed.slice('payload.'.length) : trimmed;
    const raw = cleaned ? GetValueFromPath(payload, cleaned) : undefined;
    const candidate = raw ?? (trimmed !== cleaned ? GetValueFromPath(payload, trimmed) : undefined);
    return Array.isArray(candidate) ? candidate : [];
}

function stripCollectionRoot(payload: Record<string, unknown>, collectionPath: string): Record<string, unknown> {
    const trimmed = collectionPath.trim();
    const cleaned = trimmed.startsWith('payload.') ? trimmed.slice('payload.'.length) : trimmed;
    const topKey = cleaned.split('.')[0];
    if (!topKey || !(topKey in payload)) {
        return { ...payload };
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(payload)) {
        if (k !== topKey) out[k] = v;
    }
    return out;
}

function resolveBaseCorrelationKey(
    graphRunID: string,
    stepInvocationID: string,
    configured: string | undefined,
    payload: Record<string, unknown>,
): string {
    const raw = configured?.trim();
    if (!raw) {
        return BuildEnqueueCorrelationKey(graphRunID, stepInvocationID);
    }
    if (raw.startsWith('payload.')) {
        const val = GetValueFromPath(payload, raw.slice('payload.'.length));
        if (val !== undefined && val !== null && String(val).trim().length > 0) {
            return String(val).trim();
        }
    }
    return BuildEnqueueCorrelationKey(graphRunID, stepInvocationID, raw);
}

function resolveMaxRetries(requested: number | undefined, ceiling: number): number {
    if (typeof requested === 'number' && Number.isInteger(requested) && requested >= 0) {
        return Math.min(requested, ceiling);
    }
    return ceiling;
}
