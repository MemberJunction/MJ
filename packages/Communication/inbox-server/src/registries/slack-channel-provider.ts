import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { RunView, WellKnownUserSource } from '@memberjunction/core';
import type { MJInboxMessageEntity } from '@memberjunction/core-entities';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import {
  EmojiToSlackShortcode,
  ParseChannelSubscriptionFromSyncPolicy,
  ShouldIncludeChannel,
  SlackShortcodeToEmoji,
  UNSUPPORTED_REACTION_CAPABILITIES,
  ValidateReactionAgainstCapabilities,
  type ChannelSubscriptionConfig,
  type InboxChannelType,
  type InboxDiscoverableChannelModel,
  type InboxReactionCapabilities,
} from '@memberjunction/inbox-core';
import type { InboxRecipient } from '../crypto/inbox-crypto.js';
import {
  AudienceAwareChannelProviderBase,
  BaseInboxChannelProvider,
  InboxChannelError,
  ParseRetryAfterSeconds,
  ResolveEffectiveSyncReceivedAfter,
  UpsertSyncedMessage,
  type InboxChannelCapabilities,
  type InboxChannelProviderContext,
  type InboxChannelSyncResult,
  type InboxDiscoverableChannelsProviderResult,
  type InboxDispatchInput,
  type InboxDispatchReceipt,
  type InboxMessageReaction,
  type InboxMessageReactionInput,
  type InboxToggleReactionResult,
} from './base-channel-provider.js';
import { ParseSlackThreadProviderId } from './local-json-multisource-helpers.js';

/** Base URL for Slack Web API RPC endpoints (`reactions.add`, `conversations.list`, etc.). */
export const SLACK_WEB_API_BASE_URL = 'https://slack.com/api';

/** Bounds Slack `conversations.list` cursor pagination per discovery or sync pass. */
const MAX_SLACK_CHANNEL_LIST_PAGES = 20; // covers up to 4,000 workspace channels per sweep

/** Bounds Slack `conversations.history` pages per channel per sync sweep. */
const MAX_SLACK_HISTORY_PAGES = 5; // bounds per-channel Slack API calls (up to 500 root messages/sweep)

/** Bounds Slack `conversations.replies` pages per threaded root message. */
const MAX_SLACK_REPLY_PAGES = 5; // bounds thread reply pagination per sweep

/** Page size requested from Slack `conversations.list`. */
const SLACK_CHANNELS_PAGE_LIMIT = 200; // Slack Web API recommended page size for conversations.list

/** Page size requested from Slack `conversations.history` and `conversations.replies`. */
const SLACK_MESSAGES_PAGE_LIMIT = 100; // balanced Slack message page size respecting Tier 3 rate limits

/** HTTP timeout in milliseconds for Slack Web API calls. */
const SLACK_API_TIMEOUT_MS = 20_000; // prevents hung Slack RPC calls from exhausting sync leases

/** Maximum distinct Slack user profiles cached per sync pass. */
const MAX_SLACK_USER_CACHE_ENTRIES = 200; // caps auxiliary users.info lookups per sync sweep

/** Maximum recently active Slack root thread timestamps retained per channel in cursor. */
const MAX_SLACK_ACTIVE_ROOTS_PER_CHANNEL = 30; // bounds persisted Slack cursor JSON size per channel

/** Maximum previously tracked Slack root threads polled for new replies per channel per sweep. */
const MAX_SLACK_ACTIVE_ROOTS_POLLED_PER_SWEEP = 10; // bounds conversations.replies API calls per sweep

/** Rolling window in days during which a tracked Slack root thread is polled for new replies. */
const SLACK_ACTIVE_THREAD_POLL_WINDOW_DAYS = 14; // captures new replies on active threads from the last 2 weeks

/** Seconds per day for Slack Unix-epoch timestamp expiration math. */
const SECONDS_PER_DAY = 24 * 60 * 60; // converts day windows to Slack Unix timestamp seconds

interface SlackFileSummary {
  name?: string;
  title?: string;
  mimetype?: string;
}

/** Raw Slack message reaction object as returned by `conversations.history` / `reactions.get`. */
export interface SlackRawReaction {
  name?: string | null;
  count?: number | null;
  users?: ReadonlyArray<string> | null;
}

interface SlackConversationSummary {
  id?: string;
  name?: string;
  is_private?: boolean;
  is_shared?: boolean;
  is_ext_shared?: boolean;
  is_archived?: boolean;
  is_member?: boolean;
  num_members?: number;
  topic?: { value?: string };
  purpose?: { value?: string };
}

interface SlackApiMessage {
  type?: string;
  subtype?: string;
  ts?: string;
  thread_ts?: string;
  reply_count?: number;
  user?: string;
  bot_id?: string;
  username?: string;
  text?: string;
  files?: SlackFileSummary[];
  reactions?: SlackRawReaction[];
}

interface SlackAuthTestPayload {
  ok?: boolean;
  error?: string;
  user_id?: string;
  user?: string;
  team_id?: string;
  team?: string;
}

interface SlackConversationsListPayload {
  ok?: boolean;
  error?: string;
  needed?: string;
  channels?: SlackConversationSummary[];
  response_metadata?: { next_cursor?: string };
}

interface SlackMessagesPayload {
  ok?: boolean;
  error?: string;
  needed?: string;
  messages?: SlackApiMessage[];
  has_more?: boolean;
  response_metadata?: { next_cursor?: string };
}

interface SlackUserInfoPayload {
  ok?: boolean;
  user?: {
    id?: string;
    team_id?: string;
    name?: string;
    real_name?: string;
    is_restricted?: boolean;
    is_ultra_restricted?: boolean;
    is_stranger?: boolean;
    profile?: { display_name?: string; real_name?: string; email?: string };
  };
}

interface CachedSlackUserProfile {
  Name: string;
  Email: string | null;
  IsExternal: boolean | null;
}

interface PersistedSlackCursor {
  syncedAt?: string;
  channelLatestTs?: Record<string, string>;
  channelBackfillLatestTs?: Record<string, string>;
  channelPendingHighTs?: Record<string, string>;
  channelActiveRoots?: Record<string, Record<string, string>>;
  channelActiveRootPollOffset?: Record<string, number>;
  nextChannelStartIndex?: number;
}

function stripOuterColons(value: string): string {
  const trimmed = value.trim();
  let start = 0;
  let end = trimmed.length;
  while (start < end && trimmed[start] === ':') start++;
  while (end > start && trimmed[end - 1] === ':') end--;
  return trimmed.slice(start, end);
}

/** Resolved Slack user profile descriptor for enriching synced reaction rosters. */
export interface SlackReactionUserProfile {
  Name: string;
  Email?: string;
}

/**
 * Parse Slack Web API `message.reactions[]` entries into canonical MJ {@link InboxMessageReaction}
 * buckets using {@link SlackShortcodeToEmoji}.
 */
