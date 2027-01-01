import { describe, expect, it, vi } from 'vitest';
import { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import { VIEW_TYPE_CONFIG_SCHEMAS } from '../types/view-config-schemas.js';
import {
  CollectUniversalSettingsRequiredFields,
  ExtractOrderByFieldNames,
  NormalizeAndFilterProjectedFields,
  ResolveViewTypeRequiredFields,
} from './view-type-required-fields.util.js';

function makeOrderHeadersEntity(options?: {
  compositePk?: boolean;
  deniedRead?: string[];
}): EntityInfo {
  const pkFields = options?.compositePk
    ? [
        new EntityFieldInfo({ ID: 'PK1', Name: 'TenantID', Type: 'uniqueidentifier', IsPrimaryKey: true }),
        new EntityFieldInfo({ ID: 'PK2', Name: 'OrderID', Type: 'uniqueidentifier', IsPrimaryKey: true }),
      ]
    : [
        new EntityFieldInfo({ ID: 'PK1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }),
      ];

  const fields: EntityFieldInfo[] = [
    ...pkFields,
    new EntityFieldInfo({ ID: 'F1', Name: 'OrderNumber', Type: 'nvarchar', IsNameField: true, DefaultInView: true }),
    new EntityFieldInfo({ ID: 'F2', Name: 'OrderDate', Type: 'datetimeoffset', DefaultInView: true }),
    new EntityFieldInfo({ ID: 'F3', Name: 'TotalGross', Type: 'decimal', DefaultInView: true }),
    new EntityFieldInfo({ ID: 'F4', Name: 'TotalNet', Type: 'decimal', DefaultInView: true }),
    new EntityFieldInfo({ ID: 'F5', Name: 'Quantity', Type: 'int', DefaultInView: false }),
    new EntityFieldInfo({ ID: 'F6', Name: 'Status', Type: 'nvarchar', DefaultInView: true }),
    new EntityFieldInfo({ ID: 'F7', Name: 'Region', Type: 'nvarchar', DefaultInView: false }),
    new EntityFieldInfo({ ID: 'F8', Name: 'CustomerID', Type: 'uniqueidentifier', DefaultInView: false }),
    new EntityFieldInfo({ ID: 'F9', Name: 'ShippingNotes', Type: 'nvarchar', Length: -1, DefaultInView: false }),
    new EntityFieldInfo({ ID: 'F10', Name: 'ReceiptPdf', Type: 'varbinary', SQLFullType: 'varbinary(max)', DefaultInView: false }),
    new EntityFieldInfo({ ID: 'F11', Name: 'SecretMargin', Type: 'decimal', DefaultInView: false }),
    new EntityFieldInfo({ ID: 'F12', Name: '__mj_UpdatedAt', Type: 'datetimeoffset', DefaultInView: false }),
  ];

  const entity = new EntityInfo({
    ID: 'E-ORDER-HDR',
    Name: 'MJ_BizApps_Orders: Order Headers',
    BaseTable: 'OrderHeader',
    BaseView: 'vwOrderHeaders',
  });
  Object.defineProperty(entity, 'Fields', { value: fields, configurable: true });
  if (options?.deniedRead?.length) {
    entity.EnableFieldLevelSecurity = true;
    const denied = new Set(options.deniedRead.map((f) => f.toLowerCase()));
    entity.GetDeniedReadFields = vi.fn(() => denied);
  }
  return entity;
}

describe('view-type-required-fields.util', () => {
  describe('ExtractOrderByFieldNames', () => {
    it('extracts simple, bracketed, quoted, table-qualified, and typed PlatformSQL columns while skipping expressions', () => {
      expect(ExtractOrderByFieldNames('[OrderDate] DESC, o.TotalGross ASC, "Status" NULLS LAST')).toEqual([
        'OrderDate',
        'TotalGross',
        'Status',
      ]);
      expect(ExtractOrderByFieldNames('COALESCE(OrderDate, __mj_UpdatedAt) DESC, Region')).toEqual(['Region']);
      expect(
        ExtractOrderByFieldNames({
          default: 'OrderDate DESC',
          sqlserver: '[OrderDate] DESC, [OrderNumber] ASC',
          postgresql: '"OrderDate" DESC, "Region" ASC',
        }),
      ).toEqual(['OrderDate', 'OrderNumber', 'Region']);
      expect(ExtractOrderByFieldNames(null)).toEqual([]);
    });
  });

  describe('ResolveViewTypeRequiredFields — Chart', () => {
    it('narrows complete Combo Chart config to PK + distinct validated chart fields only', () => {
      const entity = makeOrderHeadersEntity();
      const fields = ResolveViewTypeRequiredFields(entity, 'ChartViewType', {
        chartType: 'combo',
        categoryField: 'OrderDate',
        valueField: 'TotalGross',
        secondaryValueField: 'TotalGross',
        dateBucket: 'month',
        op: 'sum',
        secondaryOp: 'avg',
      });

      expect(fields).toEqual(['ID', 'OrderDate', 'TotalGross']);
    });

    it('narrows explicit count-only Chart with valid categoryField to [ID, categoryField]', () => {
      const entity = makeOrderHeadersEntity();
      expect(
        ResolveViewTypeRequiredFields(entity, 'ChartViewType', {
          chartType: 'bar',
          categoryField: 'Status',
          op: 'count',
        }),
      ).toEqual(['ID', 'Status']);
    });

    it('matches field names case-insensitively and handles extended chart keys, series[], tooltipFields[], and composite PKs', () => {
      const entity = makeOrderHeadersEntity({ compositePk: true });
      const fields = ResolveViewTypeRequiredFields(entity, 'Chart', {
        categoryField: 'orderdate',
        valueField: 'totalnet',
        seriesField: 'REGION',
        xField: 'quantity',
        tooltipFields: ['status', 'NonExistentColumn'],
        series: [{ field: 'TotalGross', name: 'Gross' }],
      });

      expect(fields).toEqual(['TenantID', 'OrderID', 'OrderDate', 'TotalNet', 'Region', 'Quantity', 'Status', 'TotalGross']);
    });

    it('preserves OrderBy (including PlatformSQL), universalSettings (clientFilter/sort/conditionalFormatRules), and master-detail parent bindings while omitting FLS-denied and binary columns', () => {
      const entity = makeOrderHeadersEntity({ deniedRead: ['SecretMargin'] });
      const user = new UserInfo({ ID: 'u-1', Name: 'Analyst', Email: 'a@test.com' });

      const fields = ResolveViewTypeRequiredFields(
        entity,
        'ChartViewType',
        {
          chartType: 'bar',
          categoryField: 'OrderDate',
          valueField: 'TotalGross',
          secondaryValueField: 'SecretMargin',
          tooltipFields: ['ReceiptPdf'],
          drilldownTarget: {
            type: 'related-view',
            relatedEntityName: 'Customers',
            parentKeyField: 'CustomerID',
            foreignKeyField: 'ID',
          },
        },
        {
          OrderBy: { default: 'OrderNumber DESC', sqlserver: '[OrderNumber] DESC' },
          DisplayConfig: {
            universalSettings: {
              clientFilter: {
                logic: 'and',
                filters: [
                  { field: 'Status', operator: 'eq', value: 'Shipped' },
                  {
                    logic: 'or',
                    filters: [{ field: 'Region', operator: 'eq', value: 'West' }],
                  },
                ],
              },
              sort: [{ field: 'Quantity', direction: 'desc' }],
              conditionalFormatRules: [{ field: 'TotalNet', style: 'badge', op: 'gt', value: 100, tone: 'success' }],
            },
          },
          User: user,
        },
      );

      expect(fields).toEqual(['ID', 'OrderDate', 'TotalGross', 'OrderNumber', 'CustomerID', 'Status', 'Region', 'Quantity', 'TotalNet']);
      expect(fields).not.toContain('SecretMargin');
      expect(fields).not.toContain('ReceiptPdf');
    });

    it('returns null when universalSettings.searchText or ClientSearchActive is set (free-text client search scans all columns)', () => {
      const entity = makeOrderHeadersEntity();
      const completeChart = { chartType: 'bar', categoryField: 'OrderDate', valueField: 'TotalGross', op: 'sum' };

      expect(
        ResolveViewTypeRequiredFields(entity, 'ChartViewType', completeChart, {
          DisplayConfig: { universalSettings: { searchText: 'cheese' } },
        }),
      ).toBeNull();

      expect(
        ResolveViewTypeRequiredFields(entity, 'ChartViewType', completeChart, {
          ClientSearchActive: true,
        }),
      ).toBeNull();
    });

    it('returns null for unconfigured, partial, or misspelled Chart configs so BuildSmartDisplayConfigForModality never renders zero bars', () => {
      const entity = makeOrderHeadersEntity();
      // Empty / auto-detect
      expect(ResolveViewTypeRequiredFields(entity, 'ChartViewType', {})).toBeNull();
      expect(ResolveViewTypeRequiredFields(entity, 'ChartViewType', { chartType: 'bar', op: 'count' })).toBeNull();
      expect(ResolveViewTypeRequiredFields(entity, 'ChartViewType', null)).toBeNull();
      // Partial: categoryField set without valueField or op:'count' (smart defaults would auto-fill a measure!)
      expect(ResolveViewTypeRequiredFields(entity, 'ChartViewType', { categoryField: 'OrderDate' })).toBeNull();
      // Partial: valueField set without categoryField
      expect(ResolveViewTypeRequiredFields(entity, 'ChartViewType', { valueField: 'TotalGross', op: 'sum' })).toBeNull();
      // Misspelled categoryField next to valid valueField
      expect(
        ResolveViewTypeRequiredFields(entity, 'ChartViewType', { categoryField: 'OrderDat', valueField: 'TotalGross', op: 'sum' }),
      ).toBeNull();
      // Scatter without Y measure
      expect(
        ResolveViewTypeRequiredFields(entity, 'ChartViewType', { chartType: 'scatter', categoryField: 'Quantity', op: 'count' }),
      ).toBeNull();
      // Combo with misspelled secondaryValueField
      expect(
        ResolveViewTypeRequiredFields(entity, 'ChartViewType', {
          chartType: 'combo',
          categoryField: 'OrderDate',
          valueField: 'TotalGross',
          secondaryValueField: 'TotalGros',
          op: 'sum',
          secondaryOp: 'avg',
        }),
      ).toBeNull();
      // series[] item carrying only categoryField (no measure) does not satisfy measure requirement
      expect(
        ResolveViewTypeRequiredFields(entity, 'ChartViewType', {
          categoryField: 'OrderDate',
          series: [{ categoryField: 'Status' }],
        }),
      ).toBeNull();
    });
  });

  describe('ResolveViewTypeRequiredFields — Pivot', () => {
    it('narrows complete Pivot config to PK + validated rowFields, columnFields, values, dateBuckets, and columnRules', () => {
      const entity = makeOrderHeadersEntity();
      const fields = ResolveViewTypeRequiredFields(entity, 'PivotViewType', {
        rowFields: ['Region'],
        columnFields: ['status'],
        values: [
          { field: 'TotalGross', op: 'sum' },
          { field: '*', op: 'count' },
        ],
        dateBuckets: { OrderDate: 'month' },
        columnRules: [{ metricField: 'TotalNet', tone: 'success' }],
      });

      expect(fields).toEqual(['ID', 'Region', 'Status', 'TotalGross', 'OrderDate', 'TotalNet']);
    });

    it('narrows complete COUNT(*) Pivot and legacy valueFields/aggregates Pivot', () => {
      const entity = makeOrderHeadersEntity();
      expect(
        ResolveViewTypeRequiredFields(entity, 'PivotViewType', {
          rowFields: ['Region'],
          columnFields: ['Status'],
          values: [{ field: '*', op: 'count' }],
        }),
      ).toEqual(['ID', 'Region', 'Status']);

      expect(
        ResolveViewTypeRequiredFields(entity, 'Pivot', {
          rowFields: ['Region'],
          columnFields: ['Status'],
          valueFields: ['TotalGross'],
          aggregates: [{ field: 'Quantity', op: 'avg' }],
        }),
      ).toEqual(['ID', 'Region', 'Status', 'TotalGross', 'Quantity']);
    });

    it('returns null for unconfigured or partial Pivot configs where BuildSmartDisplayConfigForModality would auto-fill missing axes/measures', () => {
      const entity = makeOrderHeadersEntity();
      expect(ResolveViewTypeRequiredFields(entity, 'PivotViewType', {})).toBeNull();
      // Only rowFields -> missing columnFields and values
      expect(ResolveViewTypeRequiredFields(entity, 'PivotViewType', { rowFields: ['Region'] })).toBeNull();
      // rowFields + values but missing columnFields (BuildSmartDisplayConfigForModality auto-fills PivotColumnField!)
      expect(
        ResolveViewTypeRequiredFields(entity, 'PivotViewType', {
          rowFields: ['Region'],
          values: [{ field: 'TotalGross', op: 'sum' }],
        }),
      ).toBeNull();
      // rowFields + columnFields but missing values
      expect(
        ResolveViewTypeRequiredFields(entity, 'PivotViewType', {
          rowFields: ['Region'],
          columnFields: ['Status'],
        }),
      ).toBeNull();
      // Only count(*) without row/column fields
      expect(
        ResolveViewTypeRequiredFields(entity, 'PivotViewType', {
          values: [{ field: '*', op: 'count' }],
        }),
      ).toBeNull();
    });
  });

  describe('Schema parity & shared helpers', () => {
    it('covers every field-reference property declared in VIEW_TYPE_CONFIG_SCHEMAS for Chart and Pivot (zero schema drift)', () => {
      const entity = makeOrderHeadersEntity();
      const chartFieldProps = VIEW_TYPE_CONFIG_SCHEMAS.Chart.Properties.filter(
        (p) => p.IsEntityFieldReference || p.RecordKeyIsEntityFieldReference,
      );
      const pool = ['OrderDate', 'TotalGross', 'TotalNet', 'Region', 'Status', 'Quantity', 'OrderNumber'];
      const chartConfig: Record<string, unknown> = { chartType: 'combo', op: 'sum', secondaryOp: 'avg' };
      const expectedChartFields: string[] = [];
      chartFieldProps.forEach((prop, idx) => {
        const chosen = pool[idx % pool.length];
        chartConfig[prop.Name] = prop.Type === 'string[]' ? [chosen] : chosen;
        expectedChartFields.push(chosen);
      });
      const resolvedChart = ResolveViewTypeRequiredFields(entity, 'ChartViewType', chartConfig);
      expect(resolvedChart).not.toBeNull();
      for (const f of expectedChartFields) {
        expect(resolvedChart).toContain(f);
      }

      const pivotFieldProps = VIEW_TYPE_CONFIG_SCHEMAS.Pivot.Properties.filter(
        (p) => p.IsEntityFieldReference || p.RecordKeyIsEntityFieldReference,
      );
      const pivotConfig: Record<string, unknown> = {
        values: [{ field: 'TotalGross', op: 'sum' }],
      };
      const expectedPivotFields: string[] = ['TotalGross'];
      pivotFieldProps.forEach((prop, idx) => {
        const chosen = pool[idx % pool.length];
        if (prop.RecordKeyIsEntityFieldReference) {
          pivotConfig[prop.Name] = { [chosen]: 'month' };
        } else if (prop.Type === 'string[]') {
          pivotConfig[prop.Name] = [chosen];
        } else {
          pivotConfig[prop.Name] = chosen;
        }
        expectedPivotFields.push(chosen);
      });
      const resolvedPivot = ResolveViewTypeRequiredFields(entity, 'PivotViewType', pivotConfig);
      expect(resolvedPivot).not.toBeNull();
      for (const f of expectedPivotFields) {
        expect(resolvedPivot).toContain(f);
      }
    });

    it('returns null for non-analytical view types and supports CollectUniversalSettingsRequiredFields + NormalizeAndFilterProjectedFields', () => {
      const entity = makeOrderHeadersEntity({ deniedRead: ['SecretMargin'] });
      expect(ResolveViewTypeRequiredFields(entity, 'CardsViewType', { titleField: 'OrderNumber' })).toBeNull();
      expect(ResolveViewTypeRequiredFields(entity, 'KanbanViewType', { groupByField: 'Status' })).toBeNull();
      expect(ResolveViewTypeRequiredFields(entity, 'MapViewType', { regionField: 'Region' })).toBeNull();
      expect(ResolveViewTypeRequiredFields(entity, 'GridViewType', {})).toBeNull();

      expect(
        CollectUniversalSettingsRequiredFields({
          universalSettings: {
            searchText: '  hello  ',
            clientFilter: { logic: 'and', filters: [{ field: 'Status', operator: 'eq', value: 'Open' }] },
            sort: [{ field: 'OrderDate', direction: 'desc' }],
          },
        }),
      ).toEqual({ Fields: ['Status', 'OrderDate'], HasSearchText: true });

      const normalized = NormalizeAndFilterProjectedFields(entity, ['Status', 'SecretMargin', 'ReceiptPdf'], {
        DeniedReadFields: new Set(['SecretMargin']),
      });
      expect(normalized.Fields).toEqual(['ID', 'Status']);
      expect(normalized.OmittedFields).toEqual(['SecretMargin', 'ReceiptPdf']);
    });
  });
});
