import { CompareSlackTs } from '@memberjunction/communication-engine';
import {
  InferAttachmentMimeType,
  SlackShortcodeToEmoji,
} from '@memberjunction/inbox-core';
import type {
  InboxMessageReaction,
  InboxMessageReactionInput,
  PersistedInboxAttachmentMetadata,
} from './base-channel-provider.js';

export const SLACK_MAX_TRACKED_THREADS_PER_CHANNEL = 50; // bounds persisted active thread cursors per channel in SyncCursorJSON
export const SLACK_MAX_TRACKED_THREADS_POLLED_PER_SWEEP = 10; // bounds conversations.replies polling per channel per sweep with fair rotation
export const SLACK_TRACKED_THREAD_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000; // ages out idle threads after 14 days so reply polling stays bounded

/** Channel subscription mode configured in `MJ: Inbox Accounts.SyncPolicyJSON`. */
export type SlackChannelSubscriptionMode = 'all_except_suppressed' | 'selected_only' | 'none';

/** Message inclusion filter mode configured in `MJ: Inbox Accounts.SyncPolicyJSON`. */
export type SlackMessageFilterMode = 'all_messages' | 'mentions_and_participating';

/** Slack conversation types supported by `conversations.list`. */
export type SlackConversationType = 'public_channel' | 'private_channel' | 'mpim' | 'im';

export const ALL_SLACK_CONVERSATION_TYPES: ReadonlyArray<SlackConversationType> = [
  'public_channel',
  'private_channel',
  'mpim',
  'im',
];

/** Parsed Slack channel subscription and message filter policy from `SyncPolicyJSON`. */
export interface SlackChannelSubscriptionPolicy {
  Mode: SlackChannelSubscriptionMode;
  SuppressedChannelIDs: ReadonlySet<string>;
  SelectedChannelIDs: ReadonlySet<string>;
  FilterMode: SlackMessageFilterMode;
  ConversationTypes: ReadonlyArray<SlackConversationType>;
}

/** Resumable per-channel history backfill window persisted when a busy channel exceeds one sweep's page cap. */
export interface SlackChannelPendingBackfill {
  Oldest: string;
  LatestBound: string;
  NextCursor: string;
}

/** Per-account Slack incremental sync cursor persisted inside `MJ: Inbox Accounts.SyncCursorJSON`. */
export interface SlackSyncCursorState {
  SyncedAt?: string;
  ChannelCursors: Record<string, string>;
  /** Per-channel initial sync baseline Slack ts preserved across full syncs for null-LastReadTs fallback. */
  ChannelBaselines?: Record<string, string>;
  PendingBackfills: Record<string, SlackChannelPendingBackfill>;
  ThreadCursors: Record<string, Record<string, string>>;
  /** Per-channel rotation offset for polling tracked threads when >10 active threads exist. */
  ThreadPollOffsets?: Record<string, number>;
  /** Channel ID to resume from on the next sweep after an HTTP 429 throttle so later channels never starve. */
  ResumeFromChannelID?: string;
}

/** Normalized PascalCase Slack reaction payload used internally across Slack channel modules. */
export interface SlackReactionEntry {
  Name: string;
  Count: number;
  Users: ReadonlyArray<string>;
}

/** Resolved Slack user profile descriptor for enriching synced reaction rosters. */
export interface SlackReactionUserProfile {
  Name: string;
  Email?: string;
}

/** Input shape for formatting a Slack conversation subject. */
export interface SlackConversationSubjectInput {
  ChannelID: string;
  Name: string | null;
  IsIm: boolean;
  IsMpim: boolean;
  UserID: string | null;
}

/** Input shape for mapping Slack files into Inbox attachment metadata. */
export interface SlackFileMetadataInput {
  ID: string | null;
  Name: string | null;
  Title: string | null;
  MimeType: string | null;
  SizeBytes: number;
}

function stripOuterColons(value: string): string {
  const trimmed = value.trim();
  let start = 0;
  let end = trimmed.length;
  while (start < end && trimmed[start] === ':') start++;
  while (end > start && trimmed[end - 1] === ':') end--;
  return trimmed.slice(start, end);
}

function extractStringIdSet(raw: unknown): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (typeof item === 'string' && item.trim().length > 0) {
      out.add(item.trim());
    }
  }
  return out;
}

function isValidSlackConversationType(value: unknown): value is SlackConversationType {
  return value === 'public_channel' || value === 'private_channel' || value === 'mpim' || value === 'im';
}

/**
 * Parse Slack channel subscription & message filtering options from `MJ: Inbox Accounts.SyncPolicyJSON`.
 * Supports both top-level properties and nested `ChannelSubscription` / `channelSubscription` / `Slack` / `slack` blocks.
 */
