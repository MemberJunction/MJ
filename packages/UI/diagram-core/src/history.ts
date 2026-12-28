/**
 * Pure L0 deep-cloning undo/redo history stack and headless `DiagramDocumentStore`
 * for `@memberjunction/diagram-core`.
 *
 * Supports both controlled (host owns document & history) and uncontrolled
 * (store manages document mutations, gesture transactions, undo/redo, selection,
 * and copy/paste with canonical ID remapping) architectures.
 */
import { CanonicalDiagramKey, CreateDiagramId, DiagramIdMap, DiagramIdSet } from './ids.js';
import {
    AlignDiagramNodes,
    AutoLayoutDiagramDocument,
    AutoSizeDiagramGroups,
    DistributeDiagramNodes,
    type DiagramHierarchicalLayoutOptions,
} from './layout.js';
import type {
    DiagramAlignment,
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

interface GlobalWithStructuredClone {
    structuredClone?: <T>(value: T) => T;
}

/**
 * Deeply clones a plain serializable diagram value using native `structuredClone`
 * when available, falling back to JSON round-trip in restricted environments.
 */
export function CloneDiagramValue<T>(value: T): T {
    const cloneFn = (globalThis as GlobalWithStructuredClone).structuredClone;
    if (typeof cloneFn === 'function') {
        return cloneFn(value);
    }
    return JSON.parse(JSON.stringify(value)) as T;
}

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
    PasteCount: number;
}

/** Listener notified when the store's document or selection updates. */
export type DiagramStoreListener = (state: { Document: DiagramDocument; Selection: DiagramSelection; Reason: string }) => void;

function emptySelection(): DiagramSelection {
    return { NodeIDs: [], EdgeIDs: [], GroupIDs: [] };
}

