import { CreateMobileCalendarStyles } from './mobile-calendar-screen.styles';
/**
 * @fileoverview Option A Mobile User Calendar screen (Agenda + Day views, 5-day workweek strip,
 * source visibility chips, Up Next spotlight with 1-tap Join, Meeting Prep Dossier sheet,
 * and Create/Edit Event modal). Powered 100% by shared L0 engines from
 * `@memberjunction/inbox-core/calendar` and {@link MobileCalendarStore}. Zero hardcoded colors.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { UUIDsEqual } from '@memberjunction/global';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
    AddCalendarDays,
    BuildAgendaDayGroups,
    ComputeMyDaySummary,
    ComputeWorkweekDateKeys,
    DEFAULT_CALENDAR_GRID_END_HOUR,
    DEFAULT_CALENDAR_GRID_START_HOUR,
    FormatCalendarDateKey,
    FormatJoinMeetingButtonLabel,
    GetAllDayEventsForDate,
    LayoutTimedEventsForDay,
    ParseCalendarDateKey,
    ValidateSafeMeetingJoinUrl,
    type CalendarEventDossierModel,
    type CalendarEventDraftInput,
    type CalendarEventModel,
    type CalendarIncompleteSourceModel,
    type CalendarRsvpAction,
    type CalendarSourceSummary,
} from '@memberjunction/inbox-core/calendar';
import { Icons } from '@/components/Icon';
import {
    MobileCalendarStore,
    UseMobileCalendarStore,
    type MobileCalendarViewMode,
} from '@/calendar/calendar-store';
import {
    FormatMobileEventSchedule,
    MobileCalendarEventSheet,
} from '@/calendar/MobileCalendarEventSheet';
import { MobileCreateEventModal } from '@/calendar/MobileCreateEventModal';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Type, type MobileColorPalette } from '@/theme/tokens';

export interface MobileCalendarScreenProps {
    readonly ShowHeader?: boolean;
    /** Optional initial event ID to open directly (e.g., from `calendar/:eventKey` deep link). */
    readonly InitialEventID?: string | null;
    /** Optional fixture sources (for deterministic tests / preview mode). */
    readonly InitialSources?: readonly CalendarSourceSummary[];
    /** Optional fixture events (for deterministic tests / preview mode). */
    readonly InitialEvents?: readonly CalendarEventModel[];
    /** Optional fixed clock for deterministic rendering / tests. */
    readonly FixedNow?: Date;
    readonly InitialAnchorDateKey?: string;
    readonly InitialViewMode?: MobileCalendarViewMode;
    readonly IncompleteSources?: readonly CalendarIncompleteSourceModel[];
    readonly OnOpenRecord?: (entityName: string, recordID: string) => void;
    readonly OnJoinMeeting?: (url: string, event: CalendarEventModel) => void;
    readonly OnOpenThread?: (threadID: string) => void;
    readonly OnCreateEvent?: (
        draft: CalendarEventDraftInput,
    ) => Promise<{ readonly Success: boolean; readonly Event?: CalendarEventModel; readonly Error?: string | null }>;
    readonly OnUpdateEvent?: (
        draft: CalendarEventDraftInput,
    ) => Promise<{ readonly Success: boolean; readonly Event?: CalendarEventModel; readonly Error?: string | null }>;
    readonly OnCancelEvent?: (
        event: CalendarEventModel,
    ) => Promise<{ readonly Success: boolean; readonly Error?: string | null }>;
    readonly OnRespondToEvent?: (
        event: CalendarEventModel,
        action: CalendarRsvpAction,
    ) => Promise<{ readonly Success: boolean; readonly Error?: string | null }>;
    readonly OnLoadDossier?: (event: CalendarEventModel) => Promise<CalendarEventDossierModel | null>;
}

const DAY_GRID_HOUR_HEIGHT_PX = 56;
const LIVE_CLOCK_TICK_MS = 30_000; // 30s tick so Happening Now / Up Next stay fresh across boundaries // crisp touch-friendly hourly grid row height

function resolveSourceAccent(slot: CalendarSourceSummary['ColorSlot'], Colors: MobileColorPalette): string {
    switch (slot) {
        case 'success':
            return Colors.positive;
        case 'accent':
            return Colors.agentResearch;
        case 'warning':
            return Colors.warn;
        case 'info':
            return Colors.agentEmailDrafter;
        case 'brand':
        default:
            return Colors.brand;
    }
}

