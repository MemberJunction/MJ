/**
 * @fileoverview The Record Set Processor engine — the single substrate every set-iterating job
 * routes through. It owns batching, bounded concurrency, optional rate limiting, an error-rate
 * circuit breaker, a budget-gate hook, progress events, the pause/cancel handshake, resume from a
 * checkpoint, and per-record error isolation — while delegating *what to iterate* (source), *what
 * to do* (processor), and *where to persist* (tracker) to pluggable seams.
 * @module @memberjunction/record-set-processor
 */

import { BaseSingleton } from '@memberjunction/global';
import { IMetadataProvider, LogError, Metadata } from '@memberjunction/core';
import {
    IProcessRunTracker,
    IRecordProcessor,
    ProcessCursor,
    ProcessRunMeta,
    ProcessRunResult,
    ProcessRunStatusValue,
    ProcessRunSummary,
    RecordIDs,
    RecordProcessorContext,
    RecordRef,
    RecordResult,
    RecordSetProcessOptions,
    RunCounts,
    RunHandle,
    TriggeredByValue,
} from '@memberjunction/record-set-processor-base';
import { RateLimiter } from './RateLimiter';
import { GenericProcessRunTracker } from './trackers/GenericProcessRunTracker';
import { WatermarkService, type WatermarkDecision } from './watermark/WatermarkService';
import type { OutputMappingConfig } from './writeBack';

/** Default batch size when none is supplied. */
const DEFAULT_BATCH_SIZE = 100;
/** Default error-rate circuit-breaker threshold (percent). */
const DEFAULT_ERROR_THRESHOLD = 20;
/**
 * How many of a batch's watermark writes run at once on the batch path (`ProcessBatch`). Each record's watermark is its
 * own row (read, then saved, in that order); no state is shared across records, so they run concurrently once the
 * batch's results are in.
 */
export const BATCH_WATERMARK_WRITE_CONCURRENCY = 8;

/**
 * The server-side engine that processes a record set through the source/processor/tracker pipeline.
 * Use the {@link Instance} singleton: `await RecordSetProcessor.Instance.Process({ ... })`.
 */
export class RecordSetProcessor extends BaseSingleton<RecordSetProcessor> {
    /** The process-wide singleton instance. */
    public static get Instance(): RecordSetProcessor {
        return super.getInstance<RecordSetProcessor>();
    }

