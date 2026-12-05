/**
 * @fileoverview Server-side Home Conversation resolution & management for per-(user, agent)
 * durable home threads (`MJ: AI Agent User Policies.HomeConversationID`).
 *
 * Guarantees:
 * 1. **Per-(user, agent) write serialization** — concurrent callers (routines, wakes, Explorer,
 *    messaging adapters, telephony, inbound comms) never race and create duplicate home threads.
 * 2. **Strict ownership** — non-Owner callers may only read, resolve, or update their own
 *    `HomeConversationID`, and any target conversation must exist, belong to `userId`, and
 *    not be archived.
 * 3. **Cache coherence** — reads through `AgentUserPolicyEngine` and immediately updates the
 *    cached policy on write so subsequent lookups see the new pointer without waiting for TTL.
 *
 * @module @memberjunction/ai-agents
 */

import { IMetadataProvider, LogError, Metadata, UserInfo } from '@memberjunction/core';
import {
    BUILT_IN_CONVERSATION_TYPE_IDS,
    CONVERSATION_TYPE_CODES,
    ConversationEngine,
    MJAIAgentEntity,
    MJAIAgentUserPolicyEntity,
    MJConversationEntity,
    MJEnvironmentEntityExtended,
} from '@memberjunction/core-entities';
import {
    AgentUserPolicyEngine,
    ApplyDefaultAgentUserPolicyValues,
} from '@memberjunction/ai-core-plus';
import { GetGlobalObjectStore, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';

const HOME_THREAD_LOCKS_GLOBAL_KEY = '___MJ_HOME_CONVERSATION_LOCKS___';

/** Inputs for {@link ResolveOrCreateHomeConversation}. */
export interface ResolveHomeConversationInput {
    /** The owning user whose home conversation is resolved or created. */
    userId: string;
    /** The agent (personal instance or shared agent) this home conversation is for. */
    agentId: string;
    /** The authenticated user executing the request. Must match `userId` unless `Type === 'Owner'`. */
    contextUser: UserInfo;
    /** Optional per-request metadata provider (falls back to `Metadata.Provider`). */
    provider?: IMetadataProvider;
    /** Optional environment ID used when creating a new conversation. */
    environmentId?: string | null;
    /** Optional initial conversation name override when creating a new home conversation. */
    conversationName?: string | null;
    /** When false, bypasses cached policy and reloads from DB before deciding. Default true. */
    preferCache?: boolean;
}

/** Result returned by {@link ResolveOrCreateHomeConversation}. */
export interface ResolveHomeConversationResult {
    conversationId: string;
    conversation: MJConversationEntity;
    created: boolean;
    policyUpdated: boolean;
}

/** Inputs for {@link SetHomeConversation}. */
export interface SetHomeConversationInput {
    /** The owning user whose home conversation pointer is being changed. */
    userId: string;
    /** The agent whose home conversation pointer is being changed. */
    agentId: string;
    /** Target `MJ: Conversations.ID`, or `null` to clear the home pointer. */
    conversationId: string | null;
    /** The authenticated user executing the request. Must match `userId` unless `Type === 'Owner'`. */
    contextUser: UserInfo;
    /** Optional per-request metadata provider (falls back to `Metadata.Provider`). */
    provider?: IMetadataProvider;
}

/** Result returned by {@link SetHomeConversation}. */
export interface SetHomeConversationResult {
    conversationId: string | null;
    policyId: string;
    agentId: string;
    userId: string;
}

/** Inputs for {@link GetHomeConversation}. */
export interface GetHomeConversationInput {
    userId: string;
    agentId: string;
    contextUser: UserInfo;
    provider?: IMetadataProvider;
    preferCache?: boolean;
    /** When true (default), returns null if the pointed conversation is missing, unowned, or archived. */
    validateAccessible?: boolean;
}

/**
 * Thrown when a caller attempts to read or modify another user's home conversation pointer
 * or point a home thread at a conversation that does not belong to that user.
 */
export class HomeConversationAccessError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'HomeConversationAccessError';
    }
}

function getLockMap(): Map<string, Promise<unknown>> {
    const store = GetGlobalObjectStore();
    let map = store[HOME_THREAD_LOCKS_GLOBAL_KEY] as Map<string, Promise<unknown>> | undefined;
    if (!map) {
        map = new Map<string, Promise<unknown>>();
        store[HOME_THREAD_LOCKS_GLOBAL_KEY] = map;
    }
    return map;
}

function buildLockKey(userId: string, agentId: string): string {
    return `${NormalizeUUID(userId)}::${NormalizeUUID(agentId)}`;
}

/**
 * Serializes async work per `(userId, agentId)` pair across the entire process so
 * concurrent callers never race to create duplicate home threads or clobber pointer updates.
 */
