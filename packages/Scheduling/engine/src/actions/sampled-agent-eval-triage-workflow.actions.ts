/**
 * @fileoverview First-class MJ Flow workflow step actions and orchestrator entrypoint for
 * **Catalog Item C7: Sampled Agent Eval and Regression Triage**
 * (`Testing.SampledEvalTriageWorkflow` ->
 * `'Testing: Sampled Agent Eval and Regression Triage Workflow'`).
 *
 * Replaces the monolithic scheduled sweep with an inspectable, Studio-customizable MJ Flow
 * (Sampled Eval Run -> Drift & Critical Gate Regression Detection -> Conditional Triage & Ops
 * Notification -> Finalize) while keeping ALL deterministic sampling (`ProductionSamplingJob`),
 * rubric scoring (`ProviderRubricEngine`), and drift math (`DriftSeries`, `PeriodMeans`,
 * `DriftDeltas`) strictly compiled in `@memberjunction/rubrics`.
 *
 * Zero agent run conversation payloads or user PII enter Flow payloads or action logs; every
 * step emits only aggregate counts and score deltas.
 *
 * @module @memberjunction/scheduling-engine
 */

import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import {
    ExecuteConfiguredFlowWorkflow,
    type ConfiguredFlowAgentRunner,
    type ExecuteConfiguredFlowWorkflowResult,
} from '@memberjunction/ai-agents';
import { DatabaseProviderBase, IMetadataProvider, LogError, LogStatus, RunView, UserInfo } from '@memberjunction/core';
import {
    MJAIAgentRunEntity,
    MJRubricEvaluationEntity,
    MJRubricEvaluationScoreEntity,
    MJRubricVersionEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, RegisterClass } from '@memberjunction/global';
import {
    DriftDeltas,
    DriftSeries,
    PeriodMeans,
    ProductionSamplingJob,
    ProductionSamplingLoader,
    ProviderProductionCatalog,
    ProviderRubricEngine,
} from '@memberjunction/rubrics';

/** Global `MJ: Application Settings.Name` pointing sampled agent eval & regression triage at a Flow workflow. */
export const SAMPLED_EVAL_TRIAGE_WORKFLOW_SETTING_NAME = 'Testing.SampledEvalTriageWorkflow';

/** Canonical shipped Flow workflow agent name used when `Testing.SampledEvalTriageWorkflow` is unset or blank. */
export const DEFAULT_SAMPLED_EVAL_TRIAGE_WORKFLOW_NAME = 'Testing: Sampled Agent Eval and Regression Triage Workflow';

/** Default score-drop threshold (5 percentage points on normalized 0..1 scale) triggering regression triage. */
export const DEFAULT_REGRESSION_THRESHOLD_DROP = 0.05; // C7 policy: >5% mean normalized rubric score drop triggers regression triage

/** Default comparison window in days (7-day current period vs preceding 7-day baseline). */
export const DEFAULT_DRIFT_WINDOW_DAYS = 7; // Matches SAMPLING_WINDOW_MS 7-day evaluation cadence

/** Default per-cycle sampled evaluation volume cap matching @memberjunction/rubrics SAMPLING_VOLUME_CAP. */
export const DEFAULT_SAMPLING_VOLUME_CAP = 100; // Matches @memberjunction/rubrics SAMPLING_VOLUME_CAP default

const DAY_MS = 24 * 60 * 60 * 1000; // Milliseconds per calendar day
const DRIFT_QUERY_BATCH_SIZE = 200; // Parameter-count safety batch size for IN-list queries across MSSQL & PostgreSQL

/** Canonical action driver names for the Sampled Agent Eval and Regression Triage Flow steps. */
export const SAMPLED_EVAL_TRIAGE_ACTION_NAMES = {
    RunWorkflow: 'Testing: Run Sampled Eval Triage Workflow',
    RunSampledEvals: 'Testing: Run Sampled Agent Rubric Evals',
    DetectRegression: 'Testing: Detect Eval Regression and Drift',
    TriageRegression: 'Testing: Triage Eval Regression and Notify',
    FinalizeCycle: 'Testing: Finalize Eval Triage Cycle',
} as const;

/** Non-PII typed payload flowing through `Testing: Sampled Agent Eval and Regression Triage Workflow`. */
export interface SampledEvalTriageWorkflowPayload extends Record<string, unknown> {
    RegressionThresholdDrop?: number;
    WindowDays?: number;
    VolumeCap?: number;
    DryRun?: boolean;
    // Step 1 outputs
    SamplingCompleted?: boolean;
    SamplingBlocked?: boolean;
    EvaluatedCount?: number;
    SamplingFailureCount?: number;
    // Step 2 outputs
    DriftCheckCompleted?: boolean;
    DriftCheckBlocked?: boolean;
    AlertCount?: number;
    CriticalGateFailureCount?: number;
    MaxScoreDrop?: number;
    RegressionDetected?: boolean;
    // Step 3 outputs
    TriageCompleted?: boolean;
    TriageBlocked?: boolean;
    TriagePartialFailure?: boolean;
    AlertsDispatchedCount?: number;
    // Step 4 outputs
    EvalTriageFinalized?: boolean;
    OverallSuccess?: boolean;
}

