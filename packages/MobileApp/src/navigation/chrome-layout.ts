/**
 * @fileoverview Shared responsive viewport, horizontal safe-area inset, landscape chrome,
 * full-bleed chart sizing, and bottom tab bar visibility utilities for MJ Mobile.
 *
 * Centralizes all geometry & visibility rules so every screen applies consistent `left` / `right`
 * Dynamic Island / notch insets, compact 44px landscape headers & tab bars, full-bleed landscape
 * chart canvases, and automatic bottom tab bar hiding on every detail/child screen.
 */

import { useEffect, useSyncExternalStore } from 'react';
import { Platform, useWindowDimensions, type ViewStyle } from 'react-native';
import { useSafeAreaInsets, type EdgeInsets } from 'react-native-safe-area-context';
import * as ExpoRouter from 'expo-router';
import type { Href } from 'expo-router';
import { BaseSingleton } from '@memberjunction/global';
import type { ResolvedShellTabItem } from '@/navigation/tab-resolver';

/** Compact single-row header height in landscape orientation. */
export const COMPACT_HEADER_HEIGHT_PX = 44; // Standard iOS/Android compact landscape toolbar height
/** Standard navigation header height in portrait orientation. */
export const STANDARD_HEADER_HEIGHT_PX = 56; // Standard mobile portrait navigation header height
/** Sleek horizontal bottom tab bar row height on root tabs in landscape. */
export const LANDSCAPE_TAB_BAR_HEIGHT_PX = 44; // Reclaims ~36px vs portrait while keeping 44pt hit targets
/** Minimum portrait iOS bottom tab bar height. */
export const PORTRAIT_TAB_BAR_MIN_HEIGHT_IOS_PX = 76; // Matches native iOS portrait tab bar + home indicator
/** Minimum portrait Android bottom tab bar height. */
export const PORTRAIT_TAB_BAR_MIN_HEIGHT_ANDROID_PX = 60; // Matches Material portrait bottom nav bar
/** Maximum bottom inset applied to compact landscape tab bar to keep home-indicator clearance sleek. */
export const MAX_LANDSCAPE_TAB_BAR_BOTTOM_INSET_PX = 10; // Clears iOS landscape home bar without wasting vertical height
/** Minimum horizontal safe padding inside the compact landscape tab bar. */
export const MIN_LANDSCAPE_TAB_BAR_HORIZONTAL_PADDING_PX = 12; // Prevents edge tabs from touching screen edges
/** Balanced readable content width cap for centered landscape lists, forms, and chat threads. */
export const LANDSCAPE_MAX_CONTENT_WIDTH_PX = 760; // Prevents ultra-wide stretched prose/cards in landscape
/** Single-row top toolbar height for Charts / Saved Views in landscape. */
export const LANDSCAPE_CHART_TOOLBAR_HEIGHT_PX = 44; // Single 44px toolbar combining back, title, mode switcher, and refresh
/** Default portrait SVG chart height for dual Y-axes and category labels. */
export const DEFAULT_PORTRAIT_CHART_HEIGHT_PX = 230; // Tall enough for dual Y-axes, angled X labels, and bar annotations
/** Minimum SVG chart height so Y-axes, bars, and category labels remain legible on short viewports. */
export const MIN_CHART_CANVAS_HEIGHT_PX = 180; // Floor preventing axis/label collision on compact landscape screens
/** Reduced SVG chart height floor when a tapped category inspection callout shares the landscape canvas. */
export const MIN_CHART_CANVAS_HEIGHT_WITH_CALLOUT_PX = 136; // Preserves legible plot + callout inside 393pt landscape viewports
/** Reserved vertical height for a tapped chart category inspection callout in landscape. */
export const LANDSCAPE_CHART_CALLOUT_PX = 78; // Covers callout header, drilldown button, metric row, and padding
/** Minimum horizontal chart canvas width so both Y-axes remain readable. */
export const MIN_CHART_CANVAS_WIDTH_PX = 240; // Floor preserving left & right Y-axis legibility
/** Default root tab fallback when a detail screen has no back history (e.g. cold-start deep link). */
export const DEFAULT_FALLBACK_HOME_ROUTE = '/(tabs)/(home)' as const;

