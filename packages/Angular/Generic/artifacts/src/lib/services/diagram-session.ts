/**
 * Browser session adapter for native Diagram collaboration rooms (§2.4.2, §6.8).
 *
 * Delegates all Yjs CRDT reading, pure read-time repair, and baseline-diffed writing to the
 * shared L0 codec in `@memberjunction/artifacts-core` (zero duplicated codec/repair logic).
 */

import * as Y from 'yjs';
import {
    CloneDiagramValue,
    ExportDiagramToJson,
    ImportDiagramFromJson,
    type DiagramDocument,
    type DiagramPoint,
} from '@memberjunction/diagram-core';
import {
    ReadDiagramFromCrdt,
    type CollaborationRoomKind,
    type MaterializedDiagramResult,
} from '@memberjunction/artifacts-core';

export type BrowserCollaborationRoomKind = CollaborationRoomKind;

export interface BrowserCollaborationCapabilities {
    RoomKind: BrowserCollaborationRoomKind;
    ProtocolVersion: number;
    StructuredRoots: boolean;
    ServerOwnedReview: boolean;
    WorkflowVisualsWritable: boolean;
}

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

export interface CommentThreadInvalidationSignal {
    ThreadKey: string;
    Revision: string;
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
 * and retained orphan rows, pure read-time materialization via `@memberjunction/artifacts-core`,
 * <=15 Hz / <=16 KiB Awareness previews, and leak-free room switching/disposal.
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

    public ReadMaterialized(): MaterializedDiagramResult | null {
        if (this.disposed || !this.session) return null;
        const materialized = ReadDiagramFromCrdt(this.session.YDoc);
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
                : (this.lastMaterializedDoc ?? ReadDiagramFromCrdt(this.session.YDoc)?.Document ?? null);
        this.session.StopUndoCapture();
        const committed = this.session.CommitDiagramDocument(nextDoc, effectiveBaseline);
        this.session.StopUndoCapture();
        if (committed) {
            const refreshed = ReadDiagramFromCrdt(this.session.YDoc);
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
