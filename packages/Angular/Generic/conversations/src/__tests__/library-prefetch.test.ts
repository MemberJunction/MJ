import '@angular/compiler';
import { BaseEntity, type IMetadataProvider, UserInfo } from '@memberjunction/core';
import { type MJEvent, MJEventType, MJGlobal } from '@memberjunction/global';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryPrefetchService } from '../lib/components/library/library-prefetch.service';
import * as data from '../lib/components/library/library-workspace-data';

const environment = 'aaaaaaaa-1111-4111-8111-111111111111';
const pageSize = data.DEFAULT_LIBRARY_PAGE_SIZE;
const page: data.InitialScopedWorkspaceLoadResult = {
  Scoped: { Artifacts: [], Versions: [], Collections: [], CollectionLinks: [], ArtifactPerms: [], CollectionPerms: [] },
  OwnedArtifactOffset: 0, DirectSharedArtifactOffset: 0, AllDirectSharedArtIds: [], TotalArtifactCount: 0,
  OwnedTotal: 0, OwnedArtNormIds: new Set(), CheckedDirectSharedNormIds: new Set(), RemainingPermOffsets: [],
};

function viewer(id = 'user-1', roles = ['role-1', 'role-2']): UserInfo {
  return new UserInfo(undefined, { ID: id, IsActive: true, UserRoles: roles.map(RoleID => ({ RoleID })) });
}

