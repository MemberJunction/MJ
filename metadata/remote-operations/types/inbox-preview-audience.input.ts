/** Channel-specific compose target for multi-source `Inbox.PreviewAudience` calls. */
export type InboxPreviewComposeTargetInput =
  | { Source: 'Email' }
  | { Source: 'Slack'; ChannelID: string; ThreadTs?: string | null }
  | { Source: 'Teams'; ChatID: string };

/** Input for `Inbox.PreviewAudience`. */
export interface InboxPreviewAudienceInput {
  AccountID?: string;
  ThreadID?: string;
  MessageKind: string;
  RecipientsJSON?: string;
  ComposeTarget?: InboxPreviewComposeTargetInput;
}
