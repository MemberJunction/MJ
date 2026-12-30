/**
 * @fileoverview Option A native bottom sheet for Calendar Event Meeting Prep Dossier.
 * Displays civil-date / local-time schedule, live cross-calendar conflict warning,
 * 1-tap Join Meeting (strict `https:` validation), capability-gated Edit / Cancel / RSVP
 * with rollback error banner, attendees, linked MJ records, and related Inbox threads.
 * Primary Action Button is ALWAYS leftmost. Zero hardcoded colors.
 */

import { useEffect, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { UUIDsEqual } from '@memberjunction/global';
import { LockAwareModal } from '@/auth/LockAwareModal';
import {
    AddCalendarDays,
    ExtractAllDayCivilDateKey,
    FormatJoinMeetingButtonLabel,
    ParseCalendarDateKey,
    ResolveCalendarFeatureVisibility,
    ValidateSafeMeetingJoinUrl,
    type CalendarEventDossierModel,
    type CalendarEventModel,
    type CalendarRsvpAction,
    type CalendarSourceSummary,
} from '@memberjunction/inbox-core/calendar';
import { Icons } from '@/components/Icon';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';

export interface MobileCalendarEventSheetProps {
    readonly Visible: boolean;
    readonly Event: CalendarEventModel | null;
    readonly Source: CalendarSourceSummary | null;
    readonly Dossier: CalendarEventDossierModel | null;
    readonly DossierLoading?: boolean;
    readonly IsRsvpPending?: boolean;
    readonly RsvpError?: string | null;
    readonly IsCancelling?: boolean;
    readonly CancelError?: string | null;
    readonly OnClose: () => void;
    readonly OnJoinMeeting?: (url: string, event: CalendarEventModel) => void;
    readonly OnEditEvent?: (event: CalendarEventModel) => void;
    readonly OnCancelEvent?: (event: CalendarEventModel) => void;
    readonly OnRespondToEvent?: (event: CalendarEventModel, action: CalendarRsvpAction) => void;
    readonly OnOpenRecord?: (entityName: string, recordID: string) => void;
    readonly OnOpenThread?: (threadID: string) => void;
}

const RSVP_BUTTONS: ReadonlyArray<{
    readonly Action: CalendarRsvpAction;
    readonly MatchStatus: CalendarEventModel['ResponseStatus'];
    readonly Label: string;
    readonly Slug: string;
}> = [
    { Action: 'Accept', MatchStatus: 'Accepted', Label: 'Accept', Slug: 'accept' },
    { Action: 'TentativelyAccept', MatchStatus: 'Tentative', Label: 'Tentative', Slug: 'tentative' },
    { Action: 'Decline', MatchStatus: 'Declined', Label: 'Decline', Slug: 'decline' },
];

export function FormatMobileEventSchedule(event: CalendarEventModel): string {
    if (event.IsAllDay) {
        const startKey = ExtractAllDayCivilDateKey(event.StartIso);
        const endKey = ExtractAllDayCivilDateKey(event.EndIso);
        if (startKey) {
            const startStr = ParseCalendarDateKey(startKey).toLocaleDateString('en-US', {
                weekday: 'short',
                month: 'short',
                day: 'numeric',
            });
            if (endKey && endKey > startKey) {
                const inclusiveEndKey = AddCalendarDays(endKey, -1);
                if (inclusiveEndKey > startKey) {
                    const endStr = ParseCalendarDateKey(inclusiveEndKey).toLocaleDateString('en-US', {
                        month: 'short',
                        day: 'numeric',
                    });
                    return `${startStr} – ${endStr} · All Day`;
                }
            }
            return `${startStr} · All Day`;
        }
        return 'All Day';
    }
    const start = new Date(event.StartIso);
    const end = new Date(event.EndIso);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return '';
    const dayLabel = start.toLocaleDateString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
    });
    const startClock = start.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    const endClock = end.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    return `${dayLabel} · ${startClock} – ${endClock}`;
}

