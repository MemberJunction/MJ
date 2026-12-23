import { EntityInfo, IsDateOnlySQLType, UserInfo } from '@memberjunction/core';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';

/** Supported chart visualizations in {@link ChartSeriesEngine}. */
export type ChartType = 'bar' | 'line' | 'area' | 'pie' | 'donut' | 'scatter' | 'combo';

/** Aggregation functions supported per category/series bucket. */
export type ChartAggregateOp = 'count' | 'sum' | 'avg' | 'min' | 'max';

/** Date bucketing granularity when `CategoryField` holds temporal values. */
export type ChartDateBucket = 'day' | 'week' | 'month' | 'quarter' | 'year';

/** Half-open date or ISO-8601 instant range (`[StartDate, EndExclusiveDate)`) covering a single date bucket. */
export interface DateBucketRange {
  /** Inclusive lower bound of the bucket (`'YYYY-MM-DD'` when date-only, or UTC ISO-8601 instant for timestamps). */
  StartDate: string;
  /** Exclusive upper bound of the bucket (`'YYYY-MM-DD'` when date-only, or UTC ISO-8601 instant for timestamps). */
  EndExclusiveDate: string;
}

/** Options controlling whether {@link BuildDateBucketRange} emits calendar dates or local-timezone UTC instants. */
export interface DateBucketRangeOptions {
  /**
   * When `true` (default), emits bare `'YYYY-MM-DD'` calendar dates matching SQL `date` columns.
   * When `false`, interprets the bucket's local-timezone midnight boundaries `[start, end)` and emits
   * ISO-8601 UTC instants (`start.toISOString()`, `end.toISOString()`), matching `FormatDateBucket(..., dateOnly = false)`
   * across all timezones and DST transitions.
   */
  DateOnly?: boolean;
}

const ISO_YEAR_PATTERN = /^(\d{4})$/;
const ISO_QUARTER_PATTERN = /^(\d{4})-Q([1-4])$/i;
const ISO_MONTH_PATTERN = /^(\d{4})-(\d{2})$/;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_WEEK_PATTERN = /^(\d{4})-W(\d{2})$/i;
const DAYS_PER_WEEK = 7; // Calendar invariant: 7 days in a week
const MONTHS_PER_QUARTER = 3; // Calendar invariant: 3 months per quarter

