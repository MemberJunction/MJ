/**
 * Pure L0 deep-cloning undo/redo history stack and headless `DiagramDocumentStore`
 * for `@memberjunction/diagram-core`.
 *
 * Supports both controlled (host owns document & history) and uncontrolled
 * (store manages document mutations, gesture transactions, undo/redo, selection,
 * and copy/paste with canonical ID remapping) architectures.
 */
import { CanonicalDiagramKey, CloneDiagramValue, CopyDiagramData, CreateDiagramId, DiagramIdsEqual, DiagramIdMap, DiagramIdSet } from './ids.js';
import {
    AlignDiagramNodes,
    AutoLayoutDiagramDocument,
    AutoSizeDiagramGroups,
    DistributeDiagramNodes,
    type DiagramHierarchicalLayoutOptions,
} from './layout.js';
import {
    CompareDiagramOrder, DiagramPaintComparator, DiagramWireSnapshot, EditableDiagramLayers,
    NormalizeDiagramDocument, OrderedDiagramSnapshot,
} from './model-validation.js';
import { GetEffectiveNodePorts } from './routing.js';
import type {
    DiagramAlignment,
    DiagramAnnotation,
    DiagramSemanticModel,
    DiagramSequenceEvent,
    DiagramDistributionAxis,
    DiagramDocument,
    DiagramEdge,
    DiagramGroup,
    DiagramNode,
    DiagramPoint,
    DiagramSelection,
} from './types.js';

/** Default undo/redo snapshot depth for interactive diagram editing sessions. */
export const DEFAULT_HISTORY_STACK_LIMIT = 100;
/** Pixel offset applied to pasted node copies so duplicated shapes stay visibly distinct. */
const PASTE_CASCADE_OFFSET_PX = 36;

/**
 * Generic deep-cloning undo/redo stack usable by both `DiagramDocumentStore`
 * and downstream hosts (such as `FlowStateService` or workflow draft stores).
 */
export class DiagramHistoryStack<TSnapshot> {
    private undoStack: TSnapshot[] = [];
    private redoStack: TSnapshot[] = [];

    public constructor(private readonly maxEntries: number = DEFAULT_HISTORY_STACK_LIMIT) {}

    public get CanUndo(): boolean {
        return this.undoStack.length > 0;
    }

    public get CanRedo(): boolean {
        return this.redoStack.length > 0;
    }

    public get UndoCount(): number {
        return this.undoStack.length;
    }

    public get RedoCount(): number {
        return this.redoStack.length;
    }

    /** Records a deep copy of `snapshot` before a mutation commits and clears redo. */
    public Push(snapshot: TSnapshot): void {
        this.undoStack.push(CloneDiagramValue(snapshot));
        if (this.maxEntries > 0 && this.undoStack.length > this.maxEntries) {
            this.undoStack.shift();
        }
        this.redoStack = [];
    }

    /** Undoes the latest change, pushing `current` onto redo and returning the prior snapshot. */
    public Undo(current: TSnapshot): TSnapshot | null {
        if (!this.CanUndo) return null;
        this.redoStack.push(CloneDiagramValue(current));
        return CloneDiagramValue(this.undoStack.pop()!);
    }

    /** Redoes the latest undone change, pushing `current` onto undo and returning the restored snapshot. */
    public Redo(current: TSnapshot): TSnapshot | null {
        if (!this.CanRedo) return null;
        this.undoStack.push(CloneDiagramValue(current));
        return CloneDiagramValue(this.redoStack.pop()!);
    }

    /** Returns a deep copy of the snapshot at the top of the undo stack without popping it. */
    public PeekUndo(): TSnapshot | null {
        return this.undoStack.length > 0 ? CloneDiagramValue(this.undoStack[this.undoStack.length - 1]!) : null;
    }

    /** Returns a deep copy of the snapshot at the top of the redo stack without popping it. */
    public PeekRedo(): TSnapshot | null {
        return this.redoStack.length > 0 ? CloneDiagramValue(this.redoStack[this.redoStack.length - 1]!) : null;
    }

    public Clear(): void {
        this.undoStack = [];
        this.redoStack = [];
    }
}

/** Clipboard snapshot captured by `CopySelection` and instantiated by `PasteClipboard`. */
export interface DiagramClipboardPayload {
    Nodes: DiagramNode[];
    Edges: DiagramEdge[];
    Groups: DiagramGroup[];
    Annotations?: DiagramAnnotation[];
    /** Internal references only. Sequence fragments without element IDs travel with complete sequences. */
    SemanticModel?: DiagramSemanticModel;
    PasteCount: number;
}

/** Listener notified when the store's document or selection updates. */
export type DiagramStoreListener = (state: { Document: DiagramDocument; Selection: DiagramSelection; Reason: string }) => void;

function emptySelection(): DiagramSelection {
    return { NodeIDs: [], EdgeIDs: [], GroupIDs: [] };
}

/**
 * Pure headless interactive diagram state manager with deep-cloned undo/redo,
 * single-snapshot gesture transactions, multi-selection, clipboard copy/paste,
 * and structural invariants (canonical uniqueness, no cyclic group nesting).
 */
export class DiagramDocumentStore {
    private document: DiagramDocument;
    private selection: DiagramSelection = emptySelection();
    private readonly history: DiagramHistoryStack<DiagramDocument>;
    private clipboard: DiagramClipboardPayload | null = null;
    private readonly listeners = new Set<DiagramStoreListener>();
    private transactionBase: DiagramDocument | null = null;
    private transactionDirty = false;

    public constructor(initialDocument: DiagramDocument, historyLimit: number = DEFAULT_HISTORY_STACK_LIMIT, private readonly maxTokens?: number) {
        this.document = NormalizeDiagramDocument(initialDocument, { maxTokens });
        this.history = new DiagramHistoryStack<DiagramDocument>(historyLimit);
    }

    public get Document(): DiagramDocument {
        return this.document;
    }

