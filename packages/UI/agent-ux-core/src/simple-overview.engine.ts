/**
 * @fileoverview Pure L0 email validation, suggestion, and draft-eligibility helpers for Agent Simple Overview.
 * @module @memberjunction/agent-ux-core
 */

import type { AgentSimpleEmailCheckResult, AgentSimpleOverviewState } from "./simple-overview.types.js";

export const AGENT_LOCAL_PART_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;

export const RESERVED_LOCAL_PARTS: ReadonlySet<string> = new Set([
  "admin",
  "administrator",
  "postmaster",
  "hostmaster",
  "webmaster",
  "abuse",
  "security",
  "noreply",
  "no-reply",
  "support",
  "billing",
  "help",
  "info",
  "sales",
  "marketing",
  "legal",
  "privacy",
  "compliance",
  "hr",
  "it",
  "ops",
  "root",
  "system",
  "mailer-daemon",
]);

export interface SimpleEmailLocalPartValidation {
  Valid: boolean;
  Normalized: string;
  Reason?: string;
}

export function ValidateSimpleEmailLocalPart(raw: string | null | undefined): SimpleEmailLocalPartValidation {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (!normalized) {
    return { Valid: false, Normalized: "", Reason: "Enter a handle before the @ sign." };
  }
  if (normalized.length < 2) {
    return { Valid: false, Normalized: normalized, Reason: "Handle must be at least 2 characters." };
  }
  if (normalized.length > 64) {
    return { Valid: false, Normalized: normalized, Reason: "Handle must be 64 characters or fewer." };
  }
  if (normalized.includes("..")) {
    return { Valid: false, Normalized: normalized, Reason: "Handle cannot contain consecutive dots." };
  }
  if (!AGENT_LOCAL_PART_PATTERN.test(normalized)) {
    return {
      Valid: false,
      Normalized: normalized,
      Reason: "Use lowercase letters, numbers, dots, hyphens, or underscores.",
    };
  }
  if (RESERVED_LOCAL_PARTS.has(normalized)) {
    return { Valid: false, Normalized: normalized, Reason: `"${normalized}" is a reserved system handle.` };
  }
  return { Valid: true, Normalized: normalized };
}

export function SplitAgentEmailDraft(
  effectiveEmail: string | null | undefined,
  fallbackDomain: string = "agents.example.org",
): { LocalPart: string; Domain: string } {
  const trimmed = (effectiveEmail ?? "").trim().toLowerCase();
  const atIdx = trimmed.indexOf("@");
  if (atIdx > 0 && atIdx < trimmed.length - 1) {
    return {
      LocalPart: trimmed.slice(0, atIdx),
      Domain: trimmed.slice(atIdx + 1),
    };
  }
  return { LocalPart: "", Domain: fallbackDomain };
}

export function CanSaveSimpleEmailDraft(params: {
  IsOwnedDerived: boolean;
  IsSavingEmail: boolean;
  LocalPartDraft: string;
  DomainDraft: string;
  CheckResult: AgentSimpleEmailCheckResult | null;
}): boolean {
  if (!params.IsOwnedDerived || params.IsSavingEmail) return false;
  const check = ValidateSimpleEmailLocalPart(params.LocalPartDraft);
  if (!check.Valid) return false;
  const domain = params.DomainDraft.trim().toLowerCase();
  if (!domain) return false;
  if (!params.CheckResult || !params.CheckResult.Available) return false;
  const expected = `${check.Normalized}@${domain}`;
  return params.CheckResult.NormalizedAddress.trim().toLowerCase() === expected;
}

export function CreateEmptySimpleOverviewState(): AgentSimpleOverviewState {
  return {
    AgentID: null,
    AgentName: "",
    EffectiveEmailAddress: null,
    PhoneNumbers: [],
    IsOwnedDerived: false,
    IsLoading: false,
    IsPaused: false,
    IsTogglingPause: false,
    RequireApprovalForExternalComms: true,
    AgentInboxAccount: null,
    PlainEnglishSummary: {
      AudienceKind: "None",
      Headline: "Private by default — no automatic external replies.",
      DetailLines: [],
      SafetyNote: "External sends always wait for your approval.",
    },
    Presets: [],
    SelectedPresetKey: "owner-private-tasks",
    PresetEditorOpen: false,
    IsApplyingPreset: false,
    EmailEditorOpen: false,
    EmailLocalPartDraft: "",
    EmailDomainDraft: "agents.example.org",
    IsCheckingEmail: false,
    IsSavingEmail: false,
    EmailCheckResult: null,
    HandledMessageCount: 0,
    PendingApprovalCount: 0,
    HeldMessageCount: 0,
    RecentActivity: [],
    ErrorMessage: null,
  };
}
