import { UUIDsEqual } from '@memberjunction/global';
import type { ProviderActionSemanticAlias } from '../registries/base-channel-provider.js';

/**
 * Provider-specific action invocation compiled into an `MJ: Inbox Rules.ActionsJSON` workflow.
 */
export interface InboxRuleProviderActionSpec {
  ActionKey?: string;
  SemanticAlias?: ProviderActionSemanticAlias;
  Params?: Record<string, string | number | boolean>;
}

/**
 * Deterministic zero-AI rule condition schema stored in `MJ: Inbox Rules.ConditionsJSON`.
 */
export interface InboxRuleConditions {
  SenderDomain?: string;
  SenderAddressContains?: string;
  RecipientAddressContains?: string;
  SubjectContains?: string;
  ChannelKind?: string;
  IsExternalAudience?: boolean;
  Direction?: 'Inbound' | 'Outbound';
  HasAttachments?: boolean;
  AccountID?: string;
  /** Matches when the calling principal holds at least one listed MJ Role name (case-insensitive). */
  TargetRoleNames?: string[];
}

/**
 * Deterministic zero-AI & compiled workflow action schema stored in `MJ: Inbox Rules.ActionsJSON`.
 */
export interface InboxRuleActions {
  CategoryName?: string;
  Priority?: 'Urgent' | 'High' | 'Normal' | 'Low';
  AddTags?: string[];
  Archive?: boolean;
  MarkRead?: boolean;
  MarkNeedsReply?: boolean;
  SnoozeMinutes?: number;
  Collapse?: boolean;
  /** When `true`, skips downstream AI triage on matched messages ($0 deterministic fast path). */
  SkipAITriage?: boolean;
  /** Declarative channel-provider actions (by `ActionKey` or `SemanticAlias`) to execute. */
  ProviderActions?: ReadonlyArray<InboxRuleProviderActionSpec>;
  /** Optional `MJ: Actions.ID` to invoke under `principal.ContextUser`. */
  TriggerActionID?: string;
  /** Optional `MJ: AI Agents.ID` (e.g. Flow Agent) to invoke under `principal.ContextUser`. */
  TriggerAgentID?: string;
  /** Optional instructions passed into the second-pass Smart-Model Final Override. */
  SmartOverrideInstructions?: string;
  /** Optional `MJ: AI Prompts.ID` used for the second-pass Smart-Model Final Override. */
  SmartOverridePromptID?: string;
}

/**
 * Minimal rule record accepted by {@link EvaluateDeterministicRules}.
 */
export interface InboxRuleRecord {
  ID: string;
  Name: string;
  Scope: 'User' | 'Org Default' | 'Org Lock';
  Priority: number;
  ConditionsJSON: string;
  ActionsJSON: string;
  IsActive: boolean;
}

/**
 * Thread/message attributes evaluated against deterministic rule conditions.
 */
export interface InboxRuleEvaluationInput {
  SenderAddress?: string | null;
  RecipientAddresses?: ReadonlyArray<string>;
  Subject?: string | null;
  ChannelKind?: string | null;
  IsExternalAudience: boolean;
  Direction: 'Inbound' | 'Outbound';
  HasAttachments?: boolean;
  AccountID?: string | null;
  UserRoleNames?: ReadonlyArray<string>;
}

/** Compiled provider action step emitted by a matched rule. */
export interface MatchedRuleProviderAction extends InboxRuleProviderActionSpec {
  RuleID: string;
  RuleName: string;
}

/** Compiled `MJ: Actions` trigger emitted by a matched rule. */
export interface MatchedRuleActionTrigger {
  RuleID: string;
  RuleName: string;
  ActionID: string;
}

/** Compiled `MJ: AI Agents` trigger emitted by a matched rule. */
export interface MatchedRuleAgentTrigger {
  RuleID: string;
  RuleName: string;
  AgentID: string;
}

/**
 * Aggregated deterministic rule outcomes for a single message/thread evaluation.
 */
