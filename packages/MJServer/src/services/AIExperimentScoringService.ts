/**
 * @fileoverview WorkQueue async scoring service and handler for live AI canary experiments
 * (Contract B Slice B/S-3).
 *
 * Security & correctness invariants:
 * - ALL writes to `MJ: Split Test Run Scores` and `MJ: Split Test Snapshots` execute strictly
 *   inside `ServerOperationScopeManager.Instance.RunWithAuthority(...)` using the exact B/S-1
 *   operation keys registered in `metadata/entities/.split-test-ai-evaluation-entities.json`.
 * - Every scoring claim mints a fresh UUID `ClaimToken`, persists `Status = 'Running'`, and
 *   re-reads with `BypassCache: true` to fence duplicate workers before executing any evaluator.
 * - Every terminal write verifies `Status === 'Running'` AND `UUIDsEqual(row.ClaimToken, claimToken)`
 *   against a fresh `BypassCache: true` read so stale workers cannot double-score or overwrite results.
 * - **Managed-goal zero-overwrite protection:** scoring enqueue, claim, recording, and snapshot
 *   rollup strictly skip human-managed goals (only goals tagged `managedBy: 'AIExperimentScoring'`,
 *   `Custom.ManagedBy: 'AIExperimentScoring'`, or `oracleScoring` are written).
 * - Snapshot rollup computes Bayesian posteriors, frequentist z-tests, credible intervals, and
 *   pre-sampling SRM using `EvaluatedDenominator` via `@memberjunction/split-tests`.
 * - 100% model-agnostic (zero hardcoded model names or vendor IDs).
 *
 * @module @memberjunction/server
 */

import { createHash, randomUUID } from 'node:crypto';
import {
    BaseSingleton,
    EscapeSQLString,
    GroupByUUID,
    IsValidUUID,
    RegisterClass,
    SafeJSONParse,
    ShutdownRegistry,
    UUIDsEqual,
    type IShutdownable,
} from '@memberjunction/global';
import {
    LogError,
    LogStatus,
    RunView,
    ServerOperationScopeManager,
    WellKnownUserSource,
    type ExecuteSQLOptions,
    type IMetadataProvider,
    type IRunViewProvider,
    type UserInfo,
} from '@memberjunction/core';
import type {
    MJSplitTestEntity,
    MJSplitTestGoalEntity,
    MJSplitTestGoalEntity_ISplitTestGoalConfiguration,
    MJSplitTestRunObservationEntity,
    MJSplitTestRunScoreEntity,
    MJSplitTestRunScoreEntity_ISplitTestRunScoreConfiguration,
    MJSplitTestSnapshotEntity,
    MJSplitTestVariantEntity,
} from '@memberjunction/core-entities';
import {
    AI_EXPERIMENT_SCORING_MANAGED_BY,
    ComputeGoalStatisticsDetailed,
    ComputeSampleRatioMismatch,
    HashStringToSeed,
    IsAIManagedGoalConfig,
    RoundToSixDecimals,
} from '@memberjunction/split-tests';
import { BaseWorkHandler, WorkQueueEngine } from '@memberjunction/work-queue-engine';
import {
    Outcome,
    type WorkContext,
    type WorkJson,
    type WorkMessage,
    type WorkOutcome,
} from '@memberjunction/work-queue-core';
import { EnsureWorkQueueConfigured } from './TaskGraphWorkQueueService.js';

/** Authorized `ServerOperationScopeManager` keys matching B/S-1 entity metadata. */
export const AI_EXPERIMENT_ENQUEUE_SCORE_OP = 'AIExperimentScoring.EnqueueScore' as const;
export const AI_EXPERIMENT_CLAIM_SCORE_OP = 'AIExperimentScoring.ClaimScore' as const;
export const AI_EXPERIMENT_RECORD_SCORE_OP = 'AIExperimentScoring.RecordScore' as const;
export const AI_EXPERIMENT_RECONCILE_SCORE_OP = 'AIExperimentScoring.ReconcileScore' as const;

/** WorkQueue handler key / topic for async canary observation scoring. */
export const AI_EXPERIMENT_SCORE_TOPIC = 'ai.experiment.score' as const;

/** Default schema version emitted on structured JSON Configuration objects. */
const SCORE_CONFIG_SCHEMA_VERSION = 1;
/** Default lease window (5 minutes) before a stuck Running score row becomes reclaimable. */
const DEFAULT_LEASE_TIMEOUT_MS = 5 * 60 * 1000;
/** Default max attempts before a reconciled score row transitions to Unavailable. */
const DEFAULT_MAX_SCORE_ATTEMPTS = 3;
/** Default confidence level (95%) when a split test omits ConfidenceThreshold. */
const DEFAULT_CONFIDENCE_THRESHOLD = 0.95;
/** Default SRM significance threshold (p < 0.01). */
const DEFAULT_SRM_ALPHA = 0.01;
/** Character cap matching `SplitTestRunScore.ErrorCode` SQL `nvarchar(100)` column width. */
const MAX_ERROR_CODE_LENGTH = 100;
/** Default latency ceiling (ms) used to normalize deterministic Latency oracle scores to [0, 1]. */
const DEFAULT_LATENCY_CEILING_MS = 30_000;
/** Default cost ceiling (USD) used to normalize deterministic Cost oracle scores to [0, 1]. */
const DEFAULT_COST_CEILING_USD = 1;
/** Percentile rank for p50 latency summary. */
const P50_QUANTILE = 0.5;
/** Percentile rank for p95 latency summary. */
const P95_QUANTILE = 0.95;

/** Default batch limit when reconciling stuck Running or Pending score rows. */
const DEFAULT_RECONCILE_BATCH_SIZE = 200;
/** Default interval (2 minutes) for the background score reconciler sweep. */
export const AI_EXPERIMENT_SCORE_RECONCILE_INTERVAL_MS = 2 * 60 * 1000;
/** Default debounce/coalescing bucket (30 seconds) for async canary snapshot refreshes. */
const DEFAULT_SNAPSHOT_REFRESH_DEBOUNCE_MS = 30_000;
/** Allowed terminal observation statuses eligible for async canary scoring. */
const SCORABLE_OBSERVATION_STATUSES = new Set<MJSplitTestRunObservationEntity['Status']>(['Completed', 'Failed']);

/** Payload dispatched onto the `ai.experiment.score` WorkQueue topic for scoring one observation/goal pair. */
export interface AIExperimentScoreMessagePayload {
    Kind?: 'Score';
    ObservationID: string;
    SplitTestGoalID: string;
    ScorerHash?: string;
    RefreshSnapshots?: boolean;
}

/** Payload dispatched onto the `ai.experiment.score` WorkQueue topic to coalesce snapshot refreshes per split test. */
export interface AIExperimentSnapshotRefreshMessagePayload {
    Kind: 'SnapshotRefresh';
    SplitTestID: string;
    Bucket?: number;
}

/** Union of all message payloads carried by the `ai.experiment.score` WorkQueue topic. */
export type AIExperimentQueueMessagePayload =
    | AIExperimentScoreMessagePayload
    | AIExperimentSnapshotRefreshMessagePayload;

/** Publish status returned by {@link AIExperimentScorePublisher} (boolean kept for legacy test seams). */
export type AIExperimentPublishStatus = 'Accepted' | 'Duplicate' | 'Rejected';

/** Optional publisher seam for tests; production defaults to `WorkQueueEngine.Instance.PublishAs`. */
export type AIExperimentScorePublisher = (args: {
    Topic: string;
    Payload: AIExperimentQueueMessagePayload;
    PartitionKey: string;
    DeduplicationKey: string;
    CorrelationID?: string;
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
}) => Promise<boolean | AIExperimentPublishStatus>;

/** Summary returned by {@link AIExperimentScoringService.PublishObservationScores}. */
export interface PublishObservationScoresResult {
    PublishedCount: number;
    SkippedGoalCount: number;
    FailedCount: number;
}

/** Result of an enqueue attempt for an `(ObservationID, SplitTestGoalID)` pair. */
export interface EnqueueScoreResult {
    Enqueued: boolean;
    ScoreID?: string;
    Reason?:
        | 'NotManagedGoal'
        | 'AlreadyExists'
        | 'ScorerChanged'
        | 'InvalidInput'
        | 'ObservationNotFound'
        | 'InvalidPair'
        | 'ObservationExcluded'
        | 'ObservationNotTerminal';
}

/** Result of a `ClaimToken`-fenced claim attempt. */
export interface ClaimScoreResult {
    Claimed: boolean;
    ScoreID: string;
    ClaimToken?: string;
    AttemptCount?: number;
    RemainingLeaseSeconds?: number;
    Reason?: 'NotFound' | 'NotManagedGoal' | 'AlreadyTerminal' | 'AlreadyClaimed' | 'LeaseActive';
}

/** Evaluation output produced by a pluggable or built-in deterministic canary scorer. */
export interface AIExperimentEvaluationOutput {
    Status: Extract<MJSplitTestRunScoreEntity['Status'], 'Scored' | 'Failed' | 'Unavailable'>;
    Passed: boolean | null;
    Score: number | null;
    RawValue: number | null;
    RubricEvaluationID?: string | null;
    JudgePromptRunID?: string | null;
    JudgeCostUSD?: number | null;
    Details?: string | null;
    ErrorCode?: string | null;
    EvaluatorMeta?: MJSplitTestRunScoreEntity_ISplitTestRunScoreConfiguration['evaluator'];
    Evidence?: MJSplitTestRunScoreEntity_ISplitTestRunScoreConfiguration['evidence'];
}

/** Result of a `ClaimToken`-fenced terminal score write. */
export interface RecordScoreResult {
    Recorded: boolean;
    ScoreID: string;
    Status?: MJSplitTestRunScoreEntity['Status'];
    Reason?: 'NotFound' | 'NotRunning' | 'ClaimTokenMismatch' | 'NotManagedGoal';
}

/** Result of reconciling a stuck/expired `Running` score row. */
export interface ReconcileScoreResult {
    Reconciled: boolean;
    ScoreID: string;
    NewStatus?: MJSplitTestRunScoreEntity['Status'];
    Reason?: 'NotFound' | 'NotRunning' | 'LeaseStillActive' | 'ClaimTokenMismatch';
}

/** Pluggable evaluator interface for async canary scoring (allows model-agnostic judge injection). */
export interface AIExperimentScoreEvaluator {
    Evaluate(args: {
        Observation: MJSplitTestRunObservationEntity;
        Goal: MJSplitTestGoalEntity;
        GoalConfig: MJSplitTestGoalEntity_ISplitTestGoalConfiguration;
        Provider: IMetadataProvider;
        ContextUser: UserInfo;
    }): Promise<AIExperimentEvaluationOutput>;
}

/** Summary returned by {@link AIExperimentScoringService.RefreshCanarySnapshots}. */
export interface RefreshCanarySnapshotsResult {
    SplitTestID: string;
    ManagedGoalsUpdated: number;
    SkippedHumanGoals: number;
    SnapshotsWritten: number;
    SRMChiSquare: number;
    SRMPValue: number | null;
    SRMAlertTriggered: boolean;
    FrozenScoreCohortHash: string;
}

/** Summary returned by {@link AIExperimentScoringService.ReconcileStaleAndPendingScores}. */
export interface ReconcileSweepResult {
    ReconciledCount: number;
    ExhaustedCount: number;
    RepublishedCount: number;
}

/** Minimal provider interface for atomic database compare-and-swap updates on `SplitTestRunScore`. */
interface SqlCapableProvider extends IMetadataProvider {
    readonly PlatformKey?: string;
    readonly MJCoreSchemaName?: string;
    QuoteIdentifier?(name: string): string;
    BuildParameterPlaceholder?(index: number): string;
    ExecuteSQL<T>(sql: string, parameters?: unknown[], options?: ExecuteSQLOptions, contextUser?: UserInfo): Promise<T[]>;
}

