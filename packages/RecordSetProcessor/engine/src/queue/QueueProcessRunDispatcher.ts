/**
 * @fileoverview Durable work-queue dispatcher for `RecordProcess.ExecutionMode = 'Queue'`.
 *
 * Implements:
 * - Atomic occurrence-first schedule claiming & committed materialization gating (H1)
 * - Bounded 64-char SHA-256 `LogicalItemKey` + strict materialization failure rollback (H7)
 * - Atomic SQL / provider-locked lease acquisition & full run+item generation fencing (H2)
 * - Hard run-level cost cap admission, non-zero default reservation on finite caps,
 *   allowance propagation (`MaxCostUSD`), and faithful actual spend accounting (H3)
 * - Shared row-locked / provider-locked finalization where terminal `Cancel` always wins (H4)
 * - Persisted `DryRun` header enforcement & execution-context validation (H16)
 *
 * @module @memberjunction/record-set-processor
 */

import crypto from 'node:crypto';
import {
    DatabaseProviderBase,
    type IMetadataProvider,
    LogError,
    Metadata,
    RunInEntityTransaction,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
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
import {
    GetProviderScopedLock,
    RunWithProcessRunLock,
    TryAtomicSqlLeaseClaim,
    TryAtomicSqlLeaseRenew,
    TryAtomicSqlLeaseSettle,
} from './ProcessRunLock';

function EscapeSQLString(value: string): string {
    return value.replace(/'/g, "''");
}

const DEFAULT_LEASE_SECONDS = 300; // 5-minute worker lease window balances long LLM calls against crash recovery
const DEFAULT_DRAIN_BATCH_SIZE = 25; // Bounded batch per worker poll prevents single-worker starvation
const MAX_LOGICAL_ITEM_KEY_LENGTH = 200; // Matches ProcessRunItem.LogicalItemKey column width
/** Conservative non-zero reservation floor when a run has a finite CostCapUSD and caller omits EstimatedCostPerItemUSD (H3). */
const DEFAULT_FINITE_CAP_RESERVATION_USD = 0.01;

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
     * has a finite `CostCapUSD`. When omitted on a finite-cap non-dry-run, a conservative
     * non-zero floor (`$0.01`) is reserved so zero-cap runs cannot execute paid work (H3).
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
 * with atomic occurrence claiming, row-locked lease fencing, hard cost-cap admission, and RSP-1/RSP-2 control.
 */
export class QueueProcessRunDispatcher {
    /** Tracks item IDs actively executing in-process so Pause/Resume never causes duplicate concurrent execution (H2). */
    private static readonly activeInProcessItems = new Set<string>();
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
     * slot, creates the `MJ: Process Runs` header (`TotalItemCount = null` until committed), and
     * materializes durable `MJ: Process Run Items` with bounded SHA-256 `LogicalItemKey`s (H7).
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
        const providerLock = GetProviderScopedLock(md);

        return providerLock.Run(occurrenceLockKey, async () => {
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

            const txProvider = md instanceof DatabaseProviderBase ? md : null;
            return RunInEntityTransaction(txProvider, async () => {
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
                // H1: TotalItemCount stays null until ALL items are committed so no worker or resume can activate an unfinished run!
                run.TotalItemCount = null;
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

                    // H4: Serialize activation through the EXACT same RunWithProcessRunLock used by Cancel so empty-run activation can NEVER overwrite Cancel!
                    await RunWithProcessRunLock(run.ID, md, options.ContextUser, async (txUnit) => {
                        const activeUnit = txUnit ?? md;
                        const activation = await activeUnit.GetEntityObject<MJProcessRunEntity>('MJ: Process Runs', options.ContextUser);
                        const loadedRun = (await activation.Load(run.ID)) ? activation : run;
                        if (loadedRun.ControlIntent === 'Cancel' || loadedRun.Status === 'Cancelled') {
                            throw new Error(`ProcessRun '${run.ID}' was cancelled during item materialization`);
                        }
                        loadedRun.TotalItemCount = createdItems.length;
                        loadedRun.Status = eligibleRefs.length === 0 ? 'Completed' : 'Running';
                        if (eligibleRefs.length === 0) {
                            loadedRun.EndTime = new Date();
                        }
                        if (!(await loadedRun.Save())) {
                            throw new Error(`Failed activating ProcessRun '${run.ID}': ${loadedRun.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                        }
                    });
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
        });
    }

    /**
     * Drains queued (and expired-lease) `MJ: Process Run Items` with:
     * - Committed-materialization guard (H1)
     * - Row-locked / conditional SQL lease acquisition + item/run generation fencing (H2)
     * - Non-zero default finite-cap reservation, `MaxCostUSD` propagation, & faithful actual spend settlement (H3)
     * - Row-locked terminal `Cancel` precedence over `Completed` & `Paused` (H4)
     * - Persisted `DryRun` header enforcement & context compatibility checks (H16)
     */
    public async DrainRunItems(options: DrainQueueProcessRunOptions): Promise<DrainQueueProcessRunResult> {
        const md = options.Provider ?? Metadata.Provider;
        const maxItems = Math.max(1, options.MaxItems ?? DEFAULT_DRAIN_BATCH_SIZE);
        const leaseSeconds = Math.max(10, options.LeaseSeconds ?? DEFAULT_LEASE_SECONDS);

        let processed = 0;
        let succeeded = 0;
        let failed = 0;
        let unchangedSkipped = 0;
        let reviewHolds = 0;
        let stoppedByCostCap = false;
        let stoppedByControlIntent: 'None' | 'Pause' | 'Cancel' = 'None';
        let finalStatus = 'Running';

        for (let i = 0; i < maxItems; i++) {
            const leased = await RunWithProcessRunLock(options.ProcessRunID, md, options.ContextUser, async (txUnit) => {
                const unit = txUnit ?? md;
                const run = await unit.GetEntityObject<MJProcessRunEntity>('MJ: Process Runs', options.ContextUser);
                if (!(await run.Load(options.ProcessRunID))) {
                    throw new Error(`Process Run '${options.ProcessRunID}' not found`);
                }

                // H16: Validate worker execution context compatibility against persisted run header
                const runDryRun = Boolean(run.DryRun);
                if (options.ProcessorContext.DryRun === true && !runDryRun) {
                    throw new Error(`Incompatible worker context: DryRun=true worker cannot drain live Process Run '${run.ID}'`);
                }
                if (options.ProcessorContext.EntityID && run.EntityID && !UUIDsEqual(options.ProcessorContext.EntityID, run.EntityID)) {
                    throw new Error(`Incompatible worker context: EntityID does not match Process Run '${run.ID}'`);
                }

                if (run.Status === 'Cancelled' || run.ControlIntent === 'Cancel') {
                    if (run.Status !== 'Cancelled') {
                        run.Status = 'Cancelled';
                        run.EndTime = new Date();
                        await run.Save();
                    }
                    return { kind: 'stop' as const, intent: 'Cancel' as const, status: 'Cancelled', costCap: false };
                }
                // H1: Check Pending / unmaterialized readiness BEFORE Pause so an unfinished run can NEVER transition to Paused or dispatch!
                if (run.Status === 'Pending' || run.TotalItemCount == null) {
                    return { kind: 'stop' as const, intent: 'None' as const, status: 'Pending', costCap: false };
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

                const rv = RunView.FromMetadataProvider(unit);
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
                    // H2: Never redispatch an item whose prior attempt is still actively executing in-process!
                    if (QueueProcessRunDispatcher.activeInProcessItems.has(item.ID)) {
                        return false;
                    }
                    if (item.Status === 'Queued') return true;
                    if (item.Status === 'Leased' && item.LeaseExpiresAt) {
                        return new Date(item.LeaseExpiresAt).getTime() <= now.getTime();
                    }
                    return false;
                });

                if (!claimable) {
                    // H2 & H4: Only complete if ZERO Queued AND ZERO active Leased items remain, inside the SAME ProcessRun row lock!
                    const stillOutstanding = candidatesRes.Results.length > 0;
                    if (!stillOutstanding) {
                        const freshCheck = await unit.GetEntityObject<MJProcessRunEntity>('MJ: Process Runs', options.ContextUser);
                        const reloaded = await freshCheck.Load(run.ID);
                        const latest = reloaded ? freshCheck : run;
                        if (latest.ControlIntent === 'Cancel' || latest.Status === 'Cancelled') {
                            latest.Status = 'Cancelled';
                        } else if (latest.ControlIntent === 'Pause') {
                            latest.Status = 'Paused';
                        } else {
                            latest.Status = 'Completed';
                        }
                        if (latest.Status === 'Completed' || latest.Status === 'Cancelled') {
                            latest.EndTime = new Date();
                        }
                        await latest.Save();
                        return { kind: 'empty' as const, status: latest.Status };
                    }
                    return { kind: 'empty' as const, status: run.Status };
                }

                // H24 & H3: BEFORE requiring fresh admission, reconcile any durable terminal digest (Ready/Limited/Unchanged EVEN IF request is still Pending,
                // OR Failed/Cancelled expired attempt whose reservation must be released before fresh admission)!
                if (!runDryRun && claimable.LogicalItemKey) {
                    const reconciled = await this.tryReconcileDurableCompletedItem({
                        unit,
                        run,
                        item: claimable,
                        contextUser: options.ContextUser,
                    });
                    if (reconciled) {
                        if (reconciled.releasedForRetry) {
                            return { kind: 'retry' as const, status: reconciled.status };
                        }
                        return { kind: 'reconciled' as const, status: reconciled.status, itemStatus: reconciled.itemStatus, costCap: reconciled.costCapHit };
                    }
                }

                const prevReservedOnItem = Number(claimable.ReservedCostUSD ?? 0);
                // H3: If reclaiming an expired Leased item whose prior attempt's spend is NOT yet reconciled, keep prevReservedOnItem accounted
                // in ReservedCostUSD (do NOT release it as free budget for subsequent records until the prior attempt is resolved)!
                const isExpiredReclaim = claimable.Status === 'Leased' && prevReservedOnItem > 0;
                const reservedForAdmission = isExpiredReclaim
                    ? Number(run.ReservedCostUSD ?? 0)
                    : Math.max(0, Number(run.ReservedCostUSD ?? 0) - prevReservedOnItem);
                const reservedExcludingReclaimed = reservedForAdmission;

                // H3: Reserve the ENTIRE enforceable spending allowance granted to this worker (allowanceUSD === effectiveReserve!)
                // so concurrent workers can NEVER receive overlapping spending budgets!
                const hasFiniteCap = run.CostCapUSD != null;
                const effectiveReserve = runDryRun
                    ? 0
                    : options.EstimatedCostPerItemUSD != null
                        ? Math.max(0, options.EstimatedCostPerItemUSD)
                        : hasFiniteCap
                            ? DEFAULT_FINITE_CAP_RESERVATION_USD
                            : 0;

                const admission = QueueProcessRunDispatcher.EvaluateCostCapAdmission(
                    Number(run.SettledCostUSD ?? 0),
                    reservedForAdmission,
                    effectiveReserve,
                    run.CostCapUSD,
                );
                if (!admission.Allowed) {
                    return { kind: 'stop' as const, intent: 'None' as const, status: run.Status, costCap: true };
                }

                const leaseToken = crypto.randomUUID();
                const fencedGen = Number(run.ControlGeneration ?? 1);
                const leaseExpiresAt = new Date(now.getTime() + leaseSeconds * 1000);
                const prevItemState = {
                    Status: claimable.Status,
                    WorkerID: claimable.WorkerID,
                    LeaseToken: claimable.LeaseToken,
                    LeaseExpiresAt: claimable.LeaseExpiresAt,
                    FencedGeneration: claimable.FencedGeneration,
                    AttemptCount: claimable.AttemptCount,
                    ReservedCostUSD: claimable.ReservedCostUSD,
                };

                // H2: Atomic conditional SQL claim on real DBs; locked fresh re-check on non-DB providers
                if (unit instanceof DatabaseProviderBase) {
                    const claimed = await TryAtomicSqlLeaseClaim({
                        provider: unit,
                        user: options.ContextUser,
                        itemId: claimable.ID,
                        workerId: options.WorkerID,
                        leaseToken,
                        leaseExpiresAt,
                        fencedGeneration: fencedGen,
                        reservedCostUSD: effectiveReserve,
                        now,
                    });
                    if (!claimed) {
                        return { kind: 'retry' as const, status: run.Status };
                    }
                } else {
                    const freshCandidate = await unit.GetEntityObject<MJProcessRunItemEntity>('MJ: Process Run Items', options.ContextUser);
                    if (!(await freshCandidate.Load(claimable.ID))) {
                        return { kind: 'retry' as const, status: run.Status };
                    }
                    const stillClaimable = freshCandidate.Status === 'Queued'
                        || (freshCandidate.Status === 'Leased' && freshCandidate.LeaseExpiresAt != null && new Date(freshCandidate.LeaseExpiresAt).getTime() <= now.getTime());
                    if (!stillClaimable) {
                        return { kind: 'retry' as const, status: run.Status };
                    }
                    freshCandidate.Status = 'Leased';
                    freshCandidate.WorkerID = options.WorkerID;
                    freshCandidate.LeaseToken = leaseToken;
                    freshCandidate.LeaseExpiresAt = leaseExpiresAt;
                    freshCandidate.FencedGeneration = fencedGen;
                    freshCandidate.AttemptCount = Number(freshCandidate.AttemptCount ?? 0) + 1;
                    freshCandidate.StartedAt = freshCandidate.StartedAt ?? now;
                    freshCandidate.ReservedCostUSD = effectiveReserve;
                    if (!(await freshCandidate.Save())) {
                        return { kind: 'retry' as const, status: run.Status };
                    }
                }

                // H3: Enforceable allowance granted to worker equals its exact atomic reservation (never overlapping!)
                const allowanceUSD = hasFiniteCap ? effectiveReserve : undefined;
                run.ReservedCostUSD = reservedExcludingReclaimed + effectiveReserve;
                if (!(await run.Save())) {
                    // Roll back item lease on failed header reservation save!
                    const rollbackItem = await unit.GetEntityObject<MJProcessRunItemEntity>('MJ: Process Run Items', options.ContextUser);
                    if (await rollbackItem.Load(claimable.ID)) {
                        rollbackItem.Status = prevItemState.Status;
                        rollbackItem.WorkerID = prevItemState.WorkerID;
                        rollbackItem.LeaseToken = prevItemState.LeaseToken;
                        rollbackItem.LeaseExpiresAt = prevItemState.LeaseExpiresAt;
                        rollbackItem.FencedGeneration = prevItemState.FencedGeneration;
                        rollbackItem.AttemptCount = prevItemState.AttemptCount;
                        rollbackItem.ReservedCostUSD = prevItemState.ReservedCostUSD;
                        await rollbackItem.Save().catch(() => undefined);
                    }
                    throw new Error(`Failed persisting cost reservation on Process Run '${run.ID}'`);
                }

                return {
                    kind: 'leased' as const,
                    itemId: claimable.ID,
                    logicalItemKey: claimable.LogicalItemKey,
                    entityId: claimable.EntityID,
                    recordId: claimable.RecordID,
                    sequence: claimable.Sequence,
                    leaseToken,
                    fencedGen,
                    reservedUSD: effectiveReserve,
                    allowanceUSD,
                    dryRun: runDryRun,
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
            if (leased.kind === 'reconciled') {
                processed += 1;
                if (leased.itemStatus === 'Completed') succeeded += 1;
                else if (leased.itemStatus === 'Skipped Unchanged') unchangedSkipped += 1;
                finalStatus = leased.status;
                if (leased.costCap) {
                    stoppedByCostCap = true;
                    break;
                }
                if (finalStatus === 'Completed' || finalStatus === 'Cancelled' || finalStatus === 'Paused') {
                    break;
                }
                continue;
            }
            if (leased.kind === 'retry') {
                continue;
            }

            // H2, H3 & H16: Conditional lease heartbeat keeps active lease alive during long execution (preventing duplicate reclaim),
            // aborts Signal immediately if lease is lost, propagates durable item-level DeliveryID idempotency key, persisted DryRun, and exact reserved MaxCostUSD!
            const leaseAbort = new AbortController();
            const callerSignal = options.ProcessorContext.Signal;
            const onCallerAbort = () => leaseAbort.abort(callerSignal?.reason);
            if (callerSignal) {
                if (callerSignal.aborted) {
                    leaseAbort.abort(callerSignal.reason);
                } else {
                    callerSignal.addEventListener('abort', onCallerAbort, { once: true });
                }
            }
            const renewIntervalMs = Math.max(250, Math.floor((leaseSeconds * 1000) / 3));
            const heartbeatTimer = setInterval(() => {
                void this.renewItemLease({
                    processRunId: options.ProcessRunID,
                    itemId: leased.itemId,
                    leaseToken: leased.leaseToken,
                    fencedGen: leased.fencedGen,
                    leaseSeconds,
                    provider: md,
                    contextUser: options.ContextUser,
                }).then((ok) => {
                    if (!ok && !leaseAbort.signal.aborted) {
                        leaseAbort.abort(new Error('Worker lease lost or fenced during execution'));
                    }
                }).catch(() => undefined);
            }, renewIntervalMs);

            QueueProcessRunDispatcher.activeInProcessItems.add(leased.itemId);
            let itemResult: RecordResult;
            try {
                itemResult = await options.Processor.ProcessRecord(
                    { EntityID: leased.entityId, RecordID: leased.recordId, DeliveryID: leased.logicalItemKey },
                    {
                        ...options.ProcessorContext,
                        ProcessRunID: options.ProcessRunID,
                        DeliveryID: leased.logicalItemKey,
                        Signal: leaseAbort.signal,
                        DryRun: leased.dryRun,
                        MaxCostUSD: leased.dryRun ? 0 : leased.allowanceUSD,
                    },
                );
            } catch (error) {
                itemResult = {
                    Status: 'Failed',
                    ErrorMessage: error instanceof Error ? error.message : String(error),
                };
            } finally {
                QueueProcessRunDispatcher.activeInProcessItems.delete(leased.itemId);
                clearInterval(heartbeatTimer);
                if (callerSignal) {
                    callerSignal.removeEventListener('abort', onCallerAbort);
                }
            }

            const payload = parseResultPayload(itemResult);
            const rawCost = leased.dryRun
                ? 0
                : (payload.ActualCostUSD !== undefined ? Math.max(0, payload.ActualCostUSD) : leased.reservedUSD);
            const isUnchanged = itemResult.Status === 'Skipped' && payload.Unchanged === true;
            const isReviewHold = payload.Status === 'Identity Review';

            const settlement = await RunWithProcessRunLock(options.ProcessRunID, md, options.ContextUser, async (txUnit) => {
                const unit = txUnit ?? md;
                const freshRun = await unit.GetEntityObject<MJProcessRunEntity>('MJ: Process Runs', options.ContextUser);
                if (!(await freshRun.Load(options.ProcessRunID))) {
                    return { settled: false, status: 'Failed', intent: 'None' as const, costCapHit: false, itemStatus: 'Failed' as MJProcessRunItemEntity['Status'] };
                }
                const freshItem = await unit.GetEntityObject<MJProcessRunItemEntity>('MJ: Process Run Items', options.ContextUser);
                if (!(await freshItem.Load(leased.itemId))) {
                    return { settled: false, status: freshRun.Status, intent: 'None' as const, costCapHit: false, itemStatus: 'Failed' as MJProcessRunItemEntity['Status'] };
                }

                // H2: Require matching item status, lease token, item generation, AND current run control generation!
                const generationMismatch = Number(freshItem.FencedGeneration) !== leased.fencedGen
                    || Number(freshRun.ControlGeneration ?? 1) !== leased.fencedGen;
                if (freshItem.Status !== 'Leased' || freshItem.LeaseToken !== leased.leaseToken || generationMismatch) {
                    LogError(`QueueProcessRunDispatcher: stale worker '${options.WorkerID}' fenced out on item '${freshItem.ID}' (itemGen=${freshItem.FencedGeneration}, runGen=${freshRun.ControlGeneration}, leasedGen=${leased.fencedGen})`);
                    // H24 & H3: Atomically reconcile stranded reservation & incurred spend; roll back item if header save fails!
                    let headerDirty = false;
                    let savedItemPrev: { Status: MJProcessRunItemEntity['Status']; LeaseToken: string | null; LeaseExpiresAt: Date | null; ReservedCostUSD: number; SettledCostUSD: number } | null = null;
                    // H3: If THIS worker still owns the exact LeaseToken, 100% of rawCost is this distinct attempt's new spend!
                    const stillOwnsAttempt = freshItem.Status === 'Leased' && freshItem.LeaseToken === leased.leaseToken;
                    const alreadyReconciledCost = Number(freshItem.SettledCostUSD ?? 0);
                    const incrementalCost = stillOwnsAttempt
                        ? rawCost
                        : Math.max(0, rawCost - alreadyReconciledCost);

                    if (stillOwnsAttempt) {
                        const prevRes = Number(freshItem.ReservedCostUSD ?? leased.reservedUSD);
                        savedItemPrev = {
                            Status: freshItem.Status,
                            LeaseToken: freshItem.LeaseToken,
                            LeaseExpiresAt: freshItem.LeaseExpiresAt,
                            ReservedCostUSD: prevRes,
                            SettledCostUSD: alreadyReconciledCost,
                        };
                        freshItem.Status = 'Queued';
                        freshItem.LeaseToken = null;
                        freshItem.LeaseExpiresAt = null;
                        freshItem.ReservedCostUSD = 0;
                        if (incrementalCost > 0) {
                            freshItem.SettledCostUSD = alreadyReconciledCost + incrementalCost;
                        }
                        if (!(await freshItem.Save())) {
                            return { settled: false, fenced: true, status: freshRun.Status, intent: 'None' as const, costCapHit: false, itemStatus: freshItem.Status };
                        }
                        freshRun.ReservedCostUSD = Math.max(0, Number(freshRun.ReservedCostUSD ?? 0) - prevRes);
                        headerDirty = true;
                    }
                    if (incrementalCost > 0) {
                        freshRun.SettledCostUSD = Number(freshRun.SettledCostUSD ?? 0) + incrementalCost;
                        headerDirty = true;
                    }
                    const staleCap = freshRun.CostCapUSD != null ? Math.max(0, Number(freshRun.CostCapUSD)) : null;
                    const staleOverCap = staleCap !== null && Number(freshRun.SettledCostUSD ?? 0) > staleCap + 1e-9;
                    if (freshRun.ControlIntent === 'Cancel' && freshRun.Status !== 'Cancelled') {
                        freshRun.Status = 'Cancelled';
                        freshRun.EndTime = new Date();
                        headerDirty = true;
                    } else if (staleOverCap && freshRun.Status === 'Running') {
                        freshRun.Status = 'Paused';
                        headerDirty = true;
                    }
                    if (headerDirty) {
                        const headerSaved = await freshRun.Save();
                        if (!headerSaved && savedItemPrev) {
                            // H24: Roll back item mutation so item & header reservations NEVER diverge!
                            freshItem.Status = savedItemPrev.Status;
                            freshItem.LeaseToken = savedItemPrev.LeaseToken;
                            freshItem.LeaseExpiresAt = savedItemPrev.LeaseExpiresAt;
                            freshItem.ReservedCostUSD = savedItemPrev.ReservedCostUSD;
                            freshItem.SettledCostUSD = savedItemPrev.SettledCostUSD;
                            await freshItem.Save().catch(() => undefined);
                            throw new Error(`Failed persisting fenced reconciliation on Process Run '${freshRun.ID}'`);
                        }
                    }
                    if (freshRun.Status === 'Cancelled') {
                        return { settled: false, fenced: true, status: 'Cancelled', intent: 'Cancel' as const, costCapHit: staleOverCap, itemStatus: freshItem.Status };
                    }
                    return { settled: false, fenced: true, status: freshRun.Status, intent: 'None' as const, costCapHit: staleOverCap, itemStatus: freshItem.Status };
                }

                // H3: Always account for actual incurred expenditure (NEVER discard real spend when overCap!)
                const cap = freshRun.CostCapUSD != null ? Math.max(0, Number(freshRun.CostCapUSD)) : null;
                const currentSettled = Number(freshRun.SettledCostUSD ?? 0);
                const overCap = cap !== null && (currentSettled + rawCost > cap + 1e-9);

                let nextItemStatus: MJProcessRunItemEntity['Status'];
                if (overCap || payload.Status === 'Cancelled') {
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

                const completedAt = new Date();
                const errorMessage = overCap
                    ? `Blocked by hard run cost cap ($${cap?.toFixed(2)}); incurred $${rawCost.toFixed(4)}`
                    : (itemResult.ErrorMessage ?? null);

                if (unit instanceof DatabaseProviderBase) {
                    const settledSql = await TryAtomicSqlLeaseSettle({
                        provider: unit,
                        user: options.ContextUser,
                        itemId: freshItem.ID,
                        leaseToken: leased.leaseToken,
                        fencedGeneration: leased.fencedGen,
                        nextStatus: nextItemStatus,
                        settledCostUSD: rawCost,
                        sourceHash: payload.SourceHash ?? null,
                        completedAt,
                        errorMessage,
                    });
                    if (!settledSql) {
                        return { settled: false, status: freshRun.Status, intent: 'None' as const, costCapHit: false, itemStatus: freshItem.Status };
                    }
                } else {
                    freshItem.Status = nextItemStatus;
                    freshItem.SettledCostUSD = rawCost;
                    freshItem.ReservedCostUSD = 0;
                    freshItem.SourceHash = payload.SourceHash ?? null;
                    freshItem.CompletedAt = completedAt;
                    freshItem.ErrorMessage = errorMessage;
                    if (!(await freshItem.Save())) {
                        return { settled: false, status: freshRun.Status, intent: 'None' as const, costCapHit: false, itemStatus: freshItem.Status };
                    }
                }

                freshRun.ReservedCostUSD = Math.max(0, Number(freshRun.ReservedCostUSD ?? 0) - leased.reservedUSD);
                freshRun.SettledCostUSD = currentSettled + rawCost;
                freshRun.ProcessedItems = Number(freshRun.ProcessedItems ?? 0) + 1;
                freshRun.LastProcessedOffset = leased.sequence;
                freshRun.LastProcessedKey = leased.recordId;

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

                // H4: Inside the same row lock as Pause/Cancel, check terminal Cancel BEFORE completion!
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

                const rv = RunView.FromMetadataProvider(unit);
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
            if ((settlement as { fenced?: boolean }).fenced) {
                break;
            }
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

    /**
     * H24 & H3: Checks if a durable Completed `MJ: Record Digest Requests` row already exists for
     * `item.LogicalItemKey` (from an earlier fenced or expired-lease worker attempt). If found,
     * settles the item + exact digest expenditure atomically without requiring a new cost reservation
     * or executing the processor a second time!
     */
    private async tryReconcileDurableCompletedItem(params: {
        unit: IMetadataProvider;
        run: MJProcessRunEntity;
        item: MJProcessRunItemEntity;
        contextUser: UserInfo;
    }): Promise<{ status: string; itemStatus: MJProcessRunItemEntity['Status']; costCapHit: boolean; releasedForRetry?: boolean } | null> {
        const { unit, run, item, contextUser } = params;
        try {
            const rv = RunView.FromMetadataProvider(unit);
            // H24: Query ALL request statuses (Pending, Completed, Failed, Cancelled) so post-publish Pending requests AND failed attempts both reconcile!
            const reqRes = await rv.RunView<{ ID: string; RecordDigestID: string | null; Status: string }>(
                {
                    EntityName: 'MJ: Record Digest Requests',
                    Fields: ['ID', 'RecordDigestID', 'Status'],
                    ExtraFilter: `IdempotencyKey = '${EscapeSQLString(item.LogicalItemKey)}'`,
                    OrderBy: '__mj_UpdatedAt DESC',
                    MaxRows: 1,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                contextUser,
            );
            if (!reqRes.Success || !reqRes.Results || reqRes.Results.length === 0 || !reqRes.Results[0].RecordDigestID) {
                return null;
            }
            const digestId = reqRes.Results[0].RecordDigestID;
            const digRes = await rv.RunView<{ ID: string; Status: string; ActualCostUSD: number; SourceHash: string | null }>(
                {
                    EntityName: 'MJ: Record Digests',
                    Fields: ['ID', 'Status', 'ActualCostUSD', 'SourceHash'],
                    ExtraFilter: `ID = '${EscapeSQLString(digestId)}'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                contextUser,
            );
            if (!digRes.Success || !digRes.Results || digRes.Results.length === 0) {
                return null;
            }
            const dig = digRes.Results[0];

            // H24: If the prior expired lease's durable digest is terminally Failed/Cancelled, reconcile its actual spend & release its stranded reservation before fresh admission!
            if ((dig.Status === 'Failed' || dig.Status === 'Cancelled') && item.Status === 'Leased') {
                const prevRes = Number(item.ReservedCostUSD ?? 0);
                const alreadySettledOnItem = Number(item.SettledCostUSD ?? 0);
                const durableCost = Math.max(0, Number(dig.ActualCostUSD ?? 0));
                const deltaCost = Math.max(0, durableCost - alreadySettledOnItem);
                const prevSnap = {
                    Status: item.Status,
                    LeaseToken: item.LeaseToken,
                    LeaseExpiresAt: item.LeaseExpiresAt,
                    ReservedCostUSD: item.ReservedCostUSD,
                    SettledCostUSD: item.SettledCostUSD,
                };
                item.Status = 'Queued';
                item.LeaseToken = null;
                item.LeaseExpiresAt = null;
                item.ReservedCostUSD = 0;
                item.SettledCostUSD = alreadySettledOnItem + deltaCost;
                if (!(await item.Save())) {
                    return null;
                }
                run.ReservedCostUSD = Math.max(0, Number(run.ReservedCostUSD ?? 0) - prevRes);
                run.SettledCostUSD = Number(run.SettledCostUSD ?? 0) + deltaCost;
                if (!(await run.Save())) {
                    item.Status = prevSnap.Status;
                    item.LeaseToken = prevSnap.LeaseToken;
                    item.LeaseExpiresAt = prevSnap.LeaseExpiresAt;
                    item.ReservedCostUSD = prevSnap.ReservedCostUSD;
                    item.SettledCostUSD = prevSnap.SettledCostUSD;
                    await item.Save().catch(() => undefined);
                    throw new Error(`Failed persisting durable item reconciliation on Process Run '${run.ID}'`);
                }
                return { status: run.Status, itemStatus: 'Queued', costCapHit: false, releasedForRetry: true };
            }

            if (dig.Status !== 'Ready' && dig.Status !== 'Limited' && dig.Status !== 'Unchanged') {
                return null;
            }

            const prevRes = Number(item.ReservedCostUSD ?? 0);
            const alreadySettledOnItem = Number(item.SettledCostUSD ?? 0);
            const durableCost = Math.max(0, Number(dig.ActualCostUSD ?? 0));
            const deltaCost = Math.max(0, durableCost - alreadySettledOnItem);
            const nextItemStatus: MJProcessRunItemEntity['Status'] = dig.Status === 'Unchanged' ? 'Skipped Unchanged' : 'Completed';

            const prevSnap = {
                Status: item.Status,
                ReservedCostUSD: item.ReservedCostUSD,
                SettledCostUSD: item.SettledCostUSD,
                SourceHash: item.SourceHash,
                CompletedAt: item.CompletedAt,
            };
            item.Status = nextItemStatus;
            item.ReservedCostUSD = 0;
            item.SettledCostUSD = alreadySettledOnItem + deltaCost;
            item.SourceHash = dig.SourceHash ?? item.SourceHash ?? null;
            item.CompletedAt = new Date();
            if (!(await item.Save())) {
                return null;
            }

            run.ReservedCostUSD = Math.max(0, Number(run.ReservedCostUSD ?? 0) - prevRes);
            run.SettledCostUSD = Number(run.SettledCostUSD ?? 0) + deltaCost;
            run.ProcessedItems = Number(run.ProcessedItems ?? 0) + 1;
            run.LastProcessedOffset = item.Sequence;
            run.LastProcessedKey = item.RecordID;
            if (nextItemStatus === 'Skipped Unchanged') {
                run.SkippedCount = Number(run.SkippedCount ?? 0) + 1;
                run.UnchangedSkippedCount = Number(run.UnchangedSkippedCount ?? 0) + 1;
            } else {
                run.SuccessCount = Number(run.SuccessCount ?? 0) + 1;
            }

            const cap = run.CostCapUSD != null ? Math.max(0, Number(run.CostCapUSD)) : null;
            const overCap = cap !== null && Number(run.SettledCostUSD ?? 0) > cap + 1e-9;
            const remRes = await rv.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: Process Run Items',
                    ExtraFilter: `ProcessRunID = '${EscapeSQLString(run.ID)}' AND Status IN ('Queued', 'Leased')`,
                    MaxRows: 1,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                contextUser,
            );
            const hasMore = !remRes.Success || remRes.Results.length > 0;
            if (run.ControlIntent === 'Cancel' || run.Status === 'Cancelled') {
                run.Status = 'Cancelled';
                run.EndTime = new Date();
            } else if (!hasMore && !overCap) {
                run.Status = 'Completed';
                run.EndTime = new Date();
            } else if (overCap) {
                run.Status = 'Paused';
            }

            if (!(await run.Save())) {
                // Roll back item on failed header persistence (H24)
                item.Status = prevSnap.Status;
                item.ReservedCostUSD = prevSnap.ReservedCostUSD;
                item.SettledCostUSD = prevSnap.SettledCostUSD;
                item.SourceHash = prevSnap.SourceHash;
                item.CompletedAt = prevSnap.CompletedAt;
                await item.Save().catch(() => undefined);
                throw new Error(`Failed persisting durable item reconciliation on Process Run '${run.ID}'`);
            }
            return { status: run.Status, itemStatus: nextItemStatus, costCapHit: overCap };
        } catch (err) {
            if (err instanceof Error && err.message.startsWith('Failed persisting durable item reconciliation')) {
                throw err;
            }
            // Non-digest test providers without MJ: Record Digest Requests table fall through cleanly to normal admission
            return null;
        }
    }

    /** Conditionally extends an active worker lease while ownership & generation remain valid (H2). */
    private async renewItemLease(params: {
        processRunId: string;
        itemId: string;
        leaseToken: string;
        fencedGen: number;
        leaseSeconds: number;
        provider: IMetadataProvider;
        contextUser: UserInfo;
    }): Promise<boolean> {
        return RunWithProcessRunLock(params.processRunId, params.provider, params.contextUser, async (txUnit) => {
            const unit = txUnit ?? params.provider;
            const run = await unit.GetEntityObject<MJProcessRunEntity>('MJ: Process Runs', params.contextUser);
            if (!(await run.Load(params.processRunId))) {
                return false;
            }
            // H2: Abort/stop renewal ONLY when run is terminally cancelled/completed/failed — keep active lease alive across Pause/Resume so in-flight work isn't double-dispatched!
            if (run.Status === 'Cancelled' || run.ControlIntent === 'Cancel' || run.Status === 'Completed' || run.Status === 'Failed') {
                return false;
            }
            const newExpiry = new Date(Date.now() + params.leaseSeconds * 1000);
            if (unit instanceof DatabaseProviderBase) {
                return TryAtomicSqlLeaseRenew({
                    provider: unit,
                    user: params.contextUser,
                    itemId: params.itemId,
                    leaseToken: params.leaseToken,
                    fencedGeneration: params.fencedGen,
                    newLeaseExpiresAt: newExpiry,
                });
            }
            const item = await unit.GetEntityObject<MJProcessRunItemEntity>('MJ: Process Run Items', params.contextUser);
            if (!(await item.Load(params.itemId))) {
                return false;
            }
            if (item.Status !== 'Leased' || item.LeaseToken !== params.leaseToken || Number(item.FencedGeneration) !== params.fencedGen) {
                return false;
            }
            item.LeaseExpiresAt = newExpiry;
            return await item.Save();
        });
    }
}
