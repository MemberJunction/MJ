import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import { MJViewTypeEntity, type MJUserViewEntity_IColumnFormat } from '@memberjunction/core-entities';
import {
  AggregateField,
  AggregateFieldName,
  BaseViewTypeMetadataDescriptor,
  BuildCompositeKey,
  BuildPkString,
  BuildUsablePkString,
  CanonicalizeColumnFields,
  CardTemplateEngine,
  ColumnLayoutCore,
  ComputeFieldsList,
  ExportColumnTypeForSQLType,
  FieldFormatterCore,
  HighlightUtil,
  PillColorUtil,
  ViewTypeRegistryCore,
} from '../index.js';

class MockViewTypeDescriptor extends BaseViewTypeMetadataDescriptor {
  readonly Name: string;
  readonly DisplayName: string;
  readonly Icon: string;
  private readonly supportedEntity: string | null;

  constructor(name: string, supportedEntity: string | null = null) {
    super();
    this.Name = name;
    this.DisplayName = name;
    this.Icon = 'fa-solid fa-table';
    this.supportedEntity = supportedEntity;
  }

  public override IsAvailableFor(entity: EntityInfo): boolean {
    return this.supportedEntity == null || entity.Name === this.supportedEntity;
  }
}

describe('Zero framework coupling guard (@memberjunction/viewing-core L0 runtime)', () => {
  it('contains zero @angular/* or react imports anywhere in src/', () => {
    const srcRoot = path.resolve(import.meta.dirname, '..');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          walk(path.join(dir, entry.name));
        } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
          files.push(path.join(dir, entry.name));
        }
      }
    };
    walk(srcRoot);
    expect(files.length).toBeGreaterThan(10);

    for (const filePath of files) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content).not.toMatch(/from\s+['"]@angular\//);
      expect(content).not.toMatch(/from\s+['"]react['"]/);
    }
  });
});

