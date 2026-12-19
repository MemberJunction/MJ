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
  ErrorMessage?: string;
}
