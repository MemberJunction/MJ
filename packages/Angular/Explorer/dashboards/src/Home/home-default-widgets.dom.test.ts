import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CommonModule } from '@angular/common';
import { CompositeKey, EntityInfo, type RunViewParams } from '@memberjunction/core';
import { DashboardEngine, UserInfoEngine, type MJUserNotificationEntity } from '@memberjunction/core-entities';
import { ApplicationManager, BaseApplication } from '@memberjunction/ng-base-application';
import {
    ComponentPartComponent,
    DashboardBreadcrumbComponent,
    DashboardViewerComponent,
    type DashboardNavRequestEvent,
    type WidgetUserSettingsStore,
} from '@memberjunction/ng-dashboard-viewer';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { HomeAppPinService, NavigationService, RecentAccessService, type HomeAppPinnedItem, type RecentAccessItem } from '@memberjunction/ng-shared';
import { CreateFakeProvider, RenderComponentFixture, StubLoadingComponent, UseFakeGlobalProvider, Query, QueryAll } from '@memberjunction/ng-test-utils';
import { MJAccordionModule, MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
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
import { LoadHomeDefaultWidgets } from '../core-dashboards.module';
import {
    BuildDefaultHomeDashboardConfig,
    BuildVirtualHomeDashboardEntity,
    CORE_HOME_DASHBOARD_SCOPE_ID,
} from './home-layered-layout';
import { HomeNotificationsSummaryWidgetComponent } from './home-notifications-summary-widget.component';
import { HomePinnedShortcutsWidgetComponent } from './home-pinned-shortcuts-widget.component';
import { HomeQuickAccessWidgetComponent } from './home-quick-access-widget.component';

const HOME_WIDGET_PRIMITIVE_IMPORTS = [
    MJCardComponent,
    MJBadgeComponent,
    MJRowComponent,
    MJRowLeadingDirective,
    MJRowContentDirective,
    MJRowTrailingDirective,
    MJIconComponent,
];

async function settle(): Promise<void> {
    for (let i = 0; i < 20; i++) await Promise.resolve();
}

describe('Core Home Compiled Angular Default Widgets (DOM)', () => {
    const installProvider = UseFakeGlobalProvider();

    beforeEach(() => {
        // Isolate process-wide UserInfoEngine singleton settings so collapse/preference
        // state written by one widget test never leaks into subsequent tests.
        vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
        vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('HomeQuickAccessWidgetComponent honors application access filtering, strips Markdown, and emits upward navigation intents', async () => {
        const homeApp = new BaseApplication({
            ID: 'APP-HOME',
            Name: 'Home',
            Description: 'Home',
            Icon: 'fa-solid fa-house',
        });
        vi.spyOn(homeApp, 'GetColor').mockReturnValue('');
        const crmApp = new BaseApplication({
            ID: 'APP-CRM',
            Name: 'CRM',
            Description: '**Accounts** & [Pipeline](https://example.com)',
            Icon: 'fa-solid fa-handshake',
            Color: 'var(--mj-brand-primary)',
        });
        const restrictedApp = new BaseApplication({
            ID: 'APP-SECRET',
            Name: 'Restricted Admin',
            Description: 'Hidden',
            Icon: 'fa-solid fa-lock',
        });
        vi.spyOn(restrictedApp, 'GetColor').mockReturnValue('');

        const provider = installProvider();
        const userInfoEngine = UserInfoEngine.Instance;
        vi.spyOn(userInfoEngine, 'IsPermissionConstrained', 'get').mockReturnValue(false);
        vi.spyOn(userInfoEngine, 'UserHasApplicationAccess').mockImplementation((id: string) => id !== 'APP-SECRET');
        vi.spyOn(userInfoEngine, 'CheckUserApplicationAccess').mockImplementation((id: string) =>
            id === 'APP-SECRET' ? 'not_authorized' : 'installed_active',
        );
        vi.spyOn(UserInfoEngine, 'GetProviderInstance').mockReturnValue(userInfoEngine);

        const apps$ = new BehaviorSubject<BaseApplication[]>([homeApp, crmApp, restrictedApp]);
        const recents$ = new BehaviorSubject<RecentAccessItem[]>([
            {
                id: 'r-1',
                entityId: 'E-1',
                entityName: 'MJ: Dashboards',
                recordId: 'DASH-1',
                recordName: '### Revenue Board',
                latestAt: new Date(),
                totalCount: 1,
                resourceType: 'dashboard',
            },
        ]);

        const navService = { SwitchToApp: vi.fn(), OpenDashboard: vi.fn() };
        const fixture = RenderComponentFixture(HomeQuickAccessWidgetComponent, {
            imports: [CommonModule, ...HOME_WIDGET_PRIMITIVE_IMPORTS],
            declarations: [HomeQuickAccessWidgetComponent],
            providers: [
                { provide: ApplicationManager, useValue: { Applications: apps$.asObservable(), GetAllApps: () => apps$.value } },
                { provide: RecentAccessService, useValue: { RecentItems: recents$.asObservable() } },
                { provide: NavigationService, useValue: navService },
            ],
            setup: (instance) => {
                instance.Provider = provider;
                instance.Panel = { id: 'home-quick-access', title: 'Quick Access', partTypeId: '', config: { type: 'Component' } };
            },
        });

        await settle();
        fixture.detectChanges();

        const navEvents: DashboardNavRequestEvent[] = [];
        fixture.componentInstance.NavigationRequested.subscribe(e => navEvents.push(e));

        const appTitles = QueryAll(fixture, '.qa-app-name').map(el => el.textContent?.trim());
        expect(appTitles).toEqual(['CRM']);
        expect(fixture.nativeElement.textContent).not.toContain('**');
        expect(fixture.nativeElement.textContent).not.toContain('###');
        expect(fixture.nativeElement.textContent).toContain('Accounts & Pipeline');
        expect(fixture.nativeElement.textContent).toContain('Revenue Board');

        const appBtn = Query(fixture, '.qa-app-card') as HTMLElement;
        expect(appBtn.tagName.toLowerCase()).toBe('mj-card');
        expect(Query(fixture, '.qa-app-icon')).not.toBeNull();
        expect(Query(fixture, '.qa-app-name')?.textContent?.trim()).toBe('CRM');
        appBtn.click();
        expect(navEvents).toHaveLength(1);
        expect(navEvents[0].request).toMatchObject({ type: 'OpenApplication', applicationId: 'APP-CRM' });

        const recentBtn = Query(fixture, '.qa-recent-item') as HTMLElement;
        expect(recentBtn.tagName.toLowerCase()).toBe('mj-row');
        expect(recentBtn.querySelector('[mjRowLeading]')).not.toBeNull();
        expect(recentBtn.querySelector('[mjRowContent]')).not.toBeNull();
        expect(recentBtn.querySelector('[mjRowTrailing] mj-badge')).not.toBeNull();
        recentBtn.click();
        expect(navEvents).toHaveLength(2);
        expect(navEvents[1].request).toMatchObject({ type: 'OpenDashboard', dashboardId: 'DASH-1' });
    });

    it('HomePinnedShortcutsWidgetComponent renders classic Pinned cards, supports User Views entity pins, and emits upward dashboard navigation', async () => {
        const provider = installProvider();
        vi.spyOn(DashboardEngine.Instance, 'IsPermissionConstrained', 'get').mockReturnValue(false);
        vi.spyOn(DashboardEngine.Instance, 'Dashboards', 'get').mockReturnValue([]);

        const pins: HomeAppPinnedItem[] = [
            {
                Id: 'pin-1',
                DisplayName: 'Executive Metrics',
                ResourceType: 'Dashboards',
                Configuration: { dashboardId: 'DASH-EXEC' },
                Sequence: 0,
                PinnedAt: '2026-11-01T00:00:00.000Z',
                Group: 'Leadership',
            },
            {
                Id: 'pin-2',
                DisplayName: 'MJ: Entities (489 Live Entities)',
                ResourceType: 'User Views',
                Configuration: { entity: 'MJ: Entities', resourceType: 'User Views' },
                Sequence: 1,
                PinnedAt: '2026-11-01T00:00:00.000Z',
            },
        ];
        const pins$ = new BehaviorSubject<HomeAppPinnedItem[]>(pins);
        const navStub = { OpenDashboard: vi.fn(), OpenQuery: vi.fn(), OpenDynamicView: vi.fn(), OpenView: vi.fn() };

        const fixture = RenderComponentFixture(HomePinnedShortcutsWidgetComponent, {
            imports: [CommonModule, MJAccordionModule, MJButtonDirective, ...HOME_WIDGET_PRIMITIVE_IMPORTS],
            declarations: [HomePinnedShortcutsWidgetComponent],
            providers: [
                { provide: HomeAppPinService, useValue: { Pins$: pins$.asObservable(), LoadPins: vi.fn(async () => undefined) } },
                { provide: NavigationService, useValue: navStub },
            ],
            setup: (instance) => {
                instance.Provider = provider;
                instance.Panel = { id: 'home-pinned-shortcuts', title: 'Pinned', partTypeId: '', config: { type: 'Component' } };
            },
        });

        await settle();
        fixture.detectChanges();

        expect(fixture.componentInstance.TotalPinCount).toBe(2);
        expect(fixture.componentInstance.DashboardPinCount).toBe(1);
        expect(fixture.componentInstance.GroupCount).toBe(1);
        expect(QueryAll(fixture, 'mj-card.ps-card')).toHaveLength(2);
        expect(Query(fixture, 'mj-card.ps-card .ps-thumbnail')).not.toBeNull();

        // Clicking a User Views pin that specifies `entity` (without `isDynamic: true`) opens the dynamic entity view
        const cards = QueryAll(fixture, 'mj-card.ps-card') as HTMLElement[];
        cards[1].click();
        expect(navStub.OpenDynamicView).toHaveBeenCalledWith('MJ: Entities', undefined);

        // Filtering via SetFilterKind filters to dashboards only
        fixture.componentInstance.SetFilterKind('dashboards');
        fixture.detectChanges();
        expect(QueryAll(fixture, '.ps-card')).toHaveLength(1);

        const navEvents: DashboardNavRequestEvent[] = [];
        fixture.componentInstance.NavigationRequested.subscribe(e => navEvents.push(e));
        (Query(fixture, '.ps-card') as HTMLElement).click();
        expect(navEvents[0].request).toMatchObject({ type: 'OpenDashboard', dashboardId: 'DASH-EXEC' });
    });

    it("HomePinnedShortcutsWidgetComponent opens a seeded app page pin whose appName is lowercase ('chat') in the Chat app, standalone and inside a dashboard", async () => {
        const provider = installProvider();
        vi.spyOn(DashboardEngine.Instance, 'IsPermissionConstrained', 'get').mockReturnValue(false);
        vi.spyOn(DashboardEngine.Instance, 'Dashboards', 'get').mockReturnValue([]);
        const chatApp = new BaseApplication({ ID: '7A873E1A-0000-4000-8000-000000000003', Name: 'Chat', Description: '', Icon: 'fa-solid fa-comments' });
        vi.spyOn(chatApp, 'GetColor').mockReturnValue('');

        const pins: HomeAppPinnedItem[] = [
            {
                Id: 'pin-chat',
                DisplayName: 'Conversations',
                ResourceType: 'Custom',
                ApplicationID: chatApp.ID,
                ApplicationName: 'Chat',
                Configuration: { appName: 'chat', navItemName: 'Conversations' },
                Sequence: 0,
                PinnedAt: '2026-11-01T00:00:00.000Z',
            },
        ];
        const navStub = { SwitchToApp: vi.fn(), OpenDashboard: vi.fn(), OpenQuery: vi.fn(), OpenDynamicView: vi.fn(), OpenView: vi.fn() };
        const fixture = RenderComponentFixture(HomePinnedShortcutsWidgetComponent, {
            imports: [CommonModule, MJAccordionModule, MJButtonDirective, ...HOME_WIDGET_PRIMITIVE_IMPORTS],
            declarations: [HomePinnedShortcutsWidgetComponent],
            providers: [
                { provide: HomeAppPinService, useValue: { Pins$: new BehaviorSubject(pins).asObservable(), LoadPins: vi.fn(async () => undefined) } },
                { provide: NavigationService, useValue: navStub },
                { provide: ApplicationManager, useValue: { Applications: new BehaviorSubject([chatApp]).asObservable(), GetAllApps: () => [chatApp] } },
            ],
            setup: (instance) => {
                instance.Provider = provider;
                instance.Panel = { id: 'home-pinned-shortcuts', title: 'Pinned', partTypeId: '', config: { type: 'Component' } };
            },
        });
        await settle();
        fixture.detectChanges();

        // Standalone (no host listening): the widget opens the app itself
        (Query(fixture, 'mj-card.ps-card') as HTMLElement).click();
        expect(navStub.SwitchToApp).toHaveBeenCalledExactlyOnceWith(chatApp.ID, 'Conversations');

        // Inside a dashboard: the widget asks its host, under the app's real name
        const navEvents: DashboardNavRequestEvent[] = [];
        fixture.componentInstance.NavigationRequested.subscribe(e => navEvents.push(e));
        (Query(fixture, 'mj-card.ps-card') as HTMLElement).click();
        expect(navEvents).toHaveLength(1);
        expect(navEvents[0].request).toMatchObject({ type: 'OpenNavItem', appName: 'Chat', navItemName: 'Conversations' });
        expect(navStub.SwitchToApp).toHaveBeenCalledTimes(1);
    });

    it('HomeNotificationsSummaryWidgetComponent strips Markdown, loads via RunView simple projection, and filters unread', async () => {
        const provider = CreateFakeProvider({
            entityByName: (name: string) => (name === 'MJ: User Notifications' ? new EntityInfo({ Name: name, Fields: [] }) : undefined),
            runViewResults: (_params: RunViewParams) => [
                {
                    ID: 'N-1',
                    Title: '### **Build Passed**',
                    Message: 'See [Details](https://example.com) for `summary`.',
                    Unread: true,
                    ResourceType: 'Dashboards',
                    ResourceRecordID: 'DASH-1',
                },
                {
                    ID: 'N-2',
                    Title: 'Weekly Sync',
                    Message: '_Completed_ cleanly.',
                    Unread: false,
                    ResourceType: null,
                    ResourceRecordID: null,
                },
            ],
        });

        const emptyNotifs$ = new BehaviorSubject<MJUserNotificationEntity[]>([]);
        vi.spyOn(MJNotificationService, 'Notifications$', 'get').mockReturnValue(emptyNotifs$.asObservable());

        const saveSettingsSpy = vi.fn();
        const fixture = RenderComponentFixture(HomeNotificationsSummaryWidgetComponent, {
            imports: [CommonModule, ...HOME_WIDGET_PRIMITIVE_IMPORTS],
            declarations: [HomeNotificationsSummaryWidgetComponent],
            providers: [
                { provide: NavigationService, useValue: { OpenDashboard: vi.fn(), OpenEntityRecord: vi.fn() } },
            ],
            setup: (instance) => {
                instance.Provider = provider;
                instance.Panel = { id: 'home-notifications-summary', title: 'Notifications', partTypeId: '', config: { type: 'Component' } };
                instance.WidgetHostProps = {
                    componentRole: 'widget',
                    surface: 'home',
                    placementId: 'home-notifications-summary',
                    sizeClass: 'wide',
                    hostContext: { userId: provider.CurrentUser.ID },
                    userSettings: {},
                    onOpenRecord: vi.fn(),
                    onInvokeAction: vi.fn(async () => ({ success: true })),
                    onNotify: vi.fn(),
                    onSaveUserSettings: saveSettingsSpy,
                };
            },
        });

        await settle();
        fixture.detectChanges();

        expect(fixture.componentInstance.TotalCount).toBe(2);
        expect(fixture.componentInstance.UnreadCount).toBe(1);
        expect(fixture.nativeElement.textContent).toContain('Build Passed');
        expect(fixture.nativeElement.textContent).toContain('See Details for summary.');
        expect(fixture.nativeElement.textContent).not.toContain('###');
        expect(fixture.nativeElement.textContent).not.toContain('**');
        expect(Query(fixture, 'mj-card.ns-list')).not.toBeNull();
        expect(Query(fixture, 'mj-badge.ns-unread-pill')).not.toBeNull();
        expect(Query(fixture, 'mj-row.ns-row [mjRowLeading] mj-icon')).not.toBeNull();
        expect(Query(fixture, 'mj-row.ns-row [mjRowContent]')).not.toBeNull();
        expect(Query(fixture, 'mj-row.ns-row [mjRowTrailing] mj-badge')).not.toBeNull();

        const tabs = QueryAll(fixture, '.ns-filter-btn') as HTMLButtonElement[];
        tabs[1].click(); // Unread only
        fixture.detectChanges();
        expect(QueryAll(fixture, '.ns-row')).toHaveLength(1);
        expect(saveSettingsSpy).toHaveBeenCalledWith({ unreadOnly: true });
    });

    it('mounts the two default Home widgets inside real DashboardViewerComponent Card Grid mode and still mounts Notifications when added via user overrides', async () => {
        LoadHomeDefaultWidgets();
        const provider = installProvider();
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const apps$ = new BehaviorSubject<BaseApplication[]>([]);
        const recents$ = new BehaviorSubject<RecentAccessItem[]>([]);
        const pins$ = new BehaviorSubject<HomeAppPinnedItem[]>([]);
        const notifs$ = new BehaviorSubject<MJUserNotificationEntity[]>([]);
        vi.spyOn(MJNotificationService, 'Notifications$', 'get').mockReturnValue(notifs$.asObservable());

        const dashboardEntity = BuildVirtualHomeDashboardEntity(
            BuildDefaultHomeDashboardConfig(),
            provider,
            CORE_HOME_DASHBOARD_SCOPE_ID,
        );

        const memoryStore: WidgetUserSettingsStore = {
            Config: vi.fn(async () => undefined),
            GetSetting: vi.fn(() => undefined),
            SetSetting: vi.fn(async () => true),
            SetSettingDebounced: vi.fn(),
            DeleteSetting: vi.fn(async () => true),
            FlushPendingSettings: vi.fn(async () => undefined),
        };

        const fixture = RenderComponentFixture(DashboardViewerComponent, {
            imports: [CommonModule, MJAccordionModule, MJEmptyStateComponent, StubLoadingComponent, MJButtonDirective, ...HOME_WIDGET_PRIMITIVE_IMPORTS],
            declarations: [
                DashboardViewerComponent,
                DashboardBreadcrumbComponent,
                ComponentPartComponent,
                HomeQuickAccessWidgetComponent,
                HomePinnedShortcutsWidgetComponent,
                HomeNotificationsSummaryWidgetComponent,
            ],
            providers: [
                { provide: ApplicationManager, useValue: { Applications: apps$.asObservable(), GetAllApps: () => [] } },
                { provide: RecentAccessService, useValue: { RecentItems: recents$.asObservable() } },
                { provide: HomeAppPinService, useValue: { Pins$: pins$.asObservable(), LoadPins: vi.fn(async () => undefined) } },
                { provide: NavigationService, useValue: { SwitchToApp: vi.fn(), OpenDashboard: vi.fn(), OpenEntityRecord: vi.fn() } },
            ],
            inputs: {
                ShowToolbar: false,
                ShowBreadcrumb: false,
                Provider: provider,
                UserSettingsStore: memoryStore,
                WidgetSurface: 'home',
                Dashboard: dashboardEntity,
            },
        });

        await settle();
        fixture.detectChanges();
        await settle();
        fixture.detectChanges();

        expect(fixture.componentInstance.IsCardGridMode).toBe(true);
        expect(fixture.componentInstance.ResolvedCardGrid?.Placements.map(p => p.placementId)).toEqual([
            'home-pinned-shortcuts',
            'home-quick-access',
        ]);
        expect(QueryAll(fixture, '.card-grid-item')).toHaveLength(2);
        expect(Query(fixture, 'mj-home-pinned-shortcuts-widget')).not.toBeNull();
        expect(Query(fixture, 'mj-home-quick-access-widget')).not.toBeNull();
        expect(Query(fixture, 'mj-home-notifications-summary-widget')).toBeNull();

        // Verify all 3 compiled Home widgets declare SelfHeaded: true and emit ZERO double .card-grid-item__header bars when resized below full width
        expect(HomePinnedShortcutsWidgetComponent.WidgetDiscoveryMetadata.SelfHeaded).toBe(true);
        expect(HomeQuickAccessWidgetComponent.WidgetDiscoveryMetadata.SelfHeaded).toBe(true);
        expect(HomeNotificationsSummaryWidgetComponent.WidgetDiscoveryMetadata.SelfHeaded).toBe(true);

        fixture.componentRef.setInput('UserOverrides', {
            placements: {
                'home-pinned-shortcuts': { placementId: 'home-pinned-shortcuts', colSpan: 4 },
                'home-quick-access': { placementId: 'home-quick-access', colSpan: 8 },
            },
            addedPlacements: [
                {
                    placementId: 'user-widget-notifications',
                    widgetRef: { compiledWidgetClassName: 'HomeNotificationsSummaryWidget' },
                    title: 'Notifications & Activity',
                    icon: 'fa-solid fa-bell',
                    colSpan: 12,
                    rowSpan: 1,
                    order: 3,
                    locked: false,
                    frameless: true,
                    selfHeaded: true,
                    surface: 'home',
                },
            ],
        });
        await settle();
        fixture.detectChanges();
        expect(QueryAll(fixture, '.card-grid-item')).toHaveLength(3);
        expect(Query(fixture, 'mj-home-notifications-summary-widget')).not.toBeNull();
        expect(QueryAll(fixture, '.card-grid-item__header')).toHaveLength(0);
        // Keep unused import check clean
        expect(typeof CompositeKey.FromID).toBe('function');
    });

    it('HomePinnedShortcutsWidgetComponent hides collapse chevron by default, uses the Pinned title itself as an accessible dropdown trigger (no gear button), and declares @container adaptive CSS', async () => {
        const provider = installProvider();
        vi.spyOn(DashboardEngine.Instance, 'IsPermissionConstrained', 'get').mockReturnValue(false);
        vi.spyOn(DashboardEngine.Instance, 'Dashboards', 'get').mockReturnValue([]);
        const saveSettingsSpy = vi.fn();

        const pins: HomeAppPinnedItem[] = [
            {
                Id: 'pin-a',
                DisplayName: 'Executive Metrics',
                ResourceType: 'Dashboards',
                Configuration: { dashboardId: 'DASH-A' },
                Sequence: 0,
                PinnedAt: '2026-11-01T00:00:00.000Z',
            },
        ];
        const pins$ = new BehaviorSubject<HomeAppPinnedItem[]>(pins);

        const fixture = RenderComponentFixture(HomePinnedShortcutsWidgetComponent, {
            imports: [CommonModule, MJAccordionModule, MJButtonDirective, ...HOME_WIDGET_PRIMITIVE_IMPORTS],
            declarations: [HomePinnedShortcutsWidgetComponent],
            providers: [
                { provide: HomeAppPinService, useValue: { Pins$: pins$.asObservable(), LoadPins: vi.fn(async () => undefined) } },
                { provide: NavigationService, useValue: { OpenDashboard: vi.fn() } },
            ],
            setup: (instance) => {
                instance.Provider = provider;
                instance.Panel = { id: 'home-pinned-shortcuts', title: 'Pinned', partTypeId: '', config: { type: 'Component' } };
                instance.WidgetHostProps = {
                    componentRole: 'widget',
                    surface: 'home',
                    placementId: 'home-pinned-shortcuts',
                    sizeClass: 'wide',
                    hostContext: { userId: provider.CurrentUser.ID },
                    userSettings: {},
                    onOpenRecord: vi.fn(),
                    onInvokeAction: vi.fn(async () => ({ success: true })),
                    onNotify: vi.fn(),
                    onSaveUserSettings: saveSettingsSpy,
                };
            },
        });

        await settle();
        fixture.detectChanges();

        // Default state: NO collapse chevron, NO gear icon button on Pinned widget, clickable Pinned title trigger
        expect(Query(fixture, '.ps-collapse-btn')).toBeNull();
        expect(Query(fixture, '.ps-gear-btn')).toBeNull();
        expect(Query(fixture, '.fa-gear')).toBeNull();
        const titleTrigger = Query(fixture, '.ps-title-trigger') as HTMLButtonElement;
        expect(titleTrigger).not.toBeNull();
        expect(titleTrigger.textContent).toContain('Pinned');
        expect(titleTrigger.getAttribute('aria-haspopup')).toBe('menu');
        expect(titleTrigger.getAttribute('aria-expanded')).toBe('false');
        expect(titleTrigger.querySelector('.fa-chevron-down')).not.toBeNull();
        expect(Query(fixture, '.ps-title-menu')).toBeNull();
        expect(fixture.componentInstance.LayoutMode).toBe('auto');
        expect(fixture.componentInstance.AllowCollapse).toBe(false);

        // Clicking Pinned title opens the dropdown menu with Add Pin, Open Dashboards, Layout options, and Allow Collapse
        titleTrigger.click();
        fixture.detectChanges();
        expect(titleTrigger.getAttribute('aria-expanded')).toBe('true');

        const menu = Query(fixture, '.ps-title-menu[role="menu"]') as HTMLElement;
        expect(menu).not.toBeNull();
        const menuText = menu.textContent ?? '';
        expect(menuText).toContain('Add Pin');
        expect(menuText).toContain('Open Dashboards');
        expect(menuText).toContain('Auto (Adapts to Size)');
        expect(menuText).toContain('Cards');
        expect(menuText).toContain('Compact List');
        expect(menuText).toContain('Allow Collapse');

        // Selecting Compact List updates layout mode, persists via onSaveUserSettings, and closes menu
        const compactBtn = Array.from(menu.querySelectorAll('button')).find(b => b.textContent?.includes('Compact List')) as HTMLButtonElement;
        compactBtn.click();
        fixture.detectChanges();
        expect(fixture.componentInstance.LayoutMode).toBe('compact');
        expect(Query(fixture, '.ps-surface--compact')).not.toBeNull();
        expect(Query(fixture, '.ps-title-menu')).toBeNull();
        expect(saveSettingsSpy).toHaveBeenCalledWith(expect.objectContaining({ layoutMode: 'compact' }));

        // ArrowDown on Pinned title trigger opens menu cleanly via keyboard
        titleTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        fixture.detectChanges();
        expect(Query(fixture, '.ps-title-menu')).not.toBeNull();

        // Toggle Allow Collapse on -> collapse chevron appears
        const allowCollapseBtn = Array.from(Query(fixture, '.ps-title-menu')!.querySelectorAll('button'))
            .find(b => b.textContent?.includes('Allow Collapse')) as HTMLButtonElement;
        allowCollapseBtn.click();
        fixture.detectChanges();
        expect(fixture.componentInstance.AllowCollapse).toBe(true);
        const collapseBtn = Query(fixture, '.ps-collapse-btn') as HTMLButtonElement;
        expect(collapseBtn).not.toBeNull();

        // Escape closes open title menu
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        fixture.detectChanges();
        expect(Query(fixture, '.ps-title-menu')).toBeNull();

        // Re-open and verify clicking outside (e.g. document body) closes menu cleanly
        titleTrigger.click();
        fixture.detectChanges();
        expect(Query(fixture, '.ps-title-menu')).not.toBeNull();
        document.body.click();
        fixture.detectChanges();
        expect(Query(fixture, '.ps-title-menu')).toBeNull();

        // Collapse chevron hides body when clicked
        collapseBtn.click();
        fixture.detectChanges();
        expect(Query(fixture, '.ps-body')).toBeNull();

        // Verify @container query declarations in stylesheet
        const pinnedCss = readFileSync(join(__dirname, 'home-pinned-shortcuts-widget.component.css'), 'utf8');
        expect(pinnedCss).toContain('container-type: inline-size');
        expect(pinnedCss).toContain('container-name: pinned-widget');
        expect(pinnedCss).toContain('@container pinned-widget (max-width: 680px)');
        expect(pinnedCss).toContain('@container pinned-widget (max-width: 420px)');
    });

    it('HomePinnedShortcutsWidgetComponent lets users unpin existing pins via per-card button and Edit Pins mode without nesting interactive controls', async () => {
        const provider = installProvider();
        vi.spyOn(DashboardEngine.Instance, 'IsPermissionConstrained', 'get').mockReturnValue(false);
        vi.spyOn(DashboardEngine.Instance, 'Dashboards', 'get').mockReturnValue([]);

        const pins: HomeAppPinnedItem[] = [
            {
                Id: 'pin-a',
                DisplayName: 'Executive Metrics',
                ResourceType: 'Dashboards',
                Configuration: { dashboardId: 'DASH-A' },
                Sequence: 0,
                PinnedAt: '2026-11-01T00:00:00.000Z',
            },
            {
                Id: 'pin-b',
                DisplayName: 'Pipeline View',
                ResourceType: 'User Views',
                Configuration: { viewId: 'VIEW-B' },
                Sequence: 1,
                PinnedAt: '2026-11-01T00:00:00.000Z',
            },
        ];
        const pins$ = new BehaviorSubject<HomeAppPinnedItem[]>(pins);
        const removePinSpy = vi.fn((pinId: string) => {
            pins$.next(pins$.value.filter(p => p.Id !== pinId));
        });
        const navStub = { OpenDashboard: vi.fn(), OpenView: vi.fn() };

        const fixture = RenderComponentFixture(HomePinnedShortcutsWidgetComponent, {
            imports: [CommonModule, MJAccordionModule, MJButtonDirective, ...HOME_WIDGET_PRIMITIVE_IMPORTS],
            declarations: [HomePinnedShortcutsWidgetComponent],
            providers: [
                {
                    provide: HomeAppPinService,
                    useValue: { Pins$: pins$.asObservable(), LoadPins: vi.fn(async () => undefined), RemovePin: removePinSpy },
                },
                { provide: NavigationService, useValue: navStub },
            ],
            setup: (instance) => {
                instance.Provider = provider;
                instance.Panel = { id: 'home-pinned-shortcuts', title: 'Pinned', partTypeId: '', config: { type: 'Component' } };
            },
        });

        await settle();
        fixture.detectChanges();

        // Unpin button is a sibling inside .ps-card-wrap, NEVER nested inside mj-card.ps-card
        const wraps = QueryAll(fixture, '.ps-card-wrap');
        expect(wraps).toHaveLength(2);
        expect(Query(fixture, 'mj-card.ps-card .ps-unpin-btn')).toBeNull();
        const unpinBtns = QueryAll(fixture, '.ps-card-wrap > .ps-unpin-btn') as HTMLButtonElement[];
        expect(unpinBtns).toHaveLength(2);
        expect(unpinBtns[0].getAttribute('aria-label')).toBe('Unpin Executive Metrics');

        // Enter Edit Pins mode from the Pinned title dropdown
        (Query(fixture, '.ps-title-trigger') as HTMLButtonElement).click();
        fixture.detectChanges();
        const editPinsBtn = Array.from(Query(fixture, '.ps-title-menu')!.querySelectorAll('button'))
            .find(b => b.textContent?.includes('Edit Pins')) as HTMLButtonElement;
        expect(editPinsBtn).toBeDefined();
        editPinsBtn.click();
        fixture.detectChanges();

        expect(fixture.componentInstance.EditPinsMode).toBe(true);
        expect(Query(fixture, '.ps-edit-done-btn')).not.toBeNull();
        expect(QueryAll(fixture, '.ps-card-wrap--editing')).toHaveLength(2);

        // Clicking a card while in Edit Pins mode does not navigate
        (Query(fixture, 'mj-card.ps-card') as HTMLElement).click();
        expect(navStub.OpenDashboard).not.toHaveBeenCalled();

        // Clicking Unpin removes the pin without navigating
        (Query(fixture, '.ps-unpin-btn') as HTMLButtonElement).click();
        fixture.detectChanges();
        expect(removePinSpy).toHaveBeenCalledWith('pin-a');
        expect(navStub.OpenDashboard).not.toHaveBeenCalled();
        expect(QueryAll(fixture, '.ps-card-wrap')).toHaveLength(1);

        // Removing the last pin automatically exits Edit Pins mode and renders the empty state
        (Query(fixture, '.ps-unpin-btn') as HTMLButtonElement).click();
        fixture.detectChanges();
        expect(removePinSpy).toHaveBeenCalledWith('pin-b');
        expect(fixture.componentInstance.EditPinsMode).toBe(false);
        expect(Query(fixture, '.ps-edit-done-btn')).toBeNull();
        expect(Query(fixture, '.ps-empty')).not.toBeNull();
    });

    it('enforces semantic --mj-* design tokens across all Home widget and dashboard CSS files (zero raw color literals)', () => {
        const cssFiles = [
            'home-dashboard.component.css',
            'home-pinned-shortcuts-widget.component.css',
            'home-quick-access-widget.component.css',
            'home-notifications-summary-widget.component.css',
        ];
        for (const file of cssFiles) {
            const css = readFileSync(join(__dirname, file), 'utf8');
            expect(css, `${file} must not contain #hex color literals`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
            expect(css, `${file} must not contain rgb()/rgba() color literals`).not.toMatch(/\brgba?\s*\(/i);
            expect(css, `${file} must not contain hsl()/hsla() color literals`).not.toMatch(/\bhsla?\s*\(/i);
        }
    });
});
