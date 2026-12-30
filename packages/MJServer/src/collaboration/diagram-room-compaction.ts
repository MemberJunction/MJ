import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { DocumentToolLibrary, type ParsedMarkdownLogicalBlock } from '@memberjunction/ai-agents';
import { ValidateArtifactContentMutationAgainstLocks } from '@memberjunction/core-entities';
import {
    CanonicalDiagramKey,
    CloneDiagramValue,
    DiagramIdSet,
    DiagramIdsEqual,
    ExportDiagramToJson,
    ImportDiagramFromJson,
    type DiagramAnchor,
    type DiagramDocument,
} from '@memberjunction/diagram-core';
import {
    ApplyStoredWorkflowVisualSuggestion,
    ParseStoredWorkflowVisualSuggestion,
    ValidateWorkflowVisualRoots,
    type WorkflowDraftDocument,
} from '@memberjunction/workflow-studio-core';
import {
    ParseWorkflowDraftContent,
    ReadWorkflowDraftMap,
    WORKFLOW_DRAFT_MAP,
    WriteWorkflowDraftMap,
    type ArtifactJsonValue,
    type WorkflowMapValue,
} from '@memberjunction/ai-core-plus';
import {
    COLLAB_COMMENTS_ROOT,
    COLLAB_SUGGESTIONS_ROOT,
    WORKFLOW_VISUAL_ROOT_KEYS,
    type ArtifactRoomKind,
} from './artifact-room-kind.js';
import {
    ApplyDiagramOperationsToCrdt,
    ApplyMinimalTextDiffToYText,
    AreDiagramDocumentsCanonicallyEqual,
    CanonicalDiagramJsonStringify,
    ComputeBoundedSequenceDiff,
    DIAGRAM_META_MUTABLE_KEYS,
    ExtractDiagramMetaRecord,
    HasDiagramCrdtContent,
    MaterializeDiagram,
    PopulateDiagramCrdt,
    ReadDiagramFromCrdt,
    ReconstructDiagramJsonFromCrdt,
    ValidateDiagramCrdt,
    ValidateDiagramCrdtOperationShape,
    ValidateDiagramMutationAgainstLocks,
    type DiagramCrdtOperation,
    type DiagramRepairDiagnostic,
} from '@memberjunction/artifacts-core';

export const SERVER_REPAIR_ORIGIN = 'server-repair';
export const SERVER_REVIEW_ORIGIN = 'server-review';
export const SERVER_COMMENT_SIGNAL_ORIGIN = 'server-comment-signal';

const documentBlockParser = new DocumentToolLibrary();

const DIAGRAM_OP_KINDS = new Set<string>([
    'set-meta', 'upsert-page', 'delete-page', 'upsert-layer', 'delete-layer',
    'upsert-node', 'delete-node', 'upsert-edge', 'delete-edge',
    'upsert-group', 'delete-group', 'upsert-annotation', 'delete-annotation',
]);

const WORKFLOW_VISUAL_ONLY_ALLOWED_KEYS = new Set<string>(['Revision', ...WORKFLOW_VISUAL_ROOT_KEYS]);
const UNSAFE_PATCH_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);
const WORKFLOW_VISUAL_NODE_KEYS = new Set<string>(['Position', 'Size', 'GroupID', 'Shape', 'Collapsed', 'AccentToken']);
const WORKFLOW_VISUAL_EDGE_KEYS = new Set<string>(['Routing', 'Waypoints', 'LabelPlacement']);
const WORKFLOW_VISUAL_GROUP_KEYS = new Set<string>(['ID', 'Kind', 'Label', 'Position', 'Size', 'ParentGroupID', 'Orientation', 'AccentToken']);
const WORKFLOW_VISUAL_ANNOTATION_KEYS = new Set<string>(['ID', 'Kind', 'Text', 'Position', 'Size', 'Anchor', 'Tone']);
const WORKFLOW_VISUAL_SETTINGS_KEYS = new Set<string>(['Direction', 'Theme', 'SchemaVersion']);
const WORKFLOW_VISUAL_THEME_KEYS = new Set<string>(['BrandKitID', 'BrandKitVersionID', 'PresetID', 'Appearance', 'Tokens']);
const WORKFLOW_VISUAL_THEME_TOKEN_KEYS = new Set<string>([
    'Background', 'Surface', 'SurfaceCard', 'Border', 'BorderStrong', 'TextPrimary', 'TextSecondary', 'Accent', 'EdgeStroke',
]);
const WORKFLOW_ALLOWED_SHAPES = new Set<string>([
    'process', 'decision', 'start-end', 'database', 'note', 'swimlane', 'group', 'subprocess', 'data',
    'document', 'actor', 'manual-operation', 'sticky', 'callout', 'page-reference', 'lifeline', 'table', 'card', 'custom',
]);
const WORKFLOW_ALLOWED_ROUTINGS = new Set<string>(['orthogonal', 'curved', 'straight']);
const WORKFLOW_ALLOWED_TONES = new Set<string>(['neutral', 'brand', 'success', 'warning', 'error', 'info']);
const MAX_WORKFLOW_GROUP_CYCLE_DEPTH = 64; // Bounds parent-group cycle walks in workflow visual overlays

export interface DiagramCompactionCleanupResult {
    Cleaned: boolean;
    StateVectorChanged?: boolean;
    DeltaBytes?: Uint8Array;
    MaterializedJson?: string;
    Diagnostics: DiagramRepairDiagnostic[];
}

export interface SuggestionTargetAnchor {
    Domain?: string;
    BlockID?: string;
    PageID?: string;
    Kind?: 'node' | 'edge' | 'group' | 'annotation' | 'canvas';
    ElementID?: string;
    Point?: { X: number; Y: number };
    Quote?: string;
}

export interface ComputeSuggestionTargetHashOptions {
    Anchor?: SuggestionTargetAnchor | null;
    Operations?: readonly DiagramCrdtOperation[] | null;
    ProposedReplacement?: string | null;
    OriginalSlice?: string | null;
}

export interface ServerReviewTransactionRequest {
    RoomKind: ArtifactRoomKind;
    SuggestionID: string;
    Decision: 'accept' | 'reject';
    ReviewerUserID: string;
    IsOwner: boolean;
    ReviewComment?: string;
    ExpectedRevisionHash?: string;
    ProposedContent?: string;
    DiagramOperations?: readonly DiagramCrdtOperation[];
    CurrentContent: string;
    FallbackSuggestions?: Array<Record<string, ArtifactJsonValue>>;
}

export interface ServerReviewTransactionResult {
    Success: boolean;
    Status?: 'Accepted' | 'Rejected';
    ErrorCode?: 'NOT_FOUND' | 'ALREADY_REVIEWED' | 'STALE_REVISION' | 'LOCK_VIOLATION' | 'INVALID_CONTENT' | 'UNSUPPORTED_KIND';
    ErrorMessage?: string;
    UpdatedContent?: string;
    UpdatedSuggestions?: Array<Record<string, ArtifactJsonValue>>;
    ReviewedAt?: string;
}

const uint8ArraysEqual = (a: Uint8Array, b: Uint8Array): boolean =>
    a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);

const sha256Hex = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

function parseCanonicalDiagram(content: string): DiagramDocument | null {
    try {
        const parsed = ImportDiagramFromJson(content);
        const meta = ExtractDiagramMetaRecord(parsed);
        return MaterializeDiagram({
            Meta: meta,
            Pages: parsed.Pages ?? [],
            Layers: parsed.Layers ?? [],
            Nodes: parsed.Nodes,
            Edges: parsed.Edges,
            Groups: parsed.Groups,
            Annotations: parsed.Annotations ?? [],
        }).Document;
    } catch {
        return null;
    }
}

function isFullDiagramJson(raw: string | null | undefined): boolean {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed.startsWith('{')) return false;
    try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        return Boolean(
            parsed &&
                typeof parsed === 'object' &&
                !Array.isArray(parsed) &&
                Array.isArray(parsed['Nodes']) &&
                Array.isArray(parsed['Edges']) &&
                Array.isArray(parsed['Groups']) &&
                parseCanonicalDiagram(trimmed) !== null
        );
    } catch {
        return false;
    }
}

function isDiagramCrdtOp(value: unknown): value is DiagramCrdtOperation {
    return ValidateDiagramCrdtOperationShape(value).Valid;
}

function looksLikeDiagramOpCandidate(value: unknown): boolean {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const kind = (value as Record<string, unknown>)['Kind'];
    return typeof kind === 'string' && DIAGRAM_OP_KINDS.has(kind);
}

/** Extracts normalized anchor coordinates/IDs from a stored suggestion's `Anchor` field (camelCase or PascalCase). */
export function ExtractSuggestionTargetAnchor(rawAnchor: unknown): SuggestionTargetAnchor | null {
    if (!rawAnchor || typeof rawAnchor !== 'object' || Array.isArray(rawAnchor)) return null;
    const rec = rawAnchor as Record<string, unknown>;
    const pickStr = (a: string, b: string): string | undefined => {
        const val = rec[a] ?? rec[b];
        return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
    };
    const rawKind = pickStr('Kind', 'kind');
    const kind =
        rawKind === 'node' || rawKind === 'edge' || rawKind === 'group' || rawKind === 'annotation' || rawKind === 'canvas'
            ? rawKind
            : undefined;
    const ptRaw = (rec['Point'] ?? rec['point']) as { X?: unknown; Y?: unknown } | undefined;
    const point =
        ptRaw && typeof ptRaw === 'object' && typeof ptRaw.X === 'number' && typeof ptRaw.Y === 'number'
            ? { X: ptRaw.X, Y: ptRaw.Y }
            : undefined;
    const blockId = pickStr('BlockID', 'BlockId') ?? pickStr('blockId', 'blockID');
    const anchor: SuggestionTargetAnchor = {
        ...(pickStr('Domain', 'domain') ? { Domain: pickStr('Domain', 'domain') } : {}),
        ...(blockId ? { BlockID: blockId } : {}),
        ...(pickStr('PageID', 'pageId') ? { PageID: pickStr('PageID', 'pageId') } : {}),
        ...(kind ? { Kind: kind } : {}),
        ...(pickStr('ElementID', 'elementId') ? { ElementID: pickStr('ElementID', 'elementId') } : {}),
        ...(point ? { Point: point } : {}),
        ...(pickStr('Quote', 'quote') ? { Quote: pickStr('Quote', 'quote') } : {}),
    };
    return Object.keys(anchor).length > 0 ? anchor : null;
}

function inspectDiagramOperationsFromReplacement(
    raw: string | null | undefined
): { Operations: DiagramCrdtOperation[] | null; Error?: string } {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return { Operations: null };
    try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
            if (parsed.length === 0) return { Operations: null, Error: 'Diagram operations array cannot be empty.' };
            const ops: DiagramCrdtOperation[] = [];
            for (const item of parsed) {
                const check = ValidateDiagramCrdtOperationShape(item);
                if (!check.Valid) return { Operations: null, Error: check.Error ?? 'Invalid diagram operation in array.' };
                ops.push(item as DiagramCrdtOperation);
            }
            return { Operations: ops };
        }
        if (looksLikeDiagramOpCandidate(parsed)) {
            const check = ValidateDiagramCrdtOperationShape(parsed);
            if (!check.Valid) return { Operations: null, Error: check.Error ?? 'Invalid diagram operation payload.' };
            return { Operations: [parsed as DiagramCrdtOperation] };
        }
    } catch {
        // Not an operation JSON payload
    }
    return { Operations: null };
}

function parseDiagramOperationsFromReplacement(raw: string | null | undefined): DiagramCrdtOperation[] | null {
    return inspectDiagramOperationsFromReplacement(raw).Operations;
}

/**
 * Inspects stored Diagram CRDT operations on a suggestion record or its `ProposedReplacement`,
 * surfacing shape validation errors (e.g., bare `{Kind:'upsert-node'}`) instead of silently
 * falling through or throwing `TypeError` (F-3, F-5).
 */
export function InspectStoredDiagramOperations(
    target: Record<string, ArtifactJsonValue>
): { Operations: DiagramCrdtOperation[] | null; Error?: string } {
    for (const key of ['DiagramOperations', 'ProposedOperations', 'Operations'] as const) {
        const candidate = target[key];
        if (candidate === undefined || candidate === null) continue;
        if (!Array.isArray(candidate) || candidate.length === 0) {
            return { Operations: null, Error: `Suggestion field '${key}' must be a non-empty array of Diagram operations.` };
        }
        for (const item of candidate) {
            const check = ValidateDiagramCrdtOperationShape(item);
            if (!check.Valid) return { Operations: null, Error: check.Error ?? `Invalid operation in '${key}'.` };
        }
        return { Operations: candidate as unknown as DiagramCrdtOperation[] };
    }
    return inspectDiagramOperationsFromReplacement(
        typeof target['ProposedReplacement'] === 'string' ? target['ProposedReplacement'] : null
    );
}

/** Extracts validated typed Diagram CRDT operations from a suggestion record or its `ProposedReplacement` (F-3). */
export function ExtractStoredDiagramOperations(target: Record<string, ArtifactJsonValue>): DiagramCrdtOperation[] | null {
    return InspectStoredDiagramOperations(target).Operations;
}

