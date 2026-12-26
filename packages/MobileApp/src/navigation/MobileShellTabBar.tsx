import { useCallback, useEffect, useState } from 'react';
import { Keyboard, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, usePathname, type Href } from 'expo-router';
import { Icons } from '@/components/Icon';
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

/**
 * Isolated subcomponent so every plugin tab with a `UseBadgeCount` hook invokes its
 * hook unconditionally (respecting React's Rules of Hooks) and renders a badge when > 0.
 */
function PluginTabBadge({
    UseBadgeCount,
    TestID,
}: {
    readonly UseBadgeCount: () => number;
    readonly TestID: string;
}) {
    const styles = UseThemedStyles(createStyles);
    const count = UseBadgeCount();
    if (!Number.isFinite(count) || count <= 0) {
        return null;
    }
    const label = count > 99 ? '99+' : String(Math.floor(count));
    return (
        <View style={styles.badge} testID={TestID}>
            <Text style={styles.badgeText}>{label}</Text>
        </View>
    );
}

/**
 * Custom Expo Router bottom tab bar that renders EVERY tab in {@link ResolvedShellTabPlan.OrderedTabs}
 * in exact manifest/plugin order — including built-in companion tabs (`home`, `chats`, `apps`, `you`),
 * `inbox`, and ANY third-party or OpenApp plugin tabs (`events-agenda`, `events-badge`, `events-checkin`, etc.).
 *
 * Built-in tabs omitted from the manifest are hidden; contributed plugin tabs render with their
 * `Label`, `Icon`, `UseBadgeCount`, and `tab-<slug>` `testID` and route cleanly to `/plugin/[slug]`
 * (or `(inbox)` for `inbox`) with zero edits to shell chrome.
 */
export function MobileShellTabBar({ Plan, State: state, Navigation: navigation }: MobileShellTabBarProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const insets = useSafeAreaInsets();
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
                    const nestedRoutes = targetRoute?.state?.routes;
                    const nestedIndex = targetRoute?.state?.index ?? (nestedRoutes ? nestedRoutes.length - 1 : -1);
                    const topNestedRouteName =
                        nestedRoutes && nestedIndex >= 0 ? nestedRoutes[nestedIndex]?.name : undefined;
                    const homeHasPluginOnTop =
                        item.Slug === 'home' &&
                        (pathname.startsWith('/plugin/') ||
                            (typeof topNestedRouteName === 'string' && topNestedRouteName.startsWith('plugin/')));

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

    if (androidKeyboardVisible) {
        return null;
    }

    const bottomPadding = Math.max(insets?.bottom ?? 0, Platform.OS === 'ios' ? 20 : 8);

    return (
        <View
            testID="mobile-shell-tab-bar"
            accessibilityRole="tablist"
            style={[styles.bar, { paddingBottom: bottomPadding }]}
        >
            {Plan.OrderedTabs.map((item) => {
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
                        style={styles.item}
                    >
                        <View style={[styles.iconWrap, focused && styles.iconWrapActive]}>
                            <IconComponent size={21} color={tint} strokeWidth={focused ? 2.3 : 1.9} />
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
                    </Pressable>
                );
            })}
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
            paddingTop: 6,
            minHeight: Platform.OS === 'ios' ? 76 : 60,
        },
        item: {
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            paddingVertical: 2,
            gap: 2,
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
        labelActive: {
            fontWeight: Type.semibold,
        },
    });
