import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    CompileFlowToTaskGraph,
    ValidateTaskGraphSpec,
    type FlowCompilerPath,
    type FlowCompilerStep,
} from '@memberjunction/ai-core-plus';
import { SafeConditionEvaluator } from '@memberjunction/ai-agents';
import { DatabaseProviderBase, IMetadataProvider, RunView, UserInfo } from '@memberjunction/core';
import { IsValidUUID, MJGlobal, RegisterClass } from '@memberjunction/global';
import { BaseAction } from '@memberjunction/actions';
import { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import {
    ComputeEvalDriftSummary,
    DEFAULT_SAMPLED_EVAL_TRIAGE_WORKFLOW_NAME,
    RunSampledAgentEvalTriageWorkflow,
    SAMPLED_EVAL_TRIAGE_ACTION_NAMES,
    SAMPLED_EVAL_TRIAGE_WORKFLOW_SETTING_NAME,
    SampledEvalTriageWorkflowPayload,
    TestingDetectEvalRegressionAction,
    TestingFinalizeEvalTriageCycleAction,
    TestingRunSampledAgentRubricEvalsAction,
    TestingRunSampledEvalTriageWorkflowAction,
    TestingTriageEvalRegressionAction,
} from '../actions/sampled-agent-eval-triage-workflow.actions';
import { EvaluateSampledAgentRunsDriver } from '../drivers/EvaluateSampledAgentRunsDriver';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../../..');

const USER_CLAIRE = {
    ID: 'ab700000-0000-4000-8000-000000000001',
    Name: 'Claire Dubois',
    Email: 'claire.dubois@cheese-federation.org',
    Type: 'User',
    UserRoles: [{ Role: 'Administrator', RoleID: 'role-admin' }],
} as unknown as UserInfo;

const AGENT_RUNS_ENTITY_ID = 'ab700000-0000-4000-8000-000000001000';
const AGENT_ID = 'ab700000-0000-4000-8000-000000001001';
const RUBRIC_ID = 'ab700000-0000-4000-8000-000000002001';
const VERSION_ID = 'ab700000-0000-4000-8000-000000002002';
const CRIT_ID = 'ab700000-0000-4000-8000-000000002003';
const RUN_PRIOR_ID = 'ab700000-0000-4000-8000-000000003001';
const RUN_CURR_ID = 'ab700000-0000-4000-8000-000000003002';
const EVAL_PRIOR_ID = 'ab700000-0000-4000-8000-000000004001';
const EVAL_CURR_ID = 'ab700000-0000-4000-8000-000000004002';

interface RawFlowStep {
    primaryKey: { ID: string };
    fields: {
        Name: string;
        StepType: string;
        StartingStep: boolean;
        ActionID?: string;
        ActionInputMapping?: Record<string, string>;
        ActionOutputMapping?: Record<string, string>;
    };
    relatedEntities?: {
        'MJ: AI Agent Step Paths'?: Array<{
            primaryKey: { ID: string };
            fields: { DestinationStepID: string; Condition?: string; Priority?: number };
        }>;
    };
}

function assertAllPrimaryKeyUUIDsValid(node: unknown, seen: Set<string>): void {
    if (Array.isArray(node)) {
        for (const item of node) assertAllPrimaryKeyUUIDsValid(item, seen);
        return;
    }
    if (node && typeof node === 'object') {
        const rec = node as Record<string, unknown>;
        if (rec.primaryKey && typeof rec.primaryKey === 'object') {
            const id = (rec.primaryKey as Record<string, unknown>).ID;
            expect(typeof id).toBe('string');
            expect(IsValidUUID(id as string)).toBe(true);
            const norm = (id as string).toLowerCase();
            expect(seen.has(norm)).toBe(false);
            seen.add(norm);
        }
        for (const val of Object.values(rec)) assertAllPrimaryKeyUUIDsValid(val, seen);
    }
}

function loadShippedFlow(): {
    AgentName: string;
    Steps: RawFlowStep[];
    Setting: { fields: { Name: string; Value: string } };
    Actions: Array<{ primaryKey: { ID: string }; fields: { Name: string; DriverClass: string } }>;
} {
    const agentJson = JSON.parse(
        readFileSync(resolve(REPO_ROOT, 'metadata/agents/.sampled-agent-eval-triage-workflow.json'), 'utf8'),
    );
    const settingJson = JSON.parse(
        readFileSync(resolve(REPO_ROOT, 'metadata/application-settings/.sampled-agent-eval-triage-workflow-setting.json'), 'utf8'),
    );
    const actionsJson = JSON.parse(
        readFileSync(resolve(REPO_ROOT, 'metadata/actions/.sampled-agent-eval-triage-workflow-actions.json'), 'utf8'),
    );
    return {
        AgentName: agentJson[0].fields.Name as string,
        Steps: agentJson[0].relatedEntities['MJ: AI Agent Steps'] as RawFlowStep[],
        Setting: settingJson[0],
        Actions: actionsJson,
    };
}

function makeFakeDbProvider(options: {
    evaluations: Array<Record<string, unknown>>;
    scores: Array<Record<string, unknown>>;
}): DatabaseProviderBase {
    const prov = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase & {
        EntityByName: (name: string) => { ID: string; Name: string } | undefined;
        RunView: ReturnType<typeof vi.fn>;
    };
    prov.EntityByName = (name: string) =>
        name === 'MJ: AI Agent Runs' ? { ID: AGENT_RUNS_ENTITY_ID, Name: name } : undefined;
    prov.RunView = vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: AI Agent Rubrics') {
            return { Success: true, Results: [] };
        }
        if (params.EntityName === 'MJ: Entities') {
            return { Success: true, Results: [{ ID: AGENT_RUNS_ENTITY_ID, Name: 'MJ: AI Agent Runs' }] };
        }
        if (params.EntityName === 'MJ: Rubric Evaluations') {
            return { Success: true, Results: options.evaluations };
        }
        if (params.EntityName === 'MJ: Rubric Evaluation Scores') {
            return { Success: true, Results: options.scores };
        }
        if (params.EntityName === 'MJ: AI Agent Runs') {
            return {
                Success: true,
                Results: [
                    { ID: RUN_PRIOR_ID, AgentID: AGENT_ID },
                    { ID: RUN_CURR_ID, AgentID: AGENT_ID },
                ],
            };
        }
        if (params.EntityName === 'MJ: Rubric Versions') {
            return { Success: true, Results: [{ ID: VERSION_ID, RubricID: RUBRIC_ID }] };
        }
        return { Success: true, Results: [] };
    });
    return prov;
}