function isSqlCapableProvider(provider: IMetadataProvider): provider is SqlCapableProvider {
    return 'ExecuteSQL' in provider && typeof (provider as { ExecuteSQL?: unknown }).ExecuteSQL === 'function';
}

/**
 * Verifies the provider supports `ExecuteSQL` and that `MJ: Split Test Run Scores` metadata
 * permits direct SQL updates (`AllowDirectSQLUpdate = true`) when metadata is available.
 */
function canUseDirectSqlCas(provider: IMetadataProvider): provider is SqlCapableProvider {
    if (!isSqlCapableProvider(provider)) {
        return false;
    }
    if (typeof provider.EntityByName === 'function') {
        const entity = provider.EntityByName('MJ: Split Test Run Scores');
        if (entity && !entity.AllowDirectSQLUpdate) {
            return false;
        }
    }
    return true;
}

function quoteIdent(provider: SqlCapableProvider, name: string): string {
    if (typeof provider.QuoteIdentifier === 'function') {
        return provider.QuoteIdentifier(name);
    }
    return provider.PlatformKey === 'postgresql' ? `"${name}"` : `[${name}]`;
}

function paramPlaceholder(provider: SqlCapableProvider, index: number): string {
    if (typeof provider.BuildParameterPlaceholder === 'function') {
        return provider.BuildParameterPlaceholder(index);
    }
    return provider.PlatformKey === 'postgresql' ? `$${index + 1}` : `@p${index}`;
}

interface ObservationTelemetryRow {
    ID: string;
    SplitTestVariantID: string;
    SplitTestAssignmentID: string;
    IsPrimarySubjectObservation: boolean;
    Status: MJSplitTestRunObservationEntity['Status'];
    SamplingDisposition: MJSplitTestRunObservationEntity['SamplingDisposition'];
    DurationMS: number | null;
    CostUSD: number | null;
    ExposedAt: Date | string | null;
}

interface ExistingScoreRow {
    ID: string;
    ScorerHash: string | null;
    Status: MJSplitTestRunScoreEntity['Status'];
    AttemptCount: number;
    ClaimToken: string | null;
}

interface ScoreSummaryRow {
    ID: string;
    ObservationID: string;
    SplitTestGoalID: string;
    ScorerHash?: string | null;
    Status: MJSplitTestRunScoreEntity['Status'];
    Passed: boolean | null;
    Score: number | null;
    RawValue: number | null;
    ScoredAt?: Date | string | null;
}

interface GoalRow {
    ID: string;
    Name: string;
    Direction: MJSplitTestGoalEntity['Direction'];
    GoalRole: MJSplitTestGoalEntity['GoalRole'];
    Configuration: string | null;
}

function asRunViewProvider(provider: IMetadataProvider): IRunViewProvider {
    if ('RunView' in provider && typeof (provider as { RunView?: () => void }).RunView === 'function') {
        return provider as IMetadataProvider & IRunViewProvider;
    }
    throw new Error('A RunView-capable metadata provider is required for AI experiment scoring.');
}

function parseGoalConfig(raw: string | null | undefined): MJSplitTestGoalEntity_ISplitTestGoalConfiguration | null {
    if (!raw || raw.trim().length === 0) {
        return null;
    }
    const parsed = SafeJSONParse<MJSplitTestGoalEntity_ISplitTestGoalConfiguration>(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
    }
    return parsed;
}

function clampUnitScore(value: number | null): number | null {
    if (value === null || !Number.isFinite(value)) {
        return null;
    }
    return RoundToSixDecimals(Math.max(0, Math.min(1, value)));
}

function computeQuantile(values: readonly number[], quantile: number): number | undefined {
    if (values.length === 0) {
        return undefined;
    }
    const sorted = [...values].sort((a, b) => a - b);
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(quantile * sorted.length) - 1));
    return sorted[index];
}

function toTimestampMs(value: Date | string | null | undefined): number {
    if (!value) {
        return 0;
    }
    const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
    return Number.isFinite(ms) ? ms : 0;
}

function isNewerScoredRow(candidate: ScoreSummaryRow, current: ScoreSummaryRow): boolean {
    const candMs = toTimestampMs(candidate.ScoredAt);
    const currMs = toTimestampMs(current.ScoredAt);
    if (candMs !== currMs) {
        return candMs > currMs;
    }
    return candidate.ID.toLowerCase() > current.ID.toLowerCase();
}

function selectCurrentScoredByObservation(
    goalScores: readonly ScoreSummaryRow[],
    expectedScorerHash: string,
): Map<string, ScoreSummaryRow> {
    const scoredByObs = new Map<string, ScoreSummaryRow>();
    for (const sc of goalScores) {
        if (sc.Status !== 'Scored') {
            continue;
        }
        // When ScorerHash is present, exclude stale rows produced by an earlier goal configuration.
        if (sc.ScorerHash && sc.ScorerHash !== expectedScorerHash) {
            continue;
        }
        const key = sc.ObservationID.toLowerCase();
        const prev = scoredByObs.get(key);
        if (!prev || isNewerScoredRow(sc, prev)) {
            scoredByObs.set(key, sc);
        }
    }
    return scoredByObs;
}

/** Deterministic SHA-256 scorer identity derived from goal ID and scorer configuration. */
export function ComputeScorerHash(goalId: string, rawGoalConfig: string | null | undefined): string {
    return createHash('sha256')
        .update(`${goalId.toLowerCase()}\0${rawGoalConfig ?? ''}`, 'utf8')
        .digest('hex');
}

/** Deterministic SHA-256 cohort hash over the sorted scored row IDs contributing to a snapshot. */
export function ComputeFrozenScoreCohortHash(scoreIds: readonly string[]): string {
    const normalized = [...scoreIds].map((id) => id.toLowerCase()).sort();
    return createHash('sha256').update(normalized.join(','), 'utf8').digest('hex');
}

/**
 * Built-in deterministic evaluator for `Cost` and `Latency` oracle goals plus safe
 * `Unavailable` handling when a custom judge/rubric evaluator has not been wired.
 *
 * NOTE: `Rubric`, `DecisionJudge`, and `LLMJudge` evaluators ship in the Judge Calibration
 * slice (B/S-4) and attach via {@link AIExperimentScoringService.SetEvaluator}.
 * For `Cost` and `Latency`, an explicit finite `oracleScoring.passThreshold` is required
 * (no fallback default is guessed so a Latency goal never silently compares against 0.5 ms).
 */
export function EvaluateDeterministicGoal(
    observation: MJSplitTestRunObservationEntity,
    goalConfig: MJSplitTestGoalEntity_ISplitTestGoalConfiguration,
): AIExperimentEvaluationOutput {
    const oracle = goalConfig.oracleScoring;
    const oracleType = oracle?.oracleType ?? 'Rubric';
    const passThreshold = oracle?.passThreshold;

    if (oracleType === 'Cost') {
        const rawCost = observation.CostUSD;
        if (rawCost === null || !Number.isFinite(rawCost)) {
            return {
                Status: 'Unavailable',
                Passed: null,
                Score: null,
                RawValue: null,
                ErrorCode: 'MISSING_COST_USD',
                Details: 'Observation has no CostUSD telemetry.',
                EvaluatorMeta: { oracleType, rubricVersionId: oracle?.rubricVersionId },
            };
        }
        if (passThreshold === undefined || passThreshold === null || !Number.isFinite(passThreshold)) {
            return {
                Status: 'Unavailable',
                Passed: null,
                Score: null,
                RawValue: rawCost,
                ErrorCode: 'MISSING_PASS_THRESHOLD',
                Details: 'Cost oracle goal requires an explicit numeric oracleScoring.passThreshold (USD).',
                EvaluatorMeta: { oracleType, rubricVersionId: oracle?.rubricVersionId },
            };
        }
        const normalized = clampUnitScore(1 - rawCost / DEFAULT_COST_CEILING_USD) ?? 0;
        const passed = oracle?.direction === 'HigherIsBetter' ? rawCost >= passThreshold : rawCost <= passThreshold;
        return {
            Status: 'Scored',
            Passed: passed,
            Score: normalized,
            RawValue: rawCost,
            Details: `Cost=${rawCost} USD (threshold=${passThreshold}).`,
            EvaluatorMeta: { oracleType, rubricVersionId: oracle?.rubricVersionId },
        };
    }

    if (oracleType === 'Latency') {
        const rawDuration = observation.DurationMS;
        if (rawDuration === null || !Number.isFinite(rawDuration)) {
            return {
                Status: 'Unavailable',
                Passed: null,
                Score: null,
                RawValue: null,
                ErrorCode: 'MISSING_DURATION_MS',
                Details: 'Observation has no DurationMS telemetry.',
                EvaluatorMeta: { oracleType, rubricVersionId: oracle?.rubricVersionId },
            };
        }
        if (passThreshold === undefined || passThreshold === null || !Number.isFinite(passThreshold)) {
            return {
                Status: 'Unavailable',
                Passed: null,
                Score: null,
                RawValue: rawDuration,
                ErrorCode: 'MISSING_PASS_THRESHOLD',
                Details: 'Latency oracle goal requires an explicit numeric oracleScoring.passThreshold (ms).',
                EvaluatorMeta: { oracleType, rubricVersionId: oracle?.rubricVersionId },
            };
        }
        const normalized = clampUnitScore(1 - rawDuration / DEFAULT_LATENCY_CEILING_MS) ?? 0;
        const passed = oracle?.direction === 'HigherIsBetter' ? rawDuration >= passThreshold : rawDuration <= passThreshold;
        return {
            Status: 'Scored',
            Passed: passed,
            Score: normalized,
            RawValue: rawDuration,
            Details: `Duration=${rawDuration} ms (threshold=${passThreshold}).`,
            EvaluatorMeta: { oracleType, rubricVersionId: oracle?.rubricVersionId },
        };
    }

    const succeeded = observation.Status === 'Completed';
    return {
        Status: 'Unavailable',
        Passed: null,
        Score: null,
        RawValue: succeeded ? 1 : 0,
        ErrorCode: 'EVALUATOR_NOT_CONFIGURED',
        Details: `No evaluator registered for oracleType '${oracleType}'.`,
        EvaluatorMeta: { oracleType, rubricVersionId: oracle?.rubricVersionId },
    };
}

/**
 * Process-wide singleton implementing `ClaimToken`-fenced async scoring and
 * `EvaluatedDenominator` snapshot rollup for live AI canary experiments.
 */
export class AIExperimentScoringService extends BaseSingleton<AIExperimentScoringService> {
    private evaluator: AIExperimentScoreEvaluator | null = null;
    private publisher: AIExperimentScorePublisher | null = null;
    private readonly scoreLocks = new Map<string, Promise<void>>();

    protected constructor() {
        super();
    }

    public static get Instance(): AIExperimentScoringService {
        return super.getInstance<AIExperimentScoringService>();
    }

    /**
     * Installs an optional model-agnostic evaluator for Rubric/DecisionJudge/LLMJudge goals.
     * The built-in judge/rubric evaluator ships in the Judge Calibration slice (B/S-4).
     */
    public SetEvaluator(evaluator: AIExperimentScoreEvaluator | null): void {
        this.evaluator = evaluator;
    }

    /** Installs an optional WorkQueue publisher seam (used by tests; production uses WorkQueueEngine). */
    public SetPublisher(publisher: AIExperimentScorePublisher | null): void {
        this.publisher = publisher;
    }

