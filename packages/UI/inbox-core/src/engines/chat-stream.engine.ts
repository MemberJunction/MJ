/**
 * Pure L0 Chat-Stream layout & formatting engine (zero DOM, zero framework deps).
 * Computes channel-aware chat stream windowing, self-message detection, 5-minute
 * consecutive-sender grouping, date-separator pills, unread boundary placement,
 * exact local timestamps, and plain-text quoted-reply extraction.
 */

import type {
  InboxMessageModel,
  InboxParticipantModel,
  InboxThreadModel,
} from '../types/inbox-models.js';
import { IsChatChannelThread, IsUuidIdentifier } from './compose-reply.engine.js';
import { IsRealInboxMessage } from './stream-state.engine.js';

/** Time window (5 minutes) within which consecutive messages from the same sender group tightly. */
export const CHAT_CONSECUTIVE_GROUP_WINDOW_MS = 5 * 60 * 1000; // matches Teams/Slack 5-minute consecutive-sender burst grouping

/** Number of most-recent chat messages shown immediately upon opening a chat thread. */
export const DEFAULT_CHAT_INITIAL_VISIBLE_COUNT = 20; // fits rich chat history immediately without hiding messages behind a 2-message collapse pill

/** Number of additional earlier chat messages revealed per "Load earlier messages" expansion. */
export const CHAT_LOAD_EARLIER_PAGE_SIZE = 20; // balanced incremental batch size when paging upward through chat history

/** Compact quoted-reply metadata displayed inside a chat bubble header card. */
export interface InboxChatQuotedReplyModel {
  SenderName: string | null;
  TimestampLabel: string | null;
  PreviewText: string;
}

/** Enriched per-message layout metadata computed for one row of a chat stream. */
export interface InboxChatStreamItemModel {
  Message: InboxMessageModel;
  IsSelf: boolean;
  IsGroupedWithPrevious: boolean;
  DateSeparatorLabel: string | null;
  ShowUnreadDividerBefore: boolean;
  ExactTimestampLabel: string;
  ShortTimeLabel: string;
  FullTimestampLabel: string;
  IsSpecialState: boolean;
}

/** Windowed chat-stream layout plan returned by {@link BuildChatStreamPlan}. */
export interface InboxChatStreamPlanModel {
  Items: InboxChatStreamItemModel[];
  HiddenEarlierCount: number;
  TotalCount: number;
  VisibleCount: number;
}

/** Options for {@link BuildChatStreamPlan}. */
export interface InboxChatStreamPlanOptions {
  CurrentUserAddress?: string | null;
  AccountAddress?: string | null;
  Participants?: ReadonlyArray<InboxParticipantModel>;
  IsRead?: boolean;
  UnreadCount?: number;
  VisibleCount?: number;
  NowMs?: number;
}

/** Determine whether a thread should render in Chat Stream mode rather than Email Cards mode. */
export function IsChatStreamThread(
  thread:
    | Pick<InboxThreadModel, 'ChannelShape' | 'ChannelDriverClass' | 'SourceChannelKind' | 'ChannelDisplayName'>
    | null
    | undefined,
): boolean {
  return IsChatChannelThread(thread);
}

/** Normalize a non-empty email/handle string for case-insensitive matching. */
function normalizeIdentity(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

/**
 * Determine whether a message was authored by the current signed-in user so chat streams
 * can right-align self bubbles with brand tinting.
 */
export function IsChatMessageFromSelf(
  message: Pick<
    InboxMessageModel,
    'Direction' | 'SenderAddress' | 'SenderName' | 'SenderExternalUserID' | 'IsDraft' | 'OutboxState'
  >,
  currentUserAddress?: string | null,
  accountAddress?: string | null,
  participants?: ReadonlyArray<InboxParticipantModel>,
): boolean {
  if (message.Direction === 'Outbound' || message.IsDraft) {
    return true;
  }
  if (message.OutboxState && message.OutboxState !== 'None') {
    return true;
  }
  const selfAddresses = new Set<string>();
  for (const raw of [currentUserAddress, accountAddress]) {
    const norm = normalizeIdentity(raw);
    if (norm && !IsUuidIdentifier(norm)) {
      selfAddresses.add(norm);
    }
  }
  const selfExternalIds = new Set<string>();
  const selfNames = new Set<string>();
  for (const pt of participants ?? []) {
    if (!pt.IsSelf) continue;
    const addr = normalizeIdentity(pt.Address);
    if (addr && !IsUuidIdentifier(addr)) selfAddresses.add(addr);
    const extId = normalizeIdentity(pt.ExternalUserID);
    if (extId) selfExternalIds.add(extId);
    const name = normalizeIdentity(pt.Name);
    if (name) selfNames.add(name);
  }

  const msgAddr = normalizeIdentity(message.SenderAddress);
  if (msgAddr && !IsUuidIdentifier(msgAddr) && selfAddresses.has(msgAddr)) {
    return true;
  }
  const msgExt = normalizeIdentity(message.SenderExternalUserID);
  if (msgExt && selfExternalIds.has(msgExt)) {
    return true;
  }
  if (msgAddr && IsUuidIdentifier(msgAddr) && selfExternalIds.has(msgAddr)) {
    return true;
  }
  if (!msgAddr || IsUuidIdentifier(msgAddr)) {
    const msgName = normalizeIdentity(message.SenderName);
    if (msgName && selfNames.has(msgName)) {
      return true;
    }
  }
  return false;
}

/** Return a stable local calendar-day key (`YYYY-MM-DD`) for day-boundary comparison. */
function getLocalCalendarDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Compute difference in local calendar days between `target` and `reference` (`0` = today, `1` = yesterday). */
function getLocalCalendarDayOffset(target: Date, reference: Date): number {
  const targetMidnight = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
  const refMidnight = new Date(reference.getFullYear(), reference.getMonth(), reference.getDate()).getTime();
  const dayMs = 86_400_000; // milliseconds in a standard 24h calendar day
  return Math.round((refMidnight - targetMidnight) / dayMs);
}

/**
 * Format a calendar-day pill label (`Today`, `Yesterday`, `Dec 27`, or `Dec 27, 2025` for prior years).
 */
export function FormatChatDateSeparator(iso: string, nowMs: number = Date.now()): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return iso;
  }
  const date = new Date(ms);
  const now = new Date(nowMs);
  const offset = getLocalCalendarDayOffset(date, now);
  if (offset === 0) return 'Today';
  if (offset === 1) return 'Yesterday';
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Format a crisp local clock time (`12:35 PM`). */
export function FormatChatShortClockTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return iso;
  }
  return new Date(ms).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * Format an exact chat timestamp: crisp local time (`12:35 PM`) for today, or
 * `Dec 27, 4:15 PM` (with year when different) for older days — never ambiguous `1h` / `1h`.
 */
