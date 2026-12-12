import { EntityInfo, IsDateOnlySQLType, UserInfo } from '@memberjunction/core';
import type { ChartDateBucket } from './chart-series.engine.js';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';
import { SafeFormatCurrency } from '../types/view-config-schemas.js';

/** Aggregation functions supported by {@link PivotAggregatorEngine}. */
export type PivotAggregateOp = 'sum' | 'avg' | 'count' | 'count_distinct' | 'min' | 'max';

/** Display transformation applied to computed pivot cells. */
export type PivotShowAs = 'value' | 'percent_of_row' | 'percent_of_col' | 'percent_of_total';

/** Number formatting preset for pivot & analytical cells. */
export type PivotNumberFormat = 'number' | 'currency' | 'percent' | 'compact' | 'integer';

/** Value-field metric specification for a pivot table. */
export interface PivotValueConfig {
  /** Source entity field name (`'*'` allowed for `'count'`). */
  Field: string;
  /** Aggregate operation to apply. */
  Op: PivotAggregateOp;
  /** Optional display label (defaults to `Op(Field)`). */
  Label?: string;
  /** Optional relative percentage display mode (default `'value'`). */
  ShowAs?: PivotShowAs;
  /** Optional numeric format preset (default `'number'`). */
  Format?: PivotNumberFormat;
  /** Currency ISO code when `Format === 'currency'` (default `'USD'`). */
  CurrencyCode?: string;
  /** Optional explicit decimal places. */
  Decimals?: number;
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
  /** When true and `RowFields.length > 1`, emits collapsible parent subtotal rows (default `false` for backward compat). */
  ShowSubtotals?: boolean;
  /** Serialized parent row keys currently collapsed in multi-level row hierarchies. */
  CollapsedRowKeys?: readonly string[];
  /** Optional date bucketing granularity per dimension field name. */
  DateBuckets?: Readonly<Record<string, ChartDateBucket>>;
  /** Optional sort direction across sibling rows (default `'asc'`). */
  SortDirection?: 'asc' | 'desc';
}

/**
 * Aggregated row inside a {@link PivotTableProjection}.
 */
export interface PivotRow {
  /** Stable serialized row key. */
  Key: string;
  /** Dimension values corresponding to `RowFields` (prefix tuple for subtotal rows). */
  RowLabels: string[];
  /** Zero-based hierarchy depth (`0` = top-level row/group, `1` = second level, etc.). */
  Depth: number;
  /** Parent subtotal row key when `Depth > 0` and `ShowSubtotals` is enabled, else `null`. */
  ParentKey: string | null;
  /** True when this row is an intermediate hierarchy subtotal row. */
  IsSubtotal: boolean;
  /** True when this subtotal row has child rows underneath it. */
  HasChildren: boolean;
  /** True when this subtotal row is collapsed (its descendants are hidden). */
  IsCollapsed: boolean;
  /** Map from serialized column key to metric-keyed aggregate values (`label -> number | null`). */
  Cells: ReadonlyMap<string, Record<string, number | null>>;
  /** Map from serialized column key to display-transformed (`ShowAs`) values (`label -> number | null`). */
  DisplayCells: ReadonlyMap<string, Record<string, number | null>>;
  /** Row-level totals across all columns, keyed by metric label. */
  RowTotals: Record<string, number | null>;
  /** Display-transformed row totals (`ShowAs`) keyed by metric label. */
  DisplayRowTotals: Record<string, number | null>;
}

/** Min/max numeric bounds for a single metric across leaf cells (used by Heatmap & Data Bars). */
export interface PivotMetricBounds {
  Min: number;
  Max: number;
}

