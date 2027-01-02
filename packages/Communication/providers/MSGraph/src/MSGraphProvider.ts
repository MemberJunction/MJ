import {
    AppliedMessageFilters,
    BaseCommunicationProvider,
    CollectInboundHeaders,
    CombineFilterClauses,
    MessageRetrievalCapabilities,
    CreateDraftParams,
    CreateDraftResult,
    ForwardMessageParams,
    ForwardMessageResult,
    GetEventsParams,
    GetEventsResult,
    GetEventsEvent,
    GetFreeBusyParams,
    GetFreeBusyResult,
    FreeBusyScheduleSlot,
    FindMeetingTimesParams,
    FindMeetingTimesResult,
    MeetingTimeSuggestion,
    CreateCalendarEventParams,
    CreateCalendarEventResult,
    UpdateCalendarEventParams,
    UpdateCalendarEventResult,
    RespondToCalendarEventParams,
    RespondToCalendarEventResult,
    CancelCalendarEventParams,
    CancelCalendarEventResult,
    VerifyMailboxAccessParams,
    VerifyMailboxAccessResult,
    GetMessagesParams,
    GetMessagesResult,
    GetSingleMessageParams,
    GetSingleMessageResult,
    BatchMessageOperationFailure,
    CommunicationStructuredError,
    CreateFolderParams,
    CreateFolderResult,
    DEFAULT_MAILBOX_BATCH_CONCURRENCY,
    DeleteMessageParams,
    DeleteMessageResult,
    MoveMessageParams,
    MoveMessageResult,
    ListFoldersParams,
    ListFoldersResult,
    MarkAsReadParams,
    MarkAsReadResult,
    ArchiveMessageParams,
    ArchiveMessageResult,
    NormalizeProviderError,
    ResolveBatchMessageIDs,
    RunBoundedConcurrency,
    SearchMessagesParams,
    SearchMessagesResult,
    ListAttachmentsParams,
    ListAttachmentsResult,
    DownloadAttachmentParams,
    DownloadAttachmentResult,
    MessageFolder,
    MessageAttachment,
    OutboundMessageAttachment,
    ProviderOperation,
    MessageResult,
    ProcessedMessage,
    ProviderCredentialsBase,
    ReplyToMessageParams,
    ReplyToMessageResult,
    resolveCredentialValue,
    validateRequiredCredentials,
    CreateSubscriptionParams,
    RenewSubscriptionParams,
    DeleteSubscriptionParams,
    SubscriptionResult,
    SubscriptionCapabilities,
    SubscriptionChangeType,
    WebhookNotificationInput,
    ParseNotificationResult,
    NormalizedNotification,
    BaseMessageResult,
    CalendarEventChange,
    CalendarAttendeeResponse,
    CalendarCapabilities,
    CalendarEventAttendee,
    CalendarEventResult,
    CalendarOnlineMeetingProvider,
    CalendarShowAs,
    CalendarSummary,
    ListCalendarsParams,
    ListCalendarsResult,
    CalendarTarget,
    CalendarTargetError,
    CalendarUpdateError,
    CancelEventParams,
    CreateEventParams,
    GetEventParams,
    SyncEventsParams,
    SyncEventsResult,
    UpdateEventParams
} from "@memberjunction/communication-types";
import { Client } from '@microsoft/microsoft-graph-client';
import { ClientSecretCredential } from '@azure/identity';
import { TokenCredentialAuthenticationProvider } from "@microsoft/microsoft-graph-client/authProviders/azureTokenCredentials/index.js";
import { Message, Event as GraphEvent } from "@microsoft/microsoft-graph-types";
import { RegisterClass, MJLruCache } from "@memberjunction/global";
import { LogError, LogStatus } from "@memberjunction/core";
import { compile, compiledFunction } from 'html-to-text';
import * as Auth from "./auth";
import * as Config from "./config";
import { BuildGraphEventBody, GraphDeltaPage, GraphInstant, ToCalendarChange, ToCalendarEvent } from "./calendar";

/**
 * Credentials for Microsoft Graph (Azure AD) email provider.
 *
 * @example
 * ```typescript
 * // Use with SendSingleMessage
 * await provider.SendSingleMessage(message, {
 *     tenantId: 'your-tenant-id',
 *     clientId: 'your-client-id',
 *     clientSecret: 'your-client-secret',
 *     accountEmail: 'user@domain.com'
 * });
 *
 * // Override only accountEmail (use env vars for auth)
 * await provider.SendSingleMessage(message, {
 *     accountEmail: 'different-mailbox@domain.com'
 * });
 *
 * // Disable environment fallback
 * await provider.SendSingleMessage(message, {
 *     tenantId: 'your-tenant-id',
 *     clientId: 'your-client-id',
 *     clientSecret: 'your-client-secret',
 *     accountEmail: 'user@domain.com',
 *     disableEnvironmentFallback: true
 * });
 * ```
 */
export interface MSGraphCredentials extends ProviderCredentialsBase {
    /**
     * Azure AD tenant ID (GUID).
     * If not provided, falls back to AZURE_TENANT_ID environment variable.
     */
    tenantId?: string;

    /**
     * Azure AD application (client) ID (GUID).
     * If not provided, falls back to AZURE_CLIENT_ID environment variable.
     */
    clientId?: string;

    /**
     * Azure AD application client secret.
     * If not provided, falls back to AZURE_CLIENT_SECRET environment variable.
     */
    clientSecret?: string;

    /**
     * Email address of the mailbox to send from.
     * If not provided, falls back to AZURE_ACCOUNT_EMAIL environment variable.
     * Can also be overridden via message.From.
     */
    accountEmail?: string;

    /**
     * A bearer token the caller already holds: a delegated user token, or an app token from
     * another registration (the realtime bridge passes its Teams bot token). When set it is used
     * as is and tenantId/clientId/clientSecret are not needed. It is never cached here, so the
     * caller refreshes it. Graph checks its scopes per call: calendar writes need Calendars.ReadWrite.
     */
    accessToken?: string;

    /**
     * Per-user delegated OAuth access token obtained on behalf of the signed-in user.
     * When set, Graph requests authenticate with this static Bearer token (no `ClientSecretCredential`
     * required) and target `/v1.0/me/...` instead of `/v1.0/users/{mailbox}/...`.
     */
    delegatedAccessToken?: string;

    /**
     * When true alongside `accessToken`, routes Graph requests to `/v1.0/me/...` instead of
     * `/v1.0/users/{mailbox}/...`. Always true when `delegatedAccessToken` is supplied; when
     * only `accessToken` is supplied (such as a bot/service token), defaults to `false` unless
     * explicitly set to `true`.
     */
    useDelegatedMeEndpoint?: boolean;

    /**
     * Explicit opt-in required to execute outbound send operations (`SendSingleMessage`,
     * `ReplyToMessage`, `ForwardMessage`) when authenticating with a per-user delegated token.
     * Defaults to `false` so read/draft scopes cannot trigger unintended sends.
     */
    allowDelegatedSend?: boolean;
}

/**
 * Resolved MS Graph credentials.
 *
 * `accountEmail` is OPTIONAL, and deliberately so. The three authentication fields are what a
 * service principal is, and they are what the `Azure Service Principal` credential type declares. A
 * mailbox is not part of a principal — the same credential legitimately drives Azure OpenAI and Blob
 * Storage, where a mailbox means nothing — so requiring one here made every stored credential of
 * that type unusable, since there was no fourth field for an operator to fill in.
 *
 * It is therefore a DEFAULT, resolved per operation by {@link MSGraphProvider.resolveMailbox}, and
 * demanded only where an operation genuinely needs a mailbox and nothing else supplied one.
 */
interface ResolvedMSGraphCredentials {
    tenantId: string;
    clientId: string;
    clientSecret: string;
    accountEmail?: string;
    /** Set only when the caller supplied a token; the three fields above are then empty and unused. */
    accessToken?: string;
    /** When true, user-scoped Graph paths target `/v1.0/me/...` instead of `/v1.0/users/{mailbox}/...`. */
    useDelegatedMeEndpoint?: boolean;
    /** True when the caller explicitly requested delegated `/me` routing (e.g. `delegatedAccessToken`). */
    isExplicitDelegatedToken?: boolean;
    /** Explicit opt-in required before delegated tokens may call send/reply/forward. */
    allowDelegatedSend?: boolean;
}

/**
 * The maximum lifetime, in minutes, that Microsoft Graph allows for a mail-resource
 * change-notification subscription (~3 days). Requested expirations are clamped to this.
 */
/**
 * Format an instant the way an OData `$filter` comparison wants it: ISO-8601, UTC, UNQUOTED.
 *
 * Quoting it makes Graph compare a datetime against a string and reject the request, which is the
 * mistake this exists to keep out of the call sites. `toISOString` is always UTC with a trailing Z
 * regardless of the Date's origin, so a caller passing a local-time Date still filters correctly.
 */
function ODataInstant(when: Date): string {
    return when.toISOString();
}

const MSGRAPH_MAX_SUBSCRIPTION_MINUTES = 4230;

/** A guard against a misbehaving delta stream, not a real limit: a calendar view rarely spans more than a few pages. */
const MSGRAPH_MAX_DELTA_PAGES = 1000;

/** Max pages walked when enumerating mailbox folders via @odata.nextLink to guard against cyclic responses. */
const MSGRAPH_MAX_FOLDER_PAGES = 50;

/** Max child-folder nesting depth walked when indexing a mailbox folder tree to prevent runaway recursion. */
const MSGRAPH_MAX_FOLDER_DEPTH = 10;

/** Default page size requested per Graph /mailFolders or /childFolders call (Graph default is only 10). */
const MSGRAPH_FOLDER_PAGE_SIZE = 100;

/** Short TTL (5 minutes) for cached mailbox folder indexes so newly created folders become visible quickly. */
const MSGRAPH_FOLDER_CACHE_TTL_MS = 5 * 60 * 1000;

/** Graph Prefer header value requesting immutable item IDs that stay stable across folder moves. */
const MSGRAPH_IMMUTABLE_ID_HEADER = 'IdType="ImmutableId"';

/** Normalized metadata for a single Graph mail folder in the per-mailbox folder index. */
interface CachedGraphFolder {
    id: string;
    displayName: string;
    parentFolderId?: string;
    fullPath: string;
}

/** Indexed view of a mailbox's folder hierarchy (top-level and nested child folders). */
interface MailboxFolderIndex {
    folders: CachedGraphFolder[];
    byId: Map<string, CachedGraphFolder>;
    byPathLower: Map<string, CachedGraphFolder>;
    byDisplayNameLower: Map<string, CachedGraphFolder[]>;
}

/** Outcome of resolving GetMessages IncludeFolders / ExcludeFolders against a mailbox. */
interface ResolvedFolderFilterPlan {
    messagesPath: string;
    odataClauses: string[];
    includeApplied: boolean;
    excludeApplied: boolean;
    effectiveIncludeIds: string[];
    shortCircuitEmpty: boolean;
    errorMessage?: string;
    folderIndex: MailboxFolderIndex | null;
}

/** Options carried in {@link CreateSubscriptionParams.ContextData} for MS Graph. */
type MSGraphSubscriptionContext = {
    /**
     * A pre-resolved Graph folder ID to watch. Escape hatch: used verbatim with no
     * resolution call. Takes precedence over `folderName`.
     */
    folderId?: string;
    /**
     * A folder name (well-known alias or custom display name) to watch. Defaults to
     * 'inbox'. Well-known names are passed through with no extra call; custom display
     * names are resolved to an ID via a Graph lookup.
     */
    folderName?: string;
};

/**
 * Implementation of the MS Graph provider for sending and receiving messages.
 *
 * @remarks
 * Microsoft Graph provides full mailbox access. This provider supports:
 * - Sending messages
 * - Fetching messages from inbox
 * - Forwarding messages
 * - Replying to messages
 * - Creating drafts
 *
 * @example
 * ```typescript
 * // Using environment credentials (default)
 * await engine.SendSingleMessage('Microsoft Graph', 'Standard Email', message);
 *
 * // Using per-request credentials
 * await engine.SendSingleMessage('Microsoft Graph', 'Standard Email', message, undefined, false, {
 *     tenantId: 'customer-tenant-id',
 *     clientId: 'customer-client-id',
 *     clientSecret: 'customer-client-secret',
 *     accountEmail: 'customer@domain.com'
 * });
 * ```
 */
@RegisterClass(BaseCommunicationProvider, 'Microsoft Graph')
export class MSGraphProvider extends BaseCommunicationProvider {
    /**
     * Graph filters all three server-side, so none are emulated here — `receivedDateTime`,
     * `isRead`, and `parentFolderId` (or `/mailFolders/{id}/messages`) are native Graph operations.
     */
    public override get MessageRetrieval(): MessageRetrievalCapabilities {
        return { FilterByReceivedDate: true, FilterByUnread: true, FilterByFolder: true };
    }

    private hTMLConverter: compiledFunction;

    /**
     * Cache clients keyed by tenant + clientId. Bounded LRU(100) + 1-hour TTL —
     * prior unbounded `Map` retained credential-derived Graph clients indefinitely
     * in multi-tenant deployments. See audit R2-C3.
     */
    private clientCache: MJLruCache<string, Client> = new MJLruCache<string, Client>({
        maxSize: 100,
        ttlMs: 60 * 60 * 1000,
    });

    /**
     * Short-lived cache of mailbox folder trees keyed by tenant + mailbox (skipped for
     * per-request delegated tokens so separate users on `/me` never collide).
     */
    private folderIndexCache: MJLruCache<string, MailboxFolderIndex> = new MJLruCache<string, MailboxFolderIndex>({
        maxSize: 100,
        ttlMs: MSGRAPH_FOLDER_CACHE_TTL_MS,
    });

    constructor() {
        super();

        this.hTMLConverter = compile({
            wordwrap: 130
        });
    }

    /**
     * Resolves MS Graph credentials from request and environment.
     */
    private resolveCredentials(credentials?: MSGraphCredentials): ResolvedMSGraphCredentials {
        const disableFallback = credentials?.disableEnvironmentFallback ?? false;
        const delegatedToken = credentials?.delegatedAccessToken?.trim();
        const explicitAccessToken = credentials?.accessToken?.trim();
        const accessToken = delegatedToken || explicitAccessToken;
        if (accessToken) {
            // Security: per-user delegated tokens MUST always lock to /v1.0/me and never
            // inherit environment AZURE_ACCOUNT_EMAIL or allow useDelegatedMeEndpoint=false overrides,
            // while plain caller-supplied accessToken retains /v1.0/users/{mailbox} unless opted in.
            const useDelegatedMeEndpoint = delegatedToken ? true : (credentials?.useDelegatedMeEndpoint === true);
            const isExplicitDelegatedToken = Boolean(delegatedToken || credentials?.useDelegatedMeEndpoint === true);
            const accountEmail = delegatedToken
                ? (credentials?.accountEmail?.trim() || undefined)
                : resolveCredentialValue(credentials?.accountEmail, Config.AZURE_ACCOUNT_EMAIL, disableFallback);
            return {
                tenantId: '',
                clientId: '',
                clientSecret: '',
                accountEmail,
                accessToken,
                useDelegatedMeEndpoint,
                isExplicitDelegatedToken,
                allowDelegatedSend: Boolean(credentials?.allowDelegatedSend)
            };
        }

        const tenantId = resolveCredentialValue(credentials?.tenantId, Config.AZURE_TENANT_ID, disableFallback);
        const clientId = resolveCredentialValue(credentials?.clientId, Config.AZURE_CLIENT_ID, disableFallback);
        const clientSecret = resolveCredentialValue(credentials?.clientSecret, Config.AZURE_CLIENT_SECRET, disableFallback);
        const accountEmail = resolveCredentialValue(credentials?.accountEmail, Config.AZURE_ACCOUNT_EMAIL, disableFallback);

        // The THREE authentication fields, which is exactly what a service principal is and exactly
        // what the `Azure Service Principal` credential type declares. `accountEmail` used to be
        // required here, which made every stored credential of that type unusable: there was no
        // fourth field for an operator to fill in, so every operation failed before doing anything.
        // A mailbox is resolved per operation instead — see `resolveMailbox`.
        validateRequiredCredentials(
            { tenantId, clientId, clientSecret },
            ['tenantId', 'clientId', 'clientSecret'],
            'Microsoft Graph'
        );

        return {
            tenantId: tenantId!,
            clientId: clientId!,
            clientSecret: clientSecret!,
            accountEmail: accountEmail!
        };
    }

    /**
     * The mailbox an operation will act on, or a refusal that says how to supply one.
     *
     * WHY THIS THROWS. Every caller interpolates the result into a Graph path. Returning `undefined`
     * would put the literal string "undefined" in the URL and come back as a 404 that reads like
     * "message not found" — a wrong answer that looks like a real one. This package does not enable
     * `strictNullChecks`, so the compiler would not have caught that either.
     *
     * `credentials.accountEmail` is the LAST candidate on purpose: it is a default for the deployment,
     * and anything the caller named for this specific request outranks it.
     */
    private resolveMailbox(operation: string, creds: ResolvedMSGraphCredentials, ...preferred: (string | undefined)[]): string {
        for (const candidate of [...preferred, creds.accountEmail]) {
            if (candidate && candidate.trim() !== '') return candidate.trim();
        }
        if (creds.useDelegatedMeEndpoint) {
            return 'me';
        }
        throw new Error(
            `Microsoft Graph: ${operation} needs a mailbox and none was supplied. Pass one on the ` +
                `request, or set accountEmail on the credential (or AZURE_ACCOUNT_EMAIL) as a default.`
        );
    }

    /**
     * Returns true when the caller explicitly opted into Graph immutable message IDs via
     * `ContextData.UseImmutableId === true`. Opt-in so existing callers remain unaffected.
     */
    private shouldUseImmutableId(contextData?: Record<string, unknown>): boolean {
        return contextData?.UseImmutableId === true;
    }

    /**
     * Returns true when the caller explicitly opted into Graph draft-then-send
     * (`createReply`/`createReplyAll`/`createForward`/`POST /messages` + `PATCH` + `/send`)
     * so stable `id`, `conversationId`, and `internetMessageId` are captured at send time and
     * edited subjects/recipients are sent verbatim. Opt-in so existing callers are unaffected.
     */
    private shouldUseDraftSend(contextData?: Record<string, unknown>): boolean {
        return contextData?.UseDraftSend === true;
    }

    private escapeHtmlForDraftBody(text: string): string {
        return text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;')
            .replace(/\r?\n/g, '<br/>');
    }

    private buildGraphRecipientList(addresses: ReadonlyArray<string>): Array<{ emailAddress: { address: string } }> {
        return addresses
            .map((a) => a.trim())
            .filter((a) => a.length > 0)
            .map((address) => ({ emailAddress: { address } }));
    }

    private mergeDraftBody(
        existingBody: { contentType?: string; content?: string } | undefined,
        plainText: string,
        htmlText?: string
    ): { contentType: 'HTML' | 'Text'; content: string } {
        const existingContent = existingBody?.content ?? '';
        if (existingContent.length > 0) {
            const existingIsHtml = (existingBody?.contentType ?? '').trim().toLowerCase() === 'html';
            if (existingIsHtml || htmlText) {
                const existingHtml = existingIsHtml
                    ? existingContent
                    : `<pre>${this.escapeHtmlForDraftBody(existingContent)}</pre>`;
                const newHtml = htmlText && htmlText.length > 0
                    ? htmlText
                    : `<div>${this.escapeHtmlForDraftBody(plainText)}</div>`;
                return { contentType: 'HTML', content: `${newHtml}<br/>${existingHtml}` };
            }
            return {
                contentType: 'Text',
                content: plainText.length > 0 ? `${plainText}\n\n${existingContent}` : existingContent,
            };
        }
        if (htmlText && htmlText.length > 0) {
            return { contentType: 'HTML', content: htmlText };
        }
        return { contentType: 'Text', content: plainText };
    }

    private async cleanupUnsentDraft(
        client: Client,
        userBaseUri: string,
        draftId: string,
        useImmutableId: boolean
    ): Promise<void> {
        try {
            const safeDraftId = this.encodeSafeGraphSegment(draftId, 'DraftID');
            let deleteReq = client.api(`${userBaseUri}/messages/${safeDraftId}`);
            if (useImmutableId) {
                deleteReq = deleteReq.header('Prefer', MSGRAPH_IMMUTABLE_ID_HEADER);
            }
            await deleteReq.delete();
        } catch (cleanupErr) {
            LogError(`MSGraphProvider failed to delete unsent draft '${draftId}': ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`);
        }
    }

    private buildGraphFileAttachments(
        attachments: ReadonlyArray<OutboundMessageAttachment> | undefined
    ): Array<Record<string, unknown>> {
        if (!attachments || attachments.length === 0) {
            return [];
        }
        return attachments.map((att) => ({
            '@odata.type': '#microsoft.graph.fileAttachment',
            name: att.FileName,
            contentType: att.ContentType,
            contentBytes: att.ContentBase64,
        }));
    }

