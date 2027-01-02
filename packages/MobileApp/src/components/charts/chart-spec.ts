/**
 * Chart data model + a tolerant parser for artifact/dashboard chart payloads.
 *
 * This module is pure (no React, no react-native-svg) so it can be imported by
 * both the SVG chart components and the artifact classifier without pulling UI
 * into the data layer. It normalizes the several loosely-shaped JSON payloads
 * agents emit for charts into a single `ChartSpec`.
 */
import { Colors, type MobileColorPalette } from '@/theme/tokens';

/** Supported chart renderers. */
export type ChartKind = 'bar' | 'line' | 'pie';

/** A single labeled data point. */
export type ChartDatum = { label: string; value: number };  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined

/** Normalized, render-ready chart description. */
export type ChartSpec = {
    Kind: ChartKind;
    title?: string;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
    Data: ChartDatum[];
    /** Optional multi-series payload (e.g. from Apache ECharts or Chart.js `Chart` artifacts). */
    MultiSeries?: {
        readonly Categories: readonly string[];
        readonly Series: ReadonlyArray<{
            readonly Name: string;
            readonly Data: readonly (number | null)[];
            readonly Kind?: ChartKind;
        }>;
    };
};

/** Build a categorical chart palette from a resolved {@link MobileColorPalette}. */
export function BuildChartPalette(palette: MobileColorPalette): readonly string[] {
    return [
        palette.brand,
        palette.agentResearch,
        palette.agentAnalyst,
        palette.agentForecaster,
        palette.agentEmailDrafter,
        palette.positive,
        palette.warn,
        palette.agentFallback,
    ];
}

/**
 * Categorical color palette for multi-series/multi-slice charts, drawn from the
 * agent identity + status design tokens for on-brand, distinct hues.
 */
export const ChartPalette: readonly string[] = BuildChartPalette(Colors);

/** Pick a palette color for the `index`-th series/slice (wraps around). */
export function ChartColorAt(index: number, palette?: MobileColorPalette): string {
    const active = palette ? BuildChartPalette(palette) : ChartPalette;
    return active[index % active.length];
}

/** @deprecated Use {@link ChartColorAt}. */
export function chartColorAt(index: number, palette?: MobileColorPalette): string {
    return ChartColorAt(index, palette);
}

/** Type guard for a plain (non-array, non-null) object. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Coerce a value to a finite number, or `null` if it can't be. */
function toNumber(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '') {
        const n = Number(value);
        return Number.isFinite(n) ? n : null;
    }
    return null;
}

/** Normalize a free-form chart-type hint into a supported `ChartKind`. */
function normalizeKind(raw: unknown): ChartKind | null {
    if (typeof raw !== 'string') return null;
    const k = raw.trim().toLowerCase();
    if (k === 'bar' || k === 'column' || k === 'histogram') return 'bar';
    if (k === 'line' || k === 'area' || k === 'spline') return 'line';
    if (k === 'pie' || k === 'donut' || k === 'doughnut') return 'pie';
    return null;
}

/** Read the chart-type discriminator from any of the common field names. */
function readKind(obj: Record<string, unknown>): ChartKind | null {
    return (
        normalizeKind(obj.chartType) ??
        normalizeKind(obj.type) ??
        normalizeKind(obj.chart) ??
        normalizeKind(obj.kind)
    );
}

/** Read a primitive string/number point label, ignoring ECharts style objects like `label: { show: true }`. */
function readPrimitivePointLabel(
    item: Record<string, unknown>,
    categoryFallback: string | undefined,
    idx: number,
): string {
    for (const candidate of [item.label, item.name, item.x, item.category]) {
        if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate.trim();
        if (typeof candidate === 'number' && Number.isFinite(candidate)) return String(candidate);
    }
    return categoryFallback ?? `#${idx + 1}`;
}

/** Parse an array of `{label,value}`-ish objects into data points. */
function parseObjectRows(rows: unknown[]): ChartDatum[] {
    const out: ChartDatum[] = [];
    rows.forEach((row, idx) => {
        if (!isRecord(row)) return;
        const value = toNumber(row.value ?? row.y ?? row.count ?? row.amount);
        if (value === null) return;
        out.push({ label: readPrimitivePointLabel(row, undefined, idx), value });
    });
    return out;
}

/**
 * Parse a series array containing primitives, `{ value, name }` objects, or a mix of both
 * (e.g. ECharts `[10, { value: 20, label: { show: true } }, 30]`) while preserving category labels.
 */
function parseMixedSeriesPoints(items: unknown[], categories: string[]): ChartDatum[] {
    const out: ChartDatum[] = [];
    items.forEach((item, idx) => {
        if (isRecord(item)) {
            const value = toNumber(item.value ?? item.y ?? item.count ?? item.amount);
            if (value === null) return;
            out.push({ label: readPrimitivePointLabel(item, categories[idx], idx), value });
            return;
        }
        const value = toNumber(item);
        if (value === null) return;
        out.push({ label: categories[idx] ?? `#${idx + 1}`, value });
    });
    return out;
}

