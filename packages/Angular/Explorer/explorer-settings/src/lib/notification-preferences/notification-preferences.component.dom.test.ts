import { describe, it, expect, vi, afterEach } from 'vitest';
import { Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { renderComponentFixture, queryAll, createFakeProvider, StubEmptyStateComponent, StubLoadingComponent } from '@memberjunction/ng-test-utils';
import { SharedService } from '@memberjunction/ng-shared';
import { OSNotificationPermissionBannerComponent, OSNotificationService } from '@memberjunction/ng-notifications';
import { BehaviorSubject } from 'rxjs';
import { MessagingAppEngine, UserInfoEngine } from '@memberjunction/core-entities';
import type { IMetadataProvider } from '@memberjunction/core';
import { NotificationPreferencesComponent } from './notification-preferences.component';

type PermissionState = OSNotificationService['CurrentPermissionState'];

/**
 * DOM coverage for <mj-notification-preferences>: one card for each notification type, with a checkbox for
 * each delivery channel. Notification types and preferences come from UserInfoEngine, which is stubbed on
 * its instance. Saving goes through the Provider's transaction group, which is faked. Active chat apps come
 * from MessagingAppEngine, which is stubbed on its instance.
 */

@Component({ standalone: true, selector: 'mj-alert', template: '<ng-content></ng-content>' })
class AlertStub {
  @Input() Variant = '';
}

const agentCompletion = {
  ID: 'type-1', Name: 'Agent Completion', Description: 'An agent finished', Priority: 1, Icon: null, Color: null, AutoExpireDays: null,
  AllowUserPreference: true, DefaultInApp: true, DefaultEmail: false, DefaultSMS: false, DefaultPush: false, DefaultDesktopOS: false, DefaultMessaging: false,
};

/** A new preference record as the faked provider hands it out. */
function newPreference() {
  return {
    UserID: '', NotificationTypeID: '', Enabled: false,
    InAppEnabled: null as boolean | null, EmailEnabled: null as boolean | null, SMSEnabled: null as boolean | null,
    PushEnabled: null as boolean | null, DesktopOSEnabled: null as boolean | null, MessagingEnabled: null as boolean | null,
    TransactionGroup: null as unknown,
    Save: vi.fn().mockResolvedValue(true),
  };
}

function providerThatSaves(preference: ReturnType<typeof newPreference>): IMetadataProvider {
  const fake = createFakeProvider({ currentUser: { ID: 'u1' } });
  const extra = fake as unknown as { GetEntityObject: () => Promise<unknown>; CreateTransactionGroup: () => Promise<unknown> };
  extra.GetEntityObject = async () => preference;
  extra.CreateTransactionGroup = async () => ({ Submit: vi.fn().mockResolvedValue(true) });
  return fake;
}

function stubUserInfoEngine(): void {
  Object.defineProperty(UserInfoEngine.Instance, 'NotificationTypes', { get: () => [agentCompletion], configurable: true });
  Object.defineProperty(UserInfoEngine.Instance, 'NotificationPreferences', { get: () => [], configurable: true });
}

/** Makes MessagingAppEngine report these active provider names, or reject when `platformNames` is null. */
function stubChatApps(platformNames: string[] | null) {
  const configSpy = vi.spyOn(MessagingAppEngine.Instance, 'Config');
  if (platformNames === null) {
    configSpy.mockRejectedValue(new Error('Server unavailable'));
    Object.defineProperty(MessagingAppEngine.Instance, 'Apps', { get: () => [], configurable: true });
    return configSpy;
  }
  configSpy.mockResolvedValue(undefined);
  Object.defineProperty(MessagingAppEngine.Instance, 'Apps', {
    get: () => platformNames.map((name, i) => ({ ID: `app-${i}`, Status: 'Active', CommunicationProvider: name, CommunicationProviderID: `p-${i}` })),
    configurable: true,
  });
  return configSpy;
}

function createStubOSNotificationService(initialPermission: PermissionState = 'default') {
  const permission$ = new BehaviorSubject<PermissionState>(initialPermission);
  const dismissed$ = new BehaviorSubject<boolean>(false);
  const enabled$ = new BehaviorSubject<boolean>(true);
  const webPushSubscribed$ = new BehaviorSubject<boolean>(false);
  const webPushConfig$ = new BehaviorSubject<{ WebPushEnabled: boolean; VapidPublicKey: string | null; MinPrivacyMode: 'Full' | 'TitleOnly' | 'Generic' }>({
    WebPushEnabled: false,
    VapidPublicKey: null,
    MinPrivacyMode: 'Full',
  });
  return {
    HostKind: 'browser' as const,
    PermissionState$: permission$,
    BannerDismissed$: dismissed$,
    EnabledPreference$: enabled$,
    WebPushSubscribed$: webPushSubscribed$,
    WebPushConfig$: webPushConfig$,
    get CurrentWebPushConfig() {
      return webPushConfig$.value;
    },
    RefreshPermissionState: vi.fn(async () => permission$.value),
    RequestPermission: vi.fn(async () => {
      permission$.next('granted');
      return 'granted' as PermissionState;
    }),
    SubscribeWebPush: vi.fn().mockResolvedValue({ Success: true }),
    UnsubscribeWebPush: vi.fn().mockResolvedValue(true),
    GetCurrentWebPushEndpoint: vi.fn().mockResolvedValue(null),
    DismissBanner: vi.fn(() => dismissed$.next(true)),
    SetEnabledPreference: vi.fn((val: boolean) => enabled$.next(val)),
    Dispatch: vi.fn().mockResolvedValue({ Delivered: true, NotificationId: 'test' }),
  };
}

async function render(provider: IMetadataProvider, osPermission: PermissionState = 'default') {
  stubUserInfoEngine();
  const osService = createStubOSNotificationService(osPermission);
  const fixture = renderComponentFixture(NotificationPreferencesComponent, {
    imports: [FormsModule, StubLoadingComponent, StubEmptyStateComponent, AlertStub, OSNotificationPermissionBannerComponent],
    declarations: [NotificationPreferencesComponent],
    providers: [
      { provide: SharedService, useValue: { CreateSimpleNotification: () => {} } },
      { provide: OSNotificationService, useValue: osService },
    ],
    inputs: { Provider: provider },
    autoDetect: true,
  });
  await fixture.whenStable();
  await new Promise((r) => setTimeout(r, 0));
  fixture.detectChanges();
  return Object.assign(fixture, { osService });
}

describe('NotificationPreferencesComponent (DOM)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (UserInfoEngine.Instance as unknown as Record<string, unknown>)['NotificationTypes'];
    delete (UserInfoEngine.Instance as unknown as Record<string, unknown>)['NotificationPreferences'];
    delete (MessagingAppEngine.Instance as unknown as Record<string, unknown>)['Apps'];
  });

  it('shows Push and Chat Apps channels alongside In-App, Email and SMS when the server has a chat app', async () => {
    const config = stubChatApps(['Microsoft Teams']);
    const provider = providerThatSaves(newPreference());
    const fixture = await render(provider);
    const channels = queryAll(fixture, '.channel-checkbox span').map((e) => e.textContent?.trim());
    expect(channels).toEqual(['In-App', 'Email', 'SMS', 'Desktop / Browser OS', 'Mobile Push', 'Chat Apps']);
    expect(config).toHaveBeenCalledWith(false, undefined, provider);
  });

  it('hides the Chat Apps channel when the server has no chat app while keeping Desktop/Browser OS and Mobile Push visible', async () => {
    stubChatApps([]);
    const fixture = await render(providerThatSaves(newPreference()));
    const channels = queryAll(fixture, '.channel-checkbox span').map((e) => e.textContent?.trim());
    expect(channels).toEqual(['In-App', 'Email', 'SMS', 'Desktop / Browser OS', 'Mobile Push']);
  });

  it('hides the Chat Apps channel when the server cannot list its chat apps', async () => {
    stubChatApps(null);
    const fixture = await render(providerThatSaves(newPreference()));
    const channels = queryAll(fixture, '.channel-checkbox span').map((e) => e.textContent?.trim());
    expect(channels).toEqual(['In-App', 'Email', 'SMS', 'Desktop / Browser OS', 'Mobile Push']);
  });

  it('saves Desktop / Browser OS (DesktopOSEnabled) and Mobile Push (PushEnabled) independently and reverts on cancel', async () => {
    stubChatApps([]);
    const preference = newPreference();
    const fixture = await render(providerThatSaves(preference));
    const checkboxes = queryAll(fixture, '.channel-checkbox input') as HTMLInputElement[];
    const desktopOSCheckbox = checkboxes[3];
    const mobilePushCheckbox = checkboxes[4];

    desktopOSCheckbox.click();
    mobilePushCheckbox.click();
    await fixture.whenStable();
    expect(fixture.componentInstance.HasChanges).toBe(true);

    const cancelButton = fixture.nativeElement.querySelector('.actions .btn-secondary') as HTMLButtonElement;
    cancelButton.click();
    await fixture.whenStable();
    expect(fixture.componentInstance.HasChanges).toBe(false);
    expect(fixture.componentInstance.ViewModels[0].desktopOSEnabled).toBe(false);
    expect(fixture.componentInstance.ViewModels[0].pushEnabled).toBe(false);

    desktopOSCheckbox.click();
    await fixture.whenStable();
    await fixture.componentInstance.save();

    expect(preference.DesktopOSEnabled).toBe(true);
    expect(preference.PushEnabled).toBe(false);
    expect(preference.Enabled).toBe(true);
    expect(preference.Save).toHaveBeenCalledTimes(1);
  });

  it('renders Delivery/Privacy/Quiet Hours controls and persists changes via UserInfoEngine', async () => {
    stubChatApps([]);
    const setSettingSpy = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => {});
    const fixture = await render(providerThatSaves(newPreference()));

    fixture.componentInstance.DeliveryPrefs.PrivacyMode = 'TitleOnly';
    fixture.componentInstance.OnPauseForOneHour();
    fixture.detectChanges();

    expect(fixture.componentInstance.IsAlertsPaused).toBe(true);
    expect(setSettingSpy).toHaveBeenCalledWith(
      'mj.notifications.deliveryPrefs.v1',
      expect.stringContaining('"PrivacyMode":"TitleOnly"'),
    );

    fixture.componentInstance.OnResumeAlerts();
    expect(fixture.componentInstance.IsAlertsPaused).toBe(false);
  });

  it('renders Registered Devices and revokes a device by setting IsActive = false and unsubscribing PushManager if current browser', async () => {
    stubChatApps([]);
    const fakeDevice = {
      ID: 'dev-web-1',
      DeviceName: 'Chrome on macOS',
      DeviceToken: 'https://fcm.googleapis.com/fcm/send/current-browser-endpoint',
      Platform: 'Web',
      Provider: 'WebPush',
      NotificationPrivacyMode: null as string | null,
      IsActive: true,
      Save: vi.fn().mockResolvedValue(true),
    };
    const provider = providerThatSaves(newPreference());
    (provider as unknown as { RunView: ReturnType<typeof vi.fn> }).RunView = vi.fn().mockResolvedValue({
      Success: true,
      Results: [fakeDevice],
    });
    const fixture = await render(provider);
    fixture.osService.GetCurrentWebPushEndpoint.mockResolvedValueOnce(
      'https://fcm.googleapis.com/fcm/send/current-browser-endpoint',
    );

    expect(fixture.componentInstance.RegisteredDevices).toHaveLength(1);
    expect(fixture.nativeElement.textContent).toContain('Chrome on macOS');

    await fixture.componentInstance.OnRevokeDevice(fakeDevice as unknown as import('@memberjunction/core-entities').MJUserPushDeviceEntity);
    expect(fakeDevice.IsActive).toBe(false);
    expect(fakeDevice.Save).toHaveBeenCalledTimes(1);
    expect(fixture.osService.UnsubscribeWebPush).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.RegisteredDevices).toHaveLength(0);
  });

  it('renders the OS notification permission status card in Settings mode across permission states', async () => {
    stubChatApps([]);
    const fixture = await render(providerThatSaves(newPreference()), 'default');
    expect(fixture.nativeElement.querySelector('.os-notif-status-pill')?.textContent?.trim()).toBe('Not enabled');

    fixture.osService.PermissionState$.next('denied');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.os-notif-status-pill')?.textContent?.trim()).toBe(
      'Blocked in browser settings'
    );

    fixture.osService.PermissionState$.next('granted');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.os-notif-status-pill')?.textContent?.trim()).toBe('Enabled');
  });

  it('saves the Chat Apps choice as the Messaging preference', async () => {
    stubChatApps(['Teams']);
    const preference = newPreference();
    const fixture = await render(providerThatSaves(preference));
    const chatApps = queryAll(fixture, '.channel-checkbox input')[5] as HTMLInputElement;

    chatApps.click();
    await fixture.whenStable();
    await fixture.componentInstance.save();

    expect(preference.MessagingEnabled).toBe(true);
    expect(preference.Enabled).toBe(true);
    expect(preference.Save).toHaveBeenCalledTimes(1);
  });

  it('awaits each preference Save before submitting the transaction group', async () => {
    stubChatApps(['Teams']);
    const events: string[] = [];
    const preference = newPreference();
    preference.Save = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 10));
      events.push('save-done');
      return true;
    });
    const provider = providerThatSaves(preference);
    const submit = vi.fn(async () => {
      events.push('submit');
      return true;
    });
    (provider as unknown as { CreateTransactionGroup: () => Promise<unknown> }).CreateTransactionGroup = async () => ({ Submit: submit });

    const fixture = await render(provider);
    const chatApps = queryAll(fixture, '.channel-checkbox input')[5] as HTMLInputElement;
    chatApps.click();
    await fixture.whenStable();
    await fixture.componentInstance.save();

    expect(events).toEqual(['save-done', 'submit']);
  });
});
