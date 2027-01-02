import {
  ParseChannelSubscriptionFromSyncPolicy,
  ShouldIncludeChannel,
  type ChannelSubscriptionConfig,
  type ChannelSubscriptionFilterMode,
  type ChannelSubscriptionMode,
} from '@memberjunction/inbox-core';
import type { InboxMessageReaction, InboxMessageReactionUser } from './base-channel-provider.js';

/** Prefix for Google Chat `ProviderThreadID` and `ProviderMessageID` values. */
export const GOOGLE_CHAT_THREAD_PREFIX = 'gchat-';

/** Prefix for deterministic Google Chat space-level fallback audience addresses (`gchat-space:<spaceId>`). */
export const GOOGLE_CHAT_SPACE_AUDIENCE_PREFIX = 'gchat-space:';

/** Strict allowlist for Google Chat resource ID segments (prevents path traversal or query injection). */
const SAFE_GOOGLE_CHAT_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

/** Runtime-only `MJ: Application Settings.Name` controlling org-level opt-in for Google Chat. */
export const GOOGLE_CHAT_ORG_ENABLED_SETTING = 'Inbox.GoogleChatEnabled';

/** Consumer Google email domains that do not have access to the Google Workspace Chat REST API. */
const CONSUMER_GOOGLE_DOMAINS: ReadonlySet<string> = new Set(['gmail.com', 'googlemail.com']);

/** Maximum per-space watermarks and pending backfill entries retained in persisted cursor JSON. */
const MAX_GOOGLE_CHAT_CURSOR_SPACES = 2000; // covers large Workspace deployments while bounding SyncCursorJSON size

/** Maximum characters retained when deriving a thread subject from the first message body. */
const MAX_DERIVED_THREAD_SUBJECT_CHARS = 90; // keeps middle-column thread list subjects crisp and scannable

/** Maximum non-self member display names joined when auto-titling an unnamed Group Chat. */
const MAX_GROUP_CHAT_TITLE_MEMBERS = 3; // matches standard chat UI naming ("Alice, Bob, Carol +2")

/** Least-privilege Google Workspace OAuth scopes for reading spaces and messages. */
export const GOOGLE_CHAT_READ_SCOPES: ReadonlyArray<string> = [
  'https://www.googleapis.com/auth/chat.spaces.readonly',
  'https://www.googleapis.com/auth/chat.messages.readonly',
];

/** Google Workspace OAuth scopes that satisfy reading Google Chat messages (read-only or full). */
export const GOOGLE_CHAT_MESSAGE_READ_SCOPES: ReadonlyArray<string> = [
  'https://www.googleapis.com/auth/chat.messages.readonly',
  'https://www.googleapis.com/auth/chat.messages',
];

/** Least-privilege Google Workspace OAuth scope for posting Google Chat messages and replies. */
export const GOOGLE_CHAT_SEND_SCOPES: ReadonlyArray<string> = [
  'https://www.googleapis.com/auth/chat.messages.create',
];

/** Google Workspace OAuth scope required for adding/removing emoji reactions. */
export const GOOGLE_CHAT_REACTIONS_SCOPE = 'https://www.googleapis.com/auth/chat.messages.reactions';

/** Google Workspace OAuth scope required for resolving space membership rosters. */
export const GOOGLE_CHAT_MEMBERSHIPS_SCOPE = 'https://www.googleapis.com/auth/chat.memberships.readonly';

/** Google Workspace OAuth scope for reading per-user space/thread read states (`spaceReadState`, `threadReadState`). */
export const GOOGLE_CHAT_READSTATE_READONLY_SCOPE =
  'https://www.googleapis.com/auth/chat.users.readstate.readonly';

/** Google Workspace OAuth scope for reading and updating per-user space/thread read states. */
export const GOOGLE_CHAT_READSTATE_SCOPE = 'https://www.googleapis.com/auth/chat.users.readstate';

/** Google Chat space classification returned by `spaces.list` / `spaces.get`. */
export type GoogleChatSpaceType = 'SPACE' | 'GROUP_CHAT' | 'DIRECT_MESSAGE' | 'SPACE_TYPE_UNSPECIFIED';