/** Validates that a Workflow suggestion only modifies visual overlay properties, never executable fields (§2.6, §4.3). */
export function ValidateWorkflowVisualOnlyDraftMutation(
    currentDraftJson: string,
    proposedDraftJson: string
): { Valid: boolean; Reason?: string } {
    const current = ParseWorkflowDraftContent(currentDraftJson);
    const proposed = ParseWorkflowDraftContent(proposedDraftJson);
    if (!current || !proposed) return { Valid: false, Reason: 'Invalid Workflow draft content in suggestion.' };
    const stripExecutable = (d: Record<string, unknown>): string =>
        CanonicalDiagramJsonStringify(
            Object.fromEntries(Object.entries(d).filter(([k]) => !WORKFLOW_VISUAL_ONLY_ALLOWED_KEYS.has(k)))
        );
    if (stripExecutable(current as unknown as Record<string, unknown>) !== stripExecutable(proposed as unknown as Record<string, unknown>)) {
        return { Valid: false, Reason: 'Workflow visual suggestions cannot mutate executable steps, paths, prompts, actions, or triggers.' };
    }
    return { Valid: true };
}

/** Applies canonical cleanup of dangling raw Diagram CRDT rows ONLY on the compaction lease holder (§2.4.2). */
export function ApplyDiagramCompactionCleanup(doc: Y.Doc, expectedStateVector?: Uint8Array): DiagramCompactionCleanupResult {
    if (expectedStateVector && !uint8ArraysEqual(Y.encodeStateVector(doc), expectedStateVector)) {
        return { Cleaned: false, StateVectorChanged: true, Diagnostics: [] };
    }
    const materialized = ReadDiagramFromCrdt(doc);
    if (!materialized) return { Cleaned: false, Diagnostics: [] };
    if (!materialized.NeedsCompactionCleanup) {
        return { Cleaned: false, MaterializedJson: ExportDiagramToJson(materialized.Document, false), Diagnostics: [] };
    }
    const preWriteSv = Y.encodeStateVector(doc);
    if (expectedStateVector && !uint8ArraysEqual(preWriteSv, expectedStateVector)) {
        return { Cleaned: false, StateVectorChanged: true, Diagnostics: [] };
    }
    if (!PopulateDiagramCrdt(doc, materialized.Document, { Origin: SERVER_REPAIR_ORIGIN })) {
        return { Cleaned: false, Diagnostics: materialized.Diagnostics };
    }
    return {
        Cleaned: true,
        DeltaBytes: Y.encodeStateAsUpdate(doc, preWriteSv),
        MaterializedJson: ExportDiagramToJson(materialized.Document, false),
        Diagnostics: materialized.Diagnostics,
    };
}

/** Hydrates a Diagram room from persisted `YjsState` bytes, upgrading valid legacy `Y.Text('content')` checkpoints on open. */
export function HydrateDiagramWorkingState(
    doc: Y.Doc,
    stateBytes: Uint8Array,
    deterministicClientId: (seed: string) => number,
    seed: string
): { applied: boolean; changed: boolean } {
    const probe = new Y.Doc();
    try {
        Y.applyUpdate(probe, stateBytes, 'hydrate');
        const text = probe.getText('content');
        const hasMaps = HasDiagramCrdtContent(probe);
        if (hasMaps && text.length === 0) {
            if (!ValidateDiagramCrdt(probe).Valid) return { applied: false, changed: true };
            Y.applyUpdate(doc, stateBytes, 'hydrate');
            return { applied: true, changed: false };
        }
        if (!hasMaps && text.length > 0) {
            const rawText = text.toString();
            const parsed = ImportDiagramFromJson(rawText);
            const hash = sha256Hex(rawText);
            probe.clientID = deterministicClientId(`diagram:${seed}:${hash}`);
            probe.transact(() => {
                text.delete(0, text.length);
                PopulateDiagramCrdt(probe, parsed);
            }, 'hydrate');
            Y.applyUpdate(doc, Y.encodeStateAsUpdate(probe), 'hydrate');
            return { applied: true, changed: true };
        }
        return { applied: false, changed: true };
    } catch {
        return { applied: false, changed: true };
    } finally {
        probe.destroy();
    }
}

export function SeedDiagramDoc(doc: Y.Doc, content: string, origin = 'seed'): boolean {
    if (!content?.trim()) return false;
    try {
        return PopulateDiagramCrdt(doc, ImportDiagramFromJson(content), { Origin: origin });
    } catch {
        return false;
    }
}

/** Writes an opaque server-side thread invalidation token (thread key + revision only) into `Y.Map('comments')` (§2.4.1, §2.6). */
export function WriteServerCommentInvalidation(doc: Y.Doc, threadKey: string, revision: string | number): void {
    const safeKey = threadKey.trim();
    const revStr = String(revision).trim();
    if (!safeKey || !revStr) return;
    doc.transact(() => {
        const commentsMap = doc.getMap<string>(COLLAB_COMMENTS_ROOT);
        if (commentsMap.get(safeKey) !== revStr) commentsMap.set(safeKey, revStr);
    }, SERVER_COMMENT_SIGNAL_ORIGIN);
}

/** Deterministic SHA-256 revision hash over canonicalized whole-document content. */
export function ComputeCanonicalRevisionHash(roomKind: ArtifactRoomKind, content: string): string {
    if (roomKind === 'diagram') {
        const materialized = parseCanonicalDiagram(content);
        if (materialized) return sha256Hex(ExportDiagramToJson(materialized, false));
    } else if (roomKind === 'workflow') {
        const parsed = ParseWorkflowDraftContent(content) as unknown as Record<string, unknown> | null;
        if (parsed) {
            const normalized: Record<string, unknown> = { ...parsed };
            for (const vk of WORKFLOW_VISUAL_ROOT_KEYS) {
                const val = normalized[vk];
                if (val && typeof val === 'object' && !Array.isArray(val)) {
                    const keys = Object.keys(val as Record<string, unknown>);
                    if (keys.length === 0 || (vk === 'VisualSettings' && keys.length === 1 && keys[0] === 'SchemaVersion')) {
                        delete normalized[vk];
                    }
                }
            }
            return sha256Hex(CanonicalDiagramJsonStringify(normalized));
        }
    }
    return sha256Hex(content);
}

function findEntryCaseInsensitive(
    record: Record<string, unknown> | null | undefined,
    targetId: string
): unknown {
    if (!record || typeof record !== 'object') return null;
    if (targetId in record) return record[targetId] ?? null;
    for (const [k, v] of Object.entries(record)) {
        if (DiagramIdsEqual(k, targetId)) return v ?? null;
    }
    return null;
}

function collectDiagramOpsTargetSnapshot(
    doc: DiagramDocument,
    operations: readonly DiagramCrdtOperation[],
    anchor?: SuggestionTargetAnchor | null
): Record<string, unknown> {
    const targets: Record<string, unknown> = {};
    const addElement = (kind: string, id: string): void => {
        const key = `${kind}:${CanonicalDiagramKey(id)}`;
        if (key in targets) return;
        if (kind === 'page') targets[key] = (doc.Pages ?? []).find((p) => DiagramIdsEqual(p.ID, id)) ?? null;
        else if (kind === 'layer') targets[key] = (doc.Layers ?? []).find((l) => DiagramIdsEqual(l.ID, id)) ?? null;
        else if (kind === 'node') targets[key] = doc.Nodes.find((n) => DiagramIdsEqual(n.ID, id)) ?? null;
        else if (kind === 'edge') targets[key] = doc.Edges.find((e) => DiagramIdsEqual(e.ID, id)) ?? null;
        else if (kind === 'group') targets[key] = doc.Groups.find((g) => DiagramIdsEqual(g.ID, id)) ?? null;
        else if (kind === 'annotation') targets[key] = (doc.Annotations ?? []).find((a) => DiagramIdsEqual(a.ID, id)) ?? null;
    };
    const addAnchoredAnnotations = (
        scopeKey: string,
        predicate: (anchor: DiagramAnchor) => boolean
    ): void => {
        const affectedIds: string[] = [];
        for (const ann of doc.Annotations ?? []) {
            if (ann.Anchor && predicate(ann.Anchor)) {
                addElement('annotation', ann.ID);
                affectedIds.push(CanonicalDiagramKey(ann.ID));
            }
        }
        targets[scopeKey] = affectedIds.sort();
    };
    for (const op of operations) {
        if (!isDiagramCrdtOp(op)) continue;
        switch (op.Kind) {
            case 'set-meta': {
                const metaRecord = ExtractDiagramMetaRecord(doc);
                const metaSnapshot: Record<string, unknown> = { ID: doc.ID };
                for (const field of DIAGRAM_META_MUTABLE_KEYS) {
                    metaSnapshot[field] = metaRecord[field] ?? null;
                }
                targets['meta'] = metaSnapshot;
                break;
            }
            case 'upsert-page': addElement('page', op.Page.ID); break;
            case 'delete-page': addElement('page', op.PageID); break;
            case 'upsert-layer': addElement('layer', op.Layer.ID); break;
            case 'delete-layer': addElement('layer', op.LayerID); break;
            case 'upsert-node': addElement('node', op.Node.ID); break;
            case 'delete-node': {
                addElement('node', op.NodeID);
                const incidentEdgeIds: string[] = [];
                if (op.CascadeEdges !== false) {
                    for (const e of doc.Edges) {
                        if (DiagramIdsEqual(e.SourceNodeID, op.NodeID) || DiagramIdsEqual(e.TargetNodeID, op.NodeID)) {
                            addElement('edge', e.ID);
                            incidentEdgeIds.push(CanonicalDiagramKey(e.ID));
                        }
                    }
                    targets[`delete-node-edges:${CanonicalDiagramKey(op.NodeID)}`] = incidentEdgeIds.sort();
                }
                const removedEdgeSet = new DiagramIdSet(incidentEdgeIds);
                addAnchoredAnnotations(
                    `delete-node-annotations:${CanonicalDiagramKey(op.NodeID)}`,
                    (a) =>
                        (a.Kind === 'node' && DiagramIdsEqual(a.ElementID, op.NodeID)) ||
                        (a.Kind === 'edge' && removedEdgeSet.Has(a.ElementID))
                );
                break;
            }
            case 'upsert-edge':
                addElement('edge', op.Edge.ID);
                addElement('node', op.Edge.SourceNodeID);
                addElement('node', op.Edge.TargetNodeID);
                break;
            case 'delete-edge':
                addElement('edge', op.EdgeID);
                addAnchoredAnnotations(
                    `delete-edge-annotations:${CanonicalDiagramKey(op.EdgeID)}`,
                    (a) => a.Kind === 'edge' && DiagramIdsEqual(a.ElementID, op.EdgeID)
                );
                break;
            case 'upsert-group': addElement('group', op.Group.ID); break;
            case 'delete-group': {
                addElement('group', op.GroupID);
                if (op.DeleteMembers) {
                    const memberNodes = doc.Nodes.filter((n) => DiagramIdsEqual(n.GroupID, op.GroupID));
                    const memberIdSet = new DiagramIdSet(memberNodes.map((n) => n.ID));
                    const incidentEdges = doc.Edges.filter(
                        (e) => memberIdSet.Has(e.SourceNodeID) || memberIdSet.Has(e.TargetNodeID)
                    );
                    const removedEdgeSet = new DiagramIdSet(incidentEdges.map((e) => e.ID));
                    const childGroups = doc.Groups.filter((g) => DiagramIdsEqual(g.ParentGroupID, op.GroupID));
                    for (const member of memberNodes) addElement('node', member.ID);
                    for (const edge of incidentEdges) addElement('edge', edge.ID);
                    for (const childGroup of childGroups) addElement('group', childGroup.ID);
                    targets[`delete-group-members:${CanonicalDiagramKey(op.GroupID)}`] = {
                        MemberNodeIDs: memberNodes.map((n) => CanonicalDiagramKey(n.ID)).sort(),
                        IncidentEdgeIDs: incidentEdges.map((e) => CanonicalDiagramKey(e.ID)).sort(),
                        ChildGroupIDs: childGroups.map((g) => CanonicalDiagramKey(g.ID)).sort(),
                    };
                    addAnchoredAnnotations(
                        `delete-group-annotations:${CanonicalDiagramKey(op.GroupID)}`,
                        (a) =>
                            (a.Kind === 'group' && DiagramIdsEqual(a.ElementID, op.GroupID)) ||
                            (a.Kind === 'node' && memberIdSet.Has(a.ElementID)) ||
                            (a.Kind === 'edge' && removedEdgeSet.Has(a.ElementID))
                    );
                } else {
                    addAnchoredAnnotations(
                        `delete-group-annotations:${CanonicalDiagramKey(op.GroupID)}`,
                        (a) => a.Kind === 'group' && DiagramIdsEqual(a.ElementID, op.GroupID)
                    );
                }
                break;
            }
            case 'upsert-annotation': addElement('annotation', op.Annotation.ID); break;
            case 'delete-annotation':
                addElement('annotation', op.AnnotationID);
                addAnchoredAnnotations(
                    `delete-annotation-annotations:${CanonicalDiagramKey(op.AnnotationID)}`,
                    (a) => a.Kind === 'annotation' && DiagramIdsEqual(a.ElementID, op.AnnotationID)
                );
                break;
        }
    }
    if (anchor?.ElementID && anchor.Kind && anchor.Kind !== 'canvas' && anchor.ElementID !== 'root') {
        addElement(anchor.Kind, anchor.ElementID);
    }
    return targets;
}

