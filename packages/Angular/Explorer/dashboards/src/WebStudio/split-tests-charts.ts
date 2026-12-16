/**
 * @fileoverview Pure SVG geometry for the Split Tests charts (L0, no Angular): the cumulative
 * conversion-rate line chart and the posterior 95% credible-interval dot-and-whisker chart.
 * Colors are NOT decided here — each series gets an index the template maps to a token class.
 */
import type { CumulativeSeries, VariantMetrics } from './split-tests-analytics';

/** Line-chart viewBox width (SVG user units; the SVG scales to its container). */
export const LINE_CHART_WIDTH = 640; // user units — wide enough for ~30 daily ticks
/** Line-chart viewBox height. */
export const LINE_CHART_HEIGHT = 240; // user units — 8:3 aspect matches the card
/** Line-chart plot padding: left gutter for % labels, right gutter for endpoint labels. */
const LINE_PAD = { Left: 44, Right: 64, Top: 12, Bottom: 28 } as const; // user units
/** Number of horizontal grid lines / y-axis ticks. */
const Y_TICK_COUNT = 4; // 0%, 1/4, 1/2, 3/4, max → 5 labels
/** Target number of x-axis date labels. */
const X_LABEL_TARGET = 6; // keeps date labels from overlapping at the default width
/** Head-room above the highest observed rate. */
const Y_HEADROOM = 1.15; // 15% so the highest line never touches the top edge
/** Rate-axis rounding step (0.5 percentage points). */
const Y_STEP = 0.005; // y max snaps up to the next 0.5pp

/** Interval-chart viewBox width. */
export const INTERVAL_CHART_WIDTH = 360; // user units
/** Height of one interval row. */
export const INTERVAL_ROW_HEIGHT = 40; // user units — dot + whisker + label
/** Interval-chart horizontal padding (label gutter on the left). */
const INTERVAL_PAD = { Left: 48, Right: 16, Top: 8, Bottom: 24 } as const; // user units

/** Minimum vertical separation between adjacent line-end labels (SVG user units). */
const END_LABEL_MIN_GAP = 12; // prevents adjacent control/treatment labels from colliding

export interface ChartTick {
    Position: number;
    Label: string;
}

export interface LineChartSeries {
    Key: string;
    Label: string;
    IsControl: boolean;
    /** Series index → token class `st-series--{n}`. */
    Index: number;
    Path: string;
    EndX: number;
    EndY: number;
    /** Y coordinate adjusted so close endpoint labels do not overlap vertically. */
    EndLabelY: number;
    EndLabel: string;
}

export interface LineChartGeometry {
    Width: number;
    Height: number;
    PlotLeft: number;
    PlotRight: number;
    PlotTop: number;
    PlotBottom: number;
    YTicks: ChartTick[];
    XTicks: ChartTick[];
    Series: LineChartSeries[];
}

export interface IntervalChartRow {
    Key: string;
    Label: string;
    Index: number;
    Y: number;
    LowX: number;
    HighX: number;
    PointX: number;
    PointLabel: string;
}

export interface IntervalChartGeometry {
    Width: number;
    Height: number;
    PlotLeft: number;
    PlotRight: number;
    AxisY: number;
    Ticks: ChartTick[];
    Rows: IntervalChartRow[];
}

/** `0.1234` → `12.3%`. */
export function FormatPercent(value: number | null | undefined, digits = 1): string {
    return value == null || !Number.isFinite(value) ? '—' : `${(value * 100).toFixed(digits)}%`;
}