export function ParseSlackChannelSubscriptionPolicy(
  syncPolicyJson: string | null | undefined,
): SlackChannelSubscriptionPolicy {
  const defaults: SlackChannelSubscriptionPolicy = {
    Mode: 'all_except_suppressed',
    SuppressedChannelIDs: new Set<string>(),
    SelectedChannelIDs: new Set<string>(),
    FilterMode: 'all_messages',
    ConversationTypes: ALL_SLACK_CONVERSATION_TYPES,
  };
  if (!syncPolicyJson || !syncPolicyJson.trim()) return defaults;

  let parsed: unknown;
  try {
    parsed = JSON.parse(syncPolicyJson);
  } catch {
    return defaults;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;

  const root = parsed as Record<string, unknown>;
  const nestedCandidate =
    root['ChannelSubscription'] ?? root['channelSubscription'] ?? root['Slack'] ?? root['slack'];
  const src: Record<string, unknown> =
    nestedCandidate && typeof nestedCandidate === 'object' && !Array.isArray(nestedCandidate)
      ? { ...root, ...(nestedCandidate as Record<string, unknown>) }
      : root;

  const rawMode = src['Mode'] ?? src['mode'];
  const mode: SlackChannelSubscriptionMode =
    rawMode === 'selected_only' || rawMode === 'none' || rawMode === 'all_except_suppressed'
      ? rawMode
      : 'all_except_suppressed';

  const rawFilter = src['FilterMode'] ?? src['filterMode'];
  const filterMode: SlackMessageFilterMode =
    rawFilter === 'mentions_and_participating' || rawFilter === 'all_messages'
      ? rawFilter
      : 'all_messages';

  const rawTypes = src['ConversationTypes'] ?? src['conversationTypes'];
  const validTypes = Array.isArray(rawTypes) ? rawTypes.filter(isValidSlackConversationType) : [];

  return {
    Mode: mode,
    SuppressedChannelIDs: extractStringIdSet(src['SuppressedChannelIDs'] ?? src['suppressedChannelIds']),
    SelectedChannelIDs: extractStringIdSet(src['SelectedChannelIDs'] ?? src['selectedChannelIds']),
    FilterMode: filterMode,
    ConversationTypes: validTypes.length > 0 ? validTypes : ALL_SLACK_CONVERSATION_TYPES,
  };
}

/** Evaluates whether a Slack conversation ID is eligible for sync under {@link SlackChannelSubscriptionPolicy}. */
export function ShouldSyncSlackChannel(
  channelId: string,
  policy: SlackChannelSubscriptionPolicy,
): boolean {
  const cleaned = channelId.trim();
  if (!cleaned || policy.Mode === 'none') return false;
  if (policy.Mode === 'selected_only') return policy.SelectedChannelIDs.has(cleaned);
  return !policy.SuppressedChannelIDs.has(cleaned);
}

function parsePendingBackfillsMap(raw: unknown): Record<string, SlackChannelPendingBackfill> {
  const out: Record<string, SlackChannelPendingBackfill> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [chId, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!chId.trim() || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const oldest = typeof obj['Oldest'] === 'string' ? obj['Oldest'].trim() : '';
    const latest = typeof obj['LatestBound'] === 'string' ? obj['LatestBound'].trim() : '';
    const nextCursor = typeof obj['NextCursor'] === 'string' ? obj['NextCursor'].trim() : '';
    if (oldest && latest && nextCursor) {
      out[chId.trim()] = { Oldest: oldest, LatestBound: latest, NextCursor: nextCursor };
    }
  }
  return out;
}

function parseThreadCursorsMap(raw: unknown): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [chId, threadsObj] of Object.entries(raw as Record<string, unknown>)) {
    if (!chId.trim() || !threadsObj || typeof threadsObj !== 'object' || Array.isArray(threadsObj)) continue;
    const inner: Record<string, string> = {};
    for (const [threadTs, lastTs] of Object.entries(threadsObj as Record<string, unknown>)) {
      if (threadTs.trim() && typeof lastTs === 'string' && lastTs.trim()) {
        inner[threadTs.trim()] = lastTs.trim();
      }
    }
    if (Object.keys(inner).length > 0) out[chId.trim()] = inner;
  }
  return out;
}

