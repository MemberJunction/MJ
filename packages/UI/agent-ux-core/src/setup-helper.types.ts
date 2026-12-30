/**
 * @fileoverview Pure L0 view-models and callbacks for the Scoped Agent Manager Setup Helper panel.
 * @module @memberjunction/agent-ux-core
 */

export interface AgentSetupHelperDraftProposal {
  ProposalID?: string;
  Summary: string;
  SuggestedPresetKey?: string | null;
  SuggestedEmailLocalPart?: string | null;
  SuggestedDailyCapUSD?: number | null;
}

export interface AgentSetupHelperMessage {
  ID: string;
  Role: "user" | "assistant";
  Text: string;
  DraftProposal?: AgentSetupHelperDraftProposal | null;
}

export interface AgentSetupHelperState {
  Visible: boolean;
  SelectedAgentName: string | null;
  ActivePage: string;
  Messages: ReadonlyArray<AgentSetupHelperMessage>;
  InputDraft: string;
  IsSending: boolean;
  QuickPrompts: ReadonlyArray<string>;
  ErrorMessage: string | null;
}

export interface AgentSetupHelperCallbacks {
  OnClose?: () => void;
  OnInputChange?: (value: string) => void;
  OnSend?: (text: string) => void;
  OnApplyDraft?: (proposal: AgentSetupHelperDraftProposal) => void;
}
