/**
 * L2A standalone Angular `<mj-diagram-studio>` component mounting
 * `MJDiagramCanvasController` from `@memberjunction/diagram-core/dom`.
 *
 * Strictly L2A: ZERO `@angular/router`, ZERO `@memberjunction/ng-shared`, ZERO
 * global provider singletons. Accepts typed inputs, emits cancelable `Before*`/`After*`
 * events and controlled operation intents across general Diagrams, Editable ERDs, and
 * Live Data-Bound Diagrams.
 */
import {
    AfterViewInit,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    HostBinding,
    HostListener,
    Input,
    OnDestroy,
    Output,
    ViewChild,
    inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
    CanonicalDiagramKey,
    CloneDiagramValue,
    CollectDriftAffectedEntityIds,
    ComputeDiagramOperationCandidate,
    ComputeDiagramRevision,
    ComputeErdRefreshHashes,
    CreateDiagramId,
    DiagramIdSet,
    DiagramIdsEqual,
    GetDiagramStencilIcon,
    RESTRICTED_CARD_PLACEHOLDER_LABEL,
    ResolveDiagramExportTheme,
    ScreenToCanvasPoint,
    type ApplyErdSchemaRefresh,
    type DiagramAlignment,
    type DiagramAnnotation,
    type DiagramBrandThemeInput,
    type DiagramDistributionAxis,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramGroup,
    type DiagramLayer,
    type DiagramLayoutDirection,
    type DiagramNode,
    type DiagramOperation,
    type DiagramPage,
    type DiagramPoint,
    type DiagramResolvedTheme,
    type DiagramSelection,
    type DiagramShapeKind,
    type DiagramSide,
    type DiagramStencilIconKind,
    type DiagramStencilIconSpec,
    type DiagramViewport,
    type DynamicDataGroupBinding,
    type ErdLiveDiagramOperation,
    type ErdMetadataSnapshot,
    type ErdPageDrift,
    type LayoutMode,
} from '@memberjunction/diagram-core';
import {
    ApplyDiagramLayoutJobResult,
    BuildDiagramLayoutJobRequest,
    DiagramLayoutJobStaleError,
} from '@memberjunction/diagram-core/layout-job';
import {
    DEFAULT_DIAGRAM_STENCILS,
    DiagramLayoutFallbackRequiredError,
    DiagramLayoutJobCancelledError,
    DiagramLayoutWorkerClient,
    MJDiagramCanvasController,
    type DiagramCardSlotContext,
    type DiagramLayoutWorkerFactory,
    type DiagramStencilDefinition,
} from '@memberjunction/diagram-core/dom';
import { DiagramInspectorComponent } from './diagram-inspector.component.js';
import {
    AfterAddSchemaEntitiesEventArgs,
    AfterApplySchemaRefreshEventArgs,
    AfterExportDiagramEventArgs,
    BeforeAddSchemaEntitiesEventArgs,
    BeforeApplySchemaRefreshEventArgs,
    BeforeExportDiagramEventArgs,
    DiagramStudioOperationEventArgs,
    DiagramStudioRecordNavigationEventArgs,
    type DiagramStudioExportFormat,
    type DiagramStudioLiveRecordPreview,
    type DiagramStudioSchemaGroup,
    type DiagramStudioScopedRecordTarget,
    type DiagramStudioVisibilityState,
} from './diagram-studio.events.js';

/** Responsive container width breakpoint tier (§5.1). */
export type DiagramStudioBreakpoint = 'compact' | 'drawer' | 'medium' | 'wide';

/** Interactive editing/review mode for `<mj-diagram-studio>` (§5.1). */
export type DiagramStudioViewMode = 'edit' | 'suggest' | 'clean-preview' | 'diff';

/** Right-side rail tab selection. */
export type DiagramStudioRailTab = 'inspector' | 'layers' | 'outline' | 'review';

/** Dismissible overlay active at narrow/drawer widths (at most one open at a time, §5.1). */
export type DiagramStudioOverlayKind = 'none' | 'palette' | 'rail' | 'overflow';

/** Safe collaborator presence DTO passed from the L3A host into `<mj-diagram-studio>`. */
export interface DiagramStudioCollaborator {
    ClientID: number;
    Name: string;
    Color: string;
    IsAgent?: boolean;
    AgentPhase?: 'enter' | 'working' | 'settled' | 'exit';
    ActionSummary?: string;
    BadgeLabel?: string;
    PageID?: string;
    ElementID?: string;
    SelectedIDs?: readonly string[];
    Cursor?: DiagramPoint;
    ViewportPoint?: DiagramPoint;
    InViewport?: boolean;
    DragPreview?: ReadonlyArray<{ ID: string; Position: DiagramPoint }>;
}

/** Outbound human presence activity emitted by `<mj-diagram-studio>` for Awareness publication (§2.4.1, §6.8). */
export interface DiagramStudioPresenceEvent {
    PageID: string;
    SelectedIDs: readonly string[];
    Cursor?: DiagramPoint;
    DragPreview?: ReadonlyArray<{ ID: string; Position: DiagramPoint }>;
}

/** Viewport transform + stage pixel size emitted for peer cursor/selection projection. */
export interface DiagramStudioViewportEvent {
    Viewport: DiagramViewport;
    ViewportSize: { Width: number; Height: number };
}

/** Projected collaborator selection rectangle rendered on the Studio stage overlay. */
export interface DiagramStudioSelectionOverlayBox {
    Key: string;
    ClientID: number;
    Name: string;
    Color: string;
    Left: number;
    Top: number;
    Width: number;
    Height: number;
}

/** Per-operation visual overlay descriptor projected onto the Studio canvas stage (§2.6). */
export interface DiagramStudioSuggestionVisualOp {
    Key: string;
    Kind: 'add' | 'delete' | 'move' | 'reroute' | 'modify';
    ElementKind: 'node' | 'edge' | 'group' | 'annotation' | 'meta' | 'page' | 'layer';
    ElementID?: string;
    Label: string;
    BeforeText?: string;
    AfterText?: string;
    OriginalBounds?: { X: number; Y: number; Width: number; Height: number };
    ProposedBounds?: { X: number; Y: number; Width: number; Height: number };
    OriginalEdgePoints?: ReadonlyArray<DiagramPoint>;
    ProposedEdgePoints?: ReadonlyArray<DiagramPoint>;
}

/** Projected box overlay positioned in stage viewport pixels for a pending visual suggestion. */
export interface DiagramStudioProjectedSuggestionBox {
    Key: string;
    SuggestionID: string;
    Role: 'ghost' | 'delete' | 'move-origin' | 'move-target' | 'modify';
    Badge: string;
    Label: string;
    AriaLabel: string;
    Left: number;
    Top: number;
    Width: number;
    Height: number;
}

/** Projected SVG path overlay positioned in stage viewport pixels for rerouted/deleted/added edges and move arrows. */
export interface DiagramStudioProjectedSuggestionEdge {
    Key: string;
    SuggestionID: string;
    Role: 'edge-old' | 'edge-new' | 'move-arrow';
    PathD: string;
    AriaLabel: string;
}

/** Pending or resolved structural suggestion overlay DTO (§2.6, §5.1). */
export interface DiagramStudioSuggestionOverlay {
    SuggestionID: string;
    Kind: 'add' | 'delete' | 'move' | 'reroute' | 'modify';
    PageID?: string;
    ElementID?: string;
    Label: string;
    OriginalSummary?: string;
    ProposedSummary?: string;
    Rationale?: string;
    AuthorName: string;
    Status: 'Pending' | 'Accepted' | 'Rejected';
    IsStale?: boolean;
    Bounds?: { X: number; Y: number; Width: number; Height: number };
    VisualOps?: ReadonlyArray<DiagramStudioSuggestionVisualOp>;
}

/** Safe, pre-authorized card display DTO rendered inside a diagram card slot (never raw HTML, §2.7, §5.1). */
export interface DiagramStudioCardDisplay {
    OwnerID: string;
    Title: string;
    PrimaryValue?: string;
    Subtitle?: string;
    Status?: 'ready' | 'loading' | 'restricted' | 'error';
    Columns?: ReadonlyArray<string>;
    Rows?: ReadonlyArray<ReadonlyArray<string>>;
    ActionLabel?: string;
    TargetArtifactID?: string;
    TargetEntityName?: string;
    TargetRecordID?: string;
}

/** Controlled operation intent emitted by `<mj-diagram-studio>` when the user edits. */
export interface DiagramStudioOperationsEvent {
    Operations: readonly DiagramOperation[];
    Operation?: ErdLiveDiagramOperation;
    ProposedDocument?: DiagramDocument;
    ExpectedRevision: string;
    Reason: string;
    ViewMode?: DiagramStudioViewMode;
}

/** Navigation intent emitted when the user activates a page-link or safe card link. */
export interface DiagramStudioNavigationEvent {
    Kind: 'page' | 'artifact' | 'entity';
    PageID?: string;
    ArtifactID?: string;
    EntityName?: string;
    RecordID?: string;
}

/** Comment anchor intent emitted from `<mj-diagram-studio>`. */
export interface DiagramStudioCommentEvent {
    PageID: string;
    ElementKind: 'node' | 'edge' | 'group' | 'annotation' | 'canvas';
    ElementID?: string;
    Point?: DiagramPoint;
    AnchorLabel: string;
}

/** Review accept/reject intent emitted from suggestion overlays. */
export interface DiagramStudioReviewEvent {
    SuggestionID: string;
    Decision: 'accept' | 'reject';
}

/** Export intent emitted from the studio toolbar or overflow menu. */
export interface DiagramStudioExportEvent {
    Format: 'png' | 'svg' | 'pdf' | 'vsdx' | 'lucid' | 'drawio' | 'mermaid' | 'json';
    PageID?: string;
}

/** Accessible outline row entry rendered in the keyboard-navigable outline tab. */
export interface DiagramStudioOutlineRow {
    ID: string;
    Kind: 'group' | 'node' | 'edge' | 'annotation';
    Label: string;
    Detail: string;
    Locked: boolean;
    PageID: string;
}

/** Container width threshold (CSS px) for compact phone/narrow containers (§5.1). */
const BREAKPOINT_COMPACT_MAX_PX = 480; // Compact layout threshold per §5.1.
/** Container width threshold (CSS px) for Explorer Drawer mode (§5.1). */
const BREAKPOINT_DRAWER_MAX_PX = 680; // 680px Explorer Drawer responsive threshold per §5.1.
/** Container width threshold (CSS px) for medium split containers (§5.1). */
const BREAKPOINT_MEDIUM_MAX_PX = 900; // Medium container breakpoint per §5.1.
/** Default keyboard arrow nudge increment in CSS pixels. */
const KEYBOARD_NUDGE_PX = 10; // Standard fine keyboard nudge step for accessibility.
/** Shift+Arrow keyboard nudge increment in CSS pixels. */
const KEYBOARD_NUDGE_LARGE_PX = 20; // Grid-aligned coarse keyboard nudge step.
/** Pixel offset applied when duplicating selected elements via toolbar/inspector button. */
const DUPLICATE_OFFSET_PX = 24; // Keeps duplicated shapes visibly offset from originals.

/** Returns true only for the canonical built-in Sticky Note / Callout stencil definitions duplicated by the Annotations section. */
function isBuiltInDuplicateAnnotationStencil(stencil: DiagramStencilDefinition): boolean {
    if (stencil.ID !== undefined) return false;
    if (stencil.Kind !== 'sticky' && stencil.Kind !== 'callout') return false;
    const defaultMatch = DEFAULT_DIAGRAM_STENCILS.find((d) => d.Kind === stencil.Kind);
    if (!defaultMatch) return false;
    return (
        stencil.Label === defaultMatch.Label &&
        stencil.DefaultLabel === defaultMatch.DefaultLabel &&
        stencil.DefaultSubtitle === defaultMatch.DefaultSubtitle &&
        stencil.Description === defaultMatch.Description &&
        stencil.AccentColor === defaultMatch.AccentColor &&
        stencil.DefaultSize.Width === defaultMatch.DefaultSize.Width &&
        stencil.DefaultSize.Height === defaultMatch.DefaultSize.Height
    );
}

/**
 * Source-independent L2A standalone Angular Diagram Studio component (`<mj-diagram-studio>`).
 *
 * Wraps `MJDiagramCanvasController` in strict `Controlled` mode, adds Brand Kit light/dark
 * theme alignment, responsive 480/680/900px container breakpoints, stencil palette, inspector,
 * page strip, layer controls, minimap toggle, suggestion overlays, safe card slots, and
 * WCAG-accessible outline navigation. Zero MJ provider, Router, or server dependencies.
 */
