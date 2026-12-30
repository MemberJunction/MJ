import '@angular/compiler';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CompositeKey, Metadata, RunView } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { BaseEntityRecordOpener, type NavigationService } from '@memberjunction/ng-shared';
import {
  INBOX_APPLICATION_ID,
  InboxMessageRecordOpener,
  InboxThreadRecordOpener,
  LoadInboxRecordOpeners,
} from '../Inbox/inbox-record-openers';

function createMockNavigationService(appId: string = INBOX_APPLICATION_ID): {
  nav: NavigationService;
  switchToApp: ReturnType<typeof vi.fn>;
} {
  const switchToApp = vi.fn(async () => true);
  const nav = {
    AppManager: {
      GetAppByPath: vi.fn((path: string) => (path === 'inbox' ? { ID: appId } : undefined)),
      GetAppByName: vi.fn((name: string) => (name === 'Inbox' ? { ID: appId } : undefined)),
    },
    SwitchToApp: switchToApp,
  } as unknown as NavigationService;
  return { nav, switchToApp };
}

describe('Unified Inbox built-in BaseEntityRecordOpeners', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    LoadInboxRecordOpeners();
  });

  it('registers InboxThreadRecordOpener and InboxMessageRecordOpener with priority 100 in ClassFactory', () => {
    const threadReg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseEntityRecordOpener, 'MJ: Inbox Threads');
    const messageReg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseEntityRecordOpener, 'MJ: Inbox Messages');

    expect(threadReg?.SubClass).toBe(InboxThreadRecordOpener);
    expect(threadReg?.Priority).toBe(100);
    expect(messageReg?.SubClass).toBe(InboxMessageRecordOpener);
    expect(messageReg?.Priority).toBe(100);
  });

  it('InboxThreadRecordOpener extracts ID and opens Unified Inbox zoomed to ?thread=<id>, clearing calendar/scheduling/channel params (H1)', async () => {
    const opener = new InboxThreadRecordOpener();
    const { nav, switchToApp } = createMockNavigationService();
    const key = CompositeKey.FromID('thr-999');

    expect(opener.CanOpen('MJ: Inbox Threads', key)).toBe(true);
    const handled = await opener.Open(nav, 'MJ: Inbox Threads', key);

    expect(handled).toBe(true);
    expect(switchToApp).toHaveBeenCalledWith(INBOX_APPLICATION_ID, 'Inbox', {
      view: null,
      schedView: null,
      channel: null,
      thread: 'thr-999',
    });
  });

  it('InboxThreadRecordOpener rejects empty, wrong-field, and multi-column composite keys (L3)', async () => {
    const opener = new InboxThreadRecordOpener();
    const { nav, switchToApp } = createMockNavigationService();
    const emptyKey = new CompositeKey([]);
    const wrongFieldKey = new CompositeKey([{ FieldName: 'ThreadID', Value: 'thr-1' }]);
    const compositeKey = new CompositeKey([
      { FieldName: 'ID', Value: 'thr-1' },
      { FieldName: 'TenantID', Value: 'ten-2' },
    ]);

    for (const badKey of [emptyKey, wrongFieldKey, compositeKey]) {
      expect(opener.CanOpen('MJ: Inbox Threads', badKey)).toBe(false);
      expect(await opener.Open(nav, 'MJ: Inbox Threads', badKey)).toBe(false);
    }
    expect(switchToApp).not.toHaveBeenCalled();
  });

  it('InboxMessageRecordOpener uses the originating metadata provider and clears conflicting view params (H1, M3)', async () => {
    const providerA = { Name: 'ProviderA' } as unknown as typeof Metadata.Provider;
    const providerB = { Name: 'ProviderB' } as unknown as typeof Metadata.Provider;
    const runViewA = vi.fn(async () => ({ Success: true, Results: [{ ThreadID: 'thr-from-A' }] }));
    const runViewB = vi.fn(async () => ({ Success: true, Results: [{ ThreadID: 'thr-from-B' }] }));

    vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation((p) =>
      ({ RunView: p === providerA ? runViewA : runViewB }) as unknown as RunView
    );
    vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(providerA);

    const opener = new InboxMessageRecordOpener();
    const { nav, switchToApp } = createMockNavigationService();

    // Non-default ProviderB resolves thread from ProviderB, not default ProviderA
    const handledB = await opener.Open(nav, 'MJ: Inbox Messages', CompositeKey.FromID('msg-77'), {
      Provider: providerB,
    });
    expect(handledB).toBe(true);
    expect(runViewB).toHaveBeenCalledWith({
      EntityName: 'MJ: Inbox Messages',
      Fields: ['ThreadID'],
      ExtraFilter: "ID='msg-77'",
      MaxRows: 1,
      ResultType: 'simple',
    });
    expect(runViewA).not.toHaveBeenCalled();
    expect(switchToApp).toHaveBeenCalledWith(INBOX_APPLICATION_ID, 'Inbox', {
      view: null,
      schedView: null,
      channel: null,
      thread: 'thr-from-B',
    });
  });

  it('InboxMessageRecordOpener suppresses navigation when CancelSignal is aborted mid-lookup (H2)', async () => {
    const ac = new AbortController();
    const runViewMock = vi.fn(async () => {
      ac.abort();
      return { Success: true, Results: [{ ThreadID: 'thr-stale' }] };
    });
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewMock } as unknown as RunView);
    vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({} as typeof Metadata.Provider);

    const opener = new InboxMessageRecordOpener();
    const { nav, switchToApp } = createMockNavigationService();
    const handled = await opener.Open(nav, 'MJ: Inbox Messages', CompositeKey.FromID('msg-stale'), {
      CancelSignal: ac.signal,
    });

    expect(handled).toBe(false);
    expect(switchToApp).not.toHaveBeenCalled();
  });

  it('InboxMessageRecordOpener falls back cleanly (returns false) when ThreadID is null or RunView is denied', async () => {
    const runViewMock = vi
      .fn()
      .mockResolvedValueOnce({ Success: true, Results: [{ ThreadID: null }] })
      .mockResolvedValueOnce({ Success: false, Results: [], ErrorMessage: 'Permission denied' });

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewMock,
    } as unknown as RunView);
    vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({} as typeof Metadata.Provider);

    const opener = new InboxMessageRecordOpener();
    const { nav, switchToApp } = createMockNavigationService();

    expect(await opener.Open(nav, 'MJ: Inbox Messages', CompositeKey.FromID('msg-null'))).toBe(false);
    expect(await opener.Open(nav, 'MJ: Inbox Messages', CompositeKey.FromID('msg-denied'))).toBe(false);
    expect(switchToApp).not.toHaveBeenCalled();
  });

  it('DataExplorerResourceComponent.OnOpenEntityRecord passes ForceEntityForm: true and Provider so raw table rows still open Entity Forms', async () => {
    const { DataExplorerResourceComponent } = await import('../DataExplorer/data-explorer-resource.component');
    const openEntityRecord = vi.fn();
    const dataExplorerProvider = { CurrentUser: { ID: 'user-data-explorer' } };
    const resource = Object.create(DataExplorerResourceComponent.prototype) as InstanceType<typeof DataExplorerResourceComponent>;
    Object.assign(resource as unknown as Record<string, unknown>, {
      Provider: dataExplorerProvider,
      navigationService: { OpenEntityRecord: openEntityRecord },
    });

    const pkey = CompositeKey.FromID('thr-raw-inspect');
    resource.OnOpenEntityRecord({ EntityName: 'MJ: Inbox Threads', RecordPKey: pkey });

    expect(openEntityRecord).toHaveBeenCalledWith('MJ: Inbox Threads', pkey, {
      ForceEntityForm: true,
      Provider: dataExplorerProvider,
    });
  });

  it('InboxMessageRecordOpener uses SearchResultMetadata ThreadID without issuing RunView (R2 M3)', async () => {
    const runViewSpy = vi.spyOn(RunView, 'FromMetadataProvider');
    const opener = new InboxMessageRecordOpener();
    const { nav, switchToApp } = createMockNavigationService();

    const handled = await opener.Open(nav, 'MJ: Inbox Messages', CompositeKey.FromID('msg-meta-1'), {
      SearchResultMetadata: JSON.stringify({ ThreadID: 'thr-from-metadata' }),
    });

    expect(handled).toBe(true);
    expect(runViewSpy).not.toHaveBeenCalled();
    expect(switchToApp).toHaveBeenCalledWith(INBOX_APPLICATION_ID, 'Inbox', {
      view: null,
      schedView: null,
      channel: null,
      thread: 'thr-from-metadata',
    });
  });

  it('FormBuilderResourceComponent forwards Provider on chat record opens and ForceEntityForm on preview record opens (R2 H2/M6)', async () => {
    const { FormBuilderResourceComponent } = await import('../FormBuilder/form-builder-resource.component');
    const provider = { CurrentUser: { ID: 'user-secondary' } };
    const openEntityRecord = vi.fn();
    const host = Object.create(FormBuilderResourceComponent.prototype) as InstanceType<typeof FormBuilderResourceComponent>;
    Object.assign(host as unknown as Record<string, unknown>, {
      Provider: provider,
      navigationService: { OpenEntityRecord: openEntityRecord },
      PreviewRecord: { PrimaryKey: CompositeKey.FromID('rec-preview') },
      PreviewRecordIsReal: true,
      TargetEntityName: 'MJ: Inbox Threads',
    });

    const chatKey = CompositeKey.FromID('msg-99');
    host.OnChatOpenEntityRecord({ entityName: 'MJ: Inbox Messages', compositeKey: chatKey });
    expect(openEntityRecord).toHaveBeenCalledWith('MJ: Inbox Messages', chatKey, { Provider: provider });

    openEntityRecord.mockClear();
    host.OpenPreviewRecord();
    expect(openEntityRecord).toHaveBeenCalledWith('MJ: Inbox Threads', CompositeKey.FromID('rec-preview'), {
      ForceEntityForm: true,
      Provider: provider,
    });
  });
});
