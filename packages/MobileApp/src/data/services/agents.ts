/**
 * Agent lookup + chat send/run service.
 *
 * Uses the MJ TypeScript object model and the GraphQLDataProvider helper
 * classes (Metadata, RunView, GraphQLDataProvider.AI) rather than hand-rolled
 * GraphQL. The server owns persistence of the AI response — we create the user
 * message, trigger the agent, and the agent run resolves when complete.
 */

import { Metadata, RunView, type UserInfo } from '@memberjunction/core';
import { ConversationsRuntime, DefaultAgentResolver, MentionAutocomplete } from '@memberjunction/conversations-runtime';
import {
    BUILT_IN_CONVERSATION_TYPE_IDS,
    CONVERSATION_TYPE_CODES,
    ConversationEngine,
    type MJAIAgentEntity,
    type MJConversationDetailEntity,
    type MJConversationEntity,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { GetDefaultAgentId, GetDefaultAgentName } from '@/data/preferences';

/** Default Environment ID — matches the EnvironmentID column default on MJ: Conversations. */
const DEFAULT_ENVIRONMENT_ID = 'F51358F3-9447-4176-B313-BF8025FD8D09';

/** A selectable agent (from the `MJ: AI Agents` entity) the user can address. */
export type AgentOption = {
    id: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    name: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    description: string | null;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
};

/**
 * Load active, top-level agents the user can talk to. Top-level = no ParentID
 * (sub-agents are orchestrated internally and shouldn't be addressed directly).
 */
export async function LoadAgents(contextUser?: UserInfo): Promise<AgentOption[]> {
    const md = new Metadata();  // global-provider-ok: single-provider mobile client
    const user = contextUser ?? md.CurrentUser;
    if (!user) return [];

    // Deliberately the SAME roster the `@` picker offers, from the same engine. This used to be its
    // own `RunView` filtered only on `Status`/`ParentID`, which meant the Profile and voice pickers
    // listed agents the mention picker correctly refused — restricted ones, and ones the user has no
    // `run` grant for. Choosing one of those set it as the account default, and then every
    // subsequent turn routed to an agent the server would refuse.
    await MentionAutocomplete.Instance.initialize(user);
    return MentionAutocomplete.Instance.getAvailableAgents().map((a) => ({
        id: a.ID,
        name: a.Name ?? '(unnamed agent)',
        description: a.Description,
    }));
}

/**
 * Synchronously resolves the default/preferred target agent from the already-loaded
 * `MentionAutocomplete` roster or cached preference (`GetDefaultAgentId` / `GetDefaultAgentName`)
 * without performing network I/O. Matches the exact recipient `SendMessage` routes unmentioned
 * messages to when `preferredAgentId` (or `GetDefaultAgentId()`) is set.
 */
export function GetCachedTargetAgent(preferredAgentId?: string): AgentOption | null {
    const targetId = preferredAgentId?.trim() || GetDefaultAgentId()?.trim() || undefined;
    try {
        const availableAgents = MentionAutocomplete.Instance.getAvailableAgents();
        if (targetId && availableAgents.length > 0) {
            const matched = availableAgents.find((a) => UUIDsEqual(a.ID, targetId));
            if (matched) {
                return {
                    id: matched.ID,
                    name: matched.Name ?? '(unnamed agent)',
                    description: matched.Description,
                };
            }
        }
    } catch {
        // MentionAutocomplete may not be initialized yet
    }

    const cachedDefaultId = GetDefaultAgentId()?.trim();
    const cachedDefaultName = GetDefaultAgentName()?.trim();
    if (targetId && cachedDefaultId && UUIDsEqual(targetId, cachedDefaultId) && cachedDefaultName) {
        return {
            id: cachedDefaultId,
            name: cachedDefaultName,
            description: null,
        };
    }

    return null;
}

/**
 * Resolve the agent to address using `@memberjunction/conversations-runtime`:
 *
 *   1. An `@mention` parsed by `ConversationsRuntime.Instance.Mentions.parseMentions`
 *      against the user's permission-filtered agent roster (supports both structured
 *      `@{"type":"agent",...}` wire tokens and hand-typed `@Name` mentions).
 *   2. {@link DefaultAgentResolver} (`ConversationsRuntime.Instance.DefaultAgent.Resolve`),
 *      walking the full MJ resolution chain: explicit `preferredAgentId` -> `UserInfoEngine`
 *      (`Conversations.DefaultAgentID`) -> user's primary instance -> app/org default ->
 *      runtime fallback.
 *   3. First runnable agent in the roster only if every tier in `DefaultAgentResolver` misses.
 *
 * @param messageText Text to scan for an `@mention`. Pass `''` when there is no message yet.
 * @param preferredAgentId The caller's explicit choice, when it has one.
 * @param contextUser Optional context user; defaults to the signed-in user.
 */
export async function ResolveTargetAgent(
    messageText: string,
    preferredAgentId?: string,
    contextUser?: UserInfo,
): Promise<AgentOption | null> {
    const md = new Metadata();  // global-provider-ok: single-provider mobile client
    const user = contextUser ?? md.CurrentUser;
    if (!user) return null;

    await MentionAutocomplete.Instance.initialize(user);
    const availableAgents = MentionAutocomplete.Instance.getAvailableAgents();
    const agents: AgentOption[] = availableAgents.map((a) => ({
        id: a.ID,
        name: a.Name ?? '(unnamed agent)',
        description: a.Description,
    }));
    if (agents.length === 0) return null;

    const runtime = ConversationsRuntime.Instance;
    if (messageText.trim().length > 0) {
        const parsed = runtime.Mentions.parseMentions(messageText, availableAgents, undefined);
        const mentionedId = parsed.agentMention?.id;
        if (mentionedId) {
            const matched = agents.find((a) => UUIDsEqual(a.id, mentionedId));
            if (matched) return matched;
        }
    }

    const resolver = runtime.DefaultAgent ?? new DefaultAgentResolver();
    try {
        const resolved = await resolver.Resolve({
            explicitAgentId: preferredAgentId ?? null,
            contextUser: user,
        });
        const fromRoster = agents.find((a) => UUIDsEqual(a.id, resolved.ID));
        if (fromRoster) return fromRoster;
        return {
            id: resolved.ID,
            name: resolved.Name ?? '(unnamed agent)',
            description: resolved.Description ?? null,
        };
    } catch {
        // If DefaultAgentResolver cannot resolve (e.g., custom deployment with no configured
        // default), honor an explicit preferredAgentId in the roster before falling back.
        if (preferredAgentId) {
            const preferred = agents.find((a) => UUIDsEqual(a.id, preferredAgentId));
            if (preferred) return preferred;
        }
        return agents[0];
    }
}

/** Progress update emitted while an agent run is in flight (via the push channel). */
export type SendProgress = {
    CurrentStep: string;
    Percentage?: number;
    message: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
};

/** Outcome of {@link SendMessage}: the saved user message id, the AI reply id the server created, and whether completion must be polled. */
export type SendResult = {
    success: boolean;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    errorMessage?: string;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
    /** The user message we created (already saved). */
    UserMessageId: string;
    /** The agent's reply row, which the server created for the user's message and fills in. */
    AiMessageId?: string;
};

/**
 * Sends a user message and runs the responding agent.
 *
 * The orchestration itself — agent resolution, permission-filtered routing roster, client-tool
 * advertisement, plan mode, requested skills — belongs to
 * {@link ConversationsRuntime.AgentRunner}, the same pure-TypeScript engine MJ Explorer runs. This
 * function supplies only what the runtime cannot know: the user's `Conversation Detail` row.
 *
 * The agent's reply row is the server's: `RunAIAgentFromConversationDetail` takes the user's
 * message, creates the reply row (`Role='AI'`, In-Progress) and names it in its acknowledgement.
 * Only the server writes agent replies, so the app never creates one.
 *
 * @param args.conversationId The conversation to post into.
 * @param args.text The user's message body.
 * @param args.agentId Optional explicit agent; otherwise the runtime's default-agent chain resolves one.
 * @param args.onProgress Live progress callback, driven by the agent run.
 * @param args.onUserMessageSaved Runs after the user's row exists and **before** the agent does,
 *   for work that must be visible to the run — an attachment being the reason it exists. Awaited;
 *   a rejection is reported as a failed send rather than silently preceding a run that cannot see
 *   the thing it was supposed to look at.
 * @param args.contextUser Optional context user; defaults to the signed-in user.
 */
export async function SendMessage(args: {
    conversationId: string;
    text: string;
    agentId?: string;
    onProgress?: (p: SendProgress) => void;
    onReplyAccepted?: (aiMessageId: string) => void;
    onUserMessageSaved?: (userMessageId: string) => Promise<void>;
    contextUser?: UserInfo;
}): Promise<SendResult> {
    const { conversationId, text, agentId, onProgress, onReplyAccepted, onUserMessageSaved, contextUser } = args;
    const md = new Metadata();  // global-provider-ok: single-provider mobile client (one MJAPI connection via useMJ()); no per-provider threading
    const currentUser = contextUser ?? md.CurrentUser;

    const userDetail = await createUserMessage(md, currentUser, conversationId, text);
    if (!userDetail) {
        return { success: false, errorMessage: 'Failed to save message.', UserMessageId: '' };
    }

    // Anything the run must be able to see has to land here — between the user's row existing and
    // the agent reading it. Attaching afterwards produced a reliably wrong turn: photograph an
    // invoice, ask for the totals, and the agent answers "I don't see an attachment" while the file
    // appears a second later.
    if (onUserMessageSaved) {
        try {
            await onUserMessageSaved(userDetail.ID);
        } catch (error) {
            return {
                success: false,
                errorMessage: error instanceof Error ? error.message : String(error),
                UserMessageId: userDetail.ID,
            };
        }
    }

    // The server names the reply row it created when it accepts the run.
    let aiMessageId: string | undefined;

    try {
        const runtime = ConversationsRuntime.Instance;
        await runtime.Config(false, currentUser);

        // Mentions the user inserted in the composer are parsed by the SAME runtime parser the web
        // uses, from the same `@{"type":…}` tokens — so an `@agent` routes the turn and a `/skill`
        // becomes a requested skill exactly as it would in a browser. Parsing here rather than in
        // the composer keeps the wire format the single source of truth: anything that can produce
        // those tokens gets the behaviour, including a message typed by hand.
        // The roster matters: JSON tokens carry their own ids, but a HAND-TYPED `@Sage` is resolved
        // by name against this list. Passing `[]` — as this did — meant typed mentions silently
        // never routed, while the picker's did, so the same text behaved differently depending on
        // how it was produced. `MentionAutocomplete` already holds the permission-filtered roster.
        await MentionAutocomplete.Instance.initialize(currentUser);
        const roster = MentionAutocomplete.Instance.getAvailableAgents();
        const mentions = runtime.Mentions.parseMentions(text, roster, undefined);
        const requestedSkillIDs = mentions.skillMentions.map((m) => m.id);

        const result = await runtime.AgentRunner.processMessage({
            conversationId,
            message: userDetail,
            onReplyAccepted: (reply) => {
                aiMessageId = reply.ConversationDetailId;
                onReplyAccepted?.(reply.ConversationDetailId);
            },
            // An @mention outranks the caller's choice — naming someone is the most specific signal
            // a user can give, and it is the rule the web follows too.
            explicitAgentId: mentions.agentMention?.id ?? agentId ?? null,
            ...(requestedSkillIDs.length ? { requestedSkillIDs } : {}),
            onProgress: onProgress
                ? (p) => onProgress({ CurrentStep: p.step ?? 'working', message: p.message ?? '' })
                : undefined,
        });

        // `processMessage` reports failure two different ways and never throws: `null` when no
        // agent could be resolved, and a well-formed result carrying `success: false` for
        // everything else — a quota rejection, an agent that threw, a transport failure. Testing
        // only for null reports those as successes, leaving the user with a bubble that spins
        // forever and no explanation anywhere in the UI.
        if (result == null) {
            return {
                success: false,
                errorMessage: 'No agent was available to respond.',
                UserMessageId: userDetail.ID,
                AiMessageId: aiMessageId,
            };
        }
        return {
            success: result.success !== false,
            errorMessage: result.success === false ? result.errorMessage ?? 'The agent run failed.' : undefined,
            UserMessageId: userDetail.ID,
            // A headless (synchronous) run has no acknowledgement; its run names the row instead.
            AiMessageId: aiMessageId ?? result.agentRun?.ConversationDetailID ?? undefined,
        };
    } catch (error) {
        return {
            success: false,
            errorMessage: error instanceof Error ? error.message : String(error),
            UserMessageId: userDetail.ID,
            AiMessageId: aiMessageId,
        };
    }
}

/** Outcome of {@link SaveConversationNote}: persist-only write with no agent execution. */
export type SaveConversationNoteResult = {
    Success: boolean;
    UserMessageId: string;
    ErrorMessage?: string;
};

/**
 * Persists a user-authored note row in `MJ: Conversation Details` without invoking an AI agent,
 * routing `@mention` tokens, or processing `/skill` commands.
 */
export async function SaveConversationNote(args: {
    ConversationId: string;
    Text: string;
    ContextUser?: UserInfo;
}): Promise<SaveConversationNoteResult> {
    const md = new Metadata();  // global-provider-ok: single-provider mobile client (one MJAPI connection via useMJ()); no per-provider threading
    const currentUser = args.ContextUser ?? md.CurrentUser;
    const saved = await persistUserDetail(md, currentUser, args.ConversationId, args.Text);
    if (!saved.Entity) {
        return {
            Success: false,
            UserMessageId: '',
            ErrorMessage: saved.ErrorMessage ?? 'Failed to save notes to conversation.',
        };
    }
    return {
        Success: true,
        UserMessageId: saved.Entity.ID,
    };
}

/**
 * Creates and saves the user's `Conversation Detail` row for a turn. (The agent's reply row is the
 * server's to write.)
 *
 * @returns The saved entity, or `null` when the save failed.
 */
async function createUserMessage(
    md: Metadata,
    currentUser: UserInfo | undefined,
    conversationId: string,
    message: string,
): Promise<MJConversationDetailEntity | null> {
    const saved = await persistUserDetail(md, currentUser, conversationId, message);
    return saved.Entity;
}

async function persistUserDetail(
    md: Metadata,
    currentUser: UserInfo | undefined,
    conversationId: string,
    message: string,
): Promise<{ Entity: MJConversationDetailEntity | null; ErrorMessage?: string }> {
    const detail = await md.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', currentUser);
    detail.NewRecord();
    detail.ConversationID = conversationId;
    detail.Message = message;
    detail.Role = 'User';
    detail.Status = 'Complete';
    detail.HiddenToUser = false;
    if (currentUser?.ID) detail.UserID = currentUser.ID;

    if (!(await detail.Save())) {
        const errorMessage = detail.LatestResult?.CompleteMessage ?? 'unknown error';
        console.warn('[agents] detail save failed:', errorMessage);
        return { Entity: null, ErrorMessage: errorMessage };
    }
    return { Entity: detail };
}

/**
 * @deprecated Use `ConversationsRuntime.Instance.Streaming`, `ConversationTail`, and
 * `ConversationLiveness` (via `UseConversationStreaming`) instead of polling status rows.
 * Retained temporarily for legacy integration tests.
 */
export async function GetConversationDetailStatus(detailId: string, contextUser?: UserInfo): Promise<string | null> {
    const rv = new RunView();
    const result = await rv.RunView<{ ID: string; Status: string }>(
        {
            EntityName: 'MJ: Conversation Details',
            ExtraFilter: `ID='${detailId}'`,
            Fields: ['ID', 'Status'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!result.Success || !result.Results || result.Results.length === 0) return null;
    return result.Results[0].Status ?? null;
}

/**
 * Create a new conversation and return its entity. Used by the
 * "new conversation" flow before sending the first message.
 */
export async function CreateConversation(
    name: string,
    contextUser?: UserInfo,
): Promise<{ id: string } | null> {
    const md = new Metadata();  // global-provider-ok: single-provider mobile client (one MJAPI connection via useMJ()); no per-provider threading
    const currentUser = contextUser ?? md.CurrentUser;
    const conv = await md.GetEntityObject<MJConversationEntity>('MJ: Conversations', currentUser);
    conv.NewRecord();
    conv.Name = name || 'New conversation';
    if (currentUser?.ID) conv.UserID = currentUser.ID;
    conv.TypeID =
        ConversationEngine.Instance.ResolveConversationTypeID(CONVERSATION_TYPE_CODES.CHAT) ??
        BUILT_IN_CONVERSATION_TYPE_IDS.CHAT;
    conv.IsArchived = false;
    conv.Status = 'Available';
    // Default Environment (matches the EnvironmentID column default in the schema).
    conv.EnvironmentID = DEFAULT_ENVIRONMENT_ID;
    const saved = await conv.Save();
    if (!saved) return null;
    return { id: conv.ID };
}
