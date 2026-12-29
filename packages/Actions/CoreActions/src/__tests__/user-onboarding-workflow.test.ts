import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import { FlowAgentType } from '@memberjunction/ai-agents';
import {
    CompileFlowToTaskGraph,
    ValidateTaskGraphSpec,
    type FlowCompilerPath,
    type FlowCompilerStep,
} from '@memberjunction/ai-core-plus';
import {
    DEFAULT_USER_ONBOARDING_WORKFLOW_NAME,
    USER_ONBOARDING_WORKFLOW_ACTION_NAMES,
    USER_ONBOARDING_WORKFLOW_SETTING_NAME,
    UsersEvaluateOnboardingPolicyAction,
    UsersFinalizeOnboardingAction,
    UsersLinkOnboardingProfileAction,
    UsersRunOnboardingWorkflowAction,
    UsersSendWelcomeNoticeAction,
    RunUserOnboardingWorkflow,
    type UserOnboardingWorkflowPayload,
} from '../custom/user-management/user-onboarding-workflow.actions';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '../../../../..');
const FLOW_JSON_PATH = path.join(REPO_ROOT, 'metadata/agents/.user-post-creation-onboarding-workflow.json');
const ACTIONS_JSON_PATH = path.join(REPO_ROOT, 'metadata/actions/.user-onboarding-workflow-actions.json');
const SETTING_JSON_PATH = path.join(REPO_ROOT, 'metadata/application-settings/.user-onboarding-workflow-setting.json');

const FLOW_TYPE_ID = '94000000-0000-4000-8000-000000000001';
const CLAIRE_USER_ID = '94000000-0000-4000-8000-000000000010';
const SYSTEM_USER = {
    ID: '94000000-0000-4000-8000-000000000099',
    Name: 'System',
    Email: 'system@cheese-federation.org',
} as unknown as UserInfo;

