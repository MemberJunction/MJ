/**
 * @fileoverview Pure shell tab visibility & plugin tab plan resolver for `app/(tabs)/_layout.tsx`.
 *
 * Honors `extra.mjBrand.capabilities.tabs` AND active `MobileModulePluginRegistry`
 * contributions while preserving the default 4 companion tabs (`home`, `chats`, `apps`, `you`)
 * and their stable `tabBarButtonTestID` values.
 */

import type { MobileTabContribution, MobileTabIconName } from '@/host/BaseMobileModulePlugin';

/** Core companion tab keys owned by built-in Expo Router groups under `app/(tabs)/`. */
export type BuiltInTabKey = 'home' | 'chats' | 'apps' | 'you';

/** Expo Router tab group folder names for the four built-in companion tabs. */
export type BuiltInTabGroupName = '(home)' | '(chats)' | '(apps)' | '(you)';

/** Canonical default companion tab list when `extra.mjBrand.capabilities.tabs` is unset. */
export const DEFAULT_COMPANION_TABS: readonly BuiltInTabKey[] = ['home', 'chats', 'apps', 'you'];

/** Stable testIDs preserved for Maestro E2E parity. */
export const BUILT_IN_TAB_TEST_IDS: Readonly<Record<BuiltInTabKey, string>> = {
    home: 'tab-home',
    chats: 'tab-chats',
    apps: 'tab-apps',
    you: 'tab-you',
};

const BUILT_IN_TAB_METADATA: Readonly<
    Record<
        BuiltInTabKey,
        {
            readonly Label: string;
            readonly Icon: MobileTabIconName;
            readonly GroupName: BuiltInTabGroupName;
            readonly Order: number;
        }
    >
> = {
    home: { Label: 'Home', Icon: 'Home', GroupName: '(home)', Order: 0 },
    chats: { Label: 'Chats', Icon: 'MessageSquare', GroupName: '(chats)', Order: 40 },
    apps: { Label: 'Apps', Icon: 'Grid', GroupName: '(apps)', Order: 50 },
    you: { Label: 'You', Icon: 'User', GroupName: '(you)', Order: 100 },
};

/** Schema-valid built-in sub-route tabs hosted inside `(home)`. */
export type BuiltInRouteTabKey = 'explorer' | 'dashboards' | 'artifacts';

const BUILT_IN_ROUTE_TAB_METADATA: Readonly<
    Record<
        BuiltInRouteTabKey,
        {
            readonly Label: string;
            readonly Icon: MobileTabIconName;
            readonly RoutePath: string;
            readonly TestID: string;
            readonly Order: number;
        }
    >
> = {
    explorer: {
        Label: 'Explorer',
        Icon: 'Database',
        RoutePath: '/explorer',
        TestID: 'tab-explorer',
        Order: 60,
    },
    dashboards: {
        Label: 'Dashboards',
        Icon: 'Sparkle',
        RoutePath: '/explorer/dashboards',
        TestID: 'tab-dashboards',
        Order: 65,
    },
    artifacts: {
        Label: 'Artifacts',
        Icon: 'FileText',
        RoutePath: '/artifacts',
        TestID: 'tab-artifacts',
        Order: 70,
    },
};

/** One rendered tab entry in exact manifest / plugin order consumed by `MobileShellTabBar`. */
export interface ResolvedShellTabItem {
    readonly Kind: 'built-in' | 'route' | 'plugin';
    readonly Slug: string;
    readonly Label: string;
    readonly Icon: MobileTabIconName;
    readonly TestID: string;
    readonly BuiltInGroupName?: BuiltInTabGroupName;
    /** Target Expo Router path for schema-valid built-in route tabs (`explorer`, `dashboards`, `artifacts`). */
    readonly RoutePath?: string;
    readonly PluginContribution?: MobileTabContribution;
}

/** Input parameters for {@link ResolveShellTabPlan}. */
export interface ResolveShellTabPlanParams {
    /** Tabs requested by `extra.mjBrand.capabilities.tabs`. */
    readonly BrandTabs?: readonly string[] | null;
    /** Module keys enabled by `extra.mjBrand.capabilities.enabledModules`. */
    readonly EnabledModules?: readonly string[] | null;
    /** Contributed tabs returned by `MobileModulePluginRegistry.GetContributedTabs(...)`. */
    readonly ContributedTabs: readonly MobileTabContribution[];
}

