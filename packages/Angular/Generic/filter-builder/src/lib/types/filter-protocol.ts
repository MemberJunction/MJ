/**
 * Internal pure L1A filter JSON protocol types & helper utilities for `@memberjunction/ng-filter-builder`.
 * Zero `@memberjunction/core` and zero `@memberjunction/global` runtime dependencies.
 *
 * The JSON wire format matches MemberJunction's portable `CompositeFilterDescriptor` contract
 * structurally so consumers using `@memberjunction/core` pass descriptors with zero conversion.
 */

export type FilterOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'doesnotcontain'
  | 'startswith'
  | 'endswith'
  | 'isnull'
  | 'isnotnull'
  | 'isempty'
  | 'isnotempty'
  | 'in'
  | 'notin'
  | 'between';

export type FilterLogic = 'and' | 'or';
export type RelatedFilterQuantifier = 'any' | 'none';

export type RelatedFilterReference =
  | {
      kind: 'reverse'; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
      relatedEntity: string; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
      joinField: string; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
      entityKeyField?: string; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
    }
  | {
      kind: 'forward'; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
      field: string; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
      relatedEntity?: string; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
    }
  | {
      kind: 'polymorphic'; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
      relatedEntity: string; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
      recordIdField: string; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
    };

export interface RelatedFilterDescriptor {
  related: RelatedFilterReference; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
  quantifier: RelatedFilterQuantifier; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
  where: CompositeFilterDescriptor; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
}

export interface ListFilterReference {
  listId: string; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
}

export interface ListFilterDescriptor {
  list: ListFilterReference; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
  quantifier: RelatedFilterQuantifier; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
}

export type RelativeDateDirection = 'last' | 'next';
export type RelativeDateUnit = 'days';

export interface RelativeDateValue {
  relative: RelativeDateDirection; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
  amount: number; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
  unit: RelativeDateUnit; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
}

/** Upper bound on rolling-date day windows (~10 years) matching the MJ filter protocol. */
export const MAX_RELATIVE_DATE_DAYS = 3650;

export interface FilterDescriptor {
  field: string; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
  operator: FilterOperator; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
  value: unknown; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
}

export type FilterNode =
  | FilterDescriptor
  | CompositeFilterDescriptor
  | RelatedFilterDescriptor
  | ListFilterDescriptor;

export interface CompositeFilterDescriptor {
  logic: FilterLogic; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
  filters: FilterNode[]; // case-violation-ok-legacy-back-compat: persisted FilterState JSON key
}

export function IsCompositeFilter(
  filter: FilterNode | null | undefined,
): filter is CompositeFilterDescriptor {
  return filter != null && typeof filter === 'object' && 'logic' in filter && 'filters' in filter;
}

export function IsSimpleFilter(
  filter: FilterNode | null | undefined,
): filter is FilterDescriptor {
  return filter != null && typeof filter === 'object' && 'field' in filter && 'operator' in filter;
}

export function IsRelatedFilter(
  filter: FilterNode | null | undefined,
): filter is RelatedFilterDescriptor {
  return (
    filter != null &&
    typeof filter === 'object' &&
    'related' in filter &&
    'quantifier' in filter &&
    'where' in filter
  );
}

export function IsListFilter(
  filter: FilterNode | null | undefined,
): filter is ListFilterDescriptor {
  return (
    filter != null &&
    typeof filter === 'object' &&
    'list' in filter &&
    'quantifier' in filter &&
    !('where' in filter)
  );
}

export function IsRelativeDateValue(value: unknown): value is RelativeDateValue {
  if (value == null || typeof value !== 'object' || value instanceof Date || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    (candidate['relative'] === 'last' || candidate['relative'] === 'next') &&
    typeof candidate['amount'] === 'number' &&
    Number.isInteger(candidate['amount']) &&
    candidate['amount'] >= 1 &&
    candidate['amount'] <= MAX_RELATIVE_DATE_DAYS &&
    candidate['unit'] === 'days'
  );
}

export function GetLocalTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function ResolveRelativeDateValue(
  value: RelativeDateValue,
  now: Date = new Date(),
  timeZone?: string,
): Date {
  const offset = value.relative === 'last' ? -value.amount : value.amount;
  if (!timeZone || timeZone === 'UTC') {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset));
  }
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const y = Number(parts.find((p) => p.type === 'year')?.value ?? now.getUTCFullYear());
    const m = Number(parts.find((p) => p.type === 'month')?.value ?? now.getUTCMonth() + 1);
    const d = Number(parts.find((p) => p.type === 'day')?.value ?? now.getUTCDate());
    return new Date(Date.UTC(y, m - 1, d + offset));
  } catch {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset));
  }
}

