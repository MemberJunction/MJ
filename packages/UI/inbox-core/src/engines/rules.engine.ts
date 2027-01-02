/**
 * Pure L0 deterministic T0 Inbox Rules evaluation engine (Zero AI).
 * Aligns 1-to-1 with server `InboxRuleConditions` and `InboxRuleActions`.
 */

import type {
  InboxRuleActionType,
  InboxRuleConditionField,
  InboxRuleModel,
  InboxThreadModel,
} from '../types/inbox-models.js';

/** Result of evaluating deterministic T0 Inbox rules against a thread. */
export interface InboxRuleEvaluationResult {
  MatchedRuleIDs: string[];
  AppliedTags: string[];
  CategoryName: string | null;
  Priority: 'Urgent' | 'High' | 'Normal' | 'Low' | null;
  ShouldArchive: boolean;
  ShouldMarkRead: boolean;
  MarkNeedsReply: boolean | null;
  ShouldCollapse: boolean;
  SnoozeMinutes: number | null;
  LinkToProjectID: string | null;
}

/** Human-readable catalog of supported deterministic rule condition fields. */
export const INBOX_RULE_CONDITION_OPTIONS: ReadonlyArray<{
  Field: InboxRuleConditionField;
  Label: string;
  Placeholder: string;
}> = [
  { Field: 'SenderDomain', Label: 'Sender Domain', Placeholder: 'e.g. memberorg.org' },
  { Field: 'SenderAddressContains', Label: 'Sender Address Contains', Placeholder: 'e.g. billing@' },
  { Field: 'SubjectContains', Label: 'Subject Contains', Placeholder: 'e.g. renewal' },
  { Field: 'ChannelKind', Label: 'Channel Kind', Placeholder: 'e.g. Email, Slack, Teams' },
  { Field: 'IsExternalAudience', Label: 'External Audience (true/false)', Placeholder: 'true or false' },
  { Field: 'Direction', Label: 'Direction (Inbound/Outbound)', Placeholder: 'Inbound or Outbound' },
];

/** Human-readable catalog of supported deterministic rule action types. */
export const INBOX_RULE_ACTION_OPTIONS: ReadonlyArray<{
  Type: InboxRuleActionType;
  Label: string;
  Placeholder: string;
  NeedsValue: boolean;
}> = [
  { Type: 'AddTags', Label: 'Add Tag(s)', Placeholder: 'e.g. Renewals, VIP', NeedsValue: true },
  { Type: 'CategoryName', Label: 'Set Category', Placeholder: 'e.g. Action Required', NeedsValue: true },
  { Type: 'Priority', Label: 'Set Priority', Placeholder: 'Urgent, High, Normal, or Low', NeedsValue: true },
  { Type: 'Archive', Label: 'Archive Thread', Placeholder: '', NeedsValue: false },
  { Type: 'MarkRead', Label: 'Mark as Read', Placeholder: '', NeedsValue: false },
  { Type: 'MarkNeedsReply', Label: 'Set Needs Reply (true/false)', Placeholder: 'true or false', NeedsValue: true },
  { Type: 'SnoozeMinutes', Label: 'Snooze (minutes)', Placeholder: 'e.g. 240', NeedsValue: true },
  { Type: 'Collapse', Label: 'Collapse Thread', Placeholder: '', NeedsValue: false },
  { Type: 'LinkToProjectID', Label: 'Link to Project', Placeholder: 'Project ID', NeedsValue: true },
];

const SCOPE_ORDER: Readonly<Record<InboxRuleModel['Scope'], number>> = {
  'Org Lock': 1,
  'Org Default': 2,
  User: 3,
};

/** Sort rules deterministically by scope precedence (`Org Lock` -> `Org Default` -> `User`), then priority. */
export function SortInboxRules(rules: ReadonlyArray<InboxRuleModel>): InboxRuleModel[] {
  return rules.slice().sort((a, b) => {
    const scopeDiff = SCOPE_ORDER[a.Scope] - SCOPE_ORDER[b.Scope];
    if (scopeDiff !== 0) return scopeDiff;
    if (a.Priority !== b.Priority) return a.Priority - b.Priority;
    return a.Name.localeCompare(b.Name);
  });
}

