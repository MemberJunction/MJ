import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { RunView, type IMetadataProvider, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import type { MJUserNotificationTypeEntity } from '@memberjunction/core-entities';
import { NotificationAdminChannelsComponent } from './notification-admin-channels.component';
import {
  ComputeChannelReadinessSummary,
  FilterNotificationTypeRows,
  FormatVapidKeyPreview,
  MapNotificationTypeToMatrixRow,
  type NotificationAdminChannelsStatusDTO,
} from './notification-admin-channels.helpers';

function createRunViewSuccess<T>(results: T[]): RunViewResult<T> {
  return {
    Success: true,
    Results: results,
    RowCount: results.length,
    TotalRowCount: results.length,
    ExecutionTime: 0,
    ErrorMessage: '',
  };
}

function makeSampleStatus(overrides?: Partial<NotificationAdminChannelsStatusDTO>): NotificationAdminChannelsStatusDTO {
  return {
    AppBaseUrl: null,
    AppBaseUrlConfigured: false,
    AppBaseUrlWarning: 'APP_BASE_URL is unset.',
    MinPrivacyMode: 'TitleOnly',
    TotalActiveUsers: 18,
    Email: {
      Status: 'warning',
      ConfiguredProviderName: 'SendGrid',
      ConfiguredProviderSource: 'default',
      ConfiguredSenderID: null,
      FromEmail: 'notifications@acme.com',
      AllowFallbackWithoutTemplate: true,
      AgentInboxRoutingRegistered: true,
      ActiveAgentInboxAccountCount: 2,
      Providers: [
        { Name: 'SendGrid', Status: 'Active', SupportsSending: true, CredentialConfigured: true, IsSelected: true },
        { Name: 'Microsoft Graph', Status: 'Active', SupportsSending: true, CredentialConfigured: false, IsSelected: false },
      ],
      Summary: 'SendGrid active — verify credentials & APP_BASE_URL',
      Warnings: ['APP_BASE_URL is unset — email CTA links will be omitted.'],
    },
    Teams: {
      Platform: 'Microsoft Teams',
      Status: 'ready',
      AdapterRegistered: true,
      ActiveAppCount: 1,
      WebhookConfiguredCount: 1,
      ReachableUserCount: 14,
      ScopedTargetCount: 3,
      Summary: '1 active app · 14/18 users reachable',
      Warnings: [],
    },
    Slack: {
      Platform: 'Slack',
      Status: 'unconfigured',
      AdapterRegistered: false,
      ActiveAppCount: 0,
      WebhookConfiguredCount: 0,
      ReachableUserCount: 0,
      ScopedTargetCount: 0,
      Summary: 'Not configured',
      Warnings: ['No active MJ: Messaging Apps record is configured for Slack.'],
    },
    WebPush: {
      Status: 'ready',
      VapidConfigured: true,
      VapidPublicKey: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
      ProviderName: 'Web Push',
      ProviderActive: true,
      ActiveDeviceCount: 7,
      Summary: 'VAPID active · 7 browser subscriptions',
      Warnings: [],
    },
    MobilePush: {
      Status: 'ready',
      ProviderName: 'Expo Push',
      ProviderActive: true,
      ExpoAccessTokenConfigured: true,
      ActiveDeviceCount: 5,
      IOSDeviceCount: 3,
      AndroidDeviceCount: 2,
      Summary: 'Expo Push active · 5 devices (3 iOS, 2 Android)',
      Warnings: [],
    },
    SMS: {
      Status: 'warning',
      ConfiguredProviders: ['Twilio'],
      ConfiguredSource: 'default',
      MessageTypeName: 'Standard SMS',
      ActiveProviders: ['Twilio'],
      TwilioConfigured: false,
      Summary: 'Twilio active — configure carrier credentials',
      Warnings: ['No carrier credentials detected for active SMS provider(s): Twilio.'],
    },
    ...overrides,
  };
}

async function flushAsync(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}

describe('NotificationAdminChannelsComponent', () => {
  let executeGqlSpy: ReturnType<typeof vi.fn>;
  let savedEntity: Partial<MJUserNotificationTypeEntity> & {
    Load: ReturnType<typeof vi.fn>;
    Save: ReturnType<typeof vi.fn>;
  };

  function createMockProvider(): IMetadataProvider {
    return {
      CurrentUser: { ID: 'admin-1', Name: 'Admin', Email: 'admin@acme.com' },
      ExecuteGQL: executeGqlSpy,
      GetEntityObject: vi.fn().mockResolvedValue(savedEntity),
    } as unknown as IMetadataProvider;
  }

  beforeEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();

    savedEntity = {
      ID: 'type-1',
      Name: 'Agent Feedback Request',
      DefaultInApp: true,
      DefaultEmail: false,
      DefaultSMS: false,
      DefaultMessaging: false,
      DefaultPush: false,
      DefaultDesktopOS: false,
      DefaultPriority: 'High',
      DefaultNeedsAction: true,
      Load: vi.fn().mockResolvedValue(true),
      Save: vi.fn().mockResolvedValue(true),
    };

    executeGqlSpy = vi.fn().mockImplementation(async (query: string) => {
      if (query.includes('GetNotificationAdminChannelsStatus')) {
        return { GetNotificationAdminChannelsStatus: makeSampleStatus() };
      }
      if (query.includes('SendNotificationChannelTest')) {
        return {
          SendNotificationChannelTest: {
            Success: true,
            InAppNotificationID: 'notif-live-99',
            EmailSent: true,
            MessagingSent: false,
            PushSent: true,
            PushAttempted: 2,
            PushSucceeded: 2,
            SMSSent: false,
            Errors: [],
          },
        };
      }
      return {};
    });

    vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams) => {
      if (params.EntityName === 'MJ: User Notification Types') {
        return createRunViewSuccess([
          {
            ID: 'type-1',
            Name: 'Agent Feedback Request',
            Description: 'Agent awaits human input',
            Icon: 'fa-solid fa-comment-dots',
            Color: '#EA580C',
            DefaultInApp: true,
            DefaultEmail: false,
            DefaultSMS: false,
            DefaultMessaging: false,
            DefaultPush: false,
            DefaultDesktopOS: false,
            DefaultPriority: 'High',
            DefaultNeedsAction: true,
            AllowUserPreference: true,
          },
          {
            ID: 'type-2',
            Name: 'Resource Shared',
            Description: 'Item shared with user',
            Icon: 'fa-solid fa-share-nodes',
            Color: '#2563EB',
            DefaultInApp: true,
            DefaultEmail: true,
            DefaultSMS: false,
            DefaultMessaging: true,
            DefaultPush: true,
            DefaultDesktopOS: true,
            DefaultPriority: 'Normal',
            DefaultNeedsAction: false,
            AllowUserPreference: true,
          },
        ]);
      }
      return createRunViewSuccess([
        { ID: 'acct-agent-1', DisplayLabel: 'Ops Assistant', AddressOrHandle: 'ops-agent@acme.com' },
      ]);
    });
  });

  it('renders all 6 outbound channel status cards, APP_BASE_URL warning, and VAPID preview', async () => {
    const fixture = TestBed.createComponent(NotificationAdminChannelsComponent);
    fixture.componentInstance.Provider = createMockProvider();
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('[data-testid="nac-app-base-url-warning"]')?.textContent).toContain('APP_BASE_URL is unset');
    expect(host.querySelector('[data-testid="nac-card-email"]')?.textContent).toContain('SendGrid');
    expect(host.querySelector('[data-testid="nac-card-teams"]')?.textContent).toContain('14 / 18');
    expect(host.querySelector('[data-testid="nac-card-slack"]')?.textContent).toContain('Not Configured');
    expect(host.querySelector('[data-testid="nac-card-web-push"]')?.textContent).toContain('7 browser');
    expect(host.querySelector('[data-testid="nac-vapid-preview"]')?.textContent).toContain('BEl62iUYgUiv...');
    expect(host.querySelector('[data-testid="nac-card-mobile-push"]')?.textContent).toContain('3 iOS');
    expect(host.querySelector('[data-testid="nac-card-sms"]')?.textContent).toContain('Twilio');
  });

  it('persists per-type channel default toggles and priority changes via BaseEntity', async () => {
    const fixture = TestBed.createComponent(NotificationAdminChannelsComponent);
    fixture.componentInstance.Provider = createMockProvider();
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const emailToggle = host.querySelector('[data-testid="nac-toggle-email-type-1"]') as HTMLInputElement;
    emailToggle.checked = true;
    emailToggle.dispatchEvent(new Event('change'));
    await flushAsync();
    fixture.detectChanges();

    expect(savedEntity.Load).toHaveBeenCalledWith('type-1');
    expect(savedEntity.DefaultEmail).toBe(true);
    expect(savedEntity.Save).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="nac-saved-type-1"]')?.textContent).toContain('Saved');

    const prioritySelect = host.querySelector('[data-testid="nac-priority-type-1"]') as HTMLSelectElement;
    prioritySelect.value = 'Normal';
    prioritySelect.dispatchEvent(new Event('change'));
    await flushAsync();
    fixture.detectChanges();

    expect(savedEntity.DefaultPriority).toBe('Normal');
    expect(savedEntity.Save).toHaveBeenCalledTimes(2);
  });

  it('executes one-click live multi-channel test send including Push and Agent Inbox sender', async () => {
    const fixture = TestBed.createComponent(NotificationAdminChannelsComponent);
    fixture.componentInstance.Provider = createMockProvider();
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const senderSelect = host.querySelector('[data-testid="nac-agent-inbox-sender-select"]') as HTMLSelectElement;
    senderSelect.value = 'acct-agent-1';
    senderSelect.dispatchEvent(new Event('change'));

    const pushCheckbox = host.querySelector('[data-testid="nac-test-ch-push"]') as HTMLInputElement;
    pushCheckbox.click();
    fixture.detectChanges();

    const sendBtn = host.querySelector('[data-testid="nac-send-test-btn"]') as HTMLButtonElement;
    sendBtn.click();
    await flushAsync();
    fixture.detectChanges();

    expect(executeGqlSpy).toHaveBeenCalledWith(
      expect.stringContaining('SendNotificationChannelTest'),
      expect.objectContaining({
        input: expect.objectContaining({
          NotificationTypeIDOrName: 'type-1',
          Channels: ['inApp', 'email', 'push'],
          AgentInboxAccountID: 'acct-agent-1',
        }),
      }),
    );

    const receipt = host.querySelector('[data-testid="nac-test-result"]');
    expect(receipt?.textContent).toContain('Live test notification dispatched');
    expect(receipt?.textContent).toContain('2/2 delivered');
  });

  it('computes helper summaries, VAPID previews, and matrix filters accurately', () => {
    const summary = ComputeChannelReadinessSummary(makeSampleStatus());
    expect(summary).toEqual({ ReadyCount: 3, WarningCount: 2, UnconfiguredCount: 1, TotalChannels: 6 });

    expect(FormatVapidKeyPreview(null)).toBe('Not configured');
    expect(FormatVapidKeyPreview('short-key')).toBe('short-key');

    const rows = [
      MapNotificationTypeToMatrixRow({ ID: '1', Name: 'Alpha', DefaultEmail: true, DefaultNeedsAction: true }),
      MapNotificationTypeToMatrixRow({ ID: '2', Name: 'Beta', DefaultEmail: false, DefaultPush: true }),
    ];
    expect(FilterNotificationTypeRows(rows, 'alp', 'all')).toHaveLength(1);
    expect(FilterNotificationTypeRows(rows, '', 'push')).toHaveLength(1);
    expect(FilterNotificationTypeRows(rows, '', 'needs-action')).toHaveLength(1);
  });
});
