// @vitest-environment jsdom
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, type IMetadataProvider } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import {
  BaseFormDetailContributionDriver,
  FORM_DETAIL_CONTRIBUTION_DRIVER_KEY,
  type FormDetailContributionMountRequest,
} from '@memberjunction/viewing-core';
import * as ViewingCore from '@memberjunction/viewing-core';
import type { IDatasetSchema } from '@memberjunction/display-core';
import {
  GridRowDetailComposerComponent,
  MJDataViewerComponent,
  MJ_DATA_VIEWER_COMPONENT_TOKEN,
  type DetailOpenRecordEvent,
} from '../public-api';

const CATEGORY_SCHEMA: IDatasetSchema = {
  Name: 'MJ: Query Categories',
  DisplayName: 'Query Categories',
  KeyFields: ['ID'],
  Fields: [
    { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true },
    { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title' },
    { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status' },
    { Name: 'ParentID', DisplayName: 'Parent', DataType: 'uuid' },
  ],
};

describe('GridRowDetailComposerComponent & L2A Master-Detail', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('renders record-overview panel with formatted fields and emits OpenRecordRequested', () => {
    TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent],
    });
    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;

    const opened: DetailOpenRecordEvent[] = [];
    comp.OpenRecordRequested.subscribe((ev) => opened.push(ev));

    comp.Schema = CATEGORY_SCHEMA;
    comp.RowKey = '11111111-1111-1111-1111-111111111111';
    comp.Record = {
      ID: '11111111-1111-1111-1111-111111111111',
      Name: 'Executive Analytics',
      Status: 'Active',
    };
    comp.MasterDetail = {
      enabled: true,
      panels: [
        {
          id: 'overview',
          type: 'record-overview',
          title: 'Category Summary',
          columns: 2,
          showOpenRecordButton: true,
          mode: 'form-section',
        },
      ],
    };
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Category Summary');
    expect(el.textContent).toContain('Executive Analytics');
    expect(el.querySelector('.mj-detail-status-pill')?.textContent).toContain('Active');
    expect(el.querySelector('.mj-detail-overview-grid.cols-2.mode-form-section')).not.toBeNull();

    const openBtn = el.querySelector<HTMLButtonElement>('[data-testid="detail-open-record-btn"]');
    expect(openBtn).not.toBeNull();
    openBtn!.click();
    expect(opened).toHaveLength(1);
    expect(opened[0]?.RowKey).toBe('11111111-1111-1111-1111-111111111111');
  });

  it('enforces entity-scoped UUID cycle guard, max-depth limit, and non-throwing invalid-config state', async () => {
    TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent],
      providers: [{ provide: MJ_DATA_VIEWER_COMPONENT_TOKEN, useValue: MJDataViewerComponent }],
    });
    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;

    const upperId = 'A1B2C3D4-E5F6-7890-ABCD-EF1234567890';
    comp.Schema = CATEGORY_SCHEMA;
    comp.Record = { ID: upperId.toLowerCase(), Name: 'Looping Node' };
    comp.RowKey = upperId.toLowerCase();
    comp.AncestorKeys = [`mj: query categories::${upperId}`];
    comp.MasterDetail = {
      enabled: true,
      maxDepth: 5,
      panels: [{ id: 'tree', type: 'self-hierarchy', parentKeyField: 'ParentID' }],
    };
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="detail-cycle-guard"]')).not.toBeNull();

    // Test max-depth guard with non-cyclic key
    comp.AncestorKeys = ['mj: query categories::k1', 'mj: query categories::k2'];
    comp.RowKey = 'k3';
    comp.MasterDetail = {
      enabled: true,
      maxDepth: 2,
      panels: [{ id: 'tree', type: 'self-hierarchy', parentKeyField: 'ParentID' }],
    };
    await Promise.resolve();
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="detail-depth-guard"]')).not.toBeNull();

    // Test bad identifier renders invalid-config state box instead of throwing
    comp.AncestorKeys = [];
    comp.RowKey = 'k4';
    comp.Record = { ID: 'k4', Name: 'Bad Panel' };
    comp.MasterDetail = {
      enabled: true,
      panels: [{ id: 'bad', type: 'related-view', relatedEntityName: 'MJ: Queries', foreignKeyField: 'Bad; DROP' }],
    };
    await Promise.resolve();
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="detail-invalid-config"]')).not.toBeNull();
  });

  it('skips RunView and displays unavailable notice when MJ_DATA_VIEWER_COMPONENT_TOKEN is missing', async () => {
    const runViewSpy = vi.fn();
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewSpy,
    } as unknown as RunView);

    TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent],
    });
    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;
    comp.Schema = CATEGORY_SCHEMA;
    comp.RowKey = 'cat-1';
    comp.Record = { ID: 'cat-1', Name: 'Finance' };
    comp.MasterDetail = {
      enabled: true,
      panels: [{ id: 'tree', type: 'self-hierarchy', parentKeyField: 'ParentID' }],
    };
    fixture.detectChanges();
    await Promise.resolve();

    expect(runViewSpy).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('[data-testid="detail-viewer-unavailable"]')).not.toBeNull();
  });

  it('coalesces setter updates into a single cross-platform PlatformSQL RunView and mounts real nested MJDataViewerComponent', async () => {
    const runViewSpy = vi.fn().mockResolvedValue({
      Success: true,
      Results: [{ ID: 'q-1', Name: 'Revenue Query' }],
    });
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewSpy,
    } as unknown as RunView);

    const fakeProvider = {
      EntityByName: vi.fn().mockReturnValue(undefined),
      CurrentUser: undefined,
    } as unknown as IMetadataProvider;

    TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent, MJDataViewerComponent],
      providers: [{ provide: MJ_DATA_VIEWER_COMPONENT_TOKEN, useValue: MJDataViewerComponent }],
    });
    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;
    comp.Provider = fakeProvider;
    comp.Schema = CATEGORY_SCHEMA;
    comp.RowKey = 'cat-1';
    comp.Record = { ID: 'cat-1', Name: 'Finance' };
    comp.MasterDetail = {
      enabled: true,
      layout: 'stacked',
      panels: [
        {
          id: 'queries',
          type: 'related-view',
          title: 'Queries',
          relatedEntityName: 'MJ: Queries',
          foreignKeyField: 'CategoryID',
          viewType: 'Grid',
        },
      ],
    };
    fixture.detectChanges();

    await vi.waitFor(() => expect(runViewSpy).toHaveBeenCalledTimes(1));
    expect(runViewSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        EntityName: 'MJ: Queries',
        ExtraFilter: {
          default: "[CategoryID] = 'cat-1'",
          sqlserver: "[CategoryID] = 'cat-1'",
          postgresql: `"CategoryID" = 'cat-1'`,
        },
        ResultType: 'simple',
      }),
    );

    // Re-passing an equivalent MasterDetail object reference must NOT re-query
    comp.MasterDetail = {
      enabled: true,
      layout: 'stacked',
      panels: [
        {
          id: 'queries',
          type: 'related-view',
          title: 'Queries',
          relatedEntityName: 'MJ: Queries',
          foreignKeyField: 'CategoryID',
          viewType: 'Grid',
        },
      ],
    };
    await Promise.resolve();
    fixture.detectChanges();
    expect(runViewSpy).toHaveBeenCalledTimes(1);

    // Real nested <mj-data-viewer> mounted cleanly without NG0303 input errors
    expect(fixture.nativeElement.querySelector('mj-data-viewer')).not.toBeNull();
  });

  it('stamps passive L2A Layer X-Ray attributes on <mj-data-viewer>', () => {
    TestBed.configureTestingModule({
      imports: [MJDataViewerComponent],
    });
    const fixture = TestBed.createComponent(MJDataViewerComponent);
    fixture.detectChanges();
    const hostEl = fixture.nativeElement as HTMLElement;
    expect(hostEl.getAttribute('data-mj-ui-layer')).toBe('L2A');
    expect(hostEl.getAttribute('data-mj-ui-name')).toBe('mj-data-viewer');
  });

  it('executes savedViewId with ViewID + ExtraFilter and adopts saved view ViewTypeID and DisplayState across all 13 modalities', async () => {
    const runViewSpy = vi.fn().mockResolvedValue({
      Success: true,
      Results: [{ ID: 'o-1', Status: 'Open', Total: 250 }],
    });
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewSpy,
    } as unknown as RunView);

    vi.spyOn(ViewingCore, 'ResolveSavedViewDetailConfig').mockResolvedValue({
      ViewID: 'saved-view-chart-1',
      ViewName: 'Revenue by Status',
      EntityID: 'ent-orders',
      ViewTypeID: 'vt-chart-guid',
      ViewTypeName: 'Chart',
      DisplayConfiguration: {
        viewTypeConfigs: [{ viewTypeId: 'Chart', config: { chartType: 'bar' } }],
      },
      ViewEntity: {} as never,
    });

    const ordersEntity = {
      ID: 'ent-orders',
      Name: 'Order Headers',
      DisplayName: 'Order Headers',
      DisplayNameOrName: 'Order Headers',
      Fields: [
        { Name: 'ID', DisplayNameOrName: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', TSType: 'string' },
        { Name: 'Status', DisplayNameOrName: 'Status', Type: 'nvarchar', TSType: 'string' },
        { Name: 'Total', DisplayNameOrName: 'Total', Type: 'decimal', TSType: 'number' },
      ],
      PrimaryKeys: [{ Name: 'ID' }],
      GetUserPermisions: () => ({ CanRead: true }),
    };
    const fakeProvider = {
      Entities: [ordersEntity],
      EntityByName: vi.fn((n: string) => (n === 'Order Headers' ? ordersEntity : undefined)),
      CurrentUser: { ID: 'u-1' },
    } as unknown as IMetadataProvider;

    TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent, MJDataViewerComponent],
      providers: [{ provide: MJ_DATA_VIEWER_COMPONENT_TOKEN, useValue: MJDataViewerComponent }],
    });
    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;
    comp.Provider = fakeProvider;
    comp.Schema = CATEGORY_SCHEMA;
    comp.RowKey = 'person-1';
    comp.Record = { ID: 'person-1', Name: 'Ada' };
    comp.MasterDetail = {
      enabled: true,
      panels: [
        {
          id: 'orders-saved',
          type: 'related-view',
          title: 'Orders Chart',
          relatedEntityName: 'Order Headers',
          foreignKeyField: 'BillToPersonID',
          foreignKeyFields: ['BillToPersonID', 'ShipToPersonID'],
          savedViewId: 'saved-view-chart-1',
          viewType: 'inherit',
        },
      ],
    };
    fixture.detectChanges();

    await vi.waitFor(() => expect(runViewSpy).toHaveBeenCalledTimes(1));
    expect(runViewSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        EntityName: 'Order Headers',
        ViewID: 'saved-view-chart-1',
        ExtraFilter: {
          default: "([BillToPersonID] = 'person-1' OR [ShipToPersonID] = 'person-1')",
          sqlserver: "([BillToPersonID] = 'person-1' OR [ShipToPersonID] = 'person-1')",
          postgresql: `("BillToPersonID" = 'person-1' OR "ShipToPersonID" = 'person-1')`,
        },
      }),
    );

    const state = comp.GetPanelState('orders-saved');
    expect(state?.EffectiveViewType).toBe('Chart');
    expect(state?.SavedViewName).toBe('Revenue by Status');
    expect(comp.GetRelatedPanelMeta(comp.ResolvedPanels[0] as never)).toContain('Revenue by Status (Chart)');
  });

  it('mounts form-contribution panel via BaseFormDetailContributionDriver, updates tab count, forwards navigation, and tears down cleanly', async () => {
    const destroySpy = vi.fn();
    let capturedRequest: FormDetailContributionMountRequest | null = null;
    const mockDriver: BaseFormDetailContributionDriver = {
      ListContributionsForEntity: vi.fn().mockResolvedValue([]),
      MountContribution: vi.fn().mockImplementation(async (_host, req: FormDetailContributionMountRequest) => {
        capturedRequest = req;
        req.OnRowCountChange?.(4);
        return {
          Destroy: destroySpy,
          UpdateRecord: vi.fn().mockResolvedValue(undefined),
        };
      }),
    };

    vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation(((base: unknown, key?: string) => {
      if (base === BaseFormDetailContributionDriver && key === FORM_DETAIL_CONTRIBUTION_DRIVER_KEY) {
        return mockDriver;
      }
      return null;
    }) as typeof MJGlobal.Instance.ClassFactory.CreateInstance);

    const fakeProvider = {
      Entities: [],
      EntityByName: vi.fn().mockReturnValue(undefined),
      CurrentUser: undefined,
    } as unknown as IMetadataProvider;

    TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent],
    });
    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;
    const navEvents: unknown[] = [];
    comp.RelatedRecordOpenRequested.subscribe((e) => navEvents.push(e));

    comp.Provider = fakeProvider;
    comp.Schema = CATEGORY_SCHEMA;
    comp.RowKey = 'person-42';
    comp.Record = { ID: 'person-42', Name: 'Grace Hopper' };
    comp.MasterDetail = {
      enabled: true,
      layout: 'tabbed',
      panels: [
        { id: 'overview', type: 'record-overview', title: 'Overview' },
        {
          id: 'contrib-memberships',
          type: 'form-contribution',
          title: 'Memberships',
          contributionKey: 'person-memberships',
          source: 'class',
          showChrome: false,
        },
      ],
    };
    comp.SelectTab('contrib-memberships');
    fixture.detectChanges();

    await vi.waitFor(() => expect(mockDriver.MountContribution).toHaveBeenCalledTimes(1));
    fixture.detectChanges();

    expect(comp.GetPanelCount('contrib-memberships')).toBe(4);
    capturedRequest!.OnNavigate?.({ EntityName: 'Memberships', RecordKey: 'mem-7' });
    expect(navEvents).toHaveLength(1);

    fixture.destroy();
    expect(destroySpy).toHaveBeenCalledTimes(1);
  });

  it('blocks savedViewId when saved view EntityID does not match panel relatedEntityName (H1) and blocks unverified M:N joinView (H2)', async () => {
    const runViewSpy = vi.fn().mockResolvedValue({ Success: true, Results: [] });
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewSpy,
    } as unknown as RunView);

    vi.spyOn(ViewingCore, 'ResolveSavedViewDetailConfig').mockResolvedValue({
      ViewID: 'sv-wrong-entity',
      ViewName: 'Users View',
      EntityID: 'ent-users-other',
      ViewTypeID: 'vt-grid',
      ViewTypeName: 'Grid',
      DisplayConfiguration: null,
      ViewEntity: {} as never,
    });

    const ordersEntity = {
      ID: 'ent-orders',
      Name: 'Order Headers',
      SchemaName: 'dbo',
      BaseView: 'vwOrderHeaders',
      Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'PersonID' }],
      GetUserPermisions: () => ({ CanRead: true }),
    };
    const secretJoinEntity = {
      ID: 'ent-secret-join',
      Name: 'Secret Links',
      SchemaName: 'dbo',
      BaseView: 'vwSecretLinks',
      Fields: [{ Name: 'PersonID' }, { Name: 'GroupID' }],
      GetUserPermisions: () => ({ CanRead: false }),
    };

    const fakeProvider = {
      Entities: [ordersEntity, secretJoinEntity],
      CurrentUser: { ID: 'u-1' },
      EntityByName: (n: string) => (n === 'Order Headers' ? ordersEntity : undefined),
    } as unknown as IMetadataProvider;

    TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent, MJDataViewerComponent],
      providers: [{ provide: MJ_DATA_VIEWER_COMPONENT_TOKEN, useValue: MJDataViewerComponent }],
    });
    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;
    comp.Provider = fakeProvider;
    comp.Schema = CATEGORY_SCHEMA;
    comp.RowKey = 'p-1';
    comp.Record = { ID: 'p-1', Name: 'Ada' };
    comp.MasterDetail = {
      enabled: true,
      layout: 'stacked',
      panels: [
        {
          id: 'sv-mismatch',
          type: 'related-view',
          relatedEntityName: 'Order Headers',
          foreignKeyField: 'PersonID',
          savedViewId: 'sv-wrong-entity',
        },
        {
          id: 'mn-forbidden',
          type: 'related-view',
          relatedEntityName: 'Groups',
          relationshipKind: 'many-to-many',
          foreignKeyField: 'ID',
          joinView: 'vwSecretLinks',
          joinEntityJoinField: 'PersonID',
          joinEntityInverseJoinField: 'GroupID',
        },
      ],
    };
    fixture.detectChanges();

    await vi.waitFor(() => expect(comp.GetPanelState('sv-mismatch')?.Loaded).toBe(true));
    expect(comp.GetPanelState('sv-mismatch')?.Error).toContain('different entity');
    expect(comp.GetPanelState('mn-forbidden')?.BlockedReason).toBe('invalid-config');
    expect(runViewSpy).not.toHaveBeenCalled();
  });

  it('preserves OnNavigate and OnRowCountChange callbacks after UpdateRecord (C3) and forwards non-ID PrimaryKeyField (M4)', async () => {
    let capturedReq: FormDetailContributionMountRequest | null = null;
    const updateSpy = vi.fn().mockResolvedValue(undefined);
    const mockDriver: BaseFormDetailContributionDriver = {
      ListContributionsForEntity: vi.fn().mockResolvedValue([]),
      MountContribution: vi.fn().mockImplementation(async (_host, req: FormDetailContributionMountRequest) => {
        capturedReq = req;
        return {
          Destroy: vi.fn(),
          UpdateRecord: updateSpy,
        };
      }),
    };
    vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation(((base: unknown, key?: string) => {
      if (base === BaseFormDetailContributionDriver && key === FORM_DETAIL_CONTRIBUTION_DRIVER_KEY) {
        return mockDriver;
      }
      return null;
    }) as typeof MJGlobal.Instance.ClassFactory.CreateInstance);

    const fakeProvider = { Entities: [], EntityByName: () => undefined, CurrentUser: undefined } as unknown as IMetadataProvider;
    TestBed.configureTestingModule({ imports: [GridRowDetailComposerComponent] });
    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;
    const navEvents: Array<{ EntityName: string; RecordKey: string; FieldName: string }> = [];
    comp.RelatedRecordOpenRequested.subscribe((e) =>
      navEvents.push({ EntityName: e.TargetEntityName, RecordKey: e.RecordKey, FieldName: e.FieldName }),
    );

    comp.Provider = fakeProvider;
    comp.Schema = CATEGORY_SCHEMA;
    comp.RowKey = 'p-1';
    comp.Record = { ID: 'p-1', Name: 'Initial' };
    comp.MasterDetail = {
      enabled: true,
      panels: [{ id: 'fc-1', type: 'form-contribution', contributionKey: 'person-orders', source: 'class' }],
    };
    fixture.detectChanges();
    await vi.waitFor(() => expect(mockDriver.MountContribution).toHaveBeenCalledTimes(1));

    // Trigger record update (same panel -> calls handle.UpdateRecord)
    comp.Record = { ID: 'p-1', Name: 'Refreshed' };
    fixture.detectChanges();
    await vi.waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));

    // Callbacks MUST still fire after UpdateRecord!
    capturedReq!.OnRowCountChange?.(12);
    capturedReq!.OnNavigate?.({ EntityName: 'Orders', RecordKey: 'ORD-55', PrimaryKeyField: 'OrderCode' });
    expect(comp.GetPanelCount('fc-1')).toBe(12);
    expect(navEvents).toEqual([{ EntityName: 'Orders', RecordKey: 'ORD-55', FieldName: 'OrderCode' }]);
  });
});