function makeViewTypeRow(id: string, driverClass: string, isActive: boolean): MJViewTypeEntity {
  const entityInfo = new EntityInfo({ ID: 'vt-entity', Name: 'MJ: View Types' });
  Object.defineProperty(entityInfo, 'Fields', {
    value: [
      new EntityFieldInfo({ ID: 'vt-f1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }),
      new EntityFieldInfo({ ID: 'vt-f2', Name: 'DriverClass', Type: 'nvarchar' }),
      new EntityFieldInfo({ ID: 'vt-f3', Name: 'IsActive', Type: 'bit' }),
    ],
    configurable: true,
  });
  const row = new MJViewTypeEntity(entityInfo);
  row.ID = id;
  row.DriverClass = driverClass;
  row.IsActive = isActive;
  return row;
}

describe('ViewTypeRegistryCore', () => {
  it('filters view type rows using descriptor IsAvailableFor() and ignores inactive rows', () => {
    const orders = new EntityInfo({ ID: 'e-orders', Name: 'Orders' });
    const rows: MJViewTypeEntity[] = [
      makeViewTypeRow('1', 'Grid', true),
      makeViewTypeRow('2', 'DealsOnly', true),
      makeViewTypeRow('3', 'Grid', false),
    ];
    const resolver = (driverClass: string) =>
      driverClass === 'Grid'
        ? new MockViewTypeDescriptor('Grid', null)
        : new MockViewTypeDescriptor('DealsOnly', 'Deals');

    const available = ViewTypeRegistryCore.ResolveAvailableRows(rows, orders, resolver);
    expect(available).toHaveLength(1);
    expect(available[0].Descriptor.Name).toBe('Grid');
    expect(ViewTypeRegistryCore.ResolveAvailableRows(rows, null, resolver)).toEqual([]);
  });

  it('PrepareAvailabilityData deduplicates by DriverClass and isolates failing preload hooks', async () => {
    let calls = 0;
    const okDescriptor = new MockViewTypeDescriptor('Grid', null);
    okDescriptor.EnsureAvailabilityData = async () => {
      calls++;
    };
    const failingDescriptor = new MockViewTypeDescriptor('Broken', null);
    failingDescriptor.EnsureAvailabilityData = async () => {
      throw new Error('preload failed');
    };

    const rows: MJViewTypeEntity[] = [
      makeViewTypeRow('1', 'Grid', true),
      makeViewTypeRow('2', 'Grid', true),
      makeViewTypeRow('3', 'Broken', true),
    ];
    const resolver = (dc: string) => (dc === 'Grid' ? okDescriptor : failingDescriptor);

    await expect(ViewTypeRegistryCore.PrepareAvailabilityData(rows, resolver)).resolves.toBeUndefined();
    expect(calls).toBe(1);
  });
});

describe('FieldFormatterCore & ColumnLayoutCore & CardTemplateEngine', () => {
  it('uses one formatter per live numeric column and invalidates all editable number settings', () => {
    const format: MJUserViewEntity_IColumnFormat = { type: 'number', decimals: 1 };
    const price: MJUserViewEntity_IColumnFormat = { type: 'currency', currencyCode: 'EUR' };
    const render = (cfg: MJUserViewEntity_IColumnFormat) =>
      FieldFormatterCore.FormatWithCustomFormat(1234.5, cfg, { Type: 'decimal' });
    const NativeNumberFormat = Intl.NumberFormat;
    const created = vi.spyOn(Intl, 'NumberFormat').mockImplementation(function(locales, options) {
      return new NativeNumberFormat(locales, options);
    });
    try {
      for (let i = 0; i < 3; i++) {
        expect(render(format)).toBe('1,234.5');
        expect(render(price)).toBe('€1,234.50');
      }
      expect(created).toHaveBeenCalledTimes(2);
      price.currencyCode = 'USD';
      expect(render(price)).toBe('$1,234.50');
      format.thousandsSeparator = false;
      expect(render(format)).toBe('1234.5');
      format.decimals = 2;
      expect(render(format)).toBe('1234.50');
      format.type = 'percent';
      expect(render(format)).toBe('1,234.50%');
      format.type = 'currency';
      format.currencyCode = '$';
      expect(() => render(format)).toThrow(RangeError);
      format.currencyCode = 'USD';
      expect(render(format)).toBe('$1,234.50');
    } finally {
      created.mockRestore();
    }
  });

  it('formats date-only fields, currency, percentages, and text styles cleanly', () => {
    const dateField = { Name: 'DueDate', Type: 'date', IsPrimaryKey: false } as Pick<EntityFieldInfo, 'Name' | 'Type' | 'IsPrimaryKey'>;
    expect(FieldFormatterCore.FormatDefaultDate('2026-03-05T00:00:00.000Z', dateField, false)).toBe('2026-03-05');
    expect(FieldFormatterCore.FormatDisplayValue(true, { Name: 'Active', Type: 'bit', IsPrimaryKey: false })).toBe('Yes');
    expect(FieldFormatterCore.FormatDisplayValue(1250, { Name: 'TotalAmount', Type: 'money', IsPrimaryKey: false }, { Locale: 'en-US' })).toBe('$1,250');
    expect(FieldFormatterCore.FormatWithCustomFormat(25, { type: 'percent', decimals: 1 }, { Type: 'decimal' })).toBe('25.0%');
    expect(FieldFormatterCore.FormatCompactNumber(1_500_000, 'Revenue')).toBe('1.5M');
    expect(FieldFormatterCore.BuildCssStyle({ color: 'var(--mj-status-success)', bold: true })).toContain('font-weight: bold');
    expect(FieldFormatterCore.BuildStyleObject({ color: 'var(--mj-status-success)', bold: true })).toEqual({
      fontWeight: 'bold',
      color: 'var(--mj-status-success)',
    });
  });

  it('sorts columns by importance, respects FLS on sort fields, and generates card templates', () => {
    const fields: EntityFieldInfo[] = [
      new EntityFieldInfo({ Name: 'ID', DisplayName: 'ID', IsPrimaryKey: true, SQLFullType: 'uniqueidentifier', Sequence: 1, DefaultInView: false, TSType: 'string', Type: 'uniqueidentifier', Length: 16 }),
      new EntityFieldInfo({ Name: 'Amount', DisplayName: 'Amount', IsPrimaryKey: false, Sequence: 2, DefaultInView: true, TSType: 'number', Type: 'decimal', Length: 8 }),
      new EntityFieldInfo({ Name: 'Name', DisplayName: 'Account Name', IsNameField: true, IsPrimaryKey: false, Sequence: 3, DefaultInView: true, TSType: 'string', Type: 'nvarchar', Length: 200 }),
      new EntityFieldInfo({ Name: 'Status', DisplayName: 'Status', IsPrimaryKey: false, Sequence: 4, DefaultInView: true, TSType: 'string', Type: 'nvarchar', Length: 50 }),
    ];
    const entity = new EntityInfo({ ID: 'e-1', Name: 'Accounts' });
    Object.defineProperty(entity, 'Fields', { value: fields, configurable: true });
    entity.EnableFieldLevelSecurity = true;
    entity.GetDeniedReadFields = () => new Set(['amount']);

    const sorted = ColumnLayoutCore.SortFieldsByImportance(fields.filter(ColumnLayoutCore.ShouldShowField));
    expect(sorted[0].Name).toBe('Name');
    const filteredSorts = ColumnLayoutCore.FilterToSortableFields(
      [{ field: 'Name' }, { field: 'Amount' }],
      entity,
      { ID: 'u' } as UserInfo,
      (s) => s.field
    );
    expect(filteredSorts).toEqual([{ field: 'Name' }]);

    const template = CardTemplateEngine.GenerateTemplate(entity);
    expect(template?.titleFields).toContain('Name');
    expect(template?.subtitleField).toBe('Status');
    expect(CardTemplateEngine.GetInitials('Acme Holdings')).toBe('AH');
    expect(CardTemplateEngine.ComputeRecordColor('123')).toMatch(/^var\(--mj-/);
  });
});

describe('Record, Highlight, Export, Aggregate, and PillColor utilities', () => {
  it('computes composite keys, FLS-safe Fields list, highlights, export types, and pill colors', () => {
    const entity = new EntityInfo({ ID: 'e-rec', Name: 'Invoices' });
    Object.defineProperty(entity, 'Fields', {
      value: [
        new EntityFieldInfo({ Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }),
        new EntityFieldInfo({ Name: 'Title', IsPrimaryKey: false, DefaultInView: true, Type: 'nvarchar' }),
        new EntityFieldInfo({ Name: 'Amount', IsPrimaryKey: false, DefaultInView: true, Type: 'decimal' }),
        new EntityFieldInfo({ Name: 'Photo', IsPrimaryKey: false, Type: 'varbinary', SQLFullType: 'varbinary(max)' }),
      ],
      configurable: true,
    });

    const ck = BuildCompositeKey({ ID: 'abc-123' }, entity);
    expect(ck.KeyValuePairs[0]).toEqual({ FieldName: 'ID', Value: 'abc-123' });
    expect(BuildPkString({ ID: 'abc-123' }, entity)).toBe('ID|abc-123');
    expect(BuildUsablePkString({ ID: 'abc-123' }, entity)).toBe('ID|abc-123');

    const fields = ComputeFieldsList(entity, { columnSettings: [{ Name: 'Title', hidden: false }] }, ['Title', 'Photo']);
    expect(fields).toContain('ID');
    expect(fields).toContain('Title');
    expect(fields).toContain('Photo');
    expect(CanonicalizeColumnFields(entity, [{ field: 'title' }])).toEqual([{ field: 'Title' }]);

    expect(HighlightUtil.Matches('Acme Corp', '%Corp')).toBe(true);
    expect(HighlightUtil.Highlight('Acme <Corp>', 'Acme', true)).toContain('&lt;Corp&gt;');
    expect(AggregateFieldName({ expression: 'SUM(Amount)', column: 'Amount' })).toBe('Amount');
    expect(AggregateField({ expression: 'SUM(Amount)', column: 'Title' }, entity)?.Name).toBe('Amount');
    expect(ExportColumnTypeForSQLType('datetime')).toBe('date');
    expect(ExportColumnTypeForSQLType('date')).toBe('dateonly');
    expect(PillColorUtil.GetColorType('Approved')).toBe('success');
    expect(PillColorUtil.GetColorType('Failed')).toBe('danger');
  });
});
