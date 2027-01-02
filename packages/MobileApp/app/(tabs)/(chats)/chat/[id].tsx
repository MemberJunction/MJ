import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    ActivityIndicator,
    Keyboard,
    KeyboardAvoidingView,
    Platform,
    Pressable,
    RefreshControl,
    ScrollView,
    StyleSheet,
    Text,
    View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useMMKVBoolean, useMMKVString } from 'react-native-mmkv';
import * as Clipboard from 'expo-clipboard';
import { AgentAvatar } from '@/components/AgentAvatar';
import { AgentAvatarStack } from '@/components/AgentAvatarStack';
import { Icons } from '@/components/Icon';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import {
    AdaptAgentRef,
    AdaptConversation,
    AdaptConversationToSummary,
    type AdaptedAgentRef,
    type AdaptedMessage,
} from '@/data/adapt';
import {
    GetCachedTargetAgent,
    GetThinkingAgent,
    ResolveTargetAgent,
    SendMessage,
    type AgentOption,
    type SendProgress,
} from '@/data/services/agents';
import {
    AttachCapturedFile,
    type AttachmentUploadProgress,
    type CapturedAttachment,
} from '@/data/services/attachments';
import {
    FormatUploadProgressLabel,
    IsActiveUploadPhase,
} from '@/data/services/attachment-upload-service';
import { UseMJ } from '@/providers/mj-provider';
import { ConsumePendingChatHandoff } from '@/data/pending-chat-handoff';
import {
    GetDefaultAgentId,
    GetDefaultAgentName,
    GetShowChatThreadSwitcher,
    PrefKeys,
    PrefsStorage,
    ShouldShowChatQuickThreadSwitcher,
} from '@/data/preferences';
import { MentionsToPlainText } from '@/data/mention-display';
import {
    COMPACT_HEADER_HEIGHT_PX,
    ComputeHorizontalSafePadding,
    LANDSCAPE_MAX_CONTENT_WIDTH_PX,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import { MJRealtimeSessionCard } from '@/chat/realtime/RealtimeSessionCard';
import { ArtifactMessageCard } from '@/chat/artifacts/ArtifactMessageCard';
import { ActionableCommandsBar } from '@/chat/commands/ActionableCommandsBar';
import { AgentProgressCard } from '@/chat/progress/AgentProgressCard';
import {
    MobileArtifactViewerModal,
    type ActiveArtifactSheetRequest,
} from '@/artifacts/MobileArtifactViewer';
import { Metadata } from '@memberjunction/core';
import { MJComposer } from '@/chat/composer/MJComposer';
import { useConversation, useConversations } from '@/hooks/useConversations';
import { UseConversationStreaming } from '@/hooks/useConversationStreaming';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileChatColorPalette, type MobileColorPalette } from '@/theme/tokens';

/**
 * How long to keep the composer blocked on an agent run before releasing the UI.
 *
 * Generous on purpose: a real run that takes this long is unusual, and interrupting one early
 * would be worse than waiting. This is a recovery path, not a timeout policy — the run itself is
 * never cancelled.
 */
const AGENT_RUN_WATCHDOG_MS = 90_000;

