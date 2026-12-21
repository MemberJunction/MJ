/**
 * @vitest-environment jsdom
 */
import '@angular/compiler';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  Input,
  OnDestroy,
  OnInit,
  inject,
  provideZonelessChangeDetection,
} from '@angular/core';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { Subscription } from 'rxjs';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ApplicationManager,
  CreateDefaultWorkspaceConfiguration,
  WorkspaceStateManager,
} from '@memberjunction/ng-base-application';
import type { NavItem, WorkspaceTab } from '@memberjunction/ng-base-application';
import { ResourceData } from '@memberjunction/core-entities';
import { BaseResourceComponent } from './base-resource-component';
import { NavigationService } from './navigation.service';

interface TestAppStub {
  ID: string;
  Name: string;
  GetColor(): string;
}

const HOME_APP: TestAppStub = {
  ID: 'A0000000-0000-4000-8000-00000000000A',
  Name: 'Home',
  GetColor: () => 'var(--mj-brand-primary)',
};

const DASHBOARDS_APP: TestAppStub = {
  ID: 'A0000000-0000-4000-8000-00000000000D',
  Name: 'Dashboards',
  GetColor: () => 'var(--mj-status-info)',
};

const DASHBOARD_ID = 'D0000000-0000-4000-8000-000000000001';
const OTHER_DASHBOARD_ID = 'D0000000-0000-4000-8000-000000000002';

const HOME_NAV_ITEM: NavItem = {
  Label: 'Home',
  ResourceType: 'Custom',
  DriverClass: 'HomeDashboard',
  isDefault: true,
};

const LIBRARY_NAV_ITEM: NavItem = {
  Label: 'Library',
  ResourceType: 'Custom',
  DriverClass: 'DashboardBrowserResource',
  isDefault: true,
};

/**
 * Standalone Angular host component subscribing directly to the real
 * {@link NavigationService.ObserveTabQueryParams} stream and reflecting every
 * emission in the rendered DOM.
 */
@Component({
  standalone: true,
  selector: 'mj-test-tab-qp-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="qp-host">
      <span data-testid="emit-count">{{ EmitCount }}</span>
      <span data-testid="dashboard-param">{{ CurrentParams['dashboard'] || '' }}</span>
      <span data-testid="entity-param">{{ CurrentParams['entity'] || '' }}</span>
      <span data-testid="all-keys">{{ ParamKeys }}</span>
    </section>
  `,
})
class TabQueryParamHostComponent implements OnInit, OnDestroy {
  @Input({ required: true }) public TabId = '';
  @Input() public Owner?: ResourceData;

  public EmitCount = 0;
  public CurrentParams: Record<string, string> = {};
  public readonly History: Array<Record<string, string>> = [];

  private readonly navigationService = inject(NavigationService);
  private readonly cdr = inject(ChangeDetectorRef);
  private sub: Subscription | null = null;

  public get ParamKeys(): string {
    return Object.keys(this.CurrentParams).sort().join(',');
  }

  public ngOnInit(): void {
    this.sub = this.navigationService.ObserveTabQueryParams(this.TabId, this.Owner).subscribe((params) => {
      this.EmitCount += 1;
      this.CurrentParams = { ...params };
      this.History.push({ ...params });
      this.cdr.markForCheck();
    });
  }

  public ngOnDestroy(): void {
    this.sub?.unsubscribe();
    this.sub = null;
  }
}

/**
 * Minimal {@link BaseResourceComponent} subclass used to verify real DOM
 * rendering through the inherited `ObserveTabQueryParams` subscription.
 */
@Component({
  standalone: true,
  selector: 'mj-test-base-resource',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <article class="resource-probe">
      <span data-testid="delivery-count">{{ DeliveryCount }}</span>
      <span data-testid="last-source">{{ LastSource }}</span>
      <span data-testid="dashboard-param">{{ ActiveParams['dashboard'] || '' }}</span>
    </article>
  `,
})
class ProbeResourceComponent extends BaseResourceComponent {
  public DeliveryCount = 0;
  public LastSource: 'popstate' | 'deeplink' | '' = '';
  public ActiveParams: Record<string, string> = {};
  public readonly Deliveries: Array<{ params: Record<string, string>; source: 'popstate' | 'deeplink' }> = [];

