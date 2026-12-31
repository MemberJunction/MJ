/**
 * @fileoverview Pure, zero-I/O state-transition functions for {@link RecordSetProcessor}.
 * Owns batch outcome accounting, circuit-breaker evaluation, stop/pause/cursor-hold decisions,
 * watermark advancement gating, and bounded wave/request sizing without async I/O or side effects.
 * @module @memberjunction/record-set-processor
 */

import type {
    ProcessRunStatusValue,
    ProcessRunSummary,
    RecordRef,
    RecordResult,
    RecordSetProcessOptions,
    RunCounts,
} from '@memberjunction/record-set-processor-base';

/** Default batch size when a caller omits `BatchSize`. */
const DEFAULT_BATCH_SIZE = 100; // Standard page size balancing throughput and checkpoint granularity
/** Default error-rate circuit-breaker ceiling (percentage) when omitted. */
const DEFAULT_ERROR_THRESHOLD_PERCENT = 20; // Trips when >20% of attempted records fail

/** Additional per-run tallies tracked alongside {@link RunCounts}. */
export interface RunTallyState {
    /** Records skipped on their watermark without entering the processor (excluded from circuit-breaker denominator). */
    WatermarkSkipped: number;
    /** Records rejected due to output constraint violations. */
    RejectedInvalid: number;
}

/** Normalized execution defaults derived from `RecordSetProcessOptions`. */
export interface NormalizedRunOptions {
    BatchSize: number;
    MaxConcurrency: number;
    ErrorThresholdPercent: number;
    DelayMs: number;
    ShouldResume: boolean;
}

/** Input options subset required to normalize execution defaults. */
export interface RunOptionsDefaultsInput {
    BatchSize?: number;
    MaxConcurrency?: number;
    ErrorThresholdPercent?: number;
    DelayBetweenBatchesMs?: number;
    Resume?: boolean;
}

/** Verdict returned by pre-batch or post-batch gate hooks. */
export interface GateVerdict {
    Continue: boolean;
    Reason?: string;
}

/** Input to {@link EvaluateStopDecision} across stop signals, checkpoints, and gate hooks. */
export interface StopDecisionInput {
    SignalAborted: boolean;
    SignalReason?: unknown;
    CheckpointContinue?: boolean;
    BeforeBatchVerdict?: GateVerdict | null;
    AfterBatchVerdict?: GateVerdict | null;
}

/** Pure decision describing whether the loop must pause and whether the resume cursor may advance. */
export interface StopDecision {
    ShouldStop: boolean;
    ShouldAdvanceCursor: boolean;
    Status?: ProcessRunStatusValue;
    ErrorMessage?: string;
}

/** Input to {@link EvaluateCircuitBreaker}. */
export interface CircuitBreakerInput {
    Counts: Readonly<RunCounts>;
    WatermarkSkipped: number;
    ErrorThresholdPercent: number;
}

/** Deterministic verdict from {@link EvaluateCircuitBreaker}. */
export interface CircuitBreakerDecision {
    Tripped: boolean;
    Attempted: number;
    ErrorRatePercent: number;
    ErrorMessage?: string;
}

/** Input to {@link ShouldAdvanceWatermark}. */
export interface WatermarkAdvanceInput {
    Status: RecordResult['Status'];
    DryRun?: boolean;
    BasisHash?: string;
    RecordProcessID?: string;
    EntityID?: string;
}

/** Input to {@link ShouldReadWatermarks}. */
export interface WatermarkReadInput {
    RecordProcessID?: string;
    EntityID?: string;
    SkipUnchanged?: boolean;
    DryRun?: boolean;
}

/** Single processed (or pre-aborted) record candidate handed to {@link ApplyBatchOutcome}. */
export interface BatchOutcomeItem {
    Record: RecordRef;
    Result?: RecordResult;
    HasResult: boolean;
    FallbackDurationMs: number;
    BasisHash?: string;
    PreStartRecordAborted?: boolean;
}

/** Input to {@link ApplyBatchOutcome}. */
export interface ApplyBatchOutcomeInput {
    Counts: Readonly<RunCounts>;
    Tally: Readonly<RunTallyState>;
    Items: ReadonlyArray<BatchOutcomeItem>;
    WatermarkSkippedCount: number;
    RunSignalAborted: boolean;
    DryRun?: boolean;
    RecordProcessID?: string;
    EntityID?: string;
}

/** A single settled record outcome ready for persistence and optional watermark refresh. */
export interface SettledRecordOutcome {
    Record: RecordRef;
    Result: RecordResult;
    AdvanceWatermark: boolean;
}

