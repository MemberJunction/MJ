import '@angular/compiler';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BehaviorSubject } from 'rxjs';
import { RegisterClass } from '@memberjunction/global';
import { InstanceConfigEngine } from '@memberjunction/core-entities';
import { AppShellLayout, BaseApplication, WorkspaceConfiguration } from '@memberjunction/ng-base-application';
import { ShellComponent } from './shell.component';
import { AppShellContext, BaseAppShellRegion } from './app-shell-region';
import { ShellChromeFlags } from './shell-chrome-policy';
import { UNRESTRICTED_SHELL_CHROME_VISIBILITY } from './services/shell-chrome-policy.service';

@RegisterClass(BaseAppShellRegion, 'ShellAppLayoutTest.Top')
class ShellTestTopRegion extends BaseAppShellRegion {}

@RegisterClass(BaseAppShellRegion, 'ShellAppLayoutTest.Bottom')
class ShellTestBottomRegion extends BaseAppShellRegion {}

class StubLayoutApp extends BaseApplication {
  private readonly getLayout: () => Promise<AppShellLayout | null>;

  constructor(name: string, getLayout: () => Promise<AppShellLayout | null>) {
    super({ ID: `00000000-0000-0000-0000-00000000000${name.length}`, Name: name });
    this.getLayout = getLayout;
  }

  public override GetShellLayout(): Promise<AppShellLayout | null> {
    return this.getLayout();
  }

  public override async GetNavItems() {
    return [];
  }
}

interface ShellAppLayoutHarness {
  shell: ShellComponent;
  detectChanges: ReturnType<typeof vi.fn>;
  onAppSwitch: ReturnType<typeof vi.fn>;
  showNotifications: ReturnType<typeof vi.fn>;
  applyShellLayout: (app: BaseApplication | null, focusWasInChrome?: boolean) => Promise<void>;
}

function createHarness(options: {
  appSwitchingLocked?: boolean;
  notificationsEnabled?: boolean;
} = {}): ShellAppLayoutHarness {
  const shell = Object.create(ShellComponent.prototype) as ShellComponent;
  const detectChanges = vi.fn();
  const onAppSwitch = vi.fn().mockResolvedValue(undefined);
  const showNotifications = vi.fn();
  const config$ = new BehaviorSubject<WorkspaceConfiguration | null>(null);

  Reflect.set(shell, 'TopRegionType', null);
  Reflect.set(shell, 'BottomRegionType', null);
  Reflect.set(shell, 'TabStripHidden', false);
  Reflect.set(shell, 'shellLayoutGeneration', 0);
  Reflect.set(shell, 'pendingChromeFocusMove', false);
  Reflect.set(shell, 'regionNavState', null);
  Reflect.set(shell, 'regionContext', null);
  Reflect.set(shell, 'regionInputs', null);
  Reflect.set(shell, 'ActiveApp', null);
  Reflect.set(shell, 'Provider', null);
  Reflect.set(shell, 'userName', 'Ada Lovelace');
  Reflect.set(shell, 'UserEmail', 'ada@example.com');
  Reflect.set(shell, 'UserImageURL', '');
  Reflect.set(shell, 'UnreadNotificationCount', 0);
  Reflect.set(shell, 'MobileNavOpen', false);
  Reflect.set(shell, 'UserMenuVisible', false);
  Reflect.set(shell, 'NotificationsPopoverOpen', false);
  Reflect.set(shell, 'ActivityOpen', false);
  Reflect.set(shell, 'IsSearchOpen', false);
  Reflect.set(shell, '_chromeFlags', null);
  Reflect.set(shell, 'resolvedRecordOpenStyle', 'records');
  Reflect.set(shell, 'chromePolicy', { Resolve: (flags: ShellChromeFlags) => flags });
  Reflect.set(shell, 'authBase', {
    GetSessionScope: () => options.appSwitchingLocked ? { restrictedToApplicationId: 'locked-app-id' } : undefined,
  });
  Reflect.set(shell, 'shellChromePolicyService', {
    GetVisibility: () => ({
      ...UNRESTRICTED_SHELL_CHROME_VISIBILITY,
      showNotifications: options.notificationsEnabled ?? true,
    }),
  });
  Reflect.set(shell, 'workspaceManager', {
    Configuration: config$.asObservable(),
  });
  Reflect.set(shell, 'cdr', { detectChanges, markForCheck: vi.fn() });
  Reflect.set(shell, 'sharedService', null);
  Reflect.set(shell, 'OnAppSwitch', onAppSwitch);
  Reflect.set(shell, 'showNotifications', showNotifications);
  Reflect.set(shell, 'GetVisibleUserMenuElements', () => []);
  Reflect.set(shell, 'OnNavItemClick', vi.fn());
  Reflect.set(shell, 'OnHeaderSearchClick', vi.fn());
  Reflect.set(shell, 'OnUserMenuItemClick', vi.fn().mockResolvedValue(undefined));
  Reflect.set(shell, 'OnLogout', vi.fn().mockResolvedValue(undefined));

  Object.defineProperty(shell, 'ProviderToUse', { get: () => null, configurable: true });

  const applyShellLayout = (app: BaseApplication | null, focusWasInChrome = false) =>
    (Reflect.get(shell, 'applyShellLayout') as (a: BaseApplication | null, f?: boolean) => Promise<void>).call(shell, app, focusWasInChrome);

  return { shell, detectChanges, onAppSwitch, showNotifications, applyShellLayout };
}

