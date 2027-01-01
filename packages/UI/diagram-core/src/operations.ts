/**
 * Pure L0 unified native operation algebra (`§2.3`, `§2.4.2`, `§4.2`) for `@memberjunction/diagram-core`.
 * Stages typed mutators against an expected revision, resolves temporary IDs in order, enforces
 * original/destination locks and immutability, builds exact inverses, and commits atomically.
 */
import {
    CanonicalDiagramKey, CloneDiagramValue, CopyDiagramData, CreateDiagramId, DiagramIdMap, DiagramIdSet,
    DiagramIdsEqual, DiagramJsonTokenLimit, DiagramModelError,
} from './ids.js';
import {
    AlignDiagramNodes, AutoLayoutDiagramDocument, AutoSizeDiagramGroups, DistributeDiagramNodes,
    NormalizeDiagramLayoutDirection, SnapPointToGrid, type DiagramHierarchicalLayoutOptions,
} from './layout.js';
import { PruneDiagramSemanticModel } from './materialize.js';
import {
    CompareDiagramOrder, DiagramPaintComparator, DiagramWireSnapshot, NormalizeDiagramDocument, ValidateDiagramDocument,
} from './model-validation.js';
import type {
    DiagramAlignment, DiagramAnchor, DiagramAnnotation, DiagramCard, DiagramDistributionAxis, DiagramDocument,
    DiagramEdge, DiagramGroup, DiagramLayer, DiagramLayoutDirection, DiagramNode, DiagramPage, DiagramPoint,
    DiagramThemeBinding, DiagramValidationIssue,
} from './types.js';

/** Default maximum operations per atomic batch, matching GAS's 100-operation ceiling (§4.2). */
export const DEFAULT_MAX_OPERATIONS_PER_BATCH = 100;

export type DiagramIdPrefix = 'node' | 'edge' | 'group' | 'annotation' | 'page' | 'layer';
export type DiagramNewNode = Omit<DiagramNode, 'ID' | 'Ports' | 'Kind'> & { ID?: string; Kind?: DiagramNode['Kind']; Ports?: DiagramNode['Ports'] };
export type DiagramNewEdge = Omit<DiagramEdge, 'ID'> & { ID?: string };
export type DiagramNewGroup = Omit<DiagramGroup, 'ID' | 'Kind'> & { ID?: string; Kind?: DiagramGroup['Kind'] };
export type DiagramNewAnnotation = Omit<DiagramAnnotation, 'ID' | 'PageID' | 'LayerID'> & { ID?: string; PageID?: string; LayerID?: string };
export type DiagramNewPage = Omit<DiagramPage, 'ID'> & { ID?: string };
export type DiagramNewLayer = Omit<DiagramLayer, 'ID'> & { ID?: string };
export type DiagramDocumentPatch = Partial<Pick<
    DiagramDocument, 'Title' | 'Description' | 'Direction' | 'DefaultRouting' | 'GridSize' | 'ShowGrid' | 'Preset' | 'Theme' | 'SemanticModel' | 'Metadata'
>>;

export type DiagramOperation =
    | { Type: 'add_node'; TempID?: string; Node: DiagramNewNode }
    | { Type: 'update_node'; NodeID: string; Changes?: Partial<Omit<DiagramNode, 'ID'>>; Clear?: Array<keyof Omit<DiagramNode, 'ID'>> }
    | { Type: 'delete_node'; NodeID: string; CascadeEdges?: boolean }
    | { Type: 'add_edge'; TempID?: string; Edge: DiagramNewEdge }
    | { Type: 'update_edge'; EdgeID: string; Changes?: Partial<Omit<DiagramEdge, 'ID'>>; Clear?: Array<keyof Omit<DiagramEdge, 'ID'>> }
    | { Type: 'delete_edge'; EdgeID: string }
    | { Type: 'add_group'; TempID?: string; Group: DiagramNewGroup; MemberIDs?: string[] }
    | { Type: 'update_group'; GroupID: string; Changes?: Partial<Omit<DiagramGroup, 'ID'>>; Clear?: Array<keyof Omit<DiagramGroup, 'ID'>> }
    | { Type: 'delete_group'; GroupID: string; Mode?: 'ungroup' | 'delete-members' }
    | { Type: 'add_annotation'; TempID?: string; Annotation: DiagramNewAnnotation }
    | {
          Type: 'update_annotation';
          AnnotationID: string;
          Changes?: Partial<Omit<DiagramAnnotation, 'ID'>>;
          Clear?: Array<keyof Omit<DiagramAnnotation, 'ID'>>;
      }
    | { Type: 'delete_annotation'; AnnotationID: string }
    | { Type: 'upsert_card'; NodeID?: string; AnnotationID?: string; Card: DiagramCard }
    | { Type: 'remove_card'; NodeID?: string; AnnotationID?: string }
    | {
          Type: 'add_page';
          TempID?: string;
          Page: DiagramNewPage;
          DefaultLayerTempID?: string;
          DefaultLayer?: Omit<DiagramNewLayer, 'PageID'> & { PageID?: string };
      }
    | { Type: 'update_page'; PageID: string; Changes?: Partial<Omit<DiagramPage, 'ID'>>; Clear?: Array<keyof Omit<DiagramPage, 'ID'>> }
    | { Type: 'delete_page'; PageID: string; MoveToPageID?: string; MoveToLayerID?: string }
    | { Type: 'upsert_layer'; TempID?: string; Layer: DiagramNewLayer }
    | { Type: 'delete_layer'; LayerID: string; MoveToLayerID?: string }
    | {
          Type: 'move_elements'; NodePositions?: Record<string, DiagramPoint>; GroupPositions?: Record<string, DiagramPoint>;
          AnnotationPositions?: Record<string, DiagramPoint>; EdgeWaypoints?: Record<string, DiagramPoint[]>;
          IncludeGroupMembers?: boolean; SnapToGrid?: number;
      }
    | {
          Type: 'auto_layout'; PageID?: string; LayerID?: string; Direction?: DiagramLayoutDirection | 'TB' | 'LR';
          Options?: Omit<DiagramHierarchicalLayoutOptions, 'Direction'>;
      }
    | { Type: 'align_nodes'; NodeIDs: string[]; Alignment: DiagramAlignment }
    | { Type: 'distribute_nodes'; NodeIDs: string[]; Axis: DiagramDistributionAxis }
    | { Type: 'auto_size_groups'; PageID?: string; LayerID?: string; GroupIDs?: string[] }
    | { Type: 'apply_brand_kit'; Theme: DiagramThemeBinding | null }
    | { Type: 'update_document'; Changes?: DiagramDocumentPatch; Clear?: Array<keyof DiagramDocumentPatch> };

export type DiagramOperationErrorCode =
    | 'stale-revision' | 'permission-denied' | 'locked' | 'not-found' | 'duplicate-id' | 'reused-id'
    | 'immutable-field' | 'invalid-operation' | 'invalid-placement' | 'invalid-reference'
    | 'has-incident-edges' | 'last-page' | 'last-layer' | 'nonempty-page' | 'nonempty-layer'
    | 'batch-limit-exceeded' | 'validation-failed';

export interface DiagramOperationOptions {
    ExpectedRevision?: string; CanEdit?: boolean; ReservedIDs?: Iterable<string>; AllowReservedIDs?: boolean;
    MaxOperations?: number; MaxTokens?: number;
    AuthorizeOperation?: (operation: DiagramOperation, index: number, stagedDocument: DiagramDocument) => string | null | undefined;
    AllocateID?: (prefix: DiagramIdPrefix, tempID?: string) => string;
}
export interface DiagramOperationCandidate {
    Success: true;
    BaseRevision: string;
    Revision: string;
    Document: DiagramDocument;
    /**
     * JSON-safe inverse sequence restoring `BaseRevision`. May exceed `DEFAULT_MAX_OPERATIONS_PER_BATCH`
     * when one forward operation touches many elements; apply with `ApplyDiagramInverse`.
     */
    Inverse: DiagramOperation[];
    AllocatedIDs: Record<string, string>;
    AddedIDs: string[];
    ChangedIDs: string[];
    RemovedIDs: string[];
    OperationsExecuted: number;
    Warnings: string[];
}
export interface DiagramOperationFailure {
    Success: false; Code: DiagramOperationErrorCode; Message: string; FailedIndex: number; Revision: string; ChangedIDs?: string[];
}
export type DiagramOperationResult = DiagramOperationCandidate | DiagramOperationFailure;
export interface DiagramCommitOptions { BaseDocument?: DiagramDocument; MaxTokens?: number; }

class OperationError extends Error {
    public constructor(public readonly Code: DiagramOperationErrorCode, message: string) { super(message); }
}
interface OpStage {
    doc: DiagramDocument;
    usedIDs: DiagramIdSet;
    pagesById: DiagramIdMap<DiagramPage>;
    layersById: DiagramIdMap<DiagramLayer>;
    nodesById: DiagramIdMap<DiagramNode>;
    edgesById: DiagramIdMap<DiagramEdge>;
    groupsById: DiagramIdMap<DiagramGroup>;
    annotationsById: DiagramIdMap<DiagramAnnotation>;
    tempIDs: DiagramIdMap<string>;
    allocatedIDs: Record<string, string>;
    retiredIDs: DiagramIdSet;
    warnings: string[];
    options: DiagramOperationOptions;
    isInverse: boolean;
    skipProbe: boolean;
}
interface CandidateMeta { BaseDoc: DiagramDocument; MaxTokens: number; }
interface GlobalWithStructuredClone { structuredClone?: <T>(value: T) => T; }

const candidateMeta = new WeakMap<DiagramOperationCandidate, CandidateMeta>();
const ALLOWED_ALIGNMENTS = new Set<string>(['left', 'center-x', 'right', 'top', 'center-y', 'bottom']);
const ALLOWED_AXES = new Set<string>(['horizontal', 'vertical']);
const LAYOUT_OPTION_KEYS = new Set([
    'MeasuredSizes', 'NodeSeparation', 'HorizontalRankGutter', 'VerticalRankGutter',
    'MinNodeWidth', 'MinNodeHeight', 'DefaultNodeWidth', 'DefaultNodeHeight', 'Margin',
]);
const FORBIDDEN_LAYOUT_OPTION_KEYS = new Set(['Direction', 'PageID', 'LayerID']);
const FLOAT64_SCRATCH = new Float64Array(1);
const UINT32_SCRATCH = new Uint32Array(FLOAT64_SCRATCH.buffer);
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);
const IMMUTABLE = new Set([
    'ID', 'SchemaVersion', 'ArtifactID', 'ArtifactVersionID', 'VersionID', 'Revision', 'RevisionHash',
    'OwnerUserID', 'Permissions', 'CreatedAt', 'UpdatedAt', 'Comments', 'Suggestions', 'Presence',
]);
const NODE_KEYS = new Set([
    'Kind', 'Type', 'Label', 'Subtitle', 'Description', 'Icon', 'AccentColor', 'Status', 'StatusMessage', 'Position',
    'Size', 'Ports', 'Badges', 'GroupID', 'Locked', 'Collapsed', 'TargetPageID', 'Card', 'Data', 'PageID', 'LayerID', 'ZIndex',
]);
const EDGE_KEYS = new Set([
    'SourceNodeID', 'SourcePortID', 'SourceSide', 'TargetNodeID', 'TargetPortID', 'TargetSide', 'Label', 'LabelDetail', 'Routing',
    'LineStyle', 'Color', 'StrokeWidth', 'Animated', 'StartMarker', 'EndMarker', 'SourceCardinality', 'TargetCardinality',
    'Waypoints', 'Data', 'PageID', 'LayerID', 'ZIndex',
]);
const GROUP_KEYS = new Set([
    'Kind', 'Label', 'Subtitle', 'Position', 'Size', 'AccentColor', 'ParentGroupID', 'Collapsed', 'Locked',
    'Padding', 'HeaderHeight', 'Orientation', 'Data', 'PageID', 'LayerID', 'ZIndex',
]);
const NOTE_KEYS = new Set(['Kind', 'Text', 'Position', 'Size', 'Anchor', 'Tone', 'Locked', 'Card', 'PageID', 'LayerID', 'ZIndex']);
const PAGE_KEYS = new Set(['Name', 'Order', 'Size', 'BackgroundToken']);
const LAYER_KEYS = new Set(['PageID', 'Name', 'Order', 'Visible', 'Locked']);
const DOC_KEYS = new Set(['Title', 'Description', 'Direction', 'DefaultRouting', 'GridSize', 'ShowGrid', 'Preset', 'Theme', 'SemanticModel', 'Metadata']);

function fail(code: DiagramOperationErrorCode, message: string): never { throw new OperationError(code, message); }
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ref = (s: OpStage, id: string): string => (typeof id === 'string' ? (s.tempIDs.Get(id) ?? id) : id);
const optRef = (s: OpStage, id: string | null | undefined): string | null | undefined => (typeof id === 'string' && id ? ref(s, id) : id);
const validId = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && !UNSAFE.has(v.trim()) && !/[\x00-\x1f]/.test(v);

function requireIndexed<T extends { ID: string }>(map: DiagramIdMap<T>, id: string, label: string): T {
    if (typeof id !== 'string' || !id.trim()) fail('invalid-operation', `Invalid ${label} ID "${String(id)}"`);
    const item = map.Get(id);
    if (!item) fail('not-found', `${label} "${id}" not found`);
    return item;
}

function copyOpPayload<T>(stage: OpStage, value: T): T {
    return stage.skipProbe ? cloneNormalizedDoc(value) : (CopyDiagramData({ v: value }) as { v: T }).v;
}

function syncStageIndexes(stage: OpStage, recordRetired = false): void {
    stage.usedIDs.Clear();
    stage.pagesById.Clear();
    stage.layersById.Clear();
    stage.nodesById.Clear();
    stage.edgesById.Clear();
    stage.groupsById.Clear();
    stage.annotationsById.Clear();
    const recordId = (id: string) => {
        stage.usedIDs.Add(id);
        if (recordRetired) stage.retiredIDs.Add(id);
    };
    recordId(stage.doc.ID);
    for (const p of stage.doc.Pages ?? []) { stage.pagesById.Set(p.ID, p); recordId(p.ID); }
    for (const l of stage.doc.Layers ?? []) { stage.layersById.Set(l.ID, l); recordId(l.ID); }
    for (const n of stage.doc.Nodes) { stage.nodesById.Set(n.ID, n); recordId(n.ID); }
    for (const e of stage.doc.Edges) { stage.edgesById.Set(e.ID, e); recordId(e.ID); }
    for (const g of stage.doc.Groups) { stage.groupsById.Set(g.ID, g); recordId(g.ID); }
    for (const a of stage.doc.Annotations ?? []) { stage.annotationsById.Set(a.ID, a); recordId(a.ID); }
}

