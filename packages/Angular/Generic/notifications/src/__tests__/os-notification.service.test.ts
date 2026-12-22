// @vitest-environment jsdom
import '@angular/compiler';
import { DOCUMENT } from '@angular/common';
import { Injector } from '@angular/core';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BehaviorSubject, Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import { RunView } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import type {
    IOSNotificationHostAdapter,
    OSNotificationClickEvent,
    OSNotificationClickListener,
    OSNotificationPayload,
    OSNotificationPermission,
} from '@memberjunction/interactive-component-types';
import { MJNotificationService } from '../lib/notifications.service';
import { FormatConversationNotificationTag } from '../lib/os-notification-adapters';
import { OS_NOTIFICATION_HOST_ADAPTER, OSNotificationService } from '../lib/os-notification.service';

interface FakeAdapterHarness {
    adapter: IOSNotificationHostAdapter;
    permission: OSNotificationPermission;
    shownPayloads: OSNotificationPayload[];
    badgeCounts: number[];
    triggerClick: (event: OSNotificationClickEvent) => void;
    requestPermissionSpy: ReturnType<typeof vi.fn>;
}

function createFakeAdapter(initialPermission: OSNotificationPermission = 'granted'): FakeAdapterHarness {
    const clickListeners = new Set<OSNotificationClickListener>();
    const harness: FakeAdapterHarness = {
        permission: initialPermission,
        shownPayloads: [],
        badgeCounts: [],
        triggerClick: (event) => {
            for (const listener of clickListeners) {
                listener(event);
            }
        },
        requestPermissionSpy: vi.fn(async () => harness.permission),
        adapter: {
            HostKind: 'browser',
            GetPermissionState: vi.fn(async () => harness.permission),
            RequestPermission: async () => harness.requestPermissionSpy(),
            Show: vi.fn(async (payload: OSNotificationPayload) => {
                harness.shownPayloads.push(payload);
                return { Delivered: true, NotificationId: payload.Id };
            }),
            Dismiss: vi.fn().mockResolvedValue(undefined),
            SetBadgeCount: vi.fn(async (count: number) => {
                harness.badgeCounts.push(count);
            }),
            OnClick: vi.fn((listener: OSNotificationClickListener) => {
                clickListeners.add(listener);
                return () => {
                    clickListeners.delete(listener);
                };
            }),
        },
    };
    return harness;
}

function createDocumentWithFocus(hidden: boolean, focused: boolean): {
    doc: Document;
    setHidden: (val: boolean) => void;
    setFocused: (val: boolean) => void;
    triggerFocus: () => void;
} {
    let isHidden = hidden;
    let isFocused = focused;
    const focusListeners = new Set<EventListener>();
    const doc = document.implementation.createHTMLDocument('service-test');
    Object.defineProperty(doc, 'hidden', { get: () => isHidden, configurable: true });
    Object.defineProperty(doc, 'visibilityState', {
        get: () => (isHidden ? 'hidden' : 'visible'),
        configurable: true,
    });
    Object.defineProperty(doc, 'hasFocus', { value: () => isFocused, configurable: true });
    Object.defineProperty(doc, 'defaultView', {
        value: {
            addEventListener: (event: string, fn: EventListener) => {
                if (event === 'focus') focusListeners.add(fn);
            },
            removeEventListener: (event: string, fn: EventListener) => {
                if (event === 'focus') focusListeners.delete(fn);
            },
            navigator: {},
        },
        configurable: true,
    });

    return {
        doc,
        setHidden: (val: boolean) => {
            isHidden = val;
        },
        setFocused: (val: boolean) => {
            isFocused = val;
        },
        triggerFocus: () => {
            for (const fn of focusListeners) {
                fn(new Event('focus'));
            }
        },
    };
}

