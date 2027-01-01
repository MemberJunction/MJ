/**
 * Pure L0 keyed Y.Map Diagram CRDT codec, deterministic read-time repair materializer,
 * atomic operation applicator, lock validator, and selective-undo row guard (§2.4.1–2.4.2).
 *
 * Shared single source of truth imported by both `@memberjunction/server` and
 * `@memberjunction/ng-artifacts`. Zero Angular, zero DOM, zero MJ runtime dependencies.
 */

import * as Y from 'yjs';
import {
    CanonicalDiagramKey,
    CloneDiagramValue,
    DIAGRAM_SCHEMA_VERSION,
    DiagramIdMap,
    DiagramIdSet,
    DiagramIdsEqual,
    ExportDiagramToJson,
    FilterDiagramSemanticModel,
    GetEffectiveNodePorts,
    ImportDiagramFromJson,
    ValidateDiagramDocument,
    type DiagramAnchor,
    type DiagramAnnotation,
    type DiagramCard,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramGroup,
    type DiagramLayer,
    type DiagramNode,
    type DiagramPage,
    type DiagramSemanticModel,
    type DiagramThemeBinding,
} from '@memberjunction/diagram-core';

/** Canonical Yjs top-level map names for native Diagram rooms (§2.4.1). */
export const DIAGRAM_META_MAP = 'diagramMeta';
export const DIAGRAM_PAGES_MAP = 'pages';
export const DIAGRAM_LAYERS_MAP = 'layers';
export const DIAGRAM_NODES_MAP = 'nodes';
export const DIAGRAM_EDGES_MAP = 'edges';
export const DIAGRAM_GROUPS_MAP = 'groups';
export const DIAGRAM_ANNOTATIONS_MAP = 'annotations';

/** Exhaustive list of the seven allowed content roots in a native Diagram Yjs room. */
export const DIAGRAM_CONTENT_ROOT_NAMES = [
    DIAGRAM_META_MAP,
    DIAGRAM_PAGES_MAP,
    DIAGRAM_LAYERS_MAP,
    DIAGRAM_NODES_MAP,
    DIAGRAM_EDGES_MAP,
    DIAGRAM_GROUPS_MAP,
    DIAGRAM_ANNOTATIONS_MAP,
] as const;

export type DiagramContentRootName = (typeof DIAGRAM_CONTENT_ROOT_NAMES)[number];

const DIAGRAM_COLLECTION_ROOT_NAMES = [
    DIAGRAM_PAGES_MAP,
    DIAGRAM_LAYERS_MAP,
    DIAGRAM_NODES_MAP,
    DIAGRAM_EDGES_MAP,
    DIAGRAM_GROUPS_MAP,
    DIAGRAM_ANNOTATIONS_MAP,
] as const;

const MAX_DIAGRAM_CRDT_ELEMENTS = 10_000; // Matches diagram-core native element budget before routing/layout
const DEFAULT_REPAIRED_NODE_WIDTH = 180; // Deterministic fallback width for incomplete Yjs undo node rows
const DEFAULT_REPAIRED_NODE_HEIGHT = 60; // Deterministic fallback height for incomplete Yjs undo node rows
const DEFAULT_REPAIRED_GROUP_WIDTH = 240; // Deterministic fallback width for incomplete Yjs undo group rows
const DEFAULT_REPAIRED_GROUP_HEIGHT = 160; // Deterministic fallback height for incomplete Yjs undo group rows
const DEFAULT_REPAIRED_ANNOTATION_WIDTH = 180; // Deterministic fallback width for incomplete Yjs undo annotation rows
const DEFAULT_REPAIRED_ANNOTATION_HEIGHT = 80; // Deterministic fallback height for incomplete Yjs undo annotation rows
const UNDO_DELETED_ROWS_META_KEY = 'mjDiagramDeletedRows';
const DIAGRAM_UNDO_REPAIR_ORIGIN = 'diagram-undo-repair';
/** Exhaustive list of mutable `diagramMeta` keys accepted by `set-meta` and tracked in target hashes (§2.4.1, §2.6). */
export const DIAGRAM_META_MUTABLE_KEYS = [
    'Title', 'Description', 'Direction', 'DefaultRouting', 'GridSize', 'ShowGrid', 'Theme', 'Preset', 'InitialViewport', 'SemanticModel', 'Metadata',
] as const;

const UNSAFE_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);
const ALLOWED_SET_META_KEYS = new Set<string>(DIAGRAM_META_MUTABLE_KEYS);
const ATOMIC_STRING_FIELDS = new Set<string>([
    'ID', 'Title', 'Description', 'Name', 'Label', 'Subtitle', 'Text', 'StatusMessage', 'Kind', 'Type',
    'Icon', 'AccentColor', 'Color', 'PageID', 'LayerID', 'GroupID', 'ParentGroupID', 'SourceNodeID',
    'SourcePortID', 'SourceSide', 'TargetNodeID', 'TargetPortID', 'TargetSide', 'TargetPageID',
    'LabelDetail', 'Routing', 'LineStyle', 'StartMarker', 'EndMarker', 'SourceCardinality',
    'TargetCardinality', 'BackgroundToken', 'Direction', 'DefaultRouting', 'Preset', 'Status', 'Tone', 'Orientation',
]);

export interface DiagramRepairDiagnostic {
    Code:
        | 'orphan-edge-suppressed'
        | 'port-reference-cleared'
        | 'anchor-detached'
        | 'group-member-lifted'
        | 'group-cycle-broken'
        | 'placement-repaired'
        | 'default-page-synthesized'
        | 'default-layer-synthesized'
        | 'incomplete-row-repaired'
        | 'semantic-model-pruned'
        | 'card-kind-repaired';
    ElementID: string;
    Message: string;
}

export interface RawDiagramCrdtSnapshot {
    Meta: Record<string, unknown>;
    Pages: DiagramPage[];
    Layers: DiagramLayer[];
    Nodes: DiagramNode[];
    Edges: DiagramEdge[];
    Groups: DiagramGroup[];
    Annotations: DiagramAnnotation[];
}

export interface MaterializedDiagramResult {
    Document: DiagramDocument;
    Diagnostics: DiagramRepairDiagnostic[];
    NeedsCompactionCleanup: boolean;
}

export interface DiagramCrdtValidationResult {
    Valid: boolean;
    Errors: string[];
    Materialized?: MaterializedDiagramResult;
}

export interface DiagramContentChangeSummary {
    ChangedIDs: string[];
    RemovedIDs: string[];
    HasChanges: boolean;
}

export interface PopulateDiagramCrdtOptions {
    Origin?: string;
    BaselineDocument?: DiagramDocument | string | null;
    PreserveConcurrentAdditions?: boolean;
}

export type DiagramCrdtOperation =
    | { Kind: 'set-meta'; Changes: Partial<Pick<DiagramDocument, 'Title' | 'Description' | 'Direction' | 'DefaultRouting' | 'GridSize' | 'ShowGrid' | 'Theme' | 'Preset' | 'InitialViewport' | 'SemanticModel' | 'Metadata'>> }
    | { Kind: 'upsert-page'; Page: DiagramPage }
    | { Kind: 'delete-page'; PageID: string }
    | { Kind: 'upsert-layer'; Layer: DiagramLayer }
    | { Kind: 'delete-layer'; LayerID: string }
    | { Kind: 'upsert-node'; Node: DiagramNode }
    | { Kind: 'delete-node'; NodeID: string; CascadeEdges?: boolean }
    | { Kind: 'upsert-edge'; Edge: DiagramEdge }
    | { Kind: 'delete-edge'; EdgeID: string }
    | { Kind: 'upsert-group'; Group: DiagramGroup }
    | { Kind: 'delete-group'; GroupID: string; DeleteMembers?: boolean }
    | { Kind: 'upsert-annotation'; Annotation: DiagramAnnotation }
    | { Kind: 'delete-annotation'; AnnotationID: string };

export interface ApplyDiagramOperationsResult {
    Applied: boolean;
    ErrorMessage?: string;
    ChangedIDs: string[];
    RemovedIDs: string[];
}

export interface DiagramLockCheckResult {
    Allowed: boolean;
    Reason?: string;
}

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Y.AbstractType);
const compareOrdinal = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const cloneAtomic = <T>(v: T): T => (v !== null && typeof v === 'object' ? CloneDiagramValue(v) : v);

function getExistingSharedMap(doc: Y.Doc, name: string): Y.Map<unknown> | null {
    const existing = doc.share.get(name);
    if (!existing) return null;
    if (existing instanceof Y.Map) return existing as Y.Map<unknown>;
    return existing._map.size > 0 ? doc.getMap<unknown>(name) : null;
}

function hasPopulatedAbstractType(shared: ReturnType<Y.Doc['share']['get']>): boolean {
    if (!shared) return false;
    if (shared instanceof Y.Text || shared instanceof Y.Array) return shared.length > 0;
    if (shared instanceof Y.Map) return shared.size > 0;
    for (const item of shared._map.values()) {
        if (!item.deleted) return true;
    }
    for (let cursor = shared._start; cursor; cursor = cursor.right) {
        if (!cursor.deleted) return true;
    }
    return false;
}

