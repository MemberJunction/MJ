import { CommonModule } from '@angular/common';
import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    OnDestroy,
    Output,
    inject,
} from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { UserHasNavItemAuthorization } from '@memberjunction/ng-base-application';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import {
    BaseDashboardPart,
    BuildWidgetDiscoveryFromCompiledClass,
    WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import { NavigationService } from '@memberjunction/ng-shared';
import { Subscription } from 'rxjs';
import { HealthObservatoryService, InstanceHealthReportModel } from '../../HealthObservatory/services/health-observatory.service';
import { ADMIN_APPLICATION_ID } from '../admin-constants';
import {
    AdminUsageAnalyticsService,
    AdminUsageSnapshot,
    UsageWindowDays,
} from '../services/admin-usage-analytics.service';

export const ADMIN_SECURITY_WATCHLIST_WIDGET_CLASS = 'AdminSecurityWatchlistWidget';

export interface WatchlistSignal {
    Id: string;
    Title: string;
    Detail: string;
    Badge: string;
    Tone: 'warning' | 'error' | 'success' | 'info';
    TargetNav: string;
    TargetSection: string;
}

/**
 * Compiled Angular `BaseDashboardPart` widget surfacing live probe warnings,
 * failed logins, error hotspots, and top usage highlights with 1-click drill-through.
 * Reusable on Admin Overview, Home, and any custom dashboard.
 */
@RegisterClass(BaseDashboardPart, 'AdminSecurityWatchlistWidget')
@Component({
    standalone: true,
    selector: 'mj-admin-security-watchlist-widget',
    templateUrl: './admin-security-watchlist-widget.component.html',
    styleUrls: ['./admin-security-watchlist-widget.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [CommonModule],
})
export class AdminSecurityWatchlistWidgetComponent extends BaseDashboardPart implements OnDestroy {
    public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
        ADMIN_SECURITY_WATCHLIST_WIDGET_CLASS,
        {
            Title: 'Health & Security Watchlist',
            Description: 'Live probe alerts, failed logins, error hotspots, and dormant seats with quick drill-through.',
            Icon: 'fa-solid fa-shield-halved',
            SupportedSurfaces: ['home', 'dashboard'],
            DefaultSizeClass: 'md',
            DefaultColSpan: 6,
            DefaultRowSpan: 2,
            Properties: [
                { name: 'windowDays', type: 'number', required: false, defaultValue: 30, description: 'Lookback window in days.' },
            ],
            SettingsSchema: {
                type: 'object',
                title: 'Watchlist Settings',
                properties: {
                    windowDays: { type: 'integer', title: 'Lookback Window (days)', enum: [7, 30, 90], default: 30 },
                },
                additionalProperties: false,
            },
        },
    );

    @Input() WidgetHostProps: WidgetHostProps | null = null;
    @Input() UserStateScope: string | null = null;
    @Input() WindowDays: UsageWindowDays = 30;
    @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

    public Signals: WatchlistSignal[] = [];

    private readonly analytics = inject(AdminUsageAnalyticsService);
    private readonly healthService = inject(HealthObservatoryService);
    private readonly navigationService = inject(NavigationService, { optional: true });
    private lastSnapshot: AdminUsageSnapshot | null = null;
    private readonly subs = new Subscription();

    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }

    public get IsAuthorized(): boolean {
        return UserHasNavItemAuthorization('Admin: Overview', this.ProviderToUse);
    }

    public get EffectiveWindowDays(): UsageWindowDays {
        const val = this.WidgetHostProps?.userSettings?.['windowDays'];
        return val === 7 || val === 30 || val === 90 ? val : this.WindowDays;
    }

    protected override initialize(): void {
        if (!this.IsAuthorized) {
            this.IsLoading = false;
            this.lastSnapshot = null;
            this.Signals = [];
            this.ErrorMessage = 'You do not have permission to view this widget.';
            this.cdr.markForCheck();
            return;
        }
        this.WindowDays = this.analytics.WindowDays$.value;
        this.subs.add(
            this.analytics.WindowDays$.subscribe((days) => {
                if (this.WindowDays !== days) {
                    this.WindowDays = days;
                    void this.loadContent();
                }
            }),
        );
        this.subs.add(
            this.healthService.LatestHealthReport$?.subscribe((report) => {
                if (report && this.lastSnapshot) {
                    this.Signals = this.buildSignals(this.lastSnapshot, report);
                    this.cdr.markForCheck();
                }
            }),
        );
        queueMicrotask(() => {
            void this.loadContent();
        });
    }

    public override ngOnDestroy(): void {
        this.subs.unsubscribe();
        super.ngOnDestroy();
    }

    public async loadContent(): Promise<void> {
        if (!this.IsAuthorized) {
            this.IsLoading = false;
            this.lastSnapshot = null;
            this.Signals = [];
            this.ErrorMessage = 'You do not have permission to view this widget.';
            this.cdr.markForCheck();
            return;
        }
        this.IsLoading = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();
        try {
            const [snap, health] = await Promise.all([
                this.analytics.LoadSnapshot(this.EffectiveWindowDays, this.ProviderToUse),
                this.healthService.RunHealthCheck('passive', '').catch(() => null),
            ]);
            this.lastSnapshot = snap;
            this.Signals = this.buildSignals(snap, health);
        } catch (err) {
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    public OpenSignal(signal: WatchlistSignal): void {
        void this.navigationService?.SwitchToApp(ADMIN_APPLICATION_ID, signal.TargetNav, { section: signal.TargetSection });
    }

    public OpenAll(): void {
        void this.navigationService?.SwitchToApp(ADMIN_APPLICATION_ID, 'Analytics & Audit', { section: 'audit' });
    }

    private buildSignals(snap: AdminUsageSnapshot, health: InstanceHealthReportModel | null): WatchlistSignal[] {
        return BuildWatchlistSignals(snap, health);
    }
}

/**
 * Builds watchlist signals from an Admin usage snapshot and optional live health report.
 * Surfaces `UNAVAILABLE` whenever `MJ: Audit Logs` could not be read instead of `CLEAR`.
 */
export function BuildWatchlistSignals(
    snap: AdminUsageSnapshot,
    health: InstanceHealthReportModel | null,
): WatchlistSignal[] {
    const out: WatchlistSignal[] = [];
    const alertProbe = health?.signals.find((s) => s.status === 'RED' || s.status === 'YELLOW');
    if (alertProbe) {
        out.push({
            Id: `probe-${alertProbe.code}`,
            Title: alertProbe.title,
            Detail: alertProbe.summary,
            Badge: alertProbe.status,
            Tone: alertProbe.status === 'RED' ? 'error' : 'warning',
            TargetNav: 'System & Dev',
            TargetSection: 'observatory',
        });
    }

    if (!snap.Sources.AuditLogs.Ok) {
        out.push({
            Id: 'failed-logins',
            Title: 'Audit Log Status Unavailable',
            Detail: snap.Sources.AuditLogs.UnavailableReason || 'Unable to read MJ: Audit Logs',
            Badge: 'UNAVAILABLE',
            Tone: 'warning',
            TargetNav: 'Analytics & Audit',
            TargetSection: 'audit',
        });
    } else {
        const capNote = snap.Sources.AuditLogs.Truncated ? ` (capped at latest ${snap.Sources.AuditLogs.MaxRows.toLocaleString()} rows)` : '';
        out.push({
            Id: 'failed-logins',
            Title: snap.FailedLogins > 0 ? `${snap.FailedLogins} Failed Login${snap.FailedLogins === 1 ? '' : 's'}` : 'Zero Failed Logins',
            Detail: `Checked MJ: Audit Logs over the last ${snap.WindowDays} days${capNote}`,
            Badge: snap.FailedLogins > 0 ? 'FAILED' : 'CLEAR',
            Tone: snap.FailedLogins > 0 ? 'error' : 'success',
            TargetNav: 'Analytics & Audit',
            TargetSection: 'audit',
        });
    }

    if (health) {
        out.push({
            Id: 'probes-passing',
            Title: `${health.summaryCounts.green} of ${health.signals.length} Core Probes Passing`,
            Detail: `Evaluated in ${health.totalDurationMs.toFixed(1)}ms · Click to open Health & Probes`,
            Badge: health.summaryCounts.red > 0 ? 'RED' : health.summaryCounts.yellow > 0 ? 'YELLOW' : 'GREEN',
            Tone: health.summaryCounts.red > 0 ? 'error' : health.summaryCounts.yellow > 0 ? 'warning' : 'success',
            TargetNav: 'System & Dev',
            TargetSection: 'observatory',
        });
    }

    const topDash = snap.TopDashboards[0];
    out.push({
        Id: 'usage-highlight',
        Title: topDash
            ? `Top Content: ${topDash.Name}`
            : `${snap.DormantMembers} Dormant Active Seat${snap.DormantMembers === 1 ? '' : 's'}`,
        Detail: topDash
            ? `${topDash.UniqueUsers} active user${topDash.UniqueUsers === 1 ? '' : 's'} (${snap.WindowDays}d) · ${topDash.LifetimeOpens} lifetime opens`
            : 'Active users with no recorded login in 30+ days',
        Badge: 'USAGE',
        Tone: 'info',
        TargetNav: 'Analytics & Audit',
        TargetSection: topDash ? 'content' : 'users',
    });

    return out;
}

/** Retains `AdminSecurityWatchlistWidgetComponent` against bundler tree-shaking. */
export function LoadAdminSecurityWatchlistWidget(): void {
    void AdminSecurityWatchlistWidgetComponent;
}
