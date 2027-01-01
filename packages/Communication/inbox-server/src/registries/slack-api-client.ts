import { LogError } from '@memberjunction/core';
import {
  InboxChannelError,
  ParseRetryAfterSeconds,
} from './base-channel-provider.js';
import {
  MaxSlackTs,
  type SlackChannelPendingBackfill,
  type SlackConversationType,
  type SlackReactionEntry,
} from './slack-channel-helpers.js';

/** Base URL for Slack Web API RPC endpoints (`conversations.list`, `conversations.history`, `reactions.add`, etc.). */
export const SLACK_WEB_API_BASE_URL = 'https://slack.com/api';

const SLACK_LIST_PAGE_LIMIT = 200; // Slack Web API maximum page size for conversations.list / history / replies
const SLACK_MAX_CONVERSATION_PAGES = 10; // bounds conversation discovery per sweep (2,000 channels)
const SLACK_MAX_HISTORY_PAGES_PER_CHANNEL = 10; // bounds history fetch per channel per sweep; resumes via PendingBackfills
const SLACK_MAX_REPLIES_PAGES_PER_THREAD = 5; // bounds thread reply pagination per sweep; resumes via ThreadCursors

const SLACK_REAUTH_ERRORS: ReadonlySet<string> = new Set([
  'invalid_auth',
  'token_revoked',
  'token_expired',
  'account_inactive',
  'not_authed',
]);

// Private Slack Web API wire contracts (snake_case strictly internal to this HTTP adapter).
interface SlackWireResponseBase {
  ok?: boolean;
  error?: string;
  response_metadata?: { next_cursor?: string };
}

interface SlackWireAuthTestResponse extends SlackWireResponseBase {
  user_id?: string;
  team_id?: string;
}

interface SlackWireConversation {
  id?: string;
  name?: string;
  is_im?: boolean;
  is_mpim?: boolean;
  is_private?: boolean;
  is_channel?: boolean;
  is_member?: boolean;
  is_archived?: boolean;
  is_ext_shared?: boolean;
  is_org_shared?: boolean;
  user?: string;
  last_read?: string;
}

interface SlackWireConversationsListResponse extends SlackWireResponseBase {
  channels?: SlackWireConversation[];
}

interface SlackWireFile {
  id?: string;
  name?: string;
  title?: string;
  mimetype?: string;
  size?: number;
}

interface SlackWireReaction {
  name?: string | null;
  count?: number | null;
  users?: ReadonlyArray<string> | null;
}

interface SlackWireMessage {
  type?: string;
  subtype?: string;
  ts?: string;
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  username?: string;
  text?: string;
  reply_count?: number;
  reply_users?: string[];
  latest_reply?: string;
  reactions?: SlackWireReaction[];
  files?: SlackWireFile[];
}

interface SlackWireMessagesPageResponse extends SlackWireResponseBase {
  messages?: SlackWireMessage[];
}

interface SlackWireUsersInfoResponse extends SlackWireResponseBase {
  user?: {
    id?: string;
    team_id?: string;
    is_stranger?: boolean;
    name?: string;
    real_name?: string;
    profile?: { display_name?: string; real_name?: string; email?: string };
  };
}

/** Normalized PascalCase Slack conversation DTO returned by {@link ListSlackConversations}. */
export interface SlackConversation {
  ChannelID: string;
  Name: string | null;
  IsIm: boolean;
  IsMpim: boolean;
  IsPrivate: boolean;
  IsChannel: boolean;
  IsMember: boolean | undefined;
  IsArchived: boolean;
  IsExtShared: boolean;
  UserID: string | null;
  LastReadTs: string | null;
}

/** Normalized PascalCase Slack attachment file DTO. */
export interface SlackFile {
  ID: string | null;
  Name: string | null;
  Title: string | null;
  MimeType: string | null;
  SizeBytes: number;
}

/** Normalized PascalCase Slack message DTO. */
export interface SlackMessage {
  Ts: string;
  ThreadTs: string | null;
  Subtype: string | null;
  UserID: string | null;
  BotID: string | null;
  Username: string | null;
  Text: string;
  ReplyCount: number;
  ReplyUsers: ReadonlyArray<string>;
  Reactions: ReadonlyArray<SlackReactionEntry>;
  Files: ReadonlyArray<SlackFile>;
}

/** Normalized PascalCase Slack user profile DTO. */
export interface SlackUserProfile {
  DisplayName: string;
  Email: string | null;
  TeamID: string | null;
  IsStranger: boolean;
}

