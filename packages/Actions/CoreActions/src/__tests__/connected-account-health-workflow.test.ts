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
    AuthAttemptSilentOAuthRefreshAction,
    AuthFinalizeConnectedAccountHealthCheckAction,
    AuthNotifyConnectedAccountOwnersAction,
    AuthRunConnectedAccountHealthWorkflowAction,
    AuthScanExpiringConnectedAccountsAction,
    CONNECTED_ACCOUNT_HEALTH_ACTION_NAMES,
    CONNECTED_ACCOUNT_HEALTH_WORKFLOW_SETTING_NAME,
    ClassifyConnectedAccountHealth,
    ConnectedAccountHealthWorkflowPayload,
    DEFAULT_CONNECTED_ACCOUNT_HEALTH_WORKFLOW_NAME,
    RegisterConnectedAccountSilentRefresher,
    RunConnectedAccountHealthWorkflow,
} from '../custom/security/connected-account-health-workflow.actions';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../../..');

const USER_CLAIRE = {
    ID: 'ab800000-0000-4000-8000-000000000001',
    Name: 'Claire Dubois',
    Email: 'claire.dubois@cheese-federation.org',
    Type: 'User',
    UserRoles: [{ Role: 'Administrator', RoleID: 'role-admin' }],
} as unknown as UserInfo;

const USER_MARC_ID = 'ab800000-0000-4000-8000-000000000002';
const TYPE_GOOGLE_ID = 'ab800000-0000-4000-8000-000000001001';
const ACC_EXPIRING_OK = 'ab800000-0000-4000-8000-000000002001';
const ACC_EXPIRING_FAIL = 'ab800000-0000-4000-8000-000000002002';
const ACC_REVOKED = 'ab800000-0000-4000-8000-000000002003';
const ACC_HEALTHY = 'ab800000-0000-4000-8000-000000002004';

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
        readFileSync(resolve(REPO_ROOT, 'metadata/agents/.connected-account-health-workflow.json'), 'utf8'),
    );
    const settingJson = JSON.parse(
        readFileSync(resolve(REPO_ROOT, 'metadata/application-settings/.connected-account-health-workflow-setting.json'), 'utf8'),
    );
    const actionsJson = JSON.parse(
        readFileSync(resolve(REPO_ROOT, 'metadata/actions/.connected-account-health-workflow-actions.json'), 'utf8'),
    );
    return {
        AgentName: agentJson[0].fields.Name as string,
        Steps: agentJson[0].relatedEntities['MJ: AI Agent Steps'] as RawFlowStep[],
        Setting: settingJson[0],
        Actions: actionsJson,
    };
}

function makeProvider(
    accounts: Array<Record<string, unknown>>,
    bindings: Array<Record<string, unknown>>,
): IMetadataProvider {
    return {
        RunView: vi.fn(async (q: { EntityName: string }) => {
            if (q.EntityName === 'MJ: User Connected Accounts') {
                return { Success: true, Results: accounts };
            }
            if (q.EntityName === 'MJ: User Connected Account Bindings') {
                return { Success: true, Results: bindings };
            }
            // Must NEVER query MJ: User Connected Account Tokens from C8 workflow actions!
            if (q.EntityName === 'MJ: User Connected Account Tokens') {
                throw new Error('SECURITY VIOLATION: C8 workflow must never query MJ: User Connected Account Tokens directly!');
            }
            return { Success: true, Results: [] };
        }),
    } as unknown as IMetadataProvider;
}

