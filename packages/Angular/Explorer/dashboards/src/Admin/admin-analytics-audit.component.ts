import { Component, OnDestroy, OnInit, inject } from '@angular/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { RegisterClass } from '@memberjunction/global';
import { Subscription } from 'rxjs';
import { AdminSection, BaseAdminContainerComponent } from './base-admin-container.component';
import { AdminUsageAnalyticsService, UsageWindowDays } from './services/admin-usage-analytics.service';

const ANALYTICS_WINDOW_KEY = 'mj.admin.analytics.windowDays.v1';

/**
 * Admin -> Analytics & Audit. Persistent user usage analytics, content access,
 * per-user AI spend attribution, audit logs, and error hotspots.
 * Individual sections are gated by `MJ: Authorizations` so orgs can grant
 * usage/AI visibility without exposing raw audit logs.
 */
@RegisterClass(BaseResourceComponent, 'AdminAnalyticsAudit')
@Component({
    standalone: false,
    selector: 'mj-admin-analytics-audit',
    templateUrl: './admin-container.component.html',
    styleUrls: ['./admin-container.component.css'],
})
export class AdminAnalyticsAuditComponent extends BaseAdminContainerComponent implements OnInit, OnDestroy {
    public readonly ContainerTitle = 'Analytics & Audit';
    public readonly ContainerIcon = 'fa-solid fa-chart-column';
    public readonly ContainerSubtitle = 'Persistent user adoption, content access, AI spend attribution, and audit logs';
    public override readonly RequiredAuthorizationName = 'Admin: Analytics';

    public override ShowWindowControls = true;

    public readonly Sections: AdminSection[] = [
        {
            id: 'users',
            aliases: ['members'],
            group: 'People & Product Usage',
            authorizationName: 'Admin: Analytics: Usage',
            label: 'Users',
            icon: 'fa-solid fa-users',
            description: 'Logins, 30d dot-plot & dormant seats',
            source: { kind: 'resource', driverClass: 'AdminUsageMembersResource' },
        },
        {
            id: 'content',
            group: 'People & Product Usage',
            authorizationName: 'Admin: Analytics: Usage',
            label: 'Content & Data',
            icon: 'fa-solid fa-layer-group',
            description: 'Dashboards, collections & entities',
            source: { kind: 'resource', driverClass: 'AdminUsageContentResource' },
        },
        {
            id: 'ai',
            group: 'People & Product Usage',
            authorizationName: 'Admin: Analytics: Usage',
            label: 'AI Spend',
            icon: 'fa-solid fa-microchip',
            description: 'Per-user conversations & AI spend',
            source: { kind: 'resource', driverClass: 'AdminUsageAIResource' },
        },
        {
            id: 'audit',
            group: 'Security, Errors & Rollup',
            authorizationName: 'Admin: Analytics: Audit Log',
            label: 'Audit & Errors',
            icon: 'fa-solid fa-clipboard-list',
            description: 'Audit logs, error hotspots & rollups',
            source: { kind: 'resource', driverClass: 'AdminAuditErrorsResource' },
        },
    ];

    private readonly analytics = inject(AdminUsageAnalyticsService);
    private readonly subs = new Subscription();

    public override async ngOnInit(): Promise<void> {
        if (!this.IsAuthorized) {
            await super.ngOnInit();
            return;
        }
        const paramWindow = this.parseWindowParam(this.GetQueryParams()['window']);
        const savedWindow = this.loadSavedWindow();
        const initialWindow = paramWindow ?? savedWindow ?? this.analytics.WindowDays$.value;
        this.WindowDays = initialWindow;
        this.analytics.SetWindowDays(initialWindow);

        this.subs.add(
            this.analytics.WindowDays$.subscribe((days) => {
                this.WindowDays = days;
                this.cdr.markForCheck();
            }),
        );
        this.subs.add(
            this.analytics.LatestSnapshot$.subscribe((snap) => {
                if (!snap) return;
                const usersSec = this.Sections.find((s) => s.id === 'users');
                const auditSec = this.Sections.find((s) => s.id === 'audit');
                if (usersSec) usersSec.badge = snap.TotalMembers;
                if (auditSec) auditSec.badge = snap.AuditLogs.length;
                this.cdr.markForCheck();
            }),
        );
        await super.ngOnInit();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, source: 'popstate' | 'deeplink'): void {
        super.OnQueryParamsChanged(params, source);
        const paramWindow = this.parseWindowParam(params['window']);
        if (paramWindow && paramWindow !== this.WindowDays) {
            this.WindowDays = paramWindow;
            this.analytics.SetWindowDays(paramWindow);
            this.cdr.markForCheck();
        }
    }

    public override ngOnDestroy(): void {
        this.subs.unsubscribe();
        super.ngOnDestroy();
    }

    public override OnHeaderWindowSelect(days: UsageWindowDays): void {
        super.OnHeaderWindowSelect(days);
        this.analytics.SetWindowDays(days);
        this.persistWindow(days);
        this.UpdateQueryParams({ window: String(days) });
    }

    public override OnHeaderExportClick(): void {
        this.analytics.RequestExport();
    }

    private parseWindowParam(raw: string | undefined): UsageWindowDays | null {
        if (raw === '7' || raw === '7d') return 7;
        if (raw === '30' || raw === '30d') return 30;
        if (raw === '90' || raw === '90d') return 90;
        return null;
    }

    private loadSavedWindow(): UsageWindowDays | null {
        try {
            return this.parseWindowParam(UserInfoEngine?.Instance?.GetSetting(ANALYTICS_WINDOW_KEY) ?? undefined);
        } catch {
            return null;
        }
    }

    private persistWindow(days: UsageWindowDays): void {
        try {
            UserInfoEngine?.Instance?.SetSettingDebounced(ANALYTICS_WINDOW_KEY, String(days));
        } catch {
            // Graceful no-op in isolated test environments
        }
    }
}

/** Retains `AdminAnalyticsAuditComponent` against bundler tree-shaking. */
export function LoadAdminAnalyticsAudit(): void {
    void AdminAnalyticsAuditComponent;
}
