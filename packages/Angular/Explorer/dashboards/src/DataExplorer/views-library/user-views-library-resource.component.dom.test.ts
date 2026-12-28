import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { of, Subject } from 'rxjs';
import { RunView } from '@memberjunction/core';
import type { EntityInfo, UserInfo } from '@memberjunction/core';
import { UserInfoEngine, UserViewEngine } from '@memberjunction/core-entities';
import type { MJUserViewCategoryEntity, MJUserViewEntityExtended } from '@memberjunction/core-entities';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import type { BaseApplication } from '@memberjunction/ng-base-application';
import { ViewTypeEngine } from '@memberjunction/ng-entity-viewer';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { NavigationService } from '@memberjunction/ng-shared';
import {
  MJButtonDirective,
  MJConfirmService,
  MJDialogActionsComponent,
  MJDialogComponent,
  MJDropdownComponent,
  MJEmptyStateComponent,
  MJPageBodyComponent,
  MJPageHeaderComponent,
  MJPageLayoutComponent,
  MJPageSearchComponent,
  MJRefreshButtonComponent,
  MJStatBadgeComponent,
  MJViewToggleComponent,
} from '@memberjunction/ng-ui-components';
import { MJBadgeComponent, MJCardComponent } from '@memberjunction/ui-primitives-core/angular';
import {
  Click,
  Query,
  QueryAll,
  RenderComponentFixture,
  StubLoadingComponent,
  UseFakeGlobalProvider,
} from '@memberjunction/ng-test-utils';
import { UserViewsLibraryResourceComponent } from './user-views-library-resource.component';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const ENTITY_MODELS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ENTITY_AGENTS_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CAT_OPS_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const DATA_EXPLORER_APP_ID = '867cb743-50f2-4239-aee1-97f147c77b8f';

function makeEntity(id: string, name: string, displayName: string): EntityInfo {
  return {
    ID: id,
    Name: name,
    DisplayName: displayName,
    DisplayNameOrName: displayName,
    Icon: 'fa-solid fa-table',
    SchemaName: '__mj',
    IncludeInAPI: true,
    Fields: [],
    RelatedEntities: [],
    GetUserPermisions: () => ({ CanRead: true }),
  } as unknown as EntityInfo;
}

