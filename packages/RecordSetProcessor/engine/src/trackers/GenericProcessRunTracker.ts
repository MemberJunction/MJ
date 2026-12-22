/**
 * @fileoverview The default persistence tracker — writes `MJ: Process Runs` (the run header) and
 * `MJ: Process Run Details` (one row per processed record), and implements the pause/cancel
 * handshake by re-reading the run row's `CancellationRequested` flag at each checkpoint.
 * @module @memberjunction/record-set-processor
 */

import { BaseEntitySaveQueue, DatabaseProviderBase, IMetadataProvider, LogError, Metadata, UserInfo } from '@memberjunction/core';
import { MJProcessRunDetailEntity, MJProcessRunEntity } from '@memberjunction/core-entities';
import {
    IProcessRunTracker,
    ProcessCursor,
    ProcessRunMeta,
    ProcessRunSummary,
    RecordRef,
    RecordResult,
    RunCounts,
    RunHandle,
} from '@memberjunction/record-set-processor-base';

/** Internal handle shape — carries the live run entity between tracker calls. */
interface GenericRunHandle extends RunHandle {
    run: MJProcessRunEntity;
}

/** The default tracker, persisting to the generic `MJ: Process Runs` / `MJ: Process Run Details` tables. */
export class GenericProcessRunTracker implements IProcessRunTracker {
    /**
     * Fire-and-forget queue for per-record detail INSERTs. Each detail is its own entity instance (a
     * distinct key), so detail writes run concurrently without blocking the per-record loop; `CompleteRun`
     * flushes them before finalizing the run. (Reliable/insert-before-fire mode is a future enhancement —
     * it needs a per-record start hook on `IProcessRunTracker`.)
     */
    private readonly detailQueue = new BaseEntitySaveQueue();

