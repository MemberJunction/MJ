import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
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
@use "tokens";
@use "button";
html, body {
  margin: 0;
  padding: 0;
  background: var(--mj-bg-page, var(--mj-bg-canvas));
  color: var(--mj-text-primary);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
.s5-shell {
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 24px;
  max-width: 1400px;
  margin: 0 auto;
}
.s5-widgets-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}
.s5-section-heading {
  margin: 0 0 12px 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--mj-text-primary);
}
.s5-badge-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
`,
    {
      style: 'expanded',
      loadPaths: [dirname(tokensScss), dirname(buttonScss)],
    },
  ).css;

  const uiTokens = readFileSync(uiTokensCss, 'utf8');
  const uiPrimitives = readFileSync(uiPrimitivesCss, 'utf8');
  return `${uiTokens}\n${uiPrimitives}\n${compiledScss}`;
}

const HARNESS_TS_SOURCE = `
import '@angular/compiler';
import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  importProvidersFrom,
  provideZonelessChangeDetection,
} from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import {
  EntityInfo,
  IMetadataProvider,
  Metadata,
  RunViewParams,
  UserInfo,
} from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { WorkQueueEngineBase } from '@memberjunction/work-queue-base';
import { ActionEngineBase } from '@memberjunction/actions-base';
import { APIKeysEngineBase } from '@memberjunction/api-keys-base';
import { TestEngineBase } from '@memberjunction/testing-engine-base';
import { BaseDashboardPart, DiscoverCompiledWidgets } from '@memberjunction/ng-dashboard-viewer';
import { NavigationService } from '@memberjunction/ng-shared';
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
import { BehaviorSubject, Subject } from 'rxjs';
import {
  ActionsDashboardsModule,
  ActionsSummaryWidgetComponent,
  LoadActionsDashboardsWidgets,
} from '../../../../dist/actions-dashboards.module.js';
import {
  DataExplorerDashboardsModule,
  DataExplorerEntitiesWidgetComponent,
  LoadDataExplorerDashboardsWidgets,
} from '../../../../dist/data-explorer-dashboards.module.js';
import {
  LoadSchedulingDashboardsWidgets,
  SchedulingDashboardsModule,
  SchedulingHealthWidgetComponent,
} from '../../../../dist/scheduling-dashboards.module.js';
import { SchedulingInstrumentationService } from '../../../../dist/Scheduling/services/scheduling-instrumentation.service.js';
import { TestingDashboardsModule } from '../../../../dist/testing-dashboards.module.js';
import { TestingInstrumentationService } from '../../../../dist/Testing/services/testing-instrumentation.service.js';
import { TestingExecutionService, TestingDialogService } from '@memberjunction/ng-testing';
import { WorkQueueDashboardsModule } from '../../../../dist/work-queue-dashboards.module.js';
import { WorkQueueOperatorService } from '../../../../dist/WorkQueue/services/work-queue-operator.service.js';
import { CredentialsDashboardsModule } from '../../../../dist/credentials-dashboards.module.js';
import { APIKeysResourceComponent } from '../../../../dist/APIKeys/api-keys-resource.component.js';
import { CoreDashboardsModule } from '../../../../dist/core-dashboards.module.js';

void APIKeysResourceComponent;
LoadActionsDashboardsWidgets();
LoadDataExplorerDashboardsWidgets();
LoadSchedulingDashboardsWidgets();

const discoveredWidgets = DiscoverCompiledWidgets(BaseDashboardPart).map(w => w.CompiledWidgetClassName);
(window as unknown as { __s5DiscoveredWidgets: string[] }).__s5DiscoveredWidgets = discoveredWidgets;