const LANDSCAPE_SAFE_EDGE_BREATHING_PX = 12; // Extra horizontal gutter beyond Dynamic Island / notch safe-area inset
const LANDSCAPE_CHART_CHROME_PADDING_PX = 26; // Combined container + chart card vertical padding in landscape
const LANDSCAPE_CHART_AXIS_HEADER_PX = 18; // Compact primary/secondary axis label row above landscape SVG
const LANDSCAPE_CHART_LEGEND_PX = 26; // Compact single-row legend below landscape SVG
const LANDSCAPE_CHART_BANNER_PX = 44; // Optional truncation warning notice height when present
const LANDSCAPE_CHART_DRILLDOWN_PX = 38; // Optional active drill-down filter chip row height
const LANDSCAPE_CHART_CTA_PX = 44; // Optional "Open in Data Explorer" button height in artifact sheet
const PORTRAIT_TAB_BAR_IOS_BOTTOM_FALLBACK_PX = 20; // Default iOS portrait bottom padding when inset is 0
const PORTRAIT_TAB_BAR_ANDROID_BOTTOM_FALLBACK_PX = 8; // Default Android portrait bottom padding when inset is 0
const PORTRAIT_TAB_BAR_TOP_PADDING_PX = 6; // Top breathing room above portrait tab icons
const LANDSCAPE_TAB_BAR_ICON_SIZE_PX = 17; // Crisp side-by-side icon size in compact 44px landscape tab bar
const PORTRAIT_TAB_BAR_ICON_SIZE_PX = 21; // Standard stacked icon size in portrait tab bar

const ZERO_INSETS: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };

/** Horizontal safe-area inset input accepted by pure geometry helpers. */
export interface HorizontalInsetValues {
    readonly Left?: number;
    readonly Right?: number;
}

/** Resolved viewport & safe-area snapshot returned by {@link UseMobileViewport}. */
export interface MobileViewportMetrics {
    readonly Width: number;
    readonly Height: number;
    readonly IsLandscape: boolean;
    readonly Insets: EdgeInsets;
    readonly HeaderHeight: number;
}

/** Computed geometry for {@link MobileShellTabBar} across portrait and landscape viewports. */
export interface TabBarLayoutMetrics {
    readonly CompactLandscape: boolean;
    readonly BarHeight: number;
    readonly PaddingTop: number;
    readonly PaddingBottom: number;
    readonly PaddingLeft: number;
    readonly PaddingRight: number;
    readonly ItemDirection: 'row' | 'column';
    readonly IconSize: number;
}

/** Parameters for {@link ComputeTabBarLayout}. */
export interface ComputeTabBarLayoutParams {
    readonly Width: number;
    readonly Height: number;
    readonly Insets: {
        readonly Top?: number;
        readonly Right?: number;
        readonly Bottom?: number;
        readonly Left?: number;
    };
    readonly PlatformOS?: string;
}

/** Parameters for {@link ShouldShowShellTabBar}. */
export interface ShellTabBarVisibilityParams {
    readonly Pathname?: string | null;
    readonly FocusedGroupName?: string | null;
    readonly NestedStackDepth?: number;
    readonly TopNestedRouteName?: string | null;
    readonly OrderedTabs: readonly ResolvedShellTabItem[];
    readonly DetailOverlayCount?: number;
}

/** Parameters for {@link ComputeLandscapeChartHeight}. */
export interface LandscapeChartHeightParams {
    readonly ViewportHeight: number;
    readonly TopInset?: number;
    readonly BottomInset?: number;
    readonly ToolbarHeight?: number;
    readonly HasAxisHeader?: boolean;
    readonly HasLegend?: boolean;
    readonly HasNoticeBanner?: boolean;
    readonly HasDrilldownBanner?: boolean;
    readonly HasExplorerCta?: boolean;
    readonly HasCallout?: boolean;
    readonly ExtraVerticalPadding?: number;
}

/** Parameters for {@link ComputeChartCanvasWidth}. */
export interface ChartCanvasWidthParams {
    readonly ViewportWidth: number;
    readonly LeftInset?: number;
    readonly RightInset?: number;
    readonly HorizontalPadding?: number;
    /** Optional container max-width cap (e.g. 760pt tablet content column) so charts never clip. */
    readonly MaxWidth?: number;
}

