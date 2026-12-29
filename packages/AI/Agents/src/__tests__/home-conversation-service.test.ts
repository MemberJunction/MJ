import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS,
    BUILT_IN_CONVERSATION_TYPE_IDS,
    type MJAIAgentUserPolicyEntity,
    type MJConversationEntity,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import { CheckActivePolicyForAgentAndUser, EvaluateActivePolicyFromSummary } from '../wake-policy-guard';
import {
    GetHomeConversation,
    HomeConversationAccessError,
    ResolveOrCreateHomeConversation,
    SetHomeConversation,
} from '../HomeConversationService';

const ALICE_ID = '11111111-1111-4111-8111-111111111111';
const BOB_ID = '22222222-2222-4222-8222-222222222222';
const AGENT_ID = '33333333-3333-4333-8333-333333333333';
const POLICY_ID = '88888888-8888-4888-8888-888888888801';
const CONV_1_ID = '44444444-4444-4444-8444-444444444441';
const CONV_2_ID = '44444444-4444-4444-8444-444444444442';
const BOB_CONV_ID = '55555555-5555-4555-8555-555555555555';

const ALICE = { ID: ALICE_ID, Name: 'Alice', Email: 'alice@example.com', Type: 'User' } as UserInfo;
const BOB = { ID: BOB_ID, Name: 'Bob', Email: 'bob@example.com', Type: 'User' } as UserInfo;
const SYSTEM = { ID: '99999999-9999-4999-8999-999999999999', Name: 'System', Email: 'sys@example.com', Type: 'Owner' } as UserInfo;

interface StoredConv {
    ID: string;
    UserID: string;
    DefaultAgentID: string | null;
    ApplicationScope: string | null;
    TypeID: string | null;
    Name: string | null;
    Status: string | null;
    EnvironmentID: string | null;
    IsArchived: boolean;
}

interface StoredPolicy {
    ID: string;
    AgentID: string;
    UserID: string;
    HomeConversationID: string | null;
    Status: MJAIAgentUserPolicyEntity['Status'];
    CoordinationMode?: MJAIAgentUserPolicyEntity['CoordinationMode'];
    DefaultDataAccessMode?: MJAIAgentUserPolicyEntity['DefaultDataAccessMode'];
    EmailChannelMode?: MJAIAgentUserPolicyEntity['EmailChannelMode'];
    PhoneChannelMode?: MJAIAgentUserPolicyEntity['PhoneChannelMode'];
    MessagingChannelMode?: MJAIAgentUserPolicyEntity['MessagingChannelMode'];
    CalendarChannelMode?: MJAIAgentUserPolicyEntity['CalendarChannelMode'];
    AllowInterAgentCoordination?: boolean;
    RequireApprovalForExternalComms?: boolean;
}

