/**
 * @fileoverview 100% write-free `BaseRemotableOperation` returning live AI canary
 * health, `EvaluatedDenominator` vs `Full Cohort` statistical comparisons, pre-sampling
 * SRM diagnostics, WorkQueue lag, and losing runs eligible for promotion to `MJ: Tests`
 * (Contract B Slice B/S-3).
 *
 * Security invariants:
 * - ZERO database writes (`AuthorizedWriteEntities = []`, zero `RunWithAuthority`, zero `.Save()`).
 * - `DisallowMagicLinkScope` returns `true`.
 * - Explicit fail-closed `Authorize()` rejecting unauthenticated and magic-link callers.
 * - Fail-closed `GetScopeResourceIds()` returning `[]` when `SplitTestID` is missing or invalid.
 * - All reads execute as the caller's `UserInfo` (`ResultType: 'simple'` + explicit `Fields`)
 *   so entity permissions, RLS, and FLS are strictly respected.
 * - Zero hardcoded model names or vendor IDs.
 *
 * @module @memberjunction/server
 */

import { IsOwner } from '@memberjunction/actions-base';
import {
    BaseRemotableOperation,
    RemoteOperationError,
    RunView,
    type IMetadataProvider,
    type IRunViewProvider,
    type RemoteOpServerContext,
    type UserInfo,
} from '@memberjunction/core';
import type {
    MJSplitTestEntity,
    MJSplitTestEntity_ISplitTestConfiguration,
    MJSplitTestGoalEntity,
    MJSplitTestRunObservationEntity,
    MJSplitTestRunObservationEntity_ISplitTestRunObservationConfiguration,
    MJSplitTestRunScoreEntity,
    MJSplitTestVariantEntity,
} from '@memberjunction/core-entities';
import {
    EscapeSQLString,
    GroupByUUID,
    IsValidUUID,
    RegisterClass,
    SafeJSONParse,
} from '@memberjunction/global';
import {
    ComputeGoalStatisticsDetailed,
    ComputeSampleRatioMismatch,
    HashStringToSeed,
    IsAIManagedGoalConfigJSON,
    RoundToSixDecimals,
    type SampleRatioMismatchResult,
    type VariantGoalStatisticsOutput,
} from '@memberjunction/split-tests';

/** Canonical Remote Operation key for the read-only live AI canary report. */
export const TESTING_GET_CANARY_REPORT_KEY = 'Testing.GetCanaryReport' as const;

/** Required API-key scope for reading live AI canary reports (seeded `entity:read` scope). */
export const TESTING_CANARY_READ_SCOPE = 'entity:read' as const;

/** Default confidence level (95%) when a split test omits ConfidenceThreshold. */
const DEFAULT_CONFIDENCE_THRESHOLD = 0.95;
/** Default SRM significance threshold (p < 0.01). */
const DEFAULT_SRM_ALPHA = 0.01;
/** Default number of losing runs returned for UI promotion into `MJ: Tests`. */
const DEFAULT_MAX_LOSING_RUNS = 25;
/** Upper bound on caller-supplied `MaxLosingRuns` to prevent oversized wire payloads. */
const MAX_LOSING_RUNS_LIMIT = 100;
/** Cost normalization factor for Cost / 1k runs KPI display. */
const COST_PER_THOUSAND_RUNS = 1000;
/** Percentile rank for p50 latency summary. */
const P50_QUANTILE = 0.5;
/** Percentile rank for p95 latency summary. */
const P95_QUANTILE = 0.95;

/** Input payload for `Testing.GetCanaryReport`. */
export interface GetCanaryReportInput {
    SplitTestID: string;
    DenominatorPolicy?: 'Evaluated Only' | 'Full Cohort';
    MaxLosingRuns?: number;
}

/** Per-variant telemetry summary returned in `Testing.GetCanaryReport`. */
export interface CanaryReportVariantSummary {
    VariantID: string;
    VariantKey: string;
    Name: string;
    IsControl: boolean;
    IsHoldout: boolean;
    TrafficWeight: number;
    AssignedCount: number;
    ExposedCount: number;
    EvaluatedDenominator: number;
    FailedCount: number;
    ErrorRatePct: number;
    P50LatencyMS: number | null;
    P95LatencyMS: number | null;
    MeanCostUSD: number | null;
    CostPer1kUSD: number | null;
}