export function ParseSlackReactions(
  rawReactions: ReadonlyArray<SlackRawReaction> | null | undefined,
  selfSlackUserId?: string | null,
  displayNamesByUserId?: ReadonlyMap<string, string | SlackReactionUserProfile>,
): InboxMessageReaction[] {
  if (!Array.isArray(rawReactions) || rawReactions.length === 0) {
    return [];
  }
  const selfLower = (selfSlackUserId ?? '').trim().toLowerCase();
  const out: InboxMessageReaction[] = [];

  for (const raw of rawReactions) {
    const name = stripOuterColons(raw?.name ?? '');
    if (!name) continue;
    const emoji = SlackShortcodeToEmoji(name);
    const rawUsers = Array.isArray(raw.users) ? raw.users.filter((u): u is string => typeof u === 'string' && u.trim().length > 0) : [];
    const users = rawUsers.map((uid) => {
      const profile = displayNamesByUserId?.get(uid);
      const resolvedName =
        typeof profile === 'string'
          ? profile.trim() || uid
          : profile?.Name?.trim() || uid;
      const resolvedEmail = typeof profile === 'object' && profile?.Email?.trim() ? profile.Email.trim() : undefined;
      const isSelf = selfLower.length > 0 && uid.trim().toLowerCase() === selfLower;
      return {
        ID: uid,
        Name: resolvedName,
        ...(resolvedEmail ? { Email: resolvedEmail } : {}),
        ...(isSelf ? { IsSelf: true } : {}),
      };
    });
    const count = typeof raw.count === 'number' && raw.count > 0 ? raw.count : users.length;
    if (count <= 0) continue;
    const reactedByMe =
      selfLower.length > 0 && rawUsers.some((u) => u.trim().toLowerCase() === selfLower);
    out.push({
      Emoji: emoji,
      ReactionType: name,
      Count: count,
      Users: users,
      ReactedByMe: reactedByMe,
    });
  }
  return out;
}

/** Compare two Slack timestamp strings (`"<seconds>.<microseconds>"`) numerically. */
export function CompareSlackTimestamp(a: string, b: string): number {
  const [aSecStr, aFracStr = '0'] = a.trim().split('.');
  const [bSecStr, bFracStr = '0'] = b.trim().split('.');
  const aSec = Number.parseInt(aSecStr || '0', 10);
  const bSec = Number.parseInt(bSecStr || '0', 10);
  if (aSec !== bSec) return aSec - bSec;
  const maxLen = Math.max(aFracStr.length, bFracStr.length);
  const aFrac = aFracStr.padEnd(maxLen, '0');
  const bFrac = bFracStr.padEnd(maxLen, '0');
  return aFrac.localeCompare(bFrac);
}

function slackTsToDate(ts: string | undefined): Date {
  const secs = ts ? Number.parseFloat(ts) : Number.NaN;
  if (!Number.isFinite(secs) || secs <= 0) {
    return new Date();
  }
  return new Date(Math.floor(secs * 1000));
}

function slackTextMentionsUser(text: string | undefined, selfUserId: string | null): boolean {
  if (!text || !selfUserId) return false;
  const escaped = selfUserId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`<@${escaped}(?:\\|[^>]*)?>`).test(text);
}

function parsePersistedSlackCursor(
  cursorJson: string | null | undefined,
  forceFullSync: boolean,
): PersistedSlackCursor {
  if (forceFullSync || !cursorJson || !cursorJson.trim()) {
    return {
      channelLatestTs: {},
      channelBackfillLatestTs: {},
      channelPendingHighTs: {},
      channelActiveRoots: {},
      channelActiveRootPollOffset: {},
    };
  }
  try {
    const parsed: unknown = JSON.parse(cursorJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        channelLatestTs: {},
        channelBackfillLatestTs: {},
        channelPendingHighTs: {},
        channelActiveRoots: {},
        channelActiveRootPollOffset: {},
      };
    }
    const obj = parsed as Record<string, unknown>;
    const parseTsMap = (raw: unknown): Record<string, string> => {
      const out: Record<string, string> = {};
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v.trim())) {
          out[k] = v.trim();
        }
      }
      return out;
    };
    const channelActiveRoots: Record<string, Record<string, string>> = {};
    const rawActive = obj['channelActiveRoots'];
    if (rawActive && typeof rawActive === 'object' && !Array.isArray(rawActive)) {
      for (const [chId, inner] of Object.entries(rawActive as Record<string, unknown>)) {
        if (!inner || typeof inner !== 'object' || Array.isArray(inner)) continue;
        const cleanInner = parseTsMap(inner);
        if (Object.keys(cleanInner).length > 0) {
          channelActiveRoots[chId] = cleanInner;
        }
      }
    }
    const channelActiveRootPollOffset: Record<string, number> = {};
    const rawPollOffset = obj['channelActiveRootPollOffset'];
    if (rawPollOffset && typeof rawPollOffset === 'object' && !Array.isArray(rawPollOffset)) {
      for (const [k, v] of Object.entries(rawPollOffset as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isInteger(v) && v >= 0) {
          channelActiveRootPollOffset[k] = v;
        }
      }
    }
    const rawStartIdx = obj['nextChannelStartIndex'];
    return {
      syncedAt: typeof obj['syncedAt'] === 'string' ? obj['syncedAt'] : undefined,
      channelLatestTs: parseTsMap(obj['channelLatestTs']),
      channelBackfillLatestTs: parseTsMap(obj['channelBackfillLatestTs']),
      channelPendingHighTs: parseTsMap(obj['channelPendingHighTs']),
      channelActiveRoots,
      channelActiveRootPollOffset,
      nextChannelStartIndex:
        typeof rawStartIdx === 'number' && Number.isInteger(rawStartIdx) && rawStartIdx >= 0
          ? rawStartIdx
          : undefined,
    };
  } catch {
    return {
      channelLatestTs: {},
      channelBackfillLatestTs: {},
      channelPendingHighTs: {},
      channelActiveRoots: {},
      channelActiveRootPollOffset: {},
    };
  }
}

function pruneSlackActiveRoots(
  roots: Record<string, string>,
  cutoffSec: number,
  maxEntries: number,
): Record<string, string> {
  const entries = Object.entries(roots)
    .map(([rootTs, lastTs]) => ({ rootTs, lastTs, sec: Number.parseFloat(lastTs) }))
    .filter((e) => Number.isFinite(e.sec) && e.sec >= cutoffSec)
    .sort((a, b) => CompareSlackTimestamp(b.lastTs, a.lastTs))
    .slice(0, maxEntries);
  const out: Record<string, string> = {};
  for (const e of entries) {
    out[e.rootTs] = e.lastTs;
  }
  return out;
}

function resolveSlackMessagePlainText(msg: SlackApiMessage): string {
  const text = (msg.text ?? '').trim();
  if (text) return text;
  if (Array.isArray(msg.files) && msg.files.length > 0) {
    const names = msg.files
      .map((f) => (f?.title ?? f?.name ?? '').trim())
      .filter(Boolean);
    return names.length > 0 ? `[File shared in Slack: ${names.join(', ')}]` : '[File shared in Slack]';
  }
  return '';
}

function parseSlackReactionTarget(input: InboxMessageReactionInput): {
  Channel: string;
  Timestamp: string;
} {
  let channel = '';
  let timestamp = '';

  if (input.MetadataJSON) {
    try {
      const meta = JSON.parse(input.MetadataJSON) as {
        slackChannelId?: string;
        slackMessageTs?: string;
        channelId?: string;
        ts?: string;
      };
      if (meta.slackChannelId?.trim()) channel = meta.slackChannelId.trim();
      else if (meta.channelId?.trim()) channel = meta.channelId.trim();
      if (meta.slackMessageTs?.trim()) timestamp = meta.slackMessageTs.trim();
      else if (meta.ts?.trim()) timestamp = meta.ts.trim();
    } catch {
      // fall back to provider ID parsing
    }
  }

  const rawThread = input.ThreadProviderID.trim();
  if (!channel && rawThread.startsWith('slack-')) {
    const rest = rawThread.slice('slack-'.length);
    const colonIdx = rest.indexOf(':');
    channel = (colonIdx >= 0 ? rest.slice(0, colonIdx) : rest).trim();
  }

  const rawMsg = input.ProviderMessageID.trim();
  if (!timestamp && rawMsg) {
    const prefix = channel ? `slack-${channel}-` : '';
    if (prefix && rawMsg.startsWith(prefix)) {
      timestamp = rawMsg.slice(prefix.length).trim();
    } else if (rawMsg.startsWith('slack-')) {
      const parts = rawMsg.split('-');
      if (parts.length >= 3) {
        if (!channel) channel = parts[1]!.trim();
        timestamp = parts.slice(2).join('-').trim();
      }
    } else {
      timestamp = rawMsg;
    }
  }

  return { Channel: channel, Timestamp: timestamp };
}

