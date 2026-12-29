/** Output of `Communications.SendTestMessage`. */
export interface CommsSendTestMessageOutput {
  Success: boolean;
  Mode: 'Preview' | 'DryRun' | 'Send';
  DryRun?: boolean;
  ProviderName?: string;
  MessageTypeName?: string;
  FromAddress?: string;
  ToAddress?: string;
  RenderedSubject?: string;
  RenderedBody?: string;
  RenderedHTMLBody?: string;
  ProviderMessageID?: string;
  CommunicationLogID?: string;
  ComplianceBlocked?: boolean;
  ComplianceReason?: string;
  /** Sandboxed preview unsubscribe URL injected into the message (opens test preview mode without modifying real consent). */
  UnsubscribeUrl?: string;
  /** Sandboxed preview preference center URL injected into the message (opens test preview mode without modifying real consent). */
  PreferenceCenterUrl?: string;
  /** Human-readable summary of the optional preview person record used to populate merge fields. */
  PreviewRecordSummary?: string;
  ErrorMessage?: string;
}
