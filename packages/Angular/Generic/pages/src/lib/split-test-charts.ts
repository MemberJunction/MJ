/**
 * @fileoverview Pure SVG geometry for the Split Test charts (L0, no Angular): the cumulative
 * conversion-rate line chart and the posterior 95% credible-interval dot-and-whisker chart.
 * Colors are NOT decided here — each series gets a `ColorIndex` (0..SPLIT_TEST_SERIES_COUNT-1)
 * the template maps to a design-token series color. Built for multi-arm tests: 6+ arms keep
 * distinct colors, de-collided end labels (with leader lines) and evenly spaced interval rows.
 */
import { UUIDMap } from '@memberjunction/global';
import type { CumulativeSeries, VariantMetrics } from './split-test-analytics';

/** Line-chart viewBox width (SVG user units; the SVG scales to its container). */
export const LINE_CHART_WIDTH = 640; // user units — wide enough for ~30 daily ticks
/** Line-chart viewBox height. */
export const LINE_CHART_HEIGHT = 240; // user units — 8:3 aspect matches the card
/** Line-chart plot padding: left gutter for % labels, right gutter for endpoint labels. */
const LINE_PAD = { Left: 44, Right: 128, Top: 12, Bottom: 28 } as const; // user units — 128 ≥ 13 (leader offset) + 17 chars × 6.6 ("ABCDEFGHI… 100.0%"), so endpoint text never leaves [0, Width]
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
export const INTERVAL_ROW_HEIGHT = 42; // user units — point label + dot + whisker caps, with breathing room for 6+ arms
/** Interval-chart padding: top room for row 0's point label (drawn 10 units above), left label gutter. */
const INTERVAL_PAD = { Left: 56, Right: 16, Top: 14, Bottom: 24 } as const; // user units

/** Longest variant key drawn in an endpoint label before truncating with `…` (full text lives in the SVG `<title>`). */
export const END_LABEL_MAX_KEY_CHARS = 10; // 10 chars keeps "key 14.2%" inside the right gutter at 11px bold
/** Horizontal offset from a line's endpoint dot to its label text (leader-line labels sit further out). */
const END_LABEL_OFFSET = { Plain: 8, Leader: 13 } as const; // user units — must match the widget template's x offsets
/** Conservative advance width of one 11px bold endpoint-label character (SVG user units). */
const END_LABEL_CHAR_WIDTH = 6.6; // user units — ~0.6em at 11px; over-estimates so text never clips
/** Minimum horizontal separation between adjacent x-axis date labels (SVG user units). */
export const MIN_X_TICK_GAP = 42; // user units — "Mar 22" at 10px is ~34 units wide, plus air

/** Minimum vertical separation between adjacent line-end labels (SVG user units). */
export const END_LABEL_MIN_GAP = 14; // 11px bold label text + 3 units of air, so 6+ converging arms never overlap
/** Extra vertical room added per chart when many arms need stacked end labels. */
const END_LABEL_STACK_SLACK = 16; // user units — keeps the top/bottom label off the plot edges
/** Inset of the end-label band from the plot top / bottom edges. */
const END_LABEL_INSET = { Top: 8, Bottom: 4 } as const; // user units — labels are baseline-anchored (+4)
/** A label shifted further than this from its dot gets a leader line back to the dot. */
const LEADER_LINE_MIN_OFFSET = 4; // user units — smaller shifts read as attached without a connector

/** Number of distinct series colors the widget's stylesheet defines (`--st-series-0..7`). */
export const SPLIT_TEST_SERIES_COUNT = 8; // 8 distinct semantic design-token series colors (--st-series-0..7)

/** Maps an arm index onto a series color slot, wrapping past {@link SPLIT_TEST_SERIES_COUNT}. */
export function SeriesIndexOf(index: number): number {
    return ((index % SPLIT_TEST_SERIES_COUNT) + SPLIT_TEST_SERIES_COUNT) % SPLIT_TEST_SERIES_COUNT;
}

export interface ChartTick {
    Position: number;
    Label: string;
}