/** Input accepted by {@link RunSampledAgentEvalTriageWorkflow}. */
export interface RunSampledAgentEvalTriageWorkflowInput {
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
    Payload?: SampledEvalTriageWorkflowPayload;
    ApplicationID?: string | null;
    ExplicitSettingValue?: string | null;
    AbortSignal?: AbortSignal;
    RunAgent?: ConfiguredFlowAgentRunner<SampledEvalTriageWorkflowPayload>;
    OnUnseededFallback?: () => Promise<SampledEvalTriageWorkflowPayload>;
}

/** Outcome returned by {@link TestingRunSampledAgentRubricEvalsAction.RunSampledEvals}. */
export interface SampledEvalRunOutcome {
    Success: boolean;
    Blocked: boolean;
    EvaluatedCount: number;
    SamplingFailureCount: number;
    Message: string;
    ResultCode: string;
}

/** Outcome returned by {@link TestingDetectEvalRegressionAction.DetectRegression}. */
export interface DetectRegressionOutcome {
    Success: boolean;
    Blocked: boolean;
    AlertCount: number;
    CriticalGateFailureCount: number;
    MaxScoreDrop: number;
    RegressionDetected: boolean;
    Message: string;
    ResultCode: string;
}

/** Outcome returned by {@link TestingTriageEvalRegressionAction.TriageAndNotify}. */
export interface TriageRegressionOutcome {
    Success: boolean;
    Blocked: boolean;
    PartialFailure: boolean;
    AlertsDispatchedCount: number;
    Message: string;
    ResultCode: string;
}

// ── Shared Helpers ──────────────────────────────────────────────────────────────────────────

function getParam(params: RunActionParams, name: string): ActionParam | undefined {
    const lower = name.toLowerCase();
    return params.Params?.find((p) => p.Name.trim().toLowerCase() === lower);
}

function getBooleanParam(params: RunActionParams, name: string, defaultValue: boolean): boolean {
    const raw = getParam(params, name)?.Value;
    if (raw == null) return defaultValue;
    if (typeof raw === 'boolean') return raw;
    if (typeof raw === 'number') return raw !== 0;
    const lower = String(raw).trim().toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'yes') return true;
    if (lower === 'false' || lower === '0' || lower === 'no') return false;
    return defaultValue;
}

function getNumberParam(params: RunActionParams, name: string, defaultValue: number): number {
    const raw = getParam(params, name)?.Value;
    if (raw == null || raw === '') return defaultValue;
    const parsed = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(parsed) ? parsed : defaultValue;
}

function setOutputParam(params: RunActionParams, name: string, value: string | number | boolean): void {
    const existing = getParam(params, name);
    if (existing) {
        existing.Value = value;
    } else {
        params.Params.push({ Name: name, Value: value, Type: 'Output' });
    }
}

function resolveActionContext(
    params: RunActionParams,
    label: string,
): { readonly User: UserInfo; readonly Provider: IMetadataProvider } | { readonly ErrorResult: ActionResultSimple } {
    const user = params.ContextUser;
    const provider = params.Provider ?? user?.OwningProvider;
    if (!user || !provider) {
        return {
            ErrorResult: {
                Success: false,
                ResultCode: 'MISSING_CONTEXT',
                Message: `${label} requires an authenticated ContextUser with a metadata provider.`,
            },
        };
    }
    return { User: user, Provider: provider };
}

function clampDropThreshold(value: number): number {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
        return DEFAULT_REGRESSION_THRESHOLD_DROP;
    }
    return value;
}

function clampWindowDays(value: number): number {
    if (!Number.isFinite(value) || value < 1) {
        return DEFAULT_DRIFT_WINDOW_DAYS;
    }
    return Math.floor(value);
}

/**
 * Pure helper evaluating period-over-period rubric drift and critical gate failures using
 * compiled `@memberjunction/rubrics` `DriftSeries`, `PeriodMeans`, and `DriftDeltas`.
 */
