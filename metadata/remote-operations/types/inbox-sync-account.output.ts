/** Output of `Inbox.SyncAccount`. */
export interface InboxSyncAccountOutput {
  Success: boolean;
  AccountID: string;
  SyncedThreads: number;
  SyncedMessages: number;
  ErrorMessage?: string;
}
