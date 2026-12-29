import type { BlockDataValue, BlockRecord } from './document-blocks.js';

interface Point {
    X: number;
    Y: number;
}

/** A normalized item on the selected page of an inline whiteboard. */
export interface DocumentWhiteboardElement {
    ID: string;
    Kind: string;
    Author: string;
    X: number;
    Y: number;
    W: number;
    H: number;
    Color?: string;
    FromItemID?: string;
    ToItemID?: string;
    FromPoint?: Point;
    ToPoint?: Point;
    Points: Point[];
}

function isRecord(value: BlockDataValue): value is BlockRecord {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isRecordList(value: BlockDataValue): value is BlockRecord[] {
    return Array.isArray(value) && value.every(isRecord);
}

function point(value: BlockDataValue): Point | undefined {
    if (!isRecord(value)) return;
    const X = value.X ?? value.x;
    const Y = value.Y ?? value.y;
    if (typeof X === 'number' && Number.isFinite(X) && typeof Y === 'number' && Number.isFinite(Y)) return { X, Y };
}

function text(value: BlockDataValue): string | undefined {
    return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
}

function dimension(value: BlockDataValue, fallback: number): number {
    if (value === undefined) return fallback;
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Invalid whiteboard geometry.');
    return value;
}

function normalizeItem(item: BlockRecord, index: number): DocumentWhiteboardElement {
    const kind = (text(item.Kind ?? item.kind ?? item.type) ?? 'shape').toLowerCase();
    const points = item.Points ?? item.points ?? [];
    if (!isRecordList(points)) throw new Error('Invalid whiteboard points.');
    const normalized = points.map(point).filter((p): p is Point => !!p);
    if (normalized.length !== points.length || (kind === 'ink' && normalized.length < 2)) {
        throw new Error('Invalid whiteboard stroke.');
    }
    const W = dimension(item.W ?? item.w ?? item.Width ?? item.width, kind === 'sticky' ? 180 : 140);
    const H = dimension(item.H ?? item.h ?? item.Height ?? item.height, kind === 'sticky' ? 140 : 80);
    return {
        ID: text(item.ID ?? item.id) ?? `item-${index}`, Kind: kind,
        Author: (text(item.Author ?? item.author) ?? 'user').toLowerCase(),
        X: dimension(item.X ?? item.x, 0), Y: dimension(item.Y ?? item.y, 0),
        W: W > 0 ? W : 140, H: H > 0 ? H : 80, Color: text(item.Color ?? item.color),
        FromItemID: text(item.FromItemID ?? item.from), ToItemID: text(item.ToItemID ?? item.to),
        FromPoint: point(item.FromPoint), ToPoint: point(item.ToPoint), Points: normalized,
    };
}

function pageItems(page: BlockRecord): DocumentWhiteboardElement[] | null {
    let items = page.Items ?? page.items ?? page.elements;
    if (items === undefined && isRecordList(page.nodes)) {
        // Legacy graph exports omit geometry. Lay out four cards per row as in the PNG renderer.
        const edges = page.edges ?? [];
        if (!isRecordList(edges)) return null;
        items = [
            ...page.nodes.map((node, i) => ({
                ...node, Kind: node.Kind ?? 'shape', X: node.X ?? node.x ?? (i % 4) * 180 + 40,
                Y: node.Y ?? node.y ?? Math.floor(i / 4) * 110 + 40, H: node.H ?? node.h ?? 72,
            })),
            ...edges.map(edge => ({ ...edge, Kind: 'connector' })),
        ];
    }
    if (!isRecordList(items)) return null;
    const elements = items.map(normalizeItem);
    const ids = new Set(elements.filter(el => el.Kind !== 'connector').map(el => el.ID));
    for (const el of elements) {
        if (el.Kind !== 'connector') continue;
        if (!el.FromPoint && !(el.FromItemID && ids.has(el.FromItemID))) return null;
        if (!el.ToPoint && !(el.ToItemID && ids.has(el.ToItemID))) return null;
    }
    return elements;
}

/** Both validation and rendering use this projection. Null signals invalid input, [] a valid empty page. */
export function ParseDocumentWhiteboard(content?: string): DocumentWhiteboardElement[] | null {
    if (!content) return null;
    try {
        const board: BlockDataValue = JSON.parse(content);
        if (!isRecord(board)) return null;
        const pages = board.Pages ?? board.pages;
        if (pages === undefined) return pageItems(board);
        if (!isRecordList(pages) || !pages.length) return null;
        const activeID = board.ActivePageID ?? board.activePageId;
        let selected: DocumentWhiteboardElement[] | undefined;
        for (const page of pages) {
            const items = pageItems(page);
            if (!items) return null;
            if (!selected || (activeID && (page.ID ?? page.id ?? page.PageID) === activeID)) selected = items;
        }
        return selected ?? null;
    } catch {
        return null;
    }
}
