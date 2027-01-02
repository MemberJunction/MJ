import { LogError } from '@memberjunction/core';
import { ValidateSafeHttpsUrl } from '@memberjunction/inbox-core';
import {
  InboxChannelError,
  ParseRetryAfterSeconds,
} from './base-channel-provider.js';
import {
  ExtractGoogleChatMessageId,
  ExtractGoogleChatSpaceId,
  ExtractGoogleChatThreadId,
  GOOGLE_CHAT_MEMBERSHIPS_SCOPE,
  GOOGLE_CHAT_REACTIONS_SCOPE,
  GOOGLE_CHAT_READSTATE_READONLY_SCOPE,
  GOOGLE_CHAT_READSTATE_SCOPE,
  GOOGLE_CHAT_READ_SCOPES,
  GOOGLE_CHAT_SEND_SCOPES,
  IsConsumerGoogleAccountEmail,
  IsSafeGoogleChatSegment,
  IsValidGoogleChatReactionResourceName,
  type GoogleChatDetailedReaction,
  type GoogleChatMemberIdentity,
  type GoogleChatRawReactionSummary,
  type GoogleChatSpaceType,
} from './google-chat-helpers.js';

/** Base URL for Google Chat REST API v1 endpoints. */
export const GOOGLE_CHAT_API_BASE_URL = 'https://chat.googleapis.com/v1';

/** Google Chat API v1 maximum page size for spaces, messages, memberships, and reactions. */
const GOOGLE_CHAT_PAGE_SIZE = 100; // per Google Chat REST API v1 reference maximum pageSize

/** Maximum `spaces.list` pages traversed per discovery or sync pass. */
const GOOGLE_CHAT_MAX_SPACES_PAGES = 50; // covers up to 5,000 spaces per user while preventing runaway loops

/** Maximum `spaces.members.list` pages traversed per space. */
const GOOGLE_CHAT_MAX_MEMBER_PAGES = 10; // covers up to 1,000 members per space; sets Truncated=true if more remain

/** Maximum `spaces.messages.list` pages fetched per space per sync sweep. */
const GOOGLE_CHAT_MAX_MESSAGE_PAGES_PER_SWEEP = 5; // bounds per-sweep HTTP calls; resumes cleanly via PendingBackfills

/** Maximum `spaces.messages.list` pages fetched when backfilling earlier history for a single mentioned thread. */
const GOOGLE_CHAT_MAX_THREAD_BACKFILL_PAGES = 3; // covers up to 300 messages of prior thread context per mentioned thread

/** Maximum `spaces.messages.reactions.list` pages scanned when locating a user's reaction for removal. */
const GOOGLE_CHAT_MAX_REACTION_PAGES = 5; // bounds reaction lookup pagination; sets Truncated=true if more remain

/** Maximum length permitted by Google Chat REST API v1 `spaces.messages.create` `requestId` query param. */
const GOOGLE_CHAT_MAX_REQUEST_ID_LENGTH = 64; // per Google Chat API v1 specification for idempotency requestId

/** HTTP request timeout in milliseconds for Google Chat REST API calls. */
const GOOGLE_CHAT_FETCH_TIMEOUT_MS = 20_000; // prevents stalled requests from exhausting sync leases

/** Maximum diagnostic characters retained from Google API error payloads. */
const GOOGLE_CHAT_ERROR_SNIPPET_LENGTH = 260; // keeps error messages readable without leaking raw payloads

// Private Google Chat REST API v1 wire shapes (camelCase per Google JSON convention).
interface GoogleChatWireErrorEnvelope {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: Array<{
      '@type'?: string;
      reason?: string;
      domain?: string;
      metadata?: Record<string, string>;
    }>;
  };
}

interface GoogleChatWireSpace {
  name?: string;
  type?: string;
  spaceType?: string;
  displayName?: string;
  spaceDetails?: { description?: string; guidelines?: string };
  externalUserAllowed?: boolean;
  singleUserBotDm?: boolean;
  spaceThreadingState?: string;
  spaceUri?: string;
}

interface GoogleChatWireSpacesListResponse extends GoogleChatWireErrorEnvelope {
  spaces?: GoogleChatWireSpace[];
  nextPageToken?: string;
}

interface GoogleChatWireUser {
  name?: string;
  displayName?: string;
  domainId?: string;
  type?: string;
  isAnonymous?: boolean;
}

interface GoogleChatWireMembership {
  name?: string;
  state?: string;
  role?: string;
  member?: GoogleChatWireUser;
}

interface GoogleChatWireMembershipsListResponse extends GoogleChatWireErrorEnvelope {
  memberships?: GoogleChatWireMembership[];
  nextPageToken?: string;
}

interface GoogleChatWireAnnotation {
  type?: string;
  userMention?: {
    user?: GoogleChatWireUser;
    type?: string;
  };
}

interface GoogleChatWireAttachment {
  name?: string;
  contentName?: string;
  contentType?: string;
  downloadUri?: string;
  thumbnailUri?: string;
  driveDataRef?: { driveFileId?: string };
}

interface GoogleChatWireReactionSummary {
  emoji?: { unicode?: string };
  reactionCount?: number;
}

interface GoogleChatWireMessage {
  name?: string;
  createTime?: string;
  lastUpdateTime?: string;
  deleteTime?: string;
  deletionMetadata?: { deletionType?: string };
  text?: string;
  formattedText?: string;
  argumentText?: string;
  sender?: GoogleChatWireUser;
  thread?: { name?: string };
  threadReply?: boolean;
  space?: { name?: string; displayName?: string; spaceType?: string };
  annotations?: GoogleChatWireAnnotation[];
  attachment?: GoogleChatWireAttachment[];
  emojiReactionSummaries?: GoogleChatWireReactionSummary[];
}

interface GoogleChatWireMessagesListResponse extends GoogleChatWireErrorEnvelope {
  messages?: GoogleChatWireMessage[];
  nextPageToken?: string;
}

