/**
 * Pure L0 Pivot cross-tabulation aggregator engine with multi-level collapsible subtotals,
 * `% of Row / Col / Total`, duplicate-metric-safe indexed storage, bounds, and export matrix flattening.
 */

import type { DisplayFieldValue, DisplayRecord, IDatasetSchema } from '../types/dataset-schema.js';
import type { ChartDateBucket, PivotAggregateOp, PivotNumberFormat, PivotShowAs } from '../types/display-config.js';
import { CreateCurrencyFormatter } from '../types/view-type-config-schemas.js';
import { FormatDateBucket } from '../utils/date-utils.js';

/** Value metric specification for a pivot table. */
export interface PivotValueConfig {
  Field: string;
  Op: PivotAggregateOp;
  Label?: string;
  ShowAs?: PivotShowAs;
  Format?: PivotNumberFormat;
  CurrencyCode?: string;
  Decimals?: number;
}

/** Configuration for {@link PivotAggregatorEngine.Build}. */
export interface PivotConfig {
  RowFields: readonly string[];
  ColumnFields: readonly string[];
  Values: readonly PivotValueConfig[];
  BlankLabel?: string;
  ShowSubtotals?: boolean;
  /** Omit empty leaves and branches without a visible leaf, retaining zeroes. */
  HideEmptyRows?: boolean;
  CollapsedRowKeys?: readonly string[];
  DateBuckets?: Readonly<Record<string, ChartDateBucket>>;
  SortDirection?: 'asc' | 'desc';
}

/** Aggregated row inside a {@link PivotTableProjection}. */
export interface PivotRow {
  Key: string;
  RowLabels: string[];
  Depth: number;
  ParentKey: string | null;
  IsSubtotal: boolean;
  HasChildren: boolean;
  IsCollapsed: boolean;
  CellValues: ReadonlyMap<string, Array<number | null>>;
  DisplayCellValues: ReadonlyMap<string, Array<number | null>>;
  RowTotalValues: Array<number | null>;
  DisplayRowTotalValues: Array<number | null>;
}

/** Min/max numeric bounds for heatmap/data-bar scaling. */
export interface PivotMetricBounds {
  Min: number;
  Max: number;
}

/** Flat rectangular table ready for CSV/XLSX export. */
export interface PivotExportMatrix {
  Headers: string[];
  Rows: Array<Array<string | number | null>>;
}

/** Result produced by {@link PivotAggregatorEngine.Build}. */
export interface PivotTableProjection {
  RowFields: string[];
  ColumnFields: string[];
  MetricLabels: string[];
  MetricConfigs: PivotValueConfig[];
  ColumnKeys: string[];
  ColumnHeaders: string[][];
  Rows: PivotRow[];
  /** Reflects all leaves, including those behind collapsed or hidden branches. */
  HasEmptyRows?: boolean;
  ColumnTotalValues: ReadonlyMap<string, Array<number | null>>;
  DisplayColumnTotalValues: ReadonlyMap<string, Array<number | null>>;
  GrandTotalValues: Array<number | null>;
  DisplayGrandTotalValues: Array<number | null>;
  MetricBoundsByIndex: PivotMetricBounds[];
  TotalInputRecords: number;
  OmittedFlsFields: string[];
}

interface MetricAccumulator {
  Count: number;
  NumericCount: number;
  Sum: number;
  Min: number | null;
  Max: number | null;
  DistinctValues: Set<string> | null;
}

const KEY_SEPARATOR = '\u001f';

/** Pure L0 Pivot cross-tabulation engine. */
export class PivotAggregatorEngine {
  private static readonly formatters = new WeakMap<
    PivotValueConfig,
    {
      Format: PivotValueConfig['Format'];
      Decimals: PivotValueConfig['Decimals'];
      CurrencyCode: PivotValueConfig['CurrencyCode'];
      Formatter: Intl.NumberFormat;
    }
  >();

