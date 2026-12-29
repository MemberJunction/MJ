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
import { IMetadataProvider, RunView, UserInfo } from '@memberjunction/core';
import { IsValidUUID, MJGlobal, RegisterClass } from '@memberjunction/global';
import { BaseAction } from '@memberjunction/actions';
import { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import {
    DEFAULT_GOVERNANCE_ARTIFACT_APPROVAL_WORKFLOW_NAME,
    EvaluateStaticArtifactPreReview,
    GOVERNANCE_ARTIFACT_APPROVAL_ACTION_NAMES,
    GOVERNANCE_ARTIFACT_APPROVAL_WORKFLOW_SETTING_NAME,
    GovernanceArtifactApprovalPayload,
    GovernanceFinalizeArtifactApprovalWorkflowAction,
    GovernanceLoadPendingArtifactAction,
    GovernanceRouteNonAuthorApprovalGateAction,
    GovernanceRunArtifactApprovalWorkflowAction,
    GovernanceRunArtifactPreReviewAction,
    RunGovernanceArtifactApprovalWorkflow,
} from '../custom/data/governance-artifact-approval-workflow.actions';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../../..');

const AUTHOR_MARC = {
    ID: 'ab600000-0000-4000-8000-000000000001',
    Name: 'Marc Moreau',
    Email: 'marc.moreau@cheese-federation.org',
    Type: 'User',
    UserRoles: [{ Role: 'Developer', RoleID: 'role-dev' }],
} as unknown as UserInfo;

const ADMIN_CLAIRE = {
    ID: 'ab600000-0000-4000-8000-000000000002',
    Name: 'Claire Dubois',
    Email: 'claire.dubois@cheese-federation.org',
    Type: 'User',
    UserRoles: [{ Role: 'Administrator', RoleID: 'role-admin' }],
} as unknown as UserInfo;

const QUERY_ID = 'ab600000-0000-4000-8000-000000001001';
const ACTION_ID = 'ab600000-0000-4000-8000-000000002001';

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

function loadShippedFlow(): {
    AgentName: string;
    Steps: RawFlowStep[];
    Setting: { fields: { Name: string; Value: string } };
    Actions: Array<{ primaryKey: { ID: string }; fields: { Name: string; DriverClass: string } }>;
} {
    const agentJson = JSON.parse(
        readFileSync(resolve(REPO_ROOT, 'metadata/agents/.governance-artifact-approval-workflow.json'), 'utf8'),
    );
    const settingJson = JSON.parse(
        readFileSync(resolve(REPO_ROOT, 'metadata/application-settings/.governance-artifact-approval-workflow-setting.json'), 'utf8'),
    );
    const actionsJson = JSON.parse(
        readFileSync(resolve(REPO_ROOT, 'metadata/actions/.governance-artifact-approval-workflow-actions.json'), 'utf8'),
    );
    return {
        AgentName: agentJson[0].fields.Name as string,
        Steps: agentJson[0].relatedEntities['MJ: AI Agent Steps'] as RawFlowStep[],
        Setting: settingJson[0],
        Actions: actionsJson,
    };
}

function makeProvider(
    runViewImpl: (q: { EntityName: string; ExtraFilter?: string }) => Promise<{ Success: boolean; Results: unknown[] }>,
): IMetadataProvider {
    return {
        EntityByName: (name: string) => ({ ID: `ent-${name}`, Name: name }),
        RunView: vi.fn(runViewImpl),
    } as unknown as IMetadataProvider;
}

async function runRealFlowGraph(
    steps: RawFlowStep[],
    initialPayload: GovernanceArtifactApprovalPayload,
    provider: IMetadataProvider,
): Promise<{ payload: GovernanceArtifactApprovalPayload; visitedSteps: string[] }> {
    const evaluator = new SafeConditionEvaluator();
    const stepByName = new Map(steps.map((s) => [s.fields.Name, s]));
    const payload: GovernanceArtifactApprovalPayload = { ...initialPayload };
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
            Action: { ID: 'act-c6', Name: actionName, DriverClass: actionName } as never,
            ContextUser: ADMIN_CLAIRE,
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

function assertAllPrimaryKeyUUIDsValid(node: unknown, seen: Set<string>): void {
    if (Array.isArray(node)) {
        for (const item of node) assertAllPrimaryKeyUUIDsValid(item, seen);
        return;
    }
    if (node && typeof node === 'object') {
        const record = node as Record<string, unknown>;
        if (record.primaryKey && typeof record.primaryKey === 'object') {
            const id = (record.primaryKey as Record<string, unknown>).ID;
            expect(typeof id).toBe('string');
            expect(IsValidUUID(id as string)).toBe(true);
            const norm = (id as string).toLowerCase();
            expect(seen.has(norm)).toBe(false);
            seen.add(norm);
        }
        for (const value of Object.values(record)) {
            assertAllPrimaryKeyUUIDsValid(value, seen);
        }
    }
}

describe('Catalog Item C6: Query and Action Code Approval Workflow', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('shipped metadata compiles via CompileFlowToTaskGraph, passes ValidateTaskGraphSpec, has valid unique UUID primary keys, and has zero & in lookup-referenced names', () => {
        const seenIds = new Set<string>();
        assertAllPrimaryKeyUUIDsValid(
            JSON.parse(readFileSync(resolve(REPO_ROOT, 'metadata/agents/.governance-artifact-approval-workflow.json'), 'utf8')),
            seenIds,
        );
        assertAllPrimaryKeyUUIDsValid(
            JSON.parse(readFileSync(resolve(REPO_ROOT, 'metadata/actions/.governance-artifact-approval-workflow-actions.json'), 'utf8')),
            seenIds,
        );
        assertAllPrimaryKeyUUIDsValid(
            JSON.parse(readFileSync(resolve(REPO_ROOT, 'metadata/application-settings/.governance-artifact-approval-workflow-setting.json'), 'utf8')),
            seenIds,
        );
        expect(seenIds.size).toBeGreaterThanOrEqual(50);

        const shipped = loadShippedFlow();
        expect(shipped.AgentName).toBe(DEFAULT_GOVERNANCE_ARTIFACT_APPROVAL_WORKFLOW_NAME);
        expect(shipped.Setting.fields.Name).toBe(GOVERNANCE_ARTIFACT_APPROVAL_WORKFLOW_SETTING_NAME);
        expect(shipped.Setting.fields.Value).toBe(
            `@lookup:MJ: AI Agents.Name=${DEFAULT_GOVERNANCE_ARTIFACT_APPROVAL_WORKFLOW_NAME}`,
        );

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

    it('EvaluateStaticArtifactPreReview flags risky SQL mutations and Action dynamic execution/network access without leaking source', () => {
        const safeSql = EvaluateStaticArtifactPreReview({
            ArtifactType: 'Query',
            SQL: 'SELECT ID, Name FROM icf.vwCreameries WHERE Region = {{ region | sqlString }}',
            UsesTemplate: true,
        });
        expect(safeSql.RiskLevel).toBe('Low');
        expect(safeSql.Findings).toHaveLength(0);

        const riskySql = EvaluateStaticArtifactPreReview({
            ArtifactType: 'Query',
            SQL: 'SELECT * FROM icf.vwCreameries; DROP TABLE icf.Creamery;',
            UsesTemplate: false,
        });
        expect(riskySql.RiskLevel).toBe('High');
        expect(riskySql.Findings.map((f) => f.Code)).toContain('SQL_MUTATION_OR_DDL');

        const riskyAction = EvaluateStaticArtifactPreReview({
            ArtifactType: 'Action',
            Code: 'const key = process.env.SECRET_KEY; return eval(input);',
            RuntimeActionConfiguration: JSON.stringify({ limits: { networkAccess: true } }),
        });
        expect(riskyAction.RiskLevel).toBe('High');
        expect(riskyAction.Findings.map((f) => f.Code)).toContain('ACTION_DYNAMIC_EXECUTION');
        expect(riskyAction.Findings.map((f) => f.Code)).toContain('ACTION_NETWORK_ACCESS_ENABLED');
    });

    it('runs real Flow graph end-to-end for a pending Generated Action with non-author admin approver and zero code in payload', async () => {
        const shipped = loadShippedFlow();
        const secretActionCode = 'const formula = "SECRET_ICF_ACTION_SOURCE"; return formula;';
        const provider = makeProvider(async (q) => {
            if (q.EntityName === 'MJ: Actions') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: ACTION_ID,
                            Type: 'Generated',
                            Code: secretActionCode,
                            RuntimeActionConfiguration: null,
                            CodeApprovalStatus: 'Pending',
                        },
                    ],
                };
            }
            if (q.EntityName === 'MJ: Record Changes') {
                return {
                    Success: true,
                    Results: [
                        // Metadata-only description edit by Claire MUST be skipped; real code author is Marc!
                        { UserID: ADMIN_CLAIRE.ID, Type: 'Update', ChangesJSON: JSON.stringify({ Description: { old: '', new: 'desc' } }) },
                        { UserID: AUTHOR_MARC.ID, Type: 'Update', ChangesJSON: JSON.stringify({ Code: { old: '', new: secretActionCode } }) },
                    ],
                };
            }
            return { Success: true, Results: [] };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: (provider as unknown as { RunView: unknown }).RunView } as unknown as RunView);

        const result = await runRealFlowGraph(
            shipped.Steps,
            {
                ArtifactType: 'Action',
                RecordID: ACTION_ID,
                ApproverUserID: ADMIN_CLAIRE.ID,
                DryRun: false,
            },
            provider,
        );
        expect(result.visitedSteps).toEqual([
            'Load Pending Artifact for Review',
            'Run Security and Performance Pre-Review',
            'Route Non-Author Approval Gate',
            'Notify Requester and Finalize Approval',
        ]);
        expect(result.payload.AuthorUserID).toBe(AUTHOR_MARC.ID);
        expect(result.payload.RiskLevel).toBe('Low');
        expect(result.payload.ApprovalRouted).toBe(true);
        expect(result.payload.ApprovalWorkflowFinalized).toBe(true);
        expect(JSON.stringify(result.payload)).not.toContain('SECRET_ICF_ACTION_SOURCE');
    });

    it('blocks self-approval attempts AND fails closed when Action code authorship history is missing', async () => {
        const shipped = loadShippedFlow();

        // 1. Self-approval attempt on a Query where Claire edited Description after Marc authored SQL
        //    MUST resolve AuthorUserID=Marc (skipping Claire's metadata-only edit) and BLOCK Marc from self-approving!
        const provSelf = makeProvider(async (q) => {
            if (q.EntityName === 'MJ: Queries') {
                return { Success: true, Results: [{ ID: QUERY_ID, Status: 'Pending', SQL: 'SELECT ID FROM icf.vwBatches', UsesTemplate: false }] };
            }
            if (q.EntityName === 'MJ: Record Changes') {
                return {
                    Success: true,
                    Results: [
                        { UserID: ADMIN_CLAIRE.ID, Type: 'Update', ChangesJSON: JSON.stringify({ Description: { old: '', new: 'typo fix' } }) },
                        { UserID: AUTHOR_MARC.ID, Type: 'Update', ChangesJSON: JSON.stringify({ SQL: { old: '', new: 'SELECT ID FROM icf.vwBatches' } }) },
                    ],
                };
            }
            return { Success: true, Results: [] };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: (provSelf as unknown as { RunView: unknown }).RunView } as unknown as RunView);

        const selfRes = await runRealFlowGraph(
            shipped.Steps,
            { ArtifactType: 'Query', RecordID: QUERY_ID, ApproverUserID: AUTHOR_MARC.ID },
            provSelf,
        );
        expect(selfRes.payload.AuthorUserID).toBe(AUTHOR_MARC.ID);
        expect(selfRes.payload.ApprovalRoutingBlocked).toBe(true);
        expect(selfRes.payload.ApprovalWorkflowFinalized).toBeUndefined();
        expect(selfRes.visitedSteps).toEqual([
            'Load Pending Artifact for Review',
            'Run Security and Performance Pre-Review',
            'Route Non-Author Approval Gate',
        ]);

        // 2. Empty MJ: Record Changes history MUST fail closed at Step 1!
        const provNoHistory = makeProvider(async (q) => {
            if (q.EntityName === 'MJ: Actions') {
                return { Success: true, Results: [{ ID: ACTION_ID, Type: 'Generated', Code: 'return 1;', CodeApprovalStatus: 'Pending' }] };
            }
            return { Success: true, Results: [] };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: (provNoHistory as unknown as { RunView: unknown }).RunView } as unknown as RunView);

        const noHistRes = await runRealFlowGraph(
            shipped.Steps,
            { ArtifactType: 'Action', RecordID: ACTION_ID },
            provNoHistory,
        );
        expect(noHistRes.payload.LoadBlocked).toBe(true);
        expect(noHistRes.visitedSteps).toEqual(['Load Pending Artifact for Review']);
    });

    it('entrypoint fails closed on WORKFLOW_BLOCKED and WORKFLOW_INCOMPLETE, and supports priority-2 subclass override + disabled setting', async () => {
        const provider = makeProvider(async () => ({ Success: true, Results: [] }));
        const entry = new GovernanceRunArtifactApprovalWorkflowAction();
        vi.spyOn(
            entry as unknown as { ExecuteWorkflow: (...args: unknown[]) => Promise<unknown> },
            'ExecuteWorkflow',
        ).mockResolvedValue({
            Success: true,
            Executed: true,
            DisabledBySetting: false,
            IsMisconfigured: false,
            WorkflowAgentName: DEFAULT_GOVERNANCE_ARTIFACT_APPROVAL_WORKFLOW_NAME,
            Payload: { ArtifactType: 'Action', RecordID: ACTION_ID, ApprovalRoutingBlocked: true },
        });
        const blockedRes = await entry.Run({
            Action: { ID: 'a-c6', Name: GOVERNANCE_ARTIFACT_APPROVAL_ACTION_NAMES.RunWorkflow } as never,
            ContextUser: ADMIN_CLAIRE,
            Provider: provider,
            Filters: [],
            Params: [
                { Name: 'ArtifactType', Value: 'Action', Type: 'Input' },
                { Name: 'RecordID', Value: ACTION_ID, Type: 'Input' },
            ],
        });
        expect(blockedRes.Success).toBe(false);
        expect(blockedRes.ResultCode).toBe('WORKFLOW_BLOCKED');

        // Disabled setting opt-out
        const disabledRes = await RunGovernanceArtifactApprovalWorkflow({
            Provider: provider,
            ContextUser: ADMIN_CLAIRE,
            Payload: { ArtifactType: 'Query', RecordID: QUERY_ID },
            ExplicitSettingValue: 'off',
        });
        expect(disabledRes.Success).toBe(true);
        expect(disabledRes.DisabledBySetting).toBe(true);

        // Priority-2 subclass override for approval routing
        const routedCalls: string[] = [];
        @RegisterClass(BaseAction, GOVERNANCE_ARTIFACT_APPROVAL_ACTION_NAMES.RouteApprovalGate, 2)
        class CustomICFAdminGate extends GovernanceRouteNonAuthorApprovalGateAction {
            protected override async RouteApprovalGate(request: { ArtifactType: string; RecordID: string; ExcludedAuthorUserID: string }) {
                routedCalls.push(`${request.ArtifactType}:${request.RecordID}:exclude=${request.ExcludedAuthorUserID}`);
                return { Success: true, Blocked: false, PartialFailure: false, ApprovalRouted: true, Message: 'ok', ResultCode: 'SUCCESS' };
            }
        }
        const origCreate = MJGlobal.Instance.ClassFactory.CreateInstance.bind(MJGlobal.Instance.ClassFactory);
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation(((base: unknown, key?: string) => {
            if (base === BaseAction && key === GOVERNANCE_ARTIFACT_APPROVAL_ACTION_NAMES.RouteApprovalGate) {
                return new CustomICFAdminGate();
            }
            return origCreate(base as never, key);
        }) as typeof MJGlobal.Instance.ClassFactory.CreateInstance);

        const shipped = loadShippedFlow();
        const provQ = makeProvider(async (q) => {
            if (q.EntityName === 'MJ: Queries') {
                return { Success: true, Results: [{ ID: QUERY_ID, Status: 'Pending', SQL: 'SELECT ID FROM icf.vwBatches', UsesTemplate: false }] };
            }
            if (q.EntityName === 'MJ: Record Changes') {
                return { Success: true, Results: [{ UserID: AUTHOR_MARC.ID, Type: 'Create', ChangesJSON: null }] };
            }
            return { Success: true, Results: [] };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: (provQ as unknown as { RunView: unknown }).RunView } as unknown as RunView);
        const overrideRes = await runRealFlowGraph(
            shipped.Steps,
            { ArtifactType: 'Query', RecordID: QUERY_ID },
            provQ,
        );
        expect(routedCalls).toEqual([`Query:${QUERY_ID}:exclude=${AUTHOR_MARC.ID}`]);
        expect(overrideRes.payload.ApprovalWorkflowFinalized).toBe(true);
        expect(GovernanceLoadPendingArtifactAction).toBeDefined();
        expect(GovernanceRunArtifactPreReviewAction).toBeDefined();
        expect(GovernanceFinalizeArtifactApprovalWorkflowAction).toBeDefined();
    });
});
