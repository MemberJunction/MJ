import { router } from 'expo-router';
import { useMemo } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AgentAvatarStack } from '@/components/AgentAvatarStack';
import { Icons } from '@/components/Icon';
import { GroupConversations } from '@/data/adapt';
import type { ConversationSummary } from '@/data/types';
import { useConversations } from '@/hooks/useConversations';
import { useMJ } from '@/providers/mj-provider';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';

/**
 * Conversation list — the app's global navigation root (post-login home).
 *
 * Route: `/conversations` (Expo Router, `app/conversations.tsx`); the boot gate
 *   (`app/index.tsx`) redirects a connected user here.
 * Purpose: list the user's MJ conversations, grouped by recency, with entry
 *   points to start a new one and to jump into a thread.
 * Data: `useConversations()` hook (MJ `Conversations` via RunView) supplying
 *   `{ conversations, loading, error, refresh }`; `GroupConversations()`
 *   (`@/data/adapt`) buckets them into pinned / today / yesterday / earlier;
 *   `useMJ()` for connection `status` (gates the pull-to-refresh spinner). Real
 *   data only — no mock fallback.
 * Interactions: pull-to-refresh, "New conversation" -> `/new-conversation`,
 *   tap a row -> `/chat/[id]`, footer nav -> `/explorer` and `/profile`.
 * Mockup: `plans/mobile-app-react-native/html/conversation-list.html`.
 */
export default function ConversationsScreen() {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const { status } = useMJ();
    const { Conversations: conversations, Loading: loading, Error: error, Refresh: refresh } = useConversations();

    const grouped = useMemo(() => {
        if (!conversations) return null;
        return GroupConversations(conversations);
    }, [conversations]);

    const totalCount = conversations?.length ?? 0;

    return (
        <SafeAreaView style={styles.safe} edges={['top']}>
            {/*
              * The filter button that used to sit here had no `onPress` at all — it rendered,
              * it depressed, and nothing happened. A control that looks live and is not costs more
              * than the blank space, so it is gone until there is a filter behind it.
              */}
            <View style={styles.navTop}>
                <View style={styles.titleStack}>
                    <Text style={styles.title}>Conversations</Text>
                </View>
            </View>

            <ScrollView
                contentContainerStyle={styles.scroll}
                refreshControl={
                    <RefreshControl
                        refreshing={loading && status === 'ready'}
                        onRefresh={() => void refresh()}
                        tintColor={Colors.brand}
                    />
                }
            >
                <View style={styles.actions}>
                    <Pressable
                        style={styles.newButton}
                        onPress={() => router.push('/new-conversation')}
                    >
                        <Icons.Plus size={14} color={Colors.inverse} strokeWidth={2.5} />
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
                        <Section label="Pinned" icon={<Icons.Pin size={11} color="#c9a76b" />} />
                        <View style={styles.list}>
                            {grouped.Pinned.map((conv) => <ConversationRow key={conv.Id} conv={conv} />)}
                        </View>
                    </>
                ) : null}

                {grouped?.Today.length ? (
                    <>
                        <Section label={`Today · ${grouped.Today.length}`} />
                        <View style={styles.list}>
                            {grouped.Today.map((conv) => <ConversationRow key={conv.Id} conv={conv} />)}
                        </View>
                    </>
                ) : null}

                {grouped?.Yesterday.length ? (
                    <>
                        <Section label={`Yesterday · ${grouped.Yesterday.length}`} />
                        <View style={styles.list}>
                            {grouped.Yesterday.map((conv) => <ConversationRow key={conv.Id} conv={conv} />)}
                        </View>
                    </>
                ) : null}

                {grouped?.Earlier.length ? (
                    <>
                        <Section label={`Earlier · ${grouped.Earlier.length}`} />
                        <View style={styles.list}>
                            {grouped.Earlier.map((conv) => <ConversationRow key={conv.Id} conv={conv} />)}
                        </View>
                    </>
                ) : null}

                <FooterNav />
            </ScrollView>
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

/**
 * Single conversation list row — agent avatars, title, snippet, and metadata
 * (agent names, message count, live/pinned/unread badges). Tapping navigates to
 * `/chat/[id]` with the conversation's id.
 */
