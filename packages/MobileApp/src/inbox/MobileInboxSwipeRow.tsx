/**
 * @fileoverview Swipeable Unified Inbox thread row with hairline clarity, circular initials
 * avatar, channel & meeting-time pills, Connected Records count badge, optional compact density
 * mode, and native swipe action trays:
 *   - Right swipe -> Read (brand) + Snooze (warn)
 *   - Left swipe  -> Star (agentAnalyst) + Archive (positive)
 * Plus accessible `⇄ Swipe` toggle and preserved 1-tap testIDs for deterministic tests & VoiceOver.
 * Zero hardcoded hex colors.
 */

import { useEffect, useMemo, useState } from 'react';
import { Image, PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';
import { Icons } from '@/components/Icon';
import { SanitizeInboxSnippet } from '@/inbox/inbox-text-sanitizer';
import {
    CanArchiveInboxThread,
    CanDeleteInboxThread,
    DeduplicateInboxLinkedEntities,
    INBOX_CHANNEL_LABELS,
    ResolveSafeMobileThreadIconUrl,
    type InboxLinkedEntity,
    type InboxThreadItem,
} from '@/inbox/inbox-triage-state';
import {
    ResolveInboxChannelAccent,
    ResolveInboxPriorityColors,
} from '@/inbox/MobileInboxThreadDetail';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';

export type SwipeTrayMode = 'closed' | 'left-actions' | 'right-actions';

export interface MobileInboxSwipeRowProps {
    readonly Thread: InboxThreadItem;
    readonly IsSelected: boolean;
    /** Renders tighter vertical spacing when `InboxUserSettings.Layout.Density === 'compact'`. */
    readonly Compact?: boolean;
    readonly InitialSwipeMode?: SwipeTrayMode;
    readonly OnOpenThread: (threadKey: string) => void;
    readonly OnToggleRead: (threadKey: string, nextIsRead: boolean) => void;
    readonly OnSnooze: (threadKey: string) => void;
    readonly OnToggleStar: (threadKey: string) => void;
    readonly OnArchive: (threadKey: string) => void;
    readonly OnDelete?: (threadKey: string) => void;
    readonly OnOpenConnectedSheet: (thread: InboxThreadItem, link?: InboxLinkedEntity) => void;
    readonly OnOpenEntityRecord: (entityName: string, recordID: string) => void;
}

const SWIPE_TRIGGER_DX = 36; // horizontal drag threshold (px) to reveal native swipe trays

function initialsForSender(name: string): string {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '?';
    if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
    return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}

export function MobileInboxSwipeRow({
    Thread,
    IsSelected,
    Compact = false,
    InitialSwipeMode = 'closed',
    OnOpenThread,
    OnToggleRead,
    OnSnooze,
    OnToggleStar,
    OnArchive,
    OnDelete,
    OnOpenConnectedSheet,
    OnOpenEntityRecord,
}: MobileInboxSwipeRowProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const [swipeMode, setSwipeMode] = useState<SwipeTrayMode>(InitialSwipeMode);

    const panHandlers = useMemo(() => {
        if (!PanResponder || typeof PanResponder.create !== 'function') {
            return {};
        }
        return PanResponder.create({
            onMoveShouldSetPanResponder: (_evt, gesture) =>
                Math.abs(gesture.dx) > 14 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.4,
            onPanResponderRelease: (_evt, gesture) => {
                if (gesture.dx >= SWIPE_TRIGGER_DX) {
                    setSwipeMode((prev) => (prev === 'right-actions' ? 'closed' : 'left-actions'));
                } else if (gesture.dx <= -SWIPE_TRIGGER_DX) {
                    setSwipeMode((prev) => (prev === 'left-actions' ? 'closed' : 'right-actions'));
                }
            },
        }).panHandlers;
    }, []);

    const channelAccent = ResolveInboxChannelAccent(Thread.Channel, Colors);
    const priorityColors = Thread.Priority ? ResolveInboxPriorityColors(Thread.Priority, Colors) : null;
    const activeLinks = useMemo(
        () => DeduplicateInboxLinkedEntities(Thread.LinkedEntities).filter((l) => !l.Dismissed),
        [Thread.LinkedEntities],
    );
    const channelIconUrl = ResolveSafeMobileThreadIconUrl(Thread);
    const [iconLoadFailed, setIconLoadFailed] = useState<boolean>(false);

    useEffect(() => {
        setIconLoadFailed(false);
    }, [channelIconUrl]);

    const cleanPreview = useMemo(() => {
        const sanitized = SanitizeInboxSnippet(Thread.Preview);
        return sanitized || SanitizeInboxSnippet(Thread.TriageSummary) || 'Tap to view message';
    }, [Thread.Preview, Thread.TriageSummary]);

    const cycleSwipe = () => {
        setSwipeMode((prev) =>
            prev === 'closed' ? 'left-actions' : prev === 'left-actions' ? 'right-actions' : 'closed',
        );
    };

    return (
        <View
            testID={`inbox-thread-${Thread.ThreadKey}`}
            accessibilityHint={Compact ? 'density-compact' : 'density-comfortable'}
            style={[styles.card, IsSelected && styles.cardSelected]}
            {...panHandlers}
        >
            <View style={styles.swipeFrame}>
                {/* Right-swipe revealed Read + Snooze tray */}
                {swipeMode === 'left-actions' ? (
                    <View style={styles.swipeTrayLeft} testID={`inbox-swipe-left-tray-${Thread.ThreadKey}`}>
                        <Pressable
                            testID={`inbox-swipe-read-${Thread.ThreadKey}`}
                            accessibilityRole="button"
                            onPress={() => {
                                setSwipeMode('closed');
                                OnToggleRead(Thread.ThreadKey, Thread.IsUnread);
                            }}
                            style={[styles.swipeTile, { backgroundColor: Colors.brand }]}
                        >
                            <Text style={styles.swipeTileText}>
                                {Thread.IsUnread ? 'Read' : 'Unread'}
                            </Text>
                        </Pressable>
                        <Pressable
                            testID={`inbox-swipe-snooze-${Thread.ThreadKey}`}
                            accessibilityRole="button"
                            onPress={() => {
                                setSwipeMode('closed');
                                OnSnooze(Thread.ThreadKey);
                            }}
                            style={[styles.swipeTile, { backgroundColor: Colors.warn }]}
                        >
                            <Text style={styles.swipeTileText}>Snooze</Text>
                        </Pressable>
                    </View>
                ) : null}

                {/* Main Thread Row */}
                <View style={styles.mainColumn}>
                    <Pressable
                        testID={`inbox-thread-open-${Thread.ThreadKey}`}
                        accessibilityRole="button"
                        accessibilityLabel={`Open thread ${Thread.Subject}`}
                        onPress={() => {
                            if (swipeMode !== 'closed') {
                                setSwipeMode('closed');
                                return;
                            }
                            OnOpenThread(Thread.ThreadKey);
                        }}
                        style={[styles.bodyTouch, Compact && styles.bodyTouchCompact]}
                    >
                        <View style={styles.rowLayout}>
                            <View style={styles.avatarWrap}>
                                {Thread.IsUnread ? <View style={styles.unreadDot} /> : null}
                                {channelIconUrl && !iconLoadFailed ? (
                                    <View
                                        style={styles.channelIconAvatar}
                                        testID={`inbox-thread-icon-${Thread.ThreadKey}`}
                                    >
                                        <Image
                                            source={{ uri: channelIconUrl }}
                                            style={styles.channelIconImage}
                                            accessibilityLabel={Thread.ContainerName || Thread.Subject}
                                            onError={() => setIconLoadFailed(true)}
                                        />
                                    </View>
                                ) : (
                                    <View style={[styles.avatar, { backgroundColor: channelAccent }]}>
                                        <Text style={styles.avatarText}>
                                            {initialsForSender(Thread.SenderName)}
                                        </Text>
                                    </View>
                                )}
                            </View>

                            <View style={styles.contentCol}>
                                <View style={styles.topMetaRow}>
                                    <Text
                                        style={[styles.sender, Thread.IsUnread && styles.senderUnread]}
                                        numberOfLines={1}
                                    >
                                        {Thread.SenderName}
                                    </Text>
                                    <Text style={styles.time}>{Thread.ReceivedLabel}</Text>
                                </View>

                                <Text
                                    style={[styles.subject, Thread.IsUnread && styles.subjectUnread]}
                                    numberOfLines={1}
                                >
                                    {Thread.Subject}
                                </Text>

                                <Text style={styles.preview} numberOfLines={2}>
                                    {cleanPreview}
                                </Text>

                                <View style={styles.badgesRow}>
                                    <View style={[styles.channelPill, { borderColor: channelAccent }]}>
                                        <Text style={[styles.channelText, { color: channelAccent }]}>
                                            {INBOX_CHANNEL_LABELS[Thread.Channel]}
                                        </Text>
                                    </View>

                                    {Thread.MeetingInvite ? (
                                        <View style={styles.invitePill} testID={`inbox-invite-pill-${Thread.ThreadKey}`}>
                                            <Icons.Clock size={10} color={Colors.warn} />
                                            <Text style={styles.invitePillText} numberOfLines={1}>
                                                {Thread.MeetingInvite.TimeBadgeLabel ?? 'Invite'}
                                            </Text>
                                        </View>
                                    ) : null}

                                    {Thread.Priority && priorityColors ? (
                                        <View
                                            testID={`inbox-priority-${Thread.ThreadKey}`}
                                            style={[styles.priorityPill, { backgroundColor: priorityColors.Bg }]}
                                        >
                                            <Text style={[styles.priorityText, { color: priorityColors.Text }]}>
                                                {Thread.Priority}
                                            </Text>
                                        </View>
                                    ) : null}

                                    {Thread.IsShared ? (
                                        <View style={styles.metaPill}>
                                            <Text style={styles.metaPillText}>Shared</Text>
                                        </View>
                                    ) : null}

                                    {Thread.IsExternal ? (
                                        <View style={styles.externalPill}>
                                            <Text style={styles.externalPillText}>External</Text>
                                        </View>
                                    ) : null}

                                    {activeLinks.length > 0 ? (
                                        <Pressable
                                            testID={`inbox-links-count-${Thread.ThreadKey}`}
                                            accessibilityRole="button"
                                            onPress={() => OnOpenConnectedSheet(Thread, activeLinks[0])}
                                            style={styles.linksCountPill}
                                        >
                                            <Icons.Database size={10} color={Colors.brand} />
                                            <Text style={styles.linksCountText}>
                                                {activeLinks.length}{' '}
                                                {activeLinks.length === 1 ? 'link' : 'links'}
                                            </Text>
                                        </Pressable>
                                    ) : null}

                                    {activeLinks.slice(0, 1).map((linked) => (
                                        <Pressable
                                            key={`${linked.EntityName}:${linked.RecordID}`}
                                            accessibilityRole="button"
                                            onPress={() =>
                                                OnOpenEntityRecord(linked.EntityName, linked.RecordID)
                                            }
                                            style={styles.entityPill}
                                        >
                                            <Text style={styles.entityPillText} numberOfLines={1}>
                                                {linked.Label}
                                            </Text>
                                        </Pressable>
                                    ))}
                                </View>
                            </View>
                        </View>
                    </Pressable>

                    {/* Compact accessible triage bar sized cleanly for 375-390px viewports with zero horizontal overflow */}
                    {swipeMode === 'closed' ? (
                    <View style={styles.triageBar} testID={`inbox-triage-bar-${Thread.ThreadKey}`}>
                        <Pressable
                            testID={`inbox-mark-read-${Thread.ThreadKey}`}
                            hitSlop={6}
                            accessibilityRole="button"
                            accessibilityLabel={
                                Thread.IsUnread
                                    ? `Mark ${Thread.Subject} read`
                                    : `Mark ${Thread.Subject} unread`
                            }
                            onPress={() => OnToggleRead(Thread.ThreadKey, Thread.IsUnread)}
                            style={styles.triageBtn}
                        >
                            <Icons.Check size={13} color={Colors.ink2} />
                            <Text style={styles.triageBtnText} numberOfLines={1}>
                                {Thread.IsUnread ? 'Read' : 'Unread'}
                            </Text>
                        </Pressable>

                        <Pressable
                            testID={`inbox-snooze-${Thread.ThreadKey}`}
                            hitSlop={6}
                            accessibilityRole="button"
                            accessibilityLabel={`Snooze ${Thread.Subject}`}
                            onPress={() => OnSnooze(Thread.ThreadKey)}
                            style={styles.triageBtn}
                        >
                            <Icons.Clock size={13} color={Colors.ink2} />
                            <Text style={styles.triageBtnText} numberOfLines={1}>Snooze</Text>
                        </Pressable>

                        <Pressable
                            testID={`inbox-star-${Thread.ThreadKey}`}
                            hitSlop={6}
                            accessibilityRole="button"
                            accessibilityLabel={Thread.IsStarred ? `Unstar ${Thread.Subject}` : `Star ${Thread.Subject}`}
                            onPress={() => OnToggleStar(Thread.ThreadKey)}
                            style={styles.triageIconBtn}
                        >
                            <Icons.Star
                                size={14}
                                color={Thread.IsStarred ? Colors.agentAnalyst : Colors.ink3}
                            />
                        </Pressable>

                        {CanArchiveInboxThread(Thread) ? (
                            <Pressable
                                testID={`inbox-archive-${Thread.ThreadKey}`}
                                hitSlop={6}
                                accessibilityRole="button"
                                accessibilityLabel={`Archive ${Thread.Subject}`}
                                onPress={() => OnArchive(Thread.ThreadKey)}
                                style={styles.triageBtn}
                            >
                                <Icons.Archive size={13} color={Colors.ink2} />
                                <Text style={styles.triageBtnText} numberOfLines={1}>Archive</Text>
                            </Pressable>
                        ) : null}

                        {CanDeleteInboxThread(Thread) && OnDelete ? (
                            <Pressable
                                testID={`inbox-delete-${Thread.ThreadKey}`}
                                hitSlop={6}
                                accessibilityRole="button"
                                accessibilityLabel={`Delete ${Thread.Subject}`}
                                onPress={() => OnDelete(Thread.ThreadKey)}
                                style={styles.triageIconBtn}
                            >
                                <Icons.Trash size={14} color={Colors.danger} />
                            </Pressable>
                        ) : null}

                        <Pressable
                            testID={`inbox-swipe-toggle-${Thread.ThreadKey}`}
                            hitSlop={6}
                            accessibilityRole="button"
                            accessibilityLabel="Reveal swipe actions"
                            onPress={cycleSwipe}
                            style={styles.swipeHintBtn}
                        >
                            <Icons.MoreHorizontal size={14} color={Colors.ink3} />
                        </Pressable>
                    </View>
                    ) : (
                    <View style={styles.triageBar}>
                        <Pressable
                            testID={`inbox-swipe-toggle-${Thread.ThreadKey}`}
                            accessibilityRole="button"
                            accessibilityLabel="Close swipe actions"
                            onPress={() => setSwipeMode('closed')}
                            style={styles.swipeHintBtn}
                        >
                            <Text style={styles.swipeHintText}>Close</Text>
                        </Pressable>
                    </View>
                    )}
                </View>

                {/* Left-swipe revealed Star + Archive tray */}
                {swipeMode === 'right-actions' ? (
                    <View style={styles.swipeTrayRight} testID={`inbox-swipe-right-tray-${Thread.ThreadKey}`}>
                        <Pressable
                            testID={`inbox-swipe-star-${Thread.ThreadKey}`}
                            accessibilityRole="button"
                            onPress={() => {
                                setSwipeMode('closed');
                                OnToggleStar(Thread.ThreadKey);
                            }}
                            style={[styles.swipeTile, { backgroundColor: Colors.agentAnalyst }]}
                        >
                            <Text style={styles.swipeTileText}>Star</Text>
                        </Pressable>
                        {CanArchiveInboxThread(Thread) ? (
                            <Pressable
                                testID={`inbox-swipe-archive-${Thread.ThreadKey}`}
                                accessibilityRole="button"
                                onPress={() => {
                                    setSwipeMode('closed');
                                    OnArchive(Thread.ThreadKey);
                                }}
                                style={[styles.swipeTile, { backgroundColor: Colors.positive }]}
                            >
                                <Text style={styles.swipeTileText}>Archive</Text>
                            </Pressable>
                        ) : null}
                    </View>
                ) : null}
            </View>
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        card: {
            backgroundColor: Colors.surface,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line2,
            overflow: 'hidden',
        },
        cardSelected: { backgroundColor: Colors.brandSoft },
        swipeFrame: { flexDirection: 'row', alignItems: 'stretch' },
        swipeTrayLeft: { flexDirection: 'row', alignItems: 'stretch' },
        swipeTrayRight: { flexDirection: 'row', alignItems: 'stretch' },
        swipeTile: {
            width: 68,
            alignItems: 'center',
            justifyContent: 'center',
            paddingHorizontal: 6,
        },
        swipeTileText: { color: Colors.inverse, fontSize: 12.5, fontWeight: Type.bold },
        mainColumn: { flex: 1 },
        bodyTouch: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.md, paddingBottom: Spacing.xs },
        bodyTouchCompact: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.xs, paddingBottom: 4 },
        rowLayout: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm },
        avatarWrap: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingTop: 2 },
        unreadDot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: Colors.brand },
        avatar: {
            width: 34,
            height: 34,
            borderRadius: 17,
            alignItems: 'center',
            justifyContent: 'center',
        },
        channelIconAvatar: {
            width: 34,
            height: 34,
            borderRadius: Radius.md,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            backgroundColor: Colors.surface2,
            overflow: 'hidden',
            alignItems: 'center',
            justifyContent: 'center',
        },
        channelIconImage: {
            width: 34,
            height: 34,
            borderRadius: Radius.md,
        },
        avatarText: { color: Colors.inverse, fontSize: 12, fontWeight: Type.bold },
        contentCol: { flex: 1, gap: 2 },
        topMetaRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
        sender: { fontSize: 14, fontWeight: Type.medium, color: Colors.ink, flex: 1 },
        senderUnread: { fontWeight: Type.bold },
        time: { fontSize: 11.5, color: Colors.ink3 },
        subject: { fontSize: 14, fontWeight: Type.medium, color: Colors.ink },
        subjectUnread: { fontWeight: Type.semibold },
        preview: { fontSize: 12.5, color: Colors.ink3, lineHeight: 17, marginTop: 1 },
        badgesRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 6 },
        channelPill: {
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: Radius.sm,
            borderWidth: StyleSheet.hairlineWidth,
            backgroundColor: Colors.surface2,
        },
        channelText: { fontSize: 11, fontWeight: Type.semibold },
        invitePill: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: Radius.pill,
            backgroundColor: Colors.warnSoft,
        },
        invitePillText: { fontSize: 11, fontWeight: Type.semibold, color: Colors.warn },
        priorityPill: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: Radius.sm },
        priorityText: { fontSize: 11, fontWeight: Type.semibold },
        metaPill: {
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: Radius.sm,
            backgroundColor: Colors.surface2,
        },
        metaPillText: { fontSize: 11, fontWeight: Type.medium, color: Colors.ink3 },
        externalPill: {
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: Radius.sm,
            backgroundColor: Colors.warnSoft,
        },
        externalPillText: { fontSize: 11, fontWeight: Type.semibold, color: Colors.warn },
        linksCountPill: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brandSoft,
        },
        linksCountText: { fontSize: 11, fontWeight: Type.semibold, color: Colors.brand },
        entityPill: {
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
            maxWidth: 150,
        },
        entityPillText: { fontSize: 11, fontWeight: Type.medium, color: Colors.ink2 },
        triageBar: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingHorizontal: Spacing.md,
            paddingVertical: 6,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: Colors.line,
            gap: 4,
        },
        triageBtn: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            paddingVertical: 4,
            paddingHorizontal: 6,
            borderRadius: Radius.sm,
            flexShrink: 1,
        },
        triageIconBtn: {
            width: 30,
            height: 28,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: Radius.sm,
            flexShrink: 0,
        },
        triageBtnText: { fontSize: 11.5, fontWeight: Type.medium, color: Colors.ink2 },
        swipeHintBtn: {
            minWidth: 28,
            height: 26,
            paddingHorizontal: 6,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: Radius.sm,
            backgroundColor: Colors.surface2,
            flexShrink: 0,
        },
        swipeHintText: { fontSize: 11, fontWeight: Type.medium, color: Colors.ink3 },
    });