/** Resumable pagination checkpoint for a single Google Chat space. */
export interface GoogleChatSpacePendingBackfill {
  SinceIso: string;
  PageToken: string;
  HighestCreateTime: string | null;
}

/** Persisted incremental sync cursor for a Google Chat Inbox account. */
export interface GoogleChatSyncCursorState {
  SpaceWatermarks: Record<string, string>;
  PendingBackfills: Record<string, GoogleChatSpacePendingBackfill>;
  /** Per-space initial sync baseline ISO timestamp preserved across full syncs for pre-sync=read fallback. */
  SpaceBaselines?: Record<string, string>;
  /** Per-space deferred thread IDs whose native `threadReadState` lookup exceeded the per-sweep cap. */
  PendingReadStateThreads?: Record<string, string[]>;
  ResumeFromSpaceID?: string;
}

/** Minimal member shape used to label DMs/Group Chats, detect cross-domain guests, and resolve sender metadata. */
export interface GoogleChatMemberIdentity {
  UserID: string;
  DisplayName: string | null;
  Email: string | null;
  DomainID: string | null;
  AvatarUrl: string | null;
  IsBot: boolean;
}

/** Raw emoji reaction summary from `message.emojiReactionSummaries`. */
export interface GoogleChatRawReactionSummary {
  Emoji: string;
  Count: number;
}

/** Detailed reaction entry from `spaces.messages.reactions.list`. */
export interface GoogleChatDetailedReaction {
  ResourceName: string;
  Emoji: string;
  UserID: string | null;
  DisplayName: string | null;
}

/** Subscription policy parsed from `MJ: Inbox Accounts.SyncPolicyJSON`. */
export interface GoogleChatSubscriptionPolicy {
  Mode: ChannelSubscriptionMode;
  SuppressedChannelIDs: string[];
  SelectedChannelIDs: string[];
  FilterMode: ChannelSubscriptionFilterMode;
}

/** Validate a Google Chat resource ID segment (`spaceId`, `threadId`, `messageId`, `reactionId`). */
export function IsSafeGoogleChatSegment(raw: string | null | undefined): boolean {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || trimmed === '.' || trimmed === '..' || trimmed.includes('..')) {
    return false;
  }
  return SAFE_GOOGLE_CHAT_SEGMENT_RE.test(trimmed);
}

/** Extract the bare `<spaceId>` from `"spaces/<spaceId>"` or bare `"<spaceId>"` fail-closed. */
export function ExtractGoogleChatSpaceId(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  const bare = trimmed.startsWith('spaces/') ? trimmed.slice('spaces/'.length) : trimmed;
  return IsSafeGoogleChatSegment(bare) ? bare : null;
}

/**
 * Extract `<threadId>` from `"spaces/<spaceId>/threads/<threadId>"` or bare `"<threadId>"` fail-closed.
 * When `expectedSpaceId` is supplied and a full resource name is passed, rejects mismatched space prefixes.
 */
export function ExtractGoogleChatThreadId(
  raw: string | null | undefined,
  expectedSpaceId?: string | null,
): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  if (trimmed.includes('/threads/')) {
    const parts = trimmed.split('/');
    if (parts.length !== 4 || parts[0] !== 'spaces' || parts[2] !== 'threads') return null;
    const spaceId = parts[1];
    const threadId = parts[3];
    if (!IsSafeGoogleChatSegment(spaceId) || !IsSafeGoogleChatSegment(threadId)) return null;
    const expectedClean = expectedSpaceId ? ExtractGoogleChatSpaceId(expectedSpaceId) : null;
    if (expectedClean && spaceId !== expectedClean) return null;
    return threadId ?? null;
  }
  return IsSafeGoogleChatSegment(trimmed) ? trimmed : null;
}

/** Extract `<messageId>` from `"spaces/<spaceId>/messages/<messageId>"` or bare `"<messageId>"` fail-closed. */
export function ExtractGoogleChatMessageId(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  if (trimmed.includes('/messages/')) {
    const parts = trimmed.split('/');
    if (parts.length !== 4 || parts[0] !== 'spaces' || parts[2] !== 'messages') return null;
    const spaceId = parts[1];
    const msgId = parts[3];
    if (!IsSafeGoogleChatSegment(spaceId) || !IsSafeGoogleChatSegment(msgId)) return null;
    return msgId ?? null;
  }
  return IsSafeGoogleChatSegment(trimmed) ? trimmed : null;
}

