/**
 * @module erd-diagram.component
 * @description
 * Schema-grouped Entity Relationship Diagram backed by `@memberjunction/diagram-core`.
 * Preserves rich table-field cards (PK/FK badges, column types, expand/collapse) and
 * all legacy public inputs/outputs while delegating corridor-indexed A* orthogonal FK
 * routing, shaded SQL Schema group boxes, viewport pan/zoom/fit/marquee math, minimap,
 * magnetic alignment snap guides, align/distribute tools, crow's-foot cardinality markers,
 * incremental rerouting, and multi-format exports (.vsdx, .drawio, Mermaid erDiagram,
 * standalone SVG, PNG, JSON) to `@memberjunction/diagram-core`.
 */

import {
    Component,
    Input,
    Output,
    EventEmitter,
    ElementRef,
    ViewChild,
    HostBinding,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    AfterViewInit,
    OnDestroy,
    OnChanges,
    SimpleChanges,
    NgZone,
    inject,
} from '@angular/core';
import { NormalizeUUID } from '@memberjunction/global';
import {
    AlignDiagramNodes,
    CanonicalDiagramKey,
    ComputeAlignmentGuides,
    ComputeDiagramRoutes,
    ComputeFitViewport,
    ComputeGroupBoundsForChildren,
    ComputeMarqueeSelection,
    DiagramIdMap,
    DiagramIdSet,
    DiagramIdsEqual,
    DiagramRouteCache,
    DistributeDiagramNodes,
    NormalizeRect,
    ScreenToCanvasPoint,
    SnapPointToGrid,
    ZoomViewportAtPoint,
    type DiagramAlignment,
    type DiagramCardinality,
    type DiagramDistributionAxis,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramObstacleRect,
    type DiagramPoint,
    type DiagramRect,
    type DiagramRouteResult,
    type DiagramSnapGuide,
    type DiagramViewport,
} from '@memberjunction/diagram-core';
import {
    MinimapClientPointToCanvasCenter,
    RenderDiagramMinimap,
    type DiagramMinimapTransform,
} from '@memberjunction/diagram-core/dom';
import {
    ERDNode,
    ERDField,
    ERDLink,
    ERDConfig,
    ERDExportFormat,
    ERDExportOutput,
    ERDNodeClickEvent,
    ERDNodeDoubleClickEvent,
    ERDLinkClickEvent,
    ERDZoomEvent,
    ERDState,
    ERDNodeHoverEvent,
    ERDLinkHoverEvent,
    ERDNodeContextMenuEvent,
    ERDLinkContextMenuEvent,
    ERDDiagramContextMenuEvent,
    ERDNodeDragEvent,
} from '../interfaces/erd-types';
import {
    ComputeErdLayout,
    PointsToPath,
    GetNeighbors,
    type ErdLayout,
    type LaidOutNode,
    type LaidOutEdge,
    type LaidOutBand,
} from '../layout/compute-erd-layout';
import { ComputeDagreLayout } from '../layout/compute-dagre-layout';
import {
    BuildErdDiagramDocument,
    BuildErdHeaderObstacles,
    ComputeErdEdgeLabels,
    DEFAULT_ERD_FIELD_HEIGHT_PX,
    DEFAULT_ERD_HEADER_HEIGHT_PX,
    EstimateErdLabelSize,
    RouteErdLayoutWithDiagramCore,
    type ErdEdgeLabelPlacement,
} from '../layout/diagram-erd';
import { BuildNormalizedDeniedFieldsMap, FilterAuthorizedERDFields } from '../utils/entity-to-erd-adapter';
import { DownloadErdExport, ExportErdDiagram, ExportErdDocumentToSvgString } from '../utils/erd-export';

// ──────────────────────────────────────────────────────────────────────────
// Internal view-model types
// ──────────────────────────────────────────────────────────────────────────

interface SchemaChip {
    name: string;
    count: number;
    active: boolean;
}

/** 2D transform (pan x/y + zoom scale) for the SVG stage. */
interface Transform {
    x: number;
    y: number;
    k: number;
}

/** Number of semantic design-token shading tones cycled across SQL schema bands. */
const SCHEMA_BAND_TONE_COUNT = 5; // Maps schema names to 5 semantic color-mix CSS classes.
/** Default grid snap step (px) applied while dragging ERD cards unless overridden by config.gridSize. */
const DEFAULT_CARD_GRID_SNAP_PX = 10; // Smooth 10px card placement grid when snap is enabled.
/** Pixels of pointer movement before mousedown transitions into a pan, drag, or marquee gesture. */
const POINTER_DRAG_THRESHOLD_PX = 4; // Prevents short click jitter from starting drags.
/** Default outer padding (px) around the ERD diagram when computing fit-to-view. */
const FIT_TO_VIEW_PADDING_PX = 60; // Matches existing ERD fit margin around schema bands.
/** Debounce delay (ms) for ERD search input so dense 1,000-table diagrams do not recompute per keystroke (F-7). */
const SEARCH_DEBOUNCE_MS = 180; // Keeps typing responsive while avoiding synchronous 1,000-table layout per keypress.
/** Maximum non-incident edges rerouted synchronously per animation frame during interactive card drag (§6.8, F-7). */
const DRAG_FRAME_REROUTE_BATCH_SIZE = 32; // Keeps incremental drag viewport frames <= 32 ms while progressive frames finish the rest.
/** Orthogonal corner radius (px) for incremental drag reroutes matching diagram-erd.ts. */
const INCREMENTAL_CORNER_RADIUS_PX = 8; // Matches DEFAULT_ERD_CORNER_RADIUS_PX.
/** Orthogonal port exit stub length (px) for incremental drag reroutes matching diagram-erd.ts. */
const INCREMENTAL_STUB_OFFSET_PX = 18; // Matches DEFAULT_ERD_STUB_OFFSET_PX.
/** Obstacle clearance (px) for incremental drag reroutes matching diagram-erd.ts. */
const INCREMENTAL_CLEARANCE_PX = 12; // Matches DEFAULT_ERD_CLEARANCE_PX.

