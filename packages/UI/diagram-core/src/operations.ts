/**
 * Pure L0 unified native operation algebra (`§2.3`, `§2.4.2`, `§4.2`) for `@memberjunction/diagram-core`.
 * Stages typed mutators against an expected revision, resolves temporary IDs in order, enforces
 * original/destination locks and immutability, builds exact inverses, and commits atomically.
 */
import { DiffDiagramDocuments } from './history.js';
import { CloneDiagramValue, CopyDiagramData, CreateDiagramId, DiagramIdMap, DiagramIdSet, DiagramIdsEqual, DiagramModelError } from './ids.js';
import {
    AlignDiagramNodes, AutoLayoutDiagramDocument, AutoSizeDiagramGroups, DistributeDiagramNodes,
    NormalizeDiagramLayoutDirection, SnapPointToGrid, type DiagramHierarchicalLayoutOptions,
} from './layout.js';
import { PruneDiagramSemanticModel } from './materialize.js';
import { NormalizeDiagramDocument } from './model-validation.js';
import type {
    DiagramAlignment, DiagramAnchor, DiagramAnnotation, DiagramCard, DiagramDistributionAxis, DiagramDocument,
    DiagramEdge, DiagramGroup, DiagramLayer, DiagramLayoutDirection, DiagramNode, DiagramPage, DiagramPoint, DiagramThemeBinding,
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
    DiagramDocument, 'Title' | 'Description' | 'Direction' | 'DefaultRouting' | 'GridSize' | 'Preset' | 'Theme' | 'SemanticModel' | 'Metadata'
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
          Options?: Omit<DiagramHierarchicalLayoutOptions, 'Direction' | 'PageID' | 'LayerID'>;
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
    doc: DiagramDocument; tempIDs: DiagramIdMap<string>; allocatedIDs: Record<string, string>;
    retiredIDs: DiagramIdSet; warnings: string[]; options: DiagramOperationOptions; isInverse: boolean;
}

const candidateBases = new WeakMap<DiagramOperationCandidate, DiagramDocument>();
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
const DOC_KEYS = new Set(['Title', 'Description', 'Direction', 'DefaultRouting', 'GridSize', 'Preset', 'Theme', 'SemanticModel', 'Metadata']);

function fail(code: DiagramOperationErrorCode, message: string): never { throw new OperationError(code, message); }
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ref = (s: OpStage, id: string): string => s.tempIDs.Get(id) ?? id;
const optRef = (s: OpStage, id: string | null | undefined): string | null | undefined => (id ? ref(s, id) : id);
const findLayer = (doc: DiagramDocument, id?: string) => (id ? doc.Layers?.find((l) => DiagramIdsEqual(l.ID, id)) : undefined);
const findPage = (doc: DiagramDocument, id?: string) => (id ? doc.Pages?.find((p) => DiagramIdsEqual(p.ID, id)) : undefined);
const validId = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && !UNSAFE.has(v.trim()) && !/[\x00-\x1f]/.test(v);

function requireById<T extends { ID: string }>(items: readonly T[], id: string, label: string): { Item: T; Index: number } {
    const Index = items.findIndex((x) => DiagramIdsEqual(x.ID, id));
    if (Index < 0) fail('not-found', `${label} "${id}" not found`);
    return { Item: items[Index]!, Index };
}

