import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { ResourceData, UserInfoEngine } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { type TabConfig } from '@memberjunction/ng-ui-components';
import { Subscription } from 'rxjs';
import { ADMIN_APPLICATION_ID, AI_APPLICATION_ID } from '../admin-constants';
import {
    AdminUsageAnalyticsService,
    AdminUsageSnapshot,
    AuditLogEntry,
    UsageWindowDays,
} from '../services/admin-usage-analytics.service';

export type AuditSubTab = 'audit' | 'errors';

interface AuditErrorsPreferences {
    ActiveTab: AuditSubTab;
    TypeFilter: string;
    StatusFilter: 'all' | 'success' | 'failed';
    ShowSummaryStrip: boolean;
}

const AUDIT_ERRORS_PREFS_KEY = 'mj.admin.analytics.audit.v1';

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
    public ShowSummaryStrip = true;
    public ExpandedAuditId: string | null = null;
    public IsLoading = false;
    public ErrorMessage: string | null = null;
    public Snapshot: AdminUsageSnapshot | null = null;

    private readonly analytics = inject(AdminUsageAnalyticsService);
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly subs = new Subscription();
    private isDestroyed = false;

    public get AuditTabs(): TabConfig[] {
        const snap = this.Snapshot;
        return [
            {
                key: 'audit',
                label: 'Audit Logs',
                icon: 'fa-solid fa-clipboard-list',
                badge: snap?.AuditLogs.length ?? 0,
            },
            {
                key: 'errors',
                label: 'Error Hotspots',
                icon: 'fa-solid fa-bug',
                badge: snap?.ErrorHotspots.length ?? 0,
                badgeVariant: (snap?.ErrorHotspots.length ?? 0) > 0 ? 'error' : 'default',
            },
        ];
    }

    public OnAuditTabChange(key: string): void {
        if (key === 'audit' || key === 'errors') {
            this.SetTab(key);
        }
    }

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
        this.loadPreferences();
        this.applyQueryParams(this.GetQueryParams());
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

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        this.applyQueryParams(params);
        this.cdr.markForCheck();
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
        this.persistPreferences();
        this.UpdateQueryParams({ tab: tab === 'audit' ? null : tab });
        this.cdr.markForCheck();
    }

    public OnFiltersChanged(): void {
        this.persistPreferences();
        this.UpdateQueryParams({
            status: this.StatusFilter === 'all' ? null : this.StatusFilter,
            type: this.TypeFilter === 'all' ? null : this.TypeFilter,
        });
        this.cdr.markForCheck();
    }

    public ToggleSummaryStrip(): void {
        this.ShowSummaryStrip = !this.ShowSummaryStrip;
        this.persistPreferences();
        this.cdr.markForCheck();
    }

    public ToggleExpand(id: string): void {
        this.ExpandedAuditId = this.ExpandedAuditId === id ? null : id;
        this.UpdateQueryParams({ eventId: this.ExpandedAuditId });
        this.cdr.markForCheck();
    }

    private applyQueryParams(params: Record<string, string>): void {
        if (params['tab'] === 'audit' || params['tab'] === 'errors') {
            this.ActiveTab = params['tab'];
        }
        if (params['status'] === 'all' || params['status'] === 'success' || params['status'] === 'failed') {
            this.StatusFilter = params['status'];
        }
        if (params['type']) {
            this.TypeFilter = params['type'];
        }
        if (params['eventId']) {
            this.ExpandedAuditId = params['eventId'];
        }
    }

    private loadPreferences(): void {
        try {
            const raw = UserInfoEngine?.Instance?.GetSetting(AUDIT_ERRORS_PREFS_KEY);
            if (!raw) return;
            const p = JSON.parse(raw) as Partial<AuditErrorsPreferences> | null;
            if (!p || typeof p !== 'object') return;
            if (p.ActiveTab === 'audit' || p.ActiveTab === 'errors') this.ActiveTab = p.ActiveTab;
            if (typeof p.TypeFilter === 'string') this.TypeFilter = p.TypeFilter;
            if (p.StatusFilter === 'all' || p.StatusFilter === 'success' || p.StatusFilter === 'failed') {
                this.StatusFilter = p.StatusFilter;
            }
            if (typeof p.ShowSummaryStrip === 'boolean') this.ShowSummaryStrip = p.ShowSummaryStrip;
        } catch {
            // Fall back cleanly to defaults
        }
    }

    private persistPreferences(): void {
        try {
            const prefs: AuditErrorsPreferences = {
                ActiveTab: this.ActiveTab,
                TypeFilter: this.TypeFilter,
                StatusFilter: this.StatusFilter,
                ShowSummaryStrip: this.ShowSummaryStrip,
            };
            UserInfoEngine?.Instance?.SetSettingDebounced(AUDIT_ERRORS_PREFS_KEY, JSON.stringify(prefs));
        } catch {
            // Graceful no-op in tests
        }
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