    private async patchAndSendDraft(
        client: Client,
        userBaseUri: string,
        draft: { id?: string; conversationId?: string; internetMessageId?: string } | undefined,
        patchPayload: Record<string, unknown>,
        useImmutableId: boolean,
        attachments?: ReadonlyArray<OutboundMessageAttachment>
    ): Promise<{ MessageID: string; ThreadID?: string; InternetMessageID?: string }> {
        const draftId = draft?.id?.trim();
        if (!draftId) {
            throw new Error('Microsoft Graph draft creation did not return a message ID.');
        }
        const safeDraftId = this.encodeSafeGraphSegment(draftId, 'DraftID');
        let patched: { id?: string; conversationId?: string; internetMessageId?: string } | undefined;
        try {
            let patchReq = client.api(`${userBaseUri}/messages/${safeDraftId}`);
            if (useImmutableId) {
                patchReq = patchReq.header('Prefer', MSGRAPH_IMMUTABLE_ID_HEADER);
            }
            patched = (await patchReq.patch(patchPayload)) as
                | { id?: string; conversationId?: string; internetMessageId?: string }
                | undefined;

            const graphAttachments = this.buildGraphFileAttachments(attachments);
            for (const att of graphAttachments) {
                let attReq = client.api(`${userBaseUri}/messages/${safeDraftId}/attachments`);
                if (useImmutableId) {
                    attReq = attReq.header('Prefer', MSGRAPH_IMMUTABLE_ID_HEADER);
                }
                await attReq.post(att);
            }
        } catch (patchErr) {
            await this.cleanupUnsentDraft(client, userBaseUri, draftId, useImmutableId);
            throw patchErr;
        }

        let sendReq = client.api(`${userBaseUri}/messages/${safeDraftId}/send`);
        if (useImmutableId) {
            sendReq = sendReq.header('Prefer', MSGRAPH_IMMUTABLE_ID_HEADER);
        }
        await sendReq.post({});

        const finalMessageId = patched?.id?.trim() || draftId;
        const finalThreadId = patched?.conversationId?.trim() || draft?.conversationId?.trim() || undefined;
        const finalInternetMessageId =
            patched?.internetMessageId?.trim() || draft?.internetMessageId?.trim() || undefined;
        return {
            MessageID: finalMessageId,
            ThreadID: finalThreadId,
            InternetMessageID: finalInternetMessageId,
        };
    }

    /**
     * Gets or creates a Graph client for the given credentials.
     * Uses cached client if credentials match environment (default case).
     */
    private getGraphClient(creds: ResolvedMSGraphCredentials): Client {
        // A caller-supplied token wins, and is checked first so it can never fall into the env branch
        // below. Not cached: the token expires and the caller refreshes it, and a client is cheap.
        if (creds.accessToken) {
            const token = creds.accessToken;
            return Client.initWithMiddleware({ authProvider: { getAccessToken: async () => token } });
        }

        // Check if using environment credentials (can use shared client)
        const isEnvCredentials =
            creds.tenantId === Config.AZURE_TENANT_ID &&
            creds.clientId === Config.AZURE_CLIENT_ID &&
            creds.clientSecret === Config.AZURE_CLIENT_SECRET;

        if (isEnvCredentials) {
            // Use the shared Auth.GraphClient for environment credentials
            return Auth.GraphClient;
        }

        // For per-request credentials, use cached client by credential key
        const cacheKey = `${creds.tenantId}:${creds.clientId}`;

        let client = this.clientCache.Get(cacheKey);
        if (!client) {
            const credential = new ClientSecretCredential(
                creds.tenantId,
                creds.clientId,
                creds.clientSecret
            );

            const authProvider = new TokenCredentialAuthenticationProvider(credential, {
                scopes: ['https://graph.microsoft.com/.default'],
            });

            client = Client.initWithMiddleware({ authProvider });
            this.clientCache.Set(cacheKey, client);
        }

        return client;
    }

    /**
     * Gets the API URI for Graph API calls (`/v1.0/users`).
     */
    private getApiUri(): string {
        return Auth.ApiConfig.uri;
    }

    /**
     * Gets the delegated `/v1.0/me` base URI for per-user OAuth calls.
     */
    private getMeApiUri(): string {
        return `${Config.AZURE_GRAPH_ENDPOINT}/v1.0/me`;
    }

    /**
     * Resolves the Graph user resource root: `/v1.0/me` for per-user delegated tokens,
     * or `/v1.0/users/{mailbox}` for application / client-credentials calls.
     */
    private getUserBaseUri(creds: ResolvedMSGraphCredentials, mailbox?: string): string {
        if (creds.useDelegatedMeEndpoint) {
            return this.getMeApiUri();
        }
        return `${this.getApiUri()}/${encodeURIComponent(mailbox ?? '')}`;
    }

    /** Validates a Graph resource ID segment without percent-encoding characters valid inside OData literals (e.g. trailing `=`). */
    private validateSafeGraphSegment(rawSegment: string | undefined, label: string): string {
        const value = (rawSegment ?? '').trim();
        if (!value || value.includes('..') || /[/\\?#]/.test(value)) {
            throw new Error(`Microsoft Graph: Invalid ${label} path segment.`);
        }
        return value;
    }

    /** Validates and encodes a Graph resource ID segment, rejecting path-traversal and query/fragment smuggling. */
    private encodeSafeGraphSegment(rawSegment: string | undefined, label: string): string {
        return encodeURIComponent(this.validateSafeGraphSegment(rawSegment, label));
    }

    /**
     * Flattens a Graph recipient collection (toRecipients/ccRecipients/bccRecipients)
     * into bare email addresses, dropping entries with no resolvable address.
     */
    private extractRecipientAddresses(recipients: Message['toRecipients']): string[] {
        return recipients?.map((recipient) => recipient.emailAddress?.address || '').filter((address) => address.length > 0) || [];
    }

    /** Sent Items folder ID per mailbox, looked up once per provider instance. */
    private readonly sentItemsFolderIds = new Map<string, string | null>();

    /**
     * The ID of a mailbox's Sent Items folder, or null when it cannot be read. Graph returns a
     * message's folder as an opaque `parentFolderId`, so the well-known folder is resolved once.
     */
    private async getSentItemsFolderId(client: Client, mailbox: string, creds?: ResolvedMSGraphCredentials): Promise<string | null> {
        const useCache = !creds?.useDelegatedMeEndpoint && !creds?.accessToken;
        const key = mailbox.toLowerCase();
        if (useCache && this.sentItemsFolderIds.has(key)) {
            return this.sentItemsFolderIds.get(key) ?? null;
        }
        let id: string | null = null;
        try {
            const baseUri = creds ? this.getUserBaseUri(creds, mailbox) : `${this.getApiUri()}/${encodeURIComponent(mailbox)}`;
            const folder = await client.api(`${baseUri}/mailFolders/sentitems`).get();
            id = typeof folder?.id === 'string' ? folder.id : null;
        } catch (ex) {
            LogError(`MS Graph: could not read the Sent Items folder of ${mailbox}; message direction uses sender only`, undefined, ex);
        }
        if (useCache) {
            this.sentItemsFolderIds.set(key, id);
        }
        return id;
    }

    /**
     * Resolve the sender email address for a Microsoft Graph message, falling back cleanly from
     * `from` -> `sender` -> first non-empty `replyTo` address for Exchange Online automatic replies
     * and system messages where Graph omits `from`.
     */
    private resolveMessageFromAddress(message: Message): string {
        const fromAddr = message.from?.emailAddress?.address?.trim();
        if (fromAddr) return fromAddr;
        const senderAddr = message.sender?.emailAddress?.address?.trim();
        if (senderAddr) return senderAddr;
        const replyToAddr = message.replyTo?.find((r) => Boolean(r.emailAddress?.address?.trim()))?.emailAddress?.address?.trim();
        return replyToAddr || '';
    }

    /**
     * #5811 — `Outbound` when the message sits in the mailbox's Sent Items, or when the mailbox being
     * read is its `sender` or `from` (mail sent on someone's behalf has from = that person,
     * sender = this mailbox); otherwise `Inbound`.
     */
    private messageDirection(message: Message, mailbox: string, sentItemsFolderId: string | null): 'Inbound' | 'Outbound' {
        const own = mailbox.toLowerCase();
        if (sentItemsFolderId && message.parentFolderId === sentItemsFolderId) return 'Outbound';
        const sender = message.sender?.emailAddress?.address?.toLowerCase();
        const from = message.from?.emailAddress?.address?.toLowerCase();
        return sender === own || from === own ? 'Outbound' : 'Inbound';
    }

    /** The Sent Items folder ID, fetched only when some message's direction is not already settled by its sender. */
    private async sentItemsFolderIdIfNeeded(client: Client, mailbox: string, messages: Message[], creds?: ResolvedMSGraphCredentials): Promise<string | null> {
        const undecided = messages.some((m) => m.parentFolderId && this.messageDirection(m, mailbox, null) === 'Inbound');
        return undecided ? this.getSentItemsFolderId(client, mailbox, creds) : null;
    }

    /**
     * Sends a single email message via MS Graph.
     *
     * @requires MS Graph Scope: Mail.Send (Application)
     */
    public async SendSingleMessage(
        message: ProcessedMessage,
        credentials?: MSGraphCredentials
    ): Promise<MessageResult> {
        try {
            // Resolve credentials
            const creds = this.resolveCredentials(credentials);
            if (creds.isExplicitDelegatedToken && !creds.allowDelegatedSend) {
                return {
                    Message: message,
                    Success: false,
                    Error: 'Delegated OAuth credentials require explicit allowDelegatedSend=true to send messages.'
                };
            }
            const client = this.getGraphClient(creds);

            // Smart selection: use message.From if provided and different from resolved accountEmail
            // Whatever the caller named outranks the credential default; a request that names
            // neither is refused here rather than sending from "undefined".
            const senderEmail = this.resolveMailbox('SendSingleMessage', creds, message.From);

            if (!message) {
                return {
                    Message: message,
                    Success: false,
                    Error: 'Message is null'
                };
            }

            const sendMail: Record<string, unknown> = {
                message: {
                    subject: message.Subject,
                    body: {
                        contentType: message.ProcessedHTMLBody ? 'HTML' : 'Text',
                        content: message.ProcessedHTMLBody || message.ProcessedBody
                    },
                    toRecipients: (message.ToRecipients && message.ToRecipients.length > 0
                        ? message.ToRecipients
                        : message.To
                          ? [message.To]
                          : []
                    ).map((address) => ({
                        emailAddress: {
                            address
                        }
                    })),
                    ccRecipients: message.CCRecipients?.map((recipient) => ({
                        emailAddress: {
                            address: recipient
                        }
                    })),
                    bccRecipients: message.BCCRecipients?.map((recipient) => ({
                        emailAddress: {
                            address: recipient
                        }
                    }))
                },
                saveToSentItems: message.ContextData?.saveToSentItems ?? false
            };

            if (message.Headers) {
                // Convert Headers (Record<string, string>) to internetMessageHeaders (Array[{key:value}])
                (sendMail.message as Record<string, unknown>).internetMessageHeaders = Object.entries(message.Headers).map(([key, value]) => ({
                    name: key.startsWith('X-') ? key : `X-${key}`,
                    value: value
                }));
            }
            const graphAttachments = this.buildGraphFileAttachments(message.Attachments);
            if (graphAttachments.length > 0) {
                (sendMail.message as Record<string, unknown>).attachments = graphAttachments;
            }

            // Use /me for per-user delegated tokens, or /users/{email} for app credentials
            const userBaseUri: string = this.getUserBaseUri(creds, senderEmail);
            const sendMessagePath: string = `${userBaseUri}/sendMail`;
            const useDraftSend = this.shouldUseDraftSend(message.ContextData);
            const useImmutableId = this.shouldUseImmutableId(message.ContextData);

            // DRY RUN: full pipeline ran (credential resolution/validation, sender selection,
            // complete Graph sendMail payload + headers + API path construction above) — stop at
            // the transport boundary, never calling Microsoft Graph.
            if (message.DryRun) {
                LogStatus(`[DryRun] Microsoft Graph: sendMail payload constructed for ${message.To} — external send skipped`);
                return {
                    Message: message,
                    Success: true,
                    Error: '',
                    DryRun: true
                };
            }

            if (useDraftSend) {
                let createReq = client.api(`${userBaseUri}/messages`);
                if (useImmutableId) {
                    createReq = createReq.header('Prefer', MSGRAPH_IMMUTABLE_ID_HEADER);
                }
                const draft = (await createReq.post(sendMail.message)) as
                    | { id?: string; conversationId?: string; internetMessageId?: string }
                    | undefined;
                const draftId = draft?.id?.trim();
                if (!draftId) {
                    throw new Error('Microsoft Graph draft creation did not return a message ID.');
                }
                const safeDraftId = this.encodeSafeGraphSegment(draftId, 'DraftID');
                let sendReq = client.api(`${userBaseUri}/messages/${safeDraftId}/send`);
                if (useImmutableId) {
                    sendReq = sendReq.header('Prefer', MSGRAPH_IMMUTABLE_ID_HEADER);
                }
                await sendReq.post({});
                return {
                    Message: message,
                    Success: true,
                    Error: '',
                    ProviderMessageID: draftId,
                    ProviderThreadID: draft?.conversationId?.trim() || undefined,
                    InternetMessageID: draft?.internetMessageId?.trim() || undefined,
                };
            }

            await client.api(sendMessagePath).post(sendMail);

            return {
                Message: message,
                Success: true,
                Error: ''
            };
        }
        catch (ex) {
            LogError(ex);
            const isDraftSend = this.shouldUseDraftSend(message?.ContextData);
            return {
                Message: message,
                Success: false,
                Error: isDraftSend
                    ? `Error sending message: ${ex instanceof Error ? ex.message : String(ex)}`
                    : 'Error sending message'
            };
        }
    }

    /**
     * Replies to an email message via MS Graph.
     *
     * @requires MS Graph Scope: Mail.Send (Application)
     */
    public async ReplyToMessage(
        params: ReplyToMessageParams,
        credentials?: MSGraphCredentials
    ): Promise<ReplyToMessageResult> {
        try {
            const creds = this.resolveCredentials(credentials);
            if (creds.isExplicitDelegatedToken && !creds.allowDelegatedSend) {
                return {
                    Success: false,
                    ErrorMessage: 'Delegated OAuth credentials require explicit allowDelegatedSend=true to reply to messages.'
                };
            }
            const safeMessageId = this.encodeSafeGraphSegment(params.MessageID, 'MessageID');
            const client = this.getGraphClient(creds);

            const reply: Record<string, unknown> = {
                message: {
                    toRecipients: (params.Message.ToRecipients && params.Message.ToRecipients.length > 0
                        ? params.Message.ToRecipients
                        : params.Message.To
                          ? [params.Message.To]
                          : []
                    ).map((address) => ({
                        emailAddress: {
                            address
                        }
                    })),
                    ccRecipients: params.Message.CCRecipients?.map((recipient) => ({
                        emailAddress: {
                            address: recipient
                        }
                    })),
                    bccRecipients: params.Message.BCCRecipients?.map((recipient) => ({
                        emailAddress: {
                            address: recipient
                        }
                    }))
                },
                comment: params.Message.ProcessedBody || params.Message.ProcessedHTMLBody
            };

            // `ContextData.Email` FIRST, as eleven sibling operations already read it. Without it this
            // site could only resolve `creds.accountEmail` — which the `Azure Service Principal`
            // credential type declares no property for, and which `disableEnvironmentFallback` removes
            // the environment source for. Reply was therefore unreachable on exactly the stored
            // credential the mailbox rework exists to support.
            const mailbox = this.resolveMailbox('ReplyToMessage', creds, params.ContextData?.Email as string);
            const userBaseUri = this.getUserBaseUri(creds, mailbox);
            const useImmutableId = this.shouldUseImmutableId(params.ContextData);

            if (this.shouldUseDraftSend(params.ContextData)) {
                const actionSegment = params.ContextData?.ReplyAll === true ? 'createReplyAll' : 'createReply';
                let createReq = client.api(`${userBaseUri}/messages/${safeMessageId}/${actionSegment}`);
                if (useImmutableId) {
                    createReq = createReq.header('Prefer', MSGRAPH_IMMUTABLE_ID_HEADER);
                }
                const draft = (await createReq.post({})) as
                    | {
                          id?: string;
                          conversationId?: string;
                          internetMessageId?: string;
                          body?: { contentType?: string; content?: string };
                      }
                    | undefined;
                const toList =
                    params.Message.ToRecipients && params.Message.ToRecipients.length > 0
                        ? params.Message.ToRecipients
                        : params.Message.To
                          ? [params.Message.To]
                          : [];
                const patchPayload: Record<string, unknown> = {
                    toRecipients: this.buildGraphRecipientList(toList),
                    ccRecipients: this.buildGraphRecipientList(params.Message.CCRecipients ?? []),
                    bccRecipients: this.buildGraphRecipientList(params.Message.BCCRecipients ?? []),
                    body: this.mergeDraftBody(
                        draft?.body,
                        params.Message.ProcessedBody || params.Message.Body || '',
                        params.Message.ProcessedHTMLBody || params.Message.HTMLBody || undefined
                    ),
                };
                const explicitSubject = (params.Message.ProcessedSubject || params.Message.Subject || '').trim();
                if (explicitSubject) {
                    patchPayload.subject = explicitSubject;
                }
                const sent = await this.patchAndSendDraft(
                    client,
                    userBaseUri,
                    draft,
                    patchPayload,
                    useImmutableId,
                    params.Message.Attachments
                );
                return {
                    Success: true,
                    Result: sent,
                };
            }

            const replyAttachments = this.buildGraphFileAttachments(params.Message.Attachments);
            if (replyAttachments.length > 0) {
                (reply.message as Record<string, unknown>).attachments = replyAttachments;
            }

            const sendMessagePath: string = `${userBaseUri}/messages/${safeMessageId}/reply`;
            let replyRequest = client.api(sendMessagePath);
            if (useImmutableId) {
                replyRequest = replyRequest.header('Prefer', MSGRAPH_IMMUTABLE_ID_HEADER);
            }
            const result = await replyRequest.post(reply);

            return {
                Success: true,
                Result: result
            };
        }
        catch (ex) {
            LogError(ex);
            return {
                Success: false,
                ErrorMessage: `Error sending message: ${ex instanceof Error ? ex.message : String(ex)}`
            };
        }
    }

    /**
     * Retrieves email messages from a mailbox via MS Graph.
     *
     * @requires MS Graph Scope: Mail.Read (Application), or Mail.ReadWrite if using ContextData.MarkAsRead option
     *
     * `ContextData.Filter` narrows the request alongside the other filters; `ContextData.Expand` is sent
     * as `$expand` (for example `singleValueExtendedProperties($filter=id eq 'String 0x1042')`).
     */
    public async GetMessages(
        params: GetMessagesParams<Record<string, unknown>>,
        credentials?: MSGraphCredentials
    ): Promise<GetMessagesResult<Message>> {
        const creds = this.resolveCredentials(credentials);
        const client = this.getGraphClient(creds);

        const contextData = params.ContextData;
        const emailToUse = this.resolveMailbox('GetMessages', creds, params.Identifier, (contextData?.Email as string));

        const top: number = params.NumMessages;
        const applied: AppliedMessageFilters = {
            ReceivedAfter: false,
            ReceivedBefore: false,
            UnreadOnly: false,
            IncludeFolders: false,
            ExcludeFolders: false,
        };
        const clauses: string[] = [];

        // Use /me for per-user delegated tokens, or /users/{email} for app credentials
        const userBaseUri: string = this.getUserBaseUri(creds, emailToUse);

        const folderPlan = await this.buildFolderFilterPlan(
            client,
            userBaseUri,
            creds,
            emailToUse,
            params.IncludeFolders,
            params.ExcludeFolders
        );
        if (folderPlan.errorMessage) {
            return {
                Success: false,
                Messages: [],
                ErrorMessage: folderPlan.errorMessage,
                AppliedFilters: applied,
            };
        }
        applied.IncludeFolders = folderPlan.includeApplied;
        applied.ExcludeFolders = folderPlan.excludeApplied;

        if (params.UnreadOnly) {
            clauses.push("(isRead eq false)");
            applied.UnreadOnly = true;
        }

        if (params.ReceivedAfter) {
            clauses.push(`(receivedDateTime ge ${ODataInstant(params.ReceivedAfter)})`);
            applied.ReceivedAfter = true;
        }

        if (params.ReceivedBefore) {
            clauses.push(`(receivedDateTime le ${ODataInstant(params.ReceivedBefore)})`);
            applied.ReceivedBefore = true;
        }

        if (folderPlan.shortCircuitEmpty) {
            return {
                Success: true,
                Messages: [],
                AppliedFilters: applied,
            };
        }

        clauses.push(...folderPlan.odataClauses);

        // COMPOSED, not assigned. This branch used to overwrite `filter` outright, so a caller that
        // passed UnreadOnly together with a ContextData.Filter silently lost the UnreadOnly clause
        // and got read mail back. Anything the caller supplies here now narrows alongside the rest.
        if (contextData && contextData.Filter) {
            clauses.push(String(contextData.Filter));
        }

        const filter: string = CombineFilterClauses(clauses, " and ");
        const messagesPath: string = folderPlan.messagesPath;
        // ContextData.Expand is an OData $expand, passed through as given. Activity Sync uses it to read
        // the reply headers and sensitivity as singleValueExtendedProperties in the same request,
        // instead of one more call per message. Absent or blank, the request is exactly as before.
        let request = client.api(messagesPath).filter(filter).top(top);
        const expand = typeof contextData?.Expand === 'string' ? contextData.Expand.trim() : '';
        if (expand) {
            request = request.expand(expand);
        }
        const useImmutableId = this.shouldUseImmutableId(contextData);
        if (useImmutableId) {
            request = request.header('Prefer', MSGRAPH_IMMUTABLE_ID_HEADER);
        }
        const response = await request.get();

        if (!response) {
            return {
                Success: false,
                Messages: []
            };
        }

        const sourceMessages: Record<string, unknown>[] = response.value;

        const messageResults: GetMessagesResult = {
            Success: true,
            SourceData: sourceMessages,
            Messages: [],
            AppliedFilters: applied
        };


        let headers: Record<string, string>[] | null = null;
        // GetHeaders is an async function for one specific message.  I need
        // to resolve all of them into a structure, indexed by sourceMessage.id
        // and then apply that in the mapped message below.
        if (params.IncludeHeaders) {
            const headersPromises = sourceMessages.map((message) =>
                this.GetHeadersWithEmail(client, emailToUse, params, message.id as string | undefined, userBaseUri, useImmutableId)
            );
            headers = await Promise.all(headersPromises);
        }

        const sentItemsFolderId = await this.sentItemsFolderIdIfNeeded(client, emailToUse, sourceMessages as Message[], creds);
        const folderIndexForLookup = folderPlan.folderIndex ?? this.getCachedFolderIndex(creds, emailToUse);
        const singleIncludedFolderId = folderPlan.effectiveIncludeIds.length === 1 ? folderPlan.effectiveIncludeIds[0] : undefined;
        const messages = sourceMessages.map((message: Record<string, unknown>, index: number) => {
            const msgTyped = message as Message;
            const replyTo: string[] = msgTyped.replyTo?.map((replyTo) => replyTo.emailAddress?.address || '') || [];
            const primaryToRecipient: string = replyTo.length > 0 ? replyTo[0] : '';
            const folderId = msgTyped.parentFolderId || singleIncludedFolderId;
            const folderName = folderId && folderIndexForLookup ? folderIndexForLookup.byId.get(folderId)?.displayName : undefined;

            // the blow hokey thing with ReturnAsPlainTex without the t is to have
            // back-compat with the old code when this typo existed

            return {
                From: this.resolveMessageFromAddress(msgTyped),
                To: primaryToRecipient,
                ToRecipients: this.extractRecipientAddresses(msgTyped.toRecipients),
                CCRecipients: this.extractRecipientAddresses(msgTyped.ccRecipients),
                BCCRecipients: this.extractRecipientAddresses(msgTyped.bccRecipients),
                Direction: this.messageDirection(msgTyped, emailToUse, sentItemsFolderId),
                ReplyTo: replyTo,
                Subject: msgTyped.subject || '',
                Body: contextData?.ReturnAsPlainText || contextData?.ReturnAsPlainTex ? this.hTMLConverter(msgTyped.body?.content || '') : msgTyped.body?.content || '',
                ExternalSystemRecordID: msgTyped.id || '',
                ThreadID: msgTyped.conversationId || '',
                FolderID: folderId,
                FolderName: folderName,
                Headers: headers ? headers[index] : null,
                CreatedAt: msgTyped.createdDateTime ? new Date(msgTyped.createdDateTime) : undefined,
                LastModifiedAt: msgTyped.lastModifiedDateTime ? new Date(msgTyped.lastModifiedDateTime) : undefined,
                ReceivedAt: msgTyped.receivedDateTime ? new Date(msgTyped.receivedDateTime) : undefined,
                SentAt: msgTyped.sentDateTime ? new Date(msgTyped.sentDateTime) : undefined,
            };
        });

        messageResults.Messages = messages;

        if (contextData && contextData.MarkAsRead) {
            for (const message of messages) {
                this.MarkMessageAsReadWithEmail(client, emailToUse, message.ExternalSystemRecordID, userBaseUri, useImmutableId);
            }
        }

        return messageResults;
    }

    /**
     * Forwards an email message via MS Graph.
     *
     * @requires MS Graph Scope: Mail.Send (Application)
     */
    public async ForwardMessage(
        params: ForwardMessageParams,
        credentials?: MSGraphCredentials
    ): Promise<ForwardMessageResult> {
        try {
            if (!params.MessageID) {
                return {
                    Success: false,
                    ErrorMessage: 'Message ID not set'
                };
            }

            const creds = this.resolveCredentials(credentials);
            if (creds.isExplicitDelegatedToken && !creds.allowDelegatedSend) {
                return {
                    Success: false,
                    ErrorMessage: 'Delegated OAuth credentials require explicit allowDelegatedSend=true to forward messages.'
                };
            }
            const safeMessageId = this.encodeSafeGraphSegment(params.MessageID, 'MessageID');
            const client = this.getGraphClient(creds);

            const forward: Record<string, unknown> = {
                comment: params.Message,
                toRecipients: params.ToRecipients.map((recipient) => ({
                    emailAddress: {
                        address: recipient
                    }
                })),
                ccRecipients: params.CCRecipients?.map((recipient) => ({
                    emailAddress: {
                        address: recipient
                    }
                })),
                bccRecipients: params.BCCRecipients?.map((recipient) => ({
                    emailAddress: {
                        address: recipient
                    }
                }))
            };

            // Use email address directly in API path
            // Same resolution as ReplyToMessage: a stored Azure Service Principal credential has no
            // accountEmail, so the caller names the mailbox through ContextData.Email (#4322).
            const mailbox = this.resolveMailbox('ForwardMessage', creds, params.ContextData?.Email as string | undefined);
            const userBaseUri = this.getUserBaseUri(creds, mailbox);
            const useImmutableId = this.shouldUseImmutableId(params.ContextData);

            if (this.shouldUseDraftSend(params.ContextData)) {
                let createReq = client.api(`${userBaseUri}/messages/${safeMessageId}/createForward`);
                if (useImmutableId) {
                    createReq = createReq.header('Prefer', MSGRAPH_IMMUTABLE_ID_HEADER);
                }
                const draft = (await createReq.post({})) as
                    | {
                          id?: string;
                          conversationId?: string;
                          internetMessageId?: string;
                          body?: { contentType?: string; content?: string };
                      }
                    | undefined;
                const patchPayload: Record<string, unknown> = {
                    toRecipients: this.buildGraphRecipientList(params.ToRecipients),
                    ccRecipients: this.buildGraphRecipientList(params.CCRecipients ?? []),
                    bccRecipients: this.buildGraphRecipientList(params.BCCRecipients ?? []),
                    body: this.mergeDraftBody(draft?.body, params.Message ?? '', params.HTMLMessage),
                };
                const explicitSubject = (params.Subject ?? '').trim();
                if (explicitSubject) {
                    patchPayload.subject = explicitSubject;
                }
                const sent = await this.patchAndSendDraft(
                    client,
                    userBaseUri,
                    draft,
                    patchPayload,
                    useImmutableId,
                    params.Attachments
                );
                return {
                    Success: true,
                    Result: sent,
                };
            }

            const fwdAttachments = this.buildGraphFileAttachments(params.Attachments);
            if (fwdAttachments.length > 0) {
                forward.message = { attachments: fwdAttachments };
            }

            const sendMessagePath: string = `${userBaseUri}/messages/${safeMessageId}/forward`;
            let forwardRequest = client.api(sendMessagePath);
            if (useImmutableId) {
                forwardRequest = forwardRequest.header('Prefer', MSGRAPH_IMMUTABLE_ID_HEADER);
            }
            const forwardResult = await forwardRequest.post(forward);

            return {
                Success: true,
                Result: forwardResult
            };
        }
        catch (ex) {
            LogError(ex);
            return {
                ErrorMessage: `An Error occurred while forwarding the message: ${ex instanceof Error ? ex.message : String(ex)}`,
                Success: false
            };
        }
    }

    /**
     * Gets headers for a specific message using email address directly.
     * This is the preferred method for new code as it avoids an extra API call to look up the user.
     *
     * @protected
     * @requires MS Graph Scope: Mail.Read (Application)
     */
    protected async GetHeadersWithEmail(
        client: Client,
        emailAddress: string,
        params: GetMessagesParams,
        messageID: string | undefined,
        userBaseUri?: string,
        useImmutableId: boolean = false
    ): Promise<Record<string, string>> {
        if (params.IncludeHeaders && messageID) {
            const safeMessageId = this.encodeSafeGraphSegment(messageID, 'MessageID');
            const base = userBaseUri ?? `${this.getApiUri()}/${encodeURIComponent(emailAddress)}`;
            const messageHeaderPath = `${base}/messages/${safeMessageId}?$select=internetMessageHeaders`;
            let headerRequest = client.api(messageHeaderPath);
            if (useImmutableId) {
                headerRequest = headerRequest.header('Prefer', MSGRAPH_IMMUTABLE_ID_HEADER);
            }
            const messageHeaderResponse = await headerRequest.get();
            return CollectInboundHeaders(messageHeaderResponse.internetMessageHeaders ?? []);
        }
        return {};
    }

    /**
     * Marks a message as read using email address directly.
     * This is the preferred method for new code as it avoids an extra API call to look up the user.
     *
     * @protected
     * @requires MS Graph Scope: Mail.ReadWrite (Application)
     */
    protected async MarkMessageAsReadWithEmail(
        client: Client,
        emailAddress: string,
        messageID: string,
        userBaseUri?: string,
        useImmutableId: boolean = false
    ): Promise<boolean> {
        try {
            const safeMessageId = this.encodeSafeGraphSegment(messageID, 'MessageID');
            const base = userBaseUri ?? `${this.getApiUri()}/${encodeURIComponent(emailAddress)}`;
            const updatePath: string = `${base}/messages/${safeMessageId}`;
            const updatedMessage = {
                isRead: true
            };

            let updateRequest = client.api(updatePath);
            if (useImmutableId) {
                updateRequest = updateRequest.header('Prefer', MSGRAPH_IMMUTABLE_ID_HEADER);
            }
            await updateRequest.update(updatedMessage);
            LogStatus(`Message ${messageID} marked as read`);
            return true;
        }
        catch (ex) {
            LogError(ex);
            return false;
        }
    }

    /**
     * Gets the user account information by making an API call to MS Graph.
     * This method looks up the full User object from the Graph API.
     *
     * @protected
     * @requires MS Graph Scope: User.Read.All (Application) - Required to look up user information
     */
    protected async GetServiceAccountWithClient(client: Client, email: string): Promise<{ id?: string; userPrincipalName?: string } | null> {
        try {
            const endpoint: string = `${this.getApiUri()}/${encodeURIComponent(email)}`;
            const user = await client.api(endpoint).get();

            if (!user) {
                LogError('Error: could not get user info');
                return null;
            }

            const userID: string | undefined = user.id;
            if (!userID) {
                LogError('Error: userID not set for user');
                return null;
            }

            return user;
        } catch (ex) {
            LogError('Error getting service account', undefined, ex);
            return null;
        }
    }

    /**
     * Gets the service account using default client.
     * Caches the result for subsequent calls.
     *
     * @protected
     * @requires MS Graph Scope: User.Read.All (Application) - Required to look up user information
     */
    protected async GetServiceAccount(email?: string): Promise<{ id?: string; userPrincipalName?: string } | null> {
        const accountEmail: string = email || Config.AZURE_ACCOUNT_EMAIL;
        return this.GetServiceAccountWithClient(Auth.GraphClient, accountEmail);
    }

    /**
     * Gets headers for a message using User object (requires prior user lookup).
     * For better performance, consider using GetHeadersWithEmail() instead.
     *
     * @protected
     * @requires MS Graph Scope: Mail.Read (Application)
     */
    protected async GetHeadersWithClient(
        client: Client,
        params: GetMessagesParams,
        user: { id?: string; userPrincipalName?: string },
        messageID: string | undefined
    ): Promise<Record<string, string>> {
        const userId = user.id || user.userPrincipalName;
        if (!userId) {
            return {};
        }

        if (params.IncludeHeaders && messageID) {
            const messageHeaderPath = `${this.getApiUri()}/${encodeURIComponent(userId)}/messages/${messageID}?$select=internetMessageHeaders`;
            const messageHeaderResponse = await client.api(messageHeaderPath).get();
            return CollectInboundHeaders(messageHeaderResponse.internetMessageHeaders ?? []);
        }
        return {};
    }

    /**
     * Gets headers using default client.
     *
     * @protected
     * @requires MS Graph Scope: Mail.Read (Application)
     */
    protected async GetHeaders(params: GetMessagesParams, user: { id?: string; userPrincipalName?: string }, messageID: string | undefined): Promise<Record<string, string>> {
        return this.GetHeadersWithClient(Auth.GraphClient, params, user, messageID);
    }

    /**
     * Marks a message as read using User ID.
     * For better performance, consider using MarkMessageAsReadWithEmail() instead.
     *
     * @protected
     * @requires MS Graph Scope: Mail.ReadWrite (Application)
     */
    protected async MarkMessageAsReadWithClient(client: Client, userID: string, messageID: string): Promise<boolean> {
        try {
            const updatePath: string = `${this.getApiUri()}/${encodeURIComponent(userID)}/messages/${messageID}`;
            const updatedMessage = {
                isRead: true
            };

            await client.api(updatePath).update(updatedMessage);
            LogStatus(`Message ${messageID} marked as read`);
            return true;
        }
        catch (ex) {
            LogError(ex);
            return false;
        }
    }

    /**
     * Marks a message as read using default client.
     *
     * @protected
     * @requires MS Graph Scope: Mail.ReadWrite (Application)
     */
    protected async MarkMessageAsRead(userID: string, messageID: string): Promise<boolean> {
        return this.MarkMessageAsReadWithClient(Auth.GraphClient, userID, messageID);
    }

    /**
     * Creates a draft email message via MS Graph.
     *
     * @requires MS Graph Scope: Mail.ReadWrite (Application)
     */
    public async CreateDraft(
        params: CreateDraftParams,
        credentials?: MSGraphCredentials
    ): Promise<CreateDraftResult> {
        try {
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);

            // Smart selection: use message.From if provided and different from resolved accountEmail
            // Whatever the caller named outranks the credential default; a request that names
            // neither is refused here rather than sending from "undefined".
            const senderEmail = this.resolveMailbox('CreateDraft', creds, params.Message.From);

            // Build message object (similar to SendSingleMessage but saved as draft)
            const draftMessage: Record<string, unknown> = {
                subject: params.Message.ProcessedSubject,
                body: {
                    contentType: params.Message.ProcessedHTMLBody ? 'HTML' : 'Text',
                    content: params.Message.ProcessedHTMLBody || params.Message.ProcessedBody
                },
                toRecipients: (params.Message.ToRecipients && params.Message.ToRecipients.length > 0
                    ? params.Message.ToRecipients
                    : params.Message.To
                      ? [params.Message.To]
                      : []
                ).map(address => ({
                    emailAddress: { address }
                })),
                ccRecipients: params.Message.CCRecipients?.map(recipient => ({
                    emailAddress: { address: recipient }
                })),
                bccRecipients: params.Message.BCCRecipients?.map(recipient => ({
                    emailAddress: { address: recipient }
                }))
            };

            if (params.Message.Headers) {
                // Convert Headers (Record<string, string>) to internetMessageHeaders (Array[{key:value}])
                draftMessage.internetMessageHeaders = Object.entries(params.Message.Headers)
                    .map(([key, value]) => ({
                        name: key.startsWith('X-') ? key : `X-${key}`,
                        value: value
                    }));
            }

            // Create draft by POSTing to messages endpoint (not sendMail)
            const createDraftPath = `${this.getUserBaseUri(creds, senderEmail)}/messages`;
            const result = await client.api(createDraftPath).post(draftMessage);

            LogStatus(`Draft created via MS Graph: ${result.id}`);
            return {
                Success: true,
                DraftID: result.id,
                Result: result
            };
        }
        catch (ex) {
            LogError('Error creating draft via MS Graph', undefined, ex);
            return {
                Success: false,
                ErrorMessage: `Error creating draft: ${ex instanceof Error ? ex.message : String(ex)}`
            };
        }
    }

