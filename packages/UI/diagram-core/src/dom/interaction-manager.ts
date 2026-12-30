/**
 * Pointer, wheel, drag-and-drop, marquee, port-connect, and keyboard gesture
 * manager for `@memberjunction/diagram-core/dom`.
 *
 * Isolates all interactive DOM event lifecycles from rendering so `Destroy()`
 * and `AbortActiveGesture()` release every listener, pointer capture,
 * `requestAnimationFrame`, and in-progress transaction cleanly.
 */
import { CanonicalDiagramKey, DiagramIdSet, DiagramIdsEqual } from '../ids.js';
import { ComputeAlignmentGuides, SnapPointToGrid } from '../layout.js';
import { EditableDiagramLayers } from '../model-validation.js';
import {
    ComputeDiagramEdgeRoute,
    ComputeDiagramPortPlacements,
    ValidateDiagramConnection,
} from '../routing.js';
import type {
    DiagramDocument,
    DiagramEdgeRouting,
    DiagramGroup,
    DiagramGroupMoveDelta,
    DiagramLayoutDirection,
    DiagramNodeMoveDelta,
    DiagramPoint,
    DiagramRect,
    DiagramSelection,
    DiagramSide,
    DiagramSnapGuide,
    DiagramViewport,
} from '../types.js';
import { ComputeMarqueeSelection, NormalizeRect, ScreenToCanvasPoint, ZoomViewportAtPoint } from '../viewport.js';
import { IsEditableEventTarget } from './dom-helpers.js';

/** Default arrow-key nudge step (px) when Shift is not held. */
const KEYBOARD_NUDGE_SMALL_PX = 4;
/** Wheel zoom multiplier applied per scroll notch. */
const WHEEL_ZOOM_STEP_FACTOR = 1.1;
/** Maximum descendant group hierarchy depth walked during recursive group drag collection. */
const MAX_GROUP_DESCENDANT_DEPTH = 64;

/** Annotation move delta emitted on annotation or mixed-selection drag/nudge commit. */
export interface DiagramAnnotationMoveDelta {
    AnnotationID: string;
    From: DiagramPoint;
    To: DiagramPoint;
}

/** Host callbacks required by `DiagramInteractionManager`. */
export interface DiagramInteractionHost {
    GetDocument: () => DiagramDocument;
    /** Optional active-page visible projection used for hit-testing, marquee, and alignment siblings. */
    GetVisibleDocument?: () => DiagramDocument;
    GetSelection: () => DiagramSelection;
    GetViewport: () => DiagramViewport;
    IsReadOnly: () => boolean;
    IsElementLocked?: (kind: 'node' | 'group' | 'annotation', id: string) => boolean;
    IsPanMode: () => boolean;
    GetGridSize: () => number;
    GetShowGrid: () => boolean;
    GetRoutingStyle: () => DiagramEdgeRouting;
    GetLayoutDirection: () => DiagramLayoutDirection;
    SetViewport: (viewport: DiagramViewport) => void;
    RequestSelect: (next: DiagramSelection) => boolean;
    OnElementActivated: (kind: 'node' | 'edge' | 'group', id: string) => void;
    OnAnnotationActivated?: (annotationID: string) => void;
    OnToggleGroupCollapse?: (groupID: string) => void;
    OnBeginNodeDrag: () => void;
    OnLiveNodeDrag: (positions: Map<string, DiagramPoint>, guides: DiagramSnapGuide[]) => void;
    OnCommitNodeDrag: (moves: DiagramNodeMoveDelta[]) => void;
    OnLiveAnnotationDrag?: (positions: Map<string, DiagramPoint>) => void;
    OnCommitAnnotationDrag?: (moves: DiagramAnnotationMoveDelta[]) => void;
    OnCommitMixedDrag?: (nodeMoves: DiagramNodeMoveDelta[], annotationMoves: DiagramAnnotationMoveDelta[]) => void;
    OnCancelGesture: () => void;
    OnLiveGroupDrag: (groupPositions: Map<string, DiagramPoint>, memberPositions: Map<string, DiagramPoint>) => void;
    OnCommitGroupDrag: (groupMoves: DiagramGroupMoveDelta[], memberMoves: DiagramNodeMoveDelta[]) => void;
    OnConnectPreview: (pathD: string | null) => void;
    OnRequestCreateEdge: (
        sourceNodeID: string,
        sourcePortID: string | undefined,
        sourceSide: DiagramSide,
        targetNodeID: string,
        targetPortID: string | undefined,
        targetSide: DiagramSide,
    ) => void;
    OnRequestDropStencil: (stencilKeyOrKind: string, canvasPoint: DiagramPoint) => void;
    OnKeyboardConnectStateChanged: (sourceNodeID: string | null) => void;
    OnRequestDeleteSelected: () => void;
    OnRequestUndo: () => void;
    OnRequestRedo: () => void;
    OnRequestCopy: () => void;
    OnRequestPaste: () => void;
    OnRequestDuplicate?: () => void;
    OnRequestSelectAll: () => void;
    OnZoomIn: () => void;
    OnZoomOut: () => void;
    OnFitToView: () => void;
    OnMarqueeChanged: (rect: DiagramRect | null) => void;
    Announce: (message: string) => void;
}

type ActiveGesture =
    | { Kind: 'pan'; PointerId: number; StartClient: DiagramPoint; StartViewport: DiagramViewport }
    | {
          Kind: 'drag-nodes';
          PointerId: number;
          AnchorNodeID: string;
          StartCanvas: DiagramPoint;
          InitialPositions: Map<string, DiagramPoint>;
          LatestPositions: Map<string, DiagramPoint>;
          Moved: boolean;
      }
    | {
          Kind: 'drag-group';
          PointerId: number;
          GroupID: string;
          StartCanvas: DiagramPoint;
          GroupInitial: Map<string, DiagramPoint>;
          MemberInitial: Map<string, DiagramPoint>;
          LatestGroupPositions: Map<string, DiagramPoint>;
          LatestMemberPositions: Map<string, DiagramPoint>;
          Moved: boolean;
      }
    | {
          Kind: 'connect';
          PointerId: number;
          SourceNodeID: string;
          SourcePortID: string;
          SourceSide: DiagramSide;
          SourcePoint: DiagramPoint;
      }
    | {
          Kind: 'drag-annotations';
          PointerId: number;
          AnchorAnnotationID: string;
          StartCanvas: DiagramPoint;
          InitialPositions: Map<string, DiagramPoint>;
          LatestPositions: Map<string, DiagramPoint>;
          Moved: boolean;
      }
    | {
          Kind: 'drag-mixed';
          PointerId: number;
          AnchorStart: DiagramPoint;
          StartCanvas: DiagramPoint;
          NodeInitial: Map<string, DiagramPoint>;
          LatestNodePositions: Map<string, DiagramPoint>;
          AnnotationInitial: Map<string, DiagramPoint>;
          LatestAnnotationPositions: Map<string, DiagramPoint>;
          Moved: boolean;
      }
    | { Kind: 'marquee'; PointerId: number; StartScreen: DiagramPoint; CurrentScreen: DiagramPoint };

/**
 * Manages all pointer, drag/drop, wheel, and keyboard interactions on the diagram stage.
 */
export class DiagramInteractionManager {
    private gesture: ActiveGesture | null = null;
    private spacePanning = false;
    private keyboardConnectSourceID: string | null = null;
    private rafId: number | null = null;
    private pendingFrameAction: (() => void) | null = null;
    private destroyed = false;

