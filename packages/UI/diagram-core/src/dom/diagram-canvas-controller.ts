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
import { CanonicalDiagramKey, CloneDiagramValue, CreateDiagramId, DiagramIdMap, DiagramIdSet, DiagramIdsEqual } from '../ids.js';
import {
    AlignDiagramNodes,
    DistributeDiagramNodes,
    EstimateDiagramEdgeLabelSize,
} from '../layout.js';
import {
    CompareDiagramOrder,
    DiagramPaintComparator,
    EditableDiagramLayers,
    NormalizeDiagramDocument,
    ValidateDiagramDocument,
} from '../model-validation.js';
import {
    ComputeDiagramOperationCandidate,
    ComputeDiagramRevision,
    type DiagramOperation,
    type DiagramOperationResult,
} from '../operations.js';
import {
    BuildDiagramObstacleRects,
    ComputeDiagramRoutes,
    DiagramRouteCache,
    ResolveDiagramSolidObstacleRects,
    ResolveEdgeEndpointGeometry,
    ValidateDiagramConnection,
    type DiagramRouteResult,
} from '../routing.js';
import {
    AfterDiagramDeleteEventArgs,
    AfterDiagramEdgeCreateEventArgs,
    AfterDiagramGroupAddEventArgs,
    AfterDiagramGroupMoveEventArgs,
    AfterDiagramNodeAddEventArgs,
    AfterDiagramNodeMoveEventArgs,
    AfterDiagramSelectionChangeEventArgs,
    BeforeDiagramDeleteEventArgs,
    BeforeDiagramDocumentMutationEventArgs,
    BeforeDiagramEdgeCreateEventArgs,
    BeforeDiagramGroupAddEventArgs,
    BeforeDiagramGroupMoveEventArgs,
    BeforeDiagramNodeAddEventArgs,
    BeforeDiagramNodeMoveEventArgs,
    BeforeDiagramSelectionChangeEventArgs,
    DIAGRAM_SCHEMA_VERSION,
    DiagramDocumentChangedEventArgs,
    DiagramElementActivatedEventArgs,
    DiagramViewportChangedEventArgs,
    type DiagramAlignment,
    type DiagramAnnotation,
    type DiagramDistributionAxis,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramEdgeRouting,
    type DiagramGroup,
    type DiagramGroupMoveDelta,
    type DiagramLayer,
    type DiagramLayoutDirection,
    type DiagramNode,
    type DiagramNodeMoveDelta,
    type DiagramPage,
    type DiagramPoint,
    type DiagramRect,
    type DiagramSelection,
    type DiagramSide,
    type DiagramSnapGuide,
    type DiagramViewport,
} from '../types.js';
import {
    ComputeCanvasClickPlacement,
    ComputeDocumentBounds,
    ComputeFitViewport,
    DEFAULT_MAX_FIT_SCALE,
    DEFAULT_MAX_ZOOM_SCALE,
    DEFAULT_MIN_FIT_SCALE,
    ScreenToCanvasPoint,
} from '../viewport.js';
import { CreateHtmlElement, CreateSvgElement, CreateUniqueDomPrefix } from './dom-helpers.js';
import { RenderDiagramEdges } from './edge-layer-renderer.js';
import { DiagramInteractionManager, type DiagramAnnotationMoveDelta } from './interaction-manager.js';
import { MinimapClientPointToCanvasCenter, RenderDiagramMinimap, type DiagramMinimapTransform } from './minimap-renderer.js';
import { RenderDiagramAnnotations, type DiagramCardSlotRenderer } from './rich-stencils.js';
import {
    ComputeDiagramDomGroupHeaderHeight,
    RenderDiagramGroups,
    RenderDiagramNodes,
    type DiagramNodeCustomRenderer,
} from './stencil-renderer.js';
import {
    DEFAULT_DIAGRAM_STENCILS,
    GetDiagramStencilKey,
    RenderDiagramPageTabs,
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
/** Default FitToView viewport padding (px) inside the interactive stage. */
const STAGE_FIT_PADDING_PX = 56;

/** Typed event map emitted synchronously by `MJDiagramCanvasController`. */
export interface DiagramCanvasEventMap {
    BeforeSelectionChange: BeforeDiagramSelectionChangeEventArgs<MJDiagramCanvasController>;
    AfterSelectionChange: AfterDiagramSelectionChangeEventArgs<MJDiagramCanvasController>;
    BeforeNodeMove: BeforeDiagramNodeMoveEventArgs<MJDiagramCanvasController>;
    AfterNodeMove: AfterDiagramNodeMoveEventArgs<MJDiagramCanvasController>;
    BeforeGroupMove: BeforeDiagramGroupMoveEventArgs<MJDiagramCanvasController>;
    AfterGroupMove: AfterDiagramGroupMoveEventArgs<MJDiagramCanvasController>;
    BeforeEdgeCreate: BeforeDiagramEdgeCreateEventArgs<MJDiagramCanvasController>;
    AfterEdgeCreate: AfterDiagramEdgeCreateEventArgs<MJDiagramCanvasController>;
    BeforeNodeAdd: BeforeDiagramNodeAddEventArgs<MJDiagramCanvasController>;
    AfterNodeAdd: AfterDiagramNodeAddEventArgs<MJDiagramCanvasController>;
    BeforeGroupAdd: BeforeDiagramGroupAddEventArgs<MJDiagramCanvasController>;
    AfterGroupAdd: AfterDiagramGroupAddEventArgs<MJDiagramCanvasController>;
    BeforeDelete: BeforeDiagramDeleteEventArgs<MJDiagramCanvasController>;
    AfterDelete: AfterDiagramDeleteEventArgs<MJDiagramCanvasController>;
    BeforeDocumentMutation: BeforeDiagramDocumentMutationEventArgs<MJDiagramCanvasController>;
    DocumentChanged: DiagramDocumentChangedEventArgs<MJDiagramCanvasController>;
    ViewportChanged: DiagramViewportChangedEventArgs<MJDiagramCanvasController>;
    ElementActivated: DiagramElementActivatedEventArgs<MJDiagramCanvasController>;
    AnnotationActivated: { AnnotationID: string; Source: MJDiagramCanvasController };
    PageChanged: { PageID: string; PreviousPageID: string; Source: MJDiagramCanvasController };
    OperationsRequested: {
        Operations: readonly DiagramOperation[];
        ProposedDocument: DiagramDocument;
        Reason: string;
        Source: MJDiagramCanvasController;
    };
}

/** Configuration options for mounting `MJDiagramCanvasController`. */
export interface DiagramCanvasOptions {
    Document: DiagramDocument;
    /** Optional initial active page ID for multi-page documents (defaults to first page in order). */
    ActivePageID?: string;
    /** When true, host owns document persistence; mutations emit proposed events without mutating internal state. */
    Controlled?: boolean;
    ReadOnly?: boolean;
    ShowToolbar?: boolean;
    ShowPalette?: boolean;
    ShowMinimap?: boolean;
    ShowGrid?: boolean;
    ShowStatusBar?: boolean;
    /** Show bottom page navigation tabs (defaults to automatic when document has multiple pages). */
    ShowPageTabs?: boolean;
    GridSize?: number;
    RoutingStyle?: DiagramEdgeRouting;
    LayoutDirection?: DiagramLayoutDirection;
    AutoFitOnMount?: boolean;
    AriaLabel?: string;
    Stencils?: readonly DiagramStencilDefinition[];
    RenderCustomNode?: DiagramNodeCustomRenderer;
    RenderCardSlot?: DiagramCardSlotRenderer;
    /** Optional host callback to configure stencil nodes requiring host references (e.g. `'page-reference'`, `'card'`). */
    ConfigureStencilNode?: (stencil: DiagramStencilDefinition, node: DiagramNode) => DiagramNode | null;
}

type EventListenerMap = { [K in keyof DiagramCanvasEventMap]: Set<(args: DiagramCanvasEventMap[K]) => void> };

interface ExplicitHostOverrides {
    GridSize?: number;
    ShowGrid?: boolean;
    RoutingStyle?: DiagramEdgeRouting;
    LayoutDirection?: DiagramLayoutDirection;
    AriaLabel?: string;
}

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
        BeforeGroupMove: new Set(),
        AfterGroupMove: new Set(),
        BeforeEdgeCreate: new Set(),
        AfterEdgeCreate: new Set(),
        BeforeNodeAdd: new Set(),
        AfterNodeAdd: new Set(),
        BeforeGroupAdd: new Set(),
        AfterGroupAdd: new Set(),
        BeforeDelete: new Set(),
        AfterDelete: new Set(),
        BeforeDocumentMutation: new Set(),
        DocumentChanged: new Set(),
        ViewportChanged: new Set(),
        ElementActivated: new Set(),
        AnnotationActivated: new Set(),
        PageChanged: new Set(),
        OperationsRequested: new Set(),
    };

    private hostOverrides: ExplicitHostOverrides;
    private hostShowGridPriority: 'fallback' | 'override' = 'fallback';
    private pendingControlledShowGridRequest: { DocID: string; ShowGrid: boolean } | null = null;
    private readOnlyLocalShowGrid: boolean | null = null;
    private options: Required<
        Pick<
            DiagramCanvasOptions,
            | 'Controlled'
            | 'ReadOnly'
            | 'ShowToolbar'
            | 'ShowPalette'
            | 'ShowMinimap'
            | 'ShowGrid'
            | 'ShowStatusBar'
            | 'GridSize'
            | 'RoutingStyle'
            | 'LayoutDirection'
            | 'AutoFitOnMount'
            | 'AriaLabel'
        >
    > & {
        ShowPageTabs?: boolean;
        Stencils: readonly DiagramStencilDefinition[];
        RenderCustomNode?: DiagramNodeCustomRenderer;
        RenderCardSlot?: DiagramCardSlotRenderer;
        ConfigureStencilNode?: (stencil: DiagramStencilDefinition, node: DiagramNode) => DiagramNode | null;
    };

    private activePageID: string;
    private viewport: DiagramViewport = { X: 0, Y: 0, Scale: 1 };
    private panMode = false;
    private previewPathD: string | null = null;
    private snapGuides: DiagramSnapGuide[] = [];
    private marqueeRect: DiagramRect | null = null;
    private keyboardConnectSourceID: string | null = null;
    private minimapTransform: DiagramMinimapTransform | null = null;
    private clickAddIndex = 0;
    private destroyed = false;
    private documentVersion = 0;
    private committingGesture = false;
    private pendingHistoryTransition: {
        Kind: 'undo' | 'redo';
        ExpectedDocumentJson: string;
        BeforeArgs: BeforeDiagramDocumentMutationEventArgs<MJDiagramCanvasController>;
    } | null = null;
    private pendingExplicitLayoutDirection: {
        Direction: DiagramLayoutDirection;
        ExpectedDocumentJson: string;
        BeforeArgs: BeforeDiagramDocumentMutationEventArgs<MJDiagramCanvasController>;
        PreviousOverride?: DiagramLayoutDirection;
        AppliedOverride: boolean;
    } | null = null;

    private readonly rootEl: HTMLElement;
    private readonly toolbarEl: HTMLElement;
    private readonly paletteEl: HTMLElement;
    private readonly stageEl: HTMLElement;
    private readonly worldEl: HTMLElement;
    private readonly groupsLayerEl: HTMLElement;
    private readonly edgesSvgEl: SVGSVGElement;
    private readonly edgeLabelsEl: HTMLElement;
    private readonly nodesLayerEl: HTMLElement;
    private readonly annotationsLayerEl: HTMLElement;
    private readonly marqueeEl: HTMLElement;
    private readonly minimapEl: HTMLElement;
    private readonly pageTabsEl: HTMLElement;
    private readonly statusBarEl: HTMLElement;
    private readonly liveRegionEl: HTMLElement;
    private interactions: DiagramInteractionManager | null = null;
    private resizeObserver: ResizeObserver | null = null;
    private readonly onMinimapClickBound = (e: MouseEvent): void => this.handleMinimapClick(e);

    public constructor(private readonly hostElement: HTMLElement, options: DiagramCanvasOptions) {
        this.ownerDoc = hostElement.ownerDocument;
        this.store = new DiagramDocumentStore(options.Document);
        this.hostOverrides = {
            GridSize: options.GridSize,
            ShowGrid: options.ShowGrid,
            RoutingStyle: options.RoutingStyle,
            LayoutDirection: options.LayoutDirection,
            AriaLabel: options.AriaLabel,
        };
        this.hostShowGridPriority = 'fallback';
        this.options = {
            Controlled: options.Controlled ?? false,
            ReadOnly: options.ReadOnly ?? false,
            ShowToolbar: options.ShowToolbar ?? true,
            ShowPalette: options.ShowPalette ?? !options.ReadOnly,
            ShowMinimap: options.ShowMinimap ?? true,
            ShowGrid: this.resolveShowGrid(options.Document),
            ShowStatusBar: options.ShowStatusBar ?? true,
            ShowPageTabs: options.ShowPageTabs,
            GridSize: this.resolveGridSize(options.Document),
            RoutingStyle: this.resolveRoutingStyle(options.Document),
            LayoutDirection: this.resolveLayoutDirection(options.Document),
            AutoFitOnMount: options.AutoFitOnMount ?? true,
            AriaLabel: this.resolveAriaLabel(options.Document),
            Stencils: options.Stencils ?? DEFAULT_DIAGRAM_STENCILS,
            RenderCustomNode: options.RenderCustomNode,
            RenderCardSlot: options.RenderCardSlot,
            ConfigureStencilNode: options.ConfigureStencilNode,
        };
        this.activePageID = this.resolveValidPageID(options.ActivePageID);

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
        this.edgesSvgEl = CreateSvgElement(this.ownerDoc, 'svg', { class: 'mj-diagram-edges-svg' });
        this.edgeLabelsEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-edge-labels');
        this.nodesLayerEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-nodes-layer');
        this.annotationsLayerEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-annotations-layer');
        this.marqueeEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-marquee');
        this.marqueeEl.hidden = true;
        this.minimapEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-minimap');
        this.pageTabsEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-page-tabs');
        this.statusBarEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-statusbar');
        this.liveRegionEl = CreateHtmlElement(this.ownerDoc, 'div', 'mj-diagram-sr-only');
        this.liveRegionEl.setAttribute('aria-live', 'polite');
        this.liveRegionEl.setAttribute('aria-atomic', 'true');

        this.worldEl.append(this.groupsLayerEl, this.edgesSvgEl, this.edgeLabelsEl, this.nodesLayerEl, this.annotationsLayerEl);
        this.stageEl.append(this.toolbarEl, this.worldEl, this.marqueeEl, this.minimapEl);
        bodyEl.append(this.paletteEl, this.stageEl);
        this.rootEl.append(bodyEl, this.pageTabsEl, this.statusBarEl, this.liveRegionEl);
        this.hostElement.replaceChildren(this.rootEl);

        // Exception-safe mount: if initial render throws (e.g. custom node renderer), clean up all listeners/observers
        try {
            this.syncRouteObstacles();
            if (this.options.AutoFitOnMount && this.store.Document.Nodes.length > 0) {
                this.FitToView(false);
            } else {
                this.Render();
            }
            this.minimapEl.addEventListener('click', this.onMinimapClickBound);
            this.interactions = this.createInteractionManager();
            this.setupResizeObserver();
        } catch (err) {
            this.Destroy();
            throw err;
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

    public get ActivePageID(): string {
        return this.activePageID;
    }

    public GetPages(): readonly DiagramPage[] {
        return [...(this.store.Document.Pages ?? [])];
    }

    public GetActivePageLayers(): readonly DiagramLayer[] {
        return (this.store.Document.Layers ?? []).filter((l) => DiagramIdsEqual(l.PageID, this.activePageID));
    }

    /** Switches the active page shown on the canvas, aborting any active gesture and updating routes. */
    public SetActivePage(pageID: string): boolean {
        if (this.destroyed) return false;
        const target = (this.store.Document.Pages ?? []).find((p) => DiagramIdsEqual(p.ID, pageID));
        if (!target) return false;
        if (DiagramIdsEqual(target.ID, this.activePageID)) return true;
        this.applyPageTransition(target, true);
        return true;
    }

    private applyPageTransition(target: DiagramPage, renderNow: boolean): void {
        this.abortGestureAndTransaction();
        const prev = this.activePageID;
        this.activePageID = target.ID;
        this.store.ClearSelection();
        this.routeCache.InvalidateAll();
        this.syncRouteObstacles();
        if (renderNow) {
            this.Render();
            if (!this.destroyed) {
                this.emit('PageChanged', { PageID: target.ID, PreviousPageID: prev, Source: this });
                this.announce(`Switched to page ${target.Name}.`);
            }
        }
    }

    /**
     * Evaluates and dispatches one or more unified L0 `DiagramOperation` commands.
     * In `Controlled` mode emits `BeforeDocumentMutation` and `OperationsRequested` without mutating internal state.
     */
    public DispatchOperations(
        operations: readonly DiagramOperation[],
        reason: string = 'operations',
    ): DiagramOperationResult {
        const rev = ComputeDiagramRevision(this.store.Document);
        if (this.destroyed || this.options.ReadOnly) {
            return {
                Success: false,
                Code: 'permission-denied',
                Message: this.destroyed ? 'Canvas controller is destroyed' : 'Diagram canvas is read-only',
                FailedIndex: 0,
                Revision: rev,
            };
        }
        this.abortGestureAndTransaction();
        const candidate = ComputeDiagramOperationCandidate(this.store.Document, operations, {
            ExpectedRevision: rev,
            CanEdit: true,
        });
        if (!candidate.Success) return candidate;

        this.pendingHistoryTransition = null;
        this.pendingExplicitLayoutDirection = null;
        const versionBefore = this.documentVersion;
        const before = new BeforeDiagramDocumentMutationEventArgs(
            this,
            reason,
            CloneDiagramValue(candidate.Document),
            this.store.Selection,
        );
        this.emit('BeforeDocumentMutation', before);
        if (before.Cancel || this.destroyed || this.options.ReadOnly || this.documentVersion !== versionBefore) {
            return {
                Success: false,
                Code: 'permission-denied',
                Message: 'Operation was canceled by host listener',
                FailedIndex: 0,
                Revision: rev,
            };
        }
        this.emit('OperationsRequested', {
            Operations: operations,
            ProposedDocument: CloneDiagramValue(candidate.Document),
            Reason: reason,
            Source: this,
        });
        if (this.destroyed || this.options.ReadOnly) {
            return {
                Success: false,
                Code: 'permission-denied',
                Message: this.destroyed
                    ? 'Canvas controller was destroyed by host listener'
                    : 'Diagram canvas became read-only during host listener',
                FailedIndex: 0,
                Revision: rev,
            };
        }
        if (this.options.Controlled) return candidate;
        if (this.documentVersion !== versionBefore) {
            return {
                Success: false,
                Code: 'permission-denied',
                Message: 'Operation was superseded by host listener',
                FailedIndex: 0,
                Revision: rev,
            };
        }

        const prevPageID = this.activePageID;
        this.store.ApplyPreparedDocument(candidate.Document, reason);
        this.documentVersion++;
        const postCommitVersion = this.documentVersion;
        const nextPageID = this.resolveValidPageID(this.activePageID);
        const pageChanged = !DiagramIdsEqual(nextPageID, prevPageID);
        this.activePageID = nextPageID;
        if (pageChanged) this.store.ClearSelection();
        else this.pruneSelectionToVisiblePage();
        this.refreshDocumentDerivedSettings();
        this.routeCache.InvalidateAll();
        this.syncRouteObstacles();
        this.Render();
        if (pageChanged && !this.destroyed && this.documentVersion === postCommitVersion) {
            this.emit('PageChanged', { PageID: nextPageID, PreviousPageID: prevPageID, Source: this });
        }
        if (!this.destroyed && this.documentVersion === postCommitVersion) {
            this.emitDocumentChanged(reason);
        }
        return candidate;
    }

    /** Toggles the collapsed state of a group/swimlane through the unified operation pipeline. */
    public ToggleGroupCollapse(groupID: string): boolean {
        const group = this.store.Document.Groups.find((g) => DiagramIdsEqual(g.ID, groupID));
        if (!group) return false;
        const collapsing = !group.Collapsed;
        const res = this.DispatchOperations(
            [{ Type: 'update_group', GroupID: group.ID, Changes: { Collapsed: collapsing } }],
            'toggle-group-collapse',
        );
        return res.Success;
    }

    private pruneSelectionToVisiblePage(): void {
        const sel = this.store.Selection;
        const curAnns = sel.AnnotationIDs ?? [];
        if (
            sel.NodeIDs.length === 0 &&
            sel.EdgeIDs.length === 0 &&
            sel.GroupIDs.length === 0 &&
            curAnns.length === 0
        ) {
            return;
        }
        const visible = this.getVisiblePageDocument(this.store.Document);
        const visNodes = new DiagramIdSet(visible.Nodes.map((n) => n.ID));
        const visEdges = new DiagramIdSet(visible.Edges.map((e) => e.ID));
        const visGroups = new DiagramIdSet(visible.Groups.map((g) => g.ID));
        const visAnns = new DiagramIdSet((visible.Annotations ?? []).map((a) => a.ID));
        const nextNodes = sel.NodeIDs.filter((id) => visNodes.Has(id));
        const nextEdges = sel.EdgeIDs.filter((id) => visEdges.Has(id));
        const nextGroups = sel.GroupIDs.filter((id) => visGroups.Has(id));
        const nextAnns = curAnns.filter((id) => visAnns.Has(id));
        if (
            nextNodes.length !== sel.NodeIDs.length ||
            nextEdges.length !== sel.EdgeIDs.length ||
            nextGroups.length !== sel.GroupIDs.length ||
            nextAnns.length !== curAnns.length
        ) {
            this.store.Select({
                NodeIDs: nextNodes,
                EdgeIDs: nextEdges,
                GroupIDs: nextGroups,
                ...(sel.AnnotationIDs !== undefined ? { AnnotationIDs: nextAnns } : {}),
            });
        }
    }

    /** Toggles a layer's visibility through the unified operation pipeline. */
    public SetLayerVisibility(layerID: string, visible: boolean): DiagramOperationResult {
        const layer = (this.store.Document.Layers ?? []).find((l) => DiagramIdsEqual(l.ID, layerID));
        if (!layer) {
            return {
                Success: false,
                Code: 'not-found',
                Message: `Layer "${layerID}" not found`,
                FailedIndex: 0,
                Revision: ComputeDiagramRevision(this.store.Document),
            };
        }
        return this.DispatchOperations(
            [{ Type: 'upsert_layer', Layer: { ...layer, Visible: visible } }],
            'set-layer-visibility',
        );
    }

    /** Toggles a layer's lock state through the unified operation pipeline. */
    public SetLayerLocked(layerID: string, locked: boolean): DiagramOperationResult {
        const layer = (this.store.Document.Layers ?? []).find((l) => DiagramIdsEqual(l.ID, layerID));
        if (!layer) {
            return {
                Success: false,
                Code: 'not-found',
                Message: `Layer "${layerID}" not found`,
                FailedIndex: 0,
                Revision: ComputeDiagramRevision(this.store.Document),
            };
        }
        return this.DispatchOperations(
            [{ Type: 'upsert_layer', Layer: { ...layer, Locked: locked } }],
            'set-layer-locked',
        );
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

    /**
     * Replaces the rendered diagram document, aborting any active gesture first.
     * In `Controlled: true` mode, passing `PreserveHistory: true` records edits on the
     * undo stack and advances undo/redo transitions cleanly when acknowledging `Undo()`/`Redo()`.
     */
    public SetDocument(
        document: DiagramDocument,
        options?: {
            PreserveHistory?: boolean;
            AutoFit?: boolean;
            HistoryAction?: 'record' | 'undo' | 'redo' | 'none';
        },
    ): void {
        if (this.destroyed) return;
        this.documentVersion++;
        if (!this.committingGesture) {
            this.abortGestureAndTransaction();
        }

        const sameDocument = CanonicalDiagramKey(this.store.Document.ID) === CanonicalDiagramKey(document.ID);
        if (!sameDocument) {
            this.readOnlyLocalShowGrid = null;
            this.pendingControlledShowGridRequest = null;
        } else if (
            this.pendingControlledShowGridRequest !== null &&
            DiagramIdsEqual(document.ID, this.pendingControlledShowGridRequest.DocID) &&
            document.ShowGrid === this.pendingControlledShowGridRequest.ShowGrid
        ) {
            if (this.hostShowGridPriority === 'override' && this.hostOverrides.ShowGrid !== undefined) {
                this.hostShowGridPriority = 'fallback';
            }
            this.pendingControlledShowGridRequest = null;
        }
        const explicitAction = options?.HistoryAction;
        const pending = this.pendingHistoryTransition;
        const pendingLayout = this.pendingExplicitLayoutDirection;
        this.pendingHistoryTransition = null;
        this.pendingExplicitLayoutDirection = null;
        const incomingJson = serializeDiagramDocumentForHistory(document);

        if (
            pendingLayout !== null &&
            !pendingLayout.BeforeArgs.Cancel &&
            sameDocument &&
            this.hostOverrides.LayoutDirection !== undefined &&
            document.Direction === pendingLayout.Direction &&
            incomingJson === pendingLayout.ExpectedDocumentJson
        ) {
            pendingLayout.PreviousOverride = this.hostOverrides.LayoutDirection;
            pendingLayout.AppliedOverride = true;
            this.hostOverrides.LayoutDirection = pendingLayout.Direction;
        }

        if (explicitAction === 'undo' || explicitAction === 'redo') {
            this.store.ApplyControlledHistoryTransition(explicitAction, document);
        } else if (explicitAction === 'record') {
            this.store.ReplaceDocument(document, { PreserveHistory: true, RecordInHistory: true });
        } else if (explicitAction === 'none') {
            this.store.ReplaceDocument(document, { PreserveHistory: true, RecordInHistory: false });
        } else if (options?.PreserveHistory) {
            const matchesPendingHistory =
                pending !== null &&
                !pending.BeforeArgs.Cancel &&
                incomingJson === pending.ExpectedDocumentJson;
            if (matchesPendingHistory && pending) {
                this.store.ApplyControlledHistoryTransition(pending.Kind, document);
            } else if (this.options.Controlled) {
                const changed =
                    this.store.HasActiveTransaction ||
                    incomingJson !== serializeDiagramDocumentForHistory(this.store.Document);
                this.store.ReplaceDocument(document, { PreserveHistory: true, RecordInHistory: changed });
            } else {
                this.store.ReplaceDocument(document, { PreserveHistory: true, RecordInHistory: false });
            }
        } else {
            this.store.ReplaceDocument(document, { PreserveHistory: false });
        }

        const prevPageID = this.activePageID;
        if (!sameDocument) {
            // Switching to a different diagram ID tears down cached DOM nodes/edges so no stateful inputs carry across documents
            this.clearRenderedWorldLayers();
            this.activePageID = this.resolveValidPageID(undefined);
        } else {
            this.activePageID = this.resolveValidPageID(this.activePageID);
        }
        const pageChanged = !DiagramIdsEqual(this.activePageID, prevPageID);
        if (pageChanged) {
            this.store.ClearSelection();
        } else {
            this.pruneSelectionToVisiblePage();
        }

        const versionAtRender = this.documentVersion;
        this.refreshDocumentDerivedSettings();
        this.routeCache.InvalidateAll();
        this.syncRouteObstacles();
        if (options?.AutoFit) {
            this.FitToView(false);
        } else {
            this.Render();
        }
        if (pageChanged && sameDocument && !this.destroyed && this.documentVersion === versionAtRender) {
            this.emit('PageChanged', { PageID: this.activePageID, PreviousPageID: prevPageID, Source: this });
        }
    }

    /** Updates controller display/mode options without recreating DOM listeners. */
    public UpdateOptions(partial: Partial<Omit<DiagramCanvasOptions, 'Document'>>): void {
        if (this.destroyed) return;
        const requestedTargetPage =
            partial.ActivePageID !== undefined
                ? (this.store.Document.Pages ?? []).find((p) => DiagramIdsEqual(p.ID, partial.ActivePageID))
                : undefined;
        const pageChanging = requestedTargetPage !== undefined && !DiagramIdsEqual(requestedTargetPage.ID, this.activePageID);
        const modeChanging =
            (partial.ReadOnly !== undefined && partial.ReadOnly !== this.options.ReadOnly) ||
            (partial.Controlled !== undefined && partial.Controlled !== this.options.Controlled);
        if (modeChanging || pageChanging) {
            this.abortGestureAndTransaction();
        }

        if ('GridSize' in partial) this.hostOverrides.GridSize = partial.GridSize;
        if ('ShowGrid' in partial) {
            this.hostOverrides.ShowGrid = partial.ShowGrid;
            this.hostShowGridPriority = partial.ShowGrid !== undefined ? 'override' : 'fallback';
            this.pendingControlledShowGridRequest = null;
            this.readOnlyLocalShowGrid = null;
        }
        if ('RoutingStyle' in partial) this.hostOverrides.RoutingStyle = partial.RoutingStyle;
        if ('LayoutDirection' in partial) this.hostOverrides.LayoutDirection = partial.LayoutDirection;
        if ('AriaLabel' in partial) this.hostOverrides.AriaLabel = partial.AriaLabel;

        const prevRouting = this.options.RoutingStyle;
        const leavingReadOnly = this.options.ReadOnly && partial.ReadOnly === false;
        if (leavingReadOnly) {
            this.readOnlyLocalShowGrid = null;
        }
        const doc = this.store.Document;
        this.options = {
            ...this.options,
            Controlled: partial.Controlled ?? this.options.Controlled,
            ReadOnly: partial.ReadOnly ?? this.options.ReadOnly,
            ShowToolbar: partial.ShowToolbar ?? this.options.ShowToolbar,
            ShowPalette: partial.ShowPalette ?? this.options.ShowPalette,
            ShowMinimap: partial.ShowMinimap ?? this.options.ShowMinimap,
            ShowGrid: 'ShowGrid' in partial || leavingReadOnly ? this.resolveShowGrid(doc) : this.options.ShowGrid,
            ShowStatusBar: partial.ShowStatusBar ?? this.options.ShowStatusBar,
            ShowPageTabs: 'ShowPageTabs' in partial ? partial.ShowPageTabs : this.options.ShowPageTabs,
            AutoFitOnMount: partial.AutoFitOnMount ?? this.options.AutoFitOnMount,
            Stencils: partial.Stencils ?? this.options.Stencils,
            RenderCustomNode: 'RenderCustomNode' in partial ? partial.RenderCustomNode : this.options.RenderCustomNode,
            RenderCardSlot: 'RenderCardSlot' in partial ? partial.RenderCardSlot : this.options.RenderCardSlot,
            ConfigureStencilNode:
                'ConfigureStencilNode' in partial ? partial.ConfigureStencilNode : this.options.ConfigureStencilNode,
            GridSize: 'GridSize' in partial ? this.resolveGridSize(doc) : this.options.GridSize,
            RoutingStyle: 'RoutingStyle' in partial ? this.resolveRoutingStyle(doc) : this.options.RoutingStyle,
            LayoutDirection: 'LayoutDirection' in partial ? this.resolveLayoutDirection(doc) : this.options.LayoutDirection,
            AriaLabel: 'AriaLabel' in partial ? this.resolveAriaLabel(doc) : this.options.AriaLabel,
        };
        const prevPageID = this.activePageID;
        if (pageChanging && requestedTargetPage) {
            this.applyPageTransition(requestedTargetPage, false);
        }
        this.syncAriaLabels();
        if (this.options.RoutingStyle !== prevRouting) {
            this.routeCache.InvalidateAll();
        }
        this.Render();
        if (pageChanging && requestedTargetPage && !this.destroyed) {
            this.emit('PageChanged', { PageID: requestedTargetPage.ID, PreviousPageID: prevPageID, Source: this });
            this.announce(`Switched to page ${requestedTargetPage.Name}.`);
        }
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
        const slice = this.getVisiblePageSlice(this.store.Document);
        const routes = this.computeCachedRoutesForSlice(slice);
        const sizedGroups = slice.Groups.map((g) => {
            const collapsedH = slice.CollapsedGroupHeightMap.Get(g.ID);
            return collapsedH !== undefined ? { ...g, Size: { Width: g.Size.Width, Height: collapsedH } } : g;
        });
        const contentBounds = ComputeDocumentBounds(
            { Nodes: slice.Nodes, Groups: sizedGroups },
            {
                ExtraBounds: [...routes.Values()].map((r) => r.Bounds),
                ExtraRects: slice.Annotations.map((a) => ({
                    X: a.Position.X,
                    Y: a.Position.Y,
                    Width: a.Size.Width,
                    Height: a.Size.Height,
                })),
            },
        );
        if (contentBounds) {
            const fitted = ComputeFitViewport(
                [{ X: contentBounds.MinX, Y: contentBounds.MinY, Width: contentBounds.Width, Height: contentBounds.Height }],
                vw,
                vh,
                { Padding: STAGE_FIT_PADDING_PX, MaxScale: DEFAULT_MAX_FIT_SCALE },
            );
            if (fitted) {
                this.viewport = fitted;
            }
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
        if (this.destroyed) return false;
        const normalized: DiagramSelection = {
            NodeIDs: [...(next.NodeIDs ?? [])],
            EdgeIDs: [...(next.EdgeIDs ?? [])],
            GroupIDs: [...(next.GroupIDs ?? [])],
            ...(next.AnnotationIDs ? { AnnotationIDs: [...next.AnnotationIDs] } : {}),
        };
        const prev = this.store.Selection;
        const versionBefore = this.documentVersion;
        const before = new BeforeDiagramSelectionChangeEventArgs(this, normalized, prev);
        this.emit('BeforeSelectionChange', before);
        if (before.Cancel || this.destroyed || this.documentVersion !== versionBefore) return false;

        this.store.Select(normalized);
        this.pruneSelectionToVisiblePage();
        this.Render();
        this.emit('AfterSelectionChange', new AfterDiagramSelectionChangeEventArgs(this, this.store.Selection, prev));
        return true;
    }

    public ClearSelection(): boolean {
        return this.Select({ NodeIDs: [], EdgeIDs: [], GroupIDs: [] });
    }

    public AutoLayout(direction?: DiagramLayoutDirection): void {
        if (this.destroyed || this.options.ReadOnly) return;
        this.abortGestureAndTransaction();
        this.pendingHistoryTransition = null;
        this.pendingExplicitLayoutDirection = null;
        const dir = direction ?? this.options.LayoutDirection;
        const versionBefore = this.documentVersion;
        const proposed = this.store.PreviewAutoLayout({ Direction: dir });
        const before = new BeforeDiagramDocumentMutationEventArgs(this, 'auto-layout', proposed, this.store.Selection);
        const explicitTransition: {
            Direction: DiagramLayoutDirection;
            ExpectedDocumentJson: string;
            BeforeArgs: BeforeDiagramDocumentMutationEventArgs<MJDiagramCanvasController>;
            PreviousOverride?: DiagramLayoutDirection;
            AppliedOverride: boolean;
        } | null =
            direction !== undefined
                ? {
                      Direction: direction,
                      ExpectedDocumentJson: serializeDiagramDocumentForHistory(proposed),
                      BeforeArgs: before,
                      AppliedOverride: false,
                  }
                : null;
        this.pendingExplicitLayoutDirection = explicitTransition;
        try {
            this.emit('BeforeDocumentMutation', before);
        } catch (err) {
            if (this.pendingExplicitLayoutDirection === explicitTransition) {
                this.pendingExplicitLayoutDirection = null;
            }
            if (explicitTransition?.AppliedOverride) {
                this.hostOverrides.LayoutDirection = explicitTransition.PreviousOverride;
                this.refreshDocumentDerivedSettings();
                if (!this.destroyed) this.Render();
            }
            throw err;
        }
        if (before.Cancel || this.destroyed || this.options.ReadOnly) {
            if (this.pendingExplicitLayoutDirection === explicitTransition) {
                this.pendingExplicitLayoutDirection = null;
            }
            if (explicitTransition?.AppliedOverride) {
                this.hostOverrides.LayoutDirection = explicitTransition.PreviousOverride;
                this.refreshDocumentDerivedSettings();
                if (!this.destroyed) this.Render();
            }
            return;
        }
        if (this.documentVersion !== versionBefore) return;

        if (this.options.Controlled) return;

        this.pendingExplicitLayoutDirection = null;
        if (direction !== undefined && this.hostOverrides.LayoutDirection !== undefined) {
            this.hostOverrides.LayoutDirection = direction;
        }
        this.options.LayoutDirection = dir;
        this.documentVersion++;
        const postCommitVersion = this.documentVersion;
        this.store.ApplyAutoLayout({ Direction: dir });
        this.routeCache.InvalidateAll();
        this.syncRouteObstacles();
        this.FitToView(true);
        if (!this.destroyed && this.documentVersion === postCommitVersion) {
            this.emitDocumentChanged('auto-layout');
            this.announce(`Auto-arranged diagram (${dir === 'horizontal' ? 'left to right' : 'top to bottom'}).`);
        }
    }

    public AlignSelected(alignment: DiagramAlignment): void {
        if (this.destroyed || this.options.ReadOnly) return;
        this.abortGestureAndTransaction();
        const selSet = new DiagramIdSet(this.store.Selection.NodeIDs);
        const editable = EditableDiagramLayers(this.store.Document);
        const selectedNodes = this.store.Document.Nodes.filter(
            (n) => selSet.Has(n.ID) && DiagramIdsEqual(n.PageID, this.activePageID) && editable.Has(n.LayerID),
        );
        const movedMap = AlignDiagramNodes(selectedNodes, alignment);
        if (movedMap.size === 0) return;

        const moves: DiagramNodeMoveDelta[] = [];
        for (const node of selectedNodes) {
            const nextPos = movedMap.get(node.ID);
            if (nextPos && !node.Locked && (nextPos.X !== node.Position.X || nextPos.Y !== node.Position.Y)) {
                moves.push({ NodeID: node.ID, From: { ...node.Position }, To: { ...nextPos } });
            }
        }
        if (moves.length === 0) return;

        this.pendingHistoryTransition = null;
        this.pendingExplicitLayoutDirection = null;
        const proposedDoc = this.buildProposedNodeMoveDocument(moves);
        const versionBefore = this.documentVersion;
        const before = new BeforeDiagramNodeMoveEventArgs(this, moves);
        this.emit('BeforeNodeMove', before);
        if (before.Cancel || this.destroyed || this.options.ReadOnly || this.documentVersion !== versionBefore) return;

        const beforeDoc = new BeforeDiagramDocumentMutationEventArgs(
            this,
            `align-${alignment}`,
            CloneDiagramValue(proposedDoc),
            this.store.Selection,
        );
        this.emit('BeforeDocumentMutation', beforeDoc);
        if (beforeDoc.Cancel || this.destroyed || this.options.ReadOnly || this.documentVersion !== versionBefore) return;

        let postCommitVersion = versionBefore;
        if (!this.options.Controlled) {
            this.documentVersion++;
            postCommitVersion = this.documentVersion;
            this.store.ApplyPreparedDocument(proposedDoc, `align-${alignment}`);
            this.syncRouteObstacles();
            this.Render();
            this.emitDocumentChanged(`align-${alignment}`);
        }
        if (!this.destroyed && this.documentVersion === postCommitVersion) {
            this.emit('AfterNodeMove', new AfterDiagramNodeMoveEventArgs(this, moves));
        }
    }

    public DistributeSelected(axis: DiagramDistributionAxis): void {
        if (this.destroyed || this.options.ReadOnly) return;
        this.abortGestureAndTransaction();
        const selSet = new DiagramIdSet(this.store.Selection.NodeIDs);
        const editable = EditableDiagramLayers(this.store.Document);
        const selectedNodes = this.store.Document.Nodes.filter(
            (n) => selSet.Has(n.ID) && DiagramIdsEqual(n.PageID, this.activePageID) && editable.Has(n.LayerID),
        );
        const movedMap = DistributeDiagramNodes(selectedNodes, axis);
        if (movedMap.size === 0) return;

        const moves: DiagramNodeMoveDelta[] = [];
        for (const node of selectedNodes) {
            const nextPos = movedMap.get(node.ID);
            if (nextPos && !node.Locked && (nextPos.X !== node.Position.X || nextPos.Y !== node.Position.Y)) {
                moves.push({ NodeID: node.ID, From: { ...node.Position }, To: { ...nextPos } });
            }
        }
        if (moves.length === 0) return;

        this.pendingHistoryTransition = null;
        this.pendingExplicitLayoutDirection = null;
        const proposedDoc = this.buildProposedNodeMoveDocument(moves);
        const versionBefore = this.documentVersion;
        const before = new BeforeDiagramNodeMoveEventArgs(this, moves);
        this.emit('BeforeNodeMove', before);
        if (before.Cancel || this.destroyed || this.options.ReadOnly || this.documentVersion !== versionBefore) return;

        const beforeDoc = new BeforeDiagramDocumentMutationEventArgs(
            this,
            `distribute-${axis}`,
            CloneDiagramValue(proposedDoc),
            this.store.Selection,
        );
        this.emit('BeforeDocumentMutation', beforeDoc);
        if (beforeDoc.Cancel || this.destroyed || this.options.ReadOnly || this.documentVersion !== versionBefore) return;

        let postCommitVersion = versionBefore;
        if (!this.options.Controlled) {
            this.documentVersion++;
            postCommitVersion = this.documentVersion;
            this.store.ApplyPreparedDocument(proposedDoc, `distribute-${axis}`);
            this.syncRouteObstacles();
            this.Render();
            this.emitDocumentChanged(`distribute-${axis}`);
        }
        if (!this.destroyed && this.documentVersion === postCommitVersion) {
            this.emit('AfterNodeMove', new AfterDiagramNodeMoveEventArgs(this, moves));
        }
    }

    public Undo(): boolean {
        if (this.destroyed || this.options.ReadOnly) return false;
        this.abortGestureAndTransaction();
        const peeked = this.store.PeekUndoDocument();
        if (!peeked) return false;

        this.pendingExplicitLayoutDirection = null;
        const versionBefore = this.documentVersion;
        const before = new BeforeDiagramDocumentMutationEventArgs(this, 'undo', peeked, this.store.Selection);
        const transition = {
            Kind: 'undo' as const,
            ExpectedDocumentJson: serializeDiagramDocumentForHistory(peeked),
            BeforeArgs: before,
        };
        this.pendingHistoryTransition = transition;
        try {
            this.emit('BeforeDocumentMutation', before);
        } catch (err) {
            if (this.pendingHistoryTransition === transition) {
                this.pendingHistoryTransition = null;
            }
            throw err;
        }
        if (before.Cancel || this.destroyed || this.options.ReadOnly) {
            if (this.pendingHistoryTransition === transition) {
                this.pendingHistoryTransition = null;
            }
            return false;
        }

        if (this.options.Controlled) return true;
        this.pendingHistoryTransition = null;
        if (this.documentVersion !== versionBefore) return true;
        const prevDocID = this.store.Document.ID;
        const prevPageID = this.activePageID;
        if (!this.store.Undo()) return false;
        this.documentVersion++;
        const postCommitVersion = this.documentVersion;
        const sameDoc = CanonicalDiagramKey(this.store.Document.ID) === CanonicalDiagramKey(prevDocID);
        if (!sameDoc) {
            this.clearRenderedWorldLayers();
        }
        const nextPageID = this.resolveValidPageID(sameDoc ? this.activePageID : undefined);
        const pageChanged = !DiagramIdsEqual(nextPageID, prevPageID);
        this.activePageID = nextPageID;
        if (pageChanged) this.store.ClearSelection();
        else this.pruneSelectionToVisiblePage();
        this.refreshDocumentDerivedSettings();
        this.routeCache.InvalidateAll();
        this.syncRouteObstacles();
        this.Render();
        if (pageChanged && !this.destroyed && this.documentVersion === postCommitVersion) {
            this.emit('PageChanged', { PageID: nextPageID, PreviousPageID: prevPageID, Source: this });
        }
        if (!this.destroyed && this.documentVersion === postCommitVersion) {
            this.emitDocumentChanged('undo');
            this.announce('Undid last diagram change.');
        }
        return true;
    }

    public Redo(): boolean {
        if (this.destroyed || this.options.ReadOnly) return false;
        this.abortGestureAndTransaction();
        const peeked = this.store.PeekRedoDocument();
        if (!peeked) return false;

        this.pendingExplicitLayoutDirection = null;
        const versionBefore = this.documentVersion;
        const before = new BeforeDiagramDocumentMutationEventArgs(this, 'redo', peeked, this.store.Selection);
        const transition = {
            Kind: 'redo' as const,
            ExpectedDocumentJson: serializeDiagramDocumentForHistory(peeked),
            BeforeArgs: before,
        };
        this.pendingHistoryTransition = transition;
        try {
            this.emit('BeforeDocumentMutation', before);
        } catch (err) {
            if (this.pendingHistoryTransition === transition) {
                this.pendingHistoryTransition = null;
            }
            throw err;
        }
        if (before.Cancel || this.destroyed || this.options.ReadOnly) {
            if (this.pendingHistoryTransition === transition) {
                this.pendingHistoryTransition = null;
            }
            return false;
        }

        if (this.options.Controlled) return true;
        this.pendingHistoryTransition = null;
        if (this.documentVersion !== versionBefore) return true;
        const prevDocID = this.store.Document.ID;
        const prevPageID = this.activePageID;
        if (!this.store.Redo()) return false;
        this.documentVersion++;
        const postCommitVersion = this.documentVersion;
        const sameDoc = CanonicalDiagramKey(this.store.Document.ID) === CanonicalDiagramKey(prevDocID);
        if (!sameDoc) {
            this.clearRenderedWorldLayers();
        }
        const nextPageID = this.resolveValidPageID(sameDoc ? this.activePageID : undefined);
        const pageChanged = !DiagramIdsEqual(nextPageID, prevPageID);
        this.activePageID = nextPageID;
        if (pageChanged) this.store.ClearSelection();
        else this.pruneSelectionToVisiblePage();
        this.refreshDocumentDerivedSettings();
        this.routeCache.InvalidateAll();
        this.syncRouteObstacles();
        this.Render();
        if (pageChanged && !this.destroyed && this.documentVersion === postCommitVersion) {
            this.emit('PageChanged', { PageID: nextPageID, PreviousPageID: prevPageID, Source: this });
        }
        if (!this.destroyed && this.documentVersion === postCommitVersion) {
            this.emitDocumentChanged('redo');
            this.announce('Redid diagram change.');
        }
        return true;
    }

    public DeleteSelected(): boolean {
        if (this.destroyed || this.options.ReadOnly) return false;
        this.abortGestureAndTransaction();
        const sel = this.store.Selection;
        if (
            sel.NodeIDs.length === 0 &&
            sel.EdgeIDs.length === 0 &&
            sel.GroupIDs.length === 0 &&
            (sel.AnnotationIDs?.length ?? 0) === 0
        ) {
            return false;
        }

        this.pendingHistoryTransition = null;
        this.pendingExplicitLayoutDirection = null;
        const versionBefore = this.documentVersion;
        const before = new BeforeDiagramDeleteEventArgs(this, sel);
        this.emit('BeforeDelete', before);
        if (before.Cancel || this.destroyed || this.options.ReadOnly || this.documentVersion !== versionBefore) return false;

        let postCommitVersion = versionBefore;
        if (!this.options.Controlled) {
            this.documentVersion++;
            postCommitVersion = this.documentVersion;
            this.store.RemoveElements(sel);
            this.syncRouteObstacles();
            this.Render();
            this.emitDocumentChanged('delete');
        }
        if (!this.destroyed && this.documentVersion === postCommitVersion) {
            this.emit('AfterDelete', new AfterDiagramDeleteEventArgs(this, sel));
            this.announce('Deleted selected diagram elements.');
        }
        return true;
    }

    public ExportSvg(options?: DiagramSvgExportOptions): string {
        return ExportDiagramToSvg(this.store.Document, {
            DefaultRouting: this.options.RoutingStyle,
            DefaultDirection: this.options.LayoutDirection,
            ...options,
        });
    }

    public ExportMermaid(): string {
        return ExportDiagramToMermaid({
            ...this.store.Document,
            Direction: this.options.LayoutDirection,
        });
    }

    public ExportJson(pretty: boolean = true): string {
        return ExportDiagramToJson(
            {
                ...this.store.Document,
                Direction: this.options.LayoutDirection,
                DefaultRouting: this.options.RoutingStyle,
                GridSize: this.options.GridSize,
            },
            pretty,
        );
    }

    /** Full re-render of world layers, edges, and chrome. */
    public Render(): void {
        if (this.destroyed) return;
        const doc = this.store.Document;
        const slice = this.getVisiblePageSlice(doc);
        const lockedLayers = this.getLockedLayerIDs(doc);
        const sel = this.store.Selection;
        const selectedNodes = new DiagramIdSet(sel.NodeIDs);
        const selectedEdges = new DiagramIdSet(sel.EdgeIDs);
        const selectedGroups = new DiagramIdSet(sel.GroupIDs);
        const selectedAnnotations = new DiagramIdSet(sel.AnnotationIDs ?? []);

        this.applyViewportTransform();
        this.stageEl.classList.toggle('mj-diagram-stage--grid', this.options.ShowGrid);
        this.stageEl.setAttribute('data-show-grid', String(this.options.ShowGrid));
        this.stageEl.classList.toggle('mj-diagram-stage--pan', this.panMode);

        const activePageLayers = (doc.Layers ?? [])
            .filter((l) => DiagramIdsEqual(l.PageID, this.activePageID))
            .sort(CompareDiagramOrder);

        RenderDiagramGroups(this.ownerDoc, this.groupsLayerEl, slice.Groups, {
            SelectedNodeIDs: selectedNodes,
            SelectedGroupIDs: selectedGroups,
            LockedLayerIDs: lockedLayers,
            Layers: activePageLayers,
            ReadOnly: this.options.ReadOnly,
            LayoutDirection: this.options.LayoutDirection,
        });
        RenderDiagramNodes(this.ownerDoc, this.nodesLayerEl, slice.Nodes, {
            SelectedNodeIDs: selectedNodes,
            SelectedGroupIDs: selectedGroups,
            LockedLayerIDs: lockedLayers,
            Layers: activePageLayers,
            ConnectSourceNodeID: this.keyboardConnectSourceID,
            ReadOnly: this.options.ReadOnly,
            LayoutDirection: this.options.LayoutDirection,
            RenderCustomNode: this.options.RenderCustomNode,
            RenderCardSlot: this.options.RenderCardSlot,
        });
        RenderDiagramAnnotations(this.ownerDoc, this.annotationsLayerEl, slice.Annotations, {
            SelectedAnnotationIDs: selectedAnnotations,
            LockedLayerIDs: lockedLayers,
            Layers: activePageLayers,
            ReadOnly: this.options.ReadOnly,
            RenderCardSlot: this.options.RenderCardSlot,
        });

        const routes = this.computeCachedRoutesForSlice(slice);
        RenderDiagramEdges(
            this.ownerDoc,
            this.edgesSvgEl,
            this.edgeLabelsEl,
            slice.Edges.map((e) => e.Edge),
            routes,
            {
                MarkerPrefix: this.markerPrefix,
                SelectedEdgeIDs: selectedEdges,
                PreviewPathD: this.previewPathD,
                SnapGuides: this.snapGuides,
            },
        );

        this.renderMarquee();
        this.renderChromeOnly();
    }

    /** Idempotently releases all listeners, observers, and DOM nodes, rolling back any open drag transaction. */
    public Destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.interactions?.Destroy();
        this.interactions = null;
        if (this.store.HasActiveTransaction) {
            this.store.CancelTransaction();
        }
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
            GetVisibleDocument: () => this.getVisiblePageDocument(this.store.Document),
            GetSelection: () => this.store.Selection,
            GetViewport: () => this.viewport,
            IsReadOnly: () => this.options.ReadOnly,
            IsElementLocked: (kind, id) => this.isElementOnLockedLayer(kind, id),
            IsPanMode: () => this.panMode,
            GetGridSize: () => this.options.GridSize,
            GetShowGrid: () => this.options.ShowGrid,
            GetRoutingStyle: () => this.options.RoutingStyle,
            GetLayoutDirection: () => this.options.LayoutDirection,
            SetViewport: (vp) => this.SetViewport(vp, true),
            RequestSelect: (next) => this.Select(next),
            OnElementActivated: (kind, id) => {
                if (kind === 'node') {
                    const node = this.store.Document.Nodes.find((n) => DiagramIdsEqual(n.ID, id));
                    if (node?.Kind === 'page-reference' && node.TargetPageID) {
                        this.SetActivePage(node.TargetPageID);
                    }
                }
                this.emit('ElementActivated', new DiagramElementActivatedEventArgs(this, kind, id));
            },
            OnAnnotationActivated: (annotationID) => {
                this.emit('AnnotationActivated', { AnnotationID: annotationID, Source: this });
            },
            OnToggleGroupCollapse: (groupID) => {
                this.ToggleGroupCollapse(groupID);
            },
            OnLiveAnnotationDrag: (positions) => {
                for (const child of Array.from(this.annotationsLayerEl.children)) {
                    const el = child as HTMLElement;
                    const id = el.dataset['annotationId'];
                    const pt = id ? positions.get(id) : undefined;
                    if (pt) {
                        el.style.left = `${Math.round(pt.X)}px`;
                        el.style.top = `${Math.round(pt.Y)}px`;
                    }
                }
            },
            OnCommitAnnotationDrag: (moves) => {
                this.commitAnnotationDrag(moves);
            },
            OnCommitMixedDrag: (nodeMoves, annotationMoves) => {
                this.commitMixedDrag(nodeMoves, annotationMoves);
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
                this.pendingHistoryTransition = null;
                this.pendingExplicitLayoutDirection = null;
                const versionBefore = this.documentVersion;
                const docIdBefore = CanonicalDiagramKey(this.store.Document.ID);
                this.committingGesture = true;
                const before = new BeforeDiagramNodeMoveEventArgs(this, moves);
                try {
                    this.emit('BeforeNodeMove', before);
                } catch (err) {
                    if (this.documentVersion === versionBefore && this.store.HasActiveTransaction) {
                        this.store.CancelTransaction();
                        this.syncRouteObstacles();
                        if (!this.destroyed) this.Render();
                    }
                    throw err;
                } finally {
                    this.committingGesture = false;
                }
                if (this.destroyed) return;
                const replacedOrMutated = this.documentVersion !== versionBefore || !this.store.HasActiveTransaction;
                if (before.Cancel || this.options.ReadOnly) {
                    if (!replacedOrMutated) {
                        this.store.CancelTransaction();
                        this.syncRouteObstacles();
                        this.Render();
                    }
                    return;
                }
                if (replacedOrMutated) {
                    const sameDocument = CanonicalDiagramKey(this.store.Document.ID) === docIdBefore;
                    if (this.options.Controlled && sameDocument) {
                        this.emit('AfterNodeMove', new AfterDiagramNodeMoveEventArgs(this, moves));
                    }
                    return;
                }
                let postCommitVersion = versionBefore;
                if (this.options.Controlled) {
                    this.store.CancelTransaction();
                } else {
                    this.documentVersion++;
                    postCommitVersion = this.documentVersion;
                    this.store.CommitTransaction('move-nodes');
                }
                this.syncRouteObstacles();
                this.Render();
                if (!this.options.Controlled) {
                    this.emitDocumentChanged('move-nodes');
                }
                if (!this.destroyed && this.documentVersion === postCommitVersion) {
                    this.emit('AfterNodeMove', new AfterDiagramNodeMoveEventArgs(this, moves));
                }
            },
            OnCancelGesture: () => {
                this.snapGuides = [];
                this.previewPathD = null;
                this.marqueeRect = null;
                if (this.store.HasActiveTransaction) {
                    this.store.CancelTransaction();
                    this.syncRouteObstacles();
                }
                if (!this.destroyed) {
                    this.Render();
                }
            },
            OnLiveGroupDrag: (groupPositions, memberPositions) => {
                this.store.MoveGroups(groupPositions, memberPositions, false);
                this.syncRouteObstacles();
                this.Render();
            },
            OnCommitGroupDrag: (groupMoves, memberMoves) => {
                this.pendingHistoryTransition = null;
                this.pendingExplicitLayoutDirection = null;
                const versionBefore = this.documentVersion;
                const docIdBefore = CanonicalDiagramKey(this.store.Document.ID);
                this.committingGesture = true;
                let canceled = false;
                try {
                    const beforeGroup = new BeforeDiagramGroupMoveEventArgs(this, groupMoves, memberMoves);
                    this.emit('BeforeGroupMove', beforeGroup);
                    if (beforeGroup.Cancel || this.options.ReadOnly) {
                        canceled = true;
                    } else if (memberMoves.length > 0 && this.documentVersion === versionBefore) {
                        const beforeNodes = new BeforeDiagramNodeMoveEventArgs(this, memberMoves);
                        this.emit('BeforeNodeMove', beforeNodes);
                        if (beforeNodes.Cancel || this.options.ReadOnly) {
                            canceled = true;
                        }
                    }
                } catch (err) {
                    if (this.documentVersion === versionBefore && this.store.HasActiveTransaction) {
                        this.store.CancelTransaction();
                        this.syncRouteObstacles();
                        if (!this.destroyed) this.Render();
                    }
                    throw err;
                } finally {
                    this.committingGesture = false;
                }
                if (this.destroyed) return;
                const replacedOrMutated = this.documentVersion !== versionBefore || !this.store.HasActiveTransaction;
                if (canceled) {
                    if (!replacedOrMutated) {
                        this.store.CancelTransaction();
                        this.syncRouteObstacles();
                        this.Render();
                    }
                    return;
                }
                if (replacedOrMutated) {
                    const sameDocument = CanonicalDiagramKey(this.store.Document.ID) === docIdBefore;
                    if (this.options.Controlled && sameDocument) {
                        const afterGroupVersion = this.documentVersion;
                        this.emit('AfterGroupMove', new AfterDiagramGroupMoveEventArgs(this, groupMoves, memberMoves));
                        if (memberMoves.length > 0 && !this.destroyed && this.documentVersion === afterGroupVersion) {
                            this.emit('AfterNodeMove', new AfterDiagramNodeMoveEventArgs(this, memberMoves));
                        }
                    }
                    return;
                }
                let postCommitVersion = versionBefore;
                if (this.options.Controlled) {
                    this.store.CancelTransaction();
                } else {
                    this.documentVersion++;
                    postCommitVersion = this.documentVersion;
                    this.store.CommitTransaction('move-group');
                }
                this.syncRouteObstacles();
                this.Render();
                if (!this.options.Controlled) {
                    this.emitDocumentChanged('move-group');
                }
                if (!this.destroyed && this.documentVersion === postCommitVersion) {
                    this.emit('AfterGroupMove', new AfterDiagramGroupMoveEventArgs(this, groupMoves, memberMoves));
                    if (memberMoves.length > 0 && !this.destroyed && this.documentVersion === postCommitVersion) {
                        this.emit('AfterNodeMove', new AfterDiagramNodeMoveEventArgs(this, memberMoves));
                    }
                }
            },
            OnConnectPreview: (pathD) => {
                this.previewPathD = pathD;
                this.renderEdgesOnly();
            },
            OnRequestCreateEdge: (srcID, srcPort, srcSide, tgtID, tgtPort, tgtSide) => {
                this.createEdgeBetween(srcID, srcPort, srcSide, tgtID, tgtPort, tgtSide);
            },
            OnRequestDropStencil: (stencilKeyOrKind, canvasPoint) => {
                const stencil =
                    this.options.Stencils.find((s, idx) => GetDiagramStencilKey(s, idx) === stencilKeyOrKind) ??
                    this.options.Stencils.find((s) => s.ID !== undefined && DiagramIdsEqual(s.ID, stencilKeyOrKind)) ??
                    this.options.Stencils.find((s) => s.Kind === stencilKeyOrKind);
                if (!stencil) return;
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
                this.pasteClipboard();
            },
            OnRequestDuplicate: () => {
                const copied = this.store.CopySelection();
                if (copied) this.pasteClipboard();
            },
            OnRequestSelectAll: () => {
                const doc = this.getVisiblePageDocument(this.store.Document);
                const editable = EditableDiagramLayers(this.store.Document);
                const accepted = this.Select({
                    NodeIDs: doc.Nodes.filter((n) => editable.Has(n.LayerID)).map((n) => n.ID),
                    EdgeIDs: doc.Edges.filter((e) => editable.Has(e.LayerID)).map((e) => e.ID),
                    GroupIDs: doc.Groups.filter((g) => editable.Has(g.LayerID)).map((g) => g.ID),
                    AnnotationIDs: (doc.Annotations ?? []).filter((a) => editable.Has(a.LayerID)).map((a) => a.ID),
                });
                if (accepted) {
                    this.announce(`Selected all ${this.store.Selection.NodeIDs.length} shapes.`);
                }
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

    private commitAnnotationDrag(moves: readonly DiagramAnnotationMoveDelta[]): void {
        const posMap: Record<string, DiagramPoint> = {};
        for (const m of moves) posMap[m.AnnotationID] = { X: Math.round(m.To.X), Y: Math.round(m.To.Y) };
        if (this.store.HasActiveTransaction) {
            this.store.CancelTransaction();
        }
        const versionBefore = this.documentVersion;
        try {
            this.DispatchOperations([{ Type: 'move_elements', AnnotationPositions: posMap }], 'move-annotations');
        } finally {
            if (!this.destroyed && this.documentVersion === versionBefore) {
                this.Render();
            }
        }
    }

    private emitBeforeMixedNodeMove(
        nodeMoves: readonly DiagramNodeMoveDelta[],
        versionBefore: number,
        docIdBefore: string,
    ): 'proceed' | 'stop' {
        this.committingGesture = true;
        const beforeNode = new BeforeDiagramNodeMoveEventArgs(this, [...nodeMoves]);
        try {
            this.emit('BeforeNodeMove', beforeNode);
        } catch (err) {
            if (!this.destroyed && this.documentVersion === versionBefore) {
                this.syncRouteObstacles();
                this.Render();
            }
            throw err;
        } finally {
            this.committingGesture = false;
        }
        if (this.destroyed) return 'stop';
        if (beforeNode.Cancel || this.options.ReadOnly) {
            if (this.documentVersion === versionBefore) {
                this.syncRouteObstacles();
                this.Render();
            }
            return 'stop';
        }
        if (this.documentVersion !== versionBefore) {
            if (this.options.Controlled && CanonicalDiagramKey(this.store.Document.ID) === docIdBefore) {
                this.emit('AfterNodeMove', new AfterDiagramNodeMoveEventArgs(this, [...nodeMoves]));
            }
            return 'stop';
        }
        return 'proceed';
    }

    private commitMixedDrag(
        nodeMoves: readonly DiagramNodeMoveDelta[],
        annotationMoves: readonly DiagramAnnotationMoveDelta[],
    ): void {
        this.snapGuides = [];
        this.pendingHistoryTransition = null;
        this.pendingExplicitLayoutDirection = null;
        const versionBefore = this.documentVersion;
        const docIdBefore = CanonicalDiagramKey(this.store.Document.ID);
        if (this.store.HasActiveTransaction) {
            this.store.CancelTransaction();
        }
        if (this.destroyed) return;
        if (this.emitBeforeMixedNodeMove(nodeMoves, versionBefore, docIdBefore) === 'stop') return;

        const nodePosMap: Record<string, DiagramPoint> = {};
        for (const m of nodeMoves) nodePosMap[m.NodeID] = { X: Math.round(m.To.X), Y: Math.round(m.To.Y) };
        const annPosMap: Record<string, DiagramPoint> = {};
        for (const m of annotationMoves) annPosMap[m.AnnotationID] = { X: Math.round(m.To.X), Y: Math.round(m.To.Y) };

        const dispatchVersionBefore = this.documentVersion;
        let result: DiagramOperationResult;
        try {
            result = this.DispatchOperations(
                [{ Type: 'move_elements', NodePositions: nodePosMap, AnnotationPositions: annPosMap }],
                'move-elements',
            );
        } finally {
            if (!this.destroyed && this.documentVersion === dispatchVersionBefore) {
                this.syncRouteObstacles();
                this.Render();
            }
        }
        if (!this.destroyed && result.Success) {
            const expectedVersion = this.options.Controlled ? dispatchVersionBefore : dispatchVersionBefore + 1;
            const sameDocControlled =
                this.options.Controlled && CanonicalDiagramKey(this.store.Document.ID) === docIdBefore;
            if (this.documentVersion === expectedVersion || sameDocControlled) {
                this.emit('AfterNodeMove', new AfterDiagramNodeMoveEventArgs(this, [...nodeMoves]));
            }
        }
    }

    private clearRenderedWorldLayers(): void {
        this.groupsLayerEl.replaceChildren();
        this.nodesLayerEl.replaceChildren();
        this.annotationsLayerEl.replaceChildren();
        this.edgesSvgEl.replaceChildren();
        this.edgeLabelsEl.replaceChildren();
    }

    private abortGestureAndTransaction(): void {
        this.interactions?.AbortActiveGesture(true);
        if (this.store.HasActiveTransaction) {
            this.store.CancelTransaction();
            this.syncRouteObstacles();
            if (!this.destroyed) {
                this.Render();
            }
        }
    }

    private pasteClipboard(): void {
        if (this.destroyed || this.options.ReadOnly || !this.store.HasClipboard) return;
        this.abortGestureAndTransaction();
        this.pendingHistoryTransition = null;
        this.pendingExplicitLayoutDirection = null;
        const targetLayer = this.findEditableLayerForActivePage();
        if (!targetLayer) {
            this.announce('Cannot paste: active page has no visible unlocked layer.');
            return;
        }
        const rawPreview = this.store.PreviewPaste();
        const preview = rawPreview ? this.relocatePastePreviewToActivePage(rawPreview, targetLayer) : null;
        if (!preview) {
            this.announce('Cannot paste onto the active page.');
            return;
        }
        const versionBefore = this.documentVersion;
        const before = new BeforeDiagramDocumentMutationEventArgs(
            this,
            'paste',
            CloneDiagramValue(preview.Document),
            CloneDiagramValue(preview.Selection),
        );
        this.emit('BeforeDocumentMutation', before);
        if (before.Cancel || this.destroyed || this.options.ReadOnly) return;

        this.store.AdvancePasteCount();
        if (this.options.Controlled || this.documentVersion !== versionBefore) return;
        this.store.ApplyPreparedDocument(preview.Document, 'paste');
        this.documentVersion++;
        const postCommitVersion = this.documentVersion;
        this.syncRouteObstacles();
        this.Render();
        this.emitDocumentChanged('paste');
        if (this.destroyed || this.documentVersion !== postCommitVersion) return;
        this.Select(preview.Selection);
        if (!this.destroyed && this.documentVersion === postCommitVersion) {
            this.announce(`Pasted ${preview.Selection.NodeIDs.length} shape(s).`);
        }
    }

    private relocatePastePreviewToActivePage(
        preview: { Document: DiagramDocument; Selection: DiagramSelection },
        targetLayer: DiagramLayer,
    ): { Document: DiagramDocument; Selection: DiagramSelection } | null {
        const pastedGroupIDs = new DiagramIdSet(preview.Selection.GroupIDs);
        const pastedNodeIDs = new DiagramIdSet(preview.Selection.NodeIDs);
        const pastedEdgeIDs = new DiagramIdSet(preview.Selection.EdgeIDs);
        const pastedAnnotationIDs = new DiagramIdSet(preview.Selection.AnnotationIDs ?? []);

        const relocated = CloneDiagramValue(preview.Document);
        const pastedGroups = relocated.Groups.filter((g) => pastedGroupIDs.Has(g.ID));
        const pastedNodes = relocated.Nodes.filter((n) => pastedNodeIDs.Has(n.ID));
        const pastedEdges = relocated.Edges.filter((e) => pastedEdgeIDs.Has(e.ID));
        const pastedAnnotations = (relocated.Annotations ?? []).filter((a) => pastedAnnotationIDs.Has(a.ID));
        const pastedAll = [...pastedGroups, ...pastedEdges, ...pastedNodes, ...pastedAnnotations];
        if (pastedAll.length === 0) return preview;

        const editable = EditableDiagramLayers(relocated);
        const needsRelocation = pastedAll.some(
            (item) =>
                !DiagramIdsEqual(item.PageID, targetLayer.PageID) ||
                !DiagramIdsEqual(editable.Get(item.LayerID), item.PageID),
        );
        if (!needsRelocation) return preview;

        if (
            !this.rebasePastedElementsOnLayer(
                relocated,
                targetLayer,
                pastedGroupIDs,
                pastedGroups,
                pastedEdges,
                pastedNodes,
                pastedAnnotations,
            )
        ) {
            return null;
        }

        try {
            return {
                Document: NormalizeDiagramDocument(relocated, {
                    edit: { previous: this.store.Document, replacement: false },
                }),
                Selection: preview.Selection,
            };
        } catch {
            return null;
        }
    }

    private rebasePastedElementsOnLayer(
        relocated: DiagramDocument,
        targetLayer: DiagramLayer,
        pastedGroupIDs: DiagramIdSet,
        pastedGroups: DiagramGroup[],
        pastedEdges: DiagramEdge[],
        pastedNodes: DiagramNode[],
        pastedAnnotations: DiagramAnnotation[],
    ): boolean {
        const ranked = [pastedGroups, pastedEdges, pastedNodes, pastedAnnotations]
            .flatMap((items, rank) => items.map((item) => ({ item, rank })))
            .sort(DiagramPaintComparator(relocated.Layers ?? []));

        for (const { item } of ranked) {
            item.PageID = targetLayer.PageID;
            item.LayerID = targetLayer.ID;
        }
        for (const note of pastedAnnotations) {
            if (note.Anchor) note.Anchor.PageID = targetLayer.PageID;
        }
        for (const group of pastedGroups) {
            if (group.ParentGroupID && !pastedGroupIDs.Has(group.ParentGroupID)) group.ParentGroupID = null;
        }
        const pages = new DiagramIdSet((relocated.Pages ?? []).map((p) => p.ID));
        for (const node of pastedNodes) {
            if (node.GroupID && !pastedGroupIDs.Has(node.GroupID)) node.GroupID = null;
            if (node.Kind === 'page-reference' && (!pages.Has(node.TargetPageID) || DiagramIdsEqual(node.PageID, node.TargetPageID))) {
                node.Kind = 'process';
                delete node.TargetPageID;
            }
        }

        let top = -1;
        let hasExisting = false;
        const currentDoc = this.store.Document;
        for (const item of [...currentDoc.Groups, ...currentDoc.Nodes, ...currentDoc.Edges, ...(currentDoc.Annotations ?? [])]) {
            if (DiagramIdsEqual(item.LayerID, targetLayer.ID)) {
                const z = item.ZIndex ?? 0;
                top = hasExisting ? Math.max(top, z) : z;
                hasExisting = true;
            }
        }
        for (const { item } of ranked) {
            const next = top + Math.max(1, Math.abs(top) * Number.EPSILON);
            if (!Number.isFinite(next)) return false;
            item.ZIndex = next;
            top = next;
        }
        return true;
    }

    private createEdgeBetween(
        srcNodeID: string,
        srcPortID: string | undefined,
        srcSide: DiagramSide,
        tgtNodeID: string,
        tgtPortID: string | undefined,
        tgtSide: DiagramSide,
    ): void {
        if (this.destroyed || this.options.ReadOnly) return;
        this.abortGestureAndTransaction();
        this.pendingHistoryTransition = null;
        this.pendingExplicitLayoutDirection = null;
        const doc = this.store.Document;
        const validation = ValidateDiagramConnection(doc, srcNodeID, srcPortID, tgtNodeID, tgtPortID);
        if (!validation.Valid) return;

        const srcNode = doc.Nodes.find((n) => CanonicalDiagramKey(n.ID) === CanonicalDiagramKey(srcNodeID));
        const tgtNode = doc.Nodes.find((n) => CanonicalDiagramKey(n.ID) === CanonicalDiagramKey(tgtNodeID));
        if (!srcNode || !tgtNode) return;

        const srcRect: DiagramRect = { X: srcNode.Position.X, Y: srcNode.Position.Y, Width: srcNode.Size.Width, Height: srcNode.Size.Height };
        const tgtRect: DiagramRect = { X: tgtNode.Position.X, Y: tgtNode.Position.Y, Width: tgtNode.Size.Width, Height: tgtNode.Size.Height };
        const resolvedSrc = ResolveEdgeEndpointGeometry(
            srcNode,
            srcRect,
            validation.SourcePort?.ID ?? srcPortID,
            srcSide,
            'output',
            this.options.LayoutDirection,
            { OppositeRect: tgtRect },
        );
        const resolvedTgt = ResolveEdgeEndpointGeometry(
            tgtNode,
            tgtRect,
            validation.TargetPort?.ID ?? tgtPortID,
            tgtSide,
            'input',
            this.options.LayoutDirection,
            { OppositeRect: srcRect },
        );

        const targetLayer = this.findEditableLayerForActivePage();
        if (!targetLayer) return;
        const edge: DiagramEdge = {
            ID: CreateDiagramId('edge'),
            PageID: this.activePageID,
            LayerID: targetLayer.ID,
            SourceNodeID: srcNode.ID,
            SourcePortID: validation.SourcePort?.ID ?? srcPortID,
            SourceSide: srcNode.Ports.length > 0 ? undefined : resolvedSrc.Side,
            TargetNodeID: tgtNode.ID,
            TargetPortID: validation.TargetPort?.ID ?? tgtPortID,
            TargetSide: tgtNode.Ports.length > 0 ? undefined : resolvedTgt.Side,
            Routing: this.options.RoutingStyle,
            EndMarker: 'arrow',
        };
        const versionBefore = this.documentVersion;
        const before = new BeforeDiagramEdgeCreateEventArgs(this, edge);
        this.emit('BeforeEdgeCreate', before);
        if (before.Cancel || this.destroyed || this.options.ReadOnly || this.documentVersion !== versionBefore) return;

        let postCommitVersion = versionBefore;
        if (!this.options.Controlled) {
            this.store.AddEdge(edge);
            this.documentVersion++;
            postCommitVersion = this.documentVersion;
            this.Render();
            this.emitDocumentChanged('add-edge');
        }
        if (!this.destroyed && this.documentVersion === postCommitVersion) {
            this.emit('AfterEdgeCreate', new AfterDiagramEdgeCreateEventArgs(this, edge));
            this.announce('Created connector between shapes.');
        }
    }

    private isValidCandidateDocument(candidate: DiagramDocument): boolean {
        return !ValidateDiagramDocument(candidate).some((issue) => issue.Severity === 'error');
    }

    private buildStencilNode(stencil: DiagramStencilDefinition, pos: DiagramPoint, layerID: string): DiagramNode | null {
        const nodeID = CreateDiagramId('node');
        const inputSide: DiagramSide = this.options.LayoutDirection === 'horizontal' ? 'left' : 'top';
        const outputSide: DiagramSide = this.options.LayoutDirection === 'horizontal' ? 'right' : 'bottom';
        let node: DiagramNode = {
            ID: nodeID,
            PageID: this.activePageID,
            LayerID: layerID,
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
        if (stencil.Kind === 'page-reference') {
            const targetPageID =
                stencil.DefaultTargetPageID ??
                (this.store.Document.Pages ?? []).find((p) => !DiagramIdsEqual(p.ID, this.activePageID))?.ID;
            if (targetPageID) node.TargetPageID = targetPageID;
        }
        if (stencil.Kind === 'card' && stencil.DefaultCard) {
            node.Card = CloneDiagramValue(stencil.DefaultCard);
        }
        if (this.options.ConfigureStencilNode) {
            const configured = this.options.ConfigureStencilNode(stencil, CloneDiagramValue(node));
            if (!configured) return null;
            node = configured;
        }
        return node;
    }

    private addNodeFromStencil(stencil: DiagramStencilDefinition, explicitCanvasPos?: DiagramPoint): void {
        if (this.destroyed || this.options.ReadOnly) return;
        this.abortGestureAndTransaction();
        this.pendingHistoryTransition = null;
        this.pendingExplicitLayoutDirection = null;
        const pos = explicitCanvasPos ?? this.nextClickPlacementPoint(stencil.DefaultSize.Width, stencil.DefaultSize.Height);
        const targetLayer = this.findEditableLayerForActivePage();
        if (!targetLayer) return;
        if (stencil.Kind === 'swimlane' || stencil.Kind === 'group') {
            const group: DiagramGroup = {
                ID: CreateDiagramId('group'),
                PageID: this.activePageID,
                LayerID: targetLayer.ID,
                Kind: stencil.Kind === 'swimlane' ? 'swimlane' : 'group',
                Label: stencil.DefaultLabel,
                Position: pos,
                Size: { ...stencil.DefaultSize },
                AccentColor: stencil.AccentColor,
            };
            const candidateDoc: DiagramDocument = {
                ...this.store.Document,
                Groups: [...this.store.Document.Groups, group],
            };
            if (!this.isValidCandidateDocument(candidateDoc)) {
                this.announce(`Cannot add ${stencil.Label}: invalid group configuration.`);
                return;
            }
            const versionBefore = this.documentVersion;
            const beforeGroup = new BeforeDiagramGroupAddEventArgs(this, group);
            this.emit('BeforeGroupAdd', beforeGroup);
            if (beforeGroup.Cancel || this.destroyed || this.options.ReadOnly || this.documentVersion !== versionBefore) return;

            let postCommitVersion = versionBefore;
            if (!this.options.Controlled) {
                this.store.AddGroup(group);
                this.documentVersion++;
                postCommitVersion = this.documentVersion;
                this.Render();
                this.emitDocumentChanged('add-group');
            }
            if (!this.destroyed && this.documentVersion === postCommitVersion) {
                this.emit('AfterGroupAdd', new AfterDiagramGroupAddEventArgs(this, group));
                this.announce(`Added ${stencil.Label}.`);
            }
            return;
        }

        const node = this.buildStencilNode(stencil, pos, targetLayer.ID);
        if (!node) {
            this.announce(`Canceled adding ${stencil.Label} shape.`);
            return;
        }
        const candidateDoc: DiagramDocument = {
            ...this.store.Document,
            Nodes: [...this.store.Document.Nodes, node],
        };
        if (!this.isValidCandidateDocument(candidateDoc)) {
            this.announce(`Cannot add ${stencil.Label} shape: incomplete or invalid stencil configuration.`);
            return;
        }
        const versionBefore = this.documentVersion;
        const before = new BeforeDiagramNodeAddEventArgs(this, node);
        this.emit('BeforeNodeAdd', before);
        if (before.Cancel || this.destroyed || this.options.ReadOnly || this.documentVersion !== versionBefore) return;

        let postCommitVersion = versionBefore;
        if (!this.options.Controlled) {
            this.store.AddNode(node);
            this.documentVersion++;
            postCommitVersion = this.documentVersion;
            this.syncRouteObstacles();
            this.Render();
            this.emitDocumentChanged('add-node');
            if (this.destroyed || this.documentVersion !== postCommitVersion) return;
            this.Select({ NodeIDs: [node.ID], EdgeIDs: [], GroupIDs: [] });
        }
        if (!this.destroyed && this.documentVersion === postCommitVersion) {
            this.emit('AfterNodeAdd', new AfterDiagramNodeAddEventArgs(this, node));
            this.announce(`Added ${stencil.Label} shape.`);
        }
    }

    private nextClickPlacementPoint(w: number, h: number): DiagramPoint {
        const { Width: vw, Height: vh } = this.getStageSize();
        return ComputeCanvasClickPlacement(
            this.viewport,
            vw,
            vh,
            w,
            h,
            this.clickAddIndex++,
            CLICK_ADD_CASCADE_PX,
            CLICK_ADD_CASCADE_WRAP,
        );
    }

    private buildProposedNodeMoveDocument(moves: readonly DiagramNodeMoveDelta[]): DiagramDocument {
        const byID = new DiagramIdMap<DiagramPoint>();
        for (const m of moves) byID.Set(m.NodeID, m.To);
        const cloned = CloneDiagramValue(this.store.Document);
        cloned.Nodes = cloned.Nodes.map((n) => {
            const pt = byID.Get(n.ID);
            return pt && !n.Locked ? { ...n, Position: { X: Math.round(pt.X), Y: Math.round(pt.Y) } } : n;
        });
        return cloned;
    }

    private resolveGridSize(doc: DiagramDocument): number {
        return this.hostOverrides.GridSize ?? doc.GridSize ?? DEFAULT_GRID_SIZE_PX;
    }

    private resolveShowGrid(doc: DiagramDocument): boolean {
        if (this.options?.ReadOnly && this.readOnlyLocalShowGrid !== null) {
            return this.readOnlyLocalShowGrid;
        }
        if (this.hostOverrides.ShowGrid !== undefined) {
            return this.hostShowGridPriority === 'override'
                ? this.hostOverrides.ShowGrid
                : (doc.ShowGrid ?? this.hostOverrides.ShowGrid);
        }
        return doc.ShowGrid ?? true;
    }

    private resolveRoutingStyle(doc: DiagramDocument): DiagramEdgeRouting {
        return this.hostOverrides.RoutingStyle ?? doc.DefaultRouting ?? 'orthogonal';
    }

    private resolveLayoutDirection(doc: DiagramDocument): DiagramLayoutDirection {
        return this.hostOverrides.LayoutDirection ?? doc.Direction ?? 'horizontal';
    }

    private resolveAriaLabel(doc: DiagramDocument): string {
        return this.hostOverrides.AriaLabel ?? doc.Title ?? 'Interactive diagram canvas';
    }

    private refreshDocumentDerivedSettings(): void {
        const doc = this.store.Document;
        this.options.GridSize = this.resolveGridSize(doc);
        this.options.ShowGrid = this.resolveShowGrid(doc);
        this.options.RoutingStyle = this.resolveRoutingStyle(doc);
        this.options.LayoutDirection = this.resolveLayoutDirection(doc);
        this.options.AriaLabel = this.resolveAriaLabel(doc);
        this.syncAriaLabels();
    }

    private syncAriaLabels(): void {
        this.rootEl.setAttribute('aria-label', this.options.AriaLabel);
        this.stageEl.setAttribute('aria-label', this.options.AriaLabel);
    }

    private syncRouteObstacles(): void {
        const slice = this.getVisiblePageSlice(this.store.Document);
        const routingNodes =
            slice.CollapsedGroupProxies.length > 0
                ? [...slice.Nodes, ...slice.CollapsedGroupProxies]
                : slice.Nodes;
        const nodeRects = BuildDiagramObstacleRects(routingNodes);
        this.routeCache.SetObstacles(ResolveDiagramSolidObstacleRects(routingNodes, nodeRects));
    }

    private computeCachedRoutesForSlice(slice: VisibleDomPageSlice): DiagramIdMap<DiagramRouteResult> {
        const routingNodes =
            slice.CollapsedGroupProxies.length > 0
                ? [...slice.Nodes, ...slice.CollapsedGroupProxies]
                : slice.Nodes;
        return ComputeDiagramRoutes(
            {
                Nodes: routingNodes,
                Edges: slice.Edges.map((e) => e.RoutedEdge),
                Direction: this.options.LayoutDirection,
                DefaultRouting: this.options.RoutingStyle,
            },
            {
                Cache: this.routeCache,
                DefaultDirection: this.options.LayoutDirection,
                DefaultRouting: this.options.RoutingStyle,
                EstimateLabelSize: EstimateDiagramEdgeLabelSize,
            },
        );
    }

    private renderEdgesOnly(): void {
        const slice = this.getVisiblePageSlice(this.store.Document);
        const routes = this.computeCachedRoutesForSlice(slice);
        RenderDiagramEdges(
            this.ownerDoc,
            this.edgesSvgEl,
            this.edgeLabelsEl,
            slice.Edges.map((e) => e.Edge),
            routes,
            {
                MarkerPrefix: this.markerPrefix,
                SelectedEdgeIDs: new DiagramIdSet(this.store.Selection.EdgeIDs),
                PreviewPathD: this.previewPathD,
                SnapGuides: this.snapGuides,
            },
        );
    }

    private resolveValidPageID(preferred?: string): string {
        const pages = this.store.Document.Pages ?? [];
        if (preferred && pages.some((p) => DiagramIdsEqual(p.ID, preferred))) {
            return pages.find((p) => DiagramIdsEqual(p.ID, preferred))!.ID;
        }
        return pages[0]?.ID ?? 'page-1';
    }

    private findEditableLayerForActivePage(): DiagramLayer | undefined {
        return (this.store.Document.Layers ?? []).find(
            (l) => DiagramIdsEqual(l.PageID, this.activePageID) && l.Visible && !l.Locked,
        );
    }

    private getLockedLayerIDs(doc: DiagramDocument): DiagramIdSet {
        return new DiagramIdSet(
            (doc.Layers ?? [])
                .filter((l) => DiagramIdsEqual(l.PageID, this.activePageID) && l.Locked)
                .map((l) => l.ID),
        );
    }

    private isElementOnLockedLayer(kind: 'node' | 'group' | 'annotation', id: string): boolean {
        const doc = this.store.Document;
        const lockedLayers = this.getLockedLayerIDs(doc);
        if (kind === 'node') {
            const node = doc.Nodes.find((n) => DiagramIdsEqual(n.ID, id));
            return Boolean(node && lockedLayers.Has(node.LayerID));
        }
        if (kind === 'group') {
            const group = doc.Groups.find((g) => DiagramIdsEqual(g.ID, id));
            return Boolean(group && lockedLayers.Has(group.LayerID));
        }
        const ann = (doc.Annotations ?? []).find((a) => DiagramIdsEqual(a.ID, id));
        return Boolean(ann && lockedLayers.Has(ann.LayerID));
    }

    private getVisiblePageSlice(doc: DiagramDocument): VisibleDomPageSlice {
        return collectVisibleDomPageSlice(doc, this.activePageID);
    }

    private getVisiblePageDocument(doc: DiagramDocument): DiagramDocument {
        const slice = this.getVisiblePageSlice(doc);
        return {
            ...doc,
            Groups: slice.Groups,
            Nodes: slice.Nodes,
            Edges: slice.Edges.map((e) => e.Edge),
            Annotations: slice.Annotations,
        };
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
                OnToggleGrid: () => this.toggleGrid(),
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

        const pages = doc.Pages ?? [];
        const showPageTabs = this.options.ShowPageTabs ?? pages.length > 1;
        this.pageTabsEl.hidden = !showPageTabs;
        if (showPageTabs) {
            RenderDiagramPageTabs(this.ownerDoc, this.pageTabsEl, pages, this.activePageID, (pageID) => {
                this.SetActivePage(pageID);
            });
        }

        const visibleDoc = this.getVisiblePageDocument(doc);
        this.minimapEl.hidden = !this.options.ShowMinimap;
        if (this.options.ShowMinimap) {
            const { Width: vw, Height: vh } = this.getStageSize();
            this.minimapTransform = RenderDiagramMinimap(
                this.ownerDoc,
                this.minimapEl,
                visibleDoc,
                new DiagramIdSet(sel.NodeIDs),
                this.viewport,
                vw,
                vh,
            );
        }

        this.statusBarEl.hidden = !this.options.ShowStatusBar;
        if (this.options.ShowStatusBar) {
            RenderDiagramStatusBar(this.ownerDoc, this.statusBarEl, {
                NodeCount: visibleDoc.Nodes.length,
                EdgeCount: visibleDoc.Edges.length,
                GroupCount: visibleDoc.Groups.length,
                SelectedCount: sel.NodeIDs.length + sel.EdgeIDs.length + sel.GroupIDs.length + (sel.AnnotationIDs?.length ?? 0),
                ZoomPercent: zoomPct,
                RoutingStyle: this.options.RoutingStyle,
                HintText: this.keyboardConnectSourceID ? 'Connect mode: click or focus target & press Enter' : null,
            });
        }
    }

    private toggleGrid(): void {
        const nextShowGrid = !this.options.ShowGrid;
        if (this.options.ReadOnly) {
            this.readOnlyLocalShowGrid = nextShowGrid;
            this.options.ShowGrid = nextShowGrid;
            this.Render();
            this.announce(nextShowGrid ? 'Canvas grid shown.' : 'Canvas grid hidden.');
            return;
        }
        const versionBefore = this.documentVersion;
        const docIdBefore = this.store.Document.ID;
        if (this.options.Controlled) {
            this.pendingControlledShowGridRequest = { DocID: docIdBefore, ShowGrid: nextShowGrid };
        }
        const res = this.DispatchOperations(
            [{ Type: 'update_document', Changes: { ShowGrid: nextShowGrid } }],
            'toggle-grid',
        );
        if (!res.Success || this.destroyed) {
            this.pendingControlledShowGridRequest = null;
            return;
        }
        if (this.options.Controlled) {
            if (this.documentVersion !== versionBefore) {
                const sameDoc = DiagramIdsEqual(this.store.Document.ID, docIdBefore);
                if (!sameDoc) {
                    this.pendingControlledShowGridRequest = null;
                } else if (this.store.Document.ShowGrid === nextShowGrid) {
                    this.pendingControlledShowGridRequest = null;
                    if (this.hostShowGridPriority === 'override' && this.hostOverrides.ShowGrid !== undefined) {
                        this.hostShowGridPriority = 'fallback';
                        this.options.ShowGrid = this.resolveShowGrid(this.store.Document);
                        this.Render();
                    }
                    this.announce(nextShowGrid ? 'Canvas grid shown.' : 'Canvas grid hidden.');
                }
                return;
            }
            // Host did not synchronously replace or switch the controlled document; reflect toggle visually
            // while keeping pendingControlledShowGridRequest active for async acceptance.
            this.options.ShowGrid = nextShowGrid;
            this.Render();
        } else if (
            this.documentVersion === versionBefore + 1 &&
            this.hostShowGridPriority === 'override' &&
            this.hostOverrides.ShowGrid !== undefined
        ) {
            this.hostShowGridPriority = 'fallback';
            this.options.ShowGrid = this.resolveShowGrid(this.store.Document);
            this.Render();
        }
        this.announce(nextShowGrid ? 'Canvas grid shown.' : 'Canvas grid hidden.');
    }

    private cycleRoutingStyle(): void {
        const order: DiagramEdgeRouting[] = ['orthogonal', 'curved', 'straight'];
        const next = order[(order.indexOf(this.options.RoutingStyle) + 1) % order.length]!;
        this.hostOverrides.RoutingStyle = next;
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

interface EffectiveDomPageEdge {
    Edge: DiagramEdge;
    RoutedEdge: DiagramEdge;
}

interface VisibleDomPageSlice {
    Groups: DiagramGroup[];
    CollapsedGroupProxies: DiagramNode[];
    CollapsedGroupHeightMap: DiagramIdMap<number>;
    Nodes: DiagramNode[];
    Edges: EffectiveDomPageEdge[];
    Annotations: DiagramAnnotation[];
    LockedLayers: DiagramIdSet;
}

function findOutermostCollapsedGroup(
    startGroupID: string | null | undefined,
    groupById: DiagramIdMap<DiagramGroup>,
    cache: DiagramIdMap<DiagramGroup | null>,
): DiagramGroup | undefined {
    if (!startGroupID) return undefined;
    const cached = cache.Get(startGroupID);
    if (cached !== undefined) return cached ?? undefined;
    const chain: DiagramGroup[] = [];
    const seen = new DiagramIdSet();
    let curID: string | null | undefined = startGroupID;
    let inherited: DiagramGroup | undefined;
    let hitCycle = false;
    while (curID) {
        if (seen.Has(curID)) {
            hitCycle = true;
            break;
        }
        const hit = cache.Get(curID);
        if (hit !== undefined) {
            inherited = hit ?? undefined;
            break;
        }
        seen.Add(curID);
        const grp = groupById.Get(curID);
        if (!grp) break;
        chain.push(grp);
        curID = grp.ParentGroupID;
    }
    let outermost = inherited;
    for (let i = chain.length - 1; i >= 0; i--) {
        const grp = chain[i]!;
        if (grp.Collapsed) outermost = grp;
        if (!hitCycle) cache.Set(grp.ID, outermost ?? null);
    }
    return outermost;
}

function collectEffectiveDomPageEdges(
    docEdges: readonly DiagramEdge[],
    isVisible: (item: { PageID?: string; LayerID?: string }) => boolean,
    layerNodeIDs: DiagramIdSet,
    collapsedOwnerByNodeID: DiagramIdMap<DiagramGroup>,
): EffectiveDomPageEdge[] {
    const edges: EffectiveDomPageEdge[] = [];
    for (const e of docEdges) {
        if (!isVisible(e) || !layerNodeIDs.Has(e.SourceNodeID) || !layerNodeIDs.Has(e.TargetNodeID)) continue;
        const srcOwner = collapsedOwnerByNodeID.Get(e.SourceNodeID);
        const tgtOwner = collapsedOwnerByNodeID.Get(e.TargetNodeID);
        if (srcOwner && tgtOwner && DiagramIdsEqual(srcOwner.ID, tgtOwner.ID)) continue;
        if (!srcOwner && !tgtOwner) {
            edges.push({ Edge: e, RoutedEdge: e });
            continue;
        }
        edges.push({
            Edge: e,
            RoutedEdge: {
                ...e,
                SourceNodeID: srcOwner ? srcOwner.ID : e.SourceNodeID,
                SourcePortID: srcOwner ? undefined : e.SourcePortID,
                SourceSide: srcOwner ? 'auto' : e.SourceSide,
                TargetNodeID: tgtOwner ? tgtOwner.ID : e.TargetNodeID,
                TargetPortID: tgtOwner ? undefined : e.TargetPortID,
                TargetSide: tgtOwner ? 'auto' : e.TargetSide,
                Waypoints: undefined,
            },
        });
    }
    return edges;
}

function collectVisibleDomPageSlice(doc: DiagramDocument, pageID: string): VisibleDomPageSlice {
    const layers = doc.Layers ?? [];
    const visibleLayers = new DiagramIdSet(
        layers.filter((l) => l.Visible && DiagramIdsEqual(l.PageID, pageID)).map((l) => l.ID),
    );
    const lockedLayers = new DiagramIdSet(
        layers.filter((l) => l.Locked && DiagramIdsEqual(l.PageID, pageID)).map((l) => l.ID),
    );
    const isVisible = (item: { PageID?: string; LayerID?: string }): boolean =>
        layers.length === 0 ? !item.PageID || DiagramIdsEqual(item.PageID, pageID) : visibleLayers.Has(item.LayerID);

    const layerGroups = doc.Groups.filter(isVisible);
    const layerGroupById = new DiagramIdMap<DiagramGroup>();
    for (const g of layerGroups) layerGroupById.Set(g.ID, g);
    const collapsedCache = new DiagramIdMap<DiagramGroup | null>();

    const groups: DiagramGroup[] = [];
    const collapsedGroupProxies: DiagramNode[] = [];
    const collapsedGroupHeightMap = new DiagramIdMap<number>();
    for (const g of layerGroups) {
        if (findOutermostCollapsedGroup(g.ParentGroupID, layerGroupById, collapsedCache)) continue;
        groups.push(g);
        if (g.Collapsed) {
            const headerH = ComputeDiagramDomGroupHeaderHeight(g);
            collapsedGroupHeightMap.Set(g.ID, headerH);
            collapsedGroupProxies.push({
                ID: g.ID,
                Kind: 'group',
                Label: g.Label,
                PageID: g.PageID,
                LayerID: g.LayerID,
                Position: { X: g.Position.X, Y: g.Position.Y },
                Size: { Width: g.Size.Width, Height: headerH },
                Ports: [],
            });
        }
    }

    const layerNodes = doc.Nodes.filter(isVisible);
    const layerNodeIDs = new DiagramIdSet(layerNodes.map((n) => n.ID));
    const nodes: DiagramNode[] = [];
    const collapsedOwnerByNodeID = new DiagramIdMap<DiagramGroup>();
    for (const n of layerNodes) {
        const owner = findOutermostCollapsedGroup(n.GroupID, layerGroupById, collapsedCache);
        if (owner) collapsedOwnerByNodeID.Set(n.ID, owner);
        else nodes.push(n);
    }

    const orderedPageLayers = layers
        .filter((l) => DiagramIdsEqual(l.PageID, pageID))
        .sort(CompareDiagramOrder);
    const rawEdges = collectEffectiveDomPageEdges(doc.Edges, isVisible, layerNodeIDs, collapsedOwnerByNodeID);
    const paintCmp = orderedPageLayers.length > 0 ? DiagramPaintComparator(orderedPageLayers) : null;
    const sortedEdges = paintCmp
        ? [...rawEdges].sort((a, b) => paintCmp({ item: a.Edge, rank: 1 }, { item: b.Edge, rank: 1 }))
        : rawEdges;

    return {
        Groups: groups,
        CollapsedGroupProxies: collapsedGroupProxies,
        CollapsedGroupHeightMap: collapsedGroupHeightMap,
        Nodes: nodes,
        Edges: sortedEdges,
        Annotations: (doc.Annotations ?? []).filter(isVisible),
        LockedLayers: lockedLayers,
    };
}

function canonicalizeJsonValue(value: unknown): unknown {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map((item) => canonicalizeJsonValue(item));
    const src = value as Record<string, unknown>;
    const sorted = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(src).sort()) {
        const prop = src[key];
        if (prop !== undefined) {
            Object.defineProperty(sorted, key, {
                value: canonicalizeJsonValue(prop),
                enumerable: true,
                configurable: true,
                writable: true,
            });
        }
    }
    return sorted;
}

function serializeDiagramDocumentForHistory(doc: DiagramDocument): string {
    try {
        // Clone with the exact same pipeline as DiagramDocumentStore.normalizeDocument first
        // so Proxy wrappers on Nodes/Edges/Groups select the identical CloneDiagramValue path.
        const cloned = CloneDiagramValue({
            ...doc,
            Nodes: doc.Nodes ?? [],
            Edges: doc.Edges ?? [],
            Groups: doc.Groups ?? [],
        });
        const normalized = {
            ...cloned,
            ID: cloned.ID.trim(),
            SchemaVersion: cloned.SchemaVersion ?? DIAGRAM_SCHEMA_VERSION,
            Direction: cloned.Direction ?? 'horizontal',
            DefaultRouting: cloned.DefaultRouting ?? 'orthogonal',
            Nodes: cloned.Nodes.map((n) => ({
                ...n,
                Kind: n.Kind ?? 'process',
                Ports: n.Ports ?? [],
            })),
            Edges: cloned.Edges,
            Groups: cloned.Groups.map((g) => ({
                ...g,
                Kind: g.Kind === 'swimlane' ? 'swimlane' : 'group',
            })),
        };
        const jsonNormalized: unknown = JSON.parse(JSON.stringify(normalized));
        return JSON.stringify(canonicalizeJsonValue(jsonNormalized));
    } catch {
        return '';
    }
}
