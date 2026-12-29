import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..', '..', '..', '..');
const repoRoot = resolve(pkgRoot, '..', '..', '..', '..');
const artifactsDir = resolve(here, '__artifacts__');
const require = createRequire(import.meta.url);

function resolveEsbuildModule() {
    const pnpmDir = resolve(repoRoot, 'node_modules', '.pnpm');
    const candidates = [
        resolve(pnpmDir, 'esbuild@0.28.2', 'node_modules', 'esbuild', 'lib', 'main.js'),
        resolve(pnpmDir, 'esbuild@0.27.3', 'node_modules', 'esbuild', 'lib', 'main.js'),
        resolve(pnpmDir, 'esbuild@0.26.0', 'node_modules', 'esbuild', 'lib', 'main.js'),
    ];
    for (const candidate of candidates) {
        if (existsSync(candidate)) {
            return require(candidate);
        }
    }
    return require('esbuild');
}

function resolveSassModule() {
    const pkgSass = resolve(pkgRoot, 'node_modules', 'sass', 'sass.node.js');
    if (existsSync(pkgSass)) {
        return require(pkgSass);
    }
    return require('sass');
}

function compileHarnessCss() {
    const sass = resolveSassModule();
    const tokensScss = resolve(repoRoot, 'packages', 'Angular', 'Generic', 'shared', 'dist', 'lib', '_tokens.scss');
    const buttonScss = resolve(repoRoot, 'packages', 'Angular', 'Generic', 'ui-components', 'dist', 'lib', 'button', 'button.scss');
    const cardGridScss = resolve(repoRoot, 'packages', 'Angular', 'Generic', 'ui-components', 'dist', 'lib', 'card-grid', 'card-grid.scss');
    const uiTokensCss = resolve(repoRoot, 'packages', 'UI', 'primitives-core', 'styles', 'tokens.css');
    const uiPrimitivesCss = resolve(repoRoot, 'packages', 'UI', 'primitives-core', 'styles', 'primitives.css');

    const compiledScss = sass.compileString(
        `
@use "${tokensScss}";
@use "${buttonScss}";
@use "${cardGridScss}";
html, body {
  margin: 0;
  padding: 0;
  background: var(--mj-bg-page, var(--mj-bg-canvas));
  color: var(--mj-text-primary);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
`,
        {
            loadPaths: [resolve(pkgRoot, 'node_modules'), resolve(repoRoot, 'node_modules')],
        },
    ).css;

    const primitiveTokens = existsSync(uiTokensCss) ? readFileSync(uiTokensCss, 'utf8') : '';
    const primitiveStyles = existsSync(uiPrimitivesCss) ? readFileSync(uiPrimitivesCss, 'utf8') : '';
    return `${primitiveTokens}\n${primitiveStyles}\n${compiledScss}`;
}