/** Authenticated Slack self-identity resolved from `auth.test`. */
export interface SlackSelfIdentity {
  UserID: string | null;
  TeamID: string | null;
}

/** Paged Slack `conversations.history` outcome with resumable backfill state. */
export interface SlackHistoryPageResult {
  Messages: SlackMessage[];
  NextCursor: string | null;
  Page1NewestTs: string | null;
  Aborted: boolean;
}

/** Paged Slack `conversations.replies` outcome. */
export interface SlackRepliesPageResult {
  Messages: SlackMessage[];
  Truncated: boolean;
}

/** Mutable per-sync cache for Slack `users.info` profile lookups. */
export interface SlackUserLookupState {
  ProfileCache: Map<string, SlackUserProfile>;
  DisplayNames: Map<string, string>;
  SkipLookups: boolean;
}

/** Extract the lowercased Slack Web API error code from an {@link InboxChannelError} message, if present. */
export function ExtractSlackErrorCode(err: unknown): string | null {
  const msg = err instanceof Error ? err.message : String(err);
  return /failed:\s*([a-z0-9_]+)/i.exec(msg)?.[1]?.toLowerCase() ?? null;
}

function mapWireConversation(raw: SlackWireConversation): SlackConversation | null {
  const id = raw.id?.trim();
  if (!id) return null;
  return {
    ChannelID: id,
    Name: raw.name?.trim() || null,
    IsIm: raw.is_im === true,
    IsMpim: raw.is_mpim === true,
    IsPrivate: raw.is_private === true,
    IsChannel: raw.is_channel === true,
    IsMember: raw.is_member,
    IsArchived: raw.is_archived === true,
    IsExtShared: raw.is_ext_shared === true,
    UserID: raw.user?.trim() || null,
    LastReadTs: raw.last_read?.trim() || null,
  };
}

function mapWireMessage(raw: SlackWireMessage): SlackMessage | null {
  const ts = raw.ts?.trim();
  if (!ts) return null;
  const files: SlackFile[] = Array.isArray(raw.files)
    ? raw.files.map((f) => ({
        ID: f.id?.trim() || null,
        Name: f.name?.trim() || null,
        Title: f.title?.trim() || null,
        MimeType: f.mimetype?.trim() || null,
        SizeBytes: typeof f.size === 'number' && Number.isFinite(f.size) && f.size >= 0 ? f.size : 0,
      }))
    : [];
  return {
    Ts: ts,
    ThreadTs: raw.thread_ts?.trim() || null,
    Subtype: raw.subtype?.trim() || null,
    UserID: raw.user?.trim() || null,
    BotID: raw.bot_id?.trim() || null,
    Username: raw.username?.trim() || null,
    Text: raw.text ?? '',
    ReplyCount: typeof raw.reply_count === 'number' && raw.reply_count > 0 ? raw.reply_count : 0,
    ReplyUsers: Array.isArray(raw.reply_users) ? raw.reply_users : [],
    Reactions: Array.isArray(raw.reactions)
      ? raw.reactions.map((r) => ({
          Name: r?.name ?? '',
          Count: typeof r?.count === 'number' && r.count > 0 ? r.count : 0,
          Users: Array.isArray(r?.users)
            ? r.users.filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
            : [],
        }))
      : [],
    Files: files,
  };
}

