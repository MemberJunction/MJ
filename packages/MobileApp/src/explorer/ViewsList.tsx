/**
 * @fileoverview Mobile Data Explorer `Views` surface — lists saved `MJ: User Views`
 * accessible to the user with search, Scope (`All` / `Mine` / `Shared`) filter,
 * Entity filter, ViewType badge, and linked Project pills.
 *
 * Chrome-free body so it mounts identically inside:
 * - Apps → Data Explorer → `Views` tab (`UserViewsLibraryResource`)
 * - Home → Data Explorer → Views (`/explorer/views`)
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    ActivityIndicator,
    Pressable,
    RefreshControl,
    ScrollView,
    StyleSheet,
    Text,
    TextInput,
    View,
} from 'react-native';
import { router } from 'expo-router';
import { UUIDsEqual } from '@memberjunction/global';
import { Icons } from '@/components/Icon';
import {
    FilterMobileSavedViews,
    LoadAccessibleViews,
    type MobileSavedViewItem,
    type MobileViewsScope,
    type MobileViewTypeKind,
} from '@/data/services/views';
import { useMJ } from '@/providers/mj-provider';
import {
    ComputeHorizontalSafePadding,
    LANDSCAPE_MAX_CONTENT_WIDTH_PX,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

function viewTypeAppearance(
    kind: MobileViewTypeKind,
    Colors: MobileColorPalette,
): { Icon: keyof typeof Icons; Tint: string; Bg: string } {
    switch (kind) {
        case 'chart':
            return { Icon: 'Sparkle', Tint: Colors.agentResearch, Bg: Colors.brandSoft };
        case 'cards':
            return { Icon: 'Grid', Tint: Colors.agentAnalyst, Bg: Colors.positiveSoft };
        case 'grid':
        default:
            return { Icon: 'Database', Tint: Colors.brand, Bg: Colors.brandSoft };
    }
}

/**
 * Pure presentational body for the Data Explorer `Views` surface, exported for unit tests.
 */
