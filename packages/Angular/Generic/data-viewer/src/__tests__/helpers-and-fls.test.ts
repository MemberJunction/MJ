import { BuildSmartDisplayConfigForModality } from '@memberjunction/display-core';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import type { IDatasetSchema, IDisplayConfiguration } from '@memberjunction/display-core';
import type { IMJDatasetSchema } from '@memberjunction/viewing-core';
import type { ViewTypeRowLike } from '../lib/contracts/data-renderer.contracts';
import {
  ApplyFieldOverridesToSchema,
  ApplyUniversalRefinements,
  BuildChartRenderModel,
  BuildRowKey,
  CanMutateDatasetField,
  CollectDeniedFieldNames,
  DoViewTypeKeysMatch,
  GetViewTypeConfigEntry,
  IsFieldDeniedByFLS,
  IsViewTypeEnabled,
  MapLegacyTimelineToGanttConfig,
  MergeConditionalFormatRules,
  ProjectRowsForFLS,
  ResolveEffectiveViewType,
  ResolveRelatedRecordTarget,
  ShouldDelegateTimelineToGantt,
  UpdateUniversalSettings,
  UpsertViewTypeConfigEntry,
} from '../lib/helpers';

function loadRealViewTypes(): ViewTypeRowLike[] {
  const filePath = resolve(__dirname, '../../../../../../metadata/view-types/.view-types.json');
  const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Array<{
    primaryKey: { ID: string };
    fields: { Name: string; DriverClass: string };
  }>;
  return raw.map((entry) => ({
    ID: entry.primaryKey.ID,
    Name: entry.fields.Name,
    DriverClass: entry.fields.DriverClass,
  }));
}

function createMJSchema(): IMJDatasetSchema {
  return {
    Name: 'Deals',
    DisplayName: 'Deals',
    SourceKind: 'entity',
    KeyFields: ['DealID'],
    TitleField: 'DealName',
    CanRead: true,
    CanUpdate: true,
    DeniedFieldNames: ['MarginSecret'],
    Fields: [
      { Name: 'DealID', DisplayName: 'ID', DataType: 'uuid', IsKey: true, IsEditable: false },
      { Name: 'DealName', DisplayName: 'Deal Name', DataType: 'string', SemanticRole: 'title', IsEditable: true },
      { Name: 'Stage', DisplayName: 'Stage', DataType: 'string', SemanticRole: 'status', IsEditable: true },
      { Name: 'Amount', DisplayName: 'Amount', DataType: 'number', SemanticRole: 'currency', IsEditable: true },
      { Name: 'MarginSecret', DisplayName: 'Margin Secret', DataType: 'number', IsEditable: false, MJ: { IsDeniedByFLS: true } },
      {
        Name: 'AccountID',
        DisplayName: 'Account',
        DataType: 'uuid',
        MJ: { RelatedEntityName: 'Accounts', RelatedEntityFieldName: 'ID' },
      },
      {
        Name: 'EntityID',
        DisplayName: 'Entity ID',
        DataType: 'uuid',
      },
      {
        Name: 'RecordID',
        DisplayName: 'Record',
        DataType: 'string',
        MJ: { EntityIDFieldName: 'EntityID' },
      },
    ],
  };
}

