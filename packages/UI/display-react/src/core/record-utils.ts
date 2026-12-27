/**
 * Pure helper utilities for key resolution, safe field reads, sorting, numeric coercion,
 * and semantic `--mj-*` categorical color palette tokens.
 */

import {
  InferDatasetSchema,
  type DisplayFieldValue,
  type DisplayRecord,
  type IDatasetSchema,
  type SortState,
} from '@memberjunction/display-core';

/** Theme-safe categorical palette referencing semantic `--mj-*` CSS tokens only. */
export const SEMANTIC_SERIES_COLORS: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-info)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-status-error)',
  'var(--mj-text-secondary)',
  'var(--mj-text-muted)',
];

/** Returns a deterministic semantic color token for a series/category index. */
export function GetSeriesColorToken(index: number): string {
  const count = SEMANTIC_SERIES_COLORS.length;
  const safeIndex = ((Math.floor(index) % count) + count) % count;
  return SEMANTIC_SERIES_COLORS[safeIndex] ?? 'var(--mj-brand-primary)';
}

/** Resolves a stable string key for a record using `customGetter`, schema key fields, `ID`/`id`, or index. */
export function ResolveRecordKey(
  record: DisplayRecord,
  index: number,
  schema?: IDatasetSchema | null,
  customGetter?: (record: DisplayRecord, index: number) => string,
): string {
  if (customGetter) {
    return customGetter(record, index);
  }
  const keyField = schema?.KeyFields?.[0] ?? schema?.Fields.find((f) => f.IsKey)?.Name;
  if (keyField) {
    const val = ReadFieldValue(record, keyField);
    if (val !== null && val !== undefined && String(val).length > 0) {
      return String(val);
    }
  }
  for (const candidate of ['ID', 'Id', 'id', 'Key', 'key']) {
    const val = record[candidate];
    if (val !== null && val !== undefined && String(val).length > 0) {
      return String(val);
    }
  }
  return `row-${index}`;
}

/** Reads a field value from a record with exact-match fast path and case-insensitive fallback. */
export function ReadFieldValue(record: DisplayRecord, fieldName: string | null | undefined): DisplayFieldValue {
  if (!fieldName) return undefined;
  if (Object.prototype.hasOwnProperty.call(record, fieldName)) {
    return record[fieldName];
  }
  const lower = fieldName.toLowerCase();
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === lower) {
      return record[key];
    }
  }
  return undefined;
}

/** Reads a trimmed display string for a field, falling back to `fallback`. */
export function ReadFieldText(
  record: DisplayRecord,
  fieldName: string | null | undefined,
  fallback: string = '',
): string {
  const val = ReadFieldValue(record, fieldName);
  if (val === null || val === undefined) return fallback;
  if (val instanceof Date) return val.toISOString();
  const str = String(val).trim();
  return str.length > 0 ? str : fallback;
}

/** Parses a finite number from a record field value, or `null` when non-numeric. */
export function ToFiniteNumber(value: DisplayFieldValue): number | null {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : null;
}

/** Returns the caller-provided schema or infers one deterministically from `data`. */
export function ResolveDatasetSchema(
  data: readonly DisplayRecord[],
  schema?: IDatasetSchema | null,
): IDatasetSchema {
  if (schema) return schema;
  return InferDatasetSchema(data, 'Dataset');
}

/** Sorts records immutably using a `SortState[]` list. */
export function SortRecords(
  records: readonly DisplayRecord[],
  sortStates: readonly SortState[],
): DisplayRecord[] {
  const active = sortStates.filter((s) => s.direction === 'asc' || s.direction === 'desc');
  if (active.length === 0) return [...records];
  return [...records].sort((a, b) => {
    for (const s of active) {
      const av = ReadFieldValue(a, s.field);
      const bv = ReadFieldValue(b, s.field);
      const cmp = compareValues(av, bv);
      if (cmp !== 0) {
        return s.direction === 'desc' ? -cmp : cmp;
      }
    }
    return 0;
  });
}

function compareValues(a: DisplayFieldValue, b: DisplayFieldValue): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  const an = ToFiniteNumber(a);
  const bn = ToFiniteNumber(b);
  if (an !== null && bn !== null) return an - bn;
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  return String(a).localeCompare(String(b));
}

/** Clamps a numeric value inside `[min, max]`. */
export function ClampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
