/**
 * Regression tests for the TSX type check (Gate G8) against ordinary component code: library
 * globals, real React event/ref types, severity tiers, the `react-jsx` transform, the caller
 * extension points, role host props, and RunView field narrowing.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import {
  SimpleEntityFieldInfo,
  SimpleEntityInfo,
  type ComponentLibraryDependency,
  type ComponentSpec,
} from '@memberjunction/interactive-component-types';
import { TypeCheckTsxComponentSpec, type TsxDiagnostic, type TsxTypeCheckResult } from '../tsx';
import { ComponentLinter } from '../component-linter';
import { LibraryLintCache } from '../library-lint-cache';

const DEAL_FIELDS = [
  new SimpleEntityFieldInfo({ Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true }),
  new SimpleEntityFieldInfo({ Name: 'Name', Type: 'nvarchar', AllowsNull: false }),
  new SimpleEntityFieldInfo({ Name: 'Amount', Type: 'decimal(18,2)', AllowsNull: false }),
];

function library(name: string, globalVariable: string): ComponentLibraryDependency {
  return { name, globalVariable, version: '1.0.0' };
}

function makeSpec(code: string, overrides: Partial<ComponentSpec> = {}): ComponentSpec {
  return {
    name: 'DealWidget',
    location: 'embedded',
    description: 'Deal widget',
    title: 'Deal Widget',
    type: 'dashboard',
    language: 'tsx',
    erasableSyntaxOnly: true,
    code,
    functionalRequirements: '',
    technicalDesign: '',
    exampleUsage: '<DealWidget />',
    dataRequirements: {
      mode: 'views',
      entities: [
        {
          name: 'Deals',
          displayFields: ['ID', 'Name', 'Amount'],
          fieldMetadata: DEAL_FIELDS,
          permissionLevelNeeded: ['read'],
        },
      ],
      queries: [],
    },
    ...overrides,
  };
}

function blocking(result: TsxTypeCheckResult): TsxDiagnostic[] {
  return result.diagnostics.filter((d) => d.severity === 'critical' || d.severity === 'high');
}

function codes(diagnostics: readonly TsxDiagnostic[]): number[] {
  return diagnostics.map((d) => d.code);
}

describe('TSX type check — library globals (spec.libraries)', () => {
  const code = `
    function DealWidget({ utilities }: DealWidgetProps) {
      const { Button, Table } = antd;
      const when = dayjs().format('YYYY-MM-DD');
      const sorted = _.sortBy([3, 1, 2]);
      const chart = new ApexCharts(null, {});
      void chart;
      return <div><Button type="primary">{when}</Button><Table dataSource={sorted} /></div>;
    }
  `;
  const libraries = [
    library('antd', 'antd'),
    library('dayjs', 'dayjs'),
    library('lodash', '_'),
    library('apexcharts', 'ApexCharts'),
  ];

  it('declares every library global so a component using them has no blocking diagnostic', () => {
    const result = TypeCheckTsxComponentSpec(makeSpec(code, { libraries }));
    expect(blocking(result)).toEqual([]);
    expect(codes(result.diagnostics)).not.toContain(2304);
  });

  it('warns that an untyped library stops checking at its boundary', () => {
    const result = TypeCheckTsxComponentSpec(makeSpec(code, { libraries }));
    expect(result.warnings.some((w) => w.includes('"antd"') && w.includes('no typings'))).toBe(true);
  });

  it('uses caller-supplied library typings, so a misuse of the library is caught', () => {
    const typed = makeSpec(
      `
      function DealWidget(props: DealWidgetProps) {
        const formatted: number = dayjs().format('YYYY');
        return <div>{formatted}</div>;
      }
    `,
      { libraries: [library('dayjs', 'dayjs')] },
    );
    const result = TypeCheckTsxComponentSpec(typed, {
      libraryDeclarations: {
        dayjs: 'interface DayjsLike { format(template: string): string } declare const dayjs: (date?: string) => DayjsLike;',
      },
    });
    expect(codes(blocking(result))).toContain(2322);
    expect(result.warnings.some((w) => w.includes('"dayjs"'))).toBe(false);
  });

  it('skips a global that is not an identifier instead of emitting broken declarations', () => {
    const result = TypeCheckTsxComponentSpec(
      makeSpec('function DealWidget(props: DealWidgetProps) { return <div />; }', {
        libraries: [library('bad', 'not-an-identifier')],
      }),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.warnings.some((w) => w.includes('not-an-identifier'))).toBe(true);
  });
});

describe('TSX type check — real React types', () => {
  it('accepts ordinary refs, events and change handlers', () => {
    const result = TypeCheckTsxComponentSpec(
      makeSpec(`
        function DealWidget(props: DealWidgetProps) {
          const ref = useRef<HTMLDivElement | null>(null);
          const [q, setQ] = useState('');
          return (
            <div ref={ref} onClick={(e) => e.stopPropagation()}>
              <input value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
          );
        }
      `),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('still rejects a wrong event member', () => {
    const result = TypeCheckTsxComponentSpec(
      makeSpec(`
        function DealWidget(props: DealWidgetProps) {
          return <input onChange={(e) => e.target.nonsense} />;
        }
      `),
    );
    expect(codes(blocking(result))).toContain(2339);
  });

  it("supports tsxMetadata.jsxTransform: 'react-jsx'", () => {
    const result = TypeCheckTsxComponentSpec(
      makeSpec('function DealWidget(props: DealWidgetProps) { return <div className="x">hi</div>; }', {
        tsxMetadata: { erasableSyntaxOnly: true, jsxTransform: 'react-jsx' },
      }),
    );
    expect(codes(result.diagnostics)).not.toContain(2875);
    expect(result.diagnostics).toEqual([]);
  });
});

describe('TSX type check — severity tiers', () => {
  it('downgrades an undeclared-but-real entity field to medium and keeps a bogus field critical', () => {
    const spec = makeSpec(`
      function DealWidget({ utilities }: DealWidgetProps) {
        const load = async () => {
          const res = await utilities.rv.RunView({ EntityName: 'Deals' });
          const row = res.Results[0];
          return [row.Margin, row.Bogus];
        };
        return <div>{typeof load}</div>;
      }
    `);
    const result = TypeCheckTsxComponentSpec(spec, {
      entityMetadata: [
        new SimpleEntityInfo({
          Name: 'Deals',
          Fields: [...DEAL_FIELDS, new SimpleEntityFieldInfo({ Name: 'Margin', Type: 'decimal(18,2)', AllowsNull: true })],
        }),
      ],
    });
    const margin = result.diagnostics.find((d) => d.message.includes("'Margin'"));
    const bogus = result.diagnostics.find((d) => d.message.includes("'Bogus'"));
    expect(margin?.severity).toBe('medium');
    expect(bogus?.severity).toBe('critical');
    expect(result.valid).toBe(false);
  });

  it('reports optional utilities.ai / utilities.search as medium', () => {
    const result = TypeCheckTsxComponentSpec(
      makeSpec(`
        function DealWidget({ utilities }: DealWidgetProps) {
          void utilities.ai.ExecutePrompt({});
          void utilities.search.Search({});
          return <div />;
        }
      `),
    );
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(result.diagnostics.every((d) => d.severity === 'medium')).toBe(true);
    expect(result.valid).toBe(true);
  });

  it('reports an error inside injected/generated declarations as a non-blocking contract defect', () => {
    const result = TypeCheckTsxComponentSpec(
      makeSpec('function DealWidget(props: DealWidgetProps) { return <div />; }'),
      { ambientSources: [{ name: 'broken-helper', content: 'function helper(a) { return a; }', isDeclarationFile: false }] },
    );
    const contract = result.diagnostics.filter((d) => d.category === 'contract');
    expect(codes(contract)).toContain(7006);
    expect(contract.every((d) => d.severity === 'medium')).toBe(true);
    expect(result.valid).toBe(true);
    expect(result.violations.find((v) => v.rule === 'tsx-contract-defect')).toBeDefined();
  });
});

describe('TSX type check — contract defects', () => {
  it('surfaces an error in supplied library typings as a contract defect, not a component error', () => {
    const result = TypeCheckTsxComponentSpec(
      makeSpec('function DealWidget(props: DealWidgetProps) { return <div />; }', { libraries: [library('dayjs', 'dayjs')] }),
      { libraryDeclarations: { dayjs: 'declare const dayjs: NoSuchType;' } },
    );
    expect(result.diagnostics.map((d) => [d.category, d.severity])).toEqual([['contract', 'medium']]);
    expect(result.diagnostics[0].message).toContain("'NoSuchType'");
    expect(result.valid).toBe(true);
  });
});

describe('TSX type check — extension points', () => {
  it('makes injected ambient declarations visible to the component', () => {
    const result = TypeCheckTsxComponentSpec(
      makeSpec('function DealWidget(props: DealWidgetProps) { return <div>{brandName()}</div>; }'),
      { ambientSources: [{ name: 'brand', content: 'declare function brandName(): string;' }] },
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('applies severity overrides and diagnostic filters', () => {
    const spec = makeSpec('function DealWidget(props: DealWidgetProps) { const n: number = "x"; return <div>{n}</div>; }');
    const overridden = TypeCheckTsxComponentSpec(spec, { severityOverride: (d) => (d.code === 2322 ? 'low' : undefined) });
    expect(overridden.diagnostics.map((d) => d.severity)).toEqual(['low']);
    expect(overridden.valid).toBe(true);
    const filtered = TypeCheckTsxComponentSpec(spec, { diagnosticFilter: (d) => d.code !== 2322 });
    expect(filtered.diagnostics).toEqual([]);
  });

  it('types form and widget host props from componentRole', () => {
    const form = TypeCheckTsxComponentSpec(
      makeSpec(
        `function DealWidget({ entityName, record, mode, canEdit }: DealWidgetProps) {
           return <div>{entityName}{mode === 'edit' && canEdit ? String(record.Name) : null}</div>;
         }`,
        { componentRole: 'form' },
      ),
    );
    expect(form.diagnostics).toEqual([]);
    const widget = TypeCheckTsxComponentSpec(
      makeSpec(
        `function DealWidget({ placementId, sizeClass, onNotify }: DealWidgetProps) {
           return <div onClick={() => onNotify({ message: placementId + sizeClass })} />;
         }`,
        { componentRole: 'widget' },
      ),
    );
    expect(widget.diagnostics).toEqual([]);
  });
});

describe('TSX type check — utilities surface', () => {
  it('declares md.GetEntityObject and ai.Decide', () => {
    const result = TypeCheckTsxComponentSpec(
      makeSpec(`
        function DealWidget({ utilities }: DealWidgetProps) {
          const save = async () => {
            const deal = await utilities.md.GetEntityObject('Deals');
            deal.Name = 'Renamed';
            const ok: boolean = await deal.Save();
            const decision = await utilities.ai?.Decide?.({ State: 'x', Questions: {} });
            return ok && decision?.Success;
          };
          return <div>{typeof save}</div>;
        }
      `),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('narrows RunView Results to the requested Fields', () => {
    const result = TypeCheckTsxComponentSpec(
      makeSpec(`
        function DealWidget({ utilities }: DealWidgetProps) {
          const load = async () => {
            const res = await utilities.rv.RunView({ EntityName: 'Deals', Fields: ['ID'] });
            return res.Results[0].Name;
          };
          return <div>{typeof load}</div>;
        }
      `),
    );
    expect(codes(blocking(result))).toContain(2339);
  });

  it('types RunViews per entry and rejects an unknown entity', () => {
    const ok = TypeCheckTsxComponentSpec(
      makeSpec(`
        function DealWidget({ utilities }: DealWidgetProps) {
          const load = async () => {
            const [a] = await utilities.rv.RunViews([{ EntityName: 'Deals', Fields: ['Name'] }]);
            return a.Results[0].Name.toUpperCase();
          };
          return <div>{typeof load}</div>;
        }
      `),
    );
    expect(ok.diagnostics).toEqual([]);
    const bogus = TypeCheckTsxComponentSpec(
      makeSpec(`
        function DealWidget({ utilities }: DealWidgetProps) {
          void utilities.rv.RunViews([{ EntityName: 'Bogus' }]);
          return <div />;
        }
      `),
    );
    expect(blocking(bogus).length).toBeGreaterThan(0);
  });
});

describe('TSX type check — codeLanguage alias', () => {
  it('resolves erasableSyntaxOnly the same way for codeLanguage and language', () => {
    const code = 'enum Color { Red } function DealWidget(props: DealWidgetProps) { return <div>{Color.Red}</div>; }';
    const viaLanguage = TypeCheckTsxComponentSpec(makeSpec(code, { erasableSyntaxOnly: undefined }));
    const aliasSpec = makeSpec(code, { erasableSyntaxOnly: undefined, language: undefined });
    Reflect.set(aliasSpec, 'codeLanguage', 'tsx');
    const viaAlias = TypeCheckTsxComponentSpec(aliasSpec);
    expect(viaLanguage.erasableSyntaxOnly).toBe(true);
    expect(viaAlias.erasableSyntaxOnly).toBe(true);
    expect(codes(viaAlias.diagnostics)).toContain(1294);
  });
});

describe('End-to-end: a realistic TSX widget through ComponentLinter', () => {
  const widgetCode = `
    function DealWidget({ utilities, components }: DealWidgetProps) {
      const { Card } = antd;
      const { DealRow } = components;
      const ref = useRef<HTMLDivElement | null>(null);
      const [filter, setFilter] = useState('');
      const [rows, setRows] = useState<Array<{ ID: string; Name: string }>>([]);

      useEffect(() => {
        const load = async () => {
          const res = await utilities.rv.RunView({ EntityName: 'Deals', Fields: ['ID', 'Name'] });
          if (res.Success) setRows(res.Results);
        };
        void load();
      }, []);

      const visible = rows.filter((r) => r.Name.toLowerCase().includes(filter.toLowerCase()));
      return (
        <div ref={ref}>
          <input value={filter} onChange={(e) => setFilter(e.target.value)} />
          <Card title="Deals">
            {visible.map((r) => <DealRow key={r.ID} name={r.Name} />)}
          </Card>
        </div>
      );
    }
  `;
  const dependencies: ComponentSpec[] = [
    {
      name: 'DealRow',
      location: 'embedded',
      description: 'Row',
      title: 'Deal Row',
      type: 'other',
      code: '',
      functionalRequirements: '',
      technicalDesign: '',
      exampleUsage: '<DealRow name="x" />',
      properties: [{ name: 'name', description: 'Deal name', type: 'string', required: true }],
      events: [],
    },
  ];

  // A spec with libraries makes LintComponent load library lint rules from the database; stub that
  // load and pass a stand-in user so the test exercises the TSX path end to end with no DB.
  afterEach(() => vi.restoreAllMocks());
  const lintWithLibraries = (code: string, spec: ComponentSpec) => {
    vi.spyOn(LibraryLintCache.Instance, 'LoadLibraryRules').mockResolvedValue();
    return ComponentLinter.LintComponent(code, 'DealWidget', spec, true, new UserInfo(undefined, { ID: 'test-user' }));
  };

  it('passes with zero critical diagnostics', async () => {
    const spec = makeSpec(widgetCode, { libraries: [library('antd', 'antd')], dependencies });
    const direct = TypeCheckTsxComponentSpec(spec);
    expect(blocking(direct)).toEqual([]);

    const lint = await lintWithLibraries(widgetCode, spec);
    expect(lint.violations.filter((v) => v.rule === 'parse-error')).toEqual([]);
    expect(lint.tsxContractHash).toMatch(/^[a-f0-9]{64}$/);
    expect(lint.violations.filter((v) => v.rule.startsWith('tsx-') && v.severity === 'critical')).toEqual([]);
  });

  it('still catches a wrong field name as critical', async () => {
    const broken = widgetCode.replace('r.Name.toLowerCase()', 'r.Nmae.toLowerCase()');
    const spec = makeSpec(broken, { libraries: [library('antd', 'antd')], dependencies });
    const lint = await lintWithLibraries(broken, spec);
    const critical = lint.violations.filter((v) => v.rule === 'tsx-type-check' && v.severity === 'critical');
    expect(critical.some((v) => v.message.includes('Nmae'))).toBe(true);
  });
});

describe('Metadata generic components stay pure JS for 6.2 compatibility & TSX/TS display specs pass linter (#8309)', () => {
  const metadataGenericSpecDir = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../../../../metadata/components/spec/generic',
  );

  function loadMetadataSpecByFilename(fileName: string): ComponentSpec {
    const specPath = resolve(metadataGenericSpecDir, fileName);
    const raw = JSON.parse(readFileSync(specPath, 'utf8')) as ComponentSpec;
    const code = typeof raw.code === 'string' && raw.code.startsWith('@file:')
      ? readFileSync(resolve(dirname(specPath), raw.code.slice('@file:'.length)), 'utf8')
      : raw.code;
    return { ...raw, code };
  }

  const expectedJsGenericSpecs = [
    'ai-insights-panel.spec.json',
    'data-export-panel.spec.json',
    'data-grid.spec.json',
    'entity-data-grid.spec.json',
    'exportable-data.spec.json',
    'mj-form-field.spec.json',
    'mj-form-fields.spec.json',
    'open-record-button.spec.json',
    'simple-chart.spec.json',
    'simple-drilldown-chart.spec.json',
    'simple-map.spec.json',
    'single-record-view.spec.json',
  ];

  it.each(expectedJsGenericSpecs)('generic component %s is pure JS (no TSX/TS syntax or Generic/Viewing deps)', (fileName) => {
    const raw = JSON.parse(readFileSync(resolve(metadataGenericSpecDir, fileName), 'utf8')) as ComponentSpec;
    expect(raw.language).toBeUndefined();
    expect(typeof raw.code).toBe('string');
    expect((raw.code as string).endsWith('.js')).toBe(true);
    for (const dep of raw.dependencies ?? []) {
      expect(dep.namespace).not.toBe('Generic/Viewing');
    }

    const loaded = loadMetadataSpecByFilename(fileName);
    expect(loaded.code.length).toBeGreaterThan(0);
    // Verify pure JS/JSX (rejects any TypeScript-only syntax under a 6.2 JS parser)
    const transpiled = ts.transpileModule(loaded.code, {
      fileName: fileName.replace('.spec.json', '.jsx'),
      reportDiagnostics: true,
      compilerOptions: {
        allowJs: true,
        target: ts.ScriptTarget.ES2020,
        jsx: ts.JsxEmit.React,
      },
    });
    const syntaxErrors = (transpiled.diagnostics ?? []).filter((d) => d.category === ts.DiagnosticCategory.Error);
    expect(syntaxErrors).toEqual([]);
  });

  it('restored EntityDataGrid has only DataGrid and ExportableData dependencies and required entityName prop', () => {
    const edg = loadMetadataSpecByFilename('entity-data-grid.spec.json');
    expect(edg.dependencies?.map((d) => d.name)).toEqual(['DataGrid', 'ExportableData']);
    expect(edg.properties?.find((p) => p.name === 'entityName')?.required).toBe(true);
  });

  it('pure-TS utility and TSX display-consuming specs pass TypeCheckTsxComponentSpec and ComponentLinter', async () => {
    const helperSpec: ComponentSpec = {
      name: 'ViewingHelpersInline',
      title: 'Viewing Helpers Inline',
      description: 'Inline pure-TS utility helper fixture',
      type: 'utility',
      language: 'ts',
      erasableSyntaxOnly: true,
      location: 'embedded',
      functionalRequirements: 'Normalize display mode strings',
      technicalDesign: 'Pure TS utility part',
      exampleUsage: "ViewingHelpersInline.normalizeMode('kanban')",
      dataRequirements: { mode: 'views', entities: [], queries: [] },
      properties: [],
      events: [],
      dependencies: [],
      code: `
        export type Mode = 'grid' | 'kanban' | 'pivot';
        export function normalizeMode(raw: string | undefined | null): Mode {
          if (raw === 'kanban' || raw === 'pivot') return raw;
          return 'grid';
        }
      `,
    };

    const viewerSpec: ComponentSpec = {
      name: 'DealsDisplayPanel',
      title: 'Deals Display Panel',
      description: 'TSX component consuming host displays and a pure-TS utility',
      type: 'report',
      language: 'tsx',
      erasableSyntaxOnly: true,
      location: 'embedded',
      functionalRequirements: 'Render a host KanbanBoard display',
      technicalDesign: 'Uses props.displays.KanbanBoard',
      exampleUsage: '<DealsDisplayPanel />',
      dataRequirements: { mode: 'views', entities: [], queries: [] },
      properties: [],
      events: [],
      dependencies: [
        { name: 'ViewingHelpersInline', namespace: 'Test/Utilities', location: 'embedded', language: 'ts', type: 'utility' } as ComponentSpec['dependencies'] extends Array<infer T> ? T : never,
      ],
      code: `
        function DealsDisplayPanel({ displays, components }: DealsDisplayPanelProps) {
          const mode = components.ViewingHelpersInline.normalizeMode('kanban');
          const HostKanban = displays?.KanbanBoard;
          if (!HostKanban) return <div data-mode={mode}>Unavailable</div>;
          const rows: Record<string, MJJsonValue>[] = [{ ID: '1', Name: 'Alpha', Stage: 'Open' }];
          return <HostKanban Data={rows} Config={{ groupByField: 'Stage', titleField: 'Name' }} />;
        }
      `,
    };

    const byName = new Map<string, ComponentSpec>([
      [helperSpec.name, helperSpec],
      [viewerSpec.name, viewerSpec],
    ]);
    const componentResolver = (name: string) => byName.get(name);

    for (const spec of [helperSpec, viewerSpec]) {
      const typeCheck = TypeCheckTsxComponentSpec(spec, { componentResolver });
      expect(blocking(typeCheck)).toEqual([]);

      const lint = await ComponentLinter.LintComponent(
        spec.code,
        spec.name,
        spec,
        false,
        undefined,
        false,
        { componentResolver },
      );
      expect(lint.violations.filter((v) => v.severity === 'critical' || v.severity === 'high')).toEqual([]);
      expect(lint.success).toBe(true);
    }
  });
});
