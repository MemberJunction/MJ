/** Input for `Inbox.PreviewPromotion`. */
export interface InboxPreviewPromotionInput {
  ThreadID: string;
  MessageID?: string;
  TargetEntityID: string;
  TargetRecordID: string;
  RedactionSpansJSON?: string;
  SubjectRedactionSpansJSON?: string;
}
