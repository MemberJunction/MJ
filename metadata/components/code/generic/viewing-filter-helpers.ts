export type FilterLogicCombinator = 'and' | 'or';

export interface SimpleFilterCondition {
  readonly field: string;
  readonly operator: string;
  readonly value?: string | number | boolean | null;
}

export interface SimpleFilterGroup {
  readonly logic: FilterLogicCombinator;
  readonly filters: ReadonlyArray<SimpleFilterCondition | SimpleFilterGroup>;
}

export interface FilterBadgeSummary {
  readonly ActiveCount: number;
  readonly CombinatorLabel: string;
  readonly HasFilters: boolean;
}

export function normalizeFilterGroup(rawFilter: SimpleFilterGroup | null | undefined): SimpleFilterGroup {
  if (!rawFilter || !Array.isArray(rawFilter.filters)) {
    return { logic: 'and', filters: [] };
  }
  return {
    logic: rawFilter.logic === 'or' ? 'or' : 'and',
    filters: rawFilter.filters,
  };
}

export function appendFilterCondition(
  baseFilter: SimpleFilterGroup | null | undefined,
  condition: SimpleFilterCondition,
): SimpleFilterGroup {
  const normalized = normalizeFilterGroup(baseFilter);
  if (!condition.field || condition.field.trim().length === 0) {
    return normalized;
  }
  return {
    logic: normalized.logic,
    filters: [...normalized.filters, { ...condition, field: condition.field.trim() }],
  };
}

export function clearFilterGroup(logic: FilterLogicCombinator = 'and'): SimpleFilterGroup {
  return { logic, filters: [] };
}

export function formatCombinatorLabel(logic: FilterLogicCombinator | undefined): string {
  return logic === 'or' ? 'ANY of' : 'ALL of';
}

export function summarizeFilterGroup(filter: SimpleFilterGroup | null | undefined): FilterBadgeSummary {
  const normalized = normalizeFilterGroup(filter);
  const count = normalized.filters.length;
  return {
    ActiveCount: count,
    CombinatorLabel: formatCombinatorLabel(normalized.logic),
    HasFilters: count > 0,
  };
}
