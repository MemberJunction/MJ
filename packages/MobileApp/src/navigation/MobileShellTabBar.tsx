import { useCallback, useEffect, useState } from 'react';
import { Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, usePathname, type Href } from 'expo-router';
import { Icons } from '@/components/Icon';
import {
    ComputeTabBarLayout,
    ShouldShowShellTabBar,
    UseDetailOverlayCount,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import {
    ResolveActiveTabSlug,
    type ResolvedShellTabItem,
    type ResolvedShellTabPlan,
} from '@/navigation/tab-resolver';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Type, type MobileColorPalette } from '@/theme/tokens';

/** Minimal React Navigation BottomTabBarProps subset consumed by {@link MobileShellTabBar}. */
export interface MobileShellTabBarNavigationState {
    // case-violation-ok-legacy-back-compat: React Navigation BottomTabBarProps state contract
    readonly index: number;
    // case-violation-ok-legacy-back-compat: React Navigation BottomTabBarProps state contract
    readonly routes: ReadonlyArray<{
        readonly key: string;
        readonly name: string;
        readonly state?: {
            readonly index?: number;
            readonly routes?: ReadonlyArray<{ readonly name: string }>;
        };
    }>;
}

/** Minimal React Navigation BottomTabBar navigation subset consumed by {@link MobileShellTabBar}. */
export interface MobileShellTabBarNavigation {
    // case-violation-ok-legacy-back-compat: React Navigation BottomTabBarProps navigation contract
    emit: (event: {
        type: 'tabPress';
        target?: string;
        canPreventDefault: true;
    }) => { defaultPrevented?: boolean };
    // case-violation-ok-legacy-back-compat: React Navigation BottomTabBarProps navigation contract
    navigate: (name: string, params?: Record<string, unknown>) => void;
}

/** Props for {@link MobileShellTabBar}. */
export interface MobileShellTabBarProps {
    readonly Plan: ResolvedShellTabPlan;
    readonly State: MobileShellTabBarNavigationState;
    readonly Navigation: MobileShellTabBarNavigation;
}

const MAX_BADGE_DISPLAY_COUNT = 99; // Caps badge pills at "99+" to prevent horizontal overflow

/**
 * Isolated subcomponent so every plugin tab with a `UseBadgeCount` hook invokes its
 * hook unconditionally (respecting React's Rules of Hooks) and renders a badge when > 0.
 */
function PluginTabBadge({
    UseBadgeCount,
    TestID,
    CompactLandscape = false,
}: {
    readonly UseBadgeCount: () => number;
    readonly TestID: string;
    readonly CompactLandscape?: boolean;
}) {
    const styles = UseThemedStyles(createStyles);
    const count = UseBadgeCount();
    if (!Number.isFinite(count) || count <= 0) {
        return null;
    }
    const label = count > MAX_BADGE_DISPLAY_COUNT ? `${MAX_BADGE_DISPLAY_COUNT}+` : String(Math.floor(count));
    return (
        <View style={CompactLandscape ? styles.badgeInline : styles.badge} testID={TestID}>
            <Text style={styles.badgeText}>{label}</Text>
        </View>
    );
}

/**
 * Custom Expo Router bottom tab bar that renders EVERY tab in {@link ResolvedShellTabPlan.OrderedTabs}
 * in exact manifest/plugin order on top-level root tabs, automatically hides on ALL detail/child
 * screens (Chat Thread, Inbox Thread Detail, Saved View / Chart Viewer, Record Detail, Artifact
 * Viewer, Hosted Apps / Library Project & Collection Detail), and adapts to a sleek compact 44px
 * horizontal bar (icon + label side-by-side with horizontal safe-area insets) in Landscape.
 */
