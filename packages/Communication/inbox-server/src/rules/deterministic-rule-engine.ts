import { LogError } from '@memberjunction/core';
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
  /** Optional `MJ: Projects.ID` to link the matched thread into via `ProjectRecordLink`. */
  LinkToProjectID?: string;
  /** Optional `MJ: Project Link Types.Name` (default `'Reference'`) used with `LinkToProjectID`. */
  LinkToProjectTypeName?: string;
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

/** Compiled Cross-App Project link emitted by a matched deterministic rule. */
export interface MatchedRuleProjectLink {
  RuleID: string;
  RuleName: string;
  ProjectID: string;
  LinkTypeName?: string;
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
  LinkProjects: MatchedRuleProjectLink[];
  SmartOverridePromptID: string | null;
  SmartOverrideInstructions: string | null;
}

const SCOPE_ORDER: Record<InboxRuleRecord['Scope'], number> = {
  'Org Lock': 1,
  'Org Default': 2,
  User: 3,
};

const VALID_RULE_DIRECTIONS = new Set<string>(['Inbound', 'Outbound']);
/** Maximum snooze duration accepted in `ActionsJSON.SnoozeMinutes` (1 year, prevents Date/SQL overflow — Opus R16-L3). */
export const MAX_RULE_SNOOZE_MINUTES = 525_600;

const VALID_RULE_PRIORITIES = new Set<string>(['Urgent', 'High', 'Normal', 'Low']);

/**
 * Validates `ConditionsJSON` and `ActionsJSON` before saving an `MJ: Inbox Rules` row (Opus R15-M15).
 * Ensures every populated condition/action field has the expected runtime JSON type so malformed
 * rows cannot crash triage or silently bypass governance.
 */
