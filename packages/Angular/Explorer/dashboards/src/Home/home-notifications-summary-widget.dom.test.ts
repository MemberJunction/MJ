import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommonModule } from '@angular/common';
import { EntityFieldInfo, EntityInfo, type RunViewParams } from '@memberjunction/core';
import { MJUserNotificationEntity } from '@memberjunction/core-entities';
import { ApplicationManager, BaseApplication } from '@memberjunction/ng-base-application';
import type { DashboardNavRequestEvent } from '@memberjunction/ng-dashboard-viewer';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { NavigationService, SYSTEM_APP_ID, SharedService } from '@memberjunction/ng-shared';
import { CreateFakeProvider, Query, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import {
    MJBadgeComponent,
    MJCardComponent,
    MJIconComponent,
    MJRowComponent,
    MJRowContentDirective,
    MJRowLeadingDirective,
    MJRowTrailingDirective,
} from '@memberjunction/ui-primitives-core/angular';
import { BehaviorSubject } from 'rxjs';
import { HomeNotificationsSummaryWidgetComponent } from './home-notifications-summary-widget.component';

const PRIMITIVE_IMPORTS = [
    MJCardComponent,
    MJBadgeComponent,
    MJRowComponent,
    MJRowLeadingDirective,
    MJRowContentDirective,
    MJRowTrailingDirective,
    MJIconComponent,
];

interface NotificationSpecOptions {
    ID: string;
    Title?: string | null;
    Message?: string | null;
    Unread?: boolean;
    ResourceTypeID?: string | null;
    ResourceType?: string | null;
    ResourceRecordID?: string | null;
    ResourceConfiguration?: string | null;
    NotificationType?: string | null;
    CreatedAt?: Date;
}

function createNotificationEntity(
    options: NotificationSpecOptions,
    saveResult = true,
): { entity: MJUserNotificationEntity; saveSpy: ReturnType<typeof vi.spyOn>; loadSpy: ReturnType<typeof vi.spyOn> } {
    const info = new EntityInfo({
        Name: 'MJ: User Notifications',
        Status: 'Active',
        Fields: [
            { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Status: 'Active' },
            { Name: 'Title', Type: 'nvarchar', IsPrimaryKey: false, Status: 'Active' },
            { Name: 'Message', Type: 'nvarchar', IsPrimaryKey: false, Status: 'Active' },
            { Name: 'Unread', Type: 'bit', IsPrimaryKey: false, Status: 'Active', AllowUpdateAPI: true },
            { Name: 'NotificationTypeID', Type: 'uniqueidentifier', IsPrimaryKey: false, Status: 'Active' },
            { Name: 'NotificationType', Type: 'nvarchar', IsPrimaryKey: false, Status: 'Active', IsVirtual: true },
            { Name: 'ResourceTypeID', Type: 'uniqueidentifier', IsPrimaryKey: false, Status: 'Active' },
            { Name: 'ResourceType', Type: 'nvarchar', IsPrimaryKey: false, Status: 'Active', IsVirtual: true },
            { Name: 'ResourceRecordID', Type: 'nvarchar', IsPrimaryKey: false, Status: 'Active' },
            { Name: 'ResourceConfiguration', Type: 'nvarchar', IsPrimaryKey: false, Status: 'Active' },
            { Name: '__mj_CreatedAt', Type: 'datetimeoffset', IsPrimaryKey: false, Status: 'Active' },
        ],
    });
    const entity = new MJUserNotificationEntity(info);
    entity.SetMany({
        ID: options.ID,
        Title: options.Title ?? 'Notification',
        Message: options.Message ?? '',
        Unread: options.Unread ?? true,
        ResourceTypeID: options.ResourceTypeID ?? null,
        ResourceType: options.ResourceType ?? null,
        ResourceRecordID: options.ResourceRecordID ?? null,
        ResourceConfiguration: options.ResourceConfiguration ?? null,
        NotificationType: options.NotificationType ?? null,
        __mj_CreatedAt: options.CreatedAt ?? new Date('2026-11-30T14:00:00.000Z'),
    });
    const loadSpy = vi.spyOn(entity, 'Load').mockResolvedValue(true);
    const saveSpy = vi.spyOn(entity, 'Save').mockResolvedValue(saveResult);
    return { entity, saveSpy, loadSpy };
}

function createAccountsEntityInfo(): EntityInfo {
    const idField = new EntityFieldInfo({
        Name: 'ID',
        Type: 'uniqueidentifier',
        IsPrimaryKey: true,
    });
    return new EntityInfo({
        Name: 'Accounts',
        Fields: [idField],
    });
}

async function settle(): Promise<void> {
    for (let i = 0; i < 20; i++) {
        await Promise.resolve();
    }
}

describe('HomeNotificationsSummaryWidgetComponent Click & Read-State Behavior (DOM)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('marks a linked dashboard notification read on click, notifies observables, and emits OpenDashboard navigation', async () => {
        const { entity: dashNotif, saveSpy } = createNotificationEntity({
            ID: '11111111-1111-1111-1111-111111111111',
            Title: 'Revenue Dashboard Ready',
            Message: 'Monthly numbers have refreshed.',
            Unread: true,
            ResourceType: 'Dashboards',
            ResourceRecordID: 'DASH-REV-1',
        });

        const notifications$ = new BehaviorSubject<MJUserNotificationEntity[]>([dashNotif]);
        vi.spyOn(MJNotificationService, 'Notifications$', 'get').mockReturnValue(notifications$.asObservable());
        const updateObsSpy = vi.spyOn(MJNotificationService, 'UpdateNotificationObservables').mockImplementation(() => {
            notifications$.next([...notifications$.value]);
        });

        const navStub = {
            OpenDashboard: vi.fn(),
            OpenEntityRecord: vi.fn(),
            OpenNavItem: vi.fn(),
            ExplorerAppColor: 'var(--mj-text-muted)',
        };
        const provider = CreateFakeProvider();

        const fixture = RenderComponentFixture(HomeNotificationsSummaryWidgetComponent, {
            imports: [CommonModule, ...PRIMITIVE_IMPORTS],
            declarations: [HomeNotificationsSummaryWidgetComponent],
            providers: [{ provide: NavigationService, useValue: navStub }],
            setup: (instance) => {
                instance.Provider = provider;
                instance.Panel = {
                    id: 'home-notifications-summary',
                    title: 'Notifications',
                    partTypeId: '',
                    config: { type: 'Component' },
                };
            },
        });

        await settle();
        fixture.detectChanges();

        const navEvents: DashboardNavRequestEvent[] = [];
        fixture.componentInstance.NavigationRequested.subscribe(e => navEvents.push(e));

        expect(fixture.componentInstance.UnreadCount).toBe(1);
        expect(Query(fixture, '.ns-unread-pill')).not.toBeNull();
        expect(Query(fixture, 'mj-row.ns-row .fa-arrow-up-right-from-square')).not.toBeNull();

        (Query(fixture, 'mj-row.ns-row') as HTMLElement).click();
        await settle();
        fixture.detectChanges();

        expect(dashNotif.Unread).toBe(false);
        expect(saveSpy).toHaveBeenCalledTimes(1);
        expect(updateObsSpy).toHaveBeenCalled();
        expect(fixture.componentInstance.UnreadCount).toBe(0);
        expect(Query(fixture, '.ns-unread-pill')).toBeNull();
        expect(Query(fixture, '.ns-detail-panel')).toBeNull();
        expect(navEvents).toHaveLength(1);
        expect(navEvents[0].request).toMatchObject({
            type: 'OpenDashboard',
            dashboardId: 'DASH-REV-1',
        });
    });

    it('falls back to NavigationService.OpenDashboard when NavigationRequested has no observers and supports DashboardID in ResourceConfiguration', async () => {
        const { entity: dashNotif, saveSpy } = createNotificationEntity({
            ID: '11111111-1111-1111-1111-111111111112',
            Title: 'Executive KPIs',
            Message: 'Updated Q4 snapshot.',
            Unread: true,
            ResourceType: null,
            ResourceRecordID: null,
            ResourceConfiguration: JSON.stringify({ DashboardID: 'DASH-EXEC-9' }),
        });

        const notifications$ = new BehaviorSubject<MJUserNotificationEntity[]>([dashNotif]);
        vi.spyOn(MJNotificationService, 'Notifications$', 'get').mockReturnValue(notifications$.asObservable());
        vi.spyOn(MJNotificationService, 'UpdateNotificationObservables').mockImplementation(() => undefined);

        const navStub = {
            OpenDashboard: vi.fn(),
            OpenEntityRecord: vi.fn(),
            OpenNavItem: vi.fn(),
            ExplorerAppColor: '',
        };

        const fixture = RenderComponentFixture(HomeNotificationsSummaryWidgetComponent, {
            imports: [CommonModule, ...PRIMITIVE_IMPORTS],
            declarations: [HomeNotificationsSummaryWidgetComponent],
            providers: [{ provide: NavigationService, useValue: navStub }],
            setup: (instance) => {
                instance.Provider = CreateFakeProvider();
                instance.Panel = {
                    id: 'home-notifications-summary',
                    title: 'Notifications',
                    partTypeId: '',
                    config: { type: 'Component' },
                };
            },
        });

        await settle();
        fixture.detectChanges();

        (Query(fixture, 'mj-row.ns-row') as HTMLElement).click();
        await settle();
        fixture.detectChanges();

        expect(dashNotif.Unread).toBe(false);
        expect(saveSpy).toHaveBeenCalledTimes(1);
        expect(navStub.OpenDashboard).toHaveBeenCalledWith('DASH-EXEC-9', 'Executive KPIs');
    });

    it('marks a linked entity record notification read via Load+Save (RunView path) and opens the record', async () => {
        const { entity: persistedEntity, saveSpy, loadSpy } = createNotificationEntity({
            ID: '22222222-2222-2222-2222-222222222222',
            Title: 'Account Assigned',
            Message: 'Acme Corp was assigned to you.',
            Unread: true,
        });

        const accountsInfo = createAccountsEntityInfo();
        const provider = CreateFakeProvider({
            entityByName: (name: string) => {
                if (name === 'MJ: User Notifications') return new EntityInfo({ Name: name, Fields: [] });
                if (name === 'Accounts') return accountsInfo;
                return undefined;
            },
            runViewResults: (_params: RunViewParams) => [
                {
                    ID: persistedEntity.ID,
                    Title: 'Account Assigned',
                    Message: 'Acme Corp was assigned to you.',
                    Unread: true,
                    ResourceType: 'Records',
                    ResourceRecordID: 'ACC-42',
                    ResourceConfiguration: JSON.stringify({ Entity: 'Accounts' }),
                    __mj_CreatedAt: '2026-11-30T14:00:00.000Z',
                },
            ],
        });
        const getEntityObjectSpy = vi.fn(async () => persistedEntity);
        Object.assign(provider, { GetEntityObject: getEntityObjectSpy });

        const empty$ = new BehaviorSubject<MJUserNotificationEntity[]>([]);
        vi.spyOn(MJNotificationService, 'Notifications$', 'get').mockReturnValue(empty$.asObservable());

        const navStub = {
            OpenDashboard: vi.fn(),
            OpenEntityRecord: vi.fn(),
            OpenNavItem: vi.fn(),
            ExplorerAppColor: '',
        };

        const fixture = RenderComponentFixture(HomeNotificationsSummaryWidgetComponent, {
            imports: [CommonModule, ...PRIMITIVE_IMPORTS],
            declarations: [HomeNotificationsSummaryWidgetComponent],
            providers: [{ provide: NavigationService, useValue: navStub }],
            setup: (instance) => {
                instance.Provider = provider;
                instance.Panel = {
                    id: 'home-notifications-summary',
                    title: 'Notifications',
                    partTypeId: '',
                    config: { type: 'Component' },
                };
            },
        });

        await settle();
        fixture.detectChanges();

        expect(fixture.componentInstance.UnreadCount).toBe(1);

        (Query(fixture, 'mj-row.ns-row') as HTMLElement).click();
        await settle();
        fixture.detectChanges();

        expect(fixture.componentInstance.UnreadCount).toBe(0);
        expect(getEntityObjectSpy).toHaveBeenCalledWith('MJ: User Notifications', provider.CurrentUser);
        expect(loadSpy).toHaveBeenCalledWith(persistedEntity.ID);
        expect(persistedEntity.Unread).toBe(false);
        expect(saveSpy).toHaveBeenCalledTimes(1);
        expect(navStub.OpenEntityRecord).toHaveBeenCalledTimes(1);
        expect(navStub.OpenEntityRecord.mock.calls[0][0]).toBe('Accounts');
        expect(navStub.OpenEntityRecord.mock.calls[0][1].KeyValuePairs).toEqual([
            { FieldName: 'ID', Value: 'ACC-42' },
        ]);
    });

    it('routes conversation, agent-request, ResourceTypeID User Views, and external URL ResourceConfiguration notifications', async () => {
        const { entity: convoNotif, saveSpy: convoSave } = createNotificationEntity({
            ID: '33333333-3333-3333-3333-333333333331',
            Title: 'Sage replied',
            Message: 'Your quarterly analysis is ready.',
            Unread: true,
            ResourceConfiguration: JSON.stringify({
                type: 'conversation',
                conversationId: 'CONV-77',
                messageId: 'MSG-9',
            }),
        });
        const { entity: agentReqNotif, saveSpy: agentReqSave } = createNotificationEntity({
            ID: '33333333-3333-3333-3333-333333333332',
            Title: 'Approval Needed',
            Message: 'Agent requested approval to send report.',
            Unread: true,
            ResourceConfiguration: JSON.stringify({
                type: 'agent-request',
                requestId: 'REQ-55',
            }),
        });
        const { entity: viewNotif, saveSpy: viewSave } = createNotificationEntity({
            ID: '33333333-3333-3333-3333-333333333333',
            Title: 'Saved View Shared',
            Message: 'Active Customers view was shared with you.',
            Unread: true,
            ResourceTypeID: 'RT-VIEWS-1',
            ResourceRecordID: 'VIEW-88',
        });
        const { entity: unsafeUrlNotif, saveSpy: unsafeUrlSave } = createNotificationEntity({
            ID: '33333333-3333-3333-3333-333333333334',
            Title: 'Untrusted Link Notice',
            Message: 'Fallback to inline detail instead of running unsafe URL.',
            Unread: true,
            ResourceConfiguration: JSON.stringify({ URL: 'javascript:alert(1)' }),
        });

        const notifications$ = new BehaviorSubject<MJUserNotificationEntity[]>([
            convoNotif,
            agentReqNotif,
            viewNotif,
            unsafeUrlNotif,
        ]);
        vi.spyOn(MJNotificationService, 'Notifications$', 'get').mockReturnValue(notifications$.asObservable());
        vi.spyOn(MJNotificationService, 'UpdateNotificationObservables').mockImplementation(() => undefined);

        const chatApp = new BaseApplication({ ID: 'APP-CHAT', Name: 'Chat', Description: 'Chat', Icon: 'fa-solid fa-comments' });
        const aiApp = new BaseApplication({ ID: 'APP-AI', Name: 'AI', Description: 'AI', Icon: 'fa-solid fa-robot' });
        const appManagerStub = {
            GetAppByName: vi.fn((name: string) => {
                if (name === 'Chat') return chatApp;
                if (name === 'AI') return aiApp;
                return null;
            }),
            GetAppByPath: vi.fn(() => null),
            AdoptSessionApplication: vi.fn(() => true),
            GetActiveApp: vi.fn(() => null),
        };
        const navStub = {
            OpenDashboard: vi.fn(),
            OpenEntityRecord: vi.fn(),
            OpenView: vi.fn(),
            OpenNavItem: vi.fn(),
            OpenNavItemByName: vi.fn(async () => 'tab-1'),
            SwitchToApp: vi.fn(async () => true),
            ExplorerAppColor: '',
        };
        const sharedStub = {
            ResourceTypeByID: vi.fn((id: string) => (id === 'RT-VIEWS-1' ? { ID: id, Name: 'User Views' } : undefined)),
        };

        const fixture = RenderComponentFixture(HomeNotificationsSummaryWidgetComponent, {
            imports: [CommonModule, ...PRIMITIVE_IMPORTS],
            declarations: [HomeNotificationsSummaryWidgetComponent],
            providers: [
                { provide: NavigationService, useValue: navStub },
                { provide: ApplicationManager, useValue: appManagerStub },
                { provide: SharedService, useValue: sharedStub },
            ],
            setup: (instance) => {
                instance.Provider = CreateFakeProvider();
                instance.Panel = {
                    id: 'home-notifications-summary',
                    title: 'Notifications',
                    partTypeId: '',
                    config: { type: 'Component' },
                };
            },
        });

        await settle();
        fixture.detectChanges();

        const rows = QueryAll(fixture, 'mj-row.ns-row') as HTMLElement[];
        expect(rows).toHaveLength(4);

        rows[0].click();
        await settle();
        fixture.detectChanges();

        expect(convoNotif.Unread).toBe(false);
        expect(convoSave).toHaveBeenCalledTimes(1);
        expect(navStub.OpenNavItemByName).toHaveBeenCalledWith(
            'Conversations',
            { conversationId: 'CONV-77', messageId: 'MSG-9' },
            'APP-CHAT',
            { queryParams: { conversationId: 'CONV-77', messageId: 'MSG-9' } },
        );

        rows[1].click();
        await settle();
        fixture.detectChanges();

        expect(agentReqNotif.Unread).toBe(false);
        expect(agentReqSave).toHaveBeenCalledTimes(1);
        expect(navStub.OpenNavItemByName).toHaveBeenCalledWith(
            'Agent Requests',
            { requestId: 'REQ-55' },
            'APP-AI',
        );

        rows[2].click();
        await settle();
        fixture.detectChanges();

        expect(viewNotif.Unread).toBe(false);
        expect(viewSave).toHaveBeenCalledTimes(1);
        expect(navStub.OpenView).toHaveBeenCalledWith('VIEW-88', 'Saved View Shared');

        // Unsafe URL is rejected and falls back cleanly to expanding the inline detail panel
        rows[3].click();
        await settle();
        fixture.detectChanges();

        expect(unsafeUrlNotif.Unread).toBe(false);
        expect(unsafeUrlSave).toHaveBeenCalledTimes(1);
        expect(Query(fixture, '.ns-detail-panel')).not.toBeNull();
    });

    it('marks plain informational notifications read and toggles inline detail card with Mark unread, All notifications, and Dismiss actions (never a no-op)', async () => {
        const { entity: infoNotif, saveSpy } = createNotificationEntity({
            ID: '44444444-4444-4444-4444-444444444444',
            Title: 'Scheduled Maintenance Complete',
            Message: 'All nightly indexing jobs finished with **zero** errors across 14 schemas.',
            Unread: true,
            ResourceType: null,
            ResourceRecordID: null,
            ResourceConfiguration: null,
            NotificationType: 'System',
        });

        const notifications$ = new BehaviorSubject<MJUserNotificationEntity[]>([infoNotif]);
        vi.spyOn(MJNotificationService, 'Notifications$', 'get').mockReturnValue(notifications$.asObservable());
        vi.spyOn(MJNotificationService, 'UpdateNotificationObservables').mockImplementation(() => {
            notifications$.next([...notifications$.value]);
        });

        const appManagerStub = {
            GetAppByPath: vi.fn(() => null),
            GetAppByName: vi.fn(() => null),
            AdoptSessionApplication: vi.fn(() => true),
        };
        const navStub = {
            OpenDashboard: vi.fn(),
            OpenEntityRecord: vi.fn(),
            OpenNavItem: vi.fn(),
            SwitchToApp: vi.fn(async () => true),
            ExplorerAppColor: 'var(--mj-text-muted)',
        };

        const fixture = RenderComponentFixture(HomeNotificationsSummaryWidgetComponent, {
            imports: [CommonModule, ...PRIMITIVE_IMPORTS],
            declarations: [HomeNotificationsSummaryWidgetComponent],
            providers: [
                { provide: NavigationService, useValue: navStub },
                { provide: ApplicationManager, useValue: appManagerStub },
                { provide: SharedService, useValue: { ResourceTypeByID: vi.fn(() => undefined) } },
            ],
            setup: (instance) => {
                instance.Provider = CreateFakeProvider();
                instance.Panel = {
                    id: 'home-notifications-summary',
                    title: 'Notifications',
                    partTypeId: '',
                    config: { type: 'Component' },
                };
            },
        });

        await settle();
        fixture.detectChanges();

        // Switch to Unread filter first to verify the expanded informational card does not vanish on click
        const tabs = QueryAll(fixture, '.ns-filter-btn') as HTMLButtonElement[];
        tabs[1].click();
        fixture.detectChanges();
        expect(QueryAll(fixture, 'mj-row.ns-row')).toHaveLength(1);
        expect(Query(fixture, '.ns-detail-panel')).toBeNull();

        // Click informational notification: marks read AND expands inline detail panel
        (Query(fixture, 'mj-row.ns-row') as HTMLElement).click();
        await settle();
        fixture.detectChanges();

        expect(infoNotif.Unread).toBe(false);
        expect(saveSpy).toHaveBeenCalledTimes(1);
        expect(fixture.componentInstance.UnreadCount).toBe(0);
        expect(Query(fixture, '.ns-detail-panel')).not.toBeNull();
        expect(Query(fixture, '.ns-detail-message')?.textContent).toContain(
            'All nightly indexing jobs finished with zero errors across 14 schemas.',
        );
        expect(Query(fixture, '.ns-detail-type')?.textContent?.trim()).toBe('System');

        // Clicking "Mark unread" toggles back to unread and persists
        (Query(fixture, '.ns-toggle-read-btn') as HTMLButtonElement).click();
        await settle();
        fixture.detectChanges();

        expect(infoNotif.Unread).toBe(true);
        expect(saveSpy).toHaveBeenCalledTimes(2);
        expect(fixture.componentInstance.UnreadCount).toBe(1);

        // Clicking "All notifications" auto-adopts Inbox and opens Unified Inbox Notifications view
        (Query(fixture, '.ns-open-all-btn') as HTMLButtonElement).click();
        fixture.detectChanges();
        expect(appManagerStub.AdoptSessionApplication).toHaveBeenCalledWith(
            '78B0C46C-2E66-4956-9FBF-71B204FEFB68',
        );
        expect(navStub.SwitchToApp).toHaveBeenCalledWith(
            '78B0C46C-2E66-4956-9FBF-71B204FEFB68',
            'Inbox',
            { view: 'notifications' },
        );

        // Clicking "Dismiss" collapses the detail panel
        (Query(fixture, '.ns-dismiss-btn') as HTMLButtonElement).click();
        fixture.detectChanges();
        expect(Query(fixture, '.ns-detail-panel')).toBeNull();

        // Clicking row again toggles expanded; clicking a second time collapses it cleanly
        (Query(fixture, 'mj-row.ns-row') as HTMLElement).click();
        await settle();
        fixture.detectChanges();
        expect(Query(fixture, '.ns-detail-panel')).not.toBeNull();

        (Query(fixture, 'mj-row.ns-row') as HTMLElement).click();
        await settle();
        fixture.detectChanges();
        expect(Query(fixture, '.ns-detail-panel')).toBeNull();
    });

    it('rolls back optimistic read state when Save() fails', async () => {
        const { entity: failingNotif, saveSpy } = createNotificationEntity(
            {
                ID: '55555555-5555-5555-5555-555555555555',
                Title: 'Transient Error Notice',
                Message: 'Server rejected update.',
                Unread: true,
            },
            false,
        );

        const notifications$ = new BehaviorSubject<MJUserNotificationEntity[]>([failingNotif]);
        vi.spyOn(MJNotificationService, 'Notifications$', 'get').mockReturnValue(notifications$.asObservable());
        vi.spyOn(MJNotificationService, 'UpdateNotificationObservables').mockImplementation(() => {
            notifications$.next([...notifications$.value]);
        });

        const fixture = RenderComponentFixture(HomeNotificationsSummaryWidgetComponent, {
            imports: [CommonModule, ...PRIMITIVE_IMPORTS],
            declarations: [HomeNotificationsSummaryWidgetComponent],
            setup: (instance) => {
                instance.Provider = CreateFakeProvider();
                instance.Panel = {
                    id: 'home-notifications-summary',
                    title: 'Notifications',
                    partTypeId: '',
                    config: { type: 'Component' },
                };
            },
        });

        await settle();
        fixture.detectChanges();

        (Query(fixture, 'mj-row.ns-row') as HTMLElement).click();
        await settle();
        fixture.detectChanges();

        expect(saveSpy).toHaveBeenCalledTimes(1);
        expect(failingNotif.Unread).toBe(true);
        expect(fixture.componentInstance.UnreadCount).toBe(1);
        // Inline detail still opened so user can read the notification
        expect(Query(fixture, '.ns-detail-panel')).not.toBeNull();
    });
});
