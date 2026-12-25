import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('expo-router', () => ({
    router: { push: vi.fn(), replace: vi.fn(), back: vi.fn(), navigate: vi.fn() },
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), navigate: vi.fn() }),
    useLocalSearchParams: () => ({}),
    usePathname: () => '/',
}));

import { RegisterClass } from '@memberjunction/global';
import { MJ_APPROVALS_ENTITY_NAME } from '@/components/home/approvals-state';
import { ResolveMobileRouteFromDeepLink } from '@/data/services/notification-deep-link';
import {
    BaseMobileModulePlugin,
    MobileModulePluginRegistry,
    type MobilePluginSessionContext,
} from '@/host/BaseMobileModulePlugin';
import { ResolveMobileResource } from '@/host/BaseMobileResource';
import {
    LoadMJApprovalsMobilePlugin,
    MJ_APPROVALS_MODULE_KEY,
} from '@/host/plugins/MJApprovalsMobilePlugin';
import {
    LoadMJInboxMobilePlugin,
    MJ_INBOX_MODULE_KEY,
    MJ_INBOX_RESOURCE_DRIVER_CLASS,
} from '@/host/plugins/MJInboxMobilePlugin';
import {
    BIZAPPS_EVENTS_MODULE_KEY,
    EVENTS_AGENDA_DRIVER_CLASS,
    EVENTS_BADGE_DRIVER_CLASS,
    EVENTS_CHECKIN_DRIVER_CLASS,
    LoadReferenceEventsMobilePlugin,
} from '@/host/plugins/ReferenceEventsMobilePlugin';
import { MobileInboxStore } from '@/inbox/inbox-store';
import { CreateInitialInboxState } from '@/inbox/inbox-triage-state';
import {
    BuildExpoRouterPathStringForPluginMatch,
    RedirectPluginNativeIntentPath,
} from '@/navigation/plugin-deep-link-matcher';
import {
    ResolveInitialTabRoute,
    ResolveShellTabPlan,
    ResolveTabRoutePath,
} from '@/navigation/tab-resolver';

const sessionReadyCalls: MobilePluginSessionContext[] = [];

@RegisterClass(BaseMobileModulePlugin, 'TestLifecycleProbe')
class TestLifecycleProbePlugin extends BaseMobileModulePlugin {
    public get ModuleKey(): string {
        return 'TestLifecycleProbe';
    }

    public get DisplayName(): string {
        return 'Test Lifecycle Probe';
    }

    public get ApplicationSlug(): string {
        return 'test-probe';
    }

    public override get EnabledByDefault(): boolean {
        return false;
    }

    public override OnSessionReady(ctx: MobilePluginSessionContext): void {
        sessionReadyCalls.push(ctx);
    }
}

@RegisterClass(BaseMobileModulePlugin, 'TestFailingProbe')
class TestFailingProbePlugin extends BaseMobileModulePlugin {
    public get ModuleKey(): string {
        return 'TestFailingProbe';
    }

    public get DisplayName(): string {
        return 'Test Failing Probe';
    }

    public get ApplicationSlug(): string {
        return 'test-failing-probe';
    }

    public override get EnabledByDefault(): boolean {
        return false;
    }

    public override OnSessionReady(): void {
        throw new Error('simulated plugin boot failure');
    }
}

beforeAll(() => {
    LoadMJInboxMobilePlugin();
    LoadMJApprovalsMobilePlugin();
    LoadReferenceEventsMobilePlugin();
    // Keep test probe classes referenced so TypeScript retains them.
    expect(TestLifecycleProbePlugin).toBeDefined();
    expect(TestFailingProbePlugin).toBeDefined();
});

beforeEach(() => {
    MobileInboxStore.Instance.Reset();
});

