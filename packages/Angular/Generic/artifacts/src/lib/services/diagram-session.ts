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
        | 'default-layer-synthesized';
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

    const pages = sortByOrder(rawPages.map((p) => CloneDiagramValue(p)));
    if (pages.length === 0) {
        const id = allocateFreshId('page', usedIds, docId);
        pages.push({ ID: id, Name: 'Page 1', Order: 0 });
        diagnostics.push({ Code: 'default-page-synthesized', ElementID: id, Message: 'Synthesized default page.' });
    }
    const pageSet = new DiagramIdSet(pages.map((p) => p.ID));
    const fallbackPageId = pages[0]!.ID;

    const layers = sortByOrder(rawLayers.map((l) => CloneDiagramValue(l)));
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

    const groups = sortByZ(rawGroups.map((g) => CloneDiagramValue(g)));
    for (const g of groups) repairPlace(g);
    breakGroupCycles(groups, diagnostics);
    const groupById = indexByDiagramId(groups);

    const nodes = sortByZ(rawNodes.map((n) => CloneDiagramValue(n)));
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
        const src = nodeById.Get(e.SourceNodeID);
        const tgt = nodeById.Get(e.TargetNodeID);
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
    const annotations = sortByZ(rawAnnotations.map((a) => CloneDiagramValue(a)));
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

function syncRecordIntoMap(target: Y.Map<unknown>, next: Record<string, unknown>): void {
    const nextKeys = new Set<string>();
    for (const [k, v] of Object.entries(next)) {
        if (v === undefined || UNSAFE_KEYS.has(k)) continue;
        nextKeys.add(k);
        if (!valuesEqual(target.get(k), v)) target.set(k, typeof v === 'object' && v !== null ? CloneDiagramValue(v) : v);
    }
    for (const k of Array.from(target.keys())) if (!nextKeys.has(k)) target.delete(k);
}

function syncCollectionIntoMap<T extends { ID: string }>(doc: Y.Doc, rootName: string, items: readonly T[]): void {
    const root = doc.getMap<Y.Map<unknown>>(rootName);
    const nextKeys = new Set<string>();
    for (const item of items) {
        const key = CanonicalDiagramKey(item.ID);
        if (!key) continue;
        nextKeys.add(key);
        const rec = item as unknown as Record<string, unknown>;
        let child = root.get(key);
        if (!(child instanceof Y.Map)) {
            child = new Y.Map<unknown>();
            root.set(key, child);
        }
        syncRecordIntoMap(child, rec);
    }
    for (const k of Array.from(root.keys())) if (!nextKeys.has(k)) root.delete(k);
}

function extractMeta(doc: DiagramDocument): Record<string, unknown> {
    const meta: Record<string, unknown> = { SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: doc.ID };
    for (const k of ['Title', 'Description', 'Direction', 'DefaultRouting', 'GridSize', 'Theme', 'Preset', 'SemanticModel', 'Metadata'] as const) {
        if (doc[k] !== undefined) meta[k] = doc[k];
    }
    return meta;
}

/** Writes a validated Diagram document or JSON string into the seven keyed `Y.Map` roots. */
export function PopulateDiagramRootsInYDoc(doc: Y.Doc, documentOrJson: DiagramDocument | string, origin?: string): boolean {
    let parsed: DiagramDocument;
    try {
        parsed = ImportDiagramFromJson(typeof documentOrJson === 'string' ? documentOrJson : ExportDiagramToJson(documentOrJson, false));
    } catch {
        return false;
    }
    const apply = (): void => {
        syncRecordIntoMap(doc.getMap<unknown>('diagramMeta'), extractMeta(parsed));
        syncCollectionIntoMap(doc, 'pages', parsed.Pages ?? []);
        syncCollectionIntoMap(doc, 'layers', parsed.Layers ?? []);
        syncCollectionIntoMap(doc, 'nodes', parsed.Nodes);
        syncCollectionIntoMap(doc, 'edges', parsed.Edges);
        syncCollectionIntoMap(doc, 'groups', parsed.Groups);
        syncCollectionIntoMap(doc, 'annotations', parsed.Annotations ?? []);
    };
    if (origin !== undefined) doc.transact(apply, origin);
    else apply();
    return true;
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
    CommitDiagramDocument(nextDoc: DiagramDocument): boolean;
}

/**
 * Controlled browser session adapter for native Diagram rooms (§2.4.2, §6.8):
 * one Yjs transaction per gesture, pure read-time materialization, <=15 Hz / <=16 KiB Awareness previews,
 * and leak-free room switching/disposal.
 */
export class DiagramSessionController {
    private session: DiagramSessionHost | null = null;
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
        this.lastAwarenessSentMs = 0;
    }

    public ReadMaterialized(): DiagramBrowserMaterializedState | null {
        return this.disposed || !this.session ? null : MaterializeDiagramFromYDoc(this.session.YDoc);
    }

    public CommitGesture(nextDoc: DiagramDocument): boolean {
        if (this.disposed || !this.session || !this.session.CanMutateDocument) return false;
        try {
            ImportDiagramFromJson(ExportDiagramToJson(nextDoc, false));
        } catch {
            return false;
        }
        this.session.StopUndoCapture();
        const committed = this.session.CommitDiagramDocument(nextDoc);
        this.session.StopUndoCapture();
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