/** Extract string labels from a `labels`/`categories` field. */
function readLabels(obj: Record<string, unknown>): string[] {
    const raw = obj.labels ?? obj.categories;
    return Array.isArray(raw) ? raw.map((l) => String(l)) : [];
}

/** Pull the numeric data array out of a Chart.js-style `series`/`datasets`. */
function firstSeriesValues(series: unknown[]): unknown[] | null {
    if (series.length === 0) return null;
    const first = series[0];
    if (isRecord(first) && Array.isArray(first.data)) return first.data;
    if (typeof first === 'number' || typeof first === 'string') return series;
    return null;
}

/** Resolve the data points from whichever data-bearing field is present. */
function extractData(obj: Record<string, unknown>, labels: string[]): ChartDatum[] {
    const data = obj.data ?? obj.values ?? obj.points;
    if (Array.isArray(data)) {
        return parseMixedSeriesPoints(data, labels);
    }
    const seriesLike = obj.series ?? obj.datasets;
    if (Array.isArray(seriesLike)) {
        // A series of `{label,value}` objects (no wrapper) is also valid.
        if (seriesLike.some(isRecord) && seriesLike.every((s) => !isRecord(s) || !('data' in s))) {
            const rows = parseObjectRows(seriesLike);
            if (rows.length > 0) return rows;
        }
        const values = firstSeriesValues(seriesLike);
        if (values) return parseMixedSeriesPoints(values, labels);
    }
    return [];
}

/** Unwrap an Apache ECharts option object from MJ `Chart` envelopes (`{ engine: 'echarts', option }`, etc.). */
function unwrapEChartsOption(obj: Record<string, unknown>, depth: number = 0): Record<string, unknown> | null {
    if (depth > 3) return null;
    if (obj.engine === 'echarts' && isRecord(obj.option) && 'series' in obj.option) {
        return obj.option;
    }
    if (isRecord(obj.chartSpec)) {
        const inner = unwrapEChartsOption(obj.chartSpec, depth + 1);
        if (inner) return inner;
    }
    if (isRecord(obj.chart) && isRecord(obj.chart.option) && 'series' in obj.chart.option) {
        return obj.chart.option;
    }
    for (const key of ['echartsOption', 'chartOption', 'option'] as const) {
        const candidate = obj[key];
        if (isRecord(candidate) && 'series' in candidate) return candidate;
    }
    if ('series' in obj && (isRecord(obj.xAxis) || Array.isArray(obj.xAxis) || isRecord(obj.yAxis) || isRecord(obj.title))) {
        return obj;
    }
    return null;
}

/** Extract category labels from an ECharts `xAxis` or `yAxis` object/array. */
function readEChartsCategories(opt: Record<string, unknown>): string[] {
    const pickAxis = (axis: unknown): string[] => {
        const entry = Array.isArray(axis) ? axis[0] : axis;
        if (!isRecord(entry) || !Array.isArray(entry.data)) return [];
        return entry.data.map((item) =>
            isRecord(item) ? String(item.value ?? item.name ?? '') : String(item ?? ''),
        );
    };
    const fromX = pickAxis(opt.xAxis);
    if (fromX.length > 0) return fromX;
    return pickAxis(opt.yAxis);
}

/** Parse an Apache ECharts option object into our native {@link ChartSpec}. */
function parseEChartsOption(opt: Record<string, unknown>): ChartSpec | null {
    const rawSeries = Array.isArray(opt.series)
        ? opt.series.filter(isRecord)
        : isRecord(opt.series)
          ? [opt.series]
          : [];
    if (rawSeries.length === 0) return null;

    const firstSeries = rawSeries[0];
    const kind = normalizeKind(firstSeries.type) ?? 'bar';
    const categories = readEChartsCategories(opt);
    const titleObj = isRecord(opt.title) ? opt.title : null;
    const title =
        (titleObj && typeof titleObj.text === 'string' && titleObj.text.trim() ? titleObj.text.trim() : undefined) ??
        (typeof opt.title === 'string' && opt.title.trim() ? opt.title.trim() : undefined);

    const firstData = Array.isArray(firstSeries.data) ? firstSeries.data : [];
    const primaryPoints: ChartDatum[] = parseMixedSeriesPoints(firstData, categories);
    if (primaryPoints.length === 0) return null;

    let multiSeries: ChartSpec['MultiSeries'];
    if (rawSeries.length > 1 && categories.length > 0 && kind !== 'pie') {
        const parsedSeries = rawSeries
            .map((s, idx) => {
                const rawArr = Array.isArray(s.data) ? s.data : [];
                const nums = rawArr.map((v): number | null => {
                    if (v === null || v === undefined) return null;
                    if (isRecord(v)) return toNumber(v.value ?? v.y);
                    return toNumber(v);
                });
                if (nums.length === 0 || !nums.some((n) => n !== null)) return null;
                return {
                    Name: typeof s.name === 'string' && s.name.trim() ? s.name.trim() : `Series ${idx + 1}`,
                    Data: nums,
                    Kind: normalizeKind(s.type) ?? kind,
                };
            })
            .filter((s): s is NonNullable<typeof s> => s !== null);
        if (parsedSeries.length > 1) {
            multiSeries = { Categories: categories, Series: parsedSeries };
        }
    }

    return {
        Kind: kind,
        title,
        Data: primaryPoints,
        ...(multiSeries ? { MultiSeries: multiSeries } : {}),
    };
}

