/**
 * @module @memberjunction/messaging-adapters
 * @description Core types shared across all messaging platform adapters.
 */

import { Request } from 'express';
import type { ArtifactFileType } from './artifact-file-exporter.js';

/**
 * Express Request extended with a `rawBody` property.
 * Used for Slack signature verification which requires the original
 * unparsed request body bytes (not a re-stringified version).
 */
export interface RequestWithRawBody extends Request {
    /** The original raw request body as a UTF-8 string. */
    rawBody?: string;
}

/**
 * Configuration for a messaging adapter, passed via the
 * `ServerExtensionConfig.Settings` object in `mj.config.cjs`.
 *
 * @example
 * ```javascript
 * // mj.config.cjs
 * serverExtensions: [{
 *     DriverClass: 'SlackMessagingExtension',
 *     RootPath: '/webhook/slack',
 *     Settings: {
 *         DefaultAgentName: 'Sage',
 *         ContextUserEmail: 'bot@company.com',
 *         BotToken: process.env.SLACK_BOT_TOKEN,
 *         SigningSecret: process.env.SLACK_SIGNING_SECRET,
 *     }
 * }]
 * ```
 */
/** Per-IP rate limit for a messaging extension's HTTP webhook routes. */
export interface WebhookRateLimitSettings {
    /** When false, no limiter is mounted. @default true */
    Enabled?: boolean;
    /** Window length in milliseconds. @default 60000 */
    WindowMs?: number;
    /** Requests allowed per IP per window. @default 1200 */
    MaxRequests?: number;
}

export interface MessagingAdapterSettings {
    /**
     * Default MJ Agent name used when no specific agent is @mentioned.
     * Resolved by name at initialization (e.g., `'Sage'`).
     * This is preferred over a hardcoded UUID since agent IDs differ across installations.
     */
    DefaultAgentName: string;

    /**
     * MJ User email for the adapter's service account, used during initialization
     * (loading metadata and agent definitions).
     *
     * By default (`AllowFallbackUser` omitted or `false`), incoming messages whose
     * sender email cannot be mapped to an active MJ user are refused rather than
     * executed under this service account.
     */
    ContextUserEmail: string;

    /**
     * Allow unmapped platform senders (users whose email cannot be resolved or does
     * not match an active MJ user) to execute agents under `ContextUserEmail`.
     *
     * Defaults to `false` (fail closed) so external guests or unlinked accounts
     * cannot inherit the service account's permissions. Set `true` only for
     * intentionally open dev/demo or public bots.
     *
     * @default false
     */
    AllowFallbackUser?: boolean;

    /**
     * Optional allow-list of MJ Agent IDs this adapter instance may route to
     * (via `@mention`, thread affinity, slash commands, form submissions, and
     * delegation/handoffs).
     *
     * When omitted, any active, directly-discoverable agent the calling user has
     * view and run permission for may be invoked. When specified (including `[]`),
     * only agents whose ID is in this list are reachable; `DefaultAgentName` must
     * also belong to this list when set.
     */
    AllowedAgentIDs?: string[];

    /** Platform-specific bot token for API access. */
    BotToken: string;

    /** Optional signing secret for webhook signature verification (Slack). */
    SigningSecret?: string;

    /** Optional app-level token for Slack Socket Mode connections. */
    AppToken?: string;

    /**
     * Connection mode for platforms that support multiple modes.
     * - `'http'` (default): Standard HTTP webhook endpoint
     * - `'socket'`: WebSocket connection (Slack Socket Mode, no public URL needed)
     */
    ConnectionMode?: 'http' | 'socket';

    /**
     * Maximum number of thread messages to fetch for conversation context.
     * @default 50
     */
    MaxThreadMessages?: number;

    /**
     * Idle timeout in milliseconds before a rolling conversation (DM, Teams group chat,
     * or Teams meeting) automatically starts a fresh MJ Conversation.
     *
     * Measured from the most recent message activity (sliding window), so an active
     * conversation never rolls over mid-session.
     *
     * Defaults to `7200000` (2 hours) for rolling conversations; explicit channel threads
     * keep the 24-hour TTL unless this setting is configured to a shorter duration.
     */
    ConversationIdleTimeoutMs?: number;

