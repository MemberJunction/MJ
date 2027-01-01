/**
 * @fileoverview Pure L0 view-models and callbacks for the 4-Step Guided Personal Agent Setup Wizard.
 * @module @memberjunction/agent-ux-core
 */

import type { AgentSimpleEmailCheckResult, AgentSimplePresetOption } from "./simple-overview.types.js";

export interface GuidedSetupAgentItem {
  ID: string;
  Name: string;
  EmailAddress?: string | null;
  PhoneNumber?: string | null;
}

export interface AgentGuidedSetupState {
  Visible: boolean;
  CurrentStep: 1 | 2 | 3 | 4;
  OwnAgents: ReadonlyArray<GuidedSetupAgentItem>;
  SelectedAgentID: string | null;
  NewAgentNameDraft: string;
  CreateNewMode: boolean;
  EmailLocalPartDraft: string;
  EmailDomain: string;
  IsCheckingEmail: boolean;
  EmailCheckResult: AgentSimpleEmailCheckResult | null;
  PhoneDraft: string;
  PhoneVerified: boolean;
  Presets: ReadonlyArray<AgentSimplePresetOption>;
  SelectedPresetKey: string;
  IsSaving: boolean;
  ErrorMessage: string | null;
}

export interface AgentGuidedSetupCallbacks {
  OnClose?: () => void;
  OnStepChange?: (step: 1 | 2 | 3 | 4) => void;
  OnSelectAgent?: (agentId: string) => void;
  OnToggleCreateNew?: (createNew: boolean) => void;
  OnNewAgentNameChange?: (name: string) => void;
  OnEmailLocalPartChange?: (localPart: string) => void;
  OnCheckEmail?: () => void;
  OnApplyEmailSuggestion?: (suggestion: string) => void;
  OnPhoneChange?: (phone: string) => void;
  OnTogglePhoneVerified?: (verified: boolean) => void;
  OnSelectPreset?: (presetKey: string) => void;
  OnSaveAndFinish?: () => void;
}