    public get Selection(): DiagramSelection {
        return this.selection;
    }

    public get CanUndo(): boolean {
        return this.history.CanUndo;
    }

    public get CanRedo(): boolean {
        return this.history.CanRedo;
    }

    public get HasClipboard(): boolean {
        return this.clipboard !== null && (this.clipboard.Nodes.length > 0 || this.clipboard.Groups.length > 0 || !!this.clipboard.Annotations?.length);
    }

    public Subscribe(listener: DiagramStoreListener): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    /**
     * Replaces the document, resetting history by default. For the same v2 document and layer,
     * omitted ZIndex keeps the current rank. Send zero to reset it. Persist the normalized
     * Document after acceptance so new ranks survive a reload of the host's data.
     */
    public ReplaceDocument(
        nextDocument: DiagramDocument,
        options?: { PreserveHistory?: boolean; RecordInHistory?: boolean; Reason?: string },
    ): void {
        const normalized = this.normalizeEdit(nextDocument, true);
        const preEditSnapshot = this.transactionBase ?? this.document;
        this.transactionBase = null;
        this.transactionDirty = false;
        if (!options?.PreserveHistory) {
            this.history.Clear();
        } else if (options.RecordInHistory && !sameData(DiagramWireSnapshot(preEditSnapshot), DiagramWireSnapshot(normalized))) {
            this.history.Push(preEditSnapshot);
        }
        this.adoptDocument(normalized, options?.Reason ?? 'replace');
    }

    /** Applies an accepted controlled undo/redo transition while advancing the internal history stacks cleanly. */
    public ApplyControlledHistoryTransition(kind: 'undo' | 'redo', acceptedDocument: DiagramDocument): void {
        // Restored elements already have their historical rank, including an implicit zero.
        const normalized = NormalizeDiagramDocument(acceptedDocument, { maxTokens: this.maxTokens });
        if (this.transactionBase !== null) {
            this.CancelTransaction();
        }
        if (kind === 'undo') this.history.Undo(this.document);
        else this.history.Redo(this.document);
        this.adoptDocument(normalized, kind);
    }

    /** Commits a pre-computed next document snapshot (such as an already-proposed paste) into history. */
    public ApplyPreparedDocument(nextDocument: DiagramDocument, reason: string): void {
        this.mutate(() => nextDocument, reason);
    }

    /** Increments the clipboard paste cascade counter (used by both controlled and uncontrolled paste flows). */
    public AdvancePasteCount(): void {
        if (this.clipboard) {
            this.clipboard.PasteCount++;
        }
    }

    /** True when a multi-step gesture transaction is currently open. */
    public get HasActiveTransaction(): boolean {
        return this.transactionBase !== null;
    }

    /** Starts a multi-step gesture transaction so dragging produces a single undo snapshot. */
    public BeginTransaction(): void {
        if (this.transactionBase === null) {
            this.transactionBase = CloneDiagramValue(this.document);
            this.transactionDirty = false;
        }
    }

    /** Commits an open gesture transaction into undo history only if a mutation actually occurred. */
    public CommitTransaction(reason: string = 'transaction'): void {
        if (this.transactionBase === null) return;
        const base = this.transactionBase;
        const dirty = this.transactionDirty;
        this.transactionBase = null;
        this.transactionDirty = false;
        if (!dirty) return;
        this.history.Push(base);
        this.notify(reason);
    }

    /** Reverts an open gesture transaction without polluting undo history. */
    public CancelTransaction(): void {
        if (this.transactionBase === null) return;
        this.document = this.transactionBase;
        this.transactionBase = null;
        this.transactionDirty = false;
        this.pruneSelection();
        this.notify('cancel-transaction');
    }

    public ResetHistory(): void {
        this.history.Clear();
        this.transactionBase = null;
        this.transactionDirty = false;
    }

    public Select(selection: Partial<DiagramSelection>): void {
        this.selection = this.selectableElements(selection);
        this.notify('select');
    }

    public ClearSelection(): void {
        this.selection = emptySelection();
        this.notify('clear-selection');
    }

    public SelectAll(): void {
        this.selection = this.selectableElements();
        this.notify('select-all');
    }

    public AddNode(node: DiagramNode): DiagramNode {
        const key = CanonicalDiagramKey(node.ID);
        if (this.document.Nodes.some((n) => CanonicalDiagramKey(n.ID) === key)) {
            throw new Error(`Duplicate diagram node ID "${node.ID}".`);
        }
        const clone = copyElement(node);
        this.mutate((doc) => ({ ...doc, Nodes: [...doc.Nodes, clone] }), 'add-node');
        return clone;
    }

    public UpdateNode(nodeID: string, patch: Partial<Omit<DiagramNode, 'ID'>>): void {
        this.mutate(doc => ({ ...doc, Nodes: patchElements(doc.Nodes, nodeID, patch) }), 'update-node');
    }

    public MoveNodes(positions: ReadonlyMap<string, DiagramPoint>, recordHistory: boolean = true): void {
        this.moveElements(recordHistory, positions);
    }

    /** Updates group positions (and optionally descendant member positions) atomically. */
    public MoveGroups(
        groupPositions: ReadonlyMap<string, DiagramPoint>,
        memberPositions?: ReadonlyMap<string, DiagramPoint>,
        recordHistory: boolean = true,
    ): void {
        this.moveElements(recordHistory, memberPositions, groupPositions);
    }

