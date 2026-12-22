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
    UUIDsEqual,
} from '@memberjunction/global';
import {
    LogError,
    RunView,
    ServerOperationScopeManager,
    WellKnownUserSource,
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
import { BaseWorkHandler } from '@memberjunction/work-queue-engine';
import {
    Outcome,
    type WorkContext,
    type WorkJson,
    type WorkMessage,
    type WorkOutcome,
} from '@memberjunction/work-queue-core';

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

/** Payload dispatched onto the `ai.experiment.score` WorkQueue topic. */
export interface AIExperimentScoreMessagePayload {
    ObservationID: string;
    SplitTestGoalID: string;
    ScorerHash?: string;
    RefreshSnapshots?: boolean;
}

/** Result of an enqueue attempt for an `(ObservationID, SplitTestGoalID, ScorerHash)` triple. */
export interface EnqueueScoreResult {
    Enqueued: boolean;
    ScoreID?: string;
    Reason?: 'NotManagedGoal' | 'AlreadyExists' | 'InvalidInput' | 'ObservationNotFound';
}

/** Result of a `ClaimToken`-fenced claim attempt. */
export interface ClaimScoreResult {
    Claimed: boolean;
    ScoreID: string;
    ClaimToken?: string;
    AttemptCount?: number;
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
    Reason?: 'NotFound' | 'NotRunning' | 'LeaseStillActive';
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

interface ObservationTelemetryRow {
    ID: string;
    SplitTestVariantID: string;
    IsPrimarySubjectObservation: boolean;
    Status: MJSplitTestRunObservationEntity['Status'];
    SamplingDisposition: MJSplitTestRunObservationEntity['SamplingDisposition'];
    DurationMS: number | null;
    CostUSD: number | null;
    ExposedAt: Date | string | null;
}

interface ScoreSummaryRow {
    ID: string;
    ObservationID: string;
    SplitTestGoalID: string;
    Status: MJSplitTestRunScoreEntity['Status'];
    Passed: boolean | null;
    Score: number | null;
    RawValue: number | null;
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
 */
export function EvaluateDeterministicGoal(
    observation: MJSplitTestRunObservationEntity,
    goalConfig: MJSplitTestGoalEntity_ISplitTestGoalConfiguration,
): AIExperimentEvaluationOutput {
    const oracle = goalConfig.oracleScoring;
    const oracleType = oracle?.oracleType ?? 'Rubric';
    const passThreshold = oracle?.passThreshold ?? 0.5;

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

    protected constructor() {
        super();
    }

    public static get Instance(): AIExperimentScoringService {
        return super.getInstance<AIExperimentScoringService>();
    }

    /** Installs an optional model-agnostic evaluator for Rubric/DecisionJudge/LLMJudge goals. */
    public SetEvaluator(evaluator: AIExperimentScoreEvaluator | null): void {
        this.evaluator = evaluator;
    }

    /**
     * Enqueues a `Pending` `MJ: Split Test Run Scores` row for an observation + goal pair.
     * Strictly refuses human-managed goals (managed-goal zero-overwrite protection).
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

        const scorerHash = scorerHashOverride?.trim() || ComputeScorerHash(goal.ID, goal.Configuration);
        const existing = await this.findExistingScore(provider, writeUser, observationId, goalId, scorerHash);
        if (existing) {
            return { Enqueued: false, ScoreID: existing.ID, Reason: 'AlreadyExists' };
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
                    // Concurrent enqueue may have won unique constraint on (ObservationID, SplitTestGoalID, ScorerHash).
                    const winner = await this.findExistingScore(provider, writeUser, observationId, goalId, scorerHash);
                    if (winner) {
                        return { Enqueued: false, ScoreID: winner.ID, Reason: 'AlreadyExists' };
                    }
                    throw new Error(`Failed to enqueue score row: ${score.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
                return { Enqueued: true, ScoreID: score.ID };
            },
        );
    }

    /**
     * Atomically claims a `Pending` (or lease-expired `Running`) score row using a fresh UUID
     * `ClaimToken`, then re-reads with `BypassCache: true` to confirm ownership before returning.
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

        return await ServerOperationScopeManager.Instance.RunWithAuthority(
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
                    if (now.getTime() - claimedAtMs < leaseTimeoutMs) {
                        return { Claimed: false, ScoreID: scoreId, Reason: 'LeaseActive' };
                    }
                }

                const claimToken = randomUUID();
                const nextAttempt = (score.AttemptCount ?? 0) + 1;
                score.Status = 'Running';
                score.ClaimToken = claimToken;
                score.ClaimedAt = now;
                score.AttemptCount = nextAttempt;
                const existingCfg = score.ConfigurationObject ?? { schemaVersion: SCORE_CONFIG_SCHEMA_VERSION };
                score.ConfigurationObject = {
                    ...existingCfg,
                    timing: {
                        ...(existingCfg.timing ?? {}),
                        startedAt: now.toISOString(),
                        attemptCount: nextAttempt,
                    },
                };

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
        );
    }

    /**
     * Records a terminal evaluation outcome only when the persisted row is still `Running`
     * AND matches the caller's `ClaimToken` (prevents duplicate/stale workers from overwriting).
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

        return await ServerOperationScopeManager.Instance.RunWithAuthority(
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

                score.Status = evaluation.Status;
                score.Passed = evaluation.Passed;
                score.Score = clampUnitScore(evaluation.Score);
                score.RawValue = evaluation.RawValue !== null && Number.isFinite(evaluation.RawValue) ? evaluation.RawValue : null;
                score.RubricEvaluationID = evaluation.RubricEvaluationID && IsValidUUID(evaluation.RubricEvaluationID)
                    ? evaluation.RubricEvaluationID
                    : null;
                score.JudgePromptRunID = evaluation.JudgePromptRunID && IsValidUUID(evaluation.JudgePromptRunID)
                    ? evaluation.JudgePromptRunID
                    : null;
                score.JudgeCostUSD =
                    evaluation.JudgeCostUSD !== null && evaluation.JudgeCostUSD !== undefined && Number.isFinite(evaluation.JudgeCostUSD)
                        ? Math.max(0, evaluation.JudgeCostUSD)
                        : null;
                score.Details = evaluation.Details ?? null;
                score.ErrorCode = evaluation.ErrorCode ? evaluation.ErrorCode.slice(0, MAX_ERROR_CODE_LENGTH) : null;
                score.ScoredAt = now;
                score.ClaimToken = null;
                const existingCfg = score.ConfigurationObject ?? { schemaVersion: SCORE_CONFIG_SCHEMA_VERSION };
                score.ConfigurationObject = {
                    ...existingCfg,
                    evaluator: evaluation.EvaluatorMeta ?? existingCfg.evaluator,
                    evidence: evaluation.Evidence ?? existingCfg.evidence,
                    timing: {
                        ...(existingCfg.timing ?? {}),
                        finishedAt: now.toISOString(),
                        attemptCount: score.AttemptCount,
                    },
                };

                if (!(await score.Save())) {
                    throw new Error(`Failed to record score '${scoreId}': ${score.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
                return { Recorded: true, ScoreID: score.ID, Status: score.Status };
            },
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

        return await ServerOperationScopeManager.Instance.RunWithAuthority(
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
                score.Status = newStatus;
                score.ClaimToken = null;
                score.ErrorCode = exhausted ? 'LEASE_EXPIRED_EXHAUSTED' : 'LEASE_RECONCILED';
                const existingCfg = score.ConfigurationObject ?? { schemaVersion: SCORE_CONFIG_SCHEMA_VERSION };
                score.ConfigurationObject = {
                    ...existingCfg,
                    reconciliation: {
                        ambiguousDispatch: true,
                        reconciledBy: options?.ReconciledBy ?? 'AIExperimentScoringService',
                        reconciledAt: now.toISOString(),
                    },
                };

                if (!(await score.Save())) {
                    throw new Error(`Failed to reconcile score '${scoreId}': ${score.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
                return { Reconciled: true, ScoreID: score.ID, NewStatus: newStatus };
            },
        );
    }

    /**
     * End-to-end WorkQueue execution for a single `(ObservationID, SplitTestGoalID)` score item:
     * enqueue (idempotent) → `ClaimToken`-fenced claim → evaluate → `ClaimToken`-fenced write.
     */
    public async ProcessScoreWorkItem(
        provider: IMetadataProvider,
        callerUser: UserInfo,
        payload: AIExperimentScoreMessagePayload,
    ): Promise<{ Handled: boolean; ScoreID?: string; Status?: MJSplitTestRunScoreEntity['Status']; SkippedReason?: string }> {
        const enqueue = await this.EnqueueScore(provider, callerUser, payload.ObservationID, payload.SplitTestGoalID, payload.ScorerHash);
        const scoreId = enqueue.ScoreID;
        if (!scoreId) {
            return { Handled: false, SkippedReason: enqueue.Reason ?? 'EnqueueSkipped' };
        }

        const claim = await this.ClaimScore(provider, callerUser, scoreId);
        if (!claim.Claimed || !claim.ClaimToken) {
            return { Handled: false, ScoreID: scoreId, SkippedReason: claim.Reason ?? 'ClaimSkipped' };
        }

        const writeUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, callerUser);
        const obs = await this.loadObservation(provider, writeUser, payload.ObservationID);
        const goal = await this.loadGoal(provider, writeUser, payload.SplitTestGoalID);
        const goalConfig = parseGoalConfig(goal?.Configuration);
        if (!obs || !goal || !goalConfig || !IsAIManagedGoalConfig(goalConfig)) {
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
            await this.RefreshCanarySnapshots(provider, writeUser, obs.SplitTestID);
        }

        return { Handled: true, ScoreID: scoreId, Status: recorded.Status };
    }

    /**
     * Computes and persists `EvaluatedDenominator` snapshots strictly for AI-managed goals
     * on a canary split test. Human-managed goals are strictly skipped (zero-overwrite protection).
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
                    Fields: ['ID', 'SplitTestVariantID', 'IsPrimarySubjectObservation', 'Status', 'SamplingDisposition', 'DurationMS', 'CostUSD', 'ExposedAt'],
                    IgnoreMaxRows: true,
                    ResultType: 'simple',
                    BypassCache: true,
                },
            ],
            writeUser,
        );

        if (!testRes.Success || !testRes.Results || testRes.Results.length === 0) {
            throw new Error(`Split test '${splitTestId}' was not found for snapshot refresh.`);
        }
        const splitTestRow = testRes.Results[0] as unknown as Pick<MJSplitTestEntity, 'ID' | 'ConfidenceThreshold'>;
        const variants = (variantsRes.Results ?? []) as unknown as MJSplitTestVariantEntity[];
        const goals = (goalsRes.Results ?? []) as unknown as GoalRow[];
        const observations = (obsRes.Results ?? []) as unknown as ObservationTelemetryRow[];

        const managedGoals = goals.filter((g) => IsAIManagedGoalConfig(parseGoalConfig(g.Configuration)));
        const skippedHumanGoals = goals.length - managedGoals.length;

        const obsByVariant = GroupByUUID(observations, (o) => o.SplitTestVariantID);
        const obsIds = observations.map((o) => o.ID);
        const scores = await this.loadScoresForObservations(rv, writeUser, obsIds);
        const scoredIds = scores.filter((s) => s.Status === 'Scored').map((s) => s.ID);
        const frozenHash = ComputeFrozenScoreCohortHash(scoredIds);

        const srmObserved = variants.filter((v) => !v.IsHoldout).map((v) => (obsByVariant.Get(v.ID) ?? []).length);
        const srmWeights = variants.filter((v) => !v.IsHoldout).map((v) => v.TrafficWeight);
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
                    const goalScores = scoresByGoal.Get(goal.ID) ?? [];
                    const scoredByObs = new Map<string, ScoreSummaryRow>();
                    for (const sc of goalScores) {
                        if (sc.Status === 'Scored') {
                            scoredByObs.set(sc.ObservationID.toLowerCase(), sc);
                        }
                    }

                    const metricInputs = variants.map((variant) => {
                        const vObs = obsByVariant.Get(variant.ID) ?? [];
                        const exposedCount = vObs.filter((o) => o.ExposedAt !== null).length;
                        let evaluatedCount = 0;
                        let conversionsCount = 0;
                        let valueSum = 0;
                        for (const o of vObs) {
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
                            AssignedCount: vObs.length,
                            ExposedCount: exposedCount,
                            EvaluatedDenominator: evaluatedCount,
                            ConversionsCount: conversionsCount,
                            ValueSum: RoundToSixDecimals(valueSum),
                        };
                    });

                    const detailed = ComputeGoalStatisticsDetailed(metricInputs, {
                        Direction: goal.Direction,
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
        scorerHash: string,
    ): Promise<{ ID: string } | null> {
        const rv = new RunView(asRunViewProvider(provider));
        const res = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Split Test Run Scores',
                ExtraFilter: `ObservationID='${EscapeSQLString(observationId)}' AND SplitTestGoalID='${EscapeSQLString(goalId)}' AND ScorerHash='${EscapeSQLString(scorerHash)}'`,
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
        return res.Results[0];
    }

    private async loadScoresForObservations(
        rv: RunView,
        user: UserInfo,
        obsIds: readonly string[],
    ): Promise<ScoreSummaryRow[]> {
        if (obsIds.length === 0) {
            return [];
        }
        const validIds = obsIds.filter((id) => IsValidUUID(id)).map((id) => `'${EscapeSQLString(id)}'`);
        if (validIds.length === 0) {
            return [];
        }
        const res = await rv.RunView<ScoreSummaryRow>(
            {
                EntityName: 'MJ: Split Test Run Scores',
                ExtraFilter: `ObservationID IN (${validIds.join(',')})`,
                Fields: ['ID', 'ObservationID', 'SplitTestGoalID', 'Status', 'Passed', 'Score', 'RawValue'],
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        if (!res.Success) {
            throw new Error(`Failed to load scores for snapshot refresh: ${res.ErrorMessage ?? 'unknown error'}`);
        }
        return res.Results ?? [];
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
            return Outcome.DeadLetter('Invalid ai.experiment.score payload: valid ObservationID and SplitTestGoalID UUIDs are required.');
        }
        try {
            const result = await AIExperimentScoringService.Instance.ProcessScoreWorkItem(
                this.Provider,
                this.ContextUser,
                parsed,
            );
            if (!result.Handled && result.SkippedReason === 'NotManagedGoal') {
                return Outcome.DeadLetter('Skipped human-managed goal (managed-goal zero-overwrite protection).');
            }
            return Outcome.Complete();
        } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            LogError(`AIExperimentScoringWorkHandler failed: ${reason}`, undefined, err);
            return context.Attempt < context.MaxAttempts ? Outcome.Retry(reason) : Outcome.DeadLetter(reason);
        }
    }
}

function parseScoreMessagePayload(raw: WorkJson): AIExperimentScoreMessagePayload | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }
    const obj = raw as Record<string, unknown>;
    const observationId = typeof obj['ObservationID'] === 'string' ? obj['ObservationID'] : '';
    const goalId = typeof obj['SplitTestGoalID'] === 'string' ? obj['SplitTestGoalID'] : '';
    if (!IsValidUUID(observationId) || !IsValidUUID(goalId)) {
        return null;
    }
    return {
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
