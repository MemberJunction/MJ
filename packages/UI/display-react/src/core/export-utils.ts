/**
 * Formula-injection-safe CSV, JSON, TSV, and SVG export serializers for L1R widgets.
 */

import { GridFormattingEngine, type DisplayFieldValue, type DisplayRecord } from '@memberjunction/display-core';
import type { DisplayExportFormat } from './events.js';

const FORMULA_TRIGGER_PATTERN = /^[=+\-@\t\r]/; // OWASP CSV formula-injection guard characters

/** Escapes a single CSV cell value and neutralizes leading spreadsheet formula characters. */
export function EscapeCsvCell(value: DisplayFieldValue): string {
  if (value === null || value === undefined) return '';
  const raw = value instanceof Date ? value.toISOString() : String(value);
  const safe = FORMULA_TRIGGER_PATTERN.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Exports records as RFC-4180 CSV with spreadsheet formula neutralization. */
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
    return GridFormattingEngine.FormatRangeAsTsv(records, fieldNames, true);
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
