import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/display-core';

/**
 * Public types for @memberjunction/ng-charts.
 *
 * Everything in this file is the package's published contract:
 * renaming a member or changing its meaning after release is a breaking change.
 */

/**
 * A design-token color reference: `var(--token-name)`.
 * The shared chart controller falls back to its semantic palette for invalid tokens.
 */
export type ChartColor = string;

/** One series of a bar or area chart. */
export interface ChartSeries {
    Name: string;
    /** Aligned index-for-index with `Categories`. `null`, `NaN` and `±Infinity` are missing values; how each chart draws them is in the README's Data rules table. */
    Values: ReadonlyArray<number | null>;
    /** Format this measure independently when units differ across a shared axis. */
    ValueFormatter?: ChartValueFormatter;
    Color?: ChartColor;
}

/** One slice of a donut chart. */
export interface DonutSlice {
    Label: string;
    Value: number | null;
    Color?: ChartColor;
}

/** Formats RAW values for axes, tooltips, the data table and announcements. */
export type ChartValueFormatter = (value: number) => string;

/** Default formatter: locale-aware grouping (e.g. 12,345). */
export const DefaultValueFormatter: ChartValueFormatter = (value: number): string => value.toLocaleString();

/** Emitted by bar and area charts. Indexes always refer to the caller's input arrays. */
export interface ChartPointEvent {
    CategoryIndex: number;
    Category: string;
    SeriesIndex: number;
    SeriesName: string;
    /** The caller's raw value, never the rendered/normalized one. */
    Value: number | null;
    /** 0–100 share of the category total in StackMode 'percent'; null otherwise. */
    Percent: number | null;
}

/** Emitted by the donut chart. */
export interface ChartSliceEvent {
    SliceIndex: number;
    Label: string;
    Value: number | null;
    /** 0–100 share of the non-negative total. */
    Percent: number;
}

export type BarOrientation = 'horizontal' | 'vertical';
export type AreaStackMode = 'none' | 'stacked' | 'percent';
export type AreaCurve = 'smooth' | 'linear';

/** Emitted when a user clicks an interactive legend item to toggle a series or slice. */
export interface ChartSeriesToggleEvent {
    SeriesName: string;
    SeriesIndex: number;
    /** True if the series is now visible; false if it was muted/hidden. */
    Visible: boolean;
}

/** Emitted by `<mj-combo-chart>` when a bar segment or line point is activated. */
export interface ComboChartPointEvent {
    CategoryIndex: number;
    Category: string;
    SeriesIndex: number;
    SeriesName: string;
    Value: number | null;
    /** `0` for primary left-axis bar series; `1` for secondary right-axis line series. */
    AxisIndex: 0 | 1;
}

/** One cartesian datum plotted by `<mj-scatter-chart>`. */
export interface ScatterChartPoint {
    X: number;
    Y: number;
    Series: string;
    Label?: string;
    Color?: ChartColor;
    Data?: Record<string, unknown>;
}

/** Ordinary least-squares regression line overlaid on `<mj-scatter-chart>`. */
export interface ScatterChartTrendline {
    Slope: number;
    Intercept: number;
    R2: number;
    StartX: number;
    StartY: number;
    EndX: number;
    EndY: number;
}

/** Emitted by `<mj-scatter-chart>` when a point is clicked or activated via keyboard. */
export interface ScatterChartPointEvent {
    PointIndex: number;
    Point: ScatterChartPoint;
}

/** Cancelable event fired BEFORE a chart datum/segment/slice is activated. Set `Cancel = true` to veto. */
export class BeforeChartPointSelectEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource | null> {
    constructor(
        public readonly SeriesIndex: number,
        public readonly PointIndex: number,
        public readonly ChartKind: string,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

/** Event fired AFTER a non-canceled chart datum/segment/slice activation completes. */
export class AfterChartPointSelectEventArgs<TSource = unknown> extends MJEventArgs<TSource | null> {
    constructor(
        public readonly SeriesIndex: number,
        public readonly PointIndex: number,
        public readonly ChartKind: string,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

/** Cancelable event fired BEFORE an interactive legend click toggles a series. Set `Cancel = true` to veto. */
export class BeforeChartSeriesToggleEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource | null> {
    constructor(
        public readonly SeriesName: string,
        public readonly SeriesIndex: number,
        public readonly NextVisible: boolean,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

/** Event fired AFTER a non-canceled legend series toggle completes. */
export class AfterChartSeriesToggleEventArgs<TSource = unknown> extends MJEventArgs<TSource | null> {
    constructor(
        public readonly SeriesName: string,
        public readonly SeriesIndex: number,
        public readonly Visible: boolean,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

/** Serializable chart display state for `GetState()` / `ApplyState()`. */
export interface ChartViewState {
    HiddenSeries: string[];
    ShowLegend: boolean;
    ShowDataLabels: boolean;
    ShowTooltip: boolean;
}