export function ComputeEvalDriftSummary(input: {
    Scores: ReadonlyArray<{
        EvaluationID: string;
        CriterionID: string;
        CriterionKey?: string | null;
        NormalizedScore: number | null;
        IsComputed?: boolean;
        GateFailed: boolean;
    }>;
    Evaluations: ReadonlyArray<{
        ID: string;
        RubricVersionID: string;
        SubjectRecordID: string;
        AtISO: string;
    }>;
    Runs: ReadonlyArray<{ ID: string; AgentID: string }>;
    Versions: ReadonlyArray<{ ID: string; RubricID: string }>;
    CurrentStartISO: string;
    CurrentEndISO: string;
    PriorStartISO: string;
    ThresholdDrop: number;
}): {
    readonly AlertCount: number;
    readonly CriticalGateFailureCount: number;
    readonly MaxScoreDrop: number;
} {
    const series = DriftSeries({
        // Exclude computed group rollups from DriftSeries (preventing double-counting), while retaining
        // stable CriterionKey so new rubric versions do not reset the drift series.
        scores: input.Scores.filter(
            (s) => s.IsComputed !== true && typeof s.NormalizedScore === 'number' && Number.isFinite(s.NormalizedScore),
        ).map((s) => ({
            evaluationId: s.EvaluationID,
            criterionId: s.CriterionID,
            ...(s.CriterionKey ? { criterionKey: s.CriterionKey } : {}),
            normalizedScore: s.NormalizedScore as number,
        })),
        evaluations: input.Evaluations.map((e) => ({
            id: e.ID,
            rubricVersionId: e.RubricVersionID,
            subjectRecordId: e.SubjectRecordID,
            at: e.AtISO,
        })),
        runs: input.Runs.map((r) => ({ id: r.ID, agentId: r.AgentID })),
        versions: input.Versions.map((v) => ({ id: v.ID, rubricId: v.RubricID })),
    });

    const currentMeans = PeriodMeans(series, input.CurrentStartISO, input.CurrentEndISO);
    const priorMeans = PeriodMeans(series, input.PriorStartISO, input.CurrentStartISO);
    const deltas = DriftDeltas(currentMeans, priorMeans, input.ThresholdDrop);

    let alertCount = 0;
    let maxDrop = 0;
    for (const d of deltas) {
        if (d.alert) alertCount++;
        if (d.drop > maxDrop) maxDrop = d.drop;
    }

    const currentEvalIds = new Set(
        input.Evaluations
            .filter((e) => e.AtISO >= input.CurrentStartISO && e.AtISO < input.CurrentEndISO)
            .map((e) => e.ID.toLowerCase()),
    );
    let criticalGateFailureCount = 0;
    for (const s of input.Scores) {
        if (s.GateFailed && currentEvalIds.has(s.EvaluationID.toLowerCase())) {
            criticalGateFailureCount++;
        }
    }

    return {
        AlertCount: alertCount,
        CriticalGateFailureCount: criticalGateFailureCount,
        MaxScoreDrop: Number(maxDrop.toFixed(4)),
    };
}

// ── Public Workflow Orchestrator Helper ─────────────────────────────────────────────────────

/**
 * Resolves and executes the org-configured sampled agent eval & regression triage Flow workflow
 * (`Testing.SampledEvalTriageWorkflow` ->
 * `'Testing: Sampled Agent Eval and Regression Triage Workflow'`).
 */
export async function RunSampledAgentEvalTriageWorkflow(
    input: RunSampledAgentEvalTriageWorkflowInput,
): Promise<ExecuteConfiguredFlowWorkflowResult<SampledEvalTriageWorkflowPayload>> {
    const payload: SampledEvalTriageWorkflowPayload = {
        RegressionThresholdDrop: DEFAULT_REGRESSION_THRESHOLD_DROP,
        WindowDays: DEFAULT_DRIFT_WINDOW_DAYS,
        VolumeCap: DEFAULT_SAMPLING_VOLUME_CAP,
        DryRun: false,
        ...input.Payload,
    };

    return ExecuteConfiguredFlowWorkflow<SampledEvalTriageWorkflowPayload>({
        SettingName: SAMPLED_EVAL_TRIAGE_WORKFLOW_SETTING_NAME,
        DefaultWorkflowName: DEFAULT_SAMPLED_EVAL_TRIAGE_WORKFLOW_NAME,
        Provider: input.Provider,
        ContextUser: input.ContextUser,
        Payload: payload,
        ApplicationID: input.ApplicationID,
        ExplicitSettingValue: input.ExplicitSettingValue,
        AbortSignal: input.AbortSignal,
        RunAgent: input.RunAgent,
        OnUnseededFallback: input.OnUnseededFallback,
        TriggerSummary: 'Run sampled agent rubric evaluations and regression drift triage.',
    });
}

// ── Entrypoint Action ───────────────────────────────────────────────────────────────────────

/**
 * Top-level action entrypoint resolving `Testing.SampledEvalTriageWorkflow` and running the
 * configured Sampled Agent Eval and Regression Triage Flow workflow.
 */
