/** Input for `Inbox.ListFeed` — unified no-copy feed across Inbox Threads and User Notifications. */
export interface InboxListFeedInput {
  /** Built-in view key (e.g. 'all', 'needsYou', 'notifications', 'unread', 'sent', 'archived', 'snoozed', 'starred', 'attachments', 'drafts'). */
  View?: string;
  /** Narrow feed scope: 'all' (default), 'threads', or 'notifications'. */
  Scope?: 'all' | 'threads' | 'notifications';
  /** When true, separates open NeedsAction items into a pinned collapsible top group above chronological FYI items. */
  GroupByNeedsAction?: boolean;
  /** Optional filter by Inbox Account ID (thread-only). */
  AccountID?: string;
  /** Optional filter by Inbox Channel Type ID (thread-only). */
  ChannelTypeID?: string;
  /** Optional filter by User Notification Type IDs. */
  NotificationTypeIDs?: string[];
  /** Optional filter by originating Application IDs (SourceApplicationID). */
  ApplicationIDs?: string[];
  /** Optional filter by semantic priority levels ('Low', 'Normal', 'High'). */
  Priorities?: ('Low' | 'Normal' | 'High')[];
  /** Optional filter to unread items only. */
  UnreadOnly?: boolean;
  /** Optional filter by action state ('all', 'open', 'done'). */
  ActionState?: 'all' | 'open' | 'done';
  /** Optional free-text search query applied across both threads and notifications. */
  Query?: string;
  /** Optional opaque keyset cursor for the main chronological/FYI stream. */
  Cursor?: string;
  /** Optional opaque keyset cursor for the pinned NeedsYou stream when GroupByNeedsAction is true. */
  NeedsYouCursor?: string;
  /** Maximum items to return in the main stream (default 40, max 100). */
  Limit?: number;
  /** Maximum items to return in the pinned NeedsYou stream (default 25, max 100). */
  NeedsYouLimit?: number;
}