describe('ShellComponent per-app shell layout', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('leaves both region types null and TabStripHidden false for a stock application', async () => {
    const { shell, detectChanges, applyShellLayout } = createHarness();
    const stockApp = new StubLayoutApp('Stock', async () => null);

    await applyShellLayout(stockApp);

    expect(shell.TopRegionType).toBeNull();
    expect(shell.BottomRegionType).toBeNull();
    expect(shell.TabStripHidden).toBe(false);
    expect(detectChanges).not.toHaveBeenCalled();
  });

  it('sets region types and TabStripHidden for an application with a layout', async () => {
    const { shell, detectChanges, applyShellLayout } = createHarness();
    const customApp = new StubLayoutApp('Custom', async () => ({
      TopRegion: 'ShellAppLayoutTest.Top',
      BottomRegion: 'ShellAppLayoutTest.Bottom',
      TabStrip: 'hidden',
    }));

    await applyShellLayout(customApp);

    expect(shell.TopRegionType).toBe(ShellTestTopRegion);
    expect(shell.BottomRegionType).toBe(ShellTestBottomRegion);
    expect(shell.TabStripHidden).toBe(true);
    expect(detectChanges).toHaveBeenCalled();
  });

  it('triggers change detection when only TabStripHidden changes on a stock-header application', async () => {
    const { shell, detectChanges, applyShellLayout } = createHarness();
    const hiddenOnlyApp = new StubLayoutApp('HiddenOnly', async () => ({ TabStrip: 'hidden' }));

    await applyShellLayout(hiddenOnlyApp);

    expect(shell.TopRegionType).toBeNull();
    expect(shell.BottomRegionType).toBeNull();
    expect(shell.TabStripHidden).toBe(true);
    expect(detectChanges).toHaveBeenCalledTimes(1);
  });

  it('ignores a slower earlier applyShellLayout call that resolves after a later one', async () => {
    let resolveSlow!: (layout: AppShellLayout | null) => void;
    const slowApp = new StubLayoutApp('Slow', () => new Promise(resolve => { resolveSlow = resolve; }));
    const fastApp = new StubLayoutApp('Fast', async () => null);

    const { shell, applyShellLayout } = createHarness();

    const slowPromise = applyShellLayout(slowApp);
    await applyShellLayout(fastApp);

    resolveSlow({ TopRegion: 'ShellAppLayoutTest.Top', TabStrip: 'hidden' });
    await slowPromise;

    expect(shell.TopRegionType).toBeNull();
    expect(shell.BottomRegionType).toBeNull();
    expect(shell.TabStripHidden).toBe(false);
  });

  it('closes stock header surfaces when switching from stock to a top region', async () => {
    const { shell, applyShellLayout } = createHarness();
    shell.MobileNavOpen = true;
    shell.UserMenuVisible = true;
    shell.NotificationsPopoverOpen = true;
    shell.ActivityOpen = true;
    shell.IsSearchOpen = true;

    const customApp = new StubLayoutApp('Custom', async () => ({
      TopRegion: 'ShellAppLayoutTest.Top',
    }));
    await applyShellLayout(customApp);

    expect(shell.MobileNavOpen).toBe(false);
    expect(shell.UserMenuVisible).toBe(false);
    expect(shell.NotificationsPopoverOpen).toBe(false);
    expect(shell.ActivityOpen).toBe(false);
    expect(shell.IsSearchOpen).toBe(false);
  });

  it('memoizes RegionInputs until a context value changes and returns undefined without a region', () => {
    vi.spyOn(InstanceConfigEngine.Instance, 'Get').mockReturnValue(undefined);
    vi.spyOn(InstanceConfigEngine.Instance, 'GetBoolean').mockImplementation((_k, def) => def ?? true);

    const { shell } = createHarness();
    const app = new StubLayoutApp('Custom', async () => null);
    shell.ActiveApp = app;

    // No region mounted -> undefined.
    expect(shell.RegionInputs).toBeUndefined();

    // Mount top region -> memoized across consecutive reads even while ChromeFlags returns fresh objects.
    shell.TopRegionType = ShellTestTopRegion;
    const first = shell.RegionInputs;
    const second = shell.RegionInputs;
    expect(first).toBeDefined();
    expect(second).toBe(first);

    // Changing UnreadNotificationCount produces a new inputs object with a new Shell context.
    shell.UnreadNotificationCount = 5;
    const third = shell.RegionInputs;
    expect(third).toBeDefined();
    expect(third).not.toBe(first);
    expect((third!['Shell'] as AppShellContext).UnreadNotificationCount).toBe(5);
  });

  it('does not call OnAppSwitch from SwitchToApp when the session is application-locked', async () => {
    vi.spyOn(InstanceConfigEngine.Instance, 'Get').mockReturnValue(undefined);
    vi.spyOn(InstanceConfigEngine.Instance, 'GetBoolean').mockImplementation((_k, def) => def ?? true);

    const { shell, onAppSwitch } = createHarness({ appSwitchingLocked: true });
    shell.ActiveApp = new StubLayoutApp('Locked', async () => null);
    shell.TopRegionType = ShellTestTopRegion;

    const ctx = shell.RegionInputs!['Shell'] as AppShellContext;
    expect(ctx.CanSwitchApps).toBe(false);
    await ctx.SwitchToApp('other-app-id');
    expect(onAppSwitch).not.toHaveBeenCalled();
  });

  it('does nothing in OpenNotifications when ChromeFlags.notifications is false', () => {
    vi.spyOn(InstanceConfigEngine.Instance, 'Get').mockReturnValue(undefined);
    vi.spyOn(InstanceConfigEngine.Instance, 'GetBoolean').mockImplementation((_k, def) => def ?? true);

    const { shell, showNotifications } = createHarness({ notificationsEnabled: false });
    shell.ActiveApp = new StubLayoutApp('Quiet', async () => null);
    shell.TopRegionType = ShellTestTopRegion;

    const ctx = shell.RegionInputs!['Shell'] as AppShellContext;
    expect(ctx.ChromeFlags.notifications).toBe(false);
    ctx.OpenNotifications();
    expect(showNotifications).not.toHaveBeenCalled();
  });

  it('moves focus to #mj-main-content when chrome swaps after focus was captured in chrome or pending from OnAppSwitch', async () => {
    const focusMain = vi.fn();
    vi.stubGlobal('document', {
      activeElement: null,
      getElementById: (id: string) => (id === 'mj-main-content' ? { focus: focusMain } : null),
      querySelector: () => null,
    });

    const { shell, applyShellLayout } = createHarness();
    const customApp = new StubLayoutApp('Custom', async () => ({ TopRegion: 'ShellAppLayoutTest.Top' }));

    // Case 1: focus was captured before recomputeNavBarApps/detectChanges removed the button.
    await applyShellLayout(customApp, true);
    expect(focusMain).toHaveBeenCalledTimes(1);

    // Case 2: pendingChromeFocusMove set by OnAppSwitch (e.g. AppSwitcher closed launcher modal).
    Reflect.set(shell, 'pendingChromeFocusMove', true);
    const stockApp = new StubLayoutApp('Stock', async () => null);
    await applyShellLayout(stockApp, false);
    expect(focusMain).toHaveBeenCalledTimes(2);
    expect(Reflect.get(shell, 'pendingChromeFocusMove')).toBe(false);

    vi.unstubAllGlobals();
  });

  it('discards an in-flight applyShellLayout that resolves after ngOnDestroy without leaking a nav state or calling detectChanges', async () => {
    let resolveLayout!: (layout: AppShellLayout | null) => void;
    const slowApp = new StubLayoutApp('SlowDestroy', () => new Promise(resolve => { resolveLayout = resolve; }));

    const { shell, detectChanges, applyShellLayout } = createHarness();
    // Seed minimal fields ngOnDestroy touches.
    Reflect.set(shell, 'stopLoadingAnimation', vi.fn());
    Reflect.set(shell, 'subscriptions', []);
    Reflect.set(shell, 'layoutManager', { Destroy: vi.fn() });
    Reflect.set(shell, 'userMenu', null);
    Reflect.set(shell, 'destroy$', { next: vi.fn(), complete: vi.fn() });

    const inFlight = applyShellLayout(slowApp);
    shell.ngOnDestroy();

    resolveLayout({ TopRegion: 'ShellAppLayoutTest.Top', TabStrip: 'hidden' });
    await inFlight;

    expect(shell.TopRegionType).toBeNull();
    expect(shell.TabStripHidden).toBe(false);
    expect(Reflect.get(shell, 'regionNavState')).toBeNull();
    expect(detectChanges).not.toHaveBeenCalled();
  });
});
