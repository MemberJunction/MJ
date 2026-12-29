import { describe, it, expect } from 'vitest';
import {
  SimpleEntityFieldInfo,
  SimpleEntityInfo,
  SimpleQueryFieldInfo,
  type ComponentSpec,
} from '@memberjunction/interactive-component-types';
import { TypeCheckTsxComponentSpec } from '../tsx';

function makeTsxSpec(code: string, overrides: Partial<ComponentSpec> = {}): ComponentSpec {
  return {
    name: 'DealBoard',
    location: 'embedded',
    description: 'Deal board component',
    title: 'Deal Board',
    type: 'dashboard',
    language: 'tsx',
    erasableSyntaxOnly: true,
    code,
    functionalRequirements: 'Render deals',
    technicalDesign: 'TSX dashboard',
    exampleUsage: '<DealBoard />',
    dataRequirements: {
      mode: 'hybrid',
      entities: [
        {
          name: 'Deals',
          displayFields: ['ID', 'Name', 'CloseDate', 'Stage', 'Amount'],
          filterFields: ['Stage'],
          sortFields: ['CloseDate'],
          fieldMetadata: [
            new SimpleEntityFieldInfo({ Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true }),
            new SimpleEntityFieldInfo({ Name: 'Name', Type: 'nvarchar', AllowsNull: false }),
            new SimpleEntityFieldInfo({ Name: 'CloseDate', Type: 'datetime2', AllowsNull: true }),
            new SimpleEntityFieldInfo({
              Name: 'Stage',
              Type: 'nvarchar',
              AllowsNull: false,
              possibleValues: ['Lead', 'Qualified', 'Closed'],
            }),
            new SimpleEntityFieldInfo({ Name: 'Amount', Type: 'decimal(18,2)', AllowsNull: false }),
          ],
          permissionLevelNeeded: ['read'],
        },
      ],
      queries: [
        {
          name: 'Deal Summary',
          categoryPath: 'Sales',
          entityNames: ['Deals'],
          fields: [
            new SimpleQueryFieldInfo({ Name: 'PeriodDate', Type: 'datetime', AllowsNull: false }),
            new SimpleQueryFieldInfo({ Name: 'DealCount', Type: 'int', AllowsNull: false }),
          ],
          parameters: [{ name: 'MinAmount', isRequired: false, type: 'decimal' }],
        },
      ],
      operations: [
        {
          operationKey: 'Deals.Archive',
          executionMode: 'Sync',
          inputSchema: {
            type: 'object',
            required: ['dealId'],
            properties: {
              dealId: { type: 'string' },
            },
          },
        },
      ],
    },
    dependencies: [
      {
        name: 'DealBadge',
        location: 'embedded',
        description: 'Badge child',
        title: 'Deal Badge',
        type: 'widget',
        code: '',
        functionalRequirements: '',
        technicalDesign: '',
        exampleUsage: '<DealBadge label="Won" />',
        properties: [
          { name: 'label', description: 'Badge text', type: 'string', required: true },
          { name: 'count', description: 'Optional count', type: 'number', required: false },
        ],
        events: [],
      },
    ],
    events: [
      {
        name: 'dealSelected',
        description: 'Fired when a deal is selected',
        parameters: [{ name: 'dealId', description: 'Deal ID', type: 'string' }],
      },
    ],
    ...overrides,
  };
}

