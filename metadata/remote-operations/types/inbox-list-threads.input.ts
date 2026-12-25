/** Input for `Inbox.ListThreads`. */
export interface InboxListThreadsInput {
  AccountID?: string;
  ChannelTypeID?: string;
  Status?: string;
  CategoryID?: string;
  Priority?: string;
  UnreadOnly?: boolean;
  StarredOnly?: boolean;
  NeedsReplyOnly?: boolean;
  HasSentOnly?: boolean;
  TagName?: string;
  StartRow?: number;
  Limit?: number;
}
