/** Input for `Inbox.SubmitLinkFeedback`. */
export interface InboxSubmitLinkFeedbackInput {
  LinkID: string;
  Feedback: string;
  CorrectedEntityID?: string;
  CorrectedRecordID?: string;
}
