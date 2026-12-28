/**
 * Pure L1 Vanilla DOM/SVG Lucidchart/Visio diagram canvas controller
 * (`MJDiagramCanvasController`) for `@memberjunction/diagram-core/dom`.
 *
 * Zero Angular, React, Svelte, or MemberJunction runtime dependencies.
 * Composes L0 `DiagramDocumentStore`, `DiagramRouteCache`, hierarchical layout,
 * alignment/distribution, SVG/Mermaid/JSON export, and L1 stencil/edge/minimap/
 * toolbar/interaction modules behind a clean `Before*`/`After*` event API.
 */
import { ExportDiagramToJson, ExportDiagramToMermaid, ExportDiagramToSvg, type DiagramSvgExportOptions } from '../export.js';
import { DiagramDocumentStore } from '../history.js';
import { CanonicalDiagramKey, CreateDiagramId, DiagramIdMap, DiagramIdSet } from '../ids.js';
import { EstimateDiagramEdgeLabelSize } from '../layout.js';
import {
    BuildDiagramObstacleRects,
    DiagramRouteCache,
    ResolveEdgeEndpointGeometry,
    type DiagramRouteResult,
} from '../routing.js';
import {
    AfterDiagramDeleteEventArgs,
    AfterDiagramEdgeCreateEventArgs,
    AfterDiagramNodeAddEventArgs,
    AfterDiagramNodeMoveEventArgs,
    AfterDiagramSelectionChangeEventArgs,
    BeforeDiagramDeleteEventArgs,
    BeforeDiagramEdgeCreateEventArgs,
    BeforeDiagramNodeAddEventArgs,
    BeforeDiagramNodeMoveEventArgs,
    BeforeDiagramSelectionChangeEventArgs,
    DiagramDocumentChangedEventArgs,
    DiagramElementActivatedEventArgs,
    DiagramViewportChangedEventArgs,
    type DiagramAlignment,
    type DiagramDistributionAxis,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramEdgeRouting,
    type DiagramLayoutDirection,
    type DiagramNode,
    type DiagramNodeMoveDelta,
    type DiagramPoint,
    type DiagramRect,
    type DiagramSelection,
    type DiagramShapeKind,
    type DiagramSide,
    type DiagramSnapGuide,
    type DiagramViewport,
} from '../types.js';
import {
    ComputeFitViewport,
    DEFAULT_MAX_FIT_SCALE,
    DEFAULT_MAX_ZOOM_SCALE,
    DEFAULT_MIN_FIT_SCALE,
    ScreenToCanvasPoint,
} from '../viewport.js';
import { CreateHtmlElement, CreateSvgElement, CreateUniqueDomPrefix } from './dom-helpers.js';
import { RenderDiagramEdges } from './edge-layer-renderer.js';
import { DiagramInteractionManager } from './interaction-manager.js';
import { MinimapClientPointToCanvasCenter, RenderDiagramMinimap, type DiagramMinimapTransform } from './minimap-renderer.js';
import { RenderDiagramGroups, RenderDiagramNodes, type DiagramNodeCustomRenderer } from './stencil-renderer.js';
import {
    DEFAULT_DIAGRAM_STENCILS,
    RenderDiagramPalette,
    RenderDiagramStatusBar,
    RenderDiagramToolbar,
    type DiagramStencilDefinition,
} from './toolbar-palette-renderer.js';

/** Default zoom step factor applied by `ZoomIn()` and `ZoomOut()`. */
const ZOOM_BUTTON_STEP_FACTOR = 1.2;
/** Default grid cell spacing (px) when not specified by the document or options. */
const DEFAULT_GRID_SIZE_PX = 20;
/** Default stage width (px) fallback when layout measurements are unavailable (e.g. jsdom). */
const FALLBACK_STAGE_WIDTH_PX = 960;
/** Default stage height (px) fallback when layout measurements are unavailable (e.g. jsdom). */
const FALLBACK_STAGE_HEIGHT_PX = 600;
/** Cascade pixel offset applied when adding shapes via stencil palette click. */
const CLICK_ADD_CASCADE_PX = 36;
/** Maximum cascade steps before wrapping click-placed stencil coordinates back to center. */
const CLICK_ADD_CASCADE_WRAP = 6;

/** Typed event map emitted synchronously by `MJDiagramCanvasController`. */
export interface DiagramCanvasEventMap {
    BeforeSelectionChange: BeforeDiagramSelectionChangeEventArgs<MJDiagramCanvasController>;
    AfterSelectionChange: AfterDiagramSelectionChangeEventArgs<MJDiagramCanvasController>;
    BeforeNodeMove: BeforeDiagramNodeMoveEventArgs<MJDiagramCanvasController>;
    AfterNodeMove: AfterDiagramNodeMoveEventArgs<MJDiagramCanvasController>;
    BeforeEdgeCreate: BeforeDiagramEdgeCreateEventArgs<MJDiagramCanvasController>;
    AfterEdgeCreate: AfterDiagramEdgeCreateEventArgs<MJDiagramCanvasController>;
    BeforeNodeAdd: BeforeDiagramNodeAddEventArgs<MJDiagramCanvasController>;
    AfterNodeAdd: AfterDiagramNodeAddEventArgs<MJDiagramCanvasController>;
    BeforeDelete: BeforeDiagramDeleteEventArgs<MJDiagramCanvasController>;
    AfterDelete: AfterDiagramDeleteEventArgs<MJDiagramCanvasController>;
    DocumentChanged: DiagramDocumentChangedEventArgs<MJDiagramCanvasController>;
    ViewportChanged: DiagramViewportChangedEventArgs<MJDiagramCanvasController>;
    ElementActivated: DiagramElementActivatedEventArgs<MJDiagramCanvasController>;
}

