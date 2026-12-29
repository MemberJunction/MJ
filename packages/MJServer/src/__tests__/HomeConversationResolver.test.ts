import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { AppContext } from '../types.js';

const {
    mockGetHomeConversation,
    mockResolveOrCreateHomeConversation,
    mockSetHomeConversation,
    mockHasPermission,
    MockHomeConversationAccessError,
} = vi.hoisted(() => {
    class LocalAccessError extends Error {
        constructor(message: string) {
            super(message);
            this.name = 'HomeConversationAccessError';
        }
    }
    return {
        mockGetHomeConversation: vi.fn(),
        mockResolveOrCreateHomeConversation: vi.fn(),
        mockSetHomeConversation: vi.fn(),
        mockHasPermission: vi.fn(),
        MockHomeConversationAccessError: LocalAccessError,
    };
});

vi.mock('@memberjunction/ai-agents', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/ai-agents')>();
    return {
        ...actual,
        GetHomeConversation: mockGetHomeConversation,
        ResolveOrCreateHomeConversation: mockResolveOrCreateHomeConversation,
        SetHomeConversation: mockSetHomeConversation,
        HomeConversationAccessError: MockHomeConversationAccessError,
    };
});

vi.mock('@memberjunction/ai-engine-base', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/ai-engine-base')>();
    return {
        ...actual,
        AIAgentPermissionHelper: {
            ...actual.AIAgentPermissionHelper,
            HasPermission: mockHasPermission,
        },
    };
});

import { HomeConversationResolver } from '../resolvers/HomeConversationResolver.js';

const ALICE_ID = '11111111-1111-4111-8111-111111111111';
const AGENT_ID = '33333333-3333-4333-8333-333333333333';
const INACTIVE_AGENT_ID = '33333333-3333-4333-8333-333333333399';
const CONV_ID = '44444444-4444-4444-8444-444444444441';

function buildContext(
    user: UserInfo | null,
    agents: Record<string, { ID: string; Name: string; Status: string }> = {
        [AGENT_ID]: { ID: AGENT_ID, Name: 'Pepper', Status: 'Active' },
        [INACTIVE_AGENT_ID]: { ID: INACTIVE_AGENT_ID, Name: 'Retired', Status: 'Disabled' },
    }
): AppContext {
    const provider = {
        ID: 'provider-1',
        GetEntityObject: vi.fn(async () => {
            const state = { ID: '', Name: '', Status: '' };
            return {
                get ID() { return state.ID; },
                get Name() { return state.Name; },
                get Status() { return state.Status; },
                Load: vi.fn(async (id: string) => {
                    const found = agents[id];
                    if (!found) return false;
                    Object.assign(state, found);
                    return true;
                }),
            };
        }),
    };
    return {
        userPayload: user ? { userRecord: user } : undefined,
        providers: [{ provider, type: 'Read-Write' }],
    } as unknown as AppContext;
}

describe('HomeConversationResolver', () => {
    const resolver = new HomeConversationResolver();
    const alice = { ID: ALICE_ID, Name: 'Alice', Email: 'alice@example.com', Type: 'User' } as UserInfo;

    beforeEach(() => {
        vi.clearAllMocks();
        mockHasPermission.mockResolvedValue(true);
    });

    it('rejects unauthenticated requests for all three operations', async () => {
        const ctx = buildContext(null);
        const g = await resolver.GetHomeConversation(AGENT_ID, ctx);
        const r = await resolver.ResolveOrCreateHomeConversation(AGENT_ID, null, null, ctx);
        const s = await resolver.SetHomeConversation(AGENT_ID, CONV_ID, ctx);

        expect(g.Success).toBe(false);
        expect(g.Message).toContain('primary conversation');
        expect(r.Success).toBe(false);
        expect(r.Message).toContain('primary conversation');
        expect(s.Success).toBe(false);
        expect(s.Message).toContain('primary conversation');
        expect(mockGetHomeConversation).not.toHaveBeenCalled();
        expect(mockResolveOrCreateHomeConversation).not.toHaveBeenCalled();
        expect(mockSetHomeConversation).not.toHaveBeenCalled();
    });

    it('ADV-2: refuses unknown, inactive, or unauthorized agentID before invoking HomeConversationService', async () => {
        const ctx = buildContext(alice);

        const missingRes = await resolver.ResolveOrCreateHomeConversation('unknown-agent', null, null, ctx);
        expect(missingRes.Success).toBe(false);
        expect(missingRes.Message).toMatch(/not found or is not active/i);

        const disabledRes = await resolver.SetHomeConversation(INACTIVE_AGENT_ID, CONV_ID, ctx);
        expect(disabledRes.Success).toBe(false);
        expect(disabledRes.Message).toMatch(/not found or is not active/i);

        mockHasPermission.mockResolvedValueOnce(false);
        const deniedRes = await resolver.ResolveOrCreateHomeConversation(AGENT_ID, null, null, ctx);
        expect(deniedRes.Success).toBe(false);
        expect(deniedRes.Message).toMatch(/permission/i);

        expect(mockResolveOrCreateHomeConversation).not.toHaveBeenCalled();
        expect(mockSetHomeConversation).not.toHaveBeenCalled();
    });

    it('always scopes operations to the authenticated caller userRecord.ID', async () => {
        mockGetHomeConversation.mockResolvedValueOnce(CONV_ID);
        mockResolveOrCreateHomeConversation.mockResolvedValueOnce({
            conversationId: CONV_ID,
            created: true,
            policyUpdated: true,
        });
        mockSetHomeConversation.mockResolvedValueOnce({
            conversationId: CONV_ID,
            policyId: 'pol-1',
            agentId: AGENT_ID,
            userId: ALICE_ID,
        });

        const ctx = buildContext(alice);
        const g = await resolver.GetHomeConversation(AGENT_ID, ctx);
        const r = await resolver.ResolveOrCreateHomeConversation(AGENT_ID, 'env-1', 'Pepper', ctx);
        const s = await resolver.SetHomeConversation(AGENT_ID, CONV_ID, ctx);

        expect(g).toMatchObject({ Success: true, ConversationID: CONV_ID, AgentID: AGENT_ID, Message: 'Primary conversation resolved.' });
        expect(r).toMatchObject({ Success: true, ConversationID: CONV_ID, AgentID: AGENT_ID, Created: true, Message: 'Created primary conversation.' });
        expect(s).toMatchObject({ Success: true, ConversationID: CONV_ID, AgentID: AGENT_ID, Message: 'Updated primary conversation pointer.' });

        expect(mockGetHomeConversation).toHaveBeenCalledWith(expect.objectContaining({ userId: ALICE_ID, agentId: AGENT_ID }));
        expect(mockResolveOrCreateHomeConversation).toHaveBeenCalledWith(
            expect.objectContaining({ userId: ALICE_ID, agentId: AGENT_ID, environmentId: 'env-1', conversationName: 'Pepper' })
        );
        expect(mockSetHomeConversation).toHaveBeenCalledWith(
            expect.objectContaining({ userId: ALICE_ID, agentId: AGENT_ID, conversationId: CONV_ID })
        );
    });

    it('surfaces HomeConversationAccessError cleanly as Success: false', async () => {
        mockSetHomeConversation.mockRejectedValueOnce(
            new MockHomeConversationAccessError('Target conversation must exist, belong to you, and not be archived.')
        );

        const res = await resolver.SetHomeConversation(AGENT_ID, 'other-users-conv', buildContext(alice));
        expect(res.Success).toBe(false);
        expect(res.Message).toContain('belong to you');
    });
});
