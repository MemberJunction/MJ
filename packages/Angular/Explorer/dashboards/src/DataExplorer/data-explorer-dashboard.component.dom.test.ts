import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ComponentFixture } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { PermissionConstrainedError } from '@memberjunction/core';
import type { ApplicationInfo, EntityInfo, IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine, UserViewEngine } from '@memberjunction/core-entities';
import type { MJUserViewEntityExtended } from '@memberjunction/core-entities';
import type { UUIDMap, UUIDSet } from '@memberjunction/global';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import type { BaseApplication } from '@memberjunction/ng-base-application';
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
import { RenderComponentFixture, UseFakeGlobalProvider, StubLoadingComponent, Click, HasClass, Query, QueryAll, Text } from '@memberjunction/ng-test-utils';
import { EnsureDashboardsApp } from '../shared/dashboards-app.helpers';
import type { OpenRecordEvent, SelectRecordEvent } from './components/navigation-panel/navigation-panel.component';
import { DataExplorerDashboardComponent } from './data-explorer-dashboard.component';
import { ExplorerStateService } from './services/explorer-state.service';
import { DEFAULT_EXPLORER_STATE } from './models/explorer-state.interface';
import type { AppEntityGroup, DataExplorerFilter, DataExplorerState, FavoriteItem, RecentItem } from './models/explorer-state.interface';
import type { ExplorerRailMode, SavedViewCardModel, SavedViewScope } from './views-library/user-views-library.helper';

vi.mock('../shared/dashboards-app.helpers', () => ({ EnsureDashboardsApp: vi.fn(), DASHBOARDS_LIBRARY_NAV_ITEM: 'Library' }));

/**
 * DOM coverage for the "Dashboards moved" banner on the Data tab of Data Explorer
 * (<mj-data-explorer-dashboard>). The template, the button directive, the empty state and the
 * accordion are real. The explorer state, the user settings (UserInfoEngine), the saved views
 * (UserViewEngine), navigation, the app list, the Dashboards app install helper, notifications,
 * the left navigation panel and the record view are doubles. By default the global provider has
 * no entities, so the home view shows its empty state.
 */

/** Inert <mj-explorer-navigation-panel>: the persistent Command Studio left rail. */
@Component({ standalone: true, selector: 'mj-explorer-navigation-panel', template: '' })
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

const BANNER_SETTING = 'DataExplorer.DashboardsMovedBanner';
const BANNER_BETWEEN_HEADER_AND_BODY = '.content-area > .content-header + .dx-moved-banner + .content-body';
const TAB_ID = 'data-tab';
const DASHBOARDS_APP = { ID: 'A0000000-0000-4000-8000-000000000001', Name: 'Dashboards' } as unknown as BaseApplication;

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
    ObserveTabQueryParams: (_tabId: string) => of({}),
    UpdateTabQueryParams: vi.fn(),
    SetAgentContext: vi.fn(),
    SetAgentClientTools: vi.fn(),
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

type Fixture = ComponentFixture<DataExplorerDashboardComponent>;

const bannerButtons = (fixture: Fixture): HTMLButtonElement[] => QueryAll(fixture, '.dx-moved-banner button') as HTMLButtonElement[];

function clickBannerButton(fixture: Fixture, label: string): void {
  const button = bannerButtons(fixture).find((b) => b.textContent?.trim() === label);
  if (!button) {
    throw new Error(`No banner button is labeled "${label}"`);
  }
  button.click();
}

