/** Output of `Inbox.SendMessage` and `Inbox.ReplyToThread`. */
export interface InboxSendMessageOutput {
  Success: boolean;
  ThreadID?: string;
  MessageID?: string;
  OutboxState: string;
  OutboxSendsAt?: string;
  AudienceHash?: string;
  ApprovalRequestID?: string;
  ErrorMessage?: string;
}
