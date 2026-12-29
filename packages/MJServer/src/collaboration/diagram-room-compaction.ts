import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { ValidateArtifactContentMutationAgainstLocks } from '@memberjunction/core-entities';
import {
    CanonicalDiagramKey,
    CloneDiagramValue,
    DiagramIdsEqual,
    ExportDiagramToJson,
    ImportDiagramFromJson,
    type DiagramDocument,
} from '@memberjunction/diagram-core';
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
    AreDiagramDocumentsCanonicallyEqual,
    CanonicalDiagramJsonStringify,
    HasDiagramCrdtContent,
    MaterializeDiagram,
    PopulateDiagramCrdt,
    ReadDiagramFromCrdt,
    ReconstructDiagramJsonFromCrdt,
    ValidateDiagramCrdt,
    ValidateDiagramMutationAgainstLocks,
    type DiagramCrdtOperation,
    type DiagramRepairDiagnostic,
} from './diagram-room-state.js';

export const SERVER_REPAIR_ORIGIN = 'server-repair';
export const SERVER_REVIEW_ORIGIN = 'server-review';
export const SERVER_COMMENT_SIGNAL_ORIGIN = 'server-comment-signal';

const DIAGRAM_OP_KINDS = new Set<string>([
    'set-meta', 'upsert-page', 'delete-page', 'upsert-layer', 'delete-layer',
    'upsert-node', 'delete-node', 'upsert-edge', 'delete-edge',
    'upsert-group', 'delete-group', 'upsert-annotation', 'delete-annotation',
]);

const WORKFLOW_VISUAL_ONLY_ALLOWED_KEYS = new Set<string>(['Revision', ...WORKFLOW_VISUAL_ROOT_KEYS]);
const UNSAFE_PATCH_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

export interface DiagramCompactionCleanupResult {
    Cleaned: boolean;
    StateVectorChanged?: boolean;
    DeltaBytes?: Uint8Array;
    MaterializedJson?: string;
    Diagnostics: DiagramRepairDiagnostic[];
}

export interface SuggestionTargetAnchor {
    Domain?: string;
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
        const meta: Record<string, unknown> = { SchemaVersion: parsed.SchemaVersion, ID: parsed.ID };
        for (const k of ['Title', 'Description', 'Direction', 'DefaultRouting', 'GridSize', 'Theme', 'Preset', 'SemanticModel', 'Metadata'] as const) {
            if (parsed[k] !== undefined) meta[k] = parsed[k];
        }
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
    const anchor: SuggestionTargetAnchor = {
        ...(pickStr('Domain', 'domain') ? { Domain: pickStr('Domain', 'domain') } : {}),
        ...(pickStr('PageID', 'pageId') ? { PageID: pickStr('PageID', 'pageId') } : {}),
        ...(kind ? { Kind: kind } : {}),
        ...(pickStr('ElementID', 'elementId') ? { ElementID: pickStr('ElementID', 'elementId') } : {}),
        ...(point ? { Point: point } : {}),
        ...(pickStr('Quote', 'quote') ? { Quote: pickStr('Quote', 'quote') } : {}),
    };
    return Object.keys(anchor).length > 0 ? anchor : null;
}

function parseDiagramOperationsFromReplacement(raw: string | null | undefined): DiagramCrdtOperation[] | null {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return null;
    try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed) && parsed.length > 0 && parsed.every(isDiagramCrdtOp)) {
            return parsed;
        }
        if (isDiagramCrdtOp(parsed)) {
            return [parsed];
        }
    } catch {
        // Not an operation JSON payload
    }
    return null;
}

