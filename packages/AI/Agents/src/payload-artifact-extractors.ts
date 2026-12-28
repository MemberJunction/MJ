import { UUIDsEqual } from '@memberjunction/global';
import { SerializeCanonicalJson } from './artifact-reuse-path';

/** Artifact type ID for raw SVG Image artifacts rendered by `SvgArtifactViewerPlugin`. */
export const SVG_IMAGE_ARTIFACT_TYPE_ID = '21f6fcaa-1179-40f7-8f09-5044e645e9b4';

/** Artifact type ID for interactive Apache ECharts Chart artifacts rendered by `EChartsArtifactViewerPlugin`. */
export const CHART_ARTIFACT_TYPE_ID = '17719c80-c816-4641-a729-f8a31915a3f5';

/** The series types ECharts draws. A payload's `series` is a chart only when each entry has one of these types. */
const ECHARTS_SERIES_TYPES: ReadonlySet<string> = new Set([
    'bar', 'boxplot', 'candlestick', 'chord', 'custom', 'effectScatter', 'funnel', 'gauge', 'graph', 'heatmap', 'line', 'lines',
    'map', 'parallel', 'pictorialBar', 'pie', 'radar', 'sankey', 'scatter', 'sunburst', 'themeRiver', 'tree', 'treemap',
]);

/** Payload keys that only label a chart. Text under any other key is content of its own. */
const CHART_LABEL_KEYS: ReadonlySet<string> = new Set(['engine', 'title', 'name', 'subtitle', 'description']);

/** Payload keys that only label or describe an SVG infographic. Any other key holds independent content. */
const SVG_LABEL_KEYS: ReadonlySet<string> = new Set([
    'title', 'name', 'subtitle', 'description', 'metadata', 'width', 'height', 'timestamp', 'panelCount', 'totalWidth', 'totalHeight', 'alt', 'caption',
]);

/** True when the whole string is one SVG document, allowing an XML prolog, a DOCTYPE, and comments around it. */
function isStandaloneSvg(text: string): boolean {
    let start = 0;
    let end = text.length;
    const isSpace = (code: number): boolean => code === 32 || code === 9 || code === 10 || code === 13 || code === 12;

    const skipStartSpace = () => {
        while (start < end && isSpace(text.charCodeAt(start))) start++;
    };
    const skipEndSpace = () => {
        while (end > start && isSpace(text.charCodeAt(end - 1))) end--;
    };

    skipStartSpace();
    skipEndSpace();

    for (;;) {
        if (start >= end) return false;
        const head = text.slice(start, Math.min(end, start + 9)).toLowerCase();
        let closeToken: string | null = null;
        let openLen = 0;
        if (head.startsWith('<?xml')) {
            closeToken = '?>';
            openLen = 5;
        } else if (head.startsWith('<!--')) {
            closeToken = '-->';
            openLen = 4;
        } else if (head.startsWith('<!doctype')) {
            closeToken = '>';
            openLen = 9;
        }
        if (closeToken === null) break;
        const closeAt = text.indexOf(closeToken, start + openLen);
        if (closeAt < 0 || closeAt + closeToken.length > end) return false;
        start = closeAt + closeToken.length;
        skipStartSpace();
    }

    while (end - start >= 7 && text.slice(end - 3, end) === '-->') {
        const openAt = text.lastIndexOf('<!--', end - 4);
        if (openAt < start || openAt + 4 > end - 3) return false;
        end = openAt;
        skipEndSpace();
    }

    if (end - start < 11) return false;
    const openPrefix = text.slice(start, start + 5).toLowerCase();
    const afterSvg = openPrefix.charCodeAt(4);
    const validOpen = openPrefix.startsWith('<svg') && (isSpace(afterSvg) || afterSvg === 62 || afterSvg === 47);
    const validClose = text.slice(end - 6, end).toLowerCase() === '</svg>';
    return validOpen && validClose;
}

/** Max recursion depth when locating an ECharts spec inside a nested agent payload object. */
const MAX_CHART_WALK_DEPTH = 3;

/** Max recursion depth when locating raw SVG markup inside a nested agent payload object or array. */
const MAX_SVG_WALK_DEPTH = 4;

