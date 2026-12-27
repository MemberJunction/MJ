import {
  CompositeFilterSQLCompiler,
  EntityFieldInfo,
  EntityFieldTSType,
  EntityInfo,
  IsCompositeFilter,
  IsRelativeDateValue,
  IsSimpleFilter,
  ResolveRelativeDateValue,
  type CompositeFilterDescriptor,
  type FilterDescriptor,
  type FilterOperator,
  type RelativeDateValue,
} from '@memberjunction/core';
import type { AppliedFilter } from '@memberjunction/ng-ui-components';
import { FilterFieldInfo, GetOperatorInfo, OperatorRequiresValue } from '@memberjunction/ng-filter-builder';

const SUPPORTED_OPERATORS: ReadonlySet<string> = new Set<FilterOperator>([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'startswith',
  'endswith',
  'contains',
  'doesnotcontain',
  'isnull',
  'isnotnull',
  'isempty',
  'isnotempty',
  'in',
  'notin',
  'between',
]);

const LIKE_OPERATORS: ReadonlySet<string> = new Set(['startswith', 'endswith', 'contains', 'doesnotcontain']);

function resolveLocalTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/**
 * A copy of a user filter that is safe to compile: conditions on fields the entity does not have,
 * unknown operators, conditions still missing a value, unparseable dates, oversized `in` lists,
 * and relative-date values on non-date fields (or LIKE operators) are dropped; values for unquoted
 * (numeric) fields must be finite numbers; valid relative-date values on date fields are resolved
 * in the user's local time zone at query time. Returns `null` when nothing is left.
 *
 * String values stay raw: `CompositeFilterSQLCompiler.CompileLiteral` doubles quotes and escapes
 * LIKE wildcards itself, so escaping here would double them.
 */
export function SanitizeUserFilter(
  filter: CompositeFilterDescriptor | null | undefined,
  entity: EntityInfo,
  now?: Date,
  timeZone?: string
): CompositeFilterDescriptor | null {
  if (!filter?.filters?.length) return null;
  const tz = timeZone ?? resolveLocalTimeZone();
  const filters: (FilterDescriptor | CompositeFilterDescriptor)[] = [];
  for (const item of filter.filters) {
    if (IsCompositeFilter(item)) {
      const group = SanitizeUserFilter(item, entity, now, tz);
      if (group) filters.push(group);
    } else if (IsSimpleFilter(item)) {
      const rule = sanitizeRule(item, entity, now, tz);
      if (rule) filters.push(rule);
    }
  }
  return filters.length > 0 ? { logic: filter.logic === 'or' ? 'or' : 'and', filters } : null;
}

function sanitizeRule(
  rule: FilterDescriptor,
  entity: EntityInfo,
  now?: Date,
  timeZone?: string
): FilterDescriptor | null {
  if (!SUPPORTED_OPERATORS.has(rule.operator)) return null;
  const field = findField(entity, rule.field);
  if (!field) return null;
  if (!OperatorRequiresValue(rule.operator)) {
    return { field: field.Name, operator: rule.operator, value: null };
  }
  if (LIKE_OPERATORS.has(rule.operator) && IsRelativeDateValue(rule.value)) {
    return null;
  }
  if (rule.operator === 'between') {
    if (!Array.isArray(rule.value) || rule.value.length !== 2) return null;
    const low = sanitizeScalarValue(rule.value[0], field, now, timeZone);
    const high = sanitizeScalarValue(rule.value[1], field, now, timeZone);
    return low === null || high === null ? null : { field: field.Name, operator: rule.operator, value: [low, high] };
  }
  if (rule.operator === 'in' || rule.operator === 'notin') {
    if (!Array.isArray(rule.value)) return null;
    const values = rule.value
      .map(item => sanitizeScalarValue(item, field, now, timeZone))
      .filter((v): v is string | number | boolean => v !== null);
    if (values.length === 0 || values.length > CompositeFilterSQLCompiler.DefaultMaxInValues) {
      return null;
    }
    return { field: field.Name, operator: rule.operator, value: values };
  }
  const value = sanitizeScalarValue(rule.value, field, now, timeZone);
  return value === null ? null : { field: field.Name, operator: rule.operator, value };
}

function sanitizeScalarValue(
  value: unknown,
  field: EntityFieldInfo,
  now?: Date,
  timeZone?: string
): string | number | boolean | null {
  if (value === null || value === undefined || value === '') return null;
  if (field.TSType === EntityFieldTSType.Boolean) {
    if (typeof value === 'object') return null;
    return value === true || String(value).trim().toLowerCase() === 'true';
  }
  if (!field.NeedsQuotes) {
    if (typeof value === 'object' || typeof value === 'boolean') return null;
    const num = typeof value === 'number' ? value : Number(String(value).trim());
    return Number.isFinite(num) ? num : null;
  }
  if (IsRelativeDateValue(value)) {
    if (field.TSType !== EntityFieldTSType.Date) return null;
    try {
      return ResolveRelativeDateValue(value, now, timeZone).toISOString();
    } catch {
      return null;
    }
  }
  if (typeof value === 'object' && !(value instanceof Date)) {
    // Reject unrecognized object payloads rather than stringifying to "[object Object]".
    return null;
  }
  if (field.TSType === EntityFieldTSType.Date) {
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value.toISOString();
    }
    const text = String(value).trim();
    if (!text || Number.isNaN(Date.parse(text))) return null;
    return text;
  }
  return value instanceof Date ? value.toISOString() : String(value);
}

