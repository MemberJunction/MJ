/**
 * @fileoverview Server-side Home Conversation resolution & management for per-(user, agent)
 * durable home threads (`MJ: AI Agent User Policies.HomeConversationID`).
 *
 * Guarantees:
 * 1. **Per-process `(user, agent)` write serialization** — concurrent callers within one server
 *    instance serialize via an in-process lock, and fresh DB policy reads inside the lock plus
 *    orphan cleanup handle cross-instance races cleanly.
 * 2. **Strict ownership** — non-Owner callers may only read, resolve, or update their own
 *    `HomeConversationID`, and any target conversation must exist, belong to `userId`, and
 *    not be archived.
 * 3. **Fail-closed consent preservation** — resolving a home conversation NEVER creates an
 *    `Active` / `Autonomous` `MJ: AI Agent User Policies` row. When no policy exists yet,
 *    `ResolveOrCreateHomeConversation` reuses or creates a `Global` `CHAT` conversation pinned
 *    to `agentId` without inserting any policy row, keeping `CheckActivePolicyForAgentAndUser`
 *    returning `Allowed = false`. Explicit `SetHomeConversation` for an agent with no policy
 *    row persists the pointer on a non-granting `Status = 'Paused'` / `Observer` / all-channels-
 *    `Disabled` row so autonomous wakes remain denied until explicit onboarding/opt-in.
 * 4. **Cache coherence** — reads through `AgentUserPolicyEngine` and immediately updates the
 *    cached policy on write so subsequent lookups see the new pointer without waiting for TTL.
 *
 * @module @memberjunction/ai-agents
 */

import { IMetadataProvider, LogError, Metadata, RunView, UserInfo } from '@memberjunction/core';
import {
    BUILT_IN_CONVERSATION_TYPE_IDS,
    CONVERSATION_TYPE_CODES,
    ConversationEngine,
    MJAIAgentEntity,
    MJAIAgentUserPolicyEntity,
    MJConversationEntity,
    MJEnvironmentEntityExtended,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import { EscapeSQLString, GetGlobalObjectStore, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';

const HOME_THREAD_LOCKS_GLOBAL_KEY = '___MJ_HOME_CONVERSATION_LOCKS___';

/** Inputs for {@link ResolveOrCreateHomeConversation}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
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
    /** When false, bypasses cached policy even on the fast-path read. Default true. */
    preferCache?: boolean;
}

/** Result returned by {@link ResolveOrCreateHomeConversation}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ResolveHomeConversationResult {
    conversationId: string;
    conversation: MJConversationEntity;
    created: boolean;
    policyUpdated: boolean;
}

/** Inputs for {@link SetHomeConversation}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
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
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface SetHomeConversationResult {
    conversationId: string | null;
    policyId: string | null;
    agentId: string;
    userId: string;
}

/** Inputs for {@link GetHomeConversation}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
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
 * Thrown when a caller attempts to read or modify another user's home conversation pointer,
 * point a home thread at a conversation that does not belong to that user, or target an
 * inactive/unauthorized agent.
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
 * Per-process serialization lock per `(userId, agentId)` pair so concurrent callers on the
 * same server instance never race to create duplicate home threads or clobber pointer updates.
 * Cross-instance races are mitigated via fresh policy reads inside the lock and orphan cleanup.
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
        throw new HomeConversationAccessError('An authenticated user context is required to access a primary conversation.');
    }
    const isOwnerUser = contextUser.Type?.trim().toLowerCase() === 'owner';
    if (!isOwnerUser && !UUIDsEqual(contextUser.ID, userId)) {
        throw new HomeConversationAccessError(
            'A user can only view or change their own primary conversation pointer.'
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

/**
 * Finds the user's most recent active `Global` `CHAT` conversation already pinned to `agentId`
 * when no `MJ: AI Agent User Policies` row exists yet (e.g., chatting with a shared agent
 * without autonomous policy opt-in).
 */
async function findExistingOwnedDefaultAgentConversation(
    userId: string,
    agentId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider
): Promise<MJConversationEntity | null> {
    try {
        const rv = RunView.FromMetadataProvider(provider);
        const chatTypeId =
            ConversationEngine.Instance.ResolveConversationTypeID(CONVERSATION_TYPE_CODES.CHAT) ??
            BUILT_IN_CONVERSATION_TYPE_IDS.CHAT;
        const safeUserId = EscapeSQLString(userId);
        const safeAgentId = EscapeSQLString(agentId);
        const safeTypeId = EscapeSQLString(chatTypeId);
        const res = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: Conversations',
            ExtraFilter: `[UserID]='${safeUserId}' AND [DefaultAgentID]='${safeAgentId}' AND [IsArchived]=0 AND ([ApplicationScope] IS NULL OR [ApplicationScope]='Global') AND ([TypeID] IS NULL OR [TypeID]='${safeTypeId}')`,
            OrderBy: '__mj_UpdatedAt DESC',
            MaxRows: 1,
            Fields: ['ID'],
            ResultType: 'simple',
        }, contextUser);
        if (!res.Success || !res.Results || res.Results.length === 0) {
            return null;
        }
        return await loadOwnedActiveConversation(res.Results[0].ID, userId, contextUser, provider);
    } catch {
        return null;
    }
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
        // Non-fatal: fall back to a generic primary conversation title.
    }
    return 'Primary Conversation';
}