/** Validate a full reaction resource name (`spaces/<spaceId>/messages/<messageId>/reactions/<reactionId>`). */
export function IsValidGoogleChatReactionResourceName(raw: string | null | undefined): boolean {
  const trimmed = (raw ?? '').trim();
  const parts = trimmed.split('/');
  if (parts.length !== 6 || parts[0] !== 'spaces' || parts[2] !== 'messages' || parts[4] !== 'reactions') {
    return false;
  }
  return (
    IsSafeGoogleChatSegment(parts[1]) &&
    IsSafeGoogleChatSegment(parts[3]) &&
    IsSafeGoogleChatSegment(parts[5])
  );
}

/** Build the canonical `ProviderThreadID` for a Google Chat Space thread or DM/Group Chat stream. */
export function BuildGoogleChatThreadProviderId(spaceId: string, threadId?: string | null): string {
  const cleanSpace = spaceId.trim();
  const cleanThread = (threadId ?? '').trim();
  return cleanThread
    ? `${GOOGLE_CHAT_THREAD_PREFIX}${cleanSpace}::${cleanThread}`
    : `${GOOGLE_CHAT_THREAD_PREFIX}${cleanSpace}`;
}

/** Parse a Google Chat `ProviderThreadID` (`gchat-<spaceId>` or `gchat-<spaceId>::<threadId>`). */
export function ParseGoogleChatThreadProviderId(
  providerThreadId: string | null | undefined,
): { SpaceID: string; ThreadID: string | null } | null {
  const trimmed = (providerThreadId ?? '').trim();
  if (!trimmed.startsWith(GOOGLE_CHAT_THREAD_PREFIX)) return null;
  const rest = trimmed.slice(GOOGLE_CHAT_THREAD_PREFIX.length);
  const sep = rest.indexOf('::');
  if (sep < 0) {
    return IsSafeGoogleChatSegment(rest) ? { SpaceID: rest, ThreadID: null } : null;
  }
  const spaceId = rest.slice(0, sep).trim();
  const threadId = rest.slice(sep + 2).trim();
  if (!IsSafeGoogleChatSegment(spaceId) || !IsSafeGoogleChatSegment(threadId)) {
    return null;
  }
  return { SpaceID: spaceId, ThreadID: threadId };
}

/** Build the canonical `ProviderMessageID` (`gchat-<spaceId>::msg::<messageId>`). */
export function BuildGoogleChatMessageProviderId(spaceId: string, messageId: string): string {
  return `${GOOGLE_CHAT_THREAD_PREFIX}${spaceId.trim()}::msg::${messageId.trim()}`;
}

/** Parse a Google Chat `ProviderMessageID` (`gchat-<spaceId>::msg::<messageId>`). */
export function ParseGoogleChatMessageProviderId(
  providerMessageId: string | null | undefined,
): { SpaceID: string; MessageID: string } | null {
  const trimmed = (providerMessageId ?? '').trim();
  if (!trimmed.startsWith(GOOGLE_CHAT_THREAD_PREFIX)) return null;
  const parts = trimmed.slice(GOOGLE_CHAT_THREAD_PREFIX.length).split('::');
  if (parts.length !== 3 || parts[1] !== 'msg') return null;
  const spaceId = parts[0]?.trim() ?? '';
  const messageId = parts[2]?.trim() ?? '';
  if (!IsSafeGoogleChatSegment(spaceId) || !IsSafeGoogleChatSegment(messageId)) {
    return null;
  }
  return { SpaceID: spaceId, MessageID: messageId };
}

/** Build a validated `https://chat.google.com/...` deep link for a Space or DM. */
export function BuildGoogleChatDeepLink(spaceId: string, isDirectOrGroup: boolean): string | null {
  const cleanId = ExtractGoogleChatSpaceId(spaceId);
  if (!cleanId) return null;
  const segment = isDirectOrGroup ? 'dm' : 'room';
  return `https://chat.google.com/${segment}/${encodeURIComponent(cleanId)}`;
}

