import { EntityInfo, IsDateOnlySQLType, UserInfo } from '@memberjunction/core';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';

/** Supported chart visualizations in {@link ChartSeriesEngine}. */
export type ChartType = 'bar' | 'line' | 'area' | 'pie' | 'donut' | 'scatter' | 'combo';

/** Aggregation functions supported per category/series bucket. */
export type ChartAggregateOp = 'count' | 'sum' | 'avg' | 'min' | 'max';

/** Date bucketing granularity when `CategoryField` holds temporal values. */
export type ChartDateBucket = 'day' | 'week' | 'month' | 'quarter' | 'year';

/** Category ordering modes. */
export type ChartCategorySort = 'category' | 'value_desc' | 'value_asc';

/**
 * Configuration for {@link ChartSeriesEngine.Build}.
 */
export interface ChartSeriesConfig {
  /** Chart visualization type. */
  ChartType: ChartType;
  /** Primary X-axis / category field (or numeric X field for `'scatter'`). */
  CategoryField: string;
  /** Numeric Y-axis field (required for `sum`/`avg`/`min`/`max` and `'scatter'`; optional for `count`). */
  ValueField?: string;
  /** Secondary numeric Y-axis field plotted as an overlay line when `ChartType === 'combo'`. */
  SecondaryValueField?: string;
  /** Aggregation operator for `SecondaryValueField` in `'combo'` mode (default `'avg'`). */
  SecondaryOp?: ChartAggregateOp;
  /** Display label for the secondary combo line series. */
  SecondarySeriesLabel?: string;
  /** Optional grouping field producing multiple series. */
  SeriesField?: string;
  /** Aggregation operator applied per bucket (default `'count'`). */
  Op?: ChartAggregateOp;
  /** Optional date bucketing granularity applied to `CategoryField`. */
  DateBucket?: ChartDateBucket;
  /** Ordering applied to output categories (default `'category'`). */
  SortBy?: ChartCategorySort;
  /** Optional cap on top categories; remaining categories collapse into `GroupOverflowLabel`. */
  MaxCategories?: number;
  /** Label for collapsed overflow categories (default `'Other'`). */
  GroupOverflowLabel?: string;
  /** Optional series names toggled off by interactive legend clicks. */
  HiddenSeries?: readonly string[];
  /** When true on `'scatter'` charts, computes an OLS linear trendline and R² fit. */
  ComputeTrendline?: boolean;
}

/** A single named data series aligned 1:1 with {@link ChartProjection.Categories}. */
export interface ChartDataSeries {
  /** Series name (defaults to `'Series'` when `SeriesField` is omitted). */
  Name: string;
  /** Aggregated values aligned with `Categories`. */
  Data: Array<number | null>;
  /** Explicit visual mark type for combo charts (`'bar'` vs `'line'`). */
  SeriesRenderType?: 'bar' | 'line' | 'area';
  /** Axis index (`0` = primary left axis, `1` = secondary right axis for combo charts). */
  AxisIndex?: 0 | 1;
}

