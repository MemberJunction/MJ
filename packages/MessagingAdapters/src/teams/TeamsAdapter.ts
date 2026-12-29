/**
 * @module @memberjunction/messaging-adapters
 * @description Microsoft Teams-specific messaging adapter implementation.
 *
 * Extends `BaseMessagingAdapter` with Bot Framework operations for:
 * - Sending and updating messages via `TurnContext`
 * - Showing typing indicators via `ActivityTypes.Typing`
 * - Formatting responses as Adaptive Cards
 * - Stripping bot `<at>` mentions from message text
 */

import { TurnContext, ActivityTypes, Activity, ChannelAccount, ConversationParameters, ConversationReference, FileConsentCardResponse, TeamsChannelData, TeamsInfo } from 'botbuilder';
import { ExecuteAgentResult, MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { ChatMessage } from '@memberjunction/ai';
import { LogError, LogStatus, LogStatusEx, RunView, UserInfo } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, SanitizeForLog, UUIDSet } from '@memberjunction/global';
import { BaseMessagingAdapter, UploadableFile } from '../base/BaseMessagingAdapter.js';
import { ArtifactFile, ArtifactFileType } from '../base/artifact-file-exporter.js';
import { BuildArtifactFile, ListArtifactFileTypes } from '../base/artifact-files.js';
import { IncomingMessage, FormattedResponse, MessagingAdapterSettings, AgentResponseMetadata, DataPreview } from '../base/types.js';
import { MarkdownToAdaptiveCard } from './teams-formatter.js';
import { BuildRichAdaptiveCard } from './teams-card-builder.js';
import { BuildDataTableMarkdown } from './teams-data-table.js';
import {
    BuildFileConsentCard, BuildFileInfoCard, FileOfferClick, PendingTeamsClicks, ReadFileConsentClick, ReadFileOfferClick,
    TeamsUploadInfo, UploadFileToTeams,
} from './teams-file-consent.js';
import { LocalDate, TeamsFileNames } from './teams-file-names.js';
import { IsAllowedTeamsServiceUrl } from './TeamsConversationReferenceStore.js';

/**
 * Time a finished file waits for the user to click Allow. The file is made after the user clicked a
 * file button, so the click comes soon. Short, so files nobody uploads do not stay in server memory.
 */
const PENDING_FILE_TTL_MS = 15 * 60 * 1000;

/**
 * Time the stored file can seem to be created before the upload card was sent, because the clocks of
 * this server and OneDrive can differ a little. A file created earlier was in OneDrive already.
 */
const CLOCK_DIFFERENCE_TOLERANCE_MS = 2 * 60 * 1000;

/** A click on a file button, with what the new turn needs after the click's turn has ended. */
interface FileRequest {
    Click: FileOfferClick;
    /** The user who clicked. The file is made with this user's permissions. */
    ContextUser: UserInfo;
    /** The Teams ID of the user who clicked. Only this user can allow the upload. */
    SenderID: string;
    /** The user's date at the click, as YYYY-MM-DD. */
    LocalDate: string;
}

/** A finished file, waiting for the user to click Allow or Decline on its upload card. */
interface PendingUpload {
    File: ArtifactFile;
    /** The ID of the upload card message, known after the card is sent. */
    UploadCardID: string | null;
    /** The time the upload card was sent, in milliseconds since 1970. */
    CardSentAt: number;
}
import { MessagingAppUserConversationStore, TeamsConversationReferenceStore } from './TeamsConversationReferenceStore.js';

/** The Bot Framework `CloudAdapter` methods used to send messages the bot starts (proactive messages). */
export interface TeamsBotAdapter {
    continueConversationAsync(
        botAppId: string,
        reference: Partial<ConversationReference>,
        logic: (context: TurnContext) => Promise<void>
    ): Promise<void>;
    /** An `undefined` audience uses the cloud the bot authenticates with. */
    createConversationAsync(
        botAppId: string,
        channelId: string,
        serviceUrl: string,
        audience: string | undefined,
        conversationParameters: ConversationParameters,
        logic: (context: TurnContext) => Promise<void>
    ): Promise<void>;
}

/** A channel thread the bot started. */
export interface TeamsChannelThread {
    /** Conversation ID of the thread. Replies in the thread carry it as `activity.conversation.id`. */
    ThreadID: string;
    /** ID of the bot's first message in the thread. */
    MessageID: string;
}

/** Fields of the REST error Bot Framework throws when Teams refuses a send. */
interface TeamsRestErrorFields {
    statusCode?: number;
    response?: { bodyAsText?: string | null };
}

/** Optional dependencies of {@link TeamsAdapter}. */
export interface TeamsAdapterOptions {
    /** Bot Framework adapter used to send messages the bot starts (proactive messages). */
    BotAdapter?: TeamsBotAdapter;
    /** MessagingApp record ID owning this adapter, used to scope server-written DM conversation references. */
    MessagingAppID?: string;
    /** Server SystemUser context used for server-written DM conversation references. */
    SystemUser?: UserInfo;
    /** Optional custom DM conversation reference store (defaults to MessagingAppUserConversationStore when MessagingAppID and SystemUser are provided). */
    ReferenceStore?: TeamsConversationReferenceStore;
}

/**
 * Microsoft Teams-specific adapter that implements all platform operations
 * using the Bot Framework SDK (`botbuilder`).
 *
 * ## Features
 * - Native typing indicators via `ActivityTypes.Typing`
 * - Adaptive Card rich formatting for responses
 * - Bot mention stripping (`<at>BotName</at>`) for clean agent input
 * - User email extraction from Bot Framework activities
 *
 * ## Authentication
 * Requires a Microsoft App ID and Password registered in Azure Bot Service.
 * The Bot Framework SDK handles JWT token validation automatically.
 *
 * ## Thread History
 * Teams thread history fetching via Microsoft Graph API is not yet implemented.
 * This means conversations are currently single-turn. Multi-turn support
 * requires Graph API access with `ChannelMessage.Read.All` permission.
 */
export class TeamsAdapter extends BaseMessagingAdapter {
    /** The bot's Microsoft App ID (also used as the bot's user ID). */
    private botID: string = '';

    /** Microsoft Entra tenant of the bot. Empty for a multi-tenant bot. */
    private tenantID: string = '';

    /** Tenants whose Teams activities the bot accepts: `MicrosoftAppTenantId` and `AllowedTenantIDs`. */
    private allowedTenantIDs = new UUIDSet();

    /** Teams service URL for channel threads the bot starts. */
    private channelServiceUrl: string = TeamsAdapter.PUBLIC_CLOUD_SERVICE_URL;

    /** Microsoft's global service URL for proactive messages in the public cloud. */
    private static readonly PUBLIC_CLOUD_SERVICE_URL = 'https://smba.trafficmanager.net/teams/';

    /** Separates the channel ID from the first message ID in a Teams channel thread ID. */
    private static readonly THREAD_MESSAGE_ID_MARKER = ';messageid=';

    /** Teams error subcode for a DM to a user who blocked or removed the app. */
    private static readonly MESSAGE_WRITES_BLOCKED = 'MessageWritesBlocked';

    /**
     * Teams delivers a channel message to a bot only when that bot is @mentioned, so replies
     * never fan out across installed apps the way they do on Slack. The multi-bot thread gate is
     * therefore unnecessary here — and would wrongly suppress replies, since a Teams thread reply
     * that reaches this bot at all was already addressed to it.
     */
    protected override respondsToUnaddressedThreadReplies(): boolean {
        return true;
    }

