import { TrimTrailingChars } from '@memberjunction/global';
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
  GetMessageMessage,
  GetMessagesParams,
  GetMessagesResult,
  MessageResult,
  ProcessedMessage,
  ProviderCredentialsBase,
  ReplyToMessageParams,
  ReplyToMessageResult,
  ParseEmailAddressList,
  resolveCredentialValue,
  validateRequiredCredentials,
  ProviderOperation,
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
  MessageFolder,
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
  MessageAttachment,
  DownloadAttachmentParams,
  DownloadAttachmentResult,
  CreateSubscriptionParams,
  RenewSubscriptionParams,
  DeleteSubscriptionParams,
  SubscriptionResult,
  SubscriptionCapabilities,
  WebhookNotificationInput,
  NormalizedNotification,
  ParseNotificationResult,
  BaseMessageResult,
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
  UpdateEventParams,
  GetEventsParams,
  GetEventsResult,
  GetEventsEvent,
  GetFreeBusyParams,
  GetFreeBusyResult,
  FreeBusyScheduleSlot,
  CreateCalendarEventParams,
  CreateCalendarEventResult,
  UpdateCalendarEventParams,
  UpdateCalendarEventResult,
  RespondToCalendarEventParams,
  RespondToCalendarEventResult,
  CancelCalendarEventParams,
  CancelCalendarEventResult,
  VerifyMailboxAccessParams,
  VerifyMailboxAccessResult
} from "@memberjunction/communication-types";
import { RegisterClass, MJLruCache } from "@memberjunction/global";
import { LogError, LogStatus } from "@memberjunction/core";
import * as Config from "./config";
import googleApis from 'googleapis';
import { BuildGoogleEventBody, ToCalendarChange, ToCalendarEvent } from "./calendar";

/**
 * Credentials for Gmail provider using OAuth2.
 * Extend ProviderCredentialsBase to support per-request credential override.
 *
 * @remarks
 * **TEMPORARY INTERFACE**: This interface is part of the interim credential solution for 2.x patch release.
 * In a future release, this will be integrated with the comprehensive credential management system.
 */
export interface GmailCredentials extends ProviderCredentialsBase {
  /** Google OAuth2 Client ID */
  clientId?: string;
  /** Google OAuth2 Client Secret */
  clientSecret?: string;
  /** OAuth2 Redirect URI */
  redirectUri?: string;
  /** OAuth2 Refresh Token */
  refreshToken?: string;
  /** Service account email (optional) */
  serviceAccountEmail?: string;
  /**
   * Optional per-request OAuth2 access token (for example, from a user's personal
   * `MJ: User Connected Account Tokens` record). When provided, Gmail and Google Calendar
   * calls authenticate directly with this Bearer token without requiring `GMAIL_REFRESH_TOKEN`.
   */
  accessToken?: string;
  /** Alias for `accessToken` indicating a per-user delegated OAuth2 access token. */
  delegatedAccessToken?: string;
  /**
   * Explicit opt-in required to execute outbound send operations (`SendSingleMessage`,
   * `ReplyToMessage`, `ForwardMessage`) when authenticating with `delegatedAccessToken`.
   */
  allowDelegatedSend?: boolean;
  /**
   * When true, Google Calendar calls route to `'primary'` instead of `Identifier` / `CalendarID`.
   * Defaults to `true` only when `delegatedAccessToken` is provided; plain `accessToken` callers
   * preserve explicit `CalendarID` / `Identifier` targeting unless opting in.
   */
  useDelegatedMeEndpoint?: boolean;
  /**
   * Explicit opt-in allowing delegated tokens (`usePrimaryCalendar: true`) to target an explicit
   * secondary `CalendarID` (after the caller verifies ownership via `ListCalendars`). Defaults to
   * `false` so untrusted callers cannot target arbitrary calendars via `CalendarID`.
   */
  allowDelegatedSecondaryCalendar?: boolean;
}

/**
 * Resolved Gmail credentials after merging request credentials with environment fallback
 */
interface ResolvedGmailCredentials {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  refreshToken: string;
  serviceAccountEmail: string;
  /** Set when caller supplied a per-request delegated/access token. */
  accessToken?: string;
  /** True when caller supplied a per-user `delegatedAccessToken`. */
  isExplicitDelegatedToken?: boolean;
  /** True when Calendar operations route to `'primary'` rather than explicit target/CalendarID. */
  usePrimaryCalendar?: boolean;
  /** Explicit opt-in required before delegated tokens may call send/reply/forward. */
  allowDelegatedSend?: boolean;
  /** Explicit opt-in allowing delegated tokens to target an explicit secondary `CalendarID`. */
  allowDelegatedSecondaryCalendar?: boolean;
}

/**
 * Cached Gmail label index on a mailbox client, kept with a short TTL.
 */
interface CachedGmailLabelIndex {
  fetchedAt: number;
  byId: Map<string, { id: string; name: string; isSystem: boolean }>;
  byNameLower: Map<string, { id: string; name: string; isSystem: boolean }>;
}

/**
 * Resolved Gmail label target for include/exclude search query composition.
 */
interface ResolvedGmailLabelTarget {
  id: string;
  name: string;
  queryTerm: string;
  negatedTerm: string;
  isSpamOrTrash: boolean;
}

/**
 * Outcome of resolving GetMessages IncludeFolders / ExcludeFolders for Gmail.
 */
interface ResolvedGmailFolderPlan {
  queryClauses: string[];
  includeApplied: boolean;
  excludeApplied: boolean;
  includeSpamTrash: boolean;
  preferredLabelIds: string[];
  shortCircuitEmpty: boolean;
  errorMessage?: string;
  labelIndex: CachedGmailLabelIndex | null;
}

/**
 * Cached Gmail client with associated user email
 */
interface CachedGmailClient {
  client: googleApis.gmail_v1.Gmail;
  userEmail: string | null;
  /** The OAuth2 client both APIs authenticate with, so a calendar client can share its tokens. */
  auth: InstanceType<typeof googleApis.google.auth.OAuth2>;
  /** Built on first calendar use only, so mail-only callers never construct it. */
  calendar?: googleApis.calendar_v3.Calendar;
  /** Short-TTL label index for folder/label filtering and FolderName resolution. */
  labelCache?: CachedGmailLabelIndex;
}

/** Short TTL (5 minutes) for per-mailbox Gmail label cache so newly created labels resolve quickly. */
const GMAIL_LABEL_CACHE_TTL_MS = 5 * 60 * 1000;

/** Canonical system label metadata used when mapping well-known aliases and message labelIds. */
const GMAIL_SYSTEM_LABEL_ALIASES: Record<string, { id: string; name: string; queryTerm: string; negatedTerm: string; isSpamOrTrash: boolean }> = {
  'inbox': { id: 'INBOX', name: 'Inbox', queryTerm: 'in:inbox', negatedTerm: '-in:inbox', isSpamOrTrash: false },
  'sent': { id: 'SENT', name: 'Sent', queryTerm: 'in:sent', negatedTerm: '-in:sent', isSpamOrTrash: false },
  'sent items': { id: 'SENT', name: 'Sent', queryTerm: 'in:sent', negatedTerm: '-in:sent', isSpamOrTrash: false },
  'sentitems': { id: 'SENT', name: 'Sent', queryTerm: 'in:sent', negatedTerm: '-in:sent', isSpamOrTrash: false },
  'draft': { id: 'DRAFT', name: 'Drafts', queryTerm: 'in:drafts', negatedTerm: '-in:drafts', isSpamOrTrash: false },
  'drafts': { id: 'DRAFT', name: 'Drafts', queryTerm: 'in:drafts', negatedTerm: '-in:drafts', isSpamOrTrash: false },
  'trash': { id: 'TRASH', name: 'Trash', queryTerm: 'in:trash', negatedTerm: '-in:trash', isSpamOrTrash: true },
  'deleted': { id: 'TRASH', name: 'Trash', queryTerm: 'in:trash', negatedTerm: '-in:trash', isSpamOrTrash: true },
  'deleted items': { id: 'TRASH', name: 'Trash', queryTerm: 'in:trash', negatedTerm: '-in:trash', isSpamOrTrash: true },
  'deleteditems': { id: 'TRASH', name: 'Trash', queryTerm: 'in:trash', negatedTerm: '-in:trash', isSpamOrTrash: true },
  'bin': { id: 'TRASH', name: 'Trash', queryTerm: 'in:trash', negatedTerm: '-in:trash', isSpamOrTrash: true },
  'spam': { id: 'SPAM', name: 'Spam', queryTerm: 'in:spam', negatedTerm: '-in:spam', isSpamOrTrash: true },
  'junk': { id: 'SPAM', name: 'Spam', queryTerm: 'in:spam', negatedTerm: '-in:spam', isSpamOrTrash: true },
  'junk email': { id: 'SPAM', name: 'Spam', queryTerm: 'in:spam', negatedTerm: '-in:spam', isSpamOrTrash: true },
  'junkemail': { id: 'SPAM', name: 'Spam', queryTerm: 'in:spam', negatedTerm: '-in:spam', isSpamOrTrash: true },
  'starred': { id: 'STARRED', name: 'Starred', queryTerm: 'is:starred', negatedTerm: '-is:starred', isSpamOrTrash: false },
  'important': { id: 'IMPORTANT', name: 'Important', queryTerm: 'is:important', negatedTerm: '-is:important', isSpamOrTrash: false },
};

/** Friendly display names for Gmail's built-in system folder label IDs. */
const GMAIL_PRIMARY_SYSTEM_LABELS: Record<string, string> = {
  'INBOX': 'Inbox',
  'SENT': 'Sent',
  'DRAFT': 'Drafts',
  'TRASH': 'Trash',
  'SPAM': 'Spam',
};

/** State/category label IDs that do not represent a message's primary folder. */
const GMAIL_META_LABEL_IDS = new Set<string>(['UNREAD', 'STARRED', 'IMPORTANT', 'CHAT']);

/**
 * Gmail's mailbox watch (a `users.watch` registration) expires after roughly 7 days,
 * so the consumer MUST re-watch before then. Expressed in minutes (7 × 24 × 60) to match
 * {@link SubscriptionCapabilities.MaxLifetimeMinutes}.
 */
const GMAIL_MAX_SUBSCRIPTION_MINUTES = 10080;

/** A guard against a misbehaving sync stream, not a real limit. */
const GOOGLE_MAX_SYNC_PAGES = 1000;

/**
 * Provider-specific extras for a Gmail push subscription, passed via
 * {@link CreateSubscriptionParams.ContextData} / {@link RenewSubscriptionParams.ContextData}.
 */
interface GmailSubscriptionContext {
  /**
   * The fully-qualified Google Cloud Pub/Sub topic the mailbox watch publishes to, e.g.
   * `projects/{project}/topics/{topic}`. REQUIRED - Gmail delivers push via Pub/Sub, not
   * an HTTP endpoint.
   */
  topicName?: string;
  /**
   * Label IDs to restrict the watch to. Defaults to `['INBOX']`.
   */
  labelIds?: string[];
  /**
   * Whether {@link GmailSubscriptionContext.labelIds} are an allow-list (`'include'`) or a
   * deny-list (`'exclude'`). Passed through to Gmail verbatim when set.
   */
  labelFilterBehavior?: string;
}

/**
 * The JSON payload Gmail base64-encodes into the Pub/Sub `message.data` field.
 */
interface GmailPushData {
  emailAddress?: string;
  historyId?: string | number;
}

/**
 * Implementation of the Gmail provider for sending and receiving messages
 */
/**
 * Gmail's `after:` / `before:` accept epoch SECONDS as well as `YYYY/MM/DD`. Seconds are used
 * deliberately: the date form is day-granular in the mailbox's own timezone, which would move an
 * instant-based bound by up to a day without saying so.
 *
 * Both operators are EXCLUSIVE, while `ReceivedAfter` / `ReceivedBefore` are documented as
 * inclusive. Each bound is therefore widened by one second so the boundary message is returned
 * rather than dropped. That errs toward returning one extra message, which a caller de-duplicates;
 * the opposite error loses mail silently, which it cannot detect at all.
 */
function GmailBoundSeconds(when: Date, bound: 'after' | 'before'): number {
  const seconds = Math.floor(when.getTime() / 1000);
  return bound === 'after' ? seconds - 1 : seconds + 1;
}

@RegisterClass(BaseCommunicationProvider, 'Gmail')
export class GmailProvider extends BaseCommunicationProvider {
  /**
   * Gmail filters all three server-side via search operators, so none are emulated here. Note the date
   * bound is approximate at second granularity — see `GmailBoundSeconds`.
   */
  public override get MessageRetrieval(): MessageRetrievalCapabilities {
    return { FilterByReceivedDate: true, FilterByUnread: true, FilterByFolder: true };
  }

  /** Cached Gmail client for environment credentials */
  private envGmailClient: CachedGmailClient | null = null;

  /**
   * Cache of Gmail clients keyed by clientId + refresh-token-prefix. Bounded
   * LRU(100) + 1-hour TTL — prior unbounded `Map` retained credential-derived
   * OAuth2 clients (and refresh-token fragments) indefinitely. See audit R2-C3.
   */
  private clientCache: MJLruCache<string, CachedGmailClient> = new MJLruCache<string, CachedGmailClient>({
    maxSize: 100,
    ttlMs: 60 * 60 * 1000,
  });

  /**
   * Resolves credentials by merging request credentials with environment fallback
   */
  private resolveCredentials(credentials?: GmailCredentials): ResolvedGmailCredentials {
    const disableFallback = credentials?.disableEnvironmentFallback ?? false;
    const delegatedToken = credentials?.delegatedAccessToken?.trim();
    const explicitAccessToken = credentials?.accessToken?.trim();
    const accessToken = delegatedToken || explicitAccessToken;
    const usePrimaryCalendar = credentials?.useDelegatedMeEndpoint ?? Boolean(delegatedToken);

    if (accessToken) {
      // Never inherit environment GMAIL_REFRESH_TOKEN or client secrets when using per-request delegated/access tokens.
      return {
        clientId: credentials?.clientId?.trim() || '',
        clientSecret: credentials?.clientSecret?.trim() || '',
        redirectUri: credentials?.redirectUri?.trim() || '',
        refreshToken: delegatedToken ? '' : (credentials?.refreshToken?.trim() || ''),
        serviceAccountEmail: credentials?.serviceAccountEmail?.trim() || '',
        accessToken,
        isExplicitDelegatedToken: Boolean(delegatedToken),
        usePrimaryCalendar,
        allowDelegatedSend: Boolean(credentials?.allowDelegatedSend),
        allowDelegatedSecondaryCalendar: Boolean(credentials?.allowDelegatedSecondaryCalendar)
      };
    }

    const clientId = resolveCredentialValue(credentials?.clientId, Config.GMAIL_CLIENT_ID, disableFallback);
    const clientSecret = resolveCredentialValue(credentials?.clientSecret, Config.GMAIL_CLIENT_SECRET, disableFallback);
    const redirectUri = resolveCredentialValue(credentials?.redirectUri, Config.GMAIL_REDIRECT_URI, disableFallback);
    const refreshToken = resolveCredentialValue(credentials?.refreshToken, Config.GMAIL_REFRESH_TOKEN, disableFallback);
    const serviceAccountEmail = resolveCredentialValue(credentials?.serviceAccountEmail, Config.GMAIL_SERVICE_ACCOUNT_EMAIL, disableFallback);

    // Validate required credentials
    validateRequiredCredentials(
      { clientId, clientSecret, redirectUri, refreshToken },
      ['clientId', 'clientSecret', 'redirectUri', 'refreshToken'],
      'Gmail'
    );

    return {
      clientId: clientId!,
      clientSecret: clientSecret!,
      redirectUri: redirectUri!,
      refreshToken: refreshToken!,
      serviceAccountEmail: serviceAccountEmail || ''
    };
  }

  /**
   * Creates a Gmail client with the given credentials, keeping its OAuth2 client for the calendar
   */
  private createGmailClient(creds: ResolvedGmailCredentials): CachedGmailClient {
    // Create OAuth2 client
    const oauth2Client = new googleApis.google.auth.OAuth2(
      creds.clientId,
      creds.clientSecret,
      creds.redirectUri
    );

    if (creds.accessToken) {
      oauth2Client.setCredentials({
        access_token: creds.accessToken,
        ...(creds.refreshToken ? { refresh_token: creds.refreshToken } : {})
      });
    } else {
      // Set refresh token to automatically refresh access tokens
      oauth2Client.setCredentials({
        refresh_token: creds.refreshToken
      });
    }

    // Create Gmail API client
    const client = googleApis.google.gmail({
      version: 'v1',
      auth: oauth2Client
    });
    return { client, userEmail: null, auth: oauth2Client };
  }

