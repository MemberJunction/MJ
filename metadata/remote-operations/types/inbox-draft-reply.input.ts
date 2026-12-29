/** Input for `Inbox.DraftReply`. */
export interface InboxDraftReplyInput {
  ThreadID: string;
  MessageKind?: string;
  Instructions?: string;
  PersistDraft?: boolean;
}