export function MobileCalendarEventSheet({
    Visible,
    Event,
    Source,
    Dossier,
    DossierLoading = false,
    IsRsvpPending = false,
    RsvpError = null,
    IsCancelling = false,
    CancelError = null,
    OnClose,
    OnJoinMeeting,
    OnEditEvent,
    OnCancelEvent,
    OnRespondToEvent,
    OnOpenRecord,
    OnOpenThread,
}: MobileCalendarEventSheetProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);

    const [confirmingCancel, setConfirmingCancel] = useState<boolean>(false);
    useEffect(() => {
        setConfirmingCancel(false);
    }, [Visible, Event?.ID]);

    if (!Visible || !Event) return null;

    // Gate the entire dossier strictly on matching event identity (M3)
    const matchedDossier = Dossier && UUIDsEqual(Dossier.Event.ID, Event.ID) ? Dossier : null;
    const authoritative = matchedDossier ? matchedDossier.Event : Event;
    const vis = ResolveCalendarFeatureVisibility(Source, authoritative);
    const safeJoinUrl = ValidateSafeMeetingJoinUrl(authoritative.OnlineMeetingUrl);
    const isEffectivelyPrivate = Boolean(authoritative.IsPrivate || Event.IsPrivate);
    const canEditSafely =
        vis.CanEditEvent &&
        Boolean(OnEditEvent) &&
        !isEffectivelyPrivate &&
        authoritative.IsEditableComplete !== false;
    const conflicts = matchedDossier?.Conflicts ?? [];
    const linkedRecords = matchedDossier?.LinkedRecords ?? [];
    const relatedThreads = matchedDossier?.RelatedThreads ?? [];

    const handleJoin = () => {
        if (!safeJoinUrl) return;
        if (OnJoinMeeting) {
            OnJoinMeeting(safeJoinUrl, authoritative);
        } else {
            void Linking.openURL(safeJoinUrl);
        }
    };

    return (
        <LockAwareModal
            visible={Visible}
            transparent
            animationType="slide"
            onRequestClose={OnClose}
            testID="mobile-calendar-event-sheet-modal"
        >
            <View style={styles.backdrop}>
                <Pressable style={styles.backdropDismiss} onPress={OnClose} accessibilityLabel="Close event details" />
                <View style={styles.sheet} testID="mobile-calendar-event-sheet">
                    <View style={styles.handle} />
                    <View style={styles.headerRow}>
                        <View style={styles.headerTextWrap}>
                            <Text style={styles.kicker}>
                                {authoritative.ProviderLabel.toUpperCase()}
                                {authoritative.IsPrivate ? ' · PRIVATE' : ''}
                            </Text>
                            <Text style={styles.title} numberOfLines={2}>
                                {authoritative.Subject}
                            </Text>
                            <Text style={styles.schedule}>{FormatMobileEventSchedule(authoritative)}</Text>
                        </View>
                        <Pressable
                            testID="calendar-sheet-close-btn"
                            onPress={OnClose}
                            style={styles.closeBtn}
                            accessibilityRole="button"
                            accessibilityLabel="Close"
                        >
                            <Icons.X size={18} color={Colors.ink2} />
                        </Pressable>
                    </View>

                    <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
                        {/* Primary Action Row — Primary Action Button ALWAYS leftmost */}
                        <View style={styles.primaryActionsRow}>
                            {safeJoinUrl ? (
                                <Pressable
                                    testID="calendar-sheet-join-btn"
                                    accessibilityRole="button"
                                    onPress={handleJoin}
                                    style={[styles.btn, styles.btnPrimary]}
                                >
                                    <Icons.Video size={15} color={Colors.inverse} />
                                    <Text style={styles.btnPrimaryText}>
                                        {FormatJoinMeetingButtonLabel(authoritative.OnlineMeetingProvider)}
                                    </Text>
                                </Pressable>
                            ) : null}

                            {canEditSafely ? (
                                <Pressable
                                    testID="calendar-sheet-edit-btn"
                                    accessibilityRole="button"
                                    disabled={DossierLoading}
                                    onPress={() => OnEditEvent?.(authoritative)}
                                    style={[
                                        styles.btn,
                                        safeJoinUrl ? styles.btnSecondary : styles.btnPrimary,
                                        DossierLoading && styles.btnDisabled,
                                    ]}
                                >
                                    <Icons.Edit
                                        size={14}
                                        color={safeJoinUrl ? Colors.ink : Colors.inverse}
                                    />
                                    <Text
                                        style={
                                            safeJoinUrl ? styles.btnSecondaryText : styles.btnPrimaryText
                                        }
                                    >
                                        {DossierLoading ? 'Loading…' : 'Edit Event'}
                                    </Text>
                                </Pressable>
                            ) : null}

                            {vis.CanCancelEvent && OnCancelEvent && !confirmingCancel ? (
                                <Pressable
                                    testID="calendar-sheet-cancel-btn"
                                    accessibilityRole="button"
                                    disabled={IsCancelling}
                                    onPress={() => setConfirmingCancel(true)}
                                    style={[styles.btn, styles.btnDanger, IsCancelling && styles.btnDisabled]}
                                >
                                    <Text style={styles.btnDangerText}>Cancel</Text>
                                </Pressable>
                            ) : null}
                        </View>

                        {confirmingCancel && OnCancelEvent ? (
                            <View style={styles.cancelConfirmCard} testID="calendar-sheet-cancel-confirm">
                                <Text style={styles.cancelConfirmText}>
                                    Cancel this meeting for all attendees?
                                </Text>
                                <View style={styles.primaryActionsRow}>
                                    <Pressable
                                        testID="calendar-sheet-cancel-confirm-btn"
                                        accessibilityRole="button"
                                        disabled={IsCancelling}
                                        onPress={() => OnCancelEvent(authoritative)}
                                        style={[styles.btn, styles.btnDanger, IsCancelling && styles.btnDisabled]}
                                    >
                                        <Text style={styles.btnDangerText}>
                                            {IsCancelling ? 'Cancelling…' : 'Confirm Cancel'}
                                        </Text>
                                    </Pressable>
                                    <Pressable
                                        testID="calendar-sheet-cancel-keep-btn"
                                        accessibilityRole="button"
                                        disabled={IsCancelling}
                                        onPress={() => setConfirmingCancel(false)}
                                        style={[styles.btn, styles.btnSecondary]}
                                    >
                                        <Text style={styles.btnSecondaryText}>Keep Event</Text>
                                    </Pressable>
                                </View>
                            </View>
                        ) : null}

                        {CancelError ? (
                            <Text style={styles.errorText} testID="calendar-sheet-cancel-error">
                                {CancelError}
                            </Text>
                        ) : null}

                        {/* Capability-gated RSVP Bar */}
                        {vis.CanRespondRSVP && OnRespondToEvent ? (
                            <View style={styles.section} testID="calendar-sheet-rsvp-bar">
                                <Text style={styles.sectionLabel}>YOUR RESPONSE</Text>
                                <View style={styles.rsvpRow}>
                                    {RSVP_BUTTONS.map((opt) => {
                                        const selected = authoritative.ResponseStatus === opt.MatchStatus;
                                        return (
                                            <Pressable
                                                key={opt.Action}
                                                testID={`calendar-sheet-rsvp-${opt.Slug}`}
                                                disabled={IsRsvpPending}
                                                accessibilityRole="button"
                                                accessibilityState={{ selected }}
                                                onPress={() => OnRespondToEvent(authoritative, opt.Action)}
                                                style={[
                                                    styles.rsvpBtn,
                                                    selected && styles.rsvpBtnActive,
                                                    IsRsvpPending && styles.btnDisabled,
                                                ]}
                                            >
                                                <Text
                                                    style={[
                                                        styles.rsvpBtnText,
                                                        selected && styles.rsvpBtnTextActive,
                                                    ]}
                                                >
                                                    {opt.Label}
                                                </Text>
                                            </Pressable>
                                        );
                                    })}
                                </View>
                                {RsvpError ? (
                                    <Text style={styles.errorText} testID="calendar-sheet-rsvp-error">
                                        {RsvpError}
                                    </Text>
                                ) : null}
                            </View>
                        ) : null}

                        {/* Live Conflict Warning */}
                        {conflicts.length > 0 ? (
                            <View style={styles.conflictBox} testID="calendar-sheet-conflict-banner">
                                <Icons.AlertTriangle size={15} color={Colors.warn} />
                                <View style={styles.conflictTextWrap}>
                                    <Text style={styles.conflictTitle}>
                                        Conflicts with {conflicts[0]?.Subject || 'another meeting'}
                                        {conflicts.length > 1 ? ` (+${conflicts.length - 1} more)` : ''}
                                    </Text>
                                </View>
                            </View>
                        ) : null}

                        {/* Location & Notes */}
                        {authoritative.Location ? (
                            <View style={styles.metaRow}>
                                <Icons.MapPin size={14} color={Colors.ink3} />
                                <Text style={styles.metaText}>{authoritative.Location}</Text>
                            </View>
                        ) : null}

                        {authoritative.Body ? (
                            <View style={styles.section}>
                                <Text style={styles.sectionLabel}>AGENDA & NOTES</Text>
                                <Text style={styles.notesText}>{authoritative.Body}</Text>
                            </View>
                        ) : null}

                        {/* Attendees */}
                        {authoritative.Attendees.length > 0 ? (
                            <View style={styles.section}>
                                <Text style={styles.sectionLabel}>
                                    ATTENDEES ({authoritative.Attendees.length})
                                </Text>
                                {authoritative.Attendees.map((att) => (
                                    <View key={att.Email} style={styles.attendeeRow}>
                                        <View style={styles.attendeeLeft}>
                                            <Text style={styles.attendeeName}>
                                                {att.DisplayName || att.Email}
                                            </Text>
                                            {att.DisplayName ? (
                                                <Text style={styles.attendeeEmail}>{att.Email}</Text>
                                            ) : null}
                                        </View>
                                        <View style={styles.statusPill}>
                                            <Text style={styles.statusPillText}>{att.Response}</Text>
                                        </View>
                                    </View>
                                ))}
                            </View>
                        ) : null}

                        {/* Connected MJ Records */}
                        {linkedRecords.length > 0 ? (
                            <View style={styles.section} testID="calendar-sheet-linked-records">
                                <Text style={styles.sectionLabel}>CONNECTED RECORDS</Text>
                                <View style={styles.pillsWrap}>
                                    {linkedRecords.map((rec) => (
                                        <Pressable
                                            key={`${rec.EntityName}:${rec.RecordID}`}
                                            accessibilityRole="button"
                                            onPress={() => OnOpenRecord?.(rec.EntityName, rec.RecordID)}
                                            style={styles.recordPill}
                                        >
                                            <Icons.Database size={12} color={Colors.brand} />
                                            <Text style={styles.recordPillText} numberOfLines={1}>
                                                {rec.DisplayName}
                                            </Text>
                                        </Pressable>
                                    ))}
                                </View>
                            </View>
                        ) : null}

                        {/* Related Inbox Threads */}
                        {relatedThreads.length > 0 ? (
                            <View style={styles.section} testID="calendar-sheet-related-threads">
                                <Text style={styles.sectionLabel}>RELATED INBOX THREADS</Text>
                                {relatedThreads.map((th) => (
                                    <Pressable
                                        key={th.ThreadID}
                                        accessibilityRole="button"
                                        onPress={() => OnOpenThread?.(th.ThreadID)}
                                        style={styles.threadCard}
                                    >
                                        <Text style={styles.threadSubject} numberOfLines={1}>
                                            {th.Subject}
                                        </Text>
                                        <Text style={styles.threadSnippet} numberOfLines={1}>
                                            {th.ParticipantSummary} · {th.Snippet}
                                        </Text>
                                    </Pressable>
                                ))}
                            </View>
                        ) : null}
                    </ScrollView>
                </View>
            </View>
        </LockAwareModal>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        backdrop: {
            flex: 1,
            backgroundColor: Colors.surface2,
            justifyContent: 'flex-end',
        },
        backdropDismiss: { flex: 1 },
        sheet: {
            backgroundColor: Colors.surface,
            borderTopLeftRadius: Radius.xl,
            borderTopRightRadius: Radius.xl,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            maxHeight: '85%',
            paddingBottom: Spacing.xl,
        },
        handle: {
            width: 38,
            height: 4,
            borderRadius: 2,
            backgroundColor: Colors.line3,
            alignSelf: 'center',
            marginTop: Spacing.sm,
            marginBottom: Spacing.xs,
        },
        headerRow: {
            flexDirection: 'row',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            paddingHorizontal: Spacing.lg,
            paddingVertical: Spacing.sm,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line2,
            gap: Spacing.sm,
        },
        headerTextWrap: { flex: 1, gap: 3 },
        kicker: {
            fontSize: 10.5,
            fontWeight: Type.semibold,
            color: Colors.brand,
            letterSpacing: 0.5,
        },
        title: { fontSize: 18, fontWeight: Type.bold, color: Colors.ink, lineHeight: 23 },
        schedule: { fontSize: 13, color: Colors.ink2 },
        closeBtn: {
            width: 32,
            height: 32,
            borderRadius: 16,
            backgroundColor: Colors.surface2,
            alignItems: 'center',
            justifyContent: 'center',
        },
        body: { maxHeight: 520 },
        bodyContent: { padding: Spacing.lg, gap: Spacing.md },
        primaryActionsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm },
        btn: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            paddingHorizontal: Spacing.md,
            paddingVertical: 10,
            borderRadius: Radius.md,
            gap: 6,
        },
        btnPrimary: { backgroundColor: Colors.brand },
        btnPrimaryText: { color: Colors.inverse, fontSize: 13.5, fontWeight: Type.semibold },
        btnSecondary: {
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line3,
        },
        btnSecondaryText: { color: Colors.ink, fontSize: 13.5, fontWeight: Type.semibold },
        btnDanger: {
            backgroundColor: Colors.dangerSoft,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.danger,
        },
        btnDangerText: { color: Colors.danger, fontSize: 13.5, fontWeight: Type.semibold },
        btnDisabled: { opacity: 0.5 },
        section: { gap: Spacing.xs },
        sectionLabel: {
            fontSize: 11,
            fontWeight: Type.semibold,
            color: Colors.ink3,
            letterSpacing: 0.5,
        },
        rsvpRow: { flexDirection: 'row', gap: Spacing.xs },
        rsvpBtn: {
            flex: 1,
            alignItems: 'center',
            paddingVertical: 9,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        rsvpBtnActive: { backgroundColor: Colors.brandSoft, borderColor: Colors.brand },
        rsvpBtnText: { fontSize: 13, fontWeight: Type.medium, color: Colors.ink2 },
        rsvpBtnTextActive: { color: Colors.brand, fontWeight: Type.semibold },
        errorText: { fontSize: 12.5, color: Colors.danger, marginTop: 4 },
        conflictBox: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: Spacing.sm,
            backgroundColor: Colors.warnSoft,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.warn,
            borderRadius: Radius.md,
            padding: Spacing.sm,
        },
        conflictTextWrap: { flex: 1 },
        conflictTitle: { fontSize: 13, fontWeight: Type.semibold, color: Colors.warn },
        metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
        metaText: { fontSize: 13.5, color: Colors.ink2, flex: 1 },
        notesText: { fontSize: 13.5, color: Colors.ink2, lineHeight: 19 },
        attendeeRow: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingVertical: 6,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line2,
        },
        attendeeLeft: { flex: 1, paddingRight: Spacing.sm },
        attendeeName: { fontSize: 13.5, fontWeight: Type.medium, color: Colors.ink },
        attendeeEmail: { fontSize: 12, color: Colors.ink3 },
        statusPill: {
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
        },
        statusPillText: { fontSize: 11.5, fontWeight: Type.medium, color: Colors.ink2 },
        pillsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs },
        recordPill: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 5,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brandSoft,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.brand,
        },
        recordPillText: { fontSize: 12.5, fontWeight: Type.medium, color: Colors.brand, maxWidth: 220 },
        threadCard: {
            padding: Spacing.sm,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            gap: 2,
        },
        threadSubject: { fontSize: 13.5, fontWeight: Type.semibold, color: Colors.ink },
        threadSnippet: { fontSize: 12, color: Colors.ink3 },
        cancelConfirmCard: {
            backgroundColor: Colors.dangerSoft,
            borderRadius: Radius.md,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.danger,
            padding: Spacing.sm,
            gap: Spacing.xs,
        },
        cancelConfirmText: {
            fontSize: 13,
            fontWeight: Type.semibold,
            color: Colors.danger,
        },
    });
