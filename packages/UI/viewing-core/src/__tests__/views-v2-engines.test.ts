import { describe, it, expect } from 'vitest';
import { EntityFieldInfo, EntityInfo, FieldPermissionAccess, UserInfo } from '@memberjunction/core';
import {
  BUILT_IN_VIEW_TYPE_NAMES,
  VIEW_TYPE_CONFIG_SCHEMAS,
  NormalizeBuiltInViewTypeName,
  NormalizePivotCellVisualization,
  NormalizeViewTypeConfigs,
  CanonicalizeViewTypeConfigs,
  FindViewTypeConfigEntry,
  UpsertViewTypeConfig,
  UpsertViewTypeConfigEntry,
  NormalizeViewingRecordKey,
  AreViewingRecordKeysEqual,
  IsValidIsoCurrencyCode,
  SafeFormatCurrency,
  ValidateTypedViewConfig,
  KanbanGroupingEngine,
  KanbanBoardStateMachine,
  KANBAN_UNASSIGNED_KEY,
  PivotAggregatorEngine,
  ChartSeriesEngine,
  CalendarPlacement,
  ShiftDatePreservingTime,
  ComputeRescheduledDates,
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
    it('exports schemas for all 13 built-in view types', () => {
      expect(BUILT_IN_VIEW_TYPE_NAMES).toHaveLength(13);
      for (const name of BUILT_IN_VIEW_TYPE_NAMES) {
        expect(VIEW_TYPE_CONFIG_SCHEMAS[name]).toBeDefined();
        expect(VIEW_TYPE_CONFIG_SCHEMAS[name].DriverClass).toBe(`${name}ViewType`);
      }
      expect(NormalizeBuiltInViewTypeName('tag_cloud')).toBe('TagCloud');
      expect(NormalizeBuiltInViewTypeName('ChartViewType')).toBe('Chart');
      expect(NormalizeBuiltInViewTypeName('gantt')).toBe('Gantt');
      expect(NormalizeBuiltInViewTypeName('graph')).toBe('Graph');
      expect(NormalizeBuiltInViewTypeName('hierarchy')).toBe('Hierarchy');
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

  describe('Adversarial Review Regression Suite (P0 #3, P1 #8-#12, P2 #17)', () => {
    it('P0 #3: Calendar rescheduling preserves UTC/local time-of-day, respects per-field SQL types, and keeps null ends null', () => {
      // Astra exact UTC repro: March 2 09:30..10:15 shifted +1 day -> March 3 09:30..10:15 (NOT 00:00)
      const startField = { Name: 'StartAt', DateOnly: false, SqlType: 'datetimeoffset' };
      const endField = { Name: 'EndAt', DateOnly: false, SqlType: 'datetimeoffset' };
      const record = {
        ID: 'appt-1',
        StartAt: '2026-03-02T09:30:00.000Z',
        EndAt: '2026-03-02T10:15:00.000Z',
      };
      const item = CalendarPlacement.BuildCalendarItem(record, startField, endField)!;
      const targetDay = CalendarPlacement.AddDays(item.FirstDay, 1);
      const patch = CalendarPlacement.ComputeRescheduledDatePatch(item, targetDay, startField, endField);
      expect(patch['StartAt']).toBe('2026-03-03T09:30:00.000Z');
      expect(patch['EndAt']).toBe('2026-03-03T10:15:00.000Z');

      // Direct ComputeRescheduledDates with null endDate never invents an end date
      const singleRes = ComputeRescheduledDates({
        StartDate: '2026-03-02T09:30:00.000Z',
        EndDate: null,
        DeltaDays: 1,
        StartFieldSqlType: 'datetime2',
      })!;
      expect(singleRes.NewStart.toISOString()).toBe('2026-03-03T09:30:00.000Z');
      expect(singleRes.NewEnd).toBeNull();
      expect(singleRes.FormattedEnd).toBeNull();

      // Mixed SQL types: datetime start + date-only end respected independently
      const mixedRes = ComputeRescheduledDates({
        StartDate: '2026-03-02T14:45:12.500Z',
        EndDate: '2026-03-05',
        DeltaDays: 2,
        StartFieldSqlType: 'datetime',
        EndFieldSqlType: 'date',
      })!;
      expect(mixedRes.FormattedStart).toBe('2026-03-04T14:45:12.500Z');
      expect(mixedRes.FormattedEnd).toBe('2026-03-07');

      // Local wall-clock string preserves local hours/minutes/seconds
      const localInput = '2026-03-07T09:30:45';
      const localDate = new Date(localInput);
      const shiftedLocal = ShiftDatePreservingTime(localDate, 2, {
        SqlType: 'datetime',
        OriginalRawValue: localInput,
      });
      expect(shiftedLocal.getFullYear()).toBe(2026);
      expect(shiftedLocal.getMonth()).toBe(2);
      expect(shiftedLocal.getDate()).toBe(9);
      expect(shiftedLocal.getHours()).toBe(9);
      expect(shiftedLocal.getMinutes()).toBe(30);
      expect(shiftedLocal.getSeconds()).toBe(45);
    });

    it('P0 #3: Timeline Gantt preserves time-of-day and NEVER synthesizes an end date when moving a milestone', () => {
      const entity = new EntityInfo({
        ID: 'ent-tasks',
        Name: 'Tasks',
        Fields: [
          new EntityFieldInfo({ ID: 't1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }),
          new EntityFieldInfo({ ID: 't2', Name: 'Name', Type: 'nvarchar', IsNameField: true, Sequence: 2 }),
          new EntityFieldInfo({ ID: 't3', Name: 'StartAt', Type: 'datetimeoffset', Sequence: 3 }),
          new EntityFieldInfo({ ID: 't4', Name: 'EndAt', Type: 'datetimeoffset', Sequence: 4 }),
        ],
      });

      const proj = TimelineGanttEngine.Build(
        [
          { ID: '1', Name: 'Meeting', StartAt: '2026-03-02T09:30:00.000Z', EndAt: '2026-03-02T10:15:00.000Z' },
          { ID: '2', Name: 'Milestone', StartAt: '2026-03-02T16:00:00.000Z', EndAt: null },
        ],
        {
          StartDateField: 'StartAt',
          EndDateField: 'EndAt',
          TitleField: 'Name',
          ZoomLevel: 'week',
          AnchorDate: new Date('2026-03-02T00:00:00.000Z'),
        },
        entity
      );

      const bars = proj.Swimlanes[0].Bars;
      const meetingBar = bars.find((b) => b.Title === 'Meeting')!;
      const milestoneBar = bars.find((b) => b.Title === 'Milestone')!;

      expect(meetingBar.HasExplicitEndDate).toBe(true);
      expect(meetingBar.PersistedEndDate?.toISOString()).toBe('2026-03-02T10:15:00.000Z');
      expect(milestoneBar.IsMilestone).toBe(true);
      expect(milestoneBar.HasExplicitEndDate).toBe(false);
      expect(milestoneBar.PersistedEndDate).toBeNull();
      expect(milestoneBar.OriginalEndDate).toBeNull();

      // Moving appointment preserves exact 09:30 -> 10:15 duration
      const meetingPatch = TimelineGanttEngine.ComputeDragDatePatch({
        Bar: meetingBar,
        DeltaDays: 1,
        Mode: 'move',
        StartDateField: 'StartAt',
        EndDateField: 'EndAt',
      });
      expect(meetingPatch).toEqual({
        StartAt: '2026-03-03T09:30:00.000Z',
        EndAt: '2026-03-03T10:15:00.000Z',
      });

      // Moving milestone NEVER invents an EndAt value!
      const milestoneShifted = TimelineGanttEngine.ComputeShiftedDates({
        Bar: milestoneBar,
        DeltaDays: 3,
        StartDateField: 'StartAt',
        EndDateField: 'EndAt',
      });
      expect(milestoneShifted.NewStart.toISOString()).toBe('2026-03-05T16:00:00.000Z');
      expect(milestoneShifted.NewEnd).toBeNull();

      const milestonePatch = TimelineGanttEngine.ComputeDragDatePatch({
        Bar: milestoneBar,
        DeltaDays: 3,
        Mode: 'move',
        StartDateField: 'StartAt',
        EndDateField: 'EndAt',
      });
      expect(milestonePatch).toEqual({ StartAt: '2026-03-05T16:00:00.000Z' });
      expect('EndAt' in milestonePatch).toBe(false);

      // resize_end clamps NewEnd >= NewStart and omits EndAt when EndDateField is unconfigured
      const clampedResize = TimelineGanttEngine.ComputeDragDatePatch({
        Bar: meetingBar,
        DeltaDays: -5,
        Mode: 'resize_end',
        StartDateField: 'StartAt',
        EndDateField: 'EndAt',
      });
      expect(clampedResize['EndAt']).toBe('2026-03-02T09:30:00.000Z');

      const noEndFieldResize = TimelineGanttEngine.ComputeDragDatePatch({
        Bar: meetingBar,
        DeltaDays: 2,
        Mode: 'resize_end',
        StartDateField: 'StartAt',
      });
      expect(noEndFieldResize).toEqual({});
    });

    it('P1 #8: TagCloud Tagged Items strictly intersects links with authorized loaded records before aggregating', () => {
      const uuid1Lower = '11111111-1111-4111-8111-111111111111';
      const uuid2Lower = '22222222-2222-4222-8222-222222222222';
      const authorizedRecords = [
        { ID: uuid1Lower, TotalAmount: 100 },
        { ID: uuid2Lower, TotalAmount: 300 },
      ];
      const byId = new Map(authorizedRecords.map((r) => [r.ID, r]));
      const links = [
        // Authorized records (including uppercase RFC-4122 UUID casing)
        { TagName: 'VIP', RecordID: uuid1Lower.toUpperCase(), Weight: 10 },
        { TagName: 'VIP', RecordID: uuid2Lower, Weight: 30 },
        // Unauthorized / filtered-out records outside the active view!
        { TagName: 'VIP', RecordID: '99999999-9999-4999-8999-999999999991', Weight: 999 },
        { TagName: 'SecretOnlyTag', RecordID: '99999999-9999-4999-8999-999999999992', Weight: 500 },
      ];

      const proj = TagCloudAggregatorEngine.BuildFromTaggedItems(links, byId, 20);
      expect(proj.TotalRecords).toBe(2);
      expect(proj.DistinctTagCount).toBe(1);
      expect(proj.Items).toHaveLength(1);
      expect(proj.Items[0].Tag).toBe('VIP');
      expect(proj.Items[0].RecordCount).toBe(2);
      expect(proj.Items[0].Weight).toBe(40);
      expect(proj.Items[0].MatchingRecords).toHaveLength(2);
      expect(proj.Items.some((i) => i.Tag === 'SecretOnlyTag')).toBe(false);

      // AggregateTaggedItems with WeightField + avg over authorized records only
      const avgProj = TagCloudAggregatorEngine.AggregateTaggedItems(
        links,
        { Records: authorizedRecords, PkFieldNames: ['ID'] },
        { WeightField: 'TotalAmount', WeightOp: 'avg' }
      );
      expect(avgProj.Items).toHaveLength(1);
      expect(avgProj.Items[0].Weight).toBe(200); // avg(100, 300), NOT polluted by outside records
    });

    it('P1 #9: ValidateTypedViewConfig rejects nulls on non-nullable fields, wrong types, non-array Pivot.values, and invalid currencyCode', () => {
      const entity = makeMockEntity();

      // Astra repro 1: {"rowFields": null}
      const nullRowFields = ValidateTypedViewConfig('Pivot', { rowFields: null }, entity);
      expect(nullRowFields.Valid).toBe(false);
      expect(nullRowFields.Errors.some((e) => e.includes('rowFields') && e.includes('null'))).toBe(true);

      // Astra repro 2: {"values": "TotalAmount"}
      const stringValues = ValidateTypedViewConfig('Pivot', { values: 'TotalAmount' }, entity);
      expect(stringValues.Valid).toBe(false);
      expect(stringValues.Errors.some((e) => e.includes('values') && e.includes('array'))).toBe(true);

      // Astra repro 3: currencyCode: "$"
      const badCurrency = ValidateTypedViewConfig(
        'Pivot',
        { rowFields: ['Region'], values: [{ field: 'TotalAmount', op: 'sum', format: 'currency', currencyCode: '$' }] },
        entity
      );
      expect(badCurrency.Valid).toBe(false);
      expect(badCurrency.Errors.some((e) => e.includes('currencyCode'))).toBe(true);

      // Valid ISO currency code normalizes to uppercase
      const okCurrency = ValidateTypedViewConfig(
        'Pivot',
        { rowFields: ['Region'], values: [{ field: 'TotalAmount', op: 'sum', format: 'currency', currencyCode: 'eur' }] },
        entity
      );
      expect(okCurrency.Valid).toBe(true);
      expect((okCurrency.NormalizedConfig['values'] as Array<{ currencyCode?: string }>)[0].currencyCode).toBe('EUR');

      // Numeric bounds, non-finite numbers, wrong primitive types
      expect(ValidateTypedViewConfig('Cluster', { k: 1 }, entity).Valid).toBe(false);
      expect(ValidateTypedViewConfig('Cluster', { k: 25 }, entity).Valid).toBe(false);
      expect(ValidateTypedViewConfig('Cluster', { k: Number.NaN }, entity).Valid).toBe(false);
      expect(ValidateTypedViewConfig('Cluster', { dimensions: 4 }, entity).Valid).toBe(false);
      expect(ValidateTypedViewConfig('Grid', { enableInlineEdit: 'true' }, entity).Valid).toBe(false);
      expect(ValidateTypedViewConfig('Grid', { pinnedLeftFields: [123] }, entity).Valid).toBe(false);
      expect(ValidateTypedViewConfig('Kanban', { wipLimits: { Pending: 'not-a-num' } }, entity).Valid).toBe(false);

      // Explicitly nullable fields accept null
      expect(ValidateTypedViewConfig('Cards', { coverField: null, titleField: 'OrderNumber' }, entity).Valid).toBe(true);
      expect(ValidateTypedViewConfig('Kanban', { groupByField: 'Status', swimlaneField: null }, entity).Valid).toBe(true);
      expect(ValidateTypedViewConfig('Chart', { chartType: 'bar', categoryField: 'Region', topN: null }, entity).Valid).toBe(true);

      // SafeFormatCurrency & PivotAggregatorEngine.FormatValue never throw on invalid currencyCode
      expect(IsValidIsoCurrencyCode('USD')).toBe(true);
      expect(IsValidIsoCurrencyCode('$')).toBe(false);
      expect(SafeFormatCurrency(1250, '$')).toContain('1,250');
      expect(
        PivotAggregatorEngine.FormatValue(1250, { Field: 'TotalAmount', Op: 'sum', Format: 'currency', CurrencyCode: '$' })
      ).toContain('1,250');
    });

    it('P1 #10: NormalizeViewTypeConfigs & UpsertViewTypeConfig preserve both array and legacy keyed-object viewTypeConfigs', () => {
      const legacyKeyed = {
        Chart: { chartType: 'bar', categoryField: 'Region' },
        Kanban: { groupByField: 'Status' },
      };

      const normalized = NormalizeViewTypeConfigs(legacyKeyed);
      expect(normalized).toHaveLength(2);
      expect(normalized.find((e) => e.viewTypeId === 'Chart')?.config).toEqual({
        chartType: 'bar',
        categoryField: 'Region',
      });

      const updated = UpsertViewTypeConfig(
        legacyKeyed,
        'vt-kanban-uuid',
        { wipLimits: { Pending: 3 } },
        'merge',
        ['Kanban']
      );
      expect(updated).toHaveLength(2);
      expect(updated.find((e) => e.viewTypeId === 'Chart')?.config).toEqual({
        chartType: 'bar',
        categoryField: 'Region',
      });
      expect(updated.find((e) => e.viewTypeId === 'vt-kanban-uuid')?.config).toEqual({
        groupByField: 'Status',
        wipLimits: { Pending: 3 },
      });
    });

    it('P1 #11: Chart overflow bucket uses isolated sentinel key and NEVER double-counts a real "Other" category', () => {
      // Astra repro 1: A=10, Other=3, B=2, C=1 with topN=2 -> GrandTotal MUST equal 16 (10 + 3 + 2 + 1)
      const proj1 = ChartSeriesEngine.Build(
        [
          { cat: 'A', v: 10 },
          { cat: 'Other', v: 3 },
          { cat: 'B', v: 2 },
          { cat: 'C', v: 1 },
        ],
        { ChartType: 'bar', CategoryField: 'cat', ValueField: 'v', Op: 'sum', SortBy: 'value_desc', MaxCategories: 2 }
      );
      expect(proj1.Series[0].Data).toEqual([10, 3, 3]);
      expect(proj1.GrandTotal).toBe(16);
      expect(proj1.TruncatedCategoryCount).toBe(2);

      // Astra repro 2: A=10, Other=3 with topN=1 -> real "Other" rolled into overflow MUST equal 3, GrandTotal=13 (NOT 16!)
      const proj2 = ChartSeriesEngine.Build(
        [
          { cat: 'A', v: 10 },
          { cat: 'Other', v: 3 },
        ],
        { ChartType: 'pie', CategoryField: 'cat', ValueField: 'v', Op: 'sum', SortBy: 'value_desc', MaxCategories: 1 }
      );
      expect(proj2.Categories).toEqual(['A', 'Other']);
      expect(proj2.Series[0].Data).toEqual([10, 3]);
      expect(proj2.GrandTotal).toBe(13);

      // Repro 3: A=10, Other=3 + tail B=2 -> real Other=3 and overflow=2 stay separate, GrandTotal=15
      const proj3 = ChartSeriesEngine.Build(
        [
          { cat: 'A', v: 10 },
          { cat: 'Other', v: 3 },
          { cat: 'B', v: 2 },
        ],
        { ChartType: 'bar', CategoryField: 'cat', ValueField: 'v', Op: 'sum', SortBy: 'value_desc', MaxCategories: 2 }
      );
      expect(proj3.Series[0].Data).toEqual([10, 3, 2]);
      expect(proj3.GrandTotal).toBe(15);
    });

    it('P1 #12: Pivot export transforms GrandTotals for ShowAs % modes and guarantees unique headers when a column is named "Total"', () => {
      const pctRecords = [
        { Region: 'West', Quarter: 'Q1', TotalAmount: 20 },
        { Region: 'West', Quarter: 'Q2', TotalAmount: 80 },
      ];

      for (const showAs of ['percent_of_row', 'percent_of_col', 'percent_of_total'] as const) {
        const proj = PivotAggregatorEngine.Build(pctRecords, {
          RowFields: ['Region'],
          ColumnFields: ['Quarter'],
          Values: [{ Field: 'TotalAmount', Op: 'sum', Label: 'Revenue', ShowAs: showAs }],
        });
        expect(proj.DisplayGrandTotals['Revenue']).toBeCloseTo(1, 6);
        const matrix = PivotAggregatorEngine.FlattenToExportMatrix(proj, true);
        const grandRow = matrix.Rows[matrix.Rows.length - 1];
        // Bottom-right Grand Total MUST be transformed (1.0 = 100%), NEVER raw 100!
        expect(grandRow[grandRow.length - 1]).toBeCloseTo(1, 6);
      }

      // Duplicate header disambiguation when a data column is literally named "Total"
      const collisionProj = PivotAggregatorEngine.Build(
        [
          { Region: 'West', Bucket: 'Total', TotalAmount: 40 },
          { Region: 'West', Bucket: 'Regular', TotalAmount: 60 },
        ],
        {
          RowFields: ['Region'],
          ColumnFields: ['Bucket'],
          Values: [{ Field: 'TotalAmount', Op: 'sum', Label: 'Revenue' }],
        }
      );
      const collisionMatrix = PivotAggregatorEngine.FlattenToExportMatrix(collisionProj, true);
      expect(new Set(collisionMatrix.Headers.map((h) => h.toLowerCase())).size).toBe(collisionMatrix.Headers.length);
      expect(collisionMatrix.Headers).toEqual(['Region', 'Regular', 'Total', 'Total (Summary)']);
    });

    it('P2 #17: Pivot schema advertises canonical cellVisualization and gracefully normalizes legacy heatmapMode', () => {
      const pivotProps = VIEW_TYPE_CONFIG_SCHEMAS.Pivot.Properties;
      const cellVizProp = pivotProps.find((p) => p.Name === 'cellVisualization');
      expect(cellVizProp).toBeDefined();
      expect(cellVizProp?.Enum).toEqual(['none', 'heatmap', 'databars']);
      expect(pivotProps.some((p) => p.Name === 'heatmapMode')).toBe(false);

      expect(NormalizePivotCellVisualization({ cellVisualization: 'databars' })).toBe('databars');
      expect(NormalizePivotCellVisualization({ heatmapMode: 'data_bars' })).toBe('databars');
      expect(NormalizePivotCellVisualization({ heatmapMode: 'heatmap' })).toBe('heatmap');
      expect(NormalizePivotCellVisualization({})).toBe('none');

      const legacyValidation = ValidateTypedViewConfig('Pivot', { heatmapMode: 'data_bars' });
      expect(legacyValidation.Valid).toBe(true);
      expect(legacyValidation.NormalizedConfig['cellVisualization']).toBe('databars');
      expect(legacyValidation.Warnings.length).toBeGreaterThan(0);

      const badLegacy = ValidateTypedViewConfig('Pivot', { heatmapMode: 'sparkle' });
      expect(badLegacy.Valid).toBe(false);
    });
  });

  describe('GPT 6.3 Astra Round 2 Regression Suite (P0-C, P1-G, P1-H, P1-I, P1-J, P1-K)', () => {
    it('P0-C: Calendar & Timeline date shifts preserve wall-clock time-of-day across America/Chicago DST spring-forward and fall-back transitions', () => {
      const previousTz = process.env['TZ'];
      process.env['TZ'] = 'America/Chicago';
      try {
        // Spring-forward: Mar 7, 2026 23:30 CST shifted +1 day MUST land on Mar 8, 2026 23:30 CDT (NOT Mar 9 00:30!)
        const springLocal = new Date(2026, 2, 7, 23, 30, 0, 0);
        const springShifted = ShiftDatePreservingTime(springLocal, 1, { SqlType: 'datetimeoffset' });
        expect(springLocal.getTimezoneOffset()).toBe(360);
        expect(springShifted.getTimezoneOffset()).toBe(300);
        expect(springShifted.getFullYear()).toBe(2026);
        expect(springShifted.getMonth()).toBe(2);
        expect(springShifted.getDate()).toBe(8);
        expect(springShifted.getHours()).toBe(23);
        expect(springShifted.getMinutes()).toBe(30);

        // Same instant arriving as UTC ISO string ('2026-03-08T05:30:00.000Z' == Mar 7 23:30 CST in Chicago)
        const springRes = ComputeRescheduledDates({
          StartDate: '2026-03-08T05:30:00.000Z',
          EndDate: null,
          DeltaDays: 1,
          StartFieldSqlType: 'datetimeoffset',
        })!;
        expect(springRes.NewStart.getFullYear()).toBe(2026);
        expect(springRes.NewStart.getMonth()).toBe(2);
        expect(springRes.NewStart.getDate()).toBe(8);
        expect(springRes.NewStart.getHours()).toBe(23);
        expect(springRes.NewStart.getMinutes()).toBe(30);
        expect(springRes.NewEnd).toBeNull();
        expect(springRes.FormattedEnd).toBeNull();

        // Fall-back: Nov 1, 2026 00:30 CDT shifted +1 day MUST land on Nov 2, 2026 00:30 CST (NOT Nov 1 23:30!)
        const fallLocal = new Date(2026, 10, 1, 0, 30, 0, 0);
        const fallShifted = ShiftDatePreservingTime(fallLocal, 1, { SqlType: 'datetimeoffset' });
        expect(fallLocal.getTimezoneOffset()).toBe(300);
        expect(fallShifted.getTimezoneOffset()).toBe(360);
        expect(fallShifted.getFullYear()).toBe(2026);
        expect(fallShifted.getMonth()).toBe(10);
        expect(fallShifted.getDate()).toBe(2);
        expect(fallShifted.getHours()).toBe(0);
        expect(fallShifted.getMinutes()).toBe(30);

        // Calendar drag patch across fall-back keeps event on Nov 2 00:30 and preserves null end date
        const startField = { Name: 'StartAt', DateOnly: false, SqlType: 'datetimeoffset' };
        const endField = { Name: 'EndAt', DateOnly: false, SqlType: 'datetimeoffset' };
        const fallItem = CalendarPlacement.BuildCalendarItem(
          { ID: 'fall-1', StartAt: fallLocal.toISOString(), EndAt: null },
          startField,
          endField
        )!;
        const fallPatch = CalendarPlacement.ComputeRescheduledDatePatch(
          fallItem,
          CalendarPlacement.AddDays(fallItem.FirstDay, 1),
          startField,
          endField
        );
        const parsedFallStart = new Date(fallPatch['StartAt']);
        expect(parsedFallStart.getFullYear()).toBe(2026);
        expect(parsedFallStart.getMonth()).toBe(10);
        expect(parsedFallStart.getDate()).toBe(2);
        expect(parsedFallStart.getHours()).toBe(0);
        expect(parsedFallStart.getMinutes()).toBe(30);
        expect('EndAt' in fallPatch).toBe(false);

        // Timeline Gantt shift across spring-forward preserves time-of-day AND keeps milestone EndDate null
        const ganttEntity = new EntityInfo({
          ID: 'ent-gantt-dst',
          Name: 'Schedules',
          Fields: [
            new EntityFieldInfo({ ID: 'g1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }),
            new EntityFieldInfo({ ID: 'g2', Name: 'Name', Type: 'nvarchar', IsNameField: true, Sequence: 2 }),
            new EntityFieldInfo({ ID: 'g3', Name: 'StartAt', Type: 'datetimeoffset', Sequence: 3 }),
            new EntityFieldInfo({ ID: 'g4', Name: 'EndAt', Type: 'datetimeoffset', Sequence: 4 }),
          ],
        });
        const ganttProj = TimelineGanttEngine.Build(
          [
            {
              ID: 'm-1',
              Name: 'Night Deploy',
              StartAt: springLocal.toISOString(),
              EndAt: null,
            },
          ],
          {
            StartDateField: 'StartAt',
            EndDateField: 'EndAt',
            TitleField: 'Name',
            ZoomLevel: 'week',
            AnchorDate: springLocal,
          },
          ganttEntity
        );
        const milestoneBar = ganttProj.Swimlanes[0].Bars[0];
        const shiftedGantt = TimelineGanttEngine.ComputeShiftedDates({
          Bar: milestoneBar,
          DeltaDays: 1,
          StartDateField: 'StartAt',
          EndDateField: 'EndAt',
        });
        expect(shiftedGantt.NewStart.getFullYear()).toBe(2026);
        expect(shiftedGantt.NewStart.getMonth()).toBe(2);
        expect(shiftedGantt.NewStart.getDate()).toBe(8);
        expect(shiftedGantt.NewStart.getHours()).toBe(23);
        expect(shiftedGantt.NewStart.getMinutes()).toBe(30);
        expect(shiftedGantt.NewEnd).toBeNull();
      } finally {
        if (previousTz === undefined) {
          delete process.env['TZ'];
        } else {
          process.env['TZ'] = previousTz;
        }
      }
    });

    it('P1-G: ValidateTypedViewConfig rejects malformed chart & renderer properties AND ChartSeriesEngine survives malformed runtime inputs', () => {
      const entity = makeMockEntity();

      expect(ValidateTypedViewConfig('Chart', { hiddenSeries: 42 }, entity).Valid).toBe(false);
      expect(ValidateTypedViewConfig('Chart', { hiddenSeries: ['Alpha', 99] }, entity).Valid).toBe(false);
      expect(ValidateTypedViewConfig('Chart', { hiddenSeries: ['   '] }, entity).Valid).toBe(false);
      expect(ValidateTypedViewConfig('Chart', { secondarySeriesLabel: 42 }, entity).Valid).toBe(false);
      expect(ValidateTypedViewConfig('Chart', { groupOverflowLabel: 42 }, entity).Valid).toBe(false);
      expect(ValidateTypedViewConfig('Chart', { maxCategories: 'five' }, entity).Valid).toBe(false);
      expect(ValidateTypedViewConfig('Calendar', { maxEventsPerDayCell: 'many' }, entity).Valid).toBe(false);
      expect(ValidateTypedViewConfig('Grid', { pageSize: -5 }, entity).Valid).toBe(false);
      expect(ValidateTypedViewConfig('Kanban', { columnOrder: 42 }, entity).Valid).toBe(false);

      const validChart = ValidateTypedViewConfig(
        'Chart',
        {
          chartType: 'combo',
          categoryField: 'Region',
          valueField: 'TotalAmount',
          hiddenSeries: ['West'],
          secondarySeriesLabel: 'Margin %',
          groupOverflowLabel: 'Remaining',
        },
        entity
      );
      expect(validChart.Valid).toBe(true);
      expect(validChart.NormalizedConfig['hiddenSeries']).toEqual(['West']);
      expect(validChart.NormalizedConfig['secondarySeriesLabel']).toBe('Margin %');
      expect(validChart.NormalizedConfig['groupOverflowLabel']).toBe('Remaining');

      // Malformed runtime inputs from unvalidated persisted JSON must NEVER throw .map/.trim errors
      const malformedComboConfig = {
        ChartType: 'combo',
        CategoryField: 'cat',
        ValueField: 'v',
        SecondaryValueField: 'm',
        Op: 'sum',
        MaxCategories: 1,
        HiddenSeries: 42,
        SecondarySeriesLabel: 42,
        GroupOverflowLabel: 42,
      } as unknown as Parameters<typeof ChartSeriesEngine.Build>[1];
      const safeCombo = ChartSeriesEngine.Build(
        [
          { cat: 'A', v: 100, m: 10 },
          { cat: 'B', v: 50, m: 5 },
        ],
        malformedComboConfig
      );
      expect(safeCombo.Categories).toEqual(['A', 'Other']);
      expect(safeCombo.Series).toHaveLength(2);

      const malformedScatterConfig = {
        ChartType: 'scatter',
        CategoryField: 'x',
        ValueField: 'y',
        HiddenSeries: [42, null, 'Points'],
      } as unknown as Parameters<typeof ChartSeriesEngine.Build>[1];
      const safeScatter = ChartSeriesEngine.Build([{ x: 1, y: 2 }], malformedScatterConfig);
      expect(safeScatter.ScatterPoints).toEqual([]);
      expect(safeScatter.CategoryIsOverflow).toEqual([]);
      expect(safeScatter.OverflowCategoryIndex).toBe(-1);
    });

    it('P1-H: CanonicalizeViewTypeConfigs & UpsertViewTypeConfig deduplicate legacy name-alias and UUID siblings across save/action/reload lifecycle', () => {
      const chartUuid = 'aaaaaaaa-1111-4111-8111-111111111111';
      const initialKeyed = {
        Chart: { topN: 2, chartType: 'bar' },
      };

      // Simulate legacy un-deduplicated viewer save leaving both 'Chart' and chartUuid in array
      const duplicatedAfterViewerSave = [
        ...NormalizeViewTypeConfigs(initialKeyed),
        { viewTypeId: chartUuid, config: { topN: 7, stacked: true } },
      ];
      expect(duplicatedAfterViewerSave).toHaveLength(2);

      // Action update with UUID & alias collapses BOTH entries into ONE canonical entry with topN: 3
      const afterActionUpdate = UpsertViewTypeConfigEntry(
        duplicatedAfterViewerSave,
        chartUuid,
        { topN: 3 },
        'merge',
        ['Chart']
      );
      expect(afterActionUpdate).toHaveLength(1);
      expect(afterActionUpdate[0].viewTypeId).toBe(chartUuid);
      expect(afterActionUpdate[0].config).toEqual({
        chartType: 'bar',
        stacked: true,
        topN: 3,
      });

      // Reload yields topN: 3 (NEVER stale 7 or stale 2!)
      const reloaded = CanonicalizeViewTypeConfigs(afterActionUpdate, [
        { CanonicalId: chartUuid, Aliases: ['Chart', 'chart'] },
      ]);
      expect(reloaded).toHaveLength(1);
      expect(reloaded[0].config['topN']).toBe(3);

      // Even when UUID appears BEFORE stale lowercase alias in raw input, canonical UUID wins on canonicalization/lookup
      const reversedRaw = [
        { viewTypeId: chartUuid, config: { topN: 3 } },
        { viewTypeId: 'chart', config: { topN: 7, chartType: 'bar' } },
      ];
      const resolved = FindViewTypeConfigEntry(reversedRaw, chartUuid, ['Chart']);
      expect(resolved?.viewTypeId).toBe(chartUuid);
      expect(resolved?.config).toEqual({ chartType: 'bar', topN: 3 });
    });

    it('P1-I: ChartProjection distinguishes a real "Other" category from the synthetic overflow "Other" bucket', () => {
      const proj = ChartSeriesEngine.Build(
        [
          { cat: 'Other', v: 100 },
          { cat: 'B', v: 30 },
          { cat: 'C', v: 20 },
        ],
        {
          ChartType: 'bar',
          CategoryField: 'cat',
          ValueField: 'v',
          Op: 'sum',
          SortBy: 'value_desc',
          MaxCategories: 1,
        }
      );

      expect(proj.Categories).toEqual(['Other', 'Other']);
      expect(proj.Series[0].Data).toEqual([100, 50]);
      expect(proj.CategoryIsOverflow).toEqual([false, true]);
      expect(proj.OverflowCategoryIndex).toBe(1);
      expect(proj.TruncatedCategoryCount).toBe(2);
      expect(proj.GrandTotal).toBe(150);

      // When no overflow bucket is created, all flags are false and OverflowCategoryIndex is -1
      const noOverflow = ChartSeriesEngine.Build(
        [
          { cat: 'Other', v: 100 },
          { cat: 'B', v: 30 },
        ],
        {
          ChartType: 'bar',
          CategoryField: 'cat',
          ValueField: 'v',
          Op: 'sum',
          SortBy: 'value_desc',
          MaxCategories: 5,
        }
      );
      expect(noOverflow.Categories).toEqual(['Other', 'B']);
      expect(noOverflow.CategoryIsOverflow).toEqual([false, false]);
      expect(noOverflow.OverflowCategoryIndex).toBe(-1);
    });

    it('P1-J: PivotAggregatorEngine preserves duplicate-label metrics by index across cells, totals, bounds, and export matrix', () => {
      // Case 1: SUM(v) alongside SUM(v) % of total -> exports [150, 1] (NOT [1, 1]!)
      const projShowAs = PivotAggregatorEngine.Build(
        [
          { Group: 'Alpha', Col: 'Q1', v: 100 },
          { Group: 'Alpha', Col: 'Q1', v: 50 },
        ],
        {
          RowFields: ['Group'],
          ColumnFields: ['Col'],
          Values: [
            { Field: 'v', Op: 'sum' },
            { Field: 'v', Op: 'sum', ShowAs: 'percent_of_total' },
          ],
        }
      );
      expect(projShowAs.Rows[0].DisplayCellValues.get('Q1')).toEqual([150, 1]);
      expect(projShowAs.Rows[0].DisplayRowTotalValues).toEqual([150, 1]);
      expect(projShowAs.DisplayGrandTotalValues).toEqual([150, 1]);
      expect(projShowAs.MetricBoundsByIndex).toEqual([
        { Min: 150, Max: 150 },
        { Min: 1, Max: 1 },
      ]);

      const matrixShowAs = PivotAggregatorEngine.FlattenToExportMatrix(projShowAs, true);
      // Row: ['Alpha', 150, 1, 150, 1]
      expect(matrixShowAs.Rows[0]).toEqual(['Alpha', 150, 1, 150, 1]);
      // Grand Total: ['Grand Total', 150, 1, 150, 1]
      expect(matrixShowAs.Rows[1]).toEqual(['Grand Total', 150, 1, 150, 1]);

      // Case 2: Two distinct metrics both explicitly labeled 'Revenue' -> exports [150, 15] (NOT [15, 15]!)
      const projSameLabel = PivotAggregatorEngine.Build(
        [
          { Group: 'Alpha', Col: 'Q1', Gross: 100, Fee: 10 },
          { Group: 'Alpha', Col: 'Q1', Gross: 50, Fee: 5 },
        ],
        {
          RowFields: ['Group'],
          ColumnFields: ['Col'],
          Values: [
            { Field: 'Gross', Op: 'sum', Label: 'Revenue' },
            { Field: 'Fee', Op: 'sum', Label: 'Revenue' },
          ],
        }
      );
      expect(projSameLabel.Rows[0].DisplayCellValues.get('Q1')).toEqual([150, 15]);
      expect(projSameLabel.Rows[0].DisplayRowTotalValues).toEqual([150, 15]);
      expect(projSameLabel.DisplayGrandTotalValues).toEqual([150, 15]);
      expect(projSameLabel.MetricBoundsByIndex).toEqual([
        { Min: 150, Max: 150 },
        { Min: 15, Max: 15 },
      ]);

      const matrixSameLabel = PivotAggregatorEngine.FlattenToExportMatrix(projSameLabel, true);
      expect(matrixSameLabel.Rows[0]).toEqual(['Alpha', 150, 15, 150, 15]);
      expect(matrixSameLabel.Rows[1]).toEqual(['Grand Total', 150, 15, 150, 15]);
    });

    it('P1-K: TagCloud tagged-item intersection preserves case sensitivity on non-UUID PKs while matching mixed-case RFC-4122 UUIDs', () => {
      const upperUuid = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
      const lowerUuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

      expect(NormalizeViewingRecordKey('abc')).toBe('abc');
      expect(NormalizeViewingRecordKey('ABC')).toBe('ABC');
      expect(AreViewingRecordKeysEqual('abc', 'ABC')).toBe(false);
      expect(AreViewingRecordKeysEqual(upperUuid, lowerUuid)).toBe(true);

      // Non-UUID string PK: active record Code='abc' MUST NOT match tags for Code='ABC'
      const nonUuidProj = TagCloudAggregatorEngine.AggregateTaggedItems(
        [
          { TagName: 'LowerOnly', RecordID: 'abc', Weight: 5 },
          { TagName: 'UpperLeaked', RecordID: 'ABC', Weight: 99 },
          { TagName: 'UpperPrefixedLeaked', RecordID: 'Code|ABC', Weight: 88 },
        ],
        {
          Records: [{ Code: 'abc', Name: 'Lowercase record' }],
          PkFieldNames: ['Code'],
        }
      );
      expect(nonUuidProj.Items.map((i) => i.Tag)).toEqual(['LowerOnly']);
      expect(nonUuidProj.Items[0].Weight).toBe(5);
      expect(nonUuidProj.Items.some((i) => i.Tag === 'UpperLeaked')).toBe(false);
      expect(nonUuidProj.Items.some((i) => i.Tag === 'UpperPrefixedLeaked')).toBe(false);

      // Mixed-case RFC-4122 UUID PKs MUST still match
      const uuidProj = TagCloudAggregatorEngine.AggregateTaggedItems(
        [
          { TagName: 'UuidMatched', RecordID: lowerUuid, Weight: 7 },
        ],
        {
          Records: [{ ID: upperUuid, Name: 'UUID record' }],
          PkFieldNames: ['ID'],
        }
      );
      expect(uuidProj.Items.map((i) => i.Tag)).toEqual(['UuidMatched']);
      expect(uuidProj.Items[0].Weight).toBe(7);
    });
  });

  describe('Round 3 Stabilization Regression Suite (P1-2 DST Gap Inversion)', () => {
    it('P1-2: Shifting Mar 7, 2026 02:30-03:00 by +1 day under America/Chicago never inverts Start > End and preserves 30-min duration in Calendar & Timeline Gantt', () => {
      const previousTz = process.env['TZ'];
      process.env['TZ'] = 'America/Chicago';
      try {
        const startLocal = new Date(2026, 2, 7, 2, 30, 0, 0); // Mar 7, 2026 02:30 CST (08:30Z)
        const endLocal = new Date(2026, 2, 7, 3, 0, 0, 0);    // Mar 7, 2026 03:00 CST (09:00Z)
        const thirtyMinutesMs = 30 * 60 * 1000;
        expect(endLocal.getTime() - startLocal.getTime()).toBe(thirtyMinutesMs);

        // 1) ComputeRescheduledDates
        const res = ComputeRescheduledDates({
          StartDate: startLocal,
          EndDate: endLocal,
          DeltaDays: 1,
          StartFieldSqlType: 'datetimeoffset',
          EndFieldSqlType: 'datetimeoffset',
        })!;
        expect(res.NewEnd).not.toBeNull();
        expect(res.NewEnd!.getTime()).toBeGreaterThanOrEqual(res.NewStart.getTime());
        expect(res.NewStart.getFullYear()).toBe(2026);
        expect(res.NewStart.getMonth()).toBe(2);
        expect(res.NewStart.getDate()).toBe(8);
        expect(res.NewStart.getHours()).toBe(3);
        expect(res.NewStart.getMinutes()).toBe(30);
        expect(res.NewEnd!.getHours()).toBe(4);
        expect(res.NewEnd!.getMinutes()).toBe(0);
        expect(res.NewEnd!.getTime() - res.NewStart.getTime()).toBe(thirtyMinutesMs);

        // 2) CalendarPlacement.ComputeRescheduledDatePatch
        const startField = { Name: 'StartAt', DateOnly: false, SqlType: 'datetimeoffset' };
        const endField = { Name: 'EndAt', DateOnly: false, SqlType: 'datetimeoffset' };
        const calItem = CalendarPlacement.BuildCalendarItem(
          { ID: 'dst-gap-1', StartAt: startLocal.toISOString(), EndAt: endLocal.toISOString() },
          startField,
          endField
        )!;
        const calPatch = CalendarPlacement.ComputeRescheduledDatePatch(
          calItem,
          CalendarPlacement.AddDays(calItem.FirstDay, 1),
          startField,
          endField
        );
        const patchedStart = new Date(calPatch['StartAt']);
        const patchedEnd = new Date(calPatch['EndAt']);
        expect(patchedEnd.getTime()).toBeGreaterThanOrEqual(patchedStart.getTime());
        expect(patchedStart.getHours()).toBe(3);
        expect(patchedStart.getMinutes()).toBe(30);
        expect(patchedEnd.getHours()).toBe(4);
        expect(patchedEnd.getMinutes()).toBe(0);
        expect(patchedEnd.getTime() - patchedStart.getTime()).toBe(thirtyMinutesMs);

        // 3) TimelineGanttEngine.ComputeShiftedDates & ComputeDragDatePatch
        const ganttEntity = new EntityInfo({
          ID: 'ent-gantt-dst-gap',
          Name: 'Schedules',
          Fields: [
            new EntityFieldInfo({ ID: 'g1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }),
            new EntityFieldInfo({ ID: 'g2', Name: 'Name', Type: 'nvarchar', IsNameField: true, Sequence: 2 }),
            new EntityFieldInfo({ ID: 'g3', Name: 'StartAt', Type: 'datetimeoffset', Sequence: 3 }),
            new EntityFieldInfo({ ID: 'g4', Name: 'EndAt', Type: 'datetimeoffset', Sequence: 4 }),
          ],
        });
        const ganttProj = TimelineGanttEngine.Build(
          [
            {
              ID: 'gap-bar-1',
              Name: 'Maintenance Window',
              StartAt: startLocal.toISOString(),
              EndAt: endLocal.toISOString(),
            },
          ],
          {
            StartDateField: 'StartAt',
            EndDateField: 'EndAt',
            TitleField: 'Name',
            ZoomLevel: 'day',
            AnchorDate: startLocal,
          },
          ganttEntity
        );
        const bar = ganttProj.Swimlanes[0].Bars[0];
        const shifted = TimelineGanttEngine.ComputeShiftedDates({
          Bar: bar,
          DeltaDays: 1,
          StartDateField: 'StartAt',
          EndDateField: 'EndAt',
        });
        expect(shifted.NewEnd).not.toBeNull();
        expect(shifted.NewEnd!.getTime()).toBeGreaterThanOrEqual(shifted.NewStart.getTime());
        expect(shifted.NewStart.getHours()).toBe(3);
        expect(shifted.NewStart.getMinutes()).toBe(30);
        expect(shifted.NewEnd!.getHours()).toBe(4);
        expect(shifted.NewEnd!.getMinutes()).toBe(0);
        expect(shifted.NewEnd!.getTime() - shifted.NewStart.getTime()).toBe(thirtyMinutesMs);

        const dragPatch = TimelineGanttEngine.ComputeDragDatePatch({
          Bar: bar,
          DeltaDays: 1,
          Mode: 'move',
          StartDateField: 'StartAt',
          EndDateField: 'EndAt',
        });
        expect(new Date(dragPatch['EndAt']).getTime() - new Date(dragPatch['StartAt']).getTime()).toBe(thirtyMinutesMs);

        // 4) Collapsed equal-end edge case: Mar 7 02:30-03:30 (+1 day) -> 03:30-04:30 (60-min duration preserved)
        const sixtyMinRes = ComputeRescheduledDates({
          StartDate: new Date(2026, 2, 7, 2, 30, 0, 0),
          EndDate: new Date(2026, 2, 7, 3, 30, 0, 0),
          DeltaDays: 1,
          StartFieldSqlType: 'datetimeoffset',
          EndFieldSqlType: 'datetimeoffset',
        })!;
        expect(sixtyMinRes.NewEnd!.getTime() - sixtyMinRes.NewStart.getTime()).toBe(60 * 60 * 1000);
        expect(sixtyMinRes.NewStart.getHours()).toBe(3);
        expect(sixtyMinRes.NewEnd!.getHours()).toBe(4);
      } finally {
        if (previousTz === undefined) {
          delete process.env['TZ'];
        } else {
          process.env['TZ'] = previousTz;
        }
      }
    });

    it('validates Cluster.cachedLabels schema and rejects malformed entries', () => {
      const entity = makeMockEntity();
      const valid = ValidateTypedViewConfig(
        'Cluster',
        {
          algorithm: 'kmeans',
          k: 4,
          cachedLabels: {
            fingerprint: 'v1:kmeans:4:0123456789abcdef',
            updatedAt: '2026-12-12T20:00:00.000Z',
            labels: [
              { clusterId: 0, label: 'Revenue Queries', isUserEdited: false },
              { clusterId: 1, label: 'Member Growth', isUserEdited: true },
            ],
          },
        },
        entity
      );
      expect(valid.Valid).toBe(true);
      expect(valid.NormalizedConfig['cachedLabels']).toEqual({
        fingerprint: 'v1:kmeans:4:0123456789abcdef',
        updatedAt: '2026-12-12T20:00:00.000Z',
        labels: [
          { clusterId: 0, label: 'Revenue Queries', isUserEdited: false },
          { clusterId: 1, label: 'Member Growth', isUserEdited: true },
        ],
      });

      expect(
        ValidateTypedViewConfig('Cluster', { cachedLabels: { fingerprint: '', updatedAt: 'now', labels: [] } }, entity).Valid
      ).toBe(false);
      expect(
        ValidateTypedViewConfig(
          'Cluster',
          { cachedLabels: { fingerprint: 'v1:kmeans:2:abcd', updatedAt: 'now', labels: [{ clusterId: 1.5, label: 'Bad' }] } },
          entity
        ).Valid
      ).toBe(false);
      expect(ValidateTypedViewConfig('Cluster', { cachedLabels: null }, entity).Valid).toBe(true);
    });
  });
});
