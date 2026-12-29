import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { BaseAction, ActionEngineServer } from '@memberjunction/actions';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import {
    FlowAgentType,
} from '@memberjunction/ai-agents';
import {
    CompileFlowToTaskGraph,
    ValidateTaskGraphSpec,
    type FlowCompilerPath,
    type FlowCompilerStep,
} from '@memberjunction/ai-core-plus';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import {
    DEFAULT_KNOWLEDGE_HUB_INGESTION_WORKFLOW_NAME,
    KNOWLEDGE_HUB_INGESTION_WORKFLOW_SETTING_NAME,
    KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES,
    KnowledgeHubFinalizeCycleAction,
    KnowledgeHubIngestSourcesAction,
    KnowledgeHubRouteStewardReviewAction,
    KnowledgeHubRunIngestionWorkflowAction,
    KnowledgeHubSweepContradictionsAction,
    KnowledgeHubSyncVectorsAction,
    RunKnowledgeHubIngestionWorkflow,
    type KnowledgeHubIngestionWorkflowPayload,
} from '../generic/knowledge-hub-ingestion-workflow.actions';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const FLOW_AGENT_JSON_PATH = path.join(REPO_ROOT, 'metadata/agents/.knowledge-hub-ingestion-workflow.json');
const ACTIONS_JSON_PATH = path.join(REPO_ROOT, 'metadata/actions/.knowledge-hub-ingestion-workflow-actions.json');
const SETTING_JSON_PATH = path.join(REPO_ROOT, 'metadata/application-settings/.knowledge-hub-ingestion-workflow-setting.json');
const JOB_JSON_PATH = path.join(REPO_ROOT, 'metadata/scheduled-jobs/.knowledge-hub-ingestion-workflow-job.json');

const FLOW_TYPE_ID = '90000000-0000-4000-8000-000000000001';
const CLAIRE_USER = {
    ID: '90000000-0000-4000-8000-000000000010',
    Name: 'Claire Dubois',
    Email: 'claire.dubois@cheese-federation.org',
} as unknown as UserInfo;

interface FlowMetadataRecord {
    fields: Record<string, unknown>;
    primaryKey: { ID: string };
    relatedEntities?: {
        'MJ: AI Agent Steps'?: Array<{
            fields: Record<string, unknown>;
            primaryKey: { ID: string };
            relatedEntities?: {
                'MJ: AI Agent Step Paths'?: Array<{
                    fields: Record<string, unknown>;
                    primaryKey: { ID: string };
                }>;
            };
        }>;
    };
}

interface ActionMetadataRecord {
    fields: {
        Name: string;
        DriverClass: string;
        Status: string;
    };
    primaryKey: { ID: string };
    relatedEntities?: {
        'MJ: Action Params'?: Array<{
            fields: {
                Name: string;
                Type: 'Input' | 'Output' | 'Both';
                DefaultValue?: string;
            };
            primaryKey: { ID: string };
        }>;
    };
}

