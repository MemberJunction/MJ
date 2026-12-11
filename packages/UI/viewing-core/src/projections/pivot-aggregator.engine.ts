import type { EntityInfo, UserInfo } from '@memberjunction/core';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';

/** Aggregation functions supported by {@link PivotAggregatorEngine}. */
export type PivotAggregateOp = 'sum' | 'avg' | 'count' | 'count_distinct' | 'min' | 'max';

/** Value-field metric specification for a pivot table. */
export interface PivotValueConfig {
  /** Source entity field name (`'*'` allowed for `'count'`). */
  Field: string;
  /** Aggregate operation to apply. */
  Op: PivotAggregateOp;
  /** Optional display label (defaults to `Op(Field)`). */
  Label?: string;
}

/**
 * Configuration for {@link PivotAggregatorEngine.Build}.
 */
export interface PivotConfig {
  /** Entity fields forming row group dimensions (empty array produces a single summary row). */
  RowFields: readonly string[];
  /** Entity fields forming column group dimensions (empty array produces a single `'Total'` column). */
  ColumnFields: readonly string[];
  /** Value aggregations computed per `(row, column)` cell. */
  Values: readonly PivotValueConfig[];
  /** Label used for null/blank dimension keys (default `'(Blank)'`). */
  BlankLabel?: string;
}

/**
 * Aggregated row inside a {@link PivotTableProjection}.
 */
export interface PivotRow {
  /** Stable serialized row key. */
  Key: string;
  /** Dimension values corresponding 1:1 to `RowFields`. */
  RowLabels: string[];
  /** Map from serialized column key to metric-keyed aggregate values (`label -> number | null`). */
  Cells: ReadonlyMap<string, Record<string, number | null>>;
  /** Row-level totals across all columns, keyed by metric label. */
  RowTotals: Record<string, number | null>;
}

/**
 * Cross-tabulated pivot table result produced by {@link PivotAggregatorEngine.Build}.
 */
export interface PivotTableProjection {
  /** Permitted row fields included in the projection. */
  RowFields: string[];
  /** Permitted column fields included in the projection. */
  ColumnFields: string[];
  /** Ordered metric labels matching each `PivotValueConfig`. */
  MetricLabels: string[];
  /** Ordered distinct serialized column keys. */
  ColumnKeys: string[];
  /** Dimension tuple labels parallel to `ColumnKeys`. */
  ColumnHeaders: string[][];
  /** Ordered pivot rows. */
  Rows: PivotRow[];
  /** Column totals across all rows, keyed by column key -> metric label. */
  ColumnTotals: ReadonlyMap<string, Record<string, number | null>>;
  /** Grand totals across the entire input set, keyed by metric label. */
  GrandTotals: Record<string, number | null>;
  /** Number of input records processed. */
  TotalInputRecords: number;
  /** Field names omitted due to FLS read denial. */
  OmittedFlsFields: string[];
}

interface MetricAccumulator {
  Count: number;
  NumericCount: number;
  Sum: number;
  Min: number | null;
  Max: number | null;
  DistinctValues: Set<string>;
}

const KEY_SEPARATOR = '\u001f';

/**
 * Framework-agnostic L0 pivot cross-tabulation engine.
 * Computes exact weighted averages, distinct counts, min/max, row totals, column totals,
 * and grand totals from raw observations while omitting FLS-denied fields.
 */
