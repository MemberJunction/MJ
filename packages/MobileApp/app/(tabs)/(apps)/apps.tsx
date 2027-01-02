import { useEffect, useState, useCallback } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Icons } from '@/components/Icon';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';
import {
    LoadMobileSupportedApplications,
    type MobileApplication,
} from '@/host/applications';
import {
    COMPACT_HEADER_HEIGHT_PX,
    ComputeHorizontalSafePadding,
    LANDSCAPE_MAX_CONTENT_WIDTH_PX,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import { useMJ } from '@/providers/mj-provider';

/**
 * Application launcher — the list of MJ applications this user can open.
 *
 * The mobile app is a **host**, not a fixed set of screens: everything here comes from the same
 * `MJ: Applications` metadata MJ Explorer reads, so an application that appears on the web appears
 * here without a line of mobile code. Screens are contributed by registering a
 * `BaseMobileResource` under the driver name the application already declares.
 *
 * Applications with no mobile surface are still listed. Opening one shows what it does offer and
 * an honest "open on desktop" for the rest, which is more useful than pretending the app does not
 * exist on this device.
 */
export default function AppsScreen() {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const router = useRouter();
    const { status } = useMJ();
    const [apps, setApps] = useState<MobileApplication[]>([]);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const headerHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 18);
    const listHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 16);

    const load = useCallback(async () => {
        try {
            setError(null);
            setApps(await LoadMobileSupportedApplications());
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    }, []);

    // Wait for the MJ provider before touching metadata. A cold launch straight into a deep link
    // reaches this screen before the provider has a token, and `Metadata.CurrentUser` throws on an
    // unset provider — which surfaced as "Cannot read property 'CurrentUser' of undefined" rather
    // than as a loading state. Gating on status is what makes a deep link as safe as a tap.
    useEffect(() => {
        if (status === 'ready') {
            void load();
        } else if (status === 'no-token' || status === 'error') {
            setLoading(false);
        }
    }, [status, load]);

    return (
        <SafeAreaView style={styles.screen} edges={['top']}>
            <View
                testID="apps-header"
                style={[
                    styles.header,
                    viewport.IsLandscape && styles.headerLandscape,
                    headerHorizPad,
                ]}
            >
                <Text style={[styles.title, viewport.IsLandscape && styles.titleLandscape]}>Apps</Text>
                <Text style={styles.subtitle}>{apps.length} available</Text>
            </View>

            <ScrollView
                style={styles.body}
                contentContainerStyle={[styles.list, listHorizPad]}
                showsVerticalScrollIndicator={false}
                refreshControl={
                    <RefreshControl
                        refreshing={refreshing}
                        tintColor={Colors.brand}
                        onRefresh={() => {
                            setRefreshing(true);
                            void load();
                        }}
                    />
                }
            >
                <View style={viewport.IsLandscape ? styles.landscapeGrid : styles.portraitList}>
                {loading ? (
                    <Text style={styles.muted}>Loading applications…</Text>
                ) : error ? (
                    <Text style={styles.error}>{error}</Text>
                ) : apps.length === 0 ? (
                    <View style={styles.empty}>
                        <Text style={styles.emptyTitle}>No applications</Text>
                        <Text style={styles.muted}>
                            Applications you have access to will appear here.
                        </Text>
                    </View>
                ) : (
                    apps.map((app) => (
                        <Pressable
                            key={app.ID}
                            testID={`app-card-${app.Name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
                            style={({ pressed }) => [
                                styles.card,
                                viewport.IsLandscape && styles.cardLandscape,
                                pressed && styles.cardPressed,
                            ]}
                            accessibilityRole="button"
                            accessibilityLabel={`Open ${app.Name}`}
                            onPress={() => router.push({ pathname: '/apps/[appId]', params: { appId: app.ID } })}
                        >
                            <View style={[styles.tile, { backgroundColor: app.Color ?? Colors.brand }]}>
                                <AppGlyph icon={app.Icon} />
                            </View>
                            <View style={styles.cardBody}>
                                <Text style={styles.cardTitle}>{app.Name}</Text>
                                {app.Description ? (
                                    <Text style={styles.cardSub} numberOfLines={2}>
                                        {app.Description}
                                    </Text>
                                ) : null}
                                <View style={styles.metaPill}>
                                    <Text style={styles.cardMeta}>
                                        {app.NavItems.length} {app.NavItems.length === 1 ? 'section' : 'sections'}
                                    </Text>
                                </View>
                            </View>
                            <Icons.ChevronRight size={16} color={Colors.ink3} />
                        </Pressable>
                    ))
                )}
                </View>
            </ScrollView>
        </SafeAreaView>
    );
}

/**
 * Renders an application's tile glyph.
 *
 * Metadata carries Font Awesome classes, which this app does not ship — it draws its own SVG icon
 * set. Rather than pull in a whole icon font for the launcher, the common families are mapped onto
 * the existing set and anything unrecognised falls back to a neutral grid. An app therefore always
 * gets *a* glyph, and one that is at least in the right family when we know it.
 */
function AppGlyph({ icon }: { icon: string | null }) {
    const name = (icon ?? '').toLowerCase();
    // Application tiles carry saturated DB-configured brand colors (e.g. royal blue, purple,
    // crimson) designed for high-contrast white glyphs in both light and dark modes.
    const color = '#ffffff';
    if (name.includes('comment') || name.includes('message') || name.includes('chat')) return <Icons.MessageSquare size={18} color={color} />;
    if (name.includes('inbox') || name.includes('envelope') || name.includes('mail')) return <Icons.Inbox size={18} color={color} />;
    if (name.includes('book') || name.includes('library')) return <Icons.BookOpen size={18} color={color} />;
    if (name.includes('folder')) return <Icons.Folder size={18} color={color} />;
    if (name.includes('table') || name.includes('database') || name.includes('grid')) return <Icons.Database size={18} color={color} />;
    if (name.includes('bolt') || name.includes('gear') || name.includes('sliders')) return <Icons.Sliders size={18} color={color} />;
    if (name.includes('note') || name.includes('pen') || name.includes('edit')) return <Icons.Edit size={18} color={color} />;
    if (name.includes('star') || name.includes('home')) return <Icons.Star size={18} color={color} />;
    if (name.includes('search') || name.includes('magnifying')) return <Icons.Search size={18} color={color} />;
    return <Icons.Grid size={18} color={color} />;
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    screen: { flex: 1, backgroundColor: Colors.surface },
    body: { flex: 1, backgroundColor: Colors.bg },
    header: {
        paddingTop: 10,
        paddingBottom: 12,
        backgroundColor: Colors.surface,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: Colors.line2,
    },
    headerLandscape: {
        height: COMPACT_HEADER_HEIGHT_PX,
        paddingTop: 0,
        paddingBottom: 0,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
    },
    title: { fontSize: 22, fontWeight: Type.bold, letterSpacing: -0.4, color: Colors.ink },
    titleLandscape: { fontSize: 17 },
    subtitle: { fontSize: 12.5, color: Colors.ink3, marginTop: 2 },
    list: { paddingTop: 16, paddingBottom: 28 },
    portraitList: { gap: 10 },
    landscapeGrid: {
        width: '100%',
        maxWidth: LANDSCAPE_MAX_CONTENT_WIDTH_PX,
        alignSelf: 'center',
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 10,
    },
    card: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        backgroundColor: Colors.surface,
        borderRadius: Radius.lg,
        padding: 14,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        ...Shadow.card,
    },
    cardLandscape: {
        width: '48.8%',
    },
    cardPressed: { opacity: 0.85 },
    tile: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
    cardBody: { flex: 1 },
    cardTitle: { fontSize: 15.5, fontWeight: Type.semibold, color: Colors.ink, letterSpacing: -0.1 },
    cardSub: { fontSize: 13, color: Colors.ink2, marginTop: 2, lineHeight: 18 },
    metaPill: {
        alignSelf: 'flex-start',
        marginTop: 6,
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: Radius.pill,
        backgroundColor: Colors.surface2,
    },
    cardMeta: { fontSize: 11, fontWeight: Type.semibold, color: Colors.ink3 },
    empty: { alignItems: 'center', paddingTop: 60, gap: 6 },
    emptyTitle: { fontSize: 17, fontWeight: Type.semibold, color: Colors.ink },
    muted: { fontSize: 14, color: Colors.ink3, textAlign: 'center' },
    error: { fontSize: 14, color: Colors.danger, textAlign: 'center', paddingTop: 40 },
});
