/** Input for `Inbox.ListThreads`. */
export interface InboxListThreadsInput {
  AccountID?: string;
  Status?: string;
  CategoryID?: string;
  Priority?: string;
  UnreadOnly?: boolean;
  TagName?: string;
  Limit?: number;
}