  private static getOrCreateFormatter(
    metric: PivotValueConfig,
    format: PivotValueConfig['Format'],
    decimals: number,
    currencyCode: string | undefined,
    buildOptions: () => Intl.NumberFormatOptions,
  ): Intl.NumberFormat {
    const cached = this.formatters.get(metric);
    if (
      cached &&
      cached.Format === format &&
      cached.Decimals === decimals &&
      cached.CurrencyCode === currencyCode
    ) {
      return cached.Formatter;
    }
    const formatter = new Intl.NumberFormat('en-US', buildOptions());
    this.formatters.set(metric, {
      Format: format,
      Decimals: decimals,
      CurrencyCode: currencyCode,
      Formatter: formatter,
    });
    return formatter;
  }

  /** Builds a {@link PivotTableProjection} over `records`. */
  public static Build(
    records: readonly DisplayRecord[],
    config: PivotConfig,
    schema?: IDatasetSchema | null,
    deniedFields?: ReadonlySet<string> | null,
  ): PivotTableProjection {
    const blankLabel = config.BlankLabel ?? '(Blank)';
    const denied = new Set(Array.from(deniedFields ?? []).map((f) => f.trim().toLowerCase()));
    const omitted: string[] = [];

    const rowFields = config.RowFields.filter((f) => {
      if (denied.has(f.trim().toLowerCase())) { omitted.push(f); return false; }
      return true;
    });
    const colFields = config.ColumnFields.filter((f) => {
      if (denied.has(f.trim().toLowerCase())) { omitted.push(f); return false; }
      return true;
    });
    const values = config.Values.filter((v) => {
      if (v.Field !== '*' && denied.has(v.Field.trim().toLowerCase())) { omitted.push(v.Field); return false; }
      return true;
    });
    const metricLabels = values.map((v) => v.Label?.trim() || `${v.Op.toUpperCase()}(${v.Field})`);
    const dateOnlySet = new Set((schema?.Fields ?? []).filter((f) => f.IsDateOnly || f.DataType === 'date').map((f) => f.Name.toLowerCase()));
    const bucketsLower = new Map<string, ChartDateBucket>();
    for (const [k, v] of Object.entries(config.DateBuckets ?? {})) {
      if (v) bucketsLower.set(k.trim().toLowerCase(), v);
    }

    const rowLabelsMap = new Map<string, string[]>();
    const colLabelsMap = new Map<string, string[]>();
    const cellAccs = new Map<string, Map<string, MetricAccumulator[]>>();
    const rowTotAccs = new Map<string, MetricAccumulator[]>();
    const colTotAccs = new Map<string, MetricAccumulator[]>();
    const grandAccs = this.createAccs(values);

    const showSubtotals = Boolean(config.ShowSubtotals && rowFields.length > 1);
    const subCellAccs = new Map<string, Map<string, MetricAccumulator[]>>();
    const subRowAccs = new Map<string, MetricAccumulator[]>();

    for (const rec of records) {
      const rTuple = rowFields.length > 0 ? rowFields.map((f) => this.formatDim(rec[f], f, blankLabel, bucketsLower, dateOnlySet)) : ['All'];
      const cTuple = colFields.length > 0 ? colFields.map((f) => this.formatDim(rec[f], f, blankLabel, bucketsLower, dateOnlySet)) : ['Total'];
      const rKey = rTuple.join(KEY_SEPARATOR);
      const cKey = cTuple.join(KEY_SEPARATOR);

      if (!rowLabelsMap.has(rKey)) { rowLabelsMap.set(rKey, rTuple); rowTotAccs.set(rKey, this.createAccs(values)); cellAccs.set(rKey, new Map()); }
      if (!colLabelsMap.has(cKey)) { colLabelsMap.set(cKey, cTuple); colTotAccs.set(cKey, this.createAccs(values)); }
      const rMap = cellAccs.get(rKey)!;
      let cAcc = rMap.get(cKey);
      if (!cAcc) { cAcc = this.createAccs(values); rMap.set(cKey, cAcc); }
      const rAcc = rowTotAccs.get(rKey)!;
      const coAcc = colTotAccs.get(cKey)!;

      const activeSubs: Array<{ cell: MetricAccumulator[]; row: MetricAccumulator[] }> = [];
      if (showSubtotals) {
        for (let depth = 1; depth < rTuple.length; depth++) {
          const pKey = rTuple.slice(0, depth).join(KEY_SEPARATOR);
          if (!subRowAccs.has(pKey)) { subRowAccs.set(pKey, this.createAccs(values)); subCellAccs.set(pKey, new Map()); }
          const sm = subCellAccs.get(pKey)!;
          let sc = sm.get(cKey);
          if (!sc) { sc = this.createAccs(values); sm.set(cKey, sc); }
          activeSubs.push({ cell: sc, row: subRowAccs.get(pKey)! });
        }
      }

      values.forEach((metric, idx) => {
        const raw = metric.Op === 'count' ? null : metric.Field === '*' ? 1 : rec[metric.Field];
        const ca = cAcc[idx]; const ra = rAcc[idx]; const coa = coAcc[idx]; const ga = grandAccs[idx];
        if (ca) this.push(ca, raw);
        if (ra) this.push(ra, raw);
        if (coa) this.push(coa, raw);
        if (ga) this.push(ga, raw);
        for (const sub of activeSubs) {
          const sca = sub.cell[idx]; const sra = sub.row[idx];
          if (sca) this.push(sca, raw);
          if (sra) this.push(sra, raw);
        }
      });
    }

    const sortedCols = Array.from(colLabelsMap.entries()).sort(([a], [b]) => a.localeCompare(b));
    const columnKeys = sortedCols.map(([k]) => k);
    const columnHeaders = sortedCols.map(([, tuple]) => tuple);

    const columnTotalValues = new Map<string, Array<number | null>>();
    for (const cKey of columnKeys) columnTotalValues.set(cKey, this.finalizeTuple(colTotAccs.get(cKey)!, values));
    const grandTotalValues = this.finalizeTuple(grandAccs, values);
    const displayGrandTotalValues = this.applyShowAs(grandTotalValues, grandTotalValues, grandTotalValues, grandTotalValues, values);

    const displayColumnTotalValues = new Map<string, Array<number | null>>();
    for (const cKey of columnKeys) {
      const colRaw = columnTotalValues.get(cKey)!;
      displayColumnTotalValues.set(cKey, this.applyShowAs(colRaw, grandTotalValues, colRaw, grandTotalValues, values));
    }

    const mult = config.SortDirection === 'desc' ? -1 : 1;
    const sortedRows = Array.from(rowLabelsMap.entries()).sort(([a], [b]) => a.localeCompare(b) * mult);
    const collapsed = new Set(config.CollapsedRowKeys ?? []);
    const emittedSubs = new Set<string>();
    const rows: PivotRow[] = [];
    let hasEmptyRows = false;

    for (const [rKey, rTuple] of sortedRows) {
      // Check before emitting parents so an entirely empty branch leaves no orphan subtotal.
      if (values.length && (!hasEmptyRows || config.HideEmptyRows) && this.isEmptyLeaf(
        cellAccs.get(rKey)!, rowTotAccs.get(rKey)!, columnTotalValues, grandTotalValues, values,
      )) {
        hasEmptyRows = true;
        if (config.HideEmptyRows) continue;
      }
      if (showSubtotals) {
        let ancestorCollapsed = false;
        for (let depth = 1; depth < rTuple.length; depth++) {
          const prefixTuple = rTuple.slice(0, depth);
          const prefixKey = prefixTuple.join(KEY_SEPARATOR);
          const parentKey = depth > 1 ? rTuple.slice(0, depth - 1).join(KEY_SEPARATOR) : null;
          const isCollapsed = collapsed.has(prefixKey);
          if (!ancestorCollapsed && !emittedSubs.has(prefixKey)) {
            emittedSubs.add(prefixKey);
            rows.push(this.finalizeRow(prefixKey, prefixTuple, depth - 1, parentKey, true, true, isCollapsed, columnKeys, subCellAccs.get(prefixKey)!, subRowAccs.get(prefixKey)!, columnTotalValues, grandTotalValues, values));
          }
          if (isCollapsed) ancestorCollapsed = true;
        }
        if (ancestorCollapsed) continue;
      }
      const depth = showSubtotals ? rTuple.length - 1 : 0;
      const parentKey = showSubtotals && rTuple.length > 1 ? rTuple.slice(0, rTuple.length - 1).join(KEY_SEPARATOR) : null;
      rows.push(this.finalizeRow(rKey, rTuple, depth, parentKey, false, false, false, columnKeys, cellAccs.get(rKey)!, rowTotAccs.get(rKey)!, columnTotalValues, grandTotalValues, values));
    }

    const bounds = this.computeBounds(rows, columnKeys, values.length);
    return {
      RowFields: rowFields, ColumnFields: colFields, MetricLabels: metricLabels,
      MetricConfigs: [...values], ColumnKeys: columnKeys, ColumnHeaders: columnHeaders,
      Rows: rows, HasEmptyRows: hasEmptyRows, ColumnTotalValues: columnTotalValues, DisplayColumnTotalValues: displayColumnTotalValues,
      GrandTotalValues: grandTotalValues, DisplayGrandTotalValues: displayGrandTotalValues,
      MetricBoundsByIndex: bounds, TotalInputRecords: records.length, OmittedFlsFields: Array.from(new Set(omitted)),
    };
  }