/** Resolved tab visibility plan consumed by `app/(tabs)/_layout.tsx` and `MobileShellTabBar`. */
export interface ResolvedShellTabPlan {
    /** Built-in tab keys that remain visible in the tab bar. */
    readonly VisibleBuiltInTabs: ReadonlySet<BuiltInTabKey>;
    /** Whether the dedicated Inbox companion tab should appear in the tab bar. */
    readonly ShowInboxTab: boolean;
    /** Active plugin-contributed tabs to surface as first-class tabs/routes. */
    readonly ActivePluginTabs: readonly MobileTabContribution[];
    /** Ordered summary of active tab slugs for diagnostics and testing. */
    readonly ActiveTabSlugs: readonly string[];
    /** Complete ordered tab descriptors rendered by the shell tab bar. */
    readonly OrderedTabs: readonly ResolvedShellTabItem[];
}

const BUILT_IN_SET = new Set<string>(DEFAULT_COMPANION_TABS);
const BUILT_IN_ROUTE_SET = new Set<string>(Object.keys(BUILT_IN_ROUTE_TAB_METADATA));

function isBuiltInTab(slug: string): slug is BuiltInTabKey {
    return BUILT_IN_SET.has(slug);
}

function isBuiltInRouteTab(slug: string): slug is BuiltInRouteTabKey {
    return BUILT_IN_ROUTE_SET.has(slug);
}

/**
 * Resolves which built-in, built-in route (`explorer`, `dashboards`, `artifacts`), and
 * plugin-contributed tabs are active for the current brand manifest and module registry state,
 * preserving exact manifest ordering.
 *
 * After computing the final `OrderedTabs`, guarantees at least one content tab by falling back
 * to `'home'` whenever `OrderedTabs` would otherwise be empty or Profile-only (`['you']`).
 */
