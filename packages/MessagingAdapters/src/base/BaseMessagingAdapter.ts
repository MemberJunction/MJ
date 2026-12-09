/**
 * @module @memberjunction/messaging-adapters
 * @description Abstract base class for messaging platform adapters.
 *
 * Handles the common flow: receive message -> resolve user -> fetch thread history
 * -> run agent -> stream updates -> send final response.
 *
 * Platform subclasses (Slack, Teams) implement the abstract methods for
 * platform-specific operations like sending messages and fetching threads.
 */

import { AgentRunner, ResolveHandoffTarget, ResolveOrCreateHomeConversation } from '@memberjunction/ai-agents';
import { ChatMessage, parseBase64DataUrl } from '@memberjunction/ai';
import {
    AgentUserPolicyEngine,
    COMMUNICATION_BASE_MESSAGE_TYPE_IDS,
    ExecuteAgentParams,
    ExecuteAgentResult,
    FileOutputRef,
    LoadAndResolveEffectiveChannelPolicy,
    MAX_HANDOFF_HOPS,
    MJAIAgentEntityExtended,
} from '@memberjunction/ai-core-plus';
import { Metadata, RunView, UserInfo, LogError, LogStatus } from '@memberjunction/core';
import { BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS, MJArtifactEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    MessagingAdapterSettings,
    IncomingMessage,
    FormattedResponse,
    AgentIdentity,
    AgentResponseMetadata,
} from './types.js';

/**
 * Result from `runAgentWithStreaming`, wrapping the ExecuteAgentResult with
 * conversation/artifact metadata from `RunAgentInConversation`.
 */
interface ConversationAgentResult {
    /** The agent execution result. */
    result: ExecuteAgentResult;
    /** The platform message ID of the streaming/progress message, if one was sent. */
    progressMessageId?: string | null;
    /** The MJ Conversation Artifact ID, if one was created. */
    artifactId?: string;
    /** The MJ Conversation ID for this interaction. */
    conversationId?: string;
    /** The MJ Conversation Detail ID for the agent's response row, if created. */
    agentResponseDetailId?: string;
    /** The execution parameters used for the initial agent run. */
    params: ExecuteAgentParams;
}

/**
 * A binary output to deliver as a platform file: either a generated `MediaOutput` or a file the
 * agent inlined as a `data:` URI. `fileName`, when present, wins over any derived name.
 *
 * Deliberately not `Pick<MediaOutput, ...>`: `MediaOutput.modality` is `MediaModality`
 * (`'Image' | 'Audio' | 'Video'`), and a file attachment is none of those.
 */
export interface UploadableFile {
    modality?: string;
    mimeType?: string;
    /** Base64-encoded bytes. */
    data?: string;
    label?: string;
    /** Preferred name; when absent the adapter derives one from `label` and the MIME type. */
    fileName?: string;
}

/**
 * Abstract base class for messaging platform adapters.
 *
 * Handles the common orchestration flow that is shared across all messaging
 * platforms (Slack, Teams, Discord, etc.):
 *
 * 1. Receive an incoming message
 * 2. Determine if the bot should respond (DM, @mention, etc.)
 * 3. Resolve the platform user to an MJ UserInfo
 * 4. Show a typing/thinking indicator
 * 5. Fetch thread history for conversation context
 * 6. Route to the correct agent (default or @mentioned)
 * 7. Run the agent via `AgentRunner.RunAgent()` with streaming
 * 8. Send progressive streaming updates to the platform
 * 9. Send the final formatted response
 *
 * Platform subclasses implement the abstract methods for platform-specific
 * operations (sending messages, fetching threads, formatting responses).
 *
 * This class is NOT a `BaseServerExtension` itself — the platform-specific
 * Extension classes (e.g., `SlackMessagingExtension`) own the Express route
 * registration and delegate message handling to their adapter instance.
 *
 * ## Multi-Agent Routing
 *
 * Users can @mention different agents in different messages within the same
 * thread. Each message routes to exactly one agent. If multiple agents are
 * mentioned in a single message, the first one is used and a note is included
 * in the response.
 *
 * ## Multi-Word Agent Names
 *
 * Agent names can be multi-word (e.g., "Research Agent"). At initialization,
 * all active agents are loaded from the database. When parsing @mentions,
 * known agent names are matched longest-first to avoid prefix collisions.
 *
 * ## User Identity Mapping
 *
 * The adapter resolves the platform user's email to an MJ `UserInfo` record.
 * This gives proper per-user permission scoping without a separate auth flow.
 * Falls back to the configured service account email if no MJ user matches.
 */
export abstract class BaseMessagingAdapter {
    /**
     * Optional per-platform file upload. Implemented by adapters whose platform can accept file
     * uploads (see `SlackAdapter.uploadMediaOutputs`); absent elsewhere, in which case binary
     * output is simply not delivered as files.
     */
    protected uploadMediaOutputs?(message: IncomingMessage, files: readonly UploadableFile[]): Promise<void>;

    /** Extension settings from `mj.config.cjs`. */
    protected settings: MessagingAdapterSettings;

    /** Fallback context user (service account) loaded from config email. */
    protected fallbackContextUser: UserInfo | null = null;

    /** Default agent loaded from config DefaultAgentName. */
    protected defaultAgent: MJAIAgentEntityExtended | null = null;

    /** All active agents, loaded at init for multi-word name matching. Sorted longest-name-first. */
    protected availableAgents: MJAIAgentEntityExtended[] = [];

    /**
     * Maps platform thread IDs to MJ Conversation IDs.
     * Ensures all messages in the same Slack/Teams thread share a single MJ Conversation,
     * preserving context across follow-up messages.
     *
     * Entries are evicted after 24 hours to prevent unbounded growth on long-running servers.
     */
    private threadConversationMap = new Map<string, { conversationId: string; timestamp: number }>();

    /** Max age for thread→conversation mappings (24 hours). */
    private static readonly THREAD_MAP_TTL_MS = 24 * 60 * 60 * 1000;

    /** Max entries in the thread map before forced eviction of oldest entries. */
    private static readonly THREAD_MAP_MAX_SIZE = 10_000;

    /**
     * Per-thread execution chain. Messages on one platform thread are handled one at a time, in
     * arrival order, so a rapid burst cannot race: the first message creates the MJ Conversation
     * and stores its id before the second message looks it up, and the per-thread streaming
     * indicator is never clobbered by a parallel turn.
     */
    private inFlightThreadPromises = new Map<string, Promise<void>>();

    constructor(settings: MessagingAdapterSettings) {
        this.settings = settings;
    }

    /**
     * Initialize the adapter: resolve the fallback context user, load the default
     * MJ agent (using the fallback user as contextUser), load all available agents,
     * then run platform init.
     * Must be called before handling any messages.
     *
     * @throws Error if the configured agent or fallback user cannot be found.
     */
    public async Initialize(): Promise<void> {
        await this.loadFallbackContextUser();
        await this.loadDefaultAgent();
        await this.loadAvailableAgents();
        await this.onInitialize();
        LogStatus(`Messaging adapter initialized: agent='${this.defaultAgent?.Name}', fallbackUser='${this.settings.ContextUserEmail}', availableAgents=${this.availableAgents.length}`);
    }

    /**
     * Main entry point: handle an incoming message from the platform.
     *
     * Orchestrates the full flow from message receipt to response delivery.
     * Errors are caught and reported as user-facing error messages — this
     * method never throws.
     *
     * @param message - Normalized incoming message from the platform adapter.
     */
    public async HandleMessage(message: IncomingMessage): Promise<void> {
        // 1. Should we respond to this message?
        if (!this.shouldRespond(message)) {
            return;
        }

        // Serialize messages on the same thread behind an in-flight promise so rapid
        // multi-message bursts in one thread reuse the same MJ Conversation in order.
        const threadKey = this.getThreadKey(message);
        const previous = this.inFlightThreadPromises.get(threadKey) ?? Promise.resolve();
        const current = previous
            .catch(() => {
                // Earlier turn errors are already handled; never block subsequent turns in the thread.
            })
            .then(() => this.handleMessageForThread(message));

        this.inFlightThreadPromises.set(threadKey, current);
        try {
            await current;
        } finally {
            if (this.inFlightThreadPromises.get(threadKey) === current) {
                this.inFlightThreadPromises.delete(threadKey);
            }
        }
    }