    /**
     * Publishes one `ai.experiment.score` WorkQueue message per AI-managed goal for a completed
     * (or failed) non-excluded canary observation. Messages are partitioned exclusively by
     * `(ObservationID, SplitTestGoalID)` and deduplicated per `(ObservationID, SplitTestGoalID, ScorerHash)`.
     */
    public async PublishObservationScores(
        provider: IMetadataProvider,
        callerUser: UserInfo,
        observationId: string,
        splitTestId: string,
        options?: { RefreshSnapshots?: boolean },
    ): Promise<PublishObservationScoresResult> {
        if (!IsValidUUID(observationId) || !IsValidUUID(splitTestId)) {
            return { PublishedCount: 0, SkippedGoalCount: 0, FailedCount: 0 };
        }
        const writeUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, callerUser);
        const rv = new RunView(asRunViewProvider(provider));
        const goalsRes = await rv.RunView<GoalRow>(
            {
                EntityName: 'MJ: Split Test Goals',
                ExtraFilter: `SplitTestID='${EscapeSQLString(splitTestId)}'`,
                Fields: ['ID', 'Name', 'Direction', 'GoalRole', 'Configuration'],
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            writeUser,
        );
        if (!goalsRes.Success) {
            throw new Error(`Failed to load goals for scoring dispatch on split test '${splitTestId}': ${goalsRes.ErrorMessage ?? 'unknown error'}`);
        }
        const goals = goalsRes.Results ?? [];
        const refreshSnapshots = options?.RefreshSnapshots ?? true;
        let publishedCount = 0;
        let skippedGoalCount = 0;
        let failedCount = 0;

        for (const goal of goals) {
            if (!IsAIManagedGoalConfig(parseGoalConfig(goal.Configuration))) {
                skippedGoalCount += 1;
                continue;
            }
            const scorerHash = ComputeScorerHash(goal.ID, goal.Configuration);
            // Persist the Pending row before publishing so a publish failure, missing queue
            // config, or crash after CompleteObservation is always recovered by the reconciler.
            let enqueueRes: EnqueueScoreResult;
            try {
                enqueueRes = await this.EnqueueScore(provider, writeUser, observationId, goal.ID, scorerHash);
            } catch (err) {
                LogError(
                    `AIExperimentScoringService: failed to pre-enqueue score row for observation '${observationId}', goal '${goal.ID}': ${err instanceof Error ? err.message : String(err)}`,
                    undefined,
                    err,
                );
                failedCount += 1;
                continue;
            }
            if (!enqueueRes.ScoreID) {
                skippedGoalCount += 1;
                continue;
            }
            const status = await this.publishScoreMessage(
                {
                    Kind: 'Score',
                    ObservationID: observationId,
                    SplitTestGoalID: goal.ID,
                    ScorerHash: scorerHash,
                    RefreshSnapshots: refreshSnapshots,
                },
                splitTestId,
                provider,
                writeUser,
            );
            if (status === 'Accepted') {
                publishedCount += 1;
            } else if (status === 'Rejected') {
                failedCount += 1;
            }
        }
        return { PublishedCount: publishedCount, SkippedGoalCount: skippedGoalCount, FailedCount: failedCount };
    }

