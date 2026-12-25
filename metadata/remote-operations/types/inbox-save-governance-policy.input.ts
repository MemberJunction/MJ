/** Input for `Inbox.SaveGovernancePolicy`. */
export interface InboxSaveGovernancePolicyInput {
  PolicyID?: string;
  Name: string;
  Description?: string;
  ScopeLevel?: string;
  RoleID?: string;
  DepartmentKey?: string;
  Priority?: number;
  AllowExternalAutoSend?: boolean;
  AllowInternalAutoSend?: boolean;
  AllowAgentDrafting?: boolean;
  RequireApprovalForExternal?: boolean;
  MaxAutoSendsPerHour?: number;
  UndoWindowSeconds?: number;
  ReadDwellMs?: number;
  BusyChatCollapseThreshold?: number;
  BodyRetentionDays?: number;
  AllowedChannelTypeIDsJSON?: string;
  EnableAITriage?: boolean;
  DefaultTriagePromptID?: string | null;
  DefaultDraftPromptID?: string | null;
  DefaultEntityLinkPromptID?: string | null;
  ConfigJSON?: string;
  IsActive?: boolean;
}