@RegisterClass(BaseAction, SAMPLED_EVAL_TRIAGE_ACTION_NAMES.RunWorkflow, 1)
export class TestingRunSampledEvalTriageWorkflowAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, SAMPLED_EVAL_TRIAGE_ACTION_NAMES.RunWorkflow);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const execResult = await this.ExecuteWorkflow(
            ctx.Provider,
            ctx.User,
            {
                RegressionThresholdDrop: clampDropThreshold(
                    getNumberParam(params, 'RegressionThresholdDrop', DEFAULT_REGRESSION_THRESHOLD_DROP),
                ),
                WindowDays: clampWindowDays(getNumberParam(params, 'WindowDays', DEFAULT_DRIFT_WINDOW_DAYS)),
                VolumeCap: Math.max(0, Math.floor(getNumberParam(params, 'VolumeCap', DEFAULT_SAMPLING_VOLUME_CAP))),
                DryRun: getBooleanParam(params, 'DryRun', false),
            },
            params.AbortSignal,
        );

        const outPayload = execResult.Payload;
        const evaluatedCount = typeof outPayload?.EvaluatedCount === 'number' ? outPayload.EvaluatedCount : 0;
        const alertCount = typeof outPayload?.AlertCount === 'number' ? outPayload.AlertCount : 0;
        const regressionDetected = outPayload?.RegressionDetected === true;

        setOutputParam(params, 'EvaluatedCount', evaluatedCount);
        setOutputParam(params, 'AlertCount', alertCount);
        setOutputParam(params, 'RegressionDetected', regressionDetected);

        if (execResult.DisabledBySetting) {
            return {
                Success: true,
                ResultCode: 'DISABLED_BY_SETTING',
                Message: execResult.ErrorMessage ?? 'Sampled eval triage workflow is disabled via application setting.',
            };
        }
        if (execResult.IsMisconfigured) {
            return {
                Success: false,
                ResultCode: 'MISCONFIGURED_WORKFLOW',
                Message: execResult.ErrorMessage ?? 'Configured sampled eval triage workflow is missing or inactive.',
            };
        }
        if (!execResult.Success) {
            return {
                Success: false,
                ResultCode: execResult.ErrorCode ?? 'WORKFLOW_FAILED',
                Message: execResult.ErrorMessage ?? 'Sampled eval triage workflow failed.',
            };
        }

        const blockedStage =
            outPayload?.SamplingBlocked === true
                ? 'Run Sampled Agent Rubric Evals'
                : outPayload?.DriftCheckBlocked === true
                  ? 'Detect Regression and Drift'
                  : outPayload?.TriageBlocked === true
                    ? 'Triage Regression and Notify'
                    : null;
        if (blockedStage) {
            return {
                Success: false,
                ResultCode: 'WORKFLOW_BLOCKED',
                Message: `Sampled eval triage workflow halted at blocked stage '${blockedStage}'.`,
            };
        }

        const isCanonicalWorkflow =
            (execResult.WorkflowAgentName ?? '').trim().toLowerCase() ===
            DEFAULT_SAMPLED_EVAL_TRIAGE_WORKFLOW_NAME.toLowerCase();
        if (isCanonicalWorkflow && outPayload?.EvalTriageFinalized !== true) {
            return {
                Success: false,
                ResultCode: 'WORKFLOW_INCOMPLETE',
                Message: 'Canonical sampled eval triage workflow ended without finalizing.',
            };
        }

        const overallOk = outPayload?.OverallSuccess !== false;
        return {
            Success: overallOk,
            ResultCode: overallOk ? 'SUCCESS' : 'PARTIAL_FAILURE',
            Message: `Sampled eval triage completed (evaluated=${evaluatedCount}, alerts=${alertCount}, regressionDetected=${regressionDetected}).`,
        };
    }

    /** Overrideable hook allowing tests or host deployments to customize workflow dispatch. */
    protected async ExecuteWorkflow(
        provider: IMetadataProvider,
        contextUser: UserInfo,
        payload: SampledEvalTriageWorkflowPayload,
        abortSignal?: AbortSignal,
    ): Promise<ExecuteConfiguredFlowWorkflowResult<SampledEvalTriageWorkflowPayload>> {
        return RunSampledAgentEvalTriageWorkflow({
            Provider: provider,
            ContextUser: contextUser,
            Payload: payload,
            AbortSignal: abortSignal,
        });
    }
}

// ── Step 1: Run Sampled Agent Rubric Evals ──────────────────────────────────────────────────

/**
 * Step 1 of `Testing: Sampled Agent Eval and Regression Triage Workflow`.
 * Runs compiled `ProductionSamplingJob` over active `ProductionSampling` agent-rubric links.
 */