/** Minimal router contract accepted by {@link NavigateBackOrFallback}. */
export interface BackNavigationRouter {
    // case-violation-ok-legacy-back-compat: Expo Router imperative API method name
    readonly canGoBack?: () => boolean;
    // case-violation-ok-legacy-back-compat: Expo Router imperative API method name
    readonly back: () => void;
    // case-violation-ok-legacy-back-compat: Expo Router imperative API method name
    readonly replace: (href: Href) => void;
}

/**
 * Returns `true` when the viewport is in landscape orientation (`width > height`).
 */
export function IsLandscapeViewport(width: number, height: number): boolean {
    return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 && width > height;
}

/**
 * Computes `paddingLeft` and `paddingRight` that respect horizontal safe-area insets
 * (iPhone Dynamic Island / notch / rounded corners in landscape) while preserving exact
 * `basePadding` in portrait when `left` and `right` insets are `0`.
 */
export function ComputeHorizontalSafePadding(
    insets: HorizontalInsetValues | EdgeInsets | null | undefined,
    basePadding = 0,
): Pick<ViewStyle, 'paddingLeft' | 'paddingRight'> {
    const rawLeft = insets && 'left' in insets ? insets.left : insets?.Left ?? 0;
    const rawRight = insets && 'right' in insets ? insets.right : insets?.Right ?? 0;
    const left = Number.isFinite(rawLeft) ? Math.max(0, rawLeft) : 0;
    const right = Number.isFinite(rawRight) ? Math.max(0, rawRight) : 0;
    const base = Number.isFinite(basePadding) ? Math.max(0, basePadding) : 0;
    const gutter = Math.min(base, LANDSCAPE_SAFE_EDGE_BREATHING_PX);
    return {
        paddingLeft: left > 0 ? left + gutter : base,
        paddingRight: right > 0 ? right + gutter : base,
    };
}

/**
 * Computes the portrait vs compact 44px landscape layout metrics for {@link MobileShellTabBar}.
 */
export function ComputeTabBarLayout(params: ComputeTabBarLayoutParams): TabBarLayoutMetrics {
    const isLandscape = IsLandscapeViewport(params.Width, params.Height);
    const left = Math.max(0, params.Insets.Left ?? 0);
    const right = Math.max(0, params.Insets.Right ?? 0);
    const bottom = Math.max(0, params.Insets.Bottom ?? 0);
    const os = params.PlatformOS ?? Platform.OS;

    if (isLandscape) {
        const compactBottom = bottom > 0 ? Math.min(bottom, MAX_LANDSCAPE_TAB_BAR_BOTTOM_INSET_PX) : 0;
        return {
            CompactLandscape: true,
            BarHeight: LANDSCAPE_TAB_BAR_HEIGHT_PX,
            PaddingTop: 0,
            PaddingBottom: compactBottom,
            PaddingLeft: Math.max(left, MIN_LANDSCAPE_TAB_BAR_HORIZONTAL_PADDING_PX),
            PaddingRight: Math.max(right, MIN_LANDSCAPE_TAB_BAR_HORIZONTAL_PADDING_PX),
            ItemDirection: 'row',
            IconSize: LANDSCAPE_TAB_BAR_ICON_SIZE_PX,
        };
    }

    const portraitBottom = Math.max(
        bottom,
        os === 'ios' ? PORTRAIT_TAB_BAR_IOS_BOTTOM_FALLBACK_PX : PORTRAIT_TAB_BAR_ANDROID_BOTTOM_FALLBACK_PX,
    );
    return {
        CompactLandscape: false,
        BarHeight: os === 'ios' ? PORTRAIT_TAB_BAR_MIN_HEIGHT_IOS_PX : PORTRAIT_TAB_BAR_MIN_HEIGHT_ANDROID_PX,
        PaddingTop: PORTRAIT_TAB_BAR_TOP_PADDING_PX,
        PaddingBottom: portraitBottom,
        PaddingLeft: left,
        PaddingRight: right,
        ItemDirection: 'column',
        IconSize: PORTRAIT_TAB_BAR_ICON_SIZE_PX,
    };
}

/**
 * Computes the dynamic full-bleed SVG height for a landscape chart so both Y-axes,
 * bars/lines, and legend fit inside 100% of remaining viewport height without vertical scrolling.
 */
