/** Output of `Inbox.GetThread`. */
export interface InboxGetThreadOutput {
  Found: boolean;
  ThreadJSON?: string;
  MessagesJSON?: string;
  LinksJSON?: string;
  ReanchoredLinksJSON?: string;
  TagsJSON?: string;
  AudienceHash?: string;
}