    private readonly onPointerDownBound = (e: PointerEvent): void => this.handlePointerDown(e);
    private readonly onClickBound = (e: MouseEvent): void => this.handleClick(e);
    private readonly onPointerMoveBound = (e: PointerEvent): void => this.handlePointerMove(e);
    private readonly onPointerUpBound = (e: PointerEvent): void => this.handlePointerUp(e);
    private readonly onPointerCancelBound = (e: PointerEvent): void => this.handlePointerCancel(e);
    private readonly onLostPointerCaptureBound = (e: PointerEvent): void => this.handlePointerCancel(e);
    private readonly onWheelBound = (e: WheelEvent): void => this.handleWheel(e);
    private readonly onDoubleClickBound = (e: MouseEvent): void => this.handleDoubleClick(e);
    private readonly onKeyDownBound = (e: KeyboardEvent): void => this.handleKeyDown(e);
    private readonly onKeyUpBound = (e: KeyboardEvent): void => this.handleKeyUp(e);
    private readonly onDragOverBound = (e: DragEvent): void => this.handleDragOver(e);
    private readonly onDropBound = (e: DragEvent): void => this.handleDrop(e);

    public constructor(
        private readonly stage: HTMLElement,
        private readonly root: HTMLElement,
        private readonly host: DiagramInteractionHost,
    ) {
        this.stage.addEventListener('pointerdown', this.onPointerDownBound);
        this.stage.addEventListener('click', this.onClickBound);
        this.stage.addEventListener('lostpointercapture', this.onLostPointerCaptureBound);
        this.stage.addEventListener('wheel', this.onWheelBound, { passive: false });
        this.stage.addEventListener('dblclick', this.onDoubleClickBound);
        this.stage.addEventListener('dragover', this.onDragOverBound);
        this.stage.addEventListener('drop', this.onDropBound);
        this.root.addEventListener('keydown', this.onKeyDownBound);
        this.root.addEventListener('keyup', this.onKeyUpBound);

        const win = this.stage.ownerDocument.defaultView;
        win?.addEventListener('pointermove', this.onPointerMoveBound);
        win?.addEventListener('pointerup', this.onPointerUpBound);
        win?.addEventListener('pointercancel', this.onPointerCancelBound);
    }

    public get KeyboardConnectSourceID(): string | null {
        return this.keyboardConnectSourceID;
    }

    public get HasActiveGesture(): boolean {
        return this.gesture !== null;
    }

    /**
     * Immediately aborts any in-progress pointer gesture, pending frame callback,
     * preview overlay, or keyboard-connect session, rolling back uncommitted
     * transactions when `emitCancel` is true.
     */
    public AbortActiveGesture(emitCancel: boolean = true): void {
        this.cancelScheduledFrame();
        const hadGesture = this.gesture !== null;
        const hadDrag =
            this.gesture?.Kind === 'drag-nodes' ||
            this.gesture?.Kind === 'drag-group' ||
            this.gesture?.Kind === 'drag-annotations' ||
            this.gesture?.Kind === 'drag-mixed';
        const hadConnect = this.gesture?.Kind === 'connect';
        const hadMarquee = this.gesture?.Kind === 'marquee';

        this.releaseActivePointer();
        this.gesture = null;
        this.stage.classList.remove('mj-diagram-stage--panning', 'mj-diagram-stage--connecting');
        if (this.spacePanning) {
            this.spacePanning = false;
            if (!this.host.IsPanMode()) {
                this.stage.classList.remove('mj-diagram-stage--pan');
            }
        }
        if (this.keyboardConnectSourceID !== null) {
            this.setKeyboardConnectSource(null);
        }
        if (hadConnect) {
            this.host.OnConnectPreview(null);
        }
        if (hadMarquee) {
            this.host.OnMarqueeChanged(null);
        }
        if (emitCancel && (hadDrag || hadGesture)) {
            this.host.OnCancelGesture();
        }
    }

    public Destroy(): void {
        if (this.destroyed) return;
        this.AbortActiveGesture(true);
        this.destroyed = true;

        this.stage.removeEventListener('pointerdown', this.onPointerDownBound);
        this.stage.removeEventListener('click', this.onClickBound);
        this.stage.removeEventListener('lostpointercapture', this.onLostPointerCaptureBound);
        this.stage.removeEventListener('wheel', this.onWheelBound);
        this.stage.removeEventListener('dblclick', this.onDoubleClickBound);
        this.stage.removeEventListener('dragover', this.onDragOverBound);
        this.stage.removeEventListener('drop', this.onDropBound);
        this.root.removeEventListener('keydown', this.onKeyDownBound);
        this.root.removeEventListener('keyup', this.onKeyUpBound);

        const win = this.stage.ownerDocument.defaultView;
        win?.removeEventListener('pointermove', this.onPointerMoveBound);
        win?.removeEventListener('pointerup', this.onPointerUpBound);
        win?.removeEventListener('pointercancel', this.onPointerCancelBound);
    }

    private stageLocalPoint(clientX: number, clientY: number): DiagramPoint {
        const rect = this.stage.getBoundingClientRect();
        return { X: clientX - rect.left, Y: clientY - rect.top };
    }

    private handlePointerDown(event: PointerEvent): void {
        if (this.destroyed || event.button !== 0 || this.gesture !== null) return;
        const target = event.target as HTMLElement | null;
        if (!target) return;
        if (IsEditableEventTarget(target)) return;
        if (target.closest('.mj-diagram-toolbar, .mj-diagram-minimap, .mj-diagram-palette, .mj-diagram-statusbar')) {
            return;
        }
        const collapseBtn = target.closest<HTMLElement>('[data-group-collapse]');
        if (collapseBtn?.dataset['groupCollapse']) {
            event.stopPropagation();
            return;
        }

        const nativeInteractive = target.closest('button, a');
        if (
            nativeInteractive &&
            !nativeInteractive.classList.contains('mj-diagram-node') &&
            !nativeInteractive.classList.contains('mj-diagram-port') &&
            !nativeInteractive.classList.contains('mj-diagram-annotation')
        ) {
            return;
        }

        if (this.host.IsPanMode() || this.spacePanning) {
            this.startPan(event);
            return;
        }

        const portEl = target.closest<HTMLElement>('[data-port-id]');
        if (portEl && !this.host.IsReadOnly()) {
            this.startPortConnect(event, portEl);
            return;
        }

        const edgeEl = target.closest<HTMLElement | SVGElement>('[data-edge-id]');
        if (edgeEl) {
            const edgeID = edgeEl.getAttribute('data-edge-id');
            if (edgeID) this.selectSingleOrToggle('edge', edgeID, event.shiftKey);
            return;
        }

        const annotationEl = target.closest<HTMLElement>('.mj-diagram-annotation[data-annotation-id]');
        if (annotationEl) {
            this.handleAnnotationPointerDown(event, annotationEl);
            return;
        }

        const nodeEl = target.closest<HTMLElement>('.mj-diagram-node[data-node-id]');
        if (nodeEl) {
            this.handleNodePointerDown(event, nodeEl);
            return;
        }

        const groupHandle = target.closest<HTMLElement>('[data-group-drag-handle]');
        if (groupHandle) {
            this.handleGroupPointerDown(event, groupHandle);
            return;
        }

        this.startMarquee(event);
    }

    private handleClick(event: MouseEvent): void {
        if (this.destroyed) return;
        const target = event.target as HTMLElement | null;
        const collapseBtn = target?.closest<HTMLElement>('[data-group-collapse]');
        const groupID = collapseBtn?.dataset['groupCollapse'];
        if (!groupID) return;
        event.stopPropagation();
        if (this.host.IsReadOnly()) return;
        const hadFocus = this.stage.ownerDocument.activeElement === collapseBtn;
        this.host.OnToggleGroupCollapse?.(groupID);
        if (hadFocus && !this.destroyed) {
            const refreshed = Array.from(this.stage.querySelectorAll<HTMLElement>('[data-group-collapse]')).find(
                (el) => CanonicalDiagramKey(el.dataset['groupCollapse'] ?? '') === CanonicalDiagramKey(groupID),
            );
            refreshed?.focus();
        }
    }

