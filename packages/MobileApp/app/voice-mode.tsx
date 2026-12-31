import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Easing, Pressable, type ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useMMKVBoolean } from 'react-native-mmkv';
import { Metadata } from '@memberjunction/core';
import type { LiveKitParticipantView, LiveKitRoomState } from '@memberjunction/livekit-room-core';
import { Icons } from '@/components/Icon';
import { Type } from '@/theme/tokens';
import { ResolveTargetAgent } from '@/data/services/agents';
import {
    GetDefaultAgentId,
    PrefKeys,
    PrefsStorage,
    SetDefaultAgent,
    SetVoiceResponses,
} from '@/data/preferences';
import { AgentPicker } from '@/components/AgentPicker';
import {
    MobileVoiceSession,
    type MobileVoiceCaption,
    type MobileVoiceConnectionState,
    type MobileVoiceModelInfo,
} from '@/voice/MobileVoiceSession';
import type { MobileAudioRoute } from '@/voice/rn-audio-adapter';
import { AnnounceAvatarNotice, AvatarNotice } from '@/voice/AvatarNotice';
import { AvatarNoticePresenter, type RealtimeAvatarNotice } from '@/voice/avatar-notice-presenter';
import { AvatarNoticeText } from '@/voice/avatar-notice-text';
import { ExtractVideoTiles, MeetVideoGrid } from '@/voice/MeetVideoGrid';
import { VoiceCallBody, type VoiceParticipantChip } from '@/voice/VoiceCallBody';

/** Why a LiveKit voice or Meet session could not start. */
type VoiceUnavailableReason = 'permission' | 'backend' | 'unknown';

/** Dark background for the immersive voice takeover (intentionally static, not a theme token). */
const DARK_BG = '#0d0d12';

/** Interval (ms) for sampling LiveKit participant audio levels to animate the waveform bars. */
const AUDIO_LEVEL_POLL_MS = 90; // ~11 Hz visual cadence for smooth mobile waveform updates

/** Reads the live-call spoken-response preference (defaults to `true` when unset). */
function readLiveVoiceResponsesEnabled(): boolean {
    return PrefsStorage.getBoolean(PrefKeys.voiceResponses) ?? true;
}

/**
 * Voice mode & MJ Meet screen — fullscreen immersive LiveKit call backed by {@link MobileVoiceSession}.
 *
 * Route: `/voice-mode` (Expo Router, `app/voice-mode.tsx`).
 * Modes:
 *   - Default (`mode !== 'join'`): 1:1 server-bridged agent voice call via `MJLiveKitSessionBinding`
 *     (`StartAgentRoomSession`). Works with EVERY server-bridged RealtimeBridge provider (OpenAI
 *     Realtime, Gemini Live, Grok Voice, ElevenLabs, AssemblyAI, etc.) over one LiveKit stack.
 *   - Meet room (`mode === 'join'` + `roomName`): Multi-person + agent MJ Meet room using the same
 *     LiveKit room controller, audio-first with optional camera video track grid (`MeetVideoGrid`).
 *
 * Controls:
 *   - Mute / Unmute microphone
 *   - Speaker / Earpiece audio route toggle
 *   - Voice responses toggle (synced reactively with `pref.voiceResponses` / `MJ: User Settings`)
 *   - Agent picker (1:1 mode) & active realtime model/voice badge
 *   - Camera toggle & participant presence strip (Meet room mode)
 *   - Hang up (`EndSession` tears down LiveKit room, server bridge, and native `AudioSession`)
 */