export function MobileCalendarScreen({
    ShowHeader = true,
    InitialEventID = null,
    InitialSources,
    InitialEvents,
    FixedNow,
    InitialAnchorDateKey,
    InitialViewMode = 'agenda',
    IncompleteSources: injectedIncomplete,
    OnOpenRecord,
    OnJoinMeeting,
    OnOpenThread,
    OnCreateEvent,
    OnUpdateEvent,
    OnCancelEvent,
    OnRespondToEvent,
    OnLoadDossier,
}: MobileCalendarScreenProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(CreateMobileCalendarStyles);
    const store = UseMobileCalendarStore();
    const isFixtureMode = InitialEvents !== undefined || InitialSources !== undefined;

    const [clockNow, setClockNow] = useState<Date>(() => FixedNow ?? new Date());
    useEffect(() => {
        if (FixedNow) {
            setClockNow(FixedNow);
            return undefined;
        }
        setClockNow(new Date());
        const timer = setInterval(() => setClockNow(new Date()), LIVE_CLOCK_TICK_MS);
        return () => clearInterval(timer);
    }, [FixedNow]);
    const now = FixedNow ?? clockNow;
    const todayKey = useMemo(() => FormatCalendarDateKey(now), [now]);

    const [fixtureEvents, setFixtureEvents] = useState<readonly CalendarEventModel[]>(() => InitialEvents ?? []);
    const [fixtureAnchor, setFixtureAnchor] = useState<string>(() => InitialAnchorDateKey ?? todayKey);
    const [fixtureViewMode, setFixtureViewMode] = useState<MobileCalendarViewMode>(InitialViewMode);
    const [fixtureHiddenSources, setFixtureHiddenSources] = useState<readonly string[]>([]);
    const [fixtureDossier, setFixtureDossier] = useState<CalendarEventDossierModel | null>(null);
    const [fixtureDossierLoading, setFixtureDossierLoading] = useState<boolean>(false);
    const [fixtureRsvpError, setFixtureRsvpError] = useState<string | null>(null);

    const [selectedEvent, setSelectedEvent] = useState<CalendarEventModel | null>(null);
    const [createModalOpen, setCreateModalOpen] = useState<boolean>(false);
    const [eventToEdit, setEventToEdit] = useState<CalendarEventModel | null>(null);
    const [isCancelling, setIsCancelling] = useState<boolean>(false);
    const [cancelError, setCancelError] = useState<string | null>(null);
    const [deepLinkError, setDeepLinkError] = useState<string | null>(null);
    const consumedDeepLinkRef = useRef<string | null>(null);

    useEffect(() => {
        if (!isFixtureMode && !store.Loaded && !store.Loading) {
            void MobileCalendarStore.Instance.Refresh();
        }
    }, [isFixtureMode, store.Loaded, store.Loading]);

    const sources = isFixtureMode ? (InitialSources ?? []) : store.Sources;
    const events = isFixtureMode ? fixtureEvents : store.Events;
    const incompleteSources = isFixtureMode ? (injectedIncomplete ?? []) : store.IncompleteSources;
    const anchorDateKey = isFixtureMode ? fixtureAnchor : store.AnchorDateKey;
    const viewMode = isFixtureMode ? fixtureViewMode : store.ViewMode;
    const hiddenSourceIds = isFixtureMode ? fixtureHiddenSources : store.HiddenSourceIDs;

    const isCompositeDeepLink = Boolean(InitialEventID && InitialEventID.includes('::'));

    // Composite event keys (`accountId::calendarId::externalEventId`) resolve immediately via dossier
    // lookup independently of the active window and survive concurrent bootstrap churn.
    useEffect(() => {
        if (!InitialEventID) {
            consumedDeepLinkRef.current = null;
            setDeepLinkError(null);
            return undefined;
        }
        if (!isCompositeDeepLink) return undefined;
        if (consumedDeepLinkRef.current === InitialEventID) return undefined;

        if (isFixtureMode) {
            consumedDeepLinkRef.current = InitialEventID;
            const found = (InitialEvents ?? []).find(
                (e) => UUIDsEqual(e.ID, InitialEventID) || UUIDsEqual(e.ExternalEventID, InitialEventID),
            );
            if (found) {
                setDeepLinkError(null);
                setSelectedEvent(found);
            } else {
                setDeepLinkError('Linked calendar event was not found.');
            }
            return undefined;
        }

        let active = true;
        void MobileCalendarStore.Instance.ResolveEventByKey(InitialEventID).then((res) => {
            if (!active) return;
            consumedDeepLinkRef.current = InitialEventID;
            if (res.Event) {
                setDeepLinkError(null);
                setSelectedEvent(res.Event);
            } else if (res.Error) {
                setDeepLinkError(res.Error);
            }
        });
        return () => {
            active = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [InitialEventID, isCompositeDeepLink, isFixtureMode]);

    // Bare external IDs (`calendar/evt-icf-42`) defer until the initial event window has finished
    // loading so cold-start deep links never prematurely fail and get marked consumed.
    useEffect(() => {
        if (!InitialEventID || isCompositeDeepLink) return;
        if (consumedDeepLinkRef.current === InitialEventID) return;

        const match =
            events.find(
                (e) => UUIDsEqual(e.ID, InitialEventID) || UUIDsEqual(e.ExternalEventID, InitialEventID),
            ) ??
            (!isFixtureMode
                ? store.MyDayEvents.find(
                      (e) =>
                          UUIDsEqual(e.ID, InitialEventID) ||
                          UUIDsEqual(e.ExternalEventID, InitialEventID),
                  )
                : undefined);
        if (match) {
            consumedDeepLinkRef.current = InitialEventID;
            setDeepLinkError(null);
            setSelectedEvent(match);
            if (!isFixtureMode && !OnLoadDossier) {
                void MobileCalendarStore.Instance.LoadDossier(match);
            }
            return;
        }

        if (isFixtureMode) {
            consumedDeepLinkRef.current = InitialEventID;
            setDeepLinkError('Linked calendar event was not found.');
            return;
        }

        // Defer consuming a missing bare external ID until a clean, error-free fetch finishes
        // so retrying after a transient failure still opens the linked event sheet!
        if (!store.Loaded || store.Loading || Boolean(store.Error)) {
            return;
        }
        consumedDeepLinkRef.current = InitialEventID;
        setDeepLinkError('Linked calendar event could not be found in this window.');
    }, [
        InitialEventID,
        isCompositeDeepLink,
        isFixtureMode,
        events,
        store.MyDayEvents,
        store.Loaded,
        store.Loading,
        store.Error,
        OnLoadDossier,
    ]);

    const visibleEvents = useMemo(() => {
        if (hiddenSourceIds.length === 0) return events;
        const hidden = new Set(hiddenSourceIds);
        return events.filter((e) => !hidden.has(e.SourceID));
    }, [events, hiddenSourceIds]);

    const canCreateEvent = useMemo(
        () => sources.some((s) => s.CanEdit && s.Capabilities.SupportsCalendarWrite && s.HealthStatus === 'Healthy'),
        [sources],
    );

    const workweekKeys = useMemo(() => ComputeWorkweekDateKeys(anchorDateKey), [anchorDateKey]);
    const myDaySummary = useMemo(
        () => ComputeMyDaySummary(visibleEvents, anchorDateKey, now),
        [visibleEvents, anchorDateKey, now],
    );
    const agendaGroups = useMemo(
        () => BuildAgendaDayGroups(visibleEvents, anchorDateKey, 7, todayKey),
        [visibleEvents, anchorDateKey, todayKey],
    );
    const dayAllDayEvents = useMemo(
        () => GetAllDayEventsForDate(visibleEvents, anchorDateKey),
        [visibleEvents, anchorDateKey],
    );
    const dayPositionedEvents = useMemo(
        () => LayoutTimedEventsForDay(visibleEvents, anchorDateKey),
        [visibleEvents, anchorDateKey],
    );

    const handleSetAnchor = useCallback(
        (nextKey: string) => {
            if (isFixtureMode) setFixtureAnchor(nextKey);
            else MobileCalendarStore.Instance.SetAnchorDateKey(nextKey);
        },
        [isFixtureMode],
    );

    const handleSetViewMode = useCallback(
        (nextMode: MobileCalendarViewMode) => {
            if (isFixtureMode) setFixtureViewMode(nextMode);
            else MobileCalendarStore.Instance.SetViewMode(nextMode);
        },
        [isFixtureMode],
    );

    const handleToggleSource = useCallback(
        (sourceID: string) => {
            if (isFixtureMode) {
                setFixtureHiddenSources((prev) =>
                    prev.includes(sourceID) ? prev.filter((id) => id !== sourceID) : [...prev, sourceID],
                );
            } else {
                MobileCalendarStore.Instance.ToggleSourceVisibility(sourceID);
            }
        },
        [isFixtureMode],
    );

    const handleOpenEvent = useCallback(
        (evt: CalendarEventModel) => {
            setCancelError(null);
        setSelectedEvent(evt);
            setFixtureRsvpError(null);
            if (OnLoadDossier) {
                setFixtureDossierLoading(true);
                void OnLoadDossier(evt)
                    .then((d) => setFixtureDossier(d))
                    .finally(() => setFixtureDossierLoading(false));
            } else if (!isFixtureMode) {
                void MobileCalendarStore.Instance.LoadDossier(evt);
            }
        },
        [isFixtureMode, OnLoadDossier],
    );

    const handleCloseSheet = useCallback(() => {
        setSelectedEvent(null);
        setCancelError(null);
        setFixtureDossier(null);
        if (!isFixtureMode) MobileCalendarStore.Instance.ClearDossier();
    }, [isFixtureMode]);

    const handleSubmitEvent = useCallback(
        async (draft: CalendarEventDraftInput) => {
            if (draft.ExistingEventID) {
                const res = OnUpdateEvent
                    ? await OnUpdateEvent(draft)
                    : isFixtureMode
                      ? {
                            Success: true,
                            Event: {
                                ...(eventToEdit as CalendarEventModel),
                                Subject: draft.Subject,
                                StartIso: draft.StartIso,
                                EndIso: draft.EndIso,
                                IsAllDay: draft.IsAllDay,
                                Location: draft.Location ?? null,
                                Body: draft.BodyChanged ? (draft.Body ?? '') : eventToEdit?.Body,
                            },
                        }
                      : await MobileCalendarStore.Instance.UpdateEvent(draft);
                if (res.Success && res.Event && isFixtureMode) {
                    setFixtureEvents((prev) => prev.map((e) => (e.ID === res.Event!.ID ? res.Event! : e)));
                    setSelectedEvent(res.Event);
                }
                return { Success: res.Success, Error: res.Error };
            }

            const res = OnCreateEvent
                ? await OnCreateEvent(draft)
                : isFixtureMode
                  ? {
                        Success: true,
                        Error: null as string | null,
                        Event: {
                            ID: `${draft.SourceID}::local-${Date.now()}`,
                            SourceID: draft.SourceID,
                            AccountID: draft.AccountID,
                            CalendarID: draft.CalendarID,
                            ExternalEventID: `local-${Date.now()}`,
                            Subject: draft.Subject,
                            Body: draft.Body ?? '',
                            StartIso: draft.StartIso,
                            EndIso: draft.EndIso,
                            IsAllDay: draft.IsAllDay,
                            Location: draft.Location ?? null,
                            IsOrganizer: true,
                            Attendees: [],
                            IsCancelled: false,
                            ShowAs: 'busy' as const,
                            ResponseStatus: 'Accepted' as const,
                            ColorSlot: sources.find((s) => s.SourceID === draft.SourceID)?.ColorSlot ?? 'brand',
                            ProviderLabel: sources.find((s) => s.SourceID === draft.SourceID)?.ProviderName ?? 'Calendar',
                        },
                    }
                  : await MobileCalendarStore.Instance.CreateEvent(draft);
            if (res.Success && res.Event && isFixtureMode) {
                setFixtureEvents((prev) => [...prev, res.Event!]);
            }
            return { Success: res.Success, Error: res.Error };
        },
        [isFixtureMode, eventToEdit, sources, OnCreateEvent, OnUpdateEvent],
    );

    const handleCancelEvent = useCallback(
        async (evt: CalendarEventModel) => {
            if (isCancelling) return;
            setIsCancelling(true);
            setCancelError(null);
            try {
                const res = OnCancelEvent
                    ? await OnCancelEvent(evt)
                    : isFixtureMode
                      ? { Success: true, Error: null }
                      : await MobileCalendarStore.Instance.CancelEvent(evt);
                if (res.Success) {
                    if (isFixtureMode) {
                        setFixtureEvents((prev) => prev.filter((e) => e.ID !== evt.ID));
                    }
                    handleCloseSheet();
                } else {
                    setCancelError(res.Error ?? 'Unable to cancel this calendar event.');
                }
            } catch (err) {
                setCancelError(err instanceof Error ? err.message : 'Unable to cancel this calendar event.');
            } finally {
                setIsCancelling(false);
            }
        },
        [isCancelling, isFixtureMode, OnCancelEvent, handleCloseSheet],
    );

    const handleRespondEvent = useCallback(
        async (evt: CalendarEventModel, action: CalendarRsvpAction) => {
            if (!isFixtureMode && !OnRespondToEvent) {
                await MobileCalendarStore.Instance.RespondToEvent(evt, action);
                return;
            }
            const prevStatus = evt.ResponseStatus;
            const nextStatus: CalendarEventModel['ResponseStatus'] =
                action === 'Accept' ? 'Accepted' : action === 'TentativelyAccept' ? 'Tentative' : 'Declined';
            setFixtureRsvpError(null);
            setFixtureEvents((prev) => prev.map((e) => (e.ID === evt.ID ? { ...e, ResponseStatus: nextStatus } : e)));
            setSelectedEvent((prev) => (prev && prev.ID === evt.ID ? { ...prev, ResponseStatus: nextStatus } : prev));
            if (OnRespondToEvent) {
                const res = await OnRespondToEvent(evt, action);
                if (!res.Success) {
                    setFixtureEvents((prev) =>
                        prev.map((e) => (e.ID === evt.ID ? { ...e, ResponseStatus: prevStatus } : e)),
                    );
                    setSelectedEvent((prev) =>
                        prev && prev.ID === evt.ID ? { ...prev, ResponseStatus: prevStatus } : prev,
                    );
                    setFixtureRsvpError(res.Error ?? 'Unable to update RSVP.');
                }
            }
        },
        [isFixtureMode, OnRespondToEvent],
    );

    const activeEventInList = selectedEvent
        ? visibleEvents.find((e) => e.ID === selectedEvent.ID) ?? selectedEvent
        : null;
    const activeEventSource = activeEventInList
        ? sources.find((s) => s.SourceID === activeEventInList.SourceID) ?? null
        : null;
    const activeDossier = isFixtureMode ? fixtureDossier : store.ActiveDossier;
    const activeDossierLoading = isFixtureMode ? fixtureDossierLoading : store.DossierLoading;
    const activeRsvpError = activeEventInList
        ? isFixtureMode
            ? fixtureRsvpError
            : store.RsvpErrorByEventID[activeEventInList.ID.toLowerCase()] ?? null
        : null;

    const spotlight = myDaySummary.CurrentEvent ?? myDaySummary.UpNextEvent;
    const spotlightJoinUrl = spotlight ? ValidateSafeMeetingJoinUrl(spotlight.OnlineMeetingUrl) : null;
    const gridHours = useMemo(() => {
        const hrs: number[] = [];
        for (let h = DEFAULT_CALENDAR_GRID_START_HOUR; h <= DEFAULT_CALENDAR_GRID_END_HOUR; h++) {
            hrs.push(h);
        }
        return hrs;
    }, []);
    const gridTotalHeight = (DEFAULT_CALENDAR_GRID_END_HOUR - DEFAULT_CALENDAR_GRID_START_HOUR) * DAY_GRID_HOUR_HEIGHT_PX;
    const isRequestedRangeCovered = useMemo(() => {
        if (isFixtureMode) return true;
        if (!store.Loaded || store.Error) return false;
        const reqStartMs = ParseCalendarDateKey(anchorDateKey).getTime();
        const reqEndMs = ParseCalendarDateKey(
            AddCalendarDays(anchorDateKey, viewMode === 'agenda' ? 7 : 1),
        ).getTime();
        const winStartMs = store.LoadedWindowStartIso ? Date.parse(store.LoadedWindowStartIso) : Number.NaN;
        const winEndMs = store.LoadedWindowEndIso ? Date.parse(store.LoadedWindowEndIso) : Number.NaN;
        if (Number.isFinite(winStartMs) && Number.isFinite(winEndMs)) {
            return reqStartMs >= winStartMs && reqEndMs <= winEndMs;
        }
        return !store.Loading;
    }, [
        isFixtureMode,
        store.Loaded,
        store.Loading,
        store.Error,
        store.LoadedWindowStartIso,
        store.LoadedWindowEndIso,
        anchorDateKey,
        viewMode,
    ]);

    return (
        <View style={styles.container} testID="mobile-calendar-screen">
            {ShowHeader ? (
                <View style={styles.header}>
                    <View style={styles.headerLeft}>
                        <Text style={styles.title}>Calendar</Text>
                        <Text style={styles.subtitle}>
                            {ParseCalendarDateKey(anchorDateKey).toLocaleDateString('en-US', {
                                weekday: 'long',
                                month: 'short',
                                day: 'numeric',
                            })}
                        </Text>
                    </View>
                    <View style={styles.headerActions}>
                        {canCreateEvent ? (
                            <Pressable
                                testID="calendar-new-event-btn"
                                accessibilityRole="button"
                                onPress={() => {
                                    setEventToEdit(null);
                                    setCreateModalOpen(true);
                                }}
                                style={styles.newBtn}
                            >
                                <Icons.Plus size={14} color={Colors.inverse} />
                                <Text style={styles.newBtnText}>New Event</Text>
                            </Pressable>
                        ) : null}
                        <Pressable
                            testID="calendar-today-btn"
                            accessibilityRole="button"
                            onPress={() => handleSetAnchor(todayKey)}
                            style={styles.todayBtn}
                        >
                            <Text style={styles.todayBtnText}>Today</Text>
                        </Pressable>
                    </View>
                </View>
            ) : null}

            <View style={styles.controlsRow}>
                {!ShowHeader && canCreateEvent ? (
                    <Pressable
                        testID="calendar-new-event-btn"
                        accessibilityRole="button"
                        onPress={() => {
                            setEventToEdit(null);
                            setCreateModalOpen(true);
                        }}
                        style={styles.newBtn}
                    >
                        <Icons.Plus size={14} color={Colors.inverse} />
                        <Text style={styles.newBtnText}>New Event</Text>
                    </Pressable>
                ) : null}
                <View style={styles.segmented} testID="calendar-view-toggle">
                    {(['agenda', 'day'] as const).map((mode) => {
                        const active = viewMode === mode;
                        return (
                            <Pressable
                                key={mode}
                                testID={`calendar-mode-${mode}`}
                                accessibilityRole="tab"
                                accessibilityState={{ selected: active }}
                                onPress={() => handleSetViewMode(mode)}
                                style={[styles.segBtn, active && styles.segBtnActive]}
                            >
                                <Text style={[styles.segLabel, active && styles.segLabelActive]}>
                                    {mode === 'agenda' ? 'Agenda' : 'Day'}
                                </Text>
                            </Pressable>
                        );
                    })}
                </View>
                <View style={styles.navArrows}>
                    <Pressable
                        testID="calendar-prev-btn"
                        accessibilityRole="button"
                        accessibilityLabel="Previous week"
                        onPress={() => handleSetAnchor(AddCalendarDays(anchorDateKey, -7))}
                        style={styles.arrowBtn}
                    >
                        <Icons.ChevronLeft size={16} color={Colors.ink2} />
                    </Pressable>
                    <Pressable
                        testID="calendar-next-btn"
                        accessibilityRole="button"
                        accessibilityLabel="Next week"
                        onPress={() => handleSetAnchor(AddCalendarDays(anchorDateKey, 7))}
                        style={styles.arrowBtn}
                    >
                        <Icons.ChevronRight size={16} color={Colors.ink2} />
                    </Pressable>
                </View>
            </View>

            <View style={styles.weekStrip} testID="calendar-workweek-strip">
                {workweekKeys.map((dayKey) => {
                    const d = ParseCalendarDateKey(dayKey);
                    const selected = dayKey === anchorDateKey;
                    return (
                        <Pressable
                            key={dayKey}
                            testID={`calendar-day-pill-${dayKey}`}
                            onPress={() => handleSetAnchor(dayKey)}
                            style={[styles.dayPill, selected && styles.dayPillActive]}
                        >
                            <Text style={[styles.dayDow, selected && styles.dayDowActive]}>
                                {d.toLocaleDateString('en-US', { weekday: 'short' })}
                            </Text>
                            <Text style={[styles.dayNum, selected && styles.dayNumActive]}>
                                {d.getDate()}
                            </Text>
                        </Pressable>
                    );
                })}
            </View>

            {sources.length > 0 ? (
                <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    style={styles.sourceRail}
                    contentContainerStyle={styles.sourceRailContent}
                >
                    {sources.map((src) => {
                        const visible = !hiddenSourceIds.includes(src.SourceID);
                        const accent = resolveSourceAccent(src.ColorSlot, Colors);
                        return (
                            <Pressable
                                key={src.SourceID}
                                testID={`calendar-source-chip-${src.CalendarID}`}
                                onPress={() => handleToggleSource(src.SourceID)}
                                style={[styles.sourceChip, !visible && styles.sourceChipMuted]}
                            >
                                <View style={[styles.sourceDot, { backgroundColor: accent }]} />
                                <Text style={styles.sourceChipText} numberOfLines={1}>
                                    {src.DisplayName}
                                </Text>
                            </Pressable>
                        );
                    })}
                </ScrollView>
            ) : null}

            {!isFixtureMode && store.Error && visibleEvents.length > 0 ? (
                <View style={styles.warningBanner} testID="calendar-error-banner">
                    <Icons.AlertTriangle size={14} color={Colors.danger} />
                    <Text style={styles.warningText}>{store.Error}</Text>
                </View>
            ) : null}

            {deepLinkError ? (
                <View style={styles.warningBanner} testID="calendar-deeplink-error">
                    <Icons.AlertTriangle size={14} color={Colors.warn} />
                    <Text style={styles.warningText}>{deepLinkError}</Text>
                    <Pressable
                        testID="calendar-deeplink-error-dismiss"
                        accessibilityRole="button"
                        onPress={() => setDeepLinkError(null)}
                    >
                        <Icons.X size={14} color={Colors.ink2} />
                    </Pressable>
                </View>
            ) : null}

            {incompleteSources.length > 0 ? (
                <View style={styles.warningBanner} testID="calendar-incomplete-banner">
                    <Icons.AlertTriangle size={14} color={Colors.warn} />
                    <Text style={styles.warningText}>
                        Coverage incomplete — unable to refresh:{' '}
                        {incompleteSources.map((s) => s.DisplayName).join(', ')}
                    </Text>
                </View>
            ) : null}

            <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
                {spotlight ? (
                    <Pressable
                        testID="calendar-spotlight-card"
                        onPress={() => handleOpenEvent(spotlight)}
                        style={styles.spotlightCard}
                    >
                        <View style={styles.spotlightTop}>
                            <Text style={styles.spotlightKicker}>
                                {myDaySummary.CurrentEvent ? '● HAPPENING NOW' : '● UP NEXT'}
                            </Text>
                            <Text style={styles.spotlightRel}>
                                {myDaySummary.CurrentEvent
                                    ? 'In progress'
                                    : myDaySummary.MinutesUntilUpNext != null
                                      ? `In ${myDaySummary.MinutesUntilUpNext} min`
                                      : ''}
                            </Text>
                        </View>
                        <Text style={styles.spotlightTitle}>{spotlight.Subject}</Text>
                        <Text style={styles.spotlightTime}>{FormatMobileEventSchedule(spotlight)}</Text>
                        {spotlightJoinUrl ? (
                            <View style={styles.spotlightActions}>
                                <Pressable
                                    testID="calendar-spotlight-join-btn"
                                    accessibilityRole="button"
                                    onPress={() => void Linking.openURL(spotlightJoinUrl)}
                                    style={styles.joinBtn}
                                >
                                    <Icons.Video size={14} color={Colors.inverse} />
                                    <Text style={styles.joinBtnText}>
                                        {FormatJoinMeetingButtonLabel(spotlight.OnlineMeetingProvider)}
                                    </Text>
                                </Pressable>
                            </View>
                        ) : null}
                    </Pressable>
                ) : null}

                {!isFixtureMode && store.Error && !isRequestedRangeCovered ? (
                    <View style={styles.emptyBox} testID="calendar-error-state">
                        <Icons.AlertTriangle size={26} color={Colors.danger} />
                        <Text style={styles.emptyTitle}>Unable to load calendar</Text>
                        <Text style={styles.emptySub}>{store.Error}</Text>
                        <Pressable
                            testID="calendar-retry-btn"
                            accessibilityRole="button"
                            onPress={() => void MobileCalendarStore.Instance.Refresh()}
                            style={styles.todayBtn}
                        >
                            <Text style={styles.todayBtnText}>Retry</Text>
                        </Pressable>
                    </View>
                ) : !isFixtureMode && (!store.Loaded || store.Loading) && !isRequestedRangeCovered ? (
                    <View style={styles.emptyBox} testID="calendar-loading-state">
                        <Icons.Calendar size={26} color={Colors.ink3} />
                        <Text style={styles.emptyTitle}>Loading calendar…</Text>
                    </View>
                ) : viewMode === 'agenda' ? (
                    <View style={styles.agendaList} testID="calendar-agenda-view">
                        {agendaGroups.every(
                            (g) => g.AllDayEvents.length === 0 && g.TimedEvents.length === 0,
                        ) ? (
                            <View style={styles.emptyBox} testID="calendar-empty-state">
                                <Icons.Calendar size={26} color={Colors.ink3} />
                                <Text style={styles.emptyTitle}>Clear schedule</Text>
                                <Text style={styles.emptySub}>
                                    No meetings scheduled in the next 7 days.
                                </Text>
                            </View>
                        ) : (
                            agendaGroups.map((group) => {
                                if (group.AllDayEvents.length === 0 && group.TimedEvents.length === 0) {
                                    return null;
                                }
                                return (
                                    <View key={group.DateKey} style={styles.agendaGroup}>
                                        <Text style={styles.agendaDateHeading}>{group.HeaderLabel}</Text>
                                        {group.AllDayEvents.map((evt) => (
                                            <Pressable
                                                key={evt.ID}
                                                testID={`calendar-event-card-${evt.ExternalEventID}`}
                                                onPress={() => handleOpenEvent(evt)}
                                                style={styles.allDayCard}
                                            >
                                                <Text style={styles.allDayTag}>ALL DAY</Text>
                                                <Text style={styles.eventTitle} numberOfLines={1}>
                                                    {evt.Subject}
                                                </Text>
                                            </Pressable>
                                        ))}
                                        {group.TimedEvents.map((evt) => {
                                            const accent = resolveSourceAccent(evt.ColorSlot, Colors);
                                            const hasConflict = (evt.ConflictEventIDs?.length ?? 0) > 0;
                                            return (
                                                <Pressable
                                                    key={evt.ID}
                                                    testID={`calendar-event-card-${evt.ExternalEventID}`}
                                                    onPress={() => handleOpenEvent(evt)}
                                                    style={[styles.eventCard, { borderLeftColor: accent }]}
                                                >
                                                    <View style={styles.eventCardHead}>
                                                        <Text style={styles.eventTitle} numberOfLines={1}>
                                                            {evt.Subject}
                                                        </Text>
                                                        {hasConflict ? (
                                                            <View style={styles.conflictPill}>
                                                                <Text style={styles.conflictPillText}>
                                                                    Conflict
                                                                </Text>
                                                            </View>
                                                        ) : null}
                                                    </View>
                                                    <Text style={styles.eventMeta}>
                                                        {FormatMobileEventSchedule(evt)}
                                                        {evt.Location ? ` · ${evt.Location}` : ''}
                                                    </Text>
                                                    <View style={styles.eventFooter}>
                                                        <Text style={styles.providerLabel}>
                                                            {evt.ProviderLabel}
                                                        </Text>
                                                        <Text style={styles.rsvpLabel}>
                                                            {evt.ResponseStatus}
                                                        </Text>
                                                    </View>
                                                </Pressable>
                                            );
                                        })}
                                    </View>
                                );
                            })
                        )}
                    </View>
                ) : (
                    <View style={styles.dayView} testID="calendar-day-view">
                        {dayAllDayEvents.length > 0 ? (
                            <View style={styles.dayAllDayBand}>
                                {dayAllDayEvents.map((evt) => (
                                    <Pressable
                                        key={evt.ID}
                                        testID={`calendar-day-allday-${evt.ExternalEventID}`}
                                        onPress={() => handleOpenEvent(evt)}
                                        style={styles.allDayCard}
                                    >
                                        <Text style={styles.allDayTag}>ALL DAY</Text>
                                        <Text style={styles.eventTitle} numberOfLines={1}>
                                            {evt.Subject}
                                        </Text>
                                    </Pressable>
                                ))}
                            </View>
                        ) : null}

                        <View style={[styles.timelineCanvas, { height: gridTotalHeight }]}>
                            {gridHours.map((hour, idx) => (
                                <View
                                    key={hour}
                                    style={[
                                        styles.hourLineRow,
                                        { top: idx * DAY_GRID_HOUR_HEIGHT_PX },
                                    ]}
                                >
                                    <Text style={styles.hourLabel}>
                                        {hour === 12 ? '12 PM' : hour > 12 ? `${hour - 12} PM` : `${hour} AM`}
                                    </Text>
                                    <View style={styles.hourRule} />
                                </View>
                            ))}

                            <View style={styles.timelineEventsLayer}>
                                {dayPositionedEvents.map((pos) => {
                                    const accent = resolveSourceAccent(pos.Event.ColorSlot, Colors);
                                    const widthPct = 100 / Math.max(1, pos.ColumnCount);
                                    const leftPct = pos.ColumnIndex * widthPct;
                                    return (
                                        <Pressable
                                            key={pos.Event.ID}
                                            testID={`calendar-day-event-${pos.Event.ExternalEventID}`}
                                            onPress={() => handleOpenEvent(pos.Event)}
                                            style={[
                                                styles.dayEventBlock,
                                                {
                                                    top: `${pos.TopPercent}%`,
                                                    height: `${Math.max(4.5, pos.HeightPercent)}%`,
                                                    left: `${leftPct}%`,
                                                    width: `${widthPct - 1}%`,
                                                    borderLeftColor: accent,
                                                },
                                            ]}
                                        >
                                            <Text style={styles.dayBlockTitle} numberOfLines={1}>
                                                {pos.Event.Subject}
                                            </Text>
                                            <Text style={styles.dayBlockMeta} numberOfLines={1}>
                                                {pos.Event.Location || pos.Event.ProviderLabel}
                                            </Text>
                                        </Pressable>
                                    );
                                })}
                            </View>
                        </View>
                    </View>
                )}
            </ScrollView>

            <MobileCalendarEventSheet
                Visible={Boolean(activeEventInList)}
                Event={activeEventInList}
                Source={activeEventSource}
                Dossier={activeDossier}
                DossierLoading={activeDossierLoading}
                IsRsvpPending={
                    Boolean(
                        activeEventInList &&
                            store.PendingRsvpEventIDs.some((id) => UUIDsEqual(id, activeEventInList.ID)),
                    )
                }
                RsvpError={activeRsvpError}
                OnClose={handleCloseSheet}
                OnEditEvent={(evt) => {
                    setEventToEdit(evt);
                    setSelectedEvent(null);
        setCancelError(null);
                    setCreateModalOpen(true);
                }}
                OnCancelEvent={(evt) => void handleCancelEvent(evt)}
                OnRespondToEvent={(evt, action) => void handleRespondEvent(evt, action)}
                OnOpenRecord={OnOpenRecord}
                IsCancelling={isCancelling}
                CancelError={cancelError}
                OnOpenThread={OnOpenThread}
            />

            <MobileCreateEventModal
                Visible={createModalOpen}
                Sources={sources}
                ExistingEvents={events}
                DefaultDateKey={anchorDateKey}
                AllSourcesComplete={
                    (isFixtureMode || (store.Loaded && !store.Loading && !store.Error)) &&
                    incompleteSources.length === 0 &&
                    sources.every((src) => src.HealthStatus === 'Healthy')
                }
                LoadedWindowStartIso={isFixtureMode ? null : store.LoadedWindowStartIso}
                LoadedWindowEndIso={isFixtureMode ? null : store.LoadedWindowEndIso}
                EventToEdit={eventToEdit}
                OnClose={() => {
                    setCreateModalOpen(false);
                    setEventToEdit(null);
                }}
                OnSubmit={handleSubmitEvent}
            />
        </View>
    );
}