/** Pure state transition output from {@link ApplyBatchOutcome}. */
export interface ApplyBatchOutcomeOutput {
    Counts: RunCounts;
    Tally: RunTallyState;
    Settled: SettledRecordOutcome[];
}

/** Input to {@link ResolveFinalRunOutcome}. */
export interface FinalRunOutcomeInput {
    Status: ProcessRunStatusValue;
    ErrorMessage?: string;
    Counts: Readonly<RunCounts>;
    Tally: Readonly<RunTallyState>;
    FailRunOnRecordError?: boolean;
}

/** Resolved terminal status and error message for a run. */
export interface FinalRunOutcome {
    Status: ProcessRunStatusValue;
    ErrorMessage?: string;
}

/** Input to {@link BuildProcessRunSummary}. */
export interface BuildRunSummaryInput {
    RecordProcessID?: string;
    DryRun?: boolean;
    Status: ProcessRunStatusValue;
    ErrorMessage?: string;
    Counts: Readonly<RunCounts>;
    Tally: Readonly<RunTallyState>;
    Total: number | null;
    StartTime: Date;
    EndTime: Date;
    CollectedResults?: ReadonlyArray<RecordResult>;
    Processor: Pick<RecordSetProcessOptions['Processor'], 'FailRunOnRecordError' | 'BuildRunSummary'>;
}

/**
 * Normalizes run execution knobs with safe lower bounds and defaults.
 *
 * @param options - Partial run options from the caller.
 * @returns Normalized execution defaults.
 */
export function NormalizeRunOptions(options: RunOptionsDefaultsInput): NormalizedRunOptions {
    return {
        BatchSize: options.BatchSize ?? DEFAULT_BATCH_SIZE,
        MaxConcurrency: Math.max(1, options.MaxConcurrency ?? 1),
        ErrorThresholdPercent: options.ErrorThresholdPercent ?? DEFAULT_ERROR_THRESHOLD_PERCENT,
        DelayMs: options.DelayBetweenBatchesMs ?? 0,
        ShouldResume: options.Resume ?? true,
    };
}

/**
 * Extracts configured write-back field names from a processor for watermark exclusion.
 *
 * @param processor - Optional processor exposing `GetWriteBackFields`, `getWriteBackFields`, or `OutputMapping`.
 * @returns Field names to exclude from content hashing, or `undefined`.
 */
export function ResolveWriteBackFields(processor: {
    GetWriteBackFields?: () => string[];
    getWriteBackFields?: () => string[];
    OutputMapping?: { fields?: Record<string, unknown> };
}): string[] | undefined {
    if (typeof processor.GetWriteBackFields === 'function') {
        return processor.GetWriteBackFields();
    }
    if (typeof processor.getWriteBackFields === 'function') {
        return processor.getWriteBackFields();
    }
    if (processor.OutputMapping?.fields) {
        return Object.keys(processor.OutputMapping.fields);
    }
    return undefined;
}

/**
 * Computes the bounded number of concurrent batches per wave (`>= 1`).
 *
 * @param maxConcurrentBatches - Processor-declared wave concurrency.
 * @returns Positive integer wave size.
 */
export function ComputeWaveSize(maxConcurrentBatches: number | undefined): number {
    return Math.max(1, Math.floor(maxConcurrentBatches || 1));
}

/**
 * Computes the next `NextBatch` request size without exceeding `MaxRecords`.
 * Returns `0` once `consumed` has reached `maxRecords`.
 *
 * @param batchSize - Configured batch size.
 * @param maxRecords - Optional hard cap for the run.
 * @param consumed - Records already processed or queued in the current wave.
 * @returns Bounded batch size (`0` when exhausted).
 */
export function ComputeBatchRequestSize(
    batchSize: number,
    maxRecords: number | undefined,
    consumed: number,
): number {
    if (maxRecords == null) {
        return batchSize;
    }
    return Math.max(0, Math.min(batchSize, maxRecords - consumed));
}

/**
 * Determines whether batch watermarks should be queried before processing a batch.
 * A dry run without `SkipUnchanged` never reads or refreshes watermarks.
 *
 * @param input - Run watermark configuration flags.
 * @returns True when watermark decisions must be loaded.
 */
export function ShouldReadWatermarks(input: WatermarkReadInput): boolean {
    if (!input.RecordProcessID || !input.EntityID) {
        return false;
    }
    return input.SkipUnchanged === true || input.DryRun !== true;
}