    private moveElements(
        recordHistory: boolean,
        nodes?: ReadonlyMap<string, DiagramPoint>,
        groups?: ReadonlyMap<string, DiagramPoint>,
    ): void {
        const reason = groups ? 'move-group' : 'move-nodes';
        const editable = EditableDiagramLayers(this.document);
        let changed = false;
        function move<T extends DiagramNode | DiagramGroup>(items: T[], positions?: ReadonlyMap<string, DiagramPoint>): T[] {
            if (!positions?.size) return items;
            const byKey = new DiagramIdMap<DiagramPoint>();
            for (const [id, point] of positions) byKey.Set(id, checkedPoint(point));
            return items.map(item => {
                const point = byKey.Get(item.ID);
                if (!point || item.Locked || !editable.Has(item.LayerID)) return item;
                const X = Math.round(point.X);
                const Y = Math.round(point.Y);
                if (item.Position.X === X && item.Position.Y === Y) return item;
                changed = true;
                return { ...item, Position: { X, Y } };
            });
        }
        const next = { ...this.document, Nodes: move(this.document.Nodes, nodes), Groups: move(this.document.Groups, groups) };
        if (recordHistory) return this.mutate(() => next, reason);
        checkLockedLayers(this.document, next);
        if (changed && this.transactionBase !== null) this.transactionDirty = true;
        this.document = next;
        this.notify(reason + '-live');
    }

    public AddEdge(edge: DiagramEdge): DiagramEdge {
        const edgeKey = CanonicalDiagramKey(edge.ID);
        if (this.document.Edges.some((e) => CanonicalDiagramKey(e.ID) === edgeKey)) {
            throw new Error(`Duplicate diagram edge ID "${edge.ID}".`);
        }
        const nodeKeys = new DiagramIdSet(this.document.Nodes.map((n) => n.ID));
        if (!nodeKeys.Has(edge.SourceNodeID) || !nodeKeys.Has(edge.TargetNodeID)) {
            throw new Error(`Edge "${edge.ID}" references a missing source or target node.`);
        }
        const clone = copyElement(edge);
        this.mutate((doc) => ({ ...doc, Edges: [...doc.Edges, clone] }), 'add-edge');
        return clone;
    }

    public UpdateEdge(edgeID: string, patch: Partial<Omit<DiagramEdge, 'ID'>>): void {
        this.mutate(doc => ({ ...doc, Edges: patchElements(doc.Edges, edgeID, patch) }), 'update-edge');
    }

    public AddGroup(group: DiagramGroup): DiagramGroup {
        const key = CanonicalDiagramKey(group.ID);
        if (this.document.Groups.some((g) => CanonicalDiagramKey(g.ID) === key)) {
            throw new Error(`Duplicate diagram group ID "${group.ID}".`);
        }
        const clone = copyElement(group);
        this.mutate((doc) => ({ ...doc, Groups: [...doc.Groups, clone] }), 'add-group');
        return clone;
    }

    public UpdateGroup(groupID: string, patch: Partial<Omit<DiagramGroup, 'ID'>>): void {
        this.mutate(doc => ({ ...doc, Groups: patchElements(doc.Groups, groupID, patch) }), 'update-group');
    }

    /** Keep targets of protected anchors and endpoints of protected edges intact during cascade deletion. */
    public RemoveElements(target: Partial<DiagramSelection>): void {
        const editable = EditableDiagramLayers(this.document);
        const retained = new DiagramIdSet();
        for (const { LayerID, Anchor } of this.document.Annotations ?? []) {
            if (!editable.Has(LayerID) && Anchor && Anchor.Kind !== 'canvas' && Anchor.Kind !== 'bound-record') retained.Add(Anchor.ElementID);
        }
        for (const edge of this.document.Edges) {
            if (!editable.Has(edge.LayerID) || retained.Has(edge.ID)) retained.Add(edge.SourceNodeID).Add(edge.TargetNodeID);
        }
        const removals = (ids?: string[]) => new DiagramIdSet(ids?.filter(id => !retained.Has(id)));
        const removedNodes = removals(target.NodeIDs);
        const removedEdges = removals(target.EdgeIDs);
        const removedGroups = removals(target.GroupIDs);
        const removedNotes = removals(target.AnnotationIDs);
        if (!(removedNodes.Size || removedEdges.Size || removedGroups.Size || removedNotes.Size)) return;
        for (const e of this.document.Edges) {
            if (removedNodes.Has(e.SourceNodeID) || removedNodes.Has(e.TargetNodeID)) removedEdges.Add(e.ID);
        }
        const removed = new DiagramIdSet([...removedNodes.ToArray(), ...removedEdges.ToArray(),
            ...removedGroups.ToArray(), ...removedNotes.ToArray()]);
        this.mutate(
            (doc) => ({
                ...doc,
                SemanticModel: FilterDiagramSemanticModel(doc.SemanticModel, id => !removed.Has(id), 'delete'),
                Annotations: doc.Annotations?.filter(a => !removedNotes.Has(a.ID)).map(a =>
                    a.Anchor && a.Anchor.Kind !== 'canvas' && a.Anchor.Kind !== 'bound-record' && removed.Has(a.Anchor.ElementID) ? { ...a, Anchor: undefined } : a),
                Nodes: doc.Nodes
                    .filter((n) => !removedNodes.Has(n.ID))
                    .map((n) => (n.GroupID && removedGroups.Has(n.GroupID) ? { ...n, GroupID: null } : n)),
                Edges: doc.Edges.filter(e => !removedEdges.Has(e.ID)),
                Groups: doc.Groups
                    .filter((g) => !removedGroups.Has(g.ID))
                    .map((g) => (g.ParentGroupID && removedGroups.Has(g.ParentGroupID) ? { ...g, ParentGroupID: null } : g)),
            }),
            'remove-elements',
        );
    }

    /** Return a detached, page-scoped proposal without publishing changes or advancing history. */
    public PreviewAutoLayout(options?: DiagramHierarchicalLayoutOptions): DiagramDocument {
        return this.prepareMutation(layoutPages(this.document, options));
    }

    public ApplyAutoLayout(options?: DiagramHierarchicalLayoutOptions): void {
        this.commitMutation(this.PreviewAutoLayout(options), 'auto-layout');
    }

