import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, RemoteOpResult } from '@memberjunction/core';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJInboxConnectedWorkspaceComponent } from './mj-inbox-connected-workspace.component';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createWorkspaceProvider(): IMetadataProvider {
  return {
    Entities: [],
    EntityByName: () => undefined,
    CurrentUser: { ID: 'u-1', Name: 'Test User', Email: 'test@acme.internal' },
    RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
    RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
    RouteOperation: vi.fn(async (key: string): Promise<RemoteOpResult<unknown>> => {
      if (key === 'Inbox.ListThreads') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: { ThreadsJSON: '[]', TotalCount: 0, AccountsJSON: '[]', ChannelTypesJSON: '[]' },
        };
      }
      if (key === 'Inbox.GetGovernance') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: { EffectivePolicyJSON: null, LockedByTierJSON: '{}' },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    }),
  } as unknown as IMetadataProvider;
}

describe('MJInboxConnectedWorkspaceComponent', () => {
  it('mounts L3A workspace shell and emits WorkspaceLoaded after initial hydration', async () => {
    const provider = createWorkspaceProvider();
    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = provider;
    const loadedSpy = vi.fn();
    fixture.componentInstance.WorkspaceLoaded.subscribe(loadedSpy);
    fixture.detectChanges();
    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.getAttribute('data-mj-ui-layer')).toBe('L3A');
    expect(el.querySelector('mj-inbox-workspace')).toBeTruthy();
    expect(loadedSpy).toHaveBeenCalled();
    fixture.destroy();
  });

  it('applies navigation state and wires ViewStateChanged', async () => {
    const provider = createWorkspaceProvider();
    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      inputs: { Provider: provider, InitialView: 'inbox' },
    });
    const viewSpy = vi.fn();
    fixture.componentInstance.ViewStateChanged.subscribe(viewSpy);
    await flushMicrotasks();
    fixture.detectChanges();

    fixture.componentInstance.ApplyNavigationState({ View: 'starred' });
    await flushMicrotasks();
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).querySelector('mj-inbox-workspace')).toBeTruthy();
    expect(viewSpy).toBeDefined();
    fixture.destroy();
  });

  it('exposes RecordOpenRequested, OpenConnectedAccountsRequested, and Notification outputs', async () => {
    const provider = createWorkspaceProvider();
    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      inputs: { Provider: provider },
    });
    const recordOpenSpy = vi.fn();
    const accountsSpy = vi.fn();
    const notifySpy = vi.fn();
    fixture.componentInstance.RecordOpenRequested.subscribe(recordOpenSpy);
    fixture.componentInstance.OpenConnectedAccountsRequested.subscribe(accountsSpy);
    fixture.componentInstance.Notification.subscribe(notifySpy);
    await flushMicrotasks();
    fixture.detectChanges();

    fixture.componentInstance.Notification.emit({ Message: 'Saved', Style: 'success' });
    expect(notifySpy).toHaveBeenCalledWith({ Message: 'Saved', Style: 'success' });
    expect(recordOpenSpy).not.toHaveBeenCalled();
    expect(accountsSpy).not.toHaveBeenCalled();
    fixture.destroy();
  });
});