export default function VoiceModeScreen() {
    const params = useLocalSearchParams<{
        conversationId?: string;
        agentId?: string;
        roomName?: string;
        mode?: string;
        meetingTitle?: string;
    }>();

    const isMeetMode = params.mode === 'join' && Boolean(params.roomName?.trim());
    const [preferredAgentId, setPreferredAgentId] = useState<string | undefined>(params.agentId ?? GetDefaultAgentId());
    const [agentName, setAgentName] = useState<string | null>(null);
    const [pickerOpen, setPickerOpen] = useState(false);
    const [sessionEpoch, setSessionEpoch] = useState(0);

    const [voiceResponsesRaw] = useMMKVBoolean(PrefKeys.voiceResponses, PrefsStorage);
    const voiceResponsesEnabled = voiceResponsesRaw ?? true;

    const sessionRef = useRef<MobileVoiceSession | null>(null);
    const [state, setState] = useState<MobileVoiceConnectionState | 'unavailable'>('idle');
    const [reason, setReason] = useState<VoiceUnavailableReason | null>(null);
    const [transcripts, setTranscripts] = useState<readonly MobileVoiceCaption[]>([]);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [liveLevel, setLiveLevel] = useState<number | null>(null);
    const [isMuted, setIsMuted] = useState(false);
    const [isCameraEnabled, setIsCameraEnabled] = useState(false);
    const [audioRoute, setAudioRoute] = useState<MobileAudioRoute>('speaker');
    const [roomState, setRoomState] = useState<LiveKitRoomState | null>(null);
    const [modelInfo, setModelInfo] = useState<MobileVoiceModelInfo | null>(null);

    const noticeRef = useRef<AvatarNoticePresenter | null>(null);
    const [avatarNotice, setAvatarNotice] = useState<RealtimeAvatarNotice | null>(null);
    const [middleHeight, setMiddleHeight] = useState<number | null>(null);
    const { fontScale } = useWindowDimensions();
    const transcriptScrollRef = useRef<ScrollView | null>(null);

    // ── Session lifecycle ───────────────────────────────────────────────────────
    useEffect(() => {
        let cancelled = false;
        const session = new MobileVoiceSession({
            InitialVoiceResponsesEnabled: readLiveVoiceResponsesEnabled(),
            InitialAudioRoute: 'speaker',
            OnCallEndedByAgent: () => {
                if (!cancelled) {
                    router.back();
                }
            },
        });
        sessionRef.current = session;
        const notice = new AvatarNoticePresenter(session.AvatarNotice$, setAvatarNotice);
        noticeRef.current = notice;

        const subs = [
            session.ConnectionState$.subscribe((nextState) => {
                if (cancelled) return;
                if (nextState === 'error') {
                    const startErr = session.LastStartError;
                    if (startErr) {
                        setErrorMessage(startErr.message);
                        setReason(classifyStartFailure(startErr.message));
                        setState('unavailable');
                        return;
                    }
                    setErrorMessage(session.LastSessionError ?? 'The voice session ended unexpectedly.');
                }
                setState(nextState);
            }),
            session.Captions$.subscribe((captions) => {
                if (!cancelled) setTranscripts(captions);
            }),
            session.IsMuted$.subscribe((muted) => {
                if (!cancelled) setIsMuted(muted);
            }),
            session.IsCameraEnabled$.subscribe((enabled) => {
                if (!cancelled) setIsCameraEnabled(enabled);
            }),
            session.AudioRoute$.subscribe((route) => {
                if (!cancelled) setAudioRoute(route);
            }),
            session.RoomState$.subscribe((nextRoomState) => {
                if (!cancelled) setRoomState(nextRoomState);
            }),
            session.ModelInfo$.subscribe((info) => {
                if (!cancelled) setModelInfo(info);
            }),
        ];

        void (async () => {
            try {
                const currentUser = new Metadata().CurrentUser;  // global-provider-ok: single-provider mobile client
                const displayName = currentUser?.Name ?? currentUser?.FirstName ?? undefined;

                if (isMeetMode && params.roomName) {
                    if (cancelled) return;
                    // Security: Meet deep links always mint a server-authorized LiveKit token via
                    // MJLiveKitSessionBinding (MintClientToken); never trust URL query credentials.
                    await session.JoinMeetRoom({
                        RoomName: params.roomName.trim(),
                        DisplayName: displayName,
                        VoiceResponsesEnabled: readLiveVoiceResponsesEnabled(),
                    });
                    return;
                }

                const agent = await ResolveTargetAgent('', preferredAgentId);
                if (cancelled) return;
                if (!agent) {
                    setReason('backend');
                    setState('unavailable');
                    return;
                }
                setAgentName(agent.name ?? null);
                await session.StartAgentSession({
                    TargetAgentID: agent.id,
                    AgentName: agent.name,
                    ConversationID: params.conversationId?.trim() || undefined,
                    RoomName: params.roomName?.trim() || undefined,
                    DisplayName: displayName,
                    VoiceResponsesEnabled: readLiveVoiceResponsesEnabled(),
                });
            } catch (e) {
                if (cancelled) return;
                const message = e instanceof Error ? e.message : String(e);
                setErrorMessage(message);
                setReason('backend');
                setState('unavailable');
            }
        })();

        return () => {
            cancelled = true;
            notice.Dispose();
            subs.forEach((s) => s.unsubscribe());
            if (sessionRef.current === session) {
                sessionRef.current = null;
            }
            void session.EndSession();
        };
    }, [isMeetMode, params.conversationId, params.roomName, preferredAgentId, sessionEpoch]);

    // ── Keep live session synchronized with `pref.voiceResponses` ───────────────
    useEffect(() => {
        void sessionRef.current?.SetVoiceResponsesEnabled(voiceResponsesEnabled);
    }, [voiceResponsesEnabled]);

    // ── Avatar notice announcement on iOS ───────────────────────────────────────
    const noticeText = avatarNotice ? AvatarNoticeText(avatarNotice.Reason ?? null, agentName) : null;
    useEffect(() => {
        if (noticeText) {
            AnnounceAvatarNotice(noticeText);
        }
    }, [noticeText]);

    // ── Live audio-level poll (drives the waveform from LiveKit participant levels) ─
    useEffect(() => {
        const interval = setInterval(() => {
            const activity = sessionRef.current?.GetAudioActivity() ?? null;
            const level = activity ? (activity.OutputLevel ?? activity.InputLevel) : null;
            setLiveLevel(level);
        }, AUDIO_LEVEL_POLL_MS);
        return () => clearInterval(interval);
    }, []);

    // ── Decorative breathing orb + ripples ──────────────────────────────────────
    const pulse = useRef(new Animated.Value(0)).current;
    const ripple1 = useRef(new Animated.Value(0)).current;
    const ripple2 = useRef(new Animated.Value(0)).current;

    useEffect(() => {
        Animated.loop(
            Animated.sequence([
                Animated.timing(pulse, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
                Animated.timing(pulse, { toValue: 0, duration: 700, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
            ]),
        ).start();

        const rippleLoop = (anim: Animated.Value, delay: number) =>
            Animated.loop(
                Animated.sequence([
                    Animated.delay(delay),
                    Animated.timing(anim, { toValue: 1, duration: 2200, easing: Easing.out(Easing.ease), useNativeDriver: true }),
                    Animated.timing(anim, { toValue: 0, duration: 0, useNativeDriver: true }),
                ]),
            );

        rippleLoop(ripple1, 0).start();
        rippleLoop(ripple2, 1100).start();
    }, [pulse, ripple1, ripple2]);

    const orbScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.04] });
    const ripple1Scale = ripple1.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1.32] });
    const ripple1Opacity = ripple1.interpolate({ inputRange: [0, 1], outputRange: [0.5, 0] });
    const ripple2Scale = ripple2.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1.32] });
    const ripple2Opacity = ripple2.interpolate({ inputRange: [0, 1], outputRange: [0.5, 0] });

    const allParticipants = useMemo<LiveKitParticipantView[]>(() => {
        if (!roomState) return [];
        return [...roomState.Remote, ...(roomState.Local ? [roomState.Local] : [])];
    }, [roomState]);

    const hasRenderableVideo = useMemo(
        () => ExtractVideoTiles(allParticipants).length > 0,
        [allParticipants],
    );

    const participantChips = useMemo<VoiceParticipantChip[]>(() => {
        if (!isMeetMode && allParticipants.length <= 2) {
            return [];
        }
        return allParticipants.map((p) => ({
            Identity: p.Identity,
            DisplayName: p.DisplayName,
            Role: p.Role,
            IsSpeaking: p.IsSpeaking,
            IsLocal: p.IsLocal,
        }));
    }, [allParticipants, isMeetMode]);

    const modelVoiceLabel = formatModelVoiceLabel(modelInfo);

    const close = () => {
        router.back();
    };

    // ── Graceful fallback (unavailable / error) ──────────────────────────────────
    if (state === 'unavailable') {
        return <FallbackScreen title="Voice isn't available" body={unavailableCopy(reason, errorMessage)} onClose={close} />;
    }
    if (state === 'error') {
        return (
            <FallbackScreen
                title="Voice call ended"
                body={errorMessage ?? 'Something went wrong with the audio connection. You can continue by text.'}
                onClose={close}
            />
        );
    }

    const status = statusFor(state);
    const latest = transcripts.length > 0 ? transcripts[transcripts.length - 1] : null;
    const transcriptLabel = latest
        ? `${latest.Role === 'User' ? 'YOU' : latest.SpeakerName.toUpperCase()} · ${latest.IsFinal ? 'FINAL' : 'LIVE'}`
        : status.label.toUpperCase();

    return (
        <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
            <View style={styles.atmospheric} />
            <View style={styles.topRow}>
                <View style={[styles.listeningPill, { backgroundColor: status.pillBg, borderColor: status.pillBorder }]}>
                    {state === 'connecting' || state === 'reconnecting' ? (
                        <ActivityIndicator size="small" color={status.accent} />
                    ) : (
                        <View style={[styles.listeningDot, { backgroundColor: status.accent }]} />
                    )}
                    <Text style={[styles.listeningText, { color: status.accent }]}>{status.label}</Text>
                </View>

                {isMeetMode ? (
                    <View style={styles.agentChip}>
                        <Icons.Users size={13} color="#b9b9c4" strokeWidth={2.2} />
                        <Text style={styles.agentChipText} numberOfLines={1}>
                            {params.meetingTitle || params.roomName}
                        </Text>
                    </View>
                ) : (
                    <Pressable
                        style={styles.agentChip}
                        onPress={() => setPickerOpen(true)}
                        accessibilityRole="button"
                        accessibilityLabel={`Talking to ${agentName ?? 'an agent'}. Tap to change.`}
                    >
                        <Text style={styles.agentChipText} numberOfLines={1}>{agentName ?? 'Agent'}</Text>
                        <Icons.ChevronDown size={14} color="#b9b9c4" strokeWidth={2.4} />
                    </Pressable>
                )}

                <View style={styles.topActions}>
                    <Pressable
                        testID="voice-notetaker-button"
                        hitSlop={8}
                        style={styles.closeBtn}
                        accessibilityRole="button"
                        accessibilityLabel="Open Notetaker"
                        onPress={() => router.push({ pathname: '/notetaker', params: params.conversationId ? { conversationId: params.conversationId } : {} })}
                    >
                        <Icons.FileText size={16} color="#f6f6f8" strokeWidth={2.2} />
                    </Pressable>
                    <Pressable
                        hitSlop={8}
                        style={styles.closeBtn}
                        onPress={close}
                        accessibilityRole="button"
                        accessibilityLabel="Back"
                    >
                        <Icons.ChevronLeft size={18} color="#f6f6f8" strokeWidth={2.2} />
                    </Pressable>
                </View>
            </View>

            <AvatarNotice Message={noticeText} OnDismiss={() => noticeRef.current?.Dismiss()} />

            {!isMeetMode ? (
                <AgentPicker
                    Visible={pickerOpen}
                    Title="Talk to"
                    Subtitle="Switching starts a new LiveKit voice session with the selected agent."
                    SelectedName={agentName ?? undefined}
                    OnClose={() => setPickerOpen(false)}
                    OnSelect={({ ID, Name }) => {
                        setPickerOpen(false);
                        if (ID === preferredAgentId) return;
                        SetDefaultAgent(ID, Name);
                        setAgentName(Name);
                        setPreferredAgentId(ID);
                        setSessionEpoch((n) => n + 1);
                    }}
                />
            ) : null}

            <VoiceCallBody
                MiddleHeight={middleHeight}
                OnMiddleLayout={setMiddleHeight}
                FontScale={fontScale}
                Motion={{
                    OrbScale: orbScale,
                    Ripples: [
                        { Scale: ripple1Scale, Opacity: ripple1Opacity },
                        { Scale: ripple2Scale, Opacity: ripple2Opacity },
                    ],
                }}
                LiveLevel={liveLevel}
                TranscriptLabel={transcriptLabel}
                TranscriptText={latest ? latest.Text : status.hint}
                TranscriptScrollRef={transcriptScrollRef}
                IsMuted={isMuted}
                OnToggleMute={() => void sessionRef.current?.ToggleMicrophone()}
                AudioRoute={audioRoute}
                OnToggleAudioRoute={() => void sessionRef.current?.ToggleAudioRoute()}
                VoiceResponsesEnabled={voiceResponsesEnabled}
                OnToggleVoiceResponses={() => SetVoiceResponses(!voiceResponsesEnabled)}
                ModelVoiceLabel={modelVoiceLabel}
                ShowCameraControl={isMeetMode}
                IsCameraEnabled={isCameraEnabled}
                OnToggleCamera={() => void sessionRef.current?.ToggleCamera()}
                Participants={participantChips}
                VideoSlot={hasRenderableVideo ? <MeetVideoGrid Participants={allParticipants} /> : undefined}
                OnStop={close}
            />
        </SafeAreaView>
    );
}