    private startPan(event: PointerEvent): void {
        event.preventDefault();
        this.stage.classList.add('mj-diagram-stage--panning');
        this.capturePointer(event.pointerId);
        this.gesture = {
            Kind: 'pan',
            PointerId: event.pointerId,
            StartClient: { X: event.clientX, Y: event.clientY },
            StartViewport: { ...this.host.GetViewport() },
        };
    }

    private startPortConnect(event: PointerEvent, portEl: HTMLElement): void {
        event.preventDefault();
        event.stopPropagation();
        const nodeID = portEl.dataset['nodeId'];
        const portID = portEl.dataset['portId'];
        if (!nodeID || !portID) return;

        const doc = this.getActiveDoc();
        const node = doc.Nodes.find((n) => CanonicalDiagramKey(n.ID) === CanonicalDiagramKey(nodeID));
        if (!node || this.isLocked('node', node.ID) || node.Locked) return;

        const placements = ComputeDiagramPortPlacements(node, undefined, this.host.GetLayoutDirection());
        const matched = placements.find((p) => CanonicalDiagramKey(p.Port.ID) === CanonicalDiagramKey(portID));
        if (matched) {
            if (matched.Port.Disabled || matched.Port.Direction === 'input') return;
            if (matched.Port.Multiple === false) {
                const srcKey = CanonicalDiagramKey(node.ID);
                const pKey = CanonicalDiagramKey(matched.Port.ID);
                const used = doc.Edges.some(
                    (e) => CanonicalDiagramKey(e.SourceNodeID) === srcKey && e.SourcePortID && CanonicalDiagramKey(e.SourcePortID) === pKey,
                );
                if (used) return;
            }
        }

        const side: DiagramSide = matched?.Side ?? (portEl.dataset['portSide'] as DiagramSide | undefined) ?? 'right';
        const srcPt: DiagramPoint = matched?.Point ?? {
            X: node.Position.X + node.Size.Width / 2,
            Y: node.Position.Y + node.Size.Height / 2,
        };

        this.stage.classList.add('mj-diagram-stage--connecting');
        this.capturePointer(event.pointerId);
        this.gesture = {
            Kind: 'connect',
            PointerId: event.pointerId,
            SourceNodeID: node.ID,
            SourcePortID: matched ? matched.Port.ID : portID,
            SourceSide: side,
            SourcePoint: srcPt,
        };
    }

    private handleNodePointerDown(event: PointerEvent, nodeEl: HTMLElement): void {
        const nodeID = nodeEl.dataset['nodeId'];
        if (!nodeID) return;

        if (this.keyboardConnectSourceID && !this.host.IsReadOnly()) {
            this.completeKeyboardConnect(nodeID);
            return;
        }

        const docBefore = this.host.GetDocument();
        const currentSel = this.host.GetSelection();
        const selectedSet = new DiagramIdSet(currentSel.NodeIDs);
        if (!selectedSet.Has(nodeID) || event.shiftKey) {
            const accepted = this.selectSingleOrToggle('node', nodeID, event.shiftKey);
            if (!accepted) return;
        }
        if (this.host.GetDocument() !== docBefore) return;

        if (this.host.IsReadOnly()) return;
        const activeSel = new DiagramIdSet(this.host.GetSelection().NodeIDs);
        if (!activeSel.Has(nodeID)) return;
        this.startElementDrag(event, 'node', nodeID);
    }

    private handleAnnotationPointerDown(event: PointerEvent, annotationEl: HTMLElement): void {
        const annotationID = annotationEl.dataset['annotationId'];
        if (!annotationID) return;
        const docBefore = this.host.GetDocument();
        const currentSel = this.host.GetSelection();
        const selectedSet = new DiagramIdSet(currentSel.AnnotationIDs ?? []);
        if (!selectedSet.Has(annotationID) || event.shiftKey) {
            const accepted = this.selectSingleOrToggle('annotation', annotationID, event.shiftKey);
            if (!accepted) return;
        }
        if (this.host.GetDocument() !== docBefore || this.host.IsReadOnly()) return;
        const activeSel = new DiagramIdSet(this.host.GetSelection().AnnotationIDs ?? []);
        if (!activeSel.Has(annotationID)) return;
        this.startElementDrag(event, 'annotation', annotationID);
    }

    private collectSelectedDraggableElements(): {
        NodeInitial: Map<string, DiagramPoint>;
        AnnotationInitial: Map<string, DiagramPoint>;
    } {
        const sel = this.host.GetSelection();
        const selectedNodes = new DiagramIdSet(sel.NodeIDs);
        const selectedAnns = new DiagramIdSet(sel.AnnotationIDs ?? []);
        const activeDoc = this.getActiveDoc();

        const nodeInitial = new Map<string, DiagramPoint>();
        for (const node of activeDoc.Nodes) {
            if (selectedNodes.Has(node.ID) && !node.Locked && !this.isLocked('node', node.ID)) {
                nodeInitial.set(node.ID, { ...node.Position });
            }
        }
        const annotationInitial = new Map<string, DiagramPoint>();
        for (const ann of activeDoc.Annotations ?? []) {
            if (selectedAnns.Has(ann.ID) && !ann.Locked && !this.isLocked('annotation', ann.ID)) {
                annotationInitial.set(ann.ID, { ...ann.Position });
            }
        }
        return { NodeInitial: nodeInitial, AnnotationInitial: annotationInitial };
    }

    private startElementDrag(event: PointerEvent, anchorKind: 'node' | 'annotation', anchorID: string): void {
        const { NodeInitial, AnnotationInitial } = this.collectSelectedDraggableElements();
        if (NodeInitial.size === 0 && AnnotationInitial.size === 0) return;

        const startCanvas = ScreenToCanvasPoint(this.stageLocalPoint(event.clientX, event.clientY), this.host.GetViewport());
        this.host.OnBeginNodeDrag();
        this.capturePointer(event.pointerId);

        if (NodeInitial.size > 0 && AnnotationInitial.size > 0) {
            const anchorStart =
                anchorKind === 'node'
                    ? (NodeInitial.get(anchorID) ?? [...NodeInitial.values()][0]!)
                    : (AnnotationInitial.get(anchorID) ?? [...AnnotationInitial.values()][0]!);
            this.gesture = {
                Kind: 'drag-mixed',
                PointerId: event.pointerId,
                AnchorStart: anchorStart,
                StartCanvas: startCanvas,
                NodeInitial,
                LatestNodePositions: new Map(NodeInitial),
                AnnotationInitial,
                LatestAnnotationPositions: new Map(AnnotationInitial),
                Moved: false,
            };
            return;
        }
        if (NodeInitial.size > 0) {
            this.gesture = {
                Kind: 'drag-nodes',
                PointerId: event.pointerId,
                AnchorNodeID: anchorID,
                StartCanvas: startCanvas,
                InitialPositions: NodeInitial,
                LatestPositions: new Map(NodeInitial),
                Moved: false,
            };
            return;
        }
        this.gesture = {
            Kind: 'drag-annotations',
            PointerId: event.pointerId,
            AnchorAnnotationID: anchorID,
            StartCanvas: startCanvas,
            InitialPositions: AnnotationInitial,
            LatestPositions: new Map(AnnotationInitial),
            Moved: false,
        };
    }

