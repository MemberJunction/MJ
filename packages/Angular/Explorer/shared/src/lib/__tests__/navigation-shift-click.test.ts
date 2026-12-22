/**
 * Tests for NavigationService.ShiftClickOpensNewTab and protected shouldForceNewTab().
 */
import { describe, it, expect, vi } from 'vitest';
import { Subject } from 'rxjs';
import { WorkspaceStateManager, CreateDefaultWorkspaceConfiguration } from '@memberjunction/ng-base-application';
import type { NavItem } from '@memberjunction/ng-base-application';
import { NavigationService, type BeforeNavigateEvent } from '../navigation.service';
import type { NavigationOptions } from '../navigation.interfaces';

vi.mock(import('@angular/core'), async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    Directive:
      () =>
      <T>(target: T) =>
        target,
    Injectable:
      () =>
      <T>(target: T) =>
        target,
    inject: vi.fn(),
  };
});
vi.mock('@angular/router', () => ({}));
vi.mock('golden-layout', () => ({ VirtualLayout: class {} }));
vi.mock('@memberjunction/ng-base-types', () => ({ BaseAngularComponent: class {} }));
vi.mock('@memberjunction/core', () => ({
  BaseEntity: class {},
  Metadata: { Provider: undefined },
  CompositeKey: class {},
  StartupManager: { Instance: {} },
  LogError: vi.fn(),
  LogStatus: vi.fn(),
}));
vi.mock('@memberjunction/core-entities', () => ({
  ResourceData: class {},
  UserInfoEngine: { Instance: {} },
  DashboardEngine: { Instance: {} },
}));
vi.mock('@memberjunction/global', () => ({
  UUIDsEqual: (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase(),
  NormalizeUUID: (id: string) => id.toLowerCase(),
  GetGlobalObjectStore: () => ({}),
  MJGlobal: { Instance: {} },
  MJEventType: {},
}));

class TestNavigationService extends NavigationService {
  public TestShouldForceNewTab(options?: NavigationOptions): boolean {
    return this.shouldForceNewTab(options);
  }
}

const HOME_APP = {
  ID: 'A0000000-0000-4000-8000-00000000000A',
  Name: 'Home',
  GetColor: () => 'var(--mj-brand-primary)',
};

const NAV_ITEM: NavItem = { Label: 'Home', ResourceType: 'Custom', DriverClass: 'HomeDashboard', isDefault: true };

function createHarness(): {
  service: TestNavigationService;
  openTabSpy: ReturnType<typeof vi.spyOn>;
  openTabForcedSpy: ReturnType<typeof vi.spyOn>;
} {
  const manager = new WorkspaceStateManager();
  manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());
  const openTabSpy = vi.spyOn(manager, 'OpenTab');
  const openTabForcedSpy = vi.spyOn(manager, 'OpenTabForced');

  const service = Object.create(TestNavigationService.prototype) as TestNavigationService;
  Object.assign(service, {
    dashboardEditModeRequests: new Subject<string>(),
    beforeNavigate$: new Subject<BeforeNavigateEvent>(),
    workspaceManager: manager,
    appManager: {
      GetAppById: () => HOME_APP,
      GetAppByName: () => HOME_APP,
      GetActiveApp: () => HOME_APP,
    },
    shiftKeyPressed: true,
    ShiftClickOpensNewTab: true,
  });
  return { service, openTabSpy, openTabForcedSpy };
}

describe('NavigationService.ShiftClickOpensNewTab', () => {
  it('opens in a new tab on Shift-click when ShiftClickOpensNewTab is true (default)', () => {
    const { service, openTabForcedSpy, openTabSpy } = createHarness();
    expect(service.TestShouldForceNewTab()).toBe(true);

    service.OpenNavItem(HOME_APP.ID, NAV_ITEM, HOME_APP.GetColor());
    expect(openTabForcedSpy).toHaveBeenCalledTimes(1);
    expect(openTabSpy).not.toHaveBeenCalled();
  });

  it('navigates in place on Shift-click when ShiftClickOpensNewTab is false', () => {
    const { service, openTabForcedSpy, openTabSpy } = createHarness();
    service.ShiftClickOpensNewTab = false;
    expect(service.TestShouldForceNewTab()).toBe(false);

    service.OpenNavItem(HOME_APP.ID, NAV_ITEM, HOME_APP.GetColor());
    expect(openTabSpy).toHaveBeenCalledTimes(1);
    expect(openTabForcedSpy).not.toHaveBeenCalled();
  });

  it('explicit options.forceNewTab still wins even when ShiftClickOpensNewTab is false', () => {
    const { service, openTabForcedSpy } = createHarness();
    service.ShiftClickOpensNewTab = false;

    expect(service.TestShouldForceNewTab({ forceNewTab: true })).toBe(true);
    expect(service.TestShouldForceNewTab({ forceNewTab: false })).toBe(false);

    service.OpenNavItem(HOME_APP.ID, NAV_ITEM, HOME_APP.GetColor(), { forceNewTab: true });
    expect(openTabForcedSpy).toHaveBeenCalledTimes(1);
  });
});
