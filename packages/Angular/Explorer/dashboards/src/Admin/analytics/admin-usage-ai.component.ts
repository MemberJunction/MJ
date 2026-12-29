import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { Subscription } from 'rxjs';
import { AI_APPLICATION_ID } from '../admin-constants';
import {
    AdminMemberSummary,
    AdminUsageAnalyticsService,
    AdminUsageSnapshot,
    UsageWindowDays,
} from '../services/admin-usage-analytics.service';

/**
 * Admin -> Analytics & Audit -> AI Spend.
 * Attributes conversations created and AI spend per member, and provides direct
 * links to `AI -> Feedback` and `AI -> Analytics` without duplicating those views.
 */
@RegisterClass(BaseResourceComponent, 'AdminUsageAIResource')
@Component({
    standalone: false,
    selector: 'mj-admin-usage-ai',
    templateUrl: './admin-usage-ai.component.html',
    styleUrls: ['./admin-usage-members.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminUsageAIComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    public WindowDays: UsageWindowDays = 30;
    public IsLoading = false;
    public ErrorMessage: string | null = null;
    public Snapshot: AdminUsageSnapshot | null = null;

    private readonly analytics = inject(AdminUsageAnalyticsService);
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly subs = new Subscription();
    private isDestroyed = false;

    public get MembersBySpend(): AdminMemberSummary[] {
        const list = this.Snapshot?.Members ?? [];
        return [...list]
            .filter((m) => m.AISpend > 0 || m.Conversations > 0)
            .sort((a, b) => b.AISpend - a.AISpend || b.Conversations - a.Conversations);
    }

    public AvgPerConversation(m: AdminMemberSummary): string {
        if (m.Conversations <= 0) return '$0.00';
        return `$${(m.AISpend / m.Conversations).toFixed(2)}`;
    }

    public override async GetResourceDisplayName(_data?: ResourceData): Promise<string> {
        return 'AI Spend';
    }

    public override async GetResourceIconClass(_data?: ResourceData): Promise<string> {
        return 'fa-solid fa-microchip';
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

    public OpenAIFeedback(): void {
        void this.navigationService.SwitchToApp(AI_APPLICATION_ID, 'Feedback');
    }

    public OpenAIAnalytics(): void {
        void this.navigationService.SwitchToApp(AI_APPLICATION_ID, 'Analytics');
    }
}

/** Retains `AdminUsageAIComponent` against bundler tree-shaking. */
export function LoadAdminUsageAIResource(): void {
    void AdminUsageAIComponent;
}
