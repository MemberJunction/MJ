import { Arg, Ctx, Field, Mutation, ObjectType, Query, Resolver } from 'type-graphql';
import {
    GetHomeConversation,
    HomeConversationAccessError,
    ResolveOrCreateHomeConversation,
    SetHomeConversation,
} from '@memberjunction/ai-agents';
import { AIAgentPermissionHelper } from '@memberjunction/ai-engine-base';
import { IMetadataProvider, LogError, UserInfo } from '@memberjunction/core';
import type { MJAIAgentEntity } from '@memberjunction/core-entities';
import type { AppContext } from '../types.js';
import { GetReadOnlyProvider, GetReadWriteProvider } from '../util.js';
import { RefuseScopeLimitedPrincipals } from '../auth/scopeLimitedAccess.js';
import { GetImpersonationSession } from '../auth/impersonationGuard.js';
import { ResolveUserImpersonationConfig } from '../userImpersonationConfigUnits.js';

/** Result payload for Home Conversation GraphQL queries and mutations. */
@ObjectType()
export class HomeConversationOutput {
    @Field(() => Boolean)
    Success: boolean;

    @Field(() => String)
    Message: string;

    @Field(() => String, { nullable: true })
    ConversationID?: string | null;

    @Field(() => String)
    AgentID: string;

    @Field(() => Boolean, { nullable: true })
    Created?: boolean;
}

/**
 * Verifies that `agentID` names an existing, Active `MJ: AI Agents` record that the
 * authenticated caller has `run` permission on before any read or write occurs (ADV-2).
 */
async function assertAgentActiveAndRunnable(
    agentID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider
): Promise<void> {
    const trimmed = agentID?.trim();
    if (!trimmed) {
        throw new HomeConversationAccessError('A valid agentID is required.');
    }
    const agent = await provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', contextUser);
    const loaded = await agent.Load(trimmed);
    if (!loaded || agent.Status !== 'Active') {
        throw new HomeConversationAccessError(`Agent "${trimmed}" was not found or is not active.`);
    }
    const canRun = await AIAgentPermissionHelper.HasPermission(agent.ID, contextUser, 'run');
    if (!canRun) {
        throw new HomeConversationAccessError(
            `You do not have permission to run agent "${agent.Name || trimmed}".`
        );
    }
}

/**
 * GraphQL resolver for per-(user, agent) durable home threads (`MJ: AI Agent User Policies.HomeConversationID`).
 *
 * Security invariants:
 * - Every operation operates strictly on `userPayload.userRecord` (the authenticated caller) —
 *   no client-supplied `userID` parameter exists, so a caller can NEVER read or modify another user's home pointer.
 * - Refuses scope-limited principals via `@RefuseScopeLimitedPrincipals()`.
 * - Validates `agentID` exists, is `Active`, and the caller has `CanRun` permission before any read/write.
 */
@RefuseScopeLimitedPrincipals()
@Resolver()
export class HomeConversationResolver {
    private isBlockedByImpersonation(contextUser: UserInfo): boolean {
        return (
            Boolean(GetImpersonationSession(contextUser)) &&
            ResolveUserImpersonationConfig().blockUnanchoredConversations
        );
    }

    @Query(() => HomeConversationOutput)
    async GetHomeConversation(
        @Arg('agentID', () => String) agentID: string,
        @Ctx() { userPayload, providers }: AppContext
    ): Promise<HomeConversationOutput> {
        const contextUser = userPayload?.userRecord;
        if (!contextUser?.ID) {
            return {
                Success: false,
                Message: 'Authentication required to access primary conversation.',
                ConversationID: null,
                AgentID: agentID,
            };
        }
        if (this.isBlockedByImpersonation(contextUser)) {
            return {
                Success: false,
                Message: 'Private unanchored home conversations are prohibited during user impersonation sessions.',
                ConversationID: null,
                AgentID: agentID,
            };
        }
        try {
            const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
            await assertAgentActiveAndRunnable(agentID, contextUser, provider);
            const conversationId = await GetHomeConversation({
                userId: contextUser.ID,
                agentId: agentID,
                contextUser,
                provider,
            });
            return {
                Success: true,
                Message: conversationId ? 'Primary conversation resolved.' : 'No primary conversation configured.',
                ConversationID: conversationId,
                AgentID: agentID,
            };
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (!(err instanceof HomeConversationAccessError)) {
                LogError(`HomeConversationResolver.GetHomeConversation failed: ${msg}`, undefined, err);
            }
            return {
                Success: false,
                Message: msg,
                ConversationID: null,
                AgentID: agentID,
            };
        }
    }

