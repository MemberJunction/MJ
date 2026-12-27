import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { UUIDsEqual } from '@memberjunction/global';
import { Icons } from '@/components/Icon';
import type {
    LoadInboxMessagesResult,
    SendInboxReplyParams,
    SendInboxReplyResult,
} from '@/data/services/unified-inbox';
import {
    MobileInboxStore,
    UseMobileInboxStore,
    type InboxTriageCommitHandler,
} from '@/inbox/inbox-store';
import {
    MobileInboxThreadDetail,
    ResolveInboxChannelAccent,
    ResolveInboxPriorityColors,
} from '@/inbox/MobileInboxThreadDetail';
import {
    ApplyInboxTriageAction,
    CommitPendingInboxUndo,
    ComputeInboxFilterCounts,
    CreateInitialInboxState,
    FilterInboxThreads,
    GetUndoRemainingSeconds,
    INBOX_CHANNEL_LABELS,
    MarkInboxThreadReadState,
    RollbackInboxTriageAction,
    SetInboxFilter,
    ShouldRenderInboxAiChrome,
    UndoInboxAction,
    type InboxDataSourceMode,
    type InboxFilter,
    type InboxMessageItem,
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
    /** Optional mark-read handler used alongside injected `InitialThreads`. */
    readonly OnMarkRead?: (threadKey: string, isRead: boolean) => Promise<void>;
    /** Optional message-loader override passed through to {@link MobileInboxThreadDetail}. */
    readonly OnLoadThreadMessages?: (threadId: string) => Promise<LoadInboxMessagesResult>;
    /** Optional reply sender override passed through to {@link MobileInboxThreadDetail}. */
    readonly OnSendReply?: (params: SendInboxReplyParams) => Promise<SendInboxReplyResult>;
    /** Optional injected per-thread messages for deterministic detail-view tests. */
    readonly InitialMessagesByThread?: Readonly<Record<string, readonly InboxMessageItem[]>>;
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

/**
 * Mobile Unified Inbox triage surface backed by `MJInboxMobilePlugin` and
 * {@link MobileInboxStore}.
 *
 * Automatically uses `'MJ: Inbox Threads'` when Unified Inbox is installed on the connected
 * tenant, offers an `Inbox | Notifications` segmented toggle when both Unified Inbox and
 * `'MJ: User Notifications'` exist, and falls back gracefully to `'MJ: User Notifications'`
 * on tenants without Unified Inbox. Tapping a thread opens {@link MobileInboxThreadDetail}.
 */
export function MobileInboxScreen({
    InitialThreadKey = null,
    InitialThreads,
    OnCommitTriage,
    OnMarkRead,
    OnLoadThreadMessages,
    OnSendReply,
    InitialMessagesByThread,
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
    const [openThreadKey, setOpenThreadKey] = useState<string | null>(null);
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
                    const msg =
                        err instanceof Error && err.message.trim()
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
    const activeOpenThread = useMemo(() => {
        if (!openThreadKey) return null;
        return state.Threads.find((t) => UUIDsEqual(t.ThreadKey, openThreadKey)) ?? null;
    }, [openThreadKey, state.Threads]);

    const undoSeconds = GetUndoRemainingSeconds(state.PendingUndo, nowMs);
    const showAiChrome = ShouldRenderInboxAiChrome(state);
    const showSourceToggle =
        !isFixtureMode && storeSnapshot.HasUnifiedInbox && storeSnapshot.HasNotifications;
    const activeSource: InboxDataSourceMode = isFixtureMode
        ? 'inbox'
        : storeSnapshot.ActiveSource;

    const handleSelectSource = useCallback(
        (source: InboxDataSourceMode) => {
            if (!isFixtureMode) {
                setOpenThreadKey(null);
                void MobileInboxStore.Instance.SetActiveSource(source);
            }
        },
        [isFixtureMode],
    );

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
            if (openThreadKey && UUIDsEqual(openThreadKey, threadKey)) {
                setOpenThreadKey(null);
            }
            if (isFixtureMode) {
                setFixtureState((prev) => ApplyInboxTriageAction(prev, threadKey, 'archive', Date.now()));
            } else {
                MobileInboxStore.Instance.ApplyTriage(threadKey, 'archive', Date.now());
            }
        },
        [isFixtureMode, openThreadKey],
    );

    const handleSnooze = useCallback(
        (threadKey: string) => {
            if (openThreadKey && UUIDsEqual(openThreadKey, threadKey)) {
                setOpenThreadKey(null);
            }
            if (isFixtureMode) {
                setFixtureState((prev) => ApplyInboxTriageAction(prev, threadKey, 'snooze', Date.now()));
            } else {
                MobileInboxStore.Instance.ApplyTriage(threadKey, 'snooze', Date.now());
            }
        },
        [isFixtureMode, openThreadKey],
    );

    const handleToggleRead = useCallback(
        (threadKey: string, nextIsRead: boolean) => {
            if (isFixtureMode) {
                setFixtureState((prev) => MarkInboxThreadReadState(prev, threadKey, nextIsRead));
                if (OnMarkRead) {
                    void OnMarkRead(threadKey, nextIsRead).catch(() => {
                        setFixtureState((prev) =>
                            MarkInboxThreadReadState(prev, threadKey, !nextIsRead),
                        );
                    });
                }
            } else {
                void MobileInboxStore.Instance.MarkThreadRead(threadKey, nextIsRead);
            }
        },
        [isFixtureMode, OnMarkRead],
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

    if (activeOpenThread) {
        return (
            <MobileInboxThreadDetail
                Thread={activeOpenThread}
                OnBack={() => setOpenThreadKey(null)}
                OnToggleRead={handleToggleRead}
                OnArchive={handleArchive}
                OnOpenEntityRecord={handleOpenEntity}
                InitialMessages={InitialMessagesByThread?.[activeOpenThread.ThreadKey]}
                OnLoadMessages={OnLoadThreadMessages}
                OnSendReply={OnSendReply}
            />
        );
    }

    const isUnavailable = !isFixtureMode && storeSnapshot.Loaded && !storeSnapshot.Available;
    const errorBannerText = state.LastError ?? (!isFixtureMode ? storeSnapshot.Error : null);
    const missingThreadNotice =
        !isFixtureMode &&
        storeSnapshot.MissingThreadNotice &&
        InitialThreadKey &&
        UUIDsEqual(storeSnapshot.MissingThreadNotice.ThreadKey, InitialThreadKey)
            ? storeSnapshot.MissingThreadNotice
            : null;
    const headerTitle = activeSource === 'notifications' && showSourceToggle ? 'Notifications' : 'Inbox';
    const subtitleCopy = isUnavailable
        ? 'Inbox data source unavailable'
        : filterCounts.unread > 0
          ? activeSource === 'inbox'
              ? `${filterCounts.unread} unread across channels`
              : `${filterCounts.unread} unread notifications`
          : 'All caught up';

    return (
        <View style={styles.container} testID="mobile-inbox-screen">
            {ShowHeader ? (
                <View style={styles.header}>
                    <View>
                        <Text style={styles.title}>{headerTitle}</Text>
                        <Text style={styles.subtitle}>{subtitleCopy}</Text>
                    </View>
                </View>
            ) : null}

            {showSourceToggle ? (
                <View style={styles.segmentedWrap} testID="inbox-source-toggle">
                    <Pressable
                        testID="inbox-source-inbox"
                        accessibilityRole="tab"
                        accessibilityState={{ selected: activeSource === 'inbox' }}
                        onPress={() => handleSelectSource('inbox')}
                        style={[
                            styles.segmentedBtn,
                            activeSource === 'inbox' && styles.segmentedBtnActive,
                        ]}
                    >
                        <Text
                            style={[
                                styles.segmentedLabel,
                                activeSource === 'inbox' && styles.segmentedLabelActive,
                            ]}
                        >
                            Inbox
                        </Text>
                        {storeSnapshot.UnifiedInboxUnreadCount > 0 ? (
                            <View
                                style={[
                                    styles.segmentedBadge,
                                    activeSource === 'inbox' && styles.segmentedBadgeActive,
                                ]}
                            >
                                <Text
                                    style={[
                                        styles.segmentedBadgeText,
                                        activeSource === 'inbox' && styles.segmentedBadgeTextActive,
                                    ]}
                                >
                                    {storeSnapshot.UnifiedInboxUnreadCount}
                                </Text>
                            </View>
                        ) : null}
                    </Pressable>
                    <Pressable
                        testID="inbox-source-notifications"
                        accessibilityRole="tab"
                        accessibilityState={{ selected: activeSource === 'notifications' }}
                        onPress={() => handleSelectSource('notifications')}
                        style={[
                            styles.segmentedBtn,
                            activeSource === 'notifications' && styles.segmentedBtnActive,
                        ]}
                    >
                        <Text
                            style={[
                                styles.segmentedLabel,
                                activeSource === 'notifications' && styles.segmentedLabelActive,
                            ]}
                        >
                            Notifications
                        </Text>
                        {storeSnapshot.NotificationsUnreadCount > 0 ? (
                            <View
                                style={[
                                    styles.segmentedBadge,
                                    activeSource === 'notifications' && styles.segmentedBadgeActive,
                                ]}
                            >
                                <Text
                                    style={[
                                        styles.segmentedBadgeText,
                                        activeSource === 'notifications' &&
                                            styles.segmentedBadgeTextActive,
                                    ]}
                                >
                                    {storeSnapshot.NotificationsUnreadCount}
                                </Text>
                            </View>
                        ) : null}
                    </Pressable>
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
                            Connect to a workspace with Unified Inbox or notifications enabled to view and triage items.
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
                                ? activeSource === 'inbox'
                                    ? 'You have no open inbox threads right now.'
                                    : 'You have no pending notifications right now.'
                                : `No threads match the ${state.ActiveFilter} filter right now.`}
                        </Text>
                    </View>
                ) : (
                    visibleThreads.map((thread) => {
                        const isSelected = Boolean(
                            state.SelectedThreadKey &&
                                UUIDsEqual(state.SelectedThreadKey, thread.ThreadKey),
                        );
                        const badgeColor = ResolveInboxChannelAccent(thread.Channel, Colors);
                        const priorityColors = thread.Priority
                            ? ResolveInboxPriorityColors(thread.Priority, Colors)
                            : null;
                        return (
                            <View
                                key={thread.ThreadKey}
                                testID={`inbox-thread-${thread.ThreadKey}`}
                                style={[styles.threadCard, isSelected && styles.threadCardSelected]}
                            >
                                <Pressable
                                    testID={`inbox-thread-open-${thread.ThreadKey}`}
                                    accessibilityRole="button"
                                    accessibilityLabel={`Open ${thread.Subject}`}
                                    onPress={() => setOpenThreadKey(thread.ThreadKey)}
                                    style={styles.threadBodyPressable}
                                >
                                    <View style={styles.threadTop}>
                                        <View style={styles.senderRow}>
                                            {thread.IsUnread ? <View style={styles.unreadDot} /> : null}
                                            <Text
                                                style={[
                                                    styles.senderName,
                                                    thread.IsUnread && styles.senderNameUnread,
                                                ]}
                                                numberOfLines={1}
                                            >
                                                {thread.SenderName}
                                            </Text>
                                        </View>
                                        <View style={styles.timeRow}>
                                            <Text style={styles.timeText}>{thread.ReceivedLabel}</Text>
                                            <Icons.ChevronRight size={13} color={Colors.ink3} />
                                        </View>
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
                                        {thread.Priority && priorityColors ? (
                                            <View
                                                testID={`inbox-priority-${thread.ThreadKey}`}
                                                style={[
                                                    styles.priorityPill,
                                                    { backgroundColor: priorityColors.Bg },
                                                ]}
                                            >
                                                <Text
                                                    style={[
                                                        styles.priorityPillText,
                                                        { color: priorityColors.Text },
                                                    ]}
                                                >
                                                    {thread.Priority}
                                                </Text>
                                            </View>
                                        ) : null}
                                        {thread.IsShared ? (
                                            <View style={styles.metaPill}>
                                                <Text style={styles.metaPillText}>Shared</Text>
                                            </View>
                                        ) : null}
                                        {thread.IsExternal ? (
                                            <View style={styles.externalPill}>
                                                <Text style={styles.externalPillText}>External</Text>
                                            </View>
                                        ) : null}
                                        {thread.LinkedEntities.map((linked) => (
                                            <Pressable
                                                key={`${linked.EntityName}:${linked.RecordID}`}
                                                accessibilityRole="button"
                                                onPress={() =>
                                                    handleOpenEntity(linked.EntityName, linked.RecordID)
                                                }
                                                style={styles.entityPill}
                                            >
                                                <Icons.Database size={11} color={Colors.brand} />
                                                <Text style={styles.entityPillText} numberOfLines={1}>
                                                    {linked.Label}
                                                </Text>
                                            </Pressable>
                                        ))}
                                    </View>
                                </Pressable>

                                <View style={styles.triageBar}>
                                    <Pressable
                                        testID={`inbox-mark-read-${thread.ThreadKey}`}
                                        accessibilityRole="button"
                                        accessibilityLabel={
                                            thread.IsUnread
                                                ? `Mark ${thread.Subject} read`
                                                : `Mark ${thread.Subject} unread`
                                        }
                                        onPress={() =>
                                            handleToggleRead(thread.ThreadKey, thread.IsUnread)
                                        }
                                        style={styles.triageBtn}
                                    >
                                        <Icons.Check size={14} color={Colors.ink2} />
                                        <Text style={styles.triageBtnText}>
                                            {thread.IsUnread ? 'Read' : 'Unread'}
                                        </Text>
                                    </Pressable>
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
        segmentedWrap: {
            flexDirection: 'row',
            marginHorizontal: Spacing.lg,
            marginTop: Spacing.sm,
            padding: 3,
            borderRadius: Radius.lg,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            gap: 4,
        },
        segmentedBtn: {
            flex: 1,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            paddingVertical: 8,
            paddingHorizontal: 10,
            borderRadius: Radius.md,
        },
        segmentedBtnActive: {
            backgroundColor: Colors.surface,
            ...Shadow.card,
        },
        segmentedLabel: { fontSize: 13, fontWeight: Type.medium, color: Colors.ink3 },
        segmentedLabelActive: { fontWeight: Type.semibold, color: Colors.ink },
        segmentedBadge: {
            minWidth: 20,
            paddingHorizontal: 6,
            paddingVertical: 1.5,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface,
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
        },
        segmentedBadgeActive: { backgroundColor: Colors.brandSoft },
        segmentedBadgeText: { fontSize: 11, fontWeight: Type.bold, color: Colors.ink3 },
        segmentedBadgeTextActive: { color: Colors.brand },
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
            flexShrink: 0,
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
        list: {
            paddingHorizontal: Spacing.lg,
            paddingTop: Spacing.xs,
            paddingBottom: 96,
            gap: Spacing.sm,
        },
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
        threadBodyPressable: { gap: 6 },
        threadTop: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
        },
        senderRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 },
        unreadDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: Colors.brand, flexShrink: 0 },
        senderName: { fontSize: 13, fontWeight: Type.medium, color: Colors.ink2, flex: 1 },
        senderNameUnread: { fontWeight: Type.bold, color: Colors.ink },
        timeRow: { flexDirection: 'row', alignItems: 'center', gap: 3, flexShrink: 0 },
        timeText: { fontSize: 11.5, color: Colors.ink3 },
        subject: { fontSize: 15, fontWeight: Type.bold, color: Colors.ink, letterSpacing: -0.2 },
        preview: { fontSize: 13, color: Colors.ink3, lineHeight: 18 },
        pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2, alignItems: 'center' },
        channelPill: {
            paddingHorizontal: 9,
            paddingVertical: 3.5,
            borderRadius: Radius.pill,
            borderWidth: 1,
            backgroundColor: Colors.surface2,
            flexShrink: 0,
        },
        channelPillText: { fontSize: 11, fontWeight: Type.bold },
        priorityPill: {
            paddingHorizontal: 9,
            paddingVertical: 3.5,
            borderRadius: Radius.pill,
            flexShrink: 0,
        },
        priorityPillText: { fontSize: 11, fontWeight: Type.bold },
        metaPill: {
            paddingHorizontal: 9,
            paddingVertical: 3.5,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
            flexShrink: 0,
        },
        metaPillText: { fontSize: 11, fontWeight: Type.medium, color: Colors.ink3 },
        externalPill: {
            paddingHorizontal: 9,
            paddingVertical: 3.5,
            borderRadius: Radius.pill,
            backgroundColor: Colors.warnSoft,
            flexShrink: 0,
        },
        externalPillText: { fontSize: 11, fontWeight: Type.semibold, color: Colors.warn },
        entityPill: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            paddingHorizontal: 9,
            paddingVertical: 3.5,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brandSoft,
            maxWidth: 210,
            flexShrink: 0,
        },
        entityPillText: { fontSize: 11, fontWeight: Type.semibold, color: Colors.brand },
        triageBar: {
            flexDirection: 'row',
            flexWrap: 'wrap',
            gap: 8,
            marginTop: 6,
            paddingTop: 8,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: Colors.line2,
        },
        triageBtn: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 5,
            paddingHorizontal: 11,
            paddingVertical: 6,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface2,
            flexShrink: 0,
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