/**
 * Determines whether a single record's watermark should be advanced after processing.
 * Only succeeded, non-dry-run records with a computed basis hash and process/entity IDs advance.
 *
 * @param input - Record outcome and run watermark identifiers.
 * @returns True when the record's watermark should be written.
 */
export function ShouldAdvanceWatermark(input: WatermarkAdvanceInput): boolean {
    return (
        input.Status === 'Succeeded' &&
        input.DryRun !== true &&
        Boolean(input.BasisHash) &&
        Boolean(input.RecordProcessID) &&
        Boolean(input.EntityID)
    );
}

/**
 * Evaluates whether the error-rate circuit breaker has tripped over attempted records
 * (`Processed - WatermarkSkipped`).
 *
 * @param input - Cumulative run counts, watermark skip count, and threshold percent.
 * @returns Circuit-breaker decision including attempted count and computed error rate.
 */
export function EvaluateCircuitBreaker(input: CircuitBreakerInput): CircuitBreakerDecision {
    const attempted = Math.max(0, input.Counts.Processed - input.WatermarkSkipped);
    if (attempted <= 0 || input.Counts.Error <= 0) {
        return { Tripped: false, Attempted: attempted, ErrorRatePercent: 0 };
    }
    const errorRate = (input.Counts.Error / attempted) * 100;
    if (errorRate > input.ErrorThresholdPercent) {
        return {
            Tripped: true,
            Attempted: attempted,
            ErrorRatePercent: errorRate,
            ErrorMessage: `Circuit breaker: error rate ${errorRate.toFixed(1)}% of ${attempted} attempted records exceeded ${input.ErrorThresholdPercent}%`,
        };
    }
    return { Tripped: false, Attempted: attempted, ErrorRatePercent: errorRate };
}

/**
 * Evaluates whether the batch loop should pause for an abort signal, pre-batch gate,
 * tracker checkpoint cancellation, or post-batch budget gate, and whether the cursor may advance.
 *
 * @param input - Current signal, checkpoint, and gate hook verdicts.
 * @returns Pure stop/cursor decision.
 */
export function EvaluateStopDecision(input: StopDecisionInput): StopDecision {
    if (input.SignalAborted) {
        const detail = input.SignalReason instanceof Error
            ? input.SignalReason.message
            : String(input.SignalReason ?? 'stop signal');
        return { ShouldStop: true, ShouldAdvanceCursor: false, Status: 'Paused', ErrorMessage: `Stopped: ${detail}` };
    }
    if (input.BeforeBatchVerdict && !input.BeforeBatchVerdict.Continue) {
        const reason = input.BeforeBatchVerdict.Reason || 'pre-batch gate refused';
        return { ShouldStop: true, ShouldAdvanceCursor: false, Status: 'Paused', ErrorMessage: `Auto-paused: ${reason}` };
    }
    if (input.CheckpointContinue === false) {
        return { ShouldStop: true, ShouldAdvanceCursor: true, Status: 'Paused' };
    }
    if (input.AfterBatchVerdict && !input.AfterBatchVerdict.Continue) {
        const reason = input.AfterBatchVerdict.Reason || 'budget exceeded';
        return { ShouldStop: true, ShouldAdvanceCursor: true, Status: 'Paused', ErrorMessage: `Auto-paused: ${reason}` };
    }
    return { ShouldStop: false, ShouldAdvanceCursor: true };
}

/**
 * Applies a batch of record outcomes and watermark skips to immutable copies of {@link RunCounts}
 * and {@link RunTallyState}, returning settled outcomes and watermark-advancement flags.
 *
 * @param input - Prior run counts/tally, batch items, abort state, and watermark context.
 * @returns Updated counts, tally, and settled records ready for persistence.
 */
export function ApplyBatchOutcome(input: ApplyBatchOutcomeInput): ApplyBatchOutcomeOutput {
    const counts: RunCounts = {
        Processed: input.Counts.Processed + input.WatermarkSkippedCount,
        Success: input.Counts.Success,
        Error: input.Counts.Error,
        Skipped: input.Counts.Skipped + input.WatermarkSkippedCount,
    };
    const tally: RunTallyState = {
        WatermarkSkipped: input.Tally.WatermarkSkipped + input.WatermarkSkippedCount,
        RejectedInvalid: input.Tally.RejectedInvalid,
    };
    const settled: SettledRecordOutcome[] = [];

    for (const item of input.Items) {
        const result = resolveRecordResult(item, input.RunSignalAborted);
        if (!result) {
            continue;
        }
        counts.Processed++;
        if (result.Status === 'Succeeded') {
            counts.Success++;
        } else if (result.Status === 'Skipped') {
            counts.Skipped++;
        } else {
            counts.Error++;
            if (result.FailureKind === 'RejectedInvalid') {
                tally.RejectedInvalid++;
            }
        }
        settled.push({
            Record: item.Record,
            Result: result,
            AdvanceWatermark: ShouldAdvanceWatermark({
                Status: result.Status,
                DryRun: input.DryRun,
                BasisHash: item.BasisHash,
                RecordProcessID: input.RecordProcessID,
                EntityID: input.EntityID,
            }),
        });
    }

    return { Counts: counts, Tally: tally, Settled: settled };
}

