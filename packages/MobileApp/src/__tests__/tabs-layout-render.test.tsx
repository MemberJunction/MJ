/**
 * @fileoverview Render-level regression tests for `app/(tabs)/_layout.tsx` and
 * `MobileShellTabBar` proving that EVERY active plugin tab contribution reaches the
 * bottom tab bar with its Label, Icon, UseBadgeCount, testID, and manifest order,
 * while omitted built-in tabs are hidden and taps route cleanly to `/plugin/[slug]`.
 */

import { createRequire } from 'node:module';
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
import { PendingApprovalsHomeCard } from '@/host/plugins/MJApprovalsMobilePlugin';
import { LoadMJInboxMobilePlugin } from '@/host/plugins/MJInboxMobilePlugin';
import {
    BIZAPPS_EVENTS_MODULE_KEY,
    LoadReferenceEventsMobilePlugin,
} from '@/host/plugins/ReferenceEventsMobilePlugin';
import {
    ResolveActiveTabSlug,
    ResolveInitialTabGroupName,
    ResolveInitialTabRoute,
    ResolveShellTabPlan,
} from '@/navigation/tab-resolver';
import { MobileShellTabBar } from '@/navigation/MobileShellTabBar';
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

        // Built-in tabs omitted from manifest (chats, apps, inbox) + hidden plugin slot are hidden from href
        const hiddenScreens = screens
            .filter((s) => s.options?.href === null)
            .map((s) => s.name)
            .sort();
        expect(hiddenScreens).toEqual(['(apps)', '(chats)', '(inbox)', '(plugins)']);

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

    it('uses real @react-navigation TabRouter + StackRouter: tapping Agenda -> You -> Home lands on Home index with Home highlighted (F-3)', () => {
        const localReq = createRequire(import.meta.url);
        const expoRouterReq = createRequire(localReq.resolve('expo-router/package.json'));
        const { TabRouter, StackRouter, CommonActions } = expoRouterReq('@react-navigation/routers') as {
            TabRouter: (opts: { initialRouteName?: string }) => {
                getInitialState: (opts: { routeNames: string[]; routeParamList: Record<string, undefined>; routeGetIdList: Record<string, undefined> }) => {
                    type: string;
                    index: number;
                    routes: Array<{ key: string; name: string; params?: Record<string, unknown>; state?: { index: number; routes: Array<{ key: string; name: string; params?: Record<string, unknown> }> } }>;
                };
                getStateForAction: (state: unknown, action: unknown, opts: { routeNames: string[]; routeParamList: Record<string, undefined>; routeGetIdList: Record<string, undefined> }) => {
                    type: string;
                    index: number;
                    routes: Array<{ key: string; name: string; params?: Record<string, unknown>; state?: { index: number; routes: Array<{ key: string; name: string; params?: Record<string, unknown> }> } }>;
                } | null;
            };
            StackRouter: (opts: { initialRouteName?: string }) => {
                getInitialState: (opts: { routeNames: string[]; routeParamList: Record<string, undefined>; routeGetIdList: Record<string, undefined> }) => {
                    index: number;
                    routes: Array<{ key: string; name: string; params?: Record<string, unknown> }>;
                };
                getStateForAction: (state: unknown, action: unknown, opts: { routeNames: string[]; routeParamList: Record<string, undefined>; routeGetIdList: Record<string, undefined> }) => {
                    index: number;
                    routes: Array<{ key: string; name: string; params?: Record<string, unknown> }>;
                } | null;
            };
            CommonActions: {
                navigate: (name: string, params?: Record<string, unknown>) => unknown;
            };
        };

        const routeNames = ['(home)', '(inbox)', '(plugins)', '(chats)', '(apps)', '(you)'];
        const routerOpts = { routeNames, routeParamList: {}, routeGetIdList: {} };
        const tabRouter = TabRouter({ initialRouteName: '(home)' });
        const homeStackRouter = StackRouter({ initialRouteName: 'index' });
        const pluginsStackRouter = StackRouter({ initialRouteName: 'plugin/[slug]' });
        const youStackRouter = StackRouter({ initialRouteName: 'profile' });

        let navState = tabRouter.getInitialState(routerOpts);
        navState = {
            ...navState,
            routes: navState.routes.map((r) => {
                if (r.name === '(home)') {
                    return { ...r, state: homeStackRouter.getInitialState({ routeNames: ['index', 'explorer/index'], routeParamList: {}, routeGetIdList: {} }) };
                }
                if (r.name === '(plugins)') {
                    return { ...r, state: pluginsStackRouter.getInitialState({ routeNames: ['plugin/[slug]'], routeParamList: {}, routeGetIdList: {} }) };
                }
                if (r.name === '(you)') {
                    return { ...r, state: youStackRouter.getInitialState({ routeNames: ['profile'], routeParamList: {}, routeGetIdList: {} }) };
                }
                return r;
            }),
        };

        const derivePathname = () => {
            const focusedTab = navState.routes[navState.index]!;
            const nested = focusedTab.state;
            const top = nested?.routes[nested.index ?? 0];
            if (focusedTab.name === '(plugins)' && top?.name === 'plugin/[slug]') {
                return `/plugin/${String(top.params?.slug ?? '')}`;
            }
            if (focusedTab.name === '(you)') return '/profile';
            return '/';
        };

        const dispatchNavigate = (name: string, params?: Record<string, unknown>) => {
            const next = tabRouter.getStateForAction(navState, CommonActions.navigate(name, params), routerOpts);
            if (next) {
                navState = {
                    ...next,
                    routes: next.routes.map((r) => {
                        if (r.name === name && params && typeof params.screen === 'string' && r.state) {
                            const stack = name === '(plugins)' ? pluginsStackRouter : homeStackRouter;
                            const stackRouteNames = name === '(plugins)' ? ['plugin/[slug]'] : ['index', 'explorer/index'];
                            const updatedStack = stack.getStateForAction(
                                r.state,
                                CommonActions.navigate(params.screen, params.params as Record<string, unknown> | undefined),
                                { routeNames: stackRouteNames, routeParamList: {}, routeGetIdList: {} },
                            );
                            return updatedStack ? { ...r, state: updatedStack } : r;
                        }
                        return r;
                    }),
                };
            }
            routerMocks.pathname = derivePathname();
        };

        // Wire router.navigate to the real TabRouter + StackRouter for /plugin/[slug]
        routerMocks.navigate.mockImplementation((href: { pathname?: string; params?: { slug?: string } }) => {
            if (href?.pathname === '/plugin/[slug]') {
                dispatchNavigate('(plugins)', { screen: 'plugin/[slug]', params: { slug: href.params?.slug } });
            }
        });
        routerMocks.replace.mockImplementation((href: string) => {
            if (href === '/') {
                dispatchNavigate('(home)', { screen: 'index' });
            }
        });

        const plan = ResolveShellTabPlan({
            BrandTabs: ['home', 'events-agenda', 'events-badge', 'events-checkin', 'you'],
            EnabledModules: [BIZAPPS_EVENTS_MODULE_KEY],
            ContributedTabs: [
                { RouteSlug: 'events-agenda', Label: 'Agenda', Icon: 'Calendar', Order: 10, ResourceDriverClass: 'EventsAgendaResource' },
                { RouteSlug: 'events-badge', Label: 'Badge', Icon: 'QrCode', Order: 20, ResourceDriverClass: 'EventsBadgeResource' },
                { RouteSlug: 'events-checkin', Label: 'Check-In', Icon: 'CheckCircle', Order: 30, ResourceDriverClass: 'EventsCheckInResource' },
            ],
        });

        const renderBar = () => {
            routerMocks.pathname = derivePathname();
            const tree = expandElement(
                MobileShellTabBar({
                    Plan: plan,
                    State: navState,
                    Navigation: {
                        emit: () => ({ defaultPrevented: false }),
                        navigate: dispatchNavigate,
                    },
                }),
            );
            return findAllNodes(tree, (n) => n.type === 'Pressable' && n.props.accessibilityRole === 'tab');
        };

        // Step 1: Tap Agenda -> lands on (plugins)/plugin/[slug] with Agenda selected
        let buttons = renderBar();
        (buttons.find((b) => b.props.testID === 'tab-events-agenda')!.props.onPress as () => void)();
        expect(navState.routes[navState.index]?.name).toBe('(plugins)');
        expect(derivePathname()).toBe('/plugin/events-agenda');
        buttons = renderBar();
        expect(buttons.find((b) => b.props.testID === 'tab-events-agenda')!.props.accessibilityState).toEqual({ selected: true });

        // Step 2: Tap You -> lands on (you)/profile with You selected
        (buttons.find((b) => b.props.testID === 'tab-you')!.props.onPress as () => void)();
        expect(navState.routes[navState.index]?.name).toBe('(you)');
        expect(derivePathname()).toBe('/profile');
        buttons = renderBar();
        expect(buttons.find((b) => b.props.testID === 'tab-you')!.props.accessibilityState).toEqual({ selected: true });

        // Step 3: Tap Home -> lands cleanly on (home)/index with Home selected (NOT Agenda!)
        (buttons.find((b) => b.props.testID === 'tab-home')!.props.onPress as () => void)();
        expect(navState.routes[navState.index]?.name).toBe('(home)');
        expect(navState.routes[navState.index]?.state?.routes[navState.routes[navState.index]!.state!.index]?.name).toBe('index');
        expect(derivePathname()).toBe('/');
        buttons = renderBar();
        expect(buttons.find((b) => b.props.testID === 'tab-home')!.props.accessibilityState).toEqual({ selected: true });
        expect(buttons.find((b) => b.props.testID === 'tab-events-agenda')!.props.accessibilityState).toEqual({ selected: false });
    });

    it('derives initial/post-login route from OrderedTabs[0] and highlights NOTHING when focused route belongs to no visible tab (F-4)', () => {
        const eventsNoHomePlan = ResolveShellTabPlan({
            BrandTabs: ['events-agenda', 'you'],
            EnabledModules: [BIZAPPS_EVENTS_MODULE_KEY],
            ContributedTabs: [
                { RouteSlug: 'events-agenda', Label: 'Agenda', Icon: 'Calendar', Order: 10, ResourceDriverClass: 'EventsAgendaResource' },
            ],
        });
        expect(ResolveInitialTabRoute(eventsNoHomePlan)).toBe('/plugin/events-agenda');
        expect(ResolveInitialTabGroupName(eventsNoHomePlan)).toBe('(plugins)');

        // Case 1: Focused on hidden '(chats)' while BizAppsEvents tabs are ['home','events-agenda','you'] -> highlight NOTHING
        const eventsWithHomePlan = ResolveShellTabPlan({
            BrandTabs: ['home', 'events-agenda', 'you'],
            EnabledModules: [BIZAPPS_EVENTS_MODULE_KEY],
            ContributedTabs: [
                { RouteSlug: 'events-agenda', Label: 'Agenda', Icon: 'Calendar', Order: 10, ResourceDriverClass: 'EventsAgendaResource' },
            ],
        });
        expect(ResolveInitialTabRoute(eventsWithHomePlan)).toBe('/');
        expect(
            ResolveActiveTabSlug({
                FocusedRouteName: '(chats)',
                Pathname: '/conversations',
                OrderedTabs: eventsWithHomePlan.OrderedTabs,
            }),
        ).toBeNull();

        // Case 2: Focused on hidden '(home)' when manifest omits 'home' -> highlight NOTHING (not Agenda!)
        expect(
            ResolveActiveTabSlug({
                FocusedRouteName: '(home)',
                Pathname: '/',
                OrderedTabs: eventsNoHomePlan.OrderedTabs,
            }),
        ).toBeNull();

        // Verify MobileShellTabBar actually renders zero selected tabs when focused route is hidden
        routerMocks.pathname = '/conversations';
        const tree = expandElement(
            MobileShellTabBar({
                Plan: eventsWithHomePlan,
                State: {
                    index: 2,
                    routes: [
                        { key: 'h', name: '(home)' },
                        { key: 'p', name: '(plugins)' },
                        { key: 'c', name: '(chats)' },
                        { key: 'y', name: '(you)' },
                    ],
                },
                Navigation: {
                    emit: () => ({ defaultPrevented: false }),
                    navigate: vi.fn(),
                },
            }),
        );
        const tabButtons = findAllNodes(tree, (n) => n.type === 'Pressable' && n.props.accessibilityRole === 'tab');
        expect(tabButtons.every((b) => (b.props.accessibilityState as { selected: boolean }).selected === false)).toBe(true);
    });

    it('renders 1-tap Approve/Reject ONLY for SupportsOneTap items and routes Choice/Custom/ResponseSchema items to detail screen (F-1)', () => {
        const navigated: string[] = [];
        const cardTree = expandElement(
            PendingApprovalsHomeCard({
                BrandDisplayName: 'MemberJunction',
                ActiveServerUrl: 'http://localhost:4000/graphql',
                OnNavigate: (route) => navigated.push(route),
                InitialItems: [
                    {
                        ID: 'req-approve-1',
                        Title: 'Approve $500 Travel Stipend',
                        Requester: 'Finance Agent',
                        Summary: 'Conference airfare reimbursement',
                        RequestType: 'Approval',
                        SupportsOneTap: true,
                        EntityName: 'MJ: AI Agent Requests',
                        Status: 'pending',
                    },
                    {
                        ID: 'req-choice-2',
                        Title: 'Select Target Region',
                        Requester: 'Ops Agent',
                        Summary: 'Pick US-East or EU-West',
                        RequestType: 'Choice',
                        SupportsOneTap: false,
                        EntityName: 'MJ: AI Agent Requests',
                        Status: 'pending',
                    },
                ],
            }),
        );

        // Bare Approval gets 1-tap Approve + Reject buttons
        expect(findAllNodes(cardTree, (n) => n.props.testID === 'approval-approve-req-approve-1')).toHaveLength(1);
        expect(findAllNodes(cardTree, (n) => n.props.testID === 'approval-reject-req-approve-1')).toHaveLength(1);
        expect(findAllNodes(cardTree, (n) => n.props.testID === 'approval-review-req-approve-1')).toHaveLength(0);

        // Choice / ResponseSchema item gets ONLY Review & Respond (zero 1-tap Approve/Reject)
        expect(findAllNodes(cardTree, (n) => n.props.testID === 'approval-approve-req-choice-2')).toHaveLength(0);
        expect(findAllNodes(cardTree, (n) => n.props.testID === 'approval-reject-req-choice-2')).toHaveLength(0);
        const reviewBtn = findAllNodes(cardTree, (n) => n.props.testID === 'approval-review-req-choice-2');
        expect(reviewBtn).toHaveLength(1);
        (reviewBtn[0]!.props.onPress as () => void)();
        expect(navigated).toEqual(['/explorer/record/req-choice-2?entity=MJ%3A%20AI%20Agent%20Requests']);
    });

    it('renders Explorer, Dashboards, and Artifacts schema-valid tabs in MobileShellTabBar, routes taps, and highlights active sub-routes (Cycle 2 F-3)', () => {
        brandState.rawMjBrand = {
            slug: 'analytics-brand',
            displayName: 'Analytics Brand',
            capabilities: {
                tabs: ['home', 'explorer', 'dashboards', 'artifacts', 'you'],
            },
        };

        const { tabButtons } = renderTabsLayoutAndTabBar();
        expect(tabButtons.map((b) => ({ TestID: b.props.testID, Label: collectText(b) }))).toEqual([
            { TestID: 'tab-home', Label: 'Home' },
            { TestID: 'tab-explorer', Label: 'Explorer' },
            { TestID: 'tab-dashboards', Label: 'Dashboards' },
            { TestID: 'tab-artifacts', Label: 'Artifacts' },
            { TestID: 'tab-you', Label: 'You' },
        ]);

        // Tapping each route tab navigates to its exact route path
        (tabButtons.find((b) => b.props.testID === 'tab-explorer')!.props.onPress as () => void)();
        expect(routerMocks.navigate).toHaveBeenCalledWith('/explorer');
        (tabButtons.find((b) => b.props.testID === 'tab-dashboards')!.props.onPress as () => void)();
        expect(routerMocks.navigate).toHaveBeenCalledWith('/explorer/dashboards');
        (tabButtons.find((b) => b.props.testID === 'tab-artifacts')!.props.onPress as () => void)();
        expect(routerMocks.navigate).toHaveBeenCalledWith('/artifacts');

        // Active tab slug distinguishes /explorer/dashboards, /explorer, /artifacts, and / inside (home)
        const plan = ResolveShellTabPlan({
            BrandTabs: ['home', 'explorer', 'dashboards', 'artifacts', 'you'],
            EnabledModules: null,
            ContributedTabs: [],
        });
        expect(
            ResolveActiveTabSlug({
                FocusedRouteName: '(home)',
                Pathname: '/explorer/dashboards',
                OrderedTabs: plan.OrderedTabs,
            }),
        ).toBe('dashboards');
        expect(
            ResolveActiveTabSlug({
                FocusedRouteName: '(home)',
                Pathname: '/explorer/entities',
                OrderedTabs: plan.OrderedTabs,
            }),
        ).toBe('explorer');
        expect(
            ResolveActiveTabSlug({
                FocusedRouteName: '(home)',
                Pathname: '/artifacts',
                OrderedTabs: plan.OrderedTabs,
            }),
        ).toBe('artifacts');
        expect(
            ResolveActiveTabSlug({
                FocusedRouteName: '(home)',
                Pathname: '/artifact/art-123',
                OrderedTabs: plan.OrderedTabs,
            }),
        ).toBe('artifacts');
        expect(
            ResolveActiveTabSlug({
                FocusedRouteName: '(home)',
                Pathname: '/',
                OrderedTabs: plan.OrderedTabs,
            }),
        ).toBe('home');
    });
});
