import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { Subscription } from 'rxjs';
import {
    AdminMemberSummary,
    AdminUsageAnalyticsService,
    AdminUsageSnapshot,
    UsageWindowDays,
} from '../services/admin-usage-analytics.service';

export type MemberFilterMode = 'all' | 'active' | 'dormant' | 'ai';

/**
 * Admin -> Analytics & Audit -> Members.
 * Displays the dormant seat banner, 30-day activity dot-plot matrix,
 * searchable member directory, and member detail drawer showing accessed dashboards & collections.
 */
@RegisterClass(BaseResourceComponent, 'AdminUsageMembersResource')
@Component({
    standalone: false,
    selector: 'mj-admin-usage-members',
    templateUrl: './admin-usage-members.component.html',
    styleUrls: ['./admin-usage-members.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminUsageMembersComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    public WindowDays: UsageWindowDays = 30;
    public FilterMode: MemberFilterMode = 'all';
    public SearchTerm = '';
    public ShowMatrix = true;
    public IsLoading = false;
    public ErrorMessage: string | null = null;
    public Snapshot: AdminUsageSnapshot | null = null;
    public SelectedMember: AdminMemberSummary | null = null;

    private readonly analytics = inject(AdminUsageAnalyticsService);
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly subs = new Subscription();
    private isDestroyed = false;

    public get MatrixDateLabels(): string[] {
        const now = this.Snapshot?.LoadedAt ?? new Date();
        const dayMs = 24 * 60 * 60 * 1000;
        const fmt = (offsetDays: number) =>
            new Date(now.getTime() - offsetDays * dayMs).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
        return [fmt(29), fmt(19), fmt(9), 'Today'];
    }

    public get FilteredMembers(): AdminMemberSummary[] {
        const list = this.Snapshot?.Members ?? [];
        const q = this.SearchTerm.trim().toLowerCase();
        return list.filter((m) => {
            if (this.FilterMode === 'active' && !m.IsActive) return false;
            if (this.FilterMode === 'dormant' && !(m.IsActive && (m.DaysSinceLogin === null || m.DaysSinceLogin >= 30))) {
                return false;
            }
            if (this.FilterMode === 'ai' && m.Conversations === 0 && m.AISpend === 0) return false;
            if (
                q &&
                !m.Name.toLowerCase().includes(q) &&
                !m.Email.toLowerCase().includes(q) &&
                !m.Role.toLowerCase().includes(q)
            ) {
                return false;
            }
            return true;
        });
    }

    public override async GetResourceDisplayName(_data?: ResourceData): Promise<string> {
        return 'Members';
    }

    public override async GetResourceIconClass(_data?: ResourceData): Promise<string> {
        return 'fa-solid fa-users';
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
        this.subs.add(
            this.analytics.ExportRequested$.subscribe(() => {
                this.exportCsv();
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
            if (this.isDestroyed) return;
            this.Snapshot = snap;
            if (this.SelectedMember) {
                this.SelectedMember = snap.Members.find((m) => m.UserID === this.SelectedMember!.UserID) ?? null;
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

    public SetWindow(days: UsageWindowDays): void {
        if (this.WindowDays === days) return;
        this.WindowDays = days;
        this.analytics.SetWindowDays(days);
        void this.LoadData();
    }

    public SetFilter(mode: MemberFilterMode): void {
        this.FilterMode = mode;
        this.cdr.markForCheck();
    }

    public ToggleMatrix(): void {
        this.ShowMatrix = !this.ShowMatrix;
        this.cdr.markForCheck();
    }

    public SelectMember(member: AdminMemberSummary): void {
        this.SelectedMember = this.SelectedMember?.UserID === member.UserID ? null : member;
        this.cdr.markForCheck();
    }

    public ActiveDaysCount(m: AdminMemberSummary): number {
        return m.Activity30d.filter((v) => v > 0).length;
    }

    public FormatDate(d: Date | null): string {
        if (!d) return 'Never';
        return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    }

    private exportCsv(): void {
        const rows = this.FilteredMembers;
        if (rows.length === 0 || typeof document === 'undefined') return;
        const header = ['Name', 'Email', 'Role', 'LastLogin', 'Sessions', 'Dashboards', 'Collections', 'Conversations', 'AISpendUSD'];
        const lines = [
            header.join(','),
            ...rows.map((m) =>
                [
                    `"${m.Name.replace(/"/g, '""')}"`,
                    `"${m.Email.replace(/"/g, '""')}"`,
                    `"${m.Role.replace(/"/g, '""')}"`,
                    `"${m.LastLoginAt ? m.LastLoginAt.toISOString() : 'Never'}"`,
                    m.Sessions,
                    m.DashboardsAccessed,
                    m.CollectionsAccessed,
                    m.Conversations,
                    m.AISpend.toFixed(2),
                ].join(','),
            ),
        ];
        const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `mj-member-analytics-${this.WindowDays}d.csv`;
        a.click();
        URL.revokeObjectURL(url);
    }
}

/** Retains `AdminUsageMembersComponent` against bundler tree-shaking. */
export function LoadAdminUsageMembersResource(): void {
    void AdminUsageMembersComponent;
}