function createFakeStoreProvider(initial?: {
    conversations?: StoredConv[];
    policies?: StoredPolicy[];
    createDelayMs?: number;
    failPolicySave?: boolean;
}) {
    const conversations = new Map<string, StoredConv>();
    for (const c of initial?.conversations ?? []) {
        conversations.set(c.ID.toLowerCase(), { ...c });
    }
    const policies = new Map<string, StoredPolicy>();
    for (const p of initial?.policies ?? []) {
        policies.set(p.ID.toLowerCase(), { ...p });
    }
    let createdConvCount = 0;
    let deletedConvCount = 0;
    let createdPolicyCount = 0;

    const provider = {
        GetEntityObject: vi.fn(async (entityName: string) => {
            if (entityName === 'MJ: Conversations') {
                const state: StoredConv = {
                    ID: '',
                    UserID: '',
                    DefaultAgentID: null,
                    ApplicationScope: null,
                    TypeID: null,
                    Name: null,
                    Status: null,
                    EnvironmentID: null,
                    IsArchived: false,
                };
                return {
                    get ID() { return state.ID; },
                    set ID(v: string) { state.ID = v; },
                    get UserID() { return state.UserID; },
                    set UserID(v: string) { state.UserID = v; },
                    get DefaultAgentID() { return state.DefaultAgentID; },
                    set DefaultAgentID(v: string | null) { state.DefaultAgentID = v; },
                    get ApplicationScope() { return state.ApplicationScope; },
                    set ApplicationScope(v: string | null) { state.ApplicationScope = v; },
                    get TypeID() { return state.TypeID; },
                    set TypeID(v: string | null) { state.TypeID = v; },
                    get Name() { return state.Name; },
                    set Name(v: string | null) { state.Name = v; },
                    get Status() { return state.Status; },
                    set Status(v: string | null) { state.Status = v; },
                    get EnvironmentID() { return state.EnvironmentID; },
                    set EnvironmentID(v: string | null) { state.EnvironmentID = v; },
                    get IsArchived() { return state.IsArchived; },
                    set IsArchived(v: boolean) { state.IsArchived = v; },
                    NewRecord: vi.fn(),
                    Load: vi.fn(async (id: string) => {
                        const found = conversations.get(id.toLowerCase());
                        if (!found) return false;
                        Object.assign(state, found);
                        return true;
                    }),
                    Save: vi.fn(async () => {
                        if (initial?.createDelayMs) {
                            await new Promise((r) => setTimeout(r, initial.createDelayMs));
                        }
                        if (!state.ID) {
                            createdConvCount++;
                            state.ID = `77777777-7777-4777-8777-77777777770${createdConvCount}`;
                        }
                        conversations.set(state.ID.toLowerCase(), { ...state });
                        return true;
                    }),
                    Delete: vi.fn(async () => {
                        deletedConvCount++;
                        conversations.delete(state.ID.toLowerCase());
                        return true;
                    }),
                    LatestResult: null,
                } as unknown as MJConversationEntity;
            }
            if (entityName === 'MJ: AI Agent User Policies') {
                const state: StoredPolicy = {
                    ID: '',
                    AgentID: '',
                    UserID: '',
                    HomeConversationID: null,
                    Status: 'Paused',
                };
                return {
                    get ID() { return state.ID; },
                    set ID(v: string) { state.ID = v; },
                    get AgentID() { return state.AgentID; },
                    set AgentID(v: string) { state.AgentID = v; },
                    get UserID() { return state.UserID; },
                    set UserID(v: string) { state.UserID = v; },
                    get HomeConversationID() { return state.HomeConversationID; },
                    set HomeConversationID(v: string | null) { state.HomeConversationID = v; },
                    get Status() { return state.Status; },
                    set Status(v: MJAIAgentUserPolicyEntity['Status']) { state.Status = v; },
                    get CoordinationMode() { return state.CoordinationMode; },
                    set CoordinationMode(v: MJAIAgentUserPolicyEntity['CoordinationMode']) { state.CoordinationMode = v; },
                    get DefaultDataAccessMode() { return state.DefaultDataAccessMode; },
                    set DefaultDataAccessMode(v: MJAIAgentUserPolicyEntity['DefaultDataAccessMode']) { state.DefaultDataAccessMode = v; },
                    get EmailChannelMode() { return state.EmailChannelMode; },
                    set EmailChannelMode(v: MJAIAgentUserPolicyEntity['EmailChannelMode']) { state.EmailChannelMode = v; },
                    get PhoneChannelMode() { return state.PhoneChannelMode; },
                    set PhoneChannelMode(v: MJAIAgentUserPolicyEntity['PhoneChannelMode']) { state.PhoneChannelMode = v; },
                    get MessagingChannelMode() { return state.MessagingChannelMode; },
                    set MessagingChannelMode(v: MJAIAgentUserPolicyEntity['MessagingChannelMode']) { state.MessagingChannelMode = v; },
                    get CalendarChannelMode() { return state.CalendarChannelMode; },
                    set CalendarChannelMode(v: MJAIAgentUserPolicyEntity['CalendarChannelMode']) { state.CalendarChannelMode = v; },
                    get AllowInterAgentCoordination() { return state.AllowInterAgentCoordination; },
                    set AllowInterAgentCoordination(v: boolean | undefined) { state.AllowInterAgentCoordination = v; },
                    get AllowInternalMessaging() { return state.AllowInternalMessaging; },
                    set AllowInternalMessaging(v: boolean | undefined) { state.AllowInternalMessaging = v; },
                    get RequireApprovalForExternalComms() { return state.RequireApprovalForExternalComms; },
                    set RequireApprovalForExternalComms(v: boolean | undefined) { state.RequireApprovalForExternalComms = v; },
                    get IsSaved() { return Boolean(state.ID); },
                    NewRecord: vi.fn(),
                    Load: vi.fn(async (id: string) => {
                        const found = policies.get(id.toLowerCase());
                        if (!found) return false;
                        Object.assign(state, found);
                        return true;
                    }),
                    Save: vi.fn(async () => {
                        if (initial?.failPolicySave) {
                            return false;
                        }
                        if (!state.ID) {
                            createdPolicyCount++;
                            state.ID = `88888888-8888-4888-8888-88888888880${createdPolicyCount}`;
                        }
                        policies.set(state.ID.toLowerCase(), { ...state });
                        return true;
                    }),
                    LatestResult: initial?.failPolicySave ? { CompleteMessage: 'DB constraint error' } : null,
                } as unknown as MJAIAgentUserPolicyEntity;
            }
            if (entityName === 'MJ: AI Agents') {
                return {
                    ID: AGENT_ID,
                    Name: 'Pepper',
                    Status: 'Active',
                    Load: vi.fn(async () => true),
                };
            }
            throw new Error(`Unexpected entity ${entityName}`);
        }),
    } as unknown as IMetadataProvider;

    return {
        provider,
        conversations,
        policies,
        getCreatedConvCount: () => createdConvCount,
        getDeletedConvCount: () => deletedConvCount,
        getCreatedPolicyCount: () => createdPolicyCount,
    };
}