    public AlignSelected(alignment: DiagramAlignment): void {
        const selected = this.getSelectedNodes();
        const moved = AlignDiagramNodes(selected, alignment);
        if (moved.size > 0) this.MoveNodes(moved, true);
    }

    public DistributeSelected(axis: DiagramDistributionAxis): void {
        const selected = this.getSelectedNodes();
        const moved = DistributeDiagramNodes(selected, axis);
        if (moved.size > 0) this.MoveNodes(moved, true);
    }

    public AutoSizeGroups(): void {
        this.mutate((doc) => {
            const editable = EditableDiagramLayers(doc);
            const Groups = AutoSizeDiagramGroups(doc).map((group, index) =>
                editable.Has(group.LayerID) ? group : doc.Groups[index]!);
            return { ...doc, Groups };
        }, 'auto-size-groups');
    }

    /** Copies selected nodes, groups, and internal edges between selected nodes to the clipboard. */
    public CopySelection(): DiagramClipboardPayload | null {
        const nodeSet = new DiagramIdSet(this.selection.NodeIDs);
        const groupSet = new DiagramIdSet(this.selection.GroupIDs);
        const nodes = this.document.Nodes.filter((n) => nodeSet.Has(n.ID));
        const groups = this.document.Groups.filter((g) => groupSet.Has(g.ID));
        const noteSet = new DiagramIdSet(this.selection.AnnotationIDs);
        const notes = this.document.Annotations?.filter(a => noteSet.Has(a.ID));
        if (!nodes.length && !groups.length && !notes?.length) return null;

        const editable = EditableDiagramLayers(this.document);
        const edges = this.document.Edges.filter(e => editable.Has(e.LayerID) && nodeSet.Has(e.SourceNodeID) && nodeSet.Has(e.TargetNodeID));
        // Capture source tie-breaks before paste replaces IDs and rebases z-indices.
        for (const peers of [groups, edges, nodes, notes]) peers?.sort(CompareDiagramOrder);
        this.clipboard = {
            Nodes: CloneDiagramValue(nodes),
            Edges: CloneDiagramValue(edges),
            Groups: CloneDiagramValue(groups),
            Annotations: notes && CloneDiagramValue(notes),
            PasteCount: 0,
        };
        if (this.document.SemanticModel) {
            const copied = new DiagramIdSet([...nodes, ...edges, ...groups, ...(notes ?? [])].map(item => item.ID));
            this.clipboard.SemanticModel = FilterDiagramSemanticModel(this.document.SemanticModel, id => copied.Has(id), 'copy');
        }
        const snapshot = CloneDiagramValue(this.clipboard);
        // Only the internal copy uses relative ranks. Preserve the caller's authored z-indices.
        const clip = this.clipboard;
        [clip.Groups, clip.Edges, clip.Nodes, clip.Annotations ?? []]
            .flatMap((items, rank) => items.map(item => ({ item, rank })))
            .sort(DiagramPaintComparator(this.document.Layers!))
            .forEach(({ item }, index) => item.ZIndex = index);
        return snapshot;
    }

    /**
     * Computes a proposed paste document and selection without mutating the store.
     * Remaps copied parent groups, strips dangling references to deleted external groups,
     * scopes port remapping by owning node, and translates internal edge waypoints.
     */
    public PreviewPaste(): { Document: DiagramDocument; Selection: DiagramSelection } | null {
        if (!this.clipboard) return null;
        const offset = (this.clipboard.PasteCount + 1) * PASTE_CASCADE_OFFSET_PX;

        const existingGroups = new DiagramIdMap<DiagramGroup>();
        for (const group of this.document.Groups) existingGroups.Set(group.ID, group);
        const { Nodes: newNodes, Edges: newEdges, Groups: newGroups, Annotations: notes = [], SemanticModel } = CloneDiagramValue(this.clipboard);
        const remap = new DiagramIdMap<string>();
        for (const group of newGroups) remap.Set(group.ID, CreateDiagramId('group'));
        for (const node of newNodes) remap.Set(node.ID, CreateDiagramId('node'));
        for (const edge of newEdges) remap.Set(edge.ID, CreateDiagramId('edge'));
        for (const note of notes) remap.Set(note.ID, CreateDiagramId('annotation'));

        const resolveGroup = (id?: string | null, layer?: string) =>
            remap.Get(id) ?? (id && DiagramIdsEqual(existingGroups.Get(id)?.LayerID, layer) ? id : null);
        for (const group of newGroups) group.ParentGroupID = resolveGroup(group.ParentGroupID, group.LayerID);
        for (const node of newNodes) node.GroupID = resolveGroup(node.GroupID, node.LayerID);
        remapConnections(newNodes, newEdges, remap, offset);
        for (const item of [...newGroups, ...newNodes, ...notes]) {
            item.ID = remap.Get(item.ID)!;
            item.Position = translate(item.Position, offset);
        }
        for (const note of notes) {
            const anchor = note.Anchor;
            if (anchor?.Kind === 'canvas') anchor.Point = translate(anchor.Point, offset);
            else if (anchor?.Kind === 'bound-record') { /* Keep bound-record anchor intact */ }
            else if (anchor && remap.Has(anchor.ElementID)) anchor.ElementID = remap.Get(anchor.ElementID)!;
            else delete note.Anchor;
        }
        const proposedDoc = CloneDiagramValue(this.document);
        if (!preparePastePlacement(proposedDoc, newGroups, newNodes, newEdges, notes, existingGroups)) return null;
        proposedDoc.Groups.push(...newGroups);
        proposedDoc.Nodes.push(...newNodes);
        proposedDoc.Edges.push(...newEdges);
        if (notes.length) (proposedDoc.Annotations ??= []).push(...notes);
        const pastedModel = pasteModel(SemanticModel, proposedDoc.SemanticModel, remap);
        if (pastedModel) proposedDoc.SemanticModel = pastedModel;
        const proposedSelection: DiagramSelection = {
            NodeIDs: newNodes.map((n) => n.ID),
            EdgeIDs: newEdges.map((e) => e.ID),
            GroupIDs: newGroups.map((g) => g.ID),
            AnnotationIDs: notes.map(a => a.ID),
        };
        return { Document: this.normalizeEdit(proposedDoc), Selection: proposedSelection };
    }