    /**
     * Per-IP rate limit on the HTTP webhook routes (Slack events, interactivity and slash
     * commands share one budget). On by default with a generous budget; set `Enabled: false`
     * when a gateway in front of MJAPI already limits these routes. Ignored in Socket Mode.
     */
    WebhookRateLimit?: WebhookRateLimitSettings;

    /**
     * Whether to show typing/thinking indicators while the agent processes.
     * @default true
     */
    ShowTypingIndicator?: boolean;

    /**
     * Minimum interval between streaming message updates in milliseconds.
     * Prevents rate limiting from platform APIs.
     * @default 1000
     */
    StreamingUpdateIntervalMs?: number;

    /**
     * Base URL of the MJ Explorer instance (e.g., `https://explorer.mycompany.com`).
     * When provided, `open:resource` actionable commands become deep-link buttons
     * that open the corresponding entity/record in MJ Explorer.
     * Without this, `open:resource` commands render as informational context blocks.
     */
    ExplorerBaseURL?: string;

    /**
     * Disable automatic agent-to-agent delegation for this extension instance.
     *
     * Delegation is detected three ways (see `detectDelegation`), the third of which SCANS THE
     * REPLY TEXT for delegation phrases plus any known agent name. That makes an orchestrator
     * agent's own self-description ("I can route you to ... Betty") trigger a real handoff, so
     * the user gets a different agent's answer under this bot's identity — with no attribution.
     *
     * Set this on a bot that is pinned to one agent (the one-app-per-agent deployment, where each
     * platform app has its own `DefaultAgentName`): the pinned agent's reply is always what posts.
     *
     * @default false
     */
    DisableDelegation?: boolean;

    /**
     * Pins the adapter to {@link DefaultAgentName}. A message with no thread agent goes to the default
     * agent, and agent names in the message or the thread never select an agent. When the platform gives
     * no thread history (Teams), a follow-up goes to the agent that last answered in the conversation,
     * so after a handoff the agent that took over continues. Agent bots, which serve one agent, set it
     * to true.
     */
    LockToDefaultAgent?: boolean;

    /**
     * Slash command to agent name mapping for Slack.
     * Keys are command names (e.g., `/research`), values are MJ Agent names.
     *
     * @example
     * ```javascript
     * SlashCommands: {
     *     '/research': 'Research Agent',
     *     '/marketing': 'Marketing Agent',
     *     '/sage': 'Sage',
     *     '/skip': 'Skip',
     * }
     * ```
     */
    SlashCommands?: Record<string, string>;

    /**
     * Microsoft App ID for Teams Bot Framework authentication.
     * Only needed for Teams adapters.
     */
    MicrosoftAppId?: string;

    /**
     * Microsoft App Password for Teams Bot Framework authentication.
     * Only needed for Teams adapters.
     */
    MicrosoftAppPassword?: string;

    /**
     * Microsoft App Tenant ID for single-tenant Bot Framework authentication.
     * Required when the Azure Bot is configured as Single Tenant, and also acts
     * as the default trusted Entra ID tenant for Microsoft Teams identity mapping.
     * Falls back to `MICROSOFT_APP_TENANT_ID` env var.
     */
    MicrosoftAppTenantId?: string;

    /**
     * Explicit list of Entra ID (Azure AD) tenant IDs trusted by the Microsoft Teams adapter.
     * On `msteams` channels, activities (and resolved roster members) whose tenant ID is not
     * equal to `MicrosoftAppTenantId` or present in `AllowedTenantIDs` are refused before
     * email-to-user mapping — failing closed when neither is configured.
     */
    AllowedTenantIDs?: string[];

    /**
     * Microsoft App Type: 'SingleTenant', 'MultiTenant', or 'UserAssignedMsi'.
     * Auto-detected from MicrosoftAppTenantId if not set (tenant ID present = SingleTenant).
     */
    MicrosoftAppType?: string;

    /**
     * Teams service URL for messages the app starts in a channel. Only needed for Teams adapters.
     * Defaults to Microsoft's public-cloud global URL `https://smba.trafficmanager.net/teams/`.
     * Set it for a government cloud (for example GCC: `https://smba.infra.gcc.teams.microsoft.com/teams`).
     */
    TeamsServiceUrl?: string;