function parseWorkflowVisualPatch(
    rawReplacement: string
): { Patch?: Record<string, Record<string, unknown>>; Error?: string } {
    const trimmed = rawReplacement.trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
        return { Error: 'Workflow visual suggestions must contain a validated visual overlay patch (e.g. {"VisualNodesByID":{...}}) or visual-only Workflow draft JSON.' };
    }
    try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { Error: 'Stored Workflow suggestion patch must be a JSON object.' };
        }
        const patchObj = parsed as Record<string, unknown>;
        const patchKeys = Object.keys(patchObj);
        if (patchKeys.length === 0) {
            return { Error: 'Stored Workflow visual patch is empty.' };
        }
        const validated: Record<string, Record<string, unknown>> = {};
        for (const k of patchKeys) {
            if (!WORKFLOW_VISUAL_ROOT_KEYS.has(k)) {
                return { Error: `Workflow visual suggestions cannot mutate non-visual root '${k}'.` };
            }
            const incoming = patchObj[k];
            if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
                return { Error: `Workflow visual patch field '${k}' must be a JSON object.` };
            }
            const entries: Record<string, unknown> = {};
            for (const [entryKey, entryVal] of Object.entries(incoming as Record<string, unknown>)) {
                if (UNSAFE_PATCH_KEYS.has(entryKey)) {
                    return { Error: `Unsafe key '${entryKey}' in Workflow visual patch.` };
                }
                entries[entryKey] = entryVal;
            }
            validated[k] = entries;
        }
        return { Patch: validated };
    } catch (err) {
        return { Error: err instanceof Error ? err.message : 'Malformed Workflow visual patch JSON.' };
    }
}

function collectWorkflowAnchorSlice(
    draft: Record<string, unknown>,
    kind: 'node' | 'edge' | 'group' | 'annotation',
    elementId: string
): unknown {
    if (kind === 'node') {
        return {
            Step: findEntryCaseInsensitive(draft['StepsByID'] as Record<string, unknown>, elementId),
            Visual: findEntryCaseInsensitive(draft['VisualNodesByID'] as Record<string, unknown>, elementId),
        };
    }
    if (kind === 'edge') {
        return {
            Path: findEntryCaseInsensitive(draft['PathsByID'] as Record<string, unknown>, elementId),
            Visual: findEntryCaseInsensitive(draft['VisualEdgesByID'] as Record<string, unknown>, elementId),
        };
    }
    if (kind === 'group') {
        return findEntryCaseInsensitive(draft['VisualGroupsByID'] as Record<string, unknown>, elementId);
    }
    return findEntryCaseInsensitive(draft['VisualAnnotationsByID'] as Record<string, unknown>, elementId);
}

/**
 * Computes a deterministic SHA-256 hash scoped to the affected target element/operations rather
 * than the whole document so unrelated concurrent edits do not falsely invalidate a suggestion (F-3, F-4, §2.6).
 */
export function ComputeSuggestionTargetHash(
    roomKind: ArtifactRoomKind,
    content: string,
    options?: ComputeSuggestionTargetHashOptions
): string {
    const anchor = options?.Anchor ?? null;
    const ops = options?.Operations ?? null;

    if (roomKind === 'diagram') {
        const doc = parseCanonicalDiagram(content);
        if (!doc) return sha256Hex(content);

        // F-3: Derive typed Diagram operations from ProposedReplacement when Operations wasn't passed explicitly
        // so proposal and acceptance always share one canonical target-hash code path.
        const effectiveOps =
            ops && ops.length > 0
                ? ops
                : parseDiagramOperationsFromReplacement(options?.ProposedReplacement);
        if (effectiveOps && effectiveOps.length > 0) {
            return sha256Hex(CanonicalDiagramJsonStringify({
                Scope: 'diagram-ops',
                Targets: collectDiagramOpsTargetSnapshot(doc, effectiveOps, anchor),
            }));
        }
        // Full-document replacement suggestions target the whole document so unrelated edits are never silently clobbered.
        if (isFullDiagramJson(options?.ProposedReplacement)) {
            return ComputeCanonicalRevisionHash('diagram', content);
        }
        if (anchor?.Kind && anchor.Kind !== 'canvas' && anchor.ElementID && anchor.ElementID !== 'root') {
            let targetElem: unknown = null;
            if (anchor.Kind === 'node') targetElem = doc.Nodes.find((n) => DiagramIdsEqual(n.ID, anchor.ElementID)) ?? null;
            else if (anchor.Kind === 'edge') targetElem = doc.Edges.find((e) => DiagramIdsEqual(e.ID, anchor.ElementID)) ?? null;
            else if (anchor.Kind === 'group') targetElem = doc.Groups.find((g) => DiagramIdsEqual(g.ID, anchor.ElementID)) ?? null;
            else if (anchor.Kind === 'annotation') targetElem = (doc.Annotations ?? []).find((a) => DiagramIdsEqual(a.ID, anchor.ElementID)) ?? null;
            return sha256Hex(CanonicalDiagramJsonStringify({
                Scope: 'diagram-element',
                Kind: anchor.Kind,
                PageID: CanonicalDiagramKey(anchor.PageID ?? ''),
                ElementID: CanonicalDiagramKey(anchor.ElementID),
                Target: targetElem,
            }));
        }
        if (anchor?.Kind === 'canvas' && anchor.PageID) {
            const pageId = anchor.PageID;
            return sha256Hex(CanonicalDiagramJsonStringify({
                Scope: 'diagram-page',
                PageID: CanonicalDiagramKey(pageId),
                Page: (doc.Pages ?? []).find((p) => DiagramIdsEqual(p.ID, pageId)) ?? null,
                Layers: (doc.Layers ?? []).filter((l) => DiagramIdsEqual(l.PageID, pageId)),
                Nodes: doc.Nodes.filter((n) => DiagramIdsEqual(n.PageID, pageId)),
                Edges: doc.Edges.filter((e) => DiagramIdsEqual(e.PageID, pageId)),
                Groups: doc.Groups.filter((g) => DiagramIdsEqual(g.PageID, pageId)),
                Annotations: (doc.Annotations ?? []).filter((a) => DiagramIdsEqual(a.PageID, pageId)),
            }));
        }
        return ComputeCanonicalRevisionHash('diagram', content);
    }

    if (roomKind === 'workflow') {
        const rawDraft = ParseWorkflowDraftContent(content) as unknown as Record<string, unknown> | null;
        if (!rawDraft) return sha256Hex(content);
        const draft: Record<string, unknown> = { ...rawDraft };
        for (const vk of WORKFLOW_VISUAL_ROOT_KEYS) {
            const val = draft[vk];
            if (val && typeof val === 'object' && !Array.isArray(val)) {
                const keys = Object.keys(val as Record<string, unknown>);
                if (keys.length === 0 || (vk === 'VisualSettings' && keys.length === 1 && keys[0] === 'SchemaVersion')) {
                    delete draft[vk];
                }
            }
        }

        const rawWfReplacement = typeof options?.ProposedReplacement === 'string' ? options.ProposedReplacement.trim() : '';

        // F-4: Inspect replacement scope BEFORE the anchor-only branch so anchored Workflow suggestions
        // covering a full draft or multiple rows can never silently revert concurrent visual edits to other rows.
        if (rawWfReplacement && ParseWorkflowDraftContent(rawWfReplacement)) {
            return ComputeCanonicalRevisionHash('workflow', content);
        }
        if (rawWfReplacement.startsWith('{') || rawWfReplacement.startsWith('[')) {
            const parsedPatch = rawWfReplacement.startsWith('{') ? parseWorkflowVisualPatch(rawWfReplacement) : {};
            if (parsedPatch.Patch) {
                const scopedTargets: Record<string, unknown> = {};
                for (const [sectionKey, incoming] of Object.entries(parsedPatch.Patch)) {
                    const currentSection = draft[sectionKey] as Record<string, unknown> | undefined;
                    if (sectionKey === 'VisualSettings') {
                        scopedTargets[sectionKey] = currentSection ?? null;
                    } else {
                        const entryTargets: Record<string, unknown> = {};
                        for (const entryKey of Object.keys(incoming)) {
                            entryTargets[CanonicalDiagramKey(entryKey)] = findEntryCaseInsensitive(currentSection, entryKey);
                        }
                        scopedTargets[sectionKey] = entryTargets;
                    }
                }
                if (anchor?.Kind && anchor.Kind !== 'canvas' && anchor.ElementID && anchor.ElementID !== 'root') {
                    scopedTargets['__anchor'] = {
                        Kind: anchor.Kind,
                        ElementID: CanonicalDiagramKey(anchor.ElementID),
                        Target: collectWorkflowAnchorSlice(draft, anchor.Kind, anchor.ElementID),
                    };
                }
                return sha256Hex(CanonicalDiagramJsonStringify({
                    Scope: 'workflow-visual-patch',
                    Targets: scopedTargets,
                }));
            }
            // C5-3: Scope guarded visual tool commands across EVERY element they touch (and full hash for layout_workflow).
            const parsedTool = ParseStoredWorkflowVisualSuggestion(
                { ProposedReplacement: rawWfReplacement, ...(anchor ? { Anchor: anchor } : {}) },
                draft as unknown as WorkflowDraftDocument,
            );
            if (!parsedTool.Error && parsedTool.Operations && parsedTool.Operations.length > 0) {
                const scopedToolTargets: Record<string, unknown> = {};
                for (const op of parsedTool.Operations) {
                    if (op.Type === 'layout_workflow' || (op.Type === 'set_visual_direction' && op.Relayout)) {
                        return ComputeCanonicalRevisionHash('workflow', content);
                    }
                    if (op.Type === 'set_visual_geometry') {
                        scopedToolTargets[`node:${CanonicalDiagramKey(op.StepID)}`] = findEntryCaseInsensitive(
                            draft['VisualNodesByID'] as Record<string, unknown> | undefined,
                            op.StepID,
                        );
                    } else if (op.Type === 'set_visual_edge') {
                        scopedToolTargets[`edge:${CanonicalDiagramKey(op.PathID)}`] = findEntryCaseInsensitive(
                            draft['VisualEdgesByID'] as Record<string, unknown> | undefined,
                            op.PathID,
                        );
                    } else if (op.Type === 'upsert_visual_group' || op.Type === 'remove_visual_group') {
                        scopedToolTargets[`group:${CanonicalDiagramKey(op.GroupID)}`] = findEntryCaseInsensitive(
                            draft['VisualGroupsByID'] as Record<string, unknown> | undefined,
                            op.GroupID,
                        );
                    } else if (op.Type === 'upsert_visual_annotation' || op.Type === 'remove_visual_annotation') {
                        scopedToolTargets[`annotation:${CanonicalDiagramKey(op.AnnotationID)}`] = findEntryCaseInsensitive(
                            draft['VisualAnnotationsByID'] as Record<string, unknown> | undefined,
                            op.AnnotationID,
                        );
                    } else if (op.Type === 'set_visual_direction' || op.Type === 'apply_workflow_theme') {
                        scopedToolTargets['VisualSettings'] = draft['VisualSettings'] ?? null;
                    }
                }
                if (anchor?.Kind && anchor.Kind !== 'canvas' && anchor.ElementID && anchor.ElementID !== 'root') {
                    scopedToolTargets['__anchor'] = {
                        Kind: anchor.Kind,
                        ElementID: CanonicalDiagramKey(anchor.ElementID),
                        Target: collectWorkflowAnchorSlice(draft, anchor.Kind, anchor.ElementID),
                    };
                }
                return sha256Hex(CanonicalDiagramJsonStringify({
                    Scope: 'workflow-visual-tools',
                    Targets: scopedToolTargets,
                }));
            }
        }

        if (anchor?.Kind && anchor.Kind !== 'canvas' && anchor.ElementID && anchor.ElementID !== 'root') {
            return sha256Hex(CanonicalDiagramJsonStringify({
                Scope: `workflow-${anchor.Kind}`,
                ElementID: CanonicalDiagramKey(anchor.ElementID),
                Target: collectWorkflowAnchorSlice(draft, anchor.Kind, anchor.ElementID),
            }));
        }
        if (anchor?.Kind === 'canvas') {
            return sha256Hex(CanonicalDiagramJsonStringify({
                Scope: 'workflow-visuals',
                VisualNodesByID: draft['VisualNodesByID'] ?? null,
                VisualEdgesByID: draft['VisualEdgesByID'] ?? null,
                VisualGroupsByID: draft['VisualGroupsByID'] ?? null,
                VisualAnnotationsByID: draft['VisualAnnotationsByID'] ?? null,
                VisualSettings: draft['VisualSettings'] ?? null,
            }));
        }
        return ComputeCanonicalRevisionHash('workflow', content);
    }

    if (roomKind === 'text') {
        if (anchor?.BlockID) {
            const blocks = documentBlockParser.ParseLogicalBlocks(content);
            const block = blocks.find((b) => b.blockId === anchor.BlockID);
            return computeTextBlockTargetHash(anchor.BlockID, block ? block.rawMarkdown : null);
        }
        const slice = typeof options?.OriginalSlice === 'string' ? options.OriginalSlice : '';
        if (slice) {
            const occ = countOccurrencesInText(content, slice);
            return sha256Hex(CanonicalDiagramJsonStringify({
                Scope: 'text-slice',
                OriginalSlice: slice,
                MatchCount: occ.Count,
            }));
        }
    }

    return ComputeCanonicalRevisionHash(roomKind, content);
}

function readSuggestionsMap(doc: Y.Doc, fallback?: Array<Record<string, ArtifactJsonValue>>): Array<Record<string, ArtifactJsonValue>> {
    const items: Array<Record<string, ArtifactJsonValue>> = [];
    doc.getMap<string>(COLLAB_SUGGESTIONS_ROOT).forEach((raw) => {
        if (typeof raw !== 'string') return;
        try {
            const parsed = JSON.parse(raw) as Record<string, ArtifactJsonValue>;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) items.push(parsed);
        } catch {
            // Ignore malformed entry
        }
    });
    return items.length > 0 ? items : (fallback ?? []).map((entry) => ({ ...entry }));
}