export function ParseFilterField(field: string): { Source: string | null; Name: string } {
  const raw = (field ?? '').trim();
  const dot = raw.indexOf('.');
  if (dot <= 0 || dot === raw.length - 1) {
    return { Source: null, Name: raw };
  }
  return { Source: raw.slice(0, dot), Name: raw.slice(dot + 1) };
}

export function FormatFilterField(source: string, name: string): string {
  return `${source}.${name}`;
}

const OPERATOR_LABELS: Record<FilterOperator, string> = {
  eq: 'equals',
  neq: 'does not equal',
  gt: 'is greater than',
  gte: 'is greater than or equal to',
  lt: 'is less than',
  lte: 'is less than or equal to',
  contains: 'contains',
  doesnotcontain: 'does not contain',
  startswith: 'starts with',
  endswith: 'ends with',
  isnull: 'is empty',
  isnotnull: 'is not empty',
  isempty: 'is empty',
  isnotempty: 'is not empty',
  in: 'is one of',
  notin: 'is not one of',
  between: 'is between',
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatSummaryValue(value: unknown): string {
  if (IsRelativeDateValue(value)) {
    const unit = value.amount === 1 ? 'day' : 'days';
    return value.relative === 'last' ? `${value.amount} ${unit} ago` : `${value.amount} ${unit} from now`;
  }
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return `"${escapeHtml(value)}"`;
  if (Array.isArray(value)) return `[${value.map(formatSummaryValue).join(', ')}]`;
  return escapeHtml(String(value));
}

function resolveFieldLabel(
  rawField: string,
  fields: ReadonlyArray<{ Name: string; DisplayName: string }>,
  sourceLabels: Readonly<Record<string, string>>,
): string {
  const match = fields.find((f) => f.Name === rawField);
  const parsed = ParseFilterField(rawField);
  const fieldName = match?.DisplayName || parsed.Name || rawField;
  if (parsed.Source && sourceLabels[parsed.Source]) {
    return `${sourceLabels[parsed.Source]} · ${fieldName}`;
  }
  return fieldName;
}

export function BuildFilterSummaryHtml(
  filter: CompositeFilterDescriptor,
  options: {
    Fields?: ReadonlyArray<{ Name: string; DisplayName: string }>;
    SourceLabels?: Readonly<Record<string, string>>;
    ListLabels?: Readonly<Record<string, string>>;
  },
  depth: number = 0,
): string {
  const fields = options.Fields ?? [];
  const sourceLabels = options.SourceLabels ?? {};
  const listLabels = options.ListLabels ?? {};
  const indent = '  '.repeat(depth);
  const parts: string[] = [];

  for (const item of filter.filters || []) {
    if (IsCompositeFilter(item)) {
      const inner = BuildFilterSummaryHtml(item, options, depth + 1);
      if (inner) {
        parts.push(
          `<span style="color:var(--mj-text-muted)">(</span>\n${inner}\n${indent}<span style="color:var(--mj-text-muted)">)</span>`,
        );
      }
    } else if (IsRelatedFilter(item)) {
      const prefix = item.quantifier === 'none' ? 'Has no' : 'Has any';
      const ref = item.related;
      const target = ref.kind === 'forward' ? ref.relatedEntity || ref.field : ref.relatedEntity;
      const label = sourceLabels[target] || target;
      const inner = BuildFilterSummaryHtml(item.where, options, depth + 1);
      const head = `<span style="color:var(--mj-brand-primary)">${prefix}</span> <span>${escapeHtml(label)}</span>`;
      parts.push(
        inner
          ? `${head} <span style="color:var(--mj-brand-primary)">where</span> (\n${inner}\n${indent})`
          : head,
      );
    } else if (IsListFilter(item)) {
      const verb = item.quantifier === 'none' ? 'Is not in list' : 'Is in list';
      const listLabel = listLabels[item.list.listId] || item.list.listId;
      parts.push(
        `<span style="color:var(--mj-brand-primary)">${verb}</span> <span>"${escapeHtml(listLabel)}"</span>`,
      );
    } else if (IsSimpleFilter(item) && item.field) {
      const fieldLabel = resolveFieldLabel(item.field, fields, sourceLabels);
      const opLabel = OPERATOR_LABELS[item.operator] || item.operator;
      const isNullOp =
        item.operator === 'isnull' ||
        item.operator === 'isnotnull' ||
        item.operator === 'isempty' ||
        item.operator === 'isnotempty';
      const rhs = isNullOp ? '' : ` <span>${formatSummaryValue(item.value)}</span>`;
      parts.push(`<strong>${escapeHtml(fieldLabel)}</strong> <em>${escapeHtml(opLabel)}</em>${rhs}`);
    }
  }

  if (parts.length === 0) return '';
  const logicLabel = filter.logic === 'and' ? 'AND' : 'OR';
  const connector = `\n${indent}<span style="color:var(--mj-brand-primary);font-weight:600">${logicLabel}</span>\n${indent}`;
  return `${indent}${parts.join(connector)}`;
}