interface RawFlowDoc {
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

interface RawActionDoc {
    fields: { Name: string; DriverClass: string };
    primaryKey: { ID: string };
}

function loadFlowGraph(): {
    agentName: string;
    steps: FlowCompilerStep[];
    paths: FlowCompilerPath[];
    actionsById: Map<string, RawActionDoc>;
} {
    const [agentDoc] = JSON.parse(fs.readFileSync(FLOW_JSON_PATH, 'utf8')) as RawFlowDoc[];
    const actionDocs = JSON.parse(fs.readFileSync(ACTIONS_JSON_PATH, 'utf8')) as RawActionDoc[];
    const actionByName = new Map(actionDocs.map((a) => [a.fields.Name, a]));
    const actionsById = new Map(actionDocs.map((a) => [a.primaryKey.ID, a]));
    const rawSteps = agentDoc.relatedEntities?.['MJ: AI Agent Steps'] ?? [];
    const stepIdByName = new Map(rawSteps.map((s) => [String(s.fields.Name), s.primaryKey.ID]));

    const steps: FlowCompilerStep[] = [];
    const paths: FlowCompilerPath[] = [];

    for (const s of rawSteps) {
        const actionName = String(s.fields.ActionID ?? '').replace('@lookup:MJ: Actions.Name=', '');
        const matched = actionByName.get(actionName);
        if (!matched) throw new Error(`Missing action metadata for ${actionName}`);
        steps.push({
            ID: s.primaryKey.ID,
            Name: String(s.fields.Name),
            StepType: String(s.fields.StepType) as 'Action',
            StartingStep: Boolean(s.fields.StartingStep),
            ActionID: matched.primaryKey.ID,
            ActionInputMapping: JSON.stringify(s.fields.ActionInputMapping ?? {}),
            ActionOutputMapping: JSON.stringify(s.fields.ActionOutputMapping ?? {}),
            Status: 'Active',
        });
        for (const p of s.relatedEntities?.['MJ: AI Agent Step Paths'] ?? []) {
            const destName = String(p.fields.DestinationStepID ?? '')
                .replace('@lookup:MJ: AI Agent Steps.Name=', '')
                .split('&')[0];
            const destId = stepIdByName.get(destName);
            if (!destId) throw new Error(`Missing destination step ${destName}`);
            paths.push({
                ID: p.primaryKey.ID,
                OriginStepID: s.primaryKey.ID,
                DestinationStepID: destId,
                Condition: (p.fields.Condition as string | null) ?? null,
                Priority: Number(p.fields.Priority ?? 100),
            });
        }
    }

    return { agentName: String(agentDoc.fields.Name), steps, paths, actionsById };
}

async function executeFlow(
    initialPayload: UserOnboardingWorkflowPayload,
    provider: IMetadataProvider,
): Promise<{ payload: UserOnboardingWorkflowPayload; visitedSteps: string[] }> {
    const graph = loadFlowGraph();
    const flowType = new FlowAgentType();
    const payload: UserOnboardingWorkflowPayload = { ...initialPayload };
    const visitedSteps: string[] = [];

    let currentStep = graph.steps.find((s) => s.StartingStep);
    let guard = 0;

    while (currentStep && guard < 15) {
        guard++;
        visitedSteps.push(currentStep.Name);

        const actionMeta = graph.actionsById.get(currentStep.ActionID ?? '');
        if (!actionMeta) throw new Error(`Missing action for ${currentStep.Name}`);
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
            BaseAction,
            actionMeta.fields.DriverClass,
        );
        if (!instance) throw new Error(`Unregistered action ${actionMeta.fields.DriverClass}`);

        const inMap = JSON.parse(currentStep.ActionInputMapping ?? '{}') as Record<string, string>;
        const outMap = JSON.parse(currentStep.ActionOutputMapping ?? '{}') as Record<string, string>;
        const paramsList: RunActionParams['Params'] = [];
        for (const [k, expr] of Object.entries(inMap)) {
            const field = expr.startsWith('payload.') ? expr.slice('payload.'.length) : expr;
            if (payload[field] !== undefined) {
                paramsList.push({ Name: k, Value: payload[field], Type: 'Input' });
            }
        }

        await instance.Run({
            Action: { ID: actionMeta.primaryKey.ID, Name: actionMeta.fields.Name } as never,
            ContextUser: SYSTEM_USER,
            Provider: provider,
            Params: paramsList,
            Filters: [],
        });

        for (const [outParam, targetKey] of Object.entries(outMap)) {
            const found = paramsList.find((p) => p.Name === outParam);
            if (found !== undefined) {
                payload[targetKey] = found.Value;
            }
        }

        const outgoing = graph.paths
            .filter((p) => p.OriginStepID === currentStep?.ID)
            .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0));
        let nextStep: FlowCompilerStep | undefined;
        for (const edge of outgoing) {
            const evalRes = edge.Condition
                ? (
                    flowType as unknown as {
                        _conditionEvaluator: {
                            Evaluate: (c: string, ctx: Record<string, unknown>) => { Success: boolean; Value?: unknown };
                        };
                    }
                )._conditionEvaluator.Evaluate(edge.Condition, { payload })
                : { Success: true, Value: true };
            if (evalRes.Success && evalRes.Value) {
                nextStep = graph.steps.find((s) => s.ID === edge.DestinationStepID);
                break;
            }
        }
        currentStep = nextStep;
    }

    return { payload, visitedSteps };
}

