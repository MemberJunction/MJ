import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icons } from '@/components/Icon';
import { useEntityRecords } from '@/hooks/useExplorer';
import type { EntityRecordRow } from '@/data/services/explorer';
import {
    COMPACT_HEADER_HEIGHT_PX,
    ComputeHorizontalSafePadding,
    NavigateBackOrFallback,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

/**
 * Entity records screen.
 *
 * Route: `/explorer/entity/:name` (Expo Router, `app/explorer/entity/[name].tsx`).
 * Uses `ViewerQueryPlanner` + `FieldFormatterCore` via `useEntityRecords` for paginated
 * loading, formatted display values, and live search.
 */
export default function EntityRecordsScreen() {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const { name } = useLocalSearchParams<{ name: string }>();
    const entityName = name ?? '';
    const [search, setSearch] = useState('');
    const { data, loading, loadingMore, hasMore, error, refresh, loadMore } = useEntityRecords(entityName, search);
    const headerHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 14);
    const searchHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 16);
    const listHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 12);

    // Server-side `UserSearchString` via `ViewerQueryPlanner` searches across all searchable
    // columns — render the returned page directly without re-filtering to title/subtitle.
    const rows = data?.Rows ?? [];

    const displayName = data?.entity.DisplayName || entityName;
    const countLabel = !data
        ? 'Loading…'
        : data.TotalRowCount !== null
            ? `${data.TotalShown} of ${data.TotalRowCount}`
            : `${data.TotalShown} shown`;

    return (
        <SafeAreaView style={styles.safe} edges={['top']}>
            <View
                style={[
                    styles.header,
                    viewport.IsLandscape && { height: COMPACT_HEADER_HEIGHT_PX },
                    headerHorizPad,
                ]}
            >
                <Pressable hitSlop={8} style={styles.iconBtn} onPress={() => NavigateBackOrFallback()}>
                    <Icons.ChevronLeft size={22} color={Colors.ink} strokeWidth={2.2} />
                </Pressable>
                <View style={styles.headerCenter}>
                    <Text style={styles.headerTitle} numberOfLines={1}>{displayName}</Text>
                    <Text style={styles.headerSub}>{countLabel}</Text>
                </View>
                <View style={styles.iconBtn} />
            </View>

            <View
                style={[
                    styles.searchRow,
                    { marginLeft: searchHorizPad.paddingLeft, marginRight: searchHorizPad.paddingRight },
                ]}
            >
                <Icons.Search size={16} color={Colors.ink3} />
                <TextInput
                    value={search}
                    onChangeText={setSearch}
                    placeholder={`Search ${displayName.toLowerCase()}`}
                    placeholderTextColor={Colors.ink3}
                    style={styles.searchInput}
                    autoCapitalize="none"
                />
            </View>

            <ScrollView
                contentContainerStyle={[
                    styles.list,
                    listHorizPad,
                    { paddingBottom: Math.max(viewport.Insets.bottom + 84, 100) },
                ]}
                refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} tintColor={Colors.brand} />}
            >
                {error ? (
                    <View style={styles.errorBox}><Text style={styles.errorText}>{error.message}</Text></View>
                ) : null}
                {loading && !data ? (
                    <View style={styles.loadingBlock}><ActivityIndicator color={Colors.brand} /></View>
                ) : null}
                {data && rows.length === 0 && !loading ? (
                    <Text style={styles.empty}>No records{search ? ` match "${search}"` : ''}.</Text>
                ) : null}
                {rows.map((row) => <RecordCard key={row.id} row={row} entityName={entityName} />)}
                {hasMore ? (
                    <Pressable
                        style={styles.loadMoreBtn}
                        onPress={() => void loadMore()}
                        disabled={loading || loadingMore}
                    >
                        {loadingMore ? (
                            <ActivityIndicator size="small" color={Colors.brand} />
                        ) : (
                            <Text style={styles.loadMoreText}>Load more records</Text>
                        )}
                    </Pressable>
                ) : null}
            </ScrollView>

            {data ? (
                <Pressable
                    style={[
                        styles.fab,
                        {
                            right: Math.max(viewport.Insets.right + 12, 20),
                            bottom: Math.max(viewport.Insets.bottom + 12, 28),
                        },
                    ]}
                    onPress={() => router.push('/new-conversation')}
                >
                    <View style={styles.fabAv}><Icons.Sparkle size={12} color={Colors.inverse} strokeWidth={2.2} /></View>
                    <Text style={styles.fabText}>Ask Agent about these</Text>
                </Pressable>
            ) : null}
        </SafeAreaView>
    );
}

/** One record row as a card (title + optional subtitle); tap navigates to record detail. */
function RecordCard({ row, entityName }: { row: EntityRecordRow; entityName: string }) {
    const styles = UseThemedStyles(createStyles);
    return (
        <Pressable
            testID={`explorer-record-row-${row.id}`}
            accessibilityRole="button"
            accessibilityLabel={`Open record ${row.title}`}
            style={styles.card}
            onPress={() => router.push({ pathname: '/explorer/record/[id]', params: { id: row.id, entity: entityName } })}
        >
            <Text style={styles.cardName} numberOfLines={1}>{row.title}</Text>
            {row.subtitle ? <Text style={styles.cardMeta} numberOfLines={1}>{row.subtitle}</Text> : null}
        </Pressable>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    header: { height: 56, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Colors.line2 },
    iconBtn: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: Radius.md },
    headerCenter: { flex: 1, alignItems: 'center' },
    headerTitle: { fontSize: 16, fontWeight: Type.semibold, color: Colors.ink, maxWidth: 240 },
    headerSub: { fontSize: 11, color: Colors.ink3, marginTop: 1 },
    searchRow: { margin: 16, marginBottom: 8, backgroundColor: Colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: Colors.line2, height: 42, borderRadius: 12, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12 },
    searchInput: { flex: 1, fontSize: 14, color: Colors.ink },
    list: { paddingHorizontal: 12, paddingBottom: 100 },
    errorBox: { backgroundColor: Colors.dangerSoft, borderRadius: Radius.lg, padding: 12, marginBottom: 8 },
    errorText: { color: Colors.danger, fontSize: 13 },
    loadingBlock: { paddingVertical: 32, alignItems: 'center' },
    empty: { textAlign: 'center', color: Colors.ink3, fontSize: 13, paddingVertical: 24 },
    card: { backgroundColor: Colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: Colors.line2, borderRadius: Radius.lg, padding: 14, marginBottom: 6, ...Shadow.card },
    cardName: { fontSize: 14.5, fontWeight: Type.semibold, color: Colors.ink, letterSpacing: -0.1 },
    cardMeta: { fontSize: 12, color: Colors.ink3, marginTop: 4 },
    loadMoreBtn: { marginTop: 8, marginBottom: 12, height: 44, borderRadius: Radius.lg, backgroundColor: Colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: Colors.line2, alignItems: 'center', justifyContent: 'center' },
    loadMoreText: { fontSize: 13.5, fontWeight: Type.semibold, color: Colors.brand },
    fab: { position: 'absolute', bottom: 28, right: 20, backgroundColor: Colors.ink, paddingLeft: 14, paddingRight: 16, paddingVertical: 12, borderRadius: 999, flexDirection: 'row', alignItems: 'center', gap: 8, ...Shadow.fab },
    fabAv: { width: 22, height: 22, borderRadius: 11, backgroundColor: Colors.brand, alignItems: 'center', justifyContent: 'center' },
    fabText: { color: Colors.inverse, fontSize: 13.5, fontWeight: Type.semibold },
});