  /** Formats a numeric pivot cell value according to its metric preset. */
  public static FormatValue(value: number | null | undefined, metric?: PivotValueConfig): string {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    const showAs = metric?.ShowAs ?? 'value';
    if (showAs !== 'value' || metric?.Format === 'percent') {
      const decimals = metric?.Decimals ?? 1;
      const pct = showAs !== 'value' ? value * 100 : value;
      return `${pct.toFixed(decimals)}%`;
    }
    if (metric?.Format === 'integer') return Math.round(value).toLocaleString('en-US');
    if (metric?.Format === 'currency') {
      const code = metric.CurrencyCode?.trim().toUpperCase();
      const validCode = code && /^[A-Z]{3}$/.test(code) ? code : 'USD';
      const decimals = metric.Decimals ?? 2;
      try {
        return this.getOrCreateFormatter(metric, 'currency', decimals, code, () => ({
          style: 'currency',
          currency: validCode,
          minimumFractionDigits: decimals,
          maximumFractionDigits: decimals,
        })).format(value);
      } catch {
        const fallback = CreateCurrencyFormatter(metric.CurrencyCode, 'en-US', decimals);
        return fallback ? fallback(value) : value.toLocaleString('en-US');
      }
    }
    if (metric?.Format === 'compact') {
      const decimals = metric.Decimals ?? 1;
      return this.getOrCreateFormatter(metric, 'compact', decimals, metric.CurrencyCode, () => ({
        notation: 'compact',
        maximumFractionDigits: decimals,
      })).format(value);
    }
    return value.toLocaleString('en-US', { maximumFractionDigits: metric?.Decimals ?? 2 });
  }

