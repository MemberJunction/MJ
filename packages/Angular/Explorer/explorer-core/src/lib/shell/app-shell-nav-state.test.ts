import { describe, expect, it, vi } from 'vitest';
import { BehaviorSubject } from 'rxjs';
import {
  BaseApplication,
  CreateDefaultWorkspaceConfiguration,
  DynamicNavItem,
  NavItem,
  WorkspaceConfiguration,
  WorkspaceStateManager,
} from '@memberjunction/ng-base-application';
import { SharedService } from '@memberjunction/ng-shared';
import { AppShellNavState } from './app-shell-nav-state';

function makeConfig(activeAppId: string, driverClass: string, tabId = 'tab-1'): WorkspaceConfiguration {
  const base = CreateDefaultWorkspaceConfiguration();
  return {
    ...base,
    activeTabId: tabId,
    tabs: [
      {
        id: tabId,
        applicationId: activeAppId,
        title: 'Tab 1',
        resourceTypeId: '',
        resourceRecordId: '',
        isPinned: false,
        sequence: 0,
        lastAccessedAt: '2026-01-01T00:00:00.000Z',
        configuration: { resourceType: 'Custom', driverClass },
      },
    ],
  };
}

function createWorkspaceStub(initial: WorkspaceConfiguration | null) {
  const subject = new BehaviorSubject<WorkspaceConfiguration | null>(initial);
  const stub = {
    Configuration: subject.asObservable(),
  } as unknown as WorkspaceStateManager;
  return { subject, stub };
}

class ControlledNavApp extends BaseApplication {
  private readonly loader: () => Promise<NavItem[]>;
  public WorkspaceManagerCalls = 0;
  public SharedServiceCalls = 0;

  constructor(id: string, loader: () => Promise<NavItem[]>) {
    super({ ID: id, Name: 'Controlled App' });
    this.loader = loader;
  }

  public SetWorkspaceManager(_manager: WorkspaceStateManager): void {
    this.WorkspaceManagerCalls++;
  }

  public SetSharedService(_service: SharedService): void {
    this.SharedServiceCalls++;
  }

  public override GetNavItems(): Promise<NavItem[]> {
    return this.loader();
  }
}