/** `2027-03-02` → `Mar 2`. */
export function FormatDayLabel(dayKey: string): string {
    const d = new Date(`${dayKey}T00:00:00Z`);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function niceMax(maxRate: number): number {
    const raw = Math.max(maxRate * Y_HEADROOM, Y_STEP);
    return Math.ceil(raw / Y_STEP) * Y_STEP;
}

/** Builds the cumulative conversion-rate line chart; null when there is nothing to draw. */
export function BuildLineChart(series: CumulativeSeries): LineChartGeometry | null {
    const days = series.Days.length;
    const rates = series.Lines.flatMap((l) => l.Rates.filter((r): r is number => r != null));
    if (days === 0 || rates.length === 0) {
        return null;
    }
    const left = LINE_PAD.Left;
    const right = LINE_CHART_WIDTH - LINE_PAD.Right;
    const top = LINE_PAD.Top;
    const bottom = LINE_CHART_HEIGHT - LINE_PAD.Bottom;
    const yMax = niceMax(Math.max(...rates));
    const x = (i: number): number => (days === 1 ? (left + right) / 2 : left + (i / (days - 1)) * (right - left));
    const y = (r: number): number => bottom - (r / yMax) * (bottom - top);
    const yTicks = Array.from({ length: Y_TICK_COUNT + 1 }, (_v, i) => ({ Position: y((yMax * i) / Y_TICK_COUNT), Label: FormatPercent((yMax * i) / Y_TICK_COUNT) }));
    const step = Math.max(1, Math.ceil(days / X_LABEL_TARGET));
    const xTicks = series.Days.map((d, i) => ({ d, i })).filter(({ i }) => i % step === 0 || i === days - 1).map(({ d, i }) => ({ Position: x(i), Label: FormatDayLabel(d) }));
    const lines = series.Lines.map((line, index): LineChartSeries | null => {
        const points = line.Rates.map((r, i) => (r == null ? null : { X: x(i), Y: y(r), R: r })).filter((p): p is { X: number; Y: number; R: number } => p != null);
        if (points.length === 0) return null;
        const path = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.X.toFixed(1)},${p.Y.toFixed(1)}`).join(' ');
        const end = points[points.length - 1];
        return { Key: line.VariantKey, Label: `${line.VariantKey} · ${line.IsControl ? 'Control' : 'Treatment'}`, IsControl: line.IsControl, Index: index, Path: path, EndX: end.X, EndY: end.Y, EndLabelY: end.Y, EndLabel: FormatPercent(end.R) };
    }).filter((s): s is LineChartSeries => s != null);
    deOverlapEndLabels(lines, top + 8, bottom - 4);
    return { Width: LINE_CHART_WIDTH, Height: LINE_CHART_HEIGHT, PlotLeft: left, PlotRight: right, PlotTop: top, PlotBottom: bottom, YTicks: yTicks, XTicks: xTicks, Series: lines };
}

function deOverlapEndLabels(lines: LineChartSeries[], minY: number, maxY: number): void {
    const sorted = [...lines].sort((a, b) => a.EndY - b.EndY);
    for (let i = 1; i < sorted.length; i++) {
        if (sorted[i].EndLabelY - sorted[i - 1].EndLabelY < END_LABEL_MIN_GAP) {
            sorted[i].EndLabelY = Math.min(maxY, sorted[i - 1].EndLabelY + END_LABEL_MIN_GAP);
        }
    }
    for (let i = sorted.length - 2; i >= 0; i--) {
        if (sorted[i + 1].EndLabelY - sorted[i].EndLabelY < END_LABEL_MIN_GAP) {
            sorted[i].EndLabelY = Math.max(minY, sorted[i + 1].EndLabelY - END_LABEL_MIN_GAP);
        }
    }
}

/** Builds the posterior credible-interval chart for active arms; null without intervals. */
export function BuildIntervalChart(variants: VariantMetrics[]): IntervalChartGeometry | null {
    const arms = variants.filter((v) => !v.IsHoldout && v.CredibleLow != null && v.CredibleHigh != null);
    if (arms.length === 0) {
        return null;
    }
    const maxHigh = Math.max(...arms.map((a) => a.CredibleHigh ?? 0));
    const minLow = Math.min(...arms.map((a) => a.CredibleLow ?? 0));
    const span = Math.max(maxHigh - minLow, Y_STEP);
    const lo = Math.max(0, Math.floor((minLow - span * 0.15) / Y_STEP) * Y_STEP);
    const hi = Math.min(1, Math.ceil((maxHigh + span * 0.15) / Y_STEP) * Y_STEP);
    const left = INTERVAL_PAD.Left;
    const right = INTERVAL_CHART_WIDTH - INTERVAL_PAD.Right;
    const x = (r: number): number => left + ((r - lo) / Math.max(hi - lo, Y_STEP)) * (right - left);
    const rows = arms.map((a, i): IntervalChartRow => ({
        Key: a.VariantKey, Label: a.VariantKey, Index: i, Y: INTERVAL_PAD.Top + INTERVAL_ROW_HEIGHT * i + INTERVAL_ROW_HEIGHT / 2,
        LowX: x(a.CredibleLow ?? 0), HighX: x(a.CredibleHigh ?? 0), PointX: x(a.ConversionRate), PointLabel: FormatPercent(a.ConversionRate),
    }));
    const height = INTERVAL_PAD.Top + INTERVAL_ROW_HEIGHT * arms.length + INTERVAL_PAD.Bottom;
    const ticks = [lo, (lo + hi) / 2, hi].map((r) => ({ Position: x(r), Label: FormatPercent(r) }));
    return { Width: INTERVAL_CHART_WIDTH, Height: height, PlotLeft: left, PlotRight: right, AxisY: height - INTERVAL_PAD.Bottom, Ticks: ticks, Rows: rows };
}
