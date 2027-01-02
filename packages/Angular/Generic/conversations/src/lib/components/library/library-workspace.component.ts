import {
  AfterViewInit,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  DoCheck,
  ElementRef,
  EventEmitter,
  HostListener,
  Input,
  OnDestroy,
  OnInit,
  Output,
  QueryList,
  ViewChild,
  ViewChildren,
  inject,
} from '@angular/core';
import { Subject, Subscription } from 'rxjs';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { CompositeKey, LogError, RunView, RunViewParams, UserInfo } from '@memberjunction/core';
import {
  ArtifactMetadataEngine,
  ArtifactPermissionEngine,
  CONVERSATIONS_RESOURCE_TYPE_ID,
  FileStorageEngineBase,
  GetPosterFileIdFromConfig,
  MJArtifactEntity,
  MJArtifactPermissionEntity,
  MJArtifactTypeEntity,
  MJArtifactVersionEntity,
  MJCollectionArtifactEntity,
  MJCollectionEntity,
  MJCollectionPermissionEntity,
  MJConversationEntity,
  MJEnvironmentEntityExtended,
  MJProjectEntity,
  MJResourcePermissionEntity,
  ParseArtifactVersionConfiguration,
  ProjectHubEngine,
  ProjectRecordLinkSummary,
  PROJECTS_RESOURCE_TYPE_ID,
  ResolveArtifactTypeThumbnailPolicy,
  UserInfoEngine,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
  BuildProjectBreadcrumbs,
  FilterProjects,
  PROJECT_COLOR_PALETTE,
  ProjectDirectoryScope,
  ProjectSummaryModel,
  ResolveProjectColor,
  ResolveProjectIcon,
} from '@memberjunction/projects-core';
import { GraphQLDataProvider, GraphQLFileStorageClient } from '@memberjunction/graphql-dataprovider';
import {
  ArtifactIconService,
  ArtifactViewerPanelComponent,
  type ArtifactNavigationAnchor,
  type ArtifactVersionSavedEvent,
  type NavigationRequest,
} from '@memberjunction/ng-artifacts';
import { MintMediaAccessUrl } from '@memberjunction/ng-media-player';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
  FilterFieldConfig,
  MJConfirmService,
  MJFilterPanelComponent,
  TabConfig,
  ViewToggleOption,
} from '@memberjunction/ng-ui-components';
import { CollectionPermission } from '../../services/collection-permission.service';
import {
  CreatedLibraryArtifactResult,
  LibraryCreationService,
  LibraryStarterKind,
  LossyConversionConfirmationError,
  RemoteDriveConflictError,
  SynthesizeArtifactFromSourcesResult,
  type LibraryConversionDiagnostic,
} from '../../services/library-creation.service';

/** Viewer navigation anchor forwarded from Library deep links (`?pageId=...&elementId=...`). */
export type LibraryViewerNavigationAnchor = ArtifactNavigationAnchor & {
  PageID?: string;
};
import { LibraryCreateDialogTab } from './library-create-dialog.component';
import {
  LibraryBreadcrumbSegment,
  LibraryCategoryFilter,
  LibraryCollectionNode,
  LibraryDriveSummary,
  LibraryHostNavigationEvent,
  LibraryHubTab,
  LibraryItemSummary,
  LibraryListStyle,
  LibraryNavigatorSection,
  LibraryOwnershipFilter,
  LibrarySharedEntry,
  LibrarySharedPermissionLevel,
  LibrarySurfaceMode,
  LibraryUnifiedLayout,
  LibraryUnifiedScope,
  LibraryWorkspaceState,
} from './library.models';
import {
  DEFAULT_LIBRARY_PAGE_SIZE,
  MAX_COLLECTION_ANCESTRY_DEPTH,
  VersionSummaryRow,
  ArtifactPermissionSummaryRow,
  EnvironmentScopedArtifactIdRow,
  ScopedWorkspaceRecords,
  VERSION_SUMMARY_FIELDS,
  ARTIFACT_PERMISSION_SUMMARY_FIELDS,
  AssertRunViewsSucceeded,
  LoadLibraryFirstPage,
  LoadArtifactVersionConfigurations,
  BuildScopedArtifactVersionQueries,
  ChunkIds,
  UniqueIds,
  DedupeEntitiesById,
  SqlUuidInList,
} from './library-workspace-data';
import { LibraryPrefetchService } from './library-prefetch.service';

interface ConversationShareSummaryRow {
  ID: string;
  ResourceRecordID: string;
  Type: MJResourcePermissionEntity['Type'];
  RoleID: string | null;
  UserID: string | null;
  PermissionLevel: MJResourcePermissionEntity['PermissionLevel'];
  SharedByUserID: string | null;
  SharedByUser: string | null;
  User: string | null;
  Role: string | null;
  __mj_CreatedAt: Date | string;
}

interface SharedConversationRow {
  ID: string;
  Name: string | null;
  Description: string | null;
  UserID: string | null;
  User: string | null;
  ParentID: string | null;
  __mj_UpdatedAt: Date | string;
}

type CollectionGrants = Pick<MJCollectionPermissionEntity, 'CanRead' | 'CanEdit' | 'CanShare' | 'CanDelete'>;

const PERMISSION_PAGE_BATCH_SIZE = 4;

const SETTING_SURFACE_MODE = 'Library.SurfaceMode';
const SETTING_LIST_STYLE = 'Library.ListStyle';
const SETTING_STARRED_IDS = 'Library.StarredArtifactIDs';
const SETTING_LEFT_RAIL_COLLAPSED = 'MJ.Library.LeftRailCollapsed';
const SETTING_ITEM_VIEW_MODE = 'MJ.Library.ItemViewMode';
const SETTING_SHOW_CARD_THUMBNAILS = 'Library/ShowCardThumbnails';
const SETTING_PINNED_PROJECT_IDS = 'Library.PinnedProjectIDs';

export interface LibraryExternalRouteParams {
  mode?: string | null;
  tab?: string | null;
  section?: string | null;
  scope?: string | null;
  projectId?: string | null;
  collectionId?: string | null;
  driveId?: string | null;
  folder?: string | null;
  artifactId?: string | null;
  version?: string | number | null;
  canvas?: string | boolean | null;
  pageId?: string | null;
  elementId?: string | null;
  q?: string | null;
}

@Component({
  standalone: false,
  selector: 'mj-library-workspace',
  templateUrl: './library-workspace.component.html',
  styleUrls: ['./library-workspace.component.css'],
})
export class LibraryWorkspaceComponent extends BaseAngularComponent implements OnInit, AfterViewInit, DoCheck, OnDestroy {
  @Input() CurrentUser!: UserInfo;
  @Input() EnvironmentId: string = MJEnvironmentEntityExtended.DefaultEnvironmentID;
  @Input() InitialMode: LibrarySurfaceMode | null = null;
  @Input() InitialHubTab: LibraryHubTab | null = null;
  @Input() InitialSection: LibraryNavigatorSection | null = null;
  @Input() InitialDriveMode = false;
  @Input() StorageClientOverride: GraphQLFileStorageClient | null = null;

  @Output() StateChange = new EventEmitter<LibraryWorkspaceState>();
  @Output() HostNavigate = new EventEmitter<LibraryHostNavigationEvent>();
  @Output() LoadComplete = new EventEmitter<void>();

  // Responsive viewport & slide-over drawer state
  public static readonly DRAWER_BREAKPOINT_PX = 960; // Viewport width at or below which the left navigation rail collapses into a slide-over drawer
  public static readonly COMPACT_BREAKPOINT_PX = 640; // Mobile viewport width for compact single-column and stacked layouts
  public IsDrawerViewport = false;
  public IsCompactViewport = false;
  public MobileNavOpen = false;
  public SplitMobileShowList = false;

  // Surface state
  public SurfaceMode: LibrarySurfaceMode = 'hub';
  public HubTab: LibraryHubTab = 'overview';
  public NavigatorSection: LibraryNavigatorSection = 'all';
  public ListStyle: LibraryListStyle = 'cards';
  public LeftRailCollapsed = false;
  public PreferredItemViewMode: 'split' | 'full' = 'split';
  public ShowCardThumbnails = true;

  // Selection & Studio state
  public SelectedCollectionId: string | null = null;
  public SelectedDriveId: string | null = null;
  public DriveFolderPrefix = '';
  public ActiveArtifactId: string | null = null;
  public ActiveVersionNumber: number | undefined = undefined;
  public ActivePageId: string | null = null;
  public ActiveElementId: string | null = null;
  public IsFullCanvasOpen = false;
  public FullCanvasOriginMode: LibrarySurfaceMode = 'hub';

  // Search & Filter state
  public SearchQuery = '';
  public CategoryFilter: LibraryCategoryFilter = 'all';
  public OwnershipFilter: LibraryOwnershipFilter = 'all';
  public FilterPanelValues: MJFilterPanelComponent['Values'] = {
    category: 'all',
    ownership: 'all',
  };

  // Data state
  @Input() public ArtifactPageSize = DEFAULT_LIBRARY_PAGE_SIZE;
  public IsLoading = true;
  public IsLoadingMore = false;
  public IsStreamingSharedPermissions = false;
  public LoadError: string | null = null;
  public LoadMoreError: string | null = null;
  public LoadedArtifactCount = 0;
  public TotalArtifactCount = 0;
  public AllItems: LibraryItemSummary[] = [];
  public SharedWithMeEntries: LibrarySharedEntry[] = [];
  public SharedByMeEntries: LibrarySharedEntry[] = [];
  public CollectionTree: LibraryCollectionNode[] = [];
  public FlatCollections: LibraryCollectionNode[] = [];
  public ConnectedDrives: LibraryDriveSummary[] = [];
  public ExpandedCollectionIds = new Set<string>();
  public StarredArtifactIds = new Set<string>();

  // Drag & Drop state
  public DraggingItemId: string | null = null;
  public DragOverCollectionId: string | null = null;

  // Modal state
  public IsCreateDialogOpen = false;
  public CreateDialogTab: LibraryCreateDialogTab = 'blank';
  public CreateDialogStarter: LibraryStarterKind = 'document';
  public DefaultSynthesisArtifactIds: string[] = [];

  public IsExportDriveDialogOpen = false;
  public ExportingItem: LibraryItemSummary | null = null;
  public ExportingVersionNumber: number | null = null;

  public IsCollectionFormOpen = false;
  public EditingCollectionEntity: MJCollectionEntity | undefined = undefined;
  public ParentCollectionForNew: MJCollectionEntity | undefined = undefined;

  public IsCollectionShareOpen = false;
  public SharingCollectionEntity: MJCollectionEntity | null = null;
  public SharingCollectionPerm: CollectionPermission | null = null;

  public IsArtifactShareOpen = false;
  public SharingArtifactEntity: MJArtifactEntity | null = null;

  public IsSaveToCollectionOpen = false;
  public SaveToCollectionArtifact: LibraryItemSummary | null = null;
  public SaveToCollectionExcludedIds: string[] = [];

  // Cross-App Projects state (Library left rail, directory, inline hub & artifact linking)
  public ProjectsScope: 'projects-all' | 'projects-mine' | 'projects-shared' | 'projects-archived' | 'project' | null = null;
  public SelectedProjectId: string | null = null;
  public AllProjects: MJProjectEntity[] = [];
  public ProjectSummaries: ProjectSummaryModel[] = [];
  public PinnedProjectIds = new UUIDSet();
  public ProjectFilterText = '';
  public IsLoadingProjects = false;
  public ProjectsByArtifactId = new UUIDMap<ProjectRecordLinkSummary[]>();

  // Create New Project dialog
  public ShowNewProjectDialog = false;
  public NewProjectName = '';
  public NewProjectDescription = '';
  public NewProjectInstructions = '';
  public NewProjectColor = PROJECT_COLOR_PALETTE[0].Hex;
  public IsCreatingProject = false;
  public readonly ProjectColorPalette = PROJECT_COLOR_PALETTE;

  // Link Artifact to Project dialog
  public ShowLinkArtifactToProject = false;
  public LinkingArtifactItem: LibraryItemSummary | null = null;

  public readonly RefreshViewerSubject = new Subject<{ artifactId: string; versionNumber: number }>();

  @ViewChild('fullCanvasViewerPanel') public FullCanvasViewerPanel?: ArtifactViewerPanelComponent;
  @ViewChild('splitViewerPanel') public SplitViewerPanel?: ArtifactViewerPanelComponent;
  @ViewChild('mobileRailTrigger') private mobileRailTrigger?: ElementRef<HTMLButtonElement>;
  @ViewChild('mobileDrawerCloseBtn') private mobileDrawerCloseBtn?: ElementRef<HTMLButtonElement>;
  @ViewChild('navRailEl') private navRailEl?: ElementRef<HTMLElement>;
  @ViewChildren('libraryItemCard') private cardElements?: QueryList<ElementRef<HTMLElement>>;

  // Frozen-only External Guest Share Link state (§6.3)
  public IsDriveSyncing = false;

  public readonly SurfaceToggleOptions: ViewToggleOption[] = [
    { key: 'hub', icon: 'fa-solid fa-compass', label: 'Hub', title: 'Hub Landing View' },
    { key: 'navigator', icon: 'fa-solid fa-table-columns', label: 'Navigator', title: 'Power Navigator Split View' },
  ];

  public readonly ListStyleOptions: ViewToggleOption[] = [
    { key: 'cards', icon: 'fa-solid fa-grip', title: 'Card Grid View' },
    { key: 'list', icon: 'fa-solid fa-list', title: 'Compact Table View' },
  ];

  public readonly FilterFields: FilterFieldConfig[] = [
    {
      key: 'category',
      type: 'chips',
      label: 'Content Type',
      icon: 'fa-solid fa-shapes',
      chipOptions: [
        { text: 'All', value: 'all' },
        { text: 'Documents', value: 'documents', icon: 'fa-solid fa-file-lines' },
        { text: 'Spreadsheets', value: 'spreadsheets', icon: 'fa-solid fa-table-cells' },
        { text: 'Presentations', value: 'presentations', icon: 'fa-solid fa-person-chalkboard' },
        { text: 'Diagrams', value: 'diagrams', icon: 'fa-solid fa-shapes' },
        { text: 'Interactive', value: 'interactive', icon: 'fa-solid fa-bolt' },
        { text: 'Queries', value: 'queries', icon: 'fa-solid fa-database' },
        { text: 'Files & Media', value: 'files', icon: 'fa-solid fa-file' },
      ],
    },
    {
      key: 'ownership',
      type: 'chips',
      label: 'Scope',
      icon: 'fa-solid fa-user-check',
      chipOptions: [
        { text: 'Everything', value: 'all' },
        { text: 'Owned by Me', value: 'owned' },
        { text: 'Shared with Me', value: 'shared' },
        { text: 'Starred', value: 'starred', icon: 'fa-solid fa-star' },
      ],
    },
  ];

  private collectionPermByColId = new Map<string, CollectionPermission>();
  private collectionLinksByCollectionAndVersion = new Map<string, string>();
  private collectionLinksByCollectionAndArtifact = new Map<string, string[]>();
  private engineReadableArtifactIds = new Set<string>();
  private offPageActiveItem: LibraryItemSummary | null = null;
  private offPageArtifactRequestSeq = 0;
  private pendingExternalParams: LibraryExternalRouteParams | null = null;
  private preferredSurfaceMode: LibrarySurfaceMode = 'hub';
  private ownedArtifactOffset = 0;
  private directSharedArtifactOffset = 0;
  private allDirectSharedArtIds: string[] = [];
  private cachedWorkspaceRecords: ScopedWorkspaceRecords | null = null;
  private reloadGeneration = 0;
  private cachedNavigationAnchorKey = '';
  private cachedNavigationAnchor: LibraryViewerNavigationAnchor | null = null;
  private cachedFilteredItemsKey = '';
  private cachedFilteredItemsSource: LibraryItemSummary[] | null = null;
  private cachedFilteredItems: LibraryItemSummary[] = [];
  private cachedFilteredColsQuery = '';
  private cachedFilteredColsSource: LibraryCollectionNode[] | null = null;
  private cachedFilteredCols: LibraryCollectionNode[] = [];
  private cardElementsSub: Subscription | null = null;
  private cardIntersectionObserver: IntersectionObserver | null = null;
  private observedCardElements = new Map<Element, string>();
  private hydratedPreviewVersionIds = new Set<string>();
  private inFlightPreviewVersionIds = new Set<string>();
  private pendingPreviewVersionIds = new Set<string>();
  private lazyHydratedPosterItemIds = new Set<string>();
  private versionConfigCache = new Map<string, string | null>();
  private previewHydrationScheduled = false;
  private lastWorkspaceScopeKey: string | null = null;
  private hasInitializedWorkspace = false;
  private isDestroyed = false;
  private drawerMediaQuery: MediaQueryList | null = null;
  private compactMediaQuery: MediaQueryList | null = null;
  private drawerTriggerFocusEl: HTMLElement | null = null;
  private readonly boundResponsiveMediaChange = (): void => this.syncResponsiveBreakpoints();

  /**
   * Builds a stable `NavigationAnchor` forwarded to `<mj-artifact-viewer-panel>` whenever
   * a `pageId` or `elementId` deep-link anchor is active on the currently open artifact.
   */
  public get ActiveNavigationAnchor(): LibraryViewerNavigationAnchor | null {
    if (!this.ActiveArtifactId || (!this.ActivePageId && !this.ActiveElementId)) {
      this.cachedNavigationAnchorKey = '';
      this.cachedNavigationAnchor = null;
      return null;
    }
    const key = `${NormalizeUUID(this.ActiveArtifactId)}|${this.ActivePageId ?? ''}|${this.ActiveElementId ?? ''}`;
    if (key !== this.cachedNavigationAnchorKey) {
      this.cachedNavigationAnchorKey = key;
      const anchor: LibraryViewerNavigationAnchor = {};
      if (this.ActivePageId) {
        anchor.PageID = this.ActivePageId;
      }
      if (this.ActiveElementId) {
        anchor.ElementID = this.ActiveElementId;
      }
      this.cachedNavigationAnchor = anchor;
    }
    return this.cachedNavigationAnchor;
  }

  private readonly cdr = inject(ChangeDetectorRef);
  private readonly iconService = inject(ArtifactIconService);
  private readonly notifications = inject(MJNotificationService);
  private readonly confirmService = inject(MJConfirmService);
  private readonly creationService = inject(LibraryCreationService);
  private readonly prefetch = inject(LibraryPrefetchService);

  public constructor() {
    super();
    this.prefetch.RegisterWorkspace(inject(DestroyRef));
  }

  public ngOnInit(): void {
    this.initResponsiveBreakpoints();
    this.restoreUserPreferences();
    if (this.InitialMode) {
      this.SurfaceMode = this.InitialMode;
    }
    if (this.InitialHubTab) {
      this.HubTab = this.InitialHubTab;
    }
    if (this.InitialSection) {
      this.NavigatorSection = this.InitialSection;
    }
    if (this.InitialDriveMode) {
      this.SurfaceMode = 'hub';
      this.HubTab = 'drives';
    }
    if (this.pendingExternalParams) {
      this.applyRouteParamsInternal(this.pendingExternalParams);
      this.pendingExternalParams = null;
    }
    this.hasInitializedWorkspace = true;
    queueMicrotask(() => {
      if (!this.isDestroyed) {
        void this.loadWorkspaceData(true);
      }
    });
  }

  public ngAfterViewInit(): void {
    this.initCardIntersectionObserver();
    this.observeRenderedCards();
    if (this.cardElements) {
      this.cardElementsSub = this.cardElements.changes.subscribe(() => {
        this.observeRenderedCards();
      });
    }
  }

  public ngOnDestroy(): void {
    this.isDestroyed = true;
    this.teardownResponsiveBreakpoints();
    this.reloadGeneration = this.reloadGeneration + 1;
    this.IsLoadingMore = false;
    this.IsStreamingSharedPermissions = false;
    this.cardElementsSub?.unsubscribe();
    this.cardElementsSub = null;
    this.cardIntersectionObserver?.disconnect();
    this.cardIntersectionObserver = null;
    this.observedCardElements?.clear();
    this.pendingPreviewVersionIds?.clear();
    this.RefreshViewerSubject.complete();
  }

  // ===========================================================================
  // Responsive Breakpoints & Slide-Over Navigation Drawer
  // ===========================================================================

  public get HasOpenModal(): boolean {
    return (
      this.IsCreateDialogOpen ||
      this.IsExportDriveDialogOpen ||
      this.IsCollectionFormOpen ||
      this.IsCollectionShareOpen ||
      this.IsArtifactShareOpen ||
      this.IsSaveToCollectionOpen ||
      this.IsTransferDialogOpen ||
      this.ShowNewProjectDialog ||
      this.ShowLinkArtifactToProject
    );
  }

  public get ShowRailContent(): boolean {
    return !this.LeftRailCollapsed || this.IsDrawerViewport;
  }

