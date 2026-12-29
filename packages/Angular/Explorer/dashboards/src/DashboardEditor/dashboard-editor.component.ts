import {
    AfterViewInit, ChangeDetectorRef, Component, ComponentRef, ElementRef, EventEmitter, HostBinding,
    HostListener, Input, OnDestroy, Output, TemplateRef, ViewChild, ViewContainerRef, inject
} from '@angular/core';
import { Subject, auditTime, filter, takeUntil } from 'rxjs';
import { LogError, RunView } from '@memberjunction/core';
import type { EngineDataChangeEvent, IMetadataProvider } from '@memberjunction/core';
import { DashboardEngine } from '@memberjunction/core-entities';
import type { DashboardUserPermissions, MJDashboardEntity, MJDashboardPartTypeEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { DashboardFavoritesService, HomeAppPinService, SafeDetectChanges } from '@memberjunction/ng-shared';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import {
    AddCardGridUserPart,
    AddCardGridUserWidget,
    ApplyCardGridPlacementOverride,
    ApplyCardGridReorderOrder,
    BaseDashboardPart,
    CleanupPlacementsUserState,
    CleanupPlacementUserState,
    DEFAULT_CARD_GRID_LAYOUT_WIDTH,
    DiscoverCompiledWidgets,
    DiscoverPluggableWidgets,
    ExtractPanelsFromLayout,
    IsCardGridLayoutWidth,
    RemoveCardGridUserWidget,
    RemovePartConfirmOptions,
    ResetCardGridToDefault,
    ResolveDashboardLayoutMode,
    ResolveLayeredCardGridLayout,
    ResolveUserInfoStore,
    SetCardGridUserLayoutWidth,
    UpdateCardGridUserPlacementConfig,
} from '@memberjunction/ng-dashboard-viewer';
import type {
    CardGridLayoutConfig,
    CardGridLayoutWidth,
    CardGridPlacementConfig,
    CardGridUserOverrides,
    DashboardConfig,
    DashboardLayoutMode,
    DashboardNavRequestEvent,
    DashboardPanel,
    DashboardPartDialogMode,
    DashboardPartDialogResult,
    DashboardPropertiesDialogResult,
    DashboardProperty,
    DashboardViewerComponent,
    DashboardWire,
    PanelConfig,
    PanelInteractionEvent,
    WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import { CanEditDashboardSections, IsDashboardSectionVisible } from './dashboard-section-access';
import { BuildDashboardSectionTools } from './dashboard-section-tools';
import type { DashboardSectionHost, DashboardSectionState, DashboardSectionTool } from './dashboard-section-tools';
import { DashboardViewerFactory } from './dashboard-viewer-factory';
import { DASHBOARD_SAVE_IN_PROGRESS } from './dashboard-editor.types';
import type { DashboardEditorBodyStyle, DashboardEditorLoadError, DashboardEditorTitleContext, DashboardSaveOverrides } from './dashboard-editor.types';
import {
    AddPartToBaseLayout,
    AddWidgetToBaseLayout,
    BuildDashboardRoleOptions,
    BuildDefaultCardGridConfig,
    ComputeOverrideBreakdown,
    CreateRoleLayoutFromGlobal,
    DEFAULT_ROLE_LAYOUT_PRIORITY,
    DeleteRoleLayout,
    EMPTY_OVERRIDE_BREAKDOWN,
    EnsureCardGridGlobalLayout,
    GLOBAL_LAYER_PREVIEW_SENTINEL_ROLE_ID,
    HasAnyCardGridPlacements,
    ListLayerPlacements,
    RemoveBasePlacement,
    ReorderBasePlacements,
    ResizeBasePlacement,
    ResolveTargetLayerLayoutWidth,
    ResolveWinningRoleName,
    SetBaseLayerLayoutWidth,
    ToggleBasePlacementLock,
    UpdateBasePlacementConfig,
    UpdateRoleLayoutPriority,
} from './dashboard-layer-state';
import type {
    DashboardLayerEditTarget,
    DashboardLayerPlacementItem,
    DashboardOverrideBreakdown,
    DashboardRoleLookupRow,
    DashboardRoleOption,
} from './dashboard-layer-state';
import {
    AppendLayoutVersion,
    ApplyStartNewRowOverridesToUserOverrides,
    BuildDefaultSnapshotName,
    CloneCardGridOverrides,
    FindLayoutVersion,
    FormatVersionChangeSummary,
    LoadDashboardCardGridUserState,
    ReadCachedDashboardLastRenderThumbnail,
    RemoveLayoutVersion,
    SaveDashboardCardGridUserState,
    SaveDashboardLastRenderThumbnail,
} from './dashboard-user-state-storage';
import type { DashboardLayoutVersion } from './dashboard-user-state-storage';
import {
    BuildBuiltInDataViewGalleryItems,
    BuildComponentPanelConfigFromWidget,
    BuildPartGalleryAppPills,
    HasRequiredPropsWithoutDefaults,
    MatchesDataViewGalleryFilters,
    MatchesPartGalleryFilters,
    PART_GALLERY_APP_ALL,
    PartGalleryAppPill,
    PartGalleryBuiltInPartItem,
    ResolvePartGalleryAppIcon,
    ResolvePartGalleryAppKey,
    ResolvePartGalleryAppLabel,
} from '../shared/part-gallery-helpers';
import type { ConfirmResetOverridesEvent, DashboardLayerBarComponent } from './dashboard-layer-bar.component';

/** The entity of the dashboard records DashboardEngine caches. */
const DASHBOARDS_ENTITY_NAME = 'MJ: Dashboards';

/** UserInfoEngine setting key storing whether the collapsible Studio left-rail Parts Palette is open. */
const EDITOR_PALETTE_OPEN_SETTING_KEY = 'mj.dashboard-editor.palette-open';

/** How long Save waits for the dashboard screenshot. After that it saves without a new one. */
const SAVE_SCREENSHOT_TIMEOUT_MS = 1500;

/** Debounce delay after clean View-Mode render before capturing a background last-render thumbnail. */
const VIEW_THUMBNAIL_DEBOUNCE_MS = 1800;

/** Why a Save stopped: asked whether to replace a save made elsewhere, the user chose Keep editing. */
const KEPT_EDITING = 'The user kept editing: the dashboard was saved elsewhere.';

/** Why a Save stopped before the viewer saved: the editor shows another dashboard now. */
const DASHBOARD_CHANGED_BEFORE_SAVE = 'The editor shows another dashboard now. The dashboard was not saved.';

/** The part types offered while no viewer is open: one empty list, so change detection sees a stable value. */
const NO_PART_TYPES: MJDashboardPartTypeEntity[] = [];

/** The properties and wires of a dashboard without any: stable empty lists for change detection. */
const NO_PROPERTIES: DashboardProperty[] = [];
const NO_WIRES: DashboardWire[] = [];

/** Permissions before a dashboard loads: nothing is allowed, so no Edit button flashes. */
const NO_PERMISSIONS: DashboardUserPermissions = {
    DashboardID: '', CanRead: false, CanEdit: false, CanDelete: false, CanShare: false, IsOwner: false, PermissionSource: 'none',
};

/** What bringing the shown dashboard in step with DashboardEngine did (see syncWithSavedDashboard). */
type SavedDashboardSync = 'reloaded' | 'took-copy' | 'unchanged';

/** Filter tabs for the inline Card Grid Widget Gallery. */
export type EditorWidgetGalleryFilter = 'all' | 'compiled-angular' | 'runtime-spec';

/**
 * A Config dashboard with its header: view mode (title, description, favorite, host actions, Edit) and
 * edit mode (Editing badge, name and description fields, Add part / Add Widget, Save, Cancel), the part
 * dialog, the Dashboard Layer Status & Switcher Bar (Personal / Org Default / Role Layout), and the
 * dashboard viewer. Supports both Golden Layout and Card Grid Canvas modes. Made for the dashboard tab
 * and Home's dashboard view, so both edit a dashboard the same way; Save asks before it replaces a save
 * made elsewhere during the edit. It never navigates: hosts handle its events.
 *
 * Hosts project their own header buttons: `[headerTools]` shows in both modes, `[viewActions]` in view
 * mode after the star.
 */
@Component({
    standalone: false,
    selector: 'mj-dashboard-editor',
    templateUrl: './dashboard-editor.component.html',
    styleUrls: ['./dashboard-editor.component.css'],
})
export class DashboardEditorComponent extends BaseAngularComponent implements AfterViewInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly favoritesService = inject(DashboardFavoritesService);
    private readonly pinService = inject(HomeAppPinService);
    private readonly confirmService = inject(MJConfirmService);
    private readonly viewerFactory = inject(DashboardViewerFactory);

    // ── Inputs ────────────────────────────────────────────────
    private _dashboardId: string | null = null;
    private viewInitialized = false;

    /**
     * The Config dashboard to show. The editor reads it from DashboardEngine. The same ID again (in any
     * case) changes nothing; another ID drops an edit in progress and shows that dashboard; null clears.
     */
    @Input()
    set DashboardId(value: string | null) {
        const id = value?.trim() || null;
        if (UUIDsEqual(id, this._dashboardId)) return;
        this._dashboardId = id;
        if (this.viewInitialized) void this.load();
    }
    get DashboardId(): string | null {
        return this._dashboardId;
    }

    /** Enter edit mode when the dashboard finishes loading. Read once per load, then reset (StartInEditModeChange). */
    @Input() StartInEditMode = false;
    /** Emits false when the editor has read StartInEditMode, for a two-way binding. */
    @Output() StartInEditModeChange = new EventEmitter<boolean>();

    /** Replaces the view-mode title, for example with Home's breadcrumb and dashboard switcher. */
    @Input() TitleTemplate: TemplateRef<DashboardEditorTitleContext> | null = null;
    /** Shows "Open in Dashboards" in view mode. */
    @Input() ShowOpenInDashboards = false;
    /** Shows the favorite star in view mode. */
    @Input() ShowFavorite = true;
    /** 'fill': the dashboard fills the editor. 'card': a padded card body. */
    @Input() BodyStyle: DashboardEditorBodyStyle = 'fill';

    /** Optional bound record key (single PK or compact CompositeKey segment) forwarded to the viewer for Record Dashboards. */
    @Input()
    set BoundRecordKey(value: string | null) {
        const normalized = value && value.trim().length > 0 ? value.trim() : null;
        this._boundRecordKey = normalized;
        if (this.viewer) {
            this.viewer.BoundRecordKey = normalized;
        }
    }
    get BoundRecordKey(): string | null {
        return this._boundRecordKey;
    }
    private _boundRecordKey: string | null = null;

    /** Emitted when the user selects or clears a record in the viewer's generic Entity Record Picker. */
    @Output() BoundRecordKeyChange = new EventEmitter<string | null>();

    // ── Outputs ───────────────────────────────────────────────
    /** The dashboard's layout is ready. Once for each DashboardId. */
    @Output() Loaded = new EventEmitter<MJDashboardEntity>();
    /**
     * The dashboard could not be shown: DashboardEngine does not hold it, it is a Code dashboard, or its
     * layout failed. The editor then shows no dashboard.
     */
    @Output() LoadFailed = new EventEmitter<DashboardEditorLoadError>();
    /** The editor entered (true) or left (false) edit mode. Not emitted when the editor is destroyed. */
    @Output() EditingChange = new EventEmitter<boolean>();
    /** The viewer saved the dashboard (before the editor leaves edit mode). */
    @Output() Saved = new EventEmitter<MJDashboardEntity>();
    /** The shown dashboard's saved name changed: this editor's Save, or a save elsewhere. Never empty. */
    @Output() NameChanged = new EventEmitter<string>();
    /** The viewer's configuration changed (parts, layout). */
    @Output() ConfigChanged = new EventEmitter<void>();
    /** The editor rebuilt the saved layout because the dashboard was saved elsewhere. */
    @Output() ReloadedFromSaved = new EventEmitter<void>();
    /** The user starred (true) or unstarred (false) the dashboard. */
    @Output() FavoriteChange = new EventEmitter<boolean>();
    /** A part asked to open something: a record, another dashboard, a query. */
    @Output() NavigationRequested = new EventEmitter<DashboardNavRequestEvent>();
    /** The user clicked "Open in Dashboards". */
    @Output() OpenInDashboardsRequested = new EventEmitter<MJDashboardEntity>();

    /** In 'fill' style the editor takes its host's full height. */
    @HostBinding('class.dashboard-editor--fill') get IsFill(): boolean { return this.BodyStyle === 'fill'; }

    // ── View ──────────────────────────────────────────────────
    @ViewChild('body', { static: true }) private bodyRef!: ElementRef<HTMLDivElement>;
    @ViewChild('viewerHost', { read: ViewContainerRef, static: true }) private viewerHost!: ViewContainerRef;
    @ViewChild('layerBar') private layerBar?: DashboardLayerBarComponent;

    // ── State ─────────────────────────────────────────────────
    /** True while the editor is in admin/dashboard edit mode. */
    public IsEditing = false;
    /** True while any user (including read-only viewers) is customizing their own Card Grid personal layer. */
    public IsCustomizingPersonal = false;
    /**
     * True while a Save of the shown dashboard runs (the question about a save made elsewhere, the
     * screenshot, then the save). Meanwhile Edit, Save, Cancel, Add part and part edits do nothing, and
     * the header shows it.
     */
    public IsSaving = false;
    /** The name field. */
    public EditingName = '';
    /** The description field. */
    public EditingDescription = '';
    /** The user's permissions for the shown dashboard. Nothing is allowed before a dashboard loads. */
    public Permissions: DashboardUserPermissions = NO_PERMISSIONS;
    /** Whether the part dialog is open to add a part or to edit one. Null while it is closed. */
    public PartDialogMode: DashboardPartDialogMode | null = null;
    /** Optional initial part type name (`'View' | 'Query' | 'Artifact' | 'WebURL'`) pre-selected when opening `<mj-dashboard-part-dialog Mode="add">`. */
    public InitialPartDialogTypeName: string | null = null;
    /** The part the part dialog edits in edit mode. */
    public EditPartPanel: DashboardPanel | null = null;
    /** True while the dashboard's Properties and wires dialog is open. */
    public PropertiesDialogOpen = false;
    /** The dashboard's parts when the Properties and wires dialog opened. */
    public PropertiesDialogPanels: DashboardPanel[] = [];

    // ── Card Grid & Multi-Layer State ─────────────────────────
    /** Current layout mode of the shown dashboard (`'golden-layout'` or `'card-grid'`). */
    public CurrentLayoutMode: DashboardLayoutMode = 'golden-layout';
    /** Active editing target for Card Grid mode (`'personal'`, `'global'`, or `'role'`). */
    public EditTarget: DashboardLayerEditTarget = 'personal';
    /** Winning base scope for the current user's resolved view (`'global'` or `'role'`). */
    public BaseScope: 'global' | 'role' = 'global';
    /** Winning role display name when `BaseScope === 'role'`. */
    public BaseRoleName: string | null = null;
    /** Breakdown of personal user overrides relative to the winning base layer. */
    public OverrideBreakdown: DashboardOverrideBreakdown = EMPTY_OVERRIDE_BREAKDOWN;
    /** Available roles loaded from `MJ: Roles`, paired with custom-layout status. */
    public AvailableRoles: DashboardRoleOption[] = [];
    /** Selected Role ID when `EditTarget === 'role'`. */
    public SelectedRoleId: string | null = null;
    /** Display name of the selected role when `EditTarget === 'role'`. */
    public SelectedRoleName: string | null = null;
    /** Priority of the selected role layout when `EditTarget === 'role'`. */
    public SelectedRolePriority = DEFAULT_ROLE_LAYOUT_PRIORITY;
    /** True when the selected role already has a custom role layout in `cardGrid.roleLayouts`. */
    public SelectedRoleHasLayout = false;
    /** True while `MJ: Roles` rows are loading for the admin dropdown. */
    public RolesLoading = false;
    /** Placements in the currently active editing layer (for Lock/Unlock or hidden restore). */
    public LayerPlacements: DashboardLayerPlacementItem[] = [];
    /** Saved personal layout snapshots persisted in `MJ: Dashboard User States`. */
    public SavedVersions: DashboardLayoutVersion[] = [];
    /** ID of the currently restored/saved personal layout snapshot, if any. */
    public ActiveVersionId: string | null = null;
    /** Effective horizontal container width (`'standard' | 'full'`) for the active Card Grid editing target. */
    public ActiveLayoutWidth: CardGridLayoutWidth = DEFAULT_CARD_GRID_LAYOUT_WIDTH;

    // ── Inline Card Grid Part Gallery & Studio Left-Rail Palette State ──
    /** True while the Part Gallery modal is open. */
    public WidgetGalleryOpen = false;
    /** True while the collapsible left-rail Studio Parts Palette is open. */
    public PartPaletteOpen = false;
    /** True while discovering pluggable parts for the Part Gallery. */
    public WidgetGalleryLoading = false;
    /** Search filter text inside the Card Grid Part Gallery. */
    public WidgetGallerySearch = '';
    /** Active owning-application filter pill key (`PART_GALLERY_APP_ALL`, app key, or `PART_GALLERY_APP_CUSTOM`). */
    public WidgetGalleryAppFilter: string = PART_GALLERY_APP_ALL;
    /** True when the subtle Advanced Filters secondary row (All Types / Compiled / Runtime) is expanded. */
    public WidgetGalleryAdvancedOpen = false;
    /** Execution-type filter inside the collapsed Advanced Filters row. */
    public WidgetGalleryFilter: EditorWidgetGalleryFilter = 'all';
    /** Discovered pluggable parts available for the `'dashboard'` surface. */
    public DiscoveredWidgets: WidgetDiscoveryMetadata[] = [];

    private _dashboard: MJDashboardEntity | null = null;
    private viewer: DashboardViewerComponent | null = null;
    private viewerRef: ComponentRef<DashboardViewerComponent> | null = null;
    /** Per-user Card Grid overrides persisted in `MJ: Dashboard User States` (never `localStorage`). */
    private personalOverrides: CardGridUserOverrides = { placements: {} };
    /** Optional per-user properties persisted in `MJ: Dashboard User States` when customized on the personal layer. */
    private personalProperties: DashboardProperty[] | undefined;
    /** Optional per-user event wires persisted in `MJ: Dashboard User States` when customized on the personal layer. */
    private personalWires: DashboardWire[] | undefined;
    /** In-memory Card Grid draft mutated during admin Org Default / Role Layout edits. */
    private draftCardGrid: CardGridLayoutConfig | null = null;
    /** Cached `MJ: Roles` lookup rows for the Role Layout switcher. */
    private roleLookupRows: DashboardRoleLookupRow[] = [];
    private rolesLoaded = false;
    /** True when admin mutated `layoutMode` or `cardGrid` during the current edit session. */
    private hasCardGridDraftChanges = false;
    /** True when layout mode switched during the current edit session (for conflict comparison). */
    private layoutModeChangedInSession = false;
    /** Each load gets a number; a load whose number is no longer the latest stops at its next step. */
    private loadGeneration = 0;
    /** Only published once this viewer's layout and personal overlay have both finished loading. */
    private sectionOwner: { Provider: IMetadataProvider; UserID: string } | null = null;
    /** Each edit session gets a number; a dialog answer from an ended session does nothing. */
    private editSession = 0;
    /** The saved name, description, and UIConfigDetails when the current edit session began. */
    private editBaseline: { Name: string; Description: string; UIConfigDetails: string | null } | null = null;
    /** The saved name last reported through NameChanged (or the name at load). */
    private reportedName: string | null = null;
    private readonly destroy$ = new Subject<void>();
    /** Ends the subscriptions to the current viewer's events. */
    private readonly viewerChanged$ = new Subject<void>();
    /** Debounced timer for clean View-Mode last-render thumbnail capture. */
    private viewThumbnailTimer: ReturnType<typeof setTimeout> | null = null;
    /** Dashboard IDs already captured during this editor session to avoid redundant writes on tab switches. */
    private readonly capturedThumbnailDashboardIds = new Set<string>();

    // ── Read-only state for hosts ─────────────────────────────
    /** The shown dashboard: the instance DashboardEngine holds. Null before a load. */
    public get Dashboard(): MJDashboardEntity | null { return this._dashboard; }
    /** The viewer, for hosts that drive it (the dashboard tab's agent tools). Null before a load. */
    public get Viewer(): DashboardViewerComponent | null { return this.viewer; }
    /** The element that holds the dashboard: the Save screenshot, the pin thumbnail and the agent's screenshot capture it. */
    public get BodyElement(): HTMLElement { return this.bodyRef.nativeElement; }
    /** True when the user can edit the shown dashboard. */
    public get CanEdit(): boolean { return this.Permissions.CanEdit; }
    /** True when the active dashboard is in Card Grid Canvas mode. */
    public get IsCardGridMode(): boolean { return this.CurrentLayoutMode === 'card-grid'; }
    /** True when either Admin Edit mode or Personal Card Grid Customize mode is active. */
    public get IsCardGridInteractiveEdit(): boolean { return this.IsCardGridMode && (this.IsEditing || this.IsCustomizingPersonal); }
    /** Tooltip and accessible label for the quiet View-mode Customize button. */
    public get CustomizeButtonTooltip(): string {
        if (this.OverrideBreakdown.HasCustomizations) {
            const count = this.OverrideBreakdown.TotalCount;
            return `Personal layout active · ${count} ${count === 1 ? 'customization' : 'customizations'}`;
        }
        if (this.BaseScope === 'role') {
            return `Role layout active (${this.BaseRoleName || 'Assigned Role'}) — click to customize`;
        }
        return 'Customize layout';
    }
    /** Built-in `Data & Views` part cards (`Entity View`, `Saved Query`, `AI Artifact`, `Web Page`). */
    public get BuiltInDataViewItems(): PartGalleryBuiltInPartItem[] {
        return BuildBuiltInDataViewGalleryItems(this.PartTypes);
    }
    /** Filtered built-in `Data & Views` part cards for the Unified Part Gallery. */
    public get FilteredDataViewItems(): PartGalleryBuiltInPartItem[] {
        return this.BuiltInDataViewItems.filter(item =>
            MatchesDataViewGalleryFilters(item, this.WidgetGalleryAppFilter, this.WidgetGalleryFilter, this.WidgetGallerySearch),
        );
    }
    /** Dynamic owning-application filter pills (`All`, `Data & Views`, each app with real icon + count, plus `Custom`). */
    public get GalleryAppPills(): PartGalleryAppPill[] {
        return BuildPartGalleryAppPills(this.DiscoveredWidgets, this.BuiltInDataViewItems.length);
    }
    /** Filtered App/Custom component parts for the Unified Part Gallery. */
    public get FilteredGalleryWidgets(): WidgetDiscoveryMetadata[] {
        return this.DiscoveredWidgets.filter(w =>
            MatchesPartGalleryFilters(w, this.WidgetGalleryAppFilter, this.WidgetGalleryFilter, this.WidgetGallerySearch),
        );
    }
    /** Total matching parts shown in the Unified Part Gallery (`Data & Views` + App/Custom parts). */
    public get TotalFilteredGalleryCount(): number {
        return this.FilteredDataViewItems.length + this.FilteredGalleryWidgets.length;
    }
    /** WidgetIds currently placed on the active canvas/layer (bound to `<mj-widget-namespace-browser>`). */
    public get ActiveLayerAddedWidgetIds(): string[] {
        return this.DiscoveredWidgets
            .filter(w => this.IsWidgetAddedInActiveLayer(w))
            .map(w => w.WidgetId);
    }
    /** The part types the part dialog offers: the viewer's part types. */
    public get PartTypes(): MJDashboardPartTypeEntity[] { return this.viewer?.GetPartTypes() ?? NO_PART_TYPES; }
    /** The dashboard's properties, which the part dialog maps onto a part's inputs. */
    public get DashboardProperties(): DashboardProperty[] { return this.viewer?.GetDashboardProperties() ?? NO_PROPERTIES; }
    /** The dashboard's wires. */
    /** Optional entity name when the loaded dashboard is configured as an entity-bound Record Dashboard. */
    public get DashboardBoundEntityName(): string | null {
        return typeof this.viewer?.GetBoundEntityName === 'function' ? this.viewer.GetBoundEntityName() : null;
    }

    /** True only when editing the shared base dashboard (never in Personal Customize mode). */
    public get AllowBoundEntityEdit(): boolean {
        return this.IsEditing && this.CanEdit && (!this.IsCardGridMode || this.isEditingAdminBaseLayer());
    }

    public get DashboardWires(): DashboardWire[] { return this.viewer?.GetWires() ?? NO_WIRES; }
    /** True when someone else owns the dashboard and shared it with the user. */
    public get IsSharedWithUser(): boolean { return !this.Permissions.IsOwner && this.Permissions.PermissionSource !== 'none'; }
    /** True when the shown dashboard is one of the user's favorites. False when the favorites cannot be read. */
    public get IsFavorite(): boolean {
        const id = this._dashboard?.ID;
        if (!id) return false;
        try {
            return this.favoritesService.IsFavorite(id);
        } catch {
            return false;
        }
    }
    /** True while editing with changes the viewer or the fields have not saved. */
    public get HasUnsavedChanges(): boolean {
        const dashboard = this._dashboard;
        if (!this.IsEditing || !dashboard) return false;
        return (this.viewer?.HasUnsavedChanges ?? false)
            || this.hasCardGridDraftChanges
            || this.EditingName !== dashboard.Name
            || this.EditingDescription !== (dashboard.Description ?? '');
    }

    // ── Lifecycle ─────────────────────────────────────────────
    ngAfterViewInit(): void {
        this.viewInitialized = true;
        this.watchSavedDashboard();
        this.watchFavorites();
        if (this._dashboardId) void this.load();
    }

    /** Stops a load in progress at its next step, ends the subscriptions and destroys the viewer. */
    ngOnDestroy(): void {
        this.loadGeneration++;
        this.destroy$.next();
        this.destroy$.complete();
        this.dropViewer();
    }

    // ── Load ──────────────────────────────────────────────────
    /**
     * Shows the dashboard DashboardId names. Drops the dashboard shown before. When the dashboard cannot
     * be shown, the editor shows none (an edit begun while the layout built ends) and emits LoadFailed.
     */
    private async load(): Promise<void> {
        const generation = ++this.loadGeneration;
        this.teardownViewer();
        const id = this._dashboardId;
        if (!id) {
            SafeDetectChanges(this.cdr);
            return;
        }
        try {
            const provider = this.ProviderToUse;
            const userID = provider.CurrentUser?.ID;
            const dashboard = await this.findConfigDashboard(id);
            if (generation !== this.loadGeneration) return;
            await this.showDashboard(dashboard, generation, provider, userID);
        } catch (error) {
            if (generation !== this.loadGeneration) return;
            this.teardownViewer();
            SafeDetectChanges(this.cdr);
            LogError(`Dashboard editor: could not load dashboard ${id}: ${errorMessage(error)}`);
            this.LoadFailed.emit({ DashboardId: id, Message: errorMessage(error) });
        }
    }

    /** The Config dashboard with this ID in DashboardEngine. Refreshes the engine once on a cache miss, and rejects when none exists or it is a Code dashboard. */
    private async findConfigDashboard(id: string): Promise<MJDashboardEntity> {
        const provider = this.ProviderToUse;
        await DashboardEngine.Instance.Config(false, provider.CurrentUser, provider);
        let dashboard = DashboardEngine.Instance.Dashboards.find(d => UUIDsEqual(d.ID, id));
        if (!dashboard) {
            await DashboardEngine.Instance.Config(true, provider.CurrentUser, provider);
            dashboard = DashboardEngine.Instance.Dashboards.find(d => UUIDsEqual(d.ID, id));
        }
        if (!dashboard) throw new Error(`Dashboard with ID ${id} not found.`);
        if (dashboard.Type === 'Code') throw new Error(`"${dashboard.Name}" is a Code dashboard. The editor shows Config dashboards.`);
        return dashboard;
    }

    /**
     * Creates the viewer and shows the dashboard in it. The viewer is configured, and its events wired,
     * before it gets the dashboard, because the dashboard starts the layout. Once the layout is ready the
     * editor enters edit mode when StartInEditMode asks for it, then emits Loaded.
     */
    private async showDashboard(
        dashboard: MJDashboardEntity, generation: number, provider: IMetadataProvider, userID?: string,
    ): Promise<void> {
        const viewer = this.createViewer();
        this._dashboard = dashboard;
        this.reportedName = dashboard.Name;
        this.Permissions = this.readPermissions(dashboard);
        this.configureViewer(viewer);
        viewer.Dashboard = dashboard;                // starts the layout
        SafeDetectChanges(this.cdr);                 // the header shows while the layout builds
        await viewer.WaitForLayoutReady();
        if (generation !== this.loadGeneration) return;
        await this.initializeCardGridStateFromViewer(dashboard, viewer);
        if (generation !== this.loadGeneration) return;
        this.sectionTools = undefined;
        this.sectionOwner = userID ? { Provider: provider, UserID: userID } : null;
        this.applyStartInEditMode();
        SafeDetectChanges(this.cdr);
        this.Loaded.emit(dashboard);
        this.scheduleViewModeThumbnailCapture(dashboard, false);
    }

    /** Hydrates Card Grid mode, personal overrides, and saved versions from `MJ: Dashboard User States`. */
    private async initializeCardGridStateFromViewer(dashboard: MJDashboardEntity, viewer: DashboardViewerComponent): Promise<void> {
        const cfg = typeof viewer.getConfig === 'function' ? viewer.getConfig() : null;
        this.CurrentLayoutMode = ResolveDashboardLayoutMode(cfg);
        this.draftCardGrid = cfg?.cardGrid ? EnsureCardGridGlobalLayout(cfg.cardGrid) : null;
        this.hasCardGridDraftChanges = false;
        this.layoutModeChangedInSession = false;

        if (this.CurrentLayoutMode === 'card-grid') {
            const state = await LoadDashboardCardGridUserState(dashboard.ID, this.ProviderToUse);
            this.personalOverrides = state.overlay;
            this.personalProperties = state.properties;
            this.personalWires = state.wires;
            this.SavedVersions = state.versions;
            this.ActiveVersionId = state.activeVersionId;
            if ((state.properties && state.properties.length > 0) || (state.wires && state.wires.length > 0)) {
                await viewer.SetPropertiesAndWires(
                    state.properties ?? viewer.GetDashboardProperties(),
                    state.wires ?? viewer.GetWires(),
                );
                viewer.HasUnsavedChanges = false;
            }
            this.syncViewerCardGridBindings(viewer, true);
        } else {
            this.personalOverrides = { placements: {} };
            this.personalProperties = undefined;
            this.personalWires = undefined;
            this.SavedVersions = [];
            this.ActiveVersionId = null;
        }
        this.refreshLayerBarState();
    }

    /** Creates the viewer in the body. Its host element fills the body: component CSS cannot reach a created host. */
    private createViewer(): DashboardViewerComponent {
        const ref = this.viewerFactory.Create(this.viewerHost);
        const element = ref.location.nativeElement as HTMLElement;
        element.style.width = '100%';
        element.style.height = '100%';
        this.viewerRef = ref;
        this.viewer = ref.instance;
        return ref.instance;
    }

    /** Sets the viewer up for the editor, which shows the header, and passes the viewer's events on. */
    private configureViewer(viewer: DashboardViewerComponent): void {
        viewer.Provider = this.Provider;
        viewer.BoundRecordKey = this._boundRecordKey;
        viewer.ShowToolbar = false;
        viewer.ShowBreadcrumb = false;
        viewer.ShowOpenInTabButton = false;
        viewer.ShowEditButton = false;
        viewer.CanEdit = this.Permissions.CanEdit;
        viewer.Categories = DashboardEngine.Instance.DashboardCategories;
        viewer.NavigationRequested.pipe(takeUntil(this.viewerChanged$)).subscribe(event => this.NavigationRequested.emit(event));
        viewer.BoundRecordKeyChange?.pipe(takeUntil(this.viewerChanged$)).subscribe(key => {
            this.BoundRecordKeyChange.emit(key);
        });
        viewer.DashboardSaved.pipe(takeUntil(this.viewerChanged$)).subscribe(saved => this.onViewerSaved(saved));
        viewer.error.pipe(takeUntil(this.viewerChanged$)).subscribe(e => LogError(`Dashboard editor: ${e.message}${e.error ? `: ${e.error.message}` : ''}`));
        viewer.configChanged.pipe(takeUntil(this.viewerChanged$)).subscribe(() => this.ConfigChanged.emit());
        viewer.PanelInteraction.pipe(takeUntil(this.viewerChanged$)).subscribe(event => this.onPanelInteraction(event));

        // Card Grid direct-manipulation & floating bar events
        viewer.CardGridPlacementReordered?.pipe(takeUntil(this.viewerChanged$)).subscribe(event => {
            void this.OnCardGridPlacementReordered(event);
        });
        viewer.CardGridPlacementResized?.pipe(takeUntil(this.viewerChanged$)).subscribe(event => {
            void this.OnCardGridPlacementResized(event);
        });
        viewer.CardGridAddWidgetRequested?.pipe(takeUntil(this.viewerChanged$)).subscribe(() => {
            void this.ToggleWidgetGallery();
        });
        viewer.CardGridResetRequested?.pipe(takeUntil(this.viewerChanged$)).subscribe(() => {
            if (this.layerBar) {
                this.layerBar.OpenResetDialog();
                SafeDetectChanges(this.cdr);
            } else {
                void this.ResetPersonalOverrides({ SaveSnapshot: true, SnapshotName: '' });
            }
        });
        viewer.CardGridDoneCustomizing?.pipe(takeUntil(this.viewerChanged$)).subscribe(() => {
            this.OnCardGridDoneCustomizing();
        });
        viewer.CardGridWidgetDropped?.pipe(takeUntil(this.viewerChanged$)).subscribe(event => {
            void this.OnCardGridWidgetDropped(event);
        });
        viewer.CardGridPropertiesRequested?.pipe(takeUntil(this.viewerChanged$)).subscribe(() => {
            this.OpenPropertiesDialog();
        });
    }

    /** Destroys the viewer and forgets the dashboard. An edit in progress is dropped, and EditingChange says so. */
    private teardownViewer(): void {
        if (this.dropViewer()) this.EditingChange.emit(false);
    }

    /**
     * Destroys the viewer and forgets the dashboard and its edit. A Save of that dashboard still running
     * stops at its next step, and IsSaving is false for the next dashboard. Returns whether an edit was in
     * progress.
     */
    private dropViewer(): boolean {
        this.sectionOwner = null;
        this.sectionTools = undefined;
        this.cancelViewModeThumbnailCapture();
        const wasEditing = this.IsEditing;
        this.viewerChanged$.next();
        this.closePartDialogs();
        this.IsEditing = false;
        this.IsCustomizingPersonal = false;
        this.IsSaving = false;
        this.WidgetGalleryOpen = false;
        this.PartPaletteOpen = false;
        this.CurrentLayoutMode = 'golden-layout';
        this.EditTarget = 'personal';
        this.SelectedRoleId = null;
        this.SelectedRoleName = null;
        this.SelectedRoleHasLayout = false;
        this.personalOverrides = { placements: {} };
        this.personalProperties = undefined;
        this.personalWires = undefined;
        this.SavedVersions = [];
        this.ActiveVersionId = null;
        this.draftCardGrid = null;
        this.hasCardGridDraftChanges = false;
        this.layoutModeChangedInSession = false;
        this.OverrideBreakdown = EMPTY_OVERRIDE_BREAKDOWN;
        this.LayerPlacements = [];
        this.BaseScope = 'global';
        this.BaseRoleName = null;
        this.editSession++;
        this.viewerRef?.destroy();
        this.viewerRef = null;
        this.viewer = null;
        this._dashboard = null;
        this.reportedName = null;
        this.Permissions = NO_PERMISSIONS;
        return wasEditing;
    }

    /** Enters edit mode once when the host asked for it with StartInEditMode, and resets the input. */
    private applyStartInEditMode(): void {
        if (!this.StartInEditMode) return;
        this.StartInEditMode = false;
        this.StartInEditModeChange.emit(false);
        this.EnterEditMode();
    }

    /** Reads the user's permissions for the dashboard again, for example after the host's Share dialog saved. */
    public RefreshPermissions(): void {
        this.Permissions = this.readPermissions(this._dashboard);
        if (this.viewer) this.viewer.CanEdit = this.Permissions.CanEdit;
        SafeDetectChanges(this.cdr);
    }

    /** The user's permissions for a dashboard. None without a dashboard. */
    private readPermissions(dashboard: MJDashboardEntity | null): DashboardUserPermissions {
        return dashboard
            ? DashboardEngine.Instance.GetDashboardPermissions(dashboard.ID, this.ProviderToUse.CurrentUser.ID)
            : NO_PERMISSIONS;
    }

    /** Both the Home editor and the dashboard tab use the same tools and per-load edit queue. */
    private sectionTools?: DashboardSectionTool[];
    public get SectionTools(): readonly DashboardSectionTool[] | undefined {
        const owner = this.sectionOwner;
        if (!owner || !this.readSectionState()) return undefined;
        return this.sectionTools ??= BuildDashboardSectionTools({
            ...this.SectionToolHost,
            Read: () => this.sectionOwner === owner ? this.readSectionState() : null,
        });
    }

    /** Saving remains an explicit editor action. */
    public readonly SectionToolHost: DashboardSectionHost = {
        Read: () => this.readSectionState(),
        BeginEdit: () => this.beginSectionEdit(),
        Catalog: () => this.sectionCatalog(),
        Commit: next => this.commitSectionDraft(next),
    };

    private readSectionState(): DashboardSectionState | null {
        const owner = this.sectionOwner;
        const dashboard = this._dashboard;
        const viewer = this.viewer;
        if (!owner || !dashboard || !viewer || !IsDashboardSectionVisible(this.bodyRef?.nativeElement) || !this.IsCardGridMode ||
            this.IsCustomizingPersonal || this.IsSaving || viewer.AutoSave || viewer.isLoading ||
            dashboard.IsSaving || dashboard.IsLoading || !this.CanEdit || !this.Permissions.CanRead) return null;
        const provider = this.ProviderToUse;
        if (owner.Provider !== provider || viewer.Provider !== this.Provider || !UUIDsEqual(owner.UserID, provider.CurrentUser?.ID) ||
            !UUIDsEqual(dashboard.ID, this.DashboardId) || viewer.Dashboard !== dashboard ||
            !CanEditDashboardSections(provider, dashboard)) return null;
        const saved = this.savedDashboard();
        if (!saved || saved.Type !== 'Config' || viewer.HasNewerSavedLayout(saved) || this.savedElsewhereSinceEditStart()) return null;
        const config = viewer.getConfig();
        if (ResolveDashboardLayoutMode(config) !== 'card-grid' || !config?.cardGrid || !this.draftCardGrid) return null;

        // EnterEditMode selects Org Default. Never infer an admin target from the personal preview.
        const target = this.IsEditing ? this.EditTarget : 'global';
        if (target === 'personal') return null;
        const role = target === 'role' ? this.SelectedRoleId : null;
        if (target === 'role' && (!role || this.RolesLoading || !this.SelectedRoleHasLayout ||
            this.draftCardGrid.roleLayouts?.filter(layout => UUIDsEqual(layout.roleId, role)).length !== 1)) return null;
        return {
            DashboardID: dashboard.ID, Name: dashboard.Name, Target: target, RoleID: role,
            CardGrid: structuredClone(this.draftCardGrid), Editing: this.IsEditing,
        };
    }

    private beginSectionEdit(): boolean {
        const current = this.readSectionState();
        if (!current || !this.EnterEditMode()) return false;
        const next = this.readSectionState();
        return !!next?.Editing && this.sameSectionTarget(current, next);
    }

    private sameSectionTarget(before: DashboardSectionState, after: DashboardSectionState): boolean {
        return UUIDsEqual(before.DashboardID, after.DashboardID) && before.Target === after.Target
            && (before.RoleID === null || UUIDsEqual(before.RoleID, after.RoleID));
    }

    private async sectionCatalog(): Promise<readonly WidgetDiscoveryMetadata[]> {
        const owner = this.sectionOwner;
        const session = this.editSession;
        const initial = this.readSectionState();
        if (!initial) return [];
        const catalog = await DiscoverPluggableWidgets(this.ProviderToUse, 'dashboard');
        if (owner !== this.sectionOwner || session !== this.editSession) return [];
        const current = this.readSectionState();
        return current && this.sameSectionTarget(initial, current) ? catalog : [];
    }

    private commitSectionDraft(next: CardGridLayoutConfig): void {
        const state = this.readSectionState();
        if (!state?.Editing || !this.isEditingAdminBaseLayer()) throw new Error('Dashboard draft unavailable.');
        // Only copy the selected base layer's placements. Other layers and personal overrides stay local.
        const layer = (grid: CardGridLayoutConfig) => state.Target === 'global' ? grid.globalLayout
            : grid.roleLayouts?.find(layout => UUIDsEqual(layout.roleId, state.RoleID));
        const current = layer(state.CardGrid);
        const proposed = layer(next);
        if (!current || !proposed) throw new Error('Dashboard layer unavailable.');
        current.placements = structuredClone(proposed.placements);
        this.commitBaseCardGridDraft(state.CardGrid);
    }

    // ── Edit mode ─────────────────────────────────────────────
    /**
     * Enters edit mode when the user can edit. Returns true when the editor is editing afterwards, and
     * false, changing nothing, while a Save runs: that Save reads the name and description fields.
     */
    public EnterEditMode(): boolean {
        if (this.IsSaving) return false;
        if (this.IsEditing) return true;
        if (!this.startEditing()) return false;
        SafeDetectChanges(this.cdr);
        this.EditingChange.emit(true);
        return true;
    }

    /** Leaves edit mode without saving, or enters it. */
    public ToggleEditMode(): void {
        if (this.IsEditing) this.CancelEdit();
        else this.EnterEditMode();
    }

    /**
     * Enters or exits Personal Card Grid Customize mode (available to ANY user on a Card Grid dashboard,
     * even when `CanEdit === false`). Saves only to `UserInfoEngine` and never mutates `MJ: Dashboards`.
     */
    public TogglePersonalCustomizeMode(): void {
        if (!this.IsCardGridMode || this.IsEditing || this.IsSaving) return;
        this.IsCustomizingPersonal = !this.IsCustomizingPersonal;
        this.EditTarget = 'personal';
        if (!this.IsCustomizingPersonal) {
            this.WidgetGalleryOpen = false;
            this.PartPaletteOpen = false;
        } else {
            this.restoreSavedPalettePreference();
        }
        if (this.viewer) {
            this.viewer.IsEditing = this.IsCustomizingPersonal;
            this.syncViewerCardGridBindings(this.viewer, false);
        }
        this.refreshLayerBarState();
        SafeDetectChanges(this.cdr);
    }

    /**
     * Puts the editor and its viewer in edit mode. Returns false, and changes nothing, without a dashboard
     * or when the user cannot edit it. Takes DashboardEngine's current copy first: when the dashboard was
     * saved elsewhere since the viewer loaded it, the viewer reloads the saved layout, so this edit's save
     * keeps it. Notes the saved name and description, so Save can tell a save made elsewhere during the
     * edit (see savedElsewhereSinceEditStart).
     */
    private startEditing(): boolean {
        if (!this._dashboard || !this.Permissions.CanEdit) return false;
        this.syncWithSavedDashboard();
        const dashboard = this._dashboard;                     // the sync can take a newer copy
        this.IsCustomizingPersonal = false;
        this.IsEditing = true;
        this.editSession++;
        this.EditingName = dashboard.Name;
        this.EditingDescription = dashboard.Description || '';
        this.editBaseline = {
            Name: dashboard.Name,
            Description: dashboard.Description ?? '',
            UIConfigDetails: dashboard.UIConfigDetails ?? null,
        };
        this.hasCardGridDraftChanges = false;
        this.layoutModeChangedInSession = false;

        if (this.viewer) {
            const cfg = typeof this.viewer.getConfig === 'function' ? this.viewer.getConfig() : null;
            this.CurrentLayoutMode = ResolveDashboardLayoutMode(cfg);
            if (this.CurrentLayoutMode === 'card-grid') {
                this.draftCardGrid = EnsureCardGridGlobalLayout(cfg?.cardGrid);
                this.EditTarget = 'global';
                void this.ensureRolesLoaded();
                this.syncViewerCardGridBindings(this.viewer, true);
            }
            this.viewer.IsEditing = true;
        }
        this.refreshLayerBarState();
        this.restoreSavedPalettePreference();
        return true;
    }

    /**
     * Leaves edit mode and drops the changes. The viewer reloads the saved layout before it leaves edit
     * mode: it drops its layout at once, so leaving edit mode applies to the layout it rebuilds. Does
     * nothing while a Save runs.
     */
    public CancelEdit(): void {
        if (this.IsSaving || !this.IsEditing) return;
        this.IsEditing = false;
        this.IsCustomizingPersonal = false;
        this.WidgetGalleryOpen = false;
        this.PartPaletteOpen = false;
        this.EditTarget = 'personal';
        this.hasCardGridDraftChanges = false;
        this.layoutModeChangedInSession = false;
        this.editSession++;
        this.closePartDialogs();
        if (this.viewer) {
            this.viewer.UserRoleIds = [];
        }
        this.reloadSavedDashboard();
        if (this.viewer) this.viewer.IsEditing = false;
        SafeDetectChanges(this.cdr);
        this.EditingChange.emit(false);
    }

    // ── Layout Mode Switching (Golden Layout ↔ Card Grid) ─────
    /**
     * Switches the dashboard between `'golden-layout'` and `'card-grid'` in Edit mode.
     * Preserves existing configuration in both modes (non-destructive) and scaffolds a valid
     * `cardGrid.globalLayout` when enabling Card Grid mode.
     */
    public async SwitchLayoutMode(mode: DashboardLayoutMode): Promise<void> {
        if (!this.IsEditing || !this.CanEdit || this.IsSaving || !this.viewer || !this._dashboard) return;
        if (this.CurrentLayoutMode === mode) return;

        const viewer = this.viewer;
        const dashboard = this._dashboard;
        const cfg = viewer.getConfig();
        if (!cfg) return;

        if (mode === 'card-grid') {
            const scaffolded = BuildDefaultCardGridConfig(cfg);
            cfg.layoutMode = 'card-grid';
            cfg.cardGrid = scaffolded;
            this.draftCardGrid = scaffolded;
            this.CurrentLayoutMode = 'card-grid';
            this.EditTarget = 'global';
            this.hasCardGridDraftChanges = true;
            this.layoutModeChangedInSession = true;
            viewer.HasUnsavedChanges = true;
            this.closePartDialogs();
            void this.ensureRolesLoaded();
            this.syncViewerCardGridBindings(viewer, true);
        } else {
            cfg.layoutMode = 'golden-layout';
            if (this.draftCardGrid) {
                cfg.cardGrid = this.draftCardGrid;
            }
            this.CurrentLayoutMode = 'golden-layout';
            this.EditTarget = 'personal';
            this.WidgetGalleryOpen = false;
            this.hasCardGridDraftChanges = true;
            this.layoutModeChangedInSession = true;
            viewer.UserRoleIds = [];
            viewer.UserOverrides = null;

            const savedConfigSnapshot = this.editBaseline?.UIConfigDetails ?? dashboard.UIConfigDetails;
            dashboard.UIConfigDetails = JSON.stringify(cfg);
            try {
                await viewer.ReloadFromSaved(dashboard);
            } finally {
                dashboard.UIConfigDetails = savedConfigSnapshot;
            }
            viewer.IsEditing = true;
            viewer.HasUnsavedChanges = true;
        }

        this.refreshLayerBarState();
        this.ConfigChanged.emit();
        SafeDetectChanges(this.cdr);
    }

    // ── Admin Layer Target Switching & Role Management ────────
    /** Switches the active Card Grid editing target (`'personal' | 'global' | 'role'`). */
    public OnEditTargetChange(target: DashboardLayerEditTarget): void {
        if (!this.IsCardGridMode || !this.CanEdit || !this.IsEditing || this.IsSaving) return;
        this.EditTarget = target;
        if (target === 'role') {
            void this.ensureRolesLoaded().then(() => {
                if (!this.SelectedRoleId && this.AvailableRoles.length > 0) {
                    this.SelectedRoleId = this.AvailableRoles[0].RoleId;
                }
                if (this.viewer) {
                    this.syncViewerCardGridBindings(this.viewer, true);
                }
                this.refreshLayerBarState();
                SafeDetectChanges(this.cdr);
            });
        }
        if (this.viewer) {
            this.syncViewerCardGridBindings(this.viewer, true);
        }
        this.refreshLayerBarState();
        SafeDetectChanges(this.cdr);
    }

    /** Selects a role in the Role Layout dropdown and previews its layout on the canvas. */
    public OnRoleSelected(roleId: string): void {
        if (!this.IsCardGridMode || !this.CanEdit || !this.IsEditing) return;
        this.SelectedRoleId = roleId.trim() || null;
        if (this.viewer) {
            this.syncViewerCardGridBindings(this.viewer, true);
        }
        this.refreshLayerBarState();
        SafeDetectChanges(this.cdr);
    }

    /** Creates a new Role Layout by copying Org Default (`cardGrid.globalLayout`). */
    public OnCreateRoleLayout(event: { RoleId: string; RoleName: string }): void {
        if (!this.IsCardGridMode || !this.CanEdit || !this.IsEditing || this.IsSaving) return;
        const nextCardGrid = CreateRoleLayoutFromGlobal(this.activeCardGridConfig(), event.RoleId, event.RoleName);
        this.SelectedRoleId = event.RoleId;
        this.commitBaseCardGridDraft(nextCardGrid);
        MJNotificationService.Instance.CreateSimpleNotification(
            `Created role layout for "${event.RoleName}" from Org Default. Save to publish.`,
            'success',
            3000,
        );
    }

    /** Deletes an existing Role Layout so members of that role fall back to Org Default. */
    public OnDeleteRoleLayout(roleId: string): void {
        if (!this.IsCardGridMode || !this.CanEdit || !this.IsEditing || this.IsSaving) return;
        const roleName = this.SelectedRoleName || roleId;
        const nextCardGrid = DeleteRoleLayout(this.activeCardGridConfig(), roleId);
        this.commitBaseCardGridDraft(nextCardGrid);
        MJNotificationService.Instance.CreateSimpleNotification(
            `Removed role layout for "${roleName}". Save to publish.`,
            'info',
            3000,
        );
    }

    /** Updates a Role Layout's priority rank (higher priority wins when a user has multiple roles). */
    public OnRolePriorityChanged(event: { RoleId: string; Priority: number }): void {
        if (!this.IsCardGridMode || !this.CanEdit || !this.IsEditing || this.IsSaving) return;
        const nextCardGrid = UpdateRoleLayoutPriority(this.activeCardGridConfig(), event.RoleId, event.Priority);
        this.commitBaseCardGridDraft(nextCardGrid);
    }

    /** True when the Card Grid layout width toggle should be disabled (role selected without a custom layout yet). */
    public get IsLayoutWidthDisabled(): boolean {
        return this.IsEditing && this.CanEdit && this.EditTarget === 'role' && !this.SelectedRoleHasLayout;
    }

    /** Updates the Card Grid horizontal container width (`'standard' | 'full'`) on the active editing layer. */
    public async OnLayoutWidthChange(layoutWidth: CardGridLayoutWidth): Promise<void> {
        if (!this.IsCardGridMode || this.IsSaving) return;
        const cardGrid = this.activeCardGridConfig();
        if (!cardGrid) return;

        if (this.isEditingAdminBaseLayer()) {
            const target = this.EditTarget === 'role' ? 'role' : 'global';
            const nextCardGrid = SetBaseLayerLayoutWidth(cardGrid, target, this.SelectedRoleId, layoutWidth);
            this.commitBaseCardGridDraft(nextCardGrid);
            return;
        }

        const nextOverrides = SetCardGridUserLayoutWidth(
            cardGrid,
            this.personalOverrides,
            layoutWidth,
            this.currentUserRoleIds(),
        );
        await this.persistPersonalOverrides(nextOverrides);
    }

    /** Toggles `locked` on a base placement inside Org Default or the selected Role Layout. */
    public OnTogglePlacementLock(placementId: string): void {
        if (!this.IsCardGridMode || !this.CanEdit || !this.IsEditing || this.IsSaving) return;
        if (this.EditTarget === 'personal') return;
        if (this.EditTarget === 'role' && !this.SelectedRoleHasLayout) return;

        const nextCardGrid = ToggleBasePlacementLock(
            this.activeCardGridConfig(),
            this.EditTarget,
            this.SelectedRoleId,
            placementId,
        );
        this.commitBaseCardGridDraft(nextCardGrid);
    }

    // ── Card Grid Canvas Events (Personal & Admin Targets) ────
    /** Handles direct-manipulation card drag-reorder (including optional 2D row breaks & rebalanced colSpans) from `<mj-dashboard-viewer>`. */
    public async OnCardGridPlacementReordered(event: {
        placementId: string;
        targetIndex: number;
        orderedIds: string[];
        startNewRowOverrides?: Record<string, boolean>;
        colSpanOverrides?: Record<string, number>;
    }): Promise<void> {
        if (!this.IsCardGridMode || this.IsSaving) return;
        const cardGrid = this.activeCardGridConfig();
        if (!cardGrid) return;

        if (this.isEditingAdminBaseLayer()) {
            const target = this.EditTarget === 'role' ? 'role' : 'global';
            const nextCardGrid = ReorderBasePlacements(
                cardGrid,
                target,
                this.SelectedRoleId,
                event.orderedIds,
                event.startNewRowOverrides,
                event.colSpanOverrides,
            );
            this.commitBaseCardGridDraft(nextCardGrid);
            return;
        }

        const res = ApplyCardGridReorderOrder(
            cardGrid,
            this.personalOverrides,
            event.orderedIds,
            this.currentUserRoleIds(),
            event.startNewRowOverrides,
            event.colSpanOverrides,
        );
        if (res.Applied || event.startNewRowOverrides || event.colSpanOverrides) {
            const merged = ApplyStartNewRowOverridesToUserOverrides(
                res.Applied ? res.Overrides : this.personalOverrides,
                event.startNewRowOverrides,
            );
            await this.persistPersonalOverrides(merged);
        }
    }

    /** Handles direct-manipulation 2D card resize (`colSpan`, optional `rowSpan`, and optional `heightPx`) from `<mj-dashboard-viewer>`. */
    public async OnCardGridPlacementResized(event: {
        placementId: string;
        colSpan: number;
        rowSpan?: number;
        heightPx?: number | null;
    }): Promise<void> {
        if (!this.IsCardGridMode || this.IsSaving) return;
        const cardGrid = this.activeCardGridConfig();
        if (!cardGrid) return;

        if (this.isEditingAdminBaseLayer()) {
            const target = this.EditTarget === 'role' ? 'role' : 'global';
            const nextCardGrid = ResizeBasePlacement(
                cardGrid,
                target,
                this.SelectedRoleId,
                event.placementId,
                event.colSpan,
                event.rowSpan,
                event.heightPx,
            );
            this.commitBaseCardGridDraft(nextCardGrid);
            return;
        }

        const res = ApplyCardGridPlacementOverride(
            cardGrid,
            this.personalOverrides,
            {
                placementId: event.placementId,
                colSpan: event.colSpan,
                ...(event.rowSpan !== undefined ? { rowSpan: event.rowSpan } : {}),
                ...(event.heightPx !== undefined ? { heightPx: event.heightPx } : {}),
            },
            this.currentUserRoleIds(),
        );
        if (res.Applied) {
            await this.persistPersonalOverrides(res.Overrides);
        }
    }

    /** Handles widget drop from the inline Widget Gallery onto the Card Grid canvas. */
    public async OnCardGridWidgetDropped(event: { widgetId: string; targetIndex: number }): Promise<void> {
        const widget = this.DiscoveredWidgets.find(w => w.WidgetId === event.widgetId);
        if (!widget) return;
        await this.AddWidgetFromGallery(widget);
    }

    /** Handles "Done" click on `<mj-dashboard-viewer>`'s Card Grid floating bar. */
    public OnCardGridDoneCustomizing(): void {
        if (this.IsCustomizingPersonal) {
            this.TogglePersonalCustomizeMode();
        } else if (this.IsEditing && this.EditTarget === 'personal' && !this.HasUnsavedChanges) {
            this.CancelEdit();
        }
    }

    /**
     * Resets ONLY the current user's personal Card Grid overrides in `MJ: Dashboard User States`
     * (never touches Org Default or Role Layouts), optionally saving a snapshot first.
     */
    public async ResetPersonalOverrides(event?: ConfirmResetOverridesEvent): Promise<void> {
        if (!this.IsCardGridMode || this.IsSaving || !this._dashboard) return;
        const cardGrid = this.activeCardGridConfig();
        const resetResult = ResetCardGridToDefault(cardGrid, {
            userRoleIds: this.currentUserRoleIds(),
            surface: cardGrid?.surface ?? 'dashboard',
            existingOverrides: this.personalOverrides,
        });

        let nextVersions = this.SavedVersions;
        const shouldSaveSnapshot = event?.SaveSnapshot === true && this.OverrideBreakdown.HasCustomizations;
        if (shouldSaveSnapshot) {
            const snapshotName = event.SnapshotName.trim() || BuildDefaultSnapshotName(true);
            nextVersions = AppendLayoutVersion(this.SavedVersions, {
                name: snapshotName,
                autoSaved: !event.SnapshotName.trim(),
                summary: FormatVersionChangeSummary(this.OverrideBreakdown),
                overlay: this.personalOverrides,
            });
        }

        await CleanupPlacementsUserState(
            resetResult.ClearedPlacementIds,
            this._dashboard.ID,
            this.ProviderToUse,
        );
        this.personalOverrides = resetResult.EmptyOverrides;
        this.SavedVersions = nextVersions;
        this.ActiveVersionId = null;

        await SaveDashboardCardGridUserState(
            this._dashboard.ID,
            {
                overlay: this.personalOverrides,
                versions: this.SavedVersions,
                activeVersionId: null,
                updatedAt: new Date().toISOString(),
            },
            this.ProviderToUse,
        );

        if (this.viewer) {
            this.syncViewerCardGridBindings(this.viewer, true);
        }
        this.refreshLayerBarState();
        const baseLabel = this.BaseScope === 'role' ? `Role (${this.BaseRoleName})` : 'Org Default';
        MJNotificationService.Instance.CreateSimpleNotification(
            shouldSaveSnapshot
                ? `Saved snapshot & reset your layout to ${baseLabel}.`
                : `Reset your layout to ${baseLabel}.`,
            'info',
            3000,
        );
        SafeDetectChanges(this.cdr);
    }

    /** Saves a named snapshot of the user's current personal layout to `MJ: Dashboard User States`. */
    public async OnSaveVersionRequested(rawName: string): Promise<void> {
        if (!this.IsCardGridMode || this.IsSaving || !this._dashboard) return;
        const name = rawName.trim() || BuildDefaultSnapshotName(false);
        const summary = FormatVersionChangeSummary(this.OverrideBreakdown);
        const nextVersions = AppendLayoutVersion(this.SavedVersions, {
            name,
            autoSaved: false,
            summary,
            overlay: this.personalOverrides,
        });
        this.SavedVersions = nextVersions;
        this.ActiveVersionId = nextVersions[0]?.id ?? null;

        await SaveDashboardCardGridUserState(
            this._dashboard.ID,
            {
                overlay: this.personalOverrides,
                versions: this.SavedVersions,
                activeVersionId: this.ActiveVersionId,
                updatedAt: new Date().toISOString(),
            },
            this.ProviderToUse,
        );
        MJNotificationService.Instance.CreateSimpleNotification(`Saved layout snapshot "${name}".`, 'success', 2500);
        SafeDetectChanges(this.cdr);
    }

    /** Restores a previously saved personal layout snapshot from `MJ: Dashboard User States`. */
    public async OnRestoreVersionRequested(versionId: string): Promise<void> {
        if (!this.IsCardGridMode || this.IsSaving || !this._dashboard) return;
        const match = FindLayoutVersion(this.SavedVersions, versionId);
        if (!match) return;
        this.ActiveVersionId = match.id;
        await this.persistPersonalOverrides(CloneCardGridOverrides(match.overlay), false);
        MJNotificationService.Instance.CreateSimpleNotification(`Restored layout "${match.name}".`, 'success', 2500);
    }

    /** Deletes a saved personal layout snapshot from `MJ: Dashboard User States`. */
    public async OnDeleteVersionRequested(versionId: string): Promise<void> {
        if (!this.IsCardGridMode || this.IsSaving || !this._dashboard) return;
        this.SavedVersions = RemoveLayoutVersion(this.SavedVersions, versionId);
        if (this.ActiveVersionId === versionId) {
            this.ActiveVersionId = null;
        }
        await SaveDashboardCardGridUserState(
            this._dashboard.ID,
            {
                overlay: this.personalOverrides,
                versions: this.SavedVersions,
                activeVersionId: this.ActiveVersionId,
                updatedAt: new Date().toISOString(),
            },
            this.ProviderToUse,
        );
        SafeDetectChanges(this.cdr);
    }

    /** Restores a hidden unlocked base placement in the user's personal layer. */
    public async RestoreHiddenPlacement(placementId: string): Promise<void> {
        if (!this.IsCardGridMode || this.IsSaving) return;
        const cardGrid = this.activeCardGridConfig();
        if (!cardGrid) return;
        const res = ApplyCardGridPlacementOverride(
            cardGrid,
            this.personalOverrides,
            { placementId, hidden: false },
            this.currentUserRoleIds(),
        );
        if (res.Applied) {
            await this.persistPersonalOverrides(res.Overrides);
        }
    }

    // ── Modal Widget Gallery (`+ Add Widget`) ────────────────
    private widgetGalleryRequestSeq = 0;
    /** 8s upper bound on runtime `MJ: Components` widget discovery so slow backends never stall the modal spinner while compiled widgets are already shown. */
    private static readonly WIDGET_DISCOVERY_TIMEOUT_MS = 8000;

    @HostListener('document:keydown.escape')
    public OnEditorEscapeKey(): void {
        if (this.WidgetGalleryOpen) {
            void this.ToggleWidgetGallery(false);
        }
    }

    /** Opens or collapses the Dashboard Studio left-rail Parts Palette and persists preference via `UserInfoEngine`. */
    public async TogglePartPalette(open?: boolean): Promise<void> {
        if (this.IsSaving) return;
        const next = open !== undefined ? open : !this.PartPaletteOpen;
        this.PartPaletteOpen = next;
        this.persistPalettePreference(next);
        if (next) {
            await this.ensureDiscoveredWidgetsLoaded();
        } else {
            SafeDetectChanges(this.cdr);
        }
    }

    /** Opens or closes the Unified Part Gallery modal (for BOTH Card Grid and Golden Layout) and discovers parts when opened. */
    public async ToggleWidgetGallery(open?: boolean): Promise<void> {
        if (this.IsSaving) return;
        if (this.IsCardGridMode) {
            if (!this.IsEditing && !this.IsCustomizingPersonal) {
                this.TogglePersonalCustomizeMode();
            }
        } else if (!this.IsEditing) {
            if (!this.EnterEditMode()) return;
        }
        const next = open !== undefined ? open : !this.WidgetGalleryOpen;
        this.WidgetGalleryOpen = next;
        if (this.viewer) {
            this.viewer.CardGridCatalogOpen = next;
        }
        if (!next) {
            this.widgetGalleryRequestSeq++;
            this.WidgetGalleryLoading = false;
            SafeDetectChanges(this.cdr);
            return;
        }

        await this.ensureDiscoveredWidgetsLoaded();
    }

    private async ensureDiscoveredWidgetsLoaded(): Promise<void> {
        const reqSeq = ++this.widgetGalleryRequestSeq;

        // Synchronously seed compiled Angular parts so the gallery/palette is never empty/0 available.
        if (this.DiscoveredWidgets.length === 0) {
            const compiled = DiscoverCompiledWidgets(BaseDashboardPart)
                .filter(widget => widget.SupportedSurfaces.includes('dashboard'));
            if (compiled.length > 0) {
                this.DiscoveredWidgets = compiled;
            }
        }

        this.WidgetGalleryLoading = this.DiscoveredWidgets.length === 0;
        SafeDetectChanges(this.cdr);

        let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
        try {
            const timeoutPromise = new Promise<null>(resolve => {
                timeoutHandle = setTimeout(() => resolve(null), DashboardEditorComponent.WIDGET_DISCOVERY_TIMEOUT_MS);
            });
            const discovered = await Promise.race([
                DiscoverPluggableWidgets(this.ProviderToUse, 'dashboard'),
                timeoutPromise,
            ]);
            if (reqSeq !== this.widgetGalleryRequestSeq) return;
            if (discovered !== null) {
                this.DiscoveredWidgets = discovered;
            } else if (this.DiscoveredWidgets.length === 0) {
                this.DiscoveredWidgets = DiscoverCompiledWidgets(BaseDashboardPart)
                    .filter(widget => widget.SupportedSurfaces.includes('dashboard'));
            }
        } catch (err) {
            LogError(`Dashboard Part Gallery discovery failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            if (timeoutHandle !== null) {
                clearTimeout(timeoutHandle);
            }
            if (reqSeq === this.widgetGalleryRequestSeq) {
                this.WidgetGalleryLoading = false;
                SafeDetectChanges(this.cdr);
            }
        }
    }

    private restoreSavedPalettePreference(): void {
        try {
            const store = ResolveUserInfoStore(this.ProviderToUse);
            if (!store) return;
            const saved = store.GetSetting(EDITOR_PALETTE_OPEN_SETTING_KEY);
            if (saved === 'true') {
                this.PartPaletteOpen = true;
                void this.ensureDiscoveredWidgetsLoaded();
            }
        } catch {
            // Unloaded or stubbed UserInfoEngine in stripped tests -> default collapsed
        }
    }

    private persistPalettePreference(open: boolean): void {
        try {
            const provider = this.ProviderToUse;
            const store = ResolveUserInfoStore(provider);
            const user = provider?.CurrentUser;
            if (!store || !user || typeof provider.GetEntityObject !== 'function') return;
            store.SetSettingDebounced(EDITOR_PALETTE_OPEN_SETTING_KEY, open ? 'true' : 'false', user);
        } catch {
            // Non-fatal preference persistence failure
        }
    }

    /** True when the component part is already present on the active canvas (Card Grid active layer or Golden Layout). */
    public IsWidgetAddedInActiveLayer(widget: WidgetDiscoveryMetadata): boolean {
        const matchesWidget = (ref: { compiledWidgetClassName?: string; driverClass?: string; componentName?: string; componentNamespace?: string | null }): boolean => {
            if (widget.Kind === 'compiled-angular') {
                const target = widget.CompiledWidgetClassName?.trim().toLowerCase();
                if (!target) return false;
                const candidate = (ref.compiledWidgetClassName ?? ref.driverClass ?? '').trim().toLowerCase();
                return candidate === target;
            }
            return ref.componentName === widget.Name
                && (ref.componentNamespace ?? null) === (widget.Namespace ?? null);
        };

        if (!this.IsCardGridMode) {
            const panels = this.viewer?.GetAllPanels() ?? [];
            return panels.some(panel => panel.config?.type === 'Component' && matchesWidget({
                compiledWidgetClassName: typeof panel.config['compiledWidgetClassName'] === 'string' ? panel.config['compiledWidgetClassName'] : undefined,
                driverClass: typeof panel.config['driverClass'] === 'string' ? panel.config['driverClass'] : undefined,
                componentName: typeof panel.config['componentName'] === 'string' ? panel.config['componentName'] : undefined,
                componentNamespace: typeof panel.config['componentNamespace'] === 'string' ? panel.config['componentNamespace'] : null,
            }));
        }

        const cardGrid = this.activeCardGridConfig();
        if (!cardGrid) return false;
        if (this.isEditingAdminBaseLayer()) {
            const placements = this.EditTarget === 'role'
                ? (cardGrid.roleLayouts?.find(rl => UUIDsEqual(rl.roleId, this.SelectedRoleId))?.placements ?? [])
                : (cardGrid.globalLayout?.placements ?? []);
            return placements.some(p => matchesWidget(p.widgetRef));
        }

        return (this.personalOverrides.addedPlacements ?? []).some(p => matchesWidget(p.widgetRef));
    }

    /** Updates the search query in the Card Grid Part Gallery. */
    public OnWidgetGallerySearchChange(query: string): void {
        this.WidgetGallerySearch = query;
        SafeDetectChanges(this.cdr);
    }

    /** Switches the owning-application filter pill in the Card Grid Part Gallery. */
    public SetWidgetGalleryAppFilter(appKey: string): void {
        this.WidgetGalleryAppFilter = appKey;
        SafeDetectChanges(this.cdr);
    }

    /** Toggles the collapsed-by-default Advanced Filters row in the Card Grid Part Gallery. */
    public ToggleWidgetGalleryAdvanced(): void {
        this.WidgetGalleryAdvancedOpen = !this.WidgetGalleryAdvancedOpen;
        SafeDetectChanges(this.cdr);
    }

    /** Switches the execution-type filter inside the Advanced Filters row. */
    public SetWidgetGalleryFilter(filterKind: EditorWidgetGalleryFilter): void {
        this.WidgetGalleryFilter = filterKind;
        SafeDetectChanges(this.cdr);
    }

    /** Resolves the display label (`ApplicationName` or `'Custom'`) for a Part Gallery card badge. */
    public GetGalleryPartAppLabel(widget: WidgetDiscoveryMetadata): string {
        return ResolvePartGalleryAppLabel(widget);
    }

    /** Resolves the Font Awesome icon class for a Part Gallery card's application badge. */
    public GetGalleryPartAppIcon(widget: WidgetDiscoveryMetadata): string {
        return ResolvePartGalleryAppIcon(widget);
    }

    /** Resolves the normalized application pill key for a Part Gallery card. */
    public GetGalleryPartAppKey(widget: WidgetDiscoveryMetadata): string {
        return ResolvePartGalleryAppKey(widget);
    }

    /** Starts dragging a widget card from the Widget Gallery onto the canvas. */
    public OnGalleryWidgetDragStart(event: DragEvent, widget: WidgetDiscoveryMetadata): void {
        if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'copy';
            event.dataTransfer.setData('application/x-mj-widget-id', widget.WidgetId);
            event.dataTransfer.setData('text/plain', widget.Title);
        }
    }

    /**
     * Routes a `Data & Views` card click (`Entity View`, `Saved Query`, `AI Artifact`, `Web Page`) from
     * the Unified Part Gallery smoothly into `<mj-dashboard-part-dialog Mode="add">` pre-selected to that
     * part type — works identically for BOTH Card Grid and Golden Layout canvases.
     */
    public AddDataViewPartFromGallery(item: PartGalleryBuiltInPartItem): void {
        if (this.IsSaving) return;
        this.WidgetGalleryOpen = false;
        if (this.viewer) {
            this.viewer.CardGridCatalogOpen = false;
        }
        this.OpenAddPartDialog(item.PartTypeName);
    }

    /** Adds a discovered App/Custom component part to whichever canvas is active (Card Grid OR Golden Layout). */
    public async AddWidgetFromGallery(widget: WidgetDiscoveryMetadata): Promise<void> {
        if (this.IsSaving) return;
        const needsImmediateConfig = HasRequiredPropsWithoutDefaults(widget);

        if (!this.IsCardGridMode) {
            const componentPartType = this.PartTypes.find(pt => pt.Name.trim().toLowerCase() === 'component');
            if (!componentPartType) {
                MJNotificationService.Instance.CreateSimpleNotification(
                    'The Component part type is not registered in this environment.',
                    'error',
                    3000,
                );
                return;
            }
            const panelConfig = BuildComponentPanelConfigFromWidget(widget);
            let addedPanelId: string | null = null;
            await this.applyPartChange('Could not add the part', async v => {
                addedPanelId = await v.AddPanel(
                    componentPartType.ID,
                    panelConfig,
                    widget.Title || widget.Name,
                    widget.Icon || componentPartType.Icon || undefined,
                );
            });
            if (addedPanelId && needsImmediateConfig) {
                this.WidgetGalleryOpen = false;
                this.openEditPartDialog(addedPanelId);
            } else {
                SafeDetectChanges(this.cdr);
            }
            return;
        }

        const cardGrid = this.activeCardGridConfig();
        if (!cardGrid) return;

        if (this.IsEditing && this.CanEdit && this.EditTarget === 'role' && !this.SelectedRoleHasLayout) {
            MJNotificationService.Instance.CreateSimpleNotification(
                'Create the role layout first before adding parts to it.',
                'info',
                3000,
            );
            return;
        }

        if (this.isEditingAdminBaseLayer()) {
            const target = this.EditTarget === 'role' ? 'role' : 'global';
            const res = AddWidgetToBaseLayout(cardGrid, target, this.SelectedRoleId, widget);
            if (res.Placement) {
                this.commitBaseCardGridDraft(res.CardGrid);
                if (needsImmediateConfig) {
                    this.WidgetGalleryOpen = false;
                    if (this.viewer) this.viewer.CardGridCatalogOpen = false;
                    this.openEditPartDialog(res.Placement.placementId);
                }
            }
            return;
        }

        const res = AddCardGridUserWidget(cardGrid, this.personalOverrides, widget, {
            UserRoleIds: this.currentUserRoleIds(),
            Surface: cardGrid.surface ?? 'dashboard',
        });
        if (res.Applied) {
            await this.persistPersonalOverrides(res.Overrides);
            if (res.Placement && needsImmediateConfig) {
                this.WidgetGalleryOpen = false;
                if (this.viewer) this.viewer.CardGridCatalogOpen = false;
                this.openEditPartDialog(res.Placement.placementId);
            }
        }
    }

    /** Reads the value of an input event safely without casting to `any`. */
    public ReadInputValue(event: Event): string {
        return (event.target as HTMLInputElement | null)?.value ?? '';
    }

    // ── Save ──────────────────────────────────────────────────
    /**
     * Saves the name, description and layout, then leaves edit mode. An empty name is never saved: the
     * previous name is kept. When the save fails, the editor stays in edit mode (see onSaveFailed). One
     * Save runs at a time (see IsSaving).
     */
    public async SaveDashboard(): Promise<void> {
        await this.saveAndLeaveEditMode();
    }

    /**
     * Saves like SaveDashboard. Returns null when saved, also when the editor shows another dashboard by
     * the time the viewer has saved; else why not. Outside edit mode it saves the dashboard's own name and
     * description. `overrides` replace the fields first. While a Save runs it refuses at once and leaves
     * the fields as they are.
     */
    public async Save(overrides: DashboardSaveOverrides = {}): Promise<string | null> {
        if (this.IsSaving) return DASHBOARD_SAVE_IN_PROGRESS;
        const dashboard = this._dashboard;
        if (dashboard && !this.IsEditing) {
            this.EditingName = dashboard.Name;
            this.EditingDescription = dashboard.Description || '';
        }
        if (overrides.Name !== undefined) this.EditingName = overrides.Name;
        if (overrides.Description !== undefined) this.EditingDescription = overrides.Description;
        return this.saveAndLeaveEditMode();
    }

    /**
     * The work of SaveDashboard and Save. Returns null when saved, else why not: no dashboard is open, a
     * Save runs, another save of the dashboard object runs (see stopWhileSavedElsewhere), the user kept
     * editing rather than replace a save made elsewhere, the editor showed another dashboard before the
     * viewer saved, or the save failed (the user has seen that reason). A Save belongs to the viewer it
     * started with: once the editor shows another dashboard, the Save changes nothing in the editor and
     * leaves IsSaving to that dashboard. A save the viewer already made still returns null. See
     * prepareSave for the steps before the viewer saves.
     */
    private async saveAndLeaveEditMode(): Promise<string | null> {
        const dashboard = this._dashboard;
        const viewer = this.viewer;
        if (!dashboard || !viewer) return 'No dashboard is open.';
        if (this.IsSaving) return DASHBOARD_SAVE_IN_PROGRESS;
        const savingElsewhere = this.stopWhileSavedElsewhere(dashboard);
        if (savingElsewhere) return savingElsewhere;
        this.IsSaving = true;
        SafeDetectChanges(this.cdr);
        try {
            const stopped = await this.prepareSave(dashboard, viewer);
            if (stopped) return stopped;
            this.syncDraftConfigIntoViewer(viewer);
            if (!await viewer.save()) return this.onSaveFailed(dashboard);
            if (viewer === this.viewer) this.leaveEditModeAfterSave(viewer);
            return null;
        } catch (error) {
            return this.onSaveFailed(dashboard, error);
        } finally {
            if (viewer === this.viewer) {
                this.IsSaving = false;
                SafeDetectChanges(this.cdr);
            }
        }
    }

    /** Ensures `viewer.getConfig()` carries the latest Card Grid mode & base layer draft before `viewer.save()`. */
    private syncDraftConfigIntoViewer(viewer: DashboardViewerComponent): void {
        const cfg = typeof viewer.getConfig === 'function' ? viewer.getConfig() : null;
        if (!cfg) return;
        if (this.CurrentLayoutMode === 'card-grid') {
            cfg.layoutMode = 'card-grid';
            cfg.cardGrid = this.draftCardGrid ?? BuildDefaultCardGridConfig(cfg);
        } else if (this.layoutModeChangedInSession) {
            cfg.layoutMode = 'golden-layout';
            if (this.draftCardGrid) {
                cfg.cardGrid = this.draftCardGrid;
            }
        }
    }

    /**
     * The steps of a Save before the viewer saves. It asks first when the dashboard was saved elsewhere
     * since this edit began. Then it takes the screenshot and writes it, the name and the description to
     * the dashboard; the fields are read after the screenshot, so a name typed meanwhile is saved. Returns
     * why the Save stops, or null to save. When the editor shows another dashboard after a step, or another
     * save of the dashboard object started meanwhile, it stops and writes nothing.
     */
    private async prepareSave(dashboard: MJDashboardEntity, viewer: DashboardViewerComponent): Promise<string | null> {
        const replace = !this.savedElsewhereSinceEditStart() || await this.confirmOverwrite();
        if (viewer !== this.viewer) return DASHBOARD_CHANGED_BEFORE_SAVE;
        if (!replace) return KEPT_EDITING;
        // The screenshot goes on the dashboard (Thumbnail), so this same Save stores the picture the
        // dashboard cards show. A failed Save reverts it with the other fields.
        const thumbnail = await this.takeDashboardThumbnail(viewer);
        if (viewer !== this.viewer) return DASHBOARD_CHANGED_BEFORE_SAVE;
        const savingElsewhere = this.stopWhileSavedElsewhere(dashboard);
        if (savingElsewhere) return savingElsewhere;
        if (thumbnail !== undefined) dashboard.Thumbnail = thumbnail;
        this.restoreEmptyName();
        dashboard.Name = this.EditingName;
        dashboard.Description = this.EditingDescription;
        return null;
    }

    /**
     * When another save of the dashboard object runs (Home's rename, for example), tells the user and returns why this
     * Save stops: BaseEntity's Save would join that save and write none of this Save's changes. The editor stays in edit
     * mode with the user's changes. Null when no other save runs.
     */
    private stopWhileSavedElsewhere(dashboard: MJDashboardEntity): string | null {
        if (!dashboard.IsSaving) return null;
        const message = `"${dashboard.Name}" is being saved elsewhere. Save again in a moment.`;
        MJNotificationService.Instance.CreateSimpleNotification(message, 'info', 3000);
        return message;
    }

    /** Leaves edit mode after a successful save. A Save outside edit mode (an agent's request) emits no EditingChange. */
    private leaveEditModeAfterSave(viewer: DashboardViewerComponent): void {
        const wasEditing = this.IsEditing;
        this.IsEditing = false;
        this.IsCustomizingPersonal = false;
        this.WidgetGalleryOpen = false;
        this.PartPaletteOpen = false;
        this.EditTarget = 'personal';
        this.hasCardGridDraftChanges = false;
        this.layoutModeChangedInSession = false;
        this.editSession++;
        this.closePartDialogs();
        viewer.IsEditing = false;
        if (this.CurrentLayoutMode === 'card-grid') {
            this.syncViewerCardGridBindings(viewer, true);
        }
        this.refreshLayerBarState();
        SafeDetectChanges(this.cdr);
        if (wasEditing) this.EditingChange.emit(false);
        if (this._dashboard) {
            this.scheduleViewModeThumbnailCapture(this._dashboard, true);
        }
    }

    /**
     * Captures a clean View-Mode last-render thumbnail (debounced, throttled once per dashboard per session,
     * never while editing, and skipped when the body has zero dimensions such as in headless jsdom).
     * Persists into `MJ: Dashboard User States` (`UserState.lastRenderThumbnail`), and when the user can edit
     * with no personal overrides and the dashboard thumbnail is missing/stale, updates `MJ: Dashboards.Thumbnail`.
     */
    private scheduleViewModeThumbnailCapture(dashboard: MJDashboardEntity, forceRecapture: boolean): void {
        this.cancelViewModeThumbnailCapture();
        if (this.IsEditing || this.IsCustomizingPersonal || this.IsSaving) return;
        const normalizedId = dashboard.ID?.trim().toLowerCase();
        if (!normalizedId) return;
        if (!forceRecapture && this.capturedThumbnailDashboardIds.has(normalizedId)) return;

        const bodyEl = this.bodyRef?.nativeElement;
        if (!bodyEl) return;
        const rect = bodyEl.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;

        this.viewThumbnailTimer = setTimeout(() => {
            this.viewThumbnailTimer = null;
            void this.captureViewModeThumbnailNow(dashboard, normalizedId);
        }, VIEW_THUMBNAIL_DEBOUNCE_MS);
    }

    private cancelViewModeThumbnailCapture(): void {
        if (this.viewThumbnailTimer !== null) {
            clearTimeout(this.viewThumbnailTimer);
            this.viewThumbnailTimer = null;
        }
    }

    /** Runs a single non-blocking View-Mode thumbnail capture for gallery previews. */
    public async CaptureViewModeThumbnail(): Promise<string | null> {
        const dashboard = this._dashboard;
        if (!dashboard || this.IsEditing || this.IsCustomizingPersonal || this.IsSaving) return null;
        const normalizedId = dashboard.ID?.trim().toLowerCase();
        if (!normalizedId) return null;
        return this.captureViewModeThumbnailNow(dashboard, normalizedId);
    }

    private async captureViewModeThumbnailNow(dashboard: MJDashboardEntity, normalizedId: string): Promise<string | null> {
        if (this._dashboard !== dashboard || this.IsEditing || this.IsCustomizingPersonal || this.IsSaving) {
            return null;
        }
        const bodyEl = this.bodyRef?.nativeElement;
        if (!bodyEl) return null;
        const rect = bodyEl.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;

        try {
            const viewer = this.viewer;
            if (!viewer) return null;
            const cfg = typeof viewer.getConfig === 'function' ? viewer.getConfig() : null;
            const hasContent = this.CurrentLayoutMode === 'card-grid'
                ? HasAnyCardGridPlacements(this.draftCardGrid ?? cfg?.cardGrid)
                : ExtractPanelsFromLayout(cfg?.layout ?? null).length > 0;
            if (!hasContent) return null;

            const dataUrl = await this.pinService.CaptureThumbnail(bodyEl, SAVE_SCREENSHOT_TIMEOUT_MS);
            if (!dataUrl || this._dashboard !== dashboard || this.IsEditing || this.IsCustomizingPersonal) {
                return null;
            }
            const previousThumb = ReadCachedDashboardLastRenderThumbnail(
                dashboard.ID,
                this.ProviderToUse.CurrentUser?.ID,
            );
            const previousCapturedMs = previousThumb?.capturedAt ? Date.parse(previousThumb.capturedAt) : NaN;

            this.capturedThumbnailDashboardIds.add(normalizedId);
            await SaveDashboardLastRenderThumbnail(dashboard.ID, dataUrl, this.ProviderToUse);

            // Also refresh shared MJ: Dashboards.Thumbnail for owners/editors with no personal overrides when missing or stale
            if (
                this.CanEdit
                && !this.OverrideBreakdown.HasCustomizations
                && !this.IsSaving
                && !dashboard.IsSaving
                && this.shouldUpdateSharedDashboardThumbnail(dashboard, previousCapturedMs)
            ) {
                dashboard.Thumbnail = dataUrl;
                try {
                    await dashboard.Save();
                } catch {
                    // Non-blocking background refresh — ignore if entity save fails
                }
            }
            return dataUrl;
        } catch {
            return null;
        }
    }

    private shouldUpdateSharedDashboardThumbnail(dashboard: MJDashboardEntity, previousCapturedMs: number): boolean {
        if (!dashboard.Thumbnail?.trim()) return true;
        const updatedAt = dashboard.__mj_UpdatedAt;
        if (updatedAt instanceof Date && Number.isFinite(previousCapturedMs) && updatedAt.getTime() > previousCapturedMs) {
            return true;
        }
        return false;
    }

    /**
     * The dashboard's new Thumbnail: a small screenshot of the dashboard body, or null when the layout has
     * no panels, so the dashboard cards show the icon. Undefined when no screenshot is ready in time (too
     * many elements, no size, or the timeout): the current Thumbnail stays. Never throws.
     */
    private async takeDashboardThumbnail(viewer: DashboardViewerComponent): Promise<string | null | undefined> {
        try {
            const cfg = typeof viewer.getConfig === 'function' ? viewer.getConfig() : null;
            const hasContent = this.CurrentLayoutMode === 'card-grid'
                ? HasAnyCardGridPlacements(this.draftCardGrid ?? cfg?.cardGrid)
                : ExtractPanelsFromLayout(cfg?.layout ?? null).length > 0;
            if (!hasContent) return null;
            return (await this.pinService.CaptureThumbnail(this.BodyElement, SAVE_SCREENSHOT_TIMEOUT_MS)) || undefined;
        } catch (error) {
            LogError(`Dashboard editor: could not take a screenshot of the dashboard: ${errorMessage(error)}`);
            return undefined;
        }
    }

    /** Keeps the previous name when the user leaves the name field empty or with only spaces. */
    public OnNameBlur(): void {
        this.restoreEmptyName();
    }

    /** Puts the saved name back into an empty or spaces-only name field. */
    private restoreEmptyName(): void {
        if (!this.EditingName.trim()) {
            this.EditingName = this._dashboard?.Name || 'Untitled Dashboard';
        }
    }

    /**
     * Handles a save that did not complete. The editor stays in edit mode with the user's changes, the
     * cached dashboard (which other pages read) goes back to its saved values, and the user sees why.
     * Returns the message the user sees.
     */
    private onSaveFailed(dashboard: MJDashboardEntity, error?: unknown): string {
        const reason = this.saveFailureReason(dashboard, error);
        dashboard.Revert();
        LogError(`Dashboard editor: could not save the dashboard: ${reason || 'no reason given'}`);
        const message = reason ? `Could not save the dashboard: ${reason}` : 'Could not save the dashboard';
        MJNotificationService.Instance.CreateSimpleNotification(message, 'error', 5000);
        SafeDetectChanges(this.cdr);
        return message;
    }

    /**
     * Why a save failed: the thrown error, else the viewer's refusal (a broken mapping or wire), else the
     * dashboard's failed save result. Empty when none says.
     */
    private saveFailureReason(dashboard: MJDashboardEntity, error: unknown): string {
        if (error !== undefined) return errorMessage(error);
        if (this.viewer?.LastSaveError) return this.viewer.LastSaveError;
        const latest = dashboard.LatestResult;
        return latest && !latest.Success ? latest.CompleteMessage : '';
    }

    /** Passes a save of the viewer on to the host, with the new name when it changed. */
    private onViewerSaved(saved: MJDashboardEntity): void {
        this.Saved.emit(saved);
        this.reportNameIfChanged(saved.Name);
    }

    /** Emits NameChanged when the saved name differs from the one last reported. An empty name is never reported. */
    private reportNameIfChanged(name: string | null | undefined): void {
        if (!name || name === this.reportedName) return;
        this.reportedName = name;
        this.NameChanged.emit(name);
    }

    // ── Saved elsewhere ───────────────────────────────────────
    /**
     * Follows DashboardEngine's changes to the shown dashboard until the editor is destroyed. A burst of
     * changes is handled once, after the current task.
     */
    private watchSavedDashboard(): void {
        DashboardEngine.Instance.DataChange$.pipe(
            filter(event => this.isChangeToShownDashboard(event)),
            auditTime(0),
            takeUntil(this.destroy$)
        ).subscribe(() => this.onSavedDashboardChanged());
    }

    /** True for a change to the shown dashboard's record, or for a reload of all dashboards. */
    private isChangeToShownDashboard(event: EngineDataChangeEvent): boolean {
        const shown = this._dashboard;
        if (!shown || event.config.EntityName?.trim().toLowerCase() !== DASHBOARDS_ENTITY_NAME.toLowerCase()) {
            return false;
        }
        const affected = event.affectedEntity;
        return !affected || affected === shown || affected.PrimaryKey.Equals(shown.PrimaryKey);
    }

    /**
     * Brings an idle editor in step with the saved dashboard after a change to it, and reports a rename
     * saved elsewhere, also while editing: the host's title follows the saved name, and the name the user
     * typed stays in the field.
     */
    private onSavedDashboardChanged(): void {
        if (!this.IsEditing && this.syncWithSavedDashboard() === 'reloaded') {
            this.ReloadedFromSaved.emit();
        }
        this.reportNameIfChanged((this.savedDashboard() ?? this._dashboard)?.Name);
        SafeDetectChanges(this.cdr);
    }

    /**
     * Brings the shown dashboard in step with DashboardEngine's current copy of it. The viewer rebuilds
     * only when the saved layout differs from the one it shows. When only the copy is new (DashboardEngine
     * reloaded its dashboards), the editor and the viewer take it without a rebuild: a save writes every
     * field of the entity, so saving an old copy would write its old values.
     */
    private syncWithSavedDashboard(): SavedDashboardSync {
        const viewer = this.viewer;
        const saved = this.savedDashboard();
        if (!viewer || !saved) return 'unchanged';
        if (viewer.HasNewerSavedLayout(saved)) {
            this.reloadSavedDashboard();
            return 'reloaded';
        }
        if (saved !== this._dashboard && viewer.UseSavedCopy(saved)) {
            this._dashboard = saved;
            return 'took-copy';
        }
        return 'unchanged';
    }

    /** Shows the saved dashboard in the viewer: DashboardEngine's copy of it when the engine has one. */
    private reloadSavedDashboard(): void {
        const viewer = this.viewer;
        const saved = this.savedDashboard() ?? this._dashboard;
        if (!viewer || !saved) return;

        this._dashboard = saved;
        viewer.ReloadFromSaved(saved).then(() => {
            if (viewer !== this.viewer) return;
            const cfg = typeof viewer.getConfig === 'function' ? viewer.getConfig() : null;
            this.CurrentLayoutMode = ResolveDashboardLayoutMode(cfg);
            this.draftCardGrid = cfg?.cardGrid ? EnsureCardGridGlobalLayout(cfg.cardGrid) : null;
            if (this.CurrentLayoutMode === 'card-grid') {
                this.syncViewerCardGridBindings(viewer, true);
            }
            this.refreshLayerBarState();
            SafeDetectChanges(this.cdr);
        }).catch((error: unknown) => {
            LogError(`Dashboard editor: could not reload the saved dashboard: ${errorMessage(error)}`);
        });
    }

    /** The shown dashboard as DashboardEngine holds it now. Null when the engine does not have it. */
    private savedDashboard(): MJDashboardEntity | null {
        const shown = this._dashboard;
        if (!shown) return null;
        try {
            return DashboardEngine.Instance.Dashboards.find(d => UUIDsEqual(d.ID, shown.ID)) ?? null;
        } catch {
            return null; // the user cannot read the dashboards cache
        }
    }

    /**
     * True when the dashboard was saved elsewhere after the current edit session began: another layout,
     * name or description. False outside edit mode, where no edit session runs.
     */
    private savedElsewhereSinceEditStart(): boolean {
        const saved = this.savedDashboard() ?? this._dashboard;
        const baseline = this.editBaseline;
        if (!this.IsEditing || !saved || !baseline || !this.viewer) return false;
        const layoutSavedElsewhere = this.layoutModeChangedInSession
            ? (saved.UIConfigDetails ?? null) !== baseline.UIConfigDetails
            : this.viewer.HasNewerSavedLayout(saved);
        return layoutSavedElsewhere
            || saved.Name !== baseline.Name
            || (saved.Description ?? '') !== baseline.Description;
    }

    /** Asks whether to replace a save made elsewhere. Resolves true for Save anyway, false for Keep editing. */
    private confirmOverwrite(): Promise<boolean> {
        return this.confirmService.Confirm({
            title: 'Replace changes saved elsewhere?',
            message: 'This dashboard was saved in another place after you started editing. Saving now replaces those changes.',
            type: 'warning',
            confirmText: 'Save anyway',
            cancelText: 'Keep editing',
        });
    }

    // ── Parts ─────────────────────────────────────────────────
    /** Routes the viewer's part requests across BOTH Card Grid and Golden Layout canvases. */
    private onPanelInteraction(event: PanelInteractionEvent): void {
        if (event.interactionType !== 'custom' || this.IsSaving) return;
        const action = event.payload?.['action'];

        // Card Grid placement add, configure, and removal routing
        if (this.IsCardGridMode) {
            if (action === 'add-panel-requested') {
                void this.ToggleWidgetGallery(true);
                return;
            }
            if (action === 'configure-part-requested' && event.panelId) {
                if (!this.IsEditing && !this.IsCustomizingPersonal) {
                    this.TogglePersonalCustomizeMode();
                }
                this.openEditPartDialog(event.panelId);
                return;
            }
            if (action === 'remove-part-requested' && event.panelId) {
                void this.handleCardGridPlacementRemove(event.panelId);
                return;
            }
            return;
        }

        if (!this.IsEditing && (action !== 'add-panel-requested' || !this.EnterEditMode())) return;
        switch (action) {
            case 'add-panel-requested':
                void this.ToggleWidgetGallery(true);
                break;
            case 'configure-part-requested':
                this.openEditPartDialog(event.panelId);
                break;
            case 'remove-part-requested':
                void this.confirmRemovePart(event.panelId);
                break;
        }
    }

    /** Removes a placement from the active base layer (Admin) or hides/removes it in the personal layer. */
    private async handleCardGridPlacementRemove(placementId: string): Promise<void> {
        const cardGrid = this.activeCardGridConfig();
        if (!cardGrid) return;

        if (this.isEditingAdminBaseLayer()) {
            const target = this.EditTarget === 'role' ? 'role' : 'global';
            const nextCardGrid = RemoveBasePlacement(cardGrid, target, this.SelectedRoleId, placementId);
            this.commitBaseCardGridDraft(nextCardGrid);
            return;
        }

        const isUserAdded = (this.personalOverrides.addedPlacements ?? []).some(p => p.placementId === placementId);
        if (isUserAdded) {
            const removed = RemoveCardGridUserWidget(this.personalOverrides, placementId);
            if (removed.Removed) {
                await this.persistPersonalOverrides(removed.Overrides);
                await CleanupPlacementUserState(placementId, this._dashboard?.ID, this.ProviderToUse);
            }
            return;
        }

        const res = ApplyCardGridPlacementOverride(
            cardGrid,
            this.personalOverrides,
            { placementId, hidden: true },
            this.currentUserRoleIds(),
        );
        if (res.Applied) {
            await this.persistPersonalOverrides(res.Overrides);
        }
    }

    /** Opens the part dialog to add a part (optionally pre-selected to `initialPartTypeName`). Works on BOTH canvases. */
    public OpenAddPartDialog(initialPartTypeName: string | null = null): void {
        if ((!this.IsEditing && !this.IsCustomizingPersonal) || this.IsSaving) return;
        this.EditPartPanel = null;
        this.InitialPartDialogTypeName = initialPartTypeName;
        this.PartDialogMode = 'add';
        SafeDetectChanges(this.cdr);
    }

    /** Opens the part dialog to edit the part with this panel/placement ID on EITHER canvas. */
    private openEditPartDialog(panelId: string): void {
        const panel = this.viewer?.GetPanel(panelId) ?? null;
        if (!panel) return;
        this.InitialPartDialogTypeName = null;
        this.EditPartPanel = panel;
        this.PartDialogMode = 'edit';
        SafeDetectChanges(this.cdr);
    }

    /** Adds the part, or applies the edited part, from `<mj-dashboard-part-dialog>` onto whichever canvas & layer is active. */
    public async OnPartDialogSaved(result: DashboardPartDialogResult): Promise<void> {
        const mode = this.PartDialogMode;
        const panel = this.EditPartPanel;
        this.closePartDialogs();

        if (this.IsCardGridMode) {
            await this.applyCardGridPartDialogResult(mode, panel, result);
            return;
        }

        if (mode === 'add') {
            await this.applyPartChange('Could not add the part', async v => { await v.AddPanel(result.PartType.ID, result.Config, result.Title, result.Icon); });
        } else if (mode === 'edit' && panel) {
            await this.applyPartChange('Could not update the part', v => v.UpdatePanelConfig(panel.id, result.Config, result.Title, result.Icon));
        }
    }

    /** Persists a Card Grid part add or edit into Org/Role draft (`UIConfigDetails`) or Personal layer (`MJ: Dashboard User States`). */
    private async applyCardGridPartDialogResult(
        mode: DashboardPartDialogMode | null,
        panel: DashboardPanel | null,
        result: DashboardPartDialogResult,
    ): Promise<void> {
        const cardGrid = this.activeCardGridConfig();
        if (!cardGrid) return;
        const placementConfig = toCardGridPlacementConfig(result.Config);

        if (mode === 'add') {
            if (this.isEditingAdminBaseLayer()) {
                const target = this.EditTarget === 'role' ? 'role' : 'global';
                const added = AddPartToBaseLayout(cardGrid, target, this.SelectedRoleId, {
                    PartTypeName: result.PartType.Name,
                    Title: result.Title,
                    Icon: result.Icon,
                    Config: placementConfig,
                });
                if (added.Placement) {
                    this.commitBaseCardGridDraft(added.CardGrid);
                }
                return;
            }
            const added = AddCardGridUserPart(cardGrid, this.personalOverrides, {
                PartTypeName: result.PartType.Name,
                Title: result.Title,
                Icon: result.Icon,
                Config: placementConfig,
                UserRoleIds: this.currentUserRoleIds(),
                Surface: cardGrid.surface ?? 'dashboard',
            });
            if (added.Applied) {
                await this.persistPersonalOverrides(added.Overrides);
            }
            return;
        }

        if (mode === 'edit' && panel) {
            if (this.isEditingAdminBaseLayer()) {
                const target = this.EditTarget === 'role' ? 'role' : 'global';
                const nextCardGrid = UpdateBasePlacementConfig(cardGrid, target, this.SelectedRoleId, panel.id, {
                    Config: placementConfig,
                    Title: result.Title,
                    Icon: result.Icon,
                });
                this.commitBaseCardGridDraft(nextCardGrid);
                return;
            }
            const updated = UpdateCardGridUserPlacementConfig(
                cardGrid,
                this.personalOverrides,
                panel.id,
                {
                    Config: placementConfig,
                    Title: result.Title,
                    Icon: result.Icon,
                },
                this.currentUserRoleIds(),
            );
            if (updated.Applied) {
                await this.persistPersonalOverrides(updated.Overrides);
            }
        }
    }

    /** Closes the part dialog. */
    public ClosePartDialog(): void {
        this.closePartDialogs();
        SafeDetectChanges(this.cdr);
    }

    /** Closes every part dialog. A part dialog belongs to one edit session. */
    private closePartDialogs(): void {
        this.PartDialogMode = null;
        this.InitialPartDialogTypeName = null;
        this.EditPartPanel = null;
        this.PropertiesDialogOpen = false;
        this.PropertiesDialogPanels = [];
    }

    // ── Properties and wires ──────────────────────────────────
    /** Opens the dashboard's Properties and wires dialog on EITHER canvas (Admin Edit or Personal Customize mode). */
    public OpenPropertiesDialog(): void {
        if ((!this.IsEditing && !this.IsCustomizingPersonal) || this.IsSaving || !this.viewer) return;
        this.PropertiesDialogPanels = typeof this.viewer.GetAllPanels === 'function'
            ? this.viewer.GetAllPanels()
            : ExtractPanelsFromLayout(this.viewer.getConfig()?.layout ?? null);
        this.PropertiesDialogOpen = true;
        SafeDetectChanges(this.cdr);
    }

    /**
     * Applies the dialog's properties and wires to the viewer immediately:
     * - Admin Edit mode: updates `UIConfigDetails` draft (saved with dashboard Save).
     * - Personal Customize mode (Card Grid): updates live `DashboardPropertyResolver` and persists
     *   to `MJ: Dashboard User States` without mutating shared `MJ: Dashboards.UIConfigDetails`.
     */
    public async OnPropertiesDialogSaved(result: DashboardPropertiesDialogResult): Promise<void> {
        this.closePartDialogs();
        if (this.IsCardGridMode && !this.isEditingAdminBaseLayer()) {
            this.personalProperties = result.Properties;
            this.personalWires = result.Wires;
            if (this.viewer) {
                await this.viewer.SetPropertiesAndWires(result.Properties, result.Wires);
                this.viewer.HasUnsavedChanges = false;
            }
            if (this._dashboard) {
                await SaveDashboardCardGridUserState(
                    this._dashboard.ID,
                    {
                        overlay: this.personalOverrides,
                        versions: this.SavedVersions,
                        activeVersionId: this.ActiveVersionId,
                        updatedAt: new Date().toISOString(),
                        ...(this.personalProperties && this.personalProperties.length > 0 ? { properties: this.personalProperties } : {}),
                        ...(this.personalWires && this.personalWires.length > 0 ? { wires: this.personalWires } : {}),
                    },
                    this.ProviderToUse,
                );
            }
            SafeDetectChanges(this.cdr);
            return;
        }
        await this.applyPartChange('Could not update the properties', v =>
            result.BoundEntityName !== undefined
                ? v.SetPropertiesAndWires(result.Properties, result.Wires, result.BoundEntityName)
                : v.SetPropertiesAndWires(result.Properties, result.Wires)
        );
    }

    /**
     * Asks the user to confirm removing a part, then removes it. Changes nothing when the user cancels, or when the
     * edit session, the viewer or the part changed while the confirm was open.
     */
    private async confirmRemovePart(panelId: string): Promise<void> {
        const viewer = this.viewer;
        const panel = viewer?.GetPanel(panelId);
        if (!viewer || !panel) return;
        const session = this.editSession;
        const confirmed = await this.confirmService.ConfirmDelete(RemovePartConfirmOptions(panel.title, viewer.GetPartTypeForPanel(panelId)?.Name));
        if (!confirmed || !this.IsEditing || session !== this.editSession || viewer !== this.viewer || !viewer.GetPanel(panelId)) return;
        await this.applyPartChange('Could not remove the part', v => v.ConfirmRemovePanel(panelId));
    }

    /**
     * Applies one part change to the viewer, tells the user when it fails, and reports the change through
     * ConfigChanged. The change is saved with the dashboard's Save. Does nothing while a Save runs, for
     * example from a dialog that was open when the Save started.
     */
    private async applyPartChange(failureMessage: string, change: (viewer: DashboardViewerComponent) => void | Promise<void>): Promise<void> {
        const viewer = this.viewer;
        if (!viewer || this.IsSaving) return;
        try {
            await change(viewer);
        } catch (error) {
            LogError(`Dashboard editor: ${failureMessage}: ${errorMessage(error)}`);
            MJNotificationService.Instance.CreateSimpleNotification(failureMessage, 'error', 3000);
        }
        this.ConfigChanged.emit();
    }

    // ── Favorite ──────────────────────────────────────────────
    /** Shows the star's new state when any favorite changes, also on another page, until the editor is destroyed. */
    private watchFavorites(): void {
        this.favoritesService.Changed$.pipe(takeUntil(this.destroy$)).subscribe(() => SafeDetectChanges(this.cdr));
    }

    /** Stars or unstars the shown dashboard, tells the user the new state, and emits it through FavoriteChange. */
    public async ToggleFavorite(): Promise<void> {
        const dashboard = this._dashboard;
        if (!dashboard) return;
        try {
            const isFavorite = await this.favoritesService.Toggle(dashboard.ID);
            const message = isFavorite ? `Added "${dashboard.Name}" to favorites` : `Removed "${dashboard.Name}" from favorites`;
            MJNotificationService.Instance.CreateSimpleNotification(message, 'success', 2000);
        } catch (error) {
            LogError(`Dashboard editor: could not change the favorite: ${errorMessage(error)}`);
            MJNotificationService.Instance.CreateSimpleNotification('Could not change the favorite', 'error', 3000);
        }
        this.FavoriteChange.emit(this.IsFavorite);
        SafeDetectChanges(this.cdr);
    }

    // ── Card Grid & Layer Bar Internal Helpers ────────────────
    private activeCardGridConfig(): CardGridLayoutConfig | null {
        if (this.draftCardGrid) return this.draftCardGrid;
        const viewer = this.viewer;
        return viewer && typeof viewer.getConfig === 'function' ? viewer.getConfig()?.cardGrid ?? null : null;
    }

    private isEditingAdminBaseLayer(): boolean {
        if (!this.IsEditing || !this.CanEdit) return false;
        if (this.EditTarget === 'global') return true;
        return this.EditTarget === 'role' && this.SelectedRoleHasLayout;
    }

    private currentUserRoleIds(): string[] {
        const userRoles = this.ProviderToUse?.CurrentUser?.UserRoles ?? [];
        return userRoles.map(ur => ur.RoleID).filter((id): id is string => Boolean(id));
    }

    /** Commits an immutable base Card Grid mutation (Org Default or Role Layout) to draft + viewer. */
    private commitBaseCardGridDraft(nextCardGrid: CardGridLayoutConfig): void {
        this.draftCardGrid = nextCardGrid;
        this.hasCardGridDraftChanges = true;
        const viewer = this.viewer;
        if (viewer) {
            const cfg: DashboardConfig | null = viewer.getConfig();
            if (cfg) {
                cfg.layoutMode = 'card-grid';
                cfg.cardGrid = nextCardGrid;
            }
            viewer.HasUnsavedChanges = true;
            this.syncViewerCardGridBindings(viewer, true);
        }
        this.refreshLayerBarState();
        this.ConfigChanged.emit();
        SafeDetectChanges(this.cdr);
    }

    /** Saves updated personal overrides to `MJ: Dashboard User States` and refreshes viewer + Layer Bar. */
    private async persistPersonalOverrides(
        nextOverrides: CardGridUserOverrides,
        clearActiveVersion = true,
    ): Promise<void> {
        this.personalOverrides = nextOverrides;
        if (clearActiveVersion) {
            this.ActiveVersionId = null;
        }
        if (this._dashboard) {
            await SaveDashboardCardGridUserState(
                this._dashboard.ID,
                {
                    overlay: this.personalOverrides,
                    versions: this.SavedVersions,
                    activeVersionId: this.ActiveVersionId,
                    updatedAt: new Date().toISOString(),
                    ...(this.personalProperties && this.personalProperties.length > 0 ? { properties: this.personalProperties } : {}),
                    ...(this.personalWires && this.personalWires.length > 0 ? { wires: this.personalWires } : {}),
                },
                this.ProviderToUse,
            );
        }
        if (this.viewer) {
            this.syncViewerCardGridBindings(this.viewer, true);
        }
        this.refreshLayerBarState();
        SafeDetectChanges(this.cdr);
    }

    /**
     * Synchronizes `viewer.UserRoleIds`, `viewer.UserOverrides`, and floating-bar inputs
     * so `<mj-dashboard-viewer>` previews the exact target layer (Personal, Org Default, or Role Layout).
     */
    private syncViewerCardGridBindings(viewer: DashboardViewerComponent, forceRefresh: boolean): void {
        if (this.CurrentLayoutMode !== 'card-grid') return;

        if (this.IsEditing && this.CanEdit && this.EditTarget === 'global') {
            viewer.UserRoleIds = [GLOBAL_LAYER_PREVIEW_SENTINEL_ROLE_ID];
            if (forceRefresh) {
                viewer.UserOverrides = { placements: {} };
            }
        } else if (this.IsEditing && this.CanEdit && this.EditTarget === 'role') {
            const hasLayout = Boolean(
                this.SelectedRoleId
                && this.activeCardGridConfig()?.roleLayouts?.some(rl => UUIDsEqual(rl.roleId, this.SelectedRoleId!)),
            );
            viewer.UserRoleIds = hasLayout && this.SelectedRoleId
                ? [this.SelectedRoleId]
                : [GLOBAL_LAYER_PREVIEW_SENTINEL_ROLE_ID];
            if (forceRefresh) {
                viewer.UserOverrides = { placements: {} };
            }
        } else {
            viewer.UserRoleIds = [];
            if (forceRefresh) {
                viewer.UserOverrides = {
                    placements: { ...this.personalOverrides.placements },
                    ...(this.personalOverrides.addedPlacements
                        ? { addedPlacements: [...this.personalOverrides.addedPlacements] }
                        : {}),
                    ...(IsCardGridLayoutWidth(this.personalOverrides.layoutWidth)
                        ? { layoutWidth: this.personalOverrides.layoutWidth }
                        : {}),
                };
            }
        }

        const breakdown = ComputeOverrideBreakdown(
            this.activeCardGridConfig(),
            this.personalOverrides,
            this.currentUserRoleIds(),
        );
        viewer.ShowCardGridFloatingBar = true;
        viewer.ShowCardGridPropertiesButton = true;
        viewer.HideFloatingBarOnMobile = true;
        viewer.CardGridHasOverrides = this.EditTarget === 'personal' ? breakdown.HasCustomizations : false;
        viewer.CardGridHiddenCount = this.EditTarget === 'personal' ? breakdown.HiddenCount : 0;
        viewer.CardGridCatalogOpen = this.WidgetGalleryOpen;
    }

    /** Recomputes all readouts for `<mj-dashboard-layer-bar>`. */
    private refreshLayerBarState(): void {
        const cardGrid = this.activeCardGridConfig();
        if (this.CurrentLayoutMode !== 'card-grid' || !cardGrid) {
            this.BaseScope = 'global';
            this.BaseRoleName = null;
            this.OverrideBreakdown = EMPTY_OVERRIDE_BREAKDOWN;
            this.AvailableRoles = [];
            this.SelectedRoleName = null;
            this.SelectedRoleHasLayout = false;
            this.SelectedRolePriority = DEFAULT_ROLE_LAYOUT_PRIORITY;
            this.LayerPlacements = [];
            this.ActiveLayoutWidth = DEFAULT_CARD_GRID_LAYOUT_WIDTH;
            return;
        }

        const userRoles = this.currentUserRoleIds();
        const resolved = ResolveLayeredCardGridLayout(cardGrid, {
            userRoleIds: userRoles,
            userOverrides: this.personalOverrides,
            surface: cardGrid.surface ?? 'dashboard',
        });

        this.BaseScope = resolved.WinningScope;
        this.BaseRoleName = ResolveWinningRoleName(cardGrid, resolved.WinningRoleId, this.roleLookupRows);
        this.OverrideBreakdown = ComputeOverrideBreakdown(cardGrid, this.personalOverrides, userRoles, cardGrid.surface ?? 'dashboard');
        this.AvailableRoles = BuildDashboardRoleOptions(cardGrid, this.roleLookupRows);

        const selectedOption = this.SelectedRoleId
            ? this.AvailableRoles.find(r => UUIDsEqual(r.RoleId, this.SelectedRoleId!)) ?? null
            : null;
        this.SelectedRoleName = selectedOption?.RoleName ?? null;
        this.SelectedRoleHasLayout = selectedOption?.HasCustomLayout ?? false;
        this.SelectedRolePriority = selectedOption?.Priority ?? DEFAULT_ROLE_LAYOUT_PRIORITY;

        const activeTarget = this.IsEditing && this.CanEdit ? this.EditTarget : 'personal';
        this.LayerPlacements = ListLayerPlacements(
            cardGrid,
            activeTarget,
            this.SelectedRoleId,
            this.personalOverrides,
            userRoles,
            cardGrid.surface ?? 'dashboard',
        );
        this.ActiveLayoutWidth = ResolveTargetLayerLayoutWidth(
            cardGrid,
            activeTarget,
            this.SelectedRoleId,
            this.personalOverrides,
            userRoles,
        );
    }

    /** Lazily loads `MJ: Roles` via `RunView` (`ResultType: 'simple'`) for the admin Role Layout dropdown. */
    private async ensureRolesLoaded(): Promise<void> {
        if (this.rolesLoaded || this.RolesLoading) return;
        this.RolesLoading = true;
        SafeDetectChanges(this.cdr);
        try {
            const provider = this.ProviderToUse;
            const rv = RunView.FromMetadataProvider(provider);
            const result = await rv.RunView<DashboardRoleLookupRow>({
                EntityName: 'MJ: Roles',
                Fields: ['ID', 'Name'],
                OrderBy: 'Name ASC',
                SkipTotalRowCount: true,
                ResultType: 'simple',
            }, provider.CurrentUser);

            if (result.Success && Array.isArray(result.Results) && result.Results.length > 0) {
                this.roleLookupRows = result.Results
                    .filter(r => Boolean(r.ID && r.Name))
                    .map(r => ({ ID: r.ID, Name: r.Name }));
            } else {
                const providerRoles = provider.Roles ?? [];
                this.roleLookupRows = providerRoles.map(r => ({ ID: r.ID, Name: r.Name }));
            }
            this.rolesLoaded = true;
        } catch {
            const providerRoles = this.ProviderToUse?.Roles ?? [];
            this.roleLookupRows = providerRoles.map(r => ({ ID: r.ID, Name: r.Name }));
        } finally {
            this.RolesLoading = false;
            this.refreshLayerBarState();
            SafeDetectChanges(this.cdr);
        }
    }
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Converts a `PanelConfig` from `<mj-dashboard-part-dialog>` into a `CardGridPlacementConfig` cleanly. */
function toCardGridPlacementConfig(panelConfig: PanelConfig): CardGridPlacementConfig {
    return JSON.parse(JSON.stringify(panelConfig)) as CardGridPlacementConfig;
}
