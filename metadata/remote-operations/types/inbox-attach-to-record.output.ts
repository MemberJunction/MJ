/** Output of `Inbox.AttachToRecord`. */
export interface InboxAttachToRecordOutput {
  Success: boolean;
  LinkID?: string;
  LinkKind?: string;
  SinkRecordID?: string;
  ErrorMessage?: string;
}