const HARNESS_TS_SOURCE = `
import '@angular/compiler';
import { DOCUMENT } from '@angular/common';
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
    Metadata,
    UserInfo,
} from '@memberjunction/core';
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
    CardGridLayoutConfig,
    ComponentPartComponent,
    DashboardViewerComponent,
    DashboardViewerModule,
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
import {
    MJServiceWorkerModule,
    SHELL_DEEP_LINK_HOST_ADAPTER,
    UPDATE_HOST_ADAPTER,
    UpdateNotificationComponent,
} from '@memberjunction/ng-explorer-service-worker';
import { SearchModule } from '@memberjunction/ng-search';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import type {
    UpdateHostAdapter,
    UpdateStateListener,
    UpdateStateSnapshot,
} from '@memberjunction/interactive-component-types';
import { BehaviorSubject, Subject } from 'rxjs';
import { CoreDashboardsModule, LoadHomeDefaultWidgets } from '../../../core-dashboards.module';
import {
    BuildDefaultHomeCardGridConfig,
    HomeDashboardComponent,
} from '../../../public-api';

void ComponentPartComponent;
void DashboardViewerComponent;
void HomeDashboardComponent;
LoadHomeDefaultWidgets();

const settingsMap = new Map<string, string>();
const notifications$ = new BehaviorSubject<MJUserNotificationEntity[]>([]);

function createBrowserMetadataProvider(): IMetadataProvider {
    const user = new UserInfo(undefined, {
        ID: 'U-PLAYWRIGHT-S4',
        Name: 'Jordan Vance',
        FirstName: 'Jordan',
        Email: 'jordan@acme.example',
        UserRoles: [{ RoleID: 'ROLE-EXECUTIVE', Role: 'Executive' }],
    });
    const entityStub = new EntityInfo({
        ID: 'E-DASH-001',
        Name: 'MJ: Dashboards',
        BaseTable: 'Dashboard',
        BaseView: 'vwDashboards',
    });
    const providerPartial: Partial<IMetadataProvider> = {
        CurrentUser: user,
        Entities: [entityStub],
        EntityByName: (name: string) => (name === 'MJ: Dashboards' ? entityStub : undefined),
    };
    return providerPartial as IMetadataProvider;
}

function installInMemoryEngineStubs(): void {
    const uiEngine = UserInfoEngine.Instance;
    Object.defineProperty(uiEngine, 'IsPermissionConstrained', { configurable: true, get: () => false });
    Object.defineProperty(uiEngine, 'UserNotifications', { configurable: true, get: () => [] as MJUserNotificationEntity[] });
    Object.defineProperty(uiEngine, 'UserNotificationsIfPermitted', { configurable: true, get: () => [] as MJUserNotificationEntity[] });
    Object.defineProperty(uiEngine, 'UserFavorites', { configurable: true, get: () => [] as MJUserFavoriteEntity[] });
    uiEngine.Config = async () => undefined;
    uiEngine.GetSetting = (key: string): string | undefined => settingsMap.get(key);
    uiEngine.SetSetting = async (key: string, value: string): Promise<boolean> => {
        settingsMap.set(key, value);
        return true;
    };
    uiEngine.SetSettingDebounced = (key: string, value: string): void => {
        settingsMap.set(key, value);
    };
    uiEngine.DeleteSetting = async (key: string): Promise<boolean> => {
        settingsMap.delete(key);
        return true;
    };
    uiEngine.FlushPendingSettings = async (): Promise<void> => undefined;
    uiEngine.UserHasApplicationAccess = (appId: string): boolean => appId !== 'APP-SECRET';
    uiEngine.CheckUserApplicationAccess = (appId: string): UserApplicationAccessStatus =>
        appId === 'APP-SECRET' ? 'not_authorized' : 'installed_active';

    const sampleDashboards: MJDashboardEntity[] = [
        {
            ID: 'DASH-EXEC',
            Name: 'Executive Revenue',
            Description: 'Quarterly revenue velocity and pipeline health.',
            Type: 'Config',
            CategoryID: 'CAT-FIN',
            User: 'Jordan Vance',
            UIConfigDetails: '{}',
            __mj_UpdatedAt: new Date('2026-11-28T10:00:00Z'),
        } as MJDashboardEntity,
        {
            ID: 'DASH-OPS',
            Name: 'Operations SLA',
            Description: 'Service desk throughput and SLA adherence.',
            Type: 'Config',
            CategoryID: null,
            User: 'Maya Chen',
            UIConfigDetails: '{}',
            __mj_UpdatedAt: new Date('2026-11-27T14:00:00Z'),
        } as MJDashboardEntity,
    ];

    const dashEngine = DashboardEngine.Instance;
    Object.defineProperty(dashEngine, 'IsPermissionConstrained', { configurable: true, get: () => false });
    Object.defineProperty(dashEngine, 'Dashboards', { configurable: true, get: () => sampleDashboards });
    Object.defineProperty(dashEngine, 'DashboardPartTypes', { configurable: true, get: () => [] });
    Object.defineProperty(dashEngine, 'DashboardCategories', { configurable: true, get: () => [] as MJDashboardCategoryEntity[] });
    dashEngine.GetAccessibleDashboards = () => sampleDashboards;
    dashEngine.Config = async () => undefined;

    const viewEngine = UserViewEngine.Instance;
    Object.defineProperty(viewEngine, 'IsPermissionConstrained', { configurable: true, get: () => false });
    viewEngine.Config = async () => undefined;
    viewEngine.GetViewsForCurrentUser = () => [];

    const queryEngine = QueryEngine.Instance;
    Object.defineProperty(queryEngine, 'Queries', { configurable: true, get: () => [] });
    queryEngine.Config = async () => undefined;

    const actionEngine = ActionEngineBase.Instance;
    Object.defineProperty(actionEngine, 'Actions', { configurable: true, get: () => [] });
    actionEngine.Config = async () => undefined;

    Object.defineProperty(MJNotificationService, 'Notifications$', {
        configurable: true,
        get: () => notifications$.asObservable(),
    });
}

function seedNotifications(): void {
    notifications$.next([
        {
            ID: 'NOTIF-1',
            Title: '### Q4 Board Deck Ready',
            Message: '**Executive Review** scheduled for [Tomorrow](https://example.com)',
            Unread: true,
            ResourceType: 'Dashboards',
            ResourceRecordID: 'DASH-EXEC',
            ResourceConfiguration: JSON.stringify({ Entity: 'MJ: Dashboards' }),
        } as MJUserNotificationEntity,
        {
            ID: 'NOTIF-2',
            Title: 'Pipeline Sync Completed',
            Message: '\`14\` customer accounts refreshed cleanly.',
            Unread: false,
            ResourceType: 'Records',
            ResourceRecordID: 'ACC-101',
            ResourceConfiguration: JSON.stringify({ Entity: 'Accounts' }),
        } as MJUserNotificationEntity,
    ]);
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
    const homeApp = new BaseApplication({ ID: 'APP-HOME', Name: 'Home', Description: 'Core Home', Icon: 'fa-solid fa-house' });
    const crmApp = new BaseApplication({ ID: 'APP-CRM', Name: 'Customer Growth', Description: 'Accounts & Pipeline', Icon: 'fa-solid fa-chart-line', Color: 'var(--mj-brand-primary)' });
    const opsApp = new BaseApplication({ ID: 'APP-OPS', Name: 'Operations', Description: 'Service delivery and SLA tracking', Icon: 'fa-solid fa-gears', Color: 'var(--mj-status-info)' });
    const apps$ = new BehaviorSubject<BaseApplication[]>([homeApp, crmApp, opsApp]);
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
            recordName: 'Revenue Board',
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
        ConfirmDelete: async () => true,
    };
    return svcPartial as MJConfirmService;
}

function createUpdateHostAdapter(): UpdateHostAdapter {
    const listeners = new Set<UpdateStateListener>();
    const snapshot: UpdateStateSnapshot = {
        status: 'ready-to-apply',
        currentVersion: '6.3.0',
        targetVersion: '6.3.1',
        downloadProgress: 100,
        platform: 'web',
    };
    return {
        platform: 'web',
        checkForUpdates: async () => snapshot,
        applyUpdate: async () => undefined,
        subscribe: (listener) => {
            listeners.add(listener);
            queueMicrotask(() => listener(snapshot));
            return () => listeners.delete(listener);
        },
    };
}

Metadata.Provider = createBrowserMetadataProvider();
installInMemoryEngineStubs();
seedNotifications();

const defaultHomeConfig = BuildDefaultHomeCardGridConfig();
const ROLE_CARD_GRID_CONFIG: CardGridLayoutConfig = {
    ...defaultHomeConfig,
    globalLayout: {
        ...defaultHomeConfig.globalLayout!,
        placements: [
            ...(defaultHomeConfig.globalLayout?.placements ?? []),
            {
                placementId: 'home-notifications-summary',
                widgetRef: { compiledWidgetClassName: 'HomeNotificationsSummaryWidget' },
                title: 'Notifications & Activity',
                icon: 'fa-solid fa-bell',
                colSpan: 12,
                rowSpan: 1,
                order: 3,
                locked: false,
                frameless: true,
                selfHeaded: true,
                surface: 'home',
            },
        ],
    },
};

@Component({
    selector: 'mj-s4-playwright-harness',
    standalone: true,
    imports: [CoreDashboardsModule, DashboardViewerModule, SearchModule, UpdateNotificationComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: \`
        <div class="s4-shell">
            <header class="s4-topbar" role="banner">
                <div class="s4-brand">MemberJunction Explorer — S4 UI Primitives</div>
                <div class="s4-search-wrap">
                    <mj-search-input
                        Placeholder="Search Explorer..."
                        [ShowShortcutHint]="true"
                        ShortcutHint="Ctrl+K"
                    />
                </div>
            </header>
            <main class="s4-main">
                <section aria-label="Home Card Grid">
                    <mj-home-dashboard
                        [UseCardGridLayout]="true"
                        [CardGridLayoutConfig]="LayoutConfig"
                        [CardGridUserRoleIds]="UserRoleIds">
                    </mj-home-dashboard>
                </section>
                <section class="s4-browser-section" aria-label="Dashboard Library">
                    <h2 class="s4-section-heading">Dashboard Library</h2>
                    <mj-dashboard-browser
                        [Dashboards]="SampleDashboards"
                        [Categories]="SampleCategories"
                        [FlatMode]="true"
                        [ShowCreateButton]="false"
                        [AllowMultiSelect]="false"
                        [OwnerLabels]="OwnerLabels">
                    </mj-dashboard-browser>
                </section>
            </main>
            <mj-update-notification />
        </div>
    \`,
    styles: [\`
        .s4-shell {
            display: flex;
            flex-direction: column;
            min-height: 100vh;
            background: var(--mj-bg-page);
            color: var(--mj-text-primary);
        }
        .s4-topbar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 16px;
            padding: 12px 24px;
            background: var(--mj-bg-surface);
            border-bottom: 1px solid var(--mj-border-default);
        }
        .s4-brand {
            font-weight: 600;
            font-size: 15px;
            color: var(--mj-text-primary);
        }
        .s4-search-wrap {
            width: 320px;
            max-width: 100%;
        }
        .s4-main {
            display: flex;
            flex-direction: column;
            gap: 24px;
            padding-bottom: 120px;
        }
        .s4-browser-section {
            padding: 0 24px;
        }
        .s4-section-heading {
            margin: 0 0 12px 0;
            font-size: 16px;
            font-weight: 600;
            color: var(--mj-text-primary);
        }
    \`],
})
class S4PlaywrightHarnessComponent {
    public readonly LayoutConfig = ROLE_CARD_GRID_CONFIG;
    public readonly UserRoleIds = ['ROLE-EXECUTIVE'];
    public readonly SampleDashboards: MJDashboardEntity[] = DashboardEngine.Instance.Dashboards;
    public readonly SampleCategories: MJDashboardCategoryEntity[] = [
        { ID: 'CAT-FIN', Name: 'Finance', ParentID: null, Description: null } as MJDashboardCategoryEntity,
    ];
    public readonly OwnerLabels = new Map<string, string>([
        ['DASH-EXEC', 'You'],
        ['DASH-OPS', 'Maya Chen'],
    ]);
}

bootstrapApplication(S4PlaywrightHarnessComponent, {
    providers: [
        provideZonelessChangeDetection(),
        importProvidersFrom(CoreDashboardsModule, DashboardViewerModule, SearchModule, MJServiceWorkerModule),
        { provide: NavigationService, useValue: createFakeNavigationService() },
        { provide: ApplicationManager, useValue: createFakeAppManager() },
        { provide: RecentAccessService, useValue: createFakeRecentAccessService() },
        { provide: HomeAppPinService, useValue: createFakePinService() },
        { provide: MJConfirmService, useValue: createFakeConfirmService() },
        { provide: UPDATE_HOST_ADAPTER, useValue: createUpdateHostAdapter() },
        {
            provide: SHELL_DEEP_LINK_HOST_ADAPTER,
            useValue: {
                Platform: 'web',
                OpenExternalUrl: async () => true,
                GetCurrentUrl: () => 'http://127.0.0.1/',
            },
        },
        { provide: DOCUMENT, useValue: document },
    ],
})
    .then(() => {
        document.body.setAttribute('data-s4-harness-ready', 'true');
    })
    .catch((err: Error) => {
        document.body.setAttribute('data-s4-harness-error', err.message);
        console.error(err);
    });
`;