/** Returns `true` when `doc` carries populated Diagram CRDT roots without creating empty handles (§2.4.1). */
export function HasDiagramCrdtContent(doc: Y.Doc): boolean {
    return DIAGRAM_CONTENT_ROOT_NAMES.some((rootName) => {
        const shared = doc.share.get(rootName);
        return Boolean(shared && hasPopulatedAbstractType(shared));
    });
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

/** Deterministic key-sorted JSON serializer for canonical value comparison. */
export function CanonicalDiagramJsonStringify(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(CanonicalDiagramJsonStringify).join(',') + ']';
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort(compareOrdinal);
    return '{' + keys.map((k) => `${JSON.stringify(k)}:${CanonicalDiagramJsonStringify(obj[k])}`).join(',') + '}';
}

function valuesCanonicallyEqual(left: unknown, right: unknown): boolean {
    if (left === right) return true;
    if (typeof left !== typeof right || left === null || right === null) return false;
    return CanonicalDiagramJsonStringify(left) === CanonicalDiagramJsonStringify(right);
}

function syncRecordIntoYMap(
    targetMap: Y.Map<unknown>,
    nextRecord: Record<string, unknown>,
    baselineRecord?: Record<string, unknown> | null,
    preserveConcurrent = false
): boolean {
    let changed = false;
    const nextKeys = new Set<string>();
    for (const [key, rawValue] of Object.entries(nextRecord)) {
        if (rawValue === undefined || UNSAFE_KEYS.has(key)) continue;
        nextKeys.add(key);
        if (preserveConcurrent && baselineRecord && valuesCanonicallyEqual(baselineRecord[key], rawValue)) {
            continue;
        }
        if (!valuesCanonicallyEqual(targetMap.get(key), rawValue)) {
            targetMap.set(key, cloneAtomic(rawValue));
            changed = true;
        }
    }
    for (const existingKey of Array.from(targetMap.keys())) {
        if (nextKeys.has(existingKey)) continue;
        if (preserveConcurrent && baselineRecord && (!(existingKey in baselineRecord) || baselineRecord[existingKey] === undefined)) {
            continue;
        }
        targetMap.delete(existingKey);
        changed = true;
    }
    return changed;
}

function syncCollectionMap<TItem extends { ID: string }>(
    doc: Y.Doc,
    rootName: DiagramContentRootName,
    items: readonly TItem[],
    baselineItems?: readonly TItem[] | null,
    preserveConcurrent = false
): boolean {
    const rootMap = doc.getMap<Y.Map<unknown>>(rootName);
    let changed = false;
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
        const record = item as unknown as Record<string, unknown>;
        const baselineRecord = baselineByKey.get(key) ?? null;
        if (preserveConcurrent && baselineRecord && valuesCanonicallyEqual(baselineRecord, record)) {
            continue;
        }
        let childMap = rootMap.get(key);
        if (!(childMap instanceof Y.Map)) {
            if (preserveConcurrent && baselineRecord) {
                continue;
            }
            childMap = new Y.Map<unknown>();
            rootMap.set(key, childMap);
            syncRecordIntoYMap(childMap, record, null, false);
            changed = true;
        } else if (syncRecordIntoYMap(childMap, record, baselineRecord, preserveConcurrent)) {
            changed = true;
        }
    }
    for (const existingKey of Array.from(rootMap.keys())) {
        if (nextKeys.has(existingKey)) continue;
        if (preserveConcurrent && baselineItems && !baselineByKey.has(existingKey)) continue;
        rootMap.delete(existingKey);
        changed = true;
    }
    return changed;
}

/** Extracts the canonical `diagramMeta` key/value record from a DiagramDocument (single source of truth for codec & target hashing). */
export function ExtractDiagramMetaRecord(doc: DiagramDocument): Record<string, unknown> {
    const meta: Record<string, unknown> = { SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: doc.ID };
    for (const k of DIAGRAM_META_MUTABLE_KEYS) {
        if (doc[k] !== undefined) meta[k] = doc[k];
    }
    return meta;
}

function parseDiagramInput(input: DiagramDocument | string): DiagramDocument | null {
    try {
        return ImportDiagramFromJson(typeof input === 'string' ? input : ExportDiagramToJson(input, false));
    } catch {
        return null;
    }
}

/**
 * Populates or reconciles the seven keyed Diagram `Y.Map` roots in `doc` without touching
 * `Y.Text('content')`. When `BaselineDocument` is supplied and `PreserveConcurrentAdditions !== false`,
 * writes ONLY baseline-to-next differences so concurrent remote edits and materialization-suppressed
 * raw rows (such as retained orphan edges) are preserved (§2.4.1–2.4.2).
 */
export function PopulateDiagramCrdt(
    doc: Y.Doc,
    documentOrJson: DiagramDocument | string,
    options?: PopulateDiagramCrdtOptions
): boolean {
    const parsed = parseDiagramInput(documentOrJson);
    if (!parsed) return false;
    const baseline = options?.BaselineDocument != null ? parseDiagramInput(options.BaselineDocument) : null;
    const preserve = baseline !== null && options?.PreserveConcurrentAdditions !== false;
    const apply = (): void => {
        syncRecordIntoYMap(doc.getMap<unknown>(DIAGRAM_META_MAP), ExtractDiagramMetaRecord(parsed), baseline ? ExtractDiagramMetaRecord(baseline) : null, preserve);
        syncCollectionMap(doc, DIAGRAM_PAGES_MAP, parsed.Pages ?? [], baseline ? (baseline.Pages ?? []) : null, preserve);
        syncCollectionMap(doc, DIAGRAM_LAYERS_MAP, parsed.Layers ?? [], baseline ? (baseline.Layers ?? []) : null, preserve);
        syncCollectionMap(doc, DIAGRAM_NODES_MAP, parsed.Nodes, baseline ? baseline.Nodes : null, preserve);
        syncCollectionMap(doc, DIAGRAM_EDGES_MAP, parsed.Edges, baseline ? baseline.Edges : null, preserve);
        syncCollectionMap(doc, DIAGRAM_GROUPS_MAP, parsed.Groups, baseline ? baseline.Groups : null, preserve);
        syncCollectionMap(doc, DIAGRAM_ANNOTATIONS_MAP, parsed.Annotations ?? [], baseline ? (baseline.Annotations ?? []) : null, preserve);
    };
    if (options?.Origin !== undefined) doc.transact(apply, options.Origin);
    else apply();
    return true;
}

function readPlainRecordFromYMap(map: Y.Map<unknown>, path: string, errors: string[]): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    map.forEach((value, key) => {
        if (UNSAFE_KEYS.has(key)) {
            errors.push(`${path}.${key}: unsafe object key.`);
            return;
        }
        if (value instanceof Y.AbstractType) {
            errors.push(`${path}.${key}: nested Yjs shared type is forbidden (values and labels must be atomic).`);
            return;
        }
        if (ATOMIC_STRING_FIELDS.has(key) && value !== null && value !== undefined && typeof value !== 'string') {
            errors.push(`${path}.${key}: expected atomic string.`);
        }
        result[key] = cloneAtomic(value);
    });
    return result;
}

function readCollectionFromYDoc<TItem extends { ID: string }>(doc: Y.Doc, rootName: DiagramContentRootName, errors: string[]): TItem[] {
    const root = getExistingSharedMap(doc, rootName);
    if (!root) return [];
    const items: TItem[] = [];
    root.forEach((child, mapKey) => {
        const entryPath = `${rootName}[${mapKey}]`;
        if (UNSAFE_KEYS.has(mapKey) || !(child instanceof Y.Map)) {
            errors.push(`${entryPath}: expected safe child Y.Map entry.`);
            return;
        }
        const record = readPlainRecordFromYMap(child, entryPath, errors);
        if (typeof record['ID'] !== 'string' || !record['ID'].trim() || CanonicalDiagramKey(record['ID']) !== mapKey) {
            errors.push(`${entryPath}: missing or mismatched canonical element ID.`);
            return;
        }
        items.push(record as unknown as TItem);
    });
    return items;
}

