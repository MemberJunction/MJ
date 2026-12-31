/**
 * @fileoverview Pure L0 view-models and callbacks for the 5-Step Admin Turnkey Communications Setup.
 * @module @memberjunction/agent-ux-core
 */

export type CommsTurnkeyStepKey =
  | "notifications"
  | "agent_email"
  | "sender_dkim"
  | "texting"
  | "org_policies";

export type CommsTurnkeyStepStatus = "not_started" | "configured" | "warning" | "error";

export interface CommsTurnkeyStepItem {
  StepKey: CommsTurnkeyStepKey;
  Title: string;
  Subtitle: string;
  Status: CommsTurnkeyStepStatus;
  StatusDetail: string;
}

export interface CommsTurnkeySetupState {
  IsLoading: boolean;
  IsSavingPolicies: boolean;
  ActiveStepKey: CommsTurnkeyStepKey;
  Steps: ReadonlyArray<CommsTurnkeyStepItem>;
  M365SharedMailbox: string;
  M365SecretExpiresAt: string;
  M365SecretExpiryWarning: string | null;
  M365RbacPropagationNotice: boolean;
  SendGridInboundDomain: string;
  SendGridBasicAuthReady: boolean;
  EmergencyPauseAllAgentInboxes: boolean;
  OrgDailySpendCapUSD: number;
  PerSenderDailySpendCapUSD: number;
  ColleagueDomainsText: string;
  BannerStyle: "success" | "error" | "info" | null;
  BannerText: string | null;
}

export interface CommsTurnkeySetupCallbacks {
  OnSelectStep?: (stepKey: CommsTurnkeyStepKey) => void;
  OnRefresh?: () => void;
  OnEmergencyPauseToggle?: (paused: boolean) => void;
  OnOrgDailySpendCapChange?: (value: number) => void;
  OnPerSenderDailySpendCapChange?: (value: number) => void;
  OnColleagueDomainsChange?: (text: string) => void;
  OnSaveOrgPolicies?: () => void;
}