function makeView(overrides: Partial<Record<string, unknown>>): MJUserViewEntityExtended {
  return {
    ID: '99999999-9999-4999-8999-999999999991',
    Name: 'Active AI Models',
    Description: 'Production LLM catalog',
    EntityID: ENTITY_MODELS_ID,
    UserID: USER_A,
    CategoryID: CAT_OPS_ID,
    IsShared: false,
    IsDefault: false,
    SmartFilterEnabled: true,
    SmartFilterPrompt: 'Active models only',
    GridState: JSON.stringify({ columnSettings: [{ Name: 'Name', DisplayName: 'Name', hidden: false }] }),
    DisplayState: null,
    ParsedDisplayState: { defaultMode: 'grid' },
    ViewTypeID: null,
    UserName: 'amith',
    UserFirstLast: 'Amith Nagarajan',
    UserCanView: true,
    UserCanEdit: true,
    UserCanDelete: true,
    __mj_UpdatedAt: new Date('2026-12-10T12:00:00Z'),
    Delete: vi.fn(async () => true),
    LatestResult: { CompleteMessage: '' },
    ...overrides,
  } as unknown as MJUserViewEntityExtended;
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('UserViewsLibraryResourceComponent (DOM)', () => {
  const installProvider = UseFakeGlobalProvider();

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  async function renderLibrary(options: {
    views?: MJUserViewEntityExtended[];
    categories?: MJUserViewCategoryEntity[];
    savedSettings?: Record<string, string>;
    confirmDeleteResult?: boolean;
  } = {}) {
    const modelsEntity = makeEntity(ENTITY_MODELS_ID, 'MJ: AI Models', 'AI Models');
    const agentsEntity = makeEntity(ENTITY_AGENTS_ID, 'MJ: AI Agents', 'AI Agents');

    const provider = installProvider({
      entities: [modelsEntity, agentsEntity],
      currentUser: { ID: USER_A, Name: 'Amith' } as UserInfo,
    });
    Object.assign(provider, {
      EntityByName: (name: string) =>
        [modelsEntity, agentsEntity].find((e) => e.Name.toLowerCase() === name.toLowerCase()),
    });

    const settingsMap = new Map<string, string>(Object.entries(options.savedSettings ?? {}));
    const userInfoStub = {
      Config: vi.fn(async () => undefined),
      GetSetting: vi.fn((key: string) => settingsMap.get(key)),
      SetSetting: vi.fn(async (key: string, value: string) => {
        settingsMap.set(key, value);
        return true;
      }),
    };
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(userInfoStub as unknown as UserInfoEngine);

    const viewList = options.views ?? [
      makeView({
        ID: '99999999-9999-4999-8999-999999999991',
        Name: 'Active AI Models',
        EntityID: ENTITY_MODELS_ID,
        UserID: USER_A,
        IsShared: false,
        UserCanDelete: true,
      }),
      makeView({
        ID: '99999999-9999-4999-8999-999999999992',
        Name: 'Shared Agents Board',
        EntityID: ENTITY_AGENTS_ID,
        UserID: USER_B,
        IsShared: true,
        CategoryID: null,
        UserCanEdit: false,
        UserCanDelete: false,
        SmartFilterEnabled: false,
        SmartFilterPrompt: null,
      }),
    ];

    const viewEngineStub = {
      Config: vi.fn(async () => undefined),
      RefreshCache: vi.fn(async () => undefined),
      AllViews: viewList,
    };
    vi.spyOn(UserViewEngine, 'Instance', 'get').mockReturnValue(viewEngineStub as unknown as UserViewEngine);

    const viewTypeStub = {
      Config: vi.fn(async () => undefined),
      ViewTypes: [],
    };
    vi.spyOn(ViewTypeEngine, 'Instance', 'get').mockReturnValue(viewTypeStub as unknown as ViewTypeEngine);

    const cats = options.categories ?? ([{ ID: CAT_OPS_ID, Name: 'AI Operations' }] as MJUserViewCategoryEntity[]);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(async () => ({ Success: true, Results: cats })),
    } as unknown as RunView);

    const notificationsStub = { CreateSimpleNotification: vi.fn() };
    vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue(
      notificationsStub as unknown as MJNotificationService
    );

    const navigation = {
      QueryParamChanged$: new Subject<never>(),
      ResourceReattached$: new Subject<never>(),
      ObserveTabQueryParams: () => of({}),
      UpdateTabQueryParams: vi.fn(),
      SetAgentContext: vi.fn(),
      SetAgentClientTools: vi.fn<NavigationService['SetAgentClientTools']>(),
      SwitchToApp: vi.fn(async () => undefined),
      OpenView: vi.fn(),
      OpenEntityRecord: vi.fn(),
    };

    const appManager = {
      GetAllApps: () => [{ ID: DATA_EXPLORER_APP_ID, Name: 'Data Explorer' } as unknown as BaseApplication],
      GetActiveApp: () => null,
    } as unknown as ApplicationManager;

    const confirmService = {
      ConfirmDelete: vi.fn(async () => options.confirmDeleteResult ?? true),
    };

    const fixture = RenderComponentFixture(UserViewsLibraryResourceComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJPageLayoutComponent,
        MJPageHeaderComponent,
        MJPageBodyComponent,
        MJPageSearchComponent,
        MJStatBadgeComponent,
        MJRefreshButtonComponent,
        MJViewToggleComponent,
        MJDropdownComponent,
        MJDialogComponent,
        MJDialogActionsComponent,
        MJEmptyStateComponent,
        MJButtonDirective,
        MJCardComponent,
        MJBadgeComponent,
        StubLoadingComponent,
      ],
      declarations: [UserViewsLibraryResourceComponent],
      providers: [
        { provide: NavigationService, useValue: navigation },
        { provide: ApplicationManager, useValue: appManager },
        { provide: MJConfirmService, useValue: confirmService },
      ],
      inputs: { ParentTabId: 'views-tab' },
    });

    await settle();
    fixture.detectChanges();

    return {
      fixture,
      navigation,
      userInfoStub,
      viewEngineStub,
      confirmService,
      notificationsStub,
      viewList,
    };
  }

  it('renders saved views across entities, calls NotifyLoadComplete, and publishes agent context', async () => {
    const { fixture, navigation } = await renderLibrary();

    expect(fixture.componentInstance.LoadComplete).toBe(true);
    expect(QueryAll(fixture, '[data-testid="view-library-card"]')).toHaveLength(2);
    expect(navigation.SetAgentContext).toHaveBeenCalled();
    expect(navigation.SetAgentClientTools).toHaveBeenCalled();
  });

  it('uses live filters for discovery and disambiguates duplicate names before switching to Data', async () => {
    const first = makeView({ Name: 'Summary' });
    const second = makeView({ Name: 'Summary', EntityID: ENTITY_AGENTS_ID, ID: '99999999-9999-4999-8999-999999999992' });
    const { navigation, fixture } = await renderLibrary({ views: [first, second] });
    const tools = navigation.SetAgentClientTools.mock.lastCall![1];
    const invoke = (name: string, params: Record<string, string>) => tools.find(tool => tool.Name === name)!.Handler(params);
    expect(await invoke('OpenSavedViewInExplorer', { view: 'summary' })).toMatchObject({ Success: false });
    expect(navigation.SwitchToApp).not.toHaveBeenCalled();
    fixture.componentInstance.OnSearchChanged('Agents');
    expect(await invoke('ListSavedViews', { scope: 'visible' })).toMatchObject({ Data: { Views: [{ ViewId: second.ID }] } });
    expect(await invoke('OpenSavedViewInExplorer', { viewId: second.ID })).toMatchObject({ Success: true });
    expect(navigation.SwitchToApp).toHaveBeenCalledWith(DATA_EXPLORER_APP_ID, 'Data', {
      entity: 'MJ: AI Agents', viewId: second.ID,
    });
  });

  it('filters views by scope (My Views / Shared With Me / Favorites) and toggles pin via UserInfoEngine', async () => {
    const setItemSpy = vi.spyOn(window.localStorage, 'setItem');
    const { fixture, userInfoStub } = await renderLibrary();

    Click(fixture, '[data-testid="scope-mine"]');
    fixture.detectChanges();
    expect(QueryAll(fixture, '[data-testid="view-library-card"]')).toHaveLength(1);

    Click(fixture, '[data-testid="scope-shared"]');
    fixture.detectChanges();
    expect(QueryAll(fixture, '[data-testid="view-library-card"]')).toHaveLength(1);

    Click(fixture, '[data-testid="scope-all"]');
    fixture.detectChanges();

    // Pin the first view and verify Favorites scope shows it & persists via UserInfoEngine (never localStorage)
    Click(fixture, '[data-testid="view-pin-btn"]');
    await settle();
    fixture.detectChanges();

    expect(userInfoStub.SetSetting).toHaveBeenCalledWith(
      'DataExplorer.PinnedViews.v1',
      expect.stringContaining('99999999-9999-4999-8999-999999999991')
    );
    expect(setItemSpy).not.toHaveBeenCalled();

    Click(fixture, '[data-testid="scope-favorites"]');
    fixture.detectChanges();
    expect(QueryAll(fixture, '[data-testid="view-library-card"]')).toHaveLength(1);
  });

  it('opens preview drawer on card preview button activation and routes Open in Data Explorer with entity + viewId', async () => {
    const { fixture, navigation } = await renderLibrary();

    Click(fixture, '[data-testid="view-library-preview-btn"]');
    fixture.detectChanges();

    expect(Query(fixture, '[data-testid="views-preview-drawer"]')).not.toBeNull();
    // Ensure NO Pin to Home or Add to Dashboard buttons exist in preview drawer
    expect(Query(fixture, '[data-testid="views-preview-drawer"]')?.textContent).not.toContain('Pin to Home');
    expect(Query(fixture, '[data-testid="views-preview-drawer"]')?.textContent).not.toContain('Add to Dashboard');

    Click(fixture, '[data-testid="view-open-explorer-btn"]');
    await settle();

    expect(navigation.SwitchToApp).toHaveBeenCalledWith(DATA_EXPLORER_APP_ID, 'Data', {
      entity: 'MJ: AI Models',
      viewId: '99999999-9999-4999-8999-999999999991',
    });
  });

  it('enforces UserCanDelete permission gating and confirms via MJConfirmService before deleting', async () => {
    const { fixture, confirmService, viewList } = await renderLibrary({ confirmDeleteResult: true });

    // Only the owned view (UserCanDelete=true) renders a delete button — shared read-only view does NOT
    const deleteBtns = QueryAll(fixture, '[data-testid="view-delete-btn"]');
    expect(deleteBtns).toHaveLength(1);

    (deleteBtns[0] as HTMLButtonElement).click();
    await settle();
    fixture.detectChanges();

    expect(confirmService.ConfirmDelete).toHaveBeenCalledTimes(1);
    expect(viewList[0].Delete).toHaveBeenCalledTimes(1);
  });

  it('switches between Cards and Table display modes cleanly', async () => {
    const { fixture } = await renderLibrary();

    expect(Query(fixture, '[data-testid="views-cards-grid"]')).not.toBeNull();
    expect(Query(fixture, '[data-testid="views-table"]')).toBeNull();

    fixture.componentInstance.OnDisplayModeChanged('table');
    fixture.detectChanges();

    expect(Query(fixture, '[data-testid="views-cards-grid"]')).toBeNull();
    expect(Query(fixture, '[data-testid="views-table"]')).not.toBeNull();
  });

  it('exposes accessible scope pills, non-nested card buttons, and semantic table without role="grid"', async () => {
    const { fixture } = await renderLibrary();

    // Scope pills expose aria-pressed
    expect(Query(fixture, '[data-testid="scope-all"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(Query(fixture, '[data-testid="scope-mine"]')?.getAttribute('aria-pressed')).toBe('false');
    Click(fixture, '[data-testid="scope-mine"]');
    fixture.detectChanges();
    expect(Query(fixture, '[data-testid="scope-all"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(Query(fixture, '[data-testid="scope-mine"]')?.getAttribute('aria-pressed')).toBe('true');
    Click(fixture, '[data-testid="scope-all"]');
    fixture.detectChanges();

    // Cards use plain containers + native sibling buttons (no role="button" nesting)
    const firstCard = Query(fixture, '[data-testid="view-library-card"]')!;
    expect(firstCard.getAttribute('role')).toBeNull();
    const previewBtn = firstCard.querySelector('[data-testid="view-library-preview-btn"]') as HTMLButtonElement;
    const starBtn = firstCard.querySelector('[data-testid="view-pin-btn"]') as HTMLButtonElement;
    expect(previewBtn.tagName).toBe('BUTTON');
    expect(previewBtn.getAttribute('aria-current')).toBeNull();
    expect(previewBtn.getAttribute('aria-pressed')).toBeNull();
    expect(previewBtn.contains(starBtn)).toBe(false);
    expect(starBtn.getAttribute('aria-pressed')).toBe('false');
    expect(starBtn.getAttribute('aria-label')).toBe('Favorite Active AI Models');

    // Toggling the star changes aria-pressed only; the label never restates the state
    starBtn.click();
    fixture.detectChanges();
    const toggledStar = Query(fixture, '[data-testid="view-pin-btn"][aria-pressed="true"]')!;
    expect(toggledStar.getAttribute('aria-label')).toBe('Favorite Active AI Models');
    (toggledStar as HTMLButtonElement).click();
    fixture.detectChanges();

    previewBtn.click();
    fixture.detectChanges();
    expect(previewBtn.getAttribute('aria-current')).toBe('true');
    expect(Query(fixture, '[data-testid="views-preview-drawer"]')).not.toBeNull();

    // Compact table uses semantic <table> (no role="grid"), labeled favorite header, and native preview button
    fixture.componentInstance.ClosePreviewDrawer();
    fixture.componentInstance.OnDisplayModeChanged('table');
    fixture.detectChanges();

    const table = Query(fixture, 'table.views-table')!;
    expect(table).not.toBeNull();
    expect(table.getAttribute('role')).toBeNull();
    expect(table.querySelector('th.col-pin')?.textContent?.trim()).toBe('Favorite');

    const tablePreviewBtn = Query(fixture, '[data-testid="views-table-preview-btn"]') as HTMLButtonElement;
    expect(tablePreviewBtn.tagName).toBe('BUTTON');
    expect(tablePreviewBtn.getAttribute('aria-current')).toBeNull();
    expect(tablePreviewBtn.getAttribute('aria-pressed')).toBeNull();
    expect(table.querySelector('.vlc-star-btn')?.getAttribute('aria-label')).toBe('Favorite Active AI Models');
    tablePreviewBtn.click();
    fixture.detectChanges();
    expect(tablePreviewBtn.getAttribute('aria-current')).toBe('true');
    expect(Query(fixture, '[data-testid="views-preview-drawer"]')).not.toBeNull();
  });
});