/** Configuration options for mounting `MJDiagramCanvasController`. */
export interface DiagramCanvasOptions {
    Document: DiagramDocument;
    /** When true, host owns document persistence; mutations emit events without replacing internal state silently. */
    Controlled?: boolean;
    ReadOnly?: boolean;
    ShowToolbar?: boolean;
    ShowPalette?: boolean;
    ShowMinimap?: boolean;
    ShowGrid?: boolean;
    ShowStatusBar?: boolean;
    GridSize?: number;
    RoutingStyle?: DiagramEdgeRouting;
    LayoutDirection?: DiagramLayoutDirection;
    AutoFitOnMount?: boolean;
    AriaLabel?: string;
    Stencils?: readonly DiagramStencilDefinition[];
    RenderCustomNode?: DiagramNodeCustomRenderer;
}

type EventListenerMap = { [K in keyof DiagramCanvasEventMap]: Set<(args: DiagramCanvasEventMap[K]) => void> };

/**
 * Reusable framework-agnostic L1 Lucidchart/Visio diagram canvas controller.
 */
export class MJDiagramCanvasController {
    private readonly ownerDoc: Document;
    private readonly store: DiagramDocumentStore;
    private readonly routeCache = new DiagramRouteCache();
    private readonly markerPrefix = CreateUniqueDomPrefix('mj-diag');
    private readonly listeners: EventListenerMap = {
        BeforeSelectionChange: new Set(),
        AfterSelectionChange: new Set(),
        BeforeNodeMove: new Set(),
        AfterNodeMove: new Set(),
        BeforeEdgeCreate: new Set(),
        AfterEdgeCreate: new Set(),
        BeforeNodeAdd: new Set(),
        AfterNodeAdd: new Set(),
        BeforeDelete: new Set(),
        AfterDelete: new Set(),
        DocumentChanged: new Set(),
        ViewportChanged: new Set(),
        ElementActivated: new Set(),
    };

    private options: Required<Pick<DiagramCanvasOptions, 'Controlled' | 'ReadOnly' | 'ShowToolbar' | 'ShowPalette' | 'ShowMinimap' | 'ShowGrid' | 'ShowStatusBar' | 'GridSize' | 'RoutingStyle' | 'LayoutDirection' | 'AutoFitOnMount' | 'AriaLabel'>> & {
        Stencils: readonly DiagramStencilDefinition[];
        RenderCustomNode?: DiagramNodeCustomRenderer;
    };

    private viewport: DiagramViewport = { X: 0, Y: 0, Scale: 1 };
    private panMode = false;
    private previewPathD: string | null = null;
    private snapGuides: DiagramSnapGuide[] = [];
    private marqueeRect: DiagramRect | null = null;
    private keyboardConnectSourceID: string | null = null;
    private minimapTransform: DiagramMinimapTransform | null = null;
    private clickAddIndex = 0;
    private destroyed = false;

    private readonly rootEl: HTMLElement;
    private readonly toolbarEl: HTMLElement;
    private readonly paletteEl: HTMLElement;
    private readonly stageEl: HTMLElement;
    private readonly worldEl: HTMLElement;
    private readonly groupsLayerEl: HTMLElement;
    private readonly edgesSvgEl: SVGSVGElement;
    private readonly edgeLabelsEl: HTMLElement;
    private readonly nodesLayerEl: HTMLElement;
    private readonly marqueeEl: HTMLElement;
    private readonly minimapEl: HTMLElement;
    private readonly statusBarEl: HTMLElement;
    private readonly liveRegionEl: HTMLElement;
    private readonly interactions: DiagramInteractionManager;
    private resizeObserver: ResizeObserver | null = null;
    private readonly onMinimapClickBound = (e: MouseEvent): void => this.handleMinimapClick(e);

