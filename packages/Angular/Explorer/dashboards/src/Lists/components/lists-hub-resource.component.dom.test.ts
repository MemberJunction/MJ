import { Component, EventEmitter, Input, Output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { BehaviorSubject, Subject } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView } from '@memberjunction/core';
import type { UserInfo } from '@memberjunction/core';
import { ResourceData, UserInfoEngine } from '@memberjunction/core-entities';
import { ListRefreshService } from '@memberjunction/ng-list-management';
import { NavigationService } from '@memberjunction/ng-shared';
import { MJButtonDirective, MJPageBodyComponent, MJPageHeaderComponent, MJPageHeaderInteriorComponent, MJPageLayoutComponent, MJSplitPaneComponent } from '@memberjunction/ng-ui-components';
import { TabService } from '@memberjunction/ng-base-application';
import {
  Click,
  Query,
  QueryAll,
  RenderComponentFixture,
  UseFakeGlobalProvider,
} from '@memberjunction/ng-test-utils';
import { ListsHubResource } from './lists-hub-resource.component';
import { ListsSharedWithMeResource } from './lists-shared-with-me-resource.component';
import { LISTS_HUB_LAYOUT_PREFS_KEY } from '../lists-hub.helper';

@Component({
  standalone: false,
  selector: 'mj-lists-shared-with-me',
  template: `<div data-testid="stub-generic-shared"></div>`,
})
class StubGenericSharedWithMeComponent {
  @Input() Provider: unknown;
  @Output() OpenList = new EventEmitter<{ ListID: string; ListName: string }>();
}

@Component({
  standalone: false,
  selector: 'mj-lists-browse-resource',
  template: `<div data-testid="stub-browse" [attr.data-embedded]="EmbeddedInHub">
    <button type="button" data-testid="stub-open-refreshes" (click)="OpenRefreshesRequested.emit()">Go Refreshes</button>
  </div>`,
})
class StubListsBrowseComponent {
  @Input() Provider: unknown;
  @Input() HubData: ResourceData | null = null;
  @Input() EmbeddedInHub = false;
  @Output() OpenRefreshesRequested = new EventEmitter<void>();
}

@Component({
  standalone: false,
  selector: 'mj-lists-shared-with-me-resource',
  template: `<div data-testid="stub-shared" [attr.data-embedded]="EmbeddedInHub"></div>`,
})
class StubListsSharedComponent {
  @Input() Provider: unknown;
  @Input() HubData: ResourceData | null = null;
  @Input() EmbeddedInHub = false;
}

@Component({
  standalone: false,
  selector: 'mj-lists-refreshes-resource',
  template: `<div data-testid="stub-refreshes" [attr.data-embedded]="EmbeddedInHub"></div>`,
})
class StubListsRefreshesComponent {
  @Input() Provider: unknown;
  @Input() HubData: ResourceData | null = null;
  @Input() EmbeddedInHub = false;
}

@Component({
  standalone: false,
  selector: 'mj-lists-operations-resource',
  template: `<div data-testid="stub-operations" [attr.data-embedded]="EmbeddedInHub"></div>`,
})
class StubListsOperationsComponent {
  @Input() Provider: unknown;
  @Input() HubData: ResourceData | null = null;
  @Input() EmbeddedInHub = false;
}