/**
 * Initializes a strictly non-granting policy row used ONLY when a user explicitly calls
 * `SetHomeConversation` for an agent that has no policy row yet. Because `Status = 'Paused'`,
 * `CoordinationMode = 'Observer'`, all communication channels are `'Disabled'`, and
 * `AllowInterAgentCoordination = false`, `CheckActivePolicyForAgentAndUser` continues to
 * deny autonomous wakes (`Allowed: false`) until the user explicitly opts in.
 */
function applyNonGrantingPointerPolicyValues(policy: MJAIAgentUserPolicyEntity): void {
    policy.Status = 'Paused';
    policy.CoordinationMode = 'Observer';
    policy.DefaultDataAccessMode = 'ReadOnly';
    policy.EmailChannelMode = 'Disabled';
    policy.PhoneChannelMode = 'Disabled';
    policy.MessagingChannelMode = 'Disabled';
    policy.CalendarChannelMode = 'Disabled';
    policy.AllowInterAgentCoordination = false;
    policy.RequireApprovalForExternalComms = true;
}

async function cleanupOrphanConversation(
    conversation: MJConversationEntity,
    agentId: string
): Promise<void> {
    try {
        const deleted = await conversation.Delete();
        if (deleted) {
            return;
        }
    } catch {
        // Fall through to archive attempt
    }
    try {
        conversation.IsArchived = true;
        await conversation.Save();
    } catch (archiveErr) {
        LogError(
            `HomeConversationService: unable to clean up orphan conversation ${conversation.ID} for agent ${agentId}: ${
                archiveErr instanceof Error ? archiveErr.message : String(archiveErr)
            }`
        );
    }
}

async function persistHomeConversationOnExistingPolicy(
    existingPolicy: MJAIAgentUserPolicyEntity,
    agentId: string,
    conversationId: string | null,
    contextUser: UserInfo,
    provider: IMetadataProvider
): Promise<MJAIAgentUserPolicyEntity> {
    const fresh = await provider.GetEntityObject<MJAIAgentUserPolicyEntity>(
        'MJ: AI Agent User Policies',
        contextUser
    );
    if (!(await fresh.Load(existingPolicy.ID))) {
        throw new Error(`Unable to reload MJ: AI Agent User Policies row ${existingPolicy.ID} for agent ${agentId}.`);
    }
    fresh.HomeConversationID = conversationId;
    const saved = await fresh.Save();
    if (!saved) {
        const reason = fresh.LatestResult?.CompleteMessage ?? 'Unknown error saving MJ: AI Agent User Policies';
        throw new Error(`Failed to persist HomeConversationID for agent ${agentId}: ${reason}`);
    }
    AgentUserPolicyEngine.Instance.SetCachedPolicy(fresh, provider);
    return fresh;
}

/**
 * Reads the current user's `HomeConversationID` for `agentId` without creating a conversation
 * or a policy row. Returns `null` if unset or (when `validateAccessible` is true) if the
 * pointed conversation is missing, unowned, or archived.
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
 * conversation with `DefaultAgentID = agentId` when none is set (or when the previous pointer
 * was archived/deleted).
 *
 * Security & consent invariant (ADV-2):
 * - When the user already has an `MJ: AI Agent User Policies` row for `agentId`, records
 *   `HomeConversationID` on that row.
 * - When NO policy row exists yet, NEVER inserts an `Active`/`Autonomous` policy row as a
 *   side effect — reuses the user's most recent active `Global` `CHAT` conversation pinned to
 *   `agentId` or creates one without touching `MJ: AI Agent User Policies`, preserving the
 *   fail-closed wake gate (`CheckActivePolicyForAgentAndUser` stays `Allowed = false`).
 *
 * Serialized per-process per `(userId, agentId)` with fresh DB re-reads and orphan cleanup.
 */
