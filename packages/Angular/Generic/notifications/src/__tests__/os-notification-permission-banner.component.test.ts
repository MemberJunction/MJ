// @vitest-environment jsdom
import '@angular/compiler';
import { ChangeDetectorRef, Injector } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OSNotificationPermission } from '@memberjunction/interactive-component-types';
import { OSNotificationPermissionBannerComponent } from '../lib/os-notification-permission-banner.component';
import { OSNotificationService } from '../lib/os-notification.service';

interface MockOSService {
    HostKind: 'browser' | 'electron';
    PermissionState$: BehaviorSubject<OSNotificationPermission>;
    BannerDismissed$: BehaviorSubject<boolean>;
    EnabledPreference$: BehaviorSubject<boolean>;
    RefreshPermissionState: ReturnType<typeof vi.fn>;
    RequestPermission: ReturnType<typeof vi.fn>;
    DismissBanner: ReturnType<typeof vi.fn>;
    SetEnabledPreference: ReturnType<typeof vi.fn>;
    Dispatch: ReturnType<typeof vi.fn>;
}

function createComponent(initialPermission: OSNotificationPermission = 'default'): {
    component: OSNotificationPermissionBannerComponent;
    service: MockOSService;
} {
    const permission$ = new BehaviorSubject<OSNotificationPermission>(initialPermission);
    const dismissed$ = new BehaviorSubject<boolean>(false);
    const enabled$ = new BehaviorSubject<boolean>(true);

    const mockService: MockOSService = {
        HostKind: 'browser',
        PermissionState$: permission$,
        BannerDismissed$: dismissed$,
        EnabledPreference$: enabled$,
        RefreshPermissionState: vi.fn(async () => permission$.value),
        RequestPermission: vi.fn(async () => {
            permission$.next('granted');
            return 'granted' as OSNotificationPermission;
        }),
        DismissBanner: vi.fn(() => {
            dismissed$.next(true);
        }),
        SetEnabledPreference: vi.fn((enabled: boolean) => {
            enabled$.next(enabled);
        }),
        Dispatch: vi.fn().mockResolvedValue({ Delivered: true, NotificationId: 'test-1' }),
    };

    const injector = Injector.create({
        providers: [
            { provide: OSNotificationService, useValue: mockService },
            { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } },
            { provide: OSNotificationPermissionBannerComponent, useClass: OSNotificationPermissionBannerComponent },
        ],
    });

    const component = injector.get(OSNotificationPermissionBannerComponent);
    component.ngOnInit();
    return { component, service: mockService };
}

describe('OSNotificationPermissionBannerComponent', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('never cold-prompts RequestPermission on mount in banner mode', () => {
        const { component, service } = createComponent('default');

        expect(service.RequestPermission).not.toHaveBeenCalled();
        expect(component.IsVisible).toBe(true);
        expect(component.StatusLabel).toBe('Not enabled');

        component.ngOnDestroy();
    });

    it('requests permission only on explicit Enable click and hides banner once granted', async () => {
        const { component, service } = createComponent('default');
        const emitted: OSNotificationPermission[] = [];
        component.PermissionChanged.subscribe((p) => emitted.push(p));

        await component.OnEnableClick();

        expect(service.RequestPermission).toHaveBeenCalledTimes(1);
        expect(emitted).toEqual(['granted']);
        expect(component.Permission).toBe('granted');
        expect(component.StatusLabel).toBe('Enabled');
        expect(component.IsVisible).toBe(false);

        component.ngOnDestroy();
    });

    it('dismisses the banner and persists dismissal without requesting permission', () => {
        const { component, service } = createComponent('default');
        const dismissSpy = vi.fn();
        component.Dismissed.subscribe(dismissSpy);

        component.OnDismissClick();

        expect(service.RequestPermission).not.toHaveBeenCalled();
        expect(service.DismissBanner).toHaveBeenCalledTimes(1);
        expect(dismissSpy).toHaveBeenCalledTimes(1);
        expect(component.IsVisible).toBe(false);

        component.ngOnDestroy();
    });

    it('shows exact Settings status states (Not enabled, Enabled, Paused, Blocked in browser settings) and supports test send', async () => {
        const { component, service } = createComponent('default');
        component.Mode = 'settings';

        expect(component.IsVisible).toBe(true);
        expect(component.StatusLabel).toBe('Not enabled');

        service.PermissionState$.next('granted');
        expect(component.StatusLabel).toBe('Enabled');
        expect(component.StatusTone).toBe('success');

        component.OnToggleEnabled();
        expect(service.SetEnabledPreference).toHaveBeenCalledWith(false);
        expect(component.StatusLabel).toBe('Paused');
        expect(component.StatusTone).toBe('warning');

        await component.OnSendTestClick();
        expect(service.Dispatch).toHaveBeenCalledWith(
            expect.objectContaining({ Title: 'Desktop notifications are enabled' }),
            { ForceOS: true }
        );
        expect(component.TestSent).toBe(true);

        service.PermissionState$.next('denied');
        expect(component.StatusLabel).toBe('Blocked in browser settings');
        expect(component.StatusTone).toBe('error');
        expect(component.IsVisible).toBe(true);

        service.PermissionState$.next('unsupported');
        expect(component.StatusLabel).toBe('Not supported');

        component.ngOnDestroy();
    });
});
