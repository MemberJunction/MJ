/**
 * Pure L0 Chart series engine covering all 9 chart variants (bar, stacked bar, horizontal bar,
 * line, area, pie, donut, combo bar+line, scatter with OLS trendline), date bucketing,
 * synthetic-vs-real overflow isolation, legend toggles, and field restriction guards.
 */

import type { DisplayFieldValue, DisplayRecord, IDatasetSchema } from '../types/dataset-schema.js';
import type { ChartAggregateOp, ChartCategorySort, ChartDateBucket, ChartType, PivotNumberFormat } from '../types/display-config.js';
import { IsValidIsoCurrencyCode } from '../types/view-type-config-schemas.js';
import { IsCurrencyFieldName, TokenizeFieldName } from '../utils/field-name-tokens.util.js';
import { FormatDateBucket } from '../utils/date-utils.js';

/** One already projected measure. Each input row is a separate observation, even for equal labels. */
export interface OrderedChartSeries {
  Field: string;
  Name: string;
  AxisIndex?: 0 | 1;
}

/** Configuration for {@link ChartSeriesEngine.Build}. */
export interface ChartSeriesConfig {
  ChartType: ChartType;
  CategoryField: string;
  ValueField?: string;
  SecondaryValueField?: string;
  SecondaryOp?: ChartAggregateOp;
  SecondarySeriesLabel?: string;
  SeriesField?: string;
  Op?: ChartAggregateOp;
  DateBucket?: ChartDateBucket;
  SortBy?: ChartCategorySort;
  MaxCategories?: number;
  GroupOther?: boolean;
  GroupOverflowLabel?: string;
  HiddenSeries?: readonly string[];
  ComputeTrendline?: boolean;
  /** Preserve input row and series order without grouping, sorting, or truncating. */
  OrderedSeries?: readonly OrderedChartSeries[];
}

/** Single named data series aligned 1:1 with {@link ChartProjection.Categories}. */
export interface ChartDataSeries {
  Name: string;
  Data: Array<number | null>;
  SeriesRenderType?: 'bar' | 'line' | 'area';
  AxisIndex?: 0 | 1;
}

/** Single XY point emitted for scatter plots. */
export interface ChartScatterPoint {
  X: number;
  Y: number;
  Series: string;
  Record: DisplayRecord;
}

/** Ordinary least-squares regression line computed for scatter plots. */
export interface ChartLinearTrendline {
  Slope: number;
  Intercept: number;
  R2: number;
  StartX: number;
  StartY: number;
  EndX: number;
  EndY: number;
}

/** Projection returned by {@link ChartSeriesEngine.Build}. */
export interface ChartProjection {
  Categories: string[];
  CategoryIsOverflow: boolean[];
  OverflowCategoryIndex: number;
  Series: ChartDataSeries[];
  AllSeriesNames: string[];
  ScatterPoints?: ChartScatterPoint[];
  Trendline?: ChartLinearTrendline | null;
  GrandTotal: number;
  TotalRecords: number;
  TruncatedCategoryCount: number;
  RestrictedByFls: boolean;
}

interface BucketStats {
  Count: number;
  NumericCount: number;
  Sum: number;
  Min: number | null;
  Max: number | null;
}

const MIN_TRENDLINE_POINTS = 2; // Geometric invariant: 2 points define a line
const OVERFLOW_BUCKET_KEY = '__mj_display_overflow_bucket__';

