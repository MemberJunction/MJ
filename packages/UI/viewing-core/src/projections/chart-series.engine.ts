import { EntityInfo, UserInfo } from '@memberjunction/core';
import {
  BuildDateBucketRange as DisplayBuildDateBucketRange,
  ChartSeriesEngine as DisplayChartSeriesEngine,
  FormatDateBucket as DisplayFormatDateBucket,
  type DateBucketRange as DisplayDateBucketRange,
  type DisplayRecord,
} from '@memberjunction/display-core';
import { EscapeSQLString } from '@memberjunction/global';
import { EntitySchemaAdapter } from '../schema/entity-schema.adapter.js';
import { ToDisplayRecord } from '../schema/sql-type-mapping.util.js';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';

/** Supported chart visualizations in {@link ChartSeriesEngine}. */
export type ChartType = 'bar' | 'line' | 'area' | 'pie' | 'donut' | 'scatter' | 'combo';

/** Aggregation functions supported per category/series bucket. */
export type ChartAggregateOp = 'count' | 'sum' | 'avg' | 'min' | 'max';

/** Date bucketing granularity when `CategoryField` holds temporal values. */
export type ChartDateBucket = 'day' | 'week' | 'month' | 'quarter' | 'year';

/** Half-open date or ISO-8601 instant range (`[StartDate, EndExclusiveDate)`) covering a single date bucket. */
export type DateBucketRange = DisplayDateBucketRange;

/** Options controlling whether {@link BuildDateBucketRange} emits calendar dates or local-timezone UTC instants. */
export interface DateBucketRangeOptions {
  /** When `true` (default), emits bare `'YYYY-MM-DD'` calendar dates; when `false`, UTC ISO instants. */
  DateOnly?: boolean;
}

/**
 * Formats a raw field value into its canonical date-bucket label (delegates to `@memberjunction/display-core`).
 */
export function FormatDateBucket(
  raw: ViewingFieldValue,
  bucket: ChartDateBucket,
  dateOnly = true,
  blankLabel = '(Blank)',
): string {
  return DisplayFormatDateBucket(ToDisplayRecord({ v: raw }).v, bucket, dateOnly, blankLabel);
}

/**
 * Parses a date-bucket label into a half-open range `[StartDate, EndExclusiveDate)`
 * (delegates to `@memberjunction/display-core`).
 */
export function BuildDateBucketRange(
  bucketLabel: string,
  bucket: ChartDateBucket,
  options?: DateBucketRangeOptions,
): DateBucketRange | null {
  return DisplayBuildDateBucketRange(bucketLabel, bucket, options?.DateOnly ?? true);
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
  options?: DateBucketRangeOptions,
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
  return `[${safeField}] = '${EscapeSQLString(trimmed)}'`;
}

/** Category ordering modes. */
export type ChartCategorySort = 'category' | 'value_desc' | 'value_asc';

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
}

/** A single named data series aligned 1:1 with {@link ChartProjection.Categories}. */
export interface ChartDataSeries {
  Name: string;
  Data: Array<number | null>;
  SeriesRenderType?: 'bar' | 'line' | 'area';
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

/** Framework-agnostic chart dataset projection returned by {@link ChartSeriesEngine.Build}. */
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

/**
 * MJ viewing-core delegating facade over `@memberjunction/display-core`'s `ChartSeriesEngine`.
 * Eliminates duplicated aggregation logic while resolving `EntityInfo`/`UserInfo` FLS denials.
 */
export class ChartSeriesEngine {
  /**
   * Builds a {@link ChartProjection} over `records`.
   */
  public static Build(
    records: readonly ViewingRecord[],
    config: ChartSeriesConfig,
    entityInfo?: EntityInfo | null,
    user?: UserInfo | null,
  ): ChartProjection {
    const schema = entityInfo ? EntitySchemaAdapter.FromEntity(entityInfo, { User: user }) : null;
    const denied = entityInfo && user ? entityInfo.GetEffectiveDeniedReadFields(user) : undefined;
    const displayRecords: DisplayRecord[] = [];
    const originByDisplay = new WeakMap<DisplayRecord, ViewingRecord>();
    for (const rec of records) {
      const dr = ToDisplayRecord(rec as Record<string, unknown>);
      displayRecords.push(dr);
      originByDisplay.set(dr, rec);
    }

    const projection = DisplayChartSeriesEngine.Build(displayRecords, config, schema, denied);
    if (!projection.ScatterPoints) {
      return {
        ...projection,
        ScatterPoints: undefined,
      };
    }

    return {
      ...projection,
      ScatterPoints: projection.ScatterPoints.map((pt) => ({
        ...pt,
        Record: originByDisplay.get(pt.Record) ?? (pt.Record as ViewingRecord),
      })),
    };
  }
}
