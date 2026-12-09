import { EntityInfo, IsDateOnlySQLType, UserInfo } from '@memberjunction/core';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';

/** Supported chart visualizations in {@link ChartSeriesEngine}. */
export type ChartType = 'bar' | 'line' | 'area' | 'pie' | 'donut' | 'scatter';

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
}

/** A single named data series aligned 1:1 with {@link ChartProjection.Categories}. */
export interface ChartDataSeries {
  /** Series name (defaults to `'Series'` when `SeriesField` is omitted). */
  Name: string;
  /** Aggregated values aligned with `Categories`. */
  Data: Array<number | null>;
}

/** A single XY point emitted when `ChartType === 'scatter'`. */
export interface ChartScatterPoint {
  X: number;
  Y: number;
  Series: string;
  Record: ViewingRecord;
}

/**
 * Framework-agnostic chart dataset projection returned by {@link ChartSeriesEngine.Build}.
 */
export interface ChartProjection {
  /** Ordered category labels on the X-axis / slice labels. */
  Categories: string[];
  /** One or more aligned series. */
  Series: ChartDataSeries[];
  /** Scatter XY points when `ChartType === 'scatter'`. */
  ScatterPoints?: ChartScatterPoint[];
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

/**
 * Framework-agnostic L0 engine transforming entity records into category/series datasets
 * (bar, line, area, pie/donut, scatter) with SQL date-only-safe bucketing, top-N overflow
 * aggregation, and FLS read-denial protection.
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
    const fieldsToCheck = [config.CategoryField, config.ValueField, config.SeriesField].filter(
      (f): f is string => Boolean(f && f.trim().length > 0)
    );
    if (fieldsToCheck.some((f) => denied.has(f.trim().toLowerCase()))) {
      return {
        Categories: [],
        Series: [],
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

    const categoryTotals = new Map<string, number>();
    const seriesNamesSet = new Set<string>();
    const matrix = new Map<string, Map<string, BucketStats>>();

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

      stats.Count++;
      if (config.ValueField) {
        const num = this.toFiniteNumber(record[config.ValueField]);
        if (num !== null) {
          stats.NumericCount++;
          stats.Sum += num;
          stats.Min = stats.Min === null ? num : Math.min(stats.Min, num);
          stats.Max = stats.Max === null ? num : Math.max(stats.Max, num);
        }
      }

      const currentVal = this.finalizeBucket(stats, op) ?? 0;
      categoryTotals.set(category, currentVal);
    }

    // Recompute combined total across all series per category for sorting & top-N truncation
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

    let truncatedCategoryCount = 0;
    const maxCats = config.MaxCategories;
    if (typeof maxCats === 'number' && maxCats > 0 && orderedCategories.length > maxCats) {
      const overflowLabel = config.GroupOverflowLabel?.trim() || 'Other';
      const kept = orderedCategories.slice(0, maxCats);
      const overflowCats = orderedCategories.slice(maxCats);
      truncatedCategoryCount = overflowCats.length;

      const overflowMap = matrix.get(overflowLabel) ?? new Map<string, BucketStats>();
      for (const droppedCat of overflowCats) {
        const droppedMap = matrix.get(droppedCat);
        if (!droppedMap) continue;
        for (const [sName, droppedStats] of droppedMap.entries()) {
          const target = overflowMap.get(sName) ?? {
            Count: 0,
            NumericCount: 0,
            Sum: 0,
            Min: null,
            Max: null,
          };
          target.Count += droppedStats.Count;
          target.NumericCount += droppedStats.NumericCount;
          target.Sum += droppedStats.Sum;
          if (droppedStats.Min !== null) {
            target.Min = target.Min === null ? droppedStats.Min : Math.min(target.Min, droppedStats.Min);
          }
          if (droppedStats.Max !== null) {
            target.Max = target.Max === null ? droppedStats.Max : Math.max(target.Max, droppedStats.Max);
          }
          overflowMap.set(sName, target);
        }
        matrix.delete(droppedCat);
      }
      matrix.set(overflowLabel, overflowMap);
      orderedCategories = [...kept, overflowLabel];
    }

    const seriesNames = Array.from(seriesNamesSet).sort((a, b) => a.localeCompare(b));
    const series: ChartDataSeries[] = seriesNames.map((sName) => ({
      Name: sName,
      Data: orderedCategories.map((cat) => {
        const stats = matrix.get(cat)?.get(sName);
        if (!stats) {
          return op === 'count' || op === 'sum' ? 0 : null;
        }
        return this.finalizeBucket(stats, op);
      }),
    }));

    return {
      Categories: orderedCategories,
      Series: series,
      TotalRecords: records.length,
      TruncatedCategoryCount: truncatedCategoryCount,
      RestrictedByFls: false,
    };
  }

  private static buildScatter(
    records: readonly ViewingRecord[],
    config: ChartSeriesConfig
  ): ChartProjection {
    const points: ChartScatterPoint[] = [];
    const yField = config.ValueField ?? config.CategoryField;
    for (const record of records) {
      const x = this.toFiniteNumber(record[config.CategoryField]);
      const y = this.toFiniteNumber(record[yField]);
      if (x === null || y === null) continue;
      const series = config.SeriesField
        ? this.formatSimpleLabel(record[config.SeriesField], 'Default')
        : 'Points';
      points.push({ X: x, Y: y, Series: series, Record: record });
    }

    return {
      Categories: [],
      Series: [],
      ScatterPoints: points,
      TotalRecords: records.length,
      TruncatedCategoryCount: 0,
      RestrictedByFls: false,
    };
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