/** Flat rectangular export representation produced by {@link PivotAggregatorEngine.FlattenToExportMatrix}. */
export interface PivotExportMatrix {
  Headers: string[];
  Rows: Array<Array<string | number | null>>;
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
  /** Metric configurations aligned 1:1 with `MetricLabels`. */
  MetricConfigs: PivotValueConfig[];
  /** Ordered distinct serialized column keys. */
  ColumnKeys: string[];
  /** Dimension tuple labels parallel to `ColumnKeys`. */
  ColumnHeaders: string[][];
  /** Ordered pivot rows (including collapsible parent subtotals when `ShowSubtotals` is true). */
  Rows: PivotRow[];
  /** Column totals across all rows, keyed by column key -> metric label. */
  ColumnTotals: ReadonlyMap<string, Record<string, number | null>>;
  /** Display-transformed column totals keyed by column key -> metric label. */
  DisplayColumnTotals: ReadonlyMap<string, Record<string, number | null>>;
  /** Grand totals across the entire input set, keyed by metric label. */
  GrandTotals: Record<string, number | null>;
  /** Display-transformed (`ShowAs`) grand totals keyed by metric label (e.g. `1.0` for `%` modes). */
  DisplayGrandTotals: Record<string, number | null>;
  /** Min/max bounds per metric label across leaf display cells (for heatmap/data-bar scaling). */
  MetricBounds: Readonly<Record<string, PivotMetricBounds>>;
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
 * Computes exact weighted averages, distinct counts, min/max, multi-level collapsible
 * row hierarchies with parent subtotals, `% of Row / Column / Grand Total` display modes,
 * heatmap/data-bar metric bounds, and `.xlsx`/`.csv` matrix flattening while omitting FLS-denied fields.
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
    const dateOnlyFieldSet = this.buildDateOnlyFieldSet(entityInfo);
    const dateBucketsLower = this.normalizeDateBuckets(config.DateBuckets);

    const rowLabelsMap = new Map<string, string[]>();
    const colLabelsMap = new Map<string, string[]>();
    const cellAccumulators = new Map<string, Map<string, MetricAccumulator[]>>();
    const rowTotalAccumulators = new Map<string, MetricAccumulator[]>();
    const colTotalAccumulators = new Map<string, MetricAccumulator[]>();
    const grandTotalAccumulators = this.createAccumulatorTuple(values.length);

    // Subtotal accumulators for multi-level hierarchies (depth 0..rowFields.length-2)
    const showSubtotals = Boolean(config.ShowSubtotals && rowFields.length > 1);
    const subtotalLabelsMap = new Map<string, string[]>();
    const subtotalCellAccs = new Map<string, Map<string, MetricAccumulator[]>>();
    const subtotalRowAccs = new Map<string, MetricAccumulator[]>();

    for (const record of records) {
      const rTuple =
        rowFields.length > 0
          ? rowFields.map((f) => this.formatDimension(record[f], f, blankLabel, dateBucketsLower, dateOnlyFieldSet))
          : ['All'];
      const cTuple =
        colFields.length > 0
          ? colFields.map((f) => this.formatDimension(record[f], f, blankLabel, dateBucketsLower, dateOnlyFieldSet))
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

      // Accumulate parent prefix subtotals when ShowSubtotals is enabled
      const activeSubtotalRefs: Array<{ cell: MetricAccumulator[]; row: MetricAccumulator[] }> = [];
      if (showSubtotals) {
        for (let depth = 1; depth < rTuple.length; depth++) {
          const prefixTuple = rTuple.slice(0, depth);
          const prefixKey = prefixTuple.join(KEY_SEPARATOR);
          if (!subtotalLabelsMap.has(prefixKey)) {
            subtotalLabelsMap.set(prefixKey, prefixTuple);
            subtotalRowAccs.set(prefixKey, this.createAccumulatorTuple(values.length));
            subtotalCellAccs.set(prefixKey, new Map<string, MetricAccumulator[]>());
          }
          const subMap = subtotalCellAccs.get(prefixKey)!;
          let subCell = subMap.get(cKey);
          if (!subCell) {
            subCell = this.createAccumulatorTuple(values.length);
            subMap.set(cKey, subCell);
          }
          activeSubtotalRefs.push({ cell: subCell, row: subtotalRowAccs.get(prefixKey)! });
        }
      }

      values.forEach((metric, idx) => {
        const raw = metric.Field === '*' ? 1 : record[metric.Field];
        this.pushObservation(cellAccs![idx], raw);
        this.pushObservation(rowTotals[idx], raw);
        this.pushObservation(colTotals[idx], raw);
        this.pushObservation(grandTotalAccumulators[idx], raw);
        for (const subRef of activeSubtotalRefs) {
          this.pushObservation(subRef.cell[idx], raw);
          this.pushObservation(subRef.row[idx], raw);
        }
      });
    }

