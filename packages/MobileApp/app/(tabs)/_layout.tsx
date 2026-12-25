import { useMemo } from 'react';
import { Tabs } from 'expo-router';
import { Platform, StyleSheet } from 'react-native';
import { ReadExpoStampedMobileBrandConfig } from '@/brand/expo-brand-config';
import { Icons } from '@/components/Icon';
import { MobileModulePluginRegistry } from '@/host/BaseMobileModulePlugin';
import { BUILT_IN_TAB_TEST_IDS, ResolveShellTabPlan } from '@/navigation/tab-resolver';
import { UseTheme } from '@/theme/ThemeContext';
import { Type } from '@/theme/tokens';

/**
 * The tab bar — the app's navigation backbone.
 *
 * Route: `app/(tabs)/_layout.tsx`. Honors `extra.mjBrand.capabilities.tabs` and active
 * {@link MobileModulePluginRegistry} tab contributions while preserving the default 4 companion
 * tabs (`home`, `chats`, `apps`, `you`) and their stable `tabBarButtonTestID`s.
 */
export default function TabsLayout() {
    const { Colors } = UseTheme();
    const stampedBrand = useMemo(() => ReadExpoStampedMobileBrandConfig(), []);
    const tabPlan = useMemo(() => {
        const contributedTabs = MobileModulePluginRegistry.Instance.GetContributedTabs(
            stampedBrand.Capabilities.EnabledModules ?? null,
        );
        return ResolveShellTabPlan({
            BrandTabs: stampedBrand.Capabilities.Tabs,
            EnabledModules: stampedBrand.Capabilities.EnabledModules ?? null,
            ContributedTabs: contributedTabs,
        });
    }, [stampedBrand.Capabilities.Tabs, stampedBrand.Capabilities.EnabledModules]);

    const inboxContribution = useMemo(
        () => tabPlan.ActivePluginTabs.find((t) => t.RouteSlug.toLowerCase() === 'inbox') ?? null,
        [tabPlan.ActivePluginTabs],
    );
    const inboxBadgeRaw = inboxContribution?.UseBadgeCount?.() ?? 0;
    const inboxBadge = inboxBadgeRaw > 0 ? inboxBadgeRaw : undefined;

    const dynamicPluginGroups = useMemo(
        () => [
            {
                GroupName: '(inbox)',
                Visible: tabPlan.ShowInboxTab,
                Title: inboxContribution?.Label ?? 'Inbox',
                TestID: 'tab-inbox',
                Badge: inboxBadge,
            },
        ],
        [tabPlan.ShowInboxTab, inboxContribution?.Label, inboxBadge],
    );

    return (
        <Tabs
            screenOptions={{
                headerShown: false,
                tabBarActiveTintColor: Colors.brand,
                tabBarInactiveTintColor: Colors.ink3,
                tabBarStyle: [
                    styles.bar,
                    {
                        backgroundColor: Colors.surface,
                        borderTopColor: Colors.line2,
                    },
                ],
                tabBarLabelStyle: styles.label,
                tabBarItemStyle: styles.item,
                // The thread's composer sits directly above this bar; without it the keyboard
                // pushes the bar up and it lands on top of the send button.
                tabBarHideOnKeyboard: Platform.OS === 'android',
            }}
        >
            {/*
              * Each tab carries an explicit `tabBarButtonTestID`. React Navigation's generated
              * accessibility label is "Chats, tab, 2 of 4" — position-dependent, and not a
              * reliable tap target either. An end-to-end test keyed off it passes by luck and
              * breaks the moment a tab is reordered.
              */}
            <Tabs.Screen
                name="(home)"
                options={{
                    href: tabPlan.VisibleBuiltInTabs.has('home') ? undefined : null,
                    tabBarButtonTestID: BUILT_IN_TAB_TEST_IDS.home,
                    title: 'Home',
                    tabBarIcon: ({ color, focused }) => (
                        <Icons.Home size={23} color={color} strokeWidth={focused ? 2.4 : 1.9} />
                    ),
                }}
            />
            {dynamicPluginGroups.map((slot) => (
                <Tabs.Screen
                    key={slot.GroupName}
                    name={slot.GroupName}
                    options={{
                        href: slot.Visible ? undefined : null,
                        tabBarButtonTestID: slot.TestID,
                        title: slot.Title,
                        tabBarBadge: slot.Badge,
                        tabBarIcon: ({ color, focused }) => (
                            <Icons.Inbox size={22} color={color} strokeWidth={focused ? 2.4 : 1.9} />
                        ),
                    }}
                />
            ))}
            <Tabs.Screen
                name="(chats)"
                options={{
                    href: tabPlan.VisibleBuiltInTabs.has('chats') ? undefined : null,
                    tabBarButtonTestID: BUILT_IN_TAB_TEST_IDS.chats,
                    title: 'Chats',
                    tabBarIcon: ({ color, focused }) => (
                        <Icons.MessageSquare size={23} color={color} strokeWidth={focused ? 2.4 : 1.9} />
                    ),
                }}
            />
            <Tabs.Screen
                name="(apps)"
                options={{
                    href: tabPlan.VisibleBuiltInTabs.has('apps') ? undefined : null,
                    tabBarButtonTestID: BUILT_IN_TAB_TEST_IDS.apps,
                    title: 'Apps',
                    tabBarIcon: ({ color, focused }) => (
                        <Icons.Grid size={22} color={color} strokeWidth={focused ? 2.4 : 1.9} />
                    ),
                }}
            />
            <Tabs.Screen
                name="(you)"
                options={{
                    href: tabPlan.VisibleBuiltInTabs.has('you') ? undefined : null,
                    tabBarButtonTestID: BUILT_IN_TAB_TEST_IDS.you,
                    title: 'You',
                    tabBarIcon: ({ color, focused }) => (
                        <Icons.User size={23} color={color} strokeWidth={focused ? 2.4 : 1.9} />
                    ),
                }}
            />
        </Tabs>
    );
}

const styles = StyleSheet.create({
    bar: {
        borderTopWidth: StyleSheet.hairlineWidth,
        // Let the navigator add the home-indicator inset itself rather than hard-coding a height,
        // which is what makes a tab bar sit wrong on one device family.
        paddingTop: 6,
        height: Platform.OS === 'ios' ? 84 : 62,
    },
    item: { paddingVertical: 2 },
    label: { fontSize: 11, fontWeight: Type.medium, marginTop: 1 },
});
