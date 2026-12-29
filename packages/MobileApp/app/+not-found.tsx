import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Redirect, router, useGlobalSearchParams, usePathname, type Href } from 'expo-router';
import { ReadExpoStampedMobileBrandConfig } from '@/brand/expo-brand-config';
import { MobileModulePluginRegistry } from '@/host/BaseMobileModulePlugin';
import {
    BuildExpoRouterHrefForPluginMatch,
    MatchPluginDeepLinkUrl,
} from '@/navigation/plugin-deep-link-matcher';
import { ResolveInitialTabRoute, ResolveShellTabPlan } from '@/navigation/tab-resolver';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';

/**
 * Fallback route mounted inside `app/_layout.tsx` (`<BootGate>`).
 *
 * When a plugin deep-link path (e.g. `/events/session/icf-keynote-01` or `/approval/<id>`)
 * arrives on web (where native `+native-intent.tsx` does not run) or slips past native intent
 * rewriting, resolves enabled plugin deep links cleanly via {@link MatchPluginDeepLinkUrl}
 * and redirects to the concrete Expo Router target instead of showing Expo's raw Sitemap page.
 */
function buildPathWithQuery(
    pathname: string,
    params: Record<string, string | string[] | undefined>,
): string {
    const queryEntries: Array<[string, string]> = [];
    for (const [key, rawValue] of Object.entries(params)) {
        if (key === 'not-found' || key === '...not-found') continue;
        const values = Array.isArray(rawValue) ? rawValue : rawValue !== undefined ? [rawValue] : [];
        for (const v of values) {
            if (typeof v === 'string' && v.trim().length > 0) {
                queryEntries.push([key, v]);
            }
        }
    }
    if (queryEntries.length === 0) {
        return pathname;
    }
    const qs = queryEntries
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&');
    return `${pathname}?${qs}`;
}

export default function NotFoundScreen() {
    const pathname = usePathname();
    const searchParams = useGlobalSearchParams();
    const { BrandDisplayName } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const stampedBrand = useMemo(() => ReadExpoStampedMobileBrandConfig(), []);
    const enabledModules = stampedBrand.Capabilities.EnabledModules ?? null;

    const pluginHref = useMemo(() => {
        const fullPath = buildPathWithQuery(pathname, searchParams);
        const match = MatchPluginDeepLinkUrl(fullPath, enabledModules);
        return match ? BuildExpoRouterHrefForPluginMatch(match) : null;
    }, [pathname, searchParams, enabledModules]);

    const fallbackRoute = useMemo(() => {
        const contributedTabs = MobileModulePluginRegistry.Instance.GetContributedTabs(enabledModules);
        const plan = ResolveShellTabPlan({
            BrandTabs: stampedBrand.Capabilities.Tabs,
            EnabledModules: enabledModules,
            ContributedTabs: contributedTabs,
        });
        return ResolveInitialTabRoute(plan);
    }, [stampedBrand.Capabilities.Tabs, enabledModules]);

    if (pluginHref) {
        return <Redirect href={pluginHref as Href} />;
    }

    return (
        <SafeAreaView style={styles.safe}>
            <View style={styles.body} testID="not-found-screen">
                <Text style={styles.title}>Page not found</Text>
                <Text style={styles.subtitle}>
                    The requested screen is not available in {BrandDisplayName}.
                </Text>
                <Pressable
                    accessibilityRole="button"
                    testID="not-found-home-button"
                    style={styles.button}
                    onPress={() => router.replace(fallbackRoute as Href)}
                >
                    <Text style={styles.buttonText}>Return to {BrandDisplayName}</Text>
                </Pressable>
            </View>
        </SafeAreaView>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        safe: { flex: 1, backgroundColor: Colors.bg },
        body: {
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            padding: Spacing.xxl,
            gap: Spacing.md,
        },
        title: { fontSize: Type.heading, fontWeight: Type.bold, color: Colors.ink },
        subtitle: { fontSize: Type.body, color: Colors.ink3, textAlign: 'center' },
        button: {
            marginTop: Spacing.sm,
            paddingHorizontal: Spacing.xl,
            paddingVertical: Spacing.md,
            borderRadius: Radius.lg,
            backgroundColor: Colors.brand,
        },
        buttonText: { fontSize: Type.body, fontWeight: Type.semibold, color: Colors.inverse },
    });
