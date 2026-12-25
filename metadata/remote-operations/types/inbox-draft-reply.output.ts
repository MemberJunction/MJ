/** Output of `Inbox.DraftReply`. */
export interface InboxDraftReplyOutput {
  Success: boolean;
  DraftMessageID?: string;
  Subject?: string;
  BodyPlainText?: string;
  CautionsJSON?: string;
  PromptRunID?: string;
  ErrorMessage?: string;
}
