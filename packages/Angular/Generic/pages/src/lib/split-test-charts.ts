/**
 * @fileoverview Pure SVG geometry for the Split Test charts (L0, no Angular): the cumulative
 * conversion-rate line chart and the posterior 95% credible-interval dot-and-whisker chart.
 * Colors are NOT decided here — each series gets a `ColorIndex` (0..SPLIT_TEST_SERIES_COUNT-1)
 * the template maps to a design-token series color. Built for multi-arm tests: 6+ arms keep
 * distinct colors, de-collided end labels (with leader lines) and evenly spaced interval rows.
 *
 * Responsive: both builders take an optional measured `Width` and lay out 1:1 in SVG units (no upper
 * cap), while height stays bounded by arm count / row height — so a host that binds `Width`/`Height`
 * to the SVG keeps text at its CSS size on every viewport instead of scaling a fixed viewBox up.
 */
import { UUIDMap } from '@memberjunction/global';
import type { CumulativeSeries, VariantMetrics } from './split-test-analytics';

/** Default line-chart width (SVG user units) — used when the host has not measured its container (SSR, jsdom, first paint). */
export const LINE_CHART_WIDTH = 640; // user units — wide enough for ~30 daily ticks
/** Base line-chart height; it stays bounded whatever the width so wide screens never get billboard charts. */
export const LINE_CHART_HEIGHT = 240; // user units — 8:3 aspect at the default width
/** Narrowest line chart laid out; narrower containers scale the SVG down instead of squeezing the plot. */
export const MIN_LINE_CHART_WIDTH = 280; // user units — 44 (y labels) + ~60 (short end labels) still leaves a ~175-unit plot
/** Shortest line chart laid out, even when the host's `Height` / `MaxHeight` asks for less. */
export const MIN_LINE_CHART_HEIGHT = 140; // user units — 12 + 28 padding still leaves a ~100-unit plot for 5 y ticks
/** Line-chart plot padding: left gutter for % labels, right gutter for endpoint labels. */
const LINE_PAD = { Left: 44, Right: 128, Top: 12, Bottom: 28 } as const; // user units — endpoint labels are truncated to fit 128 − 13 (leader offset) − air, so text never leaves [0, Width]
/** Below this width the right gutter shrinks to fit the widest actual endpoint label instead of the worst case. */
export const NARROW_LINE_CHART_WIDTH = 420; // user units — under ~420 the 128-unit worst-case gutter would eat a third of the plot
/** Air between the widest endpoint label and the chart's right edge in a narrow chart. */
const NARROW_GUTTER_AIR = 4; // user units
/** Number of horizontal grid lines / y-axis ticks. */
const Y_TICK_COUNT = 4; // 0%, 1/4, 1/2, 3/4, max → 5 labels
/** Plot width budgeted per x-axis date label when choosing tick density. */
const X_TICK_SPACING = 85; // user units — ~2.5× a "Mar 22" label, so labels read as a calm rhythm
/** Fewest x-axis date labels (first + last day). */
const MIN_X_TICKS = 2; // first and last day always show
/** Most x-axis date labels on an ultrawide chart. */
const MAX_X_TICKS = 20; // beyond ~20 date labels the axis reads as noise, whatever the width
/** Head-room above the highest observed rate. */
const Y_HEADROOM = 1.15; // 15% so the highest line never touches the top edge
/** Rate-axis rounding step (0.5 percentage points). */
const Y_STEP = 0.005; // y max snaps up to the next 0.5pp

