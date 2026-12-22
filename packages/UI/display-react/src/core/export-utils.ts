/**
 * Formula-injection-safe CSV, JSON, TSV, and SVG export serializers for L1R widgets.
 */

import type { DisplayFieldValue, DisplayRecord } from '@memberjunction/display-core';
import type { DisplayExportFormat } from './events.js';

const FORMULA_TRIGGER_PATTERN = /^[=+\-@\t\r]/; // OWASP CSV/TSV formula-injection guard characters

function neutralizeStringFormula(value: DisplayFieldValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  const raw = String(value);
  return typeof value === 'string' && FORMULA_TRIGGER_PATTERN.test(raw) ? `'${raw}` : raw;
}

/** Escapes a single CSV cell value, neutralizing leading formula characters on strings only. */
export function EscapeCsvCell(value: DisplayFieldValue): string {
  const safe = neutralizeStringFormula(value);
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Escapes a single TSV cell value, neutralizing leading formula characters on strings only. */
export function EscapeTsvCell(value: DisplayFieldValue): string {
  const safe = neutralizeStringFormula(value);
  return safe.replace(/[\t\r\n]+/g, ' ');
}

/** Exports records as RFC-4180 CSV with spreadsheet formula neutralization for string values. */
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

/** Exports records as TSV with spreadsheet formula neutralization for string values. */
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

/** Exports records as pretty-printed JSON. */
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

/** Exports records in the requested format (`csv`, `json`, `tsv`, or `svg`). */
export function ExportDataset(
  format: DisplayExportFormat,
  records: readonly DisplayRecord[],
  fieldNames: readonly string[],
  svgElement?: SVGSVGElement | null,
): string {
  if (format === 'json') {
    return ExportRecordsToJson(records, fieldNames);
  }
  if (format === 'tsv') {
    return ExportRecordsToTsv(records, fieldNames, true);
  }
  if (format === 'svg') {
    return SerializeSvgElement(svgElement);
  }
  return ExportRecordsToCsv(records, fieldNames);
}

/** Serializes an SVG element safely (works in both browser and jsdom environments). */
export function SerializeSvgElement(svgElement?: SVGSVGElement | null): string {
  if (!svgElement) return '';
  if (typeof XMLSerializer !== 'undefined') {
    return new XMLSerializer().serializeToString(svgElement);
  }
  return svgElement.outerHTML ?? '';
}
