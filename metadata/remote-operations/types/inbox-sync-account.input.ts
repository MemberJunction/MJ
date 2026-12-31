/** Input for `Inbox.SyncAccount`. */
export interface InboxSyncAccountInput {
  AccountID: string;
  ForceFullSync?: boolean;
  /** When true, executes under server-enforced automatic foreground mode (honors inbound capability, reauth pause, and retry/cooldown deadlines). */
  Automatic?: boolean;
}