function createOpStage(
    doc: DiagramDocument,
    options: DiagramOperationOptions,
    isInverse: boolean,
    skipProbe: boolean,
): OpStage {
    const stage: OpStage = {
        doc,
        usedIDs: new DiagramIdSet(),
        pagesById: new DiagramIdMap(),
        layersById: new DiagramIdMap(),
        nodesById: new DiagramIdMap(),
        edgesById: new DiagramIdMap(),
        groupsById: new DiagramIdMap(),
        annotationsById: new DiagramIdMap(),
        tempIDs: new DiagramIdMap(),
        allocatedIDs: {},
        retiredIDs: new DiagramIdSet(),
        warnings: [],
        options,
        isInverse,
        skipProbe,
    };
    syncStageIndexes(stage, true);
    if (options.ReservedIDs) for (const id of options.ReservedIDs) stage.retiredIDs.Add(id);
    return stage;
}

function addIndexedItem<T extends { ID: string }>(stage: OpStage, list: T[], map: DiagramIdMap<T>, item: T): void {
    list.push(item);
    map.Set(item.ID, item);
    stage.usedIDs.Add(item.ID);
}

function removeIndexedItem<T extends { ID: string }>(stage: OpStage, list: T[], map: DiagramIdMap<T>, item: T): void {
    const idx = list.lastIndexOf(item);
    if (idx >= 0) list.splice(idx, 1);
    map.Delete(item.ID);
    stage.usedIDs.Delete(item.ID);
}

function removeManyIndexed<T extends { ID: string }>(
    stage: OpStage,
    list: T[],
    map: DiagramIdMap<T>,
    removed: readonly T[],
    removedSet: DiagramIdSet,
): T[] {
    for (const item of removed) {
        map.Delete(item.ID);
        stage.usedIDs.Delete(item.ID);
    }
    return list.filter((item) => !removedSet.Has(item.ID));
}

function sameData(left: unknown, right: unknown): boolean {
    if (left === right) return true;
    if (typeof left === 'number' && typeof right === 'number') return left === 0 && right === 0;
    if (Array.isArray(left) && Array.isArray(right)) {
        return left.length === right.length && left.every((value, i) => sameData(value, right[i]));
    }
    if (!isRecord(left) || !isRecord(right)) return false;
    const leftKeys = Object.keys(left).filter((k) => left[k] !== undefined);
    const rightKeys = Object.keys(right).filter((k) => right[k] !== undefined);
    return leftKeys.length === rightKeys.length && leftKeys.every((k) => Object.hasOwn(right, k) && sameData(left[k], right[k]));
}

function samePlainValue(actual: unknown, expected: unknown): boolean {
    if (actual === expected) return true;
    if (typeof actual === 'number' && typeof expected === 'number') return actual === 0 && expected === 0;
    if (actual === null || expected === null || typeof actual !== 'object' || typeof expected !== 'object') return false;
    if (Array.isArray(expected)) {
        if (!Array.isArray(actual) || actual.length !== expected.length || Object.keys(actual).length !== actual.length) return false;
        for (let i = 0; i < actual.length; i++) {
            const desc = Object.getOwnPropertyDescriptor(actual, i);
            if (!desc || !('value' in desc) || !samePlainValue(desc.value, expected[i])) return false;
        }
        return true;
    }
    if (Array.isArray(actual) || actual instanceof Map || actual instanceof Set || actual instanceof Date) return false;
    const actualKeys = Object.keys(actual);
    const expRec = expected as Record<string, unknown>;
    let matched = 0;
    for (let i = 0; i < actualKeys.length; i++) {
        const k = actualKeys[i]!;
        if (UNSAFE.has(k)) return false;
        const desc = Object.getOwnPropertyDescriptor(actual, k);
        if (!desc || !('value' in desc)) return false;
        if (desc.value === undefined) continue;
        if (!Object.hasOwn(expRec, k) || expRec[k] === undefined || !samePlainValue(desc.value, expRec[k])) return false;
        matched++;
    }
    let expectedCount = 0;
    for (const k of Object.keys(expRec)) if (expRec[k] !== undefined) expectedCount++;
    return matched === expectedCount;
}

function isPlainJsonTree(value: unknown): boolean {
    if (value === null || typeof value === 'boolean' || typeof value === 'string') return true;
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value !== 'object') return false;
    if (Array.isArray(value)) {
        if (Object.keys(value).length !== value.length) return false;
        for (let i = 0; i < value.length; i++) {
            const desc = Object.getOwnPropertyDescriptor(value, i);
            if (!desc || !('value' in desc) || !isPlainJsonTree(desc.value)) return false;
        }
        return true;
    }
    if (value instanceof Map || value instanceof Set || value instanceof Date) return false;
    for (const k of Object.keys(value)) {
        if (UNSAFE.has(k)) return false;
        const desc = Object.getOwnPropertyDescriptor(value, k);
        if (!desc || !('value' in desc)) return false;
        if (desc.value !== undefined && !isPlainJsonTree(desc.value)) return false;
    }
    return true;
}

function cloneNormalizedDoc<T>(value: T): T {
    const cloneFn = (globalThis as GlobalWithStructuredClone).structuredClone;
    return typeof cloneFn === 'function' ? cloneFn(value) : CloneDiagramValue(value);
}

function toWireOrderedSnapshot(doc: DiagramDocument): DiagramDocument {
    const snapshot = DiagramWireSnapshot(doc);
    return {
        ...snapshot,
        ...(snapshot.Pages && { Pages: snapshot.Pages.slice().sort(CompareDiagramOrder) }),
        ...(snapshot.Layers && { Layers: snapshot.Layers.slice().sort(CompareDiagramOrder) }),
    };
}

function readPlainOrderedCollection(raw: unknown): Array<{ ID: string; Order?: number; ZIndex?: number }> | null {
    if (!Array.isArray(raw) || Object.keys(raw).length !== raw.length) return null;
    const out: Array<{ ID: string; Order?: number; ZIndex?: number }> = [];
    for (let i = 0; i < raw.length; i++) {
        const desc = Object.getOwnPropertyDescriptor(raw, i);
        if (!desc || !('value' in desc) || !isRecord(desc.value)) return null;
        const idDesc = Object.getOwnPropertyDescriptor(desc.value, 'ID');
        if (!idDesc || !('value' in idDesc) || typeof idDesc.value !== 'string') return null;
        out.push(desc.value as { ID: string; Order?: number; ZIndex?: number });
    }
    return out.sort(CompareDiagramOrder);
}

function samePlainWireDoc(actual: unknown, expected: DiagramDocument): boolean {
    if (!isRecord(actual) || actual instanceof Map || actual instanceof Set || actual instanceof Date) return false;
    const orderedKeys = new Set(['Pages', 'Layers', 'Nodes', 'Edges', 'Groups', 'Annotations']);
    const expRec = expected as unknown as Record<string, unknown>;
    let matched = 0;
    for (const k of Object.keys(actual)) {
        if (UNSAFE.has(k)) return false;
        const desc = Object.getOwnPropertyDescriptor(actual, k);
        if (!desc || !('value' in desc)) return false;
        if (desc.value === undefined) continue;
        if (k === 'Annotations' && Array.isArray(desc.value) && desc.value.length === 0 && Object.keys(desc.value).length === 0 && !expected.Annotations?.length) {
            continue;
        }
        if (!Object.hasOwn(expRec, k) || expRec[k] === undefined) return false;
        if (orderedKeys.has(k)) {
            const sortedActual = readPlainOrderedCollection(desc.value);
            if (!sortedActual || !samePlainValue(sortedActual, expRec[k])) return false;
        } else if (!samePlainValue(desc.value, expRec[k])) {
            return false;
        }
        matched++;
    }
    let expectedCount = 0;
    for (const k of Object.keys(expRec)) {
        if (expRec[k] === undefined) continue;
        if (k === 'Annotations' && Array.isArray(expRec[k]) && (expRec[k] as unknown[]).length === 0) continue;
        expectedCount++;
    }
    return matched === expectedCount;
}

function diffNormalizedDocuments(previous: DiagramDocument, current: DiagramDocument): { Added: string[]; Changed: string[]; Removed: string[] } {
    const collect = (doc: DiagramDocument): DiagramIdMap<{ ID: string }> => {
        const items = new DiagramIdMap<{ ID: string }>();
        for (const item of [...(doc.Pages ?? []), ...(doc.Layers ?? []), ...doc.Nodes, ...doc.Edges, ...doc.Groups, ...(doc.Annotations ?? [])]) {
            items.Set(item.ID, item);
        }
        return items;
    };
    const from = collect(previous);
    const to = collect(current);
    const Added: string[] = [];
    const Changed: string[] = [];
    const Removed: string[] = [];
    for (const item of from.Values()) if (!to.Has(item.ID)) Removed.push(item.ID);
    for (const item of to.Values()) {
        const before = from.Get(item.ID);
        if (!before) Added.push(item.ID);
        else if (!sameData({ ...before, ID: item.ID }, item)) Changed.push(item.ID);
    }
    return { Added, Changed, Removed };
}

function hex32(n: number): string {
    return (n >>> 0).toString(16).padStart(8, '0');
}

function fmix32(h: number): number {
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    return (h ^ (h >>> 16)) >>> 0;
}

/** Computes a deterministic 128-bit canonical revision hash directly over an already-normalized wire document using 32-bit Math.imul arithmetic. */
function computeNormalizedRevision(normalized: DiagramDocument): string {
    let h0 = 0x811c9dc5;
    let h1 = 0x9e3779b9;
    let h2 = 0x85ebca6b;
    let h3 = 0xc2b2ae35;
    let pos = 0;
    const mix = (v: number): void => {
        const x = v | 0;
        pos = (pos + 1) | 0;
        h0 = Math.imul(h0 ^ x, 0x01000193);
        h1 = Math.imul(h1 ^ Math.imul((x + pos) | 0, 0x85ebca6b), 0x01000193);
        h2 = Math.imul(h2 ^ ((x << 13) | (x >>> 19)) ^ h0, 0x1b873593);
        h3 = Math.imul(h3 ^ ((x << 7) | (x >>> 25)) ^ h1, 0xcc9e2d51);
    };
    const feedString = (s: string): void => {
        const len = s.length;
        mix(0x53);
        mix(len);
        let i = 0;
        for (; i + 1 < len; i += 2) mix(s.charCodeAt(i) | (s.charCodeAt(i + 1) << 16));
        if (i < len) mix(s.charCodeAt(i));
    };
    const visit = (value: unknown, isRoot: boolean): void => {
        if (value === null) { mix(0x5a); return; }
        switch (typeof value) {
            case 'boolean': mix(value ? 0x54 : 0x46); return;
            case 'number':
                FLOAT64_SCRATCH[0] = value === 0 ? 0 : value;
                mix(0x4e);
                mix(UINT32_SCRATCH[0]!);
                mix(UINT32_SCRATCH[1]!);
                return;
            case 'string': feedString(value); return;
            case 'object': {
                if (Array.isArray(value)) {
                    mix(0x5b);
                    mix(value.length);
                    for (let i = 0; i < value.length; i++) visit(value[i] === undefined ? null : value[i], false);
                    mix(0x5d);
                    return;
                }
                const rec = value as Record<string, unknown>;
                const keys = Object.keys(rec);
                if (keys.length > 1) keys.sort();
                mix(0x7b);
                let count = 0;
                for (let i = 0; i < keys.length; i++) {
                    const k = keys[i]!;
                    const v = rec[k];
                    if (v === undefined) continue;
                    if (isRoot && k === 'Annotations' && (!Array.isArray(v) || v.length === 0)) continue;
                    count++;
                    feedString(k);
                    visit(v, false);
                }
                mix(count);
                mix(0x7d);
                return;
            }
            default: mix(0x55);
        }
    };
    visit(normalized, true);
    h0 = fmix32(h0 ^ h2 ^ pos);
    h1 = fmix32(h1 ^ h3 ^ h0);
    h2 = fmix32(h2 ^ h0 ^ h1);
    h3 = fmix32(h3 ^ h1 ^ h2);
    return `dg-rev-${hex32(h0)}${hex32(h1)}${hex32(h2)}${hex32(h3)}`;
}

/** Computes a deterministic 128-bit canonical revision hash over the normalized v2 wire document. */
export function ComputeDiagramRevision(doc: DiagramDocument, maxTokens?: number): string {
    return computeNormalizedRevision(NormalizeDiagramDocument(doc, { wire: true, maxTokens }));
}

function freshProbeId(base: string, avoid: DiagramIdSet): string {
    let id = base;
    let n = 0;
    while (avoid.Has(id)) id = `${base}-${++n}`;
    avoid.Add(id);
    return id;
}

function formatProbeMessage(path: string, message: string, label?: string): string {
    if (!label) return message;
    const rewritten = path.replace(/^\$\.(?:Nodes|Edges|Groups|Annotations|Pages|Layers)\[\d+\]/, () => label);
    if (rewritten !== path) {
        const detail = message.startsWith(`${path}: `) ? message.slice(path.length + 2) : message;
        return `${rewritten}: ${detail}`;
    }
    return `${label}: ${message}`;
}

function runShapeProbe(stage: OpStage, probeDoc: DiagramDocument, label?: string): void {
    if (stage.skipProbe) return;
    const issues: DiagramValidationIssue[] = [];
    try {
        NormalizeDiagramDocument(probeDoc, { issues, maxTokens: stage.options.MaxTokens });
    } catch (error) {
        if (error instanceof DiagramModelError) {
            fail('validation-failed', formatProbeMessage(error.Path, error.message, label));
        }
        throw error;
    }
    const shapeIssue = issues.find(
        (issue) => issue.Code === 'invalid-geometry' || (issue.Code === 'duplicate-id' && issue.Path?.includes('.Ports[')),
    );
    if (shapeIssue) {
        fail('validation-failed', formatProbeMessage(shapeIssue.Path ?? '$', shapeIssue.Message, label));
    }
}

function validatePlacedProbe(
    stage: OpStage,
    kind: 'Nodes' | 'Edges' | 'Groups' | 'Annotations',
    item: DiagramNode | DiagramEdge | DiagramGroup | DiagramAnnotation,
    label: string,
): void {
    if (stage.skipProbe) return;
    const avoid = new DiagramIdSet([item.ID]);
    const docID = freshProbeId('probe-doc', avoid);
    const pageID = freshProbeId('probe-page', avoid);
    const layerID = freshProbeId('probe-layer', avoid);
    const probe: DiagramDocument = {
        SchemaVersion: 2,
        ID: docID,
        Pages: [{ ID: pageID, Name: 'p', Order: 0 }],
        Layers: [{ ID: layerID, PageID: pageID, Name: 'l', Order: 0, Visible: true, Locked: false }],
        Nodes: [],
        Edges: [],
        Groups: [],
    };
    if (kind === 'Nodes') probe.Nodes = [{ ...(item as DiagramNode), PageID: pageID, LayerID: layerID }];
    else if (kind === 'Edges') probe.Edges = [{ ...(item as DiagramEdge), PageID: pageID, LayerID: layerID }];
    else if (kind === 'Groups') probe.Groups = [{ ...(item as DiagramGroup), PageID: pageID, LayerID: layerID }];
    else probe.Annotations = [{ ...(item as DiagramAnnotation), PageID: pageID, LayerID: layerID }];
    runShapeProbe(stage, probe, label);
}

