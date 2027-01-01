import { describe, it, expect, vi } from 'vitest';
import { BehaviorSubject } from 'rxjs';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import {
    DetectBrowserNotificationRecoveryTip,
    OSNotificationPermissionBannerComponent,
} from './os-notification-permission-banner.component';
import { DetectBrowserDeviceLabel, OSNotificationService, type WebPushClientConfig } from './os-notification.service';

type PermissionState = OSNotificationService['CurrentPermissionState'];

function createStubService(overrides: {
    permission?: PermissionState;
    hostKind?: 'browser' | 'electron';
    webPushEnabled?: boolean;
    webPushSubscribed?: boolean;
} = {}) {
    const permission$ = new BehaviorSubject<PermissionState>(overrides.permission ?? 'default');
    const dismissed$ = new BehaviorSubject<boolean>(false);
    const enabled$ = new BehaviorSubject<boolean>(true);
    const webPushSubscribed$ = new BehaviorSubject<boolean>(overrides.webPushSubscribed ?? false);
    const webPushConfig$ = new BehaviorSubject<WebPushClientConfig>({
        WebPushEnabled: overrides.webPushEnabled ?? false,
        VapidPublicKey: overrides.webPushEnabled ? 'BExamplePublicKey123' : null,
        MinPrivacyMode: 'Full',
    });

    return {
        HostKind: overrides.hostKind ?? 'browser',
        PermissionState$: permission$,
        BannerDismissed$: dismissed$,
        EnabledPreference$: enabled$,
        WebPushSubscribed$: webPushSubscribed$,
        WebPushConfig$: webPushConfig$,
        RefreshPermissionState: vi.fn(async () => permission$.value),
        RequestPermission: vi.fn(async () => {
            permission$.next('granted');
            return 'granted' as PermissionState;
        }),
        SubscribeWebPush: vi.fn(async () => {
            webPushSubscribed$.next(true);
            return { Success: true };
        }),
        UnsubscribeWebPush: vi.fn(async () => {
            webPushSubscribed$.next(false);
            return true;
        }),
        DismissBanner: vi.fn(() => dismissed$.next(true)),
        SetEnabledPreference: vi.fn((v: boolean) => enabled$.next(v)),
        Dispatch: vi.fn().mockResolvedValue({ Delivered: true }),
    };
}

describe('OSNotificationPermissionBannerComponent (DOM)', () => {
    it('detects browser-specific recovery tips and device labels across Chrome, Edge, Safari macOS, Safari iOS, and Firefox', () => {
        expect(DetectBrowserNotificationRecoveryTip('Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36').BrowserName).toBe('Chrome');
        expect(DetectBrowserNotificationRecoveryTip('Mozilla/5.0 (Windows NT 10.0) Chrome/131.0.0.0 Edg/131.0.0.0').BrowserName).toBe('Microsoft Edge');
        expect(DetectBrowserNotificationRecoveryTip('Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15').BrowserName).toBe('Safari (macOS)');
        expect(DetectBrowserNotificationRecoveryTip('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1').BrowserName).toBe('Safari (iOS)');
        expect(DetectBrowserNotificationRecoveryTip('Mozilla/5.0 (Macintosh; Intel Mac OS X) Gecko/20100101 Firefox/133.0').BrowserName).toBe('Firefox');

        expect(DetectBrowserDeviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/131.0 Safari/537.36')).toBe('Chrome on macOS');
        expect(DetectBrowserDeviceLabel('Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Edg/131.0')).toBe('Edge on Windows');
    });

    it('renders polite banner in default permission state and hides once dismissed', () => {
        const stub = createStubService({ permission: 'default' });
        const fixture = renderComponentFixture(OSNotificationPermissionBannerComponent, {
            imports: [OSNotificationPermissionBannerComponent],
            providers: [{ provide: OSNotificationService, useValue: stub }],
            inputs: { Mode: 'banner' },
            autoDetect: true,
        });

        expect(fixture.nativeElement.querySelector('.os-notif-banner')).not.toBeNull();
        expect(stub.RequestPermission).not.toHaveBeenCalled();

        const dismissBtn = fixture.nativeElement.querySelector('.os-notif-btn--ghost') as HTMLButtonElement;
        dismissBtn.click();
        fixture.detectChanges();
        expect(stub.DismissBanner).toHaveBeenCalledTimes(1);
        expect(fixture.nativeElement.querySelector('.os-notif-banner')).toBeNull();
    });

    it('renders Background Push (VAPID) subscribe/unsubscribe card in Settings mode on browser and hides it in Electron', async () => {
        const browserStub = createStubService({ permission: 'granted', hostKind: 'browser', webPushEnabled: true, webPushSubscribed: false });
        const browserFixture = renderComponentFixture(OSNotificationPermissionBannerComponent, {
            imports: [OSNotificationPermissionBannerComponent],
            providers: [{ provide: OSNotificationService, useValue: browserStub }],
            inputs: { Mode: 'settings' },
            autoDetect: true,
        });

        expect(browserFixture.nativeElement.querySelector('.os-notif-webpush-card')).not.toBeNull();
        await browserFixture.componentInstance.OnEnableWebPushClick();
        browserFixture.detectChanges();
        expect(browserStub.SubscribeWebPush).toHaveBeenCalledWith('BExamplePublicKey123', expect.any(Object));
        expect(browserFixture.nativeElement.textContent).toContain('Unsubscribe This Browser');

        await browserFixture.componentInstance.OnUnsubscribeWebPushClick();
        browserFixture.detectChanges();
        expect(browserStub.UnsubscribeWebPush).toHaveBeenCalledTimes(1);
    });

    it('hides Background Push card inside Electron host', () => {
        const electronStub = createStubService({ permission: 'granted', hostKind: 'electron', webPushEnabled: true });
        const electronFixture = renderComponentFixture(OSNotificationPermissionBannerComponent, {
            imports: [OSNotificationPermissionBannerComponent],
            providers: [{ provide: OSNotificationService, useValue: electronStub }],
            inputs: { Mode: 'settings' },
            autoDetect: true,
        });
        expect(electronFixture.nativeElement.querySelector('.os-notif-webpush-card')).toBeNull();
    });
});
