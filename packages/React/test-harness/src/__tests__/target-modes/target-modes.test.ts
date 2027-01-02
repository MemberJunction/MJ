import { describe, it, expect, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Metadata,
  RunQuery,
  RunView,
  UserInfo,
  type EntityInfo,
  type IMetadataProvider,
  type QueryInfo,
  type RunQueryResult,
  type RunViewResult,
} from '@memberjunction/core';
import { UserViewEngine, type MJUserViewEntityExtended } from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import type { ComponentSpec, ComponentUtilities } from '@memberjunction/interactive-component-types';
import { ComponentLinter } from '@memberjunction/react-linter';
import { BrowserManager } from '../../lib/browser-context';
import { ComponentRunner } from '../../lib/component-runner';
import { ReactTestHarness } from '../../lib/test-harness';

const _thisDir = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(_thisDir, '../../..');
const TEST_USER = new UserInfo(undefined, { ID: '00000000-0000-0000-0000-000000000001', Name: 'Test User' });

function makeSpec(overrides: Partial<ComponentSpec> & { name: string; code: string }): ComponentSpec {
  return {
    title: overrides.name,
    description: `${overrides.name} test spec`,
    type: 'report',
    location: 'embedded',
    functionalRequirements: 'Test component',
    technicalDesign: 'Test component',
    exampleUsage: `<${overrides.name} />`,
    dependencies: [],
    ...overrides,
  };
}