function validateCardProbe(stage: OpStage, ownerLabel: string, card: DiagramCard): void {
    if (stage.skipProbe) return;
    runShapeProbe(
        stage,
        {
            SchemaVersion: 2,
            ID: 'probe-doc',
            Pages: [{ ID: 'probe-page', Name: 'p', Order: 0 }],
            Layers: [{ ID: 'probe-layer', PageID: 'probe-page', Name: 'l', Order: 0, Visible: true, Locked: false }],
            Nodes: [{
                ID: 'probe-node', Kind: 'card', Label: 'x', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 60 },
                Ports: [], PageID: 'probe-page', LayerID: 'probe-layer', Card: card,
            }],
            Edges: [],
            Groups: [],
        },
        ownerLabel,
    );
}

function validatePageProbe(stage: OpStage, page: DiagramPage, layer?: DiagramLayer): void {
    if (stage.skipProbe) return;
    const avoid = new DiagramIdSet([page.ID]);
    const docID = freshProbeId('probe-doc', avoid);
    const dummyLayer: DiagramLayer = {
        ID: freshProbeId('probe-layer', avoid), PageID: page.ID, Name: 'l', Order: 0, Visible: true, Locked: false,
    };
    runShapeProbe(
        stage,
        { SchemaVersion: 2, ID: docID, Pages: [page], Layers: [dummyLayer], Nodes: [], Edges: [], Groups: [] },
        `Page "${page.ID}"`,
    );
    if (layer) validateLayerProbe(stage, layer);
}

function validateLayerProbe(stage: OpStage, layer: DiagramLayer): void {
    if (stage.skipProbe) return;
    const avoid = new DiagramIdSet([layer.ID, layer.PageID]);
    const docID = freshProbeId('probe-doc', avoid);
    runShapeProbe(
        stage,
        {
            SchemaVersion: 2,
            ID: docID,
            Pages: [{ ID: layer.PageID, Name: 'p', Order: 0 }],
            Layers: [layer],
            Nodes: [],
            Edges: [],
            Groups: [],
        },
        `Layer "${layer.ID}"`,
    );
}

function validateDocumentProbe(stage: OpStage): void {
    if (stage.skipProbe) return;
    const avoid = new DiagramIdSet([stage.doc.ID]);
    const pageID = freshProbeId('probe-page', avoid);
    const layerID = freshProbeId('probe-layer', avoid);
    const { Pages: _p, Layers: _l, Nodes: _n, Edges: _e, Groups: _g, Annotations: _a, ...header } = stage.doc;
    runShapeProbe(
        stage,
        {
            ...header,
            SchemaVersion: 2,
            Pages: [{ ID: pageID, Name: 'p', Order: 0 }],
            Layers: [{ ID: layerID, PageID: pageID, Name: 'l', Order: 0, Visible: true, Locked: false }],
            Nodes: [],
            Edges: [],
            Groups: [],
        },
    );
}

function enrichWholeGraphError(doc: DiagramDocument, error: unknown, maxTokens?: number): string {
    const raw = error instanceof Error ? error.message : String(error);
    if (!(error instanceof DiagramModelError)) return raw;
    const issues = ValidateDiagramDocument(doc, maxTokens);
    const matched = issues.find((issue) => issue.Severity === 'error' && issue.Path === error.Path)
        ?? issues.find((issue) => issue.Severity === 'error');
    const elementID = matched?.ElementID;
    return elementID && !raw.includes(elementID) ? `Element "${elementID}" (${raw})` : raw;
}

function allocateId(stage: OpStage, prefix: DiagramIdPrefix, explicitID?: string, tempID?: string): string {
    const checkCandidate = (id: unknown): string => {
        if (!validId(id)) fail('invalid-operation', `Invalid identifier "${String(id)}"`);
        if (stage.usedIDs.Has(id) || stage.tempIDs.Has(id)) fail('duplicate-id', `Duplicate diagram ID "${id}"`);
        if (!stage.options.AllowReservedIDs && stage.retiredIDs.Has(id)) fail('reused-id', `Cannot reuse diagram ID "${id}"`);
        return id;
    };
    const pick = (): string => {
        if (stage.options.AllocateID) return checkCandidate(stage.options.AllocateID(prefix, tempID));
        let id = CreateDiagramId(prefix);
        while (stage.usedIDs.Has(id) || stage.tempIDs.Has(id) || (!stage.options.AllowReservedIDs && stage.retiredIDs.Has(id))) {
            id = CreateDiagramId(prefix);
        }
        return id;
    };
    if (tempID !== undefined) {
        if (!validId(tempID)) fail('invalid-operation', `Invalid TempID "${String(tempID)}"`);
        if (stage.tempIDs.Has(tempID) || stage.usedIDs.Has(tempID)) fail('duplicate-id', `Duplicate TempID "${tempID}"`);
        if (explicitID !== undefined && !DiagramIdsEqual(explicitID, tempID)) fail('invalid-operation', 'Cannot supply both TempID and a different ID');
        const id = pick();
        stage.tempIDs.Set(tempID, id);
        stage.allocatedIDs[tempID] = id;
        stage.usedIDs.Add(id);
        stage.retiredIDs.Add(id);
        return id;
    }
    const id = explicitID !== undefined ? checkCandidate(explicitID) : pick();
    stage.usedIDs.Add(id);
    stage.retiredIDs.Add(id);
    return id;
}

function assertLayerUnlocked(stage: OpStage, layerID: string | undefined, label: string): DiagramLayer {
    const layer = typeof layerID === 'string' && layerID ? stage.layersById.Get(layerID) : undefined;
    if (!layer) fail('invalid-placement', `Missing layer "${String(layerID)}" for ${label}`);
    if (layer.Locked) fail('locked', `Cannot modify ${label} on locked layer "${layer.ID}"`);
    return layer;
}

function assertGroupUnlocked(stage: OpStage, groupID: string | null | undefined, action: string): void {
    if (!groupID) return;
    const group = stage.groupsById.Get(groupID);
    if (!group) return;
    assertLayerUnlocked(stage, group.LayerID, group.ID);
    if (group.Locked) fail('locked', `Cannot ${action} locked group "${group.ID}"`);
}

function assertMutable(
    stage: OpStage,
    item: { ID: string; LayerID?: string; Locked?: boolean },
    patch?: Record<string, unknown>,
    clear?: readonly string[],
): void {
    assertLayerUnlocked(stage, item.LayerID, item.ID);
    if (!item.Locked) return;
    const unlocks = patch?.Locked === false || Boolean(clear?.includes('Locked'));
    if (unlocks) {
        const rec = item as Record<string, unknown>;
        const patchNoOp = Object.keys(patch ?? {}).every((k) => k === 'Locked' || sameData(patch![k], rec[k]));
        const clearNoOp = (clear ?? []).every((k) => k === 'Locked' || rec[k] === undefined);
        if (patchNoOp && clearNoOp) return;
    }
    fail('locked', `Cannot modify locked element "${item.ID}"`);
}

function resolvePlacement(stage: OpStage, reqPage?: string, reqLayer?: string, inherited?: { PageID?: string; LayerID?: string }) {
    const layer = reqLayer ? stage.layersById.Get(reqLayer) : undefined;
    if (reqLayer && !layer) fail('invalid-placement', `Unknown layer "${reqLayer}"`);
    const pageID = reqPage ?? layer?.PageID ?? inherited?.PageID ?? stage.doc.Pages![0]!.ID;
    const page = typeof pageID === 'string' && pageID ? stage.pagesById.Get(pageID) : undefined;
    if (!page) fail('invalid-placement', `Unknown page "${String(reqPage)}"`);
    if (layer && !DiagramIdsEqual(layer.PageID, page.ID)) fail('invalid-placement', `Layer "${layer.ID}" is not on page "${page.ID}"`);
    const inheritedL = !layer && inherited?.LayerID && DiagramIdsEqual(inherited.PageID, page.ID)
        ? stage.layersById.Get(inherited.LayerID)
        : undefined;
    let target = layer ?? inheritedL;
    if (!target) {
        const layers = stage.doc.Layers!.filter((l) => DiagramIdsEqual(l.PageID, page.ID));
        target = layers.find((l) => l.Visible && !l.Locked) ?? layers.find((l) => !l.Locked);
    }
    if (!target) fail('locked', `No unlocked layer available on page "${page.ID}"`);
    assertLayerUnlocked(stage, target.ID, 'destination');
    return { PageID: reqPage ? reqPage.trim() : page.ID, LayerID: reqLayer ? reqLayer.trim() : target.ID };
}

function checkPatch(patch: unknown, allowed: ReadonlySet<string>, allowId = false): Record<string, unknown> {
    if (!isRecord(patch)) fail('invalid-operation', 'Payload must be a plain object');
    for (const key of Object.keys(patch)) {
        if (UNSAFE.has(key)) fail('invalid-operation', `Unsafe property "${key}"`);
        if ((!allowId || key !== 'ID') && (IMMUTABLE.has(key) || key.startsWith('__mj_'))) fail('immutable-field', `Field "${key}" is immutable`);
        if (!(allowId && key === 'ID') && !allowed.has(key)) fail('invalid-operation', `Unsupported field "${key}"`);
    }
    return { ...patch };
}

function parseUpdate(rawChanges: unknown, rawClear: unknown, allowed: ReadonlySet<string>): { Patch: Record<string, unknown>; Clear: string[] } {
    if (rawChanges === undefined && rawClear === undefined) fail('invalid-operation', 'Update operation must provide Changes or Clear');
    const Patch = rawChanges === undefined ? {} : checkPatch(rawChanges, allowed);
    const clearSet = new Set<string>();
    for (const key of Object.keys(Patch)) {
        if (Patch[key] === undefined) {
            clearSet.add(key);
            delete Patch[key];
        }
    }
    if (rawClear !== undefined) {
        if (!Array.isArray(rawClear)) fail('invalid-operation', 'Clear must be an array of field names');
        for (const key of rawClear) {
            if (typeof key !== 'string') fail('invalid-operation', 'Clear entries must be field name strings');
            if (UNSAFE.has(key)) fail('invalid-operation', `Unsafe property "${key}"`);
            if (IMMUTABLE.has(key) || key.startsWith('__mj_')) fail('immutable-field', `Field "${key}" is immutable`);
            if (!allowed.has(key)) fail('invalid-operation', `Unsupported field "${key}"`);
            if (Object.hasOwn(Patch, key)) fail('invalid-operation', `Cannot both set and clear field "${key}"`);
            clearSet.add(key);
        }
    }
    return { Patch, Clear: [...clearSet] };
}

function applyFields(
    stage: OpStage,
    target: Record<string, unknown>,
    patch: Record<string, unknown>,
    clear: readonly string[] = [],
): { Changes: Record<string, unknown>; Clear: string[] } {
    const Changes: Record<string, unknown> = {};
    const Clear: string[] = [];
    for (const key of Object.keys(patch)) {
        if (target[key] === undefined) Clear.push(key);
        else Changes[key] = CloneDiagramValue(target[key]);
        target[key] = stage.skipProbe
            ? cloneNormalizedDoc(patch[key])
            : (CopyDiagramData({ [key]: patch[key] }) as Record<string, unknown>)[key];
    }
    for (const key of clear) {
        if (target[key] === undefined) Clear.push(key);
        else Changes[key] = CloneDiagramValue(target[key]);
        delete target[key];
    }
    return { Changes, Clear };
}

function makeUpdateOp(
    type: 'update_node' | 'update_edge' | 'update_group' | 'update_annotation' | 'update_page' | 'update_document',
    id: string | null,
    changes: Record<string, unknown>,
    clear: readonly string[],
): DiagramOperation {
    switch (type) {
        case 'update_node':
            return {
                Type: 'update_node',
                NodeID: id!,
                Changes: changes as Partial<Omit<DiagramNode, 'ID'>>,
                ...(clear.length ? { Clear: clear as Array<keyof Omit<DiagramNode, 'ID'>> } : {}),
            };
        case 'update_edge':
            return {
                Type: 'update_edge',
                EdgeID: id!,
                Changes: changes as Partial<Omit<DiagramEdge, 'ID'>>,
                ...(clear.length ? { Clear: clear as Array<keyof Omit<DiagramEdge, 'ID'>> } : {}),
            };
        case 'update_group':
            return {
                Type: 'update_group',
                GroupID: id!,
                Changes: changes as Partial<Omit<DiagramGroup, 'ID'>>,
                ...(clear.length ? { Clear: clear as Array<keyof Omit<DiagramGroup, 'ID'>> } : {}),
            };
        case 'update_annotation':
            return {
                Type: 'update_annotation',
                AnnotationID: id!,
                Changes: changes as Partial<Omit<DiagramAnnotation, 'ID'>>,
                ...(clear.length ? { Clear: clear as Array<keyof Omit<DiagramAnnotation, 'ID'>> } : {}),
            };
        case 'update_page':
            return {
                Type: 'update_page',
                PageID: id!,
                Changes: changes as Partial<Omit<DiagramPage, 'ID'>>,
                ...(clear.length ? { Clear: clear as Array<keyof Omit<DiagramPage, 'ID'>> } : {}),
            };
        case 'update_document':
            return {
                Type: 'update_document',
                Changes: changes as DiagramDocumentPatch,
                ...(clear.length ? { Clear: clear as Array<keyof DiagramDocumentPatch> } : {}),
            };
    }
}

