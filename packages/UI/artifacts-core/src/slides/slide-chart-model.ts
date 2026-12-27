import { UuidsEqual } from '../common/uuid.js';
import { DocumentBlockColumnLabel, ResolveDocumentBlockTitle } from '../docs/document-blocks.js';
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
        (!!field(config.valueField) || !!fields(config.seriesFields).length || config.op === 'count'));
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
    if (!measures.length && config.valueField) measures.push(...fields([config.valueField]));
    const secondaryField = field(config.secondaryValueField);
    const numeric = snap.Columns.filter(col => /^(number|numeric|int|integer|decimal|float|currency|money|double)$/i.test(col.Type || '') ||
        snap.Rows.some(row => Number.isFinite(row[col.Name])));
    const category = field(block.XColumn) || field(config.categoryField) || field(config.groupByField);
    const lookup = (name: string) => snap.Columns.find(col => col.Name === name);
    const label = category ? lookup(category) : snap.Columns.find(col =>
        !numeric.includes(col) && !measures.includes(col.Name) && snap.Rows.some(row => row[col.Name] != null)) ??
        (numeric.length > 1 && !measures.includes(numeric[0].Name) ? numeric[0] : undefined);
    // An explicit measure may count (or aggregate) the category itself.
    const selected = measures.length ? measures.map(lookup).filter(col => col !== undefined) :
        numeric.filter(col => col !== label && col.Name !== secondaryField);
    const hidden = new Set(fields(config.hiddenSeries).map(name => name.toLowerCase()));
    const pivot = field(config.seriesField);
    // Pivot series are named by their projected groups, not the underlying measure.
    const series = pivot ? selected : selected.filter(col =>
        !hidden.has(col.Name.toLowerCase()) && !hidden.has(DocumentBlockColumnLabel(col).toLowerCase()));
    if ((category && !label) || (pivot && !lookup(pivot))) return null;
    // A column can serve both roles. The secondary measure has its own aggregation and visibility.
    const secondary = secondaryField ? lookup(secondaryField) : undefined;
    const secondaryOp = field(config.secondaryOp) || (secondaryField ? 'avg' : 'count');
    const implicitCount = config.chartType === 'combo' && !secondaryField && secondaryOp === 'count';
    return { label, series, hidden, pivot, secondary, secondaryOp, implicitCount };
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

// Frozen reports are generated in both browsers and servers. Use UTC calendar fields so
// a date-only string and week boundaries are independent of the exporting host's timezone.
function categoryLabel(raw: BlockDataValue, bucket: string, fallback: string): string {
    if (raw == null || !String(raw).trim()) return fallback;
    if (!bucket && !(raw instanceof Date)) return String(raw);
    const date = raw instanceof Date ? new Date(raw.getTime()) : new Date(String(raw));
    if (!Number.isFinite(date.getTime())) return String(raw).trim();
    switch (bucket) {
        case 'year': return String(date.getUTCFullYear());
        case 'quarter': return `${date.getUTCFullYear()}-Q${1 + Math.floor(date.getUTCMonth() / 3)}`;
        case 'month': return date.toISOString().slice(0, 7);
        case 'week': // Week labels are the Monday at the start of the bucket.
            date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
            return date.toISOString().slice(0, 10);
        default: return date.toISOString().slice(0, 10);
    }
}

type ChartRoles = NonNullable<ReturnType<typeof chartRoles>>;
interface CategoryGroup {
    Label: string;
    Rows: BlockRecord[];
    Series: Map<string, BlockRecord[]>;
}

function groupCategories(rows: BlockRecord[], categories: string[], pivot: string) {
    const buckets = new Map<string, CategoryGroup>();
    const names = new Set<string>();
    rows.forEach((row, index) => {
        const name = pivot ? String(row[pivot] ?? '').trim() || '(Blank)' : '';
        names.add(name);
        const label = categories[index];
        const bucket: CategoryGroup = buckets.get(label) ?? { Label: label, Rows: [], Series: new Map<string, BlockRecord[]>() };
        const group = bucket.Series.get(name) ?? [];
        group.push(row);
        bucket.Series.set(name, group);
        bucket.Rows.push(row);
        buckets.set(label, bucket);
    });
    return { groups: [...buckets.values()], names: [...names].sort((a, b) => a.localeCompare(b)) };
}