async function bundleHarnessJs() {
    const esbuild = resolveEsbuildModule();
    const outfile = resolve(here, 'dist', 's4-harness.bundle.js');
    mkdirSync(dirname(outfile), { recursive: true });

    const serviceWorkerPkgRoot = resolve(repoRoot, 'packages', 'Angular', 'Explorer', 'service-worker');
    const distRedirectPlugin = {
        name: 's4-workspace-redirect',
        setup(build) {
            build.onResolve({ filter: /^\.\.\/\.\.\/\.\.\/(core-dashboards\.module|public-api)$/ }, (args) => {
                const target = args.path.replace('../../../', '');
                return { path: resolve(pkgRoot, 'dist', `${target}.js`) };
            });
            build.onResolve({ filter: /^@memberjunction\/ng-explorer-service-worker$/ }, () => ({
                path: resolve(serviceWorkerPkgRoot, 'dist', 'public-api.js'),
            }));
            build.onResolve({ filter: /^@angular\/service-worker$/ }, () => ({
                path: resolve(serviceWorkerPkgRoot, 'node_modules', '@angular', 'service-worker', 'fesm2022', 'service-worker.mjs'),
            }));
        },
    };

    await esbuild.build({
        stdin: {
            contents: HARNESS_TS_SOURCE,
            loader: 'ts',
            resolveDir: here,
            sourcefile: resolve(here, 's4-harness-app.ts'),
        },
        outfile,
        bundle: true,
        format: 'esm',
        platform: 'browser',
        target: ['es2022'],
        sourcemap: false,
        absWorkingDir: pkgRoot,
        nodePaths: [
            resolve(pkgRoot, 'node_modules'),
            resolve(serviceWorkerPkgRoot, 'node_modules'),
            resolve(repoRoot, 'node_modules'),
        ],
        define: {
            'process.env.NODE_ENV': '"production"',
        },
        plugins: [distRedirectPlugin],
    });
    return outfile;
}