    private handleGroupPointerDown(event: PointerEvent, handleEl: HTMLElement): void {
        const groupID = handleEl.dataset['groupDragHandle'];
        if (!groupID) return;
        const docBefore = this.host.GetDocument();
        const accepted = this.selectSingleOrToggle('group', groupID, event.shiftKey);
        if (!accepted || this.host.GetDocument() !== docBefore) return;
        if (this.host.IsReadOnly()) return;
        const activeGroupSel = new DiagramIdSet(this.host.GetSelection().GroupIDs);
        if (!activeGroupSel.Has(groupID)) return;

        const visibleDoc = this.getActiveDoc();
        const rootKey = CanonicalDiagramKey(groupID);
        const rootGroup = visibleDoc.Groups.find((g) => CanonicalDiagramKey(g.ID) === rootKey);
        if (!rootGroup || rootGroup.Locked || this.isLocked('group', rootGroup.ID)) return;

        const { GroupInitial: groupInitial, MemberInitial: memberInitial } = this.collectDraggableGroupDescendants(rootGroup);

        const startCanvas = ScreenToCanvasPoint(this.stageLocalPoint(event.clientX, event.clientY), this.host.GetViewport());
        this.host.OnBeginNodeDrag();
        this.capturePointer(event.pointerId);
        this.gesture = {
            Kind: 'drag-group',
            PointerId: event.pointerId,
            GroupID: rootGroup.ID,
            StartCanvas: startCanvas,
            GroupInitial: groupInitial,
            MemberInitial: memberInitial,
            LatestGroupPositions: new Map(groupInitial),
            LatestMemberPositions: new Map(memberInitial),
            Moved: false,
        };
    }

    private collectDraggableGroupDescendants(rootGroup: DiagramGroup): {
        GroupInitial: Map<string, DiagramPoint>;
        MemberInitial: Map<string, DiagramPoint>;
    } {
        const fullDoc = this.host.GetDocument();
        const hasLayers = (fullDoc.Layers?.length ?? 0) > 0;
        const editableLayers = hasLayers ? EditableDiagramLayers(fullDoc) : null;
        const onRootPageAndEditable = (item: { PageID?: string; LayerID?: string }): boolean => {
            if (rootGroup.PageID && item.PageID && !DiagramIdsEqual(item.PageID, rootGroup.PageID)) return false;
            if (editableLayers && item.LayerID && !editableLayers.Has(item.LayerID)) return false;
            return true;
        };

        const visitedGroups = new DiagramIdSet([rootGroup.ID]);
        const groupInitial = new Map<string, DiagramPoint>([[rootGroup.ID, { ...rootGroup.Position }]]);
        let frontier: string[] = [rootGroup.ID];
        let depth = 0;
        while (frontier.length > 0 && depth < MAX_GROUP_DESCENDANT_DEPTH) {
            const nextFrontier: string[] = [];
            for (const g of fullDoc.Groups) {
                if (g.Locked || this.isLocked('group', g.ID) || visitedGroups.Has(g.ID) || !onRootPageAndEditable(g)) continue;
                if (g.ParentGroupID && frontier.some((fid) => CanonicalDiagramKey(fid) === CanonicalDiagramKey(g.ParentGroupID!))) {
                    visitedGroups.Add(g.ID);
                    groupInitial.set(g.ID, { ...g.Position });
                    nextFrontier.push(g.ID);
                }
            }
            frontier = nextFrontier;
            depth++;
        }

        const memberInitial = new Map<string, DiagramPoint>();
        for (const node of fullDoc.Nodes) {
            if (
                node.GroupID &&
                visitedGroups.Has(node.GroupID) &&
                !node.Locked &&
                !this.isLocked('node', node.ID) &&
                onRootPageAndEditable(node)
            ) {
                memberInitial.set(node.ID, { ...node.Position });
            }
        }
        return { GroupInitial: groupInitial, MemberInitial: memberInitial };
    }

    private startMarquee(event: PointerEvent): void {
        const docBefore = this.host.GetDocument();
        if (!event.shiftKey) {
            const accepted = this.host.RequestSelect({ NodeIDs: [], EdgeIDs: [], GroupIDs: [] });
            if (!accepted || this.host.GetDocument() !== docBefore) return;
        }
        const pt = this.stageLocalPoint(event.clientX, event.clientY);
        this.capturePointer(event.pointerId);
        this.gesture = { Kind: 'marquee', PointerId: event.pointerId, StartScreen: pt, CurrentScreen: pt };
    }

    private handlePointerMove(event: PointerEvent): void {
        if (this.destroyed || !this.gesture || event.pointerId !== this.gesture.PointerId) return;
        const g = this.gesture;
        const clientX = event.clientX;
        const clientY = event.clientY;

        if (g.Kind === 'pan') {
            this.scheduleFrame(() => this.updatePan(g, clientX, clientY));
            return;
        }
        if (g.Kind === 'drag-nodes') {
            this.scheduleFrame(() => this.updateNodeDrag(g, clientX, clientY));
            return;
        }
        if (g.Kind === 'drag-group') {
            this.scheduleFrame(() => this.updateGroupDrag(g, clientX, clientY));
            return;
        }
        if (g.Kind === 'drag-annotations') {
            this.scheduleFrame(() => this.updateAnnotationDrag(g, clientX, clientY));
            return;
        }
        if (g.Kind === 'drag-mixed') {
            this.scheduleFrame(() => this.updateMixedDrag(g, clientX, clientY));
            return;
        }
        if (g.Kind === 'connect') {
            this.scheduleFrame(() => this.updateConnectPreview(g, clientX, clientY));
            return;
        }
        if (g.Kind === 'marquee') {
            this.updateMarquee(g, clientX, clientY);
        }
    }

    private updatePan(gesture: Extract<ActiveGesture, { Kind: 'pan' }>, clientX: number, clientY: number): void {
        if (this.gesture !== gesture) return;
        const dx = clientX - gesture.StartClient.X;
        const dy = clientY - gesture.StartClient.Y;
        this.host.SetViewport({
            X: gesture.StartViewport.X + dx,
            Y: gesture.StartViewport.Y + dy,
            Scale: gesture.StartViewport.Scale,
        });
    }

    private updateMarquee(gesture: Extract<ActiveGesture, { Kind: 'marquee' }>, clientX: number, clientY: number): void {
        if (this.gesture !== gesture) return;
        gesture.CurrentScreen = this.stageLocalPoint(clientX, clientY);
        this.host.OnMarqueeChanged(
            NormalizeRect({
                X: gesture.StartScreen.X,
                Y: gesture.StartScreen.Y,
                Width: gesture.CurrentScreen.X - gesture.StartScreen.X,
                Height: gesture.CurrentScreen.Y - gesture.StartScreen.Y,
            }),
        );
    }