    /**
     * Processes a record set end to end and returns the run summary.
     * Logical failures never throw — inspect the returned {@link ProcessRunResult}.
     *
     * @param options - The source, processor, tracker, and execution knobs for this run.
     * @returns The run summary plus the persisted run ID (when a persisting tracker was used).
     */
    public async Process(options: RecordSetProcessOptions): Promise<ProcessRunResult> {
        const { Source: source, Processor: processor, ContextUser: contextUser } = options;
        const provider: IMetadataProvider = options.Provider ?? Metadata.Provider;
        const tracker: IProcessRunTracker = options.Tracker ?? new GenericProcessRunTracker();
        const batchSize = options.BatchSize ?? DEFAULT_BATCH_SIZE;
        const maxConcurrency = Math.max(1, options.MaxConcurrency ?? 1);
        const errorThreshold = options.ErrorThresholdPercent ?? DEFAULT_ERROR_THRESHOLD;
        const delayMs = options.DelayBetweenBatchesMs ?? 0;
        const shouldResume = options.Resume ?? true;
        const rateLimiter = options.RateLimit
            ? new RateLimiter({ RequestsPerMinute: options.RateLimit.RequestsPerMinute, TokensPerMinute: options.RateLimit.TokensPerMinute })
            : undefined;

        const descriptor = source.Describe();
        const meta: ProcessRunMeta = {
            RecordProcessID: options.RecordProcessID,
            ScheduledJobRunID: options.ScheduledJobRunID,
            EntityID: options.EntityID ?? descriptor.EntityID,
            TriggeredBy: options.TriggeredBy ?? 'Manual',
            SourceType: descriptor.SourceType,
            SourceID: descriptor.SourceID,
            SourceFilter: descriptor.SourceFilter,
            BatchSize: batchSize,
            Configuration: options.Configuration,
            DryRun: options.DryRun,
            ResumeProcessRunID: options.ResumeProcessRunID,
        };

        const handle = await tracker.BeginRun(meta, contextUser, provider);
        const counts: RunCounts = handle.InitialCounts
            ? { ...handle.InitialCounts }
            : { Processed: 0, Success: 0, Error: 0, Skipped: 0 };
        const tally: RunTally = {
            WatermarkSkipped: 0,
            RejectedInvalid: 0,
        };
        const collectedResults: RecordResult[] | undefined =
            typeof processor.BuildRunSummary === 'function' ? [] : undefined;
        const logRowsInFlight = new Set<Promise<void>>();
        let cursor = shouldResume ? await tracker.LoadResumeCursor(handle, contextUser, provider) : undefined;
        let total: number | null = null;
        let status: ProcessRunStatusValue = 'Running';
        let errorMessage: string | undefined;
        const startTime = new Date();

        try {
            // Run-level readiness gate: a processor whose prerequisite is missing refuses the run up
            // front with one clear message rather than failing every record into the circuit breaker.
            if (processor.Preflight) {
                await processor.Preflight({
                    ContextUser: contextUser,
                    Provider: provider,
                    ProcessRunID: handle.ProcessRunID,
                    RecordProcessID: options.RecordProcessID,
                    EntityID: meta.EntityID,
                    DryRun: options.DryRun === true,
                    TriggeredBy: meta.TriggeredBy,
                });
            }
            status = await this.runBatchLoop({
                options, source, processor, tracker, handle, provider, triggeredBy: meta.TriggeredBy,
                batchSize, maxConcurrency, errorThreshold, delayMs, rateLimiter,
                counts,
                tally,
                collectedResults,
                logRowsInFlight,
                getCursor: () => cursor,
                setCursor: (c) => { cursor = c; },
                getTotal: () => total,
                setTotal: (t) => { total = t; },
                setErrorMessage: (m) => { errorMessage = m; },
            });
        } catch (e) {
            status = 'Failed';
            errorMessage = e instanceof Error ? e.message : String(e);
            LogError(`RecordSetProcessor: run failed: ${errorMessage}`);
        } finally {
            await this.safeCloseSource(source);
        }

        const attempted = this.attemptedOf(counts, tally);
        if (options.Processor.FailRunOnRecordError && status === 'Completed' && counts.Error > 0) {
            status = 'Failed';
            errorMessage = `${counts.Error} of ${attempted} attempted records failed (${tally.RejectedInvalid} rejected by output constraints)`;
        }
        const processorSummary =
            typeof options.Processor.BuildRunSummary === 'function' && collectedResults
                ? options.Processor.BuildRunSummary({
                      RecordProcessID: options.RecordProcessID,
                      Counts: counts,
                      Status: status,
                      DryRun: options.DryRun === true,
                      Results: collectedResults,
                  })
                : undefined;

        const summary: ProcessRunSummary = {
            Status: status,
            Total: total,
            Processed: counts.Processed,
            Success: counts.Success,
            Error: counts.Error,
            Skipped: counts.Skipped,
            StartTime: startTime,
            EndTime: new Date(),
            ErrorMessage: errorMessage,
            ...(processorSummary?.ResultSummary !== undefined ? { ResultSummary: processorSummary.ResultSummary } : {}),
            ...(processorSummary?.WouldRefuse !== undefined ? { WouldRefuse: processorSummary.WouldRefuse } : {}),
        };
        // The loop never waits for a record's Action log row (#6045); the run does, once, here. A tracker that
        // writes a detail per record already waits on it, but one that writes none (NoOpTracker) would otherwise
        // let Process() return with log writes still queued, and a caller closing its pool would lose them.
        await Promise.all(logRowsInFlight);
        await tracker.CompleteRun(handle, summary, contextUser, provider);
        return { ...summary, ProcessRunID: handle.ProcessRunID };
    }