/** Graceful fallback card for unavailable / ended voice sessions. */
function FallbackScreen({ title, body, onClose }: { title: string; body: string; onClose: () => void }) {
    return (
        <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
            <View style={styles.atmospheric} />
            <View style={styles.topRow}>
                <View style={{ flex: 1 }} />
                <Pressable hitSlop={8} style={styles.closeBtn} onPress={onClose} accessibilityRole="button" accessibilityLabel="Back">
                    <Icons.ChevronLeft size={18} color="#f6f6f8" strokeWidth={2.2} />
                </Pressable>
            </View>
            <View style={styles.fallbackStage}>
                <View style={styles.fallbackIcon}>
                    <Icons.Mic size={26} color="#aab6ff" strokeWidth={2} />
                </View>
                <Text style={styles.fallbackTitle}>{title}</Text>
                <Text style={styles.fallbackBody}>{body}</Text>
                <Pressable style={styles.fallbackBtn} onPress={onClose} accessibilityRole="button" accessibilityLabel="Back to chat">
                    <Text style={styles.fallbackBtnText}>Back to chat</Text>
                </Pressable>
            </View>
        </SafeAreaView>
    );
}

function classifyStartFailure(message: string): VoiceUnavailableReason {
    if (/permission|denied|not granted/i.test(message)) {
        return 'permission';
    }
    if (/no active realtime|livekit|room token|realtime/i.test(message)) {
        return 'backend';
    }
    return 'unknown';
}