    /**
     * Executes the full message handling pipeline for a single turn once its per-thread
     * serialization slot has been acquired.
     */
    private async handleMessageForThread(message: IncomingMessage): Promise<void> {
        // 2. Resolve the MJ user for this platform sender
        const contextUser = await this.resolveContextUser(message);

        // 3. Fetch thread history (needed for the multi-bot gate below, agent resolution, and
        //    conversation context). Deliberately BEFORE the typing indicator: the gate may
        //    decline silently, and an indicator followed by silence reads as a hung bot.
        const threadHistory = await this.safeGetThreadHistory(message);

        // 4. Multi-bot thread gate. A thread reply needs no mention to reach a bot, so on a
        //    platform that broadcasts channel messages to every installed app (Slack), ONE
        //    reply reached every bot and each answered — N replies to one message once more
        //    than one agent had its own app. A bot may answer an un-mentioned thread reply
        //    only when it is already party to that thread (it posted in it).
        if (message.ThreadID && threadHistory.length > 0 && !this.respondsToUnaddressedThreadReplies()) {
            const botUserId = this.getBotUserId();
            const addressed = message.IsBotMention === true
                || (!!botUserId && typeof message.Text === 'string' && message.Text.includes(botUserId));
            const inThread = threadHistory.some((m) => this.isSelf(m.SenderID));
            if (!addressed && !inThread) {
                LogStatus(
                    `${this.PlatformName}: not answering thread ${message.ThreadID} — this bot was not ` +
                    `addressed and has not posted in it (multi-bot thread gate)`
                );
                return;
            }
        }

        // 5. Show typing indicator
        if (this.settings.ShowTypingIndicator !== false) {
            await this.safeShowTypingIndicator(message);
        }

        // 6. Determine which agent to use (uses thread history for agent affinity)
        const { agent, multiAgentNote } = await this.resolveAgent(message, contextUser, threadHistory);

        // 6b. Enforce normalized MJ: AI Agent User Policy Communication Channels for Messaging (§6.3)
        const messagingPolicyDenial = await this.checkMessagingChannelPolicy(agent, contextUser);
        if (messagingPolicyDenial) {
            const denialResponse = await this.formatResponse(null, agent, messagingPolicyDenial);
            await this.sendFinalMessage(message, denialResponse);
            return;
        }

        // 7. Build conversation messages from thread history
        const conversationMessages = this.buildConversationMessages(threadHistory, message);

        // 8. Run the agent with streaming
        await this.executeAgentAndRespond(message, agent, contextUser, conversationMessages, multiAgentNote);
    }

    /**
     * Get the list of available agent names, sorted longest-first.
     * Useful for subclasses implementing multi-word agent name matching.
     */
    public get AvailableAgentNames(): string[] {
        return this.availableAgents.map(a => a.Name ?? '').filter(Boolean);
    }

    // ─── Abstract methods (platform-specific) ─────────────────────────

    /**
     * Platform-specific initialization (e.g., fetch bot user ID, open WebSocket).
     * Called at the end of `Initialize()`.
     */
    protected abstract onInitialize(): Promise<void>;

    /**
     * Show a typing/thinking indicator in the channel.
     * Some platforms (Teams) have explicit typing APIs; others (Slack) use a
     * first streaming message as the "thinking" indicator.
     *
     * @param message - The incoming message triggering the indicator.
     * @param agent - The agent that will respond (for per-agent identity).
     */
    protected abstract showTypingIndicator(message: IncomingMessage, agent?: MJAIAgentEntityExtended): Promise<void>;

    /**
     * Fetch the thread history for the given message from the platform API.
     *
     * @param channelId - Channel/conversation ID.
     * @param threadId - Thread/reply chain ID.
     * @returns Array of messages in the thread, oldest first.
     */
    protected abstract fetchThreadHistory(channelId: string, threadId: string): Promise<IncomingMessage[]>;

    /**
     * Send or update a streaming progress message. Returns the message ID.
     *
     * If `existingMessageId` is `null`, posts a new message.
     * If `existingMessageId` is provided, updates the existing message in place.
     *
     * @param originalMessage - The message being responded to.
     * @param currentContent - Accumulated streamed content so far.
     * @param existingMessageId - ID of an existing progress message to update, or `null`.
     * @param agent - The agent generating the response (for per-agent identity).
     * @returns The message ID of the progress message (new or existing).
     */
    protected abstract sendOrUpdateStreamingMessage(
        originalMessage: IncomingMessage,
        currentContent: string,
        existingMessageId: string | null,
        agent?: MJAIAgentEntityExtended
    ): Promise<string>;

    /**
     * Send the final formatted response as a new message in the thread.
     */
    protected abstract sendFinalMessage(originalMessage: IncomingMessage, response: FormattedResponse): Promise<void>;

    /**
     * Update an existing streaming message with the final formatted response.
     */
    protected abstract updateFinalMessage(
        originalMessage: IncomingMessage,
        messageId: string,
        response: FormattedResponse
    ): Promise<void>;

    /**
     * Convert an agent execution result to the platform's rich format.
     *
     * @param result - The full agent execution result.
     * @param agent - The agent that produced the result.
     * @param responseText - Extracted human-readable response text.
     * @param metadata - Optional metadata about the conversation/artifact for deep linking.
     */
    protected abstract formatResponse(
        result: ExecuteAgentResult | null,
        agent: MJAIAgentEntityExtended,
        responseText: string,
        metadata?: AgentResponseMetadata
    ): Promise<FormattedResponse>;

    /**
     * Human-readable platform name (e.g., "Slack", "Teams") used in conversation names
     * and log messages. Subclasses must return their platform identifier.
     */
    protected abstract get PlatformName(): string;

    /**
     * Get the bot's own user ID on this platform (to identify bot messages in thread history).
     */
    protected abstract getBotUserId(): string;

    /**
     * Is this artifact meant for the user, rather than internal system state?
     *
     * Fails OPEN: an unreadable artifact keeps its link, since losing a working link on a
     * transient read failure is worse than the rare case of surfacing an internal one.
     */
    protected async isUserVisibleArtifact(artifactId: string, contextUser: UserInfo): Promise<boolean> {
        try {
            const res = await new RunView().RunView<{ Visibility?: MJArtifactEntity['Visibility'] }>(
                {
                    EntityName: 'MJ: Artifacts',
                    ExtraFilter: `ID = '${EscapeSQLString(artifactId)}'`,
                    Fields: ['ID', 'Visibility'],
                    ResultType: 'simple',
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                },
                contextUser
            );
            const visibility = res.Success ? res.Results?.[0]?.Visibility : undefined;
            if (visibility === 'System Only') {
                LogStatus(`Not linking artifact ${artifactId}: it is marked System Only`);
                return false;
            }
            return true;
        } catch (error) {
            LogError(`Could not read artifact ${artifactId} visibility; linking it anyway:`, undefined, error);
            return true;
        }
    }

    /**
     * Was this message posted by THIS bot?
     *
     * Not a bare `=== getBotUserId()`. A platform may publish more than one identifier for the
     * same bot and return a different one depending on how the message was posted — on Slack a
     * post carrying a `username`/`icon_url` override comes back with a `bot_id` and NO `user`,
     * and this adapter sets that override on every agent reply so the agent answers under its own
     * name. Platforms with that split override this; the default is a single-identifier compare.
     */
    protected isSelf(senderId: string | null | undefined): boolean {
        const botUserId = this.getBotUserId();
        return !!senderId && !!botUserId && senderId === botUserId;
    }

    /**
     * Was this history message written by ANY bot (not just this one)?
     *
     * Thread affinity and conversation context must both ignore other bots' messages: an agent's
     * reply names itself in prose, which the mention matcher would read as a user request, and as
     * a 'user' turn it feeds one agent's self-description into another's context.
     *
     * The default is `false` because the marker is platform-specific — see `SlackAdapter`, which
     * reads the Events API's `bot_id`/`bot_profile`/`bot_message` fields.
     */
    protected isBotAuthored(_message: IncomingMessage): boolean {
        return false;
    }

    /**
     * May this bot answer a thread reply that did not address it?
     *
     * `false` (the default) enables the multi-bot thread gate in {@link HandleMessage}: with one
     * app per agent, an un-mentioned thread reply would otherwise be answered by every bot in the
     * channel. Platforms that route a message only to its addressee — Teams, where a channel
     * message reaches a bot solely via an @mention — should return `true`, as the gate is both
     * unnecessary and would suppress legitimate replies there.
     */
    protected respondsToUnaddressedThreadReplies(): boolean {
        return false;
    }

    /**
     * Strip the bot @mention from the message text so the agent sees clean input.
     */
    protected abstract stripBotMention(text: string): string;

    /**
     * Look up the email address for a platform user ID.
     * Used for mapping platform identity to MJ user.
     *
     * @param platformUserId - Platform-specific user ID.
     * @returns Email address, or `null` if not available.
     */
    protected abstract lookupUserEmail(platformUserId: string): Promise<string | null>;

    // ─── Protected helper methods ─────────────────────────────────────