/**
 * Resolves the terminal run status after the batch loop finishes, enforcing
 * `FailRunOnRecordError` when a completed run recorded any failures.
 *
 * @param input - Loop exit status, counts, tally, and strict-error flag.
 * @returns Final run status and optional error message.
 */
export function ResolveFinalRunOutcome(input: FinalRunOutcomeInput): FinalRunOutcome {
    if (input.FailRunOnRecordError && input.Status === 'Completed' && input.Counts.Error > 0) {
        const attempted = Math.max(0, input.Counts.Processed - input.Tally.WatermarkSkipped);
        return {
            Status: 'Failed',
            ErrorMessage: `${input.Counts.Error} of ${attempted} attempted records failed (${input.Tally.RejectedInvalid} rejected by output constraints)`,
        };
    }
    return { Status: input.Status, ErrorMessage: input.ErrorMessage };
}

/**
 * Builds the terminal {@link ProcessRunSummary}, enforcing `FailRunOnRecordError` and
 * optional processor `BuildRunSummary` hooks.
 *
 * @param input - Final run counts, status, timestamps, and processor summary hook.
 * @returns Complete summary ready for tracker completion and caller return.
 */
export function BuildProcessRunSummary(input: BuildRunSummaryInput): ProcessRunSummary {
    const finalOutcome = ResolveFinalRunOutcome({
        Status: input.Status,
        ErrorMessage: input.ErrorMessage,
        Counts: input.Counts,
        Tally: input.Tally,
        FailRunOnRecordError: input.Processor.FailRunOnRecordError,
    });
    const processorSummary = input.CollectedResults && input.Processor.BuildRunSummary
        ? input.Processor.BuildRunSummary({
              RecordProcessID: input.RecordProcessID,
              Counts: { ...input.Counts },
              Status: finalOutcome.Status,
              DryRun: input.DryRun === true,
              Results: input.CollectedResults,
          })
        : undefined;
    const {
        Total,
        Counts: { Processed, Success, Error, Skipped },
        StartTime,
        EndTime,
    } = input;
    return {
        Status: finalOutcome.Status,
        Total,
        Processed,
        Success,
        Error,
        Skipped,
        StartTime,
        EndTime,
        ErrorMessage: finalOutcome.ErrorMessage,
        ...(processorSummary?.ResultSummary !== undefined ? { ResultSummary: processorSummary.ResultSummary } : {}),
        ...(processorSummary?.WouldRefuse !== undefined ? { WouldRefuse: processorSummary.WouldRefuse } : {}),
    };
}

function resolveRecordResult(item: BatchOutcomeItem, runSignalAborted: boolean): RecordResult | undefined {
    if (item.PreStartRecordAborted) {
        return attachRecordSourceMeta(item.Record, {
            Status: 'Skipped',
            ErrorMessage: 'Record aborted before processing (cancelled or lease lost)',
            DurationMs: 0,
        });
    }
    if (!item.HasResult && runSignalAborted) {
        return undefined;
    }
    let result = item.Result ?? { Status: 'Failed', ErrorMessage: 'No result returned from batch processor' };
    const isUnsettledFailure = result.Status !== 'Succeeded' && result.Status !== 'Skipped';
    if (runSignalAborted && isUnsettledFailure) {
        return undefined;
    }
    if (item.Record.Signal?.aborted === true && isUnsettledFailure) {
        result = { ...result, Status: 'Skipped' };
    }
    if (result.DurationMs == null) {
        result = { ...result, DurationMs: item.FallbackDurationMs };
    }
    return attachRecordSourceMeta(item.Record, result);
}

function attachRecordSourceMeta(record: RecordRef, result: RecordResult): RecordResult {
    const needsDelivery = Boolean(record.DeliveryID && !result.DeliveryID);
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
