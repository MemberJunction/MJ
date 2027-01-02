import {
  EscapeSQLString,
  MJLruCache,
  RegisterClass,
  UserScopedCacheKey,
  UUIDsEqual,
} from '@memberjunction/global';
import {
  LogError,
  RunView,
  WellKnownUserSource,
} from '@memberjunction/core';
import type { MJInboxMessageEntity } from '@memberjunction/core-entities';
import {
  EscapeInboxHtml,
  HasVisibleHtmlContent,
  NormalizeOutboundInboxHtml,
  ParseChannelSubscriptionFromSyncPolicy,
  RenderInboxMarkdownToSafeHtml,
  SanitizeInboxChannelHtml,
  ShouldIncludeChannel,
  StripTeamsAttachmentPlaceholders,
  StripTeamsHostedContentImages,
  TEAMS_QUICK_REACTIONS,
  UNSUPPORTED_REACTION_CAPABILITIES,
  ValidateReactionAgainstCapabilities,
  ValidateSafeHttpsUrl,
  type ChannelSubscriptionConfig,
  type InboxChannelType,
  type InboxDiscoverableChannelModel,
  type InboxReactionCapabilities,
} from '@memberjunction/inbox-core';
import {
  ComputeAudienceHash,
  VerifyAudienceHash,
  type InboxRecipient,
} from '../crypto/inbox-crypto.js';
import { SanitizeInboxSyncErrorMessage } from '../engine/inbox-background-sync-policy.js';
import {
  AudienceAwareChannelProviderBase,
  BaseInboxChannelProvider,
  BuildTeamsChatParticipants,
  ClassifyTeamsGraphError,
  ClassifyTeamsMemberIsExternal,
  ExtractTeamsAttachmentFallbackText,
  ExtractTeamsImageAltFallback,
  GRAPH_V1_BASE_URL,
  InboxAudienceMismatchError,
  InboxChannelError,
  ParseRetryAfterSeconds,
  ParseTeamsGraphAttachments,
  ParseTeamsGraphReactions,
  ReplaceEmptyTeamsEmojiTags,
  ResolveEffectiveSyncReceivedAfter,
  ResolveOutboundSenderDisplayName,
  ResolveTeamsDelegatedToken,
  ResolveTeamsGraphMeProfile,
  StripHtmlToPlainText,
  UpsertSyncedMessage,
  ValidateGraphTeamsChatMember,
  type GraphTeamsChatMember,
  type GraphTeamsChatMessage,
  type InboxChannelCapabilities,
  type InboxChannelProviderContext,
  type InboxChannelSyncResult,
  type InboxConversationAudienceInput,
  type InboxConversationAudienceResult,
  type InboxDiscoverableChannelsProviderResult,
  type InboxDispatchInput,
  type InboxDispatchReceipt,
  type InboxMessageReactionInput,
  type InboxOutboundValidationInput,
  type InboxOutboundValidationResult,
  type InboxReplyAudience,
  type InboxThreadParticipantRecord,
  type InboxToggleReactionResult,
} from './base-channel-provider.js';

/** Prefix for Microsoft Teams channel thread provider IDs (`teams-channel-<teamId>::<channelId>::<rootMsgId>`). */
export const TEAMS_CHANNEL_THREAD_PREFIX = 'teams-channel-';

/** Delegated Microsoft Graph scopes required for reading Teams channels and messages. */
export const REQUIRED_TEAMS_CHANNEL_READ_SCOPES: ReadonlyArray<string> = [
  'Team.ReadBasic.All',
  'Channel.ReadBasic.All',
  'ChannelMessage.Read.All',
];

/** Delegated Graph scopes that satisfy reading Teams channel messages (exact or broader group scopes). */
const CHANNEL_MESSAGE_READ_EQUIVALENT_SCOPES: ReadonlySet<string> = new Set([
  'channelmessage.read.all',
  'group.read.all',
  'group.readwrite.all',
]);

/** Delegated Microsoft Graph scope required for posting/replying to Teams channels. */
export const REQUIRED_TEAMS_CHANNEL_SEND_SCOPE = 'ChannelMessage.Send';

/** Delegated Microsoft Graph scope required to enumerate Teams channel member rosters. */
export const REQUIRED_TEAMS_CHANNEL_MEMBER_READ_SCOPE = 'ChannelMember.Read.All';

/** Prefix for deterministic channel-level fallback audience addresses (`teams-channel:<teamId>:<channelId>`). */
export const TEAMS_CHANNEL_AUDIENCE_ADDRESS_PREFIX = 'teams-channel:';

/** Internal error distinguishing HTTP 403 missing `ChannelMember.Read.All` on page 0 from other Graph failures. */
class TeamsChannelMembersForbiddenError extends Error {
  public readonly StatusCode = 403;
  constructor(message: string) {
    super(message);
    this.name = 'TeamsChannelMembersForbiddenError';
  }
}

/** Build the deterministic channel-level fallback audience address for a Teams channel. */
export function BuildTeamsChannelAudienceAddress(teamId: string, channelId: string): string {
  return `${TEAMS_CHANNEL_AUDIENCE_ADDRESS_PREFIX}${teamId.trim()}:${channelId.trim()}`;
}

function buildMissingChannelMemberReadScopeError(): string {
  return (
    `Microsoft Teams channel membership verification requires the delegated '${REQUIRED_TEAMS_CHANNEL_MEMBER_READ_SCOPE}' permission ` +
    `to enforce your organization's outbound recipient policy. Ask your administrator to grant '${REQUIRED_TEAMS_CHANNEL_MEMBER_READ_SCOPE}' ` +
    `consent and reconnect in My Connected Accounts (HTTP 403).`
  );
}

/** Strict single-segment allowlist preventing path traversal or query injection in Graph URLs. */
const SAFE_TEAMS_SEGMENT_RE = /^[A-Za-z0-9._:@-]+$/;

/** Bounds Graph `/me/joinedTeams` pagination per discovery or sync pass. */
const MAX_JOINED_TEAMS_PAGES = 20; // covers up to 2,000 teams per user while preventing runaway loops

/** Bounds Graph `/teams/{id}/channels` pagination per team. */
const MAX_CHANNELS_PER_TEAM_PAGES = 20; // covers up to 2,000 channels per team

/** Concurrent team channel-list requests during discovery to avoid Graph throttling. */
const TEAM_DISCOVERY_CONCURRENCY = 4; // stays well beneath Microsoft Graph per-app/per-user throttle limits

/** Bounds Graph `/messages/delta` pages walked per channel per sync sweep. */
const MAX_CHANNEL_DELTA_PAGES = 10; // caps per-channel Graph roundtrips per sweep while persisting nextLink continuation

/** Bounds Graph `/messages/{id}/replies` pages walked per root thread. */
const MAX_CHANNEL_REPLY_PAGES = 10; // caps deep thread reply pagination per sweep

/** Bounds Graph `/teams/{id}/channels/{id}/members` continuation pages. */
const MAX_CHANNEL_MEMBER_PAGES = 50; // caps channel membership paging for large org-wide teams

/** Graph `$top` page size for channel messages and replies. */
const TEAMS_CHANNEL_MESSAGES_TOP = 50; // Graph v1.0 maximum page size for channel messages

/** HTTP request timeout in milliseconds for Microsoft Graph channel calls. */
const TEAMS_CHANNEL_FETCH_TIMEOUT_MS = 20_000; // prevents hung Graph requests from exhausting sync leases

/** TTL in milliseconds for per-user joined-teams/channels discovery cache during background sweeps. */
const TEAMS_DISCOVERY_CACHE_TTL_MS = 5 * 60 * 1000; // 5-minute TTL reduces repeated /joinedTeams + /channels Graph calls

/** Maximum per-user account entries stored in the in-memory Teams discovery cache. */
const TEAMS_DISCOVERY_CACHE_MAX_ENTRIES = 200; // caps memory footprint across multi-tenant server instances

/** Maximum recently active root thread IDs retained per channel in the sync cursor for reply polling. */
const MAX_TRACKED_ACTIVE_ROOTS_PER_CHANNEL = 30; // bounds persisted cursor JSON size while tracking active discussions

/** Maximum previously tracked root threads polled for new replies per channel per sweep. */
const MAX_ACTIVE_ROOTS_POLLED_PER_SWEEP = 10; // bounds per-sweep /replies Graph calls for older active threads

/** Rolling window in days during which a tracked channel root thread is polled for new replies. */
const ACTIVE_THREAD_REPLY_POLL_WINDOW_DAYS = 14; // catches replies to active threads from the past two weeks

/** Milliseconds in one day for active-thread reply-poll expiration math. */
const MS_PER_DAY = 24 * 60 * 60 * 1000; // converts day windows to milliseconds

/** Maximum root modification timestamps cached per channel to skip redundant /replies calls. */
const MAX_ROOT_MODIFIED_ENTRIES_PER_CHANNEL = 200; // caps cursor JSON size for unchanged-root detection

const teamsDiscoveryCache = new MJLruCache<string, InboxDiscoverableChannelModel[]>({
  maxSize: TEAMS_DISCOVERY_CACHE_MAX_ENTRIES,
  ttlMs: TEAMS_DISCOVERY_CACHE_TTL_MS,
});

/** Clear the in-memory per-user Teams channel discovery cache (used by tests and reconnect flows). */
export function ClearTeamsChannelsDiscoveryCache(): void {
  teamsDiscoveryCache.Clear();
}

interface GraphJoinedTeam {
  id?: string;
  displayName?: string | null;
  description?: string | null;
  isArchived?: boolean;
}

interface GraphTeamChannel {
  id?: string;
  displayName?: string | null;
  description?: string | null;
  membershipType?: 'standard' | 'private' | 'shared' | 'unknownFutureValue' | string | null;
  webUrl?: string | null;
}

interface GraphChannelMessage extends GraphTeamsChatMessage {
  replyToId?: string | null;
  lastModifiedDateTime?: string | null;
  webUrl?: string | null;
  mentions?: Array<{
    id?: number;
    mentionText?: string | null;
    mentioned?: {
      user?: { id?: string | null; displayName?: string | null; userIdentityType?: string | null } | null;
    } | null;
  }> | null;
}

interface GraphPagedPayload<T> {
  value?: T[];
  '@odata.nextLink'?: unknown;
  '@odata.deltaLink'?: unknown;
}

interface PersistedTeamsChannelCursor {
  syncedAt?: string;
  channelDeltaLinks?: Record<string, string>;
  channelNextLinks?: Record<string, string>;
  channelBackfillFloorMs?: Record<string, number>;
  channelBaselineMs?: Record<string, number>;
  channelActiveRoots?: Record<string, Record<string, string>>;
  channelActiveRootPollOffset?: Record<string, number>;
  channelRootModified?: Record<string, Record<string, string>>;
  nextChannelStartIndex?: number;
}

/** Input for resolving Teams channel message read state without Graph per-user read viewpoints. */
export interface TeamsChannelMessageReadStateInput {
  IsSelf: boolean;
  CreatedMs: number;
  IsInitialChannelSync: boolean;
  IsHistoricalBackfill: boolean;
  ChannelBaselineMs: number | null;
  LatestSelfMessageMs: number | null;
}

/**
 * Determine whether a Microsoft Teams channel message should be marked read on sync.
 *
 * Microsoft Graph (v1.0 & beta) does not expose per-user `isRead` / `viewpoint` on channel
 * messages. To avoid flooding unread counts on initial channel subscription or historical
 * backfill (`Load older history (30d)`):
 * - Self-authored messages are always read.
 * - Messages created at or before a later self-authored reply in the same thread are read.
 * - Messages synced during initial channel sync, historical backfill, or created before the
 *   channel's established baseline sync timestamp are marked read.
 * - Only new post-baseline messages from others without a later self reply remain unread.
 */
export function ResolveTeamsChannelMessageReadState(
  input: TeamsChannelMessageReadStateInput,
): { IsRead: boolean; HasExplicitReadState: boolean } {
  if (input.IsSelf) {
    return { IsRead: true, HasExplicitReadState: true };
  }
  if (
    input.LatestSelfMessageMs !== null &&
    Number.isFinite(input.CreatedMs) &&
    input.CreatedMs <= input.LatestSelfMessageMs
  ) {
    return { IsRead: true, HasExplicitReadState: true };
  }
  const isBeforeBaseline =
    input.ChannelBaselineMs !== null &&
    Number.isFinite(input.ChannelBaselineMs) &&
    (!Number.isFinite(input.CreatedMs) || input.CreatedMs < input.ChannelBaselineMs);
  if (input.IsInitialChannelSync || isBeforeBaseline) {
    return { IsRead: true, HasExplicitReadState: false };
  }
  if (input.IsHistoricalBackfill && input.ChannelBaselineMs === null) {
    return { IsRead: true, HasExplicitReadState: false };
  }
  return { IsRead: false, HasExplicitReadState: false };
}

interface GraphFetchOutcome<T> {
  Ok: boolean;
  Status: number;
  Data?: T;
  ErrorBody?: string;
  RetryAfterSeconds?: number;
}

/** Validate that a Teams Graph path segment (teamId, channelId, messageId) is safe to interpolate. */
export function IsSafeTeamsChannelSegment(raw: string | null | undefined): boolean {
  const trimmed = (raw ?? '').trim();
  if (
    !trimmed ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\')
  ) {
    return false;
  }
  return SAFE_TEAMS_SEGMENT_RE.test(trimmed);
}

/** Build the canonical composite Teams channel ID (`<teamId>::<channelId>`). */
export function BuildTeamsChannelCompositeId(teamId: string, channelId: string): string {
  return `${teamId.trim()}::${channelId.trim()}`;
}

/** Parse a composite Teams channel ID (`<teamId>::<channelId>`), validating both path segments. */
export function ParseTeamsChannelCompositeId(
  compositeId: string | null | undefined,
): { TeamID: string; ChannelID: string } | null {
  const trimmed = (compositeId ?? '').trim();
  const sep = trimmed.indexOf('::');
  if (sep <= 0 || sep + 2 >= trimmed.length) {
    return null;
  }
  const teamId = trimmed.slice(0, sep).trim();
  const channelId = trimmed.slice(sep + 2).trim();
  if (!IsSafeTeamsChannelSegment(teamId) || !IsSafeTeamsChannelSegment(channelId)) {
    return null;
  }
  return { TeamID: teamId, ChannelID: channelId };
}