function updatePlaced(
    stage: OpStage,
    item: { ID: string; PageID?: string; LayerID?: string; Locked?: boolean },
    rawChanges: unknown,
    rawClear: unknown,
    allowed: ReadonlySet<string>,
    type: 'update_node' | 'update_edge' | 'update_group' | 'update_annotation',
    normalizeRefs?: (patch: Record<string, unknown>, clear: readonly string[]) => void,
): DiagramOperation[] {
    const { Patch: patch, Clear: clear } = parseUpdate(rawChanges, rawClear, allowed);
    if (clear.includes('PageID')) fail('invalid-placement', 'PageID cannot be cleared');
    if (clear.includes('LayerID')) fail('invalid-placement', 'LayerID cannot be cleared');
    normalizeRefs?.(patch, clear);
    if (type === 'update_edge') assertLayerUnlocked(stage, item.LayerID, item.ID);
    else assertMutable(stage, item, patch, clear);
    const wasLocked = item.Locked === true;
    const priorChanges: Record<string, unknown> = {};
    const priorClear: string[] = [];
    if (Object.hasOwn(patch, 'PageID') || Object.hasOwn(patch, 'LayerID')) {
        const reqP = Object.hasOwn(patch, 'PageID')
            ? (typeof patch.PageID === 'string' ? ref(stage, patch.PageID) : fail('invalid-placement', 'PageID cannot be cleared')) : undefined;
        const reqL = Object.hasOwn(patch, 'LayerID')
            ? (typeof patch.LayerID === 'string' ? ref(stage, patch.LayerID) : fail('invalid-placement', 'LayerID cannot be cleared')) : undefined;
        const next = resolvePlacement(stage, reqP ?? (reqL ? undefined : item.PageID), reqL, item);
        if (item.PageID === undefined) priorClear.push('PageID');
        else priorChanges.PageID = item.PageID;
        if (item.LayerID === undefined) priorClear.push('LayerID');
        else priorChanges.LayerID = item.LayerID;
        item.PageID = next.PageID;
        item.LayerID = next.LayerID;
        delete patch.PageID;
        delete patch.LayerID;
    }
    const applied = applyFields(stage, item as unknown as Record<string, unknown>, patch, clear);
    Object.assign(priorChanges, applied.Changes);
    priorClear.push(...applied.Clear);
    const hasNonLockPrior = Object.keys(priorChanges).some((k) => k !== 'Locked') || priorClear.some((k) => k !== 'Locked');
    if (type !== 'update_edge' && !wasLocked && item.Locked === true && hasNonLockPrior) {
        const unlockOp = priorClear.includes('Locked')
            ? makeUpdateOp(type, item.ID, {}, ['Locked'])
            : makeUpdateOp(type, item.ID, { Locked: priorChanges.Locked }, []);
        const restChanges = { ...priorChanges };
        delete restChanges.Locked;
        return [unlockOp, makeUpdateOp(type, item.ID, restChanges, priorClear.filter((k) => k !== 'Locked'))];
    }
    return [makeUpdateOp(type, item.ID, priorChanges, priorClear)];
}

function cleanupReferences(stage: OpStage, removed: DiagramIdSet): DiagramOperation[] {
    const restores: DiagramOperation[] = [];
    for (const note of stage.doc.Annotations ?? []) {
        if (removed.Has(note.ID) || !note.Anchor || note.Anchor.Kind === 'canvas' || note.Anchor.Kind === 'bound-record' || !removed.Has(note.Anchor.ElementID)) continue;
        assertMutable(stage, note);
        restores.push({ Type: 'update_annotation', AnnotationID: note.ID, Changes: { Anchor: CloneDiagramValue(note.Anchor) } });
        delete note.Anchor;
    }
    if (stage.doc.SemanticModel) {
        const before = CloneDiagramValue(stage.doc.SemanticModel);
        const retained = { Has: (id: string) => !removed.Has(id) };
        PruneDiagramSemanticModel(stage.doc.SemanticModel, { Nodes: retained, Edges: retained, Groups: retained, Annotations: retained });
        if (!sameData(before, stage.doc.SemanticModel)) {
            restores.push({ Type: 'update_document', Changes: { SemanticModel: before } });
        }
    }
    return restores;
}

function checkNoGroupCycle(stage: OpStage, groupID: string, parentGroupID: string | null | undefined): void {
    if (!parentGroupID) return;
    const visited = new DiagramIdSet([groupID]);
    for (let cur: string | null | undefined = parentGroupID; cur; cur = stage.groupsById.Get(cur)?.ParentGroupID) {
        if (visited.Has(cur)) fail('invalid-reference', `Cyclic parent group hierarchy involving "${groupID}"`);
        visited.Add(cur);
    }
}

function applyNodeOp(stage: OpStage, op: Extract<DiagramOperation, { Type: 'add_node' | 'update_node' | 'delete_node' }>): DiagramOperation[] {
    if (op.Type === 'add_node') {
        const raw = copyOpPayload(stage, checkPatch(op.Node, NODE_KEYS, true) as DiagramNewNode);
        const id = allocateId(stage, 'node', raw.ID, op.TempID);
        if (raw.GroupID !== undefined && raw.GroupID !== null && typeof raw.GroupID !== 'string') fail('validation-failed', `Node "${id}".GroupID: invalid identifier`);
        if (raw.PageID !== undefined && typeof raw.PageID !== 'string') fail('validation-failed', `Node "${id}".PageID: invalid identifier`);
        if (raw.LayerID !== undefined && typeof raw.LayerID !== 'string') fail('validation-failed', `Node "${id}".LayerID: invalid identifier`);
        if (raw.TargetPageID !== undefined && typeof raw.TargetPageID !== 'string') fail('validation-failed', `Node "${id}".TargetPageID: invalid identifier`);
        const groupID = optRef(stage, raw.GroupID);
        const parent = groupID ? stage.groupsById.Get(groupID) : undefined;
        if (!stage.isInverse && groupID && !parent) fail('invalid-reference', `Missing group "${groupID}"`);
        assertGroupUnlocked(stage, groupID, 'add node to');
        const placement = resolvePlacement(stage, optRef(stage, raw.PageID) ?? undefined, optRef(stage, raw.LayerID) ?? undefined, parent);
        if (!stage.isInverse && parent && !DiagramIdsEqual(parent.LayerID, placement.LayerID)) {
            fail('invalid-placement', `Node "${id}" must share layer with group`);
        }
        const node: DiagramNode = {
            ...raw, ID: id, Kind: raw.Kind === undefined ? 'process' : raw.Kind, Ports: raw.Ports === undefined ? [] : raw.Ports,
            GroupID: groupID, TargetPageID: optRef(stage, raw.TargetPageID) ?? undefined, ...placement,
        };
        validatePlacedProbe(stage, 'Nodes', node, `Node "${id}"`);
        addIndexedItem(stage, stage.doc.Nodes, stage.nodesById, node);
        return [
            ...(node.Locked ? [{ Type: 'update_node' as const, NodeID: id, Changes: { Locked: false } }] : []),
            { Type: 'delete_node', NodeID: id, CascadeEdges: false },
        ];
    }
    const node = requireIndexed(stage.nodesById, ref(stage, op.NodeID), 'Node');
    if (op.Type === 'update_node') {
        const inv = updatePlaced(stage, node, op.Changes, op.Clear, NODE_KEYS, 'update_node', (p, clear) => {
            if (typeof p.GroupID === 'string') {
                const gid = ref(stage, p.GroupID);
                p.GroupID = gid;
                if (!stage.isInverse && !stage.groupsById.Has(gid)) fail('invalid-reference', `Missing group "${gid}"`);
            }
            if (Object.hasOwn(p, 'GroupID') || clear.includes('GroupID')) {
                const nextG = clear.includes('GroupID') ? undefined : (p.GroupID as string | null | undefined);
                const same = (!node.GroupID && !nextG) || DiagramIdsEqual(node.GroupID, nextG);
                if (!same) {
                    assertGroupUnlocked(stage, node.GroupID, 'remove node from');
                    assertGroupUnlocked(stage, nextG, 'add node to');
                }
            }
            if (typeof p.TargetPageID === 'string') {
                const pid = ref(stage, p.TargetPageID);
                p.TargetPageID = pid;
                if (!stage.isInverse && !stage.pagesById.Has(pid)) fail('invalid-reference', `Missing target page "${pid}"`);
            }
        });
        validatePlacedProbe(stage, 'Nodes', node, `Node "${node.ID}"`);
        return inv;
    }
    if (op.CascadeEdges !== undefined && typeof op.CascadeEdges !== 'boolean') fail('invalid-operation', 'CascadeEdges must be a boolean');
    assertMutable(stage, node);
    assertGroupUnlocked(stage, node.GroupID, 'delete member of');
    const incident = stage.doc.Edges.filter((e) => DiagramIdsEqual(e.SourceNodeID, node.ID) || DiagramIdsEqual(e.TargetNodeID, node.ID));
    if (incident.length && !op.CascadeEdges) fail('has-incident-edges', `Node "${node.ID}" has incident edges; pass CascadeEdges: true`);
    for (const e of incident) assertLayerUnlocked(stage, e.LayerID, e.ID);
    const removed = new DiagramIdSet([node.ID, ...incident.map((e) => e.ID)]);
    const restores = cleanupReferences(stage, removed);
    const savedNode = CloneDiagramValue(node);
    const savedEdges = CloneDiagramValue(incident);
    removeIndexedItem(stage, stage.doc.Nodes, stage.nodesById, node);
    if (incident.length > 0) {
        stage.doc.Edges = removeManyIndexed(stage, stage.doc.Edges, stage.edgesById, incident, removed);
    }
    return [{ Type: 'add_node', Node: savedNode }, ...savedEdges.map((e): DiagramOperation => ({ Type: 'add_edge', Edge: e })), ...restores];
}

function applyEdgeOp(stage: OpStage, op: Extract<DiagramOperation, { Type: 'add_edge' | 'update_edge' | 'delete_edge' }>): DiagramOperation[] {
    if (op.Type === 'add_edge') {
        const raw = copyOpPayload(stage, checkPatch(op.Edge, EDGE_KEYS, true) as DiagramNewEdge);
        const id = allocateId(stage, 'edge', raw.ID, op.TempID);
        if (typeof raw.SourceNodeID !== 'string' || typeof raw.TargetNodeID !== 'string') {
            fail('validation-failed', `Edge "${id}" requires string SourceNodeID and TargetNodeID`);
        }
        if (raw.PageID !== undefined && typeof raw.PageID !== 'string') fail('validation-failed', `Edge "${id}".PageID: invalid identifier`);
        if (raw.LayerID !== undefined && typeof raw.LayerID !== 'string') fail('validation-failed', `Edge "${id}".LayerID: invalid identifier`);
        const srcID = ref(stage, raw.SourceNodeID).trim();
        const tgtID = ref(stage, raw.TargetNodeID).trim();
        const src = stage.nodesById.Get(srcID);
        const tgt = stage.nodesById.Get(tgtID);
        if (!stage.isInverse) {
            if (!src || !tgt) fail('invalid-reference', `Edge "${id}" references missing endpoint`);
            if (!DiagramIdsEqual(src.PageID, tgt.PageID)) fail('invalid-placement', `Edge "${id}" cannot span pages`);
        }
        const preferred = raw.LayerID
            ? undefined
            : [src?.LayerID, tgt?.LayerID].find((l) => {
                  const layer = l ? stage.layersById.Get(l) : undefined;
                  return layer?.Visible && !layer.Locked;
              });
        const placement = resolvePlacement(stage, optRef(stage, raw.PageID) ?? src?.PageID, optRef(stage, raw.LayerID) ?? preferred);
        const edge: DiagramEdge = { ...raw, ID: id, SourceNodeID: srcID, TargetNodeID: tgtID, ...placement };
        validatePlacedProbe(stage, 'Edges', edge, `Edge "${id}"`);
        addIndexedItem(stage, stage.doc.Edges, stage.edgesById, edge);
        return [{ Type: 'delete_edge', EdgeID: id }];
    }
    const edge = requireIndexed(stage.edgesById, ref(stage, op.EdgeID), 'Edge');
    if (op.Type === 'update_edge') {
        const inv = updatePlaced(stage, edge, op.Changes, op.Clear, EDGE_KEYS, 'update_edge', (p) => {
            if (typeof p.SourceNodeID === 'string') {
                const sid = ref(stage, p.SourceNodeID);
                p.SourceNodeID = sid;
                if (!stage.isInverse && !stage.nodesById.Has(sid)) fail('invalid-reference', `Missing source node "${sid}"`);
            }
            if (typeof p.TargetNodeID === 'string') {
                const tid = ref(stage, p.TargetNodeID);
                p.TargetNodeID = tid;
                if (!stage.isInverse && !stage.nodesById.Has(tid)) fail('invalid-reference', `Missing target node "${tid}"`);
            }
        });
        validatePlacedProbe(stage, 'Edges', edge, `Edge "${edge.ID}"`);
        return inv;
    }
    assertLayerUnlocked(stage, edge.LayerID, edge.ID);
    const restores = cleanupReferences(stage, new DiagramIdSet([edge.ID]));
    const saved = CloneDiagramValue(edge);
    removeIndexedItem(stage, stage.doc.Edges, stage.edgesById, edge);
    return [{ Type: 'add_edge', Edge: saved }, ...restores];
}

