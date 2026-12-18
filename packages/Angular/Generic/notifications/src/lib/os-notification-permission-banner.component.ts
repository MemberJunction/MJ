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
import { OSNotificationService } from './os-notification.service';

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

    public get HostKind(): OSNotificationHostKind {
        return this.osNotifications.HostKind;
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
