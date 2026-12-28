import { describe, it, expect, vi } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { PermissionConstrainedError } from '@memberjunction/core';
import type { ApplicationInfo, EntityInfo, IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine, UserViewEngine } from '@memberjunction/core-entities';
import type { MJUserViewEntityExtended } from '@memberjunction/core-entities';
import type { UUIDMap, UUIDSet } from '@memberjunction/global';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import { ViewTypeEngine } from '@memberjunction/ng-entity-viewer';
import type {
  DataLoadedEvent,
  EntityViewerConfig,
  FilteredCountChangedEvent,
  RecordSelectedEvent,
  ViewDeleteOperation,
  ViewRelatedRecordNavigation,
  ViewSaveOperation,
  WorkspaceFavoriteViewToggledEvent,
} from '@memberjunction/ng-entity-viewer';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { FlushPendingUserJsonSetting, NavigationService } from '@memberjunction/ng-shared';
import { RecentAccessService } from '@memberjunction/ng-shared-generic';
import { MJAccordionModule, MJButtonDirective, MJEmptyStateComponent, MJSplitPaneComponent } from '@memberjunction/ng-ui-components';
import {
  MJBadgeComponent,
  MJCardComponent,
  MJRowComponent,
  MJRowContentDirective,
  MJRowLeadingDirective,
  MJRowTrailingDirective,
  MJStatTileComponent,
  MJSurfaceComponent,
} from '@memberjunction/ui-primitives-core/angular';
import { RenderComponentFixture, UseFakeGlobalProvider, StubLoadingComponent, Click, Query, QueryAll, Text } from '@memberjunction/ng-test-utils';
import type { OpenRecordEvent, SelectRecordEvent } from './components/navigation-panel/navigation-panel.component';
import { DataExplorerDashboardComponent } from './data-explorer-dashboard.component';
import { ExplorerStateService } from './services/explorer-state.service';
import { DEFAULT_EXPLORER_STATE } from './models/explorer-state.interface';
import type { AppEntityGroup, DataExplorerFilter, DataExplorerState, FavoriteItem, RecentItem } from './models/explorer-state.interface';
import type { ExplorerRailMode, SavedViewCardModel, SavedViewScope } from './views-library/user-views-library.helper';

/**
 * DOM coverage for Data Explorer (<mj-data-explorer-dashboard>) Command Studio Home,
 * Jump Back In — Saved Views (search, expand/collapse, all 10 ViewType mini-thumbnails),
 * split-pane layout persistence, and workspace integration.
 */

/** Inert <mj-explorer-navigation-panel>: the persistent Command Studio left rail. */
@Component({
  standalone: true,
  selector: 'mj-explorer-navigation-panel',
  template: `
    <button
      type="button"
      data-testid="rail-overview-btn"
      [class.active]="!selectedEntityName && (!ActiveOverviewScope || ActiveOverviewScope === 'all' || ActiveOverviewScope === 'mine')"
      (click)="OverviewSelected.emit()">Overview</button>
    <button
      type="button"
      data-testid="rail-favorites-views-btn"
      [class.active]="!selectedEntityName && ActiveOverviewScope === 'favorites'"
      (click)="ViewsLibraryRequested.emit('favorites')">Pinned Views</button>
    <button
      type="button"
      data-testid="rail-shared-views-btn"
      [class.active]="!selectedEntityName && ActiveOverviewScope === 'shared'"
      (click)="ViewsLibraryRequested.emit('shared')">Shared with Me</button>
  `,
})
class NavigationPanelStub {
  @Input() ShowWorkspaceNav = false;
  @Input() entities: EntityInfo[] = [];
  @Input() appEntityGroups: AppEntityGroup[] = [];
  @Input() selectedEntityName: string | null = null;
  @Input() favorites: FavoriteItem[] = [];
  @Input() recentItems: RecentItem[] = [];
  @Input() collapsed = false;
  @Input() allowedEntityNames: Set<string> | null = null;
  @Input() favoritesSectionExpanded = true;
  @Input() recentSectionExpanded = true;
  @Input() entitiesSectionExpanded = true;
  @Input() viewsSectionExpanded = true;
  @Input() PinnedViews: SavedViewCardModel[] = [];
  @Input() ActiveViewId: string | null = null;
  @Input() EntityViewCounts: UUIDMap<number> | null = null;
  @Input() FavoriteEntityIds: UUIDSet | null = null;
  @Input() SharedViewsCount = 0;
  @Input() RailMode: ExplorerRailMode = 'apps';
  @Input() ActiveOverviewScope: SavedViewScope | null = null;
  @Output() entitySelected = new EventEmitter<EntityInfo>();
  @Output() toggleCollapse = new EventEmitter<void>();
  @Output() sectionToggled = new EventEmitter<'favorites' | 'recent' | 'entities' | 'views'>();
  @Output() openRecord = new EventEmitter<OpenRecordEvent>();
  @Output() selectRecord = new EventEmitter<SelectRecordEvent>();
  @Output() expandAndFocus = new EventEmitter<'favorites' | 'recent' | 'entities'>();
  @Output() AppGroupToggled = new EventEmitter<AppEntityGroup>();
  @Output() OverviewSelected = new EventEmitter<void>();
  @Output() SavedViewSelected = new EventEmitter<SavedViewCardModel>();
  @Output() ViewsLibraryRequested = new EventEmitter<SavedViewScope>();
  @Output() EntityFavoriteToggled = new EventEmitter<{ Entity: EntityInfo; Event: Event }>();
  @Output() RailModeChanged = new EventEmitter<ExplorerRailMode>();
}

/** Inert <mj-view-workspace>: the record view of the selected entity. */
@Component({ standalone: true, selector: 'mj-view-workspace', template: '' })
class ViewWorkspaceStub {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() Entity: EntityInfo | null = null;
  @Input() AutoSaveView = false;
  @Input() SelectedView: MJUserViewEntityExtended | null = null;
  @Input() AlternateBaseView: string | null = null;
  @Input() FilterText = '';
  @Input() SelectedRecordId: string | null = null;
  @Input() ViewerConfig: Partial<EntityViewerConfig> | null = null;
  @Input() EnableDetailDrawer = false;
  @Input() DetailPanelOpen = false;
  @Input() SelectedRecord: Record<string, unknown> | null = null;
  @Output() DetailPanelOpenChange = new EventEmitter<boolean>();
  @Output() AlternateBaseViewChange = new EventEmitter<string | null>();
  @Output() OpenForeignKeyRecordRequested = new EventEmitter<{ entityName: string; recordId: string }>();
  @Output() NavigateToRelatedRequested = new EventEmitter<{ entityName: string; filter: string }>();
  @Output() SelectedViewChange = new EventEmitter<MJUserViewEntityExtended | null>();
  @Output() ViewSelected = new EventEmitter<MJUserViewEntityExtended | null>();
  @Output() OpenViewInTabRequested = new EventEmitter<string>();
  @Output() OpenRecordRequested = new EventEmitter<{ entity: EntityInfo; record: Record<string, unknown> }>();
  @Output() OpenRelatedRecordRequested = new EventEmitter<ViewRelatedRecordNavigation>();
  @Output() CreateNewRecordRequested = new EventEmitter<EntityInfo>();
  @Output() RecordSelected = new EventEmitter<RecordSelectedEvent>();
  @Output() AfterViewSave = new EventEmitter<ViewSaveOperation>();
  @Output() AfterViewDelete = new EventEmitter<ViewDeleteOperation>();
  @Output() FavoriteViewToggled = new EventEmitter<WorkspaceFavoriteViewToggledEvent>();
  @Output() FilterTextChanged = new EventEmitter<string>();
  @Output() DataLoaded = new EventEmitter<DataLoadedEvent>();
  @Output() FilteredCountChanged = new EventEmitter<FilteredCountChangedEvent>();
}

const TAB_ID = 'data-tab';

/** An entity the user can read. */
const ACCOUNTS = {
  ID: 'E0000000-0000-4000-8000-0000000000ac',
  Name: 'Accounts',
  DisplayNameOrName: 'Accounts',
  Description: '',
  Icon: '',
  SchemaName: 'crm',
  IncludeInAPI: true,
  Fields: [],
  RelatedEntities: [],
  SupportsGeoCoding: false,
  GetUserPermisions: () => ({ CanRead: true }),
} as unknown as EntityInfo;

interface UserSettingsOptions {
  /** Settings the user saved earlier, by key. */
  saved?: Record<string, string>;
  /** The user cannot read their settings (the engine throws after it loads). */
  unreadable?: boolean;
}

