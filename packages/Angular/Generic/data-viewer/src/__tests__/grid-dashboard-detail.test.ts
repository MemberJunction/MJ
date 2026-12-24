import { ComponentRef, ViewContainerRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CompositeKey, EntityInfo, type IMetadataProvider } from '@memberjunction/core';
import type { GridDetailDashboardPanelConfig, IDatasetSchema } from '@memberjunction/display-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MJ_DASHBOARD_DETAIL_CATALOG_PROVIDER,
  MJ_GRID_DASHBOARD_DETAIL_RENDERER,
  MJ_VISITED_DASHBOARD_IDS,
  type DashboardDetailCatalogProvider,
  type GridDashboardDetailCatalogResult,
  type GridDashboardDetailMountHandle,
  type GridDashboardDetailMountRequest,
  type GridDashboardDetailRenderer,
} from '../lib/contracts/grid-dashboard-detail.contracts';
import type { DataViewerDrilldownNavigateEventArgs } from '../lib/contracts/data-viewer.events';
import { MasterDetailPropSheetComponent } from '../lib/prop-sheets/master-detail-prop-sheet.component';
import { GridRowDetailComposerComponent } from '../lib/renderers/grid-row-detail-composer.component';

function makeEntityInfo(name: string, pks: string[]): EntityInfo {
  return new EntityInfo({
    ID: `ent-${name}`,
    Name: name,
    Fields: [
      ...pks.map((pk) => ({ Name: pk, IsPrimaryKey: true })),
      { Name: 'Name', IsPrimaryKey: false },
      { Name: 'BillToPersonID', IsPrimaryKey: false, RelatedEntity: 'MJ_BizApps_Common: People' },
    ],
  });
}

function makeProvider(entities: EntityInfo[]): IMetadataProvider {
  return {
    Entities: entities,
    EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
    CurrentUser: { ID: 'USER-1', Name: 'Tester', Email: 'tester@example.com' },
  } as unknown as IMetadataProvider;
}

