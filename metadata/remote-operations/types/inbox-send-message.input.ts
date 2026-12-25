/** Channel-specific compose target for multi-source `Inbox.SendMessage` calls. */
export type InboxComposeTargetInput =
  | { Source: 'Email' }
  | { Source: 'Slack'; ChannelID: string; ThreadTs?: string | null }
  | { Source: 'Teams'; ChatID: string };

/** Input for `Inbox.SendMessage`. */
export interface InboxSendMessageInput {
  AccountID: string;
  RecipientsJSON?: string;
  Subject: string;
  BodyPlainText: string;
  BodyHTML?: string;
  AttachmentsJSON?: string;
  ExpectedAudienceHash?: string;
  ExternalAcknowledged?: boolean;
  ComposeTarget?: InboxComposeTargetInput;
}