export async function ResolveOrCreateHomeConversation(
    input: ResolveHomeConversationInput
): Promise<ResolveHomeConversationResult> {
    assertCallerCanAccessUserPolicy(input.userId, input.contextUser);
    const provider = input.provider ?? Metadata.Provider;

    return withHomeConversationLock(input.userId, input.agentId, async () => {
        // Fast path: check cached policy if caller allows cache
        let lookup = await AgentUserPolicyEngine.Instance.ResolvePolicyForAgentAndUser(
            input.agentId,
            input.userId,
            input.contextUser,
            { provider, forceRefresh: input.preferCache === false }
        );
        let policy = lookup.policy;

        const cachedHomeId = policy?.HomeConversationID?.trim() || null;
        if (cachedHomeId) {
            const existingConv = await loadOwnedActiveConversation(
                cachedHomeId,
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

        // ADV-3: Before creating a new conversation, re-read the policy fresh from DB so we
        // never create a duplicate when another server instance populated HomeConversationID.
        if (input.preferCache !== false) {
            lookup = await AgentUserPolicyEngine.Instance.ResolvePolicyForAgentAndUser(
                input.agentId,
                input.userId,
                input.contextUser,
                { provider, forceRefresh: true }
            );
            policy = lookup.policy;
            const freshHomeId = policy?.HomeConversationID?.trim() || null;
            if (freshHomeId && !UUIDsEqual(freshHomeId, cachedHomeId)) {
                const freshConv = await loadOwnedActiveConversation(
                    freshHomeId,
                    input.userId,
                    input.contextUser,
                    provider
                );
                if (freshConv) {
                    return {
                        conversationId: freshConv.ID,
                        conversation: freshConv,
                        created: false,
                        policyUpdated: false,
                    };
                }
            }
        }

        // ADV-2: When no policy row exists yet, look for an existing active Global CHAT
        // conversation pinned to this agent before creating a new one, and NEVER mint an
        // Active/Autonomous policy row.
        if (!policy) {
            const existingPinned = await findExistingOwnedDefaultAgentConversation(
                input.userId,
                input.agentId,
                input.contextUser,
                provider
            );
            if (existingPinned) {
                return {
                    conversationId: existingPinned.ID,
                    conversation: existingPinned,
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
            const reason = conversation.LatestResult?.CompleteMessage ?? 'Unknown error creating primary conversation';
            throw new Error(`Failed to create primary conversation for agent ${input.agentId}: ${reason}`);
        }

        // No existing policy -> return the conversation without minting a policy row (fail-closed)
        if (!policy) {
            return {
                conversationId: conversation.ID,
                conversation,
                created: true,
                policyUpdated: false,
            };
        }

        try {
            await persistHomeConversationOnExistingPolicy(
                policy,
                input.agentId,
                conversation.ID,
                input.contextUser,
                provider
            );
            return {
                conversationId: conversation.ID,
                conversation,
                created: true,
                policyUpdated: true,
            };
        } catch (err) {
            // ADV-3: Clean up the orphan conversation and check if a concurrent instance won the race.
            await cleanupOrphanConversation(conversation, input.agentId);
            const raceLookup = await AgentUserPolicyEngine.Instance.ResolvePolicyForAgentAndUser(
                input.agentId,
                input.userId,
                input.contextUser,
                { provider, forceRefresh: true }
            );
            const winnerId = raceLookup.policy?.HomeConversationID?.trim() || null;
            if (winnerId && !UUIDsEqual(winnerId, conversation.ID)) {
                const winnerConv = await loadOwnedActiveConversation(
                    winnerId,
                    input.userId,
                    input.contextUser,
                    provider
                );
                if (winnerConv) {
                    return {
                        conversationId: winnerConv.ID,
                        conversation: winnerConv,
                        created: false,
                        policyUpdated: false,
                    };
                }
            }
            LogError(
                `ResolveOrCreateHomeConversation: created conversation ${conversation.ID} but failed to persist HomeConversationID on policy: ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
            throw err;
        }
    });
}

/**
 * Sets (or clears when `conversationId` is `null`) the user's home conversation pointer for
 * `agentId`. Existing messages are never moved; only future routines, wakes, inbound channels,
 * and agent entry points are redirected.
 *
 * When no `MJ: AI Agent User Policies` row exists yet and `conversationId` is non-null,
 * creates a strictly non-granting row (`Status = 'Paused'`, `CoordinationMode = 'Observer'`,
 * all channels `'Disabled'`, `AllowInterAgentCoordination = false`) so the pointer is stored
 * without bypassing the fail-closed wake gate.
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

        if (existingPolicy) {
            const savedPolicy = await persistHomeConversationOnExistingPolicy(
                existingPolicy,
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
        }

        // Clearing when no policy row exists is a clean no-op
        if (!normalizedConvId) {
            return {
                conversationId: null,
                policyId: null,
                agentId: input.agentId,
                userId: input.userId,
            };
        }

        // Persist the user's explicit home pointer on a non-granting Paused/Observer row
        const pointerPolicy = await provider.GetEntityObject<MJAIAgentUserPolicyEntity>(
            'MJ: AI Agent User Policies',
            input.contextUser
        );
        pointerPolicy.NewRecord();
        pointerPolicy.AgentID = input.agentId;
        pointerPolicy.UserID = input.userId;
        applyNonGrantingPointerPolicyValues(pointerPolicy);
        pointerPolicy.HomeConversationID = normalizedConvId;

        const saved = await pointerPolicy.Save();
        if (!saved) {
            const reason = pointerPolicy.LatestResult?.CompleteMessage ?? 'Unknown error saving MJ: AI Agent User Policies';
            throw new Error(`Failed to persist HomeConversationID for agent ${input.agentId}: ${reason}`);
        }
        AgentUserPolicyEngine.Instance.SetCachedPolicy(pointerPolicy, provider);

        return {
            conversationId: pointerPolicy.HomeConversationID ?? null,
            policyId: pointerPolicy.ID,
            agentId: input.agentId,
            userId: input.userId,
        };
    });
}
