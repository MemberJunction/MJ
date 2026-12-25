/** Input for `Inbox.ReplyToThread`. */
export interface InboxReplyToThreadInput {
  ThreadID: string;
  MessageKind: string;
  RecipientsJSON?: string;
  Subject?: string;
  BodyPlainText: string;
  BodyHTML?: string;
  ExpectedAudienceHash?: string;
  ExternalAcknowledged?: boolean;
}
