import { CommonModule } from '@angular/common';
import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    OnDestroy,
    Output,
    inject,
} from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { UserHasNavItemAuthorization } from '@memberjunction/ng-base-application';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import {
    BaseDashboardPart,
    BuildWidgetDiscoveryFromCompiledClass,
    WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import { NavigationService } from '@memberjunction/ng-shared';
import { Subscription } from 'rxjs';
import { ADMIN_APPLICATION_ID } from '../admin-constants';
import {
    AdminMemberSummary,
    AdminUsageAnalyticsService,
    UsageWindowDays,
} from '../services/admin-usage-analytics.service';

export const ADMIN_TOP_MEMBERS_WIDGET_CLASS = 'AdminTopMembersWidget';
/** Default compact row count for dashboard card height (configurable via widget maxRows). */
const DEFAULT_MAX_ROWS = 5;

/**
 * Compiled Angular `BaseDashboardPart` widget listing the most active members
 * with last login, dashboards/collections accessed, and AI spend.
 * Reusable on Admin Overview, Home, and any custom dashboard.
 */
@RegisterClass(BaseDashboardPart, 'AdminTopMembersWidget')
@Component({
    standalone: true,
    selector: 'mj-admin-top-members-widget',
    templateUrl: './admin-top-members-widget.component.html',
    styleUrls: ['./admin-top-members-widget.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [CommonModule],
})
export class AdminTopMembersWidgetComponent extends BaseDashboardPart implements OnDestroy {
    public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
        ADMIN_TOP_MEMBERS_WIDGET_CLASS,
        {
            Title: 'Most Active Users',
            Description: 'Top active users with last login, dashboards & collections accessed, conversations, and AI spend.',
            Icon: 'fa-solid fa-user-clock',
            SupportedSurfaces: ['home', 'dashboard'],
            DefaultSizeClass: 'md',
            DefaultColSpan: 6,
            DefaultRowSpan: 2,
            Properties: [
                { name: 'windowDays', type: 'number', required: false, defaultValue: 30, description: 'Lookback window in days.' },
                { name: 'maxRows', type: 'number', required: false, defaultValue: DEFAULT_MAX_ROWS, description: 'Maximum users to display.' },
            ],
            SettingsSchema: {
                type: 'object',
                title: 'Most Active Users Settings',
                properties: {
                    windowDays: { type: 'integer', title: 'Lookback Window (days)', enum: [7, 30, 90], default: 30 },
                    maxRows: { type: 'integer', title: 'Maximum Rows', default: DEFAULT_MAX_ROWS, minimum: 3, maximum: 15 },
                },
                additionalProperties: false,
            },
        },
    );

    @Input() WidgetHostProps: WidgetHostProps | null = null;
    @Input() UserStateScope: string | null = null;
    @Input() WindowDays: UsageWindowDays = 30;
    @Input() MaxRows = DEFAULT_MAX_ROWS;
    @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

    public Members: AdminMemberSummary[] = [];
    public TotalMembers = 0;

    private readonly analytics = inject(AdminUsageAnalyticsService);
    private readonly navigationService = inject(NavigationService, { optional: true });
    private readonly subs = new Subscription();

    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }

    public get IsAuthorized(): boolean {
        return (
            UserHasNavItemAuthorization('Admin: Overview', this.ProviderToUse) ||
            UserHasNavItemAuthorization('Admin: Analytics: Usage', this.ProviderToUse)
        );
    }

    public get EffectiveWindowDays(): UsageWindowDays {
        const val = this.WidgetHostProps?.userSettings?.['windowDays'];
        return val === 7 || val === 30 || val === 90 ? val : this.WindowDays;
    }

    public get EffectiveMaxRows(): number {
        const val = this.WidgetHostProps?.userSettings?.['maxRows'];
        return typeof val === 'number' && Number.isInteger(val) && val >= 1 ? val : this.MaxRows;
    }

    protected override initialize(): void {
        if (!this.IsAuthorized) {
            this.IsLoading = false;
            this.Members = [];
            this.TotalMembers = 0;
            this.ErrorMessage = 'You do not have permission to view this widget.';
            this.cdr.markForCheck();
            return;
        }
        this.WindowDays = this.analytics.WindowDays$.value;
        this.subs.add(
            this.analytics.WindowDays$.subscribe((days) => {
                if (this.WindowDays !== days) {
                    this.WindowDays = days;
                    void this.loadContent();
                }
            }),
        );
        queueMicrotask(() => {
            void this.loadContent();
        });
    }

    public override ngOnDestroy(): void {
        this.subs.unsubscribe();
        super.ngOnDestroy();
    }

    public async loadContent(): Promise<void> {
        if (!this.IsAuthorized) {
            this.IsLoading = false;
            this.Members = [];
            this.TotalMembers = 0;
            this.ErrorMessage = 'You do not have permission to view this widget.';
            this.cdr.markForCheck();
            return;
        }
        this.IsLoading = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();
        try {
            const snap = await this.analytics.LoadSnapshot(this.EffectiveWindowDays, this.ProviderToUse);
            this.TotalMembers = snap.TotalMembers;
            this.Members = snap.Members.slice(0, this.EffectiveMaxRows);
        } catch (err) {
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    public OpenAllMembers(userId?: string): void {
        const params: Record<string, string> = { section: 'users' };
        if (userId) {
            params['user'] = userId;
        }
        void this.navigationService?.SwitchToApp(ADMIN_APPLICATION_ID, 'Analytics & Audit', params);
    }

    public FormatLastLogin(d: Date | null): string {
        if (!d) return 'Never';
        return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    }
}

/** Retains `AdminTopMembersWidgetComponent` against bundler tree-shaking. */
export function LoadAdminTopMembersWidget(): void {
    void AdminTopMembersWidgetComponent;
}