interface GoogleChatWireReaction {
  name?: string;
  user?: GoogleChatWireUser;
  emoji?: { unicode?: string };
}

interface GoogleChatWireReactionsListResponse extends GoogleChatWireErrorEnvelope {
  reactions?: GoogleChatWireReaction[];
  nextPageToken?: string;
}

interface GoogleChatWireReadState extends GoogleChatWireErrorEnvelope {
  name?: string;
  lastReadTime?: string;
}

/** Normalized PascalCase Google Chat per-user space or thread read-state DTO. */
export interface GoogleChatReadState {
  Name: string;
  LastReadTime: string | null;
}

/** Normalized PascalCase Google Chat space DTO. */
export interface GoogleChatSpace {
  Name: string;
  SpaceID: string;
  SpaceType: GoogleChatSpaceType;
  DisplayName: string | null;
  Description: string | null;
  ExternalUserAllowed: boolean;
  SingleUserBotDm: boolean;
  SpaceThreadingState: string | null;
  SpaceUri: string | null;
}

/** Normalized PascalCase Google Chat message attachment DTO. */
export interface GoogleChatAttachment {
  Name: string | null;
  FileName: string;
  ContentType: string;
  DownloadUri: string | null;
  ThumbnailUri: string | null;
  DriveFileID: string | null;
}

/** Normalized PascalCase Google Chat message DTO. */
export interface GoogleChatMessage {
  Name: string;
  SpaceID: string;
  SpaceType: GoogleChatSpaceType | null;
  MessageID: string;
  ThreadName: string | null;
  ThreadID: string | null;
  /** True when Google Chat marks this message as an in-thread reply (governed by `threadReadState`, not `spaceReadState`). */
  ThreadReply: boolean;
  CreateTime: string | null;
  LastUpdateTime: string | null;
  IsDeleted: boolean;
  Text: string;
  FormattedText: string | null;
  SenderUserID: string | null;
  SenderDisplayName: string | null;
  SenderDomainID: string | null;
  SenderType: string | null;
  MentionedUserIDs: ReadonlyArray<string>;
  Attachments: ReadonlyArray<GoogleChatAttachment>;
  ReactionSummaries: ReadonlyArray<GoogleChatRawReactionSummary>;
}

/** Paged `spaces.members.list` result carrying explicit completeness and failure signals for DLP. */
export interface GoogleChatSpaceMembersResult {
  Members: GoogleChatMemberIdentity[];
  MissingMembershipScope: boolean;
  Truncated: boolean;
  Failed: boolean;
}

/** Paged `spaces.messages.reactions.list` result carrying explicit truncation status. */
export interface GoogleChatReactionsListResult {
  Reactions: GoogleChatDetailedReaction[];
  Truncated: boolean;
}

/** Paged `spaces.messages.list` result with optional continuation token. */
export interface GoogleChatMessagesPageResult {
  Messages: GoogleChatMessage[];
  NextPageToken: string | null;
  Aborted: boolean;
}

/** Classified Google Chat API failure category for actionable Connected Accounts UX. */
export type GoogleChatErrorKind =
  | 'workspace_required'
  | 'api_not_enabled'
  | 'missing_scopes'
  | 'permission_denied'
  | 'reauth_required'
  | 'throttled'
  | 'not_found'
  | 'transient'
  | 'unknown';

/** Structured Google Chat API error carrying actionable UX hints and missing scopes. */
export class GoogleChatApiError extends InboxChannelError {
  public readonly StatusCode: number;
  public readonly Kind: GoogleChatErrorKind;
  public readonly MissingScopes: ReadonlyArray<string>;

  constructor(params: {
    Message: string;
    StatusCode: number;
    Kind: GoogleChatErrorKind;
    HealthStatus: InboxChannelError['HealthStatus'];
    MissingScopes?: ReadonlyArray<string>;
    RetryAfterSeconds?: number;
  }) {
    super(
      params.Message,
      params.HealthStatus,
      params.Kind === 'transient' ? 'Unknown' : 'Definite',
      params.RetryAfterSeconds,
    );
    this.name = 'GoogleChatApiError';
    this.StatusCode = params.StatusCode;
    this.Kind = params.Kind;
    this.MissingScopes = params.MissingScopes ?? [];
  }
}

/** Normalize a raw Google Chat space type string into a canonical {@link GoogleChatSpaceType}. */
function normalizeSpaceType(rawSpaceType?: string, legacyType?: string): GoogleChatSpaceType {
  const upper = (rawSpaceType ?? '').trim().toUpperCase();
  if (upper === 'SPACE' || upper === 'GROUP_CHAT' || upper === 'DIRECT_MESSAGE') {
    return upper;
  }
  const legacy = (legacyType ?? '').trim().toUpperCase();
  if (legacy === 'ROOM') return 'SPACE';
  if (legacy === 'DM') return 'DIRECT_MESSAGE';
  return 'SPACE_TYPE_UNSPECIFIED';
}

function mapWireSpace(raw: GoogleChatWireSpace): GoogleChatSpace | null {
  const spaceId = ExtractGoogleChatSpaceId(raw.name);
  if (!spaceId) return null;
  const safeUri = raw.spaceUri ? (ValidateSafeHttpsUrl(raw.spaceUri) ?? null) : null;
  return {
    Name: `spaces/${spaceId}`,
    SpaceID: spaceId,
    SpaceType: normalizeSpaceType(raw.spaceType, raw.type),
    DisplayName: raw.displayName?.trim() || null,
    Description: raw.spaceDetails?.description?.trim() || null,
    ExternalUserAllowed: raw.externalUserAllowed === true,
    SingleUserBotDm: raw.singleUserBotDm === true,
    SpaceThreadingState: raw.spaceThreadingState?.trim() || null,
    SpaceUri: safeUri,
  };
}