    /**
     * The core batch loop. Returns the terminal status. Each turn is a wave of up to `MaxConcurrentBatches` batches
     * (default 1: one batch per turn), processed concurrently; the cursor checkpoint, budget gate and breaker follow the
     * whole wave.
     */
    private async runBatchLoop(ctx: BatchLoopContext): Promise<ProcessRunStatusValue> {
        const { options, counts } = ctx;
        const contextUser = options.ContextUser;
        const waveSize = Math.max(1, Math.floor(options.Processor.MaxConcurrentBatches || 1));

        // eslint-disable-next-line no-constant-condition
        while (true) {
            if (options.Signal?.aborted) {
                return this.stopped(ctx);
            }
            if (options.OnBeforeBatch) {
                const preVerdict = await this.safeBeforeBatch(options.OnBeforeBatch, counts.Processed);
                if (preVerdict && !preVerdict.Continue) {
                    ctx.setErrorMessage(preVerdict.Reason ? `Auto-paused: ${preVerdict.Reason}` : 'Auto-paused: pre-batch gate refused');
                    return 'Paused';
                }
            }
            const wave = await this.readWave(ctx, waveSize);
            if (wave.Batches.length === 0) {
                return 'Completed';
            }
            if (ctx.rateLimiter) {
                for (let i = 0; i < wave.Batches.length; i++) await ctx.rateLimiter.Acquire();
            }

            // Disjoint record sets; the shared counters are only incremented (single-threaded event loop), never reset.
            // Every batch of the wave settles before a rejection fails the run, so no batch writes after the run closes.
            const settled = await Promise.allSettled(wave.Batches.map((records) => this.processBatch(records, ctx)));
            const rejected = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
            if (rejected) {
                throw rejected.reason;
            }

            options.OnProgress?.({ ...counts, Total: ctx.getTotal() });

            // Stopped mid-wave: end before the cursor moves, so a resumed run reads this wave again and
            // picks up the records the stop left unreached.
            if (options.Signal?.aborted) {
                return this.stopped(ctx);
            }

            // Checkpoint + pause/cancel handshake.
            ctx.setCursor(wave.NextCursor);
            const shouldContinue = await ctx.tracker.Checkpoint(ctx.handle, wave.NextCursor, counts, contextUser, ctx.provider);
            if (!shouldContinue) {
                const intent = ctx.tracker.GetControlIntent?.(ctx.handle);
                return intent === 'Cancel' ? 'Cancelled' : 'Paused';
            }

            // Budget gate.
            if (options.OnAfterBatch) {
                const verdict = await this.safeAfterBatch(options.OnAfterBatch, wave.Batches.flat(), counts.Processed);
                if (verdict && !verdict.Continue) {
                    ctx.setErrorMessage(verdict.Reason ? `Auto-paused: ${verdict.Reason}` : 'Auto-paused: budget exceeded');
                    return 'Paused';
                }
            }

            // Error-rate circuit breaker, over the records handed to the processor (watermark skips excluded).
            const attempted = this.attemptedOf(counts, ctx.tally);
            if (attempted > 0 && counts.Error > 0) {
                const errorRate = (counts.Error / attempted) * 100;
                if (errorRate > ctx.errorThreshold) {
                    ctx.setErrorMessage(`Circuit breaker: error rate ${errorRate.toFixed(1)}% of ${attempted} attempted records exceeded ${ctx.errorThreshold}%`);
                    return 'Failed';
                }
            }

            if (wave.Exhausted) {
                return 'Completed';
            }
            if (ctx.delayMs > 0) {
                await this.delay(ctx.delayMs);
            }
        }
    }

