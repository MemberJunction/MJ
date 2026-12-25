/**
 * @fileoverview Render-level regression tests for `app/(tabs)/_layout.tsx` and
 * `MobileShellTabBar` proving that EVERY active plugin tab contribution reaches the
 * bottom tab bar with its Label, Icon, UseBadgeCount, testID, and manifest order,
 * while omitted built-in tabs are hidden and taps route cleanly to `/plugin/[slug]`.
 */

import { Fragment, isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const routerMocks = vi.hoisted(() => ({
    push: vi.fn(),
    replace: vi.fn(),
    navigate: vi.fn(),
    back: vi.fn(),
    pathname: '/',
}));

const brandState = vi.hoisted(() => ({
    rawMjBrand: undefined as Record<string, unknown> | undefined,
}));

const tabsCapture = vi.hoisted(() => ({
    lastTabBar: null as ((props: { state: { index: number; routes: Array<{ key: string; name: string }> }; navigation: { emit: ReturnType<typeof vi.fn>; navigate: ReturnType<typeof vi.fn> } }) => ReactNode) | null,
    screens: [] as Array<{ name: string; options?: Record<string, unknown> }>,
}));

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 20, left: 0 }),
    SafeAreaView: 'SafeAreaView',
}));

vi.mock('expo-constants', () => ({
    default: {
        get expoConfig() {
            return { extra: brandState.rawMjBrand ? { mjBrand: brandState.rawMjBrand } : {} };
        },
    },
}));

vi.mock('expo-router', () => {
    const TabsScreen = (props: { name: string; options?: Record<string, unknown> }) => {
        tabsCapture.screens.push(props);
        return null;
    };
    const Tabs = (props: {
        tabBar?: typeof tabsCapture.lastTabBar;
        children?: ReactNode;
    }) => {
        tabsCapture.lastTabBar = props.tabBar ?? null;
        return props.children ?? null;
    };
    (Tabs as unknown as { Screen: typeof TabsScreen }).Screen = TabsScreen;
    return {
        Tabs,
        router: {
            push: routerMocks.push,
            replace: routerMocks.replace,
            navigate: routerMocks.navigate,
            back: routerMocks.back,
        },
        usePathname: () => routerMocks.pathname,
    };
});

vi.mock('react', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react')>();
    return {
        ...actual,
        useState<T>(initial: T | (() => T)) {
            const val = typeof initial === 'function' ? (initial as () => T)() : initial;
            return [val, vi.fn()] as const;
        },
        useMemo<T>(factory: () => T) {
            return factory();
        },
        useCallback<T extends (...args: never[]) => unknown>(fn: T) {
            return fn;
        },
        useEffect() {
            /* no-op in pure render tree test */
        },
        useSyncExternalStore<T>(_subscribe: unknown, getSnapshot: () => T) {
            return getSnapshot();
        },
    };
});

import { RegisterClass } from '@memberjunction/global';
import {
    BaseMobileModulePlugin,
    type MobileTabContribution,
} from '@/host/BaseMobileModulePlugin';
import { LoadMJInboxMobilePlugin } from '@/host/plugins/MJInboxMobilePlugin';
import {
    BIZAPPS_EVENTS_MODULE_KEY,
    LoadReferenceEventsMobilePlugin,
} from '@/host/plugins/ReferenceEventsMobilePlugin';
import { MobileInboxStore } from '@/inbox/inbox-store';
import { CreateInitialInboxState } from '@/inbox/inbox-triage-state';
import TabsLayout from '../../app/(tabs)/_layout';

@RegisterClass(BaseMobileModulePlugin, 'CustomOrdersPlugin')
class CustomOrdersMobilePlugin extends BaseMobileModulePlugin {
    public get ModuleKey(): string {
        return 'CustomOrdersPlugin';
    }
    public get DisplayName(): string {
        return 'Orders';
    }
    public get ApplicationSlug(): string {
        return 'custom-orders';
    }
    public override get EnabledByDefault(): boolean {
        return false;
    }
    public override get TabContributions(): readonly MobileTabContribution[] {
        return [
            {
                RouteSlug: 'custom-orders',
                Label: 'Orders',
                Icon: 'Sparkle',
                Order: 25,
                UseBadgeCount: () => 7,
                ResourceDriverClass: 'CustomOrdersResource',
            },
        ];
    }
}