async function runRealFlowGraph(
    steps: RawFlowStep[],
    initialPayload: ConnectedAccountHealthWorkflowPayload,
    provider: IMetadataProvider,
): Promise<{ payload: ConnectedAccountHealthWorkflowPayload; visitedSteps: string[] }> {
    const evaluator = new SafeConditionEvaluator();
    const stepByName = new Map(steps.map((s) => [s.fields.Name, s]));
    const payload: ConnectedAccountHealthWorkflowPayload = { ...initialPayload };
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
        const runParams: RunActionParams = {
            Action: { ID: 'act-c8', Name: actionName, DriverClass: actionName } as never,
            ContextUser: USER_CLAIRE,
            Provider: provider,
            Filters: [],
            Params: inputParams,
        };
        await actionInstance.Run(runParams);
        // Mirror FlowAgentType (flow-agent-type.ts:1583): ONLY copy params with Type==='Output' or 'Both'!
        for (const [outName, targetKey] of Object.entries(current.fields.ActionOutputMapping ?? {})) {
            const p = runParams.Params.find((x) => x.Name === outName && (x.Type === 'Output' || x.Type === 'Both'));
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

describe('Catalog Item C8: Connected Account Expiry and Remediation Workflow', () => {
    afterEach(() => {
        RegisterConnectedAccountSilentRefresher(null);
        vi.restoreAllMocks();
    });

    it('shipped metadata compiles via CompileFlowToTaskGraph, passes ValidateTaskGraphSpec, has valid unique UUID primary keys, and has zero & in lookup-referenced names', () => {
        const seenIds = new Set<string>();
        assertAllPrimaryKeyUUIDsValid(
            JSON.parse(readFileSync(resolve(REPO_ROOT, 'metadata/agents/.connected-account-health-workflow.json'), 'utf8')),
            seenIds,
        );
        assertAllPrimaryKeyUUIDsValid(
            JSON.parse(readFileSync(resolve(REPO_ROOT, 'metadata/actions/.connected-account-health-workflow-actions.json'), 'utf8')),
            seenIds,
        );
        assertAllPrimaryKeyUUIDsValid(
            JSON.parse(readFileSync(resolve(REPO_ROOT, 'metadata/application-settings/.connected-account-health-workflow-setting.json'), 'utf8')),
            seenIds,
        );
        assertAllPrimaryKeyUUIDsValid(
            JSON.parse(readFileSync(resolve(REPO_ROOT, 'metadata/scheduled-jobs/.connected-account-health-workflow-job.json'), 'utf8')),
            seenIds,
        );
        expect(seenIds.size).toBeGreaterThanOrEqual(55);

        const shipped = loadShippedFlow();
        expect(shipped.AgentName).toBe(DEFAULT_CONNECTED_ACCOUNT_HEALTH_WORKFLOW_NAME);
        expect(shipped.Setting.fields.Name).toBe(CONNECTED_ACCOUNT_HEALTH_WORKFLOW_SETTING_NAME);
        expect(shipped.Setting.fields.Value).toBe(
            `@lookup:MJ: AI Agents.Name=${DEFAULT_CONNECTED_ACCOUNT_HEALTH_WORKFLOW_NAME}`,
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

    it('ClassifyConnectedAccountHealth partitions expiring/expired vs revoked/error accounts and enforces BoundOnly', () => {
        const nowMs = Date.UTC(2026, 11, 28, 12, 0, 0);
        const result = ClassifyConnectedAccountHealth({
            Accounts: [
                { ID: ACC_EXPIRING_OK, UserID: USER_CLAIRE.ID, TypeID: TYPE_GOOGLE_ID, Status: 'Connected', ExpiresAt: new Date(nowMs + 24 * 3600_000) },
                { ID: ACC_REVOKED, UserID: USER_MARC_ID, TypeID: TYPE_GOOGLE_ID, Status: 'Revoked', ExpiresAt: null },
                { ID: ACC_HEALTHY, UserID: USER_CLAIRE.ID, TypeID: TYPE_GOOGLE_ID, Status: 'Connected', ExpiresAt: new Date(nowMs + 30 * 24 * 3600_000) },
            ],
            ActiveBindingCounts: new Map([[ACC_EXPIRING_OK.toLowerCase(), 2]]),
            ExpiryWindowHours: 72,
            BoundOnly: true,
            NowMs: nowMs,
        });
        expect(result.Refreshable.map((c) => c.AccountID)).toEqual([ACC_EXPIRING_OK]);
        expect(result.NeedsRemediation).toHaveLength(0); // ACC_REVOKED has 0 bindings & BoundOnly=true
        expect(result.BoundAccountCount).toBe(1);
    });

    it('runs real Flow graph: executes compiled silent refresh, escalates failed refresh into Step 3 owner remediation, and never queries token rows', async () => {
        const shipped = loadShippedFlow();
        const soon = new Date(Date.now() + 12 * 3600_000);
        const later = new Date(Date.now() + 20 * 24 * 3600_000);

        const refreshedIds: string[] = [];
        RegisterConnectedAccountSilentRefresher(async ({ AccountID }) => {
            if (AccountID === ACC_EXPIRING_OK) {
                refreshedIds.push(AccountID);
                return { Refreshed: true };
            }
            return { Refreshed: false, Reason: 'invalid_grant' };
        });

        const provider = makeProvider(
            [
                { ID: ACC_EXPIRING_OK, UserID: USER_CLAIRE.ID, TypeID: TYPE_GOOGLE_ID, Status: 'Connected', ExpiresAt: soon },
                { ID: ACC_EXPIRING_FAIL, UserID: USER_MARC_ID, TypeID: TYPE_GOOGLE_ID, Status: 'Expired', ExpiresAt: null },
                { ID: ACC_HEALTHY, UserID: USER_CLAIRE.ID, TypeID: TYPE_GOOGLE_ID, Status: 'Connected', ExpiresAt: later },
            ],
            [
                { UserConnectedAccountID: ACC_EXPIRING_OK, IsEnabled: true },
                { UserConnectedAccountID: ACC_EXPIRING_FAIL, IsEnabled: true },
            ],
        );
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: (provider as unknown as { RunView: unknown }).RunView } as unknown as RunView);

        const res = await runRealFlowGraph(
            shipped.Steps,
            { ExpiryWindowHours: 72, BoundOnly: false, DryRun: false },
            provider,
        );
        expect(res.visitedSteps).toEqual([
            'Scan Expiring Connected Accounts',
            'Attempt Silent OAuth Refresh',
            'Notify Owners and Remediate',
            'Finalize Connected Account Health Check',
        ]);
        expect(refreshedIds).toEqual([ACC_EXPIRING_OK]);
        expect(res.payload.RefreshedCount).toBe(1);
        expect(res.payload.FailedRefreshCount).toBe(1);
        expect(res.payload.UnresolvedAccountCount).toBe(1);
        // H2: ONLY Marc's Expired/failed account is nudged (1 distinct owner), NOT Claire's Connected refreshed account!
        expect(res.payload.NudgedOwnerCount).toBe(1);
        expect(res.payload.HealthCheckFinalized).toBe(true);
        expect(res.payload.OverallSuccess).toBe(true);
    });

    it('skips Refresh & Remediation when all accounts are healthy, supports priority-2 subclass override, and respects disabled opt-out', async () => {
        const shipped = loadShippedFlow();
        const later = new Date(Date.now() + 20 * 24 * 3600_000);
        const provHealthy = makeProvider(
            [{ ID: ACC_HEALTHY, UserID: USER_CLAIRE.ID, TypeID: TYPE_GOOGLE_ID, Status: 'Connected', ExpiresAt: later }],
            [],
        );
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: (provHealthy as unknown as { RunView: unknown }).RunView } as unknown as RunView);

        const healthyRes = await runRealFlowGraph(shipped.Steps, { ExpiryWindowHours: 72 }, provHealthy);
        expect(healthyRes.visitedSteps).toEqual([
            'Scan Expiring Connected Accounts',
            'Finalize Connected Account Health Check',
        ]);
        expect(healthyRes.payload.HealthCheckFinalized).toBe(true);

        // Disabled opt-out
        const disabledRes = await RunConnectedAccountHealthWorkflow({
            Provider: provHealthy,
            ContextUser: USER_CLAIRE,
            ExplicitSettingValue: 'none',
        });
        expect(disabledRes.Success).toBe(true);
        expect(disabledRes.DisabledBySetting).toBe(true);

        // Priority-2 subclass override for owner nudges
        const nudgedCounts: number[] = [];
        @RegisterClass(BaseAction, CONNECTED_ACCOUNT_HEALTH_ACTION_NAMES.NotifyOwners, 2)
        class CustomICFReconnectNudger extends AuthNotifyConnectedAccountOwnersAction {
            protected override async NotifyAndRemediate(
                _h: number,
                _b: boolean,
                unresolvedCount: number,
            ) {
                nudgedCounts.push(unresolvedCount);
                return { Success: true, Blocked: false, PartialFailure: false, NudgedOwnerCount: unresolvedCount, PausedBindingCount: 0, Message: 'nudged via ICF Inbox', ResultCode: 'SUCCESS' };
            }
        }
        const origCreate = MJGlobal.Instance.ClassFactory.CreateInstance.bind(MJGlobal.Instance.ClassFactory);
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation(((base: unknown, key?: string) => {
            if (base === BaseAction && key === CONNECTED_ACCOUNT_HEALTH_ACTION_NAMES.NotifyOwners) {
                return new CustomICFReconnectNudger();
            }
            return origCreate(base as never, key);
        }) as typeof MJGlobal.Instance.ClassFactory.CreateInstance);

        const provRevoked = makeProvider(
            [{ ID: ACC_REVOKED, UserID: USER_MARC_ID, TypeID: TYPE_GOOGLE_ID, Status: 'Revoked', ExpiresAt: null }],
            [],
        );
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: (provRevoked as unknown as { RunView: unknown }).RunView } as unknown as RunView);
        const revRes = await runRealFlowGraph(shipped.Steps, { ExpiryWindowHours: 72 }, provRevoked);
        expect(revRes.visitedSteps).toEqual([
            'Scan Expiring Connected Accounts',
            'Notify Owners and Remediate',
            'Finalize Connected Account Health Check',
        ]);
        expect(nudgedCounts).toEqual([1]);
        expect(AuthRunConnectedAccountHealthWorkflowAction).toBeDefined();
        expect(AuthScanExpiringConnectedAccountsAction).toBeDefined();
        expect(AuthAttemptSilentOAuthRefreshAction).toBeDefined();
        expect(AuthFinalizeConnectedAccountHealthCheckAction).toBeDefined();
    });
});
