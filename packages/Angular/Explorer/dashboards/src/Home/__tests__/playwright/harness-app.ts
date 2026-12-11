import '@angular/compiler';
import {
    ChangeDetectionStrategy,
    Component,
    importProvidersFrom,
    provideZonelessChangeDetection,
} from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import {
    CompositeKey,
    EntityInfo,
    IMetadataProvider,
    IRunViewProvider,
    Metadata,
    RunViewParams,
    RunViewResult,
    UserInfo,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import {
    DashboardEngine,
    MJDashboardCategoryEntity,
    MJDashboardEntity,
    MJUserFavoriteEntity,
    MJUserNotificationEntity,
    UserApplicationAccessStatus,
    UserInfoEngine,
    UserViewEngine,
    QueryEngine,
} from '@memberjunction/core-entities';
import { ActionEngineBase } from '@memberjunction/actions-base';
import { ApplicationManager, BaseApplication } from '@memberjunction/ng-base-application';
import {
    BaseDashboardPart,
    BuildWidgetDiscoveryFromCompiledClass,
    CardGridLayoutConfig,
    ComponentPartComponent,
    DashboardNavRequestEvent,
    DashboardViewerComponent,
    WidgetDiscoveryMetadata,
    WidgetUserSettingsStore,
} from '@memberjunction/ng-dashboard-viewer';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
    DashboardNavigationOptions,
    HomeAppPinnedItem,
    HomeAppPinInput,
    HomeAppPinService,
    NavigationService,
    RecentAccessItem,
    RecentAccessService,
} from '@memberjunction/ng-shared';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import { BehaviorSubject, Subject } from 'rxjs';
import { CoreDashboardsModule, LoadHomeDefaultWidgets } from '../../../core-dashboards.module';
import {
    BuildDefaultHomeCardGridConfig,
    HomeDashboardComponent,
    ReadCachedHomeCardGridUserState,
} from '../../../public-api';

// Ensure compiled dashboard part renderer and Home default widgets stay registered.
void ComponentPartComponent;
void DashboardViewerComponent;
LoadHomeDefaultWidgets();

const settingsMap = new Map<string, string>();
const notifications$ = new BehaviorSubject<MJUserNotificationEntity[]>([]);