    // ========================================================================
    // EXTENDED OPERATIONS - MS Graph supports full mailbox access
    // ========================================================================

    /**
     * Reads calendar events for one mailbox.
     *
     * @requires MS Graph Scope: Calendars.Read (Application)
     *
     * TWO ENDPOINTS, AND THE CHOICE IS VISIBLE TO THE CALLER. Graph exposes calendar data two ways
     * and they do not return the same thing:
     *
     *   - `/calendarView` REQUIRES a start and end and EXPANDS recurring series into one entry per
     *     occurrence. A weekly stand-up in a two-week window comes back as two events, each with its
     *     own start time and id.
     *   - `/events` needs no window and does NOT expand. That same stand-up is one row, the series
     *     master, whose start time is whenever the series began - possibly years ago.
     *
     * A caller logging what actually happened wants occurrences; one asking "what meetings exist"
     * may want masters. Silently picking would be a trap, because the two are indistinguishable by
     * inspection - so the window decides, and `RecurrenceExpanded` on the result REPORTS which
     * happened rather than leaving the caller to infer it.
     *
     * CANCELLED EVENTS ARE EXCLUDED BY DEFAULT and cannot be recovered afterwards - Graph does not
     * return them once filtered - so `IncludeCancelled` is honoured before the `$top` cap rather
     * than by discarding rows after the fetch, which would silently shrink the page.
     */
    public override GetCalendarCapabilities(): CalendarCapabilities {
        return {
            SupportsCalendarRead: true,
            SupportsCalendarWrite: true,
            SupportsFreeBusy: true,
            SupportsFindMeetingTimes: true,
            SupportsRSVP: true,
            SupportsRecurrence: true,
            SupportsOnlineMeetingCreation: true,
            OnlineMeetingProvider: 'teams',
            SupportsMultipleCalendars: true,
            SupportsRoomResources: true,
            SupportsIncrementalSync: true,
        };
    }

    /**
     * Lists calendars in the target Microsoft 365 mailbox via `GET /me/calendars` or `/users/{id}/calendars`.
     * @requires MS Graph Scope: Calendars.Read (Delegated or Application)
     */
    public override async ListCalendars(
        params: ListCalendarsParams,
        credentials?: MSGraphCredentials
    ): Promise<ListCalendarsResult> {
        const creds = this.resolveCredentials(credentials);
        const client = this.getGraphClient(creds);
        const mailbox = creds.isExplicitDelegatedToken
            ? 'me'
            : (params.Identifier || creds.accountEmail || (creds.useDelegatedMeEndpoint ? 'me' : undefined));
        if (!mailbox) {
            return {
                Success: false,
                Calendars: [],
                ErrorMessage: 'ListCalendars needs an Identifier (mailbox) or credentials scoped to one.',
            };
        }
        try {
            const maxCalendarPages = 10; // bounded OData pagination ceiling to discover secondary calendars without unbounded Graph paging
            const base = this.getUserBaseUri(creds, mailbox);
            type RawGraphCalendar = {
                id?: string;
                name?: string;
                color?: string;
                isDefaultCalendar?: boolean;
                canEdit?: boolean;
                owner?: { address?: string };
            };
            const rawList: RawGraphCalendar[] = [];
            let nextLink: string | undefined;
            let pageCount = 0;
            do {
                const response: { value?: RawGraphCalendar[]; '@odata.nextLink'?: string } = nextLink
                    ? await client.api(nextLink).get()
                    : await client
                          .api(`${base}/calendars`)
                          .select('id,name,color,isDefaultCalendar,canEdit,owner')
                          .get();
                if (Array.isArray(response?.value)) {
                    rawList.push(...response.value);
                }
                nextLink = typeof response?.['@odata.nextLink'] === 'string' ? response['@odata.nextLink'] : undefined;
                pageCount++;
            } while (nextLink && pageCount < maxCalendarPages);

            const calendars: CalendarSummary[] = rawList
                .filter((c) => Boolean(c.id))
                .map((c) => ({
                    CalendarID: c.id ?? '',
                    Name: c.name ?? 'Calendar',
                    Color: c.color && c.color !== 'auto' ? c.color : undefined,
                    IsPrimary: c.isDefaultCalendar === true,
                    CanEdit: c.canEdit !== false,
                    OwnerEmail: c.owner?.address?.trim().toLowerCase() || undefined,
                }));
            return { Success: true, Calendars: calendars, HasMore: Boolean(nextLink) };
        } catch (err) {
            return {
                Success: false,
                Calendars: [],
                ErrorMessage: `Graph ListCalendars failed for ${mailbox}: ${err instanceof Error ? err.message : String(err)}`,
            };
        }
    }

