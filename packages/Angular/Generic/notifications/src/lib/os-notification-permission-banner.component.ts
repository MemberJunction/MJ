import { DOCUMENT } from '@angular/common';
import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    OnDestroy,
    OnInit,
    Output,
    inject,
} from '@angular/core';
import {
    OSNotificationHostKind,
    OSNotificationPermission,
} from '@memberjunction/interactive-component-types';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { DetectBrowserDeviceLabel, OSNotificationService, type WebPushClientConfig } from './os-notification.service';

export interface BrowserNotificationRecoveryTip {
    readonly BrowserName: string;
    readonly Steps: string;
}

/**
 * Pure helper returning browser-specific denied-state notification recovery instructions
 * detected from `navigator.userAgent`.
 */
export function DetectBrowserNotificationRecoveryTip(userAgent: string | null | undefined): BrowserNotificationRecoveryTip {
    const ua = typeof userAgent === 'string' ? userAgent : '';
    if (/iPhone|iPad|iPod/i.test(ua)) {
        return {
            BrowserName: 'Safari (iOS)',
            Steps: 'Add this app to your Home Screen first, then open iOS Settings -> Notifications -> MemberJunction and turn Allow Notifications on.',
        };
    }
    if (/Edg\//i.test(ua)) {
        return {
            BrowserName: 'Microsoft Edge',
            Steps: 'Click the lock/tune icon to the left of the address bar -> Permissions for this site -> Notifications -> Allow, then reload.',
        };
    }
    if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) {
        return {
            BrowserName: 'Chrome',
            Steps: 'Click the tune/lock icon to the left of the address bar -> Notifications -> Allow, then reload this tab.',
        };
    }
    if (/Firefox\//i.test(ua)) {
        return {
            BrowserName: 'Firefox',
            Steps: 'Click the lock/permissions icon in the address bar -> clear "Blocked" next to Send Notifications, then reload.',
        };
    }
    if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) {
        return {
            BrowserName: 'Safari (macOS)',
            Steps: 'Open Safari -> Settings -> Websites -> Notifications -> set this site to Allow.',
        };
    }
    return {
        BrowserName: 'your browser',
        Steps: 'Open site permissions from the address bar, set Notifications to Allow, and return to this tab.',
    };
}

/**
 * Display mode for {@link OSNotificationPermissionBannerComponent}:
 * - `'banner'`: Compact, dismissible prompt embedded inside the Notification Bell popover.
 *   Only appears when permission is `'default'` and not dismissed (never cold-prompts on load).
 * - `'settings'`: Full status & control card embedded inside User Settings showing exact
 *   permission state (`Not enabled` / `Enabled` / `Paused` / `Blocked in browser settings` / `Not supported`).
 */
export type OSNotificationBannerMode = 'banner' | 'settings';

/**
 * Reusable, design-token-styled OS notification permission banner and Settings status control.
 *
 * - Never triggers `Notification.requestPermission()` automatically on mount; permission is
 *   requested exclusively in response to an explicit user click.
 * - Persists banner dismissal and user opt-in/pause state through `UserInfoEngine.Instance`
 *   (`MJ: User Settings`) via {@link OSNotificationService} — zero browser Web Storage.
 */