function mapWireMessage(raw: GoogleChatWireMessage, fallbackSpaceId: string): GoogleChatMessage | null {
  const msgId = ExtractGoogleChatMessageId(raw.name);
  if (!msgId) return null;
  const spaceId = ExtractGoogleChatSpaceId(raw.space?.name) ?? fallbackSpaceId;
  const threadName = raw.thread?.name?.trim() || null;
  const threadId = ExtractGoogleChatThreadId(threadName);

  const mentionedUserIds: string[] = [];
  for (const ann of raw.annotations ?? []) {
    if ((ann.type ?? '').toUpperCase() === 'USER_MENTION' && ann.userMention?.user?.name?.trim()) {
      mentionedUserIds.push(ann.userMention.user.name.trim());
    }
  }

  const attachments: GoogleChatAttachment[] = [];
  for (const att of raw.attachment ?? []) {
    const fileName = att.contentName?.trim() || 'attachment';
    attachments.push({
      Name: att.name?.trim() || null,
      FileName: fileName,
      ContentType: att.contentType?.trim() || 'application/octet-stream',
      DownloadUri: att.downloadUri ? (ValidateSafeHttpsUrl(att.downloadUri) ?? null) : null,
      ThumbnailUri: att.thumbnailUri ? (ValidateSafeHttpsUrl(att.thumbnailUri) ?? null) : null,
      DriveFileID: att.driveDataRef?.driveFileId?.trim() || null,
    });
  }

  const reactionSummaries: GoogleChatRawReactionSummary[] = [];
  for (const summary of raw.emojiReactionSummaries ?? []) {
    const unicode = summary.emoji?.unicode?.trim();
    const count = typeof summary.reactionCount === 'number' ? summary.reactionCount : 0;
    if (unicode && count > 0) {
      reactionSummaries.push({ Emoji: unicode, Count: count });
    }
  }

  return {
    Name: raw.name?.trim() || `spaces/${spaceId}/messages/${msgId}`,
    SpaceID: spaceId,
    SpaceType: raw.space?.spaceType ? normalizeSpaceType(raw.space.spaceType) : null,
    MessageID: msgId,
    ThreadName: threadName,
    ThreadID: threadId,
    ThreadReply: raw.threadReply === true,
    CreateTime: raw.createTime?.trim() || null,
    LastUpdateTime: raw.lastUpdateTime?.trim() || null,
    IsDeleted: Boolean(raw.deleteTime || raw.deletionMetadata?.deletionType),
    Text: raw.text ?? raw.argumentText ?? '',
    FormattedText: raw.formattedText ?? null,
    SenderUserID: raw.sender?.name?.trim() || null,
    SenderDisplayName: raw.sender?.displayName?.trim() || null,
    SenderDomainID: raw.sender?.domainId?.trim() || null,
    SenderType: raw.sender?.type?.trim() || null,
    MentionedUserIDs: mentionedUserIds,
    Attachments: attachments,
    ReactionSummaries: reactionSummaries,
  };
}

function buildErrorReasonSet(envelope: GoogleChatWireErrorEnvelope | null): Set<string> {
  const reasons = new Set<string>();
  const status = envelope?.error?.status?.trim().toUpperCase();
  if (status) reasons.add(status);
  for (const detail of envelope?.error?.details ?? []) {
    const reason = detail.reason?.trim().toUpperCase();
    if (reason) reasons.add(reason);
  }
  return reasons;
}

/**
 * Classify a Google Chat REST API HTTP error into an actionable {@link GoogleChatApiError}
 * covering personal `@gmail.com` accounts, disabled Cloud Console Chat API, missing OAuth scopes,
 * expired tokens, and rate limiting.
 */