function getContentType(filePath) {
    const ext = extname(filePath).toLowerCase();
    if (ext === '.css') return 'text/css; charset=utf-8';
    if (ext === '.woff2') return 'font/woff2';
    if (ext === '.woff') return 'font/woff';
    if (ext === '.ttf') return 'font/ttf';
    if (ext === '.js') return 'application/javascript; charset=utf-8';
    if (ext === '.html') return 'text/html; charset=utf-8';
    return 'application/octet-stream';
}

async function startHarnessServer(bundlePath, harnessCss) {
    const fontawesomeDir = resolve(repoRoot, 'packages', 'Angular', 'Explorer', 'explorer-app', 'dist', 'styles', 'fontawesome');
    const bundleJs = readFileSync(bundlePath, 'utf8');
    const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>MJExplorer — S4 UI Primitives &amp; WCAG 2.1 AA Audit</title>
    <link rel="icon" href="data:," />
    <link rel="stylesheet" href="/fontawesome/css/all.min.css" />
    <link rel="stylesheet" href="/mj-tokens.css" />
  </head>
  <body>
    <mj-s4-playwright-harness></mj-s4-playwright-harness>
    <script type="module" src="/s4-harness.bundle.js"></script>
  </body>
</html>`;

    const server = createServer((req, res) => {
        const reqPath = (req.url ?? '/').split('?')[0];
        if (reqPath === '/' || reqPath === '/index.html') {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
            res.end(indexHtml);
            return;
        }
        if (reqPath === '/mj-tokens.css') {
            res.writeHead(200, { 'content-type': 'text/css; charset=utf-8' });
            res.end(harnessCss);
            return;
        }
        if (reqPath === '/s4-harness.bundle.js') {
            res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
            res.end(bundleJs);
            return;
        }
        if (reqPath.startsWith('/fontawesome/')) {
            const rel = reqPath.slice('/fontawesome/'.length);
            const target = resolve(fontawesomeDir, rel);
            if (target.startsWith(fontawesomeDir) && existsSync(target) && statSync(target).isFile()) {
                res.writeHead(200, { 'content-type': getContentType(target) });
                res.end(readFileSync(target));
                return;
            }
        }
        if (reqPath === '/favicon.ico') {
            res.writeHead(204, { 'content-length': '0' });
            res.end();
            return;
        }
        res.writeHead(404);
        res.end('Not found');
    });

    await new Promise((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen()));
    const addr = server.address();
    return { server, url: `http://127.0.0.1:${addr.port}` };
}

