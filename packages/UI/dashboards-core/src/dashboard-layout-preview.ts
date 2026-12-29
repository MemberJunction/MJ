/**
 * @fileoverview Pure logic for a dashboard's layout preview: a miniature tree of the rows, columns
 * and panels in a saved dashboard configuration (`MJ: Dashboards.UIConfigDetails`).
 * Pure TypeScript — zero Angular, zero DOM.
 */

import { IsJsonObject, type JsonObject, type JsonValue } from '@memberjunction/interactive-component-types';

/** A row or column of a layout preview: its children side by side (row) or top to bottom (column). */
export interface DashboardLayoutPreviewGroup {
    Kind: 'row' | 'column';
    /** Share of the parent's length, from 0 to 1. The shares of one parent's children add up to 1. */
    Weight: number;
    Children: DashboardLayoutPreviewNode[];
}

/** One panel box of a layout preview. */
export interface DashboardLayoutPreviewPanel {
    Kind: 'panel';
    /** Share of the parent's length, from 0 to 1. The shares of one parent's children add up to 1. */
    Weight: number;
    Title: string;
    /** Font Awesome classes, or null when the panel has no icon. */
    Icon: string | null;
}

/** A node of a layout preview tree. */
export type DashboardLayoutPreviewNode = DashboardLayoutPreviewGroup | DashboardLayoutPreviewPanel;

/** Most panel boxes a miniature thumbnail preview draws; keeps card thumbnails legible at small sizes. */
const MAX_PREVIEW_PANELS = 24; // Thumbnail legibility ceiling for miniature dashboard cards

/** Deepest row or column nesting a miniature preview follows to avoid unreadable sub-pixel splits. */
const MAX_PREVIEW_DEPTH = 8; // Miniature thumbnail nesting ceiling

interface ItemSize {
    unit: '%' | 'fr';
    value: number;
}

interface PanelBudget {
    left: number;
}

/**
 * Builds the layout preview of a saved dashboard configuration:
 * - Golden Layout (`{ layout, settings }`): walks `layout.root` (up to 24 panels / 8 levels).
 * - Card Grid (`{ layoutMode: 'card-grid', cardGrid }`): packs placements into proportional rows
 *   respecting `columns`, `colSpan`, `rowSpan`, and `startNewRow`.
 */
export function BuildDashboardLayoutPreview(uiConfigDetails: string | null | undefined): DashboardLayoutPreviewNode | null {
    if (!uiConfigDetails?.trim()) return null;
    const config = parseJson(uiConfigDetails);
    if (!IsJsonObject(config)) return null;

    if (config['layoutMode'] === 'card-grid' && IsJsonObject(config['cardGrid'])) {
        return buildCardGridLayoutPreview(config['cardGrid']);
    }

    const layout = config['layout'];
    const root = IsJsonObject(layout) && IsJsonObject(layout['root']) ? layout['root'] : null;
    const node = root ? toPreviewNode(root, 0, { left: MAX_PREVIEW_PANELS }) : null;
    return node ? { ...node, Weight: 1 } : null;
}

interface CardGridPreviewEntry {
    colSpan: number;
    rowSpan: number;
    order: number;
    index: number;
    startNewRow: boolean;
    title: string;
    icon: string | null;
}

function buildCardGridLayoutPreview(cardGrid: JsonObject): DashboardLayoutPreviewNode | null {
    const rawPlacements = extractCardGridPreviewPlacements(cardGrid);
    if (rawPlacements.length === 0) return null;

    const rawCols = cardGrid['columns'];
    const columns = typeof rawCols === 'number' && Number.isInteger(rawCols) && rawCols >= 1 ? rawCols : 12;

    const entries: CardGridPreviewEntry[] = [];
    for (let i = 0; i < rawPlacements.length; i++) {
        const p = rawPlacements[i];
        const rawColSpan = p['colSpan'];
        const colSpan = typeof rawColSpan === 'number' && Number.isFinite(rawColSpan)
            ? Math.min(Math.max(1, Math.floor(rawColSpan)), columns)
            : Math.min(4, columns);
        const rawRowSpan = p['rowSpan'];
        const rowSpan = typeof rawRowSpan === 'number' && Number.isFinite(rawRowSpan)
            ? Math.max(1, Math.floor(rawRowSpan))
            : 1;
        const rawOrder = p['order'];
        const order = typeof rawOrder === 'number' && Number.isFinite(rawOrder) ? rawOrder : i + 1;
        const widgetRef = IsJsonObject(p['widgetRef']) ? p['widgetRef'] : null;
        const title = nonEmptyText(p['title'])
            ?? nonEmptyText(widgetRef?.['componentName'])
            ?? nonEmptyText(widgetRef?.['compiledWidgetClassName'])
            ?? nonEmptyText(p['placementId'])
            ?? '';
        entries.push({
            colSpan,
            rowSpan,
            order,
            index: i,
            startNewRow: p['startNewRow'] === true,
            title,
            icon: nonEmptyText(p['icon']),
        });
    }

    entries.sort((a, b) => a.order - b.order || a.index - b.index);
    const bounded = entries.slice(0, MAX_PREVIEW_PANELS);

    const rows: CardGridPreviewEntry[][] = [];
    let currentRow: CardGridPreviewEntry[] = [];
    let currentCols = 0;

    for (const entry of bounded) {
        if (currentRow.length > 0 && (entry.startNewRow || currentCols + entry.colSpan > columns)) {
            rows.push(currentRow);
            currentRow = [];
            currentCols = 0;
        }
        currentRow.push(entry);
        currentCols += entry.colSpan;
    }
    if (currentRow.length > 0) {
        rows.push(currentRow);
    }

    const rowWeights = rows.map(row => Math.max(1, ...row.map(r => r.rowSpan)));
    const totalRowWeight = sum(rowWeights);

    const rowNodes: DashboardLayoutPreviewNode[] = rows.map((row, rowIdx) => {
        const weight = rowWeights[rowIdx] / totalRowWeight;
        if (row.length === 1) {
            const only = row[0];
            return {
                Kind: 'panel',
                Weight: weight,
                Title: only.title,
                Icon: only.icon,
            };
        }
        const rowColTotal = sum(row.map(r => r.colSpan));
        return {
            Kind: 'row',
            Weight: weight,
            Children: row.map(item => ({
                Kind: 'panel',
                Weight: item.colSpan / rowColTotal,
                Title: item.title,
                Icon: item.icon,
            })),
        };
    });

    if (rowNodes.length === 1) {
        return { ...rowNodes[0], Weight: 1 };
    }
    return {
        Kind: 'column',
        Weight: 1,
        Children: rowNodes,
    };
}