@Component({
    standalone: false,
    selector: 'mj-erd-diagram',
    templateUrl: './erd-diagram.component.html',
    styleUrls: ['./erd-diagram.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ERDDiagramComponent implements AfterViewInit, OnDestroy, OnChanges {

    private readonly cdr = inject(ChangeDetectorRef);
    private readonly host = inject(ElementRef);
    private readonly zone = inject(NgZone);

    // ─── INPUTS ───────────────────────────────────────────────────────────

    @Input() public Nodes: ERDNode[] = [];

    /** @deprecated Use {@link Nodes}. */
    @Input() public set nodes(value: ERDNode[]) {
        this.Nodes = value;
    }
    /** @deprecated Use {@link Nodes}. */
    public get nodes(): ERDNode[] {
        return this.Nodes;
    }

    @Input() public SelectedNodeId: string | null = null;

    /** @deprecated Use {@link SelectedNodeId}. */
    @Input() public set selectedNodeId(value: string | null) {
        this.SelectedNodeId = value;
    }
    /** @deprecated Use {@link SelectedNodeId}. */
    public get selectedNodeId(): string | null {
        return this.SelectedNodeId;
    }

    @Input() public HighlightedNodeIds: string[] = [];

    /** @deprecated Use {@link HighlightedNodeIds}. */
    @Input() public set highlightedNodeIds(value: string[]) {
        this.HighlightedNodeIds = value;
    }
    /** @deprecated Use {@link HighlightedNodeIds}. */
    public get highlightedNodeIds(): string[] {
        return this.HighlightedNodeIds;
    }

    @Input() public FocusNodeId: string | null = null;

    /** @deprecated Use {@link FocusNodeId}. */
    @Input() public set focusNodeId(value: string | null) {
        this.FocusNodeId = value;
    }
    /** @deprecated Use {@link FocusNodeId}. */
    public get focusNodeId(): string | null {
        return this.FocusNodeId;
    }

    @Input() public FocusDepth = 1;

    /** @deprecated Use {@link FocusDepth}. */
    @Input() public set focusDepth(value: ERDDiagramComponent['FocusDepth']) {
        this.FocusDepth = value;
    }
    /** @deprecated Use {@link FocusDepth}. */
    public get focusDepth(): ERDDiagramComponent['FocusDepth'] {
        return this.FocusDepth;
    }

    @Input() public IsRefreshing = false;

    /** @deprecated Use {@link IsRefreshing}. */
    @Input() public set isRefreshing(value: ERDDiagramComponent['IsRefreshing']) {
        this.IsRefreshing = value;
    }
    /** @deprecated Use {@link IsRefreshing}. */
    public get isRefreshing(): ERDDiagramComponent['IsRefreshing'] {
        return this.IsRefreshing;
    }

    @Input() public ReadOnly = false;

    /** @deprecated Use {@link ReadOnly}. */
    @Input() public set readOnly(value: ERDDiagramComponent['ReadOnly']) {
        this.ReadOnly = value;
    }
    /** @deprecated Use {@link ReadOnly}. */
    public get readOnly(): ERDDiagramComponent['ReadOnly'] {
        return this.ReadOnly;
    }

    @Input() public config: ERDConfig = {};

    @Input() public ShowHeader = true;

    /** @deprecated Use {@link ShowHeader}. */
    @Input() public set showHeader(value: ERDDiagramComponent['ShowHeader']) {
        this.ShowHeader = value;
    }
    /** @deprecated Use {@link ShowHeader}. */
    public get showHeader(): ERDDiagramComponent['ShowHeader'] {
        return this.ShowHeader;
    }

    @Input() public HeaderTitle = 'Entity Relationship Diagram';
    @Input() public ShowSaveAsEditableDiagram = false;

    /** @deprecated Use {@link HeaderTitle}. */
    @Input() public set headerTitle(value: ERDDiagramComponent['HeaderTitle']) {
        this.HeaderTitle = value;
    }
    /** @deprecated Use {@link HeaderTitle}. */
    public get headerTitle(): ERDDiagramComponent['HeaderTitle'] {
        return this.HeaderTitle;
    }

    /** Optional per-entity map of denied field names omitted from cards, ports, and exports. */
    @Input() public DeniedFieldsByEntityId?: ReadonlyMap<string, ReadonlySet<string>>;

    // ─── OUTPUTS (preserved from legacy API) ──────────────────────────────

    @Output() public NodeClick = new EventEmitter<ERDNodeClickEvent>();
    /** @deprecated Use {@link NodeClick}. */
    @Output() public nodeClick = this.NodeClick;

    @Output() public NodeDoubleClick = new EventEmitter<ERDNodeDoubleClickEvent>();
    /** @deprecated Use {@link NodeDoubleClick}. */
    @Output() public nodeDoubleClick = this.NodeDoubleClick;

    @Output() public NodeSelected = new EventEmitter<ERDNode>();
    /** @deprecated Use {@link NodeSelected}. */
    @Output() public nodeSelected = this.NodeSelected;

    @Output() public NodeDeselected = new EventEmitter<void>();
    /** @deprecated Use {@link NodeDeselected}. */
    @Output() public nodeDeselected = this.NodeDeselected;

    @Output() public LinkClick = new EventEmitter<ERDLinkClickEvent>();
    /** @deprecated Use {@link LinkClick}. */
    @Output() public linkClick = this.LinkClick;

    @Output() public NodeHover = new EventEmitter<ERDNodeHoverEvent>();
    /** @deprecated Use {@link NodeHover}. */
    @Output() public nodeHover = this.NodeHover;

    @Output() public NodeHoverEnd = new EventEmitter<ERDNode>();
    /** @deprecated Use {@link NodeHoverEnd}. */
    @Output() public nodeHoverEnd = this.NodeHoverEnd;

    @Output() public LinkHover = new EventEmitter<ERDLinkHoverEvent>();
    /** @deprecated Use {@link LinkHover}. */
    @Output() public linkHover = this.LinkHover;

    @Output() public LinkHoverEnd = new EventEmitter<ERDLink>();
    /** @deprecated Use {@link LinkHoverEnd}. */
    @Output() public linkHoverEnd = this.LinkHoverEnd;

    @Output() public NodeContextMenu = new EventEmitter<ERDNodeContextMenuEvent>();
    /** @deprecated Use {@link NodeContextMenu}. */
    @Output() public nodeContextMenu = this.NodeContextMenu;

    @Output() public LinkContextMenu = new EventEmitter<ERDLinkContextMenuEvent>();
    /** @deprecated Use {@link LinkContextMenu}. */
    @Output() public linkContextMenu = this.LinkContextMenu;

    @Output() public DiagramContextMenu = new EventEmitter<ERDDiagramContextMenuEvent>();
    /** @deprecated Use {@link DiagramContextMenu}. */
    @Output() public diagramContextMenu = this.DiagramContextMenu;

    @Output() public NodeDragStart = new EventEmitter<ERDNodeDragEvent>();
    /** @deprecated Use {@link NodeDragStart}. */
    @Output() public nodeDragStart = this.NodeDragStart;

    @Output() public NodeDragEnd = new EventEmitter<ERDNodeDragEvent>();
    /** @deprecated Use {@link NodeDragEnd}. */
    @Output() public nodeDragEnd = this.NodeDragEnd;

    @Output() public ZoomChange = new EventEmitter<ERDZoomEvent>();
    /** @deprecated Use {@link ZoomChange}. */
    @Output() public zoomChange = this.ZoomChange;

    @Output() public RefreshRequested = new EventEmitter<void>();
    /** @deprecated Use {@link RefreshRequested}. */
    @Output() public refreshRequested = this.RefreshRequested;

    @Output() public LayoutComplete = new EventEmitter<void>();
    /** @deprecated Use {@link LayoutComplete}. */
    @Output() public layoutComplete = this.LayoutComplete;
    @Output() public SaveAsEditableDiagramClick = new EventEmitter<void>();

    @Output() public StateChange = new EventEmitter<ERDState>();
    /** @deprecated Use {@link StateChange}. */
    @Output() public stateChange = this.StateChange;

    /** Emitted after an ERD diagram export completes. */
    @Output() public ExportCompleted = new EventEmitter<ERDExportOutput>();

    /** Emitted when an ERD export fails so hosts and users receive explicit error diagnostics (F-1). */
    @Output() public ExportFailed = new EventEmitter<{ Format: ERDExportFormat; Error: string }>();

    // ─── VIEW CHILDREN ────────────────────────────────────────────────────

    @ViewChild('canvasRef', { static: false }) private canvasRef?: ElementRef<SVGSVGElement>;
    private minimapEl?: ElementRef<HTMLDivElement>;
    @ViewChild('minimapRef', { static: false })
    private set minimapRef(value: ElementRef<HTMLDivElement> | undefined) {
        this.minimapEl = value;
        if (value && this.ShowMinimap) {
            this.renderMinimap();
        }
    }
    private get minimapRef(): ElementRef<HTMLDivElement> | undefined {
        return this.minimapEl;
    }

    // ─── STATE ────────────────────────────────────────────────────────────

    /** Current pan + zoom. */
    public transform: Transform = { x: 0, y: 0, k: 1 };

    /** Set of schema names the user has filtered IN. Null means "all". */
    public ActiveSchemas: Set<string> | null = null;
    /** @deprecated Use {@link ActiveSchemas}. */
    public get activeSchemas(): Set<string> | null { return this.ActiveSchemas; }
    /** @deprecated Use {@link ActiveSchemas}. */
    public set activeSchemas(value: Set<string> | null) { this.ActiveSchemas = value; }

    /** Search query string. */
    public SearchQuery = '';
    /** @deprecated Use {@link SearchQuery}. */
    public get searchQuery(): string { return this.SearchQuery; }
    /** @deprecated Use {@link SearchQuery}. */
    public set searchQuery(value: string) { this.SearchQuery = value; }

    /** Node IDs the user has clicked "+N more fields" on. */
    public expandedNodeIds = new Set<string>();

    /** Multi-selected node IDs (for alignment, distribution, and batch drag). */
    public SelectedNodeIds = new Set<string>();

    /** Active magnetic alignment snap guides rendered during card drag. */
    public SnapGuides: DiagramSnapGuide[] = [];

    /** Active Shift+drag marquee selection rectangle in canvas coordinates. */
    public MarqueeRect: DiagramRect | null = null;

    /** Whether the interactive corner minimap is visible. */
    public ShowMinimap = false;

    /** Whether the multi-format export dropdown menu is open. */
    public ExportMenuOpen = false;

    /** Non-null user-visible error message when a diagram export fails (F-1). */
    public ExportError: string | null = null;

    /** ID of the node currently being dragged, if any. */
    public DraggingNodeId: string | null = null;

    /** Node currently being hovered (for highlight preview). */
    public HoverNodeId: string | null = null;
    /** @deprecated Use {@link HoverNodeId}. */
    public get hoverNodeId(): string | null { return this.HoverNodeId; }
    /** @deprecated Use {@link HoverNodeId}. */
    public set hoverNodeId(value: string | null) { this.HoverNodeId = value; }

    /** Edge currently hovered or keyboard-focused so cramped/truncated FK names reveal in full (F-4). */
    public HoveredEdgeId: string | null = null;

    /** Cached layout — recomputed when nodes, filter, search or expansion changes. */
    public Layout: ErdLayout = { nodes: [], edges: [], bands: [], totalWidth: 0, totalHeight: 0 };
    /** @deprecated Use {@link Layout}. */
    public get layout(): ErdLayout { return this.Layout; }
    /** @deprecated Use {@link Layout}. */
    public set layout(value: ErdLayout) { this.Layout = value; }

    /** Active layout algorithm ('schema-grid' or 'dagre'). */
    public ActiveLayout: 'schema-grid' | 'dagre' = 'schema-grid';
    /** @deprecated Use {@link ActiveLayout}. */
    public get activeLayout(): 'schema-grid' | 'dagre' { return this.ActiveLayout; }
    /** @deprecated Use {@link ActiveLayout}. */
    public set activeLayout(value: 'schema-grid' | 'dagre') { this.ActiveLayout = value; }

    /** Derived schema summary for the chip row. */
    public SchemaChips: SchemaChip[] = [];
    /** @deprecated Use {@link SchemaChips}. */
    public get schemaChips(): SchemaChip[] { return this.SchemaChips; }
    /** @deprecated Use {@link SchemaChips}. */
    public set schemaChips(value: SchemaChip[]) { this.SchemaChips = value; }

    /** Derived — number of entities currently visible. */
    public VisibleCount = 0;
    /** @deprecated Use {@link VisibleCount}. */
    public get visibleCount(): number { return this.VisibleCount; }
    /** @deprecated Use {@link VisibleCount}. */
    public set visibleCount(value: number) { this.VisibleCount = value; }

    /** Icon for the empty state — honours `config.emptyStateIcon` when provided. */
    public get EmptyStateIcon(): string {
        return this.config.emptyStateIcon || 'fa-solid fa-diagram-project';
    }
    /** @deprecated Use {@link EmptyStateIcon}. */
    public get emptyStateIcon(): string { return this.EmptyStateIcon; }

    /** Title for the empty state — distinguishes "nothing here" from "filtered to nothing". */
    public get EmptyStateTitle(): string {
        return this.TotalCount === 0
            ? (this.config.emptyStateMessage || 'No entities to display')
            : 'No entities match';
    }
    /** @deprecated Use {@link EmptyStateTitle}. */
    public get emptyStateTitle(): string { return this.EmptyStateTitle; }

    /** Derived — total entities in the input, before any filtering. */
    public TotalCount = 0;
    /** @deprecated Use {@link TotalCount}. */
    public get totalCount(): number { return this.TotalCount; }
    /** @deprecated Use {@link TotalCount}. */
    public set totalCount(value: number) { this.TotalCount = value; }

    /** Derived — the Set of IDs in the focus/hover neighbourhood (null when no highlight active). */
    public HighlightSet: Set<string> | null = null;
    /** @deprecated Use {@link HighlightSet}. */
    public get highlightSet(): Set<string> | null { return this.HighlightSet; }
    /** @deprecated Use {@link HighlightSet}. */
    public set highlightSet(value: Set<string> | null) { this.HighlightSet = value; }

    /** Derived — the single selected entity, if any. */
    public SelectedEntity: ERDNode | null = null;
    /** @deprecated Use {@link SelectedEntity}. */
    public get selectedEntity(): ERDNode | null { return this.SelectedEntity; }
    /** @deprecated Use {@link SelectedEntity}. */
    public set selectedEntity(value: ERDNode | null) { this.SelectedEntity = value; }

    /** Panning state for cursor binding. */
    public Panning = false;
    /** @deprecated Use {@link Panning}. */
    public get panning(): boolean { return this.Panning; }
    /** @deprecated Use {@link Panning}. */
    public set panning(value: boolean) { this.Panning = value; }

    /** Whether alignment controls should be active (2+ unlocked cards selected). */
    public get CanAlignSelection(): boolean {
        return !this.ReadOnly && (this.config.enableAlignmentTools ?? true) && this.SelectedNodeIds.size >= 2;
    }

    /** Whether distribution controls should be active (3+ unlocked cards selected). */
    public get CanDistributeSelection(): boolean {
        return !this.ReadOnly && (this.config.enableAlignmentTools ?? true) && this.SelectedNodeIds.size >= 3;
    }

    /** Whether export dropdown menu is visible in toolbar. */
    public get ShowExportControl(): boolean {
        return this.config.showExportMenu ?? true;
    }

    /** Incremental spatial route cache owned by this ERD instance. */
    private readonly routeCache = new DiagramRouteCache();
    /** User-dragged / aligned node positions preserved across expand/collapse & state save. */
    private readonly customPositions = new Map<string, { x: number; y: number }>();
    /** Minimap transform returned by `RenderDiagramMinimap` for click-to-pan navigation. */
    private minimapTransform: DiagramMinimapTransform | null = null;

    private panStart: { x: number; y: number } | null = null;
    private dragOrigin: { clientX: number; clientY: number } | null = null;
    private dragMoved = false;
    private marqueeOriginCanvas: DiagramPoint | null = null;
    private nodeDragState: {
        node: LaidOutNode;
        startClientX: number;
        startClientY: number;
        started: boolean;
        initialPositions: Map<string, { x: number; y: number }>;
    } | null = null;

    private boundWindowMove?: (e: MouseEvent) => void;
    private boundWindowUp?: (e: MouseEvent) => void;
    private resizeObserver?: ResizeObserver;
    private searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    private dragRafId: number | null = null;
    private pendingDragEvent: MouseEvent | null = null;
    private progressiveRerouteRafId: number | null = null;
    private pendingProgressiveEdgeIds: string[] = [];
    private minimapRafId: number | null = null;
    private cachedEdgeLabelsLayoutRef: ErdLayout | null = null;
    private cachedEdgeLabelsHoverKey: string | null = null;
    private cachedEdgeLabelsCrowsFoot = true;
    private cachedEdgeLabels = new DiagramIdMap<ErdEdgeLabelPlacement>();

    @HostBinding('class.erd-root') readonly rootClass = true;

    // ─── LIFECYCLE ────────────────────────────────────────────────────────

    public ngOnChanges(changes: SimpleChanges): void {
        const nodesChanged = Boolean(changes['nodes'] || changes['Nodes']);
        const deniedChanged = Boolean(changes['DeniedFieldsByEntityId']);
        const configChanged = this.configAffectsLayout(
            changes['config']?.previousValue as ERDConfig | undefined,
            changes['config']?.currentValue as ERDConfig | undefined,
        );
        if (nodesChanged || configChanged || deniedChanged) {
            if (nodesChanged) {
                this.ActiveSchemas = null;
                this.expandedNodeIds = new Set();
                this.SelectedNodeIds = new Set();
                this.HoverNodeId = null;
                this.HoveredEdgeId = null;
                this.customPositions.clear();
                this.routeCache.InvalidateAll();
            }
            if (this.config.layoutAlgorithm === 'dagre') this.ActiveLayout = 'dagre';
            else if (this.config.layoutAlgorithm === 'schema-grid') this.ActiveLayout = 'schema-grid';
            if (changes['config'] && this.config.showMinimap !== undefined) {
                this.ShowMinimap = this.config.showMinimap;
            }
            this.recompute();
            queueMicrotask(() => this.FitToView());
        }
        if (changes['focusNodeId'] || changes['FocusNodeId']) {
            this.updateHighlightSet();
            this.cdr.markForCheck();
        }
    }

    private configAffectsLayout(prev: ERDConfig | undefined, curr: ERDConfig | undefined): boolean {
        if (prev === curr) return false;
        return (
            (prev?.nodeWidth ?? null) !== (curr?.nodeWidth ?? null) ||
            (prev?.fieldHeight ?? null) !== (curr?.fieldHeight ?? null) ||
            (prev?.showAllFields ?? null) !== (curr?.showAllFields ?? null) ||
            (prev?.showSchemaBands ?? null) !== (curr?.showSchemaBands ?? null) ||
            (prev?.crowsFoot ?? null) !== (curr?.crowsFoot ?? null) ||
            (prev?.maxFitZoom ?? null) !== (curr?.maxFitZoom ?? null) ||
            (prev?.minZoom ?? null) !== (curr?.minZoom ?? null) ||
            (prev?.maxZoom ?? null) !== (curr?.maxZoom ?? null) ||
            (prev?.showMinimap ?? null) !== (curr?.showMinimap ?? null)
        );
    }

    public ngAfterViewInit(): void {
        if (this.config.showMinimap !== undefined) {
            this.ShowMinimap = this.config.showMinimap;
        }
        this.resizeObserver = this.watchResize();
        this.recompute();
        queueMicrotask(() => {
            this.FitToView();
            this.renderMinimap();
        });
    }

    public ngOnDestroy(): void {
        this.resizeObserver?.disconnect();
        this.detachWindowDragListeners();
        this.cancelScheduledTimersAndFrames();
    }

    private cancelScheduledTimersAndFrames(): void {
        if (this.searchDebounceTimer !== null) {
            clearTimeout(this.searchDebounceTimer);
            this.searchDebounceTimer = null;
        }
        if (this.dragRafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this.dragRafId);
            this.dragRafId = null;
        }
        this.pendingDragEvent = null;
        this.cancelProgressiveReroute();
        if (this.minimapRafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this.minimapRafId);
            this.minimapRafId = null;
        }
    }

    private cancelProgressiveRerouteTimerOnly(): void {
        if (this.progressiveRerouteRafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this.progressiveRerouteRafId);
            this.progressiveRerouteRafId = null;
        }
    }

    private cancelProgressiveReroute(): void {
        this.cancelProgressiveRerouteTimerOnly();
        this.pendingProgressiveEdgeIds = [];
    }

    /** Read-only diagnostic accessor returning the current incremental route cached for `edgeId`. */
    public GetCachedRoute(edgeId: string): DiagramRouteResult | undefined {
        return this.routeCache.GetCachedRoute(edgeId);
    }

    // ─── RECOMPUTATION & INCREMENTAL REROUTE ──────────────────────────────

    private recompute(): void {
        this.cancelProgressiveReroute();
        this.TotalCount = this.Nodes.length;
        const filteredBySchema = this.ActiveSchemas
            ? this.Nodes.filter((n) => this.ActiveSchemas!.has(n.schemaName || '_'))
            : this.Nodes;

        const normalizedDenied = BuildNormalizedDeniedFieldsMap(this.DeniedFieldsByEntityId);
        const q = this.SearchQuery.trim().toLowerCase();
        const filtered = q
            ? filteredBySchema.filter((n) => {
                if (n.name.toLowerCase().includes(q) || (n.schemaName?.toLowerCase().includes(q) ?? false)) {
                    return true;
                }
                const denied = normalizedDenied.get(NormalizeUUID(n.id));
                const authorizedFields = FilterAuthorizedERDFields(n.fields, denied);
                return authorizedFields.some((f) => f.name.toLowerCase().includes(q));
            })
            : filteredBySchema;

        this.VisibleCount = filtered.length;
        const commonOpts = {
            nodeWidth: this.config.nodeWidth ?? 220,
            fieldHeight: this.config.fieldHeight ?? 22,
            expandedNodeIds: this.expandedNodeIds,
            showAllFields: this.config.showAllFields ?? false,
            RouteCache: this.routeCache,
            DeniedFieldsByEntityId: normalizedDenied,
            CrowsFoot: this.config.crowsFoot ?? true,
        };

        const computed = this.ActiveLayout === 'dagre'
            ? ComputeDagreLayout(filtered, {
                ...commonOpts,
                RankDir: this.config.dagreConfig?.rankDir ?? 'LR',
                NodeSep: this.config.dagreConfig?.nodeSep,
                RankSep: this.config.dagreConfig?.rankSep,
            })
            : ComputeErdLayout(filtered, commonOpts);

        this.Layout = this.applyCustomPositionsIfPresent(computed);
        this.SchemaChips = this.buildSchemaChips();
        this.updateHighlightSet();
        this.updateSelectedEntity();
        this.cdr.markForCheck();
        queueMicrotask(() => this.renderMinimap());
    }

    private applyCustomPositionsIfPresent(base: ErdLayout): ErdLayout {
        if (this.customPositions.size === 0) return base;
        let movedAny = false;
        const positionedNodes = base.nodes.map((node) => {
            const override = this.customPositions.get(node.id);
            if (!override) return node;
            movedAny = true;
            return { ...node, x: override.x, y: override.y };
        });
        if (!movedAny) return base;
        const updatedBands = this.recomputeBandBoundsForNodes(positionedNodes, base.bands);
        return this.routeFromPositionedNodes(positionedNodes, updatedBands);
    }

    private rerouteIncremental(): void {
        const updatedBands = this.recomputeBandBoundsForNodes(this.Layout.nodes, this.Layout.bands);
        this.Layout = this.routeFromPositionedNodes(this.Layout.nodes, updatedBands);
        this.cdr.markForCheck();
        this.renderMinimap();
    }

    private routeFromPositionedNodes(nodes: LaidOutNode[], bands: LaidOutBand[]): ErdLayout {
        const routed = RouteErdLayoutWithDiagramCore(nodes, bands, {
            FieldHeight: this.config.fieldHeight ?? 22,
            RouteCache: this.routeCache,
            DeniedFieldsByEntityId: this.DeniedFieldsByEntityId,
            Title: this.HeaderTitle,
            CrowsFoot: this.config.crowsFoot ?? true,
        });
        let maxX = 0;
        let maxY = 0;
        for (const n of nodes) {
            maxX = Math.max(maxX, n.x + n.width + 40);
            maxY = Math.max(maxY, n.y + n.height + 40);
        }
        for (const b of bands) {
            maxX = Math.max(maxX, b.x + b.width + 40);
            maxY = Math.max(maxY, b.y + b.height + 40);
        }
        return {
            nodes,
            edges: routed.Edges,
            bands,
            totalWidth: Math.max(maxX, 80),
            totalHeight: Math.max(maxY, 80),
            routeDiagnostics: routed.Diagnostics,
            diagramDocument: routed.Document,
        };
    }

    private recomputeBandBoundsForNodes(nodes: readonly LaidOutNode[], bands: readonly LaidOutBand[]): LaidOutBand[] {
        if (bands.length === 0) return [];
        const nodesBySchema = new Map<string, DiagramRect[]>();
        for (const n of nodes) {
            const key = n.schemaName || '_';
            const list = nodesBySchema.get(key) ?? [];
            list.push({ X: n.x, Y: n.y, Width: n.width, Height: n.height });
            nodesBySchema.set(key, list);
        }
        return bands.map((band) => {
            const children = nodesBySchema.get(band.schemaName) ?? [];
            if (children.length === 0) return band;
            const resized = ComputeGroupBoundsForChildren(
                {
                    ID: `schema:${band.schemaName}`,
                    Kind: 'group',
                    Label: band.schemaName,
                    Position: { X: band.x, Y: band.y },
                    Size: { Width: band.width, Height: band.height },
                    Padding: 28,
                    HeaderHeight: 48,
                },
                children,
            );
            return {
                schemaName: band.schemaName,
                x: resized.Position.X,
                y: resized.Position.Y,
                width: resized.Size.Width,
                height: resized.Size.Height,
            };
        });
    }

    public SetLayoutAlgorithm(algo: 'schema-grid' | 'dagre'): void {
        if (this.ActiveLayout === algo) return;
        this.ActiveLayout = algo;
        this.customPositions.clear();
        this.routeCache.InvalidateAll();

        const hadSelection = Boolean(this.FocusNodeId || this.SelectedNodeId);
        this.FocusNodeId = null;
        this.SelectedNodeId = null;
        this.SelectedNodeIds = new Set();
        this.HoverNodeId = null;
        this.HoveredEdgeId = null;
        this.updateHighlightSet();
        this.updateSelectedEntity();
        if (hadSelection) this.NodeDeselected.emit();

        this.recompute();
        queueMicrotask(() => this.FitToView());
        this.StateChange.emit(this.GetState());
    }

    /** @deprecated Use {@link SetLayoutAlgorithm}. */
    public setLayoutAlgorithm(algo: 'schema-grid' | 'dagre'): void {
        return this.SetLayoutAlgorithm(algo);
    }

    private buildSchemaChips(): SchemaChip[] {
        const counts = new Map<string, number>();
        for (const n of this.Nodes) {
            const s = n.schemaName || '_';
            counts.set(s, (counts.get(s) ?? 0) + 1);
        }
        return [...counts.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([name, count]) => ({
                name,
                count,
                active: this.ActiveSchemas ? this.ActiveSchemas.has(name) : true,
            }));
    }

    private updateHighlightSet(): void {
        const id = this.FocusNodeId ?? this.HoverNodeId;
        if (!id) {
            this.HighlightSet = null;
            return;
        }
        const sourceNodes = this.Layout.nodes.length > 0 ? this.Layout.nodes : this.Nodes;
        this.HighlightSet = GetNeighbors(sourceNodes, id);
    }

    private updateSelectedEntity(): void {
        const id = this.FocusNodeId ?? this.SelectedNodeId;
        this.SelectedEntity = id ? this.Nodes.find((n) => n.id === id) ?? null : null;
    }

    private watchResize(): ResizeObserver {
        const observer = new ResizeObserver(() => {
            this.zone.run(() => {
                this.FitToView();
                this.renderMinimap();
            });
        });
        observer.observe(this.host.nativeElement);
        return observer;
    }

    // ─── PAN / ZOOM / FIT / MARQUEE (DELEGATED TO DIAGRAM-CORE) ───────────

    private toDiagramViewport(): DiagramViewport {
        return { X: this.transform.x, Y: this.transform.y, Scale: this.transform.k };
    }

    public OnBackgroundMouseDown(e: MouseEvent): void {
        if (e.button !== 0) return;
        this.ExportMenuOpen = false;

        if (e.shiftKey && !this.ReadOnly) {
            const svg = this.canvasRef?.nativeElement;
            if (svg) {
                const rect = svg.getBoundingClientRect();
                const screenPt = { X: e.clientX - rect.left, Y: e.clientY - rect.top };
                this.marqueeOriginCanvas = ScreenToCanvasPoint(screenPt, this.toDiagramViewport());
                this.MarqueeRect = { X: this.marqueeOriginCanvas.X, Y: this.marqueeOriginCanvas.Y, Width: 0, Height: 0 };
                this.attachWindowDragListeners(
                    (ev) => this.onMarqueeMove(ev),
                    (ev) => this.onMarqueeUp(ev),
                );
                return;
            }
        }

        if (this.config.enablePan === false) return;
        this.dragOrigin = { clientX: e.clientX, clientY: e.clientY };
        this.dragMoved = false;
        this.panStart = { x: e.clientX - this.transform.x, y: e.clientY - this.transform.y };
        this.attachWindowDragListeners(
            (ev) => this.onWindowMouseMove(ev),
            (ev) => this.onWindowMouseUp(ev),
        );
    }

    /** @deprecated Use {@link OnBackgroundMouseDown}. */
    public onBackgroundMouseDown(e: MouseEvent): void {
        return this.OnBackgroundMouseDown(e);
    }

    private onMarqueeMove(e: MouseEvent): void {
        const svg = this.canvasRef?.nativeElement;
        if (!svg || !this.marqueeOriginCanvas) return;
        const rect = svg.getBoundingClientRect();
        const curCanvas = ScreenToCanvasPoint(
            { X: e.clientX - rect.left, Y: e.clientY - rect.top },
            this.toDiagramViewport(),
        );
        this.MarqueeRect = NormalizeRect({
            X: this.marqueeOriginCanvas.X,
            Y: this.marqueeOriginCanvas.Y,
            Width: curCanvas.X - this.marqueeOriginCanvas.X,
            Height: curCanvas.Y - this.marqueeOriginCanvas.Y,
        });
        this.cdr.markForCheck();
    }

    private onMarqueeUp(_e: MouseEvent): void {
        if (this.MarqueeRect && (this.MarqueeRect.Width > 2 || this.MarqueeRect.Height > 2)) {
            const doc = this.Layout.diagramDocument ?? BuildErdDiagramDocument(this.Layout.nodes, this.Layout.bands, {
                DeniedFieldsByEntityId: this.DeniedFieldsByEntityId,
            });
            const sel = ComputeMarqueeSelection(doc, this.MarqueeRect, 'intersect');
            this.SelectedNodeIds = new Set(sel.NodeIDs);
            if (sel.NodeIDs.length === 1) {
                const only = this.Layout.nodes.find((n) => n.id === sel.NodeIDs[0]);
                if (only) {
                    this.SelectedNodeId = only.id;
                    this.FocusNodeId = only.id;
                    this.NodeSelected.emit(only);
                }
            }
            this.updateHighlightSet();
            this.updateSelectedEntity();
            this.renderMinimap();
        }
        this.MarqueeRect = null;
        this.marqueeOriginCanvas = null;
        this.detachWindowDragListeners();
        this.cdr.markForCheck();
    }

    private onWindowMouseMove(e: MouseEvent): void {
        if (!this.dragOrigin || !this.panStart) return;
        if (!this.Panning) {
            const dx = e.clientX - this.dragOrigin.clientX;
            const dy = e.clientY - this.dragOrigin.clientY;
            if (Math.hypot(dx, dy) < POINTER_DRAG_THRESHOLD_PX) return;
            this.Panning = true;
            this.dragMoved = true;
        }
        this.transform = {
            ...this.transform,
            x: e.clientX - this.panStart.x,
            y: e.clientY - this.panStart.y,
        };
        this.emitZoom();
        this.renderMinimap();
        this.cdr.markForCheck();
    }

    private onWindowMouseUp(_e: MouseEvent): void {
        if (this.dragMoved) {
            this.swallowNextSyntheticClick();
        }
        this.Panning = false;
        this.panStart = null;
        this.dragOrigin = null;
        this.dragMoved = false;
        this.detachWindowDragListeners();
    }

    // ─── CARD DRAG + SNAP GUIDES + INCREMENTAL REROUTING ─────────────────

    public OnNodeMouseDown(node: LaidOutNode, e: MouseEvent): void {
        if (e.button !== 0 || this.ReadOnly || this.config.enableDragging === false) return;
        e.stopPropagation();
        this.ExportMenuOpen = false;

        const movingIds = this.SelectedNodeIds.has(node.id)
            ? new Set(this.SelectedNodeIds)
            : new Set([node.id]);
        const initialPositions = new Map<string, { x: number; y: number }>();
        for (const n of this.Layout.nodes) {
            if (movingIds.has(n.id)) {
                initialPositions.set(n.id, { x: n.x, y: n.y });
            }
        }
        if (this.dragRafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this.dragRafId);
            this.dragRafId = null;
        }
        this.pendingDragEvent = null;
        this.nodeDragState = {
            node,
            startClientX: e.clientX,
            startClientY: e.clientY,
            started: false,
            initialPositions,
        };
        this.attachWindowDragListeners(
            (ev) => this.onNodeDragMove(ev),
            (ev) => this.onNodeDragUp(ev),
        );
    }

    private onNodeDragMove(e: MouseEvent): void {
        const drag = this.nodeDragState;
        if (!drag) return;

        // Leading-edge animation-frame coalescing: first move renders immediately, burst moves
        // arriving within the same frame coalesce to the latest pointer position on the next rAF.
        if (this.dragRafId !== null) {
            this.pendingDragEvent = e;
            return;
        }

        this.processNodeDragMove(e);
        if (this.nodeDragState && typeof requestAnimationFrame === 'function') {
            this.dragRafId = requestAnimationFrame(() => {
                this.dragRafId = null;
                const queued = this.pendingDragEvent;
                this.pendingDragEvent = null;
                if (queued && this.nodeDragState) {
                    this.processNodeDragMove(queued);
                }
            });
        }
    }

    private processNodeDragMove(e: MouseEvent): void {
        const drag = this.nodeDragState;
        if (!drag) return;
        const dxScreen = e.clientX - drag.startClientX;
        const dyScreen = e.clientY - drag.startClientY;

        if (!drag.started) {
            if (Math.hypot(dxScreen, dyScreen) < POINTER_DRAG_THRESHOLD_PX) return;
            const startPos = drag.initialPositions.get(drag.node.id) ?? { x: drag.node.x, y: drag.node.y };
            const startEvent: ERDNodeDragEvent = {
                node: drag.node,
                startPosition: { ...startPos },
                currentPosition: { ...startPos },
                cancel: false,
            };
            this.NodeDragStart.emit(startEvent);
            if (startEvent.cancel) {
                this.nodeDragState = null;
                this.detachWindowDragListeners();
                return;
            }
            drag.started = true;
            this.DraggingNodeId = drag.node.id;
        }

        const scale = this.transform.k > 0 ? this.transform.k : 1;
        const rawDx = dxScreen / scale;
        const rawDy = dyScreen / scale;
        const primaryInit = drag.initialPositions.get(drag.node.id)!;
        const gridSize = this.config.gridSize ?? DEFAULT_CARD_GRID_SNAP_PX;
        let nextPrimary = SnapPointToGrid({ X: primaryInit.x + rawDx, Y: primaryInit.y + rawDy }, gridSize);

        if (this.config.showSnapGuides ?? true) {
            const siblings: DiagramRect[] = this.Layout.nodes
                .filter((n) => !drag.initialPositions.has(n.id))
                .map((n) => ({ X: n.x, Y: n.y, Width: n.width, Height: n.height }));
            const snapped = ComputeAlignmentGuides(
                { X: nextPrimary.X, Y: nextPrimary.Y, Width: drag.node.width, Height: drag.node.height },
                siblings,
            );
            nextPrimary = snapped.Position;
            this.SnapGuides = snapped.Guides;
        } else {
            this.SnapGuides = [];
        }

        const appliedDx = nextPrimary.X - primaryInit.x;
        const appliedDy = nextPrimary.Y - primaryInit.y;
        const affectedSchemas = new Set<string>();
        const nextNodes = this.Layout.nodes.map((n) => {
            const init = drag.initialPositions.get(n.id);
            if (!init) return n;
            const pos = { x: Math.round(init.x + appliedDx), y: Math.round(init.y + appliedDy) };
            this.customPositions.set(n.id, pos);
            affectedSchemas.add(n.schemaName || '_');
            return { ...n, x: pos.x, y: pos.y };
        });

        const nextBands = this.recomputeAffectedBands(nextNodes, this.Layout.bands, affectedSchemas);
        this.applyIncrementalDragReroute(nextNodes, nextBands, drag.initialPositions);
        this.cdr.markForCheck();
        this.scheduleMinimapRender();
    }

    private onNodeDragUp(_e: MouseEvent): void {
        if (this.dragRafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this.dragRafId);
            this.dragRafId = null;
        }
        const queued = this.pendingDragEvent;
        this.pendingDragEvent = null;
        if (queued && this.nodeDragState) {
            this.processNodeDragMove(queued);
        }

        const drag = this.nodeDragState;
        this.nodeDragState = null;
        this.DraggingNodeId = null;
        this.SnapGuides = [];
        this.detachWindowDragListeners();

        if (drag?.started) {
            this.flushPendingProgressiveReroutes();
            this.swallowNextSyntheticClick();
            const startPos = drag.initialPositions.get(drag.node.id) ?? { x: drag.node.x, y: drag.node.y };
            const currentNode = this.Layout.nodes.find((n) => n.id === drag.node.id) ?? drag.node;
            this.NodeDragEnd.emit({
                node: currentNode,
                startPosition: { ...startPos },
                currentPosition: { x: currentNode.x, y: currentNode.y },
                cancel: false,
            });
            this.StateChange.emit(this.GetState());
            this.renderMinimap();
        }
        this.cdr.markForCheck();
    }

    private recomputeAffectedBands(
        nodes: readonly LaidOutNode[],
        bands: readonly LaidOutBand[],
        affectedSchemas: ReadonlySet<string>,
    ): LaidOutBand[] {
        if (bands.length === 0) return [];
        if (affectedSchemas.size === 0) return [...bands];
        const childrenBySchema = new Map<string, DiagramRect[]>();
        for (const n of nodes) {
            const key = n.schemaName || '_';
            if (!affectedSchemas.has(key)) continue;
            const list = childrenBySchema.get(key) ?? [];
            list.push({ X: n.x, Y: n.y, Width: n.width, Height: n.height });
            childrenBySchema.set(key, list);
        }
        return bands.map((band) => {
            if (!affectedSchemas.has(band.schemaName)) return band;
            const children = childrenBySchema.get(band.schemaName) ?? [];
            if (children.length === 0) return band;
            const resized = ComputeGroupBoundsForChildren(
                {
                    ID: `schema:${band.schemaName}`,
                    Kind: 'group',
                    Label: band.schemaName,
                    Position: { X: band.x, Y: band.y },
                    Size: { Width: band.width, Height: band.height },
                    Padding: 28,
                    HeaderHeight: 48,
                },
                children,
            );
            return {
                schemaName: band.schemaName,
                x: resized.Position.X,
                y: resized.Position.Y,
                width: resized.Size.Width,
                height: resized.Size.Height,
            };
        });
    }

    /**
     * Updates moved node & band geometry in-place, invalidates ONLY incident and intersecting
     * routes via `DiagramRouteCache`, routes the immediate batch synchronously within the 32ms
     * frame budget, and queues any remaining non-incident edges for progressive rAF completion.
     */
    private applyIncrementalDragReroute(
        nextNodes: LaidOutNode[],
        nextBands: LaidOutBand[],
        movedPositions: ReadonlyMap<string, { x: number; y: number }>,
    ): void {
        const baseDoc = this.Layout.diagramDocument;
        if (!baseDoc) {
            this.Layout = this.routeFromPositionedNodes(nextNodes, nextBands);
            return;
        }
        // Carry forward any unfinished progressive reroute edge IDs from prior moves rather than
        // dropping them (F-1): edges evicted on an earlier move are absent from routeCache and
        // would otherwise never be reported by the next SetObstacles() call.
        this.cancelProgressiveRerouteTimerOnly();
        const priorPendingIds = new DiagramIdSet(this.pendingProgressiveEdgeIds);
        this.pendingProgressiveEdgeIds = [];

        const movedSet = new DiagramIdSet(movedPositions.keys());
        const nodeById = new DiagramIdMap<LaidOutNode>();
        for (const n of nextNodes) nodeById.Set(n.id, n);
        const bandBySchema = new Map<string, LaidOutBand>();
        for (const b of nextBands) bandBySchema.set(b.schemaName, b);

        const patchedDoc: DiagramDocument = {
            ...baseDoc,
            Nodes: baseDoc.Nodes.map((dn) => {
                if (!movedSet.Has(dn.ID)) return dn;
                const moved = nodeById.Get(dn.ID);
                return moved ? { ...dn, Position: { X: moved.x, Y: moved.y } } : dn;
            }),
            Groups: baseDoc.Groups.map((dg) => {
                const band = bandBySchema.get(dg.Label);
                if (!band) return dg;
                if (
                    dg.Position.X === band.x &&
                    dg.Position.Y === band.y &&
                    dg.Size.Width === band.width &&
                    dg.Size.Height === band.height
                ) {
                    return dg;
                }
                return { ...dg, Position: { X: band.x, Y: band.y }, Size: { Width: band.width, Height: band.height } };
            }),
            Edges: baseDoc.Edges.map((edge) => this.updateIncidentEdgeSides(edge, movedSet, nodeById)),
        };

        const headerObstacles = BuildErdHeaderObstacles(nextBands);
        const allObstacles: DiagramObstacleRect[] = [
            ...nextNodes.map((n) => ({ ID: n.id, Kind: 'card' as const, X: n.x, Y: n.y, Width: n.width, Height: n.height })),
            ...headerObstacles,
        ];
        const invalidated = this.routeCache.SetObstacles(allObstacles);

        const incidentIds: string[] = [];
        const otherInvalidatedIds: string[] = [];
        for (const edge of patchedDoc.Edges) {
            const isIncident = movedSet.Has(edge.SourceNodeID) || movedSet.Has(edge.TargetNodeID);
            if (isIncident) {
                incidentIds.push(edge.ID);
            } else if (
                invalidated.Has(edge.ID) ||
                priorPendingIds.Has(edge.ID) ||
                !this.routeCache.HasCachedEdge(edge.ID)
            ) {
                otherInvalidatedIds.push(edge.ID);
            }
        }

        const immediateCount = Math.max(incidentIds.length, DRAG_FRAME_REROUTE_BATCH_SIZE);
        const orderedInvalidated = [...incidentIds, ...otherInvalidatedIds];
        const immediateBatch = orderedInvalidated.slice(0, immediateCount);
        const deferredBatch = orderedInvalidated.slice(immediateCount);

        const updatedEdges = immediateBatch.length > 0
            ? this.spliceReroutedEdgeBatch(patchedDoc, nextNodes, this.Layout.edges, headerObstacles, new DiagramIdSet(immediateBatch))
            : this.Layout.edges;

        this.Layout = this.assembleUpdatedLayout(nextNodes, nextBands, updatedEdges, patchedDoc);

        if (deferredBatch.length > 0) {
            this.pendingProgressiveEdgeIds = deferredBatch;
            this.scheduleProgressiveRerouteStep();
        }
    }

    private updateIncidentEdgeSides(
        edge: DiagramEdge,
        movedSet: DiagramIdSet,
        nodeById: DiagramIdMap<LaidOutNode>,
    ): DiagramEdge {
        if (!movedSet.Has(edge.SourceNodeID) && !movedSet.Has(edge.TargetNodeID)) return edge;
        const src = nodeById.Get(edge.SourceNodeID);
        const tgt = nodeById.Get(edge.TargetNodeID);
        if (!src || !tgt || DiagramIdsEqual(src.id, tgt.id)) return edge;
        const goingRight = (tgt.x + tgt.width / 2) >= (src.x + src.width / 2);
        const nextSrcSide: 'left' | 'right' = goingRight ? 'right' : 'left';
        const nextTgtSide: 'left' | 'right' = goingRight ? 'left' : 'right';
        if (edge.SourceSide === nextSrcSide && edge.TargetSide === nextTgtSide) return edge;
        const swapPortSide = (portId: string | undefined, side: 'left' | 'right'): string | undefined => {
            if (!portId) return portId;
            if (portId.endsWith(':left') || portId.endsWith(':right')) {
                return portId.replace(/:(left|right)$/, () => `:${side}`);
            }
            if (portId.endsWith(':hdr-left') || portId.endsWith(':hdr-right')) {
                return portId.replace(/:hdr-(left|right)$/, () => `:hdr-${side}`);
            }
            return portId;
        };
        return {
            ...edge,
            SourceSide: nextSrcSide,
            TargetSide: nextTgtSide,
            SourcePortID: swapPortSide(edge.SourcePortID, nextSrcSide),
            TargetPortID: swapPortSide(edge.TargetPortID, nextTgtSide),
        };
    }

    private spliceReroutedEdgeBatch(
        doc: DiagramDocument,
        nodes: readonly LaidOutNode[],
        currentEdges: readonly LaidOutEdge[],
        headerObstacles: readonly DiagramObstacleRect[],
        batchIds: DiagramIdSet,
    ): LaidOutEdge[] {
        const routes = ComputeDiagramRoutes(doc, {
            Cache: this.routeCache,
            HeaderObstacles: headerObstacles,
            IncludeGroupHeaderObstacles: false,
            OnlyEdgeIDs: batchIds,
            Radius: INCREMENTAL_CORNER_RADIUS_PX,
            Offset: INCREMENTAL_STUB_OFFSET_PX,
            Clearance: INCREMENTAL_CLEARANCE_PX,
            EstimateLabelSize: EstimateErdLabelSize,
        });
        const nodeById = new DiagramIdMap<LaidOutNode>();
        for (const n of nodes) nodeById.Set(n.id, n);
        const fieldH = this.config.fieldHeight ?? DEFAULT_ERD_FIELD_HEIGHT_PX;
        const headerH = DEFAULT_ERD_HEADER_HEIGHT_PX;

        return currentEdges.map((existing) => {
            if (!batchIds.Has(existing.id)) return existing;
            const routed = routes.Get(existing.id);
            const src = nodeById.Get(existing.sourceId);
            const tgt = nodeById.Get(existing.targetId);
            if (!routed || !src || !tgt) return existing;
            const fieldIdx = src.visibleFields.findIndex((vf) => vf.name === existing.sourceField.name);
            const sourceY = fieldIdx >= 0
                ? src.y + headerH + fieldIdx * fieldH + fieldH / 2
                : routed.Points[0]?.Y ?? (src.y + src.height / 2);
            const selfReference = DiagramIdsEqual(src.id, tgt.id);
            const goingRight = selfReference ? true : (tgt.x + tgt.width / 2) >= (src.x + src.width / 2);
            return {
                ...existing,
                sourceY,
                points: routed.Points.map((pt: DiagramPoint): [number, number] => [pt.X, pt.Y]),
                pathD: routed.PathD,
                selfReference,
                goingRight,
                sourceCardinality: (routed.SourceCardinality ?? existing.sourceCardinality) as DiagramCardinality | undefined,
                targetCardinality: (routed.TargetCardinality ?? existing.targetCardinality) as DiagramCardinality | undefined,
                labelPoint: { x: routed.LabelPoint.X, y: routed.LabelPoint.Y },
                degraded: routed.Degraded,
                usedFallback: routed.UsedFallback ?? false,
                labelOverlapsObstacle: routed.LabelOverlapsObstacle,
            };
        });
    }

    private assembleUpdatedLayout(
        nodes: LaidOutNode[],
        bands: LaidOutBand[],
        edges: LaidOutEdge[],
        doc: DiagramDocument,
    ): ErdLayout {
        let maxX = 80;
        let maxY = 80;
        for (const n of nodes) {
            maxX = Math.max(maxX, n.x + n.width + 40);
            maxY = Math.max(maxY, n.y + n.height + 40);
        }
        for (const b of bands) {
            maxX = Math.max(maxX, b.x + b.width + 40);
            maxY = Math.max(maxY, b.y + b.height + 40);
        }
        let degradedCount = 0;
        let fallbackCount = 0;
        let labelOverlapCount = 0;
        for (const e of edges) {
            if (e.degraded) degradedCount++;
            if (e.usedFallback) fallbackCount++;
            if (e.labelOverlapsObstacle) labelOverlapCount++;
        }
        return {
            nodes,
            edges,
            bands,
            totalWidth: maxX,
            totalHeight: maxY,
            routeDiagnostics: {
                TotalEdges: edges.length,
                DegradedCount: degradedCount,
                FallbackCount: fallbackCount,
                LabelOverlapCount: labelOverlapCount,
            },
            diagramDocument: doc,
        };
    }

    private scheduleProgressiveRerouteStep(): void {
        if (this.pendingProgressiveEdgeIds.length === 0) return;
        if (typeof requestAnimationFrame !== 'function') {
            this.flushPendingProgressiveReroutes();
            return;
        }
        this.progressiveRerouteRafId = requestAnimationFrame(() => {
            this.progressiveRerouteRafId = null;
            const doc = this.Layout.diagramDocument;
            if (!doc || this.pendingProgressiveEdgeIds.length === 0) {
                this.pendingProgressiveEdgeIds = [];
                return;
            }
            const nextBatch = this.pendingProgressiveEdgeIds.splice(0, DRAG_FRAME_REROUTE_BATCH_SIZE);
            const headerObstacles = BuildErdHeaderObstacles(this.Layout.bands);
            const updatedEdges = this.spliceReroutedEdgeBatch(
                doc,
                this.Layout.nodes,
                this.Layout.edges,
                headerObstacles,
                new DiagramIdSet(nextBatch),
            );
            this.Layout = this.assembleUpdatedLayout(this.Layout.nodes, this.Layout.bands, updatedEdges, doc);
            this.cdr.markForCheck();
            if (this.pendingProgressiveEdgeIds.length > 0) {
                this.scheduleProgressiveRerouteStep();
            }
        });
    }

    private flushPendingProgressiveReroutes(): void {
        this.cancelProgressiveRerouteTimerOnly();
        const doc = this.Layout.diagramDocument;
        if (!doc) {
            this.pendingProgressiveEdgeIds = [];
            return;
        }
        const remaining = new DiagramIdSet(this.pendingProgressiveEdgeIds);
        this.pendingProgressiveEdgeIds = [];
        // Reconcile every Layout edge with routeCache so no evicted or drifted edge can survive drop (F-1)
        for (const edge of this.Layout.edges) {
            const cached = this.routeCache.GetCachedRoute(edge.id);
            if (
                !cached ||
                cached.PathD !== edge.pathD ||
                Boolean(cached.Degraded) !== Boolean(edge.degraded) ||
                Boolean(cached.LabelOverlapsObstacle) !== Boolean(edge.labelOverlapsObstacle)
            ) {
                remaining.Add(edge.id);
            }
        }
        if (remaining.Size === 0) return;
        const headerObstacles = BuildErdHeaderObstacles(this.Layout.bands);
        const updatedEdges = this.spliceReroutedEdgeBatch(doc, this.Layout.nodes, this.Layout.edges, headerObstacles, remaining);
        this.Layout = this.assembleUpdatedLayout(this.Layout.nodes, this.Layout.bands, updatedEdges, doc);
    }

    private scheduleMinimapRender(): void {
        if (!this.ShowMinimap) return;
        if (this.minimapRafId !== null) return;
        if (typeof requestAnimationFrame !== 'function') {
            this.renderMinimap();
            return;
        }
        this.minimapRafId = requestAnimationFrame(() => {
            this.minimapRafId = null;
            this.renderMinimap();
        });
    }

    // ─── ALIGN / DISTRIBUTE (DELEGATED TO DIAGRAM-CORE) ──────────────────

    public AlignSelectedNodes(alignment: DiagramAlignment): void {
        if (!this.CanAlignSelection) return;
        const selected = this.Layout.nodes
            .filter((n) => this.SelectedNodeIds.has(n.id))
            .map((n) => ({ ID: n.id, Position: { X: n.x, Y: n.y }, Size: { Width: n.width, Height: n.height } }));
        const updated = AlignDiagramNodes(selected, alignment);
        this.applyDiagramPositionMap(updated);
    }

    public DistributeSelectedNodes(axis: DiagramDistributionAxis): void {
        if (!this.CanDistributeSelection) return;
        const selected = this.Layout.nodes
            .filter((n) => this.SelectedNodeIds.has(n.id))
            .map((n) => ({ ID: n.id, Position: { X: n.x, Y: n.y }, Size: { Width: n.width, Height: n.height } }));
        const updated = DistributeDiagramNodes(selected, axis);
        this.applyDiagramPositionMap(updated);
    }

    private applyDiagramPositionMap(updated: ReadonlyMap<string, DiagramPoint>): void {
        if (updated.size === 0) return;
        const nextNodes = this.Layout.nodes.map((n) => {
            const pt = updated.get(n.id);
            if (!pt) return n;
            this.customPositions.set(n.id, { x: pt.X, y: pt.Y });
            return { ...n, x: pt.X, y: pt.Y };
        });
        const nextBands = this.recomputeBandBoundsForNodes(nextNodes, this.Layout.bands);
        this.Layout = this.routeFromPositionedNodes(nextNodes, nextBands);
        this.StateChange.emit(this.GetState());
        this.cdr.markForCheck();
        this.renderMinimap();
    }

    // ─── ZOOM & FIT (DELEGATED TO DIAGRAM-CORE) ──────────────────────────

    public OnWheel(e: WheelEvent): void {
        if (this.config.enableZoom === false) return;
        e.preventDefault();
        const svg = this.canvasRef?.nativeElement;
        if (!svg) return;
        const rect = svg.getBoundingClientRect();
        const anchor = { X: e.clientX - rect.left, Y: e.clientY - rect.top };
        const delta = -e.deltaY * 0.001;
        const minZoom = this.config.minZoom ?? 0.15;
        const maxZoom = this.config.maxZoom ?? 2.5;
        const nextVp = ZoomViewportAtPoint(this.toDiagramViewport(), this.transform.k * (1 + delta), anchor, minZoom, maxZoom);
        this.transform = { x: nextVp.X, y: nextVp.Y, k: nextVp.Scale };
        this.emitZoom();
        this.renderMinimap();
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link OnWheel}. */
    public onWheel(e: WheelEvent): void {
        return this.OnWheel(e);
    }

    public ZoomBy(factor: number): void {
        const svg = this.canvasRef?.nativeElement;
        if (!svg) return;
        const rect = svg.getBoundingClientRect();
        const anchor = { X: rect.width / 2, Y: rect.height / 2 };
        const minZoom = this.config.minZoom ?? 0.15;
        const maxZoom = this.config.maxZoom ?? 2.5;
        const nextVp = ZoomViewportAtPoint(this.toDiagramViewport(), this.transform.k * factor, anchor, minZoom, maxZoom);
        this.transform = { x: nextVp.X, y: nextVp.Y, k: nextVp.Scale };
        this.emitZoom();
        this.renderMinimap();
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link ZoomBy}. */
    public zoomBy(factor: number): void {
        return this.ZoomBy(factor);
    }

    public FitToView(): void {
        const svg = this.canvasRef?.nativeElement;
        if (!svg) return;
        const rect = svg.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0 || this.Layout.totalWidth === 0) return;

        const maxFit = this.config.maxFitZoom ?? 2.5;
        const minZoom = this.config.minZoom ?? 0.35;
        const rects: DiagramRect[] = [
            ...this.Layout.bands.map((b) => ({ X: b.x, Y: b.y, Width: b.width, Height: b.height })),
            ...this.Layout.nodes.map((n) => ({ X: n.x, Y: n.y, Width: n.width, Height: n.height })),
        ];
        const fitted = ComputeFitViewport(rects, rect.width, rect.height, {
            Padding: FIT_TO_VIEW_PADDING_PX,
            MinScale: minZoom,
            MaxScale: maxFit,
        });
        if (!fitted) return;

        // Anchor top-left when oversized schema exceeds the viewport at minZoom
        const canvasFitsX = this.Layout.totalWidth * fitted.Scale <= rect.width - FIT_TO_VIEW_PADDING_PX * 2;
        const canvasFitsY = this.Layout.totalHeight * fitted.Scale <= rect.height - FIT_TO_VIEW_PADDING_PX * 2;
        const newX = canvasFitsX ? fitted.X : FIT_TO_VIEW_PADDING_PX;
        const newY = canvasFitsY ? fitted.Y : FIT_TO_VIEW_PADDING_PX;

        const tol = 0.001;
        if (
            Math.abs(this.transform.k - fitted.Scale) < tol &&
            Math.abs(this.transform.x - newX) < 0.5 &&
            Math.abs(this.transform.y - newY) < 0.5
        ) {
            return;
        }

        this.transform = { k: fitted.Scale, x: newX, y: newY };
        this.emitZoom();
        this.LayoutComplete.emit();
        this.renderMinimap();
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link FitToView}. */
    public fitToView(): void {
        return this.FitToView();
    }

    private centerOn(nodeId: string): void {
        const n = this.Layout.nodes.find((x) => x.id === nodeId);
        const svg = this.canvasRef?.nativeElement;
        if (!n || !svg) return;
        const rect = svg.getBoundingClientRect();
        const k = Math.max(this.transform.k, 0.9);
        this.transform = {
            k,
            x: rect.width / 2 - (n.x + n.width / 2) * k,
            y: rect.height / 2 - (n.y + n.height / 2) * k,
        };
        this.emitZoom();
        this.renderMinimap();
        this.cdr.markForCheck();
    }

    private emitZoom(): void {
        this.ZoomChange.emit({
            zoomLevel: this.transform.k,
            translateX: this.transform.x,
            translateY: this.transform.y,
        });
    }

    // ─── MINIMAP (DELEGATED TO DIAGRAM-CORE/DOM) ─────────────────────────

    public ToggleMinimap(): void {
        this.ShowMinimap = !this.ShowMinimap;
        this.cdr.markForCheck();
        if (this.ShowMinimap && this.minimapRef) {
            this.renderMinimap();
        }
    }

    public OnMinimapClick(e: MouseEvent): void {
        const container = this.minimapRef?.nativeElement;
        const svg = this.canvasRef?.nativeElement;
        if (!container || !svg || !this.minimapTransform) return;
        const mapRect = container.getBoundingClientRect();
        const canvasRect = svg.getBoundingClientRect();
        const worldCenter = MinimapClientPointToCanvasCenter(e.clientX, e.clientY, mapRect, this.minimapTransform);
        this.transform = {
            ...this.transform,
            x: Math.round(canvasRect.width / 2 - worldCenter.X * this.transform.k),
            y: Math.round(canvasRect.height / 2 - worldCenter.Y * this.transform.k),
        };
        this.emitZoom();
        this.renderMinimap();
        this.cdr.markForCheck();
    }

    private renderMinimap(): void {
        if (!this.ShowMinimap) return;
        const container = this.minimapRef?.nativeElement;
        if (!container) return;
        const svg = this.canvasRef?.nativeElement;
        const rect = svg?.getBoundingClientRect();
        const stageW = rect && rect.width > 0 ? rect.width : 800;
        const stageH = rect && rect.height > 0 ? rect.height : 600;
        const doc = this.Layout.diagramDocument ?? BuildErdDiagramDocument(this.Layout.nodes, this.Layout.bands, {
            DeniedFieldsByEntityId: this.DeniedFieldsByEntityId,
        });
        const selectedSet = new DiagramIdSet(
            this.SelectedNodeIds.size > 0
                ? [...this.SelectedNodeIds]
                : this.SelectedNodeId
                  ? [this.SelectedNodeId]
                  : [],
        );
        this.minimapTransform = RenderDiagramMinimap(
            container.ownerDocument,
            container,
            doc,
            selectedSet,
            this.toDiagramViewport(),
            stageW,
            stageH,
        );
    }

    // ─── NODE INTERACTIONS ───────────────────────────────────────────────

    public OnNodeClick(node: LaidOutNode, e: MouseEvent): void {
        e.stopPropagation();
        const event: ERDNodeClickEvent = { node, mouseEvent: e, cancel: false };
        this.NodeClick.emit(event);
        if (event.cancel) return;

        if ((e.ctrlKey || e.metaKey) && !this.ReadOnly) {
            const next = new Set(this.SelectedNodeIds);
            if (next.has(node.id)) next.delete(node.id);
            else next.add(node.id);
            this.SelectedNodeIds = next;
            this.SelectedNodeId = next.size > 0 ? node.id : null;
            this.updateHighlightSet();
            this.updateSelectedEntity();
            this.renderMinimap();
            this.cdr.markForCheck();
            return;
        }

        if (this.FocusNodeId === node.id) {
            this.FocusNodeId = null;
            this.SelectedNodeId = null;
            this.SelectedNodeIds = new Set();
            this.NodeDeselected.emit();
        } else {
            this.FocusNodeId = node.id;
            this.SelectedNodeId = node.id;
            this.SelectedNodeIds = new Set([node.id]);
            this.NodeSelected.emit(node);
            this.centerOn(node.id);
        }
        this.updateHighlightSet();
        this.updateSelectedEntity();
        this.renderMinimap();
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link OnNodeClick}. */
    public onNodeClick(node: LaidOutNode, e: MouseEvent): void {
        return this.OnNodeClick(node, e);
    }

    public OnNodeDoubleClick(node: LaidOutNode, e: MouseEvent): void {
        e.stopPropagation();
        const event: ERDNodeDoubleClickEvent = { node, mouseEvent: e, cancel: false };
        this.NodeDoubleClick.emit(event);
    }

    public OnNodeMouseEnter(node: LaidOutNode, e: MouseEvent): void {
        this.HoverNodeId = node.id;
        this.updateHighlightSet();
        const related = this.Nodes.filter((n) => this.HighlightSet?.has(n.id) && n.id !== node.id);
        this.NodeHover.emit({
            node,
            mouseEvent: e,
            relatedNodes: related,
            position: { x: e.clientX, y: e.clientY },
        });
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link OnNodeMouseEnter}. */
    public onNodeMouseEnter(node: LaidOutNode, e: MouseEvent): void {
        return this.OnNodeMouseEnter(node, e);
    }

    public OnNodeMouseLeave(node: LaidOutNode): void {
        this.HoverNodeId = null;
        this.updateHighlightSet();
        this.NodeHoverEnd.emit(node);
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link OnNodeMouseLeave}. */
    public onNodeMouseLeave(node: LaidOutNode): void {
        return this.OnNodeMouseLeave(node);
    }

    public OnToggleExpand(nodeId: string, e: Event): void {
        e.stopPropagation();
        if (this.expandedNodeIds.has(nodeId)) this.expandedNodeIds.delete(nodeId);
        else this.expandedNodeIds.add(nodeId);
        this.expandedNodeIds = new Set(this.expandedNodeIds);
        this.recompute();
    }

    /** @deprecated Use {@link OnToggleExpand}. */
    public onToggleExpand(nodeId: string, e: Event): void {
        return this.OnToggleExpand(nodeId, e);
    }

    // ─── CHROME & EXPORT INTERACTIONS ────────────────────────────────────

    public OnSearchChange(value: string): void {
        this.SearchQuery = value;
        if (this.searchDebounceTimer !== null) {
            clearTimeout(this.searchDebounceTimer);
            this.searchDebounceTimer = null;
        }
        this.cdr.markForCheck();
        if (!value.trim()) {
            this.recompute();
            return;
        }
        this.searchDebounceTimer = setTimeout(() => {
            this.searchDebounceTimer = null;
            this.recompute();
        }, SEARCH_DEBOUNCE_MS);
    }

    /** @deprecated Use {@link OnSearchChange}. */
    public onSearchChange(value: string): void {
        return this.OnSearchChange(value);
    }

    public OnClearSearch(): void {
        if (this.searchDebounceTimer !== null) {
            clearTimeout(this.searchDebounceTimer);
            this.searchDebounceTimer = null;
        }
        this.SearchQuery = '';
        this.recompute();
    }

    /** @deprecated Use {@link OnClearSearch}. */
    public onClearSearch(): void {
        return this.OnClearSearch();
    }

    public OnSchemaChipToggle(schemaName: string): void {
        const current = this.ActiveSchemas ?? new Set(this.SchemaChips.map((c) => c.name));
        const next = new Set(current);
        if (next.has(schemaName)) next.delete(schemaName);
        else next.add(schemaName);
        this.ActiveSchemas = next.size === this.SchemaChips.length ? null : next;
        this.recompute();
    }

    /** @deprecated Use {@link OnSchemaChipToggle}. */
    public onSchemaChipToggle(schemaName: string): void {
        return this.OnSchemaChipToggle(schemaName);
    }

    public OnRequestRefresh(): void {
        this.RefreshRequested.emit();
    }

    /** @deprecated Use {@link OnRequestRefresh}. */
    public onRequestRefresh(): void {
        return this.OnRequestRefresh();
    }

    public ToggleExportMenu(): void {
        this.ExportMenuOpen = !this.ExportMenuOpen;
        this.cdr.markForCheck();
    }

    public DismissExportError(): void {
        this.ExportError = null;
        this.cdr.markForCheck();
    }

    /** Safe UI handler for toolbar export menu clicks — surfaces failures cleanly without unhandled rejections (F-1). */
    public async OnExportFormatSelected(format: ERDExportFormat): Promise<void> {
        try {
            await this.ExportDiagram(format, { Download: true });
        } catch (err) {
            if (!this.ExportError) {
                const message = err instanceof Error ? err.message : String(err);
                this.ExportError = `Failed to export ${format.toUpperCase()}: ${message}`;
                this.ExportFailed.emit({ Format: format, Error: message });
                this.cdr.markForCheck();
            }
        }
    }

    /**
     * Exports the authorized visible ERD layout via `@memberjunction/diagram-core`
     * in `.vsdx`, `.drawio`, Mermaid `erDiagram`, standalone SVG, PNG, or JSON format.
     */
    public async ExportDiagram(
        format: ERDExportFormat,
        options?: { Download?: boolean; Appearance?: 'light' | 'dark' },
    ): Promise<ERDExportOutput> {
        this.ExportMenuOpen = false;
        this.ExportError = null;
        try {
            const output = await ExportErdDiagram(this.Layout.nodes, this.Layout.bands, format, {
                Title: this.HeaderTitle,
                FileName: this.HeaderTitle || 'erd-diagram',
                DeniedFieldsByEntityId: this.DeniedFieldsByEntityId,
                CrowsFoot: this.config.crowsFoot ?? true,
                Appearance: options?.Appearance ?? 'light',
            });
            this.ExportCompleted.emit(output);
            if (options?.Download) {
                DownloadErdExport(output);
            }
            this.cdr.markForCheck();
            return output;
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.ExportError = `Failed to export ${format.toUpperCase()}: ${message}`;
            this.ExportFailed.emit({ Format: format, Error: message });
            this.cdr.markForCheck();
            throw err;
        }
    }

    // ─── DERIVED DATA FOR TEMPLATE ───────────────────────────────────────

    /** Rounded orthogonal SVG path string produced by `@memberjunction/diagram-core`. */
    public EdgePath(edge: LaidOutEdge): string {
        return edge.pathD || PointsToPath(edge.points);
    }

    /** @deprecated Use {@link EdgePath}. */
    public edgePath(edge: LaidOutEdge): string {
        return this.EdgePath(edge);
    }

    /** Start-endpoint crow's-foot marker reference matching `edge.sourceCardinality`. */
    public EdgeStartMarker(edge: LaidOutEdge): string | null {
        if (!(this.config.crowsFoot ?? true)) return null;
        const active = this.IsEdgeActive(edge) ? '-active' : '';
        const card = edge.sourceCardinality;
        if (card === 'one' || card === 'zero-or-one' || card === 'one-or-many' || card === 'zero-or-many') {
            return `url(#erd-card-${card}${active})`;
        }
        return `url(#erd-many${active})`;
    }

    /** End-endpoint cardinality / arrow marker reference matching `edge.targetCardinality`. */
    public EdgeEndMarker(edge: LaidOutEdge): string {
        const active = this.IsEdgeActive(edge) ? '-active' : '';
        if (this.config.crowsFoot ?? true) {
            const card = edge.targetCardinality;
            if (card === 'one' || card === 'zero-or-one' || card === 'one-or-many' || card === 'zero-or-many') {
                return `url(#erd-card-${card}${active})`;
            }
        }
        return `url(#erd-arrow${active})`;
    }

    /** Deterministic semantic tone index [0..4] for shaded SQL schema boxes. */
    public SchemaBandToneClass(band: LaidOutBand): string {
        let hash = 0;
        for (let i = 0; i < band.schemaName.length; i++) {
            hash = ((hash * 31) + band.schemaName.charCodeAt(i)) >>> 0;
        }
        return `erd-band-tone-${hash % SCHEMA_BAND_TONE_COUNT}`;
    }

    public get ShowEdgeLabels(): boolean {
        const enabled = this.config.showRelationshipLabels ?? true;
        if (!enabled) return false;
        return this.transform.k >= 0.55;
    }

    /** @deprecated Use {@link ShowEdgeLabels}. */
    public get showEdgeLabels(): boolean {
        return this.ShowEdgeLabels;
    }

    public OnEdgeMouseEnter(edge: LaidOutEdge): void {
        if (this.HoveredEdgeId === edge.id) return;
        this.HoveredEdgeId = edge.id;
        this.cdr.markForCheck();
    }

    public OnEdgeMouseLeave(edge: LaidOutEdge): void {
        if (this.HoveredEdgeId !== edge.id) return;
        this.HoveredEdgeId = null;
        this.cdr.markForCheck();
    }

    public OnEdgeFocus(edge: LaidOutEdge): void {
        this.OnEdgeMouseEnter(edge);
    }

    public OnEdgeBlur(edge: LaidOutEdge): void {
        this.OnEdgeMouseLeave(edge);
    }

    private ensureEdgeLabelPlacements(): DiagramIdMap<ErdEdgeLabelPlacement> {
        const crowsFoot = this.config.crowsFoot ?? true;
        if (
            this.cachedEdgeLabelsLayoutRef !== this.Layout ||
            this.cachedEdgeLabelsHoverKey !== this.HoveredEdgeId ||
            this.cachedEdgeLabelsCrowsFoot !== crowsFoot
        ) {
            this.cachedEdgeLabels = ComputeErdEdgeLabels(this.Layout.edges, this.Layout.nodes, this.Layout.bands, {
                CrowsFoot: crowsFoot,
                HoveredEdgeId: this.HoveredEdgeId,
            });
            this.cachedEdgeLabelsLayoutRef = this.Layout;
            this.cachedEdgeLabelsHoverKey = this.HoveredEdgeId;
            this.cachedEdgeLabelsCrowsFoot = crowsFoot;
        }
        return this.cachedEdgeLabels;
    }

    /**
     * Returns the resting (unobstructed or cleanly truncated) label placement for an edge,
     * or `null` when the label would overlap a table card, schema header, terminal marker
     * stub, or sibling label (or while it is elevated into `HoveredEdgeLabel`).
     */
    public EdgeLabelPosition(edge: LaidOutEdge): {
        x: number;
        y: number;
        w: number;
        h: number;
        text: string;
        fullText: string;
        truncated: boolean;
    } | null {
        if (edge.selfReference) return null;
        const placement = this.ensureEdgeLabelPlacements().Get(edge.id);
        if (!placement || placement.Hovered) return null;
        return {
            x: placement.X,
            y: placement.Y,
            w: placement.Width,
            h: placement.Height,
            text: placement.Text,
            fullText: placement.FullText,
            truncated: placement.Truncated,
        };
    }

    /** Full untruncated FK label pill shown in the top overlay when hovering or focusing an edge (F-4). */
    public get HoveredEdgeLabel(): {
        edge: LaidOutEdge;
        x: number;
        y: number;
        w: number;
        h: number;
        text: string;
    } | null {
        if (!this.HoveredEdgeId) return null;
        const edge = this.Layout.edges.find((e) => DiagramIdsEqual(e.id, this.HoveredEdgeId!));
        if (!edge || edge.selfReference) return null;
        const placement = this.ensureEdgeLabelPlacements().Get(edge.id);
        if (!placement) return null;
        return {
            edge,
            x: placement.X,
            y: placement.Y,
            w: placement.Width,
            h: placement.Height,
            text: placement.FullText,
        };
    }

    /** @deprecated Use {@link EdgeLabelPosition}. */
    public edgeLabelPosition(edge: LaidOutEdge): { x: number; y: number; w: number } | null {
        return this.EdgeLabelPosition(edge);
    }

    public IsDimmed(nodeId: string): boolean {
        return Boolean(this.HighlightSet && !this.HighlightSet.has(nodeId));
    }
    /** @deprecated Use {@link IsDimmed}. */
    public isDimmed(nodeId: string): boolean { return this.IsDimmed(nodeId); }

    public IsFocus(nodeId: string): boolean {
        return this.FocusNodeId === nodeId;
    }
    /** @deprecated Use {@link IsFocus}. */
    public isFocus(nodeId: string): boolean { return this.IsFocus(nodeId); }

    public IsMultiSelected(nodeId: string): boolean {
        return this.SelectedNodeIds.has(nodeId);
    }

    public IsNeighbour(nodeId: string): boolean {
        return Boolean(this.HighlightSet && this.HighlightSet.has(nodeId) && !this.IsFocus(nodeId));
    }
    /** @deprecated Use {@link IsNeighbour}. */
    public isNeighbour(nodeId: string): boolean { return this.IsNeighbour(nodeId); }

    public IsEdgeActive(edge: LaidOutEdge): boolean {
        if (this.HoveredEdgeId && DiagramIdsEqual(this.HoveredEdgeId, edge.id)) return true;
        return Boolean(this.HighlightSet && this.HighlightSet.has(edge.sourceId) && this.HighlightSet.has(edge.targetId));
    }
    /** @deprecated Use {@link IsEdgeActive}. */
    public isEdgeActive(edge: LaidOutEdge): boolean { return this.IsEdgeActive(edge); }

    public IsEdgeDimmed(edge: LaidOutEdge): boolean {
        return Boolean(this.HighlightSet && !this.IsEdgeActive(edge));
    }
    /** @deprecated Use {@link IsEdgeDimmed}. */
    public isEdgeDimmed(edge: LaidOutEdge): boolean { return this.IsEdgeDimmed(edge); }

    public get ZoomPercent(): string {
        return Math.round(this.transform.k * 100) + '%';
    }
    /** @deprecated Use {@link ZoomPercent}. */
    public get zoomPercent(): string { return this.ZoomPercent; }

    public FormatCount(n: number | undefined): string {
        if (n == null) return '';
        if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k';
        return n.toString();
    }
    /** @deprecated Use {@link FormatCount}. */
    public formatCount(n: number | undefined): string { return this.FormatCount(n); }

    public PkCount(entity: ERDNode): number {
        return entity.fields.filter((f) => f.isPrimaryKey).length;
    }
    /** @deprecated Use {@link PkCount}. */
    public pkCount(entity: ERDNode): number { return this.PkCount(entity); }

    public FkCount(entity: ERDNode): number {
        return entity.fields.filter((f) => Boolean(f.relatedNodeId)).length;
    }
    /** @deprecated Use {@link FkCount}. */
    public fkCount(entity: ERDNode): number { return this.FkCount(entity); }

    // ─── LEGACY API SHIMS ────────────────────────────────────────────────

    public ZoomIn(): void { this.ZoomBy(1.2); }
    /** @deprecated Use {@link ZoomIn}. */
    public zoomIn(): void { return this.ZoomIn(); }

    public ZoomOut(): void { this.ZoomBy(0.83); }
    /** @deprecated Use {@link ZoomOut}. */
    public zoomOut(): void { return this.ZoomOut(); }

    public ResetZoom(): void { this.FitToView(); }
    /** @deprecated Use {@link ResetZoom}. */
    public resetZoom(): void { return this.ResetZoom(); }

    public ZoomToFit(_padding?: number): void { this.FitToView(); }
    /** @deprecated Use {@link ZoomToFit}. */
    public zoomToFit(_padding?: number): void { return this.ZoomToFit(_padding); }

    public ZoomToNode(nodeId: string, _scale?: number): void { this.centerOn(nodeId); }
    /** @deprecated Use {@link ZoomToNode}. */
    public zoomToNode(nodeId: string, _scale?: number): void { return this.ZoomToNode(nodeId, _scale); }

    public TriggerResize(): void {
        this.FitToView();
        this.renderMinimap();
    }
    /** @deprecated Use {@link TriggerResize}. */
    public triggerResize(): void { return this.TriggerResize(); }

    public Refresh(): void {
        this.recompute();
        queueMicrotask(() => this.FitToView());
    }
    /** @deprecated Use {@link Refresh}. */
    public refresh(): void { return this.Refresh(); }

    /** Returns the IDs of all currently visible (post-schema & post-search) rendered ERD nodes (H1). */
    public GetVisibleNodeIds(): string[] {
        return (this.Layout?.nodes ?? []).map((ln) => ln.id);
    }

    public GetState(): ERDState {
        const nodePositions: NonNullable<ERDState['nodePositions']> = {};
        for (const ln of this.Layout?.nodes ?? []) {
            if (Number.isFinite(ln.x) && Number.isFinite(ln.y)) {
                nodePositions[ln.id] = { x: ln.x, y: ln.y };
            }
        }
        for (const [id, pos] of this.customPositions.entries()) {
            nodePositions[id] = { x: pos.x, y: pos.y };
        }
        return {
            selectedNodeId: this.SelectedNodeId,
            highlightedNodeIds: [...this.HighlightedNodeIds],
            zoomLevel: this.transform.k,
            translateX: this.transform.x,
            translateY: this.transform.y,
            focusNodeId: this.FocusNodeId,
            focusDepth: this.FocusDepth,
            nodePositions,
            layoutAlgorithm: this.ActiveLayout,
        };
    }

    /** @deprecated Use {@link GetState}. */
    public getState(): ERDState { return this.GetState(); }

    public setState(state: Partial<ERDState>, restorePositions?: boolean): void {
        if (state.selectedNodeId !== undefined) this.SelectedNodeId = state.selectedNodeId;
        if (state.highlightedNodeIds !== undefined) this.HighlightedNodeIds = [...state.highlightedNodeIds];
        if (state.focusNodeId !== undefined) this.FocusNodeId = state.focusNodeId;
        if (state.focusDepth !== undefined) this.FocusDepth = state.focusDepth;
        if (state.zoomLevel !== undefined || state.translateX !== undefined || state.translateY !== undefined) {
            this.transform = {
                k: state.zoomLevel ?? this.transform.k,
                x: state.translateX ?? this.transform.x,
                y: state.translateY ?? this.transform.y,
            };
        }
        let needsRecompute = false;
        if (state.layoutAlgorithm && state.layoutAlgorithm !== this.ActiveLayout) {
            this.ActiveLayout = state.layoutAlgorithm;
            needsRecompute = true;
        }
        if (restorePositions && state.nodePositions) {
            this.customPositions.clear();
            for (const [id, pos] of Object.entries(state.nodePositions)) {
                if (Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
                    this.customPositions.set(id, { x: pos.x, y: pos.y });
                    needsRecompute = true;
                }
            }
        }
        if (needsRecompute) {
            this.recompute();
        }
        this.updateHighlightSet();
        this.updateSelectedEntity();
        this.renderMinimap();
        this.cdr.markForCheck();
    }

    public ExportAsSVG(): string {
        if (this.Layout.nodes.length > 0) {
            const doc = BuildErdDiagramDocument(this.Layout.nodes, this.Layout.bands, {
                Title: this.HeaderTitle,
                DeniedFieldsByEntityId: this.DeniedFieldsByEntityId,
                CrowsFoot: this.config.crowsFoot ?? true,
            });
            const hiddenCounts = new Map<string, number>();
            for (const n of this.Layout.nodes) {
                if (n.hasMore && n.fields.length > n.visibleFields.length) {
                    hiddenCounts.set(CanonicalDiagramKey(n.id), n.fields.length - n.visibleFields.length);
                }
            }
            return ExportErdDocumentToSvgString(doc, {
                Title: this.HeaderTitle,
                DeniedFieldsByEntityId: this.DeniedFieldsByEntityId,
                CrowsFoot: this.config.crowsFoot ?? true,
                HiddenFieldCounts: hiddenCounts,
            });
        }
        const svg = this.canvasRef?.nativeElement;
        if (!svg) return '';
        return new XMLSerializer().serializeToString(svg);
    }

    /** @deprecated Use {@link ExportAsSVG}. */
    public exportAsSVG(): string {
        return this.ExportAsSVG();
    }

    public OnSaveAsEditableDiagramClick(): void {
        this.SaveAsEditableDiagramClick.emit();
    }

    // ─── INTERNAL HELPERS ────────────────────────────────────────────────

    private attachWindowDragListeners(onMove: (e: MouseEvent) => void, onUp: (e: MouseEvent) => void): void {
        this.detachWindowDragListeners();
        this.boundWindowMove = onMove;
        this.boundWindowUp = onUp;
        window.addEventListener('mousemove', this.boundWindowMove);
        window.addEventListener('mouseup', this.boundWindowUp);
    }

    private detachWindowDragListeners(): void {
        if (this.boundWindowMove) {
            window.removeEventListener('mousemove', this.boundWindowMove);
            this.boundWindowMove = undefined;
        }
        if (this.boundWindowUp) {
            window.removeEventListener('mouseup', this.boundWindowUp);
            this.boundWindowUp = undefined;
        }
    }

    private swallowNextSyntheticClick(): void {
        const swallow = (ev: MouseEvent) => {
            ev.stopPropagation();
            ev.preventDefault();
        };
        window.addEventListener('click', swallow, { capture: true, once: true });
        // Only suppress the browser's immediate post-mouseup synthetic click; never eat a future user click
        setTimeout(() => {
            window.removeEventListener('click', swallow, { capture: true });
        }, 0);
    }

    // ─── TRACK-BYs ───────────────────────────────────────────────────────

    public TrackByBand = (_: number, b: LaidOutBand): string => b.schemaName;
    /** @deprecated Use {@link TrackByBand}. */
    public get trackByBand() { return this.TrackByBand; }
    /** @deprecated Use {@link TrackByBand}. */
    public set trackByBand(value) { this.TrackByBand = value; }

    public TrackByEdge = (_: number, e: LaidOutEdge): string => e.id;
    /** @deprecated Use {@link TrackByEdge}. */
    public get trackByEdge() { return this.TrackByEdge; }
    /** @deprecated Use {@link TrackByEdge}. */
    public set trackByEdge(value) { this.TrackByEdge = value; }

    public TrackByNode = (_: number, n: LaidOutNode): string => n.id;
    /** @deprecated Use {@link TrackByNode}. */
    public get trackByNode() { return this.TrackByNode; }
    /** @deprecated Use {@link TrackByNode}. */
    public set trackByNode(value) { this.TrackByNode = value; }

    public TrackByField = (_: number, f: ERDField): string => f.id || f.name;
    /** @deprecated Use {@link TrackByField}. */
    public get trackByField() { return this.TrackByField; }
    /** @deprecated Use {@link TrackByField}. */
    public set trackByField(value) { this.TrackByField = value; }

    public TrackByChip = (_: number, c: SchemaChip): string => c.name;
    /** @deprecated Use {@link TrackByChip}. */
    public get trackByChip() { return this.TrackByChip; }
    /** @deprecated Use {@link TrackByChip}. */
    public set trackByChip(value) { this.TrackByChip = value; }
}