function orderAndLimitCategories(groups: CategoryGroup[], config: BlockRecord, primary: DocumentBlockColumn[], op: string) {
    const sort = field(config.sortBy);
    if (sort === 'value_desc' || sort === 'value_asc') {
        const totals = new Map(groups.map(group => [group, [...group.Series.values()].reduce((total, rows) =>
            total + primary.reduce((sum, col) => sum + (aggregate(rows, col.Name, op) ?? 0), 0), 0)]));
        groups.sort((a, b) => (sort === 'value_desc' ? -1 : 1) * (totals.get(a)! - totals.get(b)!));
    } else if (sort === 'category' || config.dateBucket || config.categoryField) {
        groups.sort((a, b) => a.Label.localeCompare(b.Label));
    }
    const limit = [config.topN, config.maxCategories].find((value): value is number =>
        typeof value === 'number' && Number.isInteger(value) && value > 0);
    if (!limit || groups.length <= limit) return groups;
    const omitted = groups.splice(limit);
    if (config.groupOther !== false) {
        // Regroup records, not aggregate values. This preserves weighted averages and keeps
        // the overflow group distinct even when a real category has the same display label.
        const rows = omitted.flatMap(group => group.Rows);
        const label = field(config.groupOverflowLabel) || 'Other';
        groups.push(groupCategories(rows, rows.map(() => label), field(config.seriesField)).groups[0]);
    }
    return groups;
}

function projectSeries(
    rows: BlockRecord[], categories: string[], roles: ChartRoles, config: BlockRecord
): Pick<ExtractedBlockChartData, 'Categories' | 'Series'> {
    const { series, pivot, hidden, secondary, secondaryOp, implicitCount } = roles;
    if (!secondary && !implicitCount && !config.op && !pivot && !config.valueField && !config.dateBucket && !config.sortBy && !config.topN && !config.maxCategories) {
        return { Categories: categories, Series: series.map(col => ({
            Name: DocumentBlockColumnLabel(col), Values: rows.map(row => numericValue(row[col.Name]))
        })) };
    }
    const op = field(config.op) || (config.chartType === 'combo' || !series.length ? 'count' : 'sum');
    const { groups, names } = groupCategories(rows, categories, pivot);
    const primary: DocumentBlockColumn[] = op === 'count' && !config.valueField
        ? [{ Name: 'Count', DisplayName: 'Count' }] : series;
    const ordered = orderAndLimitCategories(groups, config, primary, op);
    const projected = names.flatMap(name => primary.map(col => ({
        Name: name && primary.length === 1 ? name : [name, DocumentBlockColumnLabel(col)].filter(Boolean).join(' · '),
        Values: ordered.map(group => aggregate(group.Series.get(name) ?? [], col.Name, op))
    })));
    if (secondary || implicitCount) {
        const automatic = secondary ? `${secondaryOp.toUpperCase()}(${secondary.Name})` : 'Count (Line)';
        const name = field(config.secondarySeriesLabel) || (config.chartType === 'combo' || !secondary ? automatic : DocumentBlockColumnLabel(secondary));
        projected.push({
            Name: name,
            Values: ordered.map(group => aggregate(group.Rows, secondary?.Name ?? '', secondaryOp))
        });
    }
    return { Categories: ordered.map(group => group.Label), Series: projected.filter(item => !hidden.has(item.Name.toLowerCase())) };
}

/** Shape a verified, viewer-projected block for both SVG and DrawingML. */
export function ExtractSlideChartDataFromSnapshot(block: DocumentBlockSpec, regionLabel: string): ExtractedBlockChartData | null {
    const snap = block.FrozenSnapshot;
    if (!snap || !Array.isArray(snap.Columns) || !Array.isArray(snap.Rows) || !snap.Rows.length) return null;
    if (snap.Columns.some(col => !field(col?.Name))) return null;
    if (!HasSlideChartConfiguration(block)) return null;
    const config = signedConfig(snap);
    const roles = chartRoles(block, snap, config);
    if (!roles) return null;
    const categories = snap.Rows.map((row, index) => {
        const raw = roles.label && row[roles.label.Name];
        return categoryLabel(raw, field(config.dateBucket), roles.label ? '(Blank)' : `Item ${index + 1}`);
    });
    const result = projectSeries(snap.Rows, categories, roles, config);
    const series = result.Series;
    if (!series.length) return null;
    const canSlice = series.length === 1 && series[0].Values.every(v => v == null || v >= 0) &&
        series[0].Values.some(v => v != null && v > 0);
    const type = block.ChartType ?? config.chartType;
    return {
        Title: ResolveDocumentBlockTitle(block, regionLabel, 'Chart'),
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