/** Per-goal statistical comparison under both `Evaluated Only` and `Full Cohort` policies. */
export interface CanaryReportGoalComparison {
    GoalID: string;
    GoalName: string;
    GoalRole: MJSplitTestGoalEntity['GoalRole'];
    Direction: MJSplitTestGoalEntity['Direction'];
    IsAIManaged: boolean;
    EvaluatedStats: VariantGoalStatisticsOutput[];
    FullCohortStats: VariantGoalStatisticsOutput[];
}

/** WorkQueue scoring lag breakdown for a live AI canary. */
export interface CanaryWorkQueueLag {
    PendingCount: number;
    RunningCount: number;
    ScoredCount: number;
    FailedCount: number;
    UnavailableCount: number;
    ExcludedCount: number;
}

/** Losing live observation eligible for operator promotion into `MJ: Tests`. */
export interface CanaryLosingRunItem {
    ObservationID: string;
    AgentRunID: string | null;
    PromptRunID: string | null;
    VariantID: string;
    VariantKey: string;
    GoalID: string | null;
    Score: number | null;
    Passed: boolean | null;
    Status: MJSplitTestRunObservationEntity['Status'];
    ErrorCode: string | null;
    CompletedAt: string | null;
    Summary: string;
}

/** Strongly-typed output returned by `Testing.GetCanaryReport` (strictly read-only). */
export interface CanaryReportOutput {
    SplitTestID: string;
    Name: string;
    Slug: string;
    Status: MJSplitTestEntity['Status'];
    TargetType: 'Prompt' | 'Agent';
    TargetID: string;
    EligibilitySuiteRunID: string;
    StickinessScope: 'User' | 'Conversation' | 'Run';
    SampleRatePct: number;
    KillReason: string | null;
    StartedAt: string | null;
    EndedAt: string | null;
    ConfidenceThreshold: number;
    MinSampleSizePerVariant: number;
    DenominatorPolicy: 'Evaluated Only' | 'Full Cohort';
    ExcludedSharedConversationCount: number;
    SRM: SampleRatioMismatchResult;
    WorkQueueLag: CanaryWorkQueueLag;
    Variants: CanaryReportVariantSummary[];
    Goals: CanaryReportGoalComparison[];
    LosingRuns: CanaryLosingRunItem[];
    LatestSnapshotAt: string | null;
}

interface ReportSplitTestRow {
    ID: string;
    Name: string;
    Slug: string;
    Status: MJSplitTestEntity['Status'];
    KillReason: string | null;
    StartedAt: Date | string | null;
    EndedAt: Date | string | null;
    ConfidenceThreshold: number;
    MinSampleSizePerVariant: number;
    Configuration: string | null;
}

interface ReportVariantRow {
    ID: string;
    VariantKey: string;
    Name: string;
    IsControl: boolean;
    IsHoldout: boolean;
    TrafficWeight: number;
}

interface ReportGoalRow {
    ID: string;
    Name: string;
    GoalRole: MJSplitTestGoalEntity['GoalRole'];
    Direction: MJSplitTestGoalEntity['Direction'];
    Configuration: string | null;
}

interface ReportObservationRow {
    ID: string;
    SplitTestVariantID: string;
    AgentRunID: string | null;
    PromptRunID: string | null;
    SamplingDisposition: MJSplitTestRunObservationEntity['SamplingDisposition'];
    Status: MJSplitTestRunObservationEntity['Status'];
    ExposedAt: Date | string | null;
    CompletedAt: Date | string | null;
    DurationMS: number | null;
    CostUSD: number | null;
    ErrorCode: string | null;
    Configuration: string | null;
}

interface ReportScoreRow {
    ID: string;
    ObservationID: string;
    SplitTestGoalID: string;
    Status: MJSplitTestRunScoreEntity['Status'];
    Passed: boolean | null;
    Score: number | null;
}

interface ReportSnapshotRow {
    SnapshotAt: Date | string | null;
}

function asRunViewProvider(provider: IMetadataProvider): IRunViewProvider {
    if ('RunView' in provider && typeof (provider as { RunView?: () => void }).RunView === 'function') {
        return provider as IMetadataProvider & IRunViewProvider;
    }
    throw new RemoteOperationError('NO_PROVIDER', 'A RunView-capable metadata provider is required.');
}

