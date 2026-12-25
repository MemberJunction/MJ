/** Output of `Inbox.GetThread`. */
export interface InboxGetThreadOutput {
  Found: boolean;
  ThreadJSON?: string;
  MessagesJSON?: string;
  LinksJSON?: string;
  TagsJSON?: string;
  AudienceHash?: string;
}