describe('TypeCheckTsxComponentSpec (Gate G8)', () => {
  it('passes a well-typed TSX component using RunView Dates, RunQuery string dates, ops, primitives, and child props', () => {
    const spec = makeTsxSpec(`
      function DealBoard({ utilities, styles, callbacks, primitives, components, onDealSelected }: DealBoardProps) {
        const [rows, setRows] = useState<EntityRow_Deals[]>([]);
        const [summaryDate, setSummaryDate] = useState<string>('');

        useEffect(() => {
          let active = true;
          const load = async () => {
            const rvRes = await utilities.rv.RunView({
              EntityName: 'Deals',
              Fields: ['ID', 'Name', 'CloseDate', 'Stage', 'Amount'],
            });
            if (active && rvRes.Success) {
              setRows(rvRes.Results);
            }
            const rqRes = await utilities.rq.RunQuery({
              QueryName: 'Deal Summary',
              Parameters: { MinAmount: 100 },
            });
            if (active && rqRes.Success && rqRes.Results.length > 0) {
              setSummaryDate(rqRes.Results[0].PeriodDate.slice(0, 10));
            }
          };
          void load();
          return () => { active = false; };
        }, []);

        const handleArchive = async (dealId: string) => {
          await utilities.ops.Execute('Deals.Archive', { dealId });
          onDealSelected?.(dealId);
          if (callbacks.NotifyEvent) {
            await callbacks.NotifyEvent('archived', { dealId });
          }
        };

        const { Surface, Badge } = primitives;
        const { DealBadge } = components;

        return (
          <Surface Level="base" Padding="md">
            <div style={{ color: styles.colors.text, padding: styles.spacing.md }}>
              <span>{summaryDate}</span>
              {rows.map((row) => (
                <div key={row.ID} onClick={() => { void handleArchive(row.ID); }}>
                  <span>{row.Name}</span>
                  <span>{row.CloseDate ? row.CloseDate.toISOString() : 'TBD'}</span>
                  <Badge Tone={row.Stage === 'Closed' ? 'success' : 'info'}>{row.Stage}</Badge>
                  <DealBadge label={row.Name} count={row.Amount} />
                </div>
              ))}
            </div>
          </Surface>
        );
      }
    `);

    const result = TypeCheckTsxComponentSpec(spec);

    expect(result.diagnostics).toEqual([]);
    expect(result.valid).toBe(true);
    expect(result.passed).toBe(true);
    expect(result.erasableSyntaxOnly).toBe(true);
    expect(result.contractHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('catches wrong field names and undeclared entity fields', () => {
    const spec = makeTsxSpec(
      `
      function DealBoard({ utilities }: DealBoardProps) {
        const load = async () => {
          const res = await utilities.rv.RunView({ EntityName: 'Deals' });
          const r = res.Results[0];
          return r.NonExistentField + r.SecretMargin;
        };
        return <div>{typeof load}</div>;
      }
      `,
      {
        dataRequirements: {
          mode: 'views',
          entities: [
            {
              name: 'Deals',
              displayFields: ['ID', 'Name'],
              fieldMetadata: [
                new SimpleEntityFieldInfo({ Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false }),
                new SimpleEntityFieldInfo({ Name: 'Name', Type: 'nvarchar', AllowsNull: false }),
              ],
              permissionLevelNeeded: ['read'],
            },
          ],
          queries: [],
        },
      },
    );

    const result = TypeCheckTsxComponentSpec(spec, {
      entityMetadata: [
        new SimpleEntityInfo({
          Name: 'Deals',
          Fields: [
            new SimpleEntityFieldInfo({ Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false }),
            new SimpleEntityFieldInfo({ Name: 'Name', Type: 'nvarchar', AllowsNull: false }),
            new SimpleEntityFieldInfo({ Name: 'SecretMargin', Type: 'decimal', AllowsNull: false }),
          ],
        }),
      ],
    });

    expect(result.passed).toBe(false);
    expect(result.diagnostics.some((d) => d.message.includes('NonExistentField'))).toBe(true);
    expect(result.diagnostics.some((d) => d.message.includes('SecretMargin'))).toBe(true);
  });

  it('catches unguarded nullable dates on RunView rows and enforces string dates on RunQuery rows', () => {
    const nullableDateSpec = makeTsxSpec(`
      function DealBoard({ utilities }: DealBoardProps) {
        const load = async () => {
          const res = await utilities.rv.RunView({ EntityName: 'Deals' });
          return res.Results[0].CloseDate.getFullYear();
        };
        return <div>{typeof load}</div>;
      }
    `);
    const nullableRes = TypeCheckTsxComponentSpec(nullableDateSpec);
    expect(nullableRes.passed).toBe(false);
    expect(nullableRes.diagnostics.some((d) => d.message.includes('null'))).toBe(true);

    const queryDateAsDateSpec = makeTsxSpec(`
      function DealBoard({ utilities }: DealBoardProps) {
        const load = async () => {
          const res = await utilities.rq.RunQuery({ QueryName: 'Deal Summary' });
          return res.Results[0].PeriodDate.getFullYear();
        };
        return <div>{typeof load}</div>;
      }
    `);
    const queryDateRes = TypeCheckTsxComponentSpec(queryDateAsDateSpec);
    expect(queryDateRes.passed).toBe(false);
    expect(queryDateRes.diagnostics.some((d) => d.message.includes('getFullYear'))).toBe(true);
  });

  it('catches invalid union values on entity fields', () => {
    const spec = makeTsxSpec(`
      function DealBoard({ utilities }: DealBoardProps) {
        const check = async () => {
          const res = await utilities.rv.RunView({ EntityName: 'Deals' });
          return res.Results[0].Stage === 'InvalidStageName';
        };
        return <div>{typeof check}</div>;
      }
    `);
    const result = TypeCheckTsxComponentSpec(spec);
    expect(result.passed).toBe(false);
    expect(result.diagnostics.some((d) => d.code === 2367)).toBe(true);
  });

  it('catches wrong child props on dependency components', () => {
    const spec = makeTsxSpec(`
      function DealBoard({ components }: DealBoardProps) {
        const { DealBadge } = components;
        return <DealBadge count="not-a-number" unknownProp={true} />;
      }
    `);
    const result = TypeCheckTsxComponentSpec(spec);
    expect(result.passed).toBe(false);
    expect(result.diagnostics.length).toBeGreaterThan(0);
  });

  it('catches unguarded optional callbacks and optional events', () => {
    const spec = makeTsxSpec(`
      function DealBoard({ callbacks, onDealSelected }: DealBoardProps) {
        const trigger = () => {
          onDealSelected('deal-1');
          return callbacks.NotifyEvent('selected', { id: 'deal-1' });
        };
        return <div onClick={trigger} />;
      }
    `);
    const result = TypeCheckTsxComponentSpec(spec);
    expect(result.passed).toBe(false);
    expect(result.diagnostics.filter((d) => d.message.includes('undefined')).length).toBeGreaterThanOrEqual(2);
  });

  it('catches invalid style tokens via strict MJComponentStyles', () => {
    const spec = makeTsxSpec(`
      function DealBoard({ styles }: DealBoardProps) {
        return <div style={{ color: styles.colors.nonExistentToken, margin: styles.spacing.giant }} />;
      }
    `);
    const result = TypeCheckTsxComponentSpec(spec);
    expect(result.passed).toBe(false);
    expect(result.diagnostics.some((d) => d.message.includes('nonExistentToken'))).toBe(true);
    expect(result.diagnostics.some((d) => d.message.includes('giant'))).toBe(true);
  });

  it('rejects unlisted utilities.ops operations and invalid input payloads', () => {
    const spec = makeTsxSpec(`
      function DealBoard({ utilities }: DealBoardProps) {
        const run = async () => {
          await utilities.ops.Execute('Users.DeleteAll', {});
          await utilities.ops.Execute('Deals.Archive', { wrongKey: 123 });
        };
        return <div>{typeof run}</div>;
      }
    `);
    const result = TypeCheckTsxComponentSpec(spec);
    expect(result.passed).toBe(false);
    expect(result.diagnostics.length).toBeGreaterThanOrEqual(2);
  });

  it('enforces erasableSyntaxOnly without duplicate diagnostics for enum, namespace, parameter properties, and decorators', () => {
    const spec = makeTsxSpec(`
      enum DealStatus { Open = 1 }
      namespace Helpers { export const x = 1; }
      class Model { constructor(public id: string) {} }
      function dec(_target: object) { return undefined; }
      @dec
      class Decorated {}
      function DealBoard({}: DealBoardProps) {
        return <div>{DealStatus.Open + Helpers.x + new Model('1').id + String(Boolean(Decorated))}</div>;
      }
    `);
    const result = TypeCheckTsxComponentSpec(spec);
    expect(result.passed).toBe(false);
    const erasableDiagnostics = result.diagnostics.filter((d) => d.category === 'erasable-syntax');
    // Exactly 1 diagnostic per construct: enum (line 2), namespace (line 3), parameter-property (line 4), decorator (line 6)
    expect(erasableDiagnostics.length).toBe(4);
    expect(erasableDiagnostics.map((d) => d.line)).toEqual([2, 3, 4, 6]);
  });

  it('stamps a deterministic Gate G8 contractHash across runs and updates when code or spec changes', () => {
    const code = 'function DealBoard({ styles }: DealBoardProps) { return <div style={{ color: styles.colors.text }} />; }';
    const spec1 = makeTsxSpec(code);
    const spec2 = makeTsxSpec(code);
    const specModified = makeTsxSpec(`${code} `);

    const r1 = TypeCheckTsxComponentSpec(spec1);
    const r2 = TypeCheckTsxComponentSpec(spec2);
    const r3 = TypeCheckTsxComponentSpec(specModified);

    expect(r1.passed).toBe(true);
    expect(r1.contractHash).toBe(r2.contractHash);
    expect(r1.contractHash).not.toBe(r3.contractHash);
  });

  it('type-checks standalone pure-TS utility specs (language: "ts") and parent consumption of utility exports, utilities.views, and callbacks.OpenUserView', () => {
    const utilityCode = `
      export interface SummaryMetric {
        Count: number;
        Total: number;
      }

      export function computeSummary(values: readonly number[]): SummaryMetric {
        return {
          Count: values.length,
          Total: values.reduce((acc, v) => acc + v, 0),
        };
      }
    `;

    const utilitySpec: ComponentSpec = {
      name: 'ViewingQueryHelpers',
      title: 'Viewing Query Helpers',
      description: 'Pure-TS helpers',
      type: 'utility',
      language: 'ts',
      location: 'embedded',
      functionalRequirements: 'Pure helpers',
      technicalDesign: 'Pure TS',
      exampleUsage: 'computeSummary([1, 2])',
      code: utilityCode,
      dataRequirements: { mode: 'views', entities: [], queries: [] },
    };

    const utilCheck = TypeCheckTsxComponentSpec(utilitySpec);
    expect(utilCheck.passed).toBe(true);

    const parentValid = makeTsxSpec(
      `
      function DealBoard({ components, utilities, callbacks }: DealBoardProps) {
        const { computeSummary } = components.ViewingQueryHelpers;
        const summary = computeSummary([10, 20]);
        const openView = () => callbacks.OpenUserView?.({ viewName: 'Active Deals', entityName: 'Deals' });
        const loadView = async () => utilities.views?.GetView({ viewName: 'Active Deals', entityName: 'Deals' });
        return <div onClick={openView} data-count={summary.Count}>{typeof loadView}</div>;
      }
    `,
      { dependencies: [utilitySpec] },
    );
    const parentValidRes = TypeCheckTsxComponentSpec(parentValid);
    expect(parentValidRes.passed).toBe(true);

    const parentInvalid = makeTsxSpec(
      `
      function DealBoard({ components }: DealBoardProps) {
        const bad = components.ViewingQueryHelpers.computeSummary(['not-a-number']);
        return <div>{bad.Count}</div>;
      }
    `,
      { dependencies: [utilitySpec] },
    );
    const parentInvalidRes = TypeCheckTsxComponentSpec(parentInvalid);
    expect(parentInvalidRes.passed).toBe(false);
    expect(parentInvalidRes.diagnostics.some((d) => d.code === 2322)).toBe(true);
  });
});
