import { useCallback, useEffect, useMemo, useState } from 'react';
import { Metadata } from '@memberjunction/core';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Redirect, router, type Href } from 'expo-router';
import { Icons } from '@/components/Icon';
import { DesktopHandoffBanner } from '@/components/home/DesktopHandoffBanner';
import { HomeKpiPulseStrip } from '@/components/home/HomeKpiPulseStrip';
import { CountPendingApprovals } from '@/components/home/approvals-state';
import { MobileApprovalsStore, UseMobileApprovalsStore } from '@/components/home/approvals-store';
import { BuildHomeKpiPulseItems } from '@/components/home/kpi-pulse-model';
import { AdaptConversationToSummary } from '@/data/adapt';
import { useConversations } from '@/hooks/useConversations';
import { useAgents } from '@/hooks/useAgents';
import { MobileModulePluginRegistry } from '@/host/BaseMobileModulePlugin';
import { MJ_APPROVALS_MODULE_KEY } from '@/host/plugins/MJApprovalsMobilePlugin';
import { MJ_INBOX_MODULE_KEY } from '@/host/plugins/MJInboxMobilePlugin';
import { useMJ } from '@/providers/mj-provider';
import {
    LoadMobileSupportedApplications,
    type MobileApplication,
} from '@/host/applications';
import { MobileInboxStore, UseMobileInboxUnreadCount } from '@/inbox/inbox-store';
import { Greeting } from '@/navigation/greeting';
import {
    ComputeHorizontalSafePadding,
    LANDSCAPE_MAX_CONTENT_WIDTH_PX,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import { ResolveInitialTabRoute, ResolveShellTabPlan } from '@/navigation/tab-resolver';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

/**
 * @fileoverview Home — where the app opens.
 *
 * ## Why this screen exists
 *
 * The app used to launch straight into the conversation list, and navigation lived in a single
 * hamburger inside a chat thread. So the landing screen could not reach Apps, Data or Profile at
 * all: you had to open a conversation to find the way out of conversations. Nothing on screen told
 * a new user the app had anything beyond a list of chats.
 *
 * Home answers "what is this and what can I do here" in one view: who you are, the two things you
 * are most likely to want (start typing, start talking), what you were last doing, who you can talk
 * to, and where everything else lives. The tab bar underneath keeps all of it one tap away from
 * anywhere.
 *
 * ## What it deliberately is not
 *
 * Not a dashboard. Nothing here aggregates, charts or computes — every row is a door to something
 * that already exists, and everything it shows comes from data the app already loads for other
 * screens. A home screen that needs its own queries is a home screen that is slow to open.
 */

export default function HomeScreen() {
    const { stampedBrand } = useMJ();
    const initialRedirect = useMemo(() => {
        const enabledModules = stampedBrand.Capabilities.EnabledModules ?? null;
        const contributedTabs = MobileModulePluginRegistry.Instance.GetContributedTabs(enabledModules);
        const tabPlan = ResolveShellTabPlan({
            BrandTabs: stampedBrand.Capabilities.Tabs,
            EnabledModules: enabledModules,
            ContributedTabs: contributedTabs,
        });
        if (!tabPlan.VisibleBuiltInTabs.has('home')) {
            const firstRoute = ResolveInitialTabRoute(tabPlan);
            if (firstRoute !== '/') {
                return firstRoute;
            }
        }
        return null;
    }, [stampedBrand.Capabilities.Tabs, stampedBrand.Capabilities.EnabledModules]);

    if (initialRedirect) {
        return <Redirect href={initialRedirect as Href} />;
    }

    return <HomeScreenContent />;
}

function HomeScreenContent() {
    const { Colors, BrandDisplayName } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const scrollHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 16);
    const {
        status,
        activeServerUrl,
        hasSwitchedServer,
        workspaceExplorerUrl,
        stampedBrand,
    } = useMJ();
    // Same read the profile screen does — the provider exposes connection state, not identity.
    const user = useMemo(
        () => (status === 'ready' ? new Metadata().CurrentUser ?? null : null),  // global-provider-ok: single-provider mobile client
        [status],
    );
    const { Conversations: conversations, Loading: loading, Refresh: refresh } = useConversations();
    const { agents } = useAgents();
    const [apps, setApps] = useState<MobileApplication[]>([]);
    const inboxUnreadCount = UseMobileInboxUnreadCount();
    const approvalsSnapshot = UseMobileApprovalsStore();

    const loadApps = useCallback(async () => {
        if (status !== 'ready') return;
        try {
            setApps(await LoadMobileSupportedApplications());
        } catch {
            // Apps are one section of a page, not the page. A failure here leaves the section out
            // rather than taking Home down with it.
        }
    }, [status]);
    useEffect(() => { void loadApps(); }, [loadApps]);

    const enabledModules = stampedBrand.Capabilities.EnabledModules ?? null;
    const enabledPluginKeySet = useMemo(() => {
        const plugins = MobileModulePluginRegistry.Instance.ResolveEnabledPlugins(enabledModules);
        return new Set(plugins.map((p) => p.ModuleKey.toLowerCase()));
    }, [enabledModules]);
    const isInboxEnabled = enabledPluginKeySet.has(MJ_INBOX_MODULE_KEY.toLowerCase());
    const isApprovalsEnabled = enabledPluginKeySet.has(MJ_APPROVALS_MODULE_KEY.toLowerCase());

    const contributedHomeCards = useMemo(
        () => MobileModulePluginRegistry.Instance.GetContributedHomeCards(enabledModules),
        [enabledModules],
    );

    const kpiItems = useMemo(
        () =>
            BuildHomeKpiPulseItems({
                UnreadInboxCount: inboxUnreadCount,
                PendingApprovalsCount: CountPendingApprovals(approvalsSnapshot.Items),
                ActiveConversationsCount: (conversations ?? []).filter((c) => c.messageCount > 0).length,
                AvailableAppsCount: apps.length,
                IncludeInbox: isInboxEnabled,
                IncludeApprovals: isApprovalsEnabled,
            }),
        [
            inboxUnreadCount,
            approvalsSnapshot.Items,
            conversations,
            apps.length,
            isInboxEnabled,
            isApprovalsEnabled,
        ],
    );

    const handleNavigateRoute = useCallback((route: string) => {
        router.push(route as Href);
    }, []);

    // The three most recent threads, through the same adapter the Chats tab uses — so a title with
    // a mention in it reads the same on both screens rather than showing the raw wire format here.
    // "Continue" is the job, not "browse"; the Chats tab is one tap away and does browsing properly.
    const recent = useMemo(
        () =>
            (conversations ?? [])
                // "Continue" has to have something to continue. A voice session that opened and
                // produced no transcript still creates its conversation, and this workspace has
                // dozens of those — they belong in the full list, not at the top of Home.
                .filter((c) => c.messageCount > 0)
                .slice(0, 3)
                .map((item) => AdaptConversationToSummary(item, Colors)),
        [conversations, Colors],
    );
    const topAgents = useMemo(() => (agents ?? []).slice(0, 6), [agents]);

    return (
        <SafeAreaView style={styles.safe} edges={['top']}>
            <ScrollView
                contentContainerStyle={[styles.scroll, scrollHorizPad]}
                showsVerticalScrollIndicator={false}
                refreshControl={
                    <RefreshControl
                        refreshing={loading && status === 'ready'}
                        onRefresh={() => {
                            void refresh();
                            void loadApps();
                            if (isInboxEnabled) void MobileInboxStore.Instance.Refresh();
                            if (isApprovalsEnabled) void MobileApprovalsStore.Instance.Refresh();
                        }}
                        tintColor={Colors.brand}
                    />
                }
            >
                <View style={viewport.IsLandscape ? styles.landscapeColumn : undefined}>
                <Text style={styles.greeting}>
                    {Greeting(user?.FirstName || user?.Name || null)}
                </Text>
                <Text style={styles.sub}>Ask an agent anything, or pick up where you left off.</Text>

                {/* The two primary actions, given the weight they deserve rather than buried in a
                    header. Typing and talking are the app's whole point. */}
                <View style={styles.actions}>
                    <Pressable
                        style={({ pressed }) => [styles.action, styles.actionPrimary, pressed && styles.pressed]}
                        accessibilityRole="button"
                        onPress={() => router.push('/new-conversation')}
                    >
                        <Icons.Plus size={19} color={Colors.inverse} strokeWidth={2.4} />
                        <Text style={styles.actionPrimaryText}>New conversation</Text>
                    </Pressable>
                    <Pressable
                        testID="home-talk-button"
                        style={({ pressed }) => [styles.action, styles.actionSecondary, pressed && styles.pressed]}
                        accessibilityRole="button"
                        accessibilityLabel="Start a voice conversation"
                        onPress={() => router.push('/voice-mode')}
                    >
                        <Icons.Mic size={19} color={Colors.brand} strokeWidth={2.2} />
                        <Text style={styles.actionSecondaryText}>Talk</Text>
                    </Pressable>
                </View>

                {/* Compact L0/L1 KPI Pulse Strip (2-4 high-signal cards, never a desktop dashboard). */}
                <HomeKpiPulseStrip Items={kpiItems} OnSelectRoute={handleNavigateRoute} />

                {/* Plugin-contributed Home cards (e.g. 1-Tap Pending Approvals, Summit Live Event). */}
                {contributedHomeCards.length > 0 ? (
                    <View style={styles.pluginCards}>
                        {contributedHomeCards.map((contribution) => {
                            const CardComponent = contribution.Component;
                            return (
                                <CardComponent
                                    key={contribution.CardID}
                                    BrandDisplayName={BrandDisplayName}
                                    ActiveServerUrl={activeServerUrl}
                                    OnNavigate={handleNavigateRoute}
                                />
                            );
                        })}
                    </View>
                ) : null}

                {/* Crisp Continue on Desktop Explorer handoff banner. */}
                <DesktopHandoffBanner
                    BrandDisplayName={BrandDisplayName}
                    BrandExplorerUrl={stampedBrand.ExplorerUrl}
                    WorkspaceExplorerUrl={workspaceExplorerUrl}
                    StampedDefaultServerUrl={stampedBrand.DefaultServerUrl}
                    ActiveServerUrl={activeServerUrl}
                    HasSwitchedServer={hasSwitchedServer}
                />

                {recent.length > 0 ? (
                    <Section
                        Title="Continue"
                        ActionLabel="All chats"
                        OnAction={() => router.push('/conversations')}
                    >
                        {recent.map((c, idx) => (
                            <Pressable
                                key={c.Id}
                                style={({ pressed }) => [
                                    styles.row,
                                    idx > 0 && styles.rowDivider,
                                    pressed && styles.rowPressed,
                                ]}
                                accessibilityRole="button"
                                accessibilityLabel={c.Title}
                                onPress={() => router.push({ pathname: '/chat/[id]', params: { id: c.Id } })}
                            >
                                <View style={[styles.rowAvatar, { backgroundColor: c.Agents[0]?.color ?? Colors.brand }]}>
                                    <Text style={styles.rowAvatarText}>{c.Agents[0]?.initial ?? 'A'}</Text>
                                </View>
                                <View style={styles.rowBody}>
                                    <Text style={styles.rowTitle} numberOfLines={1}>{c.Title}</Text>
                                    <Text style={styles.rowSnippet} numberOfLines={1}>{c.Snippet}</Text>
                                </View>
                                {c.Live ? <View style={styles.liveDot} /> : null}
                                <Text style={styles.rowTime}>{c.Timestamp}</Text>
                            </Pressable>
                        ))}
                    </Section>
                ) : null}

                {topAgents.length > 0 ? (
                    <Section Title="Your agents">
                        <ScrollView
                            horizontal
                            showsHorizontalScrollIndicator={false}
                            contentContainerStyle={styles.agentRail}
                        >
                            {topAgents.map((a) => (
                                <Pressable
                                    key={a.id}
                                    style={styles.agentChip}
                                    accessibilityRole="button"
                                    accessibilityLabel={`Start a conversation with ${a.name}`}
                                    onPress={() => router.push('/new-conversation')}
                                >
                                    <View style={[styles.agentAvatar, { backgroundColor: a.color }]}>
                                        <Text style={styles.agentAvatarText}>{a.initial}</Text>
                                    </View>
                                    <Text style={styles.agentName} numberOfLines={1}>{a.name}</Text>
                                </Pressable>
                            ))}
                        </ScrollView>
                    </Section>
                ) : null}

                <Section Title="Explore">
                    {isInboxEnabled ? (
                        <Tile
                            Icon="Inbox"
                            Tint={Colors.brand}
                            Title="Inbox"
                            Body="Multi-channel triage with 1-tap archive & snooze"
                            First
                            OnPress={() => router.push('/inbox')}
                        />
                    ) : null}
                    <Tile
                        Icon="FileText"
                        Tint={Colors.brand}
                        Title="Notetaker"
                        Body="Capture meeting notes, bookmarks & action items"
                        First={!isInboxEnabled}
                        OnPress={() => router.push('/notetaker')}
                    />
                    {/* Data Explorer is not a tab — four keeps the bar comfortable — so it gets a
                        first-class door here rather than being reachable only by deep link. */}
                    <Tile
                        Icon="Database"
                        Tint={Colors.agentForecaster}
                        Title="Data Explorer"
                        Body="Entities, queries and dashboards"
                        OnPress={() => router.push('/explorer')}
                    />
                    <Tile
                        Icon="Grid"
                        Tint={Colors.agentResearch}
                        Title="Apps"
                        Body={apps.length > 0 ? `${apps.length} available to you` : 'Applications hosted here'}
                        OnPress={() => router.push('/apps')}
                    />
                </Section>
                </View>
            </ScrollView>
        </SafeAreaView>
    );
}