interface ExplorerOptions {
  settings?: UserSettingsOptions;
  /** Entities of the global provider. */
  entities?: EntityInfo[];
  /** Explorer state at load, over the default state. A selectedEntityName restores that entity, as on a return visit. */
  state?: Partial<DataExplorerState>;
  /** The explorer's entity filter input. */
  entityFilter?: DataExplorerFilter;
  /** Initial URL query params (as forwarded by DataExplorerResource on browser reload). */
  initialQueryParams?: Record<string, string>;
  /** Saved views returned by UserViewEngine.Instance. */
  savedViews?: MJUserViewEntityExtended[];
  /** Optional custom UserViewEngine mock override (e.g. deferred Config() for race testing). */
  viewEngine?: {
    Config: ReturnType<typeof vi.fn>;
    GetAccessibleViewsForEntity: ReturnType<typeof vi.fn>;
    GetViewById?: ReturnType<typeof vi.fn>;
  };
  /** Holds the entity load until the test calls FinishLoad() on the explorer state. */
  holdLoad?: boolean;
}

/** Replaces UserInfoEngine.Instance with a settings cache that, like the real engine, is empty until Config() loads it. */
function stubUserSettings({ saved = {}, unreadable = false }: UserSettingsOptions = {}) {
  const settings = new Map(Object.entries(saved));
  let loaded = false;
  const engine = {
    Config: vi.fn(async (_forceRefresh?: boolean) => {
      loaded = true;
    }),
    GetSetting: vi.fn((key: string): string | undefined => {
      if (!loaded) {
        return undefined;
      }
      if (unreadable) {
        throw new PermissionConstrainedError('UserInfoEngine', ['MJ: User Settings']);
      }
      return settings.get(key);
    }),
    SetSetting: vi.fn(async (key: string, value: string): Promise<boolean> => {
      settings.set(key, value);
      return true;
    }),
  };
  vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(engine as unknown as UserInfoEngine);
  return engine;
}

/** Replaces UserViewEngine.Instance with an engine returning `savedViews` (or a custom stub). */
function stubSavedViews(
  savedViews: MJUserViewEntityExtended[] = [],
  customEngine?: ExplorerOptions['viewEngine']
) {
  const engine = customEngine ?? {
    AllViews: savedViews,
    Config: vi.fn(async (_forceRefresh?: boolean) => undefined),
    GetAccessibleViewsForEntity: vi.fn((entityId: string): MJUserViewEntityExtended[] =>
      savedViews.filter((v) => v.EntityID?.toLowerCase() === entityId.toLowerCase())
    ),
    GetViewById: vi.fn((viewId: string): MJUserViewEntityExtended | undefined =>
      savedViews.find((v) => v.ID.toLowerCase() === viewId.toLowerCase())
    ),
  };
  vi.spyOn(UserViewEngine, 'Instance', 'get').mockReturnValue(engine as unknown as UserViewEngine);
  return engine;
}

/**
 * An ExplorerStateService double with no recents or favorites. Toggling the Quick Access panel
 * emits a new state, like the real service. With holdLoad, setContext() waits for FinishLoad(),
 * so the explorer stays on its loading view until then.
 */
function fakeExplorerState(overrides: Partial<DataExplorerState>, holdLoad: boolean) {
  const state$ = new BehaviorSubject<DataExplorerState>({ ...DEFAULT_EXPLORER_STATE, ...overrides });
  let finishLoad = (): void => undefined;
  const load = holdLoad ? new Promise<void>((resolve) => (finishLoad = () => resolve())) : Promise.resolve();
  return {
    Provider: null as IMetadataProvider | null,
    get CurrentState(): DataExplorerState {
      return state$.value;
    },
    State: state$.asObservable(),
    Breadcrumbs: of([]),
    RecentRecords: of([]),
    FavoriteRecords: of([]),
    setContext: vi.fn((_filter: DataExplorerFilter | null) => load),
    toggleNavigationPanel: vi.fn(() => state$.next({ ...state$.value, navigationPanelCollapsed: !state$.value.navigationPanelCollapsed })),
    selectEntity: vi.fn((entityName: string | null) =>
      state$.next({ ...state$.value, selectedEntityName: entityName, selectedViewId: null })
    ),
    selectView: vi.fn((viewId: string | null) =>
      state$.next({ ...state$.value, selectedViewId: viewId })
    ),
    SelectEntityAndView: vi.fn((entityName: string, viewId: string | null, smartFilterPrompt?: string) =>
      state$.next({
        ...state$.value,
        selectedEntityName: entityName,
        selectedViewId: viewId,
        smartFilterPrompt: smartFilterPrompt ?? '',
        selectedRecordId: null,
        detailPanelOpen: false,
      })
    ),
    trackEntityAccess: vi.fn(),
    setSmartFilterPrompt: vi.fn((prompt: string) =>
      state$.next({ ...state$.value, smartFilterPrompt: prompt })
    ),
    closeDetailPanel: vi.fn(() =>
      state$.next({ ...state$.value, detailPanelOpen: false, selectedRecordId: null })
    ),
    toggleQuickAccessPanel: () => state$.next({ ...state$.value, quickAccessPanelOpen: !state$.value.quickAccessPanelOpen }),
    FinishLoad: () => finishLoad(),
  };
}

function fakeNavigation() {
  return {
    QueryParamChanged$: new Subject<never>(),
    ResourceReattached$: new Subject<never>(),
    ObserveTabQueryParams: (_tabId: string) => of({}),
    UpdateTabQueryParams: vi.fn(),
    OpenNewEntityRecord: vi.fn<NavigationService['OpenNewEntityRecord']>(),
    SetAgentContext: vi.fn(),
    SetAgentClientTools: vi.fn<NavigationService['SetAgentClientTools']>(),
    SwitchToApp: vi.fn(async (_appId: string, _navItemName?: string) => undefined),
  };
}

/** Replaces MJNotificationService.Instance with a double that records the toasts. */
function stubNotifications() {
  const notifications = { CreateSimpleNotification: vi.fn() };
  vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue(notifications as unknown as MJNotificationService);
  return notifications;
}

