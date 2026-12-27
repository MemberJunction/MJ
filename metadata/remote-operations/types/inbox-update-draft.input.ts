/** Input for `Inbox.UpdateDraft`. */
export interface InboxUpdateDraftInput {
  MessageID: string;
  Subject?: string;
  BodyPlainText?: string;
  BodyHTML?: string;
  RecipientsJSON?: string;
}
