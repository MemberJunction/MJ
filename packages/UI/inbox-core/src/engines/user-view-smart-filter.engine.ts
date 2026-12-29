/**
 * Pure L0 Unified Inbox Custom Views & Smart Filter engine (zero framework, zero DOM).
 *
 * Mirrors the server-side allowlist (`INBOX_USER_VIEW_ALLOWED_FIELDS`) and precedence-preserving
 * Smart Filter grammar (`CompileInboxSmartFilterPrompt`) in `@memberjunction/inbox-server` so
 * the Custom Views builder offers type-aware controls, instant live Smart Filter previews,
 * and 100% server-valid starter templates.
 */

import type {
  InboxUserViewFilterOperator,
  InboxUserViewFilterRuleModel,
  InboxUserViewModel,
} from '../types/inbox-models.js';

/** Canonical value-editor type for a Custom View filter field. */
export type InboxViewFilterFieldKind = 'enum' | 'boolean' | 'string' | 'number' | 'date';

/** Operating mode of the dual-power Custom View filter builder. */
export type InboxViewFilterMode = 'smart' | 'rules' | 'both';

/** Metadata for one server-allowlisted filterable `MJ: Inbox Threads` field. */
export interface InboxViewFilterFieldDescriptor {
  Value: string;
  Label: string;
  Kind: InboxViewFilterFieldKind;
  EnumOptions?: ReadonlyArray<{ Value: string; Label: string }>;
  Placeholder?: string;
  DefaultValue: string | number | boolean;
}

/** Metadata for one server-allowlisted sortable `MJ: Inbox Threads` field. */
export interface InboxViewSortFieldDescriptor {
  Value: string;
  Label: string;
  Kind: 'date' | 'text' | 'rank' | 'number';
}

/** Context-aware sort direction labels for a sort field. */
export interface InboxViewSortDirectionLabels {
  DescLabel: string;
  AscLabel: string;
}

/** Single structured token emitted by {@link ParseInboxSmartFilterPreview}. */
export type InboxSmartFilterPreviewToken =
  | { Kind: 'predicate'; FieldLabel: string; OperatorLabel: string; ValueLabel: string; Negated?: boolean }
  | { Kind: 'operator'; Text: 'AND' | 'OR' | 'NOT' | '(' | ')' };

/** Live preview result produced by {@link ParseInboxSmartFilterPreview}. */
export interface InboxSmartFilterPreviewResult {
  IsEmpty: boolean;
  IsValid: boolean;
  Tokens: ReadonlyArray<InboxSmartFilterPreviewToken>;
  SummaryText: string;
  HintMessage?: string;
}

/** One-click starter template metadata for Custom Views. */
export interface InboxViewSmartStarterTemplate {
  ID: string;
  ChipLabel: string;
  IconClass: string;
  Description: string;
}

/** Draft values populated when activating a starter template. */
export interface InboxViewStarterDraft {
  Name: string;
  Description: string;
  FilterMode: InboxViewFilterMode;
  SmartFilterPrompt: string;
  Logic: 'and' | 'or';
  Rules: InboxUserViewFilterRuleModel[];
  SortField: string;
  SortDir: 'asc' | 'desc';
}

/** Sidebar summary badge and caption computed for an existing custom view. */
export interface InboxCustomViewSummaryBadge {
  BadgeKind: 'smart' | 'rules' | 'both' | 'legacy';
  BadgeLabel: string;
  RuleCount: number;
  SummaryLine: string;
}