function createMockMetadataProvider(): IMetadataProvider {
  const user = new UserInfo(undefined, {
    ID: 'U-PLAYWRIGHT-S5',
    Name: 'Morgan Reid',
    FirstName: 'Morgan',
    Email: 'morgan@acme.example',
    UserRoles: [{ RoleID: 'ROLE-OPS', Role: 'Administrator' }],
  });

  const entityNames = [
    'MJ: Actions',
    'MJ: Action Execution Logs',
    'MJ: Action Categories',
    'MJ: Entities',
    'MJ: Scheduled Jobs',
    'MJ: Scheduled Job Runs',
    'MJ: Credentials',
    'MJ: Credential Types',
    'MJ: Credential Categories',
    'MJ: API Keys',
    'MJ: API Scopes',
    'MJ: API Key Scopes',
    'MJ: API Key Usage Logs',
  ];

  const entities = entityNames.map((Name, idx) => {
    const info = new EntityInfo({
      ID: 'ENT-' + idx,
      Name,
      DisplayName: Name.replace('MJ: ', ''),
      SchemaName: Name.startsWith('MJ:') ? '__mj' : 'dbo',
      IncludeInAPI: true,
      BaseTable: 'tbl_' + idx,
      BaseView: 'vw_' + idx,
    });
    (info as unknown as { GetUserPermisions: () => { CanRead: boolean } }).GetUserPermisions = () => ({ CanRead: true });
    return info;
  });

  const runViewFn = async (params: RunViewParams) => {
    const map: Record<string, Record<string, unknown>[]> = {
      'MJ: Actions': [
        { ID: 'A1', Name: 'Dispatch Customer Notification', Status: 'Active', Type: 'Generated', __mj_UpdatedAt: '2026-11-29T10:00:00Z' },
        { ID: 'A2', Name: 'Reconcile Payment Ledger', Status: 'Active', Type: 'Custom', __mj_UpdatedAt: '2026-11-29T09:30:00Z' },
        { ID: 'A3', Name: 'Purge Stale Sessions', Status: 'Pending', Type: 'Custom', __mj_UpdatedAt: '2026-11-29T08:15:00Z' },
      ],
      'MJ: Action Execution Logs': [
        { ID: 'L1', ActionID: 'A1', ResultCode: 'SUCCESS', StartedAt: '2026-11-29T10:05:00Z' },
        { ID: 'L2', ActionID: 'A2', ResultCode: 'SUCCESS', StartedAt: '2026-11-29T09:35:00Z' },
        { ID: 'L3', ActionID: 'A3', ResultCode: 'FAILED', StartedAt: '2026-11-29T08:20:00Z' },
      ],
      'MJ: Entities': entities.map(e => ({
        ID: e.ID,
        Name: e.Name,
        DisplayName: e.DisplayName,
        SchemaName: e.SchemaName,
        IncludeInAPI: true,
      })),
      'MJ: Scheduled Jobs': [
        { ID: 'J1', Name: 'Nightly Billing Sync', Status: 'Active', LockToken: null },
        { ID: 'J2', Name: 'Vector Index Refresh', Status: 'Active', LockToken: 'LOCK-1' },
      ],
      'MJ: Scheduled Job Runs': [
        { ID: 'R1', ScheduledJobID: 'J1', ScheduledJob: 'Nightly Billing Sync', Status: 'Completed', Success: true, StartedAt: '2026-11-29T06:00:00Z' },
        { ID: 'R2', ScheduledJobID: 'J2', ScheduledJob: 'Vector Index Refresh', Status: 'Failed', Success: false, StartedAt: '2026-11-29T07:00:00Z' },
      ],
      'MJ: Credentials': [
        { ID: 'CR1', Name: 'Stripe Production Secret', IsActive: true, CredentialTypeID: 'CT1', CredentialType: 'API Key', CategoryID: 'CC1', Category: 'Payments', ExpiresAt: null },
        { ID: 'CR2', Name: 'SendGrid Relay Token', IsActive: true, CredentialTypeID: 'CT1', CredentialType: 'API Key', CategoryID: 'CC2', Category: 'Messaging', ExpiresAt: new Date(Date.now() + 86400000 * 5).toISOString() },
      ],
      'MJ: Credential Types': [
        { ID: 'CT1', Name: 'API Key', Icon: 'fa-solid fa-key' },
      ],
      'MJ: Credential Categories': [
        { ID: 'CC1', Name: 'Payments' },
        { ID: 'CC2', Name: 'Messaging' },
      ],
    };
    const results = map[params.EntityName ?? ''] ?? [];
    return { Success: true, Results: results, RowCount: results.length, TotalRowCount: results.length };
  };

  const providerPartial: Partial<IMetadataProvider> & {
    RunView: (p: RunViewParams) => Promise<unknown>;
    RunViews: (list: RunViewParams[]) => Promise<unknown[]>;
  } = {
    CurrentUser: user,
    Entities: entities,
    EntityByName: (name: string) => entities.find(e => e.Name === name),
    EntityByID: (id: string) => entities.find(e => e.ID === id),
    RunView: runViewFn,
    RunViews: async (list: RunViewParams[]) => Promise.all(list.map(p => runViewFn(p))),
  };
  return providerPartial as unknown as IMetadataProvider;
}

const mockProvider = createMockMetadataProvider();
Object.defineProperty(Metadata, 'Provider', { configurable: true, get: () => mockProvider });