  public async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Probe Resource';
  }

  public async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-cube';
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, source: 'popstate' | 'deeplink'): void {
    this.DeliveryCount += 1;
    this.LastSource = source;
    this.ActiveParams = { ...params };
    this.Deliveries.push({ params: { ...params }, source });
  }
}

function getTabOrThrow(manager: WorkspaceStateManager, tabId: string): WorkspaceTab {
  const tab = manager.GetTab(tabId);
  if (!tab) {
    throw new Error(`Expected tab ${tabId} to exist`);
  }
  return tab;
}

function buildOwnerForTab(tab: WorkspaceTab): ResourceData {
  const config = tab.configuration ?? {};
  const owner = new ResourceData();
  owner.ResourceRecordID = (config['recordId'] as string | undefined) || tab.resourceRecordId || '';
  owner.Configuration = {
    ...config,
    applicationId: tab.applicationId,
    resourceTypeDriverClass: config['driverClass'],
    tabId: tab.id,
  };
  return owner;
}

function replaceTabAtomically(
  manager: WorkspaceStateManager,
  tabId: string,
  applicationId: string,
  navItem: NavItem,
  queryParams: Record<string, string>
): void {
  const config = manager.GetConfiguration();
  manager.UpdateConfiguration({
    ...config,
    tabs: config.tabs.map((tab) =>
      tab.id === tabId
        ? {
            ...tab,
            applicationId,
            title: navItem.Label,
            configuration: {
              resourceType: navItem.ResourceType,
              driverClass: navItem.DriverClass,
              appId: applicationId,
              navItemName: navItem.Label,
              queryParams,
            },
          }
        : tab
    ),
  });
}

function textOf<T>(fixture: ComponentFixture<T>, testId: string): string {
  const el = fixture.nativeElement.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
  return el?.textContent?.trim() ?? '';
}

function createAppManagerStub(): ApplicationManager {
  const apps = [HOME_APP, DASHBOARDS_APP];
  const manager = Object.create(ApplicationManager.prototype) as ApplicationManager;
  Object.assign(manager, {
    GetAppByName: (name: string) => apps.find((app) => app.Name === name),
    GetAppById: (id: string) => apps.find((app) => app.ID.toLowerCase() === id.toLowerCase()),
    GetActiveApp: () => HOME_APP,
  });
  return manager;
}

