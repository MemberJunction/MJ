/**
 * Formula-injection-safe CSV, JSON, TSV, and SVG export serializers for L1R widgets.
 * Delegates CSV, TSV, and JSON serialization to the single canonical L0 implementation in `@memberjunction/display-core`.
 */

import {
  EscapeCsvCell,
  EscapeTsvCell,
  ExportRecordsToCsv,
  ExportRecordsToJson,
  ExportRecordsToTsv,
  type DisplayRecord,
} from '@memberjunction/display-core';
import type { DisplayExportFormat } from './events.js';

export {
  EscapeCsvCell,
  EscapeTsvCell,
  ExportRecordsToCsv,
  ExportRecordsToJson,
  ExportRecordsToTsv,
};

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