    /**
     * Build an `AgentIdentity` from an agent entity.
     * Only includes `IconURL` if it's a valid HTTPS URL.
     */
    protected buildAgentIdentity(agent: MJAIAgentEntityExtended): AgentIdentity {
        const identity: AgentIdentity = { Name: agent.Name ?? 'Agent' };
        const logoURL = agent.LogoURL;
        if (logoURL && typeof logoURL === 'string' && logoURL.startsWith('https://')) {
            identity.IconURL = logoURL;
        }
        return identity;
    }

    /**
     * Match agent names mentioned in the message text against known agents.
     *
     * Strips the bot's platform mention, then checks for known agent names
     * preceded by `@` (case-insensitive). Names are checked longest-first
     * to avoid prefix collisions (e.g., "Research Agent" before "Research").
     *
     * @param text - The raw message text.
     * @returns Array of matched agent names.
     */
    protected matchAgentMentions(text: string): string[] {
        const cleanText = this.stripBotMention(text);

        // Pass 1: Exact full-name match with @ prefix (longest-first)
        const exactMatched = this.matchExactAgentNames(cleanText);
        if (exactMatched.length > 0) return exactMatched;

        // Pass 2: First-word prefix match with @ prefix — "@Codesmith" matches "Codesmith Agent"
        const prefixMatched = this.matchPrefixAgentNames(cleanText);
        if (prefixMatched.length > 0) return prefixMatched;

        // Pass 3: Bare name match (no @ required) — handles "@Bot marketing agent help"
        // where the @ was consumed by the bot mention. Only matches at the start of
        // the message to avoid false positives in regular text.
        const bareMatched = this.matchBareAgentNames(cleanText);
        if (bareMatched.length > 0) return bareMatched;

        // Pass 4: Agent name anywhere in the message — handles "write a blog for me marketing agent"
        // where the agent name is at the end or middle. Only matches full agent names
        // with word boundaries, longest-first, to avoid false positives.
        const anywhereMatched = this.matchAnywhereAgentNames(cleanText);
        if (anywhereMatched.length > 0) return anywhereMatched;

        return [];
    }

    /**
     * Match @mentions against full agent names (exact match, case-insensitive).
     */
    private matchExactAgentNames(text: string): string[] {
        const matched: string[] = [];
        for (const agent of this.availableAgents) {
            const agentName = agent.Name;
            if (!agentName) continue;
            const pattern = new RegExp(`@${this.escapeRegex(agentName)}(?:\\b|$)`, 'i');
            if (pattern.test(text)) {
                matched.push(agentName);
            }
        }
        return matched;
    }

    /**
     * Match @mentions by first-word prefix — e.g., "@Codesmith" matches agent "Codesmith Agent".
     *
     * Extracts all `@word` tokens from the text and checks if any agent name starts with
     * that word. Only matches if exactly one agent matches to avoid ambiguity.
     */
    private matchPrefixAgentNames(text: string): string[] {
        // Extract @word tokens (single words after @)
        const mentionPattern = /@(\w+)/gi;
        const mentions: string[] = [];
        let match: RegExpExecArray | null;
        while ((match = mentionPattern.exec(text)) !== null) {
            mentions.push(match[1]);
        }

        const matched: string[] = [];
        for (const mention of mentions) {
            const candidates = this.availableAgents.filter(
                a => a.Name != null && a.Name.toLowerCase().startsWith(mention.toLowerCase())
            );
            // Only accept unambiguous prefix matches
            if (candidates.length === 1 && candidates[0].Name) {
                matched.push(candidates[0].Name);
            }
        }
        return matched;
    }

    /**
     * Match agent names at the start of the message without an @ prefix.
     *
     * Handles the common Slack pattern where the user types `@Bot Marketing Agent help me`
     * — the `@Bot` becomes `<@U123>` and gets stripped, leaving `Marketing Agent help me`.
     * We check if the cleaned text starts with a known agent name (case-insensitive,
     * longest-first to avoid prefix collisions).
     */
    private matchBareAgentNames(text: string): string[] {
        const trimmed = text.trim().toLowerCase();
        for (const agent of this.availableAgents) {
            const agentName = agent.Name;
            if (!agentName) continue;
            const lowerName = agentName.toLowerCase();
            // Must start with the agent name followed by a word boundary or end
            if (trimmed.startsWith(lowerName) &&
                (trimmed.length === lowerName.length || /\W/.test(trimmed[lowerName.length]))) {
                return [agentName];
            }
        }
        return [];
    }

    /**
     * Match agent names appearing anywhere in the message text.
     *
     * This is the lowest-priority matching pass. It handles cases like
     * "write a blog for me marketing agent" where the agent name is at the
     * end or middle of the message. Uses word boundary matching and checks
     * longest names first to avoid false positives.
     *
     * Only returns a match if exactly one agent is found, to avoid ambiguity.
     */
    private matchAnywhereAgentNames(text: string): string[] {
        const lowerText = text.trim().toLowerCase();
        const matched: string[] = [];
        for (const agent of this.availableAgents) {
            const agentName = agent.Name;
            if (!agentName || agentName.length < 3) continue; // Skip very short names
            const lowerName = agentName.toLowerCase();
            // Check for the agent name with word boundaries on both sides
            const pattern = new RegExp(`(?:^|\\W)${this.escapeRegex(lowerName)}(?:\\W|$)`, 'i');
            if (pattern.test(lowerText)) {
                matched.push(agentName);
                // For anywhere matching, only accept unambiguous results
                // If we find more than one agent, it's ambiguous — skip
                if (matched.length > 1) return [];
            }
        }
        return matched;
    }

    /**
     * Determine whether the bot should respond to this message.
     *
     * Responds to:
     * - Direct messages (DMs)
     * - Explicit @mentions (`app_mention` events)
     * - Thread replies (any reply in a thread the bot is participating in)
     *
     * Thread replies are included because the bot only has threads it started
     * (via slash commands or @mention responses), so a reply in such a thread
     * is implicitly directed at the bot.
     *
     * Subclasses can override for platform-specific logic.
     */
    protected shouldRespond(message: IncomingMessage): boolean {
        return message.IsDirectMessage || message.IsBotMention || message.ThreadID != null;
    }

    /**
     * Resolve the MJ user for the platform sender.
     *
     * Flow:
     * 1. If IncomingMessage has SenderEmail, look up in UserCache
     * 2. If not, call `lookupUserEmail()` (platform API) then look up
     * 3. Fall back to the configured service account
     */
    protected async resolveContextUser(message: IncomingMessage): Promise<UserInfo> {
        let email: string | undefined = message.SenderEmail;

        if (!email) {
            try {
                email = await this.lookupUserEmail(message.SenderID) ?? undefined;
            } catch (error) {
                LogError('Failed to look up user email from platform:', undefined, error);
            }
        }

        if (email) {
            // UserCache.Instance, never `new UserCache()`: UserCache extends BaseSingleton, whose
            // constructor RETURNS the existing shared instance — and then the subclass field
            // initializer (`_users = []`) runs against that returned instance. So `new` both
            // EMPTIES the process-wide user cache and reads back an empty list: the lookup below
            // could never succeed, and the whole server lost its user cache until the next
            // auto-refresh tick.
            const userCache = UserCache.Instance;
            const mjUser = userCache.Users.find(
                (u: UserInfo) => u.Email?.toLowerCase() === email!.toLowerCase()
            );
            if (mjUser) {
                return mjUser;
            }
        }

        // Fall back to service account
        return this.fallbackContextUser!;
    }

    /**
     * Resolve which agent to use for this message.
     *
     * Priority:
     * 1. Explicit @mention in the current message
     * 2. Thread affinity — if this is a reply in a thread, use the same agent
     *    that was originally @mentioned in the thread's first message
     * 3. Fall back to the default agent from config
     *
     * If the mentioned agent is not found, responds with available agents.
     */
    protected async resolveAgent(
        message: IncomingMessage,
        contextUser: UserInfo,
        threadHistory: IncomingMessage[] = []
    ): Promise<{ agent: MJAIAgentEntityExtended; multiAgentNote: string | null }> {
        const mentionedNames = message.MentionedAgentNames ?? [];

        if (mentionedNames.length === 0) {
            // No explicit @mention — check thread affinity
            const threadAgent = this.resolveThreadAgent(threadHistory);
            if (threadAgent) {
                return { agent: threadAgent, multiAgentNote: null };
            }
            return { agent: this.defaultAgent!, multiAgentNote: null };
        }

        // Look up the first mentioned agent from the cached list
        const firstAgentName = mentionedNames[0];
        const matchedAgent = this.availableAgents.find(
            a => a.Name != null && a.Name.toLowerCase() === firstAgentName.toLowerCase()
        );

        if (matchedAgent) {
            let multiAgentNote: string | null = null;
            const name = matchedAgent.Name ?? 'Agent';

            if (mentionedNames.length > 1) {
                multiAgentNote = `_Note: Only one agent can be addressed per message. Routing to **${name}**. Other mentioned agents (${mentionedNames.slice(1).join(', ')}) were not invoked._`;
            }

            return { agent: matchedAgent, multiAgentNote };
        }

        // Agent not found by name — fall back to default with helpful message
        const agentNames = this.availableAgents.map(a => a.Name ?? '').filter(Boolean).join(', ');
        LogStatus(`Agent '${firstAgentName}' not found, using default agent. Available: ${agentNames}`);

        const defaultName = this.defaultAgent!.Name ?? 'default agent';
        const helpNote = agentNames
            ? `_I couldn't find an agent named "${firstAgentName}". Available agents: ${agentNames}. Routing to **${defaultName}**._`
            : null;

        return { agent: this.defaultAgent!, multiAgentNote: helpNote };
    }

