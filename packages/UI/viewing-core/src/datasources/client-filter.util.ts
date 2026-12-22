/**
 * Pure client-side refinement utilities (search, `CompositeFilterDescriptor`, sort, and paging)
 * shared by `RuntimeDataSource` and `SavedQueryDataSource`.
 */

import type {
  CompositeFilterDescriptor,
  FilterDescriptor,
  SortState,
} from '@memberjunction/display-core';

function isCompositeFilter(
  entry: FilterDescriptor | CompositeFilterDescriptor,
): entry is CompositeFilterDescriptor {
  return 'logic' in entry && Array.isArray(entry.filters);
}

function comparePrimitive(left: unknown, right: unknown, ignoreCase: boolean): number {
  if (typeof left === 'number' && typeof right === 'number') {
    return left - right;
  }
  const leftTime = left instanceof Date ? left.getTime() : NaN;
  const rightTime = right instanceof Date ? right.getTime() : NaN;
  if (!Number.isNaN(leftTime) && !Number.isNaN(rightTime)) {
    return leftTime - rightTime;
  }
  const a = ignoreCase ? String(left ?? '').toLowerCase() : String(left ?? '');
  const b = ignoreCase ? String(right ?? '').toLowerCase() : String(right ?? '');
  return a < b ? -1 : a > b ? 1 : 0;
}

function evaluateLeafFilter(row: Record<string, unknown>, filter: FilterDescriptor): boolean {
  const actual = row[filter.field];
  const expected = filter.value;
  const ignoreCase = filter.ignoreCase !== false;

  switch (filter.operator) {
    case 'isnull':
      return actual === null || actual === undefined;
    case 'isnotnull':
      return actual !== null && actual !== undefined;
    case 'eq':
      return actual != null && expected != null
        ? comparePrimitive(actual, expected, ignoreCase) === 0
        : actual === expected;
    case 'neq':
      return actual != null && expected != null
        ? comparePrimitive(actual, expected, ignoreCase) !== 0
        : actual !== expected;
    case 'gt':
      return actual != null && expected != null && comparePrimitive(actual, expected, ignoreCase) > 0;
    case 'gte':
      return actual != null && expected != null && comparePrimitive(actual, expected, ignoreCase) >= 0;
    case 'lt':
      return actual != null && expected != null && comparePrimitive(actual, expected, ignoreCase) < 0;
    case 'lte':
      return actual != null && expected != null && comparePrimitive(actual, expected, ignoreCase) <= 0;
    case 'contains': {
      if (actual == null) return false;
      const hay = ignoreCase ? String(actual).toLowerCase() : String(actual);
      const needle = ignoreCase ? String(expected ?? '').toLowerCase() : String(expected ?? '');
      return hay.includes(needle);
    }
    case 'doesnotcontain': {
      if (actual == null) return true;
      const hay = ignoreCase ? String(actual).toLowerCase() : String(actual);
      const needle = ignoreCase ? String(expected ?? '').toLowerCase() : String(expected ?? '');
      return !hay.includes(needle);
    }
    case 'startswith': {
      if (actual == null) return false;
      const hay = ignoreCase ? String(actual).toLowerCase() : String(actual);
      const needle = ignoreCase ? String(expected ?? '').toLowerCase() : String(expected ?? '');
      return hay.startsWith(needle);
    }
    case 'endswith': {
      if (actual == null) return false;
      const hay = ignoreCase ? String(actual).toLowerCase() : String(actual);
      const needle = ignoreCase ? String(expected ?? '').toLowerCase() : String(expected ?? '');
      return hay.endsWith(needle);
    }
    case 'in': {
      if (!Array.isArray(expected)) return false;
      return expected.some((candidate) => comparePrimitive(actual, candidate, ignoreCase) === 0);
    }
    case 'notin': {
      if (!Array.isArray(expected)) return true;
      return !expected.some((candidate) => comparePrimitive(actual, candidate, ignoreCase) === 0);
    }
  }
}

/**
 * Evaluates a {@link CompositeFilterDescriptor} against a single row object.
 */