export function ValidateInboxRuleJson(
  conditionsJson: string,
  actionsJson: string,
): { readonly Valid: boolean; readonly ErrorMessage?: string } {
  const conditions = parsePlainObject(conditionsJson);
  if (!conditions) {
    return { Valid: false, ErrorMessage: 'ConditionsJSON must be a valid JSON object.' };
  }
  const stringConditionFields = [
    'SenderDomain',
    'SenderAddressContains',
    'RecipientAddressContains',
    'SubjectContains',
    'ChannelKind',
    'AccountID',
  ] as const;
  for (const field of stringConditionFields) {
    const val = conditions[field];
    if (val !== undefined && val !== null && typeof val !== 'string') {
      return { Valid: false, ErrorMessage: `ConditionsJSON.${field} must be a string.` };
    }
  }
  for (const field of ['IsExternalAudience', 'HasAttachments'] as const) {
    const val = conditions[field];
    if (val !== undefined && val !== null && typeof val !== 'boolean') {
      return { Valid: false, ErrorMessage: `ConditionsJSON.${field} must be a boolean.` };
    }
  }
  if (
    conditions['Direction'] !== undefined &&
    conditions['Direction'] !== null &&
    (typeof conditions['Direction'] !== 'string' || !VALID_RULE_DIRECTIONS.has(conditions['Direction']))
  ) {
    return { Valid: false, ErrorMessage: "ConditionsJSON.Direction must be 'Inbound' or 'Outbound'." };
  }
  if (conditions['TargetRoleNames'] !== undefined && conditions['TargetRoleNames'] !== null) {
    if (
      !Array.isArray(conditions['TargetRoleNames']) ||
      !conditions['TargetRoleNames'].every((r) => typeof r === 'string')
    ) {
      return { Valid: false, ErrorMessage: 'ConditionsJSON.TargetRoleNames must be an array of strings.' };
    }
  }

  const actions = parsePlainObject(actionsJson);
  if (!actions) {
    return { Valid: false, ErrorMessage: 'ActionsJSON must be a valid JSON object.' };
  }
  for (const field of [
    'CategoryName',
    'TriggerActionID',
    'TriggerAgentID',
    'SmartOverridePromptID',
    'SmartOverrideInstructions',
    'LinkToProjectID',
    'LinkToProjectTypeName',
  ] as const) {
    const val = actions[field];
    if (val !== undefined && val !== null && typeof val !== 'string') {
      return { Valid: false, ErrorMessage: `ActionsJSON.${field} must be a string.` };
    }
  }
  if (
    actions['Priority'] !== undefined &&
    actions['Priority'] !== null &&
    (typeof actions['Priority'] !== 'string' || !VALID_RULE_PRIORITIES.has(actions['Priority']))
  ) {
    return { Valid: false, ErrorMessage: "ActionsJSON.Priority must be 'Urgent', 'High', 'Normal', or 'Low'." };
  }
  for (const field of ['Archive', 'MarkRead', 'MarkNeedsReply', 'Collapse', 'SkipAITriage'] as const) {
    const val = actions[field];
    if (val !== undefined && val !== null && typeof val !== 'boolean') {
      return { Valid: false, ErrorMessage: `ActionsJSON.${field} must be a boolean.` };
    }
  }
  if (actions['SnoozeMinutes'] !== undefined && actions['SnoozeMinutes'] !== null) {
    if (
      typeof actions['SnoozeMinutes'] !== 'number' ||
      !Number.isFinite(actions['SnoozeMinutes']) ||
      actions['SnoozeMinutes'] <= 0 ||
      actions['SnoozeMinutes'] > MAX_RULE_SNOOZE_MINUTES
    ) {
      return {
        Valid: false,
        ErrorMessage: `ActionsJSON.SnoozeMinutes must be a positive finite number <= ${MAX_RULE_SNOOZE_MINUTES}.`,
      };
    }
  }
  if (actions['AddTags'] !== undefined && actions['AddTags'] !== null) {
    if (!Array.isArray(actions['AddTags']) || !actions['AddTags'].every((t) => typeof t === 'string')) {
      return { Valid: false, ErrorMessage: 'ActionsJSON.AddTags must be an array of strings.' };
    }
  }
  if (actions['ProviderActions'] !== undefined && actions['ProviderActions'] !== null) {
    if (!Array.isArray(actions['ProviderActions'])) {
      return { Valid: false, ErrorMessage: 'ActionsJSON.ProviderActions must be an array.' };
    }
    for (const spec of actions['ProviderActions']) {
      if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
        return { Valid: false, ErrorMessage: 'Each ActionsJSON.ProviderActions entry must be an object.' };
      }
      const rec = spec as Record<string, unknown>;
      if (rec['ActionKey'] !== undefined && rec['ActionKey'] !== null && typeof rec['ActionKey'] !== 'string') {
        return { Valid: false, ErrorMessage: 'ActionsJSON.ProviderActions[].ActionKey must be a string.' };
      }
      if (
        rec['SemanticAlias'] !== undefined &&
        rec['SemanticAlias'] !== null &&
        typeof rec['SemanticAlias'] !== 'string'
      ) {
        return { Valid: false, ErrorMessage: 'ActionsJSON.ProviderActions[].SemanticAlias must be a string.' };
      }
    }
  }
  return { Valid: true };
}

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
    LinkProjects: [],
    SmartOverridePromptID: null,
    SmartOverrideInstructions: null,
  };

  for (const rule of ordered) {
    // Opus R15-M15: Isolate each rule's parsing and evaluation in its own try/catch so a single
    // malformed rule row can NEVER abort triage or skip subsequent Org Lock / Org Default rules!
    try {
      const conditions = parseJSON<InboxRuleConditions>(rule.ConditionsJSON);
      const actions = parseJSON<InboxRuleActions>(rule.ActionsJSON);
      if (!conditions || !actions || !matchesConditions(conditions, input)) {
        continue;
      }
      result.MatchedRuleIDs.push(rule.ID);
      result.MatchedRuleNames.push(rule.Name);
      applyRuleActions(result, rule, actions, rule.Scope === 'Org Lock');
    } catch (err: unknown) {
      LogError(
        `EvaluateDeterministicRules: skipping malformed rule '${rule.Name}' (${rule.ID}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return result;
}

function matchesConditions(conditions: InboxRuleConditions, input: InboxRuleEvaluationInput): boolean {
  const sender = (input.SenderAddress ?? '').trim().toLowerCase();
  const subject = (input.Subject ?? '').trim().toLowerCase();

  if (conditions.SenderDomain !== undefined && conditions.SenderDomain !== null) {
    if (typeof conditions.SenderDomain !== 'string') return false;
    if (conditions.SenderDomain.length > 0) {
      const expectedDomain = conditions.SenderDomain.trim().toLowerCase().replace(/^@/, '');
      if (!sender.endsWith(`@${expectedDomain}`)) {
        return false;
      }
    }
  }
  if (conditions.SenderAddressContains !== undefined && conditions.SenderAddressContains !== null) {
    if (typeof conditions.SenderAddressContains !== 'string') return false;
    if (conditions.SenderAddressContains.length > 0 && !sender.includes(conditions.SenderAddressContains.trim().toLowerCase())) {
      return false;
    }
  }
  if (conditions.RecipientAddressContains !== undefined && conditions.RecipientAddressContains !== null) {
    if (typeof conditions.RecipientAddressContains !== 'string') return false;
    if (conditions.RecipientAddressContains.length > 0) {
      const needle = conditions.RecipientAddressContains.trim().toLowerCase();
      const recipients = input.RecipientAddresses ?? [];
      if (!recipients.some((addr) => typeof addr === 'string' && addr.trim().toLowerCase().includes(needle))) {
        return false;
      }
    }
  }
  if (conditions.SubjectContains !== undefined && conditions.SubjectContains !== null) {
    if (typeof conditions.SubjectContains !== 'string') return false;
    if (conditions.SubjectContains.length > 0 && !subject.includes(conditions.SubjectContains.trim().toLowerCase())) {
      return false;
    }
  }
  if (conditions.ChannelKind !== undefined && conditions.ChannelKind !== null) {
    if (typeof conditions.ChannelKind !== 'string') return false;
    if (conditions.ChannelKind.length > 0 && (input.ChannelKind ?? '').toLowerCase() !== conditions.ChannelKind.trim().toLowerCase()) {
      return false;
    }
  }
  if (conditions.IsExternalAudience !== undefined && conditions.IsExternalAudience !== null) {
    if (typeof conditions.IsExternalAudience !== 'boolean' || conditions.IsExternalAudience !== input.IsExternalAudience) {
      return false;
    }
  }
  if (conditions.Direction !== undefined && conditions.Direction !== null) {
    if (typeof conditions.Direction !== 'string' || conditions.Direction !== input.Direction) {
      return false;
    }
  }
  if (conditions.HasAttachments !== undefined && conditions.HasAttachments !== null) {
    if (typeof conditions.HasAttachments !== 'boolean' || Boolean(input.HasAttachments) !== conditions.HasAttachments) {
      return false;
    }
  }
  if (conditions.AccountID !== undefined && conditions.AccountID !== null) {
    if (typeof conditions.AccountID !== 'string') return false;
    if (conditions.AccountID.length > 0 && (!input.AccountID || !UUIDsEqual(conditions.AccountID, input.AccountID))) {
      return false;
    }
  }
  if (conditions.TargetRoleNames !== undefined && conditions.TargetRoleNames !== null) {
    if (!Array.isArray(conditions.TargetRoleNames)) return false;
    if (conditions.TargetRoleNames.length > 0) {
      if (!conditions.TargetRoleNames.every((r) => typeof r === 'string')) return false;
      const expectedRoles = new Set(
        conditions.TargetRoleNames.map((r) => r.trim().toLowerCase()).filter(Boolean),
      );
      const callerRoles = (input.UserRoleNames ?? [])
        .filter((r): r is string => typeof r === 'string')
        .map((r) => r.trim().toLowerCase())
        .filter(Boolean);
      if (!callerRoles.some((r) => expectedRoles.has(r))) {
        return false;
      }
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
  if (typeof actions.CategoryName === 'string' && actions.CategoryName.trim() && target.CategoryName === null) {
    target.CategoryName = actions.CategoryName;
    if (isOrgLock) {
      target.CategoryLocked = true;
    }
  }
  if (typeof actions.Priority === 'string' && VALID_RULE_PRIORITIES.has(actions.Priority) && target.Priority === null) {
    target.Priority = actions.Priority;
    if (isOrgLock) {
      target.PriorityLocked = true;
    }
  }
  if (Array.isArray(actions.AddTags)) {
    for (const tag of actions.AddTags) {
      if (typeof tag !== 'string') continue;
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
  if (
    typeof actions.SnoozeMinutes === 'number' &&
    Number.isFinite(actions.SnoozeMinutes) &&
    actions.SnoozeMinutes > 0 &&
    actions.SnoozeMinutes <= MAX_RULE_SNOOZE_MINUTES &&
    target.SnoozeUntil === null
  ) {
    const snoozeMs = Date.now() + actions.SnoozeMinutes * 60_000;
    const candidate = new Date(snoozeMs);
    if (Number.isFinite(snoozeMs) && !Number.isNaN(candidate.getTime())) {
      target.SnoozeUntil = candidate;
    }
  }
  if (actions.Collapse) target.Collapse = true;
  if (actions.SkipAITriage) target.SkipAITriage = true;

  if (Array.isArray(actions.ProviderActions)) {
    for (const spec of actions.ProviderActions) {
      if (!spec || typeof spec !== 'object' || Array.isArray(spec)) continue;
      const actionKey = typeof spec.ActionKey === 'string' ? spec.ActionKey.trim() : '';
      const semanticAlias = typeof spec.SemanticAlias === 'string' ? spec.SemanticAlias : undefined;
      if (actionKey || semanticAlias) {
        target.ProviderActions.push({
          RuleID: rule.ID,
          RuleName: rule.Name,
          ...(actionKey ? { ActionKey: actionKey } : {}),
          ...(semanticAlias ? { SemanticAlias: semanticAlias } : {}),
          ...(spec.Params && typeof spec.Params === 'object' && !Array.isArray(spec.Params)
            ? { Params: { ...spec.Params } }
            : {}),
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
  if (typeof actions.LinkToProjectID === 'string' && actions.LinkToProjectID.trim()) {
    const projectId = actions.LinkToProjectID.trim();
    if (!target.LinkProjects.some((lp) => UUIDsEqual(lp.ProjectID, projectId))) {
      const linkTypeName =
        typeof actions.LinkToProjectTypeName === 'string' && actions.LinkToProjectTypeName.trim()
          ? actions.LinkToProjectTypeName.trim()
          : undefined;
      target.LinkProjects.push({
        RuleID: rule.ID,
        RuleName: rule.Name,
        ProjectID: projectId,
        ...(linkTypeName ? { LinkTypeName: linkTypeName } : {}),
      });
    }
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

function parsePlainObject(raw: string): Record<string, unknown> | null {
  if (typeof raw !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function parseJSON<T>(raw: string): T | null {
  const obj = parsePlainObject(raw);
  return obj ? (obj as T) : null;
}
