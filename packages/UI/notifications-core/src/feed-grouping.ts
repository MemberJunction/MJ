import type {
  InboxFeedBucket,
  InboxFeedItem,
  NotificationPriority,
} from './types.js';

/** Priority sort rank (higher = more urgent). */
const PRIORITY_RANK: Record<NotificationPriority, number> = {
  High: 3,
  Normal: 2,
  Low: 1,
};

/** Normalizes any string priority value to the canonical `Low | Normal | High` union. */
export function NormalizeNotificationPriority(
  raw: string | null | undefined,
  fallback: NotificationPriority = 'Normal',
): NotificationPriority {
  if (!raw || typeof raw !== 'string') {
    return fallback;
  }
  switch (raw.trim().toLowerCase()) {
    case 'high':
    case 'urgent':
      return 'High';
    case 'low':
      return 'Low';
    case 'normal':
    case 'medium':
      return 'Normal';
    default:
      return fallback;
  }
}

/**
 * Computes effective semantic priority per Decision A3:
 * live `UserPriority` preference override (when non-null) > stamped `notificationPriority` >
 * type `defaultPriority` > `'Normal'`.
 */
export function ComputeEffectivePriority(params: {
  UserPriority?: string | null;
  NotificationPriority?: string | null;
  TypeDefaultPriority?: string | null;
}): NotificationPriority {
  if (params.UserPriority && params.UserPriority.trim().length > 0) {
    return NormalizeNotificationPriority(params.UserPriority);
  }
  if (params.NotificationPriority && params.NotificationPriority.trim().length > 0) {
    return NormalizeNotificationPriority(params.NotificationPriority);
  }
  if (params.TypeDefaultPriority && params.TypeDefaultPriority.trim().length > 0) {
    return NormalizeNotificationPriority(params.TypeDefaultPriority);
  }
  return 'Normal';
}

/** Maps `MJInboxThread.TriagePriority` (`Low | Normal | High | Urgent`) into the unified 3-level priority. */
export function MapThreadTriageToUnifiedPriority(triagePriority: string | null | undefined): NotificationPriority {
  return NormalizeNotificationPriority(triagePriority, 'Normal');
}

/** Computes the attention bucket for a notification: open `NeedsAction` goes to `'needsYou'`, otherwise `'fyi'`. */
export function ComputeNotificationBucket(
  needsAction: boolean,
  actionCompletedAt: string | Date | null | undefined,
): InboxFeedBucket {
  if (needsAction && !actionCompletedAt) {
    return 'needsYou';
  }
  return 'fyi';
}

/**
 * Deterministic total-order comparator for unified feed items:
 * `(SortTimestamp DESC, Kind ASC, ID DESC)` — matches server keyset cursor ordering exactly.
 */
export function CompareFeedItems<TThread, TSummary>(
  a: InboxFeedItem<TThread, TSummary>,
  b: InboxFeedItem<TThread, TSummary>,
): number {
  const timeA = Date.parse(a.SortTimestamp) || 0;
  const timeB = Date.parse(b.SortTimestamp) || 0;
  if (timeA !== timeB) {
    return timeB - timeA;
  }
  if (a.Kind !== b.Kind) {
    return a.Kind < b.Kind ? -1 : 1;
  }
  const idA = a.ID.toLowerCase();
  const idB = b.ID.toLowerCase();
  if (idA === idB) {
    return 0;
  }
  return idA > idB ? -1 : 1;
}

/**
 * Comparator for pinned `Needs you` items: High priority first, then newest first, then deterministic tie-break.
 */
export function CompareNeedsYouItems<TThread, TSummary>(
  a: InboxFeedItem<TThread, TSummary>,
  b: InboxFeedItem<TThread, TSummary>,
): number {
  const rankDiff = PRIORITY_RANK[b.Priority] - PRIORITY_RANK[a.Priority];
  if (rankDiff !== 0) {
    return rankDiff;
  }
  return CompareFeedItems(a, b);
}

/** Partitioned unified feed matching Decision A2 (pinned `Needs you` above chronological `Just so you know`). */
export interface PartitionedUnifiedFeed<TThread = Record<string, unknown>, TSummary = Record<string, unknown>> {
  NeedsYou: InboxFeedItem<TThread, TSummary>[];
  Fyi: InboxFeedItem<TThread, TSummary>[];
}

/** Splits a unified feed list into pinned open `Needs you` items and chronological `Just so you know` items. */
export function PartitionFeedByNeedsAction<TThread = Record<string, unknown>, TSummary = Record<string, unknown>>(
  items: ReadonlyArray<InboxFeedItem<TThread, TSummary>>,
): PartitionedUnifiedFeed<TThread, TSummary> {
  const needsYou: InboxFeedItem<TThread, TSummary>[] = [];
  const fyi: InboxFeedItem<TThread, TSummary>[] = [];
  for (const item of items) {
    if (item.Bucket === 'needsYou') {
      needsYou.push(item);
    } else {
      fyi.push(item);
    }
  }
  needsYou.sort(CompareNeedsYouItems);
  fyi.sort(CompareFeedItems);
  return { NeedsYou: needsYou, Fyi: fyi };
}