    /** Pastes clipboard elements with fresh IDs, remapped ports/edges/groups, and cascade offset. */
    public PasteClipboard(): DiagramSelection {
        const preview = this.PreviewPaste();
        if (!preview || !this.clipboard) return emptySelection();
        const clipboard = this.clipboard;
        this.mutate(() => preview.Document, 'paste');
        clipboard.PasteCount++;
        this.selection = preview.Selection;
        this.notify('select');
        return preview.Selection;
    }

    /** Returns the document that Undo would restore without mutating state. */
    public PeekUndoDocument(): DiagramDocument | null {
        const snapshot = this.history.PeekUndo();
        return snapshot && OrderedDiagramSnapshot(snapshot);
    }

    /** Returns the document that Redo would restore without mutating state. */
    public PeekRedoDocument(): DiagramDocument | null {
        const snapshot = this.history.PeekRedo();
        return snapshot && OrderedDiagramSnapshot(snapshot);
    }

    public Undo(): boolean {
        if (this.transactionBase !== null) this.CancelTransaction();
        return this.adoptDocument(this.history.Undo(this.document), 'undo');
    }

    public Redo(): boolean {
        if (this.transactionBase !== null) this.CancelTransaction();
        return this.adoptDocument(this.history.Redo(this.document), 'redo');
    }

    private adoptDocument(next: DiagramDocument | null, reason: string): boolean {
        if (!next) return false;
        const sameDocument = DiagramIdsEqual(this.document.ID, next.ID);
        this.document = next;
        if (sameDocument) this.pruneSelection();
        else this.selection = emptySelection();
        this.notify(reason);
        return true;
    }

    private mutate(updater: (doc: DiagramDocument) => DiagramDocument, reason: string): void {
        this.commitMutation(this.prepareMutation(updater(this.document)), reason);
    }

    private normalizeEdit(doc: DiagramDocument, replacement = false): DiagramDocument {
        return NormalizeDiagramDocument(doc, { edit: { previous: this.document, replacement }, maxTokens: this.maxTokens });
    }

    private prepareMutation(candidate: DiagramDocument): DiagramDocument {
        const next = this.normalizeEdit(candidate);
        checkLockedLayers(this.document, next);
        return next;
    }

    private commitMutation(next: DiagramDocument, reason: string): void {
        if (this.transactionBase === null) {
            this.history.Push(this.document);
        } else {
            this.transactionDirty = true;
        }
        this.document = next;
        this.pruneSelection();
        this.notify(reason);
    }

    private getSelectedNodes(): DiagramNode[] {
        const set = new DiagramIdSet(this.selection.NodeIDs);
        return this.document.Nodes.filter((n) => set.Has(n.ID));
    }

    private pruneSelection(): void {
        this.selection = this.selectableElements(this.selection);
    }

    // The keyboard controller supplies its own list to Select. Apply the same
    // layer policy when accepting that list, restoring a snapshot or selecting all.
    private selectableElements(selection?: Partial<DiagramSelection>): DiagramSelection {
        const editable = EditableDiagramLayers(this.document);
        function ids(items: { ID: string; LayerID?: string }[], requested?: string[]): string[] {
            if (selection && !requested?.length) return [];
            const allowed = items.filter(item => editable.Has(item.LayerID)).map(item => item.ID);
            if (!requested) return allowed;
            const set = new DiagramIdSet(allowed);
            return requested.filter(id => set.Has(id));
        }
        const { Nodes, Edges, Groups, Annotations } = this.document;
        return {
            NodeIDs: ids(Nodes, selection?.NodeIDs),
            EdgeIDs: ids(Edges, selection?.EdgeIDs),
            GroupIDs: ids(Groups, selection?.GroupIDs),
            AnnotationIDs: (selection ? selection.AnnotationIDs : Annotations) && ids(Annotations ?? [], selection?.AnnotationIDs),
        };
    }

    private notify(reason: string): void {
        const snapshot = { Document: this.document, Selection: this.selection, Reason: reason };
        for (const listener of this.listeners) {
            listener(snapshot);
        }
    }
}

function checkedPoint(point: DiagramPoint): DiagramPoint {
    if (!Number.isFinite(point.X) || !Number.isFinite(point.Y)) throw new Error('Invalid diagram position');
    return point;
}

const UNSAFE_SEMANTIC_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

function isSafeSemanticId(value: unknown): value is string {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    return trimmed.length > 0 && !UNSAFE_SEMANTIC_KEYS.has(trimmed);
}

function isPlainSemanticRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function compareOrdinalSemanticKey(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}

function pruneSemanticRecord(map: Record<string, unknown>, keep: (id: string) => boolean): void {
    for (const key of Object.keys(map)) {
        if (!isSafeSemanticId(key)) continue;
        if (!keep(key)) delete map[key];
    }
}