function formatUtcIsoDate(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function makeStrictUtcDate(year: number, month1Based: number, day: number): Date | null {
  if (!Number.isInteger(year) || !Number.isInteger(month1Based) || !Number.isInteger(day)) {
    return null;
  }
  if (month1Based < 1 || month1Based > 12 || day < 1 || day > 31) {
    return null;
  }
  const date = new Date(Date.UTC(year, month1Based - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month1Based - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

function parseIsoWeekRange(isoYear: number, isoWeek: number): DateBucketRange | null {
  if (isoWeek < 1 || isoWeek > 53) {
    return null;
  }
  // ISO-8601 week 1 is the week containing January 4 (first Thursday of the ISO year).
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const jan4MondayOffset = (jan4.getUTCDay() + 6) % DAYS_PER_WEEK;
  const start = new Date(Date.UTC(isoYear, 0, 4 - jan4MondayOffset + (isoWeek - 1) * DAYS_PER_WEEK));
  const thursday = new Date(start.getTime());
  thursday.setUTCDate(thursday.getUTCDate() + 3);
  if (thursday.getUTCFullYear() !== isoYear) {
    return null;
  }
  const end = new Date(start.getTime());
  end.setUTCDate(end.getUTCDate() + DAYS_PER_WEEK);
  return { StartDate: formatUtcIsoDate(start), EndExclusiveDate: formatUtcIsoDate(end) };
}

/**
 * Formats a raw field value into its canonical date-bucket label (`'YYYY'`, `'YYYY-Q#'`,
 * `'YYYY-MM'`, Monday `'YYYY-MM-DD'`, or `'YYYY-MM-DD'`).
 *
 * Single source of truth shared by {@link ChartSeriesEngine} and Chart/Pivot drill-downs so
 * bucket aggregation and drill-down record matching always agree 100%.
 */
export function FormatDateBucket(
  raw: ViewingFieldValue,
  bucket: ChartDateBucket,
  dateOnly = true,
  blankLabel = '(Blank)'
): string {
  if (raw === null || raw === undefined || raw === '') {
    return blankLabel;
  }
  if (typeof raw === 'string' && raw.trim().length === 0) {
    return blankLabel;
  }
  const date = raw instanceof Date ? raw : new Date(String(raw));
  if (Number.isNaN(date.getTime())) {
    return String(raw).trim() || blankLabel;
  }

  // Use UTC components for SQL date-only fields (and default standalone calls) to prevent timezone day-shift
  const year = dateOnly ? date.getUTCFullYear() : date.getFullYear();
  const monthIndex = dateOnly ? date.getUTCMonth() : date.getMonth();
  const day = dateOnly ? date.getUTCDate() : date.getDate();

  switch (bucket) {
    case 'year':
      return String(year);
    case 'quarter':
      return `${year}-Q${Math.floor(monthIndex / MONTHS_PER_QUARTER) + 1}`;
    case 'month':
      return `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
    case 'week': {
      const utcDate = new Date(Date.UTC(year, monthIndex, day));
      const dayOffset = (utcDate.getUTCDay() + 6) % DAYS_PER_WEEK;
      utcDate.setUTCDate(utcDate.getUTCDate() - dayOffset);
      return formatUtcIsoDate(utcDate);
    }
    case 'day':
      return `${String(year).padStart(4, '0')}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
}

function parseQuarterBucketRange(trimmed: string): DateBucketRange | null {
  const m = ISO_QUARTER_PATTERN.exec(trimmed);
  if (!m) return null;
  const year = Number(m[1]);
  const quarter = Number(m[2]);
  const startMonth = (quarter - 1) * MONTHS_PER_QUARTER + 1;
  const endYear = quarter === 4 ? year + 1 : year;
  const endMonth = quarter === 4 ? 1 : startMonth + MONTHS_PER_QUARTER;
  return {
    StartDate: `${String(year).padStart(4, '0')}-${String(startMonth).padStart(2, '0')}-01`,
    EndExclusiveDate: `${String(endYear).padStart(4, '0')}-${String(endMonth).padStart(2, '0')}-01`,
  };
}

function parseMonthBucketRange(trimmed: string): DateBucketRange | null {
  const m = ISO_MONTH_PATTERN.exec(trimmed);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  const endYear = month === 12 ? year + 1 : year;
  const endMonth = month === 12 ? 1 : month + 1;
  return {
    StartDate: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`,
    EndExclusiveDate: `${String(endYear).padStart(4, '0')}-${String(endMonth).padStart(2, '0')}-01`,
  };
}

function parseWeekBucketRange(trimmed: string): DateBucketRange | null {
  const dateMatch = ISO_DATE_PATTERN.exec(trimmed);
  if (dateMatch) {
    const start = makeStrictUtcDate(Number(dateMatch[1]), Number(dateMatch[2]), Number(dateMatch[3]));
    if (!start) return null;
    const end = new Date(start.getTime());
    end.setUTCDate(end.getUTCDate() + DAYS_PER_WEEK);
    return { StartDate: formatUtcIsoDate(start), EndExclusiveDate: formatUtcIsoDate(end) };
  }
  const isoWeekMatch = ISO_WEEK_PATTERN.exec(trimmed);
  return isoWeekMatch ? parseIsoWeekRange(Number(isoWeekMatch[1]), Number(isoWeekMatch[2])) : null;
}

function parseDayBucketRange(trimmed: string): DateBucketRange | null {
  const m = ISO_DATE_PATTERN.exec(trimmed);
  if (!m) return null;
  const start = makeStrictUtcDate(Number(m[1]), Number(m[2]), Number(m[3]));
  if (!start) return null;
  const end = new Date(start.getTime());
  end.setUTCDate(end.getUTCDate() + 1);
  return { StartDate: formatUtcIsoDate(start), EndExclusiveDate: formatUtcIsoDate(end) };
}

function calendarDateToLocalMidnightIso(isoDate: string): string {
  const m = ISO_DATE_PATTERN.exec(isoDate);
  if (!m) {
    return isoDate;
  }
  const year = Number(m[1]);
  const monthIndex = Number(m[2]) - 1;
  const day = Number(m[3]);
  const instant = new Date(year, monthIndex, day, 0, 0, 0, 0);
  if (year >= 0 && year < 100) {
    instant.setFullYear(year);
  }
  return instant.toISOString();
}

function parseCalendarDateBucketRange(trimmed: string, bucket: ChartDateBucket): DateBucketRange | null {
  switch (bucket) {
    case 'year': {
      const m = ISO_YEAR_PATTERN.exec(trimmed);
      if (!m) return null;
      const year = Number(m[1]);
      return {
        StartDate: `${String(year).padStart(4, '0')}-01-01`,
        EndExclusiveDate: `${String(year + 1).padStart(4, '0')}-01-01`,
      };
    }
    case 'quarter':
      return parseQuarterBucketRange(trimmed);
    case 'month':
      return parseMonthBucketRange(trimmed);
    case 'week':
      return parseWeekBucketRange(trimmed);
    case 'day':
      return parseDayBucketRange(trimmed);
  }
}

/**
 * Parses a date-bucket label produced by {@link FormatDateBucket} (or an ISO `'YYYY-Www'` week label)
 * into a half-open range `[StartDate, EndExclusiveDate)`, or `null` for `'(Blank)'` / invalid labels.
 *
 * When `options?.DateOnly === false`, converts the bucket's local-timezone midnight boundaries to UTC
 * ISO-8601 instants so SQL range filters align 100% with `FormatDateBucket(..., dateOnly = false)`
 * across every timezone and DST transition.
 */
export function BuildDateBucketRange(
  bucketLabel: string,
  bucket: ChartDateBucket,
  options?: DateBucketRangeOptions
): DateBucketRange | null {
  const trimmed = typeof bucketLabel === 'string' ? bucketLabel.trim() : '';
  if (!trimmed || trimmed === '(Blank)') {
    return null;
  }

  const calendarRange = parseCalendarDateBucketRange(trimmed, bucket);
  if (!calendarRange) {
    return null;
  }

  if (options?.DateOnly === false) {
    return {
      StartDate: calendarDateToLocalMidnightIso(calendarRange.StartDate),
      EndExclusiveDate: calendarDateToLocalMidnightIso(calendarRange.EndExclusiveDate),
    };
  }
  return calendarRange;
}

/**
 * Builds a MemberJunction SQL `WHERE` predicate for a date-bucketed field and bucket label:
 * - `'(Blank)'` / empty → `[Field] IS NULL`
 * - Valid bucket range → `([Field] >= '<StartDate>' AND [Field] < '<EndExclusiveDate>')`
 * - Unparseable fallback → `[Field] = '<escaped>'`
 */
export function BuildDateBucketSqlPredicate(
  fieldName: string,
  bucketLabel: string,
  bucket: ChartDateBucket,
  options?: DateBucketRangeOptions
): string {
  const safeField = fieldName.trim().replace(/\]/g, ']]');
  const trimmed = typeof bucketLabel === 'string' ? bucketLabel.trim() : '';
  if (!trimmed || trimmed === '(Blank)') {
    return `[${safeField}] IS NULL`;
  }
  const range = BuildDateBucketRange(trimmed, bucket, options);
  if (range) {
    return `([${safeField}] >= '${range.StartDate}' AND [${safeField}] < '${range.EndExclusiveDate}')`;
  }
  const escaped = trimmed.replace(/'/g, "''");
  return `[${safeField}] = '${escaped}'`;
}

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
  /** Aligned 1:1 with `Categories`; `true` ONLY at the synthetic overflow bucket index, `false` for all real categories (including a real category literally named `"Other"`). */
  CategoryIsOverflow: boolean[];
  /** Index of the synthetic overflow bucket in `Categories`, or `-1` when no overflow bucket is present. */
  OverflowCategoryIndex: number;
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
    const denied = entityInfo && user ? entityInfo.GetEffectiveDeniedReadFields(user) : new Set<string>();
    const fieldsToCheck = [
      config.CategoryField,
      config.ValueField,
      config.SecondaryValueField,
      config.SeriesField,
    ].filter((f): f is string => typeof f === 'string' && f.trim().length > 0);

    if (fieldsToCheck.some((f) => denied.has(f.trim().toLowerCase()))) {
      return {
        Categories: [],
        CategoryIsOverflow: [],
        OverflowCategoryIndex: -1,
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
      const rawOverflowLabel =
        typeof config.GroupOverflowLabel === 'string' ? config.GroupOverflowLabel.trim() : '';
      overflowLabel = rawOverflowLabel || 'Other';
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
      const rawSecondaryLabel =
        typeof config.SecondarySeriesLabel === 'string' ? config.SecondarySeriesLabel.trim() : '';
      const secondaryLabel =
        rawSecondaryLabel ||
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
    const hiddenSet = this.buildHiddenSeriesSet(config.HiddenSeries);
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

    const categoryIsOverflow = orderedKeys.map((catKey) => overflowKey !== null && catKey === overflowKey);
    const overflowCategoryIndex = overflowKey !== null ? orderedKeys.indexOf(overflowKey) : -1;

    return {
      Categories: orderedCategories,
      CategoryIsOverflow: categoryIsOverflow,
      OverflowCategoryIndex: overflowCategoryIndex,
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
    const hiddenSet = this.buildHiddenSeriesSet(config.HiddenSeries);
    const visiblePoints = hiddenSet.size > 0
      ? allPoints.filter((p) => !hiddenSet.has(p.Series.toLowerCase()))
      : allPoints;

    const trendline = config.ComputeTrendline ? this.computeLinearTrendline(visiblePoints) : null;

    return {
      Categories: [],
      CategoryIsOverflow: [],
      OverflowCategoryIndex: -1,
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

  private static buildHiddenSeriesSet(hiddenSeries: unknown): Set<string> {
    const result = new Set<string>();
    if (!Array.isArray(hiddenSeries)) {
      return result;
    }
    for (const entry of hiddenSeries) {
      if (typeof entry === 'string') {
        const normalized = entry.trim().toLowerCase();
        if (normalized.length > 0) {
          result.add(normalized);
        }
      }
    }
    return result;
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
    return FormatDateBucket(raw, bucket, dateOnly);
  }
}
