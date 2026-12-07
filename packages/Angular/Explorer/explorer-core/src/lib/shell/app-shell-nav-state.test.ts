import { describe, expect, it, vi } from 'vitest';
import { BehaviorSubject } from 'rxjs';
import {
  BaseApplication,
  CreateDefaultWorkspaceConfiguration,
  NavItem,
  WorkspaceConfiguration,
  WorkspaceStateManager,
} from '@memberjunction/ng-base-application';
import { SharedService } from '@memberjunction/ng-shared';
import { AppShellNavState } from './app-shell-nav-state';

function makeConfig(activeAppId: string, driverClass: string): WorkspaceConfiguration {
  const base = CreateDefaultWorkspaceConfiguration();
  return {
    ...base,
    activeTabId: 'tab-1',
    tabs: [
      {
        id: 'tab-1',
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
    const { stub } = createWorkspaceStub(makeConfig(appId.toUpperCase(), 'CatalogDriver'));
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
    const app = new ControlledNavApp(appId, () => new Promise<NavItem[]>(resolve => {
      resolvePending = resolve;
    }));
    const { subject, stub } = createWorkspaceStub(makeConfig(appId, 'HomeDriver'));
    const onChanged = vi.fn();

    const state = new AppShellNavState(app, stub, null, onChanged);
    state.Start();
    state.Stop();

    // Late resolution of the call started before Stop must not fire onChanged.
    resolvePending([{ Label: 'Home', DriverClass: 'HomeDriver' }]);
    await Promise.resolve();
    await Promise.resolve();
    expect(onChanged).not.toHaveBeenCalled();

    // Subsequent configuration emissions must not trigger new refreshes.
    subject.next(makeConfig(appId, 'HomeDriver'));
    await Promise.resolve();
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
});
