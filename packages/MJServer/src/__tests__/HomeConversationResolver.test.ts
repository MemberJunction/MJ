import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { AppContext } from '../types.js';

const {
    mockGetHomeConversation,
    mockResolveOrCreateHomeConversation,
    mockSetHomeConversation,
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

import { HomeConversationResolver } from '../resolvers/HomeConversationResolver.js';

const ALICE_ID = '11111111-1111-4111-8111-111111111111';
const AGENT_ID = '33333333-3333-4333-8333-333333333333';
const CONV_ID = '44444444-4444-4444-8444-444444444441';

function buildContext(user: UserInfo | null): AppContext {
    const provider = { ID: 'provider-1' };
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
    });

    it('rejects unauthenticated requests for all three operations', async () => {
        const ctx = buildContext(null);
        const g = await resolver.GetHomeConversation(AGENT_ID, ctx);
        const r = await resolver.ResolveOrCreateHomeConversation(AGENT_ID, null, null, ctx);
        const s = await resolver.SetHomeConversation(AGENT_ID, CONV_ID, ctx);

        expect(g.Success).toBe(false);
        expect(r.Success).toBe(false);
        expect(s.Success).toBe(false);
        expect(mockGetHomeConversation).not.toHaveBeenCalled();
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

        expect(g).toMatchObject({ Success: true, ConversationID: CONV_ID, AgentID: AGENT_ID });
        expect(r).toMatchObject({ Success: true, ConversationID: CONV_ID, AgentID: AGENT_ID, Created: true });
        expect(s).toMatchObject({ Success: true, ConversationID: CONV_ID, AgentID: AGENT_ID });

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