function extractCardGridPreviewPlacements(cardGrid: JsonObject): JsonObject[] {
    const candidates: Array<JsonValue | undefined> = [
        IsJsonObject(cardGrid['globalLayout']) ? cardGrid['globalLayout']['placements'] : undefined,
        IsJsonObject(cardGrid['baseLayout']) ? cardGrid['baseLayout']['placements'] : undefined,
        cardGrid['placements'],
    ];
    for (const candidate of candidates) {
        if (Array.isArray(candidate)) {
            const objects = candidate.filter((item): item is JsonObject => IsJsonObject(item));
            if (objects.length > 0) return objects;
        }
    }
    const roleLayouts = cardGrid['roleLayouts'];
    if (Array.isArray(roleLayouts)) {
        for (const rl of roleLayouts) {
            if (!IsJsonObject(rl) || !Array.isArray(rl['placements'])) continue;
            const objects = rl['placements'].filter((item): item is JsonObject => IsJsonObject(item));
            if (objects.length > 0) return objects;
        }
    }
    return [];
}

function parseJson(text: string): JsonValue | undefined {
    try {
        return JSON.parse(text) as JsonValue;
    } catch {
        return undefined;
    }
}

function toPreviewNode(item: JsonObject, depth: number, budget: PanelBudget): DashboardLayoutPreviewNode | null {
    if (budget.left <= 0 || depth > MAX_PREVIEW_DEPTH) return null;
    const type = item['type'];
    switch (type) {
        case 'row':
        case 'column':
            return toGroup(type, item, depth, budget);
        case 'stack':
            return toPanel(activeItem(item), budget);
        case 'component':
            return toPanel(item, budget);
        default:
            return null;
    }
}

function toGroup(kind: 'row' | 'column', item: JsonObject, depth: number, budget: PanelBudget): DashboardLayoutPreviewGroup | null {
    const content = item['content'];
    if (!Array.isArray(content)) return null;
    const kept: Array<{ node: DashboardLayoutPreviewNode; size: ItemSize }> = [];
    for (const child of content) {
        if (budget.left <= 0) break;
        if (!IsJsonObject(child)) continue;
        const node = toPreviewNode(child, depth + 1, budget);
        if (node) {
            kept.push({ node, size: itemSize(child) });
        }
    }
    if (kept.length === 0) return null;
    const weights = shares(kept.map(k => k.size));
    return { Kind: kind, Weight: 1, Children: kept.map((k, i) => ({ ...k.node, Weight: weights[i] })) };
}

function activeItem(stack: JsonObject): JsonObject | null {
    const content = stack['content'];
    if (!Array.isArray(content)) return null;
    const index = stack['activeItemIndex'];
    const active = typeof index === 'number' ? content[index] : undefined;
    if (IsJsonObject(active)) return active;
    return content.find((item): item is JsonObject => IsJsonObject(item)) ?? null;
}

function toPanel(component: JsonObject | null, budget: PanelBudget): DashboardLayoutPreviewPanel | null {
    if (!component) return null;
    budget.left--;
    const state = component['componentState'];
    const panel: JsonObject = IsJsonObject(state) ? state : {};
    return {
        Kind: 'panel',
        Weight: 1,
        Title: nonEmptyText(panel['title']) ?? nonEmptyText(component['title']) ?? '',
        Icon: nonEmptyText(panel['icon']),
    };
}

function nonEmptyText(value: JsonValue | undefined): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function itemSize(item: JsonObject): ItemSize {
    const value = item['size'];
    const unit = item['sizeUnit'];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0 && (unit === '%' || unit === 'fr')) {
        return { unit, value };
    }
    return { unit: 'fr', value: 1 };
}

function shares(sizes: ItemSize[]): number[] {
    const percentTotal = sum(sizes.filter(s => s.unit === '%').map(s => s.value));
    const frTotal = sum(sizes.filter(s => s.unit === 'fr').map(s => s.value));
    const frSpace = Math.round(percentTotal) < 100 ? 100 - percentTotal : 50;
    const amounts = sizes.map(s => (s.unit === '%' ? s.value : (frSpace * s.value) / frTotal));
    const total = sum(amounts);
    return amounts.map(amount => amount / total);
}

function sum(values: number[]): number {
    return values.reduce((total, value) => total + value, 0);
}