interface TreeNode {
    type: string;
    props: Record<string, unknown>;
    children: Array<TreeNode | string>;
}

function expandElement(node: ReactNode): Array<TreeNode | string> {
    if (node === null || node === undefined || typeof node === 'boolean') return [];
    if (typeof node === 'string' || typeof node === 'number') return [String(node)];
    if (Array.isArray(node)) {
        return node.flatMap((child) => expandElement(child));
    }
    if (!isValidElement(node)) return [];
    const el = node as ReactElement<Record<string, unknown>>;
    if (el.type === Fragment) {
        return expandElement(el.props.children as ReactNode);
    }
    if (typeof el.type === 'function') {
        const rendered = (el.type as (p: Record<string, unknown>) => ReactNode)(el.props);
        return expandElement(rendered);
    }
    const children = expandElement(el.props.children as ReactNode);
    return [{ type: String(el.type), props: el.props, children }];
}

function findAllNodes(nodes: Array<TreeNode | string>, predicate: (node: TreeNode) => boolean): TreeNode[] {
    const out: TreeNode[] = [];
    for (const n of nodes) {
        if (typeof n === 'string') continue;
        if (predicate(n)) out.push(n);
        out.push(...findAllNodes(n.children, predicate));
    }
    return out;
}

function collectText(node: TreeNode | string): string {
    if (typeof node === 'string') return node;
    return node.children.map(collectText).join('');
}

function renderTabsLayoutAndTabBar() {
    tabsCapture.lastTabBar = null;
    tabsCapture.screens = [];
    expandElement(TabsLayout());
    expect(tabsCapture.lastTabBar).toBeTypeOf('function');

    const navEmit = vi.fn(() => ({ defaultPrevented: false }));
    const navNavigate = vi.fn();
    const tabBarTree = expandElement(
        tabsCapture.lastTabBar!({
            state: {
                index: 0,
                routes: [
                    { key: 'home-key', name: '(home)' },
                    { key: 'inbox-key', name: '(inbox)' },
                    { key: 'chats-key', name: '(chats)' },
                    { key: 'apps-key', name: '(apps)' },
                    { key: 'you-key', name: '(you)' },
                ],
            },
            navigation: { emit: navEmit, navigate: navNavigate },
        }),
    );

    const tabButtons = findAllNodes(
        tabBarTree,
        (n) => n.type === 'Pressable' && n.props.accessibilityRole === 'tab',
    );
    return { tabBarTree, tabButtons, navEmit, navNavigate, screens: tabsCapture.screens };
}

beforeAll(() => {
    LoadMJInboxMobilePlugin();
    LoadReferenceEventsMobilePlugin();
    expect(CustomOrdersMobilePlugin).toBeDefined();
});

beforeEach(() => {
    routerMocks.push.mockReset();
    routerMocks.replace.mockReset();
    routerMocks.navigate.mockReset();
    routerMocks.pathname = '/';
    brandState.rawMjBrand = undefined;
    MobileInboxStore.Instance.Reset();
});