  /** Flattens a {@link PivotTableProjection} into a rectangular export table with unique headers. */
  public static FlattenToExportMatrix(projection: PivotTableProjection, includeGrandTotal: boolean = true): PivotExportMatrix {
    const rowHeaders = projection.RowFields.length > 0 ? projection.RowFields : ['Group'];
    const headers: string[] = [];
    const usedLower = new Set<string>();
    const addHeader = (candidate: string, isTotal: boolean): void => {
      const base = candidate.trim() || 'Column';
      if (!usedLower.has(base.toLowerCase())) { usedLower.add(base.toLowerCase()); headers.push(base); return; }
      if (isTotal) {
        const alt = `${base} (Summary)`;
        if (!usedLower.has(alt.toLowerCase())) { usedLower.add(alt.toLowerCase()); headers.push(alt); return; }
      }
      let n = 2;
      while (usedLower.has(`${base} (${n})`.toLowerCase())) n++;
      const unique = `${base} (${n})`;
      usedLower.add(unique.toLowerCase());
      headers.push(unique);
    };

    for (const h of rowHeaders) addHeader(h, false);
    const multi = projection.MetricLabels.length > 1;
    for (let c = 0; c < projection.ColumnKeys.length; c++) {
      const cName = projection.ColumnHeaders[c]?.join(' / ') || projection.ColumnKeys[c] || 'Column';
      for (const m of projection.MetricLabels) addHeader(multi ? `${cName} — ${m}` : cName, false);
    }
    for (const m of projection.MetricLabels) addHeader(multi ? `Total — ${m}` : 'Total', true);

    const mCount = projection.MetricLabels.length;
    const outRows: Array<Array<string | number | null>> = [];
    for (const row of projection.Rows) {
      const line: Array<string | number | null> = rowHeaders.map((_, i) => row.RowLabels[i] ?? (row.IsSubtotal && i === row.RowLabels.length ? 'Subtotal' : ''));
      for (const cKey of projection.ColumnKeys) {
        const vals = row.DisplayCellValues.get(cKey);
        for (let m = 0; m < mCount; m++) line.push(vals?.[m] ?? null);
      }
      for (let m = 0; m < mCount; m++) line.push(row.DisplayRowTotalValues[m] ?? null);
      outRows.push(line);
    }

    if (includeGrandTotal && projection.Rows.length > 0) {
      const line: Array<string | number | null> = rowHeaders.map((_, i) => (i === 0 ? 'Grand Total' : ''));
      for (const cKey of projection.ColumnKeys) {
        const vals = projection.DisplayColumnTotalValues.get(cKey);
        for (let m = 0; m < mCount; m++) line.push(vals?.[m] ?? null);
      }
      for (let m = 0; m < mCount; m++) line.push(projection.DisplayGrandTotalValues[m] ?? null);
      outRows.push(line);
    }
    return { Headers: headers, Rows: outRows };
  }

