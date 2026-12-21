/**
 * Logic spec for the main layout's reload decision in `syncTabsWithConfiguration`.
 *
 * The sync runs on EVERY workspace configuration emission. After a save,
 * BaseResourceComponent.ResourceRecordSaved rewrites the live component's
 * `ResourceRecordID` to the URL-segment form ('ID|<UUID>', often uppercase from
 * SQL Server) while the tab keeps the bare id. Reading that as "content changed"
 * detaches and reattaches the same cached component, the reattach retitles the
 * tab, the retitle emits again, and the browser tab hangs.
 *
 * Node preset (not `.dom.test.ts`): the component is reached via Object.create,
 * as in dashboard-resource.component.test.ts.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@angular/core', () => ({
  Component: () => (target: Function) => target,
  ViewChild: () => () => undefined,
  Output: () => () => undefined,
  HostListener: () => () => undefined,
  EventEmitter: class { emit() {} },
  ElementRef: class {},
  ApplicationRef: class {},
  EnvironmentInjector: class {},
  ChangeDetectorRef: class {},
  ComponentRef: class {},
  ViewEncapsulation: { None: 0 },
  runInInjectionContext: vi.fn(),
  createComponent: vi.fn(),
  inject: vi.fn(() => ({})),
}));
vi.mock('@memberjunction/ng-base-application', () => ({
  GoldenLayoutManager: class {},
  WorkspaceStateManager: class {},
  ApplicationManager: class {},
}));
vi.mock('@memberjunction/global', () => ({ MJGlobal: { Instance: { ClassFactory: {} } } }));
vi.mock('@memberjunction/ng-shared', () => ({
  BaseResourceComponent: class {},
  HomeAppPinService: class {},
  NavigationService: class {},
}));
vi.mock('@memberjunction/core-entities', () => ({
  ResourceData: class {},
  MJResourceTypeEntity: class {},
  ResourcePermissionEngine: { Instance: {} },
}));
vi.mock('@memberjunction/core', () => ({
  BaseEntity: class {},
  Metadata: class {},
  LogError: vi.fn(),
}));
vi.mock('@memberjunction/ng-notifications', () => ({ MJNotificationService: class {} }));
vi.mock('@memberjunction/ng-base-types', () => ({ BaseAngularComponent: class {} }));
vi.mock('./component-cache-manager', () => ({ ComponentCacheManager: class {} }));

import { TabContainerComponent } from './tab-container.component';

/** The tab as the configuration now describes it. */
function tabFor(recordId: string) {
  return {
    id: 'tab-1',
    applicationId: 'app-1',
    title: `Deals - ${recordId}`,
    resourceRecordId: recordId,
    isPinned: false,
    configuration: { resourceType: 'Records', Entity: 'Deals', recordId },
  };
}

/** A main-layout tab container whose live component for tab-1 holds `boundRecordId`. */
function createHarness(boundRecordId: string) {
  const cleanupTabComponent = vi.fn();
  const loadTabContent = vi.fn(() => Promise.resolve());
  const component = Object.create(TabContainerComponent.prototype) as TabContainerComponent;
  const internals = component as unknown as Record<string, unknown>;
  const data = { ResourceType: 'Records', ResourceRecordID: boundRecordId, Configuration: { Entity: 'Deals', applicationId: 'app-1' } };
  internals['componentRefs'] = new Map([['tab-1', { instance: { Data: data } }]]);
  internals['layoutInitialized'] = true;
  internals['layoutManager'] = {
    IsInitialized: true,
    GetAllTabIds: () => ['tab-1'],
    RemoveTab: vi.fn(),
    MarkTabNotLoaded: vi.fn(),
    GetContainer: vi.fn(() => ({ element: {} })),
    UpdateTabStyle: vi.fn(),
    FocusTab: vi.fn(),
  };
  internals['workspaceManager'] = { GetConfiguration: () => ({ activeTabId: 'tab-1' }) };
  internals['appManager'] = { GetAppById: () => undefined };
  internals['cleanupTabComponent'] = cleanupTabComponent;
  internals['loadTabContent'] = loadTabContent;
  internals['updateTabDisplayName'] = vi.fn();
  const sync = (tab: ReturnType<typeof tabFor>) =>
    (component as unknown as { syncTabsWithConfiguration(t: unknown[]): void }).syncTabsWithConfiguration([tab]);
  return { sync, cleanupTabComponent, loadTabContent };
}

describe('TabContainerComponent.IsSameRecordId', () => {
  it('treats a single-field URL segment and its bare value as the same record', () => {
    expect(TabContainerComponent.IsSameRecordId('ID|rec-1', 'rec-1')).toBe(true);
    expect(TabContainerComponent.IsSameRecordId('rec-1', 'ID|rec-1')).toBe(true);
    expect(TabContainerComponent.IsSameRecordId(' ID|rec-1 ', 'rec-1')).toBe(true);
  });

  it('treats UUIDs differing only in case as the same record', () => {
    const lower = 'a1b2c3d4-e5f6-4789-abcd-0123456789ab';
    const upper = lower.toUpperCase();
    expect(TabContainerComponent.IsSameRecordId(`ID|${upper}`, lower)).toBe(true);
    expect(TabContainerComponent.IsSameRecordId(`ID|${upper}`, `ID|${lower}`)).toBe(true);
    expect(TabContainerComponent.IsSameRecordId(lower, upper)).toBe(true);
  });

  it('keeps different records different', () => {
    expect(TabContainerComponent.IsSameRecordId('ID|rec-1', 'rec-2')).toBe(false);
    expect(TabContainerComponent.IsSameRecordId('rec-1', '')).toBe(false);
    expect(TabContainerComponent.IsSameRecordId('rec-1', undefined)).toBe(false);
  });

  it('compares a key with more than one field as it is', () => {
    expect(TabContainerComponent.IsSameRecordId('OrderID|1||LineNo|3', 'OrderID|1||LineNo|3')).toBe(true);
    expect(TabContainerComponent.IsSameRecordId('OrderID|1||LineNo|3', '3')).toBe(false);
  });

  it('keeps two ids that both contain one | different when the text before it differs', () => {
    expect(TabContainerComponent.IsSameRecordId('search-foo|bar', 'search-baz|bar')).toBe(false);
    expect(TabContainerComponent.IsSameRecordId('ID|x', 'Name|x')).toBe(false);
  });
});

describe('main layout sync — record id rewritten by ResourceRecordSaved', () => {
  it('keeps the component when only the URL-segment form of the id differs', () => {
    const id = 'a1b2c3d4-e5f6-4789-abcd-0123456789ab';
    const h = createHarness(`ID|${id}`);
    h.sync(tabFor(id));
    expect(h.cleanupTabComponent).not.toHaveBeenCalled();
    expect(h.loadTabContent).not.toHaveBeenCalled();
  });

  it('keeps the component when SQL Server returned an uppercase UUID for a lowercase tab id', () => {
    const lower = 'a1b2c3d4-e5f6-4789-abcd-0123456789ab';
    const h = createHarness(`ID|${lower.toUpperCase()}`);
    h.sync(tabFor(lower));
    h.sync(tabFor(`ID|${lower}`));
    expect(h.cleanupTabComponent).not.toHaveBeenCalled();
    expect(h.loadTabContent).not.toHaveBeenCalled();
  });

  it('reloads when the tab now names a different record', () => {
    const h = createHarness('ID|rec-1');
    h.sync(tabFor('rec-2'));
    expect(h.cleanupTabComponent).toHaveBeenCalledWith('tab-1');
    expect(h.loadTabContent).toHaveBeenCalledTimes(1);
  });
});