/** Canonical filterable fields matching server `INBOX_USER_VIEW_ALLOWED_FIELDS` 1:1. */
export const INBOX_VIEW_FILTER_FIELDS: ReadonlyArray<InboxViewFilterFieldDescriptor> = [
  {
    Value: 'NeedsReply',
    Label: 'Needs Reply',
    Kind: 'boolean',
    DefaultValue: true,
  },
  {
    Value: 'TriagePriority',
    Label: 'Priority',
    Kind: 'enum',
    EnumOptions: [
      { Value: 'Urgent', Label: 'Urgent' },
      { Value: 'High', Label: 'High' },
      { Value: 'Normal', Label: 'Normal' },
      { Value: 'Low', Label: 'Low' },
    ],
    DefaultValue: 'Urgent',
  },
  {
    Value: 'Status',
    Label: 'Status',
    Kind: 'enum',
    EnumOptions: [
      { Value: 'Open', Label: 'Open' },
      { Value: 'Snoozed', Label: 'Snoozed' },
      { Value: 'Archived', Label: 'Archived' },
      { Value: 'Trash', Label: 'Trash' },
    ],
    DefaultValue: 'Open',
  },
  {
    Value: 'IsRead',
    Label: 'Read',
    Kind: 'boolean',
    DefaultValue: false,
  },
  {
    Value: 'IsStarred',
    Label: 'Starred',
    Kind: 'boolean',
    DefaultValue: true,
  },
  {
    Value: 'IsExternalAudience',
    Label: 'External Audience',
    Kind: 'boolean',
    DefaultValue: true,
  },
  {
    Value: 'IsArchived',
    Label: 'Archived',
    Kind: 'boolean',
    DefaultValue: false,
  },
  {
    Value: 'Subject',
    Label: 'Subject',
    Kind: 'string',
    Placeholder: 'e.g., Renewal, Invoice, Q4 Plan',
    DefaultValue: '',
  },
  {
    Value: 'Snippet',
    Label: 'Message Preview',
    Kind: 'string',
    Placeholder: 'e.g., action required, follow up',
    DefaultValue: '',
  },
  {
    Value: 'TriageCategory',
    Label: 'Category',
    Kind: 'string',
    Placeholder: 'e.g., Leadership, Billing, Customer',
    DefaultValue: '',
  },
  {
    Value: 'PromotionState',
    Label: 'Record Link State',
    Kind: 'enum',
    EnumOptions: [
      { Value: 'None', Label: 'None' },
      { Value: 'Private Link', Label: 'Private Link' },
      { Value: 'Shared Snapshot', Label: 'Shared Snapshot' },
    ],
    DefaultValue: 'Private Link',
  },
  {
    Value: 'UnreadCount',
    Label: 'Unread Count',
    Kind: 'number',
    Placeholder: 'e.g., 1',
    DefaultValue: 1,
  },
  {
    Value: 'MessageCount',
    Label: 'Message Count',
    Kind: 'number',
    Placeholder: 'e.g., 3',
    DefaultValue: 2,
  },
  {
    Value: 'LastMessageAt',
    Label: 'Last Activity',
    Kind: 'date',
    Placeholder: 'YYYY-MM-DD',
    DefaultValue: '',
  },
  {
    Value: '__mj_CreatedAt',
    Label: 'Created Date',
    Kind: 'date',
    Placeholder: 'YYYY-MM-DD',
    DefaultValue: '',
  },
];

/** Canonical sortable fields matching server `INBOX_USER_VIEW_ALLOWED_FIELDS`. */
export const INBOX_VIEW_SORT_FIELDS: ReadonlyArray<InboxViewSortFieldDescriptor> = [
  { Value: 'LastMessageAt', Label: 'Last Activity', Kind: 'date' },
  { Value: 'TriagePriority', Label: 'Priority', Kind: 'text' },
  { Value: 'Subject', Label: 'Subject', Kind: 'text' },
  { Value: '__mj_CreatedAt', Label: 'Created Date', Kind: 'date' },
  { Value: 'UnreadCount', Label: 'Unread Count', Kind: 'number' },
  { Value: 'MessageCount', Label: 'Message Count', Kind: 'number' },
];

/** Curated 1-click Smart Starter templates (100% dynamic, honest, and server-valid). */
export const INBOX_VIEW_SMART_STARTERS: ReadonlyArray<InboxViewSmartStarterTemplate> = [
  {
    ID: 'needs-my-reply',
    ChipLabel: 'Needs my reply',
    IconClass: 'fa-solid fa-reply',
    Description: 'Open threads waiting on your response',
  },
  {
    ID: 'urgent-external',
    ChipLabel: 'Urgent external threads',
    IconClass: 'fa-solid fa-bolt',
    Description: 'Urgent conversations with external participants',
  },
  {
    ID: 'unread-priority',
    ChipLabel: 'Unread high priority',
    IconClass: 'fa-solid fa-envelope-open-text',
    Description: 'Unread urgent or high-priority open threads',
  },
  {
    ID: 'subject-keywords',
    ChipLabel: 'Subject keyword watch',
    IconClass: 'fa-solid fa-magnifying-glass',
    Description: 'Unread renewal or contract threads',
  },
];

const FIELD_ALIASES: ReadonlyMap<string, string> = new Map([
  ['createdat', '__mj_CreatedAt'],
  ['__mj_createdat', '__mj_CreatedAt'],
]);