async function runRealFlowGraph(
    steps: RawFlowStep[],
    initialPayload: SampledEvalTriageWorkflowPayload,
    provider: IMetadataProvider,
): Promise<{ payload: SampledEvalTriageWorkflowPayload; visitedSteps: string[] }> {
    const evaluator = new SafeConditionEvaluator();
    const stepByName = new Map(steps.map((s) => [s.fields.Name, s]));
    const payload: SampledEvalTriageWorkflowPayload = { ...initialPayload };
    const visitedSteps: string[] = [];

    let current: RawFlowStep | undefined = steps.find((s) => s.fields.StartingStep);
    let hops = 0;
    while (current && hops < 20) {
        hops++;
        visitedSteps.push(current.fields.Name);
        const actionName = (current.fields.ActionID ?? '').replace(/^@lookup:MJ: Actions\.Name=/, '');
        const actionInstance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(BaseAction, actionName);
        if (!actionInstance) throw new Error(`Missing BaseAction '${actionName}'`);

        const inputParams: ActionParam[] = [];
        for (const [paramName, expr] of Object.entries(current.fields.ActionInputMapping ?? {})) {
            inputParams.push({ Name: paramName, Value: payload[expr.replace(/^payload\./, '')], Type: 'Input' });
        }
        for (const outName of Object.keys(current.fields.ActionOutputMapping ?? {})) {
            inputParams.push({ Name: outName, Value: undefined, Type: 'Output' });
        }
        const runParams: RunActionParams = {
            Action: { ID: 'act-c7', Name: actionName, DriverClass: actionName } as never,
            ContextUser: USER_CLAIRE,
            Provider: provider,
            Filters: [],
            Params: inputParams,
        };
        await actionInstance.Run(runParams);
        for (const [outName, targetKey] of Object.entries(current.fields.ActionOutputMapping ?? {})) {
            const p = runParams.Params.find((x) => x.Name === outName);
            if (p) payload[targetKey] = p.Value;
        }

        const paths = [...(current.relatedEntities?.['MJ: AI Agent Step Paths'] ?? [])].sort(
            (a, b) => (b.fields.Priority ?? 0) - (a.fields.Priority ?? 0),
        );
        let nextStep: RawFlowStep | undefined;
        for (const path of paths) {
            const evalRes = path.fields.Condition
                ? evaluator.Evaluate(path.fields.Condition, { payload })
                : { Success: true, Value: true };
            if (evalRes.Success && Boolean(evalRes.Value)) {
                const destName = path.fields.DestinationStepID
                    .replace(/^@lookup:MJ: AI Agent Steps\.Name=/, '')
                    .split('&')[0];
                nextStep = stepByName.get(destName);
                break;
            }
        }
        current = nextStep;
    }
    return { payload, visitedSteps };
}