    /**
     * Publishes a coalesced snapshot-refresh work item onto `ai.experiment.score` using a
     * time-bucketed deduplication key so burst completions collapse into one refresh per window
     * and failed refreshes retry independently of scoring.
     */
    public async PublishSnapshotRefresh(
        provider: IMetadataProvider,
        callerUser: UserInfo,
        splitTestId: string,
        options?: { Now?: Date; DebounceMs?: number },
    ): Promise<AIExperimentPublishStatus> {
        if (!IsValidUUID(splitTestId)) {
            return 'Rejected';
        }
        const now = options?.Now ?? new Date();
        const debounceMs = Math.max(1000, options?.DebounceMs ?? DEFAULT_SNAPSHOT_REFRESH_DEBOUNCE_MS);
        const bucket = Math.floor(now.getTime() / debounceMs);
        const writeUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, callerUser);
        const partitionKey = `snapshot:${splitTestId.toLowerCase()}`;
        const deduplicationKey = `ai-exp-snapshot:${splitTestId.toLowerCase()}:b${bucket}`;
        return await this.publishQueuePayload(
            { Kind: 'SnapshotRefresh', SplitTestID: splitTestId, Bucket: bucket },
            partitionKey,
            deduplicationKey,
            splitTestId,
            provider,
            writeUser,
        );
    }

    /**
     * Enqueues a `Pending` `MJ: Split Test Run Scores` row for an observation + goal pair.
     * Strictly refuses human-managed goals (managed-goal zero-overwrite protection), cross-test
     * pairs, excluded observations, and non-terminal observations.
     */
    public async EnqueueScore(
        provider: IMetadataProvider,
        callerUser: UserInfo,
        observationId: string,
        goalId: string,
        scorerHashOverride?: string,
    ): Promise<EnqueueScoreResult> {
        if (!IsValidUUID(observationId) || !IsValidUUID(goalId)) {
            return { Enqueued: false, Reason: 'InvalidInput' };
        }
        const writeUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, callerUser);
        const goal = await this.loadGoal(provider, writeUser, goalId);
        if (!goal || !IsAIManagedGoalConfig(parseGoalConfig(goal.Configuration))) {
            return { Enqueued: false, Reason: 'NotManagedGoal' };
        }

        const obs = await this.loadObservation(provider, writeUser, observationId);
        if (!obs) {
            return { Enqueued: false, Reason: 'ObservationNotFound' };
        }
        if (!UUIDsEqual(goal.SplitTestID, obs.SplitTestID)) {
            return { Enqueued: false, Reason: 'InvalidPair' };
        }
        if (obs.SamplingDisposition === 'Excluded') {
            return { Enqueued: false, Reason: 'ObservationExcluded' };
        }
        if (!SCORABLE_OBSERVATION_STATUSES.has(obs.Status)) {
            return { Enqueued: false, Reason: 'ObservationNotTerminal' };
        }

        const scorerHash = scorerHashOverride?.trim() || ComputeScorerHash(goal.ID, goal.Configuration);
        const existing = await this.findExistingScore(provider, writeUser, observationId, goalId);
        if (existing) {
            if (existing.ScorerHash === scorerHash) {
                return { Enqueued: false, ScoreID: existing.ID, Reason: 'AlreadyExists' };
            }
            return await this.resetScoreForScorerHashChange(provider, writeUser, existing, scorerHash);
        }

        return await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: AI_EXPERIMENT_ENQUEUE_SCORE_OP,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Split Test Run Scores'],
                userId: writeUser.ID,
                targetRecordId: observationId,
            },
            async () => {
                const score = await provider.GetEntityObject<MJSplitTestRunScoreEntity>(
                    'MJ: Split Test Run Scores',
                    writeUser,
                );
                score.NewRecord();
                score.ObservationID = observationId;
                score.SplitTestGoalID = goalId;
                score.ScorerHash = scorerHash;
                score.Status = 'Pending';
                score.AttemptCount = 0;
                score.ConfigurationObject = {
                    schemaVersion: SCORE_CONFIG_SCHEMA_VERSION,
                    timing: { queuedAt: new Date().toISOString(), attemptCount: 0 },
                };
                if (!(await score.Save())) {
                    // Concurrent enqueue may have won unique constraint on (ObservationID, SplitTestGoalID).
                    const winner = await this.findExistingScore(provider, writeUser, observationId, goalId);
                    if (winner) {
                        if (winner.ScorerHash === scorerHash) {
                            return { Enqueued: false, ScoreID: winner.ID, Reason: 'AlreadyExists' };
                        }
                        return await this.resetScoreForScorerHashChange(provider, writeUser, winner, scorerHash);
                    }
                    throw new Error(`Failed to enqueue score row: ${score.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
                return { Enqueued: true, ScoreID: score.ID };
            },
        );
    }

    /**
     * Atomically claims a `Pending` (or lease-expired `Running`) score row using a fresh UUID
     * `ClaimToken`. Uses a database compare-and-swap UPDATE when the provider supports
     * `ExecuteSQL`, and serializes per `scoreId` with a local mutex fallback on non-SQL providers.
     */
    public async ClaimScore(
        provider: IMetadataProvider,
        callerUser: UserInfo,
        scoreId: string,
        options?: { LeaseTimeoutMs?: number; Now?: Date },
    ): Promise<ClaimScoreResult> {
        if (!IsValidUUID(scoreId)) {
            return { Claimed: false, ScoreID: scoreId, Reason: 'NotFound' };
        }
        const now = options?.Now ?? new Date();
        const leaseTimeoutMs = options?.LeaseTimeoutMs ?? DEFAULT_LEASE_TIMEOUT_MS;
        const writeUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, callerUser);

        return await this.withScoreLock(scoreId, async () =>
            await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: AI_EXPERIMENT_CLAIM_SCORE_OP,
                    source: 'ServerEngine',
                    allowedEntities: ['MJ: Split Test Run Scores'],
                    userId: writeUser.ID,
                    targetRecordId: scoreId,
                },
                async () => {
                    const score = await this.loadFreshScore(provider, writeUser, scoreId);
                    if (!score) {
                        return { Claimed: false, ScoreID: scoreId, Reason: 'NotFound' };
                    }
                    const goal = await this.loadGoal(provider, writeUser, score.SplitTestGoalID);
                    if (!goal || !IsAIManagedGoalConfig(parseGoalConfig(goal.Configuration))) {
                        return { Claimed: false, ScoreID: scoreId, Reason: 'NotManagedGoal' };
                    }
                    if (score.Status === 'Scored' || score.Status === 'Excluded') {
                        return { Claimed: false, ScoreID: scoreId, Reason: 'AlreadyTerminal' };
                    }
                    if (score.Status === 'Running') {
                        const claimedAtMs = score.ClaimedAt ? new Date(score.ClaimedAt).getTime() : 0;
                        const elapsedMs = now.getTime() - claimedAtMs;
                        if (elapsedMs < leaseTimeoutMs) {
                            const remainingSec = Math.max(1, Math.ceil((leaseTimeoutMs - elapsedMs) / 1000));
                            return {
                                Claimed: false,
                                ScoreID: scoreId,
                                Reason: 'LeaseActive',
                                RemainingLeaseSeconds: remainingSec,
                            };
                        }
                    }

                    const claimToken = randomUUID();
                    const nextAttempt = (score.AttemptCount ?? 0) + 1;
                    const existingCfg = score.ConfigurationObject ?? { schemaVersion: SCORE_CONFIG_SCHEMA_VERSION };
                    const nextConfig = {
                        ...existingCfg,
                        timing: {
                            ...(existingCfg.timing ?? {}),
                            startedAt: now.toISOString(),
                            attemptCount: nextAttempt,
                        },
                    };

                    if (canUseDirectSqlCas(provider)) {
                        const expiredBefore = new Date(now.getTime() - leaseTimeoutMs);
                        const cas = await this.executeAtomicClaimSQL(
                            provider,
                            writeUser,
                            scoreId,
                            claimToken,
                            now,
                            expiredBefore,
                            JSON.stringify(nextConfig),
                        );
                        if (!cas) {
                            return { Claimed: false, ScoreID: scoreId, Reason: 'AlreadyClaimed' };
                        }
                        return {
                            Claimed: true,
                            ScoreID: cas.ID,
                            ClaimToken: claimToken,
                            AttemptCount: cas.AttemptCount,
                        };
                    }

                    score.Status = 'Running';
                    score.ClaimToken = claimToken;
                    score.ClaimedAt = now;
                    score.AttemptCount = nextAttempt;
                    score.ConfigurationObject = nextConfig;

                    if (!(await score.Save())) {
                        return { Claimed: false, ScoreID: scoreId, Reason: 'AlreadyClaimed' };
                    }

                    // Re-read authoritatively so duplicate workers racing on the same row are fenced.
                    const verified = await this.loadFreshScore(provider, writeUser, scoreId);
                    if (!verified || verified.Status !== 'Running' || !UUIDsEqual(verified.ClaimToken, claimToken)) {
                        return { Claimed: false, ScoreID: scoreId, Reason: 'AlreadyClaimed' };
                    }

                    return {
                        Claimed: true,
                        ScoreID: verified.ID,
                        ClaimToken: claimToken,
                        AttemptCount: nextAttempt,
                    };
                },
            ),
        );
    }

    /**
     * Releases an in-flight claim back to `Pending` when evaluation or persistence throws after
     * acquiring a lease, so WorkQueue retries immediately instead of waiting out the full lease.
     */
    public async ReleaseClaim(
        provider: IMetadataProvider,
        callerUser: UserInfo,
        scoreId: string,
        claimToken: string,
        reason?: string,
    ): Promise<boolean> {
        if (!IsValidUUID(scoreId) || !IsValidUUID(claimToken)) {
            return false;
        }
        const writeUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, callerUser);
        return await this.withScoreLock(scoreId, async () =>
            await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: AI_EXPERIMENT_RECONCILE_SCORE_OP,
                    source: 'ServerEngine',
                    allowedEntities: ['MJ: Split Test Run Scores'],
                    userId: writeUser.ID,
                    targetRecordId: scoreId,
                },
                async () => {
                    if (canUseDirectSqlCas(provider)) {
                        const released = await this.executeAtomicReleaseSQL(
                            provider,
                            writeUser,
                            scoreId,
                            claimToken,
                            (reason ?? 'RETRY_RELEASED').slice(0, MAX_ERROR_CODE_LENGTH),
                        );
                        return released;
                    }
                    const score = await this.loadFreshScore(provider, writeUser, scoreId);
                    if (!score || score.Status !== 'Running' || !UUIDsEqual(score.ClaimToken, claimToken)) {
                        return false;
                    }
                    score.Status = 'Pending';
                    score.ClaimToken = null;
                    score.ClaimedAt = null;
                    score.ErrorCode = 'RETRY_RELEASED';
                    if (reason) {
                        score.Details = reason;
                    }
                    return await score.Save();
                },
            ),
        );
    }

    /**
     * Records a terminal evaluation outcome only when the persisted row is still `Running`
     * AND matches the caller's `ClaimToken` (prevents duplicate/stale workers from overwriting).
     * Uses atomic SQL CAS when supported, with a per-`scoreId` mutex fallback on non-SQL providers.
     */
    public async RecordScore(
        provider: IMetadataProvider,
        callerUser: UserInfo,
        scoreId: string,
        claimToken: string,
        evaluation: AIExperimentEvaluationOutput,
        now: Date = new Date(),
    ): Promise<RecordScoreResult> {
        if (!IsValidUUID(scoreId) || !IsValidUUID(claimToken)) {
            return { Recorded: false, ScoreID: scoreId, Reason: 'ClaimTokenMismatch' };
        }
        const writeUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, callerUser);

        return await this.withScoreLock(scoreId, async () =>
            await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: AI_EXPERIMENT_RECORD_SCORE_OP,
                    source: 'ServerEngine',
                    allowedEntities: ['MJ: Split Test Run Scores'],
                    userId: writeUser.ID,
                    targetRecordId: scoreId,
                },
                async () => {
                    const score = await this.loadFreshScore(provider, writeUser, scoreId);
                    if (!score) {
                        return { Recorded: false, ScoreID: scoreId, Reason: 'NotFound' };
                    }
                    const goal = await this.loadGoal(provider, writeUser, score.SplitTestGoalID);
                    if (!goal || !IsAIManagedGoalConfig(parseGoalConfig(goal.Configuration))) {
                        return { Recorded: false, ScoreID: scoreId, Reason: 'NotManagedGoal' };
                    }
                    if (score.Status !== 'Running') {
                        return { Recorded: false, ScoreID: scoreId, Reason: 'NotRunning' };
                    }
                    if (!UUIDsEqual(score.ClaimToken, claimToken)) {
                        return { Recorded: false, ScoreID: scoreId, Reason: 'ClaimTokenMismatch' };
                    }

                    const clampedScore = clampUnitScore(evaluation.Score);
                    const safeRaw = evaluation.RawValue !== null && Number.isFinite(evaluation.RawValue) ? evaluation.RawValue : null;
                    const rubricEvalId = evaluation.RubricEvaluationID && IsValidUUID(evaluation.RubricEvaluationID)
                        ? evaluation.RubricEvaluationID
                        : null;
                    const judgePromptRunId = evaluation.JudgePromptRunID && IsValidUUID(evaluation.JudgePromptRunID)
                        ? evaluation.JudgePromptRunID
                        : null;
                    const judgeCost =
                        evaluation.JudgeCostUSD !== null && evaluation.JudgeCostUSD !== undefined && Number.isFinite(evaluation.JudgeCostUSD)
                            ? Math.max(0, evaluation.JudgeCostUSD)
                            : null;
                    const errorCode = evaluation.ErrorCode ? evaluation.ErrorCode.slice(0, MAX_ERROR_CODE_LENGTH) : null;
                    const existingCfg = score.ConfigurationObject ?? { schemaVersion: SCORE_CONFIG_SCHEMA_VERSION };
                    const nextConfig = {
                        ...existingCfg,
                        evaluator: evaluation.EvaluatorMeta ?? existingCfg.evaluator,
                        evidence: evaluation.Evidence ?? existingCfg.evidence,
                        timing: {
                            ...(existingCfg.timing ?? {}),
                            finishedAt: now.toISOString(),
                            attemptCount: score.AttemptCount,
                        },
                    };

                    if (canUseDirectSqlCas(provider)) {
                        const updated = await this.executeAtomicRecordSQL(provider, writeUser, {
                            ScoreID: scoreId,
                            ClaimToken: claimToken,
                            Status: evaluation.Status,
                            Passed: evaluation.Passed,
                            Score: clampedScore,
                            RawValue: safeRaw,
                            RubricEvaluationID: rubricEvalId,
                            JudgePromptRunID: judgePromptRunId,
                            JudgeCostUSD: judgeCost,
                            Details: evaluation.Details ?? null,
                            ErrorCode: errorCode,
                            ScoredAt: now,
                            ConfigurationJSON: JSON.stringify(nextConfig),
                        });
                        if (!updated) {
                            return { Recorded: false, ScoreID: scoreId, Reason: 'ClaimTokenMismatch' };
                        }
                        return { Recorded: true, ScoreID: score.ID, Status: evaluation.Status };
                    }

                    score.Status = evaluation.Status;
                    score.Passed = evaluation.Passed;
                    score.Score = clampedScore;
                    score.RawValue = safeRaw;
                    score.RubricEvaluationID = rubricEvalId;
                    score.JudgePromptRunID = judgePromptRunId;
                    score.JudgeCostUSD = judgeCost;
                    score.Details = evaluation.Details ?? null;
                    score.ErrorCode = errorCode;
                    score.ScoredAt = now;
                    score.ClaimToken = null;
                    score.ConfigurationObject = nextConfig;

                    if (!(await score.Save())) {
                        throw new Error(`Failed to record score '${scoreId}': ${score.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                    }
                    return { Recorded: true, ScoreID: score.ID, Status: score.Status };
                },
            ),
        );
    }

    /**
     * Reconciles a stuck `Running` score row whose lease has expired, clearing the stale
     * `ClaimToken` and returning it to `Pending` (or `Unavailable` once attempts are exhausted).
     */
    public async ReconcileScore(
        provider: IMetadataProvider,
        callerUser: UserInfo,
        scoreId: string,
        options?: { LeaseTimeoutMs?: number; MaxAttempts?: number; ReconciledBy?: string; Now?: Date },
    ): Promise<ReconcileScoreResult> {
        const now = options?.Now ?? new Date();
        const leaseTimeoutMs = options?.LeaseTimeoutMs ?? DEFAULT_LEASE_TIMEOUT_MS;
        const maxAttempts = options?.MaxAttempts ?? DEFAULT_MAX_SCORE_ATTEMPTS;
        const writeUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, callerUser);

        return await this.withScoreLock(scoreId, async () =>
            await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: AI_EXPERIMENT_RECONCILE_SCORE_OP,
                    source: 'ServerEngine',
                    allowedEntities: ['MJ: Split Test Run Scores'],
                    userId: writeUser.ID,
                    targetRecordId: scoreId,
                },
                async () => {
                    const score = await this.loadFreshScore(provider, writeUser, scoreId);
                    if (!score) {
                        return { Reconciled: false, ScoreID: scoreId, Reason: 'NotFound' };
                    }
                    if (score.Status !== 'Running') {
                        return { Reconciled: false, ScoreID: scoreId, Reason: 'NotRunning' };
                    }
                    const claimedAtMs = score.ClaimedAt ? new Date(score.ClaimedAt).getTime() : 0;
                    if (now.getTime() - claimedAtMs < leaseTimeoutMs) {
                        return { Reconciled: false, ScoreID: scoreId, Reason: 'LeaseStillActive' };
                    }

                    const exhausted = (score.AttemptCount ?? 0) >= maxAttempts;
                    const newStatus: MJSplitTestRunScoreEntity['Status'] = exhausted ? 'Unavailable' : 'Pending';
                    const errorCode = exhausted ? 'LEASE_EXPIRED_EXHAUSTED' : 'LEASE_RECONCILED';
                    const existingCfg = score.ConfigurationObject ?? { schemaVersion: SCORE_CONFIG_SCHEMA_VERSION };
                    const nextConfig = {
                        ...existingCfg,
                        reconciliation: {
                            ambiguousDispatch: true,
                            reconciledBy: options?.ReconciledBy ?? 'AIExperimentScoringService',
                            reconciledAt: now.toISOString(),
                        },
                    };
                    const expectedClaimToken = score.ClaimToken;
                    const expiredBefore = new Date(now.getTime() - leaseTimeoutMs);

                    if (canUseDirectSqlCas(provider)) {
                        const reconciled = await this.executeAtomicReconcileSQL(provider, writeUser, {
                            ScoreID: scoreId,
                            ExpectedClaimToken: expectedClaimToken,
                            ExpiredBefore: expiredBefore,
                            NewStatus: newStatus,
                            ErrorCode: errorCode,
                            ConfigurationJSON: JSON.stringify(nextConfig),
                        });
                        if (!reconciled) {
                            return { Reconciled: false, ScoreID: scoreId, Reason: 'ClaimTokenMismatch' };
                        }
                        return { Reconciled: true, ScoreID: score.ID, NewStatus: newStatus };
                    }

                    score.Status = newStatus;
                    score.ClaimToken = null;
                    score.ClaimedAt = null;
                    score.ErrorCode = errorCode;
                    score.ConfigurationObject = nextConfig;

                    if (!(await score.Save())) {
                        throw new Error(`Failed to reconcile score '${scoreId}': ${score.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                    }
                    return { Reconciled: true, ScoreID: score.ID, NewStatus: newStatus };
                },
            ),
        );
    }

    /**
     * Scheduled sweep reconciling lease-expired `Running` rows and republishing `Pending` rows
     * onto the `ai.experiment.score` WorkQueue topic so crashed or failed deliveries recover.
     */
    public async ReconcileStaleAndPendingScores(
        provider: IMetadataProvider,
        callerUser: UserInfo,
        options?: { LeaseTimeoutMs?: number; MaxAttempts?: number; BatchSize?: number; Now?: Date },
    ): Promise<ReconcileSweepResult> {
        const now = options?.Now ?? new Date();
        const leaseTimeoutMs = options?.LeaseTimeoutMs ?? DEFAULT_LEASE_TIMEOUT_MS;
        const maxAttempts = options?.MaxAttempts ?? DEFAULT_MAX_SCORE_ATTEMPTS;
        const batchSize = options?.BatchSize ?? DEFAULT_RECONCILE_BATCH_SIZE;
        const writeUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, callerUser);
        const rv = new RunView(asRunViewProvider(provider));

        const staleCutoffIso = new Date(now.getTime() - leaseTimeoutMs).toISOString();
        const [staleRes, pendingRes] = await rv.RunViews<Record<string, unknown>>(
            [
                {
                    EntityName: 'MJ: Split Test Run Scores',
                    ExtraFilter: `Status='Running' AND ClaimedAt <= '${EscapeSQLString(staleCutoffIso)}'`,
                    Fields: ['ID'],
                    MaxRows: batchSize,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                {
                    EntityName: 'MJ: Split Test Run Scores',
                    ExtraFilter: `Status='Pending'`,
                    Fields: ['ID', 'ObservationID', 'SplitTestGoalID', 'ScorerHash', 'AttemptCount'],
                    MaxRows: batchSize,
                    ResultType: 'simple',
                    BypassCache: true,
                },
            ],
            writeUser,
        );

        let reconciledCount = 0;
        let exhaustedCount = 0;
        if (staleRes.Success && staleRes.Results) {
            for (const row of staleRes.Results as Array<{ ID: string }>) {
                const res = await this.ReconcileScore(provider, writeUser, row.ID, {
                    LeaseTimeoutMs: leaseTimeoutMs,
                    MaxAttempts: maxAttempts,
                    ReconciledBy: 'AIExperimentScoreReconciler',
                    Now: now,
                });
                if (res.Reconciled) {
                    if (res.NewStatus === 'Pending') {
                        reconciledCount += 1;
                    } else {
                        exhaustedCount += 1;
                    }
                }
            }
        }

        let republishedCount = 0;
        const sweepBucket = Math.floor(now.getTime() / AI_EXPERIMENT_SCORE_RECONCILE_INTERVAL_MS);
        if (pendingRes.Success && pendingRes.Results) {
            for (const row of pendingRes.Results as Array<{
                ID: string;
                ObservationID: string;
                SplitTestGoalID: string;
                ScorerHash?: string;
                AttemptCount?: number;
            }>) {
                const hashPart = (row.ScorerHash ?? 'default').slice(0, 12);
                const attemptPart = row.AttemptCount ?? 0;
                const dedupKey = `ai-exp-score-reconcile:${row.ObservationID.toLowerCase()}:${row.SplitTestGoalID.toLowerCase()}:a${attemptPart}:h${hashPart}:b${sweepBucket}`;
                const status = await this.publishScoreMessage(
                    {
                        Kind: 'Score',
                        ObservationID: row.ObservationID,
                        SplitTestGoalID: row.SplitTestGoalID,
                        ScorerHash: row.ScorerHash,
                        RefreshSnapshots: true,
                    },
                    undefined,
                    provider,
                    writeUser,
                    dedupKey,
                );
                if (status === 'Accepted') {
                    republishedCount += 1;
                }
            }
        }

        return { ReconciledCount: reconciledCount, ExhaustedCount: exhaustedCount, RepublishedCount: republishedCount };
    }

    /**
     * End-to-end WorkQueue execution for a single `(ObservationID, SplitTestGoalID)` score item:
     * enqueue (idempotent) → `ClaimToken`-fenced claim → evaluate → `ClaimToken`-fenced write.
     * On any error thrown after acquiring the claim, releases the claim back to `Pending` before
     * rethrowing so the WorkQueue retry proceeds immediately instead of hitting `LeaseActive`.
     */
    public async ProcessScoreWorkItem(
        provider: IMetadataProvider,
        callerUser: UserInfo,
        payload: AIExperimentScoreMessagePayload,
    ): Promise<{
        Handled: boolean;
        ScoreID?: string;
        Status?: MJSplitTestRunScoreEntity['Status'];
        SkippedReason?: string;
        RemainingLeaseSeconds?: number;
    }> {
        const enqueue = await this.EnqueueScore(provider, callerUser, payload.ObservationID, payload.SplitTestGoalID, payload.ScorerHash);
        const scoreId = enqueue.ScoreID;
        if (!scoreId) {
            return { Handled: false, SkippedReason: enqueue.Reason ?? 'EnqueueSkipped' };
        }

        const claim = await this.ClaimScore(provider, callerUser, scoreId);
        if (!claim.Claimed || !claim.ClaimToken) {
            return {
                Handled: false,
                ScoreID: scoreId,
                SkippedReason: claim.Reason ?? 'ClaimSkipped',
                RemainingLeaseSeconds: claim.RemainingLeaseSeconds,
            };
        }

        const writeUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, callerUser);
        try {
            const obs = await this.loadObservation(provider, writeUser, payload.ObservationID);
            const goal = await this.loadGoal(provider, writeUser, payload.SplitTestGoalID);
            const goalConfig = parseGoalConfig(goal?.Configuration);
            if (!obs || !goal || !goalConfig || !IsAIManagedGoalConfig(goalConfig)) {
                await this.ReleaseClaim(provider, writeUser, scoreId, claim.ClaimToken, 'NotManagedGoal');
                return { Handled: false, ScoreID: scoreId, SkippedReason: 'NotManagedGoal' };
            }

            const evaluation = this.evaluator
                ? await this.evaluator.Evaluate({ Observation: obs, Goal: goal, GoalConfig: goalConfig, Provider: provider, ContextUser: writeUser })
                : EvaluateDeterministicGoal(obs, goalConfig);

            const recorded = await this.RecordScore(provider, writeUser, scoreId, claim.ClaimToken, evaluation);
            if (!recorded.Recorded) {
                return { Handled: false, ScoreID: scoreId, SkippedReason: recorded.Reason ?? 'RecordSkipped' };
            }

            if (payload.RefreshSnapshots) {
                const refreshStatus = await this.PublishSnapshotRefresh(provider, writeUser, obs.SplitTestID);
                if (refreshStatus === 'Rejected') {
                    LogError(`AIExperimentScoringService: failed to enqueue snapshot refresh for split test '${obs.SplitTestID}'.`);
                }
            }

            return { Handled: true, ScoreID: scoreId, Status: recorded.Status };
        } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            await this.ReleaseClaim(provider, writeUser, scoreId, claim.ClaimToken, reason).catch((releaseErr) => {
                LogError(`AIExperimentScoringService.ReleaseClaim failed for '${scoreId}': ${releaseErr instanceof Error ? releaseErr.message : String(releaseErr)}`);
            });
            throw err;
        }
    }

    /**
     * Computes and persists `EvaluatedDenominator` snapshots strictly for AI-managed goals
     * on a canary split test. Human-managed goals are strictly skipped (zero-overwrite protection).
     *
     * Statistical invariants:
     * - Conversion denominators, posteriors, and z-tests include ONLY exposed primary-subject
     *   observations (`IsPrimarySubjectObservation === true && ExposedAt !== null`).
     * - SRM counts distinct `SplitTestAssignmentID` per non-holdout variant.
     * - Latency, cost, and error-rate telemetry include ALL included observations.
     * - Pass-rate statistics always evaluate with `Direction: 'Maximize'` because
     *   `oracleScoring.direction` already determines `Passed`.
     */
    public async RefreshCanarySnapshots(
        provider: IMetadataProvider,
        callerUser: UserInfo,
        splitTestId: string,
        now: Date = new Date(),
    ): Promise<RefreshCanarySnapshotsResult> {
        const writeUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, callerUser);
        const rv = new RunView(asRunViewProvider(provider));
        const escapedId = EscapeSQLString(splitTestId);

        const [testRes, variantsRes, goalsRes, obsRes] = await rv.RunViews<Record<string, unknown>>(
            [
                {
                    EntityName: 'MJ: Split Tests',
                    ExtraFilter: `ID='${escapedId}'`,
                    Fields: ['ID', 'ConfidenceThreshold'],
                    MaxRows: 1,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                {
                    EntityName: 'MJ: Split Test Variants',
                    ExtraFilter: `SplitTestID='${escapedId}'`,
                    OrderBy: 'VariantKey ASC',
                    IgnoreMaxRows: true,
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                {
                    EntityName: 'MJ: Split Test Goals',
                    ExtraFilter: `SplitTestID='${escapedId}'`,
                    Fields: ['ID', 'Name', 'Direction', 'GoalRole', 'Configuration'],
                    IgnoreMaxRows: true,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                {
                    EntityName: 'MJ: Split Test Run Observations',
                    ExtraFilter: `SplitTestID='${escapedId}' AND SamplingDisposition <> 'Excluded'`,
                    Fields: ['ID', 'SplitTestVariantID', 'SplitTestAssignmentID', 'IsPrimarySubjectObservation', 'Status', 'SamplingDisposition', 'DurationMS', 'CostUSD', 'ExposedAt'],
                    IgnoreMaxRows: true,
                    ResultType: 'simple',
                    BypassCache: true,
                },
            ],
            writeUser,
        );

        if (!testRes.Success) {
            throw new Error(`Failed to read split test '${splitTestId}' for snapshot refresh: ${testRes.ErrorMessage ?? 'unknown error'}`);
        }
        if (!testRes.Results || testRes.Results.length === 0) {
            throw new Error(`Split test '${splitTestId}' was not found for snapshot refresh.`);
        }
        if (!variantsRes.Success) {
            throw new Error(`Failed to read variants for snapshot refresh: ${variantsRes.ErrorMessage ?? 'unknown error'}`);
        }
        if (!goalsRes.Success) {
            throw new Error(`Failed to read goals for snapshot refresh: ${goalsRes.ErrorMessage ?? 'unknown error'}`);
        }
        if (!obsRes.Success) {
            throw new Error(`Failed to read observations for snapshot refresh: ${obsRes.ErrorMessage ?? 'unknown error'}`);
        }

        const splitTestRow = testRes.Results[0] as unknown as Pick<MJSplitTestEntity, 'ID' | 'ConfidenceThreshold'>;
        const variants = (variantsRes.Results ?? []) as unknown as MJSplitTestVariantEntity[];
        const goals = (goalsRes.Results ?? []) as unknown as GoalRow[];
        const observations = (obsRes.Results ?? []) as unknown as ObservationTelemetryRow[];

        const managedGoals = goals.filter((g) => IsAIManagedGoalConfig(parseGoalConfig(g.Configuration)));
        const skippedHumanGoals = goals.length - managedGoals.length;

        const obsByVariant = GroupByUUID(observations, (o) => o.SplitTestVariantID);
        const obsIdSet = new Set(observations.map((o) => o.ID.toLowerCase()));
        const goalIds = goals.map((g) => g.ID);
        const scores = await this.loadScoresForGoals(rv, writeUser, goalIds, obsIdSet);
        const scoredIds = scores.filter((s) => s.Status === 'Scored').map((s) => s.ID);
        const frozenHash = ComputeFrozenScoreCohortHash(scoredIds);

        const nonHoldoutVariants = variants.filter((v) => !v.IsHoldout);
        const srmObserved = nonHoldoutVariants.map((v) => {
            const vObs = obsByVariant.Get(v.ID) ?? [];
            return new Set(vObs.map((o) => (o.SplitTestAssignmentID || o.ID).toLowerCase())).size;
        });
        const srmWeights = nonHoldoutVariants.map((v) => v.TrafficWeight);
        const srm = ComputeSampleRatioMismatch(srmObserved, srmWeights, DEFAULT_SRM_ALPHA);

        const scoresByGoal = GroupByUUID(scores, (s) => s.SplitTestGoalID);
        let snapshotsWritten = 0;

        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: AI_EXPERIMENT_RECORD_SCORE_OP,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Split Test Snapshots'],
                userId: writeUser.ID,
                targetRecordId: splitTestId,
            },
            async () => {
                for (const goal of managedGoals) {
                    const expectedScorerHash = ComputeScorerHash(goal.ID, goal.Configuration);
                    const goalScores = scoresByGoal.Get(goal.ID) ?? [];
                    const scoredByObs = selectCurrentScoredByObservation(goalScores, expectedScorerHash);

                    const metricInputs = variants.map((variant) => {
                        const vObs = obsByVariant.Get(variant.ID) ?? [];
                        const distinctAssignments = new Set(vObs.map((o) => (o.SplitTestAssignmentID || o.ID).toLowerCase())).size;
                        const primaryExposedObs = vObs.filter((o) => o.IsPrimarySubjectObservation === true && o.ExposedAt !== null);
                        let evaluatedCount = 0;
                        let conversionsCount = 0;
                        let valueSum = 0;
                        for (const o of primaryExposedObs) {
                            const sc = scoredByObs.get(o.ID.toLowerCase());
                            if (!sc) {
                                continue;
                            }
                            evaluatedCount += 1;
                            if (sc.Passed === true) {
                                conversionsCount += 1;
                            }
                            if (sc.Score !== null && Number.isFinite(sc.Score)) {
                                valueSum += sc.Score;
                            }
                        }
                        return {
                            VariantID: variant.ID,
                            VariantKey: variant.VariantKey,
                            IsControl: variant.IsControl,
                            IsHoldout: variant.IsHoldout,
                            AssignedCount: distinctAssignments,
                            ExposedCount: primaryExposedObs.length,
                            EvaluatedDenominator: evaluatedCount,
                            ConversionsCount: conversionsCount,
                            ValueSum: RoundToSixDecimals(valueSum),
                        };
                    });

                    // Pass/fail AI-managed goals already apply oracle.direction when computing Passed,
                    // so pass-rate posteriors and z-tests must always maximize pass rate.
                    const detailed = ComputeGoalStatisticsDetailed(metricInputs, {
                        Direction: 'Maximize',
                        CredibleLevel: splitTestRow.ConfidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD,
                        Seed: HashStringToSeed(`${splitTestId}:${goal.ID}`),
                    });

                    for (const stat of detailed.Variants) {
                        const vObs = obsByVariant.Get(stat.VariantID) ?? [];
                        const costs = vObs.map((o) => o.CostUSD).filter((c): c is number => c !== null && Number.isFinite(c));
                        const durations = vObs.map((o) => o.DurationMS).filter((d): d is number => d !== null && Number.isFinite(d));
                        const errorCount = vObs.filter((o) => o.Status === 'Failed').length;

                        const snap = await provider.GetEntityObject<MJSplitTestSnapshotEntity>(
                            'MJ: Split Test Snapshots',
                            writeUser,
                        );
                        snap.NewRecord();
                        snap.SplitTestID = splitTestId;
                        snap.SplitTestVariantID = stat.VariantID;
                        snap.SplitTestGoalID = goal.ID;
                        snap.AssignedCount = stat.AssignedCount;
                        snap.ExposedCount = stat.ExposedCount;
                        snap.EvaluatedDenominator = stat.EvaluatedDenominator ?? 0;
                        snap.ConversionsCount = stat.ConversionsCount;
                        snap.ValueSum = stat.ValueSum;
                        snap.ConversionRate = stat.ConversionRate;
                        snap.BayesianProbBeatBest = stat.BayesianProbBeatBest;
                        snap.FrequentistPValue = stat.FrequentistPValue;
                        snap.CredibleIntervalLow = stat.CredibleIntervalLow;
                        snap.CredibleIntervalHigh = stat.CredibleIntervalHigh;
                        snap.SnapshotAt = now;
                        snap.ConfigurationObject = {
                            schemaVersion: SCORE_CONFIG_SCHEMA_VERSION,
                            denominatorPolicy: 'Evaluated Only',
                            managedBy: AI_EXPERIMENT_SCORING_MANAGED_BY,
                            frozenScoreCohortHash: frozenHash,
                            srm: {
                                preSamplingChiSquare: srm.ChiSquare,
                                pValue: srm.PValue ?? undefined,
                                alertTriggered: srm.AlertTriggered,
                            },
                            aiMetrics: {
                                meanCostUSD: costs.length > 0 ? costs.reduce((s, c) => s + c, 0) / costs.length : undefined,
                                p50LatencyMS: computeQuantile(durations, P50_QUANTILE),
                                p95LatencyMS: computeQuantile(durations, P95_QUANTILE),
                                errorRatePct: vObs.length > 0 ? (errorCount / vObs.length) * 100 : 0,
                            },
                        };
                        if (!(await snap.Save())) {
                            throw new Error(`Failed to persist AI canary snapshot: ${snap.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                        }
                        snapshotsWritten += 1;
                    }
                }
            },
        );

        return {
            SplitTestID: splitTestId,
            ManagedGoalsUpdated: managedGoals.length,
            SkippedHumanGoals: skippedHumanGoals,
            SnapshotsWritten: snapshotsWritten,
            SRMChiSquare: srm.ChiSquare,
            SRMPValue: srm.PValue,
            SRMAlertTriggered: srm.AlertTriggered,
            FrozenScoreCohortHash: frozenHash,
        };
    }

    private async publishScoreMessage(
        payload: AIExperimentScoreMessagePayload,
        splitTestId: string | undefined,
        provider: IMetadataProvider,
        writeUser: UserInfo,
        deduplicationKeyOverride?: string,
    ): Promise<AIExperimentPublishStatus> {
        const partitionKey = `${payload.ObservationID.toLowerCase()}:${payload.SplitTestGoalID.toLowerCase()}`;
        const deduplicationKey =
            deduplicationKeyOverride ??
            `ai-exp-score:${partitionKey}:${(payload.ScorerHash ?? 'default').slice(0, 16)}`;
        return await this.publishQueuePayload(payload, partitionKey, deduplicationKey, splitTestId, provider, writeUser);
    }

    private async publishQueuePayload(
        payload: AIExperimentQueueMessagePayload,
        partitionKey: string,
        deduplicationKey: string,
        correlationId: string | undefined,
        provider: IMetadataProvider,
        writeUser: UserInfo,
    ): Promise<AIExperimentPublishStatus> {
        if (this.publisher) {
            const res = await this.publisher({
                Topic: AI_EXPERIMENT_SCORE_TOPIC,
                Payload: payload,
                PartitionKey: partitionKey,
                DeduplicationKey: deduplicationKey,
                CorrelationID: correlationId,
                Provider: provider,
                ContextUser: writeUser,
            });
            if (typeof res === 'boolean') {
                return res ? 'Accepted' : 'Rejected';
            }
            return res;
        }

        try {
            await EnsureWorkQueueConfigured(AI_EXPERIMENT_SCORE_TOPIC, writeUser, provider);
            const wirePayload: Record<string, string | number | boolean> =
                payload.Kind === 'SnapshotRefresh'
                    ? {
                          Kind: 'SnapshotRefresh',
                          SplitTestID: payload.SplitTestID,
                          ...(payload.Bucket !== undefined ? { Bucket: payload.Bucket } : {}),
                      }
                    : {
                          Kind: 'Score',
                          ObservationID: payload.ObservationID,
                          SplitTestGoalID: payload.SplitTestGoalID,
                          ...(payload.ScorerHash ? { ScorerHash: payload.ScorerHash } : {}),
                          ...(payload.RefreshSnapshots !== undefined ? { RefreshSnapshots: payload.RefreshSnapshots } : {}),
                      };
            const results = await WorkQueueEngine.Instance.PublishAs<WorkJson>(
                AI_EXPERIMENT_SCORE_TOPIC,
                [
                    {
                        Payload: wirePayload,
                        PartitionKey: partitionKey,
                        DeduplicationKey: deduplicationKey,
                        ...(correlationId ? { CorrelationID: correlationId } : {}),
                    },
                ],
                { ContextUser: writeUser, Provider: provider },
            );
            const first = results[0];
            if (!first || first.Status === 'Rejected') {
                LogError(`AIExperimentScoringService: publish to '${AI_EXPERIMENT_SCORE_TOPIC}' rejected: ${first?.Error ?? 'unknown'}`);
                return 'Rejected';
            }
            return first.Status === 'Duplicate' ? 'Duplicate' : 'Accepted';
        } catch (err) {
            LogError(`AIExperimentScoringService: publish to '${AI_EXPERIMENT_SCORE_TOPIC}' failed: ${err instanceof Error ? err.message : String(err)}`, undefined, err);
            return 'Rejected';
        }
    }

    private async resetScoreForScorerHashChange(
        provider: IMetadataProvider,
        writeUser: UserInfo,
        existing: ExistingScoreRow,
        newScorerHash: string,
    ): Promise<EnqueueScoreResult> {
        // Active leases must finish before resetting; ClaimScore returns LeaseActive so WorkQueue retries.
        if (existing.Status === 'Running') {
            return { Enqueued: false, ScoreID: existing.ID, Reason: 'AlreadyExists' };
        }
        return await this.withScoreLock(existing.ID, async () =>
            await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: AI_EXPERIMENT_ENQUEUE_SCORE_OP,
                    source: 'ServerEngine',
                    allowedEntities: ['MJ: Split Test Run Scores'],
                    userId: writeUser.ID,
                    targetRecordId: existing.ID,
                },
                async () => {
                    const nextConfig = JSON.stringify({
                        schemaVersion: SCORE_CONFIG_SCHEMA_VERSION,
                        timing: { queuedAt: new Date().toISOString(), attemptCount: 0 },
                    });
                    if (canUseDirectSqlCas(provider)) {
                        const reset = await this.executeAtomicScorerResetSQL(provider, writeUser, {
                            ScoreID: existing.ID,
                            ExpectedScorerHash: existing.ScorerHash,
                            NewScorerHash: newScorerHash,
                            ConfigurationJSON: nextConfig,
                        });
                        return reset
                            ? { Enqueued: true, ScoreID: existing.ID, Reason: 'ScorerChanged' as const }
                            : { Enqueued: false, ScoreID: existing.ID, Reason: 'AlreadyExists' as const };
                    }
                    const score = await this.loadFreshScore(provider, writeUser, existing.ID);
                    if (!score || score.Status === 'Running' || score.ScorerHash === newScorerHash) {
                        return { Enqueued: false, ScoreID: existing.ID, Reason: 'AlreadyExists' as const };
                    }
                    score.ScorerHash = newScorerHash;
                    score.Status = 'Pending';
                    score.ClaimToken = null;
                    score.ClaimedAt = null;
                    score.Passed = null;
                    score.Score = null;
                    score.RawValue = null;
                    score.RubricEvaluationID = null;
                    score.JudgePromptRunID = null;
                    score.JudgeCostUSD = null;
                    score.ScoredAt = null;
                    score.Details = null;
                    score.ErrorCode = 'SCORER_HASH_CHANGED';
                    score.AttemptCount = 0;
                    score.ConfigurationObject = {
                        schemaVersion: SCORE_CONFIG_SCHEMA_VERSION,
                        timing: { queuedAt: new Date().toISOString(), attemptCount: 0 },
                    };
                    if (!(await score.Save())) {
                        throw new Error(`Failed to reset score '${existing.ID}' for ScorerHash change: ${score.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                    }
                    return { Enqueued: true, ScoreID: existing.ID, Reason: 'ScorerChanged' as const };
                },
            ),
        );
    }

    private async withScoreLock<T>(scoreId: string, fn: () => Promise<T>): Promise<T> {
        const key = scoreId.toLowerCase();
        const prev = this.scoreLocks.get(key) ?? Promise.resolve();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const chained = prev.then(() => gate);
        this.scoreLocks.set(key, chained);
        await prev;
        try {
            return await fn();
        } finally {
            release();
            if (this.scoreLocks.get(key) === chained) {
                this.scoreLocks.delete(key);
            }
        }
    }

    private async executeAtomicClaimSQL(
        provider: SqlCapableProvider,
        user: UserInfo,
        scoreId: string,
        claimToken: string,
        now: Date,
        expiredBefore: Date,
        configJson: string,
    ): Promise<{ ID: string; AttemptCount: number } | null> {
        const schema = quoteIdent(provider, provider.MJCoreSchemaName ?? '__mj');
        const table = quoteIdent(provider, 'SplitTestRunScore');
        const q = (col: string) => quoteIdent(provider, col);
        const p = (i: number) => paramPlaceholder(provider, i);
        const isPg = provider.PlatformKey === 'postgresql';
        const whereClause = `${q('ID')} = ${p(3)} AND (${q('Status')} IN ('Pending', 'Failed', 'Unavailable') OR (${q('Status')} = 'Running' AND (${q('ClaimedAt')} IS NULL OR ${q('ClaimedAt')} <= ${p(4)})))`;
        const setClause = `${q('Status')} = 'Running', ${q('ClaimToken')} = ${p(0)}, ${q('ClaimedAt')} = ${p(1)}, ${q('AttemptCount')} = ${q('AttemptCount')} + 1, ${q('Configuration')} = ${p(2)}`;
        // SQL Server requires OUTPUT ... INTO @table because SplitTestRunScore has trgUpdateSplitTestRunScore.
        const sql = isPg
            ? `UPDATE ${schema}.${table} SET ${setClause} WHERE ${whereClause} RETURNING ${q('ID')}, ${q('AttemptCount')}`
            : `SET NOCOUNT ON; DECLARE @Updated TABLE (${q('ID')} UNIQUEIDENTIFIER, ${q('AttemptCount')} INT); UPDATE ${schema}.${table} SET ${setClause} OUTPUT INSERTED.${q('ID')}, INSERTED.${q('AttemptCount')} INTO @Updated WHERE ${whereClause}; SELECT ${q('ID')}, ${q('AttemptCount')} FROM @Updated;`;
        const rows = await provider.ExecuteSQL<{ ID: string; AttemptCount: number }>(
            sql,
            [claimToken, now.toISOString(), configJson, scoreId, expiredBefore.toISOString()],
            { isMutation: true, description: 'Atomic ClaimToken CAS for SplitTestRunScore' },
            user,
        );
        return rows && rows.length > 0 ? rows[0] : null;
    }

    private async executeAtomicReleaseSQL(
        provider: SqlCapableProvider,
        user: UserInfo,
        scoreId: string,
        claimToken: string,
        errorCode: string,
    ): Promise<boolean> {
        const schema = quoteIdent(provider, provider.MJCoreSchemaName ?? '__mj');
        const table = quoteIdent(provider, 'SplitTestRunScore');
        const q = (col: string) => quoteIdent(provider, col);
        const p = (i: number) => paramPlaceholder(provider, i);
        const isPg = provider.PlatformKey === 'postgresql';
        const setClause = `${q('Status')} = 'Pending', ${q('ClaimToken')} = NULL, ${q('ClaimedAt')} = NULL, ${q('ErrorCode')} = ${p(0)}`;
        const whereClause = `${q('ID')} = ${p(1)} AND ${q('Status')} = 'Running' AND ${q('ClaimToken')} = ${p(2)}`;
        const sql = isPg
            ? `UPDATE ${schema}.${table} SET ${setClause} WHERE ${whereClause} RETURNING ${q('ID')}`
            : `SET NOCOUNT ON; DECLARE @Updated TABLE (${q('ID')} UNIQUEIDENTIFIER); UPDATE ${schema}.${table} SET ${setClause} OUTPUT INSERTED.${q('ID')} INTO @Updated WHERE ${whereClause}; SELECT ${q('ID')} FROM @Updated;`;
        const rows = await provider.ExecuteSQL<{ ID: string }>(
            sql,
            [errorCode, scoreId, claimToken],
            { isMutation: true, description: 'Atomic ClaimToken release for SplitTestRunScore' },
            user,
        );
        return Boolean(rows && rows.length > 0);
    }

    private async executeAtomicRecordSQL(
        provider: SqlCapableProvider,
        user: UserInfo,
        args: {
            ScoreID: string;
            ClaimToken: string;
            Status: MJSplitTestRunScoreEntity['Status'];
            Passed: boolean | null;
            Score: number | null;
            RawValue: number | null;
            RubricEvaluationID: string | null;
            JudgePromptRunID: string | null;
            JudgeCostUSD: number | null;
            Details: string | null;
            ErrorCode: string | null;
            ScoredAt: Date;
            ConfigurationJSON: string;
        },
    ): Promise<boolean> {
        const schema = quoteIdent(provider, provider.MJCoreSchemaName ?? '__mj');
        const table = quoteIdent(provider, 'SplitTestRunScore');
        const q = (col: string) => quoteIdent(provider, col);
        const p = (i: number) => paramPlaceholder(provider, i);
        const isPg = provider.PlatformKey === 'postgresql';
        const setClause = `${q('Status')} = ${p(0)}, ${q('Passed')} = ${p(1)}, ${q('Score')} = ${p(2)}, ${q('RawValue')} = ${p(3)}, ${q('RubricEvaluationID')} = ${p(4)}, ${q('JudgePromptRunID')} = ${p(5)}, ${q('JudgeCostUSD')} = ${p(6)}, ${q('Details')} = ${p(7)}, ${q('ErrorCode')} = ${p(8)}, ${q('ScoredAt')} = ${p(9)}, ${q('ClaimToken')} = NULL, ${q('Configuration')} = ${p(10)}`;
        const whereClause = `${q('ID')} = ${p(11)} AND ${q('Status')} = 'Running' AND ${q('ClaimToken')} = ${p(12)}`;
        const sql = isPg
            ? `UPDATE ${schema}.${table} SET ${setClause} WHERE ${whereClause} RETURNING ${q('ID')}`
            : `SET NOCOUNT ON; DECLARE @Updated TABLE (${q('ID')} UNIQUEIDENTIFIER); UPDATE ${schema}.${table} SET ${setClause} OUTPUT INSERTED.${q('ID')} INTO @Updated WHERE ${whereClause}; SELECT ${q('ID')} FROM @Updated;`;
        const rows = await provider.ExecuteSQL<{ ID: string }>(
            sql,
            [
                args.Status,
                args.Passed,
                args.Score,
                args.RawValue,
                args.RubricEvaluationID,
                args.JudgePromptRunID,
                args.JudgeCostUSD,
                args.Details,
                args.ErrorCode,
                args.ScoredAt.toISOString(),
                args.ConfigurationJSON,
                args.ScoreID,
                args.ClaimToken,
            ],
            { isMutation: true, description: 'Atomic ClaimToken-fenced terminal write for SplitTestRunScore' },
            user,
        );
        return Boolean(rows && rows.length > 0);
    }

    private async executeAtomicReconcileSQL(
        provider: SqlCapableProvider,
        user: UserInfo,
        args: {
            ScoreID: string;
            ExpectedClaimToken: string | null;
            ExpiredBefore: Date;
            NewStatus: MJSplitTestRunScoreEntity['Status'];
            ErrorCode: string;
            ConfigurationJSON: string;
        },
    ): Promise<boolean> {
        const schema = quoteIdent(provider, provider.MJCoreSchemaName ?? '__mj');
        const table = quoteIdent(provider, 'SplitTestRunScore');
        const q = (col: string) => quoteIdent(provider, col);
        const p = (i: number) => paramPlaceholder(provider, i);
        const isPg = provider.PlatformKey === 'postgresql';
        const setClause = `${q('Status')} = ${p(0)}, ${q('ClaimToken')} = NULL, ${q('ClaimedAt')} = NULL, ${q('ErrorCode')} = ${p(1)}, ${q('Configuration')} = ${p(2)}`;
        const params: unknown[] = [args.NewStatus, args.ErrorCode, args.ConfigurationJSON, args.ScoreID];
        let claimClause: string;
        if (args.ExpectedClaimToken) {
            claimClause = `${q('ClaimToken')} = ${p(params.length)}`;
            params.push(args.ExpectedClaimToken);
        } else {
            claimClause = `${q('ClaimToken')} IS NULL`;
        }
        const expiredParam = p(params.length);
        params.push(args.ExpiredBefore.toISOString());
        const whereClause = `${q('ID')} = ${p(3)} AND ${q('Status')} = 'Running' AND ${claimClause} AND (${q('ClaimedAt')} IS NULL OR ${q('ClaimedAt')} <= ${expiredParam})`;
        const sql = isPg
            ? `UPDATE ${schema}.${table} SET ${setClause} WHERE ${whereClause} RETURNING ${q('ID')}`
            : `SET NOCOUNT ON; DECLARE @Updated TABLE (${q('ID')} UNIQUEIDENTIFIER); UPDATE ${schema}.${table} SET ${setClause} OUTPUT INSERTED.${q('ID')} INTO @Updated WHERE ${whereClause}; SELECT ${q('ID')} FROM @Updated;`;
        const rows = await provider.ExecuteSQL<{ ID: string }>(
            sql,
            params,
            { isMutation: true, description: 'Atomic ClaimToken-fenced reconcile for SplitTestRunScore' },
            user,
        );
        return Boolean(rows && rows.length > 0);
    }

    private async executeAtomicScorerResetSQL(
        provider: SqlCapableProvider,
        user: UserInfo,
        args: {
            ScoreID: string;
            ExpectedScorerHash: string | null;
            NewScorerHash: string;
            ConfigurationJSON: string;
        },
    ): Promise<boolean> {
        const schema = quoteIdent(provider, provider.MJCoreSchemaName ?? '__mj');
        const table = quoteIdent(provider, 'SplitTestRunScore');
        const q = (col: string) => quoteIdent(provider, col);
        const p = (i: number) => paramPlaceholder(provider, i);
        const isPg = provider.PlatformKey === 'postgresql';
        const setClause = `${q('ScorerHash')} = ${p(0)}, ${q('Status')} = 'Pending', ${q('ClaimToken')} = NULL, ${q('ClaimedAt')} = NULL, ${q('Passed')} = NULL, ${q('Score')} = NULL, ${q('RawValue')} = NULL, ${q('RubricEvaluationID')} = NULL, ${q('JudgePromptRunID')} = NULL, ${q('JudgeCostUSD')} = NULL, ${q('ScoredAt')} = NULL, ${q('Details')} = NULL, ${q('ErrorCode')} = 'SCORER_HASH_CHANGED', ${q('AttemptCount')} = 0, ${q('Configuration')} = ${p(1)}`;
        const params: unknown[] = [args.NewScorerHash, args.ConfigurationJSON, args.ScoreID];
        let hashClause: string;
        if (args.ExpectedScorerHash) {
            hashClause = `${q('ScorerHash')} = ${p(params.length)}`;
            params.push(args.ExpectedScorerHash);
        } else {
            hashClause = `${q('ScorerHash')} IS NULL`;
        }
        const whereClause = `${q('ID')} = ${p(2)} AND ${hashClause} AND ${q('Status')} <> 'Running'`;
        const sql = isPg
            ? `UPDATE ${schema}.${table} SET ${setClause} WHERE ${whereClause} RETURNING ${q('ID')}`
            : `SET NOCOUNT ON; DECLARE @Updated TABLE (${q('ID')} UNIQUEIDENTIFIER); UPDATE ${schema}.${table} SET ${setClause} OUTPUT INSERTED.${q('ID')} INTO @Updated WHERE ${whereClause}; SELECT ${q('ID')} FROM @Updated;`;
        const rows = await provider.ExecuteSQL<{ ID: string }>(
            sql,
            params,
            { isMutation: true, description: 'Atomic ScorerHash reset for SplitTestRunScore' },
            user,
        );
        return Boolean(rows && rows.length > 0);
    }

    private async loadGoal(
        provider: IMetadataProvider,
        user: UserInfo,
        goalId: string,
    ): Promise<MJSplitTestGoalEntity | null> {
        const goal = await provider.GetEntityObject<MJSplitTestGoalEntity>('MJ: Split Test Goals', user);
        return (await goal.Load(goalId)) ? goal : null;
    }

    private async loadObservation(
        provider: IMetadataProvider,
        user: UserInfo,
        observationId: string,
    ): Promise<MJSplitTestRunObservationEntity | null> {
        const obs = await provider.GetEntityObject<MJSplitTestRunObservationEntity>(
            'MJ: Split Test Run Observations',
            user,
        );
        return (await obs.Load(observationId)) ? obs : null;
    }

    private async loadFreshScore(
        provider: IMetadataProvider,
        user: UserInfo,
        scoreId: string,
    ): Promise<MJSplitTestRunScoreEntity | null> {
        const rv = new RunView(asRunViewProvider(provider));
        const res = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Split Test Run Scores',
                ExtraFilter: `ID='${EscapeSQLString(scoreId)}'`,
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        if (!res.Success || !res.Results || res.Results.length === 0) {
            return null;
        }
        const score = await provider.GetEntityObject<MJSplitTestRunScoreEntity>(
            'MJ: Split Test Run Scores',
            user,
        );
        return (await score.Load(scoreId)) ? score : null;
    }

    private async findExistingScore(
        provider: IMetadataProvider,
        user: UserInfo,
        observationId: string,
        goalId: string,
    ): Promise<ExistingScoreRow | null> {
        const rv = new RunView(asRunViewProvider(provider));
        const res = await rv.RunView<ExistingScoreRow>(
            {
                EntityName: 'MJ: Split Test Run Scores',
                ExtraFilter: `ObservationID='${EscapeSQLString(observationId)}' AND SplitTestGoalID='${EscapeSQLString(goalId)}'`,
                Fields: ['ID', 'ScorerHash', 'Status', 'AttemptCount', 'ClaimToken'],
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        if (!res.Success || !res.Results || res.Results.length === 0) {
            return null;
        }
        return res.Results[0];
    }

    private async loadScoresForGoals(
        rv: RunView,
        user: UserInfo,
        goalIds: readonly string[],
        includedObsIds: ReadonlySet<string>,
    ): Promise<ScoreSummaryRow[]> {
        if (goalIds.length === 0 || includedObsIds.size === 0) {
            return [];
        }
        const validGoalIds = goalIds.filter((id) => IsValidUUID(id)).map((id) => `'${EscapeSQLString(id)}'`);
        if (validGoalIds.length === 0) {
            return [];
        }
        const res = await rv.RunView<ScoreSummaryRow>(
            {
                EntityName: 'MJ: Split Test Run Scores',
                ExtraFilter: `SplitTestGoalID IN (${validGoalIds.join(',')})`,
                Fields: ['ID', 'ObservationID', 'SplitTestGoalID', 'ScorerHash', 'Status', 'Passed', 'Score', 'RawValue', 'ScoredAt'],
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        if (!res.Success) {
            throw new Error(`Failed to load scores for snapshot refresh: ${res.ErrorMessage ?? 'unknown error'}`);
        }
        return (res.Results ?? []).filter((sc) => includedObsIds.has(sc.ObservationID.toLowerCase()));
    }
}

/**
 * WorkQueue handler executing async AI canary observation scoring on topic `ai.experiment.score`.
 */
@RegisterClass(BaseWorkHandler, AI_EXPERIMENT_SCORE_TOPIC)
export class AIExperimentScoringWorkHandler extends BaseWorkHandler<WorkJson> {
    public override async Handle(message: WorkMessage<WorkJson>, context: WorkContext): Promise<WorkOutcome> {
        const parsed = parseScoreMessagePayload(message.Payload);
        if (!parsed) {
            return Outcome.DeadLetter('Invalid ai.experiment.score payload: valid ObservationID/SplitTestGoalID or SnapshotRefresh SplitTestID UUIDs are required.');
        }
        try {
            if (parsed.Kind === 'SnapshotRefresh') {
                await AIExperimentScoringService.Instance.RefreshCanarySnapshots(
                    this.Provider,
                    this.ContextUser,
                    parsed.SplitTestID,
                );
                return Outcome.Complete();
            }
            const result = await AIExperimentScoringService.Instance.ProcessScoreWorkItem(
                this.Provider,
                this.ContextUser,
                parsed,
            );
            if (!result.Handled) {
                switch (result.SkippedReason) {
                    case 'NotManagedGoal':
                        return Outcome.DeadLetter('Skipped human-managed goal (managed-goal zero-overwrite protection).');
                    case 'InvalidPair':
                    case 'ObservationExcluded':
                    case 'InvalidInput':
                        return Outcome.DeadLetter(`Rejected invalid canary score work item (${result.SkippedReason}).`);
                    case 'LeaseActive': {
                        const delaySec = Math.max(
                            1,
                            result.RemainingLeaseSeconds ?? Math.ceil(DEFAULT_LEASE_TIMEOUT_MS / 1000),
                        );
                        return context.Attempt < context.MaxAttempts
                            ? Outcome.Retry(`Score lease still active; retrying after ${delaySec}s.`, delaySec)
                            : Outcome.DeadLetter('Score lease remained active through max attempts.');
                    }
                    case 'AlreadyTerminal':
                        return Outcome.Complete();
                    case 'AlreadyClaimed':
                    case 'RecordSkipped':
                    case 'ObservationNotTerminal':
                    case 'ObservationNotFound':
                        return context.Attempt < context.MaxAttempts
                            ? Outcome.Retry(`Score item deferred (${result.SkippedReason}).`)
                            : Outcome.DeadLetter(`Score item exhausted retries (${result.SkippedReason}).`);
                    default:
                        return Outcome.Complete();
                }
            }
            return Outcome.Complete();
        } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            LogError(`AIExperimentScoringWorkHandler failed: ${reason}`, undefined, err);
            return context.Attempt < context.MaxAttempts ? Outcome.Retry(reason) : Outcome.DeadLetter(reason);
        }
    }
}

/**
 * Periodic background reconciler sweeping expired `Running` canary score leases and
 * republishing `Pending` score rows to `ai.experiment.score`. Registered with `ShutdownRegistry`.
 */
export class AIExperimentScoreReconciler implements IShutdownable {
    public readonly ShutdownName = 'AIExperimentScoreReconciler';
    private timer: ReturnType<typeof setInterval> | null = null;
    private running: Promise<void> | null = null;

    public constructor(
        private readonly providerSource: { CreateProvider(): Promise<IMetadataProvider>; ReleaseProvider?(provider: IMetadataProvider): Promise<void> },
        private readonly contextUser: UserInfo,
        private readonly intervalMs: number = AI_EXPERIMENT_SCORE_RECONCILE_INTERVAL_MS,
    ) {}

    public Start(): void {
        if (this.timer) {
            return;
        }
        this.timer = setInterval(() => {
            void this.RunOnce();
        }, this.intervalMs);
        this.timer.unref?.();
        ShutdownRegistry.Instance.Register(this);
    }

    public Stop(): void {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
            ShutdownRegistry.Instance.Unregister(this);
        }
    }

    public async Shutdown(): Promise<void> {
        this.Stop();
        await this.running;
    }

    public async RunOnce(): Promise<ReconcileSweepResult> {
        if (this.running) {
            return { ReconciledCount: 0, ExhaustedCount: 0, RepublishedCount: 0 };
        }
        let sweepResult: ReconcileSweepResult = { ReconciledCount: 0, ExhaustedCount: 0, RepublishedCount: 0 };
        this.running = (async () => {
            const provider = await this.providerSource.CreateProvider();
            try {
                sweepResult = await AIExperimentScoringService.Instance.ReconcileStaleAndPendingScores(
                    provider,
                    this.contextUser,
                );
                if (sweepResult.ReconciledCount > 0 || sweepResult.ExhaustedCount > 0 || sweepResult.RepublishedCount > 0) {
                    LogStatus(
                        `[AIExperimentScoring] Reconciled ${sweepResult.ReconciledCount}, exhausted ${sweepResult.ExhaustedCount}, republished ${sweepResult.RepublishedCount} score row(s).`,
                    );
                }
            } finally {
                await this.providerSource.ReleaseProvider?.(provider);
            }
        })().catch((err: unknown) => {
            LogError(`[AIExperimentScoring] Reconcile sweep failed: ${err instanceof Error ? err.message : String(err)}`);
        });
        try {
            await this.running;
        } finally {
            this.running = null;
        }
        return sweepResult;
    }
}

let activeScoreReconciler: AIExperimentScoreReconciler | null = null;

/** Starts the process-wide canary score reconciler on background-worker nodes (idempotent). */
export function StartAIExperimentScoreReconciler(
    providerSource: { CreateProvider(): Promise<IMetadataProvider>; ReleaseProvider?(provider: IMetadataProvider): Promise<void> },
    contextUser: UserInfo,
    intervalMs: number = AI_EXPERIMENT_SCORE_RECONCILE_INTERVAL_MS,
): AIExperimentScoreReconciler {
    if (activeScoreReconciler) {
        return activeScoreReconciler;
    }
    const reconciler = new AIExperimentScoreReconciler(providerSource, contextUser, intervalMs);
    reconciler.Start();
    activeScoreReconciler = reconciler;
    return reconciler;
}

/** Stops and forgets the active canary score reconciler. */
export async function StopAIExperimentScoreReconciler(): Promise<void> {
    const running = activeScoreReconciler;
    activeScoreReconciler = null;
    if (running) {
        await running.Shutdown();
    }
}

function parseScoreMessagePayload(raw: WorkJson): AIExperimentQueueMessagePayload | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }
    const obj = raw as Record<string, unknown>;
    if (obj['Kind'] === 'SnapshotRefresh') {
        const splitTestId = typeof obj['SplitTestID'] === 'string' ? obj['SplitTestID'] : '';
        if (!IsValidUUID(splitTestId)) {
            return null;
        }
        return {
            Kind: 'SnapshotRefresh',
            SplitTestID: splitTestId,
            Bucket: typeof obj['Bucket'] === 'number' && Number.isFinite(obj['Bucket']) ? obj['Bucket'] : undefined,
        };
    }
    const observationId = typeof obj['ObservationID'] === 'string' ? obj['ObservationID'] : '';
    const goalId = typeof obj['SplitTestGoalID'] === 'string' ? obj['SplitTestGoalID'] : '';
    if (!IsValidUUID(observationId) || !IsValidUUID(goalId)) {
        return null;
    }
    return {
        Kind: 'Score',
        ObservationID: observationId,
        SplitTestGoalID: goalId,
        ScorerHash: typeof obj['ScorerHash'] === 'string' ? obj['ScorerHash'] : undefined,
        RefreshSnapshots: obj['RefreshSnapshots'] === true,
    };
}

/** Ensures `AIExperimentScoringWorkHandler` decorator is evaluated. */
export function LoadAIExperimentScoring(): void {
    void AIExperimentScoringWorkHandler;
}
