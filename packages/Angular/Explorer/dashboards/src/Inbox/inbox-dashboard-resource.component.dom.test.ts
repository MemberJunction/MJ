import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EMPTY } from 'rxjs';
import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  RunView,
  type ApplicationInfo,
  type IMetadataProvider,
  type RunViewResult,
} from '@memberjunction/core';
import { MJEventType, MJGlobal } from '@memberjunction/global';
import { ArtifactFileService } from '@memberjunction/ng-artifacts';
import { NavigationService } from '@memberjunction/ng-shared';
import { TourSignals } from '@memberjunction/tours-runtime';
import { INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID } from '@memberjunction/inbox-core';
import { InboxDashboardResourceComponent } from './inbox-dashboard-resource.component';
import { INBOX_APPLICATION_ID } from './inbox-record-openers';

type MockApplicationStub = Pick<ApplicationInfo, 'ID' | 'Name' | 'Path'>;
type MockMetadataProviderStub = Pick<IMetadataProvider, 'Applications' | 'EntityByName'>;

function toMetadataProvider(stub: MockMetadataProviderStub): IMetadataProvider {
  return stub as unknown as IMetadataProvider;
}

function toApplications(apps: MockApplicationStub[]): ApplicationInfo[] {
  return apps as unknown as ApplicationInfo[];
}

function createRunViewResult<T>(results: T[]): RunViewResult<T> {
  return {
    Success: true,
    Results: results,
    RowCount: results.length,
    TotalRowCount: results.length,
    ExecutionTime: 0,
    ErrorMessage: '',
  } satisfies Pick<
    RunViewResult<T>,
    'Success' | 'Results' | 'RowCount' | 'TotalRowCount' | 'ExecutionTime' | 'ErrorMessage'
  >;
}

class TestableInboxDashboardResource extends InboxDashboardResourceComponent {
  public MockQueryParams: Record<string, string> = {};
  public MockApplications: MockApplicationStub[] = [];
  public readonly UpdateQueryParamsSpy = vi.fn();
  public readonly NotifyLoadCompleteSpy = vi.fn();

  public override get ProviderToUse(): IMetadataProvider {
    const stub = {
      Applications: toApplications(this.MockApplications),
      EntityByName: () => undefined,
    } satisfies Pick<IMetadataProvider, 'Applications' | 'EntityByName'>;
    return toMetadataProvider(stub);
  }

  protected override GetQueryParams(): Record<string, string> {
    return this.MockQueryParams;
  }

  protected override UpdateQueryParams(params: Record<string, string | null>): void {
    this.UpdateQueryParamsSpy(params);
  }

  protected override NotifyLoadComplete(): void {
    this.NotifyLoadCompleteSpy();
  }
}