describe('FLS and FK helpers', () => {
  it('identifies FLS-denied fields and blocks mutations on denied or non-editable fields', () => {
    const schema = createMJSchema();
    expect(CollectDeniedFieldNames(schema).has('marginsecret')).toBe(true);
    expect(IsFieldDeniedByFLS(schema, 'MarginSecret')).toBe(true);
    expect(IsFieldDeniedByFLS(schema, 'DealName')).toBe(false);
    expect(CanMutateDatasetField(schema, 'MarginSecret', false)).toBe(false);
    expect(CanMutateDatasetField(schema, 'DealID', false)).toBe(false);
    expect(CanMutateDatasetField(schema, 'DealName', false)).toBe(true);
    expect(CanMutateDatasetField(schema, 'DealName', true)).toBe(false);
  });

  it('strips FLS-denied fields from projected rows', () => {
    const schema = createMJSchema();
    const projected = ProjectRowsForFLS(
      [{ DealID: '1', DealName: 'Acme', Amount: 500, MarginSecret: 99 }],
      schema,
    );
    expect(projected[0]).toEqual({ DealID: '1', DealName: 'Acme', Amount: 500 });
    expect('MarginSecret' in projected[0]).toBe(false);
  });

  it('builds single and composite row keys without assuming ID', () => {
    const singleSchema = createMJSchema();
    expect(BuildRowKey({ DealID: 'abc-123' }, singleSchema)).toBe('abc-123');

    const compositeSchema: IDatasetSchema = {
      Name: 'OrderLines',
      KeyFields: ['OrderID', 'LineNo'],
      Fields: [],
    };
    expect(BuildRowKey({ OrderID: 'ORD-1', LineNo: 2 }, compositeSchema)).toBe('OrderID|ORD-1||LineNo|2');
  });

  it('resolves standard FK and polymorphic FK strictly via EntityIDFieldName', () => {
    const schema = createMJSchema();
    const std = ResolveRelatedRecordTarget(
      { AccountID: 'ACC-1', EntityID: null, RecordID: null },
      'AccountID',
      schema,
    );
    expect(std).toEqual({
      TargetEntityName: 'Accounts',
      RecordKey: 'ACC-1',
      FieldName: 'AccountID',
      IsPolymorphic: false,
    });

    const poly = ResolveRelatedRecordTarget(
      { EntityID: 'Tasks', RecordID: 'TASK-9' },
      'RecordID',
      schema,
    );
    expect(poly).toEqual({
      TargetEntityName: 'Tasks',
      RecordKey: 'TASK-9',
      FieldName: 'RecordID',
      IsPolymorphic: true,
    });

    expect(ResolveRelatedRecordTarget({ MarginSecret: 42 }, 'MarginSecret', schema)).toBeNull();
  });
});