function findField(entity: EntityInfo, name: string | undefined): EntityFieldInfo | undefined {
  if (!name) return undefined;
  const lower = name.trim().toLowerCase();
  return entity.Fields.find(f => f.Name.toLowerCase() === lower);
}

/**
 * Compiles a user filter to a WHERE fragment with the shared composite-filter SQL compiler.
 * Returns `''` when the filter has no usable condition or cannot be compiled safely.
 */
export function BuildUserFilterWhereClause(
  filter: CompositeFilterDescriptor | null | undefined,
  entity: EntityInfo,
  now?: Date,
  timeZone?: string
): string {
  const safe = SanitizeUserFilter(filter, entity, now, timeZone);
  if (!safe) return '';
  try {
    return CompositeFilterSQLCompiler.CompileLiteral(safe, entity, {
      allowSourcePrefix: true,
      coerceNullBooleanToFalse: true,
    }).trim();
  } catch {
    return '';
  }
}

/**
 * Combines the host's filter with the user's, never replacing the host's: `(host) AND (user)`.
 */
export function ComposeExtraFilter(hostFilter: string | null | undefined, userFilter: string | null | undefined): string | undefined {
  const host = hostFilter?.trim();
  const user = userFilter?.trim();
  if (host && user) return `(${host}) AND (${user})`;
  return host || user || undefined;
}

function formatRelativeDateChipValue(val: RelativeDateValue): string {
  const unit = val.amount === 1 ? val.unit.replace(/s$/, '') : val.unit;
  return `${val.relative} ${val.amount} ${unit}`;
}

function formatChipValue(value: unknown, operator: string): string {
  if (IsRelativeDateValue(value)) {
    return formatRelativeDateChipValue(value);
  }
  if (Array.isArray(value)) {
    const parts = value.map(item => (IsRelativeDateValue(item) ? formatRelativeDateChipValue(item) : String(item ?? '')));
    return operator === 'between' && parts.length === 2 ? `${parts[0]} – ${parts[1]}` : parts.join(', ');
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value !== null && typeof value === 'object') {
    return '';
  }
  return String(value ?? '');
}

/**
 * One `mj-applied-filters` chip per active top-level condition of a user filter. When `entity` is
 * supplied, each top-level group or rule is checked with the same sanitizer as
 * {@link BuildUserFilterWhereClause} so dropped conditions never render a misleading chip and
 * partially sanitized values (such as `in`) display only the elements present in the SQL. The chip
 * key is the condition's original index, for {@link RemoveTopLevelCondition}.
 */
export function UserFilterChips(
  filter: CompositeFilterDescriptor | null | undefined,
  fields: FilterFieldInfo[],
  entity?: EntityInfo,
  now?: Date,
  timeZone?: string
): AppliedFilter[] {
  if (!filter?.filters?.length) return [];
  const tz = timeZone ?? resolveLocalTimeZone();
  const chips: AppliedFilter[] = [];
  for (let index = 0; index < filter.filters.length; index++) {
    const item = filter.filters[index];
    if (IsCompositeFilter(item)) {
      const effectiveGroup = entity ? SanitizeUserFilter(item, entity, now, tz) : item;
      if (!effectiveGroup || effectiveGroup.filters.length === 0) continue;
      chips.push({
        key: String(index),
        label: 'Group',
        value: `${effectiveGroup.filters.length} conditions (${effectiveGroup.logic.toUpperCase()})`,
      });
      continue;
    }
    if (!IsSimpleFilter(item)) {
      // Related-record or list-membership conditions are dropped by SanitizeUserFilter; don't show a misleading chip.
      continue;
    }
    const sanitized = entity ? sanitizeRule(item, entity, now, tz) : item;
    if (!sanitized) continue;
    const info = fields.find(f => f.name.toLowerCase() === sanitized.field?.toLowerCase());
    const operator = info ? (GetOperatorInfo(sanitized.operator, info.type)?.label ?? sanitized.operator) : sanitized.operator;
    // Keep the human-readable relative-date label when the raw rule used a validated relative date.
    const displayValue = IsRelativeDateValue(item.value) ? item.value : sanitized.value;
    const formatted = OperatorRequiresValue(sanitized.operator) ? formatChipValue(displayValue, sanitized.operator) : '';
    const value = formatted ? ` ${formatted}` : '';
    chips.push({ key: String(index), label: info?.displayName ?? sanitized.field, value: `${operator}${value}` });
  }
  return chips;
}

/**
 * The filter without its top-level condition at `index`; `null` when nothing is left.
 */
export function RemoveTopLevelCondition(
  filter: CompositeFilterDescriptor | null | undefined,
  index: number
): CompositeFilterDescriptor | null {
  if (!filter?.filters?.length) return null;
  const filters = filter.filters.filter((_, i) => i !== index);
  return filters.length > 0 ? { logic: filter.logic, filters } : null;
}
