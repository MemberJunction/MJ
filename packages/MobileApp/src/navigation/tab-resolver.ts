/**
 * @fileoverview Pure shell tab visibility & plugin tab plan resolver for `app/(tabs)/_layout.tsx`.
 *
 * Honors `extra.mjBrand.capabilities.tabs` AND active `MobileModulePluginRegistry`
 * contributions while preserving the default 4 companion tabs (`home`, `chats`, `apps`, `you`)
 * and their stable `tabBarButtonTestID` values.
 */

import type { MobileTabContribution } from '@/host/BaseMobileModulePlugin';

/** Core companion tab keys owned by built-in Expo Router groups under `app/(tabs)/`. */
export type BuiltInTabKey = 'home' | 'chats' | 'apps' | 'you';

/** Canonical default companion tab list when `extra.mjBrand.capabilities.tabs` is unset. */
export const DEFAULT_COMPANION_TABS: readonly BuiltInTabKey[] = ['home', 'chats', 'apps', 'you'];

/** Stable testIDs preserved for Maestro E2E parity. */
export const BUILT_IN_TAB_TEST_IDS: Readonly<Record<BuiltInTabKey, string>> = {
    home: 'tab-home',
    chats: 'tab-chats',
    apps: 'tab-apps',
    you: 'tab-you',
};

/** Input parameters for {@link ResolveShellTabPlan}. */
export interface ResolveShellTabPlanParams {
    /** Tabs requested by `extra.mjBrand.capabilities.tabs`. */
    readonly BrandTabs?: readonly string[] | null;
    /** Module keys enabled by `extra.mjBrand.capabilities.enabledModules`. */
    readonly EnabledModules?: readonly string[] | null;
    /** Contributed tabs returned by `MobileModulePluginRegistry.GetContributedTabs(...)`. */
    readonly ContributedTabs: readonly MobileTabContribution[];
}

/** Resolved tab visibility plan consumed by `app/(tabs)/_layout.tsx`. */
export interface ResolvedShellTabPlan {
    /** Built-in tab keys that remain visible in the tab bar. */
    readonly VisibleBuiltInTabs: ReadonlySet<BuiltInTabKey>;
    /** Whether the dedicated Inbox companion tab should appear in the tab bar. */
    readonly ShowInboxTab: boolean;
    /** Active plugin-contributed tabs to surface as first-class tabs/routes. */
    readonly ActivePluginTabs: readonly MobileTabContribution[];
    /** Ordered summary of active tab slugs for diagnostics and testing. */
    readonly ActiveTabSlugs: readonly string[];
}

const BUILT_IN_SET = new Set<string>(DEFAULT_COMPANION_TABS);

function isBuiltInTab(slug: string): slug is BuiltInTabKey {
    return BUILT_IN_SET.has(slug);
}

/**
 * Resolves which built-in and plugin-contributed tabs are active for the current
 * brand manifest and module registry state.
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
    // Always guarantee at least Home is visible so a misconfigured manifest cannot produce an empty bar.
    if (visibleBuiltIn.size === 0 && params.ContributedTabs.length === 0) {
        visibleBuiltIn.add('home');
    }

    const activePluginTabs: MobileTabContribution[] = [];
    const includedPluginSlugs = new Set<string>();

    // 1. Honor plugin tabs explicitly named in `capabilities.tabs` in manifest order.
    for (const slug of normalizedBrandTabs) {
        if (isBuiltInTab(slug)) continue;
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

    const activeTabSlugs: string[] = [];
    for (const slug of normalizedBrandTabs) {
        if (isBuiltInTab(slug) && visibleBuiltIn.has(slug)) {
            activeTabSlugs.push(slug);
        } else if (includedPluginSlugs.has(slug)) {
            activeTabSlugs.push(slug);
        }
    }
    for (const tab of activePluginTabs) {
        const slug = tab.RouteSlug.trim().toLowerCase();
        if (!activeTabSlugs.includes(slug)) {
            activeTabSlugs.push(slug);
        }
    }

    return {
        VisibleBuiltInTabs: visibleBuiltIn,
        ShowInboxTab: showInboxTab,
        ActivePluginTabs: activePluginTabs,
        ActiveTabSlugs: activeTabSlugs,
    };
}
