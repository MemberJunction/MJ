/** Input for `Inbox.ArchiveOrSnooze`. */
export interface InboxArchiveOrSnoozeInput {
  ThreadID: string;
  Operation: string;
  SnoozedUntil?: string;
}
