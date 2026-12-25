/** Input for `Inbox.SendDraft`. */
export interface InboxSendDraftInput {
  MessageID: string;
  RecipientsJSON?: string;
  ExpectedAudienceHash?: string;
  ExternalAcknowledged?: boolean;
}
