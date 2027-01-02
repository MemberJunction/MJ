/**
 * Real-browser integration tests for `Target: 'legacy' | 'displays'` in `@memberjunction/react-test-harness`.
 *
 * Skipped by default because they launch Playwright Chromium. Run with:
 *   RUN_BROWSER_INTEGRATION=1 npx vitest run src/__tests__/target-modes/target-modes.integration.test.ts
 *
 * Does NOT require a database: uses injected mock `utilities` and `componentLibraries: []`.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { UserInfo } from '@memberjunction/core';
import {
  SimpleEntityFieldInfo,
  SimpleEntityInfo,
  SimpleQueryFieldInfo,
  type ComponentSpec,
  type ComponentUtilities,
  type SimpleExecuteQueryParams,
  type SimpleExecuteViewParams,
  type SimpleRunQueryParams,
  type SimpleRunViewParams,
} from '@memberjunction/interactive-component-types';
import { BrowserManager } from '../../lib/browser-context';
import { ReactTestHarness } from '../../lib/test-harness';

const RUN = !!process.env.RUN_BROWSER_INTEGRATION;
const TEST_USER = new UserInfo(undefined, { ID: '00000000-0000-0000-0000-000000000001', Name: 'Test User' });

const MOCK_DEAL_ROWS = [
  {
    ID: '11111111-1111-1111-1111-111111111111',
    Name: 'Acme Enterprise Expansion',
    Stage: 'Proposal',
    Amount: 125000,
    CreatedAt: '2026-03-15T10:30:00.000Z',
    StartDate: '2026-03-01T00:00:00.000Z',
    EndDate: '2026-03-20T00:00:00.000Z',
    Latitude: 37.7749,
    Longitude: -122.4194,
    Tags: 'enterprise,cloud,priority',
    Score: 88,
    ParentID: null,
  },
  {
    ID: '22222222-2222-2222-2222-222222222222',
    Name: 'Globex Renewal',
    Stage: 'Closed Won',
    Amount: 78000,
    CreatedAt: '2026-03-18T14:00:00.000Z',
    StartDate: '2026-03-05T00:00:00.000Z',
    EndDate: '2026-03-25T00:00:00.000Z',
    Latitude: 40.7128,
    Longitude: -74.006,
    Tags: 'renewal,cloud',
    Score: 94,
    ParentID: '11111111-1111-1111-1111-111111111111',
  },
];

const MOCK_QUERY_ROWS = [
  { Stage: 'Proposal', DealCount: 4, TotalAmount: 310000 },
  { Stage: 'Closed Won', DealCount: 7, TotalAmount: 540000 },
];

const DEALS_ENTITY_INFO = new SimpleEntityInfo({
  Name: 'Deals',
  Fields: [
    new SimpleEntityFieldInfo({ Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true }),
    new SimpleEntityFieldInfo({ Name: 'Name', Type: 'nvarchar', AllowsNull: false, IsNameField: true }),
    new SimpleEntityFieldInfo({ Name: 'Stage', Type: 'nvarchar', AllowsNull: false }),
    new SimpleEntityFieldInfo({ Name: 'Amount', Type: 'decimal(18,2)', AllowsNull: true }),
    new SimpleEntityFieldInfo({ Name: 'CreatedAt', Type: 'datetime2', AllowsNull: false }),
    new SimpleEntityFieldInfo({ Name: 'StartDate', Type: 'datetime2', AllowsNull: false }),
    new SimpleEntityFieldInfo({ Name: 'EndDate', Type: 'datetime2', AllowsNull: false }),
    new SimpleEntityFieldInfo({ Name: 'Latitude', Type: 'float', AllowsNull: true }),
    new SimpleEntityFieldInfo({ Name: 'Longitude', Type: 'float', AllowsNull: true }),
    new SimpleEntityFieldInfo({ Name: 'Tags', Type: 'nvarchar', AllowsNull: true }),
    new SimpleEntityFieldInfo({ Name: 'Score', Type: 'int', AllowsNull: true }),
    new SimpleEntityFieldInfo({ Name: 'ParentID', Type: 'uniqueidentifier', AllowsNull: true }),
  ],
});

function createMockUtilities(): ComponentUtilities {
  const rv = {
    RunView: async (params: SimpleRunViewParams) => ({
      Success: true,
      Results: MOCK_DEAL_ROWS.map((row) => ({ ...row })),
      TotalRowCount: MOCK_DEAL_ROWS.length,
      RowCount: MOCK_DEAL_ROWS.length,
      StartRow: params.StartRow ?? 0,
      ExecutionTime: 4,
      ErrorMessage: '',
    }),
    RunViews: async (paramsArray: SimpleRunViewParams[]) =>
      Promise.all(paramsArray.map((p) => rv.RunView(p))),
  };

  const rq = {
    RunQuery: async (_params: SimpleRunQueryParams) => ({
      Success: true,
      Results: MOCK_QUERY_ROWS.map((row) => ({ ...row })),
      TotalRowCount: MOCK_QUERY_ROWS.length,
      RowCount: MOCK_QUERY_ROWS.length,
      ExecutionTime: 3,
      ErrorMessage: '',
    }),
  };

  const views = {
    SearchViews: async () => ({
      Success: true,
      Views: [
        {
          ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
          Name: 'Active Deals',
          EntityID: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',
          Entity: 'Deals',
          Description: 'Active deals pipeline',
          IsShared: true,
          IsDefault: true,
          WhereClause: "Stage <> 'Lost'",
        },
      ],
    }),
    GetView: async () => ({
      Success: true,
      View: {
        ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        Name: 'Active Deals',
        EntityID: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',
        Entity: 'Deals',
        Description: 'Active deals pipeline',
        IsShared: true,
        IsDefault: true,
        WhereClause: "Stage <> 'Lost'",
      },
    }),
    ExecuteView: async (params: SimpleExecuteViewParams) => ({
      Success: true,
      View: {
        ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        Name: params.viewName || 'Active Deals',
        EntityID: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',
        Entity: params.entityName || 'Deals',
      },
      RunViewResult: {
        Success: true,
        Results: MOCK_DEAL_ROWS.map((row) => ({ ...row })),
        TotalRowCount: MOCK_DEAL_ROWS.length,
        RowCount: MOCK_DEAL_ROWS.length,
        StartRow: 0,
        ExecutionTime: 4,
        ErrorMessage: '',
      },
      TotalRowCount: MOCK_DEAL_ROWS.length,
      RowCount: MOCK_DEAL_ROWS.length,
      EffectiveFilter: "Stage <> 'Lost'",
      FilterPills: [],
    }),
  };

  const queries = {
    SearchQueries: async () => ({
      Success: true,
      Queries: [
        {
          ID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
          Name: 'Pipeline Summary',
          CategoryPath: 'Sales',
          Description: 'Deals grouped by stage',
          Parameters: [],
          Fields: [
            { Name: 'Stage', SQLBaseType: 'nvarchar' },
            { Name: 'DealCount', SQLBaseType: 'int' },
            { Name: 'TotalAmount', SQLBaseType: 'decimal' },
          ],
        },
      ],
    }),
    GetQuery: async () => ({
      Success: true,
      Query: {
        ID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        Name: 'Pipeline Summary',
        CategoryPath: 'Sales',
        Description: 'Deals grouped by stage',
        Parameters: [],
        Fields: [
          { Name: 'Stage', SQLBaseType: 'nvarchar' },
          { Name: 'DealCount', SQLBaseType: 'int' },
          { Name: 'TotalAmount', SQLBaseType: 'decimal' },
        ],
      },
    }),
    ExecuteQuery: async (params: SimpleExecuteQueryParams) => ({
      Success: true,
      Query: {
        ID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        Name: params.queryName || 'Pipeline Summary',
        CategoryPath: params.categoryPath || 'Sales',
      },
      RunQueryResult: {
        Success: true,
        Results: MOCK_QUERY_ROWS.map((row) => ({ ...row })),
        TotalRowCount: MOCK_QUERY_ROWS.length,
        RowCount: MOCK_QUERY_ROWS.length,
        ExecutionTime: 3,
        ErrorMessage: '',
      },
      TotalRowCount: MOCK_QUERY_ROWS.length,
      RowCount: MOCK_QUERY_ROWS.length,
    }),
  };

  return {
    md: { Entities: [DEALS_ENTITY_INFO] },
    rv,
    rq,
    views,
    queries,
    ai: {
      ExecutePrompt: async () => ({ success: true, result: 'OK' }),
      EmbedText: async () => ({ result: [0.1, 0.2], modelName: 'mock', vectorDimensions: 2 }),
    },
  } as unknown as ComponentUtilities;
}

function makeSpec(overrides: Partial<ComponentSpec> & { name: string; code: string }): ComponentSpec {
  return {
    title: overrides.name,
    description: `${overrides.name} integration spec`,
    type: 'dashboard',
    location: 'embedded',
    functionalRequirements: 'Integration test component',
    technicalDesign: 'Integration test component',
    exampleUsage: `<${overrides.name} />`,
    dependencies: [],
    dataRequirements: {
      mode: 'hybrid',
      entities: [
        {
          name: 'Deals',
          displayFields: [
            'ID', 'Name', 'Stage', 'Amount', 'CreatedAt', 'StartDate', 'EndDate',
            'Latitude', 'Longitude', 'Tags', 'Score', 'ParentID',
          ],
          fieldMetadata: DEALS_ENTITY_INFO.Fields,
          permissionLevelNeeded: ['read'],
        },
      ],
      views: [{ entityName: 'Deals', viewName: 'Active Deals' }],
      queries: [
        {
          name: 'Pipeline Summary',
          categoryPath: 'Sales',
          entityNames: ['Deals'],
          fields: [
            new SimpleQueryFieldInfo({ Name: 'Stage', Type: 'nvarchar', AllowsNull: false }),
            new SimpleQueryFieldInfo({ Name: 'DealCount', Type: 'int', AllowsNull: false }),
            new SimpleQueryFieldInfo({ Name: 'TotalAmount', Type: 'decimal(18,2)', AllowsNull: false }),
          ],
          parameters: [],
        },
      ],
    },
    ...overrides,
  };
}

describe.skipIf(!RUN)('MJ#8313 — Target modes end-to-end in Playwright Chromium', () => {
  let localServer: Server;
  let localPort: number;
  const receivedRequests: string[] = [];

  beforeAll(async () => {
    localServer = createServer((req, res) => {
      receivedRequests.push(req.url || '/');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Private-Network': 'true',
          'Access-Control-Allow-Methods': 'GET, OPTIONS',
        });
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true',
      });
      res.end(JSON.stringify({ ok: true, source: 'legacy-unrestricted-test' }));
    });
    await new Promise<void>((resolve) => localServer.listen(0, '127.0.0.1', resolve));
    localPort = (localServer.address() as AddressInfo).port;
  });

  afterAll(async () => {
    localServer?.closeAllConnections();
    await new Promise<void>((resolve) => localServer.close(() => resolve()));
  });

  describe("Target: 'legacy' (MJ 6.2 parity)", () => {
    let harness: ReactTestHarness;

    beforeAll(async () => {
      harness = new ReactTestHarness({
        Target: 'legacy',
        headless: true,
        screenshotOnError: false,
        componentLibraries: [],
      });
      await harness.Initialize();
    }, 60000);

    afterAll(async () => {
      await harness?.Close();
    });

    it('renders a 6.2-era JSX corpus with React 18, exact 6.2 props/utilities, raw ISO string dates, and unrestricted network', async () => {
      const utilities = createMockUtilities();

      // Corpus 1: Standard 6.2 RunView component verifying exact contract surface + raw string date slicing
      const legacyContractSpec = makeSpec({
        name: 'LegacyContractCheck',
        code: `
          function LegacyContractCheck(allProps) {
            const { utilities } = allProps;
            const [rows, setRows] = useState([]);

            useEffect(() => {
              const load = async () => {
                const res = await utilities.rv.RunView({
                  EntityName: 'Deals',
                  Fields: ['ID', 'Name', 'CreatedAt'],
                });
                if (res && res.Success) {
                  setRows(res.Results || []);
                }
              };
              load();
            }, []);

            const propKeys = Object.keys(allProps).sort().join(',');
            const utilKeys = Object.keys(utilities || {}).sort().join(',');
            const callbackKeys = Object.keys(allProps.callbacks || {}).sort().join(',');
            const firstDateType = rows[0] ? typeof rows[0].CreatedAt : 'none';
            const firstDateSlice = rows[0] && typeof rows[0].CreatedAt === 'string'
              ? rows[0].CreatedAt.slice(0, 10)
              : 'not-a-string';

            return (
              <div data-testid="legacy-root">
                <span data-testid="react-version">{React.version}</span>
                <span data-testid="prop-keys">{propKeys}</span>
                <span data-testid="util-keys">{utilKeys}</span>
                <span data-testid="callback-keys">{callbackKeys}</span>
                <span data-testid="date-type">{firstDateType}</span>
                <span data-testid="date-slice">{firstDateSlice}</span>
                <span data-testid="row-count">{rows.length}</span>
              </div>
            );
          }
        `,
      });

      const result = await harness.TestComponent({
        componentSpec: legacyContractSpec,
        contextUser: TEST_USER,
        utilities,
      });

      expect(result.errors.filter((e) => e.severity === 'critical' || e.severity === 'high'), JSON.stringify(result.errors, null, 2)).toEqual([]);
      expect(result.success).toBe(true);
      expect(result.accessibilityAudit).toBeUndefined();
      // React 18.2
      expect(result.html).toContain('data-testid="react-version">18.');
      // Exact 6.2 root props (no primitives, no displays)
      expect(result.html).toContain(
        'data-testid="prop-keys">callbacks,components,onSaveUserSettings,savedUserSettings,styles,utilities<',
      );
      // Exact 6.2 utilities (no views, no queries)
      expect(result.html).toContain('data-testid="util-keys">ai,md,rq,rv<');
      // Exact 6.2 callbacks (no OpenUserView)
      expect(result.html).toContain(
        'data-testid="callback-keys">CreateSimpleNotification,OpenEntityRecord,RegisterMethod<',
      );
      // Raw ISO string dates preserved (NOT converted to Date objects)
      expect(result.html).toContain('data-testid="date-type">string<');
      expect(result.html).toContain('data-testid="date-slice">2026-03-15<');
      expect(result.html).toContain('data-testid="row-count">2<');

      // Verify Target: 'legacy' defaults networkAccess to 'unrestricted' (while Target: 'displays' defaults to 'allowlist')
      receivedRequests.length = 0;
      const legacyBrowser = new BrowserManager({ Target: 'legacy', headless: true });
      await legacyBrowser.Initialize();
      try {
        const page = await legacyBrowser.GetPage();
        await page.goto(`http://127.0.0.1:${localPort}/`);
        const status = await page.evaluate(async (url) => (await fetch(url)).status, `http://localhost:${localPort}/legacy-ping`);
        expect(status).toBe(200);
        expect(receivedRequests).toContain('/legacy-ping');
        expect(legacyBrowser.GetBlockedRequests(page)).toEqual([]);
      } finally {
        await legacyBrowser.Close();
      }

      const displaysBrowser = new BrowserManager({ Target: 'displays', headless: true, allowedNetworkHosts: ['127.0.0.1'] });
      await displaysBrowser.Initialize();
      try {
        const page = await displaysBrowser.GetPage();
        await page.goto(`http://127.0.0.1:${localPort}/`);
        const blocked = await page.evaluate(async (url) => {
          try {
            await fetch(url);
            return false;
          } catch {
            return true;
          }
        }, `http://localhost:${localPort}/displays-blocked`);
        expect(blocked).toBe(true);
        expect(receivedRequests).not.toContain('/displays-blocked');
        expect(displaysBrowser.GetBlockedRequests(page)).toContain(`http://localhost:${localPort}/displays-blocked`);
      } finally {
        await displaysBrowser.Close();
      }

      // Corpus 2: 6.2 RunQuery + savedUserSettings + child component dependency
      const childSpec = makeSpec({
        name: 'StagePill',
        code: `
          function StagePill({ label, amount }) {
            return <span data-testid="stage-pill">{label}: {amount}</span>;
          }
        `,
        properties: [
          { name: 'label', type: 'string', required: true, description: 'Stage name' },
          { name: 'amount', type: 'number', required: true, description: 'Total amount' },
        ],
        dataRequirements: undefined,
      });
      const legacyQuerySpec = makeSpec({
        name: 'LegacyQueryBoard',
        dependencies: [childSpec],
        code: `
          function LegacyQueryBoard({ utilities, styles, components, savedUserSettings, onSaveUserSettings }) {
            const [items, setItems] = useState([]);
            const { StagePill } = components;

            useEffect(() => {
              const load = async () => {
                const res = await utilities.rq.RunQuery({
                  QueryName: 'Pipeline Summary',
                  CategoryPath: 'Sales',
                });
                if (res && res.Success) {
                  setItems(res.Results || []);
                  onSaveUserSettings({ lastStage: res.Results?.[0]?.Stage || '' });
                }
              };
              load();
            }, []);

            return (
              <div data-testid="legacy-query-board">
                <span data-testid="initial-setting">{savedUserSettings?.filter || 'all'}</span>
                {items.map((item) => (
                  <StagePill
                    key={item.Stage}
                    label={item.Stage}
                    amount={item.TotalAmount}
                    styles={styles}
                    utilities={utilities}
                    components={components}
                  />
                ))}
              </div>
            );
          }
        `,
      });

      const queryResult = await harness.TestComponent({
        componentSpec: legacyQuerySpec,
        contextUser: TEST_USER,
        utilities,
        savedUserSettings: { filter: 'active' },
      });
      expect(queryResult.errors.filter((e) => e.severity === 'critical' || e.severity === 'high'), JSON.stringify(queryResult.errors, null, 2)).toEqual([]);
      expect(queryResult.success).toBe(true);
      expect(queryResult.html).toContain('Proposal: 310000');
      expect(queryResult.html).toContain('Closed Won: 540000');
      expect(queryResult.html).toContain('data-testid="initial-setting">active<');

      // Corpus 3: Failing 6.2 component (runtime throw) fails cleanly
      const brokenLegacySpec = makeSpec({
        name: 'LegacyCrash',
        code: `
          function LegacyCrash() {
            throw new Error('Legacy boom');
          }
        `,
        dataRequirements: undefined,
      });
      const crashResult = await harness.TestComponent({
        componentSpec: brokenLegacySpec,
        contextUser: TEST_USER,
        utilities,
      });
      expect(crashResult.success).toBe(false);
      expect(crashResult.errors.some((e) => e.message.includes('Legacy boom'))).toBe(true);
    }, 120000);
  });

  describe("Target: 'displays' (MJ 6.3+ contract: React 19, all 7 primitive families, all 18 displays, zero CDN requests)", () => {
    let harness: ReactTestHarness;

    beforeAll(async () => {
      harness = new ReactTestHarness({
        Target: 'displays',
        headless: true,
        screenshotOnError: false,
        componentLibraries: [],
      });
      await harness.Initialize();
    }, 60000);

    afterAll(async () => {
      await harness?.Close();
    });

    it('renders React 19, utilities.views/queries, shaped Date rows, and all 7 primitive families (17 exports) with zero blocked network requests', async () => {
      const utilities = createMockUtilities();

      const primitivesSpec = makeSpec({
        name: 'AllPrimitivesShowcase',
        language: 'tsx',
        erasableSyntaxOnly: true,
        code: `
          function AllPrimitivesShowcase({ utilities, primitives, callbacks }: AllPrimitivesShowcaseProps) {
            const {
              Surface, SurfaceHeader, SurfaceBody, SurfaceFooter,
              Row, RowLeading, RowContent, RowTrailing,
              RovingGroup, Badge, Metric, Card, CardHeader, CardBody, CardFooter, StatTile, Icon,
            } = primitives;

            const [deals, setDeals] = React.useState<EntityRow_Deals[]>([]);
            const [viewCount, setViewCount] = React.useState<number>(0);
            const [queryCount, setQueryCount] = React.useState<number>(0);

            React.useEffect(() => {
              const load = async () => {
                const rv = await utilities.rv.RunView({ EntityName: 'Deals' });
                if (rv.Success) {
                  setDeals(rv.Results);
                }
                if (utilities.views) {
                  const ev = await utilities.views.ExecuteView({ entityName: 'Deals', viewName: 'Active Deals' });
                  if (ev.RunViewResult.Success) {
                    setViewCount(ev.TotalRowCount);
                  }
                }
                if (utilities.queries) {
                  const eq = await utilities.queries.ExecuteQuery({ queryName: 'Pipeline Summary', categoryPath: 'Sales' });
                  if (eq.RunQueryResult.Success) {
                    setQueryCount(eq.TotalRowCount);
                  }
                }
              };
              void load();
            }, []);

            const isDateShaped = deals[0]?.CreatedAt instanceof Date ? 'yes' : 'no';
            const hasOpenUserView = typeof callbacks.OpenUserView === 'function' ? 'yes' : 'no';

            return (
              <div data-testid="displays-primitives-root">
                <span data-testid="react-version">{React.version}</span>
                <span data-testid="date-shaped">{isDateShaped}</span>
                <span data-testid="view-count">{viewCount}</span>
                <span data-testid="query-count">{queryCount}</span>
                <span data-testid="has-open-user-view">{hasOpenUserView}</span>

                <Surface data-testid="prim-surface">
                  <SurfaceHeader>Pipeline Surface Header</SurfaceHeader>
                  <SurfaceBody>
                    <Metric Label="Pipeline" Value="$203k" data-testid="prim-metric" />
                    <StatTile Label="Active Deals" Value={deals.length} BadgeText="+12%" data-testid="prim-stat-tile" />
                    <Badge Tone="positive" data-testid="prim-badge">On Track</Badge>
                    <Icon Name="fa-solid fa-chart-line" data-testid="prim-icon" />
                    <RovingGroup role="listbox" aria-label="Deals list">
                      {deals.map((d) => (
                        <Row key={d.ID} data-testid={'prim-row-' + d.ID}>
                          <RowLeading><Badge>{d.Stage}</Badge></RowLeading>
                          <RowContent>{d.Name}</RowContent>
                          <RowTrailing>{String(d.Amount ?? 0)}</RowTrailing>
                        </Row>
                      ))}
                    </RovingGroup>
                    <Card data-testid="prim-card">
                      <CardHeader>Card Header</CardHeader>
                      <CardBody>Card Body Content</CardBody>
                      <CardFooter>Card Footer</CardFooter>
                    </Card>
                  </SurfaceBody>
                  <SurfaceFooter>Pipeline Surface Footer</SurfaceFooter>
                </Surface>
              </div>
            );
          }
        `,
      });

      const result = await harness.TestComponent({
        componentSpec: primitivesSpec,
        contextUser: TEST_USER,
        utilities,
      });

      expect(result.errors.filter((e) => e.severity === 'critical' || e.severity === 'high'), JSON.stringify(result.errors, null, 2)).toEqual([]);
      expect(result.success).toBe(true);
      // Zero network requests blocked — React 19, primitives, Babel, and MJReactRuntime all load locally
      expect(result.blockedNetworkRequests ?? []).toEqual([]);
      expect(result.html).toContain('data-testid="react-version">19.');
      expect(result.html).toContain('data-testid="date-shaped">yes<');
      expect(result.html).toContain('data-testid="view-count">2<');
      expect(result.html).toContain('data-testid="query-count">2<');
      expect(result.html).toContain('data-testid="has-open-user-view">yes<');
      expect(result.html).toContain('Pipeline Surface Header');
      expect(result.html).toContain('Pipeline Surface Footer');
      expect(result.html).toContain('Acme Enterprise Expansion');
      expect(result.html).toContain('Card Header');
      expect(result.html).toContain('Card Body Content');
      expect(result.html).toContain('Card Footer');
      expect(result.html).toContain('On Track');
    }, 120000);

    it('renders all 18 display components with data and zero critical/high errors', async () => {
      const utilities = createMockUtilities();

      const allDisplaysSpec = makeSpec({
        name: 'All18DisplaysShowcase',
        language: 'tsx',
        erasableSyntaxOnly: true,
        code: `
          function All18DisplaysShowcase({ utilities, displays, callbacks }: All18DisplaysShowcaseProps) {
            const {
              DataGrid,
              CardGallery,
              KanbanBoard,
              ChartDisplay,
              PivotTable,
              TimelineFeed,
              GanttChart,
              CalendarDisplay,
              MapDisplay,
              ClusterScatter,
              WordCloud,
              GraphDisplay,
              HierarchyTree,
              TreeView,
              RecordCard,
              DataViewer,
              UserViewViewer,
              QueryViewer,
            } = displays;

            const records: MJDisplayRecord[] = [
              {
                ID: 'd1',
                Name: 'Acme Enterprise Expansion',
                Stage: 'Proposal',
                Amount: 125000,
                CreatedAt: '2026-03-15T10:30:00.000Z',
                StartDate: '2026-03-01T00:00:00.000Z',
                EndDate: '2026-03-20T00:00:00.000Z',
                Latitude: 37.7749,
                Longitude: -122.4194,
                Tags: 'enterprise,cloud,priority',
                Score: 88,
                Cluster: 1,
                ParentID: null,
              },
              {
                ID: 'd2',
                Name: 'Globex Renewal',
                Stage: 'Closed Won',
                Amount: 78000,
                CreatedAt: '2026-03-18T14:00:00.000Z',
                StartDate: '2026-03-05T00:00:00.000Z',
                EndDate: '2026-03-25T00:00:00.000Z',
                Latitude: 40.7128,
                Longitude: -74.006,
                Tags: 'renewal,cloud',
                Score: 94,
                Cluster: 2,
                ParentID: 'd1',
              },
            ];

            const graphNodes: MJGraphNodeInput[] = [
              { ID: 'n1', Label: 'Acme', Category: 'Account' },
              { ID: 'n2', Label: 'Globex', Category: 'Account' },
            ];
            const graphEdges: MJGraphEdgeInput[] = [
              { ID: 'e1', SourceID: 'n1', TargetID: 'n2', Label: 'Partner' },
            ];
            const hierarchyNodes: MJHierarchyNodeInput[] = [
              { ID: 'h1', Name: 'Sales Org', ParentID: null },
              { ID: 'h2', Name: 'Enterprise Team', ParentID: 'h1' },
            ];

            return (
              <div data-testid="all-18-displays">
                <section data-testid="disp-1-datagrid"><DataGrid Data={records} /></section>
                <section data-testid="disp-2-cardgallery"><CardGallery Data={records} /></section>
                <section data-testid="disp-3-kanban"><KanbanBoard Data={records} Config={{ groupByField: 'Stage' }} /></section>
                <section data-testid="disp-4-chart"><ChartDisplay Data={records} Config={{ categoryField: 'Stage', valueField: 'Amount' }} /></section>
                <section data-testid="disp-5-pivot"><PivotTable Data={records} Config={{ rowFields: ['Stage'], values: [{ field: 'Amount', op: 'sum' }] }} /></section>
                <section data-testid="disp-6-timeline"><TimelineFeed Data={records} Config={{ dateFieldName: 'CreatedAt' }} /></section>
                <section data-testid="disp-7-gantt"><GanttChart Data={records} Config={{ startDateField: 'StartDate', endDateField: 'EndDate', titleField: 'Name' }} /></section>
                <section data-testid="disp-8-calendar"><CalendarDisplay Data={records} Config={{ startFieldName: 'StartDate', endFieldName: 'EndDate', titleField: 'Name' }} /></section>
                <section data-testid="disp-9-map"><MapDisplay Data={records} Config={{ latitudeField: 'Latitude', longitudeField: 'Longitude', labelField: 'Name' }} /></section>
                <section data-testid="disp-10-cluster"><ClusterScatter Data={records} XField="Amount" YField="Score" ClusterIdField="Cluster" /></section>
                <section data-testid="disp-11-wordcloud"><WordCloud Data={records} Config={{ fieldName: 'Tags' }} /></section>
                <section data-testid="disp-12-graph"><GraphDisplay Data={records} Nodes={graphNodes} Edges={graphEdges} /></section>
                <section data-testid="disp-13-hierarchy"><HierarchyTree Data={records} Nodes={hierarchyNodes} /></section>
                <section data-testid="disp-14-treeview"><TreeView Data={records} Nodes={hierarchyNodes} ParentField="ParentID" NameField="Name" /></section>
                <section data-testid="disp-15-recordcard"><RecordCard Record={records[0]} RecordKey="d1" /></section>
                <section data-testid="disp-16-dataviewer"><DataViewer Data={records} ViewType="Grid" Utilities={utilities} Callbacks={callbacks} /></section>
                <section data-testid="disp-17-userviewviewer"><UserViewViewer EntityName="Deals" ViewName="Active Deals" Utilities={utilities} Callbacks={callbacks} /></section>
                <section data-testid="disp-18-queryviewer"><QueryViewer QueryName="Pipeline Summary" CategoryPath="Sales" Utilities={utilities} Callbacks={callbacks} /></section>
              </div>
            );
          }
        `,
      });

      const result = await harness.TestComponent({
        componentSpec: allDisplaysSpec,
        contextUser: TEST_USER,
        utilities,
      });

      expect(result.errors.filter((e) => e.severity === 'critical' || e.severity === 'high'), JSON.stringify(result.errors, null, 2)).toEqual([]);
      expect(result.success).toBe(true);
      // Runtime & display bundles load locally (only third-party OpenStreetMap tiles requested by MapDisplay may be blocked by the default allowlist)
      const nonTileBlocked = (result.blockedNetworkRequests ?? []).filter(
        (url) => !url.includes('tile.openstreetmap.org'),
      );
      expect(nonTileBlocked).toEqual([]);

      for (let i = 1; i <= 18; i++) {
        expect(result.html).toContain(`data-testid="disp-${i}-`);
        // Verify each display actually rendered non-empty widget markup inside its wrapper (not an empty stub)
        const match = new RegExp(`data-testid="disp-${i}-[^"]*"[^>]*>([\\s\\S]*?)(?=data-testid="disp-${i + 1}-|</div></div>)`).exec(result.html);
        expect(match, `disp-${i} wrapper not found`).not.toBeNull();
        expect(match![1].trim().length, `disp-${i} rendered empty content`).toBeGreaterThan(20);
      }
      // Verify live data actually rendered inside widgets and viewers
      expect(result.html).toContain('Acme Enterprise Expansion');
      expect(result.html).toContain('Globex Renewal');
      expect(result.html).toContain('Sales Org');
      expect(result.html).toContain('Enterprise Team');
    }, 120000);

    it('rejects a TSX type error at Gate G8 with an actionable TSxxxx diagnostic', async () => {
      const utilities = createMockUtilities();
      const badTsxSpec = makeSpec({
        name: 'BadTsxWidget',
        language: 'tsx',
        erasableSyntaxOnly: true,
        code: `
          function BadTsxWidget({ displays }: BadTsxWidgetProps) {
            const { DataGrid } = displays;
            const badCount: number = 'not-a-number';
            return <div><span>{badCount}</span><DataGrid Data={[]} /></div>;
          }
        `,
      });

      const result = await harness.TestComponent({
        componentSpec: badTsxSpec,
        contextUser: TEST_USER,
        utilities,
      });
      expect(result.success).toBe(false);
      expect(
        result.errors.some((e) => e.rule === 'tsx-type-check' && /TS2322/.test(e.message) && e.line > 0),
      ).toBe(true);
    }, 60000);
  });
});
