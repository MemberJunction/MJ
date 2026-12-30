/**
 * @fileoverview Option A mobile Create / Edit Calendar Event modal.
 * Consumes shared L0 conflict detection, open-slot suggestions, and capability gating from
 * `@memberjunction/inbox-core/calendar`. Enforces:
 * - Separate Start Date & End Date civil inputs (`YYYY-MM-DD`) so multi-day all-day & overnight
 *   events never shift or drop spans.
 * - Lossless edit dirty tracking (`bodyDirty`, `onlineMeetingDirty`) so untouched notes/Meet
 *   conferences are never overwritten or replaced, while intentional clearing sends `Body: ""`.
 * - Primary Action Button (`Create Event` / `Save Changes`) ALWAYS leftmost.
 * - Zero hardcoded hex colors.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    TextInput,
    View,
} from 'react-native';
import { LockAwareModal } from '@/auth/LockAwareModal';
import {
    AddCalendarDays,
    ComputeSuggestedTimeSlots,
    DetectEventConflicts,
    ExtractAllDayCivilDateKey,
    FormatCalendarDateKey,
    ResolveCalendarFeatureVisibility,
    ResolveEventEffectiveBoundsMs,
    type CalendarEventDraftInput,
    type CalendarEventModel,
    type CalendarFreeBusyInterval,
    type CalendarSourceSummary,
} from '@memberjunction/inbox-core/calendar';
import { Icons } from '@/components/Icon';
import { ResolveDeviceTimeZone } from '@/data/services/mobile-calendar';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';

export interface MobileCreateEventModalProps {
    readonly Visible: boolean;
    readonly Sources: readonly CalendarSourceSummary[];
    readonly ExistingEvents: readonly CalendarEventModel[];
    readonly DefaultDateKey?: string;
    /** Actual multi-source coverage completeness (propagated to open-slot suggestions). */
    readonly AllSourcesComplete?: boolean;
    readonly LoadedWindowStartIso?: string | null;
    readonly LoadedWindowEndIso?: string | null;
    readonly EventToEdit?: CalendarEventModel | null;
    readonly OnClose: () => void;
    readonly OnSubmit: (
        draft: CalendarEventDraftInput,
    ) => Promise<{ readonly Success: boolean; readonly Error?: string | null }>;
}

const DEFAULT_START_TIME = '14:00';
const DEFAULT_END_TIME = '14:45';
const MS_PER_DAY = 86_400_000; // SI conversion constant for 3-day open-slot search horizon
const SUGGEST_HORIZON_DAYS = 3; // scans next 3 days for open counter-proposal slots

function formatHHMM(date: Date): string {
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function isValidStrictCivilDate(dateKey: string): boolean {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey.trim());
    if (!match) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return false;
    const probe = new Date(Date.UTC(year, month - 1, day));
    return (
        probe.getUTCFullYear() === year &&
        probe.getUTCMonth() === month - 1 &&
        probe.getUTCDate() === day
    );
}

function isValidStrictHHMM(hhmm: string): boolean {
    const match = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
    if (!match) return false;
    const hh = Number(match[1]);
    const mm = Number(match[2]);
    return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59;
}

function OptionAToggle({
    testID,
    value,
    onValueChange,
    Colors,
}: {
    readonly testID: string;
    readonly value: boolean;
    readonly onValueChange: (next: boolean) => void;
    readonly Colors: MobileColorPalette;
}) {
    return (
        <Pressable
            testID={testID}
            accessibilityRole="switch"
            accessibilityState={{ checked: value }}
            onPress={() => onValueChange(!value)}
            style={{
                width: 44,
                height: 26,
                borderRadius: 13,
                padding: 2,
                justifyContent: 'center',
                backgroundColor: value ? Colors.brand : Colors.line2,
                alignItems: value ? 'flex-end' : 'flex-start',
            }}
        >
            <View
                style={{
                    width: 22,
                    height: 22,
                    borderRadius: 11,
                    backgroundColor: Colors.surface,
                }}
            />
        </Pressable>
    );
}