  /** Check only populated buckets, even for collapsed leaves. A zero denominator can blank a percentage. */
  private static isEmptyLeaf(
    cells: ReadonlyMap<string, MetricAccumulator[]>, row: readonly MetricAccumulator[],
    columns: ReadonlyMap<string, Array<number | null>>, grand: readonly (number | null)[],
    metrics: readonly PivotValueConfig[],
  ): boolean {
    const totals = this.finalizeTuple(row, metrics);
    if (this.applyShowAs(totals, totals, grand, grand, metrics).some(Number.isFinite)) return false;
    for (const [key, accs] of cells) {
      const raw = this.finalizeTuple(accs, metrics);
      if (this.applyShowAs(raw, totals, columns.get(key)!, grand, metrics).some(Number.isFinite)) return false;
    }
    return true;
  }

  private static finalizeRow(
    key: string, rowLabels: string[], depth: number, parentKey: string | null,
    isSubtotal: boolean, hasChildren: boolean, isCollapsed: boolean,
    columnKeys: readonly string[], rowCellMap: ReadonlyMap<string, MetricAccumulator[]>,
    rowTotAcc: readonly MetricAccumulator[], colTotals: ReadonlyMap<string, Array<number | null>>,
    grandTotals: readonly (number | null)[], values: readonly PivotValueConfig[],
  ): PivotRow {
    const cellValues = new Map<string, Array<number | null>>();
    const displayCellValues = new Map<string, Array<number | null>>();
    const rowTotalValues = this.finalizeTuple(rowTotAcc, values);
    const displayRowTotalValues = this.applyShowAs(rowTotalValues, rowTotalValues, grandTotals, grandTotals, values);
    for (const cKey of columnKeys) {
      const accs = rowCellMap.get(cKey);
      const rawVals = accs ? this.finalizeTuple(accs, values) : values.map(() => null);
      const colVals = colTotals.get(cKey) ?? values.map(() => null);
      cellValues.set(cKey, rawVals);
      displayCellValues.set(cKey, this.applyShowAs(rawVals, rowTotalValues, colVals, grandTotals, values));
    }
    return { Key: key, RowLabels: rowLabels, Depth: depth, ParentKey: parentKey, IsSubtotal: isSubtotal, HasChildren: hasChildren, IsCollapsed: isCollapsed, CellValues: cellValues, DisplayCellValues: displayCellValues, RowTotalValues: rowTotalValues, DisplayRowTotalValues: displayRowTotalValues };
  }

