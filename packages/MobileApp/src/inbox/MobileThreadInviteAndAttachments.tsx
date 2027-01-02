/**
 * @fileoverview Meeting Invite RSVP + Live Cross-Calendar Conflict Card and
 * Attachment Preview Cards rendered inside {@link MobileInboxThreadDetail}.
 * Consumes shared L0 `BuildInviteConflictSummaryLabel` & `ValidateSafeMeetingJoinUrl` from
 * `@memberjunction/inbox-core/calendar`. Primary Action Button (`Join` / `Accept`) leftmost.
 * Zero hardcoded hex colors.
 */

import { useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { LockAwareModal } from '@/auth/LockAwareModal';
import {
    BuildInviteConflictSummaryLabel,
    ValidateSafeMeetingJoinUrl,
    type CalendarConflictCheckResult,
    type CalendarRsvpAction,
    type CalendarSuggestedTimeSlot,
} from '@memberjunction/inbox-core/calendar';
import { Icons } from '@/components/Icon';
import type {
    InboxAttachmentPreviewItem,
    InboxThreadMeetingInvite,
} from '@/inbox/inbox-triage-state';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';

export interface MobileThreadInviteCardProps {
    readonly Invite: InboxThreadMeetingInvite;
    readonly ConflictCheck?: CalendarConflictCheckResult | null;
    readonly CheckedSourceCount?: number;
    readonly IsRsvpPending?: boolean;
    readonly RsvpError?: string | null;
    readonly OnRespond?: (action: CalendarRsvpAction) => void;
    readonly OnProposeNewTime?: (slots: readonly CalendarSuggestedTimeSlot[]) => void;
}

const RSVP_ACTIONS: ReadonlyArray<{
    readonly Action: CalendarRsvpAction;
    readonly Match: InboxThreadMeetingInvite['MyResponseStatus'];
    readonly Label: string;
    readonly Slug: string;
}> = [
    { Action: 'Accept', Match: 'Accepted', Label: '✓ Accept', Slug: 'accept' },
    { Action: 'TentativelyAccept', Match: 'Tentative', Label: '? Tentative', Slug: 'tentative' },
    { Action: 'Decline', Match: 'Declined', Label: '✕ Decline', Slug: 'decline' },
];

function formatInviteRange(startIso: string, endIso: string): string {
    const s = new Date(startIso);
    const e = new Date(endIso);
    if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return '';
    const day = s.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    const startClock = s.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    const endClock = e.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    return `${day} · ${startClock} – ${endClock}`;
}

export function MobileThreadInviteCard({
    Invite,
    ConflictCheck = null,
    CheckedSourceCount = 1,
    IsRsvpPending = false,
    RsvpError = null,
    OnRespond,
    OnProposeNewTime,
}: MobileThreadInviteCardProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);

    const isCancelled = Invite.IsCancelled === true || Invite.MeetingMessageType === 'Cancellation';
    const isResponse = Invite.MeetingMessageType === 'Response';
    const canCheckConflicts = !isCancelled && !isResponse;
    const canRespond = canCheckConflicts && Invite.CanRespond !== false;
    const safeJoinUrl = isCancelled ? null : ValidateSafeMeetingJoinUrl(Invite.JoinUrl);
    const conflictSummary =
        canCheckConflicts && ConflictCheck
            ? BuildInviteConflictSummaryLabel(ConflictCheck, CheckedSourceCount)
            : null;
    const badgeLabel = isCancelled
        ? 'Cancelled'
        : isResponse
          ? Invite.ResponseVerb
              ? Invite.ResponderName
                  ? `${Invite.ResponseVerb} by ${Invite.ResponderName}`
                  : Invite.ResponseVerb
              : Invite.ResponderName
                ? `Response from ${Invite.ResponderName}`
                : 'Response'
          : 'Invite';

    return (
        <View style={styles.inviteCard} testID="thread-meeting-invite-card">
            <View style={styles.inviteTopRow}>
                <Text style={styles.inviteTitle} numberOfLines={2}>
                    {Invite.Title}
                </Text>
                <View style={styles.inviteBadge}>
                    <Text style={styles.inviteBadgeText}>{badgeLabel}</Text>
                </View>
            </View>

            <Text style={styles.inviteMeta}>
                {formatInviteRange(Invite.StartIso, Invite.EndIso)}
                {Invite.Location ? ` · ${Invite.Location}` : ''}
                {Invite.AttendeeCount ? ` · ${Invite.AttendeeCount} invited` : ''}
            </Text>

            {conflictSummary ? (
                <View
                    testID="thread-invite-conflict-banner"
                    style={[
                        styles.conflictBanner,
                        conflictSummary.Tone === 'conflict' && styles.conflictBannerWarn,
                        conflictSummary.Tone === 'clear' && styles.conflictBannerClear,
                    ]}
                >
                    <Icons.AlertTriangle
                        size={13}
                        color={
                            conflictSummary.Tone === 'clear' ? Colors.positive : Colors.warn
                        }
                    />
                    <Text
                        style={[
                            styles.conflictText,
                            conflictSummary.Tone === 'clear' && { color: Colors.positive },
                        ]}
                    >
                        {conflictSummary.Text}
                    </Text>
                    {OnProposeNewTime && (ConflictCheck?.SuggestedSlots.length ?? 0) > 0 ? (
                        <Pressable
                            testID="thread-invite-propose-btn"
                            accessibilityRole="button"
                            onPress={() => OnProposeNewTime(ConflictCheck!.SuggestedSlots)}
                            style={styles.proposeBtn}
                        >
                            <Text style={styles.proposeBtnText}>Propose Time</Text>
                        </Pressable>
                    ) : null}
                </View>
            ) : null}

            {/* Primary Action Button (Join when available, else Accept) ALWAYS leftmost */}
            <View style={styles.actionsRow}>
                {safeJoinUrl ? (
                    <Pressable
                        testID="thread-invite-join-btn"
                        accessibilityRole="button"
                        onPress={() => void Linking.openURL(safeJoinUrl)}
                        style={styles.joinBtn}
                    >
                        <Icons.Video size={13} color={Colors.inverse} />
                        <Text style={styles.joinBtnText}>
                            {Invite.JoinProviderLabel ? `Join ${Invite.JoinProviderLabel}` : 'Join Meeting'}
                        </Text>
                    </Pressable>
                ) : null}

                {canRespond && OnRespond ? (
                    <View style={styles.rsvpGroup}>
                        {RSVP_ACTIONS.map((opt) => {
                            const selected = Invite.MyResponseStatus === opt.Match;
                            return (
                                <Pressable
                                    key={opt.Action}
                                    testID={`thread-invite-rsvp-${opt.Slug}`}
                                    disabled={IsRsvpPending}
                                    accessibilityRole="button"
                                    accessibilityState={{ selected }}
                                    onPress={() => OnRespond(opt.Action)}
                                    style={[
                                        styles.rsvpBtn,
                                        selected && styles.rsvpBtnActive,
                                        IsRsvpPending && styles.disabled,
                                    ]}
                                >
                                    <Text
                                        numberOfLines={1}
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
                ) : null}
            </View>

            {RsvpError ? (
                <Text style={styles.rsvpError} testID="thread-invite-rsvp-error">
                    {RsvpError}
                </Text>
            ) : null}
        </View>
    );
}

export interface MobileThreadAttachmentsProps {
    readonly Attachments: readonly InboxAttachmentPreviewItem[];
}

export function MobileThreadAttachments({ Attachments }: MobileThreadAttachmentsProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const [previewItem, setPreviewItem] = useState<InboxAttachmentPreviewItem | null>(null);

    if (Attachments.length === 0) return null;

    return (
        <View style={styles.attachmentsWrap} testID="thread-attachments-strip">
            <Text style={styles.attachHeading}>ATTACHMENTS ({Attachments.length})</Text>
            <View style={styles.attachList}>
                {Attachments.map((att) => {
                    const isImage = att.MimeType.toLowerCase().startsWith('image/');
                    return (
                        <Pressable
                            key={att.ID}
                            testID={`thread-attachment-${att.ID}`}
                            accessibilityRole="button"
                            onPress={() => setPreviewItem(att)}
                            style={styles.attachCard}
                        >
                            {isImage ? (
                                <Icons.Image size={15} color={Colors.brand} />
                            ) : (
                                <Icons.FileText size={15} color={Colors.brand} />
                            )}
                            <View style={styles.attachTextCol}>
                                <Text style={styles.attachName} numberOfLines={1}>
                                    {att.FileName}
                                </Text>
                                <Text style={styles.attachMeta}>
                                    {att.SizeLabel} · Tap to preview
                                </Text>
                            </View>
                            <Icons.ChevronRight size={14} color={Colors.ink3} />
                        </Pressable>
                    );
                })}
            </View>

            <LockAwareModal
                visible={Boolean(previewItem)}
                transparent
                animationType="slide"
                onRequestClose={() => setPreviewItem(null)}
                testID="thread-attachment-preview-modal"
            >
                <View style={styles.previewBackdrop}>
                    <View style={styles.previewSheet}>
                        <View style={styles.previewHead}>
                            <Text style={styles.previewTitle} numberOfLines={1}>
                                {previewItem?.FileName}
                            </Text>
                            <Pressable
                                testID="thread-attachment-preview-close"
                                onPress={() => setPreviewItem(null)}
                                style={styles.previewClose}
                            >
                                <Icons.X size={16} color={Colors.ink2} />
                            </Pressable>
                        </View>
                        <Text style={styles.previewMeta}>
                            {previewItem?.MimeType} · {previewItem?.SizeLabel}
                        </Text>
                        <Text style={styles.previewBody}>
                            {previewItem?.PreviewSummary ??
                                'Document preview ready. Open in MJ Explorer or native share sheet for full pagination.'}
                        </Text>
                    </View>
                </View>
            </LockAwareModal>
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        inviteCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: 1,
            borderColor: Colors.brand,
            padding: Spacing.md,
            gap: Spacing.xs,
        },
        inviteTopRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 },
        inviteTitle: { fontSize: 15, fontWeight: Type.bold, color: Colors.ink, flex: 1 },
        inviteBadge: {
            paddingHorizontal: 8,
            paddingVertical: 2,
            borderRadius: Radius.pill,
            backgroundColor: Colors.warnSoft,
        },
        inviteBadgeText: { fontSize: 11, fontWeight: Type.bold, color: Colors.warn },
        inviteMeta: { fontSize: 12.5, color: Colors.ink2 },
        conflictBanner: {
            flexDirection: 'row',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 6,
            padding: Spacing.sm,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface2,
            marginTop: 2,
        },
        conflictBannerWarn: { backgroundColor: Colors.warnSoft },
        conflictBannerClear: { backgroundColor: Colors.positiveSoft },
        conflictText: { fontSize: 12, fontWeight: Type.semibold, color: Colors.warn, flex: 1 },
        proposeBtn: {
            paddingHorizontal: 8,
            paddingVertical: 4,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.warn,
        },
        proposeBtnText: { fontSize: 11.5, fontWeight: Type.semibold, color: Colors.ink },
        actionsRow: { flexDirection: 'column', alignItems: 'stretch', gap: Spacing.xs, marginTop: 4 },
        joinBtn: {
            alignSelf: 'flex-start',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 5,
            backgroundColor: Colors.brand,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: Radius.md,
        },
        joinBtnText: { color: Colors.inverse, fontSize: 12.5, fontWeight: Type.semibold },
        rsvpGroup: { flexDirection: 'row', alignItems: 'center', gap: 6 },
        rsvpBtn: {
            flex: 1,
            alignItems: 'center',
            paddingVertical: 8,
            paddingHorizontal: 6,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        rsvpBtnActive: { backgroundColor: Colors.brandSoft, borderColor: Colors.brand },
        rsvpBtnText: { fontSize: 12, fontWeight: Type.medium, color: Colors.ink2 },
        rsvpBtnTextActive: { color: Colors.brand, fontWeight: Type.semibold },
        rsvpError: { fontSize: 12, color: Colors.danger, marginTop: 2 },
        disabled: { opacity: 0.5 },
        attachmentsWrap: { gap: Spacing.xs },
        attachHeading: { fontSize: 11, fontWeight: Type.semibold, color: Colors.ink3, letterSpacing: 0.5 },
        attachList: { gap: Spacing.xs },
        attachCard: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: Spacing.sm,
            backgroundColor: Colors.surface,
            borderRadius: Radius.md,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: Spacing.sm,
        },
        attachTextCol: { flex: 1 },
        attachName: { fontSize: 13.5, fontWeight: Type.semibold, color: Colors.ink },
        attachMeta: { fontSize: 11.5, color: Colors.ink3 },
        previewBackdrop: { flex: 1, backgroundColor: Colors.surface2, justifyContent: 'flex-end' },
        previewSheet: {
            backgroundColor: Colors.surface,
            borderTopLeftRadius: Radius.xl,
            borderTopRightRadius: Radius.xl,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: Spacing.lg,
            gap: Spacing.sm,
            minHeight: 240,
        },
        previewHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.sm },
        previewTitle: { fontSize: 16, fontWeight: Type.bold, color: Colors.ink, flex: 1 },
        previewClose: {
            width: 30,
            height: 30,
            borderRadius: 15,
            backgroundColor: Colors.surface2,
            alignItems: 'center',
            justifyContent: 'center',
        },
        previewMeta: { fontSize: 12, color: Colors.ink3 },
        previewBody: { fontSize: 14, color: Colors.ink2, lineHeight: 20 },
    });