@RegisterClass(BaseDashboardPart, 'PlaywrightVelocityWidget')
@Component({
    selector: 'mj-playwright-velocity-widget',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div class="pw-velocity-widget" style="padding: 12px;">
            <p style="margin: 0;">Quarterly deployment cadence is up 18% across active workspaces.</p>
        </div>
    `,
})
class PlaywrightVelocityWidgetComponent extends BaseDashboardPart {
    public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
        'PlaywrightVelocityWidget',
        {
            Title: 'Workspace Velocity',
            Description: 'Compiled Angular widget summarizing **quarterly** deployment throughput.',
            Icon: 'fa-solid fa-bolt',
            SupportedSurfaces: ['home', 'dashboard'],
            DefaultSizeClass: 'md',
            DefaultColSpan: 6,
            DefaultRowSpan: 2,
        },
    );

    public async loadContent(): Promise<void> {
        // Static compiled preview content renders directly in template
    }
}
void PlaywrightVelocityWidgetComponent;

const PLAYWRIGHT_RUNTIME_COMPONENTS = [
    {
        ID: 'COMP-PLAYWRIGHT-TSX-1',
        Name: 'RevenuePulseWidget',
        Namespace: 'crm',
        Version: '1.0.0',
        VersionSequence: 1,
        Title: 'Revenue Pulse',
        Description: '### Live pipeline conversion metrics for [Q4 Revenue](https://example.com)',
        Type: 'Widget',
        Status: 'Published',
        ApprovalStatus: 'Approved',
        Specification: JSON.stringify({
            name: 'RevenuePulseWidget',
            namespace: 'crm',
            version: '1.0.0',
            title: 'Revenue Pulse',
            description: '### Live pipeline conversion metrics for [Q4 Revenue](https://example.com)',
            type: 'widget',
            componentRole: 'widget',
            language: 'tsx',
            location: 'embedded',
            code: 'export default () => null;',
            functionalRequirements: '',
            technicalDesign: '',
            exampleUsage: '',
        } satisfies ComponentSpec),
    },
    {
        ID: 'COMP-PLAYWRIGHT-JSX-1',
        Name: 'SupportQueueWidget',
        Namespace: 'ops',
        Version: '1.0.0',
        VersionSequence: 1,
        Title: 'Support Queue',
        Description: '**Open** escalation tickets awaiting triage',
        Type: 'Widget',
        Status: 'Published',
        ApprovalStatus: 'Approved',
        Specification: JSON.stringify({
            name: 'SupportQueueWidget',
            namespace: 'ops',
            version: '1.0.0',
            title: 'Support Queue',
            description: '**Open** escalation tickets awaiting triage',
            type: 'widget',
            componentRole: 'widget',
            language: 'jsx',
            location: 'embedded',
            code: 'export default () => null;',
            functionalRequirements: '',
            technicalDesign: '',
            exampleUsage: '',
        } satisfies ComponentSpec),
    },
];

function createBrowserMetadataProvider(): IMetadataProvider {
    const user = new UserInfo(undefined, {
        ID: 'U-PLAYWRIGHT-001',
        Name: 'Jordan Vance',
        FirstName: 'Jordan',
        Email: 'jordan@acme.example',
        UserRoles: [
            { RoleID: 'ROLE-EXECUTIVE', Role: 'Executive' },
        ],
    });
    const entityStub = new EntityInfo({
        ID: 'E-DASH-001',
        Name: 'MJ: Dashboards',
        BaseTable: 'Dashboard',
        BaseView: 'vwDashboards',
    });
    const runView = async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
        const results = params.EntityName === 'MJ: Components' ? PLAYWRIGHT_RUNTIME_COMPONENTS : [];
        return {
            Success: true,
            Results: results as T[],
            RowCount: results.length,
            TotalRowCount: results.length,
            ExecutionTime: 1,
            ErrorMessage: '',
        };
    };
    const providerPartial: Partial<IMetadataProvider & IRunViewProvider> = {
        CurrentUser: user,
        Entities: [entityStub],
        EntityByName: (name: string) => (name === 'MJ: Dashboards' ? entityStub : undefined),
        RunView: runView,
        RunViews: async <T>(params: RunViewParams[]): Promise<RunViewResult<T>[]> => Promise.all(params.map(p => runView<T>(p))),
    };
    return providerPartial as IMetadataProvider;
}

function installInMemoryEngineStubs(): void {
    const uiEngine = UserInfoEngine.Instance;
    Object.defineProperty(uiEngine, 'IsPermissionConstrained', {
        configurable: true,
        get: () => false,
    });
    Object.defineProperty(uiEngine, 'UserNotifications', {
        configurable: true,
        get: () => [] as MJUserNotificationEntity[],
    });
    Object.defineProperty(uiEngine, 'UserNotificationsIfPermitted', {
        configurable: true,
        get: () => [] as MJUserNotificationEntity[],
    });
    Object.defineProperty(uiEngine, 'UserFavorites', {
        configurable: true,
        get: () => [] as MJUserFavoriteEntity[],
    });
    uiEngine.Config = async () => undefined;
    uiEngine.GetSetting = (key: string): string | undefined => settingsMap.get(key);
    uiEngine.SetSetting = async (key: string, value: string): Promise<boolean> => {
        settingsMap.set(key, value);
        updateOverlayStatusAttribute();
        return true;
    };
    uiEngine.SetSettingDebounced = (key: string, value: string): void => {
        settingsMap.set(key, value);
        updateOverlayStatusAttribute();
    };
    uiEngine.DeleteSetting = async (key: string): Promise<boolean> => {
        settingsMap.delete(key);
        updateOverlayStatusAttribute();
        return true;
    };
    uiEngine.FlushPendingSettings = async (): Promise<void> => undefined;
    uiEngine.UserHasApplicationAccess = (appId: string): boolean => appId !== 'APP-SECRET';
    uiEngine.CheckUserApplicationAccess = (appId: string): UserApplicationAccessStatus =>
        appId === 'APP-SECRET' ? 'not_authorized' : 'installed_active';

    const dashEngine = DashboardEngine.Instance;
    Object.defineProperty(dashEngine, 'IsPermissionConstrained', {
        configurable: true,
        get: () => false,
    });
    Object.defineProperty(dashEngine, 'Dashboards', {
        configurable: true,
        get: () => [] as MJDashboardEntity[],
    });
    Object.defineProperty(dashEngine, 'DashboardPartTypes', {
        configurable: true,
        get: () => [],
    });
    Object.defineProperty(dashEngine, 'DashboardCategories', {
        configurable: true,
        get: () => [] as MJDashboardCategoryEntity[],
    });
    dashEngine.GetAccessibleDashboards = () => [] as MJDashboardEntity[];
    dashEngine.Config = async () => undefined;

    const viewEngine = UserViewEngine.Instance;
    Object.defineProperty(viewEngine, 'IsPermissionConstrained', {
        configurable: true,
        get: () => false,
    });
    viewEngine.Config = async () => undefined;
    viewEngine.GetViewsForCurrentUser = () => [];

    const queryEngine = QueryEngine.Instance;
    Object.defineProperty(queryEngine, 'Queries', {
        configurable: true,
        get: () => [],
    });
    queryEngine.Config = async () => undefined;

    const actionEngine = ActionEngineBase.Instance;
    Object.defineProperty(actionEngine, 'Actions', {
        configurable: true,
        get: () => [],
    });
    actionEngine.Config = async () => undefined;

    Object.defineProperty(MJNotificationService, 'Notifications$', {
        configurable: true,
        get: () => notifications$.asObservable(),
    });
}

function updateOverlayStatusAttribute(): void {
    const state = ReadCachedHomeCardGridUserState();
    const raw = Object.keys(state.overlay.placements).length > 0 || (state.overlay.addedPlacements?.length ?? 0) > 0
        ? JSON.stringify(state.overlay)
        : '';
    document.body.setAttribute('data-overlay-setting', raw);
}

function seedNotifications(): void {
    const n1 = {
        ID: 'NOTIF-1',
        Title: '### Q4 Board Deck Ready',
        Message: '**Executive Review** scheduled for [Tomorrow](https://example.com)',
        Unread: true,
        ResourceType: 'Dashboards',
        ResourceRecordID: 'DASH-EXEC',
        ResourceConfiguration: JSON.stringify({ Entity: 'MJ: Dashboards' }),
    } as MJUserNotificationEntity;
    const n2 = {
        ID: 'NOTIF-2',
        Title: 'Pipeline Sync Completed',
        Message: '`14` customer accounts refreshed cleanly.',
        Unread: false,
        ResourceType: 'Records',
        ResourceRecordID: 'ACC-101',
        ResourceConfiguration: JSON.stringify({ Entity: 'Accounts' }),
    } as MJUserNotificationEntity;
    notifications$.next([n1, n2]);
}

function createFakeNavigationService(): NavigationService {
    const tabParams = new BehaviorSubject<Record<string, string>>({});
    const navPartial: Partial<NavigationService> = {
        QueryParamChanged$: new Subject<never>(),
        ObserveTabQueryParams: () => tabParams.asObservable(),
        UpdateTabQueryParams: () => true,
        OpenDashboard: (_id: string, _name: string, _options?: DashboardNavigationOptions) => 'dash-tab',
        OpenEntityRecord: (_entityName: string, _key: CompositeKey) => 'rec-tab',
        OpenQuery: (_queryId: string, _queryName: string) => 'query-tab',
        OpenView: (_viewId: string, _viewName: string) => 'view-tab',
        OpenDynamicView: (_entityName: string, _extraFilter?: string) => 'dyn-tab',
        SwitchToApp: async () => undefined,
        SetAgentContext: () => undefined,
        SetAgentClientTools: () => undefined,
    };
    return navPartial as NavigationService;
}

function createFakeAppManager(): ApplicationManager {
    const homeApp = new BaseApplication({
        ID: 'APP-HOME',
        Name: 'Home',
        Description: 'Core Home',
        Icon: 'fa-solid fa-house',
    });
    const crmApp = new BaseApplication({
        ID: 'APP-CRM',
        Name: 'Customer Growth',
        Description: '**Accounts** & [Pipeline](https://example.com)',
        Icon: 'fa-solid fa-chart-line',
        Color: 'var(--mj-brand-primary)',
    });
    const opsApp = new BaseApplication({
        ID: 'APP-OPS',
        Name: 'Operations',
        Description: 'Service delivery and SLA tracking',
        Icon: 'fa-solid fa-gears',
        Color: 'var(--mj-status-info)',
    });
    const secretApp = new BaseApplication({
        ID: 'APP-SECRET',
        Name: 'Restricted Admin',
        Description: 'Should be filtered out by UserInfoEngine',
        Icon: 'fa-solid fa-lock',
    });
    const apps$ = new BehaviorSubject<BaseApplication[]>([homeApp, crmApp, opsApp, secretApp]);
    const loading$ = new BehaviorSubject<boolean>(false);
    const mgrPartial: Partial<ApplicationManager> = {
        Loading: loading$.asObservable(),
        Applications: apps$.asObservable(),
        GetAllApps: () => apps$.value,
        WhenReady: async () => undefined,
        GetAllSystemApps: () => apps$.value,
        ReloadUserApplications: async () => undefined,
    };
    return mgrPartial as ApplicationManager;
}

function createFakeRecentAccessService(): RecentAccessService {
    const items$ = new BehaviorSubject<RecentAccessItem[]>([
        {
            id: 'REC-1',
            entityId: 'E-DASH-001',
            entityName: 'MJ: Dashboards',
            recordId: 'DASH-EXEC',
            recordName: '### Revenue Board',
            latestAt: new Date(),
            totalCount: 3,
            resourceType: 'dashboard',
        },
    ]);
    const svcPartial: Partial<RecentAccessService> = {
        RecentItems: items$.asObservable(),
        loadRecentItems: async () => [],
        LogAccess: async () => undefined,
    };
    return svcPartial as RecentAccessService;
}

function createFakePinService(): HomeAppPinService {
    const pins: HomeAppPinnedItem[] = [
        {
            Id: 'PIN-1',
            DisplayName: 'Executive Revenue',
            ResourceType: 'Dashboards',
            Configuration: { dashboardId: 'DASH-EXEC' },
            Group: 'Leadership',
            Icon: 'fa-solid fa-gauge-high',
            Sequence: 0,
            PinnedAt: '2026-11-28T00:00:00Z',
        },
        {
            Id: 'PIN-2',
            DisplayName: 'Active Accounts View',
            ResourceType: 'User Views',
            Configuration: { viewId: 'VIEW-1' },
            Icon: 'fa-solid fa-table-list',
            Sequence: 1,
            PinnedAt: '2026-11-28T00:00:00Z',
        },
    ];
    const pins$ = new BehaviorSubject<HomeAppPinnedItem[]>(pins);
    const pinPartial: Partial<HomeAppPinService> = {
        Pins$: pins$,
        LoadPins: async () => undefined,
        AddPin: (_input: HomeAppPinInput) => true,
        UpdatePin: () => undefined,
        RemovePin: () => undefined,
        CaptureThumbnail: async () => undefined,
        GetUngroupedPins: () => pins.filter(p => !p.Group),
        GetGroups: () => ['Leadership'],
        GetPinsInGroup: (group: string) => pins.filter(p => p.Group === group),
        IsPinned: () => false,
    };
    return pinPartial as HomeAppPinService;
}

function createFakeConfirmService(): MJConfirmService {
    const svcPartial: Partial<MJConfirmService> = {
        Confirm: async () => true,
    };
    return svcPartial as MJConfirmService;
}

Metadata.Provider = createBrowserMetadataProvider();
installInMemoryEngineStubs();
seedNotifications();

const ROLE_CARD_GRID_CONFIG: CardGridLayoutConfig = {
    ...BuildDefaultHomeCardGridConfig(),
    roleLayouts: [
        {
            roleId: 'ROLE-EXECUTIVE',
            roleName: 'Executive',
            priority: 100,
            columns: 12,
            gapPx: 16,
            placements: [
                {
                    placementId: 'home-quick-access',
                    widgetRef: { compiledWidgetClassName: 'HomeQuickAccessWidget' },
                    colSpan: 6,
                    rowSpan: 2,
                    order: 0,
                    title: 'Quick Access',
                    icon: 'fa-solid fa-rocket',
                    locked: true,
                    surface: 'home',
                },
                {
                    placementId: 'home-pinned-shortcuts',
                    widgetRef: { compiledWidgetClassName: 'HomePinnedShortcutsWidget' },
                    colSpan: 6,
                    rowSpan: 2,
                    order: 1,
                    title: 'Pinned Shortcuts',
                    icon: 'fa-solid fa-thumbtack',
                    surface: 'home',
                },
                {
                    placementId: 'home-notifications-summary',
                    widgetRef: { compiledWidgetClassName: 'HomeNotificationsSummaryWidget' },
                    colSpan: 12,
                    rowSpan: 1,
                    order: 2,
                    title: 'Notifications & Activity',
                    icon: 'fa-solid fa-bell',
                    surface: 'home',
                },
            ],
        },
    ],
};

@Component({
    selector: 'mj-home-playwright-harness',
    standalone: true,
    imports: [CoreDashboardsModule],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <main class="pw-home-shell">
            <mj-home-dashboard
                [UseCardGridLayout]="true"
                [CardGridLayoutConfig]="LayoutConfig"
                [CardGridUserRoleIds]="UserRoleIds">
            </mj-home-dashboard>
        </main>
    `,
})
class HomePlaywrightHarnessComponent {
    public readonly LayoutConfig = ROLE_CARD_GRID_CONFIG;
    public readonly UserRoleIds = ['ROLE-EXECUTIVE'];
}

// Keep unused typed references cleanly retained so WidgetUserSettingsStore / RunViewParams remain verified.
export type HarnessTypeCheckAnchor = {
    store?: WidgetUserSettingsStore;
    rv?: RunViewParams;
    nav?: DashboardNavRequestEvent;
    cats?: MJDashboardCategoryEntity[];
};

void HomeDashboardComponent;

bootstrapApplication(HomePlaywrightHarnessComponent, {
    providers: [
        provideZonelessChangeDetection(),
        importProvidersFrom(CoreDashboardsModule),
        { provide: NavigationService, useValue: createFakeNavigationService() },
        { provide: ApplicationManager, useValue: createFakeAppManager() },
        { provide: RecentAccessService, useValue: createFakeRecentAccessService() },
        { provide: HomeAppPinService, useValue: createFakePinService() },
        { provide: MJConfirmService, useValue: createFakeConfirmService() },
    ],
})
    .then(() => {
        updateOverlayStatusAttribute();
        document.body.setAttribute('data-harness-ready', 'true');
    })
    .catch((err: Error) => {
        document.body.setAttribute('data-harness-error', err.message);
        console.error(err);
    });