    const sortDirMult = config.SortDirection === 'desc' ? -1 : 1;
    const sortedColEntries = Array.from(colLabelsMap.entries()).sort(([a], [b]) => a.localeCompare(b));
    const columnKeys = sortedColEntries.map(([k]) => k);
    const columnHeaders = sortedColEntries.map(([, tuple]) => tuple);

    const columnTotals = new Map<string, Record<string, number | null>>();
    for (const cKey of columnKeys) {
      columnTotals.set(cKey, this.finalizeTuple(colTotalAccumulators.get(cKey)!, values, metricLabels));
    }
    const grandTotals = this.finalizeTuple(grandTotalAccumulators, values, metricLabels);
    const displayGrandTotals = this.applyShowAs(
      grandTotals,
      grandTotals,
      grandTotals,
      grandTotals,
      values,
      metricLabels
    );

    const displayColumnTotals = new Map<string, Record<string, number | null>>();
    for (const cKey of columnKeys) {
      const colRaw = columnTotals.get(cKey)!;
      displayColumnTotals.set(
        cKey,
        this.applyShowAs(colRaw, grandTotals, colRaw, grandTotals, values, metricLabels)
      );
    }

    const sortedRowEntries = Array.from(rowLabelsMap.entries()).sort(
      ([a], [b]) => a.localeCompare(b) * sortDirMult
    );

    const collapsedSet = new Set(config.CollapsedRowKeys ?? []);
    const rows: PivotRow[] = [];
    const emittedSubtotals = new Set<string>();

    for (const [rKey, rTuple] of sortedRowEntries) {
      if (showSubtotals) {
        let ancestorCollapsed = false;
        for (let depth = 1; depth < rTuple.length; depth++) {
          const prefixTuple = rTuple.slice(0, depth);
          const prefixKey = prefixTuple.join(KEY_SEPARATOR);
          const parentKey = depth > 1 ? rTuple.slice(0, depth - 1).join(KEY_SEPARATOR) : null;
          const isCollapsed = collapsedSet.has(prefixKey);

          if (!ancestorCollapsed && !emittedSubtotals.has(prefixKey)) {
            emittedSubtotals.add(prefixKey);
            rows.push(
              this.finalizePivotRow(
                prefixKey,
                prefixTuple,
                depth - 1,
                parentKey,
                true,
                true,
                isCollapsed,
                columnKeys,
                subtotalCellAccs.get(prefixKey)!,
                subtotalRowAccs.get(prefixKey)!,
                columnTotals,
                grandTotals,
                values,
                metricLabels
              )
            );
          }

          if (isCollapsed) {
            ancestorCollapsed = true;
          }
        }
        if (ancestorCollapsed) {
          continue;
        }
      }

      const leafDepth = showSubtotals ? rTuple.length - 1 : 0;
      const leafParentKey = showSubtotals && rTuple.length > 1
        ? rTuple.slice(0, rTuple.length - 1).join(KEY_SEPARATOR)
        : null;

      rows.push(
        this.finalizePivotRow(
          rKey,
          rTuple,
          leafDepth,
          leafParentKey,
          false,
          false,
          false,
          columnKeys,
          cellAccumulators.get(rKey)!,
          rowTotalAccumulators.get(rKey)!,
          columnTotals,
          grandTotals,
          values,
          metricLabels
        )
      );
    }