const OPERATORS_BY_FIELD_KIND: Readonly<Record<InboxViewFilterFieldKind, ReadonlyArray<{ Value: InboxUserViewFilterOperator; Label: string }>>> = {
  boolean: [
    { Value: 'eq', Label: 'is' },
    { Value: 'neq', Label: 'is not' },
  ],
  enum: [
    { Value: 'eq', Label: 'is' },
    { Value: 'neq', Label: 'is not' },
  ],
  string: [
    { Value: 'eq', Label: 'equals' },
    { Value: 'neq', Label: 'does not equal' },
    { Value: 'contains', Label: 'contains' },
    { Value: 'startswith', Label: 'starts with' },
  ],
  number: [
    { Value: 'eq', Label: 'equals' },
    { Value: 'neq', Label: 'does not equal' },
    { Value: 'gt', Label: 'greater than' },
    { Value: 'lt', Label: 'less than' },
  ],
  date: [
    { Value: 'gt', Label: 'on or after (UTC)' },
    { Value: 'lt', Label: 'before (UTC)' },
  ],
};

const LEGACY_DATE_OPERATORS: ReadonlyArray<{ Value: InboxUserViewFilterOperator; Label: string }> = [
  { Value: 'eq', Label: 'equals (exact timestamp)' },
  { Value: 'neq', Label: 'does not equal (exact timestamp)' },
];

/** Look up field metadata by canonical or alias field name (case-insensitive). */
export function GetInboxViewFilterFieldMeta(rawField: string): InboxViewFilterFieldDescriptor | null {
  const canonical = ResolveCanonicalInboxViewField(rawField);
  if (!canonical) return null;
  return INBOX_VIEW_FILTER_FIELDS.find((f) => f.Value === canonical) ?? null;
}

/** Resolve any server-accepted field name or alias to its canonical column name. */
export function ResolveCanonicalInboxViewField(rawField: string): string | null {
  const lower = rawField.trim().toLowerCase();
  if (!lower) return null;
  const alias = FIELD_ALIASES.get(lower);
  if (alias) return alias;
  const found = INBOX_VIEW_FILTER_FIELDS.find((f) => f.Value.toLowerCase() === lower);
  return found ? found.Value : null;
}

/**
 * Return the UI operators offered for a filter field.
 * Date fields expose `gt` ("on or after") and `lt` ("before") by default so calendar-date inputs
 * never compile to midnight-only exact timestamp equality; when editing an already-saved rule
 * carrying `eq` or `neq` on a date field, pass `currentOperator` to preserve it without data loss.
 */
export function GetAllowedInboxViewOperators(
  fieldName: string,
  currentOperator?: InboxUserViewFilterOperator,
): ReadonlyArray<{ Value: InboxUserViewFilterOperator; Label: string }> {
  const meta = GetInboxViewFilterFieldMeta(fieldName);
  const kind = meta?.Kind ?? 'string';
  const base = OPERATORS_BY_FIELD_KIND[kind];
  if (kind === 'date' && currentOperator && (currentOperator === 'eq' || currentOperator === 'neq')) {
    const legacy = LEGACY_DATE_OPERATORS.find((op) => op.Value === currentOperator);
    return legacy ? [...base, legacy] : base;
  }
  return base;
}

/** Check whether an operator is accepted by the server compiler for a given field (for loading saved views). */
export function IsServerAllowedInboxViewOperator(
  fieldName: string,
  operator: InboxUserViewFilterOperator,
): boolean {
  const meta = GetInboxViewFilterFieldMeta(fieldName);
  const kind = meta?.Kind ?? 'string';
  if (OPERATORS_BY_FIELD_KIND[kind].some((op) => op.Value === operator)) {
    return true;
  }
  return kind === 'date' && (operator === 'eq' || operator === 'neq');
}

/** Return context-appropriate labels for the sort direction segmented toggle. */
export function GetInboxViewSortDirectionLabels(sortField: string): InboxViewSortDirectionLabels {
  const sortMeta = INBOX_VIEW_SORT_FIELDS.find((f) => f.Value.toLowerCase() === sortField.toLowerCase());
  if (sortMeta) {
    switch (sortMeta.Kind) {
      case 'date':
        return { DescLabel: 'Newest first', AscLabel: 'Oldest first' };
      case 'text':
        return { DescLabel: 'Z → A', AscLabel: 'A → Z' };
      case 'rank':
      case 'number':
        return { DescLabel: 'High → Low', AscLabel: 'Low → High' };
    }
  }
  const filterMeta = GetInboxViewFilterFieldMeta(sortField);
  switch (filterMeta?.Kind) {
    case 'date':
      return { DescLabel: 'Newest first', AscLabel: 'Oldest first' };
    case 'number':
      return { DescLabel: 'High → Low', AscLabel: 'Low → High' };
    case 'boolean':
      return { DescLabel: 'Yes first', AscLabel: 'No first' };
    default:
      return { DescLabel: 'Z → A', AscLabel: 'A → Z' };
  }
}

