import { useMemo } from 'react';
import { Tabs } from 'expo-router';
import { ReadExpoStampedMobileBrandConfig } from '@/brand/expo-brand-config';
import { MobileModulePluginRegistry } from '@/host/BaseMobileModulePlugin';
import { MobileShellTabBar } from '@/navigation/MobileShellTabBar';
import {
    BUILT_IN_TAB_TEST_IDS,
    ResolveInitialTabGroupName,
    ResolveShellTabPlan,
} from '@/navigation/tab-resolver';

/**
 * The tab bar — the app's navigation backbone.
 *
 * Route: `app/(tabs)/_layout.tsx`. Honors `extra.mjBrand.capabilities.tabs` and active
 * {@link MobileModulePluginRegistry} tab contributions in exact manifest/plugin order
 * via {@link MobileShellTabBar}, preserving the default 4 companion tabs (`home`, `chats`,
 * `apps`, `you`) and their stable `tabBarButtonTestID` / `testID` values while cleanly
 * rendering every contributed plugin tab (e.g. `inbox`, `events-agenda`, `events-badge`,
 * `events-checkin`, or any third-party OpenApp plugin tab) with zero shell edits.
 */
export default function TabsLayout() {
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

    const pluginTabSlots = useMemo(
        () => [
            {
                GroupName: '(inbox)',
                Visible: tabPlan.ShowInboxTab,
                TestID: 'tab-inbox',
                Title: 'Inbox',
            },
            {
                GroupName: '(plugins)',
                Visible: false,
                TestID: 'tab-plugins',
                Title: 'Module',
            },
        ],
        [tabPlan.ShowInboxTab],
    );

    const initialRouteName = useMemo(() => ResolveInitialTabGroupName(tabPlan), [tabPlan]);

    return (
        <Tabs
            initialRouteName={initialRouteName}
            screenOptions={{ headerShown: false }}
            tabBar={(props) => (
                <MobileShellTabBar
                    Plan={tabPlan}
                    State={props.state}
                    Navigation={props.navigation}
                />
            )}
        >
            <Tabs.Screen
                name="(home)"
                options={{
                    href: tabPlan.VisibleBuiltInTabs.has('home') ? undefined : null,
                    tabBarButtonTestID: BUILT_IN_TAB_TEST_IDS.home,
                    title: 'Home',
                }}
            />
            {pluginTabSlots.map((slot) => (
                <Tabs.Screen
                    key={slot.GroupName}
                    name={slot.GroupName}
                    options={{
                        href: slot.Visible ? undefined : null,
                        tabBarButtonTestID: slot.TestID,
                        title: slot.Title,
                    }}
                />
            ))}
            <Tabs.Screen
                name="(chats)"
                options={{
                    href: tabPlan.VisibleBuiltInTabs.has('chats') ? undefined : null,
                    tabBarButtonTestID: BUILT_IN_TAB_TEST_IDS.chats,
                    title: 'Chats',
                }}
            />
            <Tabs.Screen
                name="(apps)"
                options={{
                    href: tabPlan.VisibleBuiltInTabs.has('apps') ? undefined : null,
                    tabBarButtonTestID: BUILT_IN_TAB_TEST_IDS.apps,
                    title: 'Apps',
                }}
            />
            <Tabs.Screen
                name="(you)"
                options={{
                    href: tabPlan.VisibleBuiltInTabs.has('you') ? undefined : null,
                    tabBarButtonTestID: BUILT_IN_TAB_TEST_IDS.you,
                    title: 'You',
                }}
            />
        </Tabs>
    );
}