export interface LineChartSeries {
    /** `MJ: Split Test Variants` ID of the arm. */
    VariantID: string;
    Key: string;
    Label: string;
    IsControl: boolean;
    /** Arm index in the series (kept for backwards compatibility). */
    Index: number;
    /** Series color slot (`SeriesIndexOf(Index)`) → `[data-series]` token color. */
    ColorIndex: number;
    Path: string;
    EndX: number;
    EndY: number;
    /** Y coordinate adjusted so close endpoint labels do not overlap vertically. */
    EndLabelY: number;
    EndLabel: string;
    /** Visible endpoint label: the key truncated to {@link END_LABEL_MAX_KEY_CHARS} chars (`…`) + `EndLabel`. */
    EndLabelText: string;
    /** Full, untruncated endpoint description for the SVG `<title>`: `Key · Name (EndLabel)`. */
    EndTitle: string;
    /** True when the label moved far enough from its dot to need a connector line. */
    HasLeaderLine: boolean;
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
    /** `MJ: Split Test Variants` ID of the arm. */
    VariantID: string;
    Key: string;
    Label: string;
    /** Arm index (kept for backwards compatibility). */
    Index: number;
    /** Series color slot (`SeriesIndexOf(Index)`) → `[data-series]` token color. */
    ColorIndex: number;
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

/**
 * One stable series color per arm, keyed by variant ID, from the full ordered variant list
 * (holdouts included) — so charts that skip holdouts or arms without data never shift colors
 * relative to the variants table.
 */
export function BuildVariantColorIndexMap(variants: ReadonlyArray<Pick<VariantMetrics, 'VariantID'>>): UUIDMap<number> {
    return new UUIDMap<number>(variants.map((v, i): [string, number] => [v.VariantID, SeriesIndexOf(i)]));
}

/** `key` truncated to {@link END_LABEL_MAX_KEY_CHARS} characters with a trailing `…`. */
export function TruncateEndLabelKey(key: string): string {
    return key.length > END_LABEL_MAX_KEY_CHARS ? `${key.slice(0, END_LABEL_MAX_KEY_CHARS - 1)}…` : key;
}

/** Approximate rendered width of an endpoint label (SVG user units). */
export function EstimateEndLabelWidth(text: string): number {
    return text.length * END_LABEL_CHAR_WIDTH;
}

/** Endpoint-label x coordinate (text start) for a series — the template draws the text here. */
export function EndLabelX(series: Pick<LineChartSeries, 'EndX' | 'HasLeaderLine'>): number {
    return series.EndX + (series.HasLeaderLine ? END_LABEL_OFFSET.Leader : END_LABEL_OFFSET.Plain);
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

/** Chart height: the default, or taller when many arms need stacked end labels. */
function lineChartHeight(lineCount: number): number {
    return Math.max(LINE_CHART_HEIGHT, LINE_PAD.Top + LINE_PAD.Bottom + lineCount * END_LABEL_MIN_GAP + END_LABEL_STACK_SLACK);
}

/**
 * X-axis date ticks: every `step`-th day plus the last day. The last day replaces the tick before
 * it when the two would sit closer than {@link MIN_X_TICK_GAP}, so date labels never overlap.
 */
function buildXTicks(days: string[], x: (i: number) => number): ChartTick[] {
    const step = Math.max(1, Math.ceil(days.length / X_LABEL_TARGET));
    const indexes = days.map((_d, i) => i).filter((i) => i % step === 0);
    const last = days.length - 1;
    if (indexes[indexes.length - 1] !== last) {
        if (indexes.length > 1 && x(last) - x(indexes[indexes.length - 1]) < MIN_X_TICK_GAP) {
            indexes.pop();
        }
        indexes.push(last);
    }
    return indexes.map((i) => ({ Position: x(i), Label: FormatDayLabel(days[i]) }));
}

/**
 * Builds the cumulative conversion-rate line chart; null when there is nothing to draw.
 * `colorMap` (from {@link BuildVariantColorIndexMap}) pins each arm's color to its variants-table slot.
 */
export function BuildLineChart(series: CumulativeSeries, colorMap?: UUIDMap<number>): LineChartGeometry | null {
    const days = series.Days.length;
    const rates = series.Lines.flatMap((l) => l.Rates.filter((r): r is number => r != null));
    if (days === 0 || rates.length === 0) {
        return null;
    }
    const drawableCount = series.Lines.filter((l) => l.Rates.some((r) => r != null)).length;
    const height = lineChartHeight(drawableCount);
    const left = LINE_PAD.Left;
    const right = LINE_CHART_WIDTH - LINE_PAD.Right;
    const top = LINE_PAD.Top;
    const bottom = height - LINE_PAD.Bottom;
    const yMax = niceMax(Math.max(...rates));
    const x = (i: number): number => (days === 1 ? (left + right) / 2 : left + (i / (days - 1)) * (right - left));
    const y = (r: number): number => bottom - (r / yMax) * (bottom - top);
    const yTicks = Array.from({ length: Y_TICK_COUNT + 1 }, (_v, i) => ({ Position: y((yMax * i) / Y_TICK_COUNT), Label: FormatPercent((yMax * i) / Y_TICK_COUNT) }));
    const xTicks = buildXTicks(series.Days, x);
    const lines = series.Lines.map((line, index) => buildLineSeries(line, index, colorMap?.Get(line.VariantID) ?? SeriesIndexOf(index), x, y)).filter((s): s is LineChartSeries => s != null);
    deOverlapEndLabels(lines, top + END_LABEL_INSET.Top, bottom - END_LABEL_INSET.Bottom);
    for (const l of lines) {
        l.HasLeaderLine = Math.abs(l.EndLabelY - l.EndY) > LEADER_LINE_MIN_OFFSET;
    }
    return { Width: LINE_CHART_WIDTH, Height: height, PlotLeft: left, PlotRight: right, PlotTop: top, PlotBottom: bottom, YTicks: yTicks, XTicks: xTicks, Series: lines };
}

/** One arm's path + endpoint; null when the arm has no observed rate yet. */
function buildLineSeries(line: CumulativeSeries['Lines'][number], index: number, colorIndex: number, x: (i: number) => number, y: (r: number) => number): LineChartSeries | null {
    const points = line.Rates.map((r, i) => (r == null ? null : { X: x(i), Y: y(r), R: r })).filter((p): p is { X: number; Y: number; R: number } => p != null);
    if (points.length === 0) return null;
    const path = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.X.toFixed(1)},${p.Y.toFixed(1)}`).join(' ');
    const end = points[points.length - 1];
    const endLabel = FormatPercent(end.R);
    return {
        VariantID: line.VariantID, Key: line.VariantKey, Label: `${line.VariantKey} · ${line.IsControl ? 'Control' : 'Treatment'}`, IsControl: line.IsControl, Index: index, ColorIndex: colorIndex,
        Path: path, EndX: end.X, EndY: end.Y, EndLabelY: end.Y, EndLabel: endLabel, HasLeaderLine: false,
        EndLabelText: `${TruncateEndLabelKey(line.VariantKey)} ${endLabel}`, EndTitle: `${line.VariantKey} · ${line.Name} (${endLabel})`,
    };
}

/** A run of end labels stacked `END_LABEL_MIN_GAP` apart, starting at `Top`. */
interface LabelCluster {
    Items: LineChartSeries[];
    Top: number;
}

/** Height a cluster's stack occupies (first to last label baseline). */
function clusterSpan(cluster: LabelCluster): number {
    return (cluster.Items.length - 1) * END_LABEL_MIN_GAP;
}

/** Centers a cluster on the mean of its labels' desired Y, then clamps it inside [minY, maxY]. */
function placeCluster(cluster: LabelCluster, minY: number, maxY: number): void {
    const mean = cluster.Items.reduce((sum, l) => sum + l.EndY, 0) / cluster.Items.length;
    const ideal = mean - clusterSpan(cluster) / 2;
    cluster.Top = Math.min(Math.max(ideal, minY), Math.max(minY, maxY - clusterSpan(cluster)));
}

/**
 * Moves end labels apart so adjacent ones are at least `END_LABEL_MIN_GAP` apart, keeping each
 * colliding group balanced around its curves' mean endpoint and clamped inside `[minY, maxY]`.
 * Greedy cluster merge: walk labels top to bottom; whenever a cluster overlaps the previous one,
 * merge and re-center. Runs in O(n²) worst case for n arms (n is single digits).
 */
function deOverlapEndLabels(lines: LineChartSeries[], minY: number, maxY: number): void {
    const sorted = [...lines].sort((a, b) => a.EndY - b.EndY);
    const clusters: LabelCluster[] = [];
    for (const line of sorted) {
        const cluster: LabelCluster = { Items: [line], Top: line.EndY };
        placeCluster(cluster, minY, maxY);
        clusters.push(cluster);
        while (clusters.length > 1) {
            const last = clusters[clusters.length - 1];
            const prev = clusters[clusters.length - 2];
            if (prev.Top + clusterSpan(prev) + END_LABEL_MIN_GAP <= last.Top) break;
            clusters.splice(clusters.length - 2, 2, { Items: [...prev.Items, ...last.Items], Top: prev.Top });
            placeCluster(clusters[clusters.length - 1], minY, maxY);
        }
    }
    for (const cluster of clusters) {
        cluster.Items.forEach((l, i) => {
            l.EndLabelY = cluster.Top + i * END_LABEL_MIN_GAP;
        });
    }
}

/**
 * Builds the posterior credible-interval chart for active arms; null without intervals. The axis
 * spans every arm's interval AND its point estimate (a snapshot rate can sit outside its
 * persisted interval), so no dot escapes the viewBox. `colorMap` pins colors to the table's slots.
 */
export function BuildIntervalChart(variants: VariantMetrics[], colorMap?: UUIDMap<number>): IntervalChartGeometry | null {
    const arms = variants.filter((v) => !v.IsHoldout && v.CredibleLow != null && v.CredibleHigh != null);
    if (arms.length === 0) {
        return null;
    }
    const maxHigh = Math.max(...arms.map((a) => Math.max(a.CredibleHigh ?? 0, a.ConversionRate)));
    const minLow = Math.min(...arms.map((a) => Math.min(a.CredibleLow ?? 0, a.ConversionRate)));
    const span = Math.max(maxHigh - minLow, Y_STEP);
    const lo = Math.max(0, Math.floor((minLow - span * 0.15) / Y_STEP) * Y_STEP);
    const hi = Math.min(1, Math.ceil((maxHigh + span * 0.15) / Y_STEP) * Y_STEP);
    const left = INTERVAL_PAD.Left;
    const right = INTERVAL_CHART_WIDTH - INTERVAL_PAD.Right;
    const x = (r: number): number => left + ((r - lo) / Math.max(hi - lo, Y_STEP)) * (right - left);
    const rows = arms.map((a, i): IntervalChartRow => ({
        VariantID: a.VariantID, Key: a.VariantKey, Label: a.VariantKey, Index: i, ColorIndex: colorMap?.Get(a.VariantID) ?? SeriesIndexOf(i), Y: INTERVAL_PAD.Top + INTERVAL_ROW_HEIGHT * i + INTERVAL_ROW_HEIGHT / 2,
        LowX: x(a.CredibleLow ?? 0), HighX: x(a.CredibleHigh ?? 0), PointX: x(a.ConversionRate), PointLabel: FormatPercent(a.ConversionRate),
    }));
    const height = INTERVAL_PAD.Top + INTERVAL_ROW_HEIGHT * arms.length + INTERVAL_PAD.Bottom;
    const ticks = [lo, (lo + hi) / 2, hi].map((r) => ({ Position: x(r), Label: FormatPercent(r) }));
    return { Width: INTERVAL_CHART_WIDTH, Height: height, PlotLeft: left, PlotRight: right, AxisY: height - INTERVAL_PAD.Bottom, Ticks: ticks, Rows: rows };
}