describe('InboxDashboardResourceComponent — notifications deep-link & session auto-adopt', () => {
  const adoptSessionApplication = vi.fn().mockReturnValue(true);
  const checkAppAccess = vi.fn().mockReturnValue({ status: 'not_installed', canInstall: true });
  const getAppById = vi.fn().mockReturnValue(undefined);
  const getAppByName = vi.fn((name: string) => (name === 'Chat' ? { ID: 'chat-app-id', Name: 'Chat' } : undefined));
  const switchToApp = vi.fn().mockResolvedValue(true);
  const switchToAppByNameOrID = vi.fn().mockResolvedValue(true);
  const openDashboard = vi.fn();
  const openView = vi.fn();
  const openQuery = vi.fn();
  const setAgentContext = vi.fn();
  const setAgentClientTools = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    adoptSessionApplication.mockReturnValue(true);
    checkAppAccess.mockReturnValue({ status: 'not_installed', canInstall: true });
    getAppById.mockReturnValue(undefined);
    getAppByName.mockImplementation((name: string) =>
      name === 'Chat' ? { ID: 'chat-app-id', Name: 'Chat' } : undefined,
    );
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } },
        { provide: ArtifactFileService, useValue: { GetDownloadUrl: vi.fn().mockResolvedValue('') } },
        {
          provide: NavigationService,
          useValue: {
            QueryParamChanged$: EMPTY,
            AppManager: {
              AdoptSessionApplication: adoptSessionApplication,
              CheckAppAccess: checkAppAccess,
              GetAppById: getAppById,
              GetAppByName: getAppByName,
            },
            SwitchToApp: switchToApp,
            SwitchToAppByNameOrID: switchToAppByNameOrID,
            OpenDashboard: openDashboard,
            OpenView: openView,
            OpenQuery: openQuery,
            SetAgentContext: setAgentContext,
            SetAgentClientTools: setAgentClientTools,
          },
        },
      ],
    });
  });

  it('auto-adopts the Inbox app for the session and maps ?view=notifications onto the native Notifications channel (Decision A1)', () => {
    const comp = TestBed.runInInjectionContext(() => new TestableInboxDashboardResource());
    comp.MockQueryParams = {
      view: 'notifications',
      notification: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    };

    comp.ngOnInit();

    expect(adoptSessionApplication).toHaveBeenCalledWith(INBOX_APPLICATION_ID);
    expect(comp.ActiveView).toBe('inbox');
    expect(comp.ActiveChannelID).toBe(INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID);
    expect(comp.ActiveAccountID).toBeNull();
    expect(comp.ExplicitQueryParams.View).toBe(true);
    expect(comp.ExplicitQueryParams.Channel).toBe(true);
    expect(comp.SelectedNotificationID).toBe('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
  });

  it('switches from a previously active Teams/Outlook channel and view directly to Notifications when Bell query params arrive via OnQueryParamsChanged', () => {
    const comp = TestBed.runInInjectionContext(() => new TestableInboxDashboardResource());
    const applyNavigationState = vi.fn();
    Reflect.set(comp, 'workspace', {
      ApplyNavigationState: applyNavigationState,
      SyncSchedulingStateFromHost: vi.fn(),
    });

    // User was previously viewing Needs You filtered to Teams Channels
    comp.MockQueryParams = {
      view: 'needsYou',
      channel: 'ch-teams-channels-1',
      account: 'acct-teams-1',
    };
    comp.ngOnInit();
    expect(comp.ActiveView).toBe('needsYou');
    expect(comp.ActiveChannelID).toBe('ch-teams-channels-1');
    expect(comp.ActiveAccountID).toBe('acct-teams-1');

    // User clicks the top-bar Bell icon -> delivers { channel: 'notifications' }
    Reflect.get(comp, 'OnQueryParamsChanged').call(comp, { channel: 'notifications' }, 'deeplink');

    expect(comp.ActiveView).toBe('inbox');
    expect(comp.ActiveChannelID).toBe(INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID);
    expect(comp.ActiveAccountID).toBeNull();
    expect(comp.ExplicitQueryParams.Channel).toBe(true);
    expect(comp.ExplicitQueryParams.View).toBe(true);
    expect(applyNavigationState).toHaveBeenCalledWith({
      View: 'inbox',
      ChannelTypeID: INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID,
      AccountID: null,
      SelectedThreadID: null,
    });
  });

  it('maps ?channel=notifications directly onto the native Notifications channel', () => {
    const comp = TestBed.runInInjectionContext(() => new TestableInboxDashboardResource());
    comp.MockQueryParams = {
      channel: 'notifications',
    };

    comp.ngOnInit();

    expect(comp.ActiveView).toBe('inbox');
    expect(comp.ActiveChannelID).toBe(INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID);
  });

  it('syncs ?notification=<id> query param and clears ?thread when notification selection changes', () => {
    const comp = TestBed.runInInjectionContext(() => new TestableInboxDashboardResource());

    comp.OnNotificationSelected('12345678-1234-1234-1234-1234567890ab');

    expect(comp.SelectedNotificationID).toBe('12345678-1234-1234-1234-1234567890ab');
    expect(comp.UpdateQueryParamsSpy).toHaveBeenCalledWith({
      notification: '12345678-1234-1234-1234-1234567890ab',
      thread: null,
    });
  });

  it('dispatches TourSignals launchRequest for comm.inbox-connect-accounts guided tour', () => {
    const comp = TestBed.runInInjectionContext(() => new InboxDashboardResourceComponent());
    const emitSpy = vi.spyOn(TourSignals.Instance, 'Emit');

    comp.OnStartConnectTourRequested();

    expect(emitSpy).toHaveBeenCalledWith('core.tour.launchRequest', {
      tourKey: 'comm.inbox-connect-accounts',
      launchSource: 'Launcher',
    });
  });

  it('routes conversation and dashboard navigation intents via NavigationService', async () => {
    const comp = TestBed.runInInjectionContext(() => new InboxDashboardResourceComponent());

    await comp.OnNotificationNavigateRequested({ Kind: 'dashboard', DashboardID: 'dash-1' });
    expect(openDashboard).toHaveBeenCalledWith('dash-1', 'Dashboard');

    await comp.OnNotificationNavigateRequested({
      Kind: 'conversation',
      ConversationID: 'conv-1',
      MessageID: 'msg-1',
    });
    expect(switchToApp).toHaveBeenCalledWith('chat-app-id', 'Chat', {
      conversationId: 'conv-1',
      messageId: 'msg-1',
    });
  });

  it('routes app intents with CheckAppAccess-gated adoption, blocks mismatched ID/name & unauthorized/disabled adoption, and handles inbox thread intents', async () => {
    const comp = TestBed.runInInjectionContext(() => new TestableInboxDashboardResource());
    comp.MockApplications = [
      { ID: '5EFD8B97-5F08-4B13-A9E7-0598A5994A6E', Name: 'Planning', Path: 'planning' },
      { ID: '99999999-9999-4999-8999-999999999999', Name: 'RestrictedAdmin', Path: 'admin' },
      { ID: '88888888-8888-4888-8888-888888888888', Name: 'DisabledOrgApp', Path: 'disabled-org' },
    ];
    const raiseSpy = vi.spyOn(MJGlobal.Instance, 'RaiseEvent');

    // 1. Authorized unpinned app resolved from authoritative ProviderToUse.Applications
    await comp.OnNotificationNavigateRequested({
      Kind: 'app',
      AppID: '5EFD8B97-5F08-4B13-A9E7-0598A5994A6E',
      AppName: 'Planning',
      NavItemName: 'Approvals',
    });
    expect(checkAppAccess).toHaveBeenCalledWith('planning');
    expect(adoptSessionApplication).toHaveBeenCalledWith('5EFD8B97-5F08-4B13-A9E7-0598A5994A6E');
    expect(switchToApp).toHaveBeenCalledWith(
      '5EFD8B97-5F08-4B13-A9E7-0598A5994A6E',
      'Approvals',
      undefined,
    );

    // 2. Mismatched AppID + AppName (Opus R2 B1): must NEVER check Planning and adopt RestrictedAdmin
    switchToApp.mockClear();
    switchToAppByNameOrID.mockClear();
    adoptSessionApplication.mockClear();
    checkAppAccess.mockClear();
    await comp.OnNotificationNavigateRequested({
      Kind: 'app',
      AppID: '99999999-9999-4999-8999-999999999999',
      AppName: 'Planning',
    });
    expect(checkAppAccess).not.toHaveBeenCalled();
    expect(adoptSessionApplication).not.toHaveBeenCalled();
    expect(switchToApp).not.toHaveBeenCalled();
    expect(switchToAppByNameOrID).not.toHaveBeenCalled();

    // 3. Unauthorized app (CheckAppAccess.canInstall === false) must NOT adopt or fall through to SwitchToAppByNameOrID (Opus R2 B2)
    switchToApp.mockClear();
    switchToAppByNameOrID.mockClear();
    adoptSessionApplication.mockClear();
    checkAppAccess.mockReturnValueOnce({ status: 'disabled', canInstall: false });
    await comp.OnNotificationNavigateRequested({
      Kind: 'app',
      AppID: '99999999-9999-4999-8999-999999999999',
      AppName: 'RestrictedAdmin',
    });
    expect(adoptSessionApplication).not.toHaveBeenCalled();
    expect(switchToApp).not.toHaveBeenCalled();
    expect(switchToAppByNameOrID).not.toHaveBeenCalled();
    expect(raiseSpy).toHaveBeenCalledWith(
      expect.objectContaining({ event: MJEventType.DisplaySimpleNotificationRequest }),
    );

    // 4. AdoptSessionApplication returns false (e.g. org-disabled) must NOT call SwitchToApp or SwitchToAppByNameOrID
    switchToApp.mockClear();
    switchToAppByNameOrID.mockClear();
    adoptSessionApplication.mockReturnValueOnce(false);
    await comp.OnNotificationNavigateRequested({
      Kind: 'app',
      AppID: '88888888-8888-4888-8888-888888888888',
      AppName: 'DisabledOrgApp',
    });
    expect(switchToApp).not.toHaveBeenCalled();
    expect(switchToAppByNameOrID).not.toHaveBeenCalled();

    // 5. Direct inbox thread intent switches thread cleanly
    comp.SelectedNotificationID = 'notif-99';
    comp.ActiveChannelID = INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID;
    await comp.OnNotificationNavigateRequested({
      Kind: 'inbox',
      ThreadID: 'thread-42',
    });
    expect(comp.SelectedNotificationID).toBeNull();
    expect(comp.SelectedThreadID).toBe('thread-42');
    expect(comp.ActiveChannelID).toBeNull();
    expect(comp.UpdateQueryParamsSpy).toHaveBeenCalledWith({
      thread: 'thread-42',
      notification: null,
      channel: null,
    });
  });

  it('resolves SourceConversationDetailID & SourceInboxMessageID via RunView, discards stale async results after selection change, and rejects invalid UUIDs', async () => {
    const comp = TestBed.runInInjectionContext(() => new TestableInboxDashboardResource());
    const raiseSpy = vi.spyOn(MJGlobal.Instance, 'RaiseEvent');

    // 1. Invalid UUID skips RunView and emits user warning toast
    const runViewSpy = vi.spyOn(RunView.prototype, 'RunView');
    await comp.OnNotificationNavigateRequested({ Kind: 'conversation', MessageID: 'not-a-uuid' });
    expect(runViewSpy).not.toHaveBeenCalled();
    expect(raiseSpy).toHaveBeenCalledWith(
      expect.objectContaining({ event: MJEventType.DisplaySimpleNotificationRequest }),
    );

    // 2. Valid SourceConversationDetailID resolves ConversationID and opens Chat
    runViewSpy.mockResolvedValueOnce(
      createRunViewResult([{ ConversationID: '44444444-0001-4000-8000-000000000001' }]),
    );
    await comp.OnNotificationNavigateRequested({
      Kind: 'conversation',
      MessageID: '11111111-1111-4111-8111-111111111111',
    });
    expect(switchToApp).toHaveBeenCalledWith('chat-app-id', 'Chat', {
      conversationId: '44444444-0001-4000-8000-000000000001',
      messageId: '11111111-1111-4111-8111-111111111111',
    });

    // 3. Stale async lookup race (HIGH-2): user selects another notification while inbox lookup is in flight
    let resolveLookup!: (value: RunViewResult) => void;
    runViewSpy.mockImplementationOnce(
      () => new Promise<RunViewResult>((resolve) => { resolveLookup = resolve; }),
    );
    comp.SelectedNotificationID = 'notif-A';
    const pendingNav = comp.OnNotificationNavigateRequested({
      Kind: 'inbox',
      MessageID: '22222222-2222-4222-8222-222222222222',
    });
    // User switches to notif-B before RunView completes
    comp.OnNotificationSelected('notif-B');
    resolveLookup(createRunViewResult([{ ThreadID: 'stale-thread-id' }]));
    await pendingNav;
    expect(comp.SelectedNotificationID).toBe('notif-B');
    expect(comp.SelectedThreadID).not.toBe('stale-thread-id');
  });
});