function isSlackAuthError(errorCode: string | undefined): boolean {
  return (
    errorCode === 'invalid_auth' ||
    errorCode === 'token_revoked' ||
    errorCode === 'account_inactive' ||
    errorCode === 'not_authed' ||
    errorCode === 'token_expired'
  );
}

/**
 * First-party Slack channel provider supporting:
 * - Shared {@link ChannelSubscriptionConfig} (`all_except_suppressed` / `selected_only` / `none` + `FilterMode`)
 * - Live channel discovery (`conversations.list`) via {@link ListDiscoverableChannels}
 * - Live inbound sync (`conversations.list` + `conversations.history` + `conversations.replies`)
 * - Outbound posting/replies (`chat.postMessage`)
 * - Full unrestricted emoji reactions (`AllowedEmojis: null`) via `reactions.add` / `reactions.remove`
 */
@RegisterClass(BaseInboxChannelProvider, 'Slack')
export class SlackInboxProvider extends AudienceAwareChannelProviderBase {
  public readonly DriverClass = 'Slack';
  public readonly Capabilities: InboxChannelCapabilities = {
    Shape: 'Conversation',
    ConversationModel: 'channel-threaded',
    SupportedReplyModes: ['reply'],
    SupportsRecipientEditing: false,
    SupportsSubjectEditing: false,
    ReactionPalette: ['👍', '❤️', '😂', '🎉', '👀', '🙏'],
    SupportsQuoteReply: true,
    SupportsRichHtml: false,
    SupportsThreads: true,
    ReadState: { Granularity: 'Cursor', Bidirectional: true, CanRewind: true },
    SupportsDraftSync: false,
    SupportsAttachments: true,
    SupportsOutboundAttachments: false,
    SupportsNewConversation: false,
    SupportsCalendar: false,
    SupportsSharedMailbox: false,
    EditableMessages: true,
    PushTransport: 'SocketMode',
    CachePolicy: 'EncryptedBodyCache',
    MaxCacheDays: 90,
    DeletionSemantics: 'NativeSoftDelete',
    ExternalAudienceAware: true,
    SupportsProviderSearch: true,
    SupportsReactions: true,
    ReactionCapabilities: {
      Supported: true,
      AllowedEmojis: null,
      SupportsRemove: true,
    },
    SupportsSourceTags: false,
    SupportsSourceCorrelationMetadata: false,
    SupportsSnoozeFolderMirror: false,
  };

  public override GetReactionCapabilities(channelType: InboxChannelType): InboxReactionCapabilities {
    if (channelType === 'Slack') {
      return {
        Supported: true,
        AllowedEmojis: null,
        SupportsRemove: true,
      };
    }
    return { ...UNSUPPORTED_REACTION_CAPABILITIES };
  }

