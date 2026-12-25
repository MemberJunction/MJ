import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { Icons } from '@/components/Icon';
import { ReadExpoStampedMobileBrandConfig } from '@/brand/expo-brand-config';
import { MobileModulePluginRegistry } from '@/host/BaseMobileModulePlugin';
import { ResolveMobileResource, type MobileNavItem } from '@/host/BaseMobileResource';
import { ResolveInitialTabRoute, ResolveShellTabPlan } from '@/navigation/tab-resolver';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';

/**
 * Generic hosted plugin route (`/plugin/[slug]`) inside `app/(tabs)/(plugins)/`,
 * rendering any `BaseMobileResource` contributed by an active `BaseMobileModulePlugin`
 * without polluting the `(home)` stack or requiring edits to shell chrome.
 */
export default function PluginSurfaceRouteScreen() {
    const { Colors, BrandDisplayName } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const router = useRouter();
    const { slug } = useLocalSearchParams<{ slug?: string }>();
    const routeSlug = typeof slug === 'string' ? slug : '';

    const stampedBrand = useMemo(() => ReadExpoStampedMobileBrandConfig(), []);
    const enabledModules = stampedBrand.Capabilities.EnabledModules ?? null;
    const tabContribution = useMemo(
        () => MobileModulePluginRegistry.Instance.ResolveTabBySlug(routeSlug, enabledModules),
        [routeSlug, enabledModules],
    );
    const fallbackRoute = useMemo(() => {
        const contributedTabs = MobileModulePluginRegistry.Instance.GetContributedTabs(enabledModules);
        const plan = ResolveShellTabPlan({
            BrandTabs: stampedBrand.Capabilities.Tabs,
            EnabledModules: enabledModules,
            ContributedTabs: contributedTabs,
        });
        return ResolveInitialTabRoute(plan);
    }, [stampedBrand.Capabilities.Tabs, enabledModules]);

    const resource = useMemo(
        () => ResolveMobileResource(tabContribution?.ResourceDriverClass),
        [tabContribution?.ResourceDriverClass],
    );

    const navItem = useMemo<MobileNavItem>(
        () => ({
            Label: tabContribution?.Label ?? routeSlug,
            DriverClass: tabContribution?.ResourceDriverClass,
            ResourceType: 'Custom',
            isDefault: false,
        }),
        [tabContribution, routeSlug],
    );

    const Body = resource?.Component ?? null;
    const handleBack = () => {
        if (typeof router.canGoBack === 'function' && router.canGoBack()) {
            router.back();
        } else {
            router.replace(fallbackRoute as Href);
        }
    };

    return (
        <SafeAreaView style={styles.safe} edges={['top']}>
            <View style={styles.header}>
                <Pressable
                    onPress={handleBack}
                    accessibilityRole="button"
                    accessibilityLabel="Back"
                    style={styles.backBtn}
                >
                    <Icons.ChevronLeft size={22} color={Colors.ink} />
                </Pressable>
                <Text style={styles.title} numberOfLines={1}>
                    {resource?.Title ?? tabContribution?.Label ?? BrandDisplayName}
                </Text>
                <View style={styles.backBtn} />
            </View>
            {Body ? (
                <Body
                    ApplicationID={tabContribution?.RouteSlug ?? routeSlug}
                    ApplicationName={BrandDisplayName}
                    NavItem={navItem}
                />
            ) : (
                <View style={styles.empty}>
                    <Text style={styles.emptyTitle}>Module surface unavailable</Text>
                    <Text style={styles.emptySub}>
                        This plugin module is not enabled in the active brand configuration.
                    </Text>
                </View>
            )}
        </SafeAreaView>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        safe: { flex: 1, backgroundColor: Colors.bg },
        header: {
            height: 52,
            flexDirection: 'row',
            alignItems: 'center',
            paddingHorizontal: Spacing.md,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line2,
        },
        backBtn: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: Radius.md },
        title: { flex: 1, textAlign: 'center', fontSize: 16, fontWeight: Type.semibold, color: Colors.ink },
        empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.xxl, gap: 6 },
        emptyTitle: { fontSize: 17, fontWeight: Type.semibold, color: Colors.ink },
        emptySub: { fontSize: 14, color: Colors.ink3, textAlign: 'center' },
    });
