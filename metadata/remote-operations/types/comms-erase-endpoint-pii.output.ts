/** Output of `Communications.EraseEndpointPII`. */
export interface CommsEraseEndpointPIIOutput {
  Success: boolean;
  Found?: boolean;
  DryRun?: boolean;
  CommunicationEndpointID?: string;
  ScrubbedLogs?: number;
  ScrubbedActivities?: number;
  ScrubbedAuditLogs?: number;
  ErrorMessage?: string;
}