    const metricBounds = this.computeMetricBounds(rows, columnKeys, metricLabels);

    return {
      RowFields: rowFields,
      ColumnFields: colFields,
      MetricLabels: metricLabels,
      MetricConfigs: [...values],
      ColumnKeys: columnKeys,
      ColumnHeaders: columnHeaders,
      Rows: rows,
      ColumnTotals: columnTotals,
      DisplayColumnTotals: displayColumnTotals,
      GrandTotals: grandTotals,
      DisplayGrandTotals: displayGrandTotals,
      MetricBounds: metricBounds,
      TotalInputRecords: records.length,
      OmittedFlsFields: Array.from(new Set(omittedFlsFields)),
    };
  }

  /**
   * Formats a numeric pivot cell value according to its {@link PivotValueConfig} preset.
   */
  public static FormatValue(
    value: number | null | undefined,
    metric?: PivotValueConfig
  ): string {
    if (value === null || value === undefined || !Number.isFinite(value)) {
      return '—';
    }
    const showAs = metric?.ShowAs ?? 'value';
    if (showAs !== 'value' || metric?.Format === 'percent') {
      const decimals = metric?.Decimals ?? 1;
      const pct = showAs !== 'value' ? value * 100 : value;
      return `${pct.toFixed(decimals)}%`;
    }
    switch (metric?.Format) {
      case 'currency':
        return SafeFormatCurrency(value, metric.CurrencyCode, 'en-US', metric.Decimals ?? 0);
      case 'compact':
        return new Intl.NumberFormat('en-US', {
          notation: 'compact',
          maximumFractionDigits: metric.Decimals ?? 1,
        }).format(value);
      case 'integer':
        return Math.round(value).toLocaleString('en-US');
      case 'number':
      default:
        return Number.isInteger(value)
          ? value.toLocaleString('en-US')
          : value.toLocaleString('en-US', { maximumFractionDigits: metric?.Decimals ?? 2 });
    }
  }

  /**
   * Flattens a {@link PivotTableProjection} into a rectangular table ready for CSV or `.xlsx` export.
   * Ensures `GrandTotals` use the same `ShowAs` display transformation as body cells and guarantees
   * every exported header key is unique (disambiguating synthetic `"Total"` columns when a data column
   * or row header already uses that label).
   */
  public static FlattenToExportMatrix(
    projection: PivotTableProjection,
    includeGrandTotalRow: boolean = true
  ): PivotExportMatrix {
    const rowHeaderLabels = projection.RowFields.length > 0 ? projection.RowFields : ['Group'];
    const headers: string[] = [];
    const usedHeadersLower = new Set<string>();

    const appendUniqueHeader = (candidate: string, isSummaryTotal: boolean): void => {
      const base = candidate.trim() || 'Column';
      if (!usedHeadersLower.has(base.toLowerCase())) {
        usedHeadersLower.add(base.toLowerCase());
        headers.push(base);
        return;
      }
      if (isSummaryTotal) {
        const summaryCandidate = `${base} (Summary)`;
        if (!usedHeadersLower.has(summaryCandidate.toLowerCase())) {
          usedHeadersLower.add(summaryCandidate.toLowerCase());
          headers.push(summaryCandidate);
          return;
        }
      }
      let suffix = 2;
      let next = `${base} (${suffix})`;
      while (usedHeadersLower.has(next.toLowerCase())) {
        suffix++;
        next = `${base} (${suffix})`;
      }
      usedHeadersLower.add(next.toLowerCase());
      headers.push(next);
    };

    for (const label of rowHeaderLabels) {
      appendUniqueHeader(label, false);
    }

    const multiMetric = projection.MetricLabels.length > 1;
    for (let c = 0; c < projection.ColumnKeys.length; c++) {
      const colName = projection.ColumnHeaders[c]?.join(' / ') || projection.ColumnKeys[c];
      for (const label of projection.MetricLabels) {
        appendUniqueHeader(multiMetric ? `${colName} — ${label}` : colName, false);
      }
    }
    for (const label of projection.MetricLabels) {
      appendUniqueHeader(multiMetric ? `Total — ${label}` : 'Total', true);
    }

    const outRows: Array<Array<string | number | null>> = [];
    for (const row of projection.Rows) {
      const line: Array<string | number | null> = [];
      for (let i = 0; i < rowHeaderLabels.length; i++) {
        const lbl = row.RowLabels[i] ?? (row.IsSubtotal && i === row.RowLabels.length ? 'Subtotal' : '');
        line.push(lbl);
      }
      for (const cKey of projection.ColumnKeys) {
        const cell = row.DisplayCells.get(cKey);
        for (const label of projection.MetricLabels) {
          line.push(cell?.[label] ?? null);
        }
      }
      for (const label of projection.MetricLabels) {
        line.push(row.DisplayRowTotals[label] ?? null);
      }
      outRows.push(line);
    }

    if (includeGrandTotalRow && projection.Rows.length > 0) {
      const displayGrandTotals =
        projection.DisplayGrandTotals ??
        this.applyShowAs(
          projection.GrandTotals,
          projection.GrandTotals,
          projection.GrandTotals,
          projection.GrandTotals,
          projection.MetricConfigs,
          projection.MetricLabels
        );
      const totalLine: Array<string | number | null> = rowHeaderLabels.map((_, idx) =>
        idx === 0 ? 'Grand Total' : ''
      );
      for (const cKey of projection.ColumnKeys) {
        const colTot = projection.DisplayColumnTotals.get(cKey);
        for (const label of projection.MetricLabels) {
          totalLine.push(colTot?.[label] ?? null);
        }
      }
      for (const label of projection.MetricLabels) {
        totalLine.push(displayGrandTotals[label] ?? null);
      }
      outRows.push(totalLine);
    }

    return { Headers: headers, Rows: outRows };
  }

  private static finalizePivotRow(
    key: string,
    rowLabels: string[],
    depth: number,
    parentKey: string | null,
    isSubtotal: boolean,
    hasChildren: boolean,
    isCollapsed: boolean,
    columnKeys: readonly string[],
    rowCellMap: ReadonlyMap<string, MetricAccumulator[]>,
    rowTotalAccs: readonly MetricAccumulator[],
    columnTotals: ReadonlyMap<string, Record<string, number | null>>,
    grandTotals: Record<string, number | null>,
    values: readonly PivotValueConfig[],
    metricLabels: readonly string[]
  ): PivotRow {
    const finalizedCells = new Map<string, Record<string, number | null>>();
    const displayCells = new Map<string, Record<string, number | null>>();
    const rowTotals = this.finalizeTuple(rowTotalAccs, values, metricLabels);
    const displayRowTotals = this.applyShowAs(rowTotals, rowTotals, grandTotals, grandTotals, values, metricLabels);

    for (const cKey of columnKeys) {
      const accs = rowCellMap.get(cKey);
      const rawCell = accs ? this.finalizeTuple(accs, values, metricLabels) : this.emptyMetricRecord(metricLabels);
      finalizedCells.set(cKey, rawCell);
      const colTot = columnTotals.get(cKey) ?? this.emptyMetricRecord(metricLabels);
      displayCells.set(cKey, this.applyShowAs(rawCell, rowTotals, colTot, grandTotals, values, metricLabels));
    }

    return {
      Key: key,
      RowLabels: rowLabels,
      Depth: depth,
      ParentKey: parentKey,
      IsSubtotal: isSubtotal,
      HasChildren: hasChildren,
      IsCollapsed: isCollapsed,
      Cells: finalizedCells,
      DisplayCells: displayCells,
      RowTotals: rowTotals,
      DisplayRowTotals: displayRowTotals,
    };
  }

  private static applyShowAs(
    raw: Record<string, number | null>,
    rowTotal: Record<string, number | null>,
    colTotal: Record<string, number | null>,
    grandTotal: Record<string, number | null>,
    values: readonly PivotValueConfig[],
    labels: readonly string[]
  ): Record<string, number | null> {
    const out: Record<string, number | null> = {};
    values.forEach((metric, idx) => {
      const label = labels[idx];
      const val = raw[label];
      if (val === null || val === undefined) {
        out[label] = null;
        return;
      }
      switch (metric.ShowAs) {
        case 'percent_of_row': {
          const denom = rowTotal[label];
          out[label] = denom && denom !== 0 ? val / denom : null;
          break;
        }
        case 'percent_of_col': {
          const denom = colTotal[label];
          out[label] = denom && denom !== 0 ? val / denom : null;
          break;
        }
        case 'percent_of_total': {
          const denom = grandTotal[label];
          out[label] = denom && denom !== 0 ? val / denom : null;
          break;
        }
        case 'value':
        default:
          out[label] = val;
      }
    });
    return out;
  }

  private static computeMetricBounds(
    rows: readonly PivotRow[],
    columnKeys: readonly string[],
    metricLabels: readonly string[]
  ): Record<string, PivotMetricBounds> {
    const bounds: Record<string, PivotMetricBounds> = {};
    for (const label of metricLabels) {
      let min = Infinity;
      let max = -Infinity;
      for (const row of rows) {
        if (row.IsSubtotal) continue;
        for (const cKey of columnKeys) {
          const val = row.DisplayCells.get(cKey)?.[label];
          if (typeof val === 'number' && Number.isFinite(val)) {
            if (val < min) min = val;
            if (val > max) max = val;
          }
        }
      }
      bounds[label] = {
        Min: Number.isFinite(min) ? min : 0,
        Max: Number.isFinite(max) ? max : 0,
      };
    }
    return bounds;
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

  private static buildDateOnlyFieldSet(entityInfo: EntityInfo | null | undefined): Set<string> {
    const set = new Set<string>();
    if (!entityInfo?.Fields) return set;
    for (const f of entityInfo.Fields) {
      if (IsDateOnlySQLType(f.Type)) {
        set.add(f.Name.toLowerCase());
      }
    }
    return set;
  }

  private static normalizeDateBuckets(
    raw: Readonly<Record<string, ChartDateBucket>> | undefined
  ): Map<string, ChartDateBucket> {
    const map = new Map<string, ChartDateBucket>();
    if (!raw) return map;
    for (const [k, v] of Object.entries(raw)) {
      if (v) map.set(k.trim().toLowerCase(), v);
    }
    return map;
  }

  private static resolveMetricLabel(metric: PivotValueConfig): string {
    return metric.Label?.trim() || `${metric.Op.toUpperCase()}(${metric.Field})`;
  }

  private static formatDimension(
    value: ViewingFieldValue,
    fieldName: string,
    blankLabel: string,
    dateBuckets: ReadonlyMap<string, ChartDateBucket>,
    dateOnlyFields: ReadonlySet<string>
  ): string {
    if (value === null || value === undefined) return blankLabel;
    const bucket = dateBuckets.get(fieldName.toLowerCase());
    if (bucket) {
      const date = value instanceof Date ? value : new Date(String(value));
      if (!Number.isNaN(date.getTime())) {
        const dateOnly = dateOnlyFields.has(fieldName.toLowerCase());
        const year = dateOnly ? date.getUTCFullYear() : date.getFullYear();
        const month = dateOnly ? date.getUTCMonth() : date.getMonth();
        const day = dateOnly ? date.getUTCDate() : date.getDate();
        switch (bucket) {
          case 'year':
            return String(year);
          case 'quarter':
            return `${year}-Q${Math.floor(month / 3) + 1}`;
          case 'month':
            return `${year}-${String(month + 1).padStart(2, '0')}`;
          case 'week': {
            const d = new Date(year, month, day);
            d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
            return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
          }
          case 'day':
            return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        }
      }
    }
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
