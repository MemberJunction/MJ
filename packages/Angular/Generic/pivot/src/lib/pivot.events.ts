import {
  MJCancellableEventArgs,
  MJEventArgs,
  type PivotCellVisualization,
  type PivotRow,
} from '@memberjunction/display-core';

/** Fired synchronously before a hierarchical subtotal row expands or collapses. */
export class BeforePivotToggleGroupEventArgs extends MJCancellableEventArgs<unknown> {
  public readonly GroupKey: string;
  public readonly NextCollapsed: boolean;

  constructor(source: unknown, groupKey: string, nextCollapsed: boolean) {
    super(source);
    this.GroupKey = groupKey;
    this.NextCollapsed = nextCollapsed;
  }
}

/** Fired after a hierarchical subtotal row toggles. */
export class AfterPivotToggleGroupEventArgs extends MJEventArgs<unknown> {
  public readonly GroupKey: string;
  public readonly IsCollapsed: boolean;

  constructor(source: unknown, groupKey: string, isCollapsed: boolean) {
    super(source);
    this.GroupKey = groupKey;
    this.IsCollapsed = isCollapsed;
  }
}

/** Fired synchronously before pivot row sort direction changes. */
export class BeforePivotSortChangeEventArgs extends MJCancellableEventArgs<unknown> {
  public readonly NextDirection: 'asc' | 'desc';

  constructor(source: unknown, nextDirection: 'asc' | 'desc') {
    super(source);
    this.NextDirection = nextDirection;
  }
}

/** Fired after pivot row sort direction changes. */
export class AfterPivotSortChangeEventArgs extends MJEventArgs<unknown> {
  public readonly Direction: 'asc' | 'desc';

  constructor(source: unknown, direction: 'asc' | 'desc') {
    super(source);
    this.Direction = direction;
  }
}

/** Fired synchronously before a pivot cell drill-down activates. */
export class BeforePivotCellDrillDownEventArgs extends MJCancellableEventArgs<unknown> {
  public readonly Row: PivotRow | null;
  public readonly ColumnKey: string | null;
  public readonly MetricIndex: number;
  public readonly Value: number | null;

  constructor(
    source: unknown,
    row: PivotRow | null,
    columnKey: string | null,
    metricIndex: number,
    value: number | null,
  ) {
    super(source);
    this.Row = row;
    this.ColumnKey = columnKey;
    this.MetricIndex = metricIndex;
    this.Value = value;
  }
}

/** Fired after a pivot cell drill-down activates. */
export class AfterPivotCellDrillDownEventArgs extends MJEventArgs<unknown> {
  public readonly Row: PivotRow | null;
  public readonly ColumnKey: string | null;
  public readonly MetricIndex: number;
  public readonly Value: number | null;

  constructor(
    source: unknown,
    row: PivotRow | null,
    columnKey: string | null,
    metricIndex: number,
    value: number | null,
  ) {
    super(source);
    this.Row = row;
    this.ColumnKey = columnKey;
    this.MetricIndex = metricIndex;
    this.Value = value;
  }
}

/** Fired synchronously before cell visualization mode switches (`none` / `heatmap` / `databars`). */
export class BeforePivotVisualizationChangeEventArgs extends MJCancellableEventArgs<unknown> {
  public readonly NextMode: PivotCellVisualization;

  constructor(source: unknown, nextMode: PivotCellVisualization) {
    super(source);
    this.NextMode = nextMode;
  }
}

/** Fired after cell visualization mode switches. */
export class AfterPivotVisualizationChangeEventArgs extends MJEventArgs<unknown> {
  public readonly Mode: PivotCellVisualization;

  constructor(source: unknown, mode: PivotCellVisualization) {
    super(source);
    this.Mode = mode;
  }
}
