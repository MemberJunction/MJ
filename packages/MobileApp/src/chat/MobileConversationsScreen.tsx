import { router } from 'expo-router';
import { useMemo } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AgentAvatarStack } from '@/components/AgentAvatarStack';
import { Icons } from '@/components/Icon';
import { GroupConversations } from '@/data/adapt';
import type { ConversationSummary } from '@/data/types';
import { useConversations } from '@/hooks/useConversations';
import {
    COMPACT_HEADER_HEIGHT_PX,
    ComputeHorizontalSafePadding,
    LANDSCAPE_MAX_CONTENT_WIDTH_PX,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import { useMJ } from '@/providers/mj-provider';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';

/** Props for {@link MobileConversationsScreen}. */
export interface MobileConversationsScreenProps {
    /** Whether to render the standalone top header bar (false when hosted inside the Apps shell). */
    ShowHeader?: boolean;
    /** Whether to render the bottom Quick Access card (false when hosted inside the Apps shell). */
    ShowFooterNav?: boolean;
}

/**
 * Reusable Conversation list screen — all of the user's MJ conversations grouped by recency
 * (Pinned / Today / Yesterday / Earlier) inside elevated cards with hairline dividers.
 * Mounted both by the Chats tab and by Apps → Chat (`ChatConversationsResource`).
 */
export function MobileConversationsScreen({
    ShowHeader = true,
    ShowFooterNav = true,
}: MobileConversationsScreenProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const { status } = useMJ();
    const { Conversations: conversations, Loading: loading, Error: error, Refresh: refresh } = useConversations();

    const grouped = useMemo(() => {
        if (!conversations) return null;
        return GroupConversations(conversations, Colors);
    }, [conversations, Colors]);

    const totalCount = conversations?.length ?? 0;
    const headerHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 18);
    const scrollHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 16);

    const content = (
        <>
            {ShowHeader ? (
                <View
                    testID="conversations-header"
                    style={[
                        styles.navTop,
                        viewport.IsLandscape && styles.navTopLandscape,
                        headerHorizPad,
                    ]}
                >
                    <View style={[styles.titleStack, viewport.IsLandscape && styles.titleStackLandscape]}>
                        <Text style={[styles.title, viewport.IsLandscape && styles.titleLandscape]}>
                            Conversations
                        </Text>
                        {totalCount > 0 ? (
                            <Text style={styles.subtitle}>
                                {totalCount} thread{totalCount === 1 ? '' : 's'}
                            </Text>
                        ) : null}
                    </View>
                    <Pressable
                        hitSlop={8}
                        onPress={() => router.push('/new-conversation')}
                        style={({ pressed }) => [styles.headerAddBtn, pressed && styles.pressed]}
                        accessibilityRole="button"
                        accessibilityLabel="New conversation"
                    >
                        <Icons.Plus size={20} color={Colors.inverse} strokeWidth={2.4} />
                    </Pressable>
                </View>
            ) : null}

            <ScrollView
                style={styles.body}
                contentContainerStyle={[
                    styles.scroll,
                    scrollHorizPad,
                    !ShowHeader && { paddingBottom: Math.max(viewport.Insets.bottom, Spacing.xxxl) },
                ]}
                showsVerticalScrollIndicator={false}
                refreshControl={
                    <RefreshControl
                        refreshing={loading && status === 'ready'}
                        onRefresh={() => void refresh()}
                        tintColor={Colors.brand}
                    />
                }
            >
                <View style={viewport.IsLandscape ? styles.landscapeColumn : undefined}>
                <View style={styles.actions}>
                    <Pressable
                        onPress={() => router.push('/new-conversation')}
                        style={({ pressed }) => [styles.newButton, pressed && styles.pressed]}
                        accessibilityRole="button"
                    >
                        <Icons.Plus size={16} color={Colors.inverse} strokeWidth={2.5} />
                        <Text style={styles.newButtonText}>New conversation</Text>
                    </Pressable>
                </View>

                {error ? (
                    <View style={styles.errorBox}>
                        <Text style={styles.errorText} numberOfLines={3}>
                            Couldn't load conversations: {error.message}
                        </Text>
                        <Pressable onPress={() => void refresh()}>
                            <Text style={styles.errorRetry}>Try again</Text>
                        </Pressable>
                    </View>
                ) : null}

                {loading && !grouped ? (
                    <View style={styles.loadingBlock}>
                        <ActivityIndicator size="small" color={Colors.brand} />
                        <Text style={styles.loadingText}>Loading your conversations…</Text>
                    </View>
                ) : null}

                {grouped && totalCount === 0 && !loading ? (
                    <View style={styles.emptyBlock}>
                        <View style={styles.emptyIcon}>
                            <Icons.Sparkle size={28} color={Colors.brand} strokeWidth={2} />
                        </View>
                        <Text style={styles.emptyTitle}>No conversations yet</Text>
                        <Text style={styles.emptyBody}>
                            Tap "New conversation" to ask your first question.
                        </Text>
                    </View>
                ) : null}

                {grouped?.Pinned.length ? (
                    <>
                        <Section label="Pinned" icon={<Icons.Pin size={11} color={Colors.agentAnalyst} />} />
                        <View style={styles.listCard}>
                            {grouped.Pinned.map((conv, idx) => (
                                <ConversationRow key={conv.Id} conv={conv} first={idx === 0} />
                            ))}
                        </View>
                    </>
                ) : null}

                {grouped?.Today.length ? (
                    <>
                        <Section label={`Today · ${grouped.Today.length}`} />
                        <View style={styles.listCard}>
                            {grouped.Today.map((conv, idx) => (
                                <ConversationRow key={conv.Id} conv={conv} first={idx === 0} />
                            ))}
                        </View>
                    </>
                ) : null}

                {grouped?.Yesterday.length ? (
                    <>
                        <Section label={`Yesterday · ${grouped.Yesterday.length}`} />
                        <View style={styles.listCard}>
                            {grouped.Yesterday.map((conv, idx) => (
                                <ConversationRow key={conv.Id} conv={conv} first={idx === 0} />
                            ))}
                        </View>
                    </>
                ) : null}

                {grouped?.Earlier.length ? (
                    <>
                        <Section label={`Earlier · ${grouped.Earlier.length}`} />
                        <View style={styles.listCard}>
                            {grouped.Earlier.map((conv, idx) => (
                                <ConversationRow key={conv.Id} conv={conv} first={idx === 0} />
                            ))}
                        </View>
                    </>
                ) : null}

                {ShowFooterNav ? <FooterNav /> : null}
                </View>
            </ScrollView>
        </>
    );

    if (!ShowHeader) {
        return <View style={styles.embeddedRoot}>{content}</View>;
    }
    return (
        <SafeAreaView style={styles.safe} edges={['top']}>
            {content}
        </SafeAreaView>
    );
}