    /**
     * Reads up to `waveSize` consecutive batches from the cursor, trimming at `MaxRecords`. `Exhausted` when the source
     * or the cap ended inside the wave; `NextCursor` follows the wave's last batch.
     */
    private async readWave(ctx: BatchLoopContext, waveSize: number): Promise<{ Batches: RecordRef[][]; NextCursor: ProcessCursor | undefined; Exhausted: boolean }> {
        const { options, source, batchSize, counts } = ctx;
        const batches: RecordRef[][] = [];
        let cursor = ctx.getCursor();
        let read = 0;
        while (batches.length < waveSize) {
            // S0: Never ask a claiming source (e.g. Work Queue) for more records than MaxRecords permits.
            let requestSize = batchSize;
            if (options.MaxRecords != null) {
                const remaining = options.MaxRecords - counts.Processed - read;
                if (remaining <= 0) {
                    return { Batches: batches, NextCursor: cursor, Exhausted: true };
                }
                requestSize = Math.min(batchSize, remaining);
            }
            const batch = await source.NextBatch(cursor, requestSize, options.ContextUser, ctx.provider);
            if (batch.TotalRowCount != null && ctx.getTotal() == null) {
                ctx.setTotal(batch.TotalRowCount);
            }
            if (batch.Records.length === 0) {
                return { Batches: batches, NextCursor: cursor, Exhausted: true };
            }
            // Defensively trim if a custom source ignored requestSize.
            const records = batch.Records.length > requestSize ? batch.Records.slice(0, requestSize) : batch.Records;
            batches.push(records);
            read += records.length;
            cursor = batch.NextCursor;
            if (batch.Exhausted) {
                return { Batches: batches, NextCursor: cursor, Exhausted: true };
            }
        }
        return { Batches: batches, NextCursor: cursor, Exhausted: false };
    }

