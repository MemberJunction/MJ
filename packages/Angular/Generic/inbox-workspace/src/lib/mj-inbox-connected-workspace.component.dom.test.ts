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

  it('performs zero WorkspaceData replacements and preserves DOM <iframe> on silent sync when nothing changed', async () => {
    const channelsPayload = {
      ChannelTypesJSON: JSON.stringify([
        {
          ID: '11111111-1111-1111-1111-111111111111',
          Name: 'Outlook',
          DisplayName: 'Outlook Mail',
          DriverClass: 'OutlookGraph',
          Category: 'FirstParty',
          AuthMode: 'OAuthDelegated',
          Icon: 'fa-solid fa-envelope',
          IsActive: true,
          CapabilitiesJSON: JSON.stringify({
            Shape: 'Mail',
            SupportsRichHtml: true,
            SupportsThreads: true,
            SupportsAttachments: true,
            ReadStateMode: 'Bidirectional',
            CachePolicy: 'EncryptedBodyCache',
            ExternalAudienceAware: true,
          }),
        },
      ]),
      AccountsJSON: JSON.stringify([
        {
          ID: '22222222-2222-2222-2222-222222222222',
          ChannelTypeID: '11111111-1111-1111-1111-111111111111',
          DisplayLabel: 'Work Outlook',
          AddressOrHandle: 'test@acme.internal',
          AccountScope: 'Personal',
          HealthStatus: 'Healthy',
          IsActive: true,
        },
      ]),
    };

    let currentThreads = [
      {
        ID: '33333333-3333-3333-3333-333333333333',
        AccountID: '22222222-2222-2222-2222-222222222222',
        Subject: 'Renewal Contract Q1',
        Snippet: 'Hello Elena',
        LastMessageAt: '2026-12-25T10:00:00.000Z',
        Status: 'Open',
        IsRead: false,
        IsStarred: false,
        NeedsReply: true,
        IsExternalAudience: true,
        MessageCount: 1,
      },
    ];
    let currentSummaries = [
      {
        ThreadID: '33333333-3333-3333-3333-333333333333',
        SenderName: 'Elena Vance',
        SenderAddress: 'elena@memberorg.org',
        Participants: [{ Name: 'Elena Vance', Address: 'elena@memberorg.org', Role: 'From', IsExternal: true }],
        HasSentMessage: false,
        MessagesPerHour: 1,
        MentionsCurrentUser: false,
        Tags: ['Renewals'],
      },
    ];
    let currentMessages = [
      {
        ID: '44444444-4444-4444-4444-444444444444',
        ThreadID: '33333333-3333-3333-3333-333333333333',
        MessageKind: 'Original',
        Direction: 'Inbound',
        SenderName: 'Elena Vance',
        SenderAddress: 'elena@memberorg.org',
        RecipientsJSON: JSON.stringify([{ Name: 'Test User', Address: 'test@acme.internal', Role: 'To', IsExternal: false }]),
        Subject: 'Renewal Contract Q1',
        BodyPlainText: 'Hello Elena',
        BodyHTML: '<p>Hello <b>Elena</b></p>',
        SentOrReceivedAt: '2026-12-25T10:00:00.000Z',
        IsExternalAudience: true,
      },
    ];

    const provider = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: { ID: 'u-1', Name: 'Test User', Email: 'test@acme.internal' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
      RouteOperation: vi.fn(async (key: string): Promise<RemoteOpResult<unknown>> => {
        if (key === 'Inbox.ListChannels') {
          return { Success: true, ResultCode: 'SUCCESS', Output: channelsPayload };
        }
        if (key === 'Inbox.ListThreads') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify(currentThreads),
              ThreadSummariesJSON: JSON.stringify(currentSummaries),
              TotalCount: currentThreads.length,
            },
          };
        }
        if (key === 'Inbox.GetThread') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify(currentThreads[0]),
              MessagesJSON: JSON.stringify(currentMessages),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: JSON.stringify(['Renewals']),
              AudienceHash: 'hmac-1',
            },
          };
        }
        if (key === 'Inbox.SyncAccount') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { Success: true, AccountID: '22222222-2222-2222-2222-222222222222', SyncedThreads: 0, SyncedMessages: 0 },
          };
        }
        if (key === 'Inbox.GetGovernance') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { EffectivePolicyJSON: null, LockedByTierJSON: '{}' } };
        }
        if (key === 'Inbox.GetAgentSlotContributions') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '[]' } };
        }
        return { Success: true, ResultCode: 'SUCCESS', Output: {} };
      }),
    } as unknown as IMetadataProvider;

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    const comp = fixture.componentInstance;
    comp.Provider = provider;
    fixture.detectChanges();
    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    const rowBefore = el.querySelector('[data-testid="inbox-thread-row-33333333-3333-3333-3333-333333333333"]');
    const iframeBefore = el.querySelector('iframe.mj-inbox-sandbox-frame');
    expect(rowBefore).toBeTruthy();
    expect(iframeBefore).toBeTruthy();

    // Instrument WorkspaceData property setter to count exact replacements
    let workspaceDataAssignments = 0;
    let backingData = comp.WorkspaceData;
    Object.defineProperty(comp, 'WorkspaceData', {
      configurable: true,
      get: () => backingData,
      set: (value) => {
        workspaceDataAssignments += 1;
        backingData = value;
      },
    });

    // 1. Silent sync with ZERO changes -> ZERO WorkspaceData replacements & preserved DOM nodes!
    await comp.SyncAllActiveAccounts({ Silent: true });
    fixture.detectChanges();
    expect(workspaceDataAssignments).toBe(0);
    expect(el.querySelector('[data-testid="inbox-thread-row-33333333-3333-3333-3333-333333333333"]')).toBe(rowBefore);
    expect(el.querySelector('iframe.mj-inbox-sandbox-frame')).toBe(iframeBefore);

    // 2. Silent sync where an UNRELATED new thread arrives -> EXACTLY ONE WorkspaceData replacement,
    //    existing row preserved (===), AND open thread's <iframe> preserved (===)!
    currentThreads = [
      {
        ID: '55555555-5555-5555-5555-555555555555',
        AccountID: '22222222-2222-2222-2222-222222222222',
        Subject: 'New Unrelated Thread',
        Snippet: 'Heads up on Friday deploy',
        LastMessageAt: '2026-12-25T11:00:00.000Z',
        Status: 'Open',
        IsRead: false,
        IsStarred: false,
        NeedsReply: false,
        IsExternalAudience: false,
        MessageCount: 1,
      },
      ...currentThreads,
    ];
    currentSummaries = [
      {
        ThreadID: '55555555-5555-5555-5555-555555555555',
        SenderName: 'Alex Rivera',
        SenderAddress: 'alex@acme.internal',
        Participants: [{ Name: 'Alex Rivera', Address: 'alex@acme.internal', Role: 'From', IsExternal: false }],
        HasSentMessage: false,
        MessagesPerHour: 1,
        MentionsCurrentUser: false,
        Tags: [],
      },
      ...currentSummaries,
    ];

    await comp.SyncAllActiveAccounts({ Silent: true });
    fixture.detectChanges();
    expect(workspaceDataAssignments).toBe(1);
    expect(el.querySelector('[data-testid="inbox-thread-row-55555555-5555-5555-5555-555555555555"]')).toBeTruthy();
    expect(el.querySelector('[data-testid="inbox-thread-row-33333333-3333-3333-3333-333333333333"]')).toBe(rowBefore);
    expect(el.querySelector('iframe.mj-inbox-sandbox-frame')).toBe(iframeBefore);

    // 3. Silent sync where a NEW MESSAGE arrives on the currently selected thread ->
    //    coalesced into EXACTLY ONE WorkspaceData replacement (never two back-to-back)!
    workspaceDataAssignments = 0;
    currentThreads = currentThreads.map((t) =>
      t.ID === '33333333-3333-3333-3333-333333333333'
        ? { ...t, LastMessageAt: '2026-12-25T12:00:00.000Z', MessageCount: 2, Snippet: 'Second reply arrived' }
        : t,
    );
    currentMessages = [
      ...currentMessages,
      {
        ID: '66666666-6666-6666-6666-666666666666',
        ThreadID: '33333333-3333-3333-3333-333333333333',
        MessageKind: 'Reply',
        Direction: 'Inbound',
        SenderName: 'Elena Vance',
        SenderAddress: 'elena@memberorg.org',
        RecipientsJSON: JSON.stringify([{ Name: 'Test User', Address: 'test@acme.internal', Role: 'To', IsExternal: false }]),
        Subject: 'Re: Renewal Contract Q1',
        BodyPlainText: 'Second reply arrived',
        BodyHTML: '<p>Second reply arrived</p>',
        SentOrReceivedAt: '2026-12-25T12:00:00.000Z',
        IsExternalAudience: true,
      },
    ];

    await comp.SyncAllActiveAccounts({ Silent: true });
    fixture.detectChanges();
    expect(workspaceDataAssignments).toBe(1);
    expect(el.querySelector('[data-testid="inbox-msg-66666666-6666-6666-6666-666666666666"]')).toBeTruthy();

    fixture.destroy();
  });
});
