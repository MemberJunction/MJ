import type {
  ChartDateBucket,
  PivotCellVisualization,
  PivotRow,
  PivotValueConfig,
} from '@memberjunction/display-core';

/** Context passed to optional custom cell templates in {@link MJPivotComponent}. */
export interface PivotCellTemplateContext {
  $implicit: string;
  FormattedValue: string;
  RawValue: number | null;
  Row: PivotRow;
  ColumnKey: string;
  MetricIndex: number;
}

/** Serializable pivot UI state snapshot. */
export interface PivotComponentState {
  CollapsedRowKeys: string[];
  SortDirection: 'asc' | 'desc';
  CellVisualization: PivotCellVisualization;
  HideEmptyRows?: boolean;
}

/** Flattened column slot aligned with `(ColumnKey, MetricIndex)`. */
export interface PivotMetricColumnSlot {
  ColumnKey: string;
  ColumnLabel: string;
  MetricIndex: number;
  MetricLabel: string;
  MetricConfig: PivotValueConfig;
}

/** Preset alias type for date bucketing configuration passed into `<mj-pivot>`. */
export type PivotDateBucketsMap = Readonly<Record<string, ChartDateBucket>>;