export class PivotAggregatorEngine {
  /**
   * Builds a {@link PivotTableProjection} over `records`.
   */
  public static Build(
    records: readonly ViewingRecord[],
    config: PivotConfig,
    entityInfo?: EntityInfo | null,
    user?: UserInfo | null
  ): PivotTableProjection {
    const blankLabel = config.BlankLabel ?? '(Blank)';
    const denied = entityInfo && user ? entityInfo.GetDeniedReadFields(user) : new Set<string>();
    const omittedFlsFields: string[] = [];

    const rowFields = this.filterPermittedFields(config.RowFields, denied, omittedFlsFields);
    const colFields = this.filterPermittedFields(config.ColumnFields, denied, omittedFlsFields);
    const values = config.Values.filter((v) => {
      if (v.Field !== '*' && denied.has(v.Field.trim().toLowerCase())) {
        omittedFlsFields.push(v.Field);
        return false;
      }
      return true;
    });

    const metricLabels = values.map((v) => this.resolveMetricLabel(v));

    const rowLabelsMap = new Map<string, string[]>();
    const colLabelsMap = new Map<string, string[]>();
    const cellAccumulators = new Map<string, Map<string, MetricAccumulator[]>>();
    const rowTotalAccumulators = new Map<string, MetricAccumulator[]>();
    const colTotalAccumulators = new Map<string, MetricAccumulator[]>();
    const grandTotalAccumulators = this.createAccumulatorTuple(values.length);

    for (const record of records) {
      const rTuple =
        rowFields.length > 0
          ? rowFields.map((f) => this.formatDimension(record[f], blankLabel))
          : ['All'];
      const cTuple =
        colFields.length > 0
          ? colFields.map((f) => this.formatDimension(record[f], blankLabel))
          : ['Total'];

      const rKey = rTuple.join(KEY_SEPARATOR);
      const cKey = cTuple.join(KEY_SEPARATOR);

      if (!rowLabelsMap.has(rKey)) {
        rowLabelsMap.set(rKey, rTuple);
        rowTotalAccumulators.set(rKey, this.createAccumulatorTuple(values.length));
        cellAccumulators.set(rKey, new Map<string, MetricAccumulator[]>());
      }
      if (!colLabelsMap.has(cKey)) {
        colLabelsMap.set(cKey, cTuple);
        colTotalAccumulators.set(cKey, this.createAccumulatorTuple(values.length));
      }

      const rowCells = cellAccumulators.get(rKey)!;
      let cellAccs = rowCells.get(cKey);
      if (!cellAccs) {
        cellAccs = this.createAccumulatorTuple(values.length);
        rowCells.set(cKey, cellAccs);
      }

      const rowTotals = rowTotalAccumulators.get(rKey)!;
      const colTotals = colTotalAccumulators.get(cKey)!;

      values.forEach((metric, idx) => {
        const raw = metric.Field === '*' ? 1 : record[metric.Field];
        this.pushObservation(cellAccs![idx], raw);
        this.pushObservation(rowTotals[idx], raw);
        this.pushObservation(colTotals[idx], raw);
        this.pushObservation(grandTotalAccumulators[idx], raw);
      });
    }

    const sortedColEntries = Array.from(colLabelsMap.entries()).sort(([a], [b]) => a.localeCompare(b));
    const columnKeys = sortedColEntries.map(([k]) => k);
    const columnHeaders = sortedColEntries.map(([, tuple]) => tuple);

    const sortedRowEntries = Array.from(rowLabelsMap.entries()).sort(([a], [b]) => a.localeCompare(b));
    const rows: PivotRow[] = sortedRowEntries.map(([rKey, rTuple]) => {
      const rowCellMap = cellAccumulators.get(rKey)!;
      const finalizedCells = new Map<string, Record<string, number | null>>();
      for (const cKey of columnKeys) {
        const accs = rowCellMap.get(cKey);
        finalizedCells.set(cKey, accs ? this.finalizeTuple(accs, values, metricLabels) : this.emptyMetricRecord(metricLabels));
      }
      const rowTotals = this.finalizeTuple(rowTotalAccumulators.get(rKey)!, values, metricLabels);
      return {
        Key: rKey,
        RowLabels: rTuple,
        Cells: finalizedCells,
        RowTotals: rowTotals,
      };
    });

    const columnTotals = new Map<string, Record<string, number | null>>();
    for (const cKey of columnKeys) {
      columnTotals.set(cKey, this.finalizeTuple(colTotalAccumulators.get(cKey)!, values, metricLabels));
    }

    const grandTotals = this.finalizeTuple(grandTotalAccumulators, values, metricLabels);

    return {
      RowFields: rowFields,
      ColumnFields: colFields,
      MetricLabels: metricLabels,
      ColumnKeys: columnKeys,
      ColumnHeaders: columnHeaders,
      Rows: rows,
      ColumnTotals: columnTotals,
      GrandTotals: grandTotals,
      TotalInputRecords: records.length,
      OmittedFlsFields: Array.from(new Set(omittedFlsFields)),
    };
  }

  private static filterPermittedFields(
    fields: readonly string[],
    denied: ReadonlySet<string>,
    omittedOut: string[]
  ): string[] {
    const out: string[] = [];
    for (const f of fields) {
      if (denied.has(f.trim().toLowerCase())) {
        omittedOut.push(f);
      } else {
        out.push(f);
      }
    }
    return out;
  }

  private static resolveMetricLabel(metric: PivotValueConfig): string {
    return metric.Label?.trim() || `${metric.Op.toUpperCase()}(${metric.Field})`;
  }

  private static formatDimension(value: ViewingFieldValue, blankLabel: string): string {
    if (value === null || value === undefined) return blankLabel;
    if (value instanceof Date) return value.toISOString();
    const str = String(value).trim();
    return str.length > 0 ? str : blankLabel;
  }

  private static createAccumulatorTuple(count: number): MetricAccumulator[] {
    return Array.from({ length: count }, () => ({
      Count: 0,
      NumericCount: 0,
      Sum: 0,
      Min: null,
      Max: null,
      DistinctValues: new Set<string>(),
    }));
  }

  private static pushObservation(acc: MetricAccumulator, raw: ViewingFieldValue): void {
    acc.Count++;
    if (raw !== null && raw !== undefined && raw !== '') {
      acc.DistinctValues.add(raw instanceof Date ? raw.toISOString() : String(raw));
      const num = typeof raw === 'number' ? raw : typeof raw === 'boolean' ? (raw ? 1 : 0) : Number(raw);
      if (Number.isFinite(num)) {
        acc.NumericCount++;
        acc.Sum += num;
        acc.Min = acc.Min === null ? num : Math.min(acc.Min, num);
        acc.Max = acc.Max === null ? num : Math.max(acc.Max, num);
      }
    }
  }

  private static finalizeTuple(
    accs: readonly MetricAccumulator[],
    values: readonly PivotValueConfig[],
    labels: readonly string[]
  ): Record<string, number | null> {
    const out: Record<string, number | null> = {};
    values.forEach((metric, idx) => {
      out[labels[idx]] = this.finalizeSingle(accs[idx], metric.Op);
    });
    return out;
  }

  private static finalizeSingle(acc: MetricAccumulator, op: PivotAggregateOp): number | null {
    switch (op) {
      case 'count':
        return acc.Count;
      case 'count_distinct':
        return acc.DistinctValues.size;
      case 'sum':
        return acc.NumericCount > 0 ? acc.Sum : null;
      case 'avg':
        return acc.NumericCount > 0 ? acc.Sum / acc.NumericCount : null;
      case 'min':
        return acc.Min;
      case 'max':
        return acc.Max;
    }
  }

  private static emptyMetricRecord(labels: readonly string[]): Record<string, number | null> {
    const out: Record<string, number | null> = {};
    for (const label of labels) {
      out[label] = null;
    }
    return out;
  }
}
