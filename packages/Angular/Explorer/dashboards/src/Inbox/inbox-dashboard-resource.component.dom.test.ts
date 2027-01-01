import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EMPTY } from 'rxjs';
import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ArtifactFileService } from '@memberjunction/ng-artifacts';
import { NavigationService } from '@memberjunction/ng-shared';
import { TourSignals } from '@memberjunction/tours-runtime';
import { INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID } from '@memberjunction/inbox-core';
import { InboxDashboardResourceComponent } from './inbox-dashboard-resource.component';
import { INBOX_APPLICATION_ID } from './inbox-record-openers';

class TestableInboxDashboardResource extends InboxDashboardResourceComponent {
  public MockQueryParams: Record<string, string> = {};
  public readonly UpdateQueryParamsSpy = vi.fn();
  public readonly NotifyLoadCompleteSpy = vi.fn();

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
  const switchToApp = vi.fn().mockResolvedValue(true);
  const openDashboard = vi.fn();
  const openView = vi.fn();
  const openQuery = vi.fn();
  const setAgentContext = vi.fn();
  const setAgentClientTools = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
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
              GetAppByName: vi.fn().mockReturnValue({ ID: 'chat-app-id' }),
            },
            SwitchToApp: switchToApp,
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
    expect(comp.SelectedNotificationID).toBe('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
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
});