async function callSlackGetApi<T extends SlackWireResponseBase>(
  accessToken: string,
  method: string,
  query: Record<string, string>,
  abortSignal?: AbortSignal,
): Promise<T> {
  const qs = new URLSearchParams(query).toString();
  const url = qs ? `${SLACK_WEB_API_BASE_URL}/${method}?${qs}` : `${SLACK_WEB_API_BASE_URL}/${method}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    ...(abortSignal ? { signal: abortSignal } : {}),
  });
  const payload = (await res.json().catch(() => ({}))) as T;
  if (!res.ok || !payload.ok) {
    const errCode = payload.error?.trim() || '';
    const isThrottled = res.status === 429 || errCode === 'ratelimited';
    const retryAfterSeconds = isThrottled ? ParseRetryAfterSeconds(res.headers.get('retry-after')) : undefined;
    const health = isThrottled
      ? 'Throttled'
      : res.status === 401 || SLACK_REAUTH_ERRORS.has(errCode)
        ? 'Reauth Required'
        : 'Disconnected';
    throw new InboxChannelError(
      `Slack ${method} failed: ${errCode || `HTTP ${res.status}`}`,
      health,
      'Definite',
      retryAfterSeconds,
    );
  }
  return payload;
}

/** Resolve the authenticated Slack user ID and workspace team ID via `auth.test`. */
export async function FetchSlackSelfIdentity(
  accessToken: string,
  abortSignal?: AbortSignal,
): Promise<SlackSelfIdentity> {
  try {
    const authRes = await callSlackGetApi<SlackWireAuthTestResponse>(accessToken, 'auth.test', {}, abortSignal);
    return { UserID: authRes.user_id?.trim() || null, TeamID: authRes.team_id?.trim() || null };
  } catch (err) {
    if (err instanceof InboxChannelError && (err.HealthStatus === 'Throttled' || err.HealthStatus === 'Reauth Required')) {
      throw err;
    }
    return { UserID: null, TeamID: null };
  }
}

async function listSlackConversationsForTypeSpec(
  accessToken: string,
  typesParam: string,
  abortSignal?: AbortSignal,
): Promise<SlackConversation[]> {
  const out: SlackConversation[] = [];
  const visitedCursors = new Set<string>();
  let cursor = '';

  for (let page = 0; page < SLACK_MAX_CONVERSATION_PAGES; page++) {
    if (abortSignal?.aborted) break;
    const query: Record<string, string> = {
      types: typesParam,
      exclude_archived: 'true',
      limit: String(SLACK_LIST_PAGE_LIMIT),
    };
    if (cursor) query['cursor'] = cursor;
    const resp = await callSlackGetApi<SlackWireConversationsListResponse>(
      accessToken,
      'conversations.list',
      query,
      abortSignal,
    );
    for (const raw of resp.channels ?? []) {
      const mapped = mapWireConversation(raw);
      if (mapped) out.push(mapped);
    }
    const next = resp.response_metadata?.next_cursor?.trim() ?? '';
    if (!next || visitedCursors.has(next)) break;
    visitedCursors.add(next);
    cursor = next;
  }
  return out;
}

/** Discover Slack conversations via `conversations.list`, falling back per-type on partial OAuth `missing_scope`. */
export async function ListSlackConversations(
  accessToken: string,
  types: ReadonlyArray<SlackConversationType>,
  abortSignal?: AbortSignal,
): Promise<SlackConversation[]> {
  try {
    return await listSlackConversationsForTypeSpec(accessToken, types.join(','), abortSignal);
  } catch (err) {
    if (ExtractSlackErrorCode(err) !== 'missing_scope' || types.length <= 1) throw err;
    const byId = new Map<string, SlackConversation>();
    const missingTypes: string[] = [];
    let succeededAny = false;
    for (const singleType of types) {
      if (abortSignal?.aborted) break;
      try {
        const partial = await listSlackConversationsForTypeSpec(accessToken, singleType, abortSignal);
        succeededAny = true;
        for (const conv of partial) {
          if (!byId.has(conv.ChannelID)) byId.set(conv.ChannelID, conv);
        }
      } catch (singleErr) {
        if (singleErr instanceof InboxChannelError && (singleErr.HealthStatus === 'Throttled' || singleErr.HealthStatus === 'Reauth Required')) {
          throw singleErr;
        }
        if (ExtractSlackErrorCode(singleErr) === 'missing_scope') missingTypes.push(singleType);
        else throw singleErr;
      }
    }
    if (!succeededAny) throw err;
    if (missingTypes.length > 0) {
      LogError(`[SlackInboxProvider] Partial Slack discovery scope: skipped conversation types (${missingTypes.join(', ')}).`);
    }
    return [...byId.values()];
  }
}

/** Fetch bounded pages of `conversations.history` with resumable backfill state for busy channels. */
export async function FetchSlackChannelHistory(
  accessToken: string,
  channelId: string,
  oldestTs: string,
  pendingBackfill: SlackChannelPendingBackfill | null,
  abortSignal?: AbortSignal,
): Promise<SlackHistoryPageResult> {
  const out: SlackMessage[] = [];
  const visitedCursors = new Set<string>();
  let cursor = pendingBackfill?.NextCursor ?? '';
  let nextCursorOut: string | null = null;
  let page1NewestTs: string | null = pendingBackfill?.LatestBound ?? null;
  let aborted = false;

  for (let page = 0; page < SLACK_MAX_HISTORY_PAGES_PER_CHANNEL; page++) {
    if (abortSignal?.aborted) {
      aborted = true;
      nextCursorOut = cursor || null;
      break;
    }
    const query: Record<string, string> = {
      channel: channelId,
      oldest: pendingBackfill?.Oldest ?? oldestTs,
      limit: String(SLACK_LIST_PAGE_LIMIT),
    };
    if (pendingBackfill?.LatestBound) query['latest'] = pendingBackfill.LatestBound;
    if (cursor) query['cursor'] = cursor;

    const resp = await callSlackGetApi<SlackWireMessagesPageResponse>(accessToken, 'conversations.history', query, abortSignal);
    const mappedPage = (resp.messages ?? []).map(mapWireMessage).filter((m): m is SlackMessage => m !== null);
    if (page === 0 && !page1NewestTs) {
      for (const m of mappedPage) page1NewestTs = MaxSlackTs(page1NewestTs, m.Ts);
    }
    out.push(...mappedPage);
    const next = resp.response_metadata?.next_cursor?.trim() ?? '';
    if (!next || visitedCursors.has(next)) break;
    if (page === SLACK_MAX_HISTORY_PAGES_PER_CHANNEL - 1) {
      nextCursorOut = next;
      break;
    }
    visitedCursors.add(next);
    cursor = next;
  }
  return { Messages: out, NextCursor: nextCursorOut, Page1NewestTs: page1NewestTs, Aborted: aborted };
}

/** Fetch bounded pages of `conversations.replies` for a Slack thread. */
export async function FetchSlackThreadReplies(
  accessToken: string,
  channelId: string,
  threadTs: string,
  oldestTs: string | null,
  abortSignal?: AbortSignal,
): Promise<SlackRepliesPageResult> {
  const out: SlackMessage[] = [];
  const visitedCursors = new Set<string>();
  let cursor = '';
  let truncated = false;

  for (let page = 0; page < SLACK_MAX_REPLIES_PAGES_PER_THREAD; page++) {
    if (abortSignal?.aborted) {
      truncated = true;
      break;
    }
    const query: Record<string, string> = { channel: channelId, ts: threadTs, limit: String(SLACK_LIST_PAGE_LIMIT) };
    if (oldestTs) query['oldest'] = oldestTs;
    if (cursor) query['cursor'] = cursor;

    const resp = await callSlackGetApi<SlackWireMessagesPageResponse>(accessToken, 'conversations.replies', query, abortSignal);
    for (const raw of resp.messages ?? []) {
      const mapped = mapWireMessage(raw);
      if (mapped) out.push(mapped);
    }
    const next = resp.response_metadata?.next_cursor?.trim() ?? '';
    if (!next || visitedCursors.has(next)) break;
    if (page === SLACK_MAX_REPLIES_PAGES_PER_THREAD - 1) {
      truncated = true;
      break;
    }
    visitedCursors.add(next);
    cursor = next;
  }
  return { Messages: out, Truncated: truncated };
}

/** Resolve and memoize a Slack user profile via `users.info`, disabling further calls on `missing_scope`. */
export async function ResolveSlackUserProfile(
  accessToken: string,
  userId: string,
  userState: SlackUserLookupState,
  abortSignal?: AbortSignal,
): Promise<SlackUserProfile> {
  const cleaned = userId.trim();
  const cached = userState.ProfileCache.get(cleaned);
  if (cached) return cached;

  const fallback: SlackUserProfile = { DisplayName: cleaned, Email: null, TeamID: null, IsStranger: false };
  if (!cleaned || userState.SkipLookups) return fallback;
  try {
    const resp = await callSlackGetApi<SlackWireUsersInfoResponse>(accessToken, 'users.info', { user: cleaned }, abortSignal);
    const u = resp.user;
    const profile: SlackUserProfile = {
      DisplayName: u?.profile?.display_name?.trim() || u?.profile?.real_name?.trim() || u?.real_name?.trim() || u?.name?.trim() || cleaned,
      Email: u?.profile?.email?.trim() || null,
      TeamID: u?.team_id?.trim() || null,
      IsStranger: u?.is_stranger === true,
    };
    userState.ProfileCache.set(cleaned, profile);
    userState.DisplayNames.set(cleaned, profile.DisplayName);
    return profile;
  } catch (err) {
    if (err instanceof InboxChannelError && (err.HealthStatus === 'Throttled' || err.HealthStatus === 'Reauth Required')) {
      throw err;
    }
    if (ExtractSlackErrorCode(err) === 'missing_scope') userState.SkipLookups = true;
    userState.ProfileCache.set(cleaned, fallback);
    userState.DisplayNames.set(cleaned, fallback.DisplayName);
    return fallback;
  }
}