const normalizeStatus = (raw: unknown): 'Pending' | 'Accepted' | 'Rejected' => {
    const lowered = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    return lowered === 'accepted' ? 'Accepted' : lowered === 'rejected' ? 'Rejected' : 'Pending';
};

function applyElementPatch(
    element: Record<string, unknown>,
    patch: Record<string, unknown>
): { Ok: boolean; Error?: string } {
    for (const [k, v] of Object.entries(patch)) {
        if (UNSAFE_PATCH_KEYS.has(k)) return { Ok: false, Error: `Unsafe field '${k}' in stored suggestion patch.` };
        if (k === 'ID' && typeof v === 'string' && !DiagramIdsEqual(v, String(element['ID'] ?? ''))) {
            return { Ok: false, Error: 'Stored suggestion patch cannot change element ID.' };
        }
        element[k] = typeof v === 'object' && v !== null ? CloneDiagramValue(v) : v;
    }
    return { Ok: true };
}

function applyStringSliceToDiagramElement(
    kind: 'node' | 'edge' | 'group' | 'annotation',
    element: Record<string, unknown>,
    originalSlice: string,
    replacement: string
): { Ok: boolean; Stale?: boolean; Error?: string } {
    if (kind === 'annotation') {
        if (originalSlice && element['Text'] !== originalSlice) {
            return { Ok: false, Stale: true, Error: 'Target annotation text changed since the suggestion was created.' };
        }
        element['Text'] = replacement;
        return { Ok: true };
    }
    if (!originalSlice || element['Label'] === originalSlice) {
        element['Label'] = replacement;
        return { Ok: true };
    }
    if (element['Subtitle'] === originalSlice) {
        element['Subtitle'] = replacement;
        return { Ok: true };
    }
    if (element['Description'] === originalSlice) {
        element['Description'] = replacement;
        return { Ok: true };
    }
    return { Ok: false, Stale: true, Error: 'Target element text changed since the suggestion was created.' };
}

export interface DiagramCandidateDerivationResult {
    Doc?: DiagramDocument;
    ErrorCode?: 'STALE_REVISION' | 'INVALID_CONTENT';
    Error?: string;
}

/**
 * Shared candidate derivation & validation for Diagram suggestions and agent edits used at
 * proposal time (`ApplyServerSuggestionProposal`), acceptance time (`ExecuteServerReviewTransactionOnDoc`),
 * and anchored edit mode (`ExecuteAnchoredCommentAgentMention`) (F-4, F-5).
 */
export function DeriveStoredDiagramCandidate(
    doc: Y.Doc | null,
    liveContent: string,
    target: Record<string, ArtifactJsonValue>,
    anchor: SuggestionTargetAnchor | null,
    storedOps?: readonly DiagramCrdtOperation[] | null
): DiagramCandidateDerivationResult {
    const inspected = storedOps !== undefined ? { Operations: storedOps ? [...storedOps] : null } : InspectStoredDiagramOperations(target);
    if (inspected.Error) {
        return { ErrorCode: 'INVALID_CONTENT', Error: inspected.Error };
    }
    const effectiveOps = inspected.Operations;
    if (effectiveOps && effectiveOps.length > 0) {
        const candidateDoc = new Y.Doc();
        try {
            if (doc && HasDiagramCrdtContent(doc)) {
                Y.applyUpdate(candidateDoc, Y.encodeStateAsUpdate(doc));
            } else if (!SeedDiagramDoc(candidateDoc, liveContent, 'seed')) {
                return { ErrorCode: 'INVALID_CONTENT', Error: 'Live Diagram state could not be loaded for operation derivation.' };
            }
            const opRes = ApplyDiagramOperationsToCrdt(candidateDoc, effectiveOps, SERVER_REVIEW_ORIGIN);
            if (!opRes.Applied) return { ErrorCode: 'INVALID_CONTENT', Error: opRes.ErrorMessage ?? 'Failed to apply stored diagram operations.' };
            const materialized = ReadDiagramFromCrdt(candidateDoc);
            return materialized ? { Doc: materialized.Document } : { ErrorCode: 'INVALID_CONTENT', Error: 'Stored diagram operations produced invalid state.' };
        } finally {
            candidateDoc.destroy();
        }
    }

    const storedReplacement = typeof target['ProposedReplacement'] === 'string' ? target['ProposedReplacement'] : '';
    const trimmedReplacement = storedReplacement.trim();
    if (!trimmedReplacement) {
        return { ErrorCode: 'INVALID_CONTENT', Error: 'Stored suggestion has no validated operations or ProposedReplacement to apply.' };
    }

    if (isFullDiagramJson(trimmedReplacement)) {
        try {
            return { Doc: ImportDiagramFromJson(trimmedReplacement) };
        } catch (err) {
            return { ErrorCode: 'INVALID_CONTENT', Error: err instanceof Error ? err.message : 'Invalid stored Diagram JSON.' };
        }
    }

    const liveDoc = (doc ? ReadDiagramFromCrdt(doc)?.Document : null) ?? parseCanonicalDiagram(liveContent);
    if (!liveDoc) return { ErrorCode: 'INVALID_CONTENT', Error: 'Live Diagram state could not be read.' };
    const candidate = CloneDiagramValue(liveDoc);
    const originalSlice = typeof target['OriginalSlice'] === 'string' ? target['OriginalSlice'] : '';

    let parsedPatch: Record<string, unknown> | null = null;
    if (trimmedReplacement.startsWith('{') && trimmedReplacement.endsWith('}')) {
        try {
            const parsed = JSON.parse(trimmedReplacement) as unknown;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                parsedPatch = parsed as Record<string, unknown>;
            }
        } catch {
            parsedPatch = null;
        }
    }

    if (anchor?.Kind && anchor.Kind !== 'canvas' && anchor.ElementID && anchor.ElementID !== 'root') {
        const list: Array<Record<string, unknown>> =
            anchor.Kind === 'node'
                ? (candidate.Nodes as unknown as Array<Record<string, unknown>>)
                : anchor.Kind === 'edge'
                  ? (candidate.Edges as unknown as Array<Record<string, unknown>>)
                  : anchor.Kind === 'group'
                    ? (candidate.Groups as unknown as Array<Record<string, unknown>>)
                    : ((candidate.Annotations ?? []) as unknown as Array<Record<string, unknown>>);
        const found = list.find((item) => DiagramIdsEqual(String(item['ID'] ?? ''), anchor.ElementID));
        if (!found) {
            return { ErrorCode: 'STALE_REVISION', Error: `Target ${anchor.Kind} '${anchor.ElementID}' no longer exists in the diagram.` };
        }
        if (parsedPatch) {
            const patchRes = applyElementPatch(found, parsedPatch);
            if (!patchRes.Ok) return { ErrorCode: 'INVALID_CONTENT', Error: patchRes.Error };
        } else {
            const sliceRes = applyStringSliceToDiagramElement(anchor.Kind, found, originalSlice, storedReplacement);
            if (!sliceRes.Ok) return { ErrorCode: sliceRes.Stale ? 'STALE_REVISION' : 'INVALID_CONTENT', Error: sliceRes.Error };
        }
    } else if (originalSlice && !parsedPatch) {
        const matches: Array<{ kind: 'node' | 'edge' | 'group' | 'annotation'; item: Record<string, unknown> }> = [];
        for (const n of candidate.Nodes) if (n.Label === originalSlice || n.Subtitle === originalSlice || n.Description === originalSlice) matches.push({ kind: 'node', item: n as unknown as Record<string, unknown> });
        for (const e of candidate.Edges) if (e.Label === originalSlice) matches.push({ kind: 'edge', item: e as unknown as Record<string, unknown> });
        for (const g of candidate.Groups) if (g.Label === originalSlice) matches.push({ kind: 'group', item: g as unknown as Record<string, unknown> });
        for (const a of candidate.Annotations ?? []) if (a.Text === originalSlice) matches.push({ kind: 'annotation', item: a as unknown as Record<string, unknown> });
        if (matches.length === 0) {
            return { ErrorCode: 'STALE_REVISION', Error: 'Stored suggestion OriginalSlice was not found in the current diagram.' };
        }
        if (matches.length > 1) {
            return { ErrorCode: 'INVALID_CONTENT', Error: 'Stored suggestion target is ambiguous without an element anchor.' };
        }
        const sliceRes = applyStringSliceToDiagramElement(matches[0]!.kind, matches[0]!.item, originalSlice, storedReplacement);
        if (!sliceRes.Ok) return { ErrorCode: sliceRes.Stale ? 'STALE_REVISION' : 'INVALID_CONTENT', Error: sliceRes.Error };
    } else {
        return { ErrorCode: 'INVALID_CONTENT', Error: 'Stored suggestion requires a valid target anchor, operations, or canonical diagram replacement.' };
    }

    try {
        return { Doc: ImportDiagramFromJson(ExportDiagramToJson(candidate, false)) };
    } catch (err) {
        return { ErrorCode: 'INVALID_CONTENT', Error: err instanceof Error ? err.message : 'Derived diagram edit failed schema validation.' };
    }
}

function verifyCallerMatchesDiagramCandidate(
    doc: Y.Doc,
    derivedDoc: DiagramDocument,
    request: ServerReviewTransactionRequest
): { Ok: boolean; Error?: string } {
    if (typeof request.ProposedContent === 'string' && request.ProposedContent.trim().length > 0) {
        let callerDoc: DiagramDocument;
        try {
            callerDoc = ImportDiagramFromJson(request.ProposedContent);
        } catch (err) {
            return { Ok: false, Error: err instanceof Error ? err.message : 'Invalid caller ProposedContent.' };
        }
        if (!AreDiagramDocumentsCanonicallyEqual(derivedDoc, callerDoc)) {
            return { Ok: false, Error: 'Caller ProposedContent does not match the stored suggestion.' };
        }
    }
    if (request.DiagramOperations?.length) {
        const probe = new Y.Doc();
        try {
            Y.applyUpdate(probe, Y.encodeStateAsUpdate(doc));
            const opRes = ApplyDiagramOperationsToCrdt(probe, request.DiagramOperations, SERVER_REVIEW_ORIGIN);
            if (!opRes.Applied) return { Ok: false, Error: opRes.ErrorMessage ?? 'Caller DiagramOperations failed.' };
            const callerMat = ReadDiagramFromCrdt(probe);
            if (!callerMat || !AreDiagramDocumentsCanonicallyEqual(derivedDoc, callerMat.Document)) {
                return { Ok: false, Error: 'Caller DiagramOperations do not match the stored suggestion.' };
            }
        } finally {
            probe.destroy();
        }
    }
    return { Ok: true };
}

export interface WorkflowCandidateDerivationResult {
    DraftJson?: string;
    VisualPatch?: Record<string, Record<string, unknown>>;
    Error?: string;
}

function findMatchingObjectKey(obj: Record<string, unknown>, targetKey: string): string | null {
    if (Object.hasOwn(obj, targetKey)) return targetKey;
    for (const k of Object.keys(obj)) {
        if (DiagramIdsEqual(k, targetKey)) return k;
    }
    return null;
}

function isPlainObjectRecord(value: unknown): value is Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    for (const k of Object.keys(value as Record<string, unknown>)) {
        if (UNSAFE_PATCH_KEYS.has(k)) return false;
    }
    return true;
}

function validateUnknownKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, path: string): string | null {
    for (const k of Object.keys(obj)) {
        if (UNSAFE_PATCH_KEYS.has(k) || !allowed.has(k)) {
            return `Unknown property '${k}' in Workflow visual overlay at ${path}.`;
        }
    }
    return null;
}

function validateWorkflowPoint(value: unknown, path: string): string | null {
    if (!isPlainObjectRecord(value)) return `${path} must be an object with finite X and Y coordinates.`;
    const keyErr = validateUnknownKeys(value, new Set(['X', 'Y']), path);
    if (keyErr) return keyErr;
    if (typeof value['X'] !== 'number' || !Number.isFinite(value['X']) || typeof value['Y'] !== 'number' || !Number.isFinite(value['Y'])) {
        return `${path} requires finite numeric X and Y coordinates.`;
    }
    return null;
}

function validateWorkflowSize(value: unknown, path: string): string | null {
    if (!isPlainObjectRecord(value)) return `${path} must be an object with finite positive Width and Height.`;
    const keyErr = validateUnknownKeys(value, new Set(['Width', 'Height']), path);
    if (keyErr) return keyErr;
    if (
        typeof value['Width'] !== 'number' || !Number.isFinite(value['Width']) || value['Width'] <= 0 ||
        typeof value['Height'] !== 'number' || !Number.isFinite(value['Height']) || value['Height'] <= 0
    ) {
        return `${path} requires finite positive Width and Height values.`;
    }
    return null;
}

function validateWorkflowTokenString(value: unknown, path: string): string | null {
    if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f\x7f<>]|^\s*(?:javascript|vbscript|data):/i.test(value)) {
        return `${path} must be a non-empty safe token string.`;
    }
    return null;
}

