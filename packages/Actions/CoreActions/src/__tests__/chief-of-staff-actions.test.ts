import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import {
    MJAIAgentRequestEntity,
    MJAIAgentUserPolicyEntity,
    MJUserRoutineEntity,
} from '@memberjunction/core-entities';

const {
    agentsList,
    canUserRunAgentMock,
    runViewMock,
    getEntityObjectMock,
    getPolicyMock,
    setCachedPolicyMock,
    buildSummaryMock,
    triggerWakeForWorkstreamMock,
} = vi.hoisted(() => ({
    agentsList: [] as Array<{ ID: string; Name: string }>,
    canUserRunAgentMock: vi.fn(),
    runViewMock: vi.fn(),
    getEntityObjectMock: vi.fn(),
    getPolicyMock: vi.fn(),
    setCachedPolicyMock: vi.fn(),
    buildSummaryMock: vi.fn(),
    triggerWakeForWorkstreamMock: vi.fn(),
}));

vi.mock('@memberjunction/global', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/global')>()),
    RegisterClass: () => (target: object) => target,
    UUIDsEqual: (a: string | null | undefined, b: string | null | undefined) =>
        (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase(),
}));

vi.mock('@memberjunction/actions', () => ({
    BaseAction: class BaseAction {},
}));

vi.mock('@memberjunction/actions-base', () => ({
    ActionParam: class ActionParam {
        Name = '';
        Type = '';
        Value: unknown = null;
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockRunView {
        public static FromMetadataProvider(): MockRunView {
            return new MockRunView();
        }
        public RunView = (...args: Parameters<typeof runViewMock>) => runViewMock(...args);
    }
    return {
        ...actual,
        LogError: vi.fn(),
        Metadata: class {
            GetEntityObject = (...args: Parameters<typeof getEntityObjectMock>) => getEntityObjectMock(...args);
        },
        RunView: MockRunView,
    };
});

const resolveRequestTypeMock = vi.fn(async (name: string) => (name === 'Approval' ? 'approval-type-id' : null));
vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            get Agents() {
                return agentsList;
            },
            CanUserRunAgent: (...args: Parameters<typeof canUserRunAgentMock>) => canUserRunAgentMock(...args),
            ResolveAgentRequestTypeID: (name: string, user: UserInfo) => resolveRequestTypeMock(name, user),
        },
    },
}));

vi.mock('@memberjunction/ai-core-plus', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/ai-core-plus')>();
    return {
        ...actual,
        AgentUserPolicyEngine: {
            Instance: {
                GetPolicyForAgentAndUser: (...args: Parameters<typeof getPolicyMock>) => getPolicyMock(...args),
                ResolvePolicyForAgentAndUser: async (...args: Parameters<typeof getPolicyMock>) => {
                    const res = await getPolicyMock(...args);
                    if (res && typeof res === 'object' && 'status' in res) {
                        return res;
                    }
                    return res ? { status: 'found', policy: res } : { status: 'none', policy: null };
                },
                SetCachedPolicy: (...args: Parameters<typeof setCachedPolicyMock>) => setCachedPolicyMock(...args),
                ClearCache: vi.fn(),
                GetActiveExecutingAgentID: () => actual.AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID(),
                GetActivePolicyCeilingAgentIDs: () => actual.AgentUserPolicyEngine.Instance.GetActivePolicyCeilingAgentIDs(),
                GetEffectivePolicyAgentChain: (explicit?: string | null) =>
                    actual.AgentUserPolicyEngine.Instance.GetEffectivePolicyAgentChain(explicit),
                BuildPromptPolicyContextBlock: (...args: Parameters<typeof buildSummaryMock>) => buildSummaryMock(...args),
                SnapshotPolicy: (p: MJAIAgentUserPolicyEntity) => actual.AgentUserPolicyEngine.Instance.SnapshotPolicy(p),
                DetectAgentPolicyWidening: (
                    baseline: ReturnType<typeof actual.AgentUserPolicyEngine.Instance.SnapshotPolicy> | null,
                    proposed: MJAIAgentUserPolicyEntity
                ) => actual.AgentUserPolicyEngine.Instance.DetectAgentPolicyWidening(baseline, proposed),
            },
        },
    };
});

vi.mock('@memberjunction/ai-agents', () => ({
    INTER_AGENT_REQUEST_CREATE_OPERATION: 'AI.SendInterAgentRequest.Create',
    RunWithInterAgentRequestScope: <T>(_senderId: string, _targetId: string, fn: () => T): T => fn(),
    AgentWakeTriggerService: {
        Instance: {
            TriggerWakeForWorkstream: (...args: unknown[]) => triggerWakeForWorkstreamMock(...args),
        },
    },
    CheckActivePolicyForAgentAndUser: async (
        agentID: string,
        userID: string,
        contextUser: UserInfo
    ) => {
        const res = await runViewMock(
            {
                EntityName: 'MJ: AI Agent User Policies',
                ExtraFilter: `(AgentID = '${agentID}' AND UserID = '${userID}')`,
                Fields: ['ID', 'AgentID', 'UserID', 'Status', 'AllowInterAgentCoordination', 'EmailChannelMode', 'Agent'],
                ResultType: 'simple',
            },
            contextUser
        );
        if (!res?.Success) {
            return {
                Allowed: false,
                Reason: 'Policy lookup failed.',
                Policy: null,
                LookupStatus: 'error',
            };
        }
        const row = (res.Results as Array<{ Status?: string }> | undefined)?.[0] ?? null;
        if (!row) {
            return {
                Allowed: false,
                Reason: `User ${userID} has no coordination policy for agent ${agentID}.`,
                Policy: null,
                LookupStatus: 'not_found',
            };
        }
        return {
            Allowed: row.Status === 'Active',
            Reason: row.Status === 'Active' ? 'Active policy verified.' : `Policy status is ${row.Status}.`,
            Policy: row,
            LookupStatus: 'found',
        };
    },
    LookupActiveRhythmTemplateForWorkstream: vi.fn(async () => null),
    ResolveSeededRoutineAgentConfigurationID: (p: {
        explicitAgentConfigurationID?: string | null;
        templateDefaultAgentConfigurationID?: string | null;
    }) =>
        p.explicitAgentConfigurationID !== undefined
            ? (p.explicitAgentConfigurationID ?? null)
            : (p.templateDefaultAgentConfigurationID ?? null),
    ResolveRoutineSeededAgentConfigurationID: vi.fn(async (p: {
        explicitAgentConfigurationID?: string | null;
        templateDefaultAgentConfigurationID?: string | null;
    }) =>
        p.explicitAgentConfigurationID !== undefined
            ? (p.explicitAgentConfigurationID ?? null)
            : (p.templateDefaultAgentConfigurationID ?? null)
    ),
    ResolveAgentConfigurationIDInput: vi.fn(
        async (p: { agentConfigurationID?: string | null; modelTier?: string | null }) => {
            if (p.agentConfigurationID === undefined && (!p.modelTier || !p.modelTier.trim())) {
                return { Provided: false, ConfigurationID: null };
            }
            return { Provided: true, ConfigurationID: p.agentConfigurationID ?? p.modelTier ?? null };
        }
    ),
}));