describe('MJ#8313 — Target mode defaults & option wiring (unit)', () => {
  it('BrowserManager defaults networkAccess to unrestricted for Target: legacy and allowlist for Target: displays / omitted', () => {
    const inspectFiltersNetwork = (mgr: BrowserManager): boolean => {
      // Inspect the effective network filtering state via BrowserManager's internal getter
      return (mgr as unknown as { filtersNetwork: boolean }).filtersNetwork;
    };

    expect(inspectFiltersNetwork(new BrowserManager())).toBe(true);
    expect(inspectFiltersNetwork(new BrowserManager({ Target: 'displays' }))).toBe(true);
    expect(inspectFiltersNetwork(new BrowserManager({ Target: 'legacy' }))).toBe(false);
    // Explicit networkAccess overrides the target default in either direction
    expect(inspectFiltersNetwork(new BrowserManager({ Target: 'legacy', networkAccess: 'allowlist' }))).toBe(true);
    expect(inspectFiltersNetwork(new BrowserManager({ Target: 'displays', networkAccess: 'unrestricted' }))).toBe(false);
  });

  it('ReactTestHarness rejects TSX components and 6.3-only APIs under Target: legacy before launching a browser', async () => {
    const harness = new ReactTestHarness({ Target: 'legacy', componentLibraries: [] });

    const tsxSpec = makeSpec({
      name: 'TsxCard',
      language: 'tsx',
      code: `
        function TsxCard({ utilities }: TsxCardProps) {
          return <div>{utilities.md.Entities.length}</div>;
        }
      `,
    });
    const tsxResult = await harness.TestComponent({ componentSpec: tsxSpec, contextUser: TEST_USER });
    expect(tsxResult.success).toBe(false);
    expect(tsxResult.errors.some((e) => e.rule === 'legacy-target-contract' && e.message.includes('tsx'))).toBe(true);

    const displaysUsageSpec = makeSpec({
      name: 'LegacyReadsDisplays',
      code: `
        function LegacyReadsDisplays({ displays, primitives, utilities }) {
          const { DataGrid } = displays;
          const { Card } = primitives;
          const load = async () => {
            await utilities.views.ExecuteView({ entityName: 'Deals' });
            await utilities.queries.ExecuteQuery({ queryName: 'Summary' });
          };
          return <Card onClick={load}><DataGrid Data={[]} /></Card>;
        }
      `,
    });
    const usageResult = await harness.TestComponent({ componentSpec: displaysUsageSpec, contextUser: TEST_USER });
    expect(usageResult.success).toBe(false);
    const contractMsgs = usageResult.errors
      .filter((e) => e.rule === 'legacy-target-contract')
      .map((e) => e.message);
    expect(contractMsgs.some((m) => m.includes('displays'))).toBe(true);
    expect(contractMsgs.some((m) => m.includes('primitives'))).toBe(true);
    expect(contractMsgs.some((m) => m.includes('utilities.views'))).toBe(true);
    expect(contractMsgs.some((m) => m.includes('utilities.queries'))).toBe(true);
  });

  it('ComponentRunner.ExecuteComponent enforces legacy language guard even when called directly without pre-linting', async () => {
    const browser = new BrowserManager({ Target: 'legacy' });
    const runner = new ComponentRunner(browser, { Target: 'legacy', componentLibraries: [] });

    const tsxSpec = makeSpec({
      name: 'DirectTsx',
      language: 'tsx',
      code: `function DirectTsx(): React.ReactElement { return <div />; }`,
    });

    const result = await runner.ExecuteComponent({
      componentSpec: tsxSpec,
      contextUser: TEST_USER,
    });
    expect(result.success).toBe(false);
    expect(result.errors.some((e) => e.rule === 'legacy-target-contract' && e.message.includes('tsx'))).toBe(true);
  });

  it('per-call Target overrides constructor Target on ReactTestHarness', async () => {
    const displaysHarness = new ReactTestHarness({ Target: 'displays', componentLibraries: [] });
    const tsxSpec = makeSpec({
      name: 'OverrideTargetComp',
      language: 'tsx',
      code: `function OverrideTargetComp({ utilities }: OverrideTargetCompProps) { return <div>{utilities.md.Entities.length}</div>; }`,
    });

    const legacyCallResult = await displaysHarness.TestComponent({
      componentSpec: tsxSpec,
      contextUser: TEST_USER,
      Target: 'legacy',
    });
    expect(legacyCallResult.success).toBe(false);
    expect(legacyCallResult.errors.some((e) => e.rule === 'legacy-target-contract')).toBe(true);
  });

  it('Target: displays fails Gate G8 before browser launch with actionable TSxxxx code, line, column, and member name', async () => {
    const harness = new ReactTestHarness({ Target: 'displays', componentLibraries: [] });
    const brokenTsxSpec = makeSpec({
      name: 'BrokenFieldPanel',
      language: 'tsx',
      erasableSyntaxOnly: true,
      dataRequirements: {
        mode: 'views',
        entities: [
          {
            name: 'Accounts',
            displayFields: ['ID', 'Name', 'Industry'],
            permissionLevelNeeded: ['read'],
          },
        ],
        queries: [],
      },
      code: `
        function BrokenFieldPanel({ utilities }: BrokenFieldPanelProps) {
          const [rows, setRows] = React.useState<EntityRow_Accounts[]>([]);
          React.useEffect(() => {
            const load = async () => {
              const res = await utilities.rv.RunView({ EntityName: 'Accounts', Fields: ['ID', 'Name'] });
              if (res.Success) setRows(res.Results);
            };
            void load();
          }, []);
          return <div>{rows[0]?.NonExistentRevenueField}</div>;
        }
      `,
    });

    const result = await harness.TestComponent({ componentSpec: brokenTsxSpec, contextUser: TEST_USER });
    expect(result.success).toBe(false);
    const tsErrors = result.errors.filter((e) => e.rule === 'tsx-type-check');
    expect(tsErrors.length).toBeGreaterThanOrEqual(1);
    const primary = tsErrors.find((e) => e.message.includes('NonExistentRevenueField'));
    expect(primary).toBeDefined();
    expect(primary!.message).toMatch(/TS\d{4}/);
    expect(primary!.line).toBeGreaterThan(0);
    expect(primary!.column).toBeGreaterThan(0);
  });

  it('ships pre-built local displays runtime bundles (dev, prod, css) containing React 19 + primitives + displays', () => {
    const devPath = resolve(PACKAGE_ROOT, 'dist/displays-runtime.dev.bundle.js');
    const prodPath = resolve(PACKAGE_ROOT, 'dist/displays-runtime.prod.bundle.js');
    const cssPath = resolve(PACKAGE_ROOT, 'dist/displays-runtime.css');

    expect(existsSync(devPath)).toBe(true);
    expect(existsSync(prodPath)).toBe(true);
    expect(existsSync(cssPath)).toBe(true);

    const prodBundle = readFileSync(prodPath, 'utf-8');
    expect(prodBundle.length).toBeGreaterThan(100_000);
    expect(prodBundle).toContain('__mjPrimitivesRegistry');
    expect(prodBundle).toContain('__mjPureDisplayWidgets');

    const css = readFileSync(cssPath, 'utf-8');
    expect(css.length).toBeGreaterThan(1000);
  });

  it('6.2-era JSX corpus matches 6.2 lint pass/fail parity under Target: legacy (including innerHTML / dangerouslySetInnerHTML)', async () => {
    // 1. Valid 6.2 component using rv, rq, ai.ExecutePrompt, savedUserSettings, callbacks, and dangerouslySetInnerHTML
    const legacyRichText = makeSpec({
      name: 'LegacySummaryReport',
      dataRequirements: {
        mode: 'views',
        entities: [
          {
            name: 'Accounts',
            displayFields: ['ID', 'Name', 'CreatedAt'],
            permissionLevelNeeded: ['read'],
          },
        ],
        queries: [],
      },
      code: `
        function LegacySummaryReport({ utilities, styles, callbacks, savedUserSettings, onSaveUserSettings }) {
          const [rows, setRows] = useState([]);
          const [summaryHtml, setSummaryHtml] = useState(savedUserSettings?.summaryHtml || '<p>Ready</p>');

          useEffect(() => {
            const load = async () => {
              const res = await utilities.rv.RunView({
                EntityName: 'Accounts',
                Fields: ['ID', 'Name', 'CreatedAt'],
              });
              if (res && res.Success) {
                setRows(res.Results || []);
              }
              const aiRes = await utilities.ai.ExecutePrompt({
                systemPrompt: 'Summarize',
                messages: [{ role: 'user', content: 'Accounts' }],
              });
              if (aiRes && aiRes.success && aiRes.result) {
                setSummaryHtml('<p>' + aiRes.result + '</p>');
                onSaveUserSettings({ summaryHtml: aiRes.result });
              }
            };
            load();
          }, []);

          return (
            <div style={{ padding: styles?.spacing?.md || 12 }}>
              <div dangerouslySetInnerHTML={{ __html: summaryHtml }} />
              {rows.map((r) => (
                <button
                  key={r.ID}
                  type="button"
                  onClick={() => callbacks.OpenEntityRecord('Accounts', [{ FieldName: 'ID', Value: r.ID }])}
                >
                  {r.Name} ({r.CreatedAt ? r.CreatedAt.slice(0, 10) : ''})
                </button>
              ))}
            </div>
          );
        }
      `,
    });

    const legacyLint = await ComponentLinter.LintComponent(
      legacyRichText.code!,
      legacyRichText.name,
      legacyRichText,
      true,
      undefined,
      false,
      { Target: 'legacy' },
    );
    const legacyCriticalOrHigh = legacyLint.violations.filter(
      (v) => v.severity === 'critical' || v.severity === 'high',
    );
    expect(legacyCriticalOrHigh).toEqual([]);
    // no-unsafe-eval-or-dom is skipped in legacy mode for 6.2 parity
    expect(legacyLint.violations.some((v) => v.rule === 'no-unsafe-eval-or-dom')).toBe(false);

    // 2. Under Target: 'displays', the same dangerouslySetInnerHTML IS flagged by no-unsafe-eval-or-dom
    const displaysLint = await ComponentLinter.LintComponent(
      legacyRichText.code!,
      legacyRichText.name,
      legacyRichText,
      true,
      undefined,
      false,
      { Target: 'displays' },
    );
    expect(displaysLint.violations.some((v) => v.rule === 'no-unsafe-eval-or-dom')).toBe(true);

    // 3. Invalid 6.2 component (calls undeclared entity) STILL fails under Target: 'legacy'
    const badLegacy = makeSpec({
      name: 'LegacyBadEntity',
      dataRequirements: {
        mode: 'views',
        entities: [{ name: 'Accounts', displayFields: ['ID', 'Name'], permissionLevelNeeded: ['read'] }],
        queries: [],
      },
      code: `
        function LegacyBadEntity({ utilities }) {
          useEffect(() => {
            utilities.rv.RunView({ EntityName: 'UndeclaredOrders', Fields: ['ID'] });
          }, []);
          return <div />;
        }
      `,
    });
    const badLegacyLint = await ComponentLinter.LintComponent(
      badLegacy.code!,
      badLegacy.name,
      badLegacy,
      true,
      undefined,
      false,
      { Target: 'legacy' },
    );
    expect(badLegacyLint.hasErrors).toBe(true);
  });

  it('binds contextUser on server-style Metadata.Provider (no CurrentUser) when building local views and queries utilities', async () => {
    const dealEntity = {
      ID: '11111111-1111-1111-1111-111111111111',
      Name: 'Deals',
      DisplayName: 'Deals',
      Fields: [
        { Name: 'ID', DisplayName: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, DefaultInView: true, Sequence: 1 },
        { Name: 'Name', DisplayName: 'Name', Type: 'nvarchar', IsNameField: true, DefaultInView: true, Sequence: 2 },
      ],
      PrimaryKeys: [
        { Name: 'ID', DisplayName: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, DefaultInView: true, Sequence: 1 },
      ],
      GetUserPermisions: vi.fn().mockReturnValue({ CanRead: true }),
      GetDeniedReadFields: vi.fn().mockReturnValue(new Set<string>()),
    } as unknown as EntityInfo;

    const savedQuery = {
      ID: '22222222-2222-2222-2222-222222222222',
      Name: 'Pipeline Summary',
      CategoryPath: '/Sales',
      Status: 'Approved',
      SQL: 'SELECT ID, Name FROM vwDeals',
      Fields: [],
      Parameters: [],
      UserHasRunPermissions: vi.fn().mockReturnValue(true),
    } as unknown as QueryInfo;

    const savedView = {
      ID: '33333333-3333-3333-3333-333333333333',
      Name: 'Active Deals',
      EntityID: dealEntity.ID,
      Entity: 'Deals',
      UserCanView: true,
      WhereClause: '1=1',
      GridState: null,
      FilterState: null,
      SortState: null,
      DisplayState: null,
    } as unknown as MJUserViewEntityExtended;

    // Server provider intentionally has CurrentUser === undefined (user is passed per request via contextUser)
    const serverProvider = {
      CurrentUser: undefined,
      Entities: [dealEntity],
      Queries: [savedQuery],
      EntityByName: (name: string) => (name.toLowerCase() === 'deals' ? dealEntity : undefined),
      GetEntityObject: vi.fn(),
    } as unknown as IMetadataProvider;

    const providerSpy = vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(serverProvider);
    const aiConfigSpy = vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(true);
    const viewEngineConfigSpy = vi.spyOn(UserViewEngine.Instance, 'Config').mockResolvedValue(true);
    const allViewsSpy = vi.spyOn(UserViewEngine.Instance, 'AllViews', 'get').mockReturnValue([savedView]);
    const accessibleViewsSpy = vi
      .spyOn(UserViewEngine.Instance, 'GetAccessibleViewsForEntity')
      .mockReturnValue([savedView]);

    const runViewSpy = vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (_params, ctxUser) => {
      if (!ctxUser) {
        return {
          Success: false,
          Results: [],
          RowCount: 0,
          TotalRowCount: 0,
          ExecutionTime: 1,
          ErrorMessage: 'User not found in metadata and no contextUser provided to RunView()',
        } as unknown as RunViewResult;
      }
      return {
        Success: true,
        Results: [{ ID: 'd-1', Name: 'Acme Expansion' }],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 2,
        ErrorMessage: '',
      } as unknown as RunViewResult;
    });

    const runQuerySpy = vi.spyOn(RunQuery.prototype, 'RunQuery').mockImplementation(async (_params, ctxUser) => {
      if (!ctxUser) {
        return {
          Success: false,
          Results: [],
          RowCount: 0,
          TotalRowCount: 0,
          ExecutionTime: 1,
          ErrorMessage: 'User not found in metadata and no contextUser provided to RunQuery()',
        } as unknown as RunQueryResult;
      }
      return {
        Success: true,
        Results: [{ Stage: 'Negotiation', Total: 50000 }],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 2,
        ErrorMessage: '',
      } as unknown as RunQueryResult;
    });

    try {
      const runner = new ComponentRunner({ Target: 'displays' });
      const buildLocal = (
        runner as unknown as {
          buildLocalMJUtilities: (user: UserInfo, target?: 'legacy' | 'displays') => Promise<ComponentUtilities>;
        }
      ).buildLocalMJUtilities.bind(runner);

      const utilities = await buildLocal(TEST_USER, 'displays');
      expect(utilities.views).toBeDefined();
      expect(utilities.queries).toBeDefined();

      // 1. views.ListViewsForEntity authenticates as TEST_USER (not undefined)
      const viewsList = await utilities.views!.ListViewsForEntity('Deals');
      expect(viewsList).toHaveLength(1);
      expect(viewsList[0].Name).toBe('Active Deals');
      expect(viewEngineConfigSpy).toHaveBeenCalledWith(false, TEST_USER);

      // 2. views.ExecuteView forwards TEST_USER to RunView
      const execView = await utilities.views!.ExecuteView({ entityName: 'Deals', viewName: 'Active Deals' });
      expect(execView.RunViewResult.Success).toBe(true);
      expect(execView.RunViewResult.Results).toEqual([{ ID: 'd-1', Name: 'Acme Expansion' }]);
      expect(runViewSpy).toHaveBeenCalledWith(expect.anything(), TEST_USER);

      // 3. queries.ExecuteQuery forwards TEST_USER to RunQuery
      const execQuery = await utilities.queries!.ExecuteQuery({ queryName: 'Pipeline Summary', categoryPath: '/Sales' });
      expect(execQuery.RunQueryResult.Success).toBe(true);
      expect(execQuery.RunQueryResult.Results).toEqual([{ Stage: 'Negotiation', Total: 50000 }]);
      expect(runQuerySpy).toHaveBeenCalledWith(expect.anything(), TEST_USER);
    } finally {
      providerSpy.mockRestore();
      aiConfigSpy.mockRestore();
      viewEngineConfigSpy.mockRestore();
      allViewsSpy.mockRestore();
      accessibleViewsSpy.mockRestore();
      runViewSpy.mockRestore();
      runQuerySpy.mockRestore();
    }
  });
});