function normalizeDocument(doc: DiagramDocument): DiagramDocument {
    return CloneDiagramValue({
        ...doc,
        Nodes: doc.Nodes ?? [],
        Edges: doc.Edges ?? [],
        Groups: doc.Groups ?? [],
    });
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

    public constructor(initialDocument: DiagramDocument, historyLimit: number = DEFAULT_HISTORY_STACK_LIMIT) {
        this.document = normalizeDocument(initialDocument);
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
        return this.clipboard !== null && (this.clipboard.Nodes.length > 0 || this.clipboard.Groups.length > 0);
    }

    public Subscribe(listener: DiagramStoreListener): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    /** Replaces the document (e.g., from an external controlled input), resetting history by default. */
    public ReplaceDocument(nextDocument: DiagramDocument, options?: { PreserveHistory?: boolean; Reason?: string }): void {
        if (!options?.PreserveHistory) {
            this.history.Clear();
            this.transactionBase = null;
        }
        this.document = normalizeDocument(nextDocument);
        this.pruneSelection();
        this.notify(options?.Reason ?? 'replace');
    }

    /** Starts a multi-step gesture transaction so dragging produces a single undo snapshot. */
    public BeginTransaction(): void {
        if (this.transactionBase === null) {
            this.transactionBase = CloneDiagramValue(this.document);
        }
    }

    /** Commits an open gesture transaction into undo history if any change occurred. */
    public CommitTransaction(reason: string = 'transaction'): void {
        if (this.transactionBase === null) return;
        this.history.Push(this.transactionBase);
        this.transactionBase = null;
        this.notify(reason);
    }

    /** Reverts an open gesture transaction without polluting undo history. */
    public CancelTransaction(): void {
        if (this.transactionBase === null) return;
        this.document = this.transactionBase;
        this.transactionBase = null;
        this.pruneSelection();
        this.notify('cancel-transaction');
    }

    public ResetHistory(): void {
        this.history.Clear();
        this.transactionBase = null;
    }

    public Select(selection: Partial<DiagramSelection>): void {
        this.selection = {
            NodeIDs: [...(selection.NodeIDs ?? [])],
            EdgeIDs: [...(selection.EdgeIDs ?? [])],
            GroupIDs: [...(selection.GroupIDs ?? [])],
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
        };
        this.notify('select-all');
    }

    public AddNode(node: DiagramNode): DiagramNode {
        const key = CanonicalDiagramKey(node.ID);
        if (this.document.Nodes.some((n) => CanonicalDiagramKey(n.ID) === key)) {
            throw new Error(`Duplicate diagram node ID "${node.ID}".`);
        }
        const clone = CloneDiagramValue(node);
        this.mutate((doc) => ({ ...doc, Nodes: [...doc.Nodes, clone] }), 'add-node');
        return clone;
    }

    public UpdateNode(nodeID: string, patch: Partial<Omit<DiagramNode, 'ID'>>): void {
        const key = CanonicalDiagramKey(nodeID);
        this.mutate(
            (doc) => ({
                ...doc,
                Nodes: doc.Nodes.map((n) => (CanonicalDiagramKey(n.ID) === key ? CloneDiagramValue({ ...n, ...patch, ID: n.ID }) : n)),
            }),
            'update-node',
        );
    }

    public MoveNodes(positions: ReadonlyMap<string, DiagramPoint>, recordHistory: boolean = true): void {
        const byKey = new DiagramIdMap<DiagramPoint>();
        for (const [id, pt] of positions.entries()) byKey.Set(id, pt);
        const updater = (doc: DiagramDocument): DiagramDocument => ({
            ...doc,
            Nodes: doc.Nodes.map((n) => {
                if (n.Locked) return n;
                const nextPos = byKey.Get(n.ID);
                return nextPos ? { ...n, Position: { X: Math.round(nextPos.X), Y: Math.round(nextPos.Y) } } : n;
            }),
        });
        if (recordHistory) {
            this.mutate(updater, 'move-nodes');
        } else {
            this.document = updater(this.document);
            this.notify('move-nodes-live');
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
        const clone = CloneDiagramValue(edge);
        this.mutate((doc) => ({ ...doc, Edges: [...doc.Edges, clone] }), 'add-edge');
        return clone;
    }

    public UpdateEdge(edgeID: string, patch: Partial<Omit<DiagramEdge, 'ID'>>): void {
        const key = CanonicalDiagramKey(edgeID);
        this.mutate(
            (doc) => ({
                ...doc,
                Edges: doc.Edges.map((e) => (CanonicalDiagramKey(e.ID) === key ? CloneDiagramValue({ ...e, ...patch, ID: e.ID }) : e)),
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
        const clone = CloneDiagramValue(group);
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
                Groups: doc.Groups.map((g) => (CanonicalDiagramKey(g.ID) === key ? CloneDiagramValue({ ...g, ...patch, ID: g.ID }) : g)),
            }),
            'update-group',
        );
    }

    /** Removes the specified nodes (plus their incident edges), edges, and groups. */
    public RemoveElements(target: Partial<DiagramSelection>): void {
        const removedNodes = new DiagramIdSet(target.NodeIDs ?? []);
        const removedEdges = new DiagramIdSet(target.EdgeIDs ?? []);
        const removedGroups = new DiagramIdSet(target.GroupIDs ?? []);
        if (removedNodes.Size === 0 && removedEdges.Size === 0 && removedGroups.Size === 0) return;

        this.mutate(
            (doc) => ({
                ...doc,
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
        this.pruneSelection();
    }

    public ApplyAutoLayout(options?: DiagramHierarchicalLayoutOptions): void {
        this.mutate((doc) => AutoLayoutDiagramDocument(doc, options), 'auto-layout');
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
        this.mutate((doc) => ({ ...doc, Groups: AutoSizeDiagramGroups(doc) }), 'auto-size-groups');
    }

    /** Copies selected nodes, groups, and internal edges between selected nodes to the clipboard. */
    public CopySelection(): DiagramClipboardPayload | null {
        const nodeSet = new DiagramIdSet(this.selection.NodeIDs);
        const groupSet = new DiagramIdSet(this.selection.GroupIDs);
        const nodes = this.document.Nodes.filter((n) => nodeSet.Has(n.ID));
        const groups = this.document.Groups.filter((g) => groupSet.Has(g.ID));
        if (nodes.length === 0 && groups.length === 0) return null;

        const edges = this.document.Edges.filter((e) => nodeSet.Has(e.SourceNodeID) && nodeSet.Has(e.TargetNodeID));
        this.clipboard = {
            Nodes: CloneDiagramValue(nodes),
            Edges: CloneDiagramValue(edges),
            Groups: CloneDiagramValue(groups),
            PasteCount: 0,
        };
        return CloneDiagramValue(this.clipboard);
    }

    /** Pastes clipboard elements with fresh IDs, remapped ports/edges/groups, and cascade offset. */
    public PasteClipboard(): DiagramSelection {
        if (!this.clipboard) return emptySelection();
        this.clipboard.PasteCount++;
        const offset = this.clipboard.PasteCount * PASTE_CASCADE_OFFSET_PX;

        const groupIdMap = new DiagramIdMap<string>();
        const nodeIdMap = new DiagramIdMap<string>();
        const portIdMap = new DiagramIdMap<string>();

        for (const g of this.clipboard.Groups) groupIdMap.Set(g.ID, CreateDiagramId('group'));
        for (const n of this.clipboard.Nodes) {
            const newNodeID = CreateDiagramId('node');
            nodeIdMap.Set(n.ID, newNodeID);
            for (const p of n.Ports) {
                portIdMap.Set(p.ID, `${newNodeID}-${p.Side}-${p.Direction}-${CreateDiagramId('p').slice(-6)}`);
            }
        }

        const newGroups: DiagramGroup[] = this.clipboard.Groups.map((g) => ({
            ...CloneDiagramValue(g),
            ID: groupIdMap.Get(g.ID)!,
            ParentGroupID: g.ParentGroupID ? (groupIdMap.Get(g.ParentGroupID) ?? g.ParentGroupID) : null,
            Position: { X: g.Position.X + offset, Y: g.Position.Y + offset },
        }));

        const newNodes: DiagramNode[] = this.clipboard.Nodes.map((n) => ({
            ...CloneDiagramValue(n),
            ID: nodeIdMap.Get(n.ID)!,
            GroupID: n.GroupID ? (groupIdMap.Get(n.GroupID) ?? n.GroupID) : null,
            Position: { X: n.Position.X + offset, Y: n.Position.Y + offset },
            Ports: n.Ports.map((p) => ({ ...p, ID: portIdMap.Get(p.ID) ?? CreateDiagramId('port') })),
        }));

        const newEdges: DiagramEdge[] = this.clipboard.Edges.map((e) => ({
            ...CloneDiagramValue(e),
            ID: CreateDiagramId('edge'),
            SourceNodeID: nodeIdMap.Get(e.SourceNodeID)!,
            TargetNodeID: nodeIdMap.Get(e.TargetNodeID)!,
            SourcePortID: e.SourcePortID ? (portIdMap.Get(e.SourcePortID) ?? e.SourcePortID) : undefined,
            TargetPortID: e.TargetPortID ? (portIdMap.Get(e.TargetPortID) ?? e.TargetPortID) : undefined,
        }));

        this.mutate(
            (doc) => ({
                ...doc,
                Groups: [...doc.Groups, ...newGroups],
                Nodes: [...doc.Nodes, ...newNodes],
                Edges: [...doc.Edges, ...newEdges],
            }),
            'paste',
        );

        const nextSel: DiagramSelection = {
            NodeIDs: newNodes.map((n) => n.ID),
            EdgeIDs: newEdges.map((e) => e.ID),
            GroupIDs: newGroups.map((g) => g.ID),
        };
        this.selection = nextSel;
        this.notify('select');
        return nextSel;
    }

    public Undo(): boolean {
        this.transactionBase = null;
        const previous = this.history.Undo(this.document);
        if (!previous) return false;
        this.document = previous;
        this.pruneSelection();
        this.notify('undo');
        return true;
    }

    public Redo(): boolean {
        this.transactionBase = null;
        const restored = this.history.Redo(this.document);
        if (!restored) return false;
        this.document = restored;
        this.pruneSelection();
        this.notify('redo');
        return true;
    }

    private mutate(updater: (doc: DiagramDocument) => DiagramDocument, reason: string): void {
        const next = updater(this.document);
        if (this.transactionBase === null) {
            this.history.Push(this.document);
        }
        this.document = next;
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
        this.selection = {
            NodeIDs: this.selection.NodeIDs.filter((id) => nodeSet.Has(id)),
            EdgeIDs: this.selection.EdgeIDs.filter((id) => edgeSet.Has(id)),
            GroupIDs: this.selection.GroupIDs.filter((id) => groupSet.Has(id)),
        };
    }

    private notify(reason: string): void {
        const snapshot = { Document: this.document, Selection: this.selection, Reason: reason };
        for (const listener of this.listeners) {
            listener(snapshot);
        }
    }
}
