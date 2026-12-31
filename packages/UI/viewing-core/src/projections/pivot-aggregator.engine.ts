import { EntityInfo, UserInfo } from '@memberjunction/core';
import {
  PivotAggregatorEngine as DisplayPivotAggregatorEngine,
  type DisplayRecord,
  type PivotTableProjection as DisplayPivotTableProjection,
} from '@memberjunction/display-core';
import { EntitySchemaAdapter } from '../schema/entity-schema.adapter.js';
import { ToDisplayRecord } from '../schema/sql-type-mapping.util.js';
import type { ChartDateBucket } from './chart-series.engine.js';
import type { ViewingRecord } from '../types/view-metadata.types.js';

/** Aggregation functions supported by {@link PivotAggregatorEngine}. */
export type PivotAggregateOp = 'sum' | 'avg' | 'count' | 'count_distinct' | 'min' | 'max';

/** Display transformation applied to computed pivot cells. */
export type PivotShowAs = 'value' | 'percent_of_row' | 'percent_of_col' | 'percent_of_total';

/** Number formatting preset for pivot & analytical cells. */
export type PivotNumberFormat = 'number' | 'currency' | 'percent' | 'compact' | 'integer';

/** Value-field metric specification for a pivot table. */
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
  Cells: ReadonlyMap<string, Record<string, number | null>>;
  DisplayCells: ReadonlyMap<string, Record<string, number | null>>;
  CellValues: ReadonlyMap<string, Array<number | null>>;
  DisplayCellValues: ReadonlyMap<string, Array<number | null>>;
  RowTotals: Record<string, number | null>;
  DisplayRowTotals: Record<string, number | null>;
  RowTotalValues: Array<number | null>;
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

/** Cross-tabulated pivot table result produced by {@link PivotAggregatorEngine.Build}. */
export interface PivotTableProjection {
  RowFields: string[];
  ColumnFields: string[];
  MetricLabels: string[];
  MetricConfigs: PivotValueConfig[];
  ColumnKeys: string[];
  ColumnHeaders: string[][];
  Rows: PivotRow[];
  ColumnTotals: ReadonlyMap<string, Record<string, number | null>>;
  DisplayColumnTotals: ReadonlyMap<string, Record<string, number | null>>;
  ColumnTotalValues: ReadonlyMap<string, Array<number | null>>;
  DisplayColumnTotalValues: ReadonlyMap<string, Array<number | null>>;
  GrandTotals: Record<string, number | null>;
  DisplayGrandTotals: Record<string, number | null>;
  GrandTotalValues: Array<number | null>;
  DisplayGrandTotalValues: Array<number | null>;
  MetricBounds: Readonly<Record<string, PivotMetricBounds>>;
  MetricBoundsByIndex: PivotMetricBounds[];
  TotalInputRecords: number;
  HasEmptyRows?: boolean;
  OmittedFlsFields: string[];
}

function arrayToMetricRecord(
  values: readonly (number | null)[],
  labels: readonly string[],
): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (let i = 0; i < labels.length; i++) {
    out[labels[i]] = values[i] ?? null;
  }
  return out;
}

function mapValuesToMetricRecords(
  source: ReadonlyMap<string, Array<number | null>>,
  labels: readonly string[],
): Map<string, Record<string, number | null>> {
  const out = new Map<string, Record<string, number | null>>();
  for (const [key, arr] of source.entries()) {
    out.set(key, arrayToMetricRecord(arr, labels));
  }
  return out;
}

function hydrateProjection(display: DisplayPivotTableProjection): PivotTableProjection {
  const labels = display.MetricLabels;
  const rows: PivotRow[] = display.Rows.map((row) => ({
    ...row,
    Cells: mapValuesToMetricRecords(row.CellValues, labels),
    DisplayCells: mapValuesToMetricRecords(row.DisplayCellValues, labels),
    RowTotals: arrayToMetricRecord(row.RowTotalValues, labels),
    DisplayRowTotals: arrayToMetricRecord(row.DisplayRowTotalValues, labels),
  }));

  const metricBounds: Record<string, PivotMetricBounds> = {};
  for (let i = 0; i < labels.length; i++) {
    metricBounds[labels[i]] = display.MetricBoundsByIndex[i] ?? { Min: 0, Max: 0 };
  }

  return {
    RowFields: display.RowFields,
    ColumnFields: display.ColumnFields,
    MetricLabels: display.MetricLabels,
    MetricConfigs: display.MetricConfigs,
    ColumnKeys: display.ColumnKeys,
    ColumnHeaders: display.ColumnHeaders,
    Rows: rows,
    ColumnTotals: mapValuesToMetricRecords(display.ColumnTotalValues, labels),
    DisplayColumnTotals: mapValuesToMetricRecords(display.DisplayColumnTotalValues, labels),
    ColumnTotalValues: display.ColumnTotalValues,
    DisplayColumnTotalValues: display.DisplayColumnTotalValues,
    GrandTotals: arrayToMetricRecord(display.GrandTotalValues, labels),
    DisplayGrandTotals: arrayToMetricRecord(display.DisplayGrandTotalValues, labels),
    GrandTotalValues: display.GrandTotalValues,
    DisplayGrandTotalValues: display.DisplayGrandTotalValues,
    MetricBounds: metricBounds,
    MetricBoundsByIndex: display.MetricBoundsByIndex,
    TotalInputRecords: display.TotalInputRecords,
    HasEmptyRows: display.HasEmptyRows,
    OmittedFlsFields: display.OmittedFlsFields,
  };
}

/**
 * MJ viewing-core delegating facade over `@memberjunction/display-core`'s `PivotAggregatorEngine`.
 * Eliminates duplicated aggregation logic while preserving legacy label-keyed cell maps.
 */
export class PivotAggregatorEngine {
  /**
   * Builds a {@link PivotTableProjection} over `records`.
   */
  public static Build(
    records: readonly ViewingRecord[],
    config: PivotConfig,
    entityInfo?: EntityInfo | null,
    user?: UserInfo | null,
  ): PivotTableProjection {
    const schema = entityInfo ? EntitySchemaAdapter.FromEntity(entityInfo, { User: user }) : null;
    const denied = entityInfo && user ? entityInfo.GetEffectiveDeniedReadFields(user) : undefined;
    const displayRecords: DisplayRecord[] = records.map((r) => ToDisplayRecord(r as Record<string, unknown>));
    const displayProjection = DisplayPivotAggregatorEngine.Build(displayRecords, config, schema, denied);
    return hydrateProjection(displayProjection);
  }

  /**
   * Formats a pivot numeric value according to its {@link PivotValueConfig}.
   */
  public static FormatValue(
    value: number | null | undefined,
    metric?: PivotValueConfig,
  ): string {
    return DisplayPivotAggregatorEngine.FormatValue(value, metric);
  }

  /**
   * Flattens a {@link PivotTableProjection} into a rectangular export matrix ready for CSV/XLSX.
   */
  public static FlattenToExportMatrix(
    projection: PivotTableProjection,
    includeGrandTotal: boolean = true,
  ): PivotExportMatrix {
    return DisplayPivotAggregatorEngine.FlattenToExportMatrix(projection, includeGrandTotal);
  }
}