/** Normalize a boolean-like rule value (`true`, `'true'`, `1`, `'1'`) to a strict boolean. */
export function ParseInboxViewBooleanValue(value: string | number | boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const norm = value.trim().toLowerCase();
  return norm === 'true' || norm === '1' || norm === 'yes';
}

/** Coerce or reset a filter rule value cleanly when switching to a different field. */
export function CoerceInboxViewRuleValue(
  nextField: string,
  currentValue: string | number | boolean,
  previousField?: string,
  todayIso?: string,
): string | number | boolean {
  const nextMeta = GetInboxViewFilterFieldMeta(nextField);
  if (!nextMeta) return String(currentValue ?? '');

  const prevMeta = previousField ? GetInboxViewFilterFieldMeta(previousField) : null;
  const sameKind = prevMeta !== null && prevMeta.Kind === nextMeta.Kind;

  if (nextMeta.Kind === 'boolean') {
    return sameKind ? ParseInboxViewBooleanValue(currentValue) : Boolean(nextMeta.DefaultValue);
  }
  if (nextMeta.Kind === 'enum') {
    const str = String(currentValue ?? '').trim();
    const matched = nextMeta.EnumOptions?.find((opt) => opt.Value.toLowerCase() === str.toLowerCase());
    return matched ? matched.Value : nextMeta.DefaultValue;
  }
  if (nextMeta.Kind === 'date') {
    const str = String(currentValue ?? '').trim();
    if (sameKind && str && !Number.isNaN(Date.parse(str))) {
      return str;
    }
    return todayIso ?? formatLocalIsoDate(new Date());
  }
  if (nextMeta.Kind === 'number') {
    if (sameKind && String(currentValue ?? '').trim() !== '' && Number.isFinite(Number(currentValue))) {
      return Number(currentValue);
    }
    return nextMeta.DefaultValue;
  }
  return sameKind ? String(currentValue ?? '') : '';
}

/** Build a complete, dynamic, server-valid draft from one of the curated Smart Starter templates. */
export function BuildInboxViewStarterDraft(starterID: string): InboxViewStarterDraft | null {
  switch (starterID) {
    case 'needs-my-reply':
      return {
        Name: 'Needs My Reply',
        Description: 'Open threads waiting for your response',
        FilterMode: 'smart',
        SmartFilterPrompt: 'open threads that need reply',
        Logic: 'and',
        Rules: [],
        SortField: 'LastMessageAt',
        SortDir: 'desc',
      };
    case 'urgent-external':
      return {
        Name: 'Urgent External',
        Description: 'Urgent conversations with external participants',
        FilterMode: 'smart',
        SmartFilterPrompt: 'urgent external threads that are open',
        Logic: 'and',
        Rules: [],
        SortField: 'LastMessageAt',
        SortDir: 'desc',
      };
    case 'unread-priority':
      return {
        Name: 'Unread High Priority',
        Description: 'Unread urgent or high-priority open threads',
        FilterMode: 'smart',
        SmartFilterPrompt: 'unread open and (urgent or high)',
        Logic: 'and',
        Rules: [],
        SortField: 'LastMessageAt',
        SortDir: 'desc',
      };
    case 'subject-keywords':
      return {
        Name: 'Subject Keyword Watch',
        Description: 'Unread renewal or contract threads',
        FilterMode: 'smart',
        SmartFilterPrompt: 'unread and (subject contains "renewal" or subject contains "contract")',
        Logic: 'and',
        Rules: [],
        SortField: 'LastMessageAt',
        SortDir: 'desc',
      };
    default:
      return null;
  }
}

function stripDuplicateCopySuffix(trimmed: string): string {
  if (!trimmed.endsWith(')')) return trimmed;
  const openIdx = trimmed.lastIndexOf('(');
  if (openIdx <= 0) return trimmed;
  const inside = trimmed.slice(openIdx + 1, -1);
  if (inside.slice(0, 4).toLowerCase() !== 'copy') return trimmed;
  const suffixPart = inside.slice(4);
  if (suffixPart.length > 0) {
    const numStr = suffixPart.trimStart();
    if (numStr.length === suffixPart.length || !/^\d+$/.test(numStr)) return trimmed;
  }
  const beforeParen = trimmed.slice(0, openIdx);
  const stripped = beforeParen.trimEnd();
  return stripped.length < beforeParen.length && stripped.length > 0 ? stripped : trimmed;
}

