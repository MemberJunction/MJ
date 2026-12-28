import type { DrilldownNavigateRequest } from '@memberjunction/ng-shared';
import { Component, OnInit, OnDestroy, AfterViewInit, ChangeDetectorRef, Input, Output, EventEmitter, HostListener, ElementRef, ViewChild, NgZone, inject } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';

import { trigger, transition, style, animate } from '@angular/animations';
import { Subject } from 'rxjs';
import { takeUntil, debounceTime } from 'rxjs/operators';
import {
  BaseDashboard,
  NavigationService,
  GetDeletedRecordFromEvent,
  RecordIdentityMatches,
  NormalizeRecordIdForMatch,
  ReadUserJsonSetting,
  WriteUserJsonSettingDebounced,
  FlushPendingUserJsonSetting,
} from '@memberjunction/ng-shared';
import type { DeletedRecordRef } from '@memberjunction/ng-shared';
import { RecentAccessService } from '@memberjunction/ng-shared-generic';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { IndexByUUID, RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { CompositeKey, EntityInfo, EntityFieldTSType, LogError, RunView } from '@memberjunction/core';
import { MJUserViewCategoryEntity, MJUserViewEntityExtended, ResourceData, UserInfoEngine, UserViewEngine } from '@memberjunction/core-entities';
import {
  RecordSelectedEvent,
  RecordOpenedEvent,
  DataLoadedEvent,
  FilteredCountChangedEvent,
  EntityViewerConfig,
  NavigateToRelatedEvent,
  ViewWorkspaceComponent,
  ViewRelatedRecordNavigation,
  ViewTypeEngine,
  type WorkspaceFavoriteViewToggledEvent,
} from '@memberjunction/ng-entity-viewer';
import {
  DATA_EXPLORER_LAYOUT_PREFS_KEY,
  DEFAULT_DATA_EXPLORER_LAYOUT_PREFS,
  DataExplorerLayoutPrefsV1,
  FALLBACK_VIEW_TYPE_PREVIEW_SVG,
  NormalizeDataExplorerLayoutPrefs,
  SanitizePreviewSvg,
  buildCompositeKey,
  buildPkString,
} from '@memberjunction/viewing-core';
import { ExplorerStateService } from './services/explorer-state.service';
import { DataExplorerState, DataExplorerFilter, BreadcrumbItem, DataExplorerDeepLink, RecentRecordAccess, FavoriteRecord, AppEntityGroup } from './models/explorer-state.interface';
import { OpenRecordEvent, SelectRecordEvent } from './components/navigation-panel/navigation-panel.component';
import { DisplaySimpleNotificationRequestData, MJEventType, MJGlobal } from '@memberjunction/global';
import { BuildDashboardAgentContextFromLiveState, GetAvailableViewModesForEntity } from './data-explorer-agent-context';
import { DescribeSavedViews } from './views-library/saved-view-agent-tools';
import { BuildDataExplorerAgentTools, DataExplorerAgentToolHost } from './data-explorer-agent-tools';
import {
  BuildAppEntityGroupsFromApplications,
  ComputeUniqueRecentRecordEntities,
  FilterAppEntityGroups,
  FilterFlatEntitiesList,
  FilterRecentRecordsList,
  FormatRelativeTimeLabel,
  UniqueRecentRecordEntity,
} from './data-explorer-home.helper';
import {
  ApplyDeepLinkToDashboard,
  ApplyUrlStateToDashboard,
  BuildDeepLinkFromQueryParams,
  BuildQueryParamsFromExplorerState,
  BuildStubRecordFromKeySegment,
  DataExplorerUrlStateHost,
  FilterExplorerEntities,
  FormatEntityIconClass,
  IsSameSelectedViewId,
  LoadApplicationEntityIDs,
  MatchesExplorerRecordKey,
  ResolveRecordDisplayName,
} from './data-explorer-navigation.helper';
import {
  BuildSavedViewCardModels,
  BuildViewTypeNameLookup,
  COMMAND_STUDIO_HOME_VIEWS_LIMIT,
  ComputeSavedViewScopeCounts,
  CountSavedViewsByEntity,
  ExplorerRailMode,
  ReadExplorerRailModeFromUserSettings,
  ReadPinnedViewIdsFromUserSettings,
  SavedViewCardModel,
  SavedViewScope,
  SavedViewTypeDescriptor,
  SaveExplorerRailModeToUserSettings,
  SavePinnedViewIdsToUserSettings,
  SelectHomeSpotlightViews,
} from './views-library/user-views-library.helper';

/**
 * Default server-side page size used by the inner entity viewer when {@link viewerConfig}
 * doesn't override `pageSize`. Mirrors the viewer's own default (EntityViewerComponent),
 * and is used to derive the agent-reported total page count.
 */
const DATA_EXPLORER_DEFAULT_PAGE_SIZE = 100;

/** Ordered Workbench Activity tab keys for WAI-ARIA arrow-key navigation. */
const WORKBENCH_TABS = ['recentRecords', 'recentEntities', 'favoriteRecords'] as const;
type WorkbenchTabKey = (typeof WORKBENCH_TABS)[number];

let nextWorkbenchInstanceId = 0;

/**
 * Data Explorer Dashboard - Power user interface for exploring data across entities
 * Combines card-based browsing with grid views and relationship visualization
 *
 * Uses mj-entity-viewer composite component for the main content area,
 * which handles data loading, filtering, and view mode switching.
 */
@Component({
  standalone: false,
  selector: 'mj-data-explorer-dashboard',
  host: { 'data-mj-ui-layer': 'L5', 'data-mj-ui-name': 'Data Explorer' },
  templateUrl: './data-explorer-dashboard.component.html',
  styleUrls: ['./data-explorer-dashboard.component.css'],
  animations: [
    trigger('slideInLeft', [
      transition(':enter', [
        style({ transform: 'translateX(-100%)', opacity: 0 }),
        animate('200ms ease-out', style({ transform: 'translateX(0)', opacity: 1 }))
      ]),
      transition(':leave', [
        animate('200ms ease-in', style({ transform: 'translateX(-100%)', opacity: 0 }))
      ])
    ])
  ]
})
@RegisterClass(BaseDashboard, 'DataExplorer')
export class DataExplorerDashboardComponent extends BaseDashboard implements OnInit, OnDestroy, AfterViewInit {
  protected override destroy$ = new Subject<void>();
  private get metadata() { return this.ProviderToUse; }
  private appManager = inject(ApplicationManager);
  private readonly hostElement = inject<ElementRef<HTMLElement>>(ElementRef, { optional: true });
  private readonly sanitizer = inject(DomSanitizer, { optional: true });
  private readonly trustedPreviewSvgCache = new Map<string, SafeHtml>();
  private inputsInitialized = false;
  private _entityFilter: DataExplorerFilter | null = null;

  /** Reference to the filter input for keyboard shortcuts */
  @ViewChild('filterInput') FilterInputRef: ElementRef<HTMLInputElement> | undefined;
  @ViewChild('savedViewsSection') SavedViewsSectionRef: ElementRef<HTMLElement> | undefined;

  /** Reference to the view workspace (owns view CRUD + the inner data renderer) */
  @ViewChild(ViewWorkspaceComponent) ViewWorkspaceRef: ViewWorkspaceComponent | undefined;

  /**
   * Optional filter to constrain which entities are shown in the explorer.
   * Can filter by applicationId, schemaNames, or explicit entityNames.
   */
  @Input() set EntityFilter(value: DataExplorerFilter | null) {
    const prev = this._entityFilter;
    this._entityFilter = value;
    if (this.inputsInitialized && value !== prev) {
      void this.applyUpdatedEntityFilter();
    }
  }
  get EntityFilter(): DataExplorerFilter | null {
    return this._entityFilter;
  }
  /** @deprecated Use {@link EntityFilter}. */
  @Input() get entityFilter(): DataExplorerFilter | null { return this.EntityFilter; }
  /** @deprecated Use {@link EntityFilter}. */
  set entityFilter(value: DataExplorerFilter | null) { this.EntityFilter = value; }

  /** Optional deep link to navigate to a specific entity/record on load. */
  @Input() DeepLink: DataExplorerDeepLink | null = null;
  /** @deprecated Use {@link DeepLink}. */
  @Input() get deepLink(): DataExplorerDeepLink | null { return this.DeepLink; }
  /** @deprecated Use {@link DeepLink}. */
  set deepLink(value: DataExplorerDeepLink | null) { this.DeepLink = value; }

  /** Optional context name to display in the header instead of "Data Explorer". */
  @Input() ContextName: string | null = null;
  /** @deprecated Use {@link ContextName}. */
  @Input() get contextName(): string | null { return this.ContextName; }
  /** @deprecated Use {@link ContextName}. */
  set contextName(value: string | null) { this.ContextName = value; }

  /** Optional context icon (Font Awesome class) to display in the header. */
  @Input() ContextIcon: string | null = null;
  /** @deprecated Use {@link ContextIcon}. */
  @Input() get contextIcon(): string | null { return this.ContextIcon; }
  /** @deprecated Use {@link ContextIcon}. */
  set contextIcon(value: string | null) { this.ContextIcon = value; }

  /** Initial query params forwarded from the resource wrapper. */
  @Input() InitialQueryParams: Record<string, string> = {};
  /** @deprecated Use {@link InitialQueryParams}. */
  @Input() get initialQueryParams(): Record<string, string> { return this.InitialQueryParams; }
  /** @deprecated Use {@link InitialQueryParams}. */
  set initialQueryParams(value: Record<string, string>) { this.InitialQueryParams = value; }

  /** Emitted when the display title should change (entity selected, record opened, etc.) */
  @Output() DisplayNameChanged = new EventEmitter<string>();

  private static readonly MOBILE_NAV_BREAKPOINT_PX = 768; // Viewport width at or below which Data Explorer navigation collapses into a slide-over drawer

  public IsMobileViewport: boolean = typeof window !== 'undefined' && window.innerWidth <= DataExplorerDashboardComponent.MOBILE_NAV_BREAKPOINT_PX;
  public MobileNavOpen: boolean = false;

  public State: DataExplorerState;
  /** @deprecated Use {@link State}. */
  get state(): DataExplorerState { return this.State; }
  /** @deprecated Use {@link State}. */
  set state(value: DataExplorerState) { this.State = value; }

  private allEntities: EntityInfo[] = [];
  public Entities: EntityInfo[] = [];
  /** @deprecated Use {@link Entities}. */
  get entities(): EntityInfo[] { return this.Entities; }
  /** @deprecated Use {@link Entities}. */
  set entities(value: EntityInfo[]) { this.Entities = value; }

  private entitiesIndexSource: EntityInfo[] | null = null;
  private entitiesIndex = new UUIDMap<EntityInfo>();

  /**
   * Entities keyed by ID, rebuilt only when Entities is replaced (it is never mutated in place),
   * so the per-render RecentEntities / FavoriteEntities getters don't scan every entity per item.
   */
  private get entitiesByID(): UUIDMap<EntityInfo> {
    if (this.entitiesIndexSource !== this.Entities) {
      this.entitiesIndex = IndexByUUID(this.Entities);
      this.entitiesIndexSource = this.Entities;
    }
    return this.entitiesIndex;
  }
  public AppEntityGroups: AppEntityGroup[] = [];
  /** @deprecated Use {@link AppEntityGroups}. */
  get appEntityGroups(): AppEntityGroup[] { return this.AppEntityGroups; }
  /** @deprecated Use {@link AppEntityGroups}. */
  set appEntityGroups(value: AppEntityGroup[]) { this.AppEntityGroups = value; }

  private applicationEntityIds: Set<string> = new Set();
  public SelectedEntity: EntityInfo | null = null;

  public totalRecordCount = 0;
  public FilteredRecordCount = 0;
  public SelectedRecord: Record<string, unknown> | null = null;
  public DetailPanelEntity: EntityInfo | null = null;
  private loadedRecords: Record<string, unknown>[] = [];
  public SelectedViewEntity: MJUserViewEntityExtended | null = null;

  /** Semantic name of an alternate base view selected via deep link (`?abv=<Name>`). */
  public SelectedAlternateBaseView: string | null = null;

  public LiveFilterText: string = '';
  public DebouncedFilterText: string = '';
  private filterInput$ = new Subject<string>();
  public EntityFilterText: string = '';
  /** @deprecated Use {@link EntityFilterText}. */
  get entityFilterText(): string { return this.EntityFilterText; }
  /** @deprecated Use {@link EntityFilterText}. */
  set entityFilterText(value: string) { this.EntityFilterText = value; }

  public Breadcrumbs: BreadcrumbItem[] = [];
  public IsLoadingEntities: boolean = true;
  /**
   * True while initial metadata, user settings, entity list, and deep-link URL state (`?entity=&viewId=`)
   * are still resolving in `ngOnInit`. Prevents flashing the Home entity browser before a deep-linked
   * view mounts.
   */
  public IsBootstrapping: boolean = true;
  /** Centered loading text displayed while {@link IsBootstrapping} is true. */
  public BootstrapLoadingText: string = 'Loading Data Explorer...';
  public RecentRecords: RecentRecordAccess[] = [];
  private recentTimeRefreshTimer: ReturnType<typeof setInterval> | null = null;
  /** Set in ngOnDestroy so async setup in ngOnInit cannot start timers after tab teardown. */
  private isDestroyed = false;

  public FavoriteRecords: FavoriteRecord[] = [];
  public IsLoadingRecentRecords: boolean = true;
  public RecentRecordsEntityFilter: string | null = null;

  // ========================================
  // Option A — Command Studio Home & Rail State
  // ========================================

  /** All accessible saved views enriched with entity, category, view-type, and pin metadata. */
  public AccessibleSavedViews: SavedViewCardModel[] = [];
  private savedViewsLoading = true;

  /** Active scope filter for the Command Studio Home "Jump Back In — Saved Views" section. */
  public HomeViewsScope: SavedViewScope = 'all';

  /** Inline search text filtering the Command Studio Home "Jump Back In — Saved Views" grid. */
  public HomeViewsSearchText = '';

  /** True when the user expands "Jump Back In — Saved Views" beyond the initial 8-card fold. */
  public HomeViewsExpanded = false;

  /** Active tab in the Command Studio Home lower Workbench Activity card. */
  public HomeWorkbenchTab: WorkbenchTabKey = 'recentRecords';

  /** Per-instance DOM ID prefix tying Workbench Activity tabs to their tabpanel. */
  public readonly WorkbenchIdPrefix = `dx-wb-${++nextWorkbenchInstanceId}`;

  /** Current left-rail grouping mode (`apps` | `favs` | `flat`), persisted via `UserInfoEngine`. */
  public RailMode: ExplorerRailMode = 'apps';

  /** Pinned view IDs persisted via `UserInfoEngine`. */
  private pinnedViewIds = new UUIDSet();

  /** Cached `EntityID -> saved view count` map for left-rail badges. */
  public EntityViewCounts: UUIDMap<number> = new UUIDMap<number>();

  /** Cached `UUIDSet` of favorited entity IDs for O(1) left-rail star lookups. */
  private favoriteEntityIdsCache: UUIDSet = new UUIDSet();
  private favoriteEntityIdsSig = '';

  /** Loaded `MJ: User View Categories` for resolving saved view category names. */
  private viewCategories: MJUserViewCategoryEntity[] = [];

  async GetResourceDisplayName(data: ResourceData): Promise<string> {
    return "Data Explorer"
  }

  // ========================================
  // Concept D: Application Groups + Search-First
  // ========================================

  private _filteredAppEntityGroupsCache: AppEntityGroup[] = [];
  private _filteredAppEntityGroupsKey = '';

  /**
   * Get app entity groups filtered by current entityFilterText and homeViewMode.
   * When searching, auto-expands groups that contain matches.
   */
  get FilteredAppEntityGroups(): AppEntityGroup[] {
    const filterText = this.EntityFilterText.toLowerCase().trim();
    const showFavoritesOnly = this.State.homeViewMode === 'favorites';
    const favoriteEntities = this.State.favoriteEntities ?? [];
    const expandedSig = this.AppEntityGroups.map(g => `${g.applicationId}:${g.isExpanded ? 1 : 0}:${g.entities.length}`).join('|');
    const favSig = showFavoritesOnly ? favoriteEntities.map(f => f.entityId).join(',') : '';
    const key = `${filterText}::${showFavoritesOnly ? 1 : 0}::${expandedSig}::${favSig}`;

    if (key !== this._filteredAppEntityGroupsKey) {
      this._filteredAppEntityGroupsKey = key;
      const favIds = new Set(favoriteEntities.map(f => f.entityId));
      this._filteredAppEntityGroupsCache = FilterAppEntityGroups(
        this.AppEntityGroups,
        this.State.homeViewMode,
        this.EntityFilterText,
        favIds
      );
    }

    return this._filteredAppEntityGroupsCache;
  }

  private _flatFilteredEntitiesCache: EntityInfo[] = [];
  private _flatFilteredEntitiesSource: EntityInfo[] | null = null;
  private _flatFilteredEntitiesKey = '';

  /** Get a flat filtered entity list for single-application mode. */
  get FlatFilteredEntities(): EntityInfo[] {
    const filterText = this.EntityFilterText.toLowerCase().trim();
    const showFavoritesOnly = this.State.homeViewMode === 'favorites';
    const favoriteEntities = this.State.favoriteEntities ?? [];
    const favSig = showFavoritesOnly ? favoriteEntities.map(f => f.entityId).join(',') : '';
    const key = `${filterText}::${showFavoritesOnly ? 1 : 0}::${favSig}`;

    if (this._flatFilteredEntitiesSource !== this.Entities || key !== this._flatFilteredEntitiesKey) {
      this._flatFilteredEntitiesSource = this.Entities;
      this._flatFilteredEntitiesKey = key;
      const favIds = new Set(favoriteEntities.map(f => f.entityId));
      const allOrMatched = FilterFlatEntitiesList(
        this.Entities,
        this.State.homeViewMode,
        this.EntityFilterText,
        favIds,
        this.EntityFilter ?? { applicationId: '__flat__' }
      );
      this._flatFilteredEntitiesCache = allOrMatched;
    }

    return this._flatFilteredEntitiesCache;
  }

  /** Count of DISTINCT entities matching the current filters. */
  get FilteredEntityCount(): number {
    if (this.EntityFilter?.applicationId) {
      return this.FlatFilteredEntities.length;
    }
    const distinct = new Set<string>();
    for (const group of this.FilteredAppEntityGroups) {
      for (const entity of group.entities) {
        distinct.add(entity.ID);
      }
    }
    return distinct.size;
  }
  /** @deprecated Use {@link FilteredEntityCount}. */
  get filteredEntityCount(): number { return this.FilteredEntityCount; }

  /** No-results message for the entity list (echoes the filter text). */
  get NoEntityResultsMessage(): string {
    return `Nothing matches "${this.EntityFilterText}".`;
  }

  /** Count of applications that have at least one visible entity */
  get ApplicationCount(): number {
    return this.AppEntityGroups.filter(g => g.entities.length > 0).length;
  }
  /** @deprecated Use {@link ApplicationCount}. */
  get applicationCount(): number { return this.ApplicationCount; }

  /** Distinct schema count across visible entities for the Command Studio KPI strip. */
  public get SchemaCount(): number {
    const schemas = new Set<string>();
    for (const entity of this.Entities) {
      if (entity.SchemaName) {
        schemas.add(entity.SchemaName.toLowerCase());
      }
    }
    return schemas.size;
  }

  /** All saved view cards matching the active Command Studio Home scope + search query. */
  public get MatchingHomeSavedViews(): SavedViewCardModel[] {
    return SelectHomeSpotlightViews(this.AccessibleSavedViews, this.HomeViewsScope, {
      Limit: null,
      SearchText: this.HomeViewsSearchText,
    });
  }

  /**
   * Saved view cards rendered in Command Studio Home "Jump Back In — Saved Views".
   * Shows all matches when searching or expanded, otherwise highlights the top 8 views.
   */
  public get HomeSpotlightViews(): SavedViewCardModel[] {
    const allMatching = this.MatchingHomeSavedViews;
    if (this.HomeViewsExpanded || this.HomeViewsSearchText.trim().length > 0) {
      return allMatching;
    }
    return allMatching.slice(0, COMMAND_STUDIO_HOME_VIEWS_LIMIT);
  }

  /** True when the active scope contains more saved views than the initial 8-card fold (and no search query is active). */
  public get HasMoreHomeViews(): boolean {
    return this.HomeViewsSearchText.trim().length === 0 && this.MatchingHomeSavedViews.length > COMMAND_STUDIO_HOME_VIEWS_LIMIT;
  }

  /** Pinned saved views surfaced in the persistent left rail. */
  public get RailPinnedViews(): SavedViewCardModel[] {
    return this.AccessibleSavedViews.filter(v => v.IsPinned);
  }

  /** Scope counts across accessible saved views (All / Mine / Shared / Favorites). */
  public get SavedViewCounts() {
    return ComputeSavedViewScopeCounts(this.AccessibleSavedViews);
  }

  /** O(1) UUIDSet of favorited entity IDs passed to `<mj-explorer-navigation-panel>`. */
  public get FavoriteEntityIdSet(): UUIDSet {
    const favs = this.State.favoriteEntities ?? [];
    const sig = favs.map(f => f.entityId).join(',');
    if (sig !== this.favoriteEntityIdsSig) {
      this.favoriteEntityIdsSig = sig;
      const next = new UUIDSet();
      for (const fav of favs) {
        if (fav.entityId) {
          next.Add(fav.entityId);
        }
      }
      this.favoriteEntityIdsCache = next;
    }
    return this.favoriteEntityIdsCache;
  }

  /** Get recent entities for home screen display (max 5) */
  get RecentEntities(): EntityInfo[] {
    return this.State.recentEntityAccesses
      .slice(0, 5)
      .map(r => this.entitiesByID.Get(r.entityId))
      .filter((e): e is EntityInfo => e !== undefined);
  }

  /** Get favorite entities for home screen display */
  get FavoriteEntities(): EntityInfo[] {
    return this.State.favoriteEntities
      .map(f => this.entitiesByID.Get(f.entityId))
      .filter((e): e is EntityInfo => e !== undefined);
  }

  /** Recent records limited to 3 for the quick access panel */
  get QuickAccessRecentRecords(): RecentRecordAccess[] {
    return this.RecentRecords.slice(0, 3);
  }

  /** Recent entities limited to 3 for the quick access panel */
  get QuickAccessRecentEntities(): EntityInfo[] {
    return this.RecentEntities.slice(0, 3);
  }

  /** Favorite records limited to 3 for the quick access panel */
  get QuickAccessFavoriteRecords(): FavoriteRecord[] {
    return this.FavoriteRecords.slice(0, 3);
  }

  /** Check if a quick access section is expanded */
  public IsQuickAccessSectionExpanded(sectionId: string): boolean {
    return this.State.quickAccessSections[sectionId] !== false;
  }

  private _uniqueRecentRecordEntitiesCache: UniqueRecentRecordEntity[] = [];
  private _uniqueRecentRecordEntitiesSource: RecentRecordAccess[] | null = null;
  private _uniqueRecentRecordEntitiesLength = -1;

  /** Get unique entities from recent records for the filter strip (up to 5). */
  get UniqueRecentRecordEntities(): UniqueRecentRecordEntity[] {
    if (
      this._uniqueRecentRecordEntitiesSource !== this.RecentRecords ||
      this._uniqueRecentRecordEntitiesLength !== this.RecentRecords.length
    ) {
      this._uniqueRecentRecordEntitiesSource = this.RecentRecords;
      this._uniqueRecentRecordEntitiesLength = this.RecentRecords.length;
      this._uniqueRecentRecordEntitiesCache = ComputeUniqueRecentRecordEntities(
        this.RecentRecords,
        (entityId) => this.GetEntityIconById(entityId)
      ).slice(0, 5);
    }

    return this._uniqueRecentRecordEntitiesCache;
  }

  /** Check if we should show the entity filter strip for recent records (2+ unique entities). */
  get ShowRecentRecordsEntityFilter(): boolean {
    return this.UniqueRecentRecordEntities.length >= 2;
  }

  private _filteredRecentRecordsCache: RecentRecordAccess[] = [];
  private _filteredRecentRecordsSource: RecentRecordAccess[] | null = null;
  private _filteredRecentRecordsFilter: string | null = null;

  /** Get filtered recent records based on entity filter. */
  get FilteredRecentRecords(): RecentRecordAccess[] {
    if (!this.RecentRecordsEntityFilter) {
      return this.RecentRecords;
    }
    if (
      this._filteredRecentRecordsSource !== this.RecentRecords ||
      this._filteredRecentRecordsFilter !== this.RecentRecordsEntityFilter
    ) {
      this._filteredRecentRecordsSource = this.RecentRecords;
      this._filteredRecentRecordsFilter = this.RecentRecordsEntityFilter;
      this._filteredRecentRecordsCache = FilterRecentRecordsList(
        this.RecentRecords,
        this.RecentRecordsEntityFilter
      );
    }
    return this._filteredRecentRecordsCache;
  }

  /** Set the entity filter for recent records */
  public SetRecentRecordsEntityFilter(entityId: string | null): void {
    this.RecentRecordsEntityFilter = entityId;
  }

  /** Display title for the header: ContextName > applicationName > "Data Explorer". */
  get DisplayTitle(): string {
    return this.ContextName || this.EntityFilter?.applicationName || 'Data Explorer';
  }

  /** Display icon for the header when at home level. */
  get DisplayIcon(): string | null {
    return this.ContextIcon;
  }

  /** Configuration for mj-entity-viewer composite component. */
  public ViewerConfig: Partial<EntityViewerConfig> = {
    showFilter: false,
    showViewModeToggle: true,
    showRecordCount: false,
    showPagination: true,
    serverSideFiltering: true,
    serverSideSorting: true,
    height: '100%'
  };

  constructor(
    public StateService: ExplorerStateService,
    private cdr: ChangeDetectorRef,
    private recentAccessService: RecentAccessService,
    private ngZone: NgZone
  ) {
    super();
    this.State = this.StateService.CurrentState;
  }

  async ngOnInit(): Promise<void> {
    this.inputsInitialized = true;
    super.ngOnInit();
    // Wired before the async setup below, so a delete during a slow load isn't missed.
    this.listenForRecordDeletes();

    // Determine loading copy synchronously before the first await so deep-link reloads show "Loading view..."
    const initialWrapperParams = this.InitialQueryParams && Object.keys(this.InitialQueryParams).length > 0
      ? this.InitialQueryParams
      : null;
    const initialOwnParams = this.GetQueryParams();
    const initialRawParams = initialWrapperParams || (Object.keys(initialOwnParams).length > 0 ? initialOwnParams : {});
    if (initialRawParams['viewId'] || this.DeepLink?.viewId) {
      this.BootstrapLoadingText = 'Loading view...';
    } else if (initialRawParams['entity'] || this.DeepLink?.entity) {
      this.BootstrapLoadingText = 'Loading data...';
    } else {
      this.BootstrapLoadingText = 'Loading Data Explorer...';
    }

    try {
    // Ensure UserInfoEngine is configured before we try to access user settings
    // This prevents race conditions where we try to load default view settings
    // before the user settings have been loaded from the server
    await UserInfoEngine.Instance.Config(false);
    this.pinnedViewIds = ReadPinnedViewIdsFromUserSettings();
    this.RailMode = ReadExplorerRailModeFromUserSettings();

    // Read initial query params — prefer params forwarded from the resource wrapper
    // (which has Data.Configuration.queryParams from the shell), then fall back to
    // this component's own GetQueryParams() for cases where the dashboard is used standalone.
    const wrapperParams = this.InitialQueryParams && Object.keys(this.InitialQueryParams).length > 0
      ? this.InitialQueryParams
      : null;
    const ownParams = this.GetQueryParams();
    const rawParams = wrapperParams || (Object.keys(ownParams).length > 0 ? ownParams : {});

    const urlState = this.buildDeepLinkFromParams(rawParams);

    // Set context for state service (enables context-specific settings)
    this.StateService.Provider = this.ProviderToUse;
    await this.StateService.setContext(this.EntityFilter);
    this.State = this.StateService.CurrentState;
    const layoutPrefs = ReadUserJsonSetting(
      DATA_EXPLORER_LAYOUT_PREFS_KEY,
      DEFAULT_DATA_EXPLORER_LAYOUT_PREFS,
      NormalizeDataExplorerLayoutPrefs
    );
    this.State.navigationPanelWidth = layoutPrefs.navWidth;
    this.State.navigationPanelCollapsed = layoutPrefs.navCollapsed;
    this.State.detailPanelWidth = layoutPrefs.detailWidth;

    // User search text starts empty - it's separate from smart filter
    this.LiveFilterText = '';
    this.DebouncedFilterText = '';

    // Load available entities (async to support applicationId filter)
    // Pass urlState so we don't restore persisted entity if URL specifies one
    await this.loadEntities(urlState);

    // Load accessible saved views for Command Studio Home & Left Rail (non-blocking if engine fails)
    void this.loadAccessibleSavedViews();

    // Apply URL state after entities are loaded
    if (urlState) {
      await this.applyUrlState(urlState);
    } else if (this.DeepLink) {
      await this.applyDeepLink(this.DeepLink);
    }

    if (this.isDestroyed) {
      return;
    }

    // Subscribe to state changes
    this.StateService.State
      .pipe(takeUntil(this.destroy$))
      .subscribe(state => {
        const entityChanged = state.selectedEntityName !== this.State.selectedEntityName;

        this.State = state;

        // When entity changes, clear user search text and update title
        if (entityChanged) {
          this.LiveFilterText = '';
          this.DebouncedFilterText = '';
          this.emitDisplayName();
        }

        this.onStateChanged();

        // Update URL query params to reflect current state (for deep linking)
        this.pushCurrentStateToUrl();

        // Keep the AI agent's view of this surface in sync with every state change
        // (entity selection, view mode, filter, record selection, detail panel, etc.).
        this.publishAgentContext();

        // Re-scope the agent's client tools to the current mode (entity-browser vs
        // record-view). Cheap: the guard inside only re-registers on the home↔entity flip.
        this.syncAgentToolsForMode();

        this.cdr.detectChanges();
      });

    // Subscribe to breadcrumb changes
    this.StateService.Breadcrumbs
      .pipe(takeUntil(this.destroy$))
      .subscribe(breadcrumbs => {
        this.Breadcrumbs = breadcrumbs;
        this.cdr.detectChanges();
      });

    // Setup debounced filter - 500ms delay allows comfortable typing before triggering search
    // IMPORTANT: Do NOT call setSmartFilterPrompt here. Updating the state service triggers
    // URL updates (via pushCurrentStateToUrl → UpdateQueryParams), which in turn can trigger
    // OnQueryParamsChanged, which would clear the filter text. The debouncedFilterText flows
    // directly to the entity-viewer via [filterText] binding — no state service involvement needed.
    this.filterInput$
      .pipe(
        debounceTime(500),
        takeUntil(this.destroy$)
      )
      .subscribe(filterText => {
        // Compare against the APPLIED filter, not the last debounced value: navigation and view
        // switches reset DebouncedFilterText directly, and a distinctUntilChanged() here would
        // then swallow the user re-typing the same search until the box was cleared first.
        if (filterText === this.DebouncedFilterText) {
          return;
        }
        this.DebouncedFilterText = filterText;
        this.cdr.detectChanges();
      });

    // Subscribe to recent records changes
    this.StateService.RecentRecords
      .pipe(takeUntil(this.destroy$))
      .subscribe(records => {
        this.RecentRecords = records;
        this.refreshRecentRecordTimes(); // pre-compute the "N ago" labels off the CD path (see NG0100 note)
        this.IsLoadingRecentRecords = false;
        this.cdr.detectChanges();
      });

    // Refresh the pre-computed relative-time labels on a timer so "Just now" ages into "1m ago"
    // etc. without the template ever computing time during change detection. Updating the stored
    // field + running detectChanges here (rather than calling a Date.now()-based method from the
    // template binding) is what prevents the ExpressionChangedAfterItHasBeenCheckedError (NG0100).
    const startTimer = () => {
      if (this.isDestroyed) {
        return;
      }
      this.recentTimeRefreshTimer = setInterval(() => {
        if (this.RecentRecords.length > 0 && this.refreshRecentRecordTimes()) {
          if (this.ngZone) {
            this.ngZone.run(() => this.cdr.detectChanges());
          } else {
            this.cdr.detectChanges();
          }
        }
      }, 30000);
    };
    if (!this.isDestroyed) {
      if (this.ngZone) {
        this.ngZone.runOutsideAngular(startTimer);
      } else {
        startTimer();
      }
    }

    // Subscribe to favorite records changes
    this.StateService.FavoriteRecords
      .pipe(takeUntil(this.destroy$))
      .subscribe(records => {
        this.FavoriteRecords = records;
        this.cdr.detectChanges();
      });

    // Push initial state to URL (covers deepLink and persisted state)
    this.pushCurrentStateToUrl();
    } catch (err) {
      // Never let a setup failure hang the app loading screen — log it and still signal completion.
      console.error('[DataExplorer] ngOnInit setup failed (signaling load complete anyway):', err);
    } finally {
      this.IsBootstrapping = false;
      if (!this.isDestroyed) {
        this.cdr.detectChanges();
      }
      // ALWAYS notify load complete — the loading screen waits on this; a thrown/awaited error before
      // it would otherwise hang the screen forever on a direct-URL (deep-link) refresh.
      this.NotifyLoadComplete();
    }
  }

  /**
   * After the view initializes, publish the initial agent context and register the
   * mode-scoped client tools the AI agent can invoke against this surface (the initial
   * mode is 'home' until an entity is selected). The ongoing context re-emit and tool
   * re-scoping both happen in the state subscription set up in {@link ngOnInit}.
   */
  ngAfterViewInit(): void {
    this.publishAgentContext();
    this.syncAgentToolsForMode();
    // A direct URL can render Overview before the shell finishes activating its app.
    // The interim Home registration may have replaced ours without any change of mode.
    this.appManager.ActiveApp.pipe(takeUntil(this.destroy$)).subscribe(app => {
      const host = this.hostElement?.nativeElement;
      if (app?.Name !== 'Data Explorer' || !host?.isConnected || host.checkVisibility?.() === false) return;
      this.republishActiveSurface();
    });
  }

  private republishActiveSurface(): void {
    this.lastRegisteredToolMode = null;
    this.syncAgentToolsForMode();
    this.publishAgentContext();
  }

  // ========================================
  // AI AGENT CONTEXT & CLIENT TOOLS
  // ========================================

  /** Publish the current Data Explorer state to the AI agent via NavigationService. */
  private publishAgentContext(): void {
    const visible = this.visibleSavedViews;
    const context = BuildDashboardAgentContextFromLiveState({
      EntityViews: this.SelectedEntity ? visible : [],
      SelectedEntity: this.SelectedEntity,
      Provider: this.ProviderToUse,
      State: this.State,
      SelectedViewEntity: this.SelectedViewEntity,
      DebouncedFilterText: this.DebouncedFilterText,
      TotalRecordCount: this.totalRecordCount,
      FilteredRecordCount: this.FilteredRecordCount,
      PageSize: this.ViewerConfig.pageSize ?? DATA_EXPLORER_DEFAULT_PAGE_SIZE,
      GridState: this.ViewWorkspaceRef?.GetGridState() ?? null,
      LoadedRecords: this.loadedRecords,
      EntityFilterText: this.EntityFilterText,
      FilteredEntityCount: this.FilteredEntityCount,
      Entities: this.Entities,
      IncludeAppGroups: !this.EntityFilter?.applicationId,
      FilteredAppEntityGroups: this.FilteredAppEntityGroups,
    });
    const pinned = this.RailPinnedViews;
    this.navigationService.SetAgentContext(this, {
      ...context,
      Workspace: this.ViewWorkspaceRef?.AgentSummary,
      SavedViewsLoading: this.savedViewsLoading,
      SavedViewCount: this.AccessibleSavedViews.length,
      VisibleSavedViews: DescribeSavedViews(visible),
      VisibleSavedViewCount: visible.length,
      PinnedViews: DescribeSavedViews(pinned),
      PinnedViewCount: pinned.length,
      ...(!this.SelectedEntity ? {
        SavedViewScope: this.HomeViewsScope,
        SavedViewSearch: this.HomeViewsSearchText,
        SavedViewsExpanded: this.HomeViewsExpanded,
        WorkbenchTab: this.HomeWorkbenchTab,
      } : {}),
    });
  }

  private get visibleSavedViews(): SavedViewCardModel[] {
    const entity = this.SelectedEntity;
    return entity ? this.AccessibleSavedViews.filter(card => UUIDsEqual(card.EntityID, entity.ID)) : this.HomeSpotlightViews;
  }

  /**
   * Tracks which tool set was last registered with the NavigationService, so the
   * mode-scoped re-registration ({@link syncAgentToolsForMode}) only fires on the
   * home↔entity transition rather than on every state change.
   */
  private lastRegisteredToolMode: 'home' | 'entity' | null = null;

  /**
   * Re-scope the agent's client tools to the CURRENT mode. The Data Explorer has two
   * surfaces with very different affordances:
   * - 'home' (no entity selected): the entity browser — browse/search entities, favorites,
   *   application groups.
   * - 'entity' (an entity is selected): the record view — views, view types, filter, sort,
   *   paginate, open record, export, view properties.
   *
   * We register the COMMON tools plus exactly one mode's tools, so a browser-only tool is
   * never exposed in record-view mode and vice-versa. Because {@link publishAgentContext}
   * fires on every state change but the tool set only changes on the mode flip, this guards
   * on {@link lastRegisteredToolMode} and only calls into NavigationService when the mode
   * actually changes.
   */
  private syncAgentToolsForMode(): void {
    const mode: 'home' | 'entity' = this.SelectedEntity ? 'entity' : 'home';
    if (mode === this.lastRegisteredToolMode) {
      return;
    }
    this.lastRegisteredToolMode = mode;
    this.navigationService.SetAgentClientTools(
      this,
      BuildDataExplorerAgentTools(this.createAgentToolHost(), mode)
    );
  }

  private createAgentToolHost(): DataExplorerAgentToolHost {
    // Registration is mode-scoped, but data loads asynchronously and the user may switch
    // entities without changing mode. Read the current dashboard on every tool invocation.
    const self = this;
    return {
      get Entities() { return self.Entities; },
      get SelectedEntity() { return self.SelectedEntity; },
      get SelectedViewEntity() { return self.SelectedViewEntity; },
      get SelectedRecord() { return self.SelectedRecord; },
      get EntityFilter() { return self.EntityFilter; },
      get EntityFilterText() { return self.EntityFilterText; },
      set EntityFilterText(value) { self.EntityFilterText = value; },
      get FilteredEntityCount() { return self.FilteredEntityCount; },
      get AppEntityGroups() { return self.AppEntityGroups; },
      get LoadedRecords() { return self.loadedRecords; },
      get ProviderToUse() { return self.ProviderToUse; },
      get CurrentUser() { return self.metadata.CurrentUser; },
      StateService: this.StateService,
      get SavedViewsLoading() { return self.savedViewsLoading; },
      get AccessibleSavedViews() { return self.AccessibleSavedViews; },
      get VisibleSavedViews() { return self.visibleSavedViews; },
      OpenSavedView: card => this.OnSavedViewCardSelected(card),
      GetAvailableViewTypesForSelectedEntity: () =>
        GetAvailableViewModesForEntity(this.SelectedEntity, this.ProviderToUse),
      GetVisibleRecordNames: () =>
        this.SelectedEntity ? this.loadedRecords.map(r => this.getRecordDisplayName(r)) : [],
      GetRecordDisplayName: (record, entity) => this.getRecordDisplayName(record, entity),
      OnEntitySelected: (entity) => this.OnEntitySelected(entity),
      OnFilterInputChanged: (text) => this.OnFilterInputChanged(text),
      ClearRecordFilter: () => this.ClearRecordFilter(),
      ApplyRecordSelection: (record) => {
        if (!this.SelectedEntity) return;
        this.SelectedRecord = record;
        this.DetailPanelEntity = this.SelectedEntity;
        const pk = buildPkString(record, this.SelectedEntity);
        const name = this.getRecordDisplayName(record);
        this.StateService.selectRecord(pk, name);
        this.StateService.addRecentItem({
          entityName: this.SelectedEntity.Name,
          compositeKeyString: pk,
          displayName: name,
        });
        this.ViewWorkspaceRef?.SelectRecord(record);
        this.cdr.detectChanges();
      },
      OpenSelectedRecordInForm: () => {
        if (!this.SelectedRecord) return;
        this.DetailPanelEntity ??= this.SelectedEntity;
        if (this.DetailPanelEntity) {
          this.OnOpenRecord(this.SelectedRecord);
        }
      },
      OnCreateNewRecord: () => this.OnCreateNewRecord(),
      NavigateToRelatedEntity: (entityName, filter) => this.OnNavigateToRelated({ entityName, filter }),
      SetHomeViewMode: (mode) => this.SetHomeViewMode(mode),
      ToggleAppGroup: (groupId) => this.ToggleAppGroup(groupId),
      GoToEntityBrowser: () => this.goToEntityBrowser(),
      PublishAgentContext: () => this.publishAgentContext(),
      RequestDetectChanges: () => {
        this.ngZone.run(() => {
          this.publishAgentContext();
          this.cdr.detectChanges();
        });
      },
      ExportCurrentView: (format) => this.ViewWorkspaceRef?.ExportRecords(format) ?? Promise.resolve(false),
      OpenConfigureViewPanel: () => {
        if (!this.ViewWorkspaceRef) return false;
        this.ViewWorkspaceRef.onConfigureViewRequested();
        return true;
      },
      NextPage: () => this.ViewWorkspaceRef?.NextPage() ?? null,
      PreviousPage: () => this.ViewWorkspaceRef?.PreviousPage() ?? null,
      GoToPage: (page) => this.ViewWorkspaceRef?.GoToPage(page) ?? null,
      SetPageSize: (size) => this.ViewWorkspaceRef?.SetPageSize(size) ?? null,
      SetSort: (fieldName, direction) => this.ViewWorkspaceRef?.SetSort(fieldName, direction) ?? false,
    };
  }

  private goToEntityBrowser(): void {
    this.urlApplyGeneration++;
    this.SelectedEntity = null;
    this.SelectedViewEntity = null;
    this.SelectedRecord = null;
    this.DetailPanelEntity = null;
    this.SelectedAlternateBaseView = null;
    this.StateService.selectEntity(null);
    this.StateService.closeDetailPanel();
    this.cdr.detectChanges();
  }

  /**
   * Handle keyboard shortcuts
   * "/" or Cmd+K focuses the filter input
   */
  @HostListener('document:keydown', ['$event'])
  handleKeyboardShortcut(event: KeyboardEvent): void {
    // Skip if user is typing in an input field
    const target = event.target as HTMLElement;
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) {
      // Allow Escape to blur the input
      if (event.key === 'Escape') {
        (target as HTMLInputElement).blur();
      }
      return;
    }

    if (event.key === 'Escape' && this.MobileNavOpen) {
      event.preventDefault();
      this.CloseMobileNav();
      return;
    }

    // "/" to focus filter (Ctrl/Cmd+/ belongs to the shell's command palette)
    if (event.key === '/' && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      this.focusFilterInput();
      return;
    }

    // Cmd+K or Ctrl+K to focus filter
    if ((event.metaKey || event.ctrlKey) && event.key === 'k') {
      event.preventDefault();
      this.focusFilterInput();
      return;
    }

    // View management shortcuts (only when an entity is selected). These delegate to the
    // view workspace, which now owns the full saved-view lifecycle.
    if (this.SelectedEntity && (event.metaKey || event.ctrlKey)) {
      // Ctrl+S / Cmd+S: Save current view
      if (event.key === 's' && !event.shiftKey) {
        event.preventDefault();
        this.ViewWorkspaceRef?.onQuickSaveRequested(false);
        return;
      }

      // Ctrl+Shift+S / Cmd+Shift+S: Save as new view
      if (event.key === 'S' || (event.key === 's' && event.shiftKey)) {
        event.preventDefault();
        this.ViewWorkspaceRef?.onQuickSaveRequested(true);
        return;
      }

      // Ctrl+, / Cmd+,: Open config panel
      if (event.key === ',') {
        event.preventDefault();
        this.ViewWorkspaceRef?.onConfigureViewRequested();
        return;
      }

      // Ctrl+Z / Cmd+Z: Revert unsaved changes (only when modified)
      if (event.key === 'z' && !event.shiftKey && this.State.viewModified) {
        event.preventDefault();
        void this.ViewWorkspaceRef?.onRevertView();
        return;
      }
    }
  }

  /**
   * Focus the filter input
   */
  private focusFilterInput(): void {
    if (this.FilterInputRef) {
      this.FilterInputRef.nativeElement.focus();
      this.FilterInputRef.nativeElement.select();
    }
  }

  override ngOnDestroy(): void {
    this.isDestroyed = true;
    this.trustedPreviewSvgCache?.clear();
    if (this.recentTimeRefreshTimer !== null) {
      clearInterval(this.recentTimeRefreshTimer);
      this.recentTimeRefreshTimer = null;
    }
    void FlushPendingUserJsonSetting(DATA_EXPLORER_LAYOUT_PREFS_KEY);
    this.destroy$.next();
    this.destroy$.complete();
    super.ngOnDestroy();
  }

  private async applyUpdatedEntityFilter(): Promise<void> {
    await this.StateService.setContext(this.EntityFilter);
    this.State = this.StateService.CurrentState;
    await this.loadEntities();
    if (!this.isDestroyed) this.rebuildAccessibleSavedViewModels();
  }

  protected initDashboard(): void {
    // Called by BaseDashboard
  }

  protected loadData(): void {
    // Data loading is handled by mj-entity-viewer
  }

  // ========================================
  // ENTITY MANAGEMENT
  // ========================================

  /**
   * Load all available entities the user can access, applying any configured filter
   * @param urlState Optional URL state - if provided, skip restoring persisted entity to avoid race conditions
   */
  private async loadEntities(urlState?: DataExplorerDeepLink | null): Promise<void> {
    this.IsLoadingEntities = true;

    try {
      // First, load all entities the user can access
      this.allEntities = this.metadata.Entities
        .filter(e => {
          const perms = e.GetUserPermisions(this.metadata.CurrentUser);
          return perms.CanRead && e.IncludeInAPI;
        })
        .sort((a, b) => a.Name.localeCompare(b.Name));

      // If we have an applicationId filter, load the application entities
      if (this.EntityFilter?.applicationId) {
        await this.loadApplicationEntityIds(this.EntityFilter.applicationId);
      }

      // Apply filter to get the final entity list
      this.Entities = this.applyEntityFilter(this.allEntities);

      // Build application groups for the home view (Concept D)
      this.buildAppEntityGroups();

      // Only restore entity from persisted state if there's no URL state
      // This prevents race conditions where persisted entity triggers data load
      // before URL state can override it
      if (!urlState && this.State.selectedEntityName) {
        this.SelectedEntity = this.Entities.find(e => e.Name === this.State.selectedEntityName) || null;
      }
    } finally {
      this.ngZone.run(() => {
        this.IsLoadingEntities = false;
        this.cdr.detectChanges();
      });
    }
  }

  /**
   * Load entity IDs associated with a specific application.
   *
   * `IgnoreMaxRows` is required, not an optimization. This set is the membership
   * filter for the whole surface: an entity missing from it is not merely unlisted,
   * it is unreachable — the tree hides it and the search box cannot find it. Under
   * the default row cap an application with more than the cap's worth of entities
   * silently returns a truncated set, and the UI shows the truncation as fact with
   * nothing to indicate rows were dropped. Read every row or report nothing.
   */
  private async loadApplicationEntityIds(applicationId: string): Promise<void> {
    await LoadApplicationEntityIDs(this.ProviderToUse, applicationId, this.applicationEntityIds);
  }

  private applyEntityFilter(entities: EntityInfo[]): EntityInfo[] {
    return FilterExplorerEntities(entities, this.EntityFilter, this.applicationEntityIds);
  }

  @HostListener('window:resize')
  public OnWindowResize(): void {
    const isMobile = typeof window !== 'undefined' && window.innerWidth <= DataExplorerDashboardComponent.MOBILE_NAV_BREAKPOINT_PX;
    if (isMobile !== this.IsMobileViewport) {
      this.IsMobileViewport = isMobile;
      if (!isMobile) {
        this.MobileNavOpen = false;
      }
      this.cdr.markForCheck();
    }
  }

  public CloseMobileNav(): void {
    if (this.MobileNavOpen) {
      this.MobileNavOpen = false;
      this.cdr.markForCheck();
    }
  }

  /**
   * Handle entity selection from navigation panel or home screen
   */
  public OnEntitySelected(entity: EntityInfo): void {
    this.CloseMobileNav();
    this.urlApplyGeneration++;
    this.resetRecordCounts();
    // Clear the previous entity's view — it belongs to the old entity and its sort/filter
    // state would leak into the new entity's query (e.g., ORDER BY FirstName on Groups).
    // The workspace resets its own view/grid state when its [Entity] input changes.
    this.SelectedViewEntity = null;
    this.SelectedAlternateBaseView = null;
    this.SelectedEntity = entity;
    this.reconcileViewModeForEntity(entity);
    this.StateService.selectEntity(entity.Name);
    // Track entity access for recent entities
    this.StateService.trackEntityAccess(entity.Name, entity.ID);
  }

  private onStateChanged(): void {
    if (this.State.selectedEntityName !== this.SelectedEntity?.Name) {
      this.resetRecordCounts();
      this.SelectedEntity = this.Entities.find(e => e.Name === this.State.selectedEntityName) || null;
      this.reconcileViewModeForEntity(this.SelectedEntity);
    }
  }

  /**
   * Reset viewMode to 'grid' if the current mode isn't supported by the given entity
   * (e.g., switching to an entity without geocoding while viewMode is 'map').
   */
  private reconcileViewModeForEntity(entity: EntityInfo | null): void {
    if (!entity) return;
    const mode = this.State.viewMode;
    const hasDateFields = entity.Fields.some(f => f.TSType === EntityFieldTSType.Date);
    const modeUnsupported =
      (mode === 'map' && !entity.SupportsGeoCoding) ||
      (mode === 'timeline' && !hasDateFields);
    if (modeUnsupported) {
      this.StateService.setViewMode('grid');
    }
  }

  /**
   * Reset record counts when entity changes.
   * The actual counts will be updated when mj-entity-viewer emits dataLoaded event.
   */
  private resetRecordCounts(): void {
    this.totalRecordCount = 0;
    this.FilteredRecordCount = 0;
  }

  // ========================================
  // VIEW WORKSPACE EVENT HANDLERS
  // (View CRUD now lives in mj-view-workspace; these thin handlers only drive
  //  Explorer routing + URL/state sync.)
  // ========================================

  /**
   * Handle a view selection emitted by the workspace. Tracks the selected view for routing/export
   * and syncs the selected-view-id + smart-filter into the Explorer state service for URL sync.
   * Grid-state application is owned by the workspace.
   */
  public OnWorkspaceViewSelected(view: MJUserViewEntityExtended | null): void {
    const sameSelection =
      this.SelectedViewEntity === view &&
      IsSameSelectedViewId(this.SelectedViewEntity?.ID, view?.ID) &&
      IsSameSelectedViewId(this.State.selectedViewId ?? undefined, view?.ID);
    if (sameSelection) {
      return;
    }

    // Cancel any in-flight async URL view restore so it cannot clobber this user selection.
    this.urlApplyGeneration++;
    this.SelectedViewEntity = view;
    if (view) {
      this.SelectedAlternateBaseView = null;
    }
    this.StateService.selectView(view?.ID ?? null);

    if (view && view.SmartFilterEnabled && view.SmartFilterPrompt) {
      this.StateService.setSmartFilterPrompt(view.SmartFilterPrompt);
    } else {
      this.StateService.setSmartFilterPrompt('');
    }
    // User search text is separate from a saved view's filter — always clear on view switch.
    this.LiveFilterText = '';
    this.DebouncedFilterText = '';
    this.cdr.detectChanges();
  }

  /** Handle an Alternate Base View selection emitted by the workspace's view selector. */
  public OnWorkspaceAlternateBaseViewChanged(abv: string | null): void {
    this.SelectedAlternateBaseView = abv;
    this.pushCurrentStateToUrl();
    this.cdr.detectChanges();
  }

  /** Handle the workspace's "open view in tab" request — route via NavigationService. */
  public OnOpenInTabRequested(viewId: string): void {
    const viewName = this.SelectedViewEntity?.Name || 'View';
    this.navigationService.OpenView(viewId, viewName, { forceNewTab: true });
  }

  /** Handle the workspace's "create new record" request — route via NavigationService. */
  public OnCreateNewRecordRequested(entity: EntityInfo): void {
    this.navigationService.OpenNewEntityRecord(entity.Name, { SourceTabId: this.getTabId() });
  }

  /** Clear the Explorer "view modified" flag after the workspace persists/reverts a view. */
  public OnWorkspaceViewSaved(): void {
    this.StateService.setViewModified(false);
    void this.loadAccessibleSavedViews(true);
  }

  // ========================================
  // VIEW MODE & FILTERING (Dashboard Header)
  // ========================================

  /** Handle smart filter change from dashboard header */
  public OnSmartFilterChanged(prompt: string): void {
    this.StateService.setSmartFilterPrompt(prompt);
    this.filterInput$.next(prompt);
  }

  /** Handle direct keyboard input in the filter text box without triggering immediate URL writes. */
  public OnFilterInputChanged(filterText: string): void {
    this.LiveFilterText = filterText;
    this.filterInput$.next(filterText);
  }

  /** Clear the record filter (called by the X button). */
  public ClearRecordFilter(): void {
    this.LiveFilterText = '';
    this.DebouncedFilterText = '';
    this.StateService.setSmartFilterPrompt('');
    this.filterInput$.next('');
    this.cdr.detectChanges();
  }

  /** Handle filter text change from mj-entity-viewer (two-way binding) */
  public OnFilterTextChanged(filterText: string): void {
    this.LiveFilterText = filterText;
    this.DebouncedFilterText = filterText;
    this.StateService.setSmartFilterPrompt(filterText);
    this.cdr.detectChanges();
  }

  // ========================================
  // ENTITY VIEWER EVENT HANDLERS
  // ========================================

  /**
   * Handle record selection from mj-entity-viewer
   */
  public OnViewerRecordSelected(event: RecordSelectedEvent): void {
    this.SelectedRecord = event.record;
    // When selecting from grid, detail panel entity matches the grid entity
    this.DetailPanelEntity = this.SelectedEntity;
    const recordName = this.getRecordDisplayName(event.record);
    const pkString = event.compositeKey.ToConcatenatedString();
    this.StateService.selectRecord(pkString, recordName);

    // Add to recent items (local state for navigation panel)
    if (this.SelectedEntity) {
      this.StateService.addRecentItem({
        entityName: this.SelectedEntity.Name,
        compositeKeyString: pkString,
        displayName: recordName
      });

      // Update local recent records immediately for instant home screen updates
      const recordId = event.compositeKey.KeyValuePairs[0]?.Value?.toString() || '';
      this.StateService.addLocalRecentRecord(
        this.SelectedEntity.Name,
        this.SelectedEntity.ID,
        recordId,
        recordName
      );

      // Log to User Record Logs for persistence (fire-and-forget)
      this.recentAccessService.logAccess(
        this.SelectedEntity.Name,
        event.compositeKey.Values(),
        'record'
      );
    }
  }

  /** Handle record opened from mj-entity-viewer (double-click or open button). */
  public OnViewerRecordOpened(event: RecordOpenedEvent): void {
    this.OpenEntityRecord.emit({
      EntityName: event.entity.Name,
      RecordPKey: event.compositeKey
    });
  }

  /** Handle the workspace's OpenRecordRequested (record open from the inner viewer). */
  public OnWorkspaceOpenRecord(event: { entity: EntityInfo; record: Record<string, unknown> }): void {
    this.OpenEntityRecord.emit({
      EntityName: event.entity.Name,
      RecordPKey: buildCompositeKey(event.record, event.entity)
    });
  }

  /**
   * Handle data loaded from mj-entity-viewer
   */
  public OnDataLoaded(event: DataLoadedEvent): void {
    this.totalRecordCount = event.totalRowCount;
    this.FilteredRecordCount = event.loadedRowCount;
    // Store loaded records for back/forward navigation lookup
    this.loadedRecords = event.records;

    // Handle pending record selection from deep link or browser refresh
    if (this.pendingRecordSelection && this.SelectedEntity) {
      const recordId = this.pendingRecordSelection;
      this.pendingRecordSelection = null; // Clear it so we don't keep trying
      if (this.wasDeletedInSession(this.SelectedEntity, recordId)) {
        // A replayed key for a record deleted in this session — nothing to select.
        this.StateService.closeDetailPanel();
        this.cdr.detectChanges();
        return;
      }

      // Try to find the record by primary key or concatenated string (case-insensitive UUID match)
      const entity = this.SelectedEntity;
      const record = event.records.find(r => MatchesExplorerRecordKey(r, entity, recordId));

      if (record) {
        this.SelectedRecord = record;
        this.DetailPanelEntity = this.SelectedEntity;
        const recordName = this.getRecordDisplayName(record);
        this.StateService.selectRecord(buildPkString(record, entity), recordName);
      } else {
        // Record may be on a later page or outside the current page slice — open the inspector
        // drawer with a key stub so RichRecordInspectorDrawerComponent hydrates it via InnerLoad.
        const stub = BuildStubRecordFromKeySegment(entity, recordId);
        if (stub) {
          this.SelectedRecord = stub;
          this.DetailPanelEntity = entity;
          this.StateService.selectRecord(recordId, this.State.selectedRecordName || undefined);
        } else {
          console.warn(`[DataExplorer] Deep link record not found: ${recordId}`);
        }
      }
    }
    // Restore selected record if we have a persisted selectedRecordId
    else if (this.State.selectedRecordId && this.State.detailPanelOpen && !this.SelectedRecord && this.SelectedEntity
      && !this.wasDeletedInSession(this.SelectedEntity, this.State.selectedRecordId)) {
      const entity = this.SelectedEntity;
      const record = event.records.find(r => MatchesExplorerRecordKey(r, entity, this.State.selectedRecordId!));
      if (record) {
        this.SelectedRecord = record;
        this.DetailPanelEntity = this.SelectedEntity;
      } else {
        const stub = BuildStubRecordFromKeySegment(entity, this.State.selectedRecordId);
        if (stub) {
          this.SelectedRecord = stub;
          this.DetailPanelEntity = entity;
        }
      }
    }

    this.cdr.detectChanges();
  }

  /** Handle filtered count change from mj-entity-viewer */
  public OnFilteredCountChanged(event: FilteredCountChangedEvent): void {
    this.FilteredRecordCount = event.filteredCount;
    this.totalRecordCount = event.totalCount;
    this.cdr.detectChanges();
  }

  /** Handle detail panel close */
  public OnDetailPanelClosed(): void {
    this.SelectedRecord = null;
    this.DetailPanelEntity = null;
    this.StateService.closeDetailPanel();
  }

  /**
   * Keep the preview and the grid honest when records are deleted — from a form in another tab,
   * a custom form, or any other `BaseEntity.Delete()`; and, for the grid, by another session.
   */
  private listenForRecordDeletes(): void {
    MJGlobal.Instance.GetEventListener()
      .pipe(takeUntil(this.destroy$))
      .subscribe(event => {
        // Read the key now: right after raising 'delete' the entity is reset and its key is gone.
        const deleted = GetDeletedRecordFromEvent(event);
        if (deleted) {
          this.OnRecordDeleted(deleted);
        }
      });
    this.gridRefreshOnDelete$
      .pipe(debounceTime(300), takeUntil(this.destroy$))
      .subscribe(() => this.ViewWorkspaceRef?.RefreshInPlace());
  }

  /**
   * A record was deleted. A delete in this session closes the preview if it shows that record,
   * and the record is remembered so a replayed `record=` param can't reopen it. A delete by
   * another session leaves the preview alone — the user may be reading it — as record tabs do.
   * Either way, a grid showing that entity reloads in place, keeping the user's page and sort.
   */
  public OnRecordDeleted(deleted: DeletedRecordRef): void {
    if (!deleted.Remote) {
      this.deletedRecordKeys.add(this.deletedRecordKey(deleted.EntityName, deleted.RecordId));
      const panelEntity = this.DetailPanelEntity;
      if (this.SelectedRecord && panelEntity &&
          RecordIdentityMatches(panelEntity.Name, buildPkString(this.SelectedRecord, panelEntity), deleted)) {
        this.OnDetailPanelClosed();
        this.cdr.detectChanges();
      }
    }
    if (this.SelectedEntity?.Name.trim().toLowerCase() === deleted.EntityName.trim().toLowerCase()) {
      this.gridRefreshOnDelete$.next();
    }
  }

  private deletedRecordKey(entityName: string, recordId: string): string {
    return `${entityName.trim().toLowerCase()}::${NormalizeRecordIdForMatch(recordId)}`;
  }

  /** True when this session deleted the record a URL / deep-link key names. */
  private wasDeletedInSession(entity: EntityInfo | null, recordKey: string): boolean {
    return !!entity && this.deletedRecordKeys.has(this.deletedRecordKey(entity.Name, recordKey));
  }

  /**
   * Handle opening a record in full view (from detail panel)
   * Uses detailPanelEntity since the panel may be showing a different entity than the grid
   */
  public OnOpenRecord(record: Record<string, unknown>): void {
    if (!this.DetailPanelEntity) return;

    this.OpenEntityRecord.emit({
      EntityName: this.DetailPanelEntity.Name,
      RecordPKey: buildCompositeKey(record, this.DetailPanelEntity)
    });
  }

  /** @deprecated Use {@link OnOpenRecord}. */
  public onOpenRecord(record: Record<string, unknown>): void {
    return this.OnOpenRecord(record);
  }

  /**
   * Handle creating a new record for the current entity
   */
  public OnCreateNewRecord(): void {
    if (this.SelectedEntity) {
      this.OnCreateNewRecordRequested(this.SelectedEntity);
    }
  }

  /** @deprecated Use {@link OnCreateNewRecord}. */
  public onCreateNewRecord(): void {
    return this.OnCreateNewRecord();
  }

  /**
   * Show a notification to the user
   */
  private showNotification(message: string, type: 'info' | 'success' | 'error', duration: number): void {
    const data: DisplaySimpleNotificationRequestData = {
      message: message,
      style: type,
      DisplayDuration: duration
    };
    MJGlobal.Instance.RaiseEvent({
      component: this,
      event: MJEventType.DisplaySimpleNotificationRequest,
      eventCode: "",
      args: data
    });
  }

  /**
   * Handle navigation to a related entity from detail panel.
   * Navigates within the explorer and applies filter to show related records.
   */
  public OnNavigateToRelated(event: NavigateToRelatedEvent): void {
    const entity = this.Entities.find(e => e.Name === event.entityName);
    if (!entity) {
      // Entity not in our filtered list - it may exist in the system but not be part of this app
      console.warn(`Entity not found in explorer: ${event.entityName}`);
      return;
    }

    // Close detail panel and clear current record
    this.SelectedRecord = null;
    this.DetailPanelEntity = null;
    this.StateService.closeDetailPanel();

    // Navigate to the entity
    this.SelectedEntity = entity;
    this.StateService.selectEntity(entity.Name);

    // Apply the filter to show related records
    // The filter is in SQL format like "ParentID='xxx'" - we just show it in the filter box
    // The entity viewer will apply it as a smart filter
    if (event.filter) {
      // Apply the filter to the smart filter state (separate from user search)
      this.StateService.setSmartFilterPrompt(event.filter);
    }
  }

  /** @deprecated Use {@link OnNavigateToRelated}. */
  public onNavigateToRelated(event: NavigateToRelatedEvent): void {
    return this.OnNavigateToRelated(event);
  }

  /** Handle opening a record from navigation panel (recent/favorites) */
  public OnWorkspaceDetailOpenChanged(isOpen: boolean): void {
    if (!isOpen) {
      this.OnDetailPanelClosed();
    }
  }

  public OnNavWidthChanged(width: number): void {
    this.State.navigationPanelWidth = width;
  }

  public OnNavWidthSaved(width: number): void {
    this.State.navigationPanelWidth = width;
    this.persistLayoutPrefs();
  }

  public OnNavCollapsedChanged(collapsed: boolean): void {
    if (this.IsMobileViewport) {
      return;
    }
    if (this.State.navigationPanelCollapsed !== collapsed) {
      this.ToggleNavigationPanel();
    }
  }

  private persistLayoutPrefs(): void {
    const current = ReadUserJsonSetting(
      DATA_EXPLORER_LAYOUT_PREFS_KEY,
      DEFAULT_DATA_EXPLORER_LAYOUT_PREFS,
      NormalizeDataExplorerLayoutPrefs
    );
    const updated: DataExplorerLayoutPrefsV1 = {
      ...current,
      version: 1,
      navWidth: this.State.navigationPanelWidth,
      navCollapsed: this.State.navigationPanelCollapsed,
      detailWidth: this.State.detailPanelWidth,
    };
    WriteUserJsonSettingDebounced(DATA_EXPLORER_LAYOUT_PREFS_KEY, updated);
  }

  public OnOpenForeignKeyRecord(event: { entityName: string; recordId: string }): void {
    const entityInfo = this.metadata.Entities.find(e => e.Name === event.entityName);
    this.OpenEntityRecord.emit({
      EntityName: event.entityName,
      RecordPKey: CompositeKey.FromURLSegment(entityInfo, event.recordId),
    });
  }

  // ========================================
  // NAVIGATION PANEL
  // ========================================

  /** Handle opening a record from navigation panel (recent/favorites) */
  public OnOpenRecordFromNav(event: OpenRecordEvent): void {
    this.CloseMobileNav();
    this.OpenEntityRecord.emit({
      EntityName: event.entityName,
      RecordPKey: event.CompositeKey
    });
  }

  /** Handle selecting a record from navigation panel (recent/favorites). */
  public OnSelectRecordFromNav(event: SelectRecordEvent): void {
    const entity = this.Entities.find(e => e.Name === event.entityName);
    if (entity) {
      this.pendingRecordSelection = event.recordId;
      this.OnEntitySelected(entity);
    }
  }

  /** Toggle navigation panel */
  public ToggleNavigationPanel(): void {
    if (this.IsMobileViewport) {
      this.MobileNavOpen = !this.MobileNavOpen;
      this.cdr.markForCheck();
      return;
    }
    this.StateService.toggleNavigationPanel();
    this.persistLayoutPrefs();
  }

  /** Handle expand and focus from collapsed nav icon click */
  public OnExpandAndFocus(section: 'favorites' | 'recent' | 'entities'): void {
    this.StateService.expandAndFocusSection(section);
  }

  // ========================================
  // DEEP LINK & URL SYNCHRONIZATION
  // ========================================

  private async applyDeepLink(deepLink: DataExplorerDeepLink): Promise<void> {
    await ApplyDeepLinkToDashboard(this.getUrlStateHost(), deepLink);
  }

  private urlApplyGeneration = 0;
  private pendingRecordSelection: string | null = null;
  private deletedRecordKeys = new Set<string>();
  private gridRefreshOnDelete$ = new Subject<void>();

  /** Handle breadcrumb click - navigate to that level */
  public OnBreadcrumbClick(breadcrumb: BreadcrumbItem, index: number): void {
    if (index === this.Breadcrumbs.length - 1) {
      return;
    }

    this.StateService.navigateToBreadcrumb(breadcrumb);

    if (breadcrumb.type === 'application') {
      this.SelectedEntity = null;
      this.SelectedRecord = null;
      this.DetailPanelEntity = null;
    }
  }

  // ========================================
  // HELPERS
  // ========================================

  private _allowedEntityNamesCache: Set<string> | null = null;
  private _allowedEntityNamesFilterSource: DataExplorerFilter | null = null;
  private _allowedEntityNamesEntitiesSource: EntityInfo[] | null = null;
  private _allowedEntityNamesEntitiesLen = -1;

  /**
   * Get the set of allowed entity names for filtering favorites/recents.
   * Returns null if no filter is active (all entities allowed).
   */
  public get AllowedEntityNames(): Set<string> | null {
    if (!this.EntityFilter) {
      return null;
    }
    if (
      this._allowedEntityNamesFilterSource !== this.EntityFilter ||
      this._allowedEntityNamesEntitiesSource !== this.Entities ||
      this._allowedEntityNamesEntitiesLen !== this.Entities.length ||
      this._allowedEntityNamesCache === null
    ) {
      this._allowedEntityNamesFilterSource = this.EntityFilter;
      this._allowedEntityNamesEntitiesSource = this.Entities;
      this._allowedEntityNamesEntitiesLen = this.Entities.length;
      this._allowedEntityNamesCache = new Set(this.Entities.map(e => e.Name));
    }
    return this._allowedEntityNamesCache;
  }

  private getRecordDisplayName(record: Record<string, unknown>, entityInfo?: EntityInfo): string {
    return ResolveRecordDisplayName(record, entityInfo || this.SelectedEntity);
  }

  public GetEntityIcon(entity: EntityInfo): string {
    return FormatEntityIconClass(entity.Icon);
  }

  private buildDeepLinkFromParams(params: Record<string, string>): DataExplorerDeepLink | null {
    return BuildDeepLinkFromQueryParams(params);
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    void this.applyParams(params);
  }

  /** Public entry point for the resource wrapper to forward query param changes. */
  public HandleQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    void this.applyParams(params);
  }

  private async applyParams(params: Record<string, string>): Promise<void> {
    const deepLink = this.buildDeepLinkFromParams(params);
    if (deepLink) {
      await this.applyUrlState(deepLink);
    } else {
      this.urlApplyGeneration++;
      this.SelectedEntity = null;
      this.SelectedViewEntity = null;
      this.SelectedRecord = null;
      this.DetailPanelEntity = null;
      this.StateService.selectEntity(null);
      this.StateService.closeDetailPanel();
      this.cdr.detectChanges();
    }
  }

  private pushCurrentStateToUrl(): void {
    const queryParams = BuildQueryParamsFromExplorerState({
      selectedEntityName: this.State.selectedEntityName,
      selectedViewId: this.State.selectedViewId,
      selectedRecordId: this.State.selectedRecordId || this.pendingRecordSelection,
      selectedAlternateBaseView: this.SelectedAlternateBaseView,
    });
    this.UpdateQueryParams(queryParams);
  }

  private async applyUrlState(urlState: DataExplorerDeepLink): Promise<void> {
    await ApplyUrlStateToDashboard(this.getUrlStateHost(), urlState);
  }

  private getUrlStateHost(): DataExplorerUrlStateHost {
    const self = this;
    return {
      get Entities() { return self.Entities; },
      get State() { return self.State; },
      StateService: self.StateService,
      get Provider() { return self.ProviderToUse; },
      get SelectedEntity() { return self.SelectedEntity; },
      set SelectedEntity(value) { self.SelectedEntity = value; },
      get SelectedRecord() { return self.SelectedRecord; },
      set SelectedRecord(value) { self.SelectedRecord = value; },
      get DetailPanelEntity() { return self.DetailPanelEntity; },
      set DetailPanelEntity(value) { self.DetailPanelEntity = value; },
      get SelectedViewEntity() { return self.SelectedViewEntity; },
      set SelectedViewEntity(value) { self.SelectedViewEntity = value; },
      get SelectedAlternateBaseView() { return self.SelectedAlternateBaseView; },
      set SelectedAlternateBaseView(value) { self.SelectedAlternateBaseView = value; },
      get LiveFilterText() { return self.LiveFilterText; },
      set LiveFilterText(value) { self.LiveFilterText = value; },
      get DebouncedFilterText() { return self.DebouncedFilterText; },
      set DebouncedFilterText(value) { self.DebouncedFilterText = value; },
      get LoadedRecords() { return self.loadedRecords; },
      get PendingRecordSelection() { return self.pendingRecordSelection; },
      set PendingRecordSelection(value) { self.pendingRecordSelection = value; },
      get UrlApplyGeneration() { return self.urlApplyGeneration; },
      NextUrlApplyGeneration: () => ++self.urlApplyGeneration,
      ResetRecordCounts: () => self.resetRecordCounts(),
      WasDeletedInSession: (entity, key) => self.wasDeletedInSession(entity, key),
      PushCurrentStateToUrl: () => self.pushCurrentStateToUrl(),
      DetectChanges: () => self.cdr.detectChanges(),
    };
  }

  private emitDisplayName(): void {
    if (this.State.selectedEntityName) {
      const displayName = this.SelectedEntity?.DisplayNameOrName || this.GetEntityDisplayName(this.State.selectedEntityName);
      this.DisplayNameChanged.emit(displayName);
    } else {
      this.DisplayNameChanged.emit('Data');
    }
  }

  /** Get user-friendly display name for an entity. */
  public GetEntityDisplayName(entityName?: string): string {
    if (!entityName) return '';
    const entity = this.metadata.Entities.find(e => e.Name.toLowerCase() === entityName.toLowerCase());
    return entity?.DisplayNameOrName || entityName;
  }

  // ========================================
  // HOME SCREEN ACTIONS
  // ========================================

  /** Toggle entity favorite status */
  public async ToggleEntityFavorite(entity: EntityInfo, event: Event): Promise<void> {
    event.stopPropagation();
    if (this.StateService.isEntityFavorited(entity.ID)) {
      await this.StateService.removeEntityFromFavorites(entity.ID);
    } else {
      await this.StateService.addEntityToFavorites(entity.Name, entity.ID);
    }
    this.ngZone.run(() => this.cdr.detectChanges());
  }

  /** Check if entity is favorited */
  public IsEntityFavorited(entity: EntityInfo): boolean {
    return this.StateService.isEntityFavorited(entity.ID);
  }

  /** Toggle show all entities vs common entities */
  public ToggleShowAllEntities(): void {
    this.StateService.toggleShowAllEntities();
  }

  /** Toggle an application group's expanded/collapsed state */
  public ToggleAppGroup(groupId: string): void {
    this.StateService.toggleAppGroupExpanded(groupId);
    const group = this.AppEntityGroups.find(g => UUIDsEqual(g.applicationId, groupId));
    if (group) {
      group.isExpanded = !group.isExpanded;
    }
    this.cdr.detectChanges();
  }

  /** Set the home view mode (all vs favorites) */
  public SetHomeViewMode(mode: 'all' | 'favorites'): void {
    this.StateService.setHomeViewMode(mode);
  }

  /** Toggle the quick access (right) panel */
  public ToggleQuickAccessPanel(): void {
    this.StateService.toggleQuickAccessPanel();
  }

  /** Toggle a section in the quick access panel */
  public ToggleQuickAccessSection(sectionId: string): void {
    this.StateService.toggleQuickAccessSection(sectionId);
  }

  private buildAppEntityGroups(): void {
    if (this.EntityFilter?.applicationId) {
      this.AppEntityGroups = [];
      return;
    }
    this.AppEntityGroups = BuildAppEntityGroupsFromApplications(
      this.metadata.Applications,
      this.Entities,
      this.State.expandedAppGroups
    );
  }

  /** Navigate to a recently accessed record */
  public OnRecentRecordClick(record: RecentRecordAccess): void {
    const entity = this.Entities.find(e => UUIDsEqual(e.ID, record.entityId));
    if (entity) {
      this.pendingRecordSelection = record.recordId;
      this.OnEntitySelected(entity);
    }
  }

  /** Navigate to a favorited record */
  public OnFavoriteRecordClick(record: FavoriteRecord): void {
    const entity = this.Entities.find(e => UUIDsEqual(e.ID, record.entityId));
    if (entity) {
      this.pendingRecordSelection = record.recordId;
      this.OnEntitySelected(entity);
    }
  }

  /** Resolve the icon class for an entity ID */
  public GetEntityIconById(entityId: string): string {
    const entity = this.metadata.Entities.find(e => UUIDsEqual(e.ID, entityId));
    return entity ? this.GetEntityIcon(entity) : 'fa-solid fa-table';
  }

  private refreshRecentRecordTimes(): boolean {
    let changed = false;
    for (const record of this.RecentRecords) {
      const next = FormatRelativeTimeLabel(record.latestAt);
      if (record.relativeTime !== next) {
        record.relativeTime = next;
        changed = true;
      }
    }
    return changed;
  }

  /** True when no entity is currently selected (home entity browser). */
  get IsAtHomeLevel(): boolean {
    return !this.SelectedEntity;
  }

  // ========================================
  // COMMAND STUDIO HOME & RAIL ACTIONS
  // ========================================

  /** Loads accessible saved views and optional categories to populate Command Studio Home & Left Rail. */
  private async loadAccessibleSavedViews(forceRefresh = false): Promise<void> {
    this.savedViewsLoading = true;
    if (forceRefresh) this.publishAgentContext();
    try {
      await Promise.all([
        UserViewEngine.Instance.Config(forceRefresh, this.metadata.CurrentUser, this.ProviderToUse),
        this.configureViewTypeEngineSafely(forceRefresh),
      ]);
      if (this.viewCategories.length === 0 || forceRefresh) await this.loadViewCategories();
      if (this.isDestroyed) return;
      this.savedViewsLoading = false;
      this.rebuildAccessibleSavedViewModels();
    } catch {
      if (this.isDestroyed) return;
      // Fail closed rather than publishing stale views after a permission or load failure.
      this.savedViewsLoading = false;
      this.AccessibleSavedViews = [];
      this.EntityViewCounts = new UUIDMap<number>();
      this.publishAgentContext();
      this.cdr.detectChanges();
    }
  }

  private async loadViewCategories(): Promise<void> {
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const result = await rv.RunView<MJUserViewCategoryEntity>({
        EntityName: 'MJ: User View Categories',
        OrderBy: 'Name ASC',
        ResultType: 'entity_object',
      });
      if (!this.isDestroyed && result.Success && result.Results) this.viewCategories = result.Results;
    } catch {
      // Category labels are optional. The permission-filtered views remain usable without them.
    }
  }

  private async configureViewTypeEngineSafely(forceRefresh: boolean): Promise<void> {
    try {
      await ViewTypeEngine.Instance.Config(forceRefresh, this.metadata.CurrentUser, this.ProviderToUse);
    } catch {
      // Optional when ViewTypeEngine metadata is unavailable (e.g., offline unit tests)
    }
  }

  private rebuildAccessibleSavedViewModels(): void {
    const allowedEntityIds = this.EntityFilter ? new UUIDSet(this.Entities.map(e => e.ID)) : null;
    const allViews = UserViewEngine.Instance.AllViews ?? [];
    const viewTypes = this.readViewTypesSafely();
    this.AccessibleSavedViews = BuildSavedViewCardModels({
      Views: allViews,
      Entities: this.Entities,
      Categories: this.viewCategories,
      CurrentUserId: this.metadata.CurrentUser?.ID ?? null,
      PinnedViewIds: this.pinnedViewIds,
      ViewTypeNamesById: BuildViewTypeNameLookup(viewTypes),
      ViewTypes: viewTypes,
      AllowedEntityIds: allowedEntityIds,
    });
    this.EntityViewCounts = CountSavedViewsByEntity(this.AccessibleSavedViews);
    if (!this.isDestroyed) {
      this.publishAgentContext();
      this.cdr.detectChanges();
    }
  }

  private readViewTypesSafely(): ReadonlyArray<SavedViewTypeDescriptor> {
    try {
      return ViewTypeEngine.Instance.ViewTypes ?? [];
    } catch {
      return [];
    }
  }

  /**
   * Returns a sanitized, memoized `SafeHtml` schematic preview SVG for a Saved View card.
   * Defense-in-depth re-sanitizes via `SanitizePreviewSvg` and caches by sanitized string so
   * Angular change detection never reallocates `SafeHtml` objects every cycle.
   */
  public GetTrustedPreviewSvg(card: SavedViewCardModel): SafeHtml {
    const safeSvg = SanitizePreviewSvg(card.PreviewSvg) || FALLBACK_VIEW_TYPE_PREVIEW_SVG;
    let cached = this.trustedPreviewSvgCache.get(safeSvg);
    if (cached === undefined) {
      cached = this.sanitizer ? this.sanitizer.bypassSecurityTrustHtml(safeSvg) : (safeSvg as SafeHtml);
      this.trustedPreviewSvgCache.set(safeSvg, cached);
    }
    return cached;
  }

  /** Returns to Command Studio Overview Home from the left rail or breadcrumbs. */
  public OnOverviewSelected(): void {
    this.CloseMobileNav();
    this.HomeViewsScope = 'all';
    this.HomeViewsExpanded = false;
    const alreadyHome = this.IsAtHomeLevel;
    this.goToEntityBrowser();
    if (alreadyHome) this.republishActiveSurface();
  }

  /** Opens a saved view card or pinned rail view straight into `<mj-view-workspace>`. */
  public OnSavedViewCardSelected(card: SavedViewCardModel): void {
    this.CloseMobileNav();
    const entity = IndexByUUID(this.Entities).Get(card.EntityID);
    if (!entity) {
      return;
    }
    this.urlApplyGeneration++;
    this.resetRecordCounts();
    this.SelectedAlternateBaseView = null;
    this.SelectedViewEntity = card.View;
    this.SelectedEntity = entity;
    this.reconcileViewModeForEntity(entity);
    const smartPrompt = card.HasSmartFilter && card.SmartFilterPrompt ? card.SmartFilterPrompt : '';
    if (typeof this.StateService.SelectEntityAndView === 'function') {
      this.StateService.SelectEntityAndView(entity.Name, card.ID, smartPrompt);
    } else {
      this.StateService.selectEntity(entity.Name);
      this.StateService.selectView(card.ID);
      this.StateService.setSmartFilterPrompt(smartPrompt);
    }
    this.StateService.trackEntityAccess(entity.Name, entity.ID);
    this.cdr.detectChanges();
  }

  /** Toggles whether a saved view is pinned to the Command Studio rail & Home spotlight (persisted via `UserInfoEngine`). */
  public async OnToggleSavedViewPin(card: SavedViewCardModel, event: Event): Promise<void> {
    event.stopPropagation();
    if (this.pinnedViewIds.Has(card.ID)) {
      this.pinnedViewIds.Delete(card.ID);
    } else {
      this.pinnedViewIds.Add(card.ID);
    }
    this.rebuildAccessibleSavedViewModels();
    await SavePinnedViewIdsToUserSettings(this.pinnedViewIds);
  }

  /**
   * Synchronizes the persistent left rail's Pinned Views list and badge count immediately when the
   * user toggles the favorite star button inside `<mj-view-workspace>`.
   */
  public OnWorkspaceViewFavoriteToggled(event: WorkspaceFavoriteViewToggledEvent): void {
    this.pinnedViewIds = ReadPinnedViewIdsFromUserSettings();
    this.rebuildAccessibleSavedViewModels();
    if (event.IsFavorited && !this.AccessibleSavedViews.some(v => UUIDsEqual(v.ID, event.ViewID))) {
      void this.loadAccessibleSavedViews(true);
    }
  }

  /** Switches the scope filter on the Command Studio Home saved views section. */
  public SetHomeViewsScope(scope: SavedViewScope): void {
    this.HomeViewsScope = scope;
    this.HomeViewsExpanded = false;
    this.publishAgentContext();
    this.cdr.detectChanges();
  }

  /** Updates the inline search query for Command Studio Home saved views. */
  public OnHomeViewsSearchChanged(value: string): void {
    this.HomeViewsSearchText = value ?? '';
    this.publishAgentContext();
    this.cdr.detectChanges();
  }

  /** Clears the inline search query for Command Studio Home saved views. */
  public ClearHomeViewsSearch(): void {
    this.HomeViewsSearchText = '';
    this.publishAgentContext();
    this.cdr.detectChanges();
  }

  /** Expands or collapses Command Studio Home saved views beyond the initial 8-card fold. */
  public ToggleHomeViewsExpanded(): void {
    this.HomeViewsExpanded = !this.HomeViewsExpanded;
    this.publishAgentContext();
    this.cdr.detectChanges();
  }

  /** Switches the active tab in the Command Studio Home lower Workbench Activity card. */
  public SetHomeWorkbenchTab(tab: WorkbenchTabKey): void {
    this.HomeWorkbenchTab = tab;
    this.publishAgentContext();
    this.cdr.detectChanges();
  }

  /**
   * Implements the WAI-ARIA Tabs keyboard pattern (Left/Right/Home/End) for the
   * Command Studio Home Workbench Activity tablist, moving both selection and focus.
   * Modified keys are left alone so shortcuts such as Cmd+Left (history back) keep working.
   */
  public OnWorkbenchTabKeydown(event: KeyboardEvent, currentTab: WorkbenchTabKey): void {
    if (event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    const currentIndex = WORKBENCH_TABS.indexOf(currentTab);
    let nextIndex = -1;
    switch (event.key) {
      case 'ArrowRight':
        nextIndex = (currentIndex + 1) % WORKBENCH_TABS.length;
        break;
      case 'ArrowLeft':
        nextIndex = (currentIndex - 1 + WORKBENCH_TABS.length) % WORKBENCH_TABS.length;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = WORKBENCH_TABS.length - 1;
        break;
      default:
        return;
    }

    event.preventDefault();
    const nextTab = WORKBENCH_TABS[nextIndex];
    this.SetHomeWorkbenchTab(nextTab);
    const nextButton = this.hostElement?.nativeElement.querySelector<HTMLButtonElement>(
      `#${this.WorkbenchIdPrefix}-tab-${nextTab}`
    );
    nextButton?.focus();
  }

  /** Persists left-rail grouping mode (`apps` | `favs` | `flat`) via `UserInfoEngine`. */
  public OnRailModeChanged(mode: ExplorerRailMode): void {
    this.RailMode = mode;
    void SaveExplorerRailModeToUserSettings(mode);
    this.cdr.detectChanges();
  }

  /**
   * Opens the Saved Views library scoped to `all` | `mine` | `shared` | `favorites`.
   * If the host application defines a dedicated `Views` nav tab, navigates there; otherwise
   * returns to the Command Studio Overview in-place, activates the requested scope filter,
   * expands all matching views, and scrolls the Saved Views section into view.
   */
  public async OpenViewsLibrary(scope?: SavedViewScope): Promise<void> {
    this.CloseMobileNav();
    const app = this.findDataExplorerApp();
    if (app && (await this.appHasViewsNavItem(app))) {
      const queryParams = scope && scope !== 'all' ? { scope } : undefined;
      await this.navigationService.SwitchToApp(app.ID, 'Views', queryParams);
      return;
    }

    const targetScope: SavedViewScope = scope ?? 'all';
    if (!this.IsAtHomeLevel) {
      this.goToEntityBrowser();
    }
    this.HomeViewsScope = targetScope;
    this.HomeViewsSearchText = '';
    this.HomeViewsExpanded = true;
    this.publishAgentContext();
    this.cdr.detectChanges();

    const scrollToSavedViews = (): void => {
      if (this.isDestroyed) {
        return;
      }
      const section = this.SavedViewsSectionRef?.nativeElement;
      if (section && typeof section.scrollIntoView === 'function') {
        section.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(scrollToSavedViews);
    } else {
      scrollToSavedViews();
    }
  }

  private async appHasViewsNavItem(app: { GetNavItems?: () => Promise<Array<{ Label?: string; Route?: string }>> | Array<{ Label?: string; Route?: string }> }): Promise<boolean> {
    if (typeof app.GetNavItems !== 'function') {
      return false;
    }
    try {
      const items = await app.GetNavItems();
      return Array.isArray(items) && items.some((item) => {
        const label = item?.Label?.trim().toLowerCase();
        const route = item?.Route?.trim().toLowerCase();
        return label === 'views' || route === 'views';
      });
    } catch {
      return false;
    }
  }

  /** Navigates to the Data Explorer `Queries` tab. */
  public async OpenQueriesTab(): Promise<void> {
    const app = this.findDataExplorerApp();
    if (!app) {
      return;
    }
    await this.navigationService.SwitchToApp(app.ID, 'Queries');
  }

  private findDataExplorerApp() {
    const apps = typeof this.appManager.GetAllApps === 'function' ? this.appManager.GetAllApps() : [];
    return (
      apps.find(a => a.Name === 'Data Explorer') ??
      (typeof this.appManager.GetActiveApp === 'function' ? this.appManager.GetActiveApp() : null) ??
      null
    );
  }

  /** Opens a drill-down target View or Query in a full Explorer tab. */
  public OnDrilldownNavigateRequested(event: DrilldownNavigateRequest): void {
    this.navigationService.OpenDrilldownTarget(event);
  }

  /** Handles related-record navigation from a plug-in renderer by opening the target record tab. */
  public OnOpenRelatedRecordRequested(nav: ViewRelatedRecordNavigation): void {
    if (nav?.entityName && nav.recordKey != null) {
      const entityInfo = this.metadata.Entities.find(e => e.Name === nav.entityName);
      this.OpenEntityRecord.emit({
        EntityName: nav.entityName,
        RecordPKey: CompositeKey.FromURLSegment(entityInfo, String(nav.recordKey)),
      });
    }
  }
}
