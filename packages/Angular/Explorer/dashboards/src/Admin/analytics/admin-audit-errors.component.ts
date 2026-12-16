import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { Subscription } from 'rxjs';
import { ADMIN_APPLICATION_ID, AI_APPLICATION_ID } from '../admin-constants';
import {
    AdminUsageAnalyticsService,
    AdminUsageSnapshot,
    AuditLogEntry,
    UsageWindowDays,
} from '../services/admin-usage-analytics.service';

export type AuditSubTab = 'audit' | 'errors';

/**
 * Admin -> Analytics & Audit -> Audit & Errors.
 * 5-card cross-app rollup strip, underline sub-tabs (Audit Logs & Error Hotspots),
 * filter controls, and inline formatted JSON details expansion.
 */
@RegisterClass(BaseResourceComponent, 'AdminAuditErrorsResource')
@Component({
    standalone: false,
    selector: 'mj-admin-audit-errors',
    templateUrl: './admin-audit-errors.component.html',
    styleUrls: ['./admin-usage-members.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminAuditErrorsComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    public WindowDays: UsageWindowDays = 30;
    public ActiveTab: AuditSubTab = 'audit';
    public SearchTerm = '';
    public TypeFilter = 'all';
    public StatusFilter: 'all' | 'success' | 'failed' = 'all';
    public ExpandedAuditId: string | null = null;
    public IsLoading = false;
    public ErrorMessage: string | null = null;
    public Snapshot: AdminUsageSnapshot | null = null;

    private readonly analytics = inject(AdminUsageAnalyticsService);
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly subs = new Subscription();
    private isDestroyed = false;

    public get AuditTypeOptions(): string[] {
        const set = new Set<string>();
        for (const row of this.Snapshot?.AuditLogs ?? []) {
            if (row.AuditLogType) set.add(row.AuditLogType);
        }
        return Array.from(set).sort();
    }

    public get FilteredAuditLogs(): AuditLogEntry[] {
        const list = this.Snapshot?.AuditLogs ?? [];
        const q = this.SearchTerm.trim().toLowerCase();
        return list.filter((row) => {
            const isFailed = this.IsFailedStatus(row.Status);
            if (this.StatusFilter === 'failed' && !isFailed) return false;
            if (this.StatusFilter === 'success' && isFailed) return false;
            if (this.TypeFilter !== 'all' && row.AuditLogType !== this.TypeFilter) return false;
            if (
                q &&
                !row.UserName.toLowerCase().includes(q) &&
                !row.AuditLogType.toLowerCase().includes(q) &&
                !row.EntityName.toLowerCase().includes(q) &&
                !row.Details.toLowerCase().includes(q)
            ) {
                return false;
            }
            return true;
        });
    }

    public IsFailedStatus(status: string): boolean {
        return ['failed', 'error', 'denied'].includes((status || '').trim().toLowerCase());
    }

    public FormatJson(raw: string): string {
        if (!raw) return '{}';
        try {
            return JSON.stringify(JSON.parse(raw), null, 2);
        } catch {
            return raw;
        }
    }

    public override async GetResourceDisplayName(_data?: ResourceData): Promise<string> {
        return 'Audit & Errors';
    }

    public override async GetResourceIconClass(_data?: ResourceData): Promise<string> {
        return 'fa-solid fa-clipboard-list';
    }

    public override ngOnInit(): void {
        super.ngOnInit();
        this.WindowDays = this.analytics.WindowDays$.value;
        this.subs.add(
            this.analytics.WindowDays$.subscribe((days) => {
                if (this.WindowDays !== days) {
                    this.WindowDays = days;
                    void this.LoadData();
                }
            }),
        );
        queueMicrotask(() => {
            void this.LoadData();
        });
    }

    public override ngOnDestroy(): void {
        this.isDestroyed = true;
        this.subs.unsubscribe();
        super.ngOnDestroy();
    }

    public async LoadData(): Promise<void> {
        this.IsLoading = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();
        try {
            const snap = await this.analytics.LoadSnapshot(this.WindowDays, this.ProviderToUse);
            if (!this.isDestroyed) {
                this.Snapshot = snap;
            }
        } catch (err) {
            if (!this.isDestroyed) {
                this.ErrorMessage = err instanceof Error ? err.message : String(err);
            }
        } finally {
            if (!this.isDestroyed) {
                this.IsLoading = false;
                this.NotifyLoadComplete();
                this.cdr.markForCheck();
            }
        }
    }

    public SetTab(tab: AuditSubTab): void {
        this.ActiveTab = tab;
        this.cdr.markForCheck();
    }

    public ToggleExpand(id: string): void {
        this.ExpandedAuditId = this.ExpandedAuditId === id ? null : id;
        this.cdr.markForCheck();
    }

    public OpenAIAnalytics(): void {
        void this.navigationService.SwitchToApp(AI_APPLICATION_ID, 'Analytics');
    }

    public OpenAPIKeys(): void {
        void this.navigationService.SwitchToApp(ADMIN_APPLICATION_ID, 'Identity & Access', { section: 'api-keys' });
    }

    public OpenPermissionAudit(): void {
        void this.navigationService.SwitchToApp(ADMIN_APPLICATION_ID, 'Identity & Access', { section: 'permission-audit' });
    }

    public OpenObservatory(): void {
        void this.navigationService.SwitchToApp(ADMIN_APPLICATION_ID, 'System & Dev', { section: 'observatory' });
    }

    public OpenTelemetry(): void {
        void this.navigationService.SwitchToApp(ADMIN_APPLICATION_ID, 'System & Dev', { section: 'telemetry' });
    }

    public FormatDate(d: Date | null): string {
        if (!d) return '—';
        return d.toISOString().replace('T', ' ').slice(0, 19);
    }
}

/** Retains `AdminAuditErrorsComponent` against bundler tree-shaking. */
export function LoadAdminAuditErrorsResource(): void {
    void AdminAuditErrorsComponent;
}
