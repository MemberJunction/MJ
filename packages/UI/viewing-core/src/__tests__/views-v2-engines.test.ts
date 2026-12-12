import { describe, it, expect } from 'vitest';
import { EntityFieldInfo, EntityInfo, FieldPermissionAccess, UserInfo } from '@memberjunction/core';
import {
  BUILT_IN_VIEW_TYPE_NAMES,
  VIEW_TYPE_CONFIG_SCHEMAS,
  NormalizeBuiltInViewTypeName,
  ValidateTypedViewConfig,
  KanbanGroupingEngine,
  KanbanBoardStateMachine,
  KANBAN_UNASSIGNED_KEY,
  PivotAggregatorEngine,
  ChartSeriesEngine,
  CalendarPlacement,
  TimelineGanttEngine,
  GridConditionalFormatEngine,
  TagCloudAggregatorEngine,
  ClusterGeometryUtil,
  SpatialFilterUtil,
  CardTemplateEngine,
} from '../index.js';

function makeMockEntity(): EntityInfo {
  const entity = new EntityInfo({
    ID: 'ent-orders',
    Name: 'Orders',
    SchemaName: 'dbo',
    BaseTable: 'Orders',
    BaseView: 'vwOrders',
    Fields: [
      new EntityFieldInfo({ ID: 'f1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }),
      new EntityFieldInfo({ ID: 'f2', Name: 'OrderNumber', Type: 'nvarchar', Length: 50, IsNameField: true, DefaultInView: true, Sequence: 2 }),
      new EntityFieldInfo({ ID: 'f3', Name: 'Status', Type: 'nvarchar', Length: 40, DefaultInView: true, Sequence: 3 }),
      new EntityFieldInfo({ ID: 'f4', Name: 'Tier', Type: 'nvarchar', Length: 40, DefaultInView: true, Sequence: 4 }),
      new EntityFieldInfo({ ID: 'f5', Name: 'Region', Type: 'nvarchar', Length: 40, DefaultInView: true, Sequence: 5 }),
      new EntityFieldInfo({ ID: 'f6', Name: 'TotalAmount', Type: 'money', DefaultInView: true, Sequence: 6 }),
      new EntityFieldInfo({ ID: 'f7', Name: 'OrderDate', Type: 'date', DefaultInView: true, Sequence: 7 }),
      new EntityFieldInfo({ ID: 'f8', Name: 'DeliveryDate', Type: 'date', DefaultInView: true, Sequence: 8 }),
      new EntityFieldInfo({ ID: 'f9', Name: 'Tags', Type: 'nvarchar', Length: 200, Sequence: 9 }),
      new EntityFieldInfo({ ID: 'f10', Name: 'SecretMargin', Type: 'money', Sequence: 10 }),
    ],
  });
  return entity;
}

describe('Views v2 L0 viewing-core engines & schemas', () => {
  describe('Typed View Config Schemas & Validation', () => {
    it('exports schemas for all 10 built-in view types', () => {
      expect(BUILT_IN_VIEW_TYPE_NAMES).toHaveLength(10);
      for (const name of BUILT_IN_VIEW_TYPE_NAMES) {
        expect(VIEW_TYPE_CONFIG_SCHEMAS[name]).toBeDefined();
        expect(VIEW_TYPE_CONFIG_SCHEMAS[name].DriverClass).toBe(`${name}ViewType`);
      }
      expect(NormalizeBuiltInViewTypeName('tag_cloud')).toBe('TagCloud');
      expect(NormalizeBuiltInViewTypeName('ChartViewType')).toBe('Chart');
      expect(NormalizeBuiltInViewTypeName('unknown-type')).toBeNull();
    });

    it('validates canonical field casing, enums, and blocks FLS-denied fields', () => {
      const entity = makeMockEntity();
      const denied = new Set(['secretmargin']);

      const ok = ValidateTypedViewConfig(
        'Kanban',
        { groupByField: 'status', swimlaneField: 'tier', summaryField: 'totalamount', summaryOp: 'SUM', wipLimits: { Pending: 3 } },
        entity,
        denied
      );
      expect(ok.Valid).toBe(true);
      expect(ok.NormalizedConfig['groupByField']).toBe('Status');
      expect(ok.NormalizedConfig['swimlaneField']).toBe('Tier');
      expect(ok.NormalizedConfig['summaryField']).toBe('TotalAmount');
      expect(ok.NormalizedConfig['summaryOp']).toBe('sum');

      const badFls = ValidateTypedViewConfig(
        'Pivot',
        { rowFields: ['Region'], values: [{ field: 'SecretMargin', op: 'sum' }] },
        entity,
        denied
      );
      expect(badFls.Valid).toBe(false);
      expect(badFls.Errors.some((e) => e.includes('FLS-restricted'))).toBe(true);

      const badEnum = ValidateTypedViewConfig('Chart', { chartType: 'radar', categoryField: 'Region' }, entity, denied);
      expect(badEnum.Valid).toBe(false);
      expect(badEnum.Errors[0]).toContain('invalid value');
    });
  });

  describe('KanbanGroupingEngine + KanbanBoardStateMachine', () => {
    const records = [
      { ID: '1', OrderNumber: 'MC-1', Status: 'Pending', Tier: 'Enterprise', TotalAmount: 1200 },
      { ID: '2', OrderNumber: 'MC-2', Status: 'Pending', Tier: 'Enterprise', TotalAmount: 800 },
      { ID: '3', OrderNumber: 'MC-3', Status: 'Pending', Tier: 'Standard', TotalAmount: 400 },
      { ID: '4', OrderNumber: 'MC-4', Status: 'Shipped', Tier: 'Enterprise', TotalAmount: 2500 },
    ];

    it('groups into columns, horizontal swimlanes, WIP flags, and numeric summaries', () => {
      const proj = KanbanGroupingEngine.Group(records, {
        GroupByField: 'Status',
        SwimlaneField: 'Tier',
        SummaryField: 'TotalAmount',
        SummaryOp: 'sum',
        WipLimits: { Pending: 2 },
        CollapsedColumns: ['Shipped'],
      });
      expect(proj.Columns).toHaveLength(2);
      const pending = proj.Columns.find((c) => c.Key === 'Pending')!;
      expect(pending.Count).toBe(3);
      expect(pending.IsOverWipLimit).toBe(true);
      expect(pending.SummaryValue).toBe(2400);
      expect(pending.IsCollapsed).toBe(false);

      const shipped = proj.Columns.find((c) => c.Key === 'Shipped')!;
      expect(shipped.IsCollapsed).toBe(true);
      expect(shipped.SummaryValue).toBe(2500);

      expect(proj.Swimlanes).toHaveLength(2);
      expect(proj.TotalSummaryValue).toBe(4900);
    });

    it('applies optimistic moves with rollback and Shift+click range selection', () => {
      const snap = KanbanBoardStateMachine.ApplyOptimisticMove(
        records,
        {
          CardId: '1',
          GroupByField: 'Status',
          FromColumnKey: 'Pending',
          ToColumnKey: 'Shipped',
          SwimlaneField: 'Tier',
          FromSwimlaneKey: 'Enterprise',
          ToSwimlaneKey: 'Standard',
        },
        (r) => String(r['ID'])
      );
      expect(snap.Changed).toBe(true);
      expect(snap.FieldPatches).toEqual({ Status: 'Shipped', Tier: 'Standard' });
      expect(snap.NextRecords[0]['Status']).toBe('Shipped');

      const reverted = KanbanBoardStateMachine.RevertOptimisticMove(snap);
      expect(reverted[0]['Status']).toBe('Pending');

      const sel = KanbanBoardStateMachine.ComputeSelection(['1', '2', '3', '4'], new Set(['1']), '1', '3', {
        ShiftKey: true,
      });
      expect(Array.from(sel.SelectedIds).sort()).toEqual(['1', '2', '3']);

      const quick = KanbanBoardStateMachine.BuildQuickAddPayload({
        GroupByField: 'Status',
        ColumnKey: KANBAN_UNASSIGNED_KEY,
        TitleField: 'OrderNumber',
        TitleValue: '  MC-99 ',
      });
      expect(quick).toEqual({ Status: null, OrderNumber: 'MC-99' });
    });
  });

  describe('PivotAggregatorEngine (hierarchies, ShowAs %, bounds, export)', () => {
    const records = [
      { Region: 'West', Tier: 'Enterprise', Quarter: 'Q1', TotalAmount: 600 },
      { Region: 'West', Tier: 'Standard', Quarter: 'Q1', TotalAmount: 400 },
      { Region: 'West', Tier: 'Enterprise', Quarter: 'Q2', TotalAmount: 1000 },
      { Region: 'East', Tier: 'Enterprise', Quarter: 'Q1', TotalAmount: 500 },
    ];

    it('emits collapsible parent subtotals, % of row display values, bounds, and export matrix', () => {
      const proj = PivotAggregatorEngine.Build(records, {
        RowFields: ['Region', 'Tier'],
        ColumnFields: ['Quarter'],
        Values: [{ Field: 'TotalAmount', Op: 'sum', Label: 'Revenue', ShowAs: 'percent_of_row', Format: 'currency' }],
        ShowSubtotals: true,
      });
      expect(proj.Rows.some((r) => r.IsSubtotal && r.RowLabels[0] === 'West')).toBe(true);
      const westEnt = proj.Rows.find((r) => !r.IsSubtotal && r.RowLabels[0] === 'West' && r.RowLabels[1] === 'Enterprise')!;
      expect(westEnt.DisplayCells.get('Q1')?.['Revenue']).toBeCloseTo(600 / 1600, 4);
      expect(proj.MetricBounds['Revenue'].Max).toBeGreaterThan(0);

      const matrix = PivotAggregatorEngine.FlattenToExportMatrix(proj);
      expect(matrix.Headers).toEqual(['Region', 'Tier', 'Q1', 'Q2', 'Total']);
      expect(matrix.Rows[matrix.Rows.length - 1][0]).toBe('Grand Total');

      // Collapsing 'West' hides its child leaf rows
      const collapsed = PivotAggregatorEngine.Build(records, {
        RowFields: ['Region', 'Tier'],
        ColumnFields: ['Quarter'],
        Values: [{ Field: 'TotalAmount', Op: 'sum', Label: 'Revenue' }],
        ShowSubtotals: true,
        CollapsedRowKeys: ['West'],
      });
      expect(collapsed.Rows.some((r) => !r.IsSubtotal && r.RowLabels[0] === 'West')).toBe(false);
    });
  });

  describe('ChartSeriesEngine (Combo Bar+Line, Scatter Trendline, HiddenSeries)', () => {
    it('builds dual-axis combo bar+line series and respects HiddenSeries', () => {
      const rows = [
        { Month: '2026-01', TotalAmount: 100, Margin: 20 },
        { Month: '2026-01', TotalAmount: 200, Margin: 40 },
        { Month: '2026-02', TotalAmount: 300, Margin: 60 },
      ];
      const proj = ChartSeriesEngine.Build(rows, {
        ChartType: 'combo',
        CategoryField: 'Month',
        ValueField: 'TotalAmount',
        Op: 'sum',
        SecondaryValueField: 'Margin',
        SecondaryOp: 'avg',
        SecondarySeriesLabel: 'Avg Margin',
      });
      expect(proj.Series).toHaveLength(2);
      expect(proj.Series[0].SeriesRenderType).toBe('bar');
      expect(proj.Series[1].SeriesRenderType).toBe('line');
      expect(proj.Series[1].AxisIndex).toBe(1);
      expect(proj.Series[1].Data).toEqual([30, 60]);
      expect(proj.GrandTotal).toBe(600);
    });

    it('computes exact OLS regression trendline for scatter plots', () => {
      const rows = [
        { X: 1, Y: 3 },
        { X: 2, Y: 5 },
        { X: 3, Y: 7 },
      ];
      const proj = ChartSeriesEngine.Build(rows, {
        ChartType: 'scatter',
        CategoryField: 'X',
        ValueField: 'Y',
        ComputeTrendline: true,
      });
      expect(proj.Trendline).not.toBeNull();
      expect(proj.Trendline!.Slope).toBeCloseTo(2, 5);
      expect(proj.Trendline!.Intercept).toBeCloseTo(1, 5);
      expect(proj.Trendline!.R2).toBeCloseTo(1, 5);
    });
  });

  describe('CalendarPlacement, TimelineGantt, GridFormatting, TagCloud, Cluster & Spatial', () => {
    it('packs continuous multi-day calendar span lanes and collects overflow', () => {
      const week = CalendarPlacement.GetVisibleDays('week', new Date(2026, 4, 6)); // Mon May 4 .. Sun May 10
      const items = [
        { Record: { ID: 'a' }, Start: week[0], FirstDay: week[0], LastDay: week[3], AllDay: true },
        { Record: { ID: 'b' }, Start: week[1], FirstDay: week[1], LastDay: week[4], AllDay: true },
        { Record: { ID: 'c' }, Start: week[1], FirstDay: week[1], LastDay: week[2], AllDay: true },
      ];
      const layout = CalendarPlacement.PackWeekSpanLanes(items, week, 2);
      expect(layout.VisibleSegments).toHaveLength(2);
      expect(layout.VisibleSegments[0].SpanCols).toBe(4);
      expect(layout.OverflowByDay.get(CalendarPlacement.DayKey(week[1]))?.length).toBe(1);
    });

    it('projects Gantt swimlanes and computes drag-reschedule patches', () => {
      const proj = TimelineGanttEngine.Build(
        [
          { Name: 'Launch', Team: 'Core', Start: '2026-05-01', End: '2026-05-10', Pct: 65 },
          { Name: 'QA', Team: 'Core', Start: '2026-05-11', End: '2026-05-15', Pct: 20 },
        ],
        {
          StartDateField: 'Start',
          EndDateField: 'End',
          TitleField: 'Name',
          SwimlaneField: 'Team',
          ProgressField: 'Pct',
          ZoomLevel: 'week',
          AnchorDate: new Date(2026, 4, 8),
        }
      );
      expect(proj.Swimlanes).toHaveLength(1);
      expect(proj.Swimlanes[0].Bars).toHaveLength(2);
      expect(proj.TodayMarkerPct).not.toBeNull();
      const patch = TimelineGanttEngine.ComputeDragDatePatch({
        Bar: proj.Swimlanes[0].Bars[0],
        DeltaDays: 3,
        Mode: 'move',
        StartDateField: 'Start',
        EndDateField: 'End',
        DateOnly: true,
      });
      expect(patch['Start']).toBe('2026-05-04');
      expect(patch['End']).toBe('2026-05-13');
    });

    it('evaluates Grid conditional formatting, footer summaries, and TSV copy', () => {
      const rows = [
        { Status: 'Late', Score: 80 },
        { Status: 'Done', Score: 20 },
      ];
      const rules = [
        { id: 'r1', field: 'Status', style: 'badge' as const, op: 'eq' as const, value: 'Late', tone: 'error' as const },
        { id: 'r2', field: 'Score', style: 'progress_bar' as const, tone: 'brand' as const },
      ];
      const bounds = GridConditionalFormatEngine.ComputeFieldBounds(rows, rules);
      expect(GridConditionalFormatEngine.EvaluateCell('Status', 'Late', rules, bounds).Tone).toBe('error');
      expect(GridConditionalFormatEngine.EvaluateCell('Score', 80, rules, bounds).Ratio).toBeCloseTo(1, 5);
      const totals = GridConditionalFormatEngine.ComputeFooterSummaries(rows, { Score: 'avg' });
      expect(totals[0].Value).toBe(50);
      expect(GridConditionalFormatEngine.FormatRangeAsTsv(rows, ['Status', 'Score'])).toContain('Late\t80');
    });

    it('aggregates weighted Tag Clouds and enforces FLS', () => {
      const entity = makeMockEntity();
      const proj = TagCloudAggregatorEngine.Build(
        [
          { Tags: 'Brie, Gouda', TotalAmount: 500 },
          { Tags: 'Brie; Cheddar', TotalAmount: 300 },
        ],
        { FieldName: 'Tags', WeightField: 'TotalAmount', WeightOp: 'sum' },
        entity
      );
      expect(proj.Items[0].Tag).toBe('Brie');
      expect(proj.Items[0].Weight).toBe(800);
      expect(proj.Items[0].RecordCount).toBe(2);
    });

    it('computes 2D convex hulls, outliers, spatial lasso, and card role overrides', () => {
      const pts = [
        { Id: '1', X: 0, Y: 0, ClusterId: 0 },
        { Id: '2', X: 2, Y: 0, ClusterId: 0 },
        { Id: '3', X: 2, Y: 2, ClusterId: 0 },
        { Id: '4', X: 0, Y: 2, ClusterId: 0 },
        { Id: '5', X: 1, Y: 1, ClusterId: 0 },
      ];
      const hulls = ClusterGeometryUtil.ComputeClusterHulls(pts);
      expect(hulls[0].HullVertices).toHaveLength(4);
      expect(ClusterGeometryUtil.FindNearestNeighbors(pts, '5', 2)).toHaveLength(2);

      const square = [
        { Lat: 0, Lng: 0 },
        { Lat: 0, Lng: 10 },
        { Lat: 10, Lng: 10 },
        { Lat: 10, Lng: 0 },
      ];
      expect(SpatialFilterUtil.PointInPolygon({ Lat: 5, Lng: 5 }, square)).toBe(true);
      expect(SpatialFilterUtil.PointInPolygon({ Lat: 15, Lng: 5 }, square)).toBe(false);
      expect(SpatialFilterUtil.ComputeSpatialHealth(10, 8).MappedPercent).toBe(80);

      const entity = makeMockEntity();
      const autoTpl = CardTemplateEngine.GenerateTemplate(entity);
      const customTpl = CardTemplateEngine.ApplyRoleConfig(entity, autoTpl, {
        titleField: 'OrderNumber',
        metricField: 'TotalAmount',
        badgeField: 'Status',
      });
      expect(customTpl?.badgeField).toBe('Status');
      expect(customTpl?.displayFields[0].name).toBe('TotalAmount');
    });
  });
});