function toIsoStringOrNull(value: Date | string | null | undefined): string | null {
    if (!value) {
        return null;
    }
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value.toISOString();
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function computeQuantile(values: readonly number[], quantile: number): number | null {
    if (values.length === 0) {
        return null;
    }
    const sorted = [...values].sort((a, b) => a - b);
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(quantile * sorted.length) - 1));
    return sorted[index];
}

function parseSplitTestConfig(raw: string | null | undefined): MJSplitTestEntity_ISplitTestConfiguration | null {
    if (!raw || raw.trim().length === 0) {
        return null;
    }
    const parsed = SafeJSONParse<MJSplitTestEntity_ISplitTestConfiguration>(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
    }
    return parsed;
}

function isSharedConversationExcluded(rawConfig: string | null | undefined): boolean {
    if (!rawConfig || rawConfig.trim().length === 0) {
        return false;
    }
    const parsed = SafeJSONParse<MJSplitTestRunObservationEntity_ISplitTestRunObservationConfiguration>(rawConfig);
    return parsed?.routing?.originExcludedReason === 'SharedConversationExcluded';
}

function assertCallerCanReadSplitTests(provider: IMetadataProvider, user: UserInfo): void {
    if (IsOwner(user)) {
        return;
    }
    const splitTestEntity = provider.EntityByName('MJ: Split Tests');
    if (!splitTestEntity) {
        throw new RemoteOperationError('FORBIDDEN', 'MJ: Split Tests metadata is unavailable for authorization.');
    }
    const permissions = splitTestEntity.GetUserPermisions(user);
    if (!permissions.CanRead) {
        throw new RemoteOperationError('FORBIDDEN', 'Caller lacks read permission on MJ: Split Tests.');
    }
}

function buildWorkQueueLag(scores: readonly ReportScoreRow[]): CanaryWorkQueueLag {
    const lag: CanaryWorkQueueLag = {
        PendingCount: 0,
        RunningCount: 0,
        ScoredCount: 0,
        FailedCount: 0,
        UnavailableCount: 0,
        ExcludedCount: 0,
    };
    for (const s of scores) {
        switch (s.Status) {
            case 'Pending':
                lag.PendingCount += 1;
                break;
            case 'Running':
                lag.RunningCount += 1;
                break;
            case 'Scored':
                lag.ScoredCount += 1;
                break;
            case 'Failed':
                lag.FailedCount += 1;
                break;
            case 'Unavailable':
                lag.UnavailableCount += 1;
                break;
            case 'Excluded':
                lag.ExcludedCount += 1;
                break;
        }
    }
    return lag;
}

function buildVariantSummaries(
    variants: readonly ReportVariantRow[],
    obsByVariant: ReturnType<typeof GroupByUUID<ReportObservationRow>>,
    scoredObsIds: ReadonlySet<string>,
): CanaryReportVariantSummary[] {
    return variants.map((variant) => {
        const list = obsByVariant.Get(variant.ID) ?? [];
        const exposedCount = list.filter((o) => o.ExposedAt !== null).length;
        const evaluatedCount = list.filter((o) => scoredObsIds.has(o.ID.toLowerCase())).length;
        const failedCount = list.filter((o) => o.Status === 'Failed').length;
        const durations = list.map((o) => o.DurationMS).filter((d): d is number => d !== null && Number.isFinite(d));
        const costs = list.map((o) => o.CostUSD).filter((c): c is number => c !== null && Number.isFinite(c));
        const meanCost = costs.length > 0 ? costs.reduce((sum, c) => sum + c, 0) / costs.length : null;
        return {
            VariantID: variant.ID,
            VariantKey: variant.VariantKey,
            Name: variant.Name,
            IsControl: variant.IsControl,
            IsHoldout: variant.IsHoldout,
            TrafficWeight: variant.TrafficWeight,
            AssignedCount: list.length,
            ExposedCount: exposedCount,
            EvaluatedDenominator: evaluatedCount,
            FailedCount: failedCount,
            ErrorRatePct: list.length > 0 ? RoundToSixDecimals((failedCount / list.length) * 100) : 0,
            P50LatencyMS: computeQuantile(durations, P50_QUANTILE),
            P95LatencyMS: computeQuantile(durations, P95_QUANTILE),
            MeanCostUSD: meanCost !== null ? RoundToSixDecimals(meanCost) : null,
            CostPer1kUSD: meanCost !== null ? RoundToSixDecimals(meanCost * COST_PER_THOUSAND_RUNS) : null,
        };
    });
}

