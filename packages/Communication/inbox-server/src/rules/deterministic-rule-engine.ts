/**
 * Deterministic zero-AI rule condition schema stored in `MJ: Inbox Rules.ConditionsJSON`.
 */
export interface InboxRuleConditions {
  SenderDomain?: string;
  SenderAddressContains?: string;
  SubjectContains?: string;
  ChannelKind?: string;
  IsExternalAudience?: boolean;
  Direction?: 'Inbound' | 'Outbound';
}

/**
 * Deterministic zero-AI rule action schema stored in `MJ: Inbox Rules.ActionsJSON`.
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
  Subject?: string | null;
  ChannelKind?: string | null;
  IsExternalAudience: boolean;
  Direction: 'Inbound' | 'Outbound';
}

/**
 * Aggregated deterministic rule outcomes for a single message/thread evaluation.
 */
export interface InboxRuleEvaluationResult {
  MatchedRuleIDs: string[];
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
  };

  for (const rule of ordered) {
    const conditions = parseJSON<InboxRuleConditions>(rule.ConditionsJSON);
    const actions = parseJSON<InboxRuleActions>(rule.ActionsJSON);
    if (!conditions || !actions || !matchesConditions(conditions, input)) {
      continue;
    }
    result.MatchedRuleIDs.push(rule.ID);
    applyRuleActions(result, actions, rule.Scope === 'Org Lock');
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
  return true;
}

function applyRuleActions(target: InboxRuleEvaluationResult, actions: InboxRuleActions, isOrgLock: boolean): void {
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
}

function parseJSON<T>(raw: string): T | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as T) : null;
  } catch {
    return null;
  }
}