/** Default interval-chart width (SVG user units) — used until the host measures its container. */
export const INTERVAL_CHART_WIDTH = 360; // user units
/** Narrowest interval chart laid out; narrower containers scale the SVG down. */
export const MIN_INTERVAL_CHART_WIDTH = 220; // user units — 56 (key gutter) + 16 (right pad) still leaves a ~148-unit plot
/** Height of one interval row for up to 5 arms. */
export const INTERVAL_ROW_HEIGHT = 38; // user units — point label (Y-10) + dot + ±6 whisker caps, with air
/** Compact row height for 6+ arms (or a tight `MaxHeight`), so many-arm tests stay a sensible height. */
export const INTERVAL_ROW_HEIGHT_COMPACT = 32; // user units — label top (Y-18) still clears the row above's cap (Y-26)
/** Smallest row height honored (explicit `RowHeight` or `MaxHeight` squeeze). */
export const MIN_INTERVAL_ROW_HEIGHT = 22; // user units — dot (r=5) + caps (±6) + the 10px point label just fit
/** Arm count at which interval rows switch to {@link INTERVAL_ROW_HEIGHT_COMPACT}. */
const COMPACT_ROW_ARM_COUNT = 6; // 6+ arms at 38 units would push the chart past ~290 units tall
/** Interval-chart padding: top room for row 0's point label (drawn 10 units above), default left label gutter. */
const INTERVAL_PAD = { Left: 56, Right: 16, Top: 14, Bottom: 24 } as const; // user units
/** Widest left label gutter as a share of the chart width — long keys truncate rather than squeeze the plot away. */
const MAX_INTERVAL_LABEL_GUTTER_SHARE = 0.35; // 35% leaves ≥ ~60% of even the narrowest chart for the intervals
/** Gap between an interval row label's end (text-anchor `end`) and the plot's left edge. */
export const INTERVAL_LABEL_OFFSET = 12; // user units — must match the template's `LabelX`
/** Default interval row-label font size (px) used for width estimates; hosts pass `LabelFontSize` when theirs differs. */
export const DEFAULT_INTERVAL_LABEL_FONT_SIZE = 12; // px — `.st-row-label` font-size
/** Plot width budgeted per interval-axis tick. */
const INTERVAL_TICK_SPACING = 120; // user units — "12.5%" labels need ~30 units, so 120 keeps them airy
/** Fewest interval-axis ticks (low, mid, high). */
const MIN_INTERVAL_TICKS = 3; // low, midpoint, high
/** Most interval-axis ticks on a wide chart. */
const MAX_INTERVAL_TICKS = 5; // quartiles — more adds no reading value on a ~1–2pp span

/** Sizing for {@link BuildLineChart}; every field optional, defaults reproduce the fixed 640×240 chart. */
export interface LineChartOptions {
    /** Measured container width in CSS px (= SVG units, 1:1). Clamped to ≥ {@link MIN_LINE_CHART_WIDTH}; no upper cap. */
    Width?: number;
    /** Explicit chart height; defaults to {@link LINE_CHART_HEIGHT} (taller only when many arms stack end labels). */
    Height?: number;
    /**
     * Upper bound on the height (applied after `Height` / the many-arm growth). Honored only down to the
     * minimum height that keeps every endpoint label inside the SVG (labels tighten to
     * {@link MIN_END_LABEL_GAP} first), so a tight bound can never push labels outside `[0, Height]`.
     */
    MaxHeight?: number;
}

/** Sizing for {@link BuildIntervalChart}; every field optional, defaults reproduce the fixed 360-wide chart. */
export interface IntervalChartOptions {
    /** Measured container width in CSS px (= SVG units, 1:1). Clamped to ≥ {@link MIN_INTERVAL_CHART_WIDTH}; no upper cap. */
    Width?: number;
    /** Explicit row height (clamped to ≥ {@link MIN_INTERVAL_ROW_HEIGHT}); defaults by arm count. */
    RowHeight?: number;
    /**
     * Advisory upper bound on the chart height: rows compress (down to {@link MIN_INTERVAL_ROW_HEIGHT}) to
     * fit. When even minimum-height rows cannot fit, the chart is taller than `MaxHeight` rather than
     * overlapping rows or pushing labels outside the SVG.
     */
    MaxHeight?: number;
    /** Rendered row-label font size in px (bold), for label truncation; defaults to {@link DEFAULT_INTERVAL_LABEL_FONT_SIZE}. */
    LabelFontSize?: number;
    /** Gap between a row label's end and the plot; defaults to {@link INTERVAL_LABEL_OFFSET}. */
    LabelOffset?: number;
}