describe('app/(tabs)/_layout.tsx + MobileShellTabBar render tests (F-1)', () => {
    it('renders the default 4 companion tabs in order with stable tab-* testIDs', () => {
        const { tabButtons } = renderTabsLayoutAndTabBar();
        expect(tabButtons.map((b) => ({ TestID: b.props.testID, Label: collectText(b) }))).toEqual([
            { TestID: 'tab-home', Label: 'Home' },
            { TestID: 'tab-chats', Label: 'Chats' },
            { TestID: 'tab-apps', Label: 'Apps' },
            { TestID: 'tab-you', Label: 'You' },
        ]);
    });

    it('renders BizAppsEvents plugin tabs (Agenda, Badge, Check-In) in exact manifest order, hides omitted built-in tabs, and routes taps to /plugin/[slug]', () => {
        brandState.rawMjBrand = {
            slug: 'icf-summit-2027',
            displayName: 'ICF Summit 2027',
            capabilities: {
                enabledModules: [BIZAPPS_EVENTS_MODULE_KEY],
                tabs: ['home', 'events-agenda', 'events-badge', 'events-checkin', 'you'],
            },
        };

        const { tabButtons, screens } = renderTabsLayoutAndTabBar();

        // Tab bar shows ONLY Home, Agenda, Badge, Check-In, You in exact manifest order
        expect(tabButtons.map((b) => ({ TestID: b.props.testID, Label: collectText(b) }))).toEqual([
            { TestID: 'tab-home', Label: 'Home' },
            { TestID: 'tab-events-agenda', Label: 'Agenda' },
            { TestID: 'tab-events-badge', Label: 'Badge' },
            { TestID: 'tab-events-checkin', Label: 'Check-In' },
            { TestID: 'tab-you', Label: 'You' },
        ]);

        // Built-in tabs omitted from manifest (chats, apps, inbox) are hidden from both bar & href
        const hiddenScreens = screens
            .filter((s) => s.options?.href === null)
            .map((s) => s.name)
            .sort();
        expect(hiddenScreens).toEqual(['(apps)', '(chats)', '(inbox)']);

        // Tapping Agenda plugin tab navigates cleanly to /plugin/[slug] with slug='events-agenda'
        const agendaTab = tabButtons.find((b) => b.props.testID === 'tab-events-agenda')!;
        (agendaTab.props.onPress as () => void)();
        expect(routerMocks.navigate).toHaveBeenCalledWith({
            pathname: '/plugin/[slug]',
            params: { slug: 'events-agenda' },
        });
    });

    it('renders arbitrary third-party plugin tabs with UseBadgeCount and custom manifest order', () => {
        brandState.rawMjBrand = {
            slug: 'acme-orders',
            displayName: 'Acme Orders',
            capabilities: {
                enabledModules: ['CustomOrdersPlugin'],
                tabs: ['you', 'custom-orders', 'home'],
            },
        };

        const { tabBarTree, tabButtons } = renderTabsLayoutAndTabBar();

        // Exact manifest order preserved: You -> Orders (with badge 7) -> Home
        expect(tabButtons.map((b) => b.props.testID)).toEqual([
            'tab-you',
            'tab-custom-orders',
            'tab-home',
        ]);
        const badgeNodes = findAllNodes(tabBarTree, (n) => n.props.testID === 'tab-custom-orders-badge');
        expect(badgeNodes).toHaveLength(1);
        expect(collectText(badgeNodes[0]!)).toBe('7');

        const ordersTab = tabButtons.find((b) => b.props.testID === 'tab-custom-orders')!;
        (ordersTab.props.onPress as () => void)();
        expect(routerMocks.navigate).toHaveBeenCalledWith({
            pathname: '/plugin/[slug]',
            params: { slug: 'custom-orders' },
        });
    });

    it('renders Inbox plugin tab badge from live MobileInboxStore unread count', () => {
        brandState.rawMjBrand = {
            slug: 'mj-companion',
            displayName: 'MemberJunction',
            capabilities: {
                tabs: ['home', 'inbox', 'chats', 'apps', 'you'],
            },
        };
        MobileInboxStore.Instance.SetSnapshotForTesting({
            Available: true,
            Loaded: true,
            State: CreateInitialInboxState({
                Threads: [
                    {
                        ThreadKey: 'n-1',
                        Subject: 'Unread 1',
                        Preview: 'Body',
                        SenderName: 'Ops',
                        Channel: 'in-app',
                        ReceivedLabel: '2m',
                        IsUnread: true,
                        IsShared: false,
                        IsExternal: false,
                        LinkedEntities: [],
                    },
                    {
                        ThreadKey: 'n-2',
                        Subject: 'Unread 2',
                        Preview: 'Body',
                        SenderName: 'Ops',
                        Channel: 'in-app',
                        ReceivedLabel: '5m',
                        IsUnread: true,
                        IsShared: false,
                        IsExternal: false,
                        LinkedEntities: [],
                    },
                ],
            }),
        });

        const { tabBarTree, tabButtons } = renderTabsLayoutAndTabBar();
        expect(tabButtons.map((b) => b.props.testID)).toEqual([
            'tab-home',
            'tab-inbox',
            'tab-chats',
            'tab-apps',
            'tab-you',
        ]);
        const inboxBadge = findAllNodes(tabBarTree, (n) => n.props.testID === 'tab-inbox-badge');
        expect(inboxBadge).toHaveLength(1);
        expect(collectText(inboxBadge[0]!)).toBe('2');
    });
});