/** Generate a non-colliding duplicate view name (`Name (Copy)`, `Name (Copy 2)`, ...). */
export function BuildDuplicateInboxViewName(
  sourceName: string,
  existingNames: ReadonlyArray<string>,
): string {
  const trimmed = sourceName.trim() || 'Custom View';
  const base = stripDuplicateCopySuffix(trimmed);
  const taken = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  const firstCandidate = `${base} (Copy)`;
  if (!taken.has(firstCandidate.toLowerCase())) {
    return firstCandidate;
  }
  let suffix = 2;
  while (taken.has(`${base} (Copy ${suffix})`.toLowerCase())) {
    suffix++;
  }
  return `${base} (Copy ${suffix})`;
}

/** Produce a compact sidebar badge and caption for an existing custom view. */
export function DescribeInboxCustomView(view: InboxUserViewModel): InboxCustomViewSummaryBadge {
  const ruleCount = countStructuredFilterRules(view.FilterStateJSON);
  const hasSmart = Boolean(view.SmartFilterEnabled && view.SmartFilterPrompt?.trim());
  const isLegacy = Boolean(view.HasUnstructuredWhereClause);

  let badgeKind: InboxCustomViewSummaryBadge['BadgeKind'];
  let badgeLabel: string;
  if (hasSmart && ruleCount > 0) {
    badgeKind = 'both';
    badgeLabel = 'Smart + Rules';
  } else if (hasSmart) {
    badgeKind = 'smart';
    badgeLabel = 'Smart';
  } else if (isLegacy && ruleCount === 0) {
    badgeKind = 'legacy';
    badgeLabel = 'Custom SQL';
  } else {
    badgeKind = 'rules';
    badgeLabel = ruleCount === 1 ? '1 Rule' : `${ruleCount} Rules`;
  }

  let summaryLine = (view.Description ?? '').trim();
  if (!summaryLine && hasSmart && view.SmartFilterPrompt) {
    summaryLine = view.SmartFilterPrompt.trim();
  } else if (!summaryLine && ruleCount > 0) {
    summaryLine = ruleCount === 1 ? '1 structured filter rule' : `${ruleCount} structured filter rules`;
  } else if (!summaryLine && isLegacy) {
    summaryLine = 'Saved custom filter';
  }

  return {
    BadgeKind: badgeKind,
    BadgeLabel: badgeLabel,
    RuleCount: ruleCount,
    SummaryLine: summaryLine,
  };
}

interface ParsedSmartTermSpec {
  FieldLabel: string;
  OperatorLabel: string;
  ValueLabel: string;
  NegatedValueLabel?: string;
  NegatedOperatorLabel?: string;
}

const SMART_FILLER_RE =
  /^(?:show|only|all|my|the|in|inbox|threads?|messages?|emails?|that|which|are|is|with|have|has|still)\b/i;

const SMART_NOT_RE =
  /^(?:does\s+not|doesn'?t|do\s+not|don'?t|is\s+not|isn'?t|are\s+not|aren'?t|not|non-|no|without|exclude|excluding|except)\b/i;

const SMART_HINT_TEXT =
  'Try keywords like urgent, high, unread, needs reply, starred, external, internal, open, snoozed, archived, or subject contains "keyword".';

/**
 * Parse a Smart Filter prompt into live preview tokens and a human-readable explanation,
 * mirroring the server `CompileInboxSmartFilterPrompt` grammar so users see instant feedback.
 */
