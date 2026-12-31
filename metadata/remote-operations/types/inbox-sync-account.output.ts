/** Output of `Inbox.SyncAccount`. */
export interface InboxSyncAccountOutput {
  Success: boolean;
  AccountID: string;
  SyncedThreads: number;
  SyncedMessages: number;
  AlreadyInProgress?: boolean;
  HealthStatus?: string;
  RetryAfterSeconds?: number;
  ReauthNotified?: boolean;
  NextBackgroundSyncAt?: string | null;
  ErrorMessage?: string;
}