export function ResolveShellTabPlan(params: ResolveShellTabPlanParams): ResolvedShellTabPlan {
    const normalizedBrandTabs = (params.BrandTabs && params.BrandTabs.length > 0
        ? params.BrandTabs
        : DEFAULT_COMPANION_TABS
    ).map((t) => t.trim().toLowerCase()).filter(Boolean);

    const brandTabSet = new Set<string>(normalizedBrandTabs);
    const hasExplicitModules = Array.isArray(params.EnabledModules) && params.EnabledModules.length > 0;
    const contributedBySlug = new Map<string, MobileTabContribution>(
        params.ContributedTabs.map((tab) => [tab.RouteSlug.trim().toLowerCase(), tab]),
    );

    const visibleBuiltIn = new Set<BuiltInTabKey>();
    for (const key of DEFAULT_COMPANION_TABS) {
        if (brandTabSet.has(key)) {
            visibleBuiltIn.add(key);
        }
    }

    const activePluginTabs: MobileTabContribution[] = [];
    const includedPluginSlugs = new Set<string>();

    // 1. Honor plugin tabs explicitly named in `capabilities.tabs` in manifest order.
    for (const slug of normalizedBrandTabs) {
        if (isBuiltInTab(slug) || isBuiltInRouteTab(slug)) continue;
        const contributed = contributedBySlug.get(slug);
        if (contributed && !includedPluginSlugs.has(slug)) {
            includedPluginSlugs.add(slug);
            activePluginTabs.push(contributed);
        }
    }

    // 2. When explicit OpenApp modules are enabled (e.g. `BizAppsEvents`), also activate
    //    contributed non-inbox plugin tabs automatically without requiring manual shell edits.
    if (hasExplicitModules) {
        for (const tab of params.ContributedTabs) {
            const slug = tab.RouteSlug.trim().toLowerCase();
            if (slug === 'inbox' || includedPluginSlugs.has(slug)) continue;
            includedPluginSlugs.add(slug);
            activePluginTabs.push(tab);
        }
    }

    const showInboxTab = includedPluginSlugs.has('inbox');

    const orderedEntries: Array<{ readonly Item: ResolvedShellTabItem; readonly Order: number }> = [];
    const seenSlugs = new Set<string>();

    const buildItemForSlug = (
        slug: string,
    ): { readonly Item: ResolvedShellTabItem; readonly Order: number } | null => {
        if (isBuiltInTab(slug) && visibleBuiltIn.has(slug)) {
            const meta = BUILT_IN_TAB_METADATA[slug];
            return {
                Order: meta.Order,
                Item: {
                    Kind: 'built-in',
                    Slug: slug,
                    Label: meta.Label,
                    Icon: meta.Icon,
                    TestID: BUILT_IN_TAB_TEST_IDS[slug],
                    BuiltInGroupName: meta.GroupName,
                },
            };
        }
        if (isBuiltInRouteTab(slug)) {
            const meta = BUILT_IN_ROUTE_TAB_METADATA[slug];
            return {
                Order: meta.Order,
                Item: {
                    Kind: 'route',
                    Slug: slug,
                    Label: meta.Label,
                    Icon: meta.Icon,
                    TestID: meta.TestID,
                    RoutePath: meta.RoutePath,
                },
            };
        }
        if (includedPluginSlugs.has(slug)) {
            const contribution = contributedBySlug.get(slug);
            if (!contribution) return null;
            return {
                Order: contribution.Order,
                Item: {
                    Kind: 'plugin',
                    Slug: slug,
                    Label: contribution.Label,
                    Icon: contribution.Icon,
                    TestID: `tab-${slug}`,
                    PluginContribution: contribution,
                },
            };
        }
        return null;
    };

    const appendExplicitSlug = (slug: string) => {
        if (seenSlugs.has(slug)) return;
        const entry = buildItemForSlug(slug);
        if (!entry) return;
        seenSlugs.add(slug);
        orderedEntries.push(entry);
    };

    for (const slug of normalizedBrandTabs) {
        appendExplicitSlug(slug);
    }

    // Merge auto-activated plugin tabs (e.g. `BizAppsEvents` with schema-valid `tabs: ['home', 'you']`)
    // by `Order` relative to built-in tab default orders so plugin tabs position naturally before `you`.
    const autoActivatedPlugins = activePluginTabs
        .filter((tab) => !seenSlugs.has(tab.RouteSlug.trim().toLowerCase()))
        .sort((a, b) => a.Order - b.Order || a.RouteSlug.localeCompare(b.RouteSlug));

    for (const tab of autoActivatedPlugins) {
        const slug = tab.RouteSlug.trim().toLowerCase();
        const entry = buildItemForSlug(slug);
        if (!entry) continue;
        seenSlugs.add(slug);
        const insertIndex = orderedEntries.findIndex((existing) => existing.Order > entry.Order);
        if (insertIndex === -1) {
            orderedEntries.push(entry);
        } else {
            orderedEntries.splice(insertIndex, 0, entry);
        }
    }

    // Apply Home fallback AFTER computing the final OrderedTabs whenever the tab bar would
    // otherwise be empty or contain no content tab (e.g. Profile-only `['you']` with no plugins).
    const hasContentTab = orderedEntries.some((entry) => entry.Item.Slug !== 'you');
    if (orderedEntries.length === 0 || !hasContentTab) {
        visibleBuiltIn.add('home');
        if (!seenSlugs.has('home')) {
            const homeEntry = buildItemForSlug('home');
            if (homeEntry) {
                seenSlugs.add('home');
                orderedEntries.unshift(homeEntry);
            }
        }
    }

    const orderedTabs = orderedEntries.map((e) => e.Item);
    const activeTabSlugs = orderedTabs.map((t) => t.Slug);

    return {
        VisibleBuiltInTabs: visibleBuiltIn,
        ShowInboxTab: showInboxTab,
        ActivePluginTabs: activePluginTabs,
        ActiveTabSlugs: activeTabSlugs,
        OrderedTabs: orderedTabs,
    };
}

const ROUTE_GROUP_TO_SLUG: Readonly<Record<string, string>> = {
    '(home)': 'home',
    '(inbox)': 'inbox',
    '(chats)': 'chats',
    '(apps)': 'apps',
    '(you)': 'you',
};

const BUILT_IN_SLUG_TO_ROUTE_PATH: Readonly<Record<BuiltInTabKey, string>> = {
    home: '/',
    chats: '/conversations',
    apps: '/apps',
    you: '/profile',
};

/** Returns the Expo Router path string for one resolved tab item. */
export function ResolveTabRoutePath(item: ResolvedShellTabItem): string {
    if (item.Kind === 'built-in' && isBuiltInTab(item.Slug)) {
        return BUILT_IN_SLUG_TO_ROUTE_PATH[item.Slug];
    }
    if (item.Kind === 'route' && item.RoutePath) {
        return item.RoutePath;
    }
    if (item.Slug === 'inbox') {
        return '/inbox';
    }
    return `/plugin/${encodeURIComponent(item.Slug)}`;
}

/**
 * Resolves the initial / post-login route from the FIRST visible entry in
 * {@link ResolvedShellTabPlan.OrderedTabs}, so branded tab lists control where the app lands
 * and never drop the user onto a hidden tab.
 */