/** Build the deterministic space-level fallback audience address (`gchat-space:<spaceId>`). */
export function BuildGoogleChatSpaceAudienceAddress(spaceId: string): string {
  return `${GOOGLE_CHAT_SPACE_AUDIENCE_PREFIX}${spaceId.trim()}`;
}

/** Classify whether an email belongs to a consumer `@gmail.com` / `@googlemail.com` account. */
export function IsConsumerGoogleAccountEmail(email: string | null | undefined): boolean {
  const cleaned = (email ?? '').trim().toLowerCase();
  const at = cleaned.lastIndexOf('@');
  if (at < 0) return false;
  return CONSUMER_GOOGLE_DOMAINS.has(cleaned.slice(at + 1).trim());
}

/** Normalize a Google Chat user resource name (`"users/12345"`) to a lowercase ID token for comparison. */
export function NormalizeGoogleChatUserKey(rawUserId: string | null | undefined): string {
  return (rawUserId ?? '').trim().replace(/^users\//i, '').toLowerCase();
}

/** Return true when `spaceType` represents a named Google Chat Space (rendered as `channel-threaded`). */
export function IsGoogleChatNamedSpace(
  spaceType: GoogleChatSpaceType | string | null | undefined,
  singleUserBotDm?: boolean | null,
): boolean {
  if (singleUserBotDm === true) return false;
  const norm = (spaceType ?? '').trim().toUpperCase();
  return norm === 'SPACE' || norm === 'ROOM';
}

/** Return true when `spaceType` represents a 1:1 Direct Message or Group Chat (rendered as `chat-stream`). */
export function IsGoogleChatDmOrGroup(
  spaceType: GoogleChatSpaceType | string | null | undefined,
  singleUserBotDm?: boolean | null,
): boolean {
  if (singleUserBotDm === true) return true;
  const norm = (spaceType ?? '').trim().toUpperCase();
  return norm === 'DIRECT_MESSAGE' || norm === 'GROUP_CHAT' || norm === 'DM';
}

/** Format a clean human-readable label for a Google Chat Space, Group Chat, or 1:1 DM. */
export function FormatGoogleChatSpaceLabel(params: {
  SpaceID: string;
  SpaceType: GoogleChatSpaceType;
  DisplayName: string | null;
  Members: ReadonlyArray<GoogleChatMemberIdentity>;
  SelfUserKey: string | null;
  SelfEmail: string | null;
}): string {
  if (params.DisplayName?.trim()) {
    return params.DisplayName.trim();
  }
  const selfEmailLower = (params.SelfEmail ?? '').trim().toLowerCase();
  const others = params.Members.filter((m) => {
    const key = NormalizeGoogleChatUserKey(m.UserID);
    if (params.SelfUserKey && key && key === params.SelfUserKey) return false;
    if (selfEmailLower && m.Email && m.Email.trim().toLowerCase() === selfEmailLower) return false;
    return true;
  });
  const names = others
    .map((m) => m.DisplayName?.trim() || m.Email?.trim() || '')
    .filter(Boolean);

  if (names.length === 1) {
    return names[0]!;
  }
  if (names.length > 1) {
    const shown = names.slice(0, MAX_GROUP_CHAT_TITLE_MEMBERS).join(', ');
    return names.length > MAX_GROUP_CHAT_TITLE_MEMBERS
      ? `${shown} +${names.length - MAX_GROUP_CHAT_TITLE_MEMBERS}`
      : shown;
  }
  if (params.SpaceType === 'DIRECT_MESSAGE') return `Direct Message (${params.SpaceID})`;
  if (params.SpaceType === 'GROUP_CHAT') return `Group Chat (${params.SpaceID})`;
  return `Space (${params.SpaceID})`;
}

/** Derive a concise thread subject line for a Google Chat Space thread or DM conversation. */
export function DeriveGoogleChatThreadSubject(params: {
  IsNamedSpace: boolean;
  SpaceLabel: string;
  FirstMessageText: string;
}): string {
  if (!params.IsNamedSpace) {
    return params.SpaceLabel;
  }
  const firstLine = params.FirstMessageText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) {
    return params.SpaceLabel;
  }
  if (firstLine.length <= MAX_DERIVED_THREAD_SUBJECT_CHARS) {
    return firstLine;
  }
  return `${firstLine.slice(0, MAX_DERIVED_THREAD_SUBJECT_CHARS - 1).trimEnd()}…`;
}