function repairStateSemanticParents(
    states: Record<string, { Kind: 'state' | 'start' | 'end' | 'choice' | 'composite'; ParentID?: string }>,
    keepNode: (id: string) => boolean,
): void {
    const byCanonical = new Map<string, { Kind: string; ParentID?: string }>();
    for (const [key, state] of Object.entries(states)) {
        if (isSafeSemanticId(key) && isPlainSemanticRecord(state)) {
            byCanonical.set(CanonicalDiagramKey(key), state as { Kind: string; ParentID?: string });
        }
    }
    for (const state of Object.values(states)) {
        if (!isPlainSemanticRecord(state)) continue;
        const parentId = state.ParentID;
        if (parentId === undefined || !isSafeSemanticId(parentId)) continue;
        const parentKey = CanonicalDiagramKey(parentId);
        const parent = Object.prototype.hasOwnProperty.call(states, parentKey) ? states[parentKey] : undefined;
        if (!keepNode(parentId) || !isPlainSemanticRecord(parent) || parent.Kind !== 'composite') {
            delete state.ParentID;
        }
    }
    const sortedKeys = Array.from(byCanonical.keys()).sort(compareOrdinalSemanticKey);
    let foundCycle = true;
    while (foundCycle) {
        foundCycle = false;
        for (const startKey of sortedKeys) {
            const path: string[] = [];
            const seen = new Map<string, number>();
            for (let cursor: string | null = startKey; cursor; ) {
                const idx = seen.get(cursor);
                if (idx !== undefined) {
                    const greatest = path
                        .slice(idx)
                        .reduce((best, k) => (compareOrdinalSemanticKey(k, best) > 0 ? k : best));
                    const victim = byCanonical.get(greatest);
                    if (victim) delete victim.ParentID;
                    foundCycle = true;
                    break;
                }
                seen.set(cursor, path.length);
                path.push(cursor);
                const parentId: string | undefined = byCanonical.get(cursor)?.ParentID;
                cursor = isSafeSemanticId(parentId) ? CanonicalDiagramKey(parentId) : null;
            }
            if (foundCycle) break;
        }
    }
}

function filterSequenceSemanticModel(
    model: Extract<DiagramSemanticModel, { Kind: 'sequence' }>,
    keepNode: (id: string) => boolean,
    keepEdge: (id: string) => boolean,
    keepAnnotation: (id: string) => boolean,
    action: 'copy' | 'delete',
): void {
    if (!Array.isArray(model.Participants) || !Array.isArray(model.Events)) return;
    const keepEventRef = (event: DiagramSequenceEvent): boolean | undefined => {
        if (!isPlainSemanticRecord(event)) return undefined;
        if ('EdgeID' in event) return !isSafeSemanticId(event.EdgeID) || keepEdge(event.EdgeID);
        if ('AnnotationID' in event) return !isSafeSemanticId(event.AnnotationID) || keepAnnotation(event.AnnotationID);
        return undefined;
    };
    const allRefs: boolean[] = [
        ...model.Participants.filter(isSafeSemanticId).map(keepNode),
        ...model.Events.map(keepEventRef).filter((v): v is boolean => v !== undefined),
    ];
    // Unanchored phases and control fragments travel only with a complete sequence.
    const keepFragments = action === 'delete' || (allRefs.length > 0 && allRefs.every(Boolean));
    model.Participants = model.Participants.filter((id) => !isSafeSemanticId(id) || keepNode(id));
    model.Events = model.Events.filter((event) => {
        const kept = keepEventRef(event);
        return kept !== undefined ? kept : keepFragments;
    });
}

/** Collection-scoped retention predicates for {@link FilterDiagramSemanticModel}. */
export interface DiagramSemanticModelFilter {
    Nodes: (id: string) => boolean;
    Edges: (id: string) => boolean;
    Groups: (id: string) => boolean;
    Annotations: (id: string) => boolean;
}

/**
 * Purely clones and prunes a `DiagramSemanticModel` against retained element IDs
 * (either a single predicate or per-collection predicates), clearing state parents that
 * are deleted, non-composite, or cyclic (breaking cycles at the greatest canonical key).
 * Leaves malformed fields intact so downstream schema validation can reject them.
 */
export function FilterDiagramSemanticModel(
    source: DiagramSemanticModel | undefined,
    retained: ((id: string) => boolean) | DiagramSemanticModelFilter,
    action: 'copy' | 'delete' = 'delete',
): DiagramSemanticModel | undefined {
    if (!source || !isPlainSemanticRecord(source)) return source;
    const model = CloneDiagramValue(source);
    const keepNode = typeof retained === 'function' ? retained : retained.Nodes;
    const keepEdge = typeof retained === 'function' ? retained : retained.Edges;
    const keepGroup = typeof retained === 'function' ? retained : retained.Groups;
    const keepAnnotation = typeof retained === 'function' ? retained : retained.Annotations;

    switch (model.Kind) {
        case 'class':
            if (isPlainSemanticRecord(model.Classes)) pruneSemanticRecord(model.Classes, keepNode);
            if (isPlainSemanticRecord(model.Relationships)) pruneSemanticRecord(model.Relationships, keepEdge);
            break;
        case 'er':
            if (isPlainSemanticRecord(model.Entities)) pruneSemanticRecord(model.Entities, keepNode);
            break;
        case 'flowchart':
            if (isPlainSemanticRecord(model.Directions)) pruneSemanticRecord(model.Directions, keepGroup);
            break;
        case 'sequence':
            filterSequenceSemanticModel(model, keepNode, keepEdge, keepAnnotation, action);
            break;
        case 'state':
            if (isPlainSemanticRecord(model.States)) {
                pruneSemanticRecord(model.States, keepNode);
                repairStateSemanticParents(model.States, keepNode);
            }
            if (Array.isArray(model.Transitions)) {
                model.Transitions = model.Transitions.filter((id) => !isSafeSemanticId(id) || keepEdge(id));
            }
            break;
    }
    return model;
}

function emptySemanticModel(kind: DiagramSemanticModel['Kind']): DiagramSemanticModel {
    switch (kind) {
        case 'er': return { Kind: 'er', Entities: {} };
        case 'class': return { Kind: 'class', Classes: {}, Relationships: {} };
        case 'flowchart': return { Kind: 'flowchart', Directions: {} };
        case 'state': return { Kind: 'state', States: {}, Transitions: [] };
        case 'sequence': return { Kind: 'sequence', Participants: [], Events: [] };
    }
}