    public async GetEvents(
        params: GetEventsParams,
        credentials?: MSGraphCredentials
    ): Promise<GetEventsResult> {
        const creds = this.resolveCredentials(credentials);
        const client = this.getGraphClient(creds);

        const contextData = params.ContextData;
        const mailbox = creds.isExplicitDelegatedToken
            ? 'me'
            : (params.Identifier || (contextData?.Email as string) || creds.accountEmail || (creds.useDelegatedMeEndpoint ? 'me' : undefined));
        if (!mailbox) {
            return {
                Success: false,
                Events: [],
                ErrorMessage: 'GetEvents needs an Identifier (mailbox) or credentials scoped to one.'
            };
        }

        const expand = !!params.StartDateTime && !!params.EndDateTime;
        const base = this.getUserBaseUri(creds, mailbox);

        const calendarPathPrefix = params.CalendarID?.trim()
            ? `${base}/calendars/${encodeURIComponent(params.CalendarID.trim())}`
            : base;

        try {
            let request = expand
                ? client
                      .api(`${calendarPathPrefix}/calendarView`)
                      .query({
                          startDateTime: params.StartDateTime!.toISOString(),
                          endDateTime: params.EndDateTime!.toISOString()
                      })
                      .orderby('start/dateTime')
                : client.api(`${calendarPathPrefix}/events`).orderby('lastModifiedDateTime desc');

            // Ask for UTC explicitly rather than relying on it. Graph returns start/end in UTC when no
            // `Prefer: outlook.timezone` is sent, so this changes nothing today — but the default is
            // Microsoft's to change, and every other value would need a tz database to resolve. Saying
            // it makes the mapper's UTC assumption a request rather than a bet. `GraphInstant` keeps
            // its null fallback for the case where a non-UTC zone comes back anyway.
            request = request.header('Prefer', 'outlook.timezone="UTC"');

            // Applied server-side so the $top cap counts only events the caller asked for. Filtering
            // after the fetch would return fewer than NumEvents and look like an empty calendar.
            //
            // $filter AND $orderby TOGETHER ARE ACCEPTED HERE. Outlook's backend requires every
            // $orderby property to also appear in $filter for MESSAGES, returning 400
            // `InefficientFilter` otherwise, and Microsoft's announcement of that rule is titled for
            // Mail, Calendar and Contacts — so this combination looks like it should fail. It does
            // not: both shapes below were sent against a live tenant and returned 200. Recorded here
            // because the unit tests mock the Graph client and can never catch a 400, so the next
            // reader has no way to re-derive it short of running the query again.
            if (!params.IncludeCancelled) {
                request = request.filter('isCancelled eq false');
            }

            const maxEventPages = 5; // bounded pagination ceiling to cover busy windows while bounding Graph latency
            const sourceEvents: Record<string, unknown>[] = [];
            let nextLink: string | undefined;
            let pageCount = 0;
            const limit = params.NumEvents && params.NumEvents > 0 ? params.NumEvents : 0;
            let truncated = false;
            do {
                const response: { value?: Record<string, unknown>[]; '@odata.nextLink'?: string } | null | undefined = nextLink
                    ? await client.api(nextLink).header('Prefer', 'outlook.timezone="UTC"').get()
                    : await request.top(params.NumEvents).get();
                if (!response) {
                    if (pageCount === 0) {
                        return { Success: false, Events: [], ErrorMessage: 'Graph returned no response for the calendar read.' };
                    }
                    truncated = true;
                    break;
                }
                const pageItems = Array.isArray(response.value) ? response.value : [];
                sourceEvents.push(...pageItems);
                nextLink = typeof response['@odata.nextLink'] === 'string' ? response['@odata.nextLink'] : undefined;
                pageCount++;
                if (limit > 0 && sourceEvents.length >= limit) {
                    if (sourceEvents.length > limit || nextLink) truncated = true;
                    sourceEvents.length = limit;
                    break;
                }
            } while (nextLink && pageCount < maxEventPages);
            if (nextLink) truncated = true;

            return {
                Success: true,
                SourceData: sourceEvents,
                RecurrenceExpanded: expand,
                HasMore: truncated,
                Events: sourceEvents.map((e) => this.toGetEventsEvent(e, params.CalendarID))
            };
        } catch (err) {
            // Surfaced, not swallowed into an empty list: a caller advancing a watermark must be able
            // to tell "could not read" from "nothing scheduled".
            return {
                Success: false,
                Events: [],
                ErrorMessage: `Graph calendar read failed for ${mailbox}: ${err instanceof Error ? err.message : String(err)}`
            };
        }
    }

    /**
     * Graph event -> the normalized shape. Lossy by design; `SourceData` keeps the original.
     *
     * A start Graph cannot express as an instant becomes NULL rather than a guess. Graph returns
     * naive local strings plus a separate timeZone, so a value with neither a zone suffix nor a UTC
     * marker genuinely has no instant here, and inventing one would file a meeting at the wrong time.
     */
    private toGetEventsEvent(raw: Record<string, unknown>, calendarId?: string): GetEventsEvent {
        const event = raw as {
            id?: string;
            seriesMasterId?: string;
            iCalUId?: string;
            subject?: string;
            bodyPreview?: string;
            start?: { dateTime?: string; timeZone?: string };
            end?: { dateTime?: string; timeZone?: string };
            isAllDay?: boolean;
            location?: { displayName?: string };
            organizer?: { emailAddress?: { address?: string; name?: string } };
            attendees?: Array<{
                emailAddress?: { address?: string; name?: string };
                type?: string;
                status?: { response?: string };
            }>;
            isCancelled?: boolean;
            onlineMeeting?: { joinUrl?: string };
            onlineMeetingUrl?: string;
            onlineMeetingProvider?: string;
            showAs?: string;
            responseStatus?: { response?: string };
            webLink?: string;
            sensitivity?: string;
            recurrence?: { pattern?: { type?: string; interval?: number } };
            lastModifiedDateTime?: string;
        };

        const organizer = event.organizer?.emailAddress?.address?.trim().toLowerCase() || undefined;
        const attendees = (event.attendees ?? [])
            .map((a) => a.emailAddress?.address?.trim().toLowerCase())
            .filter((a): a is string => !!a && a !== organizer);

        const attendeeDetails: CalendarEventAttendee[] = (event.attendees ?? [])
            .map((a): CalendarEventAttendee | null => {
                const email = a.emailAddress?.address?.trim();
                if (!email) return null;
                return {
                    Email: email,
                    Name: a.emailAddress?.name?.trim() || undefined,
                    Type: a.type?.toLowerCase() === 'optional' ? 'Optional' : 'Required',
                    Response: this.mapGraphResponseStatus(a.status?.response),
                };
            })
            .filter((a): a is CalendarEventAttendee => a !== null);

        const joinUrl = event.onlineMeeting?.joinUrl?.trim() || event.onlineMeetingUrl?.trim() || null;
        const onlineProvider = this.mapGraphOnlineMeetingProvider(event.onlineMeetingProvider, joinUrl);
        const sensitivityLower = (event.sensitivity ?? '').toLowerCase();
        const isPrivate = sensitivityLower === 'private' || sensitivityLower === 'confidential';
        const lastModified = event.lastModifiedDateTime ? new Date(event.lastModifiedDateTime) : null;
        const recurrenceSummary = this.formatGraphRecurrenceSummary(event.recurrence?.pattern);

        return {
            ExternalSystemRecordID: event.id ?? '',
            SeriesID: event.seriesMasterId ?? null,
            ICalUID: event.iCalUId ?? null,
            CalendarID: calendarId?.trim() || undefined,
            Subject: event.subject ?? '',
            Body: event.bodyPreview ?? '',
            StartTime: GraphInstant(event.start),
            EndTime: GraphInstant(event.end),
            IsAllDay: event.isAllDay === true,
            Location: event.location?.displayName ?? null,
            Organizer: organizer,
            OrganizerName: event.organizer?.emailAddress?.name?.trim() || undefined,
            Attendees: [...new Set(attendees)],
            AttendeeDetails: attendeeDetails.length > 0 ? attendeeDetails : undefined,
            IsCancelled: event.isCancelled === true,
            OnlineMeetingUrl: joinUrl,
            OnlineMeetingProvider: onlineProvider,
            ShowAs: this.mapGraphShowAs(event.showAs),
            ResponseStatus: this.mapGraphResponseStatus(event.responseStatus?.response),
            WebLink: event.webLink ?? null,
            IsPrivate: isPrivate || undefined,
            RecurrenceSummary: recurrenceSummary,
            LastModified: lastModified && !Number.isNaN(lastModified.getTime()) ? lastModified : null,
        };
    }

    private mapGraphShowAs(raw: string | undefined): CalendarShowAs | undefined {
        switch ((raw ?? '').toLowerCase()) {
            case 'free': return 'free';
            case 'tentative': return 'tentative';
            case 'busy': return 'busy';
            case 'oof': return 'oof';
            case 'workingelsewhere': return 'workingElsewhere';
            case 'unknown': return 'unknown';
            default: return undefined;
        }
    }

    private mapGraphResponseStatus(raw: string | undefined): CalendarAttendeeResponse {
        switch ((raw ?? '').toLowerCase()) {
            case 'accepted':
            case 'organizer':
                return 'Accepted';
            case 'tentativelyaccepted':
                return 'Tentative';
            case 'declined':
                return 'Declined';
            default:
                return 'None';
        }
    }

    private mapGraphOnlineMeetingProvider(
        providerRaw: string | undefined,
        joinUrl: string | null
    ): CalendarOnlineMeetingProvider | null {
        const lower = (providerRaw ?? '').toLowerCase();
        if (lower.includes('teams')) return 'teams';
        if (joinUrl) {
            let host = '';
            try {
                const parsed = new URL(joinUrl);
                if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return 'other';
                host = parsed.hostname.toLowerCase();
            } catch {
                return 'other';
            }
            if (
                host === 'teams.microsoft.com' ||
                host.endsWith('.teams.microsoft.com') ||
                host === 'teams.live.com' ||
                host.endsWith('.teams.live.com')
            ) {
                return 'teams';
            }
            if (host === 'meet.google.com') return 'google_meet';
            if (host === 'zoom.us' || host.endsWith('.zoom.us')) return 'zoom';
            return 'other';
        }
        return null;
    }

    private formatGraphRecurrenceSummary(pattern: { type?: string; interval?: number } | undefined): string | null {
        if (!pattern?.type) return null;
        const interval = pattern.interval && pattern.interval > 1 ? pattern.interval : 1;
        switch (pattern.type.toLowerCase()) {
            case 'daily': return interval === 1 ? 'Daily' : `Every ${interval} days`;
            case 'weekly': return interval === 1 ? 'Weekly' : `Every ${interval} weeks`;
            case 'absolutemonthly':
            case 'relativemonthly': return interval === 1 ? 'Monthly' : `Every ${interval} months`;
            case 'absoluteyearly':
            case 'relativeyearly': return interval === 1 ? 'Yearly' : `Every ${interval} years`;
            default: return 'Recurring';
        }
    }

    /**
     * Queries free/busy schedule intervals for one or more users via Microsoft Graph
     * `POST /users/{id}/calendar/getSchedule`.
     *
     * @requires MS Graph Scope: Calendars.Read (Application or Delegated)
     */
    public override async GetFreeBusy(
        params: GetFreeBusyParams,
        credentials?: MSGraphCredentials
    ): Promise<GetFreeBusyResult> {
        try {
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const mailbox = this.resolveMailbox(
                'GetFreeBusy',
                creds,
                params.Identifier,
                params.ContextData?.Email as string | undefined,
                params.Schedules[0]
            );

            if (!params.Schedules || params.Schedules.length === 0) {
                return {
                    Success: false,
                    Schedules: [],
                    ErrorMessage: 'GetFreeBusy requires at least one email address in Schedules.'
                };
            }

            const path = `${this.getUserBaseUri(creds, mailbox)}/calendar/getSchedule`;
            const body = {
                schedules: params.Schedules,
                startTime: {
                    dateTime: params.StartDateTime.toISOString(),
                    timeZone: 'UTC'
                },
                endTime: {
                    dateTime: params.EndDateTime.toISOString(),
                    timeZone: 'UTC'
                },
                availabilityViewInterval: params.AvailabilityViewIntervalMinutes ?? 30
            };

            const response = await client
                .api(path)
                .header('Prefer', 'outlook.timezone="UTC"')
                .post(body);

            const rawSchedules: Array<Record<string, unknown>> = response?.value ?? [];
            const schedules: GetFreeBusyResult['Schedules'] = rawSchedules.map((raw) => {
                const scheduleId = String(raw.scheduleId ?? '');
                const errorObj = raw.error as { message?: string } | undefined;
                const rawItems = (raw.scheduleItems as Array<Record<string, unknown>> | undefined) ?? [];
                const slots: FreeBusyScheduleSlot[] = [];
                let unparseableCount = 0;

                for (const item of rawItems) {
                    const start = GraphInstant(
                        item.start as { dateTime?: string; timeZone?: string } | undefined
                    );
                    const end = GraphInstant(
                        item.end as { dateTime?: string; timeZone?: string } | undefined
                    );
                    if (!start || !end) {
                        unparseableCount++;
                        continue;
                    }

                    slots.push({
                        StartTime: start,
                        EndTime: end,
                        Status: this.mapGraphFreeBusyStatus(String(item.status ?? 'busy')),
                        Subject: typeof item.subject === 'string' ? item.subject : undefined
                    });
                }

                const unparseableError = unparseableCount > 0
                    ? `${unparseableCount} schedule item(s) had unparseable timestamps; availability coverage may be incomplete.`
                    : undefined;
                const combinedError = [errorObj?.message, unparseableError].filter(Boolean).join('; ') || undefined;

                return {
                    ScheduleID: scheduleId,
                    AvailabilityView: typeof raw.availabilityView === 'string' ? raw.availabilityView : undefined,
                    Slots: slots,
                    Error: combinedError
                };
            });

            return {
                Success: true,
                Schedules: schedules,
                SourceData: rawSchedules
            };
        } catch (ex) {
            LogError('Error getting free/busy schedule via MS Graph', undefined, ex);
            return {
                Success: false,
                Schedules: [],
                ErrorMessage: `Error getting free/busy schedule: ${ex instanceof Error ? ex.message : String(ex)}`
            };
        }
    }

    private mapGraphFreeBusyStatus(status: string): FreeBusyScheduleSlot['Status'] {
        const normalized = status.trim().toLowerCase();
        if (normalized === 'free') return 'Free';
        if (normalized === 'tentative') return 'Tentative';
        if (normalized === 'oof') return 'OutOfOffice';
        if (normalized === 'workingelsewhere') return 'WorkingElsewhere';
        if (normalized === 'busy') return 'Busy';
        return 'Unknown';
    }

    /**
     * Finds candidate meeting times across attendees via Microsoft Graph
     * `POST /users/{id}/findMeetingTimes`.
     *
     * @requires MS Graph Scope: Calendars.Read.Shared (Delegated) or Calendars.Read (Application where supported)
     */
    public override async FindMeetingTimes(
        params: FindMeetingTimesParams,
        credentials?: MSGraphCredentials
    ): Promise<FindMeetingTimesResult> {
        try {
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const mailbox = this.resolveMailbox(
                'FindMeetingTimes',
                creds,
                params.Identifier,
                params.ContextData?.Email as string | undefined
            );

            const path = `${this.getUserBaseUri(creds, mailbox)}/findMeetingTimes`;
            const body: Record<string, unknown> = {
                attendees: params.Attendees.map((a) => ({
                    type: a.Required === false ? 'optional' : 'required',
                    emailAddress: { address: a.Email }
                })),
                timeConstraint: {
                    activityDomain: 'work',
                    timeSlots: [
                        {
                            start: {
                                dateTime: params.StartDateTime.toISOString(),
                                timeZone: 'UTC'
                            },
                            end: {
                                dateTime: params.EndDateTime.toISOString(),
                                timeZone: 'UTC'
                            }
                        }
                    ]
                },
                meetingDuration: `PT${Math.max(5, Math.round(params.DurationMinutes))}M`,
                maxCandidates: params.MaxCandidates ?? 5,
                minimumAttendeePercentage: params.MinimumAttendeePercentage ?? 100
            };

            const response = await client
                .api(path)
                .header('Prefer', 'outlook.timezone="UTC"')
                .post(body);

            const rawSuggestions: Array<Record<string, unknown>> = response?.meetingTimeSuggestions ?? [];
            const suggestions: MeetingTimeSuggestion[] = [];

            for (const raw of rawSuggestions) {
                const slot = raw.meetingTimeSlot as {
                    start?: { dateTime?: string; timeZone?: string };
                    end?: { dateTime?: string; timeZone?: string };
                } | undefined;
                const start = GraphInstant(slot?.start);
                const end = GraphInstant(slot?.end);
                if (!start || !end) continue;

                const rawAvailability = (raw.attendeeAvailability as Array<Record<string, unknown>> | undefined) ?? [];
                suggestions.push({
                    StartTime: start,
                    EndTime: end,
                    Confidence: typeof raw.confidence === 'number' ? raw.confidence : 0,
                    OrganizerAvailability: typeof raw.organizerAvailability === 'string' ? raw.organizerAvailability : undefined,
                    SuggestionReason: typeof raw.suggestionReason === 'string' ? raw.suggestionReason : undefined,
                    AttendeeAvailability: rawAvailability.map((a) => {
                        const att = a.attendee as { emailAddress?: { address?: string } } | undefined;
                        return {
                            Email: att?.emailAddress?.address ?? '',
                            Availability: this.mapGraphFreeBusyStatus(String(a.availability ?? 'unknown'))
                        };
                    })
                });
            }

            return {
                Success: true,
                Suggestions: suggestions,
                EmptySuggestionsReason: typeof response?.emptySuggestionsReason === 'string'
                    ? response.emptySuggestionsReason
                    : undefined,
                SourceData: response as Record<string, unknown>
            };
        } catch (ex) {
            LogError('Error finding meeting times via MS Graph', undefined, ex);
            return {
                Success: false,
                Suggestions: [],
                ErrorMessage: `Error finding meeting times: ${ex instanceof Error ? ex.message : String(ex)}`
            };
        }
    }

    /**
     * Creates a calendar event (and optionally sends invitations / creates an online meeting)
     * via Microsoft Graph `POST /users/{id}/events`.
     *
     * @requires MS Graph Scope: Calendars.ReadWrite (Application)
     */
    public override async CreateCalendarEvent(
        params: CreateCalendarEventParams,
        credentials?: MSGraphCredentials
    ): Promise<CreateCalendarEventResult> {
        try {
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const mailbox = this.resolveMailbox(
                'CreateCalendarEvent',
                creds,
                params.Identifier,
                params.ContextData?.Email as string | undefined
            );

            const body: Record<string, unknown> = {
                subject: params.Subject,
                start: {
                    dateTime: params.StartTime.toISOString(),
                    timeZone: params.TimeZone ?? 'UTC'
                },
                end: {
                    dateTime: params.EndTime.toISOString(),
                    timeZone: params.TimeZone ?? 'UTC'
                }
            };

            if (params.Body !== undefined) {
                body.body = {
                    contentType: params.IsHTML ? 'HTML' : 'Text',
                    content: params.Body
                };
            }
            if (params.Location) {
                body.location = { displayName: params.Location };
            }
            if (params.Attendees && params.Attendees.length > 0) {
                body.attendees = params.Attendees.map((a) => ({
                    type: a.Required === false ? 'optional' : 'required',
                    emailAddress: {
                        address: a.Email,
                        name: a.Name
                    }
                }));
            }
            if (params.IsOnlineMeeting) {
                body.isOnlineMeeting = true;
                body.onlineMeetingProvider = 'teamsForBusiness';
            }

            if (params.DryRun) {
                LogStatus(`[DryRun] Microsoft Graph: CreateCalendarEvent '${params.Subject}' for ${mailbox} — external call skipped`);
                return {
                    Success: true,
                    DryRun: true,
                    Event: {
                        ExternalSystemRecordID: 'DRY_RUN_EVENT_ID',
                        SeriesID: null,
                        Subject: params.Subject,
                        Body: params.Body ?? '',
                        StartTime: params.StartTime,
                        EndTime: params.EndTime,
                        Location: params.Location ?? null,
                        Organizer: mailbox.toLowerCase(),
                        Attendees: (params.Attendees ?? []).map((a) => a.Email.toLowerCase()),
                        IsCancelled: false
                    },
                    SourceData: body
                };
            }

            const path = `${this.getUserBaseUri(creds, mailbox)}/events`;
            const response = await client
                .api(path)
                .header('Prefer', 'outlook.timezone="UTC"')
                .post(body);

            return {
                Success: true,
                Event: response ? this.toGetEventsEvent(response as Record<string, unknown>) : undefined,
                OnlineMeetingUrl: response?.onlineMeeting?.joinUrl ?? response?.onlineMeetingUrl ?? null,
                SourceData: response as Record<string, unknown>
            };
        } catch (ex) {
            LogError('Error creating calendar event via MS Graph', undefined, ex);
            const structured = NormalizeProviderError({
                ProviderSlug: 'microsoft365',
                Operation: 'CreateCalendarEvent',
                Channel: 'Calendar',
                Error: ex,
                RequiredScopes: ['Calendars.ReadWrite']
            });
            return {
                Success: false,
                ErrorMessage: `Error creating calendar event: ${ex instanceof Error ? ex.message : String(ex)}`,
                StructuredError: structured
            };
        }
    }

    /**
     * Updates an existing calendar event via Microsoft Graph `PATCH /users/{id}/events/{eventId}`.
     *
     * @requires MS Graph Scope: Calendars.ReadWrite (Application)
     */
    public override async UpdateCalendarEvent(
        params: UpdateCalendarEventParams,
        credentials?: MSGraphCredentials
    ): Promise<UpdateCalendarEventResult> {
        try {
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const mailbox = this.resolveMailbox(
                'UpdateCalendarEvent',
                creds,
                params.Identifier,
                params.ContextData?.Email as string | undefined
            );

            const body: Record<string, unknown> = {};
            if (params.Subject !== undefined) {
                body.subject = params.Subject;
            }
            if (params.Body !== undefined) {
                body.body = {
                    contentType: params.IsHTML ? 'HTML' : 'Text',
                    content: params.Body
                };
            }
            if (params.StartTime) {
                body.start = {
                    dateTime: params.StartTime.toISOString(),
                    timeZone: params.TimeZone ?? 'UTC'
                };
            }
            if (params.EndTime) {
                body.end = {
                    dateTime: params.EndTime.toISOString(),
                    timeZone: params.TimeZone ?? 'UTC'
                };
            }
            if (params.Location !== undefined) {
                body.location = { displayName: params.Location };
            }
            if (params.Attendees) {
                body.attendees = params.Attendees.map((a) => ({
                    type: a.Required === false ? 'optional' : 'required',
                    emailAddress: {
                        address: a.Email,
                        name: a.Name
                    }
                }));
            }

            if (params.DryRun) {
                LogStatus(`[DryRun] Microsoft Graph: UpdateCalendarEvent '${params.EventID}' for ${mailbox} — external call skipped`);
                return {
                    Success: true,
                    DryRun: true,
                    SourceData: body
                };
            }

            const path = `${this.getUserBaseUri(creds, mailbox)}/events/${encodeURIComponent(params.EventID)}`;
            const response = await client
                .api(path)
                .header('Prefer', 'outlook.timezone="UTC"')
                .patch(body);

            return {
                Success: true,
                Event: response ? this.toGetEventsEvent(response as Record<string, unknown>) : undefined,
                SourceData: response as Record<string, unknown>
            };
        } catch (ex) {
            LogError('Error updating calendar event via MS Graph', undefined, ex);
            const structured = NormalizeProviderError({
                ProviderSlug: 'microsoft365',
                Operation: 'UpdateCalendarEvent',
                Channel: 'Calendar',
                Error: ex,
                RequiredScopes: ['Calendars.ReadWrite']
            });
            return {
                Success: false,
                ErrorMessage: `Error updating calendar event: ${ex instanceof Error ? ex.message : String(ex)}`,
                StructuredError: structured
            };
        }
    }