/** Resolves after `ms`. */
function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Compact local clock label (e.g. "2:37 PM") for message timestamps. */
function formatMessageTime(date: Date | undefined): string {
    if (!date || Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/**
 * Chat thread (hero screen) — a single MJ conversation with its agent(s).
 *
 * Route: `/chat/:id` (Expo Router dynamic segment, `app/(tabs)/(chats)/chat/[id].tsx`); also
 *   accepts an optional `?autosend=<text>` query param.
 */
export default function ChatThreadScreen() {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const { id, autosend } = useLocalSearchParams<{ id: string; autosend?: string }>();
    const { Data: data, Loading: loading, Error: error, Refresh: refresh } = useConversation(id);
    const { Conversations: allConversations, Refresh: refreshList } = useConversations();
    const [showThreadSwitcherRaw] = useMMKVBoolean(PrefKeys.showChatThreadSwitcher, PrefsStorage);
    const showThreadSwitcherPref = showThreadSwitcherRaw ?? GetShowChatThreadSwitcher();
    const [defaultAgentIdRaw] = useMMKVString(PrefKeys.defaultAgentId, PrefsStorage);
    const [defaultAgentNameRaw] = useMMKVString(PrefKeys.defaultAgentName, PrefsStorage);
    const activeDefaultAgentId = defaultAgentIdRaw ?? GetDefaultAgentId();
    const activeDefaultAgentName = defaultAgentNameRaw ?? GetDefaultAgentName();
    const [resolvedTargetAgent, setResolvedTargetAgent] = useState<AgentOption | null>(() =>
        GetCachedTargetAgent('', activeDefaultAgentId),
    );
    const [keyboardVisible, setKeyboardVisible] = useState(false);

    useEffect(() => {
        let cancelled = false;
        setResolvedTargetAgent(GetCachedTargetAgent('', activeDefaultAgentId));
        void ResolveTargetAgent('', activeDefaultAgentId)
            .then((resolved) => {
                if (!cancelled) {
                    setResolvedTargetAgent(resolved);
                }
            })
            .catch(() => {
                // Non-fatal: keep cached target agent or generic 'Reply…' placeholder
            });
        return () => {
            cancelled = true;
        };
    }, [activeDefaultAgentId, activeDefaultAgentName]);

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

    const { attachmentUploadService } = UseMJ();
    const [activeAgent, setActiveAgent] = useState<AgentOption | null>(null);
    const activeTurn = useRef<symbol | null>(null);
    const [sending, setSending] = useState(false);
    const [stalled, setStalled] = useState(false);
    const [progress, setProgress] = useState<SendProgress | null>(null);
    const [uploadProgress, setUploadProgress] = useState<AttachmentUploadProgress | null>(null);
    const [pendingUserText, setPendingUserText] = useState<string | null>(null);
    const [sendError, setSendError] = useState<string | null>(null);
    const [activeArtifactSheet, setActiveArtifactSheet] = useState<ActiveArtifactSheetRequest | null>(null);
    const scrollRef = useRef<ScrollView>(null);
    const uploadAbortRef = useRef<AbortController | null>(null);

    const {
        ProgressMessage: streamedProgress,
        StreamedText: streamedText,
        TrackMessage: trackStreamingMessage,
        StopTracking: stopStreamingMessage,
        TailNow: tailNow,
    } = UseConversationStreaming({
        ConversationId: id,
        OnReplyComplete: (event) => {
            setStalled(false);
            if (event.success === false) {
                setSendError(event.errorMessage ?? 'The agent could not complete this request.');
            }
            void refresh();
            void refreshList();
        },
        OnReconcile: () => {
            void refresh();
            void refreshList();
        },
    });

    const view = useMemo(() => (data ? AdaptConversation(data, Colors) : null), [data, Colors]);

    // Reset per-thread transient UI state when switching threads in-place via RecentsStrip.
    const autoSentRef = useRef(false);
    useEffect(() => {
        uploadAbortRef.current?.abort();
        uploadAbortRef.current = null;
        activeTurn.current = null;
        setActiveAgent(null);
        setSending(false);
        setStalled(false);
        setProgress(null);
        setUploadProgress(null);
        setPendingUserText(null);
        setSendError(null);
        setActiveArtifactSheet(null);
        autoSentRef.current = false;
        return () => {
            uploadAbortRef.current?.abort();
            uploadAbortRef.current = null;
        };
    }, [id]);

    // Attach streaming/completion tracking if we open or return to a thread with an already In-Progress AI reply.
    useEffect(() => {
        const activeReply = view?.messages.find((m) => m.kind === 'agent' && m.Status === 'In-Progress');
        if (activeReply) {
            trackStreamingMessage(activeReply.id);
        }
    }, [view, trackStreamingMessage]);

    const handleSend = useCallback(async (text: string, attachment: CapturedAttachment | null = null) => {
        if (!id || !text.trim()) return;
        // Resolve alongside the send so a cold roster never delays saving the user's message.
        const turn = Symbol();
        activeTurn.current = turn;
        const agentId = GetDefaultAgentId();
        const cached = GetCachedTargetAgent(text, agentId);
        setActiveAgent(cached);
        if (!cached) {
            void ResolveTargetAgent(text, agentId).then(agent => {
                if (activeTurn.current === turn) setActiveAgent(agent);
            }).catch(() => { /* SendMessage owns routing errors. */ });
        }
        setSending(true);
        setSendError(null);
        setStalled(false);
        setPendingUserText(text.trim());
        setProgress({ CurrentStep: 'starting', message: 'Sending…' });
        let acceptedAiMessageId: string | undefined;
        try {
            let attachmentWarning: string | null = null;
            const send = SendMessage({
                conversationId: id,
                text: text.trim(),
                agentId,
                onProgress: (p) => setProgress(p),
                onReplyAccepted: (aiId) => {
                    acceptedAiMessageId = aiId;
                    trackStreamingMessage(aiId);
                },
                onUserMessageSaved: attachment
                    ? async (userMessageId) => {
                          const abortController = new AbortController();
                          uploadAbortRef.current = abortController;
                          try {
                              const stored = await AttachCapturedFile(attachment, userMessageId, undefined, {
                                  UploadService: attachmentUploadService,
                                  Signal: abortController.signal,
                                  OnProgress: (p) => {
                                      setUploadProgress(IsActiveUploadPhase(p.Phase) ? p : null);
                                  },
                              });
                              if (!stored.ok) {
                                  attachmentWarning = `The message sent, but the attachment did not: ${stored.message}`;
                              }
                          } finally {
                              if (uploadAbortRef.current === abortController) {
                                  uploadAbortRef.current = null;
                              }
                              setUploadProgress(null);
                          }
                      }
                    : undefined,
            });

            const outcome = await Promise.race([
                send.then((r) => ({ kind: 'done' as const, r })),
                delay(AGENT_RUN_WATCHDOG_MS).then(() => ({ kind: 'stalled' as const })),
            ]);

            if (outcome.kind === 'stalled') {
                setStalled(true);
                setPendingUserText(null);
                await tailNow(acceptedAiMessageId);
                await refresh();
                void refreshList();
                void send
                    .then(async () => {
                        setStalled(false);
                        stopStreamingMessage(acceptedAiMessageId);
                        await refresh();
                        void refreshList();
                    })
                    .catch(() => setStalled(false));
                return;
            }

            const result = outcome.r;
            if (attachmentWarning) setSendError(attachmentWarning);
            setPendingUserText(null);
            stopStreamingMessage(result.AiMessageId ?? acceptedAiMessageId);
            await refresh();
            void refreshList();
            if (!result.success) {
                setSendError(result.errorMessage ?? 'Send failed.');
                return;
            }
        } catch (e) {
            setSendError(e instanceof Error ? e.message : String(e));
        } finally {
            if (activeTurn.current === turn) {
                activeTurn.current = null;
                setActiveAgent(null);
                setSending(false);
                setProgress(null);
                setUploadProgress(null);
                setPendingUserText(null);
            }
        }
    }, [attachmentUploadService, id, refresh, refreshList, stopStreamingMessage, tailNow, trackStreamingMessage]);

    // First-turn handoff from NewConversationScreen (in-memory only, never URL query params for attachments).
    // URL `?autosend` is honored ONLY in __DEV__ for automated simulator QA harnesses.
    useEffect(() => {
        if (autoSentRef.current || !view || sending) return;
        const handoff = ConsumePendingChatHandoff(id);
        if (handoff) {
            autoSentRef.current = true;
            void handleSend(handoff.Prompt, handoff.Attachment);
            return;
        }
        const isDevBuild = typeof __DEV__ !== 'undefined' && __DEV__;
        if (isDevBuild && autosend) {
            autoSentRef.current = true;
            void handleSend(autosend, null);
        }
    }, [id, autosend, view, sending, handleSend]);

    // Recents strip = top 5 most recent conversations excluding the active one
    const recentChips = useMemo(() => {
        if (!allConversations) return [];
        const summaries = allConversations.map((c) => AdaptConversationToSummary(c, Colors));
        return summaries
            .filter((s) => s.Id !== id)
            .slice(0, 5);
    }, [allConversations, id, Colors]);

    const defaultAgent = useMemo(() => {
        if (resolvedTargetAgent) {
            return AdaptAgentRef(resolvedTargetAgent.id, resolvedTargetAgent.name, Colors, resolvedTargetAgent);
        }
        const cached = GetCachedTargetAgent('', activeDefaultAgentId);
        const name = cached?.name ?? activeDefaultAgentName?.trim();
        return name ? AdaptAgentRef(activeDefaultAgentId, name, Colors, cached ?? undefined) : null;
    }, [resolvedTargetAgent, activeDefaultAgentId, activeDefaultAgentName, Colors]);
    const respondingAgent = activeAgent ?? (sending ? GetThinkingAgent(streamedProgress ?? progress?.message) : null);
    const primaryAgent = respondingAgent
        ? AdaptAgentRef(respondingAgent.id, respondingAgent.name, Colors, respondingAgent)
        : defaultAgent ?? view?.participants[0] ?? null;
    const composerRecipientName =
        respondingAgent?.name ??
        resolvedTargetAgent?.name ??
        (activeDefaultAgentId ? activeDefaultAgentName?.trim() || null : null);
    const showRecentsStrip = ShouldShowChatQuickThreadSwitcher({
        PreferenceEnabled: showThreadSwitcherPref,
        IsLandscape: viewport.IsLandscape,
        ChipCount: recentChips.length,
    });
    const threadHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 16);
    const headerHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 12);

    if (!view) {
        const stillLoading = loading;
        return (
            <SafeAreaView style={styles.safe} edges={['top']}>
                <View style={[styles.notFound, threadHorizPad]}>
                    {stillLoading ? (
                        <>
                            <ActivityIndicator color={Colors.brand} />
                            <Text style={styles.notFoundTitle}>Loading conversation…</Text>
                        </>
                    ) : (
                        <>
                            <Text style={styles.notFoundTitle}>Conversation not found</Text>
                            {error ? <Text style={styles.notFoundError}>{error.message}</Text> : null}
                            <Pressable onPress={() => router.replace('/conversations')}>
                                <Text style={styles.notFoundLink}>Back to conversations</Text>
                            </Pressable>
                        </>
                    )}
                </View>
            </SafeAreaView>
        );
    }

    return (
        <SafeAreaView style={styles.safe} edges={['top']}>
            {/*
              * `padding` on BOTH platforms, deliberately — under Android edge-to-edge the window
              * is not resized when the keyboard appears. Bottom tab bar is hidden on Chat Thread,
              * so `MJComposer` applies `IncludeBottomSafeArea={!keyboardVisible}` to clear the
              * home indicator when idle without leaving a dead gap above the open keyboard.
              */}
            <KeyboardAvoidingView
                style={styles.bodyShell}
                behavior="padding"
                keyboardVerticalOffset={0}
            >
                <View style={styles.topChrome}>
                    <ChatHeader
                        title={view.title}
                        participants={primaryAgent && (sending || !view.participants.length) ? [primaryAgent] : view.participants}
                        messageCount={view.messageCount}
                        live={view.live || sending}
                        isLandscape={viewport.IsLandscape}
                        horizontalPadding={headerHorizPad}
                    />
                    {showRecentsStrip ? (
                        <RecentsStrip
                            activeId={view.id}
                            chips={recentChips}
                            horizontalPadding={ComputeHorizontalSafePadding(viewport.Insets, 14)}
                        />
                    ) : null}
                </View>

                <ScrollView
                    ref={scrollRef}
                    style={styles.thread}
                    contentContainerStyle={[styles.threadContent, threadHorizPad]}
                    showsVerticalScrollIndicator
                    keyboardShouldPersistTaps="handled"
                    onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
                    refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} tintColor={Colors.brand} />}
                >
                    <View style={viewport.IsLandscape ? styles.landscapeThreadColumn : undefined}>
                    {view.messages.length === 0 && !pendingUserText ? (
                        <View style={styles.empty}>
                            <View style={styles.emptyIcon}>
                                <Icons.Sparkle size={24} color={Colors.brand} strokeWidth={2} />
                            </View>
                            <Text style={styles.emptyTitle}>No messages yet</Text>
                            <Text style={styles.emptyBody}>Start the conversation below.</Text>
                        </View>
                    ) : (
                        <>
                            <View style={styles.dayDividerWrap}>
                                <Text style={styles.dayDivider}>Conversation</Text>
                            </View>
                            {view.timeline.map((item) =>
                                item.kind === 'message' ? (
                                    <MessageRenderer
                                        key={item.message.id}
                                        message={item.message}
                                        streamedProgress={item.message.kind === 'agent' && item.message.Status === 'In-Progress' ? streamedProgress : null}
                                        onSuggestPress={(prompt) => void handleSend(prompt)}
                                        onOpenArtifact={(req) => setActiveArtifactSheet(req)}
                                        sending={sending}
                                    />
                                ) : (
                                    <MJRealtimeSessionCard
                                        key={`session:${item.Group.SessionID}`}
                                        Group={item.Group}
                                        Meta={item.Meta}
                                        Turns={item.Turns}
                                        CurrentUserID={Metadata.Provider?.CurrentUser?.ID ?? null}
                                    />
                                ),
                            )}
                        </>
                    )}

                    {/* Optimistic pending user message while the agent runs */}
                    {pendingUserText ? (
                        <View style={styles.userMsgWrap}>
                            <View style={[styles.userBubble, styles.userBubblePending]}>
                                <Text style={styles.userMsg}>{MentionsToPlainText(pendingUserText)}</Text>
                            </View>
                            <Text style={styles.userMeta}>Sending…</Text>
                        </View>
                    ) : null}

                    {/* Live streaming tokens or structured progress card while the agent works */}
                    {sending ? (
                        <View style={styles.agentMsg}>
                            <View style={styles.agentLine}>
                                {primaryAgent ? <AgentAvatar agent={primaryAgent} size={26} /> : null}
                                <Text style={styles.agentName}>{primaryAgent?.name ?? 'Assistant'}</Text>
                                <View style={styles.livePill}>
                                    <View style={styles.livePillDot} />
                                    <Text style={styles.livePillText}>Live</Text>
                                </View>
                            </View>
                            {streamedText ? (
                                <>
                                    <MarkdownView value={streamedText} style={styles.msgBodyWrap} />
                                    {(streamedProgress || progress?.message) ? (
                                        <AgentProgressCard
                                            Message={streamedProgress ?? progress?.message}
                                            AgentName={primaryAgent?.name}
                                            DefaultExpanded={false}
                                        />
                                    ) : null}
                                </>
                            ) : (
                                <AgentProgressCard
                                    Message={streamedProgress ?? progress?.message}
                                    AgentName={primaryAgent?.name}
                                />
                            )}
                        </View>
                    ) : null}

                    {stalled ? (
                        <View style={styles.stalledBox}>
                            <Text style={styles.stalledText}>
                                This is taking longer than usual. The agent is still working — pull down to refresh,
                                or leave and come back; the reply will be here.
                            </Text>
                        </View>
                    ) : null}

                    {sendError ? (
                        <View style={styles.sendErrorBox}>
                            <Text style={styles.sendErrorText}>{sendError}</Text>
                        </View>
                    ) : null}

                    <View style={{ height: 10 }} />
                    </View>
                </ScrollView>

                <ArtifactDockHandle
                    conversationId={view.id}
                    count={view.artifactCount}
                    horizontalPadding={threadHorizPad}
                />
                <MobileArtifactViewerModal
                    Request={activeArtifactSheet}
                    OnClose={() => setActiveArtifactSheet(null)}
                />
                {uploadProgress ? (
                    <View
                        style={[styles.uploadBanner, ComputeHorizontalSafePadding(viewport.Insets, 14)]}
                        accessibilityRole="progressbar"
                    >
                        <View style={styles.uploadBannerTop}>
                            <Text style={styles.uploadBannerText} numberOfLines={1}>
                                {FormatUploadProgressLabel(uploadProgress)}
                            </Text>
                            <Pressable
                                style={styles.uploadCancelBtn}
                                accessibilityRole="button"
                                accessibilityLabel="Cancel upload"
                                hitSlop={8}
                                onPress={() => uploadAbortRef.current?.abort()}
                            >
                                <Text style={styles.uploadCancelText}>Cancel</Text>
                            </Pressable>
                        </View>
                        <View style={styles.uploadTrack}>
                            <View
                                style={[
                                    styles.uploadFill,
                                    { width: `${Math.min(100, Math.max(0, uploadProgress.Percent))}%` },
                                ]}
                            />
                        </View>
                    </View>
                ) : null}
                <MJComposer
                    OnSend={handleSend}
                    Disabled={sending}
                    ConversationID={view.id}
                    AgentName={composerRecipientName}
                    IncludeBottomSafeArea={!keyboardVisible}
                />
            </KeyboardAvoidingView>
        </SafeAreaView>
    );
}