    @Mutation(() => HomeConversationOutput)
    async ResolveOrCreateHomeConversation(
        @Arg('agentID', () => String) agentID: string,
        @Arg('environmentID', () => String, { nullable: true }) environmentID: string | null,
        @Arg('conversationName', () => String, { nullable: true }) conversationName: string | null,
        @Ctx() { userPayload, providers }: AppContext
    ): Promise<HomeConversationOutput> {
        const contextUser = userPayload?.userRecord;
        if (!contextUser?.ID) {
            return {
                Success: false,
                Message: 'Authentication required to resolve or create a primary conversation.',
                ConversationID: null,
                AgentID: agentID,
                Created: false,
            };
        }
        if (this.isBlockedByImpersonation(contextUser)) {
            return {
                Success: false,
                Message: 'Private unanchored home conversations are prohibited during user impersonation sessions.',
                ConversationID: null,
                AgentID: agentID,
                Created: false,
            };
        }
        try {
            const provider = GetReadWriteProvider(providers);
            await assertAgentActiveAndRunnable(agentID, contextUser, provider);
            const result = await ResolveOrCreateHomeConversation({
                userId: contextUser.ID,
                agentId: agentID,
                contextUser,
                provider,
                environmentId: environmentID,
                conversationName,
            });
            return {
                Success: true,
                Message: result.created ? 'Created primary conversation.' : 'Resolved existing primary conversation.',
                ConversationID: result.conversationId,
                AgentID: agentID,
                Created: result.created,
            };
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (!(err instanceof HomeConversationAccessError)) {
                LogError(`HomeConversationResolver.ResolveOrCreateHomeConversation failed: ${msg}`, undefined, err);
            }
            return {
                Success: false,
                Message: msg,
                ConversationID: null,
                AgentID: agentID,
                Created: false,
            };
        }
    }

    @Mutation(() => HomeConversationOutput)
    async SetHomeConversation(
        @Arg('agentID', () => String) agentID: string,
        @Arg('conversationID', () => String, { nullable: true }) conversationID: string | null,
        @Ctx() { userPayload, providers }: AppContext
    ): Promise<HomeConversationOutput> {
        const contextUser = userPayload?.userRecord;
        if (!contextUser?.ID) {
            return {
                Success: false,
                Message: 'Authentication required to update primary conversation.',
                ConversationID: null,
                AgentID: agentID,
            };
        }
        if (this.isBlockedByImpersonation(contextUser)) {
            return {
                Success: false,
                Message: 'Private unanchored home conversations are prohibited during user impersonation sessions.',
                ConversationID: null,
                AgentID: agentID,
            };
        }
        try {
            const provider = GetReadWriteProvider(providers);
            await assertAgentActiveAndRunnable(agentID, contextUser, provider);
            const result = await SetHomeConversation({
                userId: contextUser.ID,
                agentId: agentID,
                conversationId: conversationID,
                contextUser,
                provider,
            });
            return {
                Success: true,
                Message: result.conversationId
                    ? 'Updated primary conversation pointer.'
                    : 'Cleared primary conversation pointer.',
                ConversationID: result.conversationId,
                AgentID: agentID,
            };
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (!(err instanceof HomeConversationAccessError)) {
                LogError(`HomeConversationResolver.SetHomeConversation failed: ${msg}`, undefined, err);
            }
            return {
                Success: false,
                Message: msg,
                ConversationID: null,
                AgentID: agentID,
            };
        }
    }
}