function validateWorkflowVisualGroups(groupsRaw: unknown): { Error?: string; GroupKeys: Record<string, unknown> } {
    if (groupsRaw === undefined || groupsRaw === null) return { GroupKeys: {} };
    if (!isPlainObjectRecord(groupsRaw)) return { Error: 'VisualGroupsByID must be an object.', GroupKeys: {} };
    for (const [groupKey, row] of Object.entries(groupsRaw)) {
        const path = `VisualGroupsByID[${groupKey}]`;
        if (!groupKey.trim() || UNSAFE_PATCH_KEYS.has(groupKey)) return { Error: `Invalid group key '${groupKey}'.`, GroupKeys: {} };
        if (!isPlainObjectRecord(row)) return { Error: `${path} must be an object row.`, GroupKeys: {} };
        const keyErr = validateUnknownKeys(row, WORKFLOW_VISUAL_GROUP_KEYS, path);
        if (keyErr) return { Error: keyErr, GroupKeys: {} };
        if (typeof row['ID'] !== 'string' || !row['ID'].trim() || !DiagramIdsEqual(row['ID'], groupKey)) {
            return { Error: `${path}.ID must match its group key '${groupKey}'.`, GroupKeys: {} };
        }
        if (row['Kind'] !== 'group' && row['Kind'] !== 'swimlane') return { Error: `${path}.Kind must be 'group' or 'swimlane'.`, GroupKeys: {} };
        if (typeof row['Label'] !== 'string') return { Error: `${path}.Label must be a string.`, GroupKeys: {} };
        const posErr = validateWorkflowPoint(row['Position'], `${path}.Position`);
        if (posErr) return { Error: posErr, GroupKeys: {} };
        const sizeErr = validateWorkflowSize(row['Size'], `${path}.Size`);
        if (sizeErr) return { Error: sizeErr, GroupKeys: {} };
        if (row['ParentGroupID'] !== undefined && row['ParentGroupID'] !== null) {
            if (typeof row['ParentGroupID'] !== 'string' || !findMatchingObjectKey(groupsRaw, row['ParentGroupID'])) {
                return { Error: `${path}.ParentGroupID references nonexistent group '${String(row['ParentGroupID'])}'.`, GroupKeys: {} };
            }
        }
        if (row['Orientation'] !== undefined && row['Orientation'] !== 'horizontal' && row['Orientation'] !== 'vertical') {
            return { Error: `${path}.Orientation must be 'horizontal' or 'vertical'.`, GroupKeys: {} };
        }
        if (row['AccentToken'] !== undefined) {
            const tokErr = validateWorkflowTokenString(row['AccentToken'], `${path}.AccentToken`);
            if (tokErr) return { Error: tokErr, GroupKeys: {} };
        }
    }
    for (const startKey of Object.keys(groupsRaw)) {
        const seen = new Set<string>();
        let cursor: string | null = startKey;
        for (let depth = 0; cursor && depth <= MAX_WORKFLOW_GROUP_CYCLE_DEPTH; depth++) {
            const canon = CanonicalDiagramKey(cursor);
            if (seen.has(canon)) return { Error: `VisualGroupsByID has a cyclic ParentGroupID chain at '${cursor}'.`, GroupKeys: {} };
            seen.add(canon);
            const row = groupsRaw[cursor] as Record<string, unknown> | undefined;
            const parentId = typeof row?.['ParentGroupID'] === 'string' ? row['ParentGroupID'] : null;
            cursor = parentId ? findMatchingObjectKey(groupsRaw, parentId) : null;
        }
    }
    return { GroupKeys: groupsRaw };
}

function validateWorkflowVisualNodes(
    nodesRaw: unknown,
    stepsById: Record<string, unknown>,
    groupsById: Record<string, unknown>
): string | null {
    if (nodesRaw === undefined || nodesRaw === null) return null;
    if (!isPlainObjectRecord(nodesRaw)) return 'VisualNodesByID must be an object.';
    for (const [stepKey, row] of Object.entries(nodesRaw)) {
        const path = `VisualNodesByID[${stepKey}]`;
        if (!findMatchingObjectKey(stepsById, stepKey)) return `${path} references nonexistent step '${stepKey}'.`;
        if (!isPlainObjectRecord(row)) return `${path} must be an object row.`;
        const keyErr = validateUnknownKeys(row, WORKFLOW_VISUAL_NODE_KEYS, path);
        if (keyErr) return keyErr;
        if (row['Position'] !== undefined) {
            const err = validateWorkflowPoint(row['Position'], `${path}.Position`);
            if (err) return err;
        }
        if (row['Size'] !== undefined) {
            const err = validateWorkflowSize(row['Size'], `${path}.Size`);
            if (err) return err;
        }
        if (row['GroupID'] !== undefined && row['GroupID'] !== null) {
            if (typeof row['GroupID'] !== 'string' || !findMatchingObjectKey(groupsById, row['GroupID'])) {
                return `${path}.GroupID references nonexistent visual group '${String(row['GroupID'])}'.`;
            }
        }
        if (row['Shape'] !== undefined && (typeof row['Shape'] !== 'string' || !WORKFLOW_ALLOWED_SHAPES.has(row['Shape']))) {
            return `${path}.Shape must be a supported shape kind.`;
        }
        if (row['Collapsed'] !== undefined && typeof row['Collapsed'] !== 'boolean') {
            return `${path}.Collapsed must be a boolean.`;
        }
        if (row['AccentToken'] !== undefined) {
            const err = validateWorkflowTokenString(row['AccentToken'], `${path}.AccentToken`);
            if (err) return err;
        }
    }
    return null;
}

function validateWorkflowVisualEdges(edgesRaw: unknown, pathsById: Record<string, unknown>): string | null {
    if (edgesRaw === undefined || edgesRaw === null) return null;
    if (!isPlainObjectRecord(edgesRaw)) return 'VisualEdgesByID must be an object.';
    for (const [pathKey, row] of Object.entries(edgesRaw)) {
        const path = `VisualEdgesByID[${pathKey}]`;
        if (!findMatchingObjectKey(pathsById, pathKey)) return `${path} references nonexistent path '${pathKey}'.`;
        if (!isPlainObjectRecord(row)) return `${path} must be an object row.`;
        const keyErr = validateUnknownKeys(row, WORKFLOW_VISUAL_EDGE_KEYS, path);
        if (keyErr) return keyErr;
        if (row['Routing'] !== undefined && (typeof row['Routing'] !== 'string' || !WORKFLOW_ALLOWED_ROUTINGS.has(row['Routing']))) {
            return `${path}.Routing must be 'orthogonal', 'curved', or 'straight'.`;
        }
        if (row['Waypoints'] !== undefined) {
            if (!Array.isArray(row['Waypoints'])) return `${path}.Waypoints must be an array of points.`;
            for (let i = 0; i < row['Waypoints'].length; i++) {
                const err = validateWorkflowPoint(row['Waypoints'][i], `${path}.Waypoints[${i}]`);
                if (err) return err;
            }
        }
        if (row['LabelPlacement'] !== undefined) {
            const err = validateWorkflowPoint(row['LabelPlacement'], `${path}.LabelPlacement`);
            if (err) return err;
        }
    }
    return null;
}

function validateWorkflowVisualAnnotations(
    annsRaw: unknown,
    stepsById: Record<string, unknown>,
    pathsById: Record<string, unknown>,
    groupsById: Record<string, unknown>
): string | null {
    if (annsRaw === undefined || annsRaw === null) return null;
    if (!isPlainObjectRecord(annsRaw)) return 'VisualAnnotationsByID must be an object.';
    for (const [annKey, row] of Object.entries(annsRaw)) {
        const path = `VisualAnnotationsByID[${annKey}]`;
        if (!annKey.trim() || UNSAFE_PATCH_KEYS.has(annKey)) return `Invalid annotation key '${annKey}'.`;
        if (!isPlainObjectRecord(row)) return `${path} must be an object row.`;
        const keyErr = validateUnknownKeys(row, WORKFLOW_VISUAL_ANNOTATION_KEYS, path);
        if (keyErr) return keyErr;
        if (typeof row['ID'] !== 'string' || !row['ID'].trim() || !DiagramIdsEqual(row['ID'], annKey)) {
            return `${path}.ID must match its annotation key '${annKey}'.`;
        }
        if (row['Kind'] !== 'sticky' && row['Kind'] !== 'callout' && row['Kind'] !== 'label') {
            return `${path}.Kind must be 'sticky', 'callout', or 'label'.`;
        }
        if (typeof row['Text'] !== 'string') return `${path}.Text must be a string.`;
        const posErr = validateWorkflowPoint(row['Position'], `${path}.Position`);
        if (posErr) return posErr;
        const sizeErr = validateWorkflowSize(row['Size'], `${path}.Size`);
        if (sizeErr) return sizeErr;
        if (row['Tone'] !== undefined && (typeof row['Tone'] !== 'string' || !WORKFLOW_ALLOWED_TONES.has(row['Tone']))) {
            return `${path}.Tone must be a valid semantic tone.`;
        }
        if (row['Anchor'] !== undefined) {
            const anchorVal = row['Anchor'];
            if (!isPlainObjectRecord(anchorVal)) return `${path}.Anchor must be an object.`;
            if (anchorVal['PageID'] !== 'flow') return `${path}.Anchor.PageID must be 'flow'.`;
            if (anchorVal['Kind'] === 'canvas') {
                const aKeyErr = validateUnknownKeys(anchorVal, new Set(['Kind', 'PageID', 'Point']), `${path}.Anchor`);
                if (aKeyErr) return aKeyErr;
                const ptErr = validateWorkflowPoint(anchorVal['Point'], `${path}.Anchor.Point`);
                if (ptErr) return ptErr;
            } else if (
                anchorVal['Kind'] === 'node' || anchorVal['Kind'] === 'edge' ||
                anchorVal['Kind'] === 'group' || anchorVal['Kind'] === 'annotation'
            ) {
                const aKeyErr = validateUnknownKeys(anchorVal, new Set(['Kind', 'PageID', 'ElementID']), `${path}.Anchor`);
                if (aKeyErr) return aKeyErr;
                const elemId = anchorVal['ElementID'];
                if (typeof elemId !== 'string' || !elemId.trim()) return `${path}.Anchor.ElementID must be a non-empty string.`;
                const exists =
                    anchorVal['Kind'] === 'node'
                        ? Boolean(findMatchingObjectKey(stepsById, elemId))
                        : anchorVal['Kind'] === 'edge'
                          ? Boolean(findMatchingObjectKey(pathsById, elemId))
                          : anchorVal['Kind'] === 'group'
                            ? Boolean(findMatchingObjectKey(groupsById, elemId))
                            : !DiagramIdsEqual(elemId, annKey) && Boolean(findMatchingObjectKey(annsRaw, elemId));
                if (!exists) return `${path}.Anchor.ElementID references nonexistent ${anchorVal['Kind']} '${elemId}'.`;
            } else {
                return `${path}.Anchor.Kind must be 'node', 'edge', 'group', 'annotation', or 'canvas'.`;
            }
        }
    }
    return null;
}

function validateWorkflowVisualSettings(settingsRaw: unknown): string | null {
    if (settingsRaw === undefined || settingsRaw === null) return null;
    if (!isPlainObjectRecord(settingsRaw)) return 'VisualSettings must be an object.';
    const keyErr = validateUnknownKeys(settingsRaw, WORKFLOW_VISUAL_SETTINGS_KEYS, 'VisualSettings');
    if (keyErr) return keyErr;
    if (settingsRaw['Direction'] !== undefined && settingsRaw['Direction'] !== 'TB' && settingsRaw['Direction'] !== 'LR') {
        return "VisualSettings.Direction must be 'TB' or 'LR'.";
    }
    if (settingsRaw['SchemaVersion'] !== undefined && settingsRaw['SchemaVersion'] !== 1) {
        return 'VisualSettings.SchemaVersion must be integer 1.';
    }
    if (settingsRaw['Theme'] !== undefined) {
        const theme = settingsRaw['Theme'];
        if (!isPlainObjectRecord(theme)) return 'VisualSettings.Theme must be an object.';
        const themeKeyErr = validateUnknownKeys(theme, WORKFLOW_VISUAL_THEME_KEYS, 'VisualSettings.Theme');
        if (themeKeyErr) return themeKeyErr;
        if (theme['Appearance'] !== undefined && theme['Appearance'] !== 'system' && theme['Appearance'] !== 'light' && theme['Appearance'] !== 'dark') {
            return "VisualSettings.Theme.Appearance must be 'system', 'light', or 'dark'.";
        }
        for (const idKey of ['BrandKitID', 'BrandKitVersionID', 'PresetID'] as const) {
            if (theme[idKey] !== undefined && (typeof theme[idKey] !== 'string' || !theme[idKey].trim())) {
                return `VisualSettings.Theme.${idKey} must be a non-empty string.`;
            }
        }
        if (theme['Tokens'] !== undefined) {
            const tokens = theme['Tokens'];
            if (!isPlainObjectRecord(tokens)) return 'VisualSettings.Theme.Tokens must be an object.';
            const tokKeyErr = validateUnknownKeys(tokens, WORKFLOW_VISUAL_THEME_TOKEN_KEYS, 'VisualSettings.Theme.Tokens');
            if (tokKeyErr) return tokKeyErr;
            for (const [tk, tv] of Object.entries(tokens)) {
                const tvErr = validateWorkflowTokenString(tv, `VisualSettings.Theme.Tokens.${tk}`);
                if (tvErr) return tvErr;
            }
        }
    }
    return null;
}

function validateWorkflowVisualOverlayDraft(draft: Record<string, unknown>): string | null {
    const issues = ValidateWorkflowVisualRoots(draft as unknown as WorkflowDraftDocument, { StrictReferences: true });
    const firstErr = issues.find((issue) => issue.Severity === 'error');
    return firstErr ? firstErr.Message : null;
}

/**
 * Shared candidate derivation & validation for Workflow visual suggestions used at BOTH proposal
 * time (`ApplyServerSuggestionProposal`) and acceptance time (`ExecuteServerReviewTransactionOnDoc`)
 * so proposals never store a replacement that acceptance would refuse (F-4, F-5, F-6, PR1-M07 F-2/F-3).
 */