async function withHomeConversationLock<T>(
    userId: string,
    agentId: string,
    fn: () => Promise<T>
): Promise<T> {
    const locks = getLockMap();
    const key = buildLockKey(userId, agentId);
    const previous = locks.get(key) ?? Promise.resolve();
    const current = previous
        .catch(() => {
            // Prior caller's error was surfaced to that caller; never poison subsequent callers.
        })
        .then(fn);
    locks.set(key, current);
    try {
        return await current;
    } finally {
        if (locks.get(key) === current) {
            locks.delete(key);
        }
    }
}

function assertCallerCanAccessUserPolicy(userId: string, contextUser: UserInfo | null | undefined): void {
    if (!contextUser?.ID) {
        throw new HomeConversationAccessError('An authenticated user context is required to access a home conversation.');
    }
    const isOwnerUser = contextUser.Type?.trim().toLowerCase() === 'owner';
    if (!isOwnerUser && !UUIDsEqual(contextUser.ID, userId)) {
        throw new HomeConversationAccessError(
            'A user can only view or change their own home conversation pointer.'
        );
    }
}

async function loadOwnedActiveConversation(
    conversationId: string,
    expectedUserId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider
): Promise<MJConversationEntity | null> {
    const conv = await provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', contextUser);
    const loaded = await conv.Load(conversationId);
    if (!loaded) {
        return null;
    }
    if (!conv.UserID || !UUIDsEqual(conv.UserID, expectedUserId)) {
        return null;
    }
    if (conv.IsArchived) {
        return null;
    }
    return conv;
}

async function resolveDefaultHomeConversationName(
    agentId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider
): Promise<string> {
    try {
        const agent = await provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', contextUser);
        if (await agent.Load(agentId) && agent.Name?.trim()) {
            return agent.Name.trim();
        }
    } catch {
        // Non-fatal: fall back to a generic home conversation title.
    }
    return 'Home Conversation';
}

async function persistHomeConversationPointer(
    existingPolicy: MJAIAgentUserPolicyEntity | null,
    userId: string,
    agentId: string,
    conversationId: string | null,
    contextUser: UserInfo,
    provider: IMetadataProvider
): Promise<MJAIAgentUserPolicyEntity> {
    let policyToSave: MJAIAgentUserPolicyEntity | null = null;

    if (existingPolicy?.ID) {
        const fresh = await provider.GetEntityObject<MJAIAgentUserPolicyEntity>(
            'MJ: AI Agent User Policies',
            contextUser
        );
        if (await fresh.Load(existingPolicy.ID)) {
            policyToSave = fresh;
        }
    }

    if (!policyToSave) {
        // Re-check DB fresh before inserting so we never collide on (AgentID, UserID)
        // when a policy was created outside this process's cache.
        const reloadedLookup = await AgentUserPolicyEngine.Instance.ResolvePolicyForAgentAndUser(
            agentId,
            userId,
            contextUser,
            { provider, forceRefresh: true }
        );
        const reloaded = reloadedLookup.policy;
        if (reloaded?.ID) {
            const fresh = await provider.GetEntityObject<MJAIAgentUserPolicyEntity>(
                'MJ: AI Agent User Policies',
                contextUser
            );
            if (await fresh.Load(reloaded.ID)) {
                policyToSave = fresh;
            }
        }
    }

    if (!policyToSave) {
        policyToSave = await provider.GetEntityObject<MJAIAgentUserPolicyEntity>(
            'MJ: AI Agent User Policies',
            contextUser
        );
        policyToSave.NewRecord();
        policyToSave.AgentID = agentId;
        policyToSave.UserID = userId;
        ApplyDefaultAgentUserPolicyValues(policyToSave);
    }

    policyToSave.HomeConversationID = conversationId;
    const saved = await policyToSave.Save();
    if (!saved) {
        const reason = policyToSave.LatestResult?.CompleteMessage ?? 'Unknown error saving MJ: AI Agent User Policies';
        throw new Error(`Failed to persist HomeConversationID for agent ${agentId}: ${reason}`);
    }
    AgentUserPolicyEngine.Instance.SetCachedPolicy(policyToSave, provider);
    return policyToSave;
}

/**
 * Reads the current user's `HomeConversationID` for `agentId` without creating a conversation.
 * Returns `null` if unset or (when `validateAccessible` is true) if the pointed conversation
 * is missing, unowned, or archived.
 */
export async function GetHomeConversation(
    input: GetHomeConversationInput
): Promise<string | null> {
    assertCallerCanAccessUserPolicy(input.userId, input.contextUser);
    const provider = input.provider ?? Metadata.Provider;
    const lookup = await AgentUserPolicyEngine.Instance.ResolvePolicyForAgentAndUser(
        input.agentId,
        input.userId,
        input.contextUser,
        { provider, forceRefresh: input.preferCache === false }
    );
    const policy = lookup.policy;
    const candidateId = policy?.HomeConversationID?.trim() || null;
    if (!candidateId) {
        return null;
    }
    if (input.validateAccessible === false) {
        return candidateId;
    }
    const conv = await loadOwnedActiveConversation(candidateId, input.userId, input.contextUser, provider);
    return conv ? conv.ID : null;
}

