import { UuidsEqual } from '../common/uuid.js';
import type { BlockDataValue, BlockRecord, DocumentBlockColumn, DocumentBlockSpec, FrozenBlockSnapshot } from '../docs/document-blocks.js';

export interface ExtractedBlockChartData {
    Title: string;
    ChartType: NonNullable<DocumentBlockSpec['ChartType']>;
    Categories: string[];
    Series: Array<{ Name: string; Values: Array<number | null> }>;
}

function record(value: BlockDataValue): value is BlockRecord {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function field(value: BlockDataValue): string {
    return typeof value === 'string' ? value.trim() : '';
}

function fields(value: BlockDataValue): string[] {
    return Array.isArray(value) ? value.map(field).filter(Boolean) : [];
}

/** Accept both the persisted viewTypeConfigs forms and a direct chart configuration.
 * Never use the unsigned block.DisplayState in place of FrozenSnapshot.DisplayState. */
function signedConfig(snapshot: FrozenBlockSnapshot): BlockRecord {
    const raw = snapshot.DisplayState;
    if (!raw) return {};
    let state: BlockDataValue;
    try { state = typeof raw === 'string' ? JSON.parse(raw) : raw; }
    catch { return {}; }
    if (!record(state)) return {};
    const configs = state.viewTypeConfigs;
    const matches = (name: string) => (snapshot.ViewTypeID && UuidsEqual(name, snapshot.ViewTypeID)) ||
        /^(chart|chartviewtype)$/i.test(name);
    if (Array.isArray(configs)) {
        const entries: BlockRecord[] = configs.filter(record);
        const entry = entries.find(item => snapshot.ViewTypeID && UuidsEqual(field(item.viewTypeId), snapshot.ViewTypeID)) ??
            entries.find(item => matches(field(item.viewTypeName))) ??
            entries.find(item => record(item.config) && ('categoryField' in item.config || 'chartType' in item.config));
        if (entry && record(entry.config)) return entry.config;
    } else if (record(configs)) {
        const key = Object.keys(configs).find(matches);
        const item = key && configs[key];
        if (record(item)) return record(item.config) ? item.config : item;
    }
    return state;
}

/** A declared chart with no visible measurements must not fall back to a table of hidden series. */
export function HasSlideChartConfiguration(block: DocumentBlockSpec): boolean {
    const snapshot = block.FrozenSnapshot;
    if (block.DisplayMode === 'chart' || block.ChartType || block.SheetChartID || block.XColumn || block.YColumns?.length) return true;
    if (!snapshot || block.DisplayMode) return false;
    const view = snapshot.ViewTypeOverride || snapshot.ViewTypeName;
    if (view) return /^chart$/i.test(view);
    const config = signedConfig(snapshot);
    return !!field(config.chartType) || (!!(field(config.categoryField) || field(config.groupByField)) &&
        (!!field(config.valueField) || !!fields(config.seriesFields).length));
}

function numericValue(value: BlockDataValue): number | null {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function chartRoles(block: DocumentBlockSpec, snap: FrozenBlockSnapshot, config: BlockRecord) {
    const explicit = fields(block.YColumns);
    const measures = explicit.length ? explicit : fields(config.seriesFields);
    if (!measures.length && config.valueField) measures.push(...fields([config.valueField, config.secondaryValueField]));
    const numeric = snap.Columns.filter(col => /^(number|numeric|int|integer|decimal|float|currency|money|double)$/i.test(col.Type || '') ||
        snap.Rows.some(row => Number.isFinite(row[col.Name])));
    const category = field(block.XColumn) || field(config.categoryField) || field(config.groupByField);
    const lookup = (name: string) => snap.Columns.find(col => col.Name === name);
    const label = category ? lookup(category) : snap.Columns.find(col =>
        !numeric.includes(col) && !measures.includes(col.Name) && snap.Rows.some(row => row[col.Name] != null)) ??
        (numeric.length > 1 && !measures.includes(numeric[0].Name) ? numeric[0] : undefined);
    const selected = measures.length ? measures.map(lookup).filter(col => col !== undefined) : numeric;
    const hidden = new Set(fields(config.hiddenSeries));
    const series = selected.filter(col => col !== label && !hidden.has(col.Name) && !hidden.has(col.DisplayName));
    const pivot = field(config.seriesField);
    if ((category && !label) || (pivot && !lookup(pivot))) return null;
    return { label, series, hidden, pivot };
}

function aggregate(rows: BlockRecord[], key: string, op: string): number | null {
    if (op === 'count') return rows.length || null;
    const values = rows.map(row => numericValue(row[key])).filter(value => value != null);
    if (!values.length) return null;
    if (op === 'min') return values.reduce((a, b) => Math.min(a, b));
    if (op === 'max') return values.reduce((a, b) => Math.max(a, b));
    const sum = values.reduce((a, b) => a + b, 0);
    return op === 'avg' ? sum / values.length : sum;
}

function projectSeries(
    rows: BlockRecord[], categories: string[], roles: NonNullable<ReturnType<typeof chartRoles>>, config: BlockRecord
): Pick<ExtractedBlockChartData, 'Categories' | 'Series'> {
    const { series, pivot, hidden } = roles;
    const op = field(config.op);
    if (!op && !pivot && !config.valueField) {
        return { Categories: categories, Series: series.map(col => ({
            Name: col.DisplayName || col.Name, Values: rows.map(row => numericValue(row[col.Name]))
        })) };
    }
    // Bucket only explicitly grouped data. Standalone chart snapshots retain duplicate labels and gaps.
    const buckets = new Map<string, Map<string, BlockRecord[]>>();
    const names = new Set<string>();
    rows.forEach((row, index) => {
        const name = pivot ? String(row[pivot] ?? '(Blank)') : '';
        if (hidden.has(name)) return;
        names.add(name);
        const category = categories[index];
        const groups = buckets.get(category) ?? new Map<string, BlockRecord[]>();
        const group = groups.get(name) ?? [];
        group.push(row);
        groups.set(name, group);
        buckets.set(category, groups);
    });
    const measures: DocumentBlockColumn[] = op === 'count' && !config.valueField
        ? [{ Name: 'Count', DisplayName: 'Count' }] : series;
    const projected = [...names].flatMap(name => measures.map(col => ({
        Name: name && measures.length === 1 ? name : [name, col.DisplayName || col.Name].filter(Boolean).join(' · '),
        Values: [...buckets.values()].map(groups => aggregate(groups.get(name) ?? [], col.Name,
            col.Name === config.secondaryValueField ? field(config.secondaryOp) || op : op))
    })));
    return { Categories: [...buckets.keys()], Series: projected.filter(item => !hidden.has(item.Name)) };
}

/** Shape a verified, viewer-projected block for both SVG and DrawingML. */
export function ExtractSlideChartDataFromSnapshot(block: DocumentBlockSpec, regionLabel: string): ExtractedBlockChartData | null {
    const snap = block.FrozenSnapshot;
    if (!snap || !Array.isArray(snap.Columns) || !Array.isArray(snap.Rows) || !snap.Rows.length) return null;
    if (!HasSlideChartConfiguration(block)) return null;
    const config = signedConfig(snap);
    const roles = chartRoles(block, snap, config);
    if (!roles) return null;
    const categories = snap.Rows.map((row, index) => {
        const raw = roles.label && row[roles.label.Name];
        return raw != null && String(raw).trim() ? String(raw) : `Item ${index + 1}`;
    });
    const result = projectSeries(snap.Rows, categories, roles, config);
    const series = result.Series;
    if (!series.length) return null;
    const canSlice = series.length === 1 && series[0].Values.every(v => v == null || v >= 0) &&
        series[0].Values.some(v => v != null && v > 0);
    const type = block.ChartType ?? config.chartType;
    return {
        Title: String(block.Title || regionLabel || 'Chart'),
        ChartType: type === 'line' || type === 'area' || (type === 'pie' && canSlice) ? type : 'bar',
        ...result
    };
}
/** Compute the shared signed domain from projected cells. Missing observations remain gaps. */
export function BuildSlideChartModel(block: DocumentBlockSpec, label: string) {
    const chart = ExtractSlideChartDataFromSnapshot(block, label);
    if (!chart) return null;
    let min = 0, max = 0;
    for (const series of chart.Series) {
        for (const v of series.Values) {
            if (v == null) continue;
            min = Math.min(min, v);
            max = Math.max(max, v);
        }
    }
    // Leave room for labels above and below the plot. Include zero even for a single signed value.
    const y = (value: number) => 24 + 236 * (max - value) / (max - min || 1);
    return { ...chart, Minimum: min, Maximum: max, Y: y };
}
