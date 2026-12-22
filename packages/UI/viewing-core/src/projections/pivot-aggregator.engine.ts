import { EntityInfo, IsDateOnlySQLType, UserInfo } from '@memberjunction/core';
import { FormatDateBucket, type ChartDateBucket } from './chart-series.engine.js';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';
import { CreateCurrencyFormatter } from '../types/view-config-schemas.js';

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
  /** Map from serialized column key to index-aligned raw aggregate values (lossless with duplicate metric labels). */
  CellValues: ReadonlyMap<string, Array<number | null>>;
  /** Map from serialized column key to index-aligned display-transformed (`ShowAs`) values (lossless with duplicate metric labels). */
  DisplayCellValues: ReadonlyMap<string, Array<number | null>>;
  /** Row-level totals across all columns, keyed by metric label. */
  RowTotals: Record<string, number | null>;
  /** Display-transformed row totals (`ShowAs`) keyed by metric label. */
  DisplayRowTotals: Record<string, number | null>;
  /** Index-aligned row-level raw totals across all columns. */
  RowTotalValues: Array<number | null>;
  /** Index-aligned display-transformed (`ShowAs`) row totals across all columns. */
  DisplayRowTotalValues: Array<number | null>;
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
  /** Index-aligned column raw totals keyed by column key (lossless with duplicate metric labels). */
  ColumnTotalValues: ReadonlyMap<string, Array<number | null>>;
  /** Index-aligned display-transformed (`ShowAs`) column totals keyed by column key. */
  DisplayColumnTotalValues: ReadonlyMap<string, Array<number | null>>;
  /** Grand totals across the entire input set, keyed by metric label. */
  GrandTotals: Record<string, number | null>;
  /** Display-transformed (`ShowAs`) grand totals keyed by metric label (e.g. `1.0` for `%` modes). */
  DisplayGrandTotals: Record<string, number | null>;
  /** Index-aligned grand raw totals across the entire input set. */
  GrandTotalValues: Array<number | null>;
  /** Index-aligned display-transformed (`ShowAs`) grand totals across the entire input set. */
  DisplayGrandTotalValues: Array<number | null>;
  /** Min/max bounds per metric label across leaf display cells (for heatmap/data-bar scaling). */
  MetricBounds: Readonly<Record<string, PivotMetricBounds>>;
  /** Index-aligned min/max bounds across leaf display cells (lossless with duplicate metric labels). */
  MetricBoundsByIndex: PivotMetricBounds[];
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
  /** Distinct strings are consumed only by count_distinct, including subtotals. */
  DistinctValues: Set<string> | null;
}

const KEY_SEPARATOR = '\u001f';

/**
 * Framework-agnostic L0 pivot cross-tabulation engine.
 * Computes exact weighted averages, distinct counts, min/max, multi-level collapsible
 * row hierarchies with parent subtotals, `% of Row / Column / Grand Total` display modes,
 * heatmap/data-bar metric bounds, and `.xlsx`/`.csv` matrix flattening while omitting FLS-denied fields.
 */
