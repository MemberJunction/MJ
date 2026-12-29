/** Input for `Inbox.Search`. */
export interface InboxSearchInput {
  Query: string;
  AccountID?: string;
  Status?: string;
  CategoryID?: string;
  Limit?: number;
}