export function FormatChatMessageTimestamp(iso: string, nowMs: number = Date.now()): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return iso;
  }
  const date = new Date(ms);
  const now = new Date(nowMs);
  const timeStr = FormatChatShortClockTime(iso);
  if (getLocalCalendarDayOffset(date, now) === 0) {
    return timeStr;
  }
  const dateStr =
    date.getFullYear() === now.getFullYear()
      ? date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
      : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  return `${dateStr}, ${timeStr}`;
}

/** Format a full human-readable timestamp tooltip string. */
export function FormatChatFullTimestamp(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return iso;
  }
  return new Date(ms).toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function resolveSenderIdentityKey(message: InboxMessageModel, isSelf: boolean): string {
  if (isSelf) {
    return '__self__';
  }
  const addr = normalizeIdentity(message.SenderAddress);
  if (addr) return `addr:${addr}`;
  const ext = normalizeIdentity(message.SenderExternalUserID);
  if (ext) return `ext:${ext}`;
  return `name:${normalizeIdentity(message.SenderName)}`;
}

function isSpecialOutboxOrDraftMessage(message: InboxMessageModel): boolean {
  return !IsRealInboxMessage(message);
}

/**
 * Resolve the index within `windowed` where the `New` / `Last read` unread divider should appear,
 * or `-1` when the thread is read or has no known unread boundary inside the visible window.
 */
function resolveUnreadDividerIndex(
  windowed: ReadonlyArray<InboxMessageModel>,
  selfFlags: ReadonlyArray<boolean>,
  hiddenEarlierCount: number,
  isRead: boolean,
  unreadCount: number,
): number {
  if (isRead || windowed.length === 0) {
    return -1;
  }
  const safeUnreadCount = Number.isFinite(unreadCount) && unreadCount > 0 ? Math.floor(unreadCount) : 0;
  if (safeUnreadCount > 0) {
    let seenInbound = 0;
    let firstUnreadIdx = -1;
    for (let i = windowed.length - 1; i >= 0; i--) {
      if (!selfFlags[i]) {
        seenInbound++;
        firstUnreadIdx = i;
        if (seenInbound >= safeUnreadCount) {
          break;
        }
      }
    }
    if (firstUnreadIdx > 0 || (firstUnreadIdx === 0 && hiddenEarlierCount > 0)) {
      return firstUnreadIdx;
    }
    return -1;
  }

  // Fallback when thread.IsRead === false but UnreadCount was not populated:
  // place divider right before the final contiguous inbound burst if preceded by an earlier message.
  let lastSelfIdx = -1;
  for (let i = windowed.length - 1; i >= 0; i--) {
    if (selfFlags[i]) {
      lastSelfIdx = i;
      break;
    }
  }
  if (lastSelfIdx >= 0 && lastSelfIdx < windowed.length - 1) {
    return lastSelfIdx + 1;
  }
  return -1;
}

/**
 * Compute windowed, grouped, date-separated chat stream items for rendering a chat conversation.
 */