function ConversationRow({ conv }: { conv: ConversationSummary }) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    return (
        <Pressable
            onPress={() => router.push({ pathname: '/chat/[id]', params: { id: conv.Id } })}
            style={styles.row}
        >
            <View style={styles.avSlot}>
                <AgentAvatarStack agents={conv.Agents} size={30} borderColor={Colors.bg} />
            </View>
            <View style={styles.body}>
                <View style={styles.bodyTop}>
                    <Text numberOfLines={1} style={styles.rowTitle}>{conv.Title}</Text>
                    <Text style={styles.rowTime}>{conv.Timestamp}</Text>
                </View>
                <Text numberOfLines={1} style={styles.rowSnippet}>{conv.Snippet}</Text>
                <View style={styles.rowMeta}>
                    <Text style={styles.agentTag} numberOfLines={1}>
                        {conv.Agents.length > 0
                            ? `${conv.Agents.map(a => a.name).join(' · ')} · ${conv.MessageCount} messages`
                            : `${conv.MessageCount} messages`}
                    </Text>
                    {conv.Live ? (
                        <View style={styles.liveTag}>
                            <View style={styles.liveDot} />
                            <Text style={styles.liveText}>live</Text>
                        </View>
                    ) : null}
                    {conv.Pinned ? <Icons.Pin size={10} color="#c9a76b" /> : null}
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

/** Bottom-of-list navigation card: links to Apps, Data Explorer and Profile. */
function FooterNav() {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    return (
        <View style={styles.footer}>
            <Pressable style={styles.footerRow} onPress={() => router.push('/apps')}>
                <View style={[styles.footerIcon, { backgroundColor: Colors.positiveSoft }]}>
                    <Icons.Sliders size={18} color={Colors.positive} />
                </View>
                <View style={styles.footerBody}>
                    <Text style={styles.footerLabel}>Apps</Text>
                    <Text style={styles.footerSub}>Applications hosted in this app</Text>
                </View>
                <Icons.ChevronRight size={16} color={Colors.ink3} />
            </Pressable>
            <Pressable style={styles.footerRow} onPress={() => router.push('/explorer')}>
                <View style={[styles.footerIcon, { backgroundColor: Colors.brandSoft }]}>
                    <Icons.Database size={18} color={Colors.brand} />
                </View>
                <View style={styles.footerBody}>
                    <Text style={styles.footerLabel}>Data Explorer</Text>
                    <Text style={styles.footerSub}>Entities · Queries · Dashboards</Text>
                </View>
                <Icons.ChevronRight size={16} color={Colors.ink3} />
            </Pressable>
            <Pressable style={styles.footerRow} onPress={() => router.push('/profile')}>
                <View style={[styles.footerIcon, { backgroundColor: Colors.warn }]}>
                    <Text style={styles.profileInitial}>A</Text>
                </View>
                <View style={styles.footerBody}>
                    <Text style={styles.footerLabel}>Profile</Text>
                    <Text style={styles.footerSub}>Settings &amp; account</Text>
                </View>
                <Icons.ChevronRight size={16} color={Colors.ink3} />
            </Pressable>
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    navTop: {
        height: 56, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14,
        borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Colors.line2,
    },
    titleStack: { flex: 1, paddingLeft: 4 },
    title: { fontSize: 20, fontWeight: Type.bold, letterSpacing: -0.4, color: Colors.ink },
    scroll: { paddingBottom: Spacing.xxxl },

    actions: { flexDirection: 'row', gap: Spacing.sm, paddingHorizontal: Spacing.lg, paddingTop: Spacing.md },
    newButton: { flex: 1, height: 44, backgroundColor: Colors.ink, borderRadius: Radius.lg, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
    newButtonText: { color: Colors.inverse, fontSize: 14, fontWeight: Type.semibold },

    errorBox: { marginTop: 12, marginHorizontal: 16, padding: 12, backgroundColor: Colors.dangerSoft, borderRadius: Radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: Colors.line2 },
    errorText: { fontSize: 13, color: Colors.danger, lineHeight: 19 },
    errorRetry: { color: Colors.danger, fontSize: 13, fontWeight: Type.semibold, marginTop: 6 },

    loadingBlock: { paddingVertical: 24, alignItems: 'center', gap: 8 },
    loadingText: { fontSize: 13, color: Colors.ink3 },

    emptyBlock: { paddingVertical: 48, paddingHorizontal: 32, alignItems: 'center', gap: 14 },
    emptyIcon: { width: 64, height: 64, borderRadius: 18, backgroundColor: Colors.brandSoft, alignItems: 'center', justifyContent: 'center' },
    emptyTitle: { fontSize: 18, fontWeight: Type.semibold, color: Colors.ink, letterSpacing: -0.2 },
    emptyBody: { fontSize: 14, color: Colors.ink2, textAlign: 'center', lineHeight: 21 },

    section: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: Spacing.xl, paddingTop: 18, paddingBottom: 8 },
    sectionLabel: { fontSize: 11, fontWeight: Type.bold, letterSpacing: 1.4, color: Colors.ink3 },

    list: { paddingHorizontal: 10 },
    row: { flexDirection: 'row', gap: 12, paddingVertical: 13, paddingHorizontal: 12, borderRadius: Radius.lg },
    avSlot: { width: 44, height: 44, justifyContent: 'center', alignItems: 'flex-start' },
    body: { flex: 1, minWidth: 0 },
    bodyTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    rowTitle: { fontSize: 14.5, fontWeight: Type.semibold, letterSpacing: -0.15, color: Colors.ink, flex: 1 },
    rowTime: { fontSize: 11.5, fontWeight: Type.medium, color: Colors.ink3 },
    rowSnippet: { fontSize: 12.5, color: Colors.ink3, marginTop: 3 },
    rowMeta: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
    agentTag: { flex: 1, fontSize: 11, color: Colors.ink3, fontWeight: Type.medium },
    liveTag: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: Colors.positive },
    liveText: { fontSize: 11, fontWeight: Type.semibold, color: Colors.brand },
    badge: { backgroundColor: Colors.brand, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999 },
    badgeText: { fontSize: 10.5, fontWeight: Type.bold, color: Colors.inverse },

    footer: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Colors.line2, marginTop: 8, paddingHorizontal: 10, paddingTop: 12, paddingBottom: 18 },
    footerRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 12, borderRadius: Radius.lg },
    footerIcon: { width: 38, height: 38, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center' },
    footerBody: { flex: 1 },
    footerLabel: { fontSize: 14.5, fontWeight: Type.semibold, color: Colors.ink },
    footerSub: { fontSize: 11.5, color: Colors.ink3, marginTop: 1 },
    profileInitial: { color: Colors.inverse, fontWeight: '700', fontSize: 13 },
});