/** Check whether a single deterministic T0 rule matches a thread. */
export function DoesRuleMatchThread(rule: InboxRuleModel, thread: InboxThreadModel): boolean {
  if (!rule.IsActive) {
    return false;
  }
  const value = rule.ConditionValue.trim().toLowerCase();
  if (!value) {
    return false;
  }

  switch (rule.ConditionField) {
    case 'SenderDomain': {
      const addr = thread.SenderAddress.trim().toLowerCase();
      const expected = value.replace(/^@/, '');
      return addr.endsWith(`@${expected}`);
    }
    case 'SenderAddressContains':
      return thread.SenderAddress.trim().toLowerCase().includes(value);
    case 'SubjectContains':
      return thread.Subject.toLowerCase().includes(value);
    case 'ChannelKind': {
      const kind = thread.ChannelDisplayName.toLowerCase();
      const driver = thread.ChannelDriverClass.toLowerCase();
      return kind === value || driver === value || (value === 'email' && thread.ChannelShape === 'Mail');
    }
    case 'IsExternalAudience':
      return value === 'true' ? thread.IsExternalAudience : value === 'false' ? !thread.IsExternalAudience : false;
    case 'Direction': {
      const latest = thread.Messages[thread.Messages.length - 1];
      const dir = (latest?.Direction ?? 'Inbound').toLowerCase();
      return dir === value;
    }
    default:
      return false;
  }
}

/** Evaluate all active deterministic T0 rules against a thread. */
export function EvaluateInboxRules(
  rules: ReadonlyArray<InboxRuleModel>,
  thread: InboxThreadModel,
): InboxRuleEvaluationResult {
  const sorted = SortInboxRules(rules);
  const matchedIDs: string[] = [];
  const tags = new Set<string>();
  let categoryName: string | null = null;
  let priority: 'Urgent' | 'High' | 'Normal' | 'Low' | null = null;
  let shouldArchive = false;
  let shouldMarkRead = false;
  let markNeedsReply: boolean | null = null;
  let shouldCollapse = false;
  let snoozeMinutes: number | null = null;
  let linkToProjectId: string | null = null;

  for (const rule of sorted) {
    if (!DoesRuleMatchThread(rule, thread)) {
      continue;
    }
    matchedIDs.push(rule.ID);
    switch (rule.ActionType) {
      case 'AddTags':
        for (const tag of rule.ActionValue.split(',')) {
          const cleaned = tag.trim();
          if (cleaned) tags.add(cleaned);
        }
        break;
      case 'CategoryName':
        if (categoryName === null && rule.ActionValue.trim()) {
          categoryName = rule.ActionValue.trim();
        }
        break;
      case 'Priority': {
        const norm = rule.ActionValue.trim().toLowerCase();
        if (priority === null) {
          if (norm === 'urgent') priority = 'Urgent';
          else if (norm === 'high') priority = 'High';
          else if (norm === 'normal') priority = 'Normal';
          else if (norm === 'low') priority = 'Low';
        }
        break;
      }
      case 'Archive':
        shouldArchive = true;
        break;
      case 'MarkRead':
        shouldMarkRead = true;
        break;
      case 'MarkNeedsReply':
        if (markNeedsReply === null) {
          markNeedsReply = rule.ActionValue.trim().toLowerCase() !== 'false';
        }
        break;
      case 'Collapse':
        shouldCollapse = true;
        break;
      case 'SnoozeMinutes': {
        const parsed = Number(rule.ActionValue);
        if (Number.isFinite(parsed) && parsed > 0 && snoozeMinutes === null) {
          snoozeMinutes = Math.floor(parsed);
        }
        break;
      }
      case 'LinkToProjectID': {
        const cleaned = rule.ActionValue.trim();
        if (cleaned && linkToProjectId === null) {
          linkToProjectId = cleaned;
        }
        break;
      }
      default:
        break;
    }
  }

  return {
    MatchedRuleIDs: matchedIDs,
    AppliedTags: Array.from(tags),
    CategoryName: categoryName,
    Priority: priority,
    ShouldArchive: shouldArchive,
    ShouldMarkRead: shouldMarkRead,
    MarkNeedsReply: markNeedsReply,
    ShouldCollapse: shouldCollapse,
    SnoozeMinutes: snoozeMinutes,
    LinkToProjectID: linkToProjectId,
  };
}
