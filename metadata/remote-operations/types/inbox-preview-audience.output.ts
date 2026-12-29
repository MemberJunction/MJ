/** Output of `Inbox.PreviewAudience`. */
export interface InboxPreviewAudienceOutput {
  Success: boolean;
  RecipientsJSON: string;
  HasExternalRecipient: boolean;
  AudienceHash?: string;
  ErrorMessage?: string;
}
