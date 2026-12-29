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
    const uiTokensCss = resolve(repoRoot, 'packages', 'UI', 'primitives-core', 'styles', 'tokens.css');
    const uiPrimitivesCss = resolve(repoRoot, 'packages', 'UI', 'primitives-core', 'styles', 'primitives.css');

    const compiledScss = sass.compileString(
        `
@use "${tokensScss}";
@use "${buttonScss}";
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
import { CommonModule, DOCUMENT } from '@angular/common';
import {
    ChangeDetectionStrategy,
    Component,
    importProvidersFrom,
    provideZonelessChangeDetection,
} from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import {
    BaseEngineRegistry,
    CompositeKey,
    EntityInfo,
    IMetadataProvider,
    LocalCacheManager,
    Metadata,
    RunView,
    TelemetryManager,
    UserInfo,
} from '@memberjunction/core';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    KnowledgeHubMetadataEngine,
    UserInfoEngine,
} from '@memberjunction/core-entities';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { DashboardNavigationOptions, NavigationService, SharedService } from '@memberjunction/ng-shared';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import { BehaviorSubject, Subject } from 'rxjs';
import { MJBadgeComponent } from '@memberjunction/ui-primitives-core/angular';
import {
    AIDashboardsModule,
    LoadAIAgentActivityWidget,
} from '../../../ai-dashboards.module';
import {
    CoreDashboardsModule,
    LoadSystemHealthWidget,
} from '../../../core-dashboards.module';
import {
    ComponentStudioDashboardsModule,
} from '../../../component-studio-dashboards.module';
import { HealthObservatoryService } from '../../../public-api';

LoadAIAgentActivityWidget();
LoadSystemHealthWidget();

const settingsMap = new Map<string, string>();

function createMetadataProvider(): IMetadataProvider {
    const user = new UserInfo(undefined, {
        ID: 'U-PLAYWRIGHT-S5',
        Name: 'Jordan Vance',
        FirstName: 'Jordan',
        Email: 'jordan@acme.example',
        UserRoles: [{ RoleID: 'ROLE-ADMIN', Role: 'Administrator' }],
    });
    const entityNames = [
        'MJ: AI Agent Runs',
        'MJ: Error Logs',
        'MJ: Components',
        'MJ: Component Libraries',
        'MJ: Dashboards',
    ];
    const entityList = entityNames.map((name, idx) => new EntityInfo({
        ID: \`E-S5-\${idx + 1}\`,
        Name: name,
        BaseTable: name.replace('MJ: ', '').replace(/\\s+/g, ''),
        BaseView: 'vw' + name.replace('MJ: ', '').replace(/\\s+/g, ''),
    }));
    const providerPartial: Partial<IMetadataProvider> & {
        RunView?: typeof RunView.prototype.RunView;
        RunViews?: typeof RunView.prototype.RunViews;
    } = {
        CurrentUser: user,
        Entities: entityList,
        EntityByName: (name: string) => entityList.find(e => e.Name === name),
        RunView: async (params) => RunView.prototype.RunView.call(new RunView(), params),
        RunViews: async (paramsList) => Promise.all(
            paramsList.map((p) => RunView.prototype.RunView.call(new RunView(), p)),
        ),
    };
    return providerPartial as IMetadataProvider;
}

function installStubs(): void {
    Metadata.Provider = createMetadataProvider();

    const uiEngine = UserInfoEngine.Instance;
    uiEngine.Config = async () => undefined;
    uiEngine.GetSetting = (key: string): string | undefined => settingsMap.get(key);
    uiEngine.SetSetting = async (key: string, value: string): Promise<boolean> => {
        settingsMap.set(key, value);
        return true;
    };
    uiEngine.SetSettingDebounced = (key: string, value: string): void => {
        settingsMap.set(key, value);
    };

    const aiEngine = AIEngineBase.Instance;
    aiEngine.Config = async () => undefined;
    Object.defineProperty(aiEngine, 'Agents', {
        configurable: true,
        get: () => [
            { ID: 'AG-1', Name: 'Skip Analyst', Status: 'Active' },
            { ID: 'AG-2', Name: 'Research Sage', Status: 'Active' },
            { ID: 'AG-3', Name: 'Code Reviewer', Status: 'Disabled' },
        ],
    });
    Object.defineProperty(aiEngine, 'Models', {
        configurable: true,
        get: () => [
            { ID: 'M-1', Name: 'Gemini 2.5 Pro' },
            { ID: 'M-2', Name: 'Claude Sonnet 4.5' },
        ],
    });
    Object.defineProperty(aiEngine, 'Prompts', {
        configurable: true,
        get: () => [
            { ID: 'P-1', Name: 'Executive Summary Prompt' },
            { ID: 'P-2', Name: 'Schema Diagnostics Prompt' },
        ],
    });
    Object.defineProperty(aiEngine, 'Vendors', {
        configurable: true,
        get: () => [{ ID: 'V-1', Name: 'Google' }],
    });
    Object.defineProperty(aiEngine, 'AgentTypes', { configurable: true, get: () => [{ ID: 'AT-1', Name: 'Loop' }] });
    Object.defineProperty(aiEngine, 'PromptCategories', { configurable: true, get: () => [{ ID: 'PC-1', Name: 'Analytics' }] });
    Object.defineProperty(aiEngine, 'ModelTypes', { configurable: true, get: () => [{ ID: 'MT-1', Name: 'LLM' }] });
    Object.defineProperty(aiEngine, 'ModelVendors', { configurable: true, get: () => [{ ID: 'MV-1', ModelID: 'M-1', VendorID: 'V-1' }] });

    const khEngine = KnowledgeHubMetadataEngine.Instance;
    khEngine.Config = async () => undefined;

    const memProto = Object.getPrototypeOf(BaseEngineRegistry.Instance);
    BaseEngineRegistry.Instance.GetMemoryStats = () => ({
        totalEngines: 2,
        loadedEngines: 2,
        totalEstimatedMemoryBytes: 3_145_728,
        engineStats: [
            {
                className: 'AIEngineBase',
                instance: aiEngine,
                registeredAt: new Date('2026-11-29T10:00:00Z'),
                lastLoadedAt: new Date('2026-11-29T11:50:00Z'),
                isLoaded: true,
                estimatedMemoryBytes: 2_097_152,
                itemCount: 42,
            },
            {
                className: 'UserInfoEngine',
                instance: uiEngine,
                registeredAt: new Date('2026-11-29T10:00:00Z'),
                lastLoadedAt: new Date('2026-11-29T11:51:00Z'),
                isLoaded: true,
                estimatedMemoryBytes: 1_048_576,
                itemCount: 18,
            },
        ],
    });
    void memProto;

    Object.defineProperty(LocalCacheManager.Instance, 'IsInitialized', { configurable: true, get: () => true });
    LocalCacheManager.Instance.GetStats = () => ({
        totalEntries: 96,
        totalSizeBytes: 65536,
        byType: {
            dataset: { count: 0, sizeBytes: 0 },
            runview: { count: 96, sizeBytes: 65536 },
            runquery: { count: 0, sizeBytes: 0 },
        },
        oldestEntry: 1,
        newestEntry: 2,
        hits: 142,
        misses: 8,
    });

    TelemetryManager.Instance.GetStats = () => ({
        totalEvents: 614,
        totalPatterns: 1,
        totalInsights: 1,
        activeEvents: 0,
        byCategory: {
            RunView: { events: 300, avgMs: 11 },
            RunQuery: { events: 20, avgMs: 9 },
            Engine: { events: 150, avgMs: 4 },
            Network: { events: 60, avgMs: 18 },
            AI: { events: 44, avgMs: 90 },
            Cache: { events: 30, avgMs: 1 },
            Coalesce: { events: 5, avgMs: 2 },
            Custom: { events: 5, avgMs: 3 },
        },
    });
    TelemetryManager.Instance.GetInsights = () => ([
        {
            id: 'INS-1',
            severity: 'info',
            analyzerName: 'CacheWarmAnalyzer',
            category: 'Cache',
            title: 'Metadata cache warmed',
            message: 'Metadata cache warmed cleanly',
            suggestion: 'No action needed',
            relatedEventIds: [],
            timestamp: Date.now(),
        },
    ]);

    const origRunView = RunView.prototype.RunView;
    RunView.prototype.RunView = async function (params) {
        if (params.EntityName === 'MJ: AI Agent Runs') {
            return {
                Success: true,
                Results: [
                    {
                        ID: 'RUN-1',
                        AgentID: 'AG-1',
                        Agent: '**Skip Analyst**',
                        Status: 'Completed',
                        Success: true,
                        StartedAt: '2026-11-29T11:45:00Z',
                        CompletedAt: '2026-11-29T11:45:09Z',
                        TotalTokensUsed: 4200,
                    },
                    {
                        ID: 'RUN-2',
                        AgentID: 'AG-2',
                        Agent: 'Research Sage',
                        Status: 'Running',
                        Success: null,
                        StartedAt: '2026-11-29T11:58:00Z',
                        CompletedAt: null,
                        TotalTokensUsed: 1850,
                    },
                    {
                        ID: 'RUN-3',
                        AgentID: 'AG-3',
                        Agent: 'Code Reviewer',
                        Status: 'Failed',
                        Success: false,
                        StartedAt: '2026-11-29T11:30:00Z',
                        CompletedAt: '2026-11-29T11:30:22Z',
                        TotalTokensUsed: 980,
                        ErrorMessage: 'Tool timeout on [lint-check](https://example.com)',
                    },
                ],
                TotalRowCount: 3,
                RowCount: 3,
                UserView: null,
                ExecutionTime: 4,
                ErrorMessage: '',
            };
        }
        if (params.EntityName === 'MJ: Error Logs') {
            return {
                Success: true,
                Results: [
                    { ID: 'ERR-1', Code: 'TIMEOUT', Category: 'GraphQL', Message: 'Query timeout on Analytics summary' },
                ],
                TotalRowCount: 1,
                RowCount: 1,
                UserView: null,
                ExecutionTime: 2,
                ErrorMessage: '',
            };
        }
        if (params.EntityName === 'MJ: Components') {
            return {
                Success: true,
                Results: [
                    {
                        ID: 'COMP-1',
                        Name: 'RevenueCard',
                        Namespace: 'Analytics',
                        Version: '1.0.0',
                        Type: 'Widget',
                        Status: 'Published',
                        Description: 'Interactive executive KPI widget card',
                        HasRequiredCustomProps: false,
                        __mj_UpdatedAt: '2026-11-29T10:00:00Z',
                    },
                ],
                TotalRowCount: 1,
                RowCount: 1,
                UserView: null,
                ExecutionTime: 2,
                ErrorMessage: '',
            };
        }
        void origRunView;
        return {
            Success: true,
            Results: [],
            TotalRowCount: 0,
            RowCount: 0,
            UserView: null,
            ExecutionTime: 1,
            ErrorMessage: '',
        };
    };
}

function createFakeNavigationService(): NavigationService {
    const tabParams = new BehaviorSubject<Record<string, string>>({});
    const navPartial: Partial<NavigationService> = {
        QueryParamChanged$: new Subject<never>(),
        ObserveTabQueryParams: () => tabParams.asObservable(),
        UpdateTabQueryParams: () => true,
        OpenDashboard: (_id: string, _name: string, _options?: DashboardNavigationOptions) => 'dash-tab',
        OpenEntityRecord: (_entityName: string, _key: CompositeKey) => 'rec-tab',
        OpenNavItemByName: () => 'nav-tab',
        OpenQuery: () => 'query-tab',
        OpenView: () => 'view-tab',
        OpenDynamicView: () => 'dyn-tab',
        SwitchToApp: async () => undefined,
        SetAgentContext: () => undefined,
        SetAgentClientTools: () => undefined,
    };
    return navPartial as NavigationService;
}

installStubs();

@Component({
    selector: 'mj-s5-playwright-harness',
    standalone: true,
    imports: [CommonModule, MJBadgeComponent, AIDashboardsModule, CoreDashboardsModule, ComponentStudioDashboardsModule],
    changeDetection: ChangeDetectionStrategy.Default,
    template: \`
        <div class="s5-shell">
            <header class="s5-topbar" role="banner">
                <div class="s5-brand">MemberJunction Explorer — Wave S5 Slice 3 (AI, Admin, Diagnostics, Studio &amp; Knowledge)</div>
                <div class="s5-pill-wrap">
                    <mj-badge Tone="info" Variant="subtle" Size="sm" Pill Dot>UI Primitives Verified</mj-badge>
                </div>
            </header>

            <main class="s5-main">
                <section id="s5-widgets-section" class="s5-section" aria-label="Pluggable Surface Widgets">
                    <h2 class="s5-heading">Pluggable Compiled Widgets</h2>
                    <div class="s5-widget-grid">
                        <mj-ai-agent-activity-widget />
                        <mj-system-health-widget />
                    </div>
                </section>

                <section id="s5-ai-overview-section" class="s5-section" aria-label="AI Overview Hub">
                    <h2 class="s5-heading">AI Overview Hub</h2>
                    <app-ai-overview-hub ParentTabId="tab-ai-overview" />
                </section>

                <section id="s5-health-observatory-section" class="s5-section" aria-label="Health Observatory">
                    <h2 class="s5-heading">Health &amp; Telemetry Observatory</h2>
                    <mj-health-observatory ParentTabId="tab-health-obs" />
                </section>

                <section id="s5-diagnostics-section" class="s5-section" aria-label="System Diagnostics">
                    <h2 class="s5-heading">System Diagnostics</h2>
                    <app-system-diagnostics ParentTabId="tab-sys-diag" />
                </section>

                <section id="s5-admin-section" class="s5-section" aria-label="Admin Monitoring Chrome">
                    <h2 class="s5-heading">Admin Container Chrome</h2>
                    <mj-admin-monitoring ParentTabId="tab-admin-mon" />
                </section>

                <section id="s5-knowledge-analytics-section" class="s5-section" aria-label="Knowledge Hub Analytics">
                    <h2 class="s5-heading">Knowledge Hub Analytics &amp; Component Studio</h2>
                    <app-analytics-resource ParentTabId="tab-kh-analytics" />
                    <div class="s5-studio-box">
                        <mj-component-studio-dashboard />
                    </div>
                </section>
            </main>
        </div>
    \`,
    styles: [\`
        .s5-shell {
            display: flex;
            flex-direction: column;
            min-height: 100vh;
            background: var(--mj-bg-page);
            color: var(--mj-text-primary);
        }
        .s5-topbar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 12px 24px;
            background: var(--mj-bg-surface);
            border-bottom: 1px solid var(--mj-border-default);
        }
        .s5-brand {
            font-weight: 600;
            font-size: 15px;
        }
        .s5-main {
            display: flex;
            flex-direction: column;
            gap: 24px;
            padding: 20px 24px 64px;
        }
        .s5-section {
            display: flex;
            flex-direction: column;
            gap: 12px;
        }
        .s5-heading {
            margin: 0;
            font-size: 16px;
            font-weight: 600;
            color: var(--mj-text-primary);
        }
        .s5-widget-grid {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 16px;
        }
        .s5-studio-box {
            min-height: 420px;
            border: 1px solid var(--mj-border-default);
            border-radius: 8px;
            overflow: hidden;
        }
    \`],
})
class S5PlaywrightHarnessComponent {}

const mockObservatoryService: Partial<HealthObservatoryService> = {
    RunHealthCheck: async () => ({
        overallStatus: 'GREEN',
        mjVersion: '6.3.0',
        databasePlatform: 'sqlserver',
        evaluatedAt: '2026-11-29T12:00:00Z',
        totalDurationMs: 11.4,
        mode: 'passive',
        summaryCounts: { green: 2, yellow: 0, red: 0 },
        signals: [
            {
                code: 'SchemaParity',
                title: 'Schema Migration Parity',
                layer: 'Database',
                ownerApp: 'Core',
                mode: 'passive',
                status: 'GREEN',
                summary: 'All T-SQL and PG migrations verified',
                observedMetricsJson: '{}',
                evaluatedAt: '2026-11-29T12:00:00Z',
                durationMs: 3.1,
                historyPoints: [2, 3, 3, 2, 3],
            },
            {
                code: 'CacheHitRate',
                title: 'Local Cache Hit Rate',
                layer: 'Runtime',
                ownerApp: 'Core',
                mode: 'passive',
                status: 'GREEN',
                summary: '94% cache efficiency across engines',
                observedMetricsJson: '{}',
                evaluatedAt: '2026-11-29T12:00:00Z',
                durationMs: 1.9,
                historyPoints: [1.8, 2.0, 1.9, 1.9],
            },
        ],
    }),
    ExecuteLiveCrudVerification: async () => ({
        overallStatus: 'GREEN',
        mjVersion: '6.3.0',
        databasePlatform: 'sqlserver',
        evaluatedAt: '2026-11-29T12:00:00Z',
        totalDurationMs: 24.0,
        mode: 'live-test',
        summaryCounts: { green: 2, yellow: 0, red: 0 },
        signals: [],
    }),
    GetObservatoryMinuteSeries: async () => ({
        countBuckets: [
            { bucketStartIso: '2026-11-29T11:55:00Z', category: 'RunView', count: 42, totalElapsedMs: 210, totalInputTokens: 0, totalOutputTokens: 0 },
        ],
        healthBuckets: [
            { bucketStartIso: '2026-11-29T11:55:00Z', green: 5, yellow: 0, red: 0 },
        ],
        probeSignalBuckets: [],
        featureUsageBuckets: [],
    }),
    GetTelemetryCategoryAggregates: async () => [
        { category: 'RunView', eventCount: 300, totalElapsedMs: 3300, avgElapsedMs: 11, minElapsedMs: 2, maxElapsedMs: 45, p50ElapsedMs: 9, p95ElapsedMs: 28, errorCount: 0, totalInputTokens: 0, totalOutputTokens: 0 },
    ],
    GetRecentRingBufferEvents: async () => [],
    GetOtelStatus: async () => ({
        enabled: true,
        isInitialized: true,
        serviceName: 'mj-api',
        serviceVersion: '6.3.0',
        environment: 'production',
        databasePlatform: 'sqlserver',
        samplingRatio: 1.0,
        signalGaugesJson: '{}',
    }),
    PreviewSharePackage: async (tier = 'HealthAndAggregatedUsage') => ({
        consentTier: tier,
        generatedAtIso: '2026-11-29T12:00:00Z',
        payloadHashHex: 'abcdef123456',
        payloadJson: '{}',
        healthSignalsCount: 2,
        aggregatedUsageCount: 1,
        featureUsageCount: 1,
        allowlistCompliant: true,
    }),
};

bootstrapApplication(S5PlaywrightHarnessComponent, {
    providers: [
        provideZonelessChangeDetection(),
        importProvidersFrom(AIDashboardsModule, CoreDashboardsModule, ComponentStudioDashboardsModule),
        { provide: NavigationService, useValue: createFakeNavigationService() },
        { provide: HealthObservatoryService, useValue: mockObservatoryService as HealthObservatoryService },
        {
            provide: SharedService,
            useValue: {
                InvokeManualResize: () => undefined,
                OpenEntityRecord: () => undefined,
            },
        },
        {
            provide: MJNotificationService,
            useValue: {
                CreateSimpleNotification: () => undefined,
            },
        },
        {
            provide: MJConfirmService,
            useValue: {
                Confirm: async () => true,
                ConfirmDelete: async () => true,
            },
        },
        { provide: DOCUMENT, useValue: document },
    ],
})
    .then(() => {
        document.body.setAttribute('data-s5-harness-ready', 'true');
    })
    .catch((err: Error) => {
        document.body.setAttribute('data-s5-harness-error', err.message);
        console.error(err);
    });
`;

async function bundleHarnessJs() {
    const esbuild = resolveEsbuildModule();
    const outfile = resolve(here, 'dist', 's5-harness.bundle.js');
    mkdirSync(dirname(outfile), { recursive: true });

    const distRedirectPlugin = {
        name: 's5-workspace-redirect',
        setup(build) {
            build.onResolve({
                filter: /^\.\.\/\.\.\/\.\.\/(ai-dashboards\.module|core-dashboards\.module|component-studio-dashboards\.module|public-api)$/,
            }, (args) => {
                const target = args.path.replace('../../../', '');
                return { path: resolve(pkgRoot, 'dist', `${target}.js`) };
            });
        },
    };

    await esbuild.build({
        stdin: {
            contents: HARNESS_TS_SOURCE,
            loader: 'ts',
            resolveDir: here,
            sourcefile: resolve(here, 's5-harness-app.ts'),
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
    const fontawesomeDir = resolve(pkgRoot, 'node_modules', '@fortawesome', 'fontawesome-free');
    const bundleJs = readFileSync(bundlePath, 'utf8');
    const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>MJExplorer — S5 AI, Admin &amp; Diagnostics Primitives Audit</title>
    <link rel="icon" href="data:," />
    <link rel="stylesheet" href="/fontawesome/css/all.min.css" />
    <link rel="stylesheet" href="/mj-tokens.css" />
  </head>
  <body>
    <mj-s5-playwright-harness></mj-s5-playwright-harness>
    <script type="module" src="/s5-harness.bundle.js"></script>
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
        if (reqPath === '/s5-harness.bundle.js') {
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
    const browser = await pw.chromium.launch({ headless: true });
    const pageErrors = [];
    const consoleErrors = [];
    const httpErrors = [];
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
        await page.waitForFunction(() => Boolean(document.body.getAttribute('data-s5-harness-ready') || document.body.getAttribute('data-s5-harness-error')), { timeout: 25000 });
        const bootErr = await page.evaluate(() => document.body.getAttribute('data-s5-harness-error'));
        if (bootErr) {
            throw new Error(`Harness bootstrap failed: ${bootErr} | pageErrors=${JSON.stringify(pageErrors)} | consoleErrors=${JSON.stringify(consoleErrors)}`);
        }
        await page.waitForSelector('mj-ai-agent-activity-widget mj-surface.aa-widget mj-row.aa-run-row', { timeout: 20000 });
        await page.waitForSelector('mj-system-health-widget mj-surface.sh-widget mj-row.sh-signal-row', { timeout: 20000 });
        await page.waitForSelector('app-ai-overview-hub mj-surface.stats-strip mj-stat-tile', { timeout: 20000 });
        await page.waitForSelector('mj-health-observatory mj-surface.observatory-section mj-card.probe-card', { timeout: 20000 });

        await page.waitForTimeout(300);

        const diagnostics = await page.evaluate(() => {
            const countVisible = (selector) => Array.from(document.querySelectorAll(selector))
                .filter((el) => {
                    const r = el.getBoundingClientRect();
                    return r.width > 0 && r.height > 0;
                }).length;

            return {
                surfaceCount: countVisible('mj-surface'),
                cardCount: countVisible('mj-card'),
                statTileCount: countVisible('mj-stat-tile'),
                metricCount: countVisible('mj-metric'),
                badgeCount: countVisible('mj-badge'),
                rowCount: countVisible('mj-row'),
                aiWidgetRuns: document.querySelectorAll('mj-ai-agent-activity-widget mj-row.aa-run-row').length,
                healthWidgetSignals: document.querySelectorAll('mj-system-health-widget mj-row.sh-signal-row').length,
                aiOverviewTiles: document.querySelectorAll('app-ai-overview-hub mj-stat-tile').length,
                observatoryProbeCards: document.querySelectorAll('mj-health-observatory mj-card.probe-card').length,
            };
        });

        if (
            diagnostics.surfaceCount < 4 ||
            diagnostics.cardCount < 6 ||
            diagnostics.statTileCount < 6 ||
            diagnostics.metricCount < 2 ||
            diagnostics.badgeCount < 10 ||
            diagnostics.rowCount < 5
        ) {
            throw new Error(`Expected verified S5 primitives rendered with layout bounds; got ${JSON.stringify(diagnostics)}`);
        }

        const lightShotPath = resolve(artifactsDir, 's5-ai-admin-primitives-light.png');
        await page.screenshot({ path: lightShotPath, fullPage: true });
        screenshots.push({
            theme: 'light',
            path: 'packages/Angular/Explorer/dashboards/src/AI/__tests__/playwright/__artifacts__/s5-ai-admin-primitives-light.png',
            ...sha256File(lightShotPath),
        });

        await page.evaluate(() => {
            document.documentElement.setAttribute('data-theme', 'dark');
        });
        await page.waitForTimeout(200);

        const darkShotPath = resolve(artifactsDir, 's5-ai-admin-primitives-dark.png');
        await page.screenshot({ path: darkShotPath, fullPage: true });
        screenshots.push({
            theme: 'dark',
            path: 'packages/Angular/Explorer/dashboards/src/AI/__tests__/playwright/__artifacts__/s5-ai-admin-primitives-dark.png',
            ...sha256File(darkShotPath),
        });

        await context.close();

        const passed =
            pageErrors.length === 0 &&
            consoleErrors.length === 0 &&
            httpErrors.length === 0;

        const report = {
            schemaVersion: 'sf-browser-smoke/v1',
            pillar: 'browserSmoke',
            passed,
            exitCode: passed ? 0 : 1,
            pageErrors,
            consoleErrors,
            httpErrors,
            diagnostics,
            screenshots,
            durationMs: Date.now() - startMs,
        };

        writeFileSync(resolve(artifactsDir, 's5-audit-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        console.log(JSON.stringify(report, null, 2));
        if (!passed) {
            process.exitCode = 1;
        }
    } catch (err) {
        console.error('S5 Playwright failure diagnostics:', { pageErrors, consoleErrors, httpErrors });
        throw err;
    } finally {
        await browser.close();
        await new Promise((resolveClose) => server.close(() => resolveClose()));
    }
}

run().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
