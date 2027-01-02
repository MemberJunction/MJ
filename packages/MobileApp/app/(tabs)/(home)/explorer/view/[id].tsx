import { useCallback, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icons } from '@/components/Icon';
import { MobileUserViewViewer } from '@/explorer/MobileUserViewViewer';
import {
    ComputeHorizontalSafePadding,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Type, type MobileColorPalette } from '@/theme/tokens';

/**
 * Mobile View Viewer screen (`/explorer/view/[id]`).
 *
 * Renders a saved `MJ: User Views` record in its configured display mode (`Chart`, `Cards`,
 * or `Table`) using L0 narrow-field `Fields` projection (`MJ#8653`) and `ChartSeriesEngine`,
 * with a `Chart | Cards | Table` mode switcher, Refresh, and tap-to-open record detail.
 *
 * In Landscape, collapses Back + Title + `Chart | Cards | Table` + Refresh into ONE single
 * 44px top toolbar, hides the bottom tab bar, applies horizontal safe-area insets, and renders
 * the Chart canvas full-bleed across 100% of remaining viewport height (zero vertical scroll).
 */
export default function ExplorerViewDetailScreen() {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const { id, entity, viewType } = useLocalSearchParams<{
        id: string;
        entity?: string;
        viewType?: string;
    }>();
    const [headerMeta, setHeaderMeta] = useState<{ Title: string; Subtitle: string }>({
        Title: 'View',
        Subtitle: 'Loading…',
    });

    const handleHeaderMeta = useCallback((meta: { Title: string; Subtitle: string }) => {
        setHeaderMeta(meta);
    }, []);

    if (viewport.IsLandscape) {
        return (
            <SafeAreaView style={styles.safeLandscape} edges={['top']}>
                <MobileUserViewViewer
                    Target={{
                        ViewID: id,
                        EntityName: entity,
                        ViewTypeOverride: viewType,
                    }}
                    HeaderTitle={headerMeta.Title}
                    OnBack={() => router.back()}
                    OnHeaderMetaChange={handleHeaderMeta}
                />
            </SafeAreaView>
        );
    }

    const headerHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 14);
    const bodyHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 16);

    return (
        <SafeAreaView style={styles.safe} edges={['top']}>
            <View style={[styles.header, headerHorizPad]}>
                <Pressable
                    hitSlop={8}
                    style={styles.iconBtn}
                    accessibilityRole="button"
                    accessibilityLabel="Back"
                    onPress={() => router.back()}
                >
                    <Icons.ChevronLeft size={22} color={Colors.ink} strokeWidth={2.2} />
                </Pressable>
                <View style={styles.headerCenter}>
                    <Text numberOfLines={1} style={styles.headerTitle}>
                        {headerMeta.Title}
                    </Text>
                    <Text numberOfLines={1} style={styles.headerSub}>
                        {headerMeta.Subtitle}
                    </Text>
                </View>
                <View style={styles.iconBtn} />
            </View>

            <ScrollView
                contentContainerStyle={[
                    styles.body,
                    bodyHorizPad,
                    { paddingBottom: Math.max(viewport.Insets.bottom + 24, 48) },
                ]}
            >
                <MobileUserViewViewer
                    Target={{
                        ViewID: id,
                        EntityName: entity,
                        ViewTypeOverride: viewType,
                    }}
                    OnHeaderMetaChange={handleHeaderMeta}
                />
            </ScrollView>
        </SafeAreaView>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        safe: { flex: 1, backgroundColor: Colors.bg },
        safeLandscape: { flex: 1, backgroundColor: Colors.surface },
        header: {
            height: 56,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            backgroundColor: Colors.surface,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line2,
        },
        iconBtn: {
            width: 38,
            height: 38,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: Radius.md,
        },
        headerCenter: { flex: 1, alignItems: 'center' },
        headerTitle: {
            fontSize: 15.5,
            fontWeight: Type.semibold,
            color: Colors.ink,
            maxWidth: 250,
        },
        headerSub: { fontSize: 11.5, color: Colors.ink3, marginTop: 1 },
        body: { paddingTop: 16 },
    });
