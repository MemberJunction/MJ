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
import { CompareDiagramOrder, DiagramPaintComparator, NormalizeDiagramDocument } from './model-validation.js';
import { GetEffectiveNodePorts } from './routing.js';
import type {
    DiagramAlignment,
    DiagramAnnotation,
    DiagramSemanticModel,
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
/** Maximum group ancestry traversal depth guarding against malformed circular group graphs. */
const MAX_GROUP_ANCESTRY_DEPTH = 32;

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
    PasteCount: number;
}

/** Listener notified when the store's document or selection updates. */
export type DiagramStoreListener = (state: { Document: DiagramDocument; Selection: DiagramSelection; Reason: string }) => void;

function emptySelection(): DiagramSelection {
    return { NodeIDs: [], EdgeIDs: [], GroupIDs: [] };
}

function wouldCreateGroupCycle(groups: readonly DiagramGroup[], groupID: string, nextParentID: string | null | undefined): boolean {
    if (!nextParentID) return false;
    const targetKey = CanonicalDiagramKey(groupID);
    const byID = new DiagramIdMap<DiagramGroup>();
    for (const g of groups) byID.Set(g.ID, g);

    let cursor: string | null | undefined = nextParentID;
    let steps = 0;
    while (cursor && steps < MAX_GROUP_ANCESTRY_DEPTH) {
        if (CanonicalDiagramKey(cursor) === targetKey) return true;
        cursor = byID.Get(cursor)?.ParentGroupID;
        steps++;
    }
    return steps >= MAX_GROUP_ANCESTRY_DEPTH;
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

    public constructor(initialDocument: DiagramDocument, historyLimit: number = DEFAULT_HISTORY_STACK_LIMIT) {
        this.document = NormalizeDiagramDocument(initialDocument);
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

    /** Replaces the document (e.g., from an external controlled input), resetting history by default. */
    public ReplaceDocument(
        nextDocument: DiagramDocument,
        options?: { PreserveHistory?: boolean; RecordInHistory?: boolean; Reason?: string },
    ): void {
        const normalized = NormalizeDiagramDocument(nextDocument);
        const sameDocument = CanonicalDiagramKey(this.document.ID) === CanonicalDiagramKey(nextDocument.ID);
        const preEditSnapshot = this.transactionBase ?? this.document;
        this.transactionBase = null;
        this.transactionDirty = false;
        if (!options?.PreserveHistory) {
            this.history.Clear();
        } else if (options.RecordInHistory && !sameData(preEditSnapshot, normalized)) {
            this.history.Push(preEditSnapshot);
        }
        this.document = normalized;
        if (!sameDocument) {
            this.selection = emptySelection();
        } else {
            this.pruneSelection();
        }
        this.notify(options?.Reason ?? 'replace');
    }

    /** Applies an accepted controlled undo/redo transition while advancing the internal history stacks cleanly. */
    public ApplyControlledHistoryTransition(kind: 'undo' | 'redo', acceptedDocument: DiagramDocument): void {
        const normalized = NormalizeDiagramDocument(acceptedDocument);
        if (this.transactionBase !== null) {
            this.CancelTransaction();
        }
        const sameDocument = CanonicalDiagramKey(this.document.ID) === CanonicalDiagramKey(acceptedDocument.ID);
        if (kind === 'undo') {
            this.history.Undo(this.document);
        } else {
            this.history.Redo(this.document);
        }
        this.document = normalized;
        if (!sameDocument) {
            this.selection = emptySelection();
        } else {
            this.pruneSelection();
        }
        this.notify(kind);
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
        this.selection = {
            NodeIDs: [...(selection.NodeIDs ?? [])],
            EdgeIDs: [...(selection.EdgeIDs ?? [])],
            GroupIDs: [...(selection.GroupIDs ?? [])],
            AnnotationIDs: selection.AnnotationIDs?.slice(),
        };
        this.pruneSelection();
        this.notify('select');
    }

    public ClearSelection(): void {
        this.selection = emptySelection();
        this.notify('clear-selection');
    }

    public SelectAll(): void {
        this.selection = {
            NodeIDs: this.document.Nodes.map((n) => n.ID),
            EdgeIDs: this.document.Edges.map((e) => e.ID),
            GroupIDs: this.document.Groups.map((g) => g.ID),
            AnnotationIDs: this.document.Annotations?.map(a => a.ID),
        };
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
        const key = CanonicalDiagramKey(nodeID);
        this.mutate(
            (doc) => ({
                ...doc,
                Nodes: doc.Nodes.map((n) => (CanonicalDiagramKey(n.ID) === key ? patchElement(n, patch) : n)),
            }),
            'update-node',
        );
    }

    public MoveNodes(positions: ReadonlyMap<string, DiagramPoint>, recordHistory: boolean = true): void {
        const byKey = new DiagramIdMap<DiagramPoint>();
        for (const [id, pt] of positions.entries()) byKey.Set(id, checkedPoint(pt));
        const locked = lockedLayers(this.document);
        const updater = (doc: DiagramDocument): DiagramDocument => ({
            ...doc,
            Nodes: doc.Nodes.map((n) => {
                if (n.Locked || locked.Has(n.LayerID)) return n;
                const nextPos = byKey.Get(n.ID);
                return nextPos ? { ...n, Position: { X: Math.round(nextPos.X), Y: Math.round(nextPos.Y) } } : n;
            }),
        });
        if (recordHistory) {
            this.mutate(updater, 'move-nodes');
        } else {
            const next = updater(this.document);
            checkLockedLayers(this.document, next);
            const changed = next.Nodes.some((n, idx) => {
                const prev = this.document.Nodes[idx];
                return !prev || prev.Position.X !== n.Position.X || prev.Position.Y !== n.Position.Y;
            });
            if (changed && this.transactionBase !== null) {
                this.transactionDirty = true;
            }
            this.document = next;
            this.notify('move-nodes-live');
        }
    }

    /** Updates group positions (and optionally descendant member positions) atomically. */
    public MoveGroups(
        groupPositions: ReadonlyMap<string, DiagramPoint>,
        memberPositions?: ReadonlyMap<string, DiagramPoint>,
        recordHistory: boolean = true,
    ): void {
        const gByKey = new DiagramIdMap<DiagramPoint>();
        for (const [id, pt] of groupPositions.entries()) gByKey.Set(id, checkedPoint(pt));
        const nByKey = new DiagramIdMap<DiagramPoint>();
        if (memberPositions) {
            for (const [id, pt] of memberPositions.entries()) nByKey.Set(id, checkedPoint(pt));
        }
        const locked = lockedLayers(this.document);
        const updater = (doc: DiagramDocument): DiagramDocument => ({
            ...doc,
            Groups: doc.Groups.map((g) => {
                if (g.Locked || locked.Has(g.LayerID)) return g;
                const nextPos = gByKey.Get(g.ID);
                return nextPos ? { ...g, Position: { X: Math.round(nextPos.X), Y: Math.round(nextPos.Y) } } : g;
            }),
            Nodes: nByKey.Size > 0
                ? doc.Nodes.map((n) => {
                    if (n.Locked || locked.Has(n.LayerID)) return n;
                    const nextPos = nByKey.Get(n.ID);
                    return nextPos ? { ...n, Position: { X: Math.round(nextPos.X), Y: Math.round(nextPos.Y) } } : n;
                })
                : doc.Nodes,
        });
        if (recordHistory) {
            this.mutate(updater, 'move-group');
        } else {
            const next = updater(this.document);
            checkLockedLayers(this.document, next);
            const groupChanged = next.Groups.some((g, idx) => {
                const prev = this.document.Groups[idx];
                return !prev || prev.Position.X !== g.Position.X || prev.Position.Y !== g.Position.Y;
            });
            const nodeChanged = next.Nodes.some((n, idx) => {
                const prev = this.document.Nodes[idx];
                return !prev || prev.Position.X !== n.Position.X || prev.Position.Y !== n.Position.Y;
            });
            if ((groupChanged || nodeChanged) && this.transactionBase !== null) {
                this.transactionDirty = true;
            }
            this.document = next;
            this.notify('move-group-live');
        }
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
        const key = CanonicalDiagramKey(edgeID);
        this.mutate(
            (doc) => ({
                ...doc,
                Edges: doc.Edges.map((e) => (CanonicalDiagramKey(e.ID) === key ? patchElement(e, patch) : e)),
            }),
            'update-edge',
        );
    }

    public AddGroup(group: DiagramGroup): DiagramGroup {
        const key = CanonicalDiagramKey(group.ID);
        if (this.document.Groups.some((g) => CanonicalDiagramKey(g.ID) === key)) {
            throw new Error(`Duplicate diagram group ID "${group.ID}".`);
        }
        if (wouldCreateGroupCycle(this.document.Groups, group.ID, group.ParentGroupID)) {
            throw new Error(`Group "${group.ID}" would create a cyclic group hierarchy.`);
        }
        const clone = copyElement(group);
        this.mutate((doc) => ({ ...doc, Groups: [...doc.Groups, clone] }), 'add-group');
        return clone;
    }

    public UpdateGroup(groupID: string, patch: Partial<Omit<DiagramGroup, 'ID'>>): void {
        if ('ParentGroupID' in patch && wouldCreateGroupCycle(this.document.Groups, groupID, patch.ParentGroupID)) {
            throw new Error(`Updating group "${groupID}" would create a cyclic group hierarchy.`);
        }
        const key = CanonicalDiagramKey(groupID);
        this.mutate(
            (doc) => ({
                ...doc,
                Groups: doc.Groups.map((g) => (CanonicalDiagramKey(g.ID) === key ? patchElement(g, patch) : g)),
            }),
            'update-group',
        );
    }

    /** Removes the specified nodes (plus their incident edges), edges, and groups. */
    public RemoveElements(target: Partial<DiagramSelection>): void {
        const removedNodes = new DiagramIdSet(target.NodeIDs ?? []);
        const removedEdges = new DiagramIdSet(target.EdgeIDs ?? []);
        const removedGroups = new DiagramIdSet(target.GroupIDs ?? []);
        const removedNotes = new DiagramIdSet(target.AnnotationIDs);
        if (!(removedNodes.Size || removedEdges.Size || removedGroups.Size || removedNotes.Size)) return;
        for (const e of this.document.Edges) {
            if (removedNodes.Has(e.SourceNodeID) || removedNodes.Has(e.TargetNodeID)) removedEdges.Add(e.ID);
        }
        const removed = new DiagramIdSet([...removedNodes.ToArray(), ...removedEdges.ToArray(),
            ...removedGroups.ToArray(), ...removedNotes.ToArray()]);
        this.mutate(
            (doc) => ({
                ...doc,
                SemanticModel: pruneModel(doc.SemanticModel, removed),
                Annotations: doc.Annotations?.filter(a => !removedNotes.Has(a.ID)).map(a =>
                    a.Anchor && a.Anchor.Kind !== 'canvas' && removed.Has(a.Anchor.ElementID) ? { ...a, Anchor: undefined } : a),
                Nodes: doc.Nodes
                    .filter((n) => !removedNodes.Has(n.ID))
                    .map((n) => (n.GroupID && removedGroups.Has(n.GroupID) ? { ...n, GroupID: null } : n)),
                Edges: doc.Edges.filter(
                    (e) => !removedEdges.Has(e.ID) && !removedNodes.Has(e.SourceNodeID) && !removedNodes.Has(e.TargetNodeID),
                ),
                Groups: doc.Groups
                    .filter((g) => !removedGroups.Has(g.ID))
                    .map((g) => (g.ParentGroupID && removedGroups.Has(g.ParentGroupID) ? { ...g, ParentGroupID: null } : g)),
            }),
            'remove-elements',
        );
    }

    public ApplyAutoLayout(options?: DiagramHierarchicalLayoutOptions): void {
        this.mutate((doc) => layoutPages(doc, options), 'auto-layout');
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
            const locked = lockedLayers(doc);
            const Groups = AutoSizeDiagramGroups(doc).map((group, index) =>
                locked.Has(group.LayerID) ? doc.Groups[index]! : group);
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

        const edges = this.document.Edges.filter((e) => nodeSet.Has(e.SourceNodeID) && nodeSet.Has(e.TargetNodeID));
        // Capture source tie-breaks before paste replaces IDs and rebases z-indices.
        for (const peers of [groups, edges, nodes, notes]) peers?.sort(CompareDiagramOrder);
        this.clipboard = {
            Nodes: CloneDiagramValue(nodes),
            Edges: CloneDiagramValue(edges),
            Groups: CloneDiagramValue(groups),
            Annotations: notes && CloneDiagramValue(notes),
            PasteCount: 0,
        };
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
        const groupIdMap = new DiagramIdMap<string>();
        const nodeIdMap = new DiagramIdMap<string>();
        // Nested node -> port map avoids any delimiter collisions between arbitrary opaque IDs
        const portKeyMap = new Map<string, Map<string, string>>();
        const setMappedPort = (nodeID: string, portID: string, nextPortID: string): void => {
            const nk = CanonicalDiagramKey(nodeID);
            let inner = portKeyMap.get(nk);
            if (!inner) {
                inner = new Map<string, string>();
                portKeyMap.set(nk, inner);
            }
            inner.set(CanonicalDiagramKey(portID), nextPortID);
        };
        const getMappedPort = (nodeID: string, portID: string): string | undefined =>
            portKeyMap.get(CanonicalDiagramKey(nodeID))?.get(CanonicalDiagramKey(portID));

        for (const g of this.clipboard.Groups) groupIdMap.Set(g.ID, CreateDiagramId('group'));
        for (const n of this.clipboard.Nodes) {
            const newNodeID = CreateDiagramId('node');
            nodeIdMap.Set(n.ID, newNodeID);
            if (n.Ports.length > 0) {
                for (const p of n.Ports) {
                    setMappedPort(n.ID, p.ID, `${newNodeID}-${p.Side}-${p.Direction}-${CreateDiagramId('p').slice(-6)}`);
                }
            } else {
                // Remap generated cardinal handles (e.g. "n1-right" -> "<newNodeID>-right")
                const oldEffective = GetEffectiveNodePorts(n);
                const newEffective = GetEffectiveNodePorts({ ID: newNodeID, Ports: [] });
                for (let i = 0; i < oldEffective.length && i < newEffective.length; i++) {
                    setMappedPort(n.ID, oldEffective[i]!.ID, newEffective[i]!.ID);
                }
            }
        }

        const resolveGroupRef = (ref: string | null | undefined, layer?: string): string | null => {
            if (!ref) return null;
            const remapped = groupIdMap.Get(ref);
            if (remapped) return remapped;
            return DiagramIdsEqual(existingGroups.Get(ref)?.LayerID, layer) ? ref : null;
        };

        const newGroups: DiagramGroup[] = this.clipboard.Groups.map((g) => ({
            ...CloneDiagramValue(g),
            ID: groupIdMap.Get(g.ID)!,
            ParentGroupID: resolveGroupRef(g.ParentGroupID, g.LayerID),
            Position: { X: g.Position.X + offset, Y: g.Position.Y + offset },
        }));

        const newNodes: DiagramNode[] = this.clipboard.Nodes.map((n) => ({
            ...CloneDiagramValue(n),
            ID: nodeIdMap.Get(n.ID)!,
            GroupID: resolveGroupRef(n.GroupID, n.LayerID),
            Position: { X: n.Position.X + offset, Y: n.Position.Y + offset },
            Ports: n.Ports.map((p) => ({
                ...p,
                ID: getMappedPort(n.ID, p.ID) ?? CreateDiagramId('port'),
            })),
        }));

        const newEdges: DiagramEdge[] = this.clipboard.Edges.map((e) => {
            const cloned = CloneDiagramValue(e);
            return {
                ...cloned,
                ID: CreateDiagramId('edge'),
                SourceNodeID: nodeIdMap.Get(e.SourceNodeID)!,
                TargetNodeID: nodeIdMap.Get(e.TargetNodeID)!,
                SourcePortID: e.SourcePortID ? (getMappedPort(e.SourceNodeID, e.SourcePortID) ?? e.SourcePortID) : undefined,
                TargetPortID: e.TargetPortID ? (getMappedPort(e.TargetNodeID, e.TargetPortID) ?? e.TargetPortID) : undefined,
                Waypoints: cloned.Waypoints?.map((wp) => ({ X: wp.X + offset, Y: wp.Y + offset })),
            };
        });

        const remap = new DiagramIdMap<string>();
        for (const [from, to] of [...groupIdMap.Entries(), ...nodeIdMap.Entries()]) remap.Set(from, to);
        this.clipboard.Edges.forEach((e, i) => remap.Set(e.ID, newEdges[i]!.ID));
        const notes = CloneDiagramValue(this.clipboard.Annotations ?? []);
        for (const a of notes) remap.Set(a.ID, CreateDiagramId('annotation'));
        for (const a of notes) {
            a.ID = remap.Get(a.ID)!;
            a.Position.X += offset;
            a.Position.Y += offset;
            if (a.Anchor?.Kind === 'canvas') {
                a.Anchor.Point.X += offset;
                a.Anchor.Point.Y += offset;
            } else if (a.Anchor) {
                const mapped = remap.Get(a.Anchor.ElementID);
                if (mapped) a.Anchor.ElementID = mapped;
                else delete a.Anchor;
            }
        }
        const proposedDoc = CloneDiagramValue(this.document);
        if (!preparePastePlacement(proposedDoc, newGroups, newNodes, newEdges, notes, existingGroups)) return null;
        proposedDoc.Groups.push(...newGroups);
        proposedDoc.Nodes.push(...newNodes);
        proposedDoc.Edges.push(...newEdges);
        if (notes.length) (proposedDoc.Annotations ??= []).push(...notes);
        const proposedSelection: DiagramSelection = {
            NodeIDs: newNodes.map((n) => n.ID),
            EdgeIDs: newEdges.map((e) => e.ID),
            GroupIDs: newGroups.map((g) => g.ID),
            AnnotationIDs: notes.map(a => a.ID),
        };
        return { Document: NormalizeDiagramDocument(proposedDoc, false, undefined, this.document), Selection: proposedSelection };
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
        return this.history.PeekUndo();
    }

    /** Returns the document that Redo would restore without mutating state. */
    public PeekRedoDocument(): DiagramDocument | null {
        return this.history.PeekRedo();
    }

    public Undo(): boolean {
        if (this.transactionBase !== null) {
            this.CancelTransaction();
        }
        const prevDocID = this.document.ID;
        const previous = this.history.Undo(this.document);
        if (!previous) return false;
        this.document = previous;
        if (CanonicalDiagramKey(prevDocID) !== CanonicalDiagramKey(previous.ID)) {
            this.selection = emptySelection();
        } else {
            this.pruneSelection();
        }
        this.notify('undo');
        return true;
    }

    public Redo(): boolean {
        if (this.transactionBase !== null) {
            this.CancelTransaction();
        }
        const prevDocID = this.document.ID;
        const restored = this.history.Redo(this.document);
        if (!restored) return false;
        this.document = restored;
        if (CanonicalDiagramKey(prevDocID) !== CanonicalDiagramKey(restored.ID)) {
            this.selection = emptySelection();
        } else {
            this.pruneSelection();
        }
        this.notify('redo');
        return true;
    }

    private mutate(updater: (doc: DiagramDocument) => DiagramDocument, reason: string): void {
        const next = NormalizeDiagramDocument(updater(this.document), false, undefined, this.document);
        checkLockedLayers(this.document, next);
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
        const nodeSet = new DiagramIdSet(this.document.Nodes.map((n) => n.ID));
        const edgeSet = new DiagramIdSet(this.document.Edges.map((e) => e.ID));
        const groupSet = new DiagramIdSet(this.document.Groups.map((g) => g.ID));
        const notes = new DiagramIdSet(this.document.Annotations?.map(a => a.ID));
        this.selection = {
            NodeIDs: this.selection.NodeIDs.filter((id) => nodeSet.Has(id)),
            EdgeIDs: this.selection.EdgeIDs.filter((id) => edgeSet.Has(id)),
            GroupIDs: this.selection.GroupIDs.filter((id) => groupSet.Has(id)),
            AnnotationIDs: this.selection.AnnotationIDs?.filter(id => notes.Has(id)),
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

function pruneModel(source: DiagramSemanticModel | undefined, removed: DiagramIdSet): DiagramSemanticModel | undefined {
    if (!source) return;
    const model = CloneDiagramValue(source);
    const retained = (id: string) => !removed.Has(id);
    function prune(map: Record<string, object | string>): void {
        for (const key of Object.keys(map)) if (removed.Has(key)) delete map[key];
    }
    switch (model.Kind) {
        case 'class':
            prune(model.Classes);
            prune(model.Relationships);
            break;
        case 'er': prune(model.Entities); break;
        case 'flowchart': prune(model.Directions); break;
        case 'sequence':
            model.Participants = model.Participants.filter(retained);
            model.Events = model.Events.filter(event => !('EdgeID' in event && removed.Has(event.EdgeID)) &&
                !('AnnotationID' in event && removed.Has(event.AnnotationID)));
            break;
        case 'state':
            prune(model.States);
            for (const state of Object.values(model.States)) if (removed.Has(state.ParentID)) delete state.ParentID;
            model.Transitions = model.Transitions.filter(retained);
    }
    return model;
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
    const editable = new DiagramIdMap<string>();
    for (const layer of doc.Layers!) {
        if (layer.Visible && !layer.Locked) editable.Set(layer.ID, layer.PageID);
    }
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

function patchElement<T extends DiagramNode | DiagramGroup | DiagramEdge>(item: T, patch: Partial<Omit<T, 'ID'>>): T {
    const next = { ...item, ...patch, ID: item.ID };
    if (patch.PageID && !DiagramIdsEqual(item.PageID, patch.PageID) && !patch.LayerID) delete next.LayerID;
    return copyElement(next);
}

function lockedLayers(doc: DiagramDocument): DiagramIdSet {
    return new DiagramIdSet(doc.Layers?.filter(layer => layer.Locked).map(layer => layer.ID));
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
    const editable = new DiagramIdSet(doc.Layers?.filter(l => !l.Locked && l.Visible).map(l => l.ID));
    for (const p of doc.Pages ?? []) pages.Set(p.ID, { ...doc, Nodes: [], Edges: [], Groups: [] });
    for (const n of doc.Nodes) if (editable.Has(n.LayerID)) pages.Get(n.PageID)!.Nodes.push(n);
    for (const g of doc.Groups) if (editable.Has(g.LayerID)) pages.Get(g.PageID)!.Groups.push(g);
    for (const e of doc.Edges) if (editable.Has(e.LayerID)) pages.Get(e.PageID)!.Edges.push(e);
    const nodes = new DiagramIdMap<DiagramNode>();
    const edges = new DiagramIdMap<DiagramEdge>();
    const groups = new DiagramIdMap<DiagramGroup>();
    for (const page of pages.Values()) {
        const layout = AutoLayoutDiagramDocument(page, options);
        for (const n of layout.Nodes) nodes.Set(n.ID, n);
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
        const { Pages, Layers, Nodes, Edges, Groups, Annotations, ...header } = NormalizeDiagramDocument(doc, true);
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