const uiEngine = UserInfoEngine.Instance;
uiEngine.Config = async () => undefined;
uiEngine.UserCanAccessResource = () => true;
const actionEngine = ActionEngineBase.Instance;
actionEngine.Config = async () => undefined;
const apiKeysEngine = APIKeysEngineBase.Instance;
apiKeysEngine.Config = async () => undefined;
Object.defineProperty(apiKeysEngine, 'Scopes', { configurable: true, get: () => [] });
Object.defineProperty(apiKeysEngine, 'Applications', { configurable: true, get: () => [] });

const testEngine = TestEngineBase.Instance;
testEngine.Config = async () => undefined;

const wqTransport = { ID: 'TR1', Name: 'Azure Service Bus', DriverClass: 'ServiceBusTransport', Status: 'Active' };
const wqTopic = { ID: 'TOP1', Name: 'orders.events', TransportID: 'TR1', IsFifo: true };
const wqSub = {
  ID: 'SUB1',
  Name: 'billing-worker',
  TopicID: 'TOP1',
  PartitionMode: 'Ordered',
  Status: 'Active',
  HostType: 'NodeWorker',
  HandlerKey: 'orders.billing',
};
const wqEngine = WorkQueueEngineBase.Instance;
wqEngine.Config = async () => undefined;
Object.defineProperty(wqEngine, 'Subscriptions', { configurable: true, get: () => [wqSub] });
Object.defineProperty(wqEngine, 'Transports', { configurable: true, get: () => [wqTransport] });
wqEngine.TopicOf = () => wqTopic;
wqEngine.TransportOf = () => wqTransport;

function createMockWorkQueueOperatorService() {
  return {
    GetStats: async () => ({
      subscriptions: [
        {
          SubscriptionName: 'billing-worker',
          Pending: 8,
          InFlight: 2,
          DeadLettered: 0,
          BlockedKeys: 0,
          OldestPendingAgeSeconds: 18,
          CompletedLastHour: 94,
          AsOf: '2026-11-29T12:00:00Z',
        },
      ],
      failures: [],
    }),
    ListDeadLetters: async () => ({ supported: true, items: [] }),
    ListPartitions: async () => ({ supported: true, items: [] }),
  };
}

function createMockNavigationService(): NavigationService {
  return {
    QueryParamChanged$: new Subject<never>(),
    ObserveTabQueryParams: () => new BehaviorSubject<Record<string, string>>({}).asObservable(),
    UpdateTabQueryParams: () => true,
    OpenEntityRecord: () => 'rec-tab',
    OpenDashboard: () => 'dash-tab',
    SwitchToApp: async () => undefined,
    SetAgentContext: () => undefined,
    SetAgentClientTools: () => undefined,
  } as unknown as NavigationService;
}

function createMockSchedulingService() {
  return {
    kpis$: new BehaviorSubject({
      totalActiveJobs: 12,
      jobsDueInNextHour: 3,
      recentExecutions24h: 48,
      successRate24h: 0.96,
      currentlyRunning: 1,
      lockedJobs: 1,
      totalCost24h: 0,
      failureRate7d: 0.04,
      totalFailures7d: 2,
    }).asObservable(),
    liveExecutions$: new BehaviorSubject([]).asObservable(),
    upcomingExecutions$: new BehaviorSubject([
      {
        jobId: 'J1',
        jobName: 'Nightly Billing Sync',
        jobType: 'Action',
        nextRunAt: new Date(Date.now() + 900000),
        cronExpression: '0 * * * *',
        timezone: 'UTC',
      },
    ]).asObservable(),
    lockInfo$: new BehaviorSubject([
      {
        jobId: 'J2',
        jobName: 'Vector Index Refresh',
        lockToken: 'LOCK-1',
        lockedAt: new Date(),
        lockedBy: 'worker-01',
      },
    ]).asObservable(),
    alerts$: new BehaviorSubject([
      {
        id: 'AL1',
        severity: 'warning',
        title: '1 Job Lock Active',
        message: 'Vector Index Refresh holds an active execution lock.',
        jobId: 'J2',
        jobName: 'Vector Index Refresh',
      },
    ]).asObservable(),
    refresh: () => undefined,
    releaseLock: async () => true,
  };
}