/** Parse a Chart.js configuration payload: `{ type, data: { labels, datasets }, options? }`. */
function parseChartJsSpec(obj: Record<string, unknown>): ChartSpec | null {
    if (!isRecord(obj.data) || !Array.isArray(obj.data.datasets)) return null;
    const rawDatasets = obj.data.datasets.filter(isRecord);
    if (rawDatasets.length === 0) return null;

    const kind = readKind(obj) ?? normalizeKind(rawDatasets[0].type) ?? 'bar';
    const categories = readLabels(obj.data);
    const options = isRecord(obj.options) ? obj.options : null;
    const plugins = options && isRecord(options.plugins) ? options.plugins : null;
    const pluginTitle = plugins && isRecord(plugins.title) ? plugins.title : null;
    const title =
        (typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : undefined) ??
        (pluginTitle && typeof pluginTitle.text === 'string' && pluginTitle.text.trim()
            ? pluginTitle.text.trim()
            : undefined);

    const firstData = Array.isArray(rawDatasets[0].data) ? rawDatasets[0].data : [];
    const primaryPoints: ChartDatum[] = parseMixedSeriesPoints(firstData, categories);
    if (primaryPoints.length === 0) return null;

    let multiSeries: ChartSpec['MultiSeries'];
    if (rawDatasets.length > 1 && categories.length > 0 && kind !== 'pie') {
        const parsedSeries = rawDatasets
            .map((ds, idx) => {
                const rawArr = Array.isArray(ds.data) ? ds.data : [];
                const nums = rawArr.map((v): number | null => {
                    if (v === null || v === undefined) return null;
                    if (isRecord(v)) return toNumber(v.value ?? v.y);
                    return toNumber(v);
                });
                if (nums.length === 0 || !nums.some((n) => n !== null)) return null;
                return {
                    Name: typeof ds.label === 'string' && ds.label.trim() ? ds.label.trim() : `Series ${idx + 1}`,
                    Data: nums,
                    Kind: normalizeKind(ds.type) ?? kind,
                };
            })
            .filter((s): s is NonNullable<typeof s> => s !== null);
        if (parsedSeries.length > 1) {
            multiSeries = { Categories: categories, Series: parsedSeries };
        }
    }

    return {
        Kind: kind,
        title,
        Data: primaryPoints,
        ...(multiSeries ? { MultiSeries: multiSeries } : {}),
    };
}

/**
 * Parse an arbitrary parsed-JSON value into a `ChartSpec`, or return `null` when
 * the shape isn't recognizably a chart. Handles Chart.js-style specs, wrapped
 * `{ chartSpec }`, AND Apache ECharts `Chart` artifacts (`application/vnd.mj.echarts+json`).
 *
 * @param input Parsed JSON (object expected).
 * @returns A normalized `ChartSpec`, or `null` if not a chart payload.
 */
export function ParseChartSpec(input: unknown): ChartSpec | null {
    if (!isRecord(input)) return null;

    if (isRecord(input.chartSpec)) {
        const nested = ParseChartSpec(input.chartSpec);
        if (nested) return nested;
    }

    const echartsOpt = unwrapEChartsOption(input);
    if (echartsOpt) {
        const fromECharts = parseEChartsOption(echartsOpt);
        if (fromECharts) return fromECharts;
    }

    const fromChartJs = parseChartJsSpec(input);
    if (fromChartJs) return fromChartJs;

    const kind = readKind(input);
    const hasSeries = Array.isArray(input.series) || Array.isArray(input.datasets);
    if (!kind && !hasSeries) return null;

    const labels = readLabels(input);
    const data = extractData(input, labels);
    if (data.length === 0) return null;

    const title = typeof input.title === 'string' ? input.title : undefined;
    return { Kind: kind ?? 'bar', title, Data: data };
}

/** @deprecated Use {@link ParseChartSpec}. */
export function parseChartSpec(input: unknown): ChartSpec | null {
    return ParseChartSpec(input);
}