/** A single XY point emitted when `ChartType === 'scatter'`. */
export interface ChartScatterPoint {
  X: number;
  Y: number;
  Series: string;
  Record: ViewingRecord;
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

/**
 * Framework-agnostic chart dataset projection returned by {@link ChartSeriesEngine.Build}.
 */
export interface ChartProjection {
  /** Ordered category labels on the X-axis / slice labels. */
  Categories: string[];
  /** One or more aligned series (filtered by `HiddenSeries` if provided). */
  Series: ChartDataSeries[];
  /** All available series names before `HiddenSeries` filtering (used to render legend toggles). */
  AllSeriesNames: string[];
  /** Scatter XY points when `ChartType === 'scatter'`. */
  ScatterPoints?: ChartScatterPoint[];
  /** Optional OLS linear regression trendline when `ChartType === 'scatter'` and `ComputeTrendline` is true. */
  Trendline?: ChartLinearTrendline | null;
  /** Sum of primary visible series values (useful for Donut center KPI total). */
  GrandTotal: number;
  /** Number of input records processed. */
  TotalRecords: number;
  /** Number of distinct categories folded into the overflow bucket, if any. */
  TruncatedCategoryCount: number;
  /** True when any referenced field was blocked by FLS read denial. */
  RestrictedByFls: boolean;
}

interface BucketStats {
  Count: number;
  NumericCount: number;
  Sum: number;
  Min: number | null;
  Max: number | null;
}

/** Minimum number of distinct X points required to compute a meaningful linear regression trendline. */
const MIN_TRENDLINE_POINTS = 2; // Geometric invariant: 2 points define a line
/** Internal sentinel key prefix isolating the synthetic overflow bucket from real category labels like "Other". */
const OVERFLOW_BUCKET_KEY = '__mj_chart_overflow_bucket__';

/**
 * Framework-agnostic L0 engine transforming entity records into category/series datasets
 * (bar, line, area, pie/donut, combo bar+line, scatter w/ trendline) with SQL date-only-safe
 * bucketing, top-N overflow aggregation, legend visibility filtering, and FLS read-denial protection.
 */
export class ChartSeriesEngine {
  /**
   * Builds a {@link ChartProjection} over `records`.
   */
  public static Build(
    records: readonly ViewingRecord[],
    config: ChartSeriesConfig,
    entityInfo?: EntityInfo | null,
    user?: UserInfo | null
  ): ChartProjection {
    const denied = entityInfo && user ? entityInfo.GetDeniedReadFields(user) : new Set<string>();
    const fieldsToCheck = [
      config.CategoryField,
      config.ValueField,
      config.SecondaryValueField,
      config.SeriesField,
    ].filter((f): f is string => Boolean(f && f.trim().length > 0));

    if (fieldsToCheck.some((f) => denied.has(f.trim().toLowerCase()))) {
      return {
        Categories: [],
        Series: [],
        AllSeriesNames: [],
        GrandTotal: 0,
        TotalRecords: 0,
        TruncatedCategoryCount: 0,
        RestrictedByFls: true,
      };
    }

    if (config.ChartType === 'scatter') {
      return this.buildScatter(records, config);
    }

    const op: ChartAggregateOp = config.Op ?? 'count';
    const categoryFieldInfo = entityInfo?.Fields.find(
      (f) => f.Name.toLowerCase() === config.CategoryField.toLowerCase()
    );
    const dateOnly = Boolean(categoryFieldInfo && IsDateOnlySQLType(categoryFieldInfo.Type));

    const seriesNamesSet = new Set<string>();
    const matrix = new Map<string, Map<string, BucketStats>>();
    const secondaryMatrix = new Map<string, BucketStats>();
    const isCombo = config.ChartType === 'combo';
    const secondaryOp: ChartAggregateOp = config.SecondaryOp ?? (config.SecondaryValueField ? 'avg' : 'count');

    for (const record of records) {
      const category = this.formatCategory(record[config.CategoryField], config.DateBucket, dateOnly);
      const seriesName = config.SeriesField
        ? this.formatSimpleLabel(record[config.SeriesField], '(Blank)')
        : config.ValueField
          ? config.ValueField
          : 'Count';

      seriesNamesSet.add(seriesName);
      if (!matrix.has(category)) {
        matrix.set(category, new Map<string, BucketStats>());
      }
      const catMap = matrix.get(category)!;
      let stats = catMap.get(seriesName);
      if (!stats) {
        stats = { Count: 0, NumericCount: 0, Sum: 0, Min: null, Max: null };
        catMap.set(seriesName, stats);
      }
      this.pushBucketValue(stats, config.ValueField ? record[config.ValueField] : undefined);

      if (isCombo) {
        let secStats = secondaryMatrix.get(category);
        if (!secStats) {
          secStats = { Count: 0, NumericCount: 0, Sum: 0, Min: null, Max: null };
          secondaryMatrix.set(category, secStats);
        }
        this.pushBucketValue(secStats, config.SecondaryValueField ? record[config.SecondaryValueField] : undefined);
      }
    }

    // Recompute combined total across all primary series per category for sorting & top-N truncation
    const combinedTotals = new Map<string, number>();
    for (const [cat, seriesMap] of matrix.entries()) {
      let total = 0;
      for (const s of seriesMap.values()) {
        total += this.finalizeBucket(s, op) ?? 0;
      }
      combinedTotals.set(cat, total);
    }

    let orderedCategories = Array.from(matrix.keys());
    const sortBy = config.SortBy ?? 'category';
    if (sortBy === 'value_desc') {
      orderedCategories.sort((a, b) => (combinedTotals.get(b) ?? 0) - (combinedTotals.get(a) ?? 0));
    } else if (sortBy === 'value_asc') {
      orderedCategories.sort((a, b) => (combinedTotals.get(a) ?? 0) - (combinedTotals.get(b) ?? 0));
    } else {
      orderedCategories.sort((a, b) => a.localeCompare(b));
    }

    let orderedKeys = [...orderedCategories];
    let overflowKey: string | null = null;
    let overflowLabel = 'Other';
    let truncatedCategoryCount = 0;
    const maxCats = config.MaxCategories;
    if (typeof maxCats === 'number' && maxCats > 0 && orderedCategories.length > maxCats) {
      overflowLabel = config.GroupOverflowLabel?.trim() || 'Other';
      const kept = orderedCategories.slice(0, maxCats);
      const overflowCats = orderedCategories.slice(maxCats);
      truncatedCategoryCount = overflowCats.length;

      // Isolate the synthetic overflow bucket under a unique internal sentinel key with a FRESH
      // accumulator so a real category literally named "Other" is never mutated or double-counted.
      let sentinelKey = OVERFLOW_BUCKET_KEY;
      while (matrix.has(sentinelKey) || secondaryMatrix.has(sentinelKey)) {
        sentinelKey += '_';
      }
      overflowKey = sentinelKey;

      const overflowMap = new Map<string, BucketStats>();
      const overflowSec: BucketStats = {
        Count: 0,
        NumericCount: 0,
        Sum: 0,
        Min: null,
        Max: null,
      };
      for (const droppedCat of overflowCats) {
        const droppedMap = matrix.get(droppedCat);
        if (droppedMap) {
          for (const [sName, droppedStats] of droppedMap.entries()) {
            const target = overflowMap.get(sName) ?? {
              Count: 0,
              NumericCount: 0,
              Sum: 0,
              Min: null,
              Max: null,
            };
            this.mergeBucketStats(target, droppedStats);
            overflowMap.set(sName, target);
          }
          matrix.delete(droppedCat);
        }
        if (isCombo) {
          const droppedSec = secondaryMatrix.get(droppedCat);
          if (droppedSec) {
            this.mergeBucketStats(overflowSec, droppedSec);
            secondaryMatrix.delete(droppedCat);
          }
        }
      }
      matrix.set(overflowKey, overflowMap);
      if (isCombo) {
        secondaryMatrix.set(overflowKey, overflowSec);
      }
      orderedKeys = [...kept, overflowKey];
      orderedCategories = [...kept, overflowLabel];
    }

    const primarySeriesNames = Array.from(seriesNamesSet).sort((a, b) => a.localeCompare(b));
    const allSeries: ChartDataSeries[] = primarySeriesNames.map((sName) => ({
      Name: sName,
      SeriesRenderType: isCombo ? 'bar' : config.ChartType === 'line' ? 'line' : config.ChartType === 'area' ? 'area' : 'bar',
      AxisIndex: 0,
      Data: orderedKeys.map((catKey) => {
        const stats = matrix.get(catKey)?.get(sName);
        if (!stats) {
          return op === 'count' || op === 'sum' ? 0 : null;
        }
        return this.finalizeBucket(stats, op);
      }),
    }));

    if (isCombo) {
      const secondaryLabel =
        config.SecondarySeriesLabel?.trim() ||
        (config.SecondaryValueField ? `${secondaryOp.toUpperCase()}(${config.SecondaryValueField})` : 'Count (Line)');
      allSeries.push({
        Name: secondaryLabel,
        SeriesRenderType: 'line',
        AxisIndex: 1,
        Data: orderedKeys.map((catKey) => {
          const stats = secondaryMatrix.get(catKey);
          if (!stats) {
            return secondaryOp === 'count' || secondaryOp === 'sum' ? 0 : null;
          }
          return this.finalizeBucket(stats, secondaryOp);
        }),
      });
    }

    const allSeriesNames = allSeries.map((s) => s.Name);
    const hiddenSet = new Set((config.HiddenSeries ?? []).map((h) => h.toLowerCase()));
    const visibleSeries = hiddenSet.size > 0
      ? allSeries.filter((s) => !hiddenSet.has(s.Name.toLowerCase()))
      : allSeries;

    let grandTotal = 0;
    for (const s of visibleSeries) {
      if (s.AxisIndex === 1) continue;
      for (const v of s.Data) {
        if (typeof v === 'number' && Number.isFinite(v)) {
          grandTotal += v;
        }
      }
    }

    return {
      Categories: orderedCategories,
      Series: visibleSeries,
      AllSeriesNames: allSeriesNames,
      GrandTotal: grandTotal,
      TotalRecords: records.length,
      TruncatedCategoryCount: truncatedCategoryCount,
      RestrictedByFls: false,
    };
  }