/** Build the 2-level Teams channel `ProviderThreadID` (`teams-channel-<teamId>::<channelId>::<rootMsgId>`). */
export function BuildTeamsChannelThreadProviderId(
  teamId: string,
  channelId: string,
  rootMessageId: string,
): string {
  return `${TEAMS_CHANNEL_THREAD_PREFIX}${teamId.trim()}::${channelId.trim()}::${rootMessageId.trim()}`;
}

/** Build the channel-level target ID (without a root message ID) for posting a new channel thread. */
export function BuildTeamsChannelTargetProviderId(teamId: string, channelId: string): string {
  return `${TEAMS_CHANNEL_THREAD_PREFIX}${teamId.trim()}::${channelId.trim()}`;
}

/** Parse a Teams channel `ProviderThreadID` into `{ TeamID, ChannelID, RootMessageID }` (null if invalid). */
export function ParseTeamsChannelThreadProviderId(
  providerThreadId: string | null | undefined,
): { TeamID: string; ChannelID: string; RootMessageID: string | null } | null {
  const trimmed = (providerThreadId ?? '').trim();
  if (!trimmed.startsWith(TEAMS_CHANNEL_THREAD_PREFIX)) {
    return null;
  }
  const rest = trimmed.slice(TEAMS_CHANNEL_THREAD_PREFIX.length);
  const parts = rest.split('::');
  if (parts.length !== 2 && parts.length !== 3) {
    return null;
  }
  const teamId = parts[0]?.trim() ?? '';
  const channelId = parts[1]?.trim() ?? '';
  const rootMessageId = parts.length === 3 ? (parts[2]?.trim() || null) : null;
  if (!IsSafeTeamsChannelSegment(teamId) || !IsSafeTeamsChannelSegment(channelId)) {
    return null;
  }
  if (rootMessageId !== null && !IsSafeTeamsChannelSegment(rootMessageId)) {
    return null;
  }
  return { TeamID: teamId, ChannelID: channelId, RootMessageID: rootMessageId };
}

/** Build a canonical Teams channel `ProviderMessageID`. */
export function BuildTeamsChannelMessageProviderId(
  teamId: string,
  channelId: string,
  rootMessageId: string,
  messageId: string,
): string {
  return `${TEAMS_CHANNEL_THREAD_PREFIX}${teamId.trim()}::${channelId.trim()}::${rootMessageId.trim()}::${messageId.trim()}`;
}

/** Parse a Teams channel `ProviderMessageID` into its 4 validated segments. */
export function ParseTeamsChannelMessageProviderId(
  providerMessageId: string | null | undefined,
): { TeamID: string; ChannelID: string; RootMessageID: string; MessageID: string } | null {
  const trimmed = (providerMessageId ?? '').trim();
  if (!trimmed.startsWith(TEAMS_CHANNEL_THREAD_PREFIX)) {
    return null;
  }
  const parts = trimmed.slice(TEAMS_CHANNEL_THREAD_PREFIX.length).split('::');
  if (parts.length !== 4) {
    return null;
  }
  const [teamId, channelId, rootMessageId, messageId] = parts.map((p) => p.trim());
  if (
    !IsSafeTeamsChannelSegment(teamId) ||
    !IsSafeTeamsChannelSegment(channelId) ||
    !IsSafeTeamsChannelSegment(rootMessageId) ||
    !IsSafeTeamsChannelSegment(messageId)
  ) {
    return null;
  }
  return { TeamID: teamId, ChannelID: channelId, RootMessageID: rootMessageId, MessageID: messageId };
}

/**
 * Inspect an Entra ID JWT's `scp` claim (when token is a standard 3-part JWT) and return any
 * required scopes that are missing (respecting broader Graph equivalents such as `Group.Read.All`
 * or `Group.ReadWrite.All` for `ChannelMessage.Read.All`). Returns `[]` for opaque/encrypted
 * tokens or tokens without a string `scp` claim so live Graph HTTP 403 detection remains authoritative.
 */
export function InspectEntraJwtMissingScopes(
  accessToken: string,
  requiredScopes: ReadonlyArray<string>,
): string[] {
  const parts = accessToken.split('.');
  if (parts.length !== 3 || !parts[1]) {
    return [];
  }
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const decoded = Buffer.from(padded, 'base64').toString('utf8');
    const payload: unknown = JSON.parse(decoded);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return [];
    }
    const scp = (payload as { scp?: unknown }).scp;
    if (typeof scp !== 'string' || !scp.trim()) {
      return [];
    }
    const granted = new Set(scp.trim().split(/\s+/).map((s) => s.toLowerCase()));
    const hasBroadGroupRead = granted.has('group.read.all') || granted.has('group.readwrite.all');
    return requiredScopes.filter((req) => {
      const lower = req.toLowerCase();
      if (granted.has(lower)) return false;
      if (lower === 'channelmessage.read.all') {
        for (const equiv of CHANNEL_MESSAGE_READ_EQUIVALENT_SCOPES) {
          if (granted.has(equiv)) return false;
        }
        return true;
      }
      if (
        (lower === 'team.readbasic.all' || lower === 'channel.readbasic.all') &&
        (hasBroadGroupRead ||
          granted.has('teamsettings.read.all') ||
          granted.has('teamsettings.readwrite.all') ||
          granted.has('channelsettings.read.all') ||
          granted.has('channelsettings.readwrite.all'))
      ) {
        return false;
      }
      return true;
    });
  } catch {
    return [];
  }
}

/** Validate that a Graph continuation link (`@odata.nextLink` / `@odata.deltaLink`) targets `https://graph.microsoft.com/v1.0/` with no explicit port. */
export function AssertTrustedTeamsGraphLink(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    if (/^https:\/\/[^/]+:\d+/i.test(trimmed)) {
      return null;
    }
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== 'https:' ||
      parsed.hostname.toLowerCase() !== 'graph.microsoft.com' ||
      parsed.port ||
      parsed.username ||
      parsed.password ||
      !parsed.pathname.startsWith('/v1.0/')
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function buildAdminConsentNotice(missingScopes: ReadonlyArray<string>): string {
  const scopeList =
    missingScopes.length > 0 ? missingScopes.join(', ') : REQUIRED_TEAMS_CHANNEL_READ_SCOPES.join(', ');
  const includesAdminConsentScope =
    missingScopes.length === 0 ||
    missingScopes.some((s) => s.toLowerCase() === 'channelmessage.read.all');
  if (includesAdminConsentScope) {
    return (
      `Microsoft Entra Tenant Admin Consent is required for Teams Channels permissions (${scopeList}). ` +
      `Ask your Microsoft 365 administrator to grant consent, then reconnect in My Connected Accounts. ` +
      `Teams Messages (1:1 & group chats) is unaffected.`
    );
  }
  return (
    `Microsoft Teams Channels requires delegated permissions (${scopeList}). ` +
    `Reconnect your Microsoft 365 account in My Connected Accounts (or ask your administrator if tenant consent is restricted). ` +
    `Teams Messages (1:1 & group chats) is unaffected.`
  );
}

function parsePersistedTeamsChannelCursor(
  cursorJson: string | null | undefined,
  forceFullSync: boolean,
): PersistedTeamsChannelCursor {
  const emptyCursor = (): PersistedTeamsChannelCursor => ({
    channelDeltaLinks: {},
    channelNextLinks: {},
    channelBackfillFloorMs: {},
    channelBaselineMs: {},
    channelActiveRoots: {},
    channelActiveRootPollOffset: {},
    channelRootModified: {},
  });
  if (!cursorJson || !cursorJson.trim()) {
    return emptyCursor();
  }
  try {
    const parsed: unknown = JSON.parse(cursorJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return emptyCursor();
    }
    const obj = parsed as Record<string, unknown>;
    const sanitizeNumberMap = (raw: unknown): Record<string, number> => {
      const out: Record<string, number> = {};
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
          out[k] = v;
        }
      }
      return out;
    };
    const priorSyncedAt = typeof obj['syncedAt'] === 'string' ? obj['syncedAt'] : undefined;
    const priorSyncedAtMs = priorSyncedAt ? Date.parse(priorSyncedAt) : Number.NaN;
    const preservedBaselines = sanitizeNumberMap(obj['channelBaselineMs']);
    // Preserve prior channel baselines even across `forceFullSync` ("Load older history (30d)") so
    // backfilled historical messages stay read instead of flooding the unread count.
    if (forceFullSync) {
      const rawOldDeltas = obj['channelDeltaLinks'];
      if (rawOldDeltas && typeof rawOldDeltas === 'object' && !Array.isArray(rawOldDeltas)) {
        const fallbackMs = Number.isFinite(priorSyncedAtMs) ? priorSyncedAtMs : Date.now();
        for (const chId of Object.keys(rawOldDeltas as Record<string, unknown>)) {
          if (preservedBaselines[chId] === undefined) {
            preservedBaselines[chId] = fallbackMs;
          }
        }
      }
      return {
        ...emptyCursor(),
        syncedAt: priorSyncedAt,
        channelBaselineMs: preservedBaselines,
      };
    }
    const sanitizeLinkMap = (raw: unknown): Record<string, string> => {
      const out: Record<string, string> = {};
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof v !== 'string') continue;
        const safe = AssertTrustedTeamsGraphLink(v);
        if (safe) out[k] = safe;
      }
      return out;
    };
    const sanitizeNestedStringMap = (raw: unknown, maxPerChannel: number): Record<string, Record<string, string>> => {
      const out: Record<string, Record<string, string>> = {};
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
      for (const [chId, inner] of Object.entries(raw as Record<string, unknown>)) {
        if (!inner || typeof inner !== 'object' || Array.isArray(inner)) continue;
        const cleanInner: Record<string, string> = {};
        let count = 0;
        for (const [rootId, stamp] of Object.entries(inner as Record<string, unknown>)) {
          if (count >= maxPerChannel) break;
          if (typeof stamp === 'string' && stamp.trim() && IsSafeTeamsChannelSegment(rootId)) {
            cleanInner[rootId] = stamp.trim();
            count++;
          }
        }
        if (count > 0) {
          out[chId] = cleanInner;
        }
      }
      return out;
    };
    const sanitizeOffsetMap = (raw: unknown): Record<string, number> => {
      const out: Record<string, number> = {};
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isInteger(v) && v >= 0) {
          out[k] = v;
        }
      }
      return out;
    };
    const rawStartIdx = obj['nextChannelStartIndex'];
    return {
      syncedAt: priorSyncedAt,
      channelDeltaLinks: sanitizeLinkMap(obj['channelDeltaLinks']),
      channelNextLinks: sanitizeLinkMap(obj['channelNextLinks']),
      channelBackfillFloorMs: sanitizeNumberMap(obj['channelBackfillFloorMs']),
      channelBaselineMs: preservedBaselines,
      channelActiveRoots: sanitizeNestedStringMap(obj['channelActiveRoots'], MAX_TRACKED_ACTIVE_ROOTS_PER_CHANNEL),
      channelActiveRootPollOffset: sanitizeOffsetMap(obj['channelActiveRootPollOffset']),
      channelRootModified: sanitizeNestedStringMap(obj['channelRootModified'], MAX_ROOT_MODIFIED_ENTRIES_PER_CHANNEL),
      nextChannelStartIndex:
        typeof rawStartIdx === 'number' && Number.isInteger(rawStartIdx) && rawStartIdx >= 0
          ? rawStartIdx
          : undefined,
    };
  } catch {
    return emptyCursor();
  }
}

function pruneActiveRootsMap(
  roots: Record<string, string>,
  cutoffMs: number,
  maxEntries: number,
): Record<string, string> {
  const entries = Object.entries(roots)
    .map(([id, iso]) => ({ id, iso, ms: Date.parse(iso) }))
    .filter((e) => Number.isFinite(e.ms) && e.ms >= cutoffMs)
    .sort((a, b) => b.ms - a.ms)
    .slice(0, maxEntries);
  const out: Record<string, string> = {};
  for (const e of entries) {
    out[e.id] = e.iso;
  }
  return out;
}

function trimStringMapEntries(map: Record<string, string>, maxEntries: number): Record<string, string> {
  const entries = Object.entries(map);
  if (entries.length <= maxEntries) return map;
  entries.sort((a, b) => Date.parse(b[1]) - Date.parse(a[1]));
  const out: Record<string, string> = {};
  for (const [k, v] of entries.slice(0, maxEntries)) {
    out[k] = v;
  }
  return out;
}

function isUuidLike(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim());
}

function extractDomain(address: string | null | undefined): string {
  const cleaned = (address ?? '').trim().toLowerCase();
  const at = cleaned.lastIndexOf('@');
  return at >= 0 ? cleaned.slice(at + 1).trim() : '';
}

function messageMentionsSelf(msg: GraphChannelMessage, selfUserId: string | null): boolean {
  if (!selfUserId || !Array.isArray(msg.mentions) || msg.mentions.length === 0) {
    return false;
  }
  const selfLower = selfUserId.trim().toLowerCase();
  return msg.mentions.some((m) => (m?.mentioned?.user?.id ?? '').trim().toLowerCase() === selfLower);
}

function isMessageAuthoredBySelf(
  msg: GraphChannelMessage,
  memberRoster: ReturnType<typeof BuildTeamsChatParticipants>,
  effectiveSelfUserId: string | null,
): boolean {
  const isFederated = (msg.from?.user?.userIdentityType ?? '').trim().toLowerCase() === 'federateduser';
  if (isFederated) return false;
  const senderId = msg.from?.user?.id?.trim() || '';
  if (!senderId) return false;
  const matched = memberRoster.ByUserId.get(senderId.toLowerCase());
  if (matched) return Boolean(matched.IsSelf);
  return Boolean(effectiveSelfUserId && senderId.toLowerCase() === effectiveSelfUserId.toLowerCase());
}