    /**
     * Load multi-turn Teams history from MJ's own `MJ: Conversation Details` instead of
     * calling Microsoft Graph `ChannelMessage.Read.All`.
     */
    protected override UsesMJConversationHistory(): boolean {
        return true;
    }

    /**
     * Teams DMs (`personal`), group chats (`groupChat`), and meeting chats share one
     * `activity.conversation.id` indefinitely, so they roll over on idle (`ConversationIdleTimeoutMs`,
     * default 2 hours). Channel threads (`channel`) carry a per-thread conversation ID and keep the
     * 24-hour thread TTL.
     */
    protected override IsRollingConversation(message: IncomingMessage): boolean {
        return this.conversationTypeOf(message) !== 'channel';
    }

    /**
     * Ignores a private (targeted) message. Teams sends one only when the app manifest sets
     * `supportsTargetedMessages`, and it refuses every reply to one. The bot answers in public only.
     */
    protected override shouldRespond(message: IncomingMessage): boolean {
        if (this.isPrivateMessage(message)) {
            LogError('Teams: ignored a private message. The bot answers only in public: remove supportsTargetedMessages from the Teams app manifest.');
            return false;
        }
        return super.shouldRespond(message);
    }

    /**
     * In a channel thread the bot started, returns the bot's first message, so the agent knows what
     * the thread is about. The thread is an `MJ: Conversations` record owned by the service account
     * (`ContextUserEmail`), with `ExternalID` set to the Teams thread ID and the first message in
     * `Description`.
     */
    protected override async LoadThreadContext(message: IncomingMessage): Promise<ChatMessage[]> {
        const serviceAccount = UserCache.Instance.UserByEmail(this.settings.ContextUserEmail);
        if (!message.ThreadID || this.conversationTypeOf(message) !== 'channel' || !serviceAccount) {
            return [];
        }
        try {
            const result = await new RunView().RunView<{ ID: string; Description: string | null }>({
                EntityName: 'MJ: Conversations',
                ExtraFilter: `UserID='${EscapeSQLString(serviceAccount.ID)}' AND ExternalID='${EscapeSQLString(message.ThreadID)}'`,
                Fields: ['ID', 'Description'],
                ResultType: 'simple',
                MaxRows: 1,
            }, serviceAccount);
            const opening = result.Success ? result.Results[0]?.Description?.trim() : undefined;
            return opening ? [{ role: 'assistant', content: opening }] : [];
        } catch (error) {
            LogError(`Teams: could not load the first message of thread ${SanitizeForLog(message.ThreadID)}`, undefined, error);
            return [];
        }
    }

    /** Teams conversation type of the message: `personal`, `groupChat` or `channel`. */
    private conversationTypeOf(message: IncomingMessage): string | undefined {
        return this.activityOf(message)?.conversation?.conversationType;
    }

    /** True for a private (targeted) message: Teams marks the bot as its only recipient. */
    private isPrivateMessage(message: IncomingMessage): boolean {
        const recipient = this.activityOf(message)?.recipient as (ChannelAccount & { isTargeted?: boolean }) | undefined;
        return recipient?.isTargeted === true;
    }

    /** The Teams activity the message came from. */
    private activityOf(message: IncomingMessage): Partial<Activity> | undefined {
        return (message.RawEvent as Record<string, unknown> | undefined)?.['activity'] as Partial<Activity> | undefined;
    }

    /**
     * Stored conversation references for proactive messaging.
     * Maps conversation ID to the reference needed to send proactive messages.
     * Entries are evicted after 24 hours to prevent unbounded growth.
     */
    private conversationReferences = new Map<string, { ref: Partial<ConversationReference>; timestamp: number }>();
    private static readonly CONV_REF_TTL_MS = 24 * 60 * 60 * 1000;
    private static readonly CONV_REF_MAX_SIZE = 10_000;

    protected get PlatformName(): string { return 'Teams'; }

    /** Sends proactive messages. Without it, {@link SendDirectMessage} returns `false`. */
    private readonly botAdapter: TeamsAdapterOptions['BotAdapter'] | null;

    /** Durable DM conversation references, set in `onInitialize` when not given in the options. */
    private referenceStore: TeamsConversationReferenceStore | null;
    private readonly messagingAppID: string | null;
    private readonly systemUser: UserInfo | null;

    constructor(settings: MessagingAdapterSettings, options?: TeamsAdapterOptions) {
        super(settings);
        this.botAdapter = options?.BotAdapter ?? null;
        this.messagingAppID = options?.MessagingAppID ?? null;
        this.systemUser = options?.SystemUser ?? null;
        this.referenceStore = options?.ReferenceStore ?? null;
    }

    /**
     * Convert a Bot Framework `TurnContext` into a normalized `IncomingMessage`.
     *
     * Called by `TeamsMessagingExtension` when a message activity is received.
     *
     * @param turnContext - Bot Framework turn context for the current activity.
     * @returns Normalized incoming message.
     */
    public MapTeamsActivity(turnContext: TurnContext): IncomingMessage {
        const activity = turnContext.activity;

        // Store conversation reference for potential proactive messaging
        const conversationRef = TurnContext.getConversationReference(activity);
        this.storeConversationRef(activity.conversation?.id ?? '', conversationRef);

        // Extract sender email only for tenant-verified Microsoft Teams activities.
        // Non-Teams Bot Framework channels (Web Chat, Emulator, Direct Line) do not carry
        // an Entra-verified tenant and may pass client-controlled `from.email`, so they are
        // not trusted for email-to-user identity mapping (dev/demo Web Chat can opt in via
        // AllowFallbackUser: true).
        const senderEmail = this.senderEmailOf(activity);
        return {
            MessageID: activity.id ?? '',
            Text: activity.text ?? '',
            SenderID: activity.from?.id ?? '',
            SenderName: activity.from?.name ?? '',
            SenderEmail: senderEmail,
            ChannelID: activity.channelId ?? '',
            ThreadID: activity.conversation?.id ?? null,
            IsDirectMessage: activity.conversation?.conversationType === 'personal',
            IsBotMention: this.hasBotMention(activity),
            // Without this, Teams can only ever reach the DEFAULT agent: `resolveAgent` routes on
            // MentionedAgentNames, and only the Slack adapter was populating it, so "@Sage hi" in
            // Teams silently ran the default and logged nothing (the "agent not found" branch needs
            // an extracted name to report). Worse, `resolveThreadAgent` falls back to matching the
            // TEXT of thread history, so a later turn in the same conversation could route to the
            // agent named in an earlier message that the first turn had ignored — the same message
            // resolving two different ways depending on its position. The matcher strips bot
            // `<at>` mentions itself, so the raw activity text is what it wants.
            MentionedAgentNames: this.matchAgentMentions(activity.text ?? ''),
            Timestamp: activity.timestamp ? new Date(activity.timestamp) : new Date(),
            RawEvent: { activity, turnContext } as unknown as Record<string, unknown>
        };
    }

    /** Whether at least one trusted Entra tenant ID is configured for Teams tenant verification. */
    public get HasConfiguredTenants(): boolean {
        return this.getAllowedTenantIds().Size > 0;
    }