/** Parse the shared `ChannelSubscriptionConfig` from `MJ: Inbox Accounts.SyncPolicyJSON`. */
export function ParseGoogleChatSubscriptionPolicy(
  syncPolicyJson: string | null | undefined,
): GoogleChatSubscriptionPolicy {
  const config: ChannelSubscriptionConfig = ParseChannelSubscriptionFromSyncPolicy(syncPolicyJson);
  return {
    Mode: config.Mode,
    SuppressedChannelIDs: config.SuppressedChannelIDs,
    SelectedChannelIDs: config.SelectedChannelIDs,
    FilterMode: config.FilterMode,
  };
}

/** Evaluate whether a Google Chat space ID (`spaces/<id>` or bare `<id>`) is included by policy. */
export function ShouldSyncGoogleChatSpace(
  spaceId: string,
  policy: GoogleChatSubscriptionPolicy,
): boolean {
  const bare = ExtractGoogleChatSpaceId(spaceId);
  if (!bare) return false;
  const canonical = `spaces/${bare}`;
  if (policy.Mode === 'selected_only') {
    return ShouldIncludeChannel(canonical, policy) || ShouldIncludeChannel(bare, policy);
  }
  if (policy.Mode === 'all_except_suppressed') {
    return ShouldIncludeChannel(canonical, policy) && ShouldIncludeChannel(bare, policy);
  }
  return false;
}