function hasSemanticEntries(model: DiagramSemanticModel): boolean {
    switch (model.Kind) {
        case 'er': return Object.keys(model.Entities).length > 0;
        case 'class': return Object.keys(model.Classes).length > 0 || Object.keys(model.Relationships).length > 0;
        case 'flowchart': return Object.keys(model.Directions).length > 0;
        case 'state': return Object.keys(model.States).length > 0 || model.Transitions.length > 0;
        case 'sequence': return model.Participants.length > 0 || model.Events.length > 0;
    }
}

/** Merge the clipboard's closed subset into the private preview, preserving authored list order. */
function pasteModel(
    source: DiagramSemanticModel | undefined,
    target: DiagramSemanticModel | undefined,
    remap: DiagramIdMap<string>,
): DiagramSemanticModel | undefined {
    if (!source) return target;
    if (!target) {
        if (!hasSemanticEntries(source)) return undefined;
        target = emptySemanticModel(source.Kind);
    }
    const mapped = (id: string) => remap.Get(id)!;
    function merge<T>(from: Record<string, T>, to: Record<string, T>): void {
        for (const [id, value] of Object.entries(from)) to[CanonicalDiagramKey(mapped(id))] = value;
    }
    if (source.Kind === 'er' && target.Kind === 'er') {
        merge(source.Entities, target.Entities);
    } else if (source.Kind === 'class' && target.Kind === 'class') {
        merge(source.Classes, target.Classes);
        merge(source.Relationships, target.Relationships);
    } else if (source.Kind === 'flowchart' && target.Kind === 'flowchart') {
        merge(source.Directions, target.Directions);
    } else if (source.Kind === 'state' && target.Kind === 'state') {
        for (const [id, state] of Object.entries(source.States)) {
            target.States[CanonicalDiagramKey(mapped(id))] = state.ParentID ? { ...state, ParentID: mapped(state.ParentID) } : state;
        }
        target.Transitions.push(...source.Transitions.map(mapped));
    } else if (source.Kind === 'sequence' && target.Kind === 'sequence') {
        target.Participants.push(...source.Participants.map(mapped));
        for (const event of source.Events) {
            if ('EdgeID' in event) target.Events.push({ ...event, EdgeID: mapped(event.EdgeID) });
            else if ('AnnotationID' in event) target.Events.push({ ...event, AnnotationID: mapped(event.AnnotationID) });
            else target.Events.push(event);
        }
    }
    return target;
}

function translate(point: DiagramPoint, offset: number): DiagramPoint {
    return { X: point.X + offset, Y: point.Y + offset };
}

function remapConnections(nodes: DiagramNode[], edges: DiagramEdge[], remap: DiagramIdMap<string>, offset: number): void {
    // Port IDs are scoped to their node, even when opaque IDs contain delimiters.
    const ports = new DiagramIdMap<DiagramIdMap<string>>();
    for (const node of nodes) {
        const mapped = new DiagramIdMap<string>();
        const ID = remap.Get(node.ID)!;
        const before = GetEffectiveNodePorts(node);
        node.Ports = node.Ports.map(p => ({ ...p, ID: `${ID}-${p.Side}-${p.Direction}-${CreateDiagramId('p').slice(-6)}` }));
        const after = GetEffectiveNodePorts({ ID, Ports: node.Ports });
        before.forEach((port, i) => mapped.Set(port.ID, after[i]!.ID));
        ports.Set(node.ID, mapped);
    }
    for (const edge of edges) {
        edge.ID = remap.Get(edge.ID)!;
        if (edge.SourcePortID) edge.SourcePortID = ports.Get(edge.SourceNodeID)!.Get(edge.SourcePortID)!;
        if (edge.TargetPortID) edge.TargetPortID = ports.Get(edge.TargetNodeID)!.Get(edge.TargetPortID)!;
        edge.SourceNodeID = remap.Get(edge.SourceNodeID)!;
        edge.TargetNodeID = remap.Get(edge.TargetNodeID)!;
        edge.Waypoints = edge.Waypoints?.map(point => translate(point, offset));
    }
}

function preparePastePlacement(
    doc: DiagramDocument,
    newGroups: DiagramGroup[],
    newNodes: DiagramNode[],
    newEdges: DiagramEdge[],
    notes: DiagramAnnotation[],
    existingGroups: DiagramIdMap<DiagramGroup>,
): boolean {
    const pasted = [...newGroups, ...newNodes, ...newEdges, ...notes];
    const editable = EditableDiagramLayers(doc);
    if (pasted.some(item => !DiagramIdsEqual(editable.Get(item.LayerID), item.PageID))) {
        // Move the whole connected selection together, including its internal references.
        const target = doc.Layers!.find(layer => editable.Has(layer.ID));
        if (!target) return false;
        for (const item of pasted) {
            item.PageID = target.PageID;
            item.LayerID = target.ID;
        }
        for (const note of notes) if (note.Anchor) note.Anchor.PageID = target.PageID;
        for (const group of newGroups) if (existingGroups.Has(group.ParentGroupID)) group.ParentGroupID = null;
        for (const node of newNodes) if (existingGroups.Has(node.GroupID)) node.GroupID = null;
    }
    const pages = new DiagramIdSet(doc.Pages!.map(page => page.ID));
    for (const node of newNodes) {
        if (node.Kind === 'page-reference' && (!pages.Has(node.TargetPageID) || DiagramIdsEqual(node.PageID, node.TargetPageID))) {
            // Keep the label, geometry and connections without inventing a destination.
            node.Kind = 'process';
            delete node.TargetPageID;
        }
    }
    // Rebase after relocation, so merged layers retain their original relative order.
    const maxima = new DiagramIdMap<number>();
    for (const item of elements(doc)) {
        const layer = item.LayerID!;
        maxima.Set(layer, Math.max(maxima.Get(layer) ?? -Infinity, item.ZIndex ?? 0));
    }
    for (const item of pasted.sort(CompareDiagramOrder)) {
        const layer = item.LayerID!;
        const top = maxima.Get(layer) ?? -1;
        // Above the safe integer range a unit increment can round back to top.
        const next = top + Math.max(1, Math.abs(top) * Number.EPSILON);
        if (!Number.isFinite(next)) return false;
        item.ZIndex = next;
        maxima.Set(layer, next);
    }
    return true;
}

