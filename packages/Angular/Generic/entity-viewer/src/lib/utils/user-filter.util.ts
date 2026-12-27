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
  type RelativeDateValue,
} from '@memberjunction/core';
import type { AppliedFilter } from '@memberjunction/ng-ui-components';
import { FilterFieldInfo, GetOperatorInfo, OperatorRequiresValue } from '@memberjunction/ng-filter-builder';

/**
 * A copy of a user filter that is safe to compile: conditions on fields the entity does not have,
 * conditions still missing a value, and relative-date values on non-date fields are dropped;
 * values for unquoted (numeric) fields must be finite numbers; valid relative-date values on date
 * fields are resolved to ISO timestamps at query time. Returns `null` when nothing is left.
 *
 * String values stay raw: `CompositeFilterSQLCompiler.CompileLiteral` doubles quotes and escapes
 * LIKE wildcards itself, so escaping here would double them.
 */
export function SanitizeUserFilter(
  filter: CompositeFilterDescriptor | null | undefined,
  entity: EntityInfo,
  now?: Date
): CompositeFilterDescriptor | null {
  if (!filter?.filters?.length) return null;
  const filters: (FilterDescriptor | CompositeFilterDescriptor)[] = [];
  for (const item of filter.filters) {
    if (IsCompositeFilter(item)) {
      const group = SanitizeUserFilter(item, entity, now);
      if (group) filters.push(group);
    } else if (IsSimpleFilter(item)) {
      const rule = sanitizeRule(item, entity, now);
      if (rule) filters.push(rule);
    }
  }
  return filters.length > 0 ? { logic: filter.logic === 'or' ? 'or' : 'and', filters } : null;
}

function sanitizeRule(rule: FilterDescriptor, entity: EntityInfo, now?: Date): FilterDescriptor | null {
  const field = findField(entity, rule.field);
  if (!field) return null;
  if (!OperatorRequiresValue(rule.operator)) {
    return { field: field.Name, operator: rule.operator, value: null };
  }
  if (rule.operator === 'between') {
    if (!Array.isArray(rule.value) || rule.value.length !== 2) return null;
    const low = sanitizeScalarValue(rule.value[0], field, now);
    const high = sanitizeScalarValue(rule.value[1], field, now);
    return low === null || high === null ? null : { field: field.Name, operator: rule.operator, value: [low, high] };
  }
  if (rule.operator === 'in' || rule.operator === 'notin') {
    if (!Array.isArray(rule.value)) return null;
    const values = rule.value
      .map(item => sanitizeScalarValue(item, field, now))
      .filter((v): v is string | number | boolean => v !== null);
    return values.length > 0 ? { field: field.Name, operator: rule.operator, value: values } : null;
  }
  const value = sanitizeScalarValue(rule.value, field, now);
  return value === null ? null : { field: field.Name, operator: rule.operator, value };
}

function sanitizeScalarValue(
  value: unknown,
  field: EntityFieldInfo,
  now?: Date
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
      return ResolveRelativeDateValue(value, now).toISOString();
    } catch {
      return null;
    }
  }
  if (typeof value === 'object' && !(value instanceof Date)) {
    // Reject unrecognized object payloads rather than stringifying to "[object Object]".
    return null;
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
 * Returns `''` when the filter has no usable condition.
 */
export function BuildUserFilterWhereClause(
  filter: CompositeFilterDescriptor | null | undefined,
  entity: EntityInfo,
  now?: Date
): string {
  const safe = SanitizeUserFilter(filter, entity, now);
  if (!safe) return '';
  return CompositeFilterSQLCompiler.CompileLiteral(safe, entity, {
    allowSourcePrefix: true,
    coerceNullBooleanToFalse: true,
  }).trim();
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
 * One `mj-applied-filters` chip per supported top-level condition of a user filter. A nested group
 * shows as one chip; unsupported non-simple conditions (which {@link SanitizeUserFilter} drops) are
 * omitted so the chip bar never claims an inactive filter is applied. The chip key is the
 * condition's original index, for {@link RemoveTopLevelCondition}.
 */
export function UserFilterChips(
  filter: CompositeFilterDescriptor | null | undefined,
  fields: FilterFieldInfo[]
): AppliedFilter[] {
  if (!filter?.filters?.length) return [];
  const chips: AppliedFilter[] = [];
  for (let index = 0; index < filter.filters.length; index++) {
    const item = filter.filters[index];
    if (IsCompositeFilter(item)) {
      chips.push({ key: String(index), label: 'Group', value: `${item.filters.length} conditions (${item.logic.toUpperCase()})` });
      continue;
    }
    if (!IsSimpleFilter(item)) {
      // Related-record or list-membership conditions are dropped by SanitizeUserFilter; don't show a misleading chip.
      continue;
    }
    const info = fields.find(f => f.name.toLowerCase() === item.field?.toLowerCase());
    const operator = info ? (GetOperatorInfo(item.operator, info.type)?.label ?? item.operator) : item.operator;
    const formatted = OperatorRequiresValue(item.operator) ? formatChipValue(item.value, item.operator) : '';
    const value = formatted ? ` ${formatted}` : '';
    chips.push({ key: String(index), label: info?.displayName ?? item.field, value: `${operator}${value}` });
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