/** A titled block with an optional right-hand action. */
function Section({
    Title,
    ActionLabel,
    OnAction,
    children,
}: {
    Title: string;
    ActionLabel?: string;
    OnAction?: () => void;
    children: React.ReactNode;
}) {
    const styles = UseThemedStyles(createStyles);
    return (
        <View style={styles.section}>
            <View style={styles.sectionHead}>
                <Text style={styles.sectionTitle}>{Title}</Text>
                {ActionLabel && OnAction ? (
                    <Pressable hitSlop={8} accessibilityRole="button" onPress={OnAction}>
                        <Text style={styles.sectionAction}>{ActionLabel}</Text>
                    </Pressable>
                ) : null}
            </View>
            <View style={styles.card}>{children}</View>
        </View>
    );
}

/** One destination row inside a card. */
function Tile({
    Icon,
    Tint,
    Title,
    Body,
    First,
    OnPress,
}: {
    Icon: keyof typeof Icons;
    Tint: string;
    Title: string;
    Body: string;
    First?: boolean;
    OnPress: () => void;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const Glyph = Icons[Icon];
    return (
        <Pressable
            style={({ pressed }) => [styles.row, !First && styles.rowDivider, pressed && styles.rowPressed]}
            accessibilityRole="button"
            accessibilityLabel={Title}
            onPress={OnPress}
        >
            <View style={[styles.tileIcon, { backgroundColor: Tint }]}>
                <Glyph size={17} color={Colors.inverse} strokeWidth={2.1} />
            </View>
            <View style={styles.rowBody}>
                <Text style={styles.rowTitle}>{Title}</Text>
                <Text style={styles.rowSnippet} numberOfLines={1}>{Body}</Text>
            </View>
            <Icons.ChevronRight size={18} color={Colors.ink3} strokeWidth={2} />
        </Pressable>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { paddingTop: 10, paddingBottom: 28 },
    landscapeColumn: { width: '100%', maxWidth: LANDSCAPE_MAX_CONTENT_WIDTH_PX, alignSelf: 'center' },

    greeting: { fontSize: 25, fontWeight: Type.bold, color: Colors.ink, letterSpacing: -0.5 },
    sub: { fontSize: 14, color: Colors.ink3, marginTop: 5, lineHeight: 20 },

    actions: { flexDirection: 'row', gap: 10, marginTop: 18 },
    action: {
        flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
        height: 48, borderRadius: Radius.lg,
    },
    actionPrimary: { flex: 1, backgroundColor: Colors.brand, ...Shadow.card },
    actionPrimaryText: { color: Colors.inverse, fontSize: 15, fontWeight: Type.semibold },
    actionSecondary: {
        paddingHorizontal: 20, backgroundColor: Colors.surface,
        borderWidth: StyleSheet.hairlineWidth, borderColor: Colors.line2,
    },
    actionSecondaryText: { color: Colors.brand, fontSize: 15, fontWeight: Type.semibold },

    section: { marginTop: 26 },
    pluginCards: { marginTop: 18, gap: 12 },
    sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 2, marginBottom: 9 },
    sectionTitle: { fontSize: 11.5, fontWeight: '700', letterSpacing: 1.3, color: Colors.ink3, textTransform: 'uppercase' },
    sectionAction: { fontSize: 13, fontWeight: Type.medium, color: Colors.brand },
    pressed: { opacity: 0.85 },
    card: {
        backgroundColor: Colors.surface,
        borderRadius: Radius.lg,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        overflow: 'hidden',
        ...Shadow.card,
    },

    row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 13 },
    rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Colors.line2 },
    rowPressed: { backgroundColor: Colors.surface2 },
    rowAvatar: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
    rowAvatarText: { color: Colors.inverse, fontSize: 13.5, fontWeight: '700' },
    rowBody: { flex: 1, gap: 2 },
    rowTitle: { fontSize: 14.5, fontWeight: Type.semibold, color: Colors.ink, letterSpacing: -0.1 },
    rowSnippet: { fontSize: 12.5, color: Colors.ink3 },
    rowTime: { fontSize: 11.5, color: Colors.ink3 },
    liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: Colors.positive },

    tileIcon: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },

    agentRail: { paddingHorizontal: 11, paddingVertical: 11, gap: 9 },
    agentChip: {
        flexDirection: 'row', alignItems: 'center', gap: 8,
        paddingLeft: 7, paddingRight: 14, paddingVertical: 7,
        borderRadius: 999, backgroundColor: Colors.surface2,
    },
    agentAvatar: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
    agentAvatarText: { color: Colors.inverse, fontSize: 11.5, fontWeight: '700' },
    agentName: { fontSize: 13.5, fontWeight: Type.medium, color: Colors.ink, maxWidth: 130 },
});