/** Parse persisted incremental cursor JSON for Google Chat, resetting watermarks on `forceFullSync` while preserving space baselines. */
export function ParseGoogleChatSyncCursor(
  cursorJson: string | null | undefined,
  forceFullSync: boolean = false,
): GoogleChatSyncCursorState {
  const empty: GoogleChatSyncCursorState = { SpaceWatermarks: {}, PendingBackfills: {}, SpaceBaselines: {} };
  if (!cursorJson || !cursorJson.trim()) {
    return empty;
  }
  try {
    const parsed: unknown = JSON.parse(cursorJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
    const obj = parsed as Record<string, unknown>;
    const rawWatermarks = obj['spaceWatermarks'];
    const rawBaselines = obj['spaceBaselines'];
    const baselines: Record<string, string> = {};
    if (rawBaselines && typeof rawBaselines === 'object' && !Array.isArray(rawBaselines)) {
      let count = 0;
      for (const [k, v] of Object.entries(rawBaselines as Record<string, unknown>)) {
        if (count >= MAX_GOOGLE_CHAT_CURSOR_SPACES) break;
        const spaceId = ExtractGoogleChatSpaceId(k);
        if (spaceId && typeof v === 'string' && Number.isFinite(Date.parse(v))) {
          baselines[spaceId] = v.trim();
          count++;
        }
      }
    }
    const priorSyncedAt =
      typeof obj['syncedAt'] === 'string' && Number.isFinite(Date.parse(obj['syncedAt']))
        ? obj['syncedAt'].trim()
        : null;
    if (rawWatermarks && typeof rawWatermarks === 'object' && !Array.isArray(rawWatermarks)) {
      let count = Object.keys(baselines).length;
      for (const [k, v] of Object.entries(rawWatermarks as Record<string, unknown>)) {
        if (count >= MAX_GOOGLE_CHAT_CURSOR_SPACES) break;
        const spaceId = ExtractGoogleChatSpaceId(k);
        if (spaceId && baselines[spaceId] === undefined) {
          const fallbackIso =
            (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v.trim() : null) ?? priorSyncedAt;
          if (fallbackIso) {
            baselines[spaceId] = fallbackIso;
            count++;
          }
        }
      }
    }
    if (forceFullSync) {
      return { SpaceWatermarks: {}, PendingBackfills: {}, SpaceBaselines: baselines };
    }
    const rawBackfills = obj['pendingBackfills'];
    const watermarks: Record<string, string> = {};
    if (rawWatermarks && typeof rawWatermarks === 'object' && !Array.isArray(rawWatermarks)) {
      let count = 0;
      for (const [k, v] of Object.entries(rawWatermarks as Record<string, unknown>)) {
        if (count >= MAX_GOOGLE_CHAT_CURSOR_SPACES) break;
        const spaceId = ExtractGoogleChatSpaceId(k);
        if (spaceId && typeof v === 'string' && Number.isFinite(Date.parse(v))) {
          watermarks[spaceId] = v.trim();
          count++;
        }
      }
    }
    const backfills: Record<string, GoogleChatSpacePendingBackfill> = {};
    if (rawBackfills && typeof rawBackfills === 'object' && !Array.isArray(rawBackfills)) {
      let count = 0;
      for (const [k, v] of Object.entries(rawBackfills as Record<string, unknown>)) {
        if (count >= MAX_GOOGLE_CHAT_CURSOR_SPACES) break;
        const spaceId = ExtractGoogleChatSpaceId(k);
        if (!spaceId || !v || typeof v !== 'object' || Array.isArray(v)) continue;
        const rec = v as Record<string, unknown>;
        const sinceIso = typeof rec['sinceIso'] === 'string' ? rec['sinceIso'].trim() : '';
        const pageToken = typeof rec['pageToken'] === 'string' ? rec['pageToken'].trim() : '';
        const highest = typeof rec['highestCreateTime'] === 'string' ? rec['highestCreateTime'].trim() : null;
        if (sinceIso && Number.isFinite(Date.parse(sinceIso)) && pageToken) {
          backfills[spaceId] = { SinceIso: sinceIso, PageToken: pageToken, HighestCreateTime: highest };
          count++;
        }
      }
    }
    const rawPendingReadStateThreads = obj['pendingReadStateThreads'];
    const pendingReadStateThreads: Record<string, string[]> = {};
    if (
      rawPendingReadStateThreads &&
      typeof rawPendingReadStateThreads === 'object' &&
      !Array.isArray(rawPendingReadStateThreads)
    ) {
      let spaceCount = 0;
      for (const [k, v] of Object.entries(rawPendingReadStateThreads as Record<string, unknown>)) {
        if (spaceCount >= MAX_GOOGLE_CHAT_CURSOR_SPACES) break;
        const spaceId = ExtractGoogleChatSpaceId(k);
        if (!spaceId || !Array.isArray(v)) continue;
        const validIds: string[] = [];
        for (const rawTid of v) {
          if (typeof rawTid === 'string') {
            const tid = ExtractGoogleChatThreadId(rawTid, spaceId);
            if (tid && !validIds.includes(tid)) {
              validIds.push(tid);
            }
          }
        }
        if (validIds.length > 0) {
          pendingReadStateThreads[spaceId] = validIds;
          spaceCount++;
        }
      }
    }
    const resumeId =
      typeof obj['resumeFromSpaceId'] === 'string'
        ? ExtractGoogleChatSpaceId(obj['resumeFromSpaceId']) ?? undefined
        : undefined;
    return {
      SpaceWatermarks: watermarks,
      PendingBackfills: backfills,
      SpaceBaselines: baselines,
      ...(Object.keys(pendingReadStateThreads).length > 0
        ? { PendingReadStateThreads: pendingReadStateThreads }
        : {}),
      ...(resumeId ? { ResumeFromSpaceID: resumeId } : {}),
    };
  } catch {
    return empty;
  }
}

/** Serialize Google Chat cursor state into `SyncCursorJSON` while preserving prior `syncedAt`. */
export function SerializeGoogleChatSyncCursor(
  baseCursorJson: string | null | undefined,
  state: GoogleChatSyncCursorState,
): string {
  let base: Record<string, unknown> = {};
  if (baseCursorJson && baseCursorJson.trim()) {
    try {
      const parsed: unknown = JSON.parse(baseCursorJson);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        base = { ...(parsed as Record<string, unknown>) };
      }
    } catch {
      base = {};
    }
  }
  const serializedBackfills: Record<string, { sinceIso: string; pageToken: string; highestCreateTime: string | null }> = {};
  for (const [k, v] of Object.entries(state.PendingBackfills)) {
    serializedBackfills[k] = {
      sinceIso: v.SinceIso,
      pageToken: v.PageToken,
      highestCreateTime: v.HighestCreateTime,
    };
  }
  base['spaceWatermarks'] = state.SpaceWatermarks;
  base['pendingBackfills'] = serializedBackfills;
  if (state.SpaceBaselines && Object.keys(state.SpaceBaselines).length > 0) {
    base['spaceBaselines'] = state.SpaceBaselines;
  } else {
    delete base['spaceBaselines'];
  }
  if (state.PendingReadStateThreads && Object.keys(state.PendingReadStateThreads).length > 0) {
    base['pendingReadStateThreads'] = state.PendingReadStateThreads;
  } else {
    delete base['pendingReadStateThreads'];
  }
  if (state.ResumeFromSpaceID) {
    base['resumeFromSpaceId'] = state.ResumeFromSpaceID;
  } else {
    delete base['resumeFromSpaceId'];
  }
  base['syncedAt'] = new Date().toISOString();
  return JSON.stringify(base);
}