/**
 * First-party Microsoft Teams Channels provider (`TeamsDelegatedChannels`).
 *
 * Reuses the user's existing Microsoft 365 `UserConnectedAccount` token (no duplicate Microsoft
 * OAuth connection), applies shared {@link ChannelSubscriptionConfig} (`all_except_suppressed`,
 * `selected_only`, `none`, and `FilterMode`), syncs 2-level channel threads via Graph delta +
 * replies endpoints, supports outbound replies and new channel posts with live membership
 * verification, and degrades gracefully when tenant-admin-consented scopes (`ChannelMessage.Read.All`,
 * `Team.ReadBasic.All`) have not yet been granted.
 */
@RegisterClass(BaseInboxChannelProvider, 'TeamsDelegatedChannels')
export class TeamsDelegatedChannelsInboxProvider extends AudienceAwareChannelProviderBase {
  public readonly DriverClass = 'TeamsDelegatedChannels';
  public readonly Capabilities: InboxChannelCapabilities = {
    Shape: 'Conversation',
    ConversationModel: 'channel-threaded',
    SupportedReplyModes: ['reply'],
    SupportsRecipientEditing: false,
    SupportsSubjectEditing: true,
    ReactionPalette: [...TEAMS_QUICK_REACTIONS],
    SupportsQuoteReply: true,
    SupportsRichHtml: true,
    SupportsThreads: true,
    ReadState: { Granularity: 'Message', Bidirectional: false },
    SupportsDraftSync: false,
    SupportsAttachments: true,
    SupportsOutboundAttachments: false,
    SupportsNewConversation: true,
    SupportsCalendar: false,
    SupportsSharedMailbox: false,
    EditableMessages: true,
    PushTransport: 'PollOnly',
    CachePolicy: 'EncryptedBodyCache',
    MaxCacheDays: 90,
    DeletionSemantics: 'NativeSoftDelete',
    ExternalAudienceAware: true,
    SupportsProviderSearch: true,
    SupportsReactions: true,
    ReactionCapabilities: {
      Supported: true,
      AllowedEmojis: null,
      SupportsFullUnicodeReactions: true,
      RequireUnicodeEmoji: true,
      QuickReactions: [...TEAMS_QUICK_REACTIONS],
      SupportsRemove: true,
    },
    SupportsSourceTags: false,
    SupportsSourceCorrelationMetadata: false,
    SupportsSnoozeFolderMirror: false,
    SupportsArchive: false,
    SupportsDelete: false,
    SupportsTrash: false,
    SupportsRestoreFromTrash: false,
    SupportsEmptyTrash: false,
  };

  public override GetReactionCapabilities(channelType: InboxChannelType): InboxReactionCapabilities {
    if (channelType === 'Teams') {
      return {
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        RequireUnicodeEmoji: true,
        QuickReactions: [...TEAMS_QUICK_REACTIONS],
        SupportsRemove: true,
      };
    }
    return { ...UNSUPPORTED_REACTION_CAPABILITIES };
  }

