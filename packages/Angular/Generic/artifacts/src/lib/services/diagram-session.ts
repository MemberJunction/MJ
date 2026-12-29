import * as Y from 'yjs';
import {
    CanonicalDiagramKey,
    CloneDiagramValue,
    DIAGRAM_SCHEMA_VERSION,
    DiagramIdMap,
    DiagramIdSet,
    DiagramIdsEqual,
    ExportDiagramToJson,
    ImportDiagramFromJson,
    type DiagramAnchor,
    type DiagramAnnotation,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramGroup,
    type DiagramLayer,
    type DiagramNode,
    type DiagramPage,
    type DiagramPoint,
    type DiagramSemanticModel,
    type DiagramThemeBinding,
} from '@memberjunction/diagram-core';

export type BrowserCollaborationRoomKind = 'text' | 'deck' | 'workbook' | 'workflow' | 'diagram';

export interface BrowserCollaborationCapabilities {
    RoomKind: BrowserCollaborationRoomKind;
    ProtocolVersion: number;
    StructuredRoots: boolean;
    ServerOwnedReview: boolean;
    WorkflowVisualsWritable: boolean;
}

export const DIAGRAM_BROWSER_ROOT_NAMES = [
    'diagramMeta', 'pages', 'layers', 'nodes', 'edges', 'groups', 'annotations',
] as const;

export const DIAGRAM_COMMENTS_SIGNAL_ROOT = 'comments';
export const DIAGRAM_AWARENESS_MIN_INTERVAL_MS = 67; // 1000 / 15 Hz ≈ 66.7ms rate ceiling for drag/cursor previews
export const DIAGRAM_AWARENESS_MAX_BYTES = 16_384; // 16 KiB awareness frame ceiling matching server guard

export interface DiagramAwarenessPreview {
    PageID?: string;
    SelectedIDs?: string[];
    Cursor?: DiagramPoint;
    DragPreview?: Array<{ ID: string; Position: DiagramPoint }>;
    ActiveTool?: string;
    TimestampMs: number;
}

export interface DiagramBrowserRepairDiagnostic {
    Code:
        | 'orphan-edge-suppressed'
        | 'anchor-detached'
        | 'group-member-lifted'
        | 'group-cycle-broken'
        | 'placement-repaired'
        | 'default-page-synthesized'
        | 'default-layer-synthesized'
        | 'incomplete-row-repaired';
    ElementID: string;
    Message: string;
}

export interface DiagramBrowserMaterializedState {
    Document: DiagramDocument;
    Diagnostics: DiagramBrowserRepairDiagnostic[];
    NeedsCompactionCleanup: boolean;
}

export interface CommentThreadInvalidationSignal {
    ThreadKey: string;
    Revision: string;
}

