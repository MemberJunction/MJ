/**
 * @fileoverview Unit and render tests covering:
 * 1. Bottom tab bar hidden on ALL detail/child screens (Chat Thread, Inbox Thread Detail,
 *    Chart / Saved View Viewer, Entity Record Detail/Edit, Artifact Viewer, Hosted Apps /
 *    Library Project & Collection Detail) and compact 44px horizontal layout on root tabs in landscape.
 * 2. Landscape full-bleed chart height calculation + unified 44px top toolbar in
 *    `MobileUserViewViewerBody` and `ViewChart`.
 * 3. Universal horizontal safe-area inset handling (`left` & `right`) across screens so
 *    iPhone Dynamic Island / notch never overlaps content, axes, or controls.
 */

import { createRequire } from 'node:module';
import { createElement, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EdgeInsets } from 'react-native-safe-area-context';
import type { LoadedSavedViewExecution } from '@/data/services/views';
import type { InboxThreadItem } from '@/inbox/inbox-triage-state';
import type { MobileLibraryProject, MobileLibrarySnapshot } from '@/data/services/library';

interface TestRendererNode {
    readonly type: string;
    readonly props: Record<string, unknown>;
    readonly children: readonly (TestRendererNode | string)[];
    readonly findByProps: (props: Record<string, unknown>) => TestRendererNode;
    readonly findAllByProps: (props: Record<string, unknown>) => TestRendererNode[];
}
interface TestRendererJsonNode {
    readonly type: string;
    readonly props?: Record<string, unknown>;
    readonly children?: readonly (TestRendererJsonNode | string)[];
}
interface TestRendererInstance {
    readonly root: TestRendererNode;
    readonly toJSON: () => TestRendererJsonNode | TestRendererJsonNode[] | null;
    readonly unmount: () => void;
}
interface TestRendererModule {
    readonly create: (element: ReactElement) => TestRendererInstance;
    readonly act: (cb: () => void | Promise<void>) => Promise<void>;
}

const localReq = createRequire(import.meta.url);
const expoRouterReq = createRequire(localReq.resolve('expo-router/package.json'));
const tlrnReq = createRequire(expoRouterReq.resolve('@testing-library/react-native/package.json'));
const TestRenderer = tlrnReq('react-test-renderer') as TestRendererModule;

const viewportMocks = vi.hoisted(() => ({
    width: 390,
    height: 844,
    insets: { top: 59, right: 0, bottom: 34, left: 0 } as EdgeInsets,
    pathname: '/',
}));

vi.mock('react-native', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native')>();
    return {
        ...actual,
        useWindowDimensions: () => ({
            width: viewportMocks.width,
            height: viewportMocks.height,
            scale: 3,
            fontScale: 1,
        }),
    };
});

vi.mock('react-native-safe-area-context', () => ({
    SafeAreaProvider: ({ children }: { children?: unknown }) => children ?? null,
    SafeAreaView: 'SafeAreaView',
    useSafeAreaInsets: () => viewportMocks.insets,
}));

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    G: 'G',
    Line: 'Line',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
    Text: 'SvgText',
}));

vi.mock('expo-constants', () => ({
    default: {
        expoConfig: { extra: {} },
    },
}));

vi.mock('expo-router', () => ({
    router: {
        push: vi.fn(),
        replace: vi.fn(),
        navigate: vi.fn(),
        back: vi.fn(),
        canGoBack: vi.fn(() => true),
    },
    useRouter: () => ({
        push: vi.fn(),
        replace: vi.fn(),
        navigate: vi.fn(),
        back: vi.fn(),
    }),
    usePathname: () => viewportMocks.pathname,
}));

vi.mock('@/auth/LockAwareModal', () => ({
    LockAwareModal: ({ visible, children }: { visible?: boolean; children?: ReactElement }) =>
        visible ? createElement('View', { testID: 'mock-modal' }, children) : null,
}));

vi.mock('@/providers/mj-provider', () => ({
    useMJ: () => ({
        status: 'ready',
        signOut: vi.fn(),
        authMethod: 'auth0',
        activeServerUrl: 'https://api.example.com/graphql',
    }),
}));

vi.mock('@/artifacts/MobileArtifactViewer', () => ({
    MobileArtifactViewerModal: () => null,
}));

import {
    COMPACT_HEADER_HEIGHT_PX,
    ComputeChartCanvasWidth,
    ComputeHorizontalSafePadding,
    ComputeLandscapeChartHeight,
    ComputeTabBarLayout,
    IsLandscapeViewport,
    LANDSCAPE_CHART_TOOLBAR_HEIGHT_PX,
    LANDSCAPE_TAB_BAR_HEIGHT_PX,
    MIN_CHART_CANVAS_HEIGHT_PX,
    MobileTabBarVisibilityStore,
    ShouldShowShellTabBar,
} from '@/navigation/chrome-layout';
import { ResolveShellTabPlan } from '@/navigation/tab-resolver';
import { MobileShellTabBar } from '@/navigation/MobileShellTabBar';
import { MobileUserViewViewerBody } from '@/explorer/MobileUserViewViewer';
import { MobileInboxThreadDetail } from '@/inbox/MobileInboxThreadDetail';
import { MobileLibraryBody } from '@/library/MobileLibraryScreen';
import { ThemeProvider } from '@/theme/ThemeContext';

const DEFAULT_PLAN = ResolveShellTabPlan({
    BrandTabs: ['home', 'chats', 'apps', 'you'],
    EnabledModules: null,
    ContributedTabs: [],
});

const SAMPLE_CHART_VIEW: LoadedSavedViewExecution = {
    Status: 'ok',
    ViewID: 'view-combo-1',
    ViewName: 'Monthly Revenue & Orders',
    Description: 'Dual-axis monthly revenue & order volume',
    EntityID: 'E0000001-0000-0000-0000-000000000001',
    EntityName: 'Orders',
    EntityDisplayName: 'Orders',
    ViewTypeLabel: 'Chart',
    DefaultMode: 'chart',
    ActiveMode: 'chart',
    HasChartConfig: true,
    ProjectedFields: ['ID', 'OrderDate', 'TotalAmount', 'OrderCount'],
    Columns: [],
    Rows: [],
    TotalRowCount: 15431,
    LoadedRowCount: 15431,
    Truncated: false,
    TruncatedCategoryCount: 0,
    HasMore: false,
    NextStartRow: 0,
    ChartConfig: {
        ChartType: 'combo',
        CategoryField: 'OrderDate',
        ValueField: 'TotalAmount',
        Op: 'sum',
        SecondaryValueField: 'OrderCount',
        SecondaryOp: 'sum',
        SecondarySeriesLabel: 'Order Volume',
    },
    ChartProjection: {
        Categories: ['2026-01', '2026-02', '2026-03', '2026-04'],
        CategoryIsOverflow: [false, false, false, false],
        OverflowCategoryIndex: -1,
        AllSeriesNames: ['Total Revenue', 'Order Volume'],
        GrandTotal: 10000,
        TruncatedCategoryCount: 0,
        Series: [
            { Name: 'Total Revenue', Data: [2000, 2600, 2400, 3000], AxisIndex: 0, SeriesRenderType: 'bar' },
            { Name: 'Order Volume', Data: [18, 25, 21, 31], AxisIndex: 1, SeriesRenderType: 'line' },
        ],
        TotalRecords: 95,
        RestrictedByFls: false,
    },
    ChartTitle: 'Monthly Revenue & Orders',
    ShowDataLabels: true,
    ShowLegend: true,
    PrimaryValueLabel: 'Total Revenue',
    SecondaryValueLabel: 'Order Volume',
};

const SAMPLE_INBOX_THREAD: InboxThreadItem = {
    ThreadKey: 'thr-landscape-1',
    Subject: 'Q3 Roadmap Sign-off',
    Preview: 'Ready to ship the landscape overhaul.',
    SenderName: 'Alex Morgan',
    Channel: 'email',
    ReceivedLabel: '5m',
    IsUnread: true,
    IsShared: false,
    IsExternal: false,
    LinkedEntities: [],
    Source: 'inbox',
};

const SAMPLE_PROJECT: MobileLibraryProject = {
    ID: 'proj-1',
    Name: 'Executive Analytics',
    Description: 'Board metrics and KPI views',
    Color: null,
    Icon: null,
    ParentID: null,
    IsPersonal: false,
    SubprojectCount: 0,
    LinkedItemCount: 2,
    UpdatedAt: null,
};

const SAMPLE_LIBRARY_SNAPSHOT: MobileLibrarySnapshot = {
    Projects: [SAMPLE_PROJECT],
    Artifacts: [],
    Collections: [],
    Files: [],
};

function flattenStyleObject(raw: unknown): Record<string, unknown> {
    if (!raw) return {};
    if (Array.isArray(raw)) {
        return raw.reduce<Record<string, unknown>>(
            (acc, item) => ({ ...acc, ...flattenStyleObject(item) }),
            {},
        );
    }
    if (typeof raw === 'object') {
        return raw as Record<string, unknown>;
    }
    return {};
}

beforeEach(() => {
    viewportMocks.width = 390;
    viewportMocks.height = 844;
    viewportMocks.insets = { top: 59, right: 0, bottom: 34, left: 0 };
    viewportMocks.pathname = '/';
    MobileTabBarVisibilityStore.Instance.Reset();
});

afterEach(() => {
    MobileTabBarVisibilityStore.Instance.Reset();
});

describe('1. Bottom Tab Bar — hidden on ALL detail screens + compact 44px horizontal bar in landscape', () => {
    it('ShouldShowShellTabBar returns true ONLY on top-level root tabs and false on every detail/child route', () => {
        // Top-level root tabs show the tab bar
        expect(ShouldShowShellTabBar({ Pathname: '/', OrderedTabs: DEFAULT_PLAN.OrderedTabs })).toBe(true);
        expect(ShouldShowShellTabBar({ Pathname: '/conversations', OrderedTabs: DEFAULT_PLAN.OrderedTabs })).toBe(true);
        expect(ShouldShowShellTabBar({ Pathname: '/apps', OrderedTabs: DEFAULT_PLAN.OrderedTabs })).toBe(true);
        expect(ShouldShowShellTabBar({ Pathname: '/profile', OrderedTabs: DEFAULT_PLAN.OrderedTabs })).toBe(true);

        // ALL detail/child screens hide the tab bar
        const detailPaths = [
            '/chat/conv-123',
            '/explorer/view/view-123',
            '/explorer/record/rec-123',
            '/explorer/record/rec-123/edit',
            '/explorer/entity/Users',
            '/explorer/query/q-123',
            '/explorer/dashboard/dash-123',
            '/explorer/dashboard/new',
            '/explorer',
            '/explorer/views',
            '/artifact/art-123',
            '/artifacts/conv-123',
            '/artifacts',
            '/apps/app-library-1',
        ];
        for (const path of detailPaths) {
            expect(
                ShouldShowShellTabBar({ Pathname: path, OrderedTabs: DEFAULT_PLAN.OrderedTabs }),
                `expected tab bar hidden on ${path}`,
            ).toBe(false);
        }

        // In-component detail overlays (Inbox Thread Detail, Library Project/Collection Detail) hide even on /inbox
        expect(
            ShouldShowShellTabBar({
                Pathname: '/inbox',
                OrderedTabs: DEFAULT_PLAN.OrderedTabs,
                DetailOverlayCount: 1,
            }),
        ).toBe(false);

        // Nested stack detail routes hide even if pathname lags behind stack state
        expect(
            ShouldShowShellTabBar({
                Pathname: '/conversations',
                TopNestedRouteName: 'chat/[id]',
                NestedStackDepth: 2,
                OrderedTabs: DEFAULT_PLAN.OrderedTabs,
            }),
        ).toBe(false);
    });

    it('ComputeTabBarLayout switches to a sleek 44px horizontal row with safe-area padding in landscape', () => {
        const portrait = ComputeTabBarLayout({
            Width: 390,
            Height: 844,
            Insets: { Top: 59, Bottom: 34, Left: 0, Right: 0 },
            PlatformOS: 'ios',
        });
        expect(portrait.CompactLandscape).toBe(false);
        expect(portrait.ItemDirection).toBe('column');
        expect(portrait.PaddingBottom).toBe(34);

        const landscape = ComputeTabBarLayout({
            Width: 852,
            Height: 393,
            Insets: { Top: 0, Bottom: 21, Left: 59, Right: 59 },
            PlatformOS: 'ios',
        });
        expect(landscape.CompactLandscape).toBe(true);
        expect(landscape.BarHeight).toBe(LANDSCAPE_TAB_BAR_HEIGHT_PX);
        expect(landscape.BarHeight).toBe(44);
        expect(landscape.ItemDirection).toBe('row');
        expect(landscape.PaddingLeft).toBe(59);
        expect(landscape.PaddingRight).toBe(59);
        expect(landscape.PaddingBottom).toBeLessThanOrEqual(10);
    });

    it('MobileShellTabBar renders null on detail routes and renders compact 44px landscape bar on root tabs', async () => {
        const navState = {
            index: 0,
            routes: [
                { key: 'h', name: '(home)' },
                { key: 'c', name: '(chats)' },
                { key: 'a', name: '(apps)' },
                { key: 'y', name: '(you)' },
            ],
        };
        const nav = { emit: vi.fn(() => ({ defaultPrevented: false })), navigate: vi.fn() };

        // Detail route: /chat/abc -> renders null
        viewportMocks.pathname = '/chat/abc';
        let tree!: TestRendererInstance;
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileShellTabBar, { Plan: DEFAULT_PLAN, State: navState, Navigation: nav }),
                ),
            );
        });
        expect(tree.toJSON()).toBeNull();
        tree.unmount();

        // Detail route: /explorer/view/v1 -> renders null
        viewportMocks.pathname = '/explorer/view/v1';
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileShellTabBar, { Plan: DEFAULT_PLAN, State: navState, Navigation: nav }),
                ),
            );
        });
        expect(tree.toJSON()).toBeNull();
        tree.unmount();

        // Root tab '/' in Landscape (iPhone 16 Pro: 852x393, Dynamic Island left=59, right=59, bottom=21)
        viewportMocks.pathname = '/';
        viewportMocks.width = 852;
        viewportMocks.height = 393;
        viewportMocks.insets = { top: 0, right: 59, bottom: 21, left: 59 };
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileShellTabBar, { Plan: DEFAULT_PLAN, State: navState, Navigation: nav }),
                ),
            );
        });
        const bar = tree.root.findByProps({ testID: 'mobile-shell-tab-bar' });
        expect(bar.props.accessibilityHint).toBe('landscape-compact');
        const barStyle = flattenStyleObject(bar.props.style);
        expect(barStyle.paddingLeft).toBe(59);
        expect(barStyle.paddingRight).toBe(59);
        expect(barStyle.minHeight).toBe(54); // 44px bar + 10px compact home-indicator clearance
        tree.unmount();
    });

    it('Inbox Thread Detail and Library Project Detail register detail overlays that hide the bottom tab bar and clean up on unmount', async () => {
        viewportMocks.width = 852;
        viewportMocks.height = 393;
        viewportMocks.insets = { top: 0, right: 59, bottom: 21, left: 59 };

        let tree!: TestRendererInstance;
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileInboxThreadDetail, {
                        Thread: SAMPLE_INBOX_THREAD,
                        InitialMessages: [],
                        OnBack: vi.fn(),
                        OnToggleRead: vi.fn(),
                        OnArchive: vi.fn(),
                    }),
                ),
            );
        });
        expect(MobileTabBarVisibilityStore.Instance.GetDetailOverlayCount()).toBe(1);
        const topBar = tree.root.findByProps({ testID: 'inbox-detail-topbar' });
        const topBarStyle = flattenStyleObject(topBar.props.style);
        expect(topBarStyle.height).toBe(COMPACT_HEADER_HEIGHT_PX);
        expect(topBarStyle.paddingLeft).toBeGreaterThanOrEqual(59);
        expect(topBarStyle.paddingRight).toBeGreaterThanOrEqual(59);

        await TestRenderer.act(async () => {
            tree.unmount();
        });
        expect(MobileTabBarVisibilityStore.Instance.GetDetailOverlayCount()).toBe(0);

        // Library Project Detail also hides bottom tab bar while open and restores on unmount
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileLibraryBody, {
                        Snapshot: SAMPLE_LIBRARY_SNAPSHOT,
                        Loading: false,
                        ErrorMessage: null,
                        ActiveTab: 'projects',
                        SearchQuery: '',
                        ArtifactTypeFilter: null,
                        SelectedProject: SAMPLE_PROJECT,
                        SelectedProjectLinks: [],
                        LoadingProjectLinks: false,
                        SelectedCollection: null,
                        SelectedCollectionArtifacts: [],
                        LoadingCollectionArtifacts: false,
                        OnSelectTab: vi.fn(),
                        OnSearchChange: vi.fn(),
                        OnSelectArtifactType: vi.fn(),
                        OnOpenProject: vi.fn(),
                        OnCloseProject: vi.fn(),
                        OnOpenCollection: vi.fn(),
                        OnCloseCollection: vi.fn(),
                        OnOpenArtifact: vi.fn(),
                        OnOpenProjectLink: vi.fn(),
                        OnOpenFile: vi.fn(),
                        OnRefresh: vi.fn(),
                    }),
                ),
            );
        });
        expect(MobileTabBarVisibilityStore.Instance.GetDetailOverlayCount()).toBe(1);
        await TestRenderer.act(async () => {
            tree.unmount();
        });
        expect(MobileTabBarVisibilityStore.Instance.GetDetailOverlayCount()).toBe(0);
    });
});

describe('4. Landscape full-bleed chart height calculation & universal horizontal safe-area insets', () => {
    it('ComputeHorizontalSafePadding preserves base padding in portrait and clears Dynamic Island in landscape', () => {
        expect(IsLandscapeViewport(852, 393)).toBe(true);
        expect(IsLandscapeViewport(390, 844)).toBe(false);

        expect(ComputeHorizontalSafePadding({ left: 0, right: 0, top: 59, bottom: 34 }, 16)).toEqual({
            paddingLeft: 16,
            paddingRight: 16,
        });
        expect(ComputeHorizontalSafePadding({ left: 59, right: 59, top: 0, bottom: 21 }, 16)).toEqual({
            paddingLeft: 71,
            paddingRight: 71,
        });
        expect(ComputeHorizontalSafePadding({ Left: 59, Right: 0 }, 10)).toEqual({
            paddingLeft: 69,
            paddingRight: 10,
        });
    });

    it('ComputeLandscapeChartHeight fills 100% of remaining viewport height and enforces minimum floor', () => {
        // iPhone 16 Pro Landscape (852x393, top=0, bottom=21, 44px toolbar, axis header + legend)
        const iphoneLandscapeH = ComputeLandscapeChartHeight({
            ViewportHeight: 393,
            TopInset: 0,
            BottomInset: 21,
            ToolbarHeight: LANDSCAPE_CHART_TOOLBAR_HEIGHT_PX,
            HasAxisHeader: true,
            HasLegend: true,
        });
        expect(iphoneLandscapeH).toBe(258);

        // iPad Landscape (1180x820) expands canvas generously to fill full viewport
        const ipadLandscapeH = ComputeLandscapeChartHeight({
            ViewportHeight: 820,
            TopInset: 24,
            BottomInset: 20,
            ToolbarHeight: LANDSCAPE_CHART_TOOLBAR_HEIGHT_PX,
            HasAxisHeader: true,
            HasLegend: true,
        });
        expect(ipadLandscapeH).toBeGreaterThan(600);

        // Tiny viewport clamps safely to MIN_CHART_CANVAS_HEIGHT_PX
        const clampedH = ComputeLandscapeChartHeight({
            ViewportHeight: 240,
            TopInset: 20,
            BottomInset: 20,
            HasAxisHeader: true,
            HasLegend: true,
            HasNoticeBanner: true,
        });
        expect(clampedH).toBe(MIN_CHART_CANVAS_HEIGHT_PX);

        // Width subtracts left & right Dynamic Island safe-area insets
        expect(
            ComputeChartCanvasWidth({
                ViewportWidth: 852,
                LeftInset: 59,
                RightInset: 59,
                HorizontalPadding: 48,
            }),
        ).toBe(686);
    });

    it('MobileUserViewViewerBody renders unified 44px top toolbar + full-bleed SVG chart with Dynamic Island safe-area insets in landscape', async () => {
        viewportMocks.width = 852;
        viewportMocks.height = 393;
        viewportMocks.insets = { top: 0, right: 59, bottom: 21, left: 59 };

        let tree!: TestRendererInstance;
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileUserViewViewerBody, {
                        Result: SAMPLE_CHART_VIEW,
                        Loading: false,
                        LoadingMore: false,
                        ActiveMode: 'chart',
                        OnBack: vi.fn(),
                        OnSwitchMode: vi.fn(),
                        OnRefresh: vi.fn(),
                        OnOpenRecord: vi.fn(),
                    }),
                ),
            );
        });

        // Unified single 44px top toolbar with left/right safe-area insets
        const toolbar = tree.root.findByProps({ testID: 'view-landscape-toolbar' });
        const toolbarStyle = flattenStyleObject(toolbar.props.style);
        expect(toolbarStyle.height).toBe(LANDSCAPE_CHART_TOOLBAR_HEIGHT_PX);
        expect(toolbarStyle.paddingLeft).toBe(69); // 59px Dynamic Island + 10px gutter
        expect(toolbarStyle.paddingRight).toBe(69);

        // Chart canvas fills remaining height with safe-area padding on both left & right
        const stage = tree.root.findByProps({ testID: 'view-landscape-chart-canvas' });
        const stageStyle = flattenStyleObject(stage.props.style);
        expect(stageStyle.flex).toBe(1);
        expect(stageStyle.paddingLeft).toBe(71); // 59px + 12px
        expect(stageStyle.paddingRight).toBe(71);

        // Rendered chart SVG inside the full-bleed stage receives dynamic landscape width (686)
        // and full-bleed height (258), ignoring small toolbar icon SVGs.
        const stageSvgs = stage.findAllByProps({ width: 686 });
        const chartSvg = stageSvgs.find((node) => node.type === 'Svg');
        expect(chartSvg).toBeDefined();
        expect(chartSvg?.props.width).toBe(686);
        expect(chartSvg?.props.height).toBe(258);

        await TestRenderer.act(async () => {
            tree.unmount();
        });
    });
});
