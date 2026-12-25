/** Input for `Inbox.SendMessage`. */
export interface InboxSendMessageInput {
  AccountID: string;
  RecipientsJSON: string;
  Subject: string;
  BodyPlainText: string;
  BodyHTML?: string;
  ExpectedAudienceHash?: string;
  ExternalAcknowledged?: boolean;
}
