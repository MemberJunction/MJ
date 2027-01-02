import {
  LogError,
  ProjectEntityValueRowsForUser,
  ProjectEntityValuesForUser,
  RunView,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import type {
  InboxGetNotificationInput,
  InboxGetNotificationOutput,
  InboxListFeedInput,
  InboxListFeedOutput,
  InboxPreviewNotificationEmailInput,
  InboxPreviewNotificationEmailOutput,
  InboxSendTestNotificationEmailInput,
  InboxSendTestNotificationEmailOutput,
  MJAIAgentRequestEntity,
  MJInboxMessageEntity,
  MJUserNotificationEntity,
  MJUserNotificationPreferenceEntity,
  MJUserNotificationTypeEntity,
} from '@memberjunction/core-entities';
import {
  BuildNotificationInboxUrl,
  NotificationEngine,
  RenderFallbackNotificationEmailBody,
  RenderNotificationTemplatePreviewHtml,
  ResolveAppBaseUrl,
  ResolveNotificationBrandKit,
  WrapNotificationEmailHtml,
} from '@memberjunction/notifications';
import {
  CompareFeedItems,
  CompareNeedsYouItems,
  ComputeEffectivePriority,
  ComputeNotificationBucket,
  MapThreadTriageToUnifiedPriority,
  NormalizeNotificationIconClass,
  NormalizeNotificationPriority,
  ParseAgentRequestConfig,
  SanitizeNotificationHexColor,
  StripNotificationMarkdown,
  type InboxFeedItem,
  type InboxFeedViewCounts,
  type InboxNotificationFeedItem,
  type InboxThreadFeedItem,
  type NotificationFeedRecord,
  type NotificationPriority,
  type NotificationResolvedBanner,
} from '@memberjunction/notifications-core';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import type { InboxService, InboxThreadSummary } from '../engine/inbox-service.js';
import { ShouldSuppressEmailThreadForNotification } from './notification-email-dedup.js';

/** Default page size for the chronological FYI/main feed stream (balances first-paint payload vs. scroll frequency). */
const DEFAULT_MAIN_LIMIT = 40;
/** Default page size for the pinned Needs you section above chronological items. */
const DEFAULT_NEEDS_YOU_LIMIT = 25;
/** Upper bound per page request to prevent unbounded response payloads from a single RPC call. */
const MAX_FEED_LIMIT = 100;
/** Upper bound on rows scanned when counting distinct active Teams DM users for admin readiness diagnostics. */
const MAX_READINESS_SCAN_ROWS = 5000;
/** Maximum refill iterations when in-memory filters drop rows from a fetched chronological chunk. */
const MAX_CHRONOLOGICAL_REFILL_ROUNDS = 20;
/** Maximum pages fetched when loading the user's open Needs you action queue for exact priority-first sorting. */
const MAX_NEEDS_YOU_SCAN_PAGES = 10;

const THREAD_ONLY_VIEWS: ReadonlySet<string> = new Set([
  'sent',
  'archived',
  'archive',
  'snoozed',
  'starred',
  'attachments',
  'drafts',
  'needsreply',
  'trash',
  'deleted',
]);

export interface FeedKeysetCursor {
  /** ISO-8601 SortTimestamp of the last item returned on the previous page. */
  readonly t: string;
  /** Feed item kind (`'notification'` or `'thread'`). */
  readonly k: 'notification' | 'thread';
  /** Item UUID. */
  readonly id: string;
  /** Optional priority rank (used when paginating NeedsYou stream ordered by priority first). */
  readonly p?: NotificationPriority;
  /** Exact raw thread rows consumed at or before the cursor (pushes StartRow into InboxService.ListThreads). */
  readonly tOff?: number;
  /** Exact raw notification rows consumed at or before the cursor (pushes StartRow into RunView). */
  readonly nOff?: number;
}

/**
 * Encodes a feed pagination keyset cursor into an opaque base64url string.
 */
export function EncodeFeedCursor(cursor: FeedKeysetCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

/**
 * Decodes an opaque base64url feed pagination cursor. Returns `null` on invalid input.
 */
export function DecodeFeedCursor(raw: string | null | undefined): FeedKeysetCursor | null {
  if (!raw || typeof raw !== 'string' || !raw.trim()) {
    return null;
  }
  try {
    const decoded = Buffer.from(raw.trim(), 'base64url').toString('utf8');
    const parsed: unknown = JSON.parse(decoded);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const rec = parsed as Record<string, unknown>;
    const t = typeof rec['t'] === 'string' ? rec['t'] : '';
    const k = rec['k'];
    const id = typeof rec['id'] === 'string' ? rec['id'] : '';
    if (!t || (k !== 'notification' && k !== 'thread') || !id) {
      return null;
    }
    const pRaw = rec['p'];
    const p: NotificationPriority | undefined =
      pRaw === 'High' || pRaw === 'Normal' || pRaw === 'Low' ? pRaw : undefined;
    const tOff = typeof rec['tOff'] === 'number' && Number.isInteger(rec['tOff']) && rec['tOff'] >= 0 ? rec['tOff'] : undefined;
    const nOff = typeof rec['nOff'] === 'number' && Number.isInteger(rec['nOff']) && rec['nOff'] >= 0 ? rec['nOff'] : undefined;
    return {
      t,
      k,
      id,
      ...(p ? { p } : {}),
      ...(tOff !== undefined ? { tOff } : {}),
      ...(nOff !== undefined ? { nOff } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Metadata-driven admin authorization check (Opus M2): grants access strictly when the user is
 * an `Owner` (`user.IsOwner` / `Type === 'Owner'`) OR holds Update permission on
 * `MJ: User Notification Types` via MJ's entity permission model (never hardcoding role names).
 */
export function IsNotificationAdminUser(
  user: UserInfo | null | undefined,
  provider?: IMetadataProvider | null,
): boolean {
  if (!user) {
    return false;
  }
  if (user.IsOwner === true || user.Type?.trim().toLowerCase() === 'owner') {
    return true;
  }
  const notifTypesEntity = provider?.EntityByName('MJ: User Notification Types');
  if (notifTypesEntity && typeof notifTypesEntity.GetUserPermisions === 'function') {
    return notifTypesEntity.GetUserPermisions(user).CanUpdate === true;
  }
  return false;
}

/**
 * Zero-copy Unified Feed Service combining `MJ: Inbox Threads` and `MJ: User Notifications`
 * into a single deterministic, cursor-paginated feed under strict caller RLS, with verified
 * HMAC email deduplication, FLS projection, durable expired Agent Request reconciliation,
 * and admin email preview/test support.
 */
export class UnifiedFeedService {
  constructor(private readonly inboxService: InboxService) {}

  public async ListFeed(
    provider: IMetadataProvider,
    user: UserInfo,
    input: InboxListFeedInput,
  ): Promise<InboxListFeedOutput> {
    const viewKey = (input.View ?? 'all').trim().toLowerCase();
    const scope = input.Scope ?? 'all';
    const mainLimit = clampLimit(input.Limit, DEFAULT_MAIN_LIMIT);
    const needsYouLimit = clampLimit(input.NeedsYouLimit, DEFAULT_NEEDS_YOU_LIMIT);
    const groupByNeedsAction = Boolean(input.GroupByNeedsAction);

    const hasNotificationOnlyFilters =
      (input.NotificationTypeIDs && input.NotificationTypeIDs.length > 0) ||
      (input.ApplicationIDs && input.ApplicationIDs.length > 0) ||
      input.ActionState === 'open' ||
      input.ActionState === 'done';
    const hasThreadOnlyFilters = Boolean(input.AccountID?.trim() || input.ChannelTypeID?.trim());

    const includeNotifications =
      scope !== 'threads' &&
      !hasThreadOnlyFilters &&
      !THREAD_ONLY_VIEWS.has(viewKey);

    const includeThreads =
      scope !== 'notifications' &&
      viewKey !== 'notifications' &&
      !hasNotificationOnlyFilters;

    const mainCursor = DecodeFeedCursor(input.Cursor);
    const needsYouCursor = DecodeFeedCursor(input.NeedsYouCursor);

    const typeAndPrefCache = includeNotifications
      ? await this.loadNotificationTypesAndPrefs(provider, user)
      : {
          TypeById: new Map<string, MJUserNotificationTypeEntity>(),
          PrefByTypeId: new Map<string, MJUserNotificationPreferenceEntity>(),
        };

    // R2-M2: Durably stamp ActionCompletedAt (as system user) on any open Agent Request
    // notifications whose underlying request has resolved or expired by the clock BEFORE
    // reading NeedsYou, FYI, or ViewCounts — so expired items immediately move into FYI
    // and never disappear or skew badge counts.
    if (includeNotifications) {
      await this.reconcileExpiredOpenAgentRequestNotifications(provider, user, typeAndPrefCache.TypeById);
    }

    const [threadViewCounts, notifCounts] = await Promise.all([
      this.inboxService.GetViewCounts(provider, user, {
        AccountID: input.AccountID,
        ChannelTypeID: input.ChannelTypeID,
      }),
      this.loadNotificationCountsOnly(provider, user),
    ]);

    if (groupByNeedsAction) {
      const [nyResult, fyiResult] = await Promise.all([
        this.loadNeedsYouPrioritySortedPage(provider, user, input, {
          IncludeNotifications: includeNotifications,
          IncludeThreads: includeThreads,
          Cursor: needsYouCursor,
          Limit: needsYouLimit,
          TypeById: typeAndPrefCache.TypeById,
          PrefByTypeId: typeAndPrefCache.PrefByTypeId,
        }),
        this.loadChronologicalStreamPage(provider, user, viewKey, input, {
          IncludeNotifications: includeNotifications,
          IncludeThreads: includeThreads,
          BucketFilter: 'fyi',
          Cursor: mainCursor,
          Limit: mainLimit,
          TypeById: typeAndPrefCache.TypeById,
          PrefByTypeId: typeAndPrefCache.PrefByTypeId,
        }),
      ]);

      const viewCounts: InboxFeedViewCounts = {
        Inbox: threadViewCounts.Inbox,
        InboxUnread: threadViewCounts.InboxUnread,
        NeedsReply: threadViewCounts.NeedsReply,
        Starred: threadViewCounts.Starred,
        Snoozed: threadViewCounts.Snoozed,
        Archive: threadViewCounts.Archive,
        Sent: threadViewCounts.Sent,
        Attachments: threadViewCounts.Attachments,
        Trash: threadViewCounts.Trash,
        NeedsYou: notifCounts.OpenNeedsAction + threadViewCounts.NeedsReply,
        Notifications: notifCounts.Total,
        NotificationsUnread: notifCounts.Unread,
        Unread: Math.max(
          0,
          threadViewCounts.InboxUnread +
            notifCounts.Unread -
            nyResult.SuppressedUnreadCount -
            fyiResult.SuppressedUnreadCount,
        ),
      };

      return {
        ItemsJSON: JSON.stringify(fyiResult.Items),
        TotalCount: fyiResult.TotalCount,
        HasMore: fyiResult.HasMore,
        NextCursor: fyiResult.NextCursor,
        NeedsYouItemsJSON: JSON.stringify(nyResult.Items),
        NeedsYouTotal: nyResult.TotalCount,
        NeedsYouHasMore: nyResult.HasMore,
        NeedsYouNextCursor: nyResult.NextCursor,
        ViewCountsJSON: JSON.stringify(viewCounts),
      };
    }

    const singleResult =
      viewKey === 'needsyou'
        ? await this.loadNeedsYouPrioritySortedPage(provider, user, input, {
            IncludeNotifications: includeNotifications,
            IncludeThreads: includeThreads,
            Cursor: mainCursor,
            Limit: mainLimit,
            TypeById: typeAndPrefCache.TypeById,
            PrefByTypeId: typeAndPrefCache.PrefByTypeId,
          })
        : await this.loadChronologicalStreamPage(provider, user, viewKey, input, {
            IncludeNotifications: includeNotifications,
            IncludeThreads: includeThreads,
            BucketFilter: 'all',
            Cursor: mainCursor,
            Limit: mainLimit,
            TypeById: typeAndPrefCache.TypeById,
            PrefByTypeId: typeAndPrefCache.PrefByTypeId,
          });

    const viewCounts: InboxFeedViewCounts = {
      Inbox: threadViewCounts.Inbox,
      InboxUnread: threadViewCounts.InboxUnread,
      NeedsReply: threadViewCounts.NeedsReply,
      Starred: threadViewCounts.Starred,
      Snoozed: threadViewCounts.Snoozed,
      Archive: threadViewCounts.Archive,
      Sent: threadViewCounts.Sent,
      Attachments: threadViewCounts.Attachments,
      Trash: threadViewCounts.Trash,
      NeedsYou: notifCounts.OpenNeedsAction + threadViewCounts.NeedsReply,
      Notifications: notifCounts.Total,
      NotificationsUnread: notifCounts.Unread,
      Unread: Math.max(0, threadViewCounts.InboxUnread + notifCounts.Unread - singleResult.SuppressedUnreadCount),
    };

    return {
      ItemsJSON: JSON.stringify(singleResult.Items),
      TotalCount: singleResult.TotalCount,
      HasMore: singleResult.HasMore,
      NextCursor: singleResult.NextCursor,
      ViewCountsJSON: JSON.stringify(viewCounts),
    };
  }

  /**
   * R2-H1 #1: Loads the user's open `Needs you` queue (`NeedsAction=1 AND ActionCompletedAt IS NULL`
   * notifications + `NeedsReply=1` threads) across pages, applies live `UserPriority` overrides and
   * filters, sorts strictly High-priority-first (`CompareNeedsYouItems`), and paginates with a
   * deterministic keyset cursor so High-priority items deep in chronological order are NEVER dropped.
   */
  private async loadNeedsYouPrioritySortedPage(
    provider: IMetadataProvider,
    user: UserInfo,
    input: InboxListFeedInput,
    opts: {
      IncludeNotifications: boolean;
      IncludeThreads: boolean;
      Cursor: FeedKeysetCursor | null;
      Limit: number;
      TypeById: ReadonlyMap<string, MJUserNotificationTypeEntity>;
      PrefByTypeId: ReadonlyMap<string, MJUserNotificationPreferenceEntity>;
    },
  ): Promise<{
    Items: InboxFeedItem[];
    TotalCount: number;
    HasMore: boolean;
    NextCursor: string | null;
    SuppressedUnreadCount: number;
  }> {
    const allNotifs: InboxNotificationFeedItem[] = [];
    if (opts.IncludeNotifications) {
      let startRow = 0;
      for (let page = 0; page < MAX_NEEDS_YOU_SCAN_PAGES; page++) {
        const res = await this.loadUserNotificationsPage(
          provider,
          user,
          'needsyou',
          input,
          'needsYou',
          startRow,
          MAX_FEED_LIMIT,
          opts.TypeById,
          opts.PrefByTypeId,
        );
        allNotifs.push(...res.Items);
        startRow += res.RawFetchedCount;
        if (!res.HasMoreRows || res.RawFetchedCount === 0) break;
      }
    }

    const allThreadsRaw: Array<InboxThreadFeedItem & { _MessageCount: number }> = [];
    if (opts.IncludeThreads) {
      let startRow = 0;
      for (let page = 0; page < MAX_NEEDS_YOU_SCAN_PAGES; page++) {
        const res = await this.loadThreadsPage(provider, user, 'needsyou', input, 'needsYou', startRow, MAX_FEED_LIMIT);
        allThreadsRaw.push(...res.Items);
        startRow += res.RawFetchedCount;
        if (!res.HasMoreRows || res.RawFetchedCount === 0) break;
      }
    }

    const shouldDedupe = opts.IncludeNotifications && opts.IncludeThreads && allThreadsRaw.length > 0;
    const { KeptThreads, SuppressedUnreadCount } = shouldDedupe
      ? await this.suppressDuplicateNotificationEmails(provider, user, allThreadsRaw)
      : {
          KeptThreads: allThreadsRaw.map(({ _MessageCount: _drop, ...clean }) => clean),
          SuppressedUnreadCount: 0,
        };

    const filteredNotifs = filterNotificationItemsInMemory(allNotifs, 'needsyou', input, 'needsYou');
    const filteredThreads = filterThreadItemsInMemory(KeptThreads, 'needsyou', input, 'needsYou');

    const sorted: InboxFeedItem[] = [...filteredNotifs, ...filteredThreads].sort(CompareNeedsYouItems);
    const afterCursor = opts.Cursor
      ? sorted.filter((item) => CompareNeedsYouItems(item, buildPivotFromCursor(opts.Cursor!, true)) > 0)
      : sorted;

    const pageItems = afterCursor.slice(0, opts.Limit);
    const hasMore = afterCursor.length > opts.Limit;
    const last = pageItems[pageItems.length - 1];
    const nextCursor =
      hasMore && last
        ? EncodeFeedCursor({
            t: last.SortTimestamp,
            k: last.Kind,
            id: last.ID,
            p: last.Priority,
          })
        : null;

    return {
      Items: pageItems,
      TotalCount: sorted.length,
      HasMore: hasMore,
      NextCursor: nextCursor,
      SuppressedUnreadCount,
    };
  }

  /**
   * R2-H1 #2 & #3: Cursor-bounded k-way chronological merge with refill loop and exact
   * per-stream raw offset tracking.
   * - Counts ONLY suppressed/filtered rows that sort at-or-before the last emitted item on the page
   *   so a duplicate notification email further down the lookahead window NEVER skips a real thread.
   * - Loops to refill when in-memory filters (e.g. `Priorities: ['High']`) drop rows from a chunk
   *   so pagination NEVER stalls with an empty page and `NextCursor: null`.
   */
  private async loadChronologicalStreamPage(
    provider: IMetadataProvider,
    user: UserInfo,
    viewKey: string,
    input: InboxListFeedInput,
    opts: {
      IncludeNotifications: boolean;
      IncludeThreads: boolean;
      BucketFilter: 'all' | 'fyi';
      Cursor: FeedKeysetCursor | null;
      Limit: number;
      TypeById: ReadonlyMap<string, MJUserNotificationTypeEntity>;
      PrefByTypeId: ReadonlyMap<string, MJUserNotificationPreferenceEntity>;
    },
  ): Promise<{
    Items: InboxFeedItem[];
    TotalCount: number;
    HasMore: boolean;
    NextCursor: string | null;
    SuppressedUnreadCount: number;
  }> {
    const startNOff = opts.Cursor?.nOff ?? 0;
    const startTOff = opts.Cursor?.tOff ?? 0;
    const pivot = opts.Cursor ? buildPivotFromCursor(opts.Cursor, false) : null;
    const chunkSize = Math.min(MAX_FEED_LIMIT, Math.max(opts.Limit + 1, 25));

    let fetchedNOff = startNOff;
    let fetchedTOff = startTOff;
    let notifExhausted = !opts.IncludeNotifications;
    let threadExhausted = !opts.IncludeThreads;
    let notifTotal = 0;
    let threadTotal = 0;
    let totalSuppressedCount = 0;
    let totalSuppressedUnread = 0;

    // Buffered raw entries preserve their exact raw stream offset (rawOffsetAfter = start + idx + 1)
    // and whether they passed dedup & in-memory filters.
    const notifBuffer: Array<{ Item: InboxNotificationFeedItem; Kept: boolean; RawOffsetAfter: number }> = [];
    const threadBuffer: Array<{ Item: InboxThreadFeedItem; Kept: boolean; RawOffsetAfter: number }> = [];

    for (let round = 0; round < MAX_CHRONOLOGICAL_REFILL_ROUNDS; round++) {
      const needMoreNotifs = !notifExhausted && countKeptAfterPivot(notifBuffer, pivot) <= opts.Limit;
      const needMoreThreads = !threadExhausted && countKeptAfterPivot(threadBuffer, pivot) <= opts.Limit;

      if (!needMoreNotifs && !needMoreThreads) {
        break;
      }

      const [notifPage, threadPage] = await Promise.all([
        needMoreNotifs
          ? this.loadUserNotificationsPage(
              provider,
              user,
              viewKey,
              input,
              opts.BucketFilter,
              fetchedNOff,
              chunkSize,
              opts.TypeById,
              opts.PrefByTypeId,
            )
          : Promise.resolve(null),
        needMoreThreads
          ? this.loadThreadsPage(provider, user, viewKey, input, opts.BucketFilter, fetchedTOff, chunkSize)
          : Promise.resolve(null),
      ]);

      if (notifPage) {
        if (notifTotal === 0) notifTotal = notifPage.TotalCount;
        const keptIds = new Set(
          filterNotificationItemsInMemory(notifPage.Items, viewKey, input, opts.BucketFilter).map((x) => x.ID.toLowerCase()),
        );
        for (let i = 0; i < notifPage.Items.length; i++) {
          const item = notifPage.Items[i];
          notifBuffer.push({
            Item: item,
            Kept: keptIds.has(item.ID.toLowerCase()),
            RawOffsetAfter: fetchedNOff + i + 1,
          });
        }
        fetchedNOff += notifPage.RawFetchedCount;
        if (!notifPage.HasMoreRows || notifPage.RawFetchedCount === 0) {
          notifExhausted = true;
        }
      }

      if (threadPage) {
        if (threadTotal === 0) threadTotal = threadPage.TotalCount;
        const shouldDedupe = opts.IncludeNotifications && opts.IncludeThreads && threadPage.Items.length > 0;
        const dedupRes = shouldDedupe
          ? await this.suppressDuplicateNotificationEmails(provider, user, threadPage.Items)
          : {
              KeptThreads: threadPage.Items.map(({ _MessageCount: _drop, ...clean }) => clean),
              SuppressedCount: 0,
              SuppressedUnreadCount: 0,
            };
        totalSuppressedCount += dedupRes.SuppressedCount;
        totalSuppressedUnread += dedupRes.SuppressedUnreadCount;

        const keptIds = new Set(
          filterThreadItemsInMemory(dedupRes.KeptThreads, viewKey, input, opts.BucketFilter).map((x) => x.ID.toLowerCase()),
        );
        for (let i = 0; i < threadPage.Items.length; i++) {
          const { _MessageCount: _drop, ...cleanThread } = threadPage.Items[i];
          threadBuffer.push({
            Item: cleanThread,
            Kept: keptIds.has(cleanThread.ID.toLowerCase()),
            RawOffsetAfter: fetchedTOff + i + 1,
          });
        }
        fetchedTOff += threadPage.RawFetchedCount;
        if (!threadPage.HasMoreRows || threadPage.RawFetchedCount === 0) {
          threadExhausted = true;
        }
      }

      // Stop refilling once we can safely decide the top `opts.Limit` items across both streams:
      // we have > Limit kept items AND for each non-exhausted stream its oldest buffered item
      // is already older than the Limit-th merged item (so no future raw row can outrank this page).
      const mergedKeptNow = mergeKeptAfterPivot(notifBuffer, threadBuffer, pivot);
      if (mergedKeptNow.length > opts.Limit) {
        const boundaryItem = mergedKeptNow[opts.Limit - 1];
        const notifCoversBoundary =
          notifExhausted ||
          (notifBuffer.length > 0 && CompareFeedItems(notifBuffer[notifBuffer.length - 1].Item, boundaryItem) >= 0);
        const threadCoversBoundary =
          threadExhausted ||
          (threadBuffer.length > 0 && CompareFeedItems(threadBuffer[threadBuffer.length - 1].Item, boundaryItem) >= 0);
        if (notifCoversBoundary && threadCoversBoundary) {
          break;
        }
      }
      if (notifExhausted && threadExhausted) {
        break;
      }
    }

    const mergedKept = mergeKeptAfterPivot(notifBuffer, threadBuffer, pivot);
    const pageItems = mergedKept.slice(0, opts.Limit);
    const hasMore = mergedKept.length > opts.Limit || !notifExhausted || !threadExhausted;
    const last = pageItems[pageItems.length - 1];

    let nextCursor: string | null = null;
    if (hasMore && last) {
      // Exact leading-run raw offset: advance ONLY across the contiguous prefix of raw rows
      // sorting at or before `last` so same-timestamp ties or out-of-order rows are NEVER skipped.
      const nextNOff = computeConsumedRawOffset(notifBuffer, startNOff, last);
      const nextTOff = computeConsumedRawOffset(threadBuffer, startTOff, last);
      nextCursor = EncodeFeedCursor({
        t: last.SortTimestamp,
        k: last.Kind,
        id: last.ID,
        nOff: nextNOff,
        tOff: nextTOff,
      });
    } else if (hasMore && !last) {
      // R2-H1 #3: All rows in the refill budget were dropped by an in-memory filter (e.g. sparse
      // Priorities:['High'] past 1,000 Normal items). Build the continuation pivot STRICTLY from
      // non-exhausted streams, picking the newest (smallest under CompareFeedItems) so an older
      // exhausted stream can never push the pivot past unread newer items in the active stream.
      const activeTailCandidates: InboxFeedItem[] = [];
      if (!notifExhausted && notifBuffer.length > 0) {
        activeTailCandidates.push(notifBuffer[notifBuffer.length - 1].Item);
      }
      if (!threadExhausted && threadBuffer.length > 0) {
        activeTailCandidates.push(threadBuffer[threadBuffer.length - 1].Item);
      }
      activeTailCandidates.sort(CompareFeedItems);
      const continuationPivot = activeTailCandidates[0] ?? null;
      if (continuationPivot) {
        const nextNOff = notifExhausted
          ? fetchedNOff
          : computeConsumedRawOffset(notifBuffer, startNOff, continuationPivot);
        const nextTOff = threadExhausted
          ? fetchedTOff
          : computeConsumedRawOffset(threadBuffer, startTOff, continuationPivot);
        nextCursor = EncodeFeedCursor({
          t: continuationPivot.SortTimestamp,
          k: continuationPivot.Kind,
          id: continuationPivot.ID,
          nOff: nextNOff,
          tOff: nextTOff,
        });
      }
    }

    const hasInMemoryPriorityFilter = Boolean(input.Priorities && input.Priorities.length > 0);
    const totalCount =
      hasInMemoryPriorityFilter && notifExhausted && threadExhausted
        ? mergedKept.length
        : Math.max(pageItems.length, notifTotal + threadTotal - totalSuppressedCount);

    return {
      Items: pageItems,
      TotalCount: totalCount,
      HasMore: hasMore,
      NextCursor: nextCursor,
      SuppressedUnreadCount: totalSuppressedUnread,
    };
  }

  /**
   * Fail-closed owner-only notification fetch for `?notification=<id>` deep linking.
   * Applies FLS projection (M3) and never reveals whether another user owns the requested UUID.
   */
  public async GetOwnedNotification(
    provider: IMetadataProvider,
    user: UserInfo,
    input: InboxGetNotificationInput,
  ): Promise<InboxGetNotificationOutput> {
    const id = input.NotificationID?.trim();
    if (!id || !IsValidUUID(id)) {
      return { Found: false, Reason: 'not_found_or_forbidden' };
    }

    const rv = RunView.FromMetadataProvider(provider);
    const [notifRes, typeAndPref] = await Promise.all([
      rv.RunView<MJUserNotificationEntity>(
        {
          EntityName: 'MJ: User Notifications',
          ExtraFilter: `ID='${EscapeSQLString(id)}' AND UserID='${EscapeSQLString(user.ID)}'`,
          MaxRows: 1,
          ResultType: 'entity_object',
        },
        user,
      ),
      this.loadNotificationTypesAndPrefs(provider, user),
    ]);

    const row = notifRes.Success ? notifRes.Results?.[0] : undefined;
    if (!row || !UUIDsEqual(row.UserID, user.ID)) {
      return { Found: false, Reason: 'not_found_or_forbidden' };
    }

    let resolvedBanner: NotificationResolvedBanner | null = null;
    const agentReqConfig = ParseAgentRequestConfig(row.ResourceConfiguration);
    const requestId =
      agentReqConfig?.RequestID ?? (isAgentRequestRow(row, typeAndPref.TypeById) ? row.ResourceRecordID : null);

    if (requestId && IsValidUUID(requestId)) {
      resolvedBanner = await this.evaluateAgentRequestResolutionBanner(provider, user, row, requestId);
    }

    // M3: Project notification row through field-level security before wire egress.
    const notifEntity = provider.EntityByName('MJ: User Notifications');
    let rawValues: Record<string, unknown>;
    if (typeof row.GetAll === 'function') {
      // fls-guard: projected via ProjectEntityValuesForUser immediately below
      rawValues = row.GetAll();
    } else {
      rawValues = { ...row } as unknown as Record<string, unknown>;
    }
    const safeValues = ProjectEntityValuesForUser(provider, notifEntity, rawValues, user) ?? rawValues;

    const mapped = mapNotificationRowToFeedItem(safeValues, typeAndPref.TypeById, typeAndPref.PrefByTypeId);
    return {
      Found: true,
      Reason: null,
      ItemJSON: JSON.stringify(mapped),
      ResolvedBannerJSON: resolvedBanner ? JSON.stringify(resolvedBanner) : null,
    };
  }

  /**
   * Admin-only preview of a branded notification email and delivery readiness diagnostics.
   */
  public async PreviewNotificationEmail(
    provider: IMetadataProvider,
    user: UserInfo,
    input: InboxPreviewNotificationEmailInput,
  ): Promise<InboxPreviewNotificationEmailOutput> {
    if (!IsNotificationAdminUser(user, provider)) {
      throw new Error('Administrator or Owner permission is required to preview notification emails.');
    }

    const rv = RunView.FromMetadataProvider(provider);
    const type = await this.resolveNotificationTypeForPreview(provider, user, input.NotificationTypeIDOrName);
    const subject = input.SampleTitle?.trim() || (type ? `Preview: ${type.Name}` : 'MemberJunction Notification Preview');
    const sampleMessage =
      input.SampleMessage?.trim() ||
      'This is a live preview of how MemberJunction formats and wraps notification emails using your Brand Kit.';

    const resolvedAppBaseUrl = ResolveAppBaseUrl();
    const previewInboxUrl = BuildNotificationInboxUrl('00000000-0000-0000-0000-000000000000');
    const warnings: string[] = [];

    if (!resolvedAppBaseUrl) {
      warnings.push(
        'APP_BASE_URL is not configured. Outbound emails and Teams/Slack notifications will omit "Open in Inbox" buttons until APP_BASE_URL (or notifications.appBaseUrl) is set.',
      );
    }

    const wrapInBrandKit =
      input.WrapInBrandKit !== undefined
        ? Boolean(input.WrapInBrandKit)
        : type
          ? type.WrapInBrandKit === true
          : true;

    const templatePreview = await RenderNotificationTemplatePreviewHtml(
      type,
      {
        title: subject,
        message: sampleMessage,
        grantorName: user.Name || 'Sample Colleague',
        resourceName: 'Q4 Launch Plan',
        resourceTypeLabel: 'Dashboard',
        actionsSummary: 'view, edit',
        agentName: 'Research Assistant',
        inboxUrl: previewInboxUrl ?? undefined,
      },
      user,
      provider,
    );
    const innerHtml = templatePreview.Html;
    if (templatePreview.Warning) {
      warnings.push(templatePreview.Warning);
    }

    const fallback = RenderFallbackNotificationEmailBody(subject, sampleMessage);
    const brandKitResolution = await ResolveNotificationBrandKit(
      type,
      user,
      provider,
      input.BrandKitID ?? undefined,
    );
    const wrapped = WrapNotificationEmailHtml({
      Subject: subject,
      InnerHtml: innerHtml ?? fallback.Html,
      PlainText: sampleMessage,
      InboxUrl: previewInboxUrl,
      BrandKitResolution: brandKitResolution,
      WrapInBrandKit: wrapInBrandKit,
    });
    warnings.push(...wrapped.Warnings);

    const { TeamsReachableUserCount, TotalActiveUserCount } = await this.computeDeliveryReadinessCounts(rv, user);

    return {
      Subject: subject,
      HtmlBody: wrapped.HtmlBody,
      TextBody: wrapped.TextBody,
      ResolvedBrandKitName: brandKitResolution.BrandKitName,
      ResolvedBrandKitID: brandKitResolution.BrandKitID,
      BrandKitResolutionSource: brandKitResolution.Source,
      Warnings: warnings,
      ResolvedAppBaseUrl: resolvedAppBaseUrl,
      TeamsReachableUserCount,
      TotalActiveUserCount,
    };
  }

  /**
   * Admin-only test notification send — always targets the calling admin (`user.ID`) strictly.
   */
  public async SendTestNotificationEmail(
    provider: IMetadataProvider,
    user: UserInfo,
    input: InboxSendTestNotificationEmailInput,
  ): Promise<InboxSendTestNotificationEmailOutput> {
    if (!IsNotificationAdminUser(user, provider)) {
      throw new Error('Administrator or Owner permission is required to send test notifications.');
    }

    const channels = new Set(input.Channels ?? []);
    if (channels.size === 0) {
      return {
        Success: false,
        InAppNotificationID: null,
        EmailSent: false,
        MessagingSent: false,
        Errors: ['Select at least one delivery channel (inApp, email, or messaging).'],
      };
    }

    await NotificationEngine.Instance.Config(false, user, provider);
    const title = input.SampleTitle?.trim() || `Test notification (${input.NotificationTypeIDOrName})`;
    const message =
      input.SampleMessage?.trim() ||
      'This is a test notification sent from MemberJunction Notification Admin to verify branding and delivery.';

    const result = await NotificationEngine.Instance.SendNotification(
      {
        userId: user.ID,
        typeNameOrId: input.NotificationTypeIDOrName,
        title,
        message,
        brandKitId: input.BrandKitID ?? undefined,
        agentInboxAccountId: input.AgentInboxAccountID ?? undefined,
        allowFallbackEmail: true,
        forceDeliveryChannels: {
          inApp: channels.has('inApp'),
          email: channels.has('email'),
          sms: false,
          messaging: channels.has('messaging'),
          push: false,
          desktopOS: false,
        },
        templateData: {
          title,
          message,
          grantorName: user.Name || 'Administrator',
          resourceName: 'Test Resource',
          resourceTypeLabel: 'Item',
          actionsSummary: 'view',
          agentName: 'Test Agent',
        },
      },
      user,
    );

    return {
      Success: result.success,
      InAppNotificationID: result.inAppNotificationId ?? null,
      EmailSent: Boolean(result.emailSent),
      MessagingSent: Boolean(result.messagingSent),
      Errors: result.errors ?? [],
    };
  }

  /**
   * R2-M2: Queries the user's open `NeedsAction` Agent Request notifications and checks their
   * underlying `MJ: AI Agent Requests` rows under the system user. Any request that is no longer
   * `Requested` or whose `ExpiresAt` is in the past has `ActionCompletedAt` durably stamped on
   * the notification row so it leaves `Needs you`, appears in `Just so you know`, and updates counts.
   */
  private async reconcileExpiredOpenAgentRequestNotifications(
    provider: IMetadataProvider,
    user: UserInfo,
    typeById: ReadonlyMap<string, MJUserNotificationTypeEntity>,
  ): Promise<void> {
    const rv = RunView.FromMetadataProvider(provider);
    const openRes = await rv.RunView<MJUserNotificationEntity>(
      {
        EntityName: 'MJ: User Notifications',
        ExtraFilter: `UserID='${EscapeSQLString(user.ID)}' AND NeedsAction=1 AND ActionCompletedAt IS NULL`,
        MaxRows: MAX_FEED_LIMIT,
        ResultType: 'entity_object',
      },
      user,
    );
    if (!openRes.Success || !openRes.Results || openRes.Results.length === 0) {
      return;
    }

    const reqIdToRows = new Map<string, MJUserNotificationEntity[]>();
    for (const row of openRes.Results) {
      if (!isAgentRequestRow(row, typeById)) continue;
      const cfg = ParseAgentRequestConfig(row.ResourceConfiguration);
      const reqId = cfg?.RequestID ?? row.ResourceRecordID;
      if (!reqId || !IsValidUUID(reqId)) continue;
      const key = reqId.toLowerCase();
      const list = reqIdToRows.get(key) ?? [];
      list.push(row);
      reqIdToRows.set(key, list);
    }
    if (reqIdToRows.size === 0) {
      return;
    }

    const systemUser =
      typeof NotificationEngine.Instance.ResolveSystemUser === 'function'
        ? NotificationEngine.Instance.ResolveSystemUser(user)
        : user;
    const inList = [...reqIdToRows.keys()].map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const reqRes = await rv.RunView<Pick<MJAIAgentRequestEntity, 'ID' | 'Status' | 'ExpiresAt' | 'RespondedAt'>>(
      {
        EntityName: 'MJ: AI Agent Requests',
        ExtraFilter: `ID IN (${inList})`,
        Fields: ['ID', 'Status', 'ExpiresAt', 'RespondedAt'],
        ResultType: 'simple',
      },
      systemUser,
    );
    if (!reqRes.Success || !reqRes.Results) {
      return;
    }

    const nowMs = Date.now();
    for (const req of reqRes.Results) {
      const isTerminalOrExpired =
        req.Status !== 'Requested' ||
        (req.ExpiresAt != null && new Date(req.ExpiresAt).getTime() < nowMs);
      if (!isTerminalOrExpired) continue;

      const stampDate = req.RespondedAt
        ? new Date(req.RespondedAt)
        : req.ExpiresAt && new Date(req.ExpiresAt).getTime() < nowMs
          ? new Date(req.ExpiresAt)
          : new Date();
      for (const notifRow of reqIdToRows.get(req.ID.toLowerCase()) ?? []) {
        if (typeof notifRow.Save !== 'function') continue;
        notifRow.ActionCompletedAt = stampDate;
        try {
          const saved = await notifRow.Save();
          if (!saved) {
            LogError(
              `[UnifiedFeedService] Save() returned false reconciling expired Agent Request notification ${notifRow.ID}`,
            );
          }
        } catch (err) {
          LogError(
            `[UnifiedFeedService] Failed reconciling expired Agent Request notification ${notifRow.ID}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
    }
  }

  private async loadNotificationTypesAndPrefs(
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<{
    TypeById: Map<string, MJUserNotificationTypeEntity>;
    PrefByTypeId: Map<string, MJUserNotificationPreferenceEntity>;
  }> {
    const rv = RunView.FromMetadataProvider(provider);
    const [typesRes, prefsRes] = await Promise.all([
      rv.RunView<MJUserNotificationTypeEntity>(
        { EntityName: 'MJ: User Notification Types', ResultType: 'simple' },
        user,
      ),
      rv.RunView<MJUserNotificationPreferenceEntity>(
        {
          EntityName: 'MJ: User Notification Preferences',
          ExtraFilter: `UserID='${EscapeSQLString(user.ID)}'`,
          ResultType: 'simple',
        },
        user,
      ),
    ]);
    return {
      TypeById: indexByLowerId(typesRes.Success ? typesRes.Results ?? [] : []),
      PrefByTypeId: indexPrefsByTypeId(prefsRes.Success ? prefsRes.Results ?? [] : []),
    };
  }

  private async loadUserNotificationsPage(
    provider: IMetadataProvider,
    user: UserInfo,
    viewKey: string,
    input: InboxListFeedInput,
    bucketFilter: 'all' | 'needsYou' | 'fyi',
    startRow: number,
    maxRows: number,
    typeById: ReadonlyMap<string, MJUserNotificationTypeEntity>,
    prefByTypeId: ReadonlyMap<string, MJUserNotificationPreferenceEntity>,
  ): Promise<NotificationPageResult> {
    const rv = RunView.FromMetadataProvider(provider);
    const extraFilter = buildNotificationSqlFilter(user.ID, viewKey, input, bucketFilter);

    const notifRes = await rv.RunView<Record<string, unknown>>(
      {
        EntityName: 'MJ: User Notifications',
        ExtraFilter: extraFilter,
        OrderBy: '__mj_CreatedAt DESC, ID DESC',
        StartRow: startRow,
        MaxRows: maxRows,
        ResultType: 'simple',
      },
      user,
    );

    if (!notifRes.Success) {
      LogError(`[UnifiedFeedService] Failed to load notifications for ${user.ID}: ${notifRes.ErrorMessage}`);
      return {
        Items: [],
        RawFetchedCount: 0,
        TotalCount: 0,
        HasMoreRows: false,
      };
    }

    const rawRows = (notifRes.Results ?? []).filter((r) => {
      const rowUserId = typeof r['UserID'] === 'string' ? r['UserID'] : '';
      return Boolean(rowUserId && UUIDsEqual(rowUserId, user.ID));
    });

    // M3: Project notification rows through field-level security before mapping to wire DTOs.
    const notifEntity = provider.EntityByName('MJ: User Notifications');
    const safeRows = ProjectEntityValueRowsForUser(provider, notifEntity, rawRows, user) ?? rawRows;

    const items: InboxNotificationFeedItem[] = [];
    for (const row of safeRows) {
      const id = readStr(row, 'ID');
      if (!id) continue;
      items.push(mapNotificationRowToFeedItem(row, typeById, prefByTypeId));
    }

    const rawFetchedCount = notifRes.Results?.length ?? 0;
    const totalCount = notifRes.TotalRowCount > 0 ? notifRes.TotalRowCount : startRow + rawFetchedCount;
    const hasMoreRows =
      rawFetchedCount > 0 && (rawFetchedCount >= maxRows ? startRow + rawFetchedCount < totalCount || notifRes.TotalRowCount === 0 : startRow + rawFetchedCount < totalCount);

    return {
      Items: items,
      RawFetchedCount: rawFetchedCount,
      TotalCount: totalCount,
      HasMoreRows: hasMoreRows,
    };
  }

  private async loadNotificationCountsOnly(
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<{ Total: number; Unread: number; OpenNeedsAction: number }> {
    const rv = RunView.FromMetadataProvider(provider);
    const base = `UserID='${EscapeSQLString(user.ID)}'`;
    const [totalRes, unreadRes, needsRes] = await Promise.all([
      rv.RunView({ EntityName: 'MJ: User Notifications', ExtraFilter: base, ResultType: 'count_only' }, user),
      rv.RunView({ EntityName: 'MJ: User Notifications', ExtraFilter: `${base} AND Unread=1`, ResultType: 'count_only' }, user),
      rv.RunView({ EntityName: 'MJ: User Notifications', ExtraFilter: `${base} AND NeedsAction=1 AND ActionCompletedAt IS NULL`, ResultType: 'count_only' }, user),
    ]);
    return {
      Total: totalRes.Success ? totalRes.TotalRowCount : 0,
      Unread: unreadRes.Success ? unreadRes.TotalRowCount : 0,
      OpenNeedsAction: needsRes.Success ? needsRes.TotalRowCount : 0,
    };
  }

  private async loadThreadsPage(
    provider: IMetadataProvider,
    user: UserInfo,
    viewKey: string,
    input: InboxListFeedInput,
    bucketFilter: 'all' | 'needsYou' | 'fyi',
    startRow: number,
    limit: number,
  ): Promise<ThreadPageResult> {
    const listFilters: Parameters<InboxService['ListThreads']>[2] = {
      AccountID: input.AccountID,
      ChannelTypeID: input.ChannelTypeID,
      UnreadOnly: input.UnreadOnly || viewKey === 'unread',
      Query: input.Query,
      Limit: limit,
      StartRow: startRow,
    };

    if (bucketFilter === 'needsYou' || viewKey === 'needsyou' || viewKey === 'needsreply') {
      listFilters.Status = 'Open';
      listFilters.NeedsReplyOnly = true;
    } else {
      switch (viewKey) {
        case 'starred':
          listFilters.StarredOnly = true;
          break;
        case 'snoozed':
          listFilters.Status = 'Snoozed';
          break;
        case 'archived':
        case 'archive':
          listFilters.Status = 'Archived';
          break;
        case 'sent':
          listFilters.HasSentOnly = true;
          break;
        case 'attachments':
          listFilters.HasAttachmentsOnly = true;
          break;
        case 'all':
        case 'inbox':
        case 'unread':
        default:
          listFilters.Status = 'Open';
          break;
      }
    }

    const res = await this.inboxService.ListThreads(provider, user, listFilters);
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    // fls-guard: projected for the caller via ProjectEntityValueRowsForUser immediately below
    const rawRows = res.Threads.map((t) => t.GetAll());
    const safeRows = ProjectEntityValueRowsForUser(provider, threadEntity, rawRows, user) ?? rawRows;
    const summaryById = new Map<string, InboxThreadSummary>();
    for (const s of res.ThreadSummaries) {
      summaryById.set(s.ThreadID.toLowerCase(), s);
    }

    const items: Array<InboxThreadFeedItem & { _MessageCount: number }> = [];
    for (let i = 0; i < res.Threads.length; i++) {
      const entity = res.Threads[i];
      const safeRow = (safeRows[i] ?? {}) as Record<string, unknown>;
      const summary = summaryById.get(entity.ID.toLowerCase());
      const sortTs = toIsoString(entity.LastMessageAt ?? entity.__mj_UpdatedAt ?? entity.__mj_CreatedAt);
      const priority = MapThreadTriageToUnifiedPriority(entity.TriagePriority);
      const isNeedsReply = Boolean(entity.NeedsReply);
      const title = entity.Subject?.trim() || '(No Subject)';
      const snippet = (entity.Snippet ?? '').trim();
      items.push({
        Kind: 'thread',
        ID: entity.ID,
        SortTimestamp: sortTs,
        IsUnread: (entity.UnreadCount ?? 0) > 0,
        NeedsAction: isNeedsReply,
        Bucket: isNeedsReply ? 'needsYou' : 'fyi',
        Priority: priority,
        Title: title,
        Snippet: snippet,
        SourceAppName: null,
        IconClass: 'fa-solid fa-envelope',
        AccentColor: null,
        Thread: safeRow,
        Summary: summary ? serializeThreadSummary(summary) : null,
        _MessageCount: entity.MessageCount ?? 0,
      });
    }

    const rawFetchedCount = res.Threads.length;
    const totalCount = res.TotalCount > 0 ? res.TotalCount : startRow + rawFetchedCount;
    const hasMoreRows =
      rawFetchedCount > 0 &&
      (Boolean(res.HasMoreRawRows) || startRow + rawFetchedCount < totalCount);

    return {
      Items: items,
      RawFetchedCount: rawFetchedCount,
      TotalCount: totalCount,
      HasMoreRows: hasMoreRows,
    };
  }

  private async suppressDuplicateNotificationEmails(
    provider: IMetadataProvider,
    user: UserInfo,
    threads: ReadonlyArray<InboxThreadFeedItem & { _MessageCount: number }>,
  ): Promise<{ KeptThreads: InboxThreadFeedItem[]; SuppressedCount: number; SuppressedUnreadCount: number }> {
    const singleMsgThreadIds = threads
      .filter((t) => t._MessageCount === 1)
      .map((t) => t.ID);

    const metadataByThreadId = new Map<string, string | null>();
    const candidateNotifIds = new Set<string>();
    const rv = RunView.FromMetadataProvider(provider);

    if (singleMsgThreadIds.length > 0) {
      const inList = singleMsgThreadIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
      const msgRes = await rv.RunView<Pick<MJInboxMessageEntity, 'ThreadID' | 'MetadataJSON'>>(
        {
          EntityName: 'MJ: Inbox Messages',
          ExtraFilter: `ThreadID IN (${inList})`,
          Fields: ['ThreadID', 'MetadataJSON'],
          ResultType: 'simple',
        },
        user,
      );
      if (msgRes.Success) {
        for (const m of msgRes.Results ?? []) {
          if (m.ThreadID && !metadataByThreadId.has(m.ThreadID.toLowerCase())) {
            metadataByThreadId.set(m.ThreadID.toLowerCase(), m.MetadataJSON ?? null);
            const rawId = extractUnverifiedNotificationIdCandidate(m.MetadataJSON);
            if (rawId && IsValidUUID(rawId)) {
              candidateNotifIds.add(rawId);
            }
          }
        }
      }
    }

    const ownedIdsLower = new Set<string>();
    if (candidateNotifIds.size > 0) {
      const notifInList = [...candidateNotifIds].map((id) => `'${EscapeSQLString(id)}'`).join(',');
      const ownedRes = await rv.RunView<{ ID: string }>(
        {
          EntityName: 'MJ: User Notifications',
          ExtraFilter: `UserID='${EscapeSQLString(user.ID)}' AND ID IN (${notifInList})`,
          Fields: ['ID'],
          ResultType: 'simple',
        },
        user,
      );
      if (ownedRes.Success) {
        for (const row of ownedRes.Results ?? []) {
          if (row.ID) ownedIdsLower.add(row.ID.toLowerCase());
        }
      }
    }

    const kept: InboxThreadFeedItem[] = [];
    let suppressedCount = 0;
    let suppressedUnread = 0;

    for (const thread of threads) {
      const dedup = ShouldSuppressEmailThreadForNotification({
        MessageCount: thread._MessageCount,
        SingleMessageMetadataJSON: metadataByThreadId.get(thread.ID.toLowerCase()) ?? null,
        OwnedNotificationIdsLower: ownedIdsLower,
      });
      if (dedup.Suppressed) {
        suppressedCount += 1;
        if (thread.IsUnread) {
          suppressedUnread += 1;
        }
        continue;
      }
      const { _MessageCount: _drop, ...clean } = thread;
      kept.push(clean);
    }

    return { KeptThreads: kept, SuppressedCount: suppressedCount, SuppressedUnreadCount: suppressedUnread };
  }

  private async evaluateAgentRequestResolutionBanner(
    provider: IMetadataProvider,
    user: UserInfo,
    notification: MJUserNotificationEntity,
    requestId: string,
  ): Promise<NotificationResolvedBanner | null> {
    // Security (F-18): Never query MJ: AI Agent Requests as systemUser! Enforce caller CanRead,
    // caller RLS (`user`), explicit RequestForUserID ownership, and FLS projection.
    const reqEntity = provider.EntityByName?.('MJ: AI Agent Requests');
    if (reqEntity && !reqEntity.GetUserPermisions(user).CanRead) {
      return null;
    }

    const rv = RunView.FromMetadataProvider(provider);
    const reqRes = await rv.RunView<
      Pick<MJAIAgentRequestEntity, 'ID' | 'RequestForUserID' | 'Status' | 'ExpiresAt' | 'RespondedAt' | 'ResponseByUser'>
    >(
      {
        EntityName: 'MJ: AI Agent Requests',
        ExtraFilter: `ID='${EscapeSQLString(requestId)}' AND RequestForUserID='${EscapeSQLString(user.ID)}'`,
        Fields: ['ID', 'RequestForUserID', 'Status', 'ExpiresAt', 'RespondedAt', 'ResponseByUser'],
        MaxRows: 1,
        ResultType: 'simple',
      },
      user,
    );
    const rawReq = reqRes.Success ? reqRes.Results?.[0] : undefined;
    if (!rawReq || !rawReq.RequestForUserID || !UUIDsEqual(rawReq.RequestForUserID, user.ID)) {
      return null;
    }

    const safeReq = (ProjectEntityValuesForUser(
      provider,
      reqEntity,
      rawReq as unknown as Record<string, unknown>,
      user,
    ) ?? rawReq) as Partial<
      Pick<MJAIAgentRequestEntity, 'ID' | 'Status' | 'ExpiresAt' | 'RespondedAt' | 'ResponseByUser'>
    >;
    if (!safeReq.Status) {
      return null;
    }

    const isExpiredByClock =
      safeReq.Status === 'Requested' &&
      safeReq.ExpiresAt != null &&
      new Date(safeReq.ExpiresAt).getTime() < Date.now();
    const isResolved = safeReq.Status !== 'Requested' || isExpiredByClock;
    if (!isResolved) {
      return null;
    }

    if (!notification.ActionCompletedAt) {
      notification.ActionCompletedAt = safeReq.RespondedAt ? new Date(safeReq.RespondedAt) : new Date();
      try {
        const saved = await notification.Save();
        if (!saved) {
          LogError(
            `[UnifiedFeedService] Save() returned false auto-stamping ActionCompletedAt on ${notification.ID}: ` +
            `${notification.LatestResult?.CompleteMessage ?? 'unknown error'}`,
          );
        }
      } catch (err) {
        LogError(`[UnifiedFeedService] Failed to auto-stamp ActionCompletedAt on ${notification.ID}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const effectiveStatus = isExpiredByClock ? 'Expired' : safeReq.Status;
    const statusMap: Record<string, NotificationResolvedBanner['Status']> = {
      Approved: 'approved',
      Rejected: 'rejected',
      Responded: 'responded',
      Canceled: 'canceled',
      Expired: 'expired',
    };
    return {
      Status: statusMap[effectiveStatus] ?? 'completed',
      Label: `This request was already ${effectiveStatus.toLowerCase()}.`,
      ResolvedByName: safeReq.ResponseByUser ?? null,
      ResolvedAt: safeReq.RespondedAt ? toIsoString(safeReq.RespondedAt) : null,
      FallbackRoute: `/resource/record/MJ%3A%20AI%20Agent%20Requests/${encodeURIComponent(rawReq.ID)}`,
      FallbackLabel: 'View Agent Request Record',
    };
  }

  private async resolveNotificationTypeForPreview(
    provider: IMetadataProvider,
    user: UserInfo,
    typeIdOrName?: string,
  ): Promise<MJUserNotificationTypeEntity | null> {
    if (!typeIdOrName || !typeIdOrName.trim()) {
      return null;
    }
    const needle = typeIdOrName.trim();
    const rv = RunView.FromMetadataProvider(provider);
    const filter = IsValidUUID(needle)
      ? `ID='${EscapeSQLString(needle)}'`
      : `Name='${EscapeSQLString(needle)}'`;
    const res = await rv.RunView<MJUserNotificationTypeEntity>(
      {
        EntityName: 'MJ: User Notification Types',
        ExtraFilter: filter,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      user,
    );
    return res.Success ? (res.Results?.[0] ?? null) : null;
  }

  private async computeDeliveryReadinessCounts(
    rv: RunView,
    user: UserInfo,
  ): Promise<{ TeamsReachableUserCount: number; TotalActiveUserCount: number }> {
    const activeUsersRes = await rv.RunView(
      {
        EntityName: 'MJ: Users',
        ExtraFilter: 'IsActive=1',
        ResultType: 'count_only',
      },
      user,
    );
    const totalActive = activeUsersRes.Success ? activeUsersRes.TotalRowCount : 0;

    let teamsReachable = 0;
    try {
      const dmRes = await rv.RunView<{ UserID: string }>(
        {
          EntityName: 'MJ: Messaging App User Conversations',
          ExtraFilter: 'IsActive=1',
          Fields: ['UserID'],
          MaxRows: MAX_READINESS_SCAN_ROWS,
          ResultType: 'simple',
        },
        user,
      );
      if (dmRes.Success) {
        const distinctUsers = new Set<string>();
        for (const r of dmRes.Results ?? []) {
          if (r.UserID) distinctUsers.add(r.UserID.toLowerCase());
        }
        teamsReachable = distinctUsers.size;
      }
    } catch {
      teamsReachable = 0;
    }

    return {
      TeamsReachableUserCount: teamsReachable,
      TotalActiveUserCount: totalActive,
    };
  }
}

interface NotificationPageResult {
  readonly Items: InboxNotificationFeedItem[];
  readonly RawFetchedCount: number;
  readonly TotalCount: number;
  readonly HasMoreRows: boolean;
}

interface ThreadPageResult {
  readonly Items: Array<InboxThreadFeedItem & { _MessageCount: number }>;
  readonly RawFetchedCount: number;
  readonly TotalCount: number;
  readonly HasMoreRows: boolean;
}

function countKeptAfterPivot<T extends InboxFeedItem>(
  buffer: ReadonlyArray<{ Item: T; Kept: boolean }>,
  pivot: InboxFeedItem | null,
): number {
  let count = 0;
  for (const entry of buffer) {
    if (!entry.Kept) continue;
    if (!pivot || CompareFeedItems(entry.Item, pivot) > 0) {
      count += 1;
    }
  }
  return count;
}

function mergeKeptAfterPivot(
  notifBuffer: ReadonlyArray<{ Item: InboxNotificationFeedItem; Kept: boolean }>,
  threadBuffer: ReadonlyArray<{ Item: InboxThreadFeedItem; Kept: boolean }>,
  pivot: InboxFeedItem | null,
): InboxFeedItem[] {
  const out: InboxFeedItem[] = [];
  for (const entry of notifBuffer) {
    if (!entry.Kept) continue;
    if (!pivot || CompareFeedItems(entry.Item, pivot) > 0) {
      out.push(entry.Item);
    }
  }
  for (const entry of threadBuffer) {
    if (!entry.Kept) continue;
    if (!pivot || CompareFeedItems(entry.Item, pivot) > 0) {
      out.push(entry.Item);
    }
  }
  return out.sort(CompareFeedItems);
}

/**
 * Computes the exact raw offset consumed up to `lastEmitted`: every raw entry whose sort position
 * is at or before `lastEmitted` (`CompareFeedItems(entry.Item, lastEmitted) <= 0`) has been passed
 * (whether emitted, suppressed as a duplicate email, or filtered out), while raw entries strictly
 * after `lastEmitted` remain unconsumed for subsequent pages.
 */
function computeConsumedRawOffset<T extends InboxFeedItem>(
  buffer: ReadonlyArray<{ Item: T; Kept: boolean; RawOffsetAfter: number }>,
  startOffset: number,
  lastEmitted: InboxFeedItem,
): number {
  let consumed = startOffset;
  for (const entry of buffer) {
    if (CompareFeedItems(entry.Item, lastEmitted) > 0) {
      // Stop at the first raw row sorting after `lastEmitted` so same-timestamp ties in different
      // SQL order are never jumped over; already-emitted rows are filtered cleanly by the keyset pivot.
      break;
    }
    consumed = entry.RawOffsetAfter;
  }
  return consumed;
}

function buildNotificationSqlFilter(
  userId: string,
  viewKey: string,
  input: InboxListFeedInput,
  bucketFilter: 'all' | 'needsYou' | 'fyi',
): string {
  const clauses: string[] = [`UserID='${EscapeSQLString(userId)}'`];
  if (bucketFilter === 'needsYou' || viewKey === 'needsyou' || input.ActionState === 'open') {
    clauses.push('NeedsAction=1 AND ActionCompletedAt IS NULL');
  } else if (bucketFilter === 'fyi') {
    clauses.push('(NeedsAction=0 OR ActionCompletedAt IS NOT NULL)');
  }
  if (input.ActionState === 'done') {
    clauses.push('ActionCompletedAt IS NOT NULL');
  }
  if (viewKey === 'unread' || input.UnreadOnly) {
    clauses.push('Unread=1');
  }
  const validTypeIds = (input.NotificationTypeIDs ?? []).filter((id) => IsValidUUID(id));
  if (validTypeIds.length > 0) {
    clauses.push(`NotificationTypeID IN (${validTypeIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`);
  }
  const validAppIds = (input.ApplicationIDs ?? []).filter((id) => IsValidUUID(id));
  if (validAppIds.length > 0) {
    clauses.push(`SourceApplicationID IN (${validAppIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`);
  }
  const query = (input.Query ?? '').trim();
  if (query) {
    const escaped = EscapeSQLString(query);
    clauses.push(`(Title LIKE '%${escaped}%' OR Message LIKE '%${escaped}%')`);
  }
  return clauses.join(' AND ');
}

function extractUnverifiedNotificationIdCandidate(metadataJson: string | null | undefined): string | null {
  if (!metadataJson || !metadataJson.includes('mjNotification')) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const raw = (parsed as Record<string, unknown>)['mjNotification'];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const id = (raw as Record<string, unknown>)['notificationId'];
    return typeof id === 'string' && id.trim() ? id.trim() : null;
  } catch {
    return null;
  }
}

function serializeThreadSummary(summary: InboxThreadSummary): Record<string, unknown> {
  return { ...summary };
}

function indexByLowerId(
  types: ReadonlyArray<MJUserNotificationTypeEntity>,
): Map<string, MJUserNotificationTypeEntity> {
  const map = new Map<string, MJUserNotificationTypeEntity>();
  for (const t of types) {
    if (t.ID) map.set(t.ID.toLowerCase(), t);
  }
  return map;
}

function indexPrefsByTypeId(
  prefs: ReadonlyArray<MJUserNotificationPreferenceEntity>,
): Map<string, MJUserNotificationPreferenceEntity> {
  const map = new Map<string, MJUserNotificationPreferenceEntity>();
  for (const p of prefs) {
    if (p.NotificationTypeID) map.set(p.NotificationTypeID.toLowerCase(), p);
  }
  return map;
}

function readStr(row: Record<string, unknown>, key: string): string | null {
  const val = row[key];
  return typeof val === 'string' ? val : null;
}

function readBool(row: Record<string, unknown>, key: string): boolean {
  return Boolean(row[key]);
}

function readDateOrStr(row: Record<string, unknown>, key: string): Date | string | null {
  const val = row[key];
  if (val instanceof Date || typeof val === 'string') return val;
  return null;
}

function mapNotificationRowToFeedItem(
  row: Record<string, unknown>,
  typeById: ReadonlyMap<string, MJUserNotificationTypeEntity>,
  prefByTypeId: ReadonlyMap<string, MJUserNotificationPreferenceEntity>,
): InboxNotificationFeedItem {
  const id = readStr(row, 'ID') ?? '';
  const userId = readStr(row, 'UserID') ?? '';
  const typeId = readStr(row, 'NotificationTypeID');
  const type = typeId ? typeById.get(typeId.toLowerCase()) : undefined;
  const pref = typeId ? prefByTypeId.get(typeId.toLowerCase()) : undefined;
  const storedPriority = readStr(row, 'Priority');
  const effectivePriority = ComputeEffectivePriority({
    UserPriority: pref?.UserPriority ?? null,
    NotificationPriority: storedPriority,
    TypeDefaultPriority: type?.DefaultPriority ?? null,
  });
  const createdIso = toIsoString(readDateOrStr(row, '__mj_CreatedAt'));
  const updatedRaw = readDateOrStr(row, '__mj_UpdatedAt');
  const updatedIso = updatedRaw ? toIsoString(updatedRaw) : null;
  const completedRaw = readDateOrStr(row, 'ActionCompletedAt');
  const completedIso = completedRaw ? toIsoString(completedRaw) : null;
  const needsAction = readBool(row, 'NeedsAction');
  const unread = readBool(row, 'Unread');
  const bucket = ComputeNotificationBucket(needsAction, completedIso);
  const rawTitle = readStr(row, 'Title');
  const rawMessage = readStr(row, 'Message');
  const sourceApp = readStr(row, 'SourceApplication');

  const normalizedIcon = NormalizeNotificationIconClass(type?.Icon);
  const sanitizedColor = SanitizeNotificationHexColor(type?.Color);

  const record: NotificationFeedRecord = {
    ID: id,
    UserID: userId,
    Title: rawTitle,
    Message: rawMessage,
    Unread: unread,
    ReadAt: null,
    CreatedAt: createdIso,
    UpdatedAt: updatedIso,
    Priority: NormalizeNotificationPriority(storedPriority),
    EffectivePriority: effectivePriority,
    NeedsAction: needsAction,
    ActionCompletedAt: completedIso,
    NotificationTypeID: typeId,
    NotificationTypeName: type?.Name ?? readStr(row, 'NotificationType'),
    NotificationTypeIcon: normalizedIcon,
    NotificationTypeColor: sanitizedColor,
    CardDriverClass: type?.CardDriverClass ?? null,
    ResourceTypeID: readStr(row, 'ResourceTypeID'),
    ResourceTypeName: readStr(row, 'ResourceType'),
    ResourceRecordID: readStr(row, 'ResourceRecordID'),
    ResourceConfiguration: readStr(row, 'ResourceConfiguration'),
    SourceApplicationID: readStr(row, 'SourceApplicationID'),
    SourceApplicationName: sourceApp,
    SourceAgentID: readStr(row, 'SourceAgentID'),
    SourceAgentName: readStr(row, 'SourceAgent'),
    SourceConversationDetailID: readStr(row, 'SourceConversationDetailID'),
    SourceInboxMessageID: readStr(row, 'SourceInboxMessageID'),
  };

  const title = (rawTitle ?? type?.Name ?? 'Notification').trim();
  const snippet = StripNotificationMarkdown(rawMessage ?? '').slice(0, 200);

  return {
    Kind: 'notification',
    ID: id,
    SortTimestamp: createdIso,
    IsUnread: unread,
    NeedsAction: needsAction && !completedIso,
    Bucket: bucket,
    Priority: effectivePriority,
    Title: title,
    Snippet: snippet,
    SourceAppName: sourceApp,
    IconClass: normalizedIcon,
    AccentColor: sanitizedColor,
    Notification: record,
    CardDriverClass: type?.CardDriverClass ?? null,
    ActionCompletedAt: completedIso,
  };
}

function filterNotificationItemsInMemory(
  items: ReadonlyArray<InboxNotificationFeedItem>,
  viewKey: string,
  input: InboxListFeedInput,
  bucketFilter: 'all' | 'needsYou' | 'fyi',
): InboxNotificationFeedItem[] {
  const priorities = new Set(input.Priorities ?? []);
  return items.filter((item) => {
    const n = item.Notification;
    if (bucketFilter === 'needsYou' && item.Bucket !== 'needsYou') return false;
    if (bucketFilter === 'fyi' && item.Bucket !== 'fyi') return false;
    if (viewKey === 'needsyou' && item.Bucket !== 'needsYou') return false;
    if ((viewKey === 'unread' || input.UnreadOnly) && !n.Unread) return false;
    if (priorities.size > 0 && !priorities.has(item.Priority)) return false;
    return true;
  });
}

function filterThreadItemsInMemory(
  items: ReadonlyArray<InboxThreadFeedItem>,
  viewKey: string,
  input: InboxListFeedInput,
  bucketFilter: 'all' | 'needsYou' | 'fyi',
): InboxThreadFeedItem[] {
  const priorities = new Set(input.Priorities ?? []);
  return items.filter((item) => {
    if (bucketFilter === 'needsYou' && item.Bucket !== 'needsYou') return false;
    if (bucketFilter === 'fyi' && item.Bucket !== 'fyi') return false;
    if (viewKey === 'needsyou' && item.Bucket !== 'needsYou') return false;
    if ((viewKey === 'unread' || input.UnreadOnly) && !item.IsUnread) return false;
    if (priorities.size > 0 && !priorities.has(item.Priority)) return false;
    return true;
  });
}

function buildPivotFromCursor(cursor: FeedKeysetCursor, priorityFirst: boolean): InboxFeedItem {
  const base: InboxThreadFeedItem = {
    Kind: 'thread',
    ID: cursor.id,
    SortTimestamp: cursor.t,
    IsUnread: false,
    NeedsAction: priorityFirst,
    Bucket: priorityFirst ? 'needsYou' : 'fyi',
    Priority: cursor.p ?? 'Normal',
    Title: '',
    Snippet: '',
    SourceAppName: null,
    IconClass: null,
    AccentColor: null,
    Thread: {},
  };
  if (cursor.k === 'thread') {
    return base;
  }
  return {
    ...base,
    Kind: 'notification',
    CardDriverClass: null,
    ActionCompletedAt: null,
    Notification: {
      ID: cursor.id,
      UserID: '',
      Title: null,
      Message: null,
      Unread: false,
      ReadAt: null,
      CreatedAt: cursor.t,
      UpdatedAt: null,
      Priority: cursor.p ?? 'Normal',
      EffectivePriority: cursor.p ?? 'Normal',
      NeedsAction: priorityFirst,
      ActionCompletedAt: null,
      NotificationTypeID: null,
      NotificationTypeName: null,
      NotificationTypeIcon: null,
      NotificationTypeColor: null,
      CardDriverClass: null,
      ResourceTypeID: null,
      ResourceTypeName: null,
      ResourceRecordID: null,
      ResourceConfiguration: null,
      SourceApplicationID: null,
      SourceApplicationName: null,
      SourceAgentID: null,
      SourceAgentName: null,
      SourceConversationDetailID: null,
      SourceInboxMessageID: null,
    },
  };
}

function isAgentRequestRow(
  row: MJUserNotificationEntity,
  typeById: ReadonlyMap<string, MJUserNotificationTypeEntity>,
): boolean {
  const type = row.NotificationTypeID ? typeById.get(row.NotificationTypeID.toLowerCase()) : undefined;
  const name = (type?.Name ?? row.NotificationType ?? '').trim().toLowerCase();
  return (
    name === 'agent feedback request' ||
    name === 'agent request' ||
    type?.CardDriverClass === 'AgentRequestNotificationCard'
  );
}

function clampLimit(raw: number | undefined, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return fallback;
  }
  return Math.min(Math.floor(raw), MAX_FEED_LIMIT);
}

function toIsoString(value: Date | string | null | undefined): string {
  if (!value) {
    return new Date(0).toISOString();
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? new Date(0).toISOString() : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? new Date(0).toISOString() : parsed.toISOString();
}
