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

  it('B2 + Check 1B: translates inline object types, nested objects, quoted commas, and Record<K, any> without collapsing to MJJsonValue or emitting any', () => {
    const spec = makeTsxSpec(
      `
        function DealsBoard({ onFilterChanged, meta }: DealsBoardProps) {
          const label: string = meta['tag'] ? String(meta['tag']) : '';
          onFilterChanged?.({ filterValue: label, matchingData: [{ ID: '1' }], mode: 'a,b' });
          return <div>{label}</div>;
        }
      `,
      {
        properties: [
          {
            name: 'meta',
            type: 'Record<string, any>',
            description: 'Arbitrary metadata map',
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
    expect(generated.declarations).toContain('meta: Record<string, MJRunViewCellValue>;');
    expect(generated.declarations).toContain("mode: 'a,b' | 'c'");
    expect(generated.declarations).toContain('filterValue: string');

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

  it('N1 (display-field-validation): accepts fields resolved through entityMetadataResolver', async () => {
    const code = `
      function DealsBoard({ displays }: DealsBoardProps) {
        const { DataGrid } = displays;
        const rows: MJDisplayRecord[] = [];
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
    const lint = await ComponentLinter.LintComponent(code, 'DealsBoard', spec, true, undefined, false, {
      entityMetadataResolver: (entityName) =>
        entityName === 'Deals'
          ? new SimpleEntityInfo({
              Name: 'Deals',
              Fields: [
                new SimpleEntityFieldInfo({ Name: 'ID', Type: 'uniqueidentifier' }),
                new SimpleEntityFieldInfo({ Name: 'OwnerName', Type: 'nvarchar' }),
              ],
            })
          : undefined,
    });
    expect(lint.violations.filter((v) => v.rule === 'display-field-validation')).toEqual([]);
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
        return (
          <div>
            <UserViewViewer EntityName="Deals" Utilities={utilities} />
            <QueryViewer QueryName="Pipeline Summary" Utilities={utilities} />
          </div>
        );
      }
    `;
    const validSpec = makeTsxSpec(validCode);
    const validLint = await ComponentLinter.LintComponent(validCode, 'DealsBoard', validSpec, true);
    expect(validLint.violations.filter((v) => v.rule === 'viewer-requires-utilities')).toEqual([]);
  });

  it('runquery-call-validation & required-queries-not-called: validates ExecuteQuery date literals (including rollover and TS casts) and recognizes ExecuteQuery/QueryViewer as query usage', async () => {
    const badDateCode = `
      function DealsBoard({ utilities }: DealsBoardProps) {
        const load = async () => {
          await utilities.queries.ExecuteQuery({
            queryName: 'Pipeline Summary',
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
    expect(badDateLint.violations.some((v) => v.rule === 'runquery-call-validation')).toBe(true);
    // ExecuteQuery counts as calling the declared query
    expect(badDateLint.violations.some((v) => v.rule === 'required-queries-not-called')).toBe(false);

    // Valid leap-year date + QueryViewer fulfills declared query
    const viewerCode = `
      function DealsBoard({ displays, utilities }: DealsBoardProps) {
        const { QueryViewer } = displays;
        return (
          <QueryViewer
            QueryName="Pipeline Summary"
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
});
