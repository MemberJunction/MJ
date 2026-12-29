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
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
    ComputeDiagramOperationCandidate,
    ComputeDiagramRevision,
    DiagramIdsEqual,
    RESTRICTED_CARD_PLACEHOLDER_LABEL,
    ResolveDiagramExportTheme,
    ScreenToCanvasPoint,
    type DiagramAnnotation,
    type DiagramBrandThemeInput,
    type DiagramDocument,
    type DiagramLayer,
    type DiagramLayoutDirection,
    type DiagramOperation,
    type DiagramPage,
    type DiagramPoint,
    type DiagramResolvedTheme,
    type DiagramSelection,
    type DiagramViewport,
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
}

/** Safe, pre-authorized card display DTO rendered inside a diagram card slot (never raw HTML, §2.7, §5.1). */
export interface DiagramStudioCardDisplay {
    OwnerID: string;
    Title: string;
    PrimaryValue?: string;
    Subtitle?: string;
    Status?: 'ready' | 'loading' | 'restricted' | 'error';
    Rows?: ReadonlyArray<ReadonlyArray<string>>;
    ActionLabel?: string;
    TargetArtifactID?: string;
    TargetEntityName?: string;
    TargetRecordID?: string;
}

/** Controlled operation intent emitted by `<mj-diagram-studio>` when the user edits. */
export interface DiagramStudioOperationsEvent {
    Operations: readonly DiagramOperation[];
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
    imports: [MJButtonDirective, DiagramInspectorComponent],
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
    private _stencils: ReadonlyArray<DiagramStencilDefinition> = DEFAULT_DIAGRAM_STENCILS;
    private _layoutWorkerFactory: DiagramLayoutWorkerFactory | null | undefined = undefined;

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
    private viewInitialized = false;
    private destroyed = false;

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
        this._document = value;
        this.reconcileActivePage();
        this.recomputeTheme();
        if (this.viewInitialized) {
            if (this.controller && value) {
                this.controller.SetDocument(value);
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
        this.controller?.UpdateOptions({ ReadOnly: this.EffectiveCanvasReadOnly });
        this.cdr.markForCheck();
    }
    public get ReadOnly(): boolean {
        return this._readOnly;
    }

    @Input()
    public set ViewMode(value: DiagramStudioViewMode) {
        const next = value ?? 'edit';
        if (next === this._viewMode) return;
        this._viewMode = next;
        if (this.IsMutationBlocked) this.cancelInFlightLayout();
        this.controller?.UpdateOptions({ ReadOnly: this.EffectiveCanvasReadOnly });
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
        return this._readOnly || this._viewMode === 'clean-preview' || this._viewMode === 'diff';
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

    public get VisibleSuggestions(): readonly DiagramStudioSuggestionOverlay[] {
        if (this._viewMode === 'clean-preview') {
            return [];
        }
        const pageId = this.EffectiveActivePageID;
        return this._suggestions.filter(
            (s) => s.Status === 'Pending' && (!s.PageID || !pageId || DiagramIdsEqual(s.PageID, pageId)),
        );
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

    public OnStencilAdd(stencil: DiagramStencilDefinition): void {
        if (this._readOnly || !this._document) return;
        const pageId = this.EffectiveActivePageID;
        const layerId = this.ActivePageLayers.find((l) => !l.Locked && l.Visible)?.ID ?? this.ActivePageLayers[0]?.ID;
        const offset = ((this._document.Nodes.length % 6) * 28);
        const op: DiagramOperation = {
            Type: 'add_node',
            Node: {
                Kind: stencil.Kind,
                Label: stencil.DefaultLabel,
                Subtitle: stencil.DefaultSubtitle,
                AccentColor: stencil.AccentColor,
                Position: { X: 140 + offset, Y: 120 + offset },
                Size: { ...stencil.DefaultSize },
                ...(pageId ? { PageID: pageId } : {}),
                ...(layerId ? { LayerID: layerId } : {}),
            },
        };
        this.emitControlledOperations([op], `add-${stencil.Kind}`);
        if (this.IsDrawerOrCompact) {
            this.CloseOverlay();
        }
    }

    public OnAddAnnotation(kind: DiagramAnnotation['Kind']): void {
        if (this._readOnly || !this._document) return;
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
        if (this._readOnly || !this._document) return;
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
        this.controller?.UpdateOptions({ ReadOnly: this.EffectiveCanvasReadOnly });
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
        if (this.IsMutationBlocked) return;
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
        if (event.defaultPrevented) {
            return;
        }
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
            return;
        }
        if (event.key === 'Escape') {
            if (this.ActiveOverlay !== 'none') {
                event.preventDefault();
                this.CloseOverlay();
            }
            return;
        }
        const meta = event.metaKey || event.ctrlKey;
        if (meta && event.key.toLowerCase() === 'z' && !this.IsMutationBlocked && this._viewMode === 'edit') {
            event.preventDefault();
            if (event.shiftKey) {
                this.RedoRequested.emit();
            } else {
                this.UndoRequested.emit();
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
            Document: this._document,
            ActivePageID: this.EffectiveActivePageID || undefined,
            Controlled: true,
            ReadOnly: this.EffectiveCanvasReadOnly,
            ShowToolbar: false,
            ShowPalette: false,
            ShowMinimap: this.ShowMinimap,
            ShowGrid: true,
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
            const nodePositions: Record<string, DiagramPoint> = {};
            for (const m of args.Moves) nodePositions[m.NodeID] = { ...m.To };
            if (Object.keys(nodePositions).length > 0) {
                this.emitControlledOperations([{ Type: 'move_elements', NodePositions: nodePositions }], 'move-nodes');
            }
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

        controller.On('ElementActivated', (args) => {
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
}