function sha256File(filePath) {
    const bytes = readFileSync(filePath);
    return {
        bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
    };
}

async function run() {
    const startMs = Date.now();
    mkdirSync(artifactsDir, { recursive: true });

    const harnessCss = compileHarnessCss();
    const bundlePath = await bundleHarnessJs();
    const { server, url } = await startHarnessServer(bundlePath, harnessCss);

    const pw = require(resolve(repoRoot, 'node_modules', '@playwright', 'test'));
    const axeMod = require(resolve(repoRoot, 'node_modules', '@axe-core/playwright'));
    const AxeBuilder = axeMod.default ?? axeMod.AxeBuilder ?? axeMod;

    const browser = await pw.chromium.launch({ headless: true });
    const pageErrors = [];
    const consoleErrors = [];
    const httpErrors = [];
    const accessibilityViolations = [];
    const screenshots = [];

    try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1080 } });
        const page = await context.newPage();

        page.on('pageerror', (err) => pageErrors.push(err.message));
        page.on('console', (msg) => {
            if (msg.type() === 'error') {
                consoleErrors.push(msg.text());
            }
        });
        page.on('response', (res) => {
            if (res.status() >= 400) {
                httpErrors.push(`HTTP ${res.status()} ${res.url()}`);
            }
        });

        await page.goto(url, { waitUntil: 'networkidle' });
        await page.waitForSelector('body[data-s4-harness-ready="true"]', { timeout: 20000 });
        await page.waitForSelector('mj-surface.home-kpi-strip mj-stat-tile', { timeout: 20000 });
        await page.waitForSelector('mj-home-quick-access-widget mj-card.qa-app-card', { timeout: 20000 });
        await page.waitForSelector('mj-home-pinned-shortcuts-widget mj-card.ps-card', { timeout: 20000 });
        await page.waitForSelector('mj-home-notifications-summary-widget mj-row.ns-row', { timeout: 20000 });
        await page.waitForSelector('mj-dashboard-browser mj-dashboard-card mj-card.dc-card', { timeout: 20000 });
        await page.waitForSelector('mj-update-notification mj-surface.mj-sw-update-toast mj-badge', { timeout: 20000 });
        await page.waitForSelector('kbd.search-input-shortcut', { timeout: 20000 });

        const lightDiagnostics = await page.evaluate(() => {
            const kpiTiles = document.querySelectorAll('mj-surface.home-kpi-strip mj-stat-tile').length;
            const browserCards = document.querySelectorAll('mj-dashboard-browser mj-dashboard-card mj-card').length;
            const browserBadges = document.querySelectorAll('mj-dashboard-browser mj-badge').length;
            const swSurface = document.querySelector('mj-update-notification mj-surface.mj-sw-update-toast');
            const swBadge = swSurface?.querySelector('mj-badge')?.textContent?.trim() ?? '';
            const kbd = document.querySelector('kbd.search-input-shortcut');
            const kbdColor = kbd ? getComputedStyle(kbd).color : '';
            const kbdBg = kbd ? getComputedStyle(kbd).backgroundColor : '';
            const iconEl = document.querySelector('.qa-app-icon i');
            const iconFont = iconEl ? getComputedStyle(iconEl).fontFamily : '';
            return {
                kpiTiles,
                browserCards,
                browserBadges,
                swSurfacePresent: Boolean(swSurface),
                swBadge,
                kbdColor,
                kbdBg,
                iconFontLoaded: iconFont.toLowerCase().includes('font awesome'),
                brokenImagesCount: Array.from(document.querySelectorAll('img')).filter((img) => !img.complete || img.naturalWidth === 0).length,
            };
        });

        if (lightDiagnostics.kpiTiles !== 4 || lightDiagnostics.browserCards < 1 || lightDiagnostics.browserBadges < 1 || !lightDiagnostics.swSurfacePresent) {
            throw new Error(`Missing required S4 primitives in DOM: ${JSON.stringify(lightDiagnostics)}`);
        }

        const lightAxe = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
            .analyze();
        for (const v of lightAxe.violations) {
            const details = v.nodes.map((n) => `${n.target.join(' ')} (${n.failureSummary ?? ''})`).join(' | ');
            accessibilityViolations.push(`light: [${v.impact ?? 'unknown'}] ${v.id} - ${v.description} :: ${details}`);
        }

        const lightShotPath = resolve(artifactsDir, 's4-primitives-light.png');
        await page.screenshot({ path: lightShotPath, fullPage: true });
        screenshots.push({
            theme: 'light',
            path: 'packages/Angular/Explorer/dashboards/src/Home/__tests__/playwright/__artifacts__/s4-primitives-light.png',
            ...sha256File(lightShotPath),
        });

        // Switch to Dark theme and re-run full WCAG 2.1 AA audit
        await page.evaluate(() => {
            document.documentElement.setAttribute('data-theme', 'dark');
        });
        await page.waitForTimeout(200);

        const darkAxe = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
            .analyze();
        for (const v of darkAxe.violations) {
            const details = v.nodes.map((n) => `${n.target.join(' ')} (${n.failureSummary ?? ''})`).join(' | ');
            accessibilityViolations.push(`dark: [${v.impact ?? 'unknown'}] ${v.id} - ${v.description} :: ${details}`);
        }

        const darkShotPath = resolve(artifactsDir, 's4-primitives-dark.png');
        await page.screenshot({ path: darkShotPath, fullPage: true });
        screenshots.push({
            theme: 'dark',
            path: 'packages/Angular/Explorer/dashboards/src/Home/__tests__/playwright/__artifacts__/s4-primitives-dark.png',
            ...sha256File(darkShotPath),
        });

        await context.close();

        const passed =
            pageErrors.length === 0 &&
            consoleErrors.length === 0 &&
            httpErrors.length === 0 &&
            accessibilityViolations.length === 0 &&
            lightDiagnostics.brokenImagesCount === 0 &&
            lightDiagnostics.iconFontLoaded;

        const report = {
            schemaVersion: 'sf-browser-smoke/v1',
            pillar: 'browserSmoke',
            passed,
            exitCode: passed ? 0 : 1,
            pageErrors,
            consoleErrors,
            httpErrors,
            accessibilityViolations,
            diagnostics: lightDiagnostics,
            screenshots,
            durationMs: Date.now() - startMs,
        };

        writeFileSync(resolve(artifactsDir, 's4-audit-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        console.log(JSON.stringify(report, null, 2));
        if (!passed) {
            process.exitCode = 1;
        }
    } finally {
        await browser.close();
        await new Promise((resolveClose) => server.close(() => resolveClose()));
    }
}

run().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
