import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { ResourceData, UserInfoEngine } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { Subscription } from 'rxjs';
import {
    AdminUsageAnalyticsService,
    AdminUsageSnapshot,
    TopContentSummary,
    UsageWindowDays,
} from '../services/admin-usage-analytics.service';

interface UsageContentPreferences {
    ShowDashboards: boolean;
    ShowCollections: boolean;
    ShowEntities: boolean;
    ShowRecent: boolean;
    TopSplitPct: number;
    BottomSplitPct: number;
}

const USAGE_CONTENT_PREFS_KEY = 'mj.admin.analytics.content.v1';

/**
 * Admin -> Analytics & Audit -> Content & Data.
 * Resizable, toggleable panels displaying Top Dashboards Accessed, Top Collections Accessed,
 * Entity Activity Hotspots, and Recent Content Access from `MJ: User Record Logs`.
 */
@RegisterClass(BaseResourceComponent, 'AdminUsageContentResource')
@Component({
    standalone: false,
    selector: 'mj-admin-usage-content',
    templateUrl: './admin-usage-content.component.html',
    styleUrls: ['./admin-usage-members.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminUsageContentComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    public WindowDays: UsageWindowDays = 30;
    public ShowDashboards = true;
    public ShowCollections = true;
    public ShowEntities = true;
    public ShowRecent = true;
    public TopSplitPct = 50;
    public BottomSplitPct = 50;
    public IsLoading = false;
    public ErrorMessage: string | null = null;
    public Snapshot: AdminUsageSnapshot | null = null;

    private readonly analytics = inject(AdminUsageAnalyticsService);
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly subs = new Subscription();
    private isDestroyed = false;

    public get MaxDashboardOpens(): number {
        const list = this.Snapshot?.TopDashboards ?? [];
        return Math.max(1, ...list.map((d) => d.TotalOpens));
    }

    public get MaxCollectionOpens(): number {
        const list = this.Snapshot?.TopCollections ?? [];
        return Math.max(1, ...list.map((c) => c.TotalOpens));
    }

    public get CombinedRecentContent(): TopContentSummary[] {
        const all = [
            ...(this.Snapshot?.TopDashboards ?? []),
            ...(this.Snapshot?.TopCollections ?? []),
        ];
        return all
            .sort((a, b) => (b.LatestAt?.getTime() ?? 0) - (a.LatestAt?.getTime() ?? 0))
            .slice(0, 8);
    }

    public BarWidthPct(opens: number, max: number): number {
        return Math.max(8, Math.round((opens / Math.max(1, max)) * 100));
    }

    public override async GetResourceDisplayName(_data?: ResourceData): Promise<string> {
        return 'Content & Data';
    }

    public override async GetResourceIconClass(_data?: ResourceData): Promise<string> {
        return 'fa-solid fa-layer-group';
    }

    public override ngOnInit(): void {
        super.ngOnInit();
        this.loadPreferences();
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

    public TogglePanel(panel: 'dashboards' | 'collections' | 'entities' | 'recent'): void {
        const next = {
            dashboards: panel === 'dashboards' ? !this.ShowDashboards : this.ShowDashboards,
            collections: panel === 'collections' ? !this.ShowCollections : this.ShowCollections,
            entities: panel === 'entities' ? !this.ShowEntities : this.ShowEntities,
            recent: panel === 'recent' ? !this.ShowRecent : this.ShowRecent,
        };
        if (!next.dashboards && !next.collections && !next.entities && !next.recent) {
            return; // Keep at least one panel visible
        }
        this.ShowDashboards = next.dashboards;
        this.ShowCollections = next.collections;
        this.ShowEntities = next.entities;
        this.ShowRecent = next.recent;
        this.persistPreferences();
        this.cdr.markForCheck();
    }

    public OnTopSplitResizeEnd(pct: number): void {
        if (Number.isFinite(pct)) {
            this.TopSplitPct = Math.min(75, Math.max(25, Math.round(pct)));
            this.persistPreferences();
        }
    }

    public OnBottomSplitResizeEnd(pct: number): void {
        if (Number.isFinite(pct)) {
            this.BottomSplitPct = Math.min(75, Math.max(25, Math.round(pct)));
            this.persistPreferences();
        }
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

    public FormatDate(d: Date | null): string {
        if (!d) return '—';
        return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    }

    private loadPreferences(): void {
        try {
            const raw = UserInfoEngine?.Instance?.GetSetting(USAGE_CONTENT_PREFS_KEY);
            if (!raw) return;
            const p = JSON.parse(raw) as Partial<UsageContentPreferences> | null;
            if (!p || typeof p !== 'object') return;
            if (typeof p.ShowDashboards === 'boolean') this.ShowDashboards = p.ShowDashboards;
            if (typeof p.ShowCollections === 'boolean') this.ShowCollections = p.ShowCollections;
            if (typeof p.ShowEntities === 'boolean') this.ShowEntities = p.ShowEntities;
            if (typeof p.ShowRecent === 'boolean') this.ShowRecent = p.ShowRecent;
            if (typeof p.TopSplitPct === 'number' && Number.isFinite(p.TopSplitPct)) {
                this.TopSplitPct = Math.min(75, Math.max(25, Math.round(p.TopSplitPct)));
            }
            if (typeof p.BottomSplitPct === 'number' && Number.isFinite(p.BottomSplitPct)) {
                this.BottomSplitPct = Math.min(75, Math.max(25, Math.round(p.BottomSplitPct)));
            }
            if (!this.ShowDashboards && !this.ShowCollections && !this.ShowEntities && !this.ShowRecent) {
                this.ShowDashboards = true;
            }
        } catch {
            // Fall back cleanly to defaults
        }
    }

    private persistPreferences(): void {
        try {
            const prefs: UsageContentPreferences = {
                ShowDashboards: this.ShowDashboards,
                ShowCollections: this.ShowCollections,
                ShowEntities: this.ShowEntities,
                ShowRecent: this.ShowRecent,
                TopSplitPct: this.TopSplitPct,
                BottomSplitPct: this.BottomSplitPct,
            };
            UserInfoEngine?.Instance?.SetSettingDebounced(USAGE_CONTENT_PREFS_KEY, JSON.stringify(prefs));
        } catch {
            // Graceful no-op in tests
        }
    }
}

/** Retains `AdminUsageContentComponent` against bundler tree-shaking. */
export function LoadAdminUsageContentResource(): void {
    void AdminUsageContentComponent;
}