  private static buildScatter(
    records: readonly ViewingRecord[],
    config: ChartSeriesConfig
  ): ChartProjection {
    const allPoints: ChartScatterPoint[] = [];
    const seriesNamesSet = new Set<string>();
    const yField = config.ValueField ?? config.CategoryField;
    for (const record of records) {
      const x = this.toFiniteNumber(record[config.CategoryField]);
      const y = this.toFiniteNumber(record[yField]);
      if (x === null || y === null) continue;
      const series = config.SeriesField
        ? this.formatSimpleLabel(record[config.SeriesField], 'Default')
        : 'Points';
      seriesNamesSet.add(series);
      allPoints.push({ X: x, Y: y, Series: series, Record: record });
    }

    const allSeriesNames = Array.from(seriesNamesSet).sort((a, b) => a.localeCompare(b));
    const hiddenSet = new Set((config.HiddenSeries ?? []).map((h) => h.toLowerCase()));
    const visiblePoints = hiddenSet.size > 0
      ? allPoints.filter((p) => !hiddenSet.has(p.Series.toLowerCase()))
      : allPoints;

    const trendline = config.ComputeTrendline ? this.computeLinearTrendline(visiblePoints) : null;

    return {
      Categories: [],
      Series: [],
      AllSeriesNames: allSeriesNames,
      ScatterPoints: visiblePoints,
      Trendline: trendline,
      GrandTotal: visiblePoints.length,
      TotalRecords: records.length,
      TruncatedCategoryCount: 0,
      RestrictedByFls: false,
    };
  }