export function ParseInboxSmartFilterPreview(rawPrompt: string | null | undefined): InboxSmartFilterPreviewResult {
  const trimmed = (rawPrompt ?? '').trim();
  if (!trimmed) {
    return { IsEmpty: true, IsValid: true, Tokens: [], SummaryText: '' };
  }

  const extracted = extractQuotedSmartLiterals(trimmed);
  if (extracted.Error) {
    return {
      IsEmpty: false,
      IsValid: false,
      Tokens: [],
      SummaryText: '',
      HintMessage: `${extracted.Error} ${SMART_HINT_TEXT}`,
    };
  }

  const normalized = normalizeCommaClauses(extracted.Text);
  const tokenized = tokenizeSmartFilter(normalized, extracted.Literals);
  if (!tokenized.Ok) {
    return {
      IsEmpty: false,
      IsValid: false,
      Tokens: [],
      SummaryText: '',
      HintMessage: `${tokenized.Error} ${SMART_HINT_TEXT}`,
    };
  }

  const validated = validateAndFlattenSmartTokens(tokenized.Tokens);
  if (!validated.Ok) {
    return {
      IsEmpty: false,
      IsValid: false,
      Tokens: [],
      SummaryText: '',
      HintMessage: `${validated.Error} ${SMART_HINT_TEXT}`,
    };
  }

  return {
    IsEmpty: false,
    IsValid: true,
    Tokens: validated.PreviewTokens,
    SummaryText: formatSmartPreviewSummary(validated.PreviewTokens),
  };
}

function formatLocalIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function countStructuredFilterRules(filterStateJson: string | null | undefined): number {
  if (!filterStateJson || !filterStateJson.trim()) return 0;
  try {
    const parsed = JSON.parse(filterStateJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 0;
    const rawFilters = Array.isArray(parsed['filters'])
      ? (parsed['filters'] as unknown[])
      : Array.isArray(parsed['Filters'])
        ? (parsed['Filters'] as unknown[])
        : [];
    let count = 0;
    for (const item of rawFilters) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const f = item as Record<string, unknown>;
      const rawField =
        typeof f['field'] === 'string'
          ? f['field']
          : typeof f['Field'] === 'string'
            ? f['Field']
            : '';
      if (rawField.trim().toLowerCase() === 'deletionstate') continue;
      count++;
    }
    return count;
  } catch {
    return 0;
  }
}

function extractQuotedSmartLiterals(
  rawPrompt: string,
): { Text: string; Literals: string[]; Error?: string } {
  const literals: string[] = [];
  let inQuote: string | null = null;
  let current = '';
  let out = '';
  for (let i = 0; i < rawPrompt.length; i++) {
    const ch = rawPrompt[i]!;
    const isContraction =
      ch === "'" &&
      i > 0 &&
      /[a-z0-9]/i.test(rawPrompt[i - 1]!) &&
      i + 1 < rawPrompt.length &&
      /[a-z0-9]/i.test(rawPrompt[i + 1]!);
    if (!inQuote && (ch === '"' || (ch === "'" && !isContraction))) {
      inQuote = ch;
      current = '';
    } else if (inQuote && ch === inQuote) {
      const idx = literals.length;
      literals.push(current);
      out += ` __Q${idx}__ `;
      inQuote = null;
    } else if (inQuote) {
      current += ch;
    } else {
      out += ch;
    }
  }
  if (inQuote) {
    return { Text: '', Literals: [], Error: 'Close the quoted text in your filter.' };
  }
  return { Text: out, Literals: literals };
}

function normalizeCommaClauses(text: string): string {
  return text
    .trim()
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .reduce((acc, part) => {
      if (!acc) return part;
      return /^(?:and|or)\b/i.test(part) ? `${acc} ${part}` : `${acc} and ${part}`;
    }, '');
}

type RawSmartToken =
  | { Kind: 'LPAREN' | 'RPAREN' | 'AND' | 'OR' | 'NOT' }
  | { Kind: 'TERM'; Spec: ParsedSmartTermSpec };