/** Pure read of the seven Diagram `Y.Map` roots without mutating `doc` or instantiating missing handles (§2.4.1–2.4.2). */
export function ReadRawDiagramFromCrdt(doc: Y.Doc): { Found: boolean; Raw: RawDiagramCrdtSnapshot | null; Errors: string[] } {
    if (!HasDiagramCrdtContent(doc)) return { Found: false, Raw: null, Errors: [] };
    const errors: string[] = [];
    const metaMap = getExistingSharedMap(doc, DIAGRAM_META_MAP);
    const meta = metaMap ? readPlainRecordFromYMap(metaMap, DIAGRAM_META_MAP, errors) : {};
    if (typeof meta['ID'] !== 'string' || !meta['ID'].trim()) errors.push('diagramMeta.ID: required non-empty diagram identifier.');
    if (meta['SchemaVersion'] !== undefined && meta['SchemaVersion'] !== DIAGRAM_SCHEMA_VERSION) {
        errors.push(`diagramMeta.SchemaVersion: unsupported schema version '${String(meta['SchemaVersion'])}'.`);
    }
    if (meta['ShowGrid'] !== undefined && typeof meta['ShowGrid'] !== 'boolean') {
        errors.push('diagramMeta.ShowGrid: expected boolean.');
    }
    const raw: RawDiagramCrdtSnapshot = {
        Meta: meta,
        Pages: readCollectionFromYDoc<DiagramPage>(doc, DIAGRAM_PAGES_MAP, errors),
        Layers: readCollectionFromYDoc<DiagramLayer>(doc, DIAGRAM_LAYERS_MAP, errors),
        Nodes: readCollectionFromYDoc<DiagramNode>(doc, DIAGRAM_NODES_MAP, errors),
        Edges: readCollectionFromYDoc<DiagramEdge>(doc, DIAGRAM_EDGES_MAP, errors),
        Groups: readCollectionFromYDoc<DiagramGroup>(doc, DIAGRAM_GROUPS_MAP, errors),
        Annotations: readCollectionFromYDoc<DiagramAnnotation>(doc, DIAGRAM_ANNOTATIONS_MAP, errors),
    };
    const total = raw.Pages.length + raw.Layers.length + raw.Nodes.length + raw.Edges.length + raw.Groups.length + raw.Annotations.length;
    if (total > MAX_DIAGRAM_CRDT_ELEMENTS) errors.push(`Diagram exceeds maximum element budget (${MAX_DIAGRAM_CRDT_ELEMENTS}).`);
    return { Found: true, Raw: raw, Errors: errors };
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

function breakGroupCyclesDeterministically(groups: DiagramGroup[], diagnostics: DiagramRepairDiagnostic[]): void {
    const byKey = new Map<string, DiagramGroup>(groups.map((g) => [CanonicalDiagramKey(g.ID), g]));
    for (const g of groups) {
        if (g.ParentGroupID && !byKey.has(CanonicalDiagramKey(g.ParentGroupID))) {
            diagnostics.push({ Code: 'group-member-lifted', ElementID: g.ID, Message: `Lifted group '${g.ID}' from missing parent '${g.ParentGroupID}'.` });
            g.ParentGroupID = null;
        }
    }
    const sortedKeys = Array.from(byKey.keys()).sort(compareOrdinal);
    let foundCycle = true;
    while (foundCycle) {
        foundCycle = false;
        for (const startKey of sortedKeys) {
            const path: string[] = [];
            const seen = new Map<string, number>();
            for (let cursor: string | null = startKey; cursor; ) {
                const idx = seen.get(cursor);
                if (idx !== undefined) {
                    const greatest = path.slice(idx).reduce((best, k) => (compareOrdinal(k, best) > 0 ? k : best));
                    const victim = byKey.get(greatest)!;
                    diagnostics.push({ Code: 'group-cycle-broken', ElementID: victim.ID, Message: `Broke group parent cycle at greatest canonical key '${greatest}'.` });
                    victim.ParentGroupID = null;
                    foundCycle = true;
                    break;
                }
                seen.set(cursor, path.length);
                path.push(cursor);
                const parentId: string | null | undefined = byKey.get(cursor)?.ParentGroupID;
                cursor = parentId ? CanonicalDiagramKey(parentId) : null;
            }
            if (foundCycle) break;
        }
    }
}

const VALID_ANCHOR_KINDS = new Set<string>(['canvas', 'node', 'edge', 'group', 'annotation']);

function isAnchorResolvable(
    anchor: DiagramAnchor,
    annotationPageId: string | undefined,
    pageSet: DiagramIdSet,
    nodeById: DiagramIdMap<DiagramNode>,
    edgeById: DiagramIdMap<DiagramEdge>,
    groupById: DiagramIdMap<DiagramGroup>,
    annotationById: DiagramIdMap<DiagramAnnotation>,
    selfId: string
): boolean {
    // Leave malformed anchor objects/kinds untouched so ValidateDiagramDocument rejects them cleanly.
    if (!isPlainRecord(anchor) || typeof anchor.Kind !== 'string' || !VALID_ANCHOR_KINDS.has(anchor.Kind)) {
        return true;
    }
    if (!annotationPageId || typeof anchor.PageID !== 'string' || !pageSet.Has(anchor.PageID)) return false;
    if (!DiagramIdsEqual(anchor.PageID, annotationPageId)) return false;
    if (anchor.Kind === 'canvas') {
        return Boolean(anchor.Point && Number.isFinite(anchor.Point.X) && Number.isFinite(anchor.Point.Y));
    }
    let targetPageId: string | undefined;
    if (anchor.Kind === 'node') targetPageId = nodeById.Get(anchor.ElementID)?.PageID;
    else if (anchor.Kind === 'edge') targetPageId = edgeById.Get(anchor.ElementID)?.PageID;
    else if (anchor.Kind === 'group') targetPageId = groupById.Get(anchor.ElementID)?.PageID;
    else {
        if (DiagramIdsEqual(anchor.ElementID, selfId)) return false;
        targetPageId = annotationById.Get(anchor.ElementID)?.PageID;
    }
    return Boolean(targetPageId && DiagramIdsEqual(targetPageId, annotationPageId));
}

function liftMismatchedGroupParents(
    groups: DiagramGroup[],
    groupById: DiagramIdMap<DiagramGroup>,
    diagnostics: DiagramRepairDiagnostic[]
): void {
    const canonicalGroups = [...groups].sort((a, b) => compareOrdinal(CanonicalDiagramKey(a.ID), CanonicalDiagramKey(b.ID)));
    for (const g of canonicalGroups) {
        if (!g.ParentGroupID) continue;
        const parent = groupById.Get(g.ParentGroupID);
        if (!parent) {
            diagnostics.push({ Code: 'group-member-lifted', ElementID: g.ID, Message: `Lifted group '${g.ID}' from missing parent '${g.ParentGroupID}'.` });
            g.ParentGroupID = null;
        } else if (!DiagramIdsEqual(parent.PageID, g.PageID) || !DiagramIdsEqual(parent.LayerID, g.LayerID)) {
            diagnostics.push({ Code: 'group-member-lifted', ElementID: g.ID, Message: `Lifted group '${g.ID}' from parent '${g.ParentGroupID}' on a different page or layer.` });
            g.ParentGroupID = null;
        }
    }
}

function buildEffectiveNodePortIndex(nodes: readonly DiagramNode[]): DiagramIdMap<DiagramIdSet> {
    const portIndex = new DiagramIdMap<DiagramIdSet>();
    for (const n of nodes) {
        const portSet = new DiagramIdSet();
        if (Array.isArray(n.Ports)) {
            for (const port of GetEffectiveNodePorts(n)) {
                if (port && typeof port.ID === 'string' && port.ID.trim()) {
                    portSet.Add(port.ID);
                }
            }
        }
        portIndex.Set(n.ID, portSet);
    }
    return portIndex;
}

function repairEdgePortReference(
    edge: DiagramEdge,
    field: 'SourcePortID' | 'TargetPortID',
    validPorts: DiagramIdSet | undefined,
    diagnostics: DiagramRepairDiagnostic[]
): void {
    const portId = edge[field];
    if (typeof portId !== 'string') return;
    const trimmed = portId.trim();
    if (!trimmed || UNSAFE_KEYS.has(trimmed)) return;
    if (!validPorts?.Has(portId)) {
        diagnostics.push({
            Code: 'port-reference-cleared',
            ElementID: edge.ID,
            Message: `Cleared ${field} '${portId}' on edge '${edge.ID}' absent from endpoint effective ports.`,
        });
        delete edge[field];
    }
}

function indexByDiagramId<T extends { ID: string }>(items: readonly T[]): DiagramIdMap<T> {
    const map = new DiagramIdMap<T>();
    for (const item of items) map.Set(item.ID, item);
    return map;
}

function recordIncompleteRepair(diagnostics: DiagramRepairDiagnostic[], elementId: string, field: string): void {
    diagnostics.push({
        Code: 'incomplete-row-repaired',
        ElementID: elementId,
        Message: `Filled missing '${field}' on '${elementId}' with deterministic read-time fallback.`,
    });
}

function repairIncompletePageRow(page: DiagramPage, diagnostics: DiagramRepairDiagnostic[]): DiagramPage {
    const rec = page as unknown as Record<string, unknown>;
    if (rec['Name'] === undefined) { rec['Name'] = 'Page'; recordIncompleteRepair(diagnostics, page.ID, 'Name'); }
    if (rec['Order'] === undefined) { rec['Order'] = 0; recordIncompleteRepair(diagnostics, page.ID, 'Order'); }
    return page;
}

function repairIncompleteLayerRow(layer: DiagramLayer, diagnostics: DiagramRepairDiagnostic[]): DiagramLayer {
    const rec = layer as unknown as Record<string, unknown>;
    if (rec['Name'] === undefined) { rec['Name'] = 'Layer'; recordIncompleteRepair(diagnostics, layer.ID, 'Name'); }
    if (rec['Order'] === undefined) { rec['Order'] = 0; recordIncompleteRepair(diagnostics, layer.ID, 'Order'); }
    if (rec['Visible'] === undefined) { rec['Visible'] = true; recordIncompleteRepair(diagnostics, layer.ID, 'Visible'); }
    if (rec['Locked'] === undefined) { rec['Locked'] = false; recordIncompleteRepair(diagnostics, layer.ID, 'Locked'); }
    return layer;
}

function repairIncompleteGroupRow(group: DiagramGroup, diagnostics: DiagramRepairDiagnostic[]): DiagramGroup {
    const rec = group as unknown as Record<string, unknown>;
    if (rec['Kind'] === undefined) { rec['Kind'] = 'group'; recordIncompleteRepair(diagnostics, group.ID, 'Kind'); }
    if (rec['Label'] === undefined) { rec['Label'] = ''; recordIncompleteRepair(diagnostics, group.ID, 'Label'); }
    if (rec['Position'] === undefined) { rec['Position'] = { X: 0, Y: 0 }; recordIncompleteRepair(diagnostics, group.ID, 'Position'); }
    if (rec['Size'] === undefined) {
        rec['Size'] = { Width: DEFAULT_REPAIRED_GROUP_WIDTH, Height: DEFAULT_REPAIRED_GROUP_HEIGHT };
        recordIncompleteRepair(diagnostics, group.ID, 'Size');
    }
    return group;
}

function repairIncompleteNodeRow(node: DiagramNode, diagnostics: DiagramRepairDiagnostic[]): DiagramNode {
    const rec = node as unknown as Record<string, unknown>;
    if (rec['Kind'] === undefined) { rec['Kind'] = 'process'; recordIncompleteRepair(diagnostics, node.ID, 'Kind'); }
    if (rec['Label'] === undefined) { rec['Label'] = ''; recordIncompleteRepair(diagnostics, node.ID, 'Label'); }
    if (rec['Position'] === undefined) { rec['Position'] = { X: 0, Y: 0 }; recordIncompleteRepair(diagnostics, node.ID, 'Position'); }
    if (rec['Size'] === undefined) {
        rec['Size'] = { Width: DEFAULT_REPAIRED_NODE_WIDTH, Height: DEFAULT_REPAIRED_NODE_HEIGHT };
        recordIncompleteRepair(diagnostics, node.ID, 'Size');
    }
    if (rec['Ports'] === undefined) { rec['Ports'] = []; recordIncompleteRepair(diagnostics, node.ID, 'Ports'); }
    return node;
}

function repairNodePageReference(
    node: DiagramNode,
    pageSet: DiagramIdSet,
    diagnostics: DiagramRepairDiagnostic[]
): void {
    const rawTarget = node.TargetPageID;
    if (rawTarget !== undefined) {
        if (typeof rawTarget !== 'string') return;
        const trimmed = rawTarget.trim();
        if (!trimmed || UNSAFE_KEYS.has(trimmed)) return;
    }
    if (node.Kind === 'page-reference') {
        if (!rawTarget || !pageSet.Has(rawTarget) || DiagramIdsEqual(rawTarget, node.PageID)) {
            const reason = !rawTarget
                ? `Downgraded page-reference '${node.ID}' to 'process' because TargetPageID was missing.`
                : !pageSet.Has(rawTarget)
                    ? `Downgraded page-reference '${node.ID}' to 'process' because target page '${rawTarget}' was deleted.`
                    : `Downgraded page-reference '${node.ID}' to 'process' because TargetPageID '${rawTarget}' matches its own page.`;
            node.Kind = 'process';
            delete node.TargetPageID;
            diagnostics.push({ Code: 'placement-repaired', ElementID: node.ID, Message: reason });
        }
        return;
    }
    if (rawTarget !== undefined) {
        delete node.TargetPageID;
        diagnostics.push({
            Code: 'placement-repaired',
            ElementID: node.ID,
            Message: `Removed stray TargetPageID '${rawTarget}' from non-page-reference node '${node.ID}'.`,
        });
    }
}

function repairSemanticModelForMaterialized(
    rawSemantic: unknown,
    docId: string,
    nodeById: DiagramIdMap<DiagramNode>,
    edgeById: DiagramIdMap<DiagramEdge>,
    groupById: DiagramIdMap<DiagramGroup>,
    annById: DiagramIdMap<DiagramAnnotation>,
    diagnostics: DiagramRepairDiagnostic[]
): DiagramSemanticModel | undefined {
    if (!isPlainRecord(rawSemantic)) return undefined;
    const rawClone = CloneDiagramValue(rawSemantic) as unknown as DiagramSemanticModel;
    const pruned = FilterDiagramSemanticModel(
        rawClone,
        {
            Nodes: (id) => nodeById.Has(id),
            Edges: (id) => edgeById.Has(id),
            Groups: (id) => groupById.Has(id),
            Annotations: (id) => annById.Has(id),
        },
        'delete'
    );
    if (pruned && CanonicalDiagramJsonStringify(pruned) !== CanonicalDiagramJsonStringify(rawClone)) {
        diagnostics.push({
            Code: 'semantic-model-pruned',
            ElementID: docId,
            Message: `Pruned dangling, non-composite, or cyclic semantic model references for '${docId}'.`,
        });
    }
    return pruned;
}

function repairIncompleteAnnotationRow(ann: DiagramAnnotation, diagnostics: DiagramRepairDiagnostic[]): DiagramAnnotation {
    const rec = ann as unknown as Record<string, unknown>;
    if (rec['Kind'] === undefined) { rec['Kind'] = 'sticky'; recordIncompleteRepair(diagnostics, ann.ID, 'Kind'); }
    if (rec['Text'] === undefined) { rec['Text'] = ''; recordIncompleteRepair(diagnostics, ann.ID, 'Text'); }
    if (rec['Position'] === undefined) { rec['Position'] = { X: 0, Y: 0 }; recordIncompleteRepair(diagnostics, ann.ID, 'Position'); }
    if (rec['Size'] === undefined) {
        rec['Size'] = { Width: DEFAULT_REPAIRED_ANNOTATION_WIDTH, Height: DEFAULT_REPAIRED_ANNOTATION_HEIGHT };
        recordIncompleteRepair(diagnostics, ann.ID, 'Size');
    }
    return ann;
}

/** Pure, deterministic read-time materializer for concurrent Diagram CRDT state (§2.4.2). Never mutates `doc`. */
export function MaterializeDiagram(raw: RawDiagramCrdtSnapshot): MaterializedDiagramResult {
    const diagnostics: DiagramRepairDiagnostic[] = [];
    const docId = typeof raw.Meta['ID'] === 'string' && raw.Meta['ID'].trim() ? raw.Meta['ID'].trim() : 'diagram';
    const usedIds = new DiagramIdSet([
        ...raw.Pages.map((p) => p.ID), ...raw.Layers.map((l) => l.ID), ...raw.Groups.map((g) => g.ID),
        ...raw.Nodes.map((n) => n.ID), ...raw.Edges.map((e) => e.ID), ...raw.Annotations.map((a) => a.ID),
    ]);

    const pages = sortByOrder(raw.Pages.map((p) => repairIncompletePageRow(CloneDiagramValue(p), diagnostics)));
    if (pages.length === 0) {
        const id = allocateFreshId('page', usedIds, docId);
        pages.push({ ID: id, Name: 'Page 1', Order: 0 });
        diagnostics.push({ Code: 'default-page-synthesized', ElementID: id, Message: 'Synthesized deterministic default page.' });
    }
    const pageSet = new DiagramIdSet(pages.map((p) => p.ID));
    const fallbackPageId = pages[0]!.ID;

    const layers = sortByOrder(raw.Layers.map((l) => repairIncompleteLayerRow(CloneDiagramValue(l), diagnostics)));
    for (const layer of layers) {
        if (!pageSet.Has(layer.PageID)) {
            diagnostics.push({ Code: 'placement-repaired', ElementID: layer.ID, Message: `Moved layer '${layer.ID}' to '${fallbackPageId}'.` });
            layer.PageID = fallbackPageId;
        }
    }
    const layersByPage = new DiagramIdMap<DiagramLayer[]>();
    for (const p of pages) layersByPage.Set(p.ID, []);
    for (const l of layers) layersByPage.Get(l.PageID)?.push(l);
    for (const p of pages) {
        const list = layersByPage.Get(p.ID)!;
        if (list.length === 0) {
            const id = allocateFreshId('layer', usedIds, docId);
            const synth: DiagramLayer = { ID: id, PageID: p.ID, Name: 'Layer 1', Order: 0, Visible: true, Locked: false };
            layers.push(synth);
            list.push(synth);
            diagnostics.push({ Code: 'default-layer-synthesized', ElementID: id, Message: `Synthesized default layer for '${p.ID}'.` });
        }
    }
    const layerById = indexByDiagramId(layers);
    const repairPlace = (item: { ID: string; PageID?: string; LayerID?: string }): void => {
        const existingLayer = item.LayerID ? layerById.Get(item.LayerID) : undefined;
        const hasValidPage = Boolean(item.PageID && pageSet.Has(item.PageID));
        if (existingLayer && hasValidPage && DiagramIdsEqual(existingLayer.PageID, item.PageID)) return;
        const pageId = hasValidPage ? item.PageID! : existingLayer && pageSet.Has(existingLayer.PageID) ? existingLayer.PageID : fallbackPageId;
        const targetLayer = existingLayer && DiagramIdsEqual(existingLayer.PageID, pageId) ? existingLayer : layersByPage.Get(pageId)![0]!;
        diagnostics.push({ Code: 'placement-repaired', ElementID: item.ID, Message: `Re-homed '${item.ID}' to '${pageId}'/'${targetLayer.ID}'.` });
        item.PageID = pageId;
        item.LayerID = targetLayer.ID;
    };

    const groups = sortByZ(raw.Groups.map((g) => repairIncompleteGroupRow(CloneDiagramValue(g), diagnostics)));
    for (const g of groups) repairPlace(g);
    const groupById = indexByDiagramId(groups);
    liftMismatchedGroupParents(groups, groupById, diagnostics);
    breakGroupCyclesDeterministically(groups, diagnostics);

    const nodes = sortByZ(raw.Nodes.map((n) => repairIncompleteNodeRow(CloneDiagramValue(n), diagnostics)));
    const nodeById = new DiagramIdMap<DiagramNode>();
    for (const n of nodes) {
        repairPlace(n);
        if (n.GroupID) {
            const owner = groupById.Get(n.GroupID);
            if (!owner || !DiagramIdsEqual(owner.PageID, n.PageID) || !DiagramIdsEqual(owner.LayerID, n.LayerID)) {
                diagnostics.push({
                    Code: 'group-member-lifted',
                    ElementID: n.ID,
                    Message: !owner
                        ? `Lifted node '${n.ID}' from missing group '${n.GroupID}'.`
                        : `Lifted node '${n.ID}' from group '${n.GroupID}' on a different page or layer.`,
                });
                n.GroupID = null;
            }
        }
        repairNodePageReference(n, pageSet, diagnostics);
        if (n.Kind === 'card' && !n.Card) {
            diagnostics.push({
                Code: 'card-kind-repaired',
                ElementID: n.ID,
                Message: `Downgraded card node '${n.ID}' to 'process' because Card payload was removed.`,
            });
            n.Kind = 'process';
        }
        nodeById.Set(n.ID, n);
    }
    const nodeEffectivePorts = buildEffectiveNodePortIndex(nodes);

    const edges: DiagramEdge[] = [];
    for (const e of sortByZ(raw.Edges.map((edge) => CloneDiagramValue(edge)))) {
        const src = typeof e.SourceNodeID === 'string' ? nodeById.Get(e.SourceNodeID) : undefined;
        const tgt = typeof e.TargetNodeID === 'string' ? nodeById.Get(e.TargetNodeID) : undefined;
        if (!src || !tgt || !DiagramIdsEqual(src.PageID, tgt.PageID)) {
            diagnostics.push({ Code: 'orphan-edge-suppressed', ElementID: e.ID, Message: `Suppressed orphan edge '${e.ID}'.` });
            continue;
        }
        if (!DiagramIdsEqual(e.PageID, src.PageID)) {
            e.PageID = src.PageID;
            e.LayerID = layersByPage.Get(src.PageID!)![0]!.ID;
            diagnostics.push({ Code: 'placement-repaired', ElementID: e.ID, Message: `Aligned edge '${e.ID}' to endpoints' page.` });
        } else {
            repairPlace(e);
        }
        repairEdgePortReference(e, 'SourcePortID', nodeEffectivePorts.Get(src.ID), diagnostics);
        repairEdgePortReference(e, 'TargetPortID', nodeEffectivePorts.Get(tgt.ID), diagnostics);
        edges.push(e);
    }
    const edgeById = indexByDiagramId(edges);
    const annotations = sortByZ(raw.Annotations.map((a) => repairIncompleteAnnotationRow(CloneDiagramValue(a), diagnostics)));
    for (const ann of annotations) repairPlace(ann);
    const annById = indexByDiagramId(annotations);
    for (const ann of annotations) {
        if (ann.Anchor && !isAnchorResolvable(ann.Anchor, ann.PageID, pageSet, nodeById, edgeById, groupById, annById, ann.ID)) {
            diagnostics.push({ Code: 'anchor-detached', ElementID: ann.ID, Message: `Detached dangling or cross-page anchor on '${ann.ID}'.` });
            delete ann.Anchor;
        }
        if (ann.Kind !== 'callout' && ann.Card !== undefined) {
            diagnostics.push({
                Code: 'card-kind-repaired',
                ElementID: ann.ID,
                Message: `Dropped Card payload from '${ann.Kind}' annotation '${ann.ID}' (Card is only valid on callout annotations).`,
            });
            delete ann.Card;
        }
    }

    const semanticModel = repairSemanticModelForMaterialized(
        raw.Meta['SemanticModel'],
        docId,
        nodeById,
        edgeById,
        groupById,
        annById,
        diagnostics
    );

    const parsedInitialViewport = parseValidInitialViewport(raw.Meta['InitialViewport']);
    const doc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: docId,
        ...(typeof raw.Meta['Title'] === 'string' ? { Title: raw.Meta['Title'] } : {}),
        ...(typeof raw.Meta['Description'] === 'string' ? { Description: raw.Meta['Description'] } : {}),
        ...(raw.Meta['Direction'] === 'horizontal' || raw.Meta['Direction'] === 'vertical' ? { Direction: raw.Meta['Direction'] } : {}),
        ...(raw.Meta['DefaultRouting'] === 'orthogonal' || raw.Meta['DefaultRouting'] === 'curved' || raw.Meta['DefaultRouting'] === 'straight'
            ? { DefaultRouting: raw.Meta['DefaultRouting'] }
            : {}),
        ...(typeof raw.Meta['GridSize'] === 'number' && Number.isFinite(raw.Meta['GridSize']) ? { GridSize: raw.Meta['GridSize'] } : {}),
        ...(typeof raw.Meta['ShowGrid'] === 'boolean' ? { ShowGrid: raw.Meta['ShowGrid'] } : {}),
        ...(isPlainRecord(raw.Meta['Theme']) ? { Theme: CloneDiagramValue(raw.Meta['Theme']) as unknown as DiagramThemeBinding } : {}),
        ...(raw.Meta['Preset'] === 'workflow' || raw.Meta['Preset'] === 'lifecycle' || raw.Meta['Preset'] === 'sequence' || raw.Meta['Preset'] === 'dataflow' || raw.Meta['Preset'] === 'erd'
            ? { Preset: raw.Meta['Preset'] }
            : {}),
        ...(parsedInitialViewport ? { InitialViewport: parsedInitialViewport } : {}),
        ...(semanticModel ? { SemanticModel: semanticModel } : {}),
        ...(isPlainRecord(raw.Meta['Metadata']) ? { Metadata: CloneDiagramValue(raw.Meta['Metadata']) } : {}),
        Pages: pages,
        Layers: sortByOrder(layers),
        Nodes: nodes,
        Edges: edges,
        Groups: groups,
        ...(annotations.length > 0 ? { Annotations: annotations } : {}),
    };
    return { Document: doc, Diagnostics: diagnostics, NeedsCompactionCleanup: diagnostics.length > 0 };
}

