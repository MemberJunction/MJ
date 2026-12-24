// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { EntityInfo, type EntityFieldInfo, type EntityRelationshipInfo, type IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine, UserViewEngine, type MJUserViewEntityExtended } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import {
  BaseFormDetailContributionDriver,
  FORM_DETAIL_CONTRIBUTION_DRIVER_KEY,
  ViewTypeRegistryCore,
} from '@memberjunction/viewing-core';
import type { GridViewConfigSpec } from '@memberjunction/display-core';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { MJ_DASHBOARD_DETAIL_CATALOG_PROVIDER, type DashboardDetailCatalogProvider, type GridDashboardDetailCatalogResult } from '@memberjunction/ng-data-viewer';
import { EntityViewerModule } from '../../../module';
import {
  GridViewPropSheetComponent,
  MASTER_DETAIL_DISCOVERY_SETTING_KEY,
} from './grid-view-prop-sheet.component';

function makeEntityWithHierarchyAndRelations(): EntityInfo {
  const fields: Partial<EntityFieldInfo>[] = [
    { Name: 'ID', DisplayName: 'ID', DisplayNameOrName: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
    { Name: 'Name', DisplayName: 'Name', DisplayNameOrName: 'Name', Type: 'nvarchar' },
    {
      Name: 'ParentID',
      DisplayName: 'Parent Category',
      DisplayNameOrName: 'Parent Category',
      Type: 'uniqueidentifier',
      RelatedEntity: 'MJ: Query Categories',
    },
  ];
  const relatedEntities: Partial<EntityRelationshipInfo>[] = [
    {
      RelatedEntity: 'MJ: Queries',
      DisplayName: 'Queries',
      RelatedEntityJoinField: 'CategoryID',
    },
    {
      RelatedEntity: 'MJ: Query Permissions',
      DisplayName: 'Query Permissions',
      RelatedEntityJoinField: 'CategoryID',
    },
  ];
  return {
    ID: 'ent-1',
    Name: 'MJ: Query Categories',
    DisplayName: 'Query Categories',
    DisplayNameOrName: 'Query Categories',
    Fields: fields as EntityFieldInfo[],
    PrimaryKeys: [fields[0] as EntityFieldInfo],
    FirstPrimaryKey: fields[0] as EntityFieldInfo,
    RelatedEntities: relatedEntities as EntityRelationshipInfo[],
  } as EntityInfo;
}

describe('GridViewPropSheetComponent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows first-time discovery spotlight via UserInfoEngine and persists dismissal without localStorage', () => {
    const getSetting = vi.fn().mockReturnValue(undefined);
    const setSetting = vi.fn().mockResolvedValue(true);
    const mockEngine = Object.create(UserInfoEngine.prototype) as UserInfoEngine;
    mockEngine.GetSetting = getSetting;
    mockEngine.SetSetting = setSetting;
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(mockEngine);

    const fixture = renderComponentFixture(GridViewPropSheetComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: makeEntityWithHierarchyAndRelations(),
        Config: {},
        CanEdit: true,
      },
    });

    expect(getSetting).toHaveBeenCalledWith(MASTER_DETAIL_DISCOVERY_SETTING_KEY);
    expect(query(fixture, '[data-testid="master-detail-discovery-banner"]')).not.toBeNull();

    const dismissBtn = query(fixture, '[data-testid="master-detail-discovery-dismiss"]') as HTMLButtonElement;
    dismissBtn.click();
    fixture.detectChanges();

    expect(setSetting).toHaveBeenCalledWith(MASTER_DETAIL_DISCOVERY_SETTING_KEY, 'true');
    expect(query(fixture, '[data-testid="master-detail-discovery-banner"]')).toBeNull();
  });

  it('supports 1-click self-hierarchy preset, related-entity picker with nested expansion, layout, maxDepth, and column filters toggle', () => {
    const mockEngine = Object.create(UserInfoEngine.prototype) as UserInfoEngine;
    mockEngine.GetSetting = vi.fn().mockReturnValue('true');
    mockEngine.SetSetting = vi.fn().mockResolvedValue(true);
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(mockEngine);

    const emitted: GridViewConfigSpec[] = [];
    const fixture = renderComponentFixture(GridViewPropSheetComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: makeEntityWithHierarchyAndRelations(),
        Config: {},
        CanEdit: true,
      },
    });
    const comp = fixture.componentInstance;
    comp.ConfigChange.subscribe((cfg) => emitted.push(cfg));

    // Self-hierarchy 1-click chip detected from ParentID
    const selfBtn = query(fixture, '[data-testid="preset-self-hierarchy-ParentID"]') as HTMLButtonElement;
    expect(selfBtn).not.toBeNull();
    selfBtn.click();
    fixture.detectChanges();

    expect(emitted.at(-1)?.masterDetail?.enabled).toBe(true);
    expect(emitted.at(-1)?.masterDetail?.panels?.[0]).toMatchObject({
      type: 'self-hierarchy',
      parentKeyField: 'ParentID',
    });

    // Open Related Entity picker and add a nested-expansion related view
    const openPickerBtn = query(fixture, '[data-testid="preset-open-related-picker"]') as HTMLButtonElement;
    openPickerBtn.click();
    fixture.detectChanges();

    comp.RelatedDraftViewType = 'Cards';
    comp.RelatedDraftTitle = 'Category Queries';
    comp.RelatedDraftAllowNested = true;
    const confirmBtn = query(fixture, '[data-testid="related-add-confirm-btn"]') as HTMLButtonElement;
    expect(confirmBtn).not.toBeNull();
    confirmBtn.click();
    fixture.detectChanges();

    const panels = emitted.at(-1)?.masterDetail?.panels ?? [];
    expect(panels).toHaveLength(2);
    expect(panels[1]).toMatchObject({
      type: 'related-view',
      title: 'Category Queries',
      relatedEntityName: 'MJ: Queries',
      foreignKeyField: 'CategoryID',
      viewType: 'Cards',
      masterDetail: { enabled: true },
    });

    // Switch layout to Tabbed and adjust MaxDepth
    comp.SetLayout('tabbed');
    comp.OnMaxDepthChange(7);
    expect(emitted.at(-1)?.masterDetail?.layout).toBe('tabbed');
    expect(emitted.at(-1)?.masterDetail?.maxDepth).toBe(7);

    // Column filters default false and toggle cleanly
    expect(comp.ShowColumnFilters).toBe(false);
    comp.OnToggleShowColumnFilters(true);
    expect(emitted.at(-1)?.showColumnFilters).toBe(true);
  });

  it('populates Saved View dropdown with accessible views, exposes all 13 view types + inherit, and supports + Form Contribution picker', async () => {
    const mockEngine = Object.create(UserInfoEngine.prototype) as UserInfoEngine;
    mockEngine.GetSetting = vi.fn().mockReturnValue('true');
    mockEngine.SetSetting = vi.fn().mockResolvedValue(true);
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(mockEngine);

    const queriesEntity = {
      ID: 'ent-queries',
      Name: 'MJ: Queries',
      DisplayNameOrName: 'Queries',
      Fields: [
        { Name: 'ID', IsPrimaryKey: true },
        { Name: 'CategoryID', RelatedEntityID: 'ent-1', RelatedEntity: 'MJ: Query Categories' },
      ],
      GetUserPermisions: () => ({ CanRead: true }),
    } as unknown as EntityInfo;

    const taggedEntity = {
      ID: 'ent-tags',
      Name: 'MJ: Tagged Items',
      DisplayNameOrName: 'Tagged Items',
      Fields: [
        { Name: 'ID', IsPrimaryKey: true },
        { Name: 'EntityID' },
        { Name: 'RecordID', EntityIDFieldName: 'EntityID' },
      ],
      GetUserPermisions: () => ({ CanRead: true }),
    } as unknown as EntityInfo;

    const mockSavedView = {
      ID: 'sv-kanban-1',
      Name: 'Active Queries Kanban',
      EntityID: 'ent-queries',
      UserID: 'u-1',
      IsShared: true,
      UserCanView: true,
      ViewTypeID: 'vt-kanban',
    } as unknown as MJUserViewEntityExtended;

    vi.spyOn(UserViewEngine, 'Instance', 'get').mockReturnValue({
      Loaded: true,
      GetAccessibleViewsForEntity: vi.fn((eid: string) => (eid === 'ent-queries' ? [mockSavedView] : [])),
    } as unknown as UserViewEngine);
    vi.spyOn(ViewTypeRegistryCore, 'Instance', 'get').mockReturnValue({
      ViewTypes: [{ ID: 'vt-kanban', Name: 'Kanban', DriverClass: 'KanbanViewType' }],
    } as unknown as ViewTypeRegistryCore);

    const mockDriver: BaseFormDetailContributionDriver = {
      ListContributionsForEntity: vi.fn().mockResolvedValue([
        {
          ContributionKey: 'person-memberships',
          RegistrationKey: 'biz:person-memberships',
          Source: 'class',
          Title: 'Person Memberships',
          Icon: 'fa-solid fa-id-badge',
          Slot: 'after-fields',
          CategoryBadge: 'BizApps Panel',
          DetailEligible: true,
          IsWildcard: false,
        },
      ]),
      MountContribution: vi.fn(),
    };
    vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation(((base: unknown, key?: string) => {
      if (base === BaseFormDetailContributionDriver && key === FORM_DETAIL_CONTRIBUTION_DRIVER_KEY) {
        return mockDriver;
      }
      return null;
    }) as typeof MJGlobal.Instance.ClassFactory.CreateInstance);

    const fakeProvider = {
      Entities: [queriesEntity, taggedEntity],
      CurrentUser: { ID: 'u-1' },
      EntityByName: (n: string) => [queriesEntity, taggedEntity].find((e) => e.Name === n),
      EntityByID: (id: string) => [queriesEntity, taggedEntity].find((e) => e.ID === id),
    };

    const emitted: GridViewConfigSpec[] = [];
    const fixture = renderComponentFixture(GridViewPropSheetComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Provider: fakeProvider,
        Entity: makeEntityWithHierarchyAndRelations(),
        Config: {},
        CanEdit: true,
      },
    });
    const comp = fixture.componentInstance;
    comp.ConfigChange.subscribe((cfg) => emitted.push(cfg));

    // All 13 BuiltInViewTypeNames available
    expect(comp.NestedViewTypeOptions).toHaveLength(13);
    expect(comp.NestedViewTypeOptions).toContain('Gantt');
    expect(comp.NestedViewTypeOptions).toContain('TagCloud');
    expect(comp.NestedViewTypeOptions).toContain('Hierarchy');

    // 4-channel discovery includes polymorphic Tagged Items
    expect(comp.RelatedEntityOptions.some((o) => o.KindBadge === 'Polymorphic' && o.RelatedEntityName === 'MJ: Tagged Items')).toBe(true);

    // Selecting MJ: Queries loads saved view and defaults viewType to inherit when saved view picked
    comp.ToggleRelatedPicker();
    const queriesOpt = comp.RelatedEntityOptions.find((o) => o.RelatedEntityName === 'MJ: Queries')!;
    comp.SelectRelatedOption(queriesOpt);
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(comp.SelectedOptionSavedViews).toHaveLength(1);
    comp.OnDraftSavedViewChange('sv-kanban-1');
    expect(comp.RelatedDraftViewType).toBe('inherit');
    comp.ConfirmAddRelatedPanel();

    expect(emitted.at(-1)?.masterDetail?.panels?.[0]).toMatchObject({
      type: 'related-view',
      relatedEntityName: 'MJ: Queries',
      savedViewId: 'sv-kanban-1',
      viewType: 'inherit',
    });

    // + Form Contribution preset button & picker
    await Promise.resolve();
    fixture.detectChanges();
    const contribBtn = query(fixture, '[data-testid="preset-open-contribution-picker"]') as HTMLButtonElement;
    expect(contribBtn).not.toBeNull();
    contribBtn.click();
    fixture.detectChanges();

    const confirmContribBtn = query(fixture, '[data-testid="contribution-add-confirm-btn"]') as HTMLButtonElement;
    expect(confirmContribBtn).not.toBeNull();
    confirmContribBtn.click();
    fixture.detectChanges();

    const panels = emitted.at(-1)?.masterDetail?.panels ?? [];
    expect(panels).toHaveLength(2);
    expect(panels[1]).toMatchObject({
      type: 'form-contribution',
      title: 'Person Memberships',
      contributionKey: 'person-memberships',
      source: 'class',
      showChrome: false,
    });
  });
  it('mounts shared <mj-master-detail-prop-sheet> when Master-Detail is enabled and emits related-query panels cleanly', () => {
    const mockEngine = Object.create(UserInfoEngine.prototype) as UserInfoEngine;
    mockEngine.GetSetting = vi.fn().mockReturnValue('true');
    mockEngine.SetSetting = vi.fn().mockResolvedValue(true);
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(mockEngine);

    const emitted: GridViewConfigSpec[] = [];
    const fixture = renderComponentFixture(GridViewPropSheetComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: makeEntityWithHierarchyAndRelations(),
        Config: { masterDetail: { enabled: true, panels: [] } },
        CanEdit: true,
      },
    });
    const comp = fixture.componentInstance;
    comp.ConfigChange.subscribe((cfg) => emitted.push(cfg));
    fixture.detectChanges();

    expect(query(fixture, '[data-testid="grid-shared-master-detail-sheet"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="master-detail-prop-sheet"]')).not.toBeNull();
    // H1: schema and slot config must be referentially stable across CD passes
    expect(comp.EntityDatasetSchema).toBe(comp.EntityDatasetSchema);
    expect(comp.MasterDetailSlotConfig).toBe(comp.MasterDetailSlotConfig);
    // H1-R: no duplicate Enable toggles or duplicate panel cards when both related-view and related-query exist
    fixture.componentRef.setInput('Config', {
      masterDetail: {
        enabled: true,
        panels: [
          { id: 'rv-1', type: 'related-view', relatedEntityName: 'Orders', foreignKeyField: 'MemberID' },
          { id: 'rq-1', type: 'related-query', queryId: 'q-1', queryName: 'LTV', parameterBindings: [] },
        ],
      },
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('[data-testid="md-enabled-checkbox"]')).toHaveLength(0);
    expect(fixture.nativeElement.querySelectorAll('[data-panel-id="rv-1"]')).toHaveLength(1);
    expect(fixture.nativeElement.querySelectorAll('[data-testid="md-panel-card-rv-1"]')).toHaveLength(0);
    expect(fixture.nativeElement.querySelectorAll('[data-panel-id="rq-1"]')).toHaveLength(0);
    expect(fixture.nativeElement.querySelectorAll('[data-testid="md-panel-card-rq-1"]')).toHaveLength(1);

    comp.OnSharedMasterDetailConfigChange({
      enabled: true,
      panels: [
        {
          id: 'rq-person-orders',
          type: 'related-query',
          queryId: 'q-orders',
          queryName: 'Person Orders',
          parameterBindings: [{ parameterName: 'PersonID', source: 'row-field', parentField: 'ID' }],
        },
      ],
    });
    expect(emitted.at(-1)?.masterDetail?.panels?.[0]).toMatchObject({
      type: 'related-query',
      queryId: 'q-orders',
    });
  });
});