describe('LibraryPrefetchService', () => {
  let service: LibraryPrefetchService;
  let events: Subject<MJEvent>;
  let user: UserInfo;
  let provider: IMetadataProvider;
  const warm = () => service.Prewarm(provider, environment);
  const take = () => service.Take(provider, user, environment, pageSize);
  const signal = () => vi.mocked(data.LoadLibraryFirstPage).mock.calls[0][4];

  function holdRead(): () => void {
    let release!: () => void;
    const read = new Promise<typeof page>(resolve => { release = () => resolve(page); });
    vi.mocked(data.LoadLibraryFirstPage).mockReturnValueOnce(read);
    warm();
    return release;
  }

  function change(type: string, entityName: string): void {
    events.next({
      component: service, event: MJEventType.ComponentEvent, eventCode: BaseEntity.BaseEventCode,
      args: type === 'remote-invalidate' ? { type, entityName } : { type, baseEntity: { EntityInfo: { Name: entityName } } },
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    user = viewer();
    provider = { CurrentUser: user } as IMetadataProvider;
    events = new Subject<MJEvent>();
    vi.spyOn(MJGlobal.Instance, 'GetEventListener').mockReturnValue(events.asObservable());
    vi.spyOn(data, 'LoadLibraryFirstPage').mockResolvedValue(page);
    service = new LibraryPrefetchService();
  });

  afterEach(() => {
    service.ngOnDestroy();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('skips a redundant idle read while any restored Library is mounted', () => {
    const destroy: Array<() => void> = [];
    const register = () => service.RegisterWorkspace({
      destroyed: false,
      onDestroy: callback => {
        destroy.push(callback);
        return () => destroy.splice(destroy.indexOf(callback), 1);
      },
    });
    register();
    register();
    warm();
    destroy[0]();
    warm();
    expect(data.LoadLibraryFirstPage).not.toHaveBeenCalled();
    destroy[1]();
    warm();
    expect(data.LoadLibraryFirstPage).toHaveBeenCalledOnce();
  });

  it('shares a pending read and allows only one concurrent consumer to claim it', async () => {
    const release = holdRead();
    warm();
    const claims = Promise.all([take(), take()]);
    expect(data.LoadLibraryFirstPage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(data.LoadLibraryFirstPage).mock.calls[0][0].ProviderToUse).toBe(provider);
    expect(events.observed).toBe(true);
    release();
    expect(await claims).toEqual([page, null]);
    expect(events.observed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hands off a completed empty page once, regardless of role ordering and UUID case', async () => {
    warm();
    await Promise.resolve();
    user.UserRoles.reverse();
    service.Prewarm(provider, environment.toUpperCase());
    expect(data.LoadLibraryFirstPage).toHaveBeenCalledTimes(1);
    expect(await take()).toBe(page);
    expect(await take()).toBeNull();
  });

  it('expires a pending handoff and discards a late response', async () => {
    const release = holdRead();
    const result = take();
    vi.advanceTimersByTime(30_000);
    expect(signal()?.aborted).toBe(true);
    expect(events.observed).toBe(false);
    release();
    expect(await result).toBeNull();
  });

  it('unblocks a waiting view immediately when another scope replaces its pending page', async () => {
    const release = holdRead();
    const old = take();
    service.Prewarm(provider, 'replacement');
    expect(await old).toBeNull();
    expect(signal()?.aborted).toBe(true);
    release();
    expect(await service.Take(provider, user, 'replacement', pageSize)).toBe(page);
  });

  it('checks the deadline even if the timer has not run', async () => {
    warm();
    vi.setSystemTime(Date.now() + 30_001);
    expect(await take()).toBeNull();
  });

  it('releases a failed load so the next attempt can succeed', async () => {
    vi.mocked(data.LoadLibraryFirstPage).mockRejectedValueOnce(new Error('offline'));
    warm();
    expect(await take()).toBeNull();
    expect(events.observed).toBe(false);
    warm();
    expect(await take()).toBe(page);
    expect(data.LoadLibraryFirstPage).toHaveBeenCalledTimes(2);
  });

  it.each(['provider', 'viewer', 'roles', 'environment', 'page size'])('rejects a different %s', async mismatch => {
    warm();
    const result = await service.Take(
      mismatch === 'provider' ? new Proxy(provider, {}) : provider,
      mismatch === 'viewer' ? viewer('user-2') : mismatch === 'roles' ? viewer('user-1', ['role-1']) : user,
      mismatch === 'environment' ? 'other' : environment,
      mismatch === 'page size' ? pageSize + 1 : pageSize,
    );
    expect(result).toBeNull();
    expect(await take()).toBeNull();
  });

  it.each(['inactive', 'anonymous', 'scoped'])('does not prefetch for an %s principal', kind => {
    if (kind === 'inactive') user.IsActive = false;
    if (kind === 'anonymous') user.IsMagicLinkAnonymous = true;
    if (kind === 'scoped') user.MagicLinkScope = { ResourceID: 'shared' };
    warm();
    expect(data.LoadLibraryFirstPage).not.toHaveBeenCalled();
    expect(events.observed).toBe(false);
  });

  it('rejects an in-place tenant switch even when the user and roles stay the same', async () => {
    user.TenantContext = { TenantID: 'one', Source: 'header' };
    warm();
    user.TenantContext = { TenantID: 'two', Source: 'header' };
    expect(await take()).toBeNull();
  });

  it('checks the live provider user again after awaiting the page', async () => {
    const release = holdRead();
    const result = take();
    Object.assign(provider, { CurrentUser: viewer('user-2') });
    release();
    expect(await result).toBeNull();
  });

  it.each(['save', 'delete', 'graph_save', 'remote-invalidate'])('invalidates on %s during the read', async type => {
    const release = holdRead();
    const result = take();
    change(type, 'mj: ARTIFACT PERMISSIONS');
    expect(signal()?.aborted).toBe(true);
    expect(await result).toBeNull();
    release();
  });

  it.each([MJEventType.LoggedOut, MJEventType.LoggedIn, MJEventType.TenantChanged])('invalidates on %s', async event => {
    warm();
    events.next({ component: service, event, args: null });
    expect(await take()).toBeNull();
    expect(events.observed).toBe(false);
  });

  it('ignores unrelated mutations and read events', async () => {
    warm();
    change('save', 'MJ: Conversations');
    change('load_complete', 'MJ: Artifacts');
    expect(await take()).toBe(page);
  });

  it('aborts and releases the listener and timer on teardown', async () => {
    const release = holdRead();
    const result = take();
    service.ngOnDestroy();
    expect(signal()?.aborted).toBe(true);
    expect(events.observed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    release();
    expect(await result).toBeNull();
  });
});