const RFC3339_FRACTIONAL_RE =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/i;

/**
 * Parse an RFC-3339 / ISO-8601 timestamp into exact epoch nanoseconds (`bigint`) so sub-millisecond
 * provider timestamps (e.g. Google Chat `11:00:00.123456Z`) never lose precision during comparison.
 */
export function ParseRfc3339ToEpochNanos(raw: string | null | undefined): bigint | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = RFC3339_FRACTIONAL_RE.exec(trimmed);
  if (match) {
    const wholeSecMs = Date.parse(`${match[1]}${match[3]}`);
    if (!Number.isFinite(wholeSecMs)) return null;
    const fracNanos = match[2] ? BigInt(match[2].padEnd(9, '0').slice(0, 9)) : 0n;
    return BigInt(Math.trunc(wholeSecMs)) * 1_000_000n + fracNanos;
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return BigInt(Math.trunc(ms)) * 1_000_000n;
}

/**
 * Compare two RFC-3339 / ISO-8601 timestamps with full nanosecond precision.
 * Returns `-1`, `0`, or `1`, or `null` if either timestamp is invalid.
 */
export function CompareRfc3339Timestamps(
  a: string | null | undefined,
  b: string | null | undefined,
): number | null {
  const aNs = ParseRfc3339ToEpochNanos(a);
  const bNs = ParseRfc3339ToEpochNanos(b);
  if (aNs === null || bNs === null) return null;
  if (aNs < bNs) return -1;
  if (aNs > bNs) return 1;
  return 0;
}

/** Return the chronologically newer ISO-8601/RFC-3339 timestamp string of two candidates verbatim. */
export function MaxIsoTimestamp(a: string | null | undefined, b: string | null | undefined): string | null {
  const aNs = ParseRfc3339ToEpochNanos(a);
  const bNs = ParseRfc3339ToEpochNanos(b);
  if (aNs === null && bNs === null) return null;
  if (aNs === null) return b!.trim();
  if (bNs === null) return a!.trim();
  return bNs > aNs ? b!.trim() : a!.trim();
}

/** Local manual MarkUnread override persisted in Google Chat message `MetadataJSON`. */
export interface GoogleChatManualUnreadOverride {
  SpaceWatermarkIso: string | null;
  ThreadWatermarkIso: string | null;
  MarkedAtIso: string;
}

/** Parse a persisted `gchatManualUnreadOverride` marker from `MetadataJSON`, if present. */
export function ExtractGoogleChatManualUnreadOverride(
  raw: string | null | undefined,
): GoogleChatManualUnreadOverride | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const ov = (parsed as Record<string, unknown>)['gchatManualUnreadOverride'];
    if (!ov || typeof ov !== 'object' || Array.isArray(ov)) return null;
    const rec = ov as Record<string, unknown>;
    const markedAtIso =
      typeof rec['markedAtIso'] === 'string' && rec['markedAtIso'].trim()
        ? rec['markedAtIso'].trim()
        : null;
    if (!markedAtIso) return null;
    const spaceWatermarkIso =
      typeof rec['spaceWatermarkIso'] === 'string' && rec['spaceWatermarkIso'].trim()
        ? rec['spaceWatermarkIso'].trim()
        : null;
    const threadWatermarkIso =
      typeof rec['threadWatermarkIso'] === 'string' && rec['threadWatermarkIso'].trim()
        ? rec['threadWatermarkIso'].trim()
        : null;
    return {
      SpaceWatermarkIso: spaceWatermarkIso,
      ThreadWatermarkIso: threadWatermarkIso,
      MarkedAtIso: markedAtIso,
    };
  } catch {
    return null;
  }
}