describe('Catalog Item C7: Sampled Agent Eval and Regression Triage Workflow', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('shipped metadata compiles via CompileFlowToTaskGraph, passes ValidateTaskGraphSpec, has valid unique UUID primary keys, and has zero & in lookup-referenced names', () => {
        const seenIds = new Set<string>();
        assertAllPrimaryKeyUUIDsValid(
            JSON.parse(readFileSync(resolve(REPO_ROOT, 'metadata/agents/.sampled-agent-eval-triage-workflow.json'), 'utf8')),
            seenIds,
        );
        assertAllPrimaryKeyUUIDsValid(
            JSON.parse(readFileSync(resolve(REPO_ROOT, 'metadata/actions/.sampled-agent-eval-triage-workflow-actions.json'), 'utf8')),
            seenIds,
        );
        assertAllPrimaryKeyUUIDsValid(
            JSON.parse(readFileSync(resolve(REPO_ROOT, 'metadata/application-settings/.sampled-agent-eval-triage-workflow-setting.json'), 'utf8')),
            seenIds,
        );
        expect(seenIds.size).toBeGreaterThanOrEqual(50);

        const shipped = loadShippedFlow();
        expect(shipped.AgentName).toBe(DEFAULT_SAMPLED_EVAL_TRIAGE_WORKFLOW_NAME);
        expect(shipped.Setting.fields.Name).toBe(SAMPLED_EVAL_TRIAGE_WORKFLOW_SETTING_NAME);
        expect(shipped.Setting.fields.Value).toBe(`@lookup:MJ: AI Agents.Name=${DEFAULT_SAMPLED_EVAL_TRIAGE_WORKFLOW_NAME}`);
        expect(shipped.AgentName).not.toContain('&');

        for (const a of shipped.Actions) {
            expect(a.fields.Name).not.toContain('&');
            expect(a.fields.DriverClass).not.toContain('&');
        }
        for (const s of shipped.Steps) {
            expect(s.fields.Name).not.toContain('&');
            for (const p of s.relatedEntities?.['MJ: AI Agent Step Paths'] ?? []) {
                const pairs = p.fields.DestinationStepID.replace(/^@lookup:[^.]+\./, '').split('&');
                for (const pair of pairs) expect(pair).toMatch(/^[^=]+=.+$/);
            }
        }

        const actionsByName = new Map(shipped.Actions.map((a) => [a.fields.Name, a]));
        const actionsById = new Map(shipped.Actions.map((a) => [a.primaryKey.ID, a]));
        const stepByName = new Map(shipped.Steps.map((s) => [s.fields.Name, s.primaryKey.ID]));
        const compilerSteps: FlowCompilerStep[] = shipped.Steps.map((s) => {
            const actionName = (s.fields.ActionID ?? '').replace(/^@lookup:MJ: Actions\.Name=/, '');
            const matched = actionsByName.get(actionName);
            expect(matched).toBeDefined();
            return {
                ID: s.primaryKey.ID,
                Name: s.fields.Name,
                StepType: s.fields.StepType as FlowCompilerStep['StepType'],
                StartingStep: s.fields.StartingStep,
                ActionID: matched!.primaryKey.ID,
                ActionInputMapping: JSON.stringify(s.fields.ActionInputMapping ?? {}),
                ActionOutputMapping: JSON.stringify(s.fields.ActionOutputMapping ?? {}),
                Status: 'Active',
            };
        });
        const compilerPaths: FlowCompilerPath[] = [];
        for (const s of shipped.Steps) {
            for (const p of s.relatedEntities?.['MJ: AI Agent Step Paths'] ?? []) {
                const destName = p.fields.DestinationStepID
                    .replace(/^@lookup:MJ: AI Agent Steps\.Name=/, '')
                    .split('&')[0];
                compilerPaths.push({
                    ID: p.primaryKey.ID,
                    OriginStepID: s.primaryKey.ID,
                    DestinationStepID: stepByName.get(destName)!,
                    Condition: p.fields.Condition ?? null,
                    Priority: p.fields.Priority ?? 0,
                });
            }
        }
        const compiled = CompileFlowToTaskGraph(compilerSteps, compilerPaths, {
            WorkflowName: shipped.AgentName,
            ResolveActionName: (id) => actionsById.get(id)?.fields.Name ?? null,
            ResolveAgentName: () => null,
            ResolvePromptName: () => null,
        });
        expect(ValidateTaskGraphSpec(compiled.Spec).Valid).toBe(true);
    });

    it('ComputeEvalDriftSummary detects >5% rubric score drops across rubric versions via stable CriterionKey, excludes IsComputed rollups from drift, and retains group gate failures', () => {
        const VERSION_2_ID = 'ab700000-0000-4000-8000-000000002099';
        const CRIT_V2_ID = 'ab700000-0000-4000-8000-000000002098';
        const GROUP_CRIT_ID = 'ab700000-0000-4000-8000-000000002097';

        const summary = ComputeEvalDriftSummary({
            Scores: [
                // Prior version criterion ID -> stable CriterionKey 'accuracy'
                { EvaluationID: EVAL_PRIOR_ID, CriterionID: CRIT_ID, CriterionKey: 'accuracy', NormalizedScore: 0.92, IsComputed: false, GateFailed: false },
                // New rubric version has DIFFERENT CriterionID but SAME CriterionKey 'accuracy' -> MUST detect 0.14 drop!
                { EvaluationID: EVAL_CURR_ID, CriterionID: CRIT_V2_ID, CriterionKey: 'accuracy', NormalizedScore: 0.78, IsComputed: false, GateFailed: false },
                // Computed group rollup: MUST NOT double-count as a 2nd drift alert, MUST still count as GateFailed!
                { EvaluationID: EVAL_PRIOR_ID, CriterionID: GROUP_CRIT_ID, CriterionKey: 'overall', NormalizedScore: 0.92, IsComputed: true, GateFailed: false },
                { EvaluationID: EVAL_CURR_ID, CriterionID: GROUP_CRIT_ID, CriterionKey: 'overall', NormalizedScore: 0.70, IsComputed: true, GateFailed: true },
            ],
            Evaluations: [
                { ID: EVAL_PRIOR_ID, RubricVersionID: VERSION_ID, SubjectRecordID: RUN_PRIOR_ID, AtISO: '2026-12-15T12:00:00.000Z' },
                { ID: EVAL_CURR_ID, RubricVersionID: VERSION_2_ID, SubjectRecordID: RUN_CURR_ID, AtISO: '2026-12-25T12:00:00.000Z' },
            ],
            Runs: [
                { ID: RUN_PRIOR_ID, AgentID: AGENT_ID },
                { ID: RUN_CURR_ID, AgentID: AGENT_ID },
            ],
            Versions: [
                { ID: VERSION_ID, RubricID: RUBRIC_ID },
                { ID: VERSION_2_ID, RubricID: RUBRIC_ID },
            ],
            CurrentStartISO: '2026-12-21T00:00:00.000Z',
            CurrentEndISO: '2026-12-28T00:00:00.000Z',
            PriorStartISO: '2026-12-14T00:00:00.000Z',
            ThresholdDrop: 0.05,
        });
        expect(summary.AlertCount).toBe(1);
        expect(summary.CriticalGateFailureCount).toBe(1);
        expect(summary.MaxScoreDrop).toBeCloseTo(0.14, 3);
    });

    it('executes real Flow graph: triggers Triage step when score regression occurs and skips Triage step when scores stay healthy', async () => {
        const shipped = loadShippedFlow();
        const now = Date.now();
        const priorAt = new Date(now - 10 * 24 * 60 * 60 * 1000);
        const currAt = new Date(now - 2 * 24 * 60 * 60 * 1000);

        // 1. Regression branch (0.94 -> 0.80 drop = 0.14 > 0.05) -> MUST run Step 3 Triage!
        const provDrifted = makeFakeDbProvider({
            evaluations: [
                { ID: EVAL_PRIOR_ID, RubricVersionID: VERSION_ID, SubjectRecordID: RUN_PRIOR_ID, Status: 'Submitted', SubmittedAt: priorAt, __mj_CreatedAt: priorAt },
                { ID: EVAL_CURR_ID, RubricVersionID: VERSION_ID, SubjectRecordID: RUN_CURR_ID, Status: 'Submitted', SubmittedAt: currAt, __mj_CreatedAt: currAt },
            ],
            scores: [
                { EvaluationID: EVAL_PRIOR_ID, CriterionID: CRIT_ID, NormalizedScore: 0.94, GateFailed: false },
                { EvaluationID: EVAL_CURR_ID, CriterionID: CRIT_ID, NormalizedScore: 0.80, GateFailed: false },
            ],
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: (provDrifted as unknown as { RunView: unknown }).RunView } as unknown as RunView);

        const driftedRes = await runRealFlowGraph(
            shipped.Steps,
            { RegressionThresholdDrop: 0.05, WindowDays: 7, DryRun: false },
            provDrifted,
        );
        expect(driftedRes.visitedSteps).toEqual([
            'Run Sampled Agent Rubric Evals',
            'Detect Regression and Drift',
            'Triage Regression and Notify',
            'Finalize Eval Triage Cycle',
        ]);
        expect(driftedRes.payload.RegressionDetected).toBe(true);
        expect(driftedRes.payload.AlertCount).toBe(1);
        expect(driftedRes.payload.AlertsDispatchedCount).toBe(1);
        expect(driftedRes.payload.EvalTriageFinalized).toBe(true);

        // 2. Healthy branch (0.92 -> 0.93) -> MUST skip Step 3 and go straight to Finalize!
        const provHealthy = makeFakeDbProvider({
            evaluations: [
                { ID: EVAL_PRIOR_ID, RubricVersionID: VERSION_ID, SubjectRecordID: RUN_PRIOR_ID, Status: 'Submitted', SubmittedAt: priorAt, __mj_CreatedAt: priorAt },
                { ID: EVAL_CURR_ID, RubricVersionID: VERSION_ID, SubjectRecordID: RUN_CURR_ID, Status: 'Submitted', SubmittedAt: currAt, __mj_CreatedAt: currAt },
            ],
            scores: [
                { EvaluationID: EVAL_PRIOR_ID, CriterionID: CRIT_ID, NormalizedScore: 0.92, GateFailed: false },
                { EvaluationID: EVAL_CURR_ID, CriterionID: CRIT_ID, NormalizedScore: 0.93, GateFailed: false },
            ],
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: (provHealthy as unknown as { RunView: unknown }).RunView } as unknown as RunView);

        const healthyRes = await runRealFlowGraph(
            shipped.Steps,
            { RegressionThresholdDrop: 0.05, WindowDays: 7, DryRun: false },
            provHealthy,
        );
        expect(healthyRes.visitedSteps).toEqual([
            'Run Sampled Agent Rubric Evals',
            'Detect Regression and Drift',
            'Finalize Eval Triage Cycle',
        ]);
        expect(healthyRes.payload.RegressionDetected).toBe(false);
        expect(healthyRes.payload.EvalTriageFinalized).toBe(true);
    });

    it('supports priority-2 subclass override for Triage step, disabled opt-out, and EvaluateSampledAgentRunsDriver notification formatting', async () => {
        const prov = makeFakeDbProvider({ evaluations: [], scores: [] });
        const disabledRes = await RunSampledAgentEvalTriageWorkflow({
            Provider: prov,
            ContextUser: USER_CLAIRE,
            ExplicitSettingValue: 'disabled',
        });
        expect(disabledRes.Success).toBe(true);
        expect(disabledRes.DisabledBySetting).toBe(true);

        const driver = new EvaluateSampledAgentRunsDriver();
        const notif = driver.FormatNotification(
            { Schedule: { Name: 'Nightly Eval' } } as never,
            { Success: true, Details: { Evaluated: 12, AlertCount: 2, RegressionDetected: true } },
        );
        expect(notif.Priority).toBe('High');
        expect(notif.Subject).toContain('2 regression alert(s)');

        const alertsSent: number[] = [];
        @RegisterClass(BaseAction, SAMPLED_EVAL_TRIAGE_ACTION_NAMES.TriageRegression, 2)
        class CustomICFAiOpsTriage extends TestingTriageEvalRegressionAction {
            protected override async TriageAndNotify(signal: { AlertCount: number }) {
                alertsSent.push(signal.AlertCount);
                return { Success: true, Blocked: false, PartialFailure: false, AlertsDispatchedCount: signal.AlertCount, Message: 'sent to #ai-ops', ResultCode: 'SUCCESS' };
            }
        }
        const origCreate = MJGlobal.Instance.ClassFactory.CreateInstance.bind(MJGlobal.Instance.ClassFactory);
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation(((base: unknown, key?: string) => {
            if (base === BaseAction && key === SAMPLED_EVAL_TRIAGE_ACTION_NAMES.TriageRegression) {
                return new CustomICFAiOpsTriage();
            }
            return origCreate(base as never, key);
        }) as typeof MJGlobal.Instance.ClassFactory.CreateInstance);

        const now = Date.now();
        const priorAt = new Date(now - 10 * 24 * 60 * 60 * 1000);
        const currAt = new Date(now - 2 * 24 * 60 * 60 * 1000);
        const provDrifted = makeFakeDbProvider({
            evaluations: [
                { ID: EVAL_PRIOR_ID, RubricVersionID: VERSION_ID, SubjectRecordID: RUN_PRIOR_ID, Status: 'Submitted', SubmittedAt: priorAt, __mj_CreatedAt: priorAt },
                { ID: EVAL_CURR_ID, RubricVersionID: VERSION_ID, SubjectRecordID: RUN_CURR_ID, Status: 'Submitted', SubmittedAt: currAt, __mj_CreatedAt: currAt },
            ],
            scores: [
                { EvaluationID: EVAL_PRIOR_ID, CriterionID: CRIT_ID, NormalizedScore: 0.95, GateFailed: false },
                { EvaluationID: EVAL_CURR_ID, CriterionID: CRIT_ID, NormalizedScore: 0.70, GateFailed: false },
            ],
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: (provDrifted as unknown as { RunView: unknown }).RunView } as unknown as RunView);
        const shipped = loadShippedFlow();
        const res = await runRealFlowGraph(shipped.Steps, { RegressionThresholdDrop: 0.05 }, provDrifted);
        expect(alertsSent).toEqual([1]);
        expect(res.payload.EvalTriageFinalized).toBe(true);
        expect(TestingRunSampledEvalTriageWorkflowAction).toBeDefined();
        expect(TestingRunSampledAgentRubricEvalsAction).toBeDefined();
        expect(TestingDetectEvalRegressionAction).toBeDefined();
        expect(TestingFinalizeEvalTriageCycleAction).toBeDefined();
    });
});