  /**
   * Gets a Gmail client for the given credentials, using caching for efficiency
   */
  private getGmailClient(creds: ResolvedGmailCredentials): CachedGmailClient {
    // Per-request delegated access tokens are never cached or routed to the shared env client.
    if (creds.accessToken) {
      return this.createGmailClient(creds);
    }

    // Check if using environment credentials (can use shared client)
    const isEnvCredentials =
      creds.clientId === Config.GMAIL_CLIENT_ID &&
      creds.clientSecret === Config.GMAIL_CLIENT_SECRET &&
      creds.refreshToken === Config.GMAIL_REFRESH_TOKEN;

    if (isEnvCredentials) {
      if (!this.envGmailClient) {
        this.envGmailClient = this.createGmailClient(creds);
      }
      return this.envGmailClient;
    }

    // For per-request credentials, use cached client by credential key
    const cacheKey = `${creds.clientId}:${creds.refreshToken.substring(0, 10)}`;
    let cached = this.clientCache.Get(cacheKey);

    if (!cached) {
      cached = this.createGmailClient(creds);
      this.clientCache.Set(cacheKey, cached);
    }

    return cached;
  }

  /**
   * Gets the authenticated user's email address for a given cached client
   */
  private async getUserEmail(cached: CachedGmailClient): Promise<string | null> {
    if (cached.userEmail) {
      return cached.userEmail;
    }

    try {
      // Get user profile to verify authentication
      const response = await cached.client.users.getProfile({
        userId: 'me'
      });

      if (response.data && response.data.emailAddress) {
        cached.userEmail = response.data.emailAddress;
        return cached.userEmail;
      }
      return null;
    } catch (error: unknown) {
      LogError('Failed to get Gmail user email', undefined, error);
      return null;
    }
  }

  /**
   * SECURITY: strips CR/LF from a value before it is interpolated into an RFC-2822
   * header line. Without this, a caller-controlled To/Cc/Bcc/Subject/From containing
   * "\r\n" injects arbitrary additional headers (or body content) into the raw message.
   */
  private sanitizeHeaderValue(value: string | null | undefined): string {
    if (!value) return '';
    return String(value).replace(/[\r\n]+/g, ' ');
  }

