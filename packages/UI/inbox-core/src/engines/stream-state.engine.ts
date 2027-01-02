/**
 * Pure L0 Inbox stream state machine: views, channel filter, unread-only, density,
 * busy-chat collapse (`DecideSurface`), and keyboard `j`/`k` navigation.
 */

import {
  IsNotificationThread,
  type InboxBumpOnOwnReplyMode,
  type InboxChannelTypeModel,
  type InboxDensity,
  type InboxMessageModel,
  type InboxThreadModel,
  type InboxViewKey,
} from '../types/inbox-models.js';
import {
  IsChatConversationModel,
  ResolveThreadCapabilities,
} from './channel-capabilities.engine.js';
import { InboxIdsEqual } from './inbox-ids.js';

/**
 * Return `true` when `message` represents a real received or sent message — excluding
 * drafts (`IsDraft` or `MessageKind === 'Draft'`) and messages in `Queued`, `Sending`,
 * `Pending Approval`, `Cancelled`, or `Failed` outbox state.
 */
export function IsRealInboxMessage(
  message: Pick<InboxMessageModel, 'IsDraft' | 'OutboxState' | 'MessageKind'>,
): boolean {
  if (message.IsDraft || message.MessageKind === 'Draft') {
    return false;
  }
  const state = message.OutboxState;
  if (state !== undefined && state !== 'None' && state !== 'Sent') {
    return false;
  }
  return true;
}

/**
 * Return the latest real (received or sent) message in `thread`, or `null` when the thread
 * has no sent or received messages (for example, an unsent compose thread or a thread
 * containing only drafts/cancelled/queued/pending/failed rows).
 */
