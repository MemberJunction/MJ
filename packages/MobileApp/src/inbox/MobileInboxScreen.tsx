import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { UUIDsEqual } from '@memberjunction/global';
import { Icons } from '@/components/Icon';
import {
    MobileInboxStore,
    UseMobileInboxStore,
    type InboxTriageCommitHandler,
} from '@/inbox/inbox-store';
import {
    ApplyInboxTriageAction,
    CommitPendingInboxUndo,
    ComputeInboxFilterCounts,
    CreateInitialInboxState,
    FilterInboxThreads,
    GetUndoRemainingSeconds,
    INBOX_CHANNEL_LABELS,
    RollbackInboxTriageAction,
    SetInboxFilter,
    ShouldRenderInboxAiChrome,
    UndoInboxAction,
    type InboxChannel,
    type InboxFilter,
    type InboxThreadItem,
    type InboxTriageState,
} from '@/inbox/inbox-triage-state';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';

/** Props for {@link MobileInboxScreen}. */
export interface MobileInboxScreenProps {
    /** Optional deep-linked thread key (e.g. from `inbox/:threadKey`). */
    readonly InitialThreadKey?: string | null;
    /** Optional injected threads for testing. Production reads live data from {@link MobileInboxStore}. */
    readonly InitialThreads?: readonly InboxThreadItem[];
    /** Optional triage commit handler used alongside injected `InitialThreads`. */
    readonly OnCommitTriage?: InboxTriageCommitHandler;
    /** Zero-Agent-Coupling opt-in flag (`false` by default -> 0px AI chrome). */
    readonly AiExtensionEnabled?: boolean;
    /** Optional navigation handler override (defaults to Expo Router). */
    readonly OnOpenEntityRecord?: (entityName: string, recordId: string) => void;
    /** Whether to render a compact top header (true on standalone route, false inside hosted AppShell). */
    readonly ShowHeader?: boolean;
}

const FILTER_CHIPS: ReadonlyArray<{ readonly Key: InboxFilter; readonly Label: string }> = [
    { Key: 'all', Label: 'All' },
    { Key: 'unread', Label: 'Unread' },
    { Key: 'shared', Label: 'Shared' },
    { Key: 'external', Label: 'External' },
];

const UNDO_TICK_INTERVAL_MS = 1000; // 1-second UI countdown tick for the 10-second Undo banner

function channelAccent(channel: InboxChannel, Colors: MobileColorPalette): string {
    switch (channel) {
        case 'email':
            return Colors.brand;
        case 'slack':
            return Colors.agentResearch;
        case 'teams':
            return Colors.agentForecaster;
        case 'sms':
            return Colors.agentAnalyst;
        case 'in-app':
        default:
            return Colors.ink2;
    }
}

/**
 * Mobile Unified Inbox triage surface backed by `MJInboxMobilePlugin` and
 * {@link MobileInboxStore} (`'MJ: User Notifications'`).
 *
 * Features filter chips (`All`, `Unread`, `Shared`, `External`), multi-channel badge pills,
 * linked entity pills, 1-tap Archive / Snooze with a 10-second Undo banner that commits to MJ
 * on expiry (and rolls back on failure), honest empty/unavailable states, and strict
 * Zero-Agent-Coupling (0px AI chrome when no optional agent extension is enabled).
 */