function formatModelVoiceLabel(info: MobileVoiceModelInfo | null): string | null {
    if (!info) return null;
    const parts = [info.ModelName, info.VoiceName].filter((s): s is string => Boolean(s && s.trim()));
    return parts.length > 0 ? parts.join(' · ') : null;
}

/** Human copy for each reason a LiveKit voice session couldn't start. */
function unavailableCopy(reason: VoiceUnavailableReason | null, detail?: string | null): string {
    switch (reason) {
        case 'permission':
            return 'Microphone access is off. Enable it in your device Settings to talk with your agents.';
        case 'backend':
            return detail && detail.trim().length > 0
                ? detail
                : "This workspace's server doesn't have LiveKit voice enabled yet. You can still chat by text.";
        case 'unknown':
        default:
            return detail && detail.trim().length > 0
                ? detail
                : 'Voice could not start. You can still chat by text.';
    }
}

/** Status pill styling + copy per session state. */
function statusFor(state: MobileVoiceConnectionState | 'unavailable'): {
    label: string;
    hint: string;
    accent: string;
    pillBg: string;
    pillBorder: string;
} {
    switch (state) {
        case 'connecting':
            return { label: 'Connecting', hint: 'Joining your LiveKit voice session…', accent: '#aab6ff', pillBg: 'rgba(120,140,255,0.14)', pillBorder: 'rgba(120,140,255,0.30)' };
        case 'reconnecting':
            return { label: 'Reconnecting', hint: 'Reconnecting audio…', accent: '#f0c36b', pillBg: 'rgba(240,195,107,0.14)', pillBorder: 'rgba(240,195,107,0.30)' };
        case 'speaking':
            return { label: 'Speaking', hint: 'The agent is responding…', accent: '#6688f0', pillBg: 'rgba(102,136,240,0.14)', pillBorder: 'rgba(102,136,240,0.30)' };
        case 'thinking':
            return { label: 'Thinking', hint: 'One moment…', accent: '#b9b9c4', pillBg: 'rgba(255,255,255,0.08)', pillBorder: 'rgba(255,255,255,0.14)' };
        case 'listening':
        default:
            return { label: 'Listening', hint: 'Go ahead — ask anything.', accent: '#6ce0c0', pillBg: 'rgba(46,196,163,0.14)', pillBorder: 'rgba(46,196,163,0.28)' };
    }
}

