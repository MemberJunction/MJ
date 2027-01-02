import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Redirect, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { Icons } from '@/components/Icon';
import { ReadExpoStampedMobileBrandConfig } from '@/brand/expo-brand-config';
import { MobileModulePluginRegistry } from '@/host/BaseMobileModulePlugin';
import { ResolveMobileResource, type MobileNavItem } from '@/host/BaseMobileResource';
import { ResolveInitialTabRoute, ResolveShellTabPlan } from '@/navigation/tab-resolver';
import {
    COMPACT_HEADER_HEIGHT_PX,
    ComputeHorizontalSafePadding,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';

function readSingleParam(value: string | string[] | undefined): string {
    if (typeof value === 'string') return value.trim();
    if (Array.isArray(value) && typeof value[0] === 'string') return value[0].trim();
    return '';
}

function extractResourceRouteParams(
    rawParams: Record<string, string | string[] | undefined>,
): Readonly<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(rawParams)) {
        if (key === 'slug' || key === 'driverClass') continue;
        const normalized = readSingleParam(value);
        if (normalized.length > 0) {
            out[key] = normalized;
        }
    }
    return out;
}

/**
 * Generic hosted plugin route (`/plugin/[slug]`) inside `app/(tabs)/(plugins)/`,
 * rendering any `BaseMobileResource` contributed by an active `BaseMobileModulePlugin`
 * without polluting the `(home)` stack or requiring edits to shell chrome.
 */
export default function PluginSurfaceRouteScreen() {
    const { Colors, BrandDisplayName } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const headerHorizPad = ComputeHorizontalSafePadding(viewport.Insets, Spacing.md);
    const router = useRouter();
    const rawParams = useLocalSearchParams();
    const rawSlug = readSingleParam(rawParams['slug']);
    const routeSlug = rawSlug === '[slug]' ? '' : rawSlug;
    const requestedDriverClass = readSingleParam(rawParams['driverClass']);
    const routeParams = useMemo(() => extractResourceRouteParams(rawParams), [rawParams]);

    const stampedBrand = useMemo(() => ReadExpoStampedMobileBrandConfig(), []);
    const enabledModules = stampedBrand.Capabilities.EnabledModules ?? null;
    const tabContribution = useMemo(
        () => MobileModulePluginRegistry.Instance.ResolveTabBySlug(routeSlug, enabledModules),
        [routeSlug, enabledModules],
    );
    const effectiveDriverClass = useMemo(() => {
        if (
            requestedDriverClass &&
            MobileModulePluginRegistry.Instance.IsAuthorizedResourceDriver(
                requestedDriverClass,
                enabledModules,
            )
        ) {
            return requestedDriverClass;
        }
        return tabContribution?.ResourceDriverClass;
    }, [requestedDriverClass, enabledModules, tabContribution?.ResourceDriverClass]);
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
        () => ResolveMobileResource(effectiveDriverClass),
        [effectiveDriverClass],
    );

    const recordIdFromParams =
        routeParams['id'] ?? routeParams['recordId'] ?? routeParams['sessionId'] ?? routeParams['code'];

    const navItem = useMemo<MobileNavItem>(
        () => ({
            Label: tabContribution?.Label ?? routeSlug,
            DriverClass: effectiveDriverClass,
            ResourceType: 'Custom',
            isDefault: false,
            ...(recordIdFromParams ? { RecordID: recordIdFromParams } : {}),
        }),
        [tabContribution, routeSlug, effectiveDriverClass, recordIdFromParams],
    );

    const Body = resource?.Component ?? null;

    // When `(plugins)` opens as the initial tab group without a concrete `slug` (or `driverClass`),
    // redirect cleanly to the resolved initial tab route (e.g. `/plugin/events-agenda` or `/`)
    // instead of stranding the user on "Module surface unavailable".
    if (!routeSlug && !requestedDriverClass && fallbackRoute && fallbackRoute !== '/plugin/[slug]') {
        return <Redirect href={fallbackRoute as Href} />;
    }

    const handleBack = () => {
        if (typeof router.canGoBack === 'function' && router.canGoBack()) {
            router.back();
        } else {
            router.replace(fallbackRoute as Href);
        }
    };

    return (
        <SafeAreaView style={styles.safe} edges={['top']}>
            <View
                style={[
                    styles.header,
                    viewport.IsLandscape && { height: COMPACT_HEADER_HEIGHT_PX },
                    headerHorizPad,
                ]}
            >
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
                    RouteParams={routeParams}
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