export class PivotAggregatorEngine {
  // One formatter per live metric. The settings can be edited in place.
  private static readonly formatters = new WeakMap<PivotValueConfig, {
    Format: PivotValueConfig['Format'];
    Decimals: PivotValueConfig['Decimals'];
    CurrencyCode: PivotValueConfig['CurrencyCode'];
    Formatter: (value: number) => string;
  }>();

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
    const denied = entityInfo && user ? entityInfo.GetEffectiveDeniedReadFields(user) : new Set<string>();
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
    const grandTotalAccumulators = this.createAccumulatorTuple(values);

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
        rowTotalAccumulators.set(rKey, this.createAccumulatorTuple(values));
        cellAccumulators.set(rKey, new Map<string, MetricAccumulator[]>());
      }
      if (!colLabelsMap.has(cKey)) {
        colLabelsMap.set(cKey, cTuple);
        colTotalAccumulators.set(cKey, this.createAccumulatorTuple(values));
      }

      const rowCells = cellAccumulators.get(rKey)!;
      let cellAccs = rowCells.get(cKey);
      if (!cellAccs) {
        cellAccs = this.createAccumulatorTuple(values);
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
            subtotalRowAccs.set(prefixKey, this.createAccumulatorTuple(values));
            subtotalCellAccs.set(prefixKey, new Map<string, MetricAccumulator[]>());
          }
          const subMap = subtotalCellAccs.get(prefixKey)!;
          let subCell = subMap.get(cKey);
          if (!subCell) {
            subCell = this.createAccumulatorTuple(values);
            subMap.set(cKey, subCell);
          }
          activeSubtotalRefs.push({ cell: subCell, row: subtotalRowAccs.get(prefixKey)! });
        }
      }

      values.forEach((metric, idx) => {
        // A row count includes nulls and needs no value conversions.
        const raw = metric.Op === 'count' ? null : metric.Field === '*' ? 1 : record[metric.Field];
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

    const columnTotalValues = new Map<string, Array<number | null>>();
    const columnTotals = new Map<string, Record<string, number | null>>();
    for (const cKey of columnKeys) {
      const colVals = this.finalizeTupleValues(colTotalAccumulators.get(cKey)!, values);
      columnTotalValues.set(cKey, colVals);
      columnTotals.set(cKey, this.toMetricRecord(colVals, metricLabels));
    }
    const grandTotalValues = this.finalizeTupleValues(grandTotalAccumulators, values);
    const grandTotals = this.toMetricRecord(grandTotalValues, metricLabels);
    const displayGrandTotalValues = this.applyShowAsValues(
      grandTotalValues,
      grandTotalValues,
      grandTotalValues,
      grandTotalValues,
      values
    );
    const displayGrandTotals = this.toMetricRecord(displayGrandTotalValues, metricLabels);

    const displayColumnTotalValues = new Map<string, Array<number | null>>();
    const displayColumnTotals = new Map<string, Record<string, number | null>>();
    for (const cKey of columnKeys) {
      const colRawVals = columnTotalValues.get(cKey)!;
      const colDispVals = this.applyShowAsValues(
        colRawVals,
        grandTotalValues,
        colRawVals,
        grandTotalValues,
        values
      );
      displayColumnTotalValues.set(cKey, colDispVals);
      displayColumnTotals.set(cKey, this.toMetricRecord(colDispVals, metricLabels));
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
                columnTotalValues,
                grandTotalValues,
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
          columnTotalValues,
          grandTotalValues,
          values,
          metricLabels
        )
      );
    }

    const metricBoundsByIndex = this.computeMetricBoundsByIndex(rows, columnKeys, values.length);
    const metricBounds = this.toMetricBoundsRecord(metricBoundsByIndex, metricLabels);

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
      ColumnTotalValues: columnTotalValues,
      DisplayColumnTotalValues: displayColumnTotalValues,
      GrandTotals: grandTotals,
      DisplayGrandTotals: displayGrandTotals,
      GrandTotalValues: grandTotalValues,
      DisplayGrandTotalValues: displayGrandTotalValues,
      MetricBounds: metricBounds,
      MetricBoundsByIndex: metricBoundsByIndex,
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
    if (metric?.Format === 'integer') return Math.round(value).toLocaleString('en-US');
    if (metric?.Format !== 'compact' && metric?.Format !== 'currency' && Number.isInteger(value)) {
      return value.toLocaleString('en-US');
    }
    if (!metric) return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
    const formatter = PivotAggregatorEngine.formatterFor(metric);
    return formatter ? formatter(value) : value.toLocaleString('en-US');
  }

  private static formatterFor(metric: PivotValueConfig): ((value: number) => string) | undefined {
    const cached = this.formatters.get(metric);
    const { Format, Decimals, CurrencyCode } = metric;
    if (cached && cached.Format === Format && cached.Decimals === Decimals && cached.CurrencyCode === CurrencyCode) {
      return cached.Formatter;
    }
    const formatter = Format === 'currency'
      ? CreateCurrencyFormatter(CurrencyCode, 'en-US', Decimals ?? 0)
      : new Intl.NumberFormat('en-US', Format === 'compact'
        ? { notation: 'compact', maximumFractionDigits: Decimals ?? 1 }
        : { maximumFractionDigits: Decimals ?? 2 }).format;
    if (formatter) this.formatters.set(metric, { Format, Decimals, CurrencyCode, Formatter: formatter });
    return formatter;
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

    const metricCount = projection.MetricLabels.length;
    const outRows: Array<Array<string | number | null>> = [];
    for (const row of projection.Rows) {
      const line: Array<string | number | null> = [];
      for (let i = 0; i < rowHeaderLabels.length; i++) {
        const lbl = row.RowLabels[i] ?? (row.IsSubtotal && i === row.RowLabels.length ? 'Subtotal' : '');
        line.push(lbl);
      }
      for (const cKey of projection.ColumnKeys) {
        const indexedCell = row.DisplayCellValues?.get(cKey);
        const fallbackCell = row.DisplayCells.get(cKey);
        for (let mIdx = 0; mIdx < metricCount; mIdx++) {
          const val = indexedCell
            ? (indexedCell[mIdx] ?? null)
            : (fallbackCell?.[projection.MetricLabels[mIdx]] ?? null);
          line.push(val);
        }
      }
      for (let mIdx = 0; mIdx < metricCount; mIdx++) {
        const val = row.DisplayRowTotalValues
          ? (row.DisplayRowTotalValues[mIdx] ?? null)
          : (row.DisplayRowTotals[projection.MetricLabels[mIdx]] ?? null);
        line.push(val);
      }
      outRows.push(line);
    }

    if (includeGrandTotalRow && projection.Rows.length > 0) {
      const fallbackGrandRaw =
        projection.GrandTotalValues ??
        projection.MetricLabels.map((lbl) => projection.GrandTotals[lbl] ?? null);
      const displayGrandTotalValues =
        projection.DisplayGrandTotalValues ??
        this.applyShowAsValues(
          fallbackGrandRaw,
          fallbackGrandRaw,
          fallbackGrandRaw,
          fallbackGrandRaw,
          projection.MetricConfigs
        );
      const totalLine: Array<string | number | null> = rowHeaderLabels.map((_, idx) =>
        idx === 0 ? 'Grand Total' : ''
      );
      for (const cKey of projection.ColumnKeys) {
        const indexedColTot = projection.DisplayColumnTotalValues?.get(cKey);
        const fallbackColTot = projection.DisplayColumnTotals.get(cKey);
        for (let mIdx = 0; mIdx < metricCount; mIdx++) {
          const val = indexedColTot
            ? (indexedColTot[mIdx] ?? null)
            : (fallbackColTot?.[projection.MetricLabels[mIdx]] ?? null);
          totalLine.push(val);
        }
      }
      for (let mIdx = 0; mIdx < metricCount; mIdx++) {
        totalLine.push(displayGrandTotalValues[mIdx] ?? null);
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
    columnTotalValues: ReadonlyMap<string, Array<number | null>>,
    grandTotalValues: readonly (number | null)[],
    values: readonly PivotValueConfig[],
    metricLabels: readonly string[]
  ): PivotRow {
    const finalizedCells = new Map<string, Record<string, number | null>>();
    const displayCells = new Map<string, Record<string, number | null>>();
    const cellValues = new Map<string, Array<number | null>>();
    const displayCellValues = new Map<string, Array<number | null>>();

    const rowTotalValues = this.finalizeTupleValues(rowTotalAccs, values);
    const displayRowTotalValues = this.applyShowAsValues(
      rowTotalValues,
      rowTotalValues,
      grandTotalValues,
      grandTotalValues,
      values
    );
    const rowTotals = this.toMetricRecord(rowTotalValues, metricLabels);
    const displayRowTotals = this.toMetricRecord(displayRowTotalValues, metricLabels);

    for (const cKey of columnKeys) {
      const accs = rowCellMap.get(cKey);
      const rawCellVals = accs ? this.finalizeTupleValues(accs, values) : this.emptyMetricTuple(values.length);
      const colTotVals = columnTotalValues.get(cKey) ?? this.emptyMetricTuple(values.length);
      const dispCellVals = this.applyShowAsValues(
        rawCellVals,
        rowTotalValues,
        colTotVals,
        grandTotalValues,
        values
      );
      cellValues.set(cKey, rawCellVals);
      displayCellValues.set(cKey, dispCellVals);
      finalizedCells.set(cKey, this.toMetricRecord(rawCellVals, metricLabels));
      displayCells.set(cKey, this.toMetricRecord(dispCellVals, metricLabels));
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
      CellValues: cellValues,
      DisplayCellValues: displayCellValues,
      RowTotals: rowTotals,
      DisplayRowTotals: displayRowTotals,
      RowTotalValues: rowTotalValues,
      DisplayRowTotalValues: displayRowTotalValues,
    };
  }

  private static applyShowAsValues(
    raw: readonly (number | null)[],
    rowTotal: readonly (number | null)[],
    colTotal: readonly (number | null)[],
    grandTotal: readonly (number | null)[],
    values: readonly PivotValueConfig[]
  ): Array<number | null> {
    return values.map((metric, idx) => {
      const val = raw[idx];
      if (val === null || val === undefined) {
        return null;
      }
      switch (metric.ShowAs) {
        case 'percent_of_row': {
          const denom = rowTotal[idx];
          return denom && denom !== 0 ? val / denom : null;
        }
        case 'percent_of_col': {
          const denom = colTotal[idx];
          return denom && denom !== 0 ? val / denom : null;
        }
        case 'percent_of_total': {
          const denom = grandTotal[idx];
          return denom && denom !== 0 ? val / denom : null;
        }
        case 'value':
        default:
          return val;
      }
    });
  }

  private static computeMetricBoundsByIndex(
    rows: readonly PivotRow[],
    columnKeys: readonly string[],
    metricCount: number
  ): PivotMetricBounds[] {
    const boundsByIndex: PivotMetricBounds[] = [];
    for (let mIdx = 0; mIdx < metricCount; mIdx++) {
      let min = Infinity;
      let max = -Infinity;
      for (const row of rows) {
        if (row.IsSubtotal) continue;
        for (const cKey of columnKeys) {
          const val = row.DisplayCellValues.get(cKey)?.[mIdx];
          if (typeof val === 'number' && Number.isFinite(val)) {
            if (val < min) min = val;
            if (val > max) max = val;
          }
        }
      }
      boundsByIndex.push({
        Min: Number.isFinite(min) ? min : 0,
        Max: Number.isFinite(max) ? max : 0,
      });
    }
    return boundsByIndex;
  }

  private static toMetricBoundsRecord(
    boundsByIndex: readonly PivotMetricBounds[],
    metricLabels: readonly string[]
  ): Record<string, PivotMetricBounds> {
    const record: Record<string, PivotMetricBounds> = {};
    for (let i = 0; i < metricLabels.length; i++) {
      record[metricLabels[i]] = boundsByIndex[i] ?? { Min: 0, Max: 0 };
    }
    return record;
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
      return FormatDateBucket(value, bucket, dateOnlyFields.has(fieldName.toLowerCase()), blankLabel);
    }
    if (value instanceof Date) return value.toISOString();
    const str = String(value).trim();
    return str.length > 0 ? str : blankLabel;
  }

  private static createAccumulatorTuple(values: readonly PivotValueConfig[]): MetricAccumulator[] {
    return values.map(metric => ({
      Count: 0,
      NumericCount: 0,
      Sum: 0,
      Min: null,
      Max: null,
      DistinctValues: metric.Op === 'count_distinct' ? new Set<string>() : null,
    }));
  }

  private static pushObservation(acc: MetricAccumulator, raw: ViewingFieldValue): void {
    acc.Count++;
    if (raw !== null && raw !== undefined && raw !== '') {
      if (acc.DistinctValues) {
        acc.DistinctValues.add(raw instanceof Date ? raw.toISOString() : String(raw));
        return;
      }
      const num = typeof raw === 'number' ? raw : typeof raw === 'boolean' ? (raw ? 1 : 0) : Number(raw);
      if (Number.isFinite(num)) {
        acc.NumericCount++;
        acc.Sum += num;
        acc.Min = acc.Min === null ? num : Math.min(acc.Min, num);
        acc.Max = acc.Max === null ? num : Math.max(acc.Max, num);
      }
    }
  }

  private static finalizeTupleValues(
    accs: readonly MetricAccumulator[],
    values: readonly PivotValueConfig[]
  ): Array<number | null> {
    return values.map((metric, idx) => this.finalizeSingle(accs[idx], metric.Op));
  }

  private static toMetricRecord(
    tupleValues: readonly (number | null)[],
    labels: readonly string[]
  ): Record<string, number | null> {
    const out: Record<string, number | null> = {};
    for (let i = 0; i < labels.length; i++) {
      out[labels[i]] = tupleValues[i] ?? null;
    }
    return out;
  }

  private static emptyMetricTuple(count: number): Array<number | null> {
    return Array.from({ length: count }, () => null);
  }

  private static finalizeSingle(acc: MetricAccumulator, op: PivotAggregateOp): number | null {
    switch (op) {
      case 'count':
        return acc.Count;
      case 'count_distinct':
        return acc.DistinctValues?.size ?? 0;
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
}
