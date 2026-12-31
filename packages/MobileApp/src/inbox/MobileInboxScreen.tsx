import { useCallback, useEffect, useMemo, useState } from 'react';
import {
    Pressable,
    RefreshControl,
    ScrollView,
    Text,
    TextInput,
    View,
} from 'react-native';
import { router } from 'expo-router';
import { UUIDsEqual } from '@memberjunction/global';
import type {
    CalendarConflictCheckResult,
    CalendarEventModel,
    CalendarRsvpAction,
    CalendarSourceSummary,
} from '@memberjunction/inbox-core/calendar';
import { UseMobileCalendarStore } from '@/calendar/calendar-store';
import { MobileCalendarScreen } from '@/calendar/MobileCalendarScreen';
import { Icons } from '@/components/Icon';
import type {
    LoadInboxMessagesResult,
    SendInboxReplyParams,
    SendInboxReplyResult,
} from '@/data/services/unified-inbox';
import { MobileInboxStore, UseMobileInboxStore, type MobileInboxStoreSnapshot } from '@/inbox/inbox-store';
import {
    ApplyInboxTriageAction,
    CommitPendingInboxUndo,
    ComputeInboxFilterCounts,
    CreateInitialInboxState,
    FilterInboxThreadsWithQuery,
    GetUndoRemainingSeconds,
    MarkInboxThreadReadState,
    RollbackInboxTriageAction,
    SetInboxFilter,
    ShouldRenderInboxAiChrome,
    ToggleInboxThreadStarred,
    UndoInboxAction,
    UpdateInboxEntityLinkStatus,
    type InboxFilter,
    type InboxLinkedEntity,
    type InboxThreadItem,
    type InboxTriageState,
} from '@/inbox/inbox-triage-state';
import { MobileConnectedRecordsSheet } from '@/inbox/MobileConnectedRecordsSheet';
import { MobileInboxSwipeRow, type SwipeTrayMode } from '@/inbox/MobileInboxSwipeRow';
import { MobileInboxThreadDetail } from '@/inbox/MobileInboxThreadDetail';
import { MobileInboxTodayStrip } from '@/inbox/MobileInboxTodayStrip';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { CreateMobileInboxStyles } from '@/inbox/mobile-inbox-screen.styles';

/** Callback invoked when a triage action commits after the 10-second Undo window. */
export type InboxTriageCommitHandler = (
    threadKey: string,
    kind: 'archive' | 'snooze',
) => Promise<void>;

/** Props for {@link MobileInboxScreen}. */
export interface MobileInboxScreenProps {
    /** Optional deep-linked thread key (`/inbox/:threadKey`). */
    readonly InitialThreadKey?: string | null;
    /** Optional injected threads for deterministic unit/component testing (bypasses live store). */
    readonly InitialThreads?: readonly InboxThreadItem[];
    /** Optional commit callback used alongside injected `InitialThreads`. */
    readonly OnCommitTriage?: InboxTriageCommitHandler;
    /** Optional mark-read handler used alongside injected `InitialThreads`. */
    readonly OnMarkRead?: (threadKey: string, isRead: boolean) => Promise<void>;
    /** Optional message-loader override passed through to {@link MobileInboxThreadDetail}. */
    readonly OnLoadThreadMessages?: (threadId: string) => Promise<LoadInboxMessagesResult>;
    /** Optional reply sender override passed through to {@link MobileInboxThreadDetail}. */
    readonly OnSendReply?: (params: SendInboxReplyParams) => Promise<SendInboxReplyResult>;
    /** Optional injected per-thread messages for deterministic detail-view tests. */
    readonly InitialMessagesByThread?: Readonly<Record<string, readonly import('@/inbox/inbox-triage-state').InboxMessageItem[]>>;
    /** Zero-Agent-Coupling opt-in flag (`false` by default -> 0px AI chrome). */
    readonly AiExtensionEnabled?: boolean;
    /** Optional navigation handler override (defaults to Expo Router). */
    readonly OnOpenEntityRecord?: (entityName: string, recordId: string) => void;
    /** Whether to render a compact top header (true on standalone route, false inside hosted AppShell). */
    readonly ShowHeader?: boolean;
    /** Optional calendar events powering the Option A Today Strip & integrated Calendar view. */
    readonly CalendarEvents?: readonly CalendarEventModel[];
    /** Optional calendar sources powering the integrated Option A Calendar view. */
    readonly CalendarSources?: readonly CalendarSourceSummary[];
    /** Optional deterministic clock override for Today Strip & Calendar views. */
    readonly CalendarFixedNow?: Date;
    /** Optional initial search text. */
    readonly InitialSearchQuery?: string;
    /** Optional initial surface mode (`inbox` or `calendar`). */
    readonly InitialActiveMode?: 'inbox' | 'calendar';
    /** Optional row key to render with its Option A swipe tray revealed initially (for demos/tests). */
    readonly InitialSwipeRowKey?: string | null;
    /** Swipe tray side for `InitialSwipeRowKey`. */
    readonly InitialSwipeRowMode?: SwipeTrayMode;
    /** Optional handler overriding inline Calendar view switch. */
    readonly OnOpenCalendar?: (dateKey?: string, eventID?: string) => void;
    /** Optional Join Meeting handler for Today Strip & Calendar events. */
    readonly OnJoinMeeting?: (url: string, event: CalendarEventModel) => void;
    /** Optional RSVP handler for meeting invites embedded in threads. */
    readonly OnRespondToInvite?: (threadKey: string, action: CalendarRsvpAction) => void;
    /** Optional pre-computed conflict-check maps keyed by ThreadKey. */
    readonly InviteConflictByThreadKey?: Readonly<Record<string, CalendarConflictCheckResult>>;
}