export function MobileShellTabBar({ Plan, State: state, Navigation: navigation }: MobileShellTabBarProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const detailOverlayCount = UseDetailOverlayCount();
    const pathname = usePathname();
    const [androidKeyboardVisible, setAndroidKeyboardVisible] = useState(false);

    useEffect(() => {
        if (Platform.OS !== 'android') {
            return undefined;
        }
        const showSub = Keyboard.addListener('keyboardDidShow', () => setAndroidKeyboardVisible(true));
        const hideSub = Keyboard.addListener('keyboardDidHide', () => setAndroidKeyboardVisible(false));
        return () => {
            showSub.remove();
            hideSub.remove();
        };
    }, []);

    const focusedRoute = state.routes[state.index];
    const nestedRoutes = focusedRoute?.state?.routes;
    const nestedIndex = focusedRoute?.state?.index ?? (nestedRoutes ? nestedRoutes.length - 1 : -1);
    const topNestedRouteName =
        nestedRoutes && nestedIndex >= 0 ? nestedRoutes[nestedIndex]?.name : undefined;

    const activeSlug = ResolveActiveTabSlug({
        FocusedRouteName: focusedRoute?.name ?? null,
        Pathname: pathname,
        OrderedTabs: Plan.OrderedTabs,
    });

    const handlePressTab = useCallback(
        (item: ResolvedShellTabItem) => {
            if (item.Kind === 'built-in' && item.BuiltInGroupName) {
                const targetRoute = state.routes.find((r) => r.name === item.BuiltInGroupName);
                const event = navigation.emit({
                    type: 'tabPress',
                    target: targetRoute?.key,
                    canPreventDefault: true,
                });
                if (!event.defaultPrevented) {
                    const targetNestedRoutes = targetRoute?.state?.routes;
                    const targetNestedIndex =
                        targetRoute?.state?.index ?? (targetNestedRoutes ? targetNestedRoutes.length - 1 : -1);
                    const targetTopNestedName =
                        targetNestedRoutes && targetNestedIndex >= 0
                            ? targetNestedRoutes[targetNestedIndex]?.name
                            : undefined;
                    const homeHasPluginOnTop =
                        item.Slug === 'home' &&
                        (pathname.startsWith('/plugin/') ||
                            (typeof targetTopNestedName === 'string' && targetTopNestedName.startsWith('plugin/')));

                    if (homeHasPluginOnTop) {
                        router.replace('/' as Href);
                    } else if (item.Slug === 'home') {
                        navigation.navigate(item.BuiltInGroupName, { screen: 'index' });
                    } else {
                        navigation.navigate(item.BuiltInGroupName);
                    }
                }
                return;
            }

            if (item.Kind === 'route' && item.RoutePath) {
                const routeHref = item.RoutePath as Href;
                if (typeof router.navigate === 'function') {
                    router.navigate(routeHref);
                } else {
                    router.push(routeHref);
                }
                return;
            }

            if (item.Slug === 'inbox') {
                const inboxRoute = state.routes.find((r) => r.name === '(inbox)');
                const event = navigation.emit({
                    type: 'tabPress',
                    target: inboxRoute?.key,
                    canPreventDefault: true,
                });
                if (!event.defaultPrevented) {
                    if (inboxRoute) {
                        navigation.navigate('(inbox)');
                    } else {
                        router.push('/inbox' as Href);
                    }
                }
                return;
            }

            const pluginHref = {
                pathname: '/plugin/[slug]',
                params: { slug: item.Slug },
            } as Href;
            if (typeof router.navigate === 'function') {
                router.navigate(pluginHref);
            } else {
                router.push(pluginHref);
            }
        },
        [navigation, pathname, state.routes],
    );

    const visible = ShouldShowShellTabBar({
        Pathname: pathname,
        FocusedGroupName: focusedRoute?.name ?? null,
        NestedStackDepth: nestedRoutes?.length ?? 0,
        TopNestedRouteName: topNestedRouteName ?? null,
        OrderedTabs: Plan.OrderedTabs,
        DetailOverlayCount: detailOverlayCount,
    });

    if (androidKeyboardVisible || !visible) {
        return null;
    }

    const layout = ComputeTabBarLayout({
        Width: viewport.Width,
        Height: viewport.Height,
        Insets: {
            Top: viewport.Insets.top,
            Right: viewport.Insets.right,
            Bottom: viewport.Insets.bottom,
            Left: viewport.Insets.left,
        },
        PlatformOS: Platform.OS,
    });

    const barDynamicStyle = {
        minHeight: layout.CompactLandscape ? layout.BarHeight + layout.PaddingBottom : layout.BarHeight,
        paddingTop: layout.PaddingTop,
        paddingBottom: layout.PaddingBottom,
        paddingLeft: layout.PaddingLeft,
        paddingRight: layout.PaddingRight,
    };

    const tabItems = Plan.OrderedTabs.map((item) => {
        const focused = activeSlug !== null && activeSlug === item.Slug;
        const tint = focused ? Colors.brand : Colors.ink3;
        const IconComponent = Icons[item.Icon] ?? Icons.Grid;
        const badgeHook = item.PluginContribution?.UseBadgeCount;

        return (
            <Pressable
                key={item.Slug}
                testID={item.TestID}
                accessibilityRole="tab"
                accessibilityState={{ selected: focused }}
                accessibilityLabel={item.Label}
                onPress={() => handlePressTab(item)}
                style={[styles.item, layout.CompactLandscape && styles.itemLandscape]}
            >
                {layout.CompactLandscape ? (
                    <View style={[styles.landscapePill, focused && styles.landscapePillActive]}>
                        <IconComponent
                            size={layout.IconSize}
                            color={tint}
                            strokeWidth={focused ? 2.3 : 1.9}
                        />
                        <Text
                            numberOfLines={1}
                            style={[
                                styles.labelLandscape,
                                focused && styles.labelActive,
                                { color: tint },
                            ]}
                        >
                            {item.Label}
                        </Text>
                        {badgeHook ? (
                            <PluginTabBadge
                                UseBadgeCount={badgeHook}
                                TestID={`${item.TestID}-badge`}
                                CompactLandscape
                            />
                        ) : null}
                    </View>
                ) : (
                    <>
                        <View style={[styles.iconWrap, focused && styles.iconWrapActive]}>
                            <IconComponent
                                size={layout.IconSize}
                                color={tint}
                                strokeWidth={focused ? 2.3 : 1.9}
                            />
                            {badgeHook ? (
                                <PluginTabBadge
                                    UseBadgeCount={badgeHook}
                                    TestID={`${item.TestID}-badge`}
                                />
                            ) : null}
                        </View>
                        <Text
                            numberOfLines={1}
                            style={[styles.label, focused && styles.labelActive, { color: tint }]}
                        >
                            {item.Label}
                        </Text>
                    </>
                )}
            </Pressable>
        );
    });

    return (
        <View
            testID="mobile-shell-tab-bar"
            accessibilityRole="tablist"
            accessibilityHint={layout.CompactLandscape ? 'landscape-compact' : 'portrait'}
            style={[styles.bar, layout.CompactLandscape && styles.barLandscape, barDynamicStyle]}
        >
            {layout.CompactLandscape ? (
                <ScrollView
                    testID="mobile-shell-tab-bar-scroll"
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    bounces={false}
                    style={styles.landscapeScroll}
                    contentContainerStyle={styles.landscapeScrollContent}
                >
                    {tabItems}
                </ScrollView>
            ) : (
                tabItems
            )}
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        bar: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-around',
            backgroundColor: Colors.surface,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: Colors.line2,
        },
        barLandscape: {
            justifyContent: 'center',
        },
        landscapeScroll: {
            flexGrow: 0,
            width: '100%',
        },
        landscapeScrollContent: {
            flexGrow: 1,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
        },
        item: {
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            paddingVertical: 2,
            gap: 2,
        },
        itemLandscape: {
            flex: 0,
            minHeight: 44,
            paddingVertical: 0,
            paddingHorizontal: 2,
        },
        landscapePill: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            height: 32,
            paddingHorizontal: 14,
            borderRadius: Radius.pill,
        },
        landscapePillActive: {
            backgroundColor: Colors.brandSoft,
        },
        iconWrap: {
            position: 'relative',
            alignItems: 'center',
            justifyContent: 'center',
            width: 48,
            height: 28,
            borderRadius: 14,
        },
        iconWrapActive: {
            backgroundColor: Colors.brandSoft,
        },
        badge: {
            position: 'absolute',
            top: -3,
            right: 2,
            minWidth: 16,
            height: 16,
            paddingHorizontal: 4,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brand,
            alignItems: 'center',
            justifyContent: 'center',
        },
        badgeInline: {
            minWidth: 16,
            height: 16,
            paddingHorizontal: 4,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brand,
            alignItems: 'center',
            justifyContent: 'center',
        },
        badgeText: {
            color: Colors.inverse,
            fontSize: 10,
            fontWeight: Type.bold,
            lineHeight: 12,
        },
        label: {
            fontSize: 11,
            fontWeight: Type.medium,
            marginTop: 2,
        },
        labelLandscape: {
            fontSize: 12.5,
            fontWeight: Type.medium,
        },
        labelActive: {
            fontWeight: Type.semibold,
        },
    });