export function ComputeLandscapeChartHeight(params: LandscapeChartHeightParams): number {
    const viewportHeight = Number.isFinite(params.ViewportHeight) ? params.ViewportHeight : 0;
    const topInset = Math.max(0, params.TopInset ?? 0);
    const bottomInset = Math.max(0, params.BottomInset ?? 0);
    const toolbarHeight = Math.max(0, params.ToolbarHeight ?? LANDSCAPE_CHART_TOOLBAR_HEIGHT_PX);
    const extraPad = Math.max(0, params.ExtraVerticalPadding ?? LANDSCAPE_CHART_CHROME_PADDING_PX);
    const axisHeaderPx = params.HasAxisHeader ? LANDSCAPE_CHART_AXIS_HEADER_PX : 0;
    const legendPx = params.HasLegend ? LANDSCAPE_CHART_LEGEND_PX : 0;
    const bannerPx =
        (params.HasNoticeBanner ? LANDSCAPE_CHART_BANNER_PX : 0) +
        (params.HasDrilldownBanner ? LANDSCAPE_CHART_DRILLDOWN_PX : 0) +
        (params.HasExplorerCta ? LANDSCAPE_CHART_CTA_PX : 0);
    const calloutPx = params.HasCallout ? LANDSCAPE_CHART_CALLOUT_PX : 0;
    const minHeight = params.HasCallout
        ? MIN_CHART_CANVAS_HEIGHT_WITH_CALLOUT_PX
        : MIN_CHART_CANVAS_HEIGHT_PX;

    const available =
        viewportHeight -
        topInset -
        bottomInset -
        toolbarHeight -
        extraPad -
        axisHeaderPx -
        legendPx -
        bannerPx -
        calloutPx;
    return Math.max(minHeight, Math.floor(available));
}

/**
 * Computes available chart canvas width after subtracting both left & right safe-area insets
 * (Dynamic Island / notch) and horizontal card padding, optionally bounded by a container `MaxWidth`.
 */
export function ComputeChartCanvasWidth(params: ChartCanvasWidthParams): number {
    const viewportWidth = Number.isFinite(params.ViewportWidth) ? params.ViewportWidth : 0;
    const leftInset = Math.max(0, params.LeftInset ?? 0);
    const rightInset = Math.max(0, params.RightInset ?? 0);
    const horizontalPadding = Math.max(0, params.HorizontalPadding ?? 0);
    const rawAvailable = Math.floor(viewportWidth - leftInset - rightInset - horizontalPadding);
    const cappedAvailable =
        params.MaxWidth !== undefined && Number.isFinite(params.MaxWidth) && params.MaxWidth > 0
            ? Math.min(rawAvailable, Math.floor(params.MaxWidth))
            : rawAvailable;
    return Math.max(MIN_CHART_CANVAS_WIDTH_PX, cappedAvailable);
}

/**
 * Navigates back when the stack has history (`router.canGoBack() === true`), or replaces
 * with `fallbackRoute` (default `'/(tabs)/(home)'`) when entered directly via a cold-start
 * deep link (e.g. `memberjunction://approval/<id>`) so users are never trapped on a detail
 * screen with the bottom tab bar hidden.
 */
export function NavigateBackOrFallback(
    fallbackRoute: Href = DEFAULT_FALLBACK_HOME_ROUTE as Href,
    navRouter: BackNavigationRouter = ExpoRouter.router,
): void {
    if (typeof navRouter.canGoBack === 'function' && navRouter.canGoBack()) {
        navRouter.back();
        return;
    }
    navRouter.replace(fallbackRoute);
}

const ROOT_BUILT_IN_PATHS = new Set<string>([
    '/',
    '/index',
    '/conversations',
    '/apps',
    '/profile',
    '/inbox',
]);

const DETAIL_PATH_PREFIXES: readonly string[] = [
    '/chat/',
    '/apps/',
    '/explorer/view/',
    '/explorer/record/',
    '/explorer/entity/',
    '/explorer/query/',
    '/explorer/dashboard/',
    '/artifact/',
    '/artifacts/',
];

const DETAIL_STACK_ROUTE_NAMES = new Set<string>([
    'chat/[id]',
    'apps/[appid]',
    'explorer/view/[id]',
    'explorer/record/[id]',
    'explorer/record/[id]/edit',
    'explorer/entity/[name]',
    'explorer/query/[id]',
    'explorer/dashboard/[id]',
    'explorer/dashboard/new',
    'artifact/[id]',
    'artifacts/[id]',
]);

