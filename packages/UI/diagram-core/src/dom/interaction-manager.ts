/**
 * Pointer, wheel, drag-and-drop, marquee, port-connect, and keyboard gesture
 * manager for `@memberjunction/diagram-core/dom`.
 *
 * Isolates all interactive DOM event lifecycles from rendering so `Destroy()`
 * releases every listener, pointer capture, and `requestAnimationFrame` cleanly.
 */
import { CanonicalDiagramKey, DiagramIdSet } from '../ids.js';
import { ComputeAlignmentGuides, SnapPointToGrid } from '../layout.js';
import { ComputeDiagramEdgeRoute, ResolveDiagramPortPoint } from '../routing.js';
import type {
    DiagramDocument,
    DiagramEdgeRouting,
    DiagramNodeMoveDelta,
    DiagramPoint,
    DiagramRect,
    DiagramSelection,
    DiagramShapeKind,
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

/** Host callbacks required by `DiagramInteractionManager`. */
export interface DiagramInteractionHost {
    GetDocument: () => DiagramDocument;
    GetSelection: () => DiagramSelection;
    GetViewport: () => DiagramViewport;
    IsReadOnly: () => boolean;
    IsPanMode: () => boolean;
    GetGridSize: () => number;
    GetShowGrid: () => boolean;
    GetRoutingStyle: () => DiagramEdgeRouting;
    SetViewport: (viewport: DiagramViewport) => void;
    RequestSelect: (next: DiagramSelection) => void;
    OnElementActivated: (kind: 'node' | 'edge' | 'group', id: string) => void;
    OnBeginNodeDrag: () => void;
    OnLiveNodeDrag: (positions: Map<string, DiagramPoint>, guides: DiagramSnapGuide[]) => void;
    OnCommitNodeDrag: (moves: DiagramNodeMoveDelta[]) => void;
    OnCancelNodeDrag: () => void;
    OnLiveGroupDrag: (groupID: string, position: DiagramPoint, memberPositions: Map<string, DiagramPoint>) => void;
    OnCommitGroupDrag: (groupID: string, position: DiagramPoint, memberMoves: DiagramNodeMoveDelta[]) => void;
    OnConnectPreview: (pathD: string | null) => void;
    OnRequestCreateEdge: (sourceNodeID: string, sourcePortID: string | undefined, sourceSide: DiagramSide, targetNodeID: string, targetPortID: string | undefined, targetSide: DiagramSide) => void;
    OnRequestDropStencil: (kind: DiagramShapeKind, canvasPoint: DiagramPoint) => void;
    OnKeyboardConnectStateChanged: (sourceNodeID: string | null) => void;
    OnRequestDeleteSelected: () => void;
    OnRequestUndo: () => void;
    OnRequestRedo: () => void;
    OnRequestCopy: () => void;
    OnRequestPaste: () => void;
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
          GroupInitial: DiagramPoint;
          MemberInitial: Map<string, DiagramPoint>;
          LatestGroupPos: DiagramPoint;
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
    private readonly onPointerMoveBound = (e: PointerEvent): void => this.handlePointerMove(e);
    private readonly onPointerUpBound = (e: PointerEvent): void => this.handlePointerUp(e);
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
        this.stage.addEventListener('wheel', this.onWheelBound, { passive: false });
        this.stage.addEventListener('dblclick', this.onDoubleClickBound);
        this.stage.addEventListener('dragover', this.onDragOverBound);
        this.stage.addEventListener('drop', this.onDropBound);
        this.root.addEventListener('keydown', this.onKeyDownBound);
        this.root.addEventListener('keyup', this.onKeyUpBound);

        const win = this.stage.ownerDocument.defaultView;
        win?.addEventListener('pointermove', this.onPointerMoveBound);
        win?.addEventListener('pointerup', this.onPointerUpBound);
        win?.addEventListener('pointercancel', this.onPointerUpBound);
    }

    public get KeyboardConnectSourceID(): string | null {
        return this.keyboardConnectSourceID;
    }

    public Destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
        }
        this.pendingFrameAction = null;
        this.releaseActivePointer();
        this.gesture = null;

        this.stage.removeEventListener('pointerdown', this.onPointerDownBound);
        this.stage.removeEventListener('wheel', this.onWheelBound);
        this.stage.removeEventListener('dblclick', this.onDoubleClickBound);
        this.stage.removeEventListener('dragover', this.onDragOverBound);
        this.stage.removeEventListener('drop', this.onDropBound);
        this.root.removeEventListener('keydown', this.onKeyDownBound);
        this.root.removeEventListener('keyup', this.onKeyUpBound);

        const win = this.stage.ownerDocument.defaultView;
        win?.removeEventListener('pointermove', this.onPointerMoveBound);
        win?.removeEventListener('pointerup', this.onPointerUpBound);
        win?.removeEventListener('pointercancel', this.onPointerUpBound);
    }

    private stageLocalPoint(clientX: number, clientY: number): DiagramPoint {
        const rect = this.stage.getBoundingClientRect();
        return { X: clientX - rect.left, Y: clientY - rect.top };
    }

    private handlePointerDown(event: PointerEvent): void {
        if (this.destroyed || event.button !== 0) return;
        const target = event.target as HTMLElement | null;
        if (!target) return;
        if (target.closest('.mj-diagram-toolbar, .mj-diagram-minimap, .mj-diagram-palette, .mj-diagram-statusbar')) {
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

        const nodeEl = target.closest<HTMLElement>('[data-node-id]');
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
        const side = (portEl.dataset['portSide'] as DiagramSide | undefined) ?? 'right';
        if (!nodeID || !portID) return;

        const node = this.host.GetDocument().Nodes.find((n) => CanonicalDiagramKey(n.ID) === CanonicalDiagramKey(nodeID));
        if (!node) return;
        const port = node.Ports.find((p) => CanonicalDiagramKey(p.ID) === CanonicalDiagramKey(portID));
        const srcPt = ResolveDiagramPortPoint(
            { X: node.Position.X, Y: node.Position.Y, Width: node.Size.Width, Height: node.Size.Height },
            side,
            port?.OffsetRatio ?? 0.5,
        );

        this.stage.classList.add('mj-diagram-stage--connecting');
        this.capturePointer(event.pointerId);
        this.gesture = {
            Kind: 'connect',
            PointerId: event.pointerId,
            SourceNodeID: node.ID,
            SourcePortID: portID,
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

        const currentSel = this.host.GetSelection();
        const selectedSet = new DiagramIdSet(currentSel.NodeIDs);
        if (!selectedSet.Has(nodeID) || event.shiftKey) {
            this.selectSingleOrToggle('node', nodeID, event.shiftKey);
        }

        if (this.host.IsReadOnly()) return;
        const doc = this.host.GetDocument();
        const activeSel = new DiagramIdSet(this.host.GetSelection().NodeIDs);
        if (!activeSel.Has(nodeID)) activeSel.Add(nodeID);

        const initialPositions = new Map<string, DiagramPoint>();
        for (const node of doc.Nodes) {
            if (activeSel.Has(node.ID) && !node.Locked) {
                initialPositions.set(node.ID, { ...node.Position });
            }
        }
        if (initialPositions.size === 0) return;

        const startCanvas = ScreenToCanvasPoint(this.stageLocalPoint(event.clientX, event.clientY), this.host.GetViewport());
        this.host.OnBeginNodeDrag();
        this.capturePointer(event.pointerId);
        this.gesture = {
            Kind: 'drag-nodes',
            PointerId: event.pointerId,
            StartCanvas: startCanvas,
            InitialPositions: initialPositions,
            LatestPositions: new Map(initialPositions),
            Moved: false,
        };
    }

    private handleGroupPointerDown(event: PointerEvent, handleEl: HTMLElement): void {
        const groupID = handleEl.dataset['groupDragHandle'];
        if (!groupID) return;
        this.selectSingleOrToggle('group', groupID, event.shiftKey);
        if (this.host.IsReadOnly()) return;

        const doc = this.host.GetDocument();
        const groupKey = CanonicalDiagramKey(groupID);
        const group = doc.Groups.find((g) => CanonicalDiagramKey(g.ID) === groupKey);
        if (!group || group.Locked) return;

        const memberInitial = new Map<string, DiagramPoint>();
        for (const node of doc.Nodes) {
            if (node.GroupID && CanonicalDiagramKey(node.GroupID) === groupKey && !node.Locked) {
                memberInitial.set(node.ID, { ...node.Position });
            }
        }

        const startCanvas = ScreenToCanvasPoint(this.stageLocalPoint(event.clientX, event.clientY), this.host.GetViewport());
        this.host.OnBeginNodeDrag();
        this.capturePointer(event.pointerId);
        this.gesture = {
            Kind: 'drag-group',
            PointerId: event.pointerId,
            GroupID: group.ID,
            StartCanvas: startCanvas,
            GroupInitial: { ...group.Position },
            MemberInitial: memberInitial,
            LatestGroupPos: { ...group.Position },
            LatestMemberPositions: new Map(memberInitial),
            Moved: false,
        };
    }

    private startMarquee(event: PointerEvent): void {
        if (!event.shiftKey) {
            this.host.RequestSelect({ NodeIDs: [], EdgeIDs: [], GroupIDs: [] });
        }
        const pt = this.stageLocalPoint(event.clientX, event.clientY);
        this.capturePointer(event.pointerId);
        this.gesture = { Kind: 'marquee', PointerId: event.pointerId, StartScreen: pt, CurrentScreen: pt };
    }

    private handlePointerMove(event: PointerEvent): void {
        if (this.destroyed || !this.gesture || event.pointerId !== this.gesture.PointerId) return;
        const active = this.gesture;
        this.scheduleFrame(() => {
            if (this.destroyed || this.gesture !== active) return;
            if (active.Kind === 'pan') {
                this.host.SetViewport({
                    ...active.StartViewport,
                    X: Math.round(active.StartViewport.X + (event.clientX - active.StartClient.X)),
                    Y: Math.round(active.StartViewport.Y + (event.clientY - active.StartClient.Y)),
                });
            } else if (active.Kind === 'drag-nodes') {
                this.updateNodeDrag(active, event);
            } else if (active.Kind === 'drag-group') {
                this.updateGroupDrag(active, event);
            } else if (active.Kind === 'connect') {
                this.updateConnectPreview(active, event);
            } else if (active.Kind === 'marquee') {
                active.CurrentScreen = this.stageLocalPoint(event.clientX, event.clientY);
                const rect = NormalizeRect({
                    X: active.StartScreen.X,
                    Y: active.StartScreen.Y,
                    Width: active.CurrentScreen.X - active.StartScreen.X,
                    Height: active.CurrentScreen.Y - active.StartScreen.Y,
                });
                this.host.OnMarqueeChanged(rect);
            }
        });
    }

    private updateNodeDrag(gesture: Extract<ActiveGesture, { Kind: 'drag-nodes' }>, event: PointerEvent): void {
        const curCanvas = ScreenToCanvasPoint(this.stageLocalPoint(event.clientX, event.clientY), this.host.GetViewport());
        const dx = curCanvas.X - gesture.StartCanvas.X;
        const dy = curCanvas.Y - gesture.StartCanvas.Y;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
        gesture.Moved = true;

        const gridSize = this.host.GetShowGrid() ? this.host.GetGridSize() : 0;
        const nextPositions = new Map<string, DiagramPoint>();
        let guides: DiagramSnapGuide[] = [];

        if (gesture.InitialPositions.size === 1) {
            const [nodeID, startPos] = [...gesture.InitialPositions.entries()][0]!;
            const doc = this.host.GetDocument();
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
            for (const [nodeID, startPos] of gesture.InitialPositions.entries()) {
                nextPositions.set(nodeID, SnapPointToGrid({ X: startPos.X + dx, Y: startPos.Y + dy }, gridSize));
            }
        }

        gesture.LatestPositions = nextPositions;
        this.host.OnLiveNodeDrag(nextPositions, guides);
    }

    private updateGroupDrag(gesture: Extract<ActiveGesture, { Kind: 'drag-group' }>, event: PointerEvent): void {
        const curCanvas = ScreenToCanvasPoint(this.stageLocalPoint(event.clientX, event.clientY), this.host.GetViewport());
        const dx = curCanvas.X - gesture.StartCanvas.X;
        const dy = curCanvas.Y - gesture.StartCanvas.Y;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
        gesture.Moved = true;

        const gridSize = this.host.GetShowGrid() ? this.host.GetGridSize() : 0;
        const nextGroup = SnapPointToGrid({ X: gesture.GroupInitial.X + dx, Y: gesture.GroupInitial.Y + dy }, gridSize);
        const snappedDx = nextGroup.X - gesture.GroupInitial.X;
        const snappedDy = nextGroup.Y - gesture.GroupInitial.Y;

        const nextMembers = new Map<string, DiagramPoint>();
        for (const [id, startPos] of gesture.MemberInitial.entries()) {
            nextMembers.set(id, { X: startPos.X + snappedDx, Y: startPos.Y + snappedDy });
        }
        gesture.LatestGroupPos = nextGroup;
        gesture.LatestMemberPositions = nextMembers;
        this.host.OnLiveGroupDrag(gesture.GroupID, nextGroup, nextMembers);
    }

    private updateConnectPreview(gesture: Extract<ActiveGesture, { Kind: 'connect' }>, event: PointerEvent): void {
        const targetCanvas = ScreenToCanvasPoint(this.stageLocalPoint(event.clientX, event.clientY), this.host.GetViewport());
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

    private handlePointerUp(event: PointerEvent): void {
        if (this.destroyed || !this.gesture || event.pointerId !== this.gesture.PointerId) return;
        const finished = this.gesture;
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
                else this.host.OnCancelNodeDrag();
            } else {
                this.host.OnCancelNodeDrag();
            }
        } else if (finished.Kind === 'drag-group') {
            if (finished.Moved) {
                const moves: DiagramNodeMoveDelta[] = [];
                for (const [nodeID, from] of finished.MemberInitial.entries()) {
                    const to = finished.LatestMemberPositions.get(nodeID) ?? from;
                    if (from.X !== to.X || from.Y !== to.Y) moves.push({ NodeID: nodeID, From: from, To: to });
                }
                this.host.OnCommitGroupDrag(finished.GroupID, finished.LatestGroupPos, moves);
            } else {
                this.host.OnCancelNodeDrag();
            }
        } else if (finished.Kind === 'connect') {
            this.host.OnConnectPreview(null);
            this.finishPointerConnect(finished, event);
        } else if (finished.Kind === 'marquee') {
            this.finishMarquee(finished);
        }
    }

    private finishPointerConnect(gesture: Extract<ActiveGesture, { Kind: 'connect' }>, event: PointerEvent): void {
        const hit = this.stage.ownerDocument.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null;
        if (!hit) return;
        const targetPortEl = hit.closest<HTMLElement>('[data-port-id]');
        const targetNodeEl = targetPortEl ?? hit.closest<HTMLElement>('[data-node-id]');
        const targetNodeID = targetNodeEl?.dataset['nodeId'];
        if (!targetNodeID || CanonicalDiagramKey(targetNodeID) === CanonicalDiagramKey(gesture.SourceNodeID)) return;

        const targetPortID = targetPortEl?.dataset['portId'];
        const targetSide = (targetPortEl?.dataset['portSide'] as DiagramSide | undefined) ?? 'auto';
        this.host.OnRequestCreateEdge(
            gesture.SourceNodeID,
            gesture.SourcePortID,
            gesture.SourceSide,
            targetNodeID,
            targetPortID,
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
        this.host.RequestSelect(ComputeMarqueeSelection(this.host.GetDocument(), canvasRect, 'intersect'));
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
        if (!target) return;
        const nodeEl = target.closest<HTMLElement>('[data-node-id]');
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
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    }

    private handleDrop(event: DragEvent): void {
        if (this.host.IsReadOnly()) return;
        event.preventDefault();
        const kind = event.dataTransfer?.getData('application/x-mj-diagram-stencil') || event.dataTransfer?.getData('text/plain');
        if (!kind) return;
        const canvasPt = ScreenToCanvasPoint(this.stageLocalPoint(event.clientX, event.clientY), this.host.GetViewport());
        const snapped = this.host.GetShowGrid() ? SnapPointToGrid(canvasPt, this.host.GetGridSize()) : canvasPt;
        this.host.OnRequestDropStencil(kind as DiagramShapeKind, snapped);
    }

    private handleKeyDown(event: KeyboardEvent): void {
        if (this.destroyed || IsEditableEventTarget(event.target)) return;
        const mod = event.metaKey || event.ctrlKey;
        const lower = event.key.toLowerCase();

        if (event.key === ' ' && !this.spacePanning) {
            event.preventDefault();
            this.spacePanning = true;
            this.stage.classList.add('mj-diagram-stage--pan');
            return;
        }
        if (event.key === 'Escape') {
            if (this.keyboardConnectSourceID) {
                this.setKeyboardConnectSource(null);
                this.host.Announce('Connection mode canceled.');
            } else {
                this.host.RequestSelect({ NodeIDs: [], EdgeIDs: [], GroupIDs: [] });
            }
            return;
        }
        if (mod && lower === 'z') {
            event.preventDefault();
            if (event.shiftKey) this.host.OnRequestRedo();
            else this.host.OnRequestUndo();
            return;
        }
        if (mod && lower === 'y') {
            event.preventDefault();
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
        if (event.key === 'Enter' && this.keyboardConnectSourceID && !this.host.IsReadOnly()) {
            const focusedNode = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-node-id]')?.dataset['nodeId'];
            if (focusedNode) {
                event.preventDefault();
                this.completeKeyboardConnect(focusedNode);
            }
            return;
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
        this.host.OnRequestCreateEdge(sourceID, undefined, 'auto', targetNodeID, undefined, 'auto');
    }

    private setKeyboardConnectSource(nodeID: string | null): void {
        this.keyboardConnectSourceID = nodeID;
        this.host.OnKeyboardConnectStateChanged(nodeID);
    }

    private nudgeSelectedNodes(event: KeyboardEvent): void {
        const selected = new DiagramIdSet(this.host.GetSelection().NodeIDs);
        if (selected.Size === 0) return;
        event.preventDefault();
        const step = event.shiftKey ? Math.max(10, this.host.GetGridSize()) : KEYBOARD_NUDGE_SMALL_PX;
        const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
        const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;

        const moves: DiagramNodeMoveDelta[] = [];
        for (const node of this.host.GetDocument().Nodes) {
            if (!selected.Has(node.ID) || node.Locked) continue;
            moves.push({
                NodeID: node.ID,
                From: { ...node.Position },
                To: { X: node.Position.X + dx, Y: node.Position.Y + dy },
            });
        }
        if (moves.length > 0) {
            this.host.OnBeginNodeDrag();
            this.host.OnLiveNodeDrag(new Map(moves.map((m) => [m.NodeID, m.To])), []);
            this.host.OnCommitNodeDrag(moves);
        }
    }

    private selectSingleOrToggle(kind: 'node' | 'edge' | 'group', id: string, additive: boolean): void {
        const cur = this.host.GetSelection();
        const key = CanonicalDiagramKey(id);
        const toggleIn = (list: readonly string[]): string[] => {
            const exists = list.some((item) => CanonicalDiagramKey(item) === key);
            return exists ? list.filter((item) => CanonicalDiagramKey(item) !== key) : [...list, id];
        };
        if (additive) {
            this.host.RequestSelect({
                NodeIDs: kind === 'node' ? toggleIn(cur.NodeIDs) : [...cur.NodeIDs],
                EdgeIDs: kind === 'edge' ? toggleIn(cur.EdgeIDs) : [...cur.EdgeIDs],
                GroupIDs: kind === 'group' ? toggleIn(cur.GroupIDs) : [...cur.GroupIDs],
            });
        } else {
            this.host.RequestSelect({
                NodeIDs: kind === 'node' ? [id] : [],
                EdgeIDs: kind === 'edge' ? [id] : [],
                GroupIDs: kind === 'group' ? [id] : [],
            });
        }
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
