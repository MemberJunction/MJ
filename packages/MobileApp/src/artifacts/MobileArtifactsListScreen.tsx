import { useCallback, useEffect, useState } from 'react';
import { router } from 'expo-router';
import {
    ActivityIndicator,
    Pressable,
    RefreshControl,
    ScrollView,
    StyleSheet,
    Text,
    View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
    ExtractHumanReadablePreview,
    ResolveArtifactVisualMeta,
} from '@/artifacts/parsers/artifact-preview';
import { Icons } from '@/components/Icon';
import { LoadRecentArtifacts, type RecentArtifactRow } from '@/data/services/artifacts';
import { useMJ } from '@/providers/mj-provider';
import {
    COMPACT_HEADER_HEIGHT_PX,
    ComputeHorizontalSafePadding,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

/** Props for {@link MobileArtifactsListScreen}. */
export interface MobileArtifactsListScreenProps {
    /** Whether to render the standalone top header bar (false when hosted inside the Apps shell). */
    ShowHeader?: boolean;
}

/**
 * Reusable Artifacts / Library list screen backed by `LoadRecentArtifacts()`.
 * Mounted both by `/artifacts` and by Apps → Chat → Library (`ChatCollectionsResource`).
 */
export function MobileArtifactsListScreen({ ShowHeader = true }: MobileArtifactsListScreenProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const { status } = useMJ();
    const [items, setItems] = useState<readonly RecentArtifactRow[]>([]);
    const [loading, setLoading] = useState<boolean>(true);
    const [error, setError] = useState<string | null>(null);
    const headerHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 20);
    const listHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 16);

    const refresh = useCallback(async () => {
        if (status !== 'ready') {
            setLoading(false);
            return;
        }
        setLoading(true);
        setError(null);
        try {
            const loaded = await LoadRecentArtifacts();
            setItems(loaded);
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setLoading(false);
        }
    }, [status]);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    const body = (
        <>
            {ShowHeader ? (
                <View
                    style={[
                        styles.header,
                        viewport.IsLandscape && { height: COMPACT_HEADER_HEIGHT_PX },
                        headerHorizPad,
                    ]}
                >
                    <Text style={[styles.title, viewport.IsLandscape && { fontSize: 17 }]}>Artifacts</Text>
                </View>
            ) : null}

            <ScrollView
                contentContainerStyle={[
                    styles.list,
                    listHorizPad,
                    { paddingBottom: Math.max(viewport.Insets.bottom + 16, 32) },
                ]}
                refreshControl={
                    <RefreshControl refreshing={loading} onRefresh={() => void refresh()} tintColor={Colors.brand} />
                }
            >
                {loading && items.length === 0 ? (
                    <View style={styles.empty}>
                        <ActivityIndicator color={Colors.brand} />
                    </View>
                ) : error ? (
                    <View style={styles.empty}>
                        <Text style={styles.errorText}>{error}</Text>
                    </View>
                ) : items.length === 0 ? (
                    <View style={styles.empty}>
                        <Icons.FileText size={28} color={Colors.ink3} />
                        <Text style={styles.emptyTitle}>No artifacts yet</Text>
                        <Text style={styles.emptyCopy}>
                            Charts, tables, and documents created in conversations appear here.
                        </Text>
                    </View>
                ) : (
                    items.map((item) => {
                        const visual = ResolveArtifactVisualMeta(item.ArtifactType);
                        const Glyph = Icons[visual.Icon];
                        const cleanDesc = ExtractHumanReadablePreview(
                            item.Description,
                            undefined,
                            item.ArtifactType ?? '',
                        );
                        return (
                            <Pressable
                                key={item.ID}
                                testID={`artifact-row-${item.ID}`}
                                accessibilityRole="button"
                                onPress={() =>
                                    router.push({
                                        pathname: '/artifact/[id]',
                                        params: {
                                            id: item.ID,
                                            ...(item.Source ? { source: item.Source } : {}),
                                        },
                                    })
                                }
                                style={styles.card}
                            >
                                <View style={styles.cardHeader}>
                                    <View style={[styles.cardIcon, { backgroundColor: Colors[visual.TintKey] }]}>
                                        <Glyph size={15} color={Colors.inverse} strokeWidth={2.1} />
                                    </View>
                                    <Text style={styles.cardTitle} numberOfLines={1}>
                                        {item.Name || 'Untitled Artifact'}
                                    </Text>
                                    {item.ArtifactType ? (
                                        <View style={styles.typePill}>
                                            <Text style={styles.typePillText}>{item.ArtifactType}</Text>
                                        </View>
                                    ) : null}
                                </View>
                                {cleanDesc ? (
                                    <Text style={styles.cardDesc} numberOfLines={2}>
                                        {cleanDesc}
                                    </Text>
                                ) : null}
                            </Pressable>
                        );
                    })
                )}
            </ScrollView>
        </>
    );

    if (!ShowHeader) {
        return (
            <View style={styles.safe} testID="artifacts-index-screen">
                {body}
            </View>
        );
    }
    return (
        <SafeAreaView style={styles.safe} edges={['top']} testID="artifacts-index-screen">
            {body}
        </SafeAreaView>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        safe: { flex: 1, backgroundColor: Colors.bg },
        header: {
            height: 56,
            justifyContent: 'center',
            paddingHorizontal: 20,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line2,
        },
        title: { fontSize: 22, fontWeight: Type.bold, color: Colors.ink, letterSpacing: -0.4 },
        list: { padding: 16, gap: 10, flexGrow: 1 },
        empty: {
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            paddingVertical: 48,
            paddingHorizontal: 24,
            gap: 8,
        },
        emptyTitle: { fontSize: 16, fontWeight: Type.semibold, color: Colors.ink },
        emptyCopy: { fontSize: 13, color: Colors.ink3, textAlign: 'center', lineHeight: 19 },
        errorText: { fontSize: 13, color: Colors.danger, textAlign: 'center' },
        card: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 14,
            gap: 6,
            ...Shadow.card,
        },
        cardHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
        cardIcon: {
            width: 30,
            height: 30,
            borderRadius: 8,
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
        },
        cardTitle: { flex: 1, fontSize: 15, fontWeight: Type.semibold, color: Colors.ink },
        typePill: {
            paddingHorizontal: 8,
            paddingVertical: 2,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brandSoft,
        },
        typePillText: { fontSize: 11, fontWeight: Type.semibold, color: Colors.brand },
        cardDesc: { fontSize: 12.5, color: Colors.ink3, lineHeight: 18 },
    });
