import { Component, OnDestroy, OnInit, inject } from '@angular/core';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { RegisterClass } from '@memberjunction/global';
import { Subscription } from 'rxjs';
import { AdminSection, BaseAdminContainerComponent } from './base-admin-container.component';
import { AdminUsageAnalyticsService, UsageWindowDays } from './services/admin-usage-analytics.service';

/**
 * Admin -> Analytics & Audit. Persistent member usage analytics, content access,
 * per-member AI spend attribution, audit logs, and error hotspots.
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
    public readonly ContainerSubtitle = 'Persistent member adoption, content access, AI spend attribution, and audit logs';

    public override ShowWindowControls = true;

    public readonly Sections: AdminSection[] = [
        {
            id: 'members',
            group: 'People & Product Usage',
            authorizationName: 'Admin: Analytics: Usage',
            label: 'Members',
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
            description: 'Per-member conversations & AI spend',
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
        this.WindowDays = this.analytics.WindowDays$.value;
        this.subs.add(
            this.analytics.WindowDays$.subscribe((days) => {
                this.WindowDays = days;
                this.cdr.markForCheck();
            }),
        );
        this.subs.add(
            this.analytics.LatestSnapshot$.subscribe((snap) => {
                if (!snap) return;
                const membersSec = this.Sections.find((s) => s.id === 'members');
                const auditSec = this.Sections.find((s) => s.id === 'audit');
                if (membersSec) membersSec.badge = snap.TotalMembers;
                if (auditSec) auditSec.badge = snap.AuditLogs.length;
                this.cdr.markForCheck();
            }),
        );
        await super.ngOnInit();
    }

    public override ngOnDestroy(): void {
        this.subs.unsubscribe();
        super.ngOnDestroy();
    }

    public override OnHeaderWindowSelect(days: UsageWindowDays): void {
        super.OnHeaderWindowSelect(days);
        this.analytics.SetWindowDays(days);
    }

    public override OnHeaderExportClick(): void {
        this.analytics.RequestExport();
    }
}

/** Retains `AdminAnalyticsAuditComponent` against bundler tree-shaking. */
export function LoadAdminAnalyticsAudit(): void {
    void AdminAnalyticsAuditComponent;
}
