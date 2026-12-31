import { describe, it, expect } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import { SimpleEntityFieldInfo, SimpleEntityInfo, SimpleQueryFieldInfo } from '@memberjunction/interactive-component-types';
import { ComponentLinter } from '../component-linter';
import { BaseLintRule } from '../lint-rule';
import { GenerateComponentSpecDeclarations, TypeCheckTsxComponentSpec } from '../tsx';

function makeTsxSpec(code: string, overrides: Partial<ComponentSpec> = {}): ComponentSpec {
  return {
    name: 'DealsBoard',
    title: 'Deals Board',
    description: 'TSX contract and rule verification component',
    type: 'dashboard',
    language: 'tsx',
    erasableSyntaxOnly: true,
    location: 'embedded',
    functionalRequirements: 'Displays deals',
    technicalDesign: 'Uses MJ display widgets',
    exampleUsage: '<DealsBoard />',
    code,
    dataRequirements: {
      mode: 'hybrid',
      entities: [
        {
          name: 'Deals',
          displayFields: ['ID', 'Name', 'Stage', 'Amount', 'CloseDate'],
          fieldMetadata: [
            new SimpleEntityFieldInfo({ Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true }),
            new SimpleEntityFieldInfo({ Name: 'Name', Type: 'nvarchar', AllowsNull: false }),
            new SimpleEntityFieldInfo({
              Name: 'Stage',
              Type: 'nvarchar',
              AllowsNull: false,
              possibleValues: ['Open', 'Won', 'Lost'],
            }),
            new SimpleEntityFieldInfo({ Name: 'Amount', Type: 'decimal(18,2)', AllowsNull: true }),
            new SimpleEntityFieldInfo({ Name: 'CloseDate', Type: 'datetime2', AllowsNull: true }),
          ],
          permissionLevelNeeded: ['read'],
        },
      ],
      queries: [
        {
          name: 'Pipeline Summary',
          categoryPath: 'Sales',
          entityNames: ['Deals'],
          fields: [
            new SimpleQueryFieldInfo({ Name: 'Stage', Type: 'nvarchar', AllowsNull: false }),
            new SimpleQueryFieldInfo({ Name: 'TotalAmount', Type: 'decimal(18,2)', AllowsNull: true }),
            new SimpleQueryFieldInfo({ Name: 'AsOfDate', Type: 'datetime', AllowsNull: false }),
          ],
          parameters: [
            { name: 'SinceDate', type: 'datetime', isRequired: false, value: '@runtime' },
            { name: 'Region', type: 'nvarchar', isRequired: false },
          ],
        },
      ],
      views: [
        {
          viewName: 'Active Deals',
          entityName: 'Deals',
        },
      ],
    },
    ...overrides,
  };
}