    public constructor(private readonly hostElement: HTMLElement, options: DiagramCanvasOptions) {
        this.ownerDoc = hostElement.ownerDocument;
        this.store = new DiagramDocumentStore(options.Document);
        this.options = {
            Controlled: options.Controlled ?? false,
            ReadOnly: options.ReadOnly ?? false,
            ShowToolbar: options.ShowToolbar ?? true,
            ShowPalette: options.ShowPalette ?? !options.ReadOnly,
            ShowMinimap: options.ShowMinimap ?? true,
            ShowGrid: options.ShowGrid ?? true,
            ShowStatusBar: options.ShowStatusBar ?? true,
            GridSize: options.GridSize ?? options.Document.GridSize ?? DEFAULT_GRID_SIZE_PX,
            RoutingStyle: options.RoutingStyle ?? options.Document.DefaultRouting ?? 'orthogonal',
            LayoutDirection: options.LayoutDirection ?? options.Document.Direction ?? 'horizontal',
            AutoFitOnMount: options.AutoFitOnMount ?? true,
            AriaLabel: options.AriaLabel ?? options.Document.Title ?? 'Interactive diagram canvas',
            Stencils: options.Stencils ?? DEFAULT_DIAGRAM_STENCILS,
            RenderCustomNode: options.RenderCustomNode,
        };

        this.rootEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-root');
        this.rootEl.setAttribute('data-mj-ui-layer', 'L1');
        this.rootEl.setAttribute('data-mj-ui-name', 'MJDiagramCanvasController');
        this.rootEl.setAttribute('role', 'region');
        this.rootEl.setAttribute('aria-label', this.options.AriaLabel);

        const bodyEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-body');
        this.paletteEl = CreateHtmlElement(this.ownerDoc, 'aside', 'mj-diagram-palette');
        this.stageEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-stage');
        this.stageEl.tabIndex = 0;
        this.stageEl.setAttribute('role', 'application');
        this.stageEl.setAttribute('aria-roledescription', 'interactive diagram canvas');
        this.stageEl.setAttribute('aria-label', this.options.AriaLabel);

        this.toolbarEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-toolbar');
        this.worldEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-world');
        this.groupsLayerEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-groups-layer');
        this.edgesSvgEl = CreateSvgElement(this.ownerDoc, 'svg', { class: 'mj-diagram-edges-svg', 'aria-hidden': 'true' });
        this.edgeLabelsEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-edge-labels');
        this.nodesLayerEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-nodes-layer');
        this.marqueeEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-marquee');
        this.marqueeEl.hidden = true;
        this.minimapEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-minimap');
        this.statusBarEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-statusbar');
        this.liveRegionEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-sr-only');
        this.liveRegionEl.setAttribute('aria-live', 'polite');
        this.liveRegionEl.setAttribute('aria-atomic', 'true');

        this.worldEl.append(this.groupsLayerEl, this.edgesSvgEl, this.edgeLabelsEl, this.nodesLayerEl);
        this.stageEl.append(this.toolbarEl, this.worldEl, this.marqueeEl, this.minimapEl);
        bodyEl.append(this.paletteEl, this.stageEl);
        this.rootEl.append(bodyEl, this.statusBarEl, this.liveRegionEl);
        this.hostElement.replaceChildren(this.rootEl);

        this.minimapEl.addEventListener('click', this.onMinimapClickBound);
        this.interactions = this.createInteractionManager();
        this.setupResizeObserver();
        this.syncRouteObstacles();
        if (this.options.AutoFitOnMount && this.store.Document.Nodes.length > 0) {
            this.FitToView(false);
        } else {
            this.Render();
        }
    }

    public get IsDestroyed(): boolean {
        return this.destroyed;
    }

    public get Document(): DiagramDocument {
        return this.store.Document;
    }

    public get Selection(): DiagramSelection {
        return this.store.Selection;
    }

    public get Viewport(): DiagramViewport {
        return { ...this.viewport };
    }

    public get CanUndo(): boolean {
        return this.store.CanUndo;
    }

    public get CanRedo(): boolean {
        return this.store.CanRedo;
    }

    /** Subscribes to a typed lifecycle event and returns an unsubscribe function. */
    public On<K extends keyof DiagramCanvasEventMap>(
        eventName: K,
        handler: (args: DiagramCanvasEventMap[K]) => void,
    ): () => void {
        this.listeners[eventName].add(handler);
        return () => {
            this.listeners[eventName].delete(handler);
        };
    }

    /** Replaces the rendered diagram document, resetting undo history unless `preserveHistory` is set. */
    public SetDocument(document: DiagramDocument, options?: { PreserveHistory?: boolean; AutoFit?: boolean }): void {
        if (this.destroyed) return;
        this.store.ReplaceDocument(document, { PreserveHistory: options?.PreserveHistory });
        this.routeCache.InvalidateAll();
        this.syncRouteObstacles();
        if (options?.AutoFit) {
            this.FitToView(false);
        } else {
            this.Render();
        }
    }

    /** Updates controller display/mode options without recreating DOM listeners. */
    public UpdateOptions(partial: Partial<Omit<DiagramCanvasOptions, 'Document'>>): void {
        if (this.destroyed) return;
        const routingChanged = partial.RoutingStyle !== undefined && partial.RoutingStyle !== this.options.RoutingStyle;
        this.options = {
            ...this.options,
            ...partial,
            Stencils: partial.Stencils ?? this.options.Stencils,
        };
        if (partial.AriaLabel) {
            this.rootEl.setAttribute('aria-label', partial.AriaLabel);
            this.stageEl.setAttribute('aria-label', partial.AriaLabel);
        }
        if (routingChanged) this.routeCache.InvalidateAll();
        this.Render();
    }

    public SetViewport(viewport: DiagramViewport, emitEvent: boolean = true): void {
        if (this.destroyed) return;
        const clampedScale = Math.round(Math.max(DEFAULT_MIN_FIT_SCALE, Math.min(DEFAULT_MAX_ZOOM_SCALE, viewport.Scale)) * 1000) / 1000;
        this.viewport = { X: Math.round(viewport.X), Y: Math.round(viewport.Y), Scale: clampedScale };
        this.applyViewportTransform();
        this.renderChromeOnly();
        if (emitEvent) {
            this.emit('ViewportChanged', new DiagramViewportChangedEventArgs(this, { ...this.viewport }));
        }
    }

    public ZoomIn(): void {
        this.zoomAroundCenter(this.viewport.Scale * ZOOM_BUTTON_STEP_FACTOR);
    }

    public ZoomOut(): void {
        this.zoomAroundCenter(this.viewport.Scale / ZOOM_BUTTON_STEP_FACTOR);
    }

    public ResetViewport(): void {
        this.SetViewport({ X: 0, Y: 0, Scale: 1 });
    }