function loadWorkflowGraphFromMetadata(): {
    agentId: string;
    agentName: string;
    steps: FlowCompilerStep[];
    paths: FlowCompilerPath[];
    actionsById: Map<string, ActionMetadataRecord>;
} {
    const [agentRecord] = JSON.parse(fs.readFileSync(FLOW_AGENT_JSON_PATH, 'utf8')) as FlowMetadataRecord[];
    const actionRecords = JSON.parse(fs.readFileSync(ACTIONS_JSON_PATH, 'utf8')) as ActionMetadataRecord[];
    const actionByName = new Map(actionRecords.map((a) => [a.fields.Name, a]));
    const actionsById = new Map(actionRecords.map((a) => [a.primaryKey.ID, a]));

    const rawSteps = agentRecord.relatedEntities?.['MJ: AI Agent Steps'] ?? [];
    const stepIdByName = new Map(rawSteps.map((s) => [String(s.fields.Name), s.primaryKey.ID]));

    const steps: FlowCompilerStep[] = [];
    const paths: FlowCompilerPath[] = [];

    for (const s of rawSteps) {
        const actionLookup = String(s.fields.ActionID ?? '');
        const actionName = actionLookup.replace('@lookup:MJ: Actions.Name=', '');
        const matchedAction = actionByName.get(actionName);
        if (!matchedAction) {
            throw new Error(`Unresolved ActionID lookup in workflow metadata: ${actionLookup}`);
        }
        steps.push({
            ID: s.primaryKey.ID,
            Name: String(s.fields.Name),
            StepType: String(s.fields.StepType) as 'Action',
            StartingStep: Boolean(s.fields.StartingStep),
            ActionID: matchedAction.primaryKey.ID,
            ActionInputMapping: JSON.stringify(s.fields.ActionInputMapping ?? {}),
            ActionOutputMapping: JSON.stringify(s.fields.ActionOutputMapping ?? {}),
            Status: String(s.fields.Status) as 'Active',
        });

        for (const p of s.relatedEntities?.['MJ: AI Agent Step Paths'] ?? []) {
            const destRaw = String(p.fields.DestinationStepID ?? '');
            const destName = destRaw
                .replace('@lookup:MJ: AI Agent Steps.Name=', '')
                .split('&')[0];
            const destId = stepIdByName.get(destName);
            if (!destId) {
                throw new Error(`Unresolved DestinationStepID lookup: ${destRaw}`);
            }
            paths.push({
                ID: p.primaryKey.ID,
                OriginStepID: s.primaryKey.ID,
                DestinationStepID: destId,
                Condition: (p.fields.Condition as string | null) ?? null,
                Priority: Number(p.fields.Priority ?? 100),
            });
        }
    }

    return {
        agentId: agentRecord.primaryKey.ID,
        agentName: String(agentRecord.fields.Name),
        steps,
        paths,
        actionsById,
    };
}

/**
 * Executes the real compiled Flow graph step-by-step using `FlowAgentType`'s path evaluation and
 * real registered `@RegisterClass(BaseAction, ...)` classes so tests verify actual Flow metadata,
 * ActionInputMapping/ActionOutputMapping, conditional branching, and priority-2 overrides.
 */
async function executeRealFlowGraph(
    initialPayload: KnowledgeHubIngestionWorkflowPayload,
    provider: IMetadataProvider,
    user: UserInfo,
): Promise<{
    payload: KnowledgeHubIngestionWorkflowPayload;
    visitedSteps: string[];
}> {
    const graph = loadWorkflowGraphFromMetadata();
    const flowType = new FlowAgentType();
    const payload: KnowledgeHubIngestionWorkflowPayload = { ...initialPayload };
    const visitedSteps: string[] = [];

    let currentStep = graph.steps.find((s) => s.StartingStep);
    let guard = 0;

    while (currentStep && guard < 20) {
        guard++;
        visitedSteps.push(currentStep.Name);

        const actionMeta = graph.actionsById.get(currentStep.ActionID ?? '');
        if (!actionMeta) {
            throw new Error(`Missing action metadata for step ${currentStep.Name}`);
        }
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
            BaseAction,
            actionMeta.fields.DriverClass,
        );
        if (!instance) {
            throw new Error(`Action class not registered: ${actionMeta.fields.DriverClass}`);
        }

        const inputMapping = JSON.parse(currentStep.ActionInputMapping ?? '{}') as Record<string, string>;
        const outputMapping = JSON.parse(currentStep.ActionOutputMapping ?? '{}') as Record<string, string>;

        const paramsList: RunActionParams['Params'] = [];
        for (const [paramName, expr] of Object.entries(inputMapping)) {
            const field = expr.startsWith('payload.') ? expr.slice('payload.'.length) : expr;
            if (payload[field] !== undefined) {
                paramsList.push({ Name: paramName, Value: payload[field], Type: 'Input' });
            }
        }

        await instance.Run({
            Action: { ID: actionMeta.primaryKey.ID, Name: actionMeta.fields.Name } as never,
            ContextUser: user,
            Provider: provider,
            Params: paramsList,
            Filters: [],
        });

        for (const [outputParam, targetKey] of Object.entries(outputMapping)) {
            const matched = paramsList.find((p) => p.Name === outputParam);
            if (matched !== undefined) {
                payload[targetKey] = matched.Value;
            }
        }

        const outgoing = graph.paths
            .filter((p) => p.OriginStepID === currentStep?.ID)
            .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0));

        let nextStep: FlowCompilerStep | undefined;
        for (const candidatePath of outgoing) {
            const cond = candidatePath.Condition;
            const evalRes = cond
                ? (
                    flowType as unknown as {
                        _conditionEvaluator: {
                            Evaluate: (c: string, ctx: Record<string, unknown>) => { Success: boolean; Value?: unknown };
                        };
                    }
                )._conditionEvaluator.Evaluate(cond, { payload })
                : { Success: true, Value: true };
            const passed = Boolean(evalRes.Success && evalRes.Value);
            if (passed) {
                nextStep = graph.steps.find((s) => s.ID === candidatePath.DestinationStepID);
                break;
            }
        }
        currentStep = nextStep;
    }

    return { payload, visitedSteps };
}