/** Recency-group header (e.g. "Today · 3"), with an optional leading icon. */
function Section({ label, icon }: { label: string; icon?: React.ReactNode }) {
    const styles = UseThemedStyles(createStyles);
    return (
        <View style={styles.section}>
            {icon}
            <Text style={styles.sectionLabel}>{label}</Text>
        </View>
    );
}

/** Single conversation list row inside a grouped card. */
function ConversationRow({ conv, first }: { conv: ConversationSummary; first: boolean }) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    return (
        <Pressable
            testID={`conversation-row-${conv.Id}`}
            accessibilityRole="button"
            accessibilityLabel={`Open conversation ${conv.Title}`}
            onPress={() => router.push({ pathname: '/chat/[id]', params: { id: conv.Id } })}
            style={({ pressed }) => [
                styles.row,
                !first && styles.rowDivider,
                pressed && styles.rowPressed,
            ]}
        >
            <View style={styles.avSlot}>
                <AgentAvatarStack agents={conv.Agents} size={34} borderColor={Colors.surface} />
            </View>
            <View style={styles.rowBody}>
                <View style={styles.bodyTop}>
                    <Text numberOfLines={1} style={styles.rowTitle}>{conv.Title}</Text>
                    <Text style={styles.rowTime}>{conv.Timestamp}</Text>
                </View>
                <Text numberOfLines={2} style={styles.rowSnippet}>{conv.Snippet}</Text>
                <View style={styles.rowMeta}>
                    <Text style={styles.agentTag} numberOfLines={1}>
                        {conv.Agents.length > 0
                            ? `${conv.Agents.map(a => a.name).join(' · ')} · ${conv.MessageCount} message${conv.MessageCount === 1 ? '' : 's'}`
                            : `${conv.MessageCount} message${conv.MessageCount === 1 ? '' : 's'}`}
                    </Text>
                    {conv.Live ? (
                        <View style={styles.liveTag}>
                            <View style={styles.liveDot} />
                            <Text style={styles.liveText}>live</Text>
                        </View>
                    ) : null}
                    {conv.Pinned ? <Icons.Pin size={10} color={Colors.agentAnalyst} /> : null}
                    {conv.UnreadCount ? (
                        <View style={styles.badge}>
                            <Text style={styles.badgeText}>{conv.UnreadCount}</Text>
                        </View>
                    ) : null}
                </View>
            </View>
        </Pressable>
    );
}