export function GetLatestRealInboxMessage(
  thread: Pick<InboxThreadModel, 'Messages'> | null | undefined,
): InboxMessageModel | null {
  if (!thread || !Array.isArray(thread.Messages) || thread.Messages.length === 0) {
    return null;
  }
  for (let i = thread.Messages.length - 1; i >= 0; i--) {
    const candidate = thread.Messages[i];
    if (candidate && IsRealInboxMessage(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Resolve the visible non-inline attachment count for a thread.
 * Prefers the authoritative server-computed `AttachmentCount` when present, and falls back to
 * counting non-inline attachments across committed messages when hydrated or constructed locally.
 */
export function ResolveThreadAttachmentCount(
  thread: Pick<InboxThreadModel, 'AttachmentCount' | 'Messages'> | null | undefined,
): number {
  if (!thread) return 0;
  if (typeof thread.AttachmentCount === 'number' && Number.isFinite(thread.AttachmentCount)) {
    return Math.max(0, Math.floor(thread.AttachmentCount));
  }
  if (!Array.isArray(thread.Messages) || thread.Messages.length === 0) {
    return 0;
  }
  let count = 0;
  for (const msg of thread.Messages) {
    if (!msg || msg.IsDraft || msg.MessageKind === 'Draft' || msg.OutboxState === 'Cancelled') {
      continue;
    }
    if (msg.OutboxState === 'Failed' || msg.OutboxState === 'Pending Approval') {
      continue;
    }
    for (const att of msg.Attachments ?? []) {
      if (att && att.IsInline !== true) {
        count++;
      }
    }
  }
  return count;
}

/** Default messages/hour threshold above which unmentioned busy chats collapse. */
export const DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD = 5; // aligns with governance policy BusyChatCollapseThreshold default

/** Surface decision returned by {@link DecideSurface} for a thread. */
export interface InboxSurfaceDecision {
  ShouldCollapse: boolean;
  VisibleTailCount: number;
  HiddenCount: number;
  Reason: string | null;
}

/** Immutable snapshot of stream filter & navigation state. */
export interface InboxStreamFilterState {
  ActiveView: InboxViewKey;
  /** Active `MJ: User Views` ID when filtering via a standard or custom `MJ: User Views` record. */
  ActiveUserViewID?: string | null;
  ActiveUserViewIsCustom?: boolean;
  ChannelTypeID: string | null;
  AccountID: string | null;
  /** Optional Cross-App Project filter (`MJ: Projects.ID`) toggled from the Inbox left rail. */
  ProjectID?: string | null;
  UnreadOnly: boolean;
  HasAttachmentsOnly?: boolean;
  /** Optional ephemeral client-side text filter applied to the currently loaded thread list. */
  ListFilterQuery?: string;
  Density: InboxDensity;
  SelectedThreadID: string | null;
  BusyChatCollapseThreshold: number;
}

/** Per-view counts rendered in the left navigation rail. */
export interface InboxViewCounts {
  Inbox: number;
  /** Unread open thread count in the Inbox view (drives the Inbox left-rail badge). */
  InboxUnread?: number;
  /** Open Needs you count across notifications and threads. */
  NeedsYou?: number;
  /** Total notification count for the Notifications view. */
  Notifications?: number;
  /** Unread notification count (drives Notifications rail badge). */
  NotificationsUnread?: number;
  /** Combined unread count across threads and notifications. */
  Unread?: number;
  NeedsReply: number;
  Starred: number;
  Snoozed: number;
  Archive: number;
  Sent: number;
  Attachments: number;
  Trash?: number;
  /** Authoritative per-account unread open thread counts keyed by lowercase `AccountID`. */
  AccountUnreadCounts?: Record<string, number>;
}

/** Resolved left-rail badge presentation for a standard Inbox view. */
export interface InboxRailViewBadge {
  /** Numeric count to display in the left-rail badge, or `null` when hidden. */
  BadgeCount: number | null;
  /** True when the badge should receive subtle unread emphasis (Inbox when unread > 0). */
  Emphasize: boolean;
  /** Optional native `title` tooltip (e.g. `"3 unread · 119 total"` for Inbox). */
  Title: string | null;
}

/** Human-readable display labels for every Inbox view. */
export const INBOX_VIEW_LABELS: Readonly<Record<InboxViewKey, string>> = {
  inbox: 'Inbox',
  needsYou: 'Needs You',
  notifications: 'Notifications',
  unread: 'Unread',
  needsReply: 'Needs Reply',
  starred: 'Starred',
  snoozed: 'Snoozed',
  archive: 'Archive',
  sent: 'Sent',
  attachments: 'Attachments',
  trash: 'Deleted',
  calendar: 'Calendar',
};

/** Ordered list of views displayed in the left navigation rail (`trash` is shown conditionally when 1+ trash-capable account exists). */
export const INBOX_VIEW_ORDER: ReadonlyArray<InboxViewKey> = [
  'inbox',
  'needsYou',
  'starred',
  'snoozed',
  'needsReply',
  'sent',
  'attachments',
  'archive',
  'trash',
];

/** Create a default initial stream filter state. */
export function CreateInitialStreamState(
  overrides?: Partial<InboxStreamFilterState>,
): InboxStreamFilterState {
  return {
    ActiveView: overrides?.ActiveView ?? 'inbox',
    ActiveUserViewID: overrides?.ActiveUserViewID ?? null,
    ActiveUserViewIsCustom: overrides?.ActiveUserViewIsCustom ?? false,
    ChannelTypeID: overrides?.ChannelTypeID ?? null,
    AccountID: overrides?.AccountID ?? null,
    ProjectID: overrides?.ProjectID ?? null,
    UnreadOnly: overrides?.UnreadOnly ?? false,
    HasAttachmentsOnly: overrides?.HasAttachmentsOnly ?? false,
    ListFilterQuery: overrides?.ListFilterQuery ?? '',
    Density: overrides?.Density ?? 'comfortable',
    SelectedThreadID: overrides?.SelectedThreadID ?? null,
    BusyChatCollapseThreshold:
      overrides?.BusyChatCollapseThreshold ?? DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD,
  };
}

/**
 * Deterministic `$0` busy-chat collapse engine (`DecideSurface`).
 * Collapses noisy conversation rooms when message velocity exceeds threshold
 * and the current user is not directly mentioned.
 */
export function DecideSurface(
  thread: InboxThreadModel,
  threshold: number = DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD,
): InboxSurfaceDecision {
  const safeThreshold = Math.max(1, threshold);
  const tailCount = 2; // always keep the latest 2 messages visible for immediate context
  if (
    thread.ChannelShape === 'Conversation' &&
    !thread.MentionsCurrentUser &&
    thread.MessagesPerHour > safeThreshold &&
    thread.MessageCount > tailCount
  ) {
    return {
      ShouldCollapse: true,
      VisibleTailCount: tailCount,
      HiddenCount: Math.max(0, thread.MessageCount - tailCount),
      Reason: `Busy channel (${thread.MessagesPerHour} msgs/hr, no @mention) collapsed to latest ${tailCount} messages.`,
    };
  }
  return {
    ShouldCollapse: false,
    VisibleTailCount: thread.MessageCount,
    HiddenCount: 0,
    Reason: null,
  };
}

/** Return true when an item belongs in the collapsible pinned `Needs you` section. */
export function IsThreadNeedsYou(
  thread: Pick<
    InboxThreadModel,
    'ItemKind' | 'ChannelDriverClass' | 'NeedsAction' | 'ActionCompletedAt' | 'Status'
  > | null | undefined,
): boolean {
  if (!thread) return false;
  if (IsNotificationThread(thread)) {
    return Boolean(thread.NeedsAction && !thread.ActionCompletedAt);
  }
  return thread.Status === 'Open' && Boolean(thread.NeedsAction && !thread.ActionCompletedAt);
}

const PRIORITY_SORT_WEIGHT: Readonly<Record<string, number>> = {
  Urgent: 0,
  High: 1,
  Normal: 2,
  Low: 3,
};

function resolvePriorityWeight(thread: InboxThreadModel): number {
  const key = thread.TriagePriority ?? thread.NotificationPriority ?? 'Normal';
  return PRIORITY_SORT_WEIGHT[key] ?? 2;
}

/**
 * Partition an already-sorted stream list into pinned `NeedsYou` items (sorted by priority
 * first, then newest activity) and remaining `Chronological` items in their original order.
 */
export function PartitionNeedsYouThreads(
  threads: ReadonlyArray<InboxThreadModel>,
): { NeedsYou: InboxThreadModel[]; Chronological: InboxThreadModel[] } {
  const needsYou: InboxThreadModel[] = [];
  const chronological: InboxThreadModel[] = [];
  for (const thread of threads) {
    if (IsThreadNeedsYou(thread)) {
      needsYou.push(thread);
    } else {
      chronological.push(thread);
    }
  }
  needsYou.sort((a, b) => {
    const pDiff = resolvePriorityWeight(a) - resolvePriorityWeight(b);
    if (pDiff !== 0) return pDiff;
    const ta = Date.parse(a.LastActivityAt);
    const tb = Date.parse(b.LastActivityAt);
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  });
  return { NeedsYou: needsYou, Chronological: chronological };
}

/** Check whether a thread or notification matches a specific Inbox view. */
export function ThreadMatchesView(thread: InboxThreadModel, view: InboxViewKey): boolean {
  if (IsNotificationThread(thread)) {
    switch (view) {
      case 'inbox':
      case 'notifications':
        return true;
      case 'needsYou':
        return Boolean(thread.NeedsAction && !thread.ActionCompletedAt);
      case 'unread':
        return !thread.IsRead;
      default:
        return false;
    }
  }
  switch (view) {
    case 'inbox':
      return thread.Status === 'Open';
    case 'needsYou':
      return thread.Status === 'Open' && Boolean(thread.NeedsAction || thread.NeedsReply);
    case 'needsReply':
      return thread.Status === 'Open' && thread.NeedsReply;
    case 'unread':
      return thread.Status === 'Open' && !thread.IsRead;
    case 'notifications':
      return false;
    case 'starred':
      return thread.IsStarred && thread.Status !== 'Trash';
    case 'snoozed':
      return thread.Status === 'Snoozed';
    case 'archive':
      return thread.Status === 'Archived';
    case 'trash':
      return thread.Status === 'Trash';
    case 'sent':
      return thread.HasSentMessage && thread.Status !== 'Trash';
    case 'attachments':
      return ResolveThreadAttachmentCount(thread) > 0 && thread.Status !== 'Trash';
    default:
      return false;
  }
}

/**
 * Resolve the effective sort timestamp (epoch ms) for a thread honoring `BumpOnOwnReply`
 * strictly via provider `ConversationModel` metadata (zero hardcoded vendor checks).
 */
export function ResolveThreadSortTimestampMs(
  thread: InboxThreadModel,
  bumpOnOwnReply: InboxBumpOnOwnReplyMode = 'chat-only',
  channelTypes?: ReadonlyArray<InboxChannelTypeModel>,
): number {
  const lastActivityMs = Date.parse(thread.LastActivityAt);
  const safeActivityMs = Number.isFinite(lastActivityMs) ? lastActivityMs : 0;

  if (bumpOnOwnReply === 'always') {
    return safeActivityMs;
  }

  if (bumpOnOwnReply === 'chat-only') {
    const caps = ResolveThreadCapabilities(thread, channelTypes);
    if (IsChatConversationModel(caps)) {
      return safeActivityMs;
    }
  }

  // Prefer authoritative server LastInboundAt, else scan hydrated inbound non-draft messages.
  if (thread.LastInboundAt) {
    const inboundMs = Date.parse(thread.LastInboundAt);
    if (Number.isFinite(inboundMs)) {
      return inboundMs;
    }
  }
  let latestInboundMs = Number.NaN;
  for (const msg of thread.Messages ?? []) {
    if (!IsRealInboxMessage(msg) || msg.Direction !== 'Inbound') continue;
    const ms = Date.parse(msg.SentOrReceivedAt);
    if (Number.isFinite(ms) && (Number.isNaN(latestInboundMs) || ms > latestInboundMs)) {
      latestInboundMs = ms;
    }
  }
  return Number.isFinite(latestInboundMs) ? latestInboundMs : safeActivityMs;
}

/**
 * Case-insensitive substring matcher for the middle-column inline thread list filter.
 * Filters the currently loaded list across subject, sender, snippet, channel, tags,
 * participants, and active linked MJ record names.
 */
export function ThreadMatchesListFilter(
  thread: InboxThreadModel,
  query: string | null | undefined,
): boolean {
  const needle = (query ?? '').trim().toLowerCase();
  if (!needle) return true;
  if ((thread.Subject ?? '').toLowerCase().includes(needle)) return true;
  if ((thread.SenderName ?? '').toLowerCase().includes(needle)) return true;
  if ((thread.SenderAddress ?? '').toLowerCase().includes(needle)) return true;
  if ((thread.Snippet ?? '').toLowerCase().includes(needle)) return true;
  if ((thread.ChannelDisplayName ?? '').toLowerCase().includes(needle)) return true;
  if ((thread.ContainerName ?? '').toLowerCase().includes(needle)) return true;
  if ((thread.SubContainerName ?? '').toLowerCase().includes(needle)) return true;
  if ((thread.NotificationSourceAppName ?? '').toLowerCase().includes(needle)) return true;
  if ((thread.NotificationTypeName ?? '').toLowerCase().includes(needle)) return true;
  if ((thread.Tags ?? []).some((tag) => (tag ?? '').toLowerCase().includes(needle))) return true;
  if (
    (thread.Participants ?? []).some(
      (p) =>
        (p.Name ?? '').toLowerCase().includes(needle) ||
        (p.Address ?? '').toLowerCase().includes(needle),
    )
  ) {
    return true;
  }
  if (
    (thread.EntityLinks ?? []).some(
      (link) =>
        link.State !== 'Dismissed' &&
        link.State !== 'Retracted' &&
        (link.DisplayName ?? '').toLowerCase().includes(needle),
    )
  ) {
    return true;
  }
  return false;
}

/** Filter and sort threads for the current stream state. */
export function SelectVisibleThreads(
  threads: ReadonlyArray<InboxThreadModel>,
  state: InboxStreamFilterState,
  options?: {
    BumpOnOwnReply?: InboxBumpOnOwnReplyMode;
    ChannelTypes?: ReadonlyArray<InboxChannelTypeModel>;
  },
): InboxThreadModel[] {
  const isCustomServerView = Boolean(state.ActiveUserViewID && state.ActiveUserViewIsCustom);
  const filtered = threads.filter((thread) => {
    if (!isCustomServerView && !ThreadMatchesView(thread, state.ActiveView)) {
      return false;
    }
    if (state.ChannelTypeID && thread.ChannelTypeID.toLowerCase() !== state.ChannelTypeID.toLowerCase()) {
      return false;
    }
    if (state.AccountID && thread.AccountID.toLowerCase() !== state.AccountID.toLowerCase()) {
      return false;
    }
    if (state.ProjectID) {
      const hasProject = (thread.Projects ?? []).some(
        (p) => InboxIdsEqual(p.ProjectID, state.ProjectID),
      );
      if (!hasProject) {
        return false;
      }
    }
    if (state.UnreadOnly && thread.IsRead) {
      return false;
    }
    if (state.HasAttachmentsOnly && ResolveThreadAttachmentCount(thread) <= 0) {
      return false;
    }
    if (state.ListFilterQuery && !ThreadMatchesListFilter(thread, state.ListFilterQuery)) {
      return false;
    }
    return true;
  });
  // Custom MJ: User Views preserve exact server-evaluated SortState order (R1-H10).
  if (isCustomServerView) {
    return filtered;
  }
  const bumpMode = options?.BumpOnOwnReply ?? 'chat-only';
  const channelTypes = options?.ChannelTypes;
  return filtered.sort(
    (a, b) =>
      ResolveThreadSortTimestampMs(b, bumpMode, channelTypes) -
      ResolveThreadSortTimestampMs(a, bumpMode, channelTypes),
  );
}

function isUnreadInboxThread(thread: InboxThreadModel | null | undefined): boolean {
  return Boolean(thread && ThreadMatchesView(thread, 'inbox') && !thread.IsRead);
}

/** Compute per-view badge counts for the left navigation rail. */
export function ComputeViewCounts(threads: ReadonlyArray<InboxThreadModel>): InboxViewCounts {
  let inboxUnread = 0;
  const counts: InboxViewCounts = {
    Inbox: 0,
    InboxUnread: 0,
    NeedsReply: 0,
    Starred: 0,
    Snoozed: 0,
    Archive: 0,
    Sent: 0,
    Attachments: 0,
    Trash: 0,
  };
  for (const thread of threads) {
    if (ThreadMatchesView(thread, 'inbox')) {
      counts.Inbox++;
      if (!thread.IsRead) inboxUnread++;
    }
    if (ThreadMatchesView(thread, 'needsReply')) counts.NeedsReply++;
    if (ThreadMatchesView(thread, 'starred')) counts.Starred++;
    if (ThreadMatchesView(thread, 'snoozed')) counts.Snoozed++;
    if (ThreadMatchesView(thread, 'archive')) counts.Archive++;
    if (ThreadMatchesView(thread, 'sent')) counts.Sent++;
    if (ThreadMatchesView(thread, 'attachments')) counts.Attachments++;
    if (ThreadMatchesView(thread, 'trash')) counts.Trash = (counts.Trash ?? 0) + 1;
  }
  counts.InboxUnread = inboxUnread;
  return counts;
}

/**
 * Resolve left-rail badge presentation for a standard Inbox view following the
 * Outlook/Gmail/Superhuman convention:
 * - `inbox`: shows unread thread count (`InboxUnread`), hidden when `0`, subtly emphasized
 *   when `> 0`, with a native tooltip showing `"<unread> unread · <total> total"`.
 * - `needsReply`, `snoozed`, `starred`: shows active count, hidden when `0`.
 * - `archive`, `sent`, `attachments`, `calendar`: omits left-rail badges (the center list
 *   header still displays the active view count).
 */
export function ResolveRailViewBadge(
  viewKey: InboxViewKey,
  counts: InboxViewCounts,
): InboxRailViewBadge {
  switch (viewKey) {
    case 'inbox': {
      const unread = Math.max(
        0,
        typeof counts.Unread === 'number'
          ? counts.Unread
          : (counts.InboxUnread ?? 0) + (counts.NotificationsUnread ?? 0),
      );
      const total = Math.max(0, counts.Inbox + (counts.Notifications ?? 0));
      return {
        BadgeCount: unread > 0 ? unread : null,
        Emphasize: unread > 0,
        Title: `${unread} unread · ${total} total`,
      };
    }
    case 'needsYou': {
      const count = Math.max(0, counts.NeedsYou ?? counts.NeedsReply);
      return { BadgeCount: count > 0 ? count : null, Emphasize: count > 0, Title: null };
    }
    case 'notifications': {
      const unread = Math.max(0, counts.NotificationsUnread ?? 0);
      const total = Math.max(0, counts.Notifications ?? 0);
      return {
        BadgeCount: unread > 0 ? unread : null,
        Emphasize: unread > 0,
        Title: total > 0 ? `${unread} unread · ${total} total` : null,
      };
    }
    case 'unread': {
      const count = Math.max(0, counts.Unread ?? counts.InboxUnread ?? 0);
      return { BadgeCount: count > 0 ? count : null, Emphasize: count > 0, Title: null };
    }
    case 'needsReply': {
      const count = Math.max(0, counts.NeedsReply);
      return { BadgeCount: count > 0 ? count : null, Emphasize: false, Title: null };
    }
    case 'starred': {
      const count = Math.max(0, counts.Starred);
      return { BadgeCount: count > 0 ? count : null, Emphasize: false, Title: null };
    }
    case 'snoozed': {
      const count = Math.max(0, counts.Snoozed);
      return { BadgeCount: count > 0 ? count : null, Emphasize: false, Title: null };
    }
    case 'trash': {
      const count = Math.max(0, counts.Trash ?? 0);
      return { BadgeCount: count > 0 ? count : null, Emphasize: false, Title: null };
    }
    case 'archive':
    case 'sent':
    case 'attachments':
    case 'calendar':
    default:
      return { BadgeCount: null, Emphasize: false, Title: null };
  }
}

/**
 * Incrementally update authoritative per-view badge counts when a single thread transitions
 * from `prevThread` to `nextThread` (e.g. MarkRead, MarkUnread, Archive, Reopen, Snooze, Star,
 * Unstar, Triage, Reply). Preserves counts of all other views independently of which view slice
 * is currently displayed.
 */
export function ApplyThreadMutationToViewCounts(
  counts: InboxViewCounts,
  prevThread: InboxThreadModel | null | undefined,
  nextThread: InboxThreadModel | null | undefined,
): InboxViewCounts {
  if (IsNotificationThread(prevThread) || IsNotificationThread(nextThread)) {
    const prevUnread = prevThread && !prevThread.IsRead ? 1 : 0;
    const nextUnread = nextThread && !nextThread.IsRead ? 1 : 0;
    const notifUnreadDelta = nextUnread - prevUnread;
    const prevNeeds = IsThreadNeedsYou(prevThread) ? 1 : 0;
    const nextNeeds = IsThreadNeedsYou(nextThread) ? 1 : 0;
    const needsDelta = nextNeeds - prevNeeds;
    return {
      ...counts,
      ...(typeof counts.NotificationsUnread === 'number'
        ? { NotificationsUnread: Math.max(0, counts.NotificationsUnread + notifUnreadDelta) }
        : {}),
      ...(typeof counts.Unread === 'number'
        ? { Unread: Math.max(0, counts.Unread + notifUnreadDelta) }
        : {}),
      ...(typeof counts.NeedsYou === 'number'
        ? { NeedsYou: Math.max(0, counts.NeedsYou + needsDelta) }
        : {}),
    };
  }
  const delta = (view: InboxViewKey): number => {
    const before = prevThread ? (ThreadMatchesView(prevThread, view) ? 1 : 0) : 0;
    const after = nextThread ? (ThreadMatchesView(nextThread, view) ? 1 : 0) : 0;
    return after - before;
  };
  const unreadDelta =
    (isUnreadInboxThread(nextThread) ? 1 : 0) - (isUnreadInboxThread(prevThread) ? 1 : 0);
  let nextAccountUnreadCounts: Record<string, number> | undefined = counts.AccountUnreadCounts;
  if (counts.AccountUnreadCounts && unreadDelta !== 0) {
    const mutatedAccountId = (nextThread?.AccountID ?? prevThread?.AccountID ?? '').trim().toLowerCase();
    if (mutatedAccountId) {
      const updatedMap: Record<string, number> = {};
      let matched = false;
      for (const [k, v] of Object.entries(counts.AccountUnreadCounts)) {
        const lowerKey = k.trim().toLowerCase();
        if (lowerKey === mutatedAccountId) {
          updatedMap[lowerKey] = Math.max(0, v + unreadDelta);
          matched = true;
        } else {
          updatedMap[lowerKey] = v;
        }
      }
      if (!matched && unreadDelta > 0) {
        updatedMap[mutatedAccountId] = unreadDelta;
      }
      nextAccountUnreadCounts = updatedMap;
    }
  }
  return {
    ...counts,
    Inbox: Math.max(0, counts.Inbox + delta('inbox')),
    ...(typeof counts.InboxUnread === 'number'
      ? { InboxUnread: Math.max(0, counts.InboxUnread + unreadDelta) }
      : {}),
    ...(typeof counts.Unread === 'number'
      ? { Unread: Math.max(0, counts.Unread + unreadDelta) }
      : {}),
    ...(typeof counts.NeedsYou === 'number'
      ? { NeedsYou: Math.max(0, counts.NeedsYou + delta('needsReply')) }
      : {}),
    NeedsReply: Math.max(0, counts.NeedsReply + delta('needsReply')),
    Starred: Math.max(0, counts.Starred + delta('starred')),
    Snoozed: Math.max(0, counts.Snoozed + delta('snoozed')),
    Archive: Math.max(0, counts.Archive + delta('archive')),
    Sent: Math.max(0, counts.Sent + delta('sent')),
    Attachments: Math.max(0, (counts.Attachments ?? 0) + delta('attachments')),
    ...(typeof counts.Trash === 'number'
      ? { Trash: Math.max(0, counts.Trash + delta('trash')) }
      : {}),
    ...(nextAccountUnreadCounts ? { AccountUnreadCounts: nextAccountUnreadCounts } : {}),
  };
}

/** Resolve next or previous thread ID for `j` / `k` keyboard navigation. */
export function ResolveAdjacentThreadID(
  visibleThreads: ReadonlyArray<InboxThreadModel>,
  currentThreadID: string | null,
  direction: 'next' | 'prev',
): string | null {
  if (visibleThreads.length === 0) {
    return null;
  }
  const currentIndex = currentThreadID
    ? visibleThreads.findIndex((t) => t.ID.toLowerCase() === currentThreadID.toLowerCase())
    : -1;
  if (currentIndex === -1) {
    return visibleThreads[0]?.ID ?? null;
  }
  const delta = direction === 'next' ? 1 : -1;
  const nextIndex = Math.max(0, Math.min(visibleThreads.length - 1, currentIndex + delta));
  return visibleThreads[nextIndex]?.ID ?? null;
}

/** Attribution prefix resolved for a middle-rail thread list preview snippet. */
export interface InboxThreadPreviewAttribution {
  /** Speaker prefix label without trailing `: ` (e.g. `'You'` or `'Marco Bellini'`), or `null` when no prefix should be shown. */
  SpeakerPrefix: string | null;
  /** True when the latest message driving `Snippet` was sent by the connected account / current user. */
  IsSelf: boolean;
}

/** Structured classification for fallback sender labels when a thread lacks sender metadata. */
export type InboxFallbackSenderKind = 'auto-reply' | 'system' | 'unknown';

export const INBOX_FALLBACK_SENDER_LABELS: Readonly<Record<InboxFallbackSenderKind, string>> = {
  'auto-reply': 'Automatic Reply',
  system: 'System Notification',
  unknown: 'Unknown sender',
};

const AUTO_REPLY_SUBJECT_RE =
  /^(?:automatic\s+reply|auto[- ]?reply|out\s+of\s+office|ooo\b|autoreply)\s*[:\-\u2013\u2014]?/i;
const SYSTEM_NOTIFICATION_SUBJECT_RE =
  /^(?:undeliverable|delivery\s+status\s+notification|mail\s+delivery\s+(?:failed|subsystem|failure))\s*[:\-\u2013\u2014]?/i;

const PLACEHOLDER_SENDER_NAMES_LOWER = new Set<string>([
  '',
  '(sender loading...)',
  'unknown',
  INBOX_FALLBACK_SENDER_LABELS.unknown.toLowerCase(),
  INBOX_FALLBACK_SENDER_LABELS['auto-reply'].toLowerCase(),
  INBOX_FALLBACK_SENDER_LABELS.system.toLowerCase(),
]);

const UUID_LIKE_SENDER_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Returns `true` when `senderName` is blank, a legacy loading placeholder (`'(Sender loading...)'`),
 * or a synthesized fallback label (`'Unknown sender'`, `'Automatic Reply'`, `'System Notification'`).
 */
export function IsFallbackSenderName(senderName: string | null | undefined): boolean {
  const normalized = (senderName ?? '').trim().toLowerCase();
  return PLACEHOLDER_SENDER_NAMES_LOWER.has(normalized);
}

const MAX_SUBJECT_ROUTING_PREFIX_STRIPS = 5; // bounds repeated RE:/FW:/[tag] prefix stripping in O(n) linear time

function stripSubjectRoutingPrefixes(subject: string): string {
  let rest = subject.trim();
  for (let i = 0; i < MAX_SUBJECT_ROUTING_PREFIX_STRIPS; i++) {
    const next = rest.replace(/^(?:(?:re|fw|fwd)\s*:\s*|\[[^\]\r\n]{1,32}\]\s*)/i, '');
    if (next === rest) break;
    rest = next.trimStart();
  }
  return rest;
}

/**
 * Resolve a structured fallback sender kind and human-friendly label when an email/message truly
 * has no sender name or address metadata after hydration (e.g. Exchange Online `Automatic reply:`
 * OOF messages or system DSNs). Never returns `'(Sender loading...)'`.
 */
export function ResolveFallbackThreadSender(subject?: string | null): {
  Kind: InboxFallbackSenderKind;
  Label: string;
} {
  const normalizedSubject = stripSubjectRoutingPrefixes(subject ?? '');
  if (normalizedSubject && AUTO_REPLY_SUBJECT_RE.test(normalizedSubject)) {
    return { Kind: 'auto-reply', Label: INBOX_FALLBACK_SENDER_LABELS['auto-reply'] };
  }
  if (normalizedSubject && SYSTEM_NOTIFICATION_SUBJECT_RE.test(normalizedSubject)) {
    return { Kind: 'system', Label: INBOX_FALLBACK_SENDER_LABELS.system };
  }
  return { Kind: 'unknown', Label: INBOX_FALLBACK_SENDER_LABELS.unknown };
}

/**
 * Resolve a clean, human-friendly fallback sender label when an email/message truly has no
 * sender name or address metadata after hydration. Never returns `'(Sender loading...)'`.
 */
export function ResolveFallbackThreadSenderLabel(subject?: string | null): string {
  return ResolveFallbackThreadSender(subject).Label;
}

/**
 * Resolve the display sender name for a thread or non-draft message, replacing missing values,
 * raw UUID identifiers, or the legacy `'(Sender loading...)'` placeholder with the sender address
 * (when human-readable, never a raw UUID) or a clean fallback label.
 */
export function ResolveThreadDisplaySenderName(
  senderName: string | null | undefined,
  senderAddress?: string | null,
  subject?: string | null,
): string {
  const trimmedName = (senderName ?? '').trim();
  if (trimmedName && !IsFallbackSenderName(trimmedName) && !UUID_LIKE_SENDER_RE.test(trimmedName)) {
    return trimmedName;
  }
  const trimmedAddr = (senderAddress ?? '').trim();
  if (trimmedAddr && !UUID_LIKE_SENDER_RE.test(trimmedAddr)) {
    return trimmedAddr;
  }
  return ResolveFallbackThreadSender(subject).Label;
}

/**
 * Resolve the middle-rail snippet attribution prefix for a thread row so the preview
 * NEVER attributes the user's own outbound reply to another participant:
 * - If the latest message is Outbound (or sender address matches the connected account / self),
 *   returns `{ SpeakerPrefix: 'You', IsSelf: true }` (unless the snippet is empty or already prefixed).
 * - In multi-party group chats (`isGroupConversation === true`) when another participant spoke last,
 *   returns their display name when distinct from the displayed group title.
 * - In 1:1 threads when another participant spoke last and matches the row header, returns `null`
 *   (or prefixes their name if `LastMessageSenderName` differs from `thread.SenderName`).
 */
export function ResolveThreadPreviewAttribution(
  thread: Pick<
    InboxThreadModel,
    | 'Snippet'
    | 'SenderName'
    | 'SenderAddress'
    | 'Subject'
    | 'Participants'
    | 'Messages'
    | 'LastMessageDirection'
    | 'LastMessageSenderName'
    | 'LastMessageSenderAddress'
    | 'LastMessageIsCurrentUser'
  >,
  isGroupConversation: boolean,
  currentUserAddresses?: ReadonlyArray<string | null | undefined>,
  displayedGroupTitle?: string | null,
): InboxThreadPreviewAttribution {
  const rawSnippet = (thread.Snippet ?? '').trim();
  const latestReal = GetLatestRealInboxMessage(thread);
  const effectiveDirection = thread.LastMessageDirection ?? latestReal?.Direction ?? null;

  const selfAddresses = new Set<string>();
  for (const addr of currentUserAddresses ?? []) {
    const cleaned = (addr ?? '').trim().toLowerCase();
    if (cleaned) selfAddresses.add(cleaned);
  }
  for (const pt of thread.Participants ?? []) {
    if (pt.IsSelf && pt.Address?.trim()) {
      selfAddresses.add(pt.Address.trim().toLowerCase());
    }
  }

  const lastSenderAddress = (
    thread.LastMessageSenderAddress ??
    latestReal?.SenderAddress ??
    ''
  )
    .trim()
    .toLowerCase();
  const isLastSenderSelfAddress =
    lastSenderAddress.length > 0 && selfAddresses.has(lastSenderAddress);
  const isSelf =
    typeof thread.LastMessageIsCurrentUser === 'boolean'
      ? thread.LastMessageIsCurrentUser
      : effectiveDirection === 'Outbound' || isLastSenderSelfAddress;

  if (isSelf) {
    if (!rawSnippet || /^you\s*:/i.test(rawSnippet)) {
      return { SpeakerPrefix: null, IsSelf: true };
    }
    return { SpeakerPrefix: 'You', IsSelf: true };
  }

  const lastSpeaker = (
    thread.LastMessageSenderName ??
    latestReal?.SenderName ??
    thread.SenderName ??
    ''
  ).trim();
  const isMeaningfulSpeaker =
    lastSpeaker.length > 0 &&
    !IsFallbackSenderName(lastSpeaker) &&
    !rawSnippet.toLowerCase().startsWith(`${lastSpeaker.toLowerCase()}:`);

  if (!isMeaningfulSpeaker) {
    return { SpeakerPrefix: null, IsSelf: false };
  }

  if (isGroupConversation) {
    const titleLower = (displayedGroupTitle ?? '').trim().toLowerCase();
    if (titleLower && titleLower === lastSpeaker.toLowerCase()) {
      return { SpeakerPrefix: null, IsSelf: false };
    }
    return { SpeakerPrefix: lastSpeaker, IsSelf: false };
  }

  const headerSenderLower = (thread.SenderName ?? '').trim().toLowerCase();
  if (
    thread.LastMessageSenderName &&
    headerSenderLower.length > 0 &&
    lastSpeaker.toLowerCase() !== headerSenderLower
  ) {
    return { SpeakerPrefix: lastSpeaker, IsSelf: false };
  }

  return { SpeakerPrefix: null, IsSelf: false };
}

/** Validate an incoming query-param string into a safe {@link InboxViewKey}. */
export function ParseInboxViewKey(raw: string | null | undefined): InboxViewKey {
  switch (raw) {
    case 'needsYou':
    case 'notifications':
    case 'unread':
    case 'needsReply':
    case 'starred':
    case 'snoozed':
    case 'archive':
    case 'sent':
    case 'attachments':
    case 'trash':
    case 'calendar':
      return raw;
    default:
      if (raw?.trim().toLowerCase() === 'needsyou') return 'needsYou';
      if (raw?.trim().toLowerCase() === 'notifications') return 'notifications';
      if (raw?.trim().toLowerCase() === 'unread') return 'unread';
      if (raw?.trim().toLowerCase() === 'deleted') return 'trash';
      return 'inbox';
  }
}
