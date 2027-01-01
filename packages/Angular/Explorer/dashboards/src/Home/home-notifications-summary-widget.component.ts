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
import { MJUserNotificationEntity, MJUserRoutineEntity } from '@memberjunction/core-entities';
import {
    EscapeSQLString,
    MJEventType,
    MJGlobal,
    NormalizeUUID,
    RegisterClass,
    SafeJSONParse,
    UUIDsEqual,
} from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import { INBOX_APPLICATION_ID } from '@memberjunction/notifications-core';
import { ApplicationManager, NavItem } from '@memberjunction/ng-base-application';
import {
    BaseDashboardPart,
    BuildWidgetDiscoveryFromCompiledClass,
    WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { EventCodes, NavigationService, SYSTEM_APP_ID, SharedService } from '@memberjunction/ng-shared';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { HOME_NOTIFICATIONS_SUMMARY_WIDGET_CLASS, StripMarkdownPreview } from './home-layered-layout';

/** Default maximum number of notifications displayed in the Home summary banner. */
const DEFAULT_MAX_NOTIFICATIONS = 5; // Keeps the 12-col summary card compact and scannable

/** Maximum characters shown in the single-line collapsed row preview. */
const COLLAPSED_PREVIEW_MAX_CHARS = 180;

/** Projected row returned by `RunView` on `MJ: User Notifications` (`ResultType: 'simple'`). */
interface NotificationSummaryRow {
    ID: string;
    Title?: string | null;
    Message?: string | null;
    Unread?: boolean | null;
    ResourceTypeID?: string | null;
    ResourceType?: string | null;
    ResourceRecordID?: string | null;
    ResourceConfiguration?: string | null;
    NotificationType?: string | null;
    __mj_CreatedAt?: Date | string | null;
}

/** Strongly-typed JSON shape supported inside `MJUserNotification.ResourceConfiguration`. */
interface ParsedNotificationConfig {
    type?: string;
    Entity?: string;
    entityName?: string;
    entity?: string;
    RecordID?: string;
    recordId?: string;
    DashboardID?: string;
    dashboardId?: string;
    ViewID?: string;
    viewId?: string;
    QueryID?: string;
    queryId?: string;
    AppName?: string;
    appName?: string;
    NavItemName?: string;
    navItemName?: string;
    ResourceName?: string;
    resourceName?: string;
    URL?: string;
    url?: string;
    requestId?: string;
    conversationId?: string;
    messageId?: string;
    artifactId?: string;
    versionNumber?: string;
    taskId?: string;
    routineId?: string;
    runId?: string;
    room?: string;
    offerId?: string;
    meetingId?: string;
}

/** Display model for one notification entry rendered in {@link HomeNotificationsSummaryWidgetComponent}. */
export interface HomeNotificationSummaryItem {
    ID: string;
    Title: string;
    Preview: string;
    FullMessage: string;
    Unread: boolean;
    ResourceType: string | null;
    ResourceTypeID: string | null;
    ResourceRecordID: string | null;
    ResourceConfiguration: string | null;
    NotificationType: string | null;
    EntityName: string | null;
    CreatedAt: Date | string | null;
    RelativeTime: string;
    FormattedTimestamp: string;
    HasNavigationTarget: boolean;
}

/**
 * Compiled Angular widget for Core Home and dashboards displaying unread & recent notification
 * summaries with plain-text Markdown stripping, read-state persistence, Explorer-consistent target
 * routing, and an inline detail fallback for informational notifications. Available in the Part
 * Gallery (not placed in the default out-of-the-box Home layout).
 */
@RegisterClass(BaseDashboardPart, 'HomeNotificationsSummaryWidget')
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
            DefaultColSpan: 12, // Full-width summary strip when added to Home or a dashboard
            DefaultRowSpan: 1, // Compact single-row height
            SelfHeaded: true,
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
    public ExpandedNotificationId: string | null = null;

    private allItems: HomeNotificationSummaryItem[] = [];
    private readonly entityById = new Map<string, MJUserNotificationEntity>();
    private hasLiveStreamEntities = false;
    private readonly destroy$ = new Subject<void>();
    private readonly navigationService = inject(NavigationService, { optional: true });
    private readonly sharedService = inject(SharedService, { optional: true });
    private readonly appManager = inject(ApplicationManager, { optional: true });

    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }

    public get EffectiveUnreadOnly(): boolean {
        const setting = this.WidgetHostProps?.userSettings?.['unreadOnly'];
        if (typeof setting === 'boolean') return setting;
        const raw = this.Panel?.config?.['props'];
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            const propVal = (raw as Record<string, JsonObject | string | number | boolean | null>)['unreadOnly'];
            if (typeof propVal === 'boolean') return propVal;
        }
        return this.UnreadOnly;
    }

    public get CanOpenAllNotifications(): boolean {
        return Boolean(this.navigationService && typeof this.navigationService.OpenNavItem === 'function');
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
        this.ExpandedNotificationId = null;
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

    public IsExpanded(item: HomeNotificationSummaryItem): boolean {
        return this.ExpandedNotificationId !== null && UUIDsEqual(this.ExpandedNotificationId, item.ID);
    }

    public OnNotificationClick(item: HomeNotificationSummaryItem): void {
        const navigated = this.tryNavigateToTarget(item);
        if (navigated) {
            this.ExpandedNotificationId = null;
        } else {
            // Informational notification (or target could not be navigated): toggle inline detail card
            // so clicking any notification is never a silent no-op.
            this.ExpandedNotificationId = this.IsExpanded(item) ? null : item.ID;
        }

        if (item.Unread) {
            void this.SetNotificationReadStatus(item, true);
        } else {
            this.rebuildVisible();
        }
    }

    public OnToggleReadStatus(item: HomeNotificationSummaryItem, event?: Event): void {
        event?.stopPropagation();
        void this.SetNotificationReadStatus(item, item.Unread);
    }

    public DismissExpanded(event?: Event): void {
        event?.stopPropagation();
        this.ExpandedNotificationId = null;
        this.rebuildVisible();
    }

    public OpenAllNotifications(event?: Event): void {
        event?.stopPropagation();
        if (!this.navigationService) {
            return;
        }
        MJGlobal.Instance.RaiseEvent({
            event: MJEventType.ComponentEvent,
            component: this,
            eventCode: EventCodes.ViewNotifications,
            args: {},
        });
        const inboxAppId =
            this.appManager?.GetAppByPath?.('inbox')?.ID ??
            this.appManager?.GetAppByName?.('Inbox')?.ID ??
            INBOX_APPLICATION_ID;
        this.appManager?.AdoptSessionApplication?.(inboxAppId);
        if (typeof this.navigationService.SwitchToApp === 'function') {
            void this.navigationService.SwitchToApp(inboxAppId, 'Inbox', { view: 'notifications' });
            return;
        }
        if (typeof this.navigationService.OpenNavItem === 'function') {
            const notificationsNavItem: NavItem = {
                Label: 'Notifications',
                Icon: 'fa-solid fa-bell',
                ResourceType: 'Custom',
                DriverClass: 'NotificationsResource',
                Route: 'notifications',
            };
            this.navigationService.OpenNavItem(
                SYSTEM_APP_ID,
                notificationsNavItem,
                this.navigationService.ExplorerAppColor ?? '',
            );
        }
    }

    /**
     * Marks a notification read (`markRead = true`) or unread (`markRead = false`) with immediate
     * optimistic UI updates, shell badge synchronization via {@link MJNotificationService.UpdateNotificationObservables},
     * and database persistence (rolling back on save failure).
     */
    public async SetNotificationReadStatus(item: HomeNotificationSummaryItem, markRead: boolean): Promise<boolean> {
        const targetItem = this.allItems.find(n => UUIDsEqual(n.ID, item.ID)) ?? item;
        const nextUnread = !markRead;
        const previousUnread = targetItem.Unread;
        if (previousUnread === nextUnread) {
            return true;
        }

        // Optimistic local state update
        targetItem.Unread = nextUnread;
        item.Unread = nextUnread;

        const cachedEntity = this.findCachedNotificationEntity(item.ID);
        if (cachedEntity) {
            cachedEntity.Unread = nextUnread;
            cachedEntity.TransactionGroup = null;
            if (this.hasLiveStreamEntities) {
                MJNotificationService.UpdateNotificationObservables();
            }
        }
        this.rebuildVisible();

        if (cachedEntity && typeof cachedEntity.Save === 'function') {
            try {
                const saved = await cachedEntity.Save();
                if (!saved) {
                    cachedEntity.Unread = previousUnread;
                    targetItem.Unread = previousUnread;
                    item.Unread = previousUnread;
                    if (this.hasLiveStreamEntities) {
                        MJNotificationService.UpdateNotificationObservables();
                    }
                    this.rebuildVisible();
                    return false;
                }
                if (this.hasLiveStreamEntities) {
                    MJNotificationService.UpdateNotificationObservables();
                }
                this.rebuildVisible();
                return true;
            } catch {
                cachedEntity.Unread = previousUnread;
                targetItem.Unread = previousUnread;
                item.Unread = previousUnread;
                if (this.hasLiveStreamEntities) {
                    MJNotificationService.UpdateNotificationObservables();
                }
                this.rebuildVisible();
                return false;
            }
        }

        const provider = this.ProviderToUse;
        if (provider && typeof provider.GetEntityObject === 'function') {
            try {
                const entity = await provider.GetEntityObject<MJUserNotificationEntity>(
                    'MJ: User Notifications',
                    provider.CurrentUser,
                );
                if (entity && typeof entity.Load === 'function' && typeof entity.Save === 'function') {
                    const loaded = await entity.Load(item.ID);
                    if (!loaded) {
                        targetItem.Unread = previousUnread;
                        item.Unread = previousUnread;
                        this.rebuildVisible();
                        return false;
                    }
                    entity.Unread = nextUnread;
                    entity.TransactionGroup = null;
                    const saved = await entity.Save();
                    if (!saved) {
                        targetItem.Unread = previousUnread;
                        item.Unread = previousUnread;
                        this.rebuildVisible();
                        return false;
                    }
                    if (this.hasLiveStreamEntities) {
                        MJNotificationService.UpdateNotificationObservables();
                    }
                    return true;
                }
            } catch {
                targetItem.Unread = previousUnread;
                item.Unread = previousUnread;
                this.rebuildVisible();
                return false;
            }
        }

        return true;
    }

    private findCachedNotificationEntity(id: string): MJUserNotificationEntity | null {
        const direct = this.entityById.get(NormalizeUUID(id));
        if (direct) {
            return direct;
        }
        try {
            const fromService = MJNotificationService.UserNotifications;
            if (Array.isArray(fromService)) {
                return fromService.find(n => UUIDsEqual(n.ID, id)) ?? null;
            }
        } catch {
            // Non-fatal in stripped unit-test environments where UserInfoEngine is not initialized
        }
        return null;
    }

    private tryNavigateToTarget(item: HomeNotificationSummaryItem): boolean {
        const config = parseNotificationConfig(item.ResourceConfiguration);
        const configType = config?.type?.trim().toLowerCase() ?? '';

        if (configType === 'agent-request' && readNonEmptyString(config?.requestId)) {
            return this.navigateToAgentRequest(readNonEmptyString(config?.requestId)!);
        }
        if (configType === 'conversation') {
            return this.navigateToConversation(config!);
        }
        if (configType === 'meet-room') {
            return this.navigateToMeetRoom(readNonEmptyString(config?.room));
        }
        if (configType === 'userroutine' && readNonEmptyString(config?.routineId)) {
            return this.navigateToUserRoutine(
                readNonEmptyString(config?.routineId)!,
                readNonEmptyString(config?.conversationId),
            );
        }
        if (configType === 'handoff-offer') {
            return this.navigateToHandoffConsole(readNonEmptyString(config?.offerId));
        }
        if (
            configType === 'meeting' ||
            configType === 'meeting-invitation' ||
            item.NotificationType?.trim() === 'Meeting Invitation'
        ) {
            return this.navigateToMeeting(readNonEmptyString(config?.meetingId));
        }

        const resolvedResourceType = this.resolveResourceTypeName(item);
        const recordId = readNonEmptyString(item.ResourceRecordID)
            ?? readNonEmptyString(config?.RecordID)
            ?? readNonEmptyString(config?.recordId);

        const dashboardId = (resolvedResourceType === 'dashboards' ? readNonEmptyString(item.ResourceRecordID) : null)
            ?? readNonEmptyString(config?.DashboardID)
            ?? readNonEmptyString(config?.dashboardId);
        if (dashboardId) {
            return this.openDashboardTarget(dashboardId, item.Title);
        }

        if (item.EntityName && recordId) {
            return this.openEntityRecordTarget(item.EntityName, recordId);
        }

        const viewId = ((resolvedResourceType === 'user views' || resolvedResourceType === 'mj: user views')
            ? readNonEmptyString(item.ResourceRecordID)
            : null)
            ?? readNonEmptyString(config?.ViewID)
            ?? readNonEmptyString(config?.viewId);
        if (viewId && this.navigationService && typeof this.navigationService.OpenView === 'function') {
            this.navigationService.OpenView(viewId, item.Title);
            return true;
        }

        const queryId = (resolvedResourceType === 'queries' ? readNonEmptyString(item.ResourceRecordID) : null)
            ?? readNonEmptyString(config?.QueryID)
            ?? readNonEmptyString(config?.queryId);
        if (queryId) {
            if (this.NavigationRequested.observers.length > 0) {
                this.RequestOpenQuery(queryId);
                return true;
            }
            if (this.navigationService && typeof this.navigationService.OpenQuery === 'function') {
                this.navigationService.OpenQuery(queryId, item.Title);
                return true;
            }
        }

        const appName = readNonEmptyString(config?.AppName) ?? readNonEmptyString(config?.appName);
        if (appName) {
            const navItemName = readNonEmptyString(config?.NavItemName)
                ?? readNonEmptyString(config?.navItemName)
                ?? readNonEmptyString(config?.ResourceName)
                ?? readNonEmptyString(config?.resourceName);
            return this.navigateToAppOrNavItem(appName, navItemName);
        }

        const rawUrl = readNonEmptyString(config?.URL) ?? readNonEmptyString(config?.url);
        if (rawUrl && isSafeExternalUrl(rawUrl) && typeof window !== 'undefined' && typeof window.open === 'function') {
            window.open(rawUrl, '_blank', 'noopener,noreferrer');
            return true;
        }

        return false;
    }

    private resolveResourceTypeName(item: HomeNotificationSummaryItem): string {
        if (item.ResourceType && item.ResourceType.trim().length > 0) {
            return item.ResourceType.trim().toLowerCase();
        }
        if (item.ResourceTypeID && this.sharedService && typeof this.sharedService.ResourceTypeByID === 'function') {
            const rt = this.sharedService.ResourceTypeByID(item.ResourceTypeID);
            if (rt?.Name) {
                return rt.Name.trim().toLowerCase();
            }
        }
        return '';
    }

    private openDashboardTarget(dashboardId: string, title: string): boolean {
        if (this.NavigationRequested.observers.length > 0) {
            this.RequestOpenDashboard(dashboardId);
            return true;
        }
        if (this.navigationService && typeof this.navigationService.OpenDashboard === 'function') {
            this.navigationService.OpenDashboard(dashboardId, title);
            return true;
        }
        return false;
    }

    private openEntityRecordTarget(entityName: string, recordId: string): boolean {
        if (this.NavigationRequested.observers.length > 0) {
            this.RequestOpenEntityRecord(entityName, recordId, 'view');
            return true;
        }
        if (this.WidgetHostProps?.onOpenRecord) {
            const key = this.buildCompositeKey(entityName, recordId);
            void this.WidgetHostProps.onOpenRecord({
                entityName,
                primaryKey: key.KeyValuePairs.map(kv => ({ fieldName: kv.FieldName, value: String(kv.Value) })),
                openMode: 'default',
            });
            return true;
        }
        if (this.navigationService && typeof this.navigationService.OpenEntityRecord === 'function') {
            const key = this.buildCompositeKey(entityName, recordId);
            if (key.KeyValuePairs.length > 0) {
                this.navigationService.OpenEntityRecord(entityName, key);
                return true;
            }
        }
        return false;
    }

    private buildCompositeKey(entityName: string, recordId: string): CompositeKey {
        const entityInfo = this.ProviderToUse?.EntityByName?.(entityName);
        return CompositeKey.FromURLSegment(entityInfo, recordId);
    }

    private navigateToAgentRequest(requestId: string): boolean {
        if (this.appManager && this.navigationService && typeof this.navigationService.OpenNavItemByName === 'function') {
            const aiApp = this.appManager.GetAppByName('AI');
            if (aiApp) {
                void this.navigationService.OpenNavItemByName('Agent Requests', { requestId }, aiApp.ID);
                return true;
            }
            const chatApp = this.appManager.GetAppByName('Chat');
            if (chatApp) {
                void this.navigationService.OpenNavItemByName('Conversations', { requestId }, chatApp.ID);
                return true;
            }
        }
        if (this.NavigationRequested.observers.length > 0) {
            this.RequestOpenNavItem('Agent Requests', 'AI', { requestId });
            return true;
        }
        return false;
    }

    private navigateToConversation(config: ParsedNotificationConfig): boolean {
        const navConfig: Record<string, string> = {};
        if (readNonEmptyString(config.conversationId)) navConfig['conversationId'] = config.conversationId!.trim();
        if (readNonEmptyString(config.messageId)) navConfig['messageId'] = config.messageId!.trim();
        if (readNonEmptyString(config.artifactId)) navConfig['artifactId'] = config.artifactId!.trim();
        if (readNonEmptyString(config.versionNumber)) navConfig['versionNumber'] = config.versionNumber!.trim();
        if (readNonEmptyString(config.taskId)) navConfig['taskId'] = config.taskId!.trim();

        if (this.appManager && this.navigationService && typeof this.navigationService.OpenNavItemByName === 'function') {
            const chatApp = this.appManager.GetAppByName('Chat');
            if (chatApp) {
                void this.navigationService.OpenNavItemByName('Conversations', navConfig, chatApp.ID, {
                    queryParams: { ...navConfig },
                });
                return true;
            }
        }
        if (this.NavigationRequested.observers.length > 0) {
            this.RequestOpenNavItem('Conversations', 'Chat', navConfig);
            return true;
        }
        return false;
    }

    private navigateToMeetRoom(room: string | null): boolean {
        const navConfig: Record<string, string> = room ? { room } : {};
        if (this.appManager && this.navigationService && typeof this.navigationService.OpenNavItemByName === 'function') {
            const meetApp = this.appManager.GetAppByName('Meet');
            if (meetApp) {
                void this.navigationService.OpenNavItemByName('Live Room', navConfig, meetApp.ID);
                return true;
            }
        }
        if (this.NavigationRequested.observers.length > 0) {
            this.RequestOpenNavItem('Live Room', 'Meet', room ? navConfig : undefined);
            return true;
        }
        return false;
    }

    private navigateToUserRoutine(routineId: string, conversationId: string | null): boolean {
        if (this.appManager && this.navigationService && typeof this.navigationService.OpenNavItemByName === 'function') {
            void this.openUserRoutineOutput(routineId, conversationId);
            return true;
        }
        if (this.NavigationRequested.observers.length > 0) {
            if (conversationId) {
                this.RequestOpenNavItem('Conversations', 'Chat', { conversationId });
            } else {
                this.RequestOpenNavItem('My Routines', 'Routines', { routine: routineId });
            }
            return true;
        }
        return false;
    }

    private async openUserRoutineOutput(routineId: string, initialConversationId: string | null): Promise<void> {
        if (!this.appManager || !this.navigationService) {
            return;
        }
        let conversationId = initialConversationId;
        if (!conversationId && this.ProviderToUse && typeof this.ProviderToUse.GetEntityObject === 'function') {
            try {
                const routine = await this.ProviderToUse.GetEntityObject<MJUserRoutineEntity>(
                    'MJ: User Routines',
                    this.ProviderToUse.CurrentUser,
                );
                if (routine && (await routine.Load(routineId))) {
                    conversationId = routine.ConversationID ?? null;
                }
            } catch {
                // Fall back to My Routines
            }
        }
        const chatApp = conversationId ? this.appManager.GetAppByName('Chat') : null;
        if (conversationId && chatApp) {
            await this.navigationService.OpenNavItemByName('Conversations', { conversationId }, chatApp.ID, {
                queryParams: { conversationId },
            });
            return;
        }
        const routinesApp = this.appManager.GetAppByName('Routines');
        if (routinesApp) {
            await this.navigationService.OpenNavItemByName('My Routines', { routine: routineId }, routinesApp.ID);
        }
    }

    private navigateToHandoffConsole(offerId: string | null): boolean {
        if (!this.appManager || !this.navigationService || typeof this.navigationService.OpenNavItem !== 'function') {
            return false;
        }
        const app = this.appManager.GetAppByName('Meet') ?? this.appManager.GetActiveApp();
        if (!app) {
            return false;
        }
        const consoleItem: NavItem = {
            Label: 'Conversation Console',
            Icon: 'fa-solid fa-headset',
            ResourceType: 'Custom',
            DriverClass: 'HumanHandoffConsoleResource',
            Configuration: offerId ? { offer: offerId } : {},
        };
        this.navigationService.OpenNavItem(app.ID, consoleItem, app.GetColor());
        return true;
    }

    private navigateToMeeting(meetingId: string | null): boolean {
        if (!this.appManager || !this.navigationService || typeof this.navigationService.OpenNavItem !== 'function') {
            return false;
        }
        const app = this.appManager.GetAppByName('Meet') ?? this.appManager.GetActiveApp();
        if (!app) {
            return false;
        }
        const meetingItem: NavItem = {
            Label: 'Meetings',
            Icon: 'fa-solid fa-users',
            ResourceType: 'Custom',
            DriverClass: 'MeetingsResource',
            Configuration: meetingId ? { meeting: meetingId } : {},
        };
        this.navigationService.OpenNavItem(app.ID, meetingItem, app.GetColor());
        return true;
    }

    private navigateToAppOrNavItem(appName: string, navItemName: string | null): boolean {
        if (this.NavigationRequested.observers.length > 0) {
            if (navItemName) {
                this.RequestOpenNavItem(navItemName, appName);
                return true;
            }
            const app = this.appManager?.GetAppByName(appName);
            if (app) {
                this.RequestOpenApplication(app.ID);
                return true;
            }
        }
        if (this.appManager && this.navigationService) {
            const app = this.appManager.GetAppByName(appName);
            if (app) {
                if (navItemName && typeof this.navigationService.OpenNavItemByName === 'function') {
                    void this.navigationService.OpenNavItemByName(navItemName, {}, app.ID);
                    return true;
                }
                if (typeof this.navigationService.SwitchToApp === 'function') {
                    void this.navigationService.SwitchToApp(app.ID);
                    return true;
                }
            }
        }
        return false;
    }

    private applyEntityNotifications(rows: readonly MJUserNotificationEntity[]): void {
        this.entityById.clear();
        this.hasLiveStreamEntities = rows.length > 0;
        for (const row of rows) {
            this.entityById.set(NormalizeUUID(row.ID), row);
        }
        this.allItems = rows.map(row => this.buildSummaryItem({
            ID: row.ID,
            Title: row.Title,
            Message: row.Message,
            Unread: row.Unread,
            ResourceTypeID: row.ResourceTypeID,
            ResourceType: row.ResourceType,
            ResourceRecordID: row.ResourceRecordID,
            ResourceConfiguration: row.ResourceConfiguration,
            NotificationType: row.NotificationType,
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
                Fields: [
                    'ID',
                    'Title',
                    'Message',
                    'Unread',
                    'ResourceTypeID',
                    'ResourceType',
                    'ResourceRecordID',
                    'ResourceConfiguration',
                    'NotificationType',
                    '__mj_CreatedAt',
                ],
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: this.effectiveMaxItems() * 2,
                ResultType: 'simple',
            });
            if (result.Success) {
                this.allItems = result.Results.map(row => this.buildSummaryItem(row));
            }
        } catch {
            // Non-fatal in stripped environments
        }
        this.rebuildVisible();
    }

    private buildSummaryItem(row: NotificationSummaryRow): HomeNotificationSummaryItem {
        const config = parseNotificationConfig(row.ResourceConfiguration);
        const entityName = extractEntityName(config);
        const fullMessage = StripMarkdownPreview(row.Message);
        const preview = fullMessage.length > COLLAPSED_PREVIEW_MAX_CHARS
            ? `${fullMessage.substring(0, COLLAPSED_PREVIEW_MAX_CHARS - 1)}…`
            : fullMessage;
        const item: HomeNotificationSummaryItem = {
            ID: row.ID,
            Title: StripMarkdownPreview(row.Title) || 'Notification',
            Preview: preview,
            FullMessage: fullMessage,
            Unread: Boolean(row.Unread),
            ResourceType: row.ResourceType ?? null,
            ResourceTypeID: row.ResourceTypeID ?? null,
            ResourceRecordID: row.ResourceRecordID ?? null,
            ResourceConfiguration: row.ResourceConfiguration ?? null,
            NotificationType: row.NotificationType ?? null,
            EntityName: entityName,
            CreatedAt: row.__mj_CreatedAt ?? null,
            RelativeTime: formatRelativeTime(row.__mj_CreatedAt),
            FormattedTimestamp: formatTimestamp(row.__mj_CreatedAt),
            HasNavigationTarget: false,
        };
        item.HasNavigationTarget = this.hasNavigationTarget(item, config);
        return item;
    }

    private hasNavigationTarget(item: HomeNotificationSummaryItem, config: ParsedNotificationConfig | null): boolean {
        const configType = config?.type?.trim().toLowerCase() ?? '';
        if (configType === 'agent-request' && readNonEmptyString(config?.requestId)) return true;
        if (configType === 'conversation') return true;
        if (configType === 'meet-room') return true;
        if (configType === 'userroutine' && readNonEmptyString(config?.routineId)) return true;
        if (configType === 'handoff-offer') return true;
        if (
            configType === 'meeting' ||
            configType === 'meeting-invitation' ||
            item.NotificationType?.trim() === 'Meeting Invitation'
        ) {
            return true;
        }

        const resolvedResourceType = this.resolveResourceTypeName(item);
        const recordId = readNonEmptyString(item.ResourceRecordID)
            ?? readNonEmptyString(config?.RecordID)
            ?? readNonEmptyString(config?.recordId);
        if (resolvedResourceType === 'dashboards' && readNonEmptyString(item.ResourceRecordID)) return true;
        if (readNonEmptyString(config?.DashboardID) || readNonEmptyString(config?.dashboardId)) return true;
        if (item.EntityName && recordId) return true;
        if (
            (resolvedResourceType === 'user views' || resolvedResourceType === 'mj: user views') &&
            readNonEmptyString(item.ResourceRecordID)
        ) {
            return true;
        }
        if (readNonEmptyString(config?.ViewID) || readNonEmptyString(config?.viewId)) return true;
        if (resolvedResourceType === 'queries' && readNonEmptyString(item.ResourceRecordID)) return true;
        if (readNonEmptyString(config?.QueryID) || readNonEmptyString(config?.queryId)) return true;
        if (readNonEmptyString(config?.AppName) || readNonEmptyString(config?.appName)) return true;
        const rawUrl = readNonEmptyString(config?.URL) ?? readNonEmptyString(config?.url);
        if (rawUrl && isSafeExternalUrl(rawUrl)) return true;
        return false;
    }

    private rebuildVisible(): void {
        this.TotalCount = this.allItems.length;
        this.UnreadCount = this.allItems.filter(n => n.Unread).length;
        const filtered = this.EffectiveUnreadOnly
            ? this.allItems.filter(n => n.Unread || this.IsExpanded(n))
            : this.allItems;
        this.Notifications = filtered.slice(0, this.effectiveMaxItems());
        if (
            this.ExpandedNotificationId !== null &&
            !this.Notifications.some(n => UUIDsEqual(n.ID, this.ExpandedNotificationId!))
        ) {
            this.ExpandedNotificationId = null;
        }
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

function parseNotificationConfig(rawConfig: string | null | undefined): ParsedNotificationConfig | null {
    if (!rawConfig || rawConfig.trim().length === 0) {
        return null;
    }
    const parsed = SafeJSONParse<ParsedNotificationConfig>(rawConfig);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
    }
    return parsed;
}

function extractEntityName(config: ParsedNotificationConfig | null): string | null {
    if (!config) return null;
    return readNonEmptyString(config.Entity)
        ?? readNonEmptyString(config.entityName)
        ?? readNonEmptyString(config.entity);
}

function readNonEmptyString(value: string | null | undefined): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function isSafeExternalUrl(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
        return false;
    }
}

function formatRelativeTime(value: Date | string | null | undefined): string {
    if (!value) {
        return '';
    }
    const date = value instanceof Date ? value : new Date(value);
    const time = date.getTime();
    if (Number.isNaN(time)) {
        return '';
    }
    const diffMs = Math.max(0, Date.now() - time);
    const minutes = Math.floor(diffMs / 60_000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatTimestamp(value: Date | string | null | undefined): string {
    if (!value) {
        return '';
    }
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
        return '';
    }
    return date.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
    });
}

/**
 * Tree-shaking retention helper so `@RegisterClass(BaseDashboardPart, 'HomeNotificationsSummaryWidget')`
 * stays active in production ESBuild bundles.
 */
export function LoadHomeNotificationsSummaryWidget(): void {
    // Referenced by CoreDashboardsModule and HomeDashboardComponent
}