describe('GridViewPropSheetComponent — Record Dashboard picker (Direct + FK)', () => {
  it('surfaces Direct and Related FK dashboards and adds a dashboard panel in 1 click', async () => {
    const catalogProvider: DashboardDetailCatalogProvider = {
      ListDashboardsForEntity: vi.fn<DashboardDetailCatalogProvider['ListDashboardsForEntity']>(async (): Promise<GridDashboardDetailCatalogResult> => ({
        DirectMatches: [
          {
            DashboardID: '11111111-1111-4111-8111-111111111111',
            DashboardName: 'AI Agent 360',
            Description: 'Agent runs & cost',
            BoundEntityName: 'MJ: AI Agents',
            MatchKind: 'direct' as const,
            LayoutMode: 'card-grid' as const,
          },
        ],
        ForeignKeyMatches: [
          {
            DashboardID: '22222222-2222-4222-8222-222222222222',
            DashboardName: 'User Activity 360',
            Description: 'User roles & changes',
            BoundEntityName: 'MJ: Users',
            MatchKind: 'foreign-key' as const,
            SourceForeignKeyField: 'OwnerUserID',
            SourceForeignKeyDisplayName: 'Owner User',
            LayoutMode: 'card-grid' as const,
          },
        ],
      })),
    };

    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [EntityViewerModule],
      providers: [{ provide: MJ_DASHBOARD_DETAIL_CATALOG_PROVIDER, useValue: catalogProvider }],
    }).compileComponents();

    const fixture = TestBed.createComponent(GridViewPropSheetComponent);
    const comp = fixture.componentInstance;
    const changes: Array<{ masterDetail?: { panels?: readonly unknown[] } }> = [];
    comp.ConfigChange.subscribe((c) => changes.push(c));

    const entity = new EntityInfo({
      ID: 'ent-agents',
      Name: 'MJ: AI Agents',
      DisplayName: 'AI Agents',
      Fields: [
        { Name: 'ID', IsPrimaryKey: true },
        { Name: 'Name' },
        { Name: 'OwnerUserID', RelatedEntity: 'MJ: Users' },
      ],
    });
    comp.Provider = {
      Entities: [entity],
      EntityByName: (n: string) => (n === 'MJ: AI Agents' ? entity : undefined),
      CurrentUser: { ID: 'U-1', Name: 'Admin' },
    } as unknown as IMetadataProvider;
    comp.Entity = entity;
    comp.Config = { masterDetail: { enabled: true, panels: [] } };

    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    const toggleBtn = fixture.nativeElement.querySelector('[data-testid="preset-open-dashboard-picker"]') as HTMLButtonElement | null;
    expect(toggleBtn).not.toBeNull();
    toggleBtn!.click();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="dashboard-direct-group"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="dashboard-fk-group"]')).not.toBeNull();

    const directOpt = fixture.nativeElement.querySelector('[data-testid="dashboard-direct-opt-11111111-1111-4111-8111-111111111111"]') as HTMLButtonElement | null;
    expect(directOpt).not.toBeNull();
    directOpt!.click();
    fixture.detectChanges();

    const lastPanels = changes[changes.length - 1]?.masterDetail?.panels ?? [];
    expect(lastPanels).toHaveLength(1);
    expect((lastPanels[0] as { type: string; dashboardId: string }).type).toBe('dashboard');
    expect((lastPanels[0] as { type: string; dashboardId: string }).dashboardId).toBe('11111111-1111-4111-8111-111111111111');
  });
});