export function MatchesCompositeFilter(
  row: Record<string, unknown>,
  descriptor: CompositeFilterDescriptor,
): boolean {
  if (!descriptor.filters || descriptor.filters.length === 0) {
    return true;
  }
  if (descriptor.logic === 'or') {
    return descriptor.filters.some((entry) =>
      isCompositeFilter(entry)
        ? MatchesCompositeFilter(row, entry)
        : evaluateLeafFilter(row, entry),
    );
  }
  return descriptor.filters.every((entry) =>
    isCompositeFilter(entry)
      ? MatchesCompositeFilter(row, entry)
      : evaluateLeafFilter(row, entry),
  );
}

/**
 * Returns `true` when `descriptor` contains at least one leaf filter predicate.
 * Nested composite groups containing no leaf predicates evaluate to `false`.
 */
export function HasActiveClientFilter(
  descriptor: CompositeFilterDescriptor | null | undefined,
): boolean {
  if (!descriptor || !Array.isArray(descriptor.filters) || descriptor.filters.length === 0) {
    return false;
  }
  return descriptor.filters.some((entry) =>
    isCompositeFilter(entry) ? HasActiveClientFilter(entry) : true,
  );
}

/**
 * Returns `true` when any requested client-side refinement (search, composite filter,
 * or non-denied sort) is active.
 */
export function HasActiveClientRefinement(options: {
  SearchText?: string;
  ClientFilter?: CompositeFilterDescriptor | null;
  Sort?: readonly SortState[];
  DeniedFields?: ReadonlySet<string>;
  CheckSearch?: boolean;
  CheckClientFilter?: boolean;
  CheckSort?: boolean;
}): boolean {
  const denied = options.DeniedFields ?? new Set<string>();
  if (options.CheckSearch !== false && Boolean(options.SearchText?.trim())) {
    return true;
  }
  if (options.CheckClientFilter !== false && HasActiveClientFilter(options.ClientFilter)) {
    return true;
  }
  if (
    options.CheckSort !== false &&
    Boolean(
      options.Sort?.some(
        (s) => Boolean(s.field && s.direction && !denied.has(s.field.trim().toLowerCase())),
      ),
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Applies optional case-insensitive search, composite client filter, and multi-column sort
 * immutably without modifying the input array.
 */
export function ApplyClientRefinements<TRow extends Record<string, unknown>>(
  rows: readonly TRow[],
  options: {
    SearchText?: string;
    ClientFilter?: CompositeFilterDescriptor | null;
    Sort?: readonly SortState[];
    DeniedFields?: ReadonlySet<string>;
  },
): TRow[] {
  const denied = options.DeniedFields ?? new Set<string>();
  let result: TRow[] = [...rows];

  const searchTerm = options.SearchText?.trim().toLowerCase() ?? '';
  if (searchTerm.length > 0) {
    result = result.filter((row) =>
      Object.entries(row).some(([key, val]) => {
        if (denied.has(key.trim().toLowerCase()) || val == null) {
          return false;
        }
        return String(val).toLowerCase().includes(searchTerm);
      }),
    );
  }

  if (HasActiveClientFilter(options.ClientFilter)) {
    result = result.filter((row) => MatchesCompositeFilter(row, options.ClientFilter!));
  }

  const activeSorts = (options.Sort ?? []).filter(
    (s) => s.field && s.direction && !denied.has(s.field.trim().toLowerCase()),
  );
  if (activeSorts.length > 0) {
    result.sort((a, b) => {
      for (const s of activeSorts) {
        const cmp = comparePrimitive(a[s.field], b[s.field], true);
        if (cmp !== 0) {
          return s.direction === 'desc' ? -cmp : cmp;
        }
      }
      return 0;
    });
  }

  return result;
}

/**
 * Slices `rows` using optional `StartRow` and `MaxRows` pagination bounds.
 */
export function ApplyClientPagination<TRow>(
  rows: readonly TRow[],
  startRow?: number,
  maxRows?: number,
): TRow[] {
  const start = typeof startRow === 'number' && startRow > 0 ? Math.floor(startRow) : 0;
  if (typeof maxRows === 'number' && maxRows >= 0) {
    return rows.slice(start, start + Math.floor(maxRows));
  }
  return start > 0 ? rows.slice(start) : [...rows];
}