export interface InboxRuleEvaluationResult {
  MatchedRuleIDs: string[];
  MatchedRuleNames: string[];
  CategoryName: string | null;
  CategoryLocked: boolean;
  Priority: 'Urgent' | 'High' | 'Normal' | 'Low' | null;
  PriorityLocked: boolean;
  TagsToAdd: string[];
  Archive: boolean;
  MarkRead: boolean;
  MarkNeedsReply: boolean | null;
  SnoozeUntil: Date | null;
  Collapse: boolean;
  SkipAITriage: boolean;
  ProviderActions: MatchedRuleProviderAction[];
  TriggerActions: MatchedRuleActionTrigger[];
  TriggerAgents: MatchedRuleAgentTrigger[];
  SmartOverridePromptID: string | null;
  SmartOverrideInstructions: string | null;
}

const SCOPE_ORDER: Record<InboxRuleRecord['Scope'], number> = {
  'Org Lock': 1,
  'Org Default': 2,
  User: 3,
};

/**
 * Evaluates active deterministic `MJ: Inbox Rules` in governance order
 * (`Org Lock -> Org Default -> User`, then `Priority ASC`).
 * Zero AI/LLM calls occur.
 */
export function EvaluateDeterministicRules(
  rules: ReadonlyArray<InboxRuleRecord>,
  input: InboxRuleEvaluationInput,
): InboxRuleEvaluationResult {
  const ordered = rules
    .filter((r) => r.IsActive)
    .sort((a, b) => {
      const scopeDiff = SCOPE_ORDER[a.Scope] - SCOPE_ORDER[b.Scope];
      return scopeDiff !== 0 ? scopeDiff : a.Priority - b.Priority;
    });

  const result: InboxRuleEvaluationResult = {
    MatchedRuleIDs: [],
    MatchedRuleNames: [],
    CategoryName: null,
    CategoryLocked: false,
    Priority: null,
    PriorityLocked: false,
    TagsToAdd: [],
    Archive: false,
    MarkRead: false,
    MarkNeedsReply: null,
    SnoozeUntil: null,
    Collapse: false,
    SkipAITriage: false,
    ProviderActions: [],
    TriggerActions: [],
    TriggerAgents: [],
    SmartOverridePromptID: null,
    SmartOverrideInstructions: null,
  };

  for (const rule of ordered) {
    const conditions = parseJSON<InboxRuleConditions>(rule.ConditionsJSON);
    const actions = parseJSON<InboxRuleActions>(rule.ActionsJSON);
    if (!conditions || !actions || !matchesConditions(conditions, input)) {
      continue;
    }
    result.MatchedRuleIDs.push(rule.ID);
    result.MatchedRuleNames.push(rule.Name);
    applyRuleActions(result, rule, actions, rule.Scope === 'Org Lock');
  }

  return result;
}

function matchesConditions(conditions: InboxRuleConditions, input: InboxRuleEvaluationInput): boolean {
  const sender = (input.SenderAddress ?? '').trim().toLowerCase();
  const subject = (input.Subject ?? '').trim().toLowerCase();

  if (conditions.SenderDomain) {
    const expectedDomain = conditions.SenderDomain.trim().toLowerCase().replace(/^@/, '');
    if (!sender.endsWith(`@${expectedDomain}`)) {
      return false;
    }
  }
  if (conditions.SenderAddressContains && !sender.includes(conditions.SenderAddressContains.trim().toLowerCase())) {
    return false;
  }
  if (conditions.RecipientAddressContains) {
    const needle = conditions.RecipientAddressContains.trim().toLowerCase();
    const recipients = input.RecipientAddresses ?? [];
    if (!recipients.some((addr) => addr.trim().toLowerCase().includes(needle))) {
      return false;
    }
  }
  if (conditions.SubjectContains && !subject.includes(conditions.SubjectContains.trim().toLowerCase())) {
    return false;
  }
  if (conditions.ChannelKind && (input.ChannelKind ?? '').toLowerCase() !== conditions.ChannelKind.trim().toLowerCase()) {
    return false;
  }
  if (conditions.IsExternalAudience !== undefined && conditions.IsExternalAudience !== input.IsExternalAudience) {
    return false;
  }
  if (conditions.Direction && conditions.Direction !== input.Direction) {
    return false;
  }
  if (conditions.HasAttachments !== undefined && Boolean(input.HasAttachments) !== conditions.HasAttachments) {
    return false;
  }
  if (conditions.AccountID && (!input.AccountID || !UUIDsEqual(conditions.AccountID, input.AccountID))) {
    return false;
  }
  if (Array.isArray(conditions.TargetRoleNames) && conditions.TargetRoleNames.length > 0) {
    const expectedRoles = new Set(
      conditions.TargetRoleNames.map((r) => r.trim().toLowerCase()).filter(Boolean),
    );
    const callerRoles = (input.UserRoleNames ?? []).map((r) => r.trim().toLowerCase()).filter(Boolean);
    if (!callerRoles.some((r) => expectedRoles.has(r))) {
      return false;
    }
  }
  return true;
}