    /**
     * Default Teams channel ID (`19:...@thread.tacv2`) where failed scheduled job runs are posted, one
     * thread per run. A job that sets `AlertChannel` to `teams:<channel id>` posts to that channel instead.
     * The team ID is the ID of its General channel. When omitted, only jobs that name a channel are posted.
     * Only runs that fail in the same server process are seen. Only needed for Teams adapters.
     */
    JobAlertChannelID?: string;

    /**
     * Where the bot posts a picture of a report (a Component or Report artifact) or of an HTML, SVG
     * or image artifact after its reply. A report picture is made on the server in a headless
     * Chromium browser, with the sender's data permissions. HTML and SVG artifacts, and images too
     * large for a chat, are drawn in the same browser on a page with no scripts and no network
     * access. Everyone in the chat can see the picture, and the platform keeps it with the message.
     * - `'Off'`: no picture.
     * - `'DirectMessages'`: only in direct messages with the bot.
     * - `'AllChats'`: also in group chats and channels.
     *
     * The server must have a Playwright Chromium (`npx playwright install chromium`).
     *
     * @default 'Off'
     */
    ReportPreviewImages?: 'Off' | 'DirectMessages' | 'AllChats';

    /**
     * The reply to a result with an artifact has a button for each file type of MJ Explorer's Export
     * menu: for example Excel, CSV or JSON for data, Word or Markdown for a document, and the
     * original file for a Word file or PDF. On a click, the file is made as the user who clicks. For
     * data, the query runs again with the checks of an ad hoc query in MJ Explorer, for up to 100,000
     * rows. Then Teams asks the user, in their 1:1 chat with the bot, to allow the upload and saves
     * the file to the user's OneDrive. A click in a channel or group chat sends that request to the
     * user's 1:1 chat. The Teams app manifest must set `supportsFiles: true` on the bot.
     *
     * Teams only. The Teams runtime sets it from the bot record (`AppSettings.SendArtifactFiles`,
     * set in MJ Explorer) and ignores a value in the extension settings.
     *
     * @default false
     */
    SendArtifactFiles?: boolean;
}

/**
 * Normalized representation of an incoming message from any messaging platform.
 *
 * Platform adapters convert their platform-specific event payloads into this
 * common format before passing to `BaseMessagingAdapter.HandleMessage()`.
 */
export interface IncomingMessage {
    /** Platform-specific message ID (e.g., Slack `ts`, Teams `activity.id`). */
    MessageID: string;

    /** The text content of the message. */
    Text: string;

    /** Platform-specific user ID of the sender. */
    SenderID: string;

    /** Display name of the sender (may be empty if not available). */
    SenderName: string;

    /** Email of the sender (if available from platform). Used for MJ user lookup. */
    SenderEmail?: string;

    /** Channel/conversation ID where the message was sent. */
    ChannelID: string;

    /** Thread ID for threaded conversations (`null` for top-level messages). */
    ThreadID: string | null;

    /** Whether this is a direct message (DM) to the bot. */
    IsDirectMessage: boolean;

    /** Whether the bot was explicitly @mentioned in the message. */
    IsBotMention: boolean;

    /**
     * Agent names mentioned in the message (parsed from @mentions).
     * Used for multi-agent routing. The first agent in the list is used.
     */
    MentionedAgentNames?: string[];

    /** Timestamp of the message. */
    Timestamp: Date;

    /** Raw platform-specific event payload for adapter-specific logic. */
    RawEvent: Record<string, unknown>;
}

/**
 * Identity information for the agent sending the response.
 * Used by platforms that support per-message identity customization
 * (e.g., Slack's `chat:write.customize` scope).
 */
export interface AgentIdentity {
    /** Display name for the agent (e.g., "Research Agent", "Sage"). */
    Name: string;

    /**
     * HTTPS URL to the agent's avatar image.
     * Must be an HTTPS URL — data URIs and HTTP URLs are not supported
     * by most platforms. If not available, the platform's default bot icon is used.
     */
    IconURL?: string;
}

/**
 * Represents a formatted response ready to send back to the platform.
 * Contains both a plain text fallback and platform-specific rich format.
 */
export interface FormattedResponse {
    /** Plain text fallback (used by screen readers and notification previews). */
    PlainText: string;

    /**
     * Platform-specific rich format payload.
     * - Slack: `{ blocks: BlockKitBlock[] }`
     * - Teams: Adaptive Card JSON
     */
    RichPayload: Record<string, unknown>;

