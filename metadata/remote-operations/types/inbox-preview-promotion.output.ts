/** Output of `Inbox.PreviewPromotion`. */
export interface InboxPreviewPromotionOutput {
  Success: boolean;
  RedactedText: string;
  WarningsJSON: string;
  HasBlockingWarnings: boolean;
  ErrorMessage?: string;
}