function parseValidInitialViewport(raw: unknown): DiagramDocument['InitialViewport'] | undefined {
    if (!isPlainRecord(raw)) return undefined;
    const pageId = raw['PageID'];
    const center = raw['Center'];
    const zoom = raw['Zoom'];
    if (typeof pageId !== 'string' || pageId.trim().length === 0) return undefined;
    if (!isPlainRecord(center)) return undefined;
    const x = center['X'];
    const y = center['Y'];
    if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
        return undefined;
    }
    if (typeof zoom !== 'number' || !Number.isFinite(zoom) || zoom <= 0) return undefined;
    return { PageID: pageId, Center: { X: x, Y: y }, Zoom: zoom };
}

/** Pure read + deterministic repair of a Diagram `Y.Doc`. Returns `null` when empty or corrupt. */
export function ReadDiagramFromCrdt(doc: Y.Doc): MaterializedDiagramResult | null {
    const rawResult = ReadRawDiagramFromCrdt(doc);
    return !rawResult.Found || !rawResult.Raw || rawResult.Errors.length > 0 ? null : MaterializeDiagram(rawResult.Raw);
}

/** Reconstructs canonical Diagram JSON string from `doc` using pure read-time repair, or `null`. */
export function ReconstructDiagramJsonFromCrdt(doc: Y.Doc): string | null {
    const materialized = ReadDiagramFromCrdt(doc);
    if (!materialized) return null;
    try {
        return ExportDiagramToJson(materialized.Document, false);
    } catch {
        return null;
    }
}

