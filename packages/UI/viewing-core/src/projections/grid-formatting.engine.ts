import {
  GridFormattingEngine,
  type DisplayRecord,
} from '@memberjunction/display-core';
import type {
  GridColumnSummaryOp,
  GridConditionalFormatRule,
  GridConditionalFormatStyle,
  GridConditionalFormatTone,
} from '../types/view-config-schemas.js';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';
import { ToDisplayRecord } from '../schema/sql-type-mapping.util.js';

/** Evaluated cell presentation directive returned by {@link GridConditionalFormatEngine.EvaluateCell}. */
export interface GridCellFormatEvaluation {
  Matched: boolean;
  Style?: GridConditionalFormatStyle;
  Tone?: GridConditionalFormatTone;
  /** Normalized `0..1` intensity for `heatmap` or `progress_bar` rules. */
  Ratio?: number;
  /** Sparkline numeric points when `Style === 'sparkline'`. */
  SparklinePoints?: number[];
}

/** Computed footer summary result for a single grid column. */
export interface GridColumnFooterSummary {
  Field: string;
  Op: GridColumnSummaryOp;
  Value: number | null;
  FormattedValue: string;
}

function toDisplayRecords(records: readonly ViewingRecord[]): DisplayRecord[] {
  return records.map((rec) => ToDisplayRecord(rec as Record<string, unknown>));
}

/**
 * MJ viewing-core delegating facade over `@memberjunction/display-core`'s `GridFormattingEngine`.
 * Preserves backward compatibility for existing consumers without duplicating engine logic.
 */
export class GridConditionalFormatEngine {
  /**
   * Computes min/max numeric bounds for all fields referenced by `heatmap` or `progress_bar` rules.
   */
  public static ComputeFieldBounds(
    records: readonly ViewingRecord[],
    rules: readonly GridConditionalFormatRule[]
  ): Map<string, { Min: number; Max: number }> {
    return GridFormattingEngine.ComputeFieldBounds(toDisplayRecords(records), rules);
  }

  /**
   * Evaluates all conditional format rules for a single cell value and returns the first match.
   */
  public static EvaluateCell(
    fieldName: string,
    rawValue: ViewingFieldValue,
    rules: readonly GridConditionalFormatRule[],
    bounds?: ReadonlyMap<string, { Min: number; Max: number }>
  ): GridCellFormatEvaluation {
    return GridFormattingEngine.EvaluateCell(
      fieldName,
      ToDisplayRecord({ v: rawValue }).v,
      rules,
      bounds
    );
  }

  /**
   * Computes sticky footer summaries for each requested column field.
   */
  public static ComputeFooterSummaries(
    records: readonly ViewingRecord[],
    columnSummaries: Readonly<Record<string, GridColumnSummaryOp>>
  ): GridColumnFooterSummary[] {
    return GridFormattingEngine.ComputeFooterSummaries(toDisplayRecords(records), columnSummaries);
  }

  /**
   * Formats selected rows and ordered columns as Excel/Sheets-compatible TSV for `Cmd+C` range copy.
   */
  public static FormatRangeAsTsv(
    records: readonly ViewingRecord[],
    fieldNames: readonly string[],
    includeHeaders: boolean = true
  ): string {
    return GridFormattingEngine.FormatRangeAsTsv(toDisplayRecords(records), fieldNames, includeHeaders);
  }
}