/** Pure L0 chart series aggregation engine. */
export class ChartSeriesEngine {
  /** Resolve once per axis, including a consistent percentage scale across all values. */
  public static BuildChartValueFormatter(
    format?: PivotNumberFormat,
    fieldName?: string,
    schema?: IDatasetSchema | null,
  ): (value: number) => string {
    const field = schema?.Fields.find((f) => f.Name.toLowerCase() === fieldName?.toLowerCase());
    const spec = field?.Format;
    const kind = format ?? spec?.Kind ?? (this.isMonetaryMeasure(fieldName) ? 'currency' : 'compact');
    const currency = IsValidIsoCurrencyCode(spec?.CurrencyCode) ? spec.CurrencyCode.trim().toUpperCase() : 'USD';
    const formatter = new Intl.NumberFormat('en-US', {
      style: kind === 'currency' || kind === 'percent' ? kind : 'decimal',
      currency,
      notation: kind === 'currency' || kind === 'compact' ? 'compact' : 'standard',
      minimumFractionDigits: 0,
      maximumFractionDigits: kind === 'integer' ? 0 : 2,
    });
    const divisor = kind === 'percent' && spec?.Scale === 'whole' ? 100 : 1;
    return (value) => formatter.format(Number.isFinite(value) ? value / divisor : 0);
  }

  private static isMonetaryMeasure(fieldName = ''): boolean {
    const tokens = TokenizeFieldName(fieldName);
    const head = tokens.at(-1);
    return IsCurrencyFieldName(fieldName) || head === 'currency' || head === 'gross' ||
      (head === 'ticket' && ['avg', 'average'].includes(tokens.at(-2) ?? ''));
  }