export function DeriveStoredWorkflowCandidate(
    liveContent: string,
    target: Record<string, ArtifactJsonValue>
): WorkflowCandidateDerivationResult {
    const storedReplacement = typeof target['ProposedReplacement'] === 'string' ? target['ProposedReplacement'].trim() : '';
    if (!storedReplacement) {
        return { Error: 'Stored Workflow suggestion has no ProposedReplacement to apply.' };
    }
    const liveDraft = ParseWorkflowDraftContent(liveContent);
    if (!liveDraft) return { Error: 'Live Workflow draft is invalid.' };

    const parsedFullReplacement = ParseWorkflowDraftContent(storedReplacement);
    if (parsedFullReplacement) {
        const wfCheck = ValidateWorkflowVisualOnlyDraftMutation(liveContent, storedReplacement);
        if (!wfCheck.Valid) return { Error: wfCheck.Reason };
        const visualErr = validateWorkflowVisualOverlayDraft(parsedFullReplacement as unknown as Record<string, unknown>);
        return visualErr ? { Error: visualErr } : { DraftJson: storedReplacement };
    }

    const applied = ApplyStoredWorkflowVisualSuggestion(
        liveDraft as unknown as WorkflowDraftDocument,
        target as Record<string, unknown>,
    );
    if (applied.Error || !applied.Draft) {
        return { Error: applied.Error ?? 'Workflow visual suggestions must contain a validated visual overlay or visual-only draft.' };
    }

    const candidateJson = JSON.stringify(applied.Draft);
    if (!ParseWorkflowDraftContent(candidateJson)) {
        return { Error: 'Derived Workflow visual patch failed draft validation.' };
    }
    const wfCheck = ValidateWorkflowVisualOnlyDraftMutation(liveContent, candidateJson);
    return wfCheck.Valid ? { DraftJson: candidateJson, VisualPatch: applied.VisualPatch } : { Error: wfCheck.Reason };
}

function findYMapKeyCaseInsensitive(map: Y.Map<WorkflowMapValue>, targetKey: string): string | null {
    if (map.has(targetKey)) return targetKey;
    for (const k of map.keys()) {
        if (DiagramIdsEqual(k, targetKey)) return k;
    }
    return null;
}

function applyChangedVisualSectionToWorkflowRoot(
    wfRoot: Y.Map<WorkflowMapValue>,
    sectionKey: string,
    changedEntries: Record<string, unknown>
): void {
    const entryPairs = Object.entries(changedEntries);
    if (entryPairs.length === 0) return;

    if (sectionKey === 'VisualSettings') {
        const existing = wfRoot.get('VisualSettings');
        if (existing instanceof Y.Map) {
            for (const [k, v] of entryPairs) {
                if (v === null || v === undefined) existing.delete(k);
                else existing.set(k, v as WorkflowMapValue);
            }
            return;
        }
        const mergedSettings: Record<string, unknown> =
            existing && typeof existing === 'object' && !Array.isArray(existing)
                ? { ...(existing as Record<string, unknown>) }
                : {};
        for (const [k, v] of entryPairs) {
            if (v === null || v === undefined) delete mergedSettings[k];
            else mergedSettings[k] = v;
        }
        wfRoot.set('VisualSettings', mergedSettings as WorkflowMapValue);
        return;
    }

    const existingSection = wfRoot.get(sectionKey);
    let sectionMap: Y.Map<WorkflowMapValue>;
    if (existingSection instanceof Y.Map) {
        sectionMap = existingSection as Y.Map<WorkflowMapValue>;
    } else {
        sectionMap = new Y.Map<WorkflowMapValue>();
        if (existingSection && typeof existingSection === 'object' && !Array.isArray(existingSection)) {
            for (const [ek, ev] of Object.entries(existingSection as Record<string, unknown>)) {
                if (ev !== undefined) sectionMap.set(ek, ev as WorkflowMapValue);
            }
        }
        wfRoot.set(sectionKey, sectionMap);
    }

    for (const [entryKey, entryVal] of entryPairs) {
        const actualKey = findYMapKeyCaseInsensitive(sectionMap, entryKey) ?? entryKey;
        if (entryVal === null || entryVal === undefined) {
            sectionMap.delete(actualKey);
        } else {
            sectionMap.set(actualKey, entryVal as WorkflowMapValue);
        }
    }
}

/**
 * Writes ONLY the changed visual rows/settings into `Y.Map('workflowDraft')` so accepting a
 * Workflow visual suggestion never churns executable fields or untouched sibling visual rows (F-4).
 */
function applyWorkflowVisualChangesToDoc(
    wfRoot: Y.Map<WorkflowMapValue>,
    liveContent: string,
    candidate: WorkflowCandidateDerivationResult
): boolean {
    if (!candidate.DraftJson) return false;
    if (wfRoot.size === 0) {
        return WriteWorkflowDraftMap(wfRoot, candidate.DraftJson, () => new Y.Map<WorkflowMapValue>());
    }
    if (candidate.VisualPatch) {
        for (const [sectionKey, entries] of Object.entries(candidate.VisualPatch)) {
            applyChangedVisualSectionToWorkflowRoot(wfRoot, sectionKey, entries);
        }
        return true;
    }
    const liveDraft = ParseWorkflowDraftContent(liveContent) as unknown as Record<string, unknown> | null;
    const nextDraft = ParseWorkflowDraftContent(candidate.DraftJson) as unknown as Record<string, unknown> | null;
    if (!liveDraft || !nextDraft) return false;

    for (const sectionKey of WORKFLOW_VISUAL_ROOT_KEYS) {
        const prevRaw = liveDraft[sectionKey];
        const nextRaw = nextDraft[sectionKey];
        if (CanonicalDiagramJsonStringify(prevRaw ?? null) === CanonicalDiagramJsonStringify(nextRaw ?? null)) {
            continue;
        }
        if (nextRaw === undefined || nextRaw === null) {
            wfRoot.delete(sectionKey);
            continue;
        }
        const prevObj =
            prevRaw && typeof prevRaw === 'object' && !Array.isArray(prevRaw)
                ? (prevRaw as Record<string, unknown>)
                : {};
        const nextObj =
            nextRaw && typeof nextRaw === 'object' && !Array.isArray(nextRaw)
                ? (nextRaw as Record<string, unknown>)
                : {};
        const changedEntries: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(nextObj)) {
            const prevMatchKey = findMatchingObjectKey(prevObj, k);
            const prevVal = prevMatchKey !== null ? prevObj[prevMatchKey] : undefined;
            if (CanonicalDiagramJsonStringify(prevVal ?? null) !== CanonicalDiagramJsonStringify(v ?? null)) {
                changedEntries[prevMatchKey ?? k] = v;
            }
        }
        for (const k of Object.keys(prevObj)) {
            if (findMatchingObjectKey(nextObj, k) === null) {
                changedEntries[k] = null;
            }
        }
        applyChangedVisualSectionToWorkflowRoot(wfRoot, sectionKey, changedEntries);
    }
    return true;
}

function canonicalWorkflowWithoutRevision(draftJson: string): string | null {
    const parsed = ParseWorkflowDraftContent(draftJson) as unknown as Record<string, unknown> | null;
    if (!parsed) return null;
    return CanonicalDiagramJsonStringify(
        Object.fromEntries(Object.entries(parsed).filter(([k]) => k !== 'Revision'))
    );
}

function writeReviewedSuggestionToMap(
    doc: Y.Doc,
    suggestions: ReadonlyArray<Record<string, ArtifactJsonValue>>,
    targetId: string,
    updatedTarget: Record<string, ArtifactJsonValue>
): void {
    const map = doc.getMap<string>(COLLAB_SUGGESTIONS_ROOT);
    for (const entry of suggestions) {
        const sid = typeof entry['SuggestionID'] === 'string' ? entry['SuggestionID'] : '';
        if (sid && sid !== targetId && !map.has(sid)) {
            map.set(sid, JSON.stringify(entry));
        }
    }
    map.set(targetId, JSON.stringify(updatedTarget));
}

export interface ValidateAndStampSuggestionResult {
    Ok: boolean;
    SuggestionID?: string;
    Record?: Record<string, ArtifactJsonValue>;
    ErrorMessage?: string;
}

/**
 * Shared proposal-time validation and target-hash stamping used by BOTH
 * `ArtifactCollaborationServer.ApplyServerSuggestionProposal` and the live `'propose_suggestion'`
 * mutation hook so Diagram and Workflow suggestions can never enter a live room unvalidated or
 * without an `ExpectedRevisionHash` (F-3, F-5, F-6).
 */
export function ValidateAndStampSuggestionForRoom(params: {
    RoomKind: ArtifactRoomKind;
    Doc: Y.Doc;
    LiveContent: string;
    SuggestionRecord: Record<string, ArtifactJsonValue>;
}): ValidateAndStampSuggestionResult {
    const rawId = params.SuggestionRecord?.['SuggestionID'];
    const suggestionId = typeof rawId === 'string' && rawId.trim().length > 0 ? rawId.trim() : '';
    if (!suggestionId) {
        return { Ok: false, ErrorMessage: 'SuggestionRecord must carry a non-empty SuggestionID.' };
    }

    const recordToStore: Record<string, ArtifactJsonValue> = {
        ...params.SuggestionRecord,
        SuggestionID: suggestionId,
    };

    if (params.RoomKind === 'workflow') {
        const wfCandidate = DeriveStoredWorkflowCandidate(params.LiveContent, recordToStore);
        if (!wfCandidate.DraftJson) {
            return { Ok: false, ErrorMessage: wfCandidate.Error || 'Invalid Workflow visual suggestion replacement.' };
        }
    }

    let diagramOps: DiagramCrdtOperation[] | null = null;
    if (params.RoomKind === 'diagram') {
        const opInspection = InspectStoredDiagramOperations(recordToStore);
        if (opInspection.Error) {
            return { Ok: false, ErrorMessage: opInspection.Error };
        }
        diagramOps = opInspection.Operations;
        const diagCandidate = DeriveStoredDiagramCandidate(
            params.Doc,
            params.LiveContent,
            recordToStore,
            ExtractSuggestionTargetAnchor(recordToStore['Anchor']),
            diagramOps
        );
        if (!diagCandidate.Doc) {
            return { Ok: false, ErrorMessage: diagCandidate.Error || 'Invalid Diagram suggestion replacement.' };
        }
    }

    if (params.RoomKind === 'text') {
        const textCandidate = deriveStoredTextCandidate(params.LiveContent, recordToStore);
        if (textCandidate.Content === undefined) {
            return { Ok: false, ErrorMessage: textCandidate.Error || 'Invalid text suggestion replacement.' };
        }
        const hasExpectedRev =
            typeof recordToStore['ExpectedRevisionHash'] === 'string' &&
            recordToStore['ExpectedRevisionHash'].trim().length > 0;
        const hasExpectedTarget =
            typeof recordToStore['ExpectedTargetHash'] === 'string' &&
            recordToStore['ExpectedTargetHash'].trim().length > 0;
        if (!hasExpectedRev && !hasExpectedTarget) {
            const blockId = extractTextSuggestionBlockId(recordToStore);
            const parsedTextAnchor = ExtractSuggestionTargetAnchor(recordToStore['Anchor']);
            const effectiveTextAnchor: SuggestionTargetAnchor | null = blockId
                ? { ...(parsedTextAnchor ?? {}), BlockID: blockId }
                : parsedTextAnchor;
            const originalSlice =
                typeof recordToStore['OriginalSlice'] === 'string'
                    ? recordToStore['OriginalSlice']
                    : typeof recordToStore['OriginalMarkdown'] === 'string'
                      ? recordToStore['OriginalMarkdown']
                      : null;
            recordToStore['ExpectedRevisionHash'] = ComputeSuggestionTargetHash('text', params.LiveContent, {
                Anchor: effectiveTextAnchor,
                OriginalSlice: originalSlice,
                ProposedReplacement:
                    typeof recordToStore['ProposedReplacement'] === 'string'
                        ? recordToStore['ProposedReplacement']
                        : typeof recordToStore['ProposedMarkdown'] === 'string'
                          ? recordToStore['ProposedMarkdown']
                          : null,
            });
        }
    }

    if (params.RoomKind === 'diagram' || params.RoomKind === 'workflow') {
        const hasExpectedRev =
            typeof recordToStore['ExpectedRevisionHash'] === 'string' &&
            recordToStore['ExpectedRevisionHash'].trim().length > 0;
        const hasExpectedTarget =
            typeof recordToStore['ExpectedTargetHash'] === 'string' &&
            recordToStore['ExpectedTargetHash'].trim().length > 0;
        if (!hasExpectedRev && !hasExpectedTarget) {
            recordToStore['ExpectedRevisionHash'] = ComputeSuggestionTargetHash(params.RoomKind, params.LiveContent, {
                Anchor: ExtractSuggestionTargetAnchor(recordToStore['Anchor']),
                Operations: params.RoomKind === 'diagram' ? diagramOps : undefined,
                ProposedReplacement:
                    typeof recordToStore['ProposedReplacement'] === 'string' ? recordToStore['ProposedReplacement'] : null,
                OriginalSlice: typeof recordToStore['OriginalSlice'] === 'string' ? recordToStore['OriginalSlice'] : null,
            });
        }
    }

    return { Ok: true, SuggestionID: suggestionId, Record: recordToStore };
}

interface TextMinimalSplice {
    Start: number;
    DeleteLength: number;
    InsertText: string;
}

function refineCharSpliceRange(startOffset: number, oldSlice: string, newSlice: string): TextMinimalSplice {
    let prefix = 0;
    const minLen = Math.min(oldSlice.length, newSlice.length);
    while (prefix < minLen && oldSlice[prefix] === newSlice[prefix]) prefix++;
    let oldEnd = oldSlice.length;
    let newEnd = newSlice.length;
    while (oldEnd > prefix && newEnd > prefix && oldSlice[oldEnd - 1] === newSlice[newEnd - 1]) {
        oldEnd--;
        newEnd--;
    }
    return {
        Start: startOffset + prefix,
        DeleteLength: oldEnd - prefix,
        InsertText: newSlice.slice(prefix, newEnd),
    };
}

