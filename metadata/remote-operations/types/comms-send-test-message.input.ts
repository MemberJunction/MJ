/** Input for `Communications.SendTestMessage` (preview, dry-run, or live single-recipient test send). */
export interface CommsSendTestMessageInput {
  /** 'Preview' renders without sending or logging; 'DryRun' executes the full pipeline without external transport; 'Send' dispatches via the provider. */
  Mode: 'Preview' | 'DryRun' | 'Send';
  /** Destination address (e.g., email address, phone number, or push token). */
  ToAddress: string;
  /** Optional sender From address override (defaults to Sender.FromEmail or authenticated user email). */
  FromAddress?: string;
  /** Optional sender From display name override (defaults to Sender.FromName). */
  FromName?: string;
  /** Optional CommunicationSender ID supplying default From, Provider, Credential, and BrandKit context. */
  SenderID?: string;
  /** Optional CommunicationProvider ID (defaults to Sender.CommunicationProviderID or first active email provider). */
  ProviderID?: string;
  /** Optional CommunicationProviderMessageType ID (defaults to provider's Email/first active message type). */
  ProviderMessageTypeID?: string;
  /** Optional Credential ID override (defaults to Sender.CredentialID or Provider.DefaultCredentialID). */
  CredentialID?: string;
  /** Optional MJ Template ID to render Subject/Body/HTML using TemplateDataJSON and Sender BrandKit context. */
  TemplateID?: string;
  /** Message subject (overrides template subject when provided). */
  Subject?: string;
  /** Plain-text message body (used when TemplateID is omitted, or as text fallback). */
  Body?: string;
  /** HTML message body (used when TemplateID is omitted). */
  HTMLBody?: string;
  /** Optional JSON object of sample merge variables for template rendering. */
  TemplateDataJSON?: string;
  /** Optional compliance message class ('Marketing' | 'Operational' | 'Transactional', defaults to 'Transactional'). */
  MessageClass?: 'Marketing' | 'Operational' | 'Transactional';
  /** When true, runs pre-send endpoint/suppression compliance gate checks before sending. */
  CheckComplianceGate?: boolean;
  /** Optional entity ID of a person/principal record whose readable fields populate merge data for previewing personalization. Never changes ToAddress or binds live unsubscribe tokens. */
  PreviewEntityID?: string;
  /** Optional primary key value of the record in PreviewEntityID used to populate merge data for previewing personalization. */
  PreviewRecordID?: string;
}