  /** Preserve friendly text and acronym runs. The raw name remains the series identity. */
  public static SeriesDisplayName(name: string, schema?: IDatasetSchema | null): string {
    const aggregate = /^(AVG|SUM|MIN|MAX|COUNT)\((.+)\)$/.exec(name);
    const fieldName = aggregate?.[2] ?? name;
    const field = schema?.Fields.find((f) => f.Name.toLowerCase() === fieldName.toLowerCase());
    const label = field?.DisplayName?.trim();
    if (label && label !== fieldName) return label;
    const words = /^[\w]+$/.test(fieldName)
      ? fieldName.replace(/_+/g, ' ').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/([a-z\d])([A-Z])/g, '$1 $2')
      : fieldName;
    return aggregate ? aggregate[1]![0] + aggregate[1]!.slice(1).toLowerCase() + ' ' + words : words;
  }

  /** Builds a {@link ChartProjection} over `records`. */
  public static Build(
    records: readonly DisplayRecord[],
    config: ChartSeriesConfig,
    schema?: IDatasetSchema | null,
    deniedFields?: ReadonlySet<string> | null,
  ): ChartProjection {
    const denied = new Set(Array.from(deniedFields ?? []).map((f) => f.trim().toLowerCase()));
    const refs = [config.CategoryField, config.ValueField, config.SecondaryValueField, config.SeriesField,
      ...(config.OrderedSeries ?? []).map((series) => series.Field)]
      .filter((f): f is string => typeof f === 'string' && f.trim().length > 0);
    if (refs.some((f) => denied.has(f.trim().toLowerCase()))) {
      return {
        Categories: [], CategoryIsOverflow: [], OverflowCategoryIndex: -1,
        Series: [], AllSeriesNames: [], GrandTotal: 0, TotalRecords: 0,
        TruncatedCategoryCount: 0, RestrictedByFls: true,
      };
    }
    if (config.ChartType === 'scatter') return this.buildScatter(records, config);

    if (config.OrderedSeries) {
      const series = config.OrderedSeries.map<ChartDataSeries>((s) => ({
        Name: s.Name,
        AxisIndex: s.AxisIndex ?? 0,
        SeriesRenderType: s.AxisIndex === 1 || config.ChartType === 'line' ? 'line'
          : config.ChartType === 'area' ? 'area' : 'bar',
        Data: records.map((row) => this.toNum(row[s.Field])),
      }));
      const categories = records.map((row) => String(row[config.CategoryField] ?? ''));
      return this.project(categories, series, config, records.length);
    }

    const op: ChartAggregateOp = config.Op ?? 'count';
    const catMeta = schema?.Fields.find((f) => f.Name.toLowerCase() === config.CategoryField.toLowerCase());
    const dateOnly = Boolean(catMeta?.IsDateOnly || catMeta?.DataType === 'date');
    const isCombo = config.ChartType === 'combo';
    const secondaryOp: ChartAggregateOp = config.SecondaryOp ?? (config.SecondaryValueField ? 'avg' : 'count');

    const seriesNamesSet = new Set<string>();
    const matrix = new Map<string, Map<string, BucketStats>>();
    const secondaryMatrix = new Map<string, BucketStats>();

    for (const rec of records) {
      const cat = this.formatCategory(rec[config.CategoryField], config.DateBucket, dateOnly);
      const sName = config.SeriesField ? this.formatLabel(rec[config.SeriesField], '(Blank)') : (config.ValueField ?? 'Count');
      seriesNamesSet.add(sName);
      let catMap = matrix.get(cat);
      if (!catMap) { catMap = new Map(); matrix.set(cat, catMap); }
      let stats = catMap.get(sName);
      if (!stats) { stats = { Count: 0, NumericCount: 0, Sum: 0, Min: null, Max: null }; catMap.set(sName, stats); }
      this.pushValue(stats, config.ValueField ? rec[config.ValueField] : undefined);
      if (isCombo) {
        let sec = secondaryMatrix.get(cat);
        if (!sec) { sec = { Count: 0, NumericCount: 0, Sum: 0, Min: null, Max: null }; secondaryMatrix.set(cat, sec); }
        this.pushValue(sec, config.SecondaryValueField ? rec[config.SecondaryValueField] : undefined);
      }
    }

    const totals = new Map<string, number>();
    for (const [cat, sMap] of matrix.entries()) {
      let total = 0;
      for (const st of sMap.values()) total += this.finalize(st, op) ?? 0;
      totals.set(cat, total);
    }

    const orderedCategories = Array.from(matrix.keys());
    const sortBy = config.SortBy ?? 'category';
    if (sortBy === 'value_desc') orderedCategories.sort((a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0));
    else if (sortBy === 'value_asc') orderedCategories.sort((a, b) => (totals.get(a) ?? 0) - (totals.get(b) ?? 0));
    else orderedCategories.sort((a, b) => a.localeCompare(b));

    let orderedKeys = [...orderedCategories];
    let finalLabels = [...orderedCategories];
    let overflowKey: string | null = null;
    let truncatedCount = 0;
    const maxCats = config.MaxCategories;
    if (maxCats && maxCats > 0 && orderedCategories.length > maxCats && config.GroupOther === false) {
      orderedKeys = orderedCategories.slice(0, maxCats);
      finalLabels = [...orderedKeys];
      truncatedCount = orderedCategories.length - orderedKeys.length;
    } else if (typeof maxCats === 'number' && maxCats > 0 && orderedCategories.length > maxCats) {
      const overflowLabel =
        typeof config.GroupOverflowLabel === 'string' && config.GroupOverflowLabel.trim()
          ? config.GroupOverflowLabel.trim()
          : 'Other';
      const kept = orderedCategories.slice(0, maxCats);
      const dropped = orderedCategories.slice(maxCats);
      truncatedCount = dropped.length;
      let sentinel = OVERFLOW_BUCKET_KEY;
      while (matrix.has(sentinel) || secondaryMatrix.has(sentinel)) sentinel += '_';
      overflowKey = sentinel;
      const ovMap = new Map<string, BucketStats>();
      const ovSec: BucketStats = { Count: 0, NumericCount: 0, Sum: 0, Min: null, Max: null };
      for (const dCat of dropped) {
        const dMap = matrix.get(dCat);
        if (dMap) {
          for (const [sName, dSt] of dMap.entries()) {
            const target = ovMap.get(sName) ?? { Count: 0, NumericCount: 0, Sum: 0, Min: null, Max: null };
            this.mergeStats(target, dSt);
            ovMap.set(sName, target);
          }
          matrix.delete(dCat);
        }
        if (isCombo) {
          const dSec = secondaryMatrix.get(dCat);
          if (dSec) { this.mergeStats(ovSec, dSec); secondaryMatrix.delete(dCat); }
        }
      }
      matrix.set(overflowKey, ovMap);
      if (isCombo) secondaryMatrix.set(overflowKey, ovSec);
      orderedKeys = [...kept, overflowKey];
      finalLabels = [...kept, overflowLabel];
    }

    const renderType: 'bar' | 'line' | 'area' = isCombo ? 'bar' : config.ChartType === 'line' ? 'line' : config.ChartType === 'area' ? 'area' : 'bar';
    const allSeries: ChartDataSeries[] = Array.from(seriesNamesSet)
      .sort((a, b) => a.localeCompare(b))
      .map((sName) => ({
        Name: sName,
        SeriesRenderType: renderType,
        AxisIndex: 0,
        Data: orderedKeys.map((k) => {
          const st = matrix.get(k)?.get(sName);
          return st ? this.finalize(st, op) : (op === 'count' || op === 'sum' ? 0 : null);
        }),
      }));

    if (isCombo) {
      const secLabel =
        (typeof config.SecondarySeriesLabel === 'string' && config.SecondarySeriesLabel.trim()) ||
        (config.SecondaryValueField ? `${secondaryOp.toUpperCase()}(${config.SecondaryValueField})` : 'Count (Line)');
      allSeries.push({
        Name: secLabel,
        SeriesRenderType: 'line',
        AxisIndex: 1,
        Data: orderedKeys.map((k) => {
          const st = secondaryMatrix.get(k);
          return st ? this.finalize(st, secondaryOp) : (secondaryOp === 'count' || secondaryOp === 'sum' ? 0 : null);
        }),
      });
    }

    return this.project(finalLabels, allSeries, config, records.length, truncatedCount,
      overflowKey === null ? -1 : orderedKeys.indexOf(overflowKey));
  }

  private static project(
    categories: string[], allSeries: ChartDataSeries[], config: ChartSeriesConfig,
    totalRecords: number, truncatedCount = 0, overflowIndex = -1,
  ): ChartProjection {
    const allSeriesNames = allSeries.map((s) => s.Name);
    const hidden = new Set(
      Array.isArray(config.HiddenSeries)
        ? config.HiddenSeries.filter((s): s is string => typeof s === 'string').map((s) => s.trim().toLowerCase()).filter(Boolean)
        : [],
    );
    const visibleSeries = hidden.size > 0 ? allSeries.filter((s) => !hidden.has(s.Name.toLowerCase())) : allSeries;
    let grandTotal = 0;
    for (const s of visibleSeries) {
      if (s.AxisIndex === 1) continue;
      for (const v of s.Data) if (typeof v === 'number' && Number.isFinite(v)) grandTotal += v;
    }

    return {
      Categories: categories,
      CategoryIsOverflow: categories.map((_, i) => i === overflowIndex),
      OverflowCategoryIndex: overflowIndex,
      Series: visibleSeries,
      AllSeriesNames: allSeriesNames,
      GrandTotal: grandTotal,
      TotalRecords: totalRecords,
      TruncatedCategoryCount: truncatedCount,
      RestrictedByFls: false,
    };
  }

  private static buildScatter(records: readonly DisplayRecord[], config: ChartSeriesConfig): ChartProjection {
    const allPoints: ChartScatterPoint[] = [];
    const names = new Set<string>();
    const yField = config.ValueField ?? config.CategoryField;
    for (const rec of records) {
      const x = this.toNum(rec[config.CategoryField]);
      const y = this.toNum(rec[yField]);
      if (x === null || y === null) continue;
      const series = config.SeriesField ? this.formatLabel(rec[config.SeriesField], 'Default') : 'Points';
      names.add(series);
      allPoints.push({ X: x, Y: y, Series: series, Record: rec });
    }
    const allSeriesNames = Array.from(names).sort((a, b) => a.localeCompare(b));
    const hidden = new Set(
      Array.isArray(config.HiddenSeries)
        ? config.HiddenSeries.filter((s): s is string => typeof s === 'string').map((s) => s.trim().toLowerCase()).filter(Boolean)
        : [],
    );
    const visible = hidden.size > 0 ? allPoints.filter((p) => !hidden.has(p.Series.toLowerCase())) : allPoints;
    const trendline = config.ComputeTrendline ? this.computeTrendline(visible) : null;
    return {
      Categories: [], CategoryIsOverflow: [], OverflowCategoryIndex: -1,
      Series: [], AllSeriesNames: allSeriesNames, ScatterPoints: visible,
      Trendline: trendline, GrandTotal: visible.length, TotalRecords: records.length,
      TruncatedCategoryCount: 0, RestrictedByFls: false,
    };
  }

  private static computeTrendline(points: readonly ChartScatterPoint[]): ChartLinearTrendline | null {
    const n = points.length;
    if (n < MIN_TRENDLINE_POINTS) return null;
    let sumX = 0; let sumY = 0; let minX = Infinity; let maxX = -Infinity;
    for (const pt of points) {
      sumX += pt.X; sumY += pt.Y;
      if (pt.X < minX) minX = pt.X;
      if (pt.X > maxX) maxX = pt.X;
    }
    if (minX === maxX) return null;
    const meanX = sumX / n;
    const meanY = sumY / n;
    let ssXX = 0; let ssYY = 0; let ssXY = 0;
    for (const pt of points) {
      const dx = pt.X - meanX;
      const dy = pt.Y - meanY;
      ssXX += dx * dx; ssYY += dy * dy; ssXY += dx * dy;
    }
    if (ssXX === 0) return null;
    const slope = ssXY / ssXX;
    const intercept = meanY - slope * meanX;
    const r2 = ssYY === 0 ? 1 : Math.min(1, Math.max(0, (ssXY * ssXY) / (ssXX * ssYY)));
    return { Slope: slope, Intercept: intercept, R2: r2, StartX: minX, StartY: slope * minX + intercept, EndX: maxX, EndY: slope * maxX + intercept };
  }

  private static pushValue(st: BucketStats, raw: DisplayFieldValue): void {
    st.Count++;
    const num = this.toNum(raw);
    if (num !== null) {
      st.NumericCount++;
      st.Sum += num;
      st.Min = st.Min === null ? num : Math.min(st.Min, num);
      st.Max = st.Max === null ? num : Math.max(st.Max, num);
    }
  }

  private static mergeStats(target: BucketStats, incoming: BucketStats): void {
    target.Count += incoming.Count;
    target.NumericCount += incoming.NumericCount;
    target.Sum += incoming.Sum;
    if (incoming.Min !== null) target.Min = target.Min === null ? incoming.Min : Math.min(target.Min, incoming.Min);
    if (incoming.Max !== null) target.Max = target.Max === null ? incoming.Max : Math.max(target.Max, incoming.Max);
  }

  private static finalize(st: BucketStats, op: ChartAggregateOp): number | null {
    switch (op) {
      case 'count': return st.Count;
      case 'sum': return st.NumericCount > 0 ? st.Sum : 0;
      case 'avg': return st.NumericCount > 0 ? st.Sum / st.NumericCount : null;
      case 'min': return st.Min;
      case 'max': return st.Max;
    }
  }

  private static toNum(raw: DisplayFieldValue): number | null {
    if (raw === null || raw === undefined || raw === '') return null;
    const num = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(num) ? num : null;
  }

  private static formatLabel(val: DisplayFieldValue, blank: string): string {
    if (val === null || val === undefined) return blank;
    const s = String(val).trim();
    return s.length > 0 ? s : blank;
  }

  private static formatCategory(raw: DisplayFieldValue, bucket: ChartDateBucket | undefined, dateOnly: boolean): string {
    if (raw === null || raw === undefined || raw === '') return '(Blank)';
    if (!bucket) return raw instanceof Date ? (raw.toISOString().split('T')[0] ?? '') : String(raw);
    return FormatDateBucket(raw, bucket, dateOnly);
  }
}