function createMockTestingInstrumentationService() {
  return {
    isLoading$: new BehaviorSubject(false).asObservable(),
    kpis$: new BehaviorSubject({
      TotalTestsActive: 42,
      PassRateThisMonth: 94.5,
      TotalCostThisMonth: 18.4,
      AverageDuration: 3200,
      TestsPendingReview: 3,
      TotalTestRuns: 184,
      FailedTests: 4,
      SkippedTests: 2,
      PassRateTrend: 2.5,
    }).asObservable(),
    testRuns$: new BehaviorSubject([
      {
        id: 'TR-1',
        testId: 'T-1',
        testName: 'Invoice Total Calculation',
        suiteName: 'Finance Suite',
        testType: 'Unit',
        status: 'Passed',
        score: 0.98,
        duration: 1450,
        cost: 0.12,
        runDateTime: new Date(),
        targetType: 'Action',
        targetLogID: 'TL-1',
      },
    ]).asObservable(),
    suiteHierarchy$: new BehaviorSubject([
      {
        id: 'S-1',
        name: 'Finance Suite',
        parentID: null,
        level: 0,
        children: [],
        testCount: 14,
        passRate: 96,
        totalCost: 8.2,
        averageScore: 0.96,
      },
    ]).asObservable(),
    refresh: () => undefined,
  };
}

@Component({
  standalone: true,
  selector: 'mj-s5-playwright-harness',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    MJSurfaceComponent,
    MJCardComponent,
    MJStatTileComponent,
    MJBadgeComponent,
    MJRowComponent,
    MJRowLeadingDirective,
    MJRowContentDirective,
    MJRowTrailingDirective,
    ActionsDashboardsModule,
    ActionsSummaryWidgetComponent,
    DataExplorerDashboardsModule,
    DataExplorerEntitiesWidgetComponent,
    SchedulingDashboardsModule,
    SchedulingHealthWidgetComponent,
    WorkQueueDashboardsModule,
    TestingDashboardsModule,
    CoreDashboardsModule,
    CredentialsDashboardsModule,
  ],
  template: \`
    <main class="s5-shell" aria-label="Core Ops UI Primitives & Widgets Verification Harness">
      <section aria-label="Standalone Compiled BaseDashboardPart Widgets">
        <h2 class="s5-section-heading">Core Ops Compiled Widgets (Actions, DataExplorer, Scheduling)</h2>
        <div class="s5-widgets-grid">
          <mj-actions-summary-widget [Provider]="Provider"></mj-actions-summary-widget>
          <mj-data-explorer-entities-widget [Provider]="Provider"></mj-data-explorer-entities-widget>
          <mj-scheduling-health-widget [Provider]="Provider"></mj-scheduling-health-widget>
        </div>
      </section>

      <section aria-label="Work Queue Dashboard Surface">
        <h2 class="s5-section-heading">Work Queue Dashboard</h2>
        <mj-work-queue-dashboard></mj-work-queue-dashboard>
      </section>

      <section aria-label="Scheduling Overview Resource Surface">
        <h2 class="s5-section-heading">Scheduling Overview</h2>
        <mj-scheduling-dashboard-resource></mj-scheduling-dashboard-resource>
      </section>

      <section aria-label="Testing Dashboard Resource Surface">
        <h2 class="s5-section-heading">Testing Overview</h2>
        <mj-testing-dashboard-tab-resource></mj-testing-dashboard-tab-resource>
      </section>

      <section aria-label="Credentials Overview Surface">
        <h2 class="s5-section-heading">Credentials Overview</h2>
        <mj-credentials-overview-resource [Provider]="Provider"></mj-credentials-overview-resource>
      </section>

      <section aria-label="APIKeys Resource Surface">
        <h2 class="s5-section-heading">API Keys Overview</h2>
        <mj-api-keys-resource></mj-api-keys-resource>
      </section>
    </main>
  \`,
})
class CoreOpsPlaywrightHarnessComponent {
  public readonly Provider = mockProvider;
}

void bootstrapApplication(CoreOpsPlaywrightHarnessComponent, {
  providers: [
    provideZonelessChangeDetection(),
    importProvidersFrom(CommonModule),
    { provide: NavigationService, useValue: createMockNavigationService() },
    { provide: SchedulingInstrumentationService, useValue: createMockSchedulingService() },
    { provide: TestingInstrumentationService, useValue: createMockTestingInstrumentationService() },
    { provide: TestingExecutionService, useValue: { ActiveRuns$: new BehaviorSubject([]).asObservable(), RunTest: async () => undefined } },
    {
      provide: TestingDialogService,
      useValue: {
        IsPanelOpen: false,
        PanelOptions: null,
        PanelStateChanged$: new Subject().asObservable(),
        OpenNewRunDialog: () => undefined,
        ClosePanel: () => undefined,
      },
    },
    { provide: WorkQueueOperatorService, useValue: createMockWorkQueueOperatorService() },
  ],
}).then(() => {
  setTimeout(() => {
    document.body.setAttribute('data-s5-harness-ready', 'true');
  }, 400);
}).catch((err: unknown) => {
  console.error('S5 harness bootstrap failed', err);
});
`;

async function bundleHarnessJs() {
  const esbuild = resolveEsbuildModule();
  const outfile = resolve(here, 'dist', 's5-harness.bundle.js');
  mkdirSync(dirname(outfile), { recursive: true });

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
  });
  return outfile;
}