describe('MJ#8314 — TSX Type Contract Hardening (B1, B2, B3, B5, B7, N2)', () => {
  it('B1: EntityRow_* and QueryRow_* type aliases pass directly into displays widgets and views helpers without casts', () => {
    const code = `
      function DealsBoard({ utilities, displays }: DealsBoardProps) {
        const [rows, setRows] = React.useState<EntityRow_Deals[]>([]);
        const [summary, setSummary] = React.useState<QueryRow_Pipeline_Summary[]>([]);

        React.useEffect(() => {
          const load = async () => {
            const viewRes = await utilities.rv.RunView({ EntityName: 'Deals' });
            if (!viewRes.Success) return;
            setRows(viewRes.Results);

            const qRes = await utilities.rq.RunQuery({
              QueryName: 'Pipeline Summary',
              Parameters: { SinceDate: '2026-01-01' },
            });
            if (!qRes.Success) return;
            setSummary(qRes.Results);
          };
          void load();
        }, [utilities]);

        const kanban = utilities.views.GroupForKanban(rows, { GroupByField: 'Stage' });
        const { DataGrid, RecordCard, ChartDisplay } = displays;

        return (
          <div>
            <span>{kanban.TotalRecords}</span>
            <DataGrid Data={rows} />
            {rows[0] ? <RecordCard Record={rows[0]} RecordKey={rows[0].ID} /> : null}
            <ChartDisplay Data={summary} />
          </div>
        );
      }
    `;

    const result = TypeCheckTsxComponentSpec(makeTsxSpec(code));
    expect(result.diagnostics).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it('B2 + Check 1B: translates inline objects, readonly/intersection/newline/comment types, and context-scoped Record<K, any> without emitting any', () => {
    const childComp: ComponentSpec = {
      name: 'RowConsumer',
      title: 'Row Consumer',
      description: 'Child accepting rows via array, Record<string, any>, and complex inline object props',
      type: 'table',
      language: 'tsx',
      location: 'embedded',
      functionalRequirements: 'Consumes rows',
      technicalDesign: 'Child',
      exampleUsage: '<RowConsumer />',
      code: 'function RowConsumer(_props: RowConsumerProps) { return <div />; }',
      properties: [
        { name: 'rows', type: 'array', description: 'Rows including Date cells', required: true },
        { name: 'record', type: 'Record<string, any>', description: 'Single row including Date cells', required: true },
        { name: 'readonlyItem', type: '{ readonly id: string }', description: 'Readonly inline object', required: true },
        { name: 'combined', type: '{ a: string } & { b: number }', description: 'Intersection type', required: true },
        {
          name: 'multiline',
          type: `{
            // label: shown in header
            title: string
            count?: number
          }`,
          description: 'Newline-separated inline object with comment',
          required: true,
        },
      ],
      dataRequirements: { mode: 'views', entities: [], queries: [] },
    };

    const spec = makeTsxSpec(
      `
        function DealsBoard({ onFilterChanged, meta, utilities, displays, onSaveUserSettings, components }: DealsBoardProps) {
          const label: string = meta['tag'] ? String(meta['tag']) : '';
          onFilterChanged?.({ filterValue: label, matchingData: [{ ID: '1' }], mode: 'a,b' });
          onSaveUserSettings?.(meta);
          const pills = utilities.views.BuildFilterPills(meta);
          const dealRows: EntityRow_Deals[] = [{ ID: '1', Name: 'Alpha', Stage: 'Open', Amount: 10, CloseDate: new Date() }];
          const { RowConsumer } = components;
          const { QueryViewer } = displays;
          return (
            <div>
              <span>{pills.length}</span>
              <QueryViewer QueryName="Pipeline Summary" Parameters={meta} Utilities={utilities} />
              <RowConsumer
                rows={dealRows}
                record={dealRows[0]}
                readonlyItem={{ id: 'r1' }}
                combined={{ a: 'hi', b: 42 }}
                multiline={{ title: 'Summary', count: 3 }}
              />
            </div>
          );
        }
      `,
      {
        dependencies: [childComp],
        properties: [
          {
            name: 'meta',
            type: 'Record<string, any>',
            description: 'Arbitrary JSON metadata map',
            required: true,
          },
        ],
        events: [
          {
            name: 'filterChanged',
            description: 'Fired when filter changes',
            parameters: [
              {
                name: 'payload',
                type: "{ filterValue: string, matchingData: Array<object>, mode: 'a,b' | 'c' }",
                description: 'Filter payload',
              },
            ],
          },
        ],
      },
    );

    const generated = GenerateComponentSpecDeclarations(spec);
    expect(generated.declarations).not.toMatch(/:\s*any\b/);
    // Root prop Record<string, any> keeps MJJsonValue so it passes cleanly to QueryViewer.Parameters, BuildFilterPills, onSaveUserSettings
    expect(generated.declarations).toContain('meta: Record<string, MJJsonValue>;');
    // Dependency prop Record<string, any> widens to MJRunViewCellValue so EntityRow_* with Date passes cleanly
    expect(generated.declarations).toContain('record: Record<string, MJRunViewCellValue>;');
    // Complex inline object constructs parsed accurately via TS AST
    expect(generated.declarations).toContain('readonlyItem: { readonly id: string };');
    expect(generated.declarations).toContain('combined: { a: string } & { b: number };');
    expect(generated.declarations).toContain('multiline: { title: string; count?: number };');
    expect(generated.declarations).toContain("mode: 'a,b' | 'c'");

    const ok = TypeCheckTsxComponentSpec(spec);
    expect(ok.diagnostics).toEqual([]);

    // Rejects wrong inline object field shape
    const bad = TypeCheckTsxComponentSpec({
      ...spec,
      code: `
        function DealsBoard({ onFilterChanged }: DealsBoardProps) {
          onFilterChanged?.({ filterValue: 123, matchingData: [], mode: 'invalid' });
          return <div />;
        }
      `,
    });
    expect(bad.passed).toBe(false);
    expect(bad.diagnostics.some((d) => d.code === 2322)).toBe(true);
  });

  it('B3 / N4: rejects explicit any under Gate G8 without duplicating violations and catches explicit any via Babel when skipTsxTypeCheck is true', async () => {
    const code = `
      function DealsBoard({ utilities }: DealsBoardProps) {
        const bad = utilities as any;
        const helper = (x: any) => String(x);
        return <div>{helper(bad)}</div>;
      }
    `;
    const spec = makeTsxSpec(code);

    // 1. TypeCheckTsxComponentSpec emits category: 'explicit-any'
    const tc = TypeCheckTsxComponentSpec(spec);
    expect(tc.passed).toBe(false);
    const explicitAnyDiags = tc.diagnostics.filter((d) => d.category === 'explicit-any');
    expect(explicitAnyDiags.length).toBe(2);

    // 2. Full ComponentLinter maps explicit-any -> no-explicit-any with zero duplicate Babel findings
    const lintWithG8 = await ComponentLinter.LintComponent(code, 'DealsBoard', spec, true);
    const g8AnyViolations = lintWithG8.violations.filter((v) => v.rule === 'no-explicit-any');
    expect(g8AnyViolations.length).toBe(2);

    // 3. When skipTsxTypeCheck: true, Babel AST rule catches the exact same explicit-any usages
    const lintWithoutG8 = await ComponentLinter.LintComponent(code, 'DealsBoard', spec, true, undefined, false, {
      skipTsxTypeCheck: true,
    });
    const babelAnyViolations = lintWithoutG8.violations.filter((v) => v.rule === 'no-explicit-any');
    expect(babelAnyViolations.length).toBe(2);
  });

  it('B5: omits ambient declare const for React component dependencies while preserving declare const for pure-TS utilities', () => {
    const childComp: ComponentSpec = {
      name: 'DealCard',
      title: 'Deal Card',
      description: 'Child card',
      type: 'card',
      language: 'tsx',
      location: 'embedded',
      functionalRequirements: 'Card',
      technicalDesign: 'Card',
      exampleUsage: '<DealCard title="A" />',
      code: 'function DealCard({ title }: DealCardProps) { return <div>{title}</div>; }',
      properties: [{ name: 'title', type: 'string', required: true, description: 'Title' }],
      dataRequirements: { mode: 'views', entities: [], queries: [] },
    };

    const tsUtil: ComponentSpec = {
      name: 'DealMath',
      title: 'Deal Math',
      description: 'Pure TS utility',
      type: 'utility',
      language: 'ts',
      location: 'embedded',
      functionalRequirements: 'Math',
      technicalDesign: 'Math',
      exampleUsage: 'DealMath.double(2)',
      code: 'export function double(n: number): number { return n * 2; }',
      dataRequirements: { mode: 'views', entities: [], queries: [] },
    };

    // Bare <DealCard /> must fail TS2304
    const bareChild = TypeCheckTsxComponentSpec(
      makeTsxSpec(
        `
          function DealsBoard(_props: DealsBoardProps) {
            return <DealCard title="Alpha" />;
          }
        `,
        { dependencies: [childComp, tsUtil] },
      ),
    );
    expect(bareChild.passed).toBe(false);
    expect(bareChild.diagnostics.some((d) => d.code === 2304 && d.message.includes('DealCard'))).toBe(true);

    // Destructured from components + direct pure-TS utility call passes cleanly
    const properChild = TypeCheckTsxComponentSpec(
      makeTsxSpec(
        `
          function DealsBoard({ components }: DealsBoardProps) {
            const { DealCard } = components;
            return (
              <div>
                <span>{DealMath.double(21)}</span>
                <DealCard title="Alpha" />
              </div>
            );
          }
        `,
        { dependencies: [childComp, tsUtil] },
      ),
    );
    expect(properChild.diagnostics).toEqual([]);
    expect(properChild.passed).toBe(true);
  });

  it('B7 + N2: enforces discriminated-union RunView/RunQuery results, @runtime params, narrowed entity/view/query names, empty components {}, and ExecuteView/ExecuteQuery overloads', () => {
    // 1. Unchecked res.Results without checking res.Success fails TS18048
    const uncheckedRunView = TypeCheckTsxComponentSpec(
      makeTsxSpec(`
        function DealsBoard({ utilities }: DealsBoardProps) {
          const load = async () => {
            const res = await utilities.rv.RunView({ EntityName: 'Deals' });
            return res.Results.length;
          };
          return <div>{typeof load}</div>;
        }
      `),
    );
    expect(uncheckedRunView.passed).toBe(false);
    expect(uncheckedRunView.diagnostics.some((d) => d.code === 18048)).toBe(true);

    // 2. Missing @runtime parameter fails TS2345
    const missingRuntimeParam = TypeCheckTsxComponentSpec(
      makeTsxSpec(`
        function DealsBoard({ utilities }: DealsBoardProps) {
          const load = async () => {
            const res = await utilities.rq.RunQuery({ QueryName: 'Pipeline Summary', Parameters: {} });
            return res.Success;
          };
          return <div>{typeof load}</div>;
        }
      `),
    );
    expect(missingRuntimeParam.passed).toBe(false);
    expect(missingRuntimeParam.diagnostics.some((d) => d.message.includes('SinceDate'))).toBe(true);

    // 3. Narrowed EntityName/ViewName/QueryName rejects undeclared names on viewers & utilities
    const bogusViewerNames = TypeCheckTsxComponentSpec(
      makeTsxSpec(`
        function DealsBoard({ displays, utilities }: DealsBoardProps) {
          const { UserViewViewer, QueryViewer } = displays;
          return (
            <div>
              <UserViewViewer EntityName="UndeclaredEntity" ViewName="UndeclaredView" Utilities={utilities} />
              <QueryViewer QueryName="UndeclaredQuery" Utilities={utilities} />
            </div>
          );
        }
      `),
    );
    expect(bogusViewerNames.passed).toBe(false);
    expect(bogusViewerNames.diagnostics.length).toBeGreaterThanOrEqual(3);

    // 4. Empty components: {} rejects nonexistent dependency destructuring
    const badDepAccess = TypeCheckTsxComponentSpec(
      makeTsxSpec(`
        function DealsBoard({ components }: DealsBoardProps) {
          const { NonExistent } = components;
          return <div>{String(Boolean(NonExistent))}</div>;
        }
      `),
    );
    expect(badDepAccess.passed).toBe(false);
    expect(badDepAccess.diagnostics.some((d) => d.code === 2339)).toBe(true);

    // 5. ExecuteView + ExecuteQuery typed overloads, non-optional views/queries, BuildFilterPills with Set & array
    const typedHelpers = TypeCheckTsxComponentSpec(
      makeTsxSpec(`
        function DealsBoard({ utilities, displays }: DealsBoardProps) {
          const run = async () => {
            const ev = await utilities.views.ExecuteView({
              entityName: 'Deals',
              viewName: 'Active Deals',
              replaceViewWhereClause: true,
            });
            const firstDealName = ev.RunViewResult.Success ? ev.RunViewResult.Results[0]?.Name : '';

            const eq = await utilities.queries.ExecuteQuery({
              queryName: 'Pipeline Summary',
              parameters: { SinceDate: '2026-01-01' },
            });
            const firstStage = eq.RunQueryResult.Success ? eq.RunQueryResult.Results[0]?.Stage : '';

            const pills1 = utilities.views.BuildFilterPills(ev.EffectiveFilter, {
              AllowedFields: new Set(['Name', 'Stage']),
              DeniedFields: ['Amount'],
              ResolveListName: (id) => id,
            });
            return { firstDealName, firstStage, pills1 };
          };
          const { UserViewViewer, QueryViewer } = displays;
          return (
            <div onClick={() => { void run(); }}>
              <UserViewViewer EntityName="Deals" ViewName="Active Deals" Utilities={utilities} />
              <QueryViewer QueryName="Pipeline Summary" Utilities={utilities} />
            </div>
          );
        }
      `),
    );
    expect(typedHelpers.diagnostics).toEqual([]);
    expect(typedHelpers.passed).toBe(true);

    // 6. ExecuteView accepts entities declared ONLY under dataRequirements.views
    const viewOnlyEntityCheck = TypeCheckTsxComponentSpec(
      makeTsxSpec(
        `
          function DealsBoard({ utilities }: DealsBoardProps) {
            const load = async () => {
              const ev = await utilities.views.ExecuteView({
                entityName: 'Contacts',
                viewName: 'My Contacts',
              });
              return ev.TotalRowCount;
            };
            return <div onClick={() => { void load(); }} />;
          }
        `,
        {
          dataRequirements: {
            mode: 'views',
            entities: makeTsxSpec('').dataRequirements!.entities,
            views: [
              { entityName: 'Deals', viewName: 'Active Deals' },
              { entityName: 'Contacts', viewName: 'My Contacts' },
            ],
            queries: [],
          },
        },
      ),
    );
    expect(viewOnlyEntityCheck.diagnostics).toEqual([]);
    expect(viewOnlyEntityCheck.passed).toBe(true);
  });
});

describe('MJ#8314 — New Rules (N1, N3) & Runtime Rule Hardening', () => {
  it('N1 (display-field-validation): flags unknown fields in display Config/Sort/XField and passes valid fields', async () => {
    const badCode = `
      function DealsBoard({ displays }: DealsBoardProps) {
        const { KanbanBoard, ChartDisplay, PivotTable, DataGrid, ClusterScatter } = displays;
        const rows: EntityRow_Deals[] = [];
        return (
          <div>
            <KanbanBoard Data={rows} Config={{ groupByField: 'NonExistentStage' }} />
            <ChartDisplay Data={rows} Config={{ categoryField: 'GhostCat', valueField: 'BadVal' }} />
            <PivotTable Data={rows} Config={{ rowFields: ['Stage', 'BogusPivotRow'] }} />
            <DataGrid Data={rows} Sort={[{ field: 'PhantomCol', direction: 'asc' }]} />
            <ClusterScatter Data={rows} XField="BadX" YField="Amount" />
          </div>
        );
      }
    `;
    const badSpec = makeTsxSpec(badCode);
    const badLint = await ComponentLinter.LintComponent(badCode, 'DealsBoard', badSpec, true);
    const fieldViolations = badLint.violations.filter((v) => v.rule === 'display-field-validation');
    expect(fieldViolations.length).toBeGreaterThanOrEqual(6);
    expect(fieldViolations.some((v) => v.message.includes('NonExistentStage'))).toBe(true);
    expect(fieldViolations.some((v) => v.message.includes('GhostCat'))).toBe(true);
    expect(fieldViolations.some((v) => v.message.includes('BadVal'))).toBe(true);
    expect(fieldViolations.some((v) => v.message.includes('BogusPivotRow'))).toBe(true);
    expect(fieldViolations.some((v) => v.message.includes('PhantomCol'))).toBe(true);
    expect(fieldViolations.some((v) => v.message.includes('BadX'))).toBe(true);

    const goodCode = `
      function DealsBoard({ displays }: DealsBoardProps) {
        const { KanbanBoard, ChartDisplay, PivotTable, DataGrid, ClusterScatter } = displays;
        const rows: EntityRow_Deals[] = [];
        return (
          <div>
            <KanbanBoard Data={rows} Config={{ groupByField: 'Stage' }} />
            <ChartDisplay Data={rows} Config={{ categoryField: 'Stage', valueField: 'Amount' }} />
            <PivotTable Data={rows} Config={{ rowFields: ['Stage'] }} />
            <DataGrid Data={rows} Sort={[{ field: 'CloseDate', direction: 'desc' }]} />
            <ClusterScatter Data={rows} XField="Amount" YField="Amount" />
          </div>
        );
      }
    `;
    const goodSpec = makeTsxSpec(goodCode);
    const goodLint = await ComponentLinter.LintComponent(goodCode, 'DealsBoard', goodSpec, true);
    expect(goodLint.violations.filter((v) => v.rule === 'display-field-validation')).toEqual([]);
  });

  it('N1 (display-field-validation): accepts fields resolved through entityMetadataResolver and rejects unknown fields on spec rows', async () => {
    const code = `
      function DealsBoard({ displays }: DealsBoardProps) {
        const { DataGrid } = displays;
        const rows: EntityRow_Deals[] = [];
        return <DataGrid Data={rows} Sort={[{ field: 'OwnerName', direction: 'asc' }]} />;
      }
    `;
    const spec = makeTsxSpec(code, {
      dataRequirements: {
        mode: 'views',
        entities: [{ name: 'Deals', displayFields: ['ID'], permissionLevelNeeded: ['read'] }],
        queries: [],
      },
    });
    const resolverOptions = {
      entityMetadataResolver: (entityName: string) =>
        entityName === 'Deals'
          ? new SimpleEntityInfo({
              Name: 'Deals',
              Fields: [
                new SimpleEntityFieldInfo({ Name: 'ID', Type: 'uniqueidentifier' }),
                new SimpleEntityFieldInfo({ Name: 'OwnerName', Type: 'nvarchar' }),
              ],
            })
          : undefined,
    };
    const lint = await ComponentLinter.LintComponent(code, 'DealsBoard', spec, true, undefined, false, resolverOptions);
    expect(lint.violations.filter((v) => v.rule === 'display-field-validation')).toEqual([]);

    const badCode = `
      function DealsBoard({ displays }: DealsBoardProps) {
        const { DataGrid } = displays;
        const rows: EntityRow_Deals[] = [];
        return <DataGrid Data={rows} Sort={[{ field: 'NotOnDeals', direction: 'asc' }]} />;
      }
    `;
    const badLint = await ComponentLinter.LintComponent(
      badCode,
      'DealsBoard',
      makeTsxSpec(badCode, { dataRequirements: spec.dataRequirements }),
      true,
      undefined,
      false,
      resolverOptions,
    );
    expect(
      badLint.violations.some((v) => v.rule === 'display-field-validation' && v.message.includes('NotOnDeals')),
    ).toBe(true);
  });

  it('N1 (display-field-validation): skips computed/aggregated/static rows and queries without declared fields while still validating raw spec rows', async () => {
    const code = `
      function DealsBoard({ displays, utilities }: DealsBoardProps) {
        const { ChartDisplay, KanbanBoard, PivotTable, TreeView, DataGrid } = displays;
        const [deals, setDeals] = React.useState<EntityRow_Deals[]>([]);
        const [queryRows, setQueryRows] = React.useState<QueryRow_Adhoc_Query[]>([]);

        React.useEffect(() => {
          const load = async () => {
            const rv = await utilities.rv.RunView({ EntityName: 'Deals' });
            if (rv.Success) setDeals(rv.Results);
            const rq = await utilities.rq.RunQuery({ QueryName: 'Adhoc Query', CategoryPath: 'Sales' });
            if (rq.Success) setQueryRows(rq.Results);
          };
          void load();
        }, [utilities]);

        const chartRollup = React.useMemo(() => {
          const byStage = new Map<string, number>();
          for (const d of deals) {
            byStage.set(d.Stage, (byStage.get(d.Stage) ?? 0) + (d.Amount ?? 0));
          }
          return Array.from(byStage.entries()).map(([stageLabel, totalRevenue]) => ({
            stageLabel,
            totalRevenue,
          }));
        }, [deals]);

        const kanbanComputed = deals.map((d) => ({
          ...d,
          priorityBucket: (d.Amount ?? 0) > 1000 ? 'High' : 'Standard',
        }));

        const pivotComputed = deals.map((d) => ({
          quarterLabel: d.Stage,
          weightedValue: d.Amount ?? 0,
        }));

        const staticTree = [
          { nodeId: '1', parentNode: null, label: 'Root' },
          { nodeId: '2', parentNode: '1', label: 'Child' },
        ];

        const filteredDeals = deals.filter((d) => d.Stage === 'Open');

        return (
          <div>
            <ChartDisplay Data={chartRollup} Config={{ categoryField: 'stageLabel', valueField: 'totalRevenue' }} />
            <KanbanBoard Data={kanbanComputed} Config={{ groupByField: 'priorityBucket' }} />
            <PivotTable Data={pivotComputed} Config={{ rowFields: ['quarterLabel'], values: [{ field: 'weightedValue', aggregate: 'sum' }] }} />
            <TreeView Data={staticTree} KeyField="nodeId" ParentField="parentNode" NameField="label" />
            <DataGrid Data={queryRows} Sort={[{ field: 'UnlistedQueryCol', direction: 'asc' }]} />
            <DataGrid Data={filteredDeals} Sort={[{ field: 'Stage', direction: 'asc' }]} />
          </div>
        );
      }
    `;
    const spec = makeTsxSpec(code, {
      dataRequirements: {
        mode: 'hybrid',
        entities: makeTsxSpec('').dataRequirements!.entities,
        queries: [{ name: 'Adhoc Query', categoryPath: 'Sales', entityNames: ['Deals'], fields: [] }],
      },
    });
    const lint = await ComponentLinter.LintComponent(code, 'DealsBoard', spec, true);
    expect(lint.violations.filter((v) => v.rule === 'display-field-validation')).toEqual([]);

    // Non-reshaping derivation (.filter()) on raw entity rows still catches typos
    const badFilteredCode = `
      function DealsBoard({ displays }: DealsBoardProps) {
        const { DataGrid } = displays;
        const deals: EntityRow_Deals[] = [];
        const filtered = deals.filter((d) => d.Stage === 'Open');
        return <DataGrid Data={filtered} Sort={[{ field: 'BogusDerivedField', direction: 'asc' }]} />;
      }
    `;
    const badFilteredLint = await ComponentLinter.LintComponent(
      badFilteredCode,
      'DealsBoard',
      makeTsxSpec(badFilteredCode, { dataRequirements: spec.dataRequirements }),
      true,
    );
    expect(
      badFilteredLint.violations.some(
        (v) => v.rule === 'display-field-validation' && v.message.includes('BogusDerivedField'),
      ),
    ).toBe(true);
  });

  it('N3 (viewer-requires-utilities): flags UserViewViewer/QueryViewer missing Utilities prop and allows explicit or spread props', async () => {
    const missingCode = `
      function DealsBoard({ displays }: DealsBoardProps) {
        const { UserViewViewer, QueryViewer } = displays;
        return (
          <div>
            <UserViewViewer EntityName="Deals" />
            <QueryViewer QueryName="Pipeline Summary" />
          </div>
        );
      }
    `;
    const missingSpec = makeTsxSpec(missingCode);
    const missingLint = await ComponentLinter.LintComponent(missingCode, 'DealsBoard', missingSpec, true);
    const viewerViolations = missingLint.violations.filter((v) => v.rule === 'viewer-requires-utilities');
    expect(viewerViolations.length).toBe(2);

    const validCode = `
      function DealsBoard({ displays, utilities }: DealsBoardProps) {
        const { UserViewViewer, QueryViewer } = displays;
        const sharedProps = { Utilities: utilities, Parameters: { SinceDate: '2026-01-01' } };
        return (
          <div>
            <UserViewViewer EntityName="Deals" Utilities={utilities} />
            <QueryViewer QueryName="Pipeline Summary" {...sharedProps} />
          </div>
        );
      }
    `;
    const validSpec = makeTsxSpec(validCode);
    const validLint = await ComponentLinter.LintComponent(validCode, 'DealsBoard', validSpec, true);
    expect(validLint.violations.filter((v) => v.rule === 'viewer-requires-utilities')).toEqual([]);
  });

  it('missing-parameters-object & queries-only validateDataRequirements: skips spread props/objects and validates queries-only specs', async () => {
    const requiredQuerySpec = {
      mode: 'queries' as const,
      entities: [],
      queries: [
        {
          name: 'Pipeline Summary',
          categoryPath: 'Sales',
          entityNames: ['Deals'],
          fields: makeTsxSpec('').dataRequirements!.queries![0].fields,
          parameters: [{ name: 'SinceDate', type: 'datetime', isRequired: true }],
        },
      ],
    };

    // Spread on QueryViewer and RunQuery config object should not trigger missing-parameters-object
    const spreadCode = `
      function DealsBoard({ displays, utilities }: DealsBoardProps) {
        const viewerProps = { Parameters: { SinceDate: '2026-01-01' }, Utilities: utilities };
        const run = async () => {
          const rest = { CategoryPath: 'Sales', Parameters: { SinceDate: '2026-01-01' } };
          await utilities.rq.RunQuery({ QueryName: 'Pipeline Summary', ...rest });
        };
        return (
          <div onClick={() => { void run(); }}>
            <displays.QueryViewer QueryName="Pipeline Summary" {...viewerProps} />
          </div>
        );
      }
    `;
    const spreadLint = await ComponentLinter.LintComponent(
      spreadCode,
      'DealsBoard',
      makeTsxSpec(spreadCode, { dataRequirements: requiredQuerySpec }),
      true,
    );
    expect(spreadLint.violations.filter((v) => v.rule === 'missing-parameters-object')).toEqual([]);
    expect(spreadLint.violations.filter((v) => v.rule === 'viewer-requires-utilities')).toEqual([]);

    // Queries-only spec still catches undeclared queries and missing required Parameters
    const badQueryCode = `
      function DealsBoard({ displays, utilities }: DealsBoardProps) {
        const load = async () => {
          await utilities.rq.RunQuery({ QueryName: 'Undeclared Query', CategoryPath: 'Sales' });
        };
        return (
          <div onClick={() => { void load(); }}>
            <displays.QueryViewer QueryName="Pipeline Summary" CategoryPath="Sales" Utilities={utilities} />
          </div>
        );
      }
    `;
    const badQueryLint = await ComponentLinter.LintComponent(
      badQueryCode,
      'DealsBoard',
      makeTsxSpec(badQueryCode, { dataRequirements: requiredQuerySpec }),
      true,
    );
    expect(badQueryLint.violations.some((v) => v.rule === 'query-name-mismatch')).toBe(true);
    expect(badQueryLint.violations.some((v) => v.rule === 'missing-parameters-object')).toBe(true);
  });

  it('runquery-call-validation & required-queries-not-called: validates ExecuteQuery date literals (including rollover and TS casts) and recognizes ExecuteQuery/QueryViewer as query usage', async () => {
    const badDateCode = `
      function DealsBoard({ utilities }: DealsBoardProps) {
        const load = async () => {
          await utilities.queries.ExecuteQuery({
            queryName: 'Pipeline Summary',
            categoryPath: 'Sales',
            parameters: { SinceDate: '2025-02-30' as const },
          });
        };
        return <button type="button" onClick={() => { void load(); }}>Run</button>;
      }
    `;
    const badDateSpec = makeTsxSpec(badDateCode, {
      dataRequirements: {
        mode: 'queries',
        entities: [],
        queries: makeTsxSpec('').dataRequirements!.queries,
      },
    });
    const badDateLint = await ComponentLinter.LintComponent(badDateCode, 'DealsBoard', badDateSpec, true);
    const rqViolations = badDateLint.violations.filter((v) => v.rule === 'runquery-call-validation');
    expect(rqViolations.length).toBeGreaterThanOrEqual(1);
    expect(
      rqViolations.some((v) => v.message.includes('2025-02-30') || v.message.toLowerCase().includes('invalid date')),
    ).toBe(true);
    // ExecuteQuery counts as calling the declared query
    expect(badDateLint.violations.some((v) => v.rule === 'required-queries-not-called')).toBe(false);

    // Valid leap-year date + QueryViewer fulfills declared query
    const viewerCode = `
      function DealsBoard({ displays, utilities }: DealsBoardProps) {
        const { QueryViewer } = displays;
        return (
          <QueryViewer
            QueryName="Pipeline Summary"
            CategoryPath="Sales"
            Parameters={{ SinceDate: '2024-02-29' }}
            Utilities={utilities}
          />
        );
      }
    `;
    const viewerSpec = makeTsxSpec(viewerCode, {
      dataRequirements: {
        mode: 'queries',
        entities: [],
        queries: makeTsxSpec('').dataRequirements!.queries,
      },
    });
    const viewerLint = await ComponentLinter.LintComponent(viewerCode, 'DealsBoard', viewerSpec, true);
    expect(viewerLint.violations.some((v) => v.rule === 'required-queries-not-called')).toBe(false);
    expect(viewerLint.violations.some((v) => v.rule === 'runquery-call-validation')).toBe(false);
  });

  it('useeffect-unstable-dependencies & component-prop-rule: flags primitives/displays in effect deps and validates <components.ChildDep /> JSXMemberExpression props', async () => {
    const childDep: ComponentSpec = {
      name: 'ChildSummary',
      title: 'Child Summary',
      description: 'Child component',
      type: 'card',
      language: 'jsx',
      location: 'embedded',
      functionalRequirements: 'Shows summary',
      technicalDesign: 'Renders heading',
      exampleUsage: '<ChildSummary heading="Deals" />',
      properties: [{ name: 'heading', type: 'string', required: true, description: 'Card heading' }],
      code: `
        function ChildSummary({ heading }) {
          return <h3>{heading}</h3>;
        }
      `,
    };

    const jsxCode = `
      function DealsBoard({ primitives, displays, components }) {
        const [count, setCount] = useState(0);
        useEffect(() => {
          setCount((c) => c + 1);
        }, [primitives, displays]);
        const { Button } = primitives;
        return (
          <div>
            <Button onClick={() => setCount(0)}>{count}</Button>
            <components.ChildSummary
              heading="Pipeline"
              primitives={primitives}
              displays={displays}
              unknownExtraProp="oops"
            />
          </div>
        );
      }
    `;
    const jsxSpec = makeTsxSpec(jsxCode, {
      language: 'jsx',
      erasableSyntaxOnly: undefined,
      dataRequirements: { mode: 'views', entities: [], queries: [] },
      dependencies: [childDep],
    });
    const lint = await ComponentLinter.LintComponent(jsxCode, 'DealsBoard', jsxSpec, true);
    const unstableDeps = lint.violations.filter((v) => v.rule === 'useeffect-unstable-dependencies');
    expect(unstableDeps.some((v) => v.message.includes('primitives'))).toBe(true);
    expect(unstableDeps.some((v) => v.message.includes('displays'))).toBe(true);

    // component-prop-rule flags unknownExtraProp on <components.ChildSummary />, and allows primitives/displays
    const propViolations = lint.violations.filter((v) => v.rule === 'component-props');
    expect(propViolations.some((v) => v.message.includes('unknownExtraProp'))).toBe(true);
    expect(propViolations.some((v) => v.message.includes('primitives') || v.message.includes('displays'))).toBe(false);
    // component-props-validation also accepts primitives/displays as standard root destructured props
    const rootPropViolations = lint.violations.filter((v) => v.rule === 'component-props-validation');
    expect(rootPropViolations.some((v) => v.message.includes('primitives') || v.message.includes('displays'))).toBe(
      false,
    );
  });

  it('TSX AST unwrapping & dead-rule removal: unwraps TS casts in overflow-hidden and noisy-settings-updates, removes prop-state-sync & saved-user-settings-pattern', async () => {
    const ruleNames = new Set(
      MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseLintRule)
        .map((r) => r.Key)
        .filter((k): k is string => Boolean(k)),
    );
    expect(ruleNames.has('prop-state-sync')).toBe(false);
    expect(ruleNames.has('saved-user-settings-pattern')).toBe(false);
    expect(ruleNames.has('no-explicit-any')).toBe(true);
    expect(ruleNames.has('display-field-validation')).toBe(true);
    expect(ruleNames.has('viewer-requires-utilities')).toBe(true);

    const code = `
      function DealsBoard({ onSaveUserSettings }: DealsBoardProps) {
        const handleChange = (e: { target: { value: string } }) => {
          (onSaveUserSettings as ((s: Record<string, MJJsonValue>) => void))({ q: e.target.value });
        };
        return (
          <div style={{ flex: 1, overflow: 'hidden' } as Record<string, string | number>}>
            <input type={'text' as const} onChange={handleChange} />
          </div>
        );
      }
    `;
    const spec = makeTsxSpec(code, {
      dataRequirements: { mode: 'views', entities: [], queries: [] },
    });
    const lint = await ComponentLinter.LintComponent(code, 'DealsBoard', spec, true);
    expect(lint.violations.some((v) => v.rule === 'overflow-hidden-on-layout-container')).toBe(true);
    expect(lint.violations.some((v) => v.rule === 'noisy-settings-updates')).toBe(true);
  });

  it('N1 (display-field-validation): uses lexical scope bindings so inner-scope loader variables and helper parameters never taint computed rows', async () => {
    const code = `
      function DealsBoard({ utilities, displays }: DealsBoardProps) {
        const [deals, setDeals] = useState<EntityRow_Deals[]>([]);
        useEffect(() => {
          void (async () => {
            const res = await utilities.rv.RunView({ EntityName: 'Deals' });
            if (!res.Success) return;
            const rows = res.Results;
            setDeals(rows);
          })();
        }, []);

        const rows = deals.map((d) => ({ Label: d.Name, Value: d.Amount ?? 0 }));
        const renderHelper = (deals: Array<{ Bucket: string; Total: number }>) => (
          <displays.ChartDisplay Data={deals} Config={{ categoryField: 'Bucket', valueField: 'Total' }} />
        );

        return (
          <div>
            <displays.ChartDisplay Data={rows} Config={{ categoryField: 'Label', valueField: 'Value' }} />
            {renderHelper([{ Bucket: 'Q1', Total: 100 }])}
          </div>
        );
      }
    `;
    const spec = makeTsxSpec(code);
    const lint = await ComponentLinter.LintComponent(code, 'DealsBoard', spec, true);
    expect(lint.violations.filter((v) => v.rule === 'display-field-validation')).toEqual([]);

    // Sanity check: genuine unknown field on the outer `deals` state binding is still caught
    const badCode = `
      function DealsBoard({ displays }: DealsBoardProps) {
        const [deals] = useState<EntityRow_Deals[]>([]);
        return <displays.ChartDisplay Data={deals} Config={{ categoryField: 'NotADealField', valueField: 'Amount' }} />;
      }
    `;
    const badLint = await ComponentLinter.LintComponent(badCode, 'DealsBoard', makeTsxSpec(badCode), true);
    expect(
      badLint.violations.some((v) => v.rule === 'display-field-validation' && v.message.includes('NotADealField')),
    ).toBe(true);
  });

  it('N1 (display-field-validation): skips ExecuteView rows when entityName is not in dataRequirements.entities or only viewId is given', async () => {
    const code = `
      function DealsBoard({ utilities, displays }: DealsBoardProps) {
        const [people, setPeople] = useState<Record<string, MJRunViewCellValue>[]>([]);
        const [byIdRows, setByIdRows] = useState<Record<string, MJRunViewCellValue>[]>([]);
        useEffect(() => {
          void (async () => {
            const ev1 = await utilities.views.ExecuteView({ entityName: 'Contacts', viewName: 'My Contacts' });
            if (ev1.RunViewResult.Success) setPeople(ev1.RunViewResult.Results);
            const ev2 = await utilities.views.ExecuteView({ viewId: 'view-123' });
            if (ev2.RunViewResult.Success) setByIdRows(ev2.RunViewResult.Results);
          })();
        }, []);

        return (
          <div>
            <displays.KanbanBoard Data={people} Config={{ groupByField: 'Department' }} />
            <displays.DataGrid Data={byIdRows} Sort={[{ field: 'Department', direction: 'asc' }]} />
          </div>
        );
      }
    `;
    const spec = makeTsxSpec(code, {
      dataRequirements: {
        mode: 'views',
        entities: makeTsxSpec('').dataRequirements!.entities,
        views: [
          { entityName: 'Contacts', viewName: 'My Contacts' },
          { viewId: 'view-123' },
        ],
        queries: [],
      },
    });
    const lint = await ComponentLinter.LintComponent(code, 'DealsBoard', spec, true);
    expect(lint.violations.filter((v) => v.rule === 'display-field-validation')).toEqual([]);

    // ExecuteView targeting a DECLARED entity ('Deals') MUST still catch unknown fields
    const declaredBadCode = `
      function DealsBoard({ utilities, displays }: DealsBoardProps) {
        const [dealRows, setDealRows] = useState<Record<string, MJRunViewCellValue>[]>([]);
        useEffect(() => {
          void (async () => {
            const ev = await utilities.views.ExecuteView({ entityName: 'Deals', viewName: 'Active Deals' });
            if (ev.RunViewResult.Success) setDealRows(ev.RunViewResult.Results);
          })();
        }, []);
        return <displays.KanbanBoard Data={dealRows} Config={{ groupByField: 'NoSuchDealColumn' }} />;
      }
    `;
    const declaredBadLint = await ComponentLinter.LintComponent(
      declaredBadCode,
      'DealsBoard',
      makeTsxSpec(declaredBadCode),
      true,
    );
    expect(
      declaredBadLint.violations.some(
        (v) => v.rule === 'display-field-validation' && v.message.includes('NoSuchDealColumn'),
      ),
    ).toBe(true);
  });

  it('type translator: preserves enclosing compound types for dotted types (React.ReactNode), capitalized primitives (String[], Number | null), and Date rows in any[] / Array<any> child props', () => {
    const childDep: ComponentSpec = {
      name: 'TabShell',
      title: 'Tab Shell',
      description: 'Shell with typed tabs and generic rows',
      type: 'navigation',
      language: 'tsx',
      location: 'embedded',
      functionalRequirements: 'Tabs and rows',
      technicalDesign: 'Renders tabs',
      exampleUsage: '<TabShell tabs={[]} items={[]} extraRows={[]} />',
      properties: [
        { name: 'tabs', type: '{ label: string; icon?: React.ReactNode; meta?: External.Meta }[]', required: true, description: 'Tabs' },
        { name: 'items', type: 'any[]', required: true, description: 'Generic rows' },
        { name: 'extraRows', type: 'Array<any>', required: true, description: 'Generic rows 2' },
      ],
      code: 'function TabShell() { return <div />; }',
    };

    const spec = makeTsxSpec(
      `
        function DealsBoard({ tabs, labels, score, components }: DealsBoardProps) {
          const tabLabels = tabs.map((x) => x.label.toUpperCase());
          const upperLabels = labels.map((s) => s.toUpperCase());
          const safeScore = score !== null ? score + 1 : 0;
          const dealRows: EntityRow_Deals[] = [];
          return (
            <div data-score={safeScore} data-count={tabLabels.length + upperLabels.length}>
              <components.TabShell
                tabs={[{ label: 'a' }, { label: 'b', icon: <span>★</span> }]}
                items={dealRows}
                extraRows={dealRows}
              />
            </div>
          );
        }
      `,
      {
        properties: [
          { name: 'tabs', type: '{ label: string; icon?: React.ReactNode }[]', required: true, description: 'Root tabs' },
          { name: 'labels', type: 'String[]', required: true, description: 'Capitalized String[]' },
          { name: 'score', type: 'Number | null', required: true, description: 'Capitalized Number | null' },
        ],
        dependencies: [childDep],
      },
    );

    const check = TypeCheckTsxComponentSpec(spec);
    expect(check.diagnostics).toEqual([]);
    expect(check.passed).toBe(true);
  });

  it('type translator: child event params with any or unknown type names resolve to MJJsonValue and keyof preserves enclosing object arrays', () => {
    const formFieldDep: ComponentSpec = {
      name: 'FormFieldStub',
      title: 'Form Field Stub',
      description: 'Child component emitting an any-typed value and taking a keyof column descriptor',
      type: 'form',
      language: 'tsx',
      location: 'embedded',
      functionalRequirements: 'Emits change events',
      technicalDesign: 'Calls onChange',
      exampleUsage: '<FormFieldStub columns={[]} onChange={() => {}} />',
      properties: [
        { name: 'columns', type: '{ field: keyof Deal; label: string }[]', required: true, description: 'Column specs' },
      ],
      events: [
        {
          name: 'change',
          description: 'Value changed',
          parameters: [
            { name: 'value', type: 'any', description: 'New field value' },
            { name: 'filter', type: 'CustomFilter', description: 'Undeclared type fallback' },
          ],
        },
      ],
      code: 'function FormFieldStub() { return <div />; }',
    };

    const spec = makeTsxSpec(
      `
        function DealsBoard({ components, callbacks, onSaveUserSettings }: DealsBoardProps) {
          const [draft, setDraft] = useState<Record<string, MJJsonValue>>({});
          const handleExplicit = (value: MJJsonValue, filter: MJJsonValue) => {
            setDraft((prev) => ({ ...prev, Stage: value, LastFilter: filter }));
            onSaveUserSettings?.({ Stage: value });
            callbacks.NotifyEvent?.('field-changed', { value, filter });
          };
          return (
            <components.FormFieldStub
              columns={[{ field: 'Stage', label: 'Stage' }]}
              onChange={(value, filter) => {
                setDraft((prev) => ({ ...prev, Stage: value }));
                handleExplicit(value, filter);
              }}
            />
          );
        }
      `,
      {
        dependencies: [formFieldDep],
      },
    );

    const check = TypeCheckTsxComponentSpec(spec);
    expect(check.diagnostics).toEqual([]);
    expect(check.passed).toBe(true);
  });

  it('display-field-validation: ignores reassigned let variables that are reshaped to computed rows', async () => {
    const code = `
      function DealsBoard({ displays }: DealsBoardProps) {
        const [deals] = useState<EntityRow_Deals[]>([]);
        let rows = deals;
        rows = deals.map((d) => ({ ...d, Bucket: 'Large' }));
        return <displays.KanbanBoard Data={rows} Config={{ groupByField: 'Bucket' }} />;
      }
    `;
    const lint = await ComponentLinter.LintComponent(code, 'DealsBoard', makeTsxSpec(code), true);
    expect(lint.violations.filter((v) => v.rule === 'display-field-validation')).toEqual([]);
  });
});