export function MobileInboxScreen({
    InitialThreadKey = null,
    InitialThreads,
    OnCommitTriage,
    AiExtensionEnabled = false,
    OnOpenEntityRecord,
    ShowHeader = true,
}: MobileInboxScreenProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const storeSnapshot = UseMobileInboxStore();
    const isFixtureMode = InitialThreads !== undefined;

    const [fixtureState, setFixtureState] = useState<InboxTriageState>(() =>
        CreateInitialInboxState({
            Threads: InitialThreads,
            AiExtensionEnabled,
            SelectedThreadKey: InitialThreadKey,
        }),
    );
    const [nowMs, setNowMs] = useState<number>(() => Date.now());

    // Keep deep-linked selection synchronized and refresh/resolve absent warm deep-linked threads.
    useEffect(() => {
        if (!isFixtureMode && InitialThreadKey) {
            void MobileInboxStore.Instance.EnsureThreadVisible(InitialThreadKey);
        }
    }, [isFixtureMode, InitialThreadKey]);

    const state: InboxTriageState = isFixtureMode
        ? fixtureState
        : {
              ...storeSnapshot.State,
              AiExtensionEnabled: AiExtensionEnabled || storeSnapshot.State.AiExtensionEnabled,
              SelectedThreadKey: InitialThreadKey ?? storeSnapshot.State.SelectedThreadKey,
          };

    const commitFixturePending = useCallback(
        (pending: NonNullable<InboxTriageState['PendingUndo']>) => {
            setFixtureState((prev) => CommitPendingInboxUndo(prev));
            if (OnCommitTriage) {
                void OnCommitTriage(pending.Thread.ThreadKey, pending.Kind).catch((err) => {
                    const msg = err instanceof Error && err.message.trim()
                        ? err.message.trim()
                        : 'Could not save inbox triage change.';
                    setFixtureState((prev) => RollbackInboxTriageAction(prev, pending, msg));
                });
            }
        },
        [OnCommitTriage],
    );

    // UI countdown ticker for the 10s Undo banner (and fixture-mode commit timer).
    useEffect(() => {
        if (!state.PendingUndo) {
            return undefined;
        }
        setNowMs(Date.now());
        const tickTimer = setInterval(() => {
            setNowMs(Date.now());
        }, UNDO_TICK_INTERVAL_MS);

        if (!isFixtureMode) {
            return () => {
                clearInterval(tickTimer);
            };
        }

        const pending = state.PendingUndo;
        const remainingMs = Math.max(0, pending.ExpiresAtMs - Date.now());
        const commitTimer = setTimeout(() => {
            commitFixturePending(pending);
        }, remainingMs);

        return () => {
            clearTimeout(commitTimer);
            clearInterval(tickTimer);
        };
    }, [state.PendingUndo, isFixtureMode, commitFixturePending]);

    const filterCounts = useMemo(() => ComputeInboxFilterCounts(state.Threads), [state.Threads]);
    const visibleThreads = useMemo(
        () => FilterInboxThreads(state.Threads, state.ActiveFilter),
        [state.Threads, state.ActiveFilter],
    );
    const undoSeconds = GetUndoRemainingSeconds(state.PendingUndo, nowMs);
    const showAiChrome = ShouldRenderInboxAiChrome(state);

    const handleSelectFilter = useCallback(
        (filter: InboxFilter) => {
            if (isFixtureMode) {
                setFixtureState((prev) => SetInboxFilter(prev, filter));
            } else {
                MobileInboxStore.Instance.SetFilter(filter);
            }
        },
        [isFixtureMode],
    );

    const handleArchive = useCallback(
        (threadKey: string) => {
            if (isFixtureMode) {
                setFixtureState((prev) => ApplyInboxTriageAction(prev, threadKey, 'archive', Date.now()));
            } else {
                MobileInboxStore.Instance.ApplyTriage(threadKey, 'archive', Date.now());
            }
        },
        [isFixtureMode],
    );

    const handleSnooze = useCallback(
        (threadKey: string) => {
            if (isFixtureMode) {
                setFixtureState((prev) => ApplyInboxTriageAction(prev, threadKey, 'snooze', Date.now()));
            } else {
                MobileInboxStore.Instance.ApplyTriage(threadKey, 'snooze', Date.now());
            }
        },
        [isFixtureMode],
    );

    const handleUndo = useCallback(() => {
        const now = Date.now();
        if (isFixtureMode) {
            const pending = fixtureState.PendingUndo;
            if (pending && now > pending.ExpiresAtMs) {
                commitFixturePending(pending);
                return;
            }
            setFixtureState((prev) => UndoInboxAction(prev, now));
        } else {
            MobileInboxStore.Instance.UndoPending(now);
        }
    }, [isFixtureMode, fixtureState.PendingUndo, commitFixturePending]);

    const handleRefresh = useCallback(() => {
        if (!isFixtureMode) {
            void MobileInboxStore.Instance.Refresh();
        }
    }, [isFixtureMode]);

    const handleOpenEntity = useCallback(
        (entityName: string, recordId: string) => {
            if (OnOpenEntityRecord) {
                OnOpenEntityRecord(entityName, recordId);
                return;
            }
            router.push({
                pathname: '/explorer/record/[id]',
                params: { id: recordId, entity: entityName },
            });
        },
        [OnOpenEntityRecord],
    );

    const handleDismissMissingNotice = useCallback(() => {
        if (!isFixtureMode) {
            MobileInboxStore.Instance.DismissMissingThreadNotice();
        }
    }, [isFixtureMode]);

    const isUnavailable = !isFixtureMode && storeSnapshot.Loaded && !storeSnapshot.Available;
    const errorBannerText = state.LastError ?? (!isFixtureMode ? storeSnapshot.Error : null);
    const missingThreadNotice =
        !isFixtureMode &&
        storeSnapshot.MissingThreadNotice &&
        InitialThreadKey &&
        UUIDsEqual(storeSnapshot.MissingThreadNotice.ThreadKey, InitialThreadKey)
            ? storeSnapshot.MissingThreadNotice
            : null;

    return (
        <View style={styles.container} testID="mobile-inbox-screen">
            {ShowHeader ? (
                <View style={styles.header}>
                    <View>
                        <Text style={styles.title}>Inbox</Text>
                        <Text style={styles.subtitle}>
                            {isUnavailable
                                ? 'Inbox data source unavailable'
                                : filterCounts.unread > 0
                                  ? `${filterCounts.unread} unread across channels`
                                  : 'All caught up'}
                        </Text>
                    </View>
                </View>
            ) : null}

            <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.filterRail}
                contentContainerStyle={styles.filterContent}
            >
                {FILTER_CHIPS.map((chip) => {
                    const active = state.ActiveFilter === chip.Key;
                    const count = filterCounts[chip.Key];
                    return (
                        <Pressable
                            key={chip.Key}
                            testID={`inbox-filter-${chip.Key}`}
                            accessibilityRole="tab"
                            accessibilityState={{ selected: active }}
                            onPress={() => handleSelectFilter(chip.Key)}
                            style={[styles.filterChip, active && styles.filterChipActive]}
                        >
                            <Text style={[styles.filterLabel, active && styles.filterLabelActive]}>
                                {chip.Label}
                            </Text>
                            <Text style={[styles.filterCount, active && styles.filterCountActive]}>
                                {count}
                            </Text>
                        </Pressable>
                    );
                })}
            </ScrollView>

            {/* Zero-Agent-Coupling rule: 0px AI chrome rendered unless optional AI extension is enabled. */}
            {showAiChrome ? (
                <View style={styles.aiSlot} testID="inbox-ai-extension-slot">
                    <Icons.Sparkle size={14} color={Colors.brand} />
                    <Text style={styles.aiSlotText}>Inbox Assistant active</Text>
                </View>
            ) : null}

            {errorBannerText ? (
                <View style={styles.errorBanner} testID="inbox-error-banner">
                    <Text style={styles.errorBannerText}>{errorBannerText}</Text>
                </View>
            ) : null}

            {missingThreadNotice ? (
                <View style={styles.missingNoticeBanner} testID="inbox-missing-thread-banner">
                    <Text style={styles.missingNoticeText}>{missingThreadNotice.Message}</Text>
                    <Pressable
                        testID="inbox-missing-thread-dismiss"
                        accessibilityRole="button"
                        onPress={handleDismissMissingNotice}
                        style={styles.missingNoticeDismiss}
                    >
                        <Text style={styles.missingNoticeDismissText}>Dismiss</Text>
                    </Pressable>
                </View>
            ) : null}

            <ScrollView
                contentContainerStyle={styles.list}
                showsVerticalScrollIndicator={false}
                refreshControl={
                    !isFixtureMode ? (
                        <RefreshControl
                            refreshing={storeSnapshot.Loading}
                            onRefresh={handleRefresh}
                            tintColor={Colors.brand}
                        />
                    ) : undefined
                }
            >
                {isUnavailable ? (
                    <View style={styles.empty} testID="inbox-unavailable-state">
                        <Icons.Inbox size={26} color={Colors.ink3} />
                        <Text style={styles.emptyTitle}>Inbox unavailable</Text>
                        <Text style={styles.emptySub}>
                            Connect to a workspace with notifications enabled to view and triage inbox items.
                        </Text>
                    </View>
                ) : visibleThreads.length === 0 ? (
                    <View style={styles.empty} testID="inbox-empty-state">
                        <Icons.Inbox size={26} color={Colors.ink3} />
                        <Text style={styles.emptyTitle}>
                            {!isFixtureMode && storeSnapshot.Loading ? 'Loading inbox…' : 'Nothing to triage'}
                        </Text>
                        <Text style={styles.emptySub}>
                            {state.Threads.length === 0
                                ? 'You have no pending inbox items right now.'
                                : `No threads match the ${state.ActiveFilter} filter right now.`}
                        </Text>
                    </View>
                ) : (
                    visibleThreads.map((thread) => {
                        const isSelected = Boolean(
                            state.SelectedThreadKey &&
                                UUIDsEqual(state.SelectedThreadKey, thread.ThreadKey),
                        );
                        const badgeColor = channelAccent(thread.Channel, Colors);
                        return (
                            <View
                                key={thread.ThreadKey}
                                testID={`inbox-thread-${thread.ThreadKey}`}
                                style={[styles.threadCard, isSelected && styles.threadCardSelected]}
                            >
                                <View style={styles.threadTop}>
                                    <View style={styles.senderRow}>
                                        {thread.IsUnread ? <View style={styles.unreadDot} /> : null}
                                        <Text style={styles.senderName} numberOfLines={1}>
                                            {thread.SenderName}
                                        </Text>
                                    </View>
                                    <Text style={styles.timeText}>{thread.ReceivedLabel}</Text>
                                </View>

                                <Text style={styles.subject} numberOfLines={1}>
                                    {thread.Subject}
                                </Text>
                                <Text style={styles.preview} numberOfLines={2}>
                                    {thread.Preview}
                                </Text>

                                <View style={styles.pillRow}>
                                    <View style={[styles.channelPill, { borderColor: badgeColor }]}>
                                        <Text style={[styles.channelPillText, { color: badgeColor }]}>
                                            {INBOX_CHANNEL_LABELS[thread.Channel]}
                                        </Text>
                                    </View>
                                    {thread.IsShared ? (
                                        <View style={styles.metaPill}>
                                            <Text style={styles.metaPillText}>Shared</Text>
                                        </View>
                                    ) : null}
                                    {thread.IsExternal ? (
                                        <View style={styles.metaPill}>
                                            <Text style={styles.metaPillText}>External</Text>
                                        </View>
                                    ) : null}
                                    {thread.LinkedEntities.map((linked) => (
                                        <Pressable
                                            key={`${linked.EntityName}:${linked.RecordID}`}
                                            accessibilityRole="button"
                                            onPress={() => handleOpenEntity(linked.EntityName, linked.RecordID)}
                                            style={styles.entityPill}
                                        >
                                            <Icons.Database size={11} color={Colors.brand} />
                                            <Text style={styles.entityPillText} numberOfLines={1}>
                                                {linked.Label}
                                            </Text>
                                        </Pressable>
                                    ))}
                                </View>

                                <View style={styles.triageBar}>
                                    <Pressable
                                        testID={`inbox-archive-${thread.ThreadKey}`}
                                        accessibilityRole="button"
                                        accessibilityLabel={`Archive ${thread.Subject}`}
                                        onPress={() => handleArchive(thread.ThreadKey)}
                                        style={styles.triageBtn}
                                    >
                                        <Icons.Archive size={14} color={Colors.ink2} />
                                        <Text style={styles.triageBtnText}>Archive</Text>
                                    </Pressable>
                                    <Pressable
                                        testID={`inbox-snooze-${thread.ThreadKey}`}
                                        accessibilityRole="button"
                                        accessibilityLabel={`Snooze ${thread.Subject}`}
                                        onPress={() => handleSnooze(thread.ThreadKey)}
                                        style={styles.triageBtn}
                                    >
                                        <Icons.Clock size={14} color={Colors.ink2} />
                                        <Text style={styles.triageBtnText}>Snooze</Text>
                                    </Pressable>
                                </View>
                            </View>
                        );
                    })
                )}
            </ScrollView>

            {state.PendingUndo ? (
                <View style={styles.undoBanner} testID="inbox-undo-banner">
                    <Text style={styles.undoCopy} numberOfLines={1}>
                        {state.PendingUndo.Kind === 'archive' ? 'Archived' : 'Snoozed'} ·{' '}
                        {state.PendingUndo.Thread.Subject} ({undoSeconds}s)
                    </Text>
                    <Pressable
                        testID="inbox-undo-button"
                        accessibilityRole="button"
                        onPress={handleUndo}
                        style={styles.undoBtn}
                    >
                        <Text style={styles.undoBtnText}>Undo</Text>
                    </Pressable>
                </View>
            ) : null}
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        container: { flex: 1, backgroundColor: Colors.bg },
        header: {
            paddingHorizontal: Spacing.lg,
            paddingTop: Spacing.md,
            paddingBottom: Spacing.xs,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
        },
        title: { fontSize: 28, fontWeight: Type.bold, color: Colors.ink, letterSpacing: -0.5 },
        subtitle: { fontSize: 13, color: Colors.ink3, marginTop: 2 },
        filterRail: { flexGrow: 0, flexShrink: 0, marginTop: Spacing.sm },
        filterContent: { paddingHorizontal: Spacing.lg, paddingBottom: Spacing.sm, gap: Spacing.xs },
        filterChip: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        filterChipActive: { backgroundColor: Colors.ink, borderColor: Colors.ink },
        filterLabel: { fontSize: 13, fontWeight: Type.semibold, color: Colors.ink2 },
        filterLabelActive: { color: Colors.inverse },
        filterCount: { fontSize: 11.5, fontWeight: Type.semibold, color: Colors.ink3 },
        filterCountActive: { color: Colors.inverse },
        aiSlot: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            marginHorizontal: Spacing.lg,
            marginBottom: Spacing.xs,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: Radius.md,
            backgroundColor: Colors.brandSoft,
        },
        aiSlotText: { fontSize: 12.5, fontWeight: Type.semibold, color: Colors.brand },
        errorBanner: {
            marginHorizontal: Spacing.lg,
            marginBottom: Spacing.xs,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: Radius.md,
            backgroundColor: Colors.dangerSoft,
        },
        errorBannerText: { fontSize: 12.5, color: Colors.danger, fontWeight: Type.medium },
        missingNoticeBanner: {
            marginHorizontal: Spacing.lg,
            marginBottom: Spacing.xs,
            paddingHorizontal: 12,
            paddingVertical: 9,
            borderRadius: Radius.md,
            backgroundColor: Colors.warnSoft,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
        },
        missingNoticeText: { flex: 1, fontSize: 12.5, color: Colors.ink2, fontWeight: Type.medium },
        missingNoticeDismiss: {
            paddingHorizontal: 8,
            paddingVertical: 4,
            borderRadius: Radius.sm,
            backgroundColor: Colors.surface,
        },
        missingNoticeDismissText: { fontSize: 11.5, fontWeight: Type.semibold, color: Colors.ink2 },
        list: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.xs, paddingBottom: 96, gap: Spacing.sm },
        threadCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 14,
            gap: 6,
            ...Shadow.card,
        },
        threadCardSelected: { borderColor: Colors.brand, borderWidth: 1.5 },
        threadTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
        senderRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 },
        unreadDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: Colors.brand },
        senderName: { fontSize: 13, fontWeight: Type.semibold, color: Colors.ink2, flex: 1 },
        timeText: { fontSize: 11.5, color: Colors.ink3 },
        subject: { fontSize: 15, fontWeight: Type.bold, color: Colors.ink, letterSpacing: -0.2 },
        preview: { fontSize: 13, color: Colors.ink3, lineHeight: 18 },
        pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 },
        channelPill: {
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderRadius: Radius.pill,
            borderWidth: 1,
            backgroundColor: Colors.surface2,
        },
        channelPillText: { fontSize: 11, fontWeight: Type.bold },
        metaPill: {
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
        },
        metaPillText: { fontSize: 11, fontWeight: Type.medium, color: Colors.ink3 },
        entityPill: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brandSoft,
            maxWidth: 210,
        },
        entityPillText: { fontSize: 11, fontWeight: Type.semibold, color: Colors.brand },
        triageBar: {
            flexDirection: 'row',
            gap: 8,
            marginTop: 6,
            paddingTop: 8,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: Colors.line2,
        },
        triageBtn: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            paddingHorizontal: 11,
            paddingVertical: 6,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface2,
        },
        triageBtnText: { fontSize: 12.5, fontWeight: Type.semibold, color: Colors.ink2 },
        empty: { alignItems: 'center', paddingTop: 56, gap: 6, paddingHorizontal: Spacing.lg },
        emptyTitle: { fontSize: 16, fontWeight: Type.semibold, color: Colors.ink },
        emptySub: { fontSize: 13, color: Colors.ink3, textAlign: 'center' },
        undoBanner: {
            position: 'absolute',
            left: Spacing.lg,
            right: Spacing.lg,
            bottom: Spacing.lg,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            paddingHorizontal: 14,
            paddingVertical: 12,
            borderRadius: Radius.lg,
            backgroundColor: Colors.ink,
            ...Shadow.cardLarge,
        },
        undoCopy: { flex: 1, fontSize: 13, fontWeight: Type.medium, color: Colors.inverse },
        undoBtn: {
            paddingHorizontal: 12,
            paddingVertical: 6,
            borderRadius: Radius.md,
            backgroundColor: Colors.brand,
        },
        undoBtnText: { fontSize: 12.5, fontWeight: Type.bold, color: Colors.inverse },
    });
