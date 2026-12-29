import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { ExportDiagramToJson, ImportDiagramFromJson, type DiagramDocument } from '@memberjunction/diagram-core';
import {
    ParseWorkflowDraftContent,
    ReadWorkflowDraftMap,
    WORKFLOW_DRAFT_MAP,
    WriteWorkflowDraftMap,
    type ArtifactJsonValue,
    type WorkflowMapValue,
} from '@memberjunction/ai-core-plus';
import { COLLAB_COMMENTS_ROOT, COLLAB_SUGGESTIONS_ROOT, type ArtifactRoomKind } from './artifact-room-kind.js';
import {
    ApplyDiagramOperationsToCrdt,
    AreDiagramDocumentsCanonicallyEqual,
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

export interface DiagramCompactionCleanupResult {
    Cleaned: boolean;
    StateVectorChanged?: boolean;
    DeltaBytes?: Uint8Array;
    MaterializedJson?: string;
    Diagnostics: DiagramRepairDiagnostic[];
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
            const hash = createHash('sha256').update(rawText, 'utf8').digest('hex');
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

/** Deterministic SHA-256 revision hash over canonicalized content for optimistic concurrency checks. */
export function ComputeCanonicalRevisionHash(roomKind: ArtifactRoomKind, content: string): string {
    if (roomKind === 'diagram') {
        try {
            const parsed = ImportDiagramFromJson(content);
            const meta: Record<string, unknown> = { SchemaVersion: parsed.SchemaVersion, ID: parsed.ID };
            for (const k of ['Title', 'Description', 'Direction', 'DefaultRouting', 'GridSize', 'Theme', 'Preset', 'SemanticModel', 'Metadata'] as const) {
                if (parsed[k] !== undefined) meta[k] = parsed[k];
            }
            const materialized = MaterializeDiagram({
                Meta: meta,
                Pages: parsed.Pages ?? [],
                Layers: parsed.Layers ?? [],
                Nodes: parsed.Nodes,
                Edges: parsed.Edges,
                Groups: parsed.Groups,
                Annotations: parsed.Annotations ?? [],
            });
            return createHash('sha256').update(ExportDiagramToJson(materialized.Document, false), 'utf8').digest('hex');
        } catch {
            // Fall through to raw hash
        }
    } else if (roomKind === 'workflow') {
        const parsed = ParseWorkflowDraftContent(content);
        if (parsed) return createHash('sha256').update(JSON.stringify(parsed), 'utf8').digest('hex');
    }
    return createHash('sha256').update(content, 'utf8').digest('hex');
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

function resolveDiagramAcceptCandidate(
    doc: Y.Doc,
    request: ServerReviewTransactionRequest
): { Doc?: DiagramDocument; Error?: string } {
    if (request.DiagramOperations?.length) {
        const candidateDoc = new Y.Doc();
        try {
            Y.applyUpdate(candidateDoc, Y.encodeStateAsUpdate(doc));
            const opRes = ApplyDiagramOperationsToCrdt(candidateDoc, request.DiagramOperations, SERVER_REVIEW_ORIGIN);
            if (!opRes.Applied) return { Error: opRes.ErrorMessage ?? 'Failed to apply suggested diagram operations.' };
            const materialized = ReadDiagramFromCrdt(candidateDoc);
            return materialized ? { Doc: materialized.Document } : { Error: 'Suggested diagram operations produced invalid state.' };
        } finally {
            candidateDoc.destroy();
        }
    }
    if (typeof request.ProposedContent === 'string' && request.ProposedContent.trim()) {
        try {
            return { Doc: ImportDiagramFromJson(request.ProposedContent) };
        } catch (err) {
            return { Error: err instanceof Error ? err.message : 'Invalid proposed Diagram JSON.' };
        }
    }
    return { Error: 'Accepting a Diagram suggestion requires valid operations or replacement content.' };
}

/**
 * Executes an atomic suggestion review (`accept` or `reject`) on a live room `Y.Doc` inside the
 * caller's serialized room mutation lock (§2.6).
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

    const expectedHash =
        request.ExpectedRevisionHash?.trim() ||
        (typeof target['ExpectedRevisionHash'] === 'string' ? target['ExpectedRevisionHash'].trim() : '');
    if (expectedHash) {
        const liveHash = ComputeCanonicalRevisionHash(request.RoomKind, liveContent);
        const rawLiveHash = createHash('sha256').update(liveContent, 'utf8').digest('hex');
        if (expectedHash !== liveHash && expectedHash !== rawLiveHash) {
            return { Success: false, ErrorCode: 'STALE_REVISION', ErrorMessage: 'Suggestion target is stale; reload the latest revision before reviewing.' };
        }
    }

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

    if (request.Decision === 'reject') {
        doc.transact(() => doc.getMap<string>(COLLAB_SUGGESTIONS_ROOT).set(request.SuggestionID, JSON.stringify(updatedTarget)), SERVER_REVIEW_ORIGIN);
        return { Success: true, Status: 'Rejected', UpdatedContent: liveContent, UpdatedSuggestions: updatedSuggestions, ReviewedAt: reviewedAt };
    }

    if (request.RoomKind === 'diagram') {
        const candidate = resolveDiagramAcceptCandidate(doc, request);
        if (!candidate.Doc) return { Success: false, ErrorCode: 'INVALID_CONTENT', ErrorMessage: candidate.Error };
        const nextSerialized = ExportDiagramToJson(candidate.Doc, false);
        const lockCheck = ValidateDiagramMutationAgainstLocks(liveContent, nextSerialized, request.ReviewerUserID, request.IsOwner);
        if (!lockCheck.Allowed) return { Success: false, ErrorCode: 'LOCK_VIOLATION', ErrorMessage: lockCheck.Reason ?? 'Suggested edit touches a locked diagram element or layer.' };
        doc.transact(() => {
            if (!AreDiagramDocumentsCanonicallyEqual(liveContent, candidate.Doc)) PopulateDiagramCrdt(doc, candidate.Doc!);
            doc.getMap<string>(COLLAB_SUGGESTIONS_ROOT).set(request.SuggestionID, JSON.stringify(updatedTarget));
        }, SERVER_REVIEW_ORIGIN);
        return { Success: true, Status: 'Accepted', UpdatedContent: ReconstructDiagramJsonFromCrdt(doc) ?? nextSerialized, UpdatedSuggestions: updatedSuggestions, ReviewedAt: reviewedAt };
    }

    if (request.RoomKind === 'workflow') {
        if (typeof request.ProposedContent !== 'string' || !ParseWorkflowDraftContent(request.ProposedContent)) {
            return { Success: false, ErrorCode: 'INVALID_CONTENT', ErrorMessage: 'Accepting a Workflow suggestion requires valid Workflow draft content.' };
        }
        let written = false;
        doc.transact(() => {
            written = WriteWorkflowDraftMap(doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP), request.ProposedContent!, () => new Y.Map<WorkflowMapValue>());
            if (written) doc.getMap<string>(COLLAB_SUGGESTIONS_ROOT).set(request.SuggestionID, JSON.stringify(updatedTarget));
        }, SERVER_REVIEW_ORIGIN);
        if (!written) return { Success: false, ErrorCode: 'INVALID_CONTENT', ErrorMessage: 'Failed to apply Workflow suggestion into room CRDT.' };
        return { Success: true, Status: 'Accepted', UpdatedContent: ReadWorkflowDraftMap(doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP)) ?? request.ProposedContent, UpdatedSuggestions: updatedSuggestions, ReviewedAt: reviewedAt };
    }

    if (typeof request.ProposedContent !== 'string') {
        return { Success: false, ErrorCode: 'INVALID_CONTENT', ErrorMessage: 'Accepting a suggestion requires replacement content.' };
    }
    doc.transact(() => {
        const yText = doc.getText('content');
        if (yText.length > 0) yText.delete(0, yText.length);
        if (request.ProposedContent!.length > 0) yText.insert(0, request.ProposedContent!);
        doc.getMap<string>(COLLAB_SUGGESTIONS_ROOT).set(request.SuggestionID, JSON.stringify(updatedTarget));
    }, SERVER_REVIEW_ORIGIN);
    return { Success: true, Status: 'Accepted', UpdatedContent: request.ProposedContent, UpdatedSuggestions: updatedSuggestions, ReviewedAt: reviewedAt };
}
