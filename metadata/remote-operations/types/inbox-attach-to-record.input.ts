/** Input for `Inbox.AttachToRecord`. */
export interface InboxAttachToRecordInput {
  ThreadID: string;
  MessageID?: string;
  TargetEntityID: string;
  TargetRecordID: string;
  Mode: string;
  SinkDriverClass?: string;
  RedactionSpansJSON?: string;
  SubjectRedactionSpansJSON?: string;
  AcknowledgeWarnings?: boolean;
}