@Component({
  standalone: false,
  selector: 'mj-lists-categories-resource',
  template: `<div data-testid="stub-categories" [attr.data-embedded]="EmbeddedInHub"></div>`,
})
class StubListsCategoriesComponent {
  @Input() Provider: unknown;
  @Input() HubData: ResourceData | null = null;
  @Input() EmbeddedInHub = false;
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('ListsHubResource (DOM)', () => {
  const installProvider = UseFakeGlobalProvider();

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  async function renderHub(options: {
    savedSettings?: Record<string, string>;
    initialQueryParams?: Record<string, string>;
    listsCount?: number;
    categoriesCount?: number;
  } = {}) {
    installProvider({
      entities: [],
      currentUser: { ID: '11111111-1111-4111-8111-111111111111', Name: 'Amith' } as UserInfo,
    });

    const settingsMap = new Map<string, string>(Object.entries(options.savedSettings ?? {}));
    const userInfoStub = {
      Config: vi.fn(async () => undefined),
      GetSetting: vi.fn((key: string) => settingsMap.get(key)),
      SetSetting: vi.fn(async (key: string, value: string) => {
        settingsMap.set(key, value);
        return true;
      }),
      SetSettingDebounced: vi.fn((key: string, value: string) => {
        settingsMap.set(key, value);
      }),
    };
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(userInfoStub as unknown as UserInfoEngine);

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunViews: vi.fn(async () => [
        { Success: true, TotalRowCount: options.listsCount ?? 7, Results: [] },
        { Success: true, TotalRowCount: options.categoriesCount ?? 3, Results: [] },
      ]),
    } as unknown as RunView);

    const refreshServiceStub = {
      Provider: null as unknown,
      LoadSummariesAsync: vi.fn(async () => [
        { ListID: 'l1', ListName: 'Active VIPs', Status: 'Scheduled' },
        { ListID: 'l2', ListName: 'Broken Feed', Status: 'Failed' },
      ]),
    };

    const tabParams$ = new BehaviorSubject<Record<string, string>>(options.initialQueryParams ?? {});
    let registeredTools: Array<{
      Name: string;
      Handler: (params: Record<string, unknown>) => Promise<{ Success: boolean; Data?: Record<string, unknown>; ErrorMessage?: string }>;
    }> = [];

    const navigation = {
      QueryParamChanged$: new Subject<never>(),
      ResourceReattached$: new Subject<never>(),
      ObserveTabQueryParams: () => tabParams$.asObservable(),
      UpdateTabQueryParams: vi.fn(),
      SetAgentContext: vi.fn(),
      SetAgentClientTools: vi.fn((_caller: unknown, tools: typeof registeredTools) => {
        registeredTools = tools;
      }),
    };

    const initialData = new ResourceData({
      Name: 'Lists',
      Configuration: {
        queryParams: options.initialQueryParams ?? {},
      },
    });

    const fixture = RenderComponentFixture(ListsHubResource, {
      imports: [CommonModule, MJSplitPaneComponent, MJButtonDirective],
      declarations: [
        ListsHubResource,
        StubListsBrowseComponent,
        StubListsSharedComponent,
        StubListsRefreshesComponent,
        StubListsOperationsComponent,
        StubListsCategoriesComponent,
      ],
      providers: [
        { provide: NavigationService, useValue: navigation },
        { provide: ListRefreshService, useValue: refreshServiceStub },
      ],
      inputs: {
        ParentTabId: 'lists-hub-tab',
      },
      setup: (instance) => {
        instance.Data = initialData;
      },
    });

    await settle();
    fixture.detectChanges();

    return {
      fixture,
      navigation,
      userInfoStub,
      tabParams$,
      settingsMap,
      getRegisteredTools: () => registeredTools,
    };
  }

  it('renders Command Studio left rail with all 5 sections, live counts, unified note, and calls NotifyLoadComplete', async () => {
    const { fixture, navigation } = await renderHub({ listsCount: 9, categoriesCount: 4 });

    expect(fixture.componentInstance.LoadComplete).toBe(true);
    expect(Query(fixture, '[data-testid="lists-hub-rail"]')).not.toBeNull();
    expect(Query(fixture, '[data-testid="lists-hub-unified-note"]')).not.toBeNull();
    expect(Query(fixture, '[data-testid="lists-hub-nav-browse"]')).not.toBeNull();
    expect(Query(fixture, '[data-testid="lists-hub-nav-shared"]')).not.toBeNull();
    expect(Query(fixture, '[data-testid="lists-hub-nav-refreshes"]')).not.toBeNull();
    expect(Query(fixture, '[data-testid="lists-hub-nav-operations"]')).not.toBeNull();
    expect(Query(fixture, '[data-testid="lists-hub-nav-categories"]')).not.toBeNull();

    // Default section is browse with EmbeddedInHub=true
    const browseEl = Query(fixture, '[data-testid="stub-browse"]');
    expect(browseEl).not.toBeNull();
    expect(browseEl?.getAttribute('data-embedded')).toBe('true');

    // Live counts populated
    expect(fixture.componentInstance.Counts.AllLists).toBe(9);
    expect(fixture.componentInstance.Counts.Categories).toBe(4);
    expect(fixture.componentInstance.Counts.SelfUpdating).toBe(2);
    expect(fixture.componentInstance.Counts.AttentionCount).toBe(1);

    // Agent context & tools wired
    expect(navigation.SetAgentContext).toHaveBeenCalled();
    expect(navigation.SetAgentClientTools).toHaveBeenCalled();
  });

  it('switches across all 5 sections with EmbeddedInHub=true and syncs URL query params', async () => {
    const { fixture, navigation } = await renderHub();

    const transitions: Array<{ key: string; stubTestId: string; expectedParam: string | null }> = [
      { key: 'shared', stubTestId: 'stub-shared', expectedParam: 'shared' },
      { key: 'refreshes', stubTestId: 'stub-refreshes', expectedParam: 'refreshes' },
      { key: 'operations', stubTestId: 'stub-operations', expectedParam: 'operations' },
      { key: 'categories', stubTestId: 'stub-categories', expectedParam: 'categories' },
      { key: 'browse', stubTestId: 'stub-browse', expectedParam: null },
    ];

    for (const step of transitions) {
      Click(fixture, `[data-testid="lists-hub-nav-${step.key}"]`);
      fixture.detectChanges();

      const mounted = Query(fixture, `[data-testid="${step.stubTestId}"]`);
      expect(mounted).not.toBeNull();
      expect(mounted?.getAttribute('data-embedded')).toBe('true');
      expect(navigation.UpdateTabQueryParams).toHaveBeenLastCalledWith(
        'lists-hub-tab',
        { section: step.expectedParam },
        expect.any(Object)
      );
    }
  });

