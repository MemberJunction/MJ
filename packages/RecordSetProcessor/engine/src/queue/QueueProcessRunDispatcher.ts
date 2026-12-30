/**
 * @fileoverview Durable work-queue Process Run dispatcher supporting `ExecutionMode = 'Queue'`,
 * idempotent `MJ: Process Run Items` materialization, hard cost-cap admission guard, worker
 * lease fencing against `ProcessRun.ControlGeneration` (RSP-1), and deterministic evenly-spread /
 * `LastDay` calendar scheduling (`MJ: Process Schedule States`).
 * @module @memberjunction/record-set-processor
 */

import { IMetadataProvider, LogError, Metadata, RunView, UserInfo } from '@memberjunction/core';
import {
    MJProcessRunEntity,
    MJProcessRunItemEntity,
    MJProcessScheduleStateEntity,
    MJRecordProcessEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import {
    ComputeSpreadSlot,
    ResolveSchedulePeriodInfo,
    type RecordProcessSchedulePeriodInfo,
} from '@memberjunction/record-digests-base';
import type { IRecordProcessor, RecordRef } from '@memberjunction/record-set-processor-base';

/** Options for enqueuing a durable queue-backed Process Run. */
export interface EnqueueQueueProcessRunOptions {
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
    Records: readonly RecordRef[];
    TriggeredBy?: MJProcessRunEntity['TriggeredBy'];
    ScheduledJobRunID?: string | null;
    ReferenceDate?: Date;
    ForceScheduleSlot?: boolean;
}

/** Result returned after materializing a durable queue-backed Process Run. */
export interface EnqueueQueueProcessRunResult {
    ProcessRunID: string | null;
    ScheduleStateID?: string | null;
    PeriodInfo?: RecordProcessSchedulePeriodInfo;
    TotalCandidateRecords: number;
    EnqueuedItems: number;
    SkippedBySchedule: boolean;
    SkipReason?: string;
}

/** Options for draining materialized `MJ: Process Run Items` on a worker. */
export interface DrainQueueProcessRunOptions {
    ProcessRunID: string;
    Processor: IRecordProcessor;
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
    WorkerID: string;
    EstimatedCostPerItemUSD?: number;
    LeaseDurationSeconds?: number;
    MaxItemsToDrain?: number;
}

/** Aggregate result after a worker drain pass completes or halts on control intent / cost cap. */
export interface DrainQueueProcessRunResult {
    ProcessRunID: string;
    RunStatus: MJProcessRunEntity['Status'];
    ProcessedInPass: number;
    CompletedCount: number;
    SkippedUnchangedCount: number;
    ReviewHoldCount: number;
    FailedCount: number;
    SettledCostUSD: number;
    StoppedByCostCap: boolean;
    StoppedByControlIntent: MJProcessRunEntity['ControlIntent'];
}

const DEFAULT_LEASE_DURATION_SECONDS = 120; // 2-minute worker lease before reclaim eligibility

/**
 * Coordinates durable queue-backed execution (`ExecutionMode = 'Queue'`), hard cost-cap admission,
 * and deterministic evenly-spread / `LastDay` calendar scheduling for Record Processes.
 */
export class QueueProcessRunDispatcher {
    /**
     * Filters candidate records according to the Record Process's `ScheduleMode` (`LastDay` or
     * deterministic hash-based `Evenly Spread *`), records a unique `MJ: Process Schedule States`
     * occurrence, creates ONE `MJ: Process Runs` header, and materializes idempotent
     * `MJ: Process Run Items` rows.
     */
    public async EnqueueRun(
        rp: MJRecordProcessEntity,
        options: EnqueueQueueProcessRunOptions,
    ): Promise<EnqueueQueueProcessRunResult> {
        const provider = options.Provider ?? Metadata.Provider;
        const refDate = options.ReferenceDate ?? new Date();
        const timezone = rp.Timezone?.trim() || 'UTC';
        const periodInfo = ResolveSchedulePeriodInfo(rp.ScheduleMode, refDate, timezone);

        if (rp.ScheduleMode === 'LastDay' && !periodInfo.IsLastDayOfMonth && !options.ForceScheduleSlot) {
            return {
                ProcessRunID: null,
                PeriodInfo: periodInfo,
                TotalCandidateRecords: options.Records.length,
                EnqueuedItems: 0,
                SkippedBySchedule: true,
                SkipReason: `ScheduleMode is LastDay and ${periodInfo.LocalYear}-${periodInfo.LocalMonth}-${periodInfo.LocalDay} is not the last civil day of the month`,
            };
        }

        const existingOccurrence = await this.findScheduleOccurrence(rp.ID, periodInfo.OccurrenceKey, provider, options.ContextUser);
        if (existingOccurrence && !options.ForceScheduleSlot) {
            return {
                ProcessRunID: existingOccurrence.ProcessRunID,
                ScheduleStateID: existingOccurrence.ID,
                PeriodInfo: periodInfo,
                TotalCandidateRecords: options.Records.length,
                EnqueuedItems: 0,
                SkippedBySchedule: true,
                SkipReason: `Occurrence '${periodInfo.OccurrenceKey}' already recorded with status '${existingOccurrence.Status}'`,
            };
        }

        const selectedRecords = this.selectRecordsForSlot(rp, options.Records, periodInfo);
        const run = await provider.GetEntityObject<MJProcessRunEntity>('MJ: Process Runs', options.ContextUser);
        run.NewRecord();
        run.RecordProcessID = rp.ID;
        run.EntityID = rp.EntityID;
        run.TriggeredBy = options.TriggeredBy ?? 'Schedule';
        run.SourceType = 'Queue';
        run.ExecutionMode = 'Queue';
        run.ScheduledJobRunID = options.ScheduledJobRunID ?? null;
        run.Status = 'Pending';
        run.ControlIntent = 'None';
        run.ControlGeneration = 1;
        run.TotalItemCount = selectedRecords.length;
        run.ProcessedItems = 0;
        run.SuccessCount = 0;
        run.ErrorCount = 0;
        run.SkippedCount = 0;
        run.UnchangedSkippedCount = 0;
        run.ReviewHoldCount = 0;
        run.CostCapUSD = rp.RunCostCapUSD ?? null;
        run.ReservedCostUSD = 0;
        run.SettledCostUSD = 0;
        run.StartedByUserID = options.ContextUser.ID;
        run.StartTime = new Date();
        if (!(await run.Save())) {
            throw new Error(`Failed creating queued Process Run: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }

        let enqueued = 0;
        for (let idx = 0; idx < selectedRecords.length; idx++) {
            const rec = selectedRecords[idx];
            const item = await provider.GetEntityObject<MJProcessRunItemEntity>('MJ: Process Run Items', options.ContextUser);
            item.NewRecord();
            item.ProcessRunID = run.ID;
            item.EntityID = rec.EntityID;
            item.RecordID = rec.RecordID;
            item.Sequence = idx + 1;
            item.LogicalItemKey = `${run.ID}:${rec.EntityID.toLowerCase()}:${rec.RecordID}`;
            item.Status = 'Queued';
            item.AttemptCount = 0;
            item.FencedGeneration = 1;
            item.ReservedCostUSD = 0;
            item.SettledCostUSD = 0;
            if (await item.Save()) {
                enqueued += 1;
            } else {
                LogError(`QueueProcessRunDispatcher: failed enqueueing item '${rec.RecordID}': ${item.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
        }

        let scheduleStateID: string | null = null;
        if (!existingOccurrence) {
            const sched = await provider.GetEntityObject<MJProcessScheduleStateEntity>('MJ: Process Schedule States', options.ContextUser);
            sched.NewRecord();
            sched.RecordProcessID = rp.ID;
            sched.PeriodKey = periodInfo.PeriodKey;
            sched.SlotIndex = periodInfo.SlotIndex;
            sched.SlotCount = periodInfo.SlotCount;
            sched.Timezone = timezone;
            sched.OccurrenceKey = periodInfo.OccurrenceKey;
            sched.ProcessRunID = run.ID;
            sched.Status = 'Running';
            sched.ScheduledForAt = refDate;
            sched.PlannedRecordCount = selectedRecords.length;
            sched.ProcessedRecordCount = 0;
            if (await sched.Save()) {
                scheduleStateID = sched.ID;
            }
        }

        return {
            ProcessRunID: run.ID,
            ScheduleStateID: scheduleStateID,
            PeriodInfo: periodInfo,
            TotalCandidateRecords: options.Records.length,
            EnqueuedItems: enqueued,
            SkippedBySchedule: false,
        };
    }

    /**
     * Drains queued `MJ: Process Run Items` for a single shared `ProcessRunID`, enforcing:
     * 1. RSP-1 `ControlIntent` (`Pause` vs terminal `Cancel`) and `ControlGeneration` fencing.
     * 2. Hard run-level cost cap (`SettledCostUSD + ReservedCostUSD + estimatedCost <= CostCapUSD`).
     * 3. Idempotent per-item lease claim, execution, settlement, and shared header rollups.
     */
    public async DrainRunItems(options: DrainQueueProcessRunOptions): Promise<DrainQueueProcessRunResult> {
        const provider = options.Provider ?? Metadata.Provider;
        const estimatedItemCost = Math.max(0, options.EstimatedCostPerItemUSD ?? 0);
        const leaseSeconds = options.LeaseDurationSeconds ?? DEFAULT_LEASE_DURATION_SECONDS;

        const run = await provider.GetEntityObject<MJProcessRunEntity>('MJ: Process Runs', options.ContextUser);
        if (!(await run.Load(options.ProcessRunID))) {
            throw new Error(`QueueProcessRunDispatcher: Process Run '${options.ProcessRunID}' not found`);
        }

        if (run.Status === 'Pending') {
            run.Status = 'Running';
            await run.Save();
        }

        const queuedItems = await this.loadQueuedItems(run.ID, provider, options.ContextUser, options.MaxItemsToDrain);
        let processedInPass = 0;
        let completedCount = 0;
        let skippedUnchangedCount = 0;
        let reviewHoldCount = 0;
        let failedCount = 0;
        let stoppedByCostCap = false;
        let stoppedByControlIntent: MJProcessRunEntity['ControlIntent'] = 'None';

        for (const item of queuedItems) {
            await run.Load(options.ProcessRunID);
            if (run.ControlIntent === 'Cancel' || run.Status === 'Cancelled') {
                stoppedByControlIntent = 'Cancel';
                run.Status = 'Cancelled';
                run.EndTime = new Date();
                await run.Save();
                break;
            }
            if (run.ControlIntent === 'Pause' || run.Status === 'Paused') {
                stoppedByControlIntent = 'Pause';
                run.Status = 'Paused';
                await run.Save();
                break;
            }

            // Hard cost cap admission guard before reserving/processing an item
            const projectedSpend = (run.SettledCostUSD ?? 0) + (run.ReservedCostUSD ?? 0) + estimatedItemCost;
            if (run.CostCapUSD != null && projectedSpend > run.CostCapUSD) {
                stoppedByCostCap = true;
                run.Status = 'Paused';
                run.ErrorMessage = `Cost cap reached ($${(run.SettledCostUSD ?? 0).toFixed(4)} / $${run.CostCapUSD.toFixed(4)} cap)`;
                await run.Save();
                break;
            }

            const leaseToken = `${options.WorkerID}:${Date.now()}:${item.Sequence}`;
            const fencedGeneration = run.ControlGeneration ?? 1;
            item.Status = 'Leased';
            item.AttemptCount = (item.AttemptCount ?? 0) + 1;
            item.WorkerID = options.WorkerID;
            item.LeaseToken = leaseToken;
            item.LeaseExpiresAt = new Date(Date.now() + leaseSeconds * 1000);
            item.FencedGeneration = fencedGeneration;
            item.ReservedCostUSD = estimatedItemCost;
            item.StartedAt = new Date();
            if (!(await item.Save())) {
                continue;
            }

            run.ReservedCostUSD = (run.ReservedCostUSD ?? 0) + estimatedItemCost;
            await run.Save();

            const result = await this.executeSingleItem(run, item, options.Processor, provider, options.ContextUser);
            const settledCost = Math.max(0, result.SettledCostUSD);
            item.ReservedCostUSD = 0;
            item.SettledCostUSD = settledCost;
            item.Status = result.Status;
            item.SourceHash = result.SourceHash ?? null;
            item.ResultPayloadJSON = result.PayloadJSON ?? null;
            item.ErrorMessage = result.ErrorMessage ?? null;
            item.CompletedAt = new Date();
            await item.Save();

            await run.Load(options.ProcessRunID);
            run.ReservedCostUSD = Math.max(0, (run.ReservedCostUSD ?? 0) - estimatedItemCost);
            run.SettledCostUSD = (run.SettledCostUSD ?? 0) + settledCost;
            run.ProcessedItems = (run.ProcessedItems ?? 0) + 1;
            run.LastProcessedOffset = item.Sequence;
            run.LastProcessedKey = item.RecordID;

            if (result.Status === 'Completed') {
                run.SuccessCount = (run.SuccessCount ?? 0) + 1;
                completedCount += 1;
            } else if (result.Status === 'Skipped Unchanged') {
                run.SkippedCount = (run.SkippedCount ?? 0) + 1;
                run.UnchangedSkippedCount = (run.UnchangedSkippedCount ?? 0) + 1;
                skippedUnchangedCount += 1;
            } else if (result.Status === 'Review Hold') {
                run.ReviewHoldCount = (run.ReviewHoldCount ?? 0) + 1;
                reviewHoldCount += 1;
            } else {
                run.ErrorCount = (run.ErrorCount ?? 0) + 1;
                failedCount += 1;
            }
            await run.Save();
            processedInPass += 1;
        }

        if (!stoppedByCostCap && stoppedByControlIntent === 'None') {
            const remaining = await this.loadQueuedItems(run.ID, provider, options.ContextUser, 1);
            if (remaining.length === 0 && run.Status === 'Running') {
                run.Status = 'Completed';
                run.EndTime = new Date();
                await run.Save();
            }
        }

        return {
            ProcessRunID: run.ID,
            RunStatus: run.Status,
            ProcessedInPass: processedInPass,
            CompletedCount: completedCount,
            SkippedUnchangedCount: skippedUnchangedCount,
            ReviewHoldCount: reviewHoldCount,
            FailedCount: failedCount,
            SettledCostUSD: run.SettledCostUSD ?? 0,
            StoppedByCostCap: stoppedByCostCap,
            StoppedByControlIntent: stoppedByControlIntent,
        };
    }

    /** Selects the subset of records assigned to the current spread slot (list-edit stable). */
    private selectRecordsForSlot(
        rp: MJRecordProcessEntity,
        records: readonly RecordRef[],
        periodInfo: RecordProcessSchedulePeriodInfo,
    ): RecordRef[] {
        if (
            rp.ScheduleMode !== 'Evenly Spread Weekly' &&
            rp.ScheduleMode !== 'Evenly Spread Monthly' &&
            rp.ScheduleMode !== 'Evenly Spread Quarterly'
        ) {
            return [...records];
        }
        const seed = rp.SpreadSlotSeed?.trim() || rp.ID;
        return records.filter(
            (r) => ComputeSpreadSlot(seed, r.EntityID, r.RecordID, periodInfo.SlotCount) === periodInfo.SlotIndex,
        );
    }

    private async findScheduleOccurrence(
        recordProcessID: string,
        occurrenceKey: string,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<Pick<MJProcessScheduleStateEntity, 'ID' | 'ProcessRunID' | 'Status'> | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<Pick<MJProcessScheduleStateEntity, 'ID' | 'ProcessRunID' | 'Status'>>(
            {
                EntityName: 'MJ: Process Schedule States',
                Fields: ['ID', 'ProcessRunID', 'Status'],
                ExtraFilter: `RecordProcessID = '${EscapeSQLString(recordProcessID)}' AND OccurrenceKey = '${EscapeSQLString(occurrenceKey)}'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        return res.Success && res.Results && res.Results.length > 0 ? res.Results[0] : null;
    }

    private async loadQueuedItems(
        processRunID: string,
        provider: IMetadataProvider,
        user: UserInfo,
        maxRows?: number,
    ): Promise<MJProcessRunItemEntity[]> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJProcessRunItemEntity>(
            {
                EntityName: 'MJ: Process Run Items',
                ExtraFilter: `ProcessRunID = '${EscapeSQLString(processRunID)}' AND Status = 'Queued'`,
                OrderBy: 'Sequence ASC',
                ...(maxRows != null ? { MaxRows: maxRows } : {}),
                ResultType: 'entity_object',
                BypassCache: true,
            },
            user,
        );
        return res.Success && res.Results ? res.Results : [];
    }

    private async executeSingleItem(
        run: MJProcessRunEntity,
        item: MJProcessRunItemEntity,
        processor: IRecordProcessor,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<{
        Status: MJProcessRunItemEntity['Status'];
        SettledCostUSD: number;
        SourceHash?: string;
        PayloadJSON?: string;
        ErrorMessage?: string;
    }> {
        try {
            const recResult = await processor.ProcessRecord(
                { EntityID: item.EntityID, RecordID: item.RecordID },
                {
                    ContextUser: user,
                    Provider: provider,
                    ProcessRunID: run.ID,
                    RecordProcessID: run.RecordProcessID ?? undefined,
                    EntityID: item.EntityID,
                },
            );
            const payload = recResult.ResultPayload as Record<string, unknown> | undefined;
            const settledCost = typeof payload?.ActualCostUSD === 'number' ? payload.ActualCostUSD : 0;
            const sourceHash = typeof payload?.SourceHash === 'string' ? payload.SourceHash : undefined;

            if (recResult.Status === 'Skipped') {
                return {
                    Status: 'Skipped Unchanged',
                    SettledCostUSD: 0,
                    SourceHash: sourceHash,
                    PayloadJSON: payload ? JSON.stringify(payload) : undefined,
                };
            }
            if (payload?.Status === 'Identity Review') {
                return {
                    Status: 'Review Hold',
                    SettledCostUSD: settledCost,
                    SourceHash: sourceHash,
                    PayloadJSON: JSON.stringify(payload),
                };
            }
            if (recResult.Status === 'Succeeded') {
                return {
                    Status: 'Completed',
                    SettledCostUSD: settledCost,
                    SourceHash: sourceHash,
                    PayloadJSON: payload ? JSON.stringify(payload) : undefined,
                };
            }
            return {
                Status: 'Failed',
                SettledCostUSD: settledCost,
                ErrorMessage: recResult.ErrorMessage ?? 'Item processing failed',
            };
        } catch (error) {
            return {
                Status: 'Failed',
                SettledCostUSD: 0,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }
}