@RegisterClass(BaseAction, SAMPLED_EVAL_TRIAGE_ACTION_NAMES.RunSampledEvals, 1)
export class TestingRunSampledAgentRubricEvalsAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, SAMPLED_EVAL_TRIAGE_ACTION_NAMES.RunSampledEvals);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const volumeCap = Math.max(0, Math.floor(getNumberParam(params, 'VolumeCap', DEFAULT_SAMPLING_VOLUME_CAP)));
        const dryRun = getBooleanParam(params, 'DryRun', false);

        let outcome: SampledEvalRunOutcome;
        try {
            outcome = await this.RunSampledEvals(volumeCap, dryRun, ctx.User, ctx.Provider);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`[C7 SampledEvalTriage] RunSampledEvals threw: ${msg}`);
            outcome = {
                Success: false,
                Blocked: true,
                EvaluatedCount: 0,
                SamplingFailureCount: 0,
                Message: msg,
                ResultCode: 'SAMPLING_ERROR',
            };
        }

        setOutputParam(params, 'SamplingCompleted', outcome.Success && !outcome.Blocked);
        setOutputParam(params, 'SamplingBlocked', outcome.Blocked);
        setOutputParam(params, 'EvaluatedCount', outcome.EvaluatedCount);
        setOutputParam(params, 'SamplingFailureCount', outcome.SamplingFailureCount);

        return {
            Success: outcome.Success,
            ResultCode: outcome.ResultCode,
            Message: outcome.Message,
        };
    }

    /** Overrideable hook executing compiled `ProductionSamplingJob` (or planning-only when `dryRun=true`). */
    protected async RunSampledEvals(
        volumeCap: number,
        dryRun: boolean,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<SampledEvalRunOutcome> {
        if (!(provider instanceof DatabaseProviderBase)) {
            return {
                Success: false,
                Blocked: true,
                EvaluatedCount: 0,
                SamplingFailureCount: 0,
                Message: 'Sampled agent rubric evaluation requires a server-side DatabaseProviderBase provider.',
                ResultCode: 'MISSING_DATABASE_PROVIDER',
            };
        }

        const catalog = ProviderProductionCatalog(provider, user);
        if (dryRun) {
            const loader = ProductionSamplingLoader(catalog, { VolumeCap: volumeCap });
            const planned = (await loader.Load());
            const job = ProductionSamplingJob(catalog, { EvaluateRecord: async () => undefined }, { VolumeCap: volumeCap });
            const selected = job.Plan(planned).slice(0, volumeCap);
            return {
                Success: true,
                Blocked: false,
                EvaluatedCount: 0,
                SamplingFailureCount: 0,
                Message: `DryRun=true: planned ${selected.length} sampled agent run(s) without executing rubric evaluators.`,
                ResultCode: 'DRY_RUN',
            };
        }

        const engine = ProviderRubricEngine(provider, user);
        const job = ProductionSamplingJob(
            catalog,
            {
                EvaluateRecord: async (input) => {
                    await engine.EvaluateRecord(input);
                },
            },
            { VolumeCap: volumeCap },
        );
        const chosen = await job.Run();
        const failureCount = job.Failures.length;
        return {
            Success: true,
            Blocked: false,
            EvaluatedCount: chosen.length - failureCount,
            SamplingFailureCount: failureCount,
            Message: `Sampled eval sweep evaluated ${chosen.length - failureCount} run(s) (${failureCount} failure(s)).`,
            ResultCode: failureCount > 0 ? 'PARTIAL_FAILURE' : 'SUCCESS',
        };
    }
}

// ── Step 2: Detect Regression and Drift ─────────────────────────────────────────────────────

/**
 * Step 2 of `Testing: Sampled Agent Eval and Regression Triage Workflow`.
 * Computes period-over-period normalized rubric score drift via `DriftSeries`/`PeriodMeans`/`DriftDeltas`
 * and checks for critical gate failures in the current window.
 */