describe('BaseMobileModulePlugin & MobileModulePluginRegistry', () => {
    it('resolves default companion plugins (MJInbox + MJApprovals) while keeping BizAppsEvents dormant until enabled', () => {
        const registry = MobileModulePluginRegistry.Instance;
        const defaultPlugins = registry.ResolveEnabledPlugins();
        const keys = defaultPlugins.map((p) => p.ModuleKey);

        expect(keys).toContain(MJ_INBOX_MODULE_KEY);
        expect(keys).toContain(MJ_APPROVALS_MODULE_KEY);
        expect(keys).not.toContain(BIZAPPS_EVENTS_MODULE_KEY);

        const defaultTabs = registry.GetContributedTabs();
        expect(defaultTabs.map((t) => t.RouteSlug)).toEqual(['inbox']);
        expect(defaultTabs[0]?.ResourceDriverClass).toBe(MJ_INBOX_RESOURCE_DRIVER_CLASS);
        // Live store starts at 0 unread (zero hardcoded sample messages in production)
        expect(MobileInboxStore.Instance.GetUnreadCount()).toBe(0);
        MobileInboxStore.Instance.SetSnapshotForTesting({
            Available: true,
            Loaded: true,
            State: CreateInitialInboxState({
                Threads: [
                    {
                        ThreadKey: 'notif-1',
                        Subject: 'Test',
                        Preview: 'Preview',
                        SenderName: 'System',
                        Channel: 'in-app',
                        ReceivedLabel: '1m',
                        IsUnread: true,
                        IsShared: false,
                        IsExternal: false,
                        LinkedEntities: [],
                    },
                ],
            }),
        });
        expect(MobileInboxStore.Instance.GetUnreadCount()).toBe(1);

        const defaultCards = registry.GetContributedHomeCards();
        expect(defaultCards.map((c) => c.CardID)).toEqual(['mj-pending-approvals']);
    });

    it('swaps tabs, home cards, resources, and deep links cleanly when BrandManifest enables BizAppsEvents (ICF Summit 2027)', () => {
        const registry = MobileModulePluginRegistry.Instance;
        const enabledModules = [BIZAPPS_EVENTS_MODULE_KEY];
        const plugins = registry.ResolveEnabledPlugins(enabledModules);
        expect(plugins.map((p) => p.ModuleKey)).toEqual([BIZAPPS_EVENTS_MODULE_KEY]);

        const eventTabs = registry.GetContributedTabs(enabledModules);
        expect(eventTabs.map((t) => ({ Slug: t.RouteSlug, Label: t.Label, Driver: t.ResourceDriverClass }))).toEqual([
            { Slug: 'events-agenda', Label: 'Agenda', Driver: EVENTS_AGENDA_DRIVER_CLASS },
            { Slug: 'events-badge', Label: 'Badge', Driver: EVENTS_BADGE_DRIVER_CLASS },
            { Slug: 'events-checkin', Label: 'Check-In', Driver: EVENTS_CHECKIN_DRIVER_CLASS },
        ]);

        // Every contributed driver resolves through BaseMobileResource ClassFactory!
        expect(ResolveMobileResource(EVENTS_AGENDA_DRIVER_CLASS)?.Title).toBe('Summit Agenda');
        expect(ResolveMobileResource(EVENTS_BADGE_DRIVER_CLASS)?.Title).toBe('Badge QR');
        expect(ResolveMobileResource(EVENTS_CHECKIN_DRIVER_CLASS)?.Title).toBe('Check-In');
        expect(ResolveMobileResource(MJ_INBOX_RESOURCE_DRIVER_CLASS)?.Title).toBe('Inbox');

        // Shell tab plan swaps tabs cleanly with zero edits to shell chrome
        const eventsPlan = ResolveShellTabPlan({
            BrandTabs: ['home', 'events-agenda', 'events-badge', 'events-checkin', 'you'],
            EnabledModules: enabledModules,
            ContributedTabs: eventTabs,
        });
        expect(Array.from(eventsPlan.VisibleBuiltInTabs).sort()).toEqual(['home', 'you']);
        expect(eventsPlan.ShowInboxTab).toBe(false);
        expect(eventsPlan.ActivePluginTabs.map((t) => t.RouteSlug)).toEqual([
            'events-agenda',
            'events-badge',
            'events-checkin',
        ]);
        expect(eventsPlan.ActiveTabSlugs).toEqual([
            'home',
            'events-agenda',
            'events-badge',
            'events-checkin',
            'you',
        ]);
        expect(eventsPlan.OrderedTabs.map((t) => ({ Slug: t.Slug, TestID: t.TestID, Label: t.Label }))).toEqual([
            { Slug: 'home', TestID: 'tab-home', Label: 'Home' },
            { Slug: 'events-agenda', TestID: 'tab-events-agenda', Label: 'Agenda' },
            { Slug: 'events-badge', TestID: 'tab-events-badge', Label: 'Badge' },
            { Slug: 'events-checkin', TestID: 'tab-events-checkin', Label: 'Check-In' },
            { Slug: 'you', TestID: 'tab-you', Label: 'You' },
        ]);

        // Companion 5-tab manifest with inbox enabled
        const companionFiveTabs = ResolveShellTabPlan({
            BrandTabs: ['home', 'inbox', 'chats', 'apps', 'you'],
            EnabledModules: null,
            ContributedTabs: registry.GetContributedTabs(),
        });
        expect(companionFiveTabs.ShowInboxTab).toBe(true);
        expect(companionFiveTabs.ActiveTabSlugs).toEqual(['home', 'inbox', 'chats', 'apps', 'you']);

        // Default 4-tab companion manifest keeps inbox out of tab bar (still reachable from Home)
        const companionFourTabs = ResolveShellTabPlan({
            BrandTabs: ['home', 'chats', 'apps', 'you'],
            EnabledModules: null,
            ContributedTabs: registry.GetContributedTabs(),
        });
        expect(companionFourTabs.ShowInboxTab).toBe(false);
        expect(companionFourTabs.ActiveTabSlugs).toEqual(['home', 'chats', 'apps', 'you']);

        // Schema-valid manifest `tabs: ['home', 'you']` + `enabledModules: ['BizAppsEvents']`
        // merges auto-activated plugin tabs by `Order` cleanly before `you` (F-4)
        const schemaValidEventsPlan = ResolveShellTabPlan({
            BrandTabs: ['home', 'you'],
            EnabledModules: [BIZAPPS_EVENTS_MODULE_KEY],
            ContributedTabs: eventTabs,
        });
        expect(schemaValidEventsPlan.ActiveTabSlugs).toEqual([
            'home',
            'events-agenda',
            'events-badge',
            'events-checkin',
            'you',
        ]);

        // Auto-activated plugin with Order 45 merges between built-in `chats` (40) and `apps` (50)
        const midOrderPlan = ResolveShellTabPlan({
            BrandTabs: ['home', 'chats', 'apps', 'you'],
            EnabledModules: ['CustomMidOrder'],
            ContributedTabs: [
                {
                    RouteSlug: 'mid-tab',
                    Label: 'Mid',
                    Icon: 'Sparkle',
                    Order: 45,
                    ResourceDriverClass: 'MidResource',
                },
            ],
        });
        expect(midOrderPlan.ActiveTabSlugs).toEqual(['home', 'chats', 'mid-tab', 'apps', 'you']);
    });

    it('maps schema-valid dashboards, explorer, and artifacts tabs cleanly and applies Home fallback after computing final OrderedTabs (Cycle 2 F-3)', () => {
        const registry = MobileModulePluginRegistry.Instance;
        const defaultContributed = registry.GetContributedTabs(); // includes default MJInbox contribution

        // 1. ['dashboards', 'explorer'] with default Inbox contribution -> maps to /explorer/dashboards & /explorer (never empty!)
        const dashboardsExplorerPlan = ResolveShellTabPlan({
            BrandTabs: ['dashboards', 'explorer'],
            EnabledModules: null,
            ContributedTabs: defaultContributed,
        });
        expect(dashboardsExplorerPlan.ActiveTabSlugs).toEqual(['dashboards', 'explorer']);
        expect(dashboardsExplorerPlan.OrderedTabs.map(ResolveTabRoutePath)).toEqual([
            '/explorer/dashboards',
            '/explorer',
        ]);
        expect(ResolveInitialTabRoute(dashboardsExplorerPlan)).toBe('/explorer/dashboards');

        // 2. ['explorer', 'you'] with default Inbox contribution -> initial route is /explorer (NOT /profile!)
        const explorerYouPlan = ResolveShellTabPlan({
            BrandTabs: ['explorer', 'you'],
            EnabledModules: null,
            ContributedTabs: defaultContributed,
        });
        expect(explorerYouPlan.ActiveTabSlugs).toEqual(['explorer', 'you']);
        expect(explorerYouPlan.OrderedTabs.map(ResolveTabRoutePath)).toEqual([
            '/explorer',
            '/profile',
        ]);
        expect(ResolveInitialTabRoute(explorerYouPlan)).toBe('/explorer');

        // 3. ['home', 'explorer', 'dashboards', 'artifacts', 'you'] -> preserves all 5 schema-valid tabs in order
        const fullSchemaPlan = ResolveShellTabPlan({
            BrandTabs: ['home', 'explorer', 'dashboards', 'artifacts', 'you'],
            EnabledModules: null,
            ContributedTabs: defaultContributed,
        });
        expect(fullSchemaPlan.ActiveTabSlugs).toEqual([
            'home',
            'explorer',
            'dashboards',
            'artifacts',
            'you',
        ]);
        expect(fullSchemaPlan.OrderedTabs.map(ResolveTabRoutePath)).toEqual([
            '/',
            '/explorer',
            '/explorer/dashboards',
            '/artifacts',
            '/profile',
        ]);

        // 4. Profile-only ['you'] with default Inbox contribution (no content tab) -> Home fallback prepends 'home'
        const profileOnlyPlan = ResolveShellTabPlan({
            BrandTabs: ['you'],
            EnabledModules: null,
            ContributedTabs: defaultContributed,
        });
        expect(profileOnlyPlan.ActiveTabSlugs).toEqual(['home', 'you']);
        expect(profileOnlyPlan.VisibleBuiltInTabs.has('home')).toBe(true);
        expect(ResolveInitialTabRoute(profileOnlyPlan)).toBe('/');

        // 5. Completely unrecognized tabs with default Inbox contribution -> Home fallback produces ['home'] (never empty!)
        const unknownTabsPlan = ResolveShellTabPlan({
            BrandTabs: ['nonexistent-tab'],
            EnabledModules: null,
            ContributedTabs: defaultContributed,
        });
        expect(unknownTabsPlan.ActiveTabSlugs).toEqual(['home']);
        expect(ResolveInitialTabRoute(unknownTabsPlan)).toBe('/');
    });

    it('matches deep links for inbox/:threadKey, approval/:id (real MJ: AI Agent Requests entity), and BizAppsEvents routes while rejecting traversal and unsafe schemes', () => {
        const registry = MobileModulePluginRegistry.Instance;

        const inboxMatch = registry.MatchDeepLink('memberjunction://inbox/thr-123');
        expect(inboxMatch).toEqual({
            PluginModuleKey: MJ_INBOX_MODULE_KEY,
            Resolution: {
                Route: '/inbox',
                Params: { threadKey: 'thr-123' },
                DriverClass: MJ_INBOX_RESOURCE_DRIVER_CLASS,
            },
        });
        expect(BuildExpoRouterPathStringForPluginMatch(inboxMatch!)).toBe('/inbox?threadKey=thr-123');

        const approvalMatch = registry.MatchDeepLink('https://portal.acme.org/approval/req-42');
        expect(approvalMatch).toEqual({
            PluginModuleKey: MJ_APPROVALS_MODULE_KEY,
            Resolution: {
                Route: '/explorer/record/[id]',
                Params: { id: 'req-42', entity: MJ_APPROVALS_ENTITY_NAME },
            },
        });
        expect(MJ_APPROVALS_ENTITY_NAME).toBe('MJ: AI Agent Requests');
        expect(RedirectPluginNativeIntentPath('memberjunction://approval/req-42')).toBe(
            '/explorer/record/req-42?entity=MJ%3A%20AI%20Agent%20Requests',
        );

        // Notification deep-link resolver consults plugin registry respecting enabledModules
        const notifApproval = ResolveMobileRouteFromDeepLink({ Route: '/approval/req-42' });
        expect(notifApproval).toEqual({
            IsPluginRoute: true,
            Pathname: '/explorer/record/[id]',
            Params: { id: 'req-42', entity: 'MJ: AI Agent Requests' },
        });
        expect(
            ResolveMobileRouteFromDeepLink({ Route: '/events/session/icf-keynote-01' }, null),
        ).toBeNull();
        expect(
            ResolveMobileRouteFromDeepLink(
                { Route: '/events/session/icf-keynote-01' },
                [BIZAPPS_EVENTS_MODULE_KEY],
            ),
        ).toEqual({
            IsPluginRoute: true,
            Pathname: '/plugin/[slug]',
            Params: { slug: 'events-agenda', sessionId: 'icf-keynote-01' },
        });

        // Events deep links are inactive in companion mode and active when BizAppsEvents is enabled
        expect(registry.MatchDeepLink('morecheese://events/session/icf-keynote-01')).toBeNull();
        const eventSessionMatch = registry.MatchDeepLink('morecheese://events/session/icf-keynote-01', [
            BIZAPPS_EVENTS_MODULE_KEY,
        ]);
        expect(eventSessionMatch?.PluginModuleKey).toBe(BIZAPPS_EVENTS_MODULE_KEY);
        expect(eventSessionMatch?.Resolution.Params).toEqual({
            slug: 'events-agenda',
            sessionId: 'icf-keynote-01',
        });
        expect(
            RedirectPluginNativeIntentPath('morecheese://events/session/icf-keynote-01', [
                BIZAPPS_EVENTS_MODULE_KEY,
            ]),
        ).toBe('/plugin/events-agenda?sessionId=icf-keynote-01');

        const badgeMatch = registry.MatchDeepLink('/events/badge', [BIZAPPS_EVENTS_MODULE_KEY]);
        expect(badgeMatch?.Resolution.DriverClass).toBe(EVENTS_BADGE_DRIVER_CLASS);

        // Security: reject traversal and unsafe schemes fail-closed
        expect(registry.MatchDeepLink('javascript:alert(1)')).toBeNull();
        expect(registry.MatchDeepLink('memberjunction://inbox/..%2Fsecrets')).toBeNull();
        expect(registry.MatchDeepLink('/inbox/../admin')).toBeNull();
    });

    it('invokes OnSessionReady across enabled plugins and isolates plugin failures', async () => {
        sessionReadyCalls.length = 0;
        const ctx: MobilePluginSessionContext = {
            UserID: 'user-42',
            UserDisplayName: 'Matt',
            BrandSlug: 'acme-hub',
            BrandDisplayName: 'Acme Hub',
            ActiveServerUrl: 'https://api.acme.org/graphql',
            EnabledModules: ['TestFailingProbe', 'TestLifecycleProbe'],
        };

        await expect(MobileModulePluginRegistry.Instance.NotifySessionReady(ctx)).resolves.toBeUndefined();
        expect(sessionReadyCalls).toHaveLength(1);
        expect(sessionReadyCalls[0]?.BrandSlug).toBe('acme-hub');
    });
});
