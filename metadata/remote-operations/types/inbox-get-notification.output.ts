/** Output of `Inbox.GetNotification` — fail-closed owner-only deep-link payload. */
export interface InboxGetNotificationOutput {
  /** True when the notification exists and belongs to the calling user. */
  Found: boolean;
  /** Non-identifying failure reason when Found is false (never leaks whether another user owns the UUID). */
  Reason?: 'not_found_or_forbidden' | null;
  /** JSON-serialized `InboxNotificationFeedItem` when Found is true. */
  ItemJSON?: string | null;
  /** JSON-serialized resolved/expired status metadata (including fallback link) when the underlying resource is already handled. */
  ResolvedBannerJSON?: string | null;
}
