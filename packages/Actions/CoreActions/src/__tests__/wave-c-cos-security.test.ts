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
import { GetAgentChannelAction, ReplyInAgentChannelAction } from '../custom/ai/agent-channel.action';
import { FindColleagueAction, GetMyAgentContextAction } from '../custom/ai/chief-of-staff-core-reads.action';
import { ExecuteAgentAction } from '../custom/ai/execute-agent.action';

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
        vi.spyOn(AIEngine.Instance, 'CanUserRunAgent').mockReturnValue(true);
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
        vi.spyOn(AIEngine.Instance, 'CanUserViewAgent').mockImplementation((agentId) => agentId !== ROOT_COS_ID);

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

    it('never probes colleagues’ MJ: AI Agent User Policies as systemUser in FindColleagueAction', async () => {
        vi.spyOn(AIEngine.Instance, 'Agents', 'get').mockReturnValue([
            { ID: ROOT_COS_ID, Name: 'Chief of Staff', BaseAgentID: null, ParentID: null, OwnerUserID: null },
        ] as never);
        vi.spyOn(AIEngine.Instance, 'CanUserViewAgent').mockReturnValue(true);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [
                    { ID: BOB_ID, Name: 'Bob Exec', FirstName: 'Bob', LastName: 'Exec', Email: 'bob@example.com', Title: 'CEO' },
                ],
            }),
        } as Partial<RunView> as RunView);

        const policySpy = vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser').mockResolvedValue({
            status: 'found',
            policy: { Status: 'Active', AllowInterAgentCoordination: true } as Partial<MJAIAgentUserPolicyEntity> as MJAIAgentUserPolicyEntity,
        });

        const res = await invoke(new FindColleagueAction(), {
            Action: {} as RunActionParams['Action'],
            ContextUser: alice,
            Filters: [],
            Params: [{ Name: 'Query', Type: 'Input', Value: 'Bob' }],
        });

        expect(res.Success).toBe(true);
        // Must NEVER call ResolvePolicyForAgentAndUser with systemUser for non-owner Alice probing Bob
        expect(policySpy).not.toHaveBeenCalled();
        const parsed = JSON.parse(res.Message ?? '{}') as { Colleagues: Array<{ AcceptsInterAgentCoordination: boolean }> };
        expect(parsed.Colleagues[0].AcceptsInterAgentCoordination).toBe(false);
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