    /**
     * Initialize: set the bot ID from config or environment and warn if no trusted Entra
     * tenant ID is configured (since `msteams` activities fail closed without one).
     */
    protected async onInitialize(): Promise<void> {
        const settings = this.settings;
        this.botID = settings.MicrosoftAppId ?? process.env.MICROSOFT_APP_ID ?? '';
        this.tenantID = settings.MicrosoftAppTenantId?.trim() || process.env.MICROSOFT_APP_TENANT_ID?.trim() || '';
        this.allowedTenantIDs = this.getAllowedTenantIds();
        if (!this.HasConfiguredTenants) {
            LogError(
                'TeamsAdapter: neither MicrosoftAppTenantId (MICROSOFT_APP_TENANT_ID) nor AllowedTenantIDs is configured — ' +
                'all Microsoft Teams messages will fail closed until at least one trusted Entra tenant ID is configured.'
            );
        }
        this.channelServiceUrl = settings.TeamsServiceUrl ?? TeamsAdapter.PUBLIC_CLOUD_SERVICE_URL;
        if (!this.referenceStore && this.messagingAppID && this.systemUser) {
            this.referenceStore = new MessagingAppUserConversationStore(this.messagingAppID, this.systemUser);
        }
    }

    /**
     * True for a Teams activity whose tenant is not allowed, or that has no tenant. Allowed tenants
     * are `MicrosoftAppTenantId` and `AllowedTenantIDs`. False for other channels, such as Web Chat.
     */
    public IsFromRefusedTenant(activity: Partial<Activity>): boolean {
        return activity.channelId === 'msteams' && !this.hasAllowedTenant(activity);
    }

    /** True when the sender's identity can be used: a Teams activity from an allowed tenant. */
    private isTrustedSender(activity: Partial<Activity>): boolean {
        return activity.channelId === 'msteams' && this.hasAllowedTenant(activity);
    }

    /** True when the activity names a tenant and every tenant it names is allowed. */
    private hasAllowedTenant(activity: Partial<Activity>): boolean {
        const allowed = this.getAllowedTenantIds();
        if (allowed.Size === 0) {
            return false;
        }
        const channelData = activity.channelData as TeamsChannelData | undefined;
        const tenants = [channelData?.tenant?.id, activity.conversation?.tenantId]
            .map((id) => id?.trim())
            .filter((id): id is string => !!id);
        return tenants.length > 0 && tenants.every((id) => allowed.Has(id));
    }

    /** The sender email carried in the activity, only when the sender can be trusted. */
    private senderEmailOf(activity: Partial<Activity>): string | undefined {
        const email = (activity.from as unknown as Record<string, unknown> | undefined)?.['email'];
        return typeof email === 'string' && this.isTrustedSender(activity) ? email : undefined;
    }

    /**
     * Saves the reference to a Teams DM so the bot can message that user later.
     *
     * Saves only for a sender whose Teams email matches an active MJ user. The service-account
     * fallback is never used here, so a DM is never filed under the wrong user. Channel and group
     * chats are ignored. Errors are logged and never thrown.
     *
     * @param turnContext - Turn for a DM message or a personal-scope app install.
     */
    public async RememberConversation(turnContext: TurnContext): Promise<void> {
        const activity = turnContext.activity;
        if (activity.conversation?.conversationType !== 'personal' || !this.referenceStore) {
            return;
        }
        try {
            const user = await this.findMappedUser(turnContext);
            if (user) {
                const reference = this.directMessageReference(turnContext);
                if (!IsAllowedTeamsServiceUrl(reference.serviceUrl)) {
                    LogError(`Teams: refused to remember DM conversation with invalid serviceUrl for user ${user.ID}`);
                    return;
                }
                const platformUserID = activity.from?.aadObjectId ?? activity.from?.id ?? null;
                await this.referenceStore.Save(user, reference, platformUserID);
            }
        } catch (error) {
            LogError('Teams: could not save the DM conversation reference', undefined, error);
        }
    }

    /**
     * Deletes the saved DM reference of the user who removed the app in a `remove`
     * `installationUpdate`. Channel and group chats are ignored. Errors are logged and never thrown.
     *
     * @param turnContext - Turn for a personal-scope app removal.
     */
    public async ForgetConversation(turnContext: TurnContext): Promise<void> {
        if (turnContext.activity.conversation?.conversationType !== 'personal' || !this.referenceStore) {
            return;
        }
        try {
            const user = await this.findMappedUser(turnContext);
            if (user) {
                await this.referenceStore.Delete(user);
            }
        } catch (error) {
            LogError('Teams: could not delete the DM conversation reference', undefined, error);
        }
    }