    /**
     * Look through the thread history to find the agent that was originally invoked.
     *
     * Checks the first user message in the thread for @agent mentions. This provides
     * thread affinity — follow-up messages in a thread continue with the same agent
     * without requiring the user to @mention it again, matching MJ Explorer behavior.
     *
     * @returns The agent from the thread's first message, or `null` if none found.
     */
    private resolveThreadAgent(threadHistory: IncomingMessage[]): MJAIAgentEntityExtended | null {
        if (threadHistory.length === 0) return null;

        // Walk through thread messages (oldest first) looking for user messages with agent mentions
        for (const msg of threadHistory) {
            // Skip bot messages — this bot's own, AND any other bot's. Another agent's reply
            // names that agent in its own prose ("I'm Sage, ..."), which the mention matcher
            // below reads as a user asking for it, letting one bot steal a thread that belongs
            // to another. Only humans establish thread affinity.
            if (this.isSelf(msg.SenderID) || this.isBotAuthored(msg)) continue;

            // Check for agent mentions in this message
            const mentions = msg.MentionedAgentNames ?? this.matchAgentMentions(msg.Text);
            if (mentions.length > 0) {
                const matched = this.availableAgents.find(
                    a => a.Name != null && a.Name.toLowerCase() === mentions[0].toLowerCase()
                );
                if (matched) {
                    LogStatus(`Thread affinity: routing to '${matched.Name}' (mentioned in thread message ${msg.MessageID})`);
                    return matched;
                }
            }
        }

        return null;
    }

    /**
     * Execute the agent and send the response, with streaming support.
     * Handles handoffs automatically via `AgentRunner.FollowHandoffs`, and falls back to
     * `detectDelegation` / `handleDelegation` when an older agent emits `payload.invokeAgent`
     * or delegation prose without returning `NextStep: 'Handoff'`.
     */
    /**
     * Get the thread key for conversation mapping.
     * Uses ThreadID if in a thread, otherwise MessageID (for thread-root messages).
     */
    private getThreadKey(message: IncomingMessage): string {
        return `${message.ChannelID}:${message.ThreadID ?? message.MessageID}`;
    }

    private async executeAgentAndRespond(
        message: IncomingMessage,
        agent: MJAIAgentEntityExtended,
        contextUser: UserInfo,
        conversationMessages: ChatMessage[],
        multiAgentNote: string | null
    ): Promise<void> {
        // Master Plan §6.2: route mapped users' messaging turns (Slack, Teams, etc.) into
        // their durable home conversation instead of relying on the ephemeral in-memory thread map.
        // Fall back to the thread map for unmapped fallback-service-account turns or if resolution fails.
        const threadKey = this.getThreadKey(message);
        const existingConversationId = await this.resolveConversationIdForMessage(
            threadKey,
            agent,
            contextUser
        );

        let agentResult: ConversationAgentResult;
        try {
            agentResult = await this.runAgentWithStreaming(
                message, agent, contextUser, conversationMessages, existingConversationId
            );
        } catch (error) {
            // runAgentWithStreaming already sent an error message to the user
            LogError('executeAgentAndRespond caught error from runAgentWithStreaming:', undefined, error);
            return;
        }

        const { result, progressMessageId, artifactId, conversationId } = agentResult;

        // Store the conversation ID for future messages in this thread
        if (conversationId) {
            this.setThreadConversationId(threadKey, conversationId);
        }

        // First-class Handoff step: follow the handoff chain via AgentRunner.FollowHandoffs
        if (result.handoff && !this.settings.DisableDelegation) {
            const runner = new AgentRunner();
            let activeProgressMessageId: string | null | undefined = progressMessageId;
            const updateInterval = this.settings.StreamingUpdateIntervalMs ?? 1000;

            const outcomes = await runner.FollowHandoffs({
                params: { ...agentResult.params, conversationMessages },
                sourceResult: result,
                conversationId: conversationId ?? '',
                sourceConversationDetailId: agentResult.agentResponseDetailId ?? '',
                createArtifacts: true,
                hooks: {
                    OnHopStart: async (hopInfo, source) => {
                        const sourceName = hopInfo.sourceAgent.Name ?? 'Agent';
                        const targetName = hopInfo.targetAgent.Name ?? 'Agent';
                        const presetDisplay = hopInfo.preset
                            ? (hopInfo.preset.DisplayName || hopInfo.preset.Name)
                            : null;
                        const presetSuffix = presetDisplay ? ` (${presetDisplay})` : '';
                        const transferLine = `${sourceName} transferred you to **${targetName}**${presetSuffix}`;
                        const sourceMessage = source.agentResult.agentRun?.Message?.trim();
                        const transferBody = sourceMessage && !this.looksLikeJSON(sourceMessage)
                            ? `${sourceMessage}\n\n${transferLine}`
                            : transferLine;
                        const fullTransferNote = hopInfo.hopIndex === 0 && multiAgentNote
                            ? `${multiAgentNote}\n\n${transferBody}`
                            : transferBody;

                        const formattedTransfer = await this.formatResponse(
                            source.agentResult,
                            hopInfo.sourceAgent,
                            fullTransferNote,
                            { ConversationId: conversationId }
                        );
                        if (activeProgressMessageId) {
                            await this.updateFinalMessage(message, activeProgressMessageId, formattedTransfer);
                        } else {
                            await this.sendFinalMessage(message, formattedTransfer);
                        }

                        const thinkingText = `_${targetName} is thinking..._`;
                        let hopProgressMessageId: string | null = await this.sendOrUpdateStreamingMessage(
                            message,
                            thinkingText,
                            null,
                            hopInfo.targetAgent
                        );
                        activeProgressMessageId = hopProgressMessageId;
                        let hopStreamBuffer = '';
                        let hopLastUpdateTime = Date.now();

                        return {
                            onProgress: (progress) => {
                                if (progress.displayMode === 'historical') return;
                                const stepCount = (progress.metadata?.stepCount as number) ?? undefined;
                                const stepNumber = (progress.metadata?.stepNumber as number) ?? undefined;
                                const stepSuffix = stepNumber != null && stepCount != null
                                    ? ` (Step ${stepNumber} of ${stepCount})`
                                    : '';
                                const progressLabel = `_${progress.message}${stepSuffix}_`;
                                if (!hopStreamBuffer) {
                                    const now = Date.now();
                                    if (now - hopLastUpdateTime >= updateInterval) {
                                        hopLastUpdateTime = now;
                                        this.sendOrUpdateStreamingMessage(
                                            message, progressLabel, hopProgressMessageId, hopInfo.targetAgent
                                        ).then(msgId => {
                                            hopProgressMessageId = msgId;
                                            activeProgressMessageId = msgId;
                                        }).catch((err) => {
                                            LogError('Progress update failed:', undefined, err);
                                        });
                                    }
                                }
                            },
                            onStreaming: (chunk) => {
                                hopStreamBuffer += chunk.content;
                                const now = Date.now();
                                if (now - hopLastUpdateTime >= updateInterval) {
                                    hopLastUpdateTime = now;
                                    this.sendOrUpdateStreamingMessage(
                                        message, hopStreamBuffer, hopProgressMessageId, hopInfo.targetAgent
                                    ).then(msgId => {
                                        hopProgressMessageId = msgId;
                                        activeProgressMessageId = msgId;
                                    }).catch((err) => {
                                        LogError('Streaming update failed:', undefined, err);
                                    });
                                }
                            },
                        };
                    },
                    OnHopEnd: async (hopInfo, outcome) => {
                        if (outcome.agentResult?.handoff) {
                            // Another hop is requested; defer finalizing activeProgressMessageId
                            // until the next hop starts (or is refused after the loop).
                            return;
                        }
                        if (outcome.agentResult) {
                            const candidateArtifactId = outcome.artifactInfo?.artifactId;
                            const hopArtifactId = candidateArtifactId
                                && (await this.isUserVisibleArtifact(candidateArtifactId, contextUser))
                                ? candidateArtifactId
                                : undefined;
                            await this.sendAgentResult(
                                message,
                                hopInfo.targetAgent,
                                outcome.agentResult,
                                null,
                                { ArtifactId: hopArtifactId, ConversationId: conversationId },
                                activeProgressMessageId
                            );
                            activeProgressMessageId = null;
                        } else if (outcome.error) {
                            const errorMessage = "I'm sorry, I encountered an error processing your request. Please try again.";
                            const errorFormatted = await this.formatResponse(
                                null,
                                hopInfo.targetAgent,
                                errorMessage,
                                { ConversationId: conversationId }
                            );
                            if (activeProgressMessageId) {
                                await this.updateFinalMessage(message, activeProgressMessageId, errorFormatted);
                            } else {
                                await this.sendFinalMessage(message, errorFormatted);
                            }
                            activeProgressMessageId = null;
                        }
                    },
                },
            });

            if (outcomes.length === 0) {
                // Hop 0 target was refused before OnHopStart ran; deliver the source result.
                const metadata: AgentResponseMetadata = { ArtifactId: artifactId, ConversationId: conversationId };
                await this.sendAgentResult(message, agent, result, multiAgentNote, metadata, activeProgressMessageId);
            } else if (activeProgressMessageId != null) {
                // A subsequent hop requested another handoff that was refused before OnHopStart ran;
                // finalize the last target's open streaming message.
                const lastOutcome = outcomes[outcomes.length - 1];
                if (lastOutcome.agentResult) {
                    const candidateArtifactId = lastOutcome.artifactInfo?.artifactId;
                    const hopArtifactId = candidateArtifactId
                        && (await this.isUserVisibleArtifact(candidateArtifactId, contextUser))
                        ? candidateArtifactId
                        : undefined;
                    await this.sendAgentResult(
                        message,
                        lastOutcome.targetAgent,
                        lastOutcome.agentResult,
                        null,
                        { ArtifactId: hopArtifactId, ConversationId: conversationId },
                        activeProgressMessageId
                    );
                }
            }
            return;
        }

        // Fallback for non-Handoff agents: payload.invokeAgent or delegation prose indicates a handoff
        const delegationTarget = this.detectDelegation(result);
        if (delegationTarget) {
            await this.handleDelegation(
                message, agent, result, delegationTarget,
                contextUser, conversationMessages, multiAgentNote,
                0, conversationId
            );
            return;
        }

        // Log diagnostic info when no delegation detected (helps debug routing issues)
        if (result.success && result.agentRun?.FinalStep === 'Success') {
            const payloadKeys = result.payload != null && typeof result.payload === 'object'
                ? Object.keys(result.payload as Record<string, unknown>).join(', ')
                : '(no payload)';
            LogStatus(`No delegation detected. Agent='${agent.Name}', FinalStep='${result.agentRun.FinalStep}', payloadKeys=[${payloadKeys}]`);
        }

        // No delegation — send the result directly
        const metadata: AgentResponseMetadata = { ArtifactId: artifactId, ConversationId: conversationId };
        await this.sendAgentResult(message, agent, result, multiAgentNote, metadata, progressMessageId);
    }