describe('AppShellNavState', () => {
  const appId = '11111111-1111-1111-1111-111111111111';
  const otherAppId = '22222222-2222-2222-2222-222222222222';

  it('filters out non-Active nav items and identifies the active item using case-insensitive UUID comparison', async () => {
    const items: NavItem[] = [
      { Label: 'Home', DriverClass: 'HomeDriver' },
      { Label: 'Catalog', DriverClass: 'CatalogDriver', Status: 'Active' },
      { Label: 'Draft', DriverClass: 'DraftDriver', Status: 'Pending' },
      { Label: 'Archived', DriverClass: 'ArchivedDriver', Status: 'Disabled' },
    ];
    const app = new ControlledNavApp(appId, async () => items);
    const { subject, stub } = createWorkspaceStub(makeConfig(appId.toUpperCase(), 'CatalogDriver'));
    const onChanged = vi.fn();

    const state = new AppShellNavState(app, stub, {} as SharedService, onChanged);
    state.Start();
    await Promise.resolve();
    await Promise.resolve();

    expect(state.NavItems.map(i => i.Label)).toEqual(['Home', 'Catalog']);
    expect(state.ActiveNavItem?.Label).toBe('Catalog');
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(app.WorkspaceManagerCalls).toBe(1);
    expect(app.SharedServiceCalls).toBe(1);

    // Subsequent refreshes must not re-inject services into the application.
    subject.next(makeConfig(appId.toUpperCase(), 'HomeDriver'));
    await Promise.resolve();
    await Promise.resolve();
    expect(app.WorkspaceManagerCalls).toBe(1);
    expect(app.SharedServiceCalls).toBe(1);

    state.Stop();
  });

  it('sets ActiveNavItem to null when the active tab belongs to another application', async () => {
    const items: NavItem[] = [{ Label: 'Home', DriverClass: 'HomeDriver' }];
    const app = new ControlledNavApp(appId, async () => items);
    const { stub } = createWorkspaceStub(makeConfig(otherAppId, 'HomeDriver'));
    const onChanged = vi.fn();

    const state = new AppShellNavState(app, stub, null, onChanged);
    state.Start();
    await Promise.resolve();
    await Promise.resolve();

    expect(state.NavItems.map(i => i.Label)).toEqual(['Home']);
    expect(state.ActiveNavItem).toBeNull();
    expect(app.SharedServiceCalls).toBe(0);

    state.Stop();
  });

  it('discards a slow GetNavItems result that resolves after a newer refresh', async () => {
    let resolveFirst!: (items: NavItem[]) => void;
    let resolveSecond!: (items: NavItem[]) => void;
    let callCount = 0;

    const app = new ControlledNavApp(appId, () => {
      callCount++;
      if (callCount === 1) {
        return new Promise<NavItem[]>(resolve => { resolveFirst = resolve; });
      }
      return new Promise<NavItem[]>(resolve => { resolveSecond = resolve; });
    });

    const { subject, stub } = createWorkspaceStub(makeConfig(appId, 'FirstDriver'));
    const onChanged = vi.fn();

    const state = new AppShellNavState(app, stub, null, onChanged);
    state.Start();

    // Trigger a second refresh before the first resolves.
    subject.next(makeConfig(appId, 'SecondDriver'));

    // Second resolves first.
    resolveSecond([{ Label: 'Second', DriverClass: 'SecondDriver' }]);
    await Promise.resolve();
    await Promise.resolve();

    expect(state.NavItems.map(i => i.Label)).toEqual(['Second']);
    expect(state.ActiveNavItem?.Label).toBe('Second');
    expect(onChanged).toHaveBeenCalledTimes(1);

    // First (stale) resolves later and must be discarded.
    resolveFirst([{ Label: 'First', DriverClass: 'FirstDriver' }]);
    await Promise.resolve();
    await Promise.resolve();

    expect(state.NavItems.map(i => i.Label)).toEqual(['Second']);
    expect(state.ActiveNavItem?.Label).toBe('Second');
    expect(onChanged).toHaveBeenCalledTimes(1);

    state.Stop();
  });

  it('unsubscribes on Stop and ignores a late in-flight result', async () => {
    let resolvePending!: (items: NavItem[]) => void;
    let getNavItemsCalls = 0;
    const app = new ControlledNavApp(appId, () => {
      getNavItemsCalls++;
      return new Promise<NavItem[]>(resolve => {
        resolvePending = resolve;
      });
    });
    const { subject, stub } = createWorkspaceStub(makeConfig(appId, 'HomeDriver'));
    const onChanged = vi.fn();

    const state = new AppShellNavState(app, stub, null, onChanged);
    state.Start();
    expect(getNavItemsCalls).toBe(1);
    state.Stop();

    // Late resolution of the call started before Stop must not fire onChanged.
    resolvePending([{ Label: 'Home', DriverClass: 'HomeDriver' }]);
    await Promise.resolve();
    await Promise.resolve();
    expect(onChanged).not.toHaveBeenCalled();

    // Subsequent configuration emissions must not trigger new GetNavItems calls or onChanged.
    subject.next(makeConfig(appId, 'HomeDriver'));
    await Promise.resolve();
    expect(getNavItemsCalls).toBe(1);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('retains the NavItems array reference and skips onChanged when a refresh returns identical items and active tab', async () => {
    let badgeCount = 1;
    const app = new ControlledNavApp(appId, async () => [
      { Label: 'Home', DriverClass: 'HomeDriver' },
      { Label: 'Inbox', DriverClass: 'InboxDriver', Badge: badgeCount },
    ]);
    const { subject, stub } = createWorkspaceStub(makeConfig(appId, 'HomeDriver'));
    const onChanged = vi.fn();

    const state = new AppShellNavState(app, stub, null, onChanged);
    state.Start();
    await Promise.resolve();
    await Promise.resolve();

    const initialItems = state.NavItems;
    const initialActive = state.ActiveNavItem;
    expect(onChanged).toHaveBeenCalledTimes(1);

    // Unrelated workspace emission (same active tab, fresh NavItem objects with same values):
    // must keep the same NavItems and ActiveNavItem references and not re-fire onChanged.
    subject.next(makeConfig(appId, 'HomeDriver'));
    await Promise.resolve();
    await Promise.resolve();

    expect(state.NavItems).toBe(initialItems);
    expect(state.ActiveNavItem).toBe(initialActive);
    expect(onChanged).toHaveBeenCalledTimes(1);

    // Active tab switches to Inbox while items stay identical:
    // NavItems keeps the same reference, ActiveNavItem updates, and onChanged fires once.
    subject.next(makeConfig(appId, 'InboxDriver'));
    await Promise.resolve();
    await Promise.resolve();

    expect(state.NavItems).toBe(initialItems);
    expect(state.ActiveNavItem?.Label).toBe('Inbox');
    expect(onChanged).toHaveBeenCalledTimes(2);

    // Item badge changes: NavItems gets a new array reference and onChanged fires.
    badgeCount = 4;
    subject.next(makeConfig(appId, 'InboxDriver'));
    await Promise.resolve();
    await Promise.resolve();

    expect(state.NavItems).not.toBe(initialItems);
    expect(state.NavItems[1].Badge).toBe(4);
    expect(state.ActiveNavItem).toBe(state.NavItems[1]);
    expect(onChanged).toHaveBeenCalledTimes(3);

    state.Stop();
  });

  it('replaces dynamic nav items unless the exact object reference is reused', async () => {
    const makeDynamic = (tabId: string, viewKey: string): DynamicNavItem => ({
      Label: 'Recent View',
      Icon: 'fa-solid fa-table',
      ResourceType: 'Lists',
      Configuration: { viewKey },
      isDynamic: true,
      isActiveMatch: (tab: unknown) => (tab as { id?: string })?.id === tabId,
    });

    let currentItem = makeDynamic('tab-1', 'first');
    const app = new ControlledNavApp(appId, async () => [currentItem]);
    const { subject, stub } = createWorkspaceStub(makeConfig(appId, 'AnyDriver', 'tab-1'));
    const onChanged = vi.fn();

    const state = new AppShellNavState(app, stub, null, onChanged);
    state.Start();
    await Promise.resolve();
    await Promise.resolve();

    const firstArray = state.NavItems;
    expect(state.ActiveNavItem).toBe(currentItem);
    expect(onChanged).toHaveBeenCalledTimes(1);

    // Returning the exact same dynamic object reference keeps the array and skips onChanged.
    subject.next(makeConfig(appId, 'AnyDriver', 'tab-1'));
    await Promise.resolve();
    await Promise.resolve();

    expect(state.NavItems).toBe(firstArray);
    expect(onChanged).toHaveBeenCalledTimes(1);

    // Replacing with a new dynamic item that has the same label/icon/resourceType but a new
    // tabId closure and Configuration must replace NavItems so aria-current and clicks stay fresh.
    currentItem = makeDynamic('tab-2', 'second');
    subject.next(makeConfig(appId, 'AnyDriver', 'tab-2'));
    await Promise.resolve();
    await Promise.resolve();

    expect(state.NavItems).not.toBe(firstArray);
    expect(state.NavItems[0]).toBe(currentItem);
    expect(state.NavItems[0].Configuration).toEqual({ viewKey: 'second' });
    expect(state.ActiveNavItem).toBe(currentItem);
    expect(onChanged).toHaveBeenCalledTimes(2);

    // Even without isDynamic: true, a fresh item with an isActiveMatch callback must not be reused.
    const callbackOnlyItem: DynamicNavItem = {
      Label: 'Recent View',
      Icon: 'fa-solid fa-table',
      ResourceType: 'Lists',
      Configuration: { viewKey: 'second' },
      isActiveMatch: (tab: unknown) => (tab as { id?: string })?.id === 'tab-3',
    };
    currentItem = callbackOnlyItem;
    subject.next(makeConfig(appId, 'AnyDriver', 'tab-3'));
    await Promise.resolve();
    await Promise.resolve();

    expect(state.NavItems[0]).toBe(callbackOnlyItem);
    expect(state.ActiveNavItem).toBe(callbackOnlyItem);
    expect(onChanged).toHaveBeenCalledTimes(3);

    // A fresh isDynamic: true item with no closure at all must still not reuse the old object.
    const flagOnlyFirst: DynamicNavItem = { Label: 'Dynamic Flag Only', DriverClass: 'AnyDriver', isDynamic: true };
    currentItem = flagOnlyFirst;
    subject.next(makeConfig(appId, 'AnyDriver', 'tab-4'));
    await Promise.resolve();
    await Promise.resolve();
    expect(state.NavItems[0]).toBe(flagOnlyFirst);
    expect(onChanged).toHaveBeenCalledTimes(4);

    const flagOnlySecond: DynamicNavItem = { Label: 'Dynamic Flag Only', DriverClass: 'AnyDriver', isDynamic: true };
    currentItem = flagOnlySecond;
    subject.next(makeConfig(appId, 'AnyDriver', 'tab-4'));
    await Promise.resolve();
    await Promise.resolve();
    expect(state.NavItems[0]).toBe(flagOnlySecond);
    expect(onChanged).toHaveBeenCalledTimes(5);

    state.Stop();
  });

  it('compares Configuration, queryParams, isDefault, and ClientTools on static nav items', async () => {
    let filterMode = 'open';
    let querySort = 'asc';
    let isDefault = true;
    let toolId = 'tool-1';

    const app = new ControlledNavApp(appId, async () => [
      {
        Label: 'Tasks',
        DriverClass: 'TasksDriver',
        isDefault,
        Configuration: { filter: { mode: filterMode }, tags: ['a', 'b'] },
        queryParams: { sort: querySort },
        ClientTools: [{ ToolDefinitionID: toolId, DefaultParams: { limit: 10 } }],
      },
    ]);
    const { subject, stub } = createWorkspaceStub(makeConfig(appId, 'TasksDriver'));
    const onChanged = vi.fn();

    const state = new AppShellNavState(app, stub, null, onChanged);
    state.Start();
    await Promise.resolve();
    await Promise.resolve();

    const initialItems = state.NavItems;
    expect(onChanged).toHaveBeenCalledTimes(1);

    // Structurally equal fresh objects keep the same array reference.
    subject.next(makeConfig(appId, 'TasksDriver'));
    await Promise.resolve();
    await Promise.resolve();
    expect(state.NavItems).toBe(initialItems);
    expect(onChanged).toHaveBeenCalledTimes(1);

    // Nested Configuration change updates NavItems.
    filterMode = 'closed';
    subject.next(makeConfig(appId, 'TasksDriver'));
    await Promise.resolve();
    await Promise.resolve();
    expect(state.NavItems).not.toBe(initialItems);
    expect(state.NavItems[0].Configuration).toEqual({ filter: { mode: 'closed' }, tags: ['a', 'b'] });
    expect(onChanged).toHaveBeenCalledTimes(2);

    // queryParams change updates NavItems.
    const afterConfig = state.NavItems;
    querySort = 'desc';
    subject.next(makeConfig(appId, 'TasksDriver'));
    await Promise.resolve();
    await Promise.resolve();
    expect(state.NavItems).not.toBe(afterConfig);
    expect(state.NavItems[0].queryParams).toEqual({ sort: 'desc' });
    expect(onChanged).toHaveBeenCalledTimes(3);

    // isDefault change updates NavItems.
    const afterQuery = state.NavItems;
    isDefault = false;
    subject.next(makeConfig(appId, 'TasksDriver'));
    await Promise.resolve();
    await Promise.resolve();
    expect(state.NavItems).not.toBe(afterQuery);
    expect(state.NavItems[0].isDefault).toBe(false);
    expect(onChanged).toHaveBeenCalledTimes(4);

    // ClientTools change updates NavItems.
    const afterDefault = state.NavItems;
    toolId = 'tool-2';
    subject.next(makeConfig(appId, 'TasksDriver'));
    await Promise.resolve();
    await Promise.resolve();
    expect(state.NavItems).not.toBe(afterDefault);
    expect(state.NavItems[0].ClientTools?.[0].ToolDefinitionID).toBe('tool-2');
    expect(onChanged).toHaveBeenCalledTimes(5);

    state.Stop();
  });

  it('handles circular references inside Configuration without throwing', async () => {
    const makeCircularConfig = () => {
      const cfg: Record<string, unknown> = { key: 'x' };
      cfg['self'] = cfg;
      return cfg;
    };
    const app = new ControlledNavApp(appId, async () => [
      { Label: 'Loop', DriverClass: 'LoopDriver', Configuration: makeCircularConfig() },
    ]);
    const { subject, stub } = createWorkspaceStub(makeConfig(appId, 'LoopDriver'));
    const onChanged = vi.fn();

    const state = new AppShellNavState(app, stub, null, onChanged);
    state.Start();
    await Promise.resolve();
    await Promise.resolve();

    const first = state.NavItems;
    subject.next(makeConfig(appId, 'LoopDriver'));
    await Promise.resolve();
    await Promise.resolve();

    expect(state.NavItems).not.toBe(first);
    expect(onChanged).toHaveBeenCalledTimes(2);

    state.Stop();
  });
});