describe('DataExplorerDashboardComponent: Dashboards moved banner (DOM)', () => {
  const installProvider = UseFakeGlobalProvider();

  beforeEach(() => {
    vi.mocked(EnsureDashboardsApp).mockReset();
  });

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
    const appManager = { Name: 'app manager double' } as unknown as ApplicationManager;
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

  it('shows the banner between the header and the body when the user has not dismissed it', async () => {
    const { fixture } = await renderExplorer();

    expect(Query(fixture, '.home-main-area')).not.toBeNull();
    expect(Query(fixture, BANNER_BETWEEN_HEADER_AND_BODY)).not.toBeNull();
    expect(Query(fixture, '.dx-moved-banner')?.getAttribute('role')).toBe('status');
    expect(Text(fixture, '.dx-moved-banner span')).toBe('Dashboards moved. They now live in the Dashboards app.');
    expect(bannerButtons(fixture).map((b) => b.textContent?.trim())).toEqual(['Open Dashboards', 'Got it']);
  });

  it('shows the banner while an entity is selected, such as the entity restored from the last visit', async () => {
    const { fixture } = await renderExplorer({ entities: [ACCOUNTS], state: { selectedEntityName: 'Accounts' } });

    expect(Text(fixture, '.entity-title')).toBe('Accounts');
    expect(Query(fixture, 'mj-view-workspace')).not.toBeNull();
    expect(Query(fixture, '.home-main-area')).toBeNull();
    expect(Query(fixture, BANNER_BETWEEN_HEADER_AND_BODY)).not.toBeNull();
    expect(bannerButtons(fixture).map((b) => b.textContent?.trim())).toEqual(['Open Dashboards', 'Got it']);
  });

  it('makes room for the Quick Access panel only while the panel shows on the home view', async () => {
    // The panel was open on the last visit, so it opens again once the entities load.
    const { fixture, explorerState } = await renderExplorer({ state: { quickAccessPanelOpen: true }, holdLoad: true });

    // While bootstrapping, show only the clean centered loading state (never flash Home header/banner/cards).
    expect(Query(fixture, '[data-testid="dx-bootstrap-loading"]')).not.toBeNull();
    expect(Query(fixture, 'mj-loading')).not.toBeNull();
    expect(Query(fixture, '.quick-access-panel')).toBeNull();
    expect(Query(fixture, '.home-view-concept-d')).toBeNull();

    explorerState.FinishLoad();
    await settle();
    fixture.detectChanges();

    expect(Query(fixture, '[data-testid="dx-bootstrap-loading"]')).toBeNull();
    expect(Query(fixture, '.quick-access-panel.open')).not.toBeNull();
    expect(HasClass(fixture, '.dx-moved-banner', 'panel-open')).toBe(true);

    Click(fixture, 'button[title="Recents & Favorites"]');
    fixture.detectChanges();

    expect(Query(fixture, '.quick-access-panel.open')).toBeNull();
    expect(Query(fixture, '.dx-moved-banner')).not.toBeNull();
    expect(HasClass(fixture, '.dx-moved-banner', 'panel-open')).toBe(false);
  });

  it('does not make room in the entity view, where the Quick Access panel does not show', async () => {
    const { fixture } = await renderExplorer({ entities: [ACCOUNTS], state: { selectedEntityName: 'Accounts', quickAccessPanelOpen: true } });

    expect(Query(fixture, 'mj-view-workspace')).not.toBeNull();
    expect(Query(fixture, '.quick-access-panel')).toBeNull();
    expect(Query(fixture, '.dx-moved-banner')).not.toBeNull();
    expect(HasClass(fixture, '.dx-moved-banner', 'panel-open')).toBe(false);
  });

  it('never shows in an explorer that has an entity filter (an application-scoped explorer)', async () => {
    const { fixture } = await renderExplorer({ entityFilter: { applicationId: 'A0000000-0000-4000-8000-0000000000c1', applicationName: 'CRM' } });

    expect(Text(fixture, '.entity-title')).toBe('CRM');
    expect(Query(fixture, '[data-testid="studio-kpi-strip"]')).not.toBeNull();
    expect(Query(fixture, '[data-testid="studio-entity-directory"]')).toBeNull();
    expect(Query(fixture, '.dx-moved-banner')).toBeNull();
  });

  it('stays hidden for a user who dismissed it, reading the setting after the user settings load', async () => {
    const { fixture, settings } = await renderExplorer({ settings: { saved: { [BANNER_SETTING]: 'dismissed' } } });

    expect(Query(fixture, '[data-testid="studio-kpi-strip"]')).not.toBeNull();
    expect(Query(fixture, '[data-testid="studio-entity-directory"]')).toBeNull();
    expect(Query(fixture, '.dx-moved-banner')).toBeNull();
    expect(settings.GetSetting).toHaveBeenCalledWith(BANNER_SETTING);
  });

  it('stays hidden, and the home view still loads, when the user settings cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { fixture } = await renderExplorer({ settings: { unreadable: true } });

    expect(Query(fixture, '[data-testid="studio-kpi-strip"]')).not.toBeNull();
    expect(Query(fixture, '[data-testid="studio-entity-directory"]')).toBeNull();
    expect(Query(fixture, '.dx-moved-banner')).toBeNull();
  });

  it('Got it hides the banner and saves the dismissal', async () => {
    const { fixture, settings } = await renderExplorer();

    clickBannerButton(fixture, 'Got it');
    fixture.detectChanges();

    expect(Query(fixture, '.dx-moved-banner')).toBeNull();
    expect(settings.SetSetting).toHaveBeenCalledWith(BANNER_SETTING, 'dismissed');
  });

  it('Open Dashboards installs the Dashboards app if needed, then opens its Library page', async () => {
    let finishInstall: (app: BaseApplication | undefined) => void = () => undefined;
    vi.mocked(EnsureDashboardsApp).mockReturnValue(new Promise((resolve) => (finishInstall = resolve)));
    const { fixture, navigation, notifications, appManager } = await renderExplorer();

    clickBannerButton(fixture, 'Open Dashboards');
    await settle();

    expect(EnsureDashboardsApp).toHaveBeenCalledWith(appManager);
    expect(navigation.SwitchToApp).not.toHaveBeenCalled();

    finishInstall(DASHBOARDS_APP);
    await settle();

    expect(navigation.SwitchToApp).toHaveBeenCalledTimes(1);
    expect(navigation.SwitchToApp).toHaveBeenCalledWith(DASHBOARDS_APP.ID, 'Library');
    expect(notifications.CreateSimpleNotification).not.toHaveBeenCalled();
  });

  it('Open Dashboards warns the user to try again or ask for access when the app cannot be opened', async () => {
    vi.mocked(EnsureDashboardsApp).mockResolvedValue(undefined);
    const { fixture, navigation, notifications } = await renderExplorer();

    clickBannerButton(fixture, 'Open Dashboards');
    await settle();

    expect(navigation.SwitchToApp).not.toHaveBeenCalled();
    expect(notifications.CreateSimpleNotification).toHaveBeenCalledTimes(1);
    expect(notifications.CreateSimpleNotification).toHaveBeenCalledWith(
      'Could not open the Dashboards app. Try again, or ask your administrator for access.',
      'warning',
      4000,
    );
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
});