function buildGoalComparisons(
    splitTestId: string,
    confidenceThreshold: number,
    variants: readonly ReportVariantRow[],
    goals: readonly ReportGoalRow[],
    obsByVariant: ReturnType<typeof GroupByUUID<ReportObservationRow>>,
    scores: readonly ReportScoreRow[],
): CanaryReportGoalComparison[] {
    const scoresByGoal = GroupByUUID(scores, (s) => s.SplitTestGoalID);
    return goals.map((goal) => {
        const goalScores = scoresByGoal.Get(goal.ID) ?? [];
        const scoredByObs = new Map<string, ReportScoreRow>();
        for (const sc of goalScores) {
            if (sc.Status === 'Scored') {
                scoredByObs.set(sc.ObservationID.toLowerCase(), sc);
            }
        }
        const evaluatedInputs = variants.map((variant) => {
            const vObs = obsByVariant.Get(variant.ID) ?? [];
            let evaluatedCount = 0;
            let conversionsCount = 0;
            let valueSum = 0;
            for (const obs of vObs) {
                const sc = scoredByObs.get(obs.ID.toLowerCase());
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
                ExposedCount: vObs.filter((o) => o.ExposedAt !== null).length,
                EvaluatedDenominator: evaluatedCount,
                ConversionsCount: conversionsCount,
                ValueSum: RoundToSixDecimals(valueSum),
            };
        });
        const fullInputs = evaluatedInputs.map(({ EvaluatedDenominator: _ignored, ...rest }) => rest);
        const statsOptions = {
            Direction: goal.Direction,
            CredibleLevel: confidenceThreshold,
            Seed: HashStringToSeed(`${splitTestId}:${goal.ID}`),
        };
        return {
            GoalID: goal.ID,
            GoalName: goal.Name,
            GoalRole: goal.GoalRole,
            Direction: goal.Direction,
            IsAIManaged: IsAIManagedGoalConfigJSON(goal.Configuration),
            EvaluatedStats: ComputeGoalStatisticsDetailed(evaluatedInputs, statsOptions).Variants,
            FullCohortStats: ComputeGoalStatisticsDetailed(fullInputs, statsOptions).Variants,
        };
    });
}

function buildLosingRuns(
    variants: readonly ReportVariantRow[],
    observations: readonly ReportObservationRow[],
    scores: readonly ReportScoreRow[],
    maxRows: number,
): CanaryLosingRunItem[] {
    const variantKeyById = new Map<string, string>();
    for (const v of variants) {
        variantKeyById.set(v.ID.toLowerCase(), v.VariantKey);
    }
    const worstScoreByObs = new Map<string, ReportScoreRow>();
    for (const sc of scores) {
        if (sc.Status !== 'Scored') {
            continue;
        }
        const key = sc.ObservationID.toLowerCase();
        const prev = worstScoreByObs.get(key);
        if (!prev || (sc.Passed === false && prev.Passed !== false) || (sc.Score ?? 1) < (prev.Score ?? 1)) {
            worstScoreByObs.set(key, sc);
        }
    }

    const losing: CanaryLosingRunItem[] = [];
    for (const obs of observations) {
        const sc = worstScoreByObs.get(obs.ID.toLowerCase());
        const isFailure = obs.Status === 'Failed' || sc?.Passed === false;
        if (!isFailure) {
            continue;
        }
        const summary = obs.ErrorCode
            ? `Execution failed (${obs.ErrorCode})`
            : sc?.Score !== null && sc?.Score !== undefined
              ? `Scored ${sc.Score.toFixed(2)} (did not meet pass threshold)`
              : 'Observed canary failure';
        losing.push({
            ObservationID: obs.ID,
            AgentRunID: obs.AgentRunID,
            PromptRunID: obs.PromptRunID,
            VariantID: obs.SplitTestVariantID,
            VariantKey: variantKeyById.get(obs.SplitTestVariantID.toLowerCase()) ?? obs.SplitTestVariantID,
            GoalID: sc?.SplitTestGoalID ?? null,
            Score: sc?.Score ?? null,
            Passed: sc?.Passed ?? null,
            Status: obs.Status,
            ErrorCode: obs.ErrorCode,
            CompletedAt: toIsoStringOrNull(obs.CompletedAt),
            Summary: summary,
        });
        if (losing.length >= maxRows) {
            break;
        }
    }
    return losing;
}

