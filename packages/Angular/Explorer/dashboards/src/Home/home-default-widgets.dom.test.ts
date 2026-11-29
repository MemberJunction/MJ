import { afterEach, describe, expect, it, vi } from 'vitest';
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
import { MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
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
        expect(Query(fixture, 'mj-badge.qa-count-pill')?.textContent?.trim()).toBe('1');
        expect(Query(fixture, 'mj-card.qa-app-card mj-row [mjRowLeading]')).not.toBeNull();
        expect(Query(fixture, 'mj-card.qa-app-card mj-row [mjRowContent]')).not.toBeNull();
        expect(Query(fixture, 'mj-card.qa-app-card mj-row [mjRowTrailing] mj-icon')).not.toBeNull();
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

    it('HomePinnedShortcutsWidgetComponent renders pinned summary, filters by kind, and emits upward dashboard navigation', async () => {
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
                DisplayName: 'Open Pipeline',
                ResourceType: 'Queries',
                Configuration: { queryId: 'Q-PIPE' },
                Sequence: 1,
                PinnedAt: '2026-11-01T00:00:00.000Z',
            },
        ];
        const pins$ = new BehaviorSubject<HomeAppPinnedItem[]>(pins);

        const fixture = RenderComponentFixture(HomePinnedShortcutsWidgetComponent, {
            imports: [CommonModule, MJButtonDirective, ...HOME_WIDGET_PRIMITIVE_IMPORTS],
            declarations: [HomePinnedShortcutsWidgetComponent],
            providers: [
                { provide: HomeAppPinService, useValue: { Pins$: pins$.asObservable(), LoadPins: vi.fn(async () => undefined) } },
                { provide: NavigationService, useValue: { OpenDashboard: vi.fn(), OpenQuery: vi.fn() } },
            ],
            setup: (instance) => {
                instance.Provider = provider;
                instance.Panel = { id: 'home-pinned-shortcuts', title: 'Pinned Shortcuts', partTypeId: '', config: { type: 'Component' } };
            },
        });

        await settle();
        fixture.detectChanges();

        expect(fixture.componentInstance.TotalPinCount).toBe(2);
        expect(fixture.componentInstance.DashboardPinCount).toBe(1);
        expect(fixture.componentInstance.GroupCount).toBe(1);
        expect(QueryAll(fixture, 'mj-card.ps-card')).toHaveLength(2);
        expect(QueryAll(fixture, 'mj-badge.ps-metric-pill').length).toBeGreaterThanOrEqual(3);
        expect(Query(fixture, 'mj-card.ps-card mj-row [mjRowLeading]')).not.toBeNull();
        expect(Query(fixture, 'mj-card.ps-card mj-row [mjRowContent] mj-badge')).not.toBeNull();
        expect(Query(fixture, 'mj-card.ps-card mj-row [mjRowTrailing] mj-icon')).not.toBeNull();

        const filterButtons = QueryAll(fixture, '.ps-filter-btn') as HTMLButtonElement[];
        filterButtons[1].click(); // Dashboards only
        fixture.detectChanges();
        expect(QueryAll(fixture, '.ps-card')).toHaveLength(1);

        const navEvents: DashboardNavRequestEvent[] = [];
        fixture.componentInstance.NavigationRequested.subscribe(e => navEvents.push(e));
        (Query(fixture, '.ps-card') as HTMLButtonElement).click();
        expect(navEvents[0].request).toMatchObject({ type: 'OpenDashboard', dashboardId: 'DASH-EXEC' });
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

    it('mounts all three compiled Angular default widgets directly inside real DashboardViewerComponent Card Grid mode', async () => {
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
            imports: [CommonModule, MJEmptyStateComponent, StubLoadingComponent, MJButtonDirective, ...HOME_WIDGET_PRIMITIVE_IMPORTS],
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
            'home-notifications-summary',
        ]);
        expect(QueryAll(fixture, '.card-grid-item')).toHaveLength(3);
        expect(Query(fixture, 'mj-home-pinned-shortcuts-widget')).not.toBeNull();
        expect(Query(fixture, 'mj-home-quick-access-widget')).not.toBeNull();
        expect(Query(fixture, 'mj-home-notifications-summary-widget')).not.toBeNull();
        // Keep unused import check clean
        expect(typeof CompositeKey.FromID).toBe('function');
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