/** Longest variant key drawn in an endpoint label before truncating with `…` (full text lives in the SVG `<title>`). */
export const END_LABEL_MAX_KEY_CHARS = 10; // 10 chars keeps "key 14.2%" inside the right gutter at 11px bold
/** Horizontal offset from a line's endpoint dot to its label text (leader-line labels sit further out). */
const END_LABEL_OFFSET = { Plain: 8, Leader: 13 } as const; // user units — must match the widget template's x offsets
/** Endpoint-label font size (px, bold) — `.st-end-label`. */
const END_LABEL_FONT_SIZE = 11; // px — must match the widget stylesheet
/** Air kept between the end of any truncated chart label and the edge it must not cross. */
const LABEL_EDGE_AIR = 4; // user units
/** Minimum horizontal separation between adjacent x-axis date labels (SVG user units). */
export const MIN_X_TICK_GAP = 42; // user units — "Mar 22" at 10px is ~34 units wide, plus air

/** Minimum vertical separation between adjacent line-end labels (SVG user units). */
export const END_LABEL_MIN_GAP = 14; // 11px bold label text + 3 units of air, so 6+ converging arms never overlap
/** Tightest label spacing accepted when a `MaxHeight` squeezes the chart; below it the chart grows instead. */
export const MIN_END_LABEL_GAP = 11; // user units — 11px text with cap-height ~8 still reads without glyph overlap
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
    /** Vertical spacing used between stacked endpoint labels (≥ {@link MIN_END_LABEL_GAP}). */
    EndLabelGap: number;
}

