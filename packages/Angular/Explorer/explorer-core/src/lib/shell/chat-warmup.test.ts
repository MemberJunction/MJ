import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { NavItem } from '@memberjunction/ng-base-application';
import { ScheduleChatWarmup } from './chat-warmup';

const warm = vi.hoisted(() => vi.fn());
vi.mock('@memberjunction/core-entities', () => ({
  ConversationEngine: { Instance: { PrewarmConversations: warm } },
  MJEnvironmentEntityExtended: { DefaultEnvironmentID: 'default' },
}));

function fixture() {
  let user = { ID: 'viewer' } as UserInfo;
  const provider = { get CurrentUser() { return user; } } as IMetadataProvider;
  const item: NavItem = { Label: 'Renamed', DriverClass: 'ChatConversationsResource' };
  const app = {
    Status: 'Active' as const,
    DefaultNavItems: JSON.stringify([item]),
    GetNavItems: vi.fn(async () => [item]),
  };
  const allowed = vi.fn(() => true);
  return { provider, item, app, allowed, changeUser: () => { user = { ID: 'other' } as UserInfo; } };
}

describe('Chat idle warmup', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', undefined);
    warm.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('defers until idle and warms the configured resource even when renamed', async () => {
    const { provider, item, app, allowed } = fixture();
    item.Configuration = { environmentId: 'custom' };
    const unrelated = { ...app, DefaultNavItems: '[]', GetNavItems: vi.fn() };
    ScheduleChatWarmup([unrelated, app], provider, allowed);
    expect(app.GetNavItems).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(unrelated.GetNavItems).not.toHaveBeenCalled();
    expect(warm).toHaveBeenCalledExactlyOnceWith('custom', provider.CurrentUser, provider);
  });

  it('skips missing apps, disabled resources, and restricted sessions', async () => {
    const { provider, item, app, allowed } = fixture();
    ScheduleChatWarmup([], provider, allowed);
    ScheduleChatWarmup([app], provider, () => false);
    ScheduleChatWarmup([{ ...app, Status: 'Disabled' }], provider, allowed);
    item.Status = 'Disabled';
    ScheduleChatWarmup([app], provider, allowed);
    await vi.runAllTimersAsync();
    expect(app.GetNavItems).toHaveBeenCalledTimes(1);
    expect(warm).not.toHaveBeenCalled();
  });

  it('cancels pending browser work when the shell closes', () => {
    const { provider, app, allowed } = fixture();
    const cancel = vi.fn();
    vi.stubGlobal('requestIdleCallback', vi.fn(() => 17));
    vi.stubGlobal('cancelIdleCallback', cancel);
    ScheduleChatWarmup([app], provider, allowed).unsubscribe();
    expect(cancel).toHaveBeenCalledWith(17);
    expect(warm).not.toHaveBeenCalled();
  });

  it.each(['login', 'restriction', 'app list'])('rechecks the %s while resolving dynamic navigation', async change => {
    const { provider, item, app, allowed, changeUser } = fixture();
    const pending = ScheduleChatWarmup([app], provider, allowed);
    app.GetNavItems.mockImplementation(async () => {
      if (change === 'login') changeUser();
      if (change === 'restriction') allowed.mockReturnValue(false);
      if (change === 'app list') pending.unsubscribe();
      return [item];
    });
    await vi.runAllTimersAsync();
    expect(app.GetNavItems).toHaveBeenCalledOnce();
    expect(warm).not.toHaveBeenCalled();
  });

  it('uses the default environment and contains transient startup failures', async () => {
    const { provider, app, allowed } = fixture();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    warm.mockRejectedValueOnce(new Error('offline'));
    ScheduleChatWarmup([app], provider, allowed);
    await vi.runAllTimersAsync();
    expect(warm).toHaveBeenCalledExactlyOnceWith('default', provider.CurrentUser, provider);
    expect(warn).toHaveBeenCalledOnce();
  });
});