const FILTER_CHIPS: ReadonlyArray<{ readonly Key: InboxFilter; readonly Label: string }> = [
    { Key: 'all', Label: 'All' },
    { Key: 'unread', Label: 'Unread' },
    { Key: 'outlook', Label: 'Outlook' },
    { Key: 'teams', Label: 'Teams' },
    { Key: 'slack', Label: 'Slack' },
    { Key: 'shared', Label: 'Shared' },
    { Key: 'external', Label: 'External' },
];

const UNDO_TICK_INTERVAL_MS = 1000; // 1-second UI countdown tick for the 10-second Undo banner

/**
 * Option A Mobile Unified Inbox & Integrated Today Calendar triage surface backed by
 * `MJInboxMobilePlugin`, {@link MobileInboxStore}, and shared L0 `@memberjunction/inbox-core/calendar`.
 *
 * Features native swipe trays (Read/Snooze right, Star/Archive left), 10s Undo banner,
 * search + channel chips, collapsible Today/Up-Next calendar strip, pull-up Connected Records
 * sheet, embedded meeting invite RSVP, and Zero-Agent-Coupling (0px AI chrome by default).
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
    CalendarEvents,
    CalendarSources,
    CalendarFixedNow,
    InitialSearchQuery = '',
    InitialActiveMode = 'inbox',
    InitialSwipeRowKey = null,
    InitialSwipeRowMode = 'closed',
    OnOpenCalendar,
    OnJoinMeeting,
    OnRespondToInvite,
    InviteConflictByThreadKey,
}: MobileInboxScreenProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(CreateMobileInboxStyles);
    const storeSnapshot = UseMobileInboxStore();
    const calendarSnapshot = UseMobileCalendarStore();
    const isFixtureMode = InitialThreads !== undefined;

    const [fixtureState, setFixtureState] = useState<InboxTriageState>(() =>
        CreateInitialInboxState({
            Threads: InitialThreads,
            AiExtensionEnabled,
            SelectedThreadKey: InitialThreadKey,
        }),
    );
    const [openThreadKey, setOpenThreadKey] = useState<string | null>(null);
    const [searchQuery, setSearchQuery] = useState<string>(InitialSearchQuery);
    const [activeMode, setActiveMode] = useState<'inbox' | 'calendar'>(InitialActiveMode);
    const [calendarFocusEventID, setCalendarFocusEventID] = useState<string | null>(null);
    const [sheetThreadKey, setSheetThreadKey] = useState<string | null>(null);
    const [sheetInitialRecordID, setSheetInitialRecordID] = useState<string | null>(null);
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
        () => FilterInboxThreadsWithQuery(state.Threads, state.ActiveFilter, searchQuery),
        [state.Threads, state.ActiveFilter, searchQuery],
    );
    const activeOpenThread = useMemo(() => {
        if (!openThreadKey) return null;
        return state.Threads.find((t) => UUIDsEqual(t.ThreadKey, openThreadKey)) ?? null;
    }, [openThreadKey, state.Threads]);
    const activeSheetThread = useMemo(() => {
        if (!sheetThreadKey) return null;
        return state.Threads.find((t) => UUIDsEqual(t.ThreadKey, sheetThreadKey)) ?? null;
    }, [sheetThreadKey, state.Threads]);

    const effectiveCalendarEvents: readonly CalendarEventModel[] = useMemo(() => {
        if (CalendarEvents !== undefined) return CalendarEvents;
        return calendarSnapshot.MyDayEvents.length > 0
            ? calendarSnapshot.MyDayEvents
            : calendarSnapshot.Events;
    }, [CalendarEvents, calendarSnapshot.MyDayEvents, calendarSnapshot.Events]);

    const hasCalendarCapability =
        CalendarEvents !== undefined ||
        (CalendarSources !== undefined && CalendarSources.length > 0) ||
        calendarSnapshot.Available;

    const undoSeconds = GetUndoRemainingSeconds(state.PendingUndo, nowMs);
    const showAiChrome = ShouldRenderInboxAiChrome(state);
    const showSourceToggle =
        !isFixtureMode && storeSnapshot.HasUnifiedInbox && storeSnapshot.HasNotifications;
    const activeSource: MobileInboxStoreSnapshot['ActiveSource'] = isFixtureMode
        ? 'inbox'
        : storeSnapshot.ActiveSource;

    const handleSelectSource = useCallback(
        (source: MobileInboxStoreSnapshot['ActiveSource']) => {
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

    const handleToggleStar = useCallback(
        (threadKey: string) => {
            if (isFixtureMode) {
                setFixtureState((prev) => ToggleInboxThreadStarred(prev, threadKey));
            } else {
                void MobileInboxStore.Instance.ToggleThreadStarred(threadKey);
            }
        },
        [isFixtureMode],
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

    const handleConfirmLinkedEntity = useCallback(
        (threadKey: string, link: InboxLinkedEntity) => {
            if (isFixtureMode) {
                setFixtureState((prev) =>
                    UpdateInboxEntityLinkStatus(prev, threadKey, link.EntityName, link.RecordID, 'confirm'),
                );
            } else if (link.LinkID) {
                void MobileInboxStore.Instance.SubmitEntityLinkFeedback(threadKey, link, 'confirm');
            }
        },
        [isFixtureMode],
    );

    const handleDismissLinkedEntity = useCallback(
        (threadKey: string, link: InboxLinkedEntity) => {
            if (isFixtureMode) {
                setFixtureState((prev) =>
                    UpdateInboxEntityLinkStatus(prev, threadKey, link.EntityName, link.RecordID, 'dismiss'),
                );
            } else if (link.LinkID) {
                void MobileInboxStore.Instance.SubmitEntityLinkFeedback(threadKey, link, 'dismiss');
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

    const handleOpenCalendarSurface = useCallback(
        (dateKey?: string, eventID?: string) => {
            if (OnOpenCalendar) {
                OnOpenCalendar(dateKey, eventID);
                return;
            }
            setCalendarFocusEventID(eventID ?? null);
            setActiveMode('calendar');
        },
        [OnOpenCalendar],
    );

    const handleDismissMissingNotice = useCallback(() => {
        if (!isFixtureMode) {
            MobileInboxStore.Instance.DismissMissingThreadNotice();
        }
    }, [isFixtureMode]);

    if (activeMode === 'calendar' && hasCalendarCapability) {
        return (
            <View style={styles.container} testID="mobile-inbox-calendar-mode">
                <View style={styles.modeSwitchBar}>
                    <Pressable
                        testID="inbox-mode-back-to-inbox"
                        accessibilityRole="button"
                        onPress={() => setActiveMode('inbox')}
                        style={styles.modeBackBtn}
                    >
                        <Icons.ChevronLeft size={16} color={Colors.brand} />
                        <Text style={styles.modeBackText}>Inbox ({filterCounts.unread})</Text>
                    </Pressable>
                    <Text style={styles.modeTitle}>Calendar</Text>
                    <View style={styles.modeSpacer} />
                </View>
                <MobileCalendarScreen
                    ShowHeader={false}
                    InitialEventID={calendarFocusEventID}
                    InitialSources={CalendarSources}
                    InitialEvents={CalendarEvents}
                    FixedNow={CalendarFixedNow}
                    OnOpenThread={(threadId) => {
                        setActiveMode('inbox');
                        setOpenThreadKey(threadId);
                    }}
                    OnOpenRecord={handleOpenEntity}
                    OnJoinMeeting={OnJoinMeeting}
                />
            </View>
        );
    }

    if (activeOpenThread) {
        return (
            <MobileInboxThreadDetail
                Thread={activeOpenThread}
                OnBack={() => setOpenThreadKey(null)}
                OnToggleRead={handleToggleRead}
                OnSnooze={handleSnooze}
                OnToggleStar={handleToggleStar}
                OnArchive={handleArchive}
                OnOpenEntityRecord={handleOpenEntity}
                OnConfirmLinkedEntity={handleConfirmLinkedEntity}
                OnDismissLinkedEntity={handleDismissLinkedEntity}
                OnRespondToInvite={OnRespondToInvite}
                InviteConflictCheck={InviteConflictByThreadKey?.[activeOpenThread.ThreadKey] ?? null}
                InviteCheckedSourceCount={CalendarSources?.length ?? 1}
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
                    {hasCalendarCapability ? (
                        <Pressable
                            testID="inbox-header-calendar-btn"
                            accessibilityRole="button"
                            accessibilityLabel="Open Calendar"
                            onPress={() => handleOpenCalendarSurface()}
                            style={styles.calendarPillBtn}
                        >
                            <Icons.Calendar size={14} color={Colors.brand} />
                            <Text style={styles.calendarPillBtnText}>Calendar</Text>
                        </Pressable>
                    ) : null}
                </View>
            ) : hasCalendarCapability ? (
                <View style={styles.header}>
                    <Text style={styles.subtitle}>{subtitleCopy}</Text>
                    <Pressable
                        testID="inbox-header-calendar-btn"
                        accessibilityRole="button"
                        accessibilityLabel="Open Calendar"
                        onPress={() => handleOpenCalendarSurface()}
                        style={styles.calendarPillBtn}
                    >
                        <Icons.Calendar size={14} color={Colors.brand} />
                        <Text style={styles.calendarPillBtnText}>Calendar</Text>
                    </Pressable>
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

            {effectiveCalendarEvents.length > 0 ? (
                <MobileInboxTodayStrip
                    Events={effectiveCalendarEvents}
                    FixedNow={CalendarFixedNow}
                    OnOpenCalendar={handleOpenCalendarSurface}
                    OnJoinMeeting={OnJoinMeeting}
                />
            ) : null}

            <View style={styles.searchWrap}>
                <Icons.Search size={14} color={Colors.ink3} />
                <TextInput
                    testID="inbox-search-input"
                    value={searchQuery}
                    onChangeText={setSearchQuery}
                    placeholder="Search threads, people, records…"
                    placeholderTextColor={Colors.ink3}
                    style={styles.searchInput}
                />
                {searchQuery.length > 0 ? (
                    <Pressable
                        testID="inbox-search-clear"
                        accessibilityRole="button"
                        accessibilityLabel="Clear search"
                        onPress={() => setSearchQuery('')}
                        style={styles.searchClearBtn}
                    >
                        <Icons.X size={13} color={Colors.ink3} />
                    </Pressable>
                ) : null}
            </View>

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
                            {searchQuery.trim().length > 0
                                ? `No threads match "${searchQuery.trim()}".`
                                : state.Threads.length === 0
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
                        const initialSwipe: SwipeTrayMode =
                            InitialSwipeRowKey && UUIDsEqual(InitialSwipeRowKey, thread.ThreadKey)
                                ? InitialSwipeRowMode
                                : 'closed';
                        return (
                            <MobileInboxSwipeRow
                                key={thread.ThreadKey}
                                Thread={thread}
                                IsSelected={isSelected}
                                InitialSwipeMode={initialSwipe}
                                OnOpenThread={setOpenThreadKey}
                                OnToggleRead={handleToggleRead}
                                OnSnooze={handleSnooze}
                                OnToggleStar={handleToggleStar}
                                OnArchive={handleArchive}
                                OnOpenConnectedSheet={(t, link) => {
                                    setSheetThreadKey(t.ThreadKey);
                                    setSheetInitialRecordID(link?.RecordID ?? t.LinkedEntities[0]?.RecordID ?? null);
                                }}
                                OnOpenEntityRecord={handleOpenEntity}
                            />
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

            <MobileConnectedRecordsSheet
                Visible={Boolean(activeSheetThread)}
                Links={activeSheetThread?.LinkedEntities ?? []}
                InitialSelectedRecordID={sheetInitialRecordID}
                OnClose={() => setSheetThreadKey(null)}
                OnConfirmLink={
                    isFixtureMode || activeSheetThread?.LinkedEntities.some((l) => Boolean(l.LinkID))
                        ? (link) => {
                              if (activeSheetThread) {
                                  handleConfirmLinkedEntity(activeSheetThread.ThreadKey, link);
                              }
                          }
                        : undefined
                }
                OnDismissLink={
                    isFixtureMode || activeSheetThread?.LinkedEntities.some((l) => Boolean(l.LinkID))
                        ? (link) => {
                              if (activeSheetThread) {
                                  handleDismissLinkedEntity(activeSheetThread.ThreadKey, link);
                              }
                          }
                        : undefined
                }
                OnOpenRecord={(entityName, recordID) => {
                    setSheetThreadKey(null);
                    handleOpenEntity(entityName, recordID);
                }}
            />
        </View>
    );
}

