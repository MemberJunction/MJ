/**
 * @fileoverview `RunAIAgent` and `RunAIAgentSystemUser` take no `conversationDetailId`: a call that passes one is
 * refused before the agent runs or any conversation row is read. A run in a conversation goes through
 * `RunAIAgentFromConversationDetail` (its own tests). A call without one runs as before.
 */
import 'reflect-metadata'; // must precede any type-graphql decorator evaluation
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { PubSubEngine } from 'type-graphql';

// type-graphql's real decorators need emitDecoratorMetadata, which vitest's esbuild transform
// does not emit; the schema is irrelevant here, so every decorator is a no-op.
vi.mock('type-graphql', () => {
    const decoratorFactory = (..._args: unknown[]) => (..._decorated: unknown[]) => undefined;
    const exportNames = [
        'Resolver', 'Query', 'Mutation', 'Subscription', 'Arg', 'Args', 'ArgsType', 'Ctx', 'Root',
        'Info', 'Field', 'FieldResolver', 'ObjectType', 'InputType', 'InterfaceType', 'Authorized',
        'UseMiddleware', 'Extensions', 'Directive', 'ID', 'Int', 'Float', 'GraphQLISODateTime',
        'GraphQLTimestamp', 'registerEnumType', 'createMethodDecorator', 'createParamDecorator',
        'buildSchema', 'buildSchemaSync', 'PubSub',
    ];
    return Object.fromEntries(exportNames.map((name) => [name, decoratorFactory]));
});

const hoisted = vi.hoisted(() => ({
    runAgentInConversation: vi.fn(),
}));

vi.mock('@memberjunction/ai-agents', () => ({
    AgentRunner: class {
        RunAgentInConversation(...args: unknown[]) {
            return hoisted.runAgentInConversation(...args);
        }
    },
    ArtifactToolManager: class {},
}));

import { UserCache } from '@memberjunction/generic-database-provider';
import type { UserInfo } from '@memberjunction/core';
import { RunAIAgentResolver } from '../resolvers/RunAIAgentResolver.js';
import type { AppContext, UserPayload } from '../types.js';

const USER = { ID: 'user-1', Email: 'user@example.com' };
const SYSTEM_USER = { ID: 'system-user', Email: 'system@example.com' };
const MESSAGE_ID = 'detail-1';

type Fn = ReturnType<typeof vi.fn>;

interface ResolverSeams {
    CheckAPIKeyScopeAuthorization: Fn;
    GetUserFromPayload: Fn;
    validateAgent: Fn;
    persistInFlightAgentFailure: Fn;
}

const pubSub = { publish: vi.fn().mockResolvedValue(undefined) } as unknown as PubSubEngine;

function makeResolver(): RunAIAgentResolver {
    const resolver = new RunAIAgentResolver();
    const seams = resolver as unknown as ResolverSeams;
    seams.CheckAPIKeyScopeAuthorization = vi.fn().mockResolvedValue(undefined);
    seams.GetUserFromPayload = vi.fn((payload: UserPayload) => payload.userRecord);
    seams.validateAgent = vi.fn().mockResolvedValue({ ID: 'agent-1', Name: 'Test Agent' });
    seams.persistInFlightAgentFailure = vi.fn().mockResolvedValue(undefined);
    return resolver;
}

/** A context whose provider records every entity object asked for, so a test can see that no row was read. */
function makeContext(user: { ID: string; Email: string }): { ctx: AppContext; getEntityObject: Fn } {
    const getEntityObject = vi.fn().mockResolvedValue({ ConversationID: 'conv-1', Load: vi.fn().mockResolvedValue(true) });
    const ctx = {
        userPayload: { sessionId: 'session-1', email: user.Email, userRecord: user } as unknown as UserPayload,
        providers: [{ type: 'Read-Write', provider: { GetEntityObject: getEntityObject } }],
        dataSource: {},
    } as unknown as AppContext;
    return { ctx, getEntityObject };
}

function runAIAgent(resolver: RunAIAgentResolver, ctx: AppContext, conversationDetailId?: string, fireAndForget?: boolean) {
    return resolver.RunAIAgent(
        'agent-1', ctx, '[{"role":"user","content":"hi"}]', 'session-1', pubSub,
        undefined, undefined, undefined, undefined, undefined, undefined,
        conversationDetailId,
        undefined, undefined, undefined, undefined,
        fireAndForget
    );
}

function runAIAgentSystemUser(resolver: RunAIAgentResolver, ctx: AppContext, conversationDetailId?: string) {
    return resolver.RunAIAgentSystemUser(
        'agent-1', ctx, '[{"role":"user","content":"hi"}]', 'session-1', pubSub,
        undefined, undefined, undefined, undefined, undefined, undefined,
        conversationDetailId
    );
}

beforeEach(() => {
    hoisted.runAgentInConversation.mockReset().mockResolvedValue({
        agentResult: { success: true, agentRun: { ID: 'run-1', Steps: [] } },
        conversationId: 'conv-1',
    });
    vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(SYSTEM_USER as UserInfo);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('RunAIAgent with a conversationDetailId', () => {
    it('is refused, and the agent never runs', async () => {
        const { ctx, getEntityObject } = makeContext(USER);

        const result = await runAIAgent(makeResolver(), ctx, MESSAGE_ID);

        expect(result.success).toBe(false);
        expect(result.errorMessage).toContain('RunAIAgentFromConversationDetail');
        expect(hoisted.runAgentInConversation).not.toHaveBeenCalled();
        expect(getEntityObject).not.toHaveBeenCalled();
    });

    it('is refused in fire-and-forget mode too: no accepted ack, and the agent never runs', async () => {
        const { ctx, getEntityObject } = makeContext(USER);

        const result = await runAIAgent(makeResolver(), ctx, MESSAGE_ID, true);
        await new Promise((resolve) => setTimeout(resolve, 20)); // a background run would have started by now

        expect(result.success).toBe(false);
        expect(JSON.parse(result.result)).not.toHaveProperty('accepted');
        expect(hoisted.runAgentInConversation).not.toHaveBeenCalled();
        expect(getEntityObject).not.toHaveBeenCalled();
    });

    it('runs as before without one', async () => {
        const { ctx } = makeContext(USER);

        const result = await runAIAgent(makeResolver(), ctx);

        expect(result.success).toBe(true);
        expect(hoisted.runAgentInConversation).toHaveBeenCalledTimes(1);
        expect(hoisted.runAgentInConversation.mock.calls[0][1]).toMatchObject({ conversationDetailId: undefined });
    });
});

describe('RunAIAgentSystemUser with a conversationDetailId', () => {
    it('is refused, and the agent never runs', async () => {
        const { ctx, getEntityObject } = makeContext(SYSTEM_USER);

        const result = await runAIAgentSystemUser(makeResolver(), ctx, MESSAGE_ID);

        expect(result.success).toBe(false);
        expect(hoisted.runAgentInConversation).not.toHaveBeenCalled();
        expect(getEntityObject).not.toHaveBeenCalled();
    });

    it('runs as before without one', async () => {
        const { ctx } = makeContext(SYSTEM_USER);

        const result = await runAIAgentSystemUser(makeResolver(), ctx);

        expect(result.success).toBe(true);
        expect(hoisted.runAgentInConversation).toHaveBeenCalledTimes(1);
    });
});