  private static computeLinearTrendline(points: readonly ChartScatterPoint[]): ChartLinearTrendline | null {
    const n = points.length;
    if (n < MIN_TRENDLINE_POINTS) return null;

    let sumX = 0;
    let sumY = 0;
    let minX = Infinity;
    let maxX = -Infinity;
    for (const pt of points) {
      sumX += pt.X;
      sumY += pt.Y;
      if (pt.X < minX) minX = pt.X;
      if (pt.X > maxX) maxX = pt.X;
    }
    if (minX === maxX) return null;

    const meanX = sumX / n;
    const meanY = sumY / n;
    let ssXX = 0;
    let ssYY = 0;
    let ssXY = 0;
    for (const pt of points) {
      const dx = pt.X - meanX;
      const dy = pt.Y - meanY;
      ssXX += dx * dx;
      ssYY += dy * dy;
      ssXY += dx * dy;
    }
    if (ssXX === 0) return null;

    const slope = ssXY / ssXX;
    const intercept = meanY - slope * meanX;
    const r2 = ssYY === 0 ? 1 : Math.min(1, Math.max(0, (ssXY * ssXY) / (ssXX * ssYY)));

    return {
      Slope: slope,
      Intercept: intercept,
      R2: r2,
      StartX: minX,
      StartY: slope * minX + intercept,
      EndX: maxX,
      EndY: slope * maxX + intercept,
    };
  }