    /** Optional agent identity for per-message branding. */
    AgentIdentity?: AgentIdentity;
}

/**
 * Result of converting thread history to a ChatMessage array.
 */
export interface ThreadHistoryResult {
    /** The converted messages ready for AgentRunner. */
    MessageCount: number;

    /** Number of messages that were truncated due to MaxThreadMessages. */
    TruncatedCount: number;
}

/**
 * Metadata about the conversation and artifact created during agent execution.
 * Passed to `formatResponse()` so platform adapters can include deep links.
 */
export interface AgentResponseMetadata {
    /** MJ Conversation Artifact ID, if one was created from the agent's payload. */
    ArtifactId?: string;
    /** MJ Conversation ID for this interaction. */
    ConversationId?: string;
    /** Set when the artifact is a report, which Explorer runs as a live component. */
    Report?: ReportSummary;
    /** Set when the artifact has a preview that the reply shows. */
    Preview?: ArtifactPreview;
    /** The file types the user can get for the artifact. Empty or unset when the platform offers no files. */
    FileTypes?: ArtifactFileType[];
}

/** The name and description of a report, shown in the reply. */
export interface ReportSummary {
    /** Report title. */
    Title: string;
    /** Short report description, or `null` when the report has none. */
    Description: string | null;
}

/**
 * A preview of a table: query results, a CSV file or a spreadsheet. It holds the first table's column
 * names and first rows, as one-line display text.
 */
export interface DataPreview {
    Kind: 'data';
    /** Artifact title. */
    Title: string;
    /** Number of rows in the full result. */
    TotalRowCount: number;
    /** The query that made the rows, or `null` when the data did not come from SQL. */
    SQL: string | null;
    /** Column names, in display order. */
    Columns: string[];
    /** The first rows. Each row has one display value for each column. */
    Rows: string[][];
    /** Number of tables in the artifact after the first. The preview shows only the first table. */
    MoreTableCount: number;
    /** What a table is called in notes, for example "2 more sheets not shown". Unset means "table". */
    TableNoun?: 'table' | 'sheet';
}

/** A preview of a text artifact: the start of a document, of code, or of plain text. */
export interface TextPreview {
    Kind: 'text';
    /** Artifact title. */
    Title: string;
    /** How the text shows: as formatted Markdown, as code in a code block, or as plain text. */
    Format: 'markdown' | 'code' | 'plain';
    /** The language of code with the name MJ gives its artifact type, for example "SQL". `null` for other formats. */
    Language: string | null;
    /** The start of the content. */
    Text: string;
    /** What the preview leaves out, for example "First 20 of 140 lines.", or `null` when it shows all of it. */
    Note: string | null;
}

/** A preview that describes an artifact in a few facts and a short list, for example a presentation's slide titles. */
export interface SummaryPreview {
    Kind: 'summary';
    /** Artifact title. */
    Title: string;
    /** Short facts, for example "12 slides" or "8 pages". */
    Facts: string[];
    /** Short list items, for example slide titles. Can be empty. */
    Items: string[];
    /** What the list leaves out, for example "4 more slides.", or `null` when the list is complete. */
    Note: string | null;
}

/** What a picture preview draws: an HTML page, or an image file as base64. */
export type PreviewPicture =
    | { Format: 'html'; Html: string }
    | { Format: 'image'; MimeType: string; Data: string };

/**
 * A preview that shows the artifact as a picture. The reply names the artifact and gives its facts;
 * the picture follows in its own message when the chat allows pictures.
 */
export interface PicturePreview {
    Kind: 'picture';
    /** Artifact title. */
    Title: string;
    /** Short facts, for example "PNG image" and "240 KB". */
    Facts: string[];
    Picture: PreviewPicture;
}

/** A short preview of an artifact for a chat reply. The full artifact opens in MJ Explorer. */
export type ArtifactPreview = DataPreview | TextPreview | SummaryPreview | PicturePreview;

/**
 * Section parsed from Markdown content for platform-specific formatting.
 */
export interface MarkdownSection {
    /** Type of section: 'text', 'code', or 'header'. */
    Type: 'text' | 'code' | 'header';

    /** Content of the section. */
    Content: string;
}
