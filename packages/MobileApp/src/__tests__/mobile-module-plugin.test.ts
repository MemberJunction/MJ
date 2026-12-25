import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('expo-router', () => ({
    router: { push: vi.fn(), replace: vi.fn(), back: vi.fn() },
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
    useLocalSearchParams: () => ({}),
}));

import { RegisterClass } from '@memberjunction/global';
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
import { ResolveShellTabPlan } from '@/navigation/tab-resolver';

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
        expect(defaultTabs[0]?.UseBadgeCount?.()).toBeGreaterThan(0);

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
    });

    it('matches deep links for inbox/:threadKey, approval/:id, and BizAppsEvents routes while rejecting traversal and unsafe schemes', () => {
        const registry = MobileModulePluginRegistry.Instance;

        const inboxMatch = registry.MatchDeepLink('memberjunction://inbox/thr-sponsor-renewal');
        expect(inboxMatch).toEqual({
            PluginModuleKey: MJ_INBOX_MODULE_KEY,
            Resolution: {
                Route: '/inbox',
                Params: { threadKey: 'thr-sponsor-renewal' },
                DriverClass: MJ_INBOX_RESOURCE_DRIVER_CLASS,
            },
        });

        const approvalMatch = registry.MatchDeepLink('https://portal.acme.org/approval/appr-summit-av');
        expect(approvalMatch).toEqual({
            PluginModuleKey: MJ_APPROVALS_MODULE_KEY,
            Resolution: {
                Route: '/explorer/record/[id]',
                Params: { id: 'appr-summit-av', entity: 'MJ: Approval Requests' },
            },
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