    /**
     * Responds to a calendar event invitation (`accept`, `tentativelyAccept`, or `decline`)
     * via Microsoft Graph `POST /users/{id}/events/{eventId}/{accept|tentativelyAccept|decline}`.
     *
     * @requires MS Graph Scope: Calendars.ReadWrite (Application)
     */
    public override async RespondToCalendarEvent(
        params: RespondToCalendarEventParams,
        credentials?: MSGraphCredentials
    ): Promise<RespondToCalendarEventResult> {
        try {
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const mailbox = this.resolveMailbox(
                'RespondToCalendarEvent',
                creds,
                params.Identifier,
                params.ContextData?.Email as string | undefined
            );

            const actionSegment =
                params.Response === 'Accept'
                    ? 'accept'
                    : params.Response === 'TentativelyAccept'
                    ? 'tentativelyAccept'
                    : 'decline';

            const body = {
                comment: params.Comment ?? '',
                sendResponse: params.SendResponse ?? true
            };

            if (params.DryRun) {
                LogStatus(`[DryRun] Microsoft Graph: RespondToCalendarEvent (${actionSegment}) '${params.EventID}' for ${mailbox} — external call skipped`);
                return { Success: true, DryRun: true };
            }

            const explicitCalId = params.CalendarID?.trim();
            const calPrefix =
                explicitCalId && explicitCalId !== 'primary'
                    ? `${this.getUserBaseUri(creds, mailbox)}/calendars/${encodeURIComponent(explicitCalId)}`
                    : this.getUserBaseUri(creds, mailbox);
            const path = `${calPrefix}/events/${encodeURIComponent(params.EventID)}/${actionSegment}`;
            await client.api(path).post(body);
            return { Success: true };
        } catch (ex) {
            LogError('Error responding to calendar event via MS Graph', undefined, ex);
            const structured = NormalizeProviderError({
                ProviderSlug: 'microsoft365',
                Operation: 'RespondToCalendarEvent',
                Channel: 'Calendar',
                Error: ex,
                RequiredScopes: ['Calendars.ReadWrite']
            });
            return {
                Success: false,
                ErrorMessage: `Error responding to calendar event: ${ex instanceof Error ? ex.message : String(ex)}`,
                StructuredError: structured
            };
        }
    }

    /**
     * Cancels a calendar event organized by the mailbox owner via Microsoft Graph
     * `POST /users/{id}/events/{eventId}/cancel`.
     *
     * @requires MS Graph Scope: Calendars.ReadWrite (Application)
     */
    public override async CancelCalendarEvent(
        params: CancelCalendarEventParams,
        credentials?: MSGraphCredentials
    ): Promise<CancelCalendarEventResult> {
        try {
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const mailbox = this.resolveMailbox(
                'CancelCalendarEvent',
                creds,
                params.Identifier,
                params.ContextData?.Email as string | undefined
            );

            const body = {
                comment: params.Comment ?? ''
            };

            if (params.DryRun) {
                LogStatus(`[DryRun] Microsoft Graph: CancelCalendarEvent '${params.EventID}' for ${mailbox} — external call skipped`);
                return { Success: true, DryRun: true };
            }

            const path = `${this.getUserBaseUri(creds, mailbox)}/events/${encodeURIComponent(params.EventID)}/cancel`;
            await client.api(path).post(body);
            return { Success: true };
        } catch (ex) {
            LogError('Error cancelling calendar event via MS Graph', undefined, ex);
            const structured = NormalizeProviderError({
                ProviderSlug: 'microsoft365',
                Operation: 'CancelCalendarEvent',
                Channel: 'Calendar',
                Error: ex,
                RequiredScopes: ['Calendars.ReadWrite']
            });
            return {
                Success: false,
                ErrorMessage: `Error cancelling calendar event: ${ex instanceof Error ? ex.message : String(ex)}`,
                StructuredError: structured
            };
        }
    }

    /**
     * Performs a lightweight preflight check to verify whether the active Microsoft Graph
     * enterprise credential is authorized to read mail and/or calendar for the specified mailbox.
     * Used by enterprise security gates to detect Exchange Application Access Policy restrictions
     * (`ErrorAccessDenied` / 403) before offering personal mailbox or calendar operations.
     */
    public override async VerifyMailboxAccess(
        params: VerifyMailboxAccessParams,
        credentials?: MSGraphCredentials
    ): Promise<VerifyMailboxAccessResult> {
        const creds = this.resolveCredentials(credentials);
        const identifier = params.Identifier?.trim() || (creds.useDelegatedMeEndpoint ? 'me' : '');
        if (!identifier) {
            return {
                Success: false,
                Identifier: '',
                CanReadMail: false,
                CanReadCalendar: false,
                ErrorMessage: 'VerifyMailboxAccess requires a non-empty Identifier (mailbox email).'
            };
        }

        try {
            const client = this.getGraphClient(creds);
            const userBaseUri = this.getUserBaseUri(creds, identifier);
            const checkMail = params.CheckMailRead ?? true;
            const checkCalendar = params.CheckCalendarRead ?? true;

            let canReadMail = false;
            let canReadCalendar = false;
            let mailErrorMessage: string | undefined;
            let calendarErrorMessage: string | undefined;

            if (checkMail) {
                try {
                    const mailPath = `${userBaseUri}/mailFolders/inbox`;
                    await client.api(mailPath).select('id').get();
                    canReadMail = true;
                } catch (mailEx) {
                    mailErrorMessage = mailEx instanceof Error ? mailEx.message : String(mailEx);
                }
            }

            if (checkCalendar) {
                try {
                    const calPath = `${userBaseUri}/calendar`;
                    await client.api(calPath).select('id').get();
                    canReadCalendar = true;
                } catch (calEx) {
                    calendarErrorMessage = calEx instanceof Error ? calEx.message : String(calEx);
                }
            }

            const overallSuccess =
                (!checkMail || canReadMail) &&
                (!checkCalendar || canReadCalendar);

            return {
                Success: overallSuccess,
                Identifier: identifier,
                CanReadMail: canReadMail,
                CanReadCalendar: canReadCalendar,
                MailErrorMessage: mailErrorMessage,
                CalendarErrorMessage: calendarErrorMessage,
                ErrorMessage: overallSuccess
                    ? undefined
                    : [mailErrorMessage, calendarErrorMessage].filter(Boolean).join('; ')
            };
        } catch (ex) {
            const msg = ex instanceof Error ? ex.message : String(ex);
            return {
                Success: false,
                Identifier: identifier,
                CanReadMail: false,
                CanReadCalendar: false,
                ErrorMessage: `Error verifying mailbox access for ${identifier}: ${msg}`
            };
        }
    }

    /**
     * Returns the list of operations supported by MS Graph provider.
     * MS Graph supports all mailbox and calendar operations.
     */
    public override getSupportedOperations(): ProviderOperation[] {
        return [
            'SendSingleMessage',
            'GetMessages',
            'GetSingleMessage',
            'ForwardMessage',
            'ReplyToMessage',
            'CreateDraft',
            'DeleteMessage',
            'MoveMessage',
            'ListFolders',
            'CreateFolder',
            'MarkAsRead',
            'ArchiveMessage',
            'SearchMessages',
            'ListAttachments',
            'DownloadAttachment',
            'CreateSubscription',
            'RenewSubscription',
            'DeleteSubscription',
            'ParseNotification',
            'GetEvents',
            'ListCalendars',
            'CreateEvent',
            'UpdateEvent',
            'CancelEvent',
            'GetEvent',
            'SyncEvents',
            'GetFreeBusy',
            'FindMeetingTimes',
            'CreateCalendarEvent',
            'UpdateCalendarEvent',
            'RespondToCalendarEvent',
            'CancelCalendarEvent',
            'VerifyMailboxAccess'
        ];
    }

    // ========================================================================
    // CALENDAR EVENTS
    // Every call names its mailbox through params.Target; there is no fallback to accountEmail or
    // AZURE_ACCOUNT_EMAIL here, so a meeting never lands in the deployment's service mailbox by
    // accident. Times are requested in UTC (`Prefer: outlook.timezone`), which GraphInstant relies on.
    //
    // Permissions: with the app's own client secret, Graph needs the APPLICATION permission
    // Calendars.ReadWrite (admin-consented; an application access policy can narrow it to some
    // mailboxes). With a caller-supplied accessToken, the token's own scopes apply: Calendars.ReadWrite
    // delegated for a user's token, Calendars.Read for a token that only syncs.
    // ========================================================================

    /**
     * Creates an event. With attendees, Graph sends the invitations from the target mailbox, which
     * becomes the organizer. `IsOnlineMeeting` attaches a Teams meeting.
     */
    public override async CreateEvent(params: CreateEventParams, credentials?: MSGraphCredentials): Promise<CalendarEventResult> {
        return this.calendarCall<CalendarEventResult>('CreateEvent', params.Target, credentials, (message) => ({ Success: false, ErrorMessage: message }), async (client, mailbox) => {
            const calendar = params.Target.CalendarID?.trim();
            const path = calendar ? `${mailbox}/calendars/${encodeURIComponent(calendar)}/events` : `${mailbox}/events`;
            const created: GraphEvent = await client.api(path).header('Prefer', 'outlook.timezone="UTC"').post(BuildGraphEventBody(params.Event));
            return { Success: true, Event: ToCalendarEvent(created) };
        });
    }

    /** Patches the given fields. Graph sends updates to attendees when the organizer changes a meeting. */
    public override async UpdateEvent(params: UpdateEventParams, credentials?: MSGraphCredentials): Promise<CalendarEventResult> {
        const changeError = CalendarUpdateError(params.Changes);
        if (changeError) return { Success: false, ErrorMessage: changeError };
        return this.calendarCall<CalendarEventResult>('UpdateEvent', params.Target, credentials, (message) => ({ Success: false, ErrorMessage: message }), async (client, mailbox) => {
            const path = `${mailbox}/events/${encodeURIComponent(params.ExternalEventID)}`;
            const updated: GraphEvent = await client.api(path).header('Prefer', 'outlook.timezone="UTC"').patch(BuildGraphEventBody(params.Changes));
            return { Success: true, Event: ToCalendarEvent(updated) };
        });
    }

    /**
     * Cancels an event.
     *
     * THE ORGANIZER CANCELS, ANYONE ELSE DELETES. Graph's `cancel` sends attendees a cancellation
     * (with the comment) but refuses a non-organizer with a 400. So the event's `isOrganizer` is read
     * first: the organizer's mailbox cancels, an attendee's mailbox deletes its own copy, which removes
     * it from that calendar only and tells nobody. An event that is already gone (404) counts as
     * cancelled, so a retry after a lost reply does not fail. A 404 for the MAILBOX does not: Graph
     * answers an unknown or mailbox-less user with 404 too, and that cancelled nothing.
     */
    public override async CancelEvent(params: CancelEventParams, credentials?: MSGraphCredentials): Promise<BaseMessageResult> {
        const failure = (message: string, err?: unknown): BaseMessageResult =>
            this.getGraphStatusCode(err) === 404 && !this.isMailboxNotFound(err) ? { Success: true } : { Success: false, ErrorMessage: message };
        return this.calendarCall('CancelEvent', params.Target, credentials, failure, async (client, mailbox) => {
            const path = `${mailbox}/events/${encodeURIComponent(params.ExternalEventID)}`;
            const current: GraphEvent = await client.api(path).select('isOrganizer').get();
            if (current?.isOrganizer === false) {
                await client.api(path).delete();
            } else {
                await client.api(`${path}/cancel`).post({ Comment: params.Comment ?? '' });
            }
            return { Success: true };
        });
    }

    /** Reads one event with each attendee's response. */
    public override async GetEvent(params: GetEventParams, credentials?: MSGraphCredentials): Promise<CalendarEventResult> {
        return this.calendarCall<CalendarEventResult>('GetEvent', params.Target, credentials, (message) => ({ Success: false, ErrorMessage: message }), async (client, mailbox) => {
            const path = `${mailbox}/events/${encodeURIComponent(params.ExternalEventID)}`;
            const event: GraphEvent = await client.api(path).header('Prefer', 'outlook.timezone="UTC"').get();
            return { Success: true, Event: ToCalendarEvent(event) };
        });
    }

    /**
     * Reads changes through `calendarView/delta`.
     *
     * A full sync needs the window (Graph's delta over a calendar view is always bounded); the delta
     * link Graph returns at the end carries that window, so later syncs need only the token. Pages are
     * followed through `@odata.nextLink` until the `@odata.deltaLink`, which is the next token. Graph
     * answers an expired or unknown token with 410 Gone: that comes back as `ResyncRequired`.
     */
    public override async SyncEvents(params: SyncEventsParams, credentials?: MSGraphCredentials): Promise<SyncEventsResult> {
        const failure = (message: string, err?: unknown): SyncEventsResult => ({
            Success: false,
            Changes: [],
            ErrorMessage: message,
            ResyncRequired: !!params.SyncToken && this.isResyncError(err)
        });
        return this.calendarCall('SyncEvents', params.Target, credentials, failure, async (client, mailbox) => {
            const result: SyncEventsResult = { Success: true, Changes: [] };
            let url: string | undefined = params.SyncToken || this.firstDeltaUrl(mailbox, params);
            for (let page = 0; url && page < MSGRAPH_MAX_DELTA_PAGES; page++) {
                const response: GraphDeltaPage = await client.api(url).header('Prefer', 'outlook.timezone="UTC"').get();
                result.Changes.push(...(response?.value ?? []).map(ToCalendarChange));
                result.NextSyncToken = response?.['@odata.deltaLink'];
                url = result.NextSyncToken ? undefined : response?.['@odata.nextLink'];
            }
            if (!result.NextSyncToken) return failure('Graph delta read ended without a deltaLink; nothing was applied.');
            for (let i = 0; i < result.Changes.length; i++) {
                if (result.Changes[i].Kind === 'Removed') result.Changes[i] = await this.confirmRemoval(client, mailbox, result.Changes[i]);
            }
            return result;
        });
    }

    /**
     * Graph lists under `@removed` both an event that was deleted and one added, moved or changed
     * OUTSIDE the delta's window (see Graph's event: delta). A caller that took every tombstone as a
     * deletion would cancel a meeting that was only rescheduled past the window. So each one is read:
     * a 404 is a real removal, anything found comes back as an upsert of the event as it is now.
     *
     * ponytail: one GET per tombstone; batch them (Graph $batch, 20 per call) if a calendar's syncs
     * ever carry many.
     */
    private async confirmRemoval(client: Client, mailbox: string, change: CalendarEventChange): Promise<CalendarEventChange> {
        try {
            const path = `${mailbox}/events/${encodeURIComponent(change.ExternalEventID)}`;
            const event: GraphEvent = await client.api(path).header('Prefer', 'outlook.timezone="UTC"').get();
            return { Kind: 'Upserted', ExternalEventID: change.ExternalEventID, Event: ToCalendarEvent(event) };
        } catch (err) {
            if (this.getGraphStatusCode(err) === 404) return change;
            throw err;
        }
    }

    /** The first page of a full delta read. Throws when there is no window, which the caller reports. */
    private firstDeltaUrl(mailbox: string, params: SyncEventsParams): string {
        if (!params.WindowStart || !params.WindowEnd) {
            throw new Error('a full sync (no SyncToken) needs WindowStart and WindowEnd: Graph only syncs a bounded calendar view');
        }
        const calendar = params.Target.CalendarID?.trim();
        const view = calendar ? `${mailbox}/calendars/${encodeURIComponent(calendar)}/calendarView/delta` : `${mailbox}/calendarView/delta`;
        const start = encodeURIComponent(params.WindowStart.toISOString());
        const end = encodeURIComponent(params.WindowEnd.toISOString());
        return `${view}?startDateTime=${start}&endDateTime=${end}`;
    }

    /** True when a Graph 404 is about the mailbox (no such user, or no Exchange mailbox), not the item. */
    private isMailboxNotFound(err: unknown): boolean {
        const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
        return code === 'ErrorInvalidUser' || code === 'MailboxNotEnabledForRESTAPI';
    }

    /** True when Graph refused a delta token as expired or unknown, so the caller must start over. */
    private isResyncError(err: unknown): boolean {
        if (this.getGraphStatusCode(err) === 410) return true;
        const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
        return /syncState|resyncRequired/i.test(code);
    }

    /**
     * The shared shape of every calendar call: refuse a missing target before any I/O, build the
     * client and the mailbox path from the target alone, and turn a thrown error into a result.
     */
    private async calendarCall<T extends BaseMessageResult>(
        operation: string,
        target: CalendarTarget | undefined,
        credentials: MSGraphCredentials | undefined,
        failure: (message: string, err?: unknown) => T,
        work: (client: Client, mailboxPath: string) => Promise<T>
    ): Promise<T> {
        const refusal = CalendarTargetError(operation, target);
        if (refusal || !target) return failure(refusal ?? `${operation} needs a Target.`);
        const identifier = target.Identifier.trim();
        try {
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const mailboxPath = creds.isExplicitDelegatedToken
                ? this.getMeApiUri()
                : `${this.getApiUri()}/${encodeURIComponent(identifier)}`;
            return await work(client, mailboxPath);
        } catch (err) {
            return failure(`Microsoft Graph ${operation} failed for ${identifier}: ${err instanceof Error ? err.message : String(err)}`, err);
        }
    }

    // ========================================================================
    // PUSH-NOTIFICATION SUBSCRIPTIONS
    // Graph change-notification subscriptions. CRUD rides the existing authenticated
    // client; ParseNotification is pure (no client, no network). The provider is
    // stateless - the consumer persists subscription IDs/expirations/secrets.
    // ========================================================================

    /**
     * Builds the base URL for Graph subscription resources. Subscriptions live at the
     * Graph service root (`/v1.0/subscriptions`), NOT under the users-rooted
     * {@link getApiUri}. Built from `AZURE_GRAPH_ENDPOINT` so sovereign-cloud overrides
     * are honored.
     */
    private getSubscriptionsUri(): string {
        return `${Config.AZURE_GRAPH_ENDPOINT}/v1.0/subscriptions`;
    }

    /**
     * Resolves the Graph `resource` folder segment for a subscription. Returns the
     * segment to embed in `mailFolders('<segment>')`, or `null` when a custom folder name
     * could not be resolved to an ID.
     *
     * Hot path first: an explicit `folderId` is used verbatim, and a well-known folder
     * name is passed through - both with zero extra Graph calls. Only a custom display
     * name incurs a resolution lookup.
     */
    private async resolveSubscriptionFolderSegment(
        client: Client,
        mailboxId: string,
        context?: MSGraphSubscriptionContext,
        creds?: ResolvedMSGraphCredentials
    ): Promise<string | null> {
        if (context?.folderId) {
            return context.folderId;
        }
        const folderName = context?.folderName || 'inbox';
        const wellKnown = this.resolveWellKnownFolder(folderName);
        if (wellKnown) {
            return wellKnown;
        }
        // Custom display name - resolve to an ID rather than subscribing to a guessed path.
        return await this.findSystemFolder(client, mailboxId, folderName, creds);
    }

