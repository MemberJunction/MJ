import type {
  GridColumnSummaryOp,
  GridConditionalFormatRule,
  GridConditionalFormatStyle,
  GridConditionalFormatTone,
} from '../types/view-config-schemas.js';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';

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

/**
 * Framework-agnostic L0 engine evaluating Grid conditional formatting rules (badges, heatmaps,
 * inline progress bars, sparklines), computing sticky column totals, and formatting rectangular
 * cell selections as tab-separated values (`Cmd+C` range copy).
 */
export class GridConditionalFormatEngine {
  /**
   * Computes min/max numeric bounds for all fields referenced by `heatmap` or `progress_bar` rules.
   */
  public static ComputeFieldBounds(
    records: readonly ViewingRecord[],
    rules: readonly GridConditionalFormatRule[]
  ): Map<string, { Min: number; Max: number }> {
    const fieldsNeeded = new Set<string>();
    for (const rule of rules) {
      if (rule.style === 'heatmap' || rule.style === 'progress_bar') {
        fieldsNeeded.add(rule.field);
      }
    }
    const bounds = new Map<string, { Min: number; Max: number }>();
    for (const field of fieldsNeeded) {
      let min = Infinity;
      let max = -Infinity;
      for (const rec of records) {
        const num = this.toFiniteNumber(rec[field]);
        if (num !== null) {
          if (num < min) min = num;
          if (num > max) max = num;
        }
      }
      bounds.set(field, {
        Min: Number.isFinite(min) ? min : 0,
        Max: Number.isFinite(max) ? max : 100,
      });
    }
    return bounds;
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
    for (const rule of rules) {
      if (rule.field.toLowerCase() !== fieldName.toLowerCase()) continue;

      if (rule.style === 'sparkline') {
        const points = this.parseSparklinePoints(rawValue);
        if (points.length >= 2) {
          return {
            Matched: true,
            Style: 'sparkline',
            Tone: rule.tone ?? 'brand',
            SparklinePoints: points,
          };
        }
        continue;
      }

      if (rule.style === 'heatmap' || rule.style === 'progress_bar') {
        const num = this.toFiniteNumber(rawValue);
        if (num === null) continue;
        const b = bounds?.get(rule.field) ?? { Min: 0, Max: rule.maxValue ?? 100 };
        const span = Math.max(1e-9, b.Max - b.Min);
        const ratio = Math.max(0, Math.min(1, (num - b.Min) / span));
        return {
          Matched: true,
          Style: rule.style,
          Tone: rule.tone ?? 'brand',
          Ratio: ratio,
        };
      }

      if (this.matchesCondition(rawValue, rule)) {
        return {
          Matched: true,
          Style: rule.style,
          Tone: rule.tone ?? 'info',
        };
      }
    }
    return { Matched: false };
  }

  /**
   * Computes sticky footer summaries for each requested column field.
   */
  public static ComputeFooterSummaries(
    records: readonly ViewingRecord[],
    columnSummaries: Readonly<Record<string, GridColumnSummaryOp>>
  ): GridColumnFooterSummary[] {
    const out: GridColumnFooterSummary[] = [];
    for (const [field, op] of Object.entries(columnSummaries)) {
      if (!op || op === 'none') continue;
      let count = 0;
      let numCount = 0;
      let sum = 0;
      let min: number | null = null;
      let max: number | null = null;

      for (const rec of records) {
        const val = rec[field];
        if (val !== null && val !== undefined && val !== '') {
          count++;
          const num = this.toFiniteNumber(val);
          if (num !== null) {
            numCount++;
            sum += num;
            min = min === null ? num : Math.min(min, num);
            max = max === null ? num : Math.max(max, num);
          }
        }
      }

      let result: number | null = null;
      switch (op) {
        case 'count':
          result = count;
          break;
        case 'sum':
          result = numCount > 0 ? sum : null;
          break;
        case 'avg':
          result = numCount > 0 ? sum / numCount : null;
          break;
        case 'min':
          result = min;
          break;
        case 'max':
          result = max;
          break;
      }

      const formatted =
        result === null
          ? '—'
          : Number.isInteger(result)
            ? result.toLocaleString('en-US')
            : result.toLocaleString('en-US', { maximumFractionDigits: 2 });

      out.push({
        Field: field,
        Op: op,
        Value: result,
        FormattedValue: `${op.toUpperCase()}: ${formatted}`,
      });
    }
    return out;
  }

  /**
   * Formats selected rows and ordered columns as Excel/Sheets-compatible TSV for `Cmd+C` range copy.
   */
  public static FormatRangeAsTsv(
    records: readonly ViewingRecord[],
    fieldNames: readonly string[],
    includeHeaders: boolean = true
  ): string {
    const escapeCell = (val: ViewingFieldValue): string => {
      if (val === null || val === undefined) return '';
      const str = val instanceof Date ? val.toISOString() : String(val);
      return str.replace(/[\t\r\n]+/g, ' ');
    };
    const lines: string[] = [];
    if (includeHeaders) {
      lines.push(fieldNames.join('\t'));
    }
    for (const rec of records) {
      lines.push(fieldNames.map((f) => escapeCell(rec[f])).join('\t'));
    }
    return lines.join('\n');
  }

  private static matchesCondition(raw: ViewingFieldValue, rule: GridConditionalFormatRule): boolean {
    const op = rule.op ?? 'eq';
    if (op === 'is_blank') {
      return raw === null || raw === undefined || String(raw).trim() === '';
    }
    if (raw === null || raw === undefined) return false;

    const numVal = this.toFiniteNumber(raw);
    const numTarget = this.toFiniteNumber(rule.value as ViewingFieldValue);

    switch (op) {
      case 'eq':
        return String(raw).trim().toLowerCase() === String(rule.value ?? '').trim().toLowerCase();
      case 'neq':
        return String(raw).trim().toLowerCase() !== String(rule.value ?? '').trim().toLowerCase();
      case 'contains':
        return String(raw).toLowerCase().includes(String(rule.value ?? '').toLowerCase());
      case 'gt':
        return numVal !== null && numTarget !== null && numVal > numTarget;
      case 'gte':
        return numVal !== null && numTarget !== null && numVal >= numTarget;
      case 'lt':
        return numVal !== null && numTarget !== null && numVal < numTarget;
      case 'lte':
        return numVal !== null && numTarget !== null && numVal <= numTarget;
      case 'between':
        return (
          numVal !== null &&
          numTarget !== null &&
          typeof rule.maxValue === 'number' &&
          numVal >= numTarget &&
          numVal <= rule.maxValue
        );
    }
  }

  private static parseSparklinePoints(raw: ViewingFieldValue): number[] {
    if (Array.isArray(raw)) {
      return raw.map((v) => Number(v)).filter((n) => Number.isFinite(n));
    }
    if (typeof raw === 'string' && raw.includes(',')) {
      return raw
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n));
    }
    return [];
  }

  private static toFiniteNumber(raw: ViewingFieldValue): number | null {
    if (raw === null || raw === undefined || raw === '') return null;
    const num = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(num) ? num : null;
  }
}