function elements(doc: DiagramDocument) {
    return [...doc.Groups, ...doc.Nodes, ...doc.Edges, ...(doc.Annotations ?? [])];
}

// Incoming native elements must pass strict data checks before a host clone
// could discard unsupported fields.
function copyElement<T extends DiagramNode | DiagramGroup | DiagramEdge>(item: T): T {
    return (CopyDiagramData({ item }) as { item: T }).item;
}

function patchElements<T extends DiagramNode | DiagramGroup | DiagramEdge>(items: T[], id: string, patch: Partial<Omit<T, 'ID'>>): T[] {
    const key = CanonicalDiagramKey(id);
    return items.map(item => {
        if (CanonicalDiagramKey(item.ID) !== key) return item;
        const next = { ...item, ...patch, ID: item.ID };
        if (patch.PageID && !DiagramIdsEqual(item.PageID, patch.PageID) && !patch.LayerID) delete next.LayerID;
        return copyElement(next);
    });
}

function checkLockedLayers(previous: DiagramDocument, next: DiagramDocument): void {
    const locked = new DiagramIdSet([...(previous.Layers ?? []), ...(next.Layers ?? [])].filter(l => l.Locked).map(l => l.ID));
    if (!locked.Size) return;
    function lockedItems(doc: DiagramDocument) {
        return new Map(elements(doc).filter(item => locked.Has(item.LayerID))
            .map(item => [CanonicalDiagramKey(item.ID), item]));
    }
    const before = lockedItems(previous);
    const after = lockedItems(next);
    if (before.size !== after.size || [...before].some(([key, value]) => !sameData(value, after.get(key)))) {
        throw new Error('Cannot edit a locked diagram layer');
    }
}

function layoutPages(doc: DiagramDocument, options?: DiagramHierarchicalLayoutOptions): DiagramDocument {
    const pages = new DiagramIdMap<DiagramDocument>();
    const editable = EditableDiagramLayers(doc);
    const obstacles = new DiagramIdSet(doc.Layers?.filter(l => l.Visible && l.Locked).map(l => l.ID));
    // The layout engine clones its input. Keep document-wide metadata out of each page's graph.
    for (const p of doc.Pages ?? []) {
        pages.Set(p.ID, { ID: doc.ID, SchemaVersion: doc.SchemaVersion, Direction: doc.Direction, Nodes: [], Edges: [], Groups: [] });
    }
    for (const n of doc.Nodes) {
        const page = pages.Get(n.PageID)!;
        if (editable.Has(n.LayerID)) page.Nodes.push(n);
        else if (obstacles.Has(n.LayerID)) page.Nodes.push({ ...n, Locked: true });
    }
    for (const g of doc.Groups) if (editable.Has(g.LayerID)) pages.Get(g.PageID)!.Groups.push(g);
    for (const e of doc.Edges) if (editable.Has(e.LayerID)) pages.Get(e.PageID)!.Edges.push(e);
    const nodes = new DiagramIdMap<DiagramNode>();
    const edges = new DiagramIdMap<DiagramEdge>();
    const groups = new DiagramIdMap<DiagramGroup>();
    for (const page of pages.Values()) {
        const layout = AutoLayoutDiagramDocument(page, options);
        for (const n of layout.Nodes) if (editable.Has(n.LayerID)) nodes.Set(n.ID, n);
        for (const e of layout.Edges) edges.Set(e.ID, e);
        for (const g of layout.Groups) groups.Set(g.ID, g);
    }
    return {
        ...doc, Direction: options?.Direction ?? doc.Direction ?? 'horizontal',
        Nodes: doc.Nodes.map(n => nodes.Get(n.ID) ?? n), Edges: doc.Edges.map(e => edges.Get(e.ID) ?? e),
        Groups: doc.Groups.map(g => groups.Get(g.ID) ?? g),
    };
}

/** Structural changes for history consumers. Return IDs only, never opaque payloads. */
export interface DiagramDocumentDiff {
    Added: string[];
    Removed: string[];
    Changed: string[];
    DocumentChanged: boolean;
}

function sameData(left: unknown, right: unknown): boolean {
    if (left === right) return true;
    if (Array.isArray(left) && Array.isArray(right)) {
        return left.length === right.length && left.every((value, i) => sameData(value, right[i]));
    }
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object' ||
        Array.isArray(left) || Array.isArray(right)) return false;
    return Object.keys(left).length === Object.keys(right).length &&
        Object.entries(left).every(([key, value]) => Object.hasOwn(right, key) && sameData(value, Reflect.get(right, key)));
}

export function DiffDiagramDocuments(previous: DiagramDocument, current: DiagramDocument): DiagramDocumentDiff {
    function snapshot(doc: DiagramDocument) {
        const { Pages, Layers, Nodes, Edges, Groups, Annotations, ...header } = NormalizeDiagramDocument(doc, { wire: true });
        const items = new DiagramIdMap<{ ID: string }>();
        for (const item of [...Pages!, ...Layers!, ...Nodes, ...Edges, ...Groups, ...(Annotations ?? [])]) items.Set(item.ID, item);
        return { header, items };
    }
    const from = snapshot(previous);
    const to = snapshot(current);
    const diff: DiagramDocumentDiff = { Added: [], Removed: [], Changed: [], DocumentChanged: !sameData(from.header, to.header) };
    for (const item of from.items.Values()) if (!to.items.Has(item.ID)) diff.Removed.push(item.ID);
    for (const item of to.items.Values()) {
        const before = from.items.Get(item.ID);
        if (!before) diff.Added.push(item.ID);
        else if (!sameData({ ...before, ID: item.ID }, item)) diff.Changed.push(item.ID);
    }
    return diff;
}
