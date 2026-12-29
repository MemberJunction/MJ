import { DOCUMENT } from '@angular/common';
import { Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SwUpdate, VersionEvent } from '@angular/service-worker';
import type { UpdateHostAdapter } from '@memberjunction/interactive-component-types';
import { Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    AdaptOSNotificationHostToShell,
    BrowserShellDeepLinkHostAdapter,
    BrowserShellNotificationHostAdapter,
    BrowserShellWindowHostAdapter,
    SHELL_DEEP_LINK_HOST_ADAPTER,
    SHELL_NOTIFICATION_HOST_ADAPTER,
    SHELL_WINDOW_HOST_ADAPTER,
    ShellDeepLinkHostAdapter,
    ShellNotificationHostAdapter,
    ShellWindowHostAdapter,
} from '../lib/shell-host-adapters';
import type { IOSNotificationHostAdapter } from '@memberjunction/interactive-component-types';
import { SwUpdateHostAdapter } from '../lib/sw-update-host-adapter';
import { UPDATE_HOST_ADAPTER, UPDATE_HOST_ADAPTER_CONFIG } from '../lib/update-host-adapter.tokens';

describe('ShellHostAdapters & UpdateHostAdapter DI Tokens', () => {
    afterEach(() => {
        TestBed.resetTestingModule();
        vi.restoreAllMocks();
    });

    it('defaults UPDATE_HOST_ADAPTER to SwUpdateHostAdapter and injects optional UPDATE_HOST_ADAPTER_CONFIG', () => {
        const mockSw = {
            isEnabled: false,
            versionUpdates: new Subject<VersionEvent>(),
            checkForUpdate: vi.fn().mockResolvedValue(false),
        };

        TestBed.configureTestingModule({
            providers: [
                { provide: SwUpdate, useValue: mockSw },
                {
                    provide: UPDATE_HOST_ADAPTER_CONFIG,
                    useValue: {
                        currentVersion: '6.3.0-edge.2',
                        minSupportedClientVersion: '6.2.0',
                        releaseNotesUrl: 'https://releases.memberjunction.org',
                    },
                },
            ],
        });

        const adapter = TestBed.inject(UPDATE_HOST_ADAPTER);
        expect(adapter).toBeInstanceOf(SwUpdateHostAdapter);
        expect(adapter.platform).toBe('web');
        expect((adapter as SwUpdateHostAdapter).CurrentSnapshot.currentVersion).toBe('6.3.0-edge.2');
    });

    it('allows desktop and mobile shells to substitute UPDATE_HOST_ADAPTER cleanly', async () => {
        const desktopAdapter: UpdateHostAdapter = {
            platform: 'desktop',
            checkForUpdates: vi.fn().mockResolvedValue({
                status: 'ready-to-apply',
                currentVersion: '6.3.0',
                targetVersion: '6.3.1',
                downloadProgress: 100,
                platform: 'desktop',
            }),
            applyUpdate: vi.fn().mockResolvedValue(undefined),
            subscribe: vi.fn(() => () => undefined),
        };

        TestBed.configureTestingModule({
            providers: [{ provide: UPDATE_HOST_ADAPTER, useValue: desktopAdapter }],
        });

        const resolved = TestBed.inject(UPDATE_HOST_ADAPTER);
        expect(resolved).toBe(desktopAdapter);
        expect(resolved.platform).toBe('desktop');
        const snap = await resolved.checkForUpdates();
        expect(snap.targetVersion).toBe('6.3.1');
    });

    it('provides inject(DOCUMENT)-backed BrowserShellNotificationHostAdapter and supports substitution', async () => {
        const notificationInstances: Array<{ title: string; body?: string; tag?: string }> = [];
        class FakeNotification {
            public static permission = 'granted';
            public static requestPermission = vi.fn().mockResolvedValue('granted');
            constructor(title: string, options?: { body?: string; tag?: string }) {
                notificationInstances.push({ title, body: options?.body, tag: options?.tag });
            }
        }
        const setAppBadge = vi.fn().mockResolvedValue(undefined);
        const clearAppBadge = vi.fn().mockResolvedValue(undefined);

        const doc = document.implementation.createHTMLDocument('notif-doc');
        Object.defineProperty(doc, 'defaultView', {
            value: {
                Notification: FakeNotification,
                navigator: { setAppBadge, clearAppBadge },
            },
            configurable: true,
        });

        TestBed.configureTestingModule({
            providers: [{ provide: DOCUMENT, useValue: doc }],
        });

        const adapter = TestBed.inject(SHELL_NOTIFICATION_HOST_ADAPTER);
        expect(adapter).toBeInstanceOf(BrowserShellNotificationHostAdapter);
        expect(adapter.Platform).toBe('web');

        expect(await adapter.RequestPermission?.()).toBe('granted');
        await adapter.Notify({ Title: 'Update', Body: 'Ready to install', Tag: 'mj-update' });
        expect(notificationInstances).toEqual([{ title: 'Update', body: 'Ready to install', tag: 'mj-update' }]);

        await adapter.SetBadgeCount?.(3);
        expect(setAppBadge).toHaveBeenCalledWith(3);
        await adapter.SetBadgeCount?.(0);
        expect(clearAppBadge).toHaveBeenCalledTimes(1);

        // Custom desktop shell substitution
        TestBed.resetTestingModule();
        const customNotif: ShellNotificationHostAdapter = {
            Platform: 'desktop',
            Notify: vi.fn().mockResolvedValue(undefined),
        };
        TestBed.configureTestingModule({
            providers: [{ provide: SHELL_NOTIFICATION_HOST_ADAPTER, useValue: customNotif }],
        });
        expect(TestBed.inject(SHELL_NOTIFICATION_HOST_ADAPTER)).toBe(customNotif);
    });

    it('provides inject(DOCUMENT)-backed BrowserShellDeepLinkHostAdapter with URL safety and subscription', async () => {
        const openSpy = vi.fn();
        const listeners = new Map<string, Set<EventListener>>();
        const doc = document.implementation.createHTMLDocument('link-doc');
        const mockView = {
            open: openSpy,
            location: { href: 'https://app.memberjunction.org/#/home' },
            addEventListener: (event: string, fn: EventListener) => {
                const set = listeners.get(event) ?? new Set<EventListener>();
                set.add(fn);
                listeners.set(event, set);
            },
            removeEventListener: (event: string, fn: EventListener) => {
                listeners.get(event)?.delete(fn);
            },
        };
        Object.defineProperty(doc, 'defaultView', { value: mockView, configurable: true });

        TestBed.configureTestingModule({
            providers: [{ provide: DOCUMENT, useValue: doc }],
        });

        const deepLink = TestBed.inject(SHELL_DEEP_LINK_HOST_ADAPTER);
        expect(deepLink).toBeInstanceOf(BrowserShellDeepLinkHostAdapter);
        expect(deepLink.GetCurrentUrl()).toBe('https://app.memberjunction.org/#/home');

        expect(await deepLink.OpenExternalUrl('https://releases.memberjunction.org')).toBe(true);
        expect(openSpy).toHaveBeenCalledWith('https://releases.memberjunction.org', '_blank', 'noopener,noreferrer');

        // Rejects unsafe schemes
        expect(await deepLink.OpenExternalUrl('javascript:alert(1)')).toBe(false);
        expect(openSpy).toHaveBeenCalledTimes(1);

        const seenUrls: string[] = [];
        const unsub = deepLink.SubscribeDeepLinks?.((url) => seenUrls.push(url));
        mockView.location.href = 'https://app.memberjunction.org/#/dashboards';
        for (const fn of listeners.get('hashchange') ?? []) {
            fn(new Event('hashchange'));
        }
        expect(seenUrls).toEqual(['https://app.memberjunction.org/#/dashboards']);

        // Idempotent unsubscribe
        unsub?.();
        unsub?.();
        for (const fn of listeners.get('hashchange') ?? []) {
            fn(new Event('hashchange'));
        }
        expect(seenUrls).toHaveLength(1);

        // Custom mobile shell substitution
        TestBed.resetTestingModule();
        const mobileDeepLink: ShellDeepLinkHostAdapter = {
            Platform: 'mobile',
            OpenExternalUrl: vi.fn().mockResolvedValue(true),
            GetCurrentUrl: () => 'mj://home',
        };
        TestBed.configureTestingModule({
            providers: [{ provide: SHELL_DEEP_LINK_HOST_ADAPTER, useValue: mobileDeepLink }],
        });
        expect(TestBed.inject(SHELL_DEEP_LINK_HOST_ADAPTER)).toBe(mobileDeepLink);
    });

    it('isolates BrowserShellWindowHostAdapter visibility and reload per injected DOCUMENT', () => {
        const reloadA = vi.fn();
        const reloadB = vi.fn();
        const focusA = vi.fn();

        const docA = document.implementation.createHTMLDocument('win-a');
        let hiddenA = false;
        Object.defineProperty(docA, 'hidden', { get: () => hiddenA, configurable: true });
        Object.defineProperty(docA, 'visibilityState', {
            get: () => (hiddenA ? 'hidden' : 'visible'),
            configurable: true,
        });
        Object.defineProperty(docA, 'defaultView', {
            value: { location: { reload: reloadA }, focus: focusA },
            configurable: true,
        });

        const docB = document.implementation.createHTMLDocument('win-b');
        Object.defineProperty(docB, 'defaultView', {
            value: { location: { reload: reloadB }, focus: vi.fn() },
            configurable: true,
        });

        const injA = Injector.create({
            providers: [
                { provide: BrowserShellWindowHostAdapter, useClass: BrowserShellWindowHostAdapter },
                { provide: DOCUMENT, useValue: docA },
            ],
        });
        const injB = Injector.create({
            providers: [
                { provide: BrowserShellWindowHostAdapter, useClass: BrowserShellWindowHostAdapter },
                { provide: DOCUMENT, useValue: docB },
            ],
        });

        const winA = injA.get(BrowserShellWindowHostAdapter);
        const winB = injB.get(BrowserShellWindowHostAdapter);

        const visibilityEvents: boolean[] = [];
        const stopObserving = winA.ObserveVisibilityChange((visible) => visibilityEvents.push(visible));
        expect(winA.IsVisible()).toBe(true);

        hiddenA = true;
        docA.dispatchEvent(new Event('visibilitychange'));
        expect(visibilityEvents).toEqual([false]);

        // Unrelated window B visibility change does not notify window A listener
        docB.dispatchEvent(new Event('visibilitychange'));
        expect(visibilityEvents).toHaveLength(1);

        stopObserving();
        stopObserving();
        hiddenA = false;
        docA.dispatchEvent(new Event('visibilitychange'));
        expect(visibilityEvents).toHaveLength(1);

        winA.Reload();
        winA.Focus();
        expect(reloadA).toHaveBeenCalledTimes(1);
        expect(focusA).toHaveBeenCalledTimes(1);
        expect(reloadB).not.toHaveBeenCalled();

        // Custom Electron window adapter substitution
        const electronWindow: ShellWindowHostAdapter = {
            Platform: 'desktop',
            IsVisible: () => true,
            ObserveVisibilityChange: () => () => undefined,
            Reload: vi.fn(),
            Focus: vi.fn(),
        };
        TestBed.configureTestingModule({
            providers: [{ provide: SHELL_WINDOW_HOST_ADAPTER, useValue: electronWindow }],
        });
        expect(TestBed.inject(SHELL_WINDOW_HOST_ADAPTER)).toBe(electronWindow);
    });

    it('bridges IOSNotificationHostAdapter to ShellNotificationHostAdapter via AdaptOSNotificationHostToShell', async () => {
        const showSpy = vi.fn().mockResolvedValue({ Delivered: true, NotificationId: 'n-1' });
        const requestPermissionSpy = vi.fn().mockResolvedValue('granted');
        const setBadgeSpy = vi.fn().mockResolvedValue(undefined);
        const l0Adapter: IOSNotificationHostAdapter = {
            HostKind: 'electron',
            GetPermissionState: vi.fn().mockResolvedValue('granted'),
            RequestPermission: requestPermissionSpy,
            Show: showSpy,
            Dismiss: vi.fn().mockResolvedValue(undefined),
            SetBadgeCount: setBadgeSpy,
            OnClick: vi.fn(() => () => undefined),
        };

        const bridged = AdaptOSNotificationHostToShell(l0Adapter);
        expect(bridged.Platform).toBe('desktop');

        await bridged.Notify({ Title: 'Update Ready', Body: 'Restart to apply', Tag: 'upd-1', Urgent: true });
        expect(showSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                Id: 'upd-1',
                Title: 'Update Ready',
                Body: 'Restart to apply',
                Tag: 'upd-1',
                Urgent: true,
            })
        );
        expect(await bridged.RequestPermission?.()).toBe('granted');
        await bridged.SetBadgeCount?.(-3);
        expect(setBadgeSpy).toHaveBeenCalledWith(0);
    });
});
