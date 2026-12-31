/**
 * @fileoverview Pure L0 view-models and callbacks for the Agent Channel Rule Builder & Live Policy Simulator.
 * Composes `@memberjunction/filter-core` `CompositeFilterDescriptor` and `FilterFieldInfo` directly.
 * @module @memberjunction/agent-ux-core
 */

import type { CompositeFilterDescriptor, FilterFieldInfo } from "@memberjunction/filter-core";

export interface RuleBuilderPresetChip {
  PresetKey: string;
  Title: string;
}

export interface SavedChannelRuleRow {
  ID: string;
  Name: string;
  IsActive: boolean;
  IsolationMode: "HomeThread" | "CleanContext";
  DailySpendCapUSD: number | null;
}

export interface RuleSimulationScenarioChip {
  Key: string;
  Label: string;
  IconClass: string;
}

export interface RuleSimulationResultView {
  ClassifiedSenderTrustLevel: 'owner' | 'colleague' | 'known_contact' | 'external' | 'untrusted';
  IsAuthenticated: boolean;
  IsolationMode: "HomeThread" | "CleanContext";
  IsRunTainted: boolean;
  RequiresApproval: boolean;
  MatchedRuleNames: ReadonlyArray<string>;
  AllowedActionLabels: ReadonlyArray<string>;
  BoundParamSummaryLines: ReadonlyArray<string>;
  EligibleForPoliteDecline: boolean;
  VerdictBanner: string;
}

export interface AgentRuleBuilderSimulatorState {
  AgentID: string | null;
  AgentName: string;
  IsLoading: boolean;
  IsSaving: boolean;
  LoadError: string | null;
  SaveBanner: { Style: "success" | "error"; Text: string } | null;
  Fields: ReadonlyArray<FilterFieldInfo>;
  PresetChips: ReadonlyArray<RuleBuilderPresetChip>;
  EditingRuleID: string | null;
  DraftName: string;
  DraftFilter: CompositeFilterDescriptor;
  DraftAllowCalendarFreeBusyOnly: boolean;
  DraftRequiresApproval: boolean;
  DraftIsolationMode: "HomeThread" | "CleanContext";
  DraftDailyCapUSD: number;
  SavedRules: ReadonlyArray<SavedChannelRuleRow>;
  TogglingRuleID: string | null;
  Scenarios: ReadonlyArray<RuleSimulationScenarioChip>;
  ActiveScenarioKey: string | null;
  SimSenderEmail: string;
  ConfiguredColleagueDomains: ReadonlyArray<string>;
  SimColleagueDomainsOverride: string;
  SimIsAuthenticated: boolean;
  SimIsOwnerAndAgentOnly: boolean;
  SimHasExternalParticipants: boolean;
  SimHasQuotedOrForwarded: boolean;
  SimHasAttachments: boolean;
  SimUnmatchedExternalMode: "none" | "polite_decline";
  SimResult: RuleSimulationResultView | null;
}

export interface AgentRuleBuilderSimulatorCallbacks {
  OnLoadPreset?: (presetKey: string) => void;
  OnDraftNameChange?: (name: string) => void;
  OnDraftFilterChange?: (filter: CompositeFilterDescriptor) => void;
  OnToggleCalendarFreeBusy?: (enabled: boolean) => void;
  OnIsolationModeChange?: (mode: "HomeThread" | "CleanContext") => void;
  OnDailyCapChange?: (cap: number) => void;
  OnSaveRule?: () => void;
  OnEditSavedRule?: (ruleId: string) => void;
  OnToggleSavedRuleActive?: (ruleId: string, nextActive: boolean) => void;
  OnSelectScenario?: (scenarioKey: string) => void;
  OnSimFieldChange?: (patch: {
    SimSenderEmail?: string;
    SimColleagueDomainsOverride?: string;
    SimIsAuthenticated?: boolean;
    SimIsOwnerAndAgentOnly?: boolean;
    SimHasExternalParticipants?: boolean;
    SimHasQuotedOrForwarded?: boolean;
    SimHasAttachments?: boolean;
    SimUnmatchedExternalMode?: "none" | "polite_decline";
  }) => void;
}

export const AGENT_CHANNEL_FILTER_FIELDS: ReadonlyArray<FilterFieldInfo> = [
  { name: "Sender.IsColleague", displayName: "Sender is a configured colleague", type: "boolean", allowedOperators: ["eq", "neq"] },
  { name: "Sender.IsAuthenticated", displayName: "Sender passed DKIM/SPF auth", type: "boolean", allowedOperators: ["eq", "neq"] },
  { name: "Sender.IsOwner", displayName: "Sender is the agent owner", type: "boolean", allowedOperators: ["eq", "neq"] },
  {
    name: "Sender.TrustLevel",
    displayName: "Sender trust level",
    type: "string",
    allowedOperators: ["eq", "neq", "in", "notin"],
    valueList: [
      { value: "owner", label: "Owner" },
      { value: "colleague", label: "Colleague" },
      { value: "external", label: "External" },
    ],
  },
  { name: "Sender.Domain", displayName: "Sender email domain", type: "string", allowedOperators: ["eq", "neq", "in", "notin", "endswith"] },
  { name: "Sender.Address", displayName: "Sender email address", type: "string", allowedOperators: ["eq", "neq", "contains", "in"] },
  { name: "Thread.IsOwnerAndAgentOnly", displayName: "Thread is Owner + Agent only", type: "boolean", allowedOperators: ["eq", "neq"] },
  { name: "Thread.HasExternalParticipants", displayName: "Thread has external participants", type: "boolean", allowedOperators: ["eq", "neq"] },
  { name: "Thread.ParticipantCount", displayName: "Thread participant count", type: "number", allowedOperators: ["eq", "neq", "lt", "lte", "gt", "gte"] },
  { name: "Message.HasQuotedOrForwardedText", displayName: "Message has quoted or forwarded text", type: "boolean", allowedOperators: ["eq", "neq"] },
  { name: "Message.HasAttachments", displayName: "Message has attachments", type: "boolean", allowedOperators: ["eq", "neq"] },
  { name: "Message.Subject", displayName: "Message subject", type: "string", allowedOperators: ["contains", "doesnotcontain", "startswith", "eq"] },
];
