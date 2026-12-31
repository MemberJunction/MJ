import { describe, it, expect, vi } from 'vitest';
import { EntityFieldInfo, EntityFieldValueListType, EntityFieldValueInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import type { ViewingRecord } from '../types/view-metadata.types.js';
import { KanbanGroupingEngine, KANBAN_UNASSIGNED_KEY } from './kanban-grouping.engine.js';
import { PivotAggregatorEngine, type PivotValueConfig } from './pivot-aggregator.engine.js';
import { ChartSeriesEngine } from './chart-series.engine.js';
import { CalendarPlacement } from './calendar-placement.js';

function createProjectionEntity(deniedFields: string[] = []): EntityInfo {
  const deniedSet = new Set(deniedFields.map((s) => s.toLowerCase()));
  const stageField = new EntityFieldInfo({
    Name: 'Stage',
    DisplayName: 'Stage',
    Sequence: 2,
    TSType: 'string',
    Type: 'nvarchar',
    ValueListType: EntityFieldValueListType.List,
  });
  Object.defineProperty(stageField, 'EntityFieldValues', {
    value: [
      new EntityFieldValueInfo({ Value: 'Qualified', Sequence: 1 }),
      new EntityFieldValueInfo({ Value: 'Proposal', Sequence: 2 }),
      new EntityFieldValueInfo({ Value: 'Won', Sequence: 3 }),
    ],
    configurable: true,
  });

  const fields: EntityFieldInfo[] = [
    new EntityFieldInfo({ Name: 'ID', IsPrimaryKey: true, Sequence: 1, TSType: 'string', Type: 'uniqueidentifier', ValueListType: EntityFieldValueListType.None }),
    stageField,
    new EntityFieldInfo({ Name: 'Region', DisplayName: 'Region', Sequence: 3, TSType: 'string', Type: 'nvarchar', ValueListType: EntityFieldValueListType.None }),
    new EntityFieldInfo({ Name: 'Amount', DisplayName: 'Amount', Sequence: 4, TSType: 'number', Type: 'decimal', ValueListType: EntityFieldValueListType.None }),
    new EntityFieldInfo({ Name: 'ClosedDate', DisplayName: 'Closed Date', Sequence: 5, TSType: 'Date', Type: 'date', ValueListType: EntityFieldValueListType.None }),
    new EntityFieldInfo({ Name: 'SecretScore', DisplayName: 'Secret Score', Sequence: 6, TSType: 'number', Type: 'int', ValueListType: EntityFieldValueListType.None }),
  ];

  const entity = new EntityInfo({ ID: 'ent-deals', Name: 'Deals' });
  Object.defineProperty(entity, 'Fields', { value: fields, configurable: true });
  entity.EnableFieldLevelSecurity = true;
  entity.GetDeniedReadFields = () => deniedSet;
  return entity;
}

const SAMPLE_DEALS: ViewingRecord[] = [
  { ID: '1', Title: 'Alpha', Stage: 'Qualified', Region: 'West', Amount: 100, ClosedDate: '2026-03-05' },
  { ID: '2', Title: 'Beta', Stage: 'Proposal', Region: 'West', Amount: 300, ClosedDate: '2026-03-18' },
  { ID: '3', Title: 'Gamma', Stage: 'Proposal', Region: 'East', Amount: 200, ClosedDate: '2026-04-02' },
  { ID: '4', Title: 'Delta', Stage: null, Region: 'East', Amount: 50, ClosedDate: '2026-04-14' },
];

describe('KanbanGroupingEngine', () => {
  it('groups records according to EntityFieldValues metadata order, tracks WIP limits, and puts blanks in Unassigned', () => {
    const entity = createProjectionEntity();
    const user = { ID: 'u-1' } as UserInfo;

    const groupable = KanbanGroupingEngine.ResolveGroupableFields(entity, user);
    expect(groupable.map((f) => f.Name)).toEqual(['Stage']);

    const board = KanbanGroupingEngine.Group(
      SAMPLE_DEALS,
      {
        GroupByField: 'Stage',
        WipLimits: { Proposal: 1 },
        SortByField: 'Amount',
        SortDirection: 'desc',
      },
      entity,
      user
    );

    expect(board.RestrictedByFls).toBe(false);
    expect(board.TotalRecords).toBe(4);
    expect(board.Columns.map((c) => c.Key)).toEqual([
      'Qualified',
      'Proposal',
      'Won',
      KANBAN_UNASSIGNED_KEY,
    ]);

    const proposalCol = board.Columns.find((c) => c.Key === 'Proposal')!;
    expect(proposalCol.Count).toBe(2);
    expect(proposalCol.IsOverWipLimit).toBe(true);
    expect(proposalCol.Records.map((r) => r.ID)).toEqual(['2', '3']);

    expect(KanbanGroupingEngine.ResolveTargetValueForColumn(KANBAN_UNASSIGNED_KEY)).toBeNull();
    expect(KanbanGroupingEngine.ResolveTargetValueForColumn('Won')).toBe('Won');
  });

  it('blocks grouping when GroupByField is FLS read-denied', () => {
    const entity = createProjectionEntity(['Stage']);
    const board = KanbanGroupingEngine.Group(SAMPLE_DEALS, { GroupByField: 'Stage' }, entity, { ID: 'u-1' } as UserInfo);
    expect(board.RestrictedByFls).toBe(true);
    expect(board.Columns).toEqual([]);
  });

  it('includes non-PK uniqueidentifier FK fields matching Kanban keywords while excluding PKs and FLS-denied fields', () => {
    const fields: EntityFieldInfo[] = [
      new EntityFieldInfo({ Name: 'CategoryID', IsPrimaryKey: true, Sequence: 1, TSType: 'string', Type: 'uniqueidentifier', ValueListType: EntityFieldValueListType.None }),
      new EntityFieldInfo({ Name: 'TypeID', IsPrimaryKey: false, Sequence: 2, TSType: 'string', Type: 'uniqueidentifier', RelatedEntityID: 'ent-types', ValueListType: EntityFieldValueListType.None }),
      new EntityFieldInfo({ Name: 'SecondaryCategoryID', IsPrimaryKey: false, Sequence: 3, TSType: 'string', Type: 'uniqueidentifier', RelatedEntityID: 'ent-cats', ValueListType: EntityFieldValueListType.None }),
      new EntityFieldInfo({ Name: 'PriorityID', IsPrimaryKey: false, Sequence: 4, TSType: 'string', Type: 'uniqueidentifier', RelatedEntityID: 'ent-prios', ValueListType: EntityFieldValueListType.None }),
      new EntityFieldInfo({ Name: 'OwnerID', IsPrimaryKey: false, Sequence: 5, TSType: 'string', Type: 'uniqueidentifier', RelatedEntityID: 'ent-users', ValueListType: EntityFieldValueListType.None }),
    ];
    const entity = new EntityInfo({ ID: 'ent-tickets', Name: 'Tickets' });
    Object.defineProperty(entity, 'Fields', { value: fields, configurable: true });
    entity.GetDeniedReadFields = () => new Set(['priorityid']);

    const groupable = KanbanGroupingEngine.ResolveGroupableFields(entity, { ID: 'u-1' } as UserInfo);
    expect(groupable.map((f) => f.Name)).toEqual(['TypeID', 'SecondaryCategoryID']);
  });
});

describe('PivotAggregatorEngine', () => {
  it('reuses formatters only while the metric settings match, including after in-place edits', () => {
    const metric: PivotValueConfig = { Field: 'Amount', Op: 'sum', Format: 'currency', CurrencyCode: ' eur ', Decimals: 2 };
    const compact: PivotValueConfig = { ...metric, Format: 'compact', Decimals: 1 };
    const format = PivotAggregatorEngine.FormatValue;
    const NativeNumberFormat = Intl.NumberFormat;
    const created = vi.spyOn(Intl, 'NumberFormat').mockImplementation(function(locales, options) {
      return new NativeNumberFormat(locales, options);
    });
    try {
      expect(format(1250, metric)).toBe('€1,250.00');
      expect(format(1250, compact)).toBe('1.3K');
      const initial = created.mock.calls.length;
      expect(initial).toBeGreaterThan(0);
      expect(format(-0, metric)).toBe('-€0.00');
      expect(format(2510, compact)).toBe('2.5K');
      expect(created).toHaveBeenCalledTimes(initial);
      metric.CurrencyCode = '$';
      expect(format(1250, metric)).toBe('$1,250.00');
      metric.Decimals = 0;
      expect(format(1.6, metric)).toBe('$2');
      metric.Format = 'number';
      expect(format(-12.6, metric)).toBe('-13');
      metric.Format = 'compact';
      expect(format(3000, metric)).toBe('3K');
      metric.ShowAs = 'percent_of_row';
      expect(format(0.125, metric)).toBe('13%');
      expect(format(Number.POSITIVE_INFINITY, metric)).toBe('—');
      expect(format(null, metric)).toBe('—');
      expect(format(1234.567)).toBe('1,234.57');
    } finally {
      created.mockRestore();
    }
  });

  it('retains the plain currency fallback if the formatter fails at display time', () => {
    const getter = vi.spyOn(Intl.NumberFormat.prototype, 'format', 'get').mockImplementation(() => {
      throw new Error('unavailable');
    });
    try {
      expect(PivotAggregatorEngine.FormatValue(1234.5, { Field: 'Price', Op: 'sum', Format: 'currency' })).toBe('1,234.5');
    } finally {
      getter.mockRestore();
    }
  });

  it('keeps distinct sets scoped to the filtered metric, cell, subtotal and grand total', () => {
    const when = new Date('2026-02-12T00:00:00.000Z');
    const records: ViewingRecord[] = [
      { Region: 'North', City: 'A', Stage: 'Open', Amount: 2, Tag: 1, When: when },
      { Region: 'North', City: 'A', Stage: 'Open', Amount: 3, Tag: '1', When: when.toISOString() },
      { Region: 'North', City: 'B', Stage: 'Open', Amount: 5, Tag: 2, When: null },
      { Region: 'North', City: 'B', Stage: 'Won', Amount: null, Tag: '', When: '' },
      { Region: 'South', City: 'C', Stage: 'Won', Amount: 0, Tag: 1, When: new Date(0) },
    ];
    const result = PivotAggregatorEngine.Build(records, {
      RowFields: ['Region', 'City'],
      ColumnFields: ['Stage'],
      ShowSubtotals: true,
      Values: [
        { Field: 'Amount', Op: 'count', Label: 'Same' },
        { Field: 'SecretScore', Op: 'count_distinct' },
        { Field: 'Amount', Op: 'sum', Label: 'Same' },
        { Field: 'Tag', Op: 'count_distinct' },
        { Field: 'When', Op: 'count_distinct' },
        { Field: 'Amount', Op: 'avg' },
        { Field: 'Amount', Op: 'min' },
        { Field: 'Amount', Op: 'max' },
      ],
    }, createProjectionEntity(['SecretScore']), { ID: 'u-1' } as UserInfo);

    expect(result.OmittedFlsFields).toEqual(['SecretScore']);
    expect(result.GrandTotalValues).toEqual([5, 10, 2, 2, 2.5, 0, 5]);
    const north = result.Rows.find(row => row.IsSubtotal && row.RowLabels[0] === 'North');
    const a = result.Rows.find(row => row.RowLabels[1] === 'A');
    const [open, won] = result.ColumnKeys;
    expect(north?.RowTotalValues).toEqual([4, 10, 2, 1, 10 / 3, 2, 5]);
    expect(a?.CellValues.get(open)).toEqual([2, 5, 1, 1, 2.5, 2, 3]);
    expect(north?.CellValues.get(won)).toEqual([1, null, 0, 0, null, null, null]);
    expect(result.ColumnTotalValues.get(won)).toEqual([2, 0, 1, 1, 0, 0, 0]);
  });

  it('computes cross-tabulated sums, weighted averages, min/max, row/column/grand totals, and skips FLS-denied fields', () => {
    const entity = createProjectionEntity(['SecretScore']);
    const user = { ID: 'u-1' } as UserInfo;

    const pivot = PivotAggregatorEngine.Build(
      SAMPLE_DEALS,
      {
        RowFields: ['Region', 'SecretScore'],
        ColumnFields: ['Stage'],
        Values: [
          { Field: 'Amount', Op: 'sum', Label: 'Total Amount' },
          { Field: 'Amount', Op: 'avg', Label: 'Avg Amount' },
          { Field: '*', Op: 'count', Label: 'Deal Count' },
        ],
      },
      entity,
      user
    );

    expect(pivot.RowFields).toEqual(['Region']);
    expect(pivot.OmittedFlsFields).toEqual(['SecretScore']);
    expect(pivot.GrandTotals['Total Amount']).toBe(650);
    expect(pivot.GrandTotals['Deal Count']).toBe(4);
    expect(pivot.GrandTotals['Avg Amount']).toBeCloseTo(162.5);

    const westRow = pivot.Rows.find((r) => r.RowLabels[0] === 'West')!;
    expect(westRow.RowTotals['Total Amount']).toBe(400);
    expect(westRow.RowTotals['Avg Amount']).toBe(200);
  });
});

describe('ChartSeriesEngine', () => {
  it('builds month-bucketed date-only series and respects top-N overflow bucketing & FLS denial', () => {
    const entity = createProjectionEntity(['SecretScore']);
    const user = { ID: 'u-1' } as UserInfo;

    const monthly = ChartSeriesEngine.Build(
      SAMPLE_DEALS,
      {
        ChartType: 'bar',
        CategoryField: 'ClosedDate',
        ValueField: 'Amount',
        Op: 'sum',
        DateBucket: 'month',
      },
      entity,
      user
    );

    expect(monthly.RestrictedByFls).toBe(false);
    expect(monthly.Categories).toEqual(['2026-03', '2026-04']);
    expect(monthly.Series[0].Data).toEqual([400, 250]);

    const scatter = ChartSeriesEngine.Build(
      SAMPLE_DEALS,
      { ChartType: 'scatter', CategoryField: 'Amount', ValueField: 'Amount', SeriesField: 'Region' },
      entity,
      user
    );
    expect(scatter.ScatterPoints).toHaveLength(4);

    const overflow = ChartSeriesEngine.Build(
      [
        { Cat: 'A', Val: 50 },
        { Cat: 'B', Val: 40 },
        { Cat: 'C', Val: 10 },
      ],
      { ChartType: 'pie', CategoryField: 'Cat', ValueField: 'Val', Op: 'sum', SortBy: 'value_desc', MaxCategories: 2 }
    );
    expect(overflow.Categories).toEqual(['A', 'B', 'Other']);
    expect(overflow.Series[0].Data).toEqual([50, 40, 10]);
    expect(overflow.TruncatedCategoryCount).toBe(1);

    const denied = ChartSeriesEngine.Build(
      SAMPLE_DEALS,
      { ChartType: 'bar', CategoryField: 'Stage', ValueField: 'SecretScore', Op: 'sum' },
      entity,
      user
    );
    expect(denied.RestrictedByFls).toBe(true);
    expect(denied.Series).toEqual([]);
  });
});

describe('CalendarPlacement', () => {
  it('maps date-only fields in UTC calendar day, computes month grid, and builds placements', () => {
    const entity = createProjectionEntity();
    const resolved = CalendarPlacement.ResolveCalendarFields(entity, { startFieldName: 'ClosedDate' });
    expect(resolved.Start?.Name).toBe('ClosedDate');

    const dateVal = CalendarPlacement.ToCalendarDate('2026-03-05T00:00:00.000Z', true);
    expect(dateVal?.getFullYear()).toBe(2026);
    expect(dateVal?.getMonth()).toBe(2);
    expect(dateVal?.getDate()).toBe(5);

    const items = CalendarPlacement.BuildCalendarItems(SAMPLE_DEALS, resolved.Start, resolved.End);
    expect(items).toHaveLength(4);
    expect(items[0].Record.Title).toBe('Alpha');

    const anchor = new Date(2026, 2, 1);
    const weeks = CalendarPlacement.GetMonthWeeks(anchor);
    expect(weeks.length).toBeGreaterThanOrEqual(5);
    expect(weeks[0]).toHaveLength(7);

    const shifted = CalendarPlacement.ShiftAnchor('month', anchor, 1);
    expect(shifted.getMonth()).toBe(3);
  });
});