    /**
     * Sends a message to the user's Teams DM, without an incoming message to reply to.
     *
     * The user must have sent the bot a DM or installed the app at least once, so a reference
     * was saved by {@link RememberConversation}.
     *
     * @param user - MJ user to message.
     * @param markdown - Message body in Markdown, sent as an Adaptive Card.
     * @returns `true` when Teams accepted the message; `false` when there is no saved
     * conversation, no bot adapter, or the send failed. When Teams answers that the user blocked
     * or removed the app, the saved conversation is deleted.
     */
    public async SendDirectMessage(user: UserInfo, markdown: string): Promise<boolean> {
        const reference = this.referenceStore ? await this.referenceStore.Load(user) : null;
        if (!reference || !this.botAdapter) {
            LogStatusEx({
                message: `Teams: cannot send a DM to user ${user.ID}: ${reference ? 'no bot adapter' : 'no saved DM conversation'}`,
                verboseOnly: true,
            });
            return false;
        }
        if (!IsAllowedTeamsServiceUrl(reference.serviceUrl)) {
            LogError(`Teams: refused to send DM to user ${user.ID}: stored serviceUrl is not an allowed Bot Framework host`);
            return false;
        }
        try {
            await this.botAdapter.continueConversationAsync(this.botID, reference, async (context: TurnContext) => {
                await context.sendActivity({
                    type: ActivityTypes.Message,
                    attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: MarkdownToAdaptiveCard(markdown) }],
                } as Partial<Activity>);
            });
            return true;
        } catch (error) {
            if (this.isBlockedDirectMessage(error)) {
                LogStatus(`Teams: user ${user.ID} blocked or removed the app; marking DM conversation blocked`);
                if (this.referenceStore?.MarkBlocked) {
                    await this.referenceStore.MarkBlocked(user);
                } else {
                    await this.referenceStore?.Delete(user);
                }
                return false;
            }
            LogError(`Teams: DM to user ${user.ID} failed`, undefined, error);
            return false;
        }
    }

    /** True when Teams refused a DM with 403 `MessageWritesBlocked`: the user blocked or removed the app. */
    private isBlockedDirectMessage(error: unknown): boolean {
        if (!(error instanceof Error)) {
            return false;
        }
        const restError: Error & TeamsRestErrorFields = error;
        const body = restError.response?.bodyAsText ?? '';
        return restError.statusCode === 403
            && `${restError.message} ${body}`.includes(TeamsAdapter.MESSAGE_WRITES_BLOCKED);
    }

    /**
     * Posts a message as a new thread in a Teams channel, without an incoming message to reply to.
     *
     * The app must be installed in the channel's team.
     *
     * @param channelId - Teams channel ID (`19:...@thread.tacv2`). The team ID is the ID of its General channel.
     * @param markdown - Message body in Markdown, sent as an Adaptive Card.
     * @returns The new thread, or `null` when there is no bot adapter or Teams refused the post.
     */
    public async StartChannelThread(channelId: string, markdown: string): Promise<TeamsChannelThread | null> {
        if (!this.botAdapter) {
            LogStatus(`Teams: cannot post to channel ${channelId}: no bot adapter`);
            return null;
        }
        try {
            let threadId = '';
            await this.botAdapter.createConversationAsync(
                this.botID,
                'msteams',
                this.channelServiceUrl,
                undefined,
                this.channelThreadParameters(channelId, markdown),
                async (context: TurnContext) => {
                    threadId = context.activity.conversation?.id ?? '';
                }
            );
            return this.toChannelThread(threadId);
        } catch (error) {
            LogError(`Teams: post to channel ${channelId} failed`, undefined, error);
            return null;
        }
    }

    /**
     * Bot Framework parameters that create a channel thread whose first message is the card.
     * `bot` is left out, as in `TeamsInfo.sendMessageToTeamsChannel`: Teams takes the bot from the token.
     */
    private channelThreadParameters(channelId: string, markdown: string): ConversationParameters {
        const parameters: Omit<ConversationParameters, 'bot'> = {
            isGroup: true,
            channelData: { channel: { id: channelId } },
            activity: {
                type: ActivityTypes.Message,
                attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: MarkdownToAdaptiveCard(markdown) }],
            } as Activity,
        };
        if (this.tenantID) {
            parameters.tenantId = this.tenantID;
            parameters.channelData.tenant = { id: this.tenantID };
        }
        return parameters as ConversationParameters;
    }

    /** Splits a Teams thread ID (`<channel>;messageid=<id>`) into the thread and its first message. */
    private toChannelThread(threadId: string): TeamsChannelThread | null {
        const marker = threadId.indexOf(TeamsAdapter.THREAD_MESSAGE_ID_MARKER);
        if (marker < 0) {
            LogError(`Teams: the new channel thread ID has no message ID: ${SanitizeForLog(threadId)}`);
            return null;
        }
        return { ThreadID: threadId, MessageID: threadId.slice(marker + TeamsAdapter.THREAD_MESSAGE_ID_MARKER.length) };
    }

    /** Returns the active MJ user whose email matches the Teams sender, or `null`. */
    private async findMappedUser(turnContext: TurnContext): Promise<UserInfo | null> {
        const email = this.senderEmailOf(turnContext.activity)
            ?? await this.lookupTeamsEmail(turnContext.activity.from?.id ?? '', turnContext);
        const user = email ? UserCache.Instance.UserByEmail(email) : undefined;
        return user && user.IsActive !== false ? user : null;
    }

    /** The parts of the turn's conversation reference needed to message the user later. */
    private directMessageReference(turnContext: TurnContext): Partial<ConversationReference> {
        const full = TurnContext.getConversationReference(turnContext.activity);
        return {
            channelId: full.channelId,
            serviceUrl: full.serviceUrl,
            conversation: full.conversation,
            bot: full.bot,
            user: full.user,
        };
    }

    protected getBotUserId(): string {
        return this.botID;
    }

    /**
     * Enforce Entra ID tenant verification for Microsoft Teams activities before delegating
     * to `BaseMessagingAdapter.HandleMessage`.
     *
     * Refuses (fails closed) any `msteams` activity (or any activity carrying a tenant ID)
     * whose tenant is not `MicrosoftAppTenantId` or in `AllowedTenantIDs`, even if
     * `AllowFallbackUser` is enabled.
     */
    public override async HandleMessage(message: IncomingMessage): Promise<void> {
        const turnContext = (message.RawEvent as Record<string, unknown> | undefined)?.['turnContext'] as TurnContext | undefined;
        const activity = turnContext?.activity ?? ((message.RawEvent as Record<string, unknown> | undefined)?.['activity'] as Partial<Activity> | undefined);
        const isTeamsActivity =
            message.ChannelID === 'msteams' ||
            activity?.channelId === 'msteams' ||
            this.extractActivityTenantId(activity) != null;

        if (isTeamsActivity) {
            const tenantCheck = this.checkActivityTenant(turnContext, activity);
            if (!tenantCheck.allowed) {
                LogStatus(
                    `Teams: refusing message from sender '${SanitizeForLog(message.SenderID)}' (${tenantCheck.reason})`
                );
                if (this.defaultAgent && turnContext) {
                    const refusal = await this.formatResponse(null, this.defaultAgent, 'This bot is not authorized for your tenant.');
                    await this.sendFinalMessage(message, refusal);
                }
                return;
            }
        }

        await super.HandleMessage(message);
    }

    /**
     * Send a typing indicator to the Teams conversation.
     * Teams natively supports typing indicators via the Bot Framework.
     */
    protected async showTypingIndicator(message: IncomingMessage, _agent?: MJAIAgentEntityExtended): Promise<void> {
        const turnContext = (message.RawEvent as Record<string, unknown>)['turnContext'] as TurnContext;
        if (turnContext) {
            await turnContext.sendActivity({ type: ActivityTypes.Typing });
        }
    }

    /**
     * Fetch thread history from Teams.
     *
     * Returns `[]` — Teams multi-turn history is loaded from MJ's own
     * `MJ: Conversation Details` via `UsesMJConversationHistory()`, avoiding the
     * Microsoft Graph `ChannelMessage.Read.All` permission requirement.
     */
    protected async fetchThreadHistory(
        _channelId: string,
        _threadId: string
    ): Promise<IncomingMessage[]> {
        return [];
    }

    /**
     * Post a new streaming message or update an existing one.
     * Falls back to sending a new message if the channel doesn't support updates.
     *
     * Instead of caching update support on the singleton, we detect per-turn
     * by checking `channelId`. Web Chat (`'webchat'`) doesn't support updates;
     * real Teams (`'msteams'`) does. For unknown channels we try/catch.
     */
    protected async sendOrUpdateStreamingMessage(
        originalMessage: IncomingMessage,
        currentContent: string,
        existingMessageId: string | null,
        _agent?: MJAIAgentEntityExtended
    ): Promise<string> {
        const turnContext = (originalMessage.RawEvent as Record<string, unknown>)['turnContext'] as TurnContext;
        const channelSupportsUpdate = this.channelSupportsUpdate(turnContext);

        // Channels that don't support updates (Web Chat, emulator): skip ALL
        // streaming messages. The typing indicator is already shown via
        // showTypingIndicator(), and we'll send only the final Adaptive Card.
        // Without this, the "thinking..." message stays permanently and the
        // final card becomes a second message.
        if (!channelSupportsUpdate) {
            return '';
        }

        if (existingMessageId) {
            try {
                await turnContext.updateActivity({
                    id: existingMessageId,
                    type: ActivityTypes.Message,
                    text: currentContent + ' ...'
                } as Partial<Activity>);
                return existingMessageId;
            } catch {
                // Individual update failed — fall through to send new message
            }
        }

        const response = await turnContext.sendActivity(currentContent + ' ...');
        return response?.id ?? '';
    }

    /**
     * Send the final formatted response as an Adaptive Card.
     */
    protected async sendFinalMessage(originalMessage: IncomingMessage, response: FormattedResponse): Promise<void> {
        const turnContext = (originalMessage.RawEvent as Record<string, unknown>)['turnContext'] as TurnContext;
        await turnContext.sendActivity({
            type: ActivityTypes.Message,
            // Omit `text` when an Adaptive Card is attached — Web Chat and Teams
            // render both the text AND the card, causing duplicate content.
            // The card itself contains all the content; `text` is only a fallback
            // for clients that can't render cards (none of our targets).
            attachments: [{
                contentType: 'application/vnd.microsoft.card.adaptive',
                content: response.RichPayload
            }]
        } as Partial<Activity>);
    }

    /**
     * Post a report or artifact picture as an inline image. Teams shows inline images in every chat
     * type, with no Graph permission and no file upload. The caption is plain text, because the
     * title comes from the agent.
     */
    protected override async SendReportImage(originalMessage: IncomingMessage, image: UploadableFile): Promise<void> {
        const turnContext = (originalMessage.RawEvent as Record<string, unknown>)['turnContext'] as TurnContext | undefined;
        if (!turnContext || !image.data) {
            return;
        }
        const mimeType = image.mimeType ?? 'image/png';
        await turnContext.sendActivity({
            type: ActivityTypes.Message,
            text: image.label,
            textFormat: 'plain',
            attachments: [{
                contentType: mimeType,
                contentUrl: `data:${mimeType};base64,${image.data}`,
                name: image.fileName,
            }],
        } as Partial<Activity>);
    }

    /**
     * Sends the data preview's rows as a Markdown table. Teams lets the reader scroll a message
     * table sideways, which a card table cannot do, so the table holds every column.
     */
    protected override async SendDataTable(originalMessage: IncomingMessage, preview: DataPreview): Promise<void> {
        const turnContext = (originalMessage.RawEvent as Record<string, unknown>)['turnContext'] as TurnContext | undefined;
        if (!turnContext) {
            return;
        }
        await turnContext.sendActivity({
            type: ActivityTypes.Message,
            textFormat: 'extendedmarkdown',
            text: BuildDataTableMarkdown(preview),
        } as Partial<Activity>);
    }

    /** Finished files, waiting for the user to click Allow or Decline on the upload card. */
    private readonly pendingFiles = new PendingTeamsClicks<PendingUpload>(PENDING_FILE_TTL_MS);

    /** Gives each uploaded file a name that the user's OneDrive does not have yet. */
    private readonly fileNames = new TeamsFileNames();

    /**
     * The file types of the artifact, when `SendArtifactFiles` is set. The reply card
     * has a button for each. {@link HandleFileOfferClick} handles a click.
     */
    protected override async LoadArtifactFileTypes(message: IncomingMessage, artifactId: string, contextUser: UserInfo): Promise<ArtifactFileType[]> {
        if (!this.settings.SendArtifactFiles) {
            return [];
        }
        return this.ListArtifactFileTypes(artifactId, contextUser);
    }

    /** The file types of the artifact, read with the user's permissions. */
    protected async ListArtifactFileTypes(artifactId: string, contextUser: UserInfo): Promise<ArtifactFileType[]> {
        return ListArtifactFileTypes(artifactId, contextUser);
    }

    /**
     * Handles a click on a file button of a reply card. The file is made as the user who clicked, in
     * a new turn so the webhook can answer Teams at once, and Teams's card that asks to upload it goes
     * to the user's 1:1 chat with this bot: the same chat for a click in a 1:1 chat, else the saved
     * 1:1 chat of the user. {@link HandleFileConsent} handles the click on that card. Errors are
     * logged and never thrown.
     */
    public async HandleFileOfferClick(turnContext: TurnContext): Promise<void> {
        try {
            const click = ReadFileOfferClick(turnContext.activity.value);
            // Read now: Bot Framework revokes this turn's context before the new turn runs.
            const message = this.MapTeamsActivity(turnContext);
            if (!click || !this.settings.SendArtifactFiles) {
                return;
            }
            if (message.IsDirectMessage) {
                await this.offerFileInThisChat(turnContext, click, message);
            } else {
                await this.offerFileInDirectMessage(turnContext, click, message);
            }
        } catch (error) {
            LogError('Teams: could not handle the click on a file button', undefined, error);
        }
    }

    /** For a click in a 1:1 chat: shows the typing indicator, then makes the file in a new turn of the same chat. */
    private async offerFileInThisChat(turnContext: TurnContext, click: FileOfferClick, message: IncomingMessage): Promise<void> {
        const contextUser = await this.resolveContextUser(message);
        if (!contextUser) {
            return;
        }
        const request = this.fileRequest(turnContext, click, contextUser, message.SenderID);
        await turnContext.sendActivity({ type: ActivityTypes.Typing });
        await this.runInNewTurn(turnContext, (context) => this.offerFileUpload(context, request), 'making a file');
    }

    /**
     * For a click in a channel or group chat: makes the file in a new turn of the user's saved 1:1
     * chat with this bot. The user must match an MJ user by email; the service account is never used.
     * Replies in the thread when the user is not an MJ user, or when the bot has no 1:1 chat with them.
     */
    private async offerFileInDirectMessage(turnContext: TurnContext, click: FileOfferClick, message: IncomingMessage): Promise<void> {
        const botAdapter = this.botAdapter;
        if (!botAdapter) {
            return;
        }
        const name = turnContext.activity.from?.name?.trim() || 'Hi';
        const user = await this.findMappedUser(turnContext);
        if (!user) {
            await turnContext.sendActivity(`${name}, your Teams account does not match an active MemberJunction user, so I cannot make files for you.`);
            return;
        }
        const reference = await this.referenceStore?.Load(user) ?? null;
        if (!reference) {
            const botName = turnContext.activity.recipient?.name?.trim() || 'this bot';
            await turnContext.sendActivity(`${name}, to get files, open a 1:1 chat with ${botName} in Teams, then select the button again.`);
            return;
        }
        if (!IsAllowedTeamsServiceUrl(reference.serviceUrl)) {
            LogError(`Teams: refused to send file offer in 1:1 chat for user ${user.ID}: stored serviceUrl is not an allowed Bot Framework host`);
            return;
        }
        const request = this.fileRequest(turnContext, click, user, message.SenderID);
        botAdapter.continueConversationAsync(this.botID, reference, async (context: TurnContext) => {
            await context.sendActivity({ type: ActivityTypes.Typing });
            await this.offerFileUpload(context, request);
        }).catch((error: unknown) => {
            LogError(`Teams: could not make a file in the 1:1 chat of user ${user.ID}`, undefined, error);
        });
    }

    /** The file request of a click, with the user's date at the click. */
    private fileRequest(turnContext: TurnContext, click: FileOfferClick, contextUser: UserInfo, senderID: string): FileRequest {
        return { Click: click, ContextUser: contextUser, SenderID: senderID, LocalDate: LocalDate(turnContext.activity.localTimezone, new Date()) };
    }

    /**
     * Makes the file, gives it a name with the user's date, and sends Teams's card that asks the user
     * to allow the upload.
     */
    private async offerFileUpload(turnContext: TurnContext, request: FileRequest): Promise<void> {
        const file = await this.BuildArtifactFile(request.Click.ArtifactID, request.Click.FileTypeKey, request.ContextUser);
        if (!file) {
            await turnContext.sendActivity('Could not make the file.');
            return;
        }
        const named: ArtifactFile = { ...file, FileName: this.fileNames.Next(file.FileName, request.SenderID, request.LocalDate) };
        const upload: PendingUpload = { File: named, UploadCardID: null, CardSentAt: Date.now() };
        const fileId = this.pendingFiles.Add(upload, request.SenderID);
        const sent = await turnContext.sendActivity({ type: ActivityTypes.Message, attachments: [BuildFileConsentCard(named, fileId)] } as Partial<Activity>);
        upload.UploadCardID = sent?.id ?? null;
    }

    /** Makes the artifact's file of the given type, with the user's permissions. */
    protected async BuildArtifactFile(artifactId: string, fileTypeKey: string, contextUser: UserInfo): Promise<ArtifactFile | null> {
        return BuildArtifactFile(artifactId, fileTypeKey, contextUser);
    }

    /**
     * Handles a click on Allow or Decline on Teams's upload card (a `fileConsent/invoke` activity). On
     * Allow, uploads the file to the user's OneDrive and changes the upload card into the file card.
     * The upload runs in a new turn, so the webhook can answer Teams at once. On Decline, deletes the
     * upload card. Errors are logged and never thrown.
     */
    public async HandleFileConsent(turnContext: TurnContext): Promise<void> {
        try {
            const click = ReadFileConsentClick(turnContext.activity.value as FileConsentCardResponse | undefined);
            if (!click) {
                return;
            }
            const upload = this.pendingFiles.Take(click.FileID, turnContext.activity.from?.id ?? '');
            const cardId = upload?.UploadCardID ?? turnContext.activity.replyToId ?? null;
            const uploadInfo = click.UploadInfo;
            if (!click.Accepted) {
                if (upload && cardId) {
                    await this.deleteUploadCard(turnContext, cardId);
                }
            } else if (!upload || !uploadInfo) {
                await turnContext.sendActivity('This file is no longer available. Ask again to get a new file.');
            } else {
                await this.runInNewTurn(turnContext, (context) => this.uploadFile(context, uploadInfo, upload, cardId), 'the upload of a file');
            }
        } catch (error) {
            LogError('Teams: could not handle the click on a file upload card', undefined, error);
        }
    }

    /**
     * Uploads the file, then changes the upload card into the card that opens it. Sends a message
     * instead when the upload fails, or when OneDrive kept an older file that has the same name.
     */
    private async uploadFile(turnContext: TurnContext, uploadInfo: TeamsUploadInfo, upload: PendingUpload, cardId: string | null): Promise<void> {
        let createdAt: Date | null;
        try {
            createdAt = await UploadFileToTeams(uploadInfo, upload.File.Data);
        } catch (error) {
            LogError('Teams: could not upload the file', undefined, error);
            await turnContext.sendActivity('Could not save the file to your OneDrive. Ask again to get a new file.');
            return;
        }
        if (createdAt && createdAt.getTime() < upload.CardSentAt - CLOCK_DIFFERENCE_TOLERANCE_MS) {
            const text = `Your OneDrive already has a file named ${uploadInfo.name}, so the bot could not save the new file. `
                + 'Click the file button again to get the file with a new name.';
            await this.replaceUploadCard(turnContext, cardId, { type: ActivityTypes.Message, text });
            return;
        }
        await this.replaceUploadCard(turnContext, cardId, { type: ActivityTypes.Message, attachments: [BuildFileInfoCard(uploadInfo)] });
    }

    /**
     * Changes the upload card into the given message. When Teams does not accept the change, posts the
     * message and deletes the upload card.
     */
    private async replaceUploadCard(turnContext: TurnContext, cardId: string | null, message: Partial<Activity>): Promise<void> {
        if (cardId) {
            try {
                await turnContext.updateActivity({ ...message, id: cardId });
                return;
            } catch (error) {
                LogStatus(`Teams: could not change the upload card, so the bot posts a new message: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        await turnContext.sendActivity(message);
        if (cardId) {
            await this.deleteUploadCard(turnContext, cardId);
        }
    }

    /** Deletes the upload card. A failure is logged, because the card does no harm. */
    private async deleteUploadCard(turnContext: TurnContext, cardId: string): Promise<void> {
        try {
            await turnContext.deleteActivity(cardId);
        } catch (error) {
            LogError('Teams: could not delete the upload card', undefined, error);
        }
    }

    /**
     * Update the streaming progress message with the final Adaptive Card.
     * Falls back to sending a new message if the channel doesn't support updates.
     */
    protected async updateFinalMessage(
        originalMessage: IncomingMessage,
        messageId: string,
        response: FormattedResponse
    ): Promise<void> {
        const turnContext = (originalMessage.RawEvent as Record<string, unknown>)['turnContext'] as TurnContext;
        const channelSupportsUpdate = this.channelSupportsUpdate(turnContext);

        if (channelSupportsUpdate) {
            try {
                await turnContext.updateActivity({
                    id: messageId,
                    type: ActivityTypes.Message,
                    attachments: [{
                        contentType: 'application/vnd.microsoft.card.adaptive',
                        content: response.RichPayload
                    }]
                } as Activity);
                return;
            } catch {
                // Fall through to send as new message
            }
        }

        // Fallback: send as new message
        await this.sendFinalMessage(originalMessage, response);
    }

    /**
     * Format agent response as a rich Teams Adaptive Card.
     *
     * When a full `ExecuteAgentResult` is available, builds a rich card with
     * agent header, action buttons, explorer links, and metadata footer.
     * Falls back to basic markdown-to-TextBlock conversion otherwise.
     */
    protected async formatResponse(
        result: ExecuteAgentResult | null,
        agent: MJAIAgentEntityExtended,
        responseText: string,
        metadata?: AgentResponseMetadata
    ): Promise<FormattedResponse> {
        const richPayload = result
            ? BuildRichAdaptiveCard(result, agent, responseText, {
                explorerBaseURL: this.settings.ExplorerBaseURL,
                artifactId: metadata?.ArtifactId,
                conversationId: metadata?.ConversationId,
                report: metadata?.Report,
                preview: metadata?.Preview,
                fileTypes: metadata?.FileTypes,
            })
            : MarkdownToAdaptiveCard(responseText);

        return {
            PlainText: responseText,
            RichPayload: richPayload,
        };
    }

    /**
     * Strip the bot's `<at>` mention from the message text.
     * Teams @mentions use the format `<at>BotName</at>`.
     */
    protected stripBotMention(text: string): string {
        return text.replace(/<at>[^<]+<\/at>/g, '').trim();
    }

    /**
     * Short-lived cache of Teams user ID → email resolved via `TeamsInfo.getMember`.
     * Avoids a Bot Framework roster round-trip on every message while letting new MJ
     * accounts take effect immediately (UserCache is still queried fresh per message).
     */
    private userEmailCache = new Map<string, { email: string; timestamp: number }>();
    /** 5-minute TTL: avoids Bot Framework roster throttling on active chats while picking up UPN/email changes promptly. */
    private static readonly USER_EMAIL_CACHE_TTL_MS = 5 * 60 * 1000;
    /** Memory-safety ceiling for the in-process roster cache (matches CONV_REF_MAX_SIZE); oldest entry is evicted FIFO when exceeded. */
    private static readonly USER_EMAIL_CACHE_MAX_SIZE = 10_000;

    /**
     * Look up the email for a Teams user via `TeamsInfo.getMember`.
     *
     * Teams activities often omit `activity.from.email` and carry only `{ id, name, aadObjectId }`.
     * Calling `TeamsInfo.getMember(turnContext, userId)` resolves `email` / `userPrincipalName`
     * using the bot's existing Bot Framework token (no Microsoft Graph API permission required).
     * Returns `null` for other channels (Web Chat, Emulator) and for Teams activities from a tenant
     * that is not allowed (see {@link IsFromRefusedTenant}).
     *
     * @param platformUserId - Teams user ID (`activity.from.id`).
     * @param message - Incoming message whose `RawEvent.turnContext` provides the active turn.
     * @returns Email address, or `null` if not available.
     */
    protected async lookupUserEmail(platformUserId: string, message?: IncomingMessage): Promise<string | null> {
        const turnContext = (message?.RawEvent as Record<string, unknown> | undefined)?.['turnContext'] as TurnContext | undefined;
        return this.lookupTeamsEmail(platformUserId, turnContext);
    }

    /** Resolves a Teams user's email or UPN through `TeamsInfo.getMember`, with a short cache. */
    private async lookupTeamsEmail(platformUserId: string, turnContext: TurnContext | undefined): Promise<string | null> {
        if (!platformUserId || !turnContext || turnContext.activity?.channelId !== 'msteams') {
            return null;
        }

        const tenantCheck = this.checkActivityTenant(turnContext);
        if (!tenantCheck.allowed || !tenantCheck.tenantId) {
            LogStatus(
                `Teams: refusing user email lookup for '${SanitizeForLog(platformUserId)}' (${tenantCheck.reason})`
            );
            return null;
        }

        const cacheKey = `${tenantCheck.tenantId.toLowerCase()}:${platformUserId}`;
        const cached = this.getCachedUserEmail(cacheKey);
        if (cached) {
            return cached;
        }

        try {
            const member = await TeamsInfo.getMember(turnContext, platformUserId);
            const memberTenantId = member?.tenantId?.trim();
            if (memberTenantId && !this.getAllowedTenantIds().Has(memberTenantId)) {
                LogStatus(
                    `Teams: refusing member '${SanitizeForLog(platformUserId)}' from untrusted tenant`
                );
                return null;
            }

            const email = member?.email?.trim() || member?.userPrincipalName?.trim() || null;
            if (email) {
                this.storeCachedUserEmail(cacheKey, email);
            }
            return email;
        } catch (error) {
            LogStatus(`Teams user email lookup via TeamsInfo.getMember failed for '${SanitizeForLog(platformUserId)}'`);
            LogError('TeamsInfo.getMember failed:', undefined, error);
            return null;
        }
    }

    /**
     * Build the set of trusted Entra ID tenant IDs from `MicrosoftAppTenantId` (or
     * `MICROSOFT_APP_TENANT_ID` env var) and `AllowedTenantIDs`.
     */
    private getAllowedTenantIds(): UUIDSet {
        const allowed = new UUIDSet();
        const primaryTenant = this.settings.MicrosoftAppTenantId?.trim() || process.env.MICROSOFT_APP_TENANT_ID?.trim() || '';
        if (primaryTenant) {
            allowed.Add(primaryTenant);
        }
        if (Array.isArray(this.settings.AllowedTenantIDs)) {
            for (const tid of this.settings.AllowedTenantIDs) {
                const trimmed = tid?.trim();
                if (trimmed) {
                    allowed.Add(trimmed);
                }
            }
        }
        return allowed;
    }

    /**
     * Extract the Entra ID tenant ID from a Bot Framework activity (`conversation.tenantId`
     * or `channelData.tenant.id`).
     */
    private extractActivityTenantId(activity?: Partial<Activity>): string | null {
        const convTenant = activity?.conversation?.tenantId?.trim();
        if (convTenant) {
            return convTenant;
        }
        const channelData = activity?.channelData as { tenant?: { id?: string } } | undefined;
        const cdTenant = channelData?.tenant?.id?.trim();
        return cdTenant || null;
    }

    /**
     * Verify that the activity's Entra tenant is explicitly allowed.
     * Fails closed when no tenant is configured or the activity carries no matching tenant ID.
     */
    private checkActivityTenant(
        turnContext?: TurnContext,
        activityOverride?: Partial<Activity>
    ): { allowed: boolean; tenantId: string | null; reason?: string } {
        const allowedTenants = this.getAllowedTenantIds();
        const activity = turnContext?.activity ?? activityOverride;
        const tenantId = this.extractActivityTenantId(activity);

        if (allowedTenants.Size === 0) {
            return {
                allowed: false,
                tenantId,
                reason: 'no MicrosoftAppTenantId or AllowedTenantIDs configured',
            };
        }
        if (!tenantId) {
            return {
                allowed: false,
                tenantId: null,
                reason: 'activity is missing a tenant ID',
            };
        }
        if (!allowedTenants.Has(tenantId)) {
            return {
                allowed: false,
                tenantId,
                reason: 'activity tenant is not in the configured allow-list',
            };
        }
        return { allowed: true, tenantId };
    }

    private getCachedUserEmail(userId: string): string | null {
        const entry = this.userEmailCache.get(userId);
        if (!entry) return null;
        if (Date.now() - entry.timestamp > TeamsAdapter.USER_EMAIL_CACHE_TTL_MS) {
            this.userEmailCache.delete(userId);
            return null;
        }
        return entry.email;
    }

    private storeCachedUserEmail(userId: string, email: string): void {
        const now = Date.now();
        this.userEmailCache.set(userId, { email, timestamp: now });
        for (const [key, entry] of this.userEmailCache) {
            if (now - entry.timestamp > TeamsAdapter.USER_EMAIL_CACHE_TTL_MS) {
                this.userEmailCache.delete(key);
            }
        }
        if (this.userEmailCache.size > TeamsAdapter.USER_EMAIL_CACHE_MAX_SIZE) {
            const oldest = [...this.userEmailCache.entries()].sort((a, b) => a[1].timestamp - b[1].timestamp);
            for (const [key] of oldest.slice(0, oldest.length - TeamsAdapter.USER_EMAIL_CACHE_MAX_SIZE)) {
                this.userEmailCache.delete(key);
            }
        }
    }

    /**
     * Detect whether the current channel supports `updateActivity`.
     * Real Teams (`msteams`) supports updates; Web Chat (`webchat`) does not.
     * Unknown channels are assumed to support updates (try/catch guards the call).
     */
    private channelSupportsUpdate(turnContext: TurnContext): boolean {
        const channelId = turnContext.activity?.channelId;
        if (channelId === 'webchat' || channelId === 'emulator') {
            return false;
        }
        return true;
    }

    /**
     * Recently processed form activity IDs — prevents double-processing when
     * Web Chat sends both an invoke and a message for the same Action.Submit.
     * Uses timestamps instead of setTimeout for cleanup (avoids timer leaks).
     */
    private recentFormActivityIds = new Map<string, number>();
    private static readonly FORM_DEDUP_TTL_MS = 30_000;

    /**
     * Handle an Adaptive Card Action.Submit from a form rendered in Teams.
     *
     * Extracts field values from `activity.value`, builds the same
     * `@{_mode:"form",...}` payload that Slack uses for modal submissions,
     * and routes through `HandleMessage()` as a synthetic IncomingMessage.
     *
     * Does NOT send a bot acknowledgement message — the agent's own response
     * serves as the acknowledgement, and a bot-authored echo of the form values
     * would pollute the conversation history the agent sees.
     *
     * Returns when the answer is accepted. Teams waits only a few seconds for a card button, so
     * the agent runs after that in a new turn on the same conversation. The sender email is found
     * first, in this turn, where the Teams activity can still be checked.
     */
    public async HandleFormSubmit(turnContext: TurnContext): Promise<void> {
        try {
            const activity = turnContext.activity;

            // Dedup: Web Chat may fire both invoke + message for the same submit
            const activityId = activity.id ?? '';
            if (activityId && this.isRecentFormActivity(activityId)) {
                LogStatus(`Teams form submit: duplicate activity '${activityId}', skipping`);
                return;
            }
            if (activityId) {
                this.recentFormActivityIds.set(activityId, Date.now());
            }

            const formValues = activity.value as Record<string, unknown> | null;
            if (!formValues || formValues['action'] !== 'mj:form_submit') {
                return;
            }

            LogStatus(`Teams form submit: user='${activity.from?.name}', conversation='${activity.conversation?.id}'`);

            // Extract form fields: keys starting with "mj_form_" are input field IDs
            const fields = this.extractFormFields(formValues);
            if (fields.length === 0) {
                LogStatus('Teams form submit: no fields extracted, ignoring');
                return;
            }

            // Build the @{_mode:"form"} message matching Explorer/Slack format
            const formResponse = JSON.stringify({
                _mode: 'form',
                action: 'formSubmit',
                fields,
            });
            const messageText = `@${formResponse}`;

            const senderEmail = this.senderEmailOf(activity)
                ?? await this.lookupTeamsEmail(activity.from?.id ?? '', turnContext)
                ?? undefined;

            // Store conversation reference for proactive messaging
            const conversationRef = TurnContext.getConversationReference(activity);
            this.storeConversationRef(activity.conversation?.id ?? '', conversationRef);

            // Route the answer back to the agent that ASKED, not the default. The form card
            // stamps its owner into the submit payload as `mj_agent` (see
            // buildResponseFormElements) because Teams has no thread history to recover it from.
            // NOT matched out of the answer text: a form answer is arbitrary user input, and
            // name-matching it would let a typed word re-route the reply mid-exchange.
            // Validated against the known agents rather than trusted: the submit payload is
            // client-controlled, and every other producer of MentionedAgentNames yields a name
            // drawn from availableAgents. An unchecked value would reach the "no agent named X"
            // reply, echoing arbitrary text into a shared channel under the bot's identity.
            const claimedAgent = formValues['mj_agent'];
            const formAgentName = typeof claimedAgent === 'string'
                && this.availableAgents.some((a) => a.Name === claimedAgent)
                ? claimedAgent
                : null;

            const incomingMessage: Omit<IncomingMessage, 'RawEvent'> = {
                MessageID: activityId,
                Text: messageText,
                SenderID: activity.from?.id ?? '',
                SenderName: activity.from?.name ?? '',
                SenderEmail: senderEmail,
                ChannelID: activity.channelId ?? '',
                ThreadID: activity.conversation?.id ?? null,
                IsDirectMessage: activity.conversation?.conversationType === 'personal',
                IsBotMention: true,
                MentionedAgentNames: formAgentName ? [formAgentName] : undefined,
                Timestamp: activity.timestamp ? new Date(activity.timestamp) : new Date(),
            };

            await this.runInNewTurn(turnContext, (replyContext) => this.HandleMessage({
                ...incomingMessage,
                RawEvent: { activity, turnContext: replyContext, type: 'form_submit' } as unknown as Record<string, unknown>,
            }), 'the agent run for a form answer');
        } catch (error) {
            LogError('Failed to handle Teams form submission:', undefined, error);
        }
    }

    /**
     * Starts `work` in a new turn on the conversation of `turnContext` and does not wait for it,
     * so the webhook can answer Teams at once. Without a bot adapter, `work` runs in this turn.
     * `workName` names the work in the log when it fails.
     */
    private async runInNewTurn(turnContext: TurnContext, work: (context: TurnContext) => Promise<void>, workName: string): Promise<void> {
        if (!this.botAdapter) {
            await work(turnContext);
            return;
        }
        const reference = TurnContext.getConversationReference(turnContext.activity);
        this.botAdapter.continueConversationAsync(this.botID, reference, work).catch((error: unknown) => {
            LogError(`Teams: ${workName} failed`, undefined, error);
        });
    }

    /**
     * Extract form field values from an Action.Submit activity.value object.
     * Keys starting with "mj_form_" are input field IDs set by the card builder.
     */
    private extractFormFields(
        formValues: Record<string, unknown>
    ): Array<{ name: string; value: string; label: string; displayValue: string }> {
        const fields: Array<{ name: string; value: string; label: string; displayValue: string }> = [];
        for (const [key, val] of Object.entries(formValues)) {
            if (key.startsWith('mj_form_') && val != null && val !== '') {
                const questionId = key.replace('mj_form_', '');
                const strValue = String(val);
                fields.push({
                    name: questionId,
                    value: strValue,
                    label: questionId,
                    displayValue: strValue,
                });
            }
        }
        return fields;
    }

    /**
     * Check if the bot was @mentioned in a Teams activity.
     */
    private hasBotMention(activity: Partial<Activity>): boolean {
        const entities = activity.entities ?? [];
        return entities.some(
            e => e.type === 'mention' &&
                 (e as Record<string, unknown>).mentioned != null &&
                 ((e as Record<string, unknown>).mentioned as Record<string, unknown>)?.id === this.botID
        );
    }

    // ─── TTL helpers ──────────────────────────────────────────────────

    /** Store a conversation reference with TTL-based eviction. */
    private storeConversationRef(conversationId: string, ref: Partial<ConversationReference>): void {
        this.conversationReferences.set(conversationId, { ref, timestamp: Date.now() });
        // Evict expired entries
        const now = Date.now();
        for (const [key, entry] of this.conversationReferences) {
            if (now - entry.timestamp > TeamsAdapter.CONV_REF_TTL_MS) {
                this.conversationReferences.delete(key);
            }
        }
        if (this.conversationReferences.size > TeamsAdapter.CONV_REF_MAX_SIZE) {
            const oldest = [...this.conversationReferences.entries()]
                .sort((a, b) => a[1].timestamp - b[1].timestamp);
            for (const [key] of oldest.slice(0, oldest.length - TeamsAdapter.CONV_REF_MAX_SIZE)) {
                this.conversationReferences.delete(key);
            }
        }
    }

    /** Check if a form activity was recently processed (dedup). */
    private isRecentFormActivity(activityId: string): boolean {
        const timestamp = this.recentFormActivityIds.get(activityId);
        if (timestamp == null) return false;
        if (Date.now() - timestamp > TeamsAdapter.FORM_DEDUP_TTL_MS) {
            this.recentFormActivityIds.delete(activityId);
            return false;
        }
        // Clean up expired entries opportunistically
        for (const [key, ts] of this.recentFormActivityIds) {
            if (Date.now() - ts > TeamsAdapter.FORM_DEDUP_TTL_MS) {
                this.recentFormActivityIds.delete(key);
            }
        }
        return true;
    }
}