@Component({
    selector: 'mj-diagram-studio',
    standalone: true,
    imports: [CommonModule, FormsModule, MJButtonDirective, DiagramInspectorComponent],
    templateUrl: './diagram-studio.component.html',
    styleUrls: ['./diagram-studio.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DiagramStudioComponent implements AfterViewInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly hostRef = inject(ElementRef<HTMLElement>);

    @ViewChild('canvasHost', { static: false })
    public CanvasHostRef?: ElementRef<HTMLElement>;

    private _document: DiagramDocument | null = null;
    private _readOnly = false;
    private _canSuggest = false;
    private _viewMode: DiagramStudioViewMode = 'edit';
    private _appearance: 'system' | 'light' | 'dark' = 'system';
    private _brandTheme: DiagramBrandThemeInput | null = null;
    private _collaborators: ReadonlyArray<DiagramStudioCollaborator> = [];
    private _suggestions: ReadonlyArray<DiagramStudioSuggestionOverlay> = [];
    private _cardDisplays: Readonly<Record<string, DiagramStudioCardDisplay>> = {};
    private _activePageID: string | null = null;
    private _canUndo = false;
    private _canRedo = false;
    private _showMinimapPreference = true;
    private _showShareAction = false;
    private localShowGridOverride: boolean | null = null;
    private _stencils: ReadonlyArray<DiagramStencilDefinition> = DEFAULT_DIAGRAM_STENCILS;
    private _layoutWorkerFactory: DiagramLayoutWorkerFactory | null | undefined = undefined;

    // Editable Custom ERD & Live Data-Bound Diagram state (#8457)
    private _schemas: readonly DiagramStudioSchemaGroup[] = [];
    private _schemaDrift: ErdPageDrift | null = null;
    private _liveSnapshot: ErdMetadataSnapshot | null = null;
    private _baseRevision = 'rev-0';
    private _flsGuardActive = false;
    private _frozenMode = false;
    private _liveRecordCount = 0;
    private _lastSyncedLabel = 'Synced just now';
    private _inspectedRecord: DiagramStudioLiveRecordPreview | null = null;
    private _parkedDecorationIds: readonly string[] = [];
    private _viewerLabel = '';
    private _frozenSnapshotVerified = false;
    private _hasLiveBindings = false;
    private _statusError: string | null = null;
    private _canHostUndo = false;
    private _canHostRedo = false;

    private controller: MJDiagramCanvasController | null = null;
    private resizeObserver: ResizeObserver | null = null;
    private themeObserver: MutationObserver | null = null;
    private workerClient: DiagramLayoutWorkerClient | null = null;
    private activeLayoutAbort: AbortController | null = null;
    private layoutJobRevision = 0;
    private lastLayoutDirection: DiagramLayoutDirection = 'vertical';
    private lastCanvasPoint: DiagramPoint | null = null;
    private stagePointerTarget: HTMLElement | null = null;
    private readonly onStagePointerMoveBound = (event: PointerEvent): void => this.handleStagePointerMove(event);
    private inAlignOrDistribute = false;
    private viewInitialized = false;
    private destroyed = false;

    public readonly AnnotationPaletteItems: ReadonlyArray<{ Kind: DiagramAnnotation['Kind']; Label: string }> = [
        { Kind: 'sticky', Label: 'Sticky Note' },
        { Kind: 'callout', Label: 'Callout' },
        { Kind: 'label', Label: 'Label' },
    ];

    public ContainerWidthPx = 1280;
    public Breakpoint: DiagramStudioBreakpoint = 'wide';
    public ActiveRailTab: DiagramStudioRailTab = 'inspector';
    public ActiveOverlay: DiagramStudioOverlayKind = 'none';
    public ShowMinimap = true;
    public ShowRightRail = true;
    public IsLayoutRunning = false;
    public LayoutError: string | null = null;
    public PendingLargeSyncFallback = false;
    public Selection: DiagramSelection = { NodeIDs: [], EdgeIDs: [], GroupIDs: [], AnnotationIDs: [] };
    public ZoomPercent = 100;
    public ResolvedTheme: DiagramResolvedTheme = ResolveDiagramExportTheme({ Appearance: 'light' });

    public SearchQuery = '';
    public SelectedPickerEntityIDs: string[] = [];
    public ExportMenuOpen = false;
    public DriftPreviewOpen = false;
    public ShowZonesLayer = true;
    public ShowManualLinksLayer = true;
    public ShowAnnotationsLayer = true;
    public LivePaused = false;
    public LiveBindingPickerOpen = false;
    public LivePickerMode: 'group' | 'record' = 'group';
    public LivePickerLabel = 'Live Hierarchy';
    public LivePickerEntityName = 'MJ_BizApps_Common: People';
    public LivePickerRecordID = '';
    public LivePickerRelationField = 'SupervisorPersonID';
    public LivePickerTitleField = 'DisplayName';
    public LivePickerSubtitleField = 'Title';
    public LivePickerLayoutMode: LayoutMode = 'org-tree';
    public LivePickerError: string | null = null;

    @HostBinding('attr.data-breakpoint')
    public get HostBreakpointAttr(): DiagramStudioBreakpoint {
        return this.Breakpoint;
    }

    @HostBinding('attr.data-appearance')
    public get HostAppearanceAttr(): 'light' | 'dark' {
        return this.ResolvedTheme.Appearance;
    }

    @Input()
    public set Document(value: DiagramDocument | null) {
        if (value === this._document) return;
        this.cancelInFlightLayout();
        const prevDoc = this._document;
        const sameDocId =
            prevDoc !== null &&
            value !== null &&
            CanonicalDiagramKey(prevDoc.ID) === CanonicalDiagramKey(value.ID);
        const keepLocalViewerOverride =
            this.localShowGridOverride !== null &&
            !this.CanPersistGrid &&
            sameDocId &&
            prevDoc.ShowGrid === value.ShowGrid;
        const clearingLocalGridOverride = this.localShowGridOverride !== null && !keepLocalViewerOverride;
        if (!keepLocalViewerOverride) {
            this.localShowGridOverride = null;
        }
        this._document = value;
        this.reconcileActivePage();
        this.recomputeTheme();
        if (this.viewInitialized) {
            if (this.controller && value) {
                if (clearingLocalGridOverride) {
                    this.controller.UpdateOptions({ ShowGrid: undefined });
                }
                this.controller.SetDocument(this.buildLayerFilteredDocument(value));
                if (this._activePageID) {
                    this.controller.SetActivePage(this._activePageID);
                }
            } else if (!this.controller && value) {
                this.mountController();
            } else if (this.controller && !value) {
                this.destroyController();
            }
        }
        this.cdr.markForCheck();
    }
    public get Document(): DiagramDocument | null {
        return this._document;
    }

    @Input()
    public set ReadOnly(value: boolean) {
        const next = Boolean(value);
        if (next === this._readOnly) return;
        this._readOnly = next;
        if (next) this.cancelInFlightLayout();
        this.reconcileGridOverrideForModeChange();
        this.controller?.UpdateOptions({
            ReadOnly: this.EffectiveCanvasReadOnly,
            ...(this.localShowGridOverride === null ? { ShowGrid: undefined } : {}),
        });
        this.cdr.markForCheck();
    }
    public get ReadOnly(): boolean {
        return this._readOnly;
    }

    /** Allows authenticated commenters to propose suggestions in `suggest` mode while direct edits remain blocked. */
    @Input()
    public set CanSuggest(value: boolean) {
        const next = Boolean(value);
        if (next === this._canSuggest) return;
        this._canSuggest = next;
        if (this.IsMutationBlocked) this.cancelInFlightLayout();
        this.controller?.UpdateOptions({ ReadOnly: this.EffectiveCanvasReadOnly });
        this.cdr.markForCheck();
    }
    public get CanSuggest(): boolean {
        return this._canSuggest;
    }

    @Input()
    public set ViewMode(value: DiagramStudioViewMode) {
        const next = value ?? 'edit';
        if (next === this._viewMode) return;
        this._viewMode = next;
        if (this.IsMutationBlocked) this.cancelInFlightLayout();
        this.reconcileGridOverrideForModeChange();
        this.controller?.UpdateOptions({
            ReadOnly: this.EffectiveCanvasReadOnly,
            ...(this.localShowGridOverride === null ? { ShowGrid: undefined } : {}),
        });
        if (next === 'suggest') {
            this.ActiveRailTab = 'review';
        }
        this.cdr.markForCheck();
    }
    public get ViewMode(): DiagramStudioViewMode {
        return this._viewMode;
    }

    @Input()
    public set Appearance(value: 'system' | 'light' | 'dark') {
        const next = value ?? 'system';
        if (next === this._appearance) return;
        this._appearance = next;
        this.recomputeTheme();
        this.cdr.markForCheck();
    }
    public get Appearance(): 'system' | 'light' | 'dark' {
        return this._appearance;
    }

    @Input()
    public set BrandTheme(value: DiagramBrandThemeInput | null) {
        if (value === this._brandTheme) return;
        this._brandTheme = value;
        this.recomputeTheme();
        this.cdr.markForCheck();
    }
    public get BrandTheme(): DiagramBrandThemeInput | null {
        return this._brandTheme;
    }

    @Input() public set Collaborators(value: ReadonlyArray<DiagramStudioCollaborator> | null) { this._collaborators = value ?? []; this.cdr.markForCheck(); }
    public get Collaborators(): ReadonlyArray<DiagramStudioCollaborator> { return this._collaborators; }

    @Input() public set Suggestions(value: ReadonlyArray<DiagramStudioSuggestionOverlay> | null) { this._suggestions = value ?? []; this.cdr.markForCheck(); }
    public get Suggestions(): ReadonlyArray<DiagramStudioSuggestionOverlay> { return this._suggestions; }

    @Input() public set CardDisplays(value: Readonly<Record<string, DiagramStudioCardDisplay>> | null) {
        this._cardDisplays = value ?? {};
        this.controller?.UpdateOptions({
            RenderCardSlot: (slotContainer, ctx) => this.renderSafeCardSlot(slotContainer, ctx),
        });
        this.cdr.markForCheck();
    }
    public get CardDisplays(): Readonly<Record<string, DiagramStudioCardDisplay>> { return this._cardDisplays; }

    @Input() public set ActivePageID(value: string | null) {
        if (value === this._activePageID) return;
        this.cancelInFlightLayout();
        this._activePageID = value;
        if (value && this.controller) this.controller.SetActivePage(value);
        this.cdr.markForCheck();
    }
    public get ActivePageID(): string | null { return this._activePageID; }

    @Input() public set CanUndo(value: boolean) { this._canUndo = Boolean(value); this.cdr.markForCheck(); }
    public get CanUndo(): boolean { return this._canUndo; }

    @Input() public set CanRedo(value: boolean) { this._canRedo = Boolean(value); this.cdr.markForCheck(); }
    public get CanRedo(): boolean { return this._canRedo; }

    @Input() public set ShowShareAction(value: boolean) { this._showShareAction = Boolean(value); this.cdr.markForCheck(); }
    public get ShowShareAction(): boolean { return this._showShareAction; }

    @Input() public set Stencils(value: ReadonlyArray<DiagramStencilDefinition> | null) { this._stencils = value && value.length > 0 ? value : DEFAULT_DIAGRAM_STENCILS; this.cdr.markForCheck(); }
    public get Stencils(): ReadonlyArray<DiagramStencilDefinition> { return this._stencils; }

    @Input() public set LayoutWorkerFactory(value: DiagramLayoutWorkerFactory | null) {
        if (value === this._layoutWorkerFactory) return;
        this._layoutWorkerFactory = value;
        this.cancelInFlightLayout();
        this.workerClient?.Dispose();
        this.workerClient = new DiagramLayoutWorkerClient({ WorkerFactory: value });
    }
    public get LayoutWorkerFactory(): DiagramLayoutWorkerFactory | null { return this._layoutWorkerFactory ?? null; }

    @Output() public readonly OperationsRequested = new EventEmitter<DiagramStudioOperationsEvent>();
    @Output() public readonly NavigationRequested = new EventEmitter<DiagramStudioNavigationEvent>();
    @Output() public readonly CommentRequested = new EventEmitter<DiagramStudioCommentEvent>();
    @Output() public readonly ReviewRequested = new EventEmitter<DiagramStudioReviewEvent>();
    @Output() public readonly ExportRequested = new EventEmitter<DiagramStudioExportEvent>();
    @Output() public readonly ImportRequested = new EventEmitter<void>();
    @Output() public readonly ShareRequested = new EventEmitter<void>();
    @Output() public readonly UndoRequested = new EventEmitter<void>();
    @Output() public readonly RedoRequested = new EventEmitter<void>();
    @Output() public readonly SelectionChanged = new EventEmitter<DiagramSelection>();
    @Output() public readonly ActivePageChanged = new EventEmitter<string>();
    @Output() public readonly AppearanceChanged = new EventEmitter<'system' | 'light' | 'dark'>();
    @Output() public readonly ViewModeChanged = new EventEmitter<DiagramStudioViewMode>();
    @Output() public readonly PresenceActivity = new EventEmitter<DiagramStudioPresenceEvent>();
    @Output() public readonly ViewportChanged = new EventEmitter<DiagramStudioViewportEvent>();

    public ngAfterViewInit(): void {
        this.viewInitialized = true;
        this.reconcileActivePage();
        this.recomputeTheme();
        this.observeContainerWidth();
        this.observeDocumentTheme();
        if (this._document) {
            this.mountController();
        }
        this.cdr.markForCheck();
    }

    public ngOnDestroy(): void {
        this.destroyed = true;
        this.cancelInFlightLayout();
        this.destroyController();
        this.resizeObserver?.disconnect();
        this.resizeObserver = null;
        this.themeObserver?.disconnect();
        this.themeObserver = null;
        this.workerClient?.Dispose();
        this.workerClient = null;
    }

    /** Explicitly updates the measured container width (useful for ResizeObserver and responsive tests). */
    public ApplyContainerWidth(widthPx: number): void {
        if (!Number.isFinite(widthPx) || widthPx <= 0) return;
        const prevBreakpoint = this.Breakpoint;
        this.ContainerWidthPx = Math.round(widthPx);
        this.Breakpoint = this.classifyBreakpoint(this.ContainerWidthPx);

        const isNarrow = this.IsDrawerOrCompact;
        if (isNarrow) {
            this.ShowMinimap = false;
            this.ShowRightRail = false;
            if (prevBreakpoint !== this.Breakpoint) {
                this.ActiveOverlay = 'none';
            }
        } else {
            this.ShowMinimap = this._showMinimapPreference;
            this.ShowRightRail = this.Breakpoint === 'wide' || this.ShowRightRail;
            this.ActiveOverlay = 'none';
        }
        this.controller?.UpdateOptions({ ShowMinimap: this.ShowMinimap });
        this.emitViewportState();
        this.cdr.markForCheck();
    }

    public get IsMutationBlocked(): boolean {
        if (this._viewMode === 'clean-preview' || this._viewMode === 'diff') return true;
        if (this._viewMode === 'suggest' && this._canSuggest) return false;
        return this._readOnly;
    }

    public get EffectiveCanvasReadOnly(): boolean {
        return this.IsMutationBlocked;
    }

    public get IsDrawerOrCompact(): boolean {
        return this.Breakpoint === 'drawer' || this.Breakpoint === 'compact';
    }

    public get ShowDockedPalette(): boolean {
        return !this.IsDrawerOrCompact && !this.IsMutationBlocked;
    }

    /** Deduplicated stencils shown under the Stencils heading (keeps built-in Sticky Note and Callout exclusively in Annotations). */
    public get PaletteStencils(): readonly DiagramStencilDefinition[] {
        return this._stencils.filter((s) => !isBuiltInDuplicateAnnotationStencil(s));
    }

    /** True when grid changes should persist to `Document.ShowGrid` via `update_document` rather than local viewing state. */
    public get CanPersistGrid(): boolean {
        return !this.IsMutationBlocked && this._viewMode === 'edit' && Boolean(this._document);
    }

    /** Effective canvas grid visibility derived from the active DiagramDocument (defaults to true when omitted). */
    public get ShowGrid(): boolean {
        return this.localShowGridOverride ?? (this._document?.ShowGrid ?? true);
    }

    /** Returns the shared L0 16x16 miniature SVG silhouette descriptor for a stencil or annotation kind. */
    public GetStencilIcon(kind: DiagramStencilIconKind): DiagramStencilIconSpec {
        return GetDiagramStencilIcon(kind);
    }

    public get ShowDockedRail(): boolean {
        return !this.IsDrawerOrCompact && this.ShowRightRail;
    }

    public get Pages(): readonly DiagramPage[] {
        return this._document?.Pages ?? [];
    }

    public get ActivePageLayers(): readonly DiagramLayer[] {
        const pageId = this.EffectiveActivePageID;
        return (this._document?.Layers ?? []).filter((l) => !pageId || DiagramIdsEqual(l.PageID, pageId));
    }

    public get EffectiveActivePageID(): string {
        return this._activePageID ?? this._document?.Pages?.[0]?.ID ?? '';
    }

    public get SelectedNodeCount(): number {
        return this.Selection.NodeIDs.length;
    }

    public get HasSelection(): boolean {
        return (
            this.Selection.NodeIDs.length > 0 ||
            this.Selection.EdgeIDs.length > 0 ||
            this.Selection.GroupIDs.length > 0 ||
            (this.Selection.AnnotationIDs?.length ?? 0) > 0
        );
    }

    public get VisibleSuggestions(): readonly DiagramStudioSuggestionOverlay[] {
        if (this._viewMode === 'clean-preview') {
            return [];
        }
        const pageId = this.EffectiveActivePageID;
        return this._suggestions.filter(
            (s) => s.Status === 'Pending' && (!s.PageID || !pageId || DiagramIdsEqual(s.PageID, pageId)),
        );
    }

    public get ProjectedSuggestionCanvasOverlays(): {
        Boxes: readonly DiagramStudioProjectedSuggestionBox[];
        Edges: readonly DiagramStudioProjectedSuggestionEdge[];
    } {
        const visible = this.VisibleSuggestions;
        if (visible.length === 0) return { Boxes: [], Edges: [] };
        const vp = this.controller?.Viewport ?? { X: 0, Y: 0, Scale: 1 };
        const boxes: DiagramStudioProjectedSuggestionBox[] = [];
        const edges: DiagramStudioProjectedSuggestionEdge[] = [];
        const toScreenRect = (b: { X: number; Y: number; Width: number; Height: number }) => ({
            Left: Math.round(b.X * vp.Scale + vp.X),
            Top: Math.round(b.Y * vp.Scale + vp.Y),
            Width: Math.max(12, Math.round(b.Width * vp.Scale)),
            Height: Math.max(12, Math.round(b.Height * vp.Scale)),
        });
        const toPathD = (pts: ReadonlyArray<DiagramPoint>): string =>
            pts
                .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${Math.round(p.X * vp.Scale + vp.X)} ${Math.round(p.Y * vp.Scale + vp.Y)}`)
                .join(' ');

        for (const sug of visible) {
            const ops: readonly DiagramStudioSuggestionVisualOp[] =
                sug.VisualOps && sug.VisualOps.length > 0
                    ? sug.VisualOps
                    : sug.Bounds
                      ? [
                            {
                                Key: `${sug.SuggestionID}:fallback`,
                                Kind: sug.Kind,
                                ElementKind: 'node',
                                ElementID: sug.ElementID,
                                Label: sug.Label,
                                BeforeText: sug.OriginalSummary,
                                AfterText: sug.ProposedSummary,
                                ...(sug.Kind === 'add' ? { ProposedBounds: sug.Bounds } : { OriginalBounds: sug.Bounds }),
                            },
                        ]
                      : [];
            for (const op of ops) {
                const desc = [op.Label, op.BeforeText ? `Before: ${op.BeforeText}` : '', op.AfterText ? `After: ${op.AfterText}` : '']
                    .filter(Boolean)
                    .join('. ');
                if (op.Kind === 'add' && op.ProposedBounds) {
                    boxes.push({
                        Key: `${sug.SuggestionID}:${op.Key}:ghost`,
                        SuggestionID: sug.SuggestionID,
                        Role: 'ghost',
                        Badge: '+ Add',
                        Label: op.Label,
                        AriaLabel: desc,
                        ...toScreenRect(op.ProposedBounds),
                    });
                } else if (op.Kind === 'delete' && op.OriginalBounds) {
                    boxes.push({
                        Key: `${sug.SuggestionID}:${op.Key}:delete`,
                        SuggestionID: sug.SuggestionID,
                        Role: 'delete',
                        Badge: '− Delete',
                        Label: op.Label,
                        AriaLabel: desc,
                        ...toScreenRect(op.OriginalBounds),
                    });
                } else if (op.Kind === 'move') {
                    if (op.OriginalBounds) {
                        boxes.push({
                            Key: `${sug.SuggestionID}:${op.Key}:from`,
                            SuggestionID: sug.SuggestionID,
                            Role: 'move-origin',
                            Badge: 'From',
                            Label: op.Label,
                            AriaLabel: `Original position. ${desc}`,
                            ...toScreenRect(op.OriginalBounds),
                        });
                    }
                    if (op.ProposedBounds) {
                        boxes.push({
                            Key: `${sug.SuggestionID}:${op.Key}:to`,
                            SuggestionID: sug.SuggestionID,
                            Role: 'move-target',
                            Badge: '→ Move',
                            Label: op.Label,
                            AriaLabel: `Proposed position. ${desc}`,
                            ...toScreenRect(op.ProposedBounds),
                        });
                    }
                    if (op.OriginalBounds && op.ProposedBounds) {
                        const fromPt = { X: op.OriginalBounds.X + op.OriginalBounds.Width / 2, Y: op.OriginalBounds.Y + op.OriginalBounds.Height / 2 };
                        const toPt = { X: op.ProposedBounds.X + op.ProposedBounds.Width / 2, Y: op.ProposedBounds.Y + op.ProposedBounds.Height / 2 };
                        edges.push({
                            Key: `${sug.SuggestionID}:${op.Key}:arrow`,
                            SuggestionID: sug.SuggestionID,
                            Role: 'move-arrow',
                            PathD: toPathD([fromPt, toPt]),
                            AriaLabel: desc,
                        });
                    }
                } else if (op.Kind === 'modify' && (op.ProposedBounds || op.OriginalBounds)) {
                    boxes.push({
                        Key: `${sug.SuggestionID}:${op.Key}:modify`,
                        SuggestionID: sug.SuggestionID,
                        Role: 'modify',
                        Badge: '~ Edit',
                        Label: op.Label,
                        AriaLabel: desc,
                        ...toScreenRect((op.ProposedBounds ?? op.OriginalBounds)!),
                    });
                }
                if (op.OriginalEdgePoints && op.OriginalEdgePoints.length >= 2) {
                    edges.push({
                        Key: `${sug.SuggestionID}:${op.Key}:edge-old`,
                        SuggestionID: sug.SuggestionID,
                        Role: 'edge-old',
                        PathD: toPathD(op.OriginalEdgePoints),
                        AriaLabel: `Original connector. ${desc}`,
                    });
                }
                if (op.ProposedEdgePoints && op.ProposedEdgePoints.length >= 2) {
                    edges.push({
                        Key: `${sug.SuggestionID}:${op.Key}:edge-new`,
                        SuggestionID: sug.SuggestionID,
                        Role: 'edge-new',
                        PathD: toPathD(op.ProposedEdgePoints),
                        AriaLabel: `Proposed connector. ${desc}`,
                    });
                }
            }
        }
        return { Boxes: boxes, Edges: edges };
    }

    public get ActivePageCollaborators(): readonly DiagramStudioCollaborator[] {
        const pageId = this.EffectiveActivePageID;
        return this._collaborators.filter(
            (c) => c.AgentPhase !== 'exit' && (!c.PageID || !pageId || DiagramIdsEqual(c.PageID, pageId)),
        );
    }

    public get ProjectedCollaboratorCursors(): ReadonlyArray<{
        ClientID: number;
        Name: string;
        BadgeLabel: string;
        Color: string;
        IsAgent: boolean;
        X: number;
        Y: number;
    }> {
        const vp = this.controller?.Viewport ?? { X: 0, Y: 0, Scale: 1 };
        const result: Array<{
            ClientID: number;
            Name: string;
            BadgeLabel: string;
            Color: string;
            IsAgent: boolean;
            X: number;
            Y: number;
        }> = [];
        for (const c of this.ActivePageCollaborators) {
            if (c.InViewport === false) continue;
            const pt =
                c.ViewportPoint ??
                (c.Cursor
                    ? { X: Math.round(c.Cursor.X * vp.Scale + vp.X), Y: Math.round(c.Cursor.Y * vp.Scale + vp.Y) }
                    : undefined);
            if (!pt) continue;
            result.push({
                ClientID: c.ClientID,
                Name: c.Name,
                BadgeLabel: c.BadgeLabel || (c.ActionSummary ? `${c.Name}: ${c.ActionSummary}` : c.Name),
                Color: c.Color || 'var(--mj-brand-primary)',
                IsAgent: Boolean(c.IsAgent),
                X: pt.X,
                Y: pt.Y,
            });
        }
        return result;
    }

    public get RemoteSelectionBoxes(): readonly DiagramStudioSelectionOverlayBox[] {
        const doc = this._document;
        if (!doc) return [];
        const vp = this.controller?.Viewport ?? { X: 0, Y: 0, Scale: 1 };
        const pageId = this.EffectiveActivePageID;
        const boxes: DiagramStudioSelectionOverlayBox[] = [];
        for (const c of this.ActivePageCollaborators) {
            const ids = c.SelectedIDs && c.SelectedIDs.length > 0 ? c.SelectedIDs : c.ElementID ? [c.ElementID] : [];
            for (const id of ids) {
                const bounds = this.findElementBounds(doc, pageId, id);
                if (!bounds) continue;
                boxes.push({
                    Key: `${c.ClientID}:${id}`,
                    ClientID: c.ClientID,
                    Name: c.Name,
                    Color: c.Color || 'var(--mj-brand-primary)',
                    Left: Math.round(bounds.X * vp.Scale + vp.X),
                    Top: Math.round(bounds.Y * vp.Scale + vp.Y),
                    Width: Math.max(8, Math.round(bounds.Width * vp.Scale)),
                    Height: Math.max(8, Math.round(bounds.Height * vp.Scale)),
                });
            }
        }
        return boxes;
    }

    public get OutlineRows(): readonly DiagramStudioOutlineRow[] {
        const doc = this._document;
        if (!doc) return [];
        const pageId = this.EffectiveActivePageID;
        const rows: DiagramStudioOutlineRow[] = [];
        for (const group of doc.Groups) {
            if (!pageId || !group.PageID || DiagramIdsEqual(group.PageID, pageId)) {
                rows.push({
                    ID: group.ID,
                    Kind: 'group',
                    Label: group.Label || group.ID,
                    Detail: group.Kind,
                    Locked: Boolean(group.Locked),
                    PageID: group.PageID ?? pageId,
                });
            }
        }
        for (const node of doc.Nodes) {
            if (!pageId || !node.PageID || DiagramIdsEqual(node.PageID, pageId)) {
                rows.push({
                    ID: node.ID,
                    Kind: 'node',
                    Label: node.Label || node.ID,
                    Detail: node.Kind,
                    Locked: Boolean(node.Locked),
                    PageID: node.PageID ?? pageId,
                });
            }
        }
        for (const edge of doc.Edges) {
            if (!pageId || !edge.PageID || DiagramIdsEqual(edge.PageID, pageId)) {
                rows.push({
                    ID: edge.ID,
                    Kind: 'edge',
                    Label: edge.Label || `${edge.SourceNodeID} → ${edge.TargetNodeID}`,
                    Detail: edge.Routing ?? doc.DefaultRouting ?? 'orthogonal',
                    Locked: false,
                    PageID: edge.PageID ?? pageId,
                });
            }
        }
        for (const note of doc.Annotations ?? []) {
            if (!pageId || !note.PageID || DiagramIdsEqual(note.PageID, pageId)) {
                rows.push({
                    ID: note.ID,
                    Kind: 'annotation',
                    Label: note.Text || note.ID,
                    Detail: note.Kind,
                    Locked: Boolean(note.Locked),
                    PageID: note.PageID ?? pageId,
                });
            }
        }
        return rows;
    }

    public get ThemeCssVars(): Readonly<Record<string, string>> {
        const t = this.ResolvedTheme;
        return {
            '--mj-diagram-bg': t.Background,
            '--mj-diagram-surface': t.Surface,
            '--mj-diagram-surface-card': t.SurfaceCard,
            '--mj-diagram-border': t.Border,
            '--mj-diagram-border-strong': t.BorderStrong,
            '--mj-diagram-text-primary': t.TextPrimary,
            '--mj-diagram-text-secondary': t.TextSecondary,
            '--mj-diagram-accent': t.Accent,
            '--mj-diagram-edge': t.EdgeStroke,
            '--mj-diagram-heading-font': t.HeadingFont,
            '--mj-diagram-body-font': t.BodyFont,
        };
    }

    /** Toggles one dismissible overlay in drawer/compact widths (opening one closes any other, §5.1). */
    public ToggleOverlay(kind: DiagramStudioOverlayKind): void {
        this.ActiveOverlay = this.ActiveOverlay === kind ? 'none' : kind;
        this.cdr.markForCheck();
    }

    public CloseOverlay(): void {
        if (this.ActiveOverlay !== 'none') {
            this.ActiveOverlay = 'none';
            this.cdr.markForCheck();
        }
    }

    public SelectRailTab(tab: DiagramStudioRailTab): void {
        this.ActiveRailTab = tab;
        if (this.IsDrawerOrCompact) {
            this.ActiveOverlay = 'rail';
        } else {
            this.ShowRightRail = true;
        }
        this.cdr.markForCheck();
    }

    @Input()
    public set Schemas(value: readonly DiagramStudioSchemaGroup[]) {
        this._schemas = value ?? [];
        this.cdr.markForCheck();
    }
    public get Schemas(): readonly DiagramStudioSchemaGroup[] {
        return this._schemas;
    }

    @Input()
    public set SchemaDrift(value: ErdPageDrift | null) {
        this._schemaDrift = value;
        this.cdr.markForCheck();
    }
    public get SchemaDrift(): ErdPageDrift | null {
        return this._schemaDrift;
    }

    @Input()
    public set LiveMetadataSnapshot(value: ErdMetadataSnapshot | null) {
        this._liveSnapshot = value;
        this.cdr.markForCheck();
    }
    public get LiveMetadataSnapshot(): ErdMetadataSnapshot | null {
        return this._liveSnapshot;
    }

    @Input()
    public set BaseRevision(value: string) {
        this._baseRevision = value || 'rev-0';
    }
    public get BaseRevision(): string {
        return this._baseRevision;
    }

    @Input()
    public set FlsGuardActive(value: boolean) {
        this._flsGuardActive = value;
        this.cdr.markForCheck();
    }
    public get FlsGuardActive(): boolean {
        return this._flsGuardActive;
    }

    @Input()
    public set FrozenMode(value: boolean) {
        this._frozenMode = value;
        this.cdr.markForCheck();
    }
    public get FrozenMode(): boolean {
        return this._frozenMode;
    }

    @Input()
    public set LiveRecordCount(value: number) {
        this._liveRecordCount = value;
        this.cdr.markForCheck();
    }
    public get LiveRecordCount(): number {
        return this._liveRecordCount;
    }

    @Input()
    public set LastSyncedLabel(value: string) {
        this._lastSyncedLabel = value;
        this.cdr.markForCheck();
    }
    public get LastSyncedLabel(): string {
        return this._lastSyncedLabel;
    }

    @Input()
    public set InspectedRecord(value: DiagramStudioLiveRecordPreview | null) {
        this._inspectedRecord = value;
        this.cdr.markForCheck();
    }
    public get InspectedRecord(): DiagramStudioLiveRecordPreview | null {
        return this._inspectedRecord;
    }

    @Input()
    public set ParkedDecorationIDs(value: readonly string[]) {
        this._parkedDecorationIds = value ?? [];
        this.cdr.markForCheck();
    }
    public get ParkedDecorationIDs(): readonly string[] {
        return this._parkedDecorationIds;
    }

    @Input()
    public set ViewerLabel(value: string) {
        this._viewerLabel = value ?? '';
        this.cdr.markForCheck();
    }
    public get ViewerLabel(): string {
        return this._viewerLabel;
    }

    @Input()
    public set HasLiveBindings(value: boolean) {
        this._hasLiveBindings = value;
        this.cdr.markForCheck();
    }
    public get HasLiveBindings(): boolean {
        return this._hasLiveBindings;
    }

    @Input()
    public set FrozenSnapshotVerified(value: boolean) {
        this._frozenSnapshotVerified = value;
        this.cdr.markForCheck();
    }
    public get FrozenSnapshotVerified(): boolean {
        return this._frozenSnapshotVerified;
    }

    @Input()
    public set StatusError(value: string | null) {
        this._statusError = value;
        this.cdr.markForCheck();
    }
    public get StatusError(): string | null {
        return this._statusError;
    }

    @Input()
    public set CanHostUndo(value: boolean) {
        this._canHostUndo = value;
        this.cdr.markForCheck();
    }
    public get CanHostUndo(): boolean {
        return this._canHostUndo;
    }

    @Input()
    public set CanHostRedo(value: boolean) {
        this._canHostRedo = value;
        this.cdr.markForCheck();
    }
    public get CanHostRedo(): boolean {
        return this._canHostRedo;
    }

    @Output() public readonly BeforeAddSchemaEntities = new EventEmitter<BeforeAddSchemaEntitiesEventArgs>();
    @Output() public readonly AfterAddSchemaEntities = new EventEmitter<AfterAddSchemaEntitiesEventArgs>();
    @Output() public readonly BeforeApplySchemaRefresh = new EventEmitter<BeforeApplySchemaRefreshEventArgs>();
    @Output() public readonly AfterApplySchemaRefresh = new EventEmitter<AfterApplySchemaRefreshEventArgs>();
    @Output() public readonly BeforeExportDiagram = new EventEmitter<BeforeExportDiagramEventArgs>();
    @Output() public readonly AfterExportDiagram = new EventEmitter<AfterExportDiagramEventArgs>();
    @Output() public readonly DocumentChanged = new EventEmitter<DiagramDocument>();
    @Output() public readonly RecordNavigationRequested = new EventEmitter<DiagramStudioRecordNavigationEventArgs>();
    @Output() public readonly ElementActivated = new EventEmitter<{ Kind: 'node' | 'edge' | 'group'; ElementID: string }>();
    @Output() public readonly RefreshLiveRequested = new EventEmitter<void>();
    @Output() public readonly FrozenModeChangeRequested = new EventEmitter<boolean>();
    @Output() public readonly DismissDriftRequested = new EventEmitter<void>();
    @Output() public readonly ClosePreviewRequested = new EventEmitter<void>();
    @Output() public readonly TogglePinRequested = new EventEmitter<DiagramStudioScopedRecordTarget>();
    @Output() public readonly SnapToParentRequested = new EventEmitter<DiagramStudioScopedRecordTarget>();
    @Output() public readonly VisibilityChanged = new EventEmitter<DiagramStudioVisibilityState>();

    public get IsErdMode(): boolean {
        return this._document?.Preset === 'erd';
    }

    public get PrimaryDynamicBinding(): DynamicDataGroupBinding | null {
        return this._document?.Groups.find((g) => Boolean(g.Binding))?.Binding ?? null;
    }

    public get IsLiveDataMode(): boolean {
        return (
            this._hasLiveBindings ||
            this._frozenMode ||
            Boolean(this.PrimaryDynamicBinding) ||
            Boolean(this._document?.Nodes.some((n) => Boolean(n.Card)))
        );
    }

    public get SourceOriginLabel(): string {
        const origin = this._document?.Metadata?.['SourceOrigin'];
        return typeof origin === 'string' && origin.trim() ? `From ${origin} · Editable Copy` : 'Editable Custom ERD';
    }

    public get ExistingErdEntityIDs(): Set<string> {
        const set = new Set<string>();
        const activePageId = this.EffectiveActivePageID || 'page_erd_1';
        for (const node of this._document?.Nodes ?? []) {
            if (node.ErdBinding && (!node.PageID || DiagramIdsEqual(node.PageID, activePageId))) {
                set.add(CanonicalDiagramKey(node.ErdBinding.EntityID));
            }
        }
        return set;
    }

    public get FilteredSchemas(): DiagramStudioSchemaGroup[] {
        const q = this.SearchQuery.trim().toLowerCase();
        if (!q) return [...this._schemas];
        return this._schemas
            .map((g) => ({
                ...g,
                Entities: g.Entities.filter(
                    (e) => e.EntityName.toLowerCase().includes(q) || g.SchemaName.toLowerCase().includes(q),
                ),
            }))
            .filter((g) => g.Entities.length > 0);
    }

    public get PendingAdditionCount(): number {
        const existing = this.ExistingErdEntityIDs;
        return this.SelectedPickerEntityIDs.filter((id) => !existing.has(CanonicalDiagramKey(id))).length;
    }

    public get DriftChangeCount(): number {
        if (!this._schemaDrift) return 0;
        return this._schemaDrift.Columns.length + this._schemaDrift.ForeignKeys.length;
    }

    public get DriftSummaryLabel(): string {
        if (!this._schemaDrift || this.DriftChangeCount === 0) return '';
        const colCount = this._schemaDrift.Columns.length;
        if (colCount > 0) {
            const firstId = this._schemaDrift.Columns[0]!.EntityID;
            const entityName =
                this._document?.Nodes.find((n) => n.ErdBinding && DiagramIdsEqual(n.ErdBinding.EntityID, firstId))
                    ?.ErdBinding?.EntityName ?? 'Schema';
            return `${colCount} new column${colCount === 1 ? '' : 's'} in ${entityName} — Refresh Schema`;
        }
        const fkCount = this._schemaDrift.ForeignKeys.length;
        return `${fkCount} foreign key update${fkCount === 1 ? '' : 's'} — Refresh Schema`;
    }

    public get VisibleNodeCount(): number {
        return (this._document?.Nodes ?? []).filter((n) => !n.BoundRecordHandle).length;
    }

    public get VisibleEdgeCount(): number {
        return (this._document?.Edges ?? []).filter((e) => !e.Hidden).length;
    }

    public get PinnedCount(): number {
        return (this._document?.Nodes ?? []).filter((n) => n.LayoutPin === 'user').length;
    }

    public get AnnotationCount(): number {
        return this._document?.Annotations?.length ?? 0;
    }

    public get InspectedCellEntries(): Array<{ Slot: string; Restricted: boolean; Text: string }> {
        if (!this._inspectedRecord) return [];
        return Object.entries(this._inspectedRecord.Cells).map(([slot, cell]) => ({
            Slot: slot,
            Restricted: cell.Kind === 'restricted',
            Text: cell.Kind === 'value' ? cell.Text : '[Restricted by FLS]',
        }));
    }

    public IsEntityOnPage(entityId: string): boolean {
        return this.ExistingErdEntityIDs.has(CanonicalDiagramKey(entityId));
    }

    public IsEntitySelectedInPicker(entityId: string): boolean {
        return this.SelectedPickerEntityIDs.some((id) => DiagramIdsEqual(id, entityId));
    }

    public TogglePickerEntity(entityId: string): void {
        if (this.IsEntityOnPage(entityId)) return;
        if (this.IsEntitySelectedInPicker(entityId)) {
            this.SelectedPickerEntityIDs = this.SelectedPickerEntityIDs.filter((id) => !DiagramIdsEqual(id, entityId));
        } else {
            this.SelectedPickerEntityIDs = [...this.SelectedPickerEntityIDs, entityId];
        }
        this.cdr.markForCheck();
    }

    public ToggleRightRail(): void {
        if (this.IsDrawerOrCompact) {
            this.ToggleOverlay('rail');
            return;
        }
        this.ShowRightRail = !this.ShowRightRail;
        this.cdr.markForCheck();
    }

    public ToggleMinimap(): void {
        this._showMinimapPreference = !this.ShowMinimap;
        this.ShowMinimap = this._showMinimapPreference;
        this.controller?.UpdateOptions({ ShowMinimap: this.ShowMinimap });
        this.cdr.markForCheck();
    }

    /** Toggles per-document canvas grid visibility, persisting `ShowGrid` via `update_document` in edit mode. */
    public ToggleGrid(): void {
        this.SetShowGrid(!this.ShowGrid);
    }

    /** Sets canvas grid visibility from toolbar or inspector using a single mode-consistent path. */
    public SetShowGrid(nextShowGrid: boolean): void {
        if (nextShowGrid === this.ShowGrid) return;
        if (this.CanPersistGrid && this._document) {
            const originatingDoc = this._document;
            this.emitControlledOperations(
                [{ Type: 'update_document', Changes: { ShowGrid: nextShowGrid } }],
                'toggle-grid',
            );
            // If host synchronously replaced, switched, or cleared Document (or destroyed component), honor host state.
            if (this.destroyed || this._document !== originatingDoc) {
                this.cdr.markForCheck();
                return;
            }
            // In controlled mode with an active OperationsRequested observer, wait for host authority rather than masking it.
            if (this.OperationsRequested.observed) {
                this.cdr.markForCheck();
                return;
            }
        }
        const docDefault = this._document?.ShowGrid ?? true;
        this.localShowGridOverride = nextShowGrid === docDefault ? null : nextShowGrid;
        this.controller?.UpdateOptions({ ShowGrid: this.localShowGridOverride ?? undefined });
        this.cdr.markForCheck();
    }

    private reconcileGridOverrideForModeChange(): void {
        if (this.CanPersistGrid && this.localShowGridOverride !== null) {
            this.localShowGridOverride = null;
        }
    }

    public OnStencilAdd(stencil: DiagramStencilDefinition): void {
        if (this.IsMutationBlocked || !this._document) return;
        const pageId = this.EffectiveActivePageID;
        const layerId = this.ActivePageLayers.find((l) => !l.Locked && l.Visible)?.ID ?? this.ActivePageLayers[0]?.ID;
        if (stencil.Kind === 'swimlane' || stencil.Kind === 'group') {
            const offset = (this._document.Groups.length % 6) * 28;
            const groupOp: DiagramOperation = {
                Type: 'add_group',
                Group: {
                    Kind: stencil.Kind === 'swimlane' ? 'swimlane' : 'group',
                    Label: stencil.DefaultLabel,
                    ...(stencil.DefaultSubtitle ? { Subtitle: stencil.DefaultSubtitle } : {}),
                    ...(stencil.AccentColor ? { AccentColor: stencil.AccentColor } : {}),
                    Position: { X: 140 + offset, Y: 120 + offset },
                    Size: { ...stencil.DefaultSize },
                    ...(pageId ? { PageID: pageId } : {}),
                    ...(layerId ? { LayerID: layerId } : {}),
                },
            };
            this.emitControlledOperations([groupOp], `add-${stencil.Kind}`);
            if (this.IsDrawerOrCompact) this.CloseOverlay();
            return;
        }
        const offset = (this._document.Nodes.length % 6) * 28;
        const nodeId = CreateDiagramId('node');
        const horizontal = this._document.Direction === 'horizontal';
        const inputSide: DiagramSide = horizontal ? 'left' : 'top';
        const outputSide: DiagramSide = horizontal ? 'right' : 'bottom';
        const targetPageId =
            stencil.Kind === 'page-reference'
                ? stencil.DefaultTargetPageID ??
                  (this._document.Pages ?? []).find((p) => !pageId || !DiagramIdsEqual(p.ID, pageId))?.ID
                : undefined;
        const op: DiagramOperation = {
            Type: 'add_node',
            Node: {
                ID: nodeId,
                Kind: stencil.Kind,
                Label: stencil.DefaultLabel,
                ...(stencil.DefaultSubtitle ? { Subtitle: stencil.DefaultSubtitle } : {}),
                ...(stencil.AccentColor ? { AccentColor: stencil.AccentColor } : {}),
                Position: { X: 140 + offset, Y: 120 + offset },
                Size: { ...stencil.DefaultSize },
                Ports: [
                    { ID: `${nodeId}-in`, Direction: 'input', Side: inputSide, Multiple: true },
                    { ID: `${nodeId}-out`, Direction: 'output', Side: outputSide, Multiple: true },
                ],
                ...(targetPageId ? { TargetPageID: targetPageId } : {}),
                ...(stencil.Kind === 'card' && stencil.DefaultCard ? { Card: CloneDiagramValue(stencil.DefaultCard) } : {}),
                ...(pageId ? { PageID: pageId } : {}),
                ...(layerId ? { LayerID: layerId } : {}),
            },
        };
        this.emitControlledOperations([op], `add-${stencil.Kind}`);
        if (this.IsDrawerOrCompact) {
            this.CloseOverlay();
        }
    }

    public OnDuplicateSelected(): void {
        if (this.IsMutationBlocked || !this._document || !this.HasSelection) return;
        const ops = this.buildDuplicateSelectionOperations(this._document, this.Selection);
        if (ops.length > 0) {
            this.emitControlledOperations(ops, 'duplicate');
        }
        if (this.IsDrawerOrCompact) this.CloseOverlay();
    }

    public OnAlignSelected(alignment: DiagramAlignment): void {
        if (this.IsMutationBlocked || !this.controller || this.SelectedNodeCount < 2) return;
        this.inAlignOrDistribute = true;
        try {
            this.controller.AlignSelected(alignment);
        } finally {
            this.inAlignOrDistribute = false;
        }
        if (this.IsDrawerOrCompact) this.CloseOverlay();
    }

    public OnDistributeSelected(axis: DiagramDistributionAxis): void {
        if (this.IsMutationBlocked || !this.controller || this.SelectedNodeCount < 3) return;
        this.inAlignOrDistribute = true;
        try {
            this.controller.DistributeSelected(axis);
        } finally {
            this.inAlignOrDistribute = false;
        }
        if (this.IsDrawerOrCompact) this.CloseOverlay();
    }

    public OnAddAnnotation(kind: DiagramAnnotation['Kind']): void {
        if (this.IsMutationBlocked || !this._document) return;
        const pageId = this.EffectiveActivePageID;
        const layerId = this.ActivePageLayers.find((l) => !l.Locked && l.Visible)?.ID ?? this.ActivePageLayers[0]?.ID;
        const op: DiagramOperation = {
            Type: 'add_annotation',
            Annotation: {
                Kind: kind,
                Text: kind === 'sticky' ? 'Review Note' : kind === 'callout' ? 'Callout' : 'Label',
                Position: { X: 200, Y: 140 },
                Size: { Width: 180, Height: 90 },
                Tone: kind === 'sticky' ? 'warning' : 'info',
                ...(pageId ? { PageID: pageId } : {}),
                ...(layerId ? { LayerID: layerId } : {}),
            },
        };
        this.emitControlledOperations([op], `add-annotation-${kind}`);
        if (this.IsDrawerOrCompact) {
            this.CloseOverlay();
        }
    }

    public OnAddPage(): void {
        if (this.IsMutationBlocked || !this._document) return;
        const nextOrder = this.Pages.length;
        const op: DiagramOperation = {
            Type: 'add_page',
            Page: { Name: `Page ${nextOrder + 1}`, Order: nextOrder },
        };
        this.emitControlledOperations([op], 'add-page');
    }

    public OnSelectPage(pageId: string): void {
        if (!pageId || DiagramIdsEqual(pageId, this.EffectiveActivePageID)) return;
        this.cancelInFlightLayout();
        this._activePageID = pageId;
        this.controller?.SetActivePage(pageId);
        const emptySelection: DiagramSelection = { NodeIDs: [], EdgeIDs: [], GroupIDs: [], AnnotationIDs: [] };
        if (this.controller) {
            this.controller.Select(emptySelection);
        } else {
            this.Selection = emptySelection;
            this.SelectionChanged.emit(emptySelection);
        }
        this.ActivePageChanged.emit(pageId);
        this.emitPresenceActivity();
        this.cdr.markForCheck();
    }

    public OnToggleLayerVisible(layer: DiagramLayer): void {
        if (this.IsMutationBlocked) return;
        this.emitControlledOperations(
            [{ Type: 'upsert_layer', Layer: { ...layer, Visible: !layer.Visible } }],
            'toggle-layer-visible',
        );
    }

    public OnToggleLayerLocked(layer: DiagramLayer): void {
        if (this.IsMutationBlocked) return;
        this.emitControlledOperations(
            [{ Type: 'upsert_layer', Layer: { ...layer, Locked: !layer.Locked } }],
            'toggle-layer-locked',
        );
    }

    public OnAddLayer(): void {
        if (this.IsMutationBlocked || !this.EffectiveActivePageID) return;
        const order = this.ActivePageLayers.length;
        this.emitControlledOperations(
            [
                {
                    Type: 'upsert_layer',
                    Layer: {
                        PageID: this.EffectiveActivePageID,
                        Name: `Layer ${order + 1}`,
                        Order: order,
                        Visible: true,
                        Locked: false,
                    },
                },
            ],
            'add-layer',
        );
    }

    public async OnAutoLayout(
        direction: DiagramLayoutDirection = 'vertical',
        allowLargeSyncFallback = false,
    ): Promise<void> {
        if (this.IsMutationBlocked || !this._document) return;
        this.cancelInFlightLayout();
        this.lastLayoutDirection = direction;
        this.LayoutError = null;
        this.PendingLargeSyncFallback = false;

        const baseDoc = this._document;
        const expectedDocRev = ComputeDiagramRevision(baseDoc);
        const pageId = this.EffectiveActivePageID || undefined;
        const revision = ++this.layoutJobRevision;
        const abortController = new AbortController();
        this.activeLayoutAbort = abortController;
        this.IsLayoutRunning = true;
        this.cdr.markForCheck();

        try {
            const request = BuildDiagramLayoutJobRequest(baseDoc, {
                JobID: `studio-layout-${revision}`,
                Revision: revision,
                Kind: 'layout',
                PageID: pageId,
                Direction: direction,
            });
            const client = this.ensureWorkerClient();
            const result = await client.RunJob(request, {
                Signal: abortController.signal,
                AllowLargeSyncFallback: allowLargeSyncFallback,
            });

            if (
                this.destroyed ||
                revision !== this.layoutJobRevision ||
                !this._document ||
                ComputeDiagramRevision(this._document) !== expectedDocRev ||
                (pageId && !DiagramIdsEqual(this.EffectiveActivePageID, pageId))
            ) {
                return;
            }

            const appliedDoc = ApplyDiagramLayoutJobResult(this._document, result, {
                ExpectedRevision: revision,
                ExpectedDocumentRevision: expectedDocRev,
            });
            const groupPositions: Record<string, DiagramPoint> = {};
            for (const [gid, rect] of Object.entries(result.GroupBounds)) {
                groupPositions[gid] = { X: Math.round(rect.X), Y: Math.round(rect.Y) };
            }
            const layoutOp: DiagramOperation = {
                Type: 'move_elements',
                NodePositions: result.NodePositions,
                ...(Object.keys(groupPositions).length > 0 ? { GroupPositions: groupPositions } : {}),
            };
            this.OperationsRequested.emit({
                Operations: [layoutOp],
                ProposedDocument: appliedDoc,
                ExpectedRevision: expectedDocRev,
                Reason: 'auto-layout',
                ViewMode: this._viewMode,
            });
        } catch (err) {
            if (err instanceof DiagramLayoutJobCancelledError || err instanceof DiagramLayoutJobStaleError) {
                return;
            }
            if (err instanceof DiagramLayoutFallbackRequiredError) {
                this.PendingLargeSyncFallback = true;
                this.LayoutError = err.message;
            } else {
                this.LayoutError = err instanceof Error ? err.message : 'Auto-layout failed.';
            }
        } finally {
            if (this.activeLayoutAbort === abortController) {
                this.activeLayoutAbort = null;
            }
            if (revision === this.layoutJobRevision) {
                this.IsLayoutRunning = false;
            }
            if (!this.destroyed) {
                this.cdr.markForCheck();
            }
        }
    }

    public OnConfirmLargeSyncLayout(): void {
        void this.OnAutoLayout(this.lastLayoutDirection, true);
    }

    public OnZoomIn(): void {
        this.controller?.ZoomIn();
        this.syncZoomPercent();
    }

    public OnZoomOut(): void {
        this.controller?.ZoomOut();
        this.syncZoomPercent();
    }

    public OnFitToView(): void {
        this.controller?.FitToView(true);
        this.syncZoomPercent();
    }

    public OnSetViewMode(mode: DiagramStudioViewMode): void {
        this._viewMode = mode;
        if (this.IsMutationBlocked) this.cancelInFlightLayout();
        this.reconcileGridOverrideForModeChange();
        this.controller?.UpdateOptions({
            ReadOnly: this.EffectiveCanvasReadOnly,
            ...(this.localShowGridOverride === null ? { ShowGrid: undefined } : {}),
        });
        this.ViewModeChanged.emit(mode);
        if (mode === 'suggest') {
            this.SelectRailTab('review');
        }
        this.cdr.markForCheck();
    }

    public OnExport(format: DiagramStudioExportEvent['Format']): void {
        this.ExportRequested.emit({ Format: format, PageID: this.EffectiveActivePageID || undefined });
        this.CloseOverlay();
    }

    public OnImportClick(): void {
        if (this._readOnly || this.IsMutationBlocked) return;
        this.ImportRequested.emit();
        this.CloseOverlay();
    }

    public OnCommentClick(): void {
        const pageId = this.EffectiveActivePageID || 'page-1';
        this.SelectRailTab('review');
        if (this.Selection.NodeIDs[0]) {
            const node = this._document?.Nodes.find((n) => DiagramIdsEqual(n.ID, this.Selection.NodeIDs[0]));
            this.CommentRequested.emit({
                PageID: pageId,
                ElementKind: 'node',
                ElementID: node?.ID ?? this.Selection.NodeIDs[0],
                AnchorLabel: node?.Label ?? this.Selection.NodeIDs[0],
            });
            return;
        }
        if (this.Selection.EdgeIDs[0]) {
            const edge = this._document?.Edges.find((e) => DiagramIdsEqual(e.ID, this.Selection.EdgeIDs[0]));
            this.CommentRequested.emit({
                PageID: pageId,
                ElementKind: 'edge',
                ElementID: edge?.ID ?? this.Selection.EdgeIDs[0],
                AnchorLabel: edge?.Label || edge?.ID || 'Connector',
            });
            return;
        }
        if (this.Selection.GroupIDs[0]) {
            const group = this._document?.Groups.find((g) => DiagramIdsEqual(g.ID, this.Selection.GroupIDs[0]));
            this.CommentRequested.emit({
                PageID: pageId,
                ElementKind: 'group',
                ElementID: group?.ID ?? this.Selection.GroupIDs[0],
                AnchorLabel: group?.Label || group?.ID || 'Group',
            });
            return;
        }
        if (this.Selection.AnnotationIDs?.[0]) {
            const ann = this._document?.Annotations?.find((a) => DiagramIdsEqual(a.ID, this.Selection.AnnotationIDs![0]));
            this.CommentRequested.emit({
                PageID: pageId,
                ElementKind: 'annotation',
                ElementID: ann?.ID ?? this.Selection.AnnotationIDs[0],
                AnchorLabel: ann?.Text || ann?.ID || 'Annotation',
            });
            return;
        }
        const point = this.resolveCanvasCommentPoint();
        this.CommentRequested.emit({
            PageID: pageId,
            ElementKind: 'canvas',
            Point: point,
            AnchorLabel: this.Pages.find((p) => DiagramIdsEqual(p.ID, pageId))?.Name ?? 'Canvas',
        });
    }

    public OnReviewDecision(suggestionId: string, decision: 'accept' | 'reject'): void {
        if (this._readOnly) return;
        this.ReviewRequested.emit({ SuggestionID: suggestionId, Decision: decision });
    }

    public OnInspectorOperations(ops: readonly DiagramOperation[]): void {
        this.emitControlledOperations(ops, 'inspector-edit');
    }

    public OnAppearanceChange(appearance: 'system' | 'light' | 'dark'): void {
        this._appearance = appearance;
        this.recomputeTheme();
        this.AppearanceChanged.emit(appearance);
        this.cdr.markForCheck();
    }

    public OnSelectOutlineRow(row: DiagramStudioOutlineRow): void {
        if (row.Kind === 'node') {
            this.controller?.Select({ NodeIDs: [row.ID], EdgeIDs: [], GroupIDs: [], AnnotationIDs: [] });
            this.controller?.CenterOnNode(row.ID);
        } else if (row.Kind === 'edge') {
            this.controller?.Select({ NodeIDs: [], EdgeIDs: [row.ID], GroupIDs: [], AnnotationIDs: [] });
        } else if (row.Kind === 'group') {
            this.controller?.Select({ NodeIDs: [], EdgeIDs: [], GroupIDs: [row.ID], AnnotationIDs: [] });
        } else {
            this.controller?.Select({ NodeIDs: [], EdgeIDs: [], GroupIDs: [], AnnotationIDs: [row.ID] });
        }
        this.Selection = this.controller?.Selection ?? this.Selection;
        this.SelectionChanged.emit(this.Selection);
        this.cdr.markForCheck();
    }

    @HostListener('keydown', ['$event'])
    public OnHostKeyDown(event: KeyboardEvent): void {
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
            return;
        }
        const meta = event.metaKey || event.ctrlKey;
        const lower = event.key.toLowerCase();
        // Route undo/redo before defaultPrevented because canvas InteractionManager calls preventDefault() on Ctrl/Cmd+Z and Ctrl+Y (F-3).
        if (meta && !event.altKey && (lower === 'z' || (lower === 'y' && !event.shiftKey))) {
            if (!this.IsMutationBlocked && this._viewMode === 'edit') {
                event.preventDefault();
                if (lower === 'y' || event.shiftKey) {
                    this.RedoRequested.emit();
                } else {
                    this.UndoRequested.emit();
                }
            }
            return;
        }
        if (event.defaultPrevented) {
            return;
        }
        if (event.key === 'Escape') {
            if (this.ActiveOverlay !== 'none') {
                event.preventDefault();
                this.CloseOverlay();
            } else if (
                this.Selection.NodeIDs.length > 0 ||
                this.Selection.EdgeIDs.length > 0 ||
                this.Selection.GroupIDs.length > 0 ||
                (this.Selection.AnnotationIDs?.length ?? 0) > 0
            ) {
                event.preventDefault();
                const emptySelection: DiagramSelection = { NodeIDs: [], EdgeIDs: [], GroupIDs: [], AnnotationIDs: [] };
                if (this.controller) {
                    this.controller.Select(emptySelection);
                } else {
                    this.Selection = emptySelection;
                    this.SelectionChanged.emit(emptySelection);
                    this.cdr.markForCheck();
                }
            }
            return;
        }
        if (meta && event.key === '0') {
            event.preventDefault();
            this.OnFitToView();
            return;
        }
        if (
            !this.IsMutationBlocked &&
            (event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowRight')
        ) {
            // Canvas InteractionManager owns arrow nudges when focus is inside the canvas host (F-11).
            if (target && this.CanvasHostRef?.nativeElement.contains(target)) {
                return;
            }
            if (this.Selection.NodeIDs.length > 0 && this._document) {
                event.preventDefault();
                const delta = event.shiftKey ? KEYBOARD_NUDGE_LARGE_PX : KEYBOARD_NUDGE_PX;
                const dx = event.key === 'ArrowLeft' ? -delta : event.key === 'ArrowRight' ? delta : 0;
                const dy = event.key === 'ArrowUp' ? -delta : event.key === 'ArrowDown' ? delta : 0;
                const positions: Record<string, DiagramPoint> = {};
                for (const id of this.Selection.NodeIDs) {
                    const node = this._document.Nodes.find((n) => DiagramIdsEqual(n.ID, id));
                    if (node && !node.Locked) {
                        positions[node.ID] = { X: node.Position.X + dx, Y: node.Position.Y + dy };
                    }
                }
                if (Object.keys(positions).length > 0) {
                    this.emitControlledOperations([{ Type: 'move_elements', NodePositions: positions }], 'keyboard-nudge');
                }
            }
        }
    }

    private mountController(): void {
        if (this.destroyed || !this._document || !this.CanvasHostRef?.nativeElement) return;
        this.destroyController();

        const hostEl = this.CanvasHostRef.nativeElement;
        const controller = new MJDiagramCanvasController(hostEl, {
            Document: this.buildLayerFilteredDocument(this._document),
            ActivePageID: this.EffectiveActivePageID || undefined,
            Controlled: true,
            ReadOnly: this.EffectiveCanvasReadOnly,
            ShowToolbar: false,
            ShowPalette: false,
            ShowMinimap: this.ShowMinimap,
            ...(this.localShowGridOverride !== null ? { ShowGrid: this.localShowGridOverride } : {}),
            ShowStatusBar: false,
            ShowPageTabs: false,
            AutoFitOnMount: true,
            AriaLabel: this._document.Title || 'MJ Diagram Studio Canvas',
            Stencils: this._stencils,
            RenderCardSlot: (slotContainer, ctx) => this.renderSafeCardSlot(slotContainer, ctx),
        });

        let groupMoveSuppressNodes = false;
        controller.On('BeforeGroupMove', (args) => {
            if (!this._document || this.IsMutationBlocked) { args.Cancel = true; return; }
            groupMoveSuppressNodes = true;
            const groupPositions: Record<string, DiagramPoint> = {};
            for (const m of args.GroupMoves) groupPositions[m.GroupID] = { ...m.To };
            const nodePositions: Record<string, DiagramPoint> = {};
            for (const m of args.MemberMoves) nodePositions[m.NodeID] = { ...m.To };
            this.emitControlledOperations(
                [{ Type: 'move_elements', GroupPositions: groupPositions, ...(Object.keys(nodePositions).length > 0 ? { NodePositions: nodePositions } : {}) }],
                'move-group',
            );
            queueMicrotask(() => { groupMoveSuppressNodes = false; });
        });

        controller.On('BeforeNodeMove', (args) => {
            if (groupMoveSuppressNodes) return;
            if (!this._document || this.IsMutationBlocked) { args.Cancel = true; return; }
            // Mixed node+annotation drags/nudges follow synchronously with OperationsRequested('move-elements') (F-7).
            if (!this.inAlignOrDistribute && this.hasUnlockedSelectedAnnotation()) return;
            const nodePositions: Record<string, DiagramPoint> = {};
            for (const m of args.Moves) nodePositions[m.NodeID] = { ...m.To };
            if (Object.keys(nodePositions).length > 0) {
                this.emitControlledOperations([{ Type: 'move_elements', NodePositions: nodePositions }], 'move-nodes');
            }
        });

        controller.On('BeforeDocumentMutation', (args) => {
            if (args.Reason !== 'paste') return;
            if (!this._document || this.IsMutationBlocked) { args.Cancel = true; return; }
            const pasteOps = this.buildPasteOperations(this._document, args.ProposedDocument);
            if (pasteOps.length === 0) return;
            this.cancelInFlightLayout();
            this.OperationsRequested.emit({
                Operations: pasteOps,
                ProposedDocument: args.ProposedDocument,
                ExpectedRevision: ComputeDiagramRevision(this._document),
                Reason: 'paste',
                ViewMode: this._viewMode,
            });
        });

        controller.On('BeforeEdgeCreate', (args) => {
            if (!this._document || this.IsMutationBlocked) { args.Cancel = true; return; }
            this.emitControlledOperations([{ Type: 'add_edge', Edge: args.Edge }], 'add-edge');
        });

        controller.On('BeforeNodeAdd', (args) => {
            if (!this._document || this.IsMutationBlocked) { args.Cancel = true; return; }
            this.emitControlledOperations([{ Type: 'add_node', Node: args.Node }], 'add-node');
        });

        controller.On('BeforeGroupAdd', (args) => {
            if (!this._document || this.IsMutationBlocked) { args.Cancel = true; return; }
            this.emitControlledOperations([{ Type: 'add_group', Group: args.Group }], 'add-group');
        });

        controller.On('BeforeDelete', (args) => {
            if (!this._document || this.IsMutationBlocked) { args.Cancel = true; return; }
            const ops: DiagramOperation[] = [];
            for (const id of args.Selection.EdgeIDs) ops.push({ Type: 'delete_edge', EdgeID: id });
            for (const id of args.Selection.NodeIDs) ops.push({ Type: 'delete_node', NodeID: id, CascadeEdges: true });
            for (const id of args.Selection.GroupIDs) ops.push({ Type: 'delete_group', GroupID: id, Mode: 'ungroup' });
            for (const id of args.Selection.AnnotationIDs ?? []) ops.push({ Type: 'delete_annotation', AnnotationID: id });
            if (ops.length > 0) this.emitControlledOperations(ops, 'delete');
        });

        controller.On('OperationsRequested', (args) => {
            if (!this._document || this.IsMutationBlocked) return;
            this.cancelInFlightLayout();
            this.OperationsRequested.emit({
                Operations: args.Operations,
                ProposedDocument: args.ProposedDocument,
                ExpectedRevision: ComputeDiagramRevision(this._document),
                Reason: args.Reason,
                ViewMode: this._viewMode,
            });
        });

        controller.On('AfterSelectionChange', (args) => {
            this.Selection = args.Selection;
            this.SelectionChanged.emit(args.Selection);
            this.emitPresenceActivity();
            this.cdr.markForCheck();
        });

        controller.On('ViewportChanged', () => {
            this.syncZoomPercent();
            this.emitViewportState();
        });

        controller.On('PageChanged', (args) => {
            this.cancelInFlightLayout();
            this._activePageID = args.PageID;
            this.ActivePageChanged.emit(args.PageID);
            this.emitPresenceActivity();
            this.cdr.markForCheck();
        });

        controller.On('DocumentChanged', (args) => {
            this.DocumentChanged.emit(args.Document);
        });

        controller.On('ElementActivated', (args) => {
            this.ElementActivated.emit({ Kind: args.Kind, ElementID: args.ElementID });
            if (args.Kind === 'node' && this._document) {
                const node = this._document.Nodes.find((n) => DiagramIdsEqual(n.ID, args.ElementID));
                if (node?.Kind === 'page-reference' && node.TargetPageID) {
                    this.OnSelectPage(node.TargetPageID);
                    this.NavigationRequested.emit({ Kind: 'page', PageID: node.TargetPageID });
                }
            }
        });

        hostEl.addEventListener('pointermove', this.onStagePointerMoveBound);
        this.stagePointerTarget = hostEl;
        this.controller = controller;
        this.syncZoomPercent();
        this.emitViewportState();
    }

    private destroyController(): void {
        if (this.stagePointerTarget) {
            this.stagePointerTarget.removeEventListener('pointermove', this.onStagePointerMoveBound);
            this.stagePointerTarget = null;
        }
        if (this.controller) {
            this.controller.Destroy();
            this.controller = null;
        }
    }

    private renderSafeCardSlot(slotContainer: HTMLElement, context: DiagramCardSlotContext): void {
        slotContainer.textContent = '';
        const dto = this._cardDisplays[context.OwnerID];
        const doc = slotContainer.ownerDocument;
        const wrapper = doc.createElement('div');
        wrapper.className = 'mj-studio-card-slot';
        wrapper.setAttribute('data-card-status', dto?.Status ?? 'restricted');

        if (!dto || dto.Status === 'restricted') {
            const label = doc.createElement('span');
            label.className = 'mj-studio-card-slot__restricted';
            label.textContent = RESTRICTED_CARD_PLACEHOLDER_LABEL;
            wrapper.appendChild(label);
            slotContainer.appendChild(wrapper);
            return;
        }

        const titleEl = doc.createElement('div');
        titleEl.className = 'mj-studio-card-slot__title';
        titleEl.textContent = dto.Title;
        wrapper.appendChild(titleEl);

        if (dto.PrimaryValue) {
            const valueEl = doc.createElement('div');
            valueEl.className = 'mj-studio-card-slot__value';
            valueEl.textContent = dto.PrimaryValue;
            wrapper.appendChild(valueEl);
        }

        if (dto.Subtitle) {
            const subEl = doc.createElement('div');
            subEl.className = 'mj-studio-card-slot__sub';
            subEl.textContent = dto.Subtitle;
            wrapper.appendChild(subEl);
        }

        if (dto.Rows && dto.Rows.length > 0) {
            wrapper.appendChild(this.buildSafeCardTableElement(doc, dto));
        }

        if (dto.TargetArtifactID || dto.TargetEntityName) {
            const btn = doc.createElement('button');
            btn.type = 'button';
            btn.className = 'mj-studio-card-slot__link';
            btn.textContent = dto.ActionLabel || 'Open';
            btn.addEventListener('click', (evt) => {
                evt.stopPropagation();
                if (dto.TargetArtifactID) {
                    this.NavigationRequested.emit({ Kind: 'artifact', ArtifactID: dto.TargetArtifactID });
                } else if (dto.TargetEntityName) {
                    this.NavigationRequested.emit({
                        Kind: 'entity',
                        EntityName: dto.TargetEntityName,
                        RecordID: dto.TargetRecordID,
                    });
                }
            });
            wrapper.appendChild(btn);
        }

        slotContainer.appendChild(wrapper);
    }

    private buildSafeCardTableElement(doc: Document, dto: DiagramStudioCardDisplay): HTMLElement {
        const wrap = doc.createElement('div');
        wrap.className = 'mj-studio-card-slot__table-wrap';
        const table = doc.createElement('table');
        table.className = 'mj-studio-card-slot__table';
        table.setAttribute('data-testid', 'studio-card-table');
        table.setAttribute('aria-label', `${dto.Title || 'Card'} rows`);

        if (dto.Columns && dto.Columns.length > 0) {
            const thead = doc.createElement('thead');
            const headerRow = doc.createElement('tr');
            for (const col of dto.Columns) {
                const th = doc.createElement('th');
                th.scope = 'col';
                th.textContent = col;
                headerRow.appendChild(th);
            }
            thead.appendChild(headerRow);
            table.appendChild(thead);
        }

        const tbody = doc.createElement('tbody');
        for (const row of dto.Rows ?? []) {
            const tr = doc.createElement('tr');
            for (const cell of row) {
                const td = doc.createElement('td');
                td.textContent = cell;
                tr.appendChild(td);
            }
            tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        wrap.appendChild(table);
        return wrap;
    }

    private hasUnlockedSelectedAnnotation(): boolean {
        const doc = this._document;
        if (!doc) return false;
        const selectedIds = this.controller?.Selection.AnnotationIDs ?? this.Selection.AnnotationIDs ?? [];
        if (selectedIds.length === 0) return false;
        const pageId = this.EffectiveActivePageID;
        const lockedLayers = new DiagramIdSet(
            (doc.Layers ?? []).filter((l) => (!pageId || DiagramIdsEqual(l.PageID, pageId)) && l.Locked).map((l) => l.ID),
        );
        const selSet = new DiagramIdSet(selectedIds);
        return (doc.Annotations ?? []).some(
            (ann) => selSet.Has(ann.ID) && !ann.Locked && !lockedLayers.Has(ann.LayerID),
        );
    }

    private buildPasteOperations(before: DiagramDocument, after: DiagramDocument): DiagramOperation[] {
        const ops: DiagramOperation[] = [];
        const beforeGroups = new DiagramIdSet(before.Groups.map((g) => g.ID));
        const beforeNodes = new DiagramIdSet(before.Nodes.map((n) => n.ID));
        const beforeEdges = new DiagramIdSet(before.Edges.map((e) => e.ID));
        const beforeAnns = new DiagramIdSet((before.Annotations ?? []).map((a) => a.ID));
        for (const group of after.Groups) {
            if (!beforeGroups.Has(group.ID)) ops.push({ Type: 'add_group', Group: CloneDiagramValue(group) });
        }
        for (const node of after.Nodes) {
            if (!beforeNodes.Has(node.ID)) ops.push({ Type: 'add_node', Node: CloneDiagramValue(node) });
        }
        for (const edge of after.Edges) {
            if (!beforeEdges.Has(edge.ID)) ops.push({ Type: 'add_edge', Edge: CloneDiagramValue(edge) });
        }
        for (const ann of after.Annotations ?? []) {
            if (!beforeAnns.Has(ann.ID)) ops.push({ Type: 'add_annotation', Annotation: CloneDiagramValue(ann) });
        }
        return ops;
    }

    private buildDuplicateSelectionOperations(doc: DiagramDocument, sel: DiagramSelection): DiagramOperation[] {
        const ops: DiagramOperation[] = [];
        const pageId = this.EffectiveActivePageID;
        const editableLayer = this.ActivePageLayers.find((l) => !l.Locked && l.Visible)?.ID ?? this.ActivePageLayers[0]?.ID;
        const selGroupIds = new DiagramIdSet(sel.GroupIDs);
        const selNodeIds = new DiagramIdSet(sel.NodeIDs);
        const selAnnIds = new DiagramIdSet(sel.AnnotationIDs ?? []);

        const groupIdMap = new Map<string, string>();
        for (const g of doc.Groups) {
            if (selGroupIds.Has(g.ID)) groupIdMap.set(g.ID, CreateDiagramId('group'));
        }
        for (const g of doc.Groups) {
            const nextId = groupIdMap.get(g.ID);
            if (!nextId) continue;
            const cloned: DiagramGroup = {
                ...CloneDiagramValue(g),
                ID: nextId,
                Position: { X: g.Position.X + DUPLICATE_OFFSET_PX, Y: g.Position.Y + DUPLICATE_OFFSET_PX },
                ParentGroupID: g.ParentGroupID ? (groupIdMap.get(g.ParentGroupID) ?? null) : null,
                ...(pageId ? { PageID: pageId } : {}),
                ...(editableLayer ? { LayerID: editableLayer } : {}),
            };
            ops.push({ Type: 'add_group', Group: cloned });
        }

        const nodeIdMap = new Map<string, string>();
        const portIdMap = new Map<string, string>();
        for (const n of doc.Nodes) {
            if (!selNodeIds.Has(n.ID)) continue;
            const nextNodeId = CreateDiagramId('node');
            nodeIdMap.set(n.ID, nextNodeId);
            const clonedPorts = (n.Ports ?? []).map((p) => {
                const nextPortId = CreateDiagramId('port');
                portIdMap.set(`${n.ID}::${p.ID}`, nextPortId);
                return { ...p, ID: nextPortId };
            });
            const cloned: DiagramNode = {
                ...CloneDiagramValue(n),
                ID: nextNodeId,
                Position: { X: n.Position.X + DUPLICATE_OFFSET_PX, Y: n.Position.Y + DUPLICATE_OFFSET_PX },
                Ports: clonedPorts,
                GroupID: n.GroupID ? (groupIdMap.get(n.GroupID) ?? null) : null,
                ...(pageId ? { PageID: pageId } : {}),
                ...(editableLayer ? { LayerID: editableLayer } : {}),
            };
            ops.push({ Type: 'add_node', Node: cloned });
        }

        for (const e of doc.Edges) {
            const src = nodeIdMap.get(e.SourceNodeID);
            const tgt = nodeIdMap.get(e.TargetNodeID);
            if (!src || !tgt) continue;
            const cloned: DiagramEdge = {
                ...CloneDiagramValue(e),
                ID: CreateDiagramId('edge'),
                SourceNodeID: src,
                TargetNodeID: tgt,
                ...(e.SourcePortID ? { SourcePortID: portIdMap.get(`${e.SourceNodeID}::${e.SourcePortID}`) } : {}),
                ...(e.TargetPortID ? { TargetPortID: portIdMap.get(`${e.TargetNodeID}::${e.TargetPortID}`) } : {}),
                ...(e.Waypoints ? { Waypoints: e.Waypoints.map((pt) => ({ X: pt.X + DUPLICATE_OFFSET_PX, Y: pt.Y + DUPLICATE_OFFSET_PX })) } : {}),
                ...(pageId ? { PageID: pageId } : {}),
                ...(editableLayer ? { LayerID: editableLayer } : {}),
            };
            ops.push({ Type: 'add_edge', Edge: cloned });
        }

        for (const a of doc.Annotations ?? []) {
            if (!selAnnIds.Has(a.ID)) continue;
            const cloned = CloneDiagramValue(a);
            cloned.ID = CreateDiagramId('note');
            cloned.Position = { X: a.Position.X + DUPLICATE_OFFSET_PX, Y: a.Position.Y + DUPLICATE_OFFSET_PX };
            if (pageId) cloned.PageID = pageId;
            if (editableLayer) cloned.LayerID = editableLayer;
            delete cloned.Anchor;
            ops.push({ Type: 'add_annotation', Annotation: cloned });
        }
        return ops;
    }

    private emitControlledOperations(operations: readonly DiagramOperation[], reason: string): void {
        if (!this._document || this.IsMutationBlocked) return;
        this.cancelInFlightLayout();
        const expectedRevision = ComputeDiagramRevision(this._document);
        const candidate = ComputeDiagramOperationCandidate(this._document, operations, {
            ExpectedRevision: expectedRevision,
            CanEdit: true,
        });
        this.OperationsRequested.emit({
            Operations: operations,
            ProposedDocument: candidate.Success ? candidate.Document : undefined,
            ExpectedRevision: expectedRevision,
            Reason: reason,
            ViewMode: this._viewMode,
        });
    }

    private ensureWorkerClient(): DiagramLayoutWorkerClient {
        if (!this.workerClient || this.workerClient.IsDisposed) {
            this.workerClient = new DiagramLayoutWorkerClient(
                this._layoutWorkerFactory !== undefined ? { WorkerFactory: this._layoutWorkerFactory } : {},
            );
        }
        return this.workerClient;
    }

    private cancelInFlightLayout(): void {
        this.layoutJobRevision++;
        if (this.activeLayoutAbort) {
            this.activeLayoutAbort.abort();
            this.activeLayoutAbort = null;
        }
        this.workerClient?.CancelAll();
        this.IsLayoutRunning = false;
    }

    private observeDocumentTheme(): void {
        const docEl = this.hostRef.nativeElement.ownerDocument?.documentElement;
        if (!docEl || typeof MutationObserver === 'undefined') return;
        this.themeObserver = new MutationObserver(() => {
            this.recomputeTheme();
            this.cdr.markForCheck();
        });
        this.themeObserver.observe(docEl, { attributes: true, attributeFilter: ['data-theme'] });
    }

    private handleStagePointerMove(event: PointerEvent): void {
        if (this.destroyed || !this.controller || !this.CanvasHostRef?.nativeElement) return;
        const rect = this.CanvasHostRef.nativeElement.getBoundingClientRect();
        const screenPt = { X: event.clientX - rect.left, Y: event.clientY - rect.top };
        const canvasPt = ScreenToCanvasPoint(screenPt, this.controller.Viewport);
        if (!Number.isFinite(canvasPt.X) || !Number.isFinite(canvasPt.Y)) return;
        this.lastCanvasPoint = canvasPt;
        const dragPreview =
            event.buttons === 1 && this.Selection.NodeIDs.length > 0 && this._document
                ? this.Selection.NodeIDs.map((id) => this.controller!.Document.Nodes.find((n) => DiagramIdsEqual(n.ID, id)))
                      .filter((n): n is NonNullable<typeof n> => Boolean(n))
                      .map((n) => ({ ID: n.ID, Position: { X: n.Position.X, Y: n.Position.Y } }))
                : undefined;
        this.emitPresenceActivity(canvasPt, dragPreview);
    }

    private emitPresenceActivity(
        cursor?: DiagramPoint,
        dragPreview?: ReadonlyArray<{ ID: string; Position: DiagramPoint }>,
    ): void {
        const pageId = this.EffectiveActivePageID;
        if (!pageId) return;
        const selectedIds = [
            ...this.Selection.NodeIDs,
            ...this.Selection.EdgeIDs,
            ...this.Selection.GroupIDs,
            ...(this.Selection.AnnotationIDs ?? []),
        ];
        this.PresenceActivity.emit({
            PageID: pageId,
            SelectedIDs: selectedIds,
            ...(cursor ? { Cursor: cursor } : {}),
            ...(dragPreview && dragPreview.length > 0 ? { DragPreview: dragPreview } : {}),
        });
    }

    private emitViewportState(): void {
        const vp = this.controller?.Viewport ?? { X: 0, Y: 0, Scale: 1 };
        const el = this.CanvasHostRef?.nativeElement;
        const rect = el?.getBoundingClientRect?.();
        const width = Math.max(1, Math.round(rect?.width || el?.clientWidth || this.ContainerWidthPx));
        const height = Math.max(1, Math.round(rect?.height || el?.clientHeight || 600));
        this.ViewportChanged.emit({ Viewport: vp, ViewportSize: { Width: width, Height: height } });
    }

    private resolveCanvasCommentPoint(): DiagramPoint {
        if (this.lastCanvasPoint) {
            return { X: Math.round(this.lastCanvasPoint.X), Y: Math.round(this.lastCanvasPoint.Y) };
        }
        const vp = this.controller?.Viewport ?? { X: 0, Y: 0, Scale: 1 };
        const el = this.CanvasHostRef?.nativeElement;
        const width = el?.clientWidth || this.ContainerWidthPx || 800;
        const height = el?.clientHeight || 600;
        const center = ScreenToCanvasPoint({ X: width / 2, Y: height / 2 }, vp);
        return { X: Math.round(center.X), Y: Math.round(center.Y) };
    }

    private findElementBounds(
        doc: DiagramDocument,
        pageId: string,
        elementId: string,
    ): { X: number; Y: number; Width: number; Height: number } | null {
        const node = doc.Nodes.find((n) => DiagramIdsEqual(n.ID, elementId) && (!pageId || !n.PageID || DiagramIdsEqual(n.PageID, pageId)));
        if (node) return { X: node.Position.X, Y: node.Position.Y, Width: node.Size.Width, Height: node.Size.Height };
        const group = doc.Groups.find((g) => DiagramIdsEqual(g.ID, elementId) && (!pageId || !g.PageID || DiagramIdsEqual(g.PageID, pageId)));
        if (group) return { X: group.Position.X, Y: group.Position.Y, Width: group.Size.Width, Height: group.Size.Height };
        const ann = (doc.Annotations ?? []).find((a) => DiagramIdsEqual(a.ID, elementId) && (!pageId || !a.PageID || DiagramIdsEqual(a.PageID, pageId)));
        if (ann) return { X: ann.Position.X, Y: ann.Position.Y, Width: ann.Size.Width, Height: ann.Size.Height };
        return null;
    }

    private observeContainerWidth(): void {
        const el = this.hostRef.nativeElement;
        const initialWidth = el.getBoundingClientRect?.().width || el.clientWidth;
        if (initialWidth > 0) {
            this.ApplyContainerWidth(initialWidth);
        }
        if (typeof ResizeObserver !== 'undefined') {
            this.resizeObserver = new ResizeObserver((entries) => {
                const width = entries[0]?.contentRect?.width;
                if (width && width > 0) {
                    this.ApplyContainerWidth(width);
                }
            });
            this.resizeObserver.observe(el);
        }
    }

    private classifyBreakpoint(widthPx: number): DiagramStudioBreakpoint {
        if (widthPx <= BREAKPOINT_COMPACT_MAX_PX) return 'compact';
        if (widthPx <= BREAKPOINT_DRAWER_MAX_PX) return 'drawer';
        if (widthPx <= BREAKPOINT_MEDIUM_MAX_PX) return 'medium';
        return 'wide';
    }

    private reconcileActivePage(): void {
        const pages = this._document?.Pages ?? [];
        if (pages.length === 0) {
            this._activePageID = null;
            return;
        }
        if (!this._activePageID || !pages.some((p) => DiagramIdsEqual(p.ID, this._activePageID!))) {
            this._activePageID = pages[0].ID;
        }
    }

    private recomputeTheme(): void {
        const systemAppearance = this.detectSystemAppearance();
        this.ResolvedTheme = ResolveDiagramExportTheme({
            Appearance: this._appearance,
            SystemAppearance: systemAppearance,
            ThemeBinding: this._document?.Theme,
            BrandTheme: this._brandTheme ?? undefined,
            EnforceContrast: true,
        });
    }

    private detectSystemAppearance(): 'light' | 'dark' {
        const docEl = this.hostRef.nativeElement.ownerDocument?.documentElement;
        if (docEl?.getAttribute('data-theme') === 'dark') {
            return 'dark';
        }
        return 'light';
    }

    private syncZoomPercent(): void {
        const scale = this.controller?.Viewport.Scale ?? 1;
        this.ZoomPercent = Math.round(scale * 100);
        this.cdr.markForCheck();
    }

    public TogglePickerSchema(group: DiagramStudioSchemaGroup): void {
        const addable = group.Entities.filter((e) => !this.IsEntityOnPage(e.EntityID));
        if (addable.length === 0) return;
        const allSelected = addable.every((e) => this.IsEntitySelectedInPicker(e.EntityID));
        if (allSelected) {
            this.SelectedPickerEntityIDs = this.SelectedPickerEntityIDs.filter(
                (id) => !addable.some((e) => DiagramIdsEqual(e.EntityID, id)),
            );
        } else {
            const next = [...this.SelectedPickerEntityIDs];
            for (const e of addable) {
                if (!next.some((id) => DiagramIdsEqual(id, e.EntityID))) next.push(e.EntityID);
            }
            this.SelectedPickerEntityIDs = next;
        }
        this.cdr.markForCheck();
    }

    public ConfirmAddSelectedEntities(): void {
        const ids = this.SelectedPickerEntityIDs.filter((id) => !this.IsEntityOnPage(id));
        if (ids.length === 0) return;
        const pageId = this.EffectiveActivePageID || 'page_erd_1';

        const before = new BeforeAddSchemaEntitiesEventArgs(pageId, ids);
        this.BeforeAddSchemaEntities.emit(before);
        if (before.Cancel) return;

        this.SelectedPickerEntityIDs = [];
        this.AfterAddSchemaEntities.emit(new AfterAddSchemaEntitiesEventArgs(pageId, ids));
        this.cdr.markForCheck();
    }

    public TriggerSchemaRefresh(): void {
        if (!this._document || !this._schemaDrift || !this._liveSnapshot || this.DriftChangeCount === 0) return;
        const affectedIds = CollectDriftAffectedEntityIds(
            this._schemaDrift,
            this._liveSnapshot.ComparableEntityIDs,
        );
        if (affectedIds.length === 0) return;
        const pageId = this.EffectiveActivePageID || 'page_erd_1';

        const hashes = ComputeErdRefreshHashes(
            this._document,
            pageId,
            this._liveSnapshot,
            affectedIds,
        );
        if (!hashes) return;

        const op: ApplyErdSchemaRefresh = {
            Kind: 'ApplyErdSchemaRefresh',
            BaseRevision: this._baseRevision,
            PageID: pageId,
            EntityIDs: affectedIds,
            ExpectedBaselineHash: hashes.ExpectedBaselineHash,
            ExpectedMetadataHash: hashes.ExpectedMetadataHash,
        };

        const before = new BeforeApplySchemaRefreshEventArgs(op);
        this.BeforeApplySchemaRefresh.emit(before);
        if (before.Cancel) return;

        this.DriftPreviewOpen = false;
        this.OperationsRequested.emit(new DiagramStudioOperationEventArgs(op));
        this.AfterApplySchemaRefresh.emit(new AfterApplySchemaRefreshEventArgs(op));
        this.cdr.markForCheck();
    }

    public OpenLiveBindingPicker(): void {
        if (this._readOnly) return;
        this.LivePickerError = null;
        this.LiveBindingPickerOpen = true;
        this.cdr.markForCheck();
    }

    public CloseLiveBindingPicker(): void {
        this.LiveBindingPickerOpen = false;
        this.LivePickerError = null;
        this.cdr.markForCheck();
    }

    public ConfirmInsertLiveBinding(): void {
        if (this._readOnly || !this._document) return;
        const cleanEntity = this.LivePickerEntityName.trim();
        const cleanTitle = this.LivePickerTitleField.trim();
        if (!cleanEntity || !cleanTitle) {
            this.LivePickerError = 'Entity Name and Title Field are required.';
            this.cdr.markForCheck();
            return;
        }
        const pageId = this.EffectiveActivePageID || 'page_erd_1';
        const unlockedLayer =
            (this._document.Layers ?? []).find((l) => DiagramIdsEqual(l.PageID, pageId) && !l.Locked)?.ID ??
            this._document.Layers?.[0]?.ID ??
            'layer_default';

        if (this.LivePickerMode === 'record') {
            const cleanRecordId = this.LivePickerRecordID.trim();
            if (!cleanRecordId) {
                this.LivePickerError = 'Record ID is required for a Live Entity Card.';
                this.cdr.markForCheck();
                return;
            }
            this.LiveBindingPickerOpen = false;
            this.LivePickerError = null;
            this.OperationsRequested.emit(
                new DiagramStudioOperationEventArgs({
                    Kind: 'InsertLiveEntityRecord',
                    PageID: pageId,
                    LayerID: unlockedLayer,
                    NodeID: CreateDiagramId('live_card'),
                    Position: { X: 160, Y: 160 },
                    Size: { Width: 252, Height: 158 },
                    Label: this.LivePickerLabel.trim() || cleanEntity,
                    Binding: {
                        Kind: 'LiveEntityRecord',
                        EntityName: cleanEntity,
                        RecordID: cleanRecordId,
                        TemplateSpec: {
                            TitleField: cleanTitle,
                            SubtitleField: this.LivePickerSubtitleField.trim() || undefined,
                        },
                        RefreshMode: { Kind: 'on-open' },
                    },
                }),
            );
            this.cdr.markForCheck();
            return;
        }

        const cleanRel = this.LivePickerRelationField.trim();
        if (!cleanRel) {
            this.LivePickerError = 'Parent FK Field is required for a Dynamic Hierarchy Group.';
            this.cdr.markForCheck();
            return;
        }
        this.LiveBindingPickerOpen = false;
        this.LivePickerError = null;
        this.OperationsRequested.emit(
            new DiagramStudioOperationEventArgs({
                Kind: 'InsertDynamicDataGroup',
                PageID: pageId,
                LayerID: unlockedLayer,
                GroupID: CreateDiagramId('live_group'),
                Position: { X: 60, Y: 60 },
                Size: { Width: 880, Height: 540 },
                Label: this.LivePickerLabel.trim() || `${cleanEntity} (Live)`,
                Subtitle: 'Live RunView · RLS + FLS Protected',
                Binding: {
                    Kind: 'DynamicDataGroup',
                    Source: { Kind: 'RunView', EntityName: cleanEntity },
                    RelationRule: { Kind: 'SelfForeignKey', Field: cleanRel },
                    LayoutMode: this.LivePickerLayoutMode,
                    TemplateSpec: {
                        TitleField: cleanTitle,
                        SubtitleField: this.LivePickerSubtitleField.trim() || undefined,
                    },
                    RefreshMode: { Kind: 'on-open' },
                },
            }),
        );
        this.cdr.markForCheck();
    }

    public RequestTogglePin(): void {
        if (!this._inspectedRecord) return;
        this.TogglePinRequested.emit({
            PageID: this._inspectedRecord.PageID ?? this.EffectiveActivePageID ?? 'page_erd_1',
            OwnerID: this._inspectedRecord.OwnerID ?? '',
            BindingKey: this._inspectedRecord.BindingKey,
        });
    }

    public RequestSnapToParent(): void {
        if (!this._inspectedRecord) return;
        this.SnapToParentRequested.emit({
            PageID: this._inspectedRecord.PageID ?? this.EffectiveActivePageID ?? 'page_erd_1',
            OwnerID: this._inspectedRecord.OwnerID ?? '',
            BindingKey: this._inspectedRecord.BindingKey,
        });
    }

    public RequestExport(format: DiagramStudioExportFormat): void {
        this.ExportMenuOpen = false;
        if (!this._document) return;
        const before = new BeforeExportDiagramEventArgs(format, this._document);
        this.BeforeExportDiagram.emit(before);
        if (before.Cancel) return;
        this.AfterExportDiagram.emit(new AfterExportDiagramEventArgs(format, this._document));
        this.ExportRequested.emit({ Format: format, PageID: this.EffectiveActivePageID || undefined });
        this.cdr.markForCheck();
    }

    public ZoomIn(): void {
        this.OnZoomIn();
    }

    public ZoomOut(): void {
        this.OnZoomOut();
    }

    public FitToView(): void {
        this.OnFitToView();
    }

    public Undo(): void {
        if (this._canHostUndo || this._canUndo) {
            this.UndoRequested.emit();
            return;
        }
        this.controller?.Undo();
    }

    public Redo(): void {
        if (this._canHostRedo || this._canRedo) {
            this.RedoRequested.emit();
            return;
        }
        this.controller?.Redo();
    }

    public ToggleLivePause(): void {
        this.LivePaused = !this.LivePaused;
        this.cdr.markForCheck();
    }

    public RequestOpenInspectedRecord(): void {
        if (!this._inspectedRecord) return;
        this.RecordNavigationRequested.emit(
            new DiagramStudioRecordNavigationEventArgs(
                this._inspectedRecord.EntityName,
                this._inspectedRecord.RecordID,
                this._inspectedRecord.BindingKey,
            ),
        );
    }

    public RefreshLayerVisibility(): void {
        this.VisibilityChanged.emit({
            ShowZones: this.ShowZonesLayer,
            ShowManualLinks: this.ShowManualLinksLayer,
            ShowAnnotations: this.ShowAnnotationsLayer,
        });
        if (this.controller && this._document) {
            this.controller.SetDocument(this.buildLayerFilteredDocument(this._document));
        }
        this.cdr.markForCheck();
    }

    private buildLayerFilteredDocument(doc: DiagramDocument): DiagramDocument {
        if (this.ShowZonesLayer && this.ShowManualLinksLayer && this.ShowAnnotationsLayer) {
            return doc;
        }
        return {
            ...doc,
            Groups: this.ShowZonesLayer ? doc.Groups : [],
            Edges: this.ShowManualLinksLayer
                ? doc.Edges
                : doc.Edges.filter((e) => e.Origin === 'schema' || e.LineStyle === 'solid'),
            Annotations: this.ShowAnnotationsLayer ? (doc.Annotations ?? []) : [],
        };
    }
}