@RegisterClass(BaseAction, SAMPLED_EVAL_TRIAGE_ACTION_NAMES.DetectRegression, 1)
export class TestingDetectEvalRegressionAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, SAMPLED_EVAL_TRIAGE_ACTION_NAMES.DetectRegression);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const thresholdDrop = clampDropThreshold(
            getNumberParam(params, 'RegressionThresholdDrop', DEFAULT_REGRESSION_THRESHOLD_DROP),
        );
        const windowDays = clampWindowDays(getNumberParam(params, 'WindowDays', DEFAULT_DRIFT_WINDOW_DAYS));
        const samplingFailureCount = Math.max(0, Math.floor(getNumberParam(params, 'SamplingFailureCount', 0)));

        let outcome: DetectRegressionOutcome;
        try {
            outcome = await this.DetectRegression(
                thresholdDrop,
                windowDays,
                samplingFailureCount,
                ctx.User,
                ctx.Provider,
            );
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`[C7 SampledEvalTriage] DetectRegression threw: ${msg}`);
            outcome = {
                Success: false,
                Blocked: true,
                AlertCount: 0,
                CriticalGateFailureCount: 0,
                MaxScoreDrop: 0,
                RegressionDetected: false,
                Message: msg,
                ResultCode: 'DRIFT_CHECK_ERROR',
            };
        }

        setOutputParam(params, 'DriftCheckCompleted', outcome.Success && !outcome.Blocked);
        setOutputParam(params, 'DriftCheckBlocked', outcome.Blocked);
        setOutputParam(params, 'AlertCount', outcome.AlertCount);
        setOutputParam(params, 'CriticalGateFailureCount', outcome.CriticalGateFailureCount);
        setOutputParam(params, 'MaxScoreDrop', outcome.MaxScoreDrop);
        setOutputParam(params, 'RegressionDetected', outcome.RegressionDetected);

        return {
            Success: outcome.Success,
            ResultCode: outcome.ResultCode,
            Message: outcome.Message,
        };
    }

    /** Overrideable hook loading recent rubric evaluations & scores and running compiled drift math. */
    protected async DetectRegression(
        thresholdDrop: number,
        windowDays: number,
        samplingFailureCount: number,
        user: UserInfo,
        provider: IMetadataProvider,
        now: Date = new Date(),
    ): Promise<DetectRegressionOutcome> {
        const agentRunsEntity = provider.EntityByName('MJ: AI Agent Runs');
        if (!agentRunsEntity?.ID || !IsValidUUID(agentRunsEntity.ID)) {
            return {
                Success: false,
                Blocked: true,
                AlertCount: 0,
                CriticalGateFailureCount: 0,
                MaxScoreDrop: 0,
                RegressionDetected: false,
                Message: "Metadata entity 'MJ: AI Agent Runs' could not be resolved for drift analysis.",
                ResultCode: 'MISSING_ENTITY_METADATA',
            };
        }

        const currentEndISO = now.toISOString();
        const currentStartISO = new Date(now.getTime() - windowDays * DAY_MS).toISOString();
        const priorStartISO = new Date(now.getTime() - 2 * windowDays * DAY_MS).toISOString();

        const rv = RunView.FromMetadataProvider(provider);
        const evalRes = await rv.RunView<
            Pick<MJRubricEvaluationEntity, 'ID' | 'RubricVersionID' | 'SubjectRecordID' | 'Status' | 'SubmittedAt' | '__mj_CreatedAt'>
        >(
            {
                EntityName: 'MJ: Rubric Evaluations',
                Fields: ['ID', 'RubricVersionID', 'SubjectRecordID', 'Status', 'SubmittedAt', '__mj_CreatedAt'],
                ExtraFilter: `SubjectEntityID = '${EscapeSQLString(agentRunsEntity.ID)}' AND Status = 'Submitted' AND EvaluatorType <> 'Self' AND __mj_CreatedAt >= '${EscapeSQLString(priorStartISO)}'`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            user,
        );
        if (!evalRes.Success) {
            return {
                Success: false,
                Blocked: true,
                AlertCount: 0,
                CriticalGateFailureCount: 0,
                MaxScoreDrop: 0,
                RegressionDetected: false,
                Message: `Failed to read MJ: Rubric Evaluations for drift check: ${evalRes.ErrorMessage ?? 'unknown error'}`,
                ResultCode: 'DRIFT_READ_FAILED',
            };
        }

        const evaluations = evalRes.Results.map((row) => ({
            ID: row.ID,
            RubricVersionID: row.RubricVersionID,
            SubjectRecordID: row.SubjectRecordID,
            AtISO: new Date(row.SubmittedAt ?? row.__mj_CreatedAt).toISOString(),
        }));

        if (evaluations.length === 0) {
            const regressionDetected = samplingFailureCount > 0;
            return {
                Success: true,
                Blocked: false,
                AlertCount: 0,
                CriticalGateFailureCount: 0,
                MaxScoreDrop: 0,
                RegressionDetected: regressionDetected,
                Message: `No submitted agent-run rubric evaluations found in the past ${2 * windowDays} days (samplingFailures=${samplingFailureCount}).`,
                ResultCode: 'SUCCESS',
            };
        }

        const evalIds = [...new Set(evaluations.map((e) => e.ID).filter((id) => IsValidUUID(id)))];
        const runIds = [...new Set(evaluations.map((e) => e.SubjectRecordID).filter((id) => IsValidUUID(id)))];
        const versionIds = [...new Set(evaluations.map((e) => e.RubricVersionID).filter((id) => IsValidUUID(id)))];

        const scores: Array<
            Pick<MJRubricEvaluationScoreEntity, 'EvaluationID' | 'CriterionID' | 'CriterionKey' | 'NormalizedScore' | 'IsComputed' | 'GateFailed'>
        > = [];
        for (let i = 0; i < evalIds.length; i += DRIFT_QUERY_BATCH_SIZE) {
            const batch = evalIds.slice(i, i + DRIFT_QUERY_BATCH_SIZE);
            const inList = batch.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const scoreRes = await rv.RunView<
                Pick<MJRubricEvaluationScoreEntity, 'EvaluationID' | 'CriterionID' | 'CriterionKey' | 'NormalizedScore' | 'IsComputed' | 'GateFailed'>
            >(
                {
                    EntityName: 'MJ: Rubric Evaluation Scores',
                    Fields: ['EvaluationID', 'CriterionID', 'CriterionKey', 'NormalizedScore', 'IsComputed', 'GateFailed'],
                    ExtraFilter: `EvaluationID IN (${inList})`,
                    IgnoreMaxRows: true,
                    ResultType: 'simple',
                },
                user,
            );
            if (!scoreRes.Success) {
                return {
                    Success: false,
                    Blocked: true,
                    AlertCount: 0,
                    CriticalGateFailureCount: 0,
                    MaxScoreDrop: 0,
                    RegressionDetected: false,
                    Message: `Failed to read MJ: Rubric Evaluation Scores: ${scoreRes.ErrorMessage ?? 'unknown error'}`,
                    ResultCode: 'DRIFT_READ_FAILED',
                };
            }
            scores.push(...scoreRes.Results);
        }

        const runs: Array<Pick<MJAIAgentRunEntity, 'ID' | 'AgentID'>> = [];
        for (let i = 0; i < runIds.length; i += DRIFT_QUERY_BATCH_SIZE) {
            const batch = runIds.slice(i, i + DRIFT_QUERY_BATCH_SIZE);
            const inList = batch.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const runRes = await rv.RunView<Pick<MJAIAgentRunEntity, 'ID' | 'AgentID'>>(
                {
                    EntityName: 'MJ: AI Agent Runs',
                    Fields: ['ID', 'AgentID'],
                    ExtraFilter: `ID IN (${inList})`,
                    IgnoreMaxRows: true,
                    ResultType: 'simple',
                },
                user,
            );
            if (!runRes.Success) {
                return {
                    Success: false,
                    Blocked: true,
                    AlertCount: 0,
                    CriticalGateFailureCount: 0,
                    MaxScoreDrop: 0,
                    RegressionDetected: false,
                    Message: `Failed to read MJ: AI Agent Runs: ${runRes.ErrorMessage ?? 'unknown error'}`,
                    ResultCode: 'DRIFT_READ_FAILED',
                };
            }
            runs.push(...runRes.Results);
        }

        const versions: Array<Pick<MJRubricVersionEntity, 'ID' | 'RubricID'>> = [];
        for (let i = 0; i < versionIds.length; i += DRIFT_QUERY_BATCH_SIZE) {
            const batch = versionIds.slice(i, i + DRIFT_QUERY_BATCH_SIZE);
            const inList = batch.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const verRes = await rv.RunView<Pick<MJRubricVersionEntity, 'ID' | 'RubricID'>>(
                {
                    EntityName: 'MJ: Rubric Versions',
                    Fields: ['ID', 'RubricID'],
                    ExtraFilter: `ID IN (${inList})`,
                    IgnoreMaxRows: true,
                    ResultType: 'simple',
                },
                user,
            );
            if (!verRes.Success) {
                return {
                    Success: false,
                    Blocked: true,
                    AlertCount: 0,
                    CriticalGateFailureCount: 0,
                    MaxScoreDrop: 0,
                    RegressionDetected: false,
                    Message: `Failed to read MJ: Rubric Versions: ${verRes.ErrorMessage ?? 'unknown error'}`,
                    ResultCode: 'DRIFT_READ_FAILED',
                };
            }
            versions.push(...verRes.Results);
        }

        const summary = ComputeEvalDriftSummary({
            Scores: scores,
            Evaluations: evaluations,
            Runs: runs,
            Versions: versions,
            CurrentStartISO: currentStartISO,
            CurrentEndISO: currentEndISO,
            PriorStartISO: priorStartISO,
            ThresholdDrop: thresholdDrop,
        });

        const regressionDetected =
            summary.AlertCount > 0 || summary.CriticalGateFailureCount > 0 || samplingFailureCount > 0;

        return {
            Success: true,
            Blocked: false,
            AlertCount: summary.AlertCount,
            CriticalGateFailureCount: summary.CriticalGateFailureCount,
            MaxScoreDrop: summary.MaxScoreDrop,
            RegressionDetected: regressionDetected,
            Message: `Drift analysis complete: alerts=${summary.AlertCount}, criticalGates=${summary.CriticalGateFailureCount}, maxDrop=${summary.MaxScoreDrop}, regressionDetected=${regressionDetected}.`,
            ResultCode: 'SUCCESS',
        };
    }
}