async function startHarnessServer(bundlePath, harnessCss) {
  const fontawesomeDir = resolve(pkgRoot, 'node_modules', '@fortawesome', 'fontawesome-free');
  const bundleJs = readFileSync(bundlePath, 'utf8');
  const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>MJExplorer — S5 Core Ops UI Primitives &amp; Widgets</title>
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
        const type = target.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/octet-stream';
        res.writeHead(200, { 'content-type': type });
        res.end(readFileSync(target));
        return;
      }
    }
    res.writeHead(204);
    res.end();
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
    try {
      await page.waitForSelector('body[data-s5-harness-ready="true"]', { timeout: 20000 });
      await page.waitForSelector('mj-actions-summary-widget mj-stat-tile', { timeout: 15000 });
      await page.waitForSelector('mj-data-explorer-entities-widget mj-stat-tile', { timeout: 15000 });
      await page.waitForSelector('mj-scheduling-health-widget mj-stat-tile', { timeout: 15000 });
      await page.waitForSelector('mj-work-queue-dashboard mj-stat-tile', { timeout: 15000 });
      await page.waitForSelector('mj-scheduling-dashboard-resource mj-stat-tile', { timeout: 15000 });
      await page.waitForSelector('mj-credentials-overview-resource mj-stat-tile', { timeout: 15000 });
      await page.waitForSelector('mj-api-keys-resource mj-stat-tile', { timeout: 15000 });
    } catch (waitErr) {
      const domSnippet = await page.evaluate(() => ({
        bodyAttr: document.body.getAttribute('data-s5-harness-ready'),
        wqHtml: document.querySelector('mj-work-queue-overview')?.innerHTML?.slice(0, 400) ?? null,
        credHtml: document.querySelector('mj-credentials-overview-resource')?.innerHTML?.slice(0, 400) ?? null,
        testHtml: document.querySelector('app-testing-dashboard-tab')?.innerHTML?.slice(0, 400) ?? null,
      }));
      console.error('Wait failed:', { pageErrors, consoleErrors, httpErrors, domSnippet });
      throw waitErr;
    }

    const diagnostics = await page.evaluate(() => {
      const discovered = window.__s5DiscoveredWidgets ?? [];
      return {
        discoveredWidgets: discovered,
        surfaces: document.querySelectorAll('mj-surface').length,
        cards: document.querySelectorAll('mj-card').length,
        statTiles: document.querySelectorAll('mj-stat-tile').length,
        badges: document.querySelectorAll('mj-badge').length,
        rows: document.querySelectorAll('mj-row').length,
        brokenImages: Array.from(document.querySelectorAll('img')).filter(img => !img.complete || img.naturalWidth === 0).length,
      };
    });

    if (
      diagnostics.surfaces < 5 ||
      diagnostics.statTiles < 8 ||
      diagnostics.cards < 4 ||
      diagnostics.badges < 6 ||
      diagnostics.rows < 4
    ) {
      throw new Error(`Insufficient Core Ops UI primitives rendered: ${JSON.stringify(diagnostics)}`);
    }

    const lightShot = resolve(artifactsDir, 's5-core-ops-light.png');
    await page.screenshot({ path: lightShot, fullPage: true });
    screenshots.push({
      theme: 'light',
      path: 'packages/Angular/Explorer/dashboards/src/Actions/__tests__/playwright/__artifacts__/s5-core-ops-light.png',
      ...sha256File(lightShot),
    });

    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'dark');
    });
    await page.waitForTimeout(200);

    const darkShot = resolve(artifactsDir, 's5-core-ops-dark.png');
    await page.screenshot({ path: darkShot, fullPage: true });
    screenshots.push({
      theme: 'dark',
      path: 'packages/Angular/Explorer/dashboards/src/Actions/__tests__/playwright/__artifacts__/s5-core-ops-dark.png',
      ...sha256File(darkShot),
    });

    await context.close();

    const passed =
      pageErrors.length === 0 &&
      consoleErrors.length === 0 &&
      httpErrors.length === 0 &&
      diagnostics.brokenImages === 0;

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
  } finally {
    await browser.close();
    await new Promise((resolveClose) => server.close(() => resolveClose()));
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