function canonicalStringify(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(canonicalStringify).join(',') + ']';
    const rec = value as Record<string, unknown>;
    return '{' + Object.keys(rec).filter((k) => rec[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalStringify(rec[k])}`).join(',') + '}';
}

/** Computes a deterministic 128-bit canonical revision hash over the normalized v2 wire document. */
export function ComputeDiagramRevision(doc: DiagramDocument, maxTokens?: number): string {
    const normalized = NormalizeDiagramDocument(doc, { wire: true, maxTokens });
    const text = canonicalStringify(normalized.Annotations?.length ? normalized : { ...normalized, Annotations: undefined });
    const mask = 0xffffffffffffffffn;
    const prime = 0x00000100000001b3n;
    let h1 = 0xcbf29ce484222325n;
    let h2 = 0x84222325cbf29ce4n;
    for (let i = 0; i < text.length; i++) {
        const c = BigInt(text.charCodeAt(i));
        h1 = ((h1 ^ c) * prime) & mask;
        h2 = ((h2 ^ (c + BigInt(i + 1))) * prime) & mask;
    }
    return `dg-rev-${h1.toString(16).padStart(16, '0')}${h2.toString(16).padStart(16, '0')}`;
}

function allIds(doc: DiagramDocument): DiagramIdSet {
    return new DiagramIdSet([
        doc.ID, ...(doc.Pages ?? []).map((p) => p.ID), ...(doc.Layers ?? []).map((l) => l.ID),
        ...doc.Nodes.map((n) => n.ID), ...doc.Edges.map((e) => e.ID), ...doc.Groups.map((g) => g.ID), ...(doc.Annotations ?? []).map((a) => a.ID),
    ]);
}

function allocateId(stage: OpStage, prefix: DiagramIdPrefix, explicitID?: string, tempID?: string): string {
    const used = allIds(stage.doc);
    const checkCandidate = (id: unknown): string => {
        if (!validId(id)) fail('invalid-operation', `Invalid identifier "${String(id)}"`);
        if (used.Has(id)) fail('duplicate-id', `Duplicate diagram ID "${id}"`);
        if (!stage.options.AllowReservedIDs && stage.retiredIDs.Has(id)) fail('reused-id', `Cannot reuse diagram ID "${id}"`);
        return id;
    };
    const pick = (): string => {
        if (stage.options.AllocateID) return checkCandidate(stage.options.AllocateID(prefix, tempID));
        let id = CreateDiagramId(prefix);
        while (used.Has(id) || (!stage.options.AllowReservedIDs && stage.retiredIDs.Has(id))) id = CreateDiagramId(prefix);
        return id;
    };
    if (tempID !== undefined) {
        if (!validId(tempID)) fail('invalid-operation', `Invalid TempID "${String(tempID)}"`);
        if (stage.tempIDs.Has(tempID) || used.Has(tempID)) fail('duplicate-id', `Duplicate TempID "${tempID}"`);
        if (explicitID !== undefined && !DiagramIdsEqual(explicitID, tempID)) fail('invalid-operation', 'Cannot supply both TempID and a different ID');
        const id = pick();
        stage.tempIDs.Set(tempID, id);
        stage.allocatedIDs[tempID] = id;
        stage.retiredIDs.Add(id);
        return id;
    }
    const id = explicitID !== undefined ? checkCandidate(explicitID) : pick();
    stage.retiredIDs.Add(id);
    return id;
}

function assertLayerUnlocked(doc: DiagramDocument, layerID: string | undefined, label: string): DiagramLayer {
    const layer = findLayer(doc, layerID);
    if (!layer) fail('invalid-placement', `Missing layer "${String(layerID)}" for ${label}`);
    if (layer.Locked) fail('locked', `Cannot modify ${label} on locked layer "${layer.ID}"`);
    return layer;
}

function assertGroupUnlocked(doc: DiagramDocument, groupID: string | null | undefined, action: string): void {
    if (!groupID) return;
    const group = doc.Groups.find((g) => DiagramIdsEqual(g.ID, groupID));
    if (!group) return;
    assertLayerUnlocked(doc, group.LayerID, group.ID);
    if (group.Locked) fail('locked', `Cannot ${action} locked group "${group.ID}"`);
}

function assertMutable(
    doc: DiagramDocument,
    item: { ID: string; LayerID?: string; Locked?: boolean },
    patch?: Record<string, unknown>,
    clear?: readonly string[],
): void {
    assertLayerUnlocked(doc, item.LayerID, item.ID);
    if (!item.Locked) return;
    const unlocks = patch?.Locked === false || Boolean(clear?.includes('Locked'));
    if (unlocks) {
        const rec = item as Record<string, unknown>;
        const patchNoOp = Object.keys(patch ?? {}).every((k) => k === 'Locked' || canonicalStringify(patch![k]) === canonicalStringify(rec[k]));
        const clearNoOp = (clear ?? []).every((k) => k === 'Locked' || rec[k] === undefined);
        if (patchNoOp && clearNoOp) return;
    }
    fail('locked', `Cannot modify locked element "${item.ID}"`);
}

function resolvePlacement(doc: DiagramDocument, reqPage?: string, reqLayer?: string, inherited?: { PageID?: string; LayerID?: string }) {
    const layer = reqLayer ? findLayer(doc, reqLayer) : undefined;
    if (reqLayer && !layer) fail('invalid-placement', `Unknown layer "${reqLayer}"`);
    const page = findPage(doc, reqPage ?? layer?.PageID ?? inherited?.PageID ?? doc.Pages![0]!.ID);
    if (!page) fail('invalid-placement', `Unknown page "${String(reqPage)}"`);
    if (layer && !DiagramIdsEqual(layer.PageID, page.ID)) fail('invalid-placement', `Layer "${layer.ID}" is not on page "${page.ID}"`);
    const layers = doc.Layers!.filter((l) => DiagramIdsEqual(l.PageID, page.ID));
    const inheritedL = inherited?.LayerID && DiagramIdsEqual(inherited.PageID, page.ID) ? findLayer(doc, inherited.LayerID) : undefined;
    const target = layer ?? inheritedL ?? layers.find((l) => l.Visible && !l.Locked) ?? layers.find((l) => !l.Locked);
    if (!target) fail('locked', `No unlocked layer available on page "${page.ID}"`);
    assertLayerUnlocked(doc, target.ID, 'destination');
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
    target: Record<string, unknown>,
    patch: Record<string, unknown>,
    clear: readonly string[] = [],
): { Changes: Record<string, unknown>; Clear: string[] } {
    const Changes: Record<string, unknown> = {};
    const Clear: string[] = [];
    for (const key of Object.keys(patch)) {
        if (target[key] === undefined) Clear.push(key);
        else Changes[key] = CloneDiagramValue(target[key]);
        target[key] = (CopyDiagramData({ v: patch[key] }) as { v: unknown }).v;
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
    if (type === 'update_edge') assertLayerUnlocked(stage.doc, item.LayerID, item.ID);
    else assertMutable(stage.doc, item, patch, clear);
    const wasLocked = item.Locked === true;
    const priorChanges: Record<string, unknown> = {};
    const priorClear: string[] = [];
    if (Object.hasOwn(patch, 'PageID') || Object.hasOwn(patch, 'LayerID')) {
        const reqP = Object.hasOwn(patch, 'PageID')
            ? (typeof patch.PageID === 'string' ? ref(stage, patch.PageID) : fail('invalid-placement', 'PageID cannot be cleared')) : undefined;
        const reqL = Object.hasOwn(patch, 'LayerID')
            ? (typeof patch.LayerID === 'string' ? ref(stage, patch.LayerID) : fail('invalid-placement', 'LayerID cannot be cleared')) : undefined;
        const next = resolvePlacement(stage.doc, reqP ?? (reqL ? undefined : item.PageID), reqL);
        if (item.PageID === undefined) priorClear.push('PageID');
        else priorChanges.PageID = item.PageID;
        if (item.LayerID === undefined) priorClear.push('LayerID');
        else priorChanges.LayerID = item.LayerID;
        item.PageID = next.PageID;
        item.LayerID = next.LayerID;
        delete patch.PageID;
        delete patch.LayerID;
    }
    const applied = applyFields(item as unknown as Record<string, unknown>, patch, clear);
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
        if (removed.Has(note.ID) || !note.Anchor || note.Anchor.Kind === 'canvas' || !removed.Has(note.Anchor.ElementID)) continue;
        assertMutable(stage.doc, note);
        restores.push({ Type: 'update_annotation', AnnotationID: note.ID, Changes: { Anchor: CloneDiagramValue(note.Anchor) } });
        delete note.Anchor;
    }
    if (stage.doc.SemanticModel) {
        const before = CloneDiagramValue(stage.doc.SemanticModel);
        const retained = { Has: (id: string) => !removed.Has(id) };
        PruneDiagramSemanticModel(stage.doc.SemanticModel, { Nodes: retained, Edges: retained, Groups: retained, Annotations: retained });
        if (canonicalStringify(before) !== canonicalStringify(stage.doc.SemanticModel)) {
            restores.push({ Type: 'update_document', Changes: { SemanticModel: before } });
        }
    }
    return restores;
}

function checkNoGroupCycle(doc: DiagramDocument, groupID: string, parentGroupID: string | null | undefined): void {
    if (!parentGroupID) return;
    const byId = new DiagramIdMap<DiagramGroup>();
    for (const g of doc.Groups) byId.Set(g.ID, g);
    const visited = new DiagramIdSet([groupID]);
    for (let cur: string | null | undefined = parentGroupID; cur; cur = byId.Get(cur)?.ParentGroupID) {
        if (visited.Has(cur)) fail('invalid-reference', `Cyclic parent group hierarchy involving "${groupID}"`);
        visited.Add(cur);
    }
}

function applyNodeOp(stage: OpStage, op: Extract<DiagramOperation, { Type: 'add_node' | 'update_node' | 'delete_node' }>): DiagramOperation[] {
    if (op.Type === 'add_node') {
        const raw = (CopyDiagramData({ v: checkPatch(op.Node, NODE_KEYS, true) }) as { v: DiagramNewNode }).v;
        const id = allocateId(stage, 'node', raw.ID, op.TempID);
        const groupID = optRef(stage, raw.GroupID);
        const parent = groupID ? stage.doc.Groups.find((g) => DiagramIdsEqual(g.ID, groupID)) : undefined;
        if (!stage.isInverse && groupID && !parent) fail('invalid-reference', `Missing group "${groupID}"`);
        assertGroupUnlocked(stage.doc, groupID, 'add node to');
        const placement = resolvePlacement(stage.doc, optRef(stage, raw.PageID) ?? undefined, optRef(stage, raw.LayerID) ?? undefined, parent);
        if (!stage.isInverse && parent && !DiagramIdsEqual(parent.LayerID, placement.LayerID)) {
            fail('invalid-placement', `Node "${id}" must share layer with group`);
        }
        const node: DiagramNode = {
            ...raw, ID: id, Kind: raw.Kind ?? 'process', Ports: raw.Ports ?? [], GroupID: groupID,
            TargetPageID: optRef(stage, raw.TargetPageID) ?? undefined, ...placement,
        };
        stage.doc.Nodes.push(node);
        return [
            ...(node.Locked ? [{ Type: 'update_node' as const, NodeID: id, Changes: { Locked: false } }] : []),
            { Type: 'delete_node', NodeID: id, CascadeEdges: false },
        ];
    }
    const { Item: node, Index: idx } = requireById(stage.doc.Nodes, ref(stage, op.NodeID), 'Node');
    if (op.Type === 'update_node') {
        return updatePlaced(stage, node, op.Changes, op.Clear, NODE_KEYS, 'update_node', (p, clear) => {
            if (typeof p.GroupID === 'string') {
                const gid = ref(stage, p.GroupID);
                p.GroupID = gid;
                if (!stage.isInverse && !stage.doc.Groups.some((g) => DiagramIdsEqual(g.ID, gid))) fail('invalid-reference', `Missing group "${gid}"`);
            }
            if (Object.hasOwn(p, 'GroupID') || clear.includes('GroupID')) {
                const nextG = clear.includes('GroupID') ? undefined : (p.GroupID as string | null | undefined);
                const same = (!node.GroupID && !nextG) || DiagramIdsEqual(node.GroupID, nextG);
                if (!same) {
                    assertGroupUnlocked(stage.doc, node.GroupID, 'remove node from');
                    assertGroupUnlocked(stage.doc, nextG, 'add node to');
                }
            }
            if (typeof p.TargetPageID === 'string') {
                const pid = ref(stage, p.TargetPageID);
                p.TargetPageID = pid;
                if (!stage.isInverse && !findPage(stage.doc, pid)) fail('invalid-reference', `Missing target page "${pid}"`);
            }
        });
    }
    assertMutable(stage.doc, node);
    assertGroupUnlocked(stage.doc, node.GroupID, 'delete member of');
    const incident = stage.doc.Edges.filter((e) => DiagramIdsEqual(e.SourceNodeID, node.ID) || DiagramIdsEqual(e.TargetNodeID, node.ID));
    if (incident.length && !op.CascadeEdges) fail('has-incident-edges', `Node "${node.ID}" has incident edges; pass CascadeEdges: true`);
    for (const e of incident) assertLayerUnlocked(stage.doc, e.LayerID, e.ID);
    const removed = new DiagramIdSet([node.ID, ...incident.map((e) => e.ID)]);
    const restores = cleanupReferences(stage, removed);
    const savedNode = CloneDiagramValue(node);
    const savedEdges = CloneDiagramValue(incident);
    stage.doc.Nodes.splice(idx, 1);
    stage.doc.Edges = stage.doc.Edges.filter((e) => !removed.Has(e.ID));
    return [{ Type: 'add_node', Node: savedNode }, ...savedEdges.map((e): DiagramOperation => ({ Type: 'add_edge', Edge: e })), ...restores];
}

function applyEdgeOp(stage: OpStage, op: Extract<DiagramOperation, { Type: 'add_edge' | 'update_edge' | 'delete_edge' }>): DiagramOperation[] {
    if (op.Type === 'add_edge') {
        const raw = (CopyDiagramData({ v: checkPatch(op.Edge, EDGE_KEYS, true) }) as { v: DiagramNewEdge }).v;
        const id = allocateId(stage, 'edge', raw.ID, op.TempID);
        const srcID = ref(stage, raw.SourceNodeID).trim();
        const tgtID = ref(stage, raw.TargetNodeID).trim();
        const src = stage.doc.Nodes.find((n) => DiagramIdsEqual(n.ID, srcID));
        const tgt = stage.doc.Nodes.find((n) => DiagramIdsEqual(n.ID, tgtID));
        if (!stage.isInverse) {
            if (!src || !tgt) fail('invalid-reference', `Edge "${id}" references missing endpoint`);
            if (!DiagramIdsEqual(src.PageID, tgt.PageID)) fail('invalid-placement', `Edge "${id}" cannot span pages`);
        }
        const preferred = [src?.LayerID, tgt?.LayerID].find((l) => { const layer = findLayer(stage.doc, l); return layer?.Visible && !layer.Locked; });
        const placement = resolvePlacement(stage.doc, optRef(stage, raw.PageID) ?? src?.PageID, optRef(stage, raw.LayerID) ?? preferred);
        stage.doc.Edges.push({ ...raw, ID: id, SourceNodeID: srcID, TargetNodeID: tgtID, ...placement });
        return [{ Type: 'delete_edge', EdgeID: id }];
    }
    const { Item: edge, Index: idx } = requireById(stage.doc.Edges, ref(stage, op.EdgeID), 'Edge');
    if (op.Type === 'update_edge') {
        return updatePlaced(stage, edge, op.Changes, op.Clear, EDGE_KEYS, 'update_edge', (p) => {
            if (typeof p.SourceNodeID === 'string') {
                const sid = ref(stage, p.SourceNodeID);
                p.SourceNodeID = sid;
                if (!stage.isInverse && !stage.doc.Nodes.some((n) => DiagramIdsEqual(n.ID, sid))) fail('invalid-reference', `Missing source node "${sid}"`);
            }
            if (typeof p.TargetNodeID === 'string') {
                const tid = ref(stage, p.TargetNodeID);
                p.TargetNodeID = tid;
                if (!stage.isInverse && !stage.doc.Nodes.some((n) => DiagramIdsEqual(n.ID, tid))) fail('invalid-reference', `Missing target node "${tid}"`);
            }
        });
    }
    assertLayerUnlocked(stage.doc, edge.LayerID, edge.ID);
    const restores = cleanupReferences(stage, new DiagramIdSet([edge.ID]));
    const saved = CloneDiagramValue(edge);
    stage.doc.Edges.splice(idx, 1);
    return [{ Type: 'add_edge', Edge: saved }, ...restores];
}

function applyGroupOp(stage: OpStage, op: Extract<DiagramOperation, { Type: 'add_group' | 'update_group' | 'delete_group' }>): DiagramOperation[] {
    if (op.Type === 'add_group') {
        const raw = (CopyDiagramData({ v: checkPatch(op.Group, GROUP_KEYS, true) }) as { v: DiagramNewGroup }).v;
        const id = allocateId(stage, 'group', raw.ID, op.TempID);
        const parentID = optRef(stage, raw.ParentGroupID);
        const parent = parentID ? stage.doc.Groups.find((g) => DiagramIdsEqual(g.ID, parentID)) : undefined;
        if (!stage.isInverse && parentID && !parent) fail('invalid-reference', `Missing parent group "${parentID}"`);
        assertGroupUnlocked(stage.doc, parentID, 'add child group to');
        const memberNodes: DiagramNode[] = [];
        const memberGroups: DiagramGroup[] = [];
        const seen = new DiagramIdSet();
        for (const rawM of op.MemberIDs ?? []) {
            const mID = ref(stage, rawM);
            if (seen.Has(mID) || DiagramIdsEqual(mID, id)) fail('invalid-operation', `Duplicate or self member "${mID}"`);
            seen.Add(mID);
            const n = stage.doc.Nodes.find((x) => DiagramIdsEqual(x.ID, mID));
            const g = !n ? stage.doc.Groups.find((x) => DiagramIdsEqual(x.ID, mID)) : undefined;
            if (!n && !g) fail('not-found', `Group member "${mID}" not found`);
            if (n) {
                assertMutable(stage.doc, n);
                assertGroupUnlocked(stage.doc, n.GroupID, 'remove member from');
                memberNodes.push(n);
            } else {
                assertMutable(stage.doc, g!);
                assertGroupUnlocked(stage.doc, g!.ParentGroupID, 'remove member from');
                memberGroups.push(g!);
            }
        }
        const inherited = parent ?? memberNodes[0] ?? memberGroups[0];
        const placement = resolvePlacement(stage.doc, optRef(stage, raw.PageID) ?? undefined, optRef(stage, raw.LayerID) ?? undefined, inherited);
        if (!stage.isInverse) {
            if (parent && !DiagramIdsEqual(parent.LayerID, placement.LayerID)) fail('invalid-placement', `Group "${id}" must share layer with parent`);
            for (const m of [...memberNodes, ...memberGroups]) {
                if (!DiagramIdsEqual(m.LayerID, placement.LayerID)) fail('invalid-placement', `Member "${m.ID}" is on a different layer`);
            }
        }
        const group: DiagramGroup = { ...raw, ID: id, Kind: raw.Kind ?? 'group', ParentGroupID: parentID, ...placement };
        stage.doc.Groups.push(group);
        if (!stage.isInverse) checkNoGroupCycle(stage.doc, id, parentID);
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
            if (!stage.isInverse) checkNoGroupCycle(stage.doc, g.ID, id);
        }
        return [
            ...(group.Locked ? [{ Type: 'update_group' as const, GroupID: id, Changes: { Locked: false } }] : []),
            ...memberRestores,
            { Type: 'delete_group', GroupID: id, Mode: 'ungroup' },
        ];
    }
    const { Item: group } = requireById(stage.doc.Groups, ref(stage, op.GroupID), 'Group');
    if (op.Type === 'update_group') {
        const inv = updatePlaced(stage, group, op.Changes, op.Clear, GROUP_KEYS, 'update_group', (p, clear) => {
            if (typeof p.ParentGroupID === 'string') {
                const pgid = ref(stage, p.ParentGroupID);
                p.ParentGroupID = pgid;
                if (!stage.isInverse && !stage.doc.Groups.some((g) => DiagramIdsEqual(g.ID, pgid))) {
                    fail('invalid-reference', `Missing parent group "${pgid}"`);
                }
            }
            if (Object.hasOwn(p, 'ParentGroupID') || clear.includes('ParentGroupID')) {
                const nextP = clear.includes('ParentGroupID') ? undefined : (p.ParentGroupID as string | null | undefined);
                const same = (!group.ParentGroupID && !nextP) || DiagramIdsEqual(group.ParentGroupID, nextP);
                if (!same) {
                    assertGroupUnlocked(stage.doc, group.ParentGroupID, 'remove child group from');
                    assertGroupUnlocked(stage.doc, nextP, 'add child group to');
                }
            }
        });
        if (!stage.isInverse) checkNoGroupCycle(stage.doc, group.ID, group.ParentGroupID);
        return inv;
    }
    return deleteGroup(stage, group, op.Mode ?? 'ungroup');
}

function deleteGroup(stage: OpStage, group: DiagramGroup, mode: 'ungroup' | 'delete-members'): DiagramOperation[] {
    assertMutable(stage.doc, group);
    assertGroupUnlocked(stage.doc, group.ParentGroupID, 'remove child group from');
    if (mode === 'ungroup') {
        const childNodes = stage.doc.Nodes.filter((n) => DiagramIdsEqual(n.GroupID, group.ID));
        const childGroups = stage.doc.Groups.filter((g) => DiagramIdsEqual(g.ParentGroupID, group.ID));
        for (const item of [...childNodes, ...childGroups]) assertMutable(stage.doc, item);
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
        stage.doc.Groups = stage.doc.Groups.filter((g) => !DiagramIdsEqual(g.ID, group.ID));
        return [{ Type: 'add_group', Group: saved }, ...childGroupRestores, ...childNodeRestores, ...restores];
    }
    const orderedGroups: DiagramGroup[] = [group];
    const groupIds = new DiagramIdSet([group.ID]);
    for (let i = 0; i < orderedGroups.length; i++) {
        for (const child of stage.doc.Groups) {
            if (DiagramIdsEqual(child.ParentGroupID, orderedGroups[i]!.ID) && !groupIds.Has(child.ID)) {
                groupIds.Add(child.ID);
                orderedGroups.push(child);
            }
        }
    }
    const memberNodes = stage.doc.Nodes.filter((n) => n.GroupID && groupIds.Has(n.GroupID));
    const nodeIds = new DiagramIdSet(memberNodes.map((n) => n.ID));
    const incident = stage.doc.Edges.filter((e) => nodeIds.Has(e.SourceNodeID) || nodeIds.Has(e.TargetNodeID));
    for (const item of [...orderedGroups, ...memberNodes]) assertMutable(stage.doc, item);
    for (const e of incident) assertLayerUnlocked(stage.doc, e.LayerID, e.ID);
    const removed = new DiagramIdSet([...orderedGroups.map((g) => g.ID), ...memberNodes.map((n) => n.ID), ...incident.map((e) => e.ID)]);
    const restores = cleanupReferences(stage, removed);
    const savedG = CloneDiagramValue(orderedGroups);
    const savedN = CloneDiagramValue(memberNodes);
    const savedE = CloneDiagramValue(incident);
    stage.doc.Groups = stage.doc.Groups.filter((g) => !groupIds.Has(g.ID));
    stage.doc.Nodes = stage.doc.Nodes.filter((n) => !nodeIds.Has(n.ID));
    stage.doc.Edges = stage.doc.Edges.filter((e) => !removed.Has(e.ID));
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
    const resolveAnchor = (a?: DiagramAnchor): DiagramAnchor | undefined =>
        a ? (a.Kind === 'canvas' ? { ...a, PageID: ref(stage, a.PageID) } : { ...a, PageID: ref(stage, a.PageID), ElementID: ref(stage, a.ElementID) }) : undefined;
    if (op.Type === 'add_annotation') {
        const raw = (CopyDiagramData({ v: checkPatch(op.Annotation, NOTE_KEYS, true) }) as { v: DiagramNewAnnotation }).v;
        const id = allocateId(stage, 'annotation', raw.ID, op.TempID);
        const placement = resolvePlacement(stage.doc, optRef(stage, raw.PageID) ?? undefined, optRef(stage, raw.LayerID) ?? undefined);
        const note: DiagramAnnotation = { ...raw, ID: id, Anchor: resolveAnchor(raw.Anchor), ...placement };
        (stage.doc.Annotations ??= []).push(note);
        return [
            ...(note.Locked ? [{ Type: 'update_annotation' as const, AnnotationID: id, Changes: { Locked: false } }] : []),
            { Type: 'delete_annotation', AnnotationID: id },
        ];
    }
    const list = stage.doc.Annotations ?? [];
    const { Item: note, Index: idx } = requireById(list, ref(stage, op.AnnotationID), 'Annotation');
    if (op.Type === 'update_annotation') {
        return updatePlaced(stage, note, op.Changes, op.Clear, NOTE_KEYS, 'update_annotation', (p) => {
            if (isRecord(p.Anchor)) p.Anchor = resolveAnchor(p.Anchor as DiagramAnchor);
        });
    }
    assertMutable(stage.doc, note);
    const restores = cleanupReferences(stage, new DiagramIdSet([note.ID]));
    const saved = CloneDiagramValue(note);
    list.splice(idx, 1);
    if (list.length === 0) delete stage.doc.Annotations;
    return [{ Type: 'add_annotation', Annotation: saved }, ...restores];
}

function applyCardOp(stage: OpStage, op: Extract<DiagramOperation, { Type: 'upsert_card' | 'remove_card' }>): DiagramOperation[] {
    if (Boolean(op.NodeID) === Boolean(op.AnnotationID)) fail('invalid-operation', 'Specify exactly one of NodeID or AnnotationID');
    const target = op.NodeID
        ? requireById(stage.doc.Nodes, ref(stage, op.NodeID), 'Node').Item
        : requireById(stage.doc.Annotations ?? [], ref(stage, op.AnnotationID!), 'Annotation').Item;
    assertMutable(stage.doc, target);
    if (!stage.isInverse && op.Type === 'upsert_card' && op.AnnotationID && (target as DiagramAnnotation).Kind !== 'callout') {
        fail('invalid-operation', 'Only callout annotations support cards');
    }
    const prior = target.Card ? CloneDiagramValue(target.Card) : undefined;
    const sel = op.NodeID ? { NodeID: target.ID } : { AnnotationID: target.ID };
    if (op.Type === 'upsert_card') {
        target.Card = (CopyDiagramData({ v: op.Card }) as { v: DiagramCard }).v;
        return [prior ? { Type: 'upsert_card', ...sel, Card: prior } : { Type: 'remove_card', ...sel }];
    }
    delete target.Card;
    return prior ? [{ Type: 'upsert_card', ...sel, Card: prior }] : [];
}

function relocateItems(
    stage: OpStage,
    match: (item: { PageID?: string; LayerID?: string }) => boolean,
    dest: { PageID?: string; LayerID: string },
): DiagramOperation[] {
    const groups = stage.doc.Groups.filter(match);
    const nodes = stage.doc.Nodes.filter(match);
    const edges = stage.doc.Edges.filter(match);
    const notes = (stage.doc.Annotations ?? []).filter(match);
    for (const item of [...groups, ...nodes, ...notes]) assertMutable(stage.doc, item);
    for (const e of edges) assertLayerUnlocked(stage.doc, e.LayerID, e.ID);
    const restores: DiagramOperation[] = [];
    const move = <T extends { ID: string; PageID?: string; LayerID?: string }>(
        items: T[], type: 'update_group' | 'update_node' | 'update_edge' | 'update_annotation',
    ) => {
        for (const item of items) {
            const changes: Record<string, unknown> = { LayerID: item.LayerID, ...(dest.PageID && { PageID: item.PageID }) };
            if (type === 'update_annotation' && dest.PageID) {
                const a = item as unknown as DiagramAnnotation;
                if (a.Anchor) { changes.Anchor = CloneDiagramValue(a.Anchor); a.Anchor.PageID = dest.PageID; }
            }
            restores.push(makeUpdateOp(type, item.ID, changes, []));
            if (dest.PageID) item.PageID = dest.PageID;
            item.LayerID = dest.LayerID;
        }
    };
    move(groups, 'update_group');
    move(nodes, 'update_node');
    move(edges, 'update_edge');
    move(notes, 'update_annotation');
    return restores;
}

function applyPageOp(stage: OpStage, op: Extract<DiagramOperation, { Type: 'add_page' | 'update_page' | 'delete_page' }>): DiagramOperation[] {
    if (op.Type === 'add_page') {
        const raw = (CopyDiagramData({ v: checkPatch(op.Page, PAGE_KEYS, true) }) as { v: DiagramNewPage }).v;
        const pageID = allocateId(stage, 'page', raw.ID, op.TempID);
        stage.doc.Pages!.push({ ...raw, ID: pageID });
        const lRaw = op.DefaultLayer
            ? (CopyDiagramData({ v: checkPatch(op.DefaultLayer, LAYER_KEYS, true) }) as { v: Omit<DiagramNewLayer, 'PageID'> & { PageID?: string } }).v
            : undefined;
        let layerPageID = pageID;
        if (lRaw?.PageID !== undefined) {
            const resolvedLayerPage = ref(stage, lRaw.PageID).trim();
            if (!DiagramIdsEqual(resolvedLayerPage, pageID)) fail('invalid-placement', 'DefaultLayer.PageID must match page ID');
            layerPageID = resolvedLayerPage;
        }
        const layer: DiagramLayer = {
            ID: allocateId(stage, 'layer', lRaw?.ID, op.DefaultLayerTempID), PageID: layerPageID,
            Name: lRaw?.Name ?? 'Layer 1', Order: lRaw?.Order ?? 0, Visible: lRaw?.Visible ?? true, Locked: lRaw?.Locked ?? false,
        };
        stage.doc.Layers!.push(layer);
        return [
            ...(layer.Locked ? [{ Type: 'upsert_layer' as const, Layer: { ...CloneDiagramValue(layer), Locked: false } }] : []),
            { Type: 'delete_page', PageID: pageID },
        ];
    }
    const { Item: page, Index: idx } = requireById(stage.doc.Pages!, ref(stage, op.PageID), 'Page');
    if (op.Type === 'update_page') {
        const { Patch, Clear } = parseUpdate(op.Changes, op.Clear, PAGE_KEYS);
        const prior = applyFields(page as unknown as Record<string, unknown>, Patch, Clear);
        return [makeUpdateOp('update_page', page.ID, prior.Changes, prior.Clear)];
    }
    if (stage.doc.Pages!.length <= 1) fail('last-page', 'Cannot delete the last page');
    const pageLayers = stage.doc.Layers!.filter((l) => DiagramIdsEqual(l.PageID, page.ID));
    for (const l of pageLayers) if (l.Locked) fail('locked', `Page "${page.ID}" contains locked layer "${l.ID}"`);
    const onPage = (item: { PageID?: string }) => DiagramIdsEqual(item.PageID, page.ID);
    const hasContent = [...stage.doc.Nodes, ...stage.doc.Edges, ...stage.doc.Groups, ...(stage.doc.Annotations ?? [])].some(onPage);
    const extRefs = stage.doc.Nodes.filter((n) => !onPage(n) && n.Kind === 'page-reference' && DiagramIdsEqual(n.TargetPageID, page.ID));
    const restores: DiagramOperation[] = [];
    if (hasContent || op.MoveToPageID) {
        if (!op.MoveToPageID) fail('nonempty-page', `Cannot delete nonempty page "${page.ID}" without MoveToPageID`);
        const destPageID = ref(stage, op.MoveToPageID);
        if (DiagramIdsEqual(destPageID, page.ID)) fail('invalid-placement', 'Cannot relocate page onto itself');
        const dest = resolvePlacement(stage.doc, destPageID, optRef(stage, op.MoveToLayerID) ?? undefined);
        for (const n of stage.doc.Nodes) {
            if (onPage(n) && n.Kind === 'page-reference' && DiagramIdsEqual(n.TargetPageID, dest.PageID)) {
                fail('invalid-reference', `Page reference "${n.ID}" would target its own page`);
            }
        }
        restores.push(...relocateItems(stage, onPage, dest));
        for (const r of extRefs) {
            if (DiagramIdsEqual(r.PageID, dest.PageID)) fail('invalid-reference', `Page reference "${r.ID}" would target its own page`);
            assertMutable(stage.doc, r);
            restores.push({ Type: 'update_node', NodeID: r.ID, Changes: { TargetPageID: r.TargetPageID } });
            r.TargetPageID = dest.PageID;
        }
    } else if (extRefs.length) fail('invalid-reference', `Page "${page.ID}" is targeted by page-reference "${extRefs[0]!.ID}"`);
    const savedPage = CloneDiagramValue(page);
    const [firstLayer, ...extraLayers] = CloneDiagramValue(pageLayers);
    stage.doc.Pages!.splice(idx, 1);
    stage.doc.Layers = stage.doc.Layers!.filter((l) => !DiagramIdsEqual(l.PageID, page.ID));
    return [
        { Type: 'add_page', Page: savedPage, DefaultLayer: firstLayer! },
        ...extraLayers.map((l): DiagramOperation => ({ Type: 'upsert_layer', Layer: l })),
        ...restores,
    ];
}

function applyLayerOp(stage: OpStage, op: Extract<DiagramOperation, { Type: 'upsert_layer' | 'delete_layer' }>): DiagramOperation[] {
    if (op.Type === 'upsert_layer') {
        const raw = (CopyDiagramData({ v: checkPatch(op.Layer, LAYER_KEYS, true) }) as { v: DiagramNewLayer }).v;
        const pageID = ref(stage, raw.PageID);
        if (!findPage(stage.doc, pageID)) fail('invalid-placement', `Unknown page "${pageID}"`);
        const existing = raw.ID ? findLayer(stage.doc, ref(stage, raw.ID)) : undefined;
        if (existing) {
            if (op.TempID !== undefined) fail('duplicate-id', `Cannot supply TempID when updating layer "${existing.ID}"`);
            if (!DiagramIdsEqual(existing.PageID, pageID)) fail('immutable-field', 'Cannot move layer across pages');
            const prior = CloneDiagramValue(existing);
            const otherChanged = raw.Name !== existing.Name || raw.Order !== existing.Order || raw.Visible !== existing.Visible;
            if (existing.Locked && !(raw.Locked === false && !otherChanged)) fail('locked', `Cannot modify locked layer "${existing.ID}"`);
            Object.assign(existing, { Name: raw.Name, Order: raw.Order, Visible: raw.Visible, Locked: raw.Locked });
            return !prior.Locked && existing.Locked && otherChanged
                ? [{ Type: 'upsert_layer', Layer: { ...CloneDiagramValue(existing), Locked: false } }, { Type: 'upsert_layer', Layer: prior }]
                : [{ Type: 'upsert_layer', Layer: prior }];
        }
        const id = allocateId(stage, 'layer', raw.ID, op.TempID);
        const layer: DiagramLayer = { ...raw, ID: id, PageID: pageID };
        stage.doc.Layers!.push(layer);
        return [
            ...(layer.Locked ? [{ Type: 'upsert_layer' as const, Layer: { ...CloneDiagramValue(layer), Locked: false } }] : []),
            { Type: 'delete_layer', LayerID: id },
        ];
    }
    const layer = assertLayerUnlocked(stage.doc, ref(stage, op.LayerID), 'layer');
    if (stage.doc.Layers!.filter((l) => DiagramIdsEqual(l.PageID, layer.PageID)).length <= 1) fail('last-layer', 'Cannot delete last layer on page');
    const onLayer = (item: { LayerID?: string }) => DiagramIdsEqual(item.LayerID, layer.ID);
    const restores: DiagramOperation[] = [];
    if ([...stage.doc.Nodes, ...stage.doc.Edges, ...stage.doc.Groups, ...(stage.doc.Annotations ?? [])].some(onLayer)) {
        if (!op.MoveToLayerID) fail('nonempty-layer', `Cannot delete nonempty layer "${layer.ID}" without MoveToLayerID`);
        const destID = ref(stage, op.MoveToLayerID);
        if (DiagramIdsEqual(destID, layer.ID)) fail('invalid-placement', 'Cannot relocate layer onto itself');
        const dest = assertLayerUnlocked(stage.doc, destID, 'destination layer');
        if (!DiagramIdsEqual(dest.PageID, layer.PageID)) fail('invalid-placement', 'MoveToLayerID must belong to the same page');
        restores.push(...relocateItems(stage, onLayer, { LayerID: dest.ID }));
    }
    const saved = CloneDiagramValue(layer);
    stage.doc.Layers = stage.doc.Layers!.filter((l) => !DiagramIdsEqual(l.ID, layer.ID));
    return [{ Type: 'upsert_layer', Layer: saved }, ...restores];
}

function applyMoveOp(stage: OpStage, op: Extract<DiagramOperation, { Type: 'move_elements' }>): DiagramOperation[] {
    if (op.SnapToGrid !== undefined && (!Number.isFinite(op.SnapToGrid) || op.SnapToGrid <= 0)) fail('invalid-operation', 'Invalid SnapToGrid');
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
        entries: Record<string, DiagramPoint> | undefined, list: T[], label: string, prior: Record<string, DiagramPoint>,
        deltas?: DiagramIdMap<DiagramPoint>, moved?: DiagramIdSet,
    ) => {
        if (entries !== undefined && !isRecord(entries)) fail('invalid-operation', `${label} positions must be a plain object`);
        const seen = new DiagramIdSet();
        for (const [rawID, rawPt] of Object.entries(entries ?? {})) {
            const item = requireById(list, ref(stage, rawID), label).Item;
            if (seen.Has(item.ID)) fail('invalid-operation', `Duplicate ${label.toLowerCase()} "${item.ID}" in move_elements`);
            seen.Add(item.ID);
            assertMutable(stage.doc, item);
            const next = pt(rawPt);
            prior[item.ID] = { ...item.Position };
            deltas?.Set(item.ID, { X: next.X - item.Position.X, Y: next.Y - item.Position.Y });
            item.Position = next;
            moved?.Add(item.ID);
        }
    };
    moveMap(op.GroupPositions, stage.doc.Groups, 'Group', priorG, gDeltas, movedG);
    moveMap(op.NodePositions, stage.doc.Nodes, 'Node', priorN, nDeltas, movedN);
    moveMap(op.AnnotationPositions, stage.doc.Annotations ?? [], 'Annotation', priorA);
    if (op.EdgeWaypoints !== undefined && !isRecord(op.EdgeWaypoints)) fail('invalid-operation', 'EdgeWaypoints must be a plain object');
    for (const [rawID, pts] of Object.entries(op.EdgeWaypoints ?? {})) {
        const e = requireById(stage.doc.Edges, ref(stage, rawID), 'Edge').Item;
        if (explicitE.Has(e.ID)) fail('invalid-operation', `Duplicate edge "${e.ID}" in move_elements`);
        assertLayerUnlocked(stage.doc, e.LayerID, e.ID);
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
    const gMap = new DiagramIdMap<DiagramGroup>();
    for (const g of stage.doc.Groups) gMap.Set(g.ID, g);
    const deltaOf = (pID: string | null | undefined): DiagramPoint | undefined => {
        const seen = new DiagramIdSet();
        for (let cur = pID; cur && !seen.Has(cur); cur = gMap.Get(cur)?.ParentGroupID) {
            seen.Add(cur);
            const d = gDeltas.Get(cur);
            if (d) return d;
        }
        return undefined;
    };
    for (const g of stage.doc.Groups) {
        const d = !movedG.Has(g.ID) ? deltaOf(g.ParentGroupID) : undefined;
        if (!d) continue;
        assertMutable(stage.doc, g);
        priorG[g.ID] = { ...g.Position };
        g.Position = { X: g.Position.X + d.X, Y: g.Position.Y + d.Y };
    }
    for (const n of stage.doc.Nodes) {
        const d = !movedN.Has(n.ID) ? deltaOf(n.GroupID) : undefined;
        if (!d) continue;
        assertMutable(stage.doc, n);
        priorN[n.ID] = { ...n.Position };
        n.Position = { X: n.Position.X + d.X, Y: n.Position.Y + d.Y };
        nDeltas.Set(n.ID, d);
    }
    for (const e of stage.doc.Edges) {
        if (!e.Waypoints?.length || explicitE.Has(e.ID)) continue;
        const ds = nDeltas.Get(e.SourceNodeID);
        const dt = nDeltas.Get(e.TargetNodeID);
        if (!ds || !dt || ds.X !== dt.X || ds.Y !== dt.Y) continue;
        assertLayerUnlocked(stage.doc, e.LayerID, e.ID);
        priorW[e.ID] = CloneDiagramValue(e.Waypoints);
        e.Waypoints = e.Waypoints.map((w) => ({ X: w.X + ds.X, Y: w.Y + ds.Y }));
    }
}

function applyLayoutOp(
    stage: OpStage,
    op: Extract<DiagramOperation, { Type: 'auto_layout' | 'align_nodes' | 'distribute_nodes' | 'auto_size_groups' }>,
): DiagramOperation[] {
    if (op.Type === 'auto_layout' || op.Type === 'auto_size_groups') {
        const pageID = op.PageID ? ref(stage, op.PageID) : undefined;
        const layerID = op.LayerID ? ref(stage, op.LayerID) : undefined;
        if (pageID && !findPage(stage.doc, pageID)) fail('not-found', `Page "${pageID}" not found`);
        if (layerID) {
            const l = assertLayerUnlocked(stage.doc, layerID, op.Type);
            if (pageID && !DiagramIdsEqual(l.PageID, pageID)) fail('invalid-placement', 'LayerID does not belong to PageID');
        }
        const before = CloneDiagramValue(stage.doc);
        if (op.Type === 'auto_layout') {
            stage.doc = AutoLayoutDiagramDocument(stage.doc, {
                ...op.Options, Direction: NormalizeDiagramLayoutDirection(op.Direction), PageID: pageID, LayerID: layerID,
            });
        } else {
            const groupSet = op.GroupIDs
                ? new DiagramIdSet(op.GroupIDs.map((rawID) => {
                      const g = requireById(stage.doc.Groups, ref(stage, rawID), 'Group').Item;
                      assertMutable(stage.doc, g);
                      return g.ID;
                  })) : undefined;
            stage.doc.Groups = AutoSizeDiagramGroups(stage.doc, undefined, { PageID: pageID, LayerID: layerID, GroupIDs: groupSet });
        }
        return diffLayoutInverse(before, stage.doc);
    }
    const seen = new DiagramIdSet();
    const nodes = op.NodeIDs.map((rawID) => {
        const n = requireById(stage.doc.Nodes, ref(stage, rawID), 'Node').Item;
        if (seen.Has(n.ID)) fail('invalid-operation', `Duplicate node "${n.ID}"`);
        seen.Add(n.ID);
        assertMutable(stage.doc, n);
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
        if (canonicalStringify(b.Position) !== canonicalStringify(a.Position) || canonicalStringify(b.Ports) !== canonicalStringify(a.Ports)) {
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
        if (canonicalStringify(b.Position) !== canonicalStringify(a.Position) || canonicalStringify(b.Size) !== canonicalStringify(a.Size)) {
            inv.push({ Type: 'update_group', GroupID: b.ID, Changes: { Position: b.Position, Size: b.Size } });
        }
    });
    return inv;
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
            const prior = stage.doc.Theme ? CloneDiagramValue(stage.doc.Theme) : null;
            if (op.Theme === null) delete stage.doc.Theme;
            else stage.doc.Theme = (CopyDiagramData({ v: op.Theme }) as { v: DiagramThemeBinding }).v;
            return [{ Type: 'apply_brand_kit', Theme: prior }];
        }
        case 'update_document': {
            const { Patch, Clear } = parseUpdate(op.Changes, op.Clear, DOC_KEYS);
            const prior = applyFields(stage.doc as unknown as Record<string, unknown>, Patch, Clear);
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
    for (const [layerKey, ops] of byLayer.Entries()) {
        const layer = findLayer(finalDoc, layerKey);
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

function stageOperations(
    document: DiagramDocument,
    operations: readonly DiagramOperation[],
    options: DiagramOperationOptions,
    enforceDefaultLimit: boolean,
    isInverse = false,
): DiagramOperationResult {
    const baseDoc = NormalizeDiagramDocument(document, { wire: true, maxTokens: options.MaxTokens });
    const baseRevision = ComputeDiagramRevision(baseDoc, options.MaxTokens);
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
    const retiredIDs = allIds(baseDoc);
    if (options.ReservedIDs) for (const id of options.ReservedIDs) retiredIDs.Add(id);
    const isRestore = isInverse || options.AllowReservedIDs === true;
    const stage: OpStage = { doc: CloneDiagramValue(baseDoc), tempIDs: new DiagramIdMap(), allocatedIDs: {}, retiredIDs, warnings: [], options, isInverse: isRestore };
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
    try {
        finalDoc = NormalizeDiagramDocument(stage.doc, {
            wire: true,
            maxTokens: options.MaxTokens,
            ...(isRestore ? {} : { edit: { previous: baseDoc } }),
        });
    } catch (error) {
        return {
            Success: false, Code: 'validation-failed', Message: error instanceof Error ? error.message : String(error),
            FailedIndex: operations.length > 0 ? operations.length - 1 : -1, Revision: baseRevision,
        };
    }
    if (!isRestore) {
        const zIndexRestores = buildZIndexRestores(baseDoc, stage.doc, finalDoc);
        if (zIndexRestores.length > 0) inverseSteps.push(zIndexRestores);
    }
    const finalRevision = ComputeDiagramRevision(finalDoc, options.MaxTokens);
    const inverse = inverseSteps.reverse().flat();
    if (!isInverse && (inverse.length > 0 || finalRevision !== baseRevision)) {
        const verification = stageOperations(finalDoc, inverse, { AllowReservedIDs: true, MaxTokens: options.MaxTokens }, false, true);
        if (!verification.Success || verification.Revision !== baseRevision) {
            return {
                Success: false,
                Code: 'validation-failed',
                Message: verification.Success
                    ? `Inverse verification failed: expected revision "${baseRevision}", got "${verification.Revision}"`
                    : `Inverse verification failed [${verification.Code}]: ${verification.Message}`,
                FailedIndex: operations.length > 0 ? operations.length - 1 : -1,
                Revision: baseRevision,
            };
        }
    }
    const diff = DiffDiagramDocuments(baseDoc, finalDoc);
    const candidate: DiagramOperationCandidate = {
        Success: true, BaseRevision: baseRevision, Revision: finalRevision, Document: finalDoc,
        Inverse: inverse, AllocatedIDs: stage.allocatedIDs, AddedIDs: diff.Added, ChangedIDs: diff.Changed,
        RemovedIDs: diff.Removed, OperationsExecuted: operations.length, Warnings: stage.warnings,
    };
    candidateBases.set(candidate, baseDoc);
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
    const liveDoc = NormalizeDiagramDocument(currentDocument, { wire: true, maxTokens: options.MaxTokens });
    const liveRevision = ComputeDiagramRevision(liveDoc, options.MaxTokens);
    if (liveRevision !== candidate.BaseRevision) {
        const baseDoc = options.BaseDocument ?? candidateBases.get(candidate);
        const changed = baseDoc
            ? (() => {
                  const diff = DiffDiagramDocuments(baseDoc, liveDoc);
                  return [...new Set([...diff.Added, ...diff.Changed, ...diff.Removed])].sort();
              })()
            : undefined;
        return {
            Success: false, Code: 'stale-revision', Message: `Live revision "${liveRevision}" diverged from "${candidate.BaseRevision}"`,
            FailedIndex: -1, Revision: liveRevision, ...(changed !== undefined && { ChangedIDs: changed }),
        };
    }
    const verified = NormalizeDiagramDocument(candidate.Document, { wire: true, maxTokens: options.MaxTokens });
    if (ComputeDiagramRevision(verified, options.MaxTokens) !== candidate.Revision) {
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