export function ClassifyGoogleChatApiError(params: {
  Status: number;
  Operation: string;
  Envelope: GoogleChatWireErrorEnvelope | null;
  RawBody: string;
  RetryAfterHeader?: string | null;
  AccountEmail?: string | null;
  RequiredScopes?: ReadonlyArray<string>;
}): GoogleChatApiError {
  const reasons = buildErrorReasonSet(params.Envelope);
  const rawMessage = (params.Envelope?.error?.message || params.RawBody || `HTTP ${params.Status}`)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, GOOGLE_CHAT_ERROR_SNIPPET_LENGTH);
  const lower = rawMessage.toLowerCase();
  const requiredScopes = params.RequiredScopes ?? GOOGLE_CHAT_READ_SCOPES;

  if (params.Status === 429 || params.Status === 503) {
    const retryAfterSeconds = ParseRetryAfterSeconds(params.RetryAfterHeader ?? null);
    return new GoogleChatApiError({
      Message: `Google Chat API rate-limited (${params.Operation}): ${rawMessage}`,
      StatusCode: params.Status,
      Kind: 'throttled',
      HealthStatus: 'Throttled',
      RetryAfterSeconds: retryAfterSeconds,
    });
  }

  if (params.Status === 401) {
    return new GoogleChatApiError({
      Message:
        'Your Google OAuth session expired or was revoked. Reconnect your Google Workspace account in Connected Accounts to resume Google Chat.',
      StatusCode: 401,
      Kind: 'reauth_required',
      HealthStatus: 'Reauth Required',
    });
  }

  const isMissingScope =
    reasons.has('ACCESS_TOKEN_SCOPE_INSUFFICIENT') ||
    lower.includes('insufficient authentication scopes') ||
    lower.includes('insufficient permission') ||
    lower.includes('insufficientpermissions');
  if (params.Status === 403 && isMissingScope) {
    return new GoogleChatApiError({
      Message:
        `Google Chat requires additional Google Workspace OAuth permissions (${requiredScopes.join(', ')}). ` +
        `Click Reconnect in Connected Accounts & Channels and grant the Google Chat permissions. Gmail is unaffected.`,
      StatusCode: 403,
      Kind: 'missing_scopes',
      HealthStatus: 'Reauth Required',
      MissingScopes: requiredScopes,
    });
  }

  const isApiDisabled =
    reasons.has('SERVICE_DISABLED') ||
    lower.includes('chat.googleapis.com has not been used') ||
    lower.includes('google chat api has not been used') ||
    lower.includes('accessnotconfigured') ||
    lower.includes('google chat app not found') ||
    lower.includes('chat app is not configured');
  if ((params.Status === 403 || params.Status === 404) && isApiDisabled) {
    return new GoogleChatApiError({
      Message:
        'Google Chat API is not enabled for this organization\'s Google Cloud project. ' +
        'Ask your Google Workspace administrator to enable the Google Chat API and configure the Chat app in Google Cloud Console.',
      StatusCode: params.Status,
      Kind: 'api_not_enabled',
      HealthStatus: 'Disconnected',
    });
  }

  const isWorkspacePhrase =
    lower.includes('requires a google workspace') ||
    lower.includes('only available to google workspace') ||
    lower.includes('google workspace account') ||
    lower.includes('google workspace user') ||
    lower.includes('google workspace organization') ||
    lower.includes('consumer account') ||
    lower.includes('not available for your account');
  const isWorkspaceAccountRequired =
    isWorkspacePhrase ||
    (reasons.has('FAILED_PRECONDITION') &&
      (lower.includes('workspace') || lower.includes('consumer') || IsConsumerGoogleAccountEmail(params.AccountEmail))) ||
    (params.Status === 403 && IsConsumerGoogleAccountEmail(params.AccountEmail));
  if ((params.Status === 400 || params.Status === 403) && isWorkspaceAccountRequired) {
    return new GoogleChatApiError({
      Message:
        'Google Chat requires a Google Workspace organization account with the Google Chat API enabled. ' +
        'Personal @gmail.com accounts are not supported by the Google Chat API — Gmail remains unaffected.',
      StatusCode: params.Status,
      Kind: 'workspace_required',
      HealthStatus: 'Disconnected',
    });
  }

  if (params.Status === 403) {
    return new GoogleChatApiError({
      Message: `Google Chat permission denied (${params.Operation}): ${rawMessage}`,
      StatusCode: 403,
      Kind: 'permission_denied',
      HealthStatus: 'Disconnected',
    });
  }

  if (params.Status === 404) {
    return new GoogleChatApiError({
      Message: `Google Chat resource not found (${params.Operation}): ${rawMessage}`,
      StatusCode: 404,
      Kind: 'not_found',
      HealthStatus: 'Disconnected',
    });
  }

  if (params.Status >= 500) {
    return new GoogleChatApiError({
      Message: `Google Chat temporary service error (${params.Operation}, HTTP ${params.Status}): ${rawMessage}`,
      StatusCode: params.Status,
      Kind: 'transient',
      HealthStatus: 'Disconnected',
    });
  }

  return new GoogleChatApiError({
    Message: `Google Chat ${params.Operation} failed (HTTP ${params.Status}): ${rawMessage}`,
    StatusCode: params.Status,
    Kind: 'unknown',
    HealthStatus: 'Disconnected',
  });
}