  it('switches to refreshes when embedded ListsBrowseResource emits OpenRefreshesRequested', async () => {
    const { fixture } = await renderHub();

    expect(Query(fixture, '[data-testid="stub-browse"]')).not.toBeNull();
    Click(fixture, '[data-testid="stub-open-refreshes"]');
    fixture.detectChanges();

    expect(fixture.componentInstance.ActiveSection).toBe('refreshes');
    expect(Query(fixture, '[data-testid="stub-refreshes"]')).not.toBeNull();
  });

  it('persists rail collapse, resize width, and active section via UserInfoEngine (zero localStorage)', async () => {
    const localStorageSpy = vi.spyOn(window.localStorage, 'setItem');
    const sessionStorageSpy = vi.spyOn(window.sessionStorage, 'setItem');

    const { fixture, userInfoStub } = await renderHub();

    // Collapse rail -> shows collapsed quick-switch strip with expand button
    Click(fixture, '[data-testid="lists-hub-collapse-btn"]');
    fixture.detectChanges();
    expect(fixture.componentInstance.RailCollapsed).toBe(true);
    expect(Query(fixture, '[data-testid="lists-hub-collapsed-strip"]')).not.toBeNull();
    expect(QueryAll(fixture, '[data-testid^="lists-hub-collapsed-nav-"]')).toHaveLength(5);

    // Resize rail width
    fixture.componentInstance.OnRailWidthSaved(312);
    fixture.detectChanges();
    expect(fixture.componentInstance.RailWidth).toBe(312);

    // Expand rail again
    Click(fixture, '[data-testid="lists-hub-expand-btn"]');
    fixture.detectChanges();
    expect(fixture.componentInstance.RailCollapsed).toBe(false);
    expect(Query(fixture, '[data-testid="lists-hub-collapsed-strip"]')).toBeNull();

    // Destroy flushes pending debounced UserInfoEngine write
    fixture.destroy();
    await settle();

    expect(userInfoStub.SetSetting).toHaveBeenCalledWith(
      LISTS_HUB_LAYOUT_PREFS_KEY,
      expect.stringContaining('"RailWidth":312')
    );
    expect(localStorageSpy).not.toHaveBeenCalled();
    expect(sessionStorageSpy).not.toHaveBeenCalled();
  });

  it('restores persisted layout from UserInfoEngine and honors URL ?section=... round-trip', async () => {
    const persisted = JSON.stringify({
      RailWidth: 296,
      RailCollapsed: true,
      ActiveSection: 'categories',
    });

    const { fixture, tabParams$ } = await renderHub({
      savedSettings: { [LISTS_HUB_LAYOUT_PREFS_KEY]: persisted },
      initialQueryParams: { section: 'operations' },
    });

    // Persisted width & collapsed restored, explicit URL section takes precedence over persisted section
    expect(fixture.componentInstance.RailWidth).toBe(296);
    expect(fixture.componentInstance.RailCollapsed).toBe(true);
    expect(fixture.componentInstance.ActiveSection).toBe('operations');
    expect(Query(fixture, '[data-testid="stub-operations"]')).not.toBeNull();

    // Reactive URL popstate/deeplink change switches section
    tabParams$.next({ section: 'shared' });
    fixture.detectChanges();
    expect(fixture.componentInstance.ActiveSection).toBe('shared');
    expect(Query(fixture, '[data-testid="stub-shared"]')).not.toBeNull();
  });

  it('supports SwitchListsSection and ToggleListsRail AI agent client tools safely', async () => {
    const { fixture, getRegisteredTools } = await renderHub();

    const switchTool = getRegisteredTools().find((t) => t.Name === 'SwitchListsSection');
    const toggleTool = getRegisteredTools().find((t) => t.Name === 'ToggleListsRail');
    expect(switchTool).toBeDefined();
    expect(toggleTool).toBeDefined();

    const okRes = await switchTool!.Handler({ section: 'Set Operations' });
    fixture.detectChanges();
    expect(okRes.Success).toBe(true);
    expect(fixture.componentInstance.ActiveSection).toBe('operations');

    const badRes = await switchTool!.Handler({ section: 'does-not-exist' });
    expect(badRes.Success).toBe(false);

    const collapseRes = await toggleTool!.Handler({ collapsed: true });
    fixture.detectChanges();
    expect(collapseRes.Success).toBe(true);
    expect(fixture.componentInstance.RailCollapsed).toBe(true);
  });

