/** Input for `Inbox.GetNotification` — owner-only single notification fetch for `?notification=<id>` deep linking. */
export interface InboxGetNotificationInput {
  /** UUID of the `MJ: User Notifications` record to fetch under caller RLS. */
  NotificationID: string;
}