describe('GridRowDetailComposerComponent — kind: dashboard panels', () => {
  const orderEntity = makeEntityInfo('MJ_BizApps_Orders: Order Headers', ['ID']);
  const personEntity = makeEntityInfo('MJ_BizApps_Common: People', ['ID']);
  const compositeEntity = makeEntityInfo('MJ_BizApps_Common: Org Memberships', ['OrgID', 'PersonID']);
  const provider = makeProvider([orderEntity, personEntity, compositeEntity]);

  const orderSchema: IDatasetSchema = {
    Name: 'MJ_BizApps_Orders: Order Headers',
    DisplayName: 'Order Headers',
    KeyFields: ['ID'],
    Fields: [
      { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true },
      { Name: 'OrderNumber', DisplayName: 'Order #', DataType: 'string' },
      { Name: 'BillToPersonID', DisplayName: 'Bill To Person', DataType: 'uuid' },
    ],
  };

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('lazy-mounts dashboard panel ONLY when its tab is active via DI renderer and emits Open Full Dashboard navigation', async () => {
    const mountRequests: GridDashboardDetailMountRequest[] = [];
    const destroySpy = vi.fn();
    const updateSpy = vi.fn();
    const renderer: GridDashboardDetailRenderer = {
      MountDashboard: vi.fn(async (_host: ViewContainerRef, req: GridDashboardDetailMountRequest): Promise<GridDashboardDetailMountHandle> => {
        mountRequests.push(req);
        return { Destroy: destroySpy, UpdateBoundRecord: updateSpy };
      }),
    };

    await TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent],
      providers: [{ provide: MJ_GRID_DASHBOARD_DETAIL_RENDERER, useValue: renderer }],
    }).compileComponents();

    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;
    const navEvents: DataViewerDrilldownNavigateEventArgs[] = [];
    comp.DrilldownNavigateRequested.subscribe((e) => navEvents.push(e));

    const dashPanel: GridDetailDashboardPanelConfig = {
      id: '11111111-1111-4111-8111-111111111111',
      type: 'dashboard',
      kind: 'dashboard',
      title: 'Person 360',
      dashboardId: '11111111-1111-4111-8111-111111111111',
      dashboardName: 'Person 360',
      boundEntityName: 'MJ_BizApps_Common: People',
      sourceForeignKeyField: 'BillToPersonID',
      showOpenFullButton: true,
    };

    comp.Provider = provider;
    comp.Schema = orderSchema;
    comp.RowKey = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    comp.Record = { ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', OrderNumber: 'SO-100', BillToPersonID: 'PER-42' };
    comp.MasterDetail = {
      enabled: true,
      layout: 'tabbed',
      panels: [
        { id: 'overview', type: 'record-overview', title: 'Overview' },
        dashPanel,
      ],
    };

    fixture.detectChanges();
    await Promise.resolve();
    fixture.detectChanges();

    // Tab 1 (Overview) is active — dashboard tab MUST NOT mount yet (lazy mount!)
    expect(mountRequests).toHaveLength(0);

    // Switch to the Dashboard tab
    comp.SelectTab('11111111-1111-4111-8111-111111111111');
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(mountRequests).toHaveLength(1);
    expect(mountRequests[0].DashboardID).toBe('11111111-1111-4111-8111-111111111111');
    expect(mountRequests[0].BoundEntityName).toBe('MJ_BizApps_Common: People');
    expect(mountRequests[0].BoundRecord).toBeNull(); // FK-bound, not parent row!
    const key = mountRequests[0].BoundRecordKey;
    expect(key instanceof CompositeKey ? key.ToCompactURLSegment() : key).toBe('PER-42');
    expect(mountRequests[0].VisitedDashboardIds).toEqual(['11111111-1111-4111-8111-111111111111']);

    // Click "Open Full Dashboard" button
    const openBtn = fixture.nativeElement.querySelector('[data-testid="detail-open-full-dashboard-btn"]') as HTMLButtonElement | null;
    expect(openBtn).not.toBeNull();
    openBtn!.click();
    expect(navEvents).toHaveLength(1);
    expect(navEvents[0].TargetKind).toBe('dashboard');
    expect(navEvents[0].Options.DashboardID).toBe('11111111-1111-4111-8111-111111111111');
    expect(navEvents[0].Options.BoundRecordKey).toBe('PER-42');

    fixture.destroy();
    expect(destroySpy).toHaveBeenCalledTimes(1);
  });

  it('blocks recursive dashboard cycles via visitedDashboardIds (both DI token and Input, case-insensitive)', async () => {
    const mountSpy = vi.fn();
    const renderer: GridDashboardDetailRenderer = { MountDashboard: mountSpy };

    await TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent],
      providers: [
        { provide: MJ_GRID_DASHBOARD_DETAIL_RENDERER, useValue: renderer },
        { provide: MJ_VISITED_DASHBOARD_IDS, useValue: ['aaaaaaaa-1111-2222-3333-444444444444'] },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;
    comp.Provider = provider;
    comp.Schema = orderSchema;
    comp.RowKey = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    comp.Record = { ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', BillToPersonID: 'PER-42' };
    comp.MasterDetail = {
      enabled: true,
      layout: 'stacked',
      panels: [
        {
          id: 'dash-cycle',
          type: 'dashboard',
          kind: 'dashboard',
          dashboardId: 'AAAAAAAA-1111-2222-3333-444444444444',
          boundEntityName: 'MJ_BizApps_Common: People',
          sourceForeignKeyField: 'BillToPersonID',
        },
      ],
    };

    fixture.detectChanges();
    await Promise.resolve();
    fixture.detectChanges();

    expect(mountSpy).not.toHaveBeenCalled();
    const cycleBox = fixture.nativeElement.querySelector('[data-testid="detail-cycle-guard"]') as HTMLElement | null;
    expect(cycleBox).not.toBeNull();
    expect(cycleBox!.textContent).toContain('Circular dashboard reference');
  });

  it('binds multi-column CompositeKey directly on direct entity match panels', async () => {
    const mountRequests: GridDashboardDetailMountRequest[] = [];
    const renderer: GridDashboardDetailRenderer = {
      MountDashboard: vi.fn(async (_host: ViewContainerRef, req: GridDashboardDetailMountRequest): Promise<GridDashboardDetailMountHandle> => {
        mountRequests.push(req);
        return { Destroy: vi.fn(), UpdateBoundRecord: vi.fn() };
      }),
    };

    await TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent],
      providers: [{ provide: MJ_GRID_DASHBOARD_DETAIL_RENDERER, useValue: renderer }],
    }).compileComponents();

    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;
    comp.Provider = provider;
    comp.Schema = {
      Name: 'MJ_BizApps_Common: Org Memberships',
      DisplayName: 'Org Memberships',
      KeyFields: ['OrgID', 'PersonID'],
      Fields: [
        { Name: 'OrgID', DisplayName: 'OrgID', DataType: 'string', IsKey: true },
        { Name: 'PersonID', DisplayName: 'PersonID', DataType: 'string', IsKey: true },
      ],
    };
    comp.RowKey = 'OrgID|dddddddd-dddd-4ddd-8ddd-dddddddddddd||PersonID|eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    comp.Record = { OrgID: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', PersonID: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', Role: 'Chair' };
    comp.MasterDetail = {
      enabled: true,
      layout: 'stacked',
      panels: [
        {
          id: 'dash-membership',
          type: 'dashboard',
          kind: 'dashboard',
          dashboardId: '33333333-3333-4333-8333-333333333333',
          boundEntityName: 'MJ_BizApps_Common: Org Memberships',
        },
      ],
    };

    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();

    expect(mountRequests).toHaveLength(1);
    const key = mountRequests[0].BoundRecordKey;
    expect(key instanceof CompositeKey).toBe(true);
    expect((key as CompositeKey).ToCompactURLSegment()).toBe('OrgID|dddddddd-dddd-4ddd-8ddd-dddddddddddd||PersonID|eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee');
    expect(mountRequests[0].BoundRecord).toEqual({ OrgID: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', PersonID: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', Role: 'Chair' });
  });
});

