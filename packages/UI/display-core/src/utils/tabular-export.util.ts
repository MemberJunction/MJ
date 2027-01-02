/**
 * Canonical L0 formula-injection-safe CSV, TSV, and JSON tabular export utilities.
 * Shared across L1 DOM controllers, L0 engines, and L1R/L1A/L1S framework wrappers.
 * Zero MJ runtime, zero framework, zero DOM dependencies.
 */

import type { DisplayFieldValue, DisplayRecord } from '../types/dataset-schema.js';

const FORMULA_TRIGGER_PATTERN = /^[=+\-@\t\r]/; // OWASP spreadsheet formula-injection leading characters

function formatCellWithFormulaGuard(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return '[Object]';
    }
  }
  const raw = String(value);
  // Neutralize formula triggers strictly on string values so negative numbers (e.g. -5) stay numeric
  return typeof value === 'string' && FORMULA_TRIGGER_PATTERN.test(raw) ? `'${raw}` : raw;
}

/** Escapes a single CSV cell per RFC-4180 while neutralizing formula triggers on string values only. */
export function EscapeCsvCell(value: unknown): string {
  const safe = formatCellWithFormulaGuard(value);
  return /["\r\n,]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Escapes a single TSV cell while neutralizing formula triggers on string values and flattening tabs/newlines. */
export function EscapeTsvCell(value: unknown): string {
  const safe = formatCellWithFormulaGuard(value);
  return safe.replace(/[\t\r\n]+/g, ' ');
}

/** Exports records as RFC-4180 CSV with spreadsheet formula neutralization on string values. */
export function ExportRecordsToCsv(
  records: readonly DisplayRecord[],
  fieldNames: readonly string[],
): string {
  const lines = [fieldNames.map((f) => EscapeCsvCell(f)).join(',')];
  for (const rec of records) {
    lines.push(fieldNames.map((f) => EscapeCsvCell(rec[f])).join(','));
  }
  return lines.join('\n');
}

/** Exports records as TSV with spreadsheet formula neutralization on string values. */
export function ExportRecordsToTsv(
  records: readonly DisplayRecord[],
  fieldNames: readonly string[],
  includeHeaders: boolean = true,
): string {
  const lines: string[] = [];
  if (includeHeaders) {
    lines.push(fieldNames.map((f) => EscapeTsvCell(f)).join('\t'));
  }
  for (const rec of records) {
    lines.push(fieldNames.map((f) => EscapeTsvCell(rec[f])).join('\t'));
  }
  return lines.join('\n');
}

/** Exports records as pretty-printed JSON projected to `fieldNames` when provided. */
export function ExportRecordsToJson(
  records: readonly DisplayRecord[],
  fieldNames?: readonly string[],
): string {
  const projected = fieldNames
    ? records.map((rec) => {
        const entry: Record<string, DisplayFieldValue> = {};
        for (const field of fieldNames) {
          entry[field] = rec[field];
        }
        return entry;
      })
    : records;
  return `${JSON.stringify(projected, null, 2)}\n`;
}

/** Escapes XML/SVG text content safely. */
export function EscapeXmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
