import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { Subscription } from 'rxjs';
import {
    AdminUsageAnalyticsService,
    AdminUsageSnapshot,
    TopContentSummary,
    UsageWindowDays,
} from '../services/admin-usage-analytics.service';

/**
 * Admin -> Analytics & Audit -> Content & Data.
 * 2x2 grid displaying Top Dashboards Accessed, Top Collections Accessed,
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

    public FormatDate(d: Date | null): string {
        if (!d) return '—';
        return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    }
}

/** Retains `AdminUsageContentComponent` against bundler tree-shaking. */
export function LoadAdminUsageContentResource(): void {
    void AdminUsageContentComponent;
}
