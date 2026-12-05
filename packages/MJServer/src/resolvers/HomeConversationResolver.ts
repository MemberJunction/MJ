import { Arg, Ctx, Field, Mutation, ObjectType, Query, Resolver } from 'type-graphql';
import {
    GetHomeConversation,
    HomeConversationAccessError,
    ResolveOrCreateHomeConversation,
    SetHomeConversation,
} from '@memberjunction/ai-agents';
import { LogError } from '@memberjunction/core';
import type { AppContext } from '../types.js';
import { GetReadOnlyProvider, GetReadWriteProvider } from '../util.js';
import { RefuseScopeLimitedPrincipals } from '../auth/scopeLimitedAccess.js';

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
 * GraphQL resolver for per-(user, agent) durable home threads (`MJ: AI Agent User Policies.HomeConversationID`).
 *
 * Security invariant: every operation operates strictly on `userPayload.userRecord` (the authenticated caller) —
 * no client-supplied `userID` parameter exists, so a caller can NEVER read or modify another user's home pointer.
 */
@RefuseScopeLimitedPrincipals()
@Resolver()
export class HomeConversationResolver {
    @Query(() => HomeConversationOutput)
    async GetHomeConversation(
        @Arg('agentID', () => String) agentID: string,
        @Ctx() { userPayload, providers }: AppContext
    ): Promise<HomeConversationOutput> {
        const contextUser = userPayload?.userRecord;
        if (!contextUser?.ID) {
            return {
                Success: false,
                Message: 'Authentication required to access home conversation.',
                ConversationID: null,
                AgentID: agentID,
            };
        }
        try {
            const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
            const conversationId = await GetHomeConversation({
                userId: contextUser.ID,
                agentId: agentID,
                contextUser,
                provider,
            });
            return {
                Success: true,
                Message: conversationId ? 'Home conversation resolved.' : 'No home conversation configured.',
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
                Message: 'Authentication required to resolve or create a home conversation.',
                ConversationID: null,
                AgentID: agentID,
                Created: false,
            };
        }
        try {
            const provider = GetReadWriteProvider(providers);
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
                Message: result.created ? 'Created home conversation.' : 'Resolved existing home conversation.',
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
                Message: 'Authentication required to update home conversation.',
                ConversationID: null,
                AgentID: agentID,
            };
        }
        try {
            const provider = GetReadWriteProvider(providers);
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
                    ? 'Updated home conversation pointer.'
                    : 'Cleared home conversation pointer.',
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
