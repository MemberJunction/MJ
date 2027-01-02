import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icons } from '@/components/Icon';
import { useExplorerCounts } from '@/hooks/useExplorer';
import {
    COMPACT_HEADER_HEIGHT_PX,
    ComputeHorizontalSafePadding,
    LANDSCAPE_MAX_CONTENT_WIDTH_PX,
    NavigateBackOrFallback,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

/**
 * Data Explorer home / hub screen.
 *
 * Route: `/explorer` (Expo Router, `app/explorer/index.tsx`).
 * Purpose: landing hub for the Explorer area — three navigation tiles
 * (Entities, Queries, Dashboards), each showing a live count.
 * Data: `useExplorerCounts()` -> explorer service. Entity and query counts come
 * from in-memory MJ `Metadata` (`EntityCount()` / `QueryCount()`); the dashboard
 * count is the length of a `RunView` over `MJ: Dashboards`. No records are
 * fetched here — only totals for the tile badges.
 * Interactions: tap a tile -> `router.push` to `/explorer/entities`,
 * `/explorer/queries`, or `/explorer/dashboards`; back chevron -> `router.back()`.
 * Mockup: `plans/mobile-app-react-native/html/explorer-home.html`.
 */
export default function ExplorerHomeScreen() {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const counts = useExplorerCounts();
    const headerHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 14);
    const bodyHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 14);

    return (
        <SafeAreaView style={styles.safe} edges={['top']}>
            <View
                style={[
                    styles.navTop,
                    viewport.IsLandscape && { height: COMPACT_HEADER_HEIGHT_PX },
                    headerHorizPad,
                ]}
            >
                <Pressable hitSlop={8} style={styles.iconBtn} onPress={() => NavigateBackOrFallback()}>
                    <Icons.ChevronLeft size={22} color={Colors.ink} strokeWidth={2.2} />
                </Pressable>
                {viewport.IsLandscape ? (
                    <Text style={styles.compactTitle}>Data Explorer</Text>
                ) : (
                    <View style={{ flex: 1 }} />
                )}
            </View>

            <ScrollView
                contentContainerStyle={[
                    styles.scroll,
                    bodyHorizPad,
                    { paddingBottom: Math.max(viewport.Insets.bottom + 16, 32) },
                ]}
            >
                <View style={viewport.IsLandscape ? styles.landscapeColumn : undefined}>
                {!viewport.IsLandscape ? (
                    <View style={styles.hero}>
                        <Text style={styles.h1}>Data Explorer</Text>
                        <Text style={styles.copy}>Browse entities, open saved views, run queries, view dashboards.</Text>
                    </View>
                ) : null}

                <View style={styles.tileGrid}>
                    <Tile
                        wide={false}
                        title="Entities"
                        sub="Browse records by type"
                        stat={counts ? `${counts.entities} entities` : '…'}
                        iconBg={Colors.brandSoft}
                        icon={<Icons.Database size={22} color={Colors.brand} strokeWidth={2} />}
                        onPress={() => router.push('/explorer/entities')}
                    />
                    <Tile
                        wide={false}
                        title="Views"
                        sub="Charts, cards & tables"
                        stat="Saved views"
                        iconBg={Colors.brandSoft}
                        icon={<Icons.Grid size={22} color={Colors.agentResearch} strokeWidth={2} />}
                        onPress={() => router.push('/explorer/views')}
                    />
                    <Tile
                        wide={false}
                        title="Queries"
                        sub="Run saved queries"
                        stat={counts ? `${counts.queries} available` : '…'}
                        iconBg={Colors.positiveSoft}
                        icon={<Icons.Sliders size={22} color={Colors.positive} strokeWidth={2} />}
                        onPress={() => router.push('/explorer/queries')}
                    />
                    <Tile
                        wide={false}
                        title="Dashboards"
                        sub="Composed panels"
                        stat={counts ? `${counts.dashboards} available` : '…'}
                        iconBg={Colors.warnSoft}
                        icon={<Icons.Sparkle size={22} color={Colors.warn} strokeWidth={2} />}
                        onPress={() => router.push('/explorer/dashboards')}
                    />
                </View>
                </View>
            </ScrollView>
        </SafeAreaView>
    );
}

/** A single tappable hub tile (icon, title, subtitle, count stat). `wide` spans the full row. */
function Tile({
    wide, title, sub, stat, iconBg, icon, onPress,
}: {
    wide: boolean;
    title: string;
    sub: string;
    stat: string;
    iconBg: string;
    icon: React.ReactNode;
    onPress: () => void;
}) {
    const styles = UseThemedStyles(createStyles);
    return (
        <Pressable style={[styles.tile, wide && styles.tileWide]} onPress={onPress}>
            <View style={[styles.tileIcon, { backgroundColor: iconBg }]}>{icon}</View>
            <View style={{ marginTop: 14 }}>
                <Text style={styles.tileTitle}>{title}</Text>
                <Text style={styles.tileSub}>{sub}</Text>
                <Text style={styles.tileStat}>{stat}</Text>
            </View>
        </Pressable>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    navTop: { height: 56, flexDirection: 'row', alignItems: 'center', gap: 6 },
    compactTitle: { flex: 1, fontSize: 17, fontWeight: Type.bold, color: Colors.ink },
    iconBtn: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: Radius.md },
    scroll: { paddingBottom: 32 },
    landscapeColumn: { width: '100%', maxWidth: LANDSCAPE_MAX_CONTENT_WIDTH_PX, alignSelf: 'center' },

    hero: { paddingHorizontal: 8, paddingTop: 6 },
    h1: { fontSize: 30, fontWeight: Type.bold, letterSpacing: -0.6, color: Colors.ink },
    copy: { color: Colors.ink3, fontSize: 14, lineHeight: 21, marginTop: 6 },

    tileGrid: { paddingTop: 14, flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
    tile: { width: '47.5%', backgroundColor: Colors.surface, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, borderColor: Colors.line2, padding: 16, minHeight: 130, justifyContent: 'space-between', ...Shadow.card },
    tileWide: { width: '100%' },
    tileIcon: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
    tileTitle: { fontSize: 17, fontWeight: Type.semibold, color: Colors.ink, letterSpacing: -0.2 },
    tileSub: { fontSize: 12, color: Colors.ink3, marginTop: 3, lineHeight: 17 },
    tileStat: { fontSize: 11.5, fontWeight: Type.semibold, color: Colors.ink2, marginTop: 10 },
});