/** Parse durable per-conversation Slack `oldest` cursors, pending backfills, and active thread cursors from `SyncCursorJSON`. */
export function ParseSlackSyncCursor(cursorJson: string | null | undefined): SlackSyncCursorState {
  const empty: SlackSyncCursorState = { ChannelCursors: {}, PendingBackfills: {}, ThreadCursors: {} };
  if (!cursorJson || !cursorJson.trim()) return empty;
  try {
    const parsed: unknown = JSON.parse(cursorJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
    const obj = parsed as Record<string, unknown>;
    const syncedAt = typeof obj['syncedAt'] === 'string' && obj['syncedAt'].trim() ? obj['syncedAt'].trim() : undefined;
    const rawMap = obj['channelCursors'];
    const channelCursors: Record<string, string> = {};
    if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
      for (const [key, val] of Object.entries(rawMap as Record<string, unknown>)) {
        if (key.trim() && typeof val === 'string' && val.trim()) {
          channelCursors[key.trim()] = val.trim();
        }
      }
    }
    const rawBaselines = obj['channelBaselines'];
    const channelBaselines: Record<string, string> = {};
    if (rawBaselines && typeof rawBaselines === 'object' && !Array.isArray(rawBaselines)) {
      for (const [key, val] of Object.entries(rawBaselines as Record<string, unknown>)) {
        if (key.trim() && typeof val === 'string' && val.trim()) {
          channelBaselines[key.trim()] = val.trim();
        }
      }
    }
    const threadPollOffsets: Record<string, number> = {};
    const rawOffsets = obj['threadPollOffsets'];
    if (rawOffsets && typeof rawOffsets === 'object' && !Array.isArray(rawOffsets)) {
      for (const [chId, val] of Object.entries(rawOffsets as Record<string, unknown>)) {
        if (chId.trim() && typeof val === 'number' && Number.isInteger(val) && val > 0) {
          threadPollOffsets[chId.trim()] = val;
        }
      }
    }
    const resumeFrom =
      typeof obj['resumeFromChannelId'] === 'string' && obj['resumeFromChannelId'].trim()
        ? obj['resumeFromChannelId'].trim()
        : undefined;
    return {
      SyncedAt: syncedAt,
      ChannelCursors: channelCursors,
      ...(Object.keys(channelBaselines).length > 0 ? { ChannelBaselines: channelBaselines } : {}),
      PendingBackfills: parsePendingBackfillsMap(obj['pendingBackfills']),
      ThreadCursors: parseThreadCursorsMap(obj['threadCursors']),
      ...(Object.keys(threadPollOffsets).length > 0 ? { ThreadPollOffsets: threadPollOffsets } : {}),
      ...(resumeFrom ? { ResumeFromChannelID: resumeFrom } : {}),
    };
  } catch {
    return empty;
  }
}

/** Retain only recent active Slack thread cursors per channel (bounded by both age and count). */
export function PruneSlackThreadCursors(
  threadCursors: Readonly<Record<string, string>>,
  nowMs: number = Date.now(),
): Record<string, string> {
  const minEpochSec = Math.max(0, (nowMs - SLACK_TRACKED_THREAD_MAX_AGE_MS) / 1000);
  const entries = Object.entries(threadCursors)
    .filter(([, lastReplyTs]) => {
      const sec = Number.parseFloat(lastReplyTs);
      return Number.isFinite(sec) && sec >= minEpochSec;
    })
    .sort((a, b) => CompareSlackTs(b[1], a[1]));
  return Object.fromEntries(entries.slice(0, SLACK_MAX_TRACKED_THREADS_PER_CHANNEL));
}

/** Serialize updated Slack cursor state back into `SyncCursorJSON` while preserving `syncedAt`. */
export function SerializeSlackCursorJson(
  baseCursorJson: string | null | undefined,
  state: SlackSyncCursorState,
  forceFullSync: boolean,
): string | null {
  let baseObj: Record<string, unknown> = {};
  if (baseCursorJson && baseCursorJson.trim()) {
    try {
      const parsed: unknown = JSON.parse(baseCursorJson);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        baseObj = forceFullSync
          ? typeof record['syncedAt'] === 'string'
            ? { syncedAt: record['syncedAt'] }
            : {}
          : { ...record };
      }
    } catch {
      baseObj = {};
    }
  }
  delete baseObj['channelCursors'];
  delete baseObj['channelBaselines'];
  delete baseObj['pendingBackfills'];
  delete baseObj['threadCursors'];
  delete baseObj['threadPollOffsets'];
  delete baseObj['resumeFromChannelId'];

  if (Object.keys(state.ChannelCursors).length > 0) baseObj['channelCursors'] = { ...state.ChannelCursors };
  if (state.ChannelBaselines && Object.keys(state.ChannelBaselines).length > 0) {
    baseObj['channelBaselines'] = { ...state.ChannelBaselines };
  }
  if (Object.keys(state.PendingBackfills).length > 0) baseObj['pendingBackfills'] = { ...state.PendingBackfills };
  if (state.ResumeFromChannelID) baseObj['resumeFromChannelId'] = state.ResumeFromChannelID;

  const prunedThreads: Record<string, Record<string, string>> = {};
  for (const [chId, map] of Object.entries(state.ThreadCursors)) {
    const pruned = PruneSlackThreadCursors(map);
    if (Object.keys(pruned).length > 0) prunedThreads[chId] = pruned;
  }
  if (Object.keys(prunedThreads).length > 0) baseObj['threadCursors'] = prunedThreads;
  if (state.ThreadPollOffsets) {
    const cleanOffsets: Record<string, number> = {};
    for (const [chId, offset] of Object.entries(state.ThreadPollOffsets)) {
      if (prunedThreads[chId] && Number.isInteger(offset) && offset > 0) {
        cleanOffsets[chId] = offset;
      }
    }
    if (Object.keys(cleanOffsets).length > 0) baseObj['threadPollOffsets'] = cleanOffsets;
  }

  return Object.keys(baseObj).length > 0 ? JSON.stringify(baseObj) : null;
}