    /**
     * Run an agent within a conversation context, with streaming progress updates.
     *
     * Uses `AgentRunner.RunAgentInConversation()` so that:
     * - An MJ Conversation is created (or reused) for the interaction
     * - Artifacts are automatically created from the agent's payload
     * - The artifact ID is returned for deep-linking into MJ Explorer
     *
     * @returns The agent result plus conversation/artifact metadata.
     */
    private async runAgentWithStreaming(
        message: IncomingMessage,
        agent: MJAIAgentEntityExtended,
        contextUser: UserInfo,
        conversationMessages: ChatMessage[],
        conversationId?: string
    ): Promise<ConversationAgentResult> {
        const runner = new AgentRunner();
        let streamBuffer = '';
        let lastUpdateTime = 0;
        const updateInterval = this.settings.StreamingUpdateIntervalMs ?? 1000;
        const agentName = agent.Name ?? 'Agent';

        // Send initial "thinking" message with agent name
        const thinkingText = `_${agentName} is thinking..._`;
        let progressMessageId: string | null = await this.sendOrUpdateStreamingMessage(
            message, thinkingText, null, agent
        );
        lastUpdateTime = Date.now();

        const params: ExecuteAgentParams = {
            agent,
            conversationMessages: [...conversationMessages],
            contextUser,
            payload: {}, // Provide empty starting payload so loop agents can apply payloadChangeRequests
            handoffChain: this.settings.DisableDelegation ? undefined : [],
            onProgress: (progress) => {
                if (progress.displayMode === 'historical') return;

                const stepCount = (progress.metadata?.stepCount as number) ?? undefined;
                const stepNumber = (progress.metadata?.stepNumber as number) ?? undefined;
                const stepSuffix = stepNumber != null && stepCount != null
                    ? ` (Step ${stepNumber} of ${stepCount})`
                    : '';
                const progressLabel = `_${progress.message}${stepSuffix}_`;

                if (!streamBuffer) {
                    const now = Date.now();
                    if (now - lastUpdateTime >= updateInterval) {
                        lastUpdateTime = now;
                        this.sendOrUpdateStreamingMessage(
                            message, progressLabel, progressMessageId, agent
                        ).then(msgId => {
                            progressMessageId = msgId;
                        }).catch((err) => {
                            LogError('Progress update failed:', undefined, err);
                        });
                    }
                }
            },
            onStreaming: (chunk) => {
                streamBuffer += chunk.content;
                const now = Date.now();
                if (now - lastUpdateTime >= updateInterval) {
                    lastUpdateTime = now;
                    this.sendOrUpdateStreamingMessage(
                        message, streamBuffer, progressMessageId, agent
                    ).then(msgId => {
                        progressMessageId = msgId;
                    }).catch((err) => {
                        LogError('Streaming update failed:', undefined, err);
                    });
                }
            }
        };

        // Extract the user's message text (last user message in the conversation)
        const userMessageText = this.stripBotMention(message.Text);

        try {
            const sourceTypeId = this.resolvePlatformSourceTypeId();
            const conversationResult = await runner.RunAgentInConversation(params, {
                conversationId,
                userMessage: userMessageText,
                createArtifacts: true,
                conversationName: `${this.PlatformName}: ${userMessageText.substring(0, 80)}`,
                sourceTypeId,
            });

            // Only link an artifact the user is meant to see. MJ marks an artifact
            // `Visibility = 'System Only'` when the agent's ArtifactCreationMode says so — the
            // Explorer UI hides those, but the link we post does not, so a run whose payload was
            // internal state (a loop agent's scratch payload) offered "view the artifact" and
            // opened raw JSON. Checked on the artifact itself rather than the agent's mode,
            // because a System-Only agent can still produce a user-facing FILE artifact.
            const candidateArtifactId = conversationResult.artifactInfo?.artifactId;
            const artifactId = candidateArtifactId
                && (await this.isUserVisibleArtifact(candidateArtifactId, contextUser))
                ? candidateArtifactId
                : undefined;

            return {
                result: conversationResult.agentResult,
                progressMessageId,
                artifactId,
                conversationId: conversationResult.conversationId,
                agentResponseDetailId: conversationResult.agentResponseDetailId,
                params,
            };
        } catch (error) {
            LogError('Error running agent for messaging adapter:', undefined, error);
            // Send error message using the progress message if available
            const errorMessage = "I'm sorry, I encountered an error processing your request. Please try again.";
            const errorFormatted = await this.formatResponse(null, agent, errorMessage);
            if (progressMessageId) {
                await this.updateFinalMessage(message, progressMessageId, errorFormatted);
            } else {
                await this.sendFinalMessage(message, errorFormatted);
            }
            throw error;
        }
    }

    /**
     * Detect if an agent result contains a delegation request.
     *
     * Three detection strategies, tried in order:
     * 1. `payload.invokeAgent` — formal delegation field (same as MJ Explorer)
     * 2. `agentRun.FinalPayload` — serialized payload fallback (in case in-memory payload is empty)
     * 3. Message text pattern matching — detects "I'll have the {Agent Name}..." phrasing
     *    when the agent describes delegation intent without formally setting the payload
     *
     * @returns The target agent name, or null if no delegation.
     */
    /** Cached environment lookup — messaging adapters are long-lived and single-environment. */
    private cachedEnvironmentID: string | null = null;
    private async resolveEnvironmentID(contextUser: UserInfo): Promise<string | null> {
        if (this.cachedEnvironmentID) return this.cachedEnvironmentID;
        const res = await new RunView().RunView<{ ID: string }>(
            { EntityName: 'MJ: Environments', Fields: ['ID'], ResultType: 'simple', MaxRows: 1, SkipTotalRowCount: true },
            contextUser,
        );
        this.cachedEnvironmentID = res.Results?.[0]?.ID ?? null;
        if (!this.cachedEnvironmentID) {
            LogError('[BaseMessagingAdapter] Could not resolve an Environment; task graphs cannot be submitted.');
        }
        return this.cachedEnvironmentID;
    }