/**
 * Thread header bar: back chevron, centered title with agent avatar stack + counts + live dot,
 * and `+` to start a new conversation. Compacts to a sleek 44px single-row bar in landscape.
 */
function ChatHeader({ title, participants, messageCount, live, isLandscape, horizontalPadding }: {
    title: string;
    participants: AdaptedAgentRef[];
    messageCount: number;
    live: boolean;
    isLandscape: boolean;
    horizontalPadding: ReturnType<typeof ComputeHorizontalSafePadding>;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    return (
        <View
            testID="chat-thread-header"
            style={[
                styles.header,
                isLandscape && styles.headerLandscape,
                horizontalPadding,
            ]}
        >
            <Pressable
                hitSlop={8}
                style={({ pressed }) => [styles.iconBtn, pressed && styles.iconBtnPressed]}
                accessibilityRole="button"
                accessibilityLabel="Back"
                onPress={() => (router.canGoBack() ? router.back() : router.replace('/conversations'))}
            >
                <Icons.ChevronLeft size={23} color={Colors.ink} strokeWidth={2.2} />
            </Pressable>
            <View style={[styles.headerCenter, isLandscape && styles.headerCenterLandscape]}>
                <Text
                    style={[styles.headerTitle, isLandscape && styles.headerTitleLandscape]}
                    numberOfLines={1}
                >
                    {title}
                </Text>
                <View style={[styles.headerSubrow, isLandscape && styles.headerSubrowLandscape]}>
                    {participants.length > 0 ? (
                        <AgentAvatarStack agents={participants} size={16} borderColor={Colors.surface} />
                    ) : null}
                    <Text style={styles.headerSub} numberOfLines={1}>
                        {participants.length > 0
                            ? participants.length === 1
                                ? participants[0].name
                                : `${participants.length} agents`
                            : 'No agent yet'} · {messageCount} message{messageCount === 1 ? '' : 's'}
                    </Text>
                    {live ? <View style={styles.liveDot} /> : null}
                </View>
            </View>
            <Pressable
                hitSlop={8}
                style={({ pressed }) => [styles.iconBtn, styles.newChatBtn, pressed && styles.iconBtnPressed]}
                accessibilityRole="button"
                accessibilityLabel="New conversation"
                onPress={() => router.push('/new-conversation')}
            >
                <Icons.Plus size={20} color={Colors.ink} strokeWidth={2.2} />
            </Pressable>
        </View>
    );
}

/** A recents-strip chip = a conversation summary adapted for the horizontal rail. */
type RecentChip = ReturnType<typeof AdaptConversationToSummary>;

/**
 * Opaque horizontal strip of recent-conversation chips pinned cleanly beneath the header
 * (opt-in via UserInfoEngine preference, portrait only).
 */
function RecentsStrip({
    activeId,
    chips,
    horizontalPadding,
}: {
    activeId: string;
    chips: RecentChip[];
    horizontalPadding: ReturnType<typeof ComputeHorizontalSafePadding>;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    return (
        <View style={styles.recentsBar} testID="chat-recents-strip">
            <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.recentsScroll}
                contentContainerStyle={[styles.recentsContent, horizontalPadding]}
            >
                {chips.map((chip) => {
                    const active = chip.Id === activeId;
                    return (
                        <Pressable
                            key={chip.Id}
                            style={({ pressed }) => [
                                styles.chip,
                                active && styles.chipActive,
                                pressed && !active && styles.chipPressed,
                            ]}
                            onPress={() => !active && router.replace({ pathname: '/chat/[id]', params: { id: chip.Id } })}
                        >
                            {active && chip.Live ? <View style={styles.chipPulse} /> : null}
                            <AgentAvatarStack
                                agents={chip.Agents}
                                size={15}
                                borderColor={active ? Colors.brand : Colors.bg}
                            />
                            <Text style={[styles.chipText, active && styles.chipTextActive]} numberOfLines={1}>
                                {chip.Title}
                            </Text>
                        </Pressable>
                    );
                })}
            </ScrollView>
        </View>
    );
}

/**
 * Renders one message: a high-contrast right-aligned MJ brand bubble for `user` turns,
 * or a web-parity agent block with avatar, name, timestamp, rich Markdown body,
 * structured progress card when in-progress, copy footer action, and tappable suggestions.
 */
function MessageRenderer({
    message,
    streamedProgress,
    onSuggestPress,
    onOpenArtifact,
    sending,
}: {
    message: AdaptedMessage;
    streamedProgress?: string | null;
    onSuggestPress?: (prompt: string) => void;
    onOpenArtifact?: (req: ActiveArtifactSheetRequest) => void;
    sending?: boolean;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const [copied, setCopied] = useState(false);

    const handleCopy = useCallback(async (text: string) => {
        try {
            await Clipboard.setStringAsync(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
        } catch {
            // Non-fatal clipboard failure
        }
    }, []);

    if (message.kind === 'user') {
        const timeStr = formatMessageTime(message.CreatedAt);
        return (
            <View style={styles.userMsgWrap}>
                <View style={styles.userBubble}>
                    <Text style={styles.userMsg}>{parseUserMessage(message.text, styles.mention)}</Text>
                </View>
                {timeStr ? <Text style={styles.userMeta}>{timeStr}</Text> : null}
            </View>
        );
    }

    const timeStr = formatMessageTime(message.CreatedAt);
    const durationStr = message.CompletionMs ? `${(message.CompletionMs / 1000).toFixed(1)}s` : null;
    const metaParts = [timeStr, durationStr ?? (message.Status !== 'Complete' ? message.Status : null)].filter(Boolean);

    return (
        <View style={styles.agentMsg}>
            <View style={styles.agentLine}>
                <AgentAvatar agent={message.Agent} size={26} />
                <Text style={styles.agentName}>{message.Agent.name}</Text>
                {metaParts.length > 0 ? (
                    <Text style={styles.agentMeta}>· {metaParts.join(' · ')}</Text>
                ) : null}
            </View>
            {message.Body ? (
                <MarkdownView value={message.Body} style={styles.msgBodyWrap} />
            ) : null}
            {message.Status === 'In-Progress' ? (
                <AgentProgressCard Message={streamedProgress} AgentName={message.Agent.name} />
            ) : null}
            {message.Artifacts.length > 0 ? (
                <View>
                    {message.Artifacts.map((art) => (
                        <ArtifactMessageCard
                            key={`${art.ArtifactID}:${art.ArtifactVersionID ?? 'latest'}`}
                            ArtifactID={art.ArtifactID}
                            ArtifactVersionID={art.ArtifactVersionID}
                            Source={art.Source}
                            Name={art.Name}
                            TypeName={art.TypeName}
                            Version={art.VersionNumber}
                            OnPress={
                                onOpenArtifact
                                    ? () =>
                                          onOpenArtifact({
                                              ArtifactID: art.ArtifactID,
                                              ArtifactVersionID: art.ArtifactVersionID,
                                              Source: art.Source,
                                          })
                                    : undefined
                            }
                        />
                    ))}
                </View>
            ) : null}
            {message.ActionableCommands.length > 0 ? (
                <ActionableCommandsBar
                    Commands={message.ActionableCommands}
                    Disabled={sending}
                    OnOpenArtifact={
                        onOpenArtifact
                            ? (artifactId, source, versionId) =>
                                  onOpenArtifact({
                                      ArtifactID: artifactId,
                                      Source: source,
                                      ArtifactVersionID: versionId ?? null,
                                  })
                            : undefined
                    }
                />
            ) : null}
            {message.Status === 'Complete' && message.Body.trim().length > 0 ? (
                <View style={styles.msgFooter}>
                    <Pressable
                        hitSlop={8}
                        style={({ pressed }) => [styles.footerActionBtn, pressed && styles.footerActionBtnPressed]}
                        accessibilityRole="button"
                        accessibilityLabel={copied ? 'Copied response' : 'Copy response'}
                        onPress={() => void handleCopy(message.Body)}
                    >
                        {copied ? (
                            <Icons.Check size={13} color={Colors.positive} strokeWidth={2.4} />
                        ) : (
                            <Icons.Copy size={13} color={Colors.ink3} strokeWidth={2} />
                        )}
                        <Text style={[styles.footerActionText, copied && { color: Colors.positive }]}>
                            {copied ? 'Copied' : 'Copy'}
                        </Text>
                    </Pressable>
                </View>
            ) : null}
            {message.SuggestedResponses.length > 0 ? (
                <View style={styles.chips}>
                    {message.SuggestedResponses.map((action) => (
                        <Pressable
                            key={action}
                            disabled={sending}
                            style={({ pressed }) => [styles.actionChip, pressed && styles.actionChipPressed]}
                            accessibilityRole="button"
                            accessibilityLabel={action}
                            onPress={() => onSuggestPress?.(action)}
                        >
                            <Icons.Sparkle size={12} color={Colors.brand} strokeWidth={2} />
                            <Text style={styles.actionChipText}>{action}</Text>
                        </Pressable>
                    ))}
                </View>
            ) : null}
        </View>
    );
}

/** Splits user text on `@mention` tokens and wraps mentions in emphasized `<Text>`. */
function parseUserMessage(text: string, mentionStyle: { fontWeight: '700'; color: string }): React.ReactNode {
    const parts = text.split(/(@\w+)/g);
    return parts.map((part, idx) => {
        if (part.startsWith('@')) return <Text key={idx} style={mentionStyle}>{part}</Text>;
        return part;
    });
}

/**
 * Sticky "N artifacts in this conversation" handle above the composer.
 */
function ArtifactDockHandle({
    conversationId,
    count,
    horizontalPadding,
}: {
    conversationId: string;
    count: number;
    horizontalPadding: ReturnType<typeof ComputeHorizontalSafePadding>;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    if (count === 0) return null;
    return (
        <Pressable
            style={[styles.dockHandle, horizontalPadding]}
            onPress={() => router.push({ pathname: '/artifacts/[id]', params: { id: conversationId } })}
        >
            <View style={styles.dockIcon}>
                <Icons.Database size={13} color={Colors.brand} strokeWidth={2.2} />
            </View>
            <Text style={styles.dockText}>
                <Text style={styles.dockTextBold}>{count} artifact{count === 1 ? '' : 's'}</Text> in this conversation
            </Text>
            <Icons.ChevronUp size={13} color={Colors.ink3} strokeWidth={2.5} />
        </Pressable>
    );
}

const createStyles = (Colors: MobileColorPalette, ChatColors: MobileChatColorPalette) => StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.surface },
    bodyShell: { flex: 1, backgroundColor: Colors.bg },
    topChrome: {
        backgroundColor: Colors.surface,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: Colors.line2,
        zIndex: 2,
    },
    notFound: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12, backgroundColor: Colors.bg },
    notFoundTitle: { fontSize: 18, fontWeight: Type.semibold, color: Colors.ink },
    notFoundError: { fontSize: 13, color: Colors.danger, textAlign: 'center' },
    notFoundLink: { fontSize: 14, color: Colors.brand, fontWeight: Type.semibold },

    header: {
        height: 56,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        backgroundColor: Colors.surface,
    },
    headerLandscape: {
        height: COMPACT_HEADER_HEIGHT_PX,
    },
    iconBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 18 },
    newChatBtn: { backgroundColor: Colors.surface2 },
    iconBtnPressed: { backgroundColor: Colors.surface2, opacity: 0.8 },
    headerCenter: { flex: 1, alignItems: 'center', paddingHorizontal: 4 },
    headerCenterLandscape: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 10,
    },
    headerTitle: { fontSize: 16, fontWeight: Type.semibold, color: Colors.ink, letterSpacing: -0.2, maxWidth: 230 },
    headerTitleLandscape: { fontSize: 15, maxWidth: 340, flexShrink: 1 },
    headerSubrow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2 },
    headerSubrowLandscape: { marginTop: 0 },
    headerSub: { fontSize: 11.5, color: Colors.ink3 },
    liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: Colors.positive, marginLeft: 3 },

    recentsBar: {
        backgroundColor: Colors.surface,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: Colors.line2,
        paddingVertical: 8,
    },
    recentsScroll: { flexGrow: 0 },
    recentsContent: { gap: 8, flexDirection: 'row', alignItems: 'center' },
    chip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 11,
        paddingVertical: 6,
        backgroundColor: Colors.bg,
        borderWidth: 1,
        borderColor: Colors.line2,
        borderRadius: 999,
        maxWidth: 196,
    },
    chipPressed: { opacity: 0.78 },
    chipActive: { backgroundColor: Colors.brand, borderColor: Colors.brand },
    chipPulse: { width: 6, height: 6, borderRadius: 3, backgroundColor: Colors.positive },
    chipText: { fontSize: 12.5, fontWeight: Type.medium, color: Colors.ink2, flexShrink: 1 },
    chipTextActive: { color: Colors.inverse },

    thread: { flex: 1, backgroundColor: Colors.bg, overflow: 'hidden' },
    threadContent: { paddingTop: 14, paddingBottom: 12 },
    landscapeThreadColumn: {
        width: '100%',
        maxWidth: LANDSCAPE_MAX_CONTENT_WIDTH_PX,
        alignSelf: 'center',
    },
    dayDividerWrap: { alignItems: 'center', marginBottom: 16 },
    dayDivider: {
        fontSize: 11,
        fontWeight: Type.semibold,
        letterSpacing: 0.8,
        color: Colors.ink3,
        textTransform: 'uppercase',
        backgroundColor: Colors.surface2,
        paddingHorizontal: 12,
        paddingVertical: 4,
        borderRadius: 999,
        overflow: 'hidden',
    },
    empty: { paddingVertical: 80, paddingHorizontal: 32, alignItems: 'center', gap: 10 },
    emptyIcon: { width: 52, height: 52, borderRadius: 26, backgroundColor: Colors.brandSoft, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
    emptyTitle: { fontSize: 17, fontWeight: Type.semibold, color: Colors.ink },
    emptyBody: { fontSize: 13.5, color: Colors.ink3, textAlign: 'center' },

    userMsgWrap: { alignItems: 'flex-end', marginBottom: 18 },
    userBubble: {
        maxWidth: '84%',
        backgroundColor: ChatColors.bubbleUserBg,
        paddingHorizontal: 15,
        paddingVertical: 11,
        borderRadius: 20,
        borderBottomRightRadius: 6,
        ...Shadow.card,
    },
    userBubblePending: { opacity: 0.85 },
    userMsg: { fontSize: 15.5, lineHeight: 22, color: ChatColors.bubbleUserText },
    userMeta: { fontSize: 11, color: Colors.ink3, marginTop: 4, marginRight: 4 },
    mention: { fontWeight: '700', color: ChatColors.bubbleUserText },

    stalledBox: { marginTop: 8, padding: 12, borderRadius: Radius.md, backgroundColor: Colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: Colors.line2 },
    stalledText: { fontSize: 13, lineHeight: 19, color: Colors.ink2 },
    sendErrorBox: { backgroundColor: Colors.dangerSoft, borderRadius: Radius.lg, padding: 12, marginTop: 4, marginBottom: 8 },
    sendErrorText: { fontSize: 13, color: Colors.danger, lineHeight: 18 },

    agentMsg: { marginBottom: 22 },
    agentLine: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
    agentName: { fontSize: 14, fontWeight: Type.semibold, color: Colors.ink },
    agentMeta: { fontSize: 11.5, fontWeight: Type.medium, color: Colors.ink3 },
    livePill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        backgroundColor: Colors.positiveSoft,
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 999,
    },
    livePillDot: { width: 5, height: 5, borderRadius: 2.5, backgroundColor: Colors.positive },
    livePillText: { fontSize: 10.5, fontWeight: Type.semibold, color: Colors.positive },

    msgBodyWrap: { marginTop: 2 },
    msgFooter: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 },
    footerActionBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: Radius.pill,
        backgroundColor: Colors.surface,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
    },
    footerActionBtnPressed: { backgroundColor: Colors.surface2 },
    footerActionText: { fontSize: 11.5, fontWeight: Type.medium, color: Colors.ink3 },

    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
    actionChip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 999,
        backgroundColor: Colors.surface,
        borderWidth: 1,
        borderColor: Colors.line2,
    },
    actionChipPressed: { backgroundColor: Colors.brandSoft, borderColor: Colors.brand },
    actionChipText: { fontSize: 12.5, fontWeight: Type.medium, color: Colors.ink },

    dockHandle: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 9, backgroundColor: Colors.surface, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Colors.line2 },
    dockIcon: { width: 22, height: 22, borderRadius: 6, backgroundColor: Colors.brandSoft, alignItems: 'center', justifyContent: 'center' },
    dockText: { flex: 1, fontSize: 12.5, color: Colors.ink2, fontWeight: Type.medium },
    dockTextBold: { color: Colors.ink, fontWeight: Type.semibold },
    uploadBanner: {
        paddingHorizontal: 14,
        paddingVertical: 8,
        gap: 6,
        backgroundColor: Colors.surface,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: Colors.line2,
    },
    uploadBannerTop: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
    },
    uploadBannerText: {
        flex: 1,
        fontSize: 12.5,
        fontWeight: Type.medium,
        color: Colors.ink2,
    },
    uploadCancelBtn: {
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: Radius.sm,
    },
    uploadCancelText: {
        fontSize: 12.5,
        fontWeight: Type.semibold,
        color: Colors.danger,
    },
    uploadTrack: {
        height: 4,
        borderRadius: 2,
        backgroundColor: Colors.line2,
        overflow: 'hidden',
    },
    uploadFill: {
        height: 4,
        borderRadius: 2,
        backgroundColor: Colors.brand,
    },
});
