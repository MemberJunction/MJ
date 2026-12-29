import { useMemo } from 'react';
import { Stack } from 'expo-router';
import { ReadExpoStampedMobileBrandConfig } from '@/brand/expo-brand-config';
import { MobileModulePluginRegistry } from '@/host/BaseMobileModulePlugin';
import { ResolveInitialPluginSlug, ResolveShellTabPlan } from '@/navigation/tab-resolver';
import { UseTheme } from '@/theme/ThemeContext';

/**
 * Dedicated tab-group stack for plugin-contributed surfaces (`/plugin/[slug]`).
 * Hosting plugin screens outside `(home)` ensures switching from a plugin tab to
 * another tab and then tapping Home ALWAYS lands cleanly on the Home index.
 *
 * Passes `initialParams` for `plugin/[slug]` from the resolved initial plugin tab so
 * launching directly into a plugin-first brand renders its first plugin surface on frame 1.
 */
export default function PluginsTabLayout() {
    const { Colors } = UseTheme();
    const defaultPluginSlug = useMemo(() => {
        const stampedBrand = ReadExpoStampedMobileBrandConfig();
        const enabledModules = stampedBrand.Capabilities.EnabledModules ?? null;
        const contributedTabs = MobileModulePluginRegistry.Instance.GetContributedTabs(enabledModules);
        const plan = ResolveShellTabPlan({
            BrandTabs: stampedBrand.Capabilities.Tabs,
            EnabledModules: enabledModules,
            ContributedTabs: contributedTabs,
        });
        return ResolveInitialPluginSlug(plan);
    }, []);

    return (
        <Stack
            screenOptions={{
                headerShown: false,
                contentStyle: { backgroundColor: Colors.bg },
                animation: 'slide_from_right',
            }}
        >
            <Stack.Screen
                name="plugin/[slug]"
                initialParams={defaultPluginSlug ? { slug: defaultPluginSlug } : undefined}
            />
        </Stack>
    );
}