function splitLinesPreservingEol(text: string): string[] {
    if (!text) return [];
    return text.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g)?.filter((s) => s.length > 0) ?? [text];
}

/**
 * Transitions `yText` to `nextContent` using minimal line-hunk + character-level splices so
 * untouched characters retain their Yjs item IDs across concurrent typing and selective undo (F-2).
 */
function applyMinimalHunkDiffToYText(yText: Y.Text, nextContent: string): void {
    const currentText = yText.toString();
    if (currentText === nextContent) return;
    if (currentText.length === 0) {
        yText.insert(0, nextContent);
        return;
    }
    if (!currentText.includes('\n') && !nextContent.includes('\n')) {
        ApplyMinimalTextDiffToYText(yText, nextContent);
        return;
    }
    const oldLines = splitLinesPreservingEol(currentText);
    const newLines = splitLinesPreservingEol(nextContent);
    const diffOps = ComputeBoundedSequenceDiff(oldLines, newLines, (a, b) => a === b, (line) => line);
    const oldOffsets: number[] = new Array<number>(oldLines.length + 1);
    oldOffsets[0] = 0;
    for (let i = 0; i < oldLines.length; i++) oldOffsets[i + 1] = oldOffsets[i]! + oldLines[i]!.length;

    const hunks: Array<{ oldStart: number; oldEnd: number; newStart: number; newEnd: number }> = [];
    let oldIdx = 0;
    let newIdx = 0;
    for (let i = 0; i < diffOps.length; ) {
        if (diffOps[i]!.Kind === 'equal') {
            oldIdx++;
            newIdx++;
            i++;
            continue;
        }
        const oldStart = oldIdx;
        const newStart = newIdx;
        while (i < diffOps.length && diffOps[i]!.Kind !== 'equal') {
            if (diffOps[i]!.Kind === 'delete') oldIdx++;
            else newIdx++;
            i++;
        }
        hunks.push({ oldStart, oldEnd: oldIdx, newStart, newEnd: newIdx });
    }
    for (let h = hunks.length - 1; h >= 0; h--) {
        const hunk = hunks[h]!;
        const oldSlice = oldLines.slice(hunk.oldStart, hunk.oldEnd).join('');
        const newSlice = newLines.slice(hunk.newStart, hunk.newEnd).join('');
        const splice = refineCharSpliceRange(oldOffsets[hunk.oldStart]!, oldSlice, newSlice);
        if (splice.DeleteLength > 0) yText.delete(splice.Start, splice.DeleteLength);
        if (splice.InsertText.length > 0) yText.insert(splice.Start, splice.InsertText);
    }
}

interface TextLineSpan {
    Start: number;
    End: number;
}

interface TextSliceMatch {
    Index: number;
    Length: number;
}

function extractTextSuggestionBlockId(target: Record<string, ArtifactJsonValue>): string | undefined {
    const fromAnchor = ExtractSuggestionTargetAnchor(target['Anchor'])?.BlockID;
    if (fromAnchor) return fromAnchor;
    for (const key of ['BlockID', 'BlockId', 'blockId', 'blockID'] as const) {
        const val = target[key];
        if (typeof val === 'string' && val.trim().length > 0) return val.trim();
    }
    return undefined;
}

function hasExplicitFullDocumentIntent(target: Record<string, ArtifactJsonValue>): boolean {
    if (target['FullDocumentReplacement'] === true) return true;
    const rawScope = target['ReplacementScope'];
    if (typeof rawScope === 'string') {
        const norm = rawScope.trim().toLowerCase();
        if (norm === 'full-document' || norm === 'document') return true;
    }
    const anchor = target['Anchor'];
    if (anchor && typeof anchor === 'object' && !Array.isArray(anchor)) {
        const rec = anchor as Record<string, unknown>;
        const aScope = String(rec['scope'] ?? rec['Scope'] ?? '').trim().toLowerCase();
        if (aScope === 'full-document') return true;
    }
    return false;
}

function computeTextLineSpans(content: string): TextLineSpan[] {
    const spans: TextLineSpan[] = [];
    let start = 0;
    const eolRe = /\r?\n/g;
    let m: RegExpExecArray | null;
    while ((m = eolRe.exec(content)) !== null) {
        spans.push({ Start: start, End: m.index });
        start = m.index + m[0].length;
    }
    spans.push({ Start: start, End: content.length });
    return spans;
}

function findBlockCharSpan(
    content: string,
    block: ParsedMarkdownLogicalBlock
): { Start: number; End: number; Slice: string } | null {
    const spans = computeTextLineSpans(content);
    const startSpan = spans[block.startLine - 1];
    const endSpan = spans[block.endLine - 1];
    if (!startSpan || !endSpan || endSpan.End < startSpan.Start) return null;
    return {
        Start: startSpan.Start,
        End: endSpan.End,
        Slice: content.slice(startSpan.Start, endSpan.End),
    };
}

function normalizeCrlfWithMap(text: string): { Normalized: string; MapToOriginal: number[] } {
    const mapToOriginal: number[] = [];
    let normalized = '';
    for (let i = 0; i < text.length; i++) {
        if (text[i] === '\r' && text[i + 1] === '\n') {
            mapToOriginal.push(i);
            normalized += '\n';
            i++;
        } else {
            mapToOriginal.push(i);
            normalized += text[i]!;
        }
    }
    mapToOriginal.push(text.length);
    return { Normalized: normalized, MapToOriginal: mapToOriginal };
}

function findSliceInText(haystack: string, needle: string, fromIndex = 0): TextSliceMatch | null {
    const directIdx = haystack.indexOf(needle, fromIndex);
    if (directIdx >= 0) return { Index: directIdx, Length: needle.length };
    if (!haystack.includes('\r\n') && !needle.includes('\r\n')) return null;
    const normNeedle = needle.replace(/\r\n/g, '\n');
    const sub = haystack.slice(fromIndex);
    const { Normalized, MapToOriginal } = normalizeCrlfWithMap(sub);
    const normIdx = Normalized.indexOf(normNeedle);
    if (normIdx < 0) return null;
    const origStart = MapToOriginal[normIdx]!;
    const origEnd = MapToOriginal[normIdx + normNeedle.length]!;
    return { Index: fromIndex + origStart, Length: origEnd - origStart };
}

function countOccurrencesInText(haystack: string, needle: string): { Count: number; FirstMatch: TextSliceMatch | null } {
    const first = findSliceInText(haystack, needle, 0);
    if (!first) return { Count: 0, FirstMatch: null };
    const second = findSliceInText(haystack, needle, first.Index + 1);
    if (!second) return { Count: 1, FirstMatch: first };
    let count = 2;
    let cursor = second.Index + 1;
    while (cursor < haystack.length) {
        const next = findSliceInText(haystack, needle, cursor);
        if (!next) break;
        count++;
        cursor = next.Index + 1;
    }
    return { Count: count, FirstMatch: first };
}

function computeTextBlockTargetHash(blockId: string, blockMarkdown: string | null): string {
    return sha256Hex(CanonicalDiagramJsonStringify({
        Scope: 'text-block',
        BlockID: blockId,
        BlockMarkdown: blockMarkdown,
    }));
}

function isPositionalDocumentBlockId(blockId: string): boolean {
    return /^blk-\d+$/i.test(blockId);
}

function resolveTargetTextBlock(
    liveContent: string,
    blockId: string,
    originalSlice: string,
    storedExpectedHash?: string
): { Block?: ParsedMarkdownLogicalBlock; ReResolved?: boolean; Error?: string } {
    const blocks = documentBlockParser.ParseLogicalBlocks(liveContent);
    const directBlock = blocks.find((b) => b.blockId === blockId);
    const expectedHash = storedExpectedHash?.trim() ?? '';
    const matchesBlock = (candidate: ParsedMarkdownLogicalBlock): boolean => {
        if (expectedHash && computeTextBlockTargetHash(blockId, candidate.rawMarkdown) !== expectedHash) {
            return false;
        }
        if (originalSlice && !findSliceInText(candidate.rawMarkdown, originalSlice)) {
            return false;
        }
        return true;
    };

    if (directBlock && matchesBlock(directBlock)) {
        return { Block: directBlock, ReResolved: false };
    }

    // Positional `blk-N` anchors shift when unrelated blocks are inserted or deleted above them (F-4).
    // Re-resolve ONLY to a single live block whose raw Markdown matches the hashed original block;
    // refuse whenever there are zero or multiple matches, or when the block has an explicit ID.
    if (expectedHash && isPositionalDocumentBlockId(blockId) && !directBlock?.hasExplicitId) {
        const hashMatches = blocks.filter((b) => matchesBlock(b));
        if (hashMatches.length === 1) {
            return { Block: hashMatches[0]!, ReResolved: true };
        }
        if (hashMatches.length > 1) {
            return {
                Error: `Target block '${blockId}' shifted and matches multiple identical blocks in the document; reload and re-propose.`,
            };
        }
    }

    if (!directBlock) {
        return { Error: `Target block '${blockId}' was not found in the document.` };
    }
    if (originalSlice && !findSliceInText(directBlock.rawMarkdown, originalSlice)) {
        return { Error: `Stored suggestion OriginalSlice was not found inside block '${blockId}'.` };
    }
    return { Error: `Target block '${blockId}' changed since the suggestion was created.` };
}

function deriveAnchoredBlockTextCandidate(
    liveContent: string,
    blockId: string,
    originalSlice: string,
    replacement: string,
    storedExpectedHash?: string
): { Content?: string; Splice?: TextMinimalSplice; ErrorCode?: 'STALE_REVISION' | 'INVALID_CONTENT'; Error?: string } {
    const resolved = resolveTargetTextBlock(liveContent, blockId, originalSlice, storedExpectedHash);
    if (!resolved.Block) {
        return { ErrorCode: 'STALE_REVISION', Error: resolved.Error ?? `Target block '${blockId}' was not found in the document.` };
    }
    const span = findBlockCharSpan(liveContent, resolved.Block);
    if (!span) {
        return { ErrorCode: 'STALE_REVISION', Error: `Target block '${blockId}' could not be located in the document.` };
    }
    if (!originalSlice) {
        return {
            Content: liveContent.slice(0, span.Start) + replacement + liveContent.slice(span.End),
            Splice: refineCharSpliceRange(span.Start, span.Slice, replacement),
        };
    }
    const match = findSliceInText(span.Slice, originalSlice);
    if (!match) {
        return {
            ErrorCode: 'STALE_REVISION',
            Error: `Stored suggestion OriginalSlice was not found inside block '${blockId}'.`,
        };
    }
    const absStart = span.Start + match.Index;
    const matchedRaw = liveContent.slice(absStart, absStart + match.Length);
    return {
        Content: liveContent.slice(0, absStart) + replacement + liveContent.slice(absStart + match.Length),
        Splice: refineCharSpliceRange(absStart, matchedRaw, replacement),
    };
}

function deriveStoredTextCandidate(
    liveContent: string,
    target: Record<string, ArtifactJsonValue>
): { Content?: string; Splice?: TextMinimalSplice; ErrorCode?: 'STALE_REVISION' | 'INVALID_CONTENT'; Error?: string } {
    const replacement =
        typeof target['ProposedReplacement'] === 'string'
            ? target['ProposedReplacement']
            : typeof target['ProposedMarkdown'] === 'string'
              ? target['ProposedMarkdown']
              : null;
    if (replacement === null) {
        return { ErrorCode: 'INVALID_CONTENT', Error: 'Stored text suggestion has no ProposedReplacement to apply.' };
    }
    const originalSlice =
        typeof target['OriginalSlice'] === 'string'
            ? target['OriginalSlice']
            : typeof target['OriginalMarkdown'] === 'string'
              ? target['OriginalMarkdown']
              : '';
    const blockId = extractTextSuggestionBlockId(target);
    if (blockId) {
        const storedHash =
            typeof target['ExpectedRevisionHash'] === 'string' && target['ExpectedRevisionHash'].trim()
                ? target['ExpectedRevisionHash'].trim()
                : typeof target['ExpectedTargetHash'] === 'string' && target['ExpectedTargetHash'].trim()
                  ? target['ExpectedTargetHash'].trim()
                  : undefined;
        return deriveAnchoredBlockTextCandidate(liveContent, blockId, originalSlice, replacement, storedHash);
    }
    if (!originalSlice) {
        if (!hasExplicitFullDocumentIntent(target)) {
            return {
                ErrorCode: 'INVALID_CONTENT',
                Error: 'Stored text suggestion without a block anchor requires a non-empty OriginalSlice.',
            };
        }
        return { Content: replacement };
    }
    const occ = countOccurrencesInText(liveContent, originalSlice);
    if (occ.Count === 0 || !occ.FirstMatch) {
        return { ErrorCode: 'STALE_REVISION', Error: 'Stored suggestion OriginalSlice is no longer present in the document.' };
    }
    if (occ.Count > 1) {
        return {
            ErrorCode: 'INVALID_CONTENT',
            Error: 'Stored suggestion OriginalSlice matches multiple locations in the document and requires a block anchor.',
        };
    }
    const absStart = occ.FirstMatch.Index;
    const matchedRaw = liveContent.slice(absStart, absStart + occ.FirstMatch.Length);
    return {
        Content: liveContent.slice(0, absStart) + replacement + liveContent.slice(absStart + occ.FirstMatch.Length),
        Splice: refineCharSpliceRange(absStart, matchedRaw, replacement),
    };
}