describe('OSNotificationService', () => {
    let settingsStore: Map<string, string>;
    let getSettingSpy: ReturnType<typeof vi.spyOn>;
    let setSettingSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        settingsStore = new Map<string, string>();
        getSettingSpy = vi
            .spyOn(UserInfoEngine.Instance, 'GetSetting')
            .mockImplementation((key: string) => settingsStore.get(key));
        setSettingSpy = vi
            .spyOn(UserInfoEngine.Instance, 'SetSettingDebounced')
            .mockImplementation((key: string, value: string) => {
                settingsStore.set(key, value);
            });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    function createService(
        adapterHarness: FakeAdapterHarness,
        doc: Document
    ): { service: OSNotificationService; injector: Injector } {
        const injector = Injector.create({
            providers: [
                { provide: DOCUMENT, useValue: doc },
                { provide: OS_NOTIFICATION_HOST_ADAPTER, useValue: adapterHarness.adapter },
                { provide: OSNotificationService, useClass: OSNotificationService },
            ],
        });
        return { service: injector.get(OSNotificationService), injector };
    }

    it('never references localStorage or sessionStorage in source (uses UserInfoEngine only)', () => {
        const serviceSource = readFileSync(resolve(__dirname, '../lib/os-notification.service.ts'), 'utf8');
        const adapterSource = readFileSync(resolve(__dirname, '../lib/os-notification-adapters.ts'), 'utf8');
        const bannerSource = readFileSync(
            resolve(__dirname, '../lib/os-notification-permission-banner.component.ts'),
            'utf8'
        );
        for (const source of [serviceSource, adapterSource, bannerSource]) {
            expect(source).not.toMatch(/\blocalStorage\b/);
            expect(source).not.toMatch(/\bsessionStorage\b/);
        }
    });

    it('enforces unfocused-only smart dispatch gating unless ForceOS is true', async () => {
        const harness = createFakeAdapter('granted');
        const env = createDocumentWithFocus(false, true);
        const { service } = createService(harness, env.doc);

        // Tab visible AND focused -> suppressed as window-focused
        const focusedResult = await service.Dispatch({
            Id: 'n-1',
            Title: 'Hello',
            Body: 'While active',
        });
        expect(focusedResult).toEqual({ Delivered: false, SuppressedReason: 'window-focused' });
        expect(harness.shownPayloads).toHaveLength(0);

        // ForceOS bypasses focus gating
        const forcedResult = await service.Dispatch(
            { Id: 'n-2', Title: 'Test', Body: 'Forced banner' },
            { ForceOS: true }
        );
        expect(forcedResult).toEqual({ Delivered: true, NotificationId: 'n-2' });
        expect(harness.shownPayloads).toHaveLength(1);

        // Document hidden -> delivers
        env.setHidden(true);
        const hiddenResult = await service.Dispatch({ Id: 'n-3', Title: 'Hidden', Body: 'Background tab' });
        expect(hiddenResult).toEqual({ Delivered: true, NotificationId: 'n-3' });
        expect(harness.shownPayloads).toHaveLength(2);

        // Document visible but window unfocused -> delivers
        env.setHidden(false);
        env.setFocused(false);
        const unfocusedResult = await service.Dispatch({ Id: 'n-4', Title: 'Unfocused', Body: 'Other app active' });
        expect(unfocusedResult).toEqual({ Delivered: true, NotificationId: 'n-4' });
        expect(harness.shownPayloads).toHaveLength(3);

        service.ngOnDestroy();
    });

    it('persists banner dismissal and user enabled toggle via UserInfoEngine and rehydrates on reload', async () => {
        const harness = createFakeAdapter('default');
        const env = createDocumentWithFocus(true, false);
        const { service } = createService(harness, env.doc);

        await service.RefreshPermissionState();
        let showBanner = false;
        const sub = service.ShouldShowPermissionBanner$.subscribe((v) => (showBanner = v));
        expect(showBanner).toBe(true);

        service.DismissBanner();
        expect(showBanner).toBe(false);
        expect(setSettingSpy).toHaveBeenCalledWith(
            OSNotificationService.USER_SETTING_KEY,
            expect.stringContaining('"BannerDismissed":true')
        );

        service.SetEnabledPreference(false);
        const suppressed = await service.Dispatch({ Id: 'n-muted', Title: 'Muted', Body: 'User paused OS alerts' });
        expect(suppressed).toEqual({ Delivered: false, SuppressedReason: 'do-not-disturb' });

        sub.unsubscribe();
        service.ngOnDestroy();

        // Reload new instance -> restores BannerDismissed=true and Enabled=false from UserInfoEngine
        const { service: reloaded } = createService(createFakeAdapter('default'), env.doc);
        expect(getSettingSpy).toHaveBeenCalledWith(OSNotificationService.USER_SETTING_KEY);
        expect(reloaded.IsBannerDismissed).toBe(true);
        expect(reloaded.IsEnabledPreference).toBe(false);
        reloaded.ngOnDestroy();
    });

    it('tracks permission transitions on RequestPermission and window focus refresh', async () => {
        const harness = createFakeAdapter('default');
        harness.requestPermissionSpy.mockImplementation(async () => {
            harness.permission = 'denied';
            return 'denied';
        });
        const env = createDocumentWithFocus(false, true);
        const { service } = createService(harness, env.doc);

        await service.RefreshPermissionState();
        expect(service.CurrentPermissionState).toBe('default');

        const afterDeny = await service.RequestPermission();
        expect(afterDeny).toBe('denied');
        expect(service.CurrentPermissionState).toBe('denied');

        // User unblocks in browser settings and focuses the window
        harness.permission = 'granted';
        env.triggerFocus();
        await Promise.resolve();
        expect(service.CurrentPermissionState).toBe('granted');
        service.ngOnDestroy();
    });

    it('syncs unread badge count stream and forwards click events to Click$ and OnDeepLinkClick', () => {
        const harness = createFakeAdapter('granted');
        const env = createDocumentWithFocus(true, false);
        const { service } = createService(harness, env.doc);

        const unread$ = new BehaviorSubject<number>(3);
        const badgeSub = service.BindUnreadCount(unread$);
        expect(harness.badgeCounts).toEqual([3]);
        unread$.next(0);
        expect(harness.badgeCounts).toEqual([3, 0]);
        badgeSub.unsubscribe();

        const receivedFromObservable: OSNotificationClickEvent[] = [];
        const receivedFromCallback: OSNotificationClickEvent[] = [];
        const clickSub = service.Click$.subscribe((e) => receivedFromObservable.push(e));
        service.OnDeepLinkClick = (e) => receivedFromCallback.push(e);

        const clickEvent: OSNotificationClickEvent = {
            Payload: { Id: 'c-1', Title: 'Click Me', Body: 'Open record' },
            DeepLink: { EntityName: 'MJ: Conversations', ResourceRecordId: 'conv-7' },
        };
        harness.triggerClick(clickEvent);

        expect(receivedFromObservable).toEqual([clickEvent]);
        expect(receivedFromCallback).toEqual([clickEvent]);

        clickSub.unsubscribe();
        service.ngOnDestroy();
    });

    it('subscribes to Web Push and saves the subscription to MJ: User Push Devices', async () => {
        const harness = createFakeAdapter('granted');
        const env = createDocumentWithFocus(false, true);

        const fakeSubscription = {
            endpoint: 'https://push.example.test/sub/abc123',
            toJSON: () => ({
                endpoint: 'https://push.example.test/sub/abc123',
                keys: { p256dh: 'p256-key', auth: 'auth-key' },
            }),
        };
        const subscribeSpy = vi.fn().mockResolvedValue(fakeSubscription);
        Object.defineProperty(env.doc.defaultView!, 'navigator', {
            value: {
                serviceWorker: {
                    getRegistration: vi.fn().mockResolvedValue({
                        pushManager: {
                            getSubscription: vi.fn().mockResolvedValue(null),
                            subscribe: subscribeSpy,
                        },
                    }),
                },
            },
            configurable: true,
        });

        const fakeDeviceRecord: Record<string, unknown> = {
            ID: 'device-row-1',
            Save: vi.fn().mockResolvedValue(true),
        };
        const fakeProvider = {
            CurrentUser: { ID: 'user-111' },
            GetEntityObject: vi.fn().mockResolvedValue(fakeDeviceRecord),
        } as unknown as IMetadataProvider;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        } as unknown as RunView);

        const { service } = createService(harness, env.doc);
        // Valid base64url VAPID key sample (65 bytes synthetic test value)
        const vapidKey = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';
        const result = await service.SubscribeWebPush(vapidKey, {
            Provider: fakeProvider,
            DeviceName: 'Chrome Desktop',
            AppSlug: 'acme-member-hub',
        });

        expect(result).toEqual({
            Success: true,
            Endpoint: 'https://push.example.test/sub/abc123',
            DeviceId: 'device-row-1',
        });
        expect(subscribeSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                userVisibleOnly: true,
            })
        );
        expect(fakeDeviceRecord['UserID']).toBe('user-111');
        expect(fakeDeviceRecord['Platform']).toBe('Web');
        expect(fakeDeviceRecord['Provider']).toBe('WebPush');
        expect(fakeDeviceRecord['DeviceToken']).toBe('https://push.example.test/sub/abc123');
        expect(fakeDeviceRecord['DeviceName']).toBe('Chrome Desktop');
        expect(fakeDeviceRecord['AppSlug']).toBe('acme-member-hub');
        expect(fakeDeviceRecord['IsActive']).toBe(true);
        expect(fakeDeviceRecord['SubscriptionData']).toContain('p256-key');
        expect(fakeDeviceRecord['Save']).toHaveBeenCalledTimes(1);

        service.ngOnDestroy();
    });

    it('integrates with MJNotificationService.HandlePushStatusMessage to dispatch OS alerts only when unfocused', async () => {
        const harness = createFakeAdapter('granted');
        const env = createDocumentWithFocus(false, true);
        const { service } = createService(harness, env.doc);

        vi.spyOn(MJNotificationService, 'RefreshUserNotifications').mockResolvedValue(undefined);
        const mjNotif = Object.create(MJNotificationService.prototype) as MJNotificationService;
        const open = mjNotif as unknown as Record<string, unknown>;
        open['liveRichToasts'] = new Map();
        open['pendingRichToasts'] = new Map();
        mjNotif.CompletionImageUrlResolver = null;
        mjNotif.OSNotifications = service;

        // Focused tab -> in-app toast runs, OS banner suppressed
        mjNotif.HandlePushStatusMessage(
            JSON.stringify({
                type: 'notification',
                action: 'create',
                notificationId: '11111111-1111-4111-8111-111111111111',
                title: 'Focused Alert',
                message: 'Should stay in-app only',
            })
        );
        await Promise.resolve();
        expect(harness.shownPayloads).toHaveLength(0);

        // Hidden tab -> OS banner fires with structured DeepLink
        env.setHidden(true);
        mjNotif.HandlePushStatusMessage(
            JSON.stringify({
                type: 'notification',
                action: 'create',
                notificationId: '22222222-2222-4222-8222-222222222222',
                title: 'Background Alert',
                message: 'Alex Rivera mentioned you',
                conversationId: '33333333-3333-4333-8333-333333333333',
            })
        );
        await Promise.resolve();
        expect(harness.shownPayloads).toHaveLength(1);
        expect(harness.shownPayloads[0].Title).toBe('Background Alert');
        expect(harness.shownPayloads[0].Body).toBe('Alex Rivera mentioned you');
        expect(harness.shownPayloads[0].Tag).toBe(
            FormatConversationNotificationTag('33333333-3333-4333-8333-333333333333')
        );
        expect(harness.shownPayloads[0].Data).toMatchObject({
            notificationId: '22222222-2222-4222-8222-222222222222',
            conversationId: '33333333-3333-4333-8333-333333333333',
        });

        // Cleanup pending Subject if any
        new Subject<void>().complete();
        service.ngOnDestroy();
    });

    it('unsubscribes and recreates PushSubscription when the VAPID applicationServerKey rotates', async () => {
        const harness = createFakeAdapter('granted');
        const env = createDocumentWithFocus(false, true);

        const oldKeyBytes = new Uint8Array([1, 2, 3, 4]).buffer;
        const unsubscribeSpy = vi.fn().mockResolvedValue(true);
        const staleSubscription = {
            endpoint: 'https://push.example.test/sub/stale',
            options: { applicationServerKey: oldKeyBytes },
            unsubscribe: unsubscribeSpy,
            toJSON: () => ({ endpoint: 'https://push.example.test/sub/stale' }),
        };
        const freshSubscription = {
            endpoint: 'https://push.example.test/sub/fresh',
            toJSON: () => ({
                endpoint: 'https://push.example.test/sub/fresh',
                keys: { p256dh: 'fresh-p256', auth: 'fresh-auth' },
            }),
        };
        const subscribeSpy = vi.fn().mockResolvedValue(freshSubscription);

        Object.defineProperty(env.doc.defaultView!, 'navigator', {
            value: {
                serviceWorker: {
                    getRegistration: vi.fn().mockResolvedValue({
                        pushManager: {
                            getSubscription: vi.fn().mockResolvedValue(staleSubscription),
                            subscribe: subscribeSpy,
                        },
                    }),
                },
            },
            configurable: true,
        });

        const fakeDeviceRecord: Record<string, unknown> = {
            ID: 'device-row-2',
            Save: vi.fn().mockResolvedValue(true),
        };
        const fakeProvider = {
            CurrentUser: { ID: 'user-222' },
            GetEntityObject: vi.fn().mockResolvedValue(fakeDeviceRecord),
        } as unknown as IMetadataProvider;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        } as unknown as RunView);

        const { service } = createService(harness, env.doc);
        const newVapidKey = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';
        const result = await service.SubscribeWebPush(newVapidKey, { Provider: fakeProvider });

        expect(unsubscribeSpy).toHaveBeenCalledTimes(1);
        expect(subscribeSpy).toHaveBeenCalledTimes(1);
        expect(result).toEqual({
            Success: true,
            Endpoint: 'https://push.example.test/sub/fresh',
            DeviceId: 'device-row-2',
        });

        service.ngOnDestroy();
    });
});