function validateCardRef(card: DiagramCard, path: string): string | null {
    if (card.Kind === 'EntityView') return card.ViewID.trim() && card.EntityName.trim() ? null : `${path}: EntityView requires ViewID and EntityName.`;
    if (card.Kind === 'Artifact') return card.ArtifactID.trim() ? null : `${path}: Artifact card requires ArtifactID.`;
    if (card.Kind === 'LiveEntityRecord') {
        return card.EntityName.trim() && card.RecordID.trim() ? null : `${path}: LiveEntityRecord requires EntityName and RecordID.`;
    }
    if (card.Kind === 'SavedQuery') {
        if (!card.QueryID.trim()) return `${path}: SavedQuery requires QueryID.`;
        for (const [k, v] of Object.entries(card.Parameters ?? {})) {
            if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') return `${path}.Parameters.${k}: only scalar literals permitted.`;
        }
        return null;
    }
    return `${path}: unsupported card kind.`;
}

/** Validates raw CRDT primitive types, map keys, card bindings, and materialized Diagram schema. */
export function ValidateDiagramCrdt(doc: Y.Doc): DiagramCrdtValidationResult {
    const rawResult = ReadRawDiagramFromCrdt(doc);
    if (!rawResult.Found) return { Valid: false, Errors: ['Diagram CRDT roots are empty.'] };
    if (rawResult.Errors.length > 0 || !rawResult.Raw) return { Valid: false, Errors: rawResult.Errors };
    try {
        const materialized = MaterializeDiagram(rawResult.Raw);
        const fatalErrors = ValidateDiagramDocument(materialized.Document)
            .filter((issue) => issue.Severity === 'error')
            .map((issue) => `${issue.Path ?? '$'}: ${issue.Message}`);
        for (const n of materialized.Document.Nodes) {
            const err = n.Card ? validateCardRef(n.Card, `Nodes[${n.ID}].Card`) : null;
            if (err) fatalErrors.push(err);
        }
        for (const a of materialized.Document.Annotations ?? []) {
            const err = a.Card ? validateCardRef(a.Card, `Annotations[${a.ID}].Card`) : null;
            if (err) fatalErrors.push(err);
        }
        if (fatalErrors.length > 0) return { Valid: false, Errors: fatalErrors };
        ExportDiagramToJson(materialized.Document, false);
        return { Valid: true, Errors: [], Materialized: materialized };
    } catch (err) {
        return { Valid: false, Errors: [err instanceof Error ? err.message : String(err)] };
    }
}