/**
 * Executes an atomic suggestion review (`accept` or `reject`) on a live room `Y.Doc` inside the
 * caller's serialized room mutation lock (§2.6).
 *
 * - `reject` skips staleness checks and updates suggestion status only.
 * - `accept` ALWAYS enforces the suggestion's stored target hash (caller's hash is an additional check only),
 *   derives the applied edit from the stored suggestion's operations/replacement, refuses caller content
 *   that disagrees with the stored suggestion, and enforces locks & Workflow visual-only guards inside the lock.
 */
export function ExecuteServerReviewTransactionOnDoc(
    doc: Y.Doc,
    request: ServerReviewTransactionRequest
): ServerReviewTransactionResult {
    const suggestions = readSuggestionsMap(doc, request.FallbackSuggestions);
    const targetIdx = suggestions.findIndex((e) => typeof e['SuggestionID'] === 'string' && e['SuggestionID'] === request.SuggestionID);
    if (targetIdx < 0) return { Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: `Suggestion '${request.SuggestionID}' was not found.` };

    const target = suggestions[targetIdx]!;
    const currentStatus = normalizeStatus(target['Status']);
    if (currentStatus !== 'Pending') {
        return { Success: false, ErrorCode: 'ALREADY_REVIEWED', ErrorMessage: `Suggestion '${request.SuggestionID}' has already been ${currentStatus.toLowerCase()}.` };
    }

    const liveContent =
        request.RoomKind === 'diagram'
            ? (ReconstructDiagramJsonFromCrdt(doc) ?? request.CurrentContent)
            : request.RoomKind === 'workflow'
              ? (ReadWorkflowDraftMap(doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP)) ?? request.CurrentContent)
              : doc.getText('content').length > 0
                ? doc.getText('content').toString()
                : request.CurrentContent;

    const reviewedAt = new Date().toISOString();
    const nextStatus: 'Accepted' | 'Rejected' = request.Decision === 'accept' ? 'Accepted' : 'Rejected';
    const updatedTarget: Record<string, ArtifactJsonValue> = {
        ...target,
        Status: nextStatus,
        ReviewedByUserID: request.ReviewerUserID,
        ReviewedAt: reviewedAt,
        ...(request.ReviewComment ? { ReviewComment: request.ReviewComment } : {}),
    };
    const updatedSuggestions = suggestions.map((item, idx) => (idx === targetIdx ? updatedTarget : item));

    // Spec §2.6 & F-4: Reject changes status ONLY and skips staleness checks.
    if (request.Decision === 'reject') {
        doc.transact(() => writeReviewedSuggestionToMap(doc, suggestions, request.SuggestionID, updatedTarget), SERVER_REVIEW_ORIGIN);
        return { Success: true, Status: 'Rejected', UpdatedContent: liveContent, UpdatedSuggestions: updatedSuggestions, ReviewedAt: reviewedAt };
    }

    const parsedAnchor = ExtractSuggestionTargetAnchor(target['Anchor']);
    const textBlockId = request.RoomKind === 'text' ? extractTextSuggestionBlockId(target) : undefined;
    const effectiveAnchor: SuggestionTargetAnchor | null =
        request.RoomKind === 'text' && textBlockId
            ? { ...(parsedAnchor ?? {}), BlockID: textBlockId }
            : parsedAnchor;
    const inspectedOps = request.RoomKind === 'diagram' ? InspectStoredDiagramOperations(target) : { Operations: null };
    if (inspectedOps.Error) {
        return { Success: false, ErrorCode: 'INVALID_CONTENT', ErrorMessage: inspectedOps.Error };
    }
    const storedOps = inspectedOps.Operations;
    const storedReplacement =
        typeof target['ProposedReplacement'] === 'string'
            ? target['ProposedReplacement']
            : typeof target['ProposedMarkdown'] === 'string'
              ? target['ProposedMarkdown']
              : null;
    const storedOriginalSlice =
        typeof target['OriginalSlice'] === 'string'
            ? target['OriginalSlice']
            : typeof target['OriginalMarkdown'] === 'string'
              ? target['OriginalMarkdown']
              : null;
    const liveTargetHash = ComputeSuggestionTargetHash(request.RoomKind, liveContent, {
        Anchor: effectiveAnchor,
        Operations: storedOps,
        ProposedReplacement: storedReplacement,
        OriginalSlice: storedOriginalSlice,
    });
    const liveFullHash = ComputeCanonicalRevisionHash(request.RoomKind, liveContent);
    const rawLiveHash = sha256Hex(liveContent);
    const isUntargeted =
        request.RoomKind === 'text'
            ? !effectiveAnchor?.BlockID && !storedOriginalSlice
            : !effectiveAnchor && (!storedOps || storedOps.length === 0);

    // F-4(1) & F-3: ALWAYS require and enforce the stored target hash on accept for Diagram/Workflow rooms
    // (and explicit full-document text replacements); unhashed suggestions cannot bypass staleness checks.
    const storedExpectedHash =
        typeof target['ExpectedRevisionHash'] === 'string' && target['ExpectedRevisionHash'].trim()
            ? target['ExpectedRevisionHash'].trim()
            : typeof target['ExpectedTargetHash'] === 'string' && target['ExpectedTargetHash'].trim()
              ? target['ExpectedTargetHash'].trim()
              : '';
    const resolvedShiftedTextBlock =
        request.RoomKind === 'text' && textBlockId && storedExpectedHash
            ? resolveTargetTextBlock(liveContent, textBlockId, storedOriginalSlice ?? '', storedExpectedHash)
            : null;
    const effectiveLiveTargetHash =
        resolvedShiftedTextBlock?.Block && textBlockId
            ? computeTextBlockTargetHash(textBlockId, resolvedShiftedTextBlock.Block.rawMarkdown)
            : liveTargetHash;
    const shiftedLiveBlockHash =
        resolvedShiftedTextBlock?.Block && resolvedShiftedTextBlock.ReResolved
            ? computeTextBlockTargetHash(resolvedShiftedTextBlock.Block.blockId, resolvedShiftedTextBlock.Block.rawMarkdown)
            : null;
    const requiresStoredHash =
        request.RoomKind === 'diagram' ||
        request.RoomKind === 'workflow' ||
        (request.RoomKind === 'text' && !effectiveAnchor?.BlockID && !storedOriginalSlice && hasExplicitFullDocumentIntent(target));
    if (requiresStoredHash && !storedExpectedHash) {
        return {
            Success: false,
            ErrorCode: 'STALE_REVISION',
            ErrorMessage: `Cannot accept ${request.RoomKind} suggestion '${request.SuggestionID}' without a stored ExpectedRevisionHash; reload and re-propose or reject it.`,
        };
    }
    if (storedExpectedHash) {
        const storedMatches =
            storedExpectedHash === effectiveLiveTargetHash ||
            (isUntargeted && storedExpectedHash === rawLiveHash);
        if (!storedMatches) {
            return { Success: false, ErrorCode: 'STALE_REVISION', ErrorMessage: 'Suggestion target is stale; reload the latest revision before accepting.' };
        }
    }

    // Caller's ExpectedRevisionHash is strictly an ADDITIONAL optimistic concurrency check.
    const callerExpectedHash = request.ExpectedRevisionHash?.trim() ?? '';
    if (callerExpectedHash) {
        const callerMatches =
            callerExpectedHash === effectiveLiveTargetHash ||
            (shiftedLiveBlockHash !== null && callerExpectedHash === shiftedLiveBlockHash) ||
            callerExpectedHash === liveFullHash ||
            callerExpectedHash === rawLiveHash;
        if (!callerMatches) {
            return { Success: false, ErrorCode: 'STALE_REVISION', ErrorMessage: 'Caller ExpectedRevisionHash does not match the current room revision.' };
        }
    }

    if (request.RoomKind === 'diagram') {
        const candidate = DeriveStoredDiagramCandidate(doc, liveContent, target, parsedAnchor, storedOps);
        if (!candidate.Doc) {
            return { Success: false, ErrorCode: candidate.ErrorCode ?? 'INVALID_CONTENT', ErrorMessage: candidate.Error };
        }
        const callerMatch = verifyCallerMatchesDiagramCandidate(doc, candidate.Doc, request);
        if (!callerMatch.Ok) return { Success: false, ErrorCode: 'INVALID_CONTENT', ErrorMessage: callerMatch.Error };

        const nextSerialized = ExportDiagramToJson(candidate.Doc, false);
        const lockCheck = ValidateDiagramMutationAgainstLocks(liveContent, nextSerialized, request.ReviewerUserID, request.IsOwner);
        if (!lockCheck.Allowed) return { Success: false, ErrorCode: 'LOCK_VIOLATION', ErrorMessage: lockCheck.Reason ?? 'Suggested edit touches a locked diagram element or layer.' };
        const liveBaseline = ReadDiagramFromCrdt(doc)?.Document ?? parseCanonicalDiagram(liveContent);
        doc.transact(() => {
            if (!AreDiagramDocumentsCanonicallyEqual(liveContent, candidate.Doc)) {
                PopulateDiagramCrdt(doc, candidate.Doc!, {
                    BaselineDocument: liveBaseline,
                    PreserveConcurrentAdditions: liveBaseline !== null,
                });
            }
            writeReviewedSuggestionToMap(doc, suggestions, request.SuggestionID, updatedTarget);
        }, SERVER_REVIEW_ORIGIN);
        return { Success: true, Status: 'Accepted', UpdatedContent: ReconstructDiagramJsonFromCrdt(doc) ?? nextSerialized, UpdatedSuggestions: updatedSuggestions, ReviewedAt: reviewedAt };
    }

    if (request.RoomKind === 'workflow') {
        const wfCandidate = DeriveStoredWorkflowCandidate(liveContent, target);
        if (!wfCandidate.DraftJson) {
            return { Success: false, ErrorCode: 'INVALID_CONTENT', ErrorMessage: wfCandidate.Error };
        }
        if (typeof request.ProposedContent === 'string' && request.ProposedContent.trim().length > 0) {
            const wfCallerVisual = ValidateWorkflowVisualOnlyDraftMutation(liveContent, request.ProposedContent);
            if (!wfCallerVisual.Valid) {
                return { Success: false, ErrorCode: 'INVALID_CONTENT', ErrorMessage: wfCallerVisual.Reason };
            }
            const derivedCanon = canonicalWorkflowWithoutRevision(wfCandidate.DraftJson);
            const callerCanon = canonicalWorkflowWithoutRevision(request.ProposedContent);
            if (!derivedCanon || !callerCanon || derivedCanon !== callerCanon) {
                return { Success: false, ErrorCode: 'INVALID_CONTENT', ErrorMessage: 'Caller ProposedContent does not match the stored Workflow suggestion.' };
            }
        }
        let written = false;
        doc.transact(() => {
            written = applyWorkflowVisualChangesToDoc(doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP), liveContent, wfCandidate);
            if (written) writeReviewedSuggestionToMap(doc, suggestions, request.SuggestionID, updatedTarget);
        }, SERVER_REVIEW_ORIGIN);
        if (!written) return { Success: false, ErrorCode: 'INVALID_CONTENT', ErrorMessage: 'Failed to apply Workflow suggestion into room CRDT.' };
        return { Success: true, Status: 'Accepted', UpdatedContent: ReadWorkflowDraftMap(doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP)) ?? wfCandidate.DraftJson, UpdatedSuggestions: updatedSuggestions, ReviewedAt: reviewedAt };
    }

    if (request.RoomKind === 'deck' || request.RoomKind === 'workbook') {
        return {
            Success: false,
            ErrorCode: 'UNSUPPORTED_KIND',
            ErrorMessage: `Server review acceptance is not supported for '${request.RoomKind}' rooms via this path.`,
        };
    }

    const textCandidate = deriveStoredTextCandidate(liveContent, target);
    if (textCandidate.Content === undefined) {
        return { Success: false, ErrorCode: textCandidate.ErrorCode ?? 'INVALID_CONTENT', ErrorMessage: textCandidate.Error };
    }
    if (typeof request.ProposedContent === 'string' && request.ProposedContent !== textCandidate.Content) {
        return { Success: false, ErrorCode: 'INVALID_CONTENT', ErrorMessage: 'Caller ProposedContent does not match the stored suggestion.' };
    }
    const textLockCheck = ValidateArtifactContentMutationAgainstLocks(
        liveContent,
        textCandidate.Content,
        request.ReviewerUserID,
        request.IsOwner
    );
    if (!textLockCheck.Allowed) {
        return {
            Success: false,
            ErrorCode: 'LOCK_VIOLATION',
            ErrorMessage: textLockCheck.Reason ?? 'Suggested edit touches a locked document section.',
        };
    }
    doc.transact(() => {
        const yText = doc.getText('content');
        if (textCandidate.Splice && yText.toString() === liveContent) {
            if (textCandidate.Splice.DeleteLength > 0) {
                yText.delete(textCandidate.Splice.Start, textCandidate.Splice.DeleteLength);
            }
            if (textCandidate.Splice.InsertText.length > 0) {
                yText.insert(textCandidate.Splice.Start, textCandidate.Splice.InsertText);
            }
        } else {
            applyMinimalHunkDiffToYText(yText, textCandidate.Content!);
        }
        writeReviewedSuggestionToMap(doc, suggestions, request.SuggestionID, updatedTarget);
    }, SERVER_REVIEW_ORIGIN);
    return { Success: true, Status: 'Accepted', UpdatedContent: textCandidate.Content, UpdatedSuggestions: updatedSuggestions, ReviewedAt: reviewedAt };
}
