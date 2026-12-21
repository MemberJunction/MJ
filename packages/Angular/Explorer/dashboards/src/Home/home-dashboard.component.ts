import { Component, AfterViewInit, OnDestroy, ChangeDetectorRef, ViewChild, ChangeDetectionStrategy, ElementRef, HostListener, Input, inject } from '@angular/core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { BaseResourceComponent, NavigationService, RecentAccessService, RecentAccessItem, HomeAppPinService, HomeAppPinnedItem, HomeAppPinInput, ActionPinConfiguration, SafeDetectChanges, BuildDashboardPinInput, FindMovedNavItem, FindMovedNavItemApp, ResolveRetiredApplication } from '@memberjunction/ng-shared';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { Metadata, CompositeKey, EntityRecordNameInput, RunView, PermissionConstrainedError, LogError } from '@memberjunction/core';
import { ResourceData, MJUserNotificationEntity, UserInfoEngine, DashboardEngine, UserViewEngine, QueryEngine } from '@memberjunction/core-entities';
import type { MJDashboardEntity, MJDashboardPartTypeEntity } from '@memberjunction/core-entities';
import { ActionEngineBase } from '@memberjunction/actions-base';
import { ApplicationManager, BaseApplication } from '@memberjunction/ng-base-application';
import { BaseDashboardPart, DASHBOARD_NAME_MAX_LENGTH, DEFAULT_CARD_GRID_LAYOUT_WIDTH, DiscoverCompiledWidgets, DiscoverPluggableWidgets, RemovePartConfirmOptions } from '@memberjunction/ng-dashboard-viewer';
import type {
  CardGridLayoutConfig,
  CardGridLayoutWidth,
  CardGridPlacementConfig,
  CardGridUserOverrides,
  CardGridValidationResult,
  CardGridWidgetDescriptor,
  CardGridWidgetRef,
  DashboardNavRequestEvent,
  DashboardPanel,
  DashboardPartDialogMode,
  DashboardPartDialogResult,
  DashboardPropertiesDialogResult,
  DashboardProperty,
  DashboardViewerComponent,
  DashboardWire,
  OpenApplicationNavRequest,
  OpenNavItemNavRequest,
  PanelConfig,
  PanelInteractionEvent,
  ResolvedCardGridLayout,
  WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import { UserAppConfigComponent } from '@memberjunction/ng-explorer-settings/user-settings.module';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import { CanEditDashboardSections, IsDashboardSectionVisible } from '../DashboardEditor/dashboard-section-access';
import { BuildDashboardSectionTools } from '../DashboardEditor/dashboard-section-tools';
import type { DashboardSectionHost, DashboardSectionTool } from '../DashboardEditor/dashboard-section-tools';
import type { DashboardEditorComponent } from '../DashboardEditor/dashboard-editor.component';
import type { ConfirmResetOverridesEvent, DashboardLayerBarComponent } from '../DashboardEditor/dashboard-layer-bar.component';
import {
  AddPartToBaseLayout,
  ComputeOverrideBreakdown,
  EMPTY_OVERRIDE_BREAKDOWN,
  EnsureCardGridGlobalLayout,
  GLOBAL_LAYER_PREVIEW_SENTINEL_ROLE_ID,
  RemoveBasePlacement,
  ReorderBasePlacements,
  ResizeBasePlacement,
  ResolveWinningRoleName,
  UpdateBasePlacementConfig,
} from '../DashboardEditor/dashboard-layer-state';
import type {
  DashboardLayerPlacementItem,
  DashboardOverrideBreakdown,
} from '../DashboardEditor/dashboard-layer-state';
import {
  AppendLayoutVersion,
  ApplyStartNewRowOverridesToUserOverrides,
  BuildDefaultSnapshotName,
  CloneCardGridOverrides,
  FindLayoutVersion,
  FormatVersionChangeSummary,
  RemoveLayoutVersion,
} from '../DashboardEditor/dashboard-user-state-storage';
import type { DashboardLayoutVersion } from '../DashboardEditor/dashboard-user-state-storage';
import {
  BuildBuiltInDataViewGalleryItems,
  BuildPartGalleryAppPills,
  HasRequiredPropsWithoutDefaults,
  MatchesDataViewGalleryFilters,
  PART_GALLERY_APP_ALL,
  PartGalleryAppPill,
  PartGalleryBuiltInPartItem,
} from '../shared/part-gallery-helpers';
import { ActionPinConfigResult } from './action-pin-config-dialog.component';
import { ActionPinRunResult } from './action-pin-runner-dialog.component';
import { FindHomeApp } from './home-app-lookup';
import { BuildHomeAgentContext, BuildHomeNotFoundError, ResolveNamedRecord, NamedRecord, RecentItemSummary } from './home-agent-context';
import {
  AddHomeCardGridPart,
  AddHomeCardGridWidget,
  ApplyHomeCardGridOverride,
  ApplyHomeCardGridReorderOrder,
  BuildDefaultHomeCardGridConfig,
  BuildDefaultHomeDashboardConfig,
  BuildHomeWidgetCatalogItems,
  BuildVirtualHomeDashboardEntity,
  CORE_HOME_DASHBOARD_SCOPE_ID,
  FilterHomeWidgetCatalog,
  HOME_CARD_GRID_ENABLED_SETTING,
  HOME_CUSTOMIZE_COL_SPAN_PRESETS,
  HasHomeCardGridOverrides,
  HomeCustomizablePlacement,
  HomeWidgetCatalogFilterKind,
  HomeWidgetCatalogItem,
  IsHomeCardGridSettingEnabled,
  ListHomeCustomizablePlacements,
  ReadCachedHomeCardGridUserState,
  RemoveHomeCardGridUserWidget,
  ReorderHomeCardGridPlacement,
  ResetHomeCardGridToDefault,
  ResizeHomeCardGridPlacement,
  ResolveHomeWidgetDescriptor,
  ResolveValidatedHomeCardGridLayout,
  SaveHomeCardGridUserOverlay,
  SetHomeCardGridLayoutWidth,
  ToggleHomeCardGridPlacementHidden,
  UpdateHomeCardGridPlacementConfig,
} from './home-layered-layout';
import { LoadHomeNotificationsSummaryWidget } from './home-notifications-summary-widget.component';
import { LoadHomePinnedShortcutsWidget } from './home-pinned-shortcuts-widget.component';
import { LoadHomeQuickAccessWidget, IsApplicationAccessibleForUser } from './home-quick-access-widget.component';
import { MenuAnchor, MenuAnchorOf, NextMenuFocusIndex, PlaceMenu } from './home-menus';
import {
  BuildOtherAccessibleDashboards,
  BuildPinDashboardNames,
  BuildPinnedDashboards,
  CanShowInHome,
  DashboardIdOfPin,
  DefaultDashboardIcon,
  FindDashboard,
  HomeSwitcherDashboard,
  InferDashboardLayoutMode,
  ResolvePinnedDashboardReference,
  ResolvePinResourceType,
} from './home-pinned-dashboards';
import { AgentToolResult, ValidateStringParam } from '../shared/agent-tool-validation';
import { ObserveDashboardLibraryChanges } from '../shared/dashboard-library-changes';
import { AutoInstallDashboardsApp, CreateBlankDashboard, DashboardNameMaxLength, EnsureDashboardsApp } from '../shared/dashboards-app.helpers';

/** User setting for the Pinned section: 'true' when collapsed, 'false' when open. A missing setting means open. */
const PINNED_COLLAPSED_SETTING = 'HomeApp.PinnedCollapsed';

/** User setting persisting the user's chosen active Home dashboard ID (empty string = Default Home). */
const HOME_ACTIVE_DASHBOARD_SETTING = 'HomeApp.ActiveDashboardID';

/** The query param that names the dashboard Home shows in place of its overview. */
const DASHBOARD_QUERY_PARAM = 'dashboard';

/** The dashboard view's title: the switcher button that names the open dashboard. */
const DASHBOARD_TITLE_SELECTOR = '.dashboard-title .switcher-title';

/** The notice when Home cannot show the dashboard the URL or the editor names. */
const DASHBOARD_NOT_AVAILABLE = 'That dashboard is not available';

/** The name the SwitchHomeDashboard agent tool takes for Home's overview (any letter case). */
const HOME_OVERVIEW_NAME = 'Home';

/** Width of the pin options menu, in pixels. */
const PIN_MENU_WIDTH = 220;

/** Stable empty arrays for OnPush dialog bindings when a selected dashboard has no properties or wires. */
const EMPTY_DASHBOARD_PROPERTIES: DashboardProperty[] = [];
const EMPTY_DASHBOARD_WIRES: DashboardWire[] = [];

/** Stable role-ID sentinel array used when editing a selected Card Grid dashboard's Org Default layout in-place. */
const GLOBAL_PREVIEW_ROLE_IDS: string[] = [GLOBAL_LAYER_PREVIEW_SENTINEL_ROLE_ID];

/** Process-wide counter for the ids that label each Home's pin menu groups. */
let nextPinMenuUid = 0;

/** One run of pins in the grid: the ungrouped pins (Group null), or the pins of one group. */
interface HomePinSection {
  Key: string;
  Group: string | null;
  Pins: HomeAppPinnedItem[];
}

/** A pin and the name it shows, for the agent's name resolver. */
interface PinRecord extends NamedRecord {
  Pin: HomeAppPinnedItem;
}

/**
 * Cached app data with pre-computed values for optimal rendering performance
 */
interface AppDisplayData {
  app: BaseApplication;
  color: string;
  icon: string;
  navItemsCount: number;
  navItemsPreview: { Label: string; Icon: string }[];
  showMoreItems: boolean;
  moreItemsCount: number;
}

/**
 * Home Dashboard - Personalized home screen showing all available applications
 * with quick access navigation and configuration options.
 *
 * Uses OnPush change detection and cached computed values for optimal performance.
 * Registered as a BaseResourceComponent so it can be used as a Custom resource type
 * in nav items, allowing users to return to the Home dashboard after viewing orphan resources.
 */
@Component({
  standalone: false,
  selector: 'mj-home-dashboard',
  templateUrl: './home-dashboard.component.html',
  styleUrls: ['./home-dashboard.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
@RegisterClass(BaseResourceComponent, 'HomeDashboard')
export class HomeDashboardComponent extends BaseResourceComponent implements AfterViewInit, OnDestroy {
  protected override destroy$ = new Subject<void>();
  private metadata = this.ProviderToUse;
  private pinService = inject(HomeAppPinService);
  private confirmService = inject(MJConfirmService);
  private hostElement = inject<ElementRef<HTMLElement>>(ElementRef);

  @ViewChild('appConfigDialog') AppConfigDialog!: UserAppConfigComponent;
  @ViewChild('pinMenu') private pinMenuEl?: ElementRef<HTMLElement>;
  @ViewChild('dashboardEditor') private dashboardEditor?: DashboardEditorComponent;
  @ViewChild('homeCardGridViewer') private homeCardGridViewer?: DashboardViewerComponent;
  @ViewChild('homeLayerBar') private homeLayerBar?: DashboardLayerBarComponent;

  private _useCardGridLayout: boolean | null = null;
  private _cardGridLayoutConfig: CardGridLayoutConfig | null = null;
  private _cardGridUserRoleIds: string[] | null = null;
  private cardGridInitialized = false;

  /**
   * Optional override controlling Core Home's layered Card Grid dashboard rendered via `<mj-dashboard-viewer>`.
   * When omitted (`null`), Card Grid mode is enabled by default unless `Data.Configuration['layoutMode'] === 'classic'`
   * or `HomeApp.CardGridEnabled === 'false'`. Passing `true` or `false` explicitly overrides the default.
   */
  @Input()
  set UseCardGridLayout(value: boolean | null) {
    if (this._useCardGridLayout !== value) {
      this._useCardGridLayout = value;
      if (this.cardGridInitialized) {
        this.RefreshHomeCardGridState();
      }
    }
  }
  get UseCardGridLayout(): boolean {
    return this._useCardGridLayout ?? this.IsCardGridActive;
  }

  /** Optional layered Card Grid layout configuration (roleLayouts + globalLayout) for Core Home. */
  @Input()
  set CardGridLayoutConfig(value: CardGridLayoutConfig | null) {
    this._cardGridLayoutConfig = value;
    if (this.cardGridInitialized) {
      this.RefreshHomeCardGridState();
    }
  }
  get CardGridLayoutConfig(): CardGridLayoutConfig | null {
    return this._cardGridLayoutConfig;
  }

  /** Optional explicit role UUIDs for Core Home Card Grid layered resolution (defaults to CurrentUser roles). */
  @Input()
  set CardGridUserRoleIds(value: string[] | null) {
    this._cardGridUserRoleIds = value;
    if (this.cardGridInitialized) {
      this.RefreshHomeCardGridState();
    }
  }
  get CardGridUserRoleIds(): string[] | null {
    return this._cardGridUserRoleIds;
  }

  /** Optional Gate G11 widget descriptor catalog for runtime TSX widgets in Core Home Card Grid configs. */
  @Input() CardGridWidgetCatalog: ReadonlyMap<string, CardGridWidgetDescriptor> | null = null;

  /** @deprecated Use {@link AppConfigDialog}. */
  get appConfigDialog(): UserAppConfigComponent {
    return this.AppConfigDialog;
  }
  /** @deprecated Use {@link AppConfigDialog}. */
  set appConfigDialog(value: UserAppConfigComponent) {
    this.AppConfigDialog = value;
  }

  // State
  /** True until Home's first load finishes; the page shows its loading view meanwhile. A later app-list reload does not set it. */
  public isLoading = true;
  public Apps: BaseApplication[] = [];

  /** @deprecated Use {@link Apps}. */
  public get apps(): BaseApplication[] {
    return this.Apps;
  }
  /** @deprecated Use {@link Apps}. */
  public set apps(value: BaseApplication[]) {
    this.Apps = value;
  }
  public AppsDisplayData: AppDisplayData[] = [];

  /** @deprecated Use {@link AppsDisplayData}. */
  public get appsDisplayData(): AppDisplayData[] {
    return this.AppsDisplayData;
  }
  /** @deprecated Use {@link AppsDisplayData}. */
  public set appsDisplayData(value: AppDisplayData[]) {
    this.AppsDisplayData = value;
  } // Pre-computed display data
  public CurrentUser: { Name: string; Email: string; FirstName?: string } | null = null;

  /** @deprecated Use {@link CurrentUser}. */
  public get currentUser(): { Name: string; Email: string; FirstName?: string } | null {
    return this.CurrentUser;
  }
  /** @deprecated Use {@link CurrentUser}. */
  public set currentUser(value: { Name: string; Email: string; FirstName?: string } | null) {
    this.CurrentUser = value;
  }
  public ShowConfigDialog = false;

  /** @deprecated Use {@link ShowConfigDialog}. */
  public get showConfigDialog() {
    return this.ShowConfigDialog;
  }
  /** @deprecated Use {@link ShowConfigDialog}. */
  public set showConfigDialog(value) {
    this.ShowConfigDialog = value;
  }

  // Recents (used by agent context and OpenRecent tool)
  public RecentItems: RecentAccessItem[] = [];

  /** @deprecated Use {@link RecentItems}. */
  public get recentItems(): RecentAccessItem[] {
    return this.RecentItems;
  }
  /** @deprecated Use {@link RecentItems}. */
  public set recentItems(value: RecentAccessItem[]) {
    this.RecentItems = value;
  }

  // Notifications (used by agent context)
  public UnreadNotifications: MJUserNotificationEntity[] = [];

  /** @deprecated Use {@link UnreadNotifications}. */
  public get unreadNotifications(): MJUserNotificationEntity[] {
    return this.UnreadNotifications;
  }
  /** @deprecated Use {@link UnreadNotifications}. */
  public set unreadNotifications(value: MJUserNotificationEntity[]) {
    this.UnreadNotifications = value;
  }

  // Pin empty-state dismissal preference (persisted in UserSettings via UserInfoEngine)
  public HidePinEmptyState = false;

  /** Whether the Pinned section is open. Saved for each user in the HomeApp.PinnedCollapsed setting. */
  public PinnedExpanded = true;

  // Pin state
  public PinnedItems: HomeAppPinnedItem[] = [];
  public UngroupedPins: HomeAppPinnedItem[] = [];
  public PinGroups: string[] = [];
  /** The pin grid's runs: ungrouped pins first, then each group in group order. */
  public PinSections: HomePinSection[] = [];
  public EditMode = false;
  public AddPanelOpen = false;
  public AddPanelSearchQuery = '';
  public AddPanelSelectedGroup = '';
  public AddPanelNewGroupName = '';
  public EditingPinId: string | null = null;
  public EditingGroupName: string | null = null;

  // Add pin panel - available resources
  public AvailableDashboards: { id: string; name: string; pinned: boolean }[] = [];
  public AvailableViews: { id: string; name: string; entityName: string; pinned: boolean }[] = [];
  public AvailableQueries: { id: string; name: string; pinned: boolean }[] = [];
  public AvailableActions: { id: string; name: string; description: string; pinned: boolean }[] = [];
  public AvailableApps: { appId: string; appName: string; icon: string; color: string; navItems: { label: string; icon: string; pinned: boolean }[] }[] = [];
  public AddPanelLoading = false;

  // Action pin dialog state
  public ActionConfigDialogVisible = false;
  public ActionConfigActionId: string | null = null;
  public ActionConfigActionName: string | null = null;
  public ActionConfigActionDescription: string | null = null;

  public ActionRunnerDialogVisible = false;
  public ActionRunnerPin: HomeAppPinnedItem | null = null;

  // Collapsible section state for Add Pin panel
  public PanelSectionCollapsed: Record<string, boolean> = {};

  // Pin context menu (ellipsis)
  public PinMenuVisible = false;
  public PinMenuX = 0;
  public PinMenuY = 0;
  /** The pin menu's max height in pixels: the room on its side of the button. Null while the menu is measured. */
  public PinMenuMaxHeight: number | null = null;
  public PinMenuPin: HomeAppPinnedItem | null = null;
  /** Id of the menu's "Move to Group" header, which names the group rows. */
  public readonly PinMenuGroupLabelId = `home-pin-menu-groups-${nextPinMenuUid++}`;
  /** The ellipsis button that opened the pin options menu. Escape and Tab put focus back on it. */
  private pinMenuTrigger: HTMLElement | null = null;

  // Whether the Add Pin panel found the Data Explorer app. Query pins then open in its Queries nav item.
  public HasDataExplorerApp = false;

  // Dashboard view: a pinned dashboard shown in place of the overview
  /** The dashboard Home shows in place of its overview, or null on the overview. */
  public CurrentDashboard: MJDashboardEntity | null = null;
  /** ID of that dashboard, or null. */
  public CurrentDashboardId: string | null = null;
  /** True when the dashboard view opens in edit mode. The editor reads it once, then sets it back to false. */
  public DashboardStartsInEditMode = false;
  /** True while the dashboard Home shows is in edit mode. */
  public IsDashboardEditing = false;
  /** The pinned Config dashboards, in pin order, for the Dashboards switcher. */
  public PinnedDashboards: HomeSwitcherDashboard[] = [];
  /** Additional accessible Config dashboards the user can open in Home that are not pinned. */
  public OtherAccessibleDashboards: HomeSwitcherDashboard[] = [];

  /** True when the currently shown dashboard is among the user's pinned dashboards. */
  public get IsCurrentDashboardPinned(): boolean {
    return !!this.CurrentDashboardId && !!FindDashboard(this.PinnedDashboards, this.CurrentDashboardId);
  }

  /** Total dashboards accessible to the current user (used by Card Grid KPI strip). */
  public ActiveDashboardsCount = 0;

  /** Count of accessible applications (excluding Home) shown in Card Grid KPI strip. */
  public get ConnectedAppsCount(): number {
    return this.Apps.filter(app => IsApplicationAccessibleForUser(app.ID, this.ProviderToUse)).length;
  }

  /** Count of pinned shortcuts shown in Card Grid KPI strip. */
  public get PinnedShortcutsCount(): number {
    return this.PinnedItems.length;
  }

  /** Count of unread notifications shown in Card Grid KPI strip. */
  public get UnreadNotificationsCount(): number {
    return this.UnreadNotifications.length;
  }
  /** The names dashboard pins show, by pin id: their dashboards' names from the dashboard cache. */
  private pinDashboardNames = new Map<string, string>();
  /** True once the first load of the dashboard cache has finished, also when it failed. */
  private dashboardCacheLoaded = false;
  /** The dashboard the URL asks for; shown once the dashboard cache has loaded. */
  private requestedDashboardId: string | null = null;
  /** The user's persisted active Home dashboard ID from UserInfoEngine (`HomeApp.ActiveDashboardID`). */
  private savedActiveDashboardId: string | null = null;
  /**
   * The dashboard Home shows because a URL change named it: back, forward or a deep link into the open tab. When the
   * editor cannot show it, Home leaves the URL as it is. Home's first load does not set it, and any other change of the
   * shown dashboard clears it.
   */
  private urlShownDashboardId: string | null = null;
  /**
   * The dashboard whose title gets focus when the editor has shown it: one the user picked in a switcher or opened from a
   * pin, or one an agent showed after its switch removed the part of Home that had focus.
   */
  private focusTitleOnLoad: string | null = null;

  // New dashboard: the name dialog
  /** True while the New dashboard name dialog is open. */
  public ShowNewDashboardDialog = false;
  /** True while the named dashboard is being created. */
  public IsCreatingDashboard = false;
  /** The longest name the dialog accepts. */
  public NewDashboardNameMaxLength = DASHBOARD_NAME_MAX_LENGTH;

  // Drag state
  public DraggingPinId: string | null = null;
  public DragOverPinId: string | null = null;

  // Core Home layered Card Grid state
  public IsCardGridActive = false;
  public IsCardGridCustomizing = false;
  /** True while editing a selected dashboard in-place directly on Home (both Card Grid and Golden Layout). */
  public IsEditingSelectedHomeDashboard = false;
  /** True while saving an in-place edit to the currently selected Home dashboard. */
  public IsSavingSelectedHomeDashboard = false;
  /** In-memory Card Grid draft mutated while editing a selected Card Grid dashboard in-place on Home. */
  private selectedDashboardDraftCardGrid: CardGridLayoutConfig | null = null;
  /** True when the selected Card Grid dashboard draft has unsaved layout/part mutations. */
  private hasSelectedDashboardDraftChanges = false;
  /** Stable empty overrides object reassigned only when pushing a mutated draft back to `<mj-dashboard-viewer>`. */
  private selectedDashboardUserOverrides: CardGridUserOverrides = { placements: {} };
  public HomeCardGridOverrides: CardGridUserOverrides = { placements: {} };
  public ResolvedHomeCardGrid: ResolvedCardGridLayout | null = null;
  public HomeCardGridValidation: CardGridValidationResult | null = null;
  public HomeCardGridUsedFallback = false;
  public HomeCardGridDashboardEntity: MJDashboardEntity | null = null;
  public CustomizableCardGridPlacements: HomeCustomizablePlacement[] = [];
  public HomeLayerBaseScope: 'global' | 'role' = 'global';
  public HomeLayerBaseRoleName: string | null = null;
  public HomeLayerOverrideBreakdown: DashboardOverrideBreakdown = EMPTY_OVERRIDE_BREAKDOWN;
  public HomeLayerPlacementItems: DashboardLayerPlacementItem[] = [];
  public HomeSavedVersions: DashboardLayoutVersion[] = [];
  public HomeActiveVersionId: string | null = null;
  public readonly CardGridColSpanPresets: readonly number[] = HOME_CUSTOMIZE_COL_SPAN_PRESETS;
  public readonly CoreHomeScopeId = CORE_HOME_DASHBOARD_SCOPE_ID;

  // Core Home Part Gallery state
  public WidgetCatalogOpen = false;
  public WidgetCatalogLoading = false;
  public WidgetCatalogFilter: HomeWidgetCatalogFilterKind = 'all';
  public WidgetCatalogAppFilter: string = PART_GALLERY_APP_ALL;
  public WidgetCatalogAppPills: PartGalleryAppPill[] = [];
  public WidgetCatalogAdvancedOpen = false;
  public WidgetCatalogSearchQuery = '';
  public DiscoveredHomeWidgets: WidgetDiscoveryMetadata[] = [];
  public WidgetCatalogItems: HomeWidgetCatalogItem[] = [];
  public FilteredWidgetCatalogItems: HomeWidgetCatalogItem[] = [];
  public HomeDataViewItems: PartGalleryBuiltInPartItem[] = [];
  public FilteredHomeDataViewItems: PartGalleryBuiltInPartItem[] = [];
  /** WidgetIds currently placed on Home's active personal layer (bound to `<mj-widget-namespace-browser>`). */
  public HomeAddedWidgetIds: string[] = [];

  // Core Home unified Part Configuration & Properties/Wires dialog state
  public HomePartDialogMode: DashboardPartDialogMode | null = null;
  public HomeInitialPartTypeName: string | null = null;
  public HomeEditPartPanel: DashboardPanel | null = null;
  public HomePropertiesDialogOpen = false;
  public HomePropertiesDialogPanels: DashboardPanel[] = [];
  public HomeCardGridProperties: DashboardProperty[] = [];
  public HomeCardGridWires: DashboardWire[] = [];

  /** Part types available to Core Home's unified `<mj-dashboard-part-dialog>`. */
  public get HomePartTypes(): MJDashboardPartTypeEntity[] {
    const viewerTypes = typeof this.homeCardGridViewer?.GetPartTypes === 'function'
      ? this.homeCardGridViewer.GetPartTypes()
      : undefined;
    if (viewerTypes && viewerTypes.length > 0) return viewerTypes;
    try {
      return DashboardEngine.Instance.DashboardPartTypes ?? [];
    } catch {
      return [];
    }
  }

  /** Total matching items (Data & Views + App/Custom parts) displayed in Home's Unified Part Gallery. */
  public get TotalFilteredHomeGalleryCount(): number {
    return this.FilteredHomeDataViewItems.length + this.FilteredWidgetCatalogItems.length;
  }

  // Cached icon lookups to avoid repeated method calls
  private resourceIconCache = new Map<string, string>();

  /** True when Home shows its classic overview: the greeting, Pinned and My applications. */
  public get ShowOverview(): boolean {
    return !this.isLoading && !this.CurrentDashboard && !this.IsCardGridActive;
  }

  /** True when Home shows its layered Card Grid / in-place dashboard view via `<mj-dashboard-viewer>`. */
  public get ShowCardGridView(): boolean {
    return !this.isLoading && this.IsCardGridActive && !this.ShowDashboardView;
  }

  /** True when Card Grid Home is currently displaying a user-selected dashboard in-place beneath the Home header. */
  public get IsShowingSelectedHomeDashboard(): boolean {
    return this.IsCardGridActive && this.CurrentDashboard !== null && !this.ShowDashboardView;
  }

  /** True when Home shows a selected dashboard in-place and the current user has edit or ownership rights on it. */
  public get CanEditCurrentHomeDashboard(): boolean {
    if (!this.IsShowingSelectedHomeDashboard || !this.CurrentDashboard) return false;
    const userId = this.ProviderToUse?.CurrentUser?.ID;
    if (!userId) return false;
    try {
      return DashboardEngine.Instance.CanUserEditDashboard(this.CurrentDashboard.ID, userId);
    } catch {
      return false;
    }
  }

  /** True when the selected in-place Home dashboard uses Card Grid Canvas mode (rather than Golden Layout). */
  public get IsSelectedHomeDashboardCardGrid(): boolean {
    return this.IsShowingSelectedHomeDashboard && this.CurrentDashboard !== null && !this.IsDisplayedHomeDashboardGoldenLayout;
  }

  /** Role IDs passed to Home's `<mj-dashboard-viewer>` (isolates Org Default when editing a selected Card Grid dashboard). */
  public get HomeViewerUserRoleIds(): string[] {
    if (this.IsEditingSelectedHomeDashboard && this.IsSelectedHomeDashboardCardGrid) {
      return GLOBAL_PREVIEW_ROLE_IDS;
    }
    return this.EffectiveUserRoleIds;
  }

  /** User overrides passed to Home's `<mj-dashboard-viewer>` (personal overlay on Default Home, draft refresh handle in selected edit mode). */
  public get HomeViewerUserOverrides(): CardGridUserOverrides | null {
    if (!this.IsShowingSelectedHomeDashboard) {
      return this.HomeCardGridOverrides;
    }
    return this.IsEditingSelectedHomeDashboard ? this.selectedDashboardUserOverrides : null;
  }

  /** Dashboard properties passed to `<mj-dashboard-part-dialog>` and `<mj-dashboard-properties-dialog>`. */
  public get ActiveHomeDialogProperties(): DashboardProperty[] {
    if (this.IsEditingSelectedHomeDashboard) {
      return typeof this.homeCardGridViewer?.GetDashboardProperties === 'function'
        ? this.homeCardGridViewer.GetDashboardProperties()
        : EMPTY_DASHBOARD_PROPERTIES;
    }
    return this.HomeCardGridProperties;
  }

  /** Dashboard event wires passed to `<mj-dashboard-properties-dialog>`. */
  public get ActiveHomeDialogWires(): DashboardWire[] {
    if (this.IsEditingSelectedHomeDashboard) {
      return typeof this.homeCardGridViewer?.GetWires === 'function'
        ? this.homeCardGridViewer.GetWires()
        : EMPTY_DASHBOARD_WIRES;
    }
    return this.HomeCardGridWires;
  }

  /** The dashboard entity currently rendered inside Home's `<mj-dashboard-viewer>` (selected dashboard or Default Home). */
  public get DisplayedHomeDashboardEntity(): MJDashboardEntity | null {
    return this.IsShowingSelectedHomeDashboard ? this.CurrentDashboard : this.HomeCardGridDashboardEntity;
  }

  /** True when the in-place Home dashboard uses Golden Layout (needs full-width & viewport-filling height). */
  public get IsDisplayedHomeDashboardGoldenLayout(): boolean {
    return (
      this.IsShowingSelectedHomeDashboard &&
      this.CurrentDashboard !== null &&
      InferDashboardLayoutMode(this.CurrentDashboard) === 'golden-layout'
    );
  }

  /** Icon class for the active in-place Home dashboard subtitle pill. */
  public get ActiveHomeDashboardIcon(): string {
    if (!this.CurrentDashboard) return 'fa-solid fa-house';
    const match =
      FindDashboard(this.PinnedDashboards, this.CurrentDashboard.ID) ??
      FindDashboard(this.OtherAccessibleDashboards, this.CurrentDashboard.ID);
    return match?.Icon || DefaultDashboardIcon(InferDashboardLayoutMode(this.CurrentDashboard));
  }

  /** Tooltip for the quiet gear button on Card Grid Home. */
  public get HomeHeaderGearTooltip(): string {
    if (this.IsShowingSelectedHomeDashboard && this.CurrentDashboard) {
      return `Home options · ${this.CurrentDashboard.Name}`;
    }
    return this.HomeCustomizeButtonTooltip;
  }

  /** True when per-user Card Grid overrides exist in `MJ: Dashboard User States`. */
  public get HasCardGridUserOverrides(): boolean {
    return HasHomeCardGridOverrides(this.HomeCardGridOverrides);
  }

  /** Effective horizontal container width for Core Home Card Grid (`'standard'` centered vs `'full'` edge-to-edge). */
  public get HomeEffectiveLayoutWidth(): CardGridLayoutWidth {
    if (this.IsShowingSelectedHomeDashboard && this.CurrentDashboard) {
      if (this.IsDisplayedHomeDashboardGoldenLayout) {
        return 'full';
      }
      return this.readDashboardCardGridWidth(this.CurrentDashboard);
    }
    return this.ResolvedHomeCardGrid?.LayoutWidth ?? DEFAULT_CARD_GRID_LAYOUT_WIDTH;
  }

  /** Tooltip and accessible label for Home's quiet View-mode Customize button. */
  public get HomeCustomizeButtonTooltip(): string {
    if (this.IsCardGridCustomizing) {
      return 'Finish customizing Home';
    }
    if (this.HomeLayerOverrideBreakdown.HasCustomizations) {
      const count = this.HomeLayerOverrideBreakdown.TotalCount;
      return `Personal layout active · ${count} ${count === 1 ? 'customization' : 'customizations'}`;
    }
    if (this.HomeLayerBaseScope === 'role') {
      return `Role layout active (${this.HomeLayerBaseRoleName || 'Assigned Role'}) — click to customize`;
    }
    return 'Customize Home layout';
  }

  /** Base placements currently hidden by the user so Widget Gallery can offer 1-click restore. */
  public get HiddenCustomizablePlacements(): HomeCustomizablePlacement[] {
    return this.CustomizableCardGridPlacements.filter(p => p.Hidden);
  }

  /** Effective role UUIDs used for single-winning-base Card Grid layout resolution. */
  public get EffectiveUserRoleIds(): string[] {
    if (this._cardGridUserRoleIds) {
      return this._cardGridUserRoleIds;
    }
    const roles = this.ProviderToUse?.CurrentUser?.UserRoles ?? [];
    return roles.map(ur => ur.RoleID).filter((id): id is string => Boolean(id));
  }

  /**
   * True when Home shows a dashboard in the full `<mj-dashboard-editor>` view:
   * - Always in classic Overview mode (`!IsCardGridActive`), or
   * - In Card Grid Home mode when explicitly creating/editing a dashboard (`DashboardStartsInEditMode || IsDashboardEditing`).
   * Otherwise, Card Grid Home swaps the selected dashboard in-place right under the Home header.
   */
  public get ShowDashboardView(): boolean {
    if (this.isLoading || this.CurrentDashboard === null) return false;
    return !this.IsCardGridActive || this.DashboardStartsInEditMode || this.IsDashboardEditing;
  }

  /** The name of the dashboard Home shows, from the dashboard cache; null on the overview. */
  public get CurrentDashboardName(): string | null {
    return this.CurrentDashboardId ? this.cachedDashboardName(this.CurrentDashboardId) : null;
  }

  /** True while the dashboard Home shows is in edit mode (see BaseResourceComponent.IsEditing). */
  public override IsEditing(): boolean {
    return this.IsDashboardEditing || this.IsEditingSelectedHomeDashboard;
  }

  constructor(
    private appManager: ApplicationManager,
    private recentAccessService: RecentAccessService,
    private cdr: ChangeDetectorRef
  ) {
    super();
    LoadHomeQuickAccessWidget();
    LoadHomePinnedShortcutsWidget();
    LoadHomeNotificationsSummaryWidget();
  }

  async GetResourceDisplayName(data: ResourceData): Promise<string> {
    return 'Home';
  }

  async GetResourceIconClass(data: ResourceData): Promise<string> {
    return '';
  }

  async ngAfterViewInit(): Promise<void> {
    // Get current user info
    this.CurrentUser = {
      Name: this.metadata.CurrentUser?.Name || 'User',
      Email: this.metadata.CurrentUser?.Email || '',
      FirstName: this.metadata.CurrentUser?.FirstName || ''
    };
    this.loadSectionStates();
    this.cardGridInitialized = true;
    this.RefreshHomeCardGridState();

    // The dashboard the tab's data names, for when the query-param stream has not delivered one
    const initialDashboard = this.GetQueryParams()[DASHBOARD_QUERY_PARAM]?.trim();
    if (initialDashboard && !this.requestedDashboardId) {
      this.requestedDashboardId = initialDashboard;
    }

    // Restore the user's persisted active Home dashboard preference for Card Grid Home mode
    if (this.IsCardGridActive) {
      const persistedActive = UserInfoEngine.Instance.GetSetting(HOME_ACTIVE_DASHBOARD_SETTING)?.trim();
      if (persistedActive) {
        this.savedActiveDashboardId = persistedActive;
      }
    }

    // The Dashboards part of the first load: the automatic app install and the dashboard cache
    const dashboardsLoad = this.loadDashboards();

    // Subscribe to applications list, filtering out the Home app. The loading view shows during the first load
    // only: a later reload of the list (an app install) keeps the page as it is, so an open dashboard and its edit
    // stay, and the overview keeps its apps until the new list arrives.
    this.appManager.Applications
      .pipe(takeUntil(this.destroy$))
      .subscribe(async apps => {
        // Exclude the Home app from the list (users are already on Home)
        this.Apps = apps.filter(app => app.Name !== 'Home');

        // Pre-compute display data for all apps
        await this.computeAppsDisplayData();

        // The page shows once the Dashboards part of the first load is done (see loadDashboards)
        await dashboardsLoad;

        // Re-hydrate Home Card Grid overrides & saved versions once DashboardEngine.DashboardUserStates is loaded
        if (this.IsCardGridActive) {
          this.RefreshHomeCardGridState();
        }

        this.isLoading = false;
        this.NotifyLoadComplete();

        // Apps changed → keep the agent's view of the launcher in sync.
        this.publishAgentContext();

        this.cdr.markForCheck();
      });

    // Subscribe to unread notifications (kept unsliced so agent context reflects true count)
    MJNotificationService.Notifications$
      .pipe(takeUntil(this.destroy$))
      .subscribe(notifications => {
        this.UnreadNotifications = notifications.filter(n => n.Unread);
        this.publishAgentContext();
        this.cdr.markForCheck();
      });

    // Subscribe to recent items
    this.recentAccessService.RecentItems
      .pipe(takeUntil(this.destroy$))
      .subscribe(items => {
        this.RecentItems = this.deduplicateRecents(items).slice(0, 5);
        this.publishAgentContext();
        this.cdr.markForCheck();
      });

    // The switcher, the dashboard pin names and the open dashboard follow changes to the dashboard cache
    ObserveDashboardLibraryChanges()
      .pipe(takeUntil(this.destroy$))
      .subscribe(() => this.refreshPinnedDashboards());

    this.NotifyLoadComplete();

    // Load recents asynchronously for agent navigation context (don't block rendering)
    this.loadRecents();

    // Load pin empty-state dismissal preference
    const hideSetting = UserInfoEngine.Instance.GetSetting('HomeApp.HidePinEmptyState');
    this.HidePinEmptyState = hideSetting === 'true';

    // Load pinned items
    await this.pinService.LoadPins();
    this.pinService.Pins$
      .pipe(takeUntil(this.destroy$))
      .subscribe(pins => {
        this.PinnedItems = pins;
        this.UngroupedPins = this.pinService.GetUngroupedPins();
        this.PinGroups = this.pinService.GetGroups();
        this.PinSections = [
          { Key: 'ungrouped', Group: null, Pins: this.UngroupedPins },
          ...this.PinGroups.map(group => ({ Key: `group:${group}`, Group: group, Pins: this.pinService.GetPinsInGroup(group) })),
        ];
        this.refreshPinnedDashboards();
      });

    // Resolve display names for record-type pins that have raw ID titles
    this.resolveRecordPinNames();

    // Resolve missing icons for Custom pins
    this.resolveCustomPinIcons();

    // Pre-warm engines used by the Add Pin panel so the first click feels instant.
    // DashboardEngine and QueryEngine already auto-start; UserViewEngine and ActionEngineBase
    // don't, so kick them off in the background (fire-and-forget — Config(false) is idempotent
    // and they cache their results, so a subsequent OpenAddPinPanel() call will be a no-op).
    UserViewEngine.Instance.Config(false, this.ProviderToUse.CurrentUser, this.ProviderToUse)
      .catch(err => console.warn('[Home] UserViewEngine pre-warm failed', err));
    ActionEngineBase.Instance.Config(false, this.ProviderToUse.CurrentUser, this.ProviderToUse)
      .catch(err => console.warn('[Home] ActionEngineBase pre-warm failed', err));

    // Publish the initial agent context and register the client tools the AI agent
    // can invoke against the Home surface. Ongoing re-emits happen in the subscriptions
    // above (apps, notifications, recents, pins).
    this.publishAgentContext();
    this.toolsReady = true;
    this.refreshSectionTools(true);
    this.navigationService.ResourceReattached$?.pipe(takeUntil(this.destroy$)).subscribe(resource => {
      if (resource === this) this.OnHomeDashboardLayoutReady();
    });
  }

  // ========================================
  // AI AGENT CONTEXT & CLIENT TOOLS
  // ========================================
  //
  // Only visible metadata dashboards can opt into draft section edits. The synthetic Home
  // layout, pin changes, saving and deletion remain under the user's control.
  private toolsReady = false;
  private registeredSections?: readonly DashboardSectionTool[];
  private homeSectionHost?: DashboardSectionHost;
  private homeSectionTools?: readonly DashboardSectionTool[];

  /** Bind after the viewer has loaded the selected dashboard, never to the outgoing layout. */
  public OnHomeDashboardLayoutReady(): void {
    queueMicrotask(() => {
      if (!this.toolsReady) return;
      this.refreshSectionTools();
    });
  }

  private refreshSectionTools(initial = false): void {
    if (!this.toolsReady) return;
    const sections = this.ShowDashboardView ? this.dashboardEditor?.SectionTools : this.inPlaceSectionTools();
    if (!initial && this.registeredSections === sections) return;
    this.registeredSections = sections;
    this.registerAgentClientTools();
  }

  private inPlaceSectionTools(): readonly DashboardSectionTool[] | undefined {
    const dashboard = this.CurrentDashboard;
    const viewer = this.homeCardGridViewer;
    if (!dashboard || !viewer || viewer.Dashboard !== dashboard || !this.IsSelectedHomeDashboardCardGrid) return;
    const host = this.homeSectionHost ??= this.createSectionHost(dashboard, viewer);
    if (!host.Read()) return;
    return this.homeSectionTools ??= BuildDashboardSectionTools(host);
  }

  /** Home edits Org Default only. Bind to this viewer, dashboard, provider and signed-in user. */
  private createSectionHost(dashboard: MJDashboardEntity, viewer: DashboardViewerComponent): DashboardSectionHost {
    const provider = this.ProviderToUse;
    const userID = provider.CurrentUser?.ID;
    const host: DashboardSectionHost = {
      Read: () => {
        if (!this.toolsReady || this.homeSectionHost !== host || this.navigationService.IsResourceDetached?.(this) ||
            !this.ShowCardGridView || !this.IsSelectedHomeDashboardCardGrid || this.CurrentDashboard !== dashboard ||
            this.homeCardGridViewer !== viewer || viewer.Dashboard !== dashboard || viewer.isLoading || viewer.AutoSave ||
            this.IsSavingSelectedHomeDashboard || dashboard.IsLoading || dashboard.IsSaving || !this.CanEditCurrentHomeDashboard ||
            this.ProviderToUse !== provider || !userID || !UUIDsEqual(provider.CurrentUser?.ID, userID) ||
            !CanEditDashboardSections(provider, dashboard) || !IsDashboardSectionVisible(this.hostElement.nativeElement)) return null;

        const saved = FindDashboard(DashboardEngine.Instance.Dashboards, dashboard.ID);
        if (!saved || saved.Type !== 'Config' || viewer.HasNewerSavedLayout(saved) || !viewer.getConfig()?.cardGrid) return null;
        const grid = this.activeSelectedDashboardCardGridConfig();
        return grid ? {
          DashboardID: dashboard.ID, Name: dashboard.Name, Target: 'global', RoleID: null,
          CardGrid: grid, Editing: this.IsEditingSelectedHomeDashboard,
        } : null;
      },
      BeginEdit: () => {
        if (!host.Read()) return false;
        this.StartEditingSelectedHomeDashboard();
        return !!host.Read()?.Editing;
      },
      Catalog: async () => {
        const draft = this.selectedDashboardDraftCardGrid;
        if (!host.Read()) return [];
        const widgets = await DiscoverPluggableWidgets(provider, 'dashboard');
        return draft === this.selectedDashboardDraftCardGrid && host.Read() ? widgets : [];
      },
      Commit: grid => {
        if (!host.Read()?.Editing) throw new Error('Dashboard draft unavailable.');
        this.commitSelectedDashboardCardGridDraft(grid);
      },
    };
    return host;
  }

  /**
   * Publish the current Home dashboard state to the AI agent via NavigationService.
   * The shaping lives in the pure {@link buildHomeAgentContext} helper so it stays
   * unit-testable. Called on init and on every meaningful state change.
   */
  private publishAgentContext(): void {
    const context = BuildHomeAgentContext({
      AppCount: this.Apps.length,
      VisibleAppCount: this.AppsDisplayData.length,
      AppNames: this.Apps.map(a => a.Name),
      PinnedItemCount: this.PinnedItems.length,
      PinGroupCount: this.PinGroups.length,
      PinGroupNames: this.PinGroups,
      PinNames: this.PinnedItems.map(p => this.PinName(p)),
      UnreadNotifications: this.UnreadNotifications.length,
      NotificationTitles: this.UnreadNotifications.map(n => n.Title ?? '(untitled)'),
      RecentItemsCount: this.RecentItems.length,
      RecentItems: this.buildRecentItemSummaries(),
      EditMode: this.EditMode,
      AddPanelOpen: this.AddPanelOpen,
      AddPanelSearchQuery: this.AddPanelSearchQuery,
      PinnedCollapsed: !this.PinnedExpanded,
      CurrentDashboardName: this.CurrentDashboardName,
      CurrentDashboardID: this.CurrentDashboardId,
      IsEditingDashboard: this.IsDashboardEditing || this.IsEditingSelectedHomeDashboard,
      PinnedDashboardNames: this.PinnedDashboards.map(d => d.Name),
    });
    this.navigationService.SetAgentContext(this, context);
    this.refreshSectionTools();
  }

  /** Structured recent-item summaries (display name + resource type) for the agent context. */
  private buildRecentItemSummaries(): RecentItemSummary[] {
    return this.RecentItems.map(item => ({
      Name: item.recordName || item.entityName || item.recordId,
      ResourceType: item.resourceType,
    }));
  }

  /**
   * Register the client tools the AI agent can invoke against the Home dashboard.
   * Keep the navigation tools when the selected dashboard contributes section tools.
   *
   * Tools:
   * - OpenApp: switch to an application by name (exact or partial match).
   * - OpenPin: open a pinned item by the name it shows (exact or partial match). A pinned dashboard opens inside Home.
   * - SearchPins: find pinned items by a name query (read-only — returns matches).
   * - OpenRecent: open a recently-accessed item by display name (read-only navigation).
   * - SearchAddPinPanel: open the Add Pin panel (if needed) and apply a search query.
   * - ClearAddPinPanelSearch: clear the Add Pin panel search query.
   * - OpenAddPinPanel / CloseAddPinPanel: toggle the Add Pin panel.
   * - ToggleSidebar: toggle the notifications/favorites/recents sidebar (on the overview only).
   * - TogglePinEditMode: toggle pin edit mode (reorder/rename UI affordances; on the overview only).
   * - SwitchHomeDashboard: show a pinned dashboard inside Home by its name (exact or partial match) or id, or "Home"
   *   for the overview.
   */
  private registerAgentClientTools(): void {
    this.navigationService.SetAgentClientTools(this, [
      {
        Name: 'OpenApp',
        Description: 'Switch to an application by its name (e.g. "Data Explorer", "Knowledge Hub").',
        ParameterSchema: { type: 'object', properties: { appName: { type: 'string' } }, required: ['appName'] },
        Handler: async (params: Record<string, unknown>) => this.toolOpenApp(params),
      },
      {
        Name: 'OpenPin',
        Description: 'Open a pinned item on the Home screen by the name it shows (exact or partial match). A pinned dashboard opens inside Home; other pins open as before.',
        ParameterSchema: { type: 'object', properties: { pinName: { type: 'string' } }, required: ['pinName'] },
        Handler: async (params: Record<string, unknown>) => this.toolOpenPin(params),
      },
      {
        Name: 'SearchPins',
        Description: 'Find pinned items on the Home screen whose name, as the pin shows it, matches a query (case-insensitive contains). Read-only — returns the matching pin names; does not open anything.',
        ParameterSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        Handler: async (params: Record<string, unknown>) => this.toolSearchPins(params),
      },
      {
        Name: 'OpenRecent',
        Description: 'Open a recently-accessed item from the Home sidebar by its display name (exact or partial match). Read-only navigation.',
        ParameterSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
        Handler: async (params: Record<string, unknown>) => this.toolOpenRecent(params),
      },
      {
        Name: 'SearchAddPinPanel',
        Description: 'Open the Add Pin panel (if not already open) and filter its available resources by a search query.',
        ParameterSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        Handler: async (params: Record<string, unknown>) => this.toolSearchAddPinPanel(params),
      },
      {
        Name: 'ClearAddPinPanelSearch',
        Description: 'Clear the search query in the Add Pin panel.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => this.toolClearAddPinPanelSearch(),
      },
      {
        Name: 'OpenAddPinPanel',
        Description: 'Open the Add Pin panel so the user can browse pinnable resources.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          await this.OpenAddPinPanel();
          this.publishAgentContext();
          return { Success: true };
        },
      },
      {
        Name: 'CloseAddPinPanel',
        Description: 'Close the Add Pin panel.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          this.CloseAddPinPanel();
          this.publishAgentContext();
          return { Success: true };
        },
      },
      {
        Name: 'TogglePinEditMode',
        Description: `Toggle pin edit mode on the Home overview (lets the user rename/reorder pins). This only changes the UI mode — it does not modify any pins. Pin edit mode shows on the ${HOME_OVERVIEW_NAME} overview only: while Home shows a dashboard, use SwitchHomeDashboard with "${HOME_OVERVIEW_NAME}" first.`,
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => this.toolTogglePinEditMode(),
      },
      {
        Name: 'SwitchHomeDashboard',
        Description: `Show a pinned dashboard inside Home by its name (exact or partial match) or id, or "${HOME_OVERVIEW_NAME}" to return to the Home overview. Navigation only — it does not pin, unpin, rename or edit dashboards. When the open dashboard has unsaved changes, the user is asked first.`,
        ParameterSchema: { type: 'object', properties: { dashboard: { type: 'string' } }, required: ['dashboard'] },
        Handler: async (params: Record<string, unknown>) => this.toolSwitchHomeDashboard(params),
      },
      ...(this.registeredSections ?? []),
    ]);
  }

  /** Resolve an app by name (exact then partial, case-insensitive) and switch to it. */
  private async toolOpenApp(params: Record<string, unknown>): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
    const parsed = ValidateStringParam(params['appName'], 'appName');
    if (!parsed.ok) {
      return parsed.result;
    }
    const appName = parsed.value.trim();
    if (!appName) {
      return { Success: false, ErrorMessage: 'appName is required.' };
    }
    const candidates: NamedRecord[] = this.Apps.map(a => ({ Name: a.Name }));
    const match = ResolveNamedRecord(appName, candidates);
    if (!match) {
      return { Success: false, ErrorMessage: BuildHomeNotFoundError(appName, 'app', candidates) };
    }
    const app = this.Apps.find(a => a.Name === match.Name);
    if (!app) {
      return { Success: false, ErrorMessage: BuildHomeNotFoundError(appName, 'app', candidates) };
    }
    await this.OnAppClick(app);
    return { Success: true, Data: { AppName: app.Name } };
  }

  /** The pinned items with the names they show, for the resolver. */
  private get pinNamedRecords(): PinRecord[] {
    return this.PinnedItems.map(pin => ({ Name: this.PinName(pin), Pin: pin }));
  }

  /**
   * Resolve a pinned item by the name it shows (exact then partial, case-insensitive) and open it. A pinned dashboard
   * opens inside Home. Focus stays where it is unless the change removed it (see refocusIfRemoved).
   */
  private async toolOpenPin(params: Record<string, unknown>): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
    const parsed = ValidateStringParam(params['pinName'], 'pinName');
    if (!parsed.ok) {
      return parsed.result;
    }
    const pinName = parsed.value.trim();
    if (!pinName) {
      return { Success: false, ErrorMessage: 'pinName is required.' };
    }
    const records = this.pinNamedRecords;
    const match = ResolveNamedRecord(pinName, records);
    if (!match) {
      return { Success: false, ErrorMessage: BuildHomeNotFoundError(pinName, 'pinned item', records) };
    }
    const opened = await this.switchViewForAgent(() => this.leaveEditModeAndOpenPin(match.Pin));
    if (!opened) {
      return { Success: false, ErrorMessage: `"${match.Name}" did not open. The pin may be broken, or the user kept editing the open dashboard.` };
    }
    return { Success: true, Data: { PinName: match.Name } };
  }

  /** Opens a pin for the agent. A pin does not open in edit mode: Home leaves it first, as Done does, and tells the agent. */
  private leaveEditModeAndOpenPin(pin: HomeAppPinnedItem): Promise<boolean> {
    if (this.EditMode) {
      this.ToggleEditMode();
      this.publishAgentContext();
    }
    return this.openPin(pin);
  }

  /** Find pinned items whose shown name matches a query (read-only — returns matches). */
  private toolSearchPins(params: Record<string, unknown>): AgentToolResult & { Data?: Record<string, unknown> } {
    const parsed = ValidateStringParam(params['query'], 'query');
    if (!parsed.ok) {
      return parsed.result;
    }
    const query = parsed.value.trim().toLowerCase();
    const names = this.PinnedItems.map(p => this.PinName(p));
    const matches = query ? names.filter(name => name.toLowerCase().includes(query)) : names;
    return { Success: true, Data: { Matches: matches, MatchCount: matches.length } };
  }

  /** Resolve a recent item by display name (exact then partial) and navigate to it. */
  private toolOpenRecent(params: Record<string, unknown>): AgentToolResult & { Data?: Record<string, unknown> } {
    const parsed = ValidateStringParam(params['name'], 'name');
    if (!parsed.ok) {
      return parsed.result;
    }
    const name = parsed.value.trim();
    if (!name) {
      return { Success: false, ErrorMessage: 'name is required.' };
    }
    // Build the same display name the context publishes, then resolve against it.
    const named: NamedRecord[] = this.RecentItems.map(item => ({
      Name: item.recordName || item.entityName || item.recordId,
    }));
    const match = ResolveNamedRecord(name, named);
    if (!match) {
      return { Success: false, ErrorMessage: BuildHomeNotFoundError(name, 'recent item', named) };
    }
    const idx = named.findIndex(n => n.Name === match.Name);
    const item = this.RecentItems[idx];
    if (!item) {
      return { Success: false, ErrorMessage: BuildHomeNotFoundError(name, 'recent item', named) };
    }
    this.OnRecentClick(item);
    return { Success: true, Data: { Name: match.Name, ResourceType: item.resourceType } };
  }

  /**
   * Shows a pinned dashboard in Home by id (any letter case) or name (exact, then partial), or the overview for
   * "Home". It uses the methods a switcher pick uses, so the user is asked first about unsaved changes. Unlike a pick,
   * it moves focus only when the switch removed it (see refocusIfRemoved).
   */
  private async toolSwitchHomeDashboard(params: Record<string, unknown>): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
    const parsed = ValidateStringParam(params['dashboard'], 'dashboard');
    if (!parsed.ok) {
      return parsed.result;
    }
    const reference = parsed.value.trim();
    if (!reference) {
      return { Success: false, ErrorMessage: 'dashboard is required.' };
    }
    if (reference.toLowerCase() === HOME_OVERVIEW_NAME.toLowerCase()) {
      return (await this.switchViewForAgent(() => this.GoHome()))
        ? { Success: true, Data: { HomeView: 'Overview' } }
        : { Success: false, ErrorMessage: `The ${HOME_OVERVIEW_NAME} overview did not open. The user kept editing the open dashboard.` };
    }
    const target = ResolvePinnedDashboardReference(reference, this.PinnedDashboards);
    if (!target) {
      const candidates: NamedRecord[] = [{ Name: HOME_OVERVIEW_NAME }, ...this.PinnedDashboards.map(d => ({ Name: d.Name }))];
      return { Success: false, ErrorMessage: BuildHomeNotFoundError(reference, 'pinned dashboard', candidates) };
    }
    // The switcher's list can trail the dashboard cache by a moment
    if (!this.findHomeDashboard(target.ID)) {
      return { Success: false, ErrorMessage: `"${target.Name}" did not open. The dashboard is not available.` };
    }
    if (!(await this.switchViewForAgent(() => this.OpenDashboardInHome(target.ID)))) {
      return { Success: false, ErrorMessage: `"${target.Name}" did not open. The user kept editing the open dashboard.` };
    }
    return { Success: true, Data: { CurrentDashboardName: target.Name } };
  }

  /**
   * Turns pin edit mode on or off. While a dashboard shows, where the pins do not show, it changes nothing: it neither
   * opens a collapsed Pinned section nor saves that.
   */
  private toolTogglePinEditMode(): AgentToolResult & { Data?: Record<string, unknown> } {
    if (this.CurrentDashboardId) {
      return { Success: false, ErrorMessage: overviewOnlyError('Pin edit mode') };
    }
    this.ToggleEditMode();
    this.publishAgentContext();
    return { Success: true, Data: { EditMode: this.EditMode } };
  }

  /** Open the Add Pin panel (if needed) and apply a search query. */
  private async toolSearchAddPinPanel(params: Record<string, unknown>): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
    const parsed = ValidateStringParam(params['query'], 'query');
    if (!parsed.ok) {
      return parsed.result;
    }
    if (!this.AddPanelOpen) {
      await this.OpenAddPinPanel();
    }
    this.AddPanelSearchQuery = parsed.value;
    this.publishAgentContext();
    this.cdr.markForCheck();
    return { Success: true, Data: { Query: parsed.value } };
  }

  /** Clear the Add Pin panel search query. */
  private toolClearAddPinPanelSearch(): AgentToolResult {
    this.AddPanelSearchQuery = '';
    this.publishAgentContext();
    this.cdr.markForCheck();
    return { Success: true };
  }

  ngOnDestroy(): void {
    this.toolsReady = false;
    this.homeSectionHost = undefined;
    super.ngOnDestroy();
    this.destroy$.next();
    this.destroy$.complete();
  }

  /**
   * Get a greeting based on time of day
   */
  get Greeting(): string {
    const hour = new Date().getHours();
    if (hour < 12) return 'Good morning';
    if (hour < 17) return 'Good afternoon';
    return 'Good evening';
  }

  /** @deprecated Use {@link Greeting}. */
  get greeting(): string {
    return this.Greeting;
  }

  /** The first name the greeting uses, or the user's display name. */
  public get GreetingName(): string {
    return this.CurrentUser?.FirstName || this.CurrentUser?.Name || 'User';
  }

  /**
   * Get formatted date string
   */
  get FormattedDate(): string {
    return new Date().toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric'
    });
  }

  /** @deprecated Use {@link FormattedDate}. */
  get formattedDate(): string {
    return this.FormattedDate;
  }

  /**
   * Navigate to an application
   */
  async OnAppClick(app: BaseApplication): Promise<void> {
    // Use NavigationService to switch to the app (handles tab creation if needed)
    await this.navigationService.SwitchToApp(app.ID);
  }

  /** @deprecated Use {@link OnAppClick}. */
  async onAppClick(app: BaseApplication): Promise<void> {
    return this.OnAppClick(app);
  }

  /**
   * Open app configuration dialog
   */
  OpenConfigDialog(): void {
    this.ShowConfigDialog = true;
    setTimeout(() => {
      if (this.AppConfigDialog) {
        this.AppConfigDialog.Open();
      }
    }, 0);
  }

  /** @deprecated Use {@link OpenConfigDialog}. */
  openConfigDialog(): void {
    return this.OpenConfigDialog();
  }

  /**
   * Handle when config is saved
   */
  OnConfigSaved(): void {
    this.ShowConfigDialog = false;
  }

  /** @deprecated Use {@link OnConfigSaved}. */
  onConfigSaved(): void {
    return this.OnConfigSaved();
  }

  /**
   * Pre-compute display data for all apps to avoid repeated calculations during change detection
   */
  private async computeAppsDisplayData(): Promise<void> {
    this.AppsDisplayData = await Promise.all(this.Apps.map(async app => {
      const navItems = await app.GetNavItems();
      const navItemsCount = navItems.length;
      const navItemsPreview = navItems.slice(0, 3).map(item => ({
        Label: item.Label,
        Icon: item.Icon || 'fa-solid fa-circle'
      }));

      return {
        app,
        color: app.GetColor() || 'var(--mj-brand-primary)',
        icon: app.Icon || 'fa-solid fa-cube',
        navItemsCount,
        navItemsPreview,
        showMoreItems: navItemsCount > 3,
        moreItemsCount: navItemsCount - 3
      };
    }));
  }

  /**
   * Track function for apps loop
   */
  TrackByApp(_index: number, item: AppDisplayData): string {
    return item.app.ID;
  }

  /** @deprecated Use {@link TrackByApp}. */
  trackByApp(_index: number, item: AppDisplayData): string {
    return this.TrackByApp(_index, item);
  }

  /**
   * Track function for nav items preview
   */
  TrackByNavItem(_index: number, item: { Label: string; Icon: string }): string {
    return item.Label;
  }

  /** @deprecated Use {@link TrackByNavItem}. */
  trackByNavItem(_index: number, item: { Label: string; Icon: string }): string {
    return this.TrackByNavItem(_index, item);
  }

  /**
   * Build a CompositeKey for a record. RecordID may be stored as either:
   * - Concatenated format: "FieldName|Value" or "Field1|Val1||Field2|Val2"
   * - Plain value: just the raw value (e.g. a GUID)
   */
  private buildCompositeKeyForRecord(entityName: string, recordId: string): CompositeKey | null {
    if (!recordId) return null;
    const entityInfo = this.metadata.Entities.find(e => e.Name === entityName);
    // A plain value can only be resolved against the entity's real key column(s)
    if (!entityInfo && !recordId.includes(CompositeKey.DefaultValueDelimiter)) return null;
    const compositeKey = CompositeKey.FromURLSegment(entityInfo, recordId);
    return compositeKey.KeyValuePairs.length > 0 ? compositeKey : null;
  }

  /**
   * Load recent items via the RecentAccessService
   */
  private async loadRecents(): Promise<void> {
    try {
      await this.recentAccessService.loadRecentItems(10);
    } catch (error) {
      console.error('Error loading recents:', error);
    } finally {
      this.cdr.markForCheck();
    }
  }

  /**
   * Navigate to a recent item using NavigationService
   */
  OnRecentClick(item: RecentAccessItem): void {
    // Use recordName if available, otherwise fall back to generic titles
    const name = item.recordName;

    switch (item.resourceType) {
      case 'view':
        this.navigationService.OpenView(item.recordId, name || 'View');
        break;
      case 'dashboard':
        this.openDashboard(item.recordId, name || 'Dashboard');
        break;
      case 'artifact':
        this.navigationService.OpenArtifact(item.recordId, name || 'Artifact');
        break;
      default: {
        // Regular record
        const compositeKey = this.buildCompositeKeyForRecord(item.entityName, item.recordId);
        if (compositeKey) {
          this.navigationService.OpenEntityRecord(item.entityName, compositeKey);
        }
      }
    }
  }

  /** @deprecated Use {@link OnRecentClick}. */
  onRecentClick(item: RecentAccessItem): void {
    return this.OnRecentClick(item);
  }

  /**
   * Get icon for an entity by name, using entity metadata Icon field (cached)
   */
  GetEntityIconByName(entityName: string): string {
    if (!entityName) return 'fa-solid fa-file';

    const cached = this.resourceIconCache.get(entityName);
    if (cached) return cached;

    const entityInfo = this.metadata.Entities.find(e => e.Name === entityName);
    const icon = entityInfo ? this.resolveEntityIcon(entityInfo.Icon) : 'fa-solid fa-file';

    this.resourceIconCache.set(entityName, icon);
    return icon;
  }

  /** @deprecated Use {@link GetEntityIconByName}. */
  getEntityIconByName(entityName: string): string {
    return this.GetEntityIconByName(entityName);
  }

  /**
   * Resolve an entity's Icon field to a full Font Awesome class string
   */
  private resolveEntityIcon(icon: string | undefined): string {
    if (!icon) return 'fa-solid fa-table';

    // Already has a style prefix
    if (icon.startsWith('fa-solid') || icon.startsWith('fa-regular') ||
        icon.startsWith('fa-light') || icon.startsWith('fa-brands') ||
        icon.startsWith('fa ')) {
      return icon;
    }
    // Has fa- prefix but no style
    if (icon.startsWith('fa-')) {
      return `fa-solid ${icon}`;
    }
    // Just an icon name like "table" or "users"
    return `fa-solid fa-${icon}`;
  }

  /**
   * Remove duplicate recent items (same entity + recordId). Keeps the first occurrence.
   */
  private deduplicateRecents(items: RecentAccessItem[]): RecentAccessItem[] {
    const seen = new Set<string>();
    return items.filter(item => {
      const key = `${item.entityName}-${item.recordId}`;
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  }

  // =============================================
  // DASHBOARDS APP AND CACHE
  // =============================================

  /**
   * The Dashboards part of Home's first load: the automatic Dashboards app install (at most once
   * per user) and the dashboard cache. Home stays on its loading view until both finish, so the
   * app-list reload that an install causes does not show a second loading view. Each install step
   * gives up after DASHBOARDS_APP_INSTALL_STEP_TIMEOUT_MS. The cache load has no time limit: Home
   * shows its loading view until the server answers or the load fails. Never rejects.
   */
  private async loadDashboards(): Promise<void> {
    await Promise.allSettled([AutoInstallDashboardsApp(this.appManager), this.loadDashboardCache()]);
  }

  /**
   * Loads the dashboard cache if it is not loaded yet, then reads the switcher's list and the dashboard pin names
   * from it and shows the dashboard the URL asks for (one Home cannot show is removed from the URL). A failed load is
   * only logged. Never rejects.
   */
  private async loadDashboardCache(): Promise<void> {
    try {
      await DashboardEngine.Instance.Config(false, this.ProviderToUse.CurrentUser, this.ProviderToUse);
    } catch (error) {
      LogError(`Home: could not load the dashboards: ${errorMessage(error)}`);
    }
    this.dashboardCacheLoaded = true;
    this.refreshPinnedDashboards();
    this.applyRequestedDashboard(true, true);
  }

  /** Reloads the dashboard cache, so a dashboard saved a moment ago is in it. A failure is only logged. */
  private async reloadDashboardCache(): Promise<void> {
    try {
      await DashboardEngine.Instance.Config(true, this.ProviderToUse.CurrentUser, this.ProviderToUse);
    } catch (error) {
      LogError(`Home: could not reload the dashboards: ${errorMessage(error)}`);
    }
  }

  /** The dashboards the user can open, from the dashboard cache; none when the user cannot read the cache. */
  private accessibleDashboards(): MJDashboardEntity[] {
    const engine = DashboardEngine.Instance;
    return engine.IsPermissionConstrained ? [] : engine.GetAccessibleDashboards(this.ProviderToUse.CurrentUser.ID);
  }

  /** Re-reads the switcher's list and the names dashboard pins show, and keeps the open dashboard in step with the cache. */
  private refreshPinnedDashboards(): void {
    const dashboards = this.accessibleDashboards();
    this.ActiveDashboardsCount = dashboards.length;
    this.PinnedDashboards = BuildPinnedDashboards(this.PinnedItems, dashboards);
    const excludeIds = this.HomeCardGridDashboardEntity?.ID ? [this.HomeCardGridDashboardEntity.ID] : [];
    this.OtherAccessibleDashboards = BuildOtherAccessibleDashboards(this.PinnedDashboards, dashboards, excludeIds);
    this.pinDashboardNames = BuildPinDashboardNames(this.PinnedItems, dashboards);
    this.syncCurrentDashboard(dashboards);
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  /**
   * Opens a dashboard in place of the preview tab, which is usually the tab that shows Home, so Back
   * returns to Home. A Shift-click opens it in a separate tab.
   */
  private openDashboard(dashboardId: string, dashboardName: string): void {
    this.navigationService.OpenDashboard(dashboardId, dashboardName);
  }

  /**
   * Follows a link from a panel of the dashboard Home shows: a record, a dashboard, a query, an app or a nav
   * item of an app, as the dashboard tab does. Other link types are only logged.
   */
  public OnDashboardNavigationRequested(event: DashboardNavRequestEvent): void {
    const request = event.request;
    // Read before the switch: every known type is handled, so `request` is `never` in the default branch.
    const requestType: string = request.type;
    switch (request.type) {
      case 'OpenEntityRecord': {
        const key = CompositeKey.FromURLSegment(this.ProviderToUse.EntityByName(request.entityName), request.recordId);
        this.navigationService.OpenEntityRecord(request.entityName, key);
        break;
      }
      case 'OpenDashboard':
        this.openDashboard(request.dashboardId, this.cachedDashboardName(request.dashboardId));
        break;
      case 'OpenQuery':
        this.navigationService.OpenQuery(request.queryId, 'Query');
        break;
      case 'OpenApplication':
      case 'OpenNavItem':
        this.openAppNavRequest(request);
        break;
      default:
        console.warn(`[Home] A dashboard panel asked for a link type that Home does not open: ${requestType}`);
    }
  }

  /**
   * Opens an app, or a nav item of an app, that a Home widget asked for — from the Card Grid or from a
   * panel of a custom Home dashboard alike. The app is matched by ID or by name, case-insensitively, so a
   * seeded pin's `appName: 'chat'` still opens the `Chat` app; a moved nav item or retired app is
   * redirected to its new home.
   */
  private openAppNavRequest(request: OpenApplicationNavRequest | OpenNavItemNavRequest): void {
    const apps = this.appManager.GetAllApps();
    if (request.type === 'OpenApplication') {
      // applicationId may hold the app's ID or its name.
      const app = FindHomeApp(apps, request.applicationId, request.applicationId);
      void this.navigationService.SwitchToApp(app?.ID ?? request.applicationId, request.resourceName);
      return;
    }
    if (!request.appName) {
      console.warn(`[Home] A widget asked for nav item "${request.navItemName}" without naming its app`);
      return;
    }
    const app = FindHomeApp(apps, request.appName);
    if (app) {
      void this.navigationService.SwitchToApp(app.ID, request.navItemName, request.queryParams);
    } else if (!this.openMovedOrRetiredNavItem(request.appName, request.navItemName, request.queryParams)) {
      console.warn(`[Home] A widget asked for app "${request.appName}", which was not found`);
    }
  }

  // =============================================
  // CORE HOME LAYERED CARD GRID MODE
  // =============================================

  /**
   * Toggles Core Home between classic Overview and layered Card Grid mode, persisting the
   * preference under `HomeApp.CardGridEnabled` in `UserInfoEngine`.
   */
  public ToggleCardGridMode(enabled?: boolean): void {
    const next = enabled !== undefined ? enabled : !this.IsCardGridActive;
    this._useCardGridLayout = next;
    UserInfoEngine.Instance.SetSettingDebounced(
      HOME_CARD_GRID_ENABLED_SETTING,
      next ? 'true' : 'false',
      this.ProviderToUse.CurrentUser,
    );
    if (!next) {
      this.IsCardGridCustomizing = false;
      this.IsEditingSelectedHomeDashboard = false;
      this.selectedDashboardDraftCardGrid = null;
      this.hasSelectedDashboardDraftChanges = false;
    }
    this.RefreshHomeCardGridState();
  }

  /** Monotonic sequence counter guarding async widget discovery against stale completions. */
  private widgetCatalogRequestSeq = 0;

  /** 8s upper bound on runtime `MJ: Components` widget discovery so slow backends never stall the modal spinner while compiled widgets are already shown. */
  private static readonly WIDGET_DISCOVERY_TIMEOUT_MS = 8000;

  @HostListener('document:keydown.escape')
  public OnHomeEscapeKey(): void {
    if (this.WidgetCatalogOpen) {
      void this.ToggleWidgetCatalog(false);
    }
  }

  /** Toggles Customize & Reorder mode on the Core Home Card Grid. */
  public ToggleCardGridCustomize(): void {
    this.IsCardGridCustomizing = !this.IsCardGridCustomizing;
    if (!this.IsCardGridCustomizing) {
      this.WidgetCatalogOpen = false;
      this.CloseHomePartDialogs();
    }
    this.refreshCustomizablePlacements();
    SafeDetectChanges(this.cdr);
  }

  // =============================================
  // IN-PLACE EDITING FOR SELECTED HOME DASHBOARD
  // =============================================

  /** Enters in-place edit mode on the currently selected Home dashboard (works for both Card Grid and Golden Layout). */
  public StartEditingSelectedHomeDashboard(): void {
    if (!this.CanEditCurrentHomeDashboard || this.IsSavingSelectedHomeDashboard || this.IsEditingSelectedHomeDashboard) {
      return;
    }
    this.IsCardGridCustomizing = false;
    this.WidgetCatalogOpen = false;
    this.CloseHomePartDialogs();
    this.IsEditingSelectedHomeDashboard = true;
    this.hasSelectedDashboardDraftChanges = false;
    if (this.homeCardGridViewer) {
      this.homeCardGridViewer.HasUnsavedChanges = false;
    }
    this.selectedDashboardDraftCardGrid = this.IsSelectedHomeDashboardCardGrid
      ? EnsureCardGridGlobalLayout(this.readSelectedDashboardCardGridConfig())
      : null;
    this.publishAgentContext();
    SafeDetectChanges(this.cdr);
  }

  /** Opens `<mj-dashboard-part-dialog Mode="add">` for the currently selected Home dashboard in edit mode. */
  public OpenSelectedDashboardAddPartDialog(): void {
    if (!this.IsEditingSelectedHomeDashboard || this.IsSavingSelectedHomeDashboard) return;
    this.WidgetCatalogOpen = false;
    this.HomeEditPartPanel = null;
    this.HomeInitialPartTypeName = null;
    this.HomePartDialogMode = 'add';
    SafeDetectChanges(this.cdr);
  }

  /** Saves in-place edits on the currently selected Home dashboard via `<mj-dashboard-viewer>` and exits edit mode. */
  public async SaveSelectedHomeDashboard(): Promise<void> {
    if (!this.IsEditingSelectedHomeDashboard || !this.CurrentDashboard || this.IsSavingSelectedHomeDashboard) {
      return;
    }
    const viewer = this.homeCardGridViewer;
    const dashboard = this.CurrentDashboard;
    if (!viewer) return;

    this.IsSavingSelectedHomeDashboard = true;
    SafeDetectChanges(this.cdr);
    try {
      this.syncSelectedDashboardDraftIntoViewer(viewer);
      const saved = await viewer.save();
      if (!saved) {
        this.handleSelectedDashboardSaveFailure(dashboard);
        return;
      }
      this.IsEditingSelectedHomeDashboard = false;
      this.selectedDashboardDraftCardGrid = null;
      this.hasSelectedDashboardDraftChanges = false;
      this.CloseHomePartDialogs();
      this.refreshPinnedDashboards();
      MJNotificationService.Instance.CreateSimpleNotification(`Saved "${dashboard.Name}"`, 'success', 2500);
      this.publishAgentContext();
    } catch (error) {
      this.handleSelectedDashboardSaveFailure(dashboard, error);
    } finally {
      this.IsSavingSelectedHomeDashboard = false;
      SafeDetectChanges(this.cdr);
      this.refreshSectionTools();
    }
  }

  /** Cancels in-place editing on the currently selected Home dashboard, asking to confirm when there are unsaved changes. */
  public async CancelEditingSelectedHomeDashboard(): Promise<void> {
    if (!this.IsEditingSelectedHomeDashboard || this.IsSavingSelectedHomeDashboard) return;
    if (this.hasUnsavedSelectedHomeDashboardChanges() && !(await this.confirmDiscardDashboardChanges())) {
      return;
    }
    this.discardSelectedHomeDashboardEdit();
  }

  /** Handles `(DashboardSaved)` emitted by Home's `<mj-dashboard-viewer>`. */
  public OnHomeViewerDashboardSaved(_dashboard: MJDashboardEntity): void {
    this.OnDashboardSaved();
  }

  /** Routes `+ Add Part` from `<mj-dashboard-viewer>`'s Card Grid floating bar to the active editing flow. */
  public OnHomeViewerAddPartRequested(): void {
    if (this.IsEditingSelectedHomeDashboard) {
      this.OpenSelectedDashboardAddPartDialog();
      return;
    }
    void this.ToggleWidgetCatalog();
  }

  /** Routes `Done` from `<mj-dashboard-viewer>`'s Card Grid floating bar to the active editing flow. */
  public OnHomeViewerDoneCustomizing(): void {
    if (this.IsEditingSelectedHomeDashboard) {
      if (this.hasUnsavedSelectedHomeDashboardChanges()) {
        void this.SaveSelectedHomeDashboard();
      } else {
        void this.CancelEditingSelectedHomeDashboard();
      }
      return;
    }
    this.ToggleCardGridCustomize();
  }

  /** Discards in-place edits on the selected Home dashboard and reloads the saved layout on the viewer. */
  private discardSelectedHomeDashboardEdit(): void {
    this.IsEditingSelectedHomeDashboard = false;
    this.selectedDashboardDraftCardGrid = null;
    this.hasSelectedDashboardDraftChanges = false;
    this.CloseHomePartDialogs();
    const viewer = this.homeCardGridViewer;
    if (viewer) {
      if (typeof viewer.ReloadFromSaved === 'function') {
        void viewer.ReloadFromSaved(this.CurrentDashboard).catch((error: unknown) => {
          LogError(`Home: could not reload the saved dashboard: ${errorMessage(error)}`);
        });
      } else {
        viewer.HasUnsavedChanges = false;
      }
    }
    this.publishAgentContext();
    SafeDetectChanges(this.cdr);
  }

  /** Pushes the mutated Card Grid base draft into `viewer.getConfig()` right before `viewer.save()`. */
  private syncSelectedDashboardDraftIntoViewer(viewer: DashboardViewerComponent): void {
    if (!this.IsSelectedHomeDashboardCardGrid || !this.selectedDashboardDraftCardGrid) return;
    const cfg = typeof viewer.getConfig === 'function' ? viewer.getConfig() : null;
    if (cfg) {
      cfg.layoutMode = 'card-grid';
      cfg.cardGrid = this.selectedDashboardDraftCardGrid;
    }
  }

  /** Reverts the dashboard entity on save failure, notifies the user, and keeps edit mode open so work is preserved. */
  private handleSelectedDashboardSaveFailure(dashboard: MJDashboardEntity, error?: unknown): void {
    const reason = this.selectedDashboardSaveFailureReason(dashboard, error);
    if (typeof dashboard.Revert === 'function') {
      dashboard.Revert();
    }
    LogError(`Home: could not save "${dashboard.Name}": ${reason || 'no reason given'}`);
    const message = reason
      ? `Could not save "${dashboard.Name}": ${reason}`
      : `Could not save "${dashboard.Name}"`;
    MJNotificationService.Instance.CreateSimpleNotification(message, 'error', 5000);
  }

  /** Extracts the most specific error reason for a failed in-place dashboard save. */
  private selectedDashboardSaveFailureReason(dashboard: MJDashboardEntity, error?: unknown): string {
    if (error !== undefined) return errorMessage(error);
    if (this.homeCardGridViewer?.LastSaveError) return this.homeCardGridViewer.LastSaveError;
    const latest = dashboard.LatestResult;
    return latest && !latest.Success ? latest.CompleteMessage : '';
  }

  /** Reads the selected dashboard's current `cardGrid` config from the viewer (falling back to `UIConfigDetails`). */
  private readSelectedDashboardCardGridConfig(): CardGridLayoutConfig | undefined {
    const viewerCfg = typeof this.homeCardGridViewer?.getConfig === 'function'
      ? this.homeCardGridViewer.getConfig()?.cardGrid
      : undefined;
    if (viewerCfg) return viewerCfg;
    if (!this.CurrentDashboard?.UIConfigDetails) return undefined;
    try {
      const parsed = JSON.parse(this.CurrentDashboard.UIConfigDetails) as { cardGrid?: CardGridLayoutConfig };
      return parsed.cardGrid;
    } catch {
      return undefined;
    }
  }

  /** Returns the active in-memory Card Grid draft for the selected Home dashboard in edit mode. */
  private activeSelectedDashboardCardGridConfig(): CardGridLayoutConfig | null {
    if (this.selectedDashboardDraftCardGrid) return this.selectedDashboardDraftCardGrid;
    const base = this.readSelectedDashboardCardGridConfig();
    return base ? EnsureCardGridGlobalLayout(base) : null;
  }

  /** Commits an immutable Card Grid mutation to the selected dashboard's draft and refreshes the viewer live. */
  private commitSelectedDashboardCardGridDraft(nextCardGrid: CardGridLayoutConfig): void {
    this.selectedDashboardDraftCardGrid = nextCardGrid;
    this.hasSelectedDashboardDraftChanges = true;
    const viewer = this.homeCardGridViewer;
    if (viewer) {
      const cfg = typeof viewer.getConfig === 'function' ? viewer.getConfig() : null;
      if (cfg) {
        cfg.layoutMode = 'card-grid';
        cfg.cardGrid = nextCardGrid;
      }
      viewer.HasUnsavedChanges = true;
    }
    this.selectedDashboardUserOverrides = { placements: {} };
    SafeDetectChanges(this.cdr);
  }

  /** Opens `<mj-dashboard-part-dialog Mode="edit">` for a panel/placement on the selected Home dashboard. */
  private openSelectedDashboardEditPartDialog(panelId: string): void {
    if (!this.IsEditingSelectedHomeDashboard || this.IsSavingSelectedHomeDashboard) return;
    const panel = typeof this.homeCardGridViewer?.GetPanel === 'function'
      ? this.homeCardGridViewer.GetPanel(panelId)
      : null;
    if (!panel) return;
    this.WidgetCatalogOpen = false;
    this.HomeInitialPartTypeName = null;
    this.HomeEditPartPanel = panel;
    this.HomePartDialogMode = 'edit';
    SafeDetectChanges(this.cdr);
  }

  /** Applies `<mj-dashboard-part-dialog>` results to the selected Home dashboard (Card Grid or Golden Layout). */
  private async applySelectedDashboardPartDialogResult(
    mode: DashboardPartDialogMode | null,
    panel: DashboardPanel | null,
    result: DashboardPartDialogResult,
  ): Promise<void> {
    if (this.IsSelectedHomeDashboardCardGrid) {
      this.applySelectedDashboardCardGridPart(mode, panel, result);
      return;
    }
    await this.applySelectedDashboardGoldenLayoutPart(mode, panel, result);
  }

  /** Applies a part add/edit result to the selected Card Grid dashboard's Org Default draft. */
  private applySelectedDashboardCardGridPart(
    mode: DashboardPartDialogMode | null,
    panel: DashboardPanel | null,
    result: DashboardPartDialogResult,
  ): void {
    const cardGrid = this.activeSelectedDashboardCardGridConfig();
    if (!cardGrid) return;
    const placementConfig = JSON.parse(JSON.stringify(result.Config)) as CardGridPlacementConfig;
    if (mode === 'add') {
      const added = AddPartToBaseLayout(cardGrid, 'global', null, {
        PartTypeName: result.PartType.Name,
        Title: result.Title,
        Icon: result.Icon,
        Config: placementConfig,
      });
      if (added.Placement) {
        this.commitSelectedDashboardCardGridDraft(added.CardGrid);
      }
      return;
    }
    if (mode === 'edit' && panel) {
      const nextCardGrid = UpdateBasePlacementConfig(cardGrid, 'global', null, panel.id, {
        Config: placementConfig,
        Title: result.Title,
        Icon: result.Icon,
      });
      this.commitSelectedDashboardCardGridDraft(nextCardGrid);
    }
  }

  /** Applies a part add/edit result to the selected Golden Layout dashboard via `<mj-dashboard-viewer>`. */
  private async applySelectedDashboardGoldenLayoutPart(
    mode: DashboardPartDialogMode | null,
    panel: DashboardPanel | null,
    result: DashboardPartDialogResult,
  ): Promise<void> {
    const viewer = this.homeCardGridViewer;
    if (!viewer || this.IsSavingSelectedHomeDashboard) return;
    try {
      if (mode === 'add') {
        await viewer.AddPanel(result.PartType.ID, result.Config, result.Title, result.Icon);
      } else if (mode === 'edit' && panel) {
        await viewer.UpdatePanelConfig(panel.id, result.Config, result.Title, result.Icon);
      }
    } catch (error) {
      const actionLabel = mode === 'add' ? 'add' : 'update';
      LogError(`Home: could not ${actionLabel} dashboard part: ${errorMessage(error)}`);
      MJNotificationService.Instance.CreateSimpleNotification(`Could not ${actionLabel} the part`, 'error', 3000);
    }
    SafeDetectChanges(this.cdr);
  }

  /** Handles add/configure/remove panel interactions emitted by `<mj-dashboard-viewer>` for a selected dashboard. */
  private handleSelectedDashboardPanelInteraction(event: PanelInteractionEvent): boolean {
    const action = event.payload?.['action'];
    if (action === 'add-panel-requested') {
      if (!this.IsEditingSelectedHomeDashboard) {
        if (!this.CanEditCurrentHomeDashboard) return true;
        this.StartEditingSelectedHomeDashboard();
      }
      this.OpenSelectedDashboardAddPartDialog();
      return true;
    }
    if ((action === 'configure-part-requested' || action === 'configure-part') && event.panelId) {
      if (this.IsEditingSelectedHomeDashboard) {
        this.openSelectedDashboardEditPartDialog(event.panelId);
      }
      return true;
    }
    if (action === 'remove-part-requested' && event.panelId) {
      if (!this.IsEditingSelectedHomeDashboard) return true;
      if (this.IsSelectedHomeDashboardCardGrid) {
        const cardGrid = this.activeSelectedDashboardCardGridConfig();
        if (cardGrid) {
          this.commitSelectedDashboardCardGridDraft(RemoveBasePlacement(cardGrid, 'global', null, event.panelId));
        }
      } else {
        void this.confirmRemoveSelectedDashboardPanel(event.panelId);
      }
      return true;
    }
    return false;
  }

  /** Confirms and removes a Golden Layout panel from the selected Home dashboard in edit mode. */
  private async confirmRemoveSelectedDashboardPanel(panelId: string): Promise<void> {
    const viewer = this.homeCardGridViewer;
    const panel = typeof viewer?.GetPanel === 'function' ? viewer.GetPanel(panelId) : null;
    if (!viewer || !panel) return;
    const partTypeName = typeof viewer.GetPartTypeForPanel === 'function'
      ? viewer.GetPartTypeForPanel(panelId)?.Name
      : undefined;
    const confirmed = await this.confirmService.ConfirmDelete(RemovePartConfirmOptions(panel.title, partTypeName));
    if (!confirmed || !this.IsEditingSelectedHomeDashboard || viewer !== this.homeCardGridViewer) return;
    try {
      viewer.ConfirmRemovePanel(panelId);
    } catch (error) {
      LogError(`Home: could not remove dashboard part: ${errorMessage(error)}`);
      MJNotificationService.Instance.CreateSimpleNotification('Could not remove the part', 'error', 3000);
    }
    SafeDetectChanges(this.cdr);
  }

  /** Opens or closes the Core Home Widget Gallery modal and discovers pluggable widgets when opened. */
  public async ToggleWidgetCatalog(open?: boolean): Promise<void> {
    const next = open !== undefined ? open : !this.WidgetCatalogOpen;
    this.WidgetCatalogOpen = next;
    const reqSeq = ++this.widgetCatalogRequestSeq;
    if (!next) {
      this.WidgetCatalogLoading = false;
      SafeDetectChanges(this.cdr);
      return;
    }

    // Immediately populate compiled Angular widgets synchronously so the gallery is never empty/0 available.
    if (this.DiscoveredHomeWidgets.length === 0) {
      const compiled = DiscoverCompiledWidgets(BaseDashboardPart)
        .filter(widget => widget.SupportedSurfaces.includes('home'));
      if (compiled.length > 0) {
        this.DiscoveredHomeWidgets = compiled;
        this.refreshWidgetCatalogItems();
      }
    }

    this.WidgetCatalogLoading = this.DiscoveredHomeWidgets.length === 0;
    SafeDetectChanges(this.cdr);

    try {
      await this.LoadHomeWidgetCatalog();
    } catch (err) {
      LogError(`Home Widget Gallery discovery failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (reqSeq === this.widgetCatalogRequestSeq) {
        this.WidgetCatalogLoading = false;
        SafeDetectChanges(this.cdr);
      }
    }
  }

  /** Discovers compiled Angular and published+approved runtime ComponentSpec widgets for the Home surface. */
  public async LoadHomeWidgetCatalog(): Promise<void> {
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    try {
      const timeoutPromise = new Promise<null>(resolve => {
        timeoutHandle = setTimeout(() => resolve(null), HomeDashboardComponent.WIDGET_DISCOVERY_TIMEOUT_MS);
      });
      const discovered = await Promise.race([
        DiscoverPluggableWidgets(this.ProviderToUse, 'home'),
        timeoutPromise,
      ]);
      if (discovered !== null) {
        this.DiscoveredHomeWidgets = discovered;
      } else if (this.DiscoveredHomeWidgets.length === 0) {
        this.DiscoveredHomeWidgets = DiscoverCompiledWidgets(BaseDashboardPart)
          .filter(widget => widget.SupportedSurfaces.includes('home'));
      }
      this.refreshWidgetCatalogItems();
    } finally {
      if (timeoutHandle !== null) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  /** Switches the active owning-application filter pill in the Home Part Gallery. */
  public SetWidgetCatalogAppFilter(appKey: string): void {
    this.WidgetCatalogAppFilter = appKey;
    this.applyHomeGalleryFilters();
    SafeDetectChanges(this.cdr);
  }

  /** Toggles the collapsed-by-default Advanced Filters row (All Types / Compiled / Runtime). */
  public ToggleWidgetCatalogAdvanced(): void {
    this.WidgetCatalogAdvancedOpen = !this.WidgetCatalogAdvancedOpen;
    SafeDetectChanges(this.cdr);
  }

  /** Switches the active execution-type filter in the Home Part Gallery Advanced Filters row. */
  public SetWidgetCatalogFilter(filter: HomeWidgetCatalogFilterKind): void {
    this.WidgetCatalogFilter = filter;
    this.applyHomeGalleryFilters();
    SafeDetectChanges(this.cdr);
  }

  /** Updates the live search query in the Home Part Gallery. */
  public OnWidgetCatalogSearchChange(query: string): void {
    this.WidgetCatalogSearchQuery = query;
    this.applyHomeGalleryFilters();
    SafeDetectChanges(this.cdr);
  }

  /** Routes a `Data & Views` card click (`Entity View`, `Saved Query`, `AI Artifact`, `Web Page`) into `<mj-dashboard-part-dialog Mode="add">`. */
  public AddDataViewPartFromCatalog(item: PartGalleryBuiltInPartItem): void {
    this.WidgetCatalogOpen = false;
    this.HomeEditPartPanel = null;
    this.HomeInitialPartTypeName = item.PartTypeName;
    this.HomePartDialogMode = 'add';
    SafeDetectChanges(this.cdr);
  }

  /** Opens `<mj-dashboard-part-dialog Mode="edit">` for a Core Home Card Grid placement. */
  public OpenHomeEditPartDialog(placementId: string): void {
    const panel = this.homeCardGridViewer?.GetPanel(placementId) ?? null;
    if (!panel) return;
    if (!this.IsCardGridCustomizing) {
      this.IsCardGridCustomizing = true;
      this.refreshCustomizablePlacements();
    }
    this.WidgetCatalogOpen = false;
    this.HomeInitialPartTypeName = null;
    this.HomeEditPartPanel = panel;
    this.HomePartDialogMode = 'edit';
    SafeDetectChanges(this.cdr);
  }

  /** Saves a newly added or edited part from `<mj-dashboard-part-dialog>` to the selected dashboard or Core Home's personal layer. */
  public OnHomePartDialogSaved(result: DashboardPartDialogResult): void {
    const mode = this.HomePartDialogMode;
    const panel = this.HomeEditPartPanel;
    this.CloseHomePartDialogs();

    if (this.IsEditingSelectedHomeDashboard) {
      void this.applySelectedDashboardPartDialogResult(mode, panel, result);
      return;
    }

    const activeConfig = this.HomeCardGridValidation?.Valid
      ? this.resolveCandidateCardGridConfig()
      : BuildDefaultHomeCardGridConfig();
    const placementConfig = JSON.parse(JSON.stringify(result.Config)) as CardGridPlacementConfig;

    if (mode === 'add') {
      const added = AddHomeCardGridPart(
        activeConfig,
        this.HomeCardGridOverrides,
        {
          PartTypeName: result.PartType.Name,
          Title: result.Title,
          Icon: result.Icon,
          Config: placementConfig,
        },
        {
          UserRoleIds: this.EffectiveUserRoleIds,
          Provider: this.ProviderToUse,
          Versions: this.HomeSavedVersions,
        },
      );
      if (added.Applied) {
        this.HomeCardGridOverrides = added.Overrides;
        this.HomeActiveVersionId = null;
        this.applyResolvedHomeCardGrid(activeConfig);
        this.refreshWidgetCatalogItems();
      }
      SafeDetectChanges(this.cdr);
      return;
    }

    if (mode === 'edit' && panel) {
      const updated = UpdateHomeCardGridPlacementConfig(
        activeConfig,
        this.HomeCardGridOverrides,
        panel.id,
        {
          Config: placementConfig,
          Title: result.Title,
          Icon: result.Icon,
        },
        {
          UserRoleIds: this.EffectiveUserRoleIds,
          Provider: this.ProviderToUse,
          Versions: this.HomeSavedVersions,
        },
      );
      if (updated.Applied) {
        this.HomeCardGridOverrides = updated.Overrides;
        this.HomeActiveVersionId = null;
        this.applyResolvedHomeCardGrid(activeConfig);
        this.refreshWidgetCatalogItems();
      }
      SafeDetectChanges(this.cdr);
    }
  }

  /** Opens `<mj-dashboard-properties-dialog>` for Core Home or the active selected Home dashboard. */
  public OpenHomePropertiesDialog(): void {
    if (!this.IsCardGridActive || this.IsSavingSelectedHomeDashboard) return;
    this.WidgetCatalogOpen = false;
    this.HomePropertiesDialogPanels = typeof this.homeCardGridViewer?.GetAllPanels === 'function'
      ? this.homeCardGridViewer.GetAllPanels()
      : [];
    this.HomePropertiesDialogOpen = true;
    SafeDetectChanges(this.cdr);
  }

  /** Persists Properties & Event Wires to the selected dashboard draft (in edit mode) or Core Home's personal layer. */
  public async OnHomePropertiesDialogSaved(result: DashboardPropertiesDialogResult): Promise<void> {
    this.CloseHomePartDialogs();
    if (this.IsEditingSelectedHomeDashboard) {
      const viewer = this.homeCardGridViewer;
      if (viewer) {
        try {
          await viewer.SetPropertiesAndWires(result.Properties, result.Wires);
        } catch (error) {
          LogError(`Home: could not update dashboard properties: ${errorMessage(error)}`);
          MJNotificationService.Instance.CreateSimpleNotification('Could not update the properties', 'error', 3000);
        }
      }
      SafeDetectChanges(this.cdr);
      return;
    }
    this.HomeCardGridProperties = result.Properties;
    this.HomeCardGridWires = result.Wires;
    if (this.homeCardGridViewer) {
      await this.homeCardGridViewer.SetPropertiesAndWires(result.Properties, result.Wires);
      this.homeCardGridViewer.HasUnsavedChanges = false;
    }
    await SaveHomeCardGridUserOverlay(this.HomeCardGridOverrides, this.ProviderToUse, {
      Versions: this.HomeSavedVersions,
      ActiveVersionId: this.HomeActiveVersionId,
      Properties: this.HomeCardGridProperties,
      Wires: this.HomeCardGridWires,
    });
    SafeDetectChanges(this.cdr);
  }

  /** Closes Core Home's Part Configuration and Properties/Wires dialogs. */
  public CloseHomePartDialogs(): void {
    this.HomePartDialogMode = null;
    this.HomeInitialPartTypeName = null;
    this.HomeEditPartPanel = null;
    this.HomePropertiesDialogOpen = false;
    this.HomePropertiesDialogPanels = [];
    SafeDetectChanges(this.cdr);
  }

  /** Adds a discovered pluggable widget to Core Home's user overlay and persists to `MJ: Dashboard User States`. */
  public AddWidgetFromCatalog(widget: WidgetDiscoveryMetadata): void {
    const activeConfig = this.HomeCardGridValidation?.Valid
      ? this.resolveCandidateCardGridConfig()
      : BuildDefaultHomeCardGridConfig();
    const res = AddHomeCardGridWidget(
      activeConfig,
      this.HomeCardGridOverrides,
      widget,
      {
        UserRoleIds: this.EffectiveUserRoleIds,
        Provider: this.ProviderToUse,
        Versions: this.HomeSavedVersions,
      },
    );
    if (res.Applied) {
      this.HomeCardGridOverrides = res.Overrides;
      this.HomeActiveVersionId = null;
      this.applyResolvedHomeCardGrid(activeConfig);
      this.refreshWidgetCatalogItems();
      this.cdr.markForCheck();
      if (res.Placement && HasRequiredPropsWithoutDefaults(widget)) {
        const createdId = res.Placement.placementId;
        Promise.resolve().then(() => this.OpenHomeEditPartDialog(createdId));
      }
    }
  }

  /** Removes a user-added widget placement from Core Home's overlay and cleans up its per-placement state. */
  public async RemoveUserAddedWidget(placementId: string): Promise<void> {
    const res = await RemoveHomeCardGridUserWidget(
      this.HomeCardGridOverrides,
      placementId,
      {
        Provider: this.ProviderToUse,
        DashboardScopeId: CORE_HOME_DASHBOARD_SCOPE_ID,
        Versions: this.HomeSavedVersions,
      },
    );
    if (res.Removed) {
      const activeConfig = this.HomeCardGridValidation?.Valid
        ? this.resolveCandidateCardGridConfig()
        : BuildDefaultHomeCardGridConfig();
      this.HomeCardGridOverrides = res.Overrides;
      this.HomeActiveVersionId = null;
      this.applyResolvedHomeCardGrid(activeConfig);
      this.refreshWidgetCatalogItems();
      this.cdr.markForCheck();
    }
  }

  /** Removes a catalog widget's added placement directly from the Widget Catalog Picker. */
  public async RemoveWidgetFromCatalog(item: HomeWidgetCatalogItem): Promise<void> {
    const targetId = item.AddedPlacementIds[item.AddedPlacementIds.length - 1];
    if (!targetId) return;
    await this.RemoveUserAddedWidget(targetId);
  }

  /** Removes a widget by its `WidgetDiscoveryMetadata` when clicked in `<mj-widget-namespace-browser>`. */
  public async RemoveWidgetByMetadataFromCatalog(widget: WidgetDiscoveryMetadata): Promise<void> {
    const match = this.WidgetCatalogItems.find(
      item => item.Metadata.WidgetId.toLowerCase() === widget.WidgetId.toLowerCase(),
    );
    if (match) {
      await this.RemoveWidgetFromCatalog(match);
    }
  }

  /** Moves an unlocked Core Home Card Grid placement up or down and persists to `MJ: Dashboard User States`. */
  public MoveCardGridPlacement(placementId: string, direction: 'up' | 'down'): void {
    const activeConfig = this.HomeCardGridValidation?.Valid
      ? this.resolveCandidateCardGridConfig()
      : BuildDefaultHomeCardGridConfig();
    const res = ReorderHomeCardGridPlacement(
      activeConfig,
      this.HomeCardGridOverrides,
      placementId,
      direction,
      {
        UserRoleIds: this.EffectiveUserRoleIds,
        Provider: this.ProviderToUse,
        Versions: this.HomeSavedVersions,
      },
    );
    if (res.Applied) {
      this.HomeCardGridOverrides = res.Overrides;
      this.HomeActiveVersionId = null;
      this.applyResolvedHomeCardGrid(activeConfig);
    }
  }

  /** Resizes an unlocked Core Home Card Grid placement's `colSpan`, optional `rowSpan`, and optional `heightPx` and persists to `MJ: Dashboard User States`. */
  public ResizeCardGridPlacement(placementId: string, colSpan: number, rowSpan?: number, heightPx?: number | null): void {
    const activeConfig = this.HomeCardGridValidation?.Valid
      ? this.resolveCandidateCardGridConfig()
      : BuildDefaultHomeCardGridConfig();
    const res = ResizeHomeCardGridPlacement(
      activeConfig,
      this.HomeCardGridOverrides,
      placementId,
      colSpan,
      rowSpan,
      {
        UserRoleIds: this.EffectiveUserRoleIds,
        Provider: this.ProviderToUse,
        Versions: this.HomeSavedVersions,
        ...(heightPx !== undefined ? { HeightPx: heightPx } : {}),
      },
    );
    if (res.Applied) {
      this.HomeCardGridOverrides = res.Overrides;
      this.HomeActiveVersionId = null;
      this.applyResolvedHomeCardGrid(activeConfig);
    }
  }

  /** Hides or shows an unlocked Core Home Card Grid placement and persists to `MJ: Dashboard User States`. */
  public ToggleCardGridPlacementHidden(placementId: string): void {
    const current = this.CustomizableCardGridPlacements.find(p => p.PlacementId === placementId);
    if (!current || current.Locked) return;
    const activeConfig = this.HomeCardGridValidation?.Valid
      ? this.resolveCandidateCardGridConfig()
      : BuildDefaultHomeCardGridConfig();
    const res = ToggleHomeCardGridPlacementHidden(
      activeConfig,
      this.HomeCardGridOverrides,
      placementId,
      !current.Hidden,
      {
        UserRoleIds: this.EffectiveUserRoleIds,
        Provider: this.ProviderToUse,
        Versions: this.HomeSavedVersions,
      },
    );
    if (res.Applied) {
      this.HomeCardGridOverrides = res.Overrides;
      this.HomeActiveVersionId = null;
      this.applyResolvedHomeCardGrid(activeConfig);
    }
  }

  /** Opens the Confirm Reset dialog when triggered from `<mj-dashboard-viewer>`'s floating bar. */
  public OnHomeCardGridResetRequested(): void {
    if (this.homeLayerBar) {
      this.homeLayerBar.OpenResetDialog();
      this.cdr.markForCheck();
    } else {
      void this.ResetHomeCardGrid({ SaveSnapshot: true, SnapshotName: '' });
    }
  }

  /** Updates Core Home's personal horizontal container width (`'standard' | 'full'`) live and persists to `MJ: Dashboard User States`. */
  public OnHomeLayoutWidthChange(layoutWidth: CardGridLayoutWidth): void {
    const activeConfig = this.HomeCardGridValidation?.Valid
      ? this.resolveCandidateCardGridConfig()
      : BuildDefaultHomeCardGridConfig();
    const res = SetHomeCardGridLayoutWidth(
      activeConfig,
      this.HomeCardGridOverrides,
      layoutWidth,
      {
        UserRoleIds: this.EffectiveUserRoleIds,
        Provider: this.ProviderToUse,
        Versions: this.HomeSavedVersions,
      },
    );
    this.HomeCardGridOverrides = res.Overrides;
    this.HomeActiveVersionId = null;

    const catalog = this.CardGridWidgetCatalog ?? undefined;
    const validated = ResolveValidatedHomeCardGridLayout(activeConfig, {
      UserRoleIds: this.EffectiveUserRoleIds,
      UserOverrides: this.HomeCardGridOverrides,
      ResolveWidget: (ref: CardGridWidgetRef) => ResolveHomeWidgetDescriptor(ref, catalog),
    });
    this.ResolvedHomeCardGrid = validated.ResolvedLayout;
    this.HomeLayerOverrideBreakdown = ComputeOverrideBreakdown(
      validated.EffectiveConfig,
      this.HomeCardGridOverrides,
      this.EffectiveUserRoleIds,
      'home',
    );
    this.cdr.markForCheck();
  }

  /**
   * Restores Core Home's winning Role or Global base Card Grid layout in `MJ: Dashboard User States`,
   * optionally saving a snapshot first, and cleans up unlocked per-placement widget settings.
   */
  public async ResetHomeCardGrid(event?: ConfirmResetOverridesEvent): Promise<void> {
    const activeConfig = this.HomeCardGridValidation?.Valid
      ? this.resolveCandidateCardGridConfig()
      : BuildDefaultHomeCardGridConfig();
    const resetResult = await ResetHomeCardGridToDefault(activeConfig, {
      UserRoleIds: this.EffectiveUserRoleIds,
      Provider: this.ProviderToUse,
      DashboardScopeId: CORE_HOME_DASHBOARD_SCOPE_ID,
      ExistingOverrides: this.HomeCardGridOverrides,
      Versions: this.HomeSavedVersions,
      SaveSnapshot: event?.SaveSnapshot === true,
      SnapshotName: event?.SnapshotName,
    });
    this.HomeCardGridOverrides = resetResult.EmptyOverrides;
    this.HomeSavedVersions = resetResult.Versions;
    this.HomeActiveVersionId = null;
    if (this.homeCardGridViewer) {
      await this.homeCardGridViewer.ResetToDefault();
    }
    this.applyResolvedHomeCardGrid(activeConfig);
    this.refreshWidgetCatalogItems();
    this.WidgetCatalogOpen = false;
    const baseLabel = this.HomeLayerBaseScope === 'role'
      ? `Role Default (${this.HomeLayerBaseRoleName || 'Assigned Role'})`
      : 'Org Default';
    MJNotificationService.Instance.CreateSimpleNotification(
      event?.SaveSnapshot ? `Saved snapshot & reset Home to ${baseLabel}.` : `Reset Home to ${baseLabel}.`,
      'info',
      3000,
    );
    this.cdr.markForCheck();
  }

  /** Saves a named snapshot of Core Home's current personal layout to `MJ: Dashboard User States`. */
  public async OnHomeSaveVersionRequested(rawName: string): Promise<void> {
    const name = rawName.trim() || BuildDefaultSnapshotName(false);
    const summary = FormatVersionChangeSummary(this.HomeLayerOverrideBreakdown);
    const nextVersions = AppendLayoutVersion(this.HomeSavedVersions, {
      name,
      autoSaved: false,
      summary,
      overlay: this.HomeCardGridOverrides,
    });
    this.HomeSavedVersions = nextVersions;
    this.HomeActiveVersionId = nextVersions[0]?.id ?? null;

    await SaveHomeCardGridUserOverlay(this.HomeCardGridOverrides, this.ProviderToUse, {
      Versions: this.HomeSavedVersions,
      ActiveVersionId: this.HomeActiveVersionId,
    });
    MJNotificationService.Instance.CreateSimpleNotification(`Saved Home layout snapshot "${name}".`, 'success', 2500);
    this.cdr.markForCheck();
  }

  /** Restores a previously saved Core Home layout snapshot from `MJ: Dashboard User States`. */
  public async OnHomeRestoreVersionRequested(versionId: string): Promise<void> {
    const match = FindLayoutVersion(this.HomeSavedVersions, versionId);
    if (!match) return;
    const activeConfig = this.HomeCardGridValidation?.Valid
      ? this.resolveCandidateCardGridConfig()
      : BuildDefaultHomeCardGridConfig();
    this.HomeCardGridOverrides = CloneCardGridOverrides(match.overlay);
    this.HomeActiveVersionId = match.id;

    await SaveHomeCardGridUserOverlay(this.HomeCardGridOverrides, this.ProviderToUse, {
      Versions: this.HomeSavedVersions,
      ActiveVersionId: this.HomeActiveVersionId,
    });
    this.applyResolvedHomeCardGrid(activeConfig);
    this.refreshWidgetCatalogItems();
    MJNotificationService.Instance.CreateSimpleNotification(`Restored Home layout "${match.name}".`, 'success', 2500);
    this.cdr.markForCheck();
  }

  /** Deletes a saved Core Home layout snapshot from `MJ: Dashboard User States`. */
  public async OnHomeDeleteVersionRequested(versionId: string): Promise<void> {
    this.HomeSavedVersions = RemoveLayoutVersion(this.HomeSavedVersions, versionId);
    if (this.HomeActiveVersionId === versionId) {
      this.HomeActiveVersionId = null;
    }
    await SaveHomeCardGridUserOverlay(this.HomeCardGridOverrides, this.ProviderToUse, {
      Versions: this.HomeSavedVersions,
      ActiveVersionId: this.HomeActiveVersionId,
    });
    this.cdr.markForCheck();
  }

  /** Handles upward navigation requests emitted by Core Home Card Grid widgets. */
  public OnHomeCardGridNavigationRequested(event: DashboardNavRequestEvent): void {
    const request = event.request;
    switch (request.type) {
      case 'OpenEntityRecord': {
        const key = CompositeKey.FromURLSegment(this.ProviderToUse.EntityByName(request.entityName), request.recordId);
        this.navigationService.OpenEntityRecord(request.entityName, key);
        break;
      }
      case 'OpenDashboard': {
        if (this.findHomeDashboard(request.dashboardId)) {
          this.OnSwitcherPick(request.dashboardId);
        } else {
          this.openDashboard(request.dashboardId, this.cachedDashboardName(request.dashboardId));
        }
        break;
      }
      case 'OpenQuery':
        this.navigationService.OpenQuery(request.queryId, 'Query');
        break;
      case 'OpenApplication':
      case 'OpenNavItem':
        this.openAppNavRequest(request);
        break;
    }
  }

  /** Applies direct-manipulation drag-and-drop reorder (including optional 2D row breaks & rebalanced colSpans) from `<mj-dashboard-viewer>`. */
  public OnCardGridPlacementReordered(event: {
    placementId: string;
    targetIndex: number;
    orderedIds: string[];
    startNewRowOverrides?: Record<string, boolean>;
    colSpanOverrides?: Record<string, number>;
  }): void {
    if (this.IsEditingSelectedHomeDashboard) {
      const cardGrid = this.activeSelectedDashboardCardGridConfig();
      if (!cardGrid) return;
      const nextCardGrid = ReorderBasePlacements(
        cardGrid,
        'global',
        null,
        event.orderedIds,
        event.startNewRowOverrides,
        event.colSpanOverrides,
      );
      this.commitSelectedDashboardCardGridDraft(nextCardGrid);
      return;
    }
    if (this.IsShowingSelectedHomeDashboard) return;
    const activeConfig = this.HomeCardGridValidation?.Valid
      ? this.resolveCandidateCardGridConfig()
      : BuildDefaultHomeCardGridConfig();
    const res = ApplyHomeCardGridReorderOrder(
      activeConfig,
      this.HomeCardGridOverrides,
      event.orderedIds,
      {
        UserRoleIds: this.EffectiveUserRoleIds,
        Provider: this.ProviderToUse,
        Versions: this.HomeSavedVersions,
        StartNewRowOverrides: event.startNewRowOverrides,
        ColSpanOverrides: event.colSpanOverrides,
      },
    );
    if (res.Applied || event.startNewRowOverrides || event.colSpanOverrides) {
      const merged = ApplyStartNewRowOverridesToUserOverrides(
        res.Applied ? res.Overrides : this.HomeCardGridOverrides,
        event.startNewRowOverrides,
      );
      this.HomeCardGridOverrides = merged;
      this.HomeActiveVersionId = null;
      if (event.startNewRowOverrides || event.colSpanOverrides) {
        void SaveHomeCardGridUserOverlay(merged, this.ProviderToUse, {
          Versions: this.HomeSavedVersions,
          ActiveVersionId: null,
        });
      }
      this.applyResolvedHomeCardGrid(activeConfig);
    }
  }

  /** Applies direct-manipulation 2D edge/corner drag resize (`colSpan`, optional `rowSpan`, and optional `heightPx`) from `<mj-dashboard-viewer>`. */
  public OnCardGridPlacementResized(event: {
    placementId: string;
    colSpan: number;
    rowSpan?: number;
    heightPx?: number | null;
  }): void {
    if (this.IsEditingSelectedHomeDashboard) {
      const cardGrid = this.activeSelectedDashboardCardGridConfig();
      if (!cardGrid) return;
      const nextCardGrid = ResizeBasePlacement(
        cardGrid,
        'global',
        null,
        event.placementId,
        event.colSpan,
        event.rowSpan,
        event.heightPx,
      );
      this.commitSelectedDashboardCardGridDraft(nextCardGrid);
      return;
    }
    if (this.IsShowingSelectedHomeDashboard) return;
    this.ResizeCardGridPlacement(event.placementId, event.colSpan, event.rowSpan, event.heightPx);
  }

  /** Starts dragging a widget from the Widget Gallery onto the visual canvas. */
  public OnCatalogWidgetDragStart(event: DragEvent, widget: WidgetDiscoveryMetadata): void {
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'copy';
      event.dataTransfer.setData('application/x-mj-widget-id', widget.WidgetId);
      event.dataTransfer.setData('text/plain', widget.Title);
    }
  }

  /** Adds a widget dropped directly from the Widget Gallery onto the visual canvas. */
  public OnCardGridWidgetDropped(event: { widgetId: string; targetIndex: number }): void {
    const match = this.DiscoveredHomeWidgets.find(w => w.WidgetId === event.widgetId);
    if (!match) return;
    this.AddWidgetFromCatalog(match);
  }

  /** Handles panel remove/configure and custom widget actions bubbled from `<mj-dashboard-viewer>` in Card Grid mode. */
  public OnHomeCardGridPanelInteraction(event: PanelInteractionEvent): void {
    if (this.IsShowingSelectedHomeDashboard && this.handleSelectedDashboardPanelInteraction(event)) {
      return;
    }
    const action = event.payload?.['action'];
    if (action === 'remove-part-requested' && event.panelId) {
      const isUserAdded = this.CustomizableCardGridPlacements.some(
        p => p.PlacementId === event.panelId && p.IsUserAdded,
      );
      if (isUserAdded) {
        void this.RemoveUserAddedWidget(event.panelId);
      } else {
        this.ToggleCardGridPlacementHidden(event.panelId);
      }
      return;
    }
    if (action === 'configure-part-requested' && event.panelId) {
      this.OpenHomeEditPartDialog(event.panelId);
      return;
    }
    if (action === 'configure-part') {
      if (event.panelId) {
        this.OpenHomeEditPartDialog(event.panelId);
      } else {
        this.IsCardGridCustomizing = true;
        this.refreshCustomizablePlacements();
        this.cdr.markForCheck();
      }
      return;
    }
    if (action === 'AddPinRequested') {
      void this.OpenAddPinPanel();
      return;
    }
    if (action === 'OpenDashboardsRequested') {
      if (this.PinnedDashboards.length > 0) {
        this.OnSwitcherPick(this.PinnedDashboards[0].ID);
      } else {
        void EnsureDashboardsApp(this.appManager).then(app => {
          if (app) {
            void this.navigationService.SwitchToApp(app.ID);
          }
        });
      }
      return;
    }
    if (action === 'OpenPin') {
      const values = event.payload?.['values'] as Record<string, string | number | boolean | null> | undefined;
      const pinId = typeof values?.['pinId'] === 'string' ? values['pinId'] : null;
      const pin = pinId ? this.PinnedItems.find(p => p.Id === pinId) : null;
      if (pin) {
        this.OnPinClick(pin);
      }
    }
  }

  /**
   * Re-evaluates whether Core Home layered Card Grid mode is active, hydrates `HomeApp.CardGridUserOverlay`
   * from `UserInfoEngine`, runs Gate G11 validation (falling back to compiled Angular defaults on invalid
   * layouts), and builds the virtual `MJDashboardEntity` for `<mj-dashboard-viewer>`.
   */
  public RefreshHomeCardGridState(): void {
    const dataConfig = this.Data?.Configuration;
    const dataLayoutMode = typeof dataConfig?.['layoutMode'] === 'string' ? dataConfig['layoutMode'] : null;
    const dataCardGrid = dataConfig?.['cardGrid'] as CardGridLayoutConfig | undefined;

    if (this._useCardGridLayout !== null) {
      this.IsCardGridActive = this._useCardGridLayout;
    } else if (dataLayoutMode === 'classic') {
      this.IsCardGridActive = false;
    } else {
      this.IsCardGridActive = Boolean(
        this._cardGridLayoutConfig
        || dataCardGrid
        || dataLayoutMode === 'card-grid'
        || IsHomeCardGridSettingEnabled(this.ProviderToUse),
      );
    }

    if (!this.IsCardGridActive) {
      this.ResolvedHomeCardGrid = null;
      this.HomeCardGridDashboardEntity = null;
      this.CustomizableCardGridPlacements = [];
      this.cdr.markForCheck();
      return;
    }

    const userState = ReadCachedHomeCardGridUserState(this.ProviderToUse);
    this.HomeCardGridOverrides = userState.overlay;
    this.HomeSavedVersions = userState.versions;
    this.HomeActiveVersionId = userState.activeVersionId;
    this.HomeCardGridProperties = userState.properties ?? [];
    this.HomeCardGridWires = userState.wires ?? [];
    const candidateConfig = this.resolveCandidateCardGridConfig();
    this.applyResolvedHomeCardGrid(candidateConfig);
  }

  private resolveCandidateCardGridConfig(): CardGridLayoutConfig {
    const dataCardGrid = this.Data?.Configuration?.['cardGrid'] as CardGridLayoutConfig | undefined;
    return this._cardGridLayoutConfig ?? dataCardGrid ?? BuildDefaultHomeCardGridConfig();
  }

  private applyResolvedHomeCardGrid(candidateConfig: CardGridLayoutConfig): void {
    const catalog = this.CardGridWidgetCatalog ?? undefined;
    const result = ResolveValidatedHomeCardGridLayout(candidateConfig, {
      UserRoleIds: this.EffectiveUserRoleIds,
      UserOverrides: this.HomeCardGridOverrides,
      ResolveWidget: (ref: CardGridWidgetRef) => ResolveHomeWidgetDescriptor(ref, catalog),
    });

    this.ResolvedHomeCardGrid = result.ResolvedLayout;
    this.HomeCardGridValidation = result.ValidationResult;
    this.HomeCardGridUsedFallback = result.UsedFallback;
    this.HomeCardGridDashboardEntity = BuildVirtualHomeDashboardEntity(
      BuildDefaultHomeDashboardConfig(result.EffectiveConfig, this.HomeCardGridProperties, this.HomeCardGridWires),
      this.ProviderToUse,
      CORE_HOME_DASHBOARD_SCOPE_ID,
    );
    this.refreshCustomizablePlacements(result.EffectiveConfig);
    this.HomeLayerBaseScope = result.ResolvedLayout.WinningScope;
    const providerRoles = (this.ProviderToUse?.Roles ?? []).map(r => ({ ID: r.ID, Name: r.Name }));
    this.HomeLayerBaseRoleName = ResolveWinningRoleName(
      result.EffectiveConfig,
      result.ResolvedLayout.WinningRoleId,
      providerRoles,
    );
    this.HomeLayerOverrideBreakdown = ComputeOverrideBreakdown(
      result.EffectiveConfig,
      this.HomeCardGridOverrides,
      this.EffectiveUserRoleIds,
      'home',
    );
    this.HomeLayerPlacementItems = this.CustomizableCardGridPlacements.map(p => ({
      PlacementId: p.PlacementId,
      Title: p.Title,
      Icon: p.Icon,
      ColSpan: p.ColSpan,
      RowSpan: p.RowSpan,
      Order: p.Order,
      Locked: p.Locked,
      Hidden: p.Hidden,
      IsUserAdded: p.IsUserAdded,
    }));
    this.refreshWidgetCatalogItems();
    this.cdr.markForCheck();
  }

  private refreshWidgetCatalogItems(): void {
    this.HomeDataViewItems = BuildBuiltInDataViewGalleryItems(this.HomePartTypes);
    this.WidgetCatalogAppPills = BuildPartGalleryAppPills(this.DiscoveredHomeWidgets, this.HomeDataViewItems.length);
    if (
      this.WidgetCatalogAppFilter !== PART_GALLERY_APP_ALL
      && !this.WidgetCatalogAppPills.some(pill => pill.Key === this.WidgetCatalogAppFilter)
    ) {
      this.WidgetCatalogAppFilter = PART_GALLERY_APP_ALL;
    }
    this.WidgetCatalogItems = BuildHomeWidgetCatalogItems(
      this.DiscoveredHomeWidgets,
      this.HomeCardGridOverrides,
    );
    this.HomeAddedWidgetIds = this.WidgetCatalogItems
      .filter(item => item.IsAdded)
      .map(item => item.Metadata.WidgetId);
    this.applyHomeGalleryFilters();
  }

  private applyHomeGalleryFilters(): void {
    this.FilteredHomeDataViewItems = this.HomeDataViewItems.filter(item =>
      MatchesDataViewGalleryFilters(item, this.WidgetCatalogAppFilter, this.WidgetCatalogFilter, this.WidgetCatalogSearchQuery),
    );
    this.FilteredWidgetCatalogItems = FilterHomeWidgetCatalog(
      this.WidgetCatalogItems,
      this.WidgetCatalogFilter,
      this.WidgetCatalogSearchQuery,
      this.WidgetCatalogAppFilter,
    );
  }

  private refreshCustomizablePlacements(effectiveConfig?: CardGridLayoutConfig): void {
    const cfg = effectiveConfig ?? (
      this.HomeCardGridValidation?.Valid
        ? this.resolveCandidateCardGridConfig()
        : BuildDefaultHomeCardGridConfig()
    );
    this.CustomizableCardGridPlacements = ListHomeCustomizablePlacements(
      cfg,
      this.HomeCardGridOverrides,
      this.EffectiveUserRoleIds,
    );
  }

  /** The dashboard's name from the dashboard cache, or 'Dashboard' when the cache does not have it. */
  private cachedDashboardName(dashboardId: string): string {
    const engine = DashboardEngine.Instance;
    if (engine.IsPermissionConstrained) {
      return 'Dashboard';
    }
    return engine.Dashboards.find(d => UUIDsEqual(d.ID, dashboardId))?.Name ?? 'Dashboard';
  }

  // =============================================
  // DASHBOARD VIEW
  // =============================================

  /**
   * Shows a dashboard inside Home in place of the overview and writes it to the URL (?dashboard=<id>). Only a Config
   * dashboard the user can open shows in Home. Asks first when the open dashboard has unsaved changes. Returns false
   * when the dashboard did not open.
   */
  public async OpenDashboardInHome(dashboardId: string, startInEditMode = false): Promise<boolean> {
    const dashboard = this.findHomeDashboard(dashboardId);
    if (!dashboard) return false;
    if (UUIDsEqual(dashboard.ID, this.CurrentDashboardId)) return true;
    if (!(await this.confirmLeaveDashboard())) return false;
    // Another open of the same dashboard (a double click) finished meanwhile
    if (UUIDsEqual(dashboard.ID, this.CurrentDashboardId)) return true;
    this.requestedDashboardId = dashboard.ID;
    this.setCurrentDashboard(dashboard, startInEditMode);
    if (this.IsCardGridActive) {
      this.persistActiveHomeDashboard(dashboard.ID);
    }
    this.UpdateQueryParams({ [DASHBOARD_QUERY_PARAM]: dashboard.ID });
    void this.recentAccessService.LogAccess('MJ: Dashboards', dashboard.ID, 'dashboard');
    return true;
  }

  /**
   * Returns to Default Home (switcher Home, breadcrumb Home) and removes the dashboard from the URL. Asks first when
   * the open dashboard has unsaved changes. Returns false when the user keeps editing.
   */
  public async GoHome(): Promise<boolean> {
    if (!this.CurrentDashboardId) return true;
    if (!(await this.confirmLeaveDashboard())) return false;
    if (this.IsCardGridActive) {
      this.persistActiveHomeDashboard(null);
    }
    this.closeDashboardView();
    return true;
  }

  /**
   * A pick in a Dashboards switcher, or the breadcrumb's Home: null returns to the overview, an id opens that
   * dashboard in Home. Focus then moves to what shows.
   */
  public OnSwitcherPick(dashboardId: string | null): void {
    void this.followSwitcherPick(dashboardId);
  }

  /**
   * Manage pins (switcher): returns to Home and opens pin management — the Add Pin drawer in Card Grid mode, or
   * inline pin edit mode on classic Overview. When the user keeps editing an open dashboard, Home stays on it and
   * focus goes to its title.
   */
  public async ManagePins(): Promise<void> {
    const home = await this.GoHome();
    if (home) {
      if (this.IsCardGridActive) {
        await this.OpenAddPinPanel();
      } else if (!this.EditMode) {
        this.ToggleEditMode();
      }
    }
    this.focusShownView();
  }

  /** The switcher's New dashboard: asks to leave unsaved changes first, then asks for the name. */
  public async OpenNewDashboardDialog(): Promise<void> {
    if (!(await this.confirmLeaveDashboard())) return;
    this.NewDashboardNameMaxLength = DashboardNameMaxLength(this.ProviderToUse);
    this.ShowNewDashboardDialog = true;
    this.cdr.markForCheck();
  }

  /** Closes the name dialog; nothing is created. */
  public OnNewDashboardCancelled(): void {
    this.ShowNewDashboardDialog = false;
    this.cdr.markForCheck();
  }

  /**
   * Creates the named dashboard, pins it to Home and shows it in Home in edit mode. When the save fails, the
   * dialog stays open with the name and the user is told. A second Create while one runs is ignored.
   */
  public async OnNewDashboardNamed(name: string): Promise<void> {
    if (this.IsCreatingDashboard) return;
    this.IsCreatingDashboard = true;
    this.cdr.markForCheck();
    try {
      const dashboard = await CreateBlankDashboard(this.ProviderToUse, name);
      if (!dashboard) {
        MJNotificationService.Instance.CreateSimpleNotification('Could not create the dashboard', 'error', 3000);
        return;
      }
      await this.reloadDashboardCache();
      this.pinService.AddPin(BuildDashboardPinInput(dashboard));
      this.ShowNewDashboardDialog = false;
      if (!(await this.OpenDashboardInHome(dashboard.ID, true))) {
        this.openDashboard(dashboard.ID, dashboard.Name);
      }
    } catch (error) {
      LogError(`Home: could not open the new dashboard: ${errorMessage(error)}`);
      MJNotificationService.Instance.CreateSimpleNotification('Could not open the new dashboard', 'error', 3000);
    } finally {
      this.IsCreatingDashboard = false;
      this.cdr.markForCheck();
    }
  }

  /** Opens the dashboard in a tab of the Dashboards app, installing the app first when the user lacks it. */
  public async OpenDashboardInDashboardsApp(dashboard: MJDashboardEntity): Promise<void> {
    const app = await EnsureDashboardsApp(this.appManager);
    this.navigationService.OpenDashboard(dashboard.ID, dashboard.Name, app ? { applicationId: app.ID } : undefined);
  }

  /** Opens the currently active in-place Home dashboard inside the Dashboards app for full studio editing. */
  public OpenCurrentDashboardInDashboardsApp(): void {
    if (this.CurrentDashboard) {
      void this.OpenDashboardInDashboardsApp(this.CurrentDashboard);
    }
  }

  /**
   * The editor entered or left edit mode. The editor can report leaving it while Home renders (it drops an edit when
   * it gets another dashboard), so this sets no state the template reads, and tells the agent after the render.
   */
  public OnDashboardEditingChange(editing: boolean): void {
    this.IsDashboardEditing = editing;
    queueMicrotask(() => this.publishAgentContext());
  }

  /**
   * The editor saved the dashboard, or its saved name changed: the switcher and the pin names read the new name from
   * the cache.
   */
  public OnDashboardSaved(): void {
    this.refreshPinnedDashboards();
  }

  /** The editor has shown a dashboard. Its title gets focus when Home asked for that (see focusTitleOnLoad). */
  public OnDashboardViewLoaded(dashboard: MJDashboardEntity): void {
    this.OnHomeDashboardLayoutReady();
    if (this.focusTitleOnLoad && UUIDsEqual(dashboard.ID, this.focusTitleOnLoad)) {
      this.focusTitleOnLoad = null;
      this.focusInHome(DASHBOARD_TITLE_SELECTOR);
    }
  }

  /**
   * The editor could not show the dashboard: Home returns to its overview and tells the user. A dashboard that a URL
   * change named stays in the URL, since a write would add a history entry that every later Back lands on again. Any
   * other dashboard is removed from the URL: one the user opened in Home, or the one Home opened with on its first load,
   * so the tab does not keep it.
   */
  public OnDashboardViewLoadFailed(): void {
    const namedByUrl = this.urlShownDashboardId !== null && UUIDsEqual(this.urlShownDashboardId, this.CurrentDashboardId);
    this.closeDashboardView(DASHBOARD_NOT_AVAILABLE, !namedByUrl);
  }

  /** Applies the dashboard the URL names, for back and forward, deep links and pins of Home. */
  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    const requested = params[DASHBOARD_QUERY_PARAM]?.trim() || null;
    if (UUIDsEqual(requested, this.requestedDashboardId)) return;
    if (this.hasUnsavedDashboardChanges()) {
      void this.followDashboardParamAfterConfirm(requested);
      return;
    }
    this.requestedDashboardId = requested;
    this.applyRequestedDashboard(false);
  }

  /**
   * Asks before a URL change leaves unsaved changes. When the user keeps editing, writes the open dashboard back to the
   * URL.
   */
  private async followDashboardParamAfterConfirm(requested: string | null): Promise<void> {
    if (!(await this.confirmLeaveDashboard())) {
      this.UpdateQueryParams({ [DASHBOARD_QUERY_PARAM]: this.CurrentDashboardId });
      return;
    }
    this.requestedDashboardId = requested;
    this.applyRequestedDashboard(false);
  }

  /**
   * Shows the dashboard the URL asks for, once the dashboard cache has loaded: the dashboard view for a Config
   * dashboard the user can open, else the overview. For a dashboard Home cannot show, the user is told, and
   * `removeFromUrl` removes it from the URL. After a URL change (back, forward, a deep link into the open tab) the URL
   * stays as it is: a write then would add a history entry that every later Back lands on again. After a URL change,
   * Home also notes that the URL named the dashboard it shows (see OnDashboardViewLoadFailed).
   */
  private applyRequestedDashboard(removeFromUrl: boolean, restoreSaved = false): void {
    if (!this.dashboardCacheLoaded) return;
    const requested = this.requestedDashboardId;
    if (requested) {
      const dashboard = this.findHomeDashboard(requested);
      if (!dashboard) {
        this.closeDashboardView(DASHBOARD_NOT_AVAILABLE, removeFromUrl);
        return;
      }
      this.setCurrentDashboard(dashboard, false);
      this.urlShownDashboardId = removeFromUrl ? null : dashboard.ID;
      return;
    }

    if (restoreSaved && this.IsCardGridActive && this.savedActiveDashboardId) {
      const saved = this.findHomeDashboard(this.savedActiveDashboardId);
      if (saved) {
        this.setCurrentDashboard(saved, false);
        this.urlShownDashboardId = null;
        return;
      }
      this.persistActiveHomeDashboard(null);
    }

    this.setCurrentDashboard(null, false);
    this.urlShownDashboardId = null;
  }

  /** Persists the user's chosen active Home dashboard in `UserInfoEngine` (empty string resets to Default Home). */
  private persistActiveHomeDashboard(dashboardId: string | null): void {
    this.savedActiveDashboardId = dashboardId;
    try {
      UserInfoEngine.Instance.SetSettingDebounced(HOME_ACTIVE_DASHBOARD_SETTING, dashboardId ?? '');
    } catch {
      // Ignore in stripped test environments where UserInfoEngine is not initialized
    }
  }

  /** Reads the configured Card Grid layout width (`'standard' | 'full'`) of a Config dashboard, defaulting to `'full'`. */
  private readDashboardCardGridWidth(dashboard: MJDashboardEntity): CardGridLayoutWidth {
    if (!dashboard.UIConfigDetails) return 'full';
    try {
      const parsed = JSON.parse(dashboard.UIConfigDetails) as { cardGrid?: { layoutWidth?: string } };
      return parsed?.cardGrid?.layoutWidth === 'standard' ? 'standard' : 'full';
    } catch {
      return 'full';
    }
  }

  /**
   * Keeps the open dashboard in step with the cache: one that is gone, or that the user can no longer open, returns
   * Home to the overview.
   */
  private syncCurrentDashboard(dashboards: readonly MJDashboardEntity[]): void {
    if (!this.dashboardCacheLoaded || !this.CurrentDashboardId || FindDashboard(dashboards, this.CurrentDashboardId)) return;
    this.closeDashboardView('The dashboard is no longer available');
  }

  /**
   * Returns Home to its overview and, with a notice, tells the user. `removeFromUrl` also removes the dashboard from
   * the URL; that write runs after the current call stack, and only when no dashboard shows by then.
   */
  private closeDashboardView(notice?: string, removeFromUrl = true): void {
    this.requestedDashboardId = null;
    this.setCurrentDashboard(null, false);
    if (removeFromUrl) {
      queueMicrotask(() => {
        if (!this.CurrentDashboardId) {
          this.UpdateQueryParams({ [DASHBOARD_QUERY_PARAM]: null });
        }
      });
    }
    if (notice) {
      MJNotificationService.Instance.CreateSimpleNotification(notice, 'warning', 3000);
    }
  }

  /**
   * Shows `dashboard` (or the overview for null). Home keeps the object it was given for the same dashboard: the
   * editor follows the dashboard cache itself after a save, so a new copy of the same dashboard is not pushed to it.
   */
  private setCurrentDashboard(dashboard: MJDashboardEntity | null, startInEditMode: boolean): void {
    if (UUIDsEqual(dashboard?.ID, this.CurrentDashboardId)) return;
    this.homeSectionHost = undefined;
    this.homeSectionTools = undefined;
    this.CurrentDashboard = dashboard;
    this.CurrentDashboardId = dashboard?.ID ?? null;
    this.DashboardStartsInEditMode = dashboard !== null && startInEditMode;
    this.IsDashboardEditing = false;
    this.IsEditingSelectedHomeDashboard = false;
    this.IsSavingSelectedHomeDashboard = false;
    this.selectedDashboardDraftCardGrid = null;
    this.hasSelectedDashboardDraftChanges = false;
    this.focusTitleOnLoad = null;
    this.urlShownDashboardId = null;
    this.EditingPinId = null;
    if (dashboard !== null) {
      this.IsCardGridCustomizing = false;
      this.WidgetCatalogOpen = false;
      this.HomePartDialogMode = null;
      this.HomePropertiesDialogOpen = false;
    }
    this.HidePinMenu();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  /** A Config dashboard the user can open, by id (any letter case), or null. */
  private findHomeDashboard(dashboardId: string): MJDashboardEntity | null {
    const dashboard = FindDashboard(this.accessibleDashboards(), dashboardId);
    return dashboard && CanShowInHome(dashboard) ? dashboard : null;
  }

  /** True while the open dashboard is in edit mode with changes the editor or in-place viewer has not saved. */
  private hasUnsavedDashboardChanges(): boolean {
    return (this.IsDashboardEditing && (this.dashboardEditor?.HasUnsavedChanges ?? false))
      || this.hasUnsavedSelectedHomeDashboardChanges();
  }

  /** True while an in-place edit on the selected Home dashboard has unsaved layout or property changes. */
  private hasUnsavedSelectedHomeDashboardChanges(): boolean {
    return this.IsEditingSelectedHomeDashboard
      && ((this.homeCardGridViewer?.HasUnsavedChanges ?? false) || this.hasSelectedDashboardDraftChanges);
  }

  /**
   * True when Home may leave the open dashboard: it is not being edited, its changes are saved, or the user chose to
   * discard them (the editor or in-place viewer then cancels its edit). False when the user keeps editing.
   */
  private async confirmLeaveDashboard(): Promise<boolean> {
    if (this.IsEditingSelectedHomeDashboard) {
      if (this.hasUnsavedSelectedHomeDashboardChanges() && !(await this.confirmDiscardDashboardChanges())) {
        return false;
      }
      this.discardSelectedHomeDashboardEdit();
      return true;
    }
    const editor = this.dashboardEditor;
    if (!editor || !this.IsDashboardEditing) return true;
    if (editor.HasUnsavedChanges && !(await this.confirmDiscardDashboardChanges())) return false;
    editor.CancelEdit();
    return true;
  }

  /**
   * Asks whether to discard the open dashboard's unsaved changes. Resolves true for Discard changes, false for Keep
   * editing.
   */
  private confirmDiscardDashboardChanges(): Promise<boolean> {
    return this.confirmService.Confirm({
      title: 'Discard changes?',
      message: `Leave "${this.CurrentDashboardName}" without saving?`,
      detail: 'Your changes to this dashboard will be lost.',
      type: 'warning',
      confirmText: 'Discard changes',
      cancelText: 'Keep editing',
    });
  }

  /**
   * Follows a switcher pick, then moves focus to what shows: a dashboard Home switched to gets focus on its title once
   * the editor has shown it; otherwise focus goes to the open dashboard's title, or to the Pinned header.
   */
  private async followSwitcherPick(dashboardId: string | null): Promise<void> {
    const switching = dashboardId !== null && !UUIDsEqual(dashboardId, this.CurrentDashboardId);
    const moved = dashboardId ? await this.OpenDashboardInHome(dashboardId) : await this.GoHome();
    if (moved && switching && this.ShowDashboardView) {
      this.focusTitleOnLoad = this.CurrentDashboardId;
    } else {
      this.focusShownView();
    }
  }

  /** Runs an agent's change of Home's view, then moves focus when the change removed it (see refocusIfRemoved). */
  private async switchViewForAgent(switchView: () => Promise<boolean>): Promise<boolean> {
    const focused = this.focusedElementInHome();
    const switched = await switchView();
    this.refocusIfRemoved(focused);
    return switched;
  }

  /** The element in Home that has focus, or null when focus is outside Home. */
  private focusedElementInHome(): HTMLElement | null {
    const focused = document.activeElement;
    return focused instanceof HTMLElement && this.hostElement.nativeElement.contains(focused) ? focused : null;
  }

  /**
   * After an agent changed Home's view: renders Home, and when `focused` is gone (the change removed the part of Home it
   * was in), moves focus as a switcher pick does, to the title of the dashboard Home shows once the editor has shown it,
   * or on the overview to the Pinned header. Focus that is still on the page stays where it is.
   */
  private refocusIfRemoved(focused: HTMLElement | null): void {
    if (!focused) return;
    SafeDetectChanges(this.cdr);
    if (focused.isConnected) return;
    if (this.CurrentDashboardId) {
      this.focusTitleOnLoad = this.CurrentDashboardId;
    } else {
      this.focusShownView();
    }
  }

  /**
   * Moves focus to the open dashboard's title, or on Home to its Dashboards switcher button (or Done / Customize
   * while editing).
   */
  private focusShownView(): void {
    if (this.ShowDashboardView) {
      this.focusInHome(DASHBOARD_TITLE_SELECTOR);
    } else if (this.IsCardGridActive) {
      if (this.IsEditingSelectedHomeDashboard) {
        this.focusInHome('.selected-dash-save-btn');
      } else {
        this.focusInHome(this.IsCardGridCustomizing ? '.home-card-grid-customize-btn' : '.home-header-controls .home-gear-btn');
      }
    } else {
      this.focusInHome(this.EditMode ? '.pinned-actions > button' : '.pinned-actions .switcher-button');
    }
  }

  /**
   * Renders Home, then focuses the first element in it that matches `selector`, and returns that element. Returns null,
   * and focuses nothing, when none shows.
   */
  private focusInHome<T extends HTMLElement = HTMLElement>(selector: string): T | null {
    SafeDetectChanges(this.cdr);
    const element = this.hostElement.nativeElement.querySelector<T>(selector);
    element?.focus();
    return element;
  }

  // =============================================
  // PIN NAME RESOLUTION
  // =============================================

  /**
   * Resolve display names for record-type pins that have raw "Entity - ID|..." titles.
   * Uses batch GetEntityRecordNames() for efficiency, same pattern as favorites.
   */
  private async resolveRecordPinNames(): Promise<void> {
    // Find pins that need name resolution: records with raw ID titles,
    // or any pin whose DisplayName contains "ID|" (raw composite key)
    const pinsNeedingNames = this.PinnedItems.filter(pin => {
      const rt = ResolvePinResourceType(pin);
      if (rt !== 'Records') return false;
      // Check if the name looks like a raw ID format
      return pin.DisplayName.includes('ID|') || pin.DisplayName.includes(' - ID');
    });

    if (pinsNeedingNames.length === 0) return;

    const nameInputs: EntityRecordNameInput[] = [];
    const pinIdByKey = new Map<string, string>();

    for (const pin of pinsNeedingNames) {
      const entityName = (pin.Configuration['Entity'] || pin.Configuration['entity']) as string;
      const recordId = pin.Configuration['recordId'] as string;
      if (!entityName || !recordId) continue;

      const compositeKey = this.buildCompositeKeyForRecord(entityName, recordId);
      if (!compositeKey) continue;

      nameInputs.push({ EntityName: entityName, CompositeKey: compositeKey });
      pinIdByKey.set(`${entityName}||${compositeKey.ToConcatenatedString()}`, pin.Id);
    }

    if (nameInputs.length === 0) return;

    try {
      const nameResults = await this.metadata.GetEntityRecordNames(nameInputs);
      for (const result of nameResults) {
        if (result.Success && result.RecordName) {
          const key = `${result.EntityName}||${result.CompositeKey.ToConcatenatedString()}`;
          const pinId = pinIdByKey.get(key);
          if (pinId) {
            this.pinService.UpdatePin(pinId, { DisplayName: result.RecordName });
          }
        }
      }
    } catch (error) {
      console.warn('[Pin Names] Failed to resolve record names:', error);
    }
  }

  /**
   * Resolve missing icons for Custom (app nav item) pins by looking up nav items.
   */
  private async resolveCustomPinIcons(): Promise<void> {
    const pinsNeedingIcons = this.PinnedItems.filter(pin =>
      ResolvePinResourceType(pin) === 'Custom' && !pin.Icon
    );

    if (pinsNeedingIcons.length === 0) return;

    for (const pin of pinsNeedingIcons) {
      const appName = pin.ApplicationName || pin.Configuration['appName'] as string;
      const navItemName = pin.Configuration['navItemName'] as string;
      if (!appName || !navItemName) continue;

      const app = FindHomeApp(this.appManager.GetAllApps(), appName, pin.ApplicationID);
      if (!app) continue;

      const navItems = await app.GetNavItems();
      const navItem = navItems.find(ni => ni.Label === navItemName);
      if (navItem?.Icon) {
        this.pinService.UpdatePin(pin.Id, { Icon: navItem.Icon });
      }
    }
  }

  // =============================================
  // PIN MANAGEMENT
  // =============================================

  /**
   * Opens a pinned resource. A click in edit mode does nothing. A dashboard the click shows in Home gets focus on its
   * title once the editor has shown it.
   */
  OnPinClick(pin: HomeAppPinnedItem): void {
    void this.openPinForUser(pin);
  }

  /** Opens a pin the user clicked. When it shows a dashboard in Home, that dashboard's title gets focus once the editor has shown it. */
  private async openPinForUser(pin: HomeAppPinnedItem): Promise<void> {
    const shown = this.CurrentDashboardId;
    if ((await this.openPin(pin)) && this.CurrentDashboardId && !UUIDsEqual(this.CurrentDashboardId, shown)) {
      this.focusTitleOnLoad = this.CurrentDashboardId;
    }
  }

  /**
   * Opens a pin: a dashboard pin as openDashboardPin describes, other pins as Home always has. Returns false when
   * nothing opened: in edit mode, for a broken pin, or when the user kept editing the open dashboard.
   */
  private async openPin(pin: HomeAppPinnedItem): Promise<boolean> {
    if (this.EditMode) return false;
    const resourceType = ResolvePinResourceType(pin);
    return resourceType === 'Dashboards' ? this.openDashboardPin(pin) : this.openResourcePin(pin, resourceType);
  }

  /**
   * Opens a dashboard pin: a Config dashboard the user can open shows inside Home; a Code dashboard, or one the cache
   * does not have, opens in a tab under the name the pin shows. Returns false when nothing opened.
   */
  private async openDashboardPin(pin: HomeAppPinnedItem): Promise<boolean> {
    const dashboardId = DashboardIdOfPin(pin);
    if (!dashboardId) {
      console.warn('[Pin Click] Dashboards pin missing dashboardId and recordId', pin.Configuration);
      return false;
    }
    if (this.findHomeDashboard(dashboardId)) {
      return this.OpenDashboardInHome(dashboardId);
    }
    this.openDashboard(dashboardId, this.PinName(pin));
    return true;
  }

  /**
   * Opens a pin that is not a dashboard pin: a view, a query, a record, an app page or an action. Returns false when
   * the pin is broken and nothing opened.
   */
  private openResourcePin(pin: HomeAppPinnedItem, resourceType: string): boolean {
    const config = pin.Configuration;
    switch (resourceType) {
      case 'User Views': {
        const viewId = typeof config['viewId'] === 'string' && config['viewId'].trim() ? config['viewId'].trim() : null;
        if (!config['isDynamic'] && viewId) {
          this.navigationService.OpenView(viewId, pin.DisplayName);
          return true;
        }
        const entityName = (config['Entity'] || config['entity']) as string | undefined;
        if (entityName) {
          this.navigationService.OpenDynamicView(entityName, config['extraFilter'] as string | undefined);
          return true;
        }
        console.warn(
          config['isDynamic'] ? '[Pin Click] Dynamic view pin missing Entity' : '[Pin Click] View pin missing viewId and Entity',
          config,
        );
        return false;
      }
      case 'Queries': {
        const queryId = config['queryId'] as string;
        if (!queryId) return false;
        // Opens in Data Explorer's Queries nav item once the Add Pin panel has found that app
        const deApp = this.HasDataExplorerApp
          ? this.appManager.GetAllApps().find(a => a.Name === 'Data Explorer')
          : null;
        if (deApp) {
          void this.navigationService.SwitchToApp(deApp.ID, 'Queries', { queryId: queryId });
        } else {
          this.navigationService.OpenQuery(queryId, pin.DisplayName);
        }
        return true;
      }
      case 'Records': {
        const entityName = (config['Entity'] || config['entity']) as string;
        const recordId = config['recordId'] as string;
        if (!entityName || !recordId) {
          console.warn('[Pin Click] Records pin missing Entity or recordId', config);
          return false;
        }
        const compositeKey = this.buildCompositeKeyForRecord(entityName, recordId);
        if (!compositeKey) return false;
        this.navigationService.OpenEntityRecord(entityName, compositeKey);
        return true;
      }
      case 'Custom':
        return this.openAppPagePin(pin);
      case 'Actions': {
        const actionId = config['actionId'] as string;
        if (!actionId) {
          console.warn('[Pin Click] Action pin missing actionId', config);
          return false;
        }
        this.ActionRunnerPin = pin;
        this.ActionRunnerDialogVisible = true;
        this.cdr.markForCheck();
        return true;
      }
      default:
        console.warn('[Pin Click] Unrecognized resource type', resourceType, 'for pin', pin.DisplayName, config);
        return false;
    }
  }

  /**
   * Opens an app page pin (a Custom pin): a nav item of an app, found by the pin's app ID or, case-insensitively,
   * its app name (with moved/retired-app redirect fallback). Returns false when the pin is broken.
   */
  private openAppPagePin(pin: HomeAppPinnedItem): boolean {
    const config = pin.Configuration;
    const navItemName = config['navItemName'] as string;
    const appName = (config['appName'] as string | undefined) || pin.ApplicationName;
    const queryParams = config['queryParams'] as Record<string, string> | undefined;
    if (!appName && !pin.ApplicationID) {
      console.warn('[Pin Click] Custom pin missing appName', config);
      return false;
    }
    const apps = this.appManager.GetAllApps();
    const app = FindHomeApp(apps, appName, pin.ApplicationID);
    if (app) {
      // SwitchToApp gets the query params, so the target tab has them when it activates, before a cached resource
      // component reattaches: the page opens on the state the pin names.
      void this.navigationService.SwitchToApp(app.ID, navItemName, queryParams);
      return true;
    }
    if (appName && this.openMovedOrRetiredNavItem(appName, navItemName, queryParams)) {
      return true;
    }
    console.warn(`[Pin Click] Custom pin: app "${appName}" not found`, config);
    return false;
  }

  /** Resolves a moved nav item or retired app to its consolidated active target app and switches to it. */
  private openMovedOrRetiredNavItem(
    appName: string,
    navItemName: string | undefined,
    queryParams?: Record<string, string>,
  ): boolean {
    const apps = this.appManager.GetAllApps();
    const moved = navItemName ? FindMovedNavItem(appName, navItemName) : null;
    const movedApp = moved ? FindMovedNavItemApp(moved, apps) : undefined;
    if (moved && movedApp) {
      const merged = moved.ToQueryParams ? { ...moved.ToQueryParams, ...(queryParams ?? {}) } : queryParams;
      void this.navigationService.SwitchToApp(movedApp.ID, moved.ToNavItem, merged);
      return true;
    }
    const retired = ResolveRetiredApplication(appName, apps);
    if (retired) {
      const merged = retired.Move.ToQueryParams ? { ...retired.Move.ToQueryParams, ...(queryParams ?? {}) } : queryParams;
      void this.navigationService.SwitchToApp(retired.App.ID, retired.Move.ToNavItem, merged);
      return true;
    }
    return false;
  }

  /**
   * Toggle edit mode for pins. Entering edit mode opens a collapsed Pinned section.
   */
  ToggleEditMode(): void {
    this.EditMode = !this.EditMode;
    if (this.EditMode) {
      this.openPinnedSection();
    } else {
      this.EditingPinId = null;
      this.EditingGroupName = null;
    }
    this.cdr.markForCheck();
  }

  /**
   * Permanently hide the "No pinned items yet" empty state for this user.
   * Persisted in UserSettings via UserInfoEngine.
   */
  DismissPinEmptyState(): void {
    this.HidePinEmptyState = true;
    UserInfoEngine.Instance.SetSettingDebounced('HomeApp.HidePinEmptyState', 'true');
    this.cdr.markForCheck();
  }

  /** Opens or collapses the Pinned section, saves the choice for the user and reports it to the agent. */
  OnPinnedExpandedChange(expanded: boolean): void {
    this.PinnedExpanded = expanded;
    this.sectionStateChanged(PINNED_COLLAPSED_SETTING, expanded);
  }

  /** Reads whether the Pinned section is open. 'true' means collapsed; a missing setting means open. */
  private loadSectionStates(): void {
    this.PinnedExpanded = UserInfoEngine.Instance.GetSetting(PINNED_COLLAPSED_SETTING) !== 'true';
  }

  /** Saves a section's state for the user ('true' when collapsed), reports it to the agent and renders. */
  private sectionStateChanged(settingKey: string, expanded: boolean): void {
    UserInfoEngine.Instance.SetSettingDebounced(settingKey, expanded ? 'false' : 'true');
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  /** Opens the Pinned section when it is collapsed, so edit mode or a new pin shows. */
  private openPinnedSection(): void {
    if (!this.PinnedExpanded) {
      this.OnPinnedExpandedChange(true);
    }
  }

  /**
   * Remove a pin
   */
  RemovePin(pinId: string): void {
    this.pinService.RemovePin(pinId);
  }

  /**
   * Starts renaming a pin: shows its rename box, with focus in it and the name selected. A dashboard pin is renamed
   * only by a user who can edit its dashboard; other users are told why not.
   */
  StartEditingPin(pinId: string, event: Event): void {
    event.stopPropagation();
    const pin = this.PinnedItems.find(p => p.Id === pinId);
    if (pin && !this.canRenamePin(pin)) {
      this.notifyCannotRename(pin);
      return;
    }
    this.EditingPinId = pinId;
    this.focusPinNameInput();
  }

  /**
   * Saves the name typed in a pin's rename box and closes the box. A dashboard pin renames its dashboard, since it
   * shows the dashboard's name; other pins rename only the pin. An empty or unchanged name changes nothing. A call
   * after the rename has ended does nothing: the browser can blur the box as it goes away.
   */
  SavePinName(pinId: string, newName: string): void {
    if (this.EditingPinId !== pinId) return;
    this.EditingPinId = null;
    this.cdr.markForCheck();
    const pin = this.PinnedItems.find(p => p.Id === pinId);
    const name = newName.trim();
    if (!pin || !name || name === this.PinName(pin)) return;
    const dashboard = this.pinDashboard(pin);
    if (dashboard) {
      void this.renameDashboard(dashboard, pin, name);
      return;
    }
    this.pinService.UpdatePin(pinId, { DisplayName: name });
  }

  /** Enter in a pin's rename box: saves the name, then moves focus to Done, since the box goes away. */
  public OnPinNameEnter(pinId: string, event: Event): void {
    this.SavePinName(pinId, this.GetInputValue(event));
    this.focusShownView();
  }

  /** Renders Home, then puts focus in the open rename box and selects the name, so typing replaces it. */
  private focusPinNameInput(): void {
    this.focusInHome<HTMLInputElement>('.pin-card .pin-name-input')?.select();
  }

  /** The dashboard a dashboard pin shows, from the dashboard cache. Null for other pins, and when the cache lacks it. */
  private pinDashboard(pin: HomeAppPinnedItem): MJDashboardEntity | null {
    return FindDashboard(this.accessibleDashboards(), DashboardIdOfPin(pin));
  }

  /** True when the user may rename the pin: a pin that shows no cached dashboard, or a dashboard pin whose dashboard the user can edit. */
  private canRenamePin(pin: HomeAppPinnedItem): boolean {
    const dashboard = this.pinDashboard(pin);
    return !dashboard || DashboardEngine.Instance.CanUserEditDashboard(dashboard.ID, this.ProviderToUse.CurrentUser.ID);
  }

  /** Tells the user that only people who can edit the pin's dashboard can rename the pin. */
  private notifyCannotRename(pin: HomeAppPinnedItem): void {
    MJNotificationService.Instance.CreateSimpleNotification(`Only people who can edit "${this.PinName(pin)}" can rename it`, 'info', 3000);
  }

  /**
   * Renames the dashboard a pin shows, and keeps the pin's stored name in step: the name the pin shows when the cache
   * lacks the dashboard. It renames the cache's own dashboard object, so the switcher, the pin names and an editor that
   * shows the dashboard have the new name at once. While a save of that object runs (an editor's Save, for example),
   * it renames nothing and tells the user: its own save would join the running one and write nothing. A failed save
   * puts the old name back and tells the user.
   */
  private async renameDashboard(dashboard: MJDashboardEntity, pin: HomeAppPinnedItem, name: string): Promise<void> {
    if (dashboard.IsSaving) {
      MJNotificationService.Instance.CreateSimpleNotification(`"${dashboard.Name}" is being saved. Rename it again in a moment.`, 'info', 3000);
      return;
    }
    const previous = dashboard.Name;
    dashboard.Name = name;
    this.refreshPinnedDashboards();
    const failure = await this.saveRenamedDashboard(dashboard);
    if (failure !== null) {
      dashboard.Name = previous;
      this.refreshPinnedDashboards();
      LogError(`Home: could not rename the dashboard "${previous}": ${failure}`);
      MJNotificationService.Instance.CreateSimpleNotification(`Could not rename "${previous}"`, 'error', 3000);
      return;
    }
    this.pinService.UpdatePin(pin.Id, { DisplayName: name });
    MJNotificationService.Instance.CreateSimpleNotification(`Renamed the dashboard to "${name}"`, 'success', 2000);
  }

  /** Saves a renamed dashboard. Returns null when it saved, else why not. Never throws. */
  private async saveRenamedDashboard(dashboard: MJDashboardEntity): Promise<string | null> {
    try {
      return (await dashboard.Save()) ? null : dashboard.LatestResult?.CompleteMessage ?? 'unknown error';
    } catch (error) {
      return errorMessage(error);
    }
  }

  /**
   * Extract input value from a DOM event (strict template helper)
   */
  GetInputValue(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  /**
   * Start editing a group name
   */
  StartEditingGroup(groupName: string): void {
    this.EditingGroupName = groupName;
    this.cdr.markForCheck();
  }

  /**
   * Save edited group name - updates all pins in the group
   */
  SaveGroupName(oldName: string, newName: string): void {
    if (newName.trim() && newName.trim() !== oldName) {
      const pinsInGroup = this.pinService.GetPinsInGroup(oldName);
      for (const pin of pinsInGroup) {
        this.pinService.UpdatePin(pin.Id, { Group: newName.trim() });
      }
    }
    this.EditingGroupName = null;
    this.cdr.markForCheck();
  }

  /**
   * Remove a group - moves all pins to ungrouped
   */
  RemoveGroup(groupName: string): void {
    const pinsInGroup = this.pinService.GetPinsInGroup(groupName);
    for (const pin of pinsInGroup) {
      this.pinService.UpdatePin(pin.Id, { Group: undefined });
    }
  }

  /**
   * Get pins in a specific group
   */
  GetPinsInGroup(groupName: string): HomeAppPinnedItem[] {
    return this.pinService.GetPinsInGroup(groupName);
  }

  /** The name a pin shows: a dashboard pin shows its dashboard's name from the cache; other pins show their own. */
  public PinName(pin: HomeAppPinnedItem): string {
    return this.pinDashboardNames.get(pin.Id) ?? pin.DisplayName;
  }

  /**
   * Get icon for a pin based on resource type and metadata
   */
  GetPinIcon(pin: HomeAppPinnedItem): string {
    if (pin.Icon) return pin.Icon;
    const entity = (pin.Configuration['Entity'] || pin.Configuration['entity'] || '') as string;
    switch (pin.ResourceType) {
      case 'Dashboards': return 'fa-solid fa-gauge-high';
      case 'User Views': return entity ? this.GetEntityIconByName(entity) : 'fa-solid fa-table-list';
      case 'Queries': return 'fa-solid fa-database';
      case 'Reports': return 'fa-solid fa-chart-bar';
      case 'Records': return entity ? this.GetEntityIconByName(entity) : 'fa-solid fa-file';
      case 'Custom': return this.getNavItemIcon(pin) || this.getAppIcon(pin) || 'fa-solid fa-cube';
      case 'Actions': return 'fa-solid fa-bolt';
      default: return 'fa-solid fa-thumbtack';
    }
  }

  /**
   * Get display label for a resource type
   */
  GetResourceTypeLabel(pin: HomeAppPinnedItem): string {
    switch (pin.ResourceType) {
      case 'Dashboards': return 'Dashboard';
      case 'User Views': return 'View';
      case 'Queries': return 'Query';
      case 'Reports': return 'Report';
      case 'Records': return (pin.Configuration?.['Entity'] as string) || (pin.Configuration?.['entity'] as string) || 'Record';
      case 'Custom': return pin.ApplicationName || (pin.Configuration['appName'] as string) || 'App';
      case 'Actions': return 'Quick Action';
      default: return pin.ResourceType;
    }
  }

  /** Accent color for a pin — prefers the stored accentColor in Configuration, falls back to Color, then CSS var */
  GetPinAccentColor(pin: HomeAppPinnedItem): string {
    const fromConfig = (pin.Configuration as unknown as ActionPinConfiguration).accentColor;
    return fromConfig || pin.Color || 'var(--mj-text-muted)';
  }

  /**
   * Get the app icon for a pin by looking up the app by name
   */
  private getAppIcon(pin: HomeAppPinnedItem): string | undefined {
    const appName = pin.ApplicationName || pin.Configuration['appName'] as string;
    if (!appName) return undefined;
    const app = FindHomeApp(this.appManager.GetAllApps(), appName, pin.ApplicationID);
    return app?.Icon || undefined;
  }

  /**
   * Look up the nav item icon for a Custom pin from the app's nav items cache.
   * Uses the pre-computed appsDisplayData to avoid async lookups.
   */
  private getNavItemIcon(pin: HomeAppPinnedItem): string | undefined {
    const appName = pin.ApplicationName || pin.Configuration['appName'] as string;
    const navItemName = pin.Configuration['navItemName'] as string;
    if (!appName || !navItemName) return undefined;

    // Check the pre-computed display data first (fast)
    const app = FindHomeApp(this.AppsDisplayData.map(d => d.app), appName, pin.ApplicationID);
    const appData = app ? this.AppsDisplayData.find(d => d.app === app) : undefined;
    if (appData) {
      const navItem = appData.navItemsPreview.find(ni => ni.Label === navItemName);
      if (navItem) return navItem.Icon;
    }

    // Fall back to AvailableApps data (if Add Panel was loaded)
    const wantedName = (app?.Name ?? appName).trim().toLowerCase();
    const panelApp = this.AvailableApps.find(a => a.appName.trim().toLowerCase() === wantedName);
    if (panelApp) {
      const ni = panelApp.navItems.find(n => n.label === navItemName);
      if (ni) return ni.icon;
    }

    return undefined;
  }

  // =============================================
  // PIN CONTEXT MENU (ELLIPSIS)
  // =============================================

  /**
   * Opens the pin options menu under the pin's ellipsis button, right-aligned and inside the viewport, and moves
   * focus to its first row. A click elsewhere, Escape or Tab closes it.
   */
  ShowPinMenu(event: MouseEvent, pin: HomeAppPinnedItem): void {
    event.stopPropagation();
    event.preventDefault();
    const trigger = event.currentTarget;
    if (!(trigger instanceof HTMLElement)) {
      return;
    }
    const anchor = MenuAnchorOf(trigger);
    this.pinMenuTrigger = trigger;
    this.PinMenuPin = pin;
    this.PinMenuVisible = true;
    this.placePinMenu(anchor, 0);
    // Render the menu with no max height to measure its full height, then place it again with that height
    this.PinMenuMaxHeight = null;
    this.cdr.detectChanges();
    this.placePinMenu(anchor, this.pinMenuEl?.nativeElement.offsetHeight ?? 0);
    this.cdr.detectChanges();
    this.pinMenuRows()[0]?.focus({ preventScroll: true });
    this.watchPinMenuDismiss();
  }

  /**
   * Keys in the pin options menu: ArrowDown, ArrowUp, Home and End move between the rows. Escape closes the menu
   * and puts focus back on its button. Tab closes it too, and the browser moves focus on from the button.
   */
  public OnPinMenuKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.closePinMenuToTrigger();
    } else if (event.key === 'Tab') {
      this.closePinMenuToTrigger();
    } else {
      this.focusPinMenuRow(event);
    }
  }

  /** Moves focus to the menu row that ArrowDown, ArrowUp, Home or End picks. Other keys do nothing. */
  private focusPinMenuRow(event: KeyboardEvent): void {
    const rows = this.pinMenuRows();
    const next = NextMenuFocusIndex(event.key, rows.findIndex(row => row === document.activeElement), rows.length);
    if (next !== null) {
      event.preventDefault();
      rows[next].focus();
    }
  }

  /** The menu's rows, in order: its menuitem buttons. */
  private pinMenuRows(): HTMLElement[] {
    return Array.from(this.pinMenuEl?.nativeElement.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  }

  /** Closes the pin options menu and puts focus back on the button that opened it. */
  private closePinMenuToTrigger(): void {
    const trigger = this.pinMenuTrigger;
    this.HidePinMenu();
    trigger?.focus();
  }

  /**
   * Places the pin options menu next to its button and limits its height to the room on that side. A height of 0
   * places it below the button.
   */
  private placePinMenu(anchor: MenuAnchor, height: number): void {
    const place = PlaceMenu(anchor, PIN_MENU_WIDTH, height, 'right', { Width: window.innerWidth, Height: window.innerHeight });
    this.PinMenuX = place.Left;
    this.PinMenuY = place.Top;
    this.PinMenuMaxHeight = place.MaxHeight;
  }

  /** Closes the pin options menu on the next click anywhere or on Escape. */
  private watchPinMenuDismiss(): void {
    setTimeout(() => {
      const close = () => {
        this.HidePinMenu();
        document.removeEventListener('click', close);
        document.removeEventListener('keydown', onKeydown);
      };
      const onKeydown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          close();
        }
      };
      document.addEventListener('click', close);
      document.addEventListener('keydown', onKeydown);
    }, 0);
  }

  /**
   * Hide the pin context menu
   */
  HidePinMenu(): void {
    this.PinMenuVisible = false;
    this.PinMenuPin = null;
    this.pinMenuTrigger = null;
    this.cdr.markForCheck();
  }

  /**
   * Edit in a pin's menu: closes the menu, puts the pins in edit mode (opening a collapsed Pinned section) and starts
   * renaming the pin, with focus in its rename box. For a dashboard pin the user cannot rename, it says why and moves
   * focus to Done instead.
   */
  OnPinMenuEdit(): void {
    const pin = this.PinMenuPin;
    this.HidePinMenu();
    if (!pin) return;
    this.EditMode = true;
    this.openPinnedSection();
    if (this.canRenamePin(pin)) {
      this.EditingPinId = pin.Id;
      this.focusPinNameInput();
    } else {
      this.EditingPinId = null;
      this.notifyCannotRename(pin);
      this.focusShownView();
    }
  }

  /**
   * Move a pin to a different group
   */
  OnPinMenuMoveToGroup(groupName: string | undefined): void {
    if (this.PinMenuPin) {
      this.pinService.UpdatePin(this.PinMenuPin.Id, { Group: groupName });
    }
    this.HidePinMenu();
  }

  /**
   * Unpin a resource from the pin context menu
   */
  OnPinMenuUnpin(): void {
    if (this.PinMenuPin) {
      this.pinService.RemovePin(this.PinMenuPin.Id);
    }
    this.HidePinMenu();
  }

  // =============================================
  // DRAG AND DROP
  // =============================================

  OnDragStart(event: DragEvent, pin: HomeAppPinnedItem): void {
    this.DraggingPinId = pin.Id;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', pin.Id);
    }
  }

  OnDragOver(event: DragEvent, targetPin: HomeAppPinnedItem): void {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    this.DragOverPinId = targetPin.Id;
  }

  OnDragLeave(): void {
    this.DragOverPinId = null;
  }

  OnDrop(event: DragEvent, targetPin: HomeAppPinnedItem): void {
    event.preventDefault();
    this.DragOverPinId = null;

    if (!this.DraggingPinId || this.DraggingPinId === targetPin.Id) {
      this.DraggingPinId = null;
      return;
    }

    const pins = [...this.PinnedItems];
    const dragIndex = pins.findIndex(p => p.Id === this.DraggingPinId);
    const dropIndex = pins.findIndex(p => p.Id === targetPin.Id);

    if (dragIndex === -1 || dropIndex === -1) {
      this.DraggingPinId = null;
      return;
    }

    // Move the dragged pin to the target position and adopt target's group
    const [draggedPin] = pins.splice(dragIndex, 1);
    draggedPin.Group = targetPin.Group;
    pins.splice(dropIndex, 0, draggedPin);

    this.pinService.ReorderPins(pins);
    this.DraggingPinId = null;
  }

  OnDragEnd(): void {
    this.DraggingPinId = null;
    this.DragOverPinId = null;
  }

  TrackByPin(_index: number, pin: HomeAppPinnedItem): string {
    return pin.Id;
  }

  /** @deprecated Use {@link TrackByPin}. */
  trackByPin(_index: number, pin: HomeAppPinnedItem): string {
    return this.TrackByPin(_index, pin);
  }

  TrackByGroup(_index: number, group: string): string {
    return group;
  }

  /** @deprecated Use {@link TrackByGroup}. */
  trackByGroup(_index: number, group: string): string {
    return this.TrackByGroup(_index, group);
  }

  // =============================================
  // ADD PIN PANEL
  // =============================================

  async OpenAddPinPanel(): Promise<void> {
    this.AddPanelOpen = true;
    this.AddPanelSearchQuery = '';
    this.AddPanelSelectedGroup = '';
    this.AddPanelLoading = true;
    this.cdr.markForCheck();

    await this.loadAvailableResources();
    this.AddPanelLoading = false;
    this.cdr.markForCheck();
  }

  CloseAddPinPanel(): void {
    this.AddPanelOpen = false;
    this.cdr.markForCheck();
  }

  private async loadAvailableResources(): Promise<void> {
    // All four engines are singletons that cache their data in memory. Config(false) is a no-op
    // after first init — DashboardEngine and QueryEngine auto-start at app startup, UserViewEngine
    // and ActionEngineBase initialize on first call. Running them in parallel means whichever
    // ones still need to load do so concurrently, and the already-initialized ones return immediately.
    await Promise.all([
      DashboardEngine.Instance.Config(false, this.ProviderToUse.CurrentUser, this.ProviderToUse),
      UserViewEngine.Instance.Config(false, this.ProviderToUse.CurrentUser, this.ProviderToUse),
      QueryEngine.Instance.Config(false, this.ProviderToUse.CurrentUser, this.ProviderToUse),
      ActionEngineBase.Instance.Config(false, this.ProviderToUse.CurrentUser, this.ProviderToUse)
    ]);

    const cachedDashboards = DashboardEngine.Instance.IsPermissionConstrained
      ? []
      : DashboardEngine.Instance.Dashboards
          .filter(d => d.Type === 'Config')
          .sort((a, b) => a.Name.localeCompare(b.Name));

    const cachedViews = UserViewEngine.Instance.IsPermissionConstrained
      ? []
      : UserViewEngine.Instance.GetViewsForCurrentUser()
          .slice()
          .sort((a, b) => a.Name.localeCompare(b.Name));

    const cachedQueries = QueryEngine.Instance.IsPermissionConstrained
      ? []
      : QueryEngine.Instance.Queries
          .slice()
          .sort((a, b) => a.Name.localeCompare(b.Name));

    const cachedActions = ActionEngineBase.Instance.Actions
      .filter(a => a.Status === 'Active')
      .sort((a, b) => a.Name.localeCompare(b.Name));

    this.AvailableDashboards = cachedDashboards.map(d => ({
      id: d.ID, name: d.Name,
      pinned: this.pinService.IsPinned('Dashboards', { dashboardId: d.ID })
    }));

    this.AvailableViews = cachedViews.map(v => ({
      id: v.ID, name: v.Name, entityName: v.Entity || '',
      pinned: this.pinService.IsPinned('User Views', { viewId: v.ID })
    }));

    this.AvailableQueries = cachedQueries.map(q => ({
      id: q.ID, name: q.Name,
      pinned: this.pinService.IsPinned('Queries', { queryId: q.ID })
    }));

    // Actions can be pinned multiple times with different configs, so we treat them
    // as always "not pinned" in the panel — the checkmark would be misleading.
    this.AvailableActions = cachedActions.map(a => ({
      id: a.ID, name: a.Name, description: a.Description || '',
      pinned: false
    }));

    // Load apps with their nav items
    await this.loadAvailableApps();

    // Query pins open in Data Explorer when the user has that app (see OnPinClick)
    this.HasDataExplorerApp = this.AvailableApps.some(a => a.appName === 'Data Explorer');
  }

  /**
   * Filter panel items by search query
   */
  FilterPanelItems<T extends { name: string }>(items: T[]): T[] {
    if (!this.AddPanelSearchQuery) return items;
    const q = this.AddPanelSearchQuery.toLowerCase();
    return items.filter(item => item.name.toLowerCase().includes(q));
  }

  /**
   * Load available apps with their nav items for the Add Pin panel
   */
  private async loadAvailableApps(): Promise<void> {
    const allApps = this.appManager.GetAllApps().filter(a => a.Name !== 'Home');
    this.AvailableApps = await Promise.all(allApps.map(async app => {
      const navItems = await app.GetNavItems();
      return {
        appId: app.ID,
        appName: app.Name,
        icon: app.Icon || 'fa-solid fa-cube',
        color: app.GetColor() || '#1976d2',
        navItems: navItems.map(ni => ({
          label: ni.Label,
          icon: ni.Icon || 'fa-solid fa-circle',
          pinned: this.pinService.IsPinned('Custom', { appName: app.Name, navItemName: ni.Label })
        }))
      };
    }));
  }

  /**
   * Set a section's collapsed state in the Add Pin panel from the accordion
   * panel's (ExpandedChange) output. The accordion reports the EXPANDED state,
   * which is the inverse of our stored COLLAPSED flag. OnPush component, so
   * mark for check after mutating the map.
   */
  OnPanelSectionExpandedChange(section: string, expanded: boolean): void {
    this.PanelSectionCollapsed[section] = !expanded;
    this.cdr.markForCheck();
  }

  /**
   * Pin an app nav item from the Add Panel
   */
  PinAppNavItem(appName: string, _appIcon: string, appColor: string, navItemLabel: string, navItemIcon: string): void {
    const input: HomeAppPinInput = {
      DisplayName: navItemLabel,
      ResourceType: 'Custom',
      ApplicationName: appName,
      Icon: navItemIcon,
      Color: appColor,
      Configuration: {
        resourceType: 'Custom',
        appName: appName,
        navItemName: navItemLabel,
      },
      Group: this.getSelectedGroup() || undefined,
    };

    const added = this.pinService.AddPin(input);
    if (added) {
      // Update pinned state in the panel
      this.AvailableApps = this.AvailableApps.map(app => {
        if (app.appName !== appName) return app;
        return {
          ...app,
          navItems: app.navItems.map(ni =>
            ni.label === navItemLabel ? { ...ni, pinned: true } : ni
          )
        };
      });
      MJNotificationService.Instance.CreateSimpleNotification(
        `"${navItemLabel}" pinned to Home`, 'success', 3000
      );
      this.openPinnedSection();
      this.cdr.markForCheck();
    }
  }

  /**
   * Unpin an app nav item directly from the Add Pin panel.
   */
  UnpinAppNavItem(appName: string, navItemLabel: string): void {
    const existing = this.pinService.FindPin('Custom', { appName, navItemName: navItemLabel });
    if (!existing) return;

    this.pinService.RemovePin(existing.Id);
    this.AvailableApps = this.AvailableApps.map(app => {
      if (app.appName !== appName) return app;
      return {
        ...app,
        navItems: app.navItems.map(ni =>
          ni.label === navItemLabel ? { ...ni, pinned: false } : ni
        ),
      };
    });
    MJNotificationService.Instance.CreateSimpleNotification(
      `"${navItemLabel}" unpinned from Home`, 'info', 2500
    );
    this.cdr.markForCheck();
  }

  /**
   * Pin a resource from the Add Panel
   */
  PinFromPanel(resourceType: string, id: string, name: string): void {
    const config = this.buildPanelPinConfig(resourceType, id);

    const input: HomeAppPinInput = {
      DisplayName: name,
      ResourceType: resourceType,
      Configuration: config,
      Group: this.getSelectedGroup() || undefined,
    };

    const added = this.pinService.AddPin(input);
    if (added) {
      this.updatePanelPinnedState(resourceType, id, true);
      MJNotificationService.Instance.CreateSimpleNotification(
        `"${name}" pinned to Home`, 'success', 3000
      );
      this.openPinnedSection();
    }
  }

  /**
   * Unpin a resource directly from the Add Pin panel.
   */
  UnpinFromPanel(resourceType: string, id: string, name: string): void {
    const existing = this.pinService.FindPin(resourceType, this.buildPanelPinConfig(resourceType, id));
    if (!existing) return;

    this.pinService.RemovePin(existing.Id);
    this.updatePanelPinnedState(resourceType, id, false);
    MJNotificationService.Instance.CreateSimpleNotification(
      `"${name}" unpinned from Home`, 'info', 2500
    );
    this.cdr.markForCheck();
  }

  private buildPanelPinConfig(resourceType: string, id: string): Record<string, unknown> {
    switch (resourceType) {
      case 'Dashboards':
        return { dashboardId: id };
      case 'User Views':
        return { viewId: id };
      case 'Queries':
        return { queryId: id };
      case 'Reports':
        return { reportId: id };
      default:
        return {};
    }
  }

  // =============================================
  // ACTION PIN DIALOGS
  // =============================================

  /**
   * Open the Configure Action Pin dialog — triggered when the user clicks an Action
   * in the Add Pin panel. Actions need extra configuration (preset params, runtime
   * params, title, theming) before they can be pinned.
   */
  OpenActionPinConfig(actionId: string, actionName: string, description: string): void {
    this.ActionConfigActionId = actionId;
    this.ActionConfigActionName = actionName;
    this.ActionConfigActionDescription = description || null;
    this.ActionConfigDialogVisible = true;
    this.cdr.markForCheck();
  }

  /** Callback from the Configure Action Pin dialog */
  OnActionConfigResult(result: ActionPinConfigResult): void {
    this.ActionConfigDialogVisible = false;
    this.cdr.markForCheck();
    if (result.Action !== 'save' || !result.Pin) return;

    const p = result.Pin;
    const config: ActionPinConfiguration = {
      actionId: p.ActionID,
      actionName: p.ActionName,
      presetParams: p.PresetParams,
      runtimeParamNames: p.RuntimeParamNames,
      accentColor: p.AccentColor,
      displayName: p.DisplayName
    };

    const input: HomeAppPinInput = {
      DisplayName: p.DisplayName,
      ResourceType: 'Actions',
      Icon: p.FaIcon,
      Color: p.AccentColor,
      Configuration: config as unknown as Record<string, unknown>,
      Group: this.getSelectedGroup() || undefined
    };

    const added = this.pinService.AddPin(input);
    if (added) {
      MJNotificationService.Instance.CreateSimpleNotification(
        `"${p.DisplayName}" pinned to Home`, 'success', 3000
      );
      this.openPinnedSection();
    } else {
      MJNotificationService.Instance.CreateSimpleNotification(
        'A pin with the same title and config already exists.', 'warning', 3000
      );
    }
  }

  /** Callback from the Run Action Pin dialog */
  OnActionRunnerResult(_result: ActionPinRunResult): void {
    this.ActionRunnerDialogVisible = false;
    this.ActionRunnerPin = null;
    this.cdr.markForCheck();
  }

  /**
   * Resolve the selected group — handles the "new group" option
   */
  private getSelectedGroup(): string {
    if (this.AddPanelSelectedGroup === '__new__') {
      return this.AddPanelNewGroupName.trim();
    }
    return this.AddPanelSelectedGroup;
  }

  private updatePanelPinnedState(resourceType: string, id: string, pinned: boolean): void {
    switch (resourceType) {
      case 'Dashboards':
        this.AvailableDashboards = this.AvailableDashboards.map(d =>
          d.id === id ? { ...d, pinned } : d
        );
        break;
      case 'User Views':
        this.AvailableViews = this.AvailableViews.map(v =>
          v.id === id ? { ...v, pinned } : v
        );
        break;
      case 'Queries':
        this.AvailableQueries = this.AvailableQueries.map(q =>
          q.id === id ? { ...q, pinned } : q
        );
        break;
    }
    this.cdr.markForCheck();
  }

  /**
   * Filter apps by search query (matches app name or nav item labels)
   */
  FilterApps(): typeof this.AvailableApps {
    if (!this.AddPanelSearchQuery) return this.AvailableApps;
    const q = this.AddPanelSearchQuery.toLowerCase();
    return this.AvailableApps
      .map(app => ({
        ...app,
        navItems: app.navItems.filter(ni => ni.label.toLowerCase().includes(q))
      }))
      .filter(app => app.appName.toLowerCase().includes(q) || app.navItems.length > 0);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What a Home agent tool for a part of the overview says while a dashboard shows: the part shows on the overview only. */
function overviewOnlyError(part: string): string {
  return `${part} shows on the ${HOME_OVERVIEW_NAME} overview only. Use SwitchHomeDashboard with "${HOME_OVERVIEW_NAME}" first.`;
}