import { ScheduleNextAgentWakeAction } from '../custom/ai/schedule-next-agent-wake.action';
import { ConfigureAgentUserPolicyAction } from '../custom/ai/configure-agent-user-policy.action';
import { SendInterAgentRequestAction, InterAgentCoordinationEnvelope } from '../custom/ai/send-inter-agent-request.action';
import { TriggerAgentWakeAction } from '../custom/ai/trigger-agent-wake.action';
import {
    PrepareOutboundCallBriefAction,
    OutboundCallBrief,
} from '../custom/ai/prepare-outbound-call-brief.action';
import type { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';

interface TestableAction {
    InternalRunAction(params: RunActionParams): Promise<ActionResultSimple>;
}

function invokeAction(action: object, params: RunActionParams): Promise<ActionResultSimple> {
    return (action as TestableAction).InternalRunAction(params);
}

function makeUser(id = 'user-111', name = 'Alice Executive'): UserInfo {
    const user = new UserInfo();
    user.ID = id;
    user.Name = name;
    user.Email = 'alice@example.com';
    user.IsActive = true;
    return user;
}

describe('Chief of Staff Actions Suite', () => {
    beforeEach(() => {
        agentsList.length = 0;
        agentsList.push({ ID: 'cos-agent-id', Name: 'Chief of Staff' });
        canUserRunAgentMock.mockReset().mockResolvedValue(true);
        runViewMock.mockReset().mockImplementation(async (rvParams?: { EntityName?: string; ExtraFilter?: string }) => {
            if (rvParams?.EntityName === 'MJ: Users') {
                return { Success: true, Results: [{ ID: 'target-user', IsActive: true }] };
            }
            if (rvParams?.EntityName === 'MJ: AI Agent User Policies') {
                const match = rvParams.ExtraFilter?.match(/UserID\s*=\s*'([^']+)'/i);
                const userID = match?.[1] ?? 'user-abc';
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'policy-active-default',
                            AgentID: 'cos-agent-id',
                            UserID: userID,
                            Status: 'Active',
                            AllowInterAgentCoordination: true,
                            EmailChannelMode: 'DraftOnly',
                            Agent: 'Chief of Staff',
                        },
                    ],
                };
            }
            return { Success: true, Results: [] };
        });
        getEntityObjectMock.mockReset();
        getPolicyMock.mockReset().mockResolvedValue(null);
        setCachedPolicyMock.mockReset();
        buildSummaryMock.mockReset().mockReturnValue('## User Policy Summary');
        triggerWakeForWorkstreamMock.mockReset();
    });

    describe('ScheduleNextAgentWakeAction', () => {
        it('creates an Adaptive AgentWake routine row scoped to ContextUser.ID with wakeConfig', async () => {
            const routineStub = {
                ID: 'routine-999',
                UserID: '',
                Name: '',
                Description: null as string | null,
                Status: 'Active' as MJUserRoutineEntity['Status'],
                RoutineType: 'Standard' as MJUserRoutineEntity['RoutineType'],
                ScheduleMode: 'Recurring' as MJUserRoutineEntity['ScheduleMode'],
                TargetType: 'Agent' as MJUserRoutineEntity['TargetType'],
                TargetID: '',
                Timezone: 'UTC',
                CronExpression: null as string | null,
                InitialMessage: null as string | null,
                StartingPayload: null as string | null,
                WakeConfigurationObject: null as MJUserRoutineEntity['WakeConfigurationObject'],
                NextRunAt: null as Date | null,
                ConversationID: null as string | null,
                Save: vi.fn().mockResolvedValue(true),
            };
            getEntityObjectMock.mockResolvedValue(routineStub);

            const params: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('user-abc'),
                Filters: [],
                Params: [
                    { Name: 'AgentName', Type: 'Input', Value: 'Chief of Staff' },
                    { Name: 'WorkstreamKey', Type: 'Input', Value: 'q4-okr-rollup' },
                    { Name: 'ScheduleMode', Type: 'Input', Value: 'Adaptive' },
                    { Name: 'WakeInMinutes', Type: 'Input', Value: 30 },
                    { Name: 'WakeReason', Type: 'Input', Value: 'Check Q4 key result check-ins' },
                    {
                        Name: 'WatchedEntities',
                        Type: 'Input',
                        Value: [{ entityName: 'MJ: AI Agent Requests', alias: 'requests' }],
                    },
                    {
                        Name: 'WakeGate',
                        Type: 'Input',
                        Value: { skipIfUnchanged: true, tier1Expression: 'totalChangedCount > 0' },
                    },
                ],
            };

            const res = await invokeAction(new ScheduleNextAgentWakeAction(), params);
            expect(res.Success).toBe(true);
            expect(routineStub.UserID).toBe('user-abc');
            expect(routineStub.RoutineType).toBe('AgentWake');
            expect(routineStub.ScheduleMode).toBe('Adaptive');
            expect(routineStub.CronExpression).toBe('*/30 * * * *');
            expect(routineStub.WakeConfigurationObject?.workstreamKey).toBe('q4-okr-rollup');
            expect(routineStub.WakeConfigurationObject?.watchedEntities?.[0].entityName).toBe(
                'MJ: AI Agent Requests'
            );
            expect(params.Params.find((p: ActionParam) => p.Name === 'RoutineID')?.Value).toBe('routine-999');
        });

        it('rejects OneShot routines without WakeAtISO or WakeInMinutes', async () => {
            const params: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser(),
                Filters: [],
                Params: [
                    { Name: 'AgentName', Type: 'Input', Value: 'Chief of Staff' },
                    { Name: 'ScheduleMode', Type: 'Input', Value: 'OneShot' },
                ],
            };

            const res = await invokeAction(new ScheduleNextAgentWakeAction(), params);
            expect(res.Success).toBe(false);
            expect(res.ResultCode).toBe('VALIDATION_ERROR');
        });

        it('rejects when CanUserRunAgent is false', async () => {
            canUserRunAgentMock.mockResolvedValue(false);
            const params: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser(),
                Filters: [],
                Params: [{ Name: 'AgentName', Type: 'Input', Value: 'Chief of Staff' }],
            };

            const res = await invokeAction(new ScheduleNextAgentWakeAction(), params);
            expect(res.Success).toBe(false);
            expect(res.ResultCode).toBe('PERMISSION_DENIED');
        });

        it('prefers AgentName/default Chief of Staff when a hallucinated AgentID is passed and accepts ScheduleMode=Scheduled alias', async () => {
            const routineStub = {
                ID: 'routine-888',
                UserID: '',
                Name: '',
                Description: null as string | null,
                Status: 'Active' as MJUserRoutineEntity['Status'],
                RoutineType: 'Standard' as MJUserRoutineEntity['RoutineType'],
                ScheduleMode: 'OneShot' as MJUserRoutineEntity['ScheduleMode'],
                TargetType: 'Agent' as MJUserRoutineEntity['TargetType'],
                TargetID: '',
                Timezone: 'UTC',
                CronExpression: null as string | null,
                InitialMessage: null as string | null,
                StartingPayload: null as string | null,
                WakeConfigurationObject: null as MJUserRoutineEntity['WakeConfigurationObject'],
                NextRunAt: null as Date | null,
                ConversationID: null as string | null,
                Save: vi.fn().mockResolvedValue(true),
            };
            getEntityObjectMock.mockResolvedValue(routineStub);

            const params: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('user-abc'),
                Filters: [],
                Params: [
                    { Name: 'AgentID', Type: 'Input', Value: 'hallucinated-uuid-not-in-db' },
                    { Name: 'ScheduleMode', Type: 'Input', Value: 'Scheduled' },
                    { Name: 'CronExpression', Type: 'Input', Value: '0 8 * * 1-5' },
                    { Name: 'WakeReason', Type: 'Input', Value: 'Morning weekday check-in' },
                ],
            };

            const res = await invokeAction(new ScheduleNextAgentWakeAction(), params);
            expect(res.Success).toBe(true);
            expect(routineStub.TargetID).toBe('cos-agent-id');
            expect(routineStub.ScheduleMode).toBe('Recurring');
            expect(routineStub.CronExpression).toBe('0 8 * * 1-5');
        });

        it('rejects ScheduleNextAgentWakeAction with POLICY_DENIED when user has no policy or Paused policy', async () => {
            runViewMock.mockResolvedValueOnce({ Success: true, Results: [] });
            const noPolicyRes = await invokeAction(new ScheduleNextAgentWakeAction(), {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('user-no-policy'),
                Filters: [],
                Params: [
                    { Name: 'AgentName', Type: 'Input', Value: 'Chief of Staff' },
                    { Name: 'ScheduleMode', Type: 'Input', Value: 'Recurring' },
                    { Name: 'CronExpression', Type: 'Input', Value: '0 8 * * 1-5' },
                ],
            });
            expect(noPolicyRes.Success).toBe(false);
            expect(noPolicyRes.ResultCode).toBe('POLICY_DENIED');

            runViewMock.mockResolvedValueOnce({
                Success: true,
                Results: [{ ID: 'pol-p', AgentID: 'cos-agent-id', UserID: 'user-paused', Status: 'Paused' }],
            });
            const pausedRes = await invokeAction(new ScheduleNextAgentWakeAction(), {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('user-paused'),
                Filters: [],
                Params: [
                    { Name: 'AgentName', Type: 'Input', Value: 'Chief of Staff' },
                    { Name: 'ScheduleMode', Type: 'Input', Value: 'Recurring' },
                    { Name: 'CronExpression', Type: 'Input', Value: '0 8 * * 1-5' },
                ],
            });
            expect(pausedRes.Success).toBe(false);
            expect(pausedRes.ResultCode).toBe('POLICY_DENIED');
        });
    });

    describe('ScheduleNextAgentWakeAction — the declared parameter names', () => {
        // The action's metadata declares NextWakeAt and DelayMinutes, and an agent that reads the
        // declared parameters sends those. The code read only WakeAtISO / WakeInMinutes, so such a
        // call failed with VALIDATION_ERROR and the agent had to guess the other names.
        function routineStub() {
            return {
                ID: 'routine-777', UserID: '', Name: '', Description: null as string | null,
                Status: 'Active' as MJUserRoutineEntity['Status'],
                RoutineType: 'Standard' as MJUserRoutineEntity['RoutineType'],
                ScheduleMode: 'OneShot' as MJUserRoutineEntity['ScheduleMode'],
                TargetType: 'Agent' as MJUserRoutineEntity['TargetType'], TargetID: '', Timezone: 'UTC',
                CronExpression: null as string | null, InitialMessage: null as string | null,
                StartingPayload: null as string | null,
                WakeConfigurationObject: null as MJUserRoutineEntity['WakeConfigurationObject'],
                NextRunAt: null as Date | null, ConversationID: null as string | null,
                Save: vi.fn().mockResolvedValue(true),
            };
        }
        function run(paramsIn: ActionParam[]) {
            const params: RunActionParams = {
                Action: {} as RunActionParams['Action'], ContextUser: makeUser('user-abc'), Filters: [], Params: paramsIn,
            };
            return { params, result: invokeAction(new ScheduleNextAgentWakeAction(), params) };
        }

        it('accepts NextWakeAt as the wake time and reports ScheduledWakeTime', async () => {
            const stub = routineStub();
            getEntityObjectMock.mockResolvedValue(stub);
            const { params, result } = run([
                { Name: 'ScheduleMode', Type: 'Input', Value: 'OneShot' },
                { Name: 'NextWakeAt', Type: 'Input', Value: '2026-11-02T15:00:00.000Z' },
                { Name: 'WakeReason', Type: 'Input', Value: 'Remind Alice' },
            ]);
            expect((await result).Success).toBe(true);
            expect(stub.NextRunAt?.toISOString()).toBe('2026-11-02T15:00:00.000Z');
            expect(params.Params.find((p) => p.Name === 'ScheduledWakeTime')?.Value).toBe('2026-11-02T15:00:00.000Z');
        });

        it('accepts DelayMinutes as minutes from now', async () => {
            const stub = routineStub();
            getEntityObjectMock.mockResolvedValue(stub);
            const before = Date.now();
            const { result } = run([
                { Name: 'ScheduleMode', Type: 'Input', Value: 'OneShot' },
                { Name: 'DelayMinutes', Type: 'Input', Value: 10 },
                { Name: 'WakeReason', Type: 'Input', Value: 'Check back' },
            ]);
            expect((await result).Success).toBe(true);
            const delta = (stub.NextRunAt?.getTime() ?? 0) - before;
            expect(delta).toBeGreaterThanOrEqual(10 * 60_000 - 1000);
            expect(delta).toBeLessThanOrEqual(10 * 60_000 + 5000);
        });

        it('stores the Timezone a recurring wake is given', async () => {
            const stub = routineStub();
            getEntityObjectMock.mockResolvedValue(stub);
            const { result } = run([
                { Name: 'ScheduleMode', Type: 'Input', Value: 'Recurring' },
                { Name: 'CronExpression', Type: 'Input', Value: '0 9 * * 1-5' },
                { Name: 'Timezone', Type: 'Input', Value: 'America/Chicago' },
                { Name: 'WakeReason', Type: 'Input', Value: 'Daily briefing' },
            ]);
            expect((await result).Success).toBe(true);
            expect(stub.Timezone).toBe('America/Chicago');
        });

        it('rejects self-attested ConfirmedByUser and unverified RhythmTemplateID in agent context, requiring an Approved ConfirmedApprovalRequestID', async () => {
            const stub = routineStub();
            getEntityObjectMock.mockResolvedValue(stub);

            // Self-attested ConfirmedByUser=true is rejected when Context.AgentID is set
            const selfAttestedParams: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('user-abc'),
                Context: { AgentID: 'cos-agent-id' },
                Filters: [],
                Params: [
                    { Name: 'ScheduleMode', Type: 'Input', Value: 'Recurring' },
                    { Name: 'CronExpression', Type: 'Input', Value: '0 9 * * 1-5' },
                    { Name: 'WakeReason', Type: 'Input', Value: 'Self-attested recurring' },
                    { Name: 'ConfirmedByUser', Type: 'Input', Value: true },
                ],
            };
            const selfAttestedRes = await invokeAction(new ScheduleNextAgentWakeAction(), selfAttestedParams);
            expect(selfAttestedRes.Success).toBe(false);
            expect(selfAttestedRes.ResultCode).toBe('APPROVAL_REQUIRED');

            // Unverified RhythmTemplateID is rejected with VALIDATION_ERROR
            const fakeTplParams: RunActionParams = {
                ...selfAttestedParams,
                Params: [
                    { Name: 'ScheduleMode', Type: 'Input', Value: 'Recurring' },
                    { Name: 'CronExpression', Type: 'Input', Value: '0 9 * * 1-5' },
                    { Name: 'WakeReason', Type: 'Input', Value: 'Fake template' },
                    { Name: 'RhythmTemplateID', Type: 'Input', Value: 'nonexistent-tpl' },
                ],
            };
            const fakeTplRes = await invokeAction(new ScheduleNextAgentWakeAction(), fakeTplParams);
            expect(fakeTplRes.Success).toBe(false);
            expect(fakeTplRes.ResultCode).toBe('VALIDATION_ERROR');

            // Server-verified Approved MJ: AI Agent Requests row succeeds in agent context
            runViewMock.mockImplementation(async (rvParams?: { EntityName?: string }) => {
                if (rvParams?.EntityName === 'MJ: AI Agent User Policies') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'pol-ok-1',
                                AgentID: 'cos-agent-id',
                                UserID: 'user-abc',
                                Status: 'Active',
                                AllowInterAgentCoordination: true,
                                EmailChannelMode: 'DraftOnly',
                                Agent: 'Chief of Staff',
                            },
                        ],
                    };
                }
                if (rvParams?.EntityName === 'MJ: AI Agent Requests') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'req-ok-1',
                                AgentID: 'cos-agent-id',
                                RequestForUserID: 'user-abc',
                                Status: 'Approved',
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            });

            const approvedParams: RunActionParams = {
                ...selfAttestedParams,
                Params: [
                    { Name: 'ScheduleMode', Type: 'Input', Value: 'Recurring' },
                    { Name: 'CronExpression', Type: 'Input', Value: '0 9 * * 1-5' },
                    { Name: 'WakeReason', Type: 'Input', Value: 'Approved recurring' },
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: 'req-ok-1' },
                ],
            };
            const approvedRes = await invokeAction(new ScheduleNextAgentWakeAction(), approvedParams);
            expect(approvedRes.Success).toBe(true);
            expect(stub.Save).toHaveBeenCalledTimes(1);
        });
    });

    describe('ConfigureAgentUserPolicyAction', () => {
        it('upserts the caller policy, stamps OnboardedAt, and refreshes AgentUserPolicyEngine cache', async () => {
            const policyStub = {
                ID: 'policy-123',
                AgentID: '',
                UserID: '',
                DisplayNameOverride: null as string | null,
                Status: 'Active' as MJAIAgentUserPolicyEntity['Status'],
                OnboardingStatus: 'NotStarted' as MJAIAgentUserPolicyEntity['OnboardingStatus'],
                OnboardedAt: null as Date | null,
                CoordinationMode: 'Observer' as MJAIAgentUserPolicyEntity['CoordinationMode'],
                AllowInterAgentCoordination: true,
                EmailChannelMode: 'DraftOnly' as MJAIAgentUserPolicyEntity['EmailChannelMode'],
                PhoneChannelMode: 'OutboundWithApproval' as MJAIAgentUserPolicyEntity['PhoneChannelMode'],
                MessagingChannelMode: 'Enabled' as MJAIAgentUserPolicyEntity['MessagingChannelMode'],
                DefaultDataAccessMode: 'UserCeiling' as MJAIAgentUserPolicyEntity['DefaultDataAccessMode'],
                RequireApprovalForExternalComms: true,
                RequireApprovalForFinancials: true,
                RequireApprovalForDestructiveActions: true,
                AutoApproveAmountThreshold: null as number | null,
                EntityAccessRulesObject: null as MJAIAgentUserPolicyEntity['EntityAccessRulesObject'],
                ActionPolicyRulesObject: null as MJAIAgentUserPolicyEntity['ActionPolicyRulesObject'],
                InstructionsOverride: null as string | null,
                Save: vi.fn().mockResolvedValue(true),
            };
            getEntityObjectMock.mockResolvedValue(policyStub);

            const params: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('user-777'),
                Filters: [],
                Params: [
                    { Name: 'AgentID', Type: 'Input', Value: 'hallucinated-uuid-not-in-db' },
                    { Name: 'DisplayNameOverride', Type: 'Input', Value: 'Athena' },
                    { Name: 'OnboardingStatus', Type: 'Input', Value: 'Completed' },
                    { Name: 'CoordinationMode', Type: 'Input', Value: 'Coordinator' },
                    { Name: 'EmailChannelMode', Type: 'Input', Value: 'SendAsAgent' },
                    { Name: 'AutoApproveAmountThreshold', Type: 'Input', Value: 250 },
                ],
            };

            const res = await invokeAction(new ConfigureAgentUserPolicyAction(), params);
            expect(res.Success).toBe(true);
            expect(policyStub.AgentID).toBe('cos-agent-id');
            expect(policyStub.UserID).toBe('user-777');
            expect(policyStub.DisplayNameOverride).toBe('Athena');
            expect(policyStub.OnboardingStatus).toBe('Completed');
            expect(policyStub.OnboardedAt).toBeInstanceOf(Date);
            expect(policyStub.CoordinationMode).toBe('Coordinator');
            expect(policyStub.EmailChannelMode).toBe('SendAsAgent');
            expect(setCachedPolicyMock).toHaveBeenCalledWith(policyStub);
        });

        it('applies Autonomous Slice 3 defaults for omitted coordination and channel modes on a new policy', async () => {
            const newPolicyStub = {
                ID: 'policy-new-default',
                AgentID: '',
                UserID: '',
                DisplayNameOverride: null as string | null,
                OnboardingStatus: undefined as MJAIAgentUserPolicyEntity['OnboardingStatus'] | undefined,
                OnboardedAt: null as Date | null,
                CoordinationMode: undefined as MJAIAgentUserPolicyEntity['CoordinationMode'] | undefined,
                AllowInterAgentCoordination: undefined as boolean | undefined,
                DefaultDataAccessMode: undefined as MJAIAgentUserPolicyEntity['DefaultDataAccessMode'] | undefined,
                EmailChannelMode: undefined as MJAIAgentUserPolicyEntity['EmailChannelMode'] | undefined,
                CalendarChannelMode: undefined as MJAIAgentUserPolicyEntity['CalendarChannelMode'] | undefined,
                PhoneChannelMode: undefined as MJAIAgentUserPolicyEntity['PhoneChannelMode'] | undefined,
                MessagingChannelMode: undefined as MJAIAgentUserPolicyEntity['MessagingChannelMode'] | undefined,
                InstructionsOverride: null as string | null,
                RequireApprovalForExternalComms: undefined as boolean | undefined,
                RequireApprovalForFinancials: undefined as boolean | undefined,
                RequireApprovalForDestructiveActions: undefined as boolean | undefined,
                AutoApproveAmountThreshold: null as number | null,
                Status: undefined as MJAIAgentUserPolicyEntity['Status'] | undefined,
                Save: vi.fn().mockResolvedValue(true),
            };
            runViewMock.mockResolvedValueOnce({ Success: true, Results: [] });
            getEntityObjectMock.mockResolvedValueOnce(newPolicyStub);

            const params: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('user-default-1'),
                Filters: [],
                Params: [
                    { Name: 'AgentID', Type: 'Input', Value: 'cos-agent-id' },
                ],
            };

            const res = await invokeAction(new ConfigureAgentUserPolicyAction(), params);
            expect(res.Success).toBe(true);
            expect(newPolicyStub.Status).toBe('Active');
            expect(newPolicyStub.CoordinationMode).toBe('Autonomous');
            expect(newPolicyStub.EmailChannelMode).toBe('DraftOnly');
            expect(newPolicyStub.CalendarChannelMode).toBe('ProposeWithApproval');
            expect(newPolicyStub.PhoneChannelMode).toBe('Disabled');
            expect(newPolicyStub.MessagingChannelMode).toBe('Enabled');
            expect(newPolicyStub.RequireApprovalForExternalComms).toBe(true);
            expect(newPolicyStub.RequireApprovalForFinancials).toBe(true);
            expect(newPolicyStub.RequireApprovalForDestructiveActions).toBe(true);
            expect(newPolicyStub.AutoApproveAmountThreshold).toBeNull();
        });
    });

    describe('SendInterAgentRequestAction', () => {
        it('refuses when sender policy has CoordinationMode=Observer', async () => {
            getPolicyMock.mockResolvedValueOnce({
                Status: 'Active',
                AllowInterAgentCoordination: true,
                CoordinationMode: 'Observer',
            });

            const params: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('user-sender'),
                Filters: [],
                Params: [
                    { Name: 'TargetUserID', Type: 'Input', Value: 'user-target' },
                    { Name: 'Subject', Type: 'Input', Value: 'Q4 OKR Check-in' },
                    { Name: 'Message', Type: 'Input', Value: 'Please share current metric for KR-2.' },
                ],
            };

            const res = await invokeAction(new SendInterAgentRequestAction(), params);
            expect(res.Success).toBe(false);
            expect(res.ResultCode).toBe('POLICY_APPROVAL_REQUIRED');
        });

        it('creates an MJAIAgentRequestEntity with InterAgent delivery mode when target user has an active CoS policy', async () => {
            // 1st call: sender policy; 2nd call: target policy
            getPolicyMock
                .mockResolvedValueOnce({
                    Status: 'Active',
                    AllowInterAgentCoordination: true,
                    CoordinationMode: 'Coordinator',
                })
                .mockResolvedValueOnce({
                    Status: 'Active',
                    AllowInterAgentCoordination: true,
                    CoordinationMode: 'Coordinator',
                });

            const requestStub = {
                ID: 'req-555',
                AgentID: '',
                RequestTypeID: null as string | null,
                RequestedAt: null as Date | null,
                RequestForUserID: null as string | null,
                Status: 'Requested' as MJAIAgentRequestEntity['Status'],
                Priority: 50,
                Request: '',
                Comments: null as string | null,
                ExpiresAt: null as Date | null,
                Save: vi.fn().mockResolvedValue(true),
            };
            getEntityObjectMock.mockResolvedValue(requestStub);

            const params: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('user-sender', 'Alice Executive'),
                Filters: [],
                Params: [
                    { Name: 'TargetUserID', Type: 'Input', Value: 'user-target' },
                    { Name: 'Subject', Type: 'Input', Value: 'Q4 OKR Check-in' },
                    { Name: 'Message', Type: 'Input', Value: 'Please share current metric for KR-2.' },
                    { Name: 'TaskID', Type: 'Input', Value: 'task-kr-2' },
                ],
            };

            const res = await invokeAction(new SendInterAgentRequestAction(), params);
            expect(res.Success).toBe(true);
            expect(requestStub.RequestForUserID).toBe('user-target');
            // The Approval request type is resolved by name through the AI engine cache, never hardcoded.
            expect(requestStub.RequestTypeID).toBe('approval-type-id');
            expect(resolveRequestTypeMock).toHaveBeenCalledWith('Approval', params.ContextUser);
            // F-23: Opaque receipt does NOT leak DeliveryMode or private TargetAgentID/TargetAgentName.
            expect(params.Params.find((p: ActionParam) => p.Name === 'DeliveryMode')).toBeUndefined();
            expect(params.Params.find((p: ActionParam) => p.Name === 'TargetAgentID')).toBeUndefined();
            expect(params.Params.find((p: ActionParam) => p.Name === 'ReceiptStatus')?.Value).toBe('Queued');
            expect(params.Params.find((p: ActionParam) => p.Name === 'AgentRequestID')?.Value).toBe('req-555');
            const savedEnvelope = JSON.parse(requestStub.Comments ?? '{}') as InterAgentCoordinationEnvelope;
            expect(savedEnvelope.deliveryMode).toBe('InterAgent');
        });

        it('fails with REQUEST_TYPE_NOT_FOUND instead of saving when the Approval request type is not in metadata', async () => {
            getPolicyMock
                .mockResolvedValueOnce({ Status: 'Active', AllowInterAgentCoordination: true, CoordinationMode: 'Coordinator' })
                .mockResolvedValueOnce({ Status: 'Active', AllowInterAgentCoordination: true, CoordinationMode: 'Coordinator' });
            resolveRequestTypeMock.mockResolvedValueOnce(null);
            const save = vi.fn().mockResolvedValue(true);
            getEntityObjectMock.mockResolvedValue({ ID: 'req-556', Save: save });

            const params: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('user-sender', 'Alice Executive'),
                Filters: [],
                Params: [
                    { Name: 'TargetUserID', Type: 'Input', Value: 'user-target' },
                    { Name: 'Subject', Type: 'Input', Value: 'Q4 OKR Check-in' },
                    { Name: 'Message', Type: 'Input', Value: 'Please share current metric for KR-2.' },
                ],
            };

            const res = await invokeAction(new SendInterAgentRequestAction(), params);
            expect(res.Success).toBe(false);
            expect(res.ResultCode).toBe('REQUEST_TYPE_NOT_FOUND');
            expect(save).not.toHaveBeenCalled();
        });
    });

    describe('PrepareOutboundCallBriefAction', () => {
        it('blocks outbound calls when PhoneChannelMode is InboundOnly', async () => {
            getPolicyMock.mockResolvedValueOnce({
                Status: 'Active',
                PhoneChannelMode: 'InboundOnly',
            });

            const params: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser(),
                Filters: [],
                Params: [
                    { Name: 'TargetPhoneNumber', Type: 'Input', Value: '+15551234567' },
                    { Name: 'TargetRecipientName', Type: 'Input', Value: 'Bistro Luma' },
                    { Name: 'Objective', Type: 'Input', Value: 'Book dinner for 4 at 7:00 PM on Friday' },
                ],
            };

            const res = await invokeAction(new PrepareOutboundCallBriefAction(), params);
            expect(res.Success).toBe(false);
            expect(res.ResultCode).toBe('POLICY_DENIED');
        });

        it('defaults missing PhoneChannelMode to Disabled (Off) and denies outbound call preparation', async () => {
            const policyWithoutPhoneMode: Partial<MJAIAgentUserPolicyEntity> = {
                Status: 'Active',
                PhoneChannelMode: undefined,
            };
            getPolicyMock.mockResolvedValueOnce(policyWithoutPhoneMode);

            const params: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser(),
                Filters: [],
                Params: [
                    { Name: 'TargetPhoneNumber', Type: 'Input', Value: '+15551234567' },
                    { Name: 'TargetRecipientName', Type: 'Input', Value: 'Bistro Luma' },
                    { Name: 'Objective', Type: 'Input', Value: 'Book dinner for 4 at 7:00 PM on Friday' },
                ],
            };

            const res = await invokeAction(new PrepareOutboundCallBriefAction(), params);
            expect(res.Success).toBe(false);
            expect(res.ResultCode).toBe('POLICY_DENIED');
        });

        it('queues an approval request and stamps mandatory upfront AI disclosure when PhoneChannelMode is OutboundWithApproval', async () => {
            getPolicyMock.mockResolvedValueOnce({
                Status: 'Active',
                DisplayNameOverride: 'Jarvis',
                PhoneChannelMode: 'OutboundWithApproval',
                RequireApprovalForExternalComms: true,
            });
            const reqStub = {
                ID: 'call-req-1',
                AgentID: '',
                RequestTypeID: null as string | null,
                RequestedAt: null as Date | null,
                RequestForUserID: null as string | null,
                Status: 'Requested' as MJAIAgentRequestEntity['Status'],
                Priority: 75,
                Request: '',
                Comments: null as string | null,
                Save: vi.fn().mockResolvedValue(true),
            };
            getEntityObjectMock.mockResolvedValue(reqStub);

            const params: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('user-1', 'Alice Executive'),
                Filters: [],
                Params: [
                    { Name: 'TargetPhoneNumber', Type: 'Input', Value: '+15551234567' },
                    { Name: 'TargetRecipientName', Type: 'Input', Value: 'Bistro Luma' },
                    { Name: 'Objective', Type: 'Input', Value: 'Book dinner for 4 at 7:00 PM on Friday' },
                    { Name: 'AuthorizedBounds', Type: 'Input', Value: ['Accept 6:30 PM to 7:30 PM window'] },
                ],
            };

            const res = await invokeAction(new PrepareOutboundCallBriefAction(), params);
            expect(res.Success).toBe(true);
            expect(res.ResultCode).toBe('APPROVAL_REQUIRED');
            const brief = params.Params.find((p: ActionParam) => p.Name === 'CallBrief')
                ?.Value as OutboundCallBrief;
            expect(brief.requireUpfrontAiDisclosure).toBe(true);
            expect(brief.mandatoryUpfrontDisclosure).toContain(
                'I am Jarvis, an AI assistant calling on behalf of Alice Executive'
            );
            expect(params.Params.find((p: ActionParam) => p.Name === 'Status')?.Value).toBe('PENDING_APPROVAL');
            expect(params.Params.find((p: ActionParam) => p.Name === 'AgentRequestID')?.Value).toBe('call-req-1');
            expect(reqStub.RequestTypeID).toBe('approval-type-id');
        });
    });

    describe('Multi-Agent Always-On Generalization (Phase 0)', () => {
        beforeEach(() => {
            agentsList.push({ ID: 'factory-agent-id', Name: 'Software Factory' });
        });

        it('ScheduleNextAgentWakeAction defaults to calling agent from params.Context.AgentID and normalizes legacy wake-gate fields', async () => {
            const routineStub = {
                ID: 'routine-factory-1',
                UserID: '',
                Name: '',
                Description: '',
                Status: 'Active' as MJUserRoutineEntity['Status'],
                RoutineType: 'AgentWake' as MJUserRoutineEntity['RoutineType'],
                ScheduleMode: 'Adaptive' as MJUserRoutineEntity['ScheduleMode'],
                TargetType: 'Agent' as MJUserRoutineEntity['TargetType'],
                TargetID: '',
                Timezone: 'UTC',
                CronExpression: null as string | null,
                InitialMessage: null as string | null,
                StartingPayload: null as string | null,
                WakeConfigurationObject: null as Record<string, unknown> | null,
                NextRunAt: null as Date | null,
                ConversationID: null as string | null,
                Save: vi.fn().mockResolvedValue(true),
            };
            getEntityObjectMock.mockResolvedValue(routineStub);

            const params: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('dev-1', 'Dev One'),
                Context: { AgentID: 'factory-agent-id' },
                Filters: [],
                Params: [
                    { Name: 'WorkstreamKey', Type: 'Input', Value: 'task-881' },
                    {
                        Name: 'WatchedEntities',
                        Type: 'Input',
                        Value: [
                            {
                                entityName: 'MJ_BizApps_Tasks: Tasks',
                                filter: "ID = 'task-881'",
                                trackChangesOnly: true,
                            },
                        ],
                    },
                    {
                        Name: 'WakeGate',
                        Type: 'Input',
                        Value: {
                            skipIfUnchanged: true,
                            tier1Expression: 'TotalChangedRecords > 0',
                            tier2DecisionQuestion: 'Did CI or review status change meaningfully?',
                        },
                    },
                ],
            };

            const res = await invokeAction(new ScheduleNextAgentWakeAction(), params);
            expect(res.Success).toBe(true);
            expect(routineStub.TargetID).toBe('factory-agent-id');
            expect(routineStub.Name).toBe('Software Factory — Wake (task-881)');
            const watched = routineStub.WakeConfigurationObject?.['watchedEntities'] as Array<Record<string, unknown>>;
            expect(watched).toEqual([
                {
                    entityName: 'MJ_BizApps_Tasks: Tasks',
                    extraFilter: "ID = 'task-881'",
                    includeRecordChanges: true,
                },
            ]);
            const gate = routineStub.WakeConfigurationObject?.['wakeGate'] as Record<string, unknown>;
            expect(gate).toEqual({
                skipIfUnchanged: true,
                tier1Expression: 'totalChangedCount > 0',
                tier2Decision: { question: 'Did CI or review status change meaningfully?' },
            });
        });

        it('ConfigureAgentUserPolicyAction defaults to calling agent from params.Context.AgentID instead of Chief of Staff', async () => {
            const policyStub = {
                ID: 'policy-factory-1',
                AgentID: '',
                UserID: '',
                Status: 'Active' as MJAIAgentUserPolicyEntity['Status'],
                OnboardingStatus: 'Completed' as MJAIAgentUserPolicyEntity['OnboardingStatus'],
                Save: vi.fn().mockResolvedValue(true),
            };
            getEntityObjectMock.mockResolvedValue(policyStub);

            const params: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('dev-1', 'Dev One'),
                Context: { AgentID: 'factory-agent-id' },
                Filters: [],
                Params: [{ Name: 'OnboardingStatus', Type: 'Input', Value: 'Completed' }],
            };

            const res = await invokeAction(new ConfigureAgentUserPolicyAction(), params);
            expect(res.Success).toBe(true);
            expect(policyStub.AgentID).toBe('factory-agent-id');
            expect(policyStub.UserID).toBe('dev-1');
        });

        it('SendInterAgentRequestAction routes from calling agent to explicit TargetAgentName and accepts RequestBody alias', async () => {
            getPolicyMock
                .mockResolvedValueOnce({
                    Status: 'Active',
                    CoordinationMode: 'Autonomous',
                    AllowInterAgentCoordination: true,
                })
                .mockResolvedValueOnce({
                    Status: 'Active',
                    AllowInterAgentCoordination: true,
                });

            const reqStub = {
                ID: 'req-factory-to-cos',
                AgentID: '',
                RequestTypeID: null as string | null,
                RequestedAt: null as Date | null,
                RequestForUserID: null as string | null,
                Status: 'Requested' as MJAIAgentRequestEntity['Status'],
                Priority: 50,
                Request: '',
                Comments: null as string | null,
                Save: vi.fn().mockResolvedValue(true),
            };
            getEntityObjectMock.mockResolvedValue(reqStub);

            const params: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('dev-1', 'Dev One'),
                Context: { AgentID: 'factory-agent-id' },
                Filters: [],
                Params: [
                    { Name: 'TargetUserID', Type: 'Input', Value: 'reviewer-2' },
                    { Name: 'TargetAgentName', Type: 'Input', Value: 'Software Factory' },
                    { Name: 'Subject', Type: 'Input', Value: 'Cross-repo contract update' },
                    { Name: 'RequestBody', Type: 'Input', Value: 'Shared schema PR is ready for review.' },
                ],
            };

            const res = await invokeAction(new SendInterAgentRequestAction(), params);
            expect(res.Success).toBe(true);
            expect(reqStub.AgentID).toBe('factory-agent-id');
            expect(reqStub.Request).toContain('[Software Factory Follow-Up from Dev One]');
            const parsed = JSON.parse(reqStub.Comments ?? '{}') as InterAgentCoordinationEnvelope;
            expect(parsed.senderAgentID).toBe('factory-agent-id');
            expect(parsed.senderAgentName).toBe('Software Factory');
            expect(parsed.targetAgentID).toBe('factory-agent-id');
            expect(parsed.targetAgentName).toBe('Software Factory');
            expect(parsed.deliveryMode).toBe('InterAgent');
            expect(params.Params.find((p: ActionParam) => p.Name === 'TargetAgentID')).toBeUndefined();
            expect(params.Params.find((p: ActionParam) => p.Name === 'ReceiptStatus')?.Value).toBe('Queued');
        });

        it('TriggerAgentWakeAction delegates to AgentWakeTriggerService.TriggerWakeForWorkstream for Owner/self wakes and rejects unauthorized cross-user wakes', async () => {
            triggerWakeForWorkstreamMock.mockResolvedValueOnce({
                triggered: true,
                resultCode: 'WAKE_SCHEDULED',
                reason: 'Scheduled immediate wake for task:t-100',
                routineID: 'routine-100',
                targetUserID: 'dev-1',
                targetAgentID: 'factory-agent-id',
                workstreamKey: 'task:t-100',
                nextRunAtISO: '2026-11-09T18:00:00.000Z',
            });

            const ownerUser = makeUser('admin-1', 'Admin Owner');
            ownerUser.Type = 'Owner';

            const params: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: ownerUser,
                Filters: [],
                Params: [
                    { Name: 'TargetUserID', Type: 'Input', Value: 'dev-1' },
                    { Name: 'TargetAgentName', Type: 'Input', Value: 'Software Factory' },
                    { Name: 'WorkstreamKey', Type: 'Input', Value: 'task:t-100' },
                    { Name: 'WakeReason', Type: 'Input', Value: 'Task assigned to Software Factory' },
                    { Name: 'ResumeState', Type: 'Input', Value: { taskID: 't-100' } },
                ],
            };

            const res = await invokeAction(new TriggerAgentWakeAction(), params);
            expect(res.Success).toBe(true);
            expect(res.ResultCode).toBe('SUCCESS');
            expect(triggerWakeForWorkstreamMock).toHaveBeenCalledTimes(1);
            expect(params.Params.find((p: ActionParam) => p.Name === 'RoutineID')?.Value).toBe('routine-100');
            expect(params.Params.find((p: ActionParam) => p.Name === 'TargetAgentID')?.Value).toBe('factory-agent-id');

            // Non-owner cross-user wake is rejected
            const nonOwnerRes = await invokeAction(new TriggerAgentWakeAction(), {
                ...params,
                ContextUser: makeUser('pm-1', 'Product Manager'),
            });
            expect(nonOwnerRes.Success).toBe(false);
            expect(nonOwnerRes.ResultCode).toBe('PERMISSION_DENIED');

            // Agent-invoked cross-user wake is rejected even when ContextUser is Owner
            const agentCrossUserRes = await invokeAction(new TriggerAgentWakeAction(), {
                ...params,
                Context: { AgentID: 'factory-agent-id' },
            });
            expect(agentCrossUserRes.Success).toBe(false);
            expect(agentCrossUserRes.ResultCode).toBe('PERMISSION_DENIED');
        });

        it('ConfigureAgentUserPolicyAction blocks cross-agent targeting, policy loosening by agents, and fails closed on lookup error', async () => {
            // 1. Cross-agent targeting rejected when invoked by an agent
            const crossAgentRes = await invokeAction(new ConfigureAgentUserPolicyAction(), {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('dev-1', 'Dev One'),
                Context: { AgentID: 'factory-agent-id' },
                Filters: [],
                Params: [{ Name: 'AgentID', Type: 'Input', Value: 'cos-agent-id' }],
            });
            expect(crossAgentRes.Success).toBe(false);
            expect(crossAgentRes.ResultCode).toBe('PERMISSION_DENIED');

            // 2. Self-widening (unpausing or raising threshold) rejected when invoked by an agent
            const existingPausedStub = {
                ID: 'policy-paused',
                AgentID: 'factory-agent-id',
                UserID: 'dev-1',
                Status: 'Paused' as MJAIAgentUserPolicyEntity['Status'],
                CoordinationMode: 'Observer' as MJAIAgentUserPolicyEntity['CoordinationMode'],
                AllowInterAgentCoordination: false,
                DefaultDataAccessMode: 'ReadOnly' as MJAIAgentUserPolicyEntity['DefaultDataAccessMode'],
                EmailChannelMode: 'DraftOnly' as MJAIAgentUserPolicyEntity['EmailChannelMode'],
                PhoneChannelMode: 'Disabled' as MJAIAgentUserPolicyEntity['PhoneChannelMode'],
                MessagingChannelMode: 'DraftOnly' as MJAIAgentUserPolicyEntity['MessagingChannelMode'],
                CalendarChannelMode: 'ReadOnly' as MJAIAgentUserPolicyEntity['CalendarChannelMode'],
                RequireApprovalForExternalComms: true,
                RequireApprovalForFinancials: true,
                RequireApprovalForDestructiveActions: true,
                AutoApproveAmountThreshold: 100,
                EntityAccessRulesObject: [],
                ActionPolicyRulesObject: [],
                Save: vi.fn().mockResolvedValue(true),
            };
            const reloadPausedStub = {
                ...existingPausedStub,
                InnerLoad: vi.fn().mockResolvedValue(true),
                Save: vi.fn().mockResolvedValue(true),
            };
            getPolicyMock.mockResolvedValueOnce(existingPausedStub);
            getEntityObjectMock.mockResolvedValueOnce(reloadPausedStub);

            const widenRes = await invokeAction(new ConfigureAgentUserPolicyAction(), {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('dev-1', 'Dev One'),
                Context: { AgentID: 'factory-agent-id' },
                Filters: [],
                Params: [
                    { Name: 'Status', Type: 'Input', Value: 'Active' },
                    { Name: 'AutoApproveAmountThreshold', Type: 'Input', Value: 5000 },
                ],
            });
            expect(widenRes.Success).toBe(false);
            expect(widenRes.ResultCode).toBe('PERMISSION_DENIED');
            expect(widenRes.Message).toMatch(/Cannot widen|Cannot increase/);
            expect(existingPausedStub.Status).toBe('Paused');
            expect(existingPausedStub.Save).not.toHaveBeenCalled();
            expect(reloadPausedStub.Save).not.toHaveBeenCalled();

            // 2b. When ResolvePolicyForAgentAndUser returns a system-user-loaded policy, Configure reloads and saves as ContextUser (and enforces CanUpdate)
            const sysLoadedExisting = {
                ...existingPausedStub,
                ID: 'policy-sys-loaded',
                ContextCurrentUser: { ID: 'sys-user-id', Name: 'System' },
                Save: vi.fn().mockResolvedValue(true),
            };
            const userScopedStub = {
                ...existingPausedStub,
                ID: 'policy-sys-loaded',
                ContextCurrentUser: { ID: 'dev-1', Name: 'Dev One' },
                InnerLoad: vi.fn().mockResolvedValue(true),
                Save: vi.fn().mockResolvedValue(true),
            };
            getPolicyMock.mockResolvedValueOnce(sysLoadedExisting);
            getEntityObjectMock.mockResolvedValueOnce(userScopedStub);

            const humanRes = await invokeAction(new ConfigureAgentUserPolicyAction(), {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('dev-1', 'Dev One'),
                Filters: [],
                Params: [{ Name: 'Status', Type: 'Input', Value: 'Active' }],
            });
            expect(humanRes.Success).toBe(true);
            expect(sysLoadedExisting.Save).not.toHaveBeenCalled();
            expect(userScopedStub.InnerLoad).toHaveBeenCalledTimes(1);
            expect(userScopedStub.Save).toHaveBeenCalledTimes(1);

            // 3. Policy lookup error fails closed
            getPolicyMock.mockResolvedValueOnce({
                status: 'error',
                policy: null,
                errorMessage: 'Database unavailable',
            });
            const errRes = await invokeAction(new ConfigureAgentUserPolicyAction(), {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('dev-1', 'Dev One'),
                Context: { AgentID: 'factory-agent-id' },
                Filters: [],
                Params: [{ Name: 'DisplayNameOverride', Type: 'Input', Value: 'Builder' }],
            });
            expect(errRes.Success).toBe(false);
            expect(errRes.ResultCode).toBe('POLICY_LOOKUP_FAILED');
        });

        it('SendInterAgentRequestAction blocks sender spoofing, inactive TargetUserID, and fails closed on lookup error', async () => {
            // 1. Spoofed sender AgentName rejected when invoked by factory-agent-id
            const spoofRes = await invokeAction(new SendInterAgentRequestAction(), {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('dev-1', 'Dev One'),
                Context: { AgentID: 'factory-agent-id' },
                Filters: [],
                Params: [
                    { Name: 'AgentName', Type: 'Input', Value: 'Chief of Staff' },
                    { Name: 'TargetUserID', Type: 'Input', Value: 'reviewer-2' },
                    { Name: 'Subject', Type: 'Input', Value: 'Spoof attempt' },
                    { Name: 'Message', Type: 'Input', Value: 'Pretending to be Chief of Staff' },
                ],
            });
            expect(spoofRes.Success).toBe(false);
            expect(spoofRes.ResultCode).toBe('PERMISSION_DENIED');

            // 2. Inactive or non-existent TargetUserID rejected
            runViewMock.mockImplementationOnce(async () => ({
                Success: true,
                Results: [{ ID: 'reviewer-2', IsActive: false }],
            }));
            const inactiveRes = await invokeAction(new SendInterAgentRequestAction(), {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('dev-1', 'Dev One'),
                Context: { AgentID: 'factory-agent-id' },
                Filters: [],
                Params: [
                    { Name: 'TargetUserID', Type: 'Input', Value: 'reviewer-2' },
                    { Name: 'Subject', Type: 'Input', Value: 'Check' },
                    { Name: 'Message', Type: 'Input', Value: 'Hello' },
                ],
            });
            expect(inactiveRes.Success).toBe(false);
            expect(inactiveRes.ResultCode).toBe('VALIDATION_ERROR');

            // 3. Policy lookup error fails closed
            getPolicyMock.mockResolvedValueOnce({
                status: 'error',
                policy: null,
                errorMessage: 'Policy query failed',
            });
            const lookupErrRes = await invokeAction(new SendInterAgentRequestAction(), {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('dev-1', 'Dev One'),
                Context: { AgentID: 'factory-agent-id' },
                Filters: [],
                Params: [
                    { Name: 'TargetUserID', Type: 'Input', Value: 'reviewer-2' },
                    { Name: 'Subject', Type: 'Input', Value: 'Check' },
                    { Name: 'Message', Type: 'Input', Value: 'Hello' },
                ],
            });
            expect(lookupErrRes.Success).toBe(false);
            expect(lookupErrRes.ResultCode).toBe('POLICY_LOOKUP_FAILED');

            // 4. Non-system caller attempting to pass RequestForUserID has RequestForUserID pinned to ContextUser.ID
            getPolicyMock
                .mockResolvedValueOnce({
                    Status: 'Active',
                    CoordinationMode: 'Autonomous',
                    AllowInterAgentCoordination: true,
                })
                .mockResolvedValueOnce({
                    Status: 'Active',
                    AllowInterAgentCoordination: true,
                });
            const pinnedReqStub = {
                ID: 'req-pinned-1',
                AgentID: '',
                RequestTypeID: null as string | null,
                RequestedAt: null as Date | null,
                RequestForUserID: null as string | null,
                Status: 'Requested' as MJAIAgentRequestEntity['Status'],
                Priority: 50,
                Request: '',
                Comments: null as string | null,
                Save: vi.fn().mockResolvedValue(true),
            };
            getEntityObjectMock.mockResolvedValueOnce(pinnedReqStub);

            const spoofRequestForUserRes = await invokeAction(new SendInterAgentRequestAction(), {
                Action: {} as RunActionParams['Action'],
                ContextUser: makeUser('dev-1', 'Dev One'),
                Context: { AgentID: 'factory-agent-id' },
                Filters: [],
                Params: [
                    { Name: 'TargetUserID', Type: 'Input', Value: 'reviewer-2' },
                    { Name: 'RequestForUserID', Type: 'Input', Value: 'unrelated-user-3' },
                    { Name: 'Subject', Type: 'Input', Value: 'Check' },
                    { Name: 'Message', Type: 'Input', Value: 'Hello' },
                ],
            });
            expect(spoofRequestForUserRes.Success).toBe(true);
            expect(pinnedReqStub.RequestForUserID).toBe('dev-1');
        });
    });
});