describe('HomeConversationService', () => {
    beforeEach(() => {
        AgentUserPolicyEngine.Instance.ClearCache();
        vi.restoreAllMocks();
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async () => ({ Success: true, Results: [] })),
        } as unknown as RunView);
    });

    it('creates a Global CHAT conversation with DefaultAgentID and records HomeConversationID on an existing policy', async () => {
        const store = createFakeStoreProvider({
            policies: [{ ID: POLICY_ID, AgentID: AGENT_ID, UserID: ALICE_ID, HomeConversationID: null, Status: 'Active' }],
        });
        vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser').mockImplementation(
            async (agentId, userId) => {
                const match = [...store.policies.values()].find(
                    (p) => p.AgentID.toLowerCase() === agentId.toLowerCase() && p.UserID.toLowerCase() === userId.toLowerCase()
                );
                return match
                    ? { status: 'found', policy: match as unknown as MJAIAgentUserPolicyEntity, error: null }
                    : { status: 'not_found', policy: null, error: null };
            }
        );

        const res = await ResolveOrCreateHomeConversation({
            userId: ALICE_ID,
            agentId: AGENT_ID,
            contextUser: ALICE,
            provider: store.provider,
        });

        expect(res.created).toBe(true);
        expect(res.policyUpdated).toBe(true);
        expect(res.conversation.ApplicationScope).toBe('Global');
        expect(res.conversation.TypeID).toBe(BUILT_IN_CONVERSATION_TYPE_IDS.CHAT);
        expect(res.conversation.DefaultAgentID).toBe(AGENT_ID);
        expect(res.conversation.UserID).toBe(ALICE_ID);
        expect(res.conversation.Name).toBe('Pepper');
        expect(store.getCreatedConvCount()).toBe(1);
        expect(store.policies.get(POLICY_ID.toLowerCase())?.HomeConversationID).toBe(res.conversationId);

        // Second call reuses the exact same conversation without creating another
        const second = await ResolveOrCreateHomeConversation({
            userId: ALICE_ID,
            agentId: AGENT_ID,
            contextUser: ALICE,
            provider: store.provider,
        });
        expect(second.created).toBe(false);
        expect(second.conversationId).toBe(res.conversationId);
        expect(store.getCreatedConvCount()).toBe(1);
    });

    it('ADV-2: does NOT create a policy row when none exists, keeping CheckActivePolicyForAgentAndUser fail-closed (Allowed=false)', async () => {
        const store = createFakeStoreProvider();
        vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser').mockImplementation(
            async (agentId, userId) => {
                const match = [...store.policies.values()].find(
                    (p) => p.AgentID.toLowerCase() === agentId.toLowerCase() && p.UserID.toLowerCase() === userId.toLowerCase()
                );
                return match
                    ? { status: 'found', policy: match as unknown as MJAIAgentUserPolicyEntity, error: null }
                    : { status: 'not_found', policy: null, error: null };
            }
        );

        const res = await ResolveOrCreateHomeConversation({
            userId: ALICE_ID,
            agentId: AGENT_ID,
            contextUser: ALICE,
            provider: store.provider,
        });

        expect(res.created).toBe(true);
        expect(res.policyUpdated).toBe(false);
        expect(store.getCreatedPolicyCount()).toBe(0);
        expect(store.policies.size).toBe(0);

        const wakeGate = await CheckActivePolicyForAgentAndUser(AGENT_ID, ALICE_ID, ALICE, {
            provider: store.provider,
        });
        expect(wakeGate.Allowed).toBe(false);
    });

    it('ADV-2: SetHomeConversation for an agent with no policy creates a non-granting Paused/Observer row that still denies wakes', async () => {
        const store = createFakeStoreProvider({
            conversations: [
                {
                    ID: CONV_1_ID,
                    UserID: ALICE_ID,
                    DefaultAgentID: AGENT_ID,
                    ApplicationScope: 'Global',
                    TypeID: BUILT_IN_CONVERSATION_TYPE_IDS.CHAT,
                    Name: 'Sage Home',
                    Status: 'Available',
                    EnvironmentID: null,
                    IsArchived: false,
                },
            ],
        });
        vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser').mockImplementation(async () => ({
            status: 'not_found',
            policy: null,
            error: null,
        }));

        const res = await SetHomeConversation({
            userId: ALICE_ID,
            agentId: AGENT_ID,
            conversationId: CONV_1_ID,
            contextUser: ALICE,
            provider: store.provider,
        });

        expect(res.conversationId).toBe(CONV_1_ID);
        expect(store.getCreatedPolicyCount()).toBe(1);
        const createdPolicy = [...store.policies.values()][0];
        expect(createdPolicy.Status).toBe('Paused');
        expect(createdPolicy.CoordinationMode).toBe('Observer');
        expect(createdPolicy.EmailChannelMode).toBe('Disabled');
        expect(createdPolicy.PhoneChannelMode).toBe('Disabled');
        expect(createdPolicy.MessagingChannelMode).toBe('Disabled');
        expect(createdPolicy.CalendarChannelMode).toBe('Disabled');
        expect(createdPolicy.AllowInterAgentCoordination).toBe(false);

        // EvaluateActivePolicyFromSummary must still deny autonomous wakes
        const wakeVerdict = EvaluateActivePolicyFromSummary(
            {
                ID: createdPolicy.ID,
                AgentID: createdPolicy.AgentID,
                UserID: createdPolicy.UserID,
                Status: createdPolicy.Status,
            },
            AGENT_ID,
            ALICE_ID
        );
        expect(wakeVerdict.Allowed).toBe(false);
    });

    it('ADV-3: cleans up the newly created orphan conversation if persisting HomeConversationID on the policy fails', async () => {
        const store = createFakeStoreProvider({
            policies: [{ ID: POLICY_ID, AgentID: AGENT_ID, UserID: ALICE_ID, HomeConversationID: null, Status: 'Active' }],
            failPolicySave: true,
        });
        vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser').mockImplementation(async () => ({
            status: 'found',
            policy: store.policies.get(POLICY_ID.toLowerCase()) as unknown as MJAIAgentUserPolicyEntity,
            error: null,
        }));

        await expect(
            ResolveOrCreateHomeConversation({
                userId: ALICE_ID,
                agentId: AGENT_ID,
                contextUser: ALICE,
                provider: store.provider,
            })
        ).rejects.toThrow(/Failed to persist HomeConversationID/);

        expect(store.getCreatedConvCount()).toBe(1);
        expect(store.getDeletedConvCount()).toBe(1);
        expect(store.conversations.size).toBe(0);
    });

    it('serializes concurrent ResolveOrCreateHomeConversation calls per (user, agent) so only one thread is created', async () => {
        const store = createFakeStoreProvider({
            policies: [{ ID: POLICY_ID, AgentID: AGENT_ID, UserID: ALICE_ID, HomeConversationID: null, Status: 'Active' }],
            createDelayMs: 25,
        });
        vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser').mockImplementation(
            async (agentId, userId) => {
                const match = [...store.policies.values()].find(
                    (p) => p.AgentID.toLowerCase() === agentId.toLowerCase() && p.UserID.toLowerCase() === userId.toLowerCase()
                );
                return match
                    ? { status: 'found', policy: match as unknown as MJAIAgentUserPolicyEntity, error: null }
                    : { status: 'not_found', policy: null, error: null };
            }
        );

        const [r1, r2, r3] = await Promise.all([
            ResolveOrCreateHomeConversation({ userId: ALICE_ID, agentId: AGENT_ID, contextUser: ALICE, provider: store.provider }),
            ResolveOrCreateHomeConversation({ userId: ALICE_ID, agentId: AGENT_ID, contextUser: ALICE, provider: store.provider }),
            ResolveOrCreateHomeConversation({ userId: ALICE_ID, agentId: AGENT_ID, contextUser: ALICE, provider: store.provider }),
        ]);

        expect(store.getCreatedConvCount()).toBe(1);
        expect(r1.conversationId).toBe(r2.conversationId);
        expect(r2.conversationId).toBe(r3.conversationId);
        expect([r1.created, r2.created, r3.created].filter(Boolean)).toHaveLength(1);
    });

    it('replaces an archived primary conversation with a fresh active primary thread', async () => {
        const store = createFakeStoreProvider({
            conversations: [
                {
                    ID: CONV_1_ID,
                    UserID: ALICE_ID,
                    DefaultAgentID: AGENT_ID,
                    ApplicationScope: 'Global',
                    TypeID: BUILT_IN_CONVERSATION_TYPE_IDS.CHAT,
                    Name: 'Archived Home',
                    Status: 'Available',
                    EnvironmentID: null,
                    IsArchived: true,
                },
            ],
            policies: [
                {
                    ID: POLICY_ID,
                    AgentID: AGENT_ID,
                    UserID: ALICE_ID,
                    HomeConversationID: CONV_1_ID,
                    Status: 'Active',
                },
            ],
        });
        vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser').mockImplementation(async () => ({
            status: 'found',
            policy: store.policies.get(POLICY_ID.toLowerCase()) as unknown as MJAIAgentUserPolicyEntity,
            error: null,
        }));

        const res = await ResolveOrCreateHomeConversation({
            userId: ALICE_ID,
            agentId: AGENT_ID,
            contextUser: ALICE,
            provider: store.provider,
        });

        expect(res.created).toBe(true);
        expect(res.conversationId).not.toBe(CONV_1_ID);
        expect(store.policies.get(POLICY_ID.toLowerCase())?.HomeConversationID).toBe(res.conversationId);
    });

    it('blocks a user from reading, resolving, or setting another user primary conversation pointer', async () => {
        const store = createFakeStoreProvider();

        await expect(
            GetHomeConversation({ userId: ALICE_ID, agentId: AGENT_ID, contextUser: BOB, provider: store.provider })
        ).rejects.toThrow(/primary conversation pointer/i);

        await expect(
            ResolveOrCreateHomeConversation({ userId: ALICE_ID, agentId: AGENT_ID, contextUser: BOB, provider: store.provider })
        ).rejects.toThrow(HomeConversationAccessError);

        await expect(
            SetHomeConversation({ userId: ALICE_ID, agentId: AGENT_ID, conversationId: CONV_1_ID, contextUser: BOB, provider: store.provider })
        ).rejects.toThrow(HomeConversationAccessError);
    });

    it('refuses SetHomeConversation pointing to another user conversation or an archived conversation', async () => {
        const store = createFakeStoreProvider({
            conversations: [
                {
                    ID: BOB_CONV_ID,
                    UserID: BOB_ID,
                    DefaultAgentID: AGENT_ID,
                    ApplicationScope: 'Global',
                    TypeID: BUILT_IN_CONVERSATION_TYPE_IDS.CHAT,
                    Name: 'Bob Private Thread',
                    Status: 'Available',
                    EnvironmentID: null,
                    IsArchived: false,
                },
                {
                    ID: CONV_1_ID,
                    UserID: ALICE_ID,
                    DefaultAgentID: AGENT_ID,
                    ApplicationScope: 'Global',
                    TypeID: BUILT_IN_CONVERSATION_TYPE_IDS.CHAT,
                    Name: 'Alice Archived',
                    Status: 'Available',
                    EnvironmentID: null,
                    IsArchived: true,
                },
            ],
        });

        await expect(
            SetHomeConversation({ userId: ALICE_ID, agentId: AGENT_ID, conversationId: BOB_CONV_ID, contextUser: ALICE, provider: store.provider })
        ).rejects.toThrow(HomeConversationAccessError);

        await expect(
            SetHomeConversation({ userId: ALICE_ID, agentId: AGENT_ID, conversationId: CONV_1_ID, contextUser: ALICE, provider: store.provider })
        ).rejects.toThrow(HomeConversationAccessError);
    });

    it('redirects subsequent ResolveOrCreateHomeConversation calls after SetHomeConversation changes the pointer', async () => {
        const store = createFakeStoreProvider({
            conversations: [
                {
                    ID: CONV_1_ID,
                    UserID: ALICE_ID,
                    DefaultAgentID: AGENT_ID,
                    ApplicationScope: 'Global',
                    TypeID: BUILT_IN_CONVERSATION_TYPE_IDS.CHAT,
                    Name: 'Home 1',
                    Status: 'Available',
                    EnvironmentID: null,
                    IsArchived: false,
                },
                {
                    ID: CONV_2_ID,
                    UserID: ALICE_ID,
                    DefaultAgentID: AGENT_ID,
                    ApplicationScope: 'Global',
                    TypeID: BUILT_IN_CONVERSATION_TYPE_IDS.CHAT,
                    Name: 'Home 2',
                    Status: 'Available',
                    EnvironmentID: null,
                    IsArchived: false,
                },
            ],
            policies: [
                {
                    ID: POLICY_ID,
                    AgentID: AGENT_ID,
                    UserID: ALICE_ID,
                    HomeConversationID: CONV_1_ID,
                    Status: 'Active',
                },
            ],
        });
        vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser').mockImplementation(async () => ({
            status: 'found',
            policy: store.policies.get(POLICY_ID.toLowerCase()) as unknown as MJAIAgentUserPolicyEntity,
            error: null,
        }));

        const before = await ResolveOrCreateHomeConversation({
            userId: ALICE_ID,
            agentId: AGENT_ID,
            contextUser: ALICE,
            provider: store.provider,
        });
        expect(before.conversationId).toBe(CONV_1_ID);

        await SetHomeConversation({
            userId: ALICE_ID,
            agentId: AGENT_ID,
            conversationId: CONV_2_ID,
            contextUser: ALICE,
            provider: store.provider,
        });

        const after = await ResolveOrCreateHomeConversation({
            userId: ALICE_ID,
            agentId: AGENT_ID,
            contextUser: SYSTEM,
            provider: store.provider,
        });
        expect(after.conversationId).toBe(CONV_2_ID);
        expect(after.created).toBe(false);
        expect(BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.WAKE).toBe('605913EF-0391-4D41-B313-FA2A7FEC74A3');
    });
});
