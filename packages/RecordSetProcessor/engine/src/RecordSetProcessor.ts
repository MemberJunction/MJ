/**
 * @fileoverview The Record Set Processor engine — the single substrate every set-iterating job
 * routes through. It owns async orchestration for batching, bounded concurrency, optional rate
 * limiting, checkpoints, and tracker persistence while delegating pure state transitions to
 * {@link RecordSetStateTransitions}.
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
import {
    ApplyBatchOutcome,
    BuildProcessRunSummary,
    ComputeBatchRequestSize,
    ComputeWaveSize,
    EvaluateCircuitBreaker,
    EvaluateStopDecision,
    NormalizeRunOptions,
    ResolveWriteBackFields,
    ShouldAdvanceWatermark,
    ShouldReadWatermarks,
    type BatchOutcomeItem,
    type GateVerdict,
    type RunTallyState,
    type SettledRecordOutcome,
    type StopDecision,
} from './RecordSetStateTransitions';
import { GenericProcessRunTracker } from './trackers/GenericProcessRunTracker';
import { WatermarkService, type WatermarkDecision } from './watermark/WatermarkService';
import type { OutputMappingConfig } from './writeBack';

/**
 * How many of a batch's watermark writes run at once on the batch path (`ProcessBatch`). Each record's watermark is its
 * own row (read, then saved, in that order); no state is shared across records, so they run concurrently once the
 * batch's results are in.
 */