export function MobileCreateEventModal({
    Visible,
    Sources,
    ExistingEvents,
    DefaultDateKey,
    AllSourcesComplete = true,
    LoadedWindowStartIso = null,
    LoadedWindowEndIso = null,
    EventToEdit = null,
    OnClose,
    OnSubmit,
}: MobileCreateEventModalProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);

    const editableSources = useMemo(
        () => Sources.filter((s) => s.CanEdit && s.Capabilities.SupportsCalendarWrite),
        [Sources],
    );

    const [selectedSourceID, setSelectedSourceID] = useState<string>('');
    const [subject, setSubject] = useState<string>('');
    const [startDateStr, setStartDateStr] = useState<string>(DefaultDateKey ?? FormatCalendarDateKey(new Date()));
    const [endDateStr, setEndDateStr] = useState<string>(DefaultDateKey ?? FormatCalendarDateKey(new Date()));
    const [startTimeStr, setStartTimeStr] = useState<string>(DEFAULT_START_TIME);
    const [endTimeStr, setEndTimeStr] = useState<string>(DEFAULT_END_TIME);
    const [isAllDay, setIsAllDay] = useState<boolean>(false);
    const [location, setLocation] = useState<string>('');
    const [isOnlineMeeting, setIsOnlineMeeting] = useState<boolean>(true);
    const [onlineMeetingDirty, setOnlineMeetingDirty] = useState<boolean>(false);
    const [body, setBody] = useState<string>('');
    const [bodyDirty, setBodyDirty] = useState<boolean>(false);
    const [startDirty, setStartDirty] = useState<boolean>(false);
    const [endDirty, setEndDirty] = useState<boolean>(false);
    const [submitting, setSubmitting] = useState<boolean>(false);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const initializedSessionRef = useRef<string | null>(null);
    const submitTokenRef = useRef<number>(0);

    useEffect(() => {
        if (!Visible) {
            initializedSessionRef.current = null;
            submitTokenRef.current++;
            return;
        }
        const sessionKey = `${EventToEdit?.ID ?? 'new'}::${DefaultDateKey ?? ''}`;
        if (initializedSessionRef.current === sessionKey) {
            return;
        }
        initializedSessionRef.current = sessionKey;
        submitTokenRef.current++;

        setErrorMessage(null);
        setSubmitting(false);
        setStartDirty(false);
        setEndDirty(false);
        setBodyDirty(false);
        setOnlineMeetingDirty(false);

        if (EventToEdit) {
            setSelectedSourceID(EventToEdit.SourceID);
            setSubject(EventToEdit.Subject);
            setIsAllDay(EventToEdit.IsAllDay);
            if (EventToEdit.IsAllDay) {
                const startKey =
                    ExtractAllDayCivilDateKey(EventToEdit.StartIso) ??
                    FormatCalendarDateKey(new Date(EventToEdit.StartIso));
                const exclEndKey = ExtractAllDayCivilDateKey(EventToEdit.EndIso);
                const inclusiveEnd =
                    exclEndKey && exclEndKey > startKey ? AddCalendarDays(exclEndKey, -1) : startKey;
                setStartDateStr(startKey);
                setEndDateStr(inclusiveEnd);
                setStartTimeStr('09:00');
                setEndTimeStr('10:00');
            } else {
                const s = new Date(EventToEdit.StartIso);
                const e = new Date(EventToEdit.EndIso);
                setStartDateStr(FormatCalendarDateKey(s));
                setEndDateStr(FormatCalendarDateKey(e));
                setStartTimeStr(formatHHMM(s));
                setEndTimeStr(formatHHMM(e));
            }
            setLocation(EventToEdit.Location ?? '');
            setIsOnlineMeeting(Boolean(EventToEdit.OnlineMeetingUrl));
            setBody(EventToEdit.Body ?? '');
        } else {
            const defSrc =
                editableSources.find((s) => s.IsPrimary) ?? editableSources[0] ?? Sources[0];
            const dateKey = DefaultDateKey ?? FormatCalendarDateKey(new Date());
            setSelectedSourceID(defSrc?.SourceID ?? '');
            setSubject('');
            setStartDateStr(dateKey);
            setEndDateStr(dateKey);
            setStartTimeStr(DEFAULT_START_TIME);
            setEndTimeStr(DEFAULT_END_TIME);
            setIsAllDay(false);
            setLocation('');
            setIsOnlineMeeting(Boolean(defSrc?.Capabilities.SupportsOnlineMeetingCreation));
            setBody('');
        }
        // Intentionally initialized once per modal-open + EventToEdit identity so background
        // Sources refreshes never wipe unsaved edits or dirty flags.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [Visible, EventToEdit?.ID, DefaultDateKey]);

    const activeSource = useMemo(() => {
        if (selectedSourceID) {
            return Sources.find((s) => s.SourceID === selectedSourceID) ?? null;
        }
        return editableSources[0] ?? Sources[0] ?? null;
    }, [Sources, editableSources, selectedSourceID]);
    const isSelectedSourceMissing = Boolean(selectedSourceID && !activeSource);
    const vis = useMemo(
        () => ResolveCalendarFeatureVisibility(activeSource, EventToEdit ?? undefined),
        [activeSource, EventToEdit],
    );

    const draftInterval = useMemo<{ StartIso: string; EndIso: string } | null>(() => {
        if (EventToEdit && !startDirty && !endDirty) {
            return { StartIso: EventToEdit.StartIso, EndIso: EventToEdit.EndIso };
        }
        if (isAllDay) {
            if (!isValidStrictCivilDate(startDateStr) || !isValidStrictCivilDate(endDateStr)) {
                return null;
            }
            if (endDateStr < startDateStr) return null;
            const s = new Date(`${startDateStr}T00:00:00.000Z`);
            const e = new Date(`${AddCalendarDays(endDateStr, 1)}T00:00:00.000Z`);
            if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return null;
            return { StartIso: s.toISOString(), EndIso: e.toISOString() };
        }

        let startIso: string;
        if (EventToEdit && !EventToEdit.IsAllDay && !startDirty) {
            startIso = EventToEdit.StartIso;
        } else {
            if (!isValidStrictCivilDate(startDateStr) || !isValidStrictHHMM(startTimeStr)) return null;
            const s = new Date(`${startDateStr}T${startTimeStr}:00`);
            if (Number.isNaN(s.getTime())) return null;
            startIso = s.toISOString();
        }

        let endIso: string;
        if (EventToEdit && !EventToEdit.IsAllDay && !endDirty) {
            endIso = EventToEdit.EndIso;
        } else {
            if (!isValidStrictCivilDate(endDateStr) || !isValidStrictHHMM(endTimeStr)) return null;
            const e = new Date(`${endDateStr}T${endTimeStr}:00`);
            if (Number.isNaN(e.getTime())) return null;
            endIso = e.toISOString();
        }

        if (Date.parse(endIso) <= Date.parse(startIso)) return null;
        return { StartIso: startIso, EndIso: endIso };
    }, [EventToEdit, startDirty, endDirty, startDateStr, endDateStr, startTimeStr, endTimeStr, isAllDay]);

    const liveConflicts = useMemo(() => {
        if (!draftInterval) return null;
        const blockingIds = new Set(Sources.filter((s) => s.BlocksAvailability).map((s) => s.SourceID));
        return DetectEventConflicts(
            {
                StartIso: draftInterval.StartIso,
                EndIso: draftInterval.EndIso,
                IsAllDay: isAllDay,
                TimeZone: ResolveDeviceTimeZone(),
                ExcludeEventID: EventToEdit?.ID,
                BlockingSourceIDs: blockingIds.size > 0 ? blockingIds : undefined,
            },
            ExistingEvents,
        );
    }, [draftInterval, isAllDay, Sources, ExistingEvents, EventToEdit]);

    const suggestedSlots = useMemo(() => {
        if (!draftInterval || !liveConflicts?.HasBlockingConflict || isAllDay) return [];
        const tz = ResolveDeviceTimeZone();
        const startMs = Date.parse(draftInterval.StartIso);
        const endMs = Date.parse(draftInterval.EndIso);
        const durationMin = Math.max(15, Math.round((endMs - startMs) / 60_000));
        const blockingIds = new Set(Sources.filter((s) => s.BlocksAvailability).map((s) => s.SourceID));
        const busy: CalendarFreeBusyInterval[] = [];
        for (const evt of ExistingEvents) {
            if (evt.IsCancelled || evt.ResponseStatus === 'Declined') continue;
            if (EventToEdit && evt.ID === EventToEdit.ID) continue;
            if (blockingIds.size > 0 && !blockingIds.has(evt.SourceID)) continue;
            if (evt.IsAllDay && evt.ShowAs !== 'busy' && evt.ShowAs !== 'oof') continue;
            const bounds = ResolveEventEffectiveBoundsMs(evt, tz);
            if (!bounds) continue;
            busy.push({
                SourceID: evt.SourceID,
                SourceLabel: evt.ProviderLabel,
                StartIso: new Date(bounds.StartMs).toISOString(),
                EndIso: new Date(bounds.EndMs).toISOString(),
                Status: evt.ShowAs,
                Subject: evt.Subject,
                EventID: evt.ID,
            });
        }
        const windowEndHorizonIso = new Date(startMs + SUGGEST_HORIZON_DAYS * MS_PER_DAY).toISOString();
        const horizonCovered =
            !LoadedWindowStartIso ||
            !LoadedWindowEndIso ||
            (startMs >= Date.parse(LoadedWindowStartIso) &&
                Date.parse(windowEndHorizonIso) <= Date.parse(LoadedWindowEndIso));
        return ComputeSuggestedTimeSlots({
            WindowStartIso: draftInterval.StartIso,
            WindowEndIso: windowEndHorizonIso,
            BusyIntervals: busy,
            DurationMinutes: durationMin,
            MaxSlots: 3,
            AllSourcesComplete: AllSourcesComplete && horizonCovered,
            TimeZone: tz,
        });
    }, [draftInterval, liveConflicts, isAllDay, Sources, ExistingEvents, EventToEdit, AllSourcesComplete, LoadedWindowStartIso, LoadedWindowEndIso]);

    if (!Visible) return null;

    const isEdit = Boolean(EventToEdit);

    const handleSubmit = async () => {
        if (submitting) return;
        if (isSelectedSourceMissing || !activeSource) {
            setErrorMessage('Selected calendar is no longer available — please choose another calendar.');
            return;
        }
        const cleanSubject = subject.trim();
        if (!cleanSubject) {
            setErrorMessage('Please enter a meeting title.');
            return;
        }
        if (!draftInterval || Date.parse(draftInterval.EndIso) <= Date.parse(draftInterval.StartIso)) {
            setErrorMessage('End time must be after start time.');
            return;
        }

        const draft: CalendarEventDraftInput = {
            ExistingEventID: EventToEdit?.ID,
            ExternalEventID: EventToEdit?.ExternalEventID,
            SourceID: activeSource.SourceID,
            AccountID: activeSource.AccountID,
            CalendarID: activeSource.CalendarID,
            Subject: cleanSubject,
            Body: !isEdit ? (body.trim() || undefined) : bodyDirty ? body : undefined,
            BodyIsHTML: false,
            BodyChanged: !isEdit || bodyDirty,
            StartIso: draftInterval.StartIso,
            EndIso: draftInterval.EndIso,
            TimeZone: ResolveDeviceTimeZone(),
            IsAllDay: isAllDay,
            Location: location.trim() || undefined,
            AttendeesChanged: false,
            IsOnlineMeeting:
                !isEdit || onlineMeetingDirty
                    ? isOnlineMeeting && activeSource.Capabilities.SupportsOnlineMeetingCreation
                    : undefined,
            IsOnlineMeetingChanged: !isEdit || onlineMeetingDirty,
        };

        const activeSubmitToken = ++submitTokenRef.current;
        setSubmitting(true);
        setErrorMessage(null);
        try {
            const res = await OnSubmit(draft);
            if (activeSubmitToken !== submitTokenRef.current) return;
            if (res.Success) {
                OnClose();
            } else {
                setErrorMessage(res.Error ?? 'Unable to save calendar event.');
            }
        } catch (err) {
            if (activeSubmitToken !== submitTokenRef.current) return;
            setErrorMessage(err instanceof Error ? err.message : 'Unable to save calendar event.');
        } finally {
            if (activeSubmitToken === submitTokenRef.current) {
                setSubmitting(false);
            }
        }
    };

    return (
        <LockAwareModal
            visible={Visible}
            transparent
            animationType="slide"
            onRequestClose={OnClose}
            testID="mobile-create-event-modal"
        >
            <View style={styles.backdrop}>
                <Pressable style={styles.scrim} onPress={OnClose} accessibilityRole="button" accessibilityLabel="Close modal" />
                <View style={styles.card}>
                    <View style={styles.header}>
                        <Text style={styles.headerTitle}>
                            {isEdit ? 'Edit Event' : 'New Calendar Event'}
                        </Text>
                        <Pressable
                            testID="create-event-close-btn"
                            onPress={OnClose}
                            style={styles.closeBtn}
                            accessibilityRole="button"
                            accessibilityLabel="Close"
                        >
                            <Icons.X size={18} color={Colors.ink2} />
                        </Pressable>
                    </View>

                    <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
                        {/* Source Selector Pills */}
                        {editableSources.length > 0 ? (
                            <View style={styles.field}>
                                <Text style={styles.label}>CALENDAR</Text>
                                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                                    <View style={styles.sourceRow}>
                                        {editableSources.map((src) => {
                                            const active = src.SourceID === activeSource?.SourceID;
                                            return (
                                                <Pressable
                                                    key={src.SourceID}
                                                    disabled={isEdit}
                                                    testID={`create-event-source-${src.CalendarID}`}
                                                    onPress={() => {
                                                        setSelectedSourceID(src.SourceID);
                                                        setIsOnlineMeeting(
                                                            src.Capabilities.SupportsOnlineMeetingCreation,
                                                        );
                                                    }}
                                                    style={[
                                                        styles.sourceChip,
                                                        active && styles.sourceChipActive,
                                                    ]}
                                                >
                                                    <Text
                                                        style={[
                                                            styles.sourceChipText,
                                                            active && styles.sourceChipTextActive,
                                                        ]}
                                                    >
                                                        {src.DisplayName}
                                                    </Text>
                                                </Pressable>
                                            );
                                        })}
                                    </View>
                                </ScrollView>
                            </View>
                        ) : null}

                        {/* Title */}
                        <View style={styles.field}>
                            <Text style={styles.label}>TITLE</Text>
                            <TextInput
                                testID="create-event-title-input"
                                value={subject}
                                onChangeText={setSubject}
                                placeholder="e.g., Lyon Pavilion Final Sign-Off"
                                placeholderTextColor={Colors.ink3}
                                style={styles.input}
                            />
                        </View>

                        {/* All Day Switch */}
                        <View style={styles.switchRow}>
                            <Text style={styles.switchLabel}>All-day event</Text>
                            <OptionAToggle
                                testID="create-event-allday-switch"
                                value={isAllDay}
                                onValueChange={(next) => { setIsAllDay(next); setStartDirty(true); setEndDirty(true); }}
                                Colors={Colors}
                            />
                        </View>

                        {/* Start / End Civil Dates */}
                        <View style={styles.gridRow}>
                            <View style={styles.gridCol}>
                                <Text style={styles.label}>START DATE</Text>
                                <TextInput
                                    testID="create-event-start-date-input"
                                    value={startDateStr}
                                    onChangeText={(val) => {
                                        setStartDateStr(val);
                                        setStartDirty(true);
                                    }}
                                    placeholder="YYYY-MM-DD"
                                    placeholderTextColor={Colors.ink3}
                                    style={styles.input}
                                />
                            </View>
                            <View style={styles.gridCol}>
                                <Text style={styles.label}>END DATE</Text>
                                <TextInput
                                    testID="create-event-end-date-input"
                                    value={endDateStr}
                                    onChangeText={(val) => { setEndDateStr(val); setEndDirty(true); }}
                                    placeholder="YYYY-MM-DD"
                                    placeholderTextColor={Colors.ink3}
                                    style={styles.input}
                                />
                            </View>
                        </View>

                        {!isAllDay ? (
                            <View style={styles.gridRow}>
                                <View style={styles.gridCol}>
                                    <Text style={styles.label}>START TIME</Text>
                                    <TextInput
                                        testID="create-event-start-time-input"
                                        value={startTimeStr}
                                        onChangeText={(val) => { setStartTimeStr(val); setStartDirty(true); }}
                                        placeholder="14:00"
                                        placeholderTextColor={Colors.ink3}
                                        style={styles.input}
                                    />
                                </View>
                                <View style={styles.gridCol}>
                                    <Text style={styles.label}>END TIME</Text>
                                    <TextInput
                                        testID="create-event-end-time-input"
                                        value={endTimeStr}
                                        onChangeText={(val) => { setEndTimeStr(val); setEndDirty(true); }}
                                        placeholder="14:45"
                                        placeholderTextColor={Colors.ink3}
                                        style={styles.input}
                                    />
                                </View>
                            </View>
                        ) : null}

                        {/* Live Conflict Banner + 1-Tap Open Slot Suggestions */}
                        {liveConflicts?.HasBlockingConflict ? (
                            <View style={styles.conflictBox} testID="create-event-conflict-alert">
                                <View style={styles.conflictHead}>
                                    <Icons.AlertTriangle size={14} color={Colors.warn} />
                                    <Text style={styles.conflictTitle}>
                                        Conflicts with {liveConflicts.Conflicts[0]?.Subject || 'existing event'}
                                    </Text>
                                </View>
                                {suggestedSlots.length > 0 ? (
                                    <View style={styles.slotsRow}>
                                        {suggestedSlots.map((slot) => (
                                            <Pressable
                                                key={slot.StartIso}
                                                testID={`create-event-slot-${slot.StartIso}`}
                                                onPress={() => {
                                                    const s = new Date(slot.StartIso);
                                                    const e = new Date(slot.EndIso);
                                                    setStartDateStr(FormatCalendarDateKey(s));
                                                    setEndDateStr(FormatCalendarDateKey(e));
                                                    setStartTimeStr(formatHHMM(s));
                                                    setEndTimeStr(formatHHMM(e));
                                                    setStartDirty(true);
                                                    setEndDirty(true);
                                                }}
                                                style={styles.slotChip}
                                            >
                                                <Text style={styles.slotChipText}>{slot.Label}</Text>
                                            </Pressable>
                                        ))}
                                    </View>
                                ) : null}
                            </View>
                        ) : null}

                        {/* Capability-gated Teams / Meet Switch */}
                        {vis.ShowOnlineMeetingToggle ? (
                            <View style={styles.switchRow} testID="create-event-online-row">
                                <Text style={styles.switchLabel}>{vis.OnlineMeetingToggleLabel}</Text>
                                <OptionAToggle
                                    testID="create-event-online-switch"
                                    value={isOnlineMeeting}
                                    onValueChange={(next) => {
                                        setIsOnlineMeeting(next);
                                        setOnlineMeetingDirty(true);
                                    }}
                                    Colors={Colors}
                                />
                            </View>
                        ) : null}

                        {/* Location */}
                        <View style={styles.field}>
                            <Text style={styles.label}>
                                {vis.ShowRoomSelector ? 'LOCATION OR ROOM' : 'LOCATION'}
                            </Text>
                            <TextInput
                                testID="create-event-location-input"
                                value={location}
                                onChangeText={setLocation}
                                placeholder="Conference room or address"
                                placeholderTextColor={Colors.ink3}
                                style={styles.input}
                            />
                        </View>

                        {/* Notes */}
                        <View style={styles.field}>
                            <Text style={styles.label}>NOTES</Text>
                            <TextInput
                                testID="create-event-notes-input"
                                value={body}
                                onChangeText={(val) => {
                                    setBody(val);
                                    setBodyDirty(true);
                                }}
                                multiline
                                placeholder="Agenda items, preparation notes..."
                                placeholderTextColor={Colors.ink3}
                                style={[styles.input, styles.textarea]}
                            />
                        </View>

                        {isSelectedSourceMissing ? (
                            <Text style={styles.errorText} testID="create-event-source-missing">
                                Selected calendar is no longer available — please choose another calendar.
                            </Text>
                        ) : null}
                        {errorMessage ? (
                            <Text style={styles.errorText} testID="create-event-error">
                                {errorMessage}
                            </Text>
                        ) : null}
                    </ScrollView>

                    {/* Footer — Primary Action Button ALWAYS leftmost */}
                    <View style={styles.footer} testID="calendar-create-footer">
                        <Pressable
                            testID="create-event-submit-btn"
                            disabled={submitting || !activeSource || !vis.CanCreateEvent}
                            accessibilityRole="button"
                            onPress={() => void handleSubmit()}
                            style={[
                                styles.btn,
                                styles.btnPrimary,
                                (submitting || !activeSource || !vis.CanCreateEvent) && styles.btnDisabled,
                            ]}
                        >
                            <Text style={styles.btnPrimaryText}>
                                {submitting ? 'Saving…' : isEdit ? 'Save Changes' : 'Create Event'}
                            </Text>
                        </Pressable>
                        <Pressable
                            testID="create-event-cancel-btn"
                            accessibilityRole="button"
                            onPress={OnClose}
                            style={[styles.btn, styles.btnSecondary]}
                        >
                            <Text style={styles.btnSecondaryText}>Cancel</Text>
                        </Pressable>
                    </View>
                </View>
            </View>
        </LockAwareModal>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        backdrop: {
            flex: 1,
            justifyContent: 'flex-end',
            position: 'relative',
        },
        scrim: {
            ...StyleSheet.absoluteFillObject,
            backgroundColor: Colors.ink,
            opacity: 0.42,
        },
        card: {
            zIndex: 2,
            backgroundColor: Colors.surface,
            borderTopLeftRadius: Radius.xl,
            borderTopRightRadius: Radius.xl,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            maxHeight: '90%',
        },
        header: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingHorizontal: Spacing.lg,
            paddingVertical: Spacing.md,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line2,
        },
        headerTitle: { fontSize: 17, fontWeight: Type.bold, color: Colors.ink },
        closeBtn: {
            width: 32,
            height: 32,
            borderRadius: 16,
            backgroundColor: Colors.surface2,
            alignItems: 'center',
            justifyContent: 'center',
        },
        body: { maxHeight: 500 },
        bodyContent: { padding: Spacing.lg, gap: Spacing.md },
        field: { gap: 6 },
        label: {
            fontSize: 11,
            fontWeight: Type.semibold,
            color: Colors.ink3,
            letterSpacing: 0.5,
        },
        input: {
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line3,
            borderRadius: Radius.md,
            paddingHorizontal: Spacing.md,
            paddingVertical: 10,
            fontSize: 14.5,
            color: Colors.ink,
        },
        textarea: { minHeight: 76, textAlignVertical: 'top' },
        sourceRow: { flexDirection: 'row', gap: Spacing.xs },
        sourceChip: {
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        sourceChipActive: { backgroundColor: Colors.brandSoft, borderColor: Colors.brand },
        sourceChipText: { fontSize: 12.5, fontWeight: Type.medium, color: Colors.ink2 },
        sourceChipTextActive: { color: Colors.brand, fontWeight: Type.semibold },
        switchRow: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingVertical: 4,
        },
        switchLabel: { fontSize: 14, fontWeight: Type.medium, color: Colors.ink },
        gridRow: { flexDirection: 'row', gap: Spacing.sm },
        gridCol: { flex: 1, gap: 6 },
        conflictBox: {
            backgroundColor: Colors.warnSoft,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.warn,
            borderRadius: Radius.md,
            padding: Spacing.sm,
            gap: Spacing.xs,
        },
        conflictHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
        conflictTitle: { fontSize: 13, fontWeight: Type.semibold, color: Colors.warn, flex: 1 },
        slotsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
        slotChip: {
            paddingHorizontal: 9,
            paddingVertical: 5,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.warn,
        },
        slotChipText: { fontSize: 12, fontWeight: Type.medium, color: Colors.ink },
        errorText: { fontSize: 13, color: Colors.danger },
        footer: {
            flexDirection: 'row',
            gap: Spacing.sm,
            paddingHorizontal: Spacing.lg,
            paddingVertical: Spacing.md,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: Colors.line2,
        },
        btn: {
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            paddingVertical: 12,
            borderRadius: Radius.md,
        },
        btnPrimary: { backgroundColor: Colors.brand },
        btnPrimaryText: { color: Colors.inverse, fontSize: 14, fontWeight: Type.semibold },
        btnSecondary: {
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line3,
        },
        btnSecondaryText: { color: Colors.ink, fontSize: 14, fontWeight: Type.semibold },
        btnDisabled: { opacity: 0.45 },
    });