export interface IntervalChartRow {
    /** `MJ: Split Test Variants` ID of the arm. */
    VariantID: string;
    Key: string;
    /** Full row label (the variant key). */
    Label: string;
    /** Visible row label: {@link Label} truncated with `…` to fit the left gutter. */
    LabelText: string;
    /** Full, untruncated text for the row label's SVG `<title>`. */
    LabelTitle: string;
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
    /** Vertical distance between adjacent rows (SVG units). */
    RowHeight: number;
    /** X of every row label's end (text-anchor `end`) — `PlotLeft` minus the label offset. */
    LabelX: number;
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

/**
 * Bold sans-serif (Arial/Helvetica Bold class) advance widths in em, rounded UP so estimates are
 * conservative: wide glyphs (W, M, m, %), capitals, digits, lowercase and narrow punctuation differ
 * by ~3×, so a single average width under-estimates `WWWW…` labels by ~45%.
 */
function charAdvanceEm(ch: string): number {
    if ('WMm@%…—'.includes(ch)) return 1.0;
    if ('w'.includes(ch)) return 0.8;
    if (/[A-Z]/.test(ch)) return 0.78;
    if (/[0-9]/.test(ch) || '#$?_+=<>~^'.includes(ch)) return 0.6;
    if ("ijl|.,:;'!".includes(ch) || ch === ' ') return 0.3;
    if ('ftr-()[]{}/"*'.includes(ch)) return 0.4;
    return 0.64; // other lowercase / unknown glyphs: ≥ Arial Bold's widest regular lowercase (0.611em)
}

/** Conservative rendered width (SVG user units) of bold sans-serif `text` at `fontSizePx`. */
export function EstimateTextWidth(text: string, fontSizePx: number): number {
    let em = 0;
    for (const ch of text) em += charAdvanceEm(ch);
    return em * fontSizePx;
}

/** Approximate rendered width of an endpoint label (SVG user units) — 11px bold. */
export function EstimateEndLabelWidth(text: string): number {
    return EstimateTextWidth(text, END_LABEL_FONT_SIZE);
}

/**
 * `text` truncated with a trailing `…` so its estimated width (bold, `fontSizePx`) fits `maxWidth`;
 * unchanged when it already fits, `…` alone when not even one character does.
 */
export function TruncateTextToWidth(text: string, maxWidth: number, fontSizePx: number): string {
    if (EstimateTextWidth(text, fontSizePx) <= maxWidth) return text;
    const chars = Array.from(text);
    for (let n = chars.length - 1; n > 0; n--) {
        const candidate = `${chars.slice(0, n).join('')}…`;
        if (EstimateTextWidth(candidate, fontSizePx) <= maxWidth) return candidate;
    }
    return '…';
}

/** Widest an endpoint label may render: the worst-case right gutter minus the leader offset and edge air. */
const END_LABEL_MAX_WIDTH = LINE_PAD.Right - END_LABEL_OFFSET.Leader - LABEL_EDGE_AIR; // user units

/** Visible endpoint label `key rate`, with the key shortened until the whole label fits {@link END_LABEL_MAX_WIDTH}. */
function fitEndLabel(key: string, rateLabel: string): string {
    const suffix = ` ${rateLabel}`;
    const keyBudget = END_LABEL_MAX_WIDTH - EstimateEndLabelWidth(suffix);
    return `${TruncateTextToWidth(TruncateEndLabelKey(key), keyBudget, END_LABEL_FONT_SIZE)}${suffix}`;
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

/** Vertical padding outside the end-label band: plot padding plus the band's insets. */
const END_LABEL_BAND_CHROME = LINE_PAD.Top + LINE_PAD.Bottom + END_LABEL_INSET.Top + END_LABEL_INSET.Bottom; // user units

/** Smallest chart height whose label band fits `lineCount` labels stacked `gap` apart. */
function minFeasibleLineHeight(lineCount: number, gap: number): number {
    return END_LABEL_BAND_CHROME + Math.max(0, lineCount - 1) * gap;
}

/** A host-measured width rounded to whole units and clamped to `min`; the default when unmeasured / invalid. */
function resolveWidth(width: number | undefined, fallback: number, min: number): number {
    return width != null && Number.isFinite(width) && width > 0 ? Math.max(min, Math.round(width)) : fallback;
}

/**
 * Line-chart height and end-label spacing: `Height` (else the arm-count default), bounded by `MaxHeight`,
 * never below the minimum. When the bound leaves too little room for the label stack, labels tighten
 * toward {@link MIN_END_LABEL_GAP}; past that the chart grows to the minimum feasible height, so every
 * label baseline always stays inside `[0, Height]`.
 */
function resolveLineLayout(drawableCount: number, options: LineChartOptions): { Height: number; Gap: number } {
    const base = options.Height != null && Number.isFinite(options.Height) ? options.Height : lineChartHeight(drawableCount);
    const bounded = options.MaxHeight != null && Number.isFinite(options.MaxHeight) ? Math.min(base, options.MaxHeight) : base;
    const requested = Math.max(MIN_LINE_CHART_HEIGHT, Math.round(bounded));
    if (drawableCount <= 1 || requested >= minFeasibleLineHeight(drawableCount, END_LABEL_MIN_GAP)) {
        return { Height: requested, Gap: END_LABEL_MIN_GAP };
    }
    const squeezed = (requested - END_LABEL_BAND_CHROME) / (drawableCount - 1);
    if (squeezed >= MIN_END_LABEL_GAP) {
        return { Height: requested, Gap: squeezed };
    }
    return { Height: Math.ceil(minFeasibleLineHeight(drawableCount, MIN_END_LABEL_GAP)), Gap: MIN_END_LABEL_GAP };
}

/** The visible endpoint label for a series line (`key 12.3%`), or null when the arm has no observed rate. */
function endLabelTextOf(line: CumulativeSeries['Lines'][number]): string | null {
    const observed = line.Rates.filter((r): r is number => r != null);
    return observed.length === 0 ? null : fitEndLabel(line.VariantKey, FormatPercent(observed[observed.length - 1]));
}

/**
 * Right gutter for endpoint labels: the worst-case gutter normally, but in a narrow chart only as wide
 * as the widest actual label (plus the leader offset), so the plot keeps most of the width while every
 * label still ends inside `[0, Width]`.
 */
function lineRightGutter(width: number, series: CumulativeSeries): number {
    if (width >= NARROW_LINE_CHART_WIDTH) return LINE_PAD.Right;
    const widest = Math.max(0, ...series.Lines.map((l) => EstimateEndLabelWidth(endLabelTextOf(l) ?? '')));
    return Math.min(LINE_PAD.Right, Math.ceil(widest + END_LABEL_OFFSET.Leader + Math.max(NARROW_GUTTER_AIR, LABEL_EDGE_AIR)));
}

/** Day step between x-axis labels: density follows plot width, and adjacent labels are never closer than {@link MIN_X_TICK_GAP}. */
function xTickStep(dayCount: number, plotWidth: number): number {
    const target = Math.min(MAX_X_TICKS, Math.max(MIN_X_TICKS, Math.floor(plotWidth / X_TICK_SPACING)));
    const dayWidth = dayCount > 1 ? plotWidth / (dayCount - 1) : plotWidth;
    return Math.max(1, Math.ceil(dayCount / target), Math.ceil(MIN_X_TICK_GAP / Math.max(dayWidth, Number.EPSILON)));
}

/**
 * X-axis date ticks: every `step`-th day plus the last day. The last day replaces the tick before
 * it when the two would sit closer than {@link MIN_X_TICK_GAP}, so date labels never overlap.
 */
function buildXTicks(days: string[], x: (i: number) => number, plotWidth: number): ChartTick[] {
    const step = xTickStep(days.length, plotWidth);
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
 * `options.Width` is the measured container width — the chart lays out 1:1 at that width (no upper cap)
 * while its height stays bounded, so text never scales up on wide / ultrawide screens.
 */
export function BuildLineChart(series: CumulativeSeries, colorMap?: UUIDMap<number>, options: LineChartOptions = {}): LineChartGeometry | null {
    const days = series.Days.length;
    const rates = series.Lines.flatMap((l) => l.Rates.filter((r): r is number => r != null));
    if (days === 0 || rates.length === 0) {
        return null;
    }
    const drawableCount = series.Lines.filter((l) => l.Rates.some((r) => r != null)).length;
    const width = resolveWidth(options.Width, LINE_CHART_WIDTH, MIN_LINE_CHART_WIDTH);
    const { Height: height, Gap: labelGap } = resolveLineLayout(drawableCount, options);
    const left = LINE_PAD.Left;
    const right = width - lineRightGutter(width, series);
    const top = LINE_PAD.Top;
    const bottom = height - LINE_PAD.Bottom;
    const yMax = niceMax(Math.max(...rates));
    const x = (i: number): number => (days === 1 ? (left + right) / 2 : left + (i / (days - 1)) * (right - left));
    const y = (r: number): number => bottom - (r / yMax) * (bottom - top);
    const yTicks = Array.from({ length: Y_TICK_COUNT + 1 }, (_v, i) => ({ Position: y((yMax * i) / Y_TICK_COUNT), Label: FormatPercent((yMax * i) / Y_TICK_COUNT) }));
    const xTicks = buildXTicks(series.Days, x, right - left);
    const lines = series.Lines.map((line, index) => buildLineSeries(line, index, colorMap?.Get(line.VariantID) ?? SeriesIndexOf(index), x, y)).filter((s): s is LineChartSeries => s != null);
    deOverlapEndLabels(lines, top + END_LABEL_INSET.Top, bottom - END_LABEL_INSET.Bottom, labelGap);
    for (const l of lines) {
        l.HasLeaderLine = Math.abs(l.EndLabelY - l.EndY) > LEADER_LINE_MIN_OFFSET;
    }
    return { Width: width, Height: height, PlotLeft: left, PlotRight: right, PlotTop: top, PlotBottom: bottom, YTicks: yTicks, XTicks: xTicks, Series: lines, EndLabelGap: labelGap };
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
        EndLabelText: fitEndLabel(line.VariantKey, endLabel), EndTitle: `${line.VariantKey} · ${line.Name} (${endLabel})`,
    };
}

/** A run of end labels stacked `Gap` apart, starting at `Top`. */
interface LabelCluster {
    Items: LineChartSeries[];
    Top: number;
    Gap: number;
}

/** Height a cluster's stack occupies (first to last label baseline). */
function clusterSpan(cluster: LabelCluster): number {
    return (cluster.Items.length - 1) * cluster.Gap;
}

/** Centers a cluster on the mean of its labels' desired Y, then clamps it inside [minY, maxY]. */
function placeCluster(cluster: LabelCluster, minY: number, maxY: number): void {
    const mean = cluster.Items.reduce((sum, l) => sum + l.EndY, 0) / cluster.Items.length;
    const ideal = mean - clusterSpan(cluster) / 2;
    cluster.Top = Math.min(Math.max(ideal, minY), Math.max(minY, maxY - clusterSpan(cluster)));
}

/**
 * Moves end labels apart so adjacent ones are at least `gap` apart, keeping each
 * colliding group balanced around its curves' mean endpoint and clamped inside `[minY, maxY]`.
 * Greedy cluster merge: walk labels top to bottom; whenever a cluster overlaps the previous one,
 * merge and re-center. Runs in O(n²) worst case for n arms (n is single digits).
 */
function deOverlapEndLabels(lines: LineChartSeries[], minY: number, maxY: number, gap: number): void {
    const sorted = [...lines].sort((a, b) => a.EndY - b.EndY);
    const clusters: LabelCluster[] = [];
    for (const line of sorted) {
        const cluster: LabelCluster = { Items: [line], Top: line.EndY, Gap: gap };
        placeCluster(cluster, minY, maxY);
        clusters.push(cluster);
        while (clusters.length > 1) {
            const last = clusters[clusters.length - 1];
            const prev = clusters[clusters.length - 2];
            if (prev.Top + clusterSpan(prev) + gap <= last.Top) break;
            clusters.splice(clusters.length - 2, 2, { Items: [...prev.Items, ...last.Items], Top: prev.Top, Gap: gap });
            placeCluster(clusters[clusters.length - 1], minY, maxY);
        }
    }
    for (const cluster of clusters) {
        cluster.Items.forEach((l, i) => {
            l.EndLabelY = cluster.Top + i * gap;
        });
    }
}

/**
 * Interval row height: explicit `RowHeight`, else compact for 6+ arms; squeezed to fit `MaxHeight` but
 * never below {@link MIN_INTERVAL_ROW_HEIGHT} (so `MaxHeight` is advisory once rows hit that floor).
 */
function resolveRowHeight(armCount: number, options: IntervalChartOptions): number {
    const requested = options.RowHeight;
    const defaultRow = armCount >= COMPACT_ROW_ARM_COUNT ? INTERVAL_ROW_HEIGHT_COMPACT : INTERVAL_ROW_HEIGHT;
    let row = requested != null && Number.isFinite(requested) && requested > 0 ? Math.round(requested) : defaultRow;
    if (options.MaxHeight != null && Number.isFinite(options.MaxHeight)) {
        const available = options.MaxHeight - INTERVAL_PAD.Top - INTERVAL_PAD.Bottom;
        row = Math.min(row, Math.floor(available / armCount));
    }
    return Math.max(MIN_INTERVAL_ROW_HEIGHT, row);
}

/** Evenly spaced rate ticks across `[lo, hi]`: 3 on narrow plots, up to 5 on wide ones. */
function intervalTickRates(lo: number, hi: number, plotWidth: number): number[] {
    const count = Math.min(MAX_INTERVAL_TICKS, Math.max(MIN_INTERVAL_TICKS, Math.floor(plotWidth / INTERVAL_TICK_SPACING) + 1));
    return Array.from({ length: count }, (_v, i) => lo + ((hi - lo) * i) / (count - 1));
}

/** Rate-axis bounds spanning every arm's interval AND point estimate, padded 15% and snapped to 0.5pp. */
function intervalAxisRange(arms: VariantMetrics[]): { Lo: number; Hi: number } {
    const maxHigh = Math.max(...arms.map((a) => Math.max(a.CredibleHigh ?? 0, a.ConversionRate)));
    const minLow = Math.min(...arms.map((a) => Math.min(a.CredibleLow ?? 0, a.ConversionRate)));
    const span = Math.max(maxHigh - minLow, Y_STEP);
    return {
        Lo: Math.max(0, Math.floor((minLow - span * 0.15) / Y_STEP) * Y_STEP),
        Hi: Math.min(1, Math.ceil((maxHigh + span * 0.15) / Y_STEP) * Y_STEP),
    };
}

/**
 * Builds the posterior credible-interval chart for active arms; null without intervals. The axis
 * spans every arm's interval AND its point estimate (a snapshot rate can sit outside its
 * persisted interval), so no dot escapes the viewBox. `colorMap` pins colors to the table's slots.
 * `options.Width` lays the chart out 1:1 at the measured container width; height depends only on
 * arm count and row height, never on width.
 */
export function BuildIntervalChart(variants: VariantMetrics[], colorMap?: UUIDMap<number>, options: IntervalChartOptions = {}): IntervalChartGeometry | null {
    const arms = variants.filter((v) => !v.IsHoldout && v.CredibleLow != null && v.CredibleHigh != null);
    if (arms.length === 0) {
        return null;
    }
    const { Lo: lo, Hi: hi } = intervalAxisRange(arms);
    const width = resolveWidth(options.Width, INTERVAL_CHART_WIDTH, MIN_INTERVAL_CHART_WIDTH);
    const rowHeight = resolveRowHeight(arms.length, options);
    const labels = fitIntervalLabels(arms.map((a) => a.VariantKey), width, options);
    const left = labels.Gutter;
    const right = width - INTERVAL_PAD.Right;
    const x = (r: number): number => left + ((r - lo) / Math.max(hi - lo, Y_STEP)) * (right - left);
    const rows = arms.map((a, i): IntervalChartRow => ({
        VariantID: a.VariantID, Key: a.VariantKey, Label: a.VariantKey, LabelText: labels.Texts[i], LabelTitle: a.VariantKey, Index: i, ColorIndex: colorMap?.Get(a.VariantID) ?? SeriesIndexOf(i), Y: INTERVAL_PAD.Top + rowHeight * i + rowHeight / 2,
        LowX: x(a.CredibleLow ?? 0), HighX: x(a.CredibleHigh ?? 0), PointX: x(a.ConversionRate), PointLabel: FormatPercent(a.ConversionRate),
    }));
    const height = INTERVAL_PAD.Top + rowHeight * arms.length + INTERVAL_PAD.Bottom;
    const ticks = intervalTickRates(lo, hi, right - left).map((r) => ({ Position: x(r), Label: FormatPercent(r) }));
    return { Width: width, Height: height, PlotLeft: left, PlotRight: right, AxisY: height - INTERVAL_PAD.Bottom, Ticks: ticks, Rows: rows, RowHeight: rowHeight, LabelX: left - labels.Offset };
}

/**
 * Left label gutter and the visible (truncated) row labels: the gutter grows from the default to fit the
 * widest key, up to {@link MAX_INTERVAL_LABEL_GUTTER_SHARE} of the width; keys still too wide truncate
 * with `…` so no label ever crosses `x = 0` (the full key goes in the row's `<title>`).
 */
function fitIntervalLabels(keys: string[], width: number, options: IntervalChartOptions): { Gutter: number; Offset: number; Texts: string[] } {
    const fontSize = options.LabelFontSize != null && options.LabelFontSize > 0 ? options.LabelFontSize : DEFAULT_INTERVAL_LABEL_FONT_SIZE;
    const offset = options.LabelOffset != null && options.LabelOffset >= 0 ? options.LabelOffset : INTERVAL_LABEL_OFFSET;
    const widest = Math.max(0, ...keys.map((k) => EstimateTextWidth(k, fontSize)));
    const maxGutter = Math.max(INTERVAL_PAD.Left, Math.floor(width * MAX_INTERVAL_LABEL_GUTTER_SHARE));
    const gutter = Math.min(maxGutter, Math.max(INTERVAL_PAD.Left, Math.ceil(widest + offset + LABEL_EDGE_AIR)));
    const budget = gutter - offset - LABEL_EDGE_AIR;
    return { Gutter: gutter, Offset: offset, Texts: keys.map((k) => TruncateTextToWidth(k, budget, fontSize)) };
}