export function BuildChatStreamPlan(
  messages: ReadonlyArray<InboxMessageModel>,
  options: InboxChatStreamPlanOptions = {},
): InboxChatStreamPlanModel {
  const totalCount = messages.length;
  const requestedVisible =
    typeof options.VisibleCount === 'number' && options.VisibleCount > 0
      ? Math.floor(options.VisibleCount)
      : DEFAULT_CHAT_INITIAL_VISIBLE_COUNT;
  const visibleCount = Math.min(totalCount, requestedVisible);
  const startIdx = Math.max(0, totalCount - visibleCount);
  const windowed = messages.slice(startIdx);
  const hiddenEarlierCount = startIdx;
  const nowMs = options.NowMs ?? Date.now();

  const selfFlags = windowed.map((m) =>
    IsChatMessageFromSelf(m, options.CurrentUserAddress, options.AccountAddress, options.Participants),
  );
  const unreadDividerIndex = resolveUnreadDividerIndex(
    windowed,
    selfFlags,
    hiddenEarlierCount,
    Boolean(options.IsRead),
    options.UnreadCount ?? 0,
  );

  const items: InboxChatStreamItemModel[] = [];
  let prevDayKey: string | null = null;
  let prevSenderKey: string | null = null;
  let prevMs: number | null = null;
  let prevSpecial = false;

  for (let i = 0; i < windowed.length; i++) {
    const msg = windowed[i]!;
    const isSelf = selfFlags[i]!;
    const isSpecial = isSpecialOutboxOrDraftMessage(msg);
    const ms = Date.parse(msg.SentOrReceivedAt);
    const validMs = Number.isNaN(ms) ? null : ms;
    const dayKey = validMs !== null ? getLocalCalendarDayKey(new Date(validMs)) : null;

    const dateSeparatorLabel =
      dayKey !== null && dayKey !== prevDayKey ? FormatChatDateSeparator(msg.SentOrReceivedAt, nowMs) : null;
    const showUnreadDividerBefore = i === unreadDividerIndex;
    const senderKey = resolveSenderIdentityKey(msg, isSelf);

    const withinGroupWindow =
      prevMs !== null &&
      validMs !== null &&
      validMs >= prevMs &&
      validMs - prevMs <= CHAT_CONSECUTIVE_GROUP_WINDOW_MS;

    const isGroupedWithPrevious =
      i > 0 &&
      !isSpecial &&
      !prevSpecial &&
      dateSeparatorLabel === null &&
      !showUnreadDividerBefore &&
      prevSenderKey === senderKey &&
      withinGroupWindow;

    items.push({
      Message: msg,
      IsSelf: isSelf,
      IsGroupedWithPrevious: isGroupedWithPrevious,
      DateSeparatorLabel: dateSeparatorLabel,
      ShowUnreadDividerBefore: showUnreadDividerBefore,
      ExactTimestampLabel: FormatChatMessageTimestamp(msg.SentOrReceivedAt, nowMs),
      ShortTimeLabel: FormatChatShortClockTime(msg.SentOrReceivedAt),
      FullTimestampLabel: FormatChatFullTimestamp(msg.SentOrReceivedAt),
      IsSpecialState: isSpecial,
    });

    prevDayKey = dayKey;
    prevSenderKey = senderKey;
    prevMs = validMs;
    prevSpecial = isSpecial;
  }

  return {
    Items: items,
    HiddenEarlierCount: hiddenEarlierCount,
    TotalCount: totalCount,
    VisibleCount: windowed.length,
  };
}

const ON_WROTE_HEADER_RE = /^On\s+(.+?),\s+(.+?)\s+wrote:\s*$/i;
const NAME_COLON_QUOTE_RE = /^([^:\n]{1,64}):\s+(.+)$/;

/**
 * Parse a plain-text quoted reply (`message.QuotedText` or leading `> ...` lines) into a compact
 * {@link InboxChatQuotedReplyModel} header card.
 */
export function ParsePlainTextQuotedReply(rawQuoted: string | null | undefined): InboxChatQuotedReplyModel | null {
  if (!rawQuoted || !rawQuoted.trim()) {
    return null;
  }
  const lines = rawQuoted
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^\s*(?:>\s*)+/, '').trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return null;
  }

  let senderName: string | null = null;
  let timestampLabel: string | null = null;
  let snippetLines = lines;

  const first = lines[0]!;
  const onWroteMatch = ON_WROTE_HEADER_RE.exec(first);
  if (onWroteMatch && lines.length > 1) {
    timestampLabel = onWroteMatch[1]?.trim() || null;
    senderName = onWroteMatch[2]?.trim() || null;
    snippetLines = lines.slice(1);
  } else if (lines.length === 1) {
    const colonMatch = NAME_COLON_QUOTE_RE.exec(first);
    if (colonMatch && !/^https?$/i.test(colonMatch[1]!.trim())) {
      senderName = colonMatch[1]!.trim();
      snippetLines = [colonMatch[2]!.trim()];
    }
  }

  const previewText = snippetLines.join(' ').replace(/\s+/g, ' ').trim();
  if (!previewText) {
    return null;
  }
  return {
    SenderName: senderName,
    TimestampLabel: timestampLabel,
    PreviewText: previewText,
  };
}