    /** Processes one batch with bounded concurrency, isolating per-record failures. */
    private async processBatch(records: RecordRef[], ctx: BatchLoopContext): Promise<void> {
        const { options, counts } = ctx;
        const recordContext: RecordProcessorContext = {
            ContextUser: options.ContextUser,
            Provider: ctx.provider,
            ProcessRunID: ctx.handle.ProcessRunID,
            RecordProcessID: options.RecordProcessID,
            EntityID: options.EntityID,
            OverwriteHumanValues: options.OverwriteHumanValues,
            DryRun: options.DryRun === true,
            TriggeredBy: ctx.triggeredBy,
            Signal: options.Signal,
        };

        // P1-7b Watermark check: batch-evaluate unchanged records when SkipUnchanged is active (a real run without it
        // still reads basis hashes, so its watermarks record what was processed)
        let watermarkDecisions: Map<string, WatermarkDecision> | undefined;
        if (this.readsWatermarks(options)) {
            try {
                let writeBackFields: string[] | undefined;
                const procWithWriteBack = options.Processor as { GetWriteBackFields?: () => string[]; getWriteBackFields?: () => string[]; OutputMapping?: OutputMappingConfig };
                if (typeof procWithWriteBack.GetWriteBackFields === 'function') {
                    writeBackFields = procWithWriteBack.GetWriteBackFields();
                } else if (typeof procWithWriteBack.getWriteBackFields === 'function') {
                    writeBackFields = procWithWriteBack.getWriteBackFields();
                } else if (procWithWriteBack.OutputMapping?.fields) {
                    writeBackFields = Object.keys(procWithWriteBack.OutputMapping.fields);
                }

                watermarkDecisions = await WatermarkService.Instance.CheckBatchWatermarks({
                    RecordProcessID: options.RecordProcessID,
                    EntityID: options.EntityID,
                    Records: records,
                    Strategy: options.WatermarkStrategy ?? 'Checksum',
                    SkipUnchanged: options.SkipUnchanged,
                    LastRunAt: options.LastRunAt,
                    Processor: options.Processor,
                    ContextUser: options.ContextUser,
                    Provider: ctx.provider,
                    ProcessRunID: ctx.handle.ProcessRunID,
                    MaxConcurrency: ctx.maxConcurrency,
                    ExcludeFields: writeBackFields,
                    OverwriteHumanValues: options.OverwriteHumanValues === true,
                });
            } catch (e) {
                LogError(`RecordSetProcessor: Watermark check failed (proceeding without skipping): ${e instanceof Error ? e.message : String(e)}`);
            }
        }

        const skippedRecords = records.filter((r) => watermarkDecisions?.get(r.RecordID)?.ShouldSkip);
        const eligibleRecords = records.filter((r) => !watermarkDecisions?.get(r.RecordID)?.ShouldSkip);

        for (const record of skippedRecords) {
            counts.Processed++;
            counts.Skipped++;
            ctx.tally.WatermarkSkipped++;
            const skipResult: RecordResult = { Status: 'Skipped', DurationMs: 0 };
            await ctx.tracker.RecordResult(ctx.handle, record, skipResult, options.ContextUser, ctx.provider);
        }

        if (eligibleRecords.length === 0 || options.Signal?.aborted) {
            return;
        }

        // P1-7c Two-phase batch execution seam (e.g. InferProcessor dedup across distinct keys)
        if (this.supportsProcessBatch(options.Processor)) {
            const batchStarted = Date.now();
            let batchResults: Map<string, RecordResult>;
            try {
                const rawBatchResults = await options.Processor.ProcessBatch(eligibleRecords, recordContext);
                if (rawBatchResults instanceof Map) {
                    batchResults = rawBatchResults;
                } else if (Array.isArray(rawBatchResults)) {
                    batchResults = new Map();
                    for (let i = 0; i < eligibleRecords.length; i++) {
                        const res = rawBatchResults[i] ?? { Status: 'Failed', ErrorMessage: 'No result returned for record' };
                        batchResults.set(eligibleRecords[i].DeliveryID ?? eligibleRecords[i].RecordID, res);
                    }
                } else {
                    batchResults = new Map();
                }
            } catch (e) {
                const errMsg = e instanceof Error ? e.message : String(e);
                batchResults = new Map();
                for (const r of eligibleRecords) {
                    batchResults.set(r.DeliveryID ?? r.RecordID, { Status: 'Failed', ErrorMessage: errMsg });
                }
            }

            const totalDuration = Date.now() - batchStarted;
            const perRecordDuration = Math.round(totalDuration / Math.max(1, eligibleRecords.length));

            const watermarkWritesByRecord = new Map<string, Parameters<WatermarkService['UpdateWatermark']>[0]>();
            for (const record of eligibleRecords) {
                const lookupKey = record.DeliveryID && batchResults.has(record.DeliveryID) ? record.DeliveryID : record.RecordID;
                if (!batchResults.has(lookupKey) && options.Signal?.aborted) {
                    continue; // the stop came before the processor reached it; it is still ready for the next run
                }
                let result = batchResults.get(lookupKey) ?? { Status: 'Failed', ErrorMessage: 'No result returned from batch processor' };
                if (options.Signal?.aborted && result.Status !== 'Succeeded' && result.Status !== 'Skipped') {
                    continue; // run-level stop before settling: leave delivery unsettled so source.Close() releases it cleanly
                }
                const perRecordAborted = record.Signal?.aborted === true && !options.Signal?.aborted;
                if (perRecordAborted && result.Status === 'Failed') {
                    // Per-record lease loss or operator cancellation is not a processor defect; settle without tripping ErrorThresholdPercent.
                    result = { ...result, Status: 'Skipped' };
                }
                if (result.DurationMs == null) {
                    result = { ...result, DurationMs: perRecordDuration };
                }
                result = this.attachSourceMeta(record, result);
                counts.Processed++;
                if (result.Status === 'Succeeded') {
                    counts.Success++;
                    const decision = watermarkDecisions?.get(record.RecordID);
                    if (!options.DryRun && decision?.BasisHash && options.RecordProcessID && options.EntityID) {
                        watermarkWritesByRecord.set(RecordIDs.Key(record.RecordID), {
                            RecordProcessID: options.RecordProcessID, EntityID: options.EntityID, RecordID: record.RecordID, BasisHash: decision.BasisHash,
                            ExistingWatermark: decision.ExistingWatermark, ContextUser: options.ContextUser, Provider: ctx.provider,
                        });
                    }
                } else if (result.Status === 'Skipped') {
                    counts.Skipped++;
                } else {
                    counts.Error++;
                }
                this.tallyRecord(result, ctx.tally);
                ctx.collectedResults?.push(result);
                this.holdRunForLogRow(result, ctx.logRowsInFlight);
                await ctx.tracker.RecordResult(ctx.handle, record, result, options.ContextUser, ctx.provider);
            }
            await this.runWithConcurrency(
                Array.from(watermarkWritesByRecord.values()),
                BATCH_WATERMARK_WRITE_CONCURRENCY,
                (params) => this.updateWatermark(params),
            );
            return;
        }

        const worker = async (record: RecordRef): Promise<void> => {
            const perRecordContext = this.buildRecordContext(recordContext, record);
            if (options.Signal?.aborted) {
                return; // run-level stop before start: leave ready for the next run
            }
            if (perRecordContext.Signal?.aborted) {
                // Per-record cancellation or lease loss fired before start: settle immediately (e.g. AcknowledgeCancel) without counting as an error.
                const abortedResult = this.attachSourceMeta(record, {
                    Status: 'Skipped',
                    ErrorMessage: 'Record aborted before processing (cancelled or lease lost)',
                    DurationMs: 0,
                });
                counts.Processed++;
                counts.Skipped++;
                this.tallyRecord(abortedResult, ctx.tally);
                ctx.collectedResults?.push(abortedResult);
                await ctx.tracker.RecordResult(ctx.handle, record, abortedResult, options.ContextUser, ctx.provider);
                return;
            }
            const decision = watermarkDecisions?.get(record.RecordID);
            const started = Date.now();
            let result: RecordResult;
            try {
                result = await options.Processor.ProcessRecord(record, perRecordContext);
            } catch (e) {
                result = { Status: 'Failed', ErrorMessage: e instanceof Error ? e.message : String(e) };
            }
            if (options.Signal?.aborted && result.Status !== 'Succeeded' && result.Status !== 'Skipped') {
                return; // stopped before settling: not committed, still ready for the next run
            }
            if (record.Signal?.aborted && result.Status !== 'Succeeded' && result.Status !== 'Skipped') {
                // Per-record lease loss or operator cancellation mid-flight: settle immediately without tripping ErrorThresholdPercent.
                result = { ...result, Status: 'Skipped' };
            }
            if (result.DurationMs == null) {
                result.DurationMs = Date.now() - started;
            }
            result = this.attachSourceMeta(record, result);
            counts.Processed++;
            if (result.Status === 'Succeeded') {
                counts.Success++;
                // Upsert watermark on success (if not DryRun and BasisHash exists)
                if (!options.DryRun && decision?.BasisHash && options.RecordProcessID && options.EntityID) {
                    try {
                        await WatermarkService.Instance.UpdateWatermark({
                            RecordProcessID: options.RecordProcessID,
                            EntityID: options.EntityID,
                            RecordID: record.RecordID,
                            BasisHash: decision.BasisHash,
                            ExistingWatermark: decision.ExistingWatermark,
                            ContextUser: options.ContextUser,
                            Provider: ctx.provider,
                        });
                    } catch (e) {
                        LogError(`RecordSetProcessor: Failed to update watermark for record '${record.RecordID}': ${e instanceof Error ? e.message : String(e)}`);
                    }
                }
            } else if (result.Status === 'Skipped') {
                counts.Skipped++;
            } else {
                counts.Error++;
            }
            this.tallyRecord(result, ctx.tally);
            ctx.collectedResults?.push(result);
            this.holdRunForLogRow(result, ctx.logRowsInFlight);
            await ctx.tracker.RecordResult(ctx.handle, record, result, options.ContextUser, ctx.provider);
        };

        await this.runWithConcurrency(eligibleRecords, ctx.maxConcurrency, worker);
    }