  private static pushBucketValue(stats: BucketStats, rawValue: ViewingFieldValue | undefined): void {
    stats.Count++;
    if (rawValue !== undefined) {
      const num = this.toFiniteNumber(rawValue);
      if (num !== null) {
        stats.NumericCount++;
        stats.Sum += num;
        stats.Min = stats.Min === null ? num : Math.min(stats.Min, num);
        stats.Max = stats.Max === null ? num : Math.max(stats.Max, num);
      }
    }
  }

  private static mergeBucketStats(target: BucketStats, incoming: BucketStats): void {
    target.Count += incoming.Count;
    target.NumericCount += incoming.NumericCount;
    target.Sum += incoming.Sum;
    if (incoming.Min !== null) {
      target.Min = target.Min === null ? incoming.Min : Math.min(target.Min, incoming.Min);
    }
    if (incoming.Max !== null) {
      target.Max = target.Max === null ? incoming.Max : Math.max(target.Max, incoming.Max);
    }
  }

  private static finalizeBucket(stats: BucketStats, op: ChartAggregateOp): number | null {
    switch (op) {
      case 'count':
        return stats.Count;
      case 'sum':
        return stats.NumericCount > 0 ? stats.Sum : 0;
      case 'avg':
        return stats.NumericCount > 0 ? stats.Sum / stats.NumericCount : null;
      case 'min':
        return stats.Min;
      case 'max':
        return stats.Max;
    }
  }

  private static toFiniteNumber(raw: ViewingFieldValue): number | null {
    if (raw === null || raw === undefined || raw === '') return null;
    const num = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(num) ? num : null;
  }

  private static formatSimpleLabel(value: ViewingFieldValue, blank: string): string {
    if (value === null || value === undefined) return blank;
    const str = String(value).trim();
    return str.length > 0 ? str : blank;
  }

  private static formatCategory(
    raw: ViewingFieldValue,
    bucket: ChartDateBucket | undefined,
    dateOnly: boolean
  ): string {
    if (raw === null || raw === undefined || raw === '') {
      return '(Blank)';
    }
    if (!bucket) {
      return raw instanceof Date ? raw.toISOString().split('T')[0] : String(raw);
    }

    const date = raw instanceof Date ? raw : new Date(String(raw));
    if (Number.isNaN(date.getTime())) {
      return String(raw);
    }

    // Use UTC components for SQL date-only fields to avoid timezone day-shift
    const year = dateOnly ? date.getUTCFullYear() : date.getFullYear();
    const monthIndex = dateOnly ? date.getUTCMonth() : date.getMonth();
    const day = dateOnly ? date.getUTCDate() : date.getDate();

    switch (bucket) {
      case 'year':
        return String(year);
      case 'quarter':
        return `${year}-Q${Math.floor(monthIndex / 3) + 1}`;
      case 'month':
        return `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
      case 'week': {
        const local = new Date(year, monthIndex, day);
        const dayOffset = (local.getDay() + 6) % 7;
        local.setDate(local.getDate() - dayOffset);
        return `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(
          local.getDate()
        ).padStart(2, '0')}`;
      }
      case 'day':
        return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
}