const ROOT_STACK_ROUTE_NAMES = new Set<string>([
    'index',
    'conversations',
    'apps',
    'profile',
    'inbox',
    'plugin/[slug]',
]);

function normalizeRoutePath(raw: string | null | undefined): string {
    const trimmed = (raw ?? '').trim().toLowerCase();
    if (!trimmed) return '';
    const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? '';
    if (withoutQuery.length > 1 && withoutQuery.endsWith('/')) {
        return withoutQuery.slice(0, -1);
    }
    return withoutQuery;
}

/**
 * Determines whether {@link MobileShellTabBar} should be visible.
 *
 * Returns `false` on ALL detail/child screens (Chat Thread, Inbox Thread Detail, Chart / Saved
 * View Viewer, Entity Record Detail/Edit, Artifact Viewer/Dock, Hosted App / Library Project &
 * Collection Detail, and Data Explorer child routes) so the bottom tab bar appears ONLY on
 * top-level root tabs (`Home`, `Chats`, `Apps`, `You`, plus any configured brand root tabs).
 */
export function ShouldShowShellTabBar(params: ShellTabBarVisibilityParams): boolean {
    if ((params.DetailOverlayCount ?? 0) > 0) {
        return false;
    }

    const topRoute = (params.TopNestedRouteName ?? '').trim().toLowerCase();
    if (topRoute && DETAIL_STACK_ROUTE_NAMES.has(topRoute)) {
        return false;
    }

    const configuredRoutePaths = new Set<string>();
    const configuredPluginSlugs = new Set<string>();
    for (const tab of params.OrderedTabs) {
        if (tab.Kind === 'route' && tab.RoutePath) {
            configuredRoutePaths.add(normalizeRoutePath(tab.RoutePath));
        } else if (tab.Kind === 'plugin') {
            configuredPluginSlugs.add(tab.Slug.trim().toLowerCase());
        }
    }

    const path = normalizeRoutePath(params.Pathname);
    if (path) {
        for (const prefix of DETAIL_PATH_PREFIXES) {
            if (path.startsWith(prefix)) {
                return false;
            }
        }

        if (ROOT_BUILT_IN_PATHS.has(path)) {
            return true;
        }

        if (configuredRoutePaths.has(path)) {
            return true;
        }

        const pluginMatch = /^\/plugin\/([^/]+)$/.exec(path);
        if (pluginMatch?.[1]) {
            let slug = pluginMatch[1];
            try {
                slug = decodeURIComponent(slug).trim().toLowerCase();
            } catch {
                // Keep raw slug on malformed percent-encoding
            }
            return configuredPluginSlugs.has(slug);
        }

        return false;
    }

    if ((params.NestedStackDepth ?? 0) > 1 && topRoute && !ROOT_STACK_ROUTE_NAMES.has(topRoute)) {
        return false;
    }

    return true;
}

/**
 * Process-wide reactive registry tracking in-component detail overlays (such as
 * `MobileInboxThreadDetail` and `MobileLibraryScreen` Project/Collection detail views)
 * that drill down within React state without changing the Expo Router URL, so
 * {@link MobileShellTabBar} hides cleanly whenever any detail view is active.
 */
export class MobileTabBarVisibilityStore extends BaseSingleton<MobileTabBarVisibilityStore> {
    private readonly activeDetailKeys = new Set<string>();
    private readonly listeners = new Set<() => void>();

    public constructor() {
        super();
    }

    /** Singleton accessor backed by `@memberjunction/global` Global Object Store. */
    public static get Instance(): MobileTabBarVisibilityStore {
        return MobileTabBarVisibilityStore.getInstance<MobileTabBarVisibilityStore>();
    }

    /** Registers an active in-screen detail view key, hiding the bottom tab bar. */
    public PushDetailOverlay(key: string): void {
        if (!key || this.activeDetailKeys.has(key)) return;
        this.activeDetailKeys.add(key);
        this.emit();
    }

    /** Releases a previously registered detail view key. */
    public PopDetailOverlay(key: string): void {
        if (!key || !this.activeDetailKeys.has(key)) return;
        this.activeDetailKeys.delete(key);
        this.emit();
    }

    /** Returns the number of active in-screen detail overlays currently hiding the tab bar. */
    public GetDetailOverlayCount(): number {
        return this.activeDetailKeys.size;
    }