// ── Step 3: Triage Regression and Notify ────────────────────────────────────────────────────

/**
 * Step 3 of `Testing: Sampled Agent Eval and Regression Triage Workflow`.
 * Extensible AI root-cause summary & `#ai-ops` / Task alert hook invoked only when
 * `RegressionDetected === true` (override at priority 2 or swap in Workflow Studio).
 */
@RegisterClass(BaseAction, SAMPLED_EVAL_TRIAGE_ACTION_NAMES.TriageRegression, 1)
export class TestingTriageEvalRegressionAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, SAMPLED_EVAL_TRIAGE_ACTION_NAMES.TriageRegression);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const alertCount = Math.max(0, Math.floor(getNumberParam(params, 'AlertCount', 0)));
        const criticalGateFailureCount = Math.max(0, Math.floor(getNumberParam(params, 'CriticalGateFailureCount', 0)));
        const samplingFailureCount = Math.max(0, Math.floor(getNumberParam(params, 'SamplingFailureCount', 0)));
        const maxScoreDrop = getNumberParam(params, 'MaxScoreDrop', 0);
        const dryRun = getBooleanParam(params, 'DryRun', false);

        let outcome: TriageRegressionOutcome;
        try {
            outcome = await this.TriageAndNotify(
                {
                    AlertCount: alertCount,
                    CriticalGateFailureCount: criticalGateFailureCount,
                    SamplingFailureCount: samplingFailureCount,
                    MaxScoreDrop: maxScoreDrop,
                    DryRun: dryRun,
                },
                ctx.User,
                ctx.Provider,
            );
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`[C7 SampledEvalTriage] TriageAndNotify threw: ${msg}`);
            outcome = {
                Success: false,
                Blocked: true,
                PartialFailure: false,
                AlertsDispatchedCount: 0,
                Message: msg,
                ResultCode: 'TRIAGE_ERROR',
            };
        }

        setOutputParam(params, 'TriageCompleted', outcome.Success && !outcome.Blocked);
        setOutputParam(params, 'TriageBlocked', outcome.Blocked);
        setOutputParam(params, 'TriagePartialFailure', outcome.PartialFailure);
        setOutputParam(params, 'AlertsDispatchedCount', outcome.AlertsDispatchedCount);

        return {
            Success: outcome.Success,
            ResultCode: outcome.ResultCode,
            Message: outcome.Message,
        };
    }

    /** Overrideable hook dispatching regression root-cause summaries or `#ai-ops` alerts. */
    protected async TriageAndNotify(
        signal: {
            readonly AlertCount: number;
            readonly CriticalGateFailureCount: number;
            readonly SamplingFailureCount: number;
            readonly MaxScoreDrop: number;
            readonly DryRun: boolean;
        },
        _user: UserInfo,
        _provider: IMetadataProvider,
    ): Promise<TriageRegressionOutcome> {
        const totalSignals = signal.AlertCount + signal.CriticalGateFailureCount + signal.SamplingFailureCount;
        if (totalSignals <= 0) {
            return {
                Success: true,
                Blocked: false,
                PartialFailure: false,
                AlertsDispatchedCount: 0,
                Message: 'No regression signals to triage.',
                ResultCode: 'NO_ALERTS',
            };
        }
        if (signal.DryRun) {
            return {
                Success: true,
                Blocked: false,
                PartialFailure: false,
                AlertsDispatchedCount: 0,
                Message: `DryRun=true: suppressed dispatching ${totalSignals} eval regression alert(s).`,
                ResultCode: 'DRY_RUN',
            };
        }
        LogStatus(
            `[C7 SampledEvalTriage] Regression detected: driftAlerts=${signal.AlertCount}, criticalGates=${signal.CriticalGateFailureCount}, samplingFailures=${signal.SamplingFailureCount}, maxScoreDrop=${signal.MaxScoreDrop}.`,
        );
        return {
            Success: true,
            Blocked: false,
            PartialFailure: false,
            AlertsDispatchedCount: totalSignals,
            Message: `Triaged ${totalSignals} regression signal(s) (override via priority-2 subclass or Studio AI Prompt + Notification step).`,
            ResultCode: 'SUCCESS',
        };
    }
}