    /** Whether the processor (or a decorator's wrapped inner processor) supports `ProcessBatch`. */
    private supportsProcessBatch(processor: IRecordProcessor): processor is IRecordProcessor & Required<Pick<IRecordProcessor, 'ProcessBatch'>> {
        if (typeof processor.ProcessBatch !== 'function') {
            return false;
        }
        if ('CanProcessBatch' in processor && typeof (processor as { CanProcessBatch?: unknown }).CanProcessBatch === 'function') {
            return (processor as { CanProcessBatch: () => boolean }).CanProcessBatch() !== false;
        }
        return true;
    }

    /**
     * Whether a batch's watermarks are read: a run that skips unchanged records, or a real run that does not (its
     * succeeded records' watermarks are refreshed). A dry run without skipping writes no watermark.
     */
    private readsWatermarks(options: RecordSetProcessOptions): options is RecordSetProcessOptions & { RecordProcessID: string; EntityID: string } {
        if (!options.RecordProcessID || !options.EntityID) {
            return false;
        }
        return options.SkipUnchanged === true || options.DryRun !== true;
    }

    /** Records the processor was handed: every processed record except those skipped on their watermark. */
    private attemptedOf(counts: RunCounts, tally: RunTally): number {
        return counts.Processed - tally.WatermarkSkipped;
    }