const STATIC_SMART_TERM_MATCHERS: ReadonlyArray<{ Re: RegExp; Spec: ParsedSmartTermSpec }> = [
  {
    Re: /^(?:no\s+reply\s+needed|does\s+not\s+need\s+reply|doesn'?t\s+need\s+reply|not\s+needing\s+reply|no\s+action\s+needed)\b/i,
    Spec: { FieldLabel: 'Needs Reply', OperatorLabel: 'is', ValueLabel: 'No', NegatedValueLabel: 'Yes' },
  },
  {
    Re: /^(?:needs?\s+reply|awaiting\s+reply)\b/i,
    Spec: { FieldLabel: 'Needs Reply', OperatorLabel: 'is', ValueLabel: 'Yes', NegatedValueLabel: 'No' },
  },
  {
    Re: /^urgent(?:\s+priority)?\b/i,
    Spec: { FieldLabel: 'Priority', OperatorLabel: 'is', NegatedOperatorLabel: 'is not', ValueLabel: 'Urgent' },
  },
  {
    Re: /^high(?:\s+priority)?\b/i,
    Spec: { FieldLabel: 'Priority', OperatorLabel: 'is', NegatedOperatorLabel: 'is not', ValueLabel: 'High' },
  },
  {
    Re: /^normal(?:\s+priority)?\b/i,
    Spec: { FieldLabel: 'Priority', OperatorLabel: 'is', NegatedOperatorLabel: 'is not', ValueLabel: 'Normal' },
  },
  {
    Re: /^low(?:\s+priority)?\b/i,
    Spec: { FieldLabel: 'Priority', OperatorLabel: 'is', NegatedOperatorLabel: 'is not', ValueLabel: 'Low' },
  },
  {
    Re: /^unread\b/i,
    Spec: { FieldLabel: 'Read', OperatorLabel: 'is', ValueLabel: 'No', NegatedValueLabel: 'Yes' },
  },
  {
    Re: /^read\b/i,
    Spec: { FieldLabel: 'Read', OperatorLabel: 'is', ValueLabel: 'Yes', NegatedValueLabel: 'No' },
  },
  {
    Re: /^(?:starred|flagged)\b/i,
    Spec: { FieldLabel: 'Starred', OperatorLabel: 'is', ValueLabel: 'Yes', NegatedValueLabel: 'No' },
  },
  {
    Re: /^archived\b/i,
    Spec: { FieldLabel: 'Archived', OperatorLabel: 'is', ValueLabel: 'Yes', NegatedValueLabel: 'No' },
  },
  {
    Re: /^snoozed\b/i,
    Spec: { FieldLabel: 'Status', OperatorLabel: 'is', NegatedOperatorLabel: 'is not', ValueLabel: 'Snoozed' },
  },
  {
    Re: /^open\b/i,
    Spec: { FieldLabel: 'Status', OperatorLabel: 'is', NegatedOperatorLabel: 'is not', ValueLabel: 'Open' },
  },
  {
    Re: /^external\b/i,
    Spec: { FieldLabel: 'External Audience', OperatorLabel: 'is', ValueLabel: 'Yes', NegatedValueLabel: 'No' },
  },
  {
    Re: /^internal\b/i,
    Spec: { FieldLabel: 'External Audience', OperatorLabel: 'is', ValueLabel: 'No', NegatedValueLabel: 'Yes' },
  },
];

function matchSmartTerm(
  cursor: string,
  literals: ReadonlyArray<string>,
): { MatchedLength: number; Spec: ParsedSmartTermSpec } | null {
  const resolveQuote = (ph: string): string => {
    const m = /^__Q(\d+)__$/.exec(ph.trim());
    return m ? (literals[Number(m[1])] ?? '') : ph.trim();
  };

  const subjectMatch = /^subject\s+(?:contains|includes|has|matching|like)\s+(__Q\d+__|[A-Za-z0-9._-]+)\b/i.exec(
    cursor,
  );
  if (subjectMatch) {
    const val = resolveQuote(subjectMatch[1]!).trim();
    if (!val) return null;
    return {
      MatchedLength: subjectMatch[0].length,
      Spec: {
        FieldLabel: 'Subject',
        OperatorLabel: 'contains',
        NegatedOperatorLabel: 'does not contain',
        ValueLabel: `"${val}"`,
      },
    };
  }

  for (const item of STATIC_SMART_TERM_MATCHERS) {
    const m = item.Re.exec(cursor);
    if (m) {
      return { MatchedLength: m[0].length, Spec: item.Spec };
    }
  }
  return null;
}

function tokenizeSmartFilter(
  initialCursor: string,
  literals: ReadonlyArray<string>,
): { Ok: true; Tokens: RawSmartToken[] } | { Ok: false; Error: string } {
  const tokens: RawSmartToken[] = [];
  let cursor = initialCursor;

  while (cursor.length > 0) {
    if (cursor.startsWith('(')) {
      tokens.push({ Kind: 'LPAREN' });
      cursor = cursor.slice(1).trim();
      continue;
    }
    if (cursor.startsWith(')')) {
      tokens.push({ Kind: 'RPAREN' });
      cursor = cursor.slice(1).trim();
      continue;
    }
    const term = matchSmartTerm(cursor, literals);
    if (term) {
      tokens.push({ Kind: 'TERM', Spec: term.Spec });
      cursor = cursor.slice(term.MatchedLength).trim();
      continue;
    }
    const andM = /^and\b/i.exec(cursor);
    if (andM) {
      tokens.push({ Kind: 'AND' });
      cursor = cursor.slice(andM[0].length).trim();
      continue;
    }
    const orM = /^or\b/i.exec(cursor);
    if (orM) {
      tokens.push({ Kind: 'OR' });
      cursor = cursor.slice(orM[0].length).trim();
      continue;
    }
    const notM = SMART_NOT_RE.exec(cursor);
    if (notM) {
      tokens.push({ Kind: 'NOT' });
      cursor = cursor.slice(notM[0].length).trim();
      continue;
    }
    const fillerM = SMART_FILLER_RE.exec(cursor);
    if (fillerM) {
      cursor = cursor.slice(fillerM[0].length).trim();
      continue;
    }
    const badTok = cursor.split(/\s+/)[0] ?? cursor;
    return { Ok: false, Error: `Unrecognized term "${badTok}".` };
  }

  if (tokens.length === 0) {
    return { Ok: false, Error: 'Add at least one filter condition.' };
  }
  return { Ok: true, Tokens: tokens };
}

function validateAndFlattenSmartTokens(
  tokens: ReadonlyArray<RawSmartToken>,
): { Ok: true; PreviewTokens: InboxSmartFilterPreviewToken[] } | { Ok: false; Error: string } {
  let pos = 0;
  let error: string | null = null;
  const out: InboxSmartFilterPreviewToken[] = [];

  const parsePrimary = (negated: boolean): boolean => {
    const tok = tokens[pos];
    if (!tok) {
      error = 'Expression ends unexpectedly.';
      return false;
    }
    if (tok.Kind === 'LPAREN') {
      pos++;
      if (negated) out.push({ Kind: 'operator', Text: 'NOT' });
      out.push({ Kind: 'operator', Text: '(' });
      if (!parseOr()) return false;
      if (tokens[pos]?.Kind !== 'RPAREN') {
        error = 'Missing closing parenthesis ")".';
        return false;
      }
      pos++;
      out.push({ Kind: 'operator', Text: ')' });
      return true;
    }
    if (tok.Kind === 'TERM') {
      pos++;
      const spec = tok.Spec;
      if (negated) {
        out.push({
          Kind: 'predicate',
          FieldLabel: spec.FieldLabel,
          OperatorLabel: spec.NegatedOperatorLabel ?? spec.OperatorLabel,
          ValueLabel: spec.NegatedValueLabel ?? spec.ValueLabel,
          Negated: true,
        });
      } else {
        out.push({
          Kind: 'predicate',
          FieldLabel: spec.FieldLabel,
          OperatorLabel: spec.OperatorLabel,
          ValueLabel: spec.ValueLabel,
        });
      }
      return true;
    }
    error = `Unexpected "${tok.Kind.toLowerCase()}" in expression.`;
    return false;
  };

  const parseUnary = (): boolean => {
    let negated = false;
    while (tokens[pos]?.Kind === 'NOT') {
      negated = !negated;
      pos++;
    }
    return parsePrimary(negated);
  };

  const parseAnd = (): boolean => {
    if (!parseUnary()) return false;
    while (pos < tokens.length) {
      const next = tokens[pos]!;
      if (next.Kind === 'AND') {
        pos++;
        out.push({ Kind: 'operator', Text: 'AND' });
        if (!parseUnary()) return false;
      } else if (next.Kind === 'TERM' || next.Kind === 'NOT' || next.Kind === 'LPAREN') {
        out.push({ Kind: 'operator', Text: 'AND' });
        if (!parseUnary()) return false;
      } else {
        break;
      }
    }
    return true;
  };

  const parseOr = (): boolean => {
    if (!parseAnd()) return false;
    while (pos < tokens.length && tokens[pos]?.Kind === 'OR') {
      pos++;
      out.push({ Kind: 'operator', Text: 'OR' });
      if (!parseAnd()) return false;
    }
    return true;
  };

  const ok = parseOr();
  if (!ok || error || pos < tokens.length) {
    return { Ok: false, Error: error ?? 'Check your filter expression syntax.' };
  }
  return { Ok: true, PreviewTokens: out };
}

function formatSmartPreviewSummary(tokens: ReadonlyArray<InboxSmartFilterPreviewToken>): string {
  let result = '';
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    const text =
      tok.Kind === 'operator'
        ? tok.Text
        : `${tok.FieldLabel} ${tok.OperatorLabel} ${tok.ValueLabel}`;
    const prev = i > 0 ? tokens[i - 1]! : null;
    const needSpace =
      i > 0 &&
      text !== ')' &&
      !(prev?.Kind === 'operator' && prev.Text === '(');
    result += needSpace ? ` ${text}` : text;
  }
  return result;
}