    public async BeginRun(meta: ProcessRunMeta, contextUser: UserInfo, provider?: IMetadataProvider): Promise<RunHandle> {
        const md = provider ?? Metadata.Provider;
        const run = await md.GetEntityObject<MJProcessRunEntity>('MJ: Process Runs', contextUser);
        run.NewRecord();
        run.RecordProcessID = meta.RecordProcessID ?? null;
        run.ScheduledJobRunID = meta.ScheduledJobRunID ?? null;
        run.EntityID = meta.EntityID ?? null;
        run.TriggeredBy = meta.TriggeredBy;
        // Persist 'Queue' directly once S3 adds it to ProcessRun.SourceType metadata; otherwise fall back safely to 'Array'.
        run.SourceType = this.resolvePersistedSourceType(run, meta.SourceType);
        run.SourceID = meta.SourceID ?? null;
        run.SourceFilter = meta.SourceFilter ?? null;
        run.Status = 'Running';
        run.StartTime = new Date();
        run.TotalItemCount = meta.TotalItemCount ?? null;
        run.ProcessedItems = 0;
        run.SuccessCount = 0;
        run.ErrorCount = 0;
        run.SkippedCount = 0;
        run.BatchSize = meta.BatchSize ?? null;
        run.CancellationRequested = false;
        run.DryRun = meta.DryRun ?? false;
        run.StartedByUserID = contextUser?.ID ?? null;
        if (meta.Configuration !== undefined) {
            run.Configuration = JSON.stringify(meta.Configuration);
        }
        const saved = await run.Save();
        if (!saved) {
            throw new Error(`GenericProcessRunTracker: failed to create Process Run: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        return { ProcessRunID: run.ID, run } as GenericRunHandle;
    }

    public async RecordResult(handle: RunHandle, record: RecordRef, result: RecordResult, contextUser: UserInfo, provider?: IMetadataProvider): Promise<void> {
        const md = provider ?? Metadata.Provider;
        const run = (handle as GenericRunHandle).run;
        const detail = await md.GetEntityObject<MJProcessRunDetailEntity>('MJ: Process Run Details', contextUser);
        detail.NewRecord();
        detail.ProcessRunID = run.ID;
        detail.EntityID = record.EntityID;
        detail.RecordID = record.RecordID;
        detail.Status = result.Status;
        detail.CompletedAt = new Date();
        detail.StartedAt = result.DurationMs != null ? new Date(Date.now() - result.DurationMs) : null;
        detail.DurationMs = result.DurationMs ?? null;
        detail.AttemptCount = result.AttemptCount ?? 1;
        detail.ResultPayload = this.SerializeResultPayload(result.ResultPayload, result.DeliveryID ?? record.DeliveryID);
        detail.ErrorMessage = result.ErrorMessage ?? null;
        // Warnings are a succeeded record's non-fatal problems: their own JSON column, never ErrorMessage (failures only)
        detail.Warnings = result.Warnings && result.Warnings.length > 0 ? JSON.stringify(result.Warnings) : null;
        detail.ActionExecutionLogID = result.ActionExecutionLogID ?? null;
        detail.AIAgentRunID = result.AIAgentRunID ?? null;
        // Fire-and-forget — the detail write must not block the per-record loop, and a failed write must
        // not abort the run (the queue logs failures; CompleteRun flushes + reports the count).
        // ActionExecutionLogID has a foreign key to a log row the Action engine may still be writing, so
        // that save waits for it inside the queue: the FK cannot lose the race, the loop does not wait,
        // and CompleteRun's flush still covers it. Each detail is its own key, so one wait holds no other
        // detail back.
        if (result.ActionExecutionLogPersisted) {
            this.detailQueue.InsertWhen(detail, result.ActionExecutionLogPersisted);
        } else {
            this.detailQueue.Insert(detail);
        }
    }

    public async Checkpoint(handle: RunHandle, cursor: ProcessCursor, counts: RunCounts, contextUser: UserInfo, provider?: IMetadataProvider): Promise<boolean> {
        const run = (handle as GenericRunHandle).run;
        if (provider instanceof DatabaseProviderBase) {
            run.ProcessedItems = counts.Processed;
            run.SuccessCount = counts.Success;
            run.ErrorCount = counts.Error;
            run.SkippedCount = counts.Skipped;
            if (cursor.Offset != null) {
                run.LastProcessedOffset = cursor.Offset;
            }
            if (cursor.Key != null) {
                run.LastProcessedKey = cursor.Key;
            }
            try {
                await this.saveCheckpointColumns(provider, run.ID, cursor, counts, contextUser);
            } catch (e) {
                LogError(`GenericProcessRunTracker: checkpoint save failed for run '${run.ID}': ${e instanceof Error ? e.message : String(e)}`);
            }
            if (!(await run.Load(run.ID))) {
                LogError(`GenericProcessRunTracker: checkpoint could not re-read run '${run.ID}' for a pause/cancel request: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            return !run.CancellationRequested;
        }

        // Re-read before saving so an externally-set CancellationRequested flag is preserved on full-entity Save().
        if (!(await run.Load(run.ID))) {
            LogError(`GenericProcessRunTracker: checkpoint could not re-read run '${run.ID}' for a pause/cancel request: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        run.ProcessedItems = counts.Processed;
        run.SuccessCount = counts.Success;
        run.ErrorCount = counts.Error;
        run.SkippedCount = counts.Skipped;
        if (cursor.Offset != null) {
            run.LastProcessedOffset = cursor.Offset;
        }
        if (cursor.Key != null) {
            run.LastProcessedKey = cursor.Key;
        }
        const saved = await run.Save();
        if (!saved) {
            LogError(`GenericProcessRunTracker: checkpoint save failed for run '${run.ID}': ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        return !run.CancellationRequested;
    }

    /** Updates only progress and cursor columns on a running Process Run without touching CancellationRequested or Status. */
    private async saveCheckpointColumns(
        provider: DatabaseProviderBase,
        runID: string,
        cursor: ProcessCursor,
        counts: RunCounts,
        contextUser: UserInfo,
    ): Promise<void> {
        const entity = provider.EntityByName('MJ: Process Runs');
        const schema = entity?.SchemaName || provider.MJCoreSchemaName || '__mj';
        const baseTable = entity?.BaseTable || 'ProcessRun';
        const tableRef = provider.QuoteSchemaAndView(schema, baseTable);
        const setClauses: string[] = [];
        const params: unknown[] = [];
        const addCol = (col: string, val: unknown): void => {
            setClauses.push(`${provider.QuoteIdentifier(col)} = ${provider.BuildParameterPlaceholder(params.length)}`);
            params.push(val);
        };
        addCol('ProcessedItems', counts.Processed);
        addCol('SuccessCount', counts.Success);
        addCol('ErrorCount', counts.Error);
        addCol('SkippedCount', counts.Skipped);
        if (cursor.Offset != null) {
            addCol('LastProcessedOffset', cursor.Offset);
        }
        if (cursor.Key != null) {
            addCol('LastProcessedKey', cursor.Key);
        }
        const idPlaceholder = provider.BuildParameterPlaceholder(params.length);
        params.push(runID);
        const statusPlaceholder = provider.BuildParameterPlaceholder(params.length);
        params.push('Running');
        const sql = `UPDATE ${tableRef} SET ${setClauses.join(', ')} WHERE ${provider.QuoteIdentifier('ID')} = ${idPlaceholder} AND ${provider.QuoteIdentifier('Status')} = ${statusPlaceholder}`;
        await provider.ExecuteSQL(sql, params, undefined, contextUser);
    }

    public async CompleteRun(handle: RunHandle, summary: ProcessRunSummary, _contextUser: UserInfo, _provider?: IMetadataProvider): Promise<void> {
        // Ensure every fire-and-forget detail write has landed before we finalize the run header.
        const flush = await this.detailQueue.Flush();
        if (flush.failures > 0) {
            LogError(`GenericProcessRunTracker: ${flush.failures} Process Run Detail write(s) failed for run '${(handle as GenericRunHandle).run.ID}'`);
        }

        const run = (handle as GenericRunHandle).run;
        run.Status = summary.Status;
        run.EndTime = summary.EndTime ?? new Date();
        run.ProcessedItems = summary.Processed;
        run.SuccessCount = summary.Success;
        run.ErrorCount = summary.Error;
        run.SkippedCount = summary.Skipped;
        if (summary.Total != null) {
            run.TotalItemCount = summary.Total;
        }
        if (summary.ErrorMessage) {
            run.ErrorMessage = summary.ErrorMessage;
        }
        if (summary.ResultSummary !== undefined) {
            run.ResultSummary = JSON.stringify(summary.ResultSummary);
        }
        const saved = await run.Save();
        if (!saved) {
            LogError(`GenericProcessRunTracker: failed to complete run '${run.ID}': ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
    }

    public async LoadResumeCursor(handle: RunHandle, _contextUser: UserInfo, _provider?: IMetadataProvider): Promise<ProcessCursor | undefined> {
        const run = (handle as GenericRunHandle).run;
        if (run.LastProcessedKey != null) {
            return { Key: run.LastProcessedKey };
        }
        if (run.LastProcessedOffset != null && run.LastProcessedOffset > 0) {
            return { Offset: run.LastProcessedOffset };
        }
        return undefined;
    }

    /** Flushes any queued Process Run Detail writes (used by QueueAwareProcessRunTracker before settling a queue delivery). */
    public async FlushPendingDetails(): Promise<void> {
        const flush = await this.detailQueue.Flush();
        if (flush.failures > 0) {
            LogError(`GenericProcessRunTracker: ${flush.failures} Process Run Detail write(s) failed during flush`);
        }
    }

    /** Checks entity field metadata so 'Queue' persists natively as soon as S3 adds it to the CHECK constraint. */
    private resolvePersistedSourceType(run: MJProcessRunEntity, sourceType: ProcessRunMeta['SourceType']): MJProcessRunEntity['SourceType'] {
        if (sourceType !== 'Queue') {
            return sourceType;
        }
        const sourceTypeField = run.EntityInfo?.Fields?.find((f) => f.Name === 'SourceType');
        const supportsQueue = sourceTypeField?.EntityFieldValues?.some((v) => v.Value === 'Queue') === true;
        return (supportsQueue ? 'Queue' : 'Array') as MJProcessRunEntity['SourceType'];
    }

    /** Serialize ResultPayload while preserving a plain DeliveryID audit reference for queue-scoped records. */
    protected SerializeResultPayload(payload: unknown, deliveryID?: string): string | null {
        if (!deliveryID) {
            return payload !== undefined ? JSON.stringify(payload) : null;
        }
        if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
            return JSON.stringify({ ...(payload as Record<string, unknown>), DeliveryID: deliveryID });
        }
        return JSON.stringify(payload !== undefined ? { Result: payload, DeliveryID: deliveryID } : { DeliveryID: deliveryID });
    }
}
