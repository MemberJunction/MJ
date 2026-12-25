import { describe, expect, it } from 'vitest';
import {
  CalendarPlacementEngine,
  CardTemplateEngine,
  ChartSeriesEngine,
  ClusterGeometryEngine,
  GridFormattingEngine,
  InferDatasetSchema,
  KanbanBoardStateMachine,
  KanbanGroupingEngine,
  PivotAggregatorEngine,
  SpatialFilterEngine,
  TagCloudEngine,
  TimelineProjectionEngine,
} from '../index.js';

describe('Remaining Pure Projection Engines', () => {
  it('GridFormattingEngine evaluates conditional formats, footer summaries, TSV, and master-detail toggles', () => {
    const rows = [
      { ID: '1', Amount: 100, Trend: [1, 2, 3], Status: 'Open' },
      { ID: '2', Amount: 200, Trend: [3, 2, 1], Status: 'Closed' },
    ];
    const rules = [
      { id: 'r1', field: 'Amount', style: 'progress_bar' as const, tone: 'success' as const },
      { id: 'r2', field: 'Trend', style: 'sparkline' as const },
    ];
    const bounds = GridFormattingEngine.ComputeFieldBounds(rows, rules);
    expect(GridFormattingEngine.EvaluateCell('Amount', 200, rules, bounds).Ratio).toBeCloseTo(1);
    expect(GridFormattingEngine.EvaluateCell('Trend', [1, 2, 3], rules, bounds).SparklinePoints).toEqual([1, 2, 3]);
    expect(GridFormattingEngine.ComputeFooterSummaries(rows, { Amount: 'sum' })[0]?.Value).toBe(300);
    expect(GridFormattingEngine.FormatRangeAsTsv(rows, ['ID', 'Amount'])).toBe('ID\tAmount\n1\t100\n2\t200');

    const md = GridFormattingEngine.CreateMasterDetailState({ allowMultipleExpanded: false });
    const s1 = GridFormattingEngine.ToggleMasterDetailRow(md, '1');
    const s2 = GridFormattingEngine.ToggleMasterDetailRow(s1, '2');
    expect(Array.from(s2.ExpandedKeys)).toEqual(['2']);
  });

  it('CardTemplateEngine generates templates, applies overrides, and groups cards', () => {
    const schema = InferDatasetSchema([{ ID: '1', Title: 'Alpha', Status: 'Open', Amount: 50 }]);
    const tpl = CardTemplateEngine.GenerateTemplate(schema);
    expect(tpl?.TitleFields).toEqual(['Title']);
    expect(CardTemplateEngine.GetInitials('Jane Doe')).toBe('JD');
    const overridden = CardTemplateEngine.ApplyRoleConfig(schema, tpl, { metricField: 'Amount', badgeField: 'Status' });
    expect(overridden?.DisplayFields[0]?.Name).toBe('Amount');
    expect(CardTemplateEngine.GroupCardsByField([{ ID: '1', Status: 'A' }], 'Status')[0]?.Key).toBe('A');
  });

  it('KanbanGroupingEngine and KanbanBoardStateMachine handle swimlanes, WIP, optimistic move & rollback', () => {
    const rows = [
      { ID: 'c1', Status: 'Doing', Team: 'Core', Value: 10 },
      { ID: 'c2', Status: 'Doing', Team: 'Core', Value: 20 },
    ];
    const proj = KanbanGroupingEngine.Group(rows, {
      GroupByField: 'Status',
      SwimlaneField: 'Team',
      SummaryField: 'Value',
      SummaryOp: 'sum',
      WipLimits: { Doing: 1 },
    });
    expect(proj.Columns[0]?.IsOverWipLimit).toBe(true);
    expect(proj.Columns[0]?.SummaryValue).toBe(30);
    expect(proj.Swimlanes[0]?.Key).toBe('Core');

    const snap = KanbanBoardStateMachine.ApplyOptimisticMove(
      rows,
      { CardId: 'c1', GroupByField: 'Status', FromColumnKey: 'Doing', ToColumnKey: 'Done' },
      (r) => String(r['ID']),
    );
    expect(snap.NextRecords[0]?.['Status']).toBe('Done');
    expect(KanbanBoardStateMachine.RevertOptimisticMove(snap)[0]?.['Status']).toBe('Doing');

    // UUID FK fields matching Kanban keywords remain groupable while primary keys stay excluded
    const groupable = KanbanGroupingEngine.ResolveGroupableFields({
      Name: 'Tickets',
      Fields: [
        { Name: 'CategoryID', DisplayName: 'Category ID', DataType: 'uuid', IsKey: true },
        { Name: 'TypeID', DisplayName: 'Type ID', DataType: 'uuid', IsKey: false },
        { Name: 'StatusID', DisplayName: 'Status ID', DataType: 'uuid', IsKey: false },
        { Name: 'OwnerID', DisplayName: 'Owner ID', DataType: 'uuid', IsKey: false },
      ],
    });
    expect(groupable.map((f) => f.Name)).toEqual(['TypeID', 'StatusID']);
  });

  it('ChartSeriesEngine isolates synthetic overflow bucket from real "Other" category and builds combo + trendline', () => {
    const rows = [
      { Cat: 'A', Val: 10, Line: 2 },
      { Cat: 'B', Val: 20, Line: 4 },
      { Cat: 'Other', Val: 5, Line: 1 },
    ];
    const proj = ChartSeriesEngine.Build(rows, {
      ChartType: 'combo',
      CategoryField: 'Cat',
      ValueField: 'Val',
      SecondaryValueField: 'Line',
      Op: 'sum',
      SecondaryOp: 'avg',
      SortBy: 'value_desc',
      MaxCategories: 2,
    });
    expect(proj.Categories).toEqual(['B', 'A', 'Other']);
    expect(proj.CategoryIsOverflow).toEqual([false, false, true]);
    expect(proj.OverflowCategoryIndex).toBe(2);
    expect(proj.Series).toHaveLength(2);

    const scatter = ChartSeriesEngine.Build(
      [{ X: 1, Y: 2 }, { X: 2, Y: 4 }, { X: 3, Y: 6 }],
      { ChartType: 'scatter', CategoryField: 'X', ValueField: 'Y', ComputeTrendline: true },
    );
    expect(scatter.Trendline?.Slope).toBeCloseTo(2);
    expect(scatter.Trendline?.R2).toBeCloseTo(1);
  });

  it('PivotAggregatorEngine computes subtotals, showAs, and flattens unique headers', () => {
    const rows = [
      { Region: 'East', Product: 'A', Q: 'Total', Rev: 100 },
      { Region: 'East', Product: 'B', Q: 'Total', Rev: 300 },
    ];
    const proj = PivotAggregatorEngine.Build(rows, {
      RowFields: ['Region', 'Product'],
      ColumnFields: ['Q'],
      Values: [{ Field: 'Rev', Op: 'sum', ShowAs: 'percent_of_total' }],
      ShowSubtotals: true,
    });
    expect(proj.Rows.some((r) => r.IsSubtotal)).toBe(true);
    const matrix = PivotAggregatorEngine.FlattenToExportMatrix(proj);
    expect(new Set(matrix.Headers).size).toBe(matrix.Headers.length);
  });

  it('TimelineProjectionEngine segments chronological feeds and builds ticks', () => {
    const proj = TimelineProjectionEngine.BuildFeed(
      [{ Date: '2026-01-10', Name: 'A' }, { Date: '2026-01-20', Name: 'B' }],
      { DateField: 'Date', TitleField: 'Name', SegmentGrouping: 'month' },
    );
    expect(proj.Segments).toHaveLength(1);
    expect(TimelineProjectionEngine.BuildAxisTicks(new Date(2026, 0, 1), new Date(2026, 3, 1), 'month').length).toBeGreaterThanOrEqual(3);
  });

  it('CalendarPlacementEngine packs multi-day span bars and computes DST-safe reschedule patches', () => {
    const start = { Name: 'Start', DateOnly: true };
    const end = { Name: 'End', DateOnly: true };
    const items = CalendarPlacementEngine.BuildItems(
      [
        { Start: '2026-03-02', End: '2026-03-05' },
        { Start: '2026-03-03', End: '2026-03-04' },
      ],
      start,
      end,
    );
    const week = CalendarPlacementEngine.GetVisibleDays('week', new Date(2026, 2, 2));
    const packed = CalendarPlacementEngine.PackWeekSpanLanes(items, week);
    expect(packed.VisibleSegments).toHaveLength(2);
    expect(packed.VisibleSegments[0]?.SpanCols).toBe(4);
    expect(CalendarPlacementEngine.ComputeRescheduledDatePatch(items[0]!, new Date(2026, 2, 4), start, end)['Start']).toBe('2026-03-04');
  });

  it('SpatialFilterEngine handles antimeridian boxes, polygons, Haversine, and health metrics', () => {
    expect(SpatialFilterEngine.PointInBoundingBox({ Lat: 10, Lng: 179 }, { North: 20, South: 0, West: 170, East: -170 })).toBe(true);
    const square = [{ Lat: 0, Lng: 0 }, { Lat: 0, Lng: 10 }, { Lat: 10, Lng: 10 }, { Lat: 10, Lng: 0 }];
    expect(SpatialFilterEngine.PointInPolygon({ Lat: 5, Lng: 5 }, square)).toBe(true);
    expect(SpatialFilterEngine.HaversineDistanceKm({ Lat: 0, Lng: 0 }, { Lat: 0, Lng: 1 })).toBeCloseTo(111.19, 1);
    expect(SpatialFilterEngine.ComputeSpatialHealth(10, 7).MappedPercent).toBe(70);
  });

  it('ClusterGeometryEngine computes convex hulls, outliers, and k-NN', () => {
    // 6+ tight points + 1 distant outlier so the outlier exceeds 2-sigma (Samuelson's inequality requires n >= 6)
    const pts = [
      { Id: '1', X: 0, Y: 0, ClusterId: 0 },
      { Id: '2', X: 1, Y: 0, ClusterId: 0 },
      { Id: '3', X: 0, Y: 1, ClusterId: 0 },
      { Id: '4', X: 1, Y: 1, ClusterId: 0 },
      { Id: '5', X: 0.5, Y: 0.5, ClusterId: 0 },
      { Id: '6', X: 0.2, Y: 0.8, ClusterId: 0 },
      { Id: '7', X: 0.8, Y: 0.2, ClusterId: 0 },
      { Id: 'far', X: 50, Y: 50, ClusterId: 0 },
    ];
    const hulls = ClusterGeometryEngine.ComputeClusterHulls(pts);
    expect(hulls[0]?.HullVertices.length).toBeGreaterThanOrEqual(3);
    expect(hulls[0]?.OutlierIds).toContain('far');
    expect(ClusterGeometryEngine.FindNearestNeighbors(pts, '1', 2).map((n) => n.Id).sort()).toEqual(['5', '6']);
  });

  it('TagCloudEngine tokenizes fields and intersects tagged items respecting UUID vs non-UUID key case', () => {
    const proj = TagCloudEngine.Build(
      [{ Tags: 'alpha, beta' }, { Tags: 'alpha; gamma' }],
      { FieldName: 'Tags' },
    );
    expect(proj.Items[0]?.Tag).toBe('alpha');
    expect(proj.Items[0]?.RecordCount).toBe(2);

    const byId = new Map([
      ['AAAABBBB-CCCC-4DDD-8EEE-FFFFFFFFFFFF', { ID: '1' }],
      ['abc', { ID: '2' }],
    ]);
    const tagged = TagCloudEngine.BuildFromTaggedItems(
      [
        { TagName: 'match-uuid', RecordID: 'aaaabbbb-cccc-4ddd-8eee-ffffffffffff' },
        { TagName: 'wrong-case-key', RecordID: 'ABC' },
        { TagName: 'exact-key', RecordID: 'abc' },
      ],
      byId,
    );
    expect(tagged.Items.map((i) => i.Tag).sort()).toEqual(['exact-key', 'match-uuid']);
  });
});
