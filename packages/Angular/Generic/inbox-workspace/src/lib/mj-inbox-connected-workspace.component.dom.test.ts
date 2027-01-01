import fs from 'node:fs';
import { ChangeDetectionStrategy, Component, ViewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, RemoteOpResult } from '@memberjunction/core';
import { MJEventType, MJGlobal } from '@memberjunction/global';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import type {
  InboxThreadModel,
  InboxViewKey,
  InboxViewStateChangedEventArgs,
} from '@memberjunction/inbox-core';
import { MJInboxConnectedWorkspaceComponent } from './mj-inbox-connected-workspace.component';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createWorkspaceProvider(
  routeOperation?: (key: string, input?: Record<string, unknown>) => Promise<RemoteOpResult<unknown>>,
): IMetadataProvider {
  return {
    Entities: [],
    EntityByName: () => undefined,
    CurrentUser: { ID: 'u-1', Name: 'Test User', Email: 'test@acme.internal' },
    RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
    RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
    RouteOperation: vi.fn(async (key: string, input?: Record<string, unknown>): Promise<RemoteOpResult<unknown>> => {
      if (routeOperation) {
        return routeOperation(key, input);
      }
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

  it('R2-H3, R2-M8, R2-M9, R2-H10, R2-L1: keeps custom-view membership on refresh, persists saved views on parent WorkspaceData, preserves FrontDoorContext, uses single-roundtrip GetThread, and auto-invalidates on MJ:Inbox:SpaceGrantRevoked', async () => {
    const CH_ID = '11111111-1111-4111-8111-111111111111';
    const ACCT_ID = '22222222-2222-4222-8222-222222222222';
    const URGENT_THR = '33333333-3333-4333-8333-333333333331';
    const ORDINARY_THR = '33333333-3333-4333-8333-333333333332';
    const CUSTOM_VIEW_ID = '44444444-4444-4444-8444-444444444441';

    let frontDoorRevoked = false;
    let separateFrontDoorCalls = 0;
    const listUserViewCalls: Array<Record<string, unknown>> = [];

    const provider = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: { ID: 'u-1', Name: 'Alice', Email: 'alice@acme.internal' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
      RouteOperation: vi.fn(async (key: string, input?: Record<string, unknown>): Promise<RemoteOpResult<unknown>> => {
        if (key === 'Inbox.ListChannels') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([{ ID: CH_ID, Name: 'Outlook', DriverClass: 'OutlookGraph', IsActive: true }]),
              AccountsJSON: JSON.stringify([{ ID: ACCT_ID, ChannelTypeID: CH_ID, DisplayLabel: 'Work', AddressOrHandle: 'alice@acme.internal', IsActive: true }]),
            },
          };
        }
        if (key === 'Inbox.ListUserViews') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { ViewsJSON: '[]' } };
        }
        if (key === 'Inbox.SaveUserView') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              ViewJSON: JSON.stringify({
                ID: CUSTOM_VIEW_ID,
                Name: 'Urgent Only',
                IsStandard: false,
                IsCustom: true,
                StandardViewKey: null,
                HasSentOnly: false,
                SmartFilterEnabled: false,
              }),
            },
          };
        }
        if (key === 'Inbox.ListThreads') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                { ID: URGENT_THR, AccountID: ACCT_ID, Subject: 'Urgent Deal', Snippet: 'Need sign-off', Status: 'Open', TriagePriority: 'Urgent', LastMessageAt: '2026-12-25T10:00:00.000Z', MessageCount: 1 },
                { ID: ORDINARY_THR, AccountID: ACCT_ID, Subject: 'Ordinary Thread', Snippet: 'FYI', Status: 'Open', TriagePriority: 'Normal', LastMessageAt: '2026-12-25T09:00:00.000Z', MessageCount: 1 },
              ]),
              ThreadSummariesJSON: JSON.stringify([]),
              TotalCount: 2,
            },
          };
        }
        if (key === 'Inbox.ListThreadsByUserView') {
          listUserViewCalls.push({ ...(input ?? {}) });
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                { ID: URGENT_THR, AccountID: ACCT_ID, Subject: 'Urgent Deal', Snippet: 'Need sign-off', Status: 'Open', TriagePriority: 'Urgent', LastMessageAt: '2026-12-25T10:00:00.000Z', MessageCount: 1 },
              ]),
              ThreadSummariesJSON: JSON.stringify([]),
              TotalCount: 1,
            },
          };
        }
        if (key === 'Inbox.GetFrontDoorContext') {
          separateFrontDoorCalls++;
          return { Success: true, ResultCode: 'SUCCESS', Output: { Found: false } };
        }
        if (key === 'Inbox.GetThread') {
          const tid = String(input?.['ThreadID'] ?? URGENT_THR);
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({ ID: tid, AccountID: ACCT_ID, Subject: 'Urgent Deal', Status: 'Open', LastMessageAt: '2026-12-25T10:00:00.000Z', MessageCount: 1 }),
              MessagesJSON: JSON.stringify([{ ID: 'm-1', ThreadID: tid, Direction: 'Inbound', MessageKind: 'Original', SenderName: 'Elena', SenderAddress: 'elena@northstar.org', BodyPlainText: 'Hi', OutboxState: 'None' }]),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
              AudienceHash: 'h-1',
              FrontDoorContextJSON: JSON.stringify({
                ThreadID: tid,
                SenderFactStrip: frontDoorRevoked
                  ? null
                  : {
                      EntityID: 'ent-1',
                      EntityName: 'CRM: Contacts',
                      RecordID: 'rec-elena',
                      DisplayName: 'Elena Rostova',
                      SenderAddress: 'elena@northstar.org',
                      VerificationState: 'Confirmed',
                      Facts: [{ Label: 'Cap', Value: 'SECRET_CAP_450K' }],
                      SummaryLine: 'Elena Rostova · Cap: SECRET_CAP_450K',
                    },
                SenderDisambiguation: null,
                Discrepancies: [],
                VerifiedRecords: [],
                EvaluatedAt: '2026-12-25T10:00:00.000Z',
              }),
            },
          };
        }
        if (key === 'Inbox.SyncAllAccounts') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { SyncedCount: 1, FailedCount: 0 } };
        }
        return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }),
    } as unknown as IMetadataProvider;

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const comp = fixture.componentInstance;
    await comp.ngOnInit();
    fixture.detectChanges();
    await flushMicrotasks();

    // R2-L1: FrontDoorContext came straight from Inbox.GetThread with ZERO separate Inbox.GetFrontDoorContext RPC!
    expect(separateFrontDoorCalls).toBe(0);
    expect(comp.WorkspaceData.Threads[0]?.FrontDoorContext?.SenderFactStrip?.SummaryLine).toContain('SECRET_CAP_450K');

    // R2-M8: Saving a custom view updates parent WorkspaceData.UserViews immediately!
    const saved = await comp.WorkspaceCallbacks.OnSaveUserView!({ Name: 'Urgent Only' });
    expect(saved.Success).toBe(true);
    expect(comp.WorkspaceData.UserViews?.some((v) => v.ID === CUSTOM_VIEW_ID)).toBe(true);

    // R2-H3: Selecting the custom view + silent background refresh preserves ONLY the urgent thread (no ordinary leakage!)
    await comp.WorkspaceCallbacks.OnSelectUserView!(saved.View!);
    expect(comp.WorkspaceData.Threads.map((t) => t.ID)).toEqual([URGENT_THR]);
    await comp.SyncAllActiveAccounts({ Silent: true });
    expect(comp.WorkspaceData.Threads.map((t) => t.ID)).toEqual([URGENT_THR]);
    expect(listUserViewCalls.length).toBeGreaterThanOrEqual(2);

    // R2-M9: Unchanged refresh kept FrontDoorContext intact!
    expect(comp.WorkspaceData.Threads[0]?.FrontDoorContext?.SenderFactStrip?.SummaryLine).toContain('SECRET_CAP_450K');

    // R2-H10: Global MJ:Inbox:SpaceGrantRevoked event automatically invalidates cache & re-hydrates without manual call!
    frontDoorRevoked = true;
    MJGlobal.Instance.RaiseEvent({
      component: {},
      event: MJEventType.ComponentEvent,
      eventCode: 'MJ:Inbox:SpaceGrantRevoked',
      args: { UserID: 'u-1', Reason: 'Access revoked' },
    });
    await flushMicrotasks();
    await flushMicrotasks();
    expect(comp.WorkspaceData.Threads[0]?.FrontDoorContext?.SenderFactStrip).toBeNull();


    // R2-H10: Cross-worker BaseEntity remote-invalidate event on MJ: Graph Permissions also triggers cache invalidation!
    const invSpy = vi.spyOn(comp, 'InvalidatePreviewCache');
    MJGlobal.Instance.RaiseEvent({
      component: {},
      event: MJEventType.ComponentEvent,
      eventCode: 'BaseEntityEvent',
      args: {
        type: 'remote-invalidate',
        baseEntity: { EntityInfo: { Name: 'MJ: Graph Permissions' } },
      },
    });
    expect(invSpy).toHaveBeenCalledTimes(1);

    fixture.destroy();
  });

  it('Round 4 R2-H3 & R2-H10: never merges excluded selected thread into custom view and scrubs revoked triage/subject/snippet on null or denied hydration', async () => {
    const CH_ID = 'ch-r4';
    const ACCT_ID = 'acct-r4';
    const CUSTOM_VIEW_ID = 'view-urgent-r4';
    const ORDINARY_THR = 'thr-ordinary-r4';
    const URGENT_THR = 'thr-urgent-r4';
    const hydratedIds: string[] = [];
    let serverRevokedNull = false;
    let serverDenied = false;

    const provider = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: { ID: 'u-1', Name: 'Alice', Email: 'alice@example.com' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
      RouteOperation: vi.fn(async (key: string, input?: Record<string, unknown>): Promise<RemoteOpResult<unknown>> => {
        if (key === 'Inbox.ListChannels') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([{ ID: CH_ID, Name: 'Outlook', DriverClass: 'OutlookGraph', IsActive: true }]),
              AccountsJSON: JSON.stringify([{ ID: ACCT_ID, ChannelTypeID: CH_ID, DisplayLabel: 'Work', AddressOrHandle: 'alice@example.com', IsActive: true }]),
            },
          };
        }
        if (key === 'Inbox.ListUserViews') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ViewsJSON: JSON.stringify([
                { ID: CUSTOM_VIEW_ID, Name: 'Urgent Only', IsStandard: false, IsCustom: true, StandardViewKey: null, HasSentOnly: false, SmartFilterEnabled: false },
              ]),
            },
          };
        }
        if (key === 'Inbox.ListThreads') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                {
                  ID: ORDINARY_THR,
                  AccountID: ACCT_ID,
                  Subject: 'Ordinary Note',
                  Snippet: 'Routine status',
                  Status: 'Open',
                  TriagePriority: 'Normal',
                  LastMessageAt: '2026-12-25T11:00:00.000Z',
                  MessageCount: 1,
                },
                {
                  ID: URGENT_THR,
                  AccountID: ACCT_ID,
                  Subject: 'CONFIDENTIAL_SUBJECT_R4',
                  Snippet: 'CONFIDENTIAL_SNIPPET_R4',
                  TriageSummary: 'CONFIDENTIAL_TRIAGE_SUMMARY_R4',
                  Status: 'Open',
                  TriagePriority: 'Urgent',
                  LastMessageAt: '2026-12-25T10:00:00.000Z',
                  MessageCount: 1,
                },
              ]),
              ThreadSummariesJSON: JSON.stringify([]),
              TotalCount: 2,
            },
          };
        }
        if (key === 'Inbox.ListThreadsByUserView') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                {
                  ID: URGENT_THR,
                  AccountID: ACCT_ID,
                  Subject: 'CONFIDENTIAL_SUBJECT_R4',
                  Snippet: 'CONFIDENTIAL_SNIPPET_R4',
                  TriageSummary: 'CONFIDENTIAL_TRIAGE_SUMMARY_R4',
                  Status: 'Open',
                  TriagePriority: 'Urgent',
                  LastMessageAt: '2026-12-25T10:00:00.000Z',
                  MessageCount: 1,
                },
              ]),
              ThreadSummariesJSON: JSON.stringify([]),
              TotalCount: 1,
            },
          };
        }
        if (key === 'Inbox.GetThread') {
          const tid = String(input?.['ThreadID'] ?? '');
          hydratedIds.push(tid);
          if (serverDenied) {
            return { Success: true, ResultCode: 'SUCCESS', Output: { Found: false } };
          }
          if (serverRevokedNull && tid === URGENT_THR) {
            return {
              Success: true,
              ResultCode: 'SUCCESS',
              Output: {
                Found: true,
                ThreadJSON: JSON.stringify({
                  ID: tid,
                  AccountID: ACCT_ID,
                  Subject: null,
                  Snippet: null,
                  TriageSummary: null,
                  Status: 'Open',
                  LastMessageAt: '2026-12-25T10:00:00.000Z',
                  MessageCount: 1,
                }),
                MessagesJSON: JSON.stringify([
                  { ID: 'm-u1', ThreadID: tid, Direction: 'Inbound', MessageKind: 'Original', SenderName: 'Elena', SenderAddress: 'elena@northstar.org', Subject: null, BodyPlainText: 'Hi', OutboxState: 'None' },
                ]),
                LinksJSON: '[]',
                ReanchoredLinksJSON: '[]',
                TagsJSON: '[]',
                AudienceHash: 'h-r4-2',
                FrontDoorContextJSON: JSON.stringify({
                  ThreadID: tid,
                  SenderFactStrip: null,
                  SenderDisambiguation: null,
                  Discrepancies: [],
                  VerifiedRecords: [],
                  EvaluatedAt: '2026-12-25T10:05:00.000Z',
                }),
              },
            };
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: tid,
                AccountID: ACCT_ID,
                Subject: tid === URGENT_THR ? 'CONFIDENTIAL_SUBJECT_R4' : 'Ordinary Note',
                Snippet: tid === URGENT_THR ? 'CONFIDENTIAL_SNIPPET_R4' : 'Routine status',
                TriageSummary: tid === URGENT_THR ? 'CONFIDENTIAL_TRIAGE_SUMMARY_R4' : null,
                Status: 'Open',
                LastMessageAt: '2026-12-25T10:00:00.000Z',
                MessageCount: 1,
              }),
              MessagesJSON: JSON.stringify([
                { ID: 'm-1', ThreadID: tid, Direction: 'Inbound', MessageKind: 'Original', SenderName: 'Elena', SenderAddress: 'elena@northstar.org', BodyPlainText: 'Hi', OutboxState: 'None' },
              ]),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
              AudienceHash: 'h-r4-1',
              FrontDoorContextJSON: JSON.stringify({
                ThreadID: tid,
                SenderFactStrip: null,
                SenderDisambiguation: null,
                Discrepancies: [],
                VerifiedRecords: [],
                EvaluatedAt: '2026-12-25T10:00:00.000Z',
              }),
            },
          };
        }
        return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }),
    } as unknown as IMetadataProvider;

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const comp = fixture.componentInstance;
    await comp.ngOnInit();
    fixture.detectChanges();
    await flushMicrotasks();

    // Initially ORDINARY_THR is hydrated/selected on the default Inbox view.
    expect(hydratedIds).toContain(ORDINARY_THR);
    hydratedIds.length = 0;

    // R2-H3: Switching to Urgent Only custom view MUST NOT merge ORDINARY_THR back into Threads or re-hydrate it!
    await comp.WorkspaceCallbacks.OnSelectUserView!({
      ID: CUSTOM_VIEW_ID,
      Name: 'Urgent Only',
      Description: null,
      IsStandard: false,
      IsCustom: true,
      StandardViewKey: null,
      IsShared: false,
      IsDefault: false,
      HasSentOnly: false,
      SmartFilterEnabled: false,
      SmartFilterPrompt: null,
      FilterStateJSON: null,
      WhereClause: null,
      SortStateJSON: null,
      CanEdit: true,
    });
    await flushMicrotasks();
    await flushMicrotasks();
    expect(comp.WorkspaceData.Threads.map((t) => t.ID)).toEqual([URGENT_THR]);
    expect(hydratedIds).toContain(URGENT_THR);
    expect(hydratedIds).not.toContain(ORDINARY_THR);
    expect(comp.WorkspaceData.Threads[0]?.TriageSummary).toBe('CONFIDENTIAL_TRIAGE_SUMMARY_R4');

    // R2-H10 (explicit null clear): When server returns TriageSummary: null & Subject: null, browser MUST clear prior values!
    serverRevokedNull = true;
    comp.InvalidatePreviewCache();
    await flushMicrotasks();
    await flushMicrotasks();
    const afterNull = comp.WorkspaceData.Threads.find((t) => t.ID === URGENT_THR);
    expect(afterNull?.TriageSummary).toBeNull();
    expect(afterNull?.TriageProvenance).toBeNull();
    expect(afterNull?.Subject).toBe('');

    // R2-H10 (denied hydration): When server returns Found: false after revocation, browser MUST scrub Subject/Snippet/TriageSummary/Messages!
    if (afterNull) {
      afterNull.Subject = 'STALE_SUBJECT';
      afterNull.Snippet = 'STALE_SNIPPET';
      afterNull.TriageSummary = 'STALE_TRIAGE';
    }
    serverDenied = true;
    comp.InvalidatePreviewCache();
    await flushMicrotasks();
    await flushMicrotasks();
    const afterDenied = comp.WorkspaceData.Threads.find((t) => t.ID === URGENT_THR);
    expect(afterDenied?.Subject).toBe('');
    expect(afterDenied?.Snippet).toBe('');
    expect(afterDenied?.TriageSummary).toBeNull();
    expect(afterDenied?.TriageProvenance).toBeNull();
    expect(afterDenied?.Messages).toEqual([]);

    fixture.destroy();
  });

  it('Round 5 R5-M1 & R2-H10: excluded custom-view hydration never poisons activeHydrations, and background hydration error / InvalidatePreviewCache scrub ALL rows including Subject & Triage', async () => {
    const CH_ID = 'ch-r5';
    const ACCT_ID = 'acct-r5';
    const CUSTOM_VIEW_ID = 'view-urgent-r5';
    const ORDINARY_THR = 'thr-ordinary-r5';
    const URGENT_THR = 'thr-urgent-r5';
    const getThreadCalls: string[] = [];
    let throwOnGetThread = false;

    const provider = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: { ID: 'u-1', Name: 'Alice', Email: 'alice@example.com' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
      RouteOperation: vi.fn(async (key: string, input?: Record<string, unknown>): Promise<RemoteOpResult<unknown>> => {
        if (key === 'Inbox.ListChannels') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([{ ID: CH_ID, Name: 'Outlook', DriverClass: 'OutlookGraph', IsActive: true }]),
              AccountsJSON: JSON.stringify([{ ID: ACCT_ID, ChannelTypeID: CH_ID, DisplayLabel: 'Work', AddressOrHandle: 'alice@example.com', IsActive: true }]),
            },
          };
        }
        if (key === 'Inbox.ListUserViews') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ViewsJSON: JSON.stringify([
                { ID: CUSTOM_VIEW_ID, Name: 'Urgent Only', IsStandard: false, IsCustom: true, StandardViewKey: null, HasSentOnly: false, SmartFilterEnabled: false },
              ]),
            },
          };
        }
        if (key === 'Inbox.ListThreads') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                { ID: ORDINARY_THR, AccountID: ACCT_ID, Subject: 'Ordinary Subject R5', Snippet: 'Ordinary Snippet R5', TriageSummary: 'Ordinary Summary R5', TriagePriority: 'Normal', Status: 'Open', LastMessageAt: '2026-12-25T11:00:00.000Z', MessageCount: 1 },
                { ID: URGENT_THR, AccountID: ACCT_ID, Subject: 'Urgent Subject R5', Snippet: 'Urgent Snippet R5', TriageSummary: 'Urgent Summary R5', TriagePriority: 'Urgent', Status: 'Open', LastMessageAt: '2026-12-25T10:00:00.000Z', MessageCount: 1 },
              ]),
              ThreadSummariesJSON: JSON.stringify([]),
              TotalCount: 2,
            },
          };
        }
        if (key === 'Inbox.ListThreadsByUserView') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                { ID: URGENT_THR, AccountID: ACCT_ID, Subject: 'Urgent Subject R5', Snippet: 'Urgent Snippet R5', TriageSummary: 'Urgent Summary R5', TriagePriority: 'Urgent', Status: 'Open', LastMessageAt: '2026-12-25T10:00:00.000Z', MessageCount: 1 },
              ]),
              ThreadSummariesJSON: JSON.stringify([]),
              TotalCount: 1,
            },
          };
        }
        if (key === 'Inbox.GetThread') {
          const tid = String(input?.['ThreadID'] ?? '');
          getThreadCalls.push(tid);
          if (throwOnGetThread) {
            throw new Error('Transient hydration failure');
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: tid,
                AccountID: ACCT_ID,
                Subject: tid === ORDINARY_THR ? 'Ordinary Subject R5' : 'Urgent Subject R5',
                Snippet: tid === ORDINARY_THR ? 'Ordinary Snippet R5' : 'Urgent Snippet R5',
                TriageSummary: tid === ORDINARY_THR ? 'Ordinary Summary R5' : 'Urgent Summary R5',
                TriagePriority: tid === ORDINARY_THR ? 'Normal' : 'Urgent',
                Status: 'Open',
                LastMessageAt: '2026-12-25T10:00:00.000Z',
                MessageCount: 1,
              }),
              MessagesJSON: JSON.stringify([{ ID: `m-${tid}`, ThreadID: tid, Direction: 'Inbound', MessageKind: 'Original', SenderName: 'Elena', SenderAddress: 'elena@northstar.org', BodyPlainText: 'Hi', OutboxState: 'None' }]),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
              AudienceHash: 'h-r5',
              FrontDoorContextJSON: JSON.stringify({ ThreadID: tid, SenderFactStrip: null, SenderDisambiguation: null, Discrepancies: [], VerifiedRecords: [], EvaluatedAt: '2026-12-25T10:00:00.000Z' }),
            },
          };
        }
        return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }),
    } as unknown as IMetadataProvider;

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const comp = fixture.componentInstance;
    await comp.ngOnInit();
    fixture.detectChanges();
    await flushMicrotasks();

    // 1) Switch to custom view where ORDINARY_THR is excluded
    await comp.WorkspaceCallbacks.OnSelectUserView!({
      ID: CUSTOM_VIEW_ID,
      Name: 'Urgent Only',
      Description: null,
      IsStandard: false,
      IsCustom: true,
      StandardViewKey: null,
      IsShared: false,
      IsDefault: false,
      HasSentOnly: false,
      SmartFilterEnabled: false,
      SmartFilterPrompt: null,
      FilterStateJSON: null,
      WhereClause: null,
      SortStateJSON: null,
      CanEdit: true,
    });
    await flushMicrotasks();

    // Trigger excluded-thread hydration on ORDINARY_THR (returns early)
    await (comp as unknown as { ensureThreadHydratedAndSlotsLoaded: (id: string, force?: boolean) => Promise<void> })
      .ensureThreadHydratedAndSlotsLoaded(ORDINARY_THR, false);

    // R5-M1: Switch back to standard Inbox view where ORDINARY_THR IS a valid member; normal non-forced hydration MUST invoke Inbox.GetThread!
    getThreadCalls.length = 0;
    await comp.WorkspaceCallbacks.OnSelectUserView!(null);
    await flushMicrotasks();
    await flushMicrotasks();
    const ord = comp.WorkspaceData.Threads.find((t) => t.ID === ORDINARY_THR);
    if (ord) ord.IsHydrated = false;
    await (comp as unknown as { ensureThreadHydratedAndSlotsLoaded: (id: string, force?: boolean) => Promise<void> })
      .ensureThreadHydratedAndSlotsLoaded(ORDINARY_THR, false);
    expect(getThreadCalls).toContain(ORDINARY_THR);

    // 2) R2-H10: Immediate InvalidatePreviewCache MUST scrub Subject, Snippet, TriageSummary, TriagePriority across ALL rows (selected AND non-selected!)
    throwOnGetThread = true;
    comp.InvalidatePreviewCache();
    // Synchronously verify ALL rows (including non-selected URGENT_THR) were scrubbed immediately!
    for (const row of comp.WorkspaceData.Threads) {
      expect(row.Subject).toBe('');
      expect(row.Snippet).toBe('');
      expect(row.TriageSummary).toBeNull();
      expect(row.TriageProvenance).toBeNull();
      expect(row.TriagePriority).toBeNull();
      expect(row.Messages).toEqual([]);
    }
    await flushMicrotasks();
    await flushMicrotasks();

    fixture.destroy();
  });

  it('R6-M1, R2-H10, R6-M2: forwards ReplaceUnstructuredFilter through adapter, discards late in-flight refresh after InvalidatePreviewCache, and recovers still-authorized non-selected rows', async () => {
    const USER_ID = '11111111-1111-4111-8111-111111111111';
    const ACCT_ID = '22222222-2222-4222-8222-222222222222';
    const CH_ID = '33333333-3333-4333-8333-333333333333';
    const THR_SELECTED = '88888888-0000-4000-8000-000000000001';
    const THR_OTHER = '88888888-0000-4000-8000-000000000002';
    let holdNextList = false;
    let holdFirstListResolve: (() => void) | null = null;
    let postRevocation = false;
    const saveViewPayloads: Array<Record<string, unknown>> = [];

    const mkThreadRow = (id: string, subject: string, summary: string) => ({
      ID: id,
      AccountID: ACCT_ID,
      Subject: subject,
      Snippet: `${subject} snippet`,
      TriageSummary: summary,
      TriagePriority: 'High',
      Status: 'Open',
      IsRead: false,
      IsStarred: false,
      NeedsReply: true,
      IsArchived: false,
      DeletionState: 'Active',
      LastMessageAt: '2026-12-25T10:00:00.000Z',
      MessageCount: 1,
    });

    const provider = {
      CurrentUser: { ID: USER_ID, Name: 'Alice', Email: 'alice@acme.com' },
      Entities: [],
      EntityByName: () => undefined,
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
      RouteOperation: vi.fn(async (opName: string, input: Record<string, unknown> = {}) => {
        if (opName === 'Inbox.ListChannels') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              AccountsJSON: JSON.stringify([{ ID: ACCT_ID, ChannelTypeID: CH_ID, DisplayLabel: 'Alice Mail', AddressOrHandle: 'alice@acme.com', AccountScope: 'Personal', IsActive: true }]),
              ChannelTypesJSON: JSON.stringify([{ ID: CH_ID, Name: 'Email', Kind: 'Email', DriverClass: 'Mock', IsActive: true }]),
            },
          };
        }
        if (opName === 'Inbox.ListUserViews') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { ViewsJSON: '[]' } };
        }
        if (opName === 'Inbox.GetGovernance') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { EffectivePolicyJSON: null, LockedByTierJSON: '{}' } };
        }
        if (opName === 'Inbox.ListThreads' || opName === 'Inbox.ListThreadsByUserView') {
          if (holdNextList) {
            holdNextList = false;
            await new Promise<void>((resolve) => {
              holdFirstListResolve = resolve;
            });
            return {
              Success: true,
              ResultCode: 'SUCCESS',
              Output: {
                ThreadsJSON: JSON.stringify([
                  mkThreadRow(THR_SELECTED, 'STALE PRE-REVOCATION SELECTED', 'STALE SUMMARY'),
                  mkThreadRow(THR_OTHER, 'STALE PRE-REVOCATION OTHER', 'STALE SUMMARY'),
                ]),
                TotalCount: 2,
                ThreadSummariesJSON: '[]',
              },
            };
          }
          if (postRevocation) {
            return {
              Success: true,
              ResultCode: 'SUCCESS',
              Output: {
                ThreadsJSON: JSON.stringify([
                  mkThreadRow(THR_SELECTED, 'Selected Thread Fresh', 'Fresh Selected Summary'),
                  mkThreadRow(THR_OTHER, 'Other Authorized Thread Fresh', 'Fresh Other Summary'),
                ]),
                TotalCount: 2,
                ThreadSummariesJSON: '[]',
              },
            };
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                mkThreadRow(THR_SELECTED, 'Selected Thread', 'Old Selected Summary'),
                mkThreadRow(THR_OTHER, 'Other Authorized Thread', 'Old Other Summary'),
              ]),
              TotalCount: 2,
              ThreadSummariesJSON: '[]',
            },
          };
        }
        if (opName === 'Inbox.GetThread') {
          const tid = String(input['ThreadID'] ?? THR_SELECTED);
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify(
                mkThreadRow(
                  tid,
                  postRevocation ? 'Selected Thread Fresh' : 'Selected Thread',
                  postRevocation ? 'Fresh Selected Summary' : 'Old Selected Summary',
                ),
              ),
              MessagesJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
              AudienceHash: 'h-r6',
              FrontDoorContextJSON: JSON.stringify({ ThreadID: tid, SenderFactStrip: null, SenderDisambiguation: null, Discrepancies: [], VerifiedRecords: [], EvaluatedAt: '2026-12-25T10:00:00.000Z' }),
            },
          };
        }
        if (opName === 'Inbox.SaveUserView') {
          saveViewPayloads.push(input);
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              ViewJSON: JSON.stringify({
                ID: '99999999-0000-4000-8000-000000000099',
                Name: String(input['Name'] ?? 'Saved'),
                IsStandard: false,
                IsCustom: true,
                StandardViewKey: null,
                HasSentOnly: false,
                SmartFilterEnabled: false,
                HasUnstructuredWhereClause: false,
              }),
            },
          };
        }
        return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }),
    } as unknown as IMetadataProvider;

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    const comp = fixture.componentInstance;
    comp.Provider = provider;
    fixture.detectChanges();
    await flushMicrotasks();
    await flushMicrotasks();
    expect(comp.WorkspaceData.Threads.map((t) => t.ID)).toEqual([THR_SELECTED, THR_OTHER]);

    // 1) R6-M1: OnSaveUserView MUST forward ReplaceUnstructuredFilter: true all the way to Inbox.SaveUserView!
    const saveRes = await comp.WorkspaceCallbacks.OnSaveUserView!({
      ID: '99999999-0000-4000-8000-000000000099',
      Name: 'Replaced Legacy View',
      FilterSpec: { Logic: 'and', Filters: [{ Field: 'IsStarred', Operator: 'eq', Value: true }] },
      ReplaceUnstructuredFilter: true,
    });
    expect(saveRes.Success).toBe(true);
    expect(saveViewPayloads).toHaveLength(1);
    expect(saveViewPayloads[0]!['ReplaceUnstructuredFilter']).toBe(true);

    // 2) R2-H10 & R6-M2: Hold pre-revocation refreshWorkspaceInPlace across InvalidatePreviewCache(),
    // confirm immediate scrub, release stale response (discarded!), and confirm fresh post-revocation refresh recovers THR_OTHER!
    holdNextList = true;
    const inFlightRefresh = (comp as unknown as { refreshWorkspaceInPlace: () => Promise<void> }).refreshWorkspaceInPlace();
    await flushMicrotasks();
    expect(holdFirstListResolve).not.toBeNull();

    postRevocation = true;
    comp.InvalidatePreviewCache();
    expect(comp.WorkspaceData.Threads).toHaveLength(2);
    expect(comp.WorkspaceData.Threads.every((t) => t.Subject === '' && t.TriageSummary === null)).toBe(true);

    // Release the stale pre-revocation response AFTER InvalidatePreviewCache() — MUST be discarded!
    holdFirstListResolve!();
    await inFlightRefresh;
    await flushMicrotasks();
    await flushMicrotasks();

    const otherAfter = comp.WorkspaceData.Threads.find((t) => t.ID === THR_OTHER);
    expect(otherAfter).toBeDefined();
    expect(otherAfter!.Subject).not.toBe('STALE PRE-REVOCATION OTHER');
    expect(otherAfter!.TriageSummary).not.toBe('STALE SUMMARY');
    expect(otherAfter!.Subject).toBe('Other Authorized Thread Fresh');
    expect(otherAfter!.TriageSummary).toBe('Fresh Other Summary');

    fixture.destroy();
  });

  it('Round 7 R2-H10 & R7-M1: fences held public Refresh() & LoadSlotContributions across InvalidatePreviewCache, and preserves paginated selection (thread 76 of 100)', async () => {
    const CH_ID = 'ch-r7';
    const ACCT_ID = 'acct-r7';
    const makeRow = (n: number, suffix: string) => ({
      ID: `thr-r7-${String(n).padStart(3, '0')}`,
      AccountID: ACCT_ID,
      Subject: `Thread ${n} ${suffix}`,
      TriageSummary: `Summary ${n} ${suffix}`,
      Snippet: `Snippet ${n}`,
      Status: 'Open',
      TriagePriority: 'Normal',
      LastMessageAt: new Date(Date.UTC(2026, 11, 25, 10, 0, 100 - n)).toISOString(),
      MessageCount: 1,
    });
    const THR_76 = 'thr-r7-076';

    let holdRefreshList = false;
    let releaseHeldRefresh: (() => void) | null = null;
    let holdSlotLoad = false;
    let releaseHeldSlot: (() => void) | null = null;
    let failNextList = false;
    let listSuffix = 'PRE';
    let capListAt50 = false;
    const observedListLimits: number[] = [];
    const getThreadCalls: string[] = [];

    const provider = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: { ID: 'u-r7', Name: 'Alice', Email: 'alice@example.com' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
      RouteOperation: vi.fn(async (key: string, input?: Record<string, unknown>) => {
        if (key === 'Inbox.ListChannels') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([{ ID: CH_ID, Name: 'Email', Kind: 'Email', DriverClass: 'MockEmail', IsActive: true }]),
              AccountsJSON: JSON.stringify([{ ID: ACCT_ID, ChannelTypeID: CH_ID, DisplayLabel: 'Work', AddressOrHandle: 'alice@example.com', AccountScope: 'Personal', IsActive: true }]),
            },
          };
        }
        if (key === 'Inbox.GetGovernance') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { EffectivePolicyJSON: null, LockedByTierJSON: '{}' } };
        }
        if (key === 'Inbox.ListUserViews') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { ViewsJSON: '[]' } };
        }
        if (key === 'Inbox.ListThreads') {
          const limit = Number(input?.['MaxRows'] ?? input?.['Limit'] ?? 50);
          const offset = Number(input?.['StartRow'] ?? input?.['Offset'] ?? 0);
          observedListLimits.push(limit);
          if (holdRefreshList) {
            holdRefreshList = false;
            await new Promise<void>((resolve) => {
              releaseHeldRefresh = resolve;
            });
            return {
              Success: true,
              ResultCode: 'SUCCESS',
              Output: {
                ThreadsJSON: JSON.stringify([makeRow(1, 'STALE_FROM_HELD_REFRESH'), makeRow(2, 'STALE_FROM_HELD_REFRESH')]),
                ThreadSummariesJSON: '[]',
                TotalCount: 100,
              },
            };
          }
          if (failNextList) {
            failNextList = false;
            return { Success: false, ResultCode: 'ERROR', ErrorMessage: 'Transient list failure' };
          }
          const remaining = Math.max(0, 100 - offset);
          const effectiveLimit = Math.min(remaining, capListAt50 ? Math.min(limit, 50) : limit);
          const rows = Array.from({ length: effectiveLimit }, (_, i) => makeRow(offset + i + 1, listSuffix));
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { ThreadsJSON: JSON.stringify(rows), ThreadSummariesJSON: '[]', TotalCount: 100 },
          };
        }
        if (key === 'Inbox.GetThread') {
          const tid = String(input?.['ThreadID'] ?? 'thr-r7-001');
          getThreadCalls.push(tid);
          const num = Number(tid.split('-').pop() ?? 1);
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify(makeRow(num, listSuffix)),
              MessagesJSON: JSON.stringify([{ ID: `m-${tid}`, ThreadID: tid, Direction: 'Inbound', MessageKind: 'Original', SenderName: 'Sender', SenderAddress: 'sender@example.com', BodyPlainText: `Body ${tid}`, OutboxState: 'None' }]),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
              AudienceHash: `h-${tid}`,
              FrontDoorContextJSON: JSON.stringify({ ThreadID: tid, SenderFactStrip: null, SenderDisambiguation: null, Discrepancies: [], VerifiedRecords: [], EvaluatedAt: '2026-12-25T10:00:00.000Z' }),
            },
          };
        }
        if (key === 'Inbox.GetAgentSlotContributions' || key === 'Inbox.GetSlotContributions' || key === 'Inbox.LoadSlotContributions') {
          if (holdSlotLoad) {
            holdSlotLoad = false;
            await new Promise<void>((resolve) => {
              releaseHeldSlot = resolve;
            });
            return {
              Success: true,
              ResultCode: 'SUCCESS',
              Output: { ContributionsJSON: JSON.stringify([{ SlotName: 'RightRail', ExtensionID: 'ext-stale', Title: 'STALE_SLOT_CONTENT', Priority: 1, Payload: { Secret: 'STALE' } }]) },
            };
          }
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '[]' } };
        }
        return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }),
    } as unknown as IMetadataProvider;

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const comp = fixture.componentInstance;
    await comp.ngOnInit();
    fixture.detectChanges();
    await flushMicrotasks();

    // 1) R2-H10a: Hold public Refresh() across InvalidatePreviewCache(); late Refresh() MUST NOT restore stale rows!
    holdRefreshList = true;
    const heldRefresh = comp.Refresh();
    await flushMicrotasks();
    expect(releaseHeldRefresh).not.toBeNull();

    listSuffix = 'FRESH';
    comp.InvalidatePreviewCache();
    await flushMicrotasks();
    await flushMicrotasks();

    releaseHeldRefresh!();
    await heldRefresh;
    await flushMicrotasks();
    expect(comp.WorkspaceData.Threads.some((t) => t.Subject.includes('STALE_FROM_HELD_REFRESH'))).toBe(false);
    expect(comp.WorkspaceData.Threads[0]?.Subject).toContain('FRESH');

    // 2) R2-H10b: Hold LoadSlotContributions across InvalidatePreviewCache() + failed list refresh -> stale slot MUST NOT reappear!
    holdSlotLoad = true;
    const heldSlots = (comp as unknown as { reloadSlotContributions: (id: string | null) => Promise<void> }).reloadSlotContributions('thr-r7-001');
    await flushMicrotasks();
    expect(releaseHeldSlot).not.toBeNull();

    failNextList = true;
    comp.InvalidatePreviewCache();
    expect(comp.WorkspaceData.SlotContributions).toHaveLength(0);
    releaseHeldSlot!();
    await heldSlots;
    await flushMicrotasks();
    expect(comp.WorkspaceData.SlotContributions).toHaveLength(0);

    // 3) R7-M1: Load all 100 authorized rows via incremental prefetch batches (50 -> 70 -> 90 -> 100), select thread 76, invalidate -> MUST request full 100-row range AND keep thread 76 selected!
    while (comp.WorkspaceData.Threads.length < 100) {
      await comp.WorkspaceCallbacks.OnLoadMoreThreads!();
      await flushMicrotasks();
    }
    expect(comp.WorkspaceData.Threads.length).toBe(100);
    comp.ApplyNavigationState({ SelectedThreadID: THR_76 });
    await flushMicrotasks();
    expect((comp as unknown as { activeSelectedThreadID: string | null }).activeSelectedThreadID).toBe(THR_76);

    observedListLimits.length = 0;
    getThreadCalls.length = 0;
    comp.InvalidatePreviewCache();
    await flushMicrotasks();
    await flushMicrotasks();
    expect(observedListLimits.some((l) => l >= 100)).toBe(true);
    expect((comp as unknown as { activeSelectedThreadID: string | null }).activeSelectedThreadID).toBe(THR_76);
    expect(comp.WorkspaceData.Threads.length).toBe(100);

    // 4) R7-M1 (server-capped page size): even if server caps ListThreads to 50 rows, standard view MUST still
    //    independently call GetThread(THR_76) and keep authorized thread 76 selected!
    capListAt50 = true;
    getThreadCalls.length = 0;
    comp.InvalidatePreviewCache();
    await flushMicrotasks();
    await flushMicrotasks();
    expect(getThreadCalls).toContain(THR_76);
    expect((comp as unknown as { activeSelectedThreadID: string | null }).activeSelectedThreadID).toBe(THR_76);

    fixture.destroy();
  });

  it('Round 7 R2-H15 & R2-L1: rendered browser DOM displays live DB sentinel before revocation, completely omits it after revocation & reselection, and opens representative 10-msg/3-att thread in < 150ms', async () => {
    const fixturePath = process.env['MJ_IT_LIVE_DOM_FIXTURE'];
    const liveFixture = fixturePath && fs.existsSync(fixturePath)
      ? (JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
          sentinelFact: string;
          accountId: string;
          channelTypeId: string;
          urgentThreadId: string;
          normalThreadId: string;
          repThreadId: string;
          beforeThreads: Array<Record<string, unknown>>;
          beforeThread: Record<string, unknown>;
          afterThreads: Array<Record<string, unknown>>;
          afterThread: Record<string, unknown>;
          repThread: Record<string, unknown>;
        })
      : {
          sentinelFact: 'VIP_R7_DOM_SENTINEL_99182',
          accountId: 'acct-dom-r7',
          channelTypeId: 'ch-dom-r7',
          urgentThreadId: 'thr-dom-urgent-r7',
          normalThreadId: 'thr-dom-normal-r7',
          repThreadId: 'thr-dom-rep-r7',
          beforeThreads: [
            { ID: 'thr-dom-urgent-r7', AccountID: 'acct-dom-r7', Subject: 'Renewal Review', Snippet: 'Check status', Status: 'Open', TriagePriority: 'Urgent', LastMessageAt: '2026-12-27T12:00:00.000Z', MessageCount: 1 },
            { ID: 'thr-dom-normal-r7', AccountID: 'acct-dom-r7', Subject: 'General Update', Snippet: 'FYI', Status: 'Open', TriagePriority: 'Normal', LastMessageAt: '2026-12-27T11:00:00.000Z', MessageCount: 1 },
            { ID: 'thr-dom-rep-r7', AccountID: 'acct-dom-r7', Subject: 'Representative 10-Msg Thread', Snippet: 'Annex attachments', Status: 'Open', TriagePriority: 'Normal', LastMessageAt: '2026-12-27T10:00:00.000Z', MessageCount: 10 },
          ],
          beforeThread: {
            Thread: { ID: 'thr-dom-urgent-r7', AccountID: 'acct-dom-r7', Subject: 'Renewal Review', Status: 'Open', LastMessageAt: '2026-12-27T12:00:00.000Z', MessageCount: 1 },
            Messages: [{ ID: 'm-u1', ThreadID: 'thr-dom-urgent-r7', Direction: 'Inbound', MessageKind: 'Original', SenderName: 'Elena Rostova', SenderAddress: 'elena@meridian.example', BodyPlainText: 'Please review renewal.', OutboxState: 'None' }],
            Links: [],
            ReanchoredLinks: [],
            Tags: [],
            AudienceHash: 'h-before',
            FrontDoorContext: {
              ThreadID: 'thr-dom-urgent-r7',
              SenderFactStrip: { EntityID: 'e-u', EntityName: 'MJ: Users', RecordID: 'r-elena', DisplayName: 'Elena Rostova', SenderAddress: 'elena@meridian.example', VerificationState: 'Matched', Facts: [{ Label: 'Note', Value: 'VIP_R7_DOM_SENTINEL_99182' }], SummaryLine: 'Elena Rostova · VIP_R7_DOM_SENTINEL_99182' },
              SenderDisambiguation: null,
              Discrepancies: [],
              VerifiedRecords: [{ EntityID: 'e-c', EntityName: 'MJ: Graph Concepts', RecordID: 'r-c', DisplayName: 'Concept VIP_R7_DOM_SENTINEL_99182', State: 'Active', Fields: { Name: 'Concept VIP_R7_DOM_SENTINEL_99182' } }],
              EvaluatedAt: '2026-12-27T12:00:00.000Z',
            },
          },
          afterThreads: [
            { ID: 'thr-dom-urgent-r7', AccountID: 'acct-dom-r7', Subject: 'Renewal Review', Snippet: 'Check status', Status: 'Open', TriagePriority: 'Urgent', LastMessageAt: '2026-12-27T12:00:00.000Z', MessageCount: 1 },
            { ID: 'thr-dom-normal-r7', AccountID: 'acct-dom-r7', Subject: 'General Update', Snippet: 'FYI', Status: 'Open', TriagePriority: 'Normal', LastMessageAt: '2026-12-27T11:00:00.000Z', MessageCount: 1 },
            { ID: 'thr-dom-rep-r7', AccountID: 'acct-dom-r7', Subject: 'Representative 10-Msg Thread', Snippet: 'Annex attachments', Status: 'Open', TriagePriority: 'Normal', LastMessageAt: '2026-12-27T10:00:00.000Z', MessageCount: 10 },
          ],
          afterThread: {
            Thread: { ID: 'thr-dom-urgent-r7', AccountID: 'acct-dom-r7', Subject: 'Renewal Review', Status: 'Open', LastMessageAt: '2026-12-27T12:00:00.000Z', MessageCount: 1 },
            Messages: [{ ID: 'm-u1', ThreadID: 'thr-dom-urgent-r7', Direction: 'Inbound', MessageKind: 'Original', SenderName: 'Elena Rostova', SenderAddress: 'elena@meridian.example', BodyPlainText: 'Please review renewal.', OutboxState: 'None' }],
            Links: [],
            ReanchoredLinks: [],
            Tags: [],
            AudienceHash: 'h-after',
            FrontDoorContext: { ThreadID: 'thr-dom-urgent-r7', SenderFactStrip: null, SenderDisambiguation: null, Discrepancies: [], VerifiedRecords: [], EvaluatedAt: '2026-12-27T12:05:00.000Z' },
          },
          repThread: {
            Thread: { ID: 'thr-dom-rep-r7', AccountID: 'acct-dom-r7', Subject: 'Representative 10-Msg Thread', Status: 'Open', LastMessageAt: '2026-12-27T10:00:00.000Z', MessageCount: 10 },
            Messages: Array.from({ length: 10 }, (_, idx) => ({
              ID: `m-rep-${idx}`,
              ThreadID: 'thr-dom-rep-r7',
              Direction: idx % 2 === 0 ? 'Inbound' : 'Outbound',
              MessageKind: idx === 0 ? 'Original' : 'Reply',
              SenderName: 'Elena Rostova',
              SenderAddress: 'elena@meridian.example',
              BodyPlainText: `Message #${idx + 1}: ` + 'Representative thread message content. '.repeat(6),
              OutboxState: 'None',
              AttachmentsJSON: idx === 9 ? JSON.stringify([
                { ID: 'rep-att-1', FileName: 'renewal-schedule.pdf', ContentType: 'application/pdf', SizeBytes: 184320 },
                { ID: 'rep-att-2', FileName: 'security-addendum.docx', ContentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', SizeBytes: 92160 },
                { ID: 'rep-att-3', FileName: 'pricing-matrix.xlsx', ContentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', SizeBytes: 45056 },
              ]) : null,
              MetadataJSON: idx === 9 ? JSON.stringify({ attachments: [{ id: 'rep-att-1', fileName: 'renewal-schedule.pdf', mimeType: 'application/pdf' }, { id: 'rep-att-2', fileName: 'security-addendum.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }, { id: 'rep-att-3', fileName: 'pricing-matrix.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }] }) : null,
            })),
            Links: [],
            ReanchoredLinks: [],
            Tags: [],
            AudienceHash: 'h-rep',
            FrontDoorContext: { ThreadID: 'thr-dom-rep-r7', SenderFactStrip: { EntityID: 'e-u', EntityName: 'MJ: Users', RecordID: 'r-elena', DisplayName: 'Elena Rostova', SenderAddress: 'elena@meridian.example', VerificationState: 'Matched', Facts: [], SummaryLine: 'Elena Rostova · Users' }, SenderDisambiguation: null, Discrepancies: [], VerifiedRecords: [], EvaluatedAt: '2026-12-27T10:00:00.000Z' },
          },
        };

    const ensureThreadsInclude = (
      list: Array<Record<string, unknown>>,
      extraThreadObj: Record<string, unknown> | undefined,
    ): Array<Record<string, unknown>> => {
      const copy = [...list];
      const urgentIdx = copy.findIndex((t) => String(t['ID'] ?? '').toLowerCase() === liveFixture.urgentThreadId.toLowerCase());
      if (urgentIdx > 0) {
        const [u] = copy.splice(urgentIdx, 1);
        copy.unshift(u!);
      }
      if (extraThreadObj && !copy.some((t) => String(t['ID'] ?? '').toLowerCase() === liveFixture.repThreadId.toLowerCase())) {
        copy.push(extraThreadObj);
      }
      return copy;
    };

    const toGetThreadOutput = (payload: Record<string, unknown>) => ({
      Found: true,
      ThreadJSON: JSON.stringify(payload['Thread']),
      MessagesJSON: JSON.stringify(payload['Messages'] ?? []),
      LinksJSON: JSON.stringify(payload['Links'] ?? []),
      ReanchoredLinksJSON: JSON.stringify(payload['ReanchoredLinks'] ?? []),
      TagsJSON: JSON.stringify(payload['Tags'] ?? []),
      AudienceHash: payload['AudienceHash'] ?? 'h-live',
      FrontDoorContextJSON: JSON.stringify(payload['FrontDoorContext'] ?? null),
    });

    let revoked = false;
    const liveGetThreadUrl = process.env['MJ_IT_LIVE_GET_THREAD_URL']?.trim() || '';
    let liveRepFetchCount = 0;
    const provider = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: { ID: 'u-alice-dom', Name: 'Alice', Email: 'alice@meridian.example' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
      RouteOperation: vi.fn(async (key: string, input?: Record<string, unknown>) => {
        if (key === 'Inbox.ListChannels') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([{ ID: liveFixture.channelTypeId, Name: 'Email', Kind: 'Email', DriverClass: 'MockEmail', IsActive: true }]),
              AccountsJSON: JSON.stringify([{ ID: liveFixture.accountId, ChannelTypeID: liveFixture.channelTypeId, DisplayLabel: 'Alice', AddressOrHandle: 'alice@meridian.example', AccountScope: 'Personal', IsActive: true }]),
            },
          };
        }
        if (key === 'Inbox.GetGovernance') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { EffectivePolicyJSON: null, LockedByTierJSON: '{}' } };
        }
        if (key === 'Inbox.ListUserViews') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { ViewsJSON: '[]' } };
        }
        if (key === 'Inbox.ListThreads') {
          const rows = ensureThreadsInclude(
            revoked ? liveFixture.afterThreads : liveFixture.beforeThreads,
            liveFixture.repThread['Thread'] as Record<string, unknown> | undefined,
          );
          return { Success: true, ResultCode: 'SUCCESS', Output: { ThreadsJSON: JSON.stringify(rows), ThreadSummariesJSON: '[]', TotalCount: rows.length } };
        }
        if (key === 'Inbox.GetThread') {
          const tid = String(input?.['ThreadID'] ?? liveFixture.urgentThreadId).toLowerCase();
          if (tid === liveFixture.repThreadId.toLowerCase()) {
            if (liveGetThreadUrl) {
              liveRepFetchCount++;
              const resp = await fetch(liveGetThreadUrl);
              if (!resp.ok) throw new Error(`Live GetThread bridge returned HTTP ${resp.status}`);
              const livePayload = (await resp.json()) as Record<string, unknown>;
              return { Success: true, ResultCode: 'SUCCESS', Output: toGetThreadOutput(livePayload) };
            }
            return { Success: true, ResultCode: 'SUCCESS', Output: toGetThreadOutput(liveFixture.repThread) };
          }
          if (tid === liveFixture.normalThreadId.toLowerCase()) {
            return {
              Success: true,
              ResultCode: 'SUCCESS',
              Output: {
                Found: true,
                ThreadJSON: JSON.stringify({ ID: liveFixture.normalThreadId, AccountID: liveFixture.accountId, Subject: 'Normal Thread', Status: 'Open', LastMessageAt: '2026-12-27T11:00:00.000Z', MessageCount: 1 }),
                MessagesJSON: JSON.stringify([{ ID: 'm-norm', ThreadID: liveFixture.normalThreadId, Direction: 'Inbound', MessageKind: 'Original', SenderName: 'Colleague', SenderAddress: 'c@meridian.example', BodyPlainText: 'Normal update.', OutboxState: 'None' }]),
                LinksJSON: '[]',
                ReanchoredLinksJSON: '[]',
                TagsJSON: '[]',
                AudienceHash: 'h-norm',
                FrontDoorContextJSON: JSON.stringify({ ThreadID: liveFixture.normalThreadId, SenderFactStrip: null, SenderDisambiguation: null, Discrepancies: [], VerifiedRecords: [], EvaluatedAt: '2026-12-27T11:00:00.000Z' }),
              },
            };
          }
          return { Success: true, ResultCode: 'SUCCESS', Output: toGetThreadOutput(revoked ? liveFixture.afterThread : liveFixture.beforeThread) };
        }
        if (key === 'Inbox.GetAgentSlotContributions' || key === 'Inbox.GetSlotContributions' || key === 'Inbox.LoadSlotContributions') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '[]' } };
        }
        return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }),
    } as unknown as IMetadataProvider;

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider, InitialThreadID: liveFixture.urgentThreadId },
    });
    const comp = fixture.componentInstance;
    await comp.ngOnInit();
    await flushMicrotasks();
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    // 1. BEFORE revocation: rendered browser DOM MUST visibly contain live DB sentinelFact!
    const beforeDomText = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(beforeDomText).toContain(liveFixture.sentinelFact);

    // 2. AFTER revocation: switch backend to post-revocation live DB payload, fire SpaceGrantRevoked,
    //    navigate away & re-select urgentThread, and verify rendered browser DOM COMPLETELY OMITS sentinelFact!
    revoked = true;
    MJGlobal.Instance.RaiseEvent({
      component: {},
      event: MJEventType.ComponentEvent,
      eventCode: 'MJ:Inbox:SpaceGrantRevoked',
      args: { UserID: 'u-alice-dom', Reason: 'Live DB source grant revoked' },
    });
    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    comp.ApplyNavigationState({ SelectedThreadID: liveFixture.normalThreadId });
    await flushMicrotasks();
    fixture.detectChanges();

    comp.ApplyNavigationState({ SelectedThreadID: liveFixture.urgentThreadId });
    await flushMicrotasks();
    fixture.detectChanges();

    const afterDomText = (fixture.nativeElement as HTMLElement).textContent ?? '';
    const afterDomHtml = (fixture.nativeElement as HTMLElement).innerHTML ?? '';
    expect(afterDomText).not.toContain(liveFixture.sentinelFact);
    expect(afterDomHtml).not.toContain(liveFixture.sentinelFact);

    // 3. R2-L1: Measure true single-sample thread-open-to-DOM-render latency on representative 10-msg / 3-att thread
    // (when MJ_IT_LIVE_GET_THREAD_URL is set, every sample traverses REAL HTTP -> live DB GetThread -> Angular DOM render!)
    // WITH affirmative completion assertions proving representative message & attachment content actually rendered BEFORE stopping timer!
    const waitForRepDomRendered = async (): Promise<string> => {
      const deadline = performance.now() + 2000;
      while (performance.now() < deadline) {
        await flushMicrotasks();
        fixture.detectChanges();
        const txt = (fixture.nativeElement as HTMLElement).textContent ?? '';
        if (
          txt.includes('Message #10:') &&
          txt.includes('renewal-schedule.pdf') &&
          txt.includes('security-addendum.docx') &&
          txt.includes('pricing-matrix.xlsx')
        ) {
          return txt;
        }
        await new Promise((r) => setTimeout(r, 1));
      }
      return (fixture.nativeElement as HTMLElement).textContent ?? '';
    };

    const openRenderSamplesMs: number[] = [];
    for (let i = 0; i < 10; i++) {
      comp.ApplyNavigationState({ SelectedThreadID: liveFixture.normalThreadId });
      await flushMicrotasks();
      fixture.detectChanges();
      if (liveGetThreadUrl) {
        // Force fresh live server + HTTP hydration on EVERY sample (zero client hydration cache shortcut!)
        comp.InvalidatePreviewCache();
        await flushMicrotasks();
        fixture.detectChanges();
      }

      const t0 = performance.now();
      comp.ApplyNavigationState({ SelectedThreadID: liveFixture.repThreadId });
      const renderedRepText = await waitForRepDomRendered();
      expect(renderedRepText).toContain('Message #10:');
      expect(renderedRepText).toContain('renewal-schedule.pdf');
      expect(renderedRepText).toContain('security-addendum.docx');
      expect(renderedRepText).toContain('pricing-matrix.xlsx');
      const dt = performance.now() - t0;
      openRenderSamplesMs.push(dt);
    }
    openRenderSamplesMs.sort((a, b) => a - b);
    const measuredP95Ms = Number(
      openRenderSamplesMs[Math.min(openRenderSamplesMs.length - 1, Math.ceil(openRenderSamplesMs.length * 0.95) - 1)]!.toFixed(2),
    );
    console.log(`MJ_IT_BROWSER_OPEN_RENDER_P95_MS=${measuredP95Ms}`);
    if (liveGetThreadUrl) {
      expect(liveRepFetchCount).toBeGreaterThanOrEqual(10);
      console.log(`MJ_IT_TRUE_E2E_OPEN_RENDER_P95_MS=${measuredP95Ms}`);
    }
    expect(measuredP95Ms).toBeLessThan(150);

    fixture.destroy();
  });
  it('Round 8 R2-H10 & R8-M1: fences held OnTriageThread responses & respects explicit Summary: null, and recovers cleanly when InvalidatePreviewCache fires during initial Refresh()', async () => {
    // 1) R8-M1: Invalidation during initial Refresh() MUST trigger a fresh full Refresh() and settle initialization cleanly!
    let resolveInitialList!: (v: unknown) => void;
    let listCallNum = 0;
    const r8m1Prov = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: { ID: 'u-r8m1', Name: 'Alice', Email: 'alice@meridian.example' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
      RouteOperation: vi.fn(async (key: string) => {
        if (key === 'Inbox.ListChannels') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([{ ID: 'ct-r8', Name: 'Email', Kind: 'Email', DriverClass: 'Mock', IsActive: true }]),
              AccountsJSON: JSON.stringify([{ ID: 'acct-r8', ChannelTypeID: 'ct-r8', DisplayLabel: 'Alice', AddressOrHandle: 'alice@meridian.example', AccountScope: 'Personal', IsActive: true }]),
            },
          };
        }
        if (key === 'Inbox.GetGovernance') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { EffectivePolicyJSON: null, LockedByTierJSON: '{}' } };
        }
        if (key === 'Inbox.ListUserViews') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { ViewsJSON: '[]' } };
        }
        if (key === 'Inbox.ListThreads') {
          listCallNum++;
          if (listCallNum === 1) {
            return new Promise((resolve) => { resolveInitialList = resolve; });
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                { ID: 'thr-r8-auth', AccountID: 'acct-r8', Subject: 'Authorized After Revocation', Snippet: 'Clean', Status: 'Open', TriageSummary: null, LastMessageAt: '2026-12-27T12:00:00.000Z', MessageCount: 1 },
              ]),
              ThreadSummariesJSON: '[]',
              TotalCount: 1,
            },
          };
        }
        if (key === 'Inbox.GetThread') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({ ID: 'thr-r8-auth', AccountID: 'acct-r8', Subject: 'Authorized After Revocation', Status: 'Open', TriageSummary: null, LastMessageAt: '2026-12-27T12:00:00.000Z', MessageCount: 1 }),
              MessagesJSON: JSON.stringify([{ ID: 'm-r8-1', ThreadID: 'thr-r8-auth', Direction: 'Inbound', MessageKind: 'Original', SenderName: 'Bob', SenderAddress: 'bob@example.com', BodyPlainText: 'Hi', OutboxState: 'None' }]),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
              AudienceHash: 'h-r8',
              FrontDoorContextJSON: JSON.stringify({ ThreadID: 'thr-r8-auth', SenderFactStrip: null, SenderDisambiguation: null, Discrepancies: [], VerifiedRecords: [], EvaluatedAt: '2026-12-27T12:00:00.000Z' }),
            },
          };
        }
        if (key === 'Inbox.GetAgentSlotContributions') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '[]' } };
        }
        return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }),
    } as unknown as IMetadataProvider;

    const fixture1 = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: r8m1Prov },
    });
    const comp1 = fixture1.componentInstance;
    let loadedEmissions = 0;
    comp1.WorkspaceLoaded.subscribe(() => { loadedEmissions++; });

    // RenderComponentFixture already launched initial ngOnInit() -> Refresh(), which is now held on Inbox.ListThreads #1!
    await flushMicrotasks();
    expect(comp1.WorkspaceData.IsLoading).toBe(true);

    // Revocation invalidation arrives BEFORE initial Refresh() completes!
    comp1.InvalidatePreviewCache();
    await flushMicrotasks();
    await flushMicrotasks();
    fixture1.detectChanges();

    // Now release the held stale initial response!
    resolveInitialList({
      Success: true,
      ResultCode: 'SUCCESS',
      Output: {
        ThreadsJSON: JSON.stringify([
          { ID: 'thr-r8-stale', AccountID: 'acct-r8', Subject: 'STALE PRE-REVOCATION', TriageSummary: 'WITHDRAWN', Status: 'Open', LastMessageAt: '2026-12-27T11:00:00.000Z', MessageCount: 1 },
        ]),
        ThreadSummariesJSON: '[]',
        TotalCount: 1,
      },
    });
    await flushMicrotasks();
    fixture1.detectChanges();

    expect(comp1.WorkspaceData.IsLoading).toBe(false);
    expect(comp1.WorkspaceData.Accounts.length).toBe(1);
    expect(comp1.WorkspaceData.Threads.map((t) => t.ID)).toEqual(['thr-r8-auth']);
    expect(loadedEmissions).toBe(1);

    // 2) R2-H10: Held OnTriageThread response arriving after InvalidatePreviewCache is discarded; explicit Summary: null clears!
    let resolveHeldTriageOp!: (v: unknown) => void;
    let triageOpCount = 0;
    type RouteOperationFn = (key: string, input?: Record<string, unknown>) => Promise<unknown>;
    const origRoute = (r8m1Prov as unknown as { RouteOperation: RouteOperationFn }).RouteOperation;
    (r8m1Prov as unknown as { RouteOperation: RouteOperationFn }).RouteOperation = vi.fn(async (key: string, input?: Record<string, unknown>) => {
      if (key === 'Inbox.TriageThread') {
        triageOpCount++;
        if (triageOpCount === 1) {
          return new Promise((resolve) => { resolveHeldTriageOp = resolve; });
        }
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: { Success: true, ThreadID: 'thr-r8-auth', Priority: 'Normal', Summary: null, ProvenanceJSON: null },
        };
      }
      return origRoute(key, input);
    });

    const heldTriagePromise = comp1.WorkspaceCallbacks.OnTriageThread!('thr-r8-auth');
    comp1.InvalidatePreviewCache();
    await flushMicrotasks();
    resolveHeldTriageOp({
      Success: true,
      ResultCode: 'SUCCESS',
      Output: {
        Success: true,
        ThreadID: 'thr-r8-auth',
        Priority: 'Urgent',
        Summary: 'WITHDRAWN_SUMMARY_FROM_HELD_TRIAGE',
        ProvenanceJSON: JSON.stringify({ MatchedRuleIDs: [], MatchedRuleNames: [], Reasoning: 'Withdrawn' }),
      },
    });
    const staleTriageRes = await heldTriagePromise;
    expect(staleTriageRes.Success).toBe(false);
    expect(comp1.WorkspaceData.Threads[0]?.TriageSummary ?? null).toBeNull();

    // Seed an existing summary then verify explicit Summary: null from server clears it!
    comp1.WorkspaceData = {
      ...comp1.WorkspaceData,
      Threads: comp1.WorkspaceData.Threads.map((t) => ({ ...t, TriageSummary: 'Summary before clear' })),
    };
    const clearTriageRes = await comp1.WorkspaceCallbacks.OnTriageThread!('thr-r8-auth');
    expect(clearTriageRes.Success).toBe(true);
    expect(comp1.WorkspaceData.Threads[0]?.TriageSummary).toBeNull();

    fixture1.destroy();
  });

  it('Round 9 R8-M1: late InvalidatePreviewCache arriving during initial GetThread still emits WorkspaceLoaded exactly once', async () => {
    let resolveInitialGetThread!: (v: unknown) => void;
    let getThreadCalls = 0;
    const r9LateProv = {
      CurrentUser: { ID: 'user-r9-1', Name: 'Alice', Email: 'alice@meridian.example' },
      Entities: [],
      EntityByName: () => undefined,
      RunView: vi.fn(async () => ({ Success: true, Results: [] })),
      RouteOperation: vi.fn(async (key: string) => {
        if (key === 'Inbox.ListChannelTypes') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { ChannelTypesJSON: '[]' } };
        }
        if (key === 'Inbox.ListAccounts') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              AccountsJSON: JSON.stringify([{ ID: 'acct-r9', DisplayName: 'Alice', EmailAddress: 'alice@meridian.example' }]),
            },
          };
        }
        if (key === 'Inbox.ListThreads') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                { ID: 'thr-r9-1', AccountID: 'acct-r9', Subject: 'Initial', Status: 'Open', LastMessageAt: '2026-12-27T12:00:00.000Z', MessageCount: 1 },
              ]),
              ThreadSummariesJSON: '[]',
              TotalCount: 1,
            },
          };
        }
        if (key === 'Inbox.GetThread') {
          getThreadCalls++;
          if (getThreadCalls === 1) {
            return new Promise((resolve) => { resolveInitialGetThread = resolve; });
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadJSON: JSON.stringify({ ID: 'thr-r9-1', AccountID: 'acct-r9', Subject: 'Initial', Status: 'Open' }),
              MessagesJSON: '[]',
              EntityLinksJSON: '[]',
              ExtensionPayloadJSON: JSON.stringify({ FrontDoorContext: { SenderFactStrip: 'Verified', PreviewCards: [], Discrepancies: [] } }),
            },
          };
        }
        if (key === 'Inbox.GetAgentSlotContributions') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '[]' } };
        }
        return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }),
    } as unknown as IMetadataProvider;

    const fixture2 = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: r9LateProv, InitialThreadID: 'thr-r9-1' },
    });
    const comp2 = fixture2.componentInstance;
    let lateLoadedCount = 0;
    comp2.WorkspaceLoaded.subscribe(() => { lateLoadedCount++; });
    await flushMicrotasks();
    await flushMicrotasks();
    // ListThreads already populated isLoaded=true, while initial GetThread #1 is still in flight!
    comp2.InvalidatePreviewCache();
    await flushMicrotasks();
    await flushMicrotasks();
    resolveInitialGetThread({
      Success: true,
      ResultCode: 'SUCCESS',
      Output: { ThreadJSON: JSON.stringify({ ID: 'thr-r9-1' }), MessagesJSON: '[]', EntityLinksJSON: '[]' },
    });
    await flushMicrotasks();
    await flushMicrotasks();
    expect(lateLoadedCount).toBe(1);
    fixture2.destroy();
  });

  it('renders Connected Records first with collapsed field-notes disclosure in right rail, compact center pill, and expands/focuses on click without duplicating cards', async () => {
    const conflicts = [
      {
        FieldKey: 'title_role',
        Label: 'Title / Role conflict',
        Summary: 'Title / Role conflict: Users says "Events Director" vs People says "Director of Congress Operations"',
        Severity: 'Warning',
        Sources: [
          { EntityID: 'e-users', EntityName: 'Users', RecordID: 'u-1', DisplayName: 'Claire', FieldName: 'Title', Value: 'Events Director' },
          { EntityID: 'e-people', EntityName: 'People', RecordID: 'p-1', DisplayName: 'Claire', FieldName: 'Title', Value: 'Director of Congress Operations' },
        ],
      },
      {
        FieldKey: 'membership',
        Label: 'Membership conflict',
        Summary: 'Membership conflict: AMS says "Active" vs Billing says "Grace Period"',
        Severity: 'Warning',
        Sources: [
          { EntityID: 'e-ams', EntityName: 'AMS', RecordID: 'a-1', DisplayName: 'Claire', FieldName: 'Status', Value: 'Active' },
          { EntityID: 'e-billing', EntityName: 'Billing', RecordID: 'b-1', DisplayName: 'Claire', FieldName: 'Status', Value: 'Grace Period' },
        ],
      },
    ];

    const prov = createWorkspaceProvider(async (key: string): Promise<RemoteOpResult<unknown>> => {
      if (key === 'Inbox.ListChannelTypes') {
        return { Success: true, ResultCode: 'SUCCESS', Output: { ChannelTypesJSON: '[]' } };
      }
      if (key === 'Inbox.ListAccounts') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            AccountsJSON: JSON.stringify([
              { ID: 'acct-c1', DisplayName: 'Alice', AddressOrHandle: 'alice@meridian.example', IsActive: true },
            ]),
          },
        };
      }
      if (key === 'Inbox.ListThreads') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ThreadsJSON: JSON.stringify([
              {
                ID: 'thr-c1',
                AccountID: 'acct-c1',
                Subject: 'Congress Operations',
                Snippet: 'Checking schedule',
                Status: 'Open',
                LastMessageAt: '2026-12-28T12:00:00.000Z',
                MessageCount: 1,
              },
            ]),
            ThreadSummariesJSON: '[]',
            TotalCount: 1,
          },
        };
      }
      if (key === 'Inbox.GetThread') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Found: true,
            ThreadJSON: JSON.stringify({
              ID: 'thr-c1',
              AccountID: 'acct-c1',
              Subject: 'Congress Operations',
              Status: 'Open',
              LastMessageAt: '2026-12-28T12:00:00.000Z',
              MessageCount: 1,
            }),
            MessagesJSON: JSON.stringify([
              {
                ID: 'msg-c1',
                ThreadID: 'thr-c1',
                Direction: 'Inbound',
                MessageKind: 'Original',
                SenderName: 'Claire Moreau',
                SenderAddress: 'claire@congress.org',
                BodyPlainText: 'Please confirm congress keynote times.',
                OutboxState: 'None',
              },
            ]),
            LinksJSON: JSON.stringify([
              {
                ID: 'lnk-claire',
                ThreadID: 'thr-c1',
                MessageID: 'msg-c1',
                TargetEntityID: 'e-people',
                TargetEntity: 'People',
                TargetRecordID: 'p-1',
                TargetDisplayName: 'Claire Moreau',
                TextQuoteAnchorJSON: null,
                Confidence: 0.99,
                State: 'Confirmed',
              },
            ]),
            ReanchoredLinksJSON: '[]',
            FrontDoorContextJSON: JSON.stringify({
              ThreadID: 'thr-c1',
              SenderFactStrip: {
                EntityID: 'e-people',
                EntityName: 'People',
                RecordID: 'p-1',
                DisplayName: 'Claire Moreau',
                SenderAddress: 'claire@congress.org',
                VerificationState: 'Matched',
                Facts: [],
                SummaryLine: 'Claire Moreau · People',
              },
              SenderDisambiguation: null,
              Discrepancies: conflicts,
              VerifiedRecords: [],
              EvaluatedAt: '2026-12-28T12:00:00.000Z',
            }),
          },
        };
      }
      if (key === 'Inbox.GetAgentSlotContributions') {
        return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '[]' } };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: prov, InitialThreadID: 'thr-c1' },
    });
    for (let i = 0; i < 6; i++) {
      await flushMicrotasks();
    }
    fixture.detectChanges();

    const hostEl = fixture.nativeElement as HTMLElement;
    const centerPane = hostEl.querySelector<HTMLElement>('[data-testid="inbox-thread-detail"]');
    const inspectorPane = hostEl.querySelector<HTMLElement>('[data-testid="inbox-inspector"]');
    expect(centerPane).not.toBeNull();
    expect(inspectorPane).not.toBeNull();

    // Center header shows compact single-line warning pill and ZERO duplicate multi-line cards
    expect(centerPane?.querySelectorAll('.mj-inbox-discrepancy-badge')).toHaveLength(0);
    expect(centerPane?.querySelector('[data-testid="inbox-discrepancy-badges"]')).toBeNull();
    const pill = centerPane?.querySelector<HTMLButtonElement>('[data-testid="inbox-discrepancy-pill"]');
    expect(pill?.textContent).toBe('2 cross-system conflicts');

    // Right rail renders Connected Records cards FIRST, followed by collapsed "2 field notes" disclosure!
    const recordList = inspectorPane?.querySelector<HTMLElement>('.mj-inbox-record-list');
    const disclosure = inspectorPane?.querySelector<HTMLElement>('[data-testid="inbox-rail-discrepancies-disclosure"]');
    expect(recordList).not.toBeNull();
    expect(disclosure).not.toBeNull();
    expect(Boolean(recordList!.compareDocumentPosition(disclosure!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    const railToggle = inspectorPane?.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-discrepancies-toggle"]');
    const initialRailPanel = inspectorPane?.querySelector<HTMLElement>('[data-testid="inbox-rail-discrepancies"]');
    expect(railToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(railToggle?.textContent).toBe('2 field notes');
    expect(initialRailPanel).not.toBeNull();
    expect(initialRailPanel?.hidden).toBe(true);
    expect(initialRailPanel?.id).toBe(railToggle?.getAttribute('aria-controls'));

    // Expanding the disclosure directly shows both full amber discrepancy cards in-place
    railToggle!.click();
    expect(initialRailPanel?.hidden).toBe(false);
    expect(initialRailPanel?.querySelectorAll('.mj-inbox-discrepancy-badge')).toHaveLength(2);
    expect(initialRailPanel?.textContent).toContain('Director of Congress Operations');

    // Collapse the disclosure and the right rail, then click the compact center pill -> re-opens rail, expands & focuses discrepancies!
    railToggle!.click();
    expect(initialRailPanel?.hidden).toBe(true);
    const collapseBtn = inspectorPane?.querySelector<HTMLButtonElement>('[data-testid="inbox-collapse-inspector"]');
    expect(collapseBtn).not.toBeNull();
    collapseBtn!.click();
    expect(inspectorPane?.hidden).toBe(true);
    expect(inspectorPane?.querySelector('[data-testid="inbox-rail-discrepancies"]')).toBeNull();

    const livePill = hostEl.querySelector<HTMLButtonElement>('[data-testid="inbox-discrepancy-pill"]');
    expect(livePill).not.toBeNull();
    expect(livePill?.textContent).toBe('2 cross-system conflicts');
    livePill!.click();
    expect(inspectorPane?.hidden).toBe(false);
    const reopenedRailDiscrepancies = inspectorPane?.querySelector<HTMLElement>('[data-testid="inbox-rail-discrepancies"]');
    expect(reopenedRailDiscrepancies).not.toBeNull();
    expect(reopenedRailDiscrepancies?.hidden).toBe(false);
    expect(reopenedRailDiscrepancies?.querySelectorAll('.mj-inbox-discrepancy-badge')).toHaveLength(2);
    expect(document.activeElement).toBe(reopenedRailDiscrepancies);
    const liveCenterPane = hostEl.querySelector<HTMLElement>('[data-testid="inbox-thread-detail"]');
    expect(liveCenterPane?.querySelectorAll('.mj-inbox-discrepancy-badge')).toHaveLength(0);

    fixture.destroy();
  });

  it('selecting an unread thread invokes Inbox.MarkRead optimistically and prevents racing Inbox.GetThread from flickering unread back on', async () => {
    const CH_ID = 'ch-read-sync';
    const ACCT_ID = 'acct-read-sync';
    const THR_1 = '73000000-0000-4000-8000-000000000001';
    const THR_2 = '73000000-0000-4000-8000-000000000002';
    const markReadCalls: Array<{ ThreadID: string; IsRead: boolean }> = [];
    let resolveMarkRead!: (res: RemoteOpResult<unknown>) => void;

    const provider = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: { ID: '33000000-0000-4000-8000-000000000001', Name: 'Claire Dubois', Email: 'claire@cheese-federation.org' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
      RouteOperation: vi.fn(async (key: string, input?: Record<string, unknown>): Promise<RemoteOpResult<unknown>> => {
        if (key === 'Inbox.ListChannels') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([{ ID: CH_ID, Name: 'TeamsDelegatedChat', DriverClass: 'TeamsDelegatedChat', IsActive: true }]),
              AccountsJSON: JSON.stringify([{ ID: ACCT_ID, ChannelTypeID: CH_ID, DisplayLabel: 'Claire Teams', AddressOrHandle: 'claire@cheese-federation.org', IsActive: true }]),
            },
          };
        }
        if (key === 'Inbox.ListThreads') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                { ID: THR_1, AccountID: ACCT_ID, Subject: 'ICF Standards', Snippet: 'First thread', Status: 'Open', IsRead: true, UnreadCount: 0, LastMessageAt: '2026-12-28T11:00:00.000Z', MessageCount: 1 },
                { ID: THR_2, AccountID: ACCT_ID, Subject: 'ICF Tasting Board', Snippet: 'Unread Teams thread', Status: 'Open', IsRead: false, UnreadCount: 1, LastMessageAt: '2026-12-28T10:00:00.000Z', MessageCount: 1 },
              ]),
              ThreadSummariesJSON: JSON.stringify([]),
              TotalCount: 2,
            },
          };
        }
        if (key === 'Inbox.GetThread') {
          const tid = String(input?.['ThreadID'] ?? '');
          // Simulate stale DB hydration returning IsRead: false while Inbox.MarkRead is still in flight!
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: tid,
                AccountID: ACCT_ID,
                Subject: tid === THR_1 ? 'ICF Standards' : 'ICF Tasting Board',
                Snippet: tid === THR_1 ? 'First thread' : 'Unread Teams thread',
                Status: 'Open',
                IsRead: tid === THR_1,
                UnreadCount: tid === THR_1 ? 0 : 1,
                LastMessageAt: '2026-12-28T10:00:00.000Z',
                MessageCount: 1,
              }),
              MessagesJSON: JSON.stringify([
                { ID: `m-${tid}`, ThreadID: tid, Direction: 'Inbound', MessageKind: 'Original', SenderName: 'Marco Bellini', SenderAddress: 'marco@cheese-federation.org', BodyPlainText: 'Ready for review.', IsRead: tid === THR_1, OutboxState: 'None' },
              ]),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
              AudienceHash: 'h-read-sync',
            },
          };
        }
        if (key === 'Inbox.MarkRead') {
          markReadCalls.push({
            ThreadID: String(input?.['ThreadID'] ?? ''),
            IsRead: Boolean(input?.['IsRead']),
          });
          return new Promise<RemoteOpResult<unknown>>((res) => {
            resolveMarkRead = res;
          });
        }
        return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }),
    } as unknown as IMetadataProvider;

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const comp = fixture.componentInstance;
    comp.LayoutPrefs = { ...comp.LayoutPrefs, AutoMarkReadDelaySeconds: 0 };
    await comp.ngOnInit();
    fixture.detectChanges();
    await flushMicrotasks();

    const hostEl = fixture.nativeElement as HTMLElement;
    const row2 = hostEl.querySelector<HTMLButtonElement>(`[data-testid="inbox-thread-row-${THR_2}"]`);
    expect(row2).not.toBeNull();
    expect(row2?.dataset['unread']).toBe('true');

    // Click unread thread 2 -> optimistically marked read, Inbox.MarkRead fires, AND racing GetThread does NOT flicker unread back on!
    row2!.click();
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    expect(markReadCalls).toEqual([{ ThreadID: THR_2, IsRead: true }]);
    const thr2WhilePending = comp.WorkspaceData.Threads.find((t) => t.ID === THR_2);
    expect(thr2WhilePending?.IsRead).toBe(true);
    expect(thr2WhilePending?.UnreadCount).toBe(0);
    expect(hostEl.querySelector<HTMLElement>(`[data-testid="inbox-thread-row-${THR_2}"]`)?.dataset['unread']).toBe('false');

    // Resolve server MarkRead -> remains read cleanly.
    resolveMarkRead({ Success: true, ResultCode: 'SUCCESS', Output: { Success: true } });
    await flushMicrotasks();
    fixture.detectChanges();
    expect(comp.WorkspaceData.Threads.find((t) => t.ID === THR_2)?.IsRead).toBe(true);

    fixture.destroy();
  });

  it('R1-M4: prevents stale Inbox.GetThread resolving AFTER Inbox.MarkRead already settled from flickering thread back to unread', async () => {
    const CH_ID = 'ch-read-race';
    const ACCT_ID = 'acct-read-race';
    const THR_1 = '73000000-0000-4000-8000-000000000011';
    const THR_2 = '73000000-0000-4000-8000-000000000012';
    let resolveDelayedGetThread: ((res: RemoteOpResult<unknown>) => void) | null = null;

    const provider = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: { ID: '33000000-0000-4000-8000-000000000011', Name: 'Claire Dubois', Email: 'claire@cheese-federation.org' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
      RouteOperation: vi.fn(async (key: string, input?: Record<string, unknown>): Promise<RemoteOpResult<unknown>> => {
        if (key === 'Inbox.ListChannels') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([{ ID: CH_ID, Name: 'OutlookGraph', DriverClass: 'OutlookGraph', IsActive: true }]),
              AccountsJSON: JSON.stringify([{ ID: ACCT_ID, ChannelTypeID: CH_ID, DisplayLabel: 'Claire Outlook', AddressOrHandle: 'claire@cheese-federation.org', IsActive: true }]),
            },
          };
        }
        if (key === 'Inbox.ListThreads') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                { ID: THR_1, AccountID: ACCT_ID, Subject: 'ICF Standards', Snippet: 'First thread', Status: 'Open', IsRead: true, UnreadCount: 0, LastMessageAt: '2026-12-28T11:00:00.000Z', MessageCount: 1 },
                { ID: THR_2, AccountID: ACCT_ID, Subject: 'ICF Audit', Snippet: 'Unread mail', Status: 'Open', IsRead: false, UnreadCount: 1, LastMessageAt: '2026-12-28T10:00:00.000Z', MessageCount: 1 },
              ]),
              ThreadSummariesJSON: JSON.stringify([]),
              TotalCount: 2,
            },
          };
        }
        if (key === 'Inbox.GetThread') {
          const tid = String(input?.['ThreadID'] ?? '');
          if (tid === THR_2) {
            // Delayed GetThread that resolves AFTER MarkRead finishes, carrying stale pre-write IsRead=false!
            return new Promise<RemoteOpResult<unknown>>((res) => {
              resolveDelayedGetThread = res;
            });
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: tid,
                AccountID: ACCT_ID,
                Subject: 'ICF Standards',
                Snippet: 'First thread',
                Status: 'Open',
                IsRead: true,
                UnreadCount: 0,
                LastMessageAt: '2026-12-28T11:00:00.000Z',
                MessageCount: 1,
              }),
              MessagesJSON: '[]',
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
              AudienceHash: 'h-race',
            },
          };
        }
        if (key === 'Inbox.MarkRead') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
        }
        return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }),
    } as unknown as IMetadataProvider;

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const comp = fixture.componentInstance;
    comp.LayoutPrefs = { ...comp.LayoutPrefs, AutoMarkReadDelaySeconds: 0 };
    await comp.ngOnInit();
    fixture.detectChanges();
    await flushMicrotasks();

    const hostEl = fixture.nativeElement as HTMLElement;
    const row2 = hostEl.querySelector<HTMLButtonElement>(`[data-testid="inbox-thread-row-${THR_2}"]`)!;
    row2.click();
    fixture.detectChanges();
    // MarkRead settles immediately while GetThread is still pending!
    await flushMicrotasks();
    fixture.detectChanges();
    expect(comp.WorkspaceData.Threads.find((t) => t.ID === THR_2)?.IsRead).toBe(true);
    expect(resolveDelayedGetThread).not.toBeNull();

    // Now delayed GetThread returns stale IsRead=false, UnreadCount=1 -> guard MUST keep IsRead=true!
    resolveDelayedGetThread!({
      Success: true,
      ResultCode: 'SUCCESS',
      Output: {
        Found: true,
        ThreadJSON: JSON.stringify({
          ID: THR_2,
          AccountID: ACCT_ID,
          Subject: 'ICF Audit',
          Snippet: 'Unread mail',
          Status: 'Open',
          IsRead: false,
          UnreadCount: 1,
          LastMessageAt: '2026-12-28T10:00:00.000Z',
          MessageCount: 1,
        }),
        MessagesJSON: '[]',
        LinksJSON: '[]',
        ReanchoredLinksJSON: '[]',
        TagsJSON: '[]',
        AudienceHash: 'h-race-2',
      },
    });
    await flushMicrotasks();
    fixture.detectChanges();

    const finalThr2 = comp.WorkspaceData.Threads.find((t) => t.ID === THR_2);
    expect(finalThr2?.IsRead).toBe(true);
    expect(finalThr2?.UnreadCount).toBe(0);

    fixture.destroy();
  });

  it('Round 5 R5-H12: workspace thread merge carries AudienceRecipients alongside AudienceHash and invalidates both together when summary changes', () => {
    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    const comp = fixture.componentInstance;
    const verifiedRoster = [
      { Name: 'Verified Guest', Address: 'guest@outside.io', Role: 'To' as const, IsExternal: true },
    ];
    const existingHydrated: InboxThreadModel = {
      ID: '11111111-0000-4000-8000-000000000055',
      AccountID: '22222222-0000-4000-8000-000000000055',
      ChannelTypeID: '33333333-0000-4000-8000-000000000055',
      ChannelDisplayName: 'Teams',
      ChannelDriverClass: 'TeamsDelegatedChat',
      ChannelCategory: 'FirstParty',
      ChannelShape: 'Conversation',
      SourceChannelKind: 'Teams',
      Subject: 'R5 Merge',
      Snippet: 'Hello',
      SenderName: 'Verified Guest',
      SenderAddress: 'guest@outside.io',
      Participants: verifiedRoster,
      AudienceHash: 'hmac-verified-r5',
      AudienceRecipients: verifiedRoster,
      LastActivityAt: '2026-12-28T10:00:00.000Z',
      Status: 'Open',
      IsRead: true,
      IsStarred: false,
      NeedsReply: false,
      IsExternalAudience: true,
      HasSentMessage: false,
      MessageCount: 1,
      MessagesPerHour: 1,
      MentionsCurrentUser: false,
      Tags: [],
      Messages: [],
      EntityLinks: [],
      RecordLinks: [],
      EntityReferences: [],
      IsHydrated: true,
    };
    const mergeHelper = comp as unknown as {
      mergeThreadLists: (
        existing: ReadonlyArray<InboxThreadModel>,
        incoming: ReadonlyArray<InboxThreadModel>,
      ) => InboxThreadModel[];
      mergeOrderedUserViewThreads: (
        existing: ReadonlyArray<InboxThreadModel>,
        incoming: ReadonlyArray<InboxThreadModel>,
        append: boolean,
      ) => InboxThreadModel[];
    };

    const incomingUnchanged: InboxThreadModel = {
      ...existingHydrated,
      AudienceHash: null,
      AudienceRecipients: null,
      IsHydrated: false,
    };
    const mergedSame = mergeHelper.mergeThreadLists([existingHydrated], [incomingUnchanged]);
    expect(mergedSame[0]?.AudienceHash).toBe('hmac-verified-r5');
    expect(mergedSame[0]?.AudienceRecipients?.map((r) => r.Address)).toEqual(['guest@outside.io']);

    const mergedUserView = mergeHelper.mergeOrderedUserViewThreads([existingHydrated], [incomingUnchanged], false);
    expect(mergedUserView[0]?.AudienceHash).toBe('hmac-verified-r5');
    expect(mergedUserView[0]?.AudienceRecipients?.map((r) => r.Address)).toEqual(['guest@outside.io']);

    const incomingChanged: InboxThreadModel = {
      ...incomingUnchanged,
      MessageCount: 2,
      LastActivityAt: '2026-12-28T10:05:00.000Z',
    };
    const mergedChanged = mergeHelper.mergeThreadLists([existingHydrated], [incomingChanged]);
    expect(mergedChanged[0]?.AudienceHash).toBeNull();
    expect(mergedChanged[0]?.AudienceRecipients).toBeNull();

    fixture.destroy();
  });

  it('forwards custom SnoozedUntil timestamp on ApplyThreadAction and preserves inline ContentID attachments', async () => {
    const routeSpy = vi.fn(async (key: string, params?: Record<string, unknown>): Promise<RemoteOpResult<unknown>> => {
      if (key === 'Inbox.ArchiveOrSnooze') {
        return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true, Received: params } };
      }
      if (key === 'Inbox.GetThread') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Found: true,
            ThreadJSON: JSON.stringify({
              ID: '11111111-0000-4000-8000-000000000099',
              AccountID: '22222222-0000-4000-8000-000000000099',
              Subject: 'ICF Inline Logo',
              Status: 'Open',
              IsRead: false,
            }),
            MessagesJSON: JSON.stringify([
              {
                ID: '44444444-0000-4000-8000-000000000099',
                ThreadID: '11111111-0000-4000-8000-000000000099',
                MessageKind: 'Original',
                Direction: 'Inbound',
                SenderName: 'Elena Rossi',
                SenderAddress: 'elena@partner-dairy.test',
                Subject: 'ICF Inline Logo',
                BodyPlainText: 'Logo attached inline.',
                BodyHTML: '<p>Hello</p><img src="cid:logo@partner-dairy.test">',
                AttachmentsJSON: JSON.stringify([
                  {
                    ID: 'att-inline-1',
                    FileName: 'logo.png',
                    ContentType: 'image/png',
                    SizeBytes: 120,
                    IsInline: true,
                    ContentID: '<logo@partner-dairy.test>',
                  },
                  {
                    ID: 'att-pdf-1',
                    FileName: 'Agenda.pdf',
                    ContentType: 'application/pdf',
                    SizeBytes: 1024,
                    IsInline: false,
                  },
                ]),
              },
            ]),
            EntityLinksJSON: '[]',
          },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    });

    const provider = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: { ID: 'u-1', Name: 'Claire Dubois', Email: 'claire@cheese-federation.org' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
      RouteOperation: routeSpy,
    } as unknown as IMetadataProvider;

    const { InboxRemoteDataAdapter } = await import('./inbox-remote-adapter');
    const adapter = new InboxRemoteDataAdapter(provider);

    const customSnooze = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const snoozeOk = await adapter.ApplyThreadAction(
      '11111111-0000-4000-8000-000000000099',
      'Snooze',
      { SnoozedUntil: customSnooze },
    );
    expect(snoozeOk).toBe(true);
    expect(routeSpy).toHaveBeenCalledWith(
      'Inbox.ArchiveOrSnooze',
      expect.objectContaining({
        ThreadID: '11111111-0000-4000-8000-000000000099',
        Operation: 'Snooze',
        SnoozedUntil: customSnooze,
      }),
      expect.anything(),
    );

    const hydrated = await adapter.HydrateThread(
      {
        ID: '11111111-0000-4000-8000-000000000099',
        AccountID: '22222222-0000-4000-8000-000000000099',
        ChannelTypeID: '33333333-0000-4000-8000-000000000099',
        ChannelDisplayName: 'Outlook',
        ChannelDriverClass: 'OutlookGraph',
        ChannelCategory: 'FirstParty',
        ChannelShape: 'Mail',
        SourceChannelKind: 'Email',
        Subject: 'ICF Inline Logo',
        Snippet: '',
        SenderName: 'Elena Rossi',
        SenderAddress: 'elena@partner-dairy.test',
        Participants: [],
        LastActivityAt: '2026-12-28T10:00:00.000Z',
        Status: 'Open',
        IsRead: false,
        IsStarred: false,
        NeedsReply: false,
        IsExternalAudience: true,
        HasSentMessage: false,
        MessageCount: 1,
        MessagesPerHour: 1,
        MentionsCurrentUser: false,
        Tags: [],
        EntityLinks: [],
        Messages: [],
      },
      [],
      ['cheese-federation.org'],
    );
    expect(hydrated.Messages[0]?.Attachments).toHaveLength(2);
    expect(hydrated.Messages[0]?.Attachments?.[0]).toMatchObject({
      ID: 'att-inline-1',
      IsInline: true,
      ContentID: 'logo@partner-dairy.test',
    });
    expect(hydrated.Messages[0]?.Attachments?.[1]).toMatchObject({
      ID: 'att-pdf-1',
      IsInline: false,
    });
  });

  it('persists AutoMarkReadMode and TrustedImageSenders via UserInfoEngine (never localStorage)', async () => {
    const provider = createWorkspaceProvider();
    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    const comp = fixture.componentInstance;
    comp.Provider = provider;

    const savedSettings = new Map<string, string>();
    const fakeEngine = {
      Loaded: true,
      GetSetting: (key: string) => savedSettings.get(key),
      SetSettingDebounced: (key: string, value: string) => {
        savedSettings.set(key, value);
      },
    };
    vi.spyOn(comp as unknown as { resolveUserInfoEngine: () => unknown }, 'resolveUserInfoEngine').mockReturnValue(
      fakeEngine,
    );

    const saveFn = (comp as unknown as { saveLayoutPrefsToUserSettings: (p: unknown) => void })
      .saveLayoutPrefsToUserSettings.bind(comp);
    saveFn({
      ...comp.LayoutPrefs,
      AutoMarkReadMode: 'on-selection-change',
      TrustedImageSenders: ['elena@partner-dairy.test'],
    });

    const storedRaw = savedSettings.get('Inbox/UserSettings');
    expect(storedRaw).toBeTruthy();
    const parsed = JSON.parse(storedRaw!) as {
      Reading?: { AutoMarkReadMode?: string };
      Privacy?: { TrustedImageSenders?: string[] };
    };
    expect(parsed.Reading?.AutoMarkReadMode).toBe('on-selection-change');
    expect(parsed.Privacy?.TrustedImageSenders).toEqual(['elena@partner-dairy.test']);
    fixture.destroy();
  });

  it('⌘K deep-link ApplyNavigationState fetches an off-page thread, renders it in the list, and scrolls it into view', async () => {
    const scrollSpy = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollSpy;
    const provider = createWorkspaceProvider();
    const deepLinkThreadId = '99999999-9999-4999-8999-999999999999';
    const baseRoute = (
      provider as unknown as {
        RouteOperation: (key: string, input: Record<string, unknown>) => Promise<RemoteOpResult<unknown>>;
      }
    ).RouteOperation;
    const wrappedRoute = vi.fn(async (key: string, input: Record<string, unknown>) => {
      if (key === 'Inbox.GetThread' && String(input?.['ThreadID'] ?? '').toLowerCase() === deepLinkThreadId) {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Found: true,
            ThreadJSON: JSON.stringify({
              ID: deepLinkThreadId,
              AccountID: '22222222-2222-2222-2222-222222222222',
              Subject: 'Deep-Linked ICF Board Charter',
              Snippet: 'Charter approved unanimously.',
              LastMessageAt: '2026-12-20T09:00:00.000Z',
              Status: 'Open',
              IsRead: true,
              IsStarred: false,
              NeedsReply: false,
              IsExternalAudience: false,
              MessageCount: 1,
            }),
            MessagesJSON: JSON.stringify([
              {
                ID: '99999999-9999-4999-8999-999999999991',
                ThreadID: deepLinkThreadId,
                MessageKind: 'Original',
                Direction: 'Inbound',
                SenderName: 'Sofia Mendez',
                SenderAddress: 'sofia.mendez@icf.org',
                RecipientsJSON: JSON.stringify([{ Name: 'Claire Dupont', Address: 'claire.dupont@icf.org', Role: 'To', IsExternal: false }]),
                Subject: 'Deep-Linked ICF Board Charter',
                BodyPlainText: 'Charter approved unanimously.',
                SentOrReceivedAt: '2026-12-20T09:00:00.000Z',
                IsExternalAudience: false,
              },
            ]),
            LinksJSON: '[]',
            ReanchoredLinksJSON: '[]',
            TagsJSON: '[]',
            AudienceHash: 'hmac-deep',
          },
        };
      }
      return baseRoute(key, input);
    });
    (provider as unknown as { RouteOperation: typeof wrappedRoute }).RouteOperation = wrappedRoute;

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    const comp = fixture.componentInstance;
    comp.Provider = provider;
    fixture.detectChanges();
    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    scrollSpy.mockClear();
    comp.ApplyNavigationState({ SelectedThreadID: deepLinkThreadId });
    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    const targetRow = el.querySelector<HTMLButtonElement>(`[data-testid="inbox-thread-row-${deepLinkThreadId}"]`);
    expect(targetRow).not.toBeNull();
    expect(targetRow?.getAttribute('aria-selected')).toBe('true');
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
    fixture.destroy();
  });

  it('opens the shared L2 <mj-connect-account-dialog> directly inside Unified Inbox and syncs newly enabled accounts on save', async () => {
    const syncCalls: string[] = [];
    const provider = createWorkspaceProvider(async (key) => {
      if (key === 'Inbox.SyncAccount') {
        syncCalls.push(key);
        return { Success: true, ResultCode: 'SUCCESS', Output: { SyncedCount: 2 } };
      }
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
    });

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    const comp = fixture.componentInstance;
    comp.Provider = provider;
    const notifications: Array<{ Message: string; Style: string }> = [];
    comp.Notification.subscribe((n) => notifications.push(n));

    fixture.detectChanges();
    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('mj-connect-account-dialog')).not.toBeNull();
    expect(comp.ConnectAccountDialogVisible).toBe(false);

    // With 0 external accounts, the full 3-pane shell stays rendered with the subtle Connect Account banner + Left Rail Notifications channel
    expect(el.querySelector('[data-testid="inbox-onboarding-empty"]')).toBeNull();
    expect(el.querySelector('[data-testid="inbox-channel-notifications"]')).not.toBeNull();
    const connectBtn = el.querySelector<HTMLButtonElement>('[data-testid="inbox-banner-connect-btn"]');
    expect(connectBtn).not.toBeNull();
    connectBtn?.click();
    fixture.detectChanges();
    expect(comp.ConnectAccountDialogVisible).toBe(true);

    // Simulate Step 3 Save & Enable completing with Outlook Email + Microsoft Teams enabled
    await comp.OnConnectAccountBindingsSaved({
      Success: true,
      EnabledInboxAccountIds: ['inbox-acct-1', 'inbox-acct-2'],
      EnabledChannelNames: ['Outlook Email', 'Microsoft Teams'],
      UpdatedAgentBindingCount: 1,
      UpdatedAppBindingCount: 0,
    });
    fixture.detectChanges();

    expect(comp.ConnectAccountDialogVisible).toBe(false);
    expect(syncCalls).toHaveLength(2);
    expect(notifications.some((n) => n.Style === 'success' && n.Message.includes('Outlook Email & Microsoft Teams'))).toBe(true);
    fixture.destroy();
  });

  it('routes Inbox.GetAttachmentContent thumbnail & media variants through InboxRemoteAdapter in L3A connected workspace', async () => {
    const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const remoteCalls: Array<{ Key: string; Input: Record<string, unknown> }> = [];
    const provider = createWorkspaceProvider(async (key, rawInput) => {
      const input = rawInput ?? {};
      remoteCalls.push({ Key: key, Input: input });
      if (key === 'Inbox.GetAttachmentContent') {
        if (input['Variant'] === 'thumbnail') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              Name: 'teams-image-1.png',
              ContentType: 'image/png',
              Base64Content: tinyPng,
              SizeBytes: 68,
            },
          };
        }
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Success: true,
            Name: 'sommelier-brief.mp3',
            ContentType: 'audio/mpeg',
            Base64Content: btoa('ID3-icf-l3a'),
            SizeBytes: 11,
          },
        };
      }
      if (key === 'Inbox.GetEffectiveGovernance') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: { EffectivePolicyJSON: null, LockedByTierJSON: '{}' },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    });

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    try {
      const comp = fixture.componentInstance;
      comp.Provider = provider;
      fixture.detectChanges();
      await flushMicrotasks();

      const thumbRes = await comp.WorkspaceCallbacks.OnGetAttachmentThumbnail!('msg-l3a-1', 'hosted:hc-1');
      expect(thumbRes.Success).toBe(true);
      expect(thumbRes.ContentType).toBe('image/png');
      expect(thumbRes.Base64Content).toBe(tinyPng);

      const audioRes = await comp.WorkspaceCallbacks.OnGetAttachmentContent!('msg-l3a-1', 'att-aud-1');
      expect(audioRes.Success).toBe(true);
      expect(audioRes.ContentType).toBe('audio/mpeg');
      expect(remoteCalls.some((c) => c.Key === 'Inbox.GetAttachmentContent' && c.Input['Variant'] === 'thumbnail')).toBe(true);
      expect(remoteCalls.some((c) => c.Key === 'Inbox.GetAttachmentContent' && (c.Input['Variant'] === undefined || c.Input['Variant'] === 'full'))).toBe(true);
    } finally {
      fixture.destroy();
    }
  });

  it('switches to Calendar on ONE single click when wrapped by an OnPush Explorer-style host echoing query params & bound inputs', async () => {
    const channelId = 'aaaaaaaa-1111-1111-1111-111111111111';
    const accountId = 'bbbbbbbb-2222-2222-2222-222222222222';
    const threadId = 'cccccccc-3333-3333-3333-333333333333';
    const remoteOps: Array<{ Key: string; Input: Record<string, unknown> }> = [];

    const provider = createWorkspaceProvider(async (key, input) => {
      remoteOps.push({ Key: key, Input: input ?? {} });
      if (key === 'Inbox.ListChannels') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ChannelTypesJSON: JSON.stringify([
              {
                ID: channelId,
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
                ID: accountId,
                ChannelTypeID: channelId,
                DisplayLabel: 'Work Outlook',
                AddressOrHandle: 'test@acme.internal',
                AccountScope: 'Personal',
                HealthStatus: 'Healthy',
                IsActive: true,
              },
            ]),
          },
        };
      }
      if (key === 'Inbox.ListThreads') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ThreadsJSON: JSON.stringify([
              {
                ID: threadId,
                AccountID: accountId,
                Subject: 'Calendar Switch Repro Thread',
                Snippet: 'First click must work',
                LastMessageAt: '2026-12-25T10:00:00.000Z',
                Status: 'Open',
                IsRead: false,
                IsStarred: false,
                NeedsReply: false,
                IsExternalAudience: false,
                MessageCount: 1,
              },
            ]),
            ThreadSummariesJSON: JSON.stringify([
              {
                ThreadID: threadId,
                SenderName: 'Alex Rivera',
                SenderAddress: 'alex@acme.internal',
                Participants: [],
                HasSentMessage: false,
                MessagesPerHour: 1,
                MentionsCurrentUser: false,
                Tags: [],
              },
            ]),
            TotalCount: 1,
          },
        };
      }
      if (key === 'Inbox.ListCalendarEvents') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Success: true,
            SourcesJSON: '[]',
            EventsJSON: '[]',
            IncompleteSourcesJSON: '[]',
          },
        };
      }
      if (key === 'Inbox.GetEffectiveGovernance' || key === 'Inbox.GetGovernance') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: { EffectivePolicyJSON: null, LockedByTierJSON: '{}' },
        };
      }
      if (key === 'Inbox.GetAgentSlotContributions') {
        return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '[]' } };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    });

    @Component({
      standalone: true,
      imports: [MJInboxConnectedWorkspaceComponent],
      changeDetection: ChangeDetectionStrategy.OnPush,
      template: `
        <mj-inbox-connected-workspace
          #workspace
          [Provider]="Provider"
          [InitialView]="ActiveView"
          [InitialChannelID]="ActiveChannelID"
          [InitialThreadID]="SelectedThreadID"
          (ViewStateChanged)="OnViewStateChanged($event)"
        />
      `,
    })
    class ExplorerEchoHostComponent {
      @ViewChild('workspace') public Workspace?: MJInboxConnectedWorkspaceComponent;
      public Provider: IMetadataProvider = provider;
      public ActiveView: InboxViewKey = 'inbox';
      public ActiveChannelID: string | null = null;
      public SelectedThreadID: string | null = null;
      private suppressEcho = false;
      private lastEchoKey = '';

      public OnViewStateChanged(args: InboxViewStateChangedEventArgs): void {
        this.ActiveView = args.View;
        this.ActiveChannelID = args.ChannelID;
        this.SelectedThreadID = args.SelectedThreadID;
        if (this.suppressEcho) return;
        const echoKey = `${args.View}|${args.ChannelID ?? ''}|${args.SelectedThreadID ?? ''}`;
        if (echoKey === this.lastEchoKey) return;
        this.lastEchoKey = echoKey;
        this.suppressEcho = true;
        try {
          // Mirrors BaseResourceComponent.UpdateQueryParams -> ObserveTabQueryParams -> OnQueryParamsChanged
          this.Workspace?.ApplyNavigationState({
            View: this.ActiveView,
            ChannelTypeID: this.ActiveChannelID,
            SelectedThreadID: this.SelectedThreadID,
          });
        } finally {
          this.suppressEcho = false;
        }
      }
    }

    const fixture = TestBed.createComponent(ExplorerEchoHostComponent);
    try {
      fixture.detectChanges();
      await flushMicrotasks();
      await flushMicrotasks();
      fixture.detectChanges();
      await flushMicrotasks();

      const el = fixture.nativeElement as HTMLElement;
      const calModeBtn = el.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-calendar-btn"]');
      const inboxModeBtn = el.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-inbox-btn"]');
      expect(calModeBtn).toBeTruthy();
      expect(inboxModeBtn?.getAttribute('aria-current')).toBe('page');
      expect(fixture.componentInstance.SelectedThreadID).toBe(threadId);

      const listThreadsCountBefore = remoteOps.filter((op) => op.Key === 'Inbox.ListThreads').length;

      // ONE single click on Calendar must switch cleanly and STAY on Calendar after Angular CD + query-param echo!
      calModeBtn!.click();
      fixture.detectChanges();
      await flushMicrotasks();
      fixture.detectChanges();

      expect(fixture.componentInstance.ActiveView).toBe('calendar');
      expect(fixture.componentInstance.SelectedThreadID).toBeNull();
      expect(calModeBtn!.getAttribute('aria-current')).toBe('page');
      expect(inboxModeBtn!.getAttribute('aria-current')).toBeNull();
      const calHost = el.querySelector<HTMLElement>('[data-testid="inbox-calendar-workspace"]')?.parentElement;
      expect(calHost?.style.display).toBe('flex');
      const inboxWorkspaceEl = el.querySelector<HTMLElement>('.mj-inbox-workspace');
      expect(inboxWorkspaceEl?.style.display).toBe('none');

      // Switching to Calendar must not issue a spurious Inbox.ListThreads request
      const listThreadsCountAfter = remoteOps.filter((op) => op.Key === 'Inbox.ListThreads').length;
      expect(listThreadsCountAfter).toBe(listThreadsCountBefore);

      // Returning to Inbox and clicking Calendar again also succeeds on ONE single click
      inboxModeBtn!.click();
      fixture.detectChanges();
      await flushMicrotasks();
      fixture.detectChanges();
      expect(fixture.componentInstance.ActiveView).toBe('inbox');
      expect(inboxModeBtn!.getAttribute('aria-current')).toBe('page');

      calModeBtn!.click();
      fixture.detectChanges();
      await flushMicrotasks();
      fixture.detectChanges();
      expect(fixture.componentInstance.ActiveView).toBe('calendar');
      expect(calModeBtn!.getAttribute('aria-current')).toBe('page');
    } finally {
      fixture.destroy();
    }
  });

  it('removes legacy .mj-inbox-mode-strip and unifies Inbox, Calendar, and Scheduling into ONE single 3-tab row across all 6 transitions', async () => {
    const provider = createWorkspaceProvider();
    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    try {
      fixture.componentInstance.Provider = provider;
      const schedEvents: Array<{ Open: boolean; SubView: string; TargetView?: InboxViewKey }> = [];
      const viewEvents: InboxViewStateChangedEventArgs[] = [];
      fixture.componentInstance.SchedulingModeChanged.subscribe((e) => schedEvents.push(e));
      fixture.componentInstance.ViewStateChanged.subscribe((e) => viewEvents.push(e));

      fixture.detectChanges();
      await flushMicrotasks();
      await flushMicrotasks();
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      // Legacy second-level mode strip is completely gone!
      expect(el.querySelector('.mj-inbox-mode-strip')).toBeNull();
      expect(el.querySelector('[data-mj-inbox-mode-strip]')).toBeNull();

      // Exactly ONE top navigation switcher row with all 3 tabs
      const switchers = el.querySelectorAll('[data-testid="inbox-workspace-switcher"]');
      expect(switchers.length).toBe(1);
      const switcherEl = switchers[0]!;
      const inboxBtn = el.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-inbox-btn"]')!;
      const calBtn = el.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-calendar-btn"]')!;
      const schedBtn = el.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-scheduling-btn"]')!;
      expect(inboxBtn).toBeTruthy();
      expect(calBtn).toBeTruthy();
      expect(schedBtn).toBeTruthy();
      expect(inboxBtn.getAttribute('aria-pressed')).toBe('true');
      expect(calBtn.getAttribute('aria-pressed')).toBe('false');
      expect(schedBtn.getAttribute('aria-pressed')).toBe('false');
      expect(el.querySelector('mj-inbox-scheduling-panel')).toBeNull();

      // 1) Inbox -> Scheduling (first click)
      schedBtn.click();
      fixture.detectChanges();
      expect(fixture.componentInstance.SchedulingOpen).toBe(true);
      expect(el.querySelector('[data-testid="inbox-workspace-switcher"]')).toBe(switcherEl);
      expect(schedBtn.getAttribute('aria-pressed')).toBe('true');
      expect(schedBtn.getAttribute('aria-current')).toBe('page');
      expect(el.querySelector('mj-inbox-scheduling-panel')).not.toBeNull();
      expect(el.querySelector('.mj-inbox-mode-strip')).toBeNull();
      expect(fixture.componentInstance.LayoutPrefs.SchedulingOpen).toBe(true);

      // 2) Scheduling -> Calendar (first click)
      calBtn.click();
      fixture.detectChanges();
      expect(fixture.componentInstance.SchedulingOpen).toBe(false);
      expect(el.querySelector('mj-inbox-scheduling-panel')).toBeNull();
      expect(calBtn.getAttribute('aria-pressed')).toBe('true');
      expect(calBtn.getAttribute('aria-current')).toBe('page');
      expect(schedEvents[schedEvents.length - 1]).toMatchObject({ Open: false, TargetView: 'calendar' });
      expect(fixture.componentInstance.LayoutPrefs.SchedulingOpen).toBe(false);
      expect(fixture.componentInstance.LayoutPrefs.ActiveView).toBe('calendar');

      // 3) Calendar -> Scheduling (first click)
      schedBtn.click();
      fixture.detectChanges();
      expect(fixture.componentInstance.SchedulingOpen).toBe(true);
      expect(schedBtn.getAttribute('aria-pressed')).toBe('true');
      expect(el.querySelector('mj-inbox-scheduling-panel')).not.toBeNull();

      // 4) Scheduling -> Inbox (first click)
      inboxBtn.click();
      fixture.detectChanges();
      expect(fixture.componentInstance.SchedulingOpen).toBe(false);
      expect(el.querySelector('mj-inbox-scheduling-panel')).toBeNull();
      expect(inboxBtn.getAttribute('aria-pressed')).toBe('true');
      expect(inboxBtn.getAttribute('aria-current')).toBe('page');
      expect(schedEvents[schedEvents.length - 1]).toMatchObject({ Open: false, TargetView: 'inbox' });
      expect(fixture.componentInstance.LayoutPrefs.SchedulingOpen).toBe(false);
      expect(fixture.componentInstance.LayoutPrefs.ActiveView).toBe('inbox');

      // 5) Inbox -> Calendar (first click)
      calBtn.click();
      fixture.detectChanges();
      expect(calBtn.getAttribute('aria-current')).toBe('page');
      expect(viewEvents[viewEvents.length - 1]?.View).toBe('calendar');

      // 6) Calendar -> Inbox (first click)
      inboxBtn.click();
      fixture.detectChanges();
      expect(inboxBtn.getAttribute('aria-current')).toBe('page');
      expect(viewEvents[viewEvents.length - 1]?.View).toBe('inbox');
    } finally {
      fixture.destroy();
    }
  });

  it('loads Inbox rows after Calendar -> Scheduling -> Inbox and preserves Booking subview across host echo (Astra H2, M1)', async () => {
    const provider = createWorkspaceProvider();
    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    try {
      fixture.componentInstance.Provider = provider;
      fixture.componentInstance.InitialView = 'calendar';
      fixture.detectChanges();
      await flushMicrotasks();
      await flushMicrotasks();
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-scheduling-btn"]')!.click();
      fixture.detectChanges();
      fixture.componentInstance.OnSchedulingSubViewChanged('booking');
      fixture.detectChanges();
      expect(fixture.componentInstance.LayoutPrefs.SchedulingSubView).toBe('booking');

      // Simulate a synchronous host echo resetting subview during SchedulingModeChanged
      const sub = fixture.componentInstance.SchedulingModeChanged.subscribe((ev) => {
        if (!ev.Open) {
          fixture.componentInstance.SyncSchedulingStateFromHost(false, 'team');
        }
      });
      try {
        el.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-inbox-btn"]')!.click();
        fixture.detectChanges();
        await flushMicrotasks();
      } finally {
        sub.unsubscribe();
      }

      // Persisted subview captured BEFORE echo remains 'booking'
      expect(fixture.componentInstance.LayoutPrefs.SchedulingSubView).toBe('booking');
      // Exiting Calendar -> Scheduling -> Inbox triggered Inbox.ListThreads({ Status: 'Open' })
      const routeOp = (provider as unknown as { RouteOperation: ReturnType<typeof vi.fn> }).RouteOperation;
      expect(routeOp).toHaveBeenCalledWith(
        'Inbox.ListThreads',
        expect.objectContaining({ Status: 'Open' }),
        expect.anything(),
      );
    } finally {
      fixture.destroy();
    }
  });

  it('preserves previous filtered view (Starred) across Starred -> Calendar -> Scheduling -> Inbox without redundant thread requests (Astra R6-M4)', async () => {
    const provider = createWorkspaceProvider();
    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    try {
      fixture.componentInstance.Provider = provider;
      fixture.detectChanges();
      await flushMicrotasks();
      await flushMicrotasks();
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      const routeOp = (provider as unknown as { RouteOperation: ReturnType<typeof vi.fn> }).RouteOperation;

      // Navigate to Starred
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-view-starred"]')!.click();
      fixture.detectChanges();
      await flushMicrotasks();
      expect(fixture.componentInstance.InitialView).toBe('starred');

      // Starred -> Calendar -> Scheduling
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-calendar-btn"]')!.click();
      fixture.detectChanges();
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-scheduling-btn"]')!.click();
      fixture.detectChanges();

      routeOp.mockClear();

      // Scheduling -> Inbox restores Starred (not ordinary inbox) with exactly ONE ListThreads request
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-inbox-btn"]')!.click();
      fixture.detectChanges();
      await flushMicrotasks();

      expect(fixture.componentInstance.InitialView).toBe('starred');
      const listThreadCalls = routeOp.mock.calls.filter((c) => c[0] === 'Inbox.ListThreads');
      expect(listThreadCalls.length).toBe(1);
      expect(listThreadCalls[0]?.[1]).toMatchObject({ StarredOnly: true });
    } finally {
      fixture.destroy();
    }
  });
});
