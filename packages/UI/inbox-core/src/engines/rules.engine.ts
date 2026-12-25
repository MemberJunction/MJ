/**
 * Pure L0 deterministic T0 Inbox Rules evaluation engine (Zero AI).
 */

import type { InboxRuleModel, InboxThreadModel } from '../types/inbox-models.js';

/** Result of evaluating deterministic T0 Inbox rules against a thread. */
export interface InboxRuleEvaluationResult {
  MatchedRuleIDs: string[];
  AppliedTags: string[];
  ShouldArchive: boolean;
  ShouldMarkRead: boolean;
  ShouldStar: boolean;
  SnoozeHours: number | null;
}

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
      const atIdx = addr.lastIndexOf('@');
      return atIdx !== -1 && addr.slice(atIdx + 1) === value;
    }
    case 'SenderAddress':
      return thread.SenderAddress.trim().toLowerCase() === value;
    case 'SubjectContains':
      return thread.Subject.toLowerCase().includes(value);
    case 'BodyContains': {
      if (thread.Snippet.toLowerCase().includes(value)) return true;
      return thread.Messages.some((m) => m.BodyPlainText.toLowerCase().includes(value));
    }
    case 'ChannelDriver':
      return thread.ChannelDriverClass.toLowerCase() === value;
    case 'IsExternal':
      return value === 'true' ? thread.IsExternalAudience : !thread.IsExternalAudience;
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
  let shouldArchive = false;
  let shouldMarkRead = false;
  let shouldStar = false;
  let snoozeHours: number | null = null;

  for (const rule of sorted) {
    if (!DoesRuleMatchThread(rule, thread)) {
      continue;
    }
    matchedIDs.push(rule.ID);
    switch (rule.ActionType) {
      case 'ApplyTag':
        if (rule.ActionValue.trim()) {
          tags.add(rule.ActionValue.trim());
        }
        break;
      case 'Archive':
        shouldArchive = true;
        break;
      case 'MarkRead':
        shouldMarkRead = true;
        break;
      case 'Star':
        shouldStar = true;
        break;
      case 'SnoozeHours': {
        const parsed = Number(rule.ActionValue);
        if (Number.isFinite(parsed) && parsed > 0) {
          snoozeHours = parsed;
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
    ShouldArchive: shouldArchive,
    ShouldMarkRead: shouldMarkRead,
    ShouldStar: shouldStar,
    SnoozeHours: snoozeHours,
  };
}
