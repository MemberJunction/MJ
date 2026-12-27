import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { NavItem } from '@memberjunction/ng-base-application';
import { ScheduleLibraryWarmup } from './library-warmup';

vi.mock('@memberjunction/core-entities', () => ({
  MJEnvironmentEntityExtended: { DefaultEnvironmentID: 'default' },
}));

function fixture() {
  let user = { ID: 'viewer' } as UserInfo;
  const provider = { get CurrentUser() { return user; } } as IMetadataProvider;
  const item: NavItem = { Label: 'My files', DriverClass: 'ChatCollectionsResource' };
  const app = { Status: 'Active' as const, GetNavItems: vi.fn(async () => [item]) };
  const prewarm = vi.fn();
  return { app, provider, item, prewarm, switchUser: () => { user = { ID: 'other' } as UserInfo; } };
}

describe('Preparing Library after Chat opens', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('waits for idle and uses the configured environment independently of the label', async () => {
    const { app, provider, item, prewarm } = fixture();
    item.Configuration = { environmentId: 'configured' };
    ScheduleLibraryWarmup(provider, () => app, prewarm);
    expect(app.GetNavItems).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(prewarm).toHaveBeenCalledExactlyOnceWith('configured');
  });

  it('also recognizes LibraryResource in the default environment', async () => {
    const { app, provider, item, prewarm } = fixture();
    item.DriverClass = 'LibraryResource';
    ScheduleLibraryWarmup(provider, () => app, prewarm);
    await vi.runAllTimersAsync();
    expect(prewarm).toHaveBeenCalledExactlyOnceWith('default');
  });

  it('skips a restricted, disabled, missing or cancelled resource', async () => {
    const { app, provider, item, prewarm } = fixture();
    ScheduleLibraryWarmup(provider, () => null, prewarm);
    ScheduleLibraryWarmup(provider, () => ({ ...app, Status: 'Disabled' }), prewarm);
    ScheduleLibraryWarmup(provider, () => app, prewarm).unsubscribe();
    item.Status = 'Disabled';
    ScheduleLibraryWarmup(provider, () => app, prewarm);
    await vi.runAllTimersAsync();
    expect(app.GetNavItems).toHaveBeenCalledOnce();
    item.Status = 'Active';
    item.DriverClass = 'ChatConversationsResource';
    ScheduleLibraryWarmup(provider, () => app, prewarm);
    await vi.runAllTimersAsync();
    expect(prewarm).not.toHaveBeenCalled();
  });

  it.each(['login', 'app', 'teardown'])('rechecks %s after resolving dynamic navigation', async change => {
    const { app, provider, item, prewarm, switchUser } = fixture();
    let current: typeof app | null = app;
    const work = ScheduleLibraryWarmup(provider, () => current, prewarm);
    app.GetNavItems.mockImplementation(async () => {
      if (change === 'login') switchUser();
      if (change === 'app') current = null;
      if (change === 'teardown') work.unsubscribe();
      return [item];
    });
    await vi.runAllTimersAsync();
    expect(app.GetNavItems).toHaveBeenCalledOnce();
    expect(prewarm).not.toHaveBeenCalled();
  });
});