async function fetchGoogleChatJson<T>(params: {
  Url: string;
  Method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  AccessToken: string;
  Operation: string;
  Body?: unknown;
  AbortSignal?: AbortSignal;
  AccountEmail?: string | null;
  RequiredScopes?: ReadonlyArray<string>;
}): Promise<T> {
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), GOOGLE_CHAT_FETCH_TIMEOUT_MS);
  const onParentAbort = (): void => controller.abort();
  if (params.AbortSignal) {
    if (params.AbortSignal.aborted) {
      clearTimeout(timeoutHandle);
      throw new InboxChannelError('Google Chat request aborted.', 'Disconnected', 'Unknown');
    }
    params.AbortSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  try {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${params.AccessToken}`,
      Accept: 'application/json',
    };
    const init: RequestInit = {
      method: params.Method,
      headers,
      signal: controller.signal,
    };
    if (params.Body !== undefined) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      init.body = JSON.stringify(params.Body);
    }

    const res = await fetch(params.Url, init);
    const rawText = await res.text().catch(() => '');
    let parsed: unknown = {};
    if (rawText.trim()) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = {};
      }
    }

    if (!res.ok) {
      const envelope =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as GoogleChatWireErrorEnvelope)
          : null;
      throw ClassifyGoogleChatApiError({
        Status: res.status,
        Operation: params.Operation,
        Envelope: envelope,
        RawBody: rawText,
        RetryAfterHeader: res.headers.get('retry-after'),
        AccountEmail: params.AccountEmail,
        RequiredScopes: params.RequiredScopes,
      });
    }

    return parsed as T;
  } catch (err) {
    if (err instanceof InboxChannelError) {
      throw err;
    }
    const isAbortOrTimeout =
      err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
    if (isAbortOrTimeout) {
      throw new InboxChannelError(
        `Google Chat ${params.Operation} timed out or was aborted.`,
        'Disconnected',
        'Unknown',
      );
    }
    throw err;
  } finally {
    clearTimeout(timeoutHandle);
    params.AbortSignal?.removeEventListener('abort', onParentAbort);
  }
}

/** List all Google Chat Spaces, Group Chats, and Direct Messages accessible to the user. */
export async function ListGoogleChatSpaces(
  accessToken: string,
  options?: { AbortSignal?: AbortSignal; AccountEmail?: string | null },
): Promise<GoogleChatSpace[]> {
  const spaces: GoogleChatSpace[] = [];
  const seenIds = new Set<string>();
  let pageToken: string | undefined;

  for (let page = 0; page < GOOGLE_CHAT_MAX_SPACES_PAGES; page++) {
    if (options?.AbortSignal?.aborted) break;
    const qs = new URLSearchParams({ pageSize: String(GOOGLE_CHAT_PAGE_SIZE) });
    if (pageToken) qs.set('pageToken', pageToken);
    const data = await fetchGoogleChatJson<GoogleChatWireSpacesListResponse>({
      Url: `${GOOGLE_CHAT_API_BASE_URL}/spaces?${qs.toString()}`,
      Method: 'GET',
      AccessToken: accessToken,
      Operation: 'spaces.list',
      AbortSignal: options?.AbortSignal,
      AccountEmail: options?.AccountEmail,
      RequiredScopes: GOOGLE_CHAT_READ_SCOPES,
    });
    for (const raw of data.spaces ?? []) {
      const mapped = mapWireSpace(raw);
      if (mapped && !seenIds.has(mapped.SpaceID)) {
        seenIds.add(mapped.SpaceID);
        spaces.push(mapped);
      }
    }
    const next = data.nextPageToken?.trim();
    if (!next) {
      pageToken = undefined;
      break;
    }
    pageToken = next;
  }

  if (pageToken && !options?.AbortSignal?.aborted) {
    LogError(
      `[GoogleChatApiClient] spaces.list reached pagination cap (${GOOGLE_CHAT_MAX_SPACES_PAGES} pages, ${spaces.length} spaces); remaining spaces were not enumerated.`,
    );
  }

  return spaces;
}

/** Fetch metadata for a single Google Chat space via `spaces.get`. */
export async function GetGoogleChatSpace(
  accessToken: string,
  spaceId: string,
  options?: { AbortSignal?: AbortSignal; AccountEmail?: string | null },
): Promise<GoogleChatSpace | null> {
  const cleanId = ExtractGoogleChatSpaceId(spaceId);
  if (!cleanId) return null;
  const raw = await fetchGoogleChatJson<GoogleChatWireSpace>({
    Url: `${GOOGLE_CHAT_API_BASE_URL}/spaces/${encodeURIComponent(cleanId)}`,
    Method: 'GET',
    AccessToken: accessToken,
    Operation: 'spaces.get',
    AbortSignal: options?.AbortSignal,
    AccountEmail: options?.AccountEmail,
    RequiredScopes: GOOGLE_CHAT_READ_SCOPES,
  });
  return mapWireSpace(raw);
}

/**
 * List members of a Google Chat space via `spaces.members.list`.
 * Preserves `DomainID` for cross-domain DLP classification and reports `MissingMembershipScope`,
 * `Truncated`, and `Failed` explicitly so outbound audience checks never fail open.
 */
export async function ListGoogleChatSpaceMembers(
  accessToken: string,
  spaceId: string,
  options?: { AbortSignal?: AbortSignal; AccountEmail?: string | null },
): Promise<GoogleChatSpaceMembersResult> {
  const cleanId = ExtractGoogleChatSpaceId(spaceId);
  if (!cleanId) return { Members: [], MissingMembershipScope: false, Truncated: false, Failed: false };

  const members: GoogleChatMemberIdentity[] = [];
  const seen = new Set<string>();
  let pageToken: string | undefined;

  for (let page = 0; page < GOOGLE_CHAT_MAX_MEMBER_PAGES; page++) {
    if (options?.AbortSignal?.aborted) {
      return { Members: members, MissingMembershipScope: false, Truncated: true, Failed: false };
    }
    const qs = new URLSearchParams({ pageSize: String(GOOGLE_CHAT_PAGE_SIZE) });
    if (pageToken) qs.set('pageToken', pageToken);
    try {
      const data = await fetchGoogleChatJson<GoogleChatWireMembershipsListResponse>({
        Url: `${GOOGLE_CHAT_API_BASE_URL}/spaces/${encodeURIComponent(cleanId)}/members?${qs.toString()}`,
        Method: 'GET',
        AccessToken: accessToken,
        Operation: 'spaces.members.list',
        AbortSignal: options?.AbortSignal,
        AccountEmail: options?.AccountEmail,
        RequiredScopes: [GOOGLE_CHAT_MEMBERSHIPS_SCOPE],
      });
      for (const m of data.memberships ?? []) {
        const userId = m.member?.name?.trim() || '';
        if (!userId || seen.has(userId.toLowerCase())) continue;
        seen.add(userId.toLowerCase());
        members.push({
          UserID: userId,
          DisplayName: m.member?.displayName?.trim() || null,
          Email: null,
          DomainID: m.member?.domainId?.trim() || null,
          AvatarUrl: null,
          IsBot: (m.member?.type ?? '').trim().toUpperCase() === 'BOT',
        });
      }
      const next = data.nextPageToken?.trim();
      if (!next) {
        pageToken = undefined;
        break;
      }
      pageToken = next;
    } catch (err) {
      if (err instanceof GoogleChatApiError && err.Kind === 'missing_scopes') {
        return { Members: [], MissingMembershipScope: true, Truncated: false, Failed: false };
      }
      LogError(
        `[GoogleChatApiClient] Non-fatal spaces.members.list failure for '${cleanId}': ${err instanceof Error ? err.message : String(err)}`,
      );
      return { Members: members, MissingMembershipScope: false, Truncated: true, Failed: true };
    }
  }

  return {
    Members: members,
    MissingMembershipScope: false,
    Truncated: Boolean(pageToken),
    Failed: false,
  };
}

/** Fetch chronological messages belonging to a single Google Chat thread (`filter=thread.name=...`). */
export async function ListGoogleChatThreadMessages(
  accessToken: string,
  spaceId: string,
  threadId: string,
  options?: { AbortSignal?: AbortSignal; AccountEmail?: string | null },
): Promise<GoogleChatMessage[]> {
  const cleanSpace = ExtractGoogleChatSpaceId(spaceId);
  const cleanThread = ExtractGoogleChatThreadId(threadId);
  if (!cleanSpace || !cleanThread) return [];

  const messages: GoogleChatMessage[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < GOOGLE_CHAT_MAX_THREAD_BACKFILL_PAGES; page++) {
    if (options?.AbortSignal?.aborted) break;
    const qs = new URLSearchParams({
      pageSize: String(GOOGLE_CHAT_PAGE_SIZE),
      orderBy: 'createTime asc',
      filter: `thread.name = "spaces/${cleanSpace}/threads/${cleanThread}"`,
    });
    if (pageToken) qs.set('pageToken', pageToken);
    const data = await fetchGoogleChatJson<GoogleChatWireMessagesListResponse>({
      Url: `${GOOGLE_CHAT_API_BASE_URL}/spaces/${encodeURIComponent(cleanSpace)}/messages?${qs.toString()}`,
      Method: 'GET',
      AccessToken: accessToken,
      Operation: 'spaces.messages.list',
      AbortSignal: options?.AbortSignal,
      AccountEmail: options?.AccountEmail,
      RequiredScopes: GOOGLE_CHAT_READ_SCOPES,
    });
    for (const raw of data.messages ?? []) {
      const mapped = mapWireMessage(raw, cleanSpace);
      if (mapped && !mapped.IsDeleted) {
        messages.push(mapped);
      }
    }
    const next = data.nextPageToken?.trim();
    if (!next) break;
    pageToken = next;
  }

  return messages;
}

/** Fetch paginated messages from a Google Chat space ordered chronologically (`createTime asc`). */
export async function ListGoogleChatMessages(
  accessToken: string,
  spaceId: string,
  options: {
    SinceIso?: string | null;
    InitialPageToken?: string | null;
    AbortSignal?: AbortSignal;
    AccountEmail?: string | null;
  },
): Promise<GoogleChatMessagesPageResult> {
  const cleanId = ExtractGoogleChatSpaceId(spaceId);
  if (!cleanId) return { Messages: [], NextPageToken: null, Aborted: false };

  const messages: GoogleChatMessage[] = [];
  let pageToken: string | null = options.InitialPageToken?.trim() || null;

  for (let page = 0; page < GOOGLE_CHAT_MAX_MESSAGE_PAGES_PER_SWEEP; page++) {
    if (options.AbortSignal?.aborted) {
      return { Messages: messages, NextPageToken: pageToken, Aborted: true };
    }
    const qs = new URLSearchParams({
      pageSize: String(GOOGLE_CHAT_PAGE_SIZE),
      orderBy: 'createTime asc',
    });
    if (options.SinceIso?.trim()) {
      qs.set('filter', `createTime > "${options.SinceIso.trim()}"`);
    }
    if (pageToken) {
      qs.set('pageToken', pageToken);
    }

    const data = await fetchGoogleChatJson<GoogleChatWireMessagesListResponse>({
      Url: `${GOOGLE_CHAT_API_BASE_URL}/spaces/${encodeURIComponent(cleanId)}/messages?${qs.toString()}`,
      Method: 'GET',
      AccessToken: accessToken,
      Operation: 'spaces.messages.list',
      AbortSignal: options.AbortSignal,
      AccountEmail: options.AccountEmail,
      RequiredScopes: GOOGLE_CHAT_READ_SCOPES,
    });

    for (const raw of data.messages ?? []) {
      const mapped = mapWireMessage(raw, cleanId);
      if (mapped && !mapped.IsDeleted) {
        messages.push(mapped);
      }
    }

    const next = data.nextPageToken?.trim() || null;
    pageToken = next;
    if (!next) break;
  }

  return { Messages: messages, NextPageToken: pageToken, Aborted: false };
}

/** Post a new message or threaded reply to a Google Chat Space, Group Chat, or DM. */
export async function CreateGoogleChatMessage(
  accessToken: string,
  spaceId: string,
  payload: {
    Text: string;
    ThreadID?: string | null;
    RequestID?: string | null;
    AbortSignal?: AbortSignal;
    AccountEmail?: string | null;
  },
): Promise<GoogleChatMessage> {
  const cleanSpaceId = ExtractGoogleChatSpaceId(spaceId);
  if (!cleanSpaceId) {
    throw new InboxChannelError('Invalid Google Chat space ID.', 'Healthy', 'Definite');
  }
  const rawThreadId = payload.ThreadID?.trim() || '';
  let cleanThreadId: string | null = null;
  if (rawThreadId) {
    cleanThreadId = ExtractGoogleChatThreadId(rawThreadId, cleanSpaceId);
    if (!cleanThreadId) {
      throw new InboxChannelError('Invalid Google Chat thread ID.', 'Healthy', 'Definite');
    }
  }
  const qs = new URLSearchParams();
  const body: Record<string, unknown> = { text: payload.Text };
  if (cleanThreadId) {
    qs.set('messageReplyOption', 'REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD');
    body['thread'] = { name: `spaces/${cleanSpaceId}/threads/${cleanThreadId}` };
  }
  const rawReqId = payload.RequestID?.trim() || '';
  if (rawReqId) {
    const safeReqId = rawReqId.replace(/[^A-Za-z0-9._-]/g, '').slice(0, GOOGLE_CHAT_MAX_REQUEST_ID_LENGTH);
    if (safeReqId) {
      qs.set('requestId', safeReqId);
    }
  }
  const querySuffix = qs.toString() ? `?${qs.toString()}` : '';
  const raw = await fetchGoogleChatJson<GoogleChatWireMessage>({
    Url: `${GOOGLE_CHAT_API_BASE_URL}/spaces/${encodeURIComponent(cleanSpaceId)}/messages${querySuffix}`,
    Method: 'POST',
    AccessToken: accessToken,
    Operation: 'spaces.messages.create',
    Body: body,
    AbortSignal: payload.AbortSignal,
    AccountEmail: payload.AccountEmail,
    RequiredScopes: GOOGLE_CHAT_SEND_SCOPES,
  });

  const mapped = mapWireMessage(raw, cleanSpaceId);
  if (!mapped) {
    throw new InboxChannelError('Google Chat spaces.messages.create returned an invalid message response.', 'Disconnected', 'Unknown');
  }
  return mapped;
}

/** Add a Unicode emoji reaction to a Google Chat message via `spaces.messages.reactions.create`. */
export async function CreateGoogleChatReaction(
  accessToken: string,
  spaceId: string,
  messageId: string,
  unicodeEmoji: string,
  options?: { AbortSignal?: AbortSignal; AccountEmail?: string | null },
): Promise<GoogleChatDetailedReaction> {
  const cleanSpace = ExtractGoogleChatSpaceId(spaceId);
  const cleanMsg = ExtractGoogleChatMessageId(messageId);
  if (!cleanSpace || !cleanMsg || !IsSafeGoogleChatSegment(cleanMsg)) {
    throw new InboxChannelError('Invalid Google Chat message target for reaction.', 'Healthy', 'Definite');
  }
  const raw = await fetchGoogleChatJson<GoogleChatWireReaction>({
    Url: `${GOOGLE_CHAT_API_BASE_URL}/spaces/${encodeURIComponent(cleanSpace)}/messages/${encodeURIComponent(cleanMsg)}/reactions`,
    Method: 'POST',
    AccessToken: accessToken,
    Operation: 'spaces.messages.reactions.create',
    Body: { emoji: { unicode: unicodeEmoji } },
    AbortSignal: options?.AbortSignal,
    AccountEmail: options?.AccountEmail,
    RequiredScopes: [GOOGLE_CHAT_REACTIONS_SCOPE],
  });
  return {
    ResourceName: raw.name?.trim() || '',
    Emoji: raw.emoji?.unicode?.trim() || unicodeEmoji,
    UserID: raw.user?.name?.trim() || null,
    DisplayName: raw.user?.displayName?.trim() || null,
  };
}

/** List reactions on a Google Chat message (optionally filtered by Unicode emoji and/or user resource name). */
export async function ListGoogleChatReactions(
  accessToken: string,
  spaceId: string,
  messageId: string,
  options?: {
    UnicodeEmoji?: string | null;
    UserID?: string | null;
    AbortSignal?: AbortSignal;
    AccountEmail?: string | null;
  },
): Promise<GoogleChatReactionsListResult> {
  const cleanSpace = ExtractGoogleChatSpaceId(spaceId);
  const cleanMsg = ExtractGoogleChatMessageId(messageId);
  if (!cleanSpace || !cleanMsg) return { Reactions: [], Truncated: false };

  const out: GoogleChatDetailedReaction[] = [];
  let pageToken: string | undefined;

  const filterParts: string[] = [];
  if (options?.UnicodeEmoji?.trim()) {
    const escaped = options.UnicodeEmoji.trim().replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    filterParts.push(`emoji.unicode = "${escaped}"`);
  }
  if (options?.UserID?.trim()) {
    const rawUser = options.UserID.trim();
    const userSegment = rawUser.startsWith('users/') ? rawUser.slice('users/'.length) : rawUser;
    if (IsSafeGoogleChatSegment(userSegment)) {
      filterParts.push(`user.name = "users/${userSegment}"`);
    }
  }
  const combinedFilter = filterParts.join(' AND ');

  for (let page = 0; page < GOOGLE_CHAT_MAX_REACTION_PAGES; page++) {
    if (options?.AbortSignal?.aborted) {
      return { Reactions: out, Truncated: true };
    }
    const qs = new URLSearchParams({ pageSize: String(GOOGLE_CHAT_PAGE_SIZE) });
    if (combinedFilter) {
      qs.set('filter', combinedFilter);
    }
    if (pageToken) qs.set('pageToken', pageToken);
    const data = await fetchGoogleChatJson<GoogleChatWireReactionsListResponse>({
      Url: `${GOOGLE_CHAT_API_BASE_URL}/spaces/${encodeURIComponent(cleanSpace)}/messages/${encodeURIComponent(cleanMsg)}/reactions?${qs.toString()}`,
      Method: 'GET',
      AccessToken: accessToken,
      Operation: 'spaces.messages.reactions.list',
      AbortSignal: options?.AbortSignal,
      AccountEmail: options?.AccountEmail,
      RequiredScopes: [GOOGLE_CHAT_REACTIONS_SCOPE],
    });
    for (const r of data.reactions ?? []) {
      const resourceName = r.name?.trim();
      const emoji = r.emoji?.unicode?.trim();
      if (!resourceName || !emoji) continue;
      out.push({
        ResourceName: resourceName,
        Emoji: emoji,
        UserID: r.user?.name?.trim() || null,
        DisplayName: r.user?.displayName?.trim() || null,
      });
    }
    const next = data.nextPageToken?.trim();
    if (!next) {
      pageToken = undefined;
      break;
    }
    pageToken = next;
  }

  return { Reactions: out, Truncated: Boolean(pageToken) };
}

/** Delete a Google Chat reaction by its validated resource name (`spaces/.../messages/.../reactions/...`). */
export async function DeleteGoogleChatReaction(
  accessToken: string,
  reactionResourceName: string,
  options?: { AbortSignal?: AbortSignal; AccountEmail?: string | null },
): Promise<void> {
  if (!IsValidGoogleChatReactionResourceName(reactionResourceName)) {
    throw new InboxChannelError('Invalid Google Chat reaction resource name.', 'Healthy', 'Definite');
  }
  const encodedPath = reactionResourceName
    .trim()
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  await fetchGoogleChatJson<Record<string, unknown>>({
    Url: `${GOOGLE_CHAT_API_BASE_URL}/${encodedPath}`,
    Method: 'DELETE',
    AccessToken: accessToken,
    Operation: 'spaces.messages.reactions.delete',
    AbortSignal: options?.AbortSignal,
    AccountEmail: options?.AccountEmail,
    RequiredScopes: [GOOGLE_CHAT_REACTIONS_SCOPE],
  });
}

function mapWireReadState(raw: GoogleChatWireReadState, fallbackName: string): GoogleChatReadState {
  const lastReadRaw = typeof raw.lastReadTime === 'string' ? raw.lastReadTime.trim() : '';
  const validLastRead = lastReadRaw && Number.isFinite(Date.parse(lastReadRaw)) ? lastReadRaw : null;
  return {
    Name: raw.name?.trim() || fallbackName,
    LastReadTime: validLastRead,
  };
}

/**
 * Fetch the authenticated user's read state for a Google Chat space via
 * `GET https://chat.googleapis.com/v1/users/me/spaces/{space}/spaceReadState`.
 * Returns `null` on HTTP 404 (user has not yet read the space); throws {@link GoogleChatApiError} on 403/401.
 */
export async function GetGoogleChatSpaceReadState(
  accessToken: string,
  spaceId: string,
  options?: { AbortSignal?: AbortSignal; AccountEmail?: string | null },
): Promise<GoogleChatReadState | null> {
  const cleanSpace = ExtractGoogleChatSpaceId(spaceId);
  if (!cleanSpace) return null;
  try {
    const raw = await fetchGoogleChatJson<GoogleChatWireReadState>({
      Url: `${GOOGLE_CHAT_API_BASE_URL}/users/me/spaces/${encodeURIComponent(cleanSpace)}/spaceReadState`,
      Method: 'GET',
      AccessToken: accessToken,
      Operation: 'users.spaces.getSpaceReadState',
      AbortSignal: options?.AbortSignal,
      AccountEmail: options?.AccountEmail,
      RequiredScopes: [GOOGLE_CHAT_READSTATE_READONLY_SCOPE],
    });
    return mapWireReadState(raw, `users/me/spaces/${cleanSpace}/spaceReadState`);
  } catch (err) {
    if (err instanceof GoogleChatApiError && err.StatusCode === 404) {
      return null;
    }
    throw err;
  }
}

/**
 * Fetch the authenticated user's read state for a specific Google Chat thread via
 * `GET https://chat.googleapis.com/v1/users/me/spaces/{space}/threads/{thread}/threadReadState`.
 * Returns `null` on HTTP 404 (no thread read state recorded yet); throws {@link GoogleChatApiError} on 403/401.
 */
export async function GetGoogleChatThreadReadState(
  accessToken: string,
  spaceId: string,
  threadId: string,
  options?: { AbortSignal?: AbortSignal; AccountEmail?: string | null },
): Promise<GoogleChatReadState | null> {
  const cleanSpace = ExtractGoogleChatSpaceId(spaceId);
  const cleanThread = ExtractGoogleChatThreadId(threadId, cleanSpace);
  if (!cleanSpace || !cleanThread) return null;
  try {
    const raw = await fetchGoogleChatJson<GoogleChatWireReadState>({
      Url: `${GOOGLE_CHAT_API_BASE_URL}/users/me/spaces/${encodeURIComponent(cleanSpace)}/threads/${encodeURIComponent(cleanThread)}/threadReadState`,
      Method: 'GET',
      AccessToken: accessToken,
      Operation: 'users.spaces.threads.getThreadReadState',
      AbortSignal: options?.AbortSignal,
      AccountEmail: options?.AccountEmail,
      RequiredScopes: [GOOGLE_CHAT_READSTATE_READONLY_SCOPE],
    });
    return mapWireReadState(raw, `users/me/spaces/${cleanSpace}/threads/${cleanThread}/threadReadState`);
  } catch (err) {
    if (err instanceof GoogleChatApiError && err.StatusCode === 404) {
      return null;
    }
    throw err;
  }
}

/**
 * Update the authenticated user's read watermark for a Google Chat space via
 * `PATCH https://chat.googleapis.com/v1/users/me/spaces/{space}/spaceReadState?updateMask=lastReadTime`.
 */
export async function UpdateGoogleChatSpaceReadState(
  accessToken: string,
  spaceId: string,
  lastReadTimeIso: string,
  options?: { AbortSignal?: AbortSignal; AccountEmail?: string | null },
): Promise<GoogleChatReadState> {
  const cleanSpace = ExtractGoogleChatSpaceId(spaceId);
  if (!cleanSpace) {
    throw new InboxChannelError('Invalid Google Chat space ID for spaceReadState update.', 'Healthy', 'Definite');
  }
  const raw = await fetchGoogleChatJson<GoogleChatWireReadState>({
    Url: `${GOOGLE_CHAT_API_BASE_URL}/users/me/spaces/${encodeURIComponent(cleanSpace)}/spaceReadState?updateMask=lastReadTime`,
    Method: 'PATCH',
    AccessToken: accessToken,
    Operation: 'users.spaces.updateSpaceReadState',
    Body: { lastReadTime: lastReadTimeIso },
    AbortSignal: options?.AbortSignal,
    AccountEmail: options?.AccountEmail,
    RequiredScopes: [GOOGLE_CHAT_READSTATE_SCOPE],
  });
  return mapWireReadState(raw, `users/me/spaces/${cleanSpace}/spaceReadState`);
}

/**
 * Update the authenticated user's read watermark for a Google Chat thread via
 * `PATCH https://chat.googleapis.com/v1/users/me/spaces/{space}/threads/{thread}/threadReadState?updateMask=lastReadTime`.
 */
export async function UpdateGoogleChatThreadReadState(
  accessToken: string,
  spaceId: string,
  threadId: string,
  lastReadTimeIso: string,
  options?: { AbortSignal?: AbortSignal; AccountEmail?: string | null },
): Promise<GoogleChatReadState> {
  const cleanSpace = ExtractGoogleChatSpaceId(spaceId);
  const cleanThread = ExtractGoogleChatThreadId(threadId, cleanSpace);
  if (!cleanSpace || !cleanThread) {
    throw new InboxChannelError('Invalid Google Chat space/thread ID for threadReadState update.', 'Healthy', 'Definite');
  }
  const raw = await fetchGoogleChatJson<GoogleChatWireReadState>({
    Url: `${GOOGLE_CHAT_API_BASE_URL}/users/me/spaces/${encodeURIComponent(cleanSpace)}/threads/${encodeURIComponent(cleanThread)}/threadReadState?updateMask=lastReadTime`,
    Method: 'PATCH',
    AccessToken: accessToken,
    Operation: 'users.spaces.threads.updateThreadReadState',
    Body: { lastReadTime: lastReadTimeIso },
    AbortSignal: options?.AbortSignal,
    AccountEmail: options?.AccountEmail,
    RequiredScopes: [GOOGLE_CHAT_READSTATE_SCOPE],
  });
  return mapWireReadState(raw, `users/me/spaces/${cleanSpace}/threads/${cleanThread}/threadReadState`);
}