describe('C3: Knowledge Hub Ingestion & Canon Promotion Workflow', () => {
    beforeEach(() => {
        // Ensure all C3 classes are referenced so tree-shaking never strips @RegisterClass metadata
        expect(KnowledgeHubRunIngestionWorkflowAction).toBeDefined();
        expect(KnowledgeHubIngestSourcesAction).toBeDefined();
        expect(KnowledgeHubSyncVectorsAction).toBeDefined();
        expect(KnowledgeHubSweepContradictionsAction).toBeDefined();
        expect(KnowledgeHubRouteStewardReviewAction).toBeDefined();
        expect(KnowledgeHubFinalizeCycleAction).toBeDefined();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('ships valid Flow, Action, Application Setting, and Scheduled Job metadata passing CompileAndValidateFlowAgent', () => {
        const graph = loadWorkflowGraphFromMetadata();
        expect(graph.agentName).toBe(DEFAULT_KNOWLEDGE_HUB_INGESTION_WORKFLOW_NAME);
        expect(graph.steps).toHaveLength(5);
        expect(graph.paths).toHaveLength(5);

        const compiled = CompileFlowToTaskGraph(graph.steps, graph.paths, {
            WorkflowName: graph.agentName,
            ResolveActionName: (id: string) => graph.actionsById.get(id)?.fields.Name ?? null,
            ResolveAgentName: () => null,
            ResolvePromptName: () => null,
        });
        expect(compiled.Errors).toEqual([]);
        const validation = ValidateTaskGraphSpec(compiled.Spec);
        expect(validation.Valid).toBe(true);
        expect(validation.Errors).toEqual([]);

        const [setting] = JSON.parse(fs.readFileSync(SETTING_JSON_PATH, 'utf8')) as Array<{
            fields: { Name: string; Value: string };
            primaryKey: { ID: string };
        }>;
        expect(setting.fields.Name).toBe(KNOWLEDGE_HUB_INGESTION_WORKFLOW_SETTING_NAME);
        expect(setting.fields.Value).toContain(DEFAULT_KNOWLEDGE_HUB_INGESTION_WORKFLOW_NAME);

        const [job] = JSON.parse(fs.readFileSync(JOB_JSON_PATH, 'utf8')) as Array<{
            fields: { Status: string; Configuration: { ActionID: string } };
        }>;
        expect(job.fields.Status).toBe('Disabled');
        expect(job.fields.Configuration.ActionID).toContain(KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.RunWorkflow);

        // Verify EVERY @lookup: expression across all 4 C3 metadata files splits cleanly on '&' into valid Field=Value pairs
        // (regression guard: '&' inside an entity/action name breaks mj sync push lookup parsing!).
        const collectLookups = (node: unknown, out: string[] = []): string[] => {
            if (typeof node === 'string' && node.startsWith('@lookup:')) {
                out.push(node);
            } else if (Array.isArray(node)) {
                for (const item of node) collectLookups(item, out);
            } else if (node && typeof node === 'object') {
                for (const val of Object.values(node)) collectLookups(val, out);
            }
            return out;
        };
        for (const filePath of [FLOW_AGENT_JSON_PATH, ACTIONS_JSON_PATH, SETTING_JSON_PATH, JOB_JSON_PATH]) {
            const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
            for (const lookup of collectLookups(parsed)) {
                const body = lookup.slice('@lookup:'.length).split('?')[0];
                const dotIdx = body.indexOf('.');
                expect(dotIdx).toBeGreaterThan(0);
                const criteria = body.slice(dotIdx + 1);
                for (const pair of criteria.split('&')) {
                    const eqIdx = pair.indexOf('=');
                    expect(eqIdx, `Malformed @lookup segment '${pair}' in ${lookup}`).toBeGreaterThan(0);
                    expect(pair.slice(eqIdx + 1).trim().length).toBeGreaterThan(0);
                }
            }
        }
    });

    it('entrypoint fails closed when a stage sets *Blocked or canonical workflow ends without finalizing, and SyncVectors catches throws', async () => {
        // 1. Blocked stage (e.g. missing/unauthorized GraphName -> VectorSyncBlocked=true) MUST return Success=false
        class BlockedEntrypointAction extends KnowledgeHubRunIngestionWorkflowAction {
            protected override async ExecuteWorkflow() {
                return {
                    Success: true,
                    Executed: true,
                    DisabledBySetting: false,
                    IsMisconfigured: false,
                    FallbackUsed: false,
                    WorkflowAgentName: DEFAULT_KNOWLEDGE_HUB_INGESTION_WORKFLOW_NAME,
                    Payload: { VectorSyncBlocked: true },
                };
            }
        }
        const blockedRes = await new BlockedEntrypointAction().Run({
            Action: { ID: 'a-run', Name: KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.RunWorkflow } as never,
            ContextUser: CLAIRE_USER,
            Provider: {} as IMetadataProvider,
            Params: [],
            Filters: [],
        });
        expect(blockedRes.Success).toBe(false);
        expect(blockedRes.ResultCode).toBe('WORKFLOW_BLOCKED');

        // 2. Canonical workflow ending without CycleFinalized=true MUST fail closed as WORKFLOW_INCOMPLETE
        class IncompleteEntrypointAction extends KnowledgeHubRunIngestionWorkflowAction {
            protected override async ExecuteWorkflow() {
                return {
                    Success: true,
                    Executed: true,
                    DisabledBySetting: false,
                    IsMisconfigured: false,
                    FallbackUsed: false,
                    WorkflowAgentName: DEFAULT_KNOWLEDGE_HUB_INGESTION_WORKFLOW_NAME,
                    Payload: { IngestCompleted: true },
                };
            }
        }
        const incompleteRes = await new IncompleteEntrypointAction().Run({
            Action: { ID: 'a-run', Name: KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.RunWorkflow } as never,
            ContextUser: CLAIRE_USER,
            Provider: {} as IMetadataProvider,
            Params: [],
            Filters: [],
        });
        expect(incompleteRes.Success).toBe(false);
        expect(incompleteRes.ResultCode).toBe('WORKFLOW_INCOMPLETE');

        // 3. SyncVectors catches graph resolution throws and sets VectorSyncBlocked=true cleanly
        const { CanonGraphEngine } = await import('@memberjunction/core-entities');
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockRejectedValueOnce(new Error('DB temporarily unavailable'));
        const syncParams: RunActionParams = {
            Action: { ID: 'a-sync', Name: KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.SyncVectors } as never,
            ContextUser: CLAIRE_USER,
            Provider: {} as IMetadataProvider,
            Params: [
                { Name: 'RunEntityVectorSync', Value: false, Type: 'Input' },
                { Name: 'RunCanonVectorSync', Value: true, Type: 'Input' },
            ],
            Filters: [],
        };
        const syncRes = await new KnowledgeHubSyncVectorsAction().Run(syncParams);
        expect(syncRes.Success).toBe(false);
        expect(syncRes.ResultCode).toBe('GRAPH_RESOLUTION_FAILED');
        expect(syncParams.Params.find((p) => p.Name === 'VectorSyncBlocked')?.Value).toBe(true);
    });

    it('runs the full real Flow graph and fires Step 4 Steward Review when contradictions are found', async () => {
        const calls: string[] = [];
        const origCreate = MJGlobal.Instance.ClassFactory.CreateInstance.bind(MJGlobal.Instance.ClassFactory);
        const createSpy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance');

        createSpy.mockImplementation((baseClass: unknown, key?: string, ...args: unknown[]) => {
            if (key === '__AutotagAndVectorizeContent') {
                return {
                    Run: vi.fn(async () => {
                        calls.push('autotag');
                        return { Success: true, ResultCode: 'SUCCESS', Message: 'Autotagged ICF cheese guidelines' };
                    }),
                };
            }
            if (key === '__VectorizeEntity') {
                return {
                    Run: vi.fn(async () => {
                        calls.push('vectorize-entity');
                        return { Success: true, ResultCode: 'SUCCESS', Message: 'Synced entity search vectors' };
                    }),
                };
            }
            if (key === 'Sweep Canon Contradictions') {
                return {
                    Run: vi.fn(async (p: RunActionParams) => {
                        calls.push('sweep-contradictions');
                        p.Params.push({ Name: 'GraphsSweptCount', Value: 1, Type: 'Output' });
                        p.Params.push({ Name: 'CandidatePairsJudged', Value: 4, Type: 'Output' });
                        p.Params.push({ Name: 'ContradictionsFound', Value: 2, Type: 'Output' });
                        p.Params.push({ Name: 'TotalCostUSD', Value: 0.0125, Type: 'Output' });
                        return { Success: true, ResultCode: 'SUCCESS', Message: 'Found 2 ICF contradictions' };
                    }),
                };
            }
            return origCreate(baseClass as never, key, ...args);
        });

        const provider = { Applications: [], RunView: vi.fn(async () => ({ Success: true, Results: [] })) } as unknown as IMetadataProvider;

        const { payload, visitedSteps } = await executeRealFlowGraph(
            {
                RunAutotag: true,
                RunEntityVectorSync: true,
                RunCanonVectorSync: false,
                RunContradictionSweep: true,
                DryRun: false,
            },
            provider,
            CLAIRE_USER,
        );

        expect(calls).toEqual(['autotag', 'vectorize-entity', 'sweep-contradictions']);
        expect(visitedSteps).toEqual([
            'Ingest and Autotag Sources',
            'Sync Knowledge and Canon Vectors',
            'Sweep Canon Contradictions',
            'Route Canon Steward Review',
            'Finalize Knowledge Hub Cycle',
        ]);
        expect(payload.ContradictionsFound).toBe(2);
        expect(payload.StewardReviewRouted).toBe(true);
        expect(payload.StewardReviewQueueCount).toBe(2);
        expect(payload.CycleFinalized).toBe(true);
        expect(payload.TotalCostUSD).toBe(0.0125);
        expect(payload.OverallSuccess).toBe(true);
    });

    it('skips Step 4 Steward Review when zero contradictions are proposed', async () => {
        const origCreate = MJGlobal.Instance.ClassFactory.CreateInstance.bind(MJGlobal.Instance.ClassFactory);
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation(
            (baseClass: unknown, key?: string, ...args: unknown[]) => {
                if (key === '__AutotagAndVectorizeContent' || key === '__VectorizeEntity') {
                    return { Run: vi.fn(async () => ({ Success: true, ResultCode: 'SUCCESS' })) };
                }
                if (key === 'Sweep Canon Contradictions') {
                    return {
                        Run: vi.fn(async (p: RunActionParams) => {
                            p.Params.push({ Name: 'GraphsSweptCount', Value: 1, Type: 'Output' });
                            p.Params.push({ Name: 'ContradictionsFound', Value: 0, Type: 'Output' });
                            p.Params.push({ Name: 'TotalCostUSD', Value: 0.002, Type: 'Output' });
                            return { Success: true, ResultCode: 'SUCCESS' };
                        }),
                    };
                }
                return origCreate(baseClass as never, key, ...args);
            },
        );

        const provider = { Applications: [], RunView: vi.fn(async () => ({ Success: true, Results: [] })) } as unknown as IMetadataProvider;

        const { payload, visitedSteps } = await executeRealFlowGraph(
            { RunAutotag: true, RunEntityVectorSync: true, RunCanonVectorSync: false, RunContradictionSweep: true },
            provider,
            CLAIRE_USER,
        );

        expect(visitedSteps).toEqual([
            'Ingest and Autotag Sources',
            'Sync Knowledge and Canon Vectors',
            'Sweep Canon Contradictions',
            'Finalize Knowledge Hub Cycle',
        ]);
        expect(payload.StewardReviewRouted).toBeUndefined();
        expect(payload.CycleFinalized).toBe(true);
        expect(payload.OverallSuccess).toBe(true);
    });

    it('suppresses all writes cleanly end-to-end when DryRun=true', async () => {
        const provider = { Applications: [], RunView: vi.fn(async () => ({ Success: true, Results: [] })) } as unknown as IMetadataProvider;
        const { payload, visitedSteps } = await executeRealFlowGraph({ DryRun: true }, provider, CLAIRE_USER);

        expect(visitedSteps).toEqual([
            'Ingest and Autotag Sources',
            'Sync Knowledge and Canon Vectors',
            'Sweep Canon Contradictions',
            'Finalize Knowledge Hub Cycle',
        ]);
        expect(payload.IngestSkipped).toBe(true);
        expect(payload.VectorSyncSkipped).toBe(true);
        expect(payload.SweepSkipped).toBe(true);
        expect(payload.CycleFinalized).toBe(true);
        expect(payload.TotalCostUSD).toBe(0);
    });

    it('resolves KnowledgeHub.IngestionWorkflow org override and handles explicit disable & fail-closed misconfiguration', async () => {
        const customId = '90000000-0000-4000-8000-000000000099';
        const provider = {
            Applications: [],
            RunView: vi.fn(async (q: { EntityName: string }) => {
                if (q.EntityName === 'MJ: AI Agent Types') {
                    return { Success: true, Results: [{ ID: FLOW_TYPE_ID, Name: 'Flow' }] };
                }
                if (q.EntityName === 'MJ: AI Agents') {
                    return {
                        Success: true,
                        Results: [{ ID: customId, Name: 'ICF Custom Knowledge Flow', Status: 'Active', TypeID: FLOW_TYPE_ID }],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const runAgent = vi.fn(async (p) => ({
            success: true,
            agentRun: { ID: 'run-kh-1' },
            payload: { ...(p.payload ?? {}), CycleFinalized: true, ContradictionsFound: 1, TotalCostUSD: 0.01 },
        }));

        const overridden = await RunKnowledgeHubIngestionWorkflow({
            Provider: provider,
            ContextUser: CLAIRE_USER,
            ExplicitSettingValue: customId,
            RunAgent: runAgent as never,
        });
        expect(overridden.Success).toBe(true);
        expect(overridden.WorkflowAgentID).toBe(customId);
        expect(overridden.ResolutionSource).toBe('application-setting-id');

        const disabled = await RunKnowledgeHubIngestionWorkflow({
            Provider: provider,
            ContextUser: CLAIRE_USER,
            ExplicitSettingValue: 'disabled',
            RunAgent: runAgent as never,
        });
        expect(disabled.Success).toBe(true);
        expect(disabled.DisabledBySetting).toBe(true);
        expect(disabled.Executed).toBe(false);

        const brokenProvider = {
            Applications: [],
            RunView: vi.fn(async () => ({ Success: true, Results: [] })),
        } as unknown as IMetadataProvider;
        const misconfigured = await RunKnowledgeHubIngestionWorkflow({
            Provider: brokenProvider,
            ContextUser: CLAIRE_USER,
            ExplicitSettingValue: 'Missing ICF Knowledge Flow',
            RunAgent: runAgent as never,
        });
        expect(misconfigured.Success).toBe(false);
        expect(misconfigured.IsMisconfigured).toBe(true);
    });

    it('supports priority-2 BaseAction subclassing to override ONLY the steward review step', async () => {
        const customRoutedCounts: number[] = [];

        @RegisterClass(BaseAction, KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.RouteStewardReview, 2)
        class ICFCustomStewardReviewAction extends KnowledgeHubRouteStewardReviewAction {
            protected override async RouteStewardReview(context: {
                readonly ContradictionsFound: number;
                readonly GraphsSweptCount: number;
                readonly DryRun: boolean;
            }) {
                customRoutedCounts.push(context.ContradictionsFound);
                return {
                    Success: true,
                    Routed: true,
                    QueueCount: context.ContradictionsFound,
                    Message: `Routed ${context.ContradictionsFound} ICF contradictions to #cheese-stewards.`,
                };
            }
        }
        expect(ICFCustomStewardReviewAction).toBeDefined();
        expect(ActionEngineServer).toBeDefined();

        const resolved = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
            BaseAction,
            KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.RouteStewardReview,
        );
        expect(resolved).toBeInstanceOf(ICFCustomStewardReviewAction);

        const params: RunActionParams = {
            Action: { ID: 'a1', Name: KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.RouteStewardReview } as never,
            ContextUser: CLAIRE_USER,
            Provider: {} as IMetadataProvider,
            Params: [
                { Name: 'ContradictionsFound', Value: 3, Type: 'Input' },
                { Name: 'GraphsSweptCount', Value: 1, Type: 'Input' },
            ],
            Filters: [],
        };
        const res: ActionResultSimple = await resolved!.Run(params);
        expect(res.Success).toBe(true);
        expect(res.Message).toContain('#cheese-stewards');
        expect(customRoutedCounts).toEqual([3]);
    });
});