describe('C4: Users Post-Creation Onboarding Workflow', () => {
    beforeEach(() => {
        expect(UsersRunOnboardingWorkflowAction).toBeDefined();
        expect(UsersEvaluateOnboardingPolicyAction).toBeDefined();
        expect(UsersLinkOnboardingProfileAction).toBeDefined();
        expect(UsersSendWelcomeNoticeAction).toBeDefined();
        expect(UsersFinalizeOnboardingAction).toBeDefined();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('ships valid Flow, Action, and Application Setting metadata with valid @lookup syntax', () => {
        const graph = loadFlowGraph();
        expect(graph.agentName).toBe(DEFAULT_USER_ONBOARDING_WORKFLOW_NAME);
        expect(graph.steps).toHaveLength(4);
        expect(graph.paths).toHaveLength(4);

        const compiled = CompileFlowToTaskGraph(graph.steps, graph.paths, {
            WorkflowName: graph.agentName,
            ResolveActionName: (id) => graph.actionsById.get(id)?.fields.Name ?? null,
            ResolveAgentName: () => null,
            ResolvePromptName: () => null,
        });
        expect(compiled.Errors).toEqual([]);
        const validation = ValidateTaskGraphSpec(compiled.Spec);
        expect(validation.Valid).toBe(true);
        expect(validation.Errors).toEqual([]);

        const [setting] = JSON.parse(fs.readFileSync(SETTING_JSON_PATH, 'utf8')) as Array<{
            fields: { Name: string; Value: string };
        }>;
        expect(setting.fields.Name).toBe(USER_ONBOARDING_WORKFLOW_SETTING_NAME);
        expect(setting.fields.Value).toContain(DEFAULT_USER_ONBOARDING_WORKFLOW_NAME);

        // Ensure zero stray '&' in @lookup strings across all 3 C4 metadata files
        const collectLookups = (node: unknown, out: string[] = []): string[] => {
            if (typeof node === 'string' && node.startsWith('@lookup:')) out.push(node);
            else if (Array.isArray(node)) node.forEach((v) => collectLookups(v, out));
            else if (node && typeof node === 'object') Object.values(node).forEach((v) => collectLookups(v, out));
            return out;
        };
        for (const fp of [FLOW_JSON_PATH, ACTIONS_JSON_PATH, SETTING_JSON_PATH]) {
            for (const lookup of collectLookups(JSON.parse(fs.readFileSync(fp, 'utf8')))) {
                const body = lookup.slice('@lookup:'.length).split('?')[0];
                const criteria = body.slice(body.indexOf('.') + 1);
                for (const pair of criteria.split('&')) {
                    expect(pair.indexOf('='), `Malformed @lookup pair '${pair}' in ${lookup}`).toBeGreaterThan(0);
                }
            }
        }
    });

    it('runs full 4-step onboarding Flow when LinkedRecordType=None (unlinked user)', async () => {
        const provider = {
            RunView: vi.fn(async () => ({
                Success: true,
                Results: [
                    {
                        ID: CLAIRE_USER_ID,
                        Email: 'claire.dubois@cheese-federation.org',
                        IsActive: true,
                        Type: 'User',
                        LinkedRecordType: 'None',
                    },
                ],
            })),
        } as unknown as IMetadataProvider;

        const { payload, visitedSteps } = await executeFlow(
            { UserID: CLAIRE_USER_ID, SendWelcomeEmail: true, DryRun: false },
            provider,
        );

        expect(visitedSteps).toEqual([
            'Evaluate Onboarding Policy',
            'Link Onboarding Profile',
            'Send Welcome Notice',
            'Finalize User Onboarding',
        ]);
        expect(payload.NeedsProfileLink).toBe(true);
        expect(payload.WelcomeSent).toBe(true);
        expect(payload.OnboardingFinalized).toBe(true);
        expect(payload.OverallSuccess).toBe(true);
    });

    it('skips Step 2 Link Onboarding Profile when user already has a linked record', async () => {
        const provider = {
            RunView: vi.fn(async () => ({
                Success: true,
                Results: [
                    {
                        ID: CLAIRE_USER_ID,
                        Email: 'claire.dubois@cheese-federation.org',
                        IsActive: true,
                        Type: 'User',
                        LinkedRecordType: 'Employee',
                        LinkedEntityID: '94000000-0000-4000-8000-000000000020',
                        LinkedEntityRecordID: '94000000-0000-4000-8000-000000000021',
                    },
                ],
            })),
        } as unknown as IMetadataProvider;

        const { payload, visitedSteps } = await executeFlow(
            { UserID: CLAIRE_USER_ID, SendWelcomeEmail: true, DryRun: false },
            provider,
        );

        expect(visitedSteps).toEqual([
            'Evaluate Onboarding Policy',
            'Send Welcome Notice',
            'Finalize User Onboarding',
        ]);
        expect(payload.NeedsProfileLink).toBe(false);
        expect(payload.WelcomeSent).toBe(true);
        expect(payload.OnboardingFinalized).toBe(true);
    });

    it('halts cleanly on inactive user (PolicyBlocked=true) and entrypoint fails closed', async () => {
        const provider = {
            RunView: vi.fn(async () => ({
                Success: true,
                Results: [
                    {
                        ID: CLAIRE_USER_ID,
                        Email: 'claire.dubois@cheese-federation.org',
                        IsActive: false,
                        Type: 'User',
                        LinkedRecordType: 'None',
                    },
                ],
            })),
        } as unknown as IMetadataProvider;

        const { payload, visitedSteps } = await executeFlow({ UserID: CLAIRE_USER_ID }, provider);
        expect(visitedSteps).toEqual(['Evaluate Onboarding Policy']);
        expect(payload.PolicyBlocked).toBe(true);
        expect(payload.OnboardingFinalized).toBeUndefined();

        class BlockedRunnerAction extends UsersRunOnboardingWorkflowAction {
            protected override async ExecuteWorkflow() {
                return {
                    Success: true,
                    Executed: true,
                    DisabledBySetting: false,
                    IsMisconfigured: false,
                    FallbackUsed: false,
                    WorkflowAgentName: DEFAULT_USER_ONBOARDING_WORKFLOW_NAME,
                    Payload: { UserID: CLAIRE_USER_ID, PolicyBlocked: true },
                };
            }
        }
        const entryRes = await new BlockedRunnerAction().Run({
            Action: { ID: 'a-onb', Name: USER_ONBOARDING_WORKFLOW_ACTION_NAMES.RunWorkflow } as never,
            ContextUser: SYSTEM_USER,
            Provider: provider,
            Params: [{ Name: 'UserID', Value: CLAIRE_USER_ID, Type: 'Input' }],
            Filters: [],
        });
        expect(entryRes.Success).toBe(false);
        expect(entryRes.ResultCode).toBe('WORKFLOW_BLOCKED');
    });

    it('supports Users.OnboardingWorkflow org setting override, disable opt-out, and priority-2 profile linker override', async () => {
        const customFlowId = '94000000-0000-4000-8000-000000000088';
        const provider = {
            Applications: [],
            RunView: vi.fn(async (q: { EntityName: string }) => {
                if (q.EntityName === 'MJ: AI Agent Types') return { Success: true, Results: [{ ID: FLOW_TYPE_ID, Name: 'Flow' }] };
                if (q.EntityName === 'MJ: AI Agents') {
                    return {
                        Success: true,
                        Results: [{ ID: customFlowId, Name: 'ICF Member Onboarding Flow', Status: 'Active', TypeID: FLOW_TYPE_ID }],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const runAgent = vi.fn(async (p) => ({
            success: true,
            agentRun: { ID: 'run-onb-1' },
            payload: { ...(p.payload ?? {}), OnboardingFinalized: true, ProfileLinked: true, WelcomeSent: true },
        }));

        const overridden = await RunUserOnboardingWorkflow({
            Provider: provider,
            ContextUser: SYSTEM_USER,
            Payload: { UserID: CLAIRE_USER_ID },
            ExplicitSettingValue: customFlowId,
            RunAgent: runAgent as never,
        });
        expect(overridden.Success).toBe(true);
        expect(overridden.WorkflowAgentID).toBe(customFlowId);

        const disabled = await RunUserOnboardingWorkflow({
            Provider: provider,
            ContextUser: SYSTEM_USER,
            Payload: { UserID: CLAIRE_USER_ID },
            ExplicitSettingValue: 'disabled',
            RunAgent: runAgent as never,
        });
        expect(disabled.Success).toBe(true);
        expect(disabled.DisabledBySetting).toBe(true);

        const linkedUsers: string[] = [];
        @RegisterClass(BaseAction, USER_ONBOARDING_WORKFLOW_ACTION_NAMES.LinkProfile, 2)
        class ICFPeopleProfileLinkerAction extends UsersLinkOnboardingProfileAction {
            protected override async LinkProfile(p: RunActionParams) {
                const uid = String(p.Params.find((x) => x.Name === 'UserID')?.Value ?? '');
                linkedUsers.push(uid);
                return {
                    Success: true,
                    Blocked: false,
                    PartialFailure: false,
                    ProfileLinked: true,
                    Message: `Linked ICF Common: People record for user ${uid}.`,
                    ResultCode: 'SUCCESS',
                };
            }
        }
        expect(ICFPeopleProfileLinkerAction).toBeDefined();

        const resolved = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
            BaseAction,
            USER_ONBOARDING_WORKFLOW_ACTION_NAMES.LinkProfile,
        );
        const linkRes: ActionResultSimple = await resolved!.Run({
            Action: { ID: 'a-link', Name: USER_ONBOARDING_WORKFLOW_ACTION_NAMES.LinkProfile } as never,
            ContextUser: SYSTEM_USER,
            Provider: provider,
            Params: [{ Name: 'UserID', Value: CLAIRE_USER_ID, Type: 'Input' }],
            Filters: [],
        });
        expect(linkRes.Success).toBe(true);
        expect(linkedUsers).toEqual([CLAIRE_USER_ID]);
    });
});