export const BATCH_WATERMARK_WRITE_CONCURRENCY = 8; // Bounded concurrent watermark row upserts per batch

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
        const provider: IMetadataProvider = options.Provider ?? Metadata.Provider;
        const tracker: IProcessRunTracker = options.Tracker ?? new GenericProcessRunTracker();
        const normalized = NormalizeRunOptions(options);
        const rateLimiter = options.RateLimit
            ? new RateLimiter({ RequestsPerMinute: options.RateLimit.RequestsPerMinute, TokensPerMinute: options.RateLimit.TokensPerMinute })
            : undefined;
        const descriptor = options.Source.Describe();
        const meta: ProcessRunMeta = {
            RecordProcessID: options.RecordProcessID,
            ScheduledJobRunID: options.ScheduledJobRunID,
            EntityID: options.EntityID ?? descriptor.EntityID,
            TriggeredBy: options.TriggeredBy ?? 'Manual',
            SourceType: descriptor.SourceType,
            SourceID: descriptor.SourceID,
            SourceFilter: descriptor.SourceFilter,
            BatchSize: normalized.BatchSize,
            Configuration: options.Configuration,
            DryRun: options.DryRun,
            ResumeProcessRunID: options.ResumeProcessRunID,
        };

        const handle = await tracker.BeginRun(meta, options.ContextUser, provider);
        const counts: RunCounts = handle.InitialCounts
            ? { ...handle.InitialCounts }
            : { Processed: 0, Success: 0, Error: 0, Skipped: 0 };
        const tally: RunTallyState = { WatermarkSkipped: 0, RejectedInvalid: 0 };
        const collectedResults: RecordResult[] | undefined = options.Processor.BuildRunSummary ? [] : undefined;
        const logRowsInFlight = new Set<Promise<void>>();
        let cursor = normalized.ShouldResume ? await tracker.LoadResumeCursor(handle, options.ContextUser, provider) : undefined;
        let total: number | null = null;
        let status: ProcessRunStatusValue = 'Running';
        let errorMessage: string | undefined;
        const startTime = new Date();

        try {
            if (options.Processor.Preflight) {
                await options.Processor.Preflight({
                    ContextUser: options.ContextUser,
                    Provider: provider,
                    ProcessRunID: handle.ProcessRunID,
                    RecordProcessID: options.RecordProcessID,
                    EntityID: meta.EntityID,
                    DryRun: options.DryRun === true,
                    TriggeredBy: meta.TriggeredBy,
                });
            }
            status = await this.runBatchLoop({
                options, source: options.Source, processor: options.Processor, tracker, handle, provider,
                triggeredBy: meta.TriggeredBy, batchSize: normalized.BatchSize, maxConcurrency: normalized.MaxConcurrency,
                errorThreshold: normalized.ErrorThresholdPercent, delayMs: normalized.DelayMs, rateLimiter,
                counts, tally, collectedResults, logRowsInFlight,
                getCursor: () => cursor, setCursor: (c) => { cursor = c; },
                getTotal: () => total, setTotal: (t) => { total = t; },
                setErrorMessage: (m) => { errorMessage = m; },
            });
        } catch (e) {
            status = 'Failed';
            errorMessage = e instanceof Error ? e.message : String(e);
            LogError(`RecordSetProcessor: run failed: ${errorMessage}`);
        } finally {
            await this.safeCloseSource(options.Source);
        }

        const summary = BuildProcessRunSummary({
            RecordProcessID: options.RecordProcessID,
            DryRun: options.DryRun,
            Status: status,
            ErrorMessage: errorMessage,
            Counts: counts,
            Tally: tally,
            Total: total,
            StartTime: startTime,
            EndTime: new Date(),
            CollectedResults: collectedResults,
            Processor: options.Processor,
        });
        await Promise.all(logRowsInFlight);
        await tracker.CompleteRun(handle, summary, options.ContextUser, provider);
        return { ...summary, ProcessRunID: handle.ProcessRunID };
    }

    /**
     * Core async batch loop: reads waves, executes batches concurrently, checkpoints, and evaluates
     * pure stop and circuit-breaker transitions.
     */
    private async runBatchLoop(ctx: BatchLoopContext): Promise<ProcessRunStatusValue> {
        const waveSize = ComputeWaveSize(ctx.options.Processor.MaxConcurrentBatches);
        // eslint-disable-next-line no-constant-condition
        while (true) {
            const preStop = await this.checkBeforeWave(ctx);
            if (preStop) {
                return preStop;
            }
            const wave = await this.readWave(ctx, waveSize);
            if (wave.Batches.length === 0) {
                return 'Completed';
            }
            await this.executeWave(ctx, wave.Batches);
            const postStop = await this.checkAfterWave(ctx, wave);
            if (postStop) {
                return postStop;
            }
            if (wave.Exhausted) {
                return 'Completed';
            }
            if (ctx.delayMs > 0) {
                await new Promise((resolve) => setTimeout(resolve, ctx.delayMs));
            }
        }
    }

    /** Evaluates run-level abort signal and pre-batch gate before reading the next wave (failing closed on hook error). */
    private async checkBeforeWave(ctx: BatchLoopContext): Promise<ProcessRunStatusValue | undefined> {
        let beforeVerdict: GateVerdict | null | undefined;
        if (!ctx.options.Signal?.aborted && ctx.options.OnBeforeBatch) {
            try {
                beforeVerdict = await ctx.options.OnBeforeBatch(ctx.counts.Processed);
            } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                LogError(`RecordSetProcessor: OnBeforeBatch hook threw (failing closed): ${msg}`);
                beforeVerdict = { Continue: false, Reason: `Pre-batch hook failed: ${msg}` };
            }
        }
        return this.applyStopDecision(
            ctx,
            EvaluateStopDecision({
                SignalAborted: ctx.options.Signal?.aborted === true,
                SignalReason: ctx.options.Signal?.reason,
                BeforeBatchVerdict: beforeVerdict,
            }),
        );
    }

    /** Acquires rate-limit permits and executes all batches of a wave concurrently. */
    private async executeWave(ctx: BatchLoopContext, batches: RecordRef[][]): Promise<void> {
        if (ctx.rateLimiter) {
            for (let i = 0; i < batches.length; i++) {
                await ctx.rateLimiter.Acquire();
            }
        }
        const settled = await Promise.allSettled(batches.map((records) => this.processBatch(records, ctx)));
        const rejected = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (rejected) {
            throw rejected.reason;
        }
        ctx.options.OnProgress?.({ ...ctx.counts, Total: ctx.getTotal() });
    }

    /** Evaluates mid-wave abort, cursor checkpoint, budget gate, and circuit breaker after a wave. */
    private async checkAfterWave(ctx: BatchLoopContext, wave: WaveReadResult): Promise<ProcessRunStatusValue | undefined> {
        const midStop = this.applyStopDecision(
            ctx,
            EvaluateStopDecision({
                SignalAborted: ctx.options.Signal?.aborted === true,
                SignalReason: ctx.options.Signal?.reason,
            }),
        );
        if (midStop) {
            return midStop;
        }

        ctx.setCursor(wave.NextCursor);
        const checkpointContinue = await ctx.tracker.Checkpoint(
            ctx.handle,
            wave.NextCursor,
            ctx.counts,
            ctx.options.ContextUser,
            ctx.provider,
        );
        if (!checkpointContinue) {
            const intent = ctx.tracker.GetControlIntent?.(ctx.handle);
            return intent === 'Cancel' ? 'Cancelled' : 'Paused';
        }
        const afterVerdict = ctx.options.OnAfterBatch
            ? await this.safeAfterBatch(ctx.options.OnAfterBatch, wave.Batches.flat(), ctx.counts.Processed)
            : undefined;
        const postStop = this.applyStopDecision(
            ctx,
            EvaluateStopDecision({
                SignalAborted: false,
                CheckpointContinue: checkpointContinue,
                AfterBatchVerdict: afterVerdict,
            }),
        );
        if (postStop) {
            return postStop;
        }

        const breaker = EvaluateCircuitBreaker({
            Counts: ctx.counts,
            WatermarkSkipped: ctx.tally.WatermarkSkipped,
            ErrorThresholdPercent: ctx.errorThreshold,
        });
        if (breaker.Tripped) {
            ctx.setErrorMessage(breaker.ErrorMessage ?? 'Circuit breaker tripped');
            return 'Failed';
        }
        return undefined;
    }

    /** Applies a {@link StopDecision} to run error state and returns the stop status if stopped. */
    private applyStopDecision(ctx: BatchLoopContext, decision: StopDecision): ProcessRunStatusValue | undefined {
        if (!decision.ShouldStop) {
            return undefined;
        }
        if (decision.ErrorMessage) {
            ctx.setErrorMessage(decision.ErrorMessage);
        }
        return decision.Status ?? 'Paused';
    }

    /** Reads up to `waveSize` consecutive batches from the cursor, bounded by `MaxRecords`. */
    private async readWave(ctx: BatchLoopContext, waveSize: number): Promise<WaveReadResult> {
        const batches: RecordRef[][] = [];
        let cursor = ctx.getCursor();
        let read = 0;
        while (batches.length < waveSize) {
            const requestSize = ComputeBatchRequestSize(ctx.batchSize, ctx.options.MaxRecords, ctx.counts.Processed + read);
            if (requestSize <= 0) {
                return { Batches: batches, NextCursor: cursor, Exhausted: true };
            }
            const batch = await ctx.source.NextBatch(cursor, requestSize, ctx.options.ContextUser, ctx.provider);
            if (batch.TotalRowCount != null && ctx.getTotal() == null) {
                ctx.setTotal(batch.TotalRowCount);
            }
            if (batch.Records.length === 0) {
                return { Batches: batches, NextCursor: cursor, Exhausted: true };
            }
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

    /** Evaluates watermarks, skips unchanged records, and dispatches batch or per-record execution. */
    private async processBatch(records: RecordRef[], ctx: BatchLoopContext): Promise<void> {
        const recordContext: RecordProcessorContext = {
            ContextUser: ctx.options.ContextUser,
            Provider: ctx.provider,
            ProcessRunID: ctx.handle.ProcessRunID,
            RecordProcessID: ctx.options.RecordProcessID,
            EntityID: ctx.options.EntityID,
            OverwriteHumanValues: ctx.options.OverwriteHumanValues,
            DryRun: ctx.options.DryRun === true,
            TriggeredBy: ctx.triggeredBy,
            Signal: ctx.options.Signal,
        };

        const watermarkDecisions = await this.loadBatchWatermarks(records, ctx);
        const skippedRecords = records.filter((r) => watermarkDecisions?.get(r.RecordID)?.ShouldSkip);
        const eligibleRecords = records.filter((r) => !watermarkDecisions?.get(r.RecordID)?.ShouldSkip);

        for (const record of skippedRecords) {
            this.settleBatchItems([], 1, ctx);
            await ctx.tracker.RecordResult(ctx.handle, record, { Status: 'Skipped', DurationMs: 0 }, ctx.options.ContextUser, ctx.provider);
        }

        if (eligibleRecords.length === 0 || ctx.options.Signal?.aborted) {
            return;
        }
        if (this.supportsProcessBatch(ctx.options.Processor)) {
            await this.runBatchProcessor(eligibleRecords, watermarkDecisions, recordContext, ctx);
            return;
        }
        await this.runWithConcurrency(eligibleRecords, ctx.maxConcurrency, (record) =>
            this.runRecordWorker(record, watermarkDecisions, recordContext, ctx),
        );
    }

    /** Whether the processor (or a decorator's wrapped inner processor) supports `ProcessBatch`. */
    private supportsProcessBatch(
        processor: IRecordProcessor,
    ): processor is IRecordProcessor & Required<Pick<IRecordProcessor, 'ProcessBatch'>> {
        if (typeof processor.ProcessBatch !== 'function') {
            return false;
        }
        if ('CanProcessBatch' in processor && typeof (processor as { CanProcessBatch?: unknown }).CanProcessBatch === 'function') {
            return (processor as { CanProcessBatch: () => boolean }).CanProcessBatch() !== false;
        }
        return true;
    }

    /** Loads batch watermark decisions when change tracking or refresh is enabled for the run. */
    private async loadBatchWatermarks(
        records: RecordRef[],
        ctx: BatchLoopContext,
    ): Promise<Map<string, WatermarkDecision> | undefined> {
        const {
            RecordProcessID,
            EntityID,
            WatermarkStrategy = 'Checksum',
            SkipUnchanged,
            LastRunAt,
            Processor,
            ContextUser,
            OverwriteHumanValues,
            DryRun,
        } = ctx.options;
        if (!ShouldReadWatermarks({ RecordProcessID, EntityID, SkipUnchanged, DryRun }) || !RecordProcessID || !EntityID) {
            return undefined;
        }
        try {
            const writeBackFields = ResolveWriteBackFields(
                Processor as {
                    GetWriteBackFields?: () => string[];
                    getWriteBackFields?: () => string[];
                    OutputMapping?: OutputMappingConfig;
                },
            );
            return await WatermarkService.Instance.CheckBatchWatermarks({
                RecordProcessID,
                EntityID,
                Records: records,
                Strategy: WatermarkStrategy,
                SkipUnchanged,
                LastRunAt,
                Processor,
                ContextUser,
                Provider: ctx.provider,
                ProcessRunID: ctx.handle.ProcessRunID,
                MaxConcurrency: ctx.maxConcurrency,
                ExcludeFields: writeBackFields,
                OverwriteHumanValues: OverwriteHumanValues === true,
            });
        } catch (e) {
            LogError(`RecordSetProcessor: Watermark check failed (proceeding without skipping): ${e instanceof Error ? e.message : String(e)}`);
            return undefined;
        }
    }

    /** Executes a batch processor, settling and persisting one outcome at a time against live abort signals. */
    private async runBatchProcessor(
        eligibleRecords: RecordRef[],
        watermarkDecisions: Map<string, WatermarkDecision> | undefined,
        recordContext: RecordProcessorContext,
        ctx: BatchLoopContext,
    ): Promise<void> {
        const batchStarted = Date.now();
        const batchResults = await this.invokeProcessBatch(eligibleRecords, recordContext, ctx.options.Processor);
        const fallbackDurationMs = Math.round((Date.now() - batchStarted) / Math.max(1, eligibleRecords.length));

        const watermarkWritesByRecord = new Map<string, () => Promise<void>>();
        for (const record of eligibleRecords) {
            const lookupKey = record.DeliveryID && batchResults.has(record.DeliveryID) ? record.DeliveryID : record.RecordID;
            const settled = this.settleBatchItems([{
                Record: record,
                Result: batchResults.get(lookupKey),
                HasResult: batchResults.has(lookupKey),
                FallbackDurationMs: fallbackDurationMs,
                BasisHash: watermarkDecisions?.get(record.RecordID)?.BasisHash,
            }], 0, ctx);
            if (settled.length === 0) {
                continue;
            }
            const [outcome] = settled;
            await this.persistOutcome(outcome, ctx);
            if (outcome.AdvanceWatermark) {
                watermarkWritesByRecord.set(RecordIDs.Key(outcome.Record.RecordID), () =>
                    this.writeRecordWatermark(outcome, watermarkDecisions?.get(outcome.Record.RecordID), ctx),
                );
            }
        }
        await this.runWithConcurrency(
            Array.from(watermarkWritesByRecord.values()),
            BATCH_WATERMARK_WRITE_CONCURRENCY,
            (write) => write(),
        );
    }

    /** Calls `Processor.ProcessBatch` and normalizes Map, array, or thrown results into a keyed map. */
    private async invokeProcessBatch(
        eligibleRecords: RecordRef[],
        recordContext: RecordProcessorContext,
        processor: RecordSetProcessOptions['Processor'],
    ): Promise<Map<string, RecordResult>> {
        try {
            const raw = await processor.ProcessBatch!(eligibleRecords, recordContext);
            if (raw instanceof Map) {
                return raw;
            }
            if (Array.isArray(raw)) {
                return new Map(
                    eligibleRecords.map((rec, i) => [
                        rec.DeliveryID ?? rec.RecordID,
                        raw[i] ?? { Status: 'Failed', ErrorMessage: 'No result returned for record' },
                    ]),
                );
            }
            return new Map();
        } catch (e) {
            const errMsg = e instanceof Error ? e.message : String(e);
            return new Map(
                eligibleRecords.map((r) => [r.DeliveryID ?? r.RecordID, { Status: 'Failed', ErrorMessage: errMsg }]),
            );
        }
    }

    /** Processes one eligible record and settles its outcome via {@link ApplyBatchOutcome}. */
    private async runRecordWorker(
        record: RecordRef,
        watermarkDecisions: Map<string, WatermarkDecision> | undefined,
        recordContext: RecordProcessorContext,
        ctx: BatchLoopContext,
    ): Promise<void> {
        if (ctx.options.Signal?.aborted) {
            return;
        }
        const perRecordContext = this.buildRecordContext(recordContext, record);
        const decision = watermarkDecisions?.get(record.RecordID);
        const preStartAborted = perRecordContext.Signal?.aborted === true;
        const started = Date.now();
        let rawResult: RecordResult | undefined;
        if (!preStartAborted) {
            try {
                rawResult = await ctx.options.Processor.ProcessRecord(record, perRecordContext);
            } catch (e) {
                rawResult = { Status: 'Failed', ErrorMessage: e instanceof Error ? e.message : String(e) };
            }
        }
        const settled = this.settleBatchItems([{
            Record: record,
            Result: rawResult,
            HasResult: rawResult !== undefined,
            FallbackDurationMs: Date.now() - started,
            BasisHash: decision?.BasisHash,
            PreStartRecordAborted: preStartAborted,
        }], 0, ctx);
        if (settled.length === 0) {
            return;
        }
        const [outcome] = settled;
        if (outcome.AdvanceWatermark) {
            await this.writeRecordWatermark(outcome, decision, ctx);
        }
        await this.persistOutcome(outcome, ctx);
    }

    /** Applies pure state accounting to `ctx.counts` and `ctx.tally` and returns settled items. */
    private settleBatchItems(
        items: BatchOutcomeItem[],
        watermarkSkippedCount: number,
        ctx: BatchLoopContext,
    ): SettledRecordOutcome[] {
        const next = ApplyBatchOutcome({
            Counts: ctx.counts,
            Tally: ctx.tally,
            Items: items,
            WatermarkSkippedCount: watermarkSkippedCount,
            RunSignalAborted: ctx.options.Signal?.aborted === true,
            DryRun: ctx.options.DryRun,
            RecordProcessID: ctx.options.RecordProcessID,
            EntityID: ctx.options.EntityID,
        });
        Object.assign(ctx.counts, next.Counts);
        Object.assign(ctx.tally, next.Tally);
        return next.Settled;
    }

    /** Records a settled outcome in summary results, tracks pending log rows, and writes tracker detail. */
    private async persistOutcome(outcome: SettledRecordOutcome, ctx: BatchLoopContext): Promise<void> {
        ctx.collectedResults?.push(outcome.Result);
        const persisted = outcome.Result.ActionExecutionLogPersisted;
        if (persisted) {
            const held: Promise<void> = persisted.then(
                () => { ctx.logRowsInFlight.delete(held); },
                () => { ctx.logRowsInFlight.delete(held); },
            );
            ctx.logRowsInFlight.add(held);
        }
        await ctx.tracker.RecordResult(ctx.handle, outcome.Record, outcome.Result, ctx.options.ContextUser, ctx.provider);
    }

    /** Persists one record's watermark when {@link ShouldAdvanceWatermark} holds, without throwing on save failure. */
    private async writeRecordWatermark(
        outcome: SettledRecordOutcome,
        decision: WatermarkDecision | undefined,
        ctx: BatchLoopContext,
    ): Promise<void> {
        const { RecordProcessID, EntityID, DryRun, ContextUser } = ctx.options;
        const basisHash = decision?.BasisHash;
        if (
            !ShouldAdvanceWatermark({
                Status: outcome.Result.Status,
                DryRun,
                BasisHash: basisHash,
                RecordProcessID,
                EntityID,
            }) ||
            !basisHash ||
            !RecordProcessID ||
            !EntityID
        ) {
            return;
        }
        try {
            await WatermarkService.Instance.UpdateWatermark({
                RecordProcessID,
                EntityID,
                RecordID: outcome.Record.RecordID,
                BasisHash: basisHash,
                ExistingWatermark: decision.ExistingWatermark,
                ContextUser,
                Provider: ctx.provider,
            });
        } catch (e) {
            LogError(`RecordSetProcessor: Failed to update watermark for record '${outcome.Record.RecordID}': ${e instanceof Error ? e.message : String(e)}`);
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

    /** Invokes the budget-gate hook, treating a thrown hook as non-fatal (continue). */
    private async safeAfterBatch(
        hook: NonNullable<RecordSetProcessOptions['OnAfterBatch']>,
        records: RecordRef[],
        processed: number,
    ): Promise<GateVerdict | null> {
        try {
            return await hook(records, processed);
        } catch (e) {
            LogError(`RecordSetProcessor: OnAfterBatch hook threw (continuing): ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    /** Merges per-record source controls (signal, attempt, delivery ID, progress) into the base context. */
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

    /** Releases claiming-source resources (heartbeat timers, consumers) without masking run errors. */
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
}

/** Wave read result returned by {@link RecordSetProcessor.readWave}. */
interface WaveReadResult {
    Batches: RecordRef[][];
    NextCursor: ProcessCursor | undefined;
    Exhausted: boolean;
}

/** Internal mutable context threaded through the batch loop. */
interface BatchLoopContext {
    options: RecordSetProcessOptions;
    source: RecordSetProcessOptions['Source'];
    processor: RecordSetProcessOptions['Processor'];
    tracker: IProcessRunTracker;
    handle: RunHandle;
    provider: IMetadataProvider;
    triggeredBy: TriggeredByValue;
    batchSize: number;
    maxConcurrency: number;
    errorThreshold: number;
    delayMs: number;
    rateLimiter?: RateLimiter;
    counts: RunCounts;
    tally: RunTallyState;
    collectedResults?: RecordResult[];
    logRowsInFlight: Set<Promise<void>>;
    getCursor: () => ProcessCursor | undefined;
    setCursor: (c: ProcessCursor) => void;
    getTotal: () => number | null;
    setTotal: (t: number) => void;
    setErrorMessage: (m: string) => void;
}