describe('Display configuration and Timeline->Gantt delegation', () => {
  it('delegates saved Timeline views with layoutMode: gantt to Gantt and maps config keys', () => {
    expect(ShouldDelegateTimelineToGantt('Timeline', { layoutMode: 'gantt' })).toBe(true);
    expect(ShouldDelegateTimelineToGantt('TimelineViewType', { layoutMode: 'feed' })).toBe(false);
    expect(ShouldDelegateTimelineToGantt('Grid', { layoutMode: 'gantt' })).toBe(false);

    const cfg: IDisplayConfiguration = {
      viewTypeConfigs: [
        {
          viewTypeId: 'Timeline',
          config: {
            layoutMode: 'gantt',
            dateFieldName: 'StartDate',
            endDateFieldName: 'EndDate',
            swimlaneField: 'Owner',
            zoomLevel: 'month',
            showTodayMarker: true,
          },
        },
      ],
    };
    const resolved = ResolveEffectiveViewType('Timeline', cfg);
    expect(resolved).toEqual({ EffectiveViewTypeName: 'Gantt', DelegatedFromTimelineGantt: true });

    const mapped = MapLegacyTimelineToGanttConfig({
      layoutMode: 'gantt',
      dateFieldName: 'StartDate',
      endDateFieldName: 'EndDate',
      swimlaneField: 'Owner',
      zoomLevel: 'quarter',
    });
    expect(mapped.startDateField).toBe('StartDate');
    expect(mapped.endDateField).toBe('EndDate');
    expect(mapped.swimlaneField).toBe('Owner');
    expect(mapped.zoomLevel).toBe('quarter');
  });

  it('preserves parallel per-view configs and universal settings immutably', () => {
    let cfg: IDisplayConfiguration = {
      enabledViewTypeIds: ['Grid', 'Gantt', 'Kanban'],
      universalSettings: { searchText: 'alpha', sort: [{ field: 'Amount', direction: 'desc' }] },
      viewTypeConfigs: [{ viewTypeId: 'Grid', config: { density: 'compact' } }],
    };
    cfg = UpsertViewTypeConfigEntry(cfg, 'Kanban', { groupByField: 'Stage' });
    cfg = UpdateUniversalSettings(cfg, { searchText: 'beta' });

    expect(cfg.viewTypeConfigs?.length).toBe(2);
    expect(cfg.universalSettings?.searchText).toBe('beta');
    expect(cfg.universalSettings?.sort).toEqual([{ field: 'Amount', direction: 'desc' }]);
    expect(IsViewTypeEnabled(cfg.enabledViewTypeIds, 'Gantt', 'Gantt', 'GanttViewType')).toBe(true);
    expect(IsViewTypeEnabled(cfg.enabledViewTypeIds, 'Map', 'Map', 'MapViewType')).toBe(false);
  });

  it('applies universal search, filter, sort, fieldOverrides, and conditional rules while respecting FLS', () => {
    const schema = createMJSchema();
    const rows = [
      { DealID: '1', DealName: 'Alpha', Stage: 'Won', Amount: 100, MarginSecret: 'secret-token' },
      { DealID: '2', DealName: 'Beta', Stage: 'Open', Amount: 300, MarginSecret: 'other-secret' },
      { DealID: '3', DealName: 'Gamma', Stage: 'Won', Amount: 200, MarginSecret: 'third-secret' },
    ];

    const secretFiltered = ApplyUniversalRefinements(rows, { searchText: 'secret-token' }, schema);
    expect(secretFiltered).toHaveLength(0);

    const refined = ApplyUniversalRefinements(
      rows,
      {
        clientFilter: { logic: 'and', filters: [{ field: 'Stage', operator: 'eq', value: 'Won' }] },
        sort: [{ field: 'Amount', direction: 'desc' }],
      },
      schema,
    );
    expect(refined.map((r) => r['DealID'])).toEqual(['3', '1']);

    const overridden = ApplyFieldOverridesToSchema(schema, [
      { fieldName: 'DealName', displayName: 'Opportunity', hidden: false, width: 240, sequence: 1 },
      { fieldName: 'Stage', hidden: true, sequence: 2 },
    ]);
    const dealField = overridden?.Fields.find((f) => f.Name === 'DealName');
    const stageField = overridden?.Fields.find((f) => f.Name === 'Stage');
    expect(dealField?.DisplayName).toBe('Opportunity');
    expect(dealField?.Capabilities?.DefaultColumnWidth).toBe(240);
    expect(stageField?.Capabilities?.DefaultVisible).toBe(false);

    const merged = MergeConditionalFormatRules(
      [{ id: 'r1', field: 'Amount', style: 'badge', tone: 'success' }],
      [
        { id: 'r1', field: 'Amount', style: 'heatmap', tone: 'brand' },
        { id: 'r2', field: 'Stage', style: 'text_color', tone: 'warning' },
      ],
    );
    expect(merged.map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(merged[0].style).toBe('badge');
  });

  it('projects chart series cleanly across variants and respects FLS', () => {
    const schema = createMJSchema();
    const rows = [
      { Stage: 'Open', Amount: 100 },
      { Stage: 'Open', Amount: 200 },
      { Stage: 'Won', Amount: 500 },
    ];
    const bar = BuildChartRenderModel(
      rows,
      { chartType: 'bar', categoryField: 'Stage', valueField: 'Amount', op: 'sum' },
      schema,
      CollectDeniedFieldNames(schema),
    );
    expect(bar.RestrictedByFls).toBe(false);
    expect(bar.Categories).toContain('Open');
    expect(bar.BarSeries[0].Values.reduce((a, b) => (a ?? 0) + (b ?? 0), 0)).toBe(800);

    const restricted = BuildChartRenderModel(
      rows,
      { chartType: 'bar', categoryField: 'Stage', valueField: 'MarginSecret', op: 'sum' },
      schema,
      CollectDeniedFieldNames(schema),
    );
    expect(restricted.RestrictedByFls).toBe(true);
  });

  it('matches real MJ: View Types UUIDs case-insensitively and preserves UUID key on writeback', () => {
    const viewTypes = loadRealViewTypes();
    const gridRow = viewTypes.find((r) => r.Name === 'Grid')!;
    const kanbanRow = viewTypes.find((r) => r.Name === 'Kanban')!;
    const timelineRow = viewTypes.find((r) => r.Name === 'Timeline')!;

    expect(DoViewTypeKeysMatch(kanbanRow.ID.toLowerCase(), 'Kanban', viewTypes)).toBe(true);
    expect(DoViewTypeKeysMatch(kanbanRow.ID.toUpperCase(), 'KanbanViewType', viewTypes)).toBe(true);
    expect(IsViewTypeEnabled([gridRow.ID.toLowerCase(), kanbanRow.ID.toUpperCase()], kanbanRow.ID, 'Kanban', 'KanbanViewType', viewTypes)).toBe(true);
    expect(IsViewTypeEnabled([gridRow.ID], timelineRow.ID, 'Timeline', 'TimelineViewType', viewTypes)).toBe(false);

    const cfg: IDisplayConfiguration = {
      enabledViewTypeIds: [gridRow.ID, kanbanRow.ID, timelineRow.ID],
      viewTypeConfigs: [
        { viewTypeId: kanbanRow.ID.toLowerCase(), config: { groupByField: 'Stage' } },
        { viewTypeId: timelineRow.ID.toUpperCase(), config: { layoutMode: 'gantt', dateFieldName: 'StartDate', endDateFieldName: 'EndDate' } },
      ],
    };

    expect(GetViewTypeConfigEntry<Record<string, unknown>>(cfg, 'Kanban', viewTypes)).toEqual({ groupByField: 'Stage' });
    expect(ResolveEffectiveViewType(timelineRow.ID.toLowerCase(), cfg, viewTypes)).toEqual({
      EffectiveViewTypeName: 'Gantt',
      DelegatedFromTimelineGantt: true,
    });

    const updated = UpsertViewTypeConfigEntry(cfg, 'Kanban', { groupByField: 'Status', compactMode: true }, viewTypes);
    expect(updated.viewTypeConfigs).toHaveLength(2);
    expect(updated.viewTypeConfigs?.[0].viewTypeId).toBe(kanbanRow.ID.toLowerCase());
    expect(updated.viewTypeConfigs?.[0].config).toEqual({ groupByField: 'Status', compactMode: true });
  });
});

describe('Phase 4B unified smart defaults in ng-data-viewer', () => {
  it('resolves Category x Status Heatmap for Pivot, Category for Kanban/Chart, and multi-term field for TagCloud', () => {
    const schema: IDatasetSchema = {
      Name: 'MJ: Queries',
      DisplayName: 'Queries',
      KeyFields: ['ID'],
      TitleField: 'Name',
      Fields: [
        { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true },
        { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title' },
        { Name: 'CategoryID', DisplayName: 'Category ID', DataType: 'uuid', DisplayValueField: 'Category' },
        { Name: 'Category', DisplayName: 'Category', DataType: 'string', SemanticRole: 'category' },
        { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status', AllowedValues: ['Approved', 'Pending'] },
        { Name: 'Dialect', DisplayName: 'Dialect', DataType: 'string' },
      ],
    };
    const rows = [
      { ID: '1', Name: 'Q1', CategoryID: '17AFCCEC-6A37-EF11-86D4-000D3A4E707E', Category: 'Admin', Status: 'Approved', Dialect: 'T-SQL' },
      { ID: '2', Name: 'Q2', CategoryID: '17AFCCEC-6A37-EF11-86D4-000D3A4E707E', Category: 'Admin', Status: 'Pending', Dialect: 'T-SQL' },
      { ID: '3', Name: 'Q3', CategoryID: '1FCA9C31-3AD9-4725-A001-000D3A4E707E', Category: 'Predictive Studio', Status: 'Approved', Dialect: 'T-SQL' },
      { ID: '4', Name: 'Q4', CategoryID: '1FCA9C31-3AD9-4725-A001-000D3A4E707E', Category: 'Predictive Studio', Status: 'Approved', Dialect: 'T-SQL' },
      { ID: '5', Name: 'Q5', CategoryID: '5FB6FAFF-8904-490D-9001-000D3A4E707E', Category: 'Conversations', Status: 'Approved', Dialect: 'T-SQL' },
      { ID: '6', Name: 'Q6', CategoryID: '6C8C5BA5-D9D1-47A1-8001-000D3A4E707E', Category: 'AI', Status: 'Approved', Dialect: 'T-SQL' },
    ];
    const pivot = BuildSmartDisplayConfigForModality('Pivot', schema, rows, {});
    expect(pivot['rowFields']).toEqual(['Category']);
    expect(pivot['columnFields']).toEqual(['Status']);
    expect(pivot['cellVisualization']).toBe('heatmap');
    expect(BuildSmartDisplayConfigForModality('Kanban', schema, rows, {})['groupByField']).toBe('Category');
    expect(BuildSmartDisplayConfigForModality('Chart', schema, rows, {})['categoryField']).toBe('Category');
    expect(BuildSmartDisplayConfigForModality('TagCloud', schema, rows, {})['fieldName']).toBe('Category');
  });
});