    protected detectDelegation(result: ExecuteAgentResult): string | null {
        // A bot pinned to one agent must not be delegated away from it. Checked before any
        // strategy runs, because Strategy 3 below reads the reply TEXT — so an orchestrator
        // agent describing its own routing role would hand the conversation to whichever agent
        // it happened to name, under this bot's identity and with no attribution.
        if (this.settings.DisableDelegation) return null;
        if (!result.success) return null;

        // Strategy 1: Check in-memory payload.invokeAgent (primary, matches MJ Explorer)
        const fromPayload = this.extractInvokeAgentFromPayload(result.payload);
        if (fromPayload) {
            LogStatus(`Delegation detected via payload.invokeAgent: '${fromPayload}'`);
            return fromPayload;
        }

        // Strategy 2: Check FinalPayload (serialized string on agentRun)
        const fromFinalPayload = this.extractInvokeAgentFromFinalPayload(result.agentRun);
        if (fromFinalPayload) {
            LogStatus(`Delegation detected via FinalPayload: '${fromFinalPayload}'`);
            return fromFinalPayload;
        }

        // Strategy 3: Detect delegation intent from message text
        // Handles cases where the agent says "I'll have the Marketing Agent..." without
        // setting payload.invokeAgent (common when conversation context is less structured)
        const fromMessage = this.extractDelegationFromMessage(result.agentRun?.Message);
        if (fromMessage) {
            LogStatus(`Delegation detected via message text: '${fromMessage}'`);
            return fromMessage;
        }

        return null;
    }

    /**
     * Extract `invokeAgent` from the in-memory payload object.
     */
    private extractInvokeAgentFromPayload(payload: unknown): string | null {
        if (payload == null || typeof payload !== 'object') return null;
        const obj = payload as Record<string, unknown>;
        if (typeof obj.invokeAgent === 'string' && obj.invokeAgent.trim()) {
            return obj.invokeAgent.trim();
        }
        return null;
    }

    /**
     * Extract `invokeAgent` from the serialized FinalPayload string on the agentRun.
     * Fallback for cases where the in-memory payload is empty but FinalPayload was persisted.
     */
    private extractInvokeAgentFromFinalPayload(agentRun: ExecuteAgentResult['agentRun']): string | null {
        const fpStr = agentRun?.FinalPayload;
        if (!fpStr || typeof fpStr !== 'string') return null;
        try {
            const parsed = JSON.parse(fpStr);
            if (parsed != null && typeof parsed === 'object' && typeof parsed.invokeAgent === 'string') {
                return parsed.invokeAgent.trim() || null;
            }
        } catch {
            // Not valid JSON — ignore
        }
        return null;
    }

    /**
     * Detect delegation intent from the agent's message text.
     *
     * Matches patterns like:
     * - "I'll have the Marketing Agent write..."
     * - "I'll delegate to the Research Agent..."
     * - "Routing to Marketing Agent"
     * - "Let me have the Codesmith Agent handle this"
     *
     * Only matches against known agent names from `availableAgents` to avoid false positives.
     */
    private extractDelegationFromMessage(message: string | null | undefined): string | null {
        if (!message || typeof message !== 'string') return null;

        const lowerMessage = message.toLowerCase();

        // Quick gate: must contain a delegation-intent phrase
        const delegationPhrases = [
            "i'll have the", "i'll delegate to", "i will have the", "i will delegate to",
            "routing to", "delegating to", "let me have the", "i'll ask the",
            "i will ask the", "handing off to", "passing to", "let me route to",
            "i'll get the", "i will get the", "i'll invoke the", "i will invoke the"
        ];
        const hasDelegationPhrase = delegationPhrases.some(phrase => lowerMessage.includes(phrase));
        if (!hasDelegationPhrase) return null;

        // Check if any known agent name appears in the message
        // availableAgents is sorted longest-first, so we'll match the most specific name
        for (const agent of this.availableAgents) {
            const agentName = agent.Name;
            if (!agentName) continue;
            if (lowerMessage.includes(agentName.toLowerCase())) {
                return agentName;
            }
        }

        return null;
    }

    /**
     * Handle fallback agent delegation (for non-Handoff agents that emit `payload.invokeAgent`
     * or delegation prose): send a delegation note, then auto-execute the target agent.
     *
     * 1. Resolve and validate the target agent via `ResolveHandoffTarget`
     * 2. Show the delegating agent's message (e.g., "Delegating to Marketing Agent")
     * 3. Execute the target agent with the same conversation context
     * 4. Send the target agent's result
     *
     * Supports chained delegation up to MAX_HANDOFF_HOPS.
     */
    private async handleDelegation(
        message: IncomingMessage,
        sourceAgent: MJAIAgentEntityExtended,
        sourceResult: ExecuteAgentResult,
        targetAgentName: string,
        contextUser: UserInfo,
        conversationMessages: ChatMessage[],
        multiAgentNote: string | null,
        hopCount: number = 0,
        conversationId?: string,
        handoffChain?: string[]
    ): Promise<void> {
        const currentChain = handoffChain ?? [];

        // Prevent infinite delegation loops
        if (hopCount >= MAX_HANDOFF_HOPS) {
            LogError(`Delegation loop detected: exceeded ${MAX_HANDOFF_HOPS} hops`);
            await this.sendAgentResult(message, sourceAgent, sourceResult, multiAgentNote);
            return;
        }

        // Resolve and validate the target agent via ResolveHandoffTarget (enforcing ParentID,
        // ExposeAsAction, view/run permissions, cycle checks, and MAX_HANDOFF_HOPS).
        const resolution = await ResolveHandoffTarget({
            AgentName: targetAgentName,
            SourceAgentID: sourceAgent.ID,
            HandoffChain: currentChain,
            ContextUser: contextUser,
            Agents: this.availableAgents,
        });
        if (resolution.Refusal || !resolution.Target) {
            LogError(
                `Delegation target '${targetAgentName}' refused (${resolution.Refusal?.Reason ?? 'NotFound'}): ${resolution.Refusal?.Message ?? 'Target not found'}`
            );
            await this.sendAgentResult(message, sourceAgent, sourceResult, multiAgentNote);
            return;
        }
        const targetAgent = resolution.Target;

        // Send the delegating agent's message as a brief note
        const sourceMessage = sourceResult.agentRun?.Message;
        const delegationNote = sourceMessage && typeof sourceMessage === 'string' && sourceMessage.trim()
            ? sourceMessage
            : `_Delegating to ${targetAgent.Name}..._`;

        const delegationFormatted = await this.formatResponse(sourceResult, sourceAgent, delegationNote);
        await this.sendFinalMessage(message, delegationFormatted);

        LogStatus(`Delegation: ${sourceAgent.Name} → ${targetAgent.Name} (hop ${hopCount + 1})`);

        // Build conversation context including the delegation payload
        const updatedMessages = [...conversationMessages];
        const delegationPayload = sourceResult.payload as Record<string, unknown> | undefined;
        if (delegationPayload?.inputPayload != null) {
            // Pass the source agent's input payload as context for the target agent
            updatedMessages.push({
                role: 'assistant',
                content: typeof delegationPayload.inputPayload === 'string'
                    ? delegationPayload.inputPayload
                    : JSON.stringify(delegationPayload.inputPayload)
            });
        }

        // Execute the target agent (reuse the same MJ Conversation for continuity)
        try {
            const targetAgentResult = await this.runAgentWithStreaming(
                message, targetAgent, contextUser, updatedMessages, conversationId
            );

            // Check if the target agent also delegates
            const nextDelegation = this.detectDelegation(targetAgentResult.result);
            if (nextDelegation) {
                const nextChain = sourceAgent.ID ? [...currentChain, sourceAgent.ID] : currentChain;
                await this.handleDelegation(
                    message, targetAgent, targetAgentResult.result, nextDelegation,
                    contextUser, updatedMessages, null, hopCount + 1,
                    targetAgentResult.conversationId ?? conversationId,
                    nextChain
                );
                return;
            }

            // Send the target agent's result
            const metadata: AgentResponseMetadata = {
                ArtifactId: targetAgentResult.artifactId,
                ConversationId: targetAgentResult.conversationId ?? conversationId,
            };
            await this.sendAgentResult(message, targetAgent, targetAgentResult.result, null, metadata);
        } catch (error) {
            // runAgentWithStreaming already sent an error message
            LogError(`Delegation target '${targetAgent.Name}' failed:`, undefined, error);
        }
    }