/** Extracts validated typed Diagram CRDT operations from a suggestion record or its `ProposedReplacement` (F-3). */
export function ExtractStoredDiagramOperations(target: Record<string, ArtifactJsonValue>): DiagramCrdtOperation[] | null {
    for (const key of ['DiagramOperations', 'ProposedOperations', 'Operations'] as const) {
        const candidate = target[key];
        if (Array.isArray(candidate) && candidate.length > 0 && candidate.every(isDiagramCrdtOp)) {
            return candidate as unknown as DiagramCrdtOperation[];
        }
    }
    return parseDiagramOperationsFromReplacement(
        typeof target['ProposedReplacement'] === 'string' ? target['ProposedReplacement'] : null
    );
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
    if (!PopulateDiagramCrdt(doc, materialized.Document, { origin: SERVER_REPAIR_ORIGIN })) {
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
        return PopulateDiagramCrdt(doc, ImportDiagramFromJson(content), { origin });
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
        const parsed = ParseWorkflowDraftContent(content);
        if (parsed) return sha256Hex(CanonicalDiagramJsonStringify(parsed));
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
    for (const op of operations) {
        switch (op.Kind) {
            case 'set-meta':
                targets['meta'] = {
                    ID: doc.ID, Title: doc.Title ?? null, Description: doc.Description ?? null,
                    Direction: doc.Direction ?? null, DefaultRouting: doc.DefaultRouting ?? null,
                    GridSize: doc.GridSize ?? null, Theme: doc.Theme ?? null, Preset: doc.Preset ?? null,
                };
                break;
            case 'upsert-page': addElement('page', op.Page.ID); break;
            case 'delete-page': addElement('page', op.PageID); break;
            case 'upsert-layer': addElement('layer', op.Layer.ID); break;
            case 'delete-layer': addElement('layer', op.LayerID); break;
            case 'upsert-node': addElement('node', op.Node.ID); break;
            case 'delete-node':
                addElement('node', op.NodeID);
                if (op.CascadeEdges !== false) {
                    for (const e of doc.Edges) {
                        if (DiagramIdsEqual(e.SourceNodeID, op.NodeID) || DiagramIdsEqual(e.TargetNodeID, op.NodeID)) {
                            addElement('edge', e.ID);
                        }
                    }
                }
                break;
            case 'upsert-edge':
                addElement('edge', op.Edge.ID);
                addElement('node', op.Edge.SourceNodeID);
                addElement('node', op.Edge.TargetNodeID);
                break;
            case 'delete-edge': addElement('edge', op.EdgeID); break;
            case 'upsert-group': addElement('group', op.Group.ID); break;
            case 'delete-group': addElement('group', op.GroupID); break;
            case 'upsert-annotation': addElement('annotation', op.Annotation.ID); break;
            case 'delete-annotation': addElement('annotation', op.AnnotationID); break;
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
        const draft = ParseWorkflowDraftContent(content) as unknown as Record<string, unknown> | null;
        if (!draft) return sha256Hex(content);

        const rawWfReplacement = typeof options?.ProposedReplacement === 'string' ? options.ProposedReplacement.trim() : '';

        // F-4: Inspect replacement scope BEFORE the anchor-only branch so anchored Workflow suggestions
        // covering a full draft or multiple rows can never silently revert concurrent visual edits to other rows.
        if (rawWfReplacement && ParseWorkflowDraftContent(rawWfReplacement)) {
            return ComputeCanonicalRevisionHash('workflow', content);
        }
        if (rawWfReplacement.startsWith('{') && rawWfReplacement.endsWith('}')) {
            const parsedPatch = parseWorkflowVisualPatch(rawWfReplacement);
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

function deriveStoredDiagramCandidate(
    doc: Y.Doc,
    liveContent: string,
    target: Record<string, ArtifactJsonValue>,
    anchor: SuggestionTargetAnchor | null,
    storedOps: readonly DiagramCrdtOperation[] | null
): { Doc?: DiagramDocument; ErrorCode?: 'STALE_REVISION' | 'INVALID_CONTENT'; Error?: string } {
    if (storedOps && storedOps.length > 0) {
        const candidateDoc = new Y.Doc();
        try {
            Y.applyUpdate(candidateDoc, Y.encodeStateAsUpdate(doc));
            const opRes = ApplyDiagramOperationsToCrdt(candidateDoc, storedOps, SERVER_REVIEW_ORIGIN);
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

    const liveDoc = ReadDiagramFromCrdt(doc)?.Document ?? parseCanonicalDiagram(liveContent);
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

/**
 * Shared candidate derivation & validation for Workflow visual suggestions used at BOTH proposal
 * time (`ApplyServerSuggestionProposal`) and acceptance time (`ExecuteServerReviewTransactionOnDoc`)
 * so proposals never store a replacement that acceptance would refuse (F-4, F-5).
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

    if (ParseWorkflowDraftContent(storedReplacement)) {
        const wfCheck = ValidateWorkflowVisualOnlyDraftMutation(liveContent, storedReplacement);
        return wfCheck.Valid ? { DraftJson: storedReplacement } : { Error: wfCheck.Reason };
    }

    const parsedPatch = parseWorkflowVisualPatch(storedReplacement);
    if (!parsedPatch.Patch) {
        return { Error: parsedPatch.Error ?? 'Workflow visual suggestions must contain a validated visual overlay or visual-only draft.' };
    }

    const merged = structuredClone(liveDraft) as unknown as Record<string, unknown>;
    for (const [sectionKey, incoming] of Object.entries(parsedPatch.Patch)) {
        const existingSection =
            merged[sectionKey] && typeof merged[sectionKey] === 'object' && !Array.isArray(merged[sectionKey])
                ? { ...(merged[sectionKey] as Record<string, unknown>) }
                : {};
        for (const [entryKey, entryVal] of Object.entries(incoming)) {
            const actualKey = findMatchingObjectKey(existingSection, entryKey) ?? entryKey;
            if (entryVal === null) delete existingSection[actualKey];
            else existingSection[actualKey] = entryVal;
        }
        merged[sectionKey] = existingSection;
    }
    const candidateJson = JSON.stringify(merged);
    if (!ParseWorkflowDraftContent(candidateJson)) {
        return { Error: 'Derived Workflow visual patch failed draft validation.' };
    }
    const wfCheck = ValidateWorkflowVisualOnlyDraftMutation(liveContent, candidateJson);
    return wfCheck.Valid ? { DraftJson: candidateJson, VisualPatch: parsedPatch.Patch } : { Error: wfCheck.Reason };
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

function deriveStoredTextCandidate(
    liveContent: string,
    target: Record<string, ArtifactJsonValue>
): { Content?: string; ErrorCode?: 'STALE_REVISION' | 'INVALID_CONTENT'; Error?: string } {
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
    if (originalSlice) {
        const idx = liveContent.indexOf(originalSlice);
        if (idx < 0) return { ErrorCode: 'STALE_REVISION', Error: 'Stored suggestion OriginalSlice is no longer present in the document.' };
        return { Content: liveContent.slice(0, idx) + replacement + liveContent.slice(idx + originalSlice.length) };
    }
    return { Content: replacement };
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
    const storedOps = request.RoomKind === 'diagram' ? ExtractStoredDiagramOperations(target) : null;
    const storedReplacement = typeof target['ProposedReplacement'] === 'string' ? target['ProposedReplacement'] : null;
    const storedOriginalSlice = typeof target['OriginalSlice'] === 'string' ? target['OriginalSlice'] : null;
    const liveTargetHash = ComputeSuggestionTargetHash(request.RoomKind, liveContent, {
        Anchor: parsedAnchor,
        Operations: storedOps,
        ProposedReplacement: storedReplacement,
        OriginalSlice: storedOriginalSlice,
    });
    const liveFullHash = ComputeCanonicalRevisionHash(request.RoomKind, liveContent);
    const rawLiveHash = sha256Hex(liveContent);
    const isUntargeted = !parsedAnchor && (!storedOps || storedOps.length === 0);

    // F-4(1): ALWAYS enforce the stored target hash on accept; caller's hash can NEVER bypass it.
    const storedExpectedHash =
        typeof target['ExpectedRevisionHash'] === 'string' && target['ExpectedRevisionHash'].trim()
            ? target['ExpectedRevisionHash'].trim()
            : typeof target['ExpectedTargetHash'] === 'string' && target['ExpectedTargetHash'].trim()
              ? target['ExpectedTargetHash'].trim()
              : '';
    if (storedExpectedHash) {
        const storedMatches = storedExpectedHash === liveTargetHash || (isUntargeted && storedExpectedHash === rawLiveHash);
        if (!storedMatches) {
            return { Success: false, ErrorCode: 'STALE_REVISION', ErrorMessage: 'Suggestion target is stale; reload the latest revision before accepting.' };
        }
    }

    // Caller's ExpectedRevisionHash is strictly an ADDITIONAL optimistic concurrency check.
    const callerExpectedHash = request.ExpectedRevisionHash?.trim() ?? '';
    if (callerExpectedHash) {
        const callerMatches =
            callerExpectedHash === liveTargetHash ||
            callerExpectedHash === liveFullHash ||
            callerExpectedHash === rawLiveHash;
        if (!callerMatches) {
            return { Success: false, ErrorCode: 'STALE_REVISION', ErrorMessage: 'Caller ExpectedRevisionHash does not match the current room revision.' };
        }
    }

    if (request.RoomKind === 'diagram') {
        const candidate = deriveStoredDiagramCandidate(doc, liveContent, target, parsedAnchor, storedOps);
        if (!candidate.Doc) {
            return { Success: false, ErrorCode: candidate.ErrorCode ?? 'INVALID_CONTENT', ErrorMessage: candidate.Error };
        }
        const callerMatch = verifyCallerMatchesDiagramCandidate(doc, candidate.Doc, request);
        if (!callerMatch.Ok) return { Success: false, ErrorCode: 'INVALID_CONTENT', ErrorMessage: callerMatch.Error };

        const nextSerialized = ExportDiagramToJson(candidate.Doc, false);
        const lockCheck = ValidateDiagramMutationAgainstLocks(liveContent, nextSerialized, request.ReviewerUserID, request.IsOwner);
        if (!lockCheck.Allowed) return { Success: false, ErrorCode: 'LOCK_VIOLATION', ErrorMessage: lockCheck.Reason ?? 'Suggested edit touches a locked diagram element or layer.' };
        doc.transact(() => {
            if (!AreDiagramDocumentsCanonicallyEqual(liveContent, candidate.Doc)) PopulateDiagramCrdt(doc, candidate.Doc!);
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
        if (yText.length > 0) yText.delete(0, yText.length);
        if (textCandidate.Content!.length > 0) yText.insert(0, textCandidate.Content!);
        writeReviewedSuggestionToMap(doc, suggestions, request.SuggestionID, updatedTarget);
    }, SERVER_REVIEW_ORIGIN);
    return { Success: true, Status: 'Accepted', UpdatedContent: textCandidate.Content, UpdatedSuggestions: updatedSuggestions, ReviewedAt: reviewedAt };
}