function applyRuleActions(
  target: InboxRuleEvaluationResult,
  rule: InboxRuleRecord,
  actions: InboxRuleActions,
  isOrgLock: boolean,
): void {
  if (actions.CategoryName && target.CategoryName === null) {
    target.CategoryName = actions.CategoryName;
    if (isOrgLock) {
      target.CategoryLocked = true;
    }
  }
  if (actions.Priority && target.Priority === null) {
    target.Priority = actions.Priority;
    if (isOrgLock) {
      target.PriorityLocked = true;
    }
  }
  if (Array.isArray(actions.AddTags)) {
    for (const tag of actions.AddTags) {
      const cleaned = tag.trim();
      if (cleaned && !target.TagsToAdd.includes(cleaned)) {
        target.TagsToAdd.push(cleaned);
      }
    }
  }
  if (actions.Archive) target.Archive = true;
  if (actions.MarkRead) target.MarkRead = true;
  if (actions.MarkNeedsReply !== undefined && target.MarkNeedsReply === null) {
    target.MarkNeedsReply = actions.MarkNeedsReply;
  }
  if (typeof actions.SnoozeMinutes === 'number' && actions.SnoozeMinutes > 0 && target.SnoozeUntil === null) {
    target.SnoozeUntil = new Date(Date.now() + actions.SnoozeMinutes * 60_000);
  }
  if (actions.Collapse) target.Collapse = true;
  if (actions.SkipAITriage) target.SkipAITriage = true;

  if (Array.isArray(actions.ProviderActions)) {
    for (const spec of actions.ProviderActions) {
      if (spec && (spec.ActionKey || spec.SemanticAlias)) {
        target.ProviderActions.push({
          RuleID: rule.ID,
          RuleName: rule.Name,
          ...(spec.ActionKey ? { ActionKey: spec.ActionKey.trim() } : {}),
          ...(spec.SemanticAlias ? { SemanticAlias: spec.SemanticAlias } : {}),
          ...(spec.Params ? { Params: { ...spec.Params } } : {}),
        });
      }
    }
  }
  if (typeof actions.TriggerActionID === 'string' && actions.TriggerActionID.trim()) {
    target.TriggerActions.push({
      RuleID: rule.ID,
      RuleName: rule.Name,
      ActionID: actions.TriggerActionID.trim(),
    });
  }
  if (typeof actions.TriggerAgentID === 'string' && actions.TriggerAgentID.trim()) {
    target.TriggerAgents.push({
      RuleID: rule.ID,
      RuleName: rule.Name,
      AgentID: actions.TriggerAgentID.trim(),
    });
  }
  if (
    typeof actions.SmartOverridePromptID === 'string' &&
    actions.SmartOverridePromptID.trim() &&
    target.SmartOverridePromptID === null
  ) {
    target.SmartOverridePromptID = actions.SmartOverridePromptID.trim();
  }
  if (
    typeof actions.SmartOverrideInstructions === 'string' &&
    actions.SmartOverrideInstructions.trim()
  ) {
    const trimmed = actions.SmartOverrideInstructions.trim();
    target.SmartOverrideInstructions = target.SmartOverrideInstructions
      ? `${target.SmartOverrideInstructions}\n${trimmed}`
      : trimmed;
  }
}

function parseJSON<T>(raw: string): T | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as T) : null;
  } catch {
    return null;
  }
}
