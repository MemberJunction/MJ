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
import { ADMIN_APPLICATION_ID } from '../admin-constants';
import {
    AdminUsageAnalyticsService,
    AdminUsageSnapshot,
    DailyAdoptionPoint,
    UsageWindowDays,
} from '../services/admin-usage-analytics.service';

export const ADMIN_MEMBER_ADOPTION_WIDGET_CLASS = 'AdminMemberAdoptionWidget';

/**
 * Compiled Angular `BaseDashboardPart` widget displaying dual-series DAU & Sessions
 * trend over MJ: Audit Logs. Reusable on Admin Overview, Home, and any custom dashboard.
 */
@RegisterClass(BaseDashboardPart, 'AdminMemberAdoptionWidget')
@Component({
    standalone: true,
    selector: 'mj-admin-member-adoption-widget',
    templateUrl: './admin-member-adoption-widget.component.html',
    styleUrls: ['./admin-member-adoption-widget.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [CommonModule],
})
export class AdminMemberAdoptionWidgetComponent extends BaseDashboardPart implements OnDestroy {
    public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
        ADMIN_MEMBER_ADOPTION_WIDGET_CLASS,
        {
            Title: 'User Adoption & Sessions',
            Description: 'Active users, DAU/WAU/MAU stickiness, sessions, and daily adoption trend from MJ: Audit Logs.',
            Icon: 'fa-solid fa-chart-area',
            SupportedSurfaces: ['home', 'dashboard'],
            DefaultSizeClass: 'md',
            DefaultColSpan: 6,
            DefaultRowSpan: 2,
            Properties: [
                {
                    name: 'windowDays',
                    type: 'number',
                    required: false,
                    defaultValue: 30,
                    description: 'Lookback window in days (7, 30, or 90).',
                },
            ],
            SettingsSchema: {
                type: 'object',
                title: 'User Adoption Settings',
                properties: {
                    windowDays: {
                        type: 'integer',
                        title: 'Lookback Window (days)',
                        enum: [7, 30, 90],
                        default: 30,
                    },
                },
                additionalProperties: false,
            },
        },
    );

    @Input() WidgetHostProps: WidgetHostProps | null = null;
    @Input() UserStateScope: string | null = null;
    @Input() WindowDays: UsageWindowDays = 30;
    @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

    public Snapshot: AdminUsageSnapshot | null = null;
    private readonly analytics = inject(AdminUsageAnalyticsService);
    private readonly navigationService = inject(NavigationService, { optional: true });
    private readonly subs = new Subscription();

    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }

    public get IsAuthorized(): boolean {
        return (
            UserHasNavItemAuthorization('Admin: Overview', this.ProviderToUse) ||
            UserHasNavItemAuthorization('Admin: Analytics: Usage', this.ProviderToUse)
        );
    }

    public get EffectiveWindowDays(): UsageWindowDays {
        const setting = this.WidgetHostProps?.userSettings?.['windowDays'];
        if (setting === 7 || setting === 30 || setting === 90) return setting;
        return this.WindowDays;
    }

    public get MaxY(): number {
        const trend = this.Snapshot?.DailyTrend ?? [];
        const raw = Math.max(4, ...trend.map((d) => Math.max(d.Sessions, d.ActiveUsers)));
        return Math.ceil(raw / 4) * 4;
    }

    public get YTicks(): Array<{ value: number; y: number }> {
        const max = this.MaxY;
        const padT = 14;
        const plotH = 142;
        return [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
            value: Math.round(max * frac),
            y: Number((padT + plotH * (1 - frac)).toFixed(1)),
        }));
    }

    public get XTicks(): Array<{ label: string; x: number }> {
        const trend = this.Snapshot?.DailyTrend ?? [];
        if (trend.length === 0) return [];
        const padL = 34;
        const plotW = 540;
        const step = Math.max(1, Math.floor((trend.length - 1) / 5));
        const out: Array<{ label: string; x: number }> = [];
        for (let i = 0; i < trend.length; i += step) {
            const x = trend.length === 1 ? padL + plotW / 2 : padL + (i / (trend.length - 1)) * plotW;
            out.push({ label: trend[i].Label, x: Number(x.toFixed(1)) });
        }
        const last = trend.length - 1;
        if (out.length === 0 || out[out.length - 1].label !== trend[last].Label) {
            out.push({ label: trend[last].Label, x: padL + plotW });
        }
        return out;
    }

    public get SessionsLinePath(): string {
        return this.buildLinePath((p) => p.Sessions);
    }

    public get SessionsAreaPath(): string {
        return this.buildAreaPath((p) => p.Sessions);
    }

    public get DauLinePath(): string {
        return this.buildLinePath((p) => p.ActiveUsers);
    }

    public get DauAreaPath(): string {
        return this.buildAreaPath((p) => p.ActiveUsers);
    }

    protected override initialize(): void {
        if (!this.IsAuthorized) {
            this.IsLoading = false;
            this.Snapshot = null;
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
            this.Snapshot = null;
            this.ErrorMessage = 'You do not have permission to view this widget.';
            this.cdr.markForCheck();
            return;
        }
        this.IsLoading = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();
        try {
            this.Snapshot = await this.analytics.LoadSnapshot(this.EffectiveWindowDays, this.ProviderToUse);
        } catch (err) {
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    public OpenAnalytics(): void {
        void this.navigationService?.SwitchToApp(ADMIN_APPLICATION_ID, 'Analytics & Audit', { section: 'users' });
    }

    private buildCoords(pick: (p: DailyAdoptionPoint) => number): Array<{ x: number; y: number }> {
        const trend = this.Snapshot?.DailyTrend ?? [];
        if (trend.length === 0) return [];
        const padL = 34;
        const padT = 14;
        const plotW = 540;
        const plotH = 142;
        const max = this.MaxY;
        return trend.map((pt, i) => {
            const x = trend.length === 1 ? padL + plotW / 2 : padL + (i / (trend.length - 1)) * plotW;
            const y = padT + plotH * (1 - pick(pt) / max);
            return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
        });
    }

    private buildLinePath(pick: (p: DailyAdoptionPoint) => number): string {
        const pts = this.buildCoords(pick);
        if (pts.length === 0) return '';
        return pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ');
    }

    private buildAreaPath(pick: (p: DailyAdoptionPoint) => number): string {
        const pts = this.buildCoords(pick);
        if (pts.length === 0) return '';
        const baseY = 156;
        const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ');
        return `${line} L${pts[pts.length - 1].x} ${baseY} L${pts[0].x} ${baseY} Z`;
    }
}

/** Retains `AdminMemberAdoptionWidgetComponent` against bundler tree-shaking. */
export function LoadAdminMemberAdoptionWidget(): void {
    void AdminMemberAdoptionWidgetComponent;
}