    private updateNodeDrag(gesture: Extract<ActiveGesture, { Kind: 'drag-nodes' }>, clientX: number, clientY: number): void {
        if (this.gesture !== gesture) return;
        const curCanvas = ScreenToCanvasPoint(this.stageLocalPoint(clientX, clientY), this.host.GetViewport());
        const dx = curCanvas.X - gesture.StartCanvas.X;
        const dy = curCanvas.Y - gesture.StartCanvas.Y;
        if (!gesture.Moved && Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
        gesture.Moved = true;

        const gridSize = this.host.GetShowGrid() ? this.host.GetGridSize() : 0;
        const nextPositions = new Map<string, DiagramPoint>();
        let guides: DiagramSnapGuide[] = [];

        if (gesture.InitialPositions.size === 1) {
            const [nodeID, startPos] = [...gesture.InitialPositions.entries()][0]!;
            const doc = this.getActiveDoc();
            const node = doc.Nodes.find((n) => CanonicalDiagramKey(n.ID) === CanonicalDiagramKey(nodeID));
            const rawPt = SnapPointToGrid({ X: startPos.X + dx, Y: startPos.Y + dy }, gridSize);
            if (node) {
                const siblings: DiagramRect[] = doc.Nodes
                    .filter((n) => CanonicalDiagramKey(n.ID) !== CanonicalDiagramKey(nodeID))
                    .map((n) => ({ X: n.Position.X, Y: n.Position.Y, Width: n.Size.Width, Height: n.Size.Height }));
                const snap = ComputeAlignmentGuides(
                    { X: rawPt.X, Y: rawPt.Y, Width: node.Size.Width, Height: node.Size.Height },
                    siblings,
                );
                nextPositions.set(nodeID, snap.Position);
                guides = snap.Guides;
            } else {
                nextPositions.set(nodeID, rawPt);
            }
        } else {
            // Compute ONE snapped translation from the anchor node and apply uniformly to preserve relative geometry
            const anchorStart = gesture.InitialPositions.get(gesture.AnchorNodeID) ?? [...gesture.InitialPositions.values()][0]!;
            const snappedAnchor = SnapPointToGrid({ X: anchorStart.X + dx, Y: anchorStart.Y + dy }, gridSize);
            const uniformDx = snappedAnchor.X - anchorStart.X;
            const uniformDy = snappedAnchor.Y - anchorStart.Y;
            for (const [nodeID, startPos] of gesture.InitialPositions.entries()) {
                nextPositions.set(nodeID, { X: startPos.X + uniformDx, Y: startPos.Y + uniformDy });
            }
        }

        gesture.LatestPositions = nextPositions;
        this.host.OnLiveNodeDrag(nextPositions, guides);
    }

    private updateGroupDrag(gesture: Extract<ActiveGesture, { Kind: 'drag-group' }>, clientX: number, clientY: number): void {
        if (this.gesture !== gesture) return;
        const curCanvas = ScreenToCanvasPoint(this.stageLocalPoint(clientX, clientY), this.host.GetViewport());
        const dx = curCanvas.X - gesture.StartCanvas.X;
        const dy = curCanvas.Y - gesture.StartCanvas.Y;
        if (!gesture.Moved && Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
        gesture.Moved = true;

        const gridSize = this.host.GetShowGrid() ? this.host.GetGridSize() : 0;
        const rootInitial = gesture.GroupInitial.get(gesture.GroupID)!;
        const nextRoot = SnapPointToGrid({ X: rootInitial.X + dx, Y: rootInitial.Y + dy }, gridSize);
        const snappedDx = nextRoot.X - rootInitial.X;
        const snappedDy = nextRoot.Y - rootInitial.Y;

        const nextGroups = new Map<string, DiagramPoint>();
        for (const [id, startPos] of gesture.GroupInitial.entries()) {
            nextGroups.set(id, { X: startPos.X + snappedDx, Y: startPos.Y + snappedDy });
        }
        const nextMembers = new Map<string, DiagramPoint>();
        for (const [id, startPos] of gesture.MemberInitial.entries()) {
            nextMembers.set(id, { X: startPos.X + snappedDx, Y: startPos.Y + snappedDy });
        }
        gesture.LatestGroupPositions = nextGroups;
        gesture.LatestMemberPositions = nextMembers;
        this.host.OnLiveGroupDrag(nextGroups, nextMembers);
    }

    private updateAnnotationDrag(
        gesture: Extract<ActiveGesture, { Kind: 'drag-annotations' }>,
        clientX: number,
        clientY: number,
    ): void {
        if (this.gesture !== gesture) return;
        const curCanvas = ScreenToCanvasPoint(this.stageLocalPoint(clientX, clientY), this.host.GetViewport());
        const dx = curCanvas.X - gesture.StartCanvas.X;
        const dy = curCanvas.Y - gesture.StartCanvas.Y;
        if (!gesture.Moved && Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
        gesture.Moved = true;

        const gridSize = this.host.GetShowGrid() ? this.host.GetGridSize() : 0;
        const anchorStart = gesture.InitialPositions.get(gesture.AnchorAnnotationID) ?? [...gesture.InitialPositions.values()][0]!;
        const snappedAnchor = SnapPointToGrid({ X: anchorStart.X + dx, Y: anchorStart.Y + dy }, gridSize);
        const uniformDx = snappedAnchor.X - anchorStart.X;
        const uniformDy = snappedAnchor.Y - anchorStart.Y;
        const nextPositions = new Map<string, DiagramPoint>();
        for (const [id, startPos] of gesture.InitialPositions.entries()) {
            nextPositions.set(id, { X: startPos.X + uniformDx, Y: startPos.Y + uniformDy });
        }
        gesture.LatestPositions = nextPositions;
        this.host.OnLiveAnnotationDrag?.(nextPositions);
    }

    private updateMixedDrag(
        gesture: Extract<ActiveGesture, { Kind: 'drag-mixed' }>,
        clientX: number,
        clientY: number,
    ): void {
        if (this.gesture !== gesture) return;
        const curCanvas = ScreenToCanvasPoint(this.stageLocalPoint(clientX, clientY), this.host.GetViewport());
        const dx = curCanvas.X - gesture.StartCanvas.X;
        const dy = curCanvas.Y - gesture.StartCanvas.Y;
        if (!gesture.Moved && Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
        gesture.Moved = true;

        const gridSize = this.host.GetShowGrid() ? this.host.GetGridSize() : 0;
        const snappedAnchor = SnapPointToGrid(
            { X: gesture.AnchorStart.X + dx, Y: gesture.AnchorStart.Y + dy },
            gridSize,
        );
        const uniformDx = snappedAnchor.X - gesture.AnchorStart.X;
        const uniformDy = snappedAnchor.Y - gesture.AnchorStart.Y;

        const nextNodes = new Map<string, DiagramPoint>();
        for (const [id, startPos] of gesture.NodeInitial.entries()) {
            nextNodes.set(id, { X: startPos.X + uniformDx, Y: startPos.Y + uniformDy });
        }
        const nextAnnotations = new Map<string, DiagramPoint>();
        for (const [id, startPos] of gesture.AnnotationInitial.entries()) {
            nextAnnotations.set(id, { X: startPos.X + uniformDx, Y: startPos.Y + uniformDy });
        }
        gesture.LatestNodePositions = nextNodes;
        gesture.LatestAnnotationPositions = nextAnnotations;
        // Live node drag re-renders from the store; apply live annotation styles afterward so annotations stay in sync
        this.host.OnLiveNodeDrag(nextNodes, []);
        this.host.OnLiveAnnotationDrag?.(nextAnnotations);
    }

    private updateConnectPreview(gesture: Extract<ActiveGesture, { Kind: 'connect' }>, clientX: number, clientY: number): void {
        if (this.gesture !== gesture) return;
        const targetCanvas = ScreenToCanvasPoint(this.stageLocalPoint(clientX, clientY), this.host.GetViewport());
        const route = ComputeDiagramEdgeRoute({
            Source: gesture.SourcePoint,
            SourceSide: gesture.SourceSide,
            Target: targetCanvas,
            TargetSide: 'auto',
            Obstacles: [],
            Routing: this.host.GetRoutingStyle(),
        });
        this.host.OnConnectPreview(route.PathD);
    }

    private handlePointerCancel(event: PointerEvent): void {
        if (this.destroyed || !this.gesture || event.pointerId !== this.gesture.PointerId) return;
        this.AbortActiveGesture(true);
    }

    private handlePointerUp(event: PointerEvent): void {
        if (this.destroyed || !this.gesture || event.pointerId !== this.gesture.PointerId) return;
        this.cancelScheduledFrame();
        const finished = this.gesture;

        // Flush final release coordinates synchronously before clearing gesture state
        if (finished.Kind === 'pan') {
            this.updatePan(finished, event.clientX, event.clientY);
        } else if (finished.Kind === 'drag-nodes') {
            this.updateNodeDrag(finished, event.clientX, event.clientY);
        } else if (finished.Kind === 'drag-group') {
            this.updateGroupDrag(finished, event.clientX, event.clientY);
        } else if (finished.Kind === 'drag-annotations') {
            this.updateAnnotationDrag(finished, event.clientX, event.clientY);
        } else if (finished.Kind === 'drag-mixed') {
            this.updateMixedDrag(finished, event.clientX, event.clientY);
        } else if (finished.Kind === 'marquee') {
            this.updateMarquee(finished, event.clientX, event.clientY);
        }

        this.gesture = null;
        this.releasePointer(event.pointerId);
        this.stage.classList.remove('mj-diagram-stage--panning', 'mj-diagram-stage--connecting');

        if (finished.Kind === 'drag-nodes') {
            if (finished.Moved) {
                const moves: DiagramNodeMoveDelta[] = [];
                for (const [nodeID, from] of finished.InitialPositions.entries()) {
                    const to = finished.LatestPositions.get(nodeID) ?? from;
                    if (from.X !== to.X || from.Y !== to.Y) moves.push({ NodeID: nodeID, From: from, To: to });
                }
                if (moves.length > 0) this.host.OnCommitNodeDrag(moves);
                else this.host.OnCancelGesture();
            } else {
                this.host.OnCancelGesture();
            }
        } else if (finished.Kind === 'drag-group') {
            if (finished.Moved) {
                const groupMoves: DiagramGroupMoveDelta[] = [];
                for (const [groupID, from] of finished.GroupInitial.entries()) {
                    const to = finished.LatestGroupPositions.get(groupID) ?? from;
                    if (from.X !== to.X || from.Y !== to.Y) groupMoves.push({ GroupID: groupID, From: from, To: to });
                }
                const memberMoves: DiagramNodeMoveDelta[] = [];
                for (const [nodeID, from] of finished.MemberInitial.entries()) {
                    const to = finished.LatestMemberPositions.get(nodeID) ?? from;
                    if (from.X !== to.X || from.Y !== to.Y) memberMoves.push({ NodeID: nodeID, From: from, To: to });
                }
                if (groupMoves.length > 0 || memberMoves.length > 0) {
                    this.host.OnCommitGroupDrag(groupMoves, memberMoves);
                } else {
                    this.host.OnCancelGesture();
                }
            } else {
                this.host.OnCancelGesture();
            }
        } else if (finished.Kind === 'drag-annotations') {
            if (finished.Moved) {
                const moves: DiagramAnnotationMoveDelta[] = [];
                for (const [annotationID, from] of finished.InitialPositions.entries()) {
                    const to = finished.LatestPositions.get(annotationID) ?? from;
                    if (from.X !== to.X || from.Y !== to.Y) moves.push({ AnnotationID: annotationID, From: from, To: to });
                }
                if (moves.length > 0) this.host.OnCommitAnnotationDrag?.(moves);
                else this.host.OnCancelGesture();
            } else {
                this.host.OnCancelGesture();
            }
        } else if (finished.Kind === 'drag-mixed') {
            this.commitMixedDragGesture(finished);
        } else if (finished.Kind === 'connect') {
            this.host.OnConnectPreview(null);
            this.finishPointerConnect(finished, event);
        } else if (finished.Kind === 'marquee') {
            this.finishMarquee(finished);
        }
    }

    private commitMixedDragGesture(gesture: Extract<ActiveGesture, { Kind: 'drag-mixed' }>): void {
        if (!gesture.Moved) {
            this.host.OnCancelGesture();
            return;
        }
        const nodeMoves: DiagramNodeMoveDelta[] = [];
        for (const [nodeID, from] of gesture.NodeInitial.entries()) {
            const to = gesture.LatestNodePositions.get(nodeID) ?? from;
            if (from.X !== to.X || from.Y !== to.Y) nodeMoves.push({ NodeID: nodeID, From: from, To: to });
        }
        const annMoves: DiagramAnnotationMoveDelta[] = [];
        for (const [annotationID, from] of gesture.AnnotationInitial.entries()) {
            const to = gesture.LatestAnnotationPositions.get(annotationID) ?? from;
            if (from.X !== to.X || from.Y !== to.Y) annMoves.push({ AnnotationID: annotationID, From: from, To: to });
        }
        if (nodeMoves.length > 0 && annMoves.length > 0) {
            if (this.host.OnCommitMixedDrag) {
                this.host.OnCommitMixedDrag(nodeMoves, annMoves);
            } else {
                this.host.OnCommitNodeDrag(nodeMoves);
                this.host.OnCommitAnnotationDrag?.(annMoves);
            }
        } else if (nodeMoves.length > 0) {
            this.host.OnCommitNodeDrag(nodeMoves);
        } else if (annMoves.length > 0) {
            this.host.OnCommitAnnotationDrag?.(annMoves);
        } else {
            this.host.OnCancelGesture();
        }
    }

    private finishPointerConnect(gesture: Extract<ActiveGesture, { Kind: 'connect' }>, event: PointerEvent): void {
        const hit = this.stage.ownerDocument.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null;
        if (!hit) return;
        // Enforce strict instance isolation: drop target must belong to THIS canvas stage
        if (hit.closest('.mj-diagram-stage') !== this.stage) return;

        const targetPortEl = hit.closest<HTMLElement>('[data-port-id]');
        const targetNodeEl = targetPortEl ?? hit.closest<HTMLElement>('[data-node-id]');
        const targetNodeID = targetNodeEl?.dataset['nodeId'];
        if (!targetNodeID || CanonicalDiagramKey(targetNodeID) === CanonicalDiagramKey(gesture.SourceNodeID)) return;

        const targetPortID = targetPortEl?.dataset['portId'];
        const doc = this.host.GetDocument();
        const validation = ValidateDiagramConnection(doc, gesture.SourceNodeID, gesture.SourcePortID, targetNodeID, targetPortID);
        if (!validation.Valid) return;

        const targetSide =
            validation.TargetPort?.Side ??
            (targetPortEl?.dataset['portSide'] as DiagramSide | undefined) ??
            'auto';
        this.host.OnRequestCreateEdge(
            gesture.SourceNodeID,
            validation.SourcePort?.ID ?? gesture.SourcePortID,
            gesture.SourceSide,
            targetNodeID,
            validation.TargetPort?.ID ?? targetPortID,
            targetSide,
        );
    }

    private finishMarquee(gesture: Extract<ActiveGesture, { Kind: 'marquee' }>): void {
        this.host.OnMarqueeChanged(null);
        const screenRect = NormalizeRect({
            X: gesture.StartScreen.X,
            Y: gesture.StartScreen.Y,
            Width: gesture.CurrentScreen.X - gesture.StartScreen.X,
            Height: gesture.CurrentScreen.Y - gesture.StartScreen.Y,
        });
        if (screenRect.Width < 5 && screenRect.Height < 5) return;

        const vp = this.host.GetViewport();
        const topLeft = ScreenToCanvasPoint({ X: screenRect.X, Y: screenRect.Y }, vp);
        const bottomRight = ScreenToCanvasPoint({ X: screenRect.X + screenRect.Width, Y: screenRect.Y + screenRect.Height }, vp);
        const canvasRect: DiagramRect = {
            X: topLeft.X,
            Y: topLeft.Y,
            Width: bottomRight.X - topLeft.X,
            Height: bottomRight.Y - topLeft.Y,
        };
        const visibleDoc = this.getActiveDoc();
        const base = ComputeMarqueeSelection(visibleDoc, canvasRect, 'intersect');
        const annotationIDs = (visibleDoc.Annotations ?? [])
            .filter((ann) => {
                const r = { X: ann.Position.X, Y: ann.Position.Y, Width: ann.Size.Width, Height: ann.Size.Height };
                return (
                    r.X < canvasRect.X + canvasRect.Width &&
                    r.X + r.Width > canvasRect.X &&
                    r.Y < canvasRect.Y + canvasRect.Height &&
                    r.Y + r.Height > canvasRect.Y
                );
            })
            .map((a) => a.ID);
        this.host.RequestSelect(annotationIDs.length > 0 ? { ...base, AnnotationIDs: annotationIDs } : base);
    }

    private handleWheel(event: WheelEvent): void {
        if (this.destroyed) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest('.mj-diagram-toolbar, .mj-diagram-minimap, .mj-diagram-palette, .mj-diagram-statusbar')) {
            return;
        }
        event.preventDefault();
        const vp = this.host.GetViewport();
        const anchor = this.stageLocalPoint(event.clientX, event.clientY);
        const factor = event.deltaY < 0 ? WHEEL_ZOOM_STEP_FACTOR : 1 / WHEEL_ZOOM_STEP_FACTOR;
        this.host.SetViewport(ZoomViewportAtPoint(vp, vp.Scale * factor, anchor));
    }

    private handleDoubleClick(event: MouseEvent): void {
        const target = event.target as HTMLElement | null;
        if (!target || IsEditableEventTarget(target)) return;
        const nativeInteractive = target.closest('button, a');
        if (
            nativeInteractive &&
            !nativeInteractive.classList.contains('mj-diagram-node') &&
            !nativeInteractive.classList.contains('mj-diagram-annotation')
        ) {
            return;
        }
        const annEl = target.closest<HTMLElement>('.mj-diagram-annotation[data-annotation-id]');
        if (annEl?.dataset['annotationId']) {
            this.host.OnAnnotationActivated?.(annEl.dataset['annotationId']);
            return;
        }
        const nodeEl = target.closest<HTMLElement>('.mj-diagram-node[data-node-id]');
        if (nodeEl?.dataset['nodeId']) {
            this.host.OnElementActivated('node', nodeEl.dataset['nodeId']);
            return;
        }
        const edgeEl = target.closest<HTMLElement | SVGElement>('[data-edge-id]');
        const edgeID = edgeEl?.getAttribute('data-edge-id');
        if (edgeID) {
            this.host.OnElementActivated('edge', edgeID);
            return;
        }
        const groupEl = target.closest<HTMLElement>('[data-group-id]');
        if (groupEl?.dataset['groupId']) {
            this.host.OnElementActivated('group', groupEl.dataset['groupId']);
        }
    }

    private handleDragOver(event: DragEvent): void {
        if (this.host.IsReadOnly()) return;
        if (event.dataTransfer && !Array.from(event.dataTransfer.types).includes('application/x-mj-diagram-stencil')) {
            return;
        }
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    }

    private handleDrop(event: DragEvent): void {
        if (this.host.IsReadOnly()) return;
        const stencilKeyOrKind = event.dataTransfer?.getData('application/x-mj-diagram-stencil');
        if (!stencilKeyOrKind) return;
        event.preventDefault();
        const canvasPt = ScreenToCanvasPoint(this.stageLocalPoint(event.clientX, event.clientY), this.host.GetViewport());
        const snapped = this.host.GetShowGrid() ? SnapPointToGrid(canvasPt, this.host.GetGridSize()) : canvasPt;
        this.host.OnRequestDropStencil(stencilKeyOrKind, snapped);
    }

    private handleKeyDown(event: KeyboardEvent): void {
        if (this.destroyed || IsEditableEventTarget(event.target)) return;
        const mod = event.metaKey || event.ctrlKey;
        const lower = event.key.toLowerCase();
        const targetEl = event.target as HTMLElement | SVGElement | null;
        const focusedNodeEl = targetEl?.closest<HTMLElement>('[data-node-id]') ?? null;
        const focusedEdgeEl = targetEl?.closest<HTMLElement | SVGElement>('[data-edge-id]') ?? null;
        const focusedAnnotationEl = targetEl?.closest<HTMLElement>('[data-annotation-id]') ?? null;
        const focusedGroupEl = targetEl?.closest<HTMLElement>('[data-group-id]') ?? null;
        const isNativeControl = Boolean(targetEl?.closest('button, a, [role="toolbar"], .mj-diagram-palette, .mj-diagram-page-tabs'));

        if (event.key === 'Escape') {
            if (this.gesture !== null) {
                event.preventDefault();
                this.AbortActiveGesture(true);
                this.host.Announce('Canceled active diagram gesture.');
            } else if (this.keyboardConnectSourceID) {
                event.preventDefault();
                this.setKeyboardConnectSource(null);
                this.host.Announce('Connection mode canceled.');
            } else {
                this.host.RequestSelect({ NodeIDs: [], EdgeIDs: [], GroupIDs: [] });
            }
            return;
        }

        if (event.key === ' ') {
            if (isNativeControl) return;
            if (focusedNodeEl?.dataset['nodeId']) {
                event.preventDefault();
                this.selectSingleOrToggle('node', focusedNodeEl.dataset['nodeId'], event.shiftKey);
                return;
            }
            const edgeID = focusedEdgeEl?.getAttribute('data-edge-id');
            if (edgeID) {
                event.preventDefault();
                this.selectSingleOrToggle('edge', edgeID, event.shiftKey);
                return;
            }
            if (focusedAnnotationEl?.dataset['annotationId']) {
                event.preventDefault();
                this.selectSingleOrToggle('annotation', focusedAnnotationEl.dataset['annotationId'], event.shiftKey);
                return;
            }
            if (focusedGroupEl?.dataset['groupId']) {
                event.preventDefault();
                this.selectSingleOrToggle('group', focusedGroupEl.dataset['groupId'], event.shiftKey);
                return;
            }
            if (!this.spacePanning) {
                event.preventDefault();
                this.spacePanning = true;
                this.stage.classList.add('mj-diagram-stage--pan');
            }
            return;
        }

        if (mod && lower === 'z') {
            event.preventDefault();
            this.AbortActiveGesture(true);
            if (event.shiftKey) this.host.OnRequestRedo();
            else this.host.OnRequestUndo();
            return;
        }
        if (mod && lower === 'y') {
            event.preventDefault();
            this.AbortActiveGesture(true);
            this.host.OnRequestRedo();
            return;
        }
        if (mod && lower === 'c') {
            event.preventDefault();
            this.host.OnRequestCopy();
            return;
        }
        if (mod && lower === 'v') {
            event.preventDefault();
            this.host.OnRequestPaste();
            return;
        }
        if (mod && lower === 'd' && !this.host.IsReadOnly()) {
            event.preventDefault();
            this.host.OnRequestDuplicate?.();
            return;
        }
        if (mod && lower === 'a') {
            event.preventDefault();
            this.host.OnRequestSelectAll();
            return;
        }
        if ((event.key === 'Delete' || event.key === 'Backspace') && !this.host.IsReadOnly()) {
            event.preventDefault();
            this.host.OnRequestDeleteSelected();
            return;
        }
        if (event.key === '+' || event.key === '=') {
            event.preventDefault();
            this.host.OnZoomIn();
            return;
        }
        if (event.key === '-') {
            event.preventDefault();
            this.host.OnZoomOut();
            return;
        }
        if (event.key === '0') {
            event.preventDefault();
            this.host.OnFitToView();
            return;
        }
        if (lower === 'c' && !mod && !this.host.IsReadOnly()) {
            this.handleKeyboardConnectTrigger(event);
            return;
        }
        if (event.key === 'Enter') {
            if (isNativeControl) return;
            if (this.keyboardConnectSourceID && !this.host.IsReadOnly()) {
                const focusedNode = focusedNodeEl?.dataset['nodeId'];
                if (focusedNode) {
                    event.preventDefault();
                    this.completeKeyboardConnect(focusedNode);
                }
                return;
            }
            if (focusedNodeEl?.dataset['nodeId']) {
                event.preventDefault();
                const id = focusedNodeEl.dataset['nodeId'];
                const docBefore = this.host.GetDocument();
                this.selectSingleOrToggle('node', id, event.shiftKey);
                if (this.host.GetDocument() === docBefore) {
                    this.host.OnElementActivated('node', id);
                }
                return;
            }
            const edgeID = focusedEdgeEl?.getAttribute('data-edge-id');
            if (edgeID) {
                event.preventDefault();
                const docBefore = this.host.GetDocument();
                this.selectSingleOrToggle('edge', edgeID, event.shiftKey);
                if (this.host.GetDocument() === docBefore) {
                    this.host.OnElementActivated('edge', edgeID);
                }
                return;
            }
            if (focusedAnnotationEl?.dataset['annotationId']) {
                event.preventDefault();
                const id = focusedAnnotationEl.dataset['annotationId'];
                const docBefore = this.host.GetDocument();
                this.selectSingleOrToggle('annotation', id, event.shiftKey);
                if (this.host.GetDocument() === docBefore) {
                    this.host.OnAnnotationActivated?.(id);
                }
                return;
            }
            if (focusedGroupEl?.dataset['groupId']) {
                event.preventDefault();
                const id = focusedGroupEl.dataset['groupId'];
                const docBefore = this.host.GetDocument();
                this.selectSingleOrToggle('group', id, event.shiftKey);
                if (this.host.GetDocument() === docBefore) {
                    this.host.OnElementActivated('group', id);
                }
                return;
            }
        }
        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key) && !this.host.IsReadOnly()) {
            this.nudgeSelectedNodes(event);
        }
    }

    private handleKeyUp(event: KeyboardEvent): void {
        if (event.key === ' ' && this.spacePanning) {
            this.spacePanning = false;
            if (!this.host.IsPanMode()) {
                this.stage.classList.remove('mj-diagram-stage--pan');
            }
        }
    }

    private handleKeyboardConnectTrigger(event: KeyboardEvent): void {
        const focusedNode = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-node-id]')?.dataset['nodeId'];
        const sourceID = focusedNode ?? this.host.GetSelection().NodeIDs[0] ?? null;
        if (!sourceID) return;
        event.preventDefault();
        this.setKeyboardConnectSource(sourceID);
        this.host.Announce('Connection mode started. Focus a target shape and press Enter to connect, or Escape to cancel.');
    }