  /**
   * Encode and format email content for Gmail API
   */
  private createEmailContent(message: ProcessedMessage, creds: ResolvedGmailCredentials): string {
    // Get sender email — sanitize every header value against CRLF header injection
    const from = this.sanitizeHeaderValue(message.From || creds.serviceAccountEmail);
    const fromName = this.sanitizeHeaderValue(message.FromName);
    const fromHeader = fromName ? `${fromName} <${from}>` : from;

    // Create email content
    const subject = this.sanitizeHeaderValue(message.ProcessedSubject);
    const to = this.sanitizeHeaderValue(message.To);
    const cc = this.sanitizeHeaderValue(message.CCRecipients?.join(', '));
    const bcc = this.sanitizeHeaderValue(message.BCCRecipients?.join(', '));
    
    // Headers
    let emailContent = [
      `From: ${fromHeader}`,
      `To: ${to}`,
      `Subject: ${subject}`
    ];
    
    // Add CC and BCC if present
    if (cc) emailContent.push(`Cc: ${cc}`);
    if (bcc) emailContent.push(`Bcc: ${bcc}`);
    
    // Add content type and message body
    if (message.ProcessedHTMLBody) {
      // For HTML emails
      const boundary = `boundary_${Math.random().toString(36).substring(2)}`;
      emailContent.push('MIME-Version: 1.0');
      emailContent.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
      emailContent.push('');
      
      // Text part
      emailContent.push(`--${boundary}`);
      emailContent.push('Content-Type: text/plain; charset=UTF-8');
      emailContent.push('');
      emailContent.push(message.ProcessedBody || '');
      emailContent.push('');
      
      // HTML part
      emailContent.push(`--${boundary}`);
      emailContent.push('Content-Type: text/html; charset=UTF-8');
      emailContent.push('');
      emailContent.push(message.ProcessedHTMLBody);
      emailContent.push('');
      
      emailContent.push(`--${boundary}--`);
    } else {
      // Plain text email
      emailContent.push('Content-Type: text/plain; charset=UTF-8');
      emailContent.push('');
      emailContent.push(message.ProcessedBody || '');
    }
    
    return TrimTrailingChars(Buffer.from(emailContent.join('\r\n')).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'), '=');
  }

  /**
   * Sends a single message using the Gmail API
   * @param message - The message to send
   * @param credentials - Optional credentials override for this request.
   *                      If not provided, uses environment variables.
   *                      Set `credentials.disableEnvironmentFallback = true` to require explicit credentials.
   */
  public async SendSingleMessage(
    message: ProcessedMessage,
    credentials?: GmailCredentials
  ): Promise<MessageResult> {
    try {
      // Resolve credentials (request credentials with env fallback)
      const creds = this.resolveCredentials(credentials);
      if (creds.isExplicitDelegatedToken && !creds.allowDelegatedSend) {
        return {
          Message: message,
          Success: false,
          Error: 'Delegated OAuth credentials require explicit allowDelegatedSend=true to send messages.'
        };
      }
      const cached = this.getGmailClient(creds);

      // DRY RUN: run the full local pipeline (credential resolution/validation, OAuth2 client
      // construction, complete base64url RFC-2822 payload construction) but NEVER contact Google —
      // which is why the getUserEmail() profile round-trip below is also skipped on this path.
      if (message.DryRun) {
        this.createEmailContent(message, creds);
        LogStatus(`[DryRun] Gmail: raw RFC-2822 payload constructed for ${message.To} — external send skipped`);
        return {
          Message: message,
          Success: true,
          Error: '',
          DryRun: true
        };
      }

      // Get user email
      const userEmail = await this.getUserEmail(cached);
      if (!userEmail) {
        return {
          Message: message,
          Success: false,
          Error: 'Could not get user email'
        };
      }

      // Create raw email content in base64 URL-safe format
      const raw = this.createEmailContent(message, creds);

      // Send the email
      const result = await cached.client.users.messages.send({
        userId: 'me',
        requestBody: {
          raw
        }
      });

      if (result && result.status >= 200 && result.status < 300) {
        LogStatus(`Email sent via Gmail: ${result.statusText}`);
        return {
          Message: message,
          Success: true,
          Error: ''
        };
      } else {
        LogError('Failed to send email via Gmail', undefined, result);
        return {
          Message: message,
          Success: false,
          Error: `Failed to send email: ${result?.statusText || 'Unknown error'}`
        };
      }
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Error sending message';
      LogError('Error sending message via Gmail', undefined, error);
      return {
        Message: message,
        Success: false,
        Error: errorMessage
      };
    }
  }

  /**
   * Gets messages from Gmail
   * @param params - Parameters for fetching messages
   * @param credentials - Optional credentials override for this request.
   *                      If not provided, uses environment variables.
   *                      Set `credentials.disableEnvironmentFallback = true` to require explicit credentials.
   */
  public async GetMessages(
    params: GetMessagesParams,
    credentials?: GmailCredentials
  ): Promise<GetMessagesResult> {
    try {
      // Resolve credentials (request credentials with env fallback)
      const creds = this.resolveCredentials(credentials);
      const cached = this.getGmailClient(creds);

      const userEmail = await this.getUserEmail(cached);
      if (!userEmail) {
        return {
          Success: false,
          Messages: [],
          ErrorMessage: 'Could not get user email'
        };
      }

      // Build query. COMPOSED, not assigned. The ContextData branch below used to overwrite the
      // whole query, so a caller passing it alongside UnreadOnly silently got read mail back. Every
      // term now narrows: Gmail joins search terms with an implicit AND, hence the space operator.
      const applied: AppliedMessageFilters = {
        ReceivedAfter: false,
        ReceivedBefore: false,
        UnreadOnly: false,
        IncludeFolders: false,
        ExcludeFolders: false,
      };
      const clauses: string[] = [];

      const folderPlan = await this.buildGmailFolderFilterPlan(
        cached,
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
        clauses.push('is:unread');
        applied.UnreadOnly = true;
      }

      if (params.ReceivedAfter) {
        clauses.push(`after:${GmailBoundSeconds(params.ReceivedAfter, 'after')}`);
        applied.ReceivedAfter = true;
      }

      if (params.ReceivedBefore) {
        clauses.push(`before:${GmailBoundSeconds(params.ReceivedBefore, 'before')}`);
        applied.ReceivedBefore = true;
      }

      if (folderPlan.shortCircuitEmpty) {
        return {
          Success: true,
          Messages: [],
          AppliedFilters: applied,
        };
      }

      clauses.push(...folderPlan.queryClauses);

      if (params.ContextData?.query) {
        clauses.push(String(params.ContextData.query));
      }

      const query: string = CombineFilterClauses(clauses, ' ');

      // Get messages
      const listRequest: googleApis.gmail_v1.Params$Resource$Users$Messages$List = {
        userId: 'me',
        maxResults: params.NumMessages,
        q: query
      };
      if (folderPlan.includeSpamTrash) {
        listRequest.includeSpamTrash = true;
      }
      const response = await cached.client.users.messages.list(listRequest);

      if (!response.data.messages || response.data.messages.length === 0) {
        // AppliedFilters belongs on the EMPTY result too. Zero messages is precisely when a caller
        // cannot tell "the narrowing worked and nothing matched" from "the narrowing was ignored
        // and the mailbox is empty", so omitting it here would defeat the field's whole purpose.
        return {
          Success: true,
          Messages: [],
          AppliedFilters: applied
        };
      }

      // Get full message details for each message ID
      const messagePromises = response.data.messages.map(async (message) => {
        const fullMessage = await cached.client.users.messages.get({
          userId: 'me',
          id: message.id || '',
          format: 'full'
        });

        return fullMessage.data;
      });

      const fullMessages = await Promise.all(messagePromises);

      // Load label index if not already loaded and any returned message carries a custom label ID
      let labelIndex = folderPlan.labelIndex ?? this.getCachedGmailLabelIndex(cached);
      const hasUnknownCustomLabel = fullMessages.some((m) =>
        (m.labelIds ?? []).some((lid) => this.isCustomGmailLabelId(lid) && !labelIndex?.byId.has(lid))
      );
      if (hasUnknownCustomLabel) {
        labelIndex = await this.getOrLoadGmailLabelIndex(cached);
      }

      // Process messages into standard format
      const processedMessages: GetMessageMessage[] = fullMessages.map(message => {
        // Extract headers
        const headers = message.payload?.headers || [];
        const getHeader = (name: string) => {
          const header = headers.find(h => h.name?.toLowerCase() === name.toLowerCase());
          return header ? header.value : '';
        };

        const from = getHeader('from');
        const to = getHeader('to');
        const subject = getHeader('subject');
        const replyTo = getHeader('reply-to') ? [getHeader('reply-to')] : [from];

        // Extract body by recursively walking the full MIME tree (handles
        // embedded images, multipart/alternative, and HTML-only messages).
        const body = this.extractBody(message.payload);
        const primaryFolder = this.resolveMessagePrimaryFolder(
          message.labelIds,
          labelIndex,
          folderPlan.preferredLabelIds
        );

        return {
          ...(params.IncludeHeaders ? { Headers: CollectInboundHeaders(headers) } : {}),
          From: from || '',
          To: to || '',
          ToRecipients: ParseEmailAddressList(to),
          CCRecipients: ParseEmailAddressList(getHeader('cc')),
          ReplyTo: replyTo.map(r => r || ''),
          Subject: subject || '',
          Body: body,
          ExternalSystemRecordID: message.id || '',
          ThreadID: message.threadId || '',
          FolderID: primaryFolder.FolderID,
          FolderName: primaryFolder.FolderName,
        };
      });

      // Mark as read if requested
      if (params.ContextData?.MarkAsRead) {
        for (const message of fullMessages) {
          if (message.id) {
            await this.markMessageAsRead(cached.client, message.id);
          }
        }
      }

      return {
        Success: true,
        Messages: processedMessages,
        SourceData: fullMessages,
        AppliedFilters: applied
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Error getting messages';
      LogError('Error getting messages from Gmail', undefined, error);
      return {
        Success: false,
        Messages: [],
        ErrorMessage: errorMessage
      };
    }
  }

  /**
   * Reply to a message using Gmail API
   * @param params - Parameters for replying to a message
   * @param credentials - Optional credentials override for this request.
   *                      If not provided, uses environment variables.
   *                      Set `credentials.disableEnvironmentFallback = true` to require explicit credentials.
   */
  public async ReplyToMessage(
    params: ReplyToMessageParams,
    credentials?: GmailCredentials
  ): Promise<ReplyToMessageResult> {
    try {
      if (!params.MessageID) {
        return {
          Success: false,
          ErrorMessage: 'Message ID not provided'
        };
      }

      // Resolve credentials (request credentials with env fallback)
      const creds = this.resolveCredentials(credentials);
      if (creds.isExplicitDelegatedToken && !creds.allowDelegatedSend) {
        return {
          Success: false,
          ErrorMessage: 'Delegated OAuth credentials require explicit allowDelegatedSend=true to reply to messages.'
        };
      }
      const cached = this.getGmailClient(creds);

      // Get the original message to obtain threadId
      const originalMessage = await cached.client.users.messages.get({
        userId: 'me',
        id: params.MessageID
      });

      if (!originalMessage.data.threadId) {
        return {
          Success: false,
          ErrorMessage: 'Could not get thread ID from original message'
        };
      }

      // Create raw email content
      const raw = this.createEmailContent(params.Message, creds);

      // Send the reply in the same thread
      const result = await cached.client.users.messages.send({
        userId: 'me',
        requestBody: {
          raw,
          threadId: originalMessage.data.threadId
        }
      });

      if (result && result.status >= 200 && result.status < 300) {
        return {
          Success: true,
          Result: result.data
        };
      } else {
        return {
          Success: false,
          ErrorMessage: `Failed to reply to message: ${result?.statusText || 'Unknown error'}`
        };
      }
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Error replying to message';
      LogError('Error replying to message via Gmail', undefined, error);
      return {
        Success: false,
        ErrorMessage: errorMessage
      };
    }
  }

  /**
   * Forward a message using Gmail API
   * @param params - Parameters for forwarding a message
   * @param credentials - Optional credentials override for this request.
   *                      If not provided, uses environment variables.
   *                      Set `credentials.disableEnvironmentFallback = true` to require explicit credentials.
   */
  public async ForwardMessage(
    params: ForwardMessageParams,
    credentials?: GmailCredentials
  ): Promise<ForwardMessageResult> {
    try {
      if (!params.MessageID) {
        return {
          Success: false,
          ErrorMessage: 'Message ID not provided'
        };
      }

      // Resolve credentials (request credentials with env fallback)
      const creds = this.resolveCredentials(credentials);
      if (creds.isExplicitDelegatedToken && !creds.allowDelegatedSend) {
        return {
          Success: false,
          ErrorMessage: 'Delegated OAuth credentials require explicit allowDelegatedSend=true to forward messages.'
        };
      }
      const cached = this.getGmailClient(creds);

      // Get the original message
      const originalMessage = await cached.client.users.messages.get({
        userId: 'me',
        id: params.MessageID,
        format: 'raw'
      });

      if (!originalMessage.data.raw) {
        return {
          Success: false,
          ErrorMessage: 'Could not get raw content of original message'
        };
      }

      // Convert raw message to proper format
      const rawContent = Buffer.from(originalMessage.data.raw, 'base64').toString('utf-8');

      // Build forwarded message — sanitize every header value against CRLF header injection
      const userEmail = this.sanitizeHeaderValue(await this.getUserEmail(cached));
      const to = this.sanitizeHeaderValue(params.ToRecipients.join(', '));
      const cc = this.sanitizeHeaderValue(params.CCRecipients?.join(', '));
      const bcc = this.sanitizeHeaderValue(params.BCCRecipients?.join(', '));

      // Parse the original email to extract subject
      const subjectMatch = rawContent.match(/Subject: (.*?)(\r?\n)/);
      const subject = this.sanitizeHeaderValue(subjectMatch ? `Fwd: ${subjectMatch[1]}` : 'Fwd: ');

      // Headers for new message
      const emailContent = [
        `From: ${userEmail}`,
        `To: ${to}`,
        `Subject: ${subject}`
      ];

      // Add CC and BCC if present
      if (cc) emailContent.push(`Cc: ${cc}`);
      if (bcc) emailContent.push(`Bcc: ${bcc}`);

      // Add content type
      const boundary = `boundary_${Math.random().toString(36).substring(2)}`;
      emailContent.push('MIME-Version: 1.0');
      emailContent.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
      emailContent.push('');

      // Forward comment
      if (params.Message) {
        emailContent.push(`--${boundary}`);
        emailContent.push('Content-Type: text/plain; charset=UTF-8');
        emailContent.push('');
        emailContent.push(params.Message);
        emailContent.push('');
      }

      // Original message as attachment
      emailContent.push(`--${boundary}`);
      emailContent.push('Content-Type: message/rfc822; name="forwarded_message.eml"');
      emailContent.push('Content-Disposition: attachment; filename="forwarded_message.eml"');
      emailContent.push('');
      emailContent.push(rawContent);
      emailContent.push('');

      emailContent.push(`--${boundary}--`);

      // Encode email content
      const raw = TrimTrailingChars(Buffer.from(emailContent.join('\r\n')).toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_'), '=');

      // Send the forwarded message
      const result = await cached.client.users.messages.send({
        userId: 'me',
        requestBody: {
          raw
        }
      });

      if (result && result.status >= 200 && result.status < 300) {
        return {
          Success: true,
          Result: result.data
        };
      } else {
        return {
          Success: false,
          ErrorMessage: `Failed to forward message: ${result?.statusText || 'Unknown error'}`
        };
      }
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Error forwarding message';
      LogError('Error forwarding message via Gmail', undefined, error);
      return {
        Success: false,
        ErrorMessage: errorMessage
      };
    }
  }

  /**
   * Helper to mark a message as read
   */
  private async markMessageAsRead(gmailClient: googleApis.gmail_v1.Gmail, messageId: string): Promise<boolean> {
    try {
      await gmailClient.users.messages.modify({
        userId: 'me',
        id: messageId,
        requestBody: {
          removeLabelIds: ['UNREAD']
        }
      });
      return true;
    } catch (error: unknown) {
      LogError(`Error marking message ${messageId} as read`, undefined, error);
      return false;
    }
  }

  /**
   * Creates a draft message in Gmail
   * @param params - Parameters for creating a draft
   * @param credentials - Optional credentials override for this request.
   *                      If not provided, uses environment variables.
   *                      Set `credentials.disableEnvironmentFallback = true` to require explicit credentials.
   */
  public async CreateDraft(
    params: CreateDraftParams,
    credentials?: GmailCredentials
  ): Promise<CreateDraftResult> {
    try {
      // Resolve credentials (request credentials with env fallback)
      const creds = this.resolveCredentials(credentials);
      const cached = this.getGmailClient(creds);

      const userEmail = await this.getUserEmail(cached);
      if (!userEmail) {
        return {
          Success: false,
          ErrorMessage: 'Could not get user email'
        };
      }

      // Reuse existing email content creation logic
      const raw = this.createEmailContent(params.Message, creds);

      // Create draft using Gmail API
      const result = await cached.client.users.drafts.create({
        userId: 'me',
        requestBody: {
          message: { raw }
        }
      });

      if (result && result.status >= 200 && result.status < 300) {
        LogStatus(`Draft created via Gmail: ${result.data.id}`);
        return {
          Success: true,
          DraftID: result.data.id || undefined,
          Result: result.data
        };
      } else {
        LogError('Failed to create draft via Gmail', undefined, result);
        return {
          Success: false,
          ErrorMessage: `Failed to create draft: ${result?.statusText || 'Unknown error'}`
        };
      }
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Error creating draft';
      LogError('Error creating draft via Gmail', undefined, error);
      return {
        Success: false,
        ErrorMessage: errorMessage
      };
    }
  }

  // ========================================================================
  // EXTENDED OPERATIONS - Gmail supports all mailbox operations via labels
  // ========================================================================

  /**
   * Returns the list of operations supported by the Gmail provider.
   * Gmail supports all mailbox and Google Calendar v3 operations.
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
      'ListFolders',       // Gmail uses labels instead of folders
      'CreateFolder',      // Gmail creates user labels
      'MarkAsRead',
      'ArchiveMessage',
      'SearchMessages',
      'ListAttachments',
      'DownloadAttachment',
      'CreateSubscription',
      'RenewSubscription',
      'DeleteSubscription',
      'ParseNotification',
      'CreateEvent',
      'UpdateEvent',
      'CancelEvent',
      'GetEvent',
      'SyncEvents',
      'GetEvents',
      'ListCalendars',
      'GetFreeBusy',
      'CreateCalendarEvent',
      'UpdateCalendarEvent',
      'RespondToCalendarEvent',
      'CancelCalendarEvent',
      'VerifyMailboxAccess'
    ];
  }

  /**
   * Creates an authenticated Google Calendar v3 client using the same OAuth2 credentials.
   */
  private createCalendarClient(creds: ResolvedGmailCredentials): googleApis.calendar_v3.Calendar {
    const oauth2Client = new googleApis.google.auth.OAuth2(
      creds.clientId,
      creds.clientSecret,
      creds.redirectUri
    );
    if (creds.accessToken) {
      oauth2Client.setCredentials({
        access_token: creds.accessToken,
        ...(creds.refreshToken ? { refresh_token: creds.refreshToken } : {})
      });
    } else {
      oauth2Client.setCredentials({
        refresh_token: creds.refreshToken
      });
    }
    return googleApis.google.calendar({
      version: 'v3',
      auth: oauth2Client
    });
  }

  /**
   * Normalizes a Google Calendar v3 event into MJ's GetEventsEvent format.
   */
  public override GetCalendarCapabilities(): CalendarCapabilities {
    return {
      SupportsCalendarRead: true,
      SupportsCalendarWrite: true,
      SupportsFreeBusy: true,
      SupportsFindMeetingTimes: false,
      SupportsRSVP: true,
      SupportsRecurrence: true,
      SupportsOnlineMeetingCreation: true,
      OnlineMeetingProvider: 'google_meet',
      SupportsMultipleCalendars: true,
      SupportsRoomResources: false,
      SupportsIncrementalSync: true,
    };
  }

  /**
   * Lists calendars from Google Calendar v3 (`calendar.calendarList.list`).
   */
  public override async ListCalendars(
    _params: ListCalendarsParams,
    credentials?: GmailCredentials
  ): Promise<ListCalendarsResult> {
    try {
      const creds = this.resolveCredentials(credentials);
      const maxCalendarPages = 10; // bounded Google calendarList pagination ceiling
      const calendar = this.createCalendarClient(creds);
      const items: googleApis.calendar_v3.Schema$CalendarListEntry[] = [];
      let pageToken: string | undefined;
      let pageCount = 0;
      do {
        const response = await calendar.calendarList.list({ pageToken });
        if (Array.isArray(response?.data?.items)) {
          items.push(...response.data.items);
        }
        pageToken = response?.data?.nextPageToken || undefined;
        pageCount++;
      } while (pageToken && pageCount < maxCalendarPages);

      const calendars: CalendarSummary[] = items
        .filter((c) => Boolean(c.id))
        .map((c) => ({
          CalendarID: c.id ?? 'primary',
          Name: c.summaryOverride || c.summary || c.id || 'Calendar',
          Color: c.backgroundColor || undefined,
          IsPrimary: c.primary === true,
          CanEdit: c.accessRole === 'owner' || c.accessRole === 'writer',
          OwnerEmail: c.primary && c.id && c.id.includes('@') ? c.id.toLowerCase() : undefined,
          TimeZone: c.timeZone || undefined,
        }));
      return { Success: true, Calendars: calendars, HasMore: Boolean(pageToken) };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      LogError('Error listing Google Calendars', undefined, error);
      return {
        Success: false,
        Calendars: [],
        ErrorMessage: `Google Calendar ListCalendars failed: ${errorMessage}`,
      };
    }
  }

  private toGetEventsEvent(raw: googleApis.calendar_v3.Schema$Event, calendarId?: string): GetEventsEvent {
    const isAllDay = Boolean(raw.start?.date && !raw.start?.dateTime);
    const startRaw = raw.start?.dateTime ?? (raw.start?.date ? `${raw.start.date}T00:00:00Z` : null);
    const endRaw = raw.end?.dateTime ?? (raw.end?.date ? `${raw.end.date}T00:00:00Z` : null);
    const startDate = startRaw ? new Date(startRaw) : null;
    const endDate = endRaw ? new Date(endRaw) : null;
    const organizer = raw.organizer?.email?.trim().toLowerCase() || undefined;
    const attendees = (raw.attendees ?? [])
      .map((a) => a.email?.trim().toLowerCase())
      .filter((a): a is string => !!a && a !== organizer);

    const attendeeDetails: CalendarEventAttendee[] = (raw.attendees ?? [])
      .map((a): CalendarEventAttendee | null => {
        const email = a.email?.trim();
        if (!email) return null;
        return {
          Email: email,
          Name: a.displayName?.trim() || undefined,
          Type: a.optional ? 'Optional' : 'Required',
          Response: this.mapGoogleAttendeeResponse(a.responseStatus),
        };
      })
      .filter((a): a is CalendarEventAttendee => a !== null);

    const selfAttendee = (raw.attendees ?? []).find((a) => a.self === true);
    const responseStatus: CalendarAttendeeResponse = selfAttendee
      ? this.mapGoogleAttendeeResponse(selfAttendee.responseStatus)
      : (raw.organizer?.self ? 'Accepted' : 'None');

    const videoEntry = (raw.conferenceData?.entryPoints ?? []).find((ep) => ep.entryPointType === 'video' && ep.uri);
    const joinUrl = raw.hangoutLink?.trim() || videoEntry?.uri?.trim() || null;
    const onlineProvider = this.detectGoogleMeetingProvider(joinUrl);
    const showAs: CalendarShowAs = raw.transparency === 'transparent' ? 'free' : 'busy';
    const isPrivate = raw.visibility === 'private' || raw.visibility === 'confidential';
    const updatedDate = raw.updated ? new Date(raw.updated) : null;

    return {
      ExternalSystemRecordID: raw.id ?? '',
      SeriesID: raw.recurringEventId ?? null,
      ICalUID: raw.iCalUID ?? null,
      CalendarID: calendarId?.trim() || undefined,
      Subject: raw.summary ?? '',
      Body: raw.description ?? '',
      StartTime: startDate && !Number.isNaN(startDate.getTime()) ? startDate : null,
      EndTime: endDate && !Number.isNaN(endDate.getTime()) ? endDate : null,
      IsAllDay: isAllDay,
      Location: raw.location ?? null,
      Organizer: organizer,
      OrganizerName: raw.organizer?.displayName?.trim() || undefined,
      Attendees: [...new Set(attendees)],
      AttendeeDetails: attendeeDetails.length > 0 ? attendeeDetails : undefined,
      IsCancelled: raw.status === 'cancelled',
      OnlineMeetingUrl: joinUrl,
      OnlineMeetingProvider: onlineProvider,
      ShowAs: showAs,
      ResponseStatus: responseStatus,
      WebLink: raw.htmlLink ?? null,
      IsPrivate: isPrivate || undefined,
      RecurrenceSummary: raw.recurringEventId ? 'Recurring' : null,
      LastModified: updatedDate && !Number.isNaN(updatedDate.getTime()) ? updatedDate : null,
    };
  }

  private mapGoogleAttendeeResponse(status: string | null | undefined): CalendarAttendeeResponse {
    switch (status) {
      case 'accepted': return 'Accepted';
      case 'tentative': return 'Tentative';
      case 'declined': return 'Declined';
      default: return 'None';
    }
  }

  private detectGoogleMeetingProvider(joinUrl: string | null): CalendarOnlineMeetingProvider | null {
    if (!joinUrl) return null;
    let host = '';
    try {
      const parsed = new URL(joinUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return 'other';
      host = parsed.hostname.toLowerCase();
    } catch {
      return 'other';
    }
    if (host === 'meet.google.com') return 'google_meet';
    if (
      host === 'teams.microsoft.com' ||
      host.endsWith('.teams.microsoft.com') ||
      host === 'teams.live.com' ||
      host.endsWith('.teams.live.com')
    ) {
      return 'teams';
    }
    if (host === 'zoom.us' || host.endsWith('.zoom.us')) return 'zoom';
    return 'other';
  }

  /**
   * Lists calendar events from Google Calendar v3 (`calendar.events.list`).
   */
  public override async GetEvents(
    params: GetEventsParams,
    credentials?: GmailCredentials
  ): Promise<GetEventsResult> {
    try {
      const creds = this.resolveCredentials(credentials);
      const calendar = this.createCalendarClient(creds);
      const calendarId = this.resolveCalendarId(
        creds,
        params.CalendarID,
        params.Identifier || (params.ContextData?.Email as string | undefined),
      );
      const expand = Boolean(params.StartDateTime && params.EndDateTime);

      const maxEventPages = 5; // bounded pagination ceiling to cover busy windows predictably
      const items: googleApis.calendar_v3.Schema$Event[] = [];
      let pageToken: string | undefined;
      let pageCount = 0;
      const limit = params.NumEvents && params.NumEvents > 0 ? params.NumEvents : 0;
      let truncated = false;
      do {
        const remaining = limit > 0 ? Math.max(1, limit - items.length) : undefined;
        const response = await calendar.events.list({
          calendarId,
          timeMin: params.StartDateTime?.toISOString(),
          timeMax: params.EndDateTime?.toISOString(),
          singleEvents: expand,
          orderBy: expand ? 'startTime' : 'updated',
          showDeleted: Boolean(params.IncludeCancelled),
          maxResults: remaining,
          pageToken,
        });
        const pageItems = response?.data?.items ?? [];
        items.push(...pageItems);
        pageToken = response?.data?.nextPageToken || undefined;
        pageCount++;
        if (limit > 0 && items.length >= limit) {
          if (items.length > limit || pageToken) truncated = true;
          items.length = limit;
          break;
        }
      } while (pageToken && pageCount < maxEventPages);
      if (pageToken) truncated = true;

      return {
        Success: true,
        Events: items.map((e) => this.toGetEventsEvent(e, calendarId)),
        RecurrenceExpanded: expand,
        HasMore: truncated,
        SourceData: items as Array<Record<string, unknown>>
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      LogError('Error getting calendar events via Google Calendar', undefined, error);
      return {
        Success: false,
        Events: [],
        ErrorMessage: `Google Calendar read failed: ${errorMessage}`
      };
    }
  }

  /**
   * Queries free/busy schedule intervals across one or more Google Calendars
   * via `calendar.freebusy.query`.
   */
  public override async GetFreeBusy(
    params: GetFreeBusyParams,
    credentials?: GmailCredentials
  ): Promise<GetFreeBusyResult> {
    if (!params.Schedules || params.Schedules.length === 0) {
      return {
        Success: false,
        Schedules: [],
        ErrorMessage: 'GetFreeBusy requires at least one email address in Schedules.'
      };
    }

    try {
      const creds = this.resolveCredentials(credentials);
      const calendar = this.createCalendarClient(creds);
      const response = await calendar.freebusy.query({
        requestBody: {
          timeMin: params.StartDateTime.toISOString(),
          timeMax: params.EndDateTime.toISOString(),
          items: params.Schedules.map((id) => ({ id }))
        }
      });

      const calendarsMap = response?.data?.calendars ?? {};
      const schedules: GetFreeBusyResult['Schedules'] = params.Schedules.map((scheduleId) => {
        const calEntry = calendarsMap[scheduleId];
        if (!calEntry) {
          return {
            ScheduleID: scheduleId,
            Slots: [],
            Error: `Calendar '${scheduleId}' was omitted from Google free/busy response; availability is unchecked.`,
          };
        }
        const busyList = calEntry.busy ?? [];
        const errors = calEntry.errors ?? [];
        const slots: FreeBusyScheduleSlot[] = [];
        let unparseableCount = 0;

        for (const interval of busyList) {
          const start = interval.start ? new Date(interval.start) : null;
          const end = interval.end ? new Date(interval.end) : null;
          if (!start || !end || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
            unparseableCount++;
            continue;
          }
          slots.push({
            StartTime: start,
            EndTime: end,
            Status: 'Busy'
          });
        }

        const errorParts = errors.map((e) => e.reason ?? 'error');
        if (unparseableCount > 0) {
          errorParts.push(`${unparseableCount} unparseable free/busy interval(s)`);
        }

        return {
          ScheduleID: scheduleId,
          Slots: slots,
          Error: errorParts.length > 0 ? errorParts.join(', ') : undefined
        };
      });

      return {
        Success: true,
        Schedules: schedules,
        SourceData: [response?.data as Record<string, unknown>]
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      LogError('Error getting free/busy via Google Calendar', undefined, error);
      return {
        Success: false,
        Schedules: [],
        ErrorMessage: `Error getting free/busy schedule: ${errorMessage}`
      };
    }
  }

  /**
   * Creates a Google Calendar event via `calendar.events.insert`.
   */
  public override async CreateCalendarEvent(
    params: CreateCalendarEventParams,
    credentials?: GmailCredentials
  ): Promise<CreateCalendarEventResult> {
    try {
      const creds = this.resolveCredentials(credentials);
      const calendarId = creds.usePrimaryCalendar
        ? 'primary'
        : (params.Identifier || (params.ContextData?.Email as string | undefined) || 'primary');

      const requestBody: googleApis.calendar_v3.Schema$Event = {
        summary: params.Subject,
        description: params.Body,
        location: params.Location,
        start: {
          dateTime: params.StartTime.toISOString(),
          timeZone: params.TimeZone ?? 'UTC'
        },
        end: {
          dateTime: params.EndTime.toISOString(),
          timeZone: params.TimeZone ?? 'UTC'
        },
        attendees: params.Attendees?.map((a) => ({
          email: a.Email,
          displayName: a.Name,
          optional: a.Required === false
        }))
      };

      if (params.IsOnlineMeeting) {
        requestBody.conferenceData = {
          createRequest: {
            requestId: `mj-${Date.now()}`
          }
        };
      }

      if (params.DryRun) {
        LogStatus(`[DryRun] Google Calendar: CreateCalendarEvent '${params.Subject}' for ${calendarId} — external call skipped`);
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
            Organizer: calendarId.toLowerCase(),
            Attendees: (params.Attendees ?? []).map((a) => a.Email.toLowerCase()),
            IsCancelled: false
          },
          SourceData: requestBody as Record<string, unknown>
        };
      }

      const calendar = this.createCalendarClient(creds);
      const response = await calendar.events.insert({
        calendarId,
        conferenceDataVersion: params.IsOnlineMeeting ? 1 : 0,
        requestBody
      });

      const created = response?.data;
      return {
        Success: true,
        Event: created ? this.toGetEventsEvent(created) : undefined,
        OnlineMeetingUrl: created?.hangoutLink ?? created?.conferenceData?.entryPoints?.[0]?.uri ?? null,
        SourceData: created as Record<string, unknown>
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      LogError('Error creating calendar event via Google Calendar', undefined, error);
      const structured = NormalizeProviderError({
        ProviderSlug: 'google',
        Operation: 'CreateCalendarEvent',
        Channel: 'Calendar',
        Error: error,
        RequiredScopes: ['https://www.googleapis.com/auth/calendar.events']
      });
      return {
        Success: false,
        ErrorMessage: `Error creating calendar event: ${errorMessage}`,
        StructuredError: structured
      };
    }
  }

  /**
   * Updates an existing Google Calendar event via `calendar.events.patch`.
   */
  public override async UpdateCalendarEvent(
    params: UpdateCalendarEventParams,
    credentials?: GmailCredentials
  ): Promise<UpdateCalendarEventResult> {
    try {
      const creds = this.resolveCredentials(credentials);
      const calendarId = creds.usePrimaryCalendar
        ? 'primary'
        : (params.Identifier || (params.ContextData?.Email as string | undefined) || 'primary');

      const requestBody: googleApis.calendar_v3.Schema$Event = {};
      if (params.Subject !== undefined) requestBody.summary = params.Subject;
      if (params.Body !== undefined) requestBody.description = params.Body;
      if (params.Location !== undefined) requestBody.location = params.Location;
      if (params.StartTime) {
        requestBody.start = {
          dateTime: params.StartTime.toISOString(),
          timeZone: params.TimeZone ?? 'UTC'
        };
      }
      if (params.EndTime) {
        requestBody.end = {
          dateTime: params.EndTime.toISOString(),
          timeZone: params.TimeZone ?? 'UTC'
        };
      }
      if (params.Attendees) {
        requestBody.attendees = params.Attendees.map((a) => ({
          email: a.Email,
          displayName: a.Name,
          optional: a.Required === false
        }));
      }

      if (params.DryRun) {
        LogStatus(`[DryRun] Google Calendar: UpdateCalendarEvent '${params.EventID}' for ${calendarId} — external call skipped`);
        return {
          Success: true,
          DryRun: true,
          SourceData: requestBody as Record<string, unknown>
        };
      }

      const calendar = this.createCalendarClient(creds);
      const response = await calendar.events.patch({
        calendarId,
        eventId: params.EventID,
        requestBody
      });

      return {
        Success: true,
        Event: response?.data ? this.toGetEventsEvent(response.data) : undefined,
        SourceData: response?.data as Record<string, unknown>
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      LogError('Error updating calendar event via Google Calendar', undefined, error);
      const structured = NormalizeProviderError({
        ProviderSlug: 'google',
        Operation: 'UpdateCalendarEvent',
        Channel: 'Calendar',
        Error: error,
        RequiredScopes: ['https://www.googleapis.com/auth/calendar.events']
      });
      return {
        Success: false,
        ErrorMessage: `Error updating calendar event: ${errorMessage}`,
        StructuredError: structured
      };
    }
  }

  /**
   * Responds to a Google Calendar event invitation by updating the attendee's responseStatus.
   */
  public override async RespondToCalendarEvent(
    params: RespondToCalendarEventParams,
    credentials?: GmailCredentials
  ): Promise<RespondToCalendarEventResult> {
    try {
      const creds = this.resolveCredentials(credentials);
      const calendarId = this.resolveCalendarId(
        creds,
        params.CalendarID,
        params.Identifier || (params.ContextData?.Email as string | undefined),
      );

      if (params.DryRun) {
        LogStatus(`[DryRun] Google Calendar: RespondToCalendarEvent (${params.Response}) '${params.EventID}' for ${calendarId} — external call skipped`);
        return { Success: true, DryRun: true };
      }

      const responseStatus =
        params.Response === 'Accept'
          ? 'accepted'
          : params.Response === 'TentativelyAccept'
          ? 'tentative'
          : 'declined';

      const calendar = this.createCalendarClient(creds);
      const existing = await calendar.events.get({
        calendarId,
        eventId: params.EventID
      });

      const attendees = [...(existing?.data?.attendees ?? [])];
      const targetEmail = calendarId.toLowerCase();
      let matched = false;
      for (const att of attendees) {
        if (att.self || (att.email && att.email.toLowerCase() === targetEmail)) {
          att.responseStatus = responseStatus;
          if (params.Comment) {
            att.comment = params.Comment;
          }
          matched = true;
        }
      }
      if (!matched && targetEmail.includes('@')) {
        attendees.push({
          email: calendarId,
          responseStatus,
          comment: params.Comment
        });
      }

      await calendar.events.patch({
        calendarId,
        eventId: params.EventID,
        sendUpdates: params.SendResponse === false ? 'none' : 'all',
        requestBody: { attendees }
      });

      return { Success: true };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      LogError('Error responding to calendar event via Google Calendar', undefined, error);
      const structured = NormalizeProviderError({
        ProviderSlug: 'google',
        Operation: 'RespondToCalendarEvent',
        Channel: 'Calendar',
        Error: error,
        RequiredScopes: ['https://www.googleapis.com/auth/calendar.events']
      });
      return {
        Success: false,
        ErrorMessage: `Error responding to calendar event: ${errorMessage}`,
        StructuredError: structured
      };
    }
  }

  /**
   * Cancels (deletes) a Google Calendar event via `calendar.events.delete`.
   */
  public override async CancelCalendarEvent(
    params: CancelCalendarEventParams,
    credentials?: GmailCredentials
  ): Promise<CancelCalendarEventResult> {
    try {
      const creds = this.resolveCredentials(credentials);
      const calendarId = creds.usePrimaryCalendar
        ? 'primary'
        : (params.Identifier || (params.ContextData?.Email as string | undefined) || 'primary');

      if (params.DryRun) {
        LogStatus(`[DryRun] Google Calendar: CancelCalendarEvent '${params.EventID}' for ${calendarId} — external call skipped`);
        return { Success: true, DryRun: true };
      }

      const calendar = this.createCalendarClient(creds);
      await calendar.events.delete({
        calendarId,
        eventId: params.EventID,
        sendUpdates: 'all'
      });

      return { Success: true };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      LogError('Error cancelling calendar event via Google Calendar', undefined, error);
      const structured = NormalizeProviderError({
        ProviderSlug: 'google',
        Operation: 'CancelCalendarEvent',
        Channel: 'Calendar',
        Error: error,
        RequiredScopes: ['https://www.googleapis.com/auth/calendar.events']
      });
      return {
        Success: false,
        ErrorMessage: `Error cancelling calendar event: ${errorMessage}`,
        StructuredError: structured
      };
    }
  }

  /**
   * Verifies whether the active Gmail / Google Workspace credential has access to
   * the specified mailbox and/or calendar.
   */
  public override async VerifyMailboxAccess(
    params: VerifyMailboxAccessParams,
    credentials?: GmailCredentials
  ): Promise<VerifyMailboxAccessResult> {
    const identifier = params.Identifier?.trim();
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
      const creds = this.resolveCredentials(credentials);
      const cached = this.getGmailClient(creds);
      const checkMail = params.CheckMailRead ?? true;
      const checkCalendar = params.CheckCalendarRead ?? true;

      let canReadMail = false;
      let canReadCalendar = false;
      let mailErrorMessage: string | undefined;
      let calendarErrorMessage: string | undefined;

      if (checkMail) {
        try {
          const profile = await cached.client.users.getProfile({ userId: 'me' });
          const profileEmail = profile?.data?.emailAddress?.trim().toLowerCase();
          if (!creds.accessToken && profileEmail && profileEmail !== identifier.toLowerCase()) {
            canReadMail = false;
            mailErrorMessage = `Authenticated Gmail profile (${profileEmail}) does not match target mailbox (${identifier}).`;
          } else {
            canReadMail = true;
          }
        } catch (mailEx) {
          mailErrorMessage = mailEx instanceof Error ? mailEx.message : String(mailEx);
        }
      }

      if (checkCalendar) {
        try {
          const calendar = this.createCalendarClient(creds);
          await calendar.calendars.get({ calendarId: creds.usePrimaryCalendar ? 'primary' : identifier });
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
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return {
        Success: false,
        Identifier: identifier,
        CanReadMail: false,
        CanReadCalendar: false,
        ErrorMessage: `Error verifying mailbox access for ${identifier}: ${errorMessage}`
      };
    }
  }

  // ========================================================================
  // GOOGLE CALENDAR
  // On this provider rather than a separate one because it is the same Google account and the same
  // OAuth2 client: the `MJ: Communication Providers` row named 'Gmail' already stands for the
  // account, and a calendar link points at that row. The calendar client is built from the same
  // OAuth2 client on first use.
  //
  // SCOPES: the refresh token must carry https://www.googleapis.com/auth/calendar.events (or the
  // broader .../auth/calendar). A token consented for Gmail scopes only gets 403 here, and the account
  // has to consent again with the calendar scope added.
  //
  // WHOSE CALENDAR: the refresh token decides the account, and Target.Identifier names the calendar.
  // Target.CalendarID defaults to Target.Identifier, not 'primary': a Google account's primary
  // calendar ID is its address, so for the token's own account the two are the same calendar, and for
  // anyone else Google answers 404 instead of writing into the token owner's calendar (the deployment
  // default these operations must never fall back to).
  // ========================================================================

  /** Inserts an event and sends invitations to its attendees (`sendUpdates: 'all'`). */
  public override async CreateEvent(params: CreateEventParams, credentials?: GmailCredentials): Promise<CalendarEventResult> {
    return this.calendarCall<CalendarEventResult>('CreateEvent', params.Target, credentials, (message) => ({ Success: false, ErrorMessage: message }), async (calendar, calendarId) => {
      const response = await calendar.events.insert({
        calendarId,
        sendUpdates: 'all',
        ...(params.Event.IsOnlineMeeting ? { conferenceDataVersion: 1 } : {}),
        requestBody: BuildGoogleEventBody(params.Event)
      });
      return { Success: true, Event: ToCalendarEvent(response.data) };
    });
  }

  /** Patches the given fields and sends the update to attendees. */
  public override async UpdateEvent(params: UpdateEventParams, credentials?: GmailCredentials): Promise<CalendarEventResult> {
    const changeError = CalendarUpdateError(params.Changes);
    if (changeError) return { Success: false, ErrorMessage: changeError };
    return this.calendarCall<CalendarEventResult>('UpdateEvent', params.Target, credentials, (message) => ({ Success: false, ErrorMessage: message }), async (calendar, calendarId) => {
      const response = await calendar.events.patch({
        calendarId,
        eventId: params.ExternalEventID,
        sendUpdates: 'all',
        ...(params.Changes.IsOnlineMeeting ? { conferenceDataVersion: 1 } : {}),
        requestBody: BuildGoogleEventBody(params.Changes, true)
      });
      return { Success: true, Event: ToCalendarEvent(response.data) };
    });
  }

  /**
   * Deletes the event with `sendUpdates: 'all'`: from the organizer's calendar that cancels it for
   * everyone; from an attendee's it removes that copy only. Google has no cancellation comment, so
   * `Comment` is not sent. An event already gone (404 or 410) counts as cancelled.
   */
  public override async CancelEvent(params: CancelEventParams, credentials?: GmailCredentials): Promise<BaseMessageResult> {
    const failure = (message: string, err?: unknown): BaseMessageResult => {
      const status = this.httpStatus(err);
      return status === 404 || status === 410 ? { Success: true } : { Success: false, ErrorMessage: message };
    };
    return this.calendarCall('CancelEvent', params.Target, credentials, failure, async (calendar, calendarId) => {
      await calendar.events.delete({ calendarId, eventId: params.ExternalEventID, sendUpdates: 'all' });
      return { Success: true };
    });
  }

  /** Reads one event with each attendee's response. */
  public override async GetEvent(params: GetEventParams, credentials?: GmailCredentials): Promise<CalendarEventResult> {
    return this.calendarCall<CalendarEventResult>('GetEvent', params.Target, credentials, (message) => ({ Success: false, ErrorMessage: message }), async (calendar, calendarId) => {
      const response = await calendar.events.get({ calendarId, eventId: params.ExternalEventID });
      return { Success: true, Event: ToCalendarEvent(response.data) };
    });
  }

  /**
   * Incremental sync through `events.list`. With no token, a full read of the window (open-ended when
   * the window is not given); with one, only what changed. Recurring events are expanded
   * (`singleEvents`), on every request, since Google wants the same parameters on the incremental
   * reads as on the full one. Pages are followed until the `nextSyncToken`. An expired token is a
   * 410 Gone: that comes back as `ResyncRequired`.
   */
  public override async SyncEvents(params: SyncEventsParams, credentials?: GmailCredentials): Promise<SyncEventsResult> {
    const failure = (message: string, err?: unknown): SyncEventsResult => ({
      Success: false,
      Changes: [],
      ErrorMessage: message,
      ResyncRequired: !!params.SyncToken && this.httpStatus(err) === 410
    });
    return this.calendarCall('SyncEvents', params.Target, credentials, failure, async (calendar, calendarId) => {
      const result: SyncEventsResult = { Success: true, Changes: [] };
      let pageToken: string | undefined;
      for (let page = 0; page < GOOGLE_MAX_SYNC_PAGES; page++) {
        const response = await calendar.events.list(this.syncListParams(calendarId, params, pageToken));
        result.Changes.push(...(response.data.items ?? []).map(ToCalendarChange));
        pageToken = response.data.nextPageToken ?? undefined;
        if (!pageToken) {
          result.NextSyncToken = response.data.nextSyncToken ?? undefined;
          break;
        }
      }
      return result.NextSyncToken ? result : failure('Google Calendar sync ended without a nextSyncToken; nothing was applied.');
    });
  }

  /** The `events.list` parameters for one page. A sync token excludes the window, as Google requires. */
  private syncListParams(calendarId: string, params: SyncEventsParams, pageToken: string | undefined): googleApis.calendar_v3.Params$Resource$Events$List {
    return {
      calendarId,
      singleEvents: true,
      ...(params.SyncToken
        ? { syncToken: params.SyncToken }
        : {
            ...(params.WindowStart ? { timeMin: params.WindowStart.toISOString() } : {}),
            ...(params.WindowEnd ? { timeMax: params.WindowEnd.toISOString() } : {})
          }),
      ...(pageToken ? { pageToken } : {})
    };
  }

  /**
   * The shared shape of every calendar call: refuse a missing target before any I/O, build the
   * calendar client from the account's OAuth2 client, and turn a thrown error into a result.
   */
  private async calendarCall<T extends BaseMessageResult>(
    operation: string,
    target: CalendarTarget | undefined,
    credentials: GmailCredentials | undefined,
    failure: (message: string, err?: unknown) => T,
    work: (calendar: googleApis.calendar_v3.Calendar, calendarId: string) => Promise<T>
  ): Promise<T> {
    const refusal = CalendarTargetError(operation, target);
    if (refusal || !target) return failure(refusal ?? `${operation} needs a Target.`);
    try {
      const creds = this.resolveCredentials(credentials);
      const cached = this.getGmailClient(creds);
      cached.calendar ??= googleApis.google.calendar({ version: 'v3', auth: cached.auth });
      const calendarId = this.resolveCalendarId(creds, target.CalendarID, target.Identifier);
      return await work(cached.calendar, calendarId);
    } catch (err) {
      return failure(`Google Calendar ${operation} failed for ${target.Identifier}: ${err instanceof Error ? err.message : String(err)}`, err);
    }
  }

  /**
   * Resolves the Google Calendar ID while preserving delegated `'primary'` isolation by default.
   * Secondary `CalendarID` targeting under delegated tokens requires explicit `allowDelegatedSecondaryCalendar: true`.
   */
  private resolveCalendarId(
    creds: ResolvedGmailCredentials,
    explicitCalendarId?: string,
    fallbackIdentifier?: string,
  ): string {
    const cleanExplicit = explicitCalendarId?.trim();
    if (creds.usePrimaryCalendar) {
      return creds.allowDelegatedSecondaryCalendar && cleanExplicit ? cleanExplicit : 'primary';
    }
    return cleanExplicit || fallbackIdentifier?.trim() || 'primary';
  }

  /** The HTTP status on a googleapis (Gaxios) error: `.code`, `.status` or `.response.status`. */
  private httpStatus(error: unknown): number | undefined {
    if (typeof error !== 'object' || error === null) return undefined;
    const err = error as { code?: unknown; status?: unknown; response?: { status?: unknown } };
    const status = Number(err.response?.status ?? err.status ?? err.code);
    return Number.isFinite(status) ? status : undefined;
  }

  // ========================================================================
  // PUSH-NOTIFICATION SUBSCRIPTIONS
  // Gmail is SUBSCRIPTION-MANAGED and HINT-mode. A mailbox `users.watch` registration
  // tells Gmail to publish change notifications to a Google Cloud Pub/Sub topic; the
  // push body carries only a historyId, so the consumer re-fetches changed messages via
  // GetMessages/the Gmail history API — the content is NEVER delivered inline. The
  // provider stays stateless: the consumer persists the mailbox userId + expiration.
  //
  // Pub/Sub prerequisite (document, not implemented): the target topic MUST grant the
  // `pubsub.publisher` role to `gmail-api-push@system.gserviceaccount.com`, or `users.watch`
  // fails. See https://developers.google.com/gmail/api/guides/push.
  // ========================================================================

  /**
   * Creates a Gmail mailbox watch so change notifications are published to a Google Cloud
   * Pub/Sub topic. Gmail delivers via Pub/Sub (not an HTTP endpoint), so
   * {@link CreateSubscriptionParams.NotificationUrl} is NOT required here.
   *
   * @requires Gmail API scope: https://www.googleapis.com/auth/gmail.readonly (or broader,
   *           e.g. gmail.modify).
   * @requires The Pub/Sub topic named in `ContextData.topicName` must grant publish rights
   *           to `gmail-api-push@system.gserviceaccount.com`.
   * @param params - What to watch; `ContextData.topicName` (Pub/Sub topic) is REQUIRED
   * @param credentials - Optional credentials override for this request
   * @returns Promise<SubscriptionResult> - The mailbox userId (as SubscriptionID) and expiration
   */
  public override async CreateSubscription(
    params: CreateSubscriptionParams,
    credentials?: GmailCredentials
  ): Promise<SubscriptionResult> {
    const context = params.ContextData as GmailSubscriptionContext | undefined;

    // Fail-fast input validation (before any Gmail call). Gmail push requires a Pub/Sub
    // topic; there is no HTTP endpoint, so NotificationUrl is intentionally NOT required.
    if (!context?.topicName) {
      return { Success: false, ErrorMessage: 'CreateSubscription requires a Pub/Sub topic in ContextData.topicName (e.g. projects/{project}/topics/{topic})' };
    }

    try {
      const creds = this.resolveCredentials(credentials);
      const cached = this.getGmailClient(creds);
      const userId = creds.accessToken ? 'me' : (params.Identifier || 'me');

      return await this.issueWatch(cached.client, userId, context);
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Error creating subscription';
      LogError('Error creating subscription via Gmail', undefined, error);
      return {
        Success: false,
        ErrorMessage: `Error creating subscription: ${errorMessage}`
      };
    }
  }

  /**
   * Renews a Gmail mailbox watch by re-issuing `users.watch` for the same mailbox. Gmail
   * has no distinct renewal call — re-watching before the ~7-day expiry is the renewal.
   *
   * @requires Gmail API scope: https://www.googleapis.com/auth/gmail.readonly (or broader).
   * @param params - `SubscriptionID` is the mailbox userId; `ContextData.topicName` is REQUIRED
   * @param credentials - Optional credentials override for this request
   * @returns Promise<SubscriptionResult> - The mailbox userId (as SubscriptionID) and new expiration
   */
  public override async RenewSubscription(
    params: RenewSubscriptionParams,
    credentials?: GmailCredentials
  ): Promise<SubscriptionResult> {
    const context = params.ContextData as GmailSubscriptionContext | undefined;

    if (!context?.topicName) {
      return { Success: false, ErrorMessage: 'RenewSubscription requires a Pub/Sub topic in ContextData.topicName (e.g. projects/{project}/topics/{topic})' };
    }

    try {
      const creds = this.resolveCredentials(credentials);
      const cached = this.getGmailClient(creds);
      const userId = creds.accessToken ? 'me' : params.SubscriptionID;
      return await this.issueWatch(cached.client, userId, context);
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Error renewing subscription';
      LogError('Error renewing subscription via Gmail', undefined, error);
      return {
        Success: false,
        ErrorMessage: `Error renewing subscription: ${errorMessage}`
      };
    }
  }

  /**
   * Stops the Gmail mailbox watch (`users.stop`). Idempotent from the consumer's
   * perspective: a 404 / not-found is treated as success.
   *
   * @requires Gmail API scope: https://www.googleapis.com/auth/gmail.readonly (or broader).
   * @param params - `SubscriptionID` is the mailbox userId whose watch to stop
   * @param credentials - Optional credentials override for this request
   * @returns Promise<BaseMessageResult> - Result of the stop operation
   */
  public override async DeleteSubscription(
    params: DeleteSubscriptionParams,
    credentials?: GmailCredentials
  ): Promise<BaseMessageResult> {
    try {
      const creds = this.resolveCredentials(credentials);
      const cached = this.getGmailClient(creds);
      const userId = creds.accessToken ? 'me' : params.SubscriptionID;
      await cached.client.users.stop({ userId });
      LogStatus(`Gmail mailbox watch stopped for '${userId}'`);
      return { Success: true };
    } catch (error: unknown) {
      if (this.isNotFoundError(error)) {
        // Already gone - stopping a non-existent watch is idempotent success.
        return { Success: true };
      }
      const errorMessage = error instanceof Error ? error.message : 'Error stopping subscription';
      LogError('Error stopping subscription via Gmail', undefined, error);
      return {
        Success: false,
        ErrorMessage: `Error deleting subscription: ${errorMessage}`
      };
    }
  }

  /**
   * Parses an inbound Gmail Pub/Sub push notification. Pure: no network, never throws on
   * hostile/garbage input (returns `Success: false` + a 400 suggested status instead).
   *
   * The Pub/Sub push body is JSON of the shape
   * `{ message: { data: <base64 of JSON {emailAddress, historyId}>, messageId, publishTime }, subscription }`.
   * This is HINT-mode: the decoded payload only carries a `historyId`, so
   * {@link NormalizedNotification.MessageIDs} is empty and the consumer must re-fetch the
   * changed messages via the Gmail history API / GetMessages.
   *
   * NOTE: no cryptographic signature scheme is applied here, so
   * {@link ParseNotificationResult.SignatureValid} is left undefined. Pub/Sub push
   * authenticity is normally established via OIDC token verification on the push endpoint,
   * which is out of scope for this pure parser (the consumer's HTTP layer owns it).
   *
   * @param input - Transport-neutral capture of the inbound webhook request
   * @returns Promise<ParseNotificationResult> - One normalized notification, or a 400 failure
   */
  public override async ParseNotification(
    input: WebhookNotificationInput,
    _credentials?: GmailCredentials
  ): Promise<ParseNotificationResult> {
    const malformed = (reason: string): ParseNotificationResult => ({
      Success: false,
      ErrorMessage: reason,
      Notifications: [],
      SuggestedResponseStatus: 400
    });

    try {
      // 1. Parse the outer Pub/Sub envelope.
      let envelope: unknown;
      try {
        envelope = JSON.parse(input?.RawBody ?? '');
      } catch {
        return malformed('Malformed notification body (invalid JSON)');
      }

      // 2. Pull the base64-encoded message.data field.
      const message = (envelope as { message?: { data?: unknown } } | null)?.message;
      const data = message?.data;
      if (typeof data !== 'string' || data.length === 0) {
        return malformed('Notification body missing message.data');
      }

      // 3. base64-decode and JSON.parse the inner payload. Buffer.from is lenient on bad
      //    base64 (it won't throw), so the JSON.parse below is what catches garbage input.
      let payload: GmailPushData;
      try {
        const decoded = Buffer.from(data, 'base64').toString('utf-8');
        payload = JSON.parse(decoded) as GmailPushData;
      } catch {
        return malformed('Malformed message.data (invalid base64 or JSON)');
      }

      // 4. Require the fields Gmail always sends.
      if (typeof payload?.emailAddress !== 'string' || payload.emailAddress.length === 0) {
        return malformed('Decoded payload missing emailAddress');
      }
      if (payload.historyId == null) {
        return malformed('Decoded payload missing historyId');
      }

      const notification: NormalizedNotification = {
        Kind: 'message',
        Identifier: payload.emailAddress,
        ChangeType: 'created',
        // HINT-mode: empty — the consumer re-fetches changed messages via the history API.
        MessageIDs: [],
        RawData: payload
      };

      return {
        Success: true,
        // Pub/Sub acks the message on any 2xx; 204 is the conventional ack response.
        SuggestedResponseStatus: 204,
        Notifications: [notification]
      };
    } catch (error: unknown) {
      // Final safety net — this method must never throw on hostile input.
      const errorMessage = error instanceof Error ? error.message : 'Error parsing notification';
      return malformed(errorMessage);
    }
  }

  /**
   * Returns Gmail's subscription capabilities. Gmail mailbox watches expire after ~7 days
   * (so they must be re-watched), notify only on new/changed mail, deliver via Pub/Sub
   * (no endpoint validation handshake), are programmatically managed, and are HINT-mode
   * (the payload carries only a historyId, never the message inline).
   */
  public override GetSubscriptionCapabilities(): SubscriptionCapabilities {
    return {
      MaxLifetimeMinutes: GMAIL_MAX_SUBSCRIPTION_MINUTES, // Gmail watch expires ~7 days; must re-watch
      SupportedChangeTypes: ['created'],
      RequiresEndpointValidation: false,
      SupportsSubscriptionManagement: true,
      DeliversPayloadInline: false
    };
  }

  /**
   * Gets a single message by ID
   * @param params - Parameters for retrieving the message
   * @param credentials - Optional credentials override for this request
   */
  public override async GetSingleMessage(
    params: GetSingleMessageParams,
    credentials?: GmailCredentials
  ): Promise<GetSingleMessageResult> {
    try {
      const creds = this.resolveCredentials(credentials);
      const cached = this.getGmailClient(creds);

      const response = await cached.client.users.messages.get({
        userId: 'me',
        id: params.MessageID,
        format: 'full'
      });

      if (!response.data) {
        return {
          Success: false,
          ErrorMessage: 'Message not found'
        };
      }

      const message = this.parseGmailMessage(response.data);
      if (params.IncludeHeaders) message.Headers = CollectInboundHeaders(response.data.payload?.headers ?? []);

      return {
        Success: true,
        Message: message,
        SourceData: response.data
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Error getting message';
      LogError(`Error getting message ${params.MessageID} from Gmail`, undefined, error);
      return {
        Success: false,
        ErrorMessage: errorMessage
      };
    }
  }

  /** Gmail API v1 `users.messages.batchModify` and `batchDelete` accept at most 1,000 IDs per request. */
  private static readonly GMAIL_BATCH_API_MAX_IDS = 1000;

  /** Exact string equality check for Gmail label IDs (e.g. `'Label_1'`, `'INBOX'`), which are not UUIDs. */
  private static matchesGmailLabelId(folderLabelId: string | undefined, targetLabelId: string | undefined): boolean {
    const left = (folderLabelId ?? '').trim();
    const right = (targetLabelId ?? '').trim();
    return left.length > 0 && left === right;
  }

  /** Inbox and category labels removed when moving messages into a destination label in Gmail. */
  private static readonly GMAIL_MOVE_REMOVE_LABELS: readonly string[] = [
    'INBOX',
    'CATEGORY_PERSONAL',
    'CATEGORY_SOCIAL',
    'CATEGORY_PROMOTIONS',
    'CATEGORY_UPDATES',
    'CATEGORY_FORUMS'
  ];

  /**
   * Deletes one or more messages from Gmail (trash by default, or permanent delete when `PermanentDelete: true`).
   * @param params - Parameters for deleting the message(s)
   * @param credentials - Optional credentials override for this request
   */
  public override async DeleteMessage(
    params: DeleteMessageParams,
    credentials?: GmailCredentials
  ): Promise<DeleteMessageResult> {
    try {
      const messageIds = ResolveBatchMessageIDs(params.MessageID, params.MessageIDs);
      if (messageIds.length === 0) {
        return { Success: false, ErrorMessage: 'DeleteMessage requires MessageID or MessageIDs.' };
      }
      const creds = this.resolveCredentials(credentials);
      const cached = this.getGmailClient(creds);

      if (messageIds.length === 1) {
        if (params.PermanentDelete) {
          await cached.client.users.messages.delete({
            userId: 'me',
            id: messageIds[0]
          });
        } else {
          await cached.client.users.messages.trash({
            userId: 'me',
            id: messageIds[0]
          });
        }
        LogStatus(`Message ${messageIds[0]} deleted from Gmail (permanent: ${params.PermanentDelete})`);
        return { Success: true, DeletedCount: 1 };
      }

      if (params.PermanentDelete && typeof cached.client.users.messages.batchDelete === 'function') {
        for (let i = 0; i < messageIds.length; i += GmailProvider.GMAIL_BATCH_API_MAX_IDS) {
          const chunk = messageIds.slice(i, i + GmailProvider.GMAIL_BATCH_API_MAX_IDS);
          await cached.client.users.messages.batchDelete({
            userId: 'me',
            requestBody: { ids: chunk }
          });
        }
        LogStatus(`Permanently deleted ${messageIds.length} message(s) from Gmail`);
        return { Success: true, DeletedCount: messageIds.length };
      }

      const failures: BatchMessageOperationFailure[] = [];
      let firstStructured: CommunicationStructuredError | undefined;
      let deletedCount = 0;

      await RunBoundedConcurrency(messageIds, DEFAULT_MAILBOX_BATCH_CONCURRENCY, async (id) => {
        try {
          if (params.PermanentDelete) {
            await cached.client.users.messages.delete({ userId: 'me', id });
          } else {
            await cached.client.users.messages.trash({ userId: 'me', id });
          }
          deletedCount++;
        } catch (itemErr: unknown) {
          const structured = NormalizeProviderError({
            ProviderSlug: 'google',
            Operation: 'DeleteMessage',
            Channel: 'Mail',
            Error: itemErr,
            RequiredScopes: ['https://www.googleapis.com/auth/gmail.modify']
          });
          if (!firstStructured || (firstStructured.Code === 'PROVIDER_ERROR' && structured.Code !== 'PROVIDER_ERROR')) {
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
          ErrorMessage: failures[0].ErrorMessage,
          StructuredError: firstStructured
        };
      }

      LogStatus(`Deleted ${deletedCount}/${messageIds.length} message(s) from Gmail (permanent: ${params.PermanentDelete})`);
      return {
        Success: failures.length === 0,
        DeletedCount: deletedCount,
        ...(failures.length > 0 ? { FailedMessageIDs: failures, ErrorMessage: `Failed to delete ${failures.length} of ${messageIds.length} message(s).` } : {}),
        ...(firstStructured ? { StructuredError: firstStructured } : {})
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Error deleting message';
      LogError(`Error deleting message ${params.MessageID ?? ''} from Gmail`, undefined, error);
      const structured = NormalizeProviderError({
        ProviderSlug: 'google',
        Operation: 'DeleteMessage',
        Channel: 'Mail',
        Error: error,
        RequiredScopes: ['https://www.googleapis.com/auth/gmail.modify']
      });
      return {
        Success: false,
        ErrorMessage: errorMessage,
        StructuredError: structured
      };
    }
  }

  /**
   * Resolves a Gmail destination label by ID or name (optionally creating it when `CreateFolderIfMissing: true`).
   */
  private async resolveDestinationLabel(
    params: MoveMessageParams,
    credentials?: GmailCredentials
  ): Promise<{ Folder?: MessageFolder; LabelID?: string; ErrorResult?: MoveMessageResult }> {
    if (params.DestinationFolderID?.trim()) {
      return { LabelID: params.DestinationFolderID.trim() };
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

    const listRes = await this.ListFolders({ ContextData: params.ContextData }, credentials);
    if (!listRes.Success) {
      return {
        ErrorResult: {
          Success: false,
          ErrorMessage: listRes.ErrorMessage ?? `Failed to list Gmail labels while resolving '${rawName}'.`,
          StructuredError: listRes.StructuredError
        }
      };
    }
    const match = (listRes.Folders ?? []).find(
      (f) => f.Name.trim().toLowerCase() === rawName.toLowerCase() || f.ID.trim().toLowerCase() === rawName.toLowerCase()
    );
    if (match) {
      return { Folder: match, LabelID: match.ID };
    }
    if (params.CreateFolderIfMissing) {
      const created = await this.CreateFolder(
        { FolderName: rawName, IfNotExists: true, ContextData: params.ContextData as Record<string, unknown> | undefined },
        credentials
      );
      if (!created.Success || !created.Folder) {
        return {
          ErrorResult: {
            Success: false,
            ErrorMessage: created.ErrorMessage ?? `Failed to create Gmail label '${rawName}'.`,
            StructuredError: created.StructuredError ?? created.ErrorInfo
          }
        };
      }
      return { Folder: created.Folder, LabelID: created.Folder.ID };
    }

    const notFound: CommunicationStructuredError = {
      Code: 'FOLDER_NOT_FOUND',
      Message: `Gmail label '${rawName}' was not found.`,
      UserActionMessage: `Label '${rawName}' does not exist in Gmail. Create it first or pass CreateFolderIfMissing=true.`,
      ProviderSlug: 'google',
      AccountTypeCode: 'google',
      HttpStatus: 404
    };
    return {
      ErrorResult: {
        Success: false,
        ErrorMessage: notFound.Message,
        StructuredError: notFound
      }
    };
  }

  /**
   * Moves one or more messages to a different label (Gmail's equivalent of folders).
   * Supports single `MessageID` or batch `MessageIDs[]` (using `users.messages.batchModify` when
   * multiple IDs are supplied) and `DestinationFolderName` auto-resolution.
   * @param params - Parameters for moving the message(s)
   * @param credentials - Optional credentials override for this request
   */
  public override async MoveMessage(
    params: MoveMessageParams,
    credentials?: GmailCredentials
  ): Promise<MoveMessageResult> {
    try {
      const messageIds = ResolveBatchMessageIDs(params.MessageID, params.MessageIDs);
      if (messageIds.length === 0) {
        return { Success: false, ErrorMessage: 'MoveMessage requires MessageID or MessageIDs.' };
      }
      const creds = this.resolveCredentials(credentials);
      const cached = this.getGmailClient(creds);

      const resolvedDest = await this.resolveDestinationLabel(params, credentials);
      if (resolvedDest.ErrorResult || !resolvedDest.LabelID) {
        return resolvedDest.ErrorResult ?? { Success: false, ErrorMessage: 'Could not resolve destination label.' };
      }
      const destinationLabelId = resolvedDest.LabelID;

      if (messageIds.length === 1) {
        const messageId = messageIds[0];
        const message = await cached.client.users.messages.get({
          userId: 'me',
          id: messageId,
          format: 'minimal'
        });

        const currentLabels = message.data.labelIds || [];
        const labelsToRemove = currentLabels.filter((label) =>
          GmailProvider.GMAIL_MOVE_REMOVE_LABELS.includes(label)
        );

        await cached.client.users.messages.modify({
          userId: 'me',
          id: messageId,
          requestBody: {
            addLabelIds: [destinationLabelId],
            removeLabelIds: labelsToRemove
          }
        });

        LogStatus(`Message ${messageId} moved to label ${destinationLabelId}`);
        return {
          Success: true,
          NewMessageID: messageId, // Gmail doesn't change message ID on move
          MovedCount: 1,
          DestinationFolder: resolvedDest.Folder
        };
      }

      if (typeof cached.client.users.messages.batchModify === 'function') {
        const removeLabels = GmailProvider.GMAIL_MOVE_REMOVE_LABELS.filter((l) => l !== destinationLabelId);
        let movedCount = 0;
        const failures: BatchMessageOperationFailure[] = [];
        let firstStructured: CommunicationStructuredError | undefined;
        for (let i = 0; i < messageIds.length; i += GmailProvider.GMAIL_BATCH_API_MAX_IDS) {
          const chunk = messageIds.slice(i, i + GmailProvider.GMAIL_BATCH_API_MAX_IDS);
          try {
            await cached.client.users.messages.batchModify({
              userId: 'me',
              requestBody: {
                ids: chunk,
                addLabelIds: [destinationLabelId],
                removeLabelIds: removeLabels
              }
            });
            movedCount += chunk.length;
          } catch (chunkErr: unknown) {
            const structured = NormalizeProviderError({
              ProviderSlug: 'google',
              Operation: 'MoveMessage',
              Channel: 'Mail',
              Error: chunkErr,
              RequiredScopes: ['https://www.googleapis.com/auth/gmail.modify']
            });
            if (!firstStructured || (firstStructured.Code === 'PROVIDER_ERROR' && structured.Code !== 'PROVIDER_ERROR')) {
              firstStructured = structured;
            }
            const chunkErrMsg = chunkErr instanceof Error ? chunkErr.message : String(chunkErr);
            for (const failedId of chunk) {
              failures.push({ MessageID: failedId, ErrorMessage: chunkErrMsg });
            }
            if (structured.Code === 'INSUFFICIENT_PROVIDER_SCOPES' || structured.Code === 'TOKEN_EXPIRED_REAUTH_REQUIRED') {
              for (const remainingId of messageIds.slice(i + chunk.length)) {
                failures.push({ MessageID: remainingId, ErrorMessage: chunkErrMsg });
              }
              break;
            }
          }
        }
        if (failures.length > 0) {
          return {
            Success: false,
            MovedCount: movedCount,
            DestinationFolder: resolvedDest.Folder,
            FailedMessageIDs: failures,
            ErrorMessage: `Failed to move ${failures.length} of ${messageIds.length} message(s): ${failures[0].ErrorMessage}`,
            StructuredError: firstStructured
          };
        }
        LogStatus(`Batch-moved ${movedCount} message(s) to Gmail label ${destinationLabelId}`);
        return {
          Success: true,
          MovedCount: movedCount,
          DestinationFolder: resolvedDest.Folder
        };
      }

      const failures: BatchMessageOperationFailure[] = [];
      let firstStructured: CommunicationStructuredError | undefined;
      let movedCount = 0;
      const removeLabels = GmailProvider.GMAIL_MOVE_REMOVE_LABELS.filter((l) => l !== destinationLabelId);
      await RunBoundedConcurrency(messageIds, DEFAULT_MAILBOX_BATCH_CONCURRENCY, async (id) => {
        try {
          await cached.client.users.messages.modify({
            userId: 'me',
            id,
            requestBody: {
              addLabelIds: [destinationLabelId],
              removeLabelIds: removeLabels
            }
          });
          movedCount++;
        } catch (itemErr: unknown) {
          const structured = NormalizeProviderError({
            ProviderSlug: 'google',
            Operation: 'MoveMessage',
            Channel: 'Mail',
            Error: itemErr,
            RequiredScopes: ['https://www.googleapis.com/auth/gmail.modify']
          });
          if (!firstStructured || (firstStructured.Code === 'PROVIDER_ERROR' && structured.Code !== 'PROVIDER_ERROR')) {
            firstStructured = structured;
          }
          failures.push({
            MessageID: id,
            ErrorMessage: itemErr instanceof Error ? itemErr.message : String(itemErr)
          });
        }
      });

      return {
        Success: failures.length === 0,
        MovedCount: movedCount,
        DestinationFolder: resolvedDest.Folder,
        ...(failures.length > 0 ? { FailedMessageIDs: failures, ErrorMessage: `Failed to move ${failures.length} of ${messageIds.length} message(s).` } : {}),
        ...(firstStructured ? { StructuredError: firstStructured } : {})
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Error moving message';
      LogError(`Error moving message ${params.MessageID ?? ''} in Gmail`, undefined, error);
      const structured = NormalizeProviderError({
        ProviderSlug: 'google',
        Operation: 'MoveMessage',
        Channel: 'Mail',
        Error: error,
        RequiredScopes: ['https://www.googleapis.com/auth/gmail.modify']
      });
      return {
        Success: false,
        ErrorMessage: errorMessage,
        StructuredError: structured
      };
    }
  }

  /**
   * Creates a Gmail user label (supporting nested `ParentFolderName/FolderName` hierarchy).
   * When `IfNotExists` is true (default), checks `ListFolders` first and returns the existing label.
   */
  public override async CreateFolder(
    params: CreateFolderParams,
    credentials?: GmailCredentials
  ): Promise<CreateFolderResult> {
    try {
      const folderName = (params.FolderName ?? '').trim();
      if (!folderName) {
        return { Success: false, ErrorMessage: 'CreateFolder requires a non-empty FolderName.' };
      }
      const creds = this.resolveCredentials(credentials);
      const cached = this.getGmailClient(creds);
      const ifNotExists = params.IfNotExists !== false;

      let existingFolders: MessageFolder[] | null = null;
      const loadExistingFolders = async (): Promise<ListFoldersResult> => {
        const res = await this.ListFolders({ ContextData: params.ContextData }, credentials);
        if (res.Success) {
          existingFolders = res.Folders ?? [];
        }
        return res;
      };

      let parentPrefix = '';
      if (params.ParentFolderID?.trim()) {
        const listRes = await loadExistingFolders();
        if (!listRes.Success) {
          return {
            Success: false,
            ErrorMessage: listRes.ErrorMessage ?? 'Failed to look up parent Gmail label.',
            StructuredError: listRes.StructuredError,
            ErrorInfo: listRes.StructuredError
          };
        }
        const parent = (existingFolders ?? []).find((f) => GmailProvider.matchesGmailLabelId(f.ID, params.ParentFolderID));
        if (!parent) {
          const notFound: CommunicationStructuredError = {
            Code: 'FOLDER_NOT_FOUND',
            Message: `Parent Gmail label '${params.ParentFolderID}' was not found.`,
            UserActionMessage: `Parent label '${params.ParentFolderID}' does not exist in Gmail.`,
            ProviderSlug: 'google',
            AccountTypeCode: 'google',
            HttpStatus: 404
          };
          return {
            Success: false,
            ErrorMessage: notFound.Message,
            StructuredError: notFound,
            ErrorInfo: notFound
          };
        }
        parentPrefix = parent.Name.trim();
      } else if (params.ParentFolderName?.trim()) {
        parentPrefix = params.ParentFolderName.split('/').map((s) => s.trim()).filter(Boolean).join('/');
      }

      const cleanLeafName = folderName.split('/').map((s) => s.trim()).filter(Boolean).join('/');
      const fullLabelName = parentPrefix ? `${parentPrefix}/${cleanLeafName}` : cleanLeafName;

      if (ifNotExists) {
        if (existingFolders === null) {
          const listRes = await loadExistingFolders();
          if (!listRes.Success) {
            return {
              Success: false,
              ErrorMessage: listRes.ErrorMessage ?? 'Failed to check existing Gmail labels.',
              StructuredError: listRes.StructuredError,
              ErrorInfo: listRes.StructuredError
            };
          }
        }
        const match = (existingFolders ?? []).find((f) => f.Name.trim().toLowerCase() === fullLabelName.toLowerCase());
        if (match) {
          return {
            Success: true,
            Folder: match,
            AlreadyExisted: true
          };
        }
      }

      const response = await cached.client.users.labels.create({
        userId: 'me',
        requestBody: {
          name: fullLabelName,
          labelListVisibility: 'labelShow',
          messageListVisibility: 'show'
        }
      });
      const label = response.data;
      const folder: MessageFolder = {
        ID: label.id || '',
        Name: label.name || fullLabelName,
        ParentFolderID: params.ParentFolderID,
        IsSystemFolder: label.type === 'system',
        SystemFolderType: this.mapGmailLabelToSystemFolder(label.id || '')
      };
      LogStatus(`Created Gmail label '${folder.Name}' (${folder.ID})`);
      return {
        Success: true,
        Folder: folder,
        AlreadyExisted: false,
        Result: label as Record<string, unknown>
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Error creating label';
      LogError(`Error creating Gmail label '${params.FolderName}'`, undefined, error);
      const structured = NormalizeProviderError({
        ProviderSlug: 'google',
        Operation: 'CreateFolder',
        Channel: 'Mail',
        Error: error,
        RequiredScopes: ['https://www.googleapis.com/auth/gmail.modify']
      });
      return {
        Success: false,
        ErrorMessage: errorMessage,
        StructuredError: structured,
        ErrorInfo: structured
      };
    }
  }

  /**
   * Lists Gmail labels (Gmail's equivalent of folders)
   * @param params - Parameters for listing labels
   * @param credentials - Optional credentials override for this request
   */
  public override async ListFolders(
    params: ListFoldersParams,
    credentials?: GmailCredentials
  ): Promise<ListFoldersResult> {
    try {
      const creds = this.resolveCredentials(credentials);
      const cached = this.getGmailClient(creds);

      const response = await cached.client.users.labels.list({
        userId: 'me'
      });

      if (!response.data.labels) {
        return {
          Success: true,
          Folders: []
        };
      }

      // Get detailed info for each label if counts requested
      let labels = response.data.labels;

      if (params.IncludeCounts) {
        const detailedLabels = await Promise.all(
          labels.map(async (label) => {
            if (!label.id) return label;
            try {
              const detail = await cached.client.users.labels.get({
                userId: 'me',
                id: label.id
              });
              return detail.data;
            } catch {
              return label;
            }
          })
        );
        labels = detailedLabels;
      }

      const folders: MessageFolder[] = labels.map(label => ({
        ID: label.id || '',
        Name: label.name || '',
        MessageCount: label.messagesTotal || undefined,
        UnreadCount: label.messagesUnread || undefined,
        IsSystemFolder: label.type === 'system',
        SystemFolderType: this.mapGmailLabelToSystemFolder(label.id || '')
      }));

      // Filter by parent if specified (Gmail doesn't have nested labels in the API the same way)
      // User labels can have "/" in names to simulate hierarchy
      if (params.ParentFolderID) {
        const parent = folders.find(f => GmailProvider.matchesGmailLabelId(f.ID, params.ParentFolderID));
        if (parent) {
          const parentPrefix = parent.Name + '/';
          return {
            Success: true,
            Folders: folders.filter(f => f.Name.startsWith(parentPrefix)),
            Result: labels
          };
        }
      }

      return {
        Success: true,
        Folders: folders,
        Result: labels
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Error listing labels';
      LogError('Error listing labels from Gmail', undefined, error);
      const structured = NormalizeProviderError({
        ProviderSlug: 'google',
        Operation: 'ListFolders',
        Channel: 'Mail',
        Error: error,
        RequiredScopes: ['https://www.googleapis.com/auth/gmail.readonly']
      });
      return {
        Success: false,
        ErrorMessage: errorMessage,
        StructuredError: structured
      };
    }
  }

  /**
   * Marks messages as read or unread (uses `users.messages.batchModify` for batches when available)
   * @param params - Parameters for marking messages
   * @param credentials - Optional credentials override for this request
   */
  public override async MarkAsRead(
    params: MarkAsReadParams,
    credentials?: GmailCredentials
  ): Promise<MarkAsReadResult> {
    try {
      const messageIds = ResolveBatchMessageIDs(undefined, params.MessageIDs);
      if (messageIds.length === 0) {
        return { Success: true, UpdatedCount: 0 };
      }
      const creds = this.resolveCredentials(credentials);
      const cached = this.getGmailClient(creds);

      const labelDelta = params.IsRead
        ? { removeLabelIds: ['UNREAD'] }
        : { addLabelIds: ['UNREAD'] };

      if (messageIds.length > 1 && typeof cached.client.users.messages.batchModify === 'function') {
        let updatedCount = 0;
        const failures: BatchMessageOperationFailure[] = [];
        let firstStructured: CommunicationStructuredError | undefined;
        for (let i = 0; i < messageIds.length; i += GmailProvider.GMAIL_BATCH_API_MAX_IDS) {
          const chunk = messageIds.slice(i, i + GmailProvider.GMAIL_BATCH_API_MAX_IDS);
          try {
            await cached.client.users.messages.batchModify({
              userId: 'me',
              requestBody: {
                ids: chunk,
                ...labelDelta
              }
            });
            updatedCount += chunk.length;
          } catch (chunkErr: unknown) {
            const structured = NormalizeProviderError({
              ProviderSlug: 'google',
              Operation: 'MarkAsRead',
              Channel: 'Mail',
              Error: chunkErr,
              RequiredScopes: ['https://www.googleapis.com/auth/gmail.modify']
            });
            if (!firstStructured || (firstStructured.Code === 'PROVIDER_ERROR' && structured.Code !== 'PROVIDER_ERROR')) {
              firstStructured = structured;
            }
            const chunkErrMsg = chunkErr instanceof Error ? chunkErr.message : String(chunkErr);
            for (const failedId of chunk) {
              failures.push({ MessageID: failedId, ErrorMessage: chunkErrMsg });
            }
            if (structured.Code === 'INSUFFICIENT_PROVIDER_SCOPES' || structured.Code === 'TOKEN_EXPIRED_REAUTH_REQUIRED') {
              for (const remainingId of messageIds.slice(i + chunk.length)) {
                failures.push({ MessageID: remainingId, ErrorMessage: chunkErrMsg });
              }
              break;
            }
          }
        }
        if (failures.length > 0) {
          return {
            Success: false,
            UpdatedCount: updatedCount,
            FailedMessageIDs: failures,
            ErrorMessage: `Failed to mark ${failures.length} of ${messageIds.length} message(s): ${failures[0].ErrorMessage}`,
            StructuredError: firstStructured
          };
        }
        LogStatus(`Batch-marked ${updatedCount} message(s) as ${params.IsRead ? 'read' : 'unread'}`);
        return { Success: true, UpdatedCount: updatedCount };
      }

      const failures: BatchMessageOperationFailure[] = [];
      let firstStructured: CommunicationStructuredError | undefined;
      let updatedCount = 0;
      await RunBoundedConcurrency(messageIds, DEFAULT_MAILBOX_BATCH_CONCURRENCY, async (messageId) => {
        try {
          await cached.client.users.messages.modify({
            userId: 'me',
            id: messageId,
            requestBody: labelDelta
          });
          updatedCount++;
        } catch (itemErr: unknown) {
          const structured = NormalizeProviderError({
            ProviderSlug: 'google',
            Operation: 'MarkAsRead',
            Channel: 'Mail',
            Error: itemErr,
            RequiredScopes: ['https://www.googleapis.com/auth/gmail.modify']
          });
          if (!firstStructured || (firstStructured.Code === 'PROVIDER_ERROR' && structured.Code !== 'PROVIDER_ERROR')) {
            firstStructured = structured;
          }
          failures.push({
            MessageID: messageId,
            ErrorMessage: itemErr instanceof Error ? itemErr.message : String(itemErr)
          });
        }
      });

      LogStatus(`Marked ${updatedCount}/${messageIds.length} message(s) as ${params.IsRead ? 'read' : 'unread'}`);
      return {
        Success: failures.length === 0,
        UpdatedCount: updatedCount,
        ...(failures.length > 0 ? { FailedMessageIDs: failures, ErrorMessage: `Failed to mark ${failures.length} of ${messageIds.length} message(s).` } : {}),
        ...(firstStructured ? { StructuredError: firstStructured } : {})
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Error marking messages';
      LogError('Error marking messages as read/unread in Gmail', undefined, error);
      const structured = NormalizeProviderError({
        ProviderSlug: 'google',
        Operation: 'MarkAsRead',
        Channel: 'Mail',
        Error: error,
        RequiredScopes: ['https://www.googleapis.com/auth/gmail.modify']
      });
      return {
        Success: false,
        ErrorMessage: errorMessage,
        StructuredError: structured
      };
    }
  }

  /**
   * Archives one or more messages (removes INBOX label in Gmail; uses `batchModify` for batches)
   * @param params - Parameters for archiving the message(s)
   * @param credentials - Optional credentials override for this request
   */
  public override async ArchiveMessage(
    params: ArchiveMessageParams,
    credentials?: GmailCredentials
  ): Promise<ArchiveMessageResult> {
    try {
      const messageIds = ResolveBatchMessageIDs(params.MessageID, params.MessageIDs);
      if (messageIds.length === 0) {
        return { Success: false, ErrorMessage: 'ArchiveMessage requires MessageID or MessageIDs.' };
      }
      const creds = this.resolveCredentials(credentials);
      const cached = this.getGmailClient(creds);

      if (messageIds.length === 1) {
        await cached.client.users.messages.modify({
          userId: 'me',
          id: messageIds[0],
          requestBody: {
            removeLabelIds: ['INBOX']
          }
        });
        LogStatus(`Message ${messageIds[0]} archived in Gmail`);
        return { Success: true, ArchivedCount: 1 };
      }

      if (typeof cached.client.users.messages.batchModify === 'function') {
        let archivedCount = 0;
        const failures: BatchMessageOperationFailure[] = [];
        let firstStructured: CommunicationStructuredError | undefined;
        for (let i = 0; i < messageIds.length; i += GmailProvider.GMAIL_BATCH_API_MAX_IDS) {
          const chunk = messageIds.slice(i, i + GmailProvider.GMAIL_BATCH_API_MAX_IDS);
          try {
            await cached.client.users.messages.batchModify({
              userId: 'me',
              requestBody: {
                ids: chunk,
                removeLabelIds: ['INBOX']
              }
            });
            archivedCount += chunk.length;
          } catch (chunkErr: unknown) {
            const structured = NormalizeProviderError({
              ProviderSlug: 'google',
              Operation: 'ArchiveMessage',
              Channel: 'Mail',
              Error: chunkErr,
              RequiredScopes: ['https://www.googleapis.com/auth/gmail.modify']
            });
            if (!firstStructured || (firstStructured.Code === 'PROVIDER_ERROR' && structured.Code !== 'PROVIDER_ERROR')) {
              firstStructured = structured;
            }
            const chunkErrMsg = chunkErr instanceof Error ? chunkErr.message : String(chunkErr);
            for (const failedId of chunk) {
              failures.push({ MessageID: failedId, ErrorMessage: chunkErrMsg });
            }
            if (structured.Code === 'INSUFFICIENT_PROVIDER_SCOPES' || structured.Code === 'TOKEN_EXPIRED_REAUTH_REQUIRED') {
              for (const remainingId of messageIds.slice(i + chunk.length)) {
                failures.push({ MessageID: remainingId, ErrorMessage: chunkErrMsg });
              }
              break;
            }
          }
        }
        if (failures.length > 0) {
          return {
            Success: false,
            ArchivedCount: archivedCount,
            FailedMessageIDs: failures,
            ErrorMessage: `Failed to archive ${failures.length} of ${messageIds.length} message(s): ${failures[0].ErrorMessage}`,
            StructuredError: firstStructured
          };
        }
        LogStatus(`Batch-archived ${archivedCount} message(s) in Gmail`);
        return { Success: true, ArchivedCount: archivedCount };
      }

      const failures: BatchMessageOperationFailure[] = [];
      let firstStructured: CommunicationStructuredError | undefined;
      let archivedCount = 0;
      await RunBoundedConcurrency(messageIds, DEFAULT_MAILBOX_BATCH_CONCURRENCY, async (id) => {
        try {
          await cached.client.users.messages.modify({
            userId: 'me',
            id,
            requestBody: { removeLabelIds: ['INBOX'] }
          });
          archivedCount++;
        } catch (itemErr: unknown) {
          const structured = NormalizeProviderError({
            ProviderSlug: 'google',
            Operation: 'ArchiveMessage',
            Channel: 'Mail',
            Error: itemErr,
            RequiredScopes: ['https://www.googleapis.com/auth/gmail.modify']
          });
          if (!firstStructured || (firstStructured.Code === 'PROVIDER_ERROR' && structured.Code !== 'PROVIDER_ERROR')) {
            firstStructured = structured;
          }
          failures.push({
            MessageID: id,
            ErrorMessage: itemErr instanceof Error ? itemErr.message : String(itemErr)
          });
        }
      });

      LogStatus(`Archived ${archivedCount}/${messageIds.length} message(s) in Gmail`);
      return {
        Success: failures.length === 0,
        ArchivedCount: archivedCount,
        ...(failures.length > 0 ? { FailedMessageIDs: failures, ErrorMessage: `Failed to archive ${failures.length} of ${messageIds.length} message(s).` } : {}),
        ...(firstStructured ? { StructuredError: firstStructured } : {})
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Error archiving message';
      LogError(`Error archiving message ${params.MessageID ?? ''} in Gmail`, undefined, error);
      const structured = NormalizeProviderError({
        ProviderSlug: 'google',
        Operation: 'ArchiveMessage',
        Channel: 'Mail',
        Error: error,
        RequiredScopes: ['https://www.googleapis.com/auth/gmail.modify']
      });
      return {
        Success: false,
        ErrorMessage: errorMessage,
        StructuredError: structured
      };
    }
  }

  /**
   * Searches messages using Gmail's search syntax
   * @param params - Parameters for searching messages
   * @param credentials - Optional credentials override for this request
   */
  public override async SearchMessages(
    params: SearchMessagesParams,
    credentials?: GmailCredentials
  ): Promise<SearchMessagesResult> {
    try {
      const creds = this.resolveCredentials(credentials);
      const cached = this.getGmailClient(creds);

      // Build Gmail search query
      let query = params.Query;

      // Add date filters if specified
      if (params.FromDate) {
        const fromDateStr = this.formatDateForGmail(params.FromDate);
        query += ` after:${fromDateStr}`;
      }
      if (params.ToDate) {
        const toDateStr = this.formatDateForGmail(params.ToDate);
        query += ` before:${toDateStr}`;
      }

      // Add folder/label filter
      if (params.FolderID) {
        query += ` label:${params.FolderID}`;
      }

      // Search messages
      const response = await cached.client.users.messages.list({
        userId: 'me',
        q: query,
        maxResults: params.MaxResults || 50
      });

      if (!response.data.messages || response.data.messages.length === 0) {
        return {
          Success: true,
          Messages: [],
          TotalCount: 0
        };
      }

      // Get full message details
      const fullMessages = await Promise.all(
        response.data.messages.map(async (msg) => {
          const full = await cached.client.users.messages.get({
            userId: 'me',
            id: msg.id || '',
            format: 'full'
          });
          return full.data;
        })
      );

      const messages = fullMessages.map(msg => this.parseGmailMessage(msg));

      return {
        Success: true,
        Messages: messages,
        TotalCount: response.data.resultSizeEstimate || messages.length,
        SourceData: fullMessages
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Error searching messages';
      LogError('Error searching messages in Gmail', undefined, error);
      return {
        Success: false,
        ErrorMessage: errorMessage
      };
    }
  }

  /**
   * Lists attachments on a message
   * @param params - Parameters for listing attachments
   * @param credentials - Optional credentials override for this request
   */
  public override async ListAttachments(
    params: ListAttachmentsParams,
    credentials?: GmailCredentials
  ): Promise<ListAttachmentsResult> {
    try {
      const creds = this.resolveCredentials(credentials);
      const cached = this.getGmailClient(creds);

      const response = await cached.client.users.messages.get({
        userId: 'me',
        id: params.MessageID,
        format: 'full'
      });

      if (!response.data.payload) {
        return {
          Success: true,
          Attachments: []
        };
      }

      const attachments: MessageAttachment[] = [];
      this.extractAttachments(response.data.payload, attachments);

      return {
        Success: true,
        Attachments: attachments,
        Result: response.data
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Error listing attachments';
      LogError(`Error listing attachments for message ${params.MessageID}`, undefined, error);
      return {
        Success: false,
        ErrorMessage: errorMessage
      };
    }
  }

  /**
   * Downloads an attachment from a message
   * @param params - Parameters for downloading the attachment
   * @param credentials - Optional credentials override for this request
   */
  public override async DownloadAttachment(
    params: DownloadAttachmentParams,
    credentials?: GmailCredentials
  ): Promise<DownloadAttachmentResult> {
    try {
      const creds = this.resolveCredentials(credentials);
      const cached = this.getGmailClient(creds);

      // First get attachment metadata to find filename and content type
      const message = await cached.client.users.messages.get({
        userId: 'me',
        id: params.MessageID,
        format: 'full'
      });

      let attachmentInfo: { filename: string; contentType: string } | null = null;
      if (message.data.payload) {
        attachmentInfo = this.findAttachmentInfo(message.data.payload, params.AttachmentID);
      }

      // Download the attachment
      const response = await cached.client.users.messages.attachments.get({
        userId: 'me',
        messageId: params.MessageID,
        id: params.AttachmentID
      });

      if (!response.data.data) {
        return {
          Success: false,
          ErrorMessage: 'Attachment content not found'
        };
      }

      // Gmail returns base64url encoded data, convert to standard base64
      const base64Data = response.data.data.replace(/-/g, '+').replace(/_/g, '/');
      const content = Buffer.from(base64Data, 'base64');

      return {
        Success: true,
        Content: content,
        ContentBase64: base64Data,
        Filename: attachmentInfo?.filename || 'attachment',
        ContentType: attachmentInfo?.contentType || 'application/octet-stream',
        Result: response.data
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Error downloading attachment';
      LogError(`Error downloading attachment ${params.AttachmentID}`, undefined, error);
      return {
        Success: false,
        ErrorMessage: errorMessage
      };
    }
  }

  // ========================================================================
  // HELPER METHODS
  // ========================================================================

  /**
   * Issues a Gmail `users.watch` for a mailbox and shapes the result. Shared by
   * {@link CreateSubscription} and {@link RenewSubscription} (renewal is just re-watching).
   *
   * Gmail has no service-side subscription ID — the mailbox userId identifies the watch —
   * so {@link SubscriptionResult.SubscriptionID} is the userId. Gmail returns the expiration
   * as a milliseconds-since-epoch string.
   */
  private async issueWatch(
    client: googleApis.gmail_v1.Gmail,
    userId: string,
    context: GmailSubscriptionContext
  ): Promise<SubscriptionResult> {
    const requestBody: googleApis.gmail_v1.Schema$WatchRequest = {
      topicName: context.topicName,
      labelIds: context.labelIds && context.labelIds.length > 0 ? context.labelIds : ['INBOX']
    };
    if (context.labelFilterBehavior) {
      requestBody.labelFilterBehavior = context.labelFilterBehavior;
    }

    const resp = await client.users.watch({ userId, requestBody });
    const watch = resp.data;

    LogStatus(`Gmail mailbox watch registered for '${userId}' -> ${context.topicName}`);
    return {
      Success: true,
      // Gmail has no service-side subscription ID; the mailbox userId identifies the watch.
      SubscriptionID: userId,
      ExpiresAt: watch.expiration != null ? new Date(Number(watch.expiration)) : undefined,
      Result: watch
    };
  }

  /**
   * Best-effort detection of a "not found" (HTTP 404) error from the googleapis client, so
   * {@link DeleteSubscription} can treat an already-stopped watch as idempotent success.
   * Gaxios errors expose the status on `.code` and/or `.response.status`.
   */
  private isNotFoundError(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) {
      return false;
    }
    const err = error as { code?: unknown; status?: unknown; response?: { status?: unknown } };
    return err.code === 404 || err.code === '404' || err.status === 404 || err.response?.status === 404;
  }

  /**
   * Decodes a Gmail part body. Gmail returns part data as base64url
   * (`-`/`_`, no padding), so we decode with the `base64url` encoding.
   */
  private decodePartData(data?: string | null): string {
    return data ? Buffer.from(data, 'base64url').toString('utf-8') : '';
  }

  /**
   * Recursively extracts the message body from a Gmail payload, walking the
   * full MIME tree (`payload.parts[].parts[]…`). Prefers `text/html`, falls
   * back to `text/plain`. Returns `''` only when no text part exists anywhere.
   *
   * Gmail nests the real body inside `multipart/*` containers for any message
   * that isn't trivially single-part — every email with embedded/inline
   * images, most HTML email, and forwarded/related content. Inspecting only
   * the top level (or a single direct `text/plain` child) misses those and
   * yields an empty body, so we must walk the whole tree.
   *
   * @param payload - The Gmail message payload (root `MessagePart`)
   * @returns The decoded body — HTML if present, otherwise plain text
   */
  private extractBody(payload?: googleApis.gmail_v1.Schema$MessagePart | null): string {
    if (!payload) {
      return '';
    }

    // Depth-first collect of the first html and first plain-text parts found
    // anywhere in the tree.
    let html = '';
    let text = '';

    const walk = (part: googleApis.gmail_v1.Schema$MessagePart): void => {
      const mime = (part.mimeType || '').toLowerCase();

      if (mime === 'text/html' && !html && part.body?.data) {
        html = this.decodePartData(part.body.data);
      } else if (mime === 'text/plain' && !text && part.body?.data) {
        text = this.decodePartData(part.body.data);
      } else if (!part.parts && (mime === '' || mime.startsWith('text/')) && part.body?.data && !html && !text) {
        // A single-part message carries its body directly on the payload,
        // with no child parts and sometimes no/blank mimeType.
        text = this.decodePartData(part.body.data);
      }

      for (const child of part.parts ?? []) {
        walk(child);
      }
    };

    walk(payload);

    // Prefer the HTML body; fall back to plain text.
    return html || text;
  }

  /**
   * Parses a Gmail message into the standard GetMessageMessage format
   */
  private parseGmailMessage(message: googleApis.gmail_v1.Schema$Message): GetMessageMessage {
    const headers = message.payload?.headers || [];
    const getHeader = (name: string) => {
      const header = headers.find(h => h.name?.toLowerCase() === name.toLowerCase());
      return header ? header.value : '';
    };

    const from = getHeader('from');
    const to = getHeader('to');
    const subject = getHeader('subject');
    const replyTo = getHeader('reply-to') ? [getHeader('reply-to')] : [from];
    const dateStr = getHeader('date');

    // Extract body by recursively walking the full MIME tree (handles
    // embedded images, multipart/alternative, and HTML-only messages).
    const body = this.extractBody(message.payload);

    // Parse date
    let receivedAt: Date | undefined;
    if (dateStr) {
      try {
        receivedAt = new Date(dateStr);
      } catch {
        // Ignore parse errors
      }
    }

    // Internal date from Gmail (epoch milliseconds)
    let createdAt: Date | undefined;
    if (message.internalDate) {
      createdAt = new Date(parseInt(message.internalDate, 10));
    }

    return {
      From: from || '',
      To: to || '',
      ToRecipients: ParseEmailAddressList(to),
      CCRecipients: ParseEmailAddressList(getHeader('cc')),
      ReplyTo: replyTo.map(r => r || '').filter(r => r !== ''),
      Subject: subject || '',
      Body: body,
      ExternalSystemRecordID: message.id || '',
      ThreadID: message.threadId || '',
      ReceivedAt: receivedAt,
      CreatedAt: createdAt
    };
  }

  /**
   * Returns a non-expired label index from the mailbox client cache, or null if absent/stale.
   */
  private getCachedGmailLabelIndex(cached: CachedGmailClient): CachedGmailLabelIndex | null {
    if (!cached.labelCache) {
      return null;
    }
    if (Date.now() - cached.labelCache.fetchedAt > GMAIL_LABEL_CACHE_TTL_MS) {
      return null;
    }
    return cached.labelCache;
  }

  /**
   * Fetches (or returns cached) Gmail labels for the authenticated mailbox.
   */
  private async getOrLoadGmailLabelIndex(cached: CachedGmailClient): Promise<CachedGmailLabelIndex> {
    const existing = this.getCachedGmailLabelIndex(cached);
    if (existing) {
      return existing;
    }
    const byId = new Map<string, { id: string; name: string; isSystem: boolean }>();
    const byNameLower = new Map<string, { id: string; name: string; isSystem: boolean }>();
    try {
      const response = await cached.client.users.labels.list({ userId: 'me' });
      for (const raw of response.data.labels ?? []) {
        const id = raw.id ?? '';
        const name = raw.name ?? id;
        if (!id) {
          continue;
        }
        const entry = { id, name, isSystem: raw.type === 'system' };
        byId.set(id, entry);
        byNameLower.set(name.toLowerCase(), entry);
      }
    } catch (error: unknown) {
      LogError('Failed to list Gmail labels for folder filtering', undefined, error);
    }
    const index: CachedGmailLabelIndex = { fetchedAt: Date.now(), byId, byNameLower };
    cached.labelCache = index;
    return index;
  }

  /**
   * Formats a Gmail `label:"..."` query term with backslashes and quotes escaped.
   */
  private formatGmailLabelTerm(labelName: string): string {
    const escaped = labelName.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return `label:"${escaped}"`;
  }

  /**
   * Resolves a single folder/label specifier to a Gmail query target (supporting system
   * aliases, custom user labels by name or ID, and the synthetic `'archive'` folder).
   */
  private resolveGmailLabelSpecifier(
    specifier: string,
    labelIndex: CachedGmailLabelIndex
  ): ResolvedGmailLabelTarget | null {
    const trimmed = specifier.trim();
    if (!trimmed) {
      return null;
    }
    const lower = trimmed.toLowerCase();

    // 1. Check explicit custom label match by ID or display name first (handles user label named "Archive", etc.)
    const byId = labelIndex.byId.get(trimmed);
    if (byId && !byId.isSystem) {
      const term = this.formatGmailLabelTerm(byId.name);
      return { id: byId.id, name: byId.name, queryTerm: term, negatedTerm: `-${term}`, isSpamOrTrash: false };
    }
    const byName = labelIndex.byNameLower.get(lower);
    if (byName && !byName.isSystem) {
      const term = this.formatGmailLabelTerm(byName.name);
      return { id: byName.id, name: byName.name, queryTerm: term, negatedTerm: `-${term}`, isSpamOrTrash: false };
    }

    // 2. Built-in system folder alias (inbox, sent, drafts, trash, spam, starred, important)
    const sysAlias = GMAIL_SYSTEM_LABEL_ALIASES[lower];
    if (sysAlias) {
      return sysAlias;
    }

    // 3. Synthetic Gmail Archive view (messages outside Inbox, Trash, and Spam)
    if (lower === 'archive' || lower === 'archived') {
      return {
        id: '__ARCHIVE__',
        name: 'Archive',
        queryTerm: '(-in:inbox -in:trash -in:spam)',
        negatedTerm: 'in:inbox',
        isSpamOrTrash: false,
      };
    }

    // 4. Direct match against a system label returned by users.labels.list (e.g. CATEGORY_UPDATES)
    const sysEntry = byId ?? byName;
    if (sysEntry) {
      const term = this.formatGmailLabelTerm(sysEntry.name);
      return {
        id: sysEntry.id,
        name: sysEntry.name,
        queryTerm: term,
        negatedTerm: `-${term}`,
        isSpamOrTrash: sysEntry.id === 'TRASH' || sysEntry.id === 'SPAM',
      };
    }

    return null;
  }

  /**
   * Resolves `IncludeFolders` and `ExcludeFolders` into Gmail search query clauses and flags.
   */
  private async buildGmailFolderFilterPlan(
    cached: CachedGmailClient,
    includeFolders?: string[],
    excludeFolders?: string[]
  ): Promise<ResolvedGmailFolderPlan> {
    const includeSpecs = (includeFolders ?? []).map((s) => s.trim()).filter((s) => s.length > 0);
    const excludeSpecs = (excludeFolders ?? []).map((s) => s.trim()).filter((s) => s.length > 0);

    if (includeSpecs.length === 0 && excludeSpecs.length === 0) {
      return {
        queryClauses: [],
        includeApplied: false,
        excludeApplied: false,
        includeSpamTrash: false,
        preferredLabelIds: [],
        shortCircuitEmpty: false,
        labelIndex: null,
      };
    }

    const labelIndex = await this.getOrLoadGmailLabelIndex(cached);

    const resolvedIncludes: ResolvedGmailLabelTarget[] = [];
    const includeSeen = new Set<string>();
    const unresolvedIncludes: string[] = [];
    for (const spec of includeSpecs) {
      const target = this.resolveGmailLabelSpecifier(spec, labelIndex);
      if (!target) {
        unresolvedIncludes.push(spec);
      } else if (!includeSeen.has(target.id)) {
        includeSeen.add(target.id);
        resolvedIncludes.push(target);
      }
    }

    if (includeSpecs.length > 0 && resolvedIncludes.length === 0) {
      return {
        queryClauses: [],
        includeApplied: false,
        excludeApplied: false,
        includeSpamTrash: false,
        preferredLabelIds: [],
        shortCircuitEmpty: false,
        errorMessage: `Could not resolve requested IncludeFolders (${unresolvedIncludes.join(', ')}) in Gmail mailbox. Call ListFolders to inspect available labels.`,
        labelIndex,
      };
    }

    const resolvedExcludes: ResolvedGmailLabelTarget[] = [];
    const excludeSeen = new Set<string>();
    for (const spec of excludeSpecs) {
      const target = this.resolveGmailLabelSpecifier(spec, labelIndex);
      if (target && !excludeSeen.has(target.id)) {
        excludeSeen.add(target.id);
        resolvedExcludes.push(target);
      }
    }

    const effectiveIncludes = resolvedIncludes.filter((t) => !excludeSeen.has(t.id));
    if (includeSpecs.length > 0 && effectiveIncludes.length === 0) {
      return {
        queryClauses: [],
        includeApplied: true,
        excludeApplied: excludeSpecs.length > 0,
        includeSpamTrash: false,
        preferredLabelIds: [],
        shortCircuitEmpty: true,
        labelIndex,
      };
    }

    const queryClauses: string[] = [];
    if (effectiveIncludes.length === 1) {
      queryClauses.push(effectiveIncludes[0].queryTerm);
    } else if (effectiveIncludes.length > 1) {
      queryClauses.push(`(${effectiveIncludes.map((t) => t.queryTerm).join(' OR ')})`);
    }

    // Unlike single-folder mailboxes, Gmail messages carry multiple labels simultaneously,
    // so every excluded label must remain in the query even when IncludeFolders is set.
    for (const ex of resolvedExcludes) {
      queryClauses.push(ex.negatedTerm);
    }

    return {
      queryClauses,
      includeApplied: effectiveIncludes.length > 0,
      excludeApplied: excludeSpecs.length > 0,
      includeSpamTrash: effectiveIncludes.some((t) => t.isSpamOrTrash),
      preferredLabelIds: effectiveIncludes.map((t) => t.id),
      shortCircuitEmpty: false,
      labelIndex,
    };
  }

  /**
   * Returns true if a Gmail label ID represents a user-defined label rather than a system/category label.
   */
  private isCustomGmailLabelId(labelId: string): boolean {
    if (!labelId) {
      return false;
    }
    if (labelId in GMAIL_PRIMARY_SYSTEM_LABELS || GMAIL_META_LABEL_IDS.has(labelId)) {
      return false;
    }
    return !labelId.startsWith('CATEGORY_');
  }

  /**
   * Picks the primary folder/label ID and display name for a Gmail message from its `labelIds`.
   */
  private resolveMessagePrimaryFolder(
    labelIds: string[] | null | undefined,
    labelIndex: CachedGmailLabelIndex | null,
    preferredLabelIds: string[]
  ): { FolderID?: string; FolderName?: string } {
    const ids = (labelIds ?? []).filter((id) => id.length > 0);
    if (ids.length === 0) {
      return {};
    }

    const resolveName = (id: string): string => {
      const fromIndex = labelIndex?.byId.get(id);
      if (fromIndex) {
        return fromIndex.isSystem ? (GMAIL_PRIMARY_SYSTEM_LABELS[id] ?? fromIndex.name) : fromIndex.name;
      }
      return GMAIL_PRIMARY_SYSTEM_LABELS[id] ?? id;
    };

    // 1. Prefer a label that matched the caller's IncludeFolders
    for (const pref of preferredLabelIds) {
      if (ids.includes(pref)) {
        return { FolderID: pref, FolderName: resolveName(pref) };
      }
    }

    // 2. Prefer a custom user label (most specific folder assignment in Gmail)
    const customLabel = ids.find((id) => this.isCustomGmailLabelId(id));
    if (customLabel) {
      return { FolderID: customLabel, FolderName: resolveName(customLabel) };
    }

    // 3. Fall back to primary system folders (INBOX, SENT, DRAFT, TRASH, SPAM)
    for (const sysId of Object.keys(GMAIL_PRIMARY_SYSTEM_LABELS)) {
      if (ids.includes(sysId)) {
        return { FolderID: sysId, FolderName: GMAIL_PRIMARY_SYSTEM_LABELS[sysId] };
      }
    }

    // 4. Last resort: first non-meta label, else first label
    const nonMeta = ids.find((id) => !GMAIL_META_LABEL_IDS.has(id)) ?? ids[0];
    return { FolderID: nonMeta, FolderName: resolveName(nonMeta) };
  }

  /**
   * Maps Gmail label IDs to system folder types
   */
  private mapGmailLabelToSystemFolder(labelId: string): MessageFolder['SystemFolderType'] {
    const labelMap: Record<string, MessageFolder['SystemFolderType']> = {
      'INBOX': 'inbox',
      'SENT': 'sent',
      'DRAFT': 'drafts',
      'TRASH': 'trash',
      'SPAM': 'spam',
      'STARRED': 'other',
      'IMPORTANT': 'other',
      'UNREAD': 'other',
      'CATEGORY_PERSONAL': 'other',
      'CATEGORY_SOCIAL': 'other',
      'CATEGORY_PROMOTIONS': 'other',
      'CATEGORY_UPDATES': 'other',
      'CATEGORY_FORUMS': 'other'
    };
    return labelMap[labelId] || undefined;
  }

  /**
   * Formats a date for Gmail search query (YYYY/MM/DD)
   */
  private formatDateForGmail(date: Date): string {
    const year = date.getFullYear();
    const month = (date.getMonth() + 1).toString().padStart(2, '0');
    const day = date.getDate().toString().padStart(2, '0');
    return `${year}/${month}/${day}`;
  }

  /**
   * Recursively extracts attachment information from message parts
   */
  private extractAttachments(
    part: googleApis.gmail_v1.Schema$MessagePart,
    attachments: MessageAttachment[]
  ): void {
    // Check if this part is an attachment
    if (part.filename && part.body?.attachmentId) {
      attachments.push({
        ID: part.body.attachmentId,
        Filename: part.filename,
        ContentType: part.mimeType || 'application/octet-stream',
        Size: part.body.size || 0,
        IsInline: part.headers?.some(h =>
          h.name?.toLowerCase() === 'content-disposition' &&
          h.value?.toLowerCase().includes('inline')
        ) || false,
        ContentID: part.headers?.find(h =>
          h.name?.toLowerCase() === 'content-id'
        )?.value?.replace(/[<>]/g, '') || undefined
      });
    }

    // Recursively process nested parts
    if (part.parts) {
      for (const nestedPart of part.parts) {
        this.extractAttachments(nestedPart, attachments);
      }
    }
  }

  /**
   * Finds attachment info (filename, content type) by attachment ID
   */
  private findAttachmentInfo(
    part: googleApis.gmail_v1.Schema$MessagePart,
    attachmentId: string
  ): { filename: string; contentType: string } | null {
    if (part.body?.attachmentId === attachmentId) {
      return {
        filename: part.filename || 'attachment',
        contentType: part.mimeType || 'application/octet-stream'
      };
    }

    if (part.parts) {
      for (const nestedPart of part.parts) {
        const result = this.findAttachmentInfo(nestedPart, attachmentId);
        if (result) return result;
      }
    }

    return null;
  }
}