@Component({
    standalone: true,
    selector: 'mj-os-notification-permission-banner',
    templateUrl: './os-notification-permission-banner.component.html',
    styleUrls: ['./os-notification-permission-banner.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OSNotificationPermissionBannerComponent implements OnInit, OnDestroy {
    private readonly osNotifications = inject(OSNotificationService);
    private readonly doc = inject(DOCUMENT, { optional: true });
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly destroy$ = new Subject<void>();

    private _mode: OSNotificationBannerMode = 'banner';
    private _showWhenBlocked = false;

    @Input()
    public set Mode(value: OSNotificationBannerMode) {
        if (value !== this._mode) {
            this._mode = value;
            this.cdr.markForCheck();
        }
    }
    public get Mode(): OSNotificationBannerMode {
        return this._mode;
    }

    @Input()
    public set ShowWhenBlocked(value: boolean) {
        if (value !== this._showWhenBlocked) {
            this._showWhenBlocked = value;
            this.cdr.markForCheck();
        }
    }
    public get ShowWhenBlocked(): boolean {
        return this._showWhenBlocked;
    }

    @Output() public readonly PermissionChanged = new EventEmitter<OSNotificationPermission>();
    @Output() public readonly Dismissed = new EventEmitter<void>();

    public Permission: OSNotificationPermission = 'default';
    public BannerDismissed = false;
    public EnabledPreference = true;
    public Requesting = false;
    public TestSent = false;
    public WebPushSubscribed = false;
    public WebPushBusy = false;
    public WebPushConfig: WebPushClientConfig = { WebPushEnabled: false, VapidPublicKey: null, MinPrivacyMode: 'Full' };
    public WebPushError: string | null = null;

    public get HostKind(): OSNotificationHostKind {
        return this.osNotifications.HostKind;
    }

    /** Browser-specific denied-state recovery instructions detected from `navigator.userAgent`. */
    public get DeniedRecoveryTip(): BrowserNotificationRecoveryTip {
        const ua = this.doc?.defaultView?.navigator?.userAgent ?? '';
        return DetectBrowserNotificationRecoveryTip(ua);
    }

    /** Friendly label for the current browser/device (e.g. "Chrome on macOS"). */
    public get CurrentBrowserDeviceLabel(): string {
        const ua = this.doc?.defaultView?.navigator?.userAgent ?? '';
        return DetectBrowserDeviceLabel(ua);
    }

    /** True when Background Web Push (VAPID) controls should be shown in Settings mode. */
    public get ShowWebPushControls(): boolean {
        return this.Mode === 'settings' && this.HostKind !== 'electron' && this.WebPushConfig.WebPushEnabled && Boolean(this.WebPushConfig.VapidPublicKey);
    }

    /** True when the component should render in the current mode and permission state. */
    public get IsVisible(): boolean {
        if (this.Mode === 'settings') {
            return true;
        }
        if (this.Permission === 'default' && !this.BannerDismissed) {
            return true;
        }
        if (this.ShowWhenBlocked && this.Permission === 'denied' && !this.BannerDismissed) {
            return true;
        }
        return false;
    }

    /** Exact human-readable status label surfaced in Settings and assistive technology. */
    public get StatusLabel(): string {
        switch (this.Permission) {
            case 'granted':
                return this.EnabledPreference ? 'Enabled' : 'Paused';
            case 'denied':
                return 'Blocked in browser settings';
            case 'unsupported':
                return 'Not supported';
            case 'default':
            default:
                return 'Not enabled';
        }
    }

    /** Semantic CSS state modifier matching {@link StatusLabel}. */
    public get StatusTone(): 'success' | 'warning' | 'error' | 'neutral' {
        switch (this.Permission) {
            case 'granted':
                return this.EnabledPreference ? 'success' : 'warning';
            case 'denied':
                return 'error';
            case 'unsupported':
                return 'neutral';
            case 'default':
            default:
                return 'neutral';
        }
    }

    public get TitleText(): string {
        if (this.HostKind === 'electron') {
            return 'Desktop notifications';
        }
        return this.Mode === 'settings' ? 'Desktop & browser notifications' : 'Enable desktop notifications';
    }

    public ngOnInit(): void {
        this.osNotifications.PermissionState$
            .pipe(takeUntil(this.destroy$))
            .subscribe((state) => {
                this.Permission = state;
                this.cdr.markForCheck();
            });

        this.osNotifications.BannerDismissed$
            .pipe(takeUntil(this.destroy$))
            .subscribe((dismissed) => {
                this.BannerDismissed = dismissed;
                this.cdr.markForCheck();
            });

        this.osNotifications.EnabledPreference$
            .pipe(takeUntil(this.destroy$))
            .subscribe((enabled) => {
                this.EnabledPreference = enabled;
                this.cdr.markForCheck();
            });

        this.osNotifications.WebPushSubscribed$
            ?.pipe(takeUntil(this.destroy$))
            .subscribe((subscribed) => {
                this.WebPushSubscribed = subscribed;
                this.cdr.markForCheck();
            });

        this.osNotifications.WebPushConfig$
            ?.pipe(takeUntil(this.destroy$))
            .subscribe((cfg) => {
                this.WebPushConfig = cfg;
                this.cdr.markForCheck();
            });

        void this.osNotifications.RefreshPermissionState();
    }

    public ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
    }

    /** Explicit user-gesture handler that requests OS notification permission. */
    public async OnEnableClick(): Promise<void> {
        if (this.Requesting) {
            return;
        }
        this.Requesting = true;
        this.cdr.markForCheck();
        try {
            const nextState = await this.osNotifications.RequestPermission();
            this.Permission = nextState;
            this.PermissionChanged.emit(nextState);
        } finally {
            this.Requesting = false;
            this.cdr.markForCheck();
        }
    }

    /** Dismisses the prompt banner and persists the dismissal via UserInfoEngine. */
    public OnDismissClick(): void {
        this.osNotifications.DismissBanner();
        this.Dismissed.emit();
    }

    /** Toggles whether OS notifications are actively dispatched when permission is granted. */
    public OnToggleEnabled(): void {
        this.osNotifications.SetEnabledPreference(!this.EnabledPreference);
    }

    /** Subscribes this browser to closed-tab Web Push alerts via VAPID. */
    public async OnEnableWebPushClick(): Promise<void> {
        if (this.WebPushBusy || !this.WebPushConfig.VapidPublicKey) {
            return;
        }
        this.WebPushBusy = true;
        this.WebPushError = null;
        this.cdr.markForCheck();
        try {
            const res = await this.osNotifications.SubscribeWebPush(this.WebPushConfig.VapidPublicKey, {
                DeviceName: this.CurrentBrowserDeviceLabel,
            });
            if (!res.Success) {
                this.WebPushError = res.ErrorMessage ?? 'Failed to enable background push.';
            }
        } finally {
            this.WebPushBusy = false;
            this.cdr.markForCheck();
        }
    }

    /** Unsubscribes this browser from closed-tab Web Push and marks the device inactive. */
    public async OnUnsubscribeWebPushClick(): Promise<void> {
        if (this.WebPushBusy) {
            return;
        }
        this.WebPushBusy = true;
        this.WebPushError = null;
        this.cdr.markForCheck();
        try {
            const ok = await this.osNotifications.UnsubscribeWebPush();
            if (!ok) {
                this.WebPushError = 'Could not unsubscribe this browser from background push.';
            }
        } finally {
            this.WebPushBusy = false;
            this.cdr.markForCheck();
        }
    }

    /** Sends an immediate test OS notification (forcing OS display even while tab is focused). */
    public async OnSendTestClick(): Promise<void> {
        const result = await this.osNotifications.Dispatch(
            {
                Id: `mj-os-test-${Date.now()}`,
                Title: 'Desktop notifications are enabled',
                Body: 'You will receive alerts here when this window is in the background.',
                Tag: 'mj-os-notification-test',
            },
            { ForceOS: true }
        );
        this.TestSent = result.Delivered;
        this.cdr.markForCheck();
    }
}