    private completeKeyboardConnect(targetNodeID: string): void {
        const sourceID = this.keyboardConnectSourceID;
        this.setKeyboardConnectSource(null);
        if (!sourceID || CanonicalDiagramKey(sourceID) === CanonicalDiagramKey(targetNodeID)) return;
        const doc = this.host.GetDocument();
        const validation = ValidateDiagramConnection(doc, sourceID, undefined, targetNodeID, undefined);
        if (!validation.Valid) return;
        this.host.OnRequestCreateEdge(
            sourceID,
            validation.SourcePort?.ID,
            validation.SourcePort?.Side ?? 'auto',
            targetNodeID,
            validation.TargetPort?.ID,
            validation.TargetPort?.Side ?? 'auto',
        );
    }

    private setKeyboardConnectSource(nodeID: string | null): void {
        this.keyboardConnectSourceID = nodeID;
        this.host.OnKeyboardConnectStateChanged(nodeID);
    }

    private nudgeSelectedNodes(event: KeyboardEvent): void {
        if (this.gesture !== null) return;
        const sel = this.host.GetSelection();
        const selected = new DiagramIdSet(sel.NodeIDs);
        const selectedAnns = new DiagramIdSet(sel.AnnotationIDs ?? []);
        if (selected.Size === 0 && selectedAnns.Size === 0) return;
        event.preventDefault();
        const step = event.shiftKey ? Math.max(10, this.host.GetGridSize()) : KEYBOARD_NUDGE_SMALL_PX;
        const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
        const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;

        const activeDoc = this.getActiveDoc();
        const moves: DiagramNodeMoveDelta[] = [];
        for (const node of activeDoc.Nodes) {
            if (!selected.Has(node.ID) || node.Locked || this.isLocked('node', node.ID)) continue;
            moves.push({
                NodeID: node.ID,
                From: { ...node.Position },
                To: { X: node.Position.X + dx, Y: node.Position.Y + dy },
            });
        }
        const annMoves: DiagramAnnotationMoveDelta[] = [];
        for (const ann of activeDoc.Annotations ?? []) {
            if (!selectedAnns.Has(ann.ID) || ann.Locked || this.isLocked('annotation', ann.ID)) continue;
            annMoves.push({
                AnnotationID: ann.ID,
                From: { ...ann.Position },
                To: { X: ann.Position.X + dx, Y: ann.Position.Y + dy },
            });
        }
        if (moves.length > 0 && annMoves.length > 0) {
            if (this.host.OnCommitMixedDrag) {
                this.host.OnCommitMixedDrag(moves, annMoves);
            } else {
                this.host.OnBeginNodeDrag();
                this.host.OnLiveNodeDrag(new Map(moves.map((m) => [m.NodeID, m.To])), []);
                this.host.OnCommitNodeDrag(moves);
                this.host.OnCommitAnnotationDrag?.(annMoves);
            }
            return;
        }
        if (moves.length > 0) {
            this.host.OnBeginNodeDrag();
            this.host.OnLiveNodeDrag(new Map(moves.map((m) => [m.NodeID, m.To])), []);
            this.host.OnCommitNodeDrag(moves);
            return;
        }
        if (annMoves.length > 0) {
            this.host.OnCommitAnnotationDrag?.(annMoves);
        }
    }