export function SlackTsToEpochMs(ts: string | undefined): number {
  if (!ts) return Date.now();
  const parsed = Number.parseFloat(ts);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 1000) : Date.now();
}

export function EpochMsToSlackTs(ms: number): string {
  return Math.max(0, ms / 1000).toFixed(6);
}

export function MaxSlackTs(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return CompareSlackTs(a, b) >= 0 ? a : b;
}

export function TextMentionsSlackUser(text: string | undefined, userId: string): boolean {
  if (!text || !userId) return false;
  return text.includes(`<@${userId}>`) || text.includes(`<@${userId}|`);
}

export function FormatSlackConversationSubject(
  conv: SlackConversationSubjectInput,
  dmPartnerName: string | null,
): string {
  const channelId = conv.ChannelID.trim() || 'channel';
  if (conv.IsIm) return `DM: ${dmPartnerName || conv.UserID || channelId}`;
  if (conv.IsMpim) return `Group DM: ${(conv.Name || channelId).replace(/^mpdm-/, '')}`;
  return `#${(conv.Name || channelId).replace(/^#/, '')}`;
}

/** Resolve displayable plain text for a Slack message, synthesizing a descriptive fallback for textless `file_share` posts. */
export function ResolveSlackMessagePlainText(msg: {
  Text: string;
  Files: ReadonlyArray<SlackFileMetadataInput>;
}): string {
  if (msg.Text.trim().length > 0) return msg.Text;
  if (msg.Files.length > 0) {
    const names = msg.Files.map((f) => (f.Title || f.Name || '').trim()).filter(Boolean);
    return names.length > 0 ? `[File shared in Slack: ${names.join(', ')}]` : '[File shared in Slack]';
  }
  return '';
}

export function MapSlackFilesToAttachments(
  files: ReadonlyArray<SlackFileMetadataInput>,
): PersistedInboxAttachmentMetadata[] {
  if (files.length === 0) return [];
  return files.map((file, idx) => {
    const fileName = (file.Name || file.Title || `slack-file-${idx + 1}`).trim();
    return {
      ID: file.ID || `slack-file-${idx + 1}`,
      FileName: fileName,
      ContentType: InferAttachmentMimeType(fileName, file.MimeType ?? undefined),
      SizeBytes: file.SizeBytes,
      IsInline: false,
      AttachmentKind: 'File',
    };
  });
}

export function ParseSlackReactionEntries(
  rawReactions: ReadonlyArray<SlackReactionEntry> | null | undefined,
  selfSlackUserId?: string | null,
  displayNamesByUserId?: ReadonlyMap<string, string | SlackReactionUserProfile>,
): InboxMessageReaction[] {
  if (!Array.isArray(rawReactions) || rawReactions.length === 0) return [];
  const selfLower = (selfSlackUserId ?? '').trim().toLowerCase();
  const out: InboxMessageReaction[] = [];

  for (const raw of rawReactions) {
    const name = stripOuterColons(raw.Name ?? '');
    if (!name) continue;
    const emoji = SlackShortcodeToEmoji(name);
    const rawUsers = raw.Users.filter((u) => u.trim().length > 0);
    const users = rawUsers.map((uid) => {
      const profile = displayNamesByUserId?.get(uid);
      const resolvedName =
        typeof profile === 'string'
          ? profile.trim() || uid
          : profile?.Name?.trim() || uid;
      const resolvedEmail =
        typeof profile === 'object' && profile?.Email?.trim() ? profile.Email.trim() : undefined;
      const isSelf = selfLower.length > 0 && uid.trim().toLowerCase() === selfLower;
      return {
        ID: uid,
        Name: resolvedName,
        ...(resolvedEmail ? { Email: resolvedEmail } : {}),
        ...(isSelf ? { IsSelf: true } : {}),
      };
    });
    const count = raw.Count > 0 ? raw.Count : users.length;
    if (count <= 0) continue;
    const reactedByMe =
      selfLower.length > 0 && rawUsers.some((u) => u.trim().toLowerCase() === selfLower);
    out.push({ Emoji: emoji, ReactionType: name, Count: count, Users: users, ReactedByMe: reactedByMe });
  }
  return out;
}

export function ParseSlackReactionTarget(input: InboxMessageReactionInput): {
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