  public OpenMobileNav(): void {
    if (this.MobileNavOpen) return;
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      this.drawerTriggerFocusEl = document.activeElement;
    } else {
      this.drawerTriggerFocusEl = this.mobileRailTrigger?.nativeElement ?? null;
    }
    this.MobileNavOpen = true;
    this.cdr.detectChanges();
    queueMicrotask(() => {
      if (!this.isDestroyed && this.MobileNavOpen) {
        this.focusMobileDrawer();
      }
    });
  }

  public CloseMobileNav(restoreFocus = true): void {
    if (!this.MobileNavOpen) return;
    this.MobileNavOpen = false;
    this.cdr.detectChanges();
    const target = this.drawerTriggerFocusEl ?? this.mobileRailTrigger?.nativeElement ?? null;
    this.drawerTriggerFocusEl = null;
    if (restoreFocus && target && typeof document !== 'undefined' && document.contains(target)) {
      target.focus();
    }
  }

  public ToggleMobileNav(): void {
    if (this.MobileNavOpen) {
      this.CloseMobileNav(true);
    } else {
      this.OpenMobileNav();
    }
  }

  public ShowSplitMobileList(): void {
    this.SplitMobileShowList = true;
    this.cdr.detectChanges();
  }

  public ShowSplitMobilePreview(): void {
    this.SplitMobileShowList = false;
    this.cdr.detectChanges();
  }

  public RefreshResponsiveBreakpoints(): void {
    this.syncResponsiveBreakpoints();
  }

  @HostListener('window:resize')
  public OnWindowResize(): void {
    this.syncResponsiveBreakpoints();
  }

  @HostListener('document:keydown.escape', ['$event'])
  public OnDocumentEscape(event: Event): void {
    if (this.MobileNavOpen && !this.HasOpenModal) {
      event.preventDefault();
      event.stopPropagation();
      this.CloseMobileNav(true);
    }
  }

  public OnDrawerKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Tab' || !this.MobileNavOpen || !this.IsDrawerViewport) {
      return;
    }
    const container = this.navRailEl?.nativeElement;
    if (!container) return;
    const focusables = this.getDrawerFocusableElements(container);
    if (focusables.length === 0) return;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey) {
      if (active === first || active === container || !container.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  private initResponsiveBreakpoints(): void {
    if (typeof window === 'undefined') return;
    if (typeof window.matchMedia === 'function') {
      this.drawerMediaQuery = window.matchMedia(
        `(max-width: ${LibraryWorkspaceComponent.DRAWER_BREAKPOINT_PX}px)`,
      );
      this.compactMediaQuery = window.matchMedia(
        `(max-width: ${LibraryWorkspaceComponent.COMPACT_BREAKPOINT_PX}px)`,
      );
      this.drawerMediaQuery.addEventListener?.('change', this.boundResponsiveMediaChange);
      this.compactMediaQuery.addEventListener?.('change', this.boundResponsiveMediaChange);
    }
    this.syncResponsiveBreakpoints(false);
  }

  private teardownResponsiveBreakpoints(): void {
    this.drawerMediaQuery?.removeEventListener?.('change', this.boundResponsiveMediaChange);
    this.compactMediaQuery?.removeEventListener?.('change', this.boundResponsiveMediaChange);
    this.drawerMediaQuery = null;
    this.compactMediaQuery = null;
  }

  private syncResponsiveBreakpoints(detect = true): void {
    const nextDrawer = this.evaluateViewportMaxWidth(
      LibraryWorkspaceComponent.DRAWER_BREAKPOINT_PX,
      this.drawerMediaQuery,
    );
    const nextCompact = this.evaluateViewportMaxWidth(
      LibraryWorkspaceComponent.COMPACT_BREAKPOINT_PX,
      this.compactMediaQuery,
    );
    const changed = nextDrawer !== this.IsDrawerViewport || nextCompact !== this.IsCompactViewport;
    this.IsDrawerViewport = nextDrawer;
    this.IsCompactViewport = nextCompact;
    if (!nextDrawer && this.MobileNavOpen) {
      this.MobileNavOpen = false;
      this.drawerTriggerFocusEl = null;
    }
    if (!nextDrawer && this.SplitMobileShowList) {
      this.SplitMobileShowList = false;
    }
    if (detect && changed && !this.isDestroyed) {
      this.cdr.detectChanges();
    }
  }

  private evaluateViewportMaxWidth(maxWidthPx: number, mql: MediaQueryList | null): boolean {
    const matchesMedia = mql?.matches ?? false;
    const matchesInnerWidth =
      typeof window !== 'undefined' && window.innerWidth > 0 && window.innerWidth <= maxWidthPx;
    return matchesMedia || matchesInnerWidth;
  }

  private closeMobileNavOnSelection(): void {
    if (this.MobileNavOpen) {
      this.CloseMobileNav(false);
    }
  }

  private focusMobileDrawer(): void {
    const closeBtn = this.mobileDrawerCloseBtn?.nativeElement;
    if (closeBtn && !closeBtn.disabled) {
      closeBtn.focus();
      return;
    }
    const container = this.navRailEl?.nativeElement;
    if (!container) return;
    const focusables = this.getDrawerFocusableElements(container);
    if (focusables.length > 0) {
      focusables[0].focus();
    } else {
      container.focus();
    }
  }

  private getDrawerFocusableElements(container: HTMLElement): HTMLElement[] {
    const selector = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter((el) => {
      if (el.hasAttribute('hidden') || el.hasAttribute('inert')) {
        return false;
      }
      if (typeof getComputedStyle === 'function') {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') {
          return false;
        }
      }
      return true;
    });
  }

  // ===========================================================================
  // Computed View Properties
  // ===========================================================================

  public get EffectiveEnvironmentId(): string {
    return this.EnvironmentId || MJEnvironmentEntityExtended.DefaultEnvironmentID;
  }

  public get EffectiveUser(): UserInfo {
    return this.CurrentUser ?? this.ProviderToUse?.CurrentUser;
  }

  public get HasMoreArtifacts(): boolean {
    return this.LoadedArtifactCount < this.TotalArtifactCount;
  }

  public get IsLoadingMoreArtifacts(): boolean {
    return this.IsLoadingMore;
  }

  public get CanLoadMore(): boolean {
    return this.HasMoreArtifacts && !this.IsLoading && !this.IsLoadingMore;
  }

  public get HubTabs(): TabConfig[] {
    return [
      { key: 'overview', label: 'Overview', icon: 'fa-solid fa-sparkles' },
      {
        key: 'collections',
        label: 'Collections',
        icon: 'fa-solid fa-folder-tree',
        badge: this.FlatCollections.length || null,
      },
      {
        key: 'all',
        label: 'All Items',
        icon: 'fa-solid fa-layer-group',
        badge: this.AllItems.length || null,
      },
      {
        key: 'shared',
        label: 'Shared with Me',
        icon: 'fa-solid fa-user-group',
        badge: this.SharedWithMeCount || null,
      },
      {
        key: 'shared-by-me',
        label: 'Shared by Me',
        icon: 'fa-solid fa-paper-plane',
        badge: this.SharedByMeCount || null,
      },
      {
        key: 'drives',
        label: 'Connected Drives',
        icon: 'fa-solid fa-cloud',
        badge: this.ConnectedDrives.length || null,
      },
    ];
  }

  public get ActiveFilterCount(): number {
    let count = 0;
    if (this.CategoryFilter !== 'all') count++;
    if (this.OwnershipFilter !== 'all') count++;
    return count;
  }

  public get SharedWithMeCount(): number {
    const entries = this.SharedWithMeEntries ?? [];
    return entries.length > 0
      ? entries.length
      : (this.AllItems ?? []).filter((i) => i.IsSharedWithMe).length;
  }

  public get SharedByMeCount(): number {
    return (this.SharedByMeEntries ?? []).length;
  }

  public get FilteredSharedWithMeEntries(): LibrarySharedEntry[] {
    return this.filterSharedEntries(this.SharedWithMeEntries ?? []);
  }

  public get FilteredSharedByMeEntries(): LibrarySharedEntry[] {
    return this.filterSharedEntries(this.SharedByMeEntries ?? []);
  }

  public get ActiveSharedEntries(): LibrarySharedEntry[] {
    return this.UnifiedScope === 'shared-by-me'
      ? this.FilteredSharedByMeEntries
      : this.FilteredSharedWithMeEntries;
  }

  public get StarredCount(): number {
    return this.AllItems.filter((i) => i.IsStarred).length;
  }

  public get ContinueWorkingItems(): LibraryItemSummary[] {
    return this.FilteredItems;
  }

  public get HighlightCollections(): LibraryCollectionNode[] {
    return this.CollectionTree.slice(0, 6);
  }

  public get SelectedCollectionNode(): LibraryCollectionNode | null {
    if (!this.SelectedCollectionId) return null;
    return this.FlatCollections.find((c) => UUIDsEqual(c.Id, this.SelectedCollectionId)) ?? null;
  }

  public get SelectedCollectionAncestors(): LibraryCollectionNode[] {
    const chain: LibraryCollectionNode[] = [];
    const flatById = IndexByUUID(this.FlatCollections, (c) => c.Id);
    let cursor = this.SelectedCollectionNode;
    const visited = new Set<string>();
    while (cursor && !visited.has(cursor.Id)) {
      visited.add(cursor.Id);
      chain.unshift(cursor);
      cursor = cursor.ParentId ? flatById.Get(cursor.ParentId) ?? null : null;
    }
    return chain;
  }

  public get SelectedDrive(): LibraryDriveSummary | null {
    if (!this.SelectedDriveId) return null;
    return this.ConnectedDrives.find((d) => UUIDsEqual(d.AccountId, this.SelectedDriveId)) ?? null;
  }

  public get ActiveItem(): LibraryItemSummary | null {
    if (!this.ActiveArtifactId) return null;
    const loaded = this.AllItems.find((i) => UUIDsEqual(i.Id, this.ActiveArtifactId)) ?? null;
    if (loaded) return loaded;
    if (this.offPageActiveItem && UUIDsEqual(this.offPageActiveItem.Id, this.ActiveArtifactId)) {
      return this.offPageActiveItem;
    }
    return null;
  }

  public get UnifiedScope(): LibraryUnifiedScope {
    if (this.ProjectsScope) {
      return this.ProjectsScope;
    }
    if (
      this.SelectedDriveId ||
      (this.SurfaceMode === 'hub' && this.HubTab === 'drives') ||
      (this.SurfaceMode === 'navigator' && this.NavigatorSection === 'drive')
    ) {
      return 'drive';
    }
    if (this.SelectedCollectionId) {
      return 'collection';
    }
    if (this.SurfaceMode === 'navigator') {
      if (this.NavigatorSection === 'shared') return 'shared';
      if (this.NavigatorSection === 'shared-by-me') return 'shared-by-me';
      if (this.NavigatorSection === 'starred') return 'starred';
      return 'home';
    }
    if (this.HubTab === 'shared') return 'shared';
    if (this.HubTab === 'shared-by-me') return 'shared-by-me';
    return 'home';
  }

  public get IsProjectsMode(): boolean {
    return this.ProjectsScope !== null;
  }

  public get SelectedProjectSummary(): ProjectSummaryModel | null {
    if (!this.SelectedProjectId) {
      return null;
    }
    return this.ProjectSummaries.find((p) => UUIDsEqual(p.ID, this.SelectedProjectId)) ?? null;
  }

  public get ActiveProjectsCount(): number {
    return this.ProjectSummaries.filter((p) => !p.IsArchived).length;
  }

  public get MyProjectsCount(): number {
    const uid = this.EffectiveUser?.ID;
    return this.ProjectSummaries.filter((p) => !p.IsArchived && Boolean(uid && p.OwnerUserID && UUIDsEqual(p.OwnerUserID, uid))).length;
  }

  public get SharedProjectsCount(): number {
    const uid = this.EffectiveUser?.ID;
    return this.ProjectSummaries.filter((p) => !p.IsArchived && Boolean(uid && p.OwnerUserID && !UUIDsEqual(p.OwnerUserID, uid))).length;
  }

  public get ArchivedProjectsCount(): number {
    return this.ProjectSummaries.filter((p) => p.IsArchived).length;
  }

  public get PinnedProjects(): ProjectSummaryModel[] {
    return this.ProjectSummaries.filter((p) => !p.IsArchived && this.PinnedProjectIds.Has(p.ID));
  }

  public get FilteredProjectSummaries(): ProjectSummaryModel[] {
    const scopeMap: Record<string, ProjectDirectoryScope> = {
      'projects-all': 'all',
      'projects-mine': 'mine',
      'projects-shared': 'shared',
      'projects-archived': 'archived',
    };
    const dirScope: ProjectDirectoryScope = scopeMap[this.ProjectsScope ?? 'projects-all'] ?? 'all';
    return FilterProjects(
      this.ProjectSummaries,
      dirScope,
      this.EffectiveUser?.ID ?? null,
      this.ProjectFilterText,
    );
  }

  public get UnifiedLayout(): LibraryUnifiedLayout {
    if (this.SurfaceMode === 'navigator') return 'split';
    return this.ListStyle === 'list' ? 'list' : 'grid';
  }

  public get LibraryBreadcrumbs(): LibraryBreadcrumbSegment[] {
    const segments: LibraryBreadcrumbSegment[] = [{ Label: 'Library', Scope: 'home' }];
    const scope = this.UnifiedScope;
    if (scope === 'projects-all') {
      segments.push({ Label: 'Projects', Scope: 'projects-all' });
    } else if (scope === 'projects-mine') {
      segments.push({ Label: 'Projects', Scope: 'projects-all' });
      segments.push({ Label: 'My Projects', Scope: 'projects-mine' });
    } else if (scope === 'projects-shared') {
      segments.push({ Label: 'Projects', Scope: 'projects-all' });
      segments.push({ Label: 'Shared with Me', Scope: 'projects-shared' });
    } else if (scope === 'projects-archived') {
      segments.push({ Label: 'Projects', Scope: 'projects-all' });
      segments.push({ Label: 'Archived', Scope: 'projects-archived' });
    } else if (scope === 'project' && this.SelectedProjectId) {
      segments.push({ Label: 'Projects', Scope: 'projects-all' });
      const trail = BuildProjectBreadcrumbs(this.ProjectSummaries, this.SelectedProjectId);
      for (const crumb of trail) {
        if (crumb.ID && crumb.ID !== '__projects__') {
          segments.push({ Label: crumb.Label, Scope: 'project', ProjectId: crumb.ID });
        }
      }
    } else if (scope === 'all') {
      segments.push({ Label: 'All Items', Scope: 'all' });
    } else if (scope === 'shared') {
      segments.push({ Label: 'Shared with Me', Scope: 'shared' });
    } else if (scope === 'shared-by-me') {
      segments.push({ Label: 'Shared by Me', Scope: 'shared-by-me' });
    } else if (scope === 'starred') {
      segments.push({ Label: 'Starred', Scope: 'starred' });
    } else if (scope === 'collection') {
      segments.push({ Label: 'Collections', Scope: 'home' });
      for (const anc of this.SelectedCollectionAncestors) {
        segments.push({ Label: anc.Name, Scope: 'collection', CollectionId: anc.Id });
      }
    } else if (scope === 'drive') {
      segments.push({
        Label: this.SelectedDrive?.AccountName || 'Connected Drives',
        Scope: 'drive',
      });
    }
    return segments;
  }

  public get CurrentScopeLabel(): string {
    const scope = this.UnifiedScope;
    if (scope === 'project' && this.SelectedProjectSummary) {
      return this.SelectedProjectSummary.Name;
    }
    if (scope === 'projects-all') return 'All Projects';
    if (scope === 'projects-mine') return 'My Projects';
    if (scope === 'projects-shared') return 'Shared Projects';
    if (scope === 'projects-archived') return 'Archived Projects';
    if (scope === 'collection' && this.SelectedCollectionNode) {
      return this.SelectedCollectionNode.Name;
    }
    if (scope === 'drive') {
      return this.SelectedDrive?.AccountName || 'Connected Drives';
    }
    if (scope === 'shared') return 'Shared with Me';
    if (scope === 'shared-by-me') return 'Shared by Me';
    if (scope === 'starred') return 'Starred Items';
    if (scope === 'all') return 'All Items';
    return 'Library Home';
  }

  public get CurrentScopeSubtitle(): string {
    const scope = this.UnifiedScope;
    if (scope === 'project' && this.SelectedProjectSummary) {
      return this.SelectedProjectSummary.Description || 'Cross-app project hub — docs, chats, views, queries, inbox & meetings';
    }
    if (scope === 'projects-all' || scope === 'projects-mine' || scope === 'projects-shared' || scope === 'projects-archived') {
      return 'Cross-app workspaces unifying docs, AI chats, views, queries, inbox threads, and meetings';
    }
    if (scope === 'collection' && this.SelectedCollectionNode) {
      return this.SelectedCollectionNode.Description || 'Collection items and nested folders';
    }
    if (scope === 'drive' && this.SelectedDrive) {
      return `${this.SelectedDrive.ProviderName} · Dynamic remote browsing`;
    }
    if (scope === 'shared') {
      return 'Conversations, side threads, and artifacts shared with you';
    }
    if (scope === 'shared-by-me') {
      return 'Conversations and artifacts you have shared with teammates';
    }
    if (scope === 'starred') {
      return 'Pinned items for instant access';
    }
    if (scope === 'all') {
      return 'All native documents, spreadsheets, presentations, components, queries, and files';
    }
    return 'Your documents, spreadsheets, presentations, and collections in one unified workspace';
  }

  public get SubCollectionsOfSelected(): LibraryCollectionNode[] {
    if (!this.SelectedCollectionId) return [];
    return this.SelectedCollectionNode?.Children ?? [];
  }

  /** O(1) selection check used inside card/table `@for` loops (avoids O(N^2) `ActiveItem` scans). */
  public IsItemSelected(itemId: string): boolean {
    return Boolean(this.ActiveArtifactId && UUIDsEqual(this.ActiveArtifactId, itemId));
  }

  public get FilteredItems(): LibraryItemSummary[] {
    const scope = this.UnifiedScope;
    const selCol = scope === 'collection' ? (this.SelectedCollectionId ?? '') : '';
    const searchQuery = this.SearchQuery ?? '';
    const cacheKey = `${scope}|${selCol}|${this.CategoryFilter}|${this.OwnershipFilter}|${searchQuery}`;
    if (this.cachedFilteredItemsSource === this.AllItems && this.cachedFilteredItemsKey === cacheKey) {
      return this.cachedFilteredItems;
    }

    let items = this.AllItems;

    // Scope by unified scope (preserved across Grid / List / Split layouts)
    if (scope === 'shared') {
      items = items.filter((i) => i.IsSharedWithMe);
    } else if (scope === 'starred') {
      items = items.filter((i) => i.IsStarred);
    } else if (scope === 'collection' && this.SelectedCollectionId) {
      const targetId = NormalizeUUID(this.SelectedCollectionId);
      items = items.filter((i) => i.CollectionIds.some((cid) => NormalizeUUID(cid) === targetId));
    }

    // Category filter
    if (this.CategoryFilter !== 'all') {
      items = items.filter((i) => i.Category === this.CategoryFilter);
    }

    // Ownership filter
    if (this.OwnershipFilter === 'owned') {
      items = items.filter((i) => i.IsOwnedByCurrentUser);
    } else if (this.OwnershipFilter === 'shared') {
      items = items.filter((i) => i.IsSharedWithMe);
    } else if (this.OwnershipFilter === 'starred') {
      items = items.filter((i) => i.IsStarred);
    }

    // Search query
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      items = items.filter(
        (i) =>
          i.Name.toLowerCase().includes(q) ||
          i.Description.toLowerCase().includes(q) ||
          i.TypeName.toLowerCase().includes(q) ||
          i.CollectionNames.some((cn) => cn.toLowerCase().includes(q)),
      );
    }

    this.cachedFilteredItemsSource = this.AllItems;
    this.cachedFilteredItemsKey = cacheKey;
    this.cachedFilteredItems = items;
    return items;
  }

  public get FilteredCollections(): LibraryCollectionNode[] {
    const searchQuery = this.SearchQuery ?? '';
    if (
      this.cachedFilteredColsSource === this.FlatCollections &&
      this.cachedFilteredColsQuery === searchQuery
    ) {
      return this.cachedFilteredCols;
    }
    const q = searchQuery.trim().toLowerCase();
    const result = !q
      ? this.FlatCollections
      : this.FlatCollections.filter(
          (c) => c.Name.toLowerCase().includes(q) || c.Description.toLowerCase().includes(q),
        );
    this.cachedFilteredColsSource = this.FlatCollections;
    this.cachedFilteredColsQuery = searchQuery;
    this.cachedFilteredCols = result;
    return result;
  }

  public get NavigatorHeaderTitle(): string {
    if (this.NavigatorSection === 'collection' && this.SelectedCollectionNode) {
      return this.SelectedCollectionNode.Name;
    }
    if (this.NavigatorSection === 'drive' && this.SelectedDrive) {
      return this.SelectedDrive.AccountName;
    }
    if (this.NavigatorSection === 'collections') return 'Collections';
    if (this.NavigatorSection === 'shared') return 'Shared with Me';
    if (this.NavigatorSection === 'shared-by-me') return 'Shared by Me';
    if (this.NavigatorSection === 'starred') return 'Starred Items';
    return 'All Library Items';
  }

  public get NavigatorHeaderSubtitle(): string {
    if (this.NavigatorSection === 'collection' && this.SelectedCollectionNode) {
      return this.SelectedCollectionNode.Description || 'Collection items and nested folders';
    }
    if (this.NavigatorSection === 'drive' && this.SelectedDrive) {
      return `${this.SelectedDrive.ProviderName} · Dynamic remote browsing`;
    }
    if (this.NavigatorSection === 'collections') {
      return 'Organize and share documents, spreadsheets, presentations, and artifacts in folders';
    }
    if (this.NavigatorSection === 'shared') {
      return 'Documents, spreadsheets, slides, and collections shared with you';
    }
    if (this.NavigatorSection === 'shared-by-me') {
      return 'Conversations and artifacts you have shared with teammates';
    }
    if (this.NavigatorSection === 'starred') {
      return 'Pinned items for instant access';
    }
    return 'All native documents, spreadsheets, presentations, components, queries, and files';
  }

  // ===========================================================================
  // Public Imperative API (Used by LibraryResource & Agent Client Tools)
  // ===========================================================================

  public ApplyExternalRouteState(params: LibraryExternalRouteParams): void {
    this.invalidateWorkspaceIfScopeChanged(this.getPosterScopeKey());
    if (this.IsLoading && this.AllItems.length === 0 && !this.isDestroyed) {
      this.pendingExternalParams = params;
      this.applyRouteParamsInternal(params);
      return;
    }
    this.applyRouteParamsInternal(params);
    this.emitWorkspaceState();
    this.cdr.detectChanges();
  }

  public SwitchSurfaceMode(mode: LibrarySurfaceMode, persistPreference = true): void {
    this.IsFullCanvasOpen = false;
    if (mode === 'hub') {
      this.ActiveArtifactId = null;
      this.ActiveVersionNumber = undefined;
    }
    this.SurfaceMode = mode;
    if (persistPreference) {
      this.preferredSurfaceMode = mode;
      this.saveSettingSafe(SETTING_SURFACE_MODE, mode);
    }
    if (mode === 'navigator' && this.NavigatorSection === 'drive' && !this.SelectedDriveId && this.ConnectedDrives.length > 0) {
      this.SelectedDriveId = this.ConnectedDrives[0].AccountId;
    }
    this.emitWorkspaceState();
    this.cdr.detectChanges();
  }

  public SwitchHubTab(tabKey: string): void {
    const valid: LibraryHubTab[] = ['overview', 'collections', 'all', 'shared', 'shared-by-me', 'drives'];
    const tab = (valid.includes(tabKey as LibraryHubTab) ? tabKey : 'overview') as LibraryHubTab;
    this.HubTab = tab;
    this.IsFullCanvasOpen = false;
    if (tab !== 'drives') {
      this.SelectedDriveId = null;
      this.DriveFolderPrefix = '';
    }
    this.emitWorkspaceState();
    this.cdr.detectChanges();
  }

  public SelectNavigatorView(section: 'all' | 'collections' | 'shared' | 'shared-by-me' | 'starred'): void {
    this.closeMobileNavOnSelection();
    this.SurfaceMode = 'navigator';
    this.NavigatorSection = section;
    this.SelectedCollectionId = null;
    this.SelectedDriveId = null;
    this.DriveFolderPrefix = '';
    this.IsFullCanvasOpen = false;
    this.emitWorkspaceState();
    this.cdr.detectChanges();
  }

  public OpenCollectionById(collectionId: string): void {
    this.closeMobileNavOnSelection();
    this.NavigatorSection = 'collection';
    this.SelectedCollectionId = collectionId;
    this.SelectedDriveId = null;
    this.DriveFolderPrefix = '';
    this.IsFullCanvasOpen = false;
    this.expandAncestorsOf(collectionId);
    void this.resolveSelectedCollectionAncestryPermissions(collectionId);
    this.emitWorkspaceState();
    this.cdr.detectChanges();
  }

  public SetUnifiedScope(
    scope: LibraryUnifiedScope,
    collectionId?: string | null,
    projectId?: string | null,
  ): void {
    this.closeMobileNavOnSelection();
    this.IsFullCanvasOpen = false;
    if (
      scope === 'projects-all' ||
      scope === 'projects-mine' ||
      scope === 'projects-shared' ||
      scope === 'projects-archived' ||
      scope === 'project'
    ) {
      this.ActiveArtifactId = null;
      this.ActiveVersionNumber = undefined;
      this.SelectedCollectionId = null;
      this.SelectedDriveId = null;
      this.DriveFolderPrefix = '';
      if (scope === 'project') {
        const targetProjectId = projectId ?? this.SelectedProjectId;
        if (!targetProjectId) {
          this.ProjectsScope = 'projects-all';
          this.SelectedProjectId = null;
        } else {
          this.ProjectsScope = 'project';
          this.SelectedProjectId = targetProjectId;
        }
      } else {
        this.ProjectsScope = scope;
        this.SelectedProjectId = null;
      }
      this.emitWorkspaceState();
      this.cdr.detectChanges();
      return;
    }

    this.ProjectsScope = null;
    this.SelectedProjectId = null;

    if (this.UnifiedLayout !== 'split') {
      this.ActiveArtifactId = null;
      this.ActiveVersionNumber = undefined;
      this.offPageActiveItem = null;
    }
    if (scope === 'collection') {
      const targetId = collectionId ?? this.SelectedCollectionId;
      if (!targetId) {
        this.SetUnifiedScope('home');
        return;
      }
      this.NavigatorSection = 'collection';
      this.SelectedCollectionId = targetId;
      this.SelectedDriveId = null;
      this.DriveFolderPrefix = '';
      this.expandAncestorsOf(targetId);
      void this.resolveSelectedCollectionAncestryPermissions(targetId);
    } else if (scope === 'drive') {
      this.HubTab = 'drives';
      this.NavigatorSection = 'drive';
      this.SelectedCollectionId = null;
      if (!this.SelectedDriveId && this.ConnectedDrives.length > 0) {
        this.SelectedDriveId = this.ConnectedDrives[0].AccountId;
      }
    } else {
      this.SelectedCollectionId = null;
      this.SelectedDriveId = null;
      this.DriveFolderPrefix = '';
      if (scope === 'shared') {
        this.HubTab = 'shared';
        this.NavigatorSection = 'shared';
      } else if (scope === 'shared-by-me') {
        this.HubTab = 'shared-by-me';
        this.NavigatorSection = 'shared-by-me';
      } else if (scope === 'starred') {
        this.HubTab = 'all';
        this.NavigatorSection = 'starred';
      } else if (scope === 'all') {
        this.HubTab = 'all';
        this.NavigatorSection = 'all';
      } else {
        this.HubTab = 'overview';
        this.NavigatorSection = 'all';
      }
    }
    this.emitWorkspaceState();
    this.cdr.detectChanges();
  }

  public OpenProjectById(projectId: string): void {
    this.SetUnifiedScope('project', null, projectId);
  }

  public OpenProjectFullForm(projectId: string): void {
    this.HostNavigate.emit({
      Kind: 'entity-record',
      EntityName: 'MJ: Projects',
      CompositeKey: CompositeKey.FromID(projectId),
    });
  }

  public OnProjectOpenRecord(ev: { EntityName: string; RecordID: string }): void {
    if (ev.EntityName === 'MJ: Projects') {
      this.OpenProjectById(ev.RecordID);
      return;
    }
    const entityInfo = this.ProviderToUse.EntityByName(ev.EntityName);
    const key = entityInfo
      ? CompositeKey.FromURLSegment(entityInfo, ev.RecordID)
      : CompositeKey.FromID(ev.RecordID); // first-pk-ok: fallback only if entity metadata is unavailable
    this.HostNavigate.emit({
      Kind: 'entity-record',
      EntityName: ev.EntityName,
      CompositeKey: key,
    });
  }

  public TogglePinProject(project: ProjectSummaryModel): void {
    if (this.PinnedProjectIds.Has(project.ID)) {
      this.PinnedProjectIds.Delete(project.ID);
    } else {
      this.PinnedProjectIds.Add(project.ID);
    }
    this.saveSettingSafe(SETTING_PINNED_PROJECT_IDS, JSON.stringify([...this.PinnedProjectIds]));
    this.ProjectSummaries = this.ProjectSummaries.map((p) => ({
      ...p,
      IsPinned: this.PinnedProjectIds.Has(p.ID),
    }));
    this.cdr.detectChanges();
  }

  public OpenNewProjectDialog(): void {
    this.closeMobileNavOnSelection();
    this.NewProjectName = '';
    this.NewProjectDescription = '';
    this.NewProjectInstructions = '';
    this.NewProjectColor = PROJECT_COLOR_PALETTE[0].Hex;
    this.ShowNewProjectDialog = true;
    this.cdr.detectChanges();
  }

  public async CreateNewProject(): Promise<void> {
    if (!this.NewProjectName.trim() || this.IsCreatingProject) {
      return;
    }
    this.IsCreatingProject = true;
    this.cdr.detectChanges();
    try {
      const md = this.ProviderToUse;
      const res = await ProjectHubEngine.Instance.CreateProject(
        {
          Name: this.NewProjectName.trim(),
          Description: this.NewProjectDescription.trim() || null,
          Instructions: this.NewProjectInstructions.trim() || null,
          Color: this.NewProjectColor,
          EnvironmentID: this.EffectiveEnvironmentId,
        },
        this.EffectiveUser,
        md,
      );
      if (res.Success && res.Project) {
        this.ShowNewProjectDialog = false;
        this.notifications.CreateSimpleNotification(`Created project "${res.Project.Name}"`, 'success', 2400);
        await this.ReloadProjects();
        this.OpenProjectById(res.Project.ID);
      } else {
        this.notifications.CreateSimpleNotification(
          res.ErrorMessage || 'Could not create project',
          'error',
          3500,
        );
      }
    } finally {
      this.IsCreatingProject = false;
      this.cdr.detectChanges();
    }
  }

  public ResolveProjectColorKey(color: string | null | undefined): string {
    return ResolveProjectColor(color).Key;
  }

  public ResolveProjectIconClass(icon: string | null | undefined): string {
    return ResolveProjectIcon(icon);
  }

  public GetProjectsForArtifact(artifactId: string): ProjectRecordLinkSummary[] {
    return this.ProjectsByArtifactId.Get(artifactId) ?? [];
  }

  public OpenLinkArtifactToProject(item: LibraryItemSummary, event?: Event): void {
    event?.stopPropagation();
    this.LinkingArtifactItem = item;
    this.ShowLinkArtifactToProject = true;
    this.cdr.detectChanges();
  }

  public async OnArtifactProjectLinkChanged(): Promise<void> {
    await this.loadProjectsForLoadedArtifacts();
    if (!this.isDestroyed) {
      this.cdr.detectChanges();
    }
  }

  public async ReloadProjects(): Promise<void> {
    const md = this.ProviderToUse;
    const user = this.EffectiveUser;
    if (!user || this.isDestroyed) {
      return;
    }
    this.IsLoadingProjects = true;
    this.cdr.detectChanges();
    try {
      const projects = await ProjectHubEngine.Instance.LoadAccessibleProjects(
        { IncludeArchived: true },
        user,
        md,
      );
      if (this.isDestroyed) {
        return;
      }
      this.AllProjects = projects;
      const childCountByParent = new UUIDMap<number>();
      for (const p of projects) {
        if (p.ParentID) {
          childCountByParent.Set(p.ParentID, (childCountByParent.Get(p.ParentID) ?? 0) + 1);
        }
      }

      const itemCountByProject = new UUIDMap<number>();
      const memberCountByProject = new UUIDMap<number>();
      if (projects.length > 0) {
        const idList = projects.map((p) => `'${EscapeSQLString(p.ID)}'`).join(',');
        const rv = RunView.FromMetadataProvider(md);
        const [linksRes, convsRes, tasksRes, permsRes] = await rv.RunViews(
          [
            {
              EntityName: 'MJ: Project Record Links',
              ExtraFilter: `ProjectID IN (${idList})`,
              Fields: ['ProjectID'],
              ResultType: 'simple',
            },
            {
              EntityName: 'MJ: Conversations',
              ExtraFilter: `ProjectID IN (${idList})`,
              Fields: ['ProjectID'],
              ResultType: 'simple',
            },
            {
              EntityName: 'MJ: Tasks',
              ExtraFilter: `ProjectID IN (${idList})`,
              Fields: ['ProjectID'],
              ResultType: 'simple',
            },
            {
              EntityName: 'MJ: Resource Permissions',
              ExtraFilter: `ResourceTypeID='${EscapeSQLString(PROJECTS_RESOURCE_TYPE_ID)}' AND ResourceRecordID IN (${idList}) AND Status='Approved'`,
              Fields: ['ResourceRecordID', 'UserID', 'RoleID', 'PermissionLevel'],
              ResultType: 'simple',
            },
          ],
          user,
        );
        if (this.isDestroyed) {
          return;
        }
        for (const res of [linksRes, convsRes, tasksRes]) {
          if (res?.Success) {
            for (const row of (res.Results as Array<{ ProjectID?: string }>)) {
              if (row.ProjectID) {
                itemCountByProject.Set(row.ProjectID, (itemCountByProject.Get(row.ProjectID) ?? 0) + 1);
              }
            }
          }
        }
        const userRoleIds = new UUIDSet((user.UserRoles ?? []).map((ur) => ur.RoleID));
        const permRank = (lvl: string | undefined): number => (lvl === 'Owner' ? 3 : lvl === 'Edit' ? 2 : 1);
        const userPermByProject = new UUIDMap<'View' | 'Edit' | 'Owner'>();
        if (permsRes?.Success) {
          for (const row of (permsRes.Results as Array<{
            ResourceRecordID?: string;
            UserID?: string | null;
            RoleID?: string | null;
            PermissionLevel?: string;
          }>)) {
            if (!row.ResourceRecordID) {
              continue;
            }
            memberCountByProject.Set(row.ResourceRecordID, (memberCountByProject.Get(row.ResourceRecordID) ?? 0) + 1);
            const matchesUser =
              (row.UserID && UUIDsEqual(row.UserID, user.ID)) ||
              (row.RoleID && userRoleIds.Has(row.RoleID));
            if (matchesUser && row.PermissionLevel) {
              const cur = userPermByProject.Get(row.ResourceRecordID);
              const next: 'View' | 'Edit' | 'Owner' =
                row.PermissionLevel === 'Owner' ? 'Owner' : row.PermissionLevel === 'Edit' ? 'Edit' : 'View';
              if (!cur || permRank(next) > permRank(cur)) {
                userPermByProject.Set(row.ResourceRecordID, next);
              }
            }
          }
        }

        this.ProjectSummaries = projects.map((p) => {
          const isOwner = Boolean(p.OwnerUserID && UUIDsEqual(p.OwnerUserID, user.ID));
          const extraGrants = memberCountByProject.Get(p.ID) ?? 0;
          const memberCount = p.OwnerUserID ? 1 + extraGrants : Math.max(extraGrants, 1);
          const visibility = !p.OwnerUserID ? 'Public' : extraGrants > 0 ? 'Shared' : 'Private';
          const effectivePermission: 'View' | 'Edit' | 'Owner' = isOwner
            ? 'Owner'
            : (userPermByProject.Get(p.ID) ?? 'View');
          return {
            ID: p.ID,
            ParentID: p.ParentID ?? null,
            Name: p.Name,
            Description: p.Description ?? null,
            Instructions: p.Instructions ?? null,
            Color: p.Color ?? null,
            Icon: p.Icon ?? null,
            IsArchived: Boolean(p.IsArchived),
            OwnerUserID: p.OwnerUserID ?? null,
            Visibility: visibility,
            EffectivePermission: effectivePermission,
            MemberCount: memberCount,
            ChildCount: childCountByParent.Get(p.ID) ?? 0,
            TotalItemCount: itemCountByProject.Get(p.ID) ?? 0,
            IsPinned: this.PinnedProjectIds.Has(p.ID),
          };
        });
      } else {
        this.ProjectSummaries = [];
      }
    } catch {
      if (!this.isDestroyed) {
        this.AllProjects = [];
        this.ProjectSummaries = [];
      }
    } finally {
      this.IsLoadingProjects = false;
      if (!this.isDestroyed) {
        this.cdr.detectChanges();
      }
    }
  }

  private async loadProjectsForLoadedArtifacts(): Promise<void> {
    const md = this.ProviderToUse;
    const user = this.EffectiveUser;
    if (!user || this.isDestroyed || this.AllItems.length === 0) {
      if (!this.isDestroyed) {
        this.ProjectsByArtifactId = new UUIDMap<ProjectRecordLinkSummary[]>();
      }
      return;
    }
    try {
      const map = await ProjectHubEngine.Instance.GetProjectsForRecords(
        'MJ: Artifacts',
        this.AllItems.map((i) => i.Id),
        user,
        md,
      );
      if (!this.isDestroyed) {
        this.ProjectsByArtifactId = map;
      }
    } catch {
      if (!this.isDestroyed) {
        this.ProjectsByArtifactId = new UUIDMap<ProjectRecordLinkSummary[]>();
      }
    }
  }

  /** Opens a shared conversation (or `ParentID` side thread) or shared artifact from the Library sharing view. */
  public OpenSharedEntry(entry: LibrarySharedEntry, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    if (entry.ItemKind === 'conversation') {
      this.HostNavigate.emit({
        Kind: 'conversation',
        ConversationId: entry.ResourceId,
      });
      return;
    }
    this.OpenArtifactStudio(entry.ResourceId);
  }

  /**
   * Revokes a permission record granted by the current user (`Shared by Me` view) and immediately
   * removes the revoked entry from the view. Conversation shares enforce owner-only revocation.
   */
  public async RevokeSharedEntry(entry: LibrarySharedEntry, event?: Event): Promise<boolean> {
    if (event) {
      event.stopPropagation();
    }
    if (!entry.CanRevoke || !entry.PermissionRecordId || entry.IsRevoking) {
      return false;
    }

    const user = this.EffectiveUser;
    const md = this.ProviderToUse;
    entry.IsRevoking = true;
    this.notifyViewCheck();

    try {
      const entityName =
        entry.ItemKind === 'conversation' ? 'MJ: Resource Permissions' : 'MJ: Artifact Permissions';
      const perm = await md.GetEntityObject<MJResourcePermissionEntity | MJArtifactPermissionEntity>(
        entityName,
        user,
      );
      const loaded = await perm.Load(entry.PermissionRecordId);
      if (!loaded) {
        this.SharedByMeEntries = this.SharedByMeEntries.filter((e) => e.Id !== entry.Id);
        this.notifications.CreateSimpleNotification(
          'Share record was already removed or cannot be accessed.',
          'info',
          3500,
        );
        return false;
      }

      const deleted = await perm.Delete();
      if (!deleted) {
        const msg =
          perm.LatestResult?.CompleteMessage ||
          perm.LatestResult?.Message ||
          `Failed to revoke access for "${entry.Title}".`;
        this.notifications.CreateSimpleNotification(msg, 'error', 4000);
        return false;
      }

      this.SharedByMeEntries = this.SharedByMeEntries.filter((e) => e.Id !== entry.Id);
      this.notifications.CreateSimpleNotification(
        `Revoked ${entry.RecipientName}'s access to "${entry.Title}".`,
        'success',
        3000,
      );
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to revoke share permission.';
      this.notifications.CreateSimpleNotification(msg, 'error', 4000);
      return false;
    } finally {
      entry.IsRevoking = false;
      this.emitWorkspaceState();
      this.notifyViewCheck();
    }
  }

  /** Formats a share grant date concisely for `Shared with Me` and `Shared by Me` rows/cards. */
  public FormatShareDate(value: Date | string | null | undefined): string {
    if (!value) return 'Unknown date';
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return 'Unknown date';
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  private filterSharedEntries(entries: LibrarySharedEntry[]): LibrarySharedEntry[] {
    const q = this.SearchQuery.trim().toLowerCase();
    return entries.filter((entry) => {
      if (this.CategoryFilter !== 'all' && entry.ItemKind === 'conversation') {
        return false;
      }
      if (!q) return true;
      const itemLabel = entry.ItemKind === 'conversation' ? 'conversation' : 'artifact';
      return (
        entry.Title.toLowerCase().includes(q) ||
        entry.Description.toLowerCase().includes(q) ||
        entry.SharerName.toLowerCase().includes(q) ||
        entry.RecipientName.toLowerCase().includes(q) ||
        entry.PermissionLevel.toLowerCase().includes(q) ||
        itemLabel.includes(q)
      );
    });
  }

  public SetUnifiedLayout(layout: LibraryUnifiedLayout): void {
    this.IsFullCanvasOpen = false;
    if (layout === 'split') {
      this.ListStyle = 'cards';
      if (!this.ActiveArtifactId && this.FilteredItems.length > 0 && this.UnifiedScope !== 'drive') {
        this.ActiveArtifactId = this.FilteredItems[0].Id;
        this.ActiveVersionNumber = undefined;
      }
      this.PreferredItemViewMode = 'split';
      this.saveSettingSafe(SETTING_ITEM_VIEW_MODE, 'split');
      this.SwitchSurfaceMode('navigator', true);
      return;
    }
    this.ActiveArtifactId = null;
    this.ActiveVersionNumber = undefined;
    const nextListStyle: LibraryListStyle = layout === 'list' ? 'list' : 'cards';
    this.ListStyle = nextListStyle;
    this.saveSettingSafe(SETTING_LIST_STYLE, nextListStyle);
    this.SwitchSurfaceMode('hub', true);
  }

  public ToggleLeftRail(): void {
    this.LeftRailCollapsed = !this.LeftRailCollapsed;
    this.saveSettingSafe(SETTING_LEFT_RAIL_COLLAPSED, this.LeftRailCollapsed ? '1' : '0');
    this.cdr.detectChanges();
  }

  public OpenConnectedDrive(accountId: string, folderPrefix = ''): void {
    this.closeMobileNavOnSelection();
    this.SelectedDriveId = accountId;
    this.DriveFolderPrefix = folderPrefix;
    this.SelectedCollectionId = null;
    this.ActiveArtifactId = null;
    this.ActivePageId = null;
    this.ActiveElementId = null;
    this.IsFullCanvasOpen = false;
    if (this.SurfaceMode === 'hub') {
      this.HubTab = 'drives';
    } else {
      this.NavigatorSection = 'drive';
    }
    this.emitWorkspaceState();
    this.cdr.detectChanges();
  }

  public OnDrivePrefixChange(prefix: string): void {
    this.DriveFolderPrefix = prefix;
    this.emitWorkspaceState();
    this.cdr.detectChanges();
  }

  public OnDriveBackRequested(): void {
    this.SelectedDriveId = null;
    this.DriveFolderPrefix = '';
    this.emitWorkspaceState();
    this.cdr.detectChanges();
  }

  public OpenArtifactStudio(
    artifactId: string,
    options?: {
      fullCanvas?: boolean;
      versionNumber?: number;
      forceNavigatorSplit?: boolean;
      pageId?: string | null;
      elementId?: string | null;
    },
  ): void {
    this.invalidateWorkspaceIfScopeChanged(this.getPosterScopeKey());
    this.SplitMobileShowList = false;
    const isSameArtifact = UUIDsEqual(this.ActiveArtifactId, artifactId);
    this.ActiveArtifactId = artifactId;
    this.ActiveVersionNumber = options?.versionNumber;
    if (!isSameArtifact) {
      this.ActivePageId = options?.pageId?.trim() || null;
      this.ActiveElementId = options?.elementId?.trim() || null;
    } else {
      if (options?.pageId !== undefined) {
        this.ActivePageId = options.pageId?.trim() || null;
      }
      if (options?.elementId !== undefined) {
        this.ActiveElementId = options.elementId?.trim() || null;
      }
    }
    this.offPageActiveItem = null;

    const openInFullCanvas = options?.forceNavigatorSplit
      ? false
      : options?.fullCanvas !== undefined
        ? options.fullCanvas
        : this.PreferredItemViewMode === 'full';

    if (openInFullCanvas) {
      this.FullCanvasOriginMode = this.SurfaceMode;
      this.IsFullCanvasOpen = true;
    } else {
      this.IsFullCanvasOpen = false;
      this.SurfaceMode = 'navigator';
      if (this.NavigatorSection === 'drive') {
        this.NavigatorSection = 'all';
        this.SelectedDriveId = null;
      }
    }

    if (!this.AllItems.some((i) => UUIDsEqual(i.Id, artifactId))) {
      void this.hydrateActiveArtifactIfMissing(artifactId);
    }

    this.emitWorkspaceState();
    this.cdr.detectChanges();
  }

  public ExitFullCanvasToOrigin(): void {
    this.IsFullCanvasOpen = false;
    if (this.FullCanvasOriginMode === 'hub') {
      this.ActiveArtifactId = null;
      this.ActiveVersionNumber = undefined;
      this.ActivePageId = null;
      this.ActiveElementId = null;
      this.offPageActiveItem = null;
    }
    this.SurfaceMode = this.FullCanvasOriginMode;
    this.emitWorkspaceState();
    this.cdr.detectChanges();
  }

  public SwitchFullCanvasToSplitNavigator(): void {
    if (!this.ActiveArtifactId) return;
    this.IsFullCanvasOpen = false;
    this.SurfaceMode = 'navigator';
    this.PreferredItemViewMode = 'split';
    this.saveSettingSafe(SETTING_ITEM_VIEW_MODE, 'split');
    if (this.NavigatorSection === 'drive') {
      this.NavigatorSection = 'all';
      this.SelectedDriveId = null;
    }
    this.emitWorkspaceState();
    this.cdr.detectChanges();
  }

  public CloseSplitStudio(): void {
    this.ActiveArtifactId = null;
    this.ActiveVersionNumber = undefined;
    this.ActivePageId = null;
    this.ActiveElementId = null;
    this.IsFullCanvasOpen = false;
    this.SurfaceMode = 'hub';
    this.saveSettingSafe(SETTING_SURFACE_MODE, 'hub');
    this.emitWorkspaceState();
    this.cdr.detectChanges();
  }

  public ToggleStudioMaximize(): void {
    if (!this.ActiveArtifactId) return;
    if (this.IsFullCanvasOpen) {
      this.SwitchFullCanvasToSplitNavigator();
    } else {
      this.FullCanvasOriginMode = this.SurfaceMode;
      this.IsFullCanvasOpen = true;
      this.PreferredItemViewMode = 'full';
      this.saveSettingSafe(SETTING_ITEM_VIEW_MODE, 'full');
      this.emitWorkspaceState();
      this.cdr.detectChanges();
    }
  }

  public SetSearchQuery(value: string): void {
    this.SearchQuery = value;
    if (this.SurfaceMode === 'hub' && this.HubTab === 'overview' && value.trim().length > 0) {
      this.HubTab = 'all';
    }
    this.emitWorkspaceState();
    this.cdr.detectChanges();
  }

  public SetCategoryFilter(category: LibraryCategoryFilter): void {
    this.CategoryFilter = category;
    this.FilterPanelValues = { ...this.FilterPanelValues, category };
    if (this.SurfaceMode === 'hub' && this.HubTab === 'overview' && category !== 'all') {
      this.HubTab = 'all';
    }
    this.emitWorkspaceState();
    this.cdr.detectChanges();
  }

  public OnFilterValuesChange(values: MJFilterPanelComponent['Values']): void {
    this.FilterPanelValues = values;
    const rawCat = values['category'];
    const rawOwn = values['ownership'];
    const allowedCategories = new Set(
      (this.FilterFields.find((f) => f.key === 'category')?.chipOptions ?? []).map((opt) => String(opt.value)),
    );
    const allowedOwnerships = new Set(
      (this.FilterFields.find((f) => f.key === 'ownership')?.chipOptions ?? []).map((opt) => String(opt.value)),
    );
    const cat: LibraryCategoryFilter =
      typeof rawCat === 'string' && allowedCategories.has(rawCat)
        ? (rawCat as LibraryCategoryFilter)
        : 'all';
    const own: LibraryOwnershipFilter =
      typeof rawOwn === 'string' && allowedOwnerships.has(rawOwn)
        ? (rawOwn as LibraryOwnershipFilter)
        : 'all';
    this.CategoryFilter = cat;
    this.OwnershipFilter = own;
    if (this.SurfaceMode === 'hub' && this.HubTab === 'overview' && (cat !== 'all' || own !== 'all')) {
      this.HubTab = 'all';
    }
    this.emitWorkspaceState();
    this.cdr.detectChanges();
  }

  public ResetFilters(): void {
    this.CategoryFilter = 'all';
    this.OwnershipFilter = 'all';
    this.FilterPanelValues = { category: 'all', ownership: 'all' };
    this.emitWorkspaceState();
    this.cdr.detectChanges();
  }

  public SetListStyle(key: string): void {
    const style: LibraryListStyle = key === 'list' ? 'list' : 'cards';
    this.ListStyle = style;
    this.saveSettingSafe(SETTING_LIST_STYLE, style);
    this.cdr.detectChanges();
  }

  // ===========================================================================
  // Creation, Sharing, Starring, Drag-Drop & Collection Actions
  // ===========================================================================

  public OpenCreateBlankDialog(kind: LibraryStarterKind = 'document'): void {
    if (kind === 'video_production' || kind === 'audio_production' || kind === 'image_production') {
      this.OpenCreateMediaDialog(kind);
      return;
    }
    this.CreateDialogTab = 'blank';
    this.CreateDialogStarter = kind;
    this.DefaultSynthesisArtifactIds = [];
    this.IsCreateDialogOpen = true;
    this.cdr.detectChanges();
  }

  public OpenCreateMediaDialog(
    kind: 'video_production' | 'audio_production' | 'image_production' = 'video_production',
  ): void {
    this.CreateDialogTab = 'media';
    this.CreateDialogStarter = kind;
    this.DefaultSynthesisArtifactIds = [];
    this.IsCreateDialogOpen = true;
    this.cdr.detectChanges();
  }

  public IsTransferDialogOpen = false;
  public TransferDialogMode: 'import' | 'export' = 'import';

  public OpenTransferDialog(mode: 'import' | 'export'): void {
    this.TransferDialogMode = mode;
    this.IsTransferDialogOpen = true;
    this.cdr.detectChanges();
  }

  public OnTransferCompleted(): void {
    void this.ReloadWorkspaceData();
  }

  public OpenUploadConvertDialog(): void {
    this.CreateDialogTab = 'upload';
    this.DefaultSynthesisArtifactIds = [];
    this.IsCreateDialogOpen = true;
    this.cdr.detectChanges();
  }

  public OpenSynthesizeDialog(sourceArtifactIds?: ReadonlyArray<string>): void {
    this.CreateDialogTab = 'synthesize';
    if (sourceArtifactIds && sourceArtifactIds.length > 0) {
      this.DefaultSynthesisArtifactIds = Array.from(sourceArtifactIds);
    } else if (this.SelectedCollectionId) {
      this.DefaultSynthesisArtifactIds = this.FilteredItems.map((i) => i.Id);
    } else if (this.ActiveArtifactId) {
      this.DefaultSynthesisArtifactIds = [this.ActiveArtifactId];
    } else {
      this.DefaultSynthesisArtifactIds = [];
    }
    this.IsCreateDialogOpen = true;
    this.cdr.detectChanges();
  }

  public async OnArtifactCreated(result: CreatedLibraryArtifactResult): Promise<void> {
    this.IsCreateDialogOpen = false;
    if (result.OpenInVideoStudio) {
      await this.ReloadWorkspaceData();
      this.OnViewerNavigationRequest({
        appName: 'Media Studio',
        navItemName: 'Productions',
        queryParams: {
          production: result.Artifact.ID,
          produce: '1',
        },
      });
      return;
    }
    this.OpenArtifactStudio(result.Artifact.ID, {
      fullCanvas: true,
    });
    await this.ReloadWorkspaceData();
  }

  public async OnArtifactSynthesized(result: SynthesizeArtifactFromSourcesResult): Promise<void> {
    this.IsCreateDialogOpen = false;
    this.OpenArtifactStudio(result.ArtifactID, {
      fullCanvas: true,
    });
    await this.ReloadWorkspaceData();
  }

  public async OnRemoteDriveArtifactConverted(event: { ArtifactId: string; VersionNumber: number }): Promise<void> {
    this.OpenArtifactStudio(event.ArtifactId, {
      fullCanvas: true,
    });
    await this.ReloadWorkspaceData();
  }

  public ToggleStar(item: LibraryItemSummary, event?: MouseEvent): void {
    event?.stopPropagation();
    const norm = NormalizeUUID(item.Id);
    if (this.StarredArtifactIds.has(norm)) {
      this.StarredArtifactIds.delete(norm);
      item.IsStarred = false;
    } else {
      this.StarredArtifactIds.add(norm);
      item.IsStarred = true;
    }
      this.cachedFilteredItemsSource = null;
      this.saveSettingSafe(SETTING_STARRED_IDS, JSON.stringify(Array.from(this.StarredArtifactIds)));
    this.cdr.detectChanges();
  }

  public ToggleCollectionExpand(node: LibraryCollectionNode, event?: MouseEvent): void {
    event?.stopPropagation();
    const norm = NormalizeUUID(node.Id);
    if (this.ExpandedCollectionIds.has(norm)) {
      this.ExpandedCollectionIds.delete(norm);
    } else {
      this.ExpandedCollectionIds.add(norm);
    }
    this.cdr.detectChanges();
  }

  public IsCollectionExpanded(collectionId: string): boolean {
    return this.ExpandedCollectionIds.has(NormalizeUUID(collectionId));
  }

  public OpenNewCollectionModal(parent?: LibraryCollectionNode, event?: MouseEvent): void {
    event?.stopPropagation();
    this.closeMobileNavOnSelection();
    this.EditingCollectionEntity = undefined;
    this.ParentCollectionForNew = parent?.Entity;
    this.IsCollectionFormOpen = true;
    this.cdr.detectChanges();
  }

  public OpenEditCollectionModal(node: LibraryCollectionNode, event?: MouseEvent): void {
    event?.stopPropagation();
    this.closeMobileNavOnSelection();
    this.EditingCollectionEntity = node.Entity;
    this.ParentCollectionForNew = undefined;
    this.IsCollectionFormOpen = true;
    this.cdr.detectChanges();
  }

  public OpenShareCollectionModal(node: LibraryCollectionNode, event?: MouseEvent): void {
    event?.stopPropagation();
    this.closeMobileNavOnSelection();
    this.SharingCollectionEntity = node.Entity;
    this.SharingCollectionPerm = this.collectionPermByColId.get(NormalizeUUID(node.Id)) ?? null;
    this.IsCollectionShareOpen = true;
    this.cdr.detectChanges();
  }

  public async DeleteCollection(node: LibraryCollectionNode, event?: MouseEvent): Promise<void> {
    event?.stopPropagation();
    const confirmed = await this.confirmService.ConfirmDelete({
      title: 'Delete Collection',
      message: `Delete collection "${node.Name}"?`,
      detail: 'Items inside the collection remain safe in your Library.',
    });
    if (!confirmed) return;

    try {
      const deleted = await node.Entity.Delete();
      if (!deleted) {
        throw new Error(node.Entity.LatestResult?.Message || 'Failed to delete collection.');
      }
      if (UUIDsEqual(this.SelectedCollectionId, node.Id)) {
        this.SelectedCollectionId = null;
        this.NavigatorSection = 'all';
      }
      this.notifications.CreateSimpleNotification(`Deleted "${node.Name}"`, 'success', 2500);
      await this.ReloadWorkspaceData();
    } catch (err) {
      this.notifications.CreateSimpleNotification(
        err instanceof Error ? err.message : 'Could not delete collection.',
        'error',
        4000,
      );
    }
  }

  public async OnCollectionSaved(saved: MJCollectionEntity): Promise<void> {
    this.IsCollectionFormOpen = false;
    await this.ReloadWorkspaceData();
    if (saved?.ID) {
      this.OpenCollectionById(saved.ID);
    }
  }

  /** Deep-linked artifacts may be hydrated outside the current Library page. */
  private resolveViewerItem(id: string): LibraryItemSummary | null {
    return UUIDsEqual(this.ActiveArtifactId, id)
      ? this.ActiveItem
      : this.AllItems.find(item => UUIDsEqual(item.Id, id)) ?? null;
  }

  public OpenShareArtifactModal(itemOrId: LibraryItemSummary | string, event?: MouseEvent): void {
    event?.stopPropagation();
    const item =
      typeof itemOrId === 'string'
        ? this.resolveViewerItem(itemOrId)
        : itemOrId;
    if (!item) return;
    this.SharingArtifactEntity = item.ArtifactEntity;
    this.IsArtifactShareOpen = true;
    this.cdr.detectChanges();
  }

  public OpenSaveToCollectionModal(
    request: { artifactId: string; excludedCollectionIds: string[] },
    event?: MouseEvent,
  ): void {
    event?.stopPropagation();
    const item = this.resolveViewerItem(request.artifactId);
    if (!item || !item.LatestVersionId) return;
    this.SaveToCollectionArtifact = item;
    this.SaveToCollectionExcludedIds = request.excludedCollectionIds;
    this.IsSaveToCollectionOpen = true;
    this.cdr.detectChanges();
  }

  public OpenExportToDriveModal(
    item: LibraryItemSummary | null,
    event?: MouseEvent,
    versionNumber?: number,
  ): void {
    event?.stopPropagation();
    if (!item) return;
    this.ExportingItem = item;
    this.ExportingVersionNumber =
      versionNumber ??
      (UUIDsEqual(this.ActiveArtifactId, item.Id) && this.ActiveVersionNumber != null
        ? this.ActiveVersionNumber
        : item.LatestVersionNumber);
    this.IsExportDriveDialogOpen = true;
    this.cdr.detectChanges();
  }

  public async RemoveItemFromCurrentCollection(item: LibraryItemSummary, event?: MouseEvent): Promise<void> {
    event?.stopPropagation();
    if (!this.SelectedCollectionId) return;
    const normCol = NormalizeUUID(this.SelectedCollectionId);
    const normArt = NormalizeUUID(item.Id);

    const linkIds = new Set<string>(
      this.collectionLinksByCollectionAndArtifact?.get(`${normCol}:${normArt}`) ?? [],
    );
    if (item.LatestVersionId) {
      const latestKey = `${normCol}:${NormalizeUUID(item.LatestVersionId)}`;
      const latestLink = this.collectionLinksByCollectionAndVersion.get(latestKey);
      if (latestLink) {
        linkIds.add(latestLink);
      }
    }

    // Fallback DB lookup when the item was linked under an earlier version (v1) after v2+ was created
    if (linkIds.size === 0 && this.EffectiveUser) {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const verRes = await rv.RunView<{ ID: string }>(
        {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ArtifactID='${EscapeSQLString(item.Id)}'`,
          Fields: ['ID'],
          IgnoreMaxRows: true,
          ResultType: 'simple',
        },
        this.EffectiveUser,
      );
      const versionIds = (verRes.Success ? verRes.Results ?? [] : [])
        .map((r) => r.ID)
        .filter((id): id is string => Boolean(id));
      if (versionIds.length > 0) {
        const linkRes = await rv.RunView<{ ID: string }>(
          {
            EntityName: 'MJ: Collection Artifacts',
            ExtraFilter: `CollectionID='${EscapeSQLString(this.SelectedCollectionId)}' AND ArtifactVersionID IN (${SqlUuidInList(versionIds)})`,
            Fields: ['ID'],
            IgnoreMaxRows: true,
            ResultType: 'simple',
          },
          this.EffectiveUser,
        );
        for (const row of linkRes.Success ? linkRes.Results ?? [] : []) {
          if (row.ID) {
            linkIds.add(row.ID);
          }
        }
      }
    }

    if (linkIds.size === 0) return;

    try {
      for (const linkId of linkIds) {
        const entity = await this.ProviderToUse.GetEntityObject<MJCollectionArtifactEntity>(
          'MJ: Collection Artifacts',
          this.EffectiveUser,
        );
        const loaded = await entity.Load(linkId);
        if (!loaded) {
          this.notifications.CreateSimpleNotification(
            entity.LatestResult?.Message || `Could not locate "${item.Name}" link in collection.`,
            'error',
            4000,
          );
          return;
        }
        const deleted = await entity.Delete();
        if (!deleted) {
          this.notifications.CreateSimpleNotification(
            entity.LatestResult?.Message || `Failed to remove "${item.Name}" from collection.`,
            'error',
            4000,
          );
          return;
        }
      }
      this.notifications.CreateSimpleNotification(
        `Removed "${item.Name}" from collection`,
        'info',
        2500,
      );
      await this.ReloadWorkspaceData();
    } catch (err) {
      this.notifications.CreateSimpleNotification(
        err instanceof Error ? err.message : 'Failed to remove item from collection.',
        'error',
        4000,
      );
    }
  }

  // Drag and drop item -> collection
  public OnItemDragStart(item: LibraryItemSummary, event: DragEvent): void {
    this.DraggingItemId = item.Id;
    event.dataTransfer?.setData('text/plain', item.Id);
  }

  public OnItemDragEnd(): void {
    this.DraggingItemId = null;
    this.DragOverCollectionId = null;
  }

  public OnCollectionDragOver(node: LibraryCollectionNode, event: DragEvent): void {
    if (!this.DraggingItemId || !node.CanEdit) return;
    event.preventDefault();
    this.DragOverCollectionId = node.Id;
  }

  public async OnCollectionDrop(node: LibraryCollectionNode, event: DragEvent): Promise<void> {
    event.preventDefault();
    const itemId = this.DraggingItemId || event.dataTransfer?.getData('text/plain') || null;
    this.DraggingItemId = null;
    this.DragOverCollectionId = null;
    if (!itemId || !node.CanEdit) return;

    const item = this.AllItems.find((i) => UUIDsEqual(i.Id, itemId));
    if (!item || !item.LatestVersionId) return;
    if (item.CollectionIds.some((cid) => UUIDsEqual(cid, node.Id))) {
      this.notifications.CreateSimpleNotification(`"${item.Name}" is already in "${node.Name}"`, 'info', 2500);
      return;
    }

    try {
      const link = await this.ProviderToUse.GetEntityObject<MJCollectionArtifactEntity>(
        'MJ: Collection Artifacts',
        this.EffectiveUser,
      );
      link.CollectionID = node.Id;
      link.ArtifactVersionID = item.LatestVersionId;
      const saved = await link.Save();
      if (!saved) {
        this.notifications.CreateSimpleNotification(
          link.LatestResult?.Message || `Could not add "${item.Name}" to "${node.Name}".`,
          'error',
          4000,
        );
        return;
      }
      this.notifications.CreateSimpleNotification(`Added "${item.Name}" to "${node.Name}"`, 'success', 2500);
      await this.ReloadWorkspaceData();
    } catch (err) {
      this.notifications.CreateSimpleNotification(
        err instanceof Error ? err.message : 'Could not add item to collection.',
        'error',
        4000,
      );
    }
  }

  // Viewer panel outbound link routing
  public OnViewerOpenEntityRecord(event: { entityName: string; compositeKey: CompositeKey }): void {
    this.HostNavigate.emit({
      Kind: 'entity-record',
      EntityName: event.entityName,
      CompositeKey: event.compositeKey,
    });
  }

  public OnViewerVersionSaved(event: ArtifactVersionSavedEvent): void {
    const idx = this.AllItems.findIndex((i) => UUIDsEqual(i.Id, event.ArtifactID));
    if (idx < 0) {
      return;
    }
    const existing = this.AllItems[idx];
    const parsedConfig = ParseArtifactVersionConfiguration(event.Configuration);
    const allTypes = ArtifactMetadataEngine.Instance.ArtifactTypes ?? [];
    const typeEntity = allTypes.find((t) => UUIDsEqual(t.ID, existing.TypeId)) ?? existing.TypeName;
    const thumbPolicy = ResolveArtifactTypeThumbnailPolicy(typeEntity, allTypes, existing.DriverClass);
    const allowPreview = thumbPolicy.Enabled && thumbPolicy.Mode === 'Rendered';
    const nextSnapshot = allowPreview
      ? event.PreviewSnapshot ?? parsedConfig?.previewSnapshot ?? existing.PreviewSnapshot ?? null
      : null;
    const nextThumb = allowPreview
      ? event.ThumbnailDataUrl ?? parsedConfig?.thumbnailDataUrl ?? existing.ThumbnailDataUrl ?? null
      : null;
    const nextPosterFileId =
      event.Configuration !== undefined
        ? GetPosterFileIdFromConfig(event.Configuration)
        : existing.PosterFileId ?? null;
    const nextPosterUrl = this.getFreshCachedPosterUrl(nextPosterFileId);
    const updated: LibraryItemSummary = {
      ...existing,
      LatestVersionId: event.VersionID ?? existing.LatestVersionId,
      LatestVersionNumber: Math.max(existing.LatestVersionNumber, event.VersionNumber),
      VersionCount: Math.max(existing.VersionCount, event.VersionNumber),
      PreviewSnapshot: nextSnapshot,
      ThumbnailDataUrl: nextThumb,
      PosterFileId: nextPosterFileId,
      PosterUrl: nextPosterUrl,
      ThumbnailPolicyMode: thumbPolicy.Mode,
      UpdatedAt: event.UpdatedAt,
    };
    this.AllItems = [
      ...this.AllItems.slice(0, idx),
      updated,
      ...this.AllItems.slice(idx + 1),
    ];
    if (this.ShowCardThumbnails && nextPosterFileId && !nextPosterUrl) {
      void this.resolvePosterThumbnailsForItems([updated]);
    }
    this.cdr.detectChanges();
  }

  /**
   * Handles 1-Click Connected Drive Round-Trip Sync (`push` / `pull`) triggered from
   * `ArtifactViewerPanelComponent`'s header sync controls (§6.1).
   */
  public async OnConnectedDriveSyncRequested(event: {
    artifactId: string;
    versionId?: string;
    direction: 'push' | 'pull';
  }): Promise<void> {
    if (this.IsDriveSyncing || !this.EffectiveUser) {
      return;
    }
    const user = this.EffectiveUser;
    const provider = this.ProviderToUse;
    const storageOverride = this.StorageClientOverride ?? undefined;
    this.IsDriveSyncing = true;
    this.cdr.detectChanges();

    try {
      if (event.direction === 'push') {
        try {
          const pushed = await this.creationService.PushVersionToConnectedDrive({
            ArtifactID: event.artifactId,
            VersionID: event.versionId ?? null,
            CurrentUser: user,
            Provider: provider,
            StorageClientOverride: storageOverride,
          });
          const pushLosses = pushed.Losses ?? [];
          const pushWarnings = pushed.Warnings ?? [];
          const pushNote = this.formatConversionDiagnosticSummary(pushWarnings, pushLosses);
          this.notifications.CreateSimpleNotification(
            pushNote
              ? `Pushed v${pushed.VersionNumber} to Connected Drive (${pushed.ObjectPath}) — ${pushNote}`
              : `Pushed v${pushed.VersionNumber} to Connected Drive (${pushed.ObjectPath})`,
            pushLosses.length > 0 ? 'warning' : 'success',
            pushLosses.length > 0 ? 5500 : 3500,
          );
          this.RefreshViewerSubject.next({
            artifactId: pushed.ArtifactID,
            versionNumber: pushed.VersionNumber,
          });
        } catch (err) {
          if (err instanceof RemoteDriveConflictError) {
            const confirmed = await this.confirmService.Confirm({
              title: 'Connected Drive File Changed',
              message: `${err.message} Overwrite the remote Connected Drive copy with this MJ version?`,
              confirmText: 'Overwrite Remote',
              cancelText: 'Cancel',
              type: 'warning',
            });
            if (confirmed) {
              const forced = await this.creationService.PushVersionToConnectedDrive({
                ArtifactID: event.artifactId,
                VersionID: event.versionId ?? null,
                ForceOverwrite: true,
                CurrentUser: user,
                Provider: provider,
                StorageClientOverride: storageOverride,
              });
              const forcedNote = this.formatConversionDiagnosticSummary(forced.Warnings, forced.Losses);
              this.notifications.CreateSimpleNotification(
                forcedNote
                  ? `Overwrote remote Connected Drive copy (${forced.ObjectPath}) — ${forcedNote}`
                  : `Overwrote remote Connected Drive copy (${forced.ObjectPath})`,
                (forced.Losses?.length ?? 0) > 0 ? 'warning' : 'success',
                (forced.Losses?.length ?? 0) > 0 ? 5500 : 3500,
              );
              this.RefreshViewerSubject.next({
                artifactId: forced.ArtifactID,
                versionNumber: forced.VersionNumber,
              });
            }
            return;
          }
          throw err;
        }
        return;
      }

      let pulled;
      try {
        pulled = await this.creationService.PullLatestFromConnectedDriveAsNewVersion({
          ArtifactID: event.artifactId,
          VersionID: event.versionId ?? null,
          CurrentUser: user,
          Provider: provider,
          StorageClientOverride: storageOverride,
        });
      } catch (err) {
        if (err instanceof LossyConversionConfirmationError) {
          const lossList = err.Losses.slice(0, 3)
            .map((l) => `• ${l.Message}`)
            .join('\n');
          const confirmed = await this.confirmService.Confirm({
            title: 'Lossy Diagram Conversion',
            message: `${err.message}${lossList ? `\n\n${lossList}` : ''}`,
            confirmText: 'Replace with Conversion',
            cancelText: 'Cancel',
            type: 'warning',
          });
          if (!confirmed) {
            return;
          }
          pulled = await this.creationService.PullLatestFromConnectedDriveAsNewVersion({
            ArtifactID: event.artifactId,
            VersionID: event.versionId ?? null,
            AcceptLosses: true,
            CurrentUser: user,
            Provider: provider,
            StorageClientOverride: storageOverride,
          });
        } else {
          throw err;
        }
      }
      this.ActiveVersionNumber = pulled.NewVersionNumber;
      const pullNote = this.formatConversionDiagnosticSummary(pulled.Warnings, pulled.Losses);
      this.notifications.CreateSimpleNotification(
        pullNote
          ? `Pulled Connected Drive update as v${pulled.NewVersionNumber} — ${pullNote}`
          : `Pulled Connected Drive update as v${pulled.NewVersionNumber} (comparing v${pulled.PreviousVersionNumber} vs v${pulled.NewVersionNumber})`,
        (pulled.Losses?.length ?? 0) > 0 ? 'warning' : 'success',
        (pulled.Losses?.length ?? 0) > 0 ? 5500 : 4000,
      );
      await this.ReloadWorkspaceData();
      this.RefreshViewerSubject.next({
        artifactId: pulled.ArtifactID,
        versionNumber: pulled.NewVersionNumber,
      });
      const panel = this.IsFullCanvasOpen ? this.FullCanvasViewerPanel : this.SplitViewerPanel;
      if (panel) {
        await panel.OpenVersionCompare(pulled.PreviousVersionNumber, pulled.NewVersionNumber);
      }
    } catch (err) {
      this.notifications.CreateSimpleNotification(
        err instanceof Error ? err.message : 'Connected Drive sync failed.',
        'error',
        4500,
      );
    } finally {
      this.IsDriveSyncing = false;
      this.cdr.detectChanges();
    }
  }

  private formatConversionDiagnosticSummary(
    warnings?: readonly LibraryConversionDiagnostic[],
    losses?: readonly LibraryConversionDiagnostic[],
  ): string {
    const lossCount = losses?.length ?? 0;
    const warnCount = warnings?.length ?? 0;
    if (lossCount === 0 && warnCount === 0) return '';
    const parts: string[] = [];
    if (lossCount > 0) parts.push(`${lossCount} loss(es)`);
    if (warnCount > 0) parts.push(`${warnCount} warning(s)`);
    const sample = (losses?.[0] ?? warnings?.[0])?.Message;
    return sample ? `${parts.join(', ')}: ${sample}` : parts.join(', ');
  }

  public OnViewerNavigateToLink(event: {
    type: 'conversation' | 'collection';
    id: string;
    artifactId?: string;
    versionNumber?: number;
  }): void {
    if (event.type === 'collection') {
      this.OpenCollectionById(event.id);
      if (event.artifactId) {
        this.OpenArtifactStudio(event.artifactId, {
          forceNavigatorSplit: true,
          versionNumber: event.versionNumber,
        });
      }
      return;
    }
    this.HostNavigate.emit({
      Kind: 'conversation',
      ConversationId: event.id,
      ArtifactId: event.artifactId,
      VersionNumber: event.versionNumber,
    });
  }

  public OnViewerNavigationRequest(event: NavigationRequest): void {
    this.HostNavigate.emit({
      Kind: 'navigation-request',
      NavigationRequest: event,
    });
  }

  // ===========================================================================
  // Data Loading
  // ===========================================================================

  /** Explicit refreshes, including those after mutations, always read fresh workspace data. */
  public ReloadWorkspaceData(): Promise<void> {
    return this.loadWorkspaceData(false);
  }

  private async loadWorkspaceData(initialOpen: boolean): Promise<void> {
    const requestScope = this.getPosterScopeKey();
    const priorScope = this.lastWorkspaceScopeKey ?? this.lastPosterScopeKey ?? null;
    if (priorScope !== null && priorScope !== requestScope) {
      // Scope changed before ngDoCheck ran: purge old principal items/dialogs synchronously
      // without scheduling a duplicate microtask reload since we are loading right now.
      this.invalidateWorkspaceForScopeChange(requestScope, false);
    }
    const generation = ++this.reloadGeneration;
    const user = this.EffectiveUser;
    if (!user) {
      this.IsLoading = false;
      this.LoadComplete.emit();
      return;
    }

    this.IsLoading = true;
    this.IsLoadingMore = false;
    this.IsStreamingSharedPermissions = false;
    this.LoadError = null;
    this.LoadMoreError = null;
    let emittedInitialCompletion = false;

    try {
      const md = this.ProviderToUse;
      const environmentId = this.EffectiveEnvironmentId;
      const pageSize = this.ArtifactPageSize;
      const stillCurrent = () => !this.isReloadStale(generation, requestScope);

      const rv = RunView.FromMetadataProvider(md);
      const firstPage = async () => {
        const warm = initialOpen ? await this.prefetch.Take(md, user, environmentId, pageSize) : null;
        if (!stillCurrent()) return null;
        return warm ?? LoadLibraryFirstPage(rv, user, environmentId, pageSize);
      };
      if (!initialOpen) {
        this.hydratedPreviewVersionIds?.clear();
        this.inFlightPreviewVersionIds?.clear();
        this.pendingPreviewVersionIds?.clear();
        this.lazyHydratedPosterItemIds?.clear();
        this.versionConfigCache?.clear();
        this.resetCardIntersectionObserver();
      }
      const [, initial, drives] = await Promise.all([
        ArtifactMetadataEngine.Instance.Config(false, user, md),
        firstPage(),
        this.loadConnectedDrives(user),
      ]);
      if (!initial || !stillCurrent()) return;
      const artifactTypes = ArtifactMetadataEngine.Instance.ArtifactTypes;

      const grants = this.collectionGrants(initial.Scoped, user);
      const readableIds = await this.resolveAdditionalReadAccess(initial.Scoped, user, grants);
      if (!stillCurrent()) return;

      // Publish one generation together, including the cursors that the next Load More will use.
      this.ConnectedDrives = drives;
      this.engineReadableArtifactIds = readableIds;
      this.cachedWorkspaceRecords = initial.Scoped;
      this.ownedArtifactOffset = initial.OwnedArtifactOffset;
      this.directSharedArtifactOffset = initial.DirectSharedArtifactOffset;
      this.allDirectSharedArtIds = initial.AllDirectSharedArtIds;
      this.LoadedArtifactCount = initial.Scoped.Artifacts.length;
      this.TotalArtifactCount = initial.TotalArtifactCount;
      this.hydrateWorkspaceViewModels({ user, artifactTypes, ...initial.Scoped }, grants, requestScope);
      void this.ReloadProjects();
      void this.loadProjectsForLoadedArtifacts();

      if (this.pendingExternalParams) {
        const pending = this.pendingExternalParams;
        this.pendingExternalParams = null;
        this.applyRouteParamsInternal(pending);
      }

      if (this.ActiveArtifactId && !this.AllItems.some((i) => UUIDsEqual(i.Id, this.ActiveArtifactId))) {
        void this.hydrateActiveArtifactIfMissing(this.ActiveArtifactId);
      } else {
        this.offPageActiveItem = null;
      }

      const hasRemainingPermissionPages = initial.RemainingPermOffsets.length > 0;

      // Unblock first render as soon as Page 0 owned + shared items are hydrated
      this.IsLoading = false;
      this.IsStreamingSharedPermissions = hasRemainingPermissionPages;
      emittedInitialCompletion = true;
      this.LoadComplete.emit();
      this.emitWorkspaceState();
      this.notifyViewCheck();

      if (hasRemainingPermissionPages) {
        await this.loadRemainingSharedPermissionPages({
          rv,
          user,
          artifactTypes,
          generation,
          requestScope,
          remainingPermOffsets: initial.RemainingPermOffsets,
          ownedTotal: initial.OwnedTotal,
          ownedArtNormIds: initial.OwnedArtNormIds,
          checkedDirectSharedNormIds: initial.CheckedDirectSharedNormIds,
        });
      }

      await this.loadSharingEntries(rv, user, generation, requestScope);
    } catch (err) {
      if (!this.isReloadStale(generation)) {
        this.LoadError = err instanceof Error ? err.message : 'Failed to load Library items.';
      }
    } finally {
      if (!this.isReloadStale(generation)) {
        this.IsLoading = false;
        this.IsStreamingSharedPermissions = false;
        if (!emittedInitialCompletion) {
          this.LoadComplete.emit();
        }
        this.emitWorkspaceState();
        this.notifyViewCheck();
      }
    }
  }

  /**
   * Loads the next page (`ArtifactPageSize = 200`) of user-accessible artifacts and their scoped
   * version rows without re-querying all collections or truncating large libraries.
   */
  public async LoadMoreArtifacts(): Promise<void> {
    const requestScope = this.getPosterScopeKey();
    if (this.invalidateWorkspaceIfScopeChanged(requestScope)) {
      return;
    }
    if (!this.CanLoadMore) {
      return;
    }
    const user = this.EffectiveUser;
    if (!user) {
      return;
    }

    const generation = this.reloadGeneration;
    const ownedOffsetSnapshot = this.ownedArtifactOffset;
    const directOffsetSnapshot = this.directSharedArtifactOffset;
    this.IsLoadingMore = true;
    this.LoadMoreError = null;
    try {
      const md = this.ProviderToUse;
      const rv = RunView.FromMetadataProvider(md);
      const safeEnvId = EscapeSQLString(this.EffectiveEnvironmentId);
      const safeUserId = EscapeSQLString(user.ID);
      const targetEnvNorm = NormalizeUUID(this.EffectiveEnvironmentId);
      const envFilter = `EnvironmentID='${safeEnvId}'`;
      const visibleFilter = `(Visibility IS NULL OR Visibility <> 'System Only')`;
      const pageSize = this.ArtifactPageSize > 0 ? this.ArtifactPageSize : DEFAULT_LIBRARY_PAGE_SIZE;

      const hasRemainingDirectShared =
        Array.isArray(this.allDirectSharedArtIds) &&
        directOffsetSnapshot < this.allDirectSharedArtIds.length;
      const nextDirectSlice = hasRemainingDirectShared
        ? this.allDirectSharedArtIds.slice(directOffsetSnapshot, directOffsetSnapshot + pageSize)
        : [];

      const pageQueries: RunViewParams[] = [
        {
          EntityName: 'MJ: Artifacts',
          ExtraFilter: `${envFilter} AND ${visibleFilter} AND UserID='${safeUserId}'`,
          OrderBy: '__mj_UpdatedAt DESC, ID DESC',
          StartRow: ownedOffsetSnapshot,
          MaxRows: pageSize,
          ResultType: 'entity_object',
        },
      ];
      for (const chunk of ChunkIds(nextDirectSlice)) {
        pageQueries.push({
          EntityName: 'MJ: Artifacts',
          ExtraFilter: `${envFilter} AND ${visibleFilter} AND UserID <> '${safeUserId}' AND ID IN (${SqlUuidInList(chunk)})`,
          OrderBy: '__mj_UpdatedAt DESC, ID DESC',
          StartRow: 0,
          MaxRows: chunk.length,
          ResultType: 'entity_object',
        });
      }

      const pageBatch = await rv.RunViews(pageQueries, user);
      if (this.isReloadStale(generation, requestScope)) {
        return;
      }
      AssertRunViewsSucceeded(pageBatch);
      const [nextArtRes, ...directArtResList] = pageBatch;
      const nextOwnedArtifacts = ((nextArtRes?.Results ?? []) as MJArtifactEntity[]).filter(
        (a) => !a.EnvironmentID || NormalizeUUID(a.EnvironmentID) === targetEnvNorm,
      );
      const nextDirectArtifacts: MJArtifactEntity[] = [];
      for (const directRes of directArtResList) {
        if (directRes?.Results) {
          for (const art of directRes.Results as MJArtifactEntity[]) {
            if (!art.EnvironmentID || NormalizeUUID(art.EnvironmentID) === targetEnvNorm) {
              nextDirectArtifacts.push(art);
            }
          }
        }
      }
      const nextArtifacts = DedupeEntitiesById([...nextOwnedArtifacts, ...nextDirectArtifacts]);

      if (nextArtifacts.length === 0 && nextDirectSlice.length === 0) {
        this.TotalArtifactCount = this.LoadedArtifactCount;
        return;
      }

      const newArtIds = UniqueIds(nextArtifacts.map((a) => a.ID));
      let nextVersions: VersionSummaryRow[] = [];

      if (newArtIds.length > 0) {
        const verQueries = BuildScopedArtifactVersionQueries(newArtIds);
        const verBatch = await rv.RunViews(verQueries, user);
        if (this.isReloadStale(generation, requestScope)) {
          return;
        }
        AssertRunViewsSucceeded(verBatch);
        const collected: VersionSummaryRow[] = [];
        for (const res of verBatch) {
          if (res?.Results) {
            collected.push(...(res.Results as VersionSummaryRow[]));
          }
        }
        nextVersions = DedupeEntitiesById(collected);
      }

      this.ownedArtifactOffset = Math.max(
        this.ownedArtifactOffset,
        ownedOffsetSnapshot + nextOwnedArtifacts.length,
      );
      if (nextDirectSlice.length > 0) {
        this.directSharedArtifactOffset = Math.max(
          this.directSharedArtifactOffset,
          directOffsetSnapshot + nextDirectSlice.length,
        );
      }

      const prev = this.cachedWorkspaceRecords ?? {
        Artifacts: [],
        Versions: [],
        Collections: [],
        CollectionLinks: [],
        ArtifactPerms: [],
        CollectionPerms: [],
      };
      const mergedArtifacts = DedupeEntitiesById([...prev.Artifacts, ...nextArtifacts]);
      mergedArtifacts.sort((a, b) => {
        const aTime = a.__mj_UpdatedAt ? new Date(a.__mj_UpdatedAt).getTime() : 0;
        const bTime = b.__mj_UpdatedAt ? new Date(b.__mj_UpdatedAt).getTime() : 0;
        return bTime - aTime;
      });
      const mergedVersions = DedupeEntitiesById([...prev.Versions, ...nextVersions]);

      this.cachedWorkspaceRecords = {
        ...prev,
        Artifacts: mergedArtifacts,
        Versions: mergedVersions,
      };
      this.LoadedArtifactCount = mergedArtifacts.length;
      const unpagedDirectCount = Array.isArray(this.allDirectSharedArtIds)
        ? Math.max(0, this.allDirectSharedArtIds.length - this.directSharedArtifactOffset)
        : 0;
      if (typeof nextArtRes?.TotalRowCount === 'number') {
        const loadedSharedCount = Math.max(0, mergedArtifacts.length - this.ownedArtifactOffset);
        this.TotalArtifactCount = Math.max(
          this.LoadedArtifactCount,
          nextArtRes.TotalRowCount + loadedSharedCount + unpagedDirectCount,
        );
      } else if (unpagedDirectCount === 0 && nextOwnedArtifacts.length < pageSize) {
        this.TotalArtifactCount = this.LoadedArtifactCount;
      }

      this.hydrateWorkspaceViewModels(
        {
          user,
          artifactTypes: ArtifactMetadataEngine.Instance.ArtifactTypes,
          Artifacts: mergedArtifacts,
          Versions: mergedVersions,
          Collections: prev.Collections,
          CollectionLinks: prev.CollectionLinks,
          ArtifactPerms: prev.ArtifactPerms,
          CollectionPerms: prev.CollectionPerms,
        },
        undefined,
        requestScope,
      );
      void this.loadProjectsForLoadedArtifacts();
    } catch (err) {
      if (!this.isReloadStale(generation, requestScope)) {
        const msg = err instanceof Error ? err.message : 'Failed to load additional Library items.';
        this.LoadMoreError = msg;
        this.notifications.CreateSimpleNotification(msg, 'error', 4000);
      }
    } finally {
      if (!this.isReloadStale(generation, requestScope)) {
        this.IsLoadingMore = false;
        this.emitWorkspaceState();
        this.notifyViewCheck();
      }
    }
  }

  private isReloadStale(generation: number, expectedScope?: string): boolean {
    if (Boolean(this.isDestroyed) || generation !== this.reloadGeneration) {
      return true;
    }
    if (expectedScope !== undefined) {
      const currentScope = this.getPosterScopeKey();
      if (currentScope !== expectedScope) {
        this.invalidateWorkspaceIfScopeChanged(currentScope);
        return true;
      }
    }
    return false;
  }

  private toShareDate(primary: Date | string | null | undefined, fallback?: Date | string | null): Date {
    const raw = primary ?? fallback;
    if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
      return raw;
    }
    if (typeof raw === 'string' && raw.length > 0) {
      const parsed = new Date(raw);
      if (!Number.isNaN(parsed.getTime())) {
        return parsed;
      }
    }
    return new Date(0);
  }

  private toShareLevel(raw: MJResourcePermissionEntity['PermissionLevel'] | boolean | null | undefined): LibrarySharedPermissionLevel {
    if (raw === true || raw === 'Edit' || raw === 'Owner') {
      return 'Edit';
    }
    return 'View';
  }

  /**
   * Builds baseline `Shared with Me` artifact entries from hydrated Library items and
   * `MJ: Artifact Permissions` rows, preserving any conversation entries already loaded.
   */
  private syncArtifactSharedWithMeEntries(artifactPerms: ReadonlyArray<ArtifactPermissionSummaryRow>): void {
    const permByArtId = new Map<string, ArtifactPermissionSummaryRow>();
    for (const ap of artifactPerms) {
      if (ap.CanRead) {
        permByArtId.set(NormalizeUUID(ap.ArtifactID), ap);
      }
    }
    const currentUser = this.EffectiveUser;
    const recipientName = currentUser?.Name || 'You';
    const artifactEntries: LibrarySharedEntry[] = this.AllItems
      .filter((item) => item.IsSharedWithMe)
      .map((item) => {
        const perm = permByArtId.get(NormalizeUUID(item.Id));
        return {
          Id: perm ? `art-in:${perm.ID}` : `art-in-col:${item.Id}`,
          ItemKind: 'artifact',
          ResourceId: item.Id,
          Title: item.Name,
          Description: item.Description || item.TypeName,
          Icon: item.Icon,
          SharerName: perm?.SharedByUser || item.OwnerName || 'Shared user',
          RecipientName: recipientName,
          ShareDate: this.toShareDate(perm?.__mj_CreatedAt, item.UpdatedAt),
          PermissionLevel: perm ? this.toShareLevel(perm.CanEdit) : this.toShareLevel(item.CanEdit),
          IsSideThread: false,
          ParentConversationId: null,
          PermissionRecordId: perm?.ID ?? null,
          CanRevoke: false,
        };
      });

    const existingConversations = (this.SharedWithMeEntries ?? []).filter(
      (e) => e.ItemKind === 'conversation',
    );
    this.SharedWithMeEntries = [...artifactEntries, ...existingConversations].sort(
      (a, b) => b.ShareDate.getTime() - a.ShareDate.getTime(),
    );
    this.SharedByMeEntries ??= [];
  }

  /**
   * Loads both `Shared with Me` conversations (including explicitly shared `ParentID` side threads)
   * and `Shared by Me` permissions across conversations and artifacts.
   */
  private async loadSharingEntries(
    rv: RunView,
    user: UserInfo,
    generation: number,
    requestScope = this.getPosterScopeKey(),
  ): Promise<void> {
    const safeUserId = EscapeSQLString(user.ID);
    const safeEnvId = EscapeSQLString(this.EffectiveEnvironmentId);
    const safeConvTypeId = EscapeSQLString(CONVERSATIONS_RESOURCE_TYPE_ID);
    this.SharedWithMeEntries ??= [];
    this.SharedByMeEntries ??= [];

    try {
      const results = await rv.RunViews(
        [
          {
            EntityName: 'MJ: Resource Permissions',
            ExtraFilter: `ResourceTypeID='${safeConvTypeId}' AND Status='Approved' AND UserID='${safeUserId}'`,
            Fields: [
              'ID',
              'ResourceRecordID',
              'Type',
              'RoleID',
              'UserID',
              'PermissionLevel',
              'SharedByUserID',
              'SharedByUser',
              'User',
              'Role',
              '__mj_CreatedAt',
            ],
            OrderBy: '__mj_CreatedAt DESC',
            IgnoreMaxRows: true,
            SkipTotalRowCount: true,
            ResultType: 'simple',
          },
          {
            EntityName: 'MJ: Resource Permissions',
            ExtraFilter: `ResourceTypeID='${safeConvTypeId}' AND Status='Approved' AND SharedByUserID='${safeUserId}'`,
            Fields: [
              'ID',
              'ResourceRecordID',
              'Type',
              'RoleID',
              'UserID',
              'PermissionLevel',
              'SharedByUserID',
              'SharedByUser',
              'User',
              'Role',
              '__mj_CreatedAt',
            ],
            OrderBy: '__mj_CreatedAt DESC',
            IgnoreMaxRows: true,
            SkipTotalRowCount: true,
            ResultType: 'simple',
          },
          {
            EntityName: 'MJ: Artifact Permissions',
            ExtraFilter: `SharedByUserID='${safeUserId}' AND CanRead=1`,
            Fields: ARTIFACT_PERMISSION_SUMMARY_FIELDS,
            OrderBy: '__mj_CreatedAt DESC',
            IgnoreMaxRows: true,
            SkipTotalRowCount: true,
            ResultType: 'simple',
          },
          {
            EntityName: 'MJ: Conversations',
            ExtraFilter: `UserID='${safeUserId}' AND (IsArchived IS NULL OR IsArchived=0)`,
            Fields: ['ID', 'Name', 'Description', 'UserID', 'User', 'ParentID', '__mj_UpdatedAt'],
            IgnoreMaxRows: true,
            SkipTotalRowCount: true,
            ResultType: 'simple',
          },
        ],
        user,
      );

      if (this.isReloadStale(generation, requestScope) || !Array.isArray(results)) {
        return;
      }

      const convInPerms =
        results[0]?.Success ? ((results[0].Results ?? []) as ConversationShareSummaryRow[]) : [];
      const convOutByGrantorPerms =
        results[1]?.Success ? ((results[1].Results ?? []) as ConversationShareSummaryRow[]) : [];
      const artOutPerms =
        results[2]?.Success ? ((results[2].Results ?? []) as ArtifactPermissionSummaryRow[]) : [];
      const ownedConversations =
        results[3]?.Success ? ((results[3].Results ?? []) as SharedConversationRow[]) : [];

      const ownedConvByNormId = new Map<string, SharedConversationRow>();
      for (const conv of ownedConversations) {
        ownedConvByNormId.set(NormalizeUUID(conv.ID), conv);
      }

      // Also check permissions on owned conversations (covers grants where SharedByUserID was omitted),
      // chunked through RunViews so large conversation histories stay safely within SQL IN limits.
      let convOutAllPerms = [...convOutByGrantorPerms];
      if (ownedConversations.length > 0) {
        const ownedConvPermQueries: RunViewParams[] = ChunkIds(
          ownedConversations.map((c) => c.ID),
        ).map((chunk) => ({
          EntityName: 'MJ: Resource Permissions',
          ExtraFilter: `ResourceTypeID='${safeConvTypeId}' AND Status='Approved' AND ResourceRecordID IN (${SqlUuidInList(chunk)})`,
          Fields: [
            'ID',
            'ResourceRecordID',
            'Type',
            'RoleID',
            'UserID',
            'PermissionLevel',
            'SharedByUserID',
            'SharedByUser',
            'User',
            'Role',
            '__mj_CreatedAt',
          ],
          OrderBy: '__mj_CreatedAt DESC',
          IgnoreMaxRows: true,
          SkipTotalRowCount: true,
          ResultType: 'simple',
        }));
        const extraPermResults =
          ownedConvPermQueries.length === 1 && typeof rv.RunView === 'function'
            ? [await rv.RunView<ConversationShareSummaryRow>(ownedConvPermQueries[0], user)]
            : await rv.RunViews(ownedConvPermQueries, user);
        const seenPermIds = new Set(convOutAllPerms.map((p) => NormalizeUUID(p.ID)));
        for (const extraPermRes of extraPermResults) {
          if (extraPermRes?.Success && Array.isArray(extraPermRes.Results)) {
            for (const row of extraPermRes.Results as ConversationShareSummaryRow[]) {
              const key = NormalizeUUID(row.ID);
              if (!seenPermIds.has(key)) {
                seenPermIds.add(key);
                convOutAllPerms.push(row);
              }
            }
          }
        }
      }

      if (this.isReloadStale(generation, requestScope)) {
        return;
      }

      const neededConvIds = UniqueIds([
        ...convInPerms.map((p) => p.ResourceRecordID),
        ...convOutAllPerms.map((p) => p.ResourceRecordID),
      ]).filter((id) => !ownedConvByNormId.has(NormalizeUUID(id)));

      const allItemByNormId = new Map<string, LibraryItemSummary>();
      for (const item of this.AllItems) {
        allItemByNormId.set(NormalizeUUID(item.Id), item);
      }
      const missingArtifactIds = UniqueIds(artOutPerms.map((p) => p.ArtifactID)).filter(
        (id) => !allItemByNormId.has(NormalizeUUID(id)),
      );

      const hydrateQueries: RunViewParams[] = [];
      const convQueryIndices: number[] = [];
      const artQueryIndices: number[] = [];
      for (const chunk of ChunkIds(neededConvIds)) {
        convQueryIndices.push(hydrateQueries.length);
        hydrateQueries.push({
          EntityName: 'MJ: Conversations',
          ExtraFilter: `EnvironmentID='${safeEnvId}' AND ID IN (${SqlUuidInList(chunk)})`,
          Fields: ['ID', 'Name', 'Description', 'UserID', 'User', 'ParentID', '__mj_UpdatedAt'],
          IgnoreMaxRows: true,
          ResultType: 'simple',
        });
      }
      for (const chunk of ChunkIds(missingArtifactIds)) {
        artQueryIndices.push(hydrateQueries.length);
        hydrateQueries.push({
          EntityName: 'MJ: Artifacts',
          ExtraFilter: `EnvironmentID='${safeEnvId}' AND (Visibility IS NULL OR Visibility <> 'System Only') AND ID IN (${SqlUuidInList(chunk)})`,
          Fields: ['ID', 'Name', 'Description', 'TypeID', 'Type', 'UserID', 'User', '__mj_UpdatedAt'],
          IgnoreMaxRows: true,
          ResultType: 'simple',
        });
      }

      const hydrateResults =
        hydrateQueries.length > 0 ? await rv.RunViews(hydrateQueries, user) : [];
      if (this.isReloadStale(generation, requestScope)) {
        return;
      }

      const convByNormId = new Map<string, SharedConversationRow>(ownedConvByNormId);
      for (const idx of convQueryIndices) {
        const res = hydrateResults[idx];
        if (res?.Success && Array.isArray(res.Results)) {
          for (const conv of res.Results as SharedConversationRow[]) {
            convByNormId.set(NormalizeUUID(conv.ID), conv);
          }
        }
      }

      const fetchedArtByNormId = new Map<
        string,
        Pick<MJArtifactEntity, 'ID' | 'Name' | 'Description' | 'Type' | 'UserID' | '__mj_UpdatedAt'>
      >();
      for (const idx of artQueryIndices) {
        const res = hydrateResults[idx];
        if (res?.Success && Array.isArray(res.Results)) {
          for (const art of res.Results as Array<
            Pick<MJArtifactEntity, 'ID' | 'Name' | 'Description' | 'Type' | 'UserID' | '__mj_UpdatedAt'>
          >) {
            fetchedArtByNormId.set(NormalizeUUID(art.ID), art);
          }
        }
      }

      const sharedWithMeConversations: LibrarySharedEntry[] = [];
      for (const perm of convInPerms) {
        const conv = convByNormId.get(NormalizeUUID(perm.ResourceRecordID));
        if (!conv) continue;
        if (conv.UserID && UUIDsEqual(conv.UserID, user.ID)) continue;
        const isSideThread = Boolean(conv.ParentID);
        sharedWithMeConversations.push({
          Id: `conv-in:${perm.ID}`,
          ItemKind: 'conversation',
          ResourceId: conv.ID,
          Title: conv.Name || 'Shared Conversation',
          Description: conv.Description || (isSideThread ? 'Shared side thread' : 'Shared conversation'),
          Icon: isSideThread ? 'fa-solid fa-code-branch' : 'fa-solid fa-comments',
          SharerName: perm.SharedByUser || conv.User || 'Owner',
          RecipientName: user.Name || 'You',
          ShareDate: this.toShareDate(perm.__mj_CreatedAt, conv.__mj_UpdatedAt),
          PermissionLevel: this.toShareLevel(perm.PermissionLevel),
          IsSideThread: isSideThread,
          ParentConversationId: conv.ParentID ?? null,
          PermissionRecordId: perm.ID,
          CanRevoke: false,
        });
      }

      const sharedByMeEntries: LibrarySharedEntry[] = [];
      for (const perm of convOutAllPerms) {
        if (perm.UserID && UUIDsEqual(perm.UserID, user.ID)) continue;
        const conv = convByNormId.get(NormalizeUUID(perm.ResourceRecordID));
        if (!conv) continue;
        const isOwner = Boolean(conv.UserID && UUIDsEqual(conv.UserID, user.ID));
        if (!isOwner) continue;
        const isSideThread = Boolean(conv.ParentID);
        sharedByMeEntries.push({
          Id: `conv-out:${perm.ID}`,
          ItemKind: 'conversation',
          ResourceId: conv.ID,
          Title: conv.Name || 'Shared Conversation',
          Description: conv.Description || (isSideThread ? 'Shared side thread' : 'Conversation share'),
          Icon: isSideThread ? 'fa-solid fa-code-branch' : 'fa-solid fa-comments',
          SharerName: user.Name || 'You',
          RecipientName: perm.User || perm.Role || 'Recipient',
          ShareDate: this.toShareDate(perm.__mj_CreatedAt, conv.__mj_UpdatedAt),
          PermissionLevel: this.toShareLevel(perm.PermissionLevel),
          IsSideThread: isSideThread,
          ParentConversationId: conv.ParentID ?? null,
          PermissionRecordId: perm.ID,
          CanRevoke: true,
        });
      }

      for (const ap of artOutPerms) {
        if (ap.UserID && UUIDsEqual(ap.UserID, user.ID)) continue;
        const normArt = NormalizeUUID(ap.ArtifactID);
        const itemSummary = allItemByNormId.get(normArt);
        const rawArt = fetchedArtByNormId.get(normArt);
        if (!itemSummary && !rawArt) continue;
        const canRevoke =
          Boolean(itemSummary?.IsOwnedByCurrentUser) ||
          Boolean(rawArt?.UserID && UUIDsEqual(rawArt.UserID, user.ID)) ||
          Boolean(ap.SharedByUserID && UUIDsEqual(ap.SharedByUserID, user.ID));
        sharedByMeEntries.push({
          Id: `art-out:${ap.ID}`,
          ItemKind: 'artifact',
          ResourceId: ap.ArtifactID,
          Title: itemSummary?.Name || rawArt?.Name || 'Shared Artifact',
          Description:
            itemSummary?.Description ||
            rawArt?.Description ||
            itemSummary?.TypeName ||
            rawArt?.Type ||
            'Artifact share',
          Icon: itemSummary?.Icon || 'fa-solid fa-file-lines',
          SharerName: user.Name || 'You',
          RecipientName: ap.User || 'Recipient',
          ShareDate: this.toShareDate(ap.__mj_CreatedAt, itemSummary?.UpdatedAt ?? rawArt?.__mj_UpdatedAt),
          PermissionLevel: this.toShareLevel(ap.CanEdit),
          IsSideThread: false,
          ParentConversationId: null,
          PermissionRecordId: ap.ID,
          CanRevoke: canRevoke,
        });
      }

      const currentArtifactSharedWithMe = (this.SharedWithMeEntries ?? []).filter(
        (e) => e.ItemKind === 'artifact',
      );
      this.SharedWithMeEntries = [...currentArtifactSharedWithMe, ...sharedWithMeConversations].sort(
        (a, b) => b.ShareDate.getTime() - a.ShareDate.getTime(),
      );
      this.SharedByMeEntries = sharedByMeEntries.sort(
        (a, b) => b.ShareDate.getTime() - a.ShareDate.getTime(),
      );
      this.emitWorkspaceState();
      this.notifyViewCheck();
    } catch {
      // Optional sharing feed query failure keeps baseline artifact entries without blocking Library
    }
  }

  private notifyViewCheck(): void {
    if (!this.isDestroyed) {
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }
  }

  /**
   * Streams remaining `MJ: Artifact Permissions` pages (`page >= 1`) in bounded `rv.RunViews(...)`
   * batch windows (`PERMISSION_PAGE_BATCH_SIZE = 4`) AFTER Page 0 has already rendered.
   */
  private async loadRemainingSharedPermissionPages(params: {
    rv: RunView;
    user: UserInfo;
    artifactTypes: MJArtifactTypeEntity[];
    generation: number;
    requestScope: string;
    remainingPermOffsets: ReadonlyArray<number>;
    ownedTotal: number;
    ownedArtNormIds: Set<string>;
    checkedDirectSharedNormIds: Set<string>;
  }): Promise<void> {
    const {
      rv,
      user,
      artifactTypes,
      generation,
      requestScope,
      remainingPermOffsets,
      ownedTotal,
      ownedArtNormIds,
      checkedDirectSharedNormIds,
    } = params;

    const safeEnvId = EscapeSQLString(this.EffectiveEnvironmentId);
    const safeUserId = EscapeSQLString(user.ID);
    const targetEnvNorm = NormalizeUUID(this.EffectiveEnvironmentId);
    const currentUserNorm = NormalizeUUID(user.ID);
    const envFilter = `EnvironmentID='${safeEnvId}'`;
    const visibleFilter = `(Visibility IS NULL OR Visibility <> 'System Only')`;
    const pageSize = this.ArtifactPageSize > 0 ? this.ArtifactPageSize : DEFAULT_LIBRARY_PAGE_SIZE;

    try {
      for (
        let windowIdx = 0;
        windowIdx < remainingPermOffsets.length;
        windowIdx += PERMISSION_PAGE_BATCH_SIZE
      ) {
        if (this.isReloadStale(generation, requestScope)) {
          return;
        }

        const offsetWindow = remainingPermOffsets.slice(
          windowIdx,
          windowIdx + PERMISSION_PAGE_BATCH_SIZE,
        );
        const permBatchQueries: RunViewParams[] = offsetWindow.map((startRow) => ({
          EntityName: 'MJ: Artifact Permissions',
          ExtraFilter: `UserID='${safeUserId}' AND CanRead=1`,
          Fields: ARTIFACT_PERMISSION_SUMMARY_FIELDS,
          OrderBy: '__mj_CreatedAt DESC, ID DESC',
          StartRow: startRow,
          MaxRows: pageSize,
          SkipTotalRowCount: true,
          ResultType: 'simple',
        }));

        const permBatchResults = await rv.RunViews(permBatchQueries, user);
        if (this.isReloadStale(generation, requestScope)) {
          return;
        }
        AssertRunViewsSucceeded(permBatchResults);

        const batchPerms: ArtifactPermissionSummaryRow[] = [];
        for (const pageRes of permBatchResults) {
          const rows = (pageRes?.Results ?? []) as ArtifactPermissionSummaryRow[];
          if (rows.length > 0) {
            batchPerms.push(...rows);
          }
        }
        if (batchPerms.length === 0) {
          break;
        }

        const cached = this.cachedWorkspaceRecords;
        if (!cached) {
          return;
        }

        const loadedArtNormSet = new Set(cached.Artifacts.map((a) => NormalizeUUID(a.ID)));
        const existingDirectNormSet = new Set(
          this.allDirectSharedArtIds.map((id) => NormalizeUUID(id)),
        );

        const touchesLoadedArtifact = batchPerms.some((ap) =>
          loadedArtNormSet.has(NormalizeUUID(ap.ArtifactID)),
        );

        const newCandidateSharedIds: string[] = [];
        for (const ap of batchPerms) {
          if (!ap.CanRead || !ap.ArtifactID) {
            continue;
          }
          const normArtId = NormalizeUUID(ap.ArtifactID);
          if (ownedArtNormIds.has(normArtId) || checkedDirectSharedNormIds.has(normArtId)) {
            continue;
          }
          checkedDirectSharedNormIds.add(normArtId);
          newCandidateSharedIds.push(ap.ArtifactID);
        }

        let hydratedNewArtifacts: MJArtifactEntity[] = [];
        let hydratedNewVersions: VersionSummaryRow[] = [];
        const verifiedUnpagedIds: string[] = [];

        if (newCandidateSharedIds.length > 0) {
          const envCheckQueries: RunViewParams[] = ChunkIds(newCandidateSharedIds).map(
            (chunk) => ({
              EntityName: 'MJ: Artifacts',
              ExtraFilter: `${envFilter} AND ${visibleFilter} AND UserID <> '${safeUserId}' AND ID IN (${SqlUuidInList(chunk)})`,
              Fields: ['ID', 'EnvironmentID', 'UserID'],
              OrderBy: '__mj_UpdatedAt DESC',
              IgnoreMaxRows: true,
              SkipTotalRowCount: true,
              ResultType: 'simple',
            }),
          );
          const envCheckResults = await rv.RunViews(envCheckQueries, user);
          if (this.isReloadStale(generation, requestScope)) {
            return;
          }
          AssertRunViewsSucceeded(envCheckResults);

          const validSharedIds: string[] = [];
          for (const checkRes of envCheckResults) {
            if (checkRes?.Results) {
              for (const row of checkRes.Results as EnvironmentScopedArtifactIdRow[]) {
                const inTargetEnv =
                  !row.EnvironmentID || NormalizeUUID(row.EnvironmentID) === targetEnvNorm;
                const notOwnedByCurrent =
                  !row.UserID || NormalizeUUID(row.UserID) !== currentUserNorm;
                if (row.ID && inTargetEnv && notOwnedByCurrent) {
                  validSharedIds.push(row.ID);
                }
              }
            }
          }

          const dedupedValidIds = UniqueIds(validSharedIds).filter((id) => {
            const norm = NormalizeUUID(id);
            return !loadedArtNormSet.has(norm) && !existingDirectNormSet.has(norm);
          });

          // If Page 0 yielded zero visible items (e.g., all Page 0 shares belonged to another environment),
          // hydrate up to one page immediately so the workspace is not left empty.
          if ((this.cachedWorkspaceRecords?.Artifacts.length ?? 0) === 0 && dedupedValidIds.length > 0) {
            const hydrateSlice = dedupedValidIds.slice(0, pageSize);
            const unpagedRemainder = dedupedValidIds.slice(pageSize);

            const hydrateQueries: RunViewParams[] = [];
            const artQueryIndices: number[] = [];
            const verQueryIndices: number[] = [];

            for (const chunk of ChunkIds(hydrateSlice)) {
              artQueryIndices.push(hydrateQueries.length);
              hydrateQueries.push({
                EntityName: 'MJ: Artifacts',
                ExtraFilter: `${envFilter} AND ${visibleFilter} AND UserID <> '${safeUserId}' AND ID IN (${SqlUuidInList(chunk)})`,
                OrderBy: '__mj_UpdatedAt DESC, ID DESC',
                StartRow: 0,
                MaxRows: chunk.length,
                ResultType: 'entity_object',
              });
            }
            for (const verQuery of BuildScopedArtifactVersionQueries(hydrateSlice)) {
              verQueryIndices.push(hydrateQueries.length);
              hydrateQueries.push(verQuery);
            }

            const hydrateBatch = await rv.RunViews(hydrateQueries, user);
            if (this.isReloadStale(generation, requestScope)) {
              return;
            }
            AssertRunViewsSucceeded(hydrateBatch);

            for (const idx of artQueryIndices) {
              if (hydrateBatch[idx]?.Results) {
                for (const art of hydrateBatch[idx].Results as MJArtifactEntity[]) {
                  const inTargetEnv =
                    !art.EnvironmentID || NormalizeUUID(art.EnvironmentID) === targetEnvNorm;
                  const notOwnedByCurrent =
                    !art.UserID || NormalizeUUID(art.UserID) !== currentUserNorm;
                  if (inTargetEnv && notOwnedByCurrent) {
                    hydratedNewArtifacts.push(art);
                  }
                }
              }
            }
            for (const idx of verQueryIndices) {
              if (hydrateBatch[idx]?.Results) {
                hydratedNewVersions.push(...(hydrateBatch[idx].Results as VersionSummaryRow[]));
              }
            }

            hydratedNewArtifacts = DedupeEntitiesById(hydratedNewArtifacts);
            hydratedNewVersions = DedupeEntitiesById(hydratedNewVersions);

            const hydratedIds = UniqueIds(hydratedNewArtifacts.map((a) => a.ID));
            this.allDirectSharedArtIds = [
              ...this.allDirectSharedArtIds.slice(0, this.directSharedArtifactOffset),
              ...hydratedIds,
              ...this.allDirectSharedArtIds.slice(this.directSharedArtifactOffset),
              ...unpagedRemainder,
            ];
            this.directSharedArtifactOffset += hydratedIds.length;
          } else {
            verifiedUnpagedIds.push(...dedupedValidIds);
          }
        }

        if (verifiedUnpagedIds.length > 0) {
          this.allDirectSharedArtIds = [...this.allDirectSharedArtIds, ...verifiedUnpagedIds];
        }

        const latestCached = this.cachedWorkspaceRecords;
        if (!latestCached || this.isReloadStale(generation, requestScope)) {
          return;
        }

        const latestMergedPerms = DedupeEntitiesById([
          ...latestCached.ArtifactPerms,
          ...batchPerms,
        ]);
        const latestLoadedArtNormSet = new Set(
          latestCached.Artifacts.map((a) => NormalizeUUID(a.ID)),
        );
        const latestTouchesLoadedArtifact =
          touchesLoadedArtifact ||
          batchPerms.some((ap) => latestLoadedArtNormSet.has(NormalizeUUID(ap.ArtifactID)));

        const updatedArtifacts =
          hydratedNewArtifacts.length > 0
            ? DedupeEntitiesById([...latestCached.Artifacts, ...hydratedNewArtifacts])
            : latestCached.Artifacts;
        if (hydratedNewArtifacts.length > 0) {
          updatedArtifacts.sort((a, b) => {
            const aTime = a.__mj_UpdatedAt ? new Date(a.__mj_UpdatedAt).getTime() : 0;
            const bTime = b.__mj_UpdatedAt ? new Date(b.__mj_UpdatedAt).getTime() : 0;
            return bTime - aTime;
          });
        }
        const updatedVersions =
          hydratedNewVersions.length > 0
            ? DedupeEntitiesById([...latestCached.Versions, ...hydratedNewVersions])
            : latestCached.Versions;

        this.cachedWorkspaceRecords = {
          ...latestCached,
          Artifacts: updatedArtifacts,
          Versions: updatedVersions,
          ArtifactPerms: latestMergedPerms,
        };

        this.LoadedArtifactCount = updatedArtifacts.length;
        const loadedSharedDelta = Math.max(0, updatedArtifacts.length - this.ownedArtifactOffset);
        const unpagedDirectCount = Math.max(
          0,
          this.allDirectSharedArtIds.length - this.directSharedArtifactOffset,
        );
        this.TotalArtifactCount = Math.max(
          this.LoadedArtifactCount,
          ownedTotal + loadedSharedDelta + unpagedDirectCount,
        );

        if (hydratedNewArtifacts.length > 0 || latestTouchesLoadedArtifact) {
          this.hydrateWorkspaceViewModels(
            {
              user,
              artifactTypes,
              Artifacts: updatedArtifacts,
              Versions: updatedVersions,
              Collections: latestCached.Collections,
              CollectionLinks: latestCached.CollectionLinks,
              ArtifactPerms: latestMergedPerms,
              CollectionPerms: latestCached.CollectionPerms,
            },
            undefined,
            requestScope,
          );
        }

        this.emitWorkspaceState();
        this.notifyViewCheck();
      }
    } catch (err) {
      if (!this.isReloadStale(generation, requestScope)) {
        const msg =
          err instanceof Error ? err.message : 'Failed to load shared Library permissions.';
        this.LoadMoreError = msg;
        this.notifications.CreateSimpleNotification(msg, 'error', 4000);
      }
    }
  }

  public FormatRelativeTime(date: Date): string {
    const diffMs = Date.now() - date.getTime();
    const mins = Math.floor(diffMs / 60_000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    return date.toLocaleDateString();
  }

  // ===========================================================================
  // Private View-Model Hydration & State Helpers
  // ===========================================================================

  private async loadConnectedDrives(user: UserInfo): Promise<LibraryDriveSummary[]> {
    try {
      const engine = FileStorageEngineBase.Instance;
      await engine.Config(false, user, this.ProviderToUse);
      const active = engine.AccountsWithProviders.filter((a) => a.provider.IsActive !== false);
      return active.map((entry) => ({
        AccountId: entry.account.ID,
        AccountName: entry.account.Name,
        Description: entry.account.Description || `${entry.provider.Name} connected storage`,
        ProviderId: entry.provider.ID,
        ProviderName: entry.provider.Name,
        Icon: this.resolveDriveIcon(entry.provider.Name),
        SupportsSearch: entry.provider.SupportsSearch === true,
        AccountWithProvider: entry,
      }));
    } catch {
      return [];
    }
  }

  private collectionGrants(data: ScopedWorkspaceRecords, user: UserInfo): Map<string, CollectionGrants> {
    const rawColPermById = new Map(data.CollectionPerms.map(cp => [NormalizeUUID(cp.CollectionID), cp]));
    const colEntityByNormId = new Map<string, MJCollectionEntity>();
    for (const col of data.Collections) {
      colEntityByNormId.set(NormalizeUUID(col.ID), col);
    }

    const effectiveColGrants = new Map<string, CollectionGrants>();
    for (const col of data.Collections) {
      const grants = { CanRead: false, CanEdit: false, CanShare: false, CanDelete: false };
      let cursor: MJCollectionEntity | undefined = col;
      const visited = new Set<string>();
      for (let depth = 0; depth < MAX_COLLECTION_ANCESTRY_DEPTH && cursor; depth++) {
        const normCur = NormalizeUUID(cursor.ID);
        if (visited.has(normCur)) break;
        visited.add(normCur);
        if (!cursor.OwnerID || UUIDsEqual(cursor.OwnerID, user.ID)) {
          grants.CanRead = true;
          grants.CanEdit = true;
          grants.CanShare = true;
          grants.CanDelete = true;
          break;
        }
        const directCp = rawColPermById.get(normCur);
        if (directCp) {
          if (directCp.CanRead) grants.CanRead = true;
          if (directCp.CanEdit) grants.CanEdit = true;
          if (directCp.CanShare) grants.CanShare = true;
          if (directCp.CanDelete) grants.CanDelete = true;
        }
        cursor = cursor.ParentID ? colEntityByNormId.get(NormalizeUUID(cursor.ParentID)) : undefined;
      }
      effectiveColGrants.set(NormalizeUUID(col.ID), grants);
    }

    return effectiveColGrants;
  }

  private hydrateWorkspaceViewModels(
    data: ScopedWorkspaceRecords & { user: UserInfo; artifactTypes: MJArtifactTypeEntity[] },
    effectiveColGrants = this.collectionGrants(data, data.user),
    expectedScope?: string,
  ): void {
    const currentScope = this.getPosterScopeKey();
    if (expectedScope !== undefined && currentScope !== expectedScope) {
      this.invalidateWorkspaceIfScopeChanged(currentScope);
      return;
    }
    const typeById = new Map<string, MJArtifactTypeEntity>();
    for (const t of data.artifactTypes) {
      typeById.set(NormalizeUUID(t.ID), t);
    }

    // Index direct collection permissions & propagate ParentID ancestry inheritance
    this.collectionPermByColId.clear();
    const rawColPermById = new Map<string, MJCollectionPermissionEntity>();
    for (const cp of data.CollectionPerms) {
      const normCol = NormalizeUUID(cp.CollectionID);
      rawColPermById.set(normCol, cp);
      this.collectionPermByColId.set(normCol, {
        id: cp.ID,
        collectionId: cp.CollectionID,
        userId: cp.UserID,
        userName: cp.User || '',
        canRead: cp.CanRead,
        canShare: cp.CanShare,
        canEdit: cp.CanEdit,
        canDelete: cp.CanDelete,
        sharedByUserId: cp.SharedByUserID,
        sharedByUserName: null,
        sharedAt: cp.__mj_CreatedAt,
      });
    }

    // Filter readable collections (direct OR inherited via ParentID ancestry)
    const readableCollections = data.Collections.filter((col) => {
      return effectiveColGrants.get(NormalizeUUID(col.ID))?.CanRead === true;
    });

    const readableColById = new Map<string, MJCollectionEntity>();
    for (const col of readableCollections) {
      readableColById.set(NormalizeUUID(col.ID), col);
    }

    // Map versions by ArtifactID & VersionID -> ArtifactID
    const versionsByArtifact = new Map<string, VersionSummaryRow[]>();
    const artifactIdByVersionId = new Map<string, string>();
    for (const v of data.Versions) {
      const normArt = NormalizeUUID(v.ArtifactID);
      artifactIdByVersionId.set(NormalizeUUID(v.ID), normArt);
      const arr = versionsByArtifact.get(normArt) ?? [];
      arr.push(v);
      versionsByArtifact.set(normArt, arr);
    }

    // Map collection links (both by version and by artifact so v2+ removal stays reliable)
    this.collectionLinksByCollectionAndVersion ??= new Map<string, string>();
    this.collectionLinksByCollectionAndVersion.clear();
    this.collectionLinksByCollectionAndArtifact ??= new Map<string, string[]>();
    this.collectionLinksByCollectionAndArtifact.clear();
    this.engineReadableArtifactIds ??= new Set<string>();
    const collectionsForArtifact = new Map<string, Set<string>>();
    const directArtifactsPerCollection = new Map<string, Set<string>>();

    for (const link of data.CollectionLinks) {
      const normCol = NormalizeUUID(link.CollectionID);
      const normVer = NormalizeUUID(link.ArtifactVersionID);
      this.collectionLinksByCollectionAndVersion.set(`${normCol}:${normVer}`, link.ID);

      if (!readableColById.has(normCol)) continue;
      const normArt = artifactIdByVersionId.get(normVer);
      if (!normArt) continue;

      const artKey = `${normCol}:${normArt}`;
      const existingLinks = this.collectionLinksByCollectionAndArtifact.get(artKey) ?? [];
      if (!new UUIDSet(existingLinks).Has(link.ID)) {
        existingLinks.push(link.ID);
      }
      this.collectionLinksByCollectionAndArtifact.set(artKey, existingLinks);

      const cols = collectionsForArtifact.get(normArt) ?? new Set<string>();
      cols.add(normCol);
      collectionsForArtifact.set(normArt, cols);

      const arts = directArtifactsPerCollection.get(normCol) ?? new Set<string>();
      arts.add(normArt);
      directArtifactsPerCollection.set(normCol, arts);
    }

    // Direct artifact permissions
    const artPermByArtId = new Map<string, ArtifactPermissionSummaryRow>();
    for (const ap of data.ArtifactPerms) {
      artPermByArtId.set(NormalizeUUID(ap.ArtifactID), ap);
    }

    // Build LibraryItemSummary list
    const items: LibraryItemSummary[] = [];
    for (const art of data.Artifacts) {
      const normArt = NormalizeUUID(art.ID);
      const isOwner = UUIDsEqual(art.UserID, data.user.ID);
      const directPerm = artPermByArtId.get(normArt);
      const linkedColNormIds = Array.from(collectionsForArtifact.get(normArt) ?? []);

      let colCanRead = false;
      let colCanEdit = false;
      let colCanShare = false;
      let colCanDelete = false;
      for (const cid of linkedColNormIds) {
        const grants = effectiveColGrants.get(cid);
        if (grants) {
          if (grants.CanRead) colCanRead = true;
          if (grants.CanEdit) colCanEdit = true;
          if (grants.CanShare) colCanShare = true;
          if (grants.CanDelete) colCanDelete = true;
        }
      }

      const canRead =
        isOwner ||
        directPerm?.CanRead === true ||
        colCanRead ||
        this.engineReadableArtifactIds.has(normArt);
      if (!canRead) continue;

      const typeEntity = typeById.get(NormalizeUUID(art.TypeID));
      const versions = versionsByArtifact.get(normArt) ?? [];
      versions.sort((a, b) => b.VersionNumber - a.VersionNumber);
      const latest = versions[0] ?? null;

      const driverClass = typeEntity?.DriverClass ?? '';
      const typeName = art.Type || typeEntity?.Name || 'Artifact';
      const categoryInfo = this.classifyArtifactCategory(driverClass, typeName, latest?.ContentMode ?? 'Text');

      const colEntities = linkedColNormIds
        .map((cid) => readableColById.get(cid))
        .filter((c): c is MJCollectionEntity => !!c);

      const latestNormId = latest?.ID ? NormalizeUUID(latest.ID) : null;
      const configScopePrefix = this.getPosterScopeKey();
      const cachedConfigKey = latestNormId ? `${configScopePrefix}:${latestNormId}` : null;
      let effectiveConfig: string | null | undefined = latest?.Configuration;
      if (effectiveConfig !== undefined && latestNormId && cachedConfigKey) {
        this.hydratedPreviewVersionIds ??= new Set<string>();
        this.versionConfigCache ??= new Map<string, string | null>();
        this.hydratedPreviewVersionIds.add(latestNormId);
        this.versionConfigCache.set(cachedConfigKey, effectiveConfig ?? null);
      } else if (cachedConfigKey && this.versionConfigCache?.has(cachedConfigKey)) {
        effectiveConfig = this.versionConfigCache.get(cachedConfigKey) ?? null;
      }

      const parsedConfig = ParseArtifactVersionConfiguration(effectiveConfig);
      const allTypes = ArtifactMetadataEngine.Instance.ArtifactTypes ?? [];
      const thumbPolicy = ResolveArtifactTypeThumbnailPolicy(
        typeEntity ?? typeName,
        allTypes.length > 0 ? allTypes : Array.from(typeById.values()),
        driverClass,
      );
      const allowPreview = thumbPolicy.Enabled && thumbPolicy.Mode === 'Rendered';
      const posterFileId = GetPosterFileIdFromConfig(effectiveConfig);
      const cachedPosterUrl = this.getFreshCachedPosterUrl(posterFileId);

      items.push({
        Id: art.ID,
        Name: art.Name,
        Description: art.Description || latest?.Description || '',
        TypeId: art.TypeID,
        TypeName: typeName,
        DriverClass: driverClass,
        Icon: this.iconService.GetArtifactIcon(art),
        Category: categoryInfo.Category,
        CategoryBadge: categoryInfo.Badge,
        LatestVersionId: latest?.ID ?? null,
        LatestVersionNumber: latest?.VersionNumber ?? 1,
        VersionCount: Math.max(latest?.VersionNumber ?? 1, versions.length, 1),
        ContentMode: latest?.ContentMode ?? 'Text',
        MimeType: latest?.MimeType ?? typeEntity?.ContentType ?? null,
        FileName: latest?.FileName ?? null,
        ContentSnippet: art.Description || latest?.Description || typeEntity?.Description || '',
        PreviewSnapshot: allowPreview ? parsedConfig?.previewSnapshot ?? null : null,
        ThumbnailDataUrl: allowPreview ? parsedConfig?.thumbnailDataUrl ?? null : null,
        PosterFileId: posterFileId,
        PosterUrl: cachedPosterUrl,
        ThumbnailPolicyMode: thumbPolicy.Mode,
        UpdatedAt: art.__mj_UpdatedAt instanceof Date ? art.__mj_UpdatedAt : new Date(art.__mj_UpdatedAt),
        OwnerUserId: art.UserID,
        OwnerName: art.User || (isOwner ? 'You' : 'Shared'),
        IsOwnedByCurrentUser: isOwner,
        IsSharedWithMe: !isOwner,
        IsStarred: this.StarredArtifactIds.has(normArt),
        CanEdit: isOwner || directPerm?.CanEdit === true || colCanEdit,
        CanShare: isOwner || directPerm?.CanShare === true || colCanShare,
        CanDelete: isOwner || directPerm?.CanDelete === true || colCanDelete,
        CollectionIds: colEntities.map((c) => c.ID),
        CollectionNames: colEntities.map((c) => c.Name),
        ArtifactEntity: art,
      });
    }

    this.AllItems = items;
    if (this.ShowCardThumbnails) {
      this.scheduleCardPreviewAndPosterHydration(items);
    }
    this.syncArtifactSharedWithMeEntries(data.ArtifactPerms);

    // Build Collection tree
    const nodesByNormId = new Map<string, LibraryCollectionNode>();
    for (const col of readableCollections) {
      const normCol = NormalizeUUID(col.ID);
      const isColOwner = !col.OwnerID || UUIDsEqual(col.OwnerID, data.user.ID);
      const cp = rawColPermById.get(normCol);
      const colGrants = effectiveColGrants.get(normCol);
      const directCount = directArtifactsPerCollection.get(normCol)?.size ?? 0;

      nodesByNormId.set(normCol, {
        Id: col.ID,
        Name: col.Name,
        Description: col.Description || '',
        Icon: col.Icon || 'fa-solid fa-folder',
        Color: col.Color || 'var(--mj-brand-primary)',
        ParentId: col.ParentID || null,
        OwnerId: col.OwnerID || null,
        OwnerName: col.Owner || (isColOwner ? 'You' : 'Shared'),
        DirectItemCount: directCount,
        TotalItemCount: directCount,
        CanEdit: colGrants?.CanEdit === true || isColOwner || cp?.CanEdit === true,
        CanShare: colGrants?.CanShare === true || isColOwner || cp?.CanShare === true,
        CanDelete: colGrants?.CanDelete === true || isColOwner || cp?.CanDelete === true,
        Children: [],
        Entity: col,
      });
    }

    const roots: LibraryCollectionNode[] = [];
    for (const node of nodesByNormId.values()) {
      if (node.ParentId) {
        const parent = nodesByNormId.get(NormalizeUUID(node.ParentId));
        if (parent) {
          parent.Children.push(node);
          continue;
        }
      }
      roots.push(node);
    }

    const computeTotalItems = (n: LibraryCollectionNode): number => {
      let sum = n.DirectItemCount;
      for (const child of n.Children) {
        sum += computeTotalItems(child);
      }
      n.TotalItemCount = sum;
      return sum;
    };
    for (const r of roots) {
      computeTotalItems(r);
    }

    this.CollectionTree = roots;
    this.FlatCollections = Array.from(nodesByNormId.values());
    const hydratedScope = expectedScope ?? this.getPosterScopeKey();
    this.lastWorkspaceScopeKey = hydratedScope;
    this.lastPosterScopeKey = hydratedScope;

    if (this.SelectedCollectionId) {
      this.expandAncestorsOf(this.SelectedCollectionId);
    }
  }

  private classifyArtifactCategory(
    driverClass: string,
    typeName: string,
    contentMode: MJArtifactVersionEntity['ContentMode'],
  ): { Category: Exclude<LibraryCategoryFilter, 'all'>; Badge: string } {
    const lowerName = typeName.toLowerCase();
    if (driverClass === 'MarkdownArtifactViewerPlugin' || lowerName.includes('markdown')) {
      return { Category: 'documents', Badge: 'MJ Doc' };
    }
    if (driverClass === 'SpreadsheetArtifactViewerPlugin' || lowerName.includes('spreadsheet') || lowerName === 'csv') {
      return { Category: 'spreadsheets', Badge: 'MJ Sheet' };
    }
    if (driverClass === 'SlideDeckArtifactViewerPlugin' || lowerName.includes('presentation')) {
      return { Category: 'presentations', Badge: 'MJ Slides' };
    }
    if (driverClass === 'DiagramArtifactViewerPlugin' || lowerName === 'diagram') {
      return { Category: 'diagrams', Badge: 'MJ Diagram' };
    }
    if (driverClass === 'WorkflowArtifactViewerPlugin' || lowerName === 'workflow') {
      return { Category: 'diagrams', Badge: 'Workflow' };
    }
    if (
      driverClass === 'ComponentArtifactViewerPlugin' ||
      driverClass === 'WhiteboardArtifactViewerPlugin' ||
      driverClass === 'HtmlArtifactViewerPlugin'
    ) {
      return {
        Category: 'interactive',
        Badge: lowerName.includes('whiteboard') ? 'Whiteboard' : 'Interactive',
      };
    }
    if (lowerName === 'sql' || driverClass === 'DataArtifactViewerPlugin') {
      return { Category: 'queries', Badge: lowerName === 'sql' ? 'SQL Query' : 'Data' };
    }
    if (
      contentMode === 'File' ||
      driverClass === 'MediaStudioViewerPlugin' ||
      driverClass.includes('Pdf') ||
      driverClass.includes('Docx') ||
      driverClass.includes('Image') ||
      driverClass.includes('Video') ||
      driverClass.includes('Audio') ||
      lowerName === 'media' ||
      lowerName === 'image production' ||
      lowerName === 'video production' ||
      lowerName === 'audio production'
    ) {
      return { Category: 'files', Badge: typeName };
    }
    return { Category: 'documents', Badge: typeName };
  }

  private resolveDriveIcon(providerName: string): string {
    const lower = providerName.toLowerCase();
    if (lower.includes('google drive')) return 'fa-brands fa-google-drive';
    if (lower.includes('sharepoint') || lower.includes('onedrive') || lower.includes('azure')) return 'fa-brands fa-microsoft';
    if (lower.includes('aws') || lower.includes('s3')) return 'fa-brands fa-aws';
    if (lower.includes('dropbox')) return 'fa-brands fa-dropbox';
    if (lower.includes('box')) return 'fa-solid fa-box';
    return 'fa-solid fa-cloud';
  }

  private expandAncestorsOf(collectionId: string): void {
    const flatById = IndexByUUID(this.FlatCollections, (c) => c.Id);
    let cur = flatById.Get(collectionId) ?? null;
    const guard = new Set<string>();
    while (cur && !guard.has(cur.Id)) {
      guard.add(cur.Id);
      if (cur.ParentId) {
        this.ExpandedCollectionIds.add(NormalizeUUID(cur.ParentId));
        cur = flatById.Get(cur.ParentId) ?? null;
      } else {
        cur = null;
      }
    }
  }

  private applyRouteParamsInternal(params: LibraryExternalRouteParams): void {
    const fallbackMode: LibrarySurfaceMode = this.InitialDriveMode
      ? 'hub'
      : (this.InitialMode ?? this.preferredSurfaceMode ?? 'hub');
    const fallbackHubTab: LibraryHubTab = this.InitialDriveMode
      ? 'drives'
      : (this.InitialHubTab ?? 'overview');
    const fallbackSection: LibraryNavigatorSection = this.InitialSection ?? 'all';

    if (params.mode === 'hub' || params.mode === 'navigator') {
      this.SurfaceMode = params.mode;
    } else {
      this.SurfaceMode = fallbackMode;
    }

    if (params.tab && ['overview', 'collections', 'all', 'shared', 'shared-by-me', 'drives'].includes(params.tab)) {
      this.HubTab = params.tab as LibraryHubTab;
    } else {
      this.HubTab = fallbackHubTab;
    }

    if (
      params.section &&
      ['all', 'collections', 'shared', 'shared-by-me', 'starred', 'collection', 'drive'].includes(params.section)
    ) {
      this.NavigatorSection = params.section as LibraryNavigatorSection;
    } else if (params.mode !== 'hub') {
      this.NavigatorSection = fallbackSection;
    }

    if (
      params.collectionId &&
      !params.driveId &&
      (!params.section || params.section === 'collection')
    ) {
      this.SelectedCollectionId = params.collectionId;
      if (this.SurfaceMode !== 'hub' || params.section === 'collection') {
        this.NavigatorSection = 'collection';
      }
      this.expandAncestorsOf(params.collectionId);
      void this.resolveSelectedCollectionAncestryPermissions(params.collectionId);
    } else if (!params.section || params.section !== 'collection') {
      this.SelectedCollectionId = null;
    }

    if (params.driveId) {
      this.SelectedDriveId = params.driveId;
      this.DriveFolderPrefix = params.folder ?? '';
      if (this.SurfaceMode === 'hub') {
        this.HubTab = 'drives';
      } else {
        this.NavigatorSection = 'drive';
      }
    } else {
      this.SelectedDriveId = null;
      this.DriveFolderPrefix = '';
    }

    if (params.projectId) {
      this.ProjectsScope = 'project';
      this.SelectedProjectId = params.projectId;
    } else if (
      params.scope === 'projects-all' ||
      params.scope === 'projects-mine' ||
      params.scope === 'projects-shared' ||
      params.scope === 'projects-archived'
    ) {
      this.ProjectsScope = params.scope;
      this.SelectedProjectId = null;
    } else {
      this.ProjectsScope = null;
      this.SelectedProjectId = null;
    }

    this.SearchQuery = params.q ?? '';

    if (params.artifactId) {
      this.ActiveArtifactId = params.artifactId;
      const rawVersion =
        params.version != null ? String(params.version).trim().toLowerCase() : undefined;
      const parsedVer =
        rawVersion && rawVersion !== 'latest' ? Number(rawVersion) : undefined;
      this.ActiveVersionNumber =
        parsedVer !== undefined && Number.isFinite(parsedVer) && parsedVer > 0
          ? Math.floor(parsedVer)
          : undefined;
      this.ActivePageId = params.pageId?.trim() || null;
      this.ActiveElementId = params.elementId?.trim() || null;
      this.IsFullCanvasOpen =
        params.canvas === '1' || params.canvas === 'true' || params.canvas === true || this.SurfaceMode === 'hub';
      if (!this.AllItems.some((i) => UUIDsEqual(i.Id, params.artifactId!))) {
        void this.hydrateActiveArtifactIfMissing(params.artifactId);
      }
    } else {
      this.ActiveArtifactId = null;
      this.ActiveVersionNumber = undefined;
      this.ActivePageId = null;
      this.ActiveElementId = null;
      this.offPageActiveItem = null;
      this.IsFullCanvasOpen = false;
      const explicitHub = params.mode === 'hub';
      if (
        explicitHub ||
        (!params.mode && this.InitialMode !== 'navigator' && this.SurfaceMode === 'navigator')
      ) {
        this.SurfaceMode = 'hub';
      }
    }
  }

  private restoreUserPreferences(): void {
    const mode = UserInfoEngine.Instance.GetSetting(SETTING_SURFACE_MODE);
    if ((mode === 'hub' || mode === 'navigator') && !this.InitialMode) {
      this.preferredSurfaceMode = mode;
      // Only keep Navigator/Split active on startup if an artifact is already open
      this.SurfaceMode = mode === 'navigator' && !this.ActiveArtifactId ? 'hub' : mode;
    }
    const itemViewMode = UserInfoEngine.Instance.GetSetting(SETTING_ITEM_VIEW_MODE);
    if (itemViewMode === 'full' || itemViewMode === 'split') {
      this.PreferredItemViewMode = itemViewMode;
    }
    const listStyle = UserInfoEngine.Instance.GetSetting(SETTING_LIST_STYLE);
    if (listStyle === 'cards' || listStyle === 'list') {
      this.ListStyle = listStyle;
    }
    const railCollapsed = UserInfoEngine.Instance.GetSetting(SETTING_LEFT_RAIL_COLLAPSED);
    if (railCollapsed === '1' || railCollapsed === 'true') {
      this.LeftRailCollapsed = true;
    } else if (railCollapsed === '0' || railCollapsed === 'false') {
      this.LeftRailCollapsed = false;
    }
    const showThumbPref = UserInfoEngine.Instance.GetSetting(SETTING_SHOW_CARD_THUMBNAILS);
    if (showThumbPref === 'false' || showThumbPref === '0') {
      this.ShowCardThumbnails = false;
    } else if (showThumbPref === 'true' || showThumbPref === '1') {
      this.ShowCardThumbnails = true;
    }
    const starredRaw = UserInfoEngine.Instance.GetSetting(SETTING_STARRED_IDS);
    if (starredRaw) {
      try {
        const parsed = JSON.parse(starredRaw) as string[];
        if (Array.isArray(parsed)) {
          this.StarredArtifactIds = new Set(parsed.map((id) => NormalizeUUID(id)));
        }
      } catch (err) {
        LogError(`LibraryWorkspaceComponent: failed to parse ${SETTING_STARRED_IDS}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const pinnedProjectsRaw = UserInfoEngine.Instance.GetSetting(SETTING_PINNED_PROJECT_IDS);
    if (pinnedProjectsRaw) {
      try {
        const parsed = JSON.parse(pinnedProjectsRaw) as string[];
        if (Array.isArray(parsed)) {
          this.PinnedProjectIds = new UUIDSet(parsed);
        }
      } catch {
        this.PinnedProjectIds = new UUIDSet();
      }
    }
  }

  private static readonly POSTER_URL_EXPIRY_MARGIN_MS = 60_000; // re-mint signed poster URLs 60s before token expiry
  private static readonly MAX_CONCURRENT_POSTER_MINTS = 6; // bounded concurrency to avoid request storms on large libraries
  private static readonly INITIAL_LAZY_PREVIEW_BATCH_SIZE = 24; // initial viewport batch when IntersectionObserver is unavailable
  private static nextProviderScopeId = 1;
  private static readonly providerScopeIds = new WeakMap<object, number>();

  private readonly posterUrlCache = new Map<string, { url: string; expiresAtMs: number | null }>();
  private readonly posterUrlInFlight = new Map<string, Promise<void>>();
  private readonly failedPosterKeys = new Set<string>();
  private lastPosterScopeKey: string | null = null;
  private posterRefreshScheduledScope: string | null = null;
  private activePosterMints = 0;
  private readonly posterMintWaiters: Array<{ scopeKey: string; resolve: (acquired: boolean) => void }> = [];

  /**
   * Acquires one slot from the strict component-wide poster mint semaphore (`MAX_CONCURRENT_POSTER_MINTS`).
   * Returns `false` if the scope changed or component was destroyed while queued so obsolete waiters
   * release immediately without dispatching a request (R10-M14, R11-M14).
   */
  private async acquirePosterMintSlot(scopeKey: string): Promise<boolean> {
    if (this.isDestroyed || this.getPosterScopeKey() !== scopeKey) {
      return false;
    }
    if (this.activePosterMints < LibraryWorkspaceComponent.MAX_CONCURRENT_POSTER_MINTS) {
      this.activePosterMints++;
      return true;
    }
    return await new Promise<boolean>((resolve) => {
      this.posterMintWaiters.push({ scopeKey, resolve });
    });
  }

  private releasePosterMintSlot(): void {
    while (this.posterMintWaiters.length > 0) {
      const next = this.posterMintWaiters.shift()!;
      if (this.isDestroyed || this.getPosterScopeKey() !== next.scopeKey) {
        // Stale waiter: wake with `acquired=false` without transferring the active slot.
        next.resolve(false);
        continue;
      }
      // Transfer slot ownership directly to the next active waiter (R10-M14, R11-M14).
      next.resolve(true);
      return;
    }
    this.activePosterMints = Math.max(0, this.activePosterMints - 1);
  }

  private getPosterScopeKey(): string {
    let providerScope = 'default';
    let providerUserTag = 'anon';
    let providerTenantTag = 'default-tenant';
    if (this.ProviderToUse && typeof this.ProviderToUse === 'object') {
      let id = LibraryWorkspaceComponent.providerScopeIds.get(this.ProviderToUse);
      if (id === undefined) {
        id = LibraryWorkspaceComponent.nextProviderScopeId++;
        LibraryWorkspaceComponent.providerScopeIds.set(this.ProviderToUse, id);
      }
      providerScope = `p${id}`;
      if (
        'CurrentUser' in this.ProviderToUse &&
        this.ProviderToUse.CurrentUser &&
        typeof this.ProviderToUse.CurrentUser === 'object'
      ) {
        const provUser = this.ProviderToUse.CurrentUser as {
          ID?: unknown;
          TenantContext?: { TenantID?: unknown } | null;
        };
        if (typeof provUser.ID === 'string' && provUser.ID.trim().length > 0) {
          providerUserTag = NormalizeUUID(provUser.ID);
        }
        if (typeof provUser.TenantContext?.TenantID === 'string' && provUser.TenantContext.TenantID.trim().length > 0) {
          providerTenantTag = provUser.TenantContext.TenantID.trim().toLowerCase();
        }
      }
    }
    const effectiveUserTag = this.EffectiveUser?.ID ? NormalizeUUID(this.EffectiveUser.ID) : 'anon';
    const effectiveTenantTag =
      typeof this.EffectiveUser?.TenantContext?.TenantID === 'string' &&
      this.EffectiveUser.TenantContext.TenantID.trim().length > 0
        ? this.EffectiveUser.TenantContext.TenantID.trim().toLowerCase()
        : 'default-tenant';
    const envTag = this.EffectiveEnvironmentId ? NormalizeUUID(this.EffectiveEnvironmentId) : 'default-env';
    // R11-H10 / H3: Include tenant and environment identity alongside provider + user ID so principal/env switches purge cached previews and posters.
    return `${providerScope}:${effectiveUserTag}:${effectiveTenantTag}:${providerUserTag}:${providerTenantTag}:${envTag}`;
  }

  private getPosterCacheKey(fileId: string): string {
    return `${this.getPosterScopeKey()}:${NormalizeUUID(fileId)}`;
  }

  private isPosterCacheEntryFresh(entry: { url: string; expiresAtMs: number | null } | undefined): boolean {
    if (!entry) return false;
    if (entry.expiresAtMs == null) return true;
    return Date.now() < entry.expiresAtMs - LibraryWorkspaceComponent.POSTER_URL_EXPIRY_MARGIN_MS;
  }

  private getFreshCachedPosterUrl(fileId: string | null | undefined): string | null {
    const trimmed = fileId?.trim();
    if (!trimmed) return null;
    const entry = this.posterUrlCache.get(this.getPosterCacheKey(trimmed));
    return entry && this.isPosterCacheEntryFresh(entry) ? entry.url : null;
  }

  private hasExecuteGQL(provider: unknown): boolean {
    return (
      typeof provider === 'object' &&
      provider !== null &&
      'ExecuteGQL' in provider &&
      typeof (provider as { ExecuteGQL?: unknown }).ExecuteGQL === 'function'
    );
  }

  public ToggleCardThumbnails(): void {
    this.ShowCardThumbnails = !this.ShowCardThumbnails;
    this.saveSettingSafe(SETTING_SHOW_CARD_THUMBNAILS, this.ShowCardThumbnails ? 'true' : 'false');
    if (this.ShowCardThumbnails) {
      this.resetCardIntersectionObserver();
      this.scheduleCardPreviewAndPosterHydration(this.AllItems);
    } else {
      this.resetCardIntersectionObserver();
      this.pendingPreviewVersionIds?.clear();
    }
    this.cdr.detectChanges();
  }

  private resetCardIntersectionObserver(): void {
    if (this.cardIntersectionObserver) {
      this.cardIntersectionObserver.disconnect();
      this.cardIntersectionObserver = null;
    }
    this.observedCardElements?.clear();
  }

  private initCardIntersectionObserver(): void {
    if (typeof IntersectionObserver !== 'function' || this.cardIntersectionObserver || this.isDestroyed) {
      return;
    }
    this.cardIntersectionObserver = new IntersectionObserver(
      (entries) => {
        if (this.isDestroyed || !this.ShowCardThumbnails) {
          return;
        }
        const newlyVisibleItems: LibraryItemSummary[] = [];
        const itemsByNormId = IndexByUUID(this.AllItems, (i) => i.Id);
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            continue;
          }
          const artifactId = this.observedCardElements.get(entry.target);
          this.cardIntersectionObserver?.unobserve(entry.target);
          this.observedCardElements.delete(entry.target);
          if (!artifactId) {
            continue;
          }
          const item = itemsByNormId.Get(artifactId);
          if (item) {
            newlyVisibleItems.push(item);
          }
        }
        if (newlyVisibleItems.length > 0) {
          this.enqueueLazyPreviewHydrationForItems(newlyVisibleItems);
        }
      },
      { rootMargin: '200px 0px', threshold: 0 },
    );
  }

  private observeRenderedCards(): void {
    if (this.isDestroyed || !this.ShowCardThumbnails || !this.cardElements) {
      return;
    }
    if (this.invalidateWorkspaceIfScopeChanged(this.getPosterScopeKey())) {
      return;
    }
    const refs = this.cardElements.toArray();
    if (refs.length === 0) {
      this.resetCardIntersectionObserver();
      return;
    }
    const hasRealLayout = refs.some((ref) => {
      const rect = ref.nativeElement.getBoundingClientRect?.();
      return Boolean(rect && (rect.width > 0 || rect.height > 0));
    });
    const itemsByNormId = IndexByUUID(this.AllItems, (i) => i.Id);

    // Always attach IntersectionObserver when supported (including initially hidden tabs) so
    // remaining cards hydrate cleanly once laid out and scrolled into view.
    if (typeof IntersectionObserver === 'function') {
      if (!this.cardIntersectionObserver) {
        this.initCardIntersectionObserver();
      }
      if (this.cardIntersectionObserver) {
        const liveElements = new Set<Element>();
        for (const ref of refs) {
          const el = ref.nativeElement;
          const artifactId = el.getAttribute('data-artifact-id');
          if (!artifactId) {
            continue;
          }
          liveElements.add(el);
          if (this.observedCardElements.has(el)) {
            continue;
          }
          const item = itemsByNormId.Get(artifactId);
          if (!item) {
            continue;
          }
          const normVer = item.LatestVersionId ? NormalizeUUID(item.LatestVersionId) : null;
          const needsConfig = Boolean(
            normVer &&
              !this.hydratedPreviewVersionIds?.has(normVer) &&
              !this.inFlightPreviewVersionIds?.has(normVer),
          );
          const needsPoster = Boolean(item.PosterFileId?.trim() && !item.PosterUrl);
          if (needsConfig || needsPoster) {
            this.observedCardElements.set(el, artifactId);
            this.cardIntersectionObserver.observe(el);
          }
        }
        for (const existing of Array.from(this.observedCardElements.keys())) {
          if (!liveElements.has(existing)) {
            this.cardIntersectionObserver.unobserve(existing);
            this.observedCardElements.delete(existing);
          }
        }
      }
    }

    // In headless/JSDOM test environments with zero layout boxes, IntersectionObserver stubs
    // never emit intersecting entries — hydrate the initial visible slice directly while keeping
    // the observer armed for real browsers where a hidden tab later becomes visible.
    if (typeof IntersectionObserver !== 'function' || !hasRealLayout) {
      const renderedItems: LibraryItemSummary[] = [];
      for (const ref of refs) {
        const artifactId = ref.nativeElement.getAttribute('data-artifact-id');
        const item = artifactId ? itemsByNormId.Get(artifactId) : undefined;
        if (item) {
          renderedItems.push(item);
        }
      }
      const posterItems = renderedItems.filter((item) => Boolean(item.PosterFileId?.trim()));
      if (posterItems.length > 0) {
        void this.resolvePosterThumbnailsForItems(posterItems);
      }
      this.enqueueLazyPreviewHydrationForItems(
        renderedItems.slice(0, LibraryWorkspaceComponent.INITIAL_LAZY_PREVIEW_BATCH_SIZE),
        true,
      );
    }
  }

  private scheduleCardPreviewAndPosterHydration(items: ReadonlyArray<LibraryItemSummary>): void {
    if (this.isDestroyed || !this.ShowCardThumbnails) {
      return;
    }
    const refs = this.cardElements?.toArray() ?? [];
    const hasRealLayout =
      typeof IntersectionObserver === 'function' &&
      refs.some((ref) => {
        const rect = ref.nativeElement.getBoundingClientRect?.();
        return Boolean(rect && (rect.width > 0 || rect.height > 0));
      });
    // When running in a real browser DOM with active layout, defer Configuration + poster
    // hydration to IntersectionObserver on rendered cards.
    if (hasRealLayout) {
      this.observeRenderedCards();
      return;
    }
    if (typeof IntersectionObserver === 'function' && this.cardElements && refs.length === 0) {
      // Wait for notifyViewCheck() to render card elements so cardElements.changes runs observeRenderedCards().
      return;
    }
    // Non-DOM / JSDOM fallback: hydrate inline posters immediately and fetch Configuration only
    // for the initial viewport slice (never all 200 items eagerly).
    const posterItems = items.filter((item) => Boolean(item.PosterFileId?.trim()));
    if (posterItems.length > 0) {
      void this.resolvePosterThumbnailsForItems(posterItems);
    }
    const initialViewportSlice = items.slice(0, LibraryWorkspaceComponent.INITIAL_LAZY_PREVIEW_BATCH_SIZE);
    this.enqueueLazyPreviewHydrationForItems(initialViewportSlice, true);
  }

  private enqueueLazyPreviewHydrationForItems(
    items: ReadonlyArray<LibraryItemSummary>,
    skipPosterMintIfAlreadyScheduled = false,
  ): void {
    if (this.isDestroyed || !this.ShowCardThumbnails) {
      return;
    }
    if (this.invalidateWorkspaceIfScopeChanged(this.getPosterScopeKey())) {
      return;
    }
    this.hydratedPreviewVersionIds ??= new Set<string>();
    this.inFlightPreviewVersionIds ??= new Set<string>();
    this.pendingPreviewVersionIds ??= new Set<string>();

    const posterItemsToMint: LibraryItemSummary[] = [];
    for (const item of items) {
      const latestVerId = item.LatestVersionId?.trim();
      const normVer = latestVerId ? NormalizeUUID(latestVerId) : null;
      if (
        latestVerId &&
        normVer &&
        !this.hydratedPreviewVersionIds.has(normVer) &&
        !this.inFlightPreviewVersionIds.has(normVer)
      ) {
        this.pendingPreviewVersionIds.add(latestVerId);
      } else if (!skipPosterMintIfAlreadyScheduled && item.PosterFileId?.trim() && !item.PosterUrl) {
        posterItemsToMint.push(item);
      }
    }

    if (posterItemsToMint.length > 0) {
      void this.resolvePosterThumbnailsForItems(posterItemsToMint);
    }
    if (this.pendingPreviewVersionIds.size > 0 && !this.previewHydrationScheduled) {
      this.previewHydrationScheduled = true;
      queueMicrotask(() => {
        this.previewHydrationScheduled = false;
        void this.flushPendingPreviewHydrations();
      });
    }
  }

  private async flushPendingPreviewHydrations(): Promise<void> {
    if (this.isDestroyed || !this.ShowCardThumbnails || !this.pendingPreviewVersionIds?.size) {
      return;
    }
    const user = this.EffectiveUser;
    const md = this.ProviderToUse;
    if (!user || !md) {
      this.pendingPreviewVersionIds.clear();
      return;
    }
    const scopeKey = this.getPosterScopeKey();
    if (this.invalidateWorkspaceIfScopeChanged(scopeKey)) {
      return;
    }
    if (this.lastWorkspaceScopeKey == null) {
      this.lastWorkspaceScopeKey = scopeKey;
    }
    const generation = this.reloadGeneration;
    const batchVersionIds = Array.from(this.pendingPreviewVersionIds);
    this.pendingPreviewVersionIds.clear();

    this.hydratedPreviewVersionIds ??= new Set<string>();
    this.inFlightPreviewVersionIds ??= new Set<string>();
    this.lazyHydratedPosterItemIds ??= new Set<string>();
    this.versionConfigCache ??= new Map<string, string | null>();
    const toFetch = batchVersionIds.filter((id) => {
      const norm = NormalizeUUID(id);
      return !this.hydratedPreviewVersionIds.has(norm) && !this.inFlightPreviewVersionIds.has(norm);
    });
    if (toFetch.length === 0) {
      return;
    }
    const fetchedNorms = toFetch.map((id) => NormalizeUUID(id));
    for (const norm of fetchedNorms) {
      this.inFlightPreviewVersionIds.add(norm);
    }

    try {
      const rv = RunView.FromMetadataProvider(md);
      const configsByNormVer = await LoadArtifactVersionConfigurations(rv, user, toFetch);
      if (this.isReloadStale(generation) || this.getPosterScopeKey() !== scopeKey) {
        return;
      }

      const allTypes = ArtifactMetadataEngine.Instance.ArtifactTypes ?? [];
      const typeById = IndexByUUID(allTypes, (t) => t.ID);
      const newlyDiscoveredPosterItems: LibraryItemSummary[] = [];
      let changed = false;

      for (const [normVer, rawConfig] of configsByNormVer.entries()) {
        this.hydratedPreviewVersionIds.add(normVer);
        this.versionConfigCache.set(`${scopeKey}:${normVer}`, rawConfig ?? null);
      }

      const nextItems = this.AllItems.map((item) => {
        const verId = item.LatestVersionId?.trim();
        if (!verId) {
          return item;
        }
        const normVer = NormalizeUUID(verId);
        if (!configsByNormVer.has(normVer)) {
          return item;
        }
        const rawConfig = configsByNormVer.get(normVer) ?? null;
        if (!rawConfig) {
          return item;
        }

        const parsedConfig = ParseArtifactVersionConfiguration(rawConfig);
        const typeEntity = typeById.Get(item.TypeId) ?? item.TypeName;
        const thumbPolicy = ResolveArtifactTypeThumbnailPolicy(typeEntity, allTypes, item.DriverClass);
        const allowPreview = thumbPolicy.Enabled && thumbPolicy.Mode === 'Rendered';
        const nextSnapshot = allowPreview ? parsedConfig?.previewSnapshot ?? item.PreviewSnapshot ?? null : null;
        const nextThumb = allowPreview ? parsedConfig?.thumbnailDataUrl ?? item.ThumbnailDataUrl ?? null : null;
        const discoveredPosterId = GetPosterFileIdFromConfig(rawConfig);
        const nextPosterFileId = discoveredPosterId ?? item.PosterFileId ?? null;
        const nextPosterUrl = this.getFreshCachedPosterUrl(nextPosterFileId) ?? item.PosterUrl ?? null;

        if (discoveredPosterId && !item.PosterFileId) {
          this.lazyHydratedPosterItemIds.add(NormalizeUUID(item.Id));
        }

        if (
          nextSnapshot !== item.PreviewSnapshot ||
          nextThumb !== item.ThumbnailDataUrl ||
          nextPosterFileId !== item.PosterFileId ||
          nextPosterUrl !== item.PosterUrl
        ) {
          changed = true;
          const updated: LibraryItemSummary = {
            ...item,
            PreviewSnapshot: nextSnapshot,
            ThumbnailDataUrl: nextThumb,
            PosterFileId: nextPosterFileId,
            PosterUrl: nextPosterUrl,
            ThumbnailPolicyMode: thumbPolicy.Mode,
          };
          if (nextPosterFileId && !nextPosterUrl) {
            newlyDiscoveredPosterItems.push(updated);
          }
          return updated;
        }
        return item;
      });

      if (changed) {
        this.AllItems = nextItems;
        this.notifyViewCheck();
      }
      if (newlyDiscoveredPosterItems.length > 0 && this.ShowCardThumbnails) {
        void this.resolvePosterThumbnailsForItems(newlyDiscoveredPosterItems);
      }
    } catch {
      // Non-fatal: cards retain clean icon/category wireframes if lazy preview fetch fails
    } finally {
      if (!this.isReloadStale(generation) && this.getPosterScopeKey() === scopeKey) {
        for (const norm of fetchedNorms) {
          this.inFlightPreviewVersionIds.delete(norm);
        }
      }
    }
  }

  /** Falls back cleanly to the card's preview/icon when a poster image fails to load (M8). */
  public OnPosterThumbError(item: LibraryItemSummary): void {
    const posterId = item.PosterFileId?.trim();
    if (!posterId) {
      return;
    }
    const cacheKey = this.getPosterCacheKey(posterId);
    const cached = this.posterUrlCache.get(cacheKey);
    // If the cached token expired before load, clear cache and trigger one refresh; otherwise fall back to icon.
    if (cached && !this.isPosterCacheEntryFresh(cached)) {
      this.posterUrlCache.delete(cacheKey);
      this.AllItems = this.AllItems.map((row) =>
        UUIDsEqual(row.Id, item.Id) ? { ...row, PosterUrl: null } : row,
      );
      void this.resolvePosterThumbnailsForItems([item]);
    } else {
      this.failedPosterKeys.add(cacheKey);
      this.posterUrlCache.delete(cacheKey);
      this.AllItems = this.AllItems.map((row) =>
        UUIDsEqual(row.Id, item.Id) ? { ...row, PosterUrl: null } : row,
      );
    }
    this.cdr.detectChanges();
  }

  /**
   * Resolves authenticated streaming URLs for Library items carrying a verified `PosterFileId`
   * (such as Video Production artifacts) with bounded concurrency, principal/provider-scoped expiry
   * caching, and generation checks so obsolete async responses are discarded (M7, M8).
   */
  /**
   * Detects in-place `Provider.CurrentUser` mutations once poster batches have settled so
   * stale signed poster URLs are purged from cards immediately on change detection (R7-M2).
   */
  public ngDoCheck(): void {
    if (this.isDestroyed) {
      return;
    }
    const trackedScope = this.lastWorkspaceScopeKey ?? this.lastPosterScopeKey ?? null;
    if (trackedScope === null) {
      return;
    }
    const currentScope = this.getPosterScopeKey();
    if (currentScope !== trackedScope) {
      this.invalidateWorkspaceForScopeChange(currentScope);
    }
  }

  /**
   * Synchronously purges all principal/provider/environment-bound workspace state when the active
   * scope changes so a previous user's items, previews, collections, shares, selection, or caches
   * can never remain visible or be re-used under a different principal or environment (H3).
   */
  private invalidateWorkspaceForScopeChange(nextScope: string, scheduleReload = true): void {
    if (this.isDestroyed) {
      return;
    }
    this.reloadGeneration++;
    this.offPageArtifactRequestSeq++;
    this.IsLoadingMore = false;
    this.IsStreamingSharedPermissions = false;
    this.IsDriveSyncing = false;
    this.DraggingItemId = null;
    this.DragOverCollectionId = null;
    this.DriveFolderPrefix = '';
    this.IsCreateDialogOpen = false;
    this.DefaultSynthesisArtifactIds = [];
    this.IsExportDriveDialogOpen = false;
    this.ExportingItem = null;
    this.ExportingVersionNumber = null;
    this.IsCollectionFormOpen = false;
    this.EditingCollectionEntity = undefined;
    this.ParentCollectionForNew = undefined;
    this.IsCollectionShareOpen = false;
    this.SharingCollectionEntity = null;
    this.SharingCollectionPerm = null;
    this.IsArtifactShareOpen = false;
    this.SharingArtifactEntity = null;
    this.IsSaveToCollectionOpen = false;
    this.SaveToCollectionArtifact = null;
    this.SaveToCollectionExcludedIds = [];
    this.IsTransferDialogOpen = false;
    this.AllItems = [];
    this.FlatCollections = [];
    this.CollectionTree = [];
    this.SharedWithMeEntries = [];
    this.SharedByMeEntries = [];
    this.ConnectedDrives = [];
    this.cachedWorkspaceRecords = null;
    this.ActiveArtifactId = null;
    this.ActiveVersionNumber = undefined;
    this.IsFullCanvasOpen = false;
    this.ActivePageId = null;
    this.ActiveElementId = null;
    this.offPageActiveItem = null;
    this.SelectedCollectionId = null;
    this.SelectedDriveId = null;
    this.LoadedArtifactCount = 0;
    this.TotalArtifactCount = 0;
    this.ownedArtifactOffset = 0;
    this.directSharedArtifactOffset = 0;
    this.allDirectSharedArtIds = [];
    this.StarredArtifactIds?.clear();
    this.collectionPermByColId?.clear();
    this.collectionLinksByCollectionAndVersion?.clear();
    this.collectionLinksByCollectionAndArtifact?.clear();
    this.engineReadableArtifactIds?.clear();
    this.posterUrlCache?.clear();
    this.failedPosterKeys?.clear();
    this.versionConfigCache?.clear();
    this.hydratedPreviewVersionIds?.clear();
    this.inFlightPreviewVersionIds?.clear();
    this.pendingPreviewVersionIds?.clear();
    this.lazyHydratedPosterItemIds?.clear();
    this.cachedFilteredItemsSource = null;
    this.cachedFilteredItemsKey = '';
    this.cachedFilteredItems = [];
    this.cachedFilteredColsSource = null;
    this.cachedFilteredColsQuery = '';
    this.cachedFilteredCols = [];
    this.resetCardIntersectionObserver();
    this.lastPosterScopeKey = nextScope;
    this.lastWorkspaceScopeKey = nextScope;
    this.cdr?.markForCheck();

    if (scheduleReload && this.hasInitializedWorkspace && this.posterRefreshScheduledScope !== nextScope) {
      this.posterRefreshScheduledScope = nextScope;
      queueMicrotask(() => {
        if (this.isDestroyed || this.getPosterScopeKey() !== nextScope) {
          if (this.posterRefreshScheduledScope === nextScope) {
            this.posterRefreshScheduledScope = null;
          }
          return;
        }
        void this.loadWorkspaceData(false).finally(() => {
          if (this.posterRefreshScheduledScope === nextScope) {
            this.posterRefreshScheduledScope = null;
          }
        });
      });
    }
  }

  private invalidateWorkspaceIfScopeChanged(currentScope: string): boolean {
    if (this.isDestroyed) {
      return false;
    }
    const priorScope = this.lastWorkspaceScopeKey ?? this.lastPosterScopeKey ?? null;
    if (priorScope !== null && priorScope !== currentScope) {
      this.invalidateWorkspaceForScopeChange(currentScope);
      return true;
    }
    return false;
  }

  private async resolvePosterThumbnailsForItems(items: ReadonlyArray<LibraryItemSummary>): Promise<void> {
    if (this.isDestroyed || !this.hasExecuteGQL(this.ProviderToUse) || !this.ShowCardThumbnails) {
      return;
    }

    const scopeKey = this.getPosterScopeKey();
    if (this.invalidateWorkspaceIfScopeChanged(scopeKey)) {
      return;
    }
    if (this.lastPosterScopeKey == null) {
      this.lastPosterScopeKey = scopeKey;
    }
    if (this.lastWorkspaceScopeKey == null) {
      this.lastWorkspaceScopeKey = scopeKey;
    }
    const effectiveItems = items;
    const provider = this.ProviderToUse;
    const pendingEntries: Array<{ fileId: string; cacheKey: string }> = [];
    const awaitedExisting: Promise<void>[] = [];
    const seenKeys = new Set<string>();

    for (const item of effectiveItems) {
      const posterId = item.PosterFileId?.trim();
      if (!posterId) continue;
      const cacheKey = `${scopeKey}:${NormalizeUUID(posterId)}`;
      if (seenKeys.has(cacheKey) || this.failedPosterKeys.has(cacheKey)) continue;
      seenKeys.add(cacheKey);

      const cached = this.posterUrlCache.get(cacheKey);
      if (this.isPosterCacheEntryFresh(cached)) {
        continue;
      }
      const inFlightPromise = this.posterUrlInFlight.get(cacheKey);
      if (inFlightPromise) {
        // Share the existing in-flight mint promise instead of skipping & stranding (M8).
        awaitedExisting.push(inFlightPromise);
        continue;
      }
      pendingEntries.push({ fileId: posterId, cacheKey });
    }

    if (pendingEntries.length > 0) {
      // R9-M14: Enforce component-wide concurrency across ALL overlapping/replacement batches via
      // the shared slot semaphore rather than spawning independent per-batch worker pools.
      const tasks = pendingEntries.map((entry) => {
        const existingPromise = this.posterUrlInFlight.get(entry.cacheKey);
        if (existingPromise) {
          return existingPromise;
        }
        const mintPromise = (async (): Promise<void> => {
          const acquired = await this.acquirePosterMintSlot(scopeKey);
          if (!acquired) {
            this.posterUrlInFlight.delete(entry.cacheKey);
            return;
          }
          try {
            if (this.isDestroyed || this.getPosterScopeKey() !== scopeKey || !this.ShowCardThumbnails) {
              return;
            }
            const result = await MintMediaAccessUrl(provider, entry.fileId);
            if (this.isDestroyed) {
              return;
            }
            if (result?.Success && result.Url) {
              const parsedExpiry = result.ExpiresAt ? Date.parse(result.ExpiresAt) : NaN;
              const expiresAtMs = Number.isFinite(parsedExpiry) ? parsedExpiry : null;
              // Cache under the provider+user-scoped key so overlapping batches reuse valid results (M8).
              this.posterUrlCache.set(entry.cacheKey, { url: result.Url, expiresAtMs });
            } else {
              // Evict stale/near-expiry cache entry on denied or failed replacement mint (R7-M3).
              this.posterUrlCache.delete(entry.cacheKey);
            }
          } finally {
            this.releasePosterMintSlot();
            this.posterUrlInFlight.delete(entry.cacheKey);
          }
          if (this.isDestroyed) {
            return;
          }
          // Apply settled poster update progressively so one slow card never blocks another card's update/eviction (R7-M3).
          this.applyCachedPostersForScope(scopeKey);
        })();
        this.posterUrlInFlight.set(entry.cacheKey, mintPromise);
        return mintPromise;
      });
      await Promise.all(tasks);
    }

    if (this.isDestroyed) {
      return;
    }

    if (awaitedExisting.length > 0) {
      await Promise.all(awaitedExisting);
    }

    if (this.isDestroyed) {
      return;
    }

    this.applyCachedPostersForScope(scopeKey);
  }

  private applyCachedPostersForScope(scopeKey: string): void {
    if (this.isDestroyed) {
      return;
    }
    // Only discard if provider/principal scope changed or thumbnails were turned off (R4-M4:
    // overlapping disjoint batches like a viewer save for another card must NOT cancel each other).
    const currentScopeKey = this.getPosterScopeKey();
    if (currentScopeKey !== scopeKey || !this.ShowCardThumbnails) {
      if (currentScopeKey !== scopeKey) {
        // Invalidate the prior principal's workspace once on scope transition; once transitioned,
        // late obsolete workers must NOT clear or re-trigger the new scope's workspace/posters (R8-M4, R10-M15, H3).
        this.invalidateWorkspaceIfScopeChanged(currentScopeKey);
      }
      return;
    }

    let appliedChange = false;
    const nextItems = this.AllItems.map((item) => {
      const posterId = item.PosterFileId?.trim();
      if (!posterId) {
        return item;
      }
      const cacheKey = this.getPosterCacheKey(posterId);
      const cached = this.posterUrlCache.get(cacheKey);
      const isUsable = Boolean(cached && (cached.expiresAtMs == null || Date.now() < cached.expiresAtMs));
      if (cached && isUsable) {
        if (item.PosterUrl !== cached.url) {
          appliedChange = true;
          return { ...item, PosterUrl: cached.url };
        }
        return item;
      }
      // Never retain a previous principal's or denied poster URL on cards (R6-M2, R7-M3).
      if (item.PosterUrl) {
        appliedChange = true;
        return { ...item, PosterUrl: null };
      }
      return item;
    });
    if (appliedChange) {
      this.AllItems = nextItems;
      this.cdr.detectChanges();
    }
  }

  private saveSettingSafe(key: string, value: string): void {
    UserInfoEngine.Instance.SetSettingDebounced(key, value);
  }

  /**
   * Server-scoped artifact rows already have read checks. Keep the existing local ownership,
   * direct and inherited grants, and ask the engine only about otherwise unresolved rows.
   * A fallback read never grants edit, share or delete.
   */
  private async resolveAdditionalReadAccess(
    records: ScopedWorkspaceRecords,
    user: UserInfo,
    grants: ReadonlyMap<string, CollectionGrants>,
  ): Promise<Set<string>> {
    const readable = new Set<string>();
    const direct = new UUIDSet(records.ArtifactPerms.filter(p => p.CanRead).map(p => p.ArtifactID));
    const candidates = records.Artifacts.filter(a => !UUIDsEqual(a.UserID, user.ID) && !direct.Has(a.ID));
    if (!candidates.length) return readable;

    const linkedVersions = new UUIDSet(records.CollectionLinks
      .filter(link => grants.get(NormalizeUUID(link.CollectionID))?.CanRead)
      .map(link => link.ArtifactVersionID));
    const inherited = new UUIDSet(records.Versions.filter(v => linkedVersions.Has(v.ID)).map(v => v.ArtifactID));
    const unresolved = candidates.filter(a => !inherited.Has(a.ID)).map(a => a.ID);
    if (!unresolved.length) return readable;

    try {
      const permissions = await ArtifactPermissionEngine.Instance.ResolvePermissionsBatch(this.ProviderToUse, unresolved, user);
      for (const id of unresolved) {
        if (permissions.get(id)?.CanRead) readable.add(NormalizeUUID(id));
      }
    } catch {
      // Unresolved rows remain hidden when delegated access cannot be confirmed.
    }
    return readable;
  }

  private async resolveSelectedCollectionAncestryPermissions(collectionId: string): Promise<void> {
    const engine = ArtifactPermissionEngine.Instance;
    const user = this.EffectiveUser;
    if (!collectionId || !user || typeof engine?.ResolveCollectionAncestryPermissions !== 'function') {
      return;
    }
    try {
      const resolved = await engine.ResolveCollectionAncestryPermissions(
        this.ProviderToUse,
        collectionId,
        user,
      );
      if (this.isDestroyed || !UUIDsEqual(this.SelectedCollectionId, collectionId)) {
        return;
      }
      const normCol = NormalizeUUID(collectionId);
      const existingPerm = this.collectionPermByColId.get(normCol);
      if (resolved.CanRead) {
        this.collectionPermByColId.set(normCol, {
          id: existingPerm?.id ?? '',
          collectionId,
          userId: user.ID,
          userName: existingPerm?.userName ?? user.Name ?? '',
          canRead: resolved.CanRead,
          canEdit: existingPerm?.canEdit || resolved.CanEdit,
          canShare: existingPerm?.canShare || resolved.CanShare,
          canDelete: existingPerm?.canDelete || resolved.CanDelete,
          sharedByUserId: existingPerm?.sharedByUserId ?? null,
          sharedByUserName: existingPerm?.sharedByUserName ?? null,
          sharedAt: existingPerm?.sharedAt ?? new Date(),
        });
      }
      const node = this.FlatCollections.find((c) => UUIDsEqual(c.Id, collectionId));
      if (node) {
        const nextEdit = node.CanEdit || resolved.CanEdit;
        const nextShare = node.CanShare || resolved.CanShare;
        const nextDelete = node.CanDelete || resolved.CanDelete;
        if (node.CanEdit !== nextEdit || node.CanShare !== nextShare || node.CanDelete !== nextDelete) {
          node.CanEdit = nextEdit;
          node.CanShare = nextShare;
          node.CanDelete = nextDelete;
          this.notifyViewCheck();
        }
      }
    } catch {
      // Graceful fallback when running with mock metadata providers
    }
  }

  private async hydrateActiveArtifactIfMissing(artifactId: string): Promise<void> {
    const requestScope = this.getPosterScopeKey();
    if (this.invalidateWorkspaceIfScopeChanged(requestScope)) {
      return;
    }
    const targetId = artifactId.trim();
    const user = this.EffectiveUser;
    if (!targetId || !user) return;
    if (this.AllItems.some((i) => UUIDsEqual(i.Id, targetId))) {
      this.offPageActiveItem = null;
      return;
    }

    const reqSeq = ++this.offPageArtifactRequestSeq;
    if (this.lastWorkspaceScopeKey == null) {
      this.lastWorkspaceScopeKey = requestScope;
    }
    const md = this.ProviderToUse;
    try {
      const [perms, artifact, verRes] = await Promise.all([
        typeof ArtifactPermissionEngine.Instance?.ResolvePermissions === 'function'
          ? ArtifactPermissionEngine.Instance.ResolvePermissions(md, targetId, user).catch(() => ({
              CanRead: false,
              CanEdit: false,
              CanShare: false,
              CanDelete: false,
            }))
          : Promise.resolve({ CanRead: false, CanEdit: false, CanShare: false, CanDelete: false }),
        md.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', user).then(async (e) =>
          (await e.Load(targetId)) ? e : null,
        ),
        RunView.FromMetadataProvider(md).RunView<VersionSummaryRow>(
          {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ArtifactID='${EscapeSQLString(targetId)}'`,
            Fields: VERSION_SUMMARY_FIELDS,
            OrderBy: 'VersionNumber DESC',
            MaxRows: 1,
            ResultType: 'simple',
          },
          user,
        ),
      ]);

      const currentScope = this.getPosterScopeKey();
      if (currentScope !== requestScope) {
        this.invalidateWorkspaceIfScopeChanged(currentScope);
        return;
      }

      if (
        this.isDestroyed ||
        reqSeq !== this.offPageArtifactRequestSeq ||
        !UUIDsEqual(this.ActiveArtifactId, targetId) ||
        !artifact
      ) {
        return;
      }

      const isOwner = UUIDsEqual(artifact.UserID, user.ID);
      const canRead = isOwner || perms.CanRead === true;
      if (!canRead) {
        return;
      }

      const latest = verRes.Success && verRes.Results && verRes.Results.length > 0 ? verRes.Results[0] : null;
      const allTypes = ArtifactMetadataEngine.Instance.ArtifactTypes ?? [];
      const typeEntity = allTypes.find((t) => UUIDsEqual(t.ID, artifact.TypeID));
      const driverClass = typeEntity?.DriverClass ?? '';
      const typeName = artifact.Type || typeEntity?.Name || 'Artifact';
      const categoryInfo = this.classifyArtifactCategory(
        driverClass,
        typeName,
        latest?.ContentMode ?? 'Text',
      );
      const parsedConfig = ParseArtifactVersionConfiguration(latest?.Configuration);
      const thumbPolicy = ResolveArtifactTypeThumbnailPolicy(
        typeEntity ?? typeName,
        allTypes,
        driverClass,
      );
      const allowPreview = thumbPolicy.Enabled && thumbPolicy.Mode === 'Rendered';
      const offPagePosterFileId = GetPosterFileIdFromConfig(latest?.Configuration);

      this.offPageActiveItem = {
        Id: artifact.ID,
        Name: artifact.Name,
        Description: artifact.Description || latest?.Description || '',
        TypeId: artifact.TypeID,
        TypeName: typeName,
        DriverClass: driverClass,
        Icon: this.iconService.GetArtifactIcon(artifact),
        Category: categoryInfo.Category,
        CategoryBadge: categoryInfo.Badge,
        LatestVersionId: latest?.ID ?? null,
        LatestVersionNumber: latest?.VersionNumber ?? 1,
        VersionCount: Math.max(latest?.VersionNumber ?? 1, 1),
        ContentMode: latest?.ContentMode ?? 'Text',
        MimeType: latest?.MimeType ?? typeEntity?.ContentType ?? null,
        FileName: latest?.FileName ?? null,
        ContentSnippet: artifact.Description || latest?.Description || typeEntity?.Description || '',
        PreviewSnapshot: allowPreview ? parsedConfig?.previewSnapshot ?? null : null,
        ThumbnailDataUrl: allowPreview ? parsedConfig?.thumbnailDataUrl ?? null : null,
        PosterFileId: offPagePosterFileId,
        PosterUrl: this.getFreshCachedPosterUrl(offPagePosterFileId),
        ThumbnailPolicyMode: thumbPolicy.Mode,
        UpdatedAt:
          artifact.__mj_UpdatedAt instanceof Date
            ? artifact.__mj_UpdatedAt
            : new Date(artifact.__mj_UpdatedAt),
        OwnerUserId: artifact.UserID,
        OwnerName: artifact.User || (isOwner ? 'You' : 'Shared'),
        IsOwnedByCurrentUser: isOwner,
        IsSharedWithMe: !isOwner,
        IsStarred: this.StarredArtifactIds.has(NormalizeUUID(artifact.ID)),
        CanEdit: isOwner || perms.CanEdit === true,
        CanShare: isOwner || perms.CanShare === true,
        CanDelete: isOwner || perms.CanDelete === true,
        CollectionIds: [],
        CollectionNames: [],
        ArtifactEntity: artifact,
      };

      this.emitWorkspaceState();
      this.notifyViewCheck();
    } catch {
      // Fall back cleanly if the off-page artifact is inaccessible or provider does not support GetEntityObject
    }
  }

  private emitWorkspaceState(): void {
    this.invalidateWorkspaceIfScopeChanged(this.getPosterScopeKey());
    const activeItem = this.ActiveItem;
    const selectedCol = this.SelectedCollectionNode;
    const selectedDrive = this.SelectedDrive;

    const snapshot: LibraryWorkspaceState = {
      Mode: this.SurfaceMode,
      HubTab: this.HubTab,
      NavigatorSection: this.NavigatorSection,
      CollectionId: this.SelectedCollectionId,
      CollectionName: selectedCol?.Name ?? null,
      ProjectId: this.SelectedProjectId,
      ProjectName: this.SelectedProjectSummary?.Name ?? null,
      DriveId: this.SelectedDriveId,
      DriveName: selectedDrive?.AccountName ?? null,
      DriveFolderPrefix: this.DriveFolderPrefix,
      ActiveArtifactId: this.ActiveArtifactId,
      ActiveArtifactName: activeItem?.Name ?? null,
      ActiveVersionNumber: this.ActiveVersionNumber ?? activeItem?.LatestVersionNumber ?? null,
      ActivePageId: this.ActiveArtifactId ? this.ActivePageId : null,
      ActiveElementId: this.ActiveArtifactId ? this.ActiveElementId : null,
      IsFullCanvasOpen: this.IsFullCanvasOpen,
      SearchQuery: this.SearchQuery,
      CategoryFilter: this.CategoryFilter,
      OwnershipFilter: this.OwnershipFilter,
      VisibleItems: this.FilteredItems.slice(0, 25).map((i) => ({
        Id: i.Id,
        Name: i.Name,
        TypeName: i.TypeName,
        Category: i.Category,
        VersionNumber: i.LatestVersionNumber,
        UpdatedAtIso: i.UpdatedAt.toISOString(),
      })),
      Collections: this.FlatCollections.slice(0, 25).map((c) => ({
        Id: c.Id,
        Name: c.Name,
        ParentId: c.ParentId,
        ItemCount: c.TotalItemCount,
      })),
      ConnectedDrives: this.ConnectedDrives.slice(0, 25).map((d) => ({
        AccountId: d.AccountId,
        AccountName: d.AccountName,
        ProviderName: d.ProviderName,
      })),
    };
    this.StateChange.emit(snapshot);
  }
}