export function ViewsListBody({
    Views,
    Loading,
    ErrorMessage,
    Search,
    Scope,
    SelectedEntityID,
    SelectedProjectID = null,
    OnSearchChange,
    OnScopeChange,
    OnEntityChange,
    OnProjectChange,
    OnRefresh,
    OnSelectView,
}: {
    readonly Views: readonly MobileSavedViewItem[] | null;
    readonly Loading: boolean;
    readonly ErrorMessage: string | null;
    readonly Search: string;
    readonly Scope: MobileViewsScope;
    readonly SelectedEntityID: string | null;
    readonly SelectedProjectID?: string | null;
    readonly OnSearchChange: (text: string) => void;
    readonly OnScopeChange: (scope: MobileViewsScope) => void;
    readonly OnEntityChange: (entityId: string | null) => void;
    readonly OnProjectChange?: (projectId: string | null) => void;
    readonly OnRefresh: () => void;
    readonly OnSelectView: (view: MobileSavedViewItem) => void;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const searchHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 16);
    const listHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 12);
    const bottomPad = Math.max(viewport.Insets.bottom + 16, 32);

    const list = Views ?? [];

    const scopeCounts = useMemo(() => {
        let mine = 0;
        let shared = 0;
        for (const v of list) {
            if (v.IsOwnedByCurrentUser) mine += 1;
            if (v.IsShared && !v.IsOwnedByCurrentUser) shared += 1;
        }
        return { All: list.length, Mine: mine, Shared: shared };
    }, [list]);

    const entities = useMemo(() => {
        const seen = new Map<string, { ID: string; Label: string }>();
        for (const v of list) {
            const key = v.EntityID.toLowerCase();
            if (!seen.has(key)) {
                seen.set(key, { ID: v.EntityID, Label: v.EntityDisplayName });
            }
        }
        return Array.from(seen.values()).sort((a, b) => a.Label.localeCompare(b.Label));
    }, [list]);

    const projects = useMemo(() => {
        const seen = new Map<string, { ID: string; Name: string; Color: string | null }>();
        for (const v of list) {
            for (const p of v.Projects) {
                const key = p.ID.toLowerCase();
                if (!seen.has(key)) {
                    seen.set(key, { ID: p.ID, Name: p.Name, Color: p.Color });
                }
            }
        }
        return Array.from(seen.values()).sort((a, b) => a.Name.localeCompare(b.Name));
    }, [list]);

    const filtered = useMemo(
        () =>
            FilterMobileSavedViews(list, {
                Scope,
                EntityID: SelectedEntityID,
                ProjectID: SelectedProjectID,
                SearchText: Search,
            }),
        [list, Scope, SelectedEntityID, SelectedProjectID, Search],
    );

    return (
        <View style={styles.body} testID="views-list-surface">
            {/* Search box */}
            <View
                style={[
                    styles.search,
                    { marginLeft: searchHorizPad.paddingLeft, marginRight: searchHorizPad.paddingRight },
                ]}
            >
                <Icons.Search size={16} color={Colors.ink3} />
                <TextInput
                    testID="views-search-input"
                    value={Search}
                    onChangeText={OnSearchChange}
                    placeholder="Search saved views, entities, projects"
                    placeholderTextColor={Colors.ink3}
                    style={styles.searchInput}
                    autoCapitalize="none"
                />
                {Search.length > 0 ? (
                    <Pressable hitSlop={8} onPress={() => OnSearchChange('')} accessibilityLabel="Clear search">
                        <Icons.X size={15} color={Colors.ink3} />
                    </Pressable>
                ) : null}
            </View>

            {/* Scope filter pills (All / Mine / Shared) */}
            <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.chipStrip}
                contentContainerStyle={[styles.chipRow, searchHorizPad]}
            >
                {(
                    [
                        { Key: 'all' as const, Label: `All (${scopeCounts.All})` },
                        { Key: 'mine' as const, Label: `Mine (${scopeCounts.Mine})` },
                        { Key: 'shared' as const, Label: `Shared (${scopeCounts.Shared})` },
                    ] as const
                ).map((item) => {
                    const active = Scope === item.Key;
                    return (
                        <Pressable
                            key={item.Key}
                            testID={`views-scope-${item.Key}`}
                            accessibilityRole="tab"
                            accessibilityState={{ selected: active }}
                            style={[styles.chip, active && styles.chipActive]}
                            onPress={() => OnScopeChange(item.Key)}
                        >
                            <Text style={[styles.chipText, active && styles.chipTextActive]}>{item.Label}</Text>
                        </Pressable>
                    );
                })}
            </ScrollView>

            {/* Entity filter chips */}
            {entities.length > 1 ? (
                <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    style={styles.chipStrip}
                    contentContainerStyle={[styles.chipRow, searchHorizPad]}
                >
                    <Pressable
                        testID="views-entity-all"
                        style={[styles.entityChip, SelectedEntityID === null && styles.entityChipActive]}
                        onPress={() => OnEntityChange(null)}
                    >
                        <Text
                            style={[
                                styles.entityChipText,
                                SelectedEntityID === null && styles.entityChipTextActive,
                            ]}
                        >
                            All Entities
                        </Text>
                    </Pressable>
                    {entities.map((ent) => {
                        const active = SelectedEntityID !== null && UUIDsEqual(SelectedEntityID, ent.ID);
                        return (
                            <Pressable
                                key={ent.ID}
                                testID={`views-entity-${ent.ID}`}
                                style={[styles.entityChip, active && styles.entityChipActive]}
                                onPress={() => OnEntityChange(active ? null : ent.ID)}
                            >
                                <Text style={[styles.entityChipText, active && styles.entityChipTextActive]}>
                                    {ent.Label}
                                </Text>
                            </Pressable>
                        );
                    })}
                </ScrollView>
            ) : null}

            {/* Project filter chips (shown when any accessible view is linked to a Project) */}
            {projects.length > 0 && OnProjectChange ? (
                <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    style={styles.chipStrip}
                    contentContainerStyle={[styles.chipRow, searchHorizPad]}
                >
                    <Pressable
                        testID="views-project-all"
                        style={[styles.entityChip, SelectedProjectID === null && styles.entityChipActive]}
                        onPress={() => OnProjectChange(null)}
                    >
                        <Text
                            style={[
                                styles.entityChipText,
                                SelectedProjectID === null && styles.entityChipTextActive,
                            ]}
                        >
                            All Projects
                        </Text>
                    </Pressable>
                    {projects.map((proj) => {
                        const active = SelectedProjectID !== null && UUIDsEqual(SelectedProjectID, proj.ID);
                        return (
                            <Pressable
                                key={proj.ID}
                                testID={`views-project-filter-${proj.ID}`}
                                style={[styles.entityChip, styles.projectFilterChip, active && styles.entityChipActive]}
                                onPress={() => OnProjectChange(active ? null : proj.ID)}
                            >
                                <View
                                    style={[styles.projectDot, { backgroundColor: proj.Color || Colors.brand }]}
                                />
                                <Text style={[styles.entityChipText, active && styles.entityChipTextActive]}>
                                    {proj.Name}
                                </Text>
                            </Pressable>
                        );
                    })}
                </ScrollView>
            ) : null}

            {/* Saved Views list */}
            <ScrollView
                contentContainerStyle={[styles.list, listHorizPad, { paddingBottom: bottomPad }]}
                refreshControl={
                    <RefreshControl refreshing={Loading} onRefresh={OnRefresh} tintColor={Colors.brand} />
                }
            >
                <View style={viewport.IsLandscape ? styles.landscapeColumn : styles.listInner}>
                {Loading && Views === null ? (
                    <View style={styles.centerBox}>
                        <ActivityIndicator color={Colors.brand} />
                        <Text style={styles.muted}>Loading saved views…</Text>
                    </View>
                ) : ErrorMessage ? (
                    <View style={styles.centerBox}>
                        <Text style={styles.errorText}>{ErrorMessage}</Text>
                    </View>
                ) : filtered.length === 0 ? (
                    <View style={styles.centerBox}>
                        <Text style={styles.emptyTitle}>
                            {list.length === 0 ? 'No saved views yet' : 'No views match your filters'}
                        </Text>
                        <Text style={styles.muted}>
                            {list.length === 0
                                ? 'Create or share views in MJ Explorer or via Chat to open them here.'
                                : 'Try clearing the search or switching entity/scope filters.'}
                        </Text>
                    </View>
                ) : (
                    filtered.map((view) => {
                        const appearance = viewTypeAppearance(view.ViewTypeKind, Colors);
                        const Glyph = Icons[appearance.Icon];
                        const typeBadge = view.ChartSubtype
                            ? `${view.ViewTypeLabel} · ${view.ChartSubtype}`
                            : view.ViewTypeLabel;

                        return (
                            <Pressable
                                key={view.ID}
                                testID={`view-row-${view.ID}`}
                                style={({ pressed }) => [styles.card, pressed && styles.pressed]}
                                accessibilityRole="button"
                                accessibilityLabel={`Open view ${view.Name}`}
                                onPress={() => OnSelectView(view)}
                            >
                                <View style={[styles.rowIcon, { backgroundColor: appearance.Bg }]}>
                                    <Glyph size={17} color={appearance.Tint} strokeWidth={2.2} />
                                </View>
                                <View style={styles.rowBody}>
                                    <Text style={styles.rowTitle} numberOfLines={1}>
                                        {view.Name}
                                    </Text>
                                    {view.Description ? (
                                        <Text style={styles.rowSub} numberOfLines={1}>
                                            {view.Description}
                                        </Text>
                                    ) : null}
                                    <View style={styles.pillRow}>
                                        <View style={styles.entityPill}>
                                            <Text style={styles.entityPillText} numberOfLines={1}>
                                                {view.EntityDisplayName}
                                            </Text>
                                        </View>
                                        <View style={styles.typePill}>
                                            <Text style={styles.typePillText} numberOfLines={1}>
                                                {typeBadge}
                                            </Text>
                                        </View>
                                        <Text style={styles.ownerBadge}>
                                            {view.IsOwnedByCurrentUser ? 'Mine' : 'Shared'}
                                        </Text>
                                        {view.Projects.map((proj) => (
                                            <View
                                                key={proj.ID}
                                                testID={`view-project-pill-${proj.ID}`}
                                                style={styles.projectPill}
                                            >
                                                <View
                                                    style={[
                                                        styles.projectDot,
                                                        { backgroundColor: proj.Color || Colors.brand },
                                                    ]}
                                                />
                                                <Text style={styles.projectPillText} numberOfLines={1}>
                                                    {proj.Name}
                                                </Text>
                                            </View>
                                        ))}
                                    </View>
                                </View>
                                <Icons.ChevronRight size={16} color={Colors.ink3} strokeWidth={2} />
                            </Pressable>
                        );
                    })
                )}
                </View>
            </ScrollView>
        </View>
    );
}