function isPlainObj(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** True for an ECharts option: `series` is one series object or a non-empty list of them, each with a known chart type. */
function isEChartsOption(v: unknown): v is Record<string, unknown> {
    if (!isPlainObj(v)) return false;
    const series = Array.isArray(v.series) ? v.series : [v.series];
    return series.length > 0 && series.every((s) => isPlainObj(s) && typeof s.type === 'string' && ECHARTS_SERIES_TYPES.has(s.type));
}

/** True when `node` holds the chart `option` and nothing else apart from its labels. */
function holdsOnlyChart(node: Record<string, unknown>, option: unknown): boolean {
    if (node === option) return true;
    return Object.entries(node).every(([key, value]) =>
        value == null || CHART_LABEL_KEYS.has(key) || (isPlainObj(value) && holdsOnlyChart(value, option))
    );
}

/** True when `node` holds the extracted SVG document and nothing else apart from its labels or metadata. */
function holdsOnlySvg(node: Record<string, unknown>, svg: string): boolean {
    return Object.entries(node).every(([key, value]) =>
        value == null
        || (typeof value === 'string' && value.trim() === svg)
        || SVG_LABEL_KEYS.has(key)
        || (isPlainObj(value) && holdsOnlySvg(value, svg))
    );
}

/**
 * Extracts a canonical interactive ECharts chart spec (`{ engine: 'echarts', title?, option }`)
 * from an agent payload when present (checking `chart`, `echartsOption`, `chartOption`, `option`,
 * or nested objects up to `MAX_CHART_WALK_DEPTH`).
 */
export function ExtractPayloadEChartsSpec(payload: unknown): Record<string, unknown> | null {
    const wrapSpec = (option: Record<string, unknown>, title?: unknown): Record<string, unknown> => {
        const optionTitle = isPlainObj(option.title)
            ? option.title.text
            : Array.isArray(option.title) && isPlainObj(option.title[0])
                ? option.title[0].text
                : undefined;
        const resolvedTitle =
            typeof title === 'string' && title.trim()
                ? title.trim()
                : typeof optionTitle === 'string' && optionTitle.trim()
                    ? optionTitle.trim()
                    : undefined;
        return {
            engine: 'echarts',
            ...(resolvedTitle ? { title: resolvedTitle } : {}),
            option,
        };
    };

    const matchObject = (obj: Record<string, unknown>): Record<string, unknown> | null => {
        if (obj.engine === 'echarts' && isEChartsOption(obj.option)) {
            return wrapSpec(obj.option, obj.title);
        }
        if (isPlainObj(obj.chart) && isEChartsOption(obj.chart.option)) {
            return wrapSpec(obj.chart.option, obj.chart.title ?? obj.title);
        }
        if (isEChartsOption(obj.echartsOption)) {
            return wrapSpec(obj.echartsOption, obj.title);
        }
        if (isEChartsOption(obj.chartOption)) {
            return wrapSpec(obj.chartOption, obj.title);
        }
        if (isEChartsOption(obj.option)) {
            return wrapSpec(obj.option, obj.title);
        }
        if (isEChartsOption(obj)) {
            return wrapSpec(obj, isPlainObj(obj.title) ? obj.title.text : obj.title);
        }
        return null;
    };

    if (!isPlainObj(payload)) {
        return null;
    }
    const topMatch = matchObject(payload);
    if (topMatch) {
        return topMatch;
    }

    const visited = new WeakSet<object>();
    const walk = (node: Record<string, unknown>, depth: number): Record<string, unknown> | null => {
        if (depth > MAX_CHART_WALK_DEPTH || visited.has(node)) return null;
        visited.add(node);
        for (const value of Object.values(node)) {
            if (isPlainObj(value)) {
                const found = matchObject(value);
                if (found) return found;
            }
        }
        for (const value of Object.values(node)) {
            if (isPlainObj(value)) {
                const nested = walk(value, depth + 1);
                if (nested) return nested;
            }
        }
        return null;
    };

    return walk(payload, 0);
}

/**
 * Extracts raw SVG markup from infographic/SVG payloads when present.
 * Checks canonical paths (`infographic.svg`, `svg`) first, then walks nested objects/arrays
 * up to `MAX_SVG_WALK_DEPTH` so custom keys like `chartSvg` or `actionsChart.svg` still persist cleanly.
 */
export function ExtractPayloadSvg(payload: unknown): string | null {
    const isSvgString = (value: unknown): string | null => {
        if (typeof value !== 'string') {
            return null;
        }
        const trimmed = value.trim();
        return isStandaloneSvg(trimmed) ? trimmed : null;
    };

    const directString = isSvgString(payload);
    if (directString) {
        return directString;
    }
    if (typeof payload !== 'object' || payload === null) {
        return null;
    }

    if (!Array.isArray(payload)) {
        const obj = payload as Record<string, unknown>;
        const infographic =
            typeof obj.infographic === 'object' && obj.infographic !== null && !Array.isArray(obj.infographic)
                ? (obj.infographic as Record<string, unknown>)
                : undefined;
        const preferred = isSvgString(infographic?.svg) ?? isSvgString(obj.svg);
        if (preferred) {
            return preferred;
        }
    }

    const visited = new WeakSet<object>();
    const walk = (node: unknown, depth: number): string | null => {
        if (depth > MAX_SVG_WALK_DEPTH || typeof node !== 'object' || node === null) {
            return null;
        }
        if (visited.has(node)) {
            return null;
        }
        visited.add(node);

        const values = Array.isArray(node) ? node : Object.values(node as Record<string, unknown>);
        for (const value of values) {
            const match = isSvgString(value);
            if (match) {
                return match;
            }
        }
        for (const value of values) {
            const nested = walk(value, depth + 1);
            if (nested) {
                return nested;
            }
        }
        return null;
    };

    return walk(payload, 0);
}

export interface SerializedPayloadArtifact {
    SerializedContent: string;
    ChartTitle?: string;
}

/**
 * Serializes an agent payload for artifact storage, unwrapping raw SVG for SVG Image artifacts
 * and canonical `{ engine: 'echarts', title?, option }` JSON for Chart artifacts.
 */
export function SerializePayloadForArtifactType(
    payload: unknown,
    artifactTypeId: string | undefined
): SerializedPayloadArtifact {
    const extractedSvg =
        artifactTypeId && UUIDsEqual(artifactTypeId, SVG_IMAGE_ARTIFACT_TYPE_ID)
            ? ExtractPayloadSvg(payload)
            : null;
    const extractedChartSpec =
        artifactTypeId && UUIDsEqual(artifactTypeId, CHART_ARTIFACT_TYPE_ID)
            ? ExtractPayloadEChartsSpec(payload)
            : null;

    const SerializedContent =
        extractedSvg
        ?? (extractedChartSpec ? SerializeCanonicalJson(extractedChartSpec) : SerializeCanonicalJson(payload));
    const ChartTitle = typeof extractedChartSpec?.title === 'string' ? extractedChartSpec.title : undefined;

    return { SerializedContent, ChartTitle };
}

/**
 * True when the payload is stored as a Chart, which keeps the chart and drops the rest of the payload.
 * A chart stands in for an SVG Image default, whose viewer cannot show a payload without SVG. Any other
 * default keeps its type, and without a default the chart must be all the payload holds.
 */
function isStoredAsChart(payloadObj: Record<string, unknown>, agentDefaultTypeId: string | undefined, hasReportHtml: boolean): boolean {
    if (hasReportHtml || ExtractPayloadSvg(payloadObj) !== null) return false;
    const spec = ExtractPayloadEChartsSpec(payloadObj);
    if (!spec) return false;
    return agentDefaultTypeId
        ? UUIDsEqual(agentDefaultTypeId, SVG_IMAGE_ARTIFACT_TYPE_ID)
        : holdsOnlyChart(payloadObj, spec.option);
}

/**
 * Resolves the target artifact type ID for a newly created payload artifact, prioritizing
 * explicit payload type, an interactive chart (see isStoredAsChart), agent default, research
 * report HTML, raw SVG detection, and finally JSON fallback.
 */
export function ResolvePayloadArtifactTypeID(
    payloadObj: Record<string, unknown>,
    explicitTypeId: string | undefined,
    agentDefaultTypeId: string | undefined,
    hasReportHtml: boolean,
    researchContentTypeId: string,
    jsonTypeId: string
): string {
    const extractedSvg = ExtractPayloadSvg(payloadObj);
    const hasStandaloneSvgOnly = extractedSvg !== null && holdsOnlySvg(payloadObj, extractedSvg);
    return explicitTypeId
        || (isStoredAsChart(payloadObj, agentDefaultTypeId, hasReportHtml) ? CHART_ARTIFACT_TYPE_ID : undefined)
        || agentDefaultTypeId
        || (hasReportHtml
            ? researchContentTypeId
            : hasStandaloneSvgOnly
                ? SVG_IMAGE_ARTIFACT_TYPE_ID
                : jsonTypeId);
}