  public override ResolveReplyAudience(
    recipients: ReadonlyArray<InboxRecipient>,
    secret: string,
    internalDomains: ReadonlyArray<string> = [],
  ): InboxReplyAudience {
    const internalSet = new Set(
      internalDomains.map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean),
    );
    const classified = recipients.map((r) => {
      const addr = r.Address.trim();
      if (
        isUuidLike(addr) ||
        addr.toLowerCase().startsWith(TEAMS_CHANNEL_AUDIENCE_ADDRESS_PREFIX) ||
        !addr.includes('@')
      ) {
        return { ...r, IsExternal: Boolean(r.IsExternal) };
      }
      const domain = extractDomain(addr);
      if (internalSet.size > 0) {
        return { ...r, IsExternal: Boolean(r.IsExternal) || !internalSet.has(domain) };
      }
      return { ...r, IsExternal: Boolean(r.IsExternal) };
    });
    return {
      Recipients: classified,
      HasExternalRecipient: classified.some((r) => r.IsExternal),
      AudienceHash: ComputeAudienceHash(classified, secret),
    };
  }

  /**
   * Discover all Microsoft Teams and channels the user belongs to via `/v1.0/me/joinedTeams`
   * and `/v1.0/teams/{teamId}/channels`. Gracefully surfaces `AdminConsentRequired` when
   * `Team.ReadBasic.All` / `Channel.ReadBasic.All` / `ChannelMessage.Read.All` are absent.
   */
  public override async ListDiscoverableChannels(
    ctx: InboxChannelProviderContext,
  ): Promise<InboxDiscoverableChannelsProviderResult> {
    const { accessToken } = await ResolveTeamsDelegatedToken(ctx);
    const jwtMissing = InspectEntraJwtMissingScopes(accessToken, REQUIRED_TEAMS_CHANNEL_READ_SCOPES);

    const discovery = await this.discoverJoinedTeamsAndChannels(accessToken, ctx.AbortSignal);
    if (discovery.AdminConsentRequired) {
      const missing = discovery.MissingScopes.length > 0 ? discovery.MissingScopes : REQUIRED_TEAMS_CHANNEL_READ_SCOPES;
      return {
        Channels: [],
        AdminConsentRequired: true,
        MissingScopes: [...missing],
        WarningMessage: buildAdminConsentNotice(missing),
      };
    }

    const discoveryCacheKey = UserScopedCacheKey(ctx.Principal.ContextUser.ID, ctx.Account.ID);
    if (discoveryCacheKey) {
      teamsDiscoveryCache.Set(discoveryCacheKey, discovery.Channels);
    }

    const messageScopeMissing = jwtMissing.filter((s) => s.toLowerCase() === 'channelmessage.read.all');
    if (messageScopeMissing.length > 0) {
      return {
        Channels: discovery.Channels,
        AdminConsentRequired: true,
        MissingScopes: [...jwtMissing],
        WarningMessage: buildAdminConsentNotice(jwtMissing),
      };
    }

    return { Channels: discovery.Channels };
  }

  public async SyncAccount(
    ctx: InboxChannelProviderContext,
    forceFullSync: boolean,
  ): Promise<InboxChannelSyncResult> {
    const subscription = ParseChannelSubscriptionFromSyncPolicy(ctx.Account.SyncPolicyJSON);
    if (subscription.Mode === 'none') {
      return {
        SyncedThreads: 0,
        SyncedMessages: 0,
        NextCursorJSON: ctx.Account.SyncCursorJSON ?? null,
        NewMessageIDs: [],
      };
    }

    const { accessToken, userEmail } = await ResolveTeamsDelegatedToken(ctx);
    // Treat JWT `scp` inspection as a hint only: short-circuit ONLY when ChannelMessage.Read.All
    // (and its broader Group.Read*.All equivalents) are provably absent; otherwise let Graph 403 decide.
    const jwtMissing = InspectEntraJwtMissingScopes(accessToken, REQUIRED_TEAMS_CHANNEL_READ_SCOPES);
    const missingMessageRead = jwtMissing.filter((s) => s.toLowerCase() === 'channelmessage.read.all');
    if (missingMessageRead.length > 0) {
      return {
        SyncedThreads: 0,
        SyncedMessages: 0,
        NextCursorJSON: ctx.Account.SyncCursorJSON ?? null,
        NewMessageIDs: [],
        AdminConsentRequired: true,
        MissingScopes: jwtMissing,
        ScopeStatusMessage: buildAdminConsentNotice(jwtMissing),
      };
    }

    const discoveryCacheKey = UserScopedCacheKey(ctx.Principal.ContextUser.ID, ctx.Account.ID);
    let discoveredChannels: InboxDiscoverableChannelModel[] | null =
      !forceFullSync && discoveryCacheKey ? (teamsDiscoveryCache.Get(discoveryCacheKey) ?? null) : null;

    if (!discoveredChannels) {
      const discovery = await this.discoverJoinedTeamsAndChannels(accessToken, ctx.AbortSignal);
      if (discovery.AdminConsentRequired) {
        const missing =
          discovery.MissingScopes.length > 0 ? discovery.MissingScopes : [...REQUIRED_TEAMS_CHANNEL_READ_SCOPES];
        return {
          SyncedThreads: 0,
          SyncedMessages: 0,
          NextCursorJSON: ctx.Account.SyncCursorJSON ?? null,
          NewMessageIDs: [],
          AdminConsentRequired: true,
          MissingScopes: missing,
          ScopeStatusMessage: buildAdminConsentNotice(missing),
        };
      }
      discoveredChannels = discovery.Channels;
      if (discoveryCacheKey) {
        teamsDiscoveryCache.Set(discoveryCacheKey, discoveredChannels);
      }
    }

    const subscribedChannels = discoveredChannels.filter((ch) => ShouldIncludeChannel(ch.ID, subscription));
    const priorCursor = parsePersistedTeamsChannelCursor(ctx.Account.SyncCursorJSON, forceFullSync);

    const syncStartedAtMs = Date.now();
    const priorSyncedAtMs = priorCursor.syncedAt ? Date.parse(priorCursor.syncedAt) : Number.NaN;

    // Carry forward all prior per-channel cursor entries so a channel temporarily omitted from
    // discovery (archived/transient 403/abort) never loses its deltaLink or backfill floor.
    const nextDeltaLinks: Record<string, string> = { ...(priorCursor.channelDeltaLinks ?? {}) };
    const nextContinueLinks: Record<string, string> = { ...(priorCursor.channelNextLinks ?? {}) };
    const nextBackfillFloorMs: Record<string, number> = { ...(priorCursor.channelBackfillFloorMs ?? {}) };
    const nextBaselineMs: Record<string, number> = { ...(priorCursor.channelBaselineMs ?? {}) };
    const nextActiveRoots: Record<string, Record<string, string>> = {};
    for (const [chId, roots] of Object.entries(priorCursor.channelActiveRoots ?? {})) {
      nextActiveRoots[chId] = { ...roots };
    }
    const nextActiveRootPollOffset: Record<string, number> = { ...(priorCursor.channelActiveRootPollOffset ?? {}) };
    const nextRootModified: Record<string, Record<string, string>> = {};
    for (const [chId, mods] of Object.entries(priorCursor.channelRootModified ?? {})) {
      nextRootModified[chId] = { ...mods };
    }

    const serializeCursor = (nextStartIndex?: number): string => {
      const hasPendingBackfill = Object.keys(nextContinueLinks).length > 0;
      const syncedAtValue = hasPendingBackfill ? priorCursor.syncedAt : new Date().toISOString();
      return JSON.stringify({
        ...(syncedAtValue ? { syncedAt: syncedAtValue } : {}),
        channelDeltaLinks: nextDeltaLinks,
        ...(hasPendingBackfill ? { channelNextLinks: nextContinueLinks } : {}),
        ...(Object.keys(nextBackfillFloorMs).length > 0 ? { channelBackfillFloorMs: nextBackfillFloorMs } : {}),
        ...(Object.keys(nextBaselineMs).length > 0 ? { channelBaselineMs: nextBaselineMs } : {}),
        ...(Object.keys(nextActiveRoots).length > 0 ? { channelActiveRoots: nextActiveRoots } : {}),
        ...(Object.keys(nextActiveRootPollOffset).length > 0 ? { channelActiveRootPollOffset: nextActiveRootPollOffset } : {}),
        ...(Object.keys(nextRootModified).length > 0 ? { channelRootModified: nextRootModified } : {}),
        ...(typeof nextStartIndex === 'number' && nextStartIndex > 0 ? { nextChannelStartIndex: nextStartIndex } : {}),
      });
    };

    if (subscribedChannels.length === 0) {
      return {
        SyncedThreads: 0,
        SyncedMessages: 0,
        NextCursorJSON: serializeCursor(0),
        NewMessageIDs: [],
      };
    }

    // Lookback floor for fresh or in-progress multi-page backfills (never clamped by prior `syncedAt`).
    const freshBackfillFloorMs = ResolveEffectiveSyncReceivedAfter(
      null,
      ctx.Account.SyncPolicyJSON,
      false,
      ctx.MaxSyncLookbackDays,
    ).getTime();
    const meProfile = await ResolveTeamsGraphMeProfile(accessToken);
    const selfIdentity = this.buildSelfIdentity(ctx, userEmail, meProfile);

    let syncedThreads = 0;
    let syncedMessages = 0;
    const newMessageIds: string[] = [];
    let channelsAttempted = 0;
    let channelsSucceeded = 0;
    let channelsForbidden = 0;
    let firstErrorMessage: string | undefined;
    let partialHealthStatus: 'Throttled' | 'Disconnected' | undefined;
    let partialRetryAfterSeconds: number | undefined;

    const totalChannels = subscribedChannels.length;
    const startOffset =
      typeof priorCursor.nextChannelStartIndex === 'number' && priorCursor.nextChannelStartIndex >= 0
        ? priorCursor.nextChannelStartIndex % totalChannels
        : 0;
    let nextStartIndex = 0;

    for (let step = 0; step < totalChannels; step++) {
      const idx = (startOffset + step) % totalChannels;
      const channel = subscribedChannels[idx]!;
      if (ctx.AbortSignal?.aborted) {
        nextStartIndex = idx;
        break;
      }
      const parsedRef = ParseTeamsChannelCompositeId(channel.ID);
      if (!parsedRef) continue;
      channelsAttempted++;

      const existingDeltaLink = nextDeltaLinks[channel.ID] ?? null;
      const existingNextLink = nextContinueLinks[channel.ID] ?? null;
      const existingBaselineMs = nextBaselineMs[channel.ID] ?? null;
      const isInitialChannelSync = !existingDeltaLink && !existingNextLink && existingBaselineMs === null;
      // Establish a durable per-channel baseline cutoff so initial channel syncs and historical
      // backfills (`forceFullSync` / 410 Gone resets) never flood unread counts with older posts.
      const channelBaselineMs =
        existingBaselineMs ??
        (existingDeltaLink && Number.isFinite(priorSyncedAtMs) ? priorSyncedAtMs : syncStartedAtMs);
      const effectiveFloorMs = existingNextLink
        ? (nextBackfillFloorMs[channel.ID] ?? freshBackfillFloorMs)
        : freshBackfillFloorMs;

      let channelSync: Awaited<ReturnType<TeamsDelegatedChannelsInboxProvider['syncSingleChannel']>>;
      try {
        channelSync = await this.syncSingleChannel({
          ctx,
          accessToken,
          teamId: parsedRef.TeamID,
          channelId: parsedRef.ChannelID,
          channelModel: channel,
          subscription,
          receivedAfterMs: effectiveFloorMs,
          selfIdentity,
          existingDeltaLink,
          existingNextLink,
          isInitialChannelSync,
          isHistoricalBackfill: forceFullSync || Boolean(existingNextLink && !existingDeltaLink),
          channelBaselineMs,
          priorActiveRoots: nextActiveRoots[channel.ID] ?? {},
          priorActiveRootPollOffset: nextActiveRootPollOffset[channel.ID] ?? 0,
          priorRootModified: nextRootModified[channel.ID] ?? {},
        });
      } catch (err) {
        if (err instanceof InboxChannelError) {
          if (err.HealthStatus === 'Reauth Required') {
            throw err;
          }
          if (err.HealthStatus === 'Throttled' || err.HealthStatus === 'Disconnected') {
            firstErrorMessage = err.message;
            partialHealthStatus = err.HealthStatus;
            partialRetryAfterSeconds = err.RetryAfterSeconds;
            // Resume at this channel if earlier channels made progress; otherwise advance past it so
            // one persistently throttled channel never starves subsequent channels.
            nextStartIndex = channelsSucceeded > 0 ? idx : (idx + 1) % totalChannels;
            break;
          }
        }
        if (!firstErrorMessage) {
          firstErrorMessage = err instanceof Error ? err.message : String(err);
        }
        continue;
      }

      if (channelSync.Forbidden) {
        channelsForbidden++;
        continue;
      }
      if (channelSync.NotFound) {
        delete nextDeltaLinks[channel.ID];
        delete nextContinueLinks[channel.ID];
        delete nextBackfillFloorMs[channel.ID];
        delete nextBaselineMs[channel.ID];
        delete nextActiveRoots[channel.ID];
        delete nextActiveRootPollOffset[channel.ID];
        delete nextRootModified[channel.ID];
        continue;
      }
      channelsSucceeded++;
      if (nextBaselineMs[channel.ID] === undefined) {
        nextBaselineMs[channel.ID] = channelBaselineMs;
      }
      syncedThreads += channelSync.SyncedThreads;
      syncedMessages += channelSync.SyncedMessages;
      newMessageIds.push(...channelSync.NewMessageIDs);
      if (channelSync.NextDeltaLink) {
        nextDeltaLinks[channel.ID] = channelSync.NextDeltaLink;
        delete nextContinueLinks[channel.ID];
        delete nextBackfillFloorMs[channel.ID];
      } else if (channelSync.NextContinueLink) {
        nextContinueLinks[channel.ID] = channelSync.NextContinueLink;
        nextBackfillFloorMs[channel.ID] = channelSync.ResetFromGone ? freshBackfillFloorMs : effectiveFloorMs;
      } else {
        delete nextContinueLinks[channel.ID];
        delete nextBackfillFloorMs[channel.ID];
      }
      if (Object.keys(channelSync.UpdatedActiveRoots).length > 0) {
        nextActiveRoots[channel.ID] = channelSync.UpdatedActiveRoots;
        if (channelSync.NextActiveRootPollOffset > 0) {
          nextActiveRootPollOffset[channel.ID] = channelSync.NextActiveRootPollOffset;
        } else {
          delete nextActiveRootPollOffset[channel.ID];
        }
      } else {
        delete nextActiveRoots[channel.ID];
        delete nextActiveRootPollOffset[channel.ID];
      }
      if (Object.keys(channelSync.UpdatedRootModified).length > 0) {
        nextRootModified[channel.ID] = channelSync.UpdatedRootModified;
      } else {
        delete nextRootModified[channel.ID];
      }
      if (channelSync.FirstError && !firstErrorMessage) {
        firstErrorMessage = channelSync.FirstError;
      }
    }

    if (
      !partialHealthStatus &&
      channelsAttempted > 0 &&
      channelsSucceeded === 0 &&
      channelsForbidden === channelsAttempted
    ) {
      const missing = ['ChannelMessage.Read.All'];
      return {
        SyncedThreads: 0,
        SyncedMessages: 0,
        NextCursorJSON: ctx.Account.SyncCursorJSON ?? null,
        NewMessageIDs: [],
        AdminConsentRequired: true,
        MissingScopes: missing,
        ScopeStatusMessage: buildAdminConsentNotice(missing),
      };
    }

    return {
      SyncedThreads: syncedThreads,
      SyncedMessages: syncedMessages,
      NextCursorJSON: serializeCursor(nextStartIndex),
      NewMessageIDs: newMessageIds,
      ...(firstErrorMessage
        ? {
            ErrorMessage: firstErrorMessage,
            ...(partialHealthStatus ? { ErrorHealthStatus: partialHealthStatus } : {}),
            ...(typeof partialRetryAfterSeconds === 'number' ? { RetryAfterSeconds: partialRetryAfterSeconds } : {}),
          }
        : {}),
    };
  }

  public override async ValidateOutboundDispatch(
    ctx: InboxChannelProviderContext,
    input: InboxOutboundValidationInput,
  ): Promise<InboxOutboundValidationResult> {
    const target = this.resolveOutboundChannelTarget(input.ThreadProviderID, input.ComposeTarget);
    if (input.ComposeTarget && input.ComposeTarget.Source !== 'TeamsChannel') {
      return {
        Valid: false,
        ErrorMessage: `Channel driver '${this.DriverClass}' only supports ComposeTarget.Source 'TeamsChannel'.`,
      };
    }
    if (input.CalendarResponse) {
      return {
        Valid: false,
        ErrorMessage: `Channel driver '${this.DriverClass}' does not support CalendarResponse RSVP operations.`,
      };
    }
    if (input.MessageKind === 'Forward') {
      return {
        Valid: false,
        ErrorMessage: 'TeamsDelegatedChannels does not support forwarding messages directly.',
      };
    }
    if (input.Attachments && input.Attachments.length > 0) {
      return {
        Valid: false,
        ErrorMessage: 'TeamsDelegatedChannels does not support outbound file attachments.',
      };
    }
    if (!target) {
      return {
        Valid: false,
        ErrorMessage:
          'TeamsDelegatedChannels requires either a valid Teams channel thread ID (for replies) or a TeamsChannel ComposeTarget (for new posts).',
      };
    }
    return { Valid: true };
  }

  public override async ResolveConversationReplyAudience(
    ctx: InboxChannelProviderContext,
    input: InboxConversationAudienceInput,
  ): Promise<InboxConversationAudienceResult | null> {
    if (input.MessageKind === 'Forward') {
      return {
        Authoritative: false,
        Recipients: [],
        ErrorMessage: 'TeamsDelegatedChannels does not support forwarding messages directly.',
      };
    }
    const target = this.resolveOutboundChannelTarget(input.ThreadProviderID, input.ComposeTarget);
    if (!target) {
      return null;
    }

    const selfName = ResolveOutboundSenderDisplayName(ctx.Account, ctx.Principal.ContextUser);
    const accountEmail = (ctx.Account.AddressOrHandle ?? ctx.Principal.ContextUser.Email ?? '').trim();
    const requireStrictMemberVerification = input.RequireStrictMemberVerification !== false;
    let participants: InboxThreadParticipantRecord[] = [];
    let liveError: string | null = null;
    let membersForbidden = false;
    let resolvedAccessToken: string | null = null;

    try {
      const { accessToken, userEmail } = await ResolveTeamsDelegatedToken(ctx);
      resolvedAccessToken = accessToken;
      const members = await this.fetchChannelMembers(accessToken, target.TeamID, target.ChannelID, ctx.AbortSignal);
      if (members.length > 0) {
        participants = BuildTeamsChatParticipants(
          members,
          userEmail || accountEmail,
          selfName,
          ctx.InternalDomains ?? [],
        ).Participants;
      }
    } catch (err) {
      if (err instanceof TeamsChannelMembersForbiddenError) {
        membersForbidden = true;
      }
      liveError = err instanceof Error ? err.message : String(err);
    }

    // Missing ChannelMember.Read.All (HTTP 403 on page 0):
    // - Strict recipient policies (autonomous agent sends, RequireExternalSendConfirm, narrowed
    //   InternalDomains, or omitted opt-out) MUST fail closed with an actionable scope error.
    // - Non-strict human channel sends fall back to a deterministic channel-level audience target
    //   verified against live channel metadata (GET /teams/{teamId}/channels/{channelId}, which
    //   only requires Channel.ReadBasic.All) so preview, queue, and dispatch stay hash-identical.
    if (membersForbidden) {
      if (requireStrictMemberVerification || !resolvedAccessToken) {
        return {
          Authoritative: false,
          Recipients: [],
          ErrorMessage: buildMissingChannelMemberReadScopeError(),
        };
      }
      return this.resolveChannelFallbackAudience(ctx, resolvedAccessToken, target, input.ThreadMessages);
    }

    const mode = input.Mode ?? 'queue';
    if ((mode === 'queue' || mode === 'dispatch') && participants.length === 0) {
      return {
        Authoritative: false,
        Recipients: [],
        ErrorMessage: liveError
          ? `Unable to verify current Microsoft Teams channel membership: ${liveError}`
          : 'Unable to verify current Microsoft Teams channel membership (Graph returned no channel members).',
      };
    }
    if (participants.length === 0) {
      participants = this.extractChannelParticipantsFromMessages(input.ThreadMessages);
    }

    const recipients = this.buildRecipientsFromParticipants(participants, accountEmail);
    if (recipients.length === 0) {
      return {
        Authoritative: false,
        Recipients: [],
        ErrorMessage: liveError
          ? `Unable to verify Microsoft Teams channel participants: ${liveError}`
          : 'Unable to verify Microsoft Teams channel participants (no members available).',
      };
    }
    return { Authoritative: true, Recipients: recipients };
  }

  public async DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    if (input.MessageKind === 'Forward') {
      throw new InboxChannelError(
        'TeamsDelegatedChannels does not support forwarding messages directly.',
        'Healthy',
        'Definite',
      );
    }
    if (input.Attachments && input.Attachments.length > 0) {
      throw new InboxChannelError(
        'TeamsDelegatedChannels does not support outbound file attachments.',
        'Healthy',
        'Definite',
      );
    }

    const target = this.resolveOutboundChannelTarget(input.ThreadProviderID, input.ComposeTarget);
    if (!target) {
      throw new InboxChannelError(
        'TeamsDelegatedChannels requires a valid Teams channel thread or channel target.',
        'Healthy',
        'Definite',
      );
    }

    const { accessToken, userEmail } = await ResolveTeamsDelegatedToken(ctx);
    if (input.ExpectedAudienceHash) {
      await this.verifyChannelAudienceBeforePost(
        ctx,
        accessToken,
        userEmail,
        target.TeamID,
        target.ChannelID,
        input.ExpectedAudienceHash,
        input.RequireStrictMemberVerification !== false,
      );
    }

    const renderedHtml = input.BodyHTML?.trim()
      ? SanitizeInboxChannelHtml(NormalizeOutboundInboxHtml(input.BodyHTML))
      : RenderInboxMarkdownToSafeHtml(input.BodyPlainText ?? '');
    const contentHtml = renderedHtml || EscapeInboxHtml(input.BodyPlainText ?? '');

    const isReply = Boolean(target.RootMessageID && input.MessageKind !== 'Original');
    const url = isReply
      ? `${GRAPH_V1_BASE_URL}/teams/${encodeURIComponent(target.TeamID)}/channels/${encodeURIComponent(target.ChannelID)}/messages/${encodeURIComponent(target.RootMessageID!)}/replies`
      : `${GRAPH_V1_BASE_URL}/teams/${encodeURIComponent(target.TeamID)}/channels/${encodeURIComponent(target.ChannelID)}/messages`;

    const payload: Record<string, unknown> = {
      body: { contentType: 'html', content: contentHtml },
    };
    if (!isReply && input.Subject && input.Subject.trim()) {
      payload['subject'] = input.Subject.trim();
    }

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TEAMS_CHANNEL_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const retryAfter = ParseRetryAfterSeconds(res.headers.get('retry-after'));
      if (res.status === 403) {
        throw new InboxChannelError(
          `Microsoft Teams channel post requires the delegated '${REQUIRED_TEAMS_CHANNEL_SEND_SCOPE}' permission. Ask your administrator to grant consent and reconnect in My Connected Accounts (HTTP 403).`,
          'Healthy',
          'Definite',
          retryAfter,
        );
      }
      throw ClassifyTeamsGraphError(res.status, errText, REQUIRED_TEAMS_CHANNEL_SEND_SCOPE, retryAfter);
    }

    const created = (await res.json().catch(() => ({}))) as { id?: string };
    const createdId = created.id?.trim();
    if (!createdId) {
      throw new InboxChannelError(
        'Microsoft Graph Teams channel post response omitted a message id.',
        'Healthy',
        'Unknown',
      );
    }
    const effectiveRootId = isReply ? target.RootMessageID! : createdId;
    return {
      ProviderThreadID: BuildTeamsChannelThreadProviderId(target.TeamID, target.ChannelID, effectiveRootId),
      ProviderMessageID: BuildTeamsChannelMessageProviderId(target.TeamID, target.ChannelID, effectiveRootId, createdId),
      SentAt: new Date().toISOString(),
    };
  }

  public override async AddMessageReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    return this.toggleChannelReaction(ctx, input, 'add');
  }

  public override async RemoveMessageReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    return this.toggleChannelReaction(ctx, input, 'remove');
  }

  private async toggleChannelReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
    action: 'add' | 'remove',
  ): Promise<InboxToggleReactionResult> {
    const validation = ValidateReactionAgainstCapabilities(
      this.GetReactionCapabilities(input.ChannelType ?? 'Teams'),
      input.Emoji || input.ReactionType || '',
      action,
    );
    if (validation.Valid === false) {
      return { Success: false, PropagatedToSource: false, ErrorMessage: validation.ErrorMessage };
    }
    const parsedMsg = ParseTeamsChannelMessageProviderId(input.ProviderMessageID);
    if (!parsedMsg) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: 'Teams channel message is missing valid team/channel/message identifiers.',
      };
    }
    let accessToken: string;
    try {
      ({ accessToken } = await ResolveTeamsDelegatedToken(ctx));
    } catch (err) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
    const endpoint = action === 'remove' ? 'unsetReaction' : 'setReaction';
    const baseMsgPath = `${GRAPH_V1_BASE_URL}/teams/${encodeURIComponent(parsedMsg.TeamID)}/channels/${encodeURIComponent(parsedMsg.ChannelID)}/messages/${encodeURIComponent(parsedMsg.RootMessageID)}`;
    const url =
      parsedMsg.MessageID === parsedMsg.RootMessageID
        ? `${baseMsgPath}/${endpoint}`
        : `${baseMsgPath}/replies/${encodeURIComponent(parsedMsg.MessageID)}/${endpoint}`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        // Microsoft Graph v1.0 chatMessage: setReaction / unsetReaction requires the literal Unicode emoji (e.g. "👍", "🎉", "🚀"), not legacy keys like "like".
        body: JSON.stringify({ reactionType: validation.CanonicalEmoji }),
        signal: AbortSignal.timeout(TEAMS_CHANNEL_FETCH_TIMEOUT_MS),
      });
      if (res.ok || res.status === 204) {
        return { Success: true, PropagatedToSource: true };
      }
      const errBody = await res.text().catch(() => '');
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: `Teams channel ${endpoint} failed (HTTP ${res.status}): ${SanitizeInboxSyncErrorMessage(errBody.slice(0, 200))}`,
      };
    } catch (err) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: `Teams channel ${endpoint} request failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  private resolveOutboundChannelTarget(
    threadProviderId: string | null | undefined,
    composeTarget: InboxDispatchInput['ComposeTarget'],
  ): { TeamID: string; ChannelID: string; RootMessageID: string | null } | null {
    if (composeTarget?.Source === 'TeamsChannel') {
      const teamId = composeTarget.TeamID?.trim() ?? '';
      const channelId = composeTarget.ChannelID?.trim() ?? '';
      if (IsSafeTeamsChannelSegment(teamId) && IsSafeTeamsChannelSegment(channelId)) {
        return { TeamID: teamId, ChannelID: channelId, RootMessageID: null };
      }
      return null;
    }
    return ParseTeamsChannelThreadProviderId(threadProviderId);
  }

  private async verifyChannelAudienceBeforePost(
    ctx: InboxChannelProviderContext,
    accessToken: string,
    userEmail: string,
    teamId: string,
    channelId: string,
    expectedAudienceHash: string,
    requireStrictMemberVerification: boolean = true,
  ): Promise<void> {
    let members: GraphTeamsChatMember[];
    try {
      members = await this.fetchChannelMembers(accessToken, teamId, channelId, ctx.AbortSignal);
    } catch (err) {
      if (err instanceof TeamsChannelMembersForbiddenError) {
        if (requireStrictMemberVerification) {
          throw new InboxChannelError(buildMissingChannelMemberReadScopeError(), 'Healthy', 'Definite');
        }
        const fallback = await this.resolveChannelFallbackAudience(
          ctx,
          accessToken,
          { TeamID: teamId, ChannelID: channelId },
          undefined,
          true,
        );
        if (!fallback.Authoritative || fallback.Recipients.length === 0 || fallback.ErrorMessage) {
          throw new InboxChannelError(
            `Dispatch blocked: ${fallback.ErrorMessage ?? 'unable to verify Teams channel target before post.'}`,
            'Healthy',
            'Definite',
          );
        }
        const resolvedFallback = this.ResolveReplyAudience(
          fallback.Recipients,
          ctx.HmacSecret,
          ctx.InternalDomains ?? [],
        );
        if (
          resolvedFallback.Recipients.length === 0 ||
          !VerifyAudienceHash(resolvedFallback.Recipients, expectedAudienceHash, ctx.HmacSecret)
        ) {
          throw new InboxAudienceMismatchError(
            'Dispatch blocked: AudienceHash missing or does not match current Teams channel audience.',
            resolvedFallback.AudienceHash,
          );
        }
        return;
      }
      if (err instanceof InboxChannelError) {
        throw err;
      }
      throw new InboxChannelError(
        `Dispatch blocked: unable to verify live Teams channel membership before post: ${err instanceof Error ? err.message : String(err)}`,
        'Healthy',
        'Definite',
      );
    }
    const selfName = ResolveOutboundSenderDisplayName(ctx.Account, ctx.Principal.ContextUser);
    const accountEmail = (userEmail || ctx.Account.AddressOrHandle || ctx.Principal.ContextUser.Email || '').trim();
    const built = BuildTeamsChatParticipants(members, accountEmail, selfName, ctx.InternalDomains ?? []);
    const liveRecipients = this.buildRecipientsFromParticipants(built.Participants, accountEmail);
    const resolved = this.ResolveReplyAudience(liveRecipients, ctx.HmacSecret, ctx.InternalDomains ?? []);
    if (
      resolved.Recipients.length === 0 ||
      !VerifyAudienceHash(resolved.Recipients, expectedAudienceHash, ctx.HmacSecret)
    ) {
      throw new InboxAudienceMismatchError(
        'Dispatch blocked: AudienceHash missing or does not match current channel members.',
        resolved.AudienceHash,
      );
    }
  }

  private async fetchSingleChannelMetadata(
    accessToken: string,
    teamId: string,
    channelId: string,
    abortSignal?: AbortSignal,
  ): Promise<
    | { Status: 'ok'; Channel: GraphTeamChannel }
    | { Status: 'not_found' }
    | { Status: 'forbidden' }
    | { Status: 'error'; StatusCode: number }
  > {
    const url = `${GRAPH_V1_BASE_URL}/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}`;
    const res = await this.fetchGraphJsonRaw<GraphTeamChannel>(url, accessToken, abortSignal);
    if (!res.Ok) {
      if (res.Status === 404) {
        return { Status: 'not_found' };
      }
      if (res.Status === 403) {
        return { Status: 'forbidden' };
      }
      if (res.Status === 429 || res.Status === 401 || (res.Status >= 500 && res.Status <= 599)) {
        throw ClassifyTeamsGraphError(res.Status, res.ErrorBody ?? '', 'Channel.ReadBasic.All', res.RetryAfterSeconds);
      }
      return { Status: 'error', StatusCode: res.Status };
    }
    return { Status: 'ok', Channel: res.Data ?? {} };
  }

  /**
   * Deterministic channel-level audience fallback used ONLY when `/members` returns HTTP 403
   * (missing optional `ChannelMember.Read.All`) and effective governance policy does not require
   * member-by-member enumeration. Verifies live channel existence and `membershipType` via
   * `GET /teams/{teamId}/channels/{channelId}` (`Channel.ReadBasic.All`) so `IsExternal` reflects
   * channel `membershipType` (`standard`/`private` => `false`; `shared`/unknown => `true`, without
   * B2B guest enumeration) and `AudienceHash` is 100% identical across preview, queue, and dispatch.
   */
  private async resolveChannelFallbackAudience(
    ctx: InboxChannelProviderContext,
    accessToken: string,
    target: { TeamID: string; ChannelID: string },
    threadMessages?: ReadonlyArray<Pick<MJInboxMessageEntity, 'MetadataJSON'>>,
    rethrowChannelErrors: boolean = false,
  ): Promise<InboxConversationAudienceResult> {
    let meta: Awaited<ReturnType<TeamsDelegatedChannelsInboxProvider['fetchSingleChannelMetadata']>>;
    try {
      meta = await this.fetchSingleChannelMetadata(accessToken, target.TeamID, target.ChannelID, ctx.AbortSignal);
    } catch (err) {
      if (rethrowChannelErrors && err instanceof InboxChannelError) {
        throw err;
      }
      return {
        Authoritative: false,
        Recipients: [],
        ErrorMessage: `Unable to verify Microsoft Teams channel metadata: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (meta.Status === 'not_found') {
      return {
        Authoritative: false,
        Recipients: [],
        ErrorMessage: 'Unable to post to Microsoft Teams channel: target channel was not found (HTTP 404).',
      };
    }
    if (meta.Status === 'forbidden') {
      return {
        Authoritative: false,
        Recipients: [],
        ErrorMessage:
          "Microsoft Teams channel verification requires the delegated 'Channel.ReadBasic.All' permission. Ask your administrator to grant consent and reconnect in My Connected Accounts (HTTP 403).",
      };
    }
    if (meta.Status === 'error') {
      return {
        Authoritative: false,
        Recipients: [],
        ErrorMessage: `Unable to verify Microsoft Teams channel metadata (HTTP ${meta.StatusCode}).`,
      };
    }

    // Derive IsExternal deterministically solely from live Graph channel membershipType (never from
    // expiring caches or optional thread messages) so AudienceHash never drifts between queue and dispatch.
    const membershipType = (meta.Channel.membershipType ?? '').trim().toLowerCase();
    const isExternal = membershipType !== 'standard' && membershipType !== 'private';

    const cachedChannelName = this.lookupCachedChannelDisplayName(ctx, target.TeamID, target.ChannelID);
    const rawDisplayName =
      meta.Channel.displayName?.trim() ||
      cachedChannelName ||
      this.extractChannelNameFromMessages(threadMessages) ||
      'Teams Channel';
    const formattedName = rawDisplayName.startsWith('#') ? rawDisplayName : `#${rawDisplayName}`;

    return {
      Authoritative: true,
      MemberRosterUnverified: true,
      Recipients: [
        {
          Name: formattedName,
          Address: BuildTeamsChannelAudienceAddress(target.TeamID, target.ChannelID),
          Role: 'To',
          IsExternal: isExternal,
        },
      ],
    };
  }

  private lookupCachedChannelDisplayName(
    ctx: InboxChannelProviderContext,
    teamId: string,
    channelId: string,
  ): string | null {
    const cacheKey = UserScopedCacheKey(ctx.Principal.ContextUser.ID, ctx.Account.ID);
    if (!cacheKey) return null;
    const cached = teamsDiscoveryCache.Get(cacheKey);
    if (!cached || cached.length === 0) return null;
    const compositeId = BuildTeamsChannelCompositeId(teamId, channelId);
    const match = cached.find((c) => UUIDsEqual(c.ID, compositeId));
    return match?.Name?.trim() || null;
  }

  private extractChannelNameFromMessages(
    messages: ReadonlyArray<Pick<MJInboxMessageEntity, 'MetadataJSON'>> | undefined,
  ): string | null {
    if (!messages || messages.length === 0) return null;
    for (let i = messages.length - 1; i >= 0; i--) {
      const raw = messages[i]?.MetadataJSON;
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as { teamsChannelName?: unknown; subContainerName?: unknown };
        const name =
          (typeof parsed.teamsChannelName === 'string' && parsed.teamsChannelName.trim()) ||
          (typeof parsed.subContainerName === 'string' && parsed.subContainerName.trim()) ||
          '';
        if (name) return name;
      } catch {
        // ignore malformed metadata
      }
    }
    return null;
  }

  private buildSelfIdentity(
    ctx: InboxChannelProviderContext,
    userEmail: string,
    meProfile: Awaited<ReturnType<typeof ResolveTeamsGraphMeProfile>>,
  ): {
    UserId: string | null;
    PrimaryEmail: string;
    EmailDomain: string;
    DisplayName: string;
    Emails: string[];
    DisplayNames: string[];
  } {
    const emailSet = new Set<string>();
    for (const c of [userEmail, ctx.Account.AddressOrHandle, ctx.Principal.ContextUser.Email, ...meProfile.Emails]) {
      const cleaned = (c ?? '').trim().toLowerCase();
      if (cleaned) emailSet.add(cleaned);
    }
    const resolvedAccountName = ResolveOutboundSenderDisplayName(ctx.Account, ctx.Principal.ContextUser);
    const nameSet = new Set<string>();
    for (const c of [ctx.Principal.ContextUser.Name, meProfile.DisplayName, resolvedAccountName]) {
      const cleaned = (c ?? '').trim().toLowerCase();
      if (cleaned) nameSet.add(cleaned);
    }
    const primaryEmail = userEmail || meProfile.Emails[0] || '';
    return {
      UserId: meProfile.UserId,
      PrimaryEmail: primaryEmail,
      EmailDomain: extractDomain(primaryEmail),
      DisplayName: (meProfile.DisplayName || resolvedAccountName || '').trim(),
      Emails: [...emailSet],
      DisplayNames: [...nameSet],
    };
  }

  private async discoverJoinedTeamsAndChannels(
    accessToken: string,
    abortSignal?: AbortSignal,
  ): Promise<{
    Channels: InboxDiscoverableChannelModel[];
    AdminConsentRequired: boolean;
    MissingScopes: string[];
  }> {
    const teamsRes = await this.fetchJoinedTeams(accessToken, abortSignal);
    if (teamsRes.AdminConsentRequired) {
      return {
        Channels: [],
        AdminConsentRequired: true,
        MissingScopes: ['Team.ReadBasic.All', 'Channel.ReadBasic.All', 'ChannelMessage.Read.All'],
      };
    }
    const teams = teamsRes.Teams;
    if (teams.length === 0) {
      return { Channels: [], AdminConsentRequired: false, MissingScopes: [] };
    }

    const discovered: InboxDiscoverableChannelModel[] = [];
    let teamsAttempted = 0;
    let teamsForbidden = 0;
    let cursor = 0;
    const localAbort = new AbortController();
    const combinedSignal = abortSignal
      ? AbortSignal.any([abortSignal, localAbort.signal])
      : localAbort.signal;
    const workerCount = Math.min(TEAM_DISCOVERY_CONCURRENCY, teams.length);
    const workers: Array<Promise<void>> = [];

    for (let w = 0; w < workerCount; w++) {
      workers.push(
        (async () => {
          while (!combinedSignal.aborted) {
            const idx = cursor++;
            const team = teams[idx];
            if (!team) return;
            const teamId = team.id?.trim() ?? '';
            if (!IsSafeTeamsChannelSegment(teamId)) continue;
            teamsAttempted++;
            try {
              const chRes = await this.fetchChannelsForTeam(
                accessToken,
                teamId,
                team.displayName ?? teamId,
                combinedSignal,
              );
              if (chRes.Forbidden) {
                teamsForbidden++;
                continue;
              }
              discovered.push(...chRes.Channels);
            } catch (err) {
              localAbort.abort();
              throw err;
            }
          }
        })(),
      );
    }
    await Promise.all(workers);

    if (teamsAttempted > 0 && discovered.length === 0 && teamsForbidden === teamsAttempted) {
      return {
        Channels: [],
        AdminConsentRequired: true,
        MissingScopes: ['Channel.ReadBasic.All', 'ChannelMessage.Read.All'],
      };
    }

    discovered.sort((a, b) => {
      const gCmp = (a.GroupName ?? '').localeCompare(b.GroupName ?? '');
      if (gCmp !== 0) return gCmp;
      return a.Name.localeCompare(b.Name);
    });
    return { Channels: discovered, AdminConsentRequired: false, MissingScopes: [] };
  }

  private async fetchJoinedTeams(
    accessToken: string,
    abortSignal?: AbortSignal,
  ): Promise<{ Teams: GraphJoinedTeam[]; AdminConsentRequired: boolean }> {
    const teams: GraphJoinedTeam[] = [];
    const visited = new Set<string>();
    let nextUrl: string | null = `${GRAPH_V1_BASE_URL}/me/joinedTeams`;

    for (let page = 0; page < MAX_JOINED_TEAMS_PAGES && nextUrl; page++) {
      if (abortSignal?.aborted || visited.has(nextUrl)) break;
      visited.add(nextUrl);

      const res = await this.fetchGraphJsonRaw<GraphPagedPayload<GraphJoinedTeam>>(nextUrl, accessToken, abortSignal);
      if (!res.Ok) {
        if (res.Status === 403) {
          return { Teams: [], AdminConsentRequired: true };
        }
        throw ClassifyTeamsGraphError(res.Status, res.ErrorBody ?? '', 'Team.ReadBasic.All', res.RetryAfterSeconds);
      }
      if (Array.isArray(res.Data?.value)) {
        for (const t of res.Data.value) {
          if (t && !t.isArchived && IsSafeTeamsChannelSegment(t.id)) {
            teams.push(t);
          }
        }
      }
      nextUrl = this.extractTrustedNextLink(res.Data?.['@odata.nextLink'], visited);
    }
    return { Teams: teams, AdminConsentRequired: false };
  }

  private async fetchChannelsForTeam(
    accessToken: string,
    teamId: string,
    teamName: string,
    abortSignal?: AbortSignal,
  ): Promise<{ Channels: InboxDiscoverableChannelModel[]; Forbidden: boolean }> {
    const channels: InboxDiscoverableChannelModel[] = [];
    const visited = new Set<string>();
    let nextUrl: string | null = `${GRAPH_V1_BASE_URL}/teams/${encodeURIComponent(teamId)}/channels`;

    for (let page = 0; page < MAX_CHANNELS_PER_TEAM_PAGES && nextUrl; page++) {
      if (abortSignal?.aborted || visited.has(nextUrl)) break;
      visited.add(nextUrl);

      const res = await this.fetchGraphJsonRaw<GraphPagedPayload<GraphTeamChannel>>(nextUrl, accessToken, abortSignal);
      if (!res.Ok) {
        if (res.Status === 403) {
          return { Channels: [], Forbidden: true };
        }
        if (res.Status === 404) {
          return { Channels: [], Forbidden: false };
        }
        throw ClassifyTeamsGraphError(res.Status, res.ErrorBody ?? '', 'Channel.ReadBasic.All', res.RetryAfterSeconds);
      }
      if (Array.isArray(res.Data?.value)) {
        for (const ch of res.Data.value) {
          const chId = ch.id?.trim() ?? '';
          if (!IsSafeTeamsChannelSegment(chId)) continue;
          const mType = (ch.membershipType ?? 'standard').toLowerCase();
          channels.push({
            ID: BuildTeamsChannelCompositeId(teamId, chId),
            Name: (ch.displayName ?? chId).trim(),
            GroupID: teamId,
            GroupName: teamName.trim(),
            Description: ch.description?.trim() || null,
            IsPrivate: mType === 'private',
            IsShared: mType === 'shared',
            IsArchived: false,
            IsMember: true,
            WebUrl: ValidateSafeHttpsUrl(ch.webUrl) ?? null,
          });
        }
      }
      nextUrl = this.extractTrustedNextLink(res.Data?.['@odata.nextLink'], visited);
    }
    return { Channels: channels, Forbidden: false };
  }

  private async fetchChannelMembers(
    accessToken: string,
    teamId: string,
    channelId: string,
    abortSignal?: AbortSignal,
  ): Promise<GraphTeamsChatMember[]> {
    const members: GraphTeamsChatMember[] = [];
    const visited = new Set<string>();
    let nextUrl: string | null = `${GRAPH_V1_BASE_URL}/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}/members`;

    for (let page = 0; page < MAX_CHANNEL_MEMBER_PAGES && nextUrl; page++) {
      if (abortSignal?.aborted) {
        throw new Error('Microsoft Graph channel /members fetch was aborted before completion.');
      }
      if (visited.has(nextUrl)) {
        throw new Error('Microsoft Graph channel /members returned a cyclic continuation link.');
      }
      visited.add(nextUrl);

      const res = await this.fetchGraphJsonRaw<GraphPagedPayload<unknown>>(nextUrl, accessToken, abortSignal);
      if (!res.Ok) {
        if (res.Status === 429 || res.Status === 401 || (res.Status >= 500 && res.Status <= 599)) {
          throw ClassifyTeamsGraphError(res.Status, res.ErrorBody ?? '', REQUIRED_TEAMS_CHANNEL_MEMBER_READ_SCOPE, res.RetryAfterSeconds);
        }
        if (res.Status === 403 && page === 0) {
          throw new TeamsChannelMembersForbiddenError(`Graph channel members request failed (HTTP ${res.Status})`);
        }
        throw new Error(`Graph channel members request failed (HTTP ${res.Status})`);
      }
      if (!Array.isArray(res.Data?.value)) {
        throw new Error('Microsoft Graph channel /members response omitted a valid value array.');
      }
      for (const item of res.Data.value) {
        const validated = ValidateGraphTeamsChatMember(item);
        if (!validated) {
          throw new Error('Microsoft Graph channel /members response contained a malformed member entry.');
        }
        members.push(validated);
      }
      const rawNext = res.Data?.['@odata.nextLink'];
      if (typeof rawNext === 'string' && rawNext.trim()) {
        const trusted = this.extractTrustedNextLink(rawNext, visited);
        if (!trusted) {
          throw new Error('Microsoft Graph channel /members returned an untrusted or cyclic @odata.nextLink.');
        }
        nextUrl = trusted;
      } else {
        nextUrl = null;
      }
    }
    if (nextUrl !== null) {
      throw new Error(
        `Microsoft Graph channel /members exceeded pagination cap (${MAX_CHANNEL_MEMBER_PAGES} pages); roster is incomplete.`,
      );
    }
    return members;
  }

  private async syncSingleChannel(params: {
    ctx: InboxChannelProviderContext;
    accessToken: string;
    teamId: string;
    channelId: string;
    channelModel: InboxDiscoverableChannelModel;
    subscription: ChannelSubscriptionConfig;
    receivedAfterMs: number;
    selfIdentity: ReturnType<TeamsDelegatedChannelsInboxProvider['buildSelfIdentity']>;
    existingDeltaLink: string | null;
    existingNextLink: string | null;
    isInitialChannelSync: boolean;
    isHistoricalBackfill: boolean;
    channelBaselineMs: number | null;
    priorActiveRoots: Record<string, string>;
    priorActiveRootPollOffset: number;
    priorRootModified: Record<string, string>;
  }): Promise<{
    Forbidden: boolean;
    NotFound: boolean;
    ResetFromGone: boolean;
    SyncedThreads: number;
    SyncedMessages: number;
    NewMessageIDs: string[];
    NextDeltaLink: string | null;
    NextContinueLink: string | null;
    UpdatedActiveRoots: Record<string, string>;
    NextActiveRootPollOffset: number;
    UpdatedRootModified: Record<string, string>;
    FirstError?: string;
  }> {
    const deltaRes = await this.fetchChannelDeltaMessages(
      params.accessToken,
      params.teamId,
      params.channelId,
      params.existingNextLink,
      params.existingDeltaLink,
      params.ctx.AbortSignal,
    );
    if (deltaRes.Forbidden) {
      return {
        Forbidden: true,
        NotFound: false,
        ResetFromGone: false,
        SyncedThreads: 0,
        SyncedMessages: 0,
        NewMessageIDs: [],
        NextDeltaLink: null,
        NextContinueLink: null,
        UpdatedActiveRoots: params.priorActiveRoots,
        NextActiveRootPollOffset: params.priorActiveRootPollOffset,
        UpdatedRootModified: params.priorRootModified,
      };
    }
    if (deltaRes.NotFound) {
      return {
        Forbidden: false,
        NotFound: true,
        ResetFromGone: false,
        SyncedThreads: 0,
        SyncedMessages: 0,
        NewMessageIDs: [],
        NextDeltaLink: null,
        NextContinueLink: null,
        UpdatedActiveRoots: {},
        NextActiveRootPollOffset: 0,
        UpdatedRootModified: {},
      };
    }

    const activeCutoffMs = Date.now() - ACTIVE_THREAD_REPLY_POLL_WINDOW_DAYS * MS_PER_DAY;
    const updatedActiveRoots: Record<string, string> = { ...params.priorActiveRoots };
    const updatedRootModified: Record<string, string> = { ...params.priorRootModified };

    const threadsMap = this.groupDeltaItemsByRootThread(deltaRes.Messages);
    // Rotate through all eligible tracked active roots (deterministic rootId sort + persisted offset)
    // so threads ranked 11..30 are always polled across sweeps instead of starving behind the top 10.
    const eligibleActiveRoots = Object.entries(params.priorActiveRoots)
      .filter(([rootId, lastIso]) => {
        if (threadsMap.has(rootId) || !IsSafeTeamsChannelSegment(rootId)) return false;
        const ms = Date.parse(lastIso);
        return Number.isFinite(ms) && ms >= activeCutoffMs;
      })
      .sort((a, b) => a[0].localeCompare(b[0]));
    const activeRootsToPoll: Array<[string, string]> = [];
    let nextActiveRootPollOffset = 0;
    if (eligibleActiveRoots.length > 0) {
      const startIdx = params.priorActiveRootPollOffset % eligibleActiveRoots.length;
      const pollCount = Math.min(MAX_ACTIVE_ROOTS_POLLED_PER_SWEEP, eligibleActiveRoots.length);
      for (let i = 0; i < pollCount; i++) {
        activeRootsToPoll.push(eligibleActiveRoots[(startIdx + i) % eligibleActiveRoots.length]!);
      }
      nextActiveRootPollOffset = (startIdx + pollCount) % eligibleActiveRoots.length;
    }

    let rawMembers: GraphTeamsChatMember[] = [];
    let rosterVerified = false;
    if (deltaRes.Messages.length > 0 || activeRootsToPoll.length > 0) {
      try {
        rawMembers = await this.fetchChannelMembers(
          params.accessToken,
          params.teamId,
          params.channelId,
          params.ctx.AbortSignal,
        );
        rosterVerified = true;
      } catch (memberErr) {
        if (
          memberErr instanceof InboxChannelError &&
          (memberErr.HealthStatus === 'Throttled' || memberErr.HealthStatus === 'Reauth Required')
        ) {
          throw memberErr;
        }
        // Fail-closed: rosterVerified stays false so persistChannelThread does not assert AuthoritativeIsExternal=false.
      }
    }

    const memberRoster = BuildTeamsChatParticipants(
      rawMembers,
      params.selfIdentity.PrimaryEmail,
      params.selfIdentity.DisplayName,
      params.ctx.InternalDomains ?? [],
      {
        UserId: params.selfIdentity.UserId,
        Emails: params.selfIdentity.Emails,
        DisplayNames: params.selfIdentity.DisplayNames,
      },
    );

    const usedPriorDelta = Boolean(params.existingDeltaLink && !deltaRes.ResetFromGone);

    let syncedThreads = 0;
    let syncedMessages = 0;
    const newMessageIds: string[] = [];
    let firstError: string | undefined;

    for (const [rootMsgId, bucket] of threadsMap.entries()) {
      if (params.ctx.AbortSignal?.aborted) break;
      if (!IsSafeTeamsChannelSegment(rootMsgId)) continue;

      const rootMsg = bucket.Root;
      if (!usedPriorDelta && rootMsg && !this.isMessageWithinLookback(rootMsg, params.receivedAfterMs)) {
        continue;
      }

      const rootModStamp = (rootMsg?.lastModifiedDateTime || rootMsg?.createdDateTime || '').trim();
      const unchangedInDelta =
        usedPriorDelta &&
        Boolean(rootModStamp) &&
        params.priorRootModified[rootMsgId] === rootModStamp &&
        bucket.InlineReplies.length === 0;

      const fetchedReplies = unchangedInDelta
        ? []
        : await this.fetchRepliesForRootMessage(
            params.accessToken,
            params.teamId,
            params.channelId,
            rootMsgId,
            params.ctx.AbortSignal,
          );
      if (rootModStamp) {
        updatedRootModified[rootMsgId] = rootModStamp;
      }
      const allMessages = this.mergeAndSortThreadMessages(rootMsg, bucket.InlineReplies, fetchedReplies);
      if (allMessages.length === 0) continue;

      const latestActivityIso = this.resolveLatestActivityIso(allMessages);
      if (latestActivityIso) {
        const existingIso = updatedActiveRoots[rootMsgId];
        if (!existingIso || Date.parse(latestActivityIso) > Date.parse(existingIso)) {
          updatedActiveRoots[rootMsgId] = latestActivityIso;
        }
      }

      if (unchangedInDelta) {
        continue;
      }

      const providerThreadId = BuildTeamsChannelThreadProviderId(params.teamId, params.channelId, rootMsgId);
      if (
        params.subscription.FilterMode === 'mentions_and_participating' &&
        !(await this.shouldIncludeThreadForMentionsFilter(
          params.ctx,
          providerThreadId,
          allMessages,
          memberRoster,
          params.selfIdentity.UserId,
        ))
      ) {
        continue;
      }

      const persisted = await this.persistChannelThread({
        ctx: params.ctx,
        teamId: params.teamId,
        channelId: params.channelId,
        rootMsgId,
        providerThreadId,
        channelModel: params.channelModel,
        messages: allMessages,
        memberRoster,
        rosterVerified,
        selfIdentity: params.selfIdentity,
        receivedAfterMs: usedPriorDelta ? 0 : params.receivedAfterMs,
        isInitialChannelSync: params.isInitialChannelSync,
        isHistoricalBackfill: params.isHistoricalBackfill || deltaRes.ResetFromGone,
        channelBaselineMs: params.channelBaselineMs,
      });
      syncedThreads += persisted.SyncedThreads;
      syncedMessages += persisted.SyncedMessages;
      newMessageIds.push(...persisted.NewMessageIDs);
      if (persisted.FirstError && !firstError) {
        firstError = persisted.FirstError;
      }
    }

    // Poll `/replies` for recently active tracked roots not emitted in this delta pass so new replies
    // to older threads are reliably captured even when Graph does not emit a root delta event.
    for (const [trackedRootId, priorLastIso] of activeRootsToPoll) {
      if (params.ctx.AbortSignal?.aborted) break;
      const priorLastMs = Date.parse(priorLastIso);
      const fetchedReplies = await this.fetchRepliesForRootMessage(
        params.accessToken,
        params.teamId,
        params.channelId,
        trackedRootId,
        params.ctx.AbortSignal,
      );
      if (fetchedReplies.length === 0) continue;

      const hasNewReply = fetchedReplies.some((r) => {
        const ms = Date.parse(r.lastModifiedDateTime || r.createdDateTime || '');
        return Number.isFinite(ms) && ms > priorLastMs;
      });
      if (!hasNewReply) continue;

      const sortedReplies = this.mergeAndSortThreadMessages(null, [], fetchedReplies);
      const newestReplyIso = this.resolveLatestActivityIso(sortedReplies);
      if (newestReplyIso && Date.parse(newestReplyIso) > priorLastMs) {
        updatedActiveRoots[trackedRootId] = newestReplyIso;
      }

      const providerThreadId = BuildTeamsChannelThreadProviderId(params.teamId, params.channelId, trackedRootId);
      if (
        params.subscription.FilterMode === 'mentions_and_participating' &&
        !(await this.shouldIncludeThreadForMentionsFilter(
          params.ctx,
          providerThreadId,
          sortedReplies,
          memberRoster,
          params.selfIdentity.UserId,
        ))
      ) {
        continue;
      }

      const persisted = await this.persistChannelThread({
        ctx: params.ctx,
        teamId: params.teamId,
        channelId: params.channelId,
        rootMsgId: trackedRootId,
        providerThreadId,
        channelModel: params.channelModel,
        messages: sortedReplies,
        memberRoster,
        rosterVerified,
        selfIdentity: params.selfIdentity,
        receivedAfterMs: 0,
        isInitialChannelSync: false,
        isHistoricalBackfill: params.isHistoricalBackfill,
        channelBaselineMs: params.channelBaselineMs,
      });
      syncedThreads += persisted.SyncedThreads;
      syncedMessages += persisted.SyncedMessages;
      newMessageIds.push(...persisted.NewMessageIDs);
      if (persisted.FirstError && !firstError) {
        firstError = persisted.FirstError;
      }
    }

    return {
      Forbidden: false,
      NotFound: false,
      ResetFromGone: deltaRes.ResetFromGone,
      SyncedThreads: syncedThreads,
      SyncedMessages: syncedMessages,
      NewMessageIDs: newMessageIds,
      NextDeltaLink: deltaRes.DeltaLink,
      NextContinueLink: deltaRes.NextContinueLink,
      UpdatedActiveRoots: pruneActiveRootsMap(
        updatedActiveRoots,
        activeCutoffMs,
        MAX_TRACKED_ACTIVE_ROOTS_PER_CHANNEL,
      ),
      NextActiveRootPollOffset: nextActiveRootPollOffset,
      UpdatedRootModified: trimStringMapEntries(updatedRootModified, MAX_ROOT_MODIFIED_ENTRIES_PER_CHANNEL),
      FirstError: firstError,
    };
  }

  private resolveLatestActivityIso(messages: ReadonlyArray<GraphChannelMessage>): string | null {
    let bestMs = Number.NEGATIVE_INFINITY;
    let bestIso: string | null = null;
    for (const msg of messages) {
      const candidate = (msg.lastModifiedDateTime || msg.createdDateTime || '').trim();
      if (!candidate) continue;
      const ms = Date.parse(candidate);
      if (Number.isFinite(ms) && ms > bestMs) {
        bestMs = ms;
        bestIso = candidate;
      }
    }
    return bestIso;
  }

  private async fetchChannelDeltaMessages(
    accessToken: string,
    teamId: string,
    channelId: string,
    existingNextLink: string | null,
    existingDeltaLink: string | null,
    abortSignal?: AbortSignal,
  ): Promise<{
    Forbidden: boolean;
    NotFound: boolean;
    ResetFromGone: boolean;
    Messages: GraphChannelMessage[];
    DeltaLink: string | null;
    NextContinueLink: string | null;
  }> {
    const baseDeltaUrl = `${GRAPH_V1_BASE_URL}/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}/messages/delta?$top=${TEAMS_CHANNEL_MESSAGES_TOP}`;
    let nextUrl: string | null = existingNextLink ?? existingDeltaLink ?? baseDeltaUrl;
    let resetFromGone = false;
    const visited = new Set<string>();
    const messages: GraphChannelMessage[] = [];
    let deltaLink: string | null = null;
    let nextContinueLink: string | null = null;

    for (let page = 0; page < MAX_CHANNEL_DELTA_PAGES && nextUrl; page++) {
      if (abortSignal?.aborted) {
        nextContinueLink = nextUrl;
        break;
      }
      if (visited.has(nextUrl)) {
        LogError(`TeamsDelegatedChannels rejected cyclic delta @odata.nextLink for '${teamId}::${channelId}'.`);
        break;
      }
      visited.add(nextUrl);

      const res = await this.fetchGraphJsonRaw<GraphPagedPayload<GraphChannelMessage>>(nextUrl, accessToken, abortSignal);
      if (!res.Ok) {
        if (res.Status === 410 && !resetFromGone && nextUrl !== baseDeltaUrl) {
          resetFromGone = true;
          visited.clear();
          nextUrl = baseDeltaUrl;
          page = -1;
          continue;
        }
        if (res.Status === 403) {
          return { Forbidden: true, NotFound: false, ResetFromGone: resetFromGone, Messages: [], DeltaLink: null, NextContinueLink: null };
        }
        if (res.Status === 404) {
          return { Forbidden: false, NotFound: true, ResetFromGone: resetFromGone, Messages: [], DeltaLink: null, NextContinueLink: null };
        }
        throw ClassifyTeamsGraphError(res.Status, res.ErrorBody ?? '', 'ChannelMessage.Read.All', res.RetryAfterSeconds);
      }

      if (Array.isArray(res.Data?.value)) {
        for (const m of res.Data.value) {
          if (m && m.id && !m.deletedDateTime && (!m.messageType || m.messageType === 'message')) {
            messages.push(m);
          }
        }
      }

      const nextLinkCandidate = this.extractTrustedNextLink(res.Data?.['@odata.nextLink'], visited);
      const deltaLinkCandidate =
        typeof res.Data?.['@odata.deltaLink'] === 'string'
          ? AssertTrustedTeamsGraphLink(res.Data['@odata.deltaLink'])
          : null;

      if (deltaLinkCandidate) {
        deltaLink = deltaLinkCandidate;
        nextUrl = null;
      } else if (nextLinkCandidate) {
        if (page === MAX_CHANNEL_DELTA_PAGES - 1) {
          nextContinueLink = nextLinkCandidate;
          nextUrl = null;
        } else {
          nextUrl = nextLinkCandidate;
        }
      } else {
        nextUrl = null;
      }
    }

    return {
      Forbidden: false,
      NotFound: false,
      ResetFromGone: resetFromGone,
      Messages: messages,
      DeltaLink: deltaLink,
      NextContinueLink: nextContinueLink,
    };
  }

  private async fetchRepliesForRootMessage(
    accessToken: string,
    teamId: string,
    channelId: string,
    rootMessageId: string,
    abortSignal?: AbortSignal,
  ): Promise<GraphChannelMessage[]> {
    const replies: GraphChannelMessage[] = [];
    const visited = new Set<string>();
    let nextUrl: string | null = `${GRAPH_V1_BASE_URL}/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(rootMessageId)}/replies?$top=${TEAMS_CHANNEL_MESSAGES_TOP}`;

    for (let page = 0; page < MAX_CHANNEL_REPLY_PAGES && nextUrl; page++) {
      if (abortSignal?.aborted || visited.has(nextUrl)) break;
      visited.add(nextUrl);

      const res = await this.fetchGraphJsonRaw<GraphPagedPayload<GraphChannelMessage>>(nextUrl, accessToken, abortSignal);
      if (!res.Ok) {
        if (res.Status === 404 || res.Status === 403) {
          break;
        }
        throw ClassifyTeamsGraphError(res.Status, res.ErrorBody ?? '', 'ChannelMessage.Read.All', res.RetryAfterSeconds);
      }
      if (Array.isArray(res.Data?.value)) {
        for (const r of res.Data.value) {
          if (r && r.id && !r.deletedDateTime && (!r.messageType || r.messageType === 'message')) {
            replies.push(r);
          }
        }
      }
      nextUrl = this.extractTrustedNextLink(res.Data?.['@odata.nextLink'], visited);
    }
    return replies;
  }

  private groupDeltaItemsByRootThread(
    messages: ReadonlyArray<GraphChannelMessage>,
  ): Map<string, { Root: GraphChannelMessage | null; InlineReplies: GraphChannelMessage[] }> {
    const map = new Map<string, { Root: GraphChannelMessage | null; InlineReplies: GraphChannelMessage[] }>();
    for (const msg of messages) {
      const msgId = msg.id?.trim();
      if (!msgId) continue;
      const replyTo = msg.replyToId?.trim() || null;
      const rootId = replyTo ?? msgId;
      let bucket = map.get(rootId);
      if (!bucket) {
        bucket = { Root: null, InlineReplies: [] };
        map.set(rootId, bucket);
      }
      if (!replyTo) {
        bucket.Root = msg;
      } else {
        bucket.InlineReplies.push(msg);
      }
    }
    return map;
  }

  private mergeAndSortThreadMessages(
    root: GraphChannelMessage | null,
    inlineReplies: ReadonlyArray<GraphChannelMessage>,
    fetchedReplies: ReadonlyArray<GraphChannelMessage>,
  ): GraphChannelMessage[] {
    const byId = new Map<string, GraphChannelMessage>();
    if (root?.id?.trim()) {
      byId.set(root.id.trim(), root);
    }
    for (const r of [...inlineReplies, ...fetchedReplies]) {
      const id = r.id?.trim();
      if (id && !byId.has(id)) {
        byId.set(id, r);
      }
    }
    return [...byId.values()].sort((a, b) => {
      const ta = a.createdDateTime ? Date.parse(a.createdDateTime) : 0;
      const tb = b.createdDateTime ? Date.parse(b.createdDateTime) : 0;
      return ta - tb;
    });
  }

  private isMessageWithinLookback(msg: GraphChannelMessage, receivedAfterMs: number): boolean {
    const createdMs = msg.createdDateTime ? Date.parse(msg.createdDateTime) : Number.NaN;
    const modifiedMs = msg.lastModifiedDateTime ? Date.parse(msg.lastModifiedDateTime) : Number.NaN;
    const latestMs =
      Number.isFinite(createdMs) && Number.isFinite(modifiedMs)
        ? Math.max(createdMs, modifiedMs)
        : Number.isFinite(modifiedMs)
          ? modifiedMs
          : createdMs;
    return !Number.isFinite(latestMs) || latestMs >= receivedAfterMs;
  }

  private async shouldIncludeThreadForMentionsFilter(
    ctx: InboxChannelProviderContext,
    providerThreadId: string,
    messages: ReadonlyArray<GraphChannelMessage>,
    memberRoster: ReturnType<typeof BuildTeamsChatParticipants>,
    selfUserId: string | null,
  ): Promise<boolean> {
    const effectiveSelfId = memberRoster.SelfUserId ?? selfUserId;
    for (const msg of messages) {
      if (messageMentionsSelf(msg, effectiveSelfId)) return true;
      if (isMessageAuthoredBySelf(msg, memberRoster, effectiveSelfId)) return true;
    }
    try {
      const rv = RunView.FromMetadataProvider(ctx.Provider);
      const isOrgShared = ctx.Account.AccountScope === 'Org Shared';
      const lookupUser = isOrgShared
        ? await WellKnownUserSource.Instance.GetSystemUserOr(ctx.Provider, ctx.Principal.ContextUser)
        : ctx.Principal.ContextUser;
      const existing = await rv.RunView<{ ID: string }>(
        {
          EntityName: 'MJ: Inbox Threads',
          Fields: ['ID'],
          ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ProviderThreadID = '${EscapeSQLString(providerThreadId)}'`,
          MaxRows: 1,
          ResultType: 'simple',
        },
        lookupUser,
      );
      return existing.Success && existing.Results.length > 0;
    } catch {
      return false;
    }
  }

  private async persistChannelThread(params: {
    ctx: InboxChannelProviderContext;
    teamId: string;
    channelId: string;
    rootMsgId: string;
    providerThreadId: string;
    channelModel: InboxDiscoverableChannelModel;
    messages: ReadonlyArray<GraphChannelMessage>;
    memberRoster: ReturnType<typeof BuildTeamsChatParticipants>;
    rosterVerified: boolean;
    selfIdentity: ReturnType<TeamsDelegatedChannelsInboxProvider['buildSelfIdentity']>;
    receivedAfterMs: number;
    isInitialChannelSync: boolean;
    isHistoricalBackfill: boolean;
    channelBaselineMs: number | null;
  }): Promise<{ SyncedThreads: number; SyncedMessages: number; NewMessageIDs: string[]; FirstError?: string }> {
    const effectiveSelfId = params.memberRoster.SelfUserId ?? params.selfIdentity.UserId;
    // Track the latest self-authored message in this thread so earlier messages are never left unread.
    let latestSelfMessageMs: number | null = null;
    let latestSelfProviderMsgId: string | null = null;
    for (const candidate of params.messages) {
      const candidateId = candidate.id?.trim();
      if (!candidateId) continue;
      if (!isMessageAuthoredBySelf(candidate, params.memberRoster, effectiveSelfId)) continue;
      const ms = candidate.createdDateTime ? Date.parse(candidate.createdDateTime) : Number.NaN;
      if (Number.isFinite(ms) && (latestSelfMessageMs === null || ms >= latestSelfMessageMs)) {
        latestSelfMessageMs = ms;
        latestSelfProviderMsgId = BuildTeamsChannelMessageProviderId(
          params.teamId,
          params.channelId,
          params.rootMsgId,
          candidateId,
        );
      }
    }
    const channelHasExternal =
      Boolean(params.channelModel.IsShared) || params.memberRoster.Participants.some((p) => p.IsExternal);
    const externalParticipants: InboxRecipient[] = params.memberRoster.Participants
      .filter((p) => p.IsExternal)
      .map((p) => ({ Name: p.Name, Address: p.Address || p.Name, Role: 'To', IsExternal: true }));

    // Only derive subject and root deep link from the actual root message (never from a reply in an incremental batch).
    const exactRootMessage = params.messages.find((m) => m.id?.trim() === params.rootMsgId) ?? null;
    const explicitRootSubject = exactRootMessage?.subject?.trim() || '';
    const rootBodyPreview = exactRootMessage
      ? (this.extractCleanMessageBody(exactRootMessage)?.PlainText ?? '').trim()
      : '';
    const rootBodyCodePoints = rootBodyPreview ? [...rootBodyPreview] : [];
    const maxFallbackSubjectChars = 100; // concise single-line title ceiling for titleless channel posts
    const truncateFallbackChars = 97; // reserves room for trailing ellipsis without splitting UTF-16 surrogate pairs
    const fallbackChannelSubject =
      rootBodyCodePoints.length > 0
        ? rootBodyCodePoints.length > maxFallbackSubjectChars
          ? `${rootBodyCodePoints.slice(0, truncateFallbackChars).join('').trimEnd()}…`
          : rootBodyPreview
        : `#${params.channelModel.Name}`;
    // Store clean post title without appending `(Team / #Channel)` — structured container
    // metadata (`containerName`, `subContainerName`, `containerDeepLinkUrl`) lives in MetadataJSON.
    const threadSubject = explicitRootSubject || fallbackChannelSubject;
    const channelDeepLinkUrl =
      ValidateSafeHttpsUrl(exactRootMessage?.webUrl) ??
      ValidateSafeHttpsUrl(params.channelModel.WebUrl) ??
      null;

    let syncedThreads = 0;
    let syncedMessages = 0;
    const newMessageIds: string[] = [];
    let firstError: string | undefined;

    for (const m of params.messages) {
      const msgId = m.id?.trim();
      if (!msgId) continue;
      const createdMs = m.createdDateTime ? Date.parse(m.createdDateTime) : Number.NaN;
      if (params.receivedAfterMs > 0 && Number.isFinite(createdMs) && createdMs < params.receivedAfterMs && msgId !== params.rootMsgId) {
        continue;
      }

      const body = this.extractCleanMessageBody(m);
      if (!body) continue;

      const senderId = m.from?.user?.id?.trim() || '';
      const rawSenderName = m.from?.user?.displayName?.trim() || '';
      const matchedMember = senderId
        ? params.memberRoster.ByUserId.get(senderId.toLowerCase())
        : rawSenderName
          ? params.memberRoster.ByNameLower.get(rawSenderName.toLowerCase())
          : undefined;
      const isSelf = isMessageAuthoredBySelf(m, params.memberRoster, effectiveSelfId);
      const isFederated = (m.from?.user?.userIdentityType ?? '').trim().toLowerCase() === 'federateduser';
      const senderName =
        rawSenderName || matchedMember?.Name || m.from?.application?.displayName?.trim() || 'Teams Participant';
      const senderAddress = isSelf ? params.selfIdentity.PrimaryEmail || matchedMember?.Address || '' : matchedMember?.Address || '';
      const senderExternal =
        isFederated ||
        (matchedMember
          ? matchedMember.IsExternal
          : ClassifyTeamsMemberIsExternal(
              { Email: senderAddress, UserIdentityType: m.from?.user?.userIdentityType ?? null, IsSelf: isSelf },
              { SelfEmailDomain: params.selfIdentity.EmailDomain, InternalDomains: params.ctx.InternalDomains ?? [] },
            ));

      const recipients: InboxRecipient[] = params.memberRoster.Participants
        .filter((p) => {
          if (senderAddress && p.Address && p.Address.toLowerCase() === senderAddress.toLowerCase()) return false;
          if (senderId && p.ExternalUserID && p.ExternalUserID.toLowerCase() === senderId.toLowerCase()) return false;
          return Boolean(p.Address || p.Name);
        })
        .map((p): InboxRecipient => ({
          Name: p.Name,
          Address: p.Address || p.Name,
          Role: 'To',
          IsExternal: p.IsExternal,
        }));

      const reactions = ParseTeamsGraphReactions(m.reactions, params.memberRoster.ByUserId, {
        UserID: effectiveSelfId,
        Email: params.selfIdentity.PrimaryEmail,
        DisplayName: params.selfIdentity.DisplayName,
      });

      const eventDate = Number.isFinite(createdMs) ? new Date(createdMs) : new Date();
      const direction: MJInboxMessageEntity['Direction'] = isSelf ? 'Outbound' : 'Inbound';
      const providerMsgId = BuildTeamsChannelMessageProviderId(params.teamId, params.channelId, params.rootMsgId, msgId);
      // Fail-closed external classification: only assert AuthoritativeIsExternal=false when the full
      // channel member roster was verified without truncation or errors.
      const authoritativeIsExternal =
        channelHasExternal || senderExternal ? true : params.rosterVerified ? false : undefined;

      const readState = ResolveTeamsChannelMessageReadState({
        IsSelf: isSelf,
        CreatedMs: createdMs,
        IsInitialChannelSync: params.isInitialChannelSync,
        IsHistoricalBackfill: params.isHistoricalBackfill,
        ChannelBaselineMs: params.channelBaselineMs,
        LatestSelfMessageMs: latestSelfMessageMs,
      });
      const messageWebUrl = ValidateSafeHttpsUrl(m.webUrl) ?? channelDeepLinkUrl;

      try {
        const res = await UpsertSyncedMessage(
          { ...params.ctx, ChannelDriver: this },
          {
            ProviderThreadID: params.providerThreadId,
            ProviderMessageID: providerMsgId,
            SourceChannelKind: 'Teams',
            Direction: direction,
            SenderName: senderName,
            SenderAddress: senderAddress || null,
            Recipients: recipients,
            Subject: threadSubject,
            AuthoritativeSubject: Boolean(explicitRootSubject),
            BodyPlainText: body.PlainText,
            BodyHTML: body.Html,
            Attachments: body.Attachments.length > 0 ? body.Attachments : undefined,
            SentAt: isSelf ? eventDate : null,
            ReceivedAt: eventDate,
            IsRead: readState.IsRead,
            HasExplicitReadState: readState.HasExplicitReadState,
            ...(latestSelfMessageMs !== null
              ? {
                  TeamsLatestConfirmedOutbound: {
                    ID: latestSelfProviderMsgId,
                    TimestampMs: latestSelfMessageMs,
                  },
                }
              : {}),
            OutboundVerified: isSelf,
            AuthoritativeIsExternal: authoritativeIsExternal,
            ThreadExternalParticipants: externalParticipants,
            ExtraMetadata: {
              containerName: params.channelModel.GroupName ?? null,
              subContainerName: params.channelModel.Name,
              ...(channelDeepLinkUrl ? { containerDeepLinkUrl: channelDeepLinkUrl } : {}),
              ...(messageWebUrl ? { webUrl: messageWebUrl } : {}),
              teamsTeamId: params.teamId,
              teamsTeamName: params.channelModel.GroupName ?? null,
              teamsChannelId: params.channelId,
              teamsChannelName: params.channelModel.Name,
              teamsRootMessageId: params.rootMsgId,
              teamsMessageId: msgId,
              isChannelReply: msgId !== params.rootMsgId,
              ...(senderId ? { teamsSenderUserId: senderId } : {}),
              ...(params.memberRoster.Participants.length > 0 ? { chatParticipants: params.memberRoster.Participants } : {}),
              reactions: reactions,
            },
          },
        );
        if (res.CreatedThread) syncedThreads++;
        if (res.CreatedMessage) {
          syncedMessages++;
          if (res.MessageID) newMessageIds.push(res.MessageID);
        }
      } catch (err) {
        if (!firstError) {
          firstError = err instanceof Error ? err.message : String(err);
        }
      }
    }

    return { SyncedThreads: syncedThreads, SyncedMessages: syncedMessages, NewMessageIDs: newMessageIds, FirstError: firstError };
  }

  private extractCleanMessageBody(m: GraphChannelMessage): {
    PlainText: string;
    Html: string | null;
    Attachments: ReturnType<typeof ParseTeamsGraphAttachments>;
  } | null {
    const rawContent = m.body?.content ?? '';
    const isHtml = (m.body?.contentType ?? '').trim().toLowerCase() === 'html';
    const attachments = ParseTeamsGraphAttachments({
      Attachments: m.attachments,
      HostedContents: m.hostedContents,
      BodyHtml: isHtml ? rawContent : null,
    });
    const hasRawAttachments = Array.isArray(m.attachments) && m.attachments.length > 0;
    const cleanedHtml = isHtml
      ? ReplaceEmptyTeamsEmojiTags(StripTeamsHostedContentImages(StripTeamsAttachmentPlaceholders(rawContent)))
      : '';
    let plainText = isHtml ? StripHtmlToPlainText(cleanedHtml) : rawContent.trim();
    if (!plainText && isHtml && attachments.length === 0) {
      plainText = ExtractTeamsImageAltFallback(cleanedHtml);
    }
    if (!plainText && attachments.length === 0 && hasRawAttachments) {
      plainText = ExtractTeamsAttachmentFallbackText(m.attachments);
    }
    if (!plainText && !cleanedHtml.trim() && attachments.length === 0 && !hasRawAttachments) {
      return null;
    }
    return {
      PlainText: plainText,
      Html: isHtml && HasVisibleHtmlContent(cleanedHtml) ? cleanedHtml : null,
      Attachments: attachments,
    };
  }

  private extractChannelParticipantsFromMessages(
    messages: ReadonlyArray<Pick<MJInboxMessageEntity, 'MetadataJSON'>> | undefined,
  ): InboxThreadParticipantRecord[] {
    if (!messages || messages.length === 0) return [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const raw = messages[i]?.MetadataJSON;
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as { chatParticipants?: InboxThreadParticipantRecord[] };
        if (Array.isArray(parsed.chatParticipants) && parsed.chatParticipants.length > 0) {
          return parsed.chatParticipants;
        }
      } catch {
        // ignore malformed metadata
      }
    }
    return [];
  }

  private buildRecipientsFromParticipants(
    participants: ReadonlyArray<InboxThreadParticipantRecord>,
    accountEmail: string,
  ): InboxRecipient[] {
    if (participants.length === 0) return [];
    const accountEmailLower = accountEmail.toLowerCase();
    const others = participants.filter((p) => {
      if (p.IsSelf === true) return false;
      if (p.IsSelf === false) return true;
      if (p.IsExternal) return true;
      const addrLower = (p.Address ?? '').trim().toLowerCase();
      return !(accountEmailLower && addrLower && addrLower === accountEmailLower);
    });
    const chosen = others.length > 0 ? others : participants;
    const seen = new Set<string>();
    const out: InboxRecipient[] = [];
    for (let i = 0; i < chosen.length; i++) {
      const p = chosen[i]!;
      const rawEmail = (p.Address ?? '').trim();
      const rawUid = (p.ExternalUserID ?? '').trim();
      const rawName = (p.Name ?? '').trim();
      const address = rawEmail || rawUid || rawName;
      if (!address) continue;
      const key = rawUid
        ? `uid:${rawUid.toLowerCase()}`
        : rawEmail
          ? `addr:${rawEmail.toLowerCase()}:ext:${p.IsExternal ? '1' : '0'}`
          : `anon:${i}:${rawName.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        Name: rawName || undefined,
        Address: address,
        ...(rawUid ? { ExternalUserID: rawUid } : {}),
        Role: 'To',
        IsExternal: Boolean(p.IsExternal),
      });
    }
    return out;
  }

  private extractTrustedNextLink(rawNext: unknown, visited: ReadonlySet<string>): string | null {
    if (typeof rawNext !== 'string' || !rawNext.trim()) return null;
    const trusted = AssertTrustedTeamsGraphLink(rawNext);
    if (!trusted || visited.has(trusted)) {
      return null;
    }
    return trusted;
  }

  private async fetchGraphJsonRaw<T>(
    url: string,
    accessToken: string,
    abortSignal?: AbortSignal,
  ): Promise<GraphFetchOutcome<T>> {
    const signals: AbortSignal[] = [AbortSignal.timeout(TEAMS_CHANNEL_FETCH_TIMEOUT_MS)];
    if (abortSignal) signals.push(abortSignal);
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0],
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      const retryAfterSeconds = ParseRetryAfterSeconds(res.headers.get('retry-after'));
      return {
        Ok: false,
        Status: res.status,
        ErrorBody: errBody,
        RetryAfterSeconds: retryAfterSeconds,
      };
    }
    const data = (await res.json()) as T;
    return { Ok: true, Status: res.status, Data: data };
  }
}
