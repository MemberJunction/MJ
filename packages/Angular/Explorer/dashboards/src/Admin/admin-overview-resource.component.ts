import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { CompositeKey, Metadata } from '@memberjunction/core';
import { DashboardEngine, MJDashboardEntity, ResourceData, UserInfoEngine } from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { UserHasNavItemAuthorization } from '@memberjunction/ng-base-application';
import { DashboardNavRequestEvent } from '@memberjunction/ng-dashboard-viewer';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { Subscription } from 'rxjs';
import { DashboardEditorLoadError } from '../DashboardEditor/dashboard-editor.types';
import { HealthObservatoryService, InstanceHealthReportModel } from '../HealthObservatory/services/health-observatory.service';
import { ADMIN_APPLICATION_ID, ADMIN_OVERVIEW_DASHBOARD_ID } from './admin-constants';
import {
    AdminUsageAnalyticsService,
    AdminUsageSnapshot,
    UsageWindowDays,
} from './services/admin-usage-analytics.service';

/**
 * Admin -> Overview. Powered by MJ's Unified Dashboard Platform (`<mj-dashboard-editor>`
 * in `card-grid` mode) backed by the metadata `Admin Overview` dashboard record,
 * topped with a 6-card live KPI strip and health status header.
 */
@RegisterClass(BaseResourceComponent, 'AdminOverviewResource')
@Component({
    standalone: false,
    selector: 'mj-admin-overview-resource',
    templateUrl: './admin-overview-resource.component.html',
    styleUrls: ['./admin-overview-resource.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminOverviewResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    public readonly RequiredAuthorizationName = 'Admin: Overview';
    public DashboardId: string | null = null;
    public IsLoading = true;
    public IsRefreshingMetrics = false;
    public LoadError: string | null = null;
    public WindowDays: UsageWindowDays = 30;
    public readonly WindowOptions: ReadonlyArray<UsageWindowDays> = [7, 30, 90];

    public get IsAuthorized(): boolean {
        return UserHasNavItemAuthorization(this.RequiredAuthorizationName, this.ProviderToUse);
    }

    public Snapshot: AdminUsageSnapshot | null = null;
    public HealthReport: InstanceHealthReportModel | null = null;

    private readonly cdr = inject(ChangeDetectorRef);
    private readonly analytics = inject(AdminUsageAnalyticsService);
    private readonly healthService = inject(HealthObservatoryService);
    private readonly subs = new Subscription();
    private isDestroyed = false;

    public get StickinessPct(): number {
        if (!this.Snapshot || this.Snapshot.MAU <= 0) return 0;
        return Math.round((this.Snapshot.DAU / this.Snapshot.MAU) * 100);
    }

    public get ActivePct(): number {
        if (!this.Snapshot || this.Snapshot.TotalMembers <= 0) return 0;
        return Math.round((this.Snapshot.ActiveMembers / this.Snapshot.TotalMembers) * 100);
    }

    public get HealthPillLabel(): string {
        if (!this.HealthReport) return 'CHECKING HEALTH';
        const counts = this.HealthReport.summaryCounts;
        const parts = [`${counts.green} Green`];
        if (counts.yellow > 0) parts.push(`${counts.yellow} Yellow`);
        if (counts.red > 0) parts.push(`${counts.red} Red`);
        const prefix =
            this.HealthReport.overallStatus === 'GREEN'
                ? 'HEALTHY'
                : this.HealthReport.overallStatus === 'YELLOW'
                    ? 'DEGRADED'
                    : 'ATTENTION';
        return `${prefix} · ${parts.join(', ')}`;
    }

    public get HealthTone(): 'green' | 'yellow' | 'red' {
        const st = this.HealthReport?.overallStatus;
        if (st === 'RED') return 'red';
        if (st === 'YELLOW') return 'yellow';
        return 'green';
    }

    public override async GetResourceDisplayName(_data?: ResourceData): Promise<string> {
        return 'Overview';
    }

    public override async GetResourceIconClass(_data?: ResourceData): Promise<string> {
        return 'fa-solid fa-gauge-high';
    }

    private static readonly OVERVIEW_WINDOW_KEY = 'mj.admin.overview.windowDays.v1';

    public override ngOnInit(): void {
        super.ngOnInit();
        if (!this.IsAuthorized) {
            this.DashboardId = null;
            this.IsLoading = false;
            this.LoadError = 'You do not have permission to view Admin Overview.';
            this.NotifyLoadComplete();
            this.cdr.markForCheck();
            return;
        }
        const paramWindow = this.parseWindowParam(this.GetQueryParams()['window']);
        const savedWindow = this.loadSavedWindow();
        const initialWindow = paramWindow ?? savedWindow ?? this.analytics.WindowDays$.value;
        this.WindowDays = initialWindow;
        this.analytics.SetWindowDays(initialWindow);

        this.subs.add(
            this.analytics.WindowDays$.subscribe((days) => {
                if (this.WindowDays !== days) {
                    this.WindowDays = days;
                    void this.loadMetrics();
                }
            }),
        );
        this.subs.add(
            this.healthService.LatestHealthReport$.subscribe((report) => {
                if (report && report !== this.HealthReport && !this.isDestroyed) {
                    this.HealthReport = report;
                    this.cdr.markForCheck();
                }
            }),
        );
        queueMicrotask(() => {
            void this.resolveDashboard();
            void this.loadMetrics();
        });
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        if (!this.IsAuthorized) return;
        const paramWindow = this.parseWindowParam(params['window']);
        if (paramWindow && paramWindow !== this.WindowDays) {
            this.WindowDays = paramWindow;
            this.analytics.SetWindowDays(paramWindow);
            void this.loadMetrics();
            this.cdr.markForCheck();
        }
    }

    public override ngOnDestroy(): void {
        this.isDestroyed = true;
        this.subs.unsubscribe();
        super.ngOnDestroy();
    }

    public SetWindow(days: UsageWindowDays): void {
        if (!this.IsAuthorized) return;
        this.WindowDays = days;
        this.analytics.SetWindowDays(days);
        this.persistWindow(days);
        this.UpdateQueryParams({ window: String(days) });
        void this.loadMetrics();
    }

    private parseWindowParam(raw: string | undefined): UsageWindowDays | null {
        if (raw === '7' || raw === '7d') return 7;
        if (raw === '30' || raw === '30d') return 30;
        if (raw === '90' || raw === '90d') return 90;
        return null;
    }

    private loadSavedWindow(): UsageWindowDays | null {
        try {
            return this.parseWindowParam(UserInfoEngine?.Instance?.GetSetting(AdminOverviewResourceComponent.OVERVIEW_WINDOW_KEY) ?? undefined);
        } catch {
            return null;
        }
    }

    private persistWindow(days: UsageWindowDays): void {
        try {
            UserInfoEngine?.Instance?.SetSettingDebounced(AdminOverviewResourceComponent.OVERVIEW_WINDOW_KEY, String(days));
        } catch {
            // Graceful no-op in isolated test contexts
        }
    }

    public OpenSection(navItemName: string, section: string): void {
        void this.navigationService.SwitchToApp(ADMIN_APPLICATION_ID, navItemName, { section });
    }

    public OnDashboardLoaded(): void {
        this.IsLoading = false;
        this.LoadError = null;
        this.NotifyLoadComplete();
        this.cdr.markForCheck();
    }

    public OnDashboardLoadFailed(err: DashboardEditorLoadError | null): void {
        this.IsLoading = false;
        this.LoadError = err?.Message || 'Failed to load Admin Overview dashboard.';
        this.NotifyLoadComplete();
        this.cdr.markForCheck();
    }

    public OnDashboardNavRequested(event: DashboardNavRequestEvent): void {
        const req = event?.request;
        if (!req) return;
        if (req.type === 'OpenEntityRecord') {
            const md = this.ProviderToUse ?? Metadata.Provider;
            const entityInfo = md?.EntityByName(req.entityName);
            if (!entityInfo) return;
            this.navigationService.OpenEntityRecord(
                req.entityName,
                CompositeKey.FromURLSegment(entityInfo, req.recordId),
            );
        } else if (req.type === 'OpenDashboard') {
            this.navigationService.OpenDashboard(req.dashboardId, 'Dashboard');
        } else if (req.type === 'OpenQuery') {
            this.navigationService.OpenQuery(req.queryId, 'Query');
        } else if (req.type === 'OpenNavItem') {
            void this.navigationService.OpenNavItemByName(
                req.navItemName,
                req.queryParams ? { queryParams: req.queryParams } : undefined,
            );
        }
    }

    public OnOpenInDashboards(dashboard: MJDashboardEntity): void {
        if (dashboard?.ID) {
            this.navigationService.OpenDashboard(dashboard.ID, dashboard.Name || 'Admin Overview');
        }
    }

    public async Refresh(): Promise<void> {
        if (!this.IsAuthorized) return;
        await Promise.all([this.resolveDashboard(true), this.loadMetrics(true)]);
    }

    private async loadMetrics(forceRefresh = false): Promise<void> {
        this.IsRefreshingMetrics = true;
        this.cdr.markForCheck();
        try {
            const [snap, health] = await Promise.all([
                this.analytics.LoadSnapshot(this.WindowDays, this.ProviderToUse).catch(() => null),
                this.healthService.RunHealthCheck('passive', '', forceRefresh).catch(() => null),
            ]);
            if (this.isDestroyed) return;
            if (snap) this.Snapshot = snap;
            if (health) this.HealthReport = health;
        } finally {
            this.IsRefreshingMetrics = false;
            this.cdr.markForCheck();
        }
    }

    private async resolveDashboard(forceRefresh = false): Promise<void> {
        this.IsLoading = true;
        this.LoadError = null;
        this.cdr.markForCheck();

        try {
            await DashboardEngine.Instance.Config(forceRefresh, this.ProviderToUse?.CurrentUser, this.ProviderToUse);
            if (this.isDestroyed) return;

            const dashboards = DashboardEngine.Instance.Dashboards ?? [];
            const match =
                dashboards.find((d) => UUIDsEqual(d.ID, ADMIN_OVERVIEW_DASHBOARD_ID)) ??
                dashboards.find((d) => d.Name?.trim().toLowerCase() === 'admin overview' && d.Type === 'Config');

            if (!match) {
                this.DashboardId = null;
                this.LoadError =
                    'The "Admin Overview" metadata dashboard has not been synced to this database yet. Run metadata sync to seed it.';
                this.IsLoading = false;
                this.NotifyLoadComplete();
                this.cdr.markForCheck();
                return;
            }

            this.DashboardId = match.ID;
            this.IsLoading = false;
            this.NotifyLoadComplete();
            this.cdr.markForCheck();
        } catch (err) {
            if (!this.isDestroyed) {
                this.LoadError = err instanceof Error ? err.message : String(err);
                this.IsLoading = false;
                this.NotifyLoadComplete();
                this.cdr.markForCheck();
            }
        }
    }
}

/** Retains `AdminOverviewResourceComponent` against bundler tree-shaking. */
export function LoadAdminOverviewResource(): void {
    void AdminOverviewResourceComponent;
}