    /**
     * Extract response text, format it, and send the final message.
     */
    private async sendAgentResult(
        message: IncomingMessage,
        agent: MJAIAgentEntityExtended,
        result: ExecuteAgentResult,
        multiAgentNote: string | null,
        metadata?: AgentResponseMetadata,
        progressMessageId?: string | null
    ): Promise<void> {
        const responseText = this.extractResponseText(result);
        const fullResponse = multiAgentNote
            ? multiAgentNote + '\n\n' + responseText
            : responseText;

        const formatted = await this.formatResponse(result, agent, fullResponse, metadata);
        if (progressMessageId) {
            await this.updateFinalMessage(message, progressMessageId, formatted);
        } else {
            await this.sendFinalMessage(message, formatted);
        }

        // Deliver binary output as real platform files, AFTER the text reply is posted.
        //
        // Two sources, neither of which the message renderers can show:
        //   - `mediaOutputs` — generated images arrive as base64, and the block/card builders can
        //     only render media that already has a public https URL, so they were silently dropped.
        //   - inlined file data URIs on actionable commands — MJ's document actions embed a whole
        //     generated file as `data:<mime>;base64,...` when no file storage account is
        //     configured. Unusable as a link (see isOpenableURI), but the bytes are right there.
        //
        // Failures are logged and swallowed: the text reply has already posted, and an upload
        // problem must not turn a delivered answer into an error.
        if (this.uploadMediaOutputs) {
            // De-duplicated by payload, in preference order. A document action puts the file in
            // `fileOutputs` AND the model often repeats the same base64 back as an `open:url`
            // command, so an un-deduped union uploads the identical file twice — and both copies
            // count against the platform's per-reply file cap.
            const attachments: UploadableFile[] = [];
            const seen = new Set<string>();
            for (const file of [
                ...(result.mediaOutputs ?? []),
                ...this.collectFileOutputAttachments(result),
                ...this.collectInlineFileAttachments(result),
            ]) {
                if (file.data && seen.has(file.data)) continue;
                if (file.data) seen.add(file.data);
                attachments.push(file);
            }
            if (attachments.length > 0) {
                try {
                    await this.uploadMediaOutputs(message, attachments);
                } catch (error) {
                    LogError('Failed to upload agent output files (the text reply already posted):', undefined, error);
                }
            }
        }
    }

    /**
     * Collect the files an agent produced, from the run's own `fileOutputs`.
     *
     * This is the canonical source — `fileOutputs` is what MJ turns into file artifacts — and it
     * carries the real filename and MIME type rather than leaving them to be guessed. Entries
     * already saved to storage (`fileId`, no `fileData`) are skipped: those have a durable
     * location, and re-uploading their bytes to chat is not this method's job.
     *
     * Preferred over {@link collectInlineFileAttachments}, which depends on the model choosing to
     * emit a `data:` URI — it does so only sometimes, so relying on it meant a generated document
     * reached chat on one run and not the next.
     */
    protected collectFileOutputAttachments(result: ExecuteAgentResult): UploadableFile[] {
        return (result.fileOutputs ?? [])
            .filter((o: FileOutputRef): o is FileOutputRef & { fileData: string } => !!o.fileData)
            .map((o) => ({
                modality: 'file',
                mimeType: o.mimeType,
                data: o.fileData,
                fileName: o.fileName,
                label: o.fileName,
            }));
    }

    /**
     * Harvest files that an agent inlined as `data:` URIs on its actionable commands.
     *
     * MJ's document actions fall back to embedding the generated file itself when no file storage
     * account is configured. That URI cannot be opened from a chat client, so the file is decoded
     * here and handed to the platform's uploader as an ordinary attachment.
     */
    protected collectInlineFileAttachments(result: ExecuteAgentResult): UploadableFile[] {
        const files: UploadableFile[] = [];

        for (const cmd of result.actionableCommands ?? []) {
            if (cmd.type !== 'open:url') continue;
            // The scheme is lower-cased first: the guard that DROPS these buttons is
            // case-insensitive, so an upper-case `DATA:` URI would otherwise be suppressed as a
            // link and never collected as a file — the note would promise an attachment that
            // never arrives.
            const parsed = parseBase64DataUrl(cmd.url.trim().replace(/^data:/i, 'data:'));
            if (!parsed) continue;
            files.push({
                modality: 'file',
                mimeType: parsed.mediaType,
                data: parsed.data,
                label: cmd.label,
                // No fileName: `OpenURLCommand` does not declare one, nothing in the repo emits
                // one, and the model-facing command contract never mentions the field — so the
                // adapter derives the name from the label and the MIME type instead.
            });
        }
        return files;
    }

    /**
     * Extract the user-facing response text from an `ExecuteAgentResult`.
     *
     * Mirrors MJ Explorer's approach: the data model itself tells us what's user-facing.
     * `agentRun.Message` is the field agents explicitly set for the user. Everything
     * else (structured payloads, step outputs) is internal agent state.
     *
     * We do NOT mine payloads for content — that approach requires hardcoding
     * agent-specific payload shapes and inevitably leaks internal LLM state
     * (research plans, orchestration metadata, etc.) to the user.
     *
     * When `Message` is a JSON blob (some agents dump structured payloads there),
     * we don't try to extract content from it. If an artifact exists, the
     * "View in MJ Explorer" link handles rendering. If not, we fall through
     * to a generic message rather than showing raw JSON.
     *
     * Fallback chain (only when Message is absent or is raw JSON):
     * 1. `agentRun.Message` — the primary human-readable field (skipped if JSON)
     * 2. `agentRun.FinalPayload` (`Result` on older rows) — simple string payload (skipped if JSON)
     * 3. Generic fallback message
     */
    private extractResponseText(result: ExecuteAgentResult): string {
        if (!result.success) {
            return this.extractErrorText(result);
        }

        // Primary: agentRun.Message — the explicit user-facing field
        const message = result.agentRun?.Message;
        if (message && typeof message === 'string' && message.trim()) {
            if (!this.looksLikeJSON(message)) {
                return message;
            }
            // Message is JSON — skip it, fall through to friendlier alternatives
        }

        // Fallback: the run payload as a simple string (Result on older rows)
        const runPayload = result.agentRun?.FinalPayload ?? result.agentRun?.Result;
        if (runPayload && typeof runPayload === 'string' && runPayload.trim()) {
            if (!this.looksLikeJSON(runPayload)) {
                return runPayload;
            }
        }

        return "I've completed your request. View the full result in MJ Explorer.";
    }