/** Bottom-of-list quick-links card: Apps, Data Explorer, and Profile. */
function FooterNav() {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    return (
        <View style={styles.footerWrap}>
            <Text style={styles.footerHeading}>QUICK ACCESS</Text>
            <View style={styles.footerCard}>
                <Pressable
                    onPress={() => router.push('/apps')}
                    style={({ pressed }) => [styles.footerRow, pressed && styles.rowPressed]}
                >
                    <View style={[styles.footerIcon, { backgroundColor: Colors.positiveSoft }]}>
                        <Icons.Grid size={17} color={Colors.positive} />
                    </View>
                    <View style={styles.footerBody}>
                        <Text style={styles.footerLabel}>Apps</Text>
                        <Text style={styles.footerSub}>Applications hosted in this workspace</Text>
                    </View>
                    <Icons.ChevronRight size={16} color={Colors.ink3} />
                </Pressable>
                <Pressable
                    onPress={() => router.push('/explorer')}
                    style={({ pressed }) => [styles.footerRow, styles.rowDivider, pressed && styles.rowPressed]}
                >
                    <View style={[styles.footerIcon, { backgroundColor: Colors.brandSoft }]}>
                        <Icons.Database size={17} color={Colors.brand} />
                    </View>
                    <View style={styles.footerBody}>
                        <Text style={styles.footerLabel}>Data Explorer</Text>
                        <Text style={styles.footerSub}>Entities · Queries · Dashboards</Text>
                    </View>
                    <Icons.ChevronRight size={16} color={Colors.ink3} />
                </Pressable>
                <Pressable
                    onPress={() => router.push('/profile')}
                    style={({ pressed }) => [styles.footerRow, styles.rowDivider, pressed && styles.rowPressed]}
                >
                    <View style={[styles.footerIcon, { backgroundColor: Colors.brand }]}>
                        <Icons.User size={17} color={Colors.inverse} />
                    </View>
                    <View style={styles.footerBody}>
                        <Text style={styles.footerLabel}>Profile</Text>
                        <Text style={styles.footerSub}>Settings &amp; account</Text>
                    </View>
                    <Icons.ChevronRight size={16} color={Colors.ink3} />
                </Pressable>
            </View>
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.surface },
    embeddedRoot: { flex: 1, backgroundColor: Colors.bg },
    body: { flex: 1, backgroundColor: Colors.bg },
    navTop: {
        minHeight: 58,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingVertical: 8,
        backgroundColor: Colors.surface,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: Colors.line2,
    },
    navTopLandscape: {
        minHeight: COMPACT_HEADER_HEIGHT_PX,
        height: COMPACT_HEADER_HEIGHT_PX,
        paddingVertical: 0,
    },
    titleStack: { flex: 1 },
    titleStackLandscape: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
    title: { fontSize: 22, fontWeight: Type.bold, letterSpacing: -0.4, color: Colors.ink },
    titleLandscape: { fontSize: 17 },
    subtitle: { fontSize: 12, color: Colors.ink3, marginTop: 1 },
    headerAddBtn: {
        width: 32,
        height: 32,
        borderRadius: 16,
        backgroundColor: Colors.brand,
        alignItems: 'center',
        justifyContent: 'center',
    },
    pressed: { opacity: 0.85 },
    scroll: { paddingBottom: Spacing.xxxl },
    landscapeColumn: { width: '100%', maxWidth: LANDSCAPE_MAX_CONTENT_WIDTH_PX, alignSelf: 'center' },

    actions: { flexDirection: 'row', gap: Spacing.sm, paddingTop: 14 },
    newButton: {
        flex: 1,
        height: 46,
        backgroundColor: Colors.brand,
        borderRadius: Radius.lg,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 7,
        ...Shadow.card,
    },
    newButtonText: { color: Colors.inverse, fontSize: 15, fontWeight: Type.semibold },

    errorBox: { marginTop: 12, padding: 12, backgroundColor: Colors.dangerSoft, borderRadius: Radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: Colors.line2 },
    errorText: { fontSize: 13, color: Colors.danger, lineHeight: 19 },
    errorRetry: { color: Colors.danger, fontSize: 13, fontWeight: Type.semibold, marginTop: 6 },

    loadingBlock: { paddingVertical: 28, alignItems: 'center', gap: 8 },
    loadingText: { fontSize: 13, color: Colors.ink3 },

    emptyBlock: { paddingVertical: 48, paddingHorizontal: 32, alignItems: 'center', gap: 14 },
    emptyIcon: { width: 64, height: 64, borderRadius: 18, backgroundColor: Colors.brandSoft, alignItems: 'center', justifyContent: 'center' },
    emptyTitle: { fontSize: 18, fontWeight: Type.semibold, color: Colors.ink, letterSpacing: -0.2 },
    emptyBody: { fontSize: 14, color: Colors.ink2, textAlign: 'center', lineHeight: 21 },

    section: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 4, paddingTop: 20, paddingBottom: 8 },
    sectionLabel: { fontSize: 11.5, fontWeight: Type.bold, letterSpacing: 1.3, color: Colors.ink3, textTransform: 'uppercase' },

    listCard: {
        backgroundColor: Colors.surface,
        borderRadius: Radius.lg,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        overflow: 'hidden',
        ...Shadow.card,
    },
    row: { flexDirection: 'row', gap: 12, paddingVertical: 13, paddingHorizontal: 14 },
    rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Colors.line2 },
    rowPressed: { backgroundColor: Colors.surface2 },
    avSlot: { width: 42, paddingTop: 2, justifyContent: 'flex-start', alignItems: 'flex-start' },
    rowBody: { flex: 1, minWidth: 0 },
    bodyTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    rowTitle: { fontSize: 15, fontWeight: Type.semibold, letterSpacing: -0.15, color: Colors.ink, flex: 1 },
    rowTime: { fontSize: 11.5, fontWeight: Type.medium, color: Colors.ink3 },
    rowSnippet: { fontSize: 13, lineHeight: 18, color: Colors.ink2, marginTop: 3 },
    rowMeta: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
    agentTag: { flex: 1, fontSize: 11.5, color: Colors.ink3, fontWeight: Type.medium },
    liveTag: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: Colors.positiveSoft, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999 },
    liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: Colors.positive },
    liveText: { fontSize: 10.5, fontWeight: Type.semibold, color: Colors.positive },
    badge: { backgroundColor: Colors.brand, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999 },
    badgeText: { fontSize: 10.5, fontWeight: Type.bold, color: Colors.inverse },

    footerWrap: { marginTop: 24 },
    footerHeading: { fontSize: 11.5, fontWeight: Type.bold, letterSpacing: 1.3, color: Colors.ink3, paddingHorizontal: 4, marginBottom: 8 },
    footerCard: {
        backgroundColor: Colors.surface,
        borderRadius: Radius.lg,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        overflow: 'hidden',
        ...Shadow.card,
    },
    footerRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14 },
    footerIcon: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
    footerBody: { flex: 1 },
    footerLabel: { fontSize: 14.5, fontWeight: Type.semibold, color: Colors.ink },
    footerSub: { fontSize: 12, color: Colors.ink3, marginTop: 1 },
});