function applyGroupOp(stage: OpStage, op: Extract<DiagramOperation, { Type: 'add_group' | 'update_group' | 'delete_group' }>): DiagramOperation[] {
    if (op.Type === 'add_group') {
        const raw = copyOpPayload(stage, checkPatch(op.Group, GROUP_KEYS, true) as DiagramNewGroup);
        const id = allocateId(stage, 'group', raw.ID, op.TempID);
        if (raw.ParentGroupID !== undefined && raw.ParentGroupID !== null && typeof raw.ParentGroupID !== 'string') {
            fail('validation-failed', `Group "${id}".ParentGroupID: invalid identifier`);
        }
        if (raw.PageID !== undefined && typeof raw.PageID !== 'string') fail('validation-failed', `Group "${id}".PageID: invalid identifier`);
        if (raw.LayerID !== undefined && typeof raw.LayerID !== 'string') fail('validation-failed', `Group "${id}".LayerID: invalid identifier`);
        const parentID = optRef(stage, raw.ParentGroupID);
        const parent = parentID ? stage.groupsById.Get(parentID) : undefined;
        if (!stage.isInverse && parentID && !parent) fail('invalid-reference', `Missing parent group "${parentID}"`);
        assertGroupUnlocked(stage, parentID, 'add child group to');
        if (op.MemberIDs !== undefined && !Array.isArray(op.MemberIDs)) fail('invalid-operation', 'MemberIDs must be an array');
        const memberNodes: DiagramNode[] = [];
        const memberGroups: DiagramGroup[] = [];
        const seen = new DiagramIdSet();
        for (const rawM of op.MemberIDs ?? []) {
            const mID = ref(stage, rawM);
            if (seen.Has(mID) || DiagramIdsEqual(mID, id)) fail('invalid-operation', `Duplicate or self member "${mID}"`);
            seen.Add(mID);
            const n = stage.nodesById.Get(mID);
            const g = !n ? stage.groupsById.Get(mID) : undefined;
            if (!n && !g) fail('not-found', `Group member "${mID}" not found`);
            if (n) {
                assertMutable(stage, n);
                assertGroupUnlocked(stage, n.GroupID, 'remove member from');
                memberNodes.push(n);
            } else {
                assertMutable(stage, g!);
                assertGroupUnlocked(stage, g!.ParentGroupID, 'remove member from');
                memberGroups.push(g!);
            }
        }
        const inherited = parent ?? memberNodes[0] ?? memberGroups[0];
        const placement = resolvePlacement(stage, optRef(stage, raw.PageID) ?? undefined, optRef(stage, raw.LayerID) ?? undefined, inherited);
        if (!stage.isInverse) {
            if (parent && !DiagramIdsEqual(parent.LayerID, placement.LayerID)) fail('invalid-placement', `Group "${id}" must share layer with parent`);
            for (const m of [...memberNodes, ...memberGroups]) {
                if (!DiagramIdsEqual(m.LayerID, placement.LayerID)) fail('invalid-placement', `Member "${m.ID}" is on a different layer`);
            }
        }
        const group: DiagramGroup = { ...raw, ID: id, Kind: raw.Kind === undefined ? 'group' : raw.Kind, ParentGroupID: parentID, ...placement };
        validatePlacedProbe(stage, 'Groups', group, `Group "${id}"`);
        addIndexedItem(stage, stage.doc.Groups, stage.groupsById, group);
        if (!stage.isInverse) checkNoGroupCycle(stage, id, parentID);
        const memberRestores: DiagramOperation[] = [];
        for (const n of memberNodes) {
            memberRestores.push(
                n.GroupID === undefined
                    ? { Type: 'update_node', NodeID: n.ID, Changes: {}, Clear: ['GroupID'] }
                    : { Type: 'update_node', NodeID: n.ID, Changes: { GroupID: n.GroupID } },
            );
            n.GroupID = id;
        }
        for (const g of memberGroups) {
            memberRestores.push(
                g.ParentGroupID === undefined
                    ? { Type: 'update_group', GroupID: g.ID, Changes: {}, Clear: ['ParentGroupID'] }
                    : { Type: 'update_group', GroupID: g.ID, Changes: { ParentGroupID: g.ParentGroupID } },
            );
            g.ParentGroupID = id;
            if (!stage.isInverse) checkNoGroupCycle(stage, g.ID, id);
        }
        return [
            ...(group.Locked ? [{ Type: 'update_group' as const, GroupID: id, Changes: { Locked: false } }] : []),
            ...memberRestores,
            { Type: 'delete_group', GroupID: id, Mode: 'ungroup' },
        ];
    }
    const group = requireIndexed(stage.groupsById, ref(stage, op.GroupID), 'Group');
    if (op.Type === 'update_group') {
        const inv = updatePlaced(stage, group, op.Changes, op.Clear, GROUP_KEYS, 'update_group', (p, clear) => {
            if (typeof p.ParentGroupID === 'string') {
                const pgid = ref(stage, p.ParentGroupID);
                p.ParentGroupID = pgid;
                if (!stage.isInverse && !stage.groupsById.Has(pgid)) {
                    fail('invalid-reference', `Missing parent group "${pgid}"`);
                }
            }
            if (Object.hasOwn(p, 'ParentGroupID') || clear.includes('ParentGroupID')) {
                const nextP = clear.includes('ParentGroupID') ? undefined : (p.ParentGroupID as string | null | undefined);
                const same = (!group.ParentGroupID && !nextP) || DiagramIdsEqual(group.ParentGroupID, nextP);
                if (!same) {
                    assertGroupUnlocked(stage, group.ParentGroupID, 'remove child group from');
                    assertGroupUnlocked(stage, nextP, 'add child group to');
                }
            }
        });
        if (!stage.isInverse) checkNoGroupCycle(stage, group.ID, group.ParentGroupID);
        validatePlacedProbe(stage, 'Groups', group, `Group "${group.ID}"`);
        return inv;
    }
    const mode = op.Mode ?? 'ungroup';
    if (mode !== 'ungroup' && mode !== 'delete-members') {
        fail('invalid-operation', `Invalid delete_group Mode "${String(op.Mode)}"`);
    }
    return deleteGroup(stage, group, mode);
}

function deleteGroup(stage: OpStage, group: DiagramGroup, mode: 'ungroup' | 'delete-members'): DiagramOperation[] {
    assertMutable(stage, group);
    assertGroupUnlocked(stage, group.ParentGroupID, 'remove child group from');
    if (mode === 'ungroup') {
        const childNodes = stage.doc.Nodes.filter((n) => DiagramIdsEqual(n.GroupID, group.ID));
        const childGroups = stage.doc.Groups.filter((g) => DiagramIdsEqual(g.ParentGroupID, group.ID));
        for (const item of [...childNodes, ...childGroups]) assertMutable(stage, item);
        const restores = cleanupReferences(stage, new DiagramIdSet([group.ID]));
        const saved = CloneDiagramValue(group);
        const childGroupRestores = childGroups.map((g): DiagramOperation => ({
            Type: 'update_group', GroupID: g.ID, Changes: { ParentGroupID: g.ParentGroupID },
        }));
        const childNodeRestores = childNodes.map((n): DiagramOperation => ({
            Type: 'update_node', NodeID: n.ID, Changes: { GroupID: n.GroupID },
        }));
        for (const n of childNodes) n.GroupID = null;
        for (const g of childGroups) g.ParentGroupID = null;
        removeIndexedItem(stage, stage.doc.Groups, stage.groupsById, group);
        return [{ Type: 'add_group', Group: saved }, ...childGroupRestores, ...childNodeRestores, ...restores];
    }
    const childrenByParent = new DiagramIdMap<DiagramGroup[]>();
    for (const g of stage.doc.Groups) {
        if (!g.ParentGroupID) continue;
        const children = childrenByParent.Get(g.ParentGroupID) ?? [];
        children.push(g);
        childrenByParent.Set(g.ParentGroupID, children);
    }
    const orderedGroups: DiagramGroup[] = [group];
    const groupIds = new DiagramIdSet([group.ID]);
    for (let i = 0; i < orderedGroups.length; i++) {
        for (const child of childrenByParent.Get(orderedGroups[i]!.ID) ?? []) {
            if (!groupIds.Has(child.ID)) {
                groupIds.Add(child.ID);
                orderedGroups.push(child);
            }
        }
    }
    const memberNodes = stage.doc.Nodes.filter((n) => n.GroupID && groupIds.Has(n.GroupID));
    const nodeIds = new DiagramIdSet(memberNodes.map((n) => n.ID));
    const incident = stage.doc.Edges.filter((e) => nodeIds.Has(e.SourceNodeID) || nodeIds.Has(e.TargetNodeID));
    for (const item of [...orderedGroups, ...memberNodes]) assertMutable(stage, item);
    for (const e of incident) assertLayerUnlocked(stage, e.LayerID, e.ID);
    const removed = new DiagramIdSet([...orderedGroups.map((g) => g.ID), ...memberNodes.map((n) => n.ID), ...incident.map((e) => e.ID)]);
    const restores = cleanupReferences(stage, removed);
    const savedG = CloneDiagramValue(orderedGroups);
    const savedN = CloneDiagramValue(memberNodes);
    const savedE = CloneDiagramValue(incident);
    stage.doc.Groups = removeManyIndexed(stage, stage.doc.Groups, stage.groupsById, orderedGroups, groupIds);
    if (memberNodes.length > 0) {
        stage.doc.Nodes = removeManyIndexed(stage, stage.doc.Nodes, stage.nodesById, memberNodes, nodeIds);
    }
    if (incident.length > 0) {
        stage.doc.Edges = removeManyIndexed(stage, stage.doc.Edges, stage.edgesById, incident, removed);
    }
    return [
        ...savedG.map((g): DiagramOperation => ({ Type: 'add_group', Group: g })),
        ...savedN.map((n): DiagramOperation => ({ Type: 'add_node', Node: n })),
        ...savedE.map((e): DiagramOperation => ({ Type: 'add_edge', Edge: e })),
        ...restores,
    ];
}

function applyAnnotationOp(
    stage: OpStage,
    op: Extract<DiagramOperation, { Type: 'add_annotation' | 'update_annotation' | 'delete_annotation' }>,
): DiagramOperation[] {
    const resolveAnchor = (a: unknown): DiagramAnchor | undefined => {
        if (a === undefined) return undefined;
        if (!isRecord(a)) return a as DiagramAnchor;
        const next: Record<string, unknown> = { ...a };
        if (typeof next.PageID === 'string') next.PageID = ref(stage, next.PageID);
        if (next.Kind !== 'canvas' && typeof next.ElementID === 'string') next.ElementID = ref(stage, next.ElementID);
        return next as unknown as DiagramAnchor;
    };
    if (op.Type === 'add_annotation') {
        const raw = copyOpPayload(stage, checkPatch(op.Annotation, NOTE_KEYS, true) as DiagramNewAnnotation);
        const id = allocateId(stage, 'annotation', raw.ID, op.TempID);
        if (raw.PageID !== undefined && typeof raw.PageID !== 'string') fail('validation-failed', `Annotation "${id}".PageID: invalid identifier`);
        if (raw.LayerID !== undefined && typeof raw.LayerID !== 'string') fail('validation-failed', `Annotation "${id}".LayerID: invalid identifier`);
        const placement = resolvePlacement(stage, optRef(stage, raw.PageID) ?? undefined, optRef(stage, raw.LayerID) ?? undefined);
        const note: DiagramAnnotation = { ...raw, ID: id, Anchor: resolveAnchor(raw.Anchor), ...placement };
        validatePlacedProbe(stage, 'Annotations', note, `Annotation "${id}"`);
        addIndexedItem(stage, (stage.doc.Annotations ??= []), stage.annotationsById, note);
        return [
            ...(note.Locked ? [{ Type: 'update_annotation' as const, AnnotationID: id, Changes: { Locked: false } }] : []),
            { Type: 'delete_annotation', AnnotationID: id },
        ];
    }
    const note = requireIndexed(stage.annotationsById, ref(stage, op.AnnotationID), 'Annotation');
    if (op.Type === 'update_annotation') {
        const inv = updatePlaced(stage, note, op.Changes, op.Clear, NOTE_KEYS, 'update_annotation', (p) => {
            if (isRecord(p.Anchor)) p.Anchor = resolveAnchor(p.Anchor as DiagramAnchor);
        });
        validatePlacedProbe(stage, 'Annotations', note, `Annotation "${note.ID}"`);
        return inv;
    }
    assertMutable(stage, note);
    const restores = cleanupReferences(stage, new DiagramIdSet([note.ID]));
    const saved = CloneDiagramValue(note);
    const list = stage.doc.Annotations ?? [];
    removeIndexedItem(stage, list, stage.annotationsById, note);
    if (list.length === 0) delete stage.doc.Annotations;
    return [{ Type: 'add_annotation', Annotation: saved }, ...restores];
}

function applyCardOp(stage: OpStage, op: Extract<DiagramOperation, { Type: 'upsert_card' | 'remove_card' }>): DiagramOperation[] {
    if (Boolean(op.NodeID) === Boolean(op.AnnotationID)) fail('invalid-operation', 'Specify exactly one of NodeID or AnnotationID');
    const target = op.NodeID
        ? requireIndexed(stage.nodesById, ref(stage, op.NodeID), 'Node')
        : requireIndexed(stage.annotationsById, ref(stage, op.AnnotationID!), 'Annotation');
    assertMutable(stage, target);
    if (!stage.isInverse && op.Type === 'upsert_card' && op.AnnotationID && (target as DiagramAnnotation).Kind !== 'callout') {
        fail('invalid-operation', 'Only callout annotations support cards');
    }
    const prior = target.Card ? CloneDiagramValue(target.Card) : undefined;
    const sel = op.NodeID ? { NodeID: target.ID } : { AnnotationID: target.ID };
    if (op.Type === 'upsert_card') {
        if (!isRecord(op.Card)) fail('invalid-operation', 'Card must be a plain object');
        const nextCard = copyOpPayload(stage, op.Card);
        validateCardProbe(stage, op.NodeID ? `Node "${target.ID}"` : `Annotation "${target.ID}"`, nextCard);
        target.Card = nextCard;
        return [prior ? { Type: 'upsert_card', ...sel, Card: prior } : { Type: 'remove_card', ...sel }];
    }
    delete target.Card;
    return prior ? [{ Type: 'upsert_card', ...sel, Card: prior }] : [];
}

type RelocatableItem = { ID: string; PageID?: string; LayerID?: string; ZIndex?: number };
type RelocateEntry = {
    item: RelocatableItem;
    rank: number;
    type: 'update_group' | 'update_edge' | 'update_node' | 'update_annotation';
};

function computeRelocatedZIndices(
    count: number,
    destItems: readonly RelocatableItem[],
    placement: 'above' | 'below',
): number[] {
    const zValues = new Array<number>(count);
    if (placement === 'below' && destItems.length > 0) {
        let cursor = Infinity;
        for (const item of destItems) cursor = Math.min(cursor, item.ZIndex ?? 0);
        for (let i = count - 1; i >= 0; i--) {
            const next = cursor - Math.max(1, Math.abs(cursor) * Number.EPSILON);
            if (!Number.isFinite(next) || next >= cursor) fail('invalid-operation', 'Cannot rebase ZIndex below destination layer range');
            zValues[i] = next;
            cursor = next;
        }
        return zValues;
    }
    let cursor = destItems.length > 0 ? -Infinity : -1;
    for (const item of destItems) cursor = Math.max(cursor, item.ZIndex ?? 0);
    for (let i = 0; i < count; i++) {
        const next = cursor + Math.max(1, Math.abs(cursor) * Number.EPSILON);
        if (!Number.isFinite(next) || next <= cursor) fail('invalid-operation', 'Cannot rebase ZIndex above destination layer range');
        zValues[i] = next;
        cursor = next;
    }
    return zValues;
}

function relocateItems(
    stage: OpStage,
    match: (item: { PageID?: string; LayerID?: string }) => boolean,
    dest: { PageID?: string; LayerID: string; Placement: 'above' | 'below' },
    orderedLayers: DiagramLayer[],
): DiagramOperation[] {
    const groups = stage.doc.Groups.filter(match);
    const edges = stage.doc.Edges.filter(match);
    const nodes = stage.doc.Nodes.filter(match);
    const notes = (stage.doc.Annotations ?? []).filter(match);
    for (const item of [...groups, ...nodes, ...notes]) assertMutable(stage, item);
    for (const e of edges) assertLayerUnlocked(stage, e.LayerID, e.ID);
    const moved: RelocateEntry[] = [
        ...groups.map((item): RelocateEntry => ({ item, rank: 0, type: 'update_group' })),
        ...edges.map((item): RelocateEntry => ({ item, rank: 1, type: 'update_edge' })),
        ...nodes.map((item): RelocateEntry => ({ item, rank: 2, type: 'update_node' })),
        ...notes.map((item): RelocateEntry => ({ item, rank: 3, type: 'update_annotation' })),
    ];
    if (moved.length === 0) return [];
    moved.sort(DiagramPaintComparator(orderedLayers));
    const destItems = [
        ...stage.doc.Groups, ...stage.doc.Edges, ...stage.doc.Nodes, ...(stage.doc.Annotations ?? []),
    ].filter((item) => !match(item) && DiagramIdsEqual(item.LayerID, dest.LayerID));
    const nextZ = computeRelocatedZIndices(moved.length, destItems, dest.Placement);
    const restores: DiagramOperation[] = [];
    for (let i = 0; i < moved.length; i++) {
        const { item, type } = moved[i]!;
        const z = nextZ[i]!;
        const changes: Record<string, unknown> = { LayerID: item.LayerID, ...(dest.PageID && { PageID: item.PageID }) };
        const clear: string[] = [];
        if (item.ZIndex === undefined) clear.push('ZIndex');
        else if (item.ZIndex !== z) changes.ZIndex = item.ZIndex;
        if (type === 'update_annotation' && dest.PageID) {
            const a = item as unknown as DiagramAnnotation;
            if (a.Anchor) { changes.Anchor = CloneDiagramValue(a.Anchor); a.Anchor.PageID = dest.PageID; }
        }
        restores.push(makeUpdateOp(type, item.ID, changes, clear));
        if (dest.PageID) item.PageID = dest.PageID;
        item.LayerID = dest.LayerID;
        item.ZIndex = z;
    }
    return restores;
}