  public override async AddMessageReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    return this.toggleSlackReaction(ctx, input, 'add');
  }

  public override async RemoveMessageReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    return this.toggleSlackReaction(ctx, input, 'remove');
  }

  /**
   * Discover Slack channels the user belongs to via `conversations.list` (public + private,
   * gracefully falling back to public-only when `groups:read` has not been granted).
   */
  public override async ListDiscoverableChannels(
    ctx: InboxChannelProviderContext,
  ): Promise<InboxDiscoverableChannelsProviderResult> {
    const token = await this.resolveSlackAccessToken(ctx);
    const auth = await this.fetchSlackAuthIdentity(token, ctx.AbortSignal);
    const listRes = await this.fetchSlackJoinedChannels(token, auth.TeamID, auth.TeamName, ctx.AbortSignal);
    return {
      Channels: listRes.Channels,
      ...(listRes.MissingScopes.length > 0 ? { MissingScopes: listRes.MissingScopes } : {}),
      ...(listRes.WarningMessage ? { WarningMessage: listRes.WarningMessage } : {}),
    };
  }

  /**
   * Live inbound sync for Slack channels using shared {@link ChannelSubscriptionConfig}
   * (`all_except_suppressed` / `selected_only` / `none` + `FilterMode`) via
   * `conversations.list` + `conversations.history` + `conversations.replies`.
   */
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

    const token = await this.resolveSlackAccessToken(ctx);
    const auth = await this.fetchSlackAuthIdentity(token, ctx.AbortSignal);
    const listRes = await this.fetchSlackJoinedChannels(token, auth.TeamID, auth.TeamName, ctx.AbortSignal);

    if (listRes.Channels.length === 0 && listRes.MissingScopes.includes('channels:read')) {
      const msg =
        listRes.WarningMessage ??
        'Slack channel sync requires the channels:read scope. Reconnect your Slack account in My Connected Accounts.';
      return {
        SyncedThreads: 0,
        SyncedMessages: 0,
        NextCursorJSON: ctx.Account.SyncCursorJSON ?? null,
        NewMessageIDs: [],
        ErrorMessage: msg,
        ErrorHealthStatus: 'Reauth Required',
        MissingScopes: listRes.MissingScopes,
        ScopeStatusMessage: msg,
      };
    }

    const subscribed = listRes.Channels.filter((ch) => ShouldIncludeChannel(ch.ID, subscription));
    const priorCursor = parsePersistedSlackCursor(ctx.Account.SyncCursorJSON, forceFullSync);

    // Carry forward all prior per-channel cursors so channels temporarily missing from discovery
    // never lose their latest timestamp or in-progress backfill window.
    const nextChannelLatestTs: Record<string, string> = { ...(priorCursor.channelLatestTs ?? {}) };
    const nextBackfillLatestTs: Record<string, string> = { ...(priorCursor.channelBackfillLatestTs ?? {}) };
    const nextPendingHighTs: Record<string, string> = { ...(priorCursor.channelPendingHighTs ?? {}) };
    const nextActiveRoots: Record<string, Record<string, string>> = {};
    for (const [chId, roots] of Object.entries(priorCursor.channelActiveRoots ?? {})) {
      nextActiveRoots[chId] = { ...roots };
    }
    const nextActiveRootPollOffset: Record<string, number> = { ...(priorCursor.channelActiveRootPollOffset ?? {}) };

    const serializeCursor = (nextStartIndex?: number): string => {
      const hasPendingBackfill = Object.keys(nextBackfillLatestTs).length > 0;
      const syncedAtValue = hasPendingBackfill ? priorCursor.syncedAt : new Date().toISOString();
      return JSON.stringify({
        ...(syncedAtValue ? { syncedAt: syncedAtValue } : {}),
        channelLatestTs: nextChannelLatestTs,
        ...(hasPendingBackfill ? { channelBackfillLatestTs: nextBackfillLatestTs } : {}),
        ...(Object.keys(nextPendingHighTs).length > 0 ? { channelPendingHighTs: nextPendingHighTs } : {}),
        ...(Object.keys(nextActiveRoots).length > 0 ? { channelActiveRoots: nextActiveRoots } : {}),
        ...(Object.keys(nextActiveRootPollOffset).length > 0 ? { channelActiveRootPollOffset: nextActiveRootPollOffset } : {}),
        ...(typeof nextStartIndex === 'number' && nextStartIndex > 0 ? { nextChannelStartIndex: nextStartIndex } : {}),
      });
    };

    if (subscribed.length === 0) {
      return {
        SyncedThreads: 0,
        SyncedMessages: 0,
        NextCursorJSON: serializeCursor(0),
        NewMessageIDs: [],
      };
    }

    const receivedAfter = ResolveEffectiveSyncReceivedAfter(
      ctx.Account.SyncCursorJSON,
      ctx.Account.SyncPolicyJSON,
      forceFullSync,
      ctx.MaxSyncLookbackDays,
    );
    const defaultOldestTs = (receivedAfter.getTime() / 1000).toFixed(6);
    const userCache = new Map<string, CachedSlackUserProfile>();

    let syncedThreads = 0;
    let syncedMessages = 0;
    const newMessageIds: string[] = [];
    let channelsAttempted = 0;
    let channelsMissingScope = 0;
    let channelsSucceeded = 0;
    let firstError: string | undefined;
    let partialHealthStatus: 'Throttled' | 'Disconnected' | undefined;
    let partialRetryAfterSeconds: number | undefined;

    const totalChannels = subscribed.length;
    const startOffset =
      typeof priorCursor.nextChannelStartIndex === 'number' && priorCursor.nextChannelStartIndex >= 0
        ? priorCursor.nextChannelStartIndex % totalChannels
        : 0;
    let nextStartIndex = 0;

    for (let step = 0; step < totalChannels; step++) {
      const idx = (startOffset + step) % totalChannels;
      const channel = subscribed[idx]!;
      if (ctx.AbortSignal?.aborted) {
        nextStartIndex = idx;
        break;
      }
      channelsAttempted++;
      const oldestTs = nextChannelLatestTs[channel.ID] ?? defaultOldestTs;
      const backfillUpperBoundTs = nextBackfillLatestTs[channel.ID] ?? null;

      let syncCh: Awaited<ReturnType<SlackInboxProvider['syncSingleSlackChannel']>>;
      try {
        syncCh = await this.syncSingleSlackChannel({
          ctx,
          token,
          channel,
          oldestTs,
          latestUpperBoundTs: backfillUpperBoundTs,
          selfUserId: auth.UserID,
          selfDisplayName: auth.UserName,
          authTeamId: auth.TeamID,
          subscription,
          userCache,
          priorActiveRoots: nextActiveRoots[channel.ID] ?? {},
          priorActiveRootPollOffset: nextActiveRootPollOffset[channel.ID] ?? 0,
        });
      } catch (err) {
        if (err instanceof InboxChannelError) {
          if (err.HealthStatus === 'Reauth Required') {
            throw err;
          }
          if (err.HealthStatus === 'Throttled' || err.HealthStatus === 'Disconnected') {
            firstError = err.message;
            partialHealthStatus = err.HealthStatus;
            partialRetryAfterSeconds = err.RetryAfterSeconds;
            nextStartIndex = channelsSucceeded > 0 ? idx : (idx + 1) % totalChannels;
            break;
          }
        }
        if (!firstError) {
          firstError = err instanceof Error ? err.message : String(err);
        }
        continue;
      }

      if (syncCh.MissingScope) {
        channelsMissingScope++;
        continue;
      }
      channelsSucceeded++;
      syncedThreads += syncCh.SyncedThreads;
      syncedMessages += syncCh.SyncedMessages;
      newMessageIds.push(...syncCh.NewMessageIDs);

      // Cursor advancement: if history pagination hit MAX_SLACK_HISTORY_PAGES with `has_more=true`,
      // hold `channelLatestTs` steady and persist `channelBackfillLatestTs` (oldest ts fetched) +
      // `channelPendingHighTs` (newest ts observed) so the next sweep drains the older window cleanly.
      if (syncCh.Truncated && syncCh.OldestFetchedTs) {
        nextBackfillLatestTs[channel.ID] = syncCh.OldestFetchedTs;
        const priorPending = nextPendingHighTs[channel.ID];
        if (syncCh.LatestTs && (!priorPending || CompareSlackTimestamp(syncCh.LatestTs, priorPending) > 0)) {
          nextPendingHighTs[channel.ID] = syncCh.LatestTs;
        }
      } else {
        const candidates = [
          nextChannelLatestTs[channel.ID],
          nextPendingHighTs[channel.ID],
          syncCh.LatestTs ?? undefined,
        ].filter((v): v is string => Boolean(v));
        if (candidates.length > 0) {
          candidates.sort(CompareSlackTimestamp);
          nextChannelLatestTs[channel.ID] = candidates[candidates.length - 1]!;
        }
        delete nextBackfillLatestTs[channel.ID];
        delete nextPendingHighTs[channel.ID];
      }

      if (Object.keys(syncCh.UpdatedActiveRoots).length > 0) {
        nextActiveRoots[channel.ID] = syncCh.UpdatedActiveRoots;
        if (syncCh.NextActiveRootPollOffset > 0) {
          nextActiveRootPollOffset[channel.ID] = syncCh.NextActiveRootPollOffset;
        } else {
          delete nextActiveRootPollOffset[channel.ID];
        }
      } else {
        delete nextActiveRoots[channel.ID];
        delete nextActiveRootPollOffset[channel.ID];
      }
      if (syncCh.FirstError && !firstError) {
        firstError = syncCh.FirstError;
      }
    }

    if (
      !partialHealthStatus &&
      channelsAttempted > 0 &&
      channelsSucceeded === 0 &&
      channelsMissingScope === channelsAttempted
    ) {
      const msg =
        'Slack channel history sync requires the channels:history (and groups:history for private channels) scope. Reconnect Slack in My Connected Accounts.';
      return {
        SyncedThreads: 0,
        SyncedMessages: 0,
        NextCursorJSON: ctx.Account.SyncCursorJSON ?? null,
        NewMessageIDs: [],
        ErrorMessage: msg,
        ErrorHealthStatus: 'Reauth Required',
        MissingScopes: ['channels:history'],
        ScopeStatusMessage: msg,
      };
    }

    return {
      SyncedThreads: syncedThreads,
      SyncedMessages: syncedMessages,
      NextCursorJSON: serializeCursor(nextStartIndex),
      NewMessageIDs: newMessageIds,
      ...(firstError
        ? {
            ErrorMessage: firstError,
            ...(partialHealthStatus ? { ErrorHealthStatus: partialHealthStatus } : {}),
            ...(typeof partialRetryAfterSeconds === 'number' ? { RetryAfterSeconds: partialRetryAfterSeconds } : {}),
          }
        : {}),
    };
  }

  public async DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    if (input.Attachments && input.Attachments.length > 0) {
      throw new InboxChannelError(
        'SlackInboxProvider.DispatchMessage does not yet support outbound file attachments.',
        'Healthy',
        'Definite',
      );
    }
    const token = await this.resolveSlackAccessToken(ctx);
    const parsedThread = input.ThreadProviderID ? ParseSlackThreadProviderId(input.ThreadProviderID) : null;
    const target = parseSlackReactionTarget({
      ThreadProviderID: input.ThreadProviderID ?? '',
      ProviderMessageID: input.ReplyToProviderMessageID ?? '',
      Emoji: '',
    });
    const channelId =
      input.ComposeTarget?.Source === 'Slack'
        ? input.ComposeTarget.ChannelID.trim()
        : parsedThread?.ChannelID || target.Channel;
    const threadTs =
      input.ComposeTarget?.Source === 'Slack'
        ? input.ComposeTarget.ThreadTs ?? null
        : parsedThread?.ThreadTs ?? null;
    if (!channelId) {
      throw new InboxChannelError('Slack dispatch requires a target Slack channel ID.', 'Healthy', 'Definite');
    }
    const res = await fetch(`${SLACK_WEB_API_BASE_URL}/chat.postMessage`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({
        channel: channelId,
        text: input.BodyPlainText,
        ...(threadTs ? { thread_ts: threadTs } : {}),
      }),
    });
    const payload = (await res.json().catch(() => ({}))) as { ok?: boolean; ts?: string; error?: string };
    if (!res.ok || !payload.ok || !payload.ts) {
      const isThrottled = res.status === 429 || payload.error === 'ratelimited';
      const retryAfterSeconds = isThrottled ? ParseRetryAfterSeconds(res.headers.get('retry-after')) : undefined;
      const health = isThrottled
        ? 'Throttled'
        : isSlackAuthError(payload.error)
          ? 'Reauth Required'
          : 'Disconnected';
      throw new InboxChannelError(
        `Slack chat.postMessage failed: ${payload.error || `HTTP ${res.status}`}`,
        health,
        'Definite',
        retryAfterSeconds,
      );
    }
    const effectiveThreadId = input.ThreadProviderID?.trim() || `slack-${channelId}::${threadTs ?? payload.ts}`;
    return {
      ProviderMessageID: `slack-${channelId}-${payload.ts}`,
      ProviderThreadID: effectiveThreadId,
      SentAt: new Date().toISOString(),
    };
  }

  private async fetchSlackAuthIdentity(
    token: string,
    abortSignal?: AbortSignal,
  ): Promise<{ UserID: string | null; UserName: string | null; TeamID: string | null; TeamName: string | null }> {
    const payload = await this.callSlackGetApi<SlackAuthTestPayload>('auth.test', {}, token, abortSignal);
    return {
      UserID: payload.user_id?.trim() || null,
      UserName: payload.user?.trim() || null,
      TeamID: payload.team_id?.trim() || null,
      TeamName: payload.team?.trim() || null,
    };
  }

  private async fetchSlackJoinedChannels(
    token: string,
    teamId: string | null,
    teamName: string | null,
    abortSignal?: AbortSignal,
  ): Promise<{
    Channels: InboxDiscoverableChannelModel[];
    MissingScopes: string[];
    WarningMessage?: string;
  }> {
    let types = 'public_channel,private_channel';
    const missingScopes: string[] = [];
    let warningMessage: string | undefined;

    const firstAttempt = await this.fetchSlackChannelPages(token, types, teamId, teamName, abortSignal);
    if (firstAttempt.MissingScope) {
      if (firstAttempt.MissingScope === 'groups:read') {
        missingScopes.push('groups:read');
        warningMessage =
          'Private Slack channels are hidden because the groups:read scope has not been granted. Showing public channels.';
        types = 'public_channel';
        const publicOnly = await this.fetchSlackChannelPages(token, types, teamId, teamName, abortSignal);
        if (publicOnly.MissingScope) {
          return {
            Channels: [],
            MissingScopes: [...new Set([...missingScopes, publicOnly.MissingScope])],
            WarningMessage: `Slack channel discovery requires '${publicOnly.MissingScope}'. Reconnect Slack in My Connected Accounts.`,
          };
        }
        return { Channels: publicOnly.Channels, MissingScopes: missingScopes, WarningMessage: warningMessage };
      }
      return {
        Channels: [],
        MissingScopes: [firstAttempt.MissingScope],
        WarningMessage: `Slack channel discovery requires '${firstAttempt.MissingScope}'. Reconnect Slack in My Connected Accounts.`,
      };
    }

    return { Channels: firstAttempt.Channels, MissingScopes: missingScopes, WarningMessage: warningMessage };
  }

  private async fetchSlackChannelPages(
    token: string,
    types: string,
    teamId: string | null,
    teamName: string | null,
    abortSignal?: AbortSignal,
  ): Promise<{ Channels: InboxDiscoverableChannelModel[]; MissingScope?: string }> {
    const out: InboxDiscoverableChannelModel[] = [];
    const seen = new Set<string>();
    let cursor = '';

    for (let page = 0; page < MAX_SLACK_CHANNEL_LIST_PAGES; page++) {
      if (abortSignal?.aborted) break;
      const params: Record<string, string> = {
        types,
        exclude_archived: 'true',
        limit: String(SLACK_CHANNELS_PAGE_LIMIT),
      };
      if (cursor) params['cursor'] = cursor;

      const raw = await this.callSlackGetApiRaw<SlackConversationsListPayload>('conversations.list', params, token, abortSignal);
      if (raw.MissingScope) {
        return { Channels: [], MissingScope: raw.MissingScope };
      }
      const list = Array.isArray(raw.Payload.channels) ? raw.Payload.channels : [];
      for (const ch of list) {
        const id = ch.id?.trim();
        if (!id || seen.has(id) || ch.is_archived || !ch.is_member) continue;
        seen.add(id);
        out.push({
          ID: id,
          Name: (ch.name ?? id).trim(),
          GroupID: teamId ?? 'slack-workspace',
          GroupName: teamName ?? 'Slack Workspace',
          Description: ch.purpose?.value?.trim() || ch.topic?.value?.trim() || null,
          IsPrivate: Boolean(ch.is_private),
          IsShared: Boolean(ch.is_ext_shared || ch.is_shared),
          IsArchived: Boolean(ch.is_archived),
          IsMember: Boolean(ch.is_member),
          MemberCount: typeof ch.num_members === 'number' ? ch.num_members : null,
        });
      }

      const nextCursor = raw.Payload.response_metadata?.next_cursor?.trim() ?? '';
      if (!nextCursor) break;
      cursor = nextCursor;
    }

    out.sort((a, b) => a.Name.localeCompare(b.Name));
    return { Channels: out };
  }

  private async syncSingleSlackChannel(params: {
    ctx: InboxChannelProviderContext;
    token: string;
    channel: InboxDiscoverableChannelModel;
    oldestTs: string;
    latestUpperBoundTs: string | null;
    selfUserId: string | null;
    selfDisplayName: string | null;
    authTeamId: string | null;
    subscription: ChannelSubscriptionConfig;
    userCache: Map<string, CachedSlackUserProfile>;
    priorActiveRoots: Record<string, string>;
    priorActiveRootPollOffset: number;
  }): Promise<{
    MissingScope: boolean;
    Truncated: boolean;
    OldestFetchedTs: string | null;
    SyncedThreads: number;
    SyncedMessages: number;
    NewMessageIDs: string[];
    LatestTs: string | null;
    UpdatedActiveRoots: Record<string, string>;
    NextActiveRootPollOffset: number;
    FirstError?: string;
  }> {
    const historyMsgs: SlackApiMessage[] = [];
    let cursor = '';
    let truncated = false;
    for (let page = 0; page < MAX_SLACK_HISTORY_PAGES; page++) {
      if (params.ctx.AbortSignal?.aborted) {
        truncated = true;
        break;
      }
      const query: Record<string, string> = {
        channel: params.channel.ID,
        oldest: params.oldestTs,
        inclusive: 'false',
        limit: String(SLACK_MESSAGES_PAGE_LIMIT),
      };
      if (params.latestUpperBoundTs) {
        query['latest'] = params.latestUpperBoundTs;
      }
      if (cursor) query['cursor'] = cursor;
      const raw = await this.callSlackGetApiRaw<SlackMessagesPayload>(
        'conversations.history',
        query,
        params.token,
        params.ctx.AbortSignal,
      );
      if (raw.MissingScope) {
        return {
          MissingScope: true,
          Truncated: false,
          OldestFetchedTs: null,
          SyncedThreads: 0,
          SyncedMessages: 0,
          NewMessageIDs: [],
          LatestTs: null,
          UpdatedActiveRoots: params.priorActiveRoots,
          NextActiveRootPollOffset: params.priorActiveRootPollOffset,
        };
      }
      if (raw.NonFatalChannelError) {
        return {
          MissingScope: false,
          Truncated: false,
          OldestFetchedTs: null,
          SyncedThreads: 0,
          SyncedMessages: 0,
          NewMessageIDs: [],
          LatestTs: null,
          UpdatedActiveRoots: params.priorActiveRoots,
          NextActiveRootPollOffset: params.priorActiveRootPollOffset,
        };
      }
      if (Array.isArray(raw.Payload.messages)) {
        historyMsgs.push(...raw.Payload.messages);
      }
      const nextCursor = raw.Payload.response_metadata?.next_cursor?.trim() ?? '';
      if (!raw.Payload.has_more || !nextCursor) {
        truncated = false;
        break;
      }
      if (page === MAX_SLACK_HISTORY_PAGES - 1) {
        truncated = true;
        break;
      }
      cursor = nextCursor;
    }

    let syncedThreads = 0;
    let syncedMessages = 0;
    const newMessageIds: string[] = [];
    let latestTs: string | null = null;
    let oldestFetchedTs: string | null = null;
    let firstError: string | undefined;

    const recordTs = (ts: string | undefined): void => {
      const cleaned = ts?.trim();
      if (!cleaned) return;
      if (!latestTs || CompareSlackTimestamp(cleaned, latestTs) > 0) {
        latestTs = cleaned;
      }
    };

    const recordHistoryWindowBounds = (ts: string | undefined): void => {
      const cleaned = ts?.trim();
      if (!cleaned) return;
      recordTs(cleaned);
      if (!oldestFetchedTs || CompareSlackTimestamp(cleaned, oldestFetchedTs) < 0) {
        oldestFetchedTs = cleaned;
      }
    };

    const updatedActiveRoots: Record<string, string> = { ...params.priorActiveRoots };
    const processedRootTs = new Set<string>();

    for (const msg of historyMsgs) {
      if (params.ctx.AbortSignal?.aborted) break;
      const msgTs = msg.ts?.trim();
      if (!msgTs) continue;
      // Record every history message's timestamp before skipping non-conversational subtypes
      // so windows containing only join/topic events still advance the cursor cleanly.
      recordHistoryWindowBounds(msgTs);
      if (msg.subtype && msg.subtype !== 'thread_broadcast' && msg.subtype !== 'file_share') {
        continue;
      }

      // For `thread_broadcast` replies (`thread_ts !== ts`), attach to the true parent root thread
      // rather than creating a conflicting orphan thread keyed by the reply timestamp.
      const parentThreadTs = msg.thread_ts?.trim();
      const isBroadcastReply = Boolean(parentThreadTs && parentThreadTs !== msgTs);
      const effectiveRootTs = isBroadcastReply ? parentThreadTs! : msgTs;
      if (processedRootTs.has(effectiveRootTs)) {
        continue;
      }
      processedRootTs.add(effectiveRootTs);

      let threadMessages: SlackApiMessage[] = [msg];
      let maxThreadTs = msgTs;
      const needsRepliesFetch =
        isBroadcastReply || (typeof msg.reply_count === 'number' && msg.reply_count > 0);
      if (needsRepliesFetch) {
        const replies = await this.fetchSlackReplies(
          params.token,
          params.channel.ID,
          effectiveRootTs,
          params.ctx.AbortSignal,
        );
        const byTs = new Map<string, SlackApiMessage>([[msgTs, msg]]);
        for (const r of replies) {
          const rTs = r.ts?.trim();
          if (rTs) {
            byTs.set(rTs, r);
            // Do NOT advance channelLatestTs from replies fetched after conversations.history:
            // advancing past conversations.history's snapshot could skip concurrent root posts.
            // Reply progress is tracked independently per thread in channelActiveRoots.
            if (CompareSlackTimestamp(rTs, maxThreadTs) > 0) {
              maxThreadTs = rTs;
            }
          }
        }
        threadMessages = [...byTs.values()].sort((a, b) => CompareSlackTimestamp(a.ts ?? '0', b.ts ?? '0'));
      }

      const prevTrackedTs = updatedActiveRoots[effectiveRootTs];
      if (!prevTrackedTs || CompareSlackTimestamp(maxThreadTs, prevTrackedTs) > 0) {
        updatedActiveRoots[effectiveRootTs] = maxThreadTs;
      }

      const providerThreadId = `slack-${params.channel.ID}::${effectiveRootTs}`;
      if (
        params.subscription.FilterMode === 'mentions_and_participating' &&
        !(await this.shouldIncludeSlackThreadForMentions(params.ctx, providerThreadId, threadMessages, params.selfUserId))
      ) {
        continue;
      }

      const persisted = await this.persistSlackThread(
        params.ctx,
        params.token,
        params.channel,
        effectiveRootTs,
        providerThreadId,
        threadMessages,
        params.selfUserId,
        params.selfDisplayName,
        params.authTeamId,
        params.userCache,
      );
      syncedThreads += persisted.SyncedThreads;
      syncedMessages += persisted.SyncedMessages;
      newMessageIds.push(...persisted.NewMessageIDs);
      if (persisted.FirstError && !firstError) {
        firstError = persisted.FirstError;
      }
    }

    // Poll `conversations.replies` for recently active tracked roots not seen in `conversations.history`,
    // rotating through all tracked roots via a persisted offset so threads ranked 11..30 are never starved.
    const activeCutoffSec = Math.floor(Date.now() / 1000) - SLACK_ACTIVE_THREAD_POLL_WINDOW_DAYS * SECONDS_PER_DAY;
    const eligibleTrackedRoots = Object.entries(params.priorActiveRoots)
      .filter(([rootTs, lastTs]) => {
        if (processedRootTs.has(rootTs)) return false;
        const sec = Number.parseFloat(lastTs);
        return Number.isFinite(sec) && sec >= activeCutoffSec;
      })
      .sort((a, b) => CompareSlackTimestamp(a[0], b[0]));
    const trackedRootsToPoll: Array<[string, string]> = [];
    let nextActiveRootPollOffset = 0;
    if (eligibleTrackedRoots.length > 0) {
      const startIdx = params.priorActiveRootPollOffset % eligibleTrackedRoots.length;
      const pollCount = Math.min(MAX_SLACK_ACTIVE_ROOTS_POLLED_PER_SWEEP, eligibleTrackedRoots.length);
      for (let i = 0; i < pollCount; i++) {
        trackedRootsToPoll.push(eligibleTrackedRoots[(startIdx + i) % eligibleTrackedRoots.length]!);
      }
      nextActiveRootPollOffset = (startIdx + pollCount) % eligibleTrackedRoots.length;
    }

    for (const [trackedRootTs, priorLastTs] of trackedRootsToPoll) {
      if (params.ctx.AbortSignal?.aborted) break;
      const replies = await this.fetchSlackReplies(
        params.token,
        params.channel.ID,
        trackedRootTs,
        params.ctx.AbortSignal,
        priorLastTs,
      );
      const newReplies = replies.filter(
        (r) => Boolean(r.ts?.trim()) && CompareSlackTimestamp(r.ts!.trim(), priorLastTs) > 0,
      );
      if (newReplies.length === 0) continue;

      const sortedReplies = [...newReplies].sort((a, b) => CompareSlackTimestamp(a.ts ?? '0', b.ts ?? '0'));
      const newestReplyTs = sortedReplies[sortedReplies.length - 1]?.ts?.trim();
      if (newestReplyTs && CompareSlackTimestamp(newestReplyTs, priorLastTs) > 0) {
        updatedActiveRoots[trackedRootTs] = newestReplyTs;
      }

      const providerThreadId = `slack-${params.channel.ID}::${trackedRootTs}`;
      if (
        params.subscription.FilterMode === 'mentions_and_participating' &&
        !(await this.shouldIncludeSlackThreadForMentions(params.ctx, providerThreadId, sortedReplies, params.selfUserId))
      ) {
        continue;
      }

      const persisted = await this.persistSlackThread(
        params.ctx,
        params.token,
        params.channel,
        trackedRootTs,
        providerThreadId,
        sortedReplies,
        params.selfUserId,
        params.selfDisplayName,
        params.authTeamId,
        params.userCache,
      );
      syncedThreads += persisted.SyncedThreads;
      syncedMessages += persisted.SyncedMessages;
      newMessageIds.push(...persisted.NewMessageIDs);
      if (persisted.FirstError && !firstError) {
        firstError = persisted.FirstError;
      }
    }

    return {
      MissingScope: false,
      Truncated: truncated,
      OldestFetchedTs: oldestFetchedTs,
      SyncedThreads: syncedThreads,
      SyncedMessages: syncedMessages,
      NewMessageIDs: newMessageIds,
      LatestTs: latestTs,
      UpdatedActiveRoots: pruneSlackActiveRoots(
        updatedActiveRoots,
        activeCutoffSec,
        MAX_SLACK_ACTIVE_ROOTS_PER_CHANNEL,
      ),
      NextActiveRootPollOffset: nextActiveRootPollOffset,
      FirstError: firstError,
    };
  }

  private async fetchSlackReplies(
    token: string,
    channelId: string,
    rootTs: string,
    abortSignal?: AbortSignal,
    oldestTs?: string,
  ): Promise<SlackApiMessage[]> {
    const out: SlackApiMessage[] = [];
    let cursor = '';
    for (let page = 0; page < MAX_SLACK_REPLY_PAGES; page++) {
      if (abortSignal?.aborted) break;
      const query: Record<string, string> = {
        channel: channelId,
        ts: rootTs,
        limit: String(SLACK_MESSAGES_PAGE_LIMIT),
      };
      if (oldestTs) {
        query['oldest'] = oldestTs;
        query['inclusive'] = 'false';
      }
      if (cursor) query['cursor'] = cursor;
      const raw = await this.callSlackGetApiRaw<SlackMessagesPayload>(
        'conversations.replies',
        query,
        token,
        abortSignal,
      );
      if (raw.MissingScope || raw.NonFatalChannelError) break;
      if (Array.isArray(raw.Payload.messages)) {
        out.push(...raw.Payload.messages);
      }
      const nextCursor = raw.Payload.response_metadata?.next_cursor?.trim() ?? '';
      if (!raw.Payload.has_more || !nextCursor) break;
      cursor = nextCursor;
    }
    return out;
  }

  private async shouldIncludeSlackThreadForMentions(
    ctx: InboxChannelProviderContext,
    providerThreadId: string,
    messages: ReadonlyArray<SlackApiMessage>,
    selfUserId: string | null,
  ): Promise<boolean> {
    const selfLower = (selfUserId ?? '').trim().toLowerCase();
    for (const msg of messages) {
      if (selfLower && (msg.user ?? '').trim().toLowerCase() === selfLower) return true;
      if (slackTextMentionsUser(msg.text, selfUserId)) return true;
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

  private async persistSlackThread(
    ctx: InboxChannelProviderContext,
    token: string,
    channel: InboxDiscoverableChannelModel,
    rootTs: string,
    providerThreadId: string,
    messages: ReadonlyArray<SlackApiMessage>,
    selfUserId: string | null,
    selfDisplayName: string | null,
    authTeamId: string | null,
    userCache: Map<string, CachedSlackUserProfile>,
  ): Promise<{ SyncedThreads: number; SyncedMessages: number; NewMessageIDs: string[]; FirstError?: string }> {
    let syncedThreads = 0;
    let syncedMessages = 0;
    const newMessageIds: string[] = [];
    let firstError: string | undefined;

    const subject = channel.GroupName ? `#${channel.Name} (${channel.GroupName})` : `#${channel.Name}`;
    const displayNamesByUserId = new Map<string, string>();
    for (const [uid, info] of userCache.entries()) {
      displayNamesByUserId.set(uid, info.Name);
    }

    for (const msg of messages) {
      const ts = msg.ts?.trim();
      const plainText = resolveSlackMessagePlainText(msg);
      if (!ts || !plainText) continue;

      const userId = msg.user?.trim() || '';
      const isSelf = Boolean(selfUserId && userId && userId.toLowerCase() === selfUserId.toLowerCase());
      const resolvedUser = userId
        ? await this.resolveSlackUserProfile(token, userId, authTeamId, userCache, ctx.AbortSignal)
        : null;
      if (resolvedUser && userId) {
        displayNamesByUserId.set(userId, resolvedUser.Name);
      }

      const senderName = isSelf
        ? selfDisplayName || resolvedUser?.Name || ctx.Principal.ContextUser.Name || 'You'
        : resolvedUser?.Name || msg.username?.trim() || userId || 'Slack User';
      const senderAddress = resolvedUser?.Email || (userId ? `${userId}@slack.local` : null);
      const senderIsExternal = !isSelf && resolvedUser?.IsExternal === true;
      const senderClassificationVerified = isSelf || !userId || resolvedUser?.IsExternal !== null;
      const authoritativeIsExternal =
        channel.IsShared || senderIsExternal ? true : senderClassificationVerified ? false : undefined;
      const eventDate = slackTsToDate(ts);
      const direction: MJInboxMessageEntity['Direction'] = isSelf ? 'Outbound' : 'Inbound';
      const recipients: InboxRecipient[] = [
        {
          Name: `#${channel.Name}`,
          Address: `slack-channel:${channel.ID}`,
          Role: 'To',
          IsExternal: Boolean(channel.IsShared || senderIsExternal),
        },
      ];
      const externalParticipants: InboxRecipient[] = senderIsExternal
        ? [{ Name: senderName, Address: senderAddress || userId, Role: 'To', IsExternal: true }]
        : [];
      const reactions = ParseSlackReactions(msg.reactions, selfUserId, displayNamesByUserId);

      try {
        const res = await UpsertSyncedMessage(
          { ...ctx, ChannelDriver: this },
          {
            ProviderThreadID: providerThreadId,
            ProviderMessageID: `slack-${channel.ID}-${ts}`,
            SourceChannelKind: 'Slack',
            Direction: direction,
            SenderName: senderName,
            SenderAddress: senderAddress,
            Recipients: recipients,
            Subject: subject,
            BodyPlainText: plainText,
            BodyHTML: null,
            SentAt: isSelf ? eventDate : null,
            ReceivedAt: eventDate,
            IsRead: isSelf,
            HasExplicitReadState: isSelf,
            OutboundVerified: isSelf,
            AuthoritativeIsExternal: authoritativeIsExternal,
            ...(externalParticipants.length > 0 ? { ThreadExternalParticipants: externalParticipants } : {}),
            ExtraMetadata: {
              slackChannelId: channel.ID,
              slackChannelName: channel.Name,
              slackMessageTs: ts,
              slackThreadTs: rootTs,
              ...(userId ? { slackSenderUserId: userId } : {}),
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

  private async resolveSlackUserProfile(
    token: string,
    userId: string,
    authTeamId: string | null,
    cache: Map<string, CachedSlackUserProfile>,
    abortSignal?: AbortSignal,
  ): Promise<CachedSlackUserProfile> {
    const existing = cache.get(userId);
    if (existing) return existing;
    if (cache.size >= MAX_SLACK_USER_CACHE_ENTRIES) {
      return { Name: userId, Email: null, IsExternal: null };
    }
    try {
      const raw = await this.callSlackGetApiRaw<SlackUserInfoPayload>('users.info', { user: userId }, token, abortSignal);
      if (raw.Payload.ok && raw.Payload.user) {
        const u = raw.Payload.user;
        const name =
          u.profile?.display_name?.trim() ||
          u.profile?.real_name?.trim() ||
          u.real_name?.trim() ||
          u.name?.trim() ||
          userId;
        const email = u.profile?.email?.trim() || null;
        const isExternal = Boolean(
          u.is_restricted ||
            u.is_ultra_restricted ||
            u.is_stranger ||
            (authTeamId && u.team_id && u.team_id.trim() !== authTeamId),
        );
        const entry: CachedSlackUserProfile = { Name: name, Email: email, IsExternal: isExternal };
        cache.set(userId, entry);
        return entry;
      }
    } catch {
      // Fail-closed when users:read is absent or transient lookup fails (IsExternal: null)
    }
    const fallback: CachedSlackUserProfile = { Name: userId, Email: null, IsExternal: null };
    cache.set(userId, fallback);
    return fallback;
  }

  private async callSlackGetApi<T extends { ok?: boolean; error?: string }>(
    method: string,
    params: Record<string, string>,
    token: string,
    abortSignal?: AbortSignal,
  ): Promise<T> {
    const raw = await this.callSlackGetApiRaw<T>(method, params, token, abortSignal);
    if (raw.MissingScope) {
      throw new InboxChannelError(
        `Slack ${method} requires missing scope '${raw.MissingScope}'.`,
        'Disconnected',
        'Definite',
      );
    }
    return raw.Payload;
  }

  private async callSlackGetApiRaw<T extends { ok?: boolean; error?: string; needed?: string }>(
    method: string,
    params: Record<string, string>,
    token: string,
    abortSignal?: AbortSignal,
  ): Promise<{ Payload: T; MissingScope?: string; NonFatalChannelError?: boolean }> {
    const url = new URL(`${SLACK_WEB_API_BASE_URL}/${method}`);
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, v);
    }
    const signals: AbortSignal[] = [AbortSignal.timeout(SLACK_API_TIMEOUT_MS)];
    if (abortSignal) signals.push(abortSignal);
    const res = await fetch(url.toString(), {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0],
    });
    const retryAfterSeconds = ParseRetryAfterSeconds(res.headers.get('retry-after'));
    if (res.status === 429) {
      throw new InboxChannelError(
        retryAfterSeconds
          ? `Slack ${method} rate-limited (HTTP 429; Retry-After: ${retryAfterSeconds}s).`
          : `Slack ${method} rate-limited (HTTP 429).`,
        'Throttled',
        'Unknown',
        retryAfterSeconds,
      );
    }
    if (!res.ok) {
      throw new InboxChannelError(
        `Slack ${method} HTTP ${res.status}`,
        res.status === 401 ? 'Reauth Required' : 'Disconnected',
        res.status >= 500 ? 'Unknown' : 'Definite',
        retryAfterSeconds,
      );
    }
    const payload = (await res.json().catch(() => ({}))) as T;
    if (!payload.ok) {
      if (payload.error === 'ratelimited') {
        throw new InboxChannelError(
          `Slack ${method} rate-limited.`,
          'Throttled',
          'Unknown',
          retryAfterSeconds,
        );
      }
      if (isSlackAuthError(payload.error)) {
        throw new InboxChannelError(
          `Slack ${method} authentication failed: ${payload.error}`,
          'Reauth Required',
          'Definite',
        );
      }
      if (payload.error === 'missing_scope') {
        return { Payload: payload, MissingScope: payload.needed?.trim() || 'channels:read' };
      }
      if (
        payload.error === 'channel_not_found' ||
        payload.error === 'not_in_channel' ||
        payload.error === 'is_archived'
      ) {
        return { Payload: payload, NonFatalChannelError: true };
      }
      throw new InboxChannelError(
        `Slack ${method} failed: ${payload.error || 'unknown_error'}`,
        'Disconnected',
        'Definite',
      );
    }
    return { Payload: payload };
  }

  private async resolveSlackAccessToken(ctx: InboxChannelProviderContext): Promise<string> {
    if (!ctx.Account.UserConnectedAccountID) {
      throw new InboxChannelError(
        `Slack account '${ctx.Account.DisplayLabel}' is missing a linked UserConnectedAccountID.`,
        'Reauth Required',
        'Definite',
      );
    }
    const resolver = new DefaultUserDelegatedOAuthTokenResolver();
    const resolved = await resolver.ResolveTokenForCommunicationProvider(
      'Slack',
      ctx.Principal.ContextUser,
      ctx.Provider,
      { ConnectedAccountID: ctx.Account.UserConnectedAccountID },
    );
    if (!resolved || !UUIDsEqual(resolved.ConnectedAccountID, ctx.Account.UserConnectedAccountID)) {
      throw new InboxChannelError(
        `Delegated Slack OAuth token is unavailable for '${ctx.Account.DisplayLabel}'.`,
        'Reauth Required',
        'Definite',
      );
    }
    const accessToken = resolved.AccessToken?.trim();
    if (!accessToken) {
      throw new InboxChannelError('Delegated Slack access token is empty.', 'Reauth Required', 'Definite');
    }
    return accessToken;
  }

  private async toggleSlackReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
    action: 'add' | 'remove',
  ): Promise<InboxToggleReactionResult> {
    const channelType = input.ChannelType ?? 'Slack';
    const caps = this.GetReactionCapabilities(channelType);
    const validation = ValidateReactionAgainstCapabilities(caps, input.Emoji || input.ReactionType || '', action);
    if (validation.Valid === false) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: validation.ErrorMessage,
      };
    }

    const { Channel, Timestamp } = parseSlackReactionTarget(input);
    if (!Channel || !Timestamp) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: 'Slack message is missing channel or message timestamp metadata.',
      };
    }

    const shortcode = EmojiToSlackShortcode(validation.CanonicalEmoji);
    if (!shortcode) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: `Unable to map reaction '${validation.CanonicalEmoji}' to a Slack emoji shortcode.`,
      };
    }

    let accessToken: string;
    try {
      accessToken = await this.resolveSlackAccessToken(ctx);
    } catch (err) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    const endpoint = action === 'remove' ? 'reactions.remove' : 'reactions.add';
    try {
      const res = await fetch(`${SLACK_WEB_API_BASE_URL}/${endpoint}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=utf-8',
        },
        body: JSON.stringify({
          channel: Channel,
          timestamp: Timestamp,
          name: shortcode,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (res.ok && payload.ok) {
        return { Success: true, PropagatedToSource: true };
      }
      if (
        (action === 'add' && payload.error === 'already_reacted') ||
        (action === 'remove' && payload.error === 'no_reaction')
      ) {
        return { Success: true, PropagatedToSource: true };
      }
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: `Slack ${endpoint} failed: ${payload.error || `HTTP ${res.status}`}`,
      };
    } catch (err) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: `Slack ${endpoint} request failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