/** Canonical materialized equality check for save/compaction decisions (§2.4.1). */
export function AreDiagramDocumentsCanonicallyEqual(
    left: string | DiagramDocument | null | undefined,
    right: string | DiagramDocument | null | undefined
): boolean {
    if (left == null || right == null) return false;
    if (typeof left === 'string' && typeof right === 'string' && left === right) return true;
    const parsedLeft = parseDiagramInput(left);
    const parsedRight = parseDiagramInput(right);
    return Boolean(parsedLeft && parsedRight && CanonicalDiagramJsonStringify(parsedLeft) === CanonicalDiagramJsonStringify(parsedRight));
}

/** Computes added/changed and removed canonical element IDs between two Diagram documents. */
export function ComputeDiagramContentChanges(before: DiagramDocument, after: DiagramDocument): DiagramContentChangeSummary {
    const changed = new Set<string>();
    const removed = new Set<string>();
    const diffList = <T extends { ID: string }>(prev?: readonly T[], next?: readonly T[]): void => {
        const prevMap = new Map((prev ?? []).map((i) => [CanonicalDiagramKey(i.ID), CanonicalDiagramJsonStringify(i)]));
        const nextMap = new Map((next ?? []).map((i) => [CanonicalDiagramKey(i.ID), CanonicalDiagramJsonStringify(i)]));
        for (const [k, v] of nextMap) if (prevMap.get(k) !== v) changed.add(k);
        for (const k of prevMap.keys()) if (!nextMap.has(k)) removed.add(k);
    };
    diffList(before.Pages, after.Pages);
    diffList(before.Layers, after.Layers);
    diffList(before.Nodes, after.Nodes);
    diffList(before.Edges, after.Edges);
    diffList(before.Groups, after.Groups);
    diffList(before.Annotations, after.Annotations);
    const metaChanged = CanonicalDiagramJsonStringify(ExtractDiagramMetaRecord(before)) !== CanonicalDiagramJsonStringify(ExtractDiagramMetaRecord(after));
    return {
        ChangedIDs: Array.from(changed).sort(compareOrdinal),
        RemovedIDs: Array.from(removed).sort(compareOrdinal),
        HasChanges: metaChanged || changed.size > 0 || removed.size > 0,
    };
}

function hasNonEmptyId(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0 && !UNSAFE_KEYS.has(value.trim());
}

function validateAllowedOpKeys(rec: Record<string, unknown>, allowed: readonly string[], kind: string): string | null {
    for (const k of Object.keys(rec)) {
        if (UNSAFE_KEYS.has(k) || !allowed.includes(k)) {
            return `Diagram operation '${kind}' has unsupported property '${k}'.`;
        }
    }
    return null;
}

/** Validates both `Kind` and structural payload shape of a {@link DiagramCrdtOperation}. */
export function ValidateDiagramCrdtOperationShape(value: unknown): { Valid: boolean; Error?: string } {
    if (!isPlainRecord(value)) return { Valid: false, Error: 'Diagram operation must be a JSON object.' };
    const kind = value['Kind'];
    if (typeof kind !== 'string') return { Valid: false, Error: 'Diagram operation requires a string Kind.' };
    const checkEntityPayload = (field: string, allowedKeys: readonly string[], extraCheck?: (obj: Record<string, unknown>) => string | null): { Valid: boolean; Error?: string } => {
        const keyErr = validateAllowedOpKeys(value, allowedKeys, kind);
        if (keyErr) return { Valid: false, Error: keyErr };
        const payload = value[field];
        if (!isPlainRecord(payload) || !hasNonEmptyId(payload['ID'])) {
            return { Valid: false, Error: `Diagram operation '${kind}' requires a '${field}' object with a non-empty string 'ID'.` };
        }
        const extra = extraCheck?.(payload);
        return extra ? { Valid: false, Error: extra } : { Valid: true };
    };
    const checkDeleteId = (field: string, allowedKeys: readonly string[], boolField?: string): { Valid: boolean; Error?: string } => {
        const keyErr = validateAllowedOpKeys(value, allowedKeys, kind);
        if (keyErr) return { Valid: false, Error: keyErr };
        if (!hasNonEmptyId(value[field])) {
            return { Valid: false, Error: `Diagram operation '${kind}' requires a non-empty string '${field}'.` };
        }
        if (boolField && value[boolField] !== undefined && typeof value[boolField] !== 'boolean') {
            return { Valid: false, Error: `Diagram operation '${kind}' field '${boolField}' must be a boolean.` };
        }
        return { Valid: true };
    };
    switch (kind) {
        case 'set-meta': {
            const keyErr = validateAllowedOpKeys(value, ['Kind', 'Changes'], kind);
            if (keyErr) return { Valid: false, Error: keyErr };
            if (!isPlainRecord(value['Changes'])) return { Valid: false, Error: "Diagram operation 'set-meta' requires a 'Changes' object." };
            for (const ck of Object.keys(value['Changes'])) {
                if (UNSAFE_KEYS.has(ck) || !ALLOWED_SET_META_KEYS.has(ck)) {
                    return { Valid: false, Error: `Diagram operation 'set-meta' has unsupported metadata field '${ck}'.` };
                }
                if (ck === 'ShowGrid' && value['Changes'][ck] !== undefined && typeof value['Changes'][ck] !== 'boolean') {
                    return { Valid: false, Error: "Diagram operation 'set-meta' field 'ShowGrid' must be a boolean." };
                }
            }
            return { Valid: true };
        }
        case 'upsert-page': return checkEntityPayload('Page', ['Kind', 'Page']);
        case 'delete-page': return checkDeleteId('PageID', ['Kind', 'PageID']);
        case 'upsert-layer': return checkEntityPayload('Layer', ['Kind', 'Layer']);
        case 'delete-layer': return checkDeleteId('LayerID', ['Kind', 'LayerID']);
        case 'upsert-node': return checkEntityPayload('Node', ['Kind', 'Node']);
        case 'delete-node': return checkDeleteId('NodeID', ['Kind', 'NodeID', 'CascadeEdges'], 'CascadeEdges');
        case 'upsert-edge':
            return checkEntityPayload('Edge', ['Kind', 'Edge'], (edge) =>
                hasNonEmptyId(edge['SourceNodeID']) && hasNonEmptyId(edge['TargetNodeID'])
                    ? null
                    : "Diagram operation 'upsert-edge' requires non-empty string 'SourceNodeID' and 'TargetNodeID'."
            );
        case 'delete-edge': return checkDeleteId('EdgeID', ['Kind', 'EdgeID']);
        case 'upsert-group': return checkEntityPayload('Group', ['Kind', 'Group']);
        case 'delete-group': return checkDeleteId('GroupID', ['Kind', 'GroupID', 'DeleteMembers'], 'DeleteMembers');
        case 'upsert-annotation': return checkEntityPayload('Annotation', ['Kind', 'Annotation']);
        case 'delete-annotation': return checkDeleteId('AnnotationID', ['Kind', 'AnnotationID']);
        default: return { Valid: false, Error: `Unsupported diagram operation kind '${kind}'.` };
    }
}

function upsertById<T extends { ID: string }>(items: T[], item: T): void {
    const idx = items.findIndex((existing) => DiagramIdsEqual(existing.ID, item.ID));
    if (idx >= 0) items[idx] = item;
    else items.push(item);
}

function applyDeletePageOp(doc: DiagramDocument, pageId: string): void {
    const pages = doc.Pages ?? [];
    if (!pages.some((p) => DiagramIdsEqual(p.ID, pageId))) {
        throw new Error(`Page '${pageId}' does not exist.`);
    }
    if (pages.length <= 1) {
        throw new Error('Cannot delete the last page of a diagram.');
    }
    const hasMembers =
        (doc.Layers ?? []).some((l) => DiagramIdsEqual(l.PageID, pageId)) ||
        doc.Nodes.some((n) => DiagramIdsEqual(n.PageID, pageId) || DiagramIdsEqual(n.TargetPageID, pageId)) ||
        doc.Edges.some((e) => DiagramIdsEqual(e.PageID, pageId)) ||
        doc.Groups.some((g) => DiagramIdsEqual(g.PageID, pageId)) ||
        (doc.Annotations ?? []).some((a) => DiagramIdsEqual(a.PageID, pageId) || (a.Anchor && DiagramIdsEqual(a.Anchor.PageID, pageId)));
    if (hasMembers) {
        throw new Error(`Cannot delete nonempty page '${pageId}'.`);
    }
    doc.Pages = pages.filter((p) => !DiagramIdsEqual(p.ID, pageId));
}

function applyDeleteLayerOp(doc: DiagramDocument, layerId: string): void {
    const layers = doc.Layers ?? [];
    const target = layers.find((l) => DiagramIdsEqual(l.ID, layerId));
    if (!target) {
        throw new Error(`Layer '${layerId}' does not exist.`);
    }
    if (layers.filter((l) => DiagramIdsEqual(l.PageID, target.PageID)).length <= 1) {
        throw new Error(`Cannot delete the last layer of page '${target.PageID}'.`);
    }
    const hasMembers =
        doc.Nodes.some((n) => DiagramIdsEqual(n.LayerID, layerId)) ||
        doc.Edges.some((e) => DiagramIdsEqual(e.LayerID, layerId)) ||
        doc.Groups.some((g) => DiagramIdsEqual(g.LayerID, layerId)) ||
        (doc.Annotations ?? []).some((a) => DiagramIdsEqual(a.LayerID, layerId));
    if (hasMembers) {
        throw new Error(`Cannot delete nonempty layer '${layerId}'.`);
    }
    doc.Layers = layers.filter((l) => !DiagramIdsEqual(l.ID, layerId));
}