    public FitToView(emitEvent: boolean = true): void {
        if (this.destroyed) return;
        const { Width: vw, Height: vh } = this.getStageSize();
        const rects: DiagramRect[] = [
            ...this.store.Document.Nodes.map((n) => ({ X: n.Position.X, Y: n.Position.Y, Width: n.Size.Width, Height: n.Size.Height })),
            ...this.store.Document.Groups.map((g) => ({ X: g.Position.X, Y: g.Position.Y, Width: g.Size.Width, Height: g.Size.Height })),
        ];
        const fitted = ComputeFitViewport(rects, vw, vh, { Padding: 56, MaxScale: DEFAULT_MAX_FIT_SCALE });
        if (fitted) {
            this.viewport = fitted;
        }
        this.Render();
        if (emitEvent) {
            this.emit('ViewportChanged', new DiagramViewportChangedEventArgs(this, { ...this.viewport }));
        }
    }

    public CenterOnNode(nodeID: string): void {
        const node = this.store.Document.Nodes.find((n) => CanonicalDiagramKey(n.ID) === CanonicalDiagramKey(nodeID));
        if (!node) return;
        const { Width: vw, Height: vh } = this.getStageSize();
        const cx = node.Position.X + node.Size.Width / 2;
        const cy = node.Position.Y + node.Size.Height / 2;
        this.SetViewport({
            X: Math.round(vw / 2 - cx * this.viewport.Scale),
            Y: Math.round(vh / 2 - cy * this.viewport.Scale),
            Scale: this.viewport.Scale,
        });
    }

    public Select(next: Partial<DiagramSelection>): boolean {
        const normalized: DiagramSelection = {
            NodeIDs: [...(next.NodeIDs ?? [])],
            EdgeIDs: [...(next.EdgeIDs ?? [])],
            GroupIDs: [...(next.GroupIDs ?? [])],
        };
        const prev = this.store.Selection;
        const before = new BeforeDiagramSelectionChangeEventArgs(this, normalized, prev);
        this.emit('BeforeSelectionChange', before);
        if (before.Cancel) return false;

        this.store.Select(normalized);
        this.Render();
        this.emit('AfterSelectionChange', new AfterDiagramSelectionChangeEventArgs(this, this.store.Selection, prev));
        return true;
    }

    public ClearSelection(): boolean {
        return this.Select({ NodeIDs: [], EdgeIDs: [], GroupIDs: [] });
    }

    public AutoLayout(direction?: DiagramLayoutDirection): void {
        if (this.destroyed || this.options.ReadOnly) return;
        const dir = direction ?? this.options.LayoutDirection;
        this.options.LayoutDirection = dir;
        this.store.ApplyAutoLayout({ Direction: dir });
        this.routeCache.InvalidateAll();
        this.syncRouteObstacles();
        this.FitToView(true);
        this.emitDocumentChanged('auto-layout');
        this.announce(`Auto-arranged diagram (${dir === 'horizontal' ? 'left to right' : 'top to bottom'}).`);
    }

    public AlignSelected(alignment: DiagramAlignment): void {
        if (this.destroyed || this.options.ReadOnly) return;
        this.store.AlignSelected(alignment);
        this.syncRouteObstacles();
        this.Render();
        this.emitDocumentChanged(`align-${alignment}`);
    }

    public DistributeSelected(axis: DiagramDistributionAxis): void {
        if (this.destroyed || this.options.ReadOnly) return;
        this.store.DistributeSelected(axis);
        this.syncRouteObstacles();
        this.Render();
        this.emitDocumentChanged(`distribute-${axis}`);
    }

    public Undo(): boolean {
        if (this.destroyed || this.options.ReadOnly || !this.store.Undo()) return false;
        this.routeCache.InvalidateAll();
        this.syncRouteObstacles();
        this.Render();
        this.emitDocumentChanged('undo');
        this.announce('Undid last diagram change.');
        return true;
    }

    public Redo(): boolean {
        if (this.destroyed || this.options.ReadOnly || !this.store.Redo()) return false;
        this.routeCache.InvalidateAll();
        this.syncRouteObstacles();
        this.Render();
        this.emitDocumentChanged('redo');
        this.announce('Redid diagram change.');
        return true;
    }

    public DeleteSelected(): boolean {
        if (this.destroyed || this.options.ReadOnly) return false;
        const sel = this.store.Selection;
        if (sel.NodeIDs.length === 0 && sel.EdgeIDs.length === 0 && sel.GroupIDs.length === 0) return false;

        const before = new BeforeDiagramDeleteEventArgs(this, sel);
        this.emit('BeforeDelete', before);
        if (before.Cancel) return false;

        if (!this.options.Controlled) {
            this.store.RemoveElements(sel);
            this.syncRouteObstacles();
            this.Render();
            this.emitDocumentChanged('delete');
        }
        this.emit('AfterDelete', new AfterDiagramDeleteEventArgs(this, sel));
        this.announce('Deleted selected diagram elements.');
        return true;
    }

    public ExportSvg(options?: DiagramSvgExportOptions): string {
        return ExportDiagramToSvg(this.store.Document, options);
    }

    public ExportMermaid(): string {
        return ExportDiagramToMermaid(this.store.Document);
    }

    public ExportJson(pretty: boolean = true): string {
        return ExportDiagramToJson(this.store.Document, pretty);
    }

