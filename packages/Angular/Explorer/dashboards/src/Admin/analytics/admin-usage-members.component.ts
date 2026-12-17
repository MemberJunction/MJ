import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { ResourceData, UserInfoEngine } from '@memberjunction/core-entities';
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
export type UserUsageSortColumn = 'name' | 'role' | 'lastLogin' | 'sessions' | 'dashboards' | 'collections' | 'conversations' | 'spend';

interface UsageUsersPreferences {
    FilterMode: MemberFilterMode;
    SortColumn: UserUsageSortColumn;
    SortDirection: 'asc' | 'desc';
    ShowMatrix: boolean;
    ShowDirectory: boolean;
    ShowSystemAccounts?: boolean;
}

const USAGE_USERS_PREFS_KEY = 'mj.admin.analytics.users.v1';

/**
 * Admin -> Analytics & Audit -> Users.
 * Displays the 30-day user activity matrix, searchable/sortable user directory,
 * and inline expandable user detail cards showing accessed dashboards & collections.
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
    public SortColumn: UserUsageSortColumn = 'sessions';
    public SortDirection: 'asc' | 'desc' = 'desc';
    public ShowMatrix = true;
    public ShowDirectory = true;
    public ShowSystemAccounts = false;
    public IsLoading = false;
    public ErrorMessage: string | null = null;
    public Snapshot: AdminUsageSnapshot | null = null;
    public SelectedMember: AdminMemberSummary | null = null;

    private readonly analytics = inject(AdminUsageAnalyticsService);
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly subs = new Subscription();
    private pendingSelectedUserId: string | null = null;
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
        const filtered = list.filter((m) => {
            if (!this.ShowSystemAccounts && m.IsSystemAccount) return false;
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
        const dir = this.SortDirection === 'asc' ? 1 : -1;
        return [...filtered].sort((a, b) => {
            switch (this.SortColumn) {
                case 'name': return a.Name.localeCompare(b.Name) * dir;
                case 'role': return a.Role.localeCompare(b.Role) * dir;
                case 'lastLogin': return ((a.LastLoginAt?.getTime() ?? 0) - (b.LastLoginAt?.getTime() ?? 0)) * dir;
                case 'dashboards': return (a.DashboardsAccessed - b.DashboardsAccessed) * dir;
                case 'collections': return (a.CollectionsAccessed - b.CollectionsAccessed) * dir;
                case 'conversations': return (a.Conversations - b.Conversations) * dir;
                case 'spend': return (a.AISpend - b.AISpend) * dir;
                case 'sessions':
                default: return (a.Sessions - b.Sessions) * dir;
            }
        });
    }

    public override async GetResourceDisplayName(_data?: ResourceData): Promise<string> {
        return 'Users';
    }

    public override async GetResourceIconClass(_data?: ResourceData): Promise<string> {
        return 'fa-solid fa-users';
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
        this.subs.add(
            this.analytics.ExportRequested$.subscribe(() => {
                this.exportCsv();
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
            if (this.isDestroyed) return;
            this.Snapshot = snap;
            const targetId = this.pendingSelectedUserId ?? this.SelectedMember?.UserID ?? null;
            this.pendingSelectedUserId = null;
            this.SelectedMember = targetId ? snap.Members.find((m) => m.UserID === targetId) ?? null : null;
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
        this.persistPreferences();
        this.UpdateQueryParams({ filter: mode === 'all' ? null : mode });
        this.cdr.markForCheck();
    }

    public ToggleSort(col: UserUsageSortColumn): void {
        if (this.SortColumn === col) {
            this.SortDirection = this.SortDirection === 'asc' ? 'desc' : 'asc';
        } else {
            this.SortColumn = col;
            this.SortDirection = col === 'name' || col === 'role' ? 'asc' : 'desc';
        }
        this.persistPreferences();
        this.UpdateQueryParams({ sort: `${this.SortColumn}:${this.SortDirection}` });
        this.cdr.markForCheck();
    }

    public ToggleMatrix(): void {
        this.ShowMatrix = !this.ShowMatrix;
        if (!this.ShowMatrix && !this.ShowDirectory) {
            this.ShowDirectory = true;
        }
        this.persistPreferences();
        this.cdr.markForCheck();
    }

    public ToggleDirectory(): void {
        this.ShowDirectory = !this.ShowDirectory;
        if (!this.ShowDirectory && !this.ShowMatrix) {
            this.ShowMatrix = true;
        }
        this.persistPreferences();
        this.cdr.markForCheck();
    }

    public ToggleSystemAccounts(): void {
        this.ShowSystemAccounts = !this.ShowSystemAccounts;
        this.persistPreferences();
        this.cdr.markForCheck();
    }

    public SelectMember(member: AdminMemberSummary): void {
        this.SelectedMember = this.SelectedMember?.UserID === member.UserID ? null : member;
        this.UpdateQueryParams({ user: this.SelectedMember?.UserID ?? null });
        this.cdr.markForCheck();
    }

    public ActiveDaysCount(m: AdminMemberSummary): number {
        return m.Activity30d.filter((v) => v > 0).length;
    }

    public FormatDate(d: Date | null): string {
        if (!d) return 'Never';
        return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    }

    private applyQueryParams(params: Record<string, string>): void {
        const filter = params['filter'];
        if (filter === 'all' || filter === 'active' || filter === 'dormant' || filter === 'ai') {
            this.FilterMode = filter;
        }
        const sort = params['sort'];
        if (sort) {
            const [col, dir] = sort.split(':');
            const validCols: UserUsageSortColumn[] = ['name', 'role', 'lastLogin', 'sessions', 'dashboards', 'collections', 'conversations', 'spend'];
            if (validCols.includes(col as UserUsageSortColumn)) {
                this.SortColumn = col as UserUsageSortColumn;
                this.SortDirection = dir === 'asc' ? 'asc' : 'desc';
            }
        }
        const userId = params['user'];
        if (userId) {
            if (this.Snapshot) {
                this.SelectedMember = this.Snapshot.Members.find((m) => m.UserID === userId) ?? null;
            } else {
                this.pendingSelectedUserId = userId;
            }
        } else if ('user' in params) {
            this.SelectedMember = null;
        }
    }

    private loadPreferences(): void {
        try {
            const raw = UserInfoEngine?.Instance?.GetSetting(USAGE_USERS_PREFS_KEY);
            if (!raw) return;
            const p = JSON.parse(raw) as Partial<UsageUsersPreferences> | null;
            if (!p || typeof p !== 'object') return;
            if (p.FilterMode === 'all' || p.FilterMode === 'active' || p.FilterMode === 'dormant' || p.FilterMode === 'ai') {
                this.FilterMode = p.FilterMode;
            }
            if (typeof p.SortColumn === 'string') {
                this.SortColumn = p.SortColumn as UserUsageSortColumn;
            }
            if (p.SortDirection === 'asc' || p.SortDirection === 'desc') {
                this.SortDirection = p.SortDirection;
            }
            if (typeof p.ShowMatrix === 'boolean') this.ShowMatrix = p.ShowMatrix;
            if (typeof p.ShowDirectory === 'boolean') this.ShowDirectory = p.ShowDirectory;
            if (typeof p.ShowSystemAccounts === 'boolean') this.ShowSystemAccounts = p.ShowSystemAccounts;
            if (!this.ShowMatrix && !this.ShowDirectory) this.ShowDirectory = true;
        } catch {
            // Fall back to defaults on corrupt stored setting
        }
    }

    private persistPreferences(): void {
        try {
            const prefs: UsageUsersPreferences = {
                FilterMode: this.FilterMode,
                SortColumn: this.SortColumn,
                SortDirection: this.SortDirection,
                ShowMatrix: this.ShowMatrix,
                ShowDirectory: this.ShowDirectory,
                ShowSystemAccounts: this.ShowSystemAccounts,
            };
            UserInfoEngine?.Instance?.SetSettingDebounced(USAGE_USERS_PREFS_KEY, JSON.stringify(prefs));
        } catch {
            // Graceful no-op in isolated test environments
        }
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
        a.download = `mj-user-analytics-${this.WindowDays}d.csv`;
        a.click();
        URL.revokeObjectURL(url);
    }
}

/** Retains `AdminUsageMembersComponent` against bundler tree-shaking. */
export function LoadAdminUsageMembersResource(): void {
    void AdminUsageMembersComponent;
}
