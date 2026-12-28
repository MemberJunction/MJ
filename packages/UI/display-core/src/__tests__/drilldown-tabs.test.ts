import { describe, expect, it, vi } from 'vitest';
import {
  BuildDrilldownSqlFilterPredicates,
  BuildDrilldownTabId,
  ClampDrilldownSplitSize,
  CloseDrilldownTab,
  FilterRecordsByDrilldownPredicates,
  HydrateDrilldownTabs,
  NormalizeDrilldownScalarValue,
  OpenOrFocusDrilldownTab,
  ParseDateBucketRange,
  type IDatasetSchema,
  type PersistedDrilldownTab,
} from '../index.js';

const ORDER_SCHEMA: IDatasetSchema = {
  Name: 'MJ_BizApps_Orders: Order Headers',
  DisplayName: 'Order Headers',
  KeyFields: ['ID'],
  TitleField: 'OrderNumber',
  Fields: [
    { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true },
    { Name: 'OrderNumber', DisplayName: 'Order Number', DataType: 'string', SemanticRole: 'title' },
    { Name: 'OrderDate', DisplayName: 'Order Date', DataType: 'datetime' },
    { Name: 'Status', DisplayName: 'Status', DataType: 'string' },
    { Name: 'TotalAmount', DisplayName: 'Total Amount', DataType: 'number' },
  ],
};

const ORDERS = [
  { ID: '1', OrderNumber: 'ORD-001', OrderDate: '2025-11-30T23:59:00Z', Status: 'Shipped', TotalAmount: 100 },
  { ID: '2', OrderNumber: 'ORD-002', OrderDate: '2025-12-01T00:00:00Z', Status: 'Shipped', TotalAmount: 250 },
  { ID: '3', OrderNumber: 'ORD-003', OrderDate: '2025-12-19T14:30:00Z', Status: 'Pending', TotalAmount: 400 },
  { ID: '4', OrderNumber: 'ORD-004', OrderDate: '2026-01-01T00:00:00Z', Status: 'Shipped', TotalAmount: 500 },
];

describe('L0 Drilldown Tabs & Date-Bucket Range Engine', () => {
  it('parses YYYY-MM, YYYY-Q#, YYYY-W##, YYYY-MM-DD, and YYYY date buckets into half-open ISO bounds', () => {
    expect(ParseDateBucketRange('2025-12')).toEqual({
      StartDate: '2025-12-01',
      EndExclusiveDate: '2026-01-01',
    });
    expect(ParseDateBucketRange('2025-Q1')).toEqual({
      StartDate: '2025-01-01',
      EndExclusiveDate: '2025-04-01',
    });
    expect(ParseDateBucketRange('2025-Q4')).toEqual({
      StartDate: '2025-10-01',
      EndExclusiveDate: '2026-01-01',
    });
    expect(ParseDateBucketRange('2025-12-15')).toEqual({
      StartDate: '2025-12-15',
      EndExclusiveDate: '2025-12-16',
    });
    expect(ParseDateBucketRange('2025-W01')).toEqual({
      StartDate: '2024-12-30',
      EndExclusiveDate: '2025-01-06',
    });
    expect(ParseDateBucketRange('2025', true)).toEqual({
      StartDate: '2025-01-01',
      EndExclusiveDate: '2026-01-01',
    });
    expect(ParseDateBucketRange('2025', false)).toBeNull();
  });

  it('normalizes objects to primitive scalars and never leaks [object Object] into SQL predicates', () => {
    expect(NormalizeDrilldownScalarValue({ category: '2025-12' })).toBe('2025-12');
    expect(NormalizeDrilldownScalarValue({ label: 'Shipped' })).toBe('Shipped');
    expect(NormalizeDrilldownScalarValue({ nested: {} })).toBeNull();
  });

  it('filters in-memory records and generates SQL half-open DateRanges for monthly buckets (2025-12)', () => {
    const pred = { Field: 'OrderDate', Value: '2025-12' };
    const filtered = FilterRecordsByDrilldownPredicates(ORDERS, [pred], ORDER_SCHEMA);
    expect(filtered.map((r) => r['ID'])).toEqual(['2', '3']);

    const sql = BuildDrilldownSqlFilterPredicates([pred], ORDER_SCHEMA);
    expect(sql.Filters).toEqual([]);
    expect(sql.DateRanges).toEqual([
      { Field: 'OrderDate', StartDate: '2025-12-01', EndExclusiveDate: '2026-01-01' },
    ]);
  });

  it('deduplicates tabs, opens multiple tabs side-by-side, closes cleanly, and clamps split sizes', () => {
    const tabDec: PersistedDrilldownTab = {
      id: BuildDrilldownTabId([{ Field: 'OrderDate', Value: '2025-12', StartDate: '2025-12-01', EndExclusiveDate: '2026-01-01' }]),
      label: '2025-12',
      filterPredicates: [{ Field: 'OrderDate', Value: '2025-12', StartDate: '2025-12-01', EndExclusiveDate: '2026-01-01' }],
      accentColor: 'var(--mj-viz-1)',
    };
    const tabNov: PersistedDrilldownTab = {
      id: BuildDrilldownTabId([{ Field: 'OrderDate', Value: '2025-11', StartDate: '2025-11-01', EndExclusiveDate: '2025-12-01' }]),
      label: '2025-11',
      filterPredicates: [{ Field: 'OrderDate', Value: '2025-11', StartDate: '2025-11-01', EndExclusiveDate: '2025-12-01' }],
      accentColor: 'var(--mj-viz-2)',
    };

    const r1 = OpenOrFocusDrilldownTab([], tabDec);
    expect(r1.OpenedNew).toBe(true);
    const r2 = OpenOrFocusDrilldownTab(r1.Tabs, tabDec);
    expect(r2.OpenedNew).toBe(false);
    expect(r2.Tabs.length).toBe(1);

    const r3 = OpenOrFocusDrilldownTab(r2.Tabs, tabNov);
    expect(r3.Tabs.length).toBe(2);
    expect(r3.ActiveTabId).toBe(tabNov.id);

    const hydrated = HydrateDrilldownTabs(r3.Tabs, ORDERS, ORDER_SCHEMA);
    expect(hydrated[0]!.Records.length).toBe(2);
    expect(hydrated[1]!.Records.length).toBe(1);

    const closed = CloseDrilldownTab(r3.Tabs, r3.ActiveTabId, tabNov.id);
    expect(closed.Tabs.length).toBe(1);
    expect(closed.ActiveTabId).toBe(tabDec.id);

    expect(ClampDrilldownSplitSize(5)).toBe(20);
    expect(ClampDrilldownSplitSize(99)).toBe(75);
    expect(ClampDrilldownSplitSize(undefined)).toBe(42);
  });
});