    /** Full re-render of world layers, edges, and chrome. */
    public Render(): void {
        if (this.destroyed) return;
        const doc = this.store.Document;
        const sel = this.store.Selection;
        const selectedNodes = new DiagramIdSet(sel.NodeIDs);
        const selectedEdges = new DiagramIdSet(sel.EdgeIDs);
        const selectedGroups = new DiagramIdSet(sel.GroupIDs);

        this.applyViewportTransform();
        this.stageEl.classList.toggle('mj-diagram-stage--grid', this.options.ShowGrid);
        this.stageEl.classList.toggle('mj-diagram-stage--pan', this.panMode);

        RenderDiagramGroups(this.ownerDoc, this.groupsLayerEl, doc.Groups, {
            SelectedNodeIDs: selectedNodes,
            SelectedGroupIDs: selectedGroups,
            ReadOnly: this.options.ReadOnly,
        });
        RenderDiagramNodes(this.ownerDoc, this.nodesLayerEl, doc.Nodes, {
            SelectedNodeIDs: selectedNodes,
            SelectedGroupIDs: selectedGroups,
            ConnectSourceNodeID: this.keyboardConnectSourceID,
            ReadOnly: this.options.ReadOnly,
            RenderCustomNode: this.options.RenderCustomNode,
        });

        const routes = this.computeCachedRoutes(doc);
        RenderDiagramEdges(this.ownerDoc, this.edgesSvgEl, this.edgeLabelsEl, doc.Edges, routes, {
            MarkerPrefix: this.markerPrefix,
            SelectedEdgeIDs: selectedEdges,
            PreviewPathD: this.previewPathD,
            SnapGuides: this.snapGuides,
        });

        this.renderMarquee();
        this.renderChromeOnly();
    }