/** Lets the async load and any follow-up work finish. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('DataExplorerDashboardComponent (DOM)', () => {
  const installProvider = UseFakeGlobalProvider();

  /** Renders the Data tab of Data Explorer and waits for its load to finish. */
  async function renderExplorer({
    settings: settingsOptions = {},
    entities = [],
    state = {},
    entityFilter,
    initialQueryParams,
    savedViews,
    viewEngine,
    holdLoad = false,
  }: ExplorerOptions = {}) {
    // The component reads the entity and application catalogs of the global provider.
    Object.assign(installProvider({ entities }), { Applications: [] as ApplicationInfo[] });
    const settings = stubUserSettings(settingsOptions);
    const views = stubSavedViews(savedViews, viewEngine);
    const notifications = stubNotifications();
    const navigation = fakeNavigation();
    const explorerState = fakeExplorerState(state, holdLoad);
    const appManager = { ActiveApp: new Subject<{ Name: string }>() };
    const fixture = RenderComponentFixture(DataExplorerDashboardComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJAccordionModule,
        MJEmptyStateComponent,
        MJButtonDirective,
        MJSplitPaneComponent,
        MJSurfaceComponent,
        MJCardComponent,
        MJBadgeComponent,
        MJRowComponent,
        MJRowLeadingDirective,
        MJRowContentDirective,
        MJRowTrailingDirective,
        MJStatTileComponent,
        StubLoadingComponent,
        NavigationPanelStub,
        ViewWorkspaceStub,
      ],
      declarations: [DataExplorerDashboardComponent],
      providers: [
        provideNoopAnimations(),
        { provide: ExplorerStateService, useValue: explorerState },
        { provide: RecentAccessService, useValue: {} },
        { provide: NavigationService, useValue: navigation },
        { provide: ApplicationManager, useValue: appManager },
      ],
      inputs: {
        ParentTabId: TAB_ID,
        entityFilter: entityFilter ?? null,
        InitialQueryParams: initialQueryParams ?? {},
      },
    });
    await settle();
    fixture.detectChanges();
    return { fixture, settings, views, notifications, navigation, appManager, explorerState };
  }

  it('passes the owning tab on both create actions after an entity deep link', async () => {
    const { fixture, navigation } = await renderExplorer({
      entities: [ACCOUNTS],
      initialQueryParams: { entity: ACCOUNTS.Name },
    });
    const workspace = fixture.debugElement.query(el => el.name === 'mj-view-workspace').componentInstance as ViewWorkspaceStub;
    workspace.CreateNewRecordRequested.emit(ACCOUNTS);
    expect(navigation.OpenNewEntityRecord).toHaveBeenCalledWith(ACCOUNTS.Name, { SourceTabId: TAB_ID });

    navigation.OpenNewEntityRecord.mockClear();
    fixture.componentInstance.OnCreateNewRecord();
    expect(navigation.OpenNewEntityRecord).toHaveBeenCalledWith(ACCOUNTS.Name, { SourceTabId: TAB_ID });
  });

  it('never renders the removed legacy Dashboards moved banner on Home', async () => {
    const home = await renderExplorer();
    expect(Query(home.fixture, '.home-main-area')).not.toBeNull();
    expect(Query(home.fixture, '.dx-moved-banner')).toBeNull();
  });

  it('never renders the removed legacy Dashboards moved banner on Entity workspace', async () => {
    const entity = await renderExplorer({ entities: [ACCOUNTS], state: { selectedEntityName: 'Accounts' } });
    expect(Text(entity.fixture, '.entity-title')).toBe('Accounts');
    expect(Query(entity.fixture, 'mj-view-workspace')).not.toBeNull();
    expect(Query(entity.fixture, '.dx-moved-banner')).toBeNull();
  });

  it('shows bootstrap loading state until entities finish loading, then toggles Quick Access panel cleanly', async () => {
    const { fixture, explorerState } = await renderExplorer({ state: { quickAccessPanelOpen: true }, holdLoad: true });

    expect(Query(fixture, '[data-testid="dx-bootstrap-loading"]')).not.toBeNull();
    expect(Query(fixture, 'mj-loading')).not.toBeNull();
    expect(Query(fixture, '.quick-access-panel')).toBeNull();
    expect(Query(fixture, '.home-view-concept-d')).toBeNull();

    explorerState.FinishLoad();
    await settle();
    fixture.detectChanges();

    expect(Query(fixture, '[data-testid="dx-bootstrap-loading"]')).toBeNull();
    expect(Query(fixture, '.quick-access-panel.open')).not.toBeNull();
    expect(Query(fixture, '.dx-moved-banner')).toBeNull();

    Click(fixture, 'button[title="Recents & Favorites"]');
    fixture.detectChanges();

    expect(Query(fixture, '.quick-access-panel.open')).toBeNull();
  });

  it('renders application-scoped home header when an entityFilter is provided', async () => {
    const { fixture } = await renderExplorer({ entityFilter: { applicationId: 'A0000000-0000-4000-8000-0000000000c1', applicationName: 'CRM' } });

    expect(Text(fixture, '.entity-title')).toBe('CRM');
    expect(Query(fixture, '[data-testid="studio-kpi-strip"]')).not.toBeNull();
    expect(Query(fixture, '[data-testid="studio-entity-directory"]')).toBeNull();
    expect(Query(fixture, '.dx-moved-banner')).toBeNull();
  });

  it('still loads the home view when user settings cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { fixture } = await renderExplorer({ settings: { unreadable: true } });

    expect(Query(fixture, '[data-testid="studio-kpi-strip"]')).not.toBeNull();
    expect(Query(fixture, '.dx-moved-banner')).toBeNull();
  });

  it('renders <mj-split-pane> for an active entity and persists nav width & collapse via UserInfoEngine without localStorage', async () => {
    const setItemSpy = vi.spyOn(window.localStorage, 'setItem');
    const savedPrefs = JSON.stringify({
      version: 1,
      navWidth: 320,
      navCollapsed: false,
      detailWidth: 440,
      density: 'compact',
    });
    const { fixture, settings } = await renderExplorer({
      entities: [ACCOUNTS],
      state: { selectedEntityName: 'Accounts' },
      settings: { saved: { 'mj.dataExplorer.layout.v1': savedPrefs } },
    });
    fixture.detectChanges();

    expect(Query(fixture, 'mj-split-pane')).not.toBeNull();
    expect(Query(fixture, 'mj-view-workspace')).not.toBeNull();
    expect(fixture.componentInstance.State.navigationPanelWidth).toBe(320);

    fixture.componentInstance.OnNavWidthSaved(360);
    await FlushPendingUserJsonSetting('mj.dataExplorer.layout.v1');

    expect(settings.SetSetting).toHaveBeenCalledWith(
      'mj.dataExplorer.layout.v1',
      expect.stringContaining('"navWidth":360')
    );
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it('cold-loads ?entity=MJ: AI Models&viewId=... with the exact saved view and never strips viewId from URL', async () => {
    const aiModels = {
      ...ACCOUNTS,
      ID: 'FD238F34-2837-EF11-86D4-6045BDEE16E6',
      Name: 'MJ: AI Models',
      DisplayNameOrName: 'AI Models',
    } as unknown as EntityInfo;

    const abcView = {
      ID: 'E77F5566-979A-408F-AEA0-3B888A03560C',
      EntityID: aiModels.ID,
      Name: 'abc',
      SmartFilterEnabled: true,
      SmartFilterPrompt: 'exclude rerank',
      UserCanView: true,
    } as unknown as MJUserViewEntityExtended;

    // Simulate a freshly saved view that is absent on the first cached Config(false) read
    // and only appears after the Config(true) refresh fallback.
    let refreshed = false;
    const customViewEngine = {
      Config: vi.fn(async (forceRefresh?: boolean) => {
        if (forceRefresh) {
          refreshed = true;
        }
      }),
      GetAccessibleViewsForEntity: vi.fn(() => (refreshed ? [abcView] : [])),
    };

    const { fixture, navigation, views } = await renderExplorer({
      entities: [aiModels],
      initialQueryParams: {
        entity: 'MJ: AI Models',
        viewId: 'e77f5566-979a-408f-aea0-3b888a03560c', // lowercase to verify UUID-normalized matching
      },
      viewEngine: customViewEngine,
    });

    expect(views.Config).toHaveBeenCalledWith(false);
    expect(views.Config).toHaveBeenCalledWith(true);
    expect(fixture.componentInstance.SelectedEntity?.Name).toBe('MJ: AI Models');
    expect(fixture.componentInstance.SelectedViewEntity).toBe(abcView);
    expect(fixture.componentInstance.State.selectedViewId).toBe(abcView.ID);

    // Every UpdateTabQueryParams call must preserve viewId (never clobber it to null).
    const pushedCalls = navigation.UpdateTabQueryParams.mock.calls;
    expect(pushedCalls.length).toBeGreaterThan(0);
    const lastParams = pushedCalls[pushedCalls.length - 1][1] as Record<string, string | null>;
    expect(lastParams['entity']).toBe('MJ: AI Models');
    expect(lastParams['viewId']).toBe(abcView.ID);
  });

  it('handles rapid abc <-> Default switching cleanly with single handler fire and cancels stale async URL restores', async () => {
    const aiModels = {
      ...ACCOUNTS,
      ID: 'FD238F34-2837-EF11-86D4-6045BDEE16E6',
      Name: 'MJ: AI Models',
      DisplayNameOrName: 'AI Models',
    } as unknown as EntityInfo;

    const abcView = {
      ID: 'E77F5566-979A-408F-AEA0-3B888A03560C',
      EntityID: aiModels.ID,
      Name: 'abc',
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      UserCanView: true,
    } as unknown as MJUserViewEntityExtended;

    let releaseDelayedConfig: () => void = () => undefined;
    let delayNextConfig = false;
    const customViewEngine = {
      Config: vi.fn(async () => {
        if (delayNextConfig) {
          delayNextConfig = false;
          await new Promise<void>((resolve) => {
            releaseDelayedConfig = resolve;
          });
        }
      }),
      GetAccessibleViewsForEntity: vi.fn(() => [abcView]),
    };

    const { fixture, explorerState } = await renderExplorer({
      entities: [aiModels],
      initialQueryParams: {
        entity: 'MJ: AI Models',
        viewId: abcView.ID,
      },
      viewEngine: customViewEngine,
    });

    const onSelectSpy = vi.spyOn(fixture.componentInstance, 'OnWorkspaceViewSelected');
    const workspaceDebug = fixture.debugElement.query((el) => el.name === 'mj-view-workspace');
    const workspaceStub = workspaceDebug.componentInstance as ViewWorkspaceStub;

    // Emitting BOTH SelectedViewChange and ViewSelected (as ViewWorkspaceComponent does) must invoke
    // OnWorkspaceViewSelected only ONCE (duplicate (ViewSelected) template binding is removed).
    workspaceStub.SelectedViewChange.emit(null);
    workspaceStub.ViewSelected.emit(null);
    fixture.detectChanges();

    expect(onSelectSpy).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.SelectedViewEntity).toBeNull();
    expect(fixture.componentInstance.State.selectedViewId).toBeNull();

    // Now start a slow async URL restore back to `abc`, then immediately switch back to Default
    // before the async restore finishes — the stale restore must abort instead of overwriting Default.
    delayNextConfig = true;
    const staleRestore = fixture.componentInstance.HandleQueryParamsChanged(
      { entity: 'MJ: AI Models', viewId: abcView.ID },
      'popstate'
    );
    await Promise.resolve();

    // User clicks Default while staleRestore is awaiting UserViewEngine.Config
    explorerState.selectView.mockClear();
    fixture.componentInstance.OnWorkspaceViewSelected(null);
    releaseDelayedConfig();
    await staleRestore;
    await settle();

    expect(fixture.componentInstance.SelectedViewEntity).toBeNull();
    expect(fixture.componentInstance.State.selectedViewId).toBeNull();
  });

  it('never flashes the Home screen while cold-loading a deep-linked ?entity=...&viewId=... URL', async () => {
    const aiModels = {
      ...ACCOUNTS,
      ID: 'FD238F34-2837-EF11-86D4-6045BDEE16E6',
      Name: 'MJ: AI Models',
      DisplayNameOrName: 'AI Models',
    } as unknown as EntityInfo;

    const abcView = {
      ID: 'E77F5566-979A-408F-AEA0-3B888A03560C',
      EntityID: aiModels.ID,
      Name: 'abc',
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      UserCanView: true,
    } as unknown as MJUserViewEntityExtended;

    let releaseViewConfig: () => void = () => undefined;
    const customViewEngine = {
      Config: vi.fn(async () => {
        await new Promise<void>((resolve) => {
          releaseViewConfig = resolve;
        });
      }),
      GetAccessibleViewsForEntity: vi.fn(() => [abcView]),
    };

    const { fixture } = await renderExplorer({
      entities: [aiModels],
      initialQueryParams: {
        entity: 'MJ: AI Models',
        viewId: abcView.ID,
      },
      viewEngine: customViewEngine,
    });

    // While ResolveViewForUrl is still awaiting UserViewEngine.Config:
    // ONLY the clean bootstrap loader is shown — ZERO Home screen cards or premature workspace flash.
    expect(fixture.componentInstance.IsBootstrapping).toBe(true);
    expect(fixture.componentInstance.BootstrapLoadingText).toBe('Loading view...');
    expect(Query(fixture, '[data-testid="dx-bootstrap-loading"]')).not.toBeNull();
    expect(Query(fixture, '.home-view-concept-d')).toBeNull();
    expect(Query(fixture, 'mj-view-workspace')).toBeNull();

    // Release UserViewEngine -> bootstrap completes and mounts mj-view-workspace directly with abcView
    releaseViewConfig();
    await settle();
    fixture.detectChanges();

    expect(fixture.componentInstance.IsBootstrapping).toBe(false);
    expect(Query(fixture, '[data-testid="dx-bootstrap-loading"]')).toBeNull();
    expect(Query(fixture, '.home-view-concept-d')).toBeNull();
    expect(Query(fixture, 'mj-view-workspace')).not.toBeNull();
    expect(fixture.componentInstance.SelectedEntity?.Name).toBe('MJ: AI Models');
    expect(fixture.componentInstance.SelectedViewEntity).toBe(abcView);
    // Decluttered toolbar: Pin to Home and Add to Dashboard buttons are removed from Data Explorer
    expect(Query(fixture, '[data-testid="dx-pin-view-home-btn"]')).toBeNull();
    expect(Query(fixture, '[data-testid="dx-add-view-dashboard-btn"]')).toBeNull();
  });

  it('renders Command Studio Home with persistent split-pane rail, KPI strip, Day-0 onboarding, and zero AI omnibox', async () => {
    const { fixture } = await renderExplorer({ entities: [ACCOUNTS] });

    // Persistent left rail stays mounted on Home too
    expect(Query(fixture, 'mj-split-pane')).not.toBeNull();
    expect(Query(fixture, 'mj-explorer-navigation-panel')).not.toBeNull();

    // Option A Command Studio KPI strip & Day-0 onboarding (when user has 0 saved views)
    expect(Query(fixture, '[data-testid="studio-kpi-strip"]')).not.toBeNull();
    expect(QueryAll(fixture, '[data-testid="studio-kpi-strip"] mj-stat-tile').length).toBe(4);
    expect(Query(fixture, '[data-testid="studio-onboarding-section"]')).not.toBeNull();

    // Pure Option A: ZERO Option B AI spotlight omnibox on Home
    expect(Query(fixture, '[data-testid="ai-omnibox"]')).toBeNull();
    expect(Query(fixture, '.ai-spotlight-omnibox')).toBeNull();
  });

  it('reports pending views while Home is loading, then reads fresh data from the original tools', async () => {
    const { navigation, explorerState } = await renderExplorer({ entities: [ACCOUNTS], holdLoad: true });
    const tools = navigation.SetAgentClientTools.mock.lastCall![1];
    const list = tools.find(tool => tool.Name === 'ListSavedViews')!;
    expect(await list.Handler({})).toMatchObject({ Success: false, ErrorMessage: expect.stringContaining('loading') });
    explorerState.FinishLoad();
    await settle();
    expect(await list.Handler({})).toMatchObject({ Success: true, Data: { Total: 0 } });
    expect(await tools.find(tool => tool.Name === 'OpenEntityData')!.Handler({ entityName: 'Accounts' }))
      .toMatchObject({ Success: true, Data: { EntityName: 'Accounts' } });
  });

  it('reclaims Overview tools when a deep link activates after Home and stops on teardown', async () => {
    const { fixture, navigation, appManager } = await renderExplorer({ entities: [ACCOUNTS] });
    navigation.SetAgentClientTools.mockClear();
    appManager.ActiveApp.next({ Name: 'Home' });
    expect(navigation.SetAgentClientTools).not.toHaveBeenCalled();
    appManager.ActiveApp.next({ Name: 'Data Explorer' });
    const names = () => navigation.SetAgentClientTools.mock.lastCall?.[1].map(tool => tool.Name);
    expect(names()).toEqual(expect.arrayContaining(['ListSavedViews', 'OpenEntityData']));
    navigation.SetAgentClientTools.mockClear();
    fixture.componentInstance.OnOverviewSelected();
    expect(names()).toContain('OpenEntityData');
    fixture.destroy();
    navigation.SetAgentClientTools.mockClear();
    appManager.ActiveApp.next({ Name: 'Data Explorer' });
    expect(navigation.SetAgentClientTools).not.toHaveBeenCalled();
  });

  it('discovers only readable Home cards and opens via the card path with smart filters and entity-scoped tools', async () => {
    const base = {
      UserID: 'test-user-id', EntityID: ACCOUNTS.ID, Name: 'Pipeline', UserCanView: true,
      SmartFilterEnabled: true, SmartFilterPrompt: 'Active only',
    };
    const views = Array.from({ length: 28 }, (_, index) => ({
      ...base,
      ID: `AAAAAAAA-0000-4000-8000-${String(index).padStart(12, '0')}`,
      Name: index < 2 ? 'Pipeline' : 'Report ' + index,
      UserCanView: index !== 27,
    } as MJUserViewEntityExtended));
    const { fixture, navigation, explorerState } = await renderExplorer({ entities: [ACCOUNTS], savedViews: views });
    const invoke = (name: string, params = {}) =>
      navigation.SetAgentClientTools.mock.lastCall![1].find(tool => tool.Name === name)!.Handler(params);
    expect(navigation.SetAgentContext.mock.lastCall?.[1]).toMatchObject({
      AtHomeLevel: true, SavedViewCount: 27, VisibleSavedViewCount: 8,
    });
    expect(await invoke('ListSavedViews')).toMatchObject({ Success: true, Data: { Total: 27, NextOffset: 25 } });
    expect(await invoke('ListSavedViews', { offset: 25 })).toMatchObject({ Data: { NextOffset: null } });
    fixture.componentInstance.OnHomeViewsSearchChanged('Pipeline');
    expect(navigation.SetAgentContext.mock.lastCall?.[1]).toMatchObject({
      SavedViewSearch: 'Pipeline', VisibleSavedViewCount: 2,
    });
    expect(await invoke('ListSavedViews', { scope: 'visible' })).toMatchObject({ Data: { Total: 2 } });
    expect(await invoke('OpenSavedViewInExplorer', { view: 'pipeline' })).toMatchObject({
      Success: false, ErrorMessage: expect.stringContaining(views[1].ID),
    });
    expect(await invoke('SelectView', { viewId: views[27].ID })).toMatchObject({ Success: false });
    expect(explorerState.SelectEntityAndView).not.toHaveBeenCalled();
    expect(await invoke('OpenSavedViewInExplorer', { viewId: views[1].ID.toLowerCase() })).toMatchObject({
      Success: true, Data: { ViewId: views[1].ID, EntityName: 'Accounts' },
    });
    fixture.detectChanges();
    expect(Query(fixture, 'mj-view-workspace')).not.toBeNull();
    expect(explorerState.SelectEntityAndView).toHaveBeenCalledWith('Accounts', views[1].ID, 'Active only');
    expect(navigation.SetAgentContext.mock.lastCall?.[1]).toMatchObject({ ActiveViewId: views[1].ID });
    expect(await invoke('SelectView', { viewName: 'report 12' })).toMatchObject({ Success: true });
    expect(fixture.componentInstance.SelectedViewEntity).toBe(views[12]);
  });

  it('renders Jump Back In Saved Views cards, filters by scope, persists pin via UserInfoEngine without localStorage, and opens view in workspace', async () => {
    const setItemSpy = vi.spyOn(window.localStorage, 'setItem');
    const mineView = {
      ID: '11111111-1111-4111-8111-111111111111',
      EntityID: ACCOUNTS.ID,
      UserID: 'test-user-id',
      Name: 'Enterprise Accounts',
      Description: 'Key accounts',
      IsShared: false,
      IsDefault: false,
      SmartFilterEnabled: true,
      SmartFilterPrompt: 'ARR > 50k',
      UserCanView: true,
      UserCanEdit: true,
      UserCanDelete: true,
      UserFirstLast: 'Test User',
      __mj_UpdatedAt: new Date('2026-12-10T10:00:00Z'),
    } as unknown as MJUserViewEntityExtended;
    const sharedView = {
      ID: '22222222-2222-4222-8222-222222222222',
      EntityID: ACCOUNTS.ID,
      UserID: '99999999-9999-4999-8999-999999999999',
      Name: 'Shared Pipeline',
      Description: 'Shared across team',
      IsShared: true,
      IsDefault: false,
      SmartFilterEnabled: false,
      UserCanView: true,
      UserCanEdit: false,
      UserCanDelete: false,
      UserFirstLast: 'Other User',
      __mj_UpdatedAt: new Date('2026-12-09T10:00:00Z'),
    } as unknown as MJUserViewEntityExtended;

    const { fixture, settings } = await renderExplorer({
      entities: [ACCOUNTS],
      savedViews: [mineView, sharedView],
    });

    expect(Query(fixture, '[data-testid="studio-saved-views-section"]')).not.toBeNull();
    expect(QueryAll(fixture, '[data-testid="studio-view-card"]').length).toBe(2);

    // Scope filter to Shared shows only the shared view
    fixture.componentInstance.SetHomeViewsScope('shared');
    fixture.detectChanges();
    expect(QueryAll(fixture, '[data-testid="studio-view-card"]').length).toBe(1);
    expect(Text(fixture, '[data-testid="studio-view-card"]')).toContain('Shared Pipeline');

    // Pin a view -> persists through UserInfoEngine without touching localStorage
    fixture.componentInstance.SetHomeViewsScope('all');
    fixture.detectChanges();
    const firstCard = fixture.componentInstance.HomeSpotlightViews[0];
    await fixture.componentInstance.OnToggleSavedViewPin(firstCard, new MouseEvent('click'));
    fixture.detectChanges();

    expect(settings.SetSetting).toHaveBeenCalledWith(
      'DataExplorer.PinnedViews.v1',
      expect.stringContaining(firstCard.ID)
    );
    expect(setItemSpy).not.toHaveBeenCalled();

    // Selecting a Saved View card navigates directly into <mj-view-workspace> for that entity + view
    fixture.componentInstance.OnSavedViewCardSelected(firstCard);
    await settle();
    fixture.detectChanges();

    expect(Query(fixture, 'mj-view-workspace')).not.toBeNull();
    expect(Query(fixture, '[data-testid="ws-context-strip"]')).not.toBeNull();
    expect(fixture.componentInstance.SelectedEntity?.Name).toBe('Accounts');
    expect(fixture.componentInstance.SelectedViewEntity?.ID).toBe(firstCard.ID);

    // Toggling the Favorite star inside <mj-view-workspace> immediately syncs RailPinnedViews & SavedViewCounts.Favorites
    const targetViewId = sharedView.ID;
    expect(fixture.componentInstance.RailPinnedViews.some(v => v.ID === targetViewId)).toBe(false);

    // Simulate workspace persisting the newly favorited view into UserInfoEngine and emitting FavoriteViewToggled
    await settings.SetSetting('DataExplorer.PinnedViews.v1', JSON.stringify([firstCard.ID, targetViewId]));
    fixture.componentInstance.OnWorkspaceViewFavoriteToggled({ ViewID: targetViewId, IsFavorited: true });
    fixture.detectChanges();

    expect(fixture.componentInstance.RailPinnedViews.some(v => v.ID === targetViewId)).toBe(true);
    expect(fixture.componentInstance.SavedViewCounts.Favorites).toBe(2);

    // Unfavoriting from workspace removes it from RailPinnedViews immediately
    await settings.SetSetting('DataExplorer.PinnedViews.v1', JSON.stringify([firstCard.ID]));
    fixture.componentInstance.OnWorkspaceViewFavoriteToggled({ ViewID: targetViewId, IsFavorited: false });
    fixture.detectChanges();

    expect(fixture.componentInstance.RailPinnedViews.some(v => v.ID === targetViewId)).toBe(false);
    expect(fixture.componentInstance.SavedViewCounts.Favorites).toBe(1);
  });

  it('supports inline search, expand/collapse beyond 8 cards, and metadata-driven SVG previews for all 10 ViewTypes', async () => {
    const viewTypeDefs = [
      { ID: 'vt-01', Name: 'Grid', DisplayName: 'Grid', Configuration: JSON.stringify({ DefaultPreviewSvg: '<svg viewBox="0 0 160 56"><rect x="1" y="1" width="11" height="11" fill="var(--mj-brand-primary)"/></svg>' }) },
      { ID: 'vt-02', Name: 'Cards', DisplayName: 'Cards', Configuration: JSON.stringify({ DefaultPreviewSvg: '<svg viewBox="0 0 160 56"><rect x="2" y="2" width="12" height="12" fill="var(--mj-brand-primary)"/></svg>' }) },
      { ID: 'vt-03', Name: 'Kanban', DisplayName: 'Kanban', Configuration: JSON.stringify({ DefaultPreviewSvg: '<svg viewBox="0 0 160 56"><rect x="3" y="3" width="13" height="13" fill="var(--mj-brand-primary)"/></svg>' }) },
      { ID: 'vt-04', Name: 'Chart', DisplayName: 'Chart', Configuration: JSON.stringify({ DefaultPreviewSvg: '<svg viewBox="0 0 160 56"><rect x="4" y="4" width="14" height="14" fill="var(--mj-brand-primary)"/></svg>' }) },
      { ID: 'vt-05', Name: 'Pivot', DisplayName: 'Pivot', Configuration: JSON.stringify({ DefaultPreviewSvg: '<svg viewBox="0 0 160 56"><rect x="5" y="5" width="15" height="15" fill="var(--mj-brand-primary)"/></svg>' }) },
      { ID: 'vt-06', Name: 'Map', DisplayName: 'Map', Configuration: JSON.stringify({ DefaultPreviewSvg: '<svg viewBox="0 0 160 56"><rect x="6" y="6" width="16" height="16" fill="var(--mj-brand-primary)"/></svg>' }) },
      { ID: 'vt-07', Name: 'Timeline', DisplayName: 'Timeline', Configuration: JSON.stringify({ DefaultPreviewSvg: '<svg viewBox="0 0 160 56"><rect x="7" y="7" width="17" height="17" fill="var(--mj-brand-primary)"/></svg>' }) },
      { ID: 'vt-08', Name: 'Calendar', DisplayName: 'Calendar', Configuration: JSON.stringify({ DefaultPreviewSvg: '<svg viewBox="0 0 160 56"><rect x="8" y="8" width="18" height="18" fill="var(--mj-brand-primary)"/></svg>' }) },
      { ID: 'vt-09', Name: 'Cluster', DisplayName: 'Cluster', Configuration: JSON.stringify({ DefaultPreviewSvg: '<svg viewBox="0 0 160 56"><rect x="9" y="9" width="19" height="19" fill="var(--mj-brand-primary)"/></svg>' }) },
      { ID: 'vt-10', Name: 'TagCloud', DisplayName: 'Tag Cloud', Configuration: JSON.stringify({ DefaultPreviewSvg: '<svg viewBox="0 0 160 56"><rect x="10" y="10" width="20" height="20" fill="var(--mj-brand-primary)"/></svg>' }) },
    ];
    vi.spyOn(ViewTypeEngine, 'Instance', 'get').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      ViewTypes: viewTypeDefs,
    } as unknown as ViewTypeEngine);

    const fourteenViews = Array.from({ length: 14 }, (_, idx) => {
      const vt = viewTypeDefs[idx % viewTypeDefs.length];
      return {
        ID: `10000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
        EntityID: ACCOUNTS.ID,
        UserID: 'test-user-id',
        Name: `Saved View ${idx + 1} (${vt.Name})`,
        Description: `Description ${idx + 1}`,
        IsShared: true,
        IsDefault: false,
        ViewTypeID: vt.ID,
        SmartFilterEnabled: false,
        UserCanView: true,
        UserCanEdit: true,
        UserCanDelete: true,
        UserFirstLast: 'Test User',
        __mj_UpdatedAt: new Date(Date.UTC(2026, 11, 20 - idx)),
      } as unknown as MJUserViewEntityExtended;
    });

    const { fixture } = await renderExplorer({
      entities: [ACCOUNTS],
      savedViews: fourteenViews,
    });

    // Initially capped at 8 with "Show all 14 views" expand button
    expect(QueryAll(fixture, '[data-testid="studio-view-card"]').length).toBe(8);
    expect(Text(fixture, '[data-testid="studio-views-expand-btn"]')).toContain('Show all 14 views');

    // Expanding shows all 14 views + switches label to "Show less"
    Click(fixture, '[data-testid="studio-views-expand-btn"]');
    fixture.detectChanges();
    expect(QueryAll(fixture, '[data-testid="studio-view-card"]').length).toBe(14);
    expect(Text(fixture, '[data-testid="studio-views-expand-btn"]')).toContain('Show less');

    // Every card renders its metadata SVG inside .svc-preview-canvas (zero hardcoded .motif-* HTML)
    const canvases = QueryAll(fixture, '.svc-preview-canvas');
    expect(canvases.length).toBe(14);
    expect(Query(fixture, '.svc-motif')).toBeNull();
    const renderedWidths = new Set(
      canvases.map((canvas) => canvas.querySelector('svg rect')?.getAttribute('width'))
    );
    expect(renderedWidths.size).toBe(10);

    // Collapsing returns to 8 cards
    Click(fixture, '[data-testid="studio-views-expand-btn"]');
    fixture.detectChanges();
    expect(QueryAll(fixture, '[data-testid="studio-view-card"]').length).toBe(8);

    // Searching by ViewType ("Tag Cloud") shows all matching views automatically with count
    fixture.componentInstance.OnHomeViewsSearchChanged('Tag Cloud');
    fixture.detectChanges();
    expect(QueryAll(fixture, '[data-testid="studio-view-card"]').length).toBe(1);
    expect(Text(fixture, '[data-testid="studio-saved-views-match-count"]')).toBe('1 matching');
    expect(Query(fixture, '[data-testid="studio-views-expand-btn"]')).toBeNull();

    // Clearing search restores the 8-card fold and expand button
    fixture.componentInstance.ClearHomeViewsSearch();
    fixture.detectChanges();
    expect(QueryAll(fixture, '[data-testid="studio-view-card"]').length).toBe(8);
    expect(Query(fixture, '[data-testid="studio-views-expand-btn"]')).not.toBeNull();
  });

  it('opens a Map saved view card atomically without emitting intermediate null viewId and keeps preview badges separate from SVG canvas', async () => {
    const mapViewTypeId = 'ECC439A3-2042-4B01-80B0-C64D267684BA';
    vi.spyOn(ViewTypeEngine, 'Instance', 'get').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      ViewTypes: [
        {
          ID: mapViewTypeId,
          Name: 'Map',
          DisplayName: 'Map',
          Configuration: JSON.stringify({
            DefaultPreviewSvg: '<svg viewBox="0 0 160 56"><circle cx="40" cy="22" r="4.5" fill="var(--mj-brand-primary)"/></svg>',
            PreviewMotifs: [
              {
                MatchField: 'renderMode',
                MatchValue: 'cluster',
                SubtypeLabel: 'Cluster',
                PreviewSvg: '<svg viewBox="0 0 160 56"><circle cx="46" cy="28" r="14" fill="var(--mj-brand-primary)" fill-opacity="0.2"/></svg>',
              },
            ],
          }),
        },
      ],
    } as unknown as ViewTypeEngine);

    const mapView = {
      ID: '99E510A6-2160-4664-BE08-8EC28A64FA2E',
      EntityID: ACCOUNTS.ID,
      UserID: '99999999-9999-4999-8999-999999999999',
      Name: 'ICF Members — World Map',
      Description: 'Global member map',
      IsShared: true,
      IsDefault: false,
      ViewTypeID: mapViewTypeId,
      DisplayStateObject: { viewTypeConfigs: [{ viewTypeId: mapViewTypeId, config: { renderMode: 'cluster' } }] },
      SmartFilterEnabled: false,
      UserCanView: true,
      UserCanEdit: true,
      UserCanDelete: true,
      UserFirstLast: 'Other User',
      __mj_UpdatedAt: new Date('2026-12-12T10:00:00Z'),
    } as unknown as MJUserViewEntityExtended;

    const { fixture, explorerState } = await renderExplorer({
      entities: [ACCOUNTS],
      savedViews: [mapView],
    });

    // Badges live in dedicated .svc-preview-badges top sibling strictly above .svc-preview-canvas
    const previewEl = Query(fixture, '.svc-preview');
    expect(previewEl).not.toBeNull();
    const badgesHeader = previewEl!.querySelector('.svc-preview-badges');
    const canvasEl = previewEl!.querySelector('.svc-preview-canvas');
    expect(badgesHeader).not.toBeNull();
    expect(canvasEl).not.toBeNull();
    expect(canvasEl!.querySelector('svg circle')?.getAttribute('r')).toBe('14');
    expect(badgesHeader!.querySelector('.svc-type-badge')?.textContent).toContain('Map · Cluster');
    expect(badgesHeader!.querySelector('.svc-shared-badge')?.textContent).toContain('Shared');
    expect(badgesHeader!.contains(canvasEl!)).toBe(false);
    expect(previewEl!.children[0]).toBe(badgesHeader);
    expect(previewEl!.children[1]).toBe(canvasEl);

    // Clicking the Map saved view card calls atomic SelectEntityAndView once
    // and never calls selectEntity (which would emit an intermediate selectedViewId: null URL).
    const emittedViewIds: Array<string | null> = [];
    const sub = explorerState.State.subscribe((s) => emittedViewIds.push(s.selectedViewId));
    const card = fixture.componentInstance.HomeSpotlightViews[0];
    explorerState.selectEntity.mockClear();
    explorerState.SelectEntityAndView.mockClear();
    emittedViewIds.length = 0;

    fixture.componentInstance.OnSavedViewCardSelected(card);
    await settle();
    fixture.detectChanges();
    sub.unsubscribe();

    expect(explorerState.SelectEntityAndView).toHaveBeenCalledTimes(1);
    expect(explorerState.SelectEntityAndView).toHaveBeenCalledWith(ACCOUNTS.Name, mapView.ID, '');
    expect(explorerState.selectEntity).not.toHaveBeenCalled();
    expect(emittedViewIds).toEqual([mapView.ID]);
    expect(fixture.componentInstance.SelectedEntity?.Name).toBe(ACCOUNTS.Name);
    expect(fixture.componentInstance.SelectedViewEntity?.ID).toBe(mapView.ID);
    expect(fixture.componentInstance.SelectedViewEntity?.ViewTypeID).toBe(mapViewTypeId);
  });

  it('renders subtype motifs (Donut/Combo/Scatter/Heatmap/Gantt), custom third-party ViewType (SankeyFlow), strips malicious SVG, and memoizes SafeHtml', async () => {
    const VT_CHART = '01F114F2-FABF-4873-B278-93CD1C6C45FB';
    const VT_PIVOT = '0AA349EF-CFA3-4525-AB22-65C99DB3D674';
    const VT_TIMELINE = 'BCD1C1B8-158A-45A4-9525-D4A2BC096AAF';
    const VT_SANKEY = '66666666-6666-4666-8666-666666666666';
    const VT_MALICIOUS = '77777777-7777-4777-8777-777777777777';

    vi.spyOn(ViewTypeEngine, 'Instance', 'get').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      ViewTypes: [
        {
          ID: VT_CHART,
          Name: 'Chart',
          DisplayName: 'Chart',
          Configuration: JSON.stringify({
            DefaultPreviewSvg: '<svg viewBox="0 0 160 56"><rect x="24" y="12" width="20" height="36" fill="var(--mj-brand-primary)"/></svg>',
            PreviewMotifs: [
              { MatchField: 'chartType', MatchValue: 'donut', SubtypeLabel: 'Donut', PreviewSvg: '<svg viewBox="0 0 160 56"><circle cx="62" cy="28" r="18" stroke="var(--mj-brand-primary)" stroke-width="8"/></svg>' },
              { MatchField: 'chartType', MatchValue: 'combo', SubtypeLabel: 'Combo', PreviewSvg: '<svg viewBox="0 0 160 56"><polyline points="33,22 123,9" stroke="var(--mj-status-warning)"/></svg>' },
              { MatchField: 'chartType', MatchValue: 'scatter', SubtypeLabel: 'Scatter', PreviewSvg: '<svg viewBox="0 0 160 56"><line x1="24" y1="42" x2="138" y2="12" stroke="var(--mj-status-warning)"/></svg>' },
            ],
          }),
        },
        {
          ID: VT_PIVOT,
          Name: 'Pivot',
          DisplayName: 'Pivot',
          Configuration: JSON.stringify({
            DefaultPreviewSvg: '<svg viewBox="0 0 160 56"><rect x="8" y="5" width="44" height="12" fill="var(--mj-brand-primary)"/></svg>',
            PreviewMotifs: [
              { MatchField: 'cellVisualization', MatchValue: 'heatmap', SubtypeLabel: 'Heatmap', PreviewSvg: '<svg viewBox="0 0 160 56"><rect x="58" y="22" width="44" height="12" fill="var(--mj-brand-primary)" fill-opacity="0.78"/></svg>' },
            ],
          }),
        },
        {
          ID: VT_TIMELINE,
          Name: 'Timeline',
          DisplayName: 'Timeline',
          Configuration: JSON.stringify({
            DefaultPreviewSvg: '<svg viewBox="0 0 160 56"><line x1="34" y1="6" x2="34" y2="50" stroke="var(--mj-border-strong)"/></svg>',
            PreviewMotifs: [
              { MatchField: 'mode', MatchValue: 'gantt', SubtypeLabel: 'Gantt', PreviewSvg: '<svg viewBox="0 0 160 56"><rect x="18" y="13" width="54" height="5" fill="var(--mj-brand-primary)"/></svg>' },
            ],
          }),
        },
        {
          ID: VT_SANKEY,
          Name: 'SankeyFlow',
          DisplayName: 'Sankey Flow',
          Icon: 'fa-solid fa-diagram-next',
          Configuration: JSON.stringify({
            DefaultPreviewSvg: '<svg viewBox="0 0 160 56"><path d="M10 10 L150 46" stroke="var(--mj-brand-primary)" stroke-width="4"/></svg>',
          }),
        },
        {
          ID: VT_MALICIOUS,
          Name: 'CustomUnsafe',
          DisplayName: 'Custom Unsafe',
          Configuration: JSON.stringify({
            DefaultPreviewSvg:
              '<svg viewBox="0 0 160 56" onload="window.__xss=1"><script>window.__xss=2</script><foreignObject><div>bad</div></foreignObject><rect x="10" y="10" width="30" height="14" fill="var(--mj-status-success)"/></svg>',
          }),
        },
      ],
    } as unknown as ViewTypeEngine);

    const makeCardView = (id: string, name: string, vtId: string, displayStateObj?: Record<string, unknown>, dayOffset = 0) =>
      ({
        ID: id,
        EntityID: ACCOUNTS.ID,
        UserID: 'test-user-id',
        Name: name,
        Description: '',
        IsShared: false,
        IsDefault: false,
        ViewTypeID: vtId,
        DisplayStateObject: displayStateObj ?? null,
        SmartFilterEnabled: false,
        UserCanView: true,
        UserCanEdit: true,
        UserCanDelete: true,
        UserFirstLast: 'Test User',
        __mj_UpdatedAt: new Date(Date.UTC(2026, 11, 20 - dayOffset)),
      }) as unknown as MJUserViewEntityExtended;

    const views = [
      makeCardView('20000000-0000-4000-8000-000000000001', 'Revenue Mix', VT_CHART, { viewTypeConfigs: [{ viewTypeId: VT_CHART, config: { chartType: 'donut' } }] }, 0),
      makeCardView('20000000-0000-4000-8000-000000000002', 'ARR vs Churn', VT_CHART, { viewTypeConfigs: { Chart: { chartType: 'combo' } } }, 1),
      makeCardView('20000000-0000-4000-8000-000000000003', 'Deal Size Dispersion', VT_CHART, { viewTypeConfigs: [{ viewTypeId: VT_CHART.toLowerCase(), config: { chartType: 'scatter' } }] }, 2),
      makeCardView('20000000-0000-4000-8000-000000000004', 'Plain Chart Fallback', VT_CHART, { viewTypeConfigs: [{ viewTypeId: VT_CHART, config: { chartType: 'bar' } }] }, 3),
      makeCardView('20000000-0000-4000-8000-000000000005', 'Region Intensity', VT_PIVOT, { viewTypeConfigs: [{ viewTypeId: VT_PIVOT, config: { cellVisualization: 'heatmap' } }] }, 4),
      makeCardView('20000000-0000-4000-8000-000000000006', 'Q1 Milestones', VT_TIMELINE, { viewTypeConfigs: [{ viewTypeId: VT_TIMELINE, config: { mode: 'gantt' } }] }, 5),
      makeCardView('20000000-0000-4000-8000-000000000007', 'Pipeline Sankey', VT_SANKEY, undefined, 6),
      makeCardView('20000000-0000-4000-8000-000000000008', 'Untrusted Metadata', VT_MALICIOUS, undefined, 7),
    ];

    const { fixture } = await renderExplorer({
      entities: [ACCOUNTS],
      savedViews: views,
    });

    const cards = QueryAll(fixture, '[data-testid="studio-view-card"]');
    expect(cards.length).toBe(8);

    const cardByTitle = (title: string) =>
      cards.find((c) => c.querySelector('.svc-title')?.textContent?.trim() === title)!;

    expect(cardByTitle('Revenue Mix').querySelector('.svc-type-badge')?.textContent).toContain('Chart · Donut');
    expect(cardByTitle('Revenue Mix').querySelector('.svc-preview-canvas svg circle')).not.toBeNull();

    expect(cardByTitle('ARR vs Churn').querySelector('.svc-type-badge')?.textContent).toContain('Chart · Combo');
    expect(cardByTitle('ARR vs Churn').querySelector('.svc-preview-canvas svg polyline')).not.toBeNull();

    expect(cardByTitle('Deal Size Dispersion').querySelector('.svc-type-badge')?.textContent).toContain('Chart · Scatter');
    expect(cardByTitle('Deal Size Dispersion').querySelector('.svc-preview-canvas svg line')).not.toBeNull();

    expect(cardByTitle('Plain Chart Fallback').querySelector('.svc-type-badge')?.textContent?.trim()).toBe('Chart');
    expect(cardByTitle('Plain Chart Fallback').querySelector('.svc-preview-canvas svg rect')?.getAttribute('height')).toBe('36');

    expect(cardByTitle('Region Intensity').querySelector('.svc-type-badge')?.textContent).toContain('Pivot · Heatmap');
    expect(cardByTitle('Q1 Milestones').querySelector('.svc-type-badge')?.textContent).toContain('Timeline · Gantt');

    // Custom third-party ViewType renders metadata SVG + label with zero Data Explorer code changes
    const sankeyCard = cardByTitle('Pipeline Sankey');
    expect(sankeyCard.querySelector('.svc-type-badge')?.textContent).toContain('Sankey Flow');
    expect(sankeyCard.querySelector('.svc-preview-canvas svg path')?.getAttribute('d')).toBe('M10 10 L150 46');

    // Malicious SVG tags/attributes are stripped cleanly before bypassSecurityTrustHtml
    const unsafeCanvas = cardByTitle('Untrusted Metadata').querySelector('.svc-preview-canvas')!;
    expect(unsafeCanvas.querySelector('script')).toBeNull();
    expect(unsafeCanvas.querySelector('foreignObject')).toBeNull();
    expect(unsafeCanvas.querySelector('svg')?.getAttribute('onload')).toBeNull();
    expect(unsafeCanvas.querySelector('svg rect')?.getAttribute('width')).toBe('30');

    // Memoization: repeated GetTrustedPreviewSvg calls return the exact same SafeHtml reference
    const firstModel = fixture.componentInstance.HomeSpotlightViews[0];
    const safeA = fixture.componentInstance.GetTrustedPreviewSvg(firstModel);
    const safeB = fixture.componentInstance.GetTrustedPreviewSvg(firstModel);
    expect(safeA).toBe(safeB);

    // Search by subtype ("Donut" / "Gantt") filters cards cleanly
    fixture.componentInstance.OnHomeViewsSearchChanged('Donut');
    fixture.detectChanges();
    expect(QueryAll(fixture, '[data-testid="studio-view-card"]').length).toBe(1);
    expect(Text(fixture, '.svc-title')).toBe('Revenue Mix');
  });

  it('activates in-place Overview scoping, expands views, and highlights active rail shortcut when clicking Pinned Views or Shared with Me', async () => {
    const mineView = {
      ID: '33333333-3333-4333-8333-333333333331',
      EntityID: ACCOUNTS.ID,
      UserID: 'test-user-id',
      Name: 'My Personal Accounts',
      IsShared: false,
      IsDefault: false,
      SmartFilterEnabled: false,
      UserCanView: true,
      UserCanEdit: true,
      UserCanDelete: true,
      __mj_UpdatedAt: new Date('2026-12-10T10:00:00Z'),
    } as unknown as MJUserViewEntityExtended;
    const sharedViews = Array.from({ length: 10 }, (_, idx) => ({
      ID: `44444444-4444-4444-8444-4444444444${String(idx).padStart(2, '0')}`,
      EntityID: ACCOUNTS.ID,
      UserID: 'other-user-id',
      Name: `Team Shared View ${idx + 1}`,
      IsShared: true,
      IsDefault: false,
      SmartFilterEnabled: false,
      UserCanView: true,
      UserCanEdit: false,
      UserCanDelete: false,
      __mj_UpdatedAt: new Date(`2026-12-${String(10 - Math.min(idx, 9)).padStart(2, '0')}T10:00:00Z`),
    })) as unknown as MJUserViewEntityExtended[];

    const { fixture } = await renderExplorer({
      entities: [ACCOUNTS],
      savedViews: [mineView, ...sharedViews],
    });

    // Pin 1 view so Pinned Views scope has a concrete card
    const mineCard = fixture.componentInstance.AccessibleSavedViews.find((v) => v.ID === mineView.ID)!;
    await fixture.componentInstance.OnToggleSavedViewPin(mineCard, new MouseEvent('click'));
    fixture.detectChanges();

    // Seed a stale search query to ensure rail shortcut clears it
    fixture.componentInstance.OnHomeViewsSearchChanged('nonexistent');
    fixture.detectChanges();

    // 1. Click "Shared with Me" from Overview -> switches scope to 'shared', expands all 10 shared views, highlights rail item
    (Query(fixture, '[data-testid="rail-shared-views-btn"]') as HTMLElement).click();
    await settle();
    fixture.detectChanges();

    expect(fixture.componentInstance.IsAtHomeLevel).toBe(true);
    expect(fixture.componentInstance.HomeViewsScope).toBe('shared');
    expect(fixture.componentInstance.HomeViewsExpanded).toBe(true);
    expect(fixture.componentInstance.HomeViewsSearchText).toBe('');
    expect(QueryAll(fixture, '[data-testid="studio-view-card"]').length).toBe(10);
    expect(Query(fixture, '[data-testid="rail-shared-views-btn"]')?.classList.contains('active')).toBe(true);
    expect(Query(fixture, '[data-testid="rail-overview-btn"]')?.classList.contains('active')).toBe(false);

    // 2. Navigate into an entity workspace, then click "Pinned Views" -> returns to Overview, filters to 'favorites', highlights rail item
    fixture.componentInstance.OnEntitySelected(ACCOUNTS);
    await settle();
    fixture.detectChanges();
    expect(fixture.componentInstance.IsAtHomeLevel).toBe(false);

    (Query(fixture, '[data-testid="rail-favorites-views-btn"]') as HTMLElement).click();
    await settle();
    fixture.detectChanges();

    expect(fixture.componentInstance.IsAtHomeLevel).toBe(true);
    expect(fixture.componentInstance.HomeViewsScope).toBe('favorites');
    expect(fixture.componentInstance.HomeViewsExpanded).toBe(true);
    expect(QueryAll(fixture, '[data-testid="studio-view-card"]').length).toBe(1);
    expect(Text(fixture, '[data-testid="studio-view-card"]')).toContain('My Personal Accounts');
    expect(Query(fixture, '[data-testid="rail-favorites-views-btn"]')?.classList.contains('active')).toBe(true);
    expect(Query(fixture, '[data-testid="rail-shared-views-btn"]')?.classList.contains('active')).toBe(false);

    // 3. Click "Overview" -> resets scope to 'all' and highlights Overview
    (Query(fixture, '[data-testid="rail-overview-btn"]') as HTMLElement).click();
    await settle();
    fixture.detectChanges();

    expect(fixture.componentInstance.HomeViewsScope).toBe('all');
    expect(fixture.componentInstance.HomeViewsExpanded).toBe(false);
    expect(Query(fixture, '[data-testid="rail-overview-btn"]')?.classList.contains('active')).toBe(true);
    expect(Query(fixture, '[data-testid="rail-favorites-views-btn"]')?.classList.contains('active')).toBe(false);
  });

  it('exposes accessible keyboard and ARIA contracts for Home KPI tiles, saved view cards, scope pills, and Workbench Activity tabs', async () => {
    const view = {
      ID: '55555555-5555-4555-8555-555555555551',
      EntityID: ACCOUNTS.ID,
      UserID: 'test-user-id',
      Name: 'Key Accounts',
      IsShared: false,
      IsDefault: false,
      SmartFilterEnabled: false,
      UserCanView: true,
      UserCanEdit: true,
      UserCanDelete: true,
      __mj_UpdatedAt: new Date('2026-12-10T10:00:00Z'),
    } as unknown as MJUserViewEntityExtended;

    const { fixture } = await renderExplorer({
      entities: [ACCOUNTS],
      savedViews: [view],
      state: {
        recentEntityAccesses: [
          { entityId: ACCOUNTS.ID, entityName: ACCOUNTS.Name, lastAccessed: new Date(), accessCount: 1 },
        ],
      },
    });

    // 1. Clickable KPI tiles ("Saved Views", "Shared Views") are keyboard-accessible interactive tiles
    const kpiTiles = QueryAll(fixture, '[data-testid="studio-kpi-strip"] mj-stat-tile');
    expect(kpiTiles[0].getAttribute('role')).toBe('region');
    expect(kpiTiles[0].getAttribute('tabindex')).toBeNull();
    expect(kpiTiles[1].getAttribute('role')).toBe('button');
    expect(kpiTiles[1].getAttribute('tabindex')).toBe('0');
    expect(kpiTiles[2].getAttribute('role')).toBe('button');
    expect(kpiTiles[2].getAttribute('tabindex')).toBe('0');

    const openViewsSpy = vi.spyOn(fixture.componentInstance, 'OpenViewsLibrary').mockResolvedValue();
    kpiTiles[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(openViewsSpy).toHaveBeenCalledWith('shared');

    // 2. Scope pills expose aria-pressed
    const scopePills = QueryAll(fixture, '.studio-pill');
    expect(scopePills.map((p) => p.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false']);
    (scopePills[1] as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(scopePills.map((p) => p.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false', 'false']);

    // 3. Saved view card uses a plain container + sibling native buttons (no nested role="button")
    const card = Query(fixture, '[data-testid="studio-view-card"]')!;
    expect(card.getAttribute('role')).toBeNull();
    expect(card.getAttribute('tabindex')).toBeNull();
    const openBtn = card.querySelector('[data-testid="studio-view-open-btn"]') as HTMLButtonElement;
    const pinBtn = card.querySelector('.svc-pin-btn') as HTMLButtonElement;
    expect(openBtn.tagName).toBe('BUTTON');
    expect(pinBtn.tagName).toBe('BUTTON');
    expect(openBtn.contains(pinBtn)).toBe(false);
    expect(pinBtn.getAttribute('aria-pressed')).toBe('false');
    expect(pinBtn.getAttribute('aria-label')).toBe('Pin Key Accounts');

    // Clicking pin toggles pin without opening the view. The label stays fixed: aria-pressed alone carries the state.
    const openCardSpy = vi.spyOn(fixture.componentInstance, 'OnSavedViewCardSelected');
    pinBtn.click();
    await settle();
    fixture.detectChanges();
    expect(openCardSpy).not.toHaveBeenCalled();
    expect(card.querySelector('.svc-pin-btn')?.getAttribute('aria-pressed')).toBe('true');
    expect(card.querySelector('.svc-pin-btn')?.getAttribute('aria-label')).toBe('Pin Key Accounts');

    // 4. Quick Access toggle exposes aria-expanded
    const qaBtn = Query(fixture, 'button[title="Recents & Favorites"]')!;
    expect(qaBtn.getAttribute('aria-expanded')).toBe('false');

    // 5. Workbench Activity implements full WAI-ARIA Tabs (roving tabindex, tabpanel wiring, arrow/Home/End keys)
    const tablist = Query(fixture, '.wb-tab-list')!;
    expect(tablist.getAttribute('role')).toBe('tablist');
    expect(tablist.getAttribute('aria-label')).toBe('Workbench activity');

    const tabs = QueryAll(fixture, '.wb-tab-list [role="tab"]') as HTMLButtonElement[];
    const panel = Query(fixture, '.wb-tab-body[role="tabpanel"]')!;
    expect(tabs).toHaveLength(3);
    expect(panel).not.toBeNull();
    expect(tabs.map((t) => t.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
    expect(tabs[0].getAttribute('aria-controls')).toBe(panel.id);
    expect(panel.getAttribute('aria-labelledby')).toBe(tabs[0].id);

    tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(fixture.componentInstance.HomeWorkbenchTab).toBe('recentEntities');
    expect(tabs.map((t) => t.getAttribute('tabindex'))).toEqual(['-1', '0', '-1']);
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
    expect(panel.getAttribute('aria-labelledby')).toBe(tabs[1].id);

    tabs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(fixture.componentInstance.HomeWorkbenchTab).toBe('favoriteRecords');
    expect(tabs[2].getAttribute('tabindex')).toBe('0');

    tabs[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(fixture.componentInstance.HomeWorkbenchTab).toBe('recentRecords');
    expect(tabs[0].getAttribute('tabindex')).toBe('0');

    // Browser/OS shortcuts such as Cmd+Left (history back) pass through untouched
    for (const modifier of ['metaKey', 'ctrlKey', 'altKey'] as const) {
      const shortcut = new KeyboardEvent('keydown', { key: 'ArrowLeft', [modifier]: true, bubbles: true, cancelable: true });
      tabs[0].dispatchEvent(shortcut);
      fixture.detectChanges();
      expect(shortcut.defaultPrevented).toBe(false);
      expect(fixture.componentInstance.HomeWorkbenchTab).toBe('recentRecords');
    }

    // Activating the card's native open button opens the saved view
    openBtn.click();
    expect(openCardSpy).toHaveBeenCalledTimes(1);
  });
});