  private static applyShowAs(
    raw: readonly (number | null)[], rowTotal: readonly (number | null)[],
    colTotal: readonly (number | null)[], grandTotal: readonly (number | null)[],
    values: readonly PivotValueConfig[],
  ): Array<number | null> {
    return values.map((metric, idx) => {
      const v = raw[idx];
      if (v === null || v === undefined) return null;
      if (metric.ShowAs === 'percent_of_row') { const d = rowTotal[idx]; return d && d !== 0 ? v / d : null; }
      if (metric.ShowAs === 'percent_of_col') { const d = colTotal[idx]; return d && d !== 0 ? v / d : null; }
      if (metric.ShowAs === 'percent_of_total') { const d = grandTotal[idx]; return d && d !== 0 ? v / d : null; }
      return v;
    });
  }

  private static computeBounds(rows: readonly PivotRow[], columnKeys: readonly string[], metricCount: number): PivotMetricBounds[] {
    const out: PivotMetricBounds[] = [];
    for (let m = 0; m < metricCount; m++) {
      let min = Infinity; let max = -Infinity;
      for (const row of rows) {
        if (row.IsSubtotal) continue;
        for (const cKey of columnKeys) {
          const v = row.DisplayCellValues.get(cKey)?.[m];
          if (typeof v === 'number' && Number.isFinite(v)) {
            if (v < min) min = v;
            if (v > max) max = v;
          }
        }
      }
      out.push({ Min: Number.isFinite(min) ? min : 0, Max: Number.isFinite(max) ? max : 0 });
    }
    return out;
  }

  private static createAccs(values: readonly PivotValueConfig[]): MetricAccumulator[] {
    return values.map((m) => ({ Count: 0, NumericCount: 0, Sum: 0, Min: null, Max: null, DistinctValues: m.Op === 'count_distinct' ? new Set<string>() : null }));
  }

  private static push(acc: MetricAccumulator, raw: DisplayFieldValue): void {
    acc.Count++;
    if (raw === null || raw === undefined || raw === '') return;
    if (acc.DistinctValues) { acc.DistinctValues.add(raw instanceof Date ? raw.toISOString() : String(raw)); return; }
    const num = typeof raw === 'number' ? raw : typeof raw === 'boolean' ? (raw ? 1 : 0) : Number(raw);
    if (Number.isFinite(num)) {
      acc.NumericCount++; acc.Sum += num;
      acc.Min = acc.Min === null ? num : Math.min(acc.Min, num);
      acc.Max = acc.Max === null ? num : Math.max(acc.Max, num);
    }
  }

  private static finalizeTuple(accs: readonly MetricAccumulator[], values: readonly PivotValueConfig[]): Array<number | null> {
    return values.map((m, idx) => {
      const acc = accs[idx];
      if (!acc) return null;
      switch (m.Op) {
        case 'count': return acc.Count;
        case 'count_distinct': return acc.DistinctValues?.size ?? 0;
        case 'sum': return acc.NumericCount > 0 ? acc.Sum : null;
        case 'avg': return acc.NumericCount > 0 ? acc.Sum / acc.NumericCount : null;
        case 'min': return acc.Min;
        case 'max': return acc.Max;
      }
    });
  }

  private static formatDim(
    val: DisplayFieldValue, fieldName: string, blank: string,
    buckets: ReadonlyMap<string, ChartDateBucket>, dateOnlyFields: ReadonlySet<string>,
  ): string {
    if (val === null || val === undefined) return blank;
    const bucket = buckets.get(fieldName.toLowerCase());
    if (bucket) return FormatDateBucket(val, bucket, dateOnlyFields.has(fieldName.toLowerCase()), blank);
    if (val instanceof Date) return val.toISOString();
    const s = String(val).trim();
    return s.length > 0 ? s : blank;
  }
}
