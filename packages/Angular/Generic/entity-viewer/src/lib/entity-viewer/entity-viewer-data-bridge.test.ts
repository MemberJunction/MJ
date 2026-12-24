import { describe, expect, it, vi } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { DataViewerRelatedRecordEventArgs, type ViewTypeRowLike } from '@memberjunction/ng-data-viewer';
import {
  BuildCanonicalDisplayConfiguration,
  CreateEntityViewDataSource,
  ResolveDataViewerActiveViewType,
  ShouldMountInDataViewer,
  StripUniversalSearchText,
  ToViewDataRequest,
  ToViewDrilldownFilterRequest,
  ToViewRelatedRecordNavigation,
} from './entity-viewer-data-bridge.helper';

const VIEW_TYPES: ViewTypeRowLike[] = [
  { ID: '11111111-1111-4111-8111-111111111111', Name: 'Grid', DriverClass: 'GridViewType' },
  { ID: '22222222-2222-4222-8222-222222222222', Name: 'Timeline', DriverClass: 'TimelineViewType' },
  { ID: '33333333-3333-4333-8333-333333333333', Name: 'Gantt', DriverClass: 'GanttViewType' },
  { ID: '44444444-4444-4444-8444-444444444444', Name: 'Graph', DriverClass: 'GraphViewType' },
  { ID: '55555555-5555-4555-8555-555555555555', Name: 'Hierarchy', DriverClass: 'HierarchyViewType' },
];

function makeTestEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E1111111-1111-4111-8111-111111111111',
    Name: 'Projects',
    DisplayName: 'Projects',
    BaseTable: 'Project',
    BaseView: 'vwProjects',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
      { ID: 'F2', Name: 'Name', Type: 'nvarchar', IsNameField: true, DefaultInView: true, Sequence: 2 },
    ],
  });
}

describe('entity-viewer-data-bridge.helper', () => {
  it('routes ALL 13 built-in modalities to <mj-data-viewer> by default (always and auto) and only custom plugins fall back', () => {
    const allBuiltInKeys = [
      'GridViewType',
      'CardsViewType',
      'KanbanViewType',
      'PivotViewType',
      'ChartViewType',
      'TimelineViewType',
      'GanttViewType',
      'CalendarViewType',
      'MapViewType',
      'TagCloudViewType',
      'GraphViewType',
      'HierarchyViewType',
    ];
    for (const key of allBuiltInKeys) {
      expect(ShouldMountInDataViewer({ key }, {})).toBe(true);
      expect(ShouldMountInDataViewer({ key }, {}, 'always')).toBe(true);
      expect(ShouldMountInDataViewer({ key }, {}, 'auto')).toBe(true);
      expect(ShouldMountInDataViewer({ key }, {}, 'off')).toBe(false);
    }
    expect(ShouldMountInDataViewer({ key: 'TimelineViewType' }, { layoutMode: 'gantt' }, 'always')).toBe(true);
    // ClusterViewType mounts dedicated vector-embedding + AI-label ClusterViewRendererComponent
    expect(ShouldMountInDataViewer({ key: 'ClusterViewType' }, {}, 'always')).toBe(false);
    expect(ShouldMountInDataViewer({ key: 'CustomWidgetViewType' }, {}, 'always')).toBe(false);
    expect(ShouldMountInDataViewer({ key: 'CustomWidgetViewType' }, {}, 'auto')).toBe(false);
  });

  it('delegates Timeline with layoutMode=gantt to Gantt active view type', () => {
    const cfg = {
      viewTypeConfigs: [{ viewTypeId: VIEW_TYPES[1].ID, config: { layoutMode: 'gantt' } }],
    };
    expect(ResolveDataViewerActiveViewType({ key: 'TimelineViewType', viewTypeId: VIEW_TYPES[1].ID }, cfg, VIEW_TYPES)).toBe('Gantt');
  });

  it('builds canonical IDisplayConfiguration preserving camelCase keys and universal settings', () => {
    const cfg = BuildCanonicalDisplayConfiguration({
      EnabledViewTypeIds: [VIEW_TYPES[0].ID, VIEW_TYPES[2].ID],
      FilterText: 'alpha',
      SortState: { field: 'Name', direction: 'asc' },
      ViewTypeConfigs: [{ viewTypeId: VIEW_TYPES[2].ID, config: { zoomLevel: 'week' } }],
    });
    expect(cfg).toEqual({
      enabledViewTypeIds: [VIEW_TYPES[0].ID, VIEW_TYPES[2].ID],
      universalSettings: {
        searchText: 'alpha',
        sort: [{ field: 'Name', direction: 'asc' }],
      },
      viewTypeConfigs: [{ viewTypeId: VIEW_TYPES[2].ID, config: { zoomLevel: 'week' } }],
    });
  });

  it('creates an EntityViewDataSource with save callback', async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const ds = CreateEntityViewDataSource({
      Entity: makeTestEntity(),
      AlternateBaseView: 'Active',
      DefaultExtraFilter: "Status = 'Open'",
      OnSaveDisplayConfiguration: onSave,
    });
    expect(ds.SourceKind).toBe('entity');
    expect(ds.Schema.Fields.length).toBeGreaterThanOrEqual(2);
    const saved = await ds.SaveDisplayConfiguration({ viewTypeConfigs: [] });
    expect(saved).toBe(true);
    expect(onSave).toHaveBeenCalledWith({ viewTypeConfigs: [] });
  });

  it('converts related-record, drilldown, and data-request payloads cleanly', () => {
    const rel = new DataViewerRelatedRecordEventArgs(null, 'Accounts', 'a-1', 'AccountID');
    expect(ToViewRelatedRecordNavigation(rel)).toEqual({ entityName: 'Accounts', recordKey: 'a-1' });
    expect(
      ToViewDrilldownFilterRequest({ Label: 'Open', Filters: [{ Field: 'Status', Value: 'Open' }] }),
    ).toEqual({ Label: 'Open', Filters: [{ Field: 'Status', Value: 'Open' }] });
    expect(ToViewDataRequest({ Sort: [{ field: 'Name', direction: 'desc' }], Page: 2, PageSize: 50, LoadAll: false })).toEqual({
      sort: [{ field: 'Name', direction: 'desc' }],
      page: 2,
      pageSize: 50,
      loadAll: false,
    });
  });

  it('F-10: strips transient searchText while keeping durable universal settings', () => {
    expect(
      StripUniversalSearchText({
        enabledViewTypeIds: [VIEW_TYPES[2].ID],
        universalSettings: { searchText: 'alpha', sort: [{ field: 'Name', direction: 'asc' }] },
        viewTypeConfigs: [{ viewTypeId: VIEW_TYPES[2].ID, config: { zoomLevel: 'week' } }],
      }),
    ).toEqual({
      enabledViewTypeIds: [VIEW_TYPES[2].ID],
      universalSettings: { sort: [{ field: 'Name', direction: 'asc' }] },
      viewTypeConfigs: [{ viewTypeId: VIEW_TYPES[2].ID, config: { zoomLevel: 'week' } }],
    });

    expect(
      StripUniversalSearchText({
        universalSettings: { searchText: 'only-search' },
        viewTypeConfigs: [],
      }),
    ).toEqual({ viewTypeConfigs: [] });
  });
});