    /** Subscribes to overlay count changes (compatible with `useSyncExternalStore`). */
    public Subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    /** Clears all active detail overlays (for sign-out or unit test teardown). */
    public Reset(): void {
        if (this.activeDetailKeys.size === 0) return;
        this.activeDetailKeys.clear();
        this.emit();
    }

    private emit(): void {
        for (const listener of this.listeners) {
            listener();
        }
    }
}

interface ScreenFocusNavigation {
    readonly isFocused?: () => boolean;
    readonly addListener?: (event: 'focus' | 'blur', listener: () => void) => () => void;
}

/**
 * Safely resolves the enclosing React Navigation screen object when mounted inside Expo Router,
 * returning `null` in isolated unit tests or standalone previews rendered without a navigator.
 */
function useOptionalScreenNavigation(): ScreenFocusNavigation | null {
    try {
        if ('useNavigation' in ExpoRouter) {
            const candidate = (
                ExpoRouter as { readonly useNavigation?: () => ScreenFocusNavigation | null }
            ).useNavigation;
            if (typeof candidate === 'function') {
                return candidate() ?? null;
            }
        }
    } catch {
        // Rendered outside a NavigationContainer (e.g. isolated unit tests).
    }
    return null;
}

/**
 * Hides {@link MobileShellTabBar} while `active` is `true` AND the enclosing screen is focused,
 * releasing the overlay immediately on `blur` or unmount so Android Back returning to Home
 * while a tab screen remains mounted never leaves the bottom tab bar permanently hidden.
 */
export function UseHideBottomTabBar(active: boolean, key: string): void {
    const navigation = useOptionalScreenNavigation();

    useEffect(() => {
        if (!active) {
            MobileTabBarVisibilityStore.Instance.PopDetailOverlay(key);
            return undefined;
        }

        if (
            navigation &&
            typeof navigation.isFocused === 'function' &&
            typeof navigation.addListener === 'function'
        ) {
            const syncFocusState = (focused: boolean) => {
                if (focused) {
                    MobileTabBarVisibilityStore.Instance.PushDetailOverlay(key);
                } else {
                    MobileTabBarVisibilityStore.Instance.PopDetailOverlay(key);
                }
            };

            syncFocusState(navigation.isFocused());
            const unsubscribeFocus = navigation.addListener('focus', () => syncFocusState(true));
            const unsubscribeBlur = navigation.addListener('blur', () => syncFocusState(false));
            return () => {
                unsubscribeFocus();
                unsubscribeBlur();
                MobileTabBarVisibilityStore.Instance.PopDetailOverlay(key);
            };
        }

        MobileTabBarVisibilityStore.Instance.PushDetailOverlay(key);
        return () => {
            MobileTabBarVisibilityStore.Instance.PopDetailOverlay(key);
        };
    }, [active, key, navigation]);
}

/** Subscribes to the live count of active in-screen detail overlays. */
export function UseDetailOverlayCount(): number {
    return useSyncExternalStore(
        (listener) => MobileTabBarVisibilityStore.Instance.Subscribe(listener),
        () => MobileTabBarVisibilityStore.Instance.GetDetailOverlayCount(),
        () => MobileTabBarVisibilityStore.Instance.GetDetailOverlayCount(),
    );
}

/**
 * Safe wrapper around `useSafeAreaInsets()` that degrades cleanly to zero insets if a
 * component is rendered outside `<SafeAreaProvider>` (e.g. isolated unit tests).
 */
export function UseSafeAreaInsetsSafe(): EdgeInsets {
    try {
        const insets = useSafeAreaInsets();
        if (insets && typeof insets.left === 'number' && typeof insets.right === 'number') {
            return insets;
        }
        return ZERO_INSETS;
    } catch {
        return ZERO_INSETS;
    }
}

/**
 * Reactive viewport & safe-area metrics hook combining `useWindowDimensions()` and
 * {@link UseSafeAreaInsetsSafe}.
 */
export function UseMobileViewport(): MobileViewportMetrics {
    const { width, height } = useWindowDimensions();
    const insets = UseSafeAreaInsetsSafe();
    const isLandscape = IsLandscapeViewport(width, height);
    return {
        Width: width,
        Height: height,
        IsLandscape: isLandscape,
        Insets: insets,
        HeaderHeight: isLandscape ? COMPACT_HEADER_HEIGHT_PX : STANDARD_HEADER_HEIGHT_PX,
    };
}
