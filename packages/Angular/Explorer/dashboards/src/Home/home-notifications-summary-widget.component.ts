import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    Output,
    inject,
} from '@angular/core';
import { CompositeKey, RunView } from '@memberjunction/core';
import { MJUserNotificationEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import {
    BaseDashboardPart,
    BuildWidgetDiscoveryFromCompiledClass,
    WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { NavigationService } from '@memberjunction/ng-shared';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { HOME_NOTIFICATIONS_SUMMARY_WIDGET_CLASS, StripMarkdownPreview } from './home-layered-layout';

/** Default maximum number of notifications displayed in the Home summary banner. */
const DEFAULT_MAX_NOTIFICATIONS = 5; // Keeps the 12-col summary card compact and scannable

/** Projected row returned by `RunView` on `MJ: User Notifications` (`ResultType: 'simple'`). */
interface NotificationSummaryRow {
    ID: string;
    Title?: string | null;
    Message?: string | null;
    Unread?: boolean | null;
    ResourceType?: string | null;
    ResourceRecordID?: string | null;
    ResourceConfiguration?: string | null;
    __mj_CreatedAt?: Date | string | null;
}

/** Display model for one notification entry rendered in {@link HomeNotificationsSummaryWidgetComponent}. */
export interface HomeNotificationSummaryItem {
    ID: string;
    Title: string;
    Preview: string;
    Unread: boolean;
    ResourceType: string | null;
    ResourceRecordID: string | null;
    EntityName: string | null;
}

/**
 * Compiled Angular default widget for Core Home displaying unread & recent notification summaries
 * with plain-text Markdown stripping and zero React or BizApps dependencies (P13).
 */
@RegisterClass(BaseDashboardPart, HOME_NOTIFICATIONS_SUMMARY_WIDGET_CLASS)
@Component({
    standalone: false,
    selector: 'mj-home-notifications-summary-widget',
    templateUrl: './home-notifications-summary-widget.component.html',
    styleUrls: ['./home-notifications-summary-widget.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomeNotificationsSummaryWidgetComponent extends BaseDashboardPart {
    public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
        HOME_NOTIFICATIONS_SUMMARY_WIDGET_CLASS,
        {
            Title: 'Notifications & Activity',
            Description: 'Summary of unread notifications and recent workspace updates.',
            Icon: 'fa-solid fa-bell',
            SupportedSurfaces: ['home', 'dashboard'],
            DefaultSizeClass: 'wide',
            DefaultColSpan: 12, // Full-width summary strip at the bottom of Core Home
            DefaultRowSpan: 1, // Compact single-row height
            Properties: [
                {
                    name: 'maxItems',
                    type: 'number',
                    required: false,
                    defaultValue: DEFAULT_MAX_NOTIFICATIONS,
                    description: 'Maximum number of notifications shown.',
                },
                {
                    name: 'unreadOnly',
                    type: 'boolean',
                    required: false,
                    defaultValue: false,
                    description: 'When true, filters list to unread notifications only.',
                },
            ],
            SettingsSchema: {
                type: 'object',
                title: 'Notifications Summary Settings',
                properties: {
                    unreadOnly: {
                        type: 'boolean',
                        title: 'Show unread only',
                        default: false,
                    },
                },
                additionalProperties: false,
            },
        },
    );

    @Input() WidgetHostProps: WidgetHostProps | null = null;
    @Input() UserStateScope: string | null = null;
    @Input() MaxItems: number = DEFAULT_MAX_NOTIFICATIONS;
    @Input() UnreadOnly = false;
    @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

    public Notifications: HomeNotificationSummaryItem[] = [];
    public TotalCount = 0;
    public UnreadCount = 0;

    private allItems: HomeNotificationSummaryItem[] = [];
    private readonly destroy$ = new Subject<void>();
    private readonly navigationService = inject(NavigationService, { optional: true });

    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }

    public get EffectiveUnreadOnly(): boolean {
        const setting = this.WidgetHostProps?.userSettings?.['unreadOnly'];
        if (typeof setting === 'boolean') return setting;
        return this.UnreadOnly;
    }

    protected override initialize(): void {
        if (MJNotificationService.Notifications$) {
            MJNotificationService.Notifications$
                .pipe(takeUntil(this.destroy$))
                .subscribe((rows) => {
                    this.applyEntityNotifications(rows);
                });
        }
        queueMicrotask(() => {
            void this.loadContent();
        });
    }

    protected override cleanup(): void {
        this.destroy$.next();
        this.destroy$.complete();
    }

    public async loadContent(): Promise<void> {
        this.ErrorMessage = null;
        if (this.allItems.length > 0) {
            this.rebuildVisible();
            return;
        }
        await this.loadFromRunView();
    }

    public SetUnreadOnly(unreadOnly: boolean): void {
        this.UnreadOnly = unreadOnly;
        const nextSettings: JsonObject = {
            ...(this.WidgetHostProps?.userSettings ?? {}),
            unreadOnly,
        };
        if (this.WidgetHostProps) {
            this.WidgetHostProps = {
                ...this.WidgetHostProps,
                userSettings: nextSettings,
            };
        }
        this.UserSettingsChanged.emit(nextSettings);
        this.WidgetHostProps?.onSaveUserSettings(nextSettings);
        this.rebuildVisible();
    }

    public OnNotificationClick(item: HomeNotificationSummaryItem): void {
        if (item.ResourceType === 'Dashboards' && item.ResourceRecordID) {
            if (this.NavigationRequested.observers.length > 0) {
                this.RequestOpenDashboard(item.ResourceRecordID);
                return;
            }
            this.navigationService?.OpenDashboard(item.ResourceRecordID, item.Title);
            return;
        }
        if (item.EntityName && item.ResourceRecordID) {
            if (this.NavigationRequested.observers.length > 0) {
                this.RequestOpenEntityRecord(item.EntityName, item.ResourceRecordID, 'view');
                return;
            }
            if (this.WidgetHostProps?.onOpenRecord) {
                const entityInfo = this.ProviderToUse.EntityByName(item.EntityName);
                const key = CompositeKey.FromURLSegment(entityInfo, item.ResourceRecordID);
                void this.WidgetHostProps.onOpenRecord({
                    entityName: item.EntityName,
                    primaryKey: key.KeyValuePairs.map(kv => ({ fieldName: kv.FieldName, value: String(kv.Value) })),
                    openMode: 'default',
                });
                return;
            }
            if (this.navigationService) {
                const entityInfo = this.ProviderToUse.EntityByName(item.EntityName);
                const key = CompositeKey.FromURLSegment(entityInfo, item.ResourceRecordID);
                if (key.KeyValuePairs.length > 0) {
                    this.navigationService.OpenEntityRecord(item.EntityName, key);
                }
            }
        }
    }

    private applyEntityNotifications(rows: readonly MJUserNotificationEntity[]): void {
        this.allItems = rows.map(row => toSummaryItem({
            ID: row.ID,
            Title: row.Title,
            Message: row.Message,
            Unread: row.Unread,
            ResourceType: row.ResourceType,
            ResourceRecordID: row.ResourceRecordID,
            ResourceConfiguration: row.ResourceConfiguration,
            __mj_CreatedAt: row.__mj_CreatedAt,
        }));
        this.rebuildVisible();
    }

    private async loadFromRunView(): Promise<void> {
        const provider = this.ProviderToUse;
        const userId = provider?.CurrentUser?.ID;
        if (!provider || typeof provider.EntityByName !== 'function' || !userId) {
            this.rebuildVisible();
            return;
        }
        if (!provider.EntityByName('MJ: User Notifications')) {
            this.rebuildVisible();
            return;
        }

        try {
            const rv = RunView.FromMetadataProvider(provider);
            const result = await rv.RunView<NotificationSummaryRow>({
                EntityName: 'MJ: User Notifications',
                ExtraFilter: `UserID = '${EscapeSQLString(userId)}'`,
                Fields: ['ID', 'Title', 'Message', 'Unread', 'ResourceType', 'ResourceRecordID', 'ResourceConfiguration', '__mj_CreatedAt'],
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: this.effectiveMaxItems() * 2,
                ResultType: 'simple',
            });
            if (result.Success) {
                this.allItems = result.Results.map(toSummaryItem);
            }
        } catch {
            // Non-fatal in stripped environments
        }
        this.rebuildVisible();
    }

    private rebuildVisible(): void {
        this.TotalCount = this.allItems.length;
        this.UnreadCount = this.allItems.filter(n => n.Unread).length;
        const filtered = this.EffectiveUnreadOnly
            ? this.allItems.filter(n => n.Unread)
            : this.allItems;
        this.Notifications = filtered.slice(0, this.effectiveMaxItems());
        this.cdr.markForCheck();
    }

    private effectiveMaxItems(): number {
        const raw = this.Panel?.config?.['props'];
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            const val = (raw as Record<string, JsonObject | string | number | boolean | null>)['maxItems'];
            if (typeof val === 'number' && Number.isInteger(val) && val >= 1) {
                return val;
            }
        }
        return this.MaxItems;
    }
}

function toSummaryItem(row: NotificationSummaryRow): HomeNotificationSummaryItem {
    const entityName = extractEntityName(row.ResourceConfiguration);
    return {
        ID: row.ID,
        Title: StripMarkdownPreview(row.Title) || 'Notification',
        Preview: StripMarkdownPreview(row.Message),
        Unread: Boolean(row.Unread),
        ResourceType: row.ResourceType ?? null,
        ResourceRecordID: row.ResourceRecordID ?? null,
        EntityName: entityName,
    };
}

function extractEntityName(rawConfig: string | null | undefined): string | null {
    if (!rawConfig) return null;
    try {
        const parsed: Record<string, string | number | boolean | null> = JSON.parse(rawConfig);
        const entity = parsed['Entity'] ?? parsed['entityName'] ?? parsed['entity'];
        return typeof entity === 'string' && entity.trim() ? entity.trim() : null;
    } catch {
        return null;
    }
}

/**
 * Tree-shaking retention helper so `@RegisterClass(BaseDashboardPart, 'HomeNotificationsSummaryWidget')`
 * stays active in production ESBuild bundles.
 */
export function LoadHomeNotificationsSummaryWidget(): void {
    // Referenced by CoreDashboardsModule and HomeDashboardComponent
}