/**
 * Resolves the user's durable home conversation for `agentId`, creating a `Global` chat
 * conversation with `DefaultAgentID = agentId` and recording `HomeConversationID` on the
 * user's `MJ: AI Agent User Policies` row when none is set (or when the previous pointer
 * was archived/deleted).
 *
 * Serialized per `(userId, agentId)` so concurrent callers never create duplicate home threads.
 */
export async function ResolveOrCreateHomeConversation(
    input: ResolveHomeConversationInput
): Promise<ResolveHomeConversationResult> {
    assertCallerCanAccessUserPolicy(input.userId, input.contextUser);
    const provider = input.provider ?? Metadata.Provider;

    return withHomeConversationLock(input.userId, input.agentId, async () => {
        const lookup = await AgentUserPolicyEngine.Instance.ResolvePolicyForAgentAndUser(
            input.agentId,
            input.userId,
            input.contextUser,
            { provider, forceRefresh: input.preferCache === false }
        );
        const policy = lookup.policy;

        const existingHomeId = policy?.HomeConversationID?.trim() || null;
        if (existingHomeId) {
            const existingConv = await loadOwnedActiveConversation(
                existingHomeId,
                input.userId,
                input.contextUser,
                provider
            );
            if (existingConv) {
                return {
                    conversationId: existingConv.ID,
                    conversation: existingConv,
                    created: false,
                    policyUpdated: false,
                };
            }
        }

        const conversation = await provider.GetEntityObject<MJConversationEntity>(
            'MJ: Conversations',
            input.contextUser
        );
        conversation.NewRecord();
        conversation.UserID = input.userId;
        conversation.DefaultAgentID = input.agentId;
        conversation.ApplicationScope = 'Global';
        conversation.Status = 'Available';
        conversation.EnvironmentID =
            input.environmentId?.trim() || MJEnvironmentEntityExtended.DefaultEnvironmentID;
        conversation.TypeID =
            ConversationEngine.Instance.ResolveConversationTypeID(CONVERSATION_TYPE_CODES.CHAT) ??
            BUILT_IN_CONVERSATION_TYPE_IDS.CHAT;
        conversation.Name =
            input.conversationName?.trim() ||
            (await resolveDefaultHomeConversationName(input.agentId, input.contextUser, provider));

        const savedConv = await conversation.Save();
        if (!savedConv) {
            const reason = conversation.LatestResult?.CompleteMessage ?? 'Unknown error creating home conversation';
            throw new Error(`Failed to create home conversation for agent ${input.agentId}: ${reason}`);
        }

        let policyUpdated = false;
        try {
            await persistHomeConversationPointer(
                policy,
                input.userId,
                input.agentId,
                conversation.ID,
                input.contextUser,
                provider
            );
            policyUpdated = true;
        } catch (err) {
            LogError(
                `ResolveOrCreateHomeConversation: created conversation ${conversation.ID} but failed to persist HomeConversationID on policy: ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
            throw err;
        }

        return {
            conversationId: conversation.ID,
            conversation,
            created: true,
            policyUpdated,
        };
    });
}

/**
 * Sets (or clears when `conversationId` is `null`) the user's home conversation pointer for
 * `agentId`. Existing messages are never moved; only future routines, wakes, inbound channels,
 * and agent entry points are redirected.
 *
 * Serialized per `(userId, agentId)` and validates that a non-null `conversationId` exists,
 * belongs to `userId`, and is not archived.
 */
export async function SetHomeConversation(
    input: SetHomeConversationInput
): Promise<SetHomeConversationResult> {
    assertCallerCanAccessUserPolicy(input.userId, input.contextUser);
    const provider = input.provider ?? Metadata.Provider;
    const normalizedConvId = input.conversationId?.trim() || null;

    return withHomeConversationLock(input.userId, input.agentId, async () => {
        if (normalizedConvId) {
            const conv = await loadOwnedActiveConversation(
                normalizedConvId,
                input.userId,
                input.contextUser,
                provider
            );
            if (!conv) {
                throw new HomeConversationAccessError(
                    'Target conversation must exist, belong to you, and not be archived.'
                );
            }
        }

        const existingLookup = await AgentUserPolicyEngine.Instance.ResolvePolicyForAgentAndUser(
            input.agentId,
            input.userId,
            input.contextUser,
            { provider, forceRefresh: true }
        );
        const existingPolicy = existingLookup.policy;

        const savedPolicy = await persistHomeConversationPointer(
            existingPolicy,
            input.userId,
            input.agentId,
            normalizedConvId,
            input.contextUser,
            provider
        );

        return {
            conversationId: savedPolicy.HomeConversationID ?? null,
            policyId: savedPolicy.ID,
            agentId: input.agentId,
            userId: input.userId,
        };
    });
}