  it('suppresses outer mj-page-header and renders mj-page-header-interior when sub-components have EmbeddedInHub=true', async () => {
    installProvider({
      entities: [],
      currentUser: { ID: '11111111-1111-4111-8111-111111111111', Name: 'Amith' } as UserInfo,
    });
    const navigation = {
      QueryParamChanged$: new Subject<never>(),
      ResourceReattached$: new Subject<never>(),
      ObserveTabQueryParams: () => new BehaviorSubject<Record<string, string>>({}).asObservable(),
      UpdateTabQueryParams: vi.fn(),
      SetAgentContext: vi.fn(),
      SetAgentClientTools: vi.fn(),
    };
    const tabService = { OpenList: vi.fn() };

    const embeddedFixture = RenderComponentFixture(ListsSharedWithMeResource, {
      imports: [
        CommonModule,
        MJPageLayoutComponent,
        MJPageHeaderComponent,
        MJPageHeaderInteriorComponent,
        MJPageBodyComponent,
      ],
      declarations: [ListsSharedWithMeResource, StubGenericSharedWithMeComponent],
      providers: [
        { provide: NavigationService, useValue: navigation },
        { provide: TabService, useValue: tabService },
      ],
      inputs: { EmbeddedInHub: true },
    });
    await settle();
    embeddedFixture.detectChanges();

    expect(Query(embeddedFixture, 'mj-page-header-interior')).not.toBeNull();
    expect(Query(embeddedFixture, 'mj-page-header')).toBeNull();
    expect(embeddedFixture.componentInstance.LoadComplete).toBe(false);
  });

  it('renders full mj-page-header when ListsSharedWithMeResource is opened standalone (EmbeddedInHub=false)', async () => {
    installProvider({
      entities: [],
      currentUser: { ID: '11111111-1111-4111-8111-111111111111', Name: 'Amith' } as UserInfo,
    });
    const navigation = {
      QueryParamChanged$: new Subject<never>(),
      ResourceReattached$: new Subject<never>(),
      ObserveTabQueryParams: () => new BehaviorSubject<Record<string, string>>({}).asObservable(),
      UpdateTabQueryParams: vi.fn(),
      SetAgentContext: vi.fn(),
      SetAgentClientTools: vi.fn(),
    };
    const tabService = { OpenList: vi.fn() };

    const standaloneFixture = RenderComponentFixture(ListsSharedWithMeResource, {
      imports: [
        CommonModule,
        MJPageLayoutComponent,
        MJPageHeaderComponent,
        MJPageHeaderInteriorComponent,
        MJPageBodyComponent,
      ],
      declarations: [ListsSharedWithMeResource, StubGenericSharedWithMeComponent],
      providers: [
        { provide: NavigationService, useValue: navigation },
        { provide: TabService, useValue: tabService },
      ],
      inputs: { EmbeddedInHub: false },
    });
    await settle();
    standaloneFixture.detectChanges();

    expect(Query(standaloneFixture, 'mj-page-header')).not.toBeNull();
    expect(Query(standaloneFixture, 'mj-page-header-interior')).toBeNull();
    expect(standaloneFixture.componentInstance.LoadComplete).toBe(true);
  });

  it('renders the collapsed Lists strip as a semantic <nav> with aria-current="page" instead of an incomplete tablist', async () => {
    const { fixture } = await renderHub();

    Click(fixture, '[data-testid="lists-hub-collapse-btn"]');
    fixture.detectChanges();

    const nav = Query(fixture, 'nav.lists-hub-collapsed-pills');
    expect(nav).not.toBeNull();
    expect(nav?.getAttribute('aria-label')).toBe('Lists sections');
    expect(nav?.getAttribute('role')).toBeNull();

    const browseBtn = Query(fixture, '[data-testid="lists-hub-collapsed-nav-browse"]')!;
    const sharedBtn = Query(fixture, '[data-testid="lists-hub-collapsed-nav-shared"]')!;
    expect(browseBtn.getAttribute('role')).toBeNull();
    expect(browseBtn.getAttribute('aria-selected')).toBeNull();
    expect(browseBtn.getAttribute('aria-current')).toBe('page');
    expect(sharedBtn.getAttribute('aria-current')).toBeNull();

    Click(fixture, '[data-testid="lists-hub-collapsed-nav-shared"]');
    fixture.detectChanges();
    expect(browseBtn.getAttribute('aria-current')).toBeNull();
    expect(sharedBtn.getAttribute('aria-current')).toBe('page');
  });
});