const UNSAFE_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);
const DEFAULT_REPAIRED_NODE_WIDTH = 180; // Deterministic fallback width matching server codec for incomplete Yjs undo node rows
const DEFAULT_REPAIRED_NODE_HEIGHT = 60; // Deterministic fallback height matching server codec for incomplete Yjs undo node rows
const DEFAULT_REPAIRED_GROUP_WIDTH = 240; // Deterministic fallback width matching server codec for incomplete Yjs undo group rows
const DEFAULT_REPAIRED_GROUP_HEIGHT = 160; // Deterministic fallback height matching server codec for incomplete Yjs undo group rows
const DEFAULT_REPAIRED_ANNOTATION_WIDTH = 180; // Deterministic fallback width matching server codec for incomplete Yjs undo annotation rows
const DEFAULT_REPAIRED_ANNOTATION_HEIGHT = 80; // Deterministic fallback height matching server codec for incomplete Yjs undo annotation rows
const DIAGRAM_COLLECTION_ROOT_NAMES = ['pages', 'layers', 'nodes', 'edges', 'groups', 'annotations'] as const;
const UNDO_DELETED_ROWS_META_KEY = 'mjDiagramDeletedRows';
const DIAGRAM_UNDO_REPAIR_ORIGIN = 'diagram-undo-repair';
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Y.AbstractType);
const compareOrdinal = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function canonicalStringify(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(canonicalStringify).join(',') + ']';
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec).filter((k) => rec[k] !== undefined).sort(compareOrdinal);
    return '{' + keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(rec[k])}`).join(',') + '}';
}

function valuesEqual(left: unknown, right: unknown): boolean {
    return left === right || (typeof left === typeof right && left !== null && right !== null && canonicalStringify(left) === canonicalStringify(right));
}

function hasPopulatedRoot(shared: ReturnType<Y.Doc['share']['get']>): boolean {
    if (!shared) return false;
    if (shared instanceof Y.Map) return shared.size > 0;
    if (shared instanceof Y.Text || shared instanceof Y.Array) return shared.length > 0;
    for (const item of shared._map.values()) if (!item.deleted) return true;
    for (let cursor = shared._start; cursor; cursor = cursor.right) if (!cursor.deleted) return true;
    return false;
}

/** Checks whether `doc` holds populated Diagram CRDT maps without instantiating empty handles. */
export function HasDiagramRootsInYDoc(doc: Y.Doc): boolean {
    return DIAGRAM_BROWSER_ROOT_NAMES.some((rootName) => hasPopulatedRoot(doc.share.get(rootName)));
}

/** Returns `true` when `raw` parses as a valid native Diagram JSON payload (schema 1 or 2). */
export function IsDiagramJsonPayload(raw: string | null | undefined): boolean {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed.startsWith('{')) return false;
    try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
        if ('StepsByID' in parsed || 'Slides' in parsed || 'Worksheets' in parsed) return false;
        if (!Array.isArray(parsed['Nodes']) || !Array.isArray(parsed['Edges']) || !Array.isArray(parsed['Groups'])) return false;
        ImportDiagramFromJson(trimmed);
        return true;
    } catch {
        return false;
    }
}

function readExistingMap(doc: Y.Doc, name: string): Y.Map<unknown> | null {
    const shared = doc.share.get(name);
    if (!shared) return null;
    if (shared instanceof Y.Map) return shared as Y.Map<unknown>;
    return shared._map.size > 0 ? doc.getMap<unknown>(name) : null;
}

function readMapRecord(map: Y.Map<unknown>): Record<string, unknown> | null {
    const out: Record<string, unknown> = {};
    let valid = true;
    map.forEach((value, key) => {
        if (UNSAFE_KEYS.has(key) || value instanceof Y.AbstractType) {
            valid = false;
            return;
        }
        out[key] = typeof value === 'object' && value !== null ? CloneDiagramValue(value) : value;
    });
    return valid ? out : null;
}

function readCollection<TItem extends { ID: string }>(doc: Y.Doc, rootName: string): TItem[] | null {
    const root = readExistingMap(doc, rootName);
    if (!root) return [];
    const items: TItem[] = [];
    let valid = true;
    root.forEach((child, mapKey) => {
        if (UNSAFE_KEYS.has(mapKey) || !(child instanceof Y.Map)) {
            valid = false;
            return;
        }
        const rec = readMapRecord(child);
        if (!rec || typeof rec['ID'] !== 'string' || !rec['ID'].trim() || CanonicalDiagramKey(rec['ID']) !== mapKey) {
            valid = false;
            return;
        }
        items.push(rec as unknown as TItem);
    });
    return valid ? items : null;
}

const sortByOrder = <T extends { ID: string; Order: number }>(items: T[]): T[] =>
    [...items].sort((a, b) => a.Order - b.Order || compareOrdinal(CanonicalDiagramKey(a.ID), CanonicalDiagramKey(b.ID)));
const sortByZ = <T extends { ID: string; ZIndex?: number }>(items: T[]): T[] =>
    [...items].sort((a, b) => {
        const za = typeof a.ZIndex === 'number' && Number.isFinite(a.ZIndex) ? a.ZIndex : 0;
        const zb = typeof b.ZIndex === 'number' && Number.isFinite(b.ZIndex) ? b.ZIndex : 0;
        return za - zb || compareOrdinal(CanonicalDiagramKey(a.ID), CanonicalDiagramKey(b.ID));
    });

function allocateFreshId(prefix: string, used: DiagramIdSet, docId: string): string {
    let candidate = prefix;
    let suffix = 0;
    while (used.Has(candidate) || DiagramIdsEqual(candidate, docId)) candidate = `${prefix}-${++suffix}`;
    used.Add(candidate);
    return candidate;
}

function breakGroupCycles(groups: DiagramGroup[], diagnostics: DiagramBrowserRepairDiagnostic[]): void {
    const byKey = new Map<string, DiagramGroup>(groups.map((g) => [CanonicalDiagramKey(g.ID), g]));
    for (const g of groups) {
        if (g.ParentGroupID && !byKey.has(CanonicalDiagramKey(g.ParentGroupID))) {
            diagnostics.push({ Code: 'group-member-lifted', ElementID: g.ID, Message: `Lifted group '${g.ID}' from missing parent.` });
            g.ParentGroupID = null;
        }
    }
    const keys = Array.from(byKey.keys()).sort(compareOrdinal);
    let found = true;
    while (found) {
        found = false;
        for (const startKey of keys) {
            const path: string[] = [];
            const seen = new Map<string, number>();
            for (let cursor: string | null = startKey; cursor; ) {
                const idx = seen.get(cursor);
                if (idx !== undefined) {
                    const greatest = path.slice(idx).reduce((best, k) => (compareOrdinal(k, best) > 0 ? k : best));
                    const victim = byKey.get(greatest)!;
                    diagnostics.push({ Code: 'group-cycle-broken', ElementID: victim.ID, Message: `Broke group cycle at '${greatest}'.` });
                    victim.ParentGroupID = null;
                    found = true;
                    break;
                }
                seen.set(cursor, path.length);
                path.push(cursor);
                const parentId: string | null | undefined = byKey.get(cursor)?.ParentGroupID;
                cursor = parentId ? CanonicalDiagramKey(parentId) : null;
            }
            if (found) break;
        }
    }
}

function isAnchorValid(
    anchor: DiagramAnchor,
    pageSet: DiagramIdSet,
    nodeById: DiagramIdMap<DiagramNode>,
    edgeSet: DiagramIdSet,
    groupById: DiagramIdMap<DiagramGroup>,
    annSet: DiagramIdSet,
    selfId: string
): boolean {
    if (!pageSet.Has(anchor.PageID)) return false;
    if (anchor.Kind === 'canvas') return Number.isFinite(anchor.Point.X) && Number.isFinite(anchor.Point.Y);
    if (anchor.Kind === 'node') return nodeById.Has(anchor.ElementID);
    if (anchor.Kind === 'edge') return edgeSet.Has(anchor.ElementID);
    if (anchor.Kind === 'group') return groupById.Has(anchor.ElementID);
    return !DiagramIdsEqual(anchor.ElementID, selfId) && annSet.Has(anchor.ElementID);
}

function indexByDiagramId<T extends { ID: string }>(items: readonly T[]): DiagramIdMap<T> {
    const map = new DiagramIdMap<T>();
    for (const item of items) map.Set(item.ID, item);
    return map;
}

function recordIncompleteBrowserRepair(diagnostics: DiagramBrowserRepairDiagnostic[], elementId: string, field: string): void {
    diagnostics.push({
        Code: 'incomplete-row-repaired',
        ElementID: elementId,
        Message: `Filled missing '${field}' on '${elementId}' with deterministic read-time fallback.`,
    });
}

function repairIncompleteBrowserPage(page: DiagramPage, diagnostics: DiagramBrowserRepairDiagnostic[]): DiagramPage {
    const rec = page as unknown as Record<string, unknown>;
    if (rec['Name'] === undefined) { rec['Name'] = 'Page'; recordIncompleteBrowserRepair(diagnostics, page.ID, 'Name'); }
    if (rec['Order'] === undefined) { rec['Order'] = 0; recordIncompleteBrowserRepair(diagnostics, page.ID, 'Order'); }
    return page;
}

function repairIncompleteBrowserLayer(layer: DiagramLayer, diagnostics: DiagramBrowserRepairDiagnostic[]): DiagramLayer {
    const rec = layer as unknown as Record<string, unknown>;
    if (rec['Name'] === undefined) { rec['Name'] = 'Layer'; recordIncompleteBrowserRepair(diagnostics, layer.ID, 'Name'); }
    if (rec['Order'] === undefined) { rec['Order'] = 0; recordIncompleteBrowserRepair(diagnostics, layer.ID, 'Order'); }
    if (rec['Visible'] === undefined) { rec['Visible'] = true; recordIncompleteBrowserRepair(diagnostics, layer.ID, 'Visible'); }
    if (rec['Locked'] === undefined) { rec['Locked'] = false; recordIncompleteBrowserRepair(diagnostics, layer.ID, 'Locked'); }
    return layer;
}

function repairIncompleteBrowserGroup(group: DiagramGroup, diagnostics: DiagramBrowserRepairDiagnostic[]): DiagramGroup {
    const rec = group as unknown as Record<string, unknown>;
    if (rec['Kind'] === undefined) { rec['Kind'] = 'group'; recordIncompleteBrowserRepair(diagnostics, group.ID, 'Kind'); }
    if (rec['Label'] === undefined) { rec['Label'] = ''; recordIncompleteBrowserRepair(diagnostics, group.ID, 'Label'); }
    if (rec['Position'] === undefined) { rec['Position'] = { X: 0, Y: 0 }; recordIncompleteBrowserRepair(diagnostics, group.ID, 'Position'); }
    if (rec['Size'] === undefined) {
        rec['Size'] = { Width: DEFAULT_REPAIRED_GROUP_WIDTH, Height: DEFAULT_REPAIRED_GROUP_HEIGHT };
        recordIncompleteBrowserRepair(diagnostics, group.ID, 'Size');
    }
    return group;
}

function repairIncompleteBrowserNode(node: DiagramNode, diagnostics: DiagramBrowserRepairDiagnostic[]): DiagramNode {
    const rec = node as unknown as Record<string, unknown>;
    if (rec['Kind'] === undefined) { rec['Kind'] = 'process'; recordIncompleteBrowserRepair(diagnostics, node.ID, 'Kind'); }
    if (rec['Label'] === undefined) { rec['Label'] = ''; recordIncompleteBrowserRepair(diagnostics, node.ID, 'Label'); }
    if (rec['Position'] === undefined) { rec['Position'] = { X: 0, Y: 0 }; recordIncompleteBrowserRepair(diagnostics, node.ID, 'Position'); }
    if (rec['Size'] === undefined) {
        rec['Size'] = { Width: DEFAULT_REPAIRED_NODE_WIDTH, Height: DEFAULT_REPAIRED_NODE_HEIGHT };
        recordIncompleteBrowserRepair(diagnostics, node.ID, 'Size');
    }
    if (rec['Ports'] === undefined) { rec['Ports'] = []; recordIncompleteBrowserRepair(diagnostics, node.ID, 'Ports'); }
    return node;
}

function repairIncompleteBrowserAnnotation(ann: DiagramAnnotation, diagnostics: DiagramBrowserRepairDiagnostic[]): DiagramAnnotation {
    const rec = ann as unknown as Record<string, unknown>;
    if (rec['Kind'] === undefined) { rec['Kind'] = 'sticky'; recordIncompleteBrowserRepair(diagnostics, ann.ID, 'Kind'); }
    if (rec['Text'] === undefined) { rec['Text'] = ''; recordIncompleteBrowserRepair(diagnostics, ann.ID, 'Text'); }
    if (rec['Position'] === undefined) { rec['Position'] = { X: 0, Y: 0 }; recordIncompleteBrowserRepair(diagnostics, ann.ID, 'Position'); }
    if (rec['Size'] === undefined) {
        rec['Size'] = { Width: DEFAULT_REPAIRED_ANNOTATION_WIDTH, Height: DEFAULT_REPAIRED_ANNOTATION_HEIGHT };
        recordIncompleteBrowserRepair(diagnostics, ann.ID, 'Size');
    }
    return ann;
}

/** Pure read-time materialization of a Diagram `Y.Doc` (§2.4.2). Never mutates `doc`. */
export function MaterializeDiagramFromYDoc(doc: Y.Doc): DiagramBrowserMaterializedState | null {
    if (!HasDiagramRootsInYDoc(doc)) return null;
    const metaMap = readExistingMap(doc, 'diagramMeta');
    const meta = metaMap ? readMapRecord(metaMap) : null;
    if (!meta || typeof meta['ID'] !== 'string' || !meta['ID'].trim()) return null;
    const rawPages = readCollection<DiagramPage>(doc, 'pages');
    const rawLayers = readCollection<DiagramLayer>(doc, 'layers');
    const rawNodes = readCollection<DiagramNode>(doc, 'nodes');
    const rawEdges = readCollection<DiagramEdge>(doc, 'edges');
    const rawGroups = readCollection<DiagramGroup>(doc, 'groups');
    const rawAnnotations = readCollection<DiagramAnnotation>(doc, 'annotations');
    if (!rawPages || !rawLayers || !rawNodes || !rawEdges || !rawGroups || !rawAnnotations) return null;

    const diagnostics: DiagramBrowserRepairDiagnostic[] = [];
    const docId = meta['ID'].trim();
    const usedIds = new DiagramIdSet([
        ...rawPages.map((p) => p.ID), ...rawLayers.map((l) => l.ID), ...rawGroups.map((g) => g.ID),
        ...rawNodes.map((n) => n.ID), ...rawEdges.map((e) => e.ID), ...rawAnnotations.map((a) => a.ID),
    ]);

    const pages = sortByOrder(rawPages.map((p) => repairIncompleteBrowserPage(CloneDiagramValue(p), diagnostics)));
    if (pages.length === 0) {
        const id = allocateFreshId('page', usedIds, docId);
        pages.push({ ID: id, Name: 'Page 1', Order: 0 });
        diagnostics.push({ Code: 'default-page-synthesized', ElementID: id, Message: 'Synthesized default page.' });
    }
    const pageSet = new DiagramIdSet(pages.map((p) => p.ID));
    const fallbackPageId = pages[0]!.ID;

    const layers = sortByOrder(rawLayers.map((l) => repairIncompleteBrowserLayer(CloneDiagramValue(l), diagnostics)));
    for (const layer of layers) {
        if (!pageSet.Has(layer.PageID)) {
            layer.PageID = fallbackPageId;
            diagnostics.push({ Code: 'placement-repaired', ElementID: layer.ID, Message: 'Repaired layer page.' });
        }
    }
    const layersByPage = new DiagramIdMap<DiagramLayer[]>();
    for (const p of pages) layersByPage.Set(p.ID, []);
    for (const l of layers) layersByPage.Get(l.PageID)?.push(l);
    for (const p of pages) {
        if (layersByPage.Get(p.ID)!.length === 0) {
            const id = allocateFreshId('layer', usedIds, docId);
            const synth: DiagramLayer = { ID: id, PageID: p.ID, Name: 'Layer 1', Order: 0, Visible: true, Locked: false };
            layers.push(synth);
            layersByPage.Get(p.ID)!.push(synth);
            diagnostics.push({ Code: 'default-layer-synthesized', ElementID: id, Message: 'Synthesized default layer.' });
        }
    }
    const layerById = indexByDiagramId(layers);
    const repairPlace = (item: { ID: string; PageID?: string; LayerID?: string }): void => {
        const existingLayer = item.LayerID ? layerById.Get(item.LayerID) : undefined;
        const hasValidPage = Boolean(item.PageID && pageSet.Has(item.PageID));
        if (existingLayer && hasValidPage && DiagramIdsEqual(existingLayer.PageID, item.PageID)) return;
        const pageId = hasValidPage ? item.PageID! : existingLayer && pageSet.Has(existingLayer.PageID) ? existingLayer.PageID : fallbackPageId;
        const layer = existingLayer && DiagramIdsEqual(existingLayer.PageID, pageId) ? existingLayer : layersByPage.Get(pageId)![0]!;
        item.PageID = pageId;
        item.LayerID = layer.ID;
        diagnostics.push({ Code: 'placement-repaired', ElementID: item.ID, Message: 'Repaired element placement.' });
    };

    const groups = sortByZ(rawGroups.map((g) => repairIncompleteBrowserGroup(CloneDiagramValue(g), diagnostics)));
    for (const g of groups) repairPlace(g);
    breakGroupCycles(groups, diagnostics);
    const groupById = indexByDiagramId(groups);
    for (const g of groups) {
        if (g.ParentGroupID) {
            const parent = groupById.Get(g.ParentGroupID);
            if (!parent || !DiagramIdsEqual(parent.PageID, g.PageID)) {
                g.ParentGroupID = null;
                diagnostics.push({ Code: 'group-member-lifted', ElementID: g.ID, Message: 'Lifted group from cross-page parent.' });
            }
        }
    }

    const nodes = sortByZ(rawNodes.map((n) => repairIncompleteBrowserNode(CloneDiagramValue(n), diagnostics)));
    const nodeById = new DiagramIdMap<DiagramNode>();
    for (const n of nodes) {
        repairPlace(n);
        if (n.GroupID) {
            const parent = groupById.Get(n.GroupID);
            if (!parent || !DiagramIdsEqual(parent.PageID, n.PageID)) {
                n.GroupID = null;
                diagnostics.push({ Code: 'group-member-lifted', ElementID: n.ID, Message: 'Lifted node from missing group.' });
            }
        }
        if (n.TargetPageID && !pageSet.Has(n.TargetPageID)) {
            delete n.TargetPageID;
            diagnostics.push({ Code: 'placement-repaired', ElementID: n.ID, Message: 'Cleared dangling TargetPageID.' });
        }
        nodeById.Set(n.ID, n);
    }

    const edges: DiagramEdge[] = [];
    for (const e of sortByZ(rawEdges.map((edge) => CloneDiagramValue(edge)))) {
        const src = typeof e.SourceNodeID === 'string' ? nodeById.Get(e.SourceNodeID) : undefined;
        const tgt = typeof e.TargetNodeID === 'string' ? nodeById.Get(e.TargetNodeID) : undefined;
        if (!src || !tgt || !DiagramIdsEqual(src.PageID, tgt.PageID)) {
            diagnostics.push({ Code: 'orphan-edge-suppressed', ElementID: e.ID, Message: 'Suppressed orphan edge.' });
            continue;
        }
        if (!DiagramIdsEqual(e.PageID, src.PageID)) {
            e.PageID = src.PageID;
            e.LayerID = layersByPage.Get(src.PageID!)![0]!.ID;
            diagnostics.push({ Code: 'placement-repaired', ElementID: e.ID, Message: 'Aligned edge page.' });
        } else {
            repairPlace(e);
        }
        edges.push(e);
    }
    const edgeSet = new DiagramIdSet(edges.map((e) => e.ID));
    const annotations = sortByZ(rawAnnotations.map((a) => repairIncompleteBrowserAnnotation(CloneDiagramValue(a), diagnostics)));
    const annSet = new DiagramIdSet(annotations.map((a) => a.ID));
    for (const ann of annotations) {
        repairPlace(ann);
        if (ann.Anchor && !isAnchorValid(ann.Anchor, pageSet, nodeById, edgeSet, groupById, annSet, ann.ID)) {
            delete ann.Anchor;
            diagnostics.push({ Code: 'anchor-detached', ElementID: ann.ID, Message: 'Detached dangling annotation anchor.' });
        }
    }

    const document: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: docId,
        ...(typeof meta['Title'] === 'string' ? { Title: meta['Title'] } : {}),
        ...(typeof meta['Description'] === 'string' ? { Description: meta['Description'] } : {}),
        ...(meta['Direction'] === 'horizontal' || meta['Direction'] === 'vertical' ? { Direction: meta['Direction'] } : {}),
        ...(meta['DefaultRouting'] === 'orthogonal' || meta['DefaultRouting'] === 'curved' || meta['DefaultRouting'] === 'straight'
            ? { DefaultRouting: meta['DefaultRouting'] }
            : {}),
        ...(typeof meta['GridSize'] === 'number' && Number.isFinite(meta['GridSize']) ? { GridSize: meta['GridSize'] } : {}),
        ...(isPlainObject(meta['Theme']) ? { Theme: CloneDiagramValue(meta['Theme']) as unknown as DiagramThemeBinding } : {}),
        ...(meta['Preset'] === 'workflow' || meta['Preset'] === 'lifecycle' || meta['Preset'] === 'sequence' || meta['Preset'] === 'dataflow'
            ? { Preset: meta['Preset'] }
            : {}),
        ...(isPlainObject(meta['SemanticModel']) ? { SemanticModel: CloneDiagramValue(meta['SemanticModel']) as unknown as DiagramSemanticModel } : {}),
        ...(isPlainObject(meta['Metadata']) ? { Metadata: CloneDiagramValue(meta['Metadata']) } : {}),
        Pages: pages,
        Layers: sortByOrder(layers),
        Nodes: nodes,
        Edges: edges,
        Groups: groups,
        ...(annotations.length > 0 ? { Annotations: annotations } : {}),
    };
    return { Document: document, Diagnostics: diagnostics, NeedsCompactionCleanup: diagnostics.length > 0 };
}

export function ReconstructDiagramJsonFromYDoc(doc: Y.Doc): string | null {
    const materialized = MaterializeDiagramFromYDoc(doc);
    return materialized ? ExportDiagramToJson(materialized.Document, false) : null;
}

export interface PopulateDiagramRootsOptions {
    Origin?: string;
    BaselineDocument?: DiagramDocument | string | null;
    PreserveConcurrentAdditions?: boolean;
}

function parseDiagramDocumentInput(input: DiagramDocument | string): DiagramDocument | null {
    try {
        return ImportDiagramFromJson(typeof input === 'string' ? input : ExportDiagramToJson(input, false));
    } catch {
        return null;
    }
}

function syncRecordIntoMap(
    target: Y.Map<unknown>,
    next: Record<string, unknown>,
    baselineRecord?: Record<string, unknown> | null,
    preserveConcurrent = false
): void {
    const nextKeys = new Set<string>();
    for (const [k, v] of Object.entries(next)) {
        if (v === undefined || UNSAFE_KEYS.has(k)) continue;
        nextKeys.add(k);
        if (preserveConcurrent && baselineRecord && valuesEqual(baselineRecord[k], v)) {
            continue;
        }
        if (!valuesEqual(target.get(k), v)) target.set(k, typeof v === 'object' && v !== null ? CloneDiagramValue(v) : v);
    }
    for (const k of Array.from(target.keys())) {
        if (nextKeys.has(k)) continue;
        if (preserveConcurrent && baselineRecord && (!(k in baselineRecord) || baselineRecord[k] === undefined)) {
            continue;
        }
        target.delete(k);
    }
}

function syncCollectionIntoMap<T extends { ID: string }>(
    doc: Y.Doc,
    rootName: string,
    items: readonly T[],
    baselineItems?: readonly T[] | null,
    preserveConcurrent = false
): void {
    const root = doc.getMap<Y.Map<unknown>>(rootName);
    const baselineByKey = new Map<string, Record<string, unknown>>();
    for (const item of baselineItems ?? []) {
        const k = CanonicalDiagramKey(item.ID);
        if (k) baselineByKey.set(k, item as unknown as Record<string, unknown>);
    }
    const nextKeys = new Set<string>();
    for (const item of items) {
        const key = CanonicalDiagramKey(item.ID);
        if (!key) continue;
        nextKeys.add(key);
        const rec = item as unknown as Record<string, unknown>;
        const baselineRec = baselineByKey.get(key) ?? null;
        if (preserveConcurrent && baselineRec && valuesEqual(baselineRec, rec)) {
            continue;
        }
        let child = root.get(key);
        if (!(child instanceof Y.Map)) {
            if (preserveConcurrent && baselineRec) {
                continue;
            }
            child = new Y.Map<unknown>();
            root.set(key, child);
            syncRecordIntoMap(child, rec, null, false);
        } else {
            syncRecordIntoMap(child, rec, baselineRec, preserveConcurrent);
        }
    }
    for (const k of Array.from(root.keys())) {
        if (nextKeys.has(k)) continue;
        if (preserveConcurrent && baselineItems && !baselineByKey.has(k)) continue;
        root.delete(k);
    }
}

function extractMeta(doc: DiagramDocument): Record<string, unknown> {
    const meta: Record<string, unknown> = { SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: doc.ID };
    for (const k of ['Title', 'Description', 'Direction', 'DefaultRouting', 'GridSize', 'Theme', 'Preset', 'SemanticModel', 'Metadata'] as const) {
        if (doc[k] !== undefined) meta[k] = doc[k];
    }
    return meta;
}

/**
 * Writes a validated Diagram document or JSON string into the seven keyed `Y.Map` roots.
 * When `BaselineDocument` is provided (and `PreserveConcurrentAdditions !== false`), writes ONLY
 * the baseline-to-next differences so concurrent remote edits and materialization-suppressed raw
 * rows (such as retained orphan edges) are never overwritten or purged (F-3).
 */
export function PopulateDiagramRootsInYDoc(
    doc: Y.Doc,
    documentOrJson: DiagramDocument | string,
    originOrOptions?: string | PopulateDiagramRootsOptions
): boolean {
    const parsed = parseDiagramDocumentInput(documentOrJson);
    if (!parsed) return false;
    const opts: PopulateDiagramRootsOptions =
        typeof originOrOptions === 'string' ? { Origin: originOrOptions } : (originOrOptions ?? {});
    const baseline = opts.BaselineDocument != null ? parseDiagramDocumentInput(opts.BaselineDocument) : null;
    const preserve = baseline !== null && opts.PreserveConcurrentAdditions !== false;

    const apply = (): void => {
        syncRecordIntoMap(doc.getMap<unknown>('diagramMeta'), extractMeta(parsed), baseline ? extractMeta(baseline) : null, preserve);
        syncCollectionIntoMap(doc, 'pages', parsed.Pages ?? [], baseline ? (baseline.Pages ?? []) : null, preserve);
        syncCollectionIntoMap(doc, 'layers', parsed.Layers ?? [], baseline ? (baseline.Layers ?? []) : null, preserve);
        syncCollectionIntoMap(doc, 'nodes', parsed.Nodes, baseline ? baseline.Nodes : null, preserve);
        syncCollectionIntoMap(doc, 'edges', parsed.Edges, baseline ? baseline.Edges : null, preserve);
        syncCollectionIntoMap(doc, 'groups', parsed.Groups, baseline ? baseline.Groups : null, preserve);
        syncCollectionIntoMap(doc, 'annotations', parsed.Annotations ?? [], baseline ? (baseline.Annotations ?? []) : null, preserve);
    };
    if (opts.Origin !== undefined) doc.transact(apply, opts.Origin);
    else apply();
    return true;
}

interface CapturedDeletedDiagramRow {
    RootName: (typeof DIAGRAM_COLLECTION_ROOT_NAMES)[number];
    Key: string;
    Snapshot: Record<string, unknown>;
}

/**
 * Guards Diagram selective undo against Yjs concurrent-edit-vs-delete field loss (F-2):
 * captures pre-delete plain snapshots of locally deleted rows and replays any missing required
 * fields onto restored child `Y.Map`s during undo without polluting the undo/redo stack.
 */
export function AttachDiagramUndoRowGuard(doc: Y.Doc, undoManager: Y.UndoManager): () => void {
    const liveSnapshots = new Map<string, Map<string, Record<string, unknown>>>();
    const pendingDeleted: CapturedDeletedDiagramRow[] = [];
    const observers: Array<{ root: Y.Map<unknown>; fn: (events: Y.YEvent<Y.AbstractType<unknown>>[], tr: Y.Transaction) => void }> = [];

    const captureRowSnapshot = (child: unknown): Record<string, unknown> | null => {
        if (!(child instanceof Y.Map)) return null;
        return readMapRecord(child);
    };

    for (const rootName of DIAGRAM_COLLECTION_ROOT_NAMES) {
        const root = doc.getMap<unknown>(rootName);
        const rootCache = new Map<string, Record<string, unknown>>();
        root.forEach((child, key) => {
            const snap = captureRowSnapshot(child);
            if (snap) rootCache.set(key, snap);
        });
        liveSnapshots.set(rootName, rootCache);

        const observer = (events: Y.YEvent<Y.AbstractType<unknown>>[], tr: Y.Transaction): void => {
            for (const ev of events) {
                if (ev.target === root && ev instanceof Y.YMapEvent) {
                    ev.changes.keys.forEach((change, key) => {
                        if (change.action === 'delete') {
                            const prevSnap = rootCache.get(key);
                            if (tr.origin === 'local' && prevSnap) {
                                pendingDeleted.push({ RootName: rootName, Key: key, Snapshot: CloneDiagramValue(prevSnap) });
                            }
                            rootCache.delete(key);
                        } else {
                            const nextSnap = captureRowSnapshot(root.get(key));
                            if (nextSnap) rootCache.set(key, nextSnap);
                            else rootCache.delete(key);
                        }
                    });
                } else if (ev.path.length >= 1 && typeof ev.path[0] === 'string') {
                    const key = ev.path[0];
                    const nextSnap = captureRowSnapshot(root.get(key));
                    if (nextSnap) rootCache.set(key, nextSnap);
                }
            }
        };
        root.observeDeep(observer);
        observers.push({ root, fn: observer });
    }

    const onStackItemCaptured = (event: { stackItem: { meta: Map<unknown, unknown> }; type: 'undo' | 'redo' }): void => {
        if (event.type !== 'undo' || pendingDeleted.length === 0) return;
        const existing = (event.stackItem.meta.get(UNDO_DELETED_ROWS_META_KEY) as CapturedDeletedDiagramRow[] | undefined) ?? [];
        const mergedByTarget = new Map<string, CapturedDeletedDiagramRow>();
        for (const item of existing) mergedByTarget.set(`${item.RootName}:${item.Key}`, item);
        for (const item of pendingDeleted) mergedByTarget.set(`${item.RootName}:${item.Key}`, item);
        event.stackItem.meta.set(UNDO_DELETED_ROWS_META_KEY, Array.from(mergedByTarget.values()));
        pendingDeleted.length = 0;
    };

    const onStackCleared = (): void => {
        pendingDeleted.length = 0;
    };

    const onStackItemPopped = (event: { stackItem: { meta: Map<unknown, unknown> }; type: 'undo' | 'redo' }): void => {
        if (event.type !== 'undo') return;
        const savedRows = event.stackItem.meta.get(UNDO_DELETED_ROWS_META_KEY) as CapturedDeletedDiagramRow[] | undefined;
        if (!savedRows || savedRows.length === 0) return;

        const missingFieldsToReplay: Array<{ map: Y.Map<unknown>; field: string; value: unknown }> = [];
        for (const entry of savedRows) {
            const restored = doc.getMap<unknown>(entry.RootName).get(entry.Key);
            if (!(restored instanceof Y.Map)) continue;
            for (const [field, value] of Object.entries(entry.Snapshot)) {
                if (!UNSAFE_KEYS.has(field) && value !== undefined && !restored.has(field)) {
                    missingFieldsToReplay.push({ map: restored, field, value });
                }
            }
        }
        if (missingFieldsToReplay.length > 0) {
            doc.transact(() => {
                for (const item of missingFieldsToReplay) {
                    if (!item.map.has(item.field)) {
                        item.map.set(item.field, typeof item.value === 'object' && item.value !== null ? CloneDiagramValue(item.value) : item.value);
                    }
                }
            }, DIAGRAM_UNDO_REPAIR_ORIGIN);
        }
    };

    undoManager.on('stack-item-added', onStackItemCaptured);
    undoManager.on('stack-item-updated', onStackItemCaptured);
    undoManager.on('stack-cleared', onStackCleared);
    undoManager.on('stack-item-popped', onStackItemPopped);

    return () => {
        undoManager.off('stack-item-added', onStackItemCaptured);
        undoManager.off('stack-item-updated', onStackItemCaptured);
        undoManager.off('stack-cleared', onStackCleared);
        undoManager.off('stack-item-popped', onStackItemPopped);
        for (const { root, fn } of observers) root.unobserveDeep(fn);
        liveSnapshots.clear();
        pendingDeleted.length = 0;
    };
}

export interface DiagramSessionHost {
    readonly ArtifactID: string;
    readonly YDoc: Y.Doc;
    readonly Awareness: {
        getLocalState: () => Record<string, unknown> | null;
        setLocalStateField: (field: string, value: unknown) => void;
    };
    readonly CanMutateDocument: boolean;
    readonly RoomKind: BrowserCollaborationRoomKind;
    StopUndoCapture(): void;
    Undo(): boolean;
    Redo(): boolean;
    CommitDiagramDocument(nextDoc: DiagramDocument, baselineDoc?: DiagramDocument | null): boolean;
}

/**
 * Controlled browser session adapter for native Diagram rooms (§2.4.2, §6.8):
 * one Yjs transaction per gesture, baseline-diffed commits preserving concurrent remote edits
 * and retained orphan rows, pure read-time materialization, <=15 Hz / <=16 KiB Awareness previews,
 * and leak-free room switching/disposal.
 */
export class DiagramSessionController {
    private session: DiagramSessionHost | null = null;
    private lastMaterializedDoc: DiagramDocument | null = null;
    private lastAwarenessSentMs = 0;
    private pendingPreviewTimer: ReturnType<typeof setTimeout> | null = null;
    private pendingPreview: DiagramAwarenessPreview | null = null;
    private disposed = false;

    public constructor(session?: DiagramSessionHost | null) {
        if (session) this.AttachSession(session);
    }

    public get ActiveSession(): DiagramSessionHost | null {
        return this.session;
    }

    public AttachSession(nextSession: DiagramSessionHost | null): void {
        if (this.disposed || this.session === nextSession) return;
        this.clearPendingPreviewTimer();
        if (this.session) {
            try {
                this.session.Awareness.setLocalStateField('diagramPreview', null);
            } catch {
                // Ignore awareness teardown on destroyed session
            }
        }
        this.session = nextSession;
        this.lastMaterializedDoc = null;
        this.lastAwarenessSentMs = 0;
    }

    public ReadMaterialized(): DiagramBrowserMaterializedState | null {
        if (this.disposed || !this.session) return null;
        const materialized = MaterializeDiagramFromYDoc(this.session.YDoc);
        if (materialized) {
            this.lastMaterializedDoc = CloneDiagramValue(materialized.Document);
        }
        return materialized;
    }

    public CommitGesture(nextDoc: DiagramDocument, baselineDoc?: DiagramDocument | null): boolean {
        if (this.disposed || !this.session || !this.session.CanMutateDocument) return false;
        try {
            ImportDiagramFromJson(ExportDiagramToJson(nextDoc, false));
        } catch {
            return false;
        }
        const effectiveBaseline =
            baselineDoc !== undefined
                ? baselineDoc
                : (this.lastMaterializedDoc ?? MaterializeDiagramFromYDoc(this.session.YDoc)?.Document ?? null);
        this.session.StopUndoCapture();
        const committed = this.session.CommitDiagramDocument(nextDoc, effectiveBaseline);
        this.session.StopUndoCapture();
        if (committed) {
            const refreshed = MaterializeDiagramFromYDoc(this.session.YDoc);
            this.lastMaterializedDoc = refreshed ? CloneDiagramValue(refreshed.Document) : CloneDiagramValue(nextDoc);
        }
        return committed;
    }

    public Undo(): boolean {
        return !this.disposed && Boolean(this.session?.Undo());
    }

    public Redo(): boolean {
        return !this.disposed && Boolean(this.session?.Redo());
    }

    public PublishAwarenessPreview(preview: Omit<DiagramAwarenessPreview, 'TimestampMs'>): boolean {
        if (this.disposed || !this.session) return false;
        const payload: DiagramAwarenessPreview = { ...preview, TimestampMs: Date.now() };
        if (new TextEncoder().encode(JSON.stringify(payload)).byteLength > DIAGRAM_AWARENESS_MAX_BYTES) return false;
        const elapsed = Date.now() - this.lastAwarenessSentMs;
        if (elapsed >= DIAGRAM_AWARENESS_MIN_INTERVAL_MS) {
            this.clearPendingPreviewTimer();
            this.applyPreviewNow(payload);
            return true;
        }
        this.pendingPreview = payload;
        if (!this.pendingPreviewTimer) {
            this.pendingPreviewTimer = setTimeout(() => {
                this.pendingPreviewTimer = null;
                const next = this.pendingPreview;
                this.pendingPreview = null;
                if (next && !this.disposed && this.session) this.applyPreviewNow(next);
            }, DIAGRAM_AWARENESS_MIN_INTERVAL_MS - elapsed);
        }
        return true;
    }

    public Dispose(): void {
        if (this.disposed) return;
        this.AttachSession(null);
        this.disposed = true;
    }

    private applyPreviewNow(payload: DiagramAwarenessPreview): void {
        if (!this.session) return;
        this.lastAwarenessSentMs = Date.now();
        this.session.Awareness.setLocalStateField('diagramPreview', payload);
    }

    private clearPendingPreviewTimer(): void {
        if (this.pendingPreviewTimer) {
            clearTimeout(this.pendingPreviewTimer);
            this.pendingPreviewTimer = null;
        }
        this.pendingPreview = null;
    }
}