function detachMatchingAnnotationAnchors(
    doc: DiagramDocument,
    predicate: (anchor: DiagramAnchor) => boolean
): void {
    for (const ann of doc.Annotations ?? []) {
        if (ann.Anchor && predicate(ann.Anchor)) {
            delete ann.Anchor;
        }
    }
}

function pruneSemanticModelForDocument(doc: DiagramDocument): void {
    if (!doc.SemanticModel) return;
    const nodeSet = new DiagramIdSet(doc.Nodes.map((n) => n.ID));
    const edgeSet = new DiagramIdSet(doc.Edges.map((e) => e.ID));
    const groupSet = new DiagramIdSet(doc.Groups.map((g) => g.ID));
    const annSet = new DiagramIdSet((doc.Annotations ?? []).map((a) => a.ID));
    doc.SemanticModel = FilterDiagramSemanticModel(
        doc.SemanticModel,
        {
            Nodes: (id) => nodeSet.Has(id),
            Edges: (id) => edgeSet.Has(id),
            Groups: (id) => groupSet.Has(id),
            Annotations: (id) => annSet.Has(id),
        },
        'delete'
    );
}

function applySingleOp(doc: DiagramDocument, op: DiagramCrdtOperation): void {
    const shapeCheck = ValidateDiagramCrdtOperationShape(op);
    if (!shapeCheck.Valid) throw new Error(shapeCheck.Error ?? 'Invalid diagram operation.');
    switch (op.Kind) {
        case 'set-meta': Object.assign(doc, CloneDiagramValue(op.Changes)); return;
        case 'upsert-page': doc.Pages ??= []; upsertById(doc.Pages, CloneDiagramValue(op.Page)); return;
        case 'delete-page': applyDeletePageOp(doc, op.PageID); return;
        case 'upsert-layer': doc.Layers ??= []; upsertById(doc.Layers, CloneDiagramValue(op.Layer)); return;
        case 'delete-layer': applyDeleteLayerOp(doc, op.LayerID); return;
        case 'upsert-node': upsertById(doc.Nodes, CloneDiagramValue(op.Node)); return;
        case 'delete-node': {
            doc.Nodes = doc.Nodes.filter((n) => !DiagramIdsEqual(n.ID, op.NodeID));
            const removedEdgeIds = new DiagramIdSet();
            if (op.CascadeEdges !== false) {
                const keptEdges: DiagramEdge[] = [];
                for (const e of doc.Edges) {
                    if (DiagramIdsEqual(e.SourceNodeID, op.NodeID) || DiagramIdsEqual(e.TargetNodeID, op.NodeID)) {
                        removedEdgeIds.Add(e.ID);
                    } else {
                        keptEdges.push(e);
                    }
                }
                doc.Edges = keptEdges;
            }
            detachMatchingAnnotationAnchors(
                doc,
                (a) =>
                    (a.Kind === 'node' && DiagramIdsEqual(a.ElementID, op.NodeID)) ||
                    (a.Kind === 'edge' && removedEdgeIds.Has(a.ElementID))
            );
            pruneSemanticModelForDocument(doc);
            return;
        }
        case 'upsert-edge': upsertById(doc.Edges, CloneDiagramValue(op.Edge)); return;
        case 'delete-edge':
            doc.Edges = doc.Edges.filter((e) => !DiagramIdsEqual(e.ID, op.EdgeID));
            detachMatchingAnnotationAnchors(doc, (a) => a.Kind === 'edge' && DiagramIdsEqual(a.ElementID, op.EdgeID));
            pruneSemanticModelForDocument(doc);
            return;
        case 'upsert-group': upsertById(doc.Groups, CloneDiagramValue(op.Group)); return;
        case 'delete-group': {
            doc.Groups = doc.Groups.filter((g) => !DiagramIdsEqual(g.ID, op.GroupID));
            const removedNodeIds = new DiagramIdSet();
            const removedEdgeIds = new DiagramIdSet();
            if (op.DeleteMembers) {
                for (const n of doc.Nodes) {
                    if (DiagramIdsEqual(n.GroupID, op.GroupID)) removedNodeIds.Add(n.ID);
                }
                doc.Nodes = doc.Nodes.filter((n) => !removedNodeIds.Has(n.ID));
                const keptEdges: DiagramEdge[] = [];
                for (const e of doc.Edges) {
                    if (removedNodeIds.Has(e.SourceNodeID) || removedNodeIds.Has(e.TargetNodeID)) {
                        removedEdgeIds.Add(e.ID);
                    } else {
                        keptEdges.push(e);
                    }
                }
                doc.Edges = keptEdges;
            } else {
                for (const n of doc.Nodes) if (DiagramIdsEqual(n.GroupID, op.GroupID)) n.GroupID = null;
            }
            for (const g of doc.Groups) if (DiagramIdsEqual(g.ParentGroupID, op.GroupID)) g.ParentGroupID = null;
            detachMatchingAnnotationAnchors(
                doc,
                (a) =>
                    (a.Kind === 'group' && DiagramIdsEqual(a.ElementID, op.GroupID)) ||
                    (a.Kind === 'node' && removedNodeIds.Has(a.ElementID)) ||
                    (a.Kind === 'edge' && removedEdgeIds.Has(a.ElementID))
            );
            pruneSemanticModelForDocument(doc);
            return;
        }
        case 'upsert-annotation': doc.Annotations ??= []; upsertById(doc.Annotations, CloneDiagramValue(op.Annotation)); return;
        case 'delete-annotation':
            doc.Annotations = (doc.Annotations ?? []).filter((a) => !DiagramIdsEqual(a.ID, op.AnnotationID));
            detachMatchingAnnotationAnchors(doc, (a) => a.Kind === 'annotation' && DiagramIdsEqual(a.ElementID, op.AnnotationID));
            pruneSemanticModelForDocument(doc);
            return;
    }
}

/** Validates a full operation batch on a private candidate BEFORE starting a `doc.transact` (§2.4.2). */
export function ApplyDiagramOperationsToCrdt(
    doc: Y.Doc,
    operations: readonly DiagramCrdtOperation[],
    origin = 'local'
): ApplyDiagramOperationsResult {
    if (operations.length === 0) return { Applied: true, ChangedIDs: [], RemovedIDs: [] };
    const current = ReadDiagramFromCrdt(doc);
    if (!current) return { Applied: false, ErrorMessage: 'Diagram CRDT room is uninitialized or invalid.', ChangedIDs: [], RemovedIDs: [] };
    const candidate = CloneDiagramValue(current.Document);
    try {
        for (const op of operations) applySingleOp(candidate, op);
        const validated = ImportDiagramFromJson(ExportDiagramToJson(candidate, false));
        const changes = ComputeDiagramContentChanges(current.Document, validated);
        if (!changes.HasChanges) return { Applied: true, ChangedIDs: [], RemovedIDs: [] };
        PopulateDiagramCrdt(doc, validated, {
            Origin: origin,
            BaselineDocument: current.Document,
            PreserveConcurrentAdditions: true,
        });
        return { Applied: true, ChangedIDs: changes.ChangedIDs, RemovedIDs: changes.RemovedIDs };
    } catch (err) {
        return { Applied: false, ErrorMessage: err instanceof Error ? err.message : String(err), ChangedIDs: [], RemovedIDs: [] };
    }
}

/** Returns `true` when `documentOrJson` has any locked layer, node, group, or annotation. */
export function DiagramHasActiveLocks(documentOrJson: string | DiagramDocument | null | undefined): boolean {
    const doc = documentOrJson ? parseDiagramInput(documentOrJson) : null;
    if (!doc) return false;
    return Boolean(
        (doc.Layers ?? []).some((l) => l.Locked === true) ||
        doc.Nodes.some((n) => n.Locked === true) ||
        doc.Groups.some((g) => g.Locked === true) ||
        (doc.Annotations ?? []).some((a) => a.Locked === true)
    );
}