    /**
     * Quick check: does this string look like a JSON object or array?
     * Used to avoid showing raw JSON to users when agents dump structured
     * payloads into the Message field instead of human-readable text.
     */
    private looksLikeJSON(text: string): boolean {
        const trimmed = text.trim();
        if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;
        try {
            JSON.parse(trimmed);
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Extract error text from a failed agent result.
     */
    private extractErrorText(result: ExecuteAgentResult): string {
        const errorMsg = result.agentRun?.ErrorMessage;
        if (errorMsg) {
            return `I encountered an issue: ${errorMsg}`;
        }
        return "I'm sorry, I encountered an error processing your request. Please try again.";
    }

    /**
     * Fetch thread history with error handling. Returns empty array on failure.
     */
    private async safeGetThreadHistory(message: IncomingMessage): Promise<IncomingMessage[]> {
        if (!message.ThreadID) {
            return []; // Top-level message, no prior history
        }
        try {
            const maxMessages = this.settings.MaxThreadMessages ?? 50;
            const history = await this.fetchThreadHistory(message.ChannelID, message.ThreadID);
            // Exclude the current message and limit
            return history
                .filter(m => m.MessageID !== message.MessageID)
                .slice(-maxMessages);
        } catch (error) {
            LogError('Failed to fetch thread history, proceeding without context:', undefined, error);
            return [];
        }
    }

    /**
     * Show typing indicator with error handling. Failures are silently ignored.
     * Now passes the resolved agent for per-agent identity on the indicator.
     */
    private async safeShowTypingIndicator(message: IncomingMessage, agent?: MJAIAgentEntityExtended): Promise<void> {
        try {
            await this.showTypingIndicator(message, agent);
        } catch {
            LogStatus(`${this.PlatformName}: typing indicator failed (non-critical), continuing`);
        }
    }

    /**
     * Convert thread history + current message into `ChatMessage[]` for `AgentRunner`.
     *
     * Maps platform messages to roles:
     * - Messages from the bot → `assistant`
     * - Messages from anyone else → `user`
     *
     * Bot @mentions are stripped from user messages.
     */
    private buildConversationMessages(
        history: IncomingMessage[],
        currentMessage: IncomingMessage
    ): ChatMessage[] {
        const messages: ChatMessage[] = [];

        for (const msg of history) {
            // Another bot's message is neither this agent's own turn nor anything the user said.
            // Left as a 'user' turn it fed a different agent's self-description into this
            // agent's context, and the model imitated it.
            if (!this.isSelf(msg.SenderID) && this.isBotAuthored(msg)) continue;
            const role = this.isSelf(msg.SenderID) ? 'assistant' : 'user';
            const content = role === 'user' ? this.stripBotMention(msg.Text) : msg.Text;
            if (content.trim()) {
                messages.push({ role, content });
            }
        }

        // Add the current message
        const currentText = this.stripBotMention(currentMessage.Text).trim();
        if (currentText) {
            messages.push({ role: 'user', content: currentText });
        }

        return messages;
    }

    /**
     * Load the default MJ agent entity from database by name.
     * Matches the pattern used by the conversation UI (ConversationAgentService).
     * @throws Error if the configured agent name cannot be found.
     */
    private async loadDefaultAgent(): Promise<void> {
        const agentName = this.settings.DefaultAgentName;
        const rv = new RunView();
        const result = await rv.RunView<MJAIAgentEntityExtended>({
            EntityName: 'MJ: AI Agents',
            ExtraFilter: `Name='${agentName.replace(/'/g, "''")}'`,
            ResultType: 'entity_object'
        }, this.fallbackContextUser!);
        if (!result.Success || result.Results.length === 0) {
            throw new Error(`Default agent '${agentName}' not found. Verify the DefaultAgentName in your messaging adapter config.`);
        }
        this.defaultAgent = result.Results[0];
    }

    /**
     * Load all active agents for multi-word name matching.
     * Sorted longest-name-first to avoid prefix collisions.
     */
    private async loadAvailableAgents(): Promise<void> {
        const rv = new RunView();
        const result = await rv.RunView<MJAIAgentEntityExtended>({
            EntityName: 'MJ: AI Agents',
            ExtraFilter: `Status='Active'`,
            ResultType: 'entity_object'
        }, this.fallbackContextUser!);

        if (result.Success) {
            // Sort longest name first for greedy matching
            this.availableAgents = result.Results.sort(
                (a, b) => (b.Name?.length ?? 0) - (a.Name?.length ?? 0)
            );
        } else {
            LogError('Failed to load available agents for name matching', undefined, result.ErrorMessage);
            this.availableAgents = [];
        }
    }

    /**
     * Resolve the fallback context user from the configured email.
     * @throws Error if the configured email cannot be found.
     */
    private async loadFallbackContextUser(): Promise<void> {
        // UserCache.Instance, never `new UserCache()` — see resolveContextUser for why `new`
        // wipes the shared cache. Here it made Initialize fail with "Fallback context user not
        // found" for EVERY configured email, on every deployment.
        const userCache = UserCache.Instance;
        const user = userCache.Users.find(
            (u: UserInfo) => u.Email?.toLowerCase() === this.settings.ContextUserEmail.toLowerCase()
        );

        if (!user) {
            throw new Error(
                `Fallback context user not found: '${this.settings.ContextUserEmail}'. ` +
                `Set the MJ_BOT_CONTEXT_USER_EMAIL environment variable to an email address ` +
                `that exists in your MJ Users table, or set Enabled: false in mj.config.cjs ` +
                `to disable this extension. See SETUP_GUIDE.md for details.`
            );
        }

        this.fallbackContextUser = user;
    }

    /**
     * Enforces normalized `MJ: AI Agent User Policy Communication Channels` (with legacy
     * `MessagingChannelMode` fallback) for mapped MJ users before running an agent via Slack/Teams.
     * Returns a user-facing denial message when disabled, or `null` when permitted.
     */
    private async checkMessagingChannelPolicy(
        agent: MJAIAgentEntityExtended,
        contextUser: UserInfo
    ): Promise<string | null> {
        const isFallbackServiceAccount =
            this.fallbackContextUser != null && UUIDsEqual(contextUser.ID, this.fallbackContextUser.ID);
        if (isFallbackServiceAccount || !contextUser.ID || !agent.ID) {
            return null;
        }
        try {
            const lookup = await AgentUserPolicyEngine.Instance.ResolvePolicyForAgentAndUser(
                agent.ID,
                contextUser.ID,
                contextUser
            );
            if (lookup.status === 'error') {
                return `Unable to verify your ${agent.Name} messaging channel policy; messaging replies are temporarily unavailable.`;
            }
            if (lookup.status === 'none' || !lookup.policy) {
                return null;
            }
            if (lookup.policy.Status !== 'Active') {
                return `Your ${agent.Name} policy is currently ${lookup.policy.Status}; messaging replies are disabled.`;
            }
            const channelPolicy = await LoadAndResolveEffectiveChannelPolicy(
                lookup.policy,
                COMMUNICATION_BASE_MESSAGE_TYPE_IDS.MESSAGING,
                null,
                contextUser
            );
            if (channelPolicy.Mode === 'Disabled') {
                return `Messaging channel access is disabled in your ${agent.Name} policy.`;
            }
            if (channelPolicy.Mode !== 'Reply Autonomous') {
                return `Your ${agent.Name} messaging channel mode is "${channelPolicy.Mode}"; interactive messaging replies require "Reply Autonomous".`;
            }
            return null;
        } catch (err) {
            LogError(
                `${this.PlatformName}: failed to evaluate Messaging channel policy for agent '${agent.ID}': ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
            return `Unable to verify your ${agent.Name} messaging channel policy; messaging replies are temporarily unavailable.`;
        }
    }

    // ─── Home-thread routing & thread conversation map fallback ────────

    /**
     * Resolves the MJ Conversation ID for an incoming messaging turn.
     *
     * Mapped MJ users route into their durable per-(user, agent) home conversation via
     * `ResolveOrCreateHomeConversation` so Slack/Teams turns survive restarts and unify
     * with Explorer, routines, and wakes (Master Plan §6.2). Unmapped fallback-service-account
     * turns (or environments where home-thread resolution is unavailable) fall back to the
     * per-thread map.
     */
    private async resolveConversationIdForMessage(
        threadKey: string,
        agent: MJAIAgentEntityExtended,
        contextUser: UserInfo
    ): Promise<string | undefined> {
        const isFallbackServiceAccount =
            this.fallbackContextUser != null && UUIDsEqual(contextUser.ID, this.fallbackContextUser.ID);
        if (!isFallbackServiceAccount && contextUser.ID && agent.ID) {
            try {
                const resolved = await ResolveOrCreateHomeConversation({
                    userId: contextUser.ID,
                    agentId: agent.ID,
                    contextUser,
                });
                if (resolved.conversationId) {
                    return resolved.conversationId;
                }
            } catch (err) {
                LogError(
                    `${this.PlatformName}: ResolveOrCreateHomeConversation failed for user ${contextUser.ID} / agent ${agent.ID}: ${
                        err instanceof Error ? err.message : String(err)
                    } — falling back to thread map`
                );
            }
        }
        return this.getThreadConversationId(threadKey);
    }

    /**
     * Maps the adapter's `PlatformName` to the corresponding seeded `MJ: Conversation Detail Source Types.ID`.
     */
    private resolvePlatformSourceTypeId(): string {
        const normalized = (this.PlatformName ?? '').trim().toLowerCase();
        if (normalized.includes('slack')) {
            return BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.SLACK;
        }
        if (normalized.includes('teams')) {
            return BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.TEAMS;
        }
        if (normalized.includes('whatsapp')) {
            return BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.WHATSAPP;
        }
        return BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.WEBHOOK;
    }

    /**
     * Get a conversation ID from the thread map, respecting TTL.
     */
    private getThreadConversationId(threadKey: string): string | undefined {
        const entry = this.threadConversationMap.get(threadKey);
        if (!entry) return undefined;
        if (Date.now() - entry.timestamp > BaseMessagingAdapter.THREAD_MAP_TTL_MS) {
            this.threadConversationMap.delete(threadKey);
            return undefined;
        }
        return entry.conversationId;
    }

    /**
     * Store a conversation ID in the thread map with TTL and max-size eviction.
     */
    private setThreadConversationId(threadKey: string, conversationId: string): void {
        this.threadConversationMap.set(threadKey, { conversationId, timestamp: Date.now() });
        this.evictExpiredThreadEntries();
    }

    /**
     * Evict expired and overflow entries from the thread conversation map.
     */
    private evictExpiredThreadEntries(): void {
        const now = Date.now();
        for (const [key, entry] of this.threadConversationMap) {
            if (now - entry.timestamp > BaseMessagingAdapter.THREAD_MAP_TTL_MS) {
                this.threadConversationMap.delete(key);
            }
        }
        // If still over max size, evict oldest entries
        if (this.threadConversationMap.size > BaseMessagingAdapter.THREAD_MAP_MAX_SIZE) {
            const sorted = [...this.threadConversationMap.entries()].sort((a, b) => a[1].timestamp - b[1].timestamp);
            const toRemove = sorted.slice(0, sorted.length - BaseMessagingAdapter.THREAD_MAP_MAX_SIZE);
            for (const [key] of toRemove) {
                this.threadConversationMap.delete(key);
            }
        }
    }

    /**
     * Escape special regex characters in a string.
     */
    private escapeRegex(str: string): string {
        return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
}
