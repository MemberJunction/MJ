/** Output of `Inbox.ListFeed` — unified no-copy feed across Inbox Threads and User Notifications. */
export interface InboxListFeedOutput {
  /** JSON-serialized array of `InboxFeedItem` entries for the main/FYI stream. */
  ItemsJSON: string;
  /** Total matching count in the main/FYI stream. */
  TotalCount: number;
  /** Whether more items exist after this page in the main/FYI stream. */
  HasMore: boolean;
  /** Opaque keyset cursor for the next page of the main/FYI stream, or null. */
  NextCursor?: string | null;
  /** JSON-serialized array of `InboxFeedItem` entries for the pinned Needs you group (when GroupByNeedsAction is true). */
  NeedsYouItemsJSON?: string;
  /** Total open Needs you count matching current filters. */
  NeedsYouTotal?: number;
  /** Whether more items exist in the pinned Needs you group. */
  NeedsYouHasMore?: boolean;
  /** Opaque keyset cursor for the next page of the pinned Needs you group, or null. */
  NeedsYouNextCursor?: string | null;
  /** JSON-serialized `InboxFeedViewCounts` object containing authoritative counts including NeedsYou, Notifications, NotificationsUnread, and Unread. */
  ViewCountsJSON: string;
}