    private selectSingleOrToggle(kind: 'node' | 'edge' | 'group' | 'annotation', id: string, additive: boolean): boolean {
        const cur = this.host.GetSelection();
        const key = CanonicalDiagramKey(id);
        const toggleIn = (list: readonly string[]): string[] => {
            const exists = list.some((item) => CanonicalDiagramKey(item) === key);
            return exists ? list.filter((item) => CanonicalDiagramKey(item) !== key) : [...list, id];
        };
        if (additive) {
            const nextAnns = kind === 'annotation' ? toggleIn(cur.AnnotationIDs ?? []) : [...(cur.AnnotationIDs ?? [])];
            return this.host.RequestSelect({
                NodeIDs: kind === 'node' ? toggleIn(cur.NodeIDs) : [...cur.NodeIDs],
                EdgeIDs: kind === 'edge' ? toggleIn(cur.EdgeIDs) : [...cur.EdgeIDs],
                GroupIDs: kind === 'group' ? toggleIn(cur.GroupIDs) : [...cur.GroupIDs],
                ...(nextAnns.length > 0 ? { AnnotationIDs: nextAnns } : {}),
            });
        }
        return this.host.RequestSelect({
            NodeIDs: kind === 'node' ? [id] : [],
            EdgeIDs: kind === 'edge' ? [id] : [],
            GroupIDs: kind === 'group' ? [id] : [],
            ...(kind === 'annotation' ? { AnnotationIDs: [id] } : {}),
        });
    }