const styles = StyleSheet.create({
    safe: { flex: 1, backgroundColor: DARK_BG },
    atmospheric: { ...StyleSheet.absoluteFillObject, backgroundColor: DARK_BG },
    topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18, paddingTop: 12, paddingBottom: 4 },
    listeningPill: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 8, paddingRight: 14, paddingVertical: 6, borderRadius: 999, borderWidth: 1 },
    listeningDot: { width: 8, height: 8, borderRadius: 4 },
    listeningText: { fontSize: 12.5, fontWeight: Type.semibold },
    agentChip: { flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: 165, marginLeft: 10, paddingLeft: 12, paddingRight: 9, paddingVertical: 6, borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.08)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.10)' },
    agentChipText: { flexShrink: 1, fontSize: 12.5, fontWeight: Type.semibold, color: '#f6f6f8' },
    topActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    closeBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.08)', alignItems: 'center', justifyContent: 'center' },

    fallbackStage: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 36, paddingBottom: 80 },
    fallbackIcon: { width: 64, height: 64, borderRadius: 32, backgroundColor: 'rgba(255,255,255,0.08)', alignItems: 'center', justifyContent: 'center', marginBottom: 22 },
    fallbackTitle: { fontSize: 22, fontWeight: Type.bold, color: '#f6f6f8', textAlign: 'center', marginBottom: 12 },
    fallbackBody: { fontSize: 15, lineHeight: 22, color: '#b9b9c4', textAlign: 'center', marginBottom: 30 },
    fallbackBtn: { paddingHorizontal: 22, paddingVertical: 12, borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.12)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)' },
    fallbackBtnText: { fontSize: 14.5, fontWeight: Type.semibold, color: '#f6f6f8' },
});