/** Validates a Diagram document mutation against locked layers, nodes, groups, and annotations (§2.3, §2.4.1). */
export function ValidateDiagramMutationAgainstLocks(
    currentContent: string | DiagramDocument | null | undefined,
    nextContent: string | DiagramDocument | null | undefined,
    _actorUserId?: string | null,
    isOwner = false
): DiagramLockCheckResult {
    if (isOwner || !currentContent) return { Allowed: true };
    const currentDoc = parseDiagramInput(currentContent);
    if (!currentDoc || !DiagramHasActiveLocks(currentDoc)) return { Allowed: true };
    if (!nextContent) return { Allowed: false, Reason: 'Write rejected: cannot clear a diagram containing locked layers or elements.' };
    const nextDoc = parseDiagramInput(nextContent);
    if (!nextDoc) return { Allowed: false, Reason: 'Write rejected: invalid diagram payload cannot be verified against locks.' };

    const lockedBefore = new DiagramIdSet((currentDoc.Layers ?? []).filter((l) => l.Locked === true).map((l) => l.ID));
    const nextLayers = indexByDiagramId(nextDoc.Layers ?? []);
    const lockedAfter = new DiagramIdSet((nextDoc.Layers ?? []).filter((l) => l.Locked === true).map((l) => l.ID));

    for (const prevLayer of currentDoc.Layers ?? []) {
        if (!prevLayer.Locked) continue;
        const nextLayer = nextLayers.Get(prevLayer.ID);
        if (!nextLayer) return { Allowed: false, Reason: `Write rejected: locked layer '${prevLayer.Name}' (${prevLayer.ID}) cannot be deleted.` };
        if (CanonicalDiagramJsonStringify(prevLayer) !== CanonicalDiagramJsonStringify(nextLayer)) {
            return { Allowed: false, Reason: `Write rejected: locked layer '${prevLayer.Name}' (${prevLayer.ID}) cannot be modified or unlocked.` };
        }
    }

    const checkCollection = <T extends { ID: string; LayerID?: string; Locked?: boolean }>(
        kindLabel: string,
        prevItems: readonly T[],
        nextItems: readonly T[]
    ): DiagramLockCheckResult => {
        const prevMap = indexByDiagramId(prevItems);
        const nextMap = indexByDiagramId(nextItems);
        for (const prev of prevItems) {
            const next = nextMap.Get(prev.ID);
            if (prev.Locked === true || lockedBefore.Has(prev.LayerID)) {
                if (!next) return { Allowed: false, Reason: `Write rejected: locked ${kindLabel} '${prev.ID}' cannot be deleted.` };
                if (CanonicalDiagramJsonStringify(prev) !== CanonicalDiagramJsonStringify(next)) {
                    return { Allowed: false, Reason: `Write rejected: locked ${kindLabel} '${prev.ID}' cannot be modified.` };
                }
            } else if (next && (lockedBefore.Has(next.LayerID) || lockedAfter.Has(next.LayerID)) && CanonicalDiagramJsonStringify(prev) !== CanonicalDiagramJsonStringify(next)) {
                return { Allowed: false, Reason: `Write rejected: cannot move ${kindLabel} '${prev.ID}' into locked layer '${next.LayerID}'.` };
            }
        }
        for (const next of nextItems) {
            if (!prevMap.Has(next.ID) && (lockedBefore.Has(next.LayerID) || lockedAfter.Has(next.LayerID))) {
                return { Allowed: false, Reason: `Write rejected: cannot add ${kindLabel} '${next.ID}' to locked layer '${next.LayerID}'.` };
            }
        }
        return { Allowed: true };
    };

    for (const check of [
        checkCollection('node', currentDoc.Nodes, nextDoc.Nodes),
        checkCollection('edge', currentDoc.Edges, nextDoc.Edges),
        checkCollection('group', currentDoc.Groups, nextDoc.Groups),
        checkCollection('annotation', currentDoc.Annotations ?? [], nextDoc.Annotations ?? []),
    ]) {
        if (!check.Allowed) return check;
    }
    return { Allowed: true };
}

interface CapturedDeletedDiagramRow {
    RootName: (typeof DIAGRAM_COLLECTION_ROOT_NAMES)[number];
    Key: string;
    Snapshot: Record<string, unknown>;
}

function captureSafeRowSnapshot(child: unknown): Record<string, unknown> | null {
    if (!(child instanceof Y.Map)) return null;
    const errors: string[] = [];
    const record = readPlainRecordFromYMap(child, 'undo-snapshot', errors);
    return errors.length === 0 ? record : null;
}

function isTrackedUndoDeletionTransaction(undoManager: Y.UndoManager, tr: Y.Transaction): boolean {
    if (!tr.local) return false;
    const origin = tr.origin;
    if (origin === undoManager) return true;
    if (undoManager.trackedOrigins.has(origin)) return true;
    if (origin !== null && origin !== undefined && typeof origin === 'object') {
        return undoManager.trackedOrigins.has(origin.constructor);
    }
    return false;
}

function createCollectionRootUndoObserver(
    rootName: (typeof DIAGRAM_COLLECTION_ROOT_NAMES)[number],
    root: Y.Map<unknown>,
    rootCache: Map<string, Record<string, unknown>>,
    undoManager: Y.UndoManager,
    pendingDeleted: CapturedDeletedDiagramRow[]
): (events: Y.YEvent<Y.AbstractType<unknown>>[], tr: Y.Transaction) => void {
    return (events, tr): void => {
        const shouldCapture = isTrackedUndoDeletionTransaction(undoManager, tr);
        for (const ev of events) {
            if (ev.target === root && ev instanceof Y.YMapEvent) {
                ev.changes.keys.forEach((change, key) => {
                    if (change.action === 'delete' || change.action === 'update') {
                        const prevSnap = rootCache.get(key);
                        if (shouldCapture && prevSnap) {
                            pendingDeleted.push({ RootName: rootName, Key: key, Snapshot: CloneDiagramValue(prevSnap) });
                        }
                    }
                    if (change.action === 'delete') {
                        rootCache.delete(key);
                    } else {
                        const nextSnap = captureSafeRowSnapshot(root.get(key));
                        if (nextSnap) rootCache.set(key, nextSnap);
                        else rootCache.delete(key);
                    }
                });
            } else if (ev.path.length >= 1 && typeof ev.path[0] === 'string') {
                const key = ev.path[0];
                const nextSnap = captureSafeRowSnapshot(root.get(key));
                if (nextSnap) rootCache.set(key, nextSnap);
            }
        }
    };
}

function attachDeletedRowsToStackItem(
    stackItem: { meta: Map<unknown, unknown> },
    pendingDeleted: CapturedDeletedDiagramRow[]
): void {
    if (pendingDeleted.length === 0) return;
    const existing = (stackItem.meta.get(UNDO_DELETED_ROWS_META_KEY) as CapturedDeletedDiagramRow[] | undefined) ?? [];
    const mergedByTarget = new Map<string, CapturedDeletedDiagramRow>();
    for (const item of existing) mergedByTarget.set(`${item.RootName}:${item.Key}`, item);
    for (const item of pendingDeleted) {
        const targetKey = `${item.RootName}:${item.Key}`;
        if (!mergedByTarget.has(targetKey)) mergedByTarget.set(targetKey, item);
    }
    stackItem.meta.set(UNDO_DELETED_ROWS_META_KEY, Array.from(mergedByTarget.values()));
    pendingDeleted.length = 0;
}

function replayMissingRestoredRowFields(doc: Y.Doc, savedRows: readonly CapturedDeletedDiagramRow[]): void {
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
    if (missingFieldsToReplay.length === 0) return;
    doc.transact(() => {
        for (const item of missingFieldsToReplay) {
            if (!item.map.has(item.field)) {
                item.map.set(item.field, cloneAtomic(item.value));
            }
        }
    }, DIAGRAM_UNDO_REPAIR_ORIGIN);
}

/**
 * Guards Diagram selective undo/redo against Yjs concurrent-edit-vs-delete field loss:
 * captures pre-delete plain snapshots of rows deleted by tracked local edits or by this
 * `UndoManager` (e.g. undo of a create or redo of a delete), attaches them to the resulting
 * undo/redo stack item while keeping remote peer deletes excluded, and replays any missing
 * fields onto restored child `Y.Map`s on undo or redo without polluting the undo/redo stack.
 */
export function AttachDiagramUndoRowGuard(doc: Y.Doc, undoManager: Y.UndoManager): () => void {
    const liveSnapshots = new Map<string, Map<string, Record<string, unknown>>>();
    const pendingDeleted: CapturedDeletedDiagramRow[] = [];
    const observers: Array<{ root: Y.Map<unknown>; fn: (events: Y.YEvent<Y.AbstractType<unknown>>[], tr: Y.Transaction) => void }> = [];

    for (const rootName of DIAGRAM_COLLECTION_ROOT_NAMES) {
        const root = doc.getMap<unknown>(rootName);
        const rootCache = new Map<string, Record<string, unknown>>();
        root.forEach((child, key) => {
            const snap = captureSafeRowSnapshot(child);
            if (snap) rootCache.set(key, snap);
        });
        liveSnapshots.set(rootName, rootCache);
        const observer = createCollectionRootUndoObserver(rootName, root, rootCache, undoManager, pendingDeleted);
        root.observeDeep(observer);
        observers.push({ root, fn: observer });
    }

    const onStackItemCaptured = (event: { stackItem: { meta: Map<unknown, unknown> }; type: 'undo' | 'redo' }): void => {
        attachDeletedRowsToStackItem(event.stackItem, pendingDeleted);
    };

    const onStackItemPopped = (event: { stackItem: { meta: Map<unknown, unknown> }; type: 'undo' | 'redo' }): void => {
        const savedRows = event.stackItem.meta.get(UNDO_DELETED_ROWS_META_KEY) as CapturedDeletedDiagramRow[] | undefined;
        if (!savedRows || savedRows.length === 0) return;
        replayMissingRestoredRowFields(doc, savedRows);
    };

    const onAfterTransactionCleanup = (): void => {
        pendingDeleted.length = 0;
    };

    doc.on('afterTransactionCleanup', onAfterTransactionCleanup);
    undoManager.on('stack-item-added', onStackItemCaptured);
    undoManager.on('stack-item-updated', onStackItemCaptured);
    undoManager.on('stack-item-popped', onStackItemPopped);

    return () => {
        doc.off('afterTransactionCleanup', onAfterTransactionCleanup);
        undoManager.off('stack-item-added', onStackItemCaptured);
        undoManager.off('stack-item-updated', onStackItemCaptured);
        undoManager.off('stack-item-popped', onStackItemPopped);
        for (const { root, fn } of observers) root.unobserveDeep(fn);
        liveSnapshots.clear();
        pendingDeleted.length = 0;
    };
}