function applyPageOp(stage: OpStage, op: Extract<DiagramOperation, { Type: 'add_page' | 'update_page' | 'delete_page' }>): DiagramOperation[] {
    if (op.Type === 'add_page') {
        const raw = copyOpPayload(stage, checkPatch(op.Page, PAGE_KEYS, true) as DiagramNewPage);
        const pageID = allocateId(stage, 'page', raw.ID, op.TempID);
        const page: DiagramPage = { ...raw, ID: pageID };
        const lRaw = op.DefaultLayer
            ? copyOpPayload(stage, checkPatch(op.DefaultLayer, LAYER_KEYS, true) as Omit<DiagramNewLayer, 'PageID'> & { PageID?: string })
            : undefined;
        let layerPageID = pageID;
        if (lRaw?.PageID !== undefined) {
            if (!validId(lRaw.PageID)) fail('validation-failed', `Invalid DefaultLayer.PageID "${String(lRaw.PageID)}"`);
            const resolvedLayerPage = ref(stage, lRaw.PageID).trim();
            if (!DiagramIdsEqual(resolvedLayerPage, pageID)) fail('invalid-placement', 'DefaultLayer.PageID must match page ID');
            layerPageID = resolvedLayerPage;
        }
        const layer: DiagramLayer = {
            ID: allocateId(stage, 'layer', lRaw?.ID, op.DefaultLayerTempID),
            PageID: layerPageID,
            Name: lRaw?.Name === undefined ? 'Layer 1' : lRaw.Name,
            Order: lRaw?.Order === undefined ? 0 : lRaw.Order,
            Visible: lRaw?.Visible === undefined ? true : lRaw.Visible,
            Locked: lRaw?.Locked === undefined ? false : lRaw.Locked,
        };
        validatePageProbe(stage, page, layer);
        addIndexedItem(stage, stage.doc.Pages!, stage.pagesById, page);
        addIndexedItem(stage, stage.doc.Layers!, stage.layersById, layer);
        return [
            ...(layer.Locked ? [{ Type: 'upsert_layer' as const, Layer: { ...CloneDiagramValue(layer), Locked: false } }] : []),
            { Type: 'delete_page', PageID: pageID },
        ];
    }
    const page = requireIndexed(stage.pagesById, ref(stage, op.PageID), 'Page');
    if (op.Type === 'update_page') {
        const { Patch, Clear } = parseUpdate(op.Changes, op.Clear, PAGE_KEYS);
        const prior = applyFields(stage, page as unknown as Record<string, unknown>, Patch, Clear);
        validatePageProbe(stage, page);
        return [makeUpdateOp('update_page', page.ID, prior.Changes, prior.Clear)];
    }
    if (stage.doc.Pages!.length <= 1) fail('last-page', 'Cannot delete the last page');
    const pageLayers = stage.doc.Layers!.filter((l) => DiagramIdsEqual(l.PageID, page.ID));
    for (const l of pageLayers) if (l.Locked) fail('locked', `Page "${page.ID}" contains locked layer "${l.ID}"`);
    const onPage = (item: { PageID?: string }) => DiagramIdsEqual(item.PageID, page.ID);
    const hasContent = [...stage.doc.Nodes, ...stage.doc.Edges, ...stage.doc.Groups, ...(stage.doc.Annotations ?? [])].some(onPage);
    const extRefs = stage.doc.Nodes.filter((n) => !onPage(n) && n.Kind === 'page-reference' && DiagramIdsEqual(n.TargetPageID, page.ID));
    const restores: DiagramOperation[] = [];
    if (op.MoveToPageID !== undefined && !validId(op.MoveToPageID)) fail('invalid-operation', `Invalid MoveToPageID "${String(op.MoveToPageID)}"`);
    if (op.MoveToLayerID !== undefined && !validId(op.MoveToLayerID)) fail('invalid-operation', `Invalid MoveToLayerID "${String(op.MoveToLayerID)}"`);
    if (hasContent || op.MoveToPageID !== undefined) {
        if (op.MoveToPageID === undefined) fail('nonempty-page', `Cannot delete nonempty page "${page.ID}" without MoveToPageID`);
        const destPageID = ref(stage, op.MoveToPageID);
        if (DiagramIdsEqual(destPageID, page.ID)) fail('invalid-placement', 'Cannot relocate page onto itself');
        const dest = resolvePlacement(stage, destPageID, optRef(stage, op.MoveToLayerID) ?? undefined);
        for (const n of stage.doc.Nodes) {
            if (onPage(n) && n.Kind === 'page-reference' && DiagramIdsEqual(n.TargetPageID, dest.PageID)) {
                fail('invalid-reference', `Page reference "${n.ID}" would target its own page`);
            }
        }
        const orderedLayers = stage.doc.Layers!.slice().sort(CompareDiagramOrder);
        restores.push(...relocateItems(stage, onPage, { ...dest, Placement: 'above' }, orderedLayers));
        for (const r of extRefs) {
            if (DiagramIdsEqual(r.PageID, dest.PageID)) fail('invalid-reference', `Page reference "${r.ID}" would target its own page`);
            assertMutable(stage, r);
            restores.push({ Type: 'update_node', NodeID: r.ID, Changes: { TargetPageID: r.TargetPageID } });
            r.TargetPageID = dest.PageID;
        }
    } else if (extRefs.length) fail('invalid-reference', `Page "${page.ID}" is targeted by page-reference "${extRefs[0]!.ID}"`);
    const savedPage = CloneDiagramValue(page);
    const [firstLayer, ...extraLayers] = CloneDiagramValue(pageLayers);
    removeIndexedItem(stage, stage.doc.Pages!, stage.pagesById, page);
    const removedLayerIds = new DiagramIdSet(pageLayers.map((l) => l.ID));
    stage.doc.Layers = removeManyIndexed(stage, stage.doc.Layers!, stage.layersById, pageLayers, removedLayerIds);
    return [
        { Type: 'add_page', Page: savedPage, DefaultLayer: firstLayer! },
        ...extraLayers.map((l): DiagramOperation => ({ Type: 'upsert_layer', Layer: l })),
        ...restores,
    ];
}

function applyLayerOp(stage: OpStage, op: Extract<DiagramOperation, { Type: 'upsert_layer' | 'delete_layer' }>): DiagramOperation[] {
    if (op.Type === 'upsert_layer') {
        const raw = copyOpPayload(stage, checkPatch(op.Layer, LAYER_KEYS, true) as DiagramNewLayer);
        if (typeof raw.PageID !== 'string') fail('validation-failed', 'Layer requires string PageID');
        const pageID = ref(stage, raw.PageID);
        if (!stage.pagesById.Has(pageID)) fail('invalid-placement', `Unknown page "${pageID}"`);
        const existing = raw.ID ? stage.layersById.Get(ref(stage, raw.ID)) : undefined;
        if (existing) {
            if (op.TempID !== undefined) fail('duplicate-id', `Cannot supply TempID when updating layer "${existing.ID}"`);
            if (!DiagramIdsEqual(existing.PageID, pageID)) fail('immutable-field', 'Cannot move layer across pages');
            const prior = CloneDiagramValue(existing);
            const otherChanged = raw.Name !== existing.Name || raw.Order !== existing.Order || raw.Visible !== existing.Visible;
            if (existing.Locked && !(raw.Locked === false && !otherChanged)) fail('locked', `Cannot modify locked layer "${existing.ID}"`);
            const nextLayer: DiagramLayer = { ID: existing.ID, PageID: existing.PageID, Name: raw.Name, Order: raw.Order, Visible: raw.Visible, Locked: raw.Locked };
            validateLayerProbe(stage, nextLayer);
            Object.assign(existing, { Name: raw.Name, Order: raw.Order, Visible: raw.Visible, Locked: raw.Locked });
            return !prior.Locked && existing.Locked && otherChanged
                ? [{ Type: 'upsert_layer', Layer: { ...CloneDiagramValue(existing), Locked: false } }, { Type: 'upsert_layer', Layer: prior }]
                : [{ Type: 'upsert_layer', Layer: prior }];
        }
        const id = allocateId(stage, 'layer', raw.ID, op.TempID);
        const layer: DiagramLayer = { ...raw, ID: id, PageID: pageID };
        validateLayerProbe(stage, layer);
        addIndexedItem(stage, stage.doc.Layers!, stage.layersById, layer);
        return [
            ...(layer.Locked ? [{ Type: 'upsert_layer' as const, Layer: { ...CloneDiagramValue(layer), Locked: false } }] : []),
            { Type: 'delete_layer', LayerID: id },
        ];
    }
    const layer = assertLayerUnlocked(stage, ref(stage, op.LayerID), 'layer');
    if (stage.doc.Layers!.filter((l) => DiagramIdsEqual(l.PageID, layer.PageID)).length <= 1) fail('last-layer', 'Cannot delete last layer on page');
    const onLayer = (item: { LayerID?: string }) => DiagramIdsEqual(item.LayerID, layer.ID);
    const restores: DiagramOperation[] = [];
    if (op.MoveToLayerID !== undefined && !validId(op.MoveToLayerID)) fail('invalid-operation', `Invalid MoveToLayerID "${String(op.MoveToLayerID)}"`);
    if ([...stage.doc.Nodes, ...stage.doc.Edges, ...stage.doc.Groups, ...(stage.doc.Annotations ?? [])].some(onLayer)) {
        if (op.MoveToLayerID === undefined) fail('nonempty-layer', `Cannot delete nonempty layer "${layer.ID}" without MoveToLayerID`);
        const destID = ref(stage, op.MoveToLayerID);
        if (DiagramIdsEqual(destID, layer.ID)) fail('invalid-placement', 'Cannot relocate layer onto itself');
        const dest = assertLayerUnlocked(stage, destID, 'destination layer');
        if (!DiagramIdsEqual(dest.PageID, layer.PageID)) fail('invalid-placement', 'MoveToLayerID must belong to the same page');
        const orderedLayers = stage.doc.Layers!.slice().sort(CompareDiagramOrder);
        const srcOrder = orderedLayers.findIndex((l) => DiagramIdsEqual(l.ID, layer.ID));
        const destOrder = orderedLayers.findIndex((l) => DiagramIdsEqual(l.ID, dest.ID));
        restores.push(...relocateItems(stage, onLayer, { LayerID: dest.ID, Placement: srcOrder < destOrder ? 'below' : 'above' }, orderedLayers));
    }
    const saved = CloneDiagramValue(layer);
    removeIndexedItem(stage, stage.doc.Layers!, stage.layersById, layer);
    return [{ Type: 'upsert_layer', Layer: saved }, ...restores];
}

function applyMoveOp(stage: OpStage, op: Extract<DiagramOperation, { Type: 'move_elements' }>): DiagramOperation[] {
    if (op.SnapToGrid !== undefined && (!Number.isFinite(op.SnapToGrid) || op.SnapToGrid <= 0)) fail('invalid-operation', 'Invalid SnapToGrid');
    if (op.IncludeGroupMembers !== undefined && typeof op.IncludeGroupMembers !== 'boolean') {
        fail('invalid-operation', 'IncludeGroupMembers must be a boolean');
    }
    const pt = (p: DiagramPoint): DiagramPoint => {
        if (!isRecord(p) || !Number.isFinite(p.X) || !Number.isFinite(p.Y)) fail('invalid-operation', 'Expected finite point');
        return op.SnapToGrid !== undefined ? SnapPointToGrid(p, op.SnapToGrid) : { X: p.X, Y: p.Y };
    };
    const priorN: Record<string, DiagramPoint> = {};
    const priorG: Record<string, DiagramPoint> = {};
    const priorA: Record<string, DiagramPoint> = {};
    const priorW: Record<string, DiagramPoint[]> = {};
    const extra: DiagramOperation[] = [];
    const gDeltas = new DiagramIdMap<DiagramPoint>();
    const nDeltas = new DiagramIdMap<DiagramPoint>();
    const movedG = new DiagramIdSet();
    const movedN = new DiagramIdSet();
    const explicitE = new DiagramIdSet();
    const moveMap = <T extends { ID: string; LayerID?: string; Locked?: boolean; Position: DiagramPoint }>(
        entries: Record<string, DiagramPoint> | undefined, map: DiagramIdMap<T>, label: string, prior: Record<string, DiagramPoint>,
        deltas?: DiagramIdMap<DiagramPoint>, moved?: DiagramIdSet,
    ) => {
        if (entries !== undefined && !isRecord(entries)) fail('invalid-operation', `${label} positions must be a plain object`);
        const seen = new DiagramIdSet();
        for (const [rawID, rawPt] of Object.entries(entries ?? {})) {
            const item = requireIndexed(map, ref(stage, rawID), label);
            if (seen.Has(item.ID)) fail('invalid-operation', `Duplicate ${label.toLowerCase()} "${item.ID}" in move_elements`);
            seen.Add(item.ID);
            assertMutable(stage, item);
            const next = pt(rawPt);
            prior[item.ID] = { ...item.Position };
            deltas?.Set(item.ID, { X: next.X - item.Position.X, Y: next.Y - item.Position.Y });
            item.Position = next;
            moved?.Add(item.ID);
        }
    };
    moveMap(op.GroupPositions, stage.groupsById, 'Group', priorG, gDeltas, movedG);
    moveMap(op.NodePositions, stage.nodesById, 'Node', priorN, nDeltas, movedN);
    moveMap(op.AnnotationPositions, stage.annotationsById, 'Annotation', priorA);
    if (op.EdgeWaypoints !== undefined && !isRecord(op.EdgeWaypoints)) fail('invalid-operation', 'EdgeWaypoints must be a plain object');
    for (const [rawID, pts] of Object.entries(op.EdgeWaypoints ?? {})) {
        const e = requireIndexed(stage.edgesById, ref(stage, rawID), 'Edge');
        if (explicitE.Has(e.ID)) fail('invalid-operation', `Duplicate edge "${e.ID}" in move_elements`);
        assertLayerUnlocked(stage, e.LayerID, e.ID);
        if (!Array.isArray(pts)) fail('invalid-operation', 'EdgeWaypoints must be arrays');
        if (e.Waypoints === undefined) extra.push({ Type: 'update_edge', EdgeID: e.ID, Changes: {}, Clear: ['Waypoints'] });
        else priorW[e.ID] = CloneDiagramValue(e.Waypoints);
        e.Waypoints = pts.map(pt);
        explicitE.Add(e.ID);
    }
    if (op.IncludeGroupMembers && gDeltas.Size > 0) {
        cascadeGroupMove(stage, gDeltas, nDeltas, movedG, movedN, explicitE, priorG, priorN, priorW);
    }
    const hasMoves = Object.keys(priorN).length + Object.keys(priorG).length + Object.keys(priorA).length + Object.keys(priorW).length > 0;
    const moveBack: DiagramOperation[] = hasMoves
        ? [{
              Type: 'move_elements',
              ...(Object.keys(priorN).length && { NodePositions: priorN }),
              ...(Object.keys(priorG).length && { GroupPositions: priorG }),
              ...(Object.keys(priorA).length && { AnnotationPositions: priorA }),
              ...(Object.keys(priorW).length && { EdgeWaypoints: priorW }),
              IncludeGroupMembers: false,
          }] : [];
    return [...moveBack, ...extra];
}