/**
 * `Testing.GetCanaryReport` — strictly read-only remote operation returning live canary
 * health, `EvaluatedDenominator` statistics, SRM diagnostics, WorkQueue lag, and losing runs.
 */
@RegisterClass(BaseRemotableOperation, TESTING_GET_CANARY_REPORT_KEY)
export class TestingGetCanaryReportOperation extends BaseRemotableOperation<
    GetCanaryReportInput,
    CanaryReportOutput
> {
    public readonly OperationKey = TESTING_GET_CANARY_REPORT_KEY;
    public readonly RequiredScope = TESTING_CANARY_READ_SCOPE;
    public readonly AuthorizedWriteEntities: readonly string[] = [];
    public readonly ExposeAsAgentTool = false;
    public readonly ExposeAsMCPTool = false;

    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    public override GetScopeResourceIds(input: GetCanaryReportInput): string[] {
        const splitTestId = input?.SplitTestID?.trim();
        if (!splitTestId || !IsValidUUID(splitTestId)) {
            return [];
        }
        return [splitTestId];
    }

    protected override async Authorize(
        _input: GetCanaryReportInput,
        user: UserInfo,
        _context?: RemoteOpServerContext,
    ): Promise<boolean> {
        if (!user?.ID) {
            throw new RemoteOperationError('FORBIDDEN', 'Authentication is required to read canary reports.');
        }
        if (user.IsMagicLinkAnonymous || user.MagicLinkScope) {
            throw new RemoteOperationError('FORBIDDEN', 'Magic-link callers cannot access live AI canary reports.');
        }
        return true;
    }

    protected override async InternalExecute(
        input: GetCanaryReportInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<CanaryReportOutput> {
        if (!input || !IsValidUUID(input.SplitTestID)) {
            throw new RemoteOperationError('INVALID_INPUT', 'A valid SplitTestID UUID is required.');
        }
        assertCallerCanReadSplitTests(provider, user);

        const rv = new RunView(asRunViewProvider(provider));
        const escapedId = EscapeSQLString(input.SplitTestID);

        const [testRes, variantsRes, goalsRes, obsRes, snapRes] = await rv.RunViews<Record<string, unknown>>(
            [
                {
                    EntityName: 'MJ: Split Tests',
                    ExtraFilter: `ID='${escapedId}'`,
                    Fields: ['ID', 'Name', 'Slug', 'Status', 'KillReason', 'StartedAt', 'EndedAt', 'ConfidenceThreshold', 'MinSampleSizePerVariant', 'Configuration'],
                    MaxRows: 1,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                {
                    EntityName: 'MJ: Split Test Variants',
                    ExtraFilter: `SplitTestID='${escapedId}'`,
                    OrderBy: 'VariantKey ASC',
                    Fields: ['ID', 'VariantKey', 'Name', 'IsControl', 'IsHoldout', 'TrafficWeight'],
                    IgnoreMaxRows: true,
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Split Test Goals',
                    ExtraFilter: `SplitTestID='${escapedId}'`,
                    OrderBy: 'Name ASC',
                    Fields: ['ID', 'Name', 'GoalRole', 'Direction', 'Configuration'],
                    IgnoreMaxRows: true,
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Split Test Run Observations',
                    ExtraFilter: `SplitTestID='${escapedId}'`,
                    Fields: ['ID', 'SplitTestVariantID', 'AgentRunID', 'PromptRunID', 'SamplingDisposition', 'Status', 'ExposedAt', 'CompletedAt', 'DurationMS', 'CostUSD', 'ErrorCode', 'Configuration'],
                    IgnoreMaxRows: true,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                {
                    EntityName: 'MJ: Split Test Snapshots',
                    ExtraFilter: `SplitTestID='${escapedId}'`,
                    OrderBy: 'SnapshotAt DESC',
                    Fields: ['SnapshotAt'],
                    MaxRows: 1,
                    ResultType: 'simple',
                    BypassCache: true,
                },
            ],
            user,
        );

        if (!testRes.Success) {
            throw new RemoteOperationError('QUERY_FAILED', testRes.ErrorMessage ?? 'Failed to read split test.');
        }
        if (!testRes.Results || testRes.Results.length === 0) {
            throw new RemoteOperationError('NOT_FOUND', `Split test '${input.SplitTestID}' was not found.`);
        }

        const splitTest = testRes.Results[0] as unknown as ReportSplitTestRow;
        const aiConfig = parseSplitTestConfig(splitTest.Configuration)?.aiExperiment;
        if (!aiConfig) {
            throw new RemoteOperationError(
                'NOT_AI_CANARY',
                `Split test '${input.SplitTestID}' is not an AI-canary experiment.`,
            );
        }

        const variants = (variantsRes.Results ?? []) as unknown as ReportVariantRow[];
        const goals = (goalsRes.Results ?? []) as unknown as ReportGoalRow[];
        const allObservations = (obsRes.Results ?? []) as unknown as ReportObservationRow[];
        const snapshots = (snapRes.Results ?? []) as unknown as ReportSnapshotRow[];

        const includedObservations = allObservations.filter((o) => o.SamplingDisposition !== 'Excluded');
        const excludedSharedCount = allObservations.filter(
            (o) => o.SamplingDisposition === 'Excluded' && isSharedConversationExcluded(o.Configuration),
        ).length;

        const scores = await this.loadScores(rv, user, includedObservations.map((o) => o.ID));
        const obsByVariant = GroupByUUID(includedObservations, (o) => o.SplitTestVariantID);
        const scoredObsIds = new Set(scores.filter((s) => s.Status === 'Scored').map((s) => s.ObservationID.toLowerCase()));

        const nonHoldoutVariants = variants.filter((v) => !v.IsHoldout);
        const srm = ComputeSampleRatioMismatch(
            nonHoldoutVariants.map((v) => (obsByVariant.Get(v.ID) ?? []).length),
            nonHoldoutVariants.map((v) => v.TrafficWeight),
            DEFAULT_SRM_ALPHA,
        );

        const maxLosing = Math.min(
            MAX_LOSING_RUNS_LIMIT,
            Math.max(1, Math.floor(input.MaxLosingRuns ?? DEFAULT_MAX_LOSING_RUNS)),
        );
        const confidenceThreshold = splitTest.ConfidenceThreshold || DEFAULT_CONFIDENCE_THRESHOLD;

        return {
            SplitTestID: splitTest.ID,
            Name: splitTest.Name,
            Slug: splitTest.Slug,
            Status: splitTest.Status,
            TargetType: aiConfig.targetType,
            TargetID: aiConfig.targetId,
            EligibilitySuiteRunID: aiConfig.eligibilitySuiteRunId,
            StickinessScope: aiConfig.stickinessScope,
            SampleRatePct: aiConfig.sampleRatePct,
            KillReason: splitTest.KillReason,
            StartedAt: toIsoStringOrNull(splitTest.StartedAt),
            EndedAt: toIsoStringOrNull(splitTest.EndedAt),
            ConfidenceThreshold: confidenceThreshold,
            MinSampleSizePerVariant: splitTest.MinSampleSizePerVariant,
            DenominatorPolicy: input.DenominatorPolicy ?? 'Evaluated Only',
            ExcludedSharedConversationCount: excludedSharedCount,
            SRM: srm,
            WorkQueueLag: buildWorkQueueLag(scores),
            Variants: buildVariantSummaries(variants, obsByVariant, scoredObsIds),
            Goals: buildGoalComparisons(splitTest.ID, confidenceThreshold, variants, goals, obsByVariant, scores),
            LosingRuns: buildLosingRuns(variants, includedObservations, scores, maxLosing),
            LatestSnapshotAt: snapshots.length > 0 ? toIsoStringOrNull(snapshots[0].SnapshotAt) : null,
        };
    }

    private async loadScores(
        rv: RunView,
        user: UserInfo,
        observationIds: readonly string[],
    ): Promise<ReportScoreRow[]> {
        const validIds = observationIds.filter((id) => IsValidUUID(id)).map((id) => `'${EscapeSQLString(id)}'`);
        if (validIds.length === 0) {
            return [];
        }
        const res = await rv.RunView<ReportScoreRow>(
            {
                EntityName: 'MJ: Split Test Run Scores',
                ExtraFilter: `ObservationID IN (${validIds.join(',')})`,
                Fields: ['ID', 'ObservationID', 'SplitTestGoalID', 'Status', 'Passed', 'Score'],
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        if (!res.Success) {
            throw new RemoteOperationError('QUERY_FAILED', res.ErrorMessage ?? 'Failed to read canary run scores.');
        }
        return res.Results ?? [];
    }
}

/** Ensures `Testing.GetCanaryReport` decorator is evaluated. */
export function LoadGetCanaryReportOperation(): void {
    void TestingGetCanaryReportOperation;
}
