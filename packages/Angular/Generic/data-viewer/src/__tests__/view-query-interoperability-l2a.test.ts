// @vitest-environment jsdom
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, type IMetadataProvider, type QueryInfo, type RunQueryParams } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import * as ViewingCore from '@memberjunction/viewing-core';
import {
  BaseFormDetailContributionDriver,
  FORM_DETAIL_CONTRIBUTION_DRIVER_KEY,
  type FormDetailContributionMountRequest,
  type IMJDatasetSchema,
} from '@memberjunction/viewing-core';
import type {
  GridDetailFormContributionPanelConfig,
  GridDetailRelatedQueryPanelConfig,
  GridDetailRelatedViewPanelConfig,
  GridMasterDetailSlotConfig,
  IDisplayConfiguration,
} from '@memberjunction/display-core';
import {
  DataViewerConfigureDrilldownEventArgs,
  DataViewerDrilldownNavigateEventArgs,
  GridRowDetailComposerComponent,
  MJDataViewerComponent,
  MJ_DATA_VIEWER_COMPONENT_TOKEN,
  MasterDetailPropSheetComponent,
} from '../public-api';

describe('L2A View <-> Query Interoperability (ng-data-viewer)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('executes related-query with ParentQueryParameters pass-through, adopts target ViewType, renders provenance pill, and emits DrilldownNavigateRequested', async () => {
    const runQuerySpy = vi.fn().mockResolvedValue({
      Success: true,
      Results: [{ Category: 'Alpine', Revenue: 8400 }],
    });

    const mockProvider = {
      CurrentUser: { ID: 'u-1', Name: 'Amith', UserRoles: [] },
      Entities: [],
      Queries: [
        {
          ID: 'q-cat-breakdown',
          Name: 'Cohort Category Breakdown',
          Status: 'Approved',
          Parameters: [
            { Name: 'CohortYear', Type: 'number', IsRequired: true, IsServerSet: false },
            { Name: 'Region', Type: 'string', IsRequired: false, IsServerSet: false },
          ],
          Fields: [
            { Name: 'Category', SQLBaseType: 'nvarchar' },
            { Name: 'Revenue', SQLBaseType: 'decimal', IsSummary: true },
          ],
          Entities: [],
          UserCanRun: () => true,
          UserHasRunPermissions: () => true,
        } as unknown as QueryInfo,
      ],
      EntityByName: () => undefined,
      RunQuery: runQuerySpy,
      RunViews: vi.fn().mockResolvedValue([]),
    } as unknown as IMetadataProvider;

    vi.spyOn(ViewingCore, 'ResolveAccessibleQueryDetailConfig').mockResolvedValue({
      QueryID: 'q-cat-breakdown',
      QueryName: 'Cohort Category Breakdown',
      Status: 'Approved',
      ViewTypeID: 'Chart',
      ViewTypeName: 'Chart',
      DisplayConfiguration: {
        viewTypeConfigs: [{ viewTypeId: 'Chart', config: { chartType: 'bar' } }],
      },
      QueryInfo: mockProvider.Queries[0]!,
      Parameters: [
        { Name: 'CohortYear', Type: 'number', IsRequired: true, IsServerSet: false },
        { Name: 'Region', Type: 'string', IsRequired: false, IsServerSet: false },
      ],
    });

    TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent],
      providers: [{ provide: MJ_DATA_VIEWER_COMPONENT_TOKEN, useValue: MJDataViewerComponent }],
    });

    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;
    const navEvents: DataViewerDrilldownNavigateEventArgs[] = [];
    comp.DrilldownNavigateRequested.subscribe((e) => navEvents.push(e));

    const queryPanel: GridDetailRelatedQueryPanelConfig = {
      id: 'rq-1',
      type: 'related-query',
      queryId: 'q-cat-breakdown',
      queryName: 'Cohort Category Breakdown',
      parameterBindings: [
        { parameterName: 'CohortYear', source: 'row-field', parentField: 'CohortYear' },
        { parameterName: 'Region', source: 'parent-param', parentParam: 'Region' },
      ],
      viewType: 'inherit',
    };

    comp.Provider = mockProvider;
    comp.Schema = {
      Name: 'Member LTV by Cohort Year',
      SourceKind: 'query',
      KeyFields: [],
      Fields: [
        { Name: 'CohortYear', DisplayName: 'Cohort Year', DataType: 'number' },
        { Name: 'LTV', DisplayName: 'LTV', DataType: 'number', IsAggregate: true },
      ],
    } as IMJDatasetSchema;
    comp.Record = { CohortYear: 2025, LTV: 12000 };
    comp.RowKey = 'qk:1234567890abcdef';
    comp.ParentQueryParameters = { Region: 'Midwest' };
    comp.MasterDetail = { enabled: true, panels: [queryPanel] };
    fixture.detectChanges();

    await vi.waitFor(() => expect(runQuerySpy).toHaveBeenCalledTimes(1));
    const callArg = runQuerySpy.mock.calls[0]![0] as RunQueryParams;
    expect(callArg.QueryID).toBe('q-cat-breakdown');
    expect(callArg.Parameters).toEqual({ CohortYear: 2025, Region: 'Midwest' });

    await vi.waitFor(() => expect(comp.GetPanelState('rq-1')?.Loaded).toBe(true));
    fixture.detectChanges();

    expect(comp.GetPanelState('rq-1')?.Error).toBeNull();
    expect(comp.GetPanelState('rq-1')?.EffectiveViewType).toBe('Chart');
    const pill = fixture.nativeElement.querySelector('[data-testid="detail-provenance-pill"]');
    expect(pill?.textContent).toContain('@CohortYear=2025');
    expect(pill?.textContent).toContain('@Region=Midwest');

    const openBtn = fixture.nativeElement.querySelector('[data-testid="detail-open-full-query-btn"]') as HTMLButtonElement;
    expect(openBtn).not.toBeNull();
    openBtn.click();
    expect(navEvents).toHaveLength(1);
    expect(navEvents[0]!.TargetKind).toBe('query');
    expect(navEvents[0]!.Options.QueryID).toBe('q-cat-breakdown');
    expect(navEvents[0]!.Options.Parameters).toEqual({ CohortYear: 2025, Region: 'Midwest' });
  });

  it('executes Query -> View related-view with generalized filterBindings (date-bucket + IS NULL) and emits Open Full View', async () => {
    const runViewSpy = vi.fn().mockResolvedValue({
      Success: true,
      Results: [{ ID: 'ord-1', OrderDate: '2025-10-15', Total: 250 }],
    });
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewSpy } as unknown as RunView);

    const ordersEntity = {
      ID: 'ent-orders',
      Name: 'Orders',
      DisplayName: 'Orders',
      DisplayNameOrName: 'Orders',
      Fields: [
        { Name: 'ID', DisplayName: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'OrderDate', DisplayName: 'Order Date', Type: 'datetime' },
        { Name: 'Segment', DisplayName: 'Segment', Type: 'nvarchar' },
        { Name: 'Total', DisplayName: 'Total', Type: 'decimal' },
      ],
      PrimaryKeys: [{ Name: 'ID' }],
      FirstPrimaryKey: { Name: 'ID' },
      GetUserPermisions: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
    };
    const mockProvider = {
      CurrentUser: { ID: 'u-1', Name: 'Amith', UserRoles: [] },
      Entities: [ordersEntity],
      EntityByName: (name: string) => (name === 'Orders' ? ordersEntity : undefined),
      RunViews: vi.fn().mockResolvedValue([]),
    } as unknown as IMetadataProvider;

    TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent],
      providers: [{ provide: MJ_DATA_VIEWER_COMPONENT_TOKEN, useValue: MJDataViewerComponent }],
    });
    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;
    const navEvents: DataViewerDrilldownNavigateEventArgs[] = [];
    comp.DrilldownNavigateRequested.subscribe((e) => navEvents.push(e));

    const viewPanel: GridDetailRelatedViewPanelConfig = {
      id: 'rv-month',
      type: 'related-view',
      relatedEntityName: 'Orders',
      foreignKeyField: '',
      filterBindings: [
        { targetField: 'OrderDate', op: 'date-bucket', source: 'row-field', parentField: 'OrderMonth', dateGranularity: 'month' },
        { targetField: 'Segment', op: 'eq', source: 'row-field', parentField: 'Segment', matchNullAsIsNull: true },
      ],
    };

    comp.Provider = mockProvider;
    comp.Schema = {
      Name: 'Monthly Revenue',
      SourceKind: 'query',
      KeyFields: [],
      Fields: [
        { Name: 'OrderMonth', DisplayName: 'Order Month', DataType: 'string' },
        { Name: 'Segment', DisplayName: 'Segment', DataType: 'string' },
      ],
    } as IMJDatasetSchema;
    comp.Record = { OrderMonth: '2025-10', Segment: null };
    comp.RowKey = 'qk:abcdef1234567890';
    comp.MasterDetail = { enabled: true, panels: [viewPanel] };
    fixture.detectChanges();

    await vi.waitFor(() => expect(runViewSpy).toHaveBeenCalledTimes(1));
    expect(runViewSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        EntityName: 'Orders',
        ExtraFilter: {
          default: "([OrderDate] >= '2025-10-01' AND [OrderDate] < '2025-11-01') AND [Segment] IS NULL",
          sqlserver: "([OrderDate] >= '2025-10-01' AND [OrderDate] < '2025-11-01') AND [Segment] IS NULL",
          postgresql: '("OrderDate" >= \'2025-10-01\' AND "OrderDate" < \'2025-11-01\') AND "Segment" IS NULL',
        },
      }),
    );

    await vi.waitFor(() => expect(comp.GetPanelState('rv-month')?.Loaded).toBe(true));
    fixture.detectChanges();

    const openBtn = fixture.nativeElement.querySelector('[data-testid="detail-open-full-view-btn"]') as HTMLButtonElement;
    expect(openBtn).not.toBeNull();
    openBtn.click();
    expect(navEvents).toHaveLength(1);
    expect(navEvents[0]!.TargetKind).toBe('view');
    expect(navEvents[0]!.Options.EntityName).toBe('Orders');
  });

  it('mounts form-contribution on a Query row using entityAnchor and shows missing-key when anchor value is null', async () => {
    const mountRequests: FormDetailContributionMountRequest[] = [];
    const mockDriver = {
      ListContributionsForEntity: vi.fn().mockResolvedValue([]),
      MountContribution: vi.fn().mockImplementation(async (_host: unknown, req: FormDetailContributionMountRequest) => {
        mountRequests.push(req);
        return { Destroy: vi.fn(), UpdateRecord: vi.fn().mockResolvedValue(undefined) };
      }),
    };
    vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation((baseClass, key) => {
      if (baseClass === BaseFormDetailContributionDriver && key === FORM_DETAIL_CONTRIBUTION_DRIVER_KEY) {
        return mockDriver as unknown as BaseFormDetailContributionDriver;
      }
      return null;
    });

    TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent],
    });
    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;

    const panel: GridDetailFormContributionPanelConfig = {
      id: 'fc-member',
      type: 'form-contribution',
      title: 'Memberships',
      contributionKey: 'PersonMembershipPanel',
      entityAnchor: { entityName: 'People', keyField: 'CanonicalPersonID' },
    };

    comp.Provider = { CurrentUser: { ID: 'u-1' }, Entities: [] } as unknown as IMetadataProvider;
    comp.Schema = {
      Name: 'Member Engagement Summary',
      SourceKind: 'query',
      KeyFields: [],
      Fields: [{ Name: 'CanonicalPersonID', DisplayName: 'Person', DataType: 'uuid' }],
    } as IMJDatasetSchema;
    comp.Record = { CanonicalPersonID: 'person-777' };
    comp.RowKey = 'qk:aaaa1111bbbb2222';
    comp.MasterDetail = { enabled: true, panels: [panel] };
    fixture.detectChanges();

    await vi.waitFor(() => expect(mountRequests).toHaveLength(1));
    expect(mountRequests[0]!.EntityName).toBe('People');
    expect(mountRequests[0]!.RowKey).toBe('person-777');

    // Now test missing anchor key -> graceful missing-key state
    comp.Record = { CanonicalPersonID: null };
    fixture.detectChanges();
    await Promise.resolve();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="detail-contribution-missing-key"]')).not.toBeNull();
  });

  it('M4-R: suppresses Open Full Record button and OpenRecordRequested on anchorless Query record-overview panels', () => {
    TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent],
      providers: [{ provide: MJ_DATA_VIEWER_COMPONENT_TOKEN, useValue: MJDataViewerComponent }],
    });
    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;
    const opens: unknown[] = [];
    comp.OpenRecordRequested.subscribe((e) => opens.push(e));

    comp.Schema = {
      Name: 'Cohort Summary Query',
      SourceKind: 'query',
      KeyFields: [],
      Fields: [
        { Name: 'CohortYear', DisplayName: 'Cohort Year', DataType: 'number' },
        { Name: 'Revenue', DisplayName: 'Revenue', DataType: 'number', IsAggregate: true },
      ],
    } as IMJDatasetSchema;
    comp.Record = { CohortYear: 2025, Revenue: 42000 };
    comp.RowKey = 'qk:abcdef1234567890';
    const overviewPanel = { id: 'ov-1', type: 'record-overview' as const, showOpenRecordButton: true };
    comp.MasterDetail = { enabled: true, panels: [overviewPanel] };
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="detail-open-record-btn"]')).toBeNull();
    comp.OnOpenFullRecord(overviewPanel);
    expect(opens).toHaveLength(0);
  });

  it('renders 1-click "Connect a Detail View or Query" CTA on unconfigured aggregated Query drilldown and target-bound composer when drilldownTarget is configured', async () => {
    TestBed.configureTestingModule({
      imports: [MJDataViewerComponent],
    });
    const fixture = TestBed.createComponent(MJDataViewerComponent);
    const viewer = fixture.componentInstance;
    const configEvents: DataViewerConfigureDrilldownEventArgs[] = [];
    viewer.ConfigureDrilldownRequested.subscribe((e) => configEvents.push(e));

    const aggSchema: IMJDatasetSchema = {
      Name: 'Monthly Revenue',
      SourceKind: 'query',
      KeyFields: [],
      Fields: [
        { Name: 'OrderMonth', DisplayName: 'Order Month', DataType: 'string', MJ: { IsSummary: false } },
        { Name: 'TotalRevenue', DisplayName: 'Total Revenue', DataType: 'number', IsAggregate: true, MJ: { IsSummary: true } },
      ],
    };

    viewer.Schema = aggSchema;
    viewer.Data = [
      { OrderMonth: '2025-10', TotalRevenue: 12000 },
      { OrderMonth: '2025-11', TotalRevenue: 18500 },
    ];
    viewer.ActiveViewType = 'Chart';
    viewer.DisplayConfiguration = {
      viewTypeConfigs: [
        {
          viewTypeId: 'Chart',
          config: {
            chartType: 'bar',
            categoryField: 'OrderMonth',
            valueField: 'TotalRevenue',
            drilldownTabs: [
              {
                id: 'OrderMonth=2025-10',
                label: '2025-10',
                filterPredicates: [{ Field: 'OrderMonth', Value: '2025-10' }],
              },
            ],
            activeDrilldownTabId: 'OrderMonth=2025-10',
          },
        },
      ],
    };
    fixture.detectChanges();
    await Promise.resolve();
    fixture.detectChanges();

    // Unconfigured aggregated Query -> shows 1-click Connect CTA button!
    const connectBtn = fixture.nativeElement.querySelector('[data-testid="chart-drilldown-connect-target-btn"]') as HTMLButtonElement;
    expect(connectBtn).not.toBeNull();
    expect(connectBtn.textContent).toContain('Connect a Detail View or Query');
    connectBtn.click();
    expect(configEvents).toHaveLength(1);
    expect(configEvents[0]!.ViewType).toBe('Chart');

    // Now configure drilldownTarget -> mounts live <mj-grid-row-detail-composer> inside target body!
    const nextCfg: IDisplayConfiguration = {
      viewTypeConfigs: [
        {
          viewTypeId: 'Chart',
          config: {
            chartType: 'bar',
            categoryField: 'OrderMonth',
            valueField: 'TotalRevenue',
            drilldownTarget: {
              id: 'dt-orders',
              type: 'related-view',
              relatedEntityName: 'Orders',
              foreignKeyField: '',
              filterBindings: [{ targetField: 'OrderDate', op: 'date-bucket', source: 'row-field', parentField: 'OrderMonth' }],
            },
            drilldownTabs: [
              {
                id: 'OrderMonth=2025-10',
                label: '2025-10',
                filterPredicates: [{ Field: 'OrderMonth', Value: '2025-10' }],
              },
            ],
            activeDrilldownTabId: 'OrderMonth=2025-10',
          },
        },
      ],
    };
    viewer.DisplayConfiguration = nextCfg;
    fixture.detectChanges();
    await Promise.resolve();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="drilldown-target-body"]')).not.toBeNull();
    expect(viewer.ActiveDrilldownContextRow['OrderMonth']).toBe('2025-10');
    // M7: CTA button must be removed once drilldownTarget is configured
    expect(fixture.nativeElement.querySelector('[data-testid="chart-drilldown-connect-target-btn"]')).toBeNull();
    // M4: Opening a target-bound row routes via RelatedRecordOpen with target EntityName (never parent AfterRowOpen)
    const relatedOpens: unknown[] = [];
    const parentOpens: unknown[] = [];
    viewer.AfterRelatedRecordOpen.subscribe((e) => relatedOpens.push(e));
    viewer.AfterRowOpen.subscribe((e) => parentOpens.push(e));
    viewer.OnTargetDrilldownOpenRecord({ Record: { ID: 'ord-1' }, RowKey: 'ord-1', EntityName: 'Orders' });
    expect(parentOpens).toHaveLength(0);
    expect(relatedOpens).toHaveLength(1);
    expect((relatedOpens[0] as { TargetEntityName: string; RecordKey: string }).TargetEntityName).toBe('Orders');
    expect((relatedOpens[0] as { TargetEntityName: string; RecordKey: string }).RecordKey).toBe('ord-1');
  });

  it('MasterDetailPropSheetComponent renders Grain Pill, Recommendations, Draft/Pending UserInfoEngine toggle, Scope Advisory, and Test on Row 1 preview', async () => {
    const setDraftPrefSpy = vi.spyOn(ViewingCore, 'SetIncludeNonApprovedDrilldownQueries').mockResolvedValue(true);
    vi.spyOn(ViewingCore, 'GetIncludeNonApprovedDrilldownQueries').mockReturnValue(false);
    const discoverSpy = vi.spyOn(ViewingCore, 'DiscoverDrilldownTargets').mockResolvedValue({
      Grain: {
        Grain: 'dimension-aggregation',
        Anchors: [],
        Dimensions: [{ FieldName: 'OrderMonth', DisplayName: 'Order Month', DataType: 'string', DetectedDateBucket: 'month', IsComputed: false, Provenance: 'date-bucket-range' }],
        SummaryFieldNames: ['TotalRevenue'],
        ComputedFieldNames: [],
        IdentityStrategy: 'content-hash',
        SummaryLabel: 'Grouped by Order Month',
      },
      RelatedViews: [],
      RelatedQueries: [
        {
          Key: 'query::q-lines',
          QueryID: 'q-lines',
          QueryName: 'Order Line Details',
          Status: 'Approved',
          ViewTypeName: 'Grid',
          MatchReason: 'OrderMonth -> @StartDate',
          Score: 90,
          SuggestedBindings: [
            { parameterName: 'StartDate', source: 'row-field', parentField: 'OrderMonth', transform: 'date-bucket-start' },
            { parameterName: 'EndDate', source: 'row-field', parentField: 'OrderMonth', transform: 'date-bucket-end-exclusive' },
          ],
          SuggestedPanel: {
            id: 'rq-lines',
            type: 'related-query',
            title: 'Order Line Details',
            queryId: 'q-lines',
            queryName: 'Order Line Details',
            parameterBindings: [
              { parameterName: 'StartDate', source: 'row-field', parentField: 'OrderMonth', transform: 'date-bucket-start' },
              { parameterName: 'EndDate', source: 'row-field', parentField: 'OrderMonth', transform: 'date-bucket-end-exclusive' },
            ],
            viewType: 'inherit',
          },
          ParameterCount: 2,
          UnboundRequiredCount: 0,
        },
      ],
      FormContributions: [],
      AccessibleQueries: [
        {
          QueryID: 'q-lines',
          QueryName: 'Order Line Details',
          Status: 'Approved',
          ViewTypeName: 'Grid',
          Parameters: [
            { Name: 'StartDate', Type: 'date', IsRequired: true, IsServerSet: false },
            { Name: 'EndDate', Type: 'date', IsRequired: true, IsServerSet: false },
          ],
        },
      ],
    });

    TestBed.configureTestingModule({
      imports: [MasterDetailPropSheetComponent],
    });
    const fixture = TestBed.createComponent(MasterDetailPropSheetComponent);
    const comp = fixture.componentInstance;
    const emitted: GridMasterDetailSlotConfig[] = [];
    comp.ConfigChange.subscribe((c) => {
      emitted.push(c);
      comp.Config = c;
    });

    comp.Provider = { CurrentUser: { ID: 'u-1' }, Entities: [] } as unknown as IMetadataProvider;
    comp.Schema = {
      Name: 'Monthly Revenue',
      SourceKind: 'query',
      KeyFields: [],
      Fields: [
        { Name: 'OrderMonth', DisplayName: 'Order Month', DataType: 'string' },
        { Name: 'TotalRevenue', DisplayName: 'Total Revenue', DataType: 'number', IsAggregate: true },
      ],
    } as IMJDatasetSchema;
    comp.SampleRows = [{ OrderMonth: '2025-10', TotalRevenue: 45000 }];
    comp.Config = { enabled: true, panels: [] };
    fixture.detectChanges();
    await vi.waitFor(() => expect(discoverSpy).toHaveBeenCalledTimes(1));
    fixture.detectChanges();

    // 1. Grain Pill
    expect(fixture.nativeElement.querySelector('[data-testid="md-grain-pill"]')?.textContent).toContain('Grouped by Order Month');

    // 2. Open Query picker & toggle Draft/Pending opt-in -> persists via UserInfoEngine helper
    (fixture.nativeElement.querySelector('[data-testid="md-open-query-picker-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const draftCheckbox = fixture.nativeElement.querySelector('[data-testid="md-include-draft-queries-toggle"]') as HTMLInputElement;
    expect(draftCheckbox.checked).toBe(false);
    draftCheckbox.checked = true;
    draftCheckbox.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(setDraftPrefSpy).toHaveBeenCalledWith(true);

    // 3. 1-Click add recommended query & run synchronous "Test on Row 1" preview!
    (fixture.nativeElement.querySelector('[data-testid="md-rec-query-q-lines"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(emitted.at(-1)?.panels).toHaveLength(1);

    (fixture.nativeElement.querySelector('[data-testid="md-test-row1-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const preview = fixture.nativeElement.querySelector('[data-testid="md-test-row1-output"]');
    expect(preview?.textContent).toContain('2025-10-01');
    expect(preview?.textContent).toContain('2025-11-01');
  });
});