export function ResolveInitialTabRoute(plan: ResolvedShellTabPlan): string {
    const first = plan.OrderedTabs[0];
    if (!first) {
        return '/';
    }
    return ResolveTabRoutePath(first);
}

/**
 * Resolves the initial Expo Router `<Tabs initialRouteName>` group from
 * {@link ResolvedShellTabPlan.OrderedTabs}[0].
 */
export function ResolveInitialTabGroupName(plan: ResolvedShellTabPlan): string {
    const first = plan.OrderedTabs[0];
    if (!first) {
        return '(home)';
    }
    if (first.Kind === 'built-in' && first.BuiltInGroupName) {
        return first.BuiltInGroupName;
    }
    if (first.Kind === 'route') {
        return '(home)';
    }
    if (first.Slug === 'inbox') {
        return '(inbox)';
    }
    return '(plugins)';
}

/**
 * Resolves the default plugin slug for the `(plugins)` tab stack (`plugin/[slug]`)
 * preferring `OrderedTabs[0]` when it is a hosted plugin tab and falling back to the
 * first non-inbox plugin tab in `OrderedTabs`.
 */
export function ResolveInitialPluginSlug(plan: ResolvedShellTabPlan): string | undefined {
    const first = plan.OrderedTabs[0];
    if (first?.Kind === 'plugin' && first.Slug !== 'inbox') {
        return first.Slug;
    }
    const firstPlugin = plan.OrderedTabs.find((tab) => tab.Kind === 'plugin' && tab.Slug !== 'inbox');
    return firstPlugin?.Slug;
}

function inferBuiltInSlugFromPathname(pathname: string): string | null {
    if (pathname === '/' || pathname.startsWith('/explorer') || pathname.startsWith('/artifact')) {
        return 'home';
    }
    if (pathname === '/conversations' || pathname.startsWith('/chat/')) {
        return 'chats';
    }
    if (pathname === '/apps' || pathname.startsWith('/app/')) {
        return 'apps';
    }
    if (pathname === '/profile' || pathname.startsWith('/settings')) {
        return 'you';
    }
    return null;
}

/**
 * Determines which tab slug should display as active given the current React Navigation
 * focused tab group name and Expo Router pathname (including `/plugin/[slug]` routes).
 * Returns `null` (highlighting NO tab) whenever the focused route belongs to no visible tab.
 */
export function ResolveActiveTabSlug(params: {
    readonly FocusedRouteName?: string | null;
    readonly Pathname?: string | null;
    readonly OrderedTabs: readonly ResolvedShellTabItem[];
}): string | null {
    const allowedSlugs = new Set(params.OrderedTabs.map((t) => t.Slug));
    const pathname = (params.Pathname ?? '').trim().toLowerCase();

    const pluginMatch = /^\/plugin\/([^/?#]+)/.exec(pathname);
    if (pluginMatch?.[1]) {
        let decodedSlug = pluginMatch[1];
        try {
            decodedSlug = decodeURIComponent(pluginMatch[1]).trim().toLowerCase();
        } catch {
            // Keep raw slug on malformed percent-encoding
        }
        return allowedSlugs.has(decodedSlug) ? decodedSlug : null;
    }

    if (pathname === '/inbox' || pathname.startsWith('/inbox/')) {
        if (allowedSlugs.has('inbox')) return 'inbox';
        return allowedSlugs.has('home') ? 'home' : null;
    }

    if (
        (pathname === '/explorer/dashboards' || pathname.startsWith('/explorer/dashboard/')) &&
        allowedSlugs.has('dashboards')
    ) {
        return 'dashboards';
    }

    if (pathname === '/explorer' || pathname.startsWith('/explorer/')) {
        if (allowedSlugs.has('explorer')) return 'explorer';
        if (allowedSlugs.has('apps')) return 'apps';
    }

    if (
        (pathname === '/artifacts' ||
            pathname.startsWith('/artifacts/') ||
            pathname.startsWith('/artifact/')) &&
        allowedSlugs.has('artifacts')
    ) {
        return 'artifacts';
    }

    if (params.FocusedRouteName) {
        if (params.FocusedRouteName === '(plugins)') {
            return null;
        }
        const fromGroup = ROUTE_GROUP_TO_SLUG[params.FocusedRouteName];
        return fromGroup && allowedSlugs.has(fromGroup) ? fromGroup : null;
    }

    const fromPath = inferBuiltInSlugFromPathname(pathname);
    return fromPath && allowedSlugs.has(fromPath) ? fromPath : null;
}