function cascadeGroupMove(
    stage: OpStage, gDeltas: DiagramIdMap<DiagramPoint>, nDeltas: DiagramIdMap<DiagramPoint>,
    movedG: DiagramIdSet, movedN: DiagramIdSet, explicitE: DiagramIdSet,
    priorG: Record<string, DiagramPoint>, priorN: Record<string, DiagramPoint>, priorW: Record<string, DiagramPoint[]>,
): void {
    const deltaOf = (pID: string | null | undefined): DiagramPoint | undefined => {
        const seen = new DiagramIdSet();
        for (let cur = pID; cur && !seen.Has(cur); cur = stage.groupsById.Get(cur)?.ParentGroupID) {
            seen.Add(cur);
            const d = gDeltas.Get(cur);
            if (d) return d;
        }
        return undefined;
    };
    for (const g of stage.doc.Groups) {
        const d = !movedG.Has(g.ID) ? deltaOf(g.ParentGroupID) : undefined;
        if (!d) continue;
        assertMutable(stage, g);
        priorG[g.ID] = { ...g.Position };
        g.Position = { X: g.Position.X + d.X, Y: g.Position.Y + d.Y };
    }
    for (const n of stage.doc.Nodes) {
        const d = !movedN.Has(n.ID) ? deltaOf(n.GroupID) : undefined;
        if (!d) continue;
        assertMutable(stage, n);
        priorN[n.ID] = { ...n.Position };
        n.Position = { X: n.Position.X + d.X, Y: n.Position.Y + d.Y };
        nDeltas.Set(n.ID, d);
    }
    for (const e of stage.doc.Edges) {
        if (!e.Waypoints?.length || explicitE.Has(e.ID)) continue;
        const ds = nDeltas.Get(e.SourceNodeID);
        const dt = nDeltas.Get(e.TargetNodeID);
        if (!ds || !dt || ds.X !== dt.X || ds.Y !== dt.Y) continue;
        assertLayerUnlocked(stage, e.LayerID, e.ID);
        priorW[e.ID] = CloneDiagramValue(e.Waypoints);
        e.Waypoints = e.Waypoints.map((w) => ({ X: w.X + ds.X, Y: w.Y + ds.Y }));
    }
}

function parseOptionalScopeId(stage: OpStage, raw: unknown, opType: string, field: 'PageID' | 'LayerID'): string | undefined {
    if (raw === undefined) return undefined;
    if (!validId(raw)) fail('invalid-operation', `Invalid ${opType} ${field} "${String(raw)}"`);
    return ref(stage, raw);
}

function parseLayoutOptions(raw: unknown): Omit<DiagramHierarchicalLayoutOptions, 'Direction'> | undefined {
    if (raw === undefined) return undefined;
    if (!isRecord(raw)) fail('invalid-operation', 'auto_layout Options must be a plain object');
    const parsed: Record<string, unknown> = {};
    for (const key of Object.keys(raw)) {
        if (UNSAFE.has(key)) fail('invalid-operation', `Unsafe property "${key}"`);
        if (FORBIDDEN_LAYOUT_OPTION_KEYS.has(key)) {
            fail('invalid-operation', `auto_layout Options cannot specify "${key}"; pass it on the operation`);
        }
        if (!LAYOUT_OPTION_KEYS.has(key)) fail('invalid-operation', `Unsupported auto_layout option "${key}"`);
        const value = raw[key];
        if (value === undefined) continue;
        if (key === 'MeasuredSizes') {
            if (!isRecord(value) || typeof value.Get !== 'function') fail('invalid-operation', 'Invalid auto_layout option "MeasuredSizes"');
            parsed[key] = value;
        } else {
            if (typeof value !== 'number' || !Number.isFinite(value)) fail('invalid-operation', `Invalid auto_layout option "${key}"`);
            parsed[key] = value;
        }
    }
    return parsed as Omit<DiagramHierarchicalLayoutOptions, 'Direction'>;
}

function applyLayoutOp(
    stage: OpStage,
    op: Extract<DiagramOperation, { Type: 'auto_layout' | 'align_nodes' | 'distribute_nodes' | 'auto_size_groups' }>,
): DiagramOperation[] {
    if (op.Type === 'auto_layout' || op.Type === 'auto_size_groups') {
        let direction: DiagramLayoutDirection | undefined;
        let layoutOptions: Omit<DiagramHierarchicalLayoutOptions, 'Direction'> | undefined;
        if (op.Type === 'auto_layout') {
            if (op.Direction !== undefined) {
                direction = NormalizeDiagramLayoutDirection(op.Direction);
                if (!direction) fail('invalid-operation', `Invalid auto_layout Direction "${String(op.Direction)}"`);
            }
            layoutOptions = parseLayoutOptions(op.Options);
        } else if (op.GroupIDs !== undefined && !Array.isArray(op.GroupIDs)) {
            fail('invalid-operation', 'GroupIDs must be an array');
        }
        const pageID = parseOptionalScopeId(stage, op.PageID, op.Type, 'PageID');
        const layerID = parseOptionalScopeId(stage, op.LayerID, op.Type, 'LayerID');
        if (pageID !== undefined && !stage.pagesById.Has(pageID)) fail('not-found', `Page "${pageID}" not found`);
        if (layerID !== undefined) {
            const l = assertLayerUnlocked(stage, layerID, op.Type);
            if (pageID !== undefined && !DiagramIdsEqual(l.PageID, pageID)) fail('invalid-placement', 'LayerID does not belong to PageID');
        }
        const before = cloneNormalizedDoc(stage.doc);
        if (op.Type === 'auto_layout') {
            stage.doc = AutoLayoutDiagramDocument(stage.doc, {
                ...layoutOptions, Direction: direction, PageID: pageID, LayerID: layerID,
            });
            syncStageIndexes(stage);
        } else {
            const groupSet = op.GroupIDs
                ? new DiagramIdSet(op.GroupIDs.map((rawID) => {
                      const g = requireIndexed(stage.groupsById, ref(stage, rawID), 'Group');
                      assertMutable(stage, g);
                      return g.ID;
                  })) : undefined;
            stage.doc.Groups = AutoSizeDiagramGroups(stage.doc, undefined, { PageID: pageID, LayerID: layerID, GroupIDs: groupSet });
            stage.groupsById.Clear();
            for (const g of stage.doc.Groups) stage.groupsById.Set(g.ID, g);
        }
        return diffLayoutInverse(before, stage.doc);
    }
    if (op.Type === 'align_nodes' && (typeof op.Alignment !== 'string' || !ALLOWED_ALIGNMENTS.has(op.Alignment))) {
        fail('invalid-operation', `Invalid align_nodes Alignment "${String(op.Alignment)}"`);
    }
    if (op.Type === 'distribute_nodes' && (typeof op.Axis !== 'string' || !ALLOWED_AXES.has(op.Axis))) {
        fail('invalid-operation', `Invalid distribute_nodes Axis "${String(op.Axis)}"`);
    }
    if (!Array.isArray(op.NodeIDs)) fail('invalid-operation', 'NodeIDs must be an array');
    const seen = new DiagramIdSet();
    const nodes = op.NodeIDs.map((rawID) => {
        const n = requireIndexed(stage.nodesById, ref(stage, rawID), 'Node');
        if (seen.Has(n.ID)) fail('invalid-operation', `Duplicate node "${n.ID}"`);
        seen.Add(n.ID);
        assertMutable(stage, n);
        return n;
    });
    if (nodes.some((n) => !DiagramIdsEqual(n.PageID, nodes[0]!.PageID))) fail('invalid-placement', 'Cannot align or distribute across pages');
    const moved = op.Type === 'align_nodes' ? AlignDiagramNodes(nodes, op.Alignment) : DistributeDiagramNodes(nodes, op.Axis);
    const prior: Record<string, DiagramPoint> = {};
    for (const n of nodes) {
        const next = moved.get(n.ID);
        if (next && (next.X !== n.Position.X || next.Y !== n.Position.Y)) { prior[n.ID] = { ...n.Position }; n.Position = next; }
    }
    return Object.keys(prior).length ? [{ Type: 'move_elements', NodePositions: prior, IncludeGroupMembers: false }] : [];
}

function diffLayoutInverse(before: DiagramDocument, after: DiagramDocument): DiagramOperation[] {
    const inv: DiagramOperation[] = [];
    if (before.Direction !== after.Direction) {
        inv.push(
            before.Direction === undefined
                ? { Type: 'update_document', Changes: {}, Clear: ['Direction'] }
                : { Type: 'update_document', Changes: { Direction: before.Direction } },
        );
    }
    before.Nodes.forEach((b, i) => {
        const a = after.Nodes[i]!;
        if (!sameData(b.Position, a.Position) || !sameData(b.Ports, a.Ports)) {
            inv.push({ Type: 'update_node', NodeID: b.ID, Changes: { Position: b.Position, Ports: b.Ports } });
        }
    });
    before.Edges.forEach((b, i) => {
        const a = after.Edges[i]!;
        const changes: Partial<Omit<DiagramEdge, 'ID'>> = {};
        const clear: Array<keyof Omit<DiagramEdge, 'ID'>> = [];
        if (b.SourceSide !== a.SourceSide) {
            if (b.SourceSide === undefined) clear.push('SourceSide');
            else changes.SourceSide = b.SourceSide;
        }
        if (b.TargetSide !== a.TargetSide) {
            if (b.TargetSide === undefined) clear.push('TargetSide');
            else changes.TargetSide = b.TargetSide;
        }
        if (Object.keys(changes).length || clear.length) {
            inv.push({ Type: 'update_edge', EdgeID: b.ID, Changes: changes, ...(clear.length ? { Clear: clear } : {}) });
        }
    });
    before.Groups.forEach((b, i) => {
        const a = after.Groups[i]!;
        if (!sameData(b.Position, a.Position) || !sameData(b.Size, a.Size)) {
            inv.push({ Type: 'update_group', GroupID: b.ID, Changes: { Position: b.Position, Size: b.Size } });
        }
    });
    return inv;
}

function resolveSemanticId(stage: OpStage, id: string): string {
    const allocated = stage.tempIDs.Get(id);
    return allocated !== undefined ? CanonicalDiagramKey(allocated) : id;
}

function resolveSemanticMap(
    stage: OpStage,
    map: unknown,
    transformValue?: (value: unknown) => unknown,
): unknown {
    if (!isRecord(map)) return map;
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(map)) {
        const mapped = resolveSemanticId(stage, key);
        if (Object.hasOwn(next, mapped)) fail('invalid-operation', `Duplicate semantic model key "${mapped}"`);
        next[mapped] = transformValue ? transformValue(value) : value;
    }
    return next;
}

function resolveSemanticModel(stage: OpStage, raw: unknown): unknown {
    const model = copyOpPayload(stage, raw);
    if (!isRecord(model) || typeof model.Kind !== 'string' || stage.tempIDs.Size === 0) return model;
    switch (model.Kind) {
        case 'er':
            if (Object.hasOwn(model, 'Entities')) model.Entities = resolveSemanticMap(stage, model.Entities);
            return model;
        case 'class':
            if (Object.hasOwn(model, 'Classes')) model.Classes = resolveSemanticMap(stage, model.Classes);
            if (Object.hasOwn(model, 'Relationships')) model.Relationships = resolveSemanticMap(stage, model.Relationships);
            return model;
        case 'flowchart':
            if (Object.hasOwn(model, 'Directions')) model.Directions = resolveSemanticMap(stage, model.Directions);
            return model;
        case 'sequence':
            if (Array.isArray(model.Participants)) {
                model.Participants = model.Participants.map((id) => (typeof id === 'string' ? resolveSemanticId(stage, id) : id));
            }
            if (Array.isArray(model.Events)) {
                model.Events = model.Events.map((ev) => {
                    if (!isRecord(ev)) return ev;
                    if ((ev.Kind === 'call' || ev.Kind === 'return') && typeof ev.EdgeID === 'string') {
                        return { ...ev, EdgeID: resolveSemanticId(stage, ev.EdgeID) };
                    }
                    if (ev.Kind === 'note' && typeof ev.AnnotationID === 'string') {
                        return { ...ev, AnnotationID: resolveSemanticId(stage, ev.AnnotationID) };
                    }
                    return ev;
                });
            }
            return model;
        case 'state':
            if (Object.hasOwn(model, 'States')) {
                model.States = resolveSemanticMap(stage, model.States, (st) =>
                    isRecord(st) && typeof st.ParentID === 'string'
                        ? { ...st, ParentID: resolveSemanticId(stage, st.ParentID) }
                        : st,
                );
            }
            if (Array.isArray(model.Transitions)) {
                model.Transitions = model.Transitions.map((id) => (typeof id === 'string' ? resolveSemanticId(stage, id) : id));
            }
            return model;
        default:
            return model;
    }
}