    /**
     * Keeps a result's pending Action log row in the run's in-flight set until it settles, so Process() can await
     * it before CompleteRun without the per-record loop ever waiting. Each entry removes itself, so the set holds
     * only rows still in flight.
     */
    private holdRunForLogRow(result: RecordResult, inFlight: Set<Promise<void>>): void {
        const persisted = result.ActionExecutionLogPersisted;
        if (!persisted) {
            return;
        }
        const held: Promise<void> = persisted.then(() => { inFlight.delete(held); }, () => { inFlight.delete(held); });
        inFlight.add(held);
    }

    /** Adds one record's outcome to the run's tally. */
    private tallyRecord(result: RecordResult, tally: RunTally): void {
        if (result.Status === 'Failed' && result.FailureKind === 'RejectedInvalid') {
            tally.RejectedInvalid++;
        }
    }

    /** One record's watermark write; a failure is logged, never thrown (the record's result stands). */
    private async updateWatermark(params: Parameters<WatermarkService['UpdateWatermark']>[0]): Promise<void> {
        try {
            await WatermarkService.Instance.UpdateWatermark(params);
        } catch (e) {
            LogError(`RecordSetProcessor: Failed to update watermark for record '${params.RecordID}': ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /** Runs `worker` over `items` with at most `limit` in flight at once. */
    private async runWithConcurrency<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
        if (limit <= 1) {
            for (const item of items) {
                await worker(item);
            }
            return;
        }
        let index = 0;
        const runNext = async (): Promise<void> => {
            while (index < items.length) {
                const current = index++;
                await worker(items[current]);
            }
        };
        await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => runNext()));
    }

    /** Ends a run its caller stopped: `Paused`, saying why. */
    private stopped(ctx: BatchLoopContext): ProcessRunStatusValue {
        const reason = ctx.options.Signal?.reason;
        const detail = reason instanceof Error ? reason.message : reason != null ? String(reason) : 'stop signal';
        ctx.setErrorMessage(`Stopped: ${detail}`);
        return 'Paused';
    }

    /** Invokes the pre-batch gate hook, failing closed (pausing the run) if the hook throws. */
    private async safeBeforeBatch(
        hook: NonNullable<RecordSetProcessOptions['OnBeforeBatch']>,
        processed: number,
    ): Promise<{ Continue: boolean; Reason?: string } | null> {
        try {
            return await hook(processed);
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            LogError(`RecordSetProcessor: OnBeforeBatch hook threw (failing closed): ${msg}`);
            return { Continue: false, Reason: `Pre-batch hook failed: ${msg}` };
        }
    }

    /** Invokes the budget-gate hook, treating a thrown hook as non-fatal (continue). */
    private async safeAfterBatch(
        hook: NonNullable<RecordSetProcessOptions['OnAfterBatch']>,
        records: RecordRef[],
        processed: number,
    ): Promise<{ Continue: boolean; Reason?: string } | null> {
        try {
            return await hook(records, processed);
        } catch (e) {
            LogError(`RecordSetProcessor: OnAfterBatch hook threw (continuing): ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    /** Merge per-record source controls (signal, attempt, delivery ID, progress) into the base context. */
    private buildRecordContext(base: RecordProcessorContext, record: RecordRef): RecordProcessorContext {
        if (!record.Signal && record.Attempt == null && record.MaxAttempts == null && !record.DeliveryID && !record.ReportProgress) {
            return base;
        }
        const signal = base.Signal && record.Signal
            ? AbortSignal.any([base.Signal, record.Signal])
            : (record.Signal ?? base.Signal);
        return {
            ...base,
            Signal: signal,
            Attempt: record.Attempt,
            MaxAttempts: record.MaxAttempts,
            DeliveryID: record.DeliveryID,
            ReportProgress: record.ReportProgress,
        };
    }

    /** Copy source-supplied DeliveryID / Attempt onto the result when the processor did not set them. */
    private attachSourceMeta(record: RecordRef, result: RecordResult): RecordResult {
        const needsDelivery = record.DeliveryID && !result.DeliveryID;
        const needsAttempt = record.Attempt != null && (result.AttemptCount == null || result.AttemptCount < record.Attempt);
        if (!needsDelivery && !needsAttempt) {
            return result;
        }
        return {
            ...result,
            ...(needsDelivery ? { DeliveryID: record.DeliveryID } : {}),
            ...(needsAttempt ? { AttemptCount: record.Attempt } : {}),
        };
    }

    /** Release claiming-source resources (heartbeat timers, consumers) without masking run errors. */
    private async safeCloseSource(source: RecordSetProcessOptions['Source']): Promise<void> {
        if (typeof source.Close !== 'function') {
            return;
        }
        try {
            await source.Close();
        } catch (e) {
            LogError(`RecordSetProcessor: source.Close() failed: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    private delay(ms: number): Promise<void> {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }
}

/** Internal mutable context threaded through the batch loop. */
interface BatchLoopContext {
    options: RecordSetProcessOptions;
    source: RecordSetProcessOptions['Source'];
    processor: RecordSetProcessOptions['Processor'];
    tracker: IProcessRunTracker;
    handle: RunHandle;
    provider: IMetadataProvider;
    /** What triggered the run (the run header's `TriggeredBy`), handed to every record's context. */
    triggeredBy: TriggeredByValue;
    batchSize: number;
    maxConcurrency: number;
    errorThreshold: number;
    delayMs: number;
    rateLimiter?: RateLimiter;
    counts: RunCounts;
    tally: RunTally;
    collectedResults?: RecordResult[];
    /** Action log rows the run's results named that have not landed yet; awaited before CompleteRun. */
    logRowsInFlight: Set<Promise<void>>;
    getCursor: () => ProcessCursor | undefined;
    setCursor: (c: ProcessCursor) => void;
    getTotal: () => number | null;
    setTotal: (t: number) => void;
    setErrorMessage: (m: string) => void;
}

/** What a run counts beyond {@link RunCounts}: its watermark skips (for the breaker) and rejected-invalid failures. */
interface RunTally {
    /** Records skipped on their watermark without being handed to the processor (not attempted). */
    WatermarkSkipped: number;
    RejectedInvalid: number;
}