// ── Step 4: Finalize Eval Triage Cycle ──────────────────────────────────────────────────────

/**
 * Step 4 of `Testing: Sampled Agent Eval and Regression Triage Workflow`.
 * Aggregates sampled evaluation counts, regression signals, and alert dispatches.
 */
@RegisterClass(BaseAction, SAMPLED_EVAL_TRIAGE_ACTION_NAMES.FinalizeCycle, 1)
export class TestingFinalizeEvalTriageCycleAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, SAMPLED_EVAL_TRIAGE_ACTION_NAMES.FinalizeCycle);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const evaluatedCount = Math.max(0, Math.floor(getNumberParam(params, 'EvaluatedCount', 0)));
        const samplingFailureCount = Math.max(0, Math.floor(getNumberParam(params, 'SamplingFailureCount', 0)));
        const alertCount = Math.max(0, Math.floor(getNumberParam(params, 'AlertCount', 0)));
        const criticalGateFailureCount = Math.max(0, Math.floor(getNumberParam(params, 'CriticalGateFailureCount', 0)));
        const alertsDispatchedCount = Math.max(0, Math.floor(getNumberParam(params, 'AlertsDispatchedCount', 0)));
        const triagePartialFailure = getBooleanParam(params, 'TriagePartialFailure', false);

        const overallSuccess = !triagePartialFailure && samplingFailureCount === 0;
        await this.OnFinalize(
            {
                EvaluatedCount: evaluatedCount,
                SamplingFailureCount: samplingFailureCount,
                AlertCount: alertCount,
                CriticalGateFailureCount: criticalGateFailureCount,
                AlertsDispatchedCount: alertsDispatchedCount,
                OverallSuccess: overallSuccess,
            },
            ctx.User,
            ctx.Provider,
        );

        setOutputParam(params, 'EvalTriageFinalized', true);
        setOutputParam(params, 'OverallSuccess', overallSuccess);

        return {
            Success: overallSuccess,
            ResultCode: overallSuccess ? 'SUCCESS' : 'PARTIAL_FAILURE',
            Message: `Finalized sampled eval triage cycle (evaluated=${evaluatedCount}, alerts=${alertCount}, criticalGates=${criticalGateFailureCount}, dispatched=${alertsDispatchedCount}).`,
        };
    }

    /** Overrideable hook invoked when the eval triage cycle completes. */
    protected async OnFinalize(
        summary: {
            readonly EvaluatedCount: number;
            readonly SamplingFailureCount: number;
            readonly AlertCount: number;
            readonly CriticalGateFailureCount: number;
            readonly AlertsDispatchedCount: number;
            readonly OverallSuccess: boolean;
        },
        _user: UserInfo,
        _provider: IMetadataProvider,
    ): Promise<void> {
        LogStatus(
            `[C7 SampledEvalTriage] Cycle finalized: evaluated=${summary.EvaluatedCount}, failures=${summary.SamplingFailureCount}, driftAlerts=${summary.AlertCount}, criticalGates=${summary.CriticalGateFailureCount}, ok=${summary.OverallSuccess}`,
        );
    }
}