    /**
     * Creates a Microsoft Graph change-notification subscription for messages in a
     * mailbox folder. Graph validates the notification endpoint synchronously during
     * this call (it must echo the validation token), so an unreachable/incorrect endpoint
     * surfaces here as a Graph error.
     *
     * @requires MS Graph Scope: Mail.Read (Application)
     * @param params - What to watch, where to notify, and the clientState secret
     * @param credentials - Optional credentials override for this request
     * @returns Promise<SubscriptionResult> - Subscription ID and expiration on success
     */
    public override async CreateSubscription(
        params: CreateSubscriptionParams,
        credentials?: MSGraphCredentials
    ): Promise<SubscriptionResult> {
        // Fail-fast input validation (before any Graph call).
        if (!params.ClientState) {
            return { Success: false, ErrorMessage: 'CreateSubscription requires a non-empty ClientState' };
        }
        if (params.ClientState.length > 128) {
            return { Success: false, ErrorMessage: `ClientState exceeds Microsoft Graph's 128-character limit (got ${params.ClientState.length})` };
        }
        if (!params.NotificationUrl || !params.NotificationUrl.toLowerCase().startsWith('https://')) {
            return { Success: false, ErrorMessage: 'NotificationUrl must be an https:// URL' };
        }
        if (params.LifecycleNotificationUrl && !params.LifecycleNotificationUrl.toLowerCase().startsWith('https://')) {
            return { Success: false, ErrorMessage: 'LifecycleNotificationUrl must be an https:// URL' };
        }
        if (!params.ChangeTypes || params.ChangeTypes.length === 0) {
            return { Success: false, ErrorMessage: 'CreateSubscription requires at least one ChangeType' };
        }

        try {
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const mailboxId = this.resolveMailbox('CreateSubscription', creds, params.Identifier);
            const context = params.ContextData as MSGraphSubscriptionContext | undefined;

            const folderSegment = await this.resolveSubscriptionFolderSegment(client, mailboxId, context, creds);
            if (!folderSegment) {
                return {
                    Success: false,
                    ErrorMessage: `Could not resolve folder '${context?.folderName}' for mailbox '${mailboxId}'`
                };
            }

            const safeFolderSegment = this.validateSafeGraphSegment(folderSegment, 'FolderID').replace(/'/g, "''");
            const resourcePath = creds.useDelegatedMeEndpoint
                ? `/me/mailFolders('${safeFolderSegment}')/messages`
                : `/users/${mailboxId}/mailFolders('${safeFolderSegment}')/messages`;
            const body: Record<string, unknown> = {
                changeType: params.ChangeTypes.join(','),
                notificationUrl: params.NotificationUrl,
                resource: resourcePath,
                clientState: params.ClientState,
                expirationDateTime: this.clampExpiration(params.RequestedExpiration)
            };
            if (params.LifecycleNotificationUrl) {
                body.lifecycleNotificationUrl = params.LifecycleNotificationUrl;
            }

            const resp = await client.api(this.getSubscriptionsUri()).post(body);
            return {
                Success: true,
                SubscriptionID: resp?.id,
                ExpiresAt: resp?.expirationDateTime ? new Date(resp.expirationDateTime) : undefined,
                Result: resp
            };
        } catch (ex) {
            LogError('Error creating subscription via MS Graph', undefined, ex);
            return {
                Success: false,
                ErrorMessage: `Error creating subscription: ${ex instanceof Error ? ex.message : String(ex)}`
            };
        }
    }

    /**
     * Renews an existing Graph subscription before it expires. The caller MUST pass
     * credentials for the same app registration that created the subscription - Graph
     * subscriptions are visible only to their creator, so a credential mismatch surfaces
     * as a 404.
     *
     * @requires MS Graph Scope: Mail.Read (Application)
     * @param params - The subscription ID and requested new expiration
     * @param credentials - Optional credentials override for this request
     * @returns Promise<SubscriptionResult> - The renewed expiration on success
     */
    public override async RenewSubscription(
        params: RenewSubscriptionParams,
        credentials?: MSGraphCredentials
    ): Promise<SubscriptionResult> {
        try {
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const safeSubId = this.encodeSafeGraphSegment(params.SubscriptionID, 'SubscriptionID');
            const resp = await client.api(`${this.getSubscriptionsUri()}/${safeSubId}`).patch({
                expirationDateTime: this.clampExpiration(params.RequestedExpiration)
            });
            return {
                Success: true,
                SubscriptionID: resp?.id ?? params.SubscriptionID,
                ExpiresAt: resp?.expirationDateTime ? new Date(resp.expirationDateTime) : undefined,
                Result: resp
            };
        } catch (ex) {
            if (this.getGraphStatusCode(ex) === 404) {
                LogError(`Subscription '${params.SubscriptionID}' not found during renewal - expired or created under different credentials`);
                return {
                    Success: false,
                    ErrorMessage: 'subscription not found - expired or created under different credentials'
                };
            }
            LogError('Error renewing subscription via MS Graph', undefined, ex);
            return {
                Success: false,
                ErrorMessage: `Error renewing subscription: ${ex instanceof Error ? ex.message : String(ex)}`
            };
        }
    }

    /**
     * Deletes an existing Graph subscription. Idempotent from the consumer's perspective:
     * a 404 (already gone) is treated as success. The caller MUST pass credentials for
     * the same app registration that created the subscription.
     *
     * @requires MS Graph Scope: Mail.Read (Application)
     * @param params - The subscription ID to delete
     * @param credentials - Optional credentials override for this request
     * @returns Promise<BaseMessageResult> - Result of the delete operation
     */
    public override async DeleteSubscription(
        params: DeleteSubscriptionParams,
        credentials?: MSGraphCredentials
    ): Promise<BaseMessageResult> {
        try {
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const safeSubId = this.encodeSafeGraphSegment(params.SubscriptionID, 'SubscriptionID');
            await client.api(`${this.getSubscriptionsUri()}/${safeSubId}`).delete();
            return { Success: true };
        } catch (ex) {
            if (this.getGraphStatusCode(ex) === 404) {
                // Already gone - deletion is idempotent from the consumer's perspective.
                return { Success: true };
            }
            LogError('Error deleting subscription via MS Graph', undefined, ex);
            return {
                Success: false,
                ErrorMessage: `Error deleting subscription: ${ex instanceof Error ? ex.message : String(ex)}`
            };
        }
    }

    /**
     * Parses and validates an inbound Graph change notification. Pure: no Graph client,
     * no network. Safe on hostile/garbage input - never throws; returns `Success: false`
     * with a 400 suggested status on malformed payloads.
     *
     * Graph has no cryptographic signature scheme, so `SignatureValid` is left undefined;
     * the consumer authenticates each notification by comparing its `ClientState` against
     * the secret stored alongside the subscription.
     *
     * @param input - Transport-neutral capture of the inbound webhook request
     * @returns Promise<ParseNotificationResult> - Handshake or normalized notifications
     */
    public override async ParseNotification(
        input: WebhookNotificationInput,
        _credentials?: MSGraphCredentials
    ): Promise<ParseNotificationResult> {
        // 1. Endpoint-validation handshake. QueryParams are already framework-decoded per
        //    the WebhookNotificationInput contract - echo the token verbatim.
        const validationToken = input?.QueryParams?.['validationToken'];
        if (validationToken !== undefined) {
            return {
                Success: true,
                Handshake: {
                    ResponseStatus: 200,
                    ResponseBody: validationToken,
                    ResponseContentType: 'text/plain'
                },
                Notifications: [],
                SuggestedResponseStatus: 200
            };
        }

        // 2. Parse the notification batch. Never throw on bad input.
        let payload: unknown;
        try {
            payload = JSON.parse(input?.RawBody ?? '');
        } catch {
            return {
                Success: false,
                ErrorMessage: 'Malformed notification body (invalid JSON)',
                Notifications: [],
                SuggestedResponseStatus: 400
            };
        }

        const items = (payload as { value?: unknown })?.value;
        if (!Array.isArray(items)) {
            return {
                Success: false,
                ErrorMessage: 'Notification body missing value[] array',
                Notifications: [],
                SuggestedResponseStatus: 400
            };
        }

        const notifications: NormalizedNotification[] = items.map((raw): NormalizedNotification => {
            const item = (raw ?? {}) as Record<string, unknown>;
            const lifecycleEvent = item['lifecycleEvent'];
            const resourceData = item['resourceData'] as { id?: unknown } | undefined;
            const messageId = typeof resourceData?.id === 'string' ? resourceData.id : undefined;
            return {
                Kind: lifecycleEvent != null ? 'lifecycle' : 'message',
                SubscriptionID: typeof item['subscriptionId'] === 'string' ? item['subscriptionId'] : undefined,
                ClientState: typeof item['clientState'] === 'string' ? item['clientState'] : undefined,
                Identifier: this.parseIdentifierFromResource(item['resource']),
                ChangeType: this.mapChangeType(item['changeType']),
                MessageIDs: messageId ? [messageId] : [],
                LifecycleEvent: this.mapLifecycleEvent(lifecycleEvent),
                RawData: raw
            };
        });

        return {
            Success: true,
            SignatureValid: undefined,
            Notifications: notifications,
            SuggestedResponseStatus: 202
        };
    }

    /**
     * Returns MS Graph's subscription capabilities. Graph mail subscriptions last at most
     * 4230 minutes (~3 days), support all three change types, and require synchronous
     * endpoint validation at create time.
     */
    public override GetSubscriptionCapabilities(): SubscriptionCapabilities {
        return {
            MaxLifetimeMinutes: MSGRAPH_MAX_SUBSCRIPTION_MINUTES,
            SupportedChangeTypes: ['created', 'updated', 'deleted'],
            RequiresEndpointValidation: true,
            // Graph is subscription-managed (CreateSubscription/RenewSubscription/DeleteSubscription)
            // and HINT-mode: notifications carry resourceData IDs, the consumer re-fetches via
            // GetMessages/GetSingleMessage — the payload is never delivered inline.
            SupportsSubscriptionManagement: true,
            DeliversPayloadInline: false
        };
    }

    /**
     * Gets a single message by ID from MS Graph.
     *
     * @requires MS Graph Scope: Mail.Read (Application)
     */
    public override async GetSingleMessage(
        params: GetSingleMessageParams,
        credentials?: MSGraphCredentials
    ): Promise<GetSingleMessageResult> {
        try {
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const emailToUse = this.resolveMailbox('GetSingleMessage', creds, (params.ContextData?.Email as string));

            // Use /me for per-user delegated tokens, or /users/{email} for app credentials
            const safeMessageId = this.encodeSafeGraphSegment(params.MessageID, 'MessageID');
            const messagePath = `${this.getUserBaseUri(creds, emailToUse)}/messages/${safeMessageId}`;
            const msgResponse = await client.api(messagePath).get();

            if (!msgResponse) {
                return {
                    Success: false,
                    ErrorMessage: 'Message not found'
                };
            }

            const msgTyped = msgResponse as Message;
            const replyTo = msgTyped.replyTo?.map(r => r.emailAddress?.address || '') || [];
            const sentItemsFolderId = await this.sentItemsFolderIdIfNeeded(client, emailToUse, [msgTyped], creds);

            return {
                Success: true,
                Message: {
                    ...(params.IncludeHeaders ? {
                        Headers: await this.GetHeadersWithEmail(client, emailToUse,
                            { IncludeHeaders: true, NumMessages: 1 }, params.MessageID, this.getUserBaseUri(creds, emailToUse))
                    } : {}),
                    From: this.resolveMessageFromAddress(msgTyped),
                    To: replyTo.length > 0 ? replyTo[0] : '',
                    ToRecipients: this.extractRecipientAddresses(msgTyped.toRecipients),
                    CCRecipients: this.extractRecipientAddresses(msgTyped.ccRecipients),
                    BCCRecipients: this.extractRecipientAddresses(msgTyped.bccRecipients),
                    Direction: this.messageDirection(msgTyped, emailToUse, sentItemsFolderId),
                    ReplyTo: replyTo,
                    Subject: msgTyped.subject || '',
                    Body: msgTyped.body?.content || '',
                    ExternalSystemRecordID: msgTyped.id || '',
                    ThreadID: msgTyped.conversationId || '',
                    CreatedAt: msgTyped.createdDateTime ? new Date(msgTyped.createdDateTime) : undefined,
                    LastModifiedAt: msgTyped.lastModifiedDateTime ? new Date(msgTyped.lastModifiedDateTime) : undefined,
                    ReceivedAt: msgTyped.receivedDateTime ? new Date(msgTyped.receivedDateTime) : undefined,
                    SentAt: msgTyped.sentDateTime ? new Date(msgTyped.sentDateTime) : undefined
                },
                SourceData: msgResponse
            };
        } catch (ex) {
            LogError('Error getting single message via MS Graph', undefined, ex);
            return {
                Success: false,
                ErrorMessage: `Error getting message: ${ex instanceof Error ? ex.message : String(ex)}`
            };
        }
    }

    /**
     * Deletes one or more messages using MS Graph.
     * If PermanentDelete is false, moves to Deleted Items folder.
     *
     * @requires MS Graph Scope: Mail.ReadWrite (Delegated or Application)
     */
    public override async DeleteMessage(
        params: DeleteMessageParams,
        credentials?: MSGraphCredentials
    ): Promise<DeleteMessageResult> {
        try {
            const messageIds = ResolveBatchMessageIDs(params.MessageID, params.MessageIDs);
            if (messageIds.length === 0) {
                return { Success: false, ErrorMessage: 'DeleteMessage requires MessageID or MessageIDs.' };
            }
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const emailToUse = this.resolveMailbox('DeleteMessage', creds, (params.ContextData?.Email as string));
            const userBaseUri = this.getUserBaseUri(creds, emailToUse);

            // Validate every segment before issuing any Graph call
            const safePairs = messageIds.map((id) => ({
                id,
                safeId: this.encodeSafeGraphSegment(id, 'MessageID')
            }));

            let deletedItemsFolder: string | null = null;
            if (!params.PermanentDelete) {
                deletedItemsFolder = await this.findSystemFolder(client, emailToUse, 'deleteditems', creds);
                if (!deletedItemsFolder) {
                    const notFound: CommunicationStructuredError = {
                        Code: 'FOLDER_NOT_FOUND',
                        Message: 'Could not resolve Deleted Items folder for safe Trash delete; refusing permanent delete.',
                        UserActionMessage:
                            'Could not locate your Deleted Items folder to move the message(s) safely to Trash. No messages were deleted.',
                        ProviderSlug: 'microsoft365',
                        AccountTypeCode: 'microsoft365',
                        HttpStatus: 404,
                    };
                    return {
                        Success: false,
                        DeletedCount: 0,
                        ErrorMessage: notFound.Message,
                        StructuredError: notFound,
                    };
                }
            }

            if (safePairs.length === 1) {
                const messagePath = `${userBaseUri}/messages/${safePairs[0].safeId}`;
                if (params.PermanentDelete) {
                    await client.api(messagePath).delete();
                } else {
                    await client.api(`${messagePath}/move`).post({ destinationId: deletedItemsFolder });
                }
                LogStatus(`Message ${safePairs[0].id} deleted via MS Graph`);
                return { Success: true, DeletedCount: 1 };
            }

            const failures: BatchMessageOperationFailure[] = [];
            let firstStructured: CommunicationStructuredError | undefined;
            let deletedCount = 0;

            await RunBoundedConcurrency(safePairs, DEFAULT_MAILBOX_BATCH_CONCURRENCY, async ({ id, safeId }) => {
                try {
                    const messagePath = `${userBaseUri}/messages/${safeId}`;
                    if (params.PermanentDelete) {
                        await client.api(messagePath).delete();
                    } else {
                        await client.api(`${messagePath}/move`).post({ destinationId: deletedItemsFolder });
                    }
                    deletedCount++;
                } catch (itemErr) {
                    const structured = NormalizeProviderError({
                        ProviderSlug: 'microsoft365',
                        Operation: 'DeleteMessage',
                        Channel: 'Mail',
                        Error: itemErr,
                        RequiredScopes: ['Mail.ReadWrite']
                    });
                    if (!firstStructured && structured.Code !== 'PROVIDER_ERROR') {
                        firstStructured = structured;
                    }
                    failures.push({
                        MessageID: id,
                        ErrorMessage: itemErr instanceof Error ? itemErr.message : String(itemErr)
                    });
                }
            });

            if (failures.length > 0 && deletedCount === 0) {
                return {
                    Success: false,
                    DeletedCount: 0,
                    FailedMessageIDs: failures,
                    ErrorMessage: `Error deleting messages: ${failures[0].ErrorMessage}`,
                    StructuredError: firstStructured
                };
            }
            LogStatus(`Deleted ${deletedCount}/${safePairs.length} message(s) via MS Graph`);
            return {
                Success: failures.length === 0,
                DeletedCount: deletedCount,
                ...(failures.length > 0 ? { FailedMessageIDs: failures, ErrorMessage: `Failed to delete ${failures.length} of ${safePairs.length} message(s).` } : {}),
                ...(firstStructured ? { StructuredError: firstStructured } : {})
            };
        } catch (ex) {
            LogError('Error deleting message via MS Graph', undefined, ex);
            const structured = NormalizeProviderError({
                ProviderSlug: 'microsoft365',
                Operation: 'DeleteMessage',
                Channel: 'Mail',
                Error: ex,
                RequiredScopes: ['Mail.ReadWrite']
            });
            return {
                Success: false,
                ErrorMessage: `Error deleting message: ${ex instanceof Error ? ex.message : String(ex)}`,
                StructuredError: structured
            };
        }
    }

    /**
     * Resolves a destination folder by ID or display name/path (`Parent/Child`), optionally creating
     * missing folder segments when `createIfMissing` is true.
     */
    private async resolveDestinationFolder(
        params: MoveMessageParams,
        credentials?: MSGraphCredentials
    ): Promise<{ Folder?: MessageFolder; FolderID?: string; ErrorResult?: MoveMessageResult }> {
        if (params.DestinationFolderID?.trim()) {
            return { FolderID: params.DestinationFolderID.trim() };
        }
        const rawName = params.DestinationFolderName?.trim();
        if (!rawName) {
            return {
                ErrorResult: {
                    Success: false,
                    ErrorMessage: 'MoveMessage requires DestinationFolderID or DestinationFolderName.'
                }
            };
        }

        const segments = rawName.split('/').map((s) => s.trim()).filter(Boolean);
        let parentId: string | undefined;
        let currentFolder: MessageFolder | undefined;

        for (const segment of segments) {
            const listRes = await this.ListFolders(
                { ParentFolderID: parentId, ContextData: params.ContextData },
                credentials
            );
            if (!listRes.Success) {
                return {
                    ErrorResult: {
                        Success: false,
                        ErrorMessage: listRes.ErrorMessage ?? `Failed to list folders while resolving '${rawName}'.`,
                        StructuredError: listRes.StructuredError
                    }
                };
            }
            const match = (listRes.Folders ?? []).find((f) => f.Name.trim().toLowerCase() === segment.toLowerCase());
            if (match) {
                currentFolder = match;
                parentId = match.ID;
                continue;
            }
            if (params.CreateFolderIfMissing) {
                const created = await this.CreateFolder(
                    {
                        FolderName: segment,
                        ParentFolderID: parentId,
                        IfNotExists: true,
                        ContextData: params.ContextData as Record<string, unknown> | undefined
                    },
                    credentials
                );
                if (!created.Success || !created.Folder) {
                    return {
                        ErrorResult: {
                            Success: false,
                            ErrorMessage: created.ErrorMessage ?? `Failed to create folder '${segment}'.`,
                            StructuredError: created.StructuredError ?? created.ErrorInfo
                        }
                    };
                }
                currentFolder = created.Folder;
                parentId = created.Folder.ID;
                continue;
            }
            const structured: CommunicationStructuredError = {
                Code: 'FOLDER_NOT_FOUND',
                Message: `Mail folder '${rawName}' was not found in Microsoft 365 mailbox.`,
                UserActionMessage: `Folder '${rawName}' does not exist. Create it first or pass CreateFolderIfMissing=true.`,
                ProviderSlug: 'microsoft365',
                AccountTypeCode: 'microsoft365',
                HttpStatus: 404
            };
            return {
                ErrorResult: {
                    Success: false,
                    ErrorMessage: structured.Message,
                    StructuredError: structured
                }
            };
        }

        return { Folder: currentFolder, FolderID: currentFolder?.ID };
    }

    /**
     * Moves one or more messages to a different folder using MS Graph.
     * Supports single `MessageID` or batch `MessageIDs[]` (bounded concurrency) and resolving
     * `DestinationFolderName` (with optional `CreateFolderIfMissing`).
     *
     * @requires MS Graph Scope: Mail.ReadWrite (Delegated or Application)
     */
    public override async MoveMessage(
        params: MoveMessageParams,
        credentials?: MSGraphCredentials
    ): Promise<MoveMessageResult> {
        try {
            const messageIds = ResolveBatchMessageIDs(params.MessageID, params.MessageIDs);
            if (messageIds.length === 0) {
                return { Success: false, ErrorMessage: 'MoveMessage requires MessageID or MessageIDs.' };
            }
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const emailToUse = this.resolveMailbox('MoveMessage', creds, (params.ContextData?.Email as string));
            const safePairs = messageIds.map((id) => ({
                id,
                safeId: this.encodeSafeGraphSegment(id, 'MessageID')
            }));

            const resolvedDest = await this.resolveDestinationFolder(params, credentials);
            if (resolvedDest.ErrorResult || !resolvedDest.FolderID) {
                return resolvedDest.ErrorResult ?? { Success: false, ErrorMessage: 'Could not resolve destination folder.' };
            }
            const destinationFolderId = resolvedDest.FolderID;
            const userBaseUri = this.getUserBaseUri(creds, emailToUse);

            if (safePairs.length === 1) {
                const movePath = `${userBaseUri}/messages/${safePairs[0].safeId}/move`;
                const result = await client.api(movePath).post({
                    destinationId: destinationFolderId
                });
                LogStatus(`Message ${safePairs[0].id} moved to folder ${destinationFolderId}`);
                return {
                    Success: true,
                    NewMessageID: result?.id,
                    MovedCount: 1,
                    DestinationFolder: resolvedDest.Folder,
                    Result: result
                };
            }

            const failures: BatchMessageOperationFailure[] = [];
            let firstStructured: CommunicationStructuredError | undefined;
            let movedCount = 0;

            await RunBoundedConcurrency(safePairs, DEFAULT_MAILBOX_BATCH_CONCURRENCY, async ({ id, safeId }) => {
                try {
                    const movePath = `${userBaseUri}/messages/${safeId}/move`;
                    await client.api(movePath).post({ destinationId: destinationFolderId });
                    movedCount++;
                } catch (itemErr) {
                    const structured = NormalizeProviderError({
                        ProviderSlug: 'microsoft365',
                        Operation: 'MoveMessage',
                        Channel: 'Mail',
                        Error: itemErr,
                        RequiredScopes: ['Mail.ReadWrite']
                    });
                    if (!firstStructured && structured.Code !== 'PROVIDER_ERROR') {
                        firstStructured = structured;
                    }
                    failures.push({
                        MessageID: id,
                        ErrorMessage: itemErr instanceof Error ? itemErr.message : String(itemErr)
                    });
                }
            });

            if (failures.length > 0 && movedCount === 0) {
                return {
                    Success: false,
                    MovedCount: 0,
                    DestinationFolder: resolvedDest.Folder,
                    FailedMessageIDs: failures,
                    ErrorMessage: `Error moving messages: ${failures[0].ErrorMessage}`,
                    StructuredError: firstStructured
                };
            }

            LogStatus(`Moved ${movedCount}/${safePairs.length} message(s) to folder ${destinationFolderId}`);
            return {
                Success: failures.length === 0,
                MovedCount: movedCount,
                DestinationFolder: resolvedDest.Folder,
                ...(failures.length > 0 ? { FailedMessageIDs: failures, ErrorMessage: `Failed to move ${failures.length} of ${safePairs.length} message(s).` } : {}),
                ...(firstStructured ? { StructuredError: firstStructured } : {})
            };
        } catch (ex) {
            LogError('Error moving message via MS Graph', undefined, ex);
            const structured = NormalizeProviderError({
                ProviderSlug: 'microsoft365',
                Operation: 'MoveMessage',
                Channel: 'Mail',
                Error: ex,
                RequiredScopes: ['Mail.ReadWrite']
            });
            return {
                Success: false,
                ErrorMessage: `Error moving message: ${ex instanceof Error ? ex.message : String(ex)}`,
                StructuredError: structured
            };
        }
    }

    /**
     * Creates a mail folder (root or nested child folder) using MS Graph.
     * When `IfNotExists` is true (default), checks `ListFolders` first and returns the existing folder
     * with `AlreadyExisted: true` instead of failing.
     *
     * @requires MS Graph Scope: Mail.ReadWrite (Delegated or Application)
     */
    public override async CreateFolder(
        params: CreateFolderParams,
        credentials?: MSGraphCredentials
    ): Promise<CreateFolderResult> {
        try {
            const folderName = (params.FolderName ?? '').trim();
            if (!folderName) {
                return { Success: false, ErrorMessage: 'CreateFolder requires a non-empty FolderName.' };
            }
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const emailToUse = this.resolveMailbox(
                'CreateFolder',
                creds,
                params.MailboxEmail ?? (params.ContextData?.Email as string | undefined)
            );
            const ifNotExists = params.IfNotExists !== false;
            const listContext = params.ContextData ?? (emailToUse ? { Email: emailToUse } : undefined);

            let parentFolderId = params.ParentFolderID?.trim() || undefined;
            if (!parentFolderId && params.ParentFolderName?.trim()) {
                const parentList = await this.ListFolders({ ContextData: listContext }, credentials);
                if (!parentList.Success) {
                    return {
                        Success: false,
                        ErrorMessage: parentList.ErrorMessage ?? `Failed to look up parent folder '${params.ParentFolderName}'.`,
                        StructuredError: parentList.StructuredError,
                        ErrorInfo: parentList.StructuredError
                    };
                }
                const matchedParent = (parentList.Folders ?? []).find(
                    (f) => f.Name.trim().toLowerCase() === params.ParentFolderName!.trim().toLowerCase()
                );
                if (!matchedParent) {
                    const notFound: CommunicationStructuredError = {
                        Code: 'FOLDER_NOT_FOUND',
                        Message: `Parent folder '${params.ParentFolderName}' was not found in Microsoft 365 mailbox.`,
                        UserActionMessage: `Parent folder '${params.ParentFolderName}' does not exist.`,
                        ProviderSlug: 'microsoft365',
                        AccountTypeCode: 'microsoft365',
                        HttpStatus: 404
                    };
                    return {
                        Success: false,
                        ErrorMessage: notFound.Message,
                        StructuredError: notFound,
                        ErrorInfo: notFound
                    };
                }
                parentFolderId = matchedParent.ID;
            }

            if (ifNotExists) {
                const existingRes = await this.ListFolders(
                    { ParentFolderID: parentFolderId, ContextData: listContext },
                    credentials
                );
                if (!existingRes.Success) {
                    return {
                        Success: false,
                        ErrorMessage: existingRes.ErrorMessage ?? 'Failed to check existing mail folders.',
                        StructuredError: existingRes.StructuredError,
                        ErrorInfo: existingRes.StructuredError
                    };
                }
                const existing = (existingRes.Folders ?? []).find(
                    (f) => f.Name.trim().toLowerCase() === folderName.toLowerCase()
                );
                if (existing) {
                    return {
                        Success: true,
                        Folder: existing,
                        AlreadyExisted: true
                    };
                }
            }

            const userBaseUri = this.getUserBaseUri(creds, emailToUse);
            const foldersPath = parentFolderId
                ? `${userBaseUri}/mailFolders/${this.encodeSafeGraphSegment(parentFolderId, 'ParentFolderID')}/childFolders`
                : `${userBaseUri}/mailFolders`;

            let created: Record<string, unknown>;
            try {
                created = (await client.api(foldersPath).post({
                    displayName: folderName
                })) as Record<string, unknown>;
            } catch (createErr) {
                const errText = createErr instanceof Error ? createErr.message : String(createErr);
                const errCode = (createErr as { code?: string; statusCode?: number })?.code;
                const statusCode = (createErr as { statusCode?: number })?.statusCode;
                if (ifNotExists && (statusCode === 409 || errCode === 'ErrorFolderExists' || /ErrorFolderExists/i.test(errText))) {
                    const retryList = await this.ListFolders(
                        { ParentFolderID: parentFolderId, ContextData: listContext },
                        credentials
                    );
                    const existing = (retryList.Folders ?? []).find(
                        (f) => f.Name.trim().toLowerCase() === folderName.toLowerCase()
                    );
                    if (existing) {
                        return { Success: true, Folder: existing, AlreadyExisted: true };
                    }
                }
                throw createErr;
            }

            const displayName = (created['displayName'] as string | undefined) ?? folderName;
            const folder: MessageFolder = {
                ID: String(created['id'] ?? ''),
                Name: displayName,
                ParentFolderID: (created['parentFolderId'] as string | undefined) ?? parentFolderId,
                IsSystemFolder: this.isSystemFolder(displayName),
                SystemFolderType: this.mapSystemFolderType(displayName)
            };
            LogStatus(`Created mail folder '${folder.Name}' (${folder.ID}) via MS Graph`);
            return {
                Success: true,
                Folder: folder,
                AlreadyExisted: false,
                Result: created
            };
        } catch (ex) {
            LogError('Error creating mail folder via MS Graph', undefined, ex);
            const structured = NormalizeProviderError({
                ProviderSlug: 'microsoft365',
                Operation: 'CreateFolder',
                Channel: 'Mail',
                Error: ex,
                RequiredScopes: ['Mail.ReadWrite']
            });
            return {
                Success: false,
                ErrorMessage: `Error creating folder: ${ex instanceof Error ? ex.message : String(ex)}`,
                StructuredError: structured,
                ErrorInfo: structured
            };
        }
    }

    /**
     * Lists mail folders using MS Graph.
     *
     * @requires MS Graph Scope: Mail.Read (Application)
     */
    public override async ListFolders(
        params: ListFoldersParams,
        credentials?: MSGraphCredentials
    ): Promise<ListFoldersResult> {
        try {
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const emailToUse = this.resolveMailbox('ListFolders', creds, (params.ContextData?.Email as string));

            // Use /me for per-user delegated tokens, or /users/{email} for app credentials
            const userBaseUri = this.getUserBaseUri(creds, emailToUse);
            let foldersPath: string;
            if (params.ParentFolderID) {
                const safeParentFolderId = this.encodeSafeGraphSegment(params.ParentFolderID, 'ParentFolderID');
                foldersPath = `${userBaseUri}/mailFolders/${safeParentFolderId}/childFolders`;
            } else {
                foldersPath = `${userBaseUri}/mailFolders`;
            }

            const allRawFolders: Record<string, unknown>[] = [];
            const visitedNextLinks = new Set<string>();
            let pageResponse: Record<string, unknown> | null = await client
                .api(foldersPath)
                .top(MSGRAPH_FOLDER_PAGE_SIZE)
                .get();
            let pagesFetched = 1;

            while (pageResponse) {
                const pageValues = pageResponse['value'];
                if (Array.isArray(pageValues)) {
                    for (const rawFolder of pageValues) {
                        if (rawFolder && typeof rawFolder === 'object') {
                            allRawFolders.push(rawFolder as Record<string, unknown>);
                        }
                    }
                }
                const nextLinkRaw = pageResponse['@odata.nextLink'];
                const nextLink = typeof nextLinkRaw === 'string' ? nextLinkRaw.trim() : '';
                if (!nextLink || pagesFetched >= MSGRAPH_MAX_FOLDER_PAGES || visitedNextLinks.has(nextLink)) {
                    break;
                }
                visitedNextLinks.add(nextLink);
                pageResponse = await client.api(nextLink).get();
                pagesFetched++;
            }

            if (allRawFolders.length === 0) {
                return {
                    Success: true,
                    Folders: []
                };
            }

            const folders: MessageFolder[] = allRawFolders.map((folder: Record<string, unknown>) => ({
                ID: folder.id as string,
                Name: folder.displayName as string,
                ParentFolderID: folder.parentFolderId as string | undefined,
                MessageCount: params.IncludeCounts ? folder.totalItemCount as number : undefined,
                UnreadCount: params.IncludeCounts ? folder.unreadItemCount as number : undefined,
                IsSystemFolder: this.isSystemFolder(folder.displayName as string),
                SystemFolderType: this.mapSystemFolderType(folder.displayName as string)
            }));

            return {
                Success: true,
                Folders: folders,
                Result: allRawFolders
            };
        } catch (ex) {
            LogError('Error listing folders via MS Graph', undefined, ex);
            const structured = NormalizeProviderError({
                ProviderSlug: 'microsoft365',
                Operation: 'ListFolders',
                Channel: 'Mail',
                Error: ex,
                RequiredScopes: ['Mail.Read']
            });
            return {
                Success: false,
                ErrorMessage: `Error listing folders: ${ex instanceof Error ? ex.message : String(ex)}`,
                StructuredError: structured
            };
        }
    }

    /**
     * Marks messages as read or unread using MS Graph with bounded concurrency.
     *
     * @requires MS Graph Scope: Mail.ReadWrite (Delegated or Application)
     */
    public override async MarkAsRead(
        params: MarkAsReadParams,
        credentials?: MSGraphCredentials
    ): Promise<MarkAsReadResult> {
        try {
            const messageIds = ResolveBatchMessageIDs(undefined, params.MessageIDs);
            if (messageIds.length === 0) {
                return { Success: true, UpdatedCount: 0 };
            }
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const emailToUse = this.resolveMailbox('MarkAsRead', creds, (params.ContextData?.Email as string));

            // Use /me for per-user delegated tokens, or /users/{email} for app credentials
            const userBaseUri = this.getUserBaseUri(creds, emailToUse);
            const safePairs = messageIds.map((id) => ({
                id,
                safeId: this.encodeSafeGraphSegment(id, 'MessageID')
            }));

            const failures: BatchMessageOperationFailure[] = [];
            let firstStructured: CommunicationStructuredError | undefined;
            let updatedCount = 0;

            await RunBoundedConcurrency(safePairs, DEFAULT_MAILBOX_BATCH_CONCURRENCY, async ({ id, safeId }) => {
                try {
                    const updatePath = `${userBaseUri}/messages/${safeId}`;
                    await client.api(updatePath).update({ isRead: params.IsRead });
                    updatedCount++;
                } catch (itemErr) {
                    const structured = NormalizeProviderError({
                        ProviderSlug: 'microsoft365',
                        Operation: 'MarkAsRead',
                        Channel: 'Mail',
                        Error: itemErr,
                        RequiredScopes: ['Mail.ReadWrite']
                    });
                    if (!firstStructured && structured.Code !== 'PROVIDER_ERROR') {
                        firstStructured = structured;
                    }
                    failures.push({
                        MessageID: id,
                        ErrorMessage: itemErr instanceof Error ? itemErr.message : String(itemErr)
                    });
                }
            });

            if (failures.length > 0 && updatedCount === 0) {
                return {
                    Success: false,
                    UpdatedCount: 0,
                    FailedMessageIDs: failures,
                    ErrorMessage: `Error marking messages: ${failures[0].ErrorMessage}`,
                    StructuredError: firstStructured
                };
            }

            LogStatus(`Marked ${updatedCount}/${safePairs.length} message(s) as ${params.IsRead ? 'read' : 'unread'}`);
            return {
                Success: failures.length === 0,
                UpdatedCount: updatedCount,
                ...(failures.length > 0 ? { FailedMessageIDs: failures, ErrorMessage: `Failed to update ${failures.length} of ${safePairs.length} message(s).` } : {}),
                ...(firstStructured ? { StructuredError: firstStructured } : {})
            };
        } catch (ex) {
            LogError('Error marking messages as read via MS Graph', undefined, ex);
            const structured = NormalizeProviderError({
                ProviderSlug: 'microsoft365',
                Operation: 'MarkAsRead',
                Channel: 'Mail',
                Error: ex,
                RequiredScopes: ['Mail.ReadWrite']
            });
            return {
                Success: false,
                ErrorMessage: `Error marking messages: ${ex instanceof Error ? ex.message : String(ex)}`,
                StructuredError: structured
            };
        }
    }

    /**
     * Archives one or more messages by moving them to the Archive folder using MS Graph.
     *
     * @requires MS Graph Scope: Mail.ReadWrite (Delegated or Application)
     */
    public override async ArchiveMessage(
        params: ArchiveMessageParams,
        credentials?: MSGraphCredentials
    ): Promise<ArchiveMessageResult> {
        try {
            const messageIds = ResolveBatchMessageIDs(params.MessageID, params.MessageIDs);
            if (messageIds.length === 0) {
                return { Success: false, ErrorMessage: 'ArchiveMessage requires MessageID or MessageIDs.' };
            }
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const emailToUse = this.resolveMailbox('ArchiveMessage', creds, (params.ContextData?.Email as string));
            const safePairs = messageIds.map((id) => ({
                id,
                safeId: this.encodeSafeGraphSegment(id, 'MessageID')
            }));

            // Find or create the Archive folder using /me for delegated tokens or /users/{email} for app tokens
            let archiveFolderId = await this.findSystemFolder(client, emailToUse, 'archive', creds);
            if (!archiveFolderId) {
                archiveFolderId = await this.createMailFolder(client, emailToUse, 'Archive', creds);
            }

            if (!archiveFolderId) {
                return {
                    Success: false,
                    ErrorMessage: 'Could not find or create Archive folder'
                };
            }

            const userBaseUri = this.getUserBaseUri(creds, emailToUse);

            if (safePairs.length === 1) {
                const movePath = `${userBaseUri}/messages/${safePairs[0].safeId}/move`;
                await client.api(movePath).post({ destinationId: archiveFolderId });
                LogStatus(`Message ${safePairs[0].id} archived`);
                return { Success: true, ArchivedCount: 1 };
            }

            const failures: BatchMessageOperationFailure[] = [];
            let firstStructured: CommunicationStructuredError | undefined;
            let archivedCount = 0;

            await RunBoundedConcurrency(safePairs, DEFAULT_MAILBOX_BATCH_CONCURRENCY, async ({ id, safeId }) => {
                try {
                    const movePath = `${userBaseUri}/messages/${safeId}/move`;
                    await client.api(movePath).post({ destinationId: archiveFolderId });
                    archivedCount++;
                } catch (itemErr) {
                    const structured = NormalizeProviderError({
                        ProviderSlug: 'microsoft365',
                        Operation: 'ArchiveMessage',
                        Channel: 'Mail',
                        Error: itemErr,
                        RequiredScopes: ['Mail.ReadWrite']
                    });
                    if (!firstStructured && structured.Code !== 'PROVIDER_ERROR') {
                        firstStructured = structured;
                    }
                    failures.push({
                        MessageID: id,
                        ErrorMessage: itemErr instanceof Error ? itemErr.message : String(itemErr)
                    });
                }
            });

            if (failures.length > 0 && archivedCount === 0) {
                return {
                    Success: false,
                    ArchivedCount: 0,
                    FailedMessageIDs: failures,
                    ErrorMessage: `Error archiving messages: ${failures[0].ErrorMessage}`,
                    StructuredError: firstStructured
                };
            }

            LogStatus(`Archived ${archivedCount}/${safePairs.length} message(s) via MS Graph`);
            return {
                Success: failures.length === 0,
                ArchivedCount: archivedCount,
                ...(failures.length > 0 ? { FailedMessageIDs: failures, ErrorMessage: `Failed to archive ${failures.length} of ${safePairs.length} message(s).` } : {}),
                ...(firstStructured ? { StructuredError: firstStructured } : {})
            };
        } catch (ex) {
            LogError('Error archiving message via MS Graph', undefined, ex);
            const structured = NormalizeProviderError({
                ProviderSlug: 'microsoft365',
                Operation: 'ArchiveMessage',
                Channel: 'Mail',
                Error: ex,
                RequiredScopes: ['Mail.ReadWrite']
            });
            return {
                Success: false,
                ErrorMessage: `Error archiving message: ${ex instanceof Error ? ex.message : String(ex)}`,
                StructuredError: structured
            };
        }
    }

    /**
     * Searches messages using MS Graph search or filter.
     *
     * @requires MS Graph Scope: Mail.Read (Application)
     */
    public override async SearchMessages(
        params: SearchMessagesParams,
        credentials?: MSGraphCredentials
    ): Promise<SearchMessagesResult> {
        try {
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const emailToUse = this.resolveMailbox('SearchMessages', creds, (params.ContextData?.Email as string));

            // Build search path — /me for per-user delegated tokens, /users/{email} for app credentials
            const userBaseUri = this.getUserBaseUri(creds, emailToUse);
            let messagesPath: string;
            if (params.FolderID) {
                const safeFolderId = this.encodeSafeGraphSegment(params.FolderID, 'FolderID');
                messagesPath = `${userBaseUri}/mailFolders/${safeFolderId}/messages`;
            } else {
                messagesPath = `${userBaseUri}/messages`;
            }

            // Build filter conditions
            const filters: string[] = [];

            // Date range filters
            if (params.FromDate) {
                filters.push(`receivedDateTime ge ${params.FromDate.toISOString()}`);
            }
            if (params.ToDate) {
                filters.push(`receivedDateTime le ${params.ToDate.toISOString()}`);
            }

            let apiRequest = client.api(messagesPath);

            // Use $search for text queries (MS Graph supports KQL)
            if (params.Query) {
                apiRequest = apiRequest.search(`"${params.Query}"`);
            }

            if (filters.length > 0) {
                apiRequest = apiRequest.filter(filters.join(' and '));
            }

            if (params.MaxResults) {
                apiRequest = apiRequest.top(params.MaxResults);
            }

            const response = await apiRequest.get();

            if (!response?.value) {
                return {
                    Success: true,
                    Messages: []
                };
            }

            const messages = response.value.map((msg: Message) => ({
                From: this.resolveMessageFromAddress(msg),
                To: msg.toRecipients?.[0]?.emailAddress?.address || '',
                ToRecipients: this.extractRecipientAddresses(msg.toRecipients),
                CCRecipients: this.extractRecipientAddresses(msg.ccRecipients),
                Subject: msg.subject || '',
                Body: msg.bodyPreview || '',
                ExternalSystemRecordID: msg.id || '',
                ThreadID: msg.conversationId || '',
                CreatedAt: msg.createdDateTime ? new Date(msg.createdDateTime) : undefined,
                ReceivedAt: msg.receivedDateTime ? new Date(msg.receivedDateTime) : undefined
            }));

            return {
                Success: true,
                Messages: messages,
                TotalCount: response['@odata.count'],
                SourceData: response.value
            };
        } catch (ex) {
            LogError('Error searching messages via MS Graph', undefined, ex);
            return {
                Success: false,
                ErrorMessage: `Error searching messages: ${ex instanceof Error ? ex.message : String(ex)}`
            };
        }
    }

    /**
     * Lists attachments on a message using MS Graph.
     *
     * @requires MS Graph Scope: Mail.Read (Application)
     */
    public override async ListAttachments(
        params: ListAttachmentsParams,
        credentials?: MSGraphCredentials
    ): Promise<ListAttachmentsResult> {
        try {
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const emailToUse = this.resolveMailbox('ListAttachments', creds, (params.ContextData?.Email as string));

            // Use /me for per-user delegated tokens, or /users/{email} for app credentials
            const safeMessageId = this.encodeSafeGraphSegment(params.MessageID, 'MessageID');
            const attachmentsPath = `${this.getUserBaseUri(creds, emailToUse)}/messages/${safeMessageId}/attachments`;
            const useImmutableId = this.shouldUseImmutableId(params.ContextData);
            let request = client.api(attachmentsPath);
            if (useImmutableId) {
                request = request.header('Prefer', MSGRAPH_IMMUTABLE_ID_HEADER);
            }
            const response = await request.get();

            if (!response?.value) {
                return {
                    Success: true,
                    Attachments: []
                };
            }

            const attachments: MessageAttachment[] = response.value.map((att: Record<string, unknown>) => ({
                ID: att.id as string,
                Filename: att.name as string,
                ContentType: att.contentType as string,
                Size: att.size as number,
                IsInline: att.isInline as boolean,
                ContentID: att.contentId as string | undefined
            }));

            return {
                Success: true,
                Attachments: attachments,
                Result: response.value
            };
        } catch (ex) {
            LogError('Error listing attachments via MS Graph', undefined, ex);
            return {
                Success: false,
                ErrorMessage: `Error listing attachments: ${ex instanceof Error ? ex.message : String(ex)}`
            };
        }
    }

    /**
     * Downloads an attachment from a message using MS Graph.
     *
     * @requires MS Graph Scope: Mail.Read (Application)
     */
    public override async DownloadAttachment(
        params: DownloadAttachmentParams,
        credentials?: MSGraphCredentials
    ): Promise<DownloadAttachmentResult> {
        try {
            const creds = this.resolveCredentials(credentials);
            const client = this.getGraphClient(creds);
            const emailToUse = this.resolveMailbox('DownloadAttachment', creds, (params.ContextData?.Email as string));

            // Use /me for per-user delegated tokens, or /users/{email} for app credentials
            const safeMessageId = this.encodeSafeGraphSegment(params.MessageID, 'MessageID');
            const safeAttachmentId = this.encodeSafeGraphSegment(params.AttachmentID, 'AttachmentID');
            const attachmentPath = `${this.getUserBaseUri(creds, emailToUse)}/messages/${safeMessageId}/attachments/${safeAttachmentId}`;
            const useImmutableId = this.shouldUseImmutableId(params.ContextData);
            let request = client.api(attachmentPath);
            if (useImmutableId) {
                request = request.header('Prefer', MSGRAPH_IMMUTABLE_ID_HEADER);
            }
            const response = await request.get();

            if (!response) {
                return {
                    Success: false,
                    ErrorMessage: 'Attachment not found'
                };
            }

            // MS Graph returns file attachments with contentBytes as base64
            const contentBase64 = response.contentBytes as string;

            return {
                Success: true,
                ContentBase64: contentBase64,
                Content: contentBase64 ? Buffer.from(contentBase64, 'base64') : undefined,
                Filename: response.name,
                ContentType: response.contentType,
                Result: response
            };
        } catch (ex) {
            LogError('Error downloading attachment via MS Graph', undefined, ex);
            return {
                Success: false,
                ErrorMessage: `Error downloading attachment: ${ex instanceof Error ? ex.message : String(ex)}`
            };
        }
    }

    // ========================================================================
    // HELPER METHODS
    // ========================================================================

    /**
     * Finds a system folder by well-known name.
     *
     * @private
     * @requires MS Graph Scope: Mail.Read (Application)
     */
    private async findSystemFolder(
        client: Client,
        emailAddress: string,
        folderName: string,
        creds?: ResolvedMSGraphCredentials
    ): Promise<string | null> {
        const userBaseUri = creds
            ? this.getUserBaseUri(creds, emailAddress)
            : `${this.getApiUri()}/${encodeURIComponent(emailAddress)}`;
        try {
            // MS Graph well-known folder names (shared with the subscription resolver)
            const graphFolderName = this.resolveWellKnownFolder(folderName) || folderName.toLowerCase();

            // Try well-known folder endpoint first
            const safeFolder = this.encodeSafeGraphSegment(graphFolderName, 'FolderName');
            const folderPath = `${userBaseUri}/mailFolders/${safeFolder}`;
            const folder = await client.api(folderPath).get();
            return folder?.id || null;
        } catch {
            // Folder not found or access denied - try search
            try {
                const foldersPath = `${userBaseUri}/mailFolders`;
                const escapedName = folderName.replace(/'/g, "''");
                const response = await client.api(foldersPath)
                    .filter(`displayName eq '${escapedName}'`)
                    .get();

                if (response?.value?.length > 0) {
                    return response.value[0].id;
                }
            } catch {
                // Ignore search errors
            }
            return null;
        }
    }

    /**
     * Creates a new mail folder.
     *
     * @private
     * @requires MS Graph Scope: Mail.ReadWrite (Application)
     */
    private async createMailFolder(
        client: Client,
        emailAddress: string,
        folderName: string,
        creds?: ResolvedMSGraphCredentials
    ): Promise<string | null> {
        try {
            const userBaseUri = creds
                ? this.getUserBaseUri(creds, emailAddress)
                : `${this.getApiUri()}/${encodeURIComponent(emailAddress)}`;
            const foldersPath = `${userBaseUri}/mailFolders`;
            const result = await client.api(foldersPath).post({
                displayName: folderName
            });
            LogStatus(`Created mail folder '${folderName}' with ID: ${result.id}`);
            return result.id;
        } catch (ex) {
            LogError(`Error creating mail folder '${folderName}'`, undefined, ex);
            return null;
        }
    }

    /**
     * Checks if a folder name is a system folder.
     */
    private isSystemFolder(displayName: string): boolean {
        const systemFolders = [
            'inbox', 'sent items', 'drafts', 'deleted items', 'junk email',
            'archive', 'outbox', 'conversation history', 'scheduled'
        ];
        return systemFolders.includes(displayName.toLowerCase());
    }

    /**
     * Maps folder display name to system folder type.
     */
    private mapSystemFolderType(displayName: string): MessageFolder['SystemFolderType'] {
        const mapping: Record<string, MessageFolder['SystemFolderType']> = {
            'inbox': 'inbox',
            'sent items': 'sent',
            'drafts': 'drafts',
            'deleted items': 'trash',
            'junk email': 'spam',
            'archive': 'archive'
        };
        return mapping[displayName.toLowerCase()] || 'other';
    }

    /**
     * Escapes single quotes inside an OData string literal (`'` -> `''`).
     */
    private escapeODataString(value: string): string {
        return value.replace(/'/g, "''");
    }

    /**
     * Builds the folder-index cache key for an app-credential mailbox, or null when caching
     * should be skipped (per-request / delegated tokens where `/me` varies per caller).
     */
    private folderCacheKey(creds: ResolvedMSGraphCredentials, mailbox: string): string | null {
        if (creds.useDelegatedMeEndpoint || creds.accessToken) {
            return null;
        }
        return `${creds.tenantId}:${mailbox.toLowerCase()}`;
    }

    /**
     * Returns an already-cached folder index for this mailbox without issuing any Graph request.
     */
    private getCachedFolderIndex(creds: ResolvedMSGraphCredentials, mailbox: string): MailboxFolderIndex | null {
        const key = this.folderCacheKey(creds, mailbox);
        if (!key) {
            return null;
        }
        return this.folderIndexCache.Get(key) ?? null;
    }

    /**
     * Registers a folder into all three lookup maps of a {@link MailboxFolderIndex}.
     */
    private indexGraphFolder(index: MailboxFolderIndex, folder: CachedGraphFolder, isRoot: boolean): void {
        if (index.byId.has(folder.id)) {
            return;
        }
        index.folders.push(folder);
        index.byId.set(folder.id, folder);
        index.byPathLower.set(folder.fullPath.toLowerCase(), folder);
        const nameKey = folder.displayName.toLowerCase();
        const existing = index.byDisplayNameLower.get(nameKey) ?? [];
        if (isRoot) {
            existing.unshift(folder);
        } else {
            existing.push(folder);
        }
        index.byDisplayNameLower.set(nameKey, existing);
    }

    /**
     * Walks all pages of a Graph mailFolders or childFolders collection endpoint.
     */
    private async fetchGraphFolderPageItems(client: Client, initialUrl: string): Promise<Array<Record<string, unknown>>> {
        const items: Array<Record<string, unknown>> = [];
        let nextUrl: string | undefined = initialUrl;
        for (let page = 0; page < MSGRAPH_MAX_FOLDER_PAGES && nextUrl; page++) {
            const response = (await client.api(nextUrl).get()) as {
                value?: Array<Record<string, unknown>>;
                '@odata.nextLink'?: string;
            } | null;
            if (Array.isArray(response?.value)) {
                items.push(...response.value);
            }
            nextUrl = typeof response?.['@odata.nextLink'] === 'string' ? response['@odata.nextLink'] : undefined;
        }
        return items;
    }

    /**
     * Recursively loads top-level and nested child folders for a mailbox into a {@link MailboxFolderIndex}.
     */
    private async loadChildFoldersRecursive(
        client: Client,
        userBaseUri: string,
        parentFolder: CachedGraphFolder,
        index: MailboxFolderIndex,
        visitedIds: Set<string>,
        depth: number
    ): Promise<void> {
        if (depth >= MSGRAPH_MAX_FOLDER_DEPTH) {
            return;
        }
        const safeParentId = this.encodeSafeGraphSegment(parentFolder.id, 'ParentFolderID');
        const childUrl = `${userBaseUri}/mailFolders/${safeParentId}/childFolders?$top=${MSGRAPH_FOLDER_PAGE_SIZE}`;
        const rawChildren = await this.fetchGraphFolderPageItems(client, childUrl);
        for (const raw of rawChildren) {
            const id = typeof raw.id === 'string' ? raw.id : '';
            const displayName = typeof raw.displayName === 'string' ? raw.displayName : '';
            if (!id || !displayName || visitedIds.has(id)) {
                continue;
            }
            visitedIds.add(id);
            const child: CachedGraphFolder = {
                id,
                displayName,
                parentFolderId: typeof raw.parentFolderId === 'string' ? raw.parentFolderId : parentFolder.id,
                fullPath: `${parentFolder.fullPath}/${displayName}`,
            };
            this.indexGraphFolder(index, child, false);
            const childCount = typeof raw.childFolderCount === 'number' ? raw.childFolderCount : 0;
            if (childCount > 0) {
                await this.loadChildFoldersRecursive(client, userBaseUri, child, index, visitedIds, depth + 1);
            }
        }
    }

    /**
     * Fetches (or returns cached) folder tree for a mailbox, including nested child folders.
     */
    private async getOrLoadFolderIndex(
        client: Client,
        userBaseUri: string,
        creds: ResolvedMSGraphCredentials,
        mailbox: string
    ): Promise<MailboxFolderIndex> {
        const cached = this.getCachedFolderIndex(creds, mailbox);
        if (cached) {
            return cached;
        }

        const index: MailboxFolderIndex = {
            folders: [],
            byId: new Map<string, CachedGraphFolder>(),
            byPathLower: new Map<string, CachedGraphFolder>(),
            byDisplayNameLower: new Map<string, CachedGraphFolder[]>(),
        };
        const visitedIds = new Set<string>();
        const topUrl = `${userBaseUri}/mailFolders?$top=${MSGRAPH_FOLDER_PAGE_SIZE}`;
        const rawRoots = await this.fetchGraphFolderPageItems(client, topUrl);

        for (const raw of rawRoots) {
            const id = typeof raw.id === 'string' ? raw.id : '';
            const displayName = typeof raw.displayName === 'string' ? raw.displayName : '';
            if (!id || !displayName || visitedIds.has(id)) {
                continue;
            }
            visitedIds.add(id);
            const folder: CachedGraphFolder = {
                id,
                displayName,
                parentFolderId: typeof raw.parentFolderId === 'string' ? raw.parentFolderId : undefined,
                fullPath: displayName,
            };
            this.indexGraphFolder(index, folder, true);
            const childCount = typeof raw.childFolderCount === 'number' ? raw.childFolderCount : 0;
            if (childCount > 0) {
                await this.loadChildFoldersRecursive(client, userBaseUri, folder, index, visitedIds, 1);
            }
        }

        const cacheKey = this.folderCacheKey(creds, mailbox);
        if (cacheKey) {
            this.folderIndexCache.Set(cacheKey, index);
        }
        return index;
    }

    /**
     * Maps a well-known folder alias to the standard English display name returned by Graph.
     */
    private wellKnownDisplayName(wellKnownGraphName: string): string | undefined {
        const map: Record<string, string> = {
            'inbox': 'inbox',
            'sentitems': 'sent items',
            'drafts': 'drafts',
            'deleteditems': 'deleted items',
            'junkemail': 'junk email',
            'archive': 'archive',
        };
        return map[wellKnownGraphName.toLowerCase()];
    }

    /**
     * Fetches a single folder directly by Graph well-known alias or raw folder ID and adds it to the index.
     */
    private async fetchSingleGraphFolder(
        client: Client,
        userBaseUri: string,
        segment: string,
        index: MailboxFolderIndex
    ): Promise<CachedGraphFolder | null> {
        try {
            const safeSegment = this.encodeSafeGraphSegment(segment, 'FolderID');
            const raw = (await client.api(`${userBaseUri}/mailFolders/${safeSegment}`).get()) as {
                id?: unknown;
                displayName?: unknown;
                parentFolderId?: unknown;
            } | null;
            if (typeof raw?.id === 'string' && raw.id.length > 0) {
                const displayName = typeof raw.displayName === 'string' && raw.displayName.length > 0 ? raw.displayName : segment;
                const folder: CachedGraphFolder = {
                    id: raw.id,
                    displayName,
                    parentFolderId: typeof raw.parentFolderId === 'string' ? raw.parentFolderId : undefined,
                    fullPath: displayName,
                };
                this.indexGraphFolder(index, folder, true);
                return folder;
            }
        } catch {
            // Folder does not exist or is inaccessible
        }
        return null;
    }

    /**
     * Resolves a single folder specifier (raw ID, path like `Inbox/GitHub`, well-known alias, or
     * case-insensitive display name) to one or more concrete Graph folder IDs.
     */
    private async resolveFolderSpecifier(
        specifier: string,
        index: MailboxFolderIndex,
        client: Client,
        userBaseUri: string
    ): Promise<string[]> {
        const trimmed = specifier.trim();
        if (!trimmed) {
            return [];
        }

        const exactById = index.byId.get(trimmed);
        if (exactById) {
            return [exactById.id];
        }

        const normalizedPath = trimmed
            .replace(/\\/g, '/')
            .split('/')
            .map((segment) => segment.trim())
            .filter((segment) => segment.length > 0)
            .join('/')
            .toLowerCase();
        const exactByPath = index.byPathLower.get(normalizedPath);
        if (exactByPath) {
            return [exactByPath.id];
        }

        // Handle path starting with a well-known alias (e.g. 'sent/sub' -> 'sent items/sub')
        if (normalizedPath.includes('/')) {
            const segments = normalizedPath.split('/');
            const rootWellKnown = this.resolveWellKnownFolder(segments[0]);
            const canonicalRoot = rootWellKnown ? this.wellKnownDisplayName(rootWellKnown) : undefined;
            if (canonicalRoot) {
                const rewritten = [canonicalRoot, ...segments.slice(1)].join('/');
                const match = index.byPathLower.get(rewritten);
                if (match) {
                    return [match.id];
                }
            }
            return [];
        }

        const wellKnown = this.resolveWellKnownFolder(trimmed);
        if (wellKnown) {
            const canonicalDisplay = this.wellKnownDisplayName(wellKnown);
            if (canonicalDisplay) {
                const displayMatches = index.byDisplayNameLower.get(canonicalDisplay);
                if (displayMatches && displayMatches.length > 0) {
                    return [displayMatches[0].id];
                }
            }
            const fetched = await this.fetchSingleGraphFolder(client, userBaseUri, wellKnown, index);
            return fetched ? [fetched.id] : [];
        }

        const byName = index.byDisplayNameLower.get(normalizedPath);
        if (byName && byName.length > 0) {
            return byName.map((f) => f.id);
        }

        // Last resort: try direct lookup in case caller supplied a hidden raw Graph folder ID
        if (!trimmed.includes(' ')) {
            const fetched = await this.fetchSingleGraphFolder(client, userBaseUri, trimmed, index);
            if (fetched) {
                return [fetched.id];
            }
        }
        return [];
    }

    /**
     * Resolves `IncludeFolders` and `ExcludeFolders` into the optimal Graph endpoint path and
     * OData `$filter` clauses. Never falls back to an unfiltered mailbox query when
     * `IncludeFolders` is supplied and none of the requested folders can be resolved.
     */
    private async buildFolderFilterPlan(
        client: Client,
        userBaseUri: string,
        creds: ResolvedMSGraphCredentials,
        mailbox: string,
        includeFolders?: string[],
        excludeFolders?: string[]
    ): Promise<ResolvedFolderFilterPlan> {
        const defaultPath = `${userBaseUri}/messages`;
        const includeSpecs = (includeFolders ?? []).map((s) => s.trim()).filter((s) => s.length > 0);
        const excludeSpecs = (excludeFolders ?? []).map((s) => s.trim()).filter((s) => s.length > 0);

        if (includeSpecs.length === 0 && excludeSpecs.length === 0) {
            return {
                messagesPath: defaultPath,
                odataClauses: [],
                includeApplied: false,
                excludeApplied: false,
                effectiveIncludeIds: [],
                shortCircuitEmpty: false,
                folderIndex: null,
            };
        }

        const folderIndex = await this.getOrLoadFolderIndex(client, userBaseUri, creds, mailbox);

        const resolvedIncludeIds: string[] = [];
        const includeSeen = new Set<string>();
        const unresolvedIncludes: string[] = [];
        for (const spec of includeSpecs) {
            const ids = await this.resolveFolderSpecifier(spec, folderIndex, client, userBaseUri);
            if (ids.length === 0) {
                unresolvedIncludes.push(spec);
            } else {
                for (const id of ids) {
                    if (!includeSeen.has(id)) {
                        includeSeen.add(id);
                        resolvedIncludeIds.push(id);
                    }
                }
            }
        }

        if (includeSpecs.length > 0 && resolvedIncludeIds.length === 0) {
            return {
                messagesPath: defaultPath,
                odataClauses: [],
                includeApplied: false,
                excludeApplied: false,
                effectiveIncludeIds: [],
                shortCircuitEmpty: false,
                errorMessage: `Could not resolve requested IncludeFolders (${unresolvedIncludes.join(', ')}) in mailbox '${mailbox}'. Call ListFolders to inspect available folders.`,
                folderIndex,
            };
        }

        const resolvedExcludeIds: string[] = [];
        const excludeSeen = new Set<string>();
        for (const spec of excludeSpecs) {
            const ids = await this.resolveFolderSpecifier(spec, folderIndex, client, userBaseUri);
            for (const id of ids) {
                if (!excludeSeen.has(id)) {
                    excludeSeen.add(id);
                    resolvedExcludeIds.push(id);
                }
            }
        }

        const effectiveIncludeIds = resolvedIncludeIds.filter((id) => !excludeSeen.has(id));
        if (includeSpecs.length > 0 && effectiveIncludeIds.length === 0) {
            return {
                messagesPath: defaultPath,
                odataClauses: [],
                includeApplied: true,
                excludeApplied: excludeSpecs.length > 0,
                effectiveIncludeIds: [],
                shortCircuitEmpty: true,
                folderIndex,
            };
        }

        if (effectiveIncludeIds.length === 1) {
            const safeFolderId = this.encodeSafeGraphSegment(effectiveIncludeIds[0], 'FolderID');
            return {
                messagesPath: `${userBaseUri}/mailFolders/${safeFolderId}/messages`,
                odataClauses: [],
                includeApplied: true,
                excludeApplied: excludeSpecs.length > 0,
                effectiveIncludeIds,
                shortCircuitEmpty: false,
                folderIndex,
            };
        }

        const odataClauses: string[] = [];
        if (effectiveIncludeIds.length > 1) {
            const orParts = effectiveIncludeIds.map((id) => `parentFolderId eq '${this.escapeODataString(id)}'`);
            odataClauses.push(`(${orParts.join(' or ')})`);
            return {
                messagesPath: defaultPath,
                odataClauses,
                includeApplied: true,
                excludeApplied: excludeSpecs.length > 0,
                effectiveIncludeIds,
                shortCircuitEmpty: false,
                folderIndex,
            };
        }

        // ExcludeFolders only (no IncludeFolders)
        for (const id of resolvedExcludeIds) {
            odataClauses.push(`(parentFolderId ne '${this.escapeODataString(id)}')`);
        }
        return {
            messagesPath: defaultPath,
            odataClauses,
            includeApplied: false,
            excludeApplied: excludeSpecs.length > 0,
            effectiveIncludeIds: [],
            shortCircuitEmpty: false,
            folderIndex,
        };
    }

    /**
     * Resolves a folder name to its Microsoft Graph well-known name when it is one,
     * matching case-insensitively against both friendly aliases and the canonical Graph
     * names. Graph accepts a well-known name directly in a resource path (no ID-resolution
     * call needed). Returns undefined for a custom display name, which then requires a
     * lookup. Shared by findSystemFolder and the CreateSubscription resource builder.
     */
    private resolveWellKnownFolder(folderName: string): string | undefined {
        const wellKnownNames: Record<string, string> = {
            'inbox': 'inbox',
            'sent': 'sentitems',
            'sent items': 'sentitems',
            'sentitems': 'sentitems',
            'draft': 'drafts',
            'drafts': 'drafts',
            'deleted': 'deleteditems',
            'deleted items': 'deleteditems',
            'deleteditems': 'deleteditems',
            'trash': 'deleteditems',
            'junk': 'junkemail',
            'junk email': 'junkemail',
            'junkemail': 'junkemail',
            'spam': 'junkemail',
            'archive': 'archive'
        };
        return wellKnownNames[folderName.toLowerCase()];
    }

    /**
     * Extracts an HTTP status code from a thrown Microsoft Graph client error. The
     * middleware client throws a GraphError-shaped object carrying a numeric statusCode;
     * this narrows an untyped catch value to that code (or undefined when absent).
     */
    private getGraphStatusCode(ex: unknown): number | undefined {
        if (ex && typeof ex === 'object' && 'statusCode' in ex) {
            const sc = (ex as { statusCode?: unknown }).statusCode;
            return typeof sc === 'number' ? sc : undefined;
        }
        return undefined;
    }

    /**
     * Parses the mailbox identifier (user ID / email) out of a Graph change-notification
     * resource string. Tolerant of both Users/{id}/Messages/{msgId} and
     * users/{id}/mailFolders('...')/messages/{msgId} shapes, case-insensitively. Returns
     * undefined when no pattern matches - the identifier is a routing convenience only.
     */
    private parseIdentifierFromResource(resource: unknown): string | undefined {
        if (typeof resource !== 'string') {
            return undefined;
        }
        const match = resource.match(/users\/([^/]+)/i);
        return match ? match[1] : undefined;
    }

    /**
     * Maps a raw Graph changeType value onto the normalized SubscriptionChangeType union,
     * returning undefined for anything unrecognized.
     */
    private mapChangeType(raw: unknown): SubscriptionChangeType | undefined {
        if (raw === 'created' || raw === 'updated' || raw === 'deleted') {
            return raw;
        }
        return undefined;
    }

    /**
     * Maps a raw Graph lifecycleEvent value onto the normalized lifecycle-event union,
     * returning undefined for anything unrecognized.
     */
    private mapLifecycleEvent(raw: unknown): NormalizedNotification['LifecycleEvent'] | undefined {
        if (raw === 'subscriptionRemoved' || raw === 'missed' || raw === 'reauthorizationRequired') {
            return raw;
        }
        return undefined;
    }

    /**
     * Clamps a requested subscription expiration to Graph's maximum lifetime, returning an
     * ISO-8601 UTC string. When no expiration is requested (or it exceeds the max), the
     * maximum-allowed expiration from now is used.
     */
    private clampExpiration(requested?: Date): string {
        const max = new Date(Date.now() + MSGRAPH_MAX_SUBSCRIPTION_MINUTES * 60 * 1000);
        const effective = requested && requested.getTime() < max.getTime() ? requested : max;
        return effective.toISOString();
    }
}