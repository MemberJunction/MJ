/**
 * @fileoverview Regression tests verifying all 8 landscape & chrome UX P1 fixes:
 * 1. Focus/blur detail-overlay release (`UseHideBottomTabBar` releases immediately on blur).
 * 2. Cold-start deep-link back fallback (`NavigateBackOrFallback` + `RecordDetailScreen`).
 * 3. Single `<MobileUserViewViewer>` instance across portrait ↔ landscape rotation.
 * 4. `MJComposer` dismisses keyboard on `+` / `Templates` and constrains/scrolls tray height.
 * 5. Landscape chart callout reserves height & enables safe vertical scroll on 393pt viewports.
 * 6. Landscape iPad `MobileArtifactViewer` + `ArtifactContentView` caps native chart SVG width to 760pt column.
 * 7. Compact landscape `MobileShellTabBar` wraps pills in horizontal `ScrollView` for 11-tab plugin brands.
 * 8. `ChatThreadScreen` derives composer placeholder from the exact resolved target agent used by `SendMessage`.
 */

import { createRequire } from 'node:module';
import { createElement, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EdgeInsets } from 'react-native-safe-area-context';
import type { LoadedArtifact } from '@/data/services/artifacts';
import type { LoadedSavedViewExecution, SavedViewExecutionResult } from '@/data/services/views';
import type { InboxThreadItem } from '@/inbox/inbox-triage-state';

interface TestRendererNode {
    readonly type: string;
    readonly props: Record<string, unknown>;
    readonly children: readonly (TestRendererNode | string)[];
    readonly findByProps: (props: Record<string, unknown>) => TestRendererNode;
    readonly findAllByProps: (props: Record<string, unknown>) => TestRendererNode[];
}
interface TestRendererInstance {
    readonly root: TestRendererNode;
    readonly toJSON: () => unknown;
    readonly update: (element: ReactElement) => void;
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

const mocks = vi.hoisted(() => {
    const focusListeners = new Set<() => void>();
    const blurListeners = new Set<() => void>();
    return {
        width: 390,
        height: 844,
        insets: { top: 59, right: 0, bottom: 34, left: 0 } as EdgeInsets,
        pathname: '/',
        searchParams: {} as Record<string, string | undefined>,
        canGoBack: true,
        routerBack: vi.fn(),
        routerReplace: vi.fn(),
        routerPush: vi.fn(),
        routerNavigate: vi.fn(),
        keyboardDismiss: vi.fn(),
        screenFocused: true,
        useMockNavigation: true,
        focusListeners,
        blurListeners,
        emitFocus: () => {
            mocks.screenFocused = true;
            for (const cb of focusListeners) cb();
        },
        emitBlur: () => {
            mocks.screenFocused = false;
            for (const cb of blurListeners) cb();
        },
        loadSavedViewExecution: vi.fn(),
        recordDetailData: {
            title: 'Approval #42',
            entity: { DisplayName: 'AI Agent Requests', Name: 'MJ: AI Agent Requests' },
            fields: [{ key: 'Status', label: 'Status', value: 'Requested' }],
        },
        conversationData: null as unknown,
        availableAgents: [] as Array<{ ID: string; Name: string; Description: string | null }>,
        resolvedTargetAgent: null as { id: string; name: string; description: string | null } | null,
        sendMessage: vi.fn(async (_args?: unknown) => ({ success: true, UserMessageId: 'u-1', AiMessageId: 'a-1' })),
    };
});

vi.mock('react-native', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native')>();
    return {
        ...actual,
        Keyboard: {
            ...actual.Keyboard,
            dismiss: mocks.keyboardDismiss,
        },
        useWindowDimensions: () => ({
            width: mocks.width,
            height: mocks.height,
            scale: 3,
            fontScale: 1,
        }),
    };
});

vi.mock('react-native-safe-area-context', () => ({
    SafeAreaProvider: ({ children }: { children?: unknown }) => children ?? null,
    SafeAreaView: 'SafeAreaView',
    useSafeAreaInsets: () => mocks.insets,
}));

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    SvgXml: 'SvgXml',
    Circle: 'Circle',
    G: 'G',
    Line: 'Line',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
    Text: 'SvgText',
}));

vi.mock('react-native-webview', () => ({
    WebView: 'WebView',
}));

vi.mock('expo-constants', () => ({
    default: { expoConfig: { extra: {} } },
}));

vi.mock('expo-clipboard', () => ({
    setStringAsync: vi.fn(async () => true),
}));

vi.mock('expo-router', () => ({
    router: {
        push: mocks.routerPush,
        replace: mocks.routerReplace,
        navigate: mocks.routerNavigate,
        back: mocks.routerBack,
        canGoBack: () => mocks.canGoBack,
    },
    useRouter: () => ({
        push: mocks.routerPush,
        replace: mocks.routerReplace,
        navigate: mocks.routerNavigate,
        back: mocks.routerBack,
        canGoBack: () => mocks.canGoBack,
    }),
    usePathname: () => mocks.pathname,
    useLocalSearchParams: () => mocks.searchParams,
    useNavigation: () => {
        if (!mocks.useMockNavigation) {
            throw new Error('No navigation context');
        }
        return {
            isFocused: () => mocks.screenFocused,
            addListener: (event: 'focus' | 'blur', cb: () => void) => {
                const set = event === 'focus' ? mocks.focusListeners : mocks.blurListeners;
                set.add(cb);
                return () => {
                    set.delete(cb);
                };
            },
        };
    },
}));

vi.mock('@memberjunction/conversations-runtime', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/conversations-runtime')>();
    return {
        ...actual,
        DefaultAgentResolver: {
            SETTING_NAME: 'Conversations.DefaultAgentID',
            LEGACY_USER_SETTING_NAME: 'chat.defaultAgentId',
        },
        MentionAutocomplete: {
            Instance: {
                initialize: vi.fn(async () => undefined),
                getAvailableAgents: () => mocks.availableAgents,
            },
        },
        ConversationsRuntime: {
            Instance: {
                Mentions: {
                    parseMentions: () => ({ agentMention: null, skillMentions: [] }),
                },
                DefaultAgent: {
                    Resolve: async () => {
                        if (!mocks.resolvedTargetAgent) {
                            throw new Error('no default agent');
                        }
                        return {
                            ID: mocks.resolvedTargetAgent.id,
                            Name: mocks.resolvedTargetAgent.name,
                            Description: mocks.resolvedTargetAgent.description,
                        };
                    },
                },
            },
        },
    };
});

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    return {
        ...actual,
        UserInfoEngine: {
            Instance: {
                Config: async () => undefined,
                GetSetting: () => undefined,
                SetSetting: async () => true,
            },
        },
    };
});

vi.mock('@/auth/LockAwareModal', () => ({
    LockAwareModal: ({ visible, children }: { visible?: boolean; children?: ReactElement }) =>
        visible ? createElement('View', { testID: 'mock-modal' }, children) : null,
}));

vi.mock('@/providers/mj-provider', () => ({
    useMJ: () => ({ status: 'ready', attachmentUploadService: undefined }),
    UseMJ: () => ({ status: 'ready', attachmentUploadService: undefined }),
}));

vi.mock('@/hooks/useExplorer', () => ({
    useRecordDetail: () => ({ data: mocks.recordDetailData, loading: false, error: null }),
}));

vi.mock('@/hooks/useConversations', () => ({
    useConversation: () => ({
        Data: mocks.conversationData,
        Loading: false,
        Error: null,
        Refresh: vi.fn(async () => undefined),
    }),
    useConversations: () => ({
        Conversations: [],
        Refresh: vi.fn(async () => undefined),
    }),
    UseArtifact: () => ({ artifact: null, loading: false, error: null }),
}));

vi.mock('@/hooks/useConversationStreaming', () => ({
    UseConversationStreaming: () => ({
        ProgressMessage: null,
        StreamedText: null,
        TrackMessage: vi.fn(),
        StopTracking: vi.fn(),
        TailNow: vi.fn(async () => undefined),
    }),
}));

vi.mock('@/data/services/views', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/data/services/views')>();
    return {
        ...actual,
        LoadSavedViewExecution: (...args: unknown[]) => mocks.loadSavedViewExecution(...args),
    };
});

vi.mock('@/data/services/agents', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/data/services/agents')>();
    return {
        ...actual,
        SendMessage: (...args: Parameters<typeof actual.SendMessage>) => mocks.sendMessage(...args),
        ResolveTargetAgent: vi.fn(async () => mocks.resolvedTargetAgent),
    };
});

vi.mock('@/components/AttachmentPicker', () => ({
    AttachmentPicker: () => null,
}));

vi.mock('@/data/services/attachments', () => ({
    ComposeMessageWithAttachment: (text: string) => text,
    AttachCapturedFile: vi.fn(async () => ({ ok: true })),
}));

vi.mock('@/chat/mentions/MentionSuggestions', () => ({
    MentionSuggestions: () => null,
}));

import {
    ComputeChartCanvasWidth,
    ComputeLandscapeChartHeight,
    DEFAULT_FALLBACK_HOME_ROUTE,
    LANDSCAPE_CHART_CALLOUT_PX,
    LANDSCAPE_CHART_TOOLBAR_HEIGHT_PX,
    LANDSCAPE_MAX_CONTENT_WIDTH_PX,
    MobileTabBarVisibilityStore,
    NavigateBackOrFallback,
} from '@/navigation/chrome-layout';
import { ResolveShellTabPlan } from '@/navigation/tab-resolver';
import { MobileShellTabBar } from '@/navigation/MobileShellTabBar';
import { MobileInboxThreadDetail } from '@/inbox/MobileInboxThreadDetail';
import { MobileUserViewViewerBody } from '@/explorer/MobileUserViewViewer';
import { ComputeComposerTrayMaxHeight, MJComposer } from '@/chat/composer/MJComposer';
import { MobileArtifactViewerBody } from '@/artifacts/MobileArtifactViewer';
import { GetCachedTargetAgent } from '@/data/services/agents';
import { PrefsStorage, SetDefaultAgent } from '@/data/preferences';
import { ThemeProvider } from '@/theme/ThemeContext';
import RecordDetailScreen from '../../app/(tabs)/(home)/explorer/record/[id]';
import ExplorerViewDetailScreen from '../../app/(tabs)/(home)/explorer/view/[id]';
import ChatThreadScreen from '../../app/(tabs)/(chats)/chat/[id]';

function flattenStyle(raw: unknown): Record<string, unknown> {
    if (!raw) return {};
    if (Array.isArray(raw)) {
        return raw.reduce<Record<string, unknown>>((acc, item) => ({ ...acc, ...flattenStyle(item) }), {});
    }
    return typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
}

const DEFAULT_PLAN = ResolveShellTabPlan({
    BrandTabs: ['home', 'chats', 'apps', 'you'],
    EnabledModules: null,
    ContributedTabs: [],
});

const SAMPLE_INBOX_THREAD: InboxThreadItem = {
    ThreadKey: 'thr-blur-1',
    Subject: 'Android Back Focus Test',
    Preview: 'Leaving Inbox via Android Back must restore the Home tab bar.',
    SenderName: 'Jordan',
    Channel: 'email',
    ReceivedLabel: '2m',
    IsUnread: true,
    IsShared: false,
    IsExternal: false,
    LinkedEntities: [],
    Source: 'inbox',
};

const SAMPLE_CHART_VIEW: LoadedSavedViewExecution = {
    Status: 'ok',
    ViewID: 'view-callout-1',
    ViewName: 'Monthly Revenue & Orders',
    Description: 'Combo chart',
    EntityID: 'E0000001-0000-0000-0000-000000000001',
    EntityName: 'Orders',
    EntityDisplayName: 'Orders',
    ViewTypeLabel: 'Chart',
    DefaultMode: 'chart',
    ActiveMode: 'chart',
    HasChartConfig: true,
    ProjectedFields: ['ID', 'OrderDate', 'TotalAmount', 'OrderCount'],
    Columns: [{ Key: 'OrderDate', Label: 'Order Date' }],
    Rows: [{ RecordId: 'o1', Title: 'ORD-1', Subtitle: '2026-01', Fields: [{ Key: 'OrderDate', Label: 'Order Date', Value: '2026-01' }], Cells: { OrderDate: '2026-01' } }],
    TotalRowCount: 4,
    LoadedRowCount: 4,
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
        TotalRecords: 4,
        RestrictedByFls: false,
    },
    ChartTitle: 'Monthly Revenue & Orders',
    ShowDataLabels: true,
    ShowLegend: true,
    PrimaryValueLabel: 'Total Revenue',
    SecondaryValueLabel: 'Order Volume',
};

const SAMPLE_TABLE_VIEW: LoadedSavedViewExecution = {
    ...SAMPLE_CHART_VIEW,
    ViewID: 'view-rotate-1',
    ViewTypeLabel: 'Table',
    DefaultMode: 'table',
    ActiveMode: 'table',
};

beforeEach(() => {
    PrefsStorage.clearAll();
    MobileTabBarVisibilityStore.Instance.Reset();
    mocks.width = 390;
    mocks.height = 844;
    mocks.insets = { top: 59, right: 0, bottom: 34, left: 0 };
    mocks.pathname = '/';
    mocks.searchParams = {};
    mocks.canGoBack = true;
    mocks.screenFocused = true;
    mocks.useMockNavigation = true;
    mocks.focusListeners.clear();
    mocks.blurListeners.clear();
    mocks.routerBack.mockReset();
    mocks.routerReplace.mockReset();
    mocks.routerPush.mockReset();
    mocks.routerNavigate.mockReset();
    mocks.keyboardDismiss.mockReset();
    mocks.loadSavedViewExecution.mockReset();
    mocks.sendMessage.mockClear();
    mocks.availableAgents = [];
    mocks.resolvedTargetAgent = null;
    mocks.conversationData = null;
});

afterEach(() => {
    MobileTabBarVisibilityStore.Instance.Reset();
});

describe('P1-1: Focus/blur detail-overlay release (Android Back never hides Home tab bar)', () => {
    it('registers detail overlay only while focused and releases immediately on blur while mounted', async () => {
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

        let detailTree!: TestRendererInstance;
        let barTree!: TestRendererInstance;

        await TestRenderer.act(async () => {
            detailTree = TestRenderer.create(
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
            barTree = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileShellTabBar, { Plan: DEFAULT_PLAN, State: navState, Navigation: nav }),
                ),
            );
        });

        // While Inbox thread screen is focused, overlay is active and tab bar is hidden
        expect(MobileTabBarVisibilityStore.Instance.GetDetailOverlayCount()).toBe(1);
        expect(barTree.toJSON()).toBeNull();

        // Android Back switches tab back to Home while Inbox thread stays mounted -> blur fires!
        await TestRenderer.act(async () => {
            mocks.emitBlur();
        });
        expect(MobileTabBarVisibilityStore.Instance.GetDetailOverlayCount()).toBe(0);
        expect(barTree.root.findAllByProps({ testID: 'mobile-shell-tab-bar' })).toHaveLength(1);

        // Returning to Inbox tab re-focuses the mounted detail screen -> tab bar hides again
        await TestRenderer.act(async () => {
            mocks.emitFocus();
        });
        expect(MobileTabBarVisibilityStore.Instance.GetDetailOverlayCount()).toBe(1);
        expect(barTree.toJSON()).toBeNull();

        await TestRenderer.act(async () => {
            detailTree.unmount();
            barTree.unmount();
        });
        expect(MobileTabBarVisibilityStore.Instance.GetDetailOverlayCount()).toBe(0);
    });

    it('does not register overlay if screen mounts unfocused', async () => {
        mocks.screenFocused = false;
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
        expect(MobileTabBarVisibilityStore.Instance.GetDetailOverlayCount()).toBe(0);
        await TestRenderer.act(async () => {
            tree.unmount();
        });
    });
});

describe('P1-2: Cold-start deep-link back fallback (never trapped on detail screen)', () => {
    it('NavigateBackOrFallback calls back() when stack has history and replace("/(tabs)/(home)") when empty', () => {
        const mockRouter = {
            canGoBack: vi.fn(() => true),
            back: vi.fn(),
            replace: vi.fn(),
        };
        NavigateBackOrFallback(DEFAULT_FALLBACK_HOME_ROUTE, mockRouter);
        expect(mockRouter.back).toHaveBeenCalledTimes(1);
        expect(mockRouter.replace).not.toHaveBeenCalled();

        mockRouter.canGoBack.mockReturnValue(false);
        mockRouter.back.mockClear();
        NavigateBackOrFallback(DEFAULT_FALLBACK_HOME_ROUTE, mockRouter);
        expect(mockRouter.back).not.toHaveBeenCalled();
        expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)/(home)');
    });

    it('RecordDetailScreen falls back to router.replace("/(tabs)/(home)") on cold-start approval deep link', async () => {
        mocks.canGoBack = false;
        mocks.searchParams = { id: 'req-42', entity: 'MJ: AI Agent Requests' };

        let tree!: TestRendererInstance;
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(ThemeProvider, null, createElement(RecordDetailScreen)),
            );
        });

        const backBtn = tree.root.findByProps({ testID: 'record-detail-back-btn' });
        await TestRenderer.act(async () => {
            (backBtn.props.onPress as () => void)();
        });

        expect(mocks.routerBack).not.toHaveBeenCalled();
        expect(mocks.routerReplace).toHaveBeenCalledWith('/(tabs)/(home)');

        await TestRenderer.act(async () => {
            tree.unmount();
        });
    });
});

describe('P1-3: Single MobileUserViewViewer instance across portrait ↔ landscape rotation', () => {
    it('preserves selected Chart mode across portrait -> landscape -> portrait rotation without remounting', async () => {
        mocks.searchParams = { id: 'view-rotate-1' };
        mocks.loadSavedViewExecution.mockImplementation(
            async (_target: unknown, opts?: { ModeOverride?: 'chart' | 'cards' | 'table' }): Promise<SavedViewExecutionResult> => {
                if (opts?.ModeOverride === 'chart') {
                    return SAMPLE_CHART_VIEW;
                }
                return SAMPLE_TABLE_VIEW;
            },
        );

        let tree!: TestRendererInstance;
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(ThemeProvider, null, createElement(ExplorerViewDetailScreen)),
            );
            await Promise.resolve();
            await Promise.resolve();
        });

        // Initial load starts in default Table mode
        expect(mocks.loadSavedViewExecution).toHaveBeenCalledTimes(1);
        expect(tree.root.findByProps({ testID: 'view-mode-table' }).props.accessibilityState).toEqual({
            selected: true,
        });

        // User switches mode to Chart in portrait
        await TestRenderer.act(async () => {
            (tree.root.findByProps({ testID: 'view-mode-chart' }).props.onPress as () => void)();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(mocks.loadSavedViewExecution).toHaveBeenCalledTimes(2);
        expect(tree.root.findByProps({ testID: 'view-mode-chart' }).props.accessibilityState).toEqual({
            selected: true,
        });
        expect(tree.root.findAllByProps({ testID: 'view-chart-combo' })).toHaveLength(1);

        // Rotate phone to Landscape (852x393) and re-render the SAME screen
        mocks.width = 852;
        mocks.height = 393;
        mocks.insets = { top: 0, right: 59, bottom: 21, left: 59 };
        await TestRenderer.act(async () => {
            tree.update(createElement(ThemeProvider, null, createElement(ExplorerViewDetailScreen)));
            await Promise.resolve();
        });

        // MUST NOT remount or refetch Table — Chart mode remains selected in landscape!
        expect(mocks.loadSavedViewExecution).toHaveBeenCalledTimes(2);
        expect(tree.root.findByProps({ testID: 'view-mode-chart' }).props.accessibilityState).toEqual({
            selected: true,
        });
        expect(tree.root.findAllByProps({ testID: 'view-landscape-toolbar' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'view-chart-combo' })).toHaveLength(1);

        // Rotate back to Portrait (390x844) -> Chart mode is STILL preserved!
        mocks.width = 390;
        mocks.height = 844;
        mocks.insets = { top: 59, right: 0, bottom: 34, left: 0 };
        await TestRenderer.act(async () => {
            tree.update(createElement(ThemeProvider, null, createElement(ExplorerViewDetailScreen)));
            await Promise.resolve();
        });
        expect(mocks.loadSavedViewExecution).toHaveBeenCalledTimes(2);
        expect(tree.root.findByProps({ testID: 'view-mode-chart' }).props.accessibilityState).toEqual({
            selected: true,
        });

        await TestRenderer.act(async () => {
            tree.unmount();
        });
    });
});

describe('P1-4: MJComposer keyboard dismiss + max-height constrained scrollable tray', () => {
    it('dismisses keyboard on opening "+" and Templates, constrains landscape tray maxHeight, and wraps in ScrollView', async () => {
        mocks.width = 852;
        mocks.height = 393;
        mocks.insets = { top: 0, right: 59, bottom: 21, left: 59 };

        const expectedMaxH = ComputeComposerTrayMaxHeight(393, true);
        expect(expectedMaxH).toBeLessThanOrEqual(148);
        expect(expectedMaxH).toBeGreaterThanOrEqual(88);

        let tree!: TestRendererInstance;
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MJComposer, {
                        OnSend: vi.fn(),
                        AgentName: 'Sage',
                        IncludeBottomSafeArea: true,
                    }),
                ),
            );
        });

        // Tap "+" to open tray -> dismisses keyboard
        await TestRenderer.act(async () => {
            (tree.root.findByProps({ testID: 'composer-actions-toggle' }).props.onPress as () => void)();
        });
        expect(mocks.keyboardDismiss).toHaveBeenCalledTimes(1);

        const tray = tree.root.findByProps({ testID: 'composer-action-tray' });
        const trayStyle = flattenStyle(tray.props.style);
        expect(trayStyle.maxHeight).toBe(expectedMaxH);
        const trayScroll = tree.root.findByProps({ testID: 'composer-action-tray-scroll' });
        expect(trayScroll.type).toBe('ScrollView');

        // Tap Templates -> dismisses keyboard again and renders templates inside constrained scrollable tray
        await TestRenderer.act(async () => {
            (tree.root.findByProps({ testID: 'composer-action-templates' }).props.onPress as () => void)();
        });
        expect(mocks.keyboardDismiss).toHaveBeenCalledTimes(2);
        expect(tree.root.findAllByProps({ testID: 'composer-templates-popover' })).toHaveLength(1);

        // Focusing the TextInput in landscape collapses the tray so keyboard + tray never collide
        await TestRenderer.act(async () => {
            (tree.root.findByProps({ testID: 'composer-input' }).props.onFocus as () => void)();
        });
        expect(tree.root.findAllByProps({ testID: 'composer-action-tray' })).toHaveLength(0);

        await TestRenderer.act(async () => {
            tree.unmount();
        });
    });
});

describe('P1-5: Landscape chart callout height reservation & safe vertical scroll', () => {
    it('subtracts callout height from SVG height and enables scroll when inspecting a category on 852x393', async () => {
        mocks.width = 852;
        mocks.height = 393;
        mocks.insets = { top: 0, right: 59, bottom: 21, left: 59 };

        const withoutCallout = ComputeLandscapeChartHeight({
            ViewportHeight: 393,
            TopInset: 0,
            BottomInset: 21,
            ToolbarHeight: LANDSCAPE_CHART_TOOLBAR_HEIGHT_PX,
            HasAxisHeader: true,
            HasLegend: true,
            HasCallout: false,
        });
        const withCallout = ComputeLandscapeChartHeight({
            ViewportHeight: 393,
            TopInset: 0,
            BottomInset: 21,
            ToolbarHeight: LANDSCAPE_CHART_TOOLBAR_HEIGHT_PX,
            HasAxisHeader: true,
            HasLegend: true,
            HasCallout: true,
        });
        expect(withoutCallout).toBe(258);
        expect(withCallout).toBe(258 - LANDSCAPE_CHART_CALLOUT_PX);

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

        const stage = tree.root.findByProps({ testID: 'view-landscape-chart-canvas' });
        const scrollView = stage.findByProps({ testID: 'view-landscape-chart-scroll' });
        expect(scrollView.props.scrollEnabled).toBe(false);

        const initialSvg = stage.findAllByProps({ width: 686 }).find((n) => n.type === 'Svg');
        expect(initialSvg?.props.height).toBe(258);

        // Tap first transparent category hit-zone rect inside the chart SVG to open callout
        const hitZone = stage.findAllByProps({ fill: 'transparent' })[0];
        await TestRenderer.act(async () => {
            (hitZone.props.onPress as () => void)();
        });

        expect(stage.findAllByProps({ testID: 'view-chart-callout' })).toHaveLength(1);
        const inspectedSvg = stage.findAllByProps({ width: 686 }).find((n) => n.type === 'Svg');
        expect(inspectedSvg?.props.height).toBe(258 - LANDSCAPE_CHART_CALLOUT_PX);
        expect(stage.findByProps({ testID: 'view-landscape-chart-scroll' }).props.scrollEnabled).toBe(true);

        // Tapping same category closes callout and restores full height + non-scrolling canvas
        await TestRenderer.act(async () => {
            (stage.findAllByProps({ fill: 'transparent' })[0].props.onPress as () => void)();
        });
        expect(stage.findAllByProps({ testID: 'view-chart-callout' })).toHaveLength(0);
        const restoredSvg = stage.findAllByProps({ width: 686 }).find((n) => n.type === 'Svg');
        expect(restoredSvg?.props.height).toBe(258);
        expect(stage.findByProps({ testID: 'view-landscape-chart-scroll' }).props.scrollEnabled).toBe(false);

        await TestRenderer.act(async () => {
            tree.unmount();
        });
    });
});

describe('P1-6: Landscape iPad artifact chart width capped to 760pt container', () => {
    it('sizes native line-chart SVG inside MobileArtifactViewer to capped 760pt container and honors onLayout', async () => {
        mocks.width = 1180;
        mocks.height = 820;
        mocks.insets = { top: 24, right: 0, bottom: 20, left: 0 };

        expect(
            ComputeChartCanvasWidth({
                ViewportWidth: 1180,
                LeftInset: 0,
                RightInset: 0,
                HorizontalPadding: 32,
                MaxWidth: LANDSCAPE_MAX_CONTENT_WIDTH_PX,
            }),
        ).toBe(760);

        const chartArtifact: LoadedArtifact = {
            id: 'art-chart-ipad-1',
            name: 'Quarterly ARR Trajectory',
            TypeName: 'Chart',
            ContentType: 'application/json',
            Version: 1,
            VersionCount: 1,
            Versions: [],
            description: 'Line chart across 4 quarters',
            content: '{}',
            kind: 'chart',
            chart: {
                Kind: 'line',
                title: 'ARR',
                Data: [
                    { label: 'Q1', value: 120 },
                    { label: 'Q2', value: 160 },
                    { label: 'Q3', value: 210 },
                    { label: 'Q4', value: 290 },
                ],
            },
        };

        let tree!: TestRendererInstance;
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileArtifactViewerBody, {
                        Artifact: chartArtifact,
                        Loading: false,
                        ErrorMessage: null,
                        SelectedVersionNumber: null,
                        OnSelectVersion: vi.fn(),
                        OnClose: vi.fn(),
                    }),
                ),
            );
        });

        // Chart SVG inside artifact-chart-card must fit inside 760pt column (760 - 28 = 732), NEVER 1120pt!
        const chartCard = tree.root.findByProps({ testID: 'artifact-chart-card' });
        const chartSvgs = chartCard.findAllByProps({ width: 732 }).filter((n) => n.type === 'Svg');
        expect(chartSvgs).toHaveLength(1);

        // When onLayout reports an even narrower measured card width (e.g., split view 520pt), SVG adapts to 492pt
        await TestRenderer.act(async () => {
            (chartCard.props.onLayout as (e: { nativeEvent: { layout: { width: number } } }) => void)({
                nativeEvent: { layout: { width: 520 } },
            });
        });
        expect(chartCard.findAllByProps({ width: 492 }).filter((n) => n.type === 'Svg')).toHaveLength(1);

        await TestRenderer.act(async () => {
            tree.unmount();
        });
    });
});

describe('P1-7: Scrollable compact landscape tab bar for 11-tab plugin-heavy brands', () => {
    it('wraps compact landscape tab pills in a horizontal ScrollView so all 11 tabs stay reachable', async () => {
        mocks.width = 852;
        mocks.height = 393;
        mocks.insets = { top: 0, right: 59, bottom: 21, left: 59 };
        mocks.pathname = '/';

        const pluginTabs = Array.from({ length: 7 }, (_, idx) => ({
            RouteSlug: `plugin-tab-${idx + 1}`,
            Label: `Module ${idx + 1}`,
            Icon: 'Grid' as const,
            Order: idx + 1,
            ResourceDriverClass: `MockModuleResource${idx + 1}`,
        }));
        const elevenTabPlan = ResolveShellTabPlan({
            BrandTabs: ['home', 'chats', 'apps', 'you', ...pluginTabs.map((t) => t.RouteSlug)],
            EnabledModules: null,
            ContributedTabs: pluginTabs,
        });
        expect(elevenTabPlan.OrderedTabs).toHaveLength(11);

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

        let tree!: TestRendererInstance;
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileShellTabBar, { Plan: elevenTabPlan, State: navState, Navigation: nav }),
                ),
            );
        });

        const scroll = tree.root.findByProps({ testID: 'mobile-shell-tab-bar-scroll' });
        expect(scroll.type).toBe('ScrollView');
        expect(scroll.props.horizontal).toBe(true);
        expect(scroll.props.showsHorizontalScrollIndicator).toBe(false);

        // Every one of the 11 tabs is rendered inside the horizontal scroll bar, including the 11th tab
        const eleventhTabSpec = elevenTabPlan.OrderedTabs[10];
        const lastTab = scroll.findByProps({ testID: eleventhTabSpec.TestID });
        await TestRenderer.act(async () => {
            (lastTab.props.onPress as () => void)();
        });
        expect(mocks.routerNavigate).toHaveBeenCalledWith({
            pathname: '/plugin/[slug]',
            params: { slug: eleventhTabSpec.Slug },
        });

        await TestRenderer.act(async () => {
            tree.unmount();
        });
    });
});

describe('P1-8: Composer recipient placeholder matches resolved SendMessage target agent', () => {
    it('displays "Message Agent B…" instead of historical participant "Agent A" when default agent is B', async () => {
        const agentAId = '11111111-1111-1111-1111-111111111111';
        const agentBId = '22222222-2222-2222-2222-222222222222';
        mocks.availableAgents = [
            { ID: agentAId, Name: 'Agent A', Description: null },
            { ID: agentBId, Name: 'Agent B', Description: null },
        ];
        SetDefaultAgent(agentBId, 'Agent B');
        mocks.resolvedTargetAgent = { id: agentBId, name: 'Agent B', description: null };

        // Synchronous cache helper resolves Agent B directly
        expect(GetCachedTargetAgent('', agentBId)).toEqual({
            id: agentBId,
            name: 'Agent B',
            description: null,
        });

        // Historical conversation only had messages from Agent A
        mocks.searchParams = { id: 'conv-hist-1' };
        mocks.conversationData = {
            Conversation: {
                ID: 'conv-hist-1',
                Name: 'Previous chat with Agent A',
                __mj_CreatedAt: new Date('2026-01-01T10:00:00Z'),
                __mj_UpdatedAt: new Date('2026-01-01T10:05:00Z'),
            },
            Messages: [
                {
                    detail: {
                        ID: 'msg-1',
                        ConversationID: 'conv-hist-1',
                        Role: 'AI',
                        Status: 'Complete',
                        Message: 'Hello from Agent A',
                        AgentID: agentAId,
                        Agent: 'Agent A',
                        HiddenToUser: false,
                        __mj_CreatedAt: new Date('2026-01-01T10:01:00Z'),
                    },
                    agentName: 'Agent A',
                },
            ],
            Artifacts: [],
        };

        let tree!: TestRendererInstance;
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(ThemeProvider, null, createElement(ChatThreadScreen)),
            );
            await Promise.resolve();
            await Promise.resolve();
        });

        // Composer placeholder MUST say "Message Agent B…" — NEVER "Message Agent A…"!
        const input = tree.root.findByProps({ testID: 'composer-input' });
        expect(input.props.placeholder).toBe('Message Agent B…');

        // Typing & sending routes to the exact same default agentId (agentBId)
        await TestRenderer.act(async () => {
            (input.props.onChangeText as (t: string) => void)('Follow up question');
        });
        await TestRenderer.act(async () => {
            (tree.root.findByProps({ testID: 'composer-send-btn' }).props.onPress as () => void)();
            await Promise.resolve();
        });
        expect(mocks.sendMessage).toHaveBeenCalledWith(
            expect.objectContaining({
                conversationId: 'conv-hist-1',
                text: 'Follow up question',
                agentId: agentBId,
            }),
        );

        await TestRenderer.act(async () => {
            tree.unmount();
        });
    });
});
