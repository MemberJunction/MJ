/**
 * @fileoverview Pure L0 view-models and callback contracts for the Agent Simple Overview surface.
 * Zero MJ runtime or framework dependencies.
 * @module @memberjunction/agent-ux-core
 */

export type AgentSimpleAudienceKind = "None" | "OwnerOnly" | "OwnerAndColleagues" | "Open";

export interface AgentSimpleInboxAccountSummary {
  ID: string;
  DisplayLabel: string;
  AddressOrHandle: string;
  IsActive: boolean;
}

export interface AgentSimpleRecentActivityItem {
  ThreadID: string;
  Subject: string;
  StatusLabel: string;
  StatusTone: "ok" | "warn" | "info" | "muted";
  TimestampLabel: string;
  SenderSummary: string;
}

export interface AgentSimpleEmailCheckResult {
  Available: boolean;
  NormalizedAddress: string;
  Message: string;
  Suggestions: ReadonlyArray<string>;
}

export interface AgentSimplePresetOption {
  Key: string;
  Title: string;
  Subtitle: string;
  PreviewSummary: string;
  AudienceSummary: string;
  ExternalAutoSendsLabel: string;
  DailyCapLabel: string;
}

export interface AgentSimplePlainEnglishSummary {
  AudienceKind: AgentSimpleAudienceKind;
  Headline: string;
  DetailLines: ReadonlyArray<string>;
  SafetyNote: string;
}

export interface AgentSimpleOverviewState {
  AgentID: string | null;
  AgentName: string;
  EffectiveEmailAddress: string | null;
  PhoneNumbers: ReadonlyArray<string>;
  IsOwnedDerived: boolean;
  IsLoading: boolean;
  IsPaused: boolean;
  IsTogglingPause: boolean;
  RequireApprovalForExternalComms: boolean;
  AgentInboxAccount: AgentSimpleInboxAccountSummary | null;
  PlainEnglishSummary: AgentSimplePlainEnglishSummary;
  Presets: ReadonlyArray<AgentSimplePresetOption>;
  SelectedPresetKey: string;
  PresetEditorOpen: boolean;
  IsApplyingPreset: boolean;
  EmailEditorOpen: boolean;
  EmailLocalPartDraft: string;
  EmailDomainDraft: string;
  IsCheckingEmail: boolean;
  IsSavingEmail: boolean;
  EmailCheckResult: AgentSimpleEmailCheckResult | null;
  HandledMessageCount: number;
  PendingApprovalCount: number;
  HeldMessageCount: number;
  RecentActivity: ReadonlyArray<AgentSimpleRecentActivityItem>;
  ErrorMessage?: string | null;
}

export interface AgentSimpleOverviewCallbacks {
  OnOpenEmailEditor?: () => void;
  OnCloseEmailEditor?: () => void;
  OnEmailLocalPartChange?: (localPart: string) => void;
  OnCheckEmailAvailability?: () => void;
  OnApplyEmailSuggestion?: (suggestion: string) => void;
  OnSaveEmail?: () => void;
  OnOpenInbox?: (accountId: string) => void;
  OnOpenPresetEditor?: () => void;
  OnClosePresetEditor?: () => void;
  OnSelectPreset?: (presetKey: string) => void;
  OnApplyPreset?: (presetKey: string) => void;
  OnOpenAdvancedTab?: (tab: "activity" | "persona" | "policies" | "rules-simulator") => void;
  OnTogglePause?: () => void;
}
