import '@angular/compiler';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as MJCore from '@memberjunction/core';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import { AppShellLayout, BaseApplication } from '@memberjunction/ng-base-application';
import { BaseAppShellRegion } from './app-shell-region';
import { ResolveAppShellLayout, STOCK_APP_SHELL_LAYOUT } from './app-shell-layout-resolver';

@RegisterClass(BaseAppShellRegion, 'AppShellResolverTest.Top')
class TestTopRegion extends BaseAppShellRegion {}

@RegisterClass(BaseAppShellRegion, 'AppShellResolverTest.Bottom')
class TestBottomRegion extends BaseAppShellRegion {}

@RegisterClass(BaseAppShellRegion, 'AppShellResolverTest.Override')
class InitialOverrideRegion extends BaseAppShellRegion {}

@RegisterClass(BaseAppShellRegion, 'AppShellResolverTest.Override')
class WinningOverrideRegion extends BaseAppShellRegion {}

class LayoutApp extends BaseApplication {
  private readonly layout: AppShellLayout | null;

  constructor(name: string, layout: AppShellLayout | null) {
    super({ ID: '00000000-0000-0000-0000-000000000001', Name: name });
    this.layout = layout;
  }

  public override async GetShellLayout(): Promise<AppShellLayout | null> {
    return this.layout;
  }
}

class ThrowingLayoutApp extends BaseApplication {
  constructor(name: string) {
    super({ ID: '00000000-0000-0000-0000-000000000002', Name: name });
  }

  public override async GetShellLayout(): Promise<AppShellLayout | null> {
    throw new Error('layout explosion');
  }
}

describe('ResolveAppShellLayout', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns stock layout for a null application', async () => {
    expect(await ResolveAppShellLayout(null)).toEqual(STOCK_APP_SHELL_LAYOUT);
  });

  it('returns stock layout when GetShellLayout returns null', async () => {
    const app = new LayoutApp('Stock App', null);
    expect(await ResolveAppShellLayout(app)).toEqual(STOCK_APP_SHELL_LAYOUT);
  });

  it('falls back to stock layout and logs once with the application name when GetShellLayout throws', async () => {
    const logSpy = vi.spyOn(MJCore, 'LogError').mockImplementation(() => {});
    const app = new ThrowingLayoutApp('Broken Portal');

    const resolved = await ResolveAppShellLayout(app);

    expect(resolved).toEqual(STOCK_APP_SHELL_LAYOUT);
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(String(logSpy.mock.calls[0][0])).toContain('Broken Portal');
  });

  it('resolves registered top and bottom region keys to their classes', async () => {
    const app = new LayoutApp('Custom App', {
      TopRegion: 'AppShellResolverTest.Top',
      BottomRegion: 'AppShellResolverTest.Bottom',
    });

    const resolved = await ResolveAppShellLayout(app);

    expect(resolved.TopRegionType).toBe(TestTopRegion);
    expect(resolved.BottomRegionType).toBe(TestBottomRegion);
    expect(resolved.TabStripHidden).toBe(false);
  });

  it('falls back to null and logs for an unregistered key while still resolving the other slot', async () => {
    const logSpy = vi.spyOn(MJCore, 'LogError').mockImplementation(() => {});
    const app = new LayoutApp('Partial App', {
      TopRegion: 'AppShellResolverTest.DoesNotExist',
      BottomRegion: 'AppShellResolverTest.Bottom',
    });

    const resolved = await ResolveAppShellLayout(app);

    expect(resolved.TopRegionType).toBeNull();
    expect(resolved.BottomRegionType).toBe(TestBottomRegion);
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(String(logSpy.mock.calls[0][0])).toContain('Partial App');
    expect(String(logSpy.mock.calls[0][0])).toContain('AppShellResolverTest.DoesNotExist');
  });

  it('sets TabStripHidden only when TabStrip is hidden', async () => {
    const hidden = await ResolveAppShellLayout(new LayoutApp('Hidden App', { TabStrip: 'hidden' }));
    const workspace = await ResolveAppShellLayout(new LayoutApp('Workspace App', { TabStrip: 'workspace' }));
    const omitted = await ResolveAppShellLayout(new LayoutApp('Omitted App', {}));

    expect(hidden.TabStripHidden).toBe(true);
    expect(workspace.TabStripHidden).toBe(false);
    expect(omitted.TabStripHidden).toBe(false);
  });

  it('resolves to the latest registration when the same key is registered more than once', async () => {
    // Reference both classes so TypeScript keeps both registrations in scope.
    expect(InitialOverrideRegion).not.toBe(WinningOverrideRegion);
    expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseAppShellRegion, 'AppShellResolverTest.Override')?.SubClass).toBe(WinningOverrideRegion);

    const resolved = await ResolveAppShellLayout(new LayoutApp('Override App', {
      TopRegion: 'AppShellResolverTest.Override',
    }));

    expect(resolved.TopRegionType).toBe(WinningOverrideRegion);
  });

  it('resolves a region registered on demand by a ClassFactory lazy loader', async () => {
    class LazyLoadedRegion extends BaseAppShellRegion {}
    const lazyKey = 'AppShellResolverTest.LazyTop';

    expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseAppShellRegion, lazyKey)).toBeNull();

    MJGlobal.Instance.ClassFactory.RegisterLazyLoader(async (_baseName, key) => {
      if (key !== lazyKey) {
        return false;
      }
      MJGlobal.Instance.ClassFactory.Register(BaseAppShellRegion, LazyLoadedRegion, lazyKey);
      return true;
    });

    const resolved = await ResolveAppShellLayout(new LayoutApp('Lazy App', {
      TopRegion: lazyKey,
    }));

    expect(resolved.TopRegionType).toBe(LazyLoadedRegion);
  });
});
