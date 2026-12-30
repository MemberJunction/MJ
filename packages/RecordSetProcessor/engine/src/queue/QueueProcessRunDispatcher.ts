/**
 * @fileoverview Durable work-queue dispatcher for `RecordProcess.ExecutionMode = 'Queue'`.
 *
 * Implements:
 * - Atomic occurrence-first schedule claiming via `MJ: Process Schedule States` (H1)
 * - Bounded 64-char SHA-256 `LogicalItemKey` + strict materialization failure rollback (H7)
 * - Lease fencing (`LeaseToken` + `FencedGeneration` + expired-lease reclamation) &
 *   outstanding-item completion check (H2)
 * - Hard run-level cost cap enforcement (`ReservedCostUSD + SettledCostUSD <= CostCapUSD`)
 *   with pre-lease reservation & post-execution settlement (H3)
 * - RSP-1 terminal `Cancel` precedence over `Completed` and `Paused` (H4)
 * - RSP-2 resumed queued runs (`Status = Running`, incremented `ControlGeneration`) (H5)
 *
 * @module @memberjunction/record-set-processor
 */

import crypto from 'node:crypto';
import {
    type IMetadataProvider,
    LogError,
    Metadata,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import {
    MJProcessRunEntity,
    MJProcessRunItemEntity,
    MJProcessScheduleStateEntity,
    MJRecordProcessEntity,
} from '@memberjunction/core-entities';
import {
    ComputeSpreadSlot,
    ResolveSchedulePeriodInfo,
    type RecordProcessScheduleMode,
} from '@memberjunction/record-digests-base';
import type { IRecordProcessor, RecordProcessorContext, RecordRef, RecordResult } from '@memberjunction/record-set-processor-base';

/** Default lease duration in seconds before an unrenewed worker lease expires and may be reclaimed. */
function EscapeSQLString(value: string): string {
    return value.replace(/'/g, "''");
}

const DEFAULT_LEASE_SECONDS = 300; // 5-minute worker lease window balances long LLM calls against crash recovery
/** Default per-drain batch size when caller omits MaxItems. */
const DEFAULT_DRAIN_BATCH_SIZE = 25; // Bounded batch per worker poll prevents single-worker starvation
/** Safety cap on logical key length matching ProcessRunItem.LogicalItemKey NVARCHAR(200). */
const MAX_LOGICAL_ITEM_KEY_LENGTH = 200; // Matches ProcessRunItem.LogicalItemKey column width

export interface EnqueueQueueProcessRunOptions {
    Process: MJRecordProcessEntity;
    RecordRefs: readonly RecordRef[];
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
    NowUtc?: Date;
    ScheduledJobRunID?: string | null;
    DryRun?: boolean;
    /** Optional per-item cost estimate used for pre-execution budget reservation. */
    EstimatedCostPerItemUSD?: number;
}

export interface EnqueueQueueProcessRunResult {
    ProcessRunID: string;
    OccurrenceKey: string;
    EnqueuedCount: number;
    SkippedBySlotCount: number;
    AlreadyEnqueued: boolean;
}

export interface DrainQueueProcessRunOptions {
    ProcessRunID: string;
    WorkerID: string;
    Processor: IRecordProcessor;
    ProcessorContext: Omit<RecordProcessorContext, 'ProcessRunID'>;
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
    MaxItems?: number;
    LeaseSeconds?: number;
    /**
     * Upper-bound cost estimate reserved per item before execution when the run
     * has a finite `CostCapUSD`. Prevents unbudgeted paid spend (H3).
     */
    EstimatedCostPerItemUSD?: number;
}

export interface DrainQueueProcessRunResult {
    ProcessRunID: string;
    ProcessedCount: number;
    SucceededCount: number;
    FailedCount: number;
    UnchangedSkippedCount: number;
    ReviewHoldCount: number;
    StoppedByCostCap: boolean;
    StoppedByControlIntent: 'None' | 'Pause' | 'Cancel';
    RunStatus: string;
}

/** In-process mutex keyed by scope string to prevent same-process concurrent races during check-and-claim. */
class KeyedAsyncLock {
    private readonly tails = new Map<string, Promise<void>>();

    public async Run<T>(key: string, fn: () => Promise<T>): Promise<T> {
        const normalized = key.trim().toLowerCase();
        const prev = this.tails.get(normalized) ?? Promise.resolve();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const nextTail = prev.then(() => gate);
        this.tails.set(normalized, nextTail);

        await prev;
        try {
            return await fn();
        } finally {
            release();
            if (this.tails.get(normalized) === nextTail) {
                this.tails.delete(normalized);
            }
        }
    }
}

/** Computes a bounded deterministic 64-char SHA-256 logical key (fits well within NVARCHAR(200), H7). */
export function ComputeBoundedLogicalItemKey(
    processRunId: string,
    entityId: string,
    recordId: string,
): string {
    const hash = crypto
        .createHash('sha256')
        .update(`${processRunId.toLowerCase()}|${entityId.toLowerCase()}|${recordId}`, 'utf8')
        .digest('hex');
    return hash.slice(0, MAX_LOGICAL_ITEM_KEY_LENGTH);
}

interface ParsedProcessorPayload {
    ActualCostUSD?: number;
    Unchanged?: boolean;
    Status?: string;
    SourceHash?: string;
}

function parseResultPayload(result: RecordResult): ParsedProcessorPayload {
    const raw = (result as { ResultPayload?: unknown; Details?: unknown }).ResultPayload
        ?? (result as { Details?: unknown }).Details;
    let obj: Record<string, unknown> | null = null;
    if (typeof raw === 'string' && raw.trim().startsWith('{')) {
        try {
            obj = JSON.parse(raw) as Record<string, unknown>;
        } catch {
            obj = null;
        }
    } else if (raw && typeof raw === 'object') {
        obj = raw as Record<string, unknown>;
    }
    if (!obj) {
        return {};
    }
    return {
        ActualCostUSD: typeof obj['ActualCostUSD'] === 'number' ? obj['ActualCostUSD'] : undefined,
        Unchanged: obj['Unchanged'] === true || obj['ReusedExisting'] === true,
        Status: typeof obj['Status'] === 'string' ? obj['Status'] : undefined,
        SourceHash: typeof obj['SourceHash'] === 'string' ? obj['SourceHash'] : undefined,
    };
}

/**
 * Coordinates durable queue-backed execution of `MJ: Record Processes` across multiple workers
 * with atomic occurrence claiming, lease fencing, hard cost-cap admission, and RSP-1/RSP-2 control.
 */
export class QueueProcessRunDispatcher {
    private static readonly scheduleLock = new KeyedAsyncLock();
    private static readonly runLock = new KeyedAsyncLock();

    /** Pure admission check for run-level hard cost cap (`Settled + Reserved + NextReserve <= Cap`). */
    public static EvaluateCostCapAdmission(
        settledUSD: number,
        reservedUSD: number,
        nextReserveUSD: number,
        costCapUSD: number | null | undefined,
    ): { Allowed: boolean; RemainingUSD: number } {
        if (costCapUSD == null) {
            return { Allowed: true, RemainingUSD: Number.POSITIVE_INFINITY };
        }
        const cap = Math.max(0, Number(costCapUSD));
        const committed = Math.max(0, Number(settledUSD)) + Math.max(0, Number(reservedUSD));
        const remaining = Math.max(0, cap - committed);
        const needed = Math.max(0, Number(nextReserveUSD));
        if (cap === 0 && needed > 0) {
            return { Allowed: false, RemainingUSD: 0 };
        }
        if (committed + needed > cap + 1e-9) {
            return { Allowed: false, RemainingUSD: remaining };
        }
        return { Allowed: true, RemainingUSD: remaining };
    }

    /**
     * Atomically claims the schedule occurrence FIRST (H1), filters records by deterministic spread
     * slot, creates the `MJ: Process Runs` header, and materializes durable `MJ: Process Run Items`
     * with bounded SHA-256 `LogicalItemKey`s (H7). Rolls back cleanly on failure.
     */
    public async EnqueueRun(options: EnqueueQueueProcessRunOptions): Promise<EnqueueQueueProcessRunResult> {
        const md = options.Provider ?? Metadata.Provider;
        const nowUtc = options.NowUtc ?? new Date();
        const process = options.Process;
        const scheduleMode: RecordProcessScheduleMode = process.ScheduleMode ?? 'Cron';
        const periodInfo = ResolveSchedulePeriodInfo(scheduleMode, nowUtc);
        if (scheduleMode === 'LastDay' && !periodInfo.IsLastDayOfMonth) {
            // H19: LastDay cadence fires ONLY on the calendar last day of the month!
            return {
                ProcessRunID: '',
                OccurrenceKey: periodInfo.OccurrenceKey,
                EnqueuedCount: 0,
                SkippedBySlotCount: options.RecordRefs.length,
                AlreadyEnqueued: false,
            };
        }
        const spreadSeed = process.SpreadSlotSeed?.trim() || process.ID;
        const occurrenceLockKey = `sched:${process.ID}:${periodInfo.OccurrenceKey}`;

        return QueueProcessRunDispatcher.scheduleLock.Run(occurrenceLockKey, async () => {
            const rv = RunView.FromMetadataProvider(md);

            const existingOccRes = await rv.RunView<MJProcessScheduleStateEntity>(
                {
                    EntityName: 'MJ: Process Schedule States',
                    ExtraFilter: `RecordProcessID = '${EscapeSQLString(process.ID)}' AND OccurrenceKey = '${EscapeSQLString(periodInfo.OccurrenceKey)}'`,
                    MaxRows: 1,
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                options.ContextUser,
            );
            if (!existingOccRes.Success) {
                throw new Error(`Failed querying schedule state: ${existingOccRes.ErrorMessage ?? 'unknown error'}`);
            }
            if (!options.DryRun && existingOccRes.Results.length > 0 && existingOccRes.Results[0].ProcessRunID) {
                return {
                    ProcessRunID: existingOccRes.Results[0].ProcessRunID,
                    OccurrenceKey: periodInfo.OccurrenceKey,
                    EnqueuedCount: 0,
                    SkippedBySlotCount: 0,
                    AlreadyEnqueued: true,
                };
            }

            const eligibleRefs: RecordRef[] = [];
            let skippedBySlot = 0;
            for (const ref of options.RecordRefs) {
                if (periodInfo.SlotCount <= 1) {
                    eligibleRefs.push(ref);
                } else {
                    const slot = ComputeSpreadSlot(spreadSeed, process.EntityID, ref.RecordID, periodInfo.SlotCount);
                    if (slot === periodInfo.SlotIndex) {
                        eligibleRefs.push(ref);
                    } else {
                        skippedBySlot += 1;
                    }
                }
            }

            const run = await md.GetEntityObject<MJProcessRunEntity>('MJ: Process Runs', options.ContextUser);
            run.NewRecord();
            run.RecordProcessID = process.ID;
            run.ScheduledJobRunID = options.ScheduledJobRunID ?? null;
            run.EntityID = process.EntityID;
            run.TriggeredBy = options.ScheduledJobRunID ? 'Schedule' : 'Manual';
            run.SourceType = 'Queue';
            run.SourceID = process.ScopeListID ?? process.ScopeViewID ?? null;
            run.SourceFilter = process.ScopeFilter ?? null;
            run.ExecutionMode = 'Queue';
            run.ControlIntent = 'None';
            run.ControlGeneration = 1;
            run.Status = 'Pending';
            run.StartTime = nowUtc;
            run.TotalItemCount = eligibleRefs.length;
            run.ProcessedItems = 0;
            run.SuccessCount = 0;
            run.ErrorCount = 0;
            run.SkippedCount = 0;
            run.UnchangedSkippedCount = 0;
            run.ReviewHoldCount = 0;
            run.CancellationRequested = false;
            run.DryRun = options.DryRun ?? false;
            run.StartedByUserID = options.ContextUser.ID;
            run.CostCapUSD = process.RunCostCapUSD ?? null;
            run.ReservedCostUSD = 0;
            run.SettledCostUSD = 0;
            if (!(await run.Save())) {
                throw new Error(`QueueProcessRunDispatcher: failed creating ProcessRun: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }

            // H1 & H16: Claim unique schedule occurrence BEFORE materializing work items — skipped for DryRun previews!
            let state: MJProcessScheduleStateEntity | null = null;
            if (!options.DryRun) {
                state = await md.GetEntityObject<MJProcessScheduleStateEntity>('MJ: Process Schedule States', options.ContextUser);
                state.NewRecord();
                state.RecordProcessID = process.ID;
                state.OccurrenceKey = periodInfo.OccurrenceKey;
                state.PeriodKey = periodInfo.PeriodKey;
                state.SlotIndex = periodInfo.SlotIndex;
                state.SlotCount = periodInfo.SlotCount;
                state.ProcessRunID = run.ID;
                state.ScheduledForAt = nowUtc;
                state.Status = 'Running';
                if (!(await state.Save())) {
                await run.Delete().catch(() => undefined);
                const winnerRes = await rv.RunView<MJProcessScheduleStateEntity>(
                    {
                        EntityName: 'MJ: Process Schedule States',
                        ExtraFilter: `RecordProcessID = '${EscapeSQLString(process.ID)}' AND OccurrenceKey = '${EscapeSQLString(periodInfo.OccurrenceKey)}'`,
                        MaxRows: 1,
                        ResultType: 'entity_object',
                        BypassCache: true,
                    },
                    options.ContextUser,
                );
                if (winnerRes.Success && winnerRes.Results.length > 0 && winnerRes.Results[0].ProcessRunID) {
                    return {
                        ProcessRunID: winnerRes.Results[0].ProcessRunID,
                        OccurrenceKey: periodInfo.OccurrenceKey,
                        EnqueuedCount: 0,
                        SkippedBySlotCount: skippedBySlot,
                        AlreadyEnqueued: true,
                    };
                }
                    throw new Error(`QueueProcessRunDispatcher: failed claiming schedule occurrence '${periodInfo.OccurrenceKey}': ${state.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
            }

            // H7: Materialize items with bounded 64-char SHA-256 LogicalItemKey; roll back on error
            const createdItems: MJProcessRunItemEntity[] = [];
            try {
                for (let idx = 0; idx < eligibleRefs.length; idx++) {
                    const ref = eligibleRefs[idx];
                    const item = await md.GetEntityObject<MJProcessRunItemEntity>('MJ: Process Run Items', options.ContextUser);
                    item.NewRecord();
                    item.ProcessRunID = run.ID;
                    item.EntityID = ref.EntityID || process.EntityID;
                    item.RecordID = ref.RecordID;
                    item.Sequence = idx + 1;
                    item.LogicalItemKey = ComputeBoundedLogicalItemKey(run.ID, item.EntityID, ref.RecordID);
                    item.Status = 'Queued';
                    item.AttemptCount = 0;
                    item.FencedGeneration = 1;
                    item.ReservedCostUSD = 0;
                    item.SettledCostUSD = 0;
                    if (!(await item.Save())) {
                        throw new Error(`Failed materializing ProcessRunItem for RecordID '${ref.RecordID}': ${item.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                    }
                    createdItems.push(item);
                }

                run.Status = eligibleRefs.length === 0 ? 'Completed' : 'Running';
                if (eligibleRefs.length === 0) {
                    run.EndTime = new Date();
                }
                if (!(await run.Save())) {
                    throw new Error(`Failed activating ProcessRun '${run.ID}': ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
            } catch (error) {
                for (const item of createdItems) {
                    await item.Delete().catch(() => undefined);
                }
                if (state) await state.Delete().catch(() => undefined);
                await run.Delete().catch(() => undefined);
                throw error;
            }

            return {
                ProcessRunID: run.ID,
                OccurrenceKey: periodInfo.OccurrenceKey,
                EnqueuedCount: createdItems.length,
                SkippedBySlotCount: skippedBySlot,
                AlreadyEnqueued: false,
            };
        });
    }

    /**
     * Drains queued (and expired-lease) `MJ: Process Run Items` with:
     * - Atomic lease acquisition + token/generation fencing (H2)
     * - Hard run-level cost cap reservation & settlement (H3)
     * - Terminal `Cancel` precedence over `Completed` & `Paused` (H4)
     * - Resumable `Paused` -> `Running` queued execution (H5)
     */
    public async DrainRunItems(options: DrainQueueProcessRunOptions): Promise<DrainQueueProcessRunResult> {
        const md = options.Provider ?? Metadata.Provider;
        const maxItems = Math.max(1, options.MaxItems ?? DEFAULT_DRAIN_BATCH_SIZE);
        const leaseSeconds = Math.max(10, options.LeaseSeconds ?? DEFAULT_LEASE_SECONDS);
        const estimatedReserve = Math.max(0, options.EstimatedCostPerItemUSD ?? 0);

        let processed = 0;
        let succeeded = 0;
        let failed = 0;
        let unchangedSkipped = 0;
        let reviewHolds = 0;
        let stoppedByCostCap = false;
        let stoppedByControlIntent: 'None' | 'Pause' | 'Cancel' = 'None';
        let finalStatus = 'Running';

        for (let i = 0; i < maxItems; i++) {
            const leased = await QueueProcessRunDispatcher.runLock.Run(`run:${options.ProcessRunID}`, async () => {
                const run = await md.GetEntityObject<MJProcessRunEntity>('MJ: Process Runs', options.ContextUser);
                if (!(await run.Load(options.ProcessRunID))) {
                    throw new Error(`Process Run '${options.ProcessRunID}' not found`);
                }

                if (run.Status === 'Cancelled' || run.ControlIntent === 'Cancel') {
                    if (run.Status !== 'Cancelled') {
                        run.Status = 'Cancelled';
                        run.EndTime = new Date();
                        await run.Save();
                    }
                    return { kind: 'stop' as const, intent: 'Cancel' as const, status: 'Cancelled', costCap: false };
                }
                if (run.Status === 'Paused' || run.ControlIntent === 'Pause') {
                    if (run.Status !== 'Paused') {
                        run.Status = 'Paused';
                        await run.Save();
                    }
                    return { kind: 'stop' as const, intent: 'Pause' as const, status: 'Paused', costCap: false };
                }
                if (run.Status === 'Completed' || run.Status === 'Failed') {
                    return { kind: 'stop' as const, intent: 'None' as const, status: run.Status, costCap: false };
                }
                if (run.Status === 'Pending') {
                    // H1: Never drain a Pending run while EnqueueRun is still materializing items or rolling back!
                    return { kind: 'stop' as const, intent: 'None' as const, status: 'Pending', costCap: false };
                }

                const admission = QueueProcessRunDispatcher.EvaluateCostCapAdmission(
                    Number(run.SettledCostUSD ?? 0),
                    Number(run.ReservedCostUSD ?? 0),
                    estimatedReserve,
                    run.CostCapUSD,
                );
                if (!admission.Allowed) {
                    return { kind: 'stop' as const, intent: 'None' as const, status: run.Status, costCap: true };
                }

                const rv = RunView.FromMetadataProvider(md);
                const now = new Date();
                const candidatesRes = await rv.RunView<MJProcessRunItemEntity>(
                    {
                        EntityName: 'MJ: Process Run Items',
                        ExtraFilter: `ProcessRunID = '${EscapeSQLString(run.ID)}' AND Status IN ('Queued', 'Leased')`,
                        OrderBy: 'Sequence ASC, ID ASC',
                        MaxRows: 20,
                        ResultType: 'entity_object',
                        BypassCache: true,
                    },
                    options.ContextUser,
                );
                if (!candidatesRes.Success) {
                    throw new Error(`Failed querying ProcessRunItems: ${candidatesRes.ErrorMessage ?? 'unknown error'}`);
                }

                const claimable = candidatesRes.Results.find((item) => {
                    if (item.Status === 'Queued') return true;
                    if (item.Status === 'Leased' && item.LeaseExpiresAt) {
                        return new Date(item.LeaseExpiresAt).getTime() <= now.getTime();
                    }
                    return false;
                });

                if (!claimable) {
                    // H2: Only complete if ZERO Queued AND ZERO active Leased items remain!
                    const stillOutstanding = candidatesRes.Results.length > 0;
                    if (!stillOutstanding) {
                        const freshCheck = await md.GetEntityObject<MJProcessRunEntity>('MJ: Process Runs', options.ContextUser);
                        await freshCheck.Load(run.ID);
                        const latestIntent = freshCheck.ControlIntent;
                        if (latestIntent === 'Cancel' || freshCheck.Status === 'Cancelled') {
                            run.Status = 'Cancelled';
                        } else if (latestIntent === 'Pause') {
                            run.Status = 'Paused';
                        } else {
                            run.Status = 'Completed';
                        }
                        run.EndTime = new Date();
                        await run.Save();
                    }
                    return { kind: 'empty' as const, status: run.Status };
                }

                const leaseToken = crypto.randomUUID();
                const fencedGen = Number(run.ControlGeneration ?? 1);
                const prevReservedOnItem = Number(claimable.ReservedCostUSD ?? 0);
                claimable.Status = 'Leased';
                claimable.WorkerID = options.WorkerID;
                claimable.LeaseToken = leaseToken;
                claimable.LeaseExpiresAt = new Date(now.getTime() + leaseSeconds * 1000);
                claimable.FencedGeneration = fencedGen;
                claimable.AttemptCount = Number(claimable.AttemptCount ?? 0) + 1;
                claimable.StartedAt = claimable.StartedAt ?? now;
                claimable.ReservedCostUSD = estimatedReserve;
                if (!(await claimable.Save())) {
                    return { kind: 'retry' as const, status: run.Status };
                }
                // H2: Confirm our LeaseToken actually persisted (defends against concurrent cross-process lease overwrites)
                const verifyItem = await md.GetEntityObject<MJProcessRunItemEntity>('MJ: Process Run Items', options.ContextUser);
                if (!(await verifyItem.Load(claimable.ID)) || verifyItem.LeaseToken !== leaseToken || verifyItem.FencedGeneration !== fencedGen) {
                    return { kind: 'retry' as const, status: run.Status };
                }

                run.ReservedCostUSD = Math.max(0, Number(run.ReservedCostUSD ?? 0) - prevReservedOnItem) + estimatedReserve;
                await run.Save();

                return {
                    kind: 'leased' as const,
                    item: claimable,
                    leaseToken,
                    fencedGen,
                    reservedUSD: estimatedReserve,
                };
            });

            if (leased.kind === 'stop') {
                stoppedByControlIntent = leased.intent;
                stoppedByCostCap = leased.costCap;
                finalStatus = leased.status;
                break;
            }
            if (leased.kind === 'empty') {
                finalStatus = leased.status;
                break;
            }
            if (leased.kind === 'retry') {
                continue;
            }

            let itemResult: RecordResult;
            try {
                itemResult = await options.Processor.ProcessRecord(
                    { EntityID: leased.item.EntityID, RecordID: leased.item.RecordID },
                    {
                        ...options.ProcessorContext,
                        ProcessRunID: options.ProcessRunID,
                    },
                );
            } catch (error) {
                itemResult = {
                    Status: 'Failed',
                    ErrorMessage: error instanceof Error ? error.message : String(error),
                };
            }

            const payload = parseResultPayload(itemResult);
            const rawCost = payload.ActualCostUSD !== undefined ? Math.max(0, payload.ActualCostUSD) : leased.reservedUSD;
            const isUnchanged = itemResult.Status === 'Skipped' && payload.Unchanged === true;
            const isReviewHold = payload.Status === 'Identity Review';

            const settlement = await QueueProcessRunDispatcher.runLock.Run(`run:${options.ProcessRunID}`, async () => {
                const freshRun = await md.GetEntityObject<MJProcessRunEntity>('MJ: Process Runs', options.ContextUser);
                if (!(await freshRun.Load(options.ProcessRunID))) {
                    return { settled: false, status: 'Failed', intent: 'None' as const, costCapHit: false, itemStatus: 'Failed' as MJProcessRunItemEntity['Status'] };
                }
                const freshItem = await md.GetEntityObject<MJProcessRunItemEntity>('MJ: Process Run Items', options.ContextUser);
                if (!(await freshItem.Load(leased.item.ID))) {
                    return { settled: false, status: freshRun.Status, intent: 'None' as const, costCapHit: false, itemStatus: 'Failed' as MJProcessRunItemEntity['Status'] };
                }

                // H2: Token + generation fencing — if lease was reclaimed by another worker, refuse stale settlement
                if (freshItem.Status !== 'Leased' || freshItem.LeaseToken !== leased.leaseToken || freshItem.FencedGeneration !== leased.fencedGen) {
                    LogError(`QueueProcessRunDispatcher: stale worker '${options.WorkerID}' lease token mismatch on item '${freshItem.ID}'; skipping settlement`);
                    return { settled: false, status: freshRun.Status, intent: 'None' as const, costCapHit: false, itemStatus: freshItem.Status };
                }

                // H3: Enforce hard run cost cap on actual settlement too
                const cap = freshRun.CostCapUSD != null ? Math.max(0, Number(freshRun.CostCapUSD)) : null;
                const currentSettled = Number(freshRun.SettledCostUSD ?? 0);
                const overCap = cap !== null && (currentSettled + rawCost > cap + 1e-9);

                let nextItemStatus: MJProcessRunItemEntity['Status'];
                if (overCap) {
                    nextItemStatus = 'Cancelled';
                } else if (isReviewHold) {
                    nextItemStatus = 'Review Hold';
                } else if (isUnchanged) {
                    nextItemStatus = 'Skipped Unchanged';
                } else if (itemResult.Status === 'Succeeded' || itemResult.Status === 'Skipped') {
                    nextItemStatus = 'Completed';
                } else {
                    nextItemStatus = 'Failed';
                }

                freshItem.Status = nextItemStatus;
                freshItem.SettledCostUSD = overCap ? 0 : rawCost;
                freshItem.ReservedCostUSD = 0;
                freshItem.SourceHash = payload.SourceHash ?? null;
                freshItem.CompletedAt = new Date();
                freshItem.ErrorMessage = overCap
                    ? `Blocked by hard run cost cap ($${cap?.toFixed(2)})`
                    : (itemResult.ErrorMessage ?? null);
                await freshItem.Save();

                freshRun.ReservedCostUSD = Math.max(0, Number(freshRun.ReservedCostUSD ?? 0) - leased.reservedUSD);
                freshRun.SettledCostUSD = currentSettled + (overCap ? 0 : rawCost);
                freshRun.ProcessedItems = Number(freshRun.ProcessedItems ?? 0) + 1;
                freshRun.LastProcessedOffset = freshItem.Sequence;
                freshRun.LastProcessedKey = freshItem.RecordID;

                if (nextItemStatus === 'Completed') {
                    freshRun.SuccessCount = Number(freshRun.SuccessCount ?? 0) + 1;
                } else if (nextItemStatus === 'Skipped Unchanged') {
                    freshRun.SkippedCount = Number(freshRun.SkippedCount ?? 0) + 1;
                    freshRun.UnchangedSkippedCount = Number(freshRun.UnchangedSkippedCount ?? 0) + 1;
                } else if (nextItemStatus === 'Review Hold') {
                    freshRun.ReviewHoldCount = Number(freshRun.ReviewHoldCount ?? 0) + 1;
                } else {
                    freshRun.ErrorCount = Number(freshRun.ErrorCount ?? 0) + 1;
                }

                // H4: Check terminal Cancel BEFORE checking completion!
                if (freshRun.ControlIntent === 'Cancel' || freshRun.Status === 'Cancelled') {
                    freshRun.Status = 'Cancelled';
                    freshRun.EndTime = new Date();
                    await freshRun.Save();
                    return { settled: true, status: 'Cancelled', intent: 'Cancel' as const, costCapHit: overCap, itemStatus: nextItemStatus };
                }
                if (freshRun.ControlIntent === 'Pause') {
                    freshRun.Status = 'Paused';
                    await freshRun.Save();
                    return { settled: true, status: 'Paused', intent: 'Pause' as const, costCapHit: overCap, itemStatus: nextItemStatus };
                }

                const rv = RunView.FromMetadataProvider(md);
                const remRes = await rv.RunView<{ ID: string }>(
                    {
                        EntityName: 'MJ: Process Run Items',
                        ExtraFilter: `ProcessRunID = '${EscapeSQLString(freshRun.ID)}' AND Status IN ('Queued', 'Leased')`,
                        MaxRows: 1,
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                    options.ContextUser,
                );
                const hasMore = !remRes.Success || remRes.Results.length > 0;
                // H4: Reload latest run control intent AFTER outstanding-item check so late Cancel ALWAYS wins!
                const finalRunCheck = await md.GetEntityObject<MJProcessRunEntity>('MJ: Process Runs', options.ContextUser);
                const reloaded = await finalRunCheck.Load(freshRun.ID);
                if (reloaded && (finalRunCheck.ControlIntent === 'Cancel' || finalRunCheck.Status === 'Cancelled')) {
                    freshRun.ControlIntent = 'Cancel';
                    freshRun.Status = 'Cancelled';
                    freshRun.EndTime = new Date();
                    await freshRun.Save();
                    return { settled: true, status: 'Cancelled', intent: 'Cancel' as const, costCapHit: overCap, itemStatus: nextItemStatus };
                }
                if (reloaded && finalRunCheck.ControlIntent === 'Pause') {
                    freshRun.ControlIntent = 'Pause';
                    freshRun.Status = 'Paused';
                    await freshRun.Save();
                    return { settled: true, status: 'Paused', intent: 'Pause' as const, costCapHit: overCap, itemStatus: nextItemStatus };
                }
                if (!hasMore && !overCap) {
                    freshRun.Status = 'Completed';
                    freshRun.EndTime = new Date();
                } else if (overCap) {
                    freshRun.Status = 'Paused';
                }
                await freshRun.Save();
                return { settled: true, status: freshRun.Status, intent: 'None' as const, costCapHit: overCap, itemStatus: nextItemStatus };
            });

            if (settlement.settled) {
                processed += 1;
                if (settlement.itemStatus === 'Completed') succeeded += 1;
                else if (settlement.itemStatus === 'Failed') failed += 1;
                else if (settlement.itemStatus === 'Skipped Unchanged') unchangedSkipped += 1;
                else if (settlement.itemStatus === 'Review Hold') reviewHolds += 1;
            }
            finalStatus = settlement.status;
            if (settlement.intent !== 'None') {
                stoppedByControlIntent = settlement.intent;
                break;
            }
            if (settlement.costCapHit) {
                stoppedByCostCap = true;
                break;
            }
            if (finalStatus === 'Completed' || finalStatus === 'Cancelled' || finalStatus === 'Paused') {
                break;
            }
        }

        return {
            ProcessRunID: options.ProcessRunID,
            ProcessedCount: processed,
            SucceededCount: succeeded,
            FailedCount: failed,
            UnchangedSkippedCount: unchangedSkipped,
            ReviewHoldCount: reviewHolds,
            StoppedByCostCap: stoppedByCostCap,
            StoppedByControlIntent: stoppedByControlIntent,
            RunStatus: finalStatus,
        };
    }
}