    private getActiveDoc(): DiagramDocument {
        return this.host.GetVisibleDocument?.() ?? this.host.GetDocument();
    }

    private isLocked(kind: 'node' | 'group' | 'annotation', id: string): boolean {
        return this.host.IsElementLocked?.(kind, id) ?? false;
    }

    private scheduleFrame(fn: () => void): void {
        this.pendingFrameAction = fn;
        if (typeof requestAnimationFrame !== 'function') {
            this.pendingFrameAction();
            this.pendingFrameAction = null;
            return;
        }
        if (this.rafId !== null) return;
        this.rafId = requestAnimationFrame(() => {
            this.rafId = null;
            const action = this.pendingFrameAction;
            this.pendingFrameAction = null;
            action?.();
        });
    }

    private cancelScheduledFrame(): void {
        if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this.rafId);
        }
        this.rafId = null;
        this.pendingFrameAction = null;
    }

    private capturePointer(pointerId: number): void {
        try {
            if (typeof this.stage.setPointerCapture === 'function') {
                this.stage.setPointerCapture(pointerId);
            }
        } catch {
            // jsdom and synthetic PointerEvents may not support pointer capture
        }
    }

    private releasePointer(pointerId: number): void {
        try {
            if (typeof this.stage.releasePointerCapture === 'function') {
                this.stage.releasePointerCapture(pointerId);
            }
        } catch {
            // Safe no-op when pointer was not captured
        }
    }

    private releaseActivePointer(): void {
        if (this.gesture) {
            this.releasePointer(this.gesture.PointerId);
        }
    }
}