function executeOp(stage: OpStage, op: DiagramOperation): DiagramOperation[] {
    if (!isRecord(op) || typeof op.Type !== 'string') fail('invalid-operation', 'Operation must specify Type');
    switch (op.Type) {
        case 'add_node': case 'update_node': case 'delete_node': return applyNodeOp(stage, op);
        case 'add_edge': case 'update_edge': case 'delete_edge': return applyEdgeOp(stage, op);
        case 'add_group': case 'update_group': case 'delete_group': return applyGroupOp(stage, op);
        case 'add_annotation': case 'update_annotation': case 'delete_annotation': return applyAnnotationOp(stage, op);
        case 'upsert_card': case 'remove_card': return applyCardOp(stage, op);
        case 'add_page': case 'update_page': case 'delete_page': return applyPageOp(stage, op);
        case 'upsert_layer': case 'delete_layer': return applyLayerOp(stage, op);
        case 'move_elements': return applyMoveOp(stage, op);
        case 'auto_layout': case 'align_nodes': case 'distribute_nodes': case 'auto_size_groups': return applyLayoutOp(stage, op);
        case 'apply_brand_kit': {
            if (op.Theme !== null && !isRecord(op.Theme)) fail('invalid-operation', 'Theme must be a plain object or null');
            const prior = stage.doc.Theme ? CloneDiagramValue(stage.doc.Theme) : null;
            if (op.Theme === null) delete stage.doc.Theme;
            else stage.doc.Theme = copyOpPayload(stage, op.Theme);
            if (op.Theme !== null) validateDocumentProbe(stage);
            return [{ Type: 'apply_brand_kit', Theme: prior }];
        }
        case 'update_document': {
            const { Patch, Clear } = parseUpdate(op.Changes, op.Clear, DOC_KEYS);
            if (Object.hasOwn(Patch, 'SemanticModel')) {
                Patch.SemanticModel = resolveSemanticModel(stage, Patch.SemanticModel);
            }
            const prior = applyFields(stage, stage.doc as unknown as Record<string, unknown>, Patch, Clear);
            validateDocumentProbe(stage);
            return [makeUpdateOp('update_document', null, prior.Changes, prior.Clear)];
        }
        default: fail('invalid-operation', `Unsupported diagram operation "${String((op as { Type?: unknown }).Type)}"`);
    }
}

function mapZIndexById(items: ReadonlyArray<{ ID: string; ZIndex?: number }> | undefined): DiagramIdMap<number | undefined> {
    const map = new DiagramIdMap<number | undefined>();
    for (const item of items ?? []) map.Set(item.ID, item.ZIndex);
    return map;
}

function buildZIndexRestores(baseDoc: DiagramDocument, stagedDoc: DiagramDocument, finalDoc: DiagramDocument): DiagramOperation[] {
    const byLayer = new DiagramIdMap<DiagramOperation[]>();
    const collect = <T extends { ID: string; LayerID?: string; ZIndex?: number; Locked?: boolean }>(
        type: 'update_node' | 'update_edge' | 'update_group' | 'update_annotation',
        baseItems: readonly T[] | undefined,
        stagedItems: readonly T[] | undefined,
        finalItems: readonly T[] | undefined,
    ) => {
        const baseIds = new DiagramIdSet((baseItems ?? []).map((x) => x.ID));
        const stagedZ = mapZIndexById(stagedItems);
        for (const item of finalItems ?? []) {
            if (!baseIds.Has(item.ID)) continue;
            const preZ = stagedZ.Get(item.ID);
            if (preZ === item.ZIndex) continue;
            const zOp = preZ === undefined ? makeUpdateOp(type, item.ID, {}, ['ZIndex']) : makeUpdateOp(type, item.ID, { ZIndex: preZ }, []);
            const ops = type !== 'update_edge' && item.Locked === true
                ? [makeUpdateOp(type, item.ID, { Locked: false }, []), zOp, makeUpdateOp(type, item.ID, { Locked: true }, [])]
                : [zOp];
            const list = byLayer.Get(item.LayerID!) ?? [];
            list.push(...ops);
            byLayer.Set(item.LayerID!, list);
        }
    };
    collect('update_group', baseDoc.Groups, stagedDoc.Groups, finalDoc.Groups);
    collect('update_edge', baseDoc.Edges, stagedDoc.Edges, finalDoc.Edges);
    collect('update_node', baseDoc.Nodes, stagedDoc.Nodes, finalDoc.Nodes);
    collect('update_annotation', baseDoc.Annotations, stagedDoc.Annotations, finalDoc.Annotations);
    const restores: DiagramOperation[] = [];
    const finalLayersById = new DiagramIdMap<DiagramLayer>();
    for (const l of finalDoc.Layers ?? []) finalLayersById.Set(l.ID, l);
    for (const [layerKey, ops] of byLayer.Entries()) {
        const layer = finalLayersById.Get(layerKey);
        if (layer?.Locked) {
            restores.push(
                { Type: 'upsert_layer', Layer: { ...CloneDiagramValue(layer), Locked: false } },
                ...ops,
                { Type: 'upsert_layer', Layer: CloneDiagramValue(layer) },
            );
        } else {
            restores.push(...ops);
        }
    }
    return restores;
}

interface PreNormalizedInput {
    Doc: DiagramDocument;
    Revision: string;
    ExpectedDoc?: DiagramDocument;
    ExpectedRevision?: string;
}

function stageOperations(
    document: DiagramDocument,
    operations: readonly DiagramOperation[],
    options: DiagramOperationOptions,
    enforceDefaultLimit: boolean,
    isInverse = false,
    preNormalized?: PreNormalizedInput,
): DiagramOperationResult {
    const baseDoc = preNormalized ? preNormalized.Doc : NormalizeDiagramDocument(document, { wire: true, maxTokens: options.MaxTokens });
    const baseRevision = preNormalized ? preNormalized.Revision : computeNormalizedRevision(baseDoc);
    if (!Array.isArray(operations)) return { Success: false, Code: 'invalid-operation', Message: 'Operations must be an array', FailedIndex: -1, Revision: baseRevision };
    if (enforceDefaultLimit || options.MaxOperations !== undefined) {
        const maxOps = options.MaxOperations ?? DEFAULT_MAX_OPERATIONS_PER_BATCH;
        if (!Number.isSafeInteger(maxOps) || maxOps < 1 || operations.length > maxOps) {
            return { Success: false, Code: 'batch-limit-exceeded', Message: `Batch exceeds limit of ${maxOps}`, FailedIndex: -1, Revision: baseRevision };
        }
    }
    if (options.ExpectedRevision !== undefined && options.ExpectedRevision !== baseRevision) {
        return { Success: false, Code: 'stale-revision', Message: `Expected revision "${options.ExpectedRevision}" != "${baseRevision}"`, FailedIndex: -1, Revision: baseRevision };
    }
    if (options.CanEdit === false) return { Success: false, Code: 'permission-denied', Message: 'Editing permission denied', FailedIndex: -1, Revision: baseRevision };
    const tokenLimit = DiagramJsonTokenLimit(options.MaxTokens);
    if (operations.length === 0 && !preNormalized) {
        const emptyCandidate: DiagramOperationCandidate = {
            Success: true, BaseRevision: baseRevision, Revision: baseRevision, Document: cloneNormalizedDoc(baseDoc),
            Inverse: [], AllocatedIDs: {}, AddedIDs: [], ChangedIDs: [], RemovedIDs: [], OperationsExecuted: 0, Warnings: [],
        };
        candidateMeta.set(emptyCandidate, { BaseDoc: baseDoc, MaxTokens: tokenLimit });
        return emptyCandidate;
    }
    const isRestore = isInverse || options.AllowReservedIDs === true;
    const isInternalVerify = Boolean(preNormalized?.ExpectedDoc);
    const stage = createOpStage(cloneNormalizedDoc(baseDoc), options, isRestore, isInternalVerify);
    const inverseSteps: DiagramOperation[][] = [];
    for (let i = 0; i < operations.length; i++) {
        try {
            const denied = options.AuthorizeOperation?.(operations[i]!, i, stage.doc);
            if (denied) fail('permission-denied', denied);
            inverseSteps.push(executeOp(stage, operations[i]!));
        } catch (error) {
            const Code = error instanceof OperationError ? error.Code : error instanceof DiagramModelError ? 'validation-failed' : 'invalid-operation';
            return { Success: false, Code, Message: error instanceof Error ? error.message : String(error), FailedIndex: i, Revision: baseRevision };
        }
    }
    let finalDoc: DiagramDocument;
    let finalRevision: string;
    if (isInternalVerify && preNormalized?.ExpectedDoc && preNormalized.ExpectedRevision) {
        const fastOrdered = toWireOrderedSnapshot(stage.doc);
        if (computeNormalizedRevision(fastOrdered) === preNormalized.ExpectedRevision && samePlainWireDoc(fastOrdered, preNormalized.ExpectedDoc)) {
            finalDoc = fastOrdered;
            finalRevision = preNormalized.ExpectedRevision;
        } else {
            try {
                finalDoc = NormalizeDiagramDocument(stage.doc, { wire: true, maxTokens: options.MaxTokens });
            } catch (error) {
                return {
                    Success: false, Code: 'validation-failed', Message: enrichWholeGraphError(stage.doc, error, options.MaxTokens),
                    FailedIndex: -1, Revision: baseRevision,
                };
            }
            finalRevision = computeNormalizedRevision(finalDoc);
        }
    } else {
        try {
            finalDoc = NormalizeDiagramDocument(stage.doc, {
                wire: true,
                maxTokens: options.MaxTokens,
                ...(isRestore ? {} : { edit: { previous: baseDoc } }),
            });
        } catch (error) {
            return {
                Success: false, Code: 'validation-failed', Message: enrichWholeGraphError(stage.doc, error, options.MaxTokens),
                FailedIndex: -1, Revision: baseRevision,
            };
        }
        if (!isRestore) {
            const zIndexRestores = buildZIndexRestores(baseDoc, stage.doc, finalDoc);
            if (zIndexRestores.length > 0) inverseSteps.push(zIndexRestores);
        }
        finalRevision = computeNormalizedRevision(finalDoc);
    }
    const inverse = inverseSteps.reverse().flat();
    if (!isInverse && (inverse.length > 0 || finalRevision !== baseRevision)) {
        const verification = stageOperations(
            finalDoc,
            inverse,
            { AllowReservedIDs: true, MaxTokens: options.MaxTokens },
            false,
            true,
            { Doc: finalDoc, Revision: finalRevision, ExpectedDoc: baseDoc, ExpectedRevision: baseRevision },
        );
        if (!verification.Success || verification.Revision !== baseRevision) {
            return {
                Success: false,
                Code: 'validation-failed',
                Message: verification.Success
                    ? `Inverse verification failed: expected revision "${baseRevision}", got "${verification.Revision}"`
                    : `Inverse verification failed [${verification.Code}]: ${verification.Message}`,
                FailedIndex: -1,
                Revision: baseRevision,
            };
        }
    }
    const diff = isInternalVerify ? { Added: [], Changed: [], Removed: [] } : diffNormalizedDocuments(baseDoc, finalDoc);
    const candidate: DiagramOperationCandidate = {
        Success: true, BaseRevision: baseRevision, Revision: finalRevision, Document: finalDoc,
        Inverse: inverse, AllocatedIDs: stage.allocatedIDs, AddedIDs: diff.Added, ChangedIDs: diff.Changed,
        RemovedIDs: diff.Removed, OperationsExecuted: operations.length, Warnings: stage.warnings,
    };
    if (!isInternalVerify) candidateMeta.set(candidate, { BaseDoc: baseDoc, MaxTokens: tokenLimit });
    return candidate;
}

/** Stages typed operations on a private candidate, computes exact inverse, and validates atomically. */
export function ComputeDiagramOperationCandidate(
    document: DiagramDocument,
    operations: readonly DiagramOperation[],
    options: DiagramOperationOptions = {},
): DiagramOperationResult {
    return stageOperations(document, operations, options, true, false);
}

/**
 * Applies an engine-generated inverse sequence (`candidate.Inverse`), defaulting `AllowReservedIDs`
 * to `true` and exempting engine-generated inverse expansion from `DEFAULT_MAX_OPERATIONS_PER_BATCH`
 * unless the caller explicitly specifies `MaxOperations`.
 */
export function ApplyDiagramInverse(
    document: DiagramDocument,
    inverse: readonly DiagramOperation[],
    options: DiagramOperationOptions = {},
): DiagramOperationResult {
    return stageOperations(document, inverse, { ...options, AllowReservedIDs: options.AllowReservedIDs ?? true }, false, true);
}

/** Verifies live document revision still matches `candidate.BaseRevision` before returning an adoptable candidate. */
export function CommitDiagramOperationCandidate(
    currentDocument: DiagramDocument,
    candidate: DiagramOperationCandidate,
    options: DiagramCommitOptions = {},
): DiagramOperationResult {
    const commitLimit = DiagramJsonTokenLimit(options.MaxTokens);
    const meta = candidateMeta.get(candidate);
    const canFastVerify = Boolean(meta && commitLimit >= meta.MaxTokens);

    let liveRevision: string;
    if (canFastVerify && samePlainWireDoc(currentDocument, meta!.BaseDoc)) {
        liveRevision = candidate.BaseRevision;
    } else {
        const liveDoc = NormalizeDiagramDocument(currentDocument, { wire: true, maxTokens: options.MaxTokens });
        liveRevision = computeNormalizedRevision(liveDoc);
        if (liveRevision !== candidate.BaseRevision) {
            const baseDoc = options.BaseDocument
                ? NormalizeDiagramDocument(options.BaseDocument, { wire: true, maxTokens: options.MaxTokens })
                : meta?.BaseDoc;
            const changed = baseDoc
                ? (() => {
                      const diff = diffNormalizedDocuments(baseDoc, liveDoc);
                      return [...new Set([...diff.Added, ...diff.Changed, ...diff.Removed])].sort();
                  })()
                : undefined;
            return {
                Success: false, Code: 'stale-revision', Message: `Live revision "${liveRevision}" diverged from "${candidate.BaseRevision}"`,
                FailedIndex: -1, Revision: liveRevision, ...(changed !== undefined && { ChangedIDs: changed }),
            };
        }
    }

    if (canFastVerify && isPlainJsonTree(candidate.Document) && computeNormalizedRevision(candidate.Document) === candidate.Revision) {
        return {
            ...candidate,
            Document: cloneNormalizedDoc(candidate.Document),
            Inverse: cloneNormalizedDoc(candidate.Inverse),
            AllocatedIDs: { ...candidate.AllocatedIDs },
        };
    }

    const verified = NormalizeDiagramDocument(candidate.Document, { wire: true, maxTokens: options.MaxTokens });
    if (computeNormalizedRevision(verified) !== candidate.Revision) {
        return { Success: false, Code: 'validation-failed', Message: 'Candidate document does not match candidate revision', FailedIndex: -1, Revision: liveRevision };
    }
    return { ...candidate, Document: verified, Inverse: CloneDiagramValue(candidate.Inverse), AllocatedIDs: { ...candidate.AllocatedIDs } };
}

/** Convenience wrapper staging and validating an atomic sequence of native diagram operations. */
export function ApplyDiagramOperations(document: DiagramDocument, operations: readonly DiagramOperation[], options?: DiagramOperationOptions): DiagramOperationResult {
    return ComputeDiagramOperationCandidate(document, operations, options);
}

/** Convenience wrapper staging and validating a single native diagram operation. */
export function ApplyDiagramOperation(document: DiagramDocument, operation: DiagramOperation, options?: DiagramOperationOptions): DiagramOperationResult {
    return ComputeDiagramOperationCandidate(document, [operation], options);
}
