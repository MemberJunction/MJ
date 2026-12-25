/** Input for `Inbox.SendDraft`. */
export interface InboxSendDraftInput {
  MessageID: string;
  Subject?: string;
  BodyPlainText?: string;
  BodyHTML?: string;
  RecipientsJSON?: string;
  ExpectedAudienceHash?: string;
  ExternalAcknowledged?: boolean;
}
