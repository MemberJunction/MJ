import { useCallback, useEffect, useMemo, useState } from 'react';
import {
    ActivityIndicator,
    Image,
    Keyboard,
    KeyboardAvoidingView,
    Linking,
    Platform,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    TextInput,
    View,
} from 'react-native';
import { Metadata } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import type { InboxClientOpenTarget } from '@memberjunction/inbox-core';
import { LockAwareModal } from '@/auth/LockAwareModal';
import { Icons } from '@/components/Icon';
import { SanitizeInboxSnippet } from '@/inbox/inbox-text-sanitizer';
import { IsEmailSourceChannel, PrepareRenderableEmailHtml } from '@/inbox/email-html-sanitizer';
import { MobileHtmlEmailBody } from '@/inbox/MobileHtmlEmailBody';
import {
    LoadInboxThreadMessagesFromMJ,
    SendInboxThreadReplyToMJ,
    type LoadInboxMessagesResult,
    type SendInboxReplyParams,
    type SendInboxReplyResult,
} from '@/data/services/unified-inbox';
import { CheckMobileInviteConflictsInMJ } from '@/data/services/mobile-calendar';
import {
    LoadUnifiedInboxThreadContextFromMJ,
    RespondToUnifiedInboxInviteInMJ,
    SubmitUnifiedInboxLinkFeedbackInMJ,
} from '@/data/services/mobile-inbox-context';
import type {
    CalendarConflictCheckResult,
    CalendarRsvpAction,
    CalendarSuggestedTimeSlot,
} from '@memberjunction/inbox-core/calendar';
import {
    CanArchiveInboxThread,
    CanDeleteInboxThread,
    DeduplicateInboxLinkedEntities,
    FormatCompactParticipantSummary,
    INBOX_CHANNEL_LABELS,
    MAX_INLINE_HEADER_LINK_PILLS,
    OpenInboxClientTargetOnMobile,
    ResolveMobileInboxClientOpenTarget,
    ResolveSafeMobileThreadIconUrl,
    type InboxChannel,
    type InboxLinkedEntity,
    type InboxMessageItem,
    type InboxPriority,
    type InboxThreadItem,
    type InboxThreadParticipant,
} from '@/inbox/inbox-triage-state';
import {
    MobileConnectedRecordsSheet,
    ResolveSemanticLinkColors,
} from '@/inbox/MobileConnectedRecordsSheet';
import {
    MobileThreadAttachments,
    MobileThreadInviteCard,
} from '@/inbox/MobileThreadInviteAndAttachments';
import {
    COMPACT_HEADER_HEIGHT_PX,
    ComputeHorizontalSafePadding,
    LANDSCAPE_MAX_CONTENT_WIDTH_PX,
    UseHideBottomTabBar,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import { DeriveMobileTheme, UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';

/** Props for {@link MobileInboxThreadDetail}. */
export interface MobileInboxThreadDetailProps {
    /** The selected thread header metadata. */
    readonly Thread: InboxThreadItem;
    /** Navigates back to the Inbox thread list. */
    readonly OnBack: () => void;
    /** Marks the thread read or unread. */
    readonly OnToggleRead: (threadKey: string, nextIsRead: boolean) => void;
    /** Archives the thread (returns to list with Undo banner). */
    readonly OnArchive: (threadKey: string) => void;
    /** Optional delete handler shown ONLY when the thread's provider declares `SupportsDelete: true`. */
    readonly OnDelete?: (threadKey: string) => void;
    /** Optional handler for opening linked MJ entity records. */
    readonly OnOpenEntityRecord?: (entityName: string, recordId: string) => void;
    readonly CurrentUserEmail?: string | null;
    /** Optional injected messages (for fixture mode / deterministic tests). */
    readonly InitialMessages?: readonly InboxMessageItem[];
    /** Optional message-loader override (defaults to {@link LoadInboxThreadMessagesFromMJ}). */
    readonly OnLoadMessages?: (threadId: string) => Promise<LoadInboxMessagesResult>;
    /** Optional reply sender override (defaults to {@link SendInboxThreadReplyToMJ}). */
    readonly OnSendReply?: (params: SendInboxReplyParams) => Promise<SendInboxReplyResult>;
    /** Optional snooze callback. */
    readonly OnSnooze?: (threadKey: string) => void;
    /** Optional star toggle callback. */
    readonly OnToggleStar?: (threadKey: string) => void;
    /** Optional RSVP callback for embedded meeting invite cards. */
    readonly OnRespondToInvite?: (threadKey: string, action: CalendarRsvpAction) => void;
    /** Optional conflict-check result for embedded meeting invite cards. */
    readonly InviteConflictCheck?: CalendarConflictCheckResult | null;
    /** Number of blocking calendars checked for conflict strip summary. */
    readonly InviteCheckedSourceCount?: number;
    /** True while an invite RSVP mutation is in flight. */
    readonly IsInviteRsvpPending?: boolean;
    /** Non-null when an invite RSVP mutation failed. */
    readonly InviteRsvpError?: string | null;
    /** Optional callback when user confirms a suggested connected record link. */
    readonly OnConfirmLinkedEntity?: (threadKey: string, link: InboxLinkedEntity) => void;
    /** Optional callback when user dismisses a suggested connected record link. */
    readonly OnDismissLinkedEntity?: (threadKey: string, link: InboxLinkedEntity) => void;
    /** Optional initial open state of Connected Records sheet (for deep links / verification). */
    readonly InitialConnectedSheetOpen?: boolean;
    /** Optional override invoked when opening this thread in its native/web provider client (tests/hosts). */
    readonly OnOpenInClient?: (target: InboxClientOpenTarget) => Promise<boolean> | boolean;
}

/** Resolves semantic accent color for an inbox channel badge (zero hardcoded hex). */
export function ResolveInboxChannelAccent(
    channel: InboxChannel,
    Colors: MobileColorPalette,
): string {
    switch (channel) {
        case 'outlook':
            return Colors.agentEmailDrafter;
        case 'email':
            return Colors.brand;
        case 'slack':
            return Colors.agentForecaster;
        case 'teams':
            return Colors.agentResearch;
        case 'sms':
            return Colors.agentAnalyst;
        case 'in-app':
        default:
            return Colors.ink2;
    }
}

/** Resolves semantic pill colors for a thread priority badge (zero hardcoded hex). */
export function ResolveInboxPriorityColors(
    priority: InboxPriority,
    Colors: MobileColorPalette,
): { readonly Bg: string; readonly Text: string } {
    switch (priority) {
        case 'Urgent':
            return { Bg: Colors.dangerSoft, Text: Colors.danger };
        case 'High':
            return { Bg: Colors.warnSoft, Text: Colors.warn };
        case 'Normal':
        case 'Low':
        default:
            return { Bg: Colors.surface2, Text: Colors.ink3 };
    }
}

function senderInitials(name: string): string {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0] ?? ''}${parts[parts.length - 1][0] ?? ''}`.toUpperCase();
}

function buildFallbackNotificationMessage(thread: InboxThreadItem): InboxMessageItem {
    return {
        ID: `notif-msg-${thread.ThreadKey}`,
        ThreadID: thread.ThreadKey,
        Direction: 'Inbound',
        MessageKind: 'Original',
        SourceChannelKind: thread.Channel,
        SenderName: thread.SenderName,
        SenderAddress: null,
        Subject: thread.Subject,
        BodyText: thread.Preview,
        ReceivedAtIso: null,
        ReceivedLabel: thread.ReceivedLabel,
        IsRead: !thread.IsUnread,
        IsDraft: false,
        OutboxState: null,
    };
}

/**
 * Crisp mobile Thread Detail surface for Unified Inbox (`MJ: Inbox Messages` ordered by
 * `ReceivedAt ASC`) with quick Reply (`Inbox.QueueReply` / `Inbox.ReplyToThread` /
 * `Inbox.SendMessage`), Mark Read / Unread, and Archive actions.
 */
export function MobileInboxThreadDetail({
    Thread,
    OnBack,
    OnToggleRead,
    OnArchive,
    OnDelete,
    OnOpenEntityRecord,
    CurrentUserEmail = Metadata.Provider?.CurrentUser?.Email, // global-provider-ok: single-provider mobile client
    InitialMessages,
    OnLoadMessages,
    OnSendReply,
    OnSnooze,
    OnToggleStar,
    OnRespondToInvite,
    InviteConflictCheck = null,
    InviteCheckedSourceCount = 1,
    IsInviteRsvpPending = false,
    InviteRsvpError = null,
    OnConfirmLinkedEntity,
    OnDismissLinkedEntity,
    InitialConnectedSheetOpen = false,
    OnOpenInClient,
}: MobileInboxThreadDetailProps) {
    const { Colors, IsDark } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    UseHideBottomTabBar(true, 'inbox-thread-detail');
    const isUnifiedThread = Thread.Source !== 'notifications';
    const [keyboardVisible, setKeyboardVisible] = useState(false);

    useEffect(() => {
        const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
        const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
        const showSub = Keyboard.addListener(showEvent, () => setKeyboardVisible(true));
        const hideSub = Keyboard.addListener(hideEvent, () => setKeyboardVisible(false));
        return () => {
            showSub.remove();
            hideSub.remove();
        };
    }, []);

    const [messages, setMessages] = useState<readonly InboxMessageItem[]>(() => {
        if (InitialMessages !== undefined) return InitialMessages;
        return isUnifiedThread ? [] : [buildFallbackNotificationMessage(Thread)];
    });
    const [loading, setLoading] = useState<boolean>(
        () => InitialMessages === undefined && isUnifiedThread,
    );
    const [loadError, setLoadError] = useState<string | null>(null);
    const [replyText, setReplyText] = useState<string>('');
    const [sendingReply, setSendingReply] = useState<boolean>(false);
    const [replyError, setReplyError] = useState<string | null>(null);
    const [replyStatus, setReplyStatus] = useState<string | null>(null);

    const [loadGeneration, setLoadGeneration] = useState<number>(0);
    const [liveLinkedEntities, setLiveLinkedEntities] = useState<readonly InboxLinkedEntity[]>([]);
    const [liveParticipants, setLiveParticipants] = useState<readonly InboxThreadParticipant[]>([]);
    const [liveChannelIconUrl, setLiveChannelIconUrl] = useState<string | null>(null);
    const [iconLoadFailed, setIconLoadFailed] = useState<boolean>(false);
    const [participantsSheetOpen, setParticipantsSheetOpen] = useState<boolean>(false);
    const [liveMeetingInvite, setLiveMeetingInvite] = useState<
        NonNullable<InboxThreadItem['MeetingInvite']> | null
    >(null);
    const [liveAttachments, setLiveAttachments] = useState<
        NonNullable<InboxThreadItem['Attachments']>
    >([]);
    const [liveConflictCheck, setLiveConflictCheck] = useState<CalendarConflictCheckResult | null>(null);
    const [liveCheckedSourceCount, setLiveCheckedSourceCount] = useState<number>(1);
    const [localInviteRsvpPending, setLocalInviteRsvpPending] = useState<boolean>(false);
    const [localInviteRsvpError, setLocalInviteRsvpError] = useState<string | null>(null);
    const [localInviteStatusOverride, setLocalInviteStatusOverride] = useState<
        'Accepted' | 'Tentative' | 'Declined' | null
    >(null);

    const openInClientTarget = useMemo(
        () => ResolveMobileInboxClientOpenTarget(Thread, messages),
        [Thread, messages],
    );

    const handleOpenInClient = useCallback(async () => {
        if (!openInClientTarget) {
            return;
        }
        if (OnOpenInClient) {
            await OnOpenInClient(openInClientTarget);
            return;
        }
        await OpenInboxClientTargetOnMobile(openInClientTarget, {
            CanOpenURL: (url) => Linking.canOpenURL(url),
            OpenURL: (url) => Linking.openURL(url),
        });
    }, [openInClientTarget, OnOpenInClient]);

    // Reset draft composer ONLY when the thread identity itself changes (never when Star/Read updates Thread props!)
    useEffect(() => {
        setReplyText('');
        setReplyError(null);
        setReplyStatus(null);
        setLiveLinkedEntities([]);
        setLiveParticipants([]);
        setLiveChannelIconUrl(null);
        setIconLoadFailed(false);
        setParticipantsSheetOpen(false);
        setLiveMeetingInvite(null);
        setLiveAttachments([]);
        setLiveConflictCheck(null);
        setLocalInviteRsvpPending(false);
        setLocalInviteRsvpError(null);
        setLocalInviteStatusOverride(null);
    }, [Thread.ThreadKey]);

    useEffect(() => {
        if (InitialMessages !== undefined) {
            setMessages(InitialMessages);
            setLoading(false);
            setLoadError(null);
            return undefined;
        }
        if (!isUnifiedThread) {
            setMessages([buildFallbackNotificationMessage(Thread)]);
            setLoading(false);
            setLoadError(null);
            return undefined;
        }

        let cancelled = false;
        setLoading(true);
        setLoadError(null);
        const loader = OnLoadMessages ?? ((id: string) => LoadInboxThreadMessagesFromMJ(id));
        void loader(Thread.ThreadKey)
            .then((res) => {
                if (cancelled) return;
                if (res.Error) {
                    setLoadError(res.Error);
                }
                if (res.Available) {
                    setMessages(res.Messages);
                }
            })
            .catch((err) => {
                if (cancelled) return;
                setLoadError(
                    err instanceof Error ? err.message : 'Could not load thread messages.',
                );
            })
            .finally(() => {
                if (!cancelled) {
                    setLoading(false);
                }
            });

        // Also hydrate live server-FLS-projected LinkedEntities, Participants, ChannelIconUrl, MeetingInvite & Attachments via Inbox.GetThread
        if (!OnLoadMessages) {
            void LoadUnifiedInboxThreadContextFromMJ(Thread.ThreadKey).then((ctx) => {
                if (cancelled || !ctx.Available) return;
                setLiveLinkedEntities(ctx.LinkedEntities);
                setLiveParticipants(ctx.Participants);
                setLiveChannelIconUrl(ctx.ChannelIconUrl ?? ctx.ThreadAvatarUrl ?? null);
                setLiveMeetingInvite(ctx.MeetingInvite);
                setLiveAttachments(ctx.Attachments);
            });
        }

        return () => {
            cancelled = true;
        };
        // Intentionally keyed on Thread.ThreadKey (not object identity) so Star/Read toggles never re-fetch or wipe drafts.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [Thread.ThreadKey, InitialMessages, OnLoadMessages, isUnifiedThread, loadGeneration]);

    const deduplicatedLinkedEntities = useMemo(
        () =>
            DeduplicateInboxLinkedEntities(
                Thread.LinkedEntities.length > 0 ? Thread.LinkedEntities : liveLinkedEntities,
            ),
        [Thread.LinkedEntities, liveLinkedEntities],
    );
    const effectiveLinkedEntities = useMemo(
        () => deduplicatedLinkedEntities.filter((l) => !l.Dismissed),
        [deduplicatedLinkedEntities],
    );
    const visibleHeaderLinks = useMemo(
        () => effectiveLinkedEntities.slice(0, MAX_INLINE_HEADER_LINK_PILLS),
        [effectiveLinkedEntities],
    );
    const hiddenHeaderLinkCount = Math.max(
        0,
        effectiveLinkedEntities.length - visibleHeaderLinks.length,
    );
    const effectiveChannelIconUrl = useMemo(
        () =>
            ResolveSafeMobileThreadIconUrl({
                ChannelIconUrl: Thread.ChannelIconUrl ?? liveChannelIconUrl,
                ThreadAvatarUrl: Thread.ThreadAvatarUrl ?? liveChannelIconUrl,
            }),
        [Thread.ChannelIconUrl, Thread.ThreadAvatarUrl, liveChannelIconUrl],
    );
    useEffect(() => {
        setIconLoadFailed(false);
    }, [effectiveChannelIconUrl]);

    const participantSummary = useMemo(() => {
        const messageSenders: InboxThreadParticipant[] = messages.map((m) => ({
            Name: m.SenderName,
            Address: m.SenderAddress,
            IsSelf: m.Direction === 'Outbound',
        }));
        const rawParticipants =
            Thread.Participants && Thread.Participants.length > 0
                ? [...Thread.Participants, ...liveParticipants]
                : liveParticipants.length > 0
                  ? liveParticipants
                  : messageSenders;
        return FormatCompactParticipantSummary(rawParticipants);
    }, [Thread.Participants, liveParticipants, messages]);
    const rawEffectiveInvite = Thread.MeetingInvite ?? liveMeetingInvite;
    const effectiveMeetingInvite = useMemo(() => {
        if (!rawEffectiveInvite) return null;
        return localInviteStatusOverride
            ? { ...rawEffectiveInvite, MyResponseStatus: localInviteStatusOverride }
            : rawEffectiveInvite;
    }, [rawEffectiveInvite, localInviteStatusOverride]);
    const effectiveAttachments = useMemo(
        () => (Thread.Attachments && Thread.Attachments.length > 0 ? Thread.Attachments : liveAttachments),
        [Thread.Attachments, liveAttachments],
    );

    // Live cross-calendar conflict check for embedded meeting invites when not injected by props
    useEffect(() => {
        if (
            InviteConflictCheck !== null ||
            !effectiveMeetingInvite?.MessageID ||
            InitialMessages !== undefined ||
            effectiveMeetingInvite.IsCancelled ||
            effectiveMeetingInvite.MeetingMessageType === 'Response'
        ) {
            return undefined;
        }
        let cancelled = false;
        void CheckMobileInviteConflictsInMJ(effectiveMeetingInvite.MessageID).then((res) => {
            if (cancelled || !res.Success || !res.Result) return;
            setLiveConflictCheck(res.Result);
            setLiveCheckedSourceCount(res.CheckedSourceCount);
        });
        return () => {
            cancelled = true;
        };
    }, [
        InviteConflictCheck,
        effectiveMeetingInvite?.MessageID,
        effectiveMeetingInvite?.IsCancelled,
        effectiveMeetingInvite?.MeetingMessageType,
        InitialMessages,
    ]);

    const handleEffectiveRespondToInvite = useCallback(
        (action: CalendarRsvpAction) => {
            if (OnRespondToInvite) {
                OnRespondToInvite(Thread.ThreadKey, action);
                return;
            }
            if (!effectiveMeetingInvite?.MessageID) return;
            const prevStatus = localInviteStatusOverride;
            const nextStatus: 'Accepted' | 'Tentative' | 'Declined' =
                action === 'Accept'
                    ? 'Accepted'
                    : action === 'TentativelyAccept'
                      ? 'Tentative'
                      : 'Declined';
            setLocalInviteRsvpPending(true);
            setLocalInviteRsvpError(null);
            setLocalInviteStatusOverride(nextStatus);
            void RespondToUnifiedInboxInviteInMJ(effectiveMeetingInvite.MessageID, action).then((res) => {
                setLocalInviteRsvpPending(false);
                if (!res.Success) {
                    setLocalInviteStatusOverride(prevStatus);
                    setLocalInviteRsvpError(res.Error ?? 'Unable to send meeting response.');
                }
            });
        },
        [OnRespondToInvite, Thread.ThreadKey, effectiveMeetingInvite?.MessageID, localInviteStatusOverride],
    );

    const handleEffectiveLinkFeedback = useCallback(
        (link: InboxLinkedEntity, action: 'confirm' | 'dismiss') => {
            const targetLinkIds =
                link.LinkIDs && link.LinkIDs.length > 0
                    ? link.LinkIDs
                    : link.LinkID
                      ? [link.LinkID]
                      : [];
            const isFromLiveDetail = Thread.LinkedEntities.length === 0 && targetLinkIds.length > 0;
            if (!isFromLiveDetail) {
                if (action === 'confirm' && OnConfirmLinkedEntity) {
                    OnConfirmLinkedEntity(Thread.ThreadKey, link);
                    return;
                }
                if (action === 'dismiss' && OnDismissLinkedEntity) {
                    OnDismissLinkedEntity(Thread.ThreadKey, link);
                    return;
                }
            }
            if (targetLinkIds.length === 0) return;
            const targetEntityLower = link.EntityName.trim().toLowerCase();
            const targetRecordLower = link.RecordID.trim().toLowerCase();
            const matchesTarget = (l: InboxLinkedEntity): boolean =>
                l.EntityName.trim().toLowerCase() === targetEntityLower &&
                l.RecordID.trim().toLowerCase() === targetRecordLower;
            const priorStateByIdx = new Map<number, { Confirmed?: boolean; Dismissed?: boolean }>();
            setLiveLinkedEntities((prev) =>
                prev.map((l, idx) => {
                    if (!matchesTarget(l)) return l;
                    priorStateByIdx.set(idx, { Confirmed: l.Confirmed, Dismissed: l.Dismissed });
                    return action === 'confirm'
                        ? { ...l, Confirmed: true, Dismissed: false }
                        : { ...l, Dismissed: true, Confirmed: false };
                }),
            );
            void Promise.allSettled(
                targetLinkIds.map((linkId) => SubmitUnifiedInboxLinkFeedbackInMJ(linkId, action)),
            ).then((settled) => {
                const failedIds: string[] = [];
                settled.forEach((outcome, i) => {
                    if (outcome.status === 'rejected') {
                        const failedId = targetLinkIds[i];
                        if (failedId) failedIds.push(failedId);
                    }
                });
                if (failedIds.length === 0) return;
                setLiveLinkedEntities((prev) =>
                    prev.map((l, idx) => {
                        if (!matchesTarget(l)) return l;
                        const prior = priorStateByIdx.get(idx);
                        return {
                            ...l,
                            LinkID: failedIds[0] ?? l.LinkID,
                            LinkIDs: failedIds,
                            Confirmed: prior?.Confirmed,
                            Dismissed: prior?.Dismissed,
                        };
                    }),
                );
            });
        },
        [Thread.LinkedEntities.length, Thread.ThreadKey, OnConfirmLinkedEntity, OnDismissLinkedEntity],
    );

    const handleRetryLoad = useCallback(() => {
        setLoadGeneration((prev) => prev + 1);
    }, []);

    const handleSendReply = useCallback(async () => {
        const cleanBody = replyText.trim();
        if (!cleanBody || sendingReply) return;

        setSendingReply(true);
        setReplyError(null);
        setReplyStatus(null);
        try {
            const sender = OnSendReply ?? ((p: SendInboxReplyParams) => SendInboxThreadReplyToMJ(p));
            const result = await sender({
                ThreadID: Thread.ThreadKey,
                AccountID: Thread.AccountID ?? null,
                Subject: Thread.Subject.startsWith('Re:') ? Thread.Subject : `Re: ${Thread.Subject}`,
                BodyPlainText: cleanBody,
                ExternalAcknowledged: Thread.IsExternal ? true : undefined,
            });
            if (!result.Success) {
                setReplyError(result.Error || 'Could not send reply.');
                return;
            }
            const optimisticOutbound: InboxMessageItem = {
                ID: result.MessageID || `local-reply-${Date.now()}`,
                ThreadID: Thread.ThreadKey,
                Direction: 'Outbound',
                MessageKind: 'Reply',
                SourceChannelKind: Thread.Channel,
                SenderName: 'You',
                SenderAddress: null,
                Subject: Thread.Subject,
                BodyText: cleanBody,
                ReceivedAtIso: new Date().toISOString(),
                ReceivedLabel: 'now',
                IsRead: true,
                IsDraft: false,
                OutboxState: result.OutboxState ?? 'Queued',
            };
            setMessages((prev) => [...prev, optimisticOutbound]);
            setReplyText('');
            setReplyStatus(
                result.OutboxState && result.OutboxState.toLowerCase() === 'sent'
                    ? 'Reply sent'
                    : 'Reply queued',
            );
        } catch (err) {
            setReplyError(err instanceof Error ? err.message : 'Could not send reply.');
        } finally {
            setSendingReply(false);
        }
    }, [replyText, sendingReply, OnSendReply, Thread]);

    const channelColor = ResolveInboxChannelAccent(Thread.Channel, Colors);
    // Normalization also maps unsupported channels to email. Require a positive raw kind
    // before inferring self by address, otherwise keep the normal two-peer header.
    const rawSourceChannelKind = Thread.RawSourceChannelKind?.trim() ||
        messages.find(m => UUIDsEqual(m.ThreadID, Thread.ThreadKey) && m.RawSourceChannelKind?.trim())?.RawSourceChannelKind;
    const currentEmail = CurrentUserEmail?.trim().toLowerCase();
    const isDirectEmail = rawSourceChannelKind && IsEmailSourceChannel(Thread.Channel, rawSourceChannelKind) &&
        participantSummary.AllParticipants.length <= 2 &&
        participantSummary.AllParticipants.some(p => p.IsSelf || (currentEmail && p.Address?.trim().toLowerCase() === currentEmail));
    const showParticipants = participantSummary.TotalCount >= 2 && !isDirectEmail;
    const priorityColors = Thread.Priority
        ? ResolveInboxPriorityColors(Thread.Priority, Colors)
        : null;
    const [connectedSheetOpen, setConnectedSheetOpen] = useState<boolean>(InitialConnectedSheetOpen);
    const [selectedLinkRecordId, setSelectedLinkRecordId] = useState<string | null>(null);
    const [selectedLinkEntityName, setSelectedLinkEntityName] = useState<string | null>(null);
    const canSendReply = replyText.trim().length > 0 && !sendingReply;

    // Pre-sanitize eligible HTML emails ONCE per message/theme change (never on reply keystrokes).
    const preparedHtmlByMessageId = useMemo(() => {
        const lightInk = DeriveMobileTheme('light').Colors.ink;
        const darkInk = DeriveMobileTheme('dark').Colors.ink;
        const map = new Map<string, string>();
        for (const msg of messages) {
            if (!msg.BodyHTML) continue;
            const surfaceColor = msg.Direction === 'Outbound' ? Colors.brandSoft : Colors.surface;
            const sanitized = PrepareRenderableEmailHtml(
                msg.BodyHTML,
                msg.SourceChannelKind,
                msg.RawSourceChannelKind,
                {
                    IsDark,
                    BaseSurfaceColor: surfaceColor,
                    OnLightInk: lightInk,
                    OnDarkInk: darkInk,
                    BrandColor: Colors.brand,
                },
            );
            if (sanitized) {
                map.set(msg.ID, sanitized);
            }
        }
        return map;
    }, [messages, IsDark, Colors.brand, Colors.brandSoft, Colors.surface]);

    const handleProposeNewTime = useCallback((slots: readonly CalendarSuggestedTimeSlot[]) => {
        const best = slots[0];
        const proposal = best
            ? `Could we move this meeting to ${best.Label}?`
            : 'Could we propose an alternate time for this meeting?';
        setReplyText((prev) => (prev.trim().length > 0 ? `${prev}\n${proposal}` : proposal));
    }, []);

    const topBarHorizPad = ComputeHorizontalSafePadding(viewport.Insets, Spacing.md);
    const scrollHorizPad = ComputeHorizontalSafePadding(viewport.Insets, Spacing.lg);
    const replyBottomPad = keyboardVisible
        ? Spacing.sm
        : Math.max(viewport.Insets.bottom, Spacing.sm);

    return (
        <KeyboardAvoidingView
            style={styles.container}
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            testID="mobile-inbox-thread-detail"
        >
            <View
                style={[
                    styles.topBar,
                    viewport.IsLandscape && styles.topBarLandscape,
                    topBarHorizPad,
                ]}
                testID="inbox-detail-topbar"
            >
                <Pressable
                    testID="inbox-detail-back"
                    accessibilityRole="button"
                    accessibilityLabel="Back to Inbox"
                    onPress={OnBack}
                    style={styles.backBtn}
                >
                    <Icons.ChevronLeft size={18} color={Colors.brand} />
                    <Text style={styles.backLabel}>Inbox</Text>
                </Pressable>

                <View style={styles.topActions}>
                    <Pressable
                        testID="inbox-detail-mark-read"
                        hitSlop={4}
                        accessibilityRole="button"
                        accessibilityLabel={Thread.IsUnread ? 'Mark Read' : 'Mark Unread'}
                        onPress={() => OnToggleRead(Thread.ThreadKey, Thread.IsUnread)}
                        style={[styles.iconActionBtn, Thread.IsUnread && styles.iconActionBtnActive]}
                    >
                        <Icons.Check size={15} color={Thread.IsUnread ? Colors.brand : Colors.ink2} />
                    </Pressable>
                    {OnSnooze ? (
                        <Pressable
                            testID="inbox-detail-snooze"
                            hitSlop={4}
                            accessibilityRole="button"
                            accessibilityLabel={`Snooze ${Thread.Subject}`}
                            onPress={() => OnSnooze(Thread.ThreadKey)}
                            style={styles.iconActionBtn}
                        >
                            <Icons.Clock size={15} color={Colors.ink2} />
                        </Pressable>
                    ) : null}
                    {OnToggleStar ? (
                        <Pressable
                            testID="inbox-detail-star"
                            hitSlop={4}
                            accessibilityRole="button"
                            accessibilityLabel={Thread.IsStarred ? 'Unstar thread' : 'Star thread'}
                            onPress={() => OnToggleStar(Thread.ThreadKey)}
                            style={styles.iconActionBtn}
                        >
                            <Icons.Star
                                size={15}
                                color={Thread.IsStarred ? Colors.agentAnalyst : Colors.ink2}
                            />
                        </Pressable>
                    ) : null}
                    {CanArchiveInboxThread(Thread) ? (
                        <Pressable
                            testID="inbox-detail-archive"
                            hitSlop={4}
                            accessibilityRole="button"
                            accessibilityLabel={`Archive ${Thread.Subject}`}
                            onPress={() => OnArchive(Thread.ThreadKey)}
                            style={styles.iconActionBtn}
                        >
                            <Icons.Archive size={15} color={Colors.ink2} />
                        </Pressable>
                    ) : null}
                    {CanDeleteInboxThread(Thread) && OnDelete ? (
                        <Pressable
                            testID="inbox-detail-delete"
                            hitSlop={4}
                            accessibilityRole="button"
                            accessibilityLabel={`Delete ${Thread.Subject}`}
                            onPress={() => OnDelete(Thread.ThreadKey)}
                            style={[styles.iconActionBtn, styles.iconActionBtnDanger]}
                        >
                            <Icons.Trash size={15} color={Colors.danger} />
                        </Pressable>
                    ) : null}
                </View>
            </View>

            <ScrollView
                style={styles.scroll}
                contentContainerStyle={[
                    styles.scrollContent,
                    scrollHorizPad,
                    !isUnifiedThread && { paddingBottom: Math.max(viewport.Insets.bottom + 16, Spacing.xxl) },
                ]}
                showsVerticalScrollIndicator={false}
            >
                <View style={viewport.IsLandscape ? styles.landscapeColumn : undefined}>
                <View style={styles.headerCard}>
                    <View style={styles.headerTitleRow}>
                        {effectiveChannelIconUrl && !iconLoadFailed ? (
                            <View
                                style={styles.headerChannelIconWrap}
                                testID="inbox-detail-channel-icon"
                            >
                                <Image
                                    source={{ uri: effectiveChannelIconUrl }}
                                    style={styles.headerChannelIconImage}
                                    accessibilityLabel={Thread.ContainerName || Thread.Subject}
                                    onError={() => setIconLoadFailed(true)}
                                />
                            </View>
                        ) : null}
                        <View style={styles.headerTitleCol}>
                            {Thread.ContainerName || Thread.SubContainerName ? (
                                <Text style={styles.headerEyebrow} numberOfLines={1}>
                                    {[
                                        Thread.ContainerName,
                                        Thread.SubContainerName
                                            ? `#${Thread.SubContainerName.replace(/^#/, '')}`
                                            : null,
                                    ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                </Text>
                            ) : null}
                            <Text style={styles.subject} testID="inbox-detail-subject">
                                {Thread.Subject}
                            </Text>
                        </View>
                    </View>

                    {showParticipants ? (
                        <Pressable
                            testID="inbox-detail-participants-trigger"
                            accessibilityRole="button"
                            accessibilityLabel={`View ${participantSummary.AllParticipants.length} participants`}
                            onPress={() => setParticipantsSheetOpen(true)}
                            style={styles.participantsRow}
                        >
                            <View style={styles.participantAvatarStack}>
                                {participantSummary.DisplayParticipants.map((pt, idx) => (
                                    <View
                                        key={`${pt.ExternalUserID ?? pt.Address ?? pt.Name}-${idx}`}
                                        style={[
                                            styles.participantMiniAvatar,
                                            idx > 0 && styles.participantMiniAvatarOverlap,
                                        ]}
                                    >
                                        <Text style={styles.participantMiniAvatarText}>
                                            {senderInitials(pt.Name)}
                                        </Text>
                                    </View>
                                ))}
                            </View>
                            <Text
                                style={styles.participantsSummaryText}
                                testID="inbox-detail-participants-summary"
                                numberOfLines={1}
                            >
                                {participantSummary.SummaryText}
                            </Text>
                            <Icons.ChevronRight size={13} color={Colors.ink3} />
                        </Pressable>
                    ) : null}

                    <View style={styles.pillRow}>
                        <View style={[styles.channelPill, { borderColor: channelColor }]}>
                            <Text style={[styles.channelPillText, { color: channelColor }]}>
                                {INBOX_CHANNEL_LABELS[Thread.Channel]}
                            </Text>
                        </View>
                        {Thread.Priority && priorityColors ? (
                            <View
                                testID="inbox-detail-priority-pill"
                                style={[styles.priorityPill, { backgroundColor: priorityColors.Bg }]}
                            >
                                <Text style={[styles.priorityPillText, { color: priorityColors.Text }]}>
                                    {Thread.Priority}
                                </Text>
                            </View>
                        ) : null}
                        {Thread.IsExternal ? (
                            <View style={styles.externalPill} testID="inbox-detail-external-pill">
                                <Text style={styles.externalPillText}>External</Text>
                            </View>
                        ) : null}
                        {Thread.IsShared ? (
                            <View style={styles.metaPill}>
                                <Text style={styles.metaPillText}>Shared</Text>
                            </View>
                        ) : null}
                        {Thread.IsUnread ? (
                            <View style={styles.unreadPill} testID="inbox-detail-unread-pill">
                                <Text style={styles.unreadPillText}>Unread</Text>
                            </View>
                        ) : null}
                        {openInClientTarget ? (
                            <Pressable
                                testID="inbox-detail-open-in-client"
                                hitSlop={4}
                                accessibilityRole="button"
                                accessibilityLabel={`Open in ${openInClientTarget.Label}`}
                                onPress={() => {
                                    void handleOpenInClient();
                                }}
                                style={styles.openInClientPill}
                            >
                                <Icons.ExternalLink size={12} color={Colors.brand} />
                                <Text style={styles.openInClientPillText} numberOfLines={1}>
                                    {`Open in ${openInClientTarget.Label}`}
                                </Text>
                            </Pressable>
                        ) : null}
                    </View>

                    {effectiveLinkedEntities.length > 0 ? (
                        <View style={styles.pillRow} testID="inbox-detail-linked-pills-row">
                            {visibleHeaderLinks.map((linked) => {
                                const tone = ResolveSemanticLinkColors(linked.SemanticKind, Colors);
                                const hasRichContext = Boolean(
                                    linked.Confidence != null ||
                                        linked.Rationale ||
                                        (linked.MetadataRows && linked.MetadataRows.length > 0) ||
                                        OnConfirmLinkedEntity ||
                                        OnDismissLinkedEntity,
                                );
                                return (
                                    <Pressable
                                        key={`${linked.EntityName}:${linked.RecordID}`}
                                        testID={`inbox-detail-entity-${linked.RecordID}`}
                                        accessibilityRole="button"
                                        onPress={() => {
                                            if (hasRichContext) {
                                                setSelectedLinkRecordId(linked.RecordID);
                                                setSelectedLinkEntityName(linked.EntityName);
                                                setConnectedSheetOpen(true);
                                            } else {
                                                OnOpenEntityRecord?.(linked.EntityName, linked.RecordID);
                                            }
                                        }}
                                        style={[
                                            styles.entityPill,
                                            { backgroundColor: tone.Bg, borderColor: tone.Border },
                                        ]}
                                    >
                                        <Icons.Database size={11} color={tone.Text} />
                                        <Text
                                            style={[styles.entityPillText, { color: tone.Text }]}
                                            numberOfLines={1}
                                        >
                                            {linked.Label}
                                        </Text>
                                    </Pressable>
                                );
                            })}
                            <Pressable
                                testID="inbox-detail-connected-sheet-trigger"
                                accessibilityRole="button"
                                onPress={() => {
                                    setSelectedLinkRecordId(effectiveLinkedEntities[0]?.RecordID ?? null);
                                    setSelectedLinkEntityName(effectiveLinkedEntities[0]?.EntityName ?? null);
                                    setConnectedSheetOpen(true);
                                }}
                                style={styles.metaPill}
                            >
                                <Text style={styles.metaPillText}>
                                    {hiddenHeaderLinkCount > 0
                                        ? `+${hiddenHeaderLinkCount} · Connected (${effectiveLinkedEntities.length})`
                                        : `Connected (${effectiveLinkedEntities.length})`}
                                </Text>
                            </Pressable>
                        </View>
                    ) : null}
                </View>

                {effectiveMeetingInvite ? (
                    <MobileThreadInviteCard
                        Invite={effectiveMeetingInvite}
                        ConflictCheck={InviteConflictCheck ?? liveConflictCheck}
                        CheckedSourceCount={
                            InviteConflictCheck ? InviteCheckedSourceCount : liveCheckedSourceCount
                        }
                        IsRsvpPending={IsInviteRsvpPending || localInviteRsvpPending}
                        RsvpError={InviteRsvpError ?? localInviteRsvpError}
                        OnRespond={handleEffectiveRespondToInvite}
                        OnProposeNewTime={handleProposeNewTime}
                    />
                ) : null}

                {effectiveAttachments.length > 0 ? (
                    <MobileThreadAttachments Attachments={effectiveAttachments} />
                ) : null}

                {loadError ? (
                    <View style={styles.errorBanner} testID="inbox-detail-error">
                        <Text style={styles.errorBannerText}>{loadError}</Text>
                        <Pressable
                            testID="inbox-detail-retry"
                            accessibilityRole="button"
                            onPress={handleRetryLoad}
                            style={styles.retryBtn}
                        >
                            <Text style={styles.retryBtnText}>Retry</Text>
                        </Pressable>
                    </View>
                ) : null}

                {loading ? (
                    <View style={styles.loadingState} testID="inbox-detail-loading">
                        <ActivityIndicator size="small" color={Colors.brand} />
                        <Text style={styles.loadingText}>Loading messages…</Text>
                    </View>
                ) : messages.length === 0 ? (
                    <View style={styles.emptyMessages} testID="inbox-detail-empty">
                        <Icons.MessageSquare size={22} color={Colors.ink3} />
                        <Text style={styles.emptyMessagesTitle}>No messages in this thread</Text>
                        <Text style={styles.emptyMessagesSub}>
                            {SanitizeInboxSnippet(Thread.Preview) || 'No preview available.'}
                        </Text>
                    </View>
                ) : (
                    <View style={styles.messagesList} testID="inbox-detail-messages">
                        {messages.map((msg) => {
                            const isOutbound = msg.Direction === 'Outbound';
                            return (
                                <View
                                    key={msg.ID}
                                    testID={`inbox-message-${msg.ID}`}
                                    style={[
                                        styles.messageCard,
                                        isOutbound && styles.messageCardOutbound,
                                    ]}
                                >
                                    <View style={styles.messageHeader}>
                                        <View
                                            style={[
                                                styles.avatar,
                                                isOutbound && styles.avatarOutbound,
                                            ]}
                                        >
                                            <Text
                                                style={[
                                                    styles.avatarText,
                                                    isOutbound && styles.avatarTextOutbound,
                                                ]}
                                            >
                                                {senderInitials(msg.SenderName)}
                                            </Text>
                                        </View>
                                        <View style={styles.messageAuthorCol}>
                                            <Text style={styles.messageSender} numberOfLines={1}>
                                                {msg.SenderName}
                                            </Text>
                                            {msg.SenderAddress ? (
                                                <Text style={styles.messageAddress} numberOfLines={1}>
                                                    {msg.SenderAddress}
                                                </Text>
                                            ) : null}
                                        </View>
                                        <View style={styles.messageMetaRight}>
                                            <Text style={styles.messageTime}>{msg.ReceivedLabel}</Text>
                                            {msg.OutboxState &&
                                            msg.OutboxState.toLowerCase() !== 'none' &&
                                            msg.OutboxState.toLowerCase() !== 'sent' ? (
                                                <View style={styles.outboxPill}>
                                                    <Text style={styles.outboxPillText}>
                                                        {msg.OutboxState}
                                                    </Text>
                                                </View>
                                            ) : null}
                                        </View>
                                    </View>
                                    {preparedHtmlByMessageId.has(msg.ID) && msg.BodyHTML ? (
                                        <MobileHtmlEmailBody
                                            Html={msg.BodyHTML}
                                            PreSanitizedHtml={preparedHtmlByMessageId.get(msg.ID)}
                                            FallbackPlainText={
                                                msg.BodyText?.trim() || '(Empty message)'
                                            }
                                            SurfaceBackground={
                                                isOutbound ? Colors.brandSoft : Colors.surface
                                            }
                                            TestID={`inbox-message-html-${msg.ID}`}
                                        />
                                    ) : (
                                        <Text style={styles.messageBody} selectable>
                                            {msg.BodyText?.trim() || '(Empty message)'}
                                        </Text>
                                    )}
                                </View>
                            );
                        })}
                    </View>
                )}
                </View>
            </ScrollView>

            {isUnifiedThread ? (
                <View
                    style={[
                        styles.replyContainer,
                        topBarHorizPad,
                        { paddingBottom: replyBottomPad },
                    ]}
                    testID="inbox-reply-composer"
                >
                    <View style={viewport.IsLandscape ? styles.landscapeColumn : undefined}>
                    {Thread.IsExternal ? (
                        <View style={styles.externalNotice}>
                            <Icons.Shield size={12} color={Colors.warn} />
                            <Text style={styles.externalNoticeText}>
                                External recipients will receive this reply
                            </Text>
                        </View>
                    ) : null}
                    {replyError ? (
                        <View style={styles.replyErrorBanner} testID="inbox-reply-error">
                            <Text style={styles.replyErrorText}>{replyError}</Text>
                        </View>
                    ) : null}
                    {replyStatus ? (
                        <View style={styles.replySuccessBanner} testID="inbox-reply-status">
                            <Icons.Check size={12} color={Colors.positive} />
                            <Text style={styles.replySuccessText}>{replyStatus}</Text>
                        </View>
                    ) : null}
                    <View style={styles.replyInputRow}>
                        <TextInput
                            testID="inbox-reply-input"
                            style={styles.replyInput}
                            value={replyText}
                            onChangeText={(next) => {
                                setReplyText(next);
                                if (replyError) setReplyError(null);
                                if (replyStatus) setReplyStatus(null);
                            }}
                            placeholder="Write a quick reply…"
                            placeholderTextColor={Colors.ink3}
                            multiline
                            editable={!sendingReply}
                        />
                        <Pressable
                            testID="inbox-reply-send"
                            accessibilityRole="button"
                            accessibilityLabel="Send reply"
                            accessibilityState={{ disabled: !canSendReply }}
                            disabled={!canSendReply}
                            onPress={() => void handleSendReply()}
                            style={[
                                styles.sendBtn,
                                canSendReply ? styles.sendBtnActive : styles.sendBtnDisabled,
                            ]}
                        >
                            {sendingReply ? (
                                <ActivityIndicator size="small" color={Colors.inverse} />
                            ) : (
                                <Icons.Send
                                    size={16}
                                    color={canSendReply ? Colors.inverse : Colors.ink3}
                                />
                            )}
                        </Pressable>
                    </View>
                    </View>
                </View>
            ) : null}
            <MobileConnectedRecordsSheet
                Visible={connectedSheetOpen}
                Links={effectiveLinkedEntities}
                InitialSelectedRecordID={selectedLinkRecordId}
                InitialSelectedEntityName={selectedLinkEntityName}
                OnClose={() => setConnectedSheetOpen(false)}
                OnConfirmLink={
                    OnConfirmLinkedEntity ||
                    effectiveLinkedEntities.some((l) => Boolean(l.LinkID || (l.LinkIDs && l.LinkIDs.length > 0)))
                        ? (link) => handleEffectiveLinkFeedback(link, 'confirm')
                        : undefined
                }
                OnDismissLink={
                    OnDismissLinkedEntity ||
                    effectiveLinkedEntities.some((l) => Boolean(l.LinkID || (l.LinkIDs && l.LinkIDs.length > 0)))
                        ? (link) => handleEffectiveLinkFeedback(link, 'dismiss')
                        : undefined
                }
                OnOpenRecord={(entityName, recordID) => {
                    setConnectedSheetOpen(false);
                    OnOpenEntityRecord?.(entityName, recordID);
                }}
            />
            {participantsSheetOpen ? (
                <LockAwareModal
                    visible={participantsSheetOpen}
                    transparent
                    animationType="slide"
                    onRequestClose={() => setParticipantsSheetOpen(false)}
                    testID="mobile-participants-modal"
                >
                    <View style={styles.sheetBackdrop}>
                        <View
                            style={[
                                styles.sheetScrim,
                                IsDark && styles.sheetScrimDark,
                            ]}
                            pointerEvents="none"
                        />
                        <Pressable
                            style={styles.sheetBackdropDismiss}
                            onPress={() => setParticipantsSheetOpen(false)}
                            accessibilityLabel="Close participants sheet"
                        />
                        <View style={styles.participantsSheet} testID="mobile-participants-sheet">
                            <View style={styles.sheetHandle} />
                            <View style={styles.participantsSheetTopRow}>
                                <Text style={styles.participantsSheetTitle}>
                                    Participants ({participantSummary.AllParticipants.length})
                                </Text>
                                <Pressable
                                    testID="participants-sheet-close-btn"
                                    accessibilityRole="button"
                                    accessibilityLabel="Close participants"
                                    onPress={() => setParticipantsSheetOpen(false)}
                                    style={styles.sheetCloseBtn}
                                >
                                    <Icons.X size={16} color={Colors.ink2} />
                                </Pressable>
                            </View>
                            <ScrollView
                                style={styles.participantsSheetScroll}
                                contentContainerStyle={styles.participantsSheetList}
                                showsVerticalScrollIndicator={false}
                            >
                                {participantSummary.AllParticipants.map((pt, idx) => (
                                    <View
                                        key={`${pt.ExternalUserID ?? pt.Address ?? pt.Name}-${idx}`}
                                        testID={`participant-row-${idx}`}
                                        style={styles.participantSheetRow}
                                    >
                                        <View style={styles.avatar}>
                                            <Text style={styles.avatarText}>
                                                {senderInitials(pt.Name)}
                                            </Text>
                                        </View>
                                        <View style={styles.participantSheetInfo}>
                                            <Text
                                                style={styles.participantSheetName}
                                                numberOfLines={1}
                                            >
                                                {pt.Name}
                                                {pt.IsSelf ? ' (You)' : ''}
                                            </Text>
                                            {pt.Address ? (
                                                <Text
                                                    style={styles.participantSheetAddr}
                                                    numberOfLines={1}
                                                >
                                                    {pt.Address}
                                                </Text>
                                            ) : null}
                                        </View>
                                        {pt.IsExternal ? (
                                            <View style={styles.externalPill}>
                                                <Text style={styles.externalPillText}>External</Text>
                                            </View>
                                        ) : null}
                                    </View>
                                ))}
                            </ScrollView>
                        </View>
                    </View>
                </LockAwareModal>
            ) : null}
        </KeyboardAvoidingView>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        container: { flex: 1, backgroundColor: Colors.bg },
        topBar: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingVertical: Spacing.sm,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line2,
            backgroundColor: Colors.bg,
            gap: Spacing.sm,
        },
        topBarLandscape: {
            height: COMPACT_HEADER_HEIGHT_PX,
            paddingVertical: 0,
        },
        landscapeColumn: {
            width: '100%',
            maxWidth: LANDSCAPE_MAX_CONTENT_WIDTH_PX,
            alignSelf: 'center',
            gap: Spacing.md,
        },
        backBtn: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            paddingVertical: 6,
            paddingHorizontal: 6,
            borderRadius: Radius.md,
            flexShrink: 0,
        },
        backLabel: { fontSize: 15, fontWeight: Type.semibold, color: Colors.brand },
        topActions: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            flexShrink: 0,
        },
        iconActionBtn: {
            width: 34,
            height: 34,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
        },
        iconActionBtnActive: {
            backgroundColor: Colors.brandSoft,
            borderColor: Colors.brand,
        },
        iconActionBtnDanger: {
            backgroundColor: Colors.dangerSoft,
            borderColor: Colors.danger,
        },
        scroll: { flex: 1 },
        scrollContent: { paddingTop: Spacing.lg, paddingBottom: Spacing.xxl, gap: Spacing.md },
        headerCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 14,
            gap: 10,
            ...Shadow.card,
        },
        headerTitleRow: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
        },
        headerChannelIconWrap: {
            width: 38,
            height: 38,
            borderRadius: Radius.md,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            backgroundColor: Colors.surface2,
            overflow: 'hidden',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
        },
        headerChannelIconImage: {
            width: 38,
            height: 38,
            borderRadius: Radius.md,
        },
        headerTitleCol: {
            flex: 1,
            minWidth: 0,
            gap: 2,
        },
        headerEyebrow: {
            fontSize: 11.5,
            fontWeight: Type.semibold,
            color: Colors.ink3,
        },
        participantsRow: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingVertical: 4,
            paddingHorizontal: 8,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface2,
        },
        participantAvatarStack: {
            flexDirection: 'row',
            alignItems: 'center',
        },
        participantMiniAvatar: {
            width: 22,
            height: 22,
            borderRadius: 11,
            backgroundColor: Colors.brandSoft,
            borderWidth: 1.5,
            borderColor: Colors.surface,
            alignItems: 'center',
            justifyContent: 'center',
        },
        participantMiniAvatarOverlap: {
            marginLeft: -7,
        },
        participantMiniAvatarText: {
            fontSize: 9.5,
            fontWeight: Type.bold,
            color: Colors.brand,
        },
        participantsSummaryText: {
            flex: 1,
            fontSize: 12,
            fontWeight: Type.medium,
            color: Colors.ink2,
        },
        openInClientPill: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            paddingHorizontal: 9,
            paddingVertical: 3,
            borderRadius: Radius.pill,
            borderWidth: 1,
            borderColor: Colors.line2,
            backgroundColor: Colors.surface2,
        },
        openInClientPillText: {
            fontSize: 11.5,
            fontWeight: Type.semibold,
            color: Colors.brand,
        },
        sheetBackdrop: {
            flex: 1,
            justifyContent: 'flex-end',
            position: 'relative',
        },
        sheetScrim: {
            ...StyleSheet.absoluteFillObject,
            backgroundColor: Colors.ink,
            opacity: 0.42,
        },
        sheetScrimDark: {
            backgroundColor: Colors.bg,
            opacity: 0.68,
        },
        sheetBackdropDismiss: {
            flex: 1,
            zIndex: 1,
        },
        participantsSheet: {
            zIndex: 2,
            backgroundColor: Colors.surface,
            borderTopLeftRadius: Radius.xl,
            borderTopRightRadius: Radius.xl,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            maxHeight: '72%',
            paddingBottom: Spacing.xl,
        },
        sheetHandle: {
            width: 38,
            height: 4,
            borderRadius: 2,
            backgroundColor: Colors.line3,
            alignSelf: 'center',
            marginTop: Spacing.sm,
            marginBottom: Spacing.xs,
        },
        participantsSheetTopRow: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingHorizontal: Spacing.lg,
            paddingVertical: Spacing.sm,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line,
        },
        participantsSheetTitle: {
            fontSize: 16,
            fontWeight: Type.bold,
            color: Colors.ink,
        },
        sheetCloseBtn: {
            width: 30,
            height: 30,
            borderRadius: 15,
            backgroundColor: Colors.surface2,
            alignItems: 'center',
            justifyContent: 'center',
        },
        participantsSheetScroll: {
            flexGrow: 0,
        },
        participantsSheetList: {
            paddingHorizontal: Spacing.lg,
            paddingTop: Spacing.sm,
            paddingBottom: Spacing.lg,
            gap: Spacing.sm,
        },
        participantSheetRow: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            paddingVertical: 4,
        },
        participantSheetInfo: {
            flex: 1,
            minWidth: 0,
        },
        participantSheetName: {
            fontSize: 14,
            fontWeight: Type.semibold,
            color: Colors.ink,
        },
        participantSheetAddr: {
            fontSize: 12,
            color: Colors.ink3,
        },
        subject: {
            fontSize: 18,
            fontWeight: Type.bold,
            color: Colors.ink,
            letterSpacing: -0.3,
            lineHeight: 24,
        },
        pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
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
        externalPill: {
            paddingHorizontal: 9,
            paddingVertical: 3.5,
            borderRadius: Radius.pill,
            backgroundColor: Colors.warnSoft,
            flexShrink: 0,
        },
        externalPillText: { fontSize: 11, fontWeight: Type.semibold, color: Colors.warn },
        metaPill: {
            paddingHorizontal: 9,
            paddingVertical: 3.5,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
            flexShrink: 0,
        },
        metaPillText: { fontSize: 11, fontWeight: Type.medium, color: Colors.ink3 },
        unreadPill: {
            paddingHorizontal: 9,
            paddingVertical: 3.5,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brandSoft,
            flexShrink: 0,
        },
        unreadPillText: { fontSize: 11, fontWeight: Type.bold, color: Colors.brand },
        entityPill: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            paddingHorizontal: 9,
            paddingVertical: 3.5,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brandSoft,
            maxWidth: 220,
            flexShrink: 0,
        },
        entityPillText: { fontSize: 11, fontWeight: Type.semibold, color: Colors.brand },
        errorBanner: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            paddingHorizontal: 12,
            paddingVertical: 9,
            borderRadius: Radius.md,
            backgroundColor: Colors.dangerSoft,
        },
        errorBannerText: { flex: 1, fontSize: 12.5, color: Colors.danger, fontWeight: Type.medium },
        retryBtn: {
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: Radius.sm,
            backgroundColor: Colors.surface,
        },
        retryBtnText: { fontSize: 12, fontWeight: Type.semibold, color: Colors.ink },
        loadingState: {
            alignItems: 'center',
            justifyContent: 'center',
            paddingVertical: 40,
            gap: 8,
        },
        loadingText: { fontSize: 13, color: Colors.ink3 },
        emptyMessages: {
            alignItems: 'center',
            paddingVertical: 36,
            paddingHorizontal: Spacing.lg,
            gap: 6,
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        emptyMessagesTitle: { fontSize: 15, fontWeight: Type.semibold, color: Colors.ink },
        emptyMessagesSub: { fontSize: 13, color: Colors.ink3, textAlign: 'center', lineHeight: 19 },
        messagesList: { gap: Spacing.sm },
        messageCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 14,
            gap: 10,
            ...Shadow.card,
        },
        messageCardOutbound: {
            backgroundColor: Colors.brandSoft,
            borderColor: Colors.brand,
        },
        messageHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
        avatar: {
            width: 32,
            height: 32,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
        },
        avatarOutbound: { backgroundColor: Colors.brand },
        avatarText: { fontSize: 12, fontWeight: Type.bold, color: Colors.ink2 },
        avatarTextOutbound: { color: Colors.inverse },
        messageAuthorCol: { flex: 1, minWidth: 0 },
        messageSender: { fontSize: 13.5, fontWeight: Type.semibold, color: Colors.ink },
        messageAddress: { fontSize: 11.5, color: Colors.ink3, marginTop: 1 },
        messageMetaRight: { alignItems: 'flex-end', gap: 4, flexShrink: 0 },
        messageTime: { fontSize: 11.5, color: Colors.ink3 },
        outboxPill: {
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        outboxPillText: { fontSize: 10, fontWeight: Type.semibold, color: Colors.ink2 },
        messageBody: { fontSize: 14, color: Colors.ink, lineHeight: 21 },
        replyContainer: {
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: Colors.line2,
            backgroundColor: Colors.surface,
            paddingTop: Spacing.sm,
            gap: Spacing.xs,
        },
        externalNotice: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: Radius.sm,
            backgroundColor: Colors.warnSoft,
        },
        externalNoticeText: { fontSize: 11.5, fontWeight: Type.medium, color: Colors.warn },
        replyErrorBanner: {
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: Radius.sm,
            backgroundColor: Colors.dangerSoft,
        },
        replyErrorText: { fontSize: 12, fontWeight: Type.medium, color: Colors.danger },
        replySuccessBanner: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 5,
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: Radius.sm,
            backgroundColor: Colors.positiveSoft,
        },
        replySuccessText: { fontSize: 12, fontWeight: Type.semibold, color: Colors.positive },
        replyInputRow: {
            flexDirection: 'row',
            alignItems: 'flex-end',
            gap: Spacing.sm,
            backgroundColor: Colors.surface2,
            borderRadius: Radius.composer,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            paddingLeft: 12,
            paddingRight: 6,
            paddingVertical: 6,
        },
        replyInput: {
            flex: 1,
            minHeight: 36,
            maxHeight: 110,
            fontSize: 14,
            color: Colors.ink,
            paddingVertical: 6,
        },
        sendBtn: {
            width: 36,
            height: 36,
            borderRadius: Radius.pill,
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
        },
        sendBtnActive: { backgroundColor: Colors.brand },
        sendBtnDisabled: { backgroundColor: Colors.surface },
    });
