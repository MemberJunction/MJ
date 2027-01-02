/**
 * @fileoverview Wave C security hardening regression tests for `@memberjunction/core-actions` AI actions:
 * - F-23: `SendInterAgentRequestAction` (fail-closed on null senderPolicy, CanCreate check, recipient allowlist,
 *   verified server scope, opaque receipt hiding DeliveryMode and private derived TargetAgentID/Name)
 * - F-24: `GetAgentChannelAction` (contextUser execution + FLS projection) & `ReplyInAgentChannelAction`
 *   (CanUpdate + owner/initiator authority gate for ResolveChannel=true)
 * - F-44: `GetMyAgentContextAction` (CanUserViewAgent + OwnerUserID) & `FindColleagueAction` (no systemUser policy probing)
 * - M6: `ExecuteAgentAction` & Agent Channel actions refuse widget-guest / elevated-guest cross-scope IDs
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import {
    ANONYMOUS_USER_ID,
    EntityInfo,
    FieldPermissionAccess,
    RunView,
    ServerOperationScopeManager,
    UserRoleInfo,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import type {
    MJAIAgentRequestEntity,
    MJAIAgentUserPolicyEntity,
    MJAgentChannelEntity,
    MJConversationDetailEntity,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine, TypedActionPolicyGuard } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { INTER_AGENT_REQUEST_CREATE_OPERATION } from '@memberjunction/ai-agents';
import { UserCache } from '@memberjunction/generic-database-provider';
import { SendInterAgentRequestAction } from '../custom/ai/send-inter-agent-request.action';
import { ConfigureAgentUserPolicyAction } from '../custom/ai/configure-agent-user-policy.action';
import { ScheduleNextAgentWakeAction } from '../custom/ai/schedule-next-agent-wake.action';
import { GetAgentChannelAction, OpenAgentChannelAction, ReplyInAgentChannelAction } from '../custom/ai/agent-channel.action';
import { FindColleagueAction, GetMyAgentContextAction } from '../custom/ai/chief-of-staff-core-reads.action';
import { ExecuteAgentAction } from '../custom/ai/execute-agent.action';
import { AgentWakeTriggerService } from '@memberjunction/ai-agents';

const ALICE_ID = '11111111-1111-4111-8111-111111111111';
const BOB_ID = '22222222-2222-4222-8222-222222222222';
const SYSTEM_ID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';
const ROOT_COS_ID = '33333333-3333-4333-8333-333333333333';
const BOB_DERIVED_COS_ID = '44444444-4444-4444-8444-444444444444';

function makeUser(id: string, name: string, type: 'User' | 'Owner' = 'User', extra: Partial<UserInfo> = {}): UserInfo {
    return {
        ID: id,
        Name: name,
        Email: `${name.toLowerCase().replace(/\s+/g, '.')}@example.com`,
        Type: type,
        IsActive: true,
        UserRoles: [],
        ...extra,
    } as Partial<UserInfo> as UserInfo;
}

const alice = makeUser(ALICE_ID, 'Alice User');
const bob = makeUser(BOB_ID, 'Bob Exec');
const systemUser = makeUser(SYSTEM_ID, 'System', 'Owner');
const widgetGuest = makeUser(ANONYMOUS_USER_ID, 'Guest', 'User', {
    IsMagicLinkAnonymous: true,
    WidgetGuestContext: { WidgetID: 'widget-1' } as UserInfo['WidgetGuestContext'],
});

interface TestableAction {
    InternalRunAction(params: RunActionParams): Promise<ActionResultSimple>;
}

function invoke(action: object, params: RunActionParams): Promise<ActionResultSimple> {
    return (action as TestableAction).InternalRunAction(params);
}

beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
    vi.spyOn(UserCache.Instance, 'FindUser').mockResolvedValue(bob);
    vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(AIEngine.Instance, 'ResolveAgentRequestTypeID').mockResolvedValue('approval-type-id');
    vi.spyOn(TypedActionPolicyGuard, 'CheckEntityAccess').mockResolvedValue({
        Allowed: true,
        Active: false,
        DeniedFieldPatterns: [],
    });
});

describe('Wave C — F-23: SendInterAgentRequestAction hardening', () => {
    const rootCos = { ID: ROOT_COS_ID, Name: 'Chief of Staff', BaseAgentID: null, ParentID: null, OwnerUserID: null };
    const bobDerivedCos = {
        ID: BOB_DERIVED_COS_ID,
        Name: 'Bob Secret Exec CoS',
        BaseAgentID: ROOT_COS_ID,
        ParentID: null,
        OwnerUserID: BOB_ID,
    };

    beforeEach(() => {
        vi.spyOn(AIEngine.Instance, 'Agents', 'get').mockReturnValue([rootCos, bobDerivedCos] as never);
        vi.spyOn(AIEngine.Instance, 'CanUserRunAgent').mockResolvedValue(true);
        vi.spyOn(AIEngine.Instance, 'ResolvePrimaryUserAgentInstance').mockImplementation((_rootId, userId) =>
            userId === BOB_ID ? (bobDerivedCos as never) : undefined
        );
    });

    it('fails closed with POLICY_DENIED when senderPolicy is null', async () => {
        vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser').mockResolvedValue({
            status: 'none',
            policy: null,
        });

        const res = await invoke(new SendInterAgentRequestAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Filters: [],
            Params: [
                { Name: 'TargetUserID', Type: 'Input', Value: BOB_ID },
                { Name: 'Subject', Type: 'Input', Value: 'Unsolicited wake' },
                { Name: 'Message', Type: 'Input', Value: 'Trying without sender policy' },
            ],
        });

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('POLICY_DENIED');
    });

    it('refuses when caller lacks CanCreate permission on MJ: AI Agent Requests', async () => {
        const md = {
            EntityByName: vi.fn((name: string) =>
                name === 'MJ: AI Agent Requests'
                    ? ({ GetUserPermisions: () => ({ CanCreate: false }) } as Partial<EntityInfo> as EntityInfo)
                    : undefined
            ),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const res = await invoke(new SendInterAgentRequestAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Provider: md,
            Filters: [],
            Params: [
                { Name: 'TargetUserID', Type: 'Input', Value: BOB_ID },
                { Name: 'Subject', Type: 'Input', Value: 'Denied create' },
                { Name: 'Message', Type: 'Input', Value: 'Body' },
            ],
        });

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('PERMISSION_DENIED');
    });

    it('enters verified server scope during Save, enforces recipient allowlist, and returns opaque receipt without leaking DeliveryMode or private derived agent details', async () => {
        vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser')
            .mockResolvedValueOnce({
                status: 'found',
                policy: {
                    Status: 'Active',
                    CoordinationMode: 'Autonomous',
                    AllowInterAgentCoordination: true,
                } as Partial<MJAIAgentUserPolicyEntity> as MJAIAgentUserPolicyEntity,
            })
            .mockResolvedValueOnce({
                status: 'found',
                policy: {
                    Status: 'Active',
                    AllowInterAgentCoordination: true,
                    Settings: JSON.stringify({ allowedInterAgentSenderUserIDs: ['99999999-9999-4999-8999-999999999999'] }),
                } as Partial<MJAIAgentUserPolicyEntity> as MJAIAgentUserPolicyEntity,
            });

        let scopeAtSave: { userId?: string; targetRecordId?: string; operationKey?: string } | null = null;
        const savedRequest: Partial<MJAIAgentRequestEntity> = {
            ID: 'req-opaque-1',
            Save: vi.fn(async () => {
                const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                    [INTER_AGENT_REQUEST_CREATE_OPERATION],
                    'MJ: AI Agent Requests'
                );
                scopeAtSave = frame ? { userId: frame.userId, targetRecordId: frame.targetRecordId, operationKey: frame.operationKey } : null;
                return true;
            }),
        };

        const md = {
            EntityByName: vi.fn(() => ({ GetUserPermisions: () => ({ CanCreate: true }) })),
            GetEntityObject: vi.fn(async () => savedRequest),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const params: RunActionParams = {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Provider: md,
            Filters: [],
            Params: [
                { Name: 'TargetUserID', Type: 'Input', Value: BOB_ID },
                { Name: 'Subject', Type: 'Input', Value: 'Budget question' },
                { Name: 'Message', Type: 'Input', Value: 'Checking Q4 budget.' },
            ],
        };

        const res = await invoke(new SendInterAgentRequestAction(), params);
        expect(res.Success).toBe(true);
        expect(scopeAtSave).toEqual({
            operationKey: INTER_AGENT_REQUEST_CREATE_OPERATION,
            userId: ALICE_ID,
            targetRecordId: BOB_ID,
        });

        // Recipient allowlist excluded Alice, so internal envelope downgraded to DirectUserRequest
        const env = JSON.parse(savedRequest.Comments ?? '{}') as { deliveryMode?: string; targetUserID?: string };
        expect(env.deliveryMode).toBe('DirectUserRequest');
        expect(env.targetUserID).toBe(BOB_ID);

        // Opaque receipt must NOT disclose DeliveryMode, private derived agent ID, or private derived agent Name
        expect(res.Message).not.toContain('DirectUserRequest');
        expect(res.Message).not.toContain('InterAgent');
        expect(res.Message).not.toContain(BOB_DERIVED_COS_ID);
        expect(res.Message).not.toContain('Bob Secret Exec CoS');
        expect(params.Params.find((p: ActionParam) => p.Name === 'DeliveryMode')).toBeUndefined();
        expect(params.Params.find((p: ActionParam) => p.Name === 'TargetAgentID')).toBeUndefined();
        expect(params.Params.find((p: ActionParam) => p.Name === 'ReceiptStatus')?.Value).toBe('Queued');
    });
});

describe('Wave C — F-24: GetAgentChannelAction & ReplyInAgentChannelAction', () => {
    it('executes GetAgentChannelAction reads under contextUser (never systemUser) and applies FLS projection', async () => {
        const capturedUsers: Array<{ entity: string; userId?: string }> = [];
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (rvParams: { EntityName: string }, user?: UserInfo) => {
                capturedUsers.push({ entity: rvParams.EntityName, userId: user?.ID });
                if (rvParams.EntityName === 'MJ: Agent Channel Participants') {
                    return {
                        Success: true,
                        Results: [{ ID: 'part-1', UserID: ALICE_ID, User: 'Alice', AgentID: ROOT_COS_ID, Agent: 'CoS', Role: 'Participant', JoinedAt: new Date() }],
                    };
                }
                if (rvParams.EntityName === 'MJ: Conversation Details') {
                    return {
                        Success: true,
                        Results: [{ ID: 'det-1', Role: 'AI', UserID: ALICE_ID, AgentID: ROOT_COS_ID, Message: 'TOP_SECRET_MESSAGE_BODY', __mj_CreatedAt: new Date() }],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as Partial<RunView> as RunView);

        const entityLoadUsers: Array<{ entity: string; userId?: string }> = [];
        const hrRoleId = 'A0000000-0000-0000-0000-000000000001';
        const internRoleId = 'A0000000-0000-0000-0000-000000000003';
        const internAlice = makeUser(ALICE_ID, 'Alice Intern');
        (internAlice as unknown as Record<string, unknown>)['_UserRoles'] = [
            new UserRoleInfo({ UserID: ALICE_ID, RoleID: internRoleId, Role: 'Intern' }),
        ];
        const detailEntityId = 'entity-conv-details-fls';
        const restrictedDetailEntityInfo = new EntityInfo({
            ID: detailEntityId,
            Name: 'MJ: Conversation Details',
            SchemaName: '__mj',
            BaseTable: 'ConversationDetail',
            BaseView: 'vwConversationDetails',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EnableFieldLevelSecurity: true,
            Permissions: [hrRoleId, internRoleId].map((RoleID) => ({
                EntityID: detailEntityId,
                RoleID,
                CanCreate: true,
                CanRead: true,
                CanUpdate: true,
                CanDelete: true,
            })),
            Fields: [
                {
                    ID: 'f-det-id',
                    EntityID: detailEntityId,
                    Sequence: 1,
                    Name: 'ID',
                    Entity: 'MJ: Conversation Details',
                    Type: 'uniqueidentifier',
                    IsPrimaryKey: true,
                    AllowsNull: false,
                    EntityFieldPermissions: [hrRoleId, internRoleId].map((RoleID, i) => ({
                        ID: `p-id-${i}`,
                        EntityFieldID: 'f-det-id',
                        RoleID,
                        ReadAccess: FieldPermissionAccess.Allow,
                    })),
                },
                {
                    ID: 'f-det-msg',
                    EntityID: detailEntityId,
                    Sequence: 2,
                    Name: 'Message',
                    Entity: 'MJ: Conversation Details',
                    Type: 'nvarchar',
                    AllowsNull: true,
                    EntityFieldPermissions: [
                        {
                            ID: 'p-msg-hr',
                            EntityFieldID: 'f-det-msg',
                            RoleID: hrRoleId,
                            ReadAccess: FieldPermissionAccess.Allow,
                        },
                    ],
                },
            ],
        });

        const md = {
            EntityByName: vi.fn((name: string) =>
                name === 'MJ: Conversation Details' ? restrictedDetailEntityInfo : undefined
            ),
            GetEntityObject: vi.fn(async (entityName: string, user?: UserInfo) => {
                entityLoadUsers.push({ entity: entityName, userId: user?.ID });
                return {
                    ID: 'chan-1',
                    Topic: 'Q4 Plan',
                    ChannelStatus: 'Open',
                    ConsecutiveAgentTurns: 1,
                    MaxConsecutiveAgentTurns: 10,
                    HourlyWakeCount: 1,
                    MaxHourlyWakes: 6,
                    Load: vi.fn(async () => true),
                };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const res = await invoke(new GetAgentChannelAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: internAlice,
            Provider: md,
            Filters: [],
            Params: [{ Name: 'ChannelID', Type: 'Input', Value: 'chan-1' }],
        });

        expect(res.Success).toBe(true);
        // Every RunView and entity Load used alice, NEVER systemUser
        expect(capturedUsers.every((c) => c.userId === ALICE_ID)).toBe(true);
        expect(entityLoadUsers.every((c) => c.userId === ALICE_ID)).toBe(true);
        // Real EntityInfo FLS projection stripped the denied Message field before serialization
        expect(res.Message).not.toContain('TOP_SECRET_MESSAGE_BODY');
    });

    it('denies ReplyInAgentChannelAction ResolveChannel=true for non-initiator Participant and when CanUpdate is false', async () => {
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [{ ID: 'part-alice', UserID: ALICE_ID, Role: 'Participant' }],
            }),
        } as Partial<RunView> as RunView);

        const channel: Partial<MJAgentChannelEntity> = {
            ID: 'chan-1',
            UserID: BOB_ID,
            Topic: 'Executive Channel',
            ChannelStatus: 'Open',
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        };
        const detail: Partial<MJConversationDetailEntity> = {
            ID: 'det-1',
            NewRecord: vi.fn(),
            Save: vi.fn(async () => true),
        };

        // Case 1: Participant (not owner, not Initiator) tries to resolve -> PERMISSION_DENIED
        const mdAllowedUpdate = {
            EntityByName: vi.fn(() => ({ GetUserPermisions: () => ({ CanUpdate: true }) })),
            GetEntityObject: vi.fn(async (name: string) => (name === 'MJ: Agent Channels' ? channel : detail)),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const nonInitiatorRes = await invoke(new ReplyInAgentChannelAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Provider: mdAllowedUpdate,
            Filters: [],
            Params: [
                { Name: 'ChannelID', Type: 'Input', Value: 'chan-1' },
                { Name: 'Message', Type: 'Input', Value: 'Closing this unilaterally' },
                { Name: 'ResolveChannel', Type: 'Input', Value: true },
            ],
        });
        expect(nonInitiatorRes.Success).toBe(false);
        expect(nonInitiatorRes.ResultCode).toBe('PERMISSION_DENIED');
        expect(channel.Save).not.toHaveBeenCalled();
        expect(detail.Save).not.toHaveBeenCalled();

        // Case 2: Initiator lacks CanUpdate on MJ: Agent Channels -> PERMISSION_DENIED
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [{ ID: 'part-alice', UserID: ALICE_ID, Role: 'Initiator' }],
            }),
        } as Partial<RunView> as RunView);

        const mdDeniedUpdate = {
            EntityByName: vi.fn(() => ({ GetUserPermisions: () => ({ CanUpdate: false }) })),
            GetEntityObject: vi.fn(async (name: string) => (name === 'MJ: Agent Channels' ? channel : detail)),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const noUpdatePermRes = await invoke(new ReplyInAgentChannelAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Provider: mdDeniedUpdate,
            Filters: [],
            Params: [
                { Name: 'ChannelID', Type: 'Input', Value: 'chan-1' },
                { Name: 'Message', Type: 'Input', Value: 'Closing without CanUpdate' },
                { Name: 'ResolveChannel', Type: 'Input', Value: true },
            ],
        });
        expect(noUpdatePermRes.Success).toBe(false);
        expect(noUpdatePermRes.ResultCode).toBe('PERMISSION_DENIED');
        expect(channel.Save).not.toHaveBeenCalled();
    });
});

describe('Wave C — F-44: GetMyAgentContextAction & FindColleagueAction', () => {
    it('blocks GetMyAgentContextAction from disclosing another user’s BaseAgentID-derived agent or non-viewable agent', async () => {
        const bobDerived = {
            ID: BOB_DERIVED_COS_ID,
            Name: 'Bob Private CoS',
            BaseAgentID: ROOT_COS_ID,
            ParentID: null,
            OwnerUserID: BOB_ID,
        };
        const hiddenRoot = {
            ID: ROOT_COS_ID,
            Name: 'Restricted Root Agent',
            BaseAgentID: null,
            ParentID: null,
            OwnerUserID: null,
        };
        vi.spyOn(AIEngine.Instance, 'Agents', 'get').mockReturnValue([bobDerived, hiddenRoot] as never);
        vi.spyOn(AIEngine.Instance, 'CanUserViewAgent').mockImplementation(async (agentId) => agentId !== ROOT_COS_ID);

        const derivedRes = await invoke(new GetMyAgentContextAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: BOB_DERIVED_COS_ID }],
        });
        expect(derivedRes.Success).toBe(false);
        expect(derivedRes.ResultCode).toBe('AGENT_NOT_FOUND');

        const hiddenRes = await invoke(new GetMyAgentContextAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: ROOT_COS_ID }],
        });
        expect(hiddenRes.Success).toBe(false);
        expect(hiddenRes.ResultCode).toBe('AGENT_NOT_FOUND');
    });

    it('P2-7 / F-44: restores opt-in colleague discovery for regular UI users without leaking private policy instructions or non-opt-in statuses', async () => {
        const CAROL_ID = '55555555-5555-4555-8555-555555555555';
        const DAVE_ID = '66666666-6666-4666-8666-666666666666';
        vi.spyOn(AIEngine.Instance, 'Agents', 'get').mockReturnValue([
            { ID: ROOT_COS_ID, Name: 'Chief of Staff', BaseAgentID: null, ParentID: null, OwnerUserID: null },
        ] as never);
        vi.spyOn(AIEngine.Instance, 'CanUserViewAgent').mockResolvedValue(true);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [
                    { ID: BOB_ID, Name: 'Bob Private', FirstName: 'Bob', LastName: 'Private', Email: 'bob@example.com', Title: 'CEO' },
                    { ID: CAROL_ID, Name: 'Carol OptIn', FirstName: 'Carol', LastName: 'OptIn', Email: 'carol@example.com', Title: 'VP' },
                    { ID: DAVE_ID, Name: 'Dave Manager', FirstName: 'Dave', LastName: 'Manager', Email: 'dave@example.com', Title: 'Dir' },
                ],
            }),
        } as Partial<RunView> as RunView);

        const policySpy = vi
            .spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser')
            .mockImplementation(async (_agentId, userId) => {
                if (userId === BOB_ID) {
                    return {
                        status: 'found',
                        policy: {
                            Status: 'Active',
                            AllowInterAgentCoordination: true,
                            InstructionsOverride: 'CONFIDENTIAL_BOB_INSTRUCTIONS',
                            Settings: JSON.stringify({ interAgentDirectoryVisible: false }),
                        } as Partial<MJAIAgentUserPolicyEntity> as MJAIAgentUserPolicyEntity,
                    };
                }
                if (userId === CAROL_ID) {
                    return {
                        status: 'found',
                        policy: {
                            Status: 'Active',
                            AllowInterAgentCoordination: true,
                            InstructionsOverride: 'CONFIDENTIAL_CAROL_INSTRUCTIONS',
                            Settings: JSON.stringify({ interAgentDirectoryVisible: true }),
                        } as Partial<MJAIAgentUserPolicyEntity> as MJAIAgentUserPolicyEntity,
                    };
                }
                return {
                    status: 'found',
                    policy: {
                        Status: 'Paused',
                        AllowInterAgentCoordination: true,
                        Settings: JSON.stringify({ interAgentDirectoryVisible: true }),
                    } as Partial<MJAIAgentUserPolicyEntity> as MJAIAgentUserPolicyEntity,
                };
            });

        const res = await invoke(new FindColleagueAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Filters: [],
            Params: [{ Name: 'Query', Type: 'Input', Value: 'a' }],
        });

        expect(res.Success).toBe(true);
        expect(policySpy).toHaveBeenCalledTimes(3);
        // Never leak private policy instructions or raw settings
        expect(res.Message).not.toContain('CONFIDENTIAL_BOB_INSTRUCTIONS');
        expect(res.Message).not.toContain('CONFIDENTIAL_CAROL_INSTRUCTIONS');
        expect(res.Message).not.toContain('Paused');

        const parsed = JSON.parse(res.Message ?? '{}') as {
            Colleagues: Array<{ UserID: string; AcceptsInterAgentCoordination: boolean }>;
        };
        const byId = new Map(parsed.Colleagues.map((c) => [c.UserID, c.AcceptsInterAgentCoordination]));
        expect(byId.get(BOB_ID)).toBe(false);
        expect(byId.get(CAROL_ID)).toBe(true);
        expect(byId.get(DAVE_ID)).toBe(false);
    });
});

describe('Wave C — P0-4: OpenAgentChannelAction hardening', () => {
    const rootCos = { ID: ROOT_COS_ID, Name: 'Chief of Staff', BaseAgentID: null, ParentID: null, OwnerUserID: null, Status: 'Active' };
    const bobDerivedCos = {
        ID: BOB_DERIVED_COS_ID,
        Name: 'Bob Private Exec CoS',
        BaseAgentID: ROOT_COS_ID,
        ParentID: null,
        OwnerUserID: BOB_ID,
        Status: 'Active',
    };

    beforeEach(() => {
        vi.spyOn(AIEngine.Instance, 'Agents', 'get').mockReturnValue([rootCos, bobDerivedCos] as never);
        vi.spyOn(AIEngine.Instance, 'CanUserViewAgent').mockResolvedValue(true);
        vi.spyOn(AIEngine.Instance, 'CanUserRunAgent').mockResolvedValue(true);
        vi.spyOn(AIEngine.Instance, 'ResolvePrimaryUserAgentInstance').mockImplementation((_rootId, userId) =>
            userId === BOB_ID ? (bobDerivedCos as never) : undefined
        );
    });

    it('refuses widget-guest and elevated-guest callers with PERMISSION_DENIED', async () => {
        const directGuestRes = await invoke(new OpenAgentChannelAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: widgetGuest,
            Filters: [],
            Params: [
                { Name: 'Topic', Type: 'Input', Value: 'Guest attack' },
                { Name: 'InitialMessage', Type: 'Input', Value: 'Hello' },
                { Name: 'TargetUserID', Type: 'Input', Value: BOB_ID },
            ],
        });
        expect(directGuestRes.Success).toBe(false);
        expect(directGuestRes.ResultCode).toBe('PERMISSION_DENIED');

        const elevatedGuestRes = await invoke(new OpenAgentChannelAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: systemUser,
            Context: { IsElevatedGuestRun: true, ElevatedFromUserID: ANONYMOUS_USER_ID },
            Filters: [],
            Params: [
                { Name: 'Topic', Type: 'Input', Value: 'Elevated guest attack' },
                { Name: 'InitialMessage', Type: 'Input', Value: 'Hello' },
                { Name: 'TargetUserID', Type: 'Input', Value: BOB_ID },
            ],
        });
        expect(elevatedGuestRes.Success).toBe(false);
        expect(elevatedGuestRes.ResultCode).toBe('PERMISSION_DENIED');
    });

    it('blocks targeting another user’s private derived agent by ID or Name and never pivots OwnerUserID into a cross-user peer', async () => {
        const byIdRes = await invoke(new OpenAgentChannelAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Filters: [],
            Params: [
                { Name: 'Topic', Type: 'Input', Value: 'Probe private agent' },
                { Name: 'InitialMessage', Type: 'Input', Value: 'Wake Bob via private ID' },
                { Name: 'TargetAgentID', Type: 'Input', Value: BOB_DERIVED_COS_ID },
            ],
        });
        expect(byIdRes.Success).toBe(false);
        expect(byIdRes.ResultCode).toBe('AGENT_NOT_FOUND');
        expect(byIdRes.Message).not.toContain(BOB_ID);
        expect(byIdRes.Message).not.toContain(BOB_DERIVED_COS_ID);

        const byNameRes = await invoke(new OpenAgentChannelAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Filters: [],
            Params: [
                { Name: 'Topic', Type: 'Input', Value: 'Probe private agent by name' },
                { Name: 'InitialMessage', Type: 'Input', Value: 'Wake Bob via private Name' },
                { Name: 'TargetAgentName', Type: 'Input', Value: 'Bob Private Exec CoS' },
            ],
        });
        expect(byNameRes.Success).toBe(false);
        expect(byNameRes.ResultCode).toBe('AGENT_NOT_FOUND');
    });

    it('COSW3: resolves seeded root Chief of Staff agent owned by System user for regular UI callers while still hiding another user’s derived agent', async () => {
        const systemOwnedRootCos = {
            ID: ROOT_COS_ID,
            Name: 'Chief of Staff',
            BaseAgentID: null,
            ParentID: null,
            OwnerUserID: SYSTEM_ID,
            Status: 'Active',
        };
        vi.spyOn(AIEngine.Instance, 'Agents', 'get').mockReturnValue([systemOwnedRootCos, bobDerivedCos] as never);
        vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser').mockResolvedValueOnce({
            status: 'none',
            policy: null,
        });

        // Must resolve the root agent (NOT AGENT_NOT_FOUND) and reach sender policy validation
        const res = await invoke(new OpenAgentChannelAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Filters: [],
            Params: [
                { Name: 'Topic', Type: 'Input', Value: 'COSW3 Root CoS' },
                { Name: 'InitialMessage', Type: 'Input', Value: 'Hello' },
                { Name: 'TargetUserID', Type: 'Input', Value: BOB_ID },
            ],
        });
        expect(res.ResultCode).toBe('POLICY_DENIED');
    });

    it('enforces CanUserViewAgent and CanUserRunAgent asynchronously for resolved agents', async () => {
        vi.spyOn(AIEngine.Instance, 'CanUserViewAgent').mockResolvedValueOnce(false);
        const deniedView = await invoke(new OpenAgentChannelAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Filters: [],
            Params: [
                { Name: 'Topic', Type: 'Input', Value: 'No view' },
                { Name: 'InitialMessage', Type: 'Input', Value: 'Hi' },
                { Name: 'TargetUserID', Type: 'Input', Value: BOB_ID },
            ],
        });
        expect(deniedView.Success).toBe(false);
        expect(deniedView.ResultCode).toBe('PERMISSION_DENIED');

        vi.spyOn(AIEngine.Instance, 'CanUserRunAgent').mockResolvedValueOnce(false);
        const deniedRun = await invoke(new OpenAgentChannelAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Filters: [],
            Params: [
                { Name: 'Topic', Type: 'Input', Value: 'No run' },
                { Name: 'InitialMessage', Type: 'Input', Value: 'Hi' },
                { Name: 'TargetUserID', Type: 'Input', Value: BOB_ID },
            ],
        });
        expect(deniedRun.Success).toBe(false);
        expect(deniedRun.ResultCode).toBe('PERMISSION_DENIED');
    });

    it('fails closed when senderPolicy is null, inactive, or lacks AllowInterAgentCoordination === true', async () => {
        vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser').mockResolvedValueOnce({
            status: 'none',
            policy: null,
        });
        const nullRes = await invoke(new OpenAgentChannelAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Filters: [],
            Params: [
                { Name: 'Topic', Type: 'Input', Value: 'No policy' },
                { Name: 'InitialMessage', Type: 'Input', Value: 'Hi' },
                { Name: 'TargetUserID', Type: 'Input', Value: BOB_ID },
            ],
        });
        expect(nullRes.Success).toBe(false);
        expect(nullRes.ResultCode).toBe('POLICY_DENIED');

        vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser').mockResolvedValueOnce({
            status: 'found',
            policy: {
                Status: 'Active',
                CoordinationMode: 'Autonomous',
                AllowInterAgentCoordination: undefined as unknown as boolean,
            } as Partial<MJAIAgentUserPolicyEntity> as MJAIAgentUserPolicyEntity,
        });
        const undefinedAllowRes = await invoke(new OpenAgentChannelAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Filters: [],
            Params: [
                { Name: 'Topic', Type: 'Input', Value: 'Undefined allow' },
                { Name: 'InitialMessage', Type: 'Input', Value: 'Hi' },
                { Name: 'TargetUserID', Type: 'Input', Value: BOB_ID },
            ],
        });
        expect(undefinedAllowRes.Success).toBe(false);
        expect(undefinedAllowRes.ResultCode).toBe('POLICY_DENIED');
    });

    it('enforces target allowedInterAgentSenderUserIDs without leaking victim IDs, and redacts private derived agentId on authorized cross-user channels', async () => {
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [bob] }),
        } as Partial<RunView> as RunView);

        // 1. Target allowlist excludes Alice -> opaque POLICY_DENIED with no victim ID leak
        vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser')
            .mockResolvedValueOnce({
                status: 'found',
                policy: {
                    Status: 'Active',
                    CoordinationMode: 'Autonomous',
                    AllowInterAgentCoordination: true,
                } as Partial<MJAIAgentUserPolicyEntity> as MJAIAgentUserPolicyEntity,
            })
            .mockResolvedValueOnce({
                status: 'found',
                policy: {
                    Status: 'Active',
                    AllowInterAgentCoordination: true,
                    Settings: JSON.stringify({ allowedInterAgentSenderUserIDs: ['99999999-9999-4999-8999-999999999999'] }),
                } as Partial<MJAIAgentUserPolicyEntity> as MJAIAgentUserPolicyEntity,
            });

        const deniedAllowlist = await invoke(new OpenAgentChannelAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Filters: [],
            Params: [
                { Name: 'Topic', Type: 'Input', Value: 'Blocked by allowlist' },
                { Name: 'InitialMessage', Type: 'Input', Value: 'Hi Bob' },
                { Name: 'TargetUserID', Type: 'Input', Value: BOB_ID },
            ],
        });
        expect(deniedAllowlist.Success).toBe(false);
        expect(deniedAllowlist.ResultCode).toBe('POLICY_DENIED');
        expect(deniedAllowlist.Message).not.toContain(BOB_ID);
        expect(deniedAllowlist.Message).not.toContain(BOB_DERIVED_COS_ID);

        // 2. Authorized cross-user channel succeeds and omits victim private derived agentId from payload
        vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser')
            .mockResolvedValueOnce({
                status: 'found',
                policy: {
                    Status: 'Active',
                    CoordinationMode: 'Autonomous',
                    AllowInterAgentCoordination: true,
                } as Partial<MJAIAgentUserPolicyEntity> as MJAIAgentUserPolicyEntity,
            })
            .mockResolvedValueOnce({
                status: 'found',
                policy: {
                    Status: 'Active',
                    AllowInterAgentCoordination: true,
                    Settings: JSON.stringify({ allowedInterAgentSenderUserIDs: [ALICE_ID] }),
                } as Partial<MJAIAgentUserPolicyEntity> as MJAIAgentUserPolicyEntity,
            });

        const md = {
            GetEntityObject: vi.fn(async (name: string) => ({
                ID: `${name}-ok-1`,
                NewRecord: vi.fn(),
                Save: vi.fn(async () => true),
                LatestResult: null,
            })),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        vi.spyOn(AgentWakeTriggerService.Instance, 'TriggerWakeOnAgentChannelMessage').mockResolvedValue({
            channelID: 'MJ: Agent Channels-ok-1',
            channelStatus: 'Open',
            pausedByGuard: false,
            pauseReason: null,
            results: [
                {
                    triggered: true,
                    resultCode: 'WAKE_SCHEDULED',
                    reason: 'Scheduled',
                    targetUserID: BOB_ID,
                    targetAgentID: BOB_DERIVED_COS_ID,
                } as never,
            ],
        });

        const okRes = await invoke(new OpenAgentChannelAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Provider: md,
            Filters: [],
            Params: [
                { Name: 'Topic', Type: 'Input', Value: 'Authorized cross-user sync' },
                { Name: 'InitialMessage', Type: 'Input', Value: 'Hello Bob' },
                { Name: 'TargetUserID', Type: 'Input', Value: BOB_ID },
            ],
        });
        expect(okRes.Success).toBe(true);
        expect(okRes.Message).not.toContain(BOB_DERIVED_COS_ID);
        expect(okRes.Message).not.toContain(BOB_ID);
    });
});

describe('Wave C — M6: ExecuteAgentAction & AgentChannelAction reject widget/elevated guest cross-scope IDs', () => {
    it('refuses ConversationDetailID, LastRunID, and ChannelID supplied by widget guest or elevated guest context', async () => {
        vi.spyOn(AIEngine.Instance, 'Agents', 'get').mockReturnValue([
            { ID: ROOT_COS_ID, Name: 'Support Agent', Status: 'Active', ParentID: null, ExposeAsAction: true },
        ] as never);

        const guestDetailRes = await invoke(new ExecuteAgentAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: widgetGuest,
            Context: { IsElevatedGuestRun: true, AllowedConversationDetailID: 'detail-guest-own' },
            Filters: [],
            Params: [
                { Name: 'AgentID', Type: 'Input', Value: ROOT_COS_ID },
                { Name: 'ConversationDetailID', Type: 'Input', Value: 'detail-victim-999' },
            ],
        });
        expect(guestDetailRes.Success).toBe(false);
        expect(guestDetailRes.ResultCode).toBe('PERMISSION_DENIED');

        const guestLastRunRes = await invoke(new ExecuteAgentAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: systemUser,
            Context: { IsElevatedGuestRun: true, ElevatedFromUserID: ANONYMOUS_USER_ID },
            Filters: [],
            Params: [
                { Name: 'AgentID', Type: 'Input', Value: ROOT_COS_ID },
                { Name: 'LastRunID', Type: 'Input', Value: 'run-victim-999' },
            ],
        });
        expect(guestLastRunRes.Success).toBe(false);
        expect(guestLastRunRes.ResultCode).toBe('PERMISSION_DENIED');

        const guestChannelRes = await invoke(new GetAgentChannelAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: widgetGuest,
            Filters: [],
            Params: [{ Name: 'ChannelID', Type: 'Input', Value: 'chan-victim-1' }],
        });
        expect(guestChannelRes.Success).toBe(false);
        expect(guestChannelRes.ResultCode).toBe('PERMISSION_DENIED');
    });
});

describe('Wave C — P1-1: Awaits async CanUserViewAgent / CanUserRunAgent across all Chief of Staff actions', () => {
    const cosAgent = {
        ID: ROOT_COS_ID,
        Name: 'Chief of Staff',
        Status: 'Active',
        BaseAgentID: null,
        ParentID: null,
        OwnerUserID: null,
    };

    beforeEach(() => {
        vi.spyOn(AIEngine.Instance, 'Agents', 'get').mockReturnValue([cosAgent] as unknown as typeof AIEngine.Instance.Agents);
    });

    it('denies GetMyAgentContextAction by both AgentID and AgentName when async CanUserViewAgent resolves to false', async () => {
        vi.spyOn(AIEngine.Instance, 'CanUserViewAgent').mockResolvedValue(false);

        const byIdRes = await invoke(new GetMyAgentContextAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: ROOT_COS_ID }],
        });
        expect(byIdRes.Success).toBe(false);
        expect(byIdRes.ResultCode).toBe('AGENT_NOT_FOUND');

        const byNameRes = await invoke(new GetMyAgentContextAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Filters: [],
            Params: [{ Name: 'AgentName', Type: 'Input', Value: 'Chief of Staff' }],
        });
        expect(byNameRes.Success).toBe(false);
        expect(byNameRes.ResultCode).toBe('AGENT_NOT_FOUND');
    });

    it('denies SendInterAgentRequestAction when async CanUserRunAgent resolves to false', async () => {
        vi.spyOn(AIEngine.Instance, 'CanUserRunAgent').mockResolvedValue(false);

        const res = await invoke(new SendInterAgentRequestAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Filters: [],
            Params: [
                { Name: 'TargetUserID', Type: 'Input', Value: BOB_ID },
                { Name: 'Subject', Type: 'Input', Value: 'Async denial check' },
                { Name: 'Message', Type: 'Input', Value: 'Should fail closed' },
            ],
        });
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('PERMISSION_DENIED');
    });

    it('denies ConfigureAgentUserPolicyAction when async CanUserRunAgent resolves to false', async () => {
        vi.spyOn(AIEngine.Instance, 'CanUserRunAgent').mockResolvedValue(false);

        const res = await invoke(new ConfigureAgentUserPolicyAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: ROOT_COS_ID }],
        });
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('PERMISSION_DENIED');
    });

    it('denies ScheduleNextAgentWakeAction when async CanUserRunAgent resolves to false', async () => {
        vi.spyOn(AIEngine.Instance, 'CanUserRunAgent').mockResolvedValue(false);

        const res = await invoke(new ScheduleNextAgentWakeAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Filters: [],
            Params: [
                { Name: 'AgentName', Type: 'Input', Value: 'Chief of Staff' },
                { Name: 'ScheduleMode', Type: 'Input', Value: 'OneShot' },
                { Name: 'WakeInMinutes', Type: 'Input', Value: 15 },
            ],
        });
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('PERMISSION_DENIED');
    });
});