describe('MasterDetailPropSheetComponent — Record Dashboard discovery & 1-click add', () => {
  const orderEntity = makeEntityInfo('MJ_BizApps_Orders: Order Headers', ['ID']);
  const provider = makeProvider([orderEntity]);

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('discovers Direct and FK-bound dashboards and adds them to masterDetail panels on click', async () => {
    const catalogProvider: DashboardDetailCatalogProvider = {
      ListDashboardsForEntity: vi.fn(async (): Promise<GridDashboardDetailCatalogResult> => ({
        DirectMatches: [
          {
            DashboardID: '11111111-1111-4111-8111-111111111111',
            DashboardName: 'Order 360',
            Description: 'Complete order summary',
            BoundEntityName: 'MJ_BizApps_Orders: Order Headers',
            MatchKind: 'direct',
            LayoutMode: 'card-grid',
          },
        ],
        ForeignKeyMatches: [
          {
            DashboardID: '22222222-2222-4222-8222-222222222222',
            DashboardName: 'Person 360',
            Description: 'Person activity',
            BoundEntityName: 'MJ_BizApps_Common: People',
            MatchKind: 'foreign-key',
            SourceForeignKeyField: 'BillToPersonID',
            SourceForeignKeyDisplayName: 'Bill To Person',
            LayoutMode: 'card-grid',
          },
        ],
      })),
    };

    await TestBed.configureTestingModule({
      imports: [MasterDetailPropSheetComponent],
      providers: [{ provide: MJ_DASHBOARD_DETAIL_CATALOG_PROVIDER, useValue: catalogProvider }],
    }).compileComponents();

    const fixture = TestBed.createComponent(MasterDetailPropSheetComponent);
    const comp = fixture.componentInstance;
    const emitted: Array<{ panels?: readonly unknown[] }> = [];
    comp.ConfigChange.subscribe((c) => emitted.push(c));

    comp.Provider = provider;
    comp.Schema = {
      Name: 'MJ_BizApps_Orders: Order Headers',
      DisplayName: 'Order Headers',
      KeyFields: ['ID'],
      Fields: [{ Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true }],
    };
    comp.Config = { enabled: true, panels: [] };
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    const openBtn = fixture.nativeElement.querySelector('[data-testid="md-open-dashboard-picker-btn"]') as HTMLButtonElement | null;
    expect(openBtn).not.toBeNull();
    openBtn!.click();
    fixture.detectChanges();

    const fkBtn = fixture.nativeElement.querySelector('[data-testid="md-pick-fk-dashboard-22222222-2222-4222-8222-222222222222-BillToPersonID"]') as HTMLButtonElement | null;
    expect(fkBtn).not.toBeNull();
    fkBtn!.click();
    fixture.detectChanges();

    expect(emitted).toHaveLength(1);
    const added = emitted[0].panels?.[0] as GridDetailDashboardPanelConfig;
    expect(added.type).toBe('dashboard');
    expect(added.kind).toBe('dashboard');
    expect(added.dashboardId).toBe('22222222-2222-4222-8222-222222222222');
    expect(added.sourceForeignKeyField).toBe('BillToPersonID');

    // Low-4: re-adding the same dashboard+FK deduplicates cleanly
    comp.Config = { enabled: true, panels: [added] };
    fixture.detectChanges();
    openBtn!.click();
    fixture.detectChanges();
    const fkBtnAgain = fixture.nativeElement.querySelector('[data-testid="md-pick-fk-dashboard-22222222-2222-4222-8222-222222222222-BillToPersonID"]') as HTMLButtonElement | null;
    fkBtnAgain!.click();
    fixture.detectChanges();
    expect(emitted).toHaveLength(1);
  });

  it('blocks mismatched direct-binding entity (M5) and caches ResolveDashboardBinding across CD calls (M7)', async () => {
    const ordersEntity = makeEntityInfo('Order Headers', ['ID']);
    const peopleEntity = makeEntityInfo('MJ_BizApps_Common: People', ['ID']);
    const provider = makeProvider([ordersEntity, peopleEntity]);
    const renderer = { MountDashboard: vi.fn() };
    await TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent],
      providers: [{ provide: MJ_GRID_DASHBOARD_DETAIL_RENDERER, useValue: renderer }],
    }).compileComponents();

    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;
    comp.Provider = provider;
    comp.Schema = { Name: 'Order Headers', DisplayName: 'Order Headers', KeyFields: ['ID'], Fields: [] };
    comp.RowKey = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    comp.Record = { ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', BillToPersonID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
    const mismatchPanel: GridDetailDashboardPanelConfig = {
      id: 'p-mismatch',
      type: 'dashboard',
      dashboardId: '11111111-1111-4111-8111-111111111111',
      boundEntityName: 'MJ_BizApps_Common: People',
    };
    const validPanel: GridDetailDashboardPanelConfig = {
      id: 'p-valid',
      type: 'dashboard',
      dashboardId: '22222222-2222-4222-8222-222222222222',
      boundEntityName: 'Order Headers',
    };
    comp.MasterDetail = { enabled: true, layout: 'stacked', panels: [mismatchPanel, validPanel] };
    fixture.detectChanges();

    const mismatch = comp.ResolveDashboardBinding(mismatchPanel);
    expect(mismatch.BlockedReason).toBe('invalid-config');

    const b1 = comp.ResolveDashboardBinding(validPanel);
    const b2 = comp.ResolveDashboardBinding(validPanel);
    expect(b1.BlockedReason).toBeNull();
    expect(b1).toBe(b2);
  });

  it('Low-8: rejects FK field referencing a different entity and rejects mismatched entityAnchor entity', async () => {
    const ordersWithFk = new EntityInfo({
      ID: 'E-ORD-FK',
      Name: 'Order Headers',
      Fields: [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'BillToPersonID', Type: 'uniqueidentifier', RelatedEntity: 'MJ_BizApps_Common: People' },
      ],
    });
    const localProvider = makeProvider([
      ordersWithFk,
      makeEntityInfo('MJ_BizApps_Common: People', ['ID']),
      makeEntityInfo('MJ_BizApps_Common: Org Memberships', ['ID']),
    ]);
    const mountSpy = vi.fn();
    const renderer: GridDashboardDetailRenderer = { MountDashboard: mountSpy };

    await TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent],
      providers: [{ provide: MJ_GRID_DASHBOARD_DETAIL_RENDERER, useValue: renderer }],
    }).compileComponents();

    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;
    comp.Provider = localProvider;
    comp.Schema = { Name: 'Order Headers', DisplayName: 'Order Headers', KeyFields: ['ID'], Fields: [] };
    comp.RowKey = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    comp.Record = { ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', BillToPersonID: 'PER-42' };

    // FK BillToPersonID targets MJ_BizApps_Common: People, NOT MJ_BizApps_Common: Org Memberships
    const wrongFkBinding = comp.ResolveDashboardBinding({
      id: 'dash-wrong-fk',
      type: 'dashboard',
      kind: 'dashboard',
      dashboardId: '11111111-1111-4111-8111-111111111111',
      boundEntityName: 'MJ_BizApps_Common: Org Memberships',
      sourceForeignKeyField: 'BillToPersonID',
    });
    expect(wrongFkBinding.BlockedReason).toBe('invalid-config');
    expect(wrongFkBinding.BoundRecordKey).toBeNull();

    // entityAnchor targeting a different entity than boundEntityName fails closed
    const wrongAnchorBinding = comp.ResolveDashboardBinding({
      id: 'dash-wrong-anchor',
      type: 'dashboard',
      kind: 'dashboard',
      dashboardId: '11111111-1111-4111-8111-111111111111',
      boundEntityName: 'MJ_BizApps_Common: People',
      entityAnchor: { entityName: 'MJ_BizApps_Common: Orders', keyField: 'ID' },
    });
    expect(wrongAnchorBinding.BlockedReason).toBe('invalid-config');
    expect(wrongAnchorBinding.BoundRecordKey).toBeNull();
    expect(mountSpy).not.toHaveBeenCalled();
  });
});
