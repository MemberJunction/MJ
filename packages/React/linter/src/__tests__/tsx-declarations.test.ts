import { describe, it, expect } from 'vitest';
import {
  SimpleEntityFieldInfo,
  SimpleEntityInfo,
  SimpleQueryFieldInfo,
  type ComponentSpec,
} from '@memberjunction/interactive-component-types';
import { GenerateComponentSpecDeclarations } from '../tsx';

function createBaseTsxSpec(overrides: Partial<ComponentSpec> = {}): ComponentSpec {
  return {
    name: 'TestDashboard',
    location: 'embedded',
    description: 'Test TSX component',
    title: 'Test Dashboard',
    type: 'dashboard',
    language: 'tsx',
    erasableSyntaxOnly: true,
    code: 'function TestDashboard({ styles }: TestDashboardProps) { return <div />; }',
    functionalRequirements: 'Test requirements',
    technicalDesign: 'Test design',
    exampleUsage: '<TestDashboard />',
    ...overrides,
  };
}

describe('GenerateComponentSpecDeclarations', () => {
  it('resolves missing fieldMetadata via entityMetadataResolver callback and falls back gracefully when absent', () => {
    const spec = createBaseTsxSpec({
      dataRequirements: {
        mode: 'views',
        entities: [
          {
            name: 'Accounts',
            displayFields: ['ID', 'Name', 'CreatedAt', 'UnlistedMetaField'],
            fieldMetadata: [],
            permissionLevelNeeded: ['read'],
          },
        ],
        queries: [],
      },
    });

    const result = GenerateComponentSpecDeclarations(spec, {
      entityMetadataResolver: (entityName) => {
        if (entityName !== 'Accounts') return undefined;
        return new SimpleEntityInfo({
          Name: 'Accounts',
          Fields: [
            new SimpleEntityFieldInfo({ Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true }),
            new SimpleEntityFieldInfo({ Name: 'Name', Type: 'nvarchar', AllowsNull: false }),
            new SimpleEntityFieldInfo({ Name: 'CreatedAt', Type: 'datetime2', AllowsNull: true }),
          ],
        });
      },
    });

    expect(result.entityInterfaces).toEqual(['EntityRow_Accounts']);
    expect(result.declarations).toContain('interface EntityRow_Accounts');
    expect(result.declarations).toContain('ID: string;');
    expect(result.declarations).toContain('Name: string;');
    expect(result.declarations).toContain('CreatedAt: Date | null;');
    expect(result.declarations).toContain('UnlistedMetaField: MJRunViewCellValue;');
    expect(result.warnings.some((w) => w.includes('UnlistedMetaField'))).toBe(true);
  });

  it('enforces RunView Date vs RunQuery string wire semantics for date columns', () => {
    const spec = createBaseTsxSpec({
      dataRequirements: {
        mode: 'hybrid',
        entities: [
          {
            name: 'Deals',
            displayFields: ['ID', 'CloseDate', 'Stage'],
            fieldMetadata: [
              new SimpleEntityFieldInfo({ Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false }),
              new SimpleEntityFieldInfo({ Name: 'CloseDate', Type: 'datetime', AllowsNull: false }),
              new SimpleEntityFieldInfo({
                Name: 'Stage',
                Type: 'nvarchar',
                AllowsNull: false,
                possibleValues: ['Open', 'Won', 'Lost'],
              }),
            ],
            permissionLevelNeeded: ['read'],
          },
        ],
        queries: [
          {
            name: 'Monthly Deal Rollup',
            categoryPath: 'Sales/Metrics',
            entityNames: ['Deals'],
            fields: [
              new SimpleQueryFieldInfo({ Name: 'MonthStart', Type: 'datetime', AllowsNull: false }),
              new SimpleQueryFieldInfo({ Name: 'TotalAmount', Type: 'decimal(18,2)', AllowsNull: true }),
            ],
            parameters: [
              { name: 'SinceDate', isRequired: true, type: 'datetime' },
              { name: 'Region', isRequired: false, type: 'nvarchar' },
            ],
          },
        ],
      },
    });

    const result = GenerateComponentSpecDeclarations(spec);

    // RunView entity row: date is Date, possibleValues is literal union
    expect(result.declarations).toContain('interface EntityRow_Deals');
    expect(result.declarations).toContain('CloseDate: Date;');
    expect(result.declarations).toContain("Stage: 'Open' | 'Won' | 'Lost';");

    // RunQuery row: date is string (never Date), decimal is number | null
    expect(result.declarations).toContain('interface QueryRow_Monthly_Deal_Rollup');
    expect(result.declarations).toContain('MonthStart: string;');
    expect(result.declarations).toContain('TotalAmount: number | null;');
    expect(result.declarations).toContain('SinceDate: string;');
    expect(result.declarations).toContain('Region?: string;');
  });

  it('handles missing dependencies[].properties and resolves via componentResolver when supplied', () => {
    const untypedDep: ComponentSpec = createBaseTsxSpec({
      name: 'LegacyChild',
      properties: undefined,
      events: undefined,
    });
    const registryDepPlaceholder: ComponentSpec = createBaseTsxSpec({
      name: 'MetricCard',
      location: 'registry',
      registry: 'MJ',
      namespace: 'Core',
      properties: undefined,
    });

    const spec = createBaseTsxSpec({
      dependencies: [untypedDep, registryDepPlaceholder],
    });

    const result = GenerateComponentSpecDeclarations(spec, {
      componentResolver: (name) => {
        if (name === 'MetricCard') {
          return createBaseTsxSpec({
            name: 'MetricCard',
            properties: [{ name: 'label', description: 'Label', type: 'string', required: true }],
          });
        }
        return undefined;
      },
    });

    expect(result.dependencyInterfaces).toEqual(['ChildProps_LegacyChild', 'ChildProps_MetricCard']);
    expect(result.declarations).toContain('[propName: string]: MJChildPropValue;');
    expect(result.declarations).toContain('label: string;');
  });

  it('translates non-TS properties[].type strings, spec.typeDefinitions, and resolves prop/event collisions', () => {
    const spec = createBaseTsxSpec({
      typeDefinitions: {
        ColumnDef: {
          properties: {
            field: { type: 'string', required: true },
            align: { type: 'string', required: false, allowedValues: ['left', 'right'] },
          },
        },
        SortDir: {
          properties: {},
          allowedValues: ['asc', 'desc'],
        },
      },
      properties: [
        { name: 'columns', description: 'Grid columns', type: 'Array<ColumnDef>', required: true },
        { name: 'direction', description: 'Sort direction', type: 'SortDir', required: false },
        { name: 'items', description: 'Generic array', type: 'array', required: false },
        { name: 'metadata', description: 'Generic object', type: 'object', required: false },
        { name: 'formatter', description: 'Formatter fn', type: 'function', required: false },
        { name: 'extra', description: 'Legacy any', type: 'any', required: false },
        { name: 'onSelect', description: 'Explicit select handler', type: 'function', required: false },
      ],
      events: [
        {
          name: 'select', // Maps to onSelect -> collides with spec.properties.onSelect!
          description: 'Selection changed',
          parameters: [{ name: 'id', description: 'Row ID', type: 'string' }],
        },
        {
          name: 'rowDoubleClick',
          description: 'Row double clicked',
          parameters: [{ name: 'index', description: 'Row index', type: 'number' }],
        },
      ],
    });

    const result = GenerateComponentSpecDeclarations(spec);

    expect(result.declarations).toContain('interface ColumnDef');
    expect(result.declarations).toContain("align?: 'left' | 'right';");
    expect(result.declarations).toContain("type SortDir = 'asc' | 'desc';");
    expect(result.declarations).toContain('columns: Array<ColumnDef>;');
    expect(result.declarations).toContain('direction?: SortDir;');
    expect(result.declarations).toContain('items?: readonly MJJsonValue[];');
    expect(result.declarations).toContain('metadata?: Record<string, MJJsonValue>;');
    expect(result.declarations).toContain('formatter?: MJComponentCallbackFn;');
    expect(result.declarations).toContain('extra?: MJJsonValue;');
    expect(result.declarations).toContain('onRowDoubleClick?: (index: number) => void;');
    expect(result.warnings.some((w) => w.includes('collides'))).toBe(true);
    // Ensure zero `any` leaked into generated declarations
    expect(result.declarations).not.toMatch(/:\s*any\b/);
  });

  it('maps dataRequirements.operations and remoteOperations into strongly-typed utilities.ops', () => {
    const defaultDenySpec = createBaseTsxSpec();
    const denyResult = GenerateComponentSpecDeclarations(defaultDenySpec);
    expect(denyResult.operationKeys).toEqual([]);
    expect(denyResult.declarations).toContain('Execute(operationKey: never');

    const allowedSpec = createBaseTsxSpec({
      dataRequirements: {
        mode: 'views',
        entities: [],
        queries: [],
        operations: [
          {
            operationKey: 'Tasks.Reassign',
            executionMode: 'Sync',
            inputSchema: {
              type: 'object',
              required: ['taskId', 'assigneeId'],
              properties: {
                taskId: { type: 'string' },
                assigneeId: { type: 'string' },
                priority: { type: 'number' },
              },
            },
          },
        ],
        remoteOperations: [
          {
            operationKey: 'Reports.ExportPdf',
            executionMode: 'LongRunning',
          },
        ],
      } as ComponentSpec['dataRequirements'],
    });

    const allowedResult = GenerateComponentSpecDeclarations(allowedSpec);
    expect(allowedResult.operationKeys).toEqual(['Tasks.Reassign', 'Reports.ExportPdf']);
    expect(allowedResult.declarations).toContain("operationKey: 'Tasks.Reassign'");
    expect(allowedResult.declarations).toContain('taskId: string; assigneeId: string; priority?: number');
    expect(allowedResult.declarations).toContain("operationKey: 'Reports.ExportPdf'");
  });

  it('isolates props.primitives: UIPrimitiveRegistry from user props.components', () => {
    const spec = createBaseTsxSpec({
      dependencies: [
        createBaseTsxSpec({
          name: 'Card', // Intentional name collision with primitive Card
          properties: [{ name: 'customTitle', description: 'Custom card title', type: 'string', required: true }],
        }),
      ],
    });

    const result = GenerateComponentSpecDeclarations(spec);

    expect(result.declarations).toContain('primitives: UIPrimitiveRegistry;');
    expect(result.declarations).toContain('readonly Card: MJComponentType<CardProps>;');
    expect(result.declarations).toContain('readonly Card: MJComponentType<ChildProps_Card>;');
  });

  it('produces identical contractHash for equivalent specs and changes hash when contract changes', () => {
    const specA = createBaseTsxSpec();
    const specB = createBaseTsxSpec({
      properties: [{ name: 'titleText', description: 'Title', type: 'string', required: true }],
    });

    const hash1 = GenerateComponentSpecDeclarations(specA).contractHash;
    const hash2 = GenerateComponentSpecDeclarations(specA).contractHash;
    const hash3 = GenerateComponentSpecDeclarations(specB).contractHash;

    expect(hash1).toMatch(/^[a-f0-9]{64}$/);
    expect(hash1).toBe(hash2);
    expect(hash1).not.toBe(hash3);
  });

  it('protects reserved host prop "data" from spec.properties overrides and warns on collision', () => {
    const spec = createBaseTsxSpec({
      properties: [
        { name: 'data', description: 'Attempted override', type: 'string', required: true },
        { name: 'utilities', description: 'Attempted utilities override', type: 'number', required: false },
      ],
    });

    const result = GenerateComponentSpecDeclarations(spec);

    expect(result.declarations).toContain('data?: Record<string, MJJsonValue>;');
    expect(result.declarations).not.toContain('data: string;');
    expect(result.warnings.some((w) => w.includes('"data"') && w.includes('reserved host prop'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('"utilities"') && w.includes('reserved host prop'))).toBe(true);
  });

  it('resolves entity fieldMetadata case-insensitively with a warning instead of downgrading to MJRunViewCellValue', () => {
    const spec = createBaseTsxSpec({
      dataRequirements: {
        mode: 'views',
        entities: [
          {
            name: 'Deals',
            displayFields: ['id', 'orderDate', 'STAGE'],
            fieldMetadata: [
              new SimpleEntityFieldInfo({ Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false }),
              new SimpleEntityFieldInfo({ Name: 'OrderDate', Type: 'datetime2', AllowsNull: false }),
              new SimpleEntityFieldInfo({
                Name: 'Stage',
                Type: 'nvarchar',
                AllowsNull: false,
                possibleValues: ['Open', 'Closed'],
              }),
            ],
            permissionLevelNeeded: ['read'],
          },
        ],
        queries: [],
      },
    });

    const result = GenerateComponentSpecDeclarations(spec);

    expect(result.declarations).toContain('id: string;');
    expect(result.declarations).toContain('orderDate: Date;');
    expect(result.declarations).toContain("STAGE: 'Open' | 'Closed';");
    expect(result.declarations).not.toContain('id: MJRunViewCellValue');
    expect(result.declarations).not.toContain('orderDate: MJRunViewCellValue');
    expect(result.declarations).not.toContain('STAGE: MJRunViewCellValue');
    expect(result.warnings.some((w) => w.includes('orderDate') && w.includes('OrderDate'))).toBe(true);
  });

  it('emits a warning when spec.dependencies contains duplicate dependency names', () => {
    const childA = createBaseTsxSpec({
      name: 'DupChild',
      properties: [{ name: 'firstProp', description: 'First', type: 'string', required: true }],
    });
    const childB = createBaseTsxSpec({
      name: 'DupChild',
      properties: [{ name: 'secondProp', description: 'Second', type: 'number', required: true }],
    });

    const spec = createBaseTsxSpec({
      dependencies: [childA, childB],
    });

    const result = GenerateComponentSpecDeclarations(spec);

    expect(result.dependencyInterfaces).toEqual(['ChildProps_DupChild']);
    expect(result.declarations).toContain('firstProp: string;');
    expect(result.declarations).not.toContain('secondProp');
    expect(result.warnings.some((w) => w.includes('Duplicate dependency "DupChild"'))).toBe(true);
  });

  it('trims leading and trailing underscores in linear time without ReDoS backtracking on adversarial identifier names', () => {
    const longPrefix = '_'.repeat(50_000);
    const longSuffix = '_'.repeat(50_000);
    const adversarialSpec = createBaseTsxSpec({
      name: `${longPrefix}MyDashboard${longSuffix}`,
      dataRequirements: {
        mode: 'views',
        entities: [
          {
            name: `${longPrefix}123Entity${longSuffix}`,
            displayFields: ['ID'],
            fieldMetadata: [new SimpleEntityFieldInfo({ Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false })],
            permissionLevelNeeded: ['read'],
          },
          {
            name: `${longPrefix}!@#${longSuffix}`,
            displayFields: ['ID'],
            fieldMetadata: [new SimpleEntityFieldInfo({ Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false })],
            permissionLevelNeeded: ['read'],
          },
        ],
        queries: [],
      },
    });

    const startedAt = performance.now();
    const result = GenerateComponentSpecDeclarations(adversarialSpec);
    const elapsedMs = performance.now() - startedAt;

    expect(result.componentInterfaceName).toBe('MyDashboardProps');
    expect(result.entityInterfaces).toEqual(['EntityRow_EntityRow_123Entity', 'EntityRow_Anonymous']);
    expect(elapsedMs).toBeLessThan(1000);
  });

  it('emits MJOpenUserViewOptions, MJComponentViewingUtilities, and exact TS utility dependency declarations', () => {
    const utilityDep: ComponentSpec = {
      name: 'ViewingQueryHelpers',
      title: 'Viewing Query Helpers',
      description: 'Pure-TS viewing query utilities',
      type: 'utility',
      language: 'ts',
      location: 'embedded',
      functionalRequirements: 'Query helpers',
      technicalDesign: 'Pure TypeScript',
      exampleUsage: 'ViewingQueryHelpers.computeCount([1, 2])',
      code: `
        export interface CountSummary {
          Total: number;
          Label: string;
        }
        export const DEFAULT_PAGE_LIMIT = 50;
        export function summarizeItems(items: readonly string[], prefix?: string): CountSummary {
          return { Total: items.length, Label: prefix ?? 'Items' };
        }
      `,
      dataRequirements: { mode: 'views', entities: [], queries: [] },
    };

    const parentSpec = createBaseTsxSpec({
      dependencies: [utilityDep],
    });

    const result = GenerateComponentSpecDeclarations(parentSpec);
    expect(result.declarations).toContain('OpenUserView?: (options: MJOpenUserViewOptions) => void;');
    expect(result.declarations).toContain('readonly views?: MJComponentViewingUtilities;');
    expect(result.declarations).toContain('declare namespace MJUtil_ViewingQueryHelpers');
    expect(result.declarations).toContain('export interface CountSummary');
    expect(result.declarations).toContain('export const DEFAULT_PAGE_LIMIT: number;');
    expect(result.declarations).toContain(
      'export function summarizeItems(items: readonly string[], prefix?: string): CountSummary;'
    );
    expect(result.declarations).toContain('readonly ViewingQueryHelpers: typeof MJUtil_ViewingQueryHelpers;');
    expect(result.declarations).toContain('declare const ViewingQueryHelpers: typeof MJUtil_ViewingQueryHelpers;');
  });
});