/**
 * Determine whether a local Google Chat manual unread override still blocks native read reconciliation
 * for a given message (`IsThreadReply` evaluates strictly against `ThreadWatermarkIso`).
 */
export function IsGoogleChatManualUnreadOverrideActive(params: {
  Override: GoogleChatManualUnreadOverride | null;
  SpaceWatermarkIso: string | null;
  ThreadWatermarkIso: string | null;
  IsThreadReply: boolean;
}): boolean {
  const { Override, SpaceWatermarkIso, ThreadWatermarkIso, IsThreadReply } = params;
  if (!Override) return false;
  if (IsThreadReply) {
    if (!Override.ThreadWatermarkIso || !ThreadWatermarkIso) return true;
    const cmp = CompareRfc3339Timestamps(ThreadWatermarkIso, Override.ThreadWatermarkIso);
    return cmp === null || cmp <= 0;
  }
  // If either observed native watermark was missing when MarkUnread ran, keep override active
  // until the missing baseline is seeded so a pre-existing watermark cannot masquerade as an advance.
  if (SpaceWatermarkIso && !Override.SpaceWatermarkIso) return true;
  if (ThreadWatermarkIso && !Override.ThreadWatermarkIso) return true;
  const baseline = MaxIsoTimestamp(Override.SpaceWatermarkIso, Override.ThreadWatermarkIso);
  const current = MaxIsoTimestamp(SpaceWatermarkIso, ThreadWatermarkIso);
  if (!baseline || !current) return true;
  const cmp = CompareRfc3339Timestamps(current, baseline);
  return cmp === null || cmp <= 0;
}

/**
 * Convert Google Chat `emojiReactionSummaries` (and optional detailed reactions) into
 * canonical MJ {@link InboxMessageReaction} buckets.
 */
export function MapGoogleChatReactions(
  summaries: ReadonlyArray<GoogleChatRawReactionSummary> | null | undefined,
  detailedReactions: ReadonlyArray<GoogleChatDetailedReaction> | null | undefined = null,
  selfUserKey: string | null = null,
): InboxMessageReaction[] {
  const byEmoji = new Map<string, InboxMessageReaction>();

  if (Array.isArray(detailedReactions)) {
    for (const r of detailedReactions) {
      const emoji = r.Emoji.trim();
      if (!emoji) continue;
      let bucket = byEmoji.get(emoji);
      if (!bucket) {
        bucket = { Emoji: emoji, ReactionType: emoji, Count: 0, Users: [], ReactedByMe: false };
        byEmoji.set(emoji, bucket);
      }
      const userKey = NormalizeGoogleChatUserKey(r.UserID);
      const isSelf = Boolean(selfUserKey && userKey && userKey === selfUserKey);
      const userEntry: InboxMessageReactionUser = {
        ...(r.UserID ? { ID: r.UserID } : {}),
        Name: r.DisplayName?.trim() || r.UserID || 'Google Chat User',
        ...(isSelf ? { IsSelf: true } : {}),
      };
      bucket.Users.push(userEntry);
      bucket.Count = bucket.Users.length;
      if (isSelf) bucket.ReactedByMe = true;
    }
  }

  if (Array.isArray(summaries)) {
    for (const s of summaries) {
      const emoji = s.Emoji.trim();
      if (!emoji || s.Count <= 0) continue;
      const existing = byEmoji.get(emoji);
      if (existing) {
        existing.Count = Math.max(existing.Count, s.Count);
      } else {
        byEmoji.set(emoji, {
          Emoji: emoji,
          ReactionType: emoji,
          Count: s.Count,
          Users: [],
          ReactedByMe: false,
        });
      }
    }
  }

  return [...byEmoji.values()];
}