/**
 * Stateful Data Explorer `Views` list backed by `LoadAccessibleViews()`.
 */
export function ViewsList() {
    const { status } = useMJ();
    const [views, setViews] = useState<MobileSavedViewItem[] | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [search, setSearch] = useState('');
    const [scope, setScope] = useState<MobileViewsScope>('all');
    const [selectedEntityId, setSelectedEntityId] = useState<string | null>(null);
    const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
    const requestEpochRef = useRef(0);

    const refresh = useCallback(
        async (forceRefresh = false) => {
            const epoch = ++requestEpochRef.current;
            if (status !== 'ready') {
                setLoading(false);
                return;
            }
            setLoading(true);
            setError(null);
            try {
                const loaded = await LoadAccessibleViews({ ForceRefresh: forceRefresh });
                if (requestEpochRef.current !== epoch) return;
                setViews(loaded);
            } catch (err) {
                if (requestEpochRef.current !== epoch) return;
                setError(err instanceof Error ? err.message : String(err));
            } finally {
                if (requestEpochRef.current === epoch) {
                    setLoading(false);
                }
            }
        },
        [status],
    );

    useEffect(() => {
        void refresh(false);
    }, [refresh]);

    return (
        <ViewsListBody
            Views={views}
            Loading={loading}
            ErrorMessage={error}
            Search={search}
            Scope={scope}
            SelectedEntityID={selectedEntityId}
            SelectedProjectID={selectedProjectId}
            OnSearchChange={setSearch}
            OnScopeChange={setScope}
            OnEntityChange={setSelectedEntityId}
            OnProjectChange={setSelectedProjectId}
            OnRefresh={() => void refresh(true)}
            OnSelectView={(v) => router.push({ pathname: '/explorer/view/[id]', params: { id: v.ID } })}
        />
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        body: { flex: 1 },
        search: {
            marginHorizontal: 16,
            marginTop: 12,
            marginBottom: 8,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            height: 42,
            borderRadius: Radius.lg,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            paddingHorizontal: 12,
        },
        searchInput: { flex: 1, fontSize: 14, color: Colors.ink },

        chipStrip: { flexGrow: 0, flexShrink: 0 },
        chipRow: { paddingHorizontal: 16, paddingBottom: 8, gap: 7, alignItems: 'center' },
        chip: {
            paddingHorizontal: 12,
            paddingVertical: 6,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        chipActive: { backgroundColor: Colors.brand, borderColor: Colors.brand },
        chipText: { fontSize: 12.5, fontWeight: Type.semibold, color: Colors.ink2 },
        chipTextActive: { color: Colors.inverse },

        entityChip: {
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        projectFilterChip: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 5,
        },
        entityChipActive: { backgroundColor: Colors.brandSoft, borderColor: Colors.brand },
        entityChipText: { fontSize: 12, fontWeight: Type.medium, color: Colors.ink2 },
        entityChipTextActive: { color: Colors.brand, fontWeight: Type.semibold },

        list: { paddingTop: 4, paddingBottom: 32, flexGrow: 1 },
        listInner: { gap: 8 },
        landscapeColumn: { width: '100%', maxWidth: LANDSCAPE_MAX_CONTENT_WIDTH_PX, alignSelf: 'center', gap: 8 },
        centerBox: { paddingVertical: 40, paddingHorizontal: 24, alignItems: 'center', gap: 8 },
        emptyTitle: { fontSize: 15.5, fontWeight: Type.semibold, color: Colors.ink },
        muted: { fontSize: 13, color: Colors.ink3, textAlign: 'center', lineHeight: 19 },
        errorText: { fontSize: 13, color: Colors.danger, textAlign: 'center' },

        card: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            borderRadius: Radius.lg,
            padding: 12,
            ...Shadow.card,
        },
        pressed: { opacity: 0.8 },
        rowIcon: {
            width: 36,
            height: 36,
            borderRadius: 10,
            alignItems: 'center',
            justifyContent: 'center',
        },
        rowBody: { flex: 1, gap: 4 },
        rowTitle: { fontSize: 14.5, fontWeight: Type.semibold, color: Colors.ink },
        rowSub: { fontSize: 12, color: Colors.ink3 },
        pillRow: {
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 6,
            marginTop: 2,
        },
        entityPill: {
            backgroundColor: Colors.brandSoft,
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: Radius.pill,
        },
        entityPillText: { fontSize: 11, fontWeight: Type.semibold, color: Colors.brand },
        typePill: {
            backgroundColor: Colors.surface2,
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: Radius.pill,
        },
        typePillText: { fontSize: 11, fontWeight: Type.medium, color: Colors.ink2 },
        ownerBadge: { fontSize: 11, color: Colors.ink3, fontWeight: Type.medium },
        projectPill: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: Radius.pill,
            maxWidth: 150,
        },
        projectDot: { width: 6, height: 6, borderRadius: 3 },
        projectPillText: { fontSize: 11, fontWeight: Type.medium, color: Colors.ink2, flexShrink: 1 },
    });