    /** Idempotently releases all listeners, observers, and DOM nodes. */
    public Destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.interactions.Destroy();
        this.minimapEl.removeEventListener('click', this.onMinimapClickBound);
        this.resizeObserver?.disconnect();
        this.resizeObserver = null;
        for (const set of Object.values(this.listeners)) {
            set.clear();
        }
        this.hostElement.replaceChildren();
    }

    private createInteractionManager(): DiagramInteractionManager {
        return new DiagramInteractionManager(this.stageEl, this.rootEl, {
            GetDocument: () => this.store.Document,
            GetSelection: () => this.store.Selection,
            GetViewport: () => this.viewport,
            IsReadOnly: () => this.options.ReadOnly,
            IsPanMode: () => this.panMode,
            GetGridSize: () => this.options.GridSize,
            GetShowGrid: () => this.options.ShowGrid,
            GetRoutingStyle: () => this.options.RoutingStyle,
            SetViewport: (vp) => this.SetViewport(vp, true),
            RequestSelect: (next) => {
                this.Select(next);
            },
            OnElementActivated: (kind, id) => {
                this.emit('ElementActivated', new DiagramElementActivatedEventArgs(this, kind, id));
            },
            OnBeginNodeDrag: () => {
                this.store.BeginTransaction();
            },
            OnLiveNodeDrag: (positions, guides) => {
                this.snapGuides = guides;
                this.store.MoveNodes(positions, false);
                this.syncRouteObstacles();
                this.Render();
            },
            OnCommitNodeDrag: (moves) => {
                this.snapGuides = [];
                const before = new BeforeDiagramNodeMoveEventArgs(this, moves);
                this.emit('BeforeNodeMove', before);
                if (before.Cancel) {
                    this.store.CancelTransaction();
                    this.syncRouteObstacles();
                    this.Render();
                    return;
                }
                if (this.options.Controlled) {
                    this.store.CancelTransaction();
                } else {
                    this.store.CommitTransaction('move-nodes');
                }
                this.syncRouteObstacles();
                this.Render();
                this.emit('AfterNodeMove', new AfterDiagramNodeMoveEventArgs(this, moves));
                if (!this.options.Controlled) this.emitDocumentChanged('move-nodes');
            },
            OnCancelNodeDrag: () => {
                this.snapGuides = [];
                this.store.CancelTransaction();
                this.syncRouteObstacles();
                this.Render();
            },
            OnLiveGroupDrag: (groupID, position, memberPositions) => {
                this.store.UpdateGroup(groupID, { Position: position });
                if (memberPositions.size > 0) this.store.MoveNodes(memberPositions, false);
                this.syncRouteObstacles();
                this.Render();
            },
            OnCommitGroupDrag: (groupID, position, memberMoves) => {
                if (memberMoves.length > 0) {
                    const before = new BeforeDiagramNodeMoveEventArgs(this, memberMoves);
                    this.emit('BeforeNodeMove', before);
                    if (before.Cancel) {
                        this.store.CancelTransaction();
                        this.syncRouteObstacles();
                        this.Render();
                        return;
                    }
                }
                if (this.options.Controlled) {
                    this.store.CancelTransaction();
                } else {
                    this.store.UpdateGroup(groupID, { Position: position });
                    this.store.CommitTransaction('move-group');
                }
                this.syncRouteObstacles();
                this.Render();
                if (memberMoves.length > 0) this.emit('AfterNodeMove', new AfterDiagramNodeMoveEventArgs(this, memberMoves));
                if (!this.options.Controlled) this.emitDocumentChanged('move-group');
            },
            OnConnectPreview: (pathD) => {
                this.previewPathD = pathD;
                this.renderEdgesOnly();
            },
            OnRequestCreateEdge: (srcID, srcPort, srcSide, tgtID, tgtPort, tgtSide) => {
                this.createEdgeBetween(srcID, srcPort, srcSide, tgtID, tgtPort, tgtSide);
            },
            OnRequestDropStencil: (kind, canvasPoint) => {
                const stencil = this.options.Stencils.find((s) => s.Kind === kind) ?? DEFAULT_DIAGRAM_STENCILS[0]!;
                this.addNodeFromStencil(stencil, canvasPoint);
            },
            OnKeyboardConnectStateChanged: (sourceID) => {
                this.keyboardConnectSourceID = sourceID;
                const sourceKey = sourceID ? CanonicalDiagramKey(sourceID) : null;
                for (const child of Array.from(this.nodesLayerEl.children)) {
                    const el = child as HTMLElement;
                    const id = el.dataset['nodeId'];
                    const isSrc = Boolean(sourceKey && id && CanonicalDiagramKey(id) === sourceKey);
                    el.classList.toggle('mj-diagram-node--connect-source', isSrc);
                }
                this.renderChromeOnly();
            },
            OnRequestDeleteSelected: () => {
                this.DeleteSelected();
            },
            OnRequestUndo: () => {
                this.Undo();
            },
            OnRequestRedo: () => {
                this.Redo();
            },
            OnRequestCopy: () => {
                const copied = this.store.CopySelection();
                if (copied) this.announce(`Copied ${copied.Nodes.length} shape(s).`);
            },
            OnRequestPaste: () => {
                if (this.options.ReadOnly || !this.store.HasClipboard) return;
                const pasted = this.store.PasteClipboard();
                this.syncRouteObstacles();
                this.Render();
                this.emitDocumentChanged('paste');
                this.announce(`Pasted ${pasted.NodeIDs.length} shape(s).`);
            },
            OnRequestSelectAll: () => {
                this.store.SelectAll();
                this.Render();
                this.announce(`Selected all ${this.store.Selection.NodeIDs.length} shapes.`);
            },
            OnZoomIn: () => this.ZoomIn(),
            OnZoomOut: () => this.ZoomOut(),
            OnFitToView: () => this.FitToView(true),
            OnMarqueeChanged: (rect) => {
                this.marqueeRect = rect;
                this.renderMarquee();
            },
            Announce: (msg) => this.announce(msg),
        });
    }

    private createEdgeBetween(
        srcNodeID: string,
        srcPortID: string | undefined,
        srcSide: DiagramSide,
        tgtNodeID: string,
        tgtPortID: string | undefined,
        tgtSide: DiagramSide,
    ): void {
        const edge: DiagramEdge = {
            ID: CreateDiagramId('edge'),
            SourceNodeID: srcNodeID,
            SourcePortID: srcPortID,
            SourceSide: srcSide,
            TargetNodeID: tgtNodeID,
            TargetPortID: tgtPortID,
            TargetSide: tgtSide,
            Routing: this.options.RoutingStyle,
            EndMarker: 'arrow',
        };
        const before = new BeforeDiagramEdgeCreateEventArgs(this, edge);
        this.emit('BeforeEdgeCreate', before);
        if (before.Cancel) return;

        if (!this.options.Controlled) {
            this.store.AddEdge(edge);
            this.Render();
            this.emitDocumentChanged('add-edge');
        }
        this.emit('AfterEdgeCreate', new AfterDiagramEdgeCreateEventArgs(this, edge));
        this.announce('Created connector between shapes.');
    }

    private addNodeFromStencil(stencil: DiagramStencilDefinition, explicitCanvasPos?: DiagramPoint): void {
        if (this.options.ReadOnly) return;
        const pos = explicitCanvasPos ?? this.nextClickPlacementPoint(stencil.DefaultSize.Width, stencil.DefaultSize.Height);
        if (stencil.Kind === 'swimlane' || stencil.Kind === 'group') {
            this.store.AddGroup({
                ID: CreateDiagramId('group'),
                Kind: stencil.Kind === 'swimlane' ? 'swimlane' : 'group',
                Label: stencil.DefaultLabel,
                Position: pos,
                Size: { ...stencil.DefaultSize },
                AccentColor: stencil.AccentColor,
            });
            this.Render();
            this.emitDocumentChanged('add-group');
            this.announce(`Added ${stencil.Label}.`);
            return;
        }

        const nodeID = CreateDiagramId('node');
        const inputSide: DiagramSide = this.options.LayoutDirection === 'horizontal' ? 'left' : 'top';
        const outputSide: DiagramSide = this.options.LayoutDirection === 'horizontal' ? 'right' : 'bottom';
        const node: DiagramNode = {
            ID: nodeID,
            Kind: stencil.Kind,
            Label: stencil.DefaultLabel,
            Subtitle: stencil.DefaultSubtitle,
            AccentColor: stencil.AccentColor,
            Position: pos,
            Size: { ...stencil.DefaultSize },
            Ports: [
                { ID: `${nodeID}-in`, Direction: 'input', Side: inputSide, Multiple: true },
                { ID: `${nodeID}-out`, Direction: 'output', Side: outputSide, Multiple: true },
            ],
        };
        const before = new BeforeDiagramNodeAddEventArgs(this, node);
        this.emit('BeforeNodeAdd', before);
        if (before.Cancel) return;

        if (!this.options.Controlled) {
            this.store.AddNode(node);
            this.syncRouteObstacles();
            this.Select({ NodeIDs: [node.ID], EdgeIDs: [], GroupIDs: [] });
            this.emitDocumentChanged('add-node');
        }
        this.emit('AfterNodeAdd', new AfterDiagramNodeAddEventArgs(this, node));
        this.announce(`Added ${stencil.Label} shape.`);
    }

    private nextClickPlacementPoint(w: number, h: number): DiagramPoint {
        const { Width: vw, Height: vh } = this.getStageSize();
        const center = ScreenToCanvasPoint({ X: vw / 2, Y: vh / 2 }, this.viewport);
        const step = (this.clickAddIndex++ % CLICK_ADD_CASCADE_WRAP) * CLICK_ADD_CASCADE_PX;
        return { X: Math.round(center.X - w / 2 + step), Y: Math.round(center.Y - h / 2 + step) };
    }

    private syncRouteObstacles(): void {
        this.routeCache.SetObstacles(BuildDiagramObstacleRects(this.store.Document.Nodes));
    }

    private computeCachedRoutes(doc: DiagramDocument): DiagramIdMap<DiagramRouteResult> {
        const routes = new DiagramIdMap<DiagramRouteResult>();
        const nodeByID = new DiagramIdMap<DiagramNode>();
        for (const n of doc.Nodes) nodeByID.Set(n.ID, n);
        const occupiedLabels: DiagramRect[] = [];

        for (const edge of doc.Edges) {
            const srcNode = nodeByID.Get(edge.SourceNodeID);
            const tgtNode = nodeByID.Get(edge.TargetNodeID);
            if (!srcNode || !tgtNode) continue;
            const srcRect: DiagramRect = { X: srcNode.Position.X, Y: srcNode.Position.Y, Width: srcNode.Size.Width, Height: srcNode.Size.Height };
            const tgtRect: DiagramRect = { X: tgtNode.Position.X, Y: tgtNode.Position.Y, Width: tgtNode.Size.Width, Height: tgtNode.Size.Height };
            const src = ResolveEdgeEndpointGeometry(srcNode, srcRect, edge.SourcePortID, edge.SourceSide, 'output', this.options.LayoutDirection);
            const tgt = ResolveEdgeEndpointGeometry(tgtNode, tgtRect, edge.TargetPortID, edge.TargetSide, 'input', this.options.LayoutDirection);
            const labelSize = EstimateDiagramEdgeLabelSize(edge.Label);

            const routed = this.routeCache.GetOrCompute(edge.ID, srcNode.ID, tgtNode.ID, {
                Source: src.Point,
                SourceSide: src.Side,
                Target: tgt.Point,
                TargetSide: tgt.Side,
                Routing: edge.Routing ?? this.options.RoutingStyle,
                LabelWidth: labelSize.Width,
                LabelHeight: labelSize.Height || undefined,
                OccupiedLabelRects: occupiedLabels,
                Waypoints: edge.Waypoints,
            });
            routes.Set(edge.ID, routed);
            if (edge.Label) occupiedLabels.push(routed.LabelRect);
        }
        return routes;
    }

    private renderEdgesOnly(): void {
        const doc = this.store.Document;
        const routes = this.computeCachedRoutes(doc);
        RenderDiagramEdges(this.ownerDoc, this.edgesSvgEl, this.edgeLabelsEl, doc.Edges, routes, {
            MarkerPrefix: this.markerPrefix,
            SelectedEdgeIDs: new DiagramIdSet(this.store.Selection.EdgeIDs),
            PreviewPathD: this.previewPathD,
            SnapGuides: this.snapGuides,
        });
    }

    private renderMarquee(): void {
        if (!this.marqueeRect) {
            this.marqueeEl.hidden = true;
            return;
        }
        this.marqueeEl.hidden = false;
        this.marqueeEl.style.left = `${this.marqueeRect.X}px`;
        this.marqueeEl.style.top = `${this.marqueeRect.Y}px`;
        this.marqueeEl.style.width = `${this.marqueeRect.Width}px`;
        this.marqueeEl.style.height = `${this.marqueeRect.Height}px`;
    }

    private renderChromeOnly(): void {
        const doc = this.store.Document;
        const sel = this.store.Selection;
        const zoomPct = Math.round(this.viewport.Scale * 100);

        this.toolbarEl.hidden = !this.options.ShowToolbar;
        if (this.options.ShowToolbar) {
            RenderDiagramToolbar(this.ownerDoc, this.toolbarEl, {
                ZoomPercent: zoomPct,
                PanMode: this.panMode,
                ReadOnly: this.options.ReadOnly,
                ShowGrid: this.options.ShowGrid,
                ShowMinimap: this.options.ShowMinimap,
                RoutingStyle: this.options.RoutingStyle,
                LayoutDirection: this.options.LayoutDirection,
                CanUndo: this.store.CanUndo,
                CanRedo: this.store.CanRedo,
                SelectedNodeCount: sel.NodeIDs.length,
                OnZoomIn: () => this.ZoomIn(),
                OnZoomOut: () => this.ZoomOut(),
                OnFitToView: () => this.FitToView(true),
                OnTogglePanMode: (pan) => {
                    this.panMode = pan;
                    this.stageEl.classList.toggle('mj-diagram-stage--pan', pan);
                    this.renderChromeOnly();
                },
                OnAutoLayout: () => this.AutoLayout(),
                OnToggleDirection: () => this.AutoLayout(this.options.LayoutDirection === 'horizontal' ? 'vertical' : 'horizontal'),
                OnCycleRouting: () => this.cycleRoutingStyle(),
                OnToggleGrid: () => {
                    this.options.ShowGrid = !this.options.ShowGrid;
                    this.Render();
                },
                OnToggleMinimap: () => {
                    this.options.ShowMinimap = !this.options.ShowMinimap;
                    this.renderChromeOnly();
                },
                OnUndo: () => {
                    this.Undo();
                },
                OnRedo: () => {
                    this.Redo();
                },
                OnAlign: (align) => this.AlignSelected(align),
                OnDistribute: (axis) => this.DistributeSelected(axis),
            });
        }

        const showPalette = this.options.ShowPalette && !this.options.ReadOnly;
        this.paletteEl.hidden = !showPalette;
        if (showPalette) {
            RenderDiagramPalette(this.ownerDoc, this.paletteEl, this.options.Stencils, (s) => this.addNodeFromStencil(s));
        }

        this.minimapEl.hidden = !this.options.ShowMinimap;
        if (this.options.ShowMinimap) {
            const { Width: vw, Height: vh } = this.getStageSize();
            this.minimapTransform = RenderDiagramMinimap(
                this.ownerDoc,
                this.minimapEl,
                doc,
                new DiagramIdSet(sel.NodeIDs),
                this.viewport,
                vw,
                vh,
            );
        }

        this.statusBarEl.hidden = !this.options.ShowStatusBar;
        if (this.options.ShowStatusBar) {
            RenderDiagramStatusBar(this.ownerDoc, this.statusBarEl, {
                NodeCount: doc.Nodes.length,
                EdgeCount: doc.Edges.length,
                GroupCount: doc.Groups.length,
                SelectedCount: sel.NodeIDs.length + sel.EdgeIDs.length + sel.GroupIDs.length,
                ZoomPercent: zoomPct,
                RoutingStyle: this.options.RoutingStyle,
                HintText: this.keyboardConnectSourceID ? 'Connect mode: click or focus target & press Enter' : null,
            });
        }
    }

    private cycleRoutingStyle(): void {
        const order: DiagramEdgeRouting[] = ['orthogonal', 'curved', 'straight'];
        const next = order[(order.indexOf(this.options.RoutingStyle) + 1) % order.length]!;
        this.options.RoutingStyle = next;
        this.routeCache.InvalidateAll();
        this.Render();
        this.announce(`Switched connector routing to ${next}.`);
    }

    private applyViewportTransform(): void {
        this.worldEl.style.transform = `translate(${this.viewport.X}px, ${this.viewport.Y}px) scale(${this.viewport.Scale})`;
        const scaledGrid = Math.max(8, Math.round(this.options.GridSize * this.viewport.Scale * 100) / 100);
        this.stageEl.style.setProperty('--mj-diagram-grid-size', `${scaledGrid}px`);
        this.stageEl.style.setProperty('--mj-diagram-grid-x', `${Math.round(this.viewport.X)}px`);
        this.stageEl.style.setProperty('--mj-diagram-grid-y', `${Math.round(this.viewport.Y)}px`);
    }

    private zoomAroundCenter(nextScale: number): void {
        const { Width: vw, Height: vh } = this.getStageSize();
        const clamped = Math.round(Math.max(DEFAULT_MIN_FIT_SCALE, Math.min(DEFAULT_MAX_ZOOM_SCALE, nextScale)) * 1000) / 1000;
        const centerWorld = ScreenToCanvasPoint({ X: vw / 2, Y: vh / 2 }, this.viewport);
        this.SetViewport({
            X: Math.round(vw / 2 - centerWorld.X * clamped),
            Y: Math.round(vh / 2 - centerWorld.Y * clamped),
            Scale: clamped,
        });
    }

    private handleMinimapClick(event: MouseEvent): void {
        if (!this.minimapTransform) return;
        const worldCenter = MinimapClientPointToCanvasCenter(
            event.clientX,
            event.clientY,
            this.minimapEl.getBoundingClientRect(),
            this.minimapTransform,
        );
        const { Width: vw, Height: vh } = this.getStageSize();
        this.SetViewport({
            X: Math.round(vw / 2 - worldCenter.X * this.viewport.Scale),
            Y: Math.round(vh / 2 - worldCenter.Y * this.viewport.Scale),
            Scale: this.viewport.Scale,
        });
    }

    private getStageSize(): { Width: number; Height: number } {
        const w = this.stageEl.clientWidth;
        const h = this.stageEl.clientHeight;
        return {
            Width: w > 0 ? w : FALLBACK_STAGE_WIDTH_PX,
            Height: h > 0 ? h : FALLBACK_STAGE_HEIGHT_PX,
        };
    }

    private setupResizeObserver(): void {
        if (typeof ResizeObserver === 'undefined') return;
        this.resizeObserver = new ResizeObserver(() => {
            if (!this.destroyed) this.renderChromeOnly();
        });
        this.resizeObserver.observe(this.stageEl);
    }

    private emitDocumentChanged(reason: string): void {
        this.emit('DocumentChanged', new DiagramDocumentChangedEventArgs(this, this.store.Document, reason));
    }

    private emit<K extends keyof DiagramCanvasEventMap>(eventName: K, args: DiagramCanvasEventMap[K]): void {
        for (const handler of [...this.listeners[eventName]]) {
            handler(args);
        }
    }

    private announce(message: string): void {
        this.liveRegionEl.textContent = message;
    }
}