describe('ObserveTabQueryParams DOM integration (real NavigationService + WorkspaceStateManager)', () => {
  let workspaceManager: WorkspaceStateManager;
  let navigationService: NavigationService;

  beforeAll(() => {
    const testBed = getTestBed();
    if (!testBed.platform) {
      testBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
    }
  });

  beforeEach(() => {
    workspaceManager = new WorkspaceStateManager();
    workspaceManager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());
    const appManager = createAppManagerStub();
    navigationService = new NavigationService(workspaceManager, appManager);

    TestBed.configureTestingModule({
      imports: [TabQueryParamHostComponent, ProbeResourceComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: WorkspaceStateManager, useValue: workspaceManager },
        { provide: ApplicationManager, useValue: appManager },
        { provide: NavigationService, useValue: navigationService },
      ],
    });
  });

  afterEach(() => {
    navigationService.ngOnDestroy();
  });

  it('re-emits and updates the DOM when switching A(P) -> B(P) -> A(P) with equal non-empty params', () => {
    const tabId = navigationService.OpenNavItem(HOME_APP.ID, HOME_NAV_ITEM, HOME_APP.GetColor());
    const params = { dashboard: DASHBOARD_ID };
    navigationService.UpdateTabQueryParams(tabId, params);
    const homeOwner = buildOwnerForTab(getTabOrThrow(workspaceManager, tabId));

    const fixture = TestBed.createComponent(TabQueryParamHostComponent);
    fixture.componentRef.setInput('TabId', tabId);
    fixture.componentRef.setInput('Owner', homeOwner);
    fixture.detectChanges();

    expect(textOf(fixture, 'emit-count')).toBe('1');
    expect(textOf(fixture, 'dashboard-param')).toBe(DASHBOARD_ID);

    // Switch tab to B with identical query params — A is hidden and must not emit.
    replaceTabAtomically(workspaceManager, tabId, DASHBOARDS_APP.ID, LIBRARY_NAV_ITEM, params);
    fixture.detectChanges();
    expect(textOf(fixture, 'emit-count')).toBe('1');

    // Return tab to A with identical query params — A MUST re-emit.
    replaceTabAtomically(workspaceManager, tabId, HOME_APP.ID, HOME_NAV_ITEM, params);
    fixture.detectChanges();
    expect(textOf(fixture, 'emit-count')).toBe('2');
    expect(textOf(fixture, 'dashboard-param')).toBe(DASHBOARD_ID);
    expect(fixture.componentInstance.History).toEqual([params, params]);
  });

  it('re-emits updated params in the DOM when switching A(P1) -> B(P2) -> A(P2)', () => {
    const tabId = navigationService.OpenNavItem(HOME_APP.ID, HOME_NAV_ITEM, HOME_APP.GetColor());
    const p1 = { dashboard: DASHBOARD_ID };
    const p2 = { dashboard: OTHER_DASHBOARD_ID };
    navigationService.UpdateTabQueryParams(tabId, p1);
    const homeOwner = buildOwnerForTab(getTabOrThrow(workspaceManager, tabId));

    const fixture = TestBed.createComponent(TabQueryParamHostComponent);
    fixture.componentRef.setInput('TabId', tabId);
    fixture.componentRef.setInput('Owner', homeOwner);
    fixture.detectChanges();

    expect(textOf(fixture, 'dashboard-param')).toBe(DASHBOARD_ID);
    expect(textOf(fixture, 'emit-count')).toBe('1');

    replaceTabAtomically(workspaceManager, tabId, DASHBOARDS_APP.ID, LIBRARY_NAV_ITEM, p2);
    fixture.detectChanges();
    expect(textOf(fixture, 'emit-count')).toBe('1');

    replaceTabAtomically(workspaceManager, tabId, HOME_APP.ID, HOME_NAV_ITEM, p2);
    fixture.detectChanges();
    expect(textOf(fixture, 'emit-count')).toBe('2');
    expect(textOf(fixture, 'dashboard-param')).toBe(OTHER_DASHBOARD_ID);
  });

  it('skips transient empty params on plain tab return before savedQueryParams restoration', () => {
    const tabId = navigationService.OpenNavItem(HOME_APP.ID, HOME_NAV_ITEM, HOME_APP.GetColor());
    const params = { dashboard: DASHBOARD_ID };
    navigationService.UpdateTabQueryParams(tabId, params);
    const homeOwner = buildOwnerForTab(getTabOrThrow(workspaceManager, tabId));

    const fixture = TestBed.createComponent(TabQueryParamHostComponent);
    fixture.componentRef.setInput('TabId', tabId);
    fixture.componentRef.setInput('Owner', homeOwner);
    fixture.detectChanges();

    expect(textOf(fixture, 'emit-count')).toBe('1');
    expect(textOf(fixture, 'dashboard-param')).toBe(DASHBOARD_ID);

    // OpenNavItem reuses the tab and drops queryParams to empty {}.
    expect(navigationService.OpenNavItem(DASHBOARDS_APP.ID, LIBRARY_NAV_ITEM, DASHBOARDS_APP.GetColor())).toBe(tabId);
    expect(navigationService.OpenNavItem(HOME_APP.ID, HOME_NAV_ITEM, HOME_APP.GetColor())).toBe(tabId);
    fixture.detectChanges();

    // Transient empty {} must not overwrite the DOM or increment emit count.
    expect(textOf(fixture, 'emit-count')).toBe('1');
    expect(textOf(fixture, 'dashboard-param')).toBe(DASHBOARD_ID);

    // Restoring savedQueryParams keeps the DOM synced without any transient empty emission.
    workspaceManager.UpdateTabConfiguration(tabId, { queryParams: params });
    fixture.detectChanges();
    expect(textOf(fixture, 'dashboard-param')).toBe(DASHBOARD_ID);
    expect(fixture.componentInstance.History.some((entry) => Object.keys(entry).length === 0)).toBe(false);
  });

  it('deduplicates consecutive identical params for the same visible owner and emits on visible clear', () => {
    const tabId = navigationService.OpenNavItem(HOME_APP.ID, HOME_NAV_ITEM, HOME_APP.GetColor());
    const params = { dashboard: DASHBOARD_ID };
    navigationService.UpdateTabQueryParams(tabId, params);
    const homeOwner = buildOwnerForTab(getTabOrThrow(workspaceManager, tabId));

    const fixture = TestBed.createComponent(TabQueryParamHostComponent);
    fixture.componentRef.setInput('TabId', tabId);
    fixture.componentRef.setInput('Owner', homeOwner);
    fixture.detectChanges();

    expect(textOf(fixture, 'emit-count')).toBe('1');

    navigationService.UpdateTabQueryParams(tabId, params);
    workspaceManager.UpdateTabTitle(tabId, 'Home Renamed');
    fixture.detectChanges();
    expect(textOf(fixture, 'emit-count')).toBe('1');

    // Clearing params while visible must emit {} and clear the DOM.
    navigationService.UpdateTabQueryParams(tabId, { dashboard: null });
    fixture.detectChanges();
    expect(textOf(fixture, 'emit-count')).toBe('2');
    expect(textOf(fixture, 'dashboard-param')).toBe('');
    expect(textOf(fixture, 'all-keys')).toBe('');
  });

  it('preserves ownerless observer deduplication across A(P) -> B(P) -> A(P)', () => {
    const tabId = navigationService.OpenNavItem(HOME_APP.ID, HOME_NAV_ITEM, HOME_APP.GetColor());
    const params = { dashboard: DASHBOARD_ID };
    navigationService.UpdateTabQueryParams(tabId, params);

    const fixture = TestBed.createComponent(TabQueryParamHostComponent);
    fixture.componentRef.setInput('TabId', tabId);
    fixture.detectChanges();

    expect(textOf(fixture, 'emit-count')).toBe('1');

    replaceTabAtomically(workspaceManager, tabId, DASHBOARDS_APP.ID, LIBRARY_NAV_ITEM, params);
    replaceTabAtomically(workspaceManager, tabId, HOME_APP.ID, HOME_NAV_ITEM, params);
    fixture.detectChanges();

    expect(textOf(fixture, 'emit-count')).toBe('1');
    expect(textOf(fixture, 'dashboard-param')).toBe(DASHBOARD_ID);
  });

  it('isolates rendered params between two cached owners sharing one tab ID', () => {
    const tabId = navigationService.OpenNavItem(HOME_APP.ID, HOME_NAV_ITEM, HOME_APP.GetColor());
    const homeOwner = buildOwnerForTab(getTabOrThrow(workspaceManager, tabId));

    const homeFixture = TestBed.createComponent(TabQueryParamHostComponent);
    homeFixture.componentRef.setInput('TabId', tabId);
    homeFixture.componentRef.setInput('Owner', homeOwner);
    homeFixture.detectChanges();

    expect(navigationService.OpenNavItem(DASHBOARDS_APP.ID, LIBRARY_NAV_ITEM, DASHBOARDS_APP.GetColor())).toBe(tabId);
    const libraryOwner = buildOwnerForTab(getTabOrThrow(workspaceManager, tabId));

    const libraryFixture = TestBed.createComponent(TabQueryParamHostComponent);
    libraryFixture.componentRef.setInput('TabId', tabId);
    libraryFixture.componentRef.setInput('Owner', libraryOwner);
    libraryFixture.detectChanges();

    // Update params while Library is active — Home DOM must stay isolated.
    navigationService.UpdateTabQueryParams(tabId, { entity: 'MJ: AI Agents' });
    homeFixture.detectChanges();
    libraryFixture.detectChanges();
    expect(textOf(libraryFixture, 'entity-param')).toBe('MJ: AI Agents');
    expect(textOf(homeFixture, 'entity-param')).toBe('');

    // Return to Home and write Home's dashboard param — Library DOM must stay isolated.
    expect(navigationService.OpenNavItem(HOME_APP.ID, HOME_NAV_ITEM, HOME_APP.GetColor())).toBe(tabId);
    navigationService.UpdateTabQueryParams(tabId, { dashboard: DASHBOARD_ID });
    homeFixture.detectChanges();
    libraryFixture.detectChanges();
    expect(textOf(homeFixture, 'dashboard-param')).toBe(DASHBOARD_ID);
    expect(textOf(libraryFixture, 'dashboard-param')).toBe('');
  });

  it('drives BaseResourceComponent DOM via real ObserveTabQueryParams and blocks cross-resource leaks', () => {
    const tabId = navigationService.OpenNavItem(HOME_APP.ID, HOME_NAV_ITEM, HOME_APP.GetColor());
    const p1 = { dashboard: DASHBOARD_ID };
    const p2 = { dashboard: OTHER_DASHBOARD_ID };
    navigationService.UpdateTabQueryParams(tabId, p1);
    const homeOwner = buildOwnerForTab(getTabOrThrow(workspaceManager, tabId));

    const fixture = TestBed.createComponent(ProbeResourceComponent);
    fixture.componentInstance.Data = homeOwner;
    fixture.detectChanges();

    expect(textOf(fixture, 'delivery-count')).toBe('1');
    expect(textOf(fixture, 'last-source')).toBe('deeplink');
    expect(textOf(fixture, 'dashboard-param')).toBe(DASHBOARD_ID);

    // While the tab shows Library, Library params must never reach Home's BaseResourceComponent.
    replaceTabAtomically(workspaceManager, tabId, DASHBOARDS_APP.ID, LIBRARY_NAV_ITEM, p2);
    fixture.detectChanges();
    expect(textOf(fixture, 'delivery-count')).toBe('1');
    expect(textOf(fixture, 'dashboard-param')).toBe(DASHBOARD_ID);

    // Returning to Home with P2 delivers P2 through the real reactive stream.
    replaceTabAtomically(workspaceManager, tabId, HOME_APP.ID, HOME_NAV_ITEM, p2);
    fixture.detectChanges();
    expect(textOf(fixture, 'delivery-count')).toBe('2');
    expect(textOf(fixture, 'last-source')).toBe('popstate');
    expect(textOf(fixture, 'dashboard-param')).toBe(OTHER_DASHBOARD_ID);

    // Returning to Home with identical P2: ObserveTabQueryParams re-emits, while
    // BaseResourceComponent intentionally deduplicates overlapping deliveries via _lastDeliveredParamsKey.
    replaceTabAtomically(workspaceManager, tabId, DASHBOARDS_APP.ID, LIBRARY_NAV_ITEM, p2);
    replaceTabAtomically(workspaceManager, tabId, HOME_APP.ID, HOME_NAV_ITEM, p2);
    fixture.detectChanges();
    expect(textOf(fixture, 'delivery-count')).toBe('2');
    expect(textOf(fixture, 'dashboard-param')).toBe(OTHER_DASHBOARD_ID);
  });
});
