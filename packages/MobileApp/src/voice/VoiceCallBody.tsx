import type { ReactNode, RefObject } from 'react';
import { Animated, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Icons } from '@/components/Icon';
import { Type } from '@/theme/tokens';
import type { MobileAudioRoute } from '@/voice/rn-audio-adapter';
import { TRANSCRIPT_CARD, VoiceStageLayout, type VoiceStageMetrics } from '@/voice/voice-call-layout';

/**
 * @fileoverview The voice call screen under its top row and notice: the orb's stage (or optional
 * Meet video slot), participant strip, transcript card, and live call controls.
 *
 * The controls sit in flow at the bottom and the middle takes what they leave, so the card always
 * ends above them; how the middle is split is `VoiceStageLayout`'s rule. Part of the voice screen's
 * own module so its layout can be tested without the screen's services.
 */

/** An animated number (an `Animated.Value` or an interpolation of one). */
type VoiceAnimatedNumber = ReturnType<Animated.Value['interpolate']>;

/** The breathing orb's animated transform and opacity, owned by the screen. */
export type VoiceOrbMotion = {
    OrbScale: VoiceAnimatedNumber;
    Ripples: ReadonlyArray<{ Scale: VoiceAnimatedNumber; Opacity: VoiceAnimatedNumber }>;
};

/** Compact participant chip shown in multi-person / agent MJ Meet rooms. */
export interface VoiceParticipantChip {
    Identity: string;
    DisplayName: string;
    Role: 'host' | 'agent' | 'participant';
    IsSpeaking: boolean;
    IsLocal: boolean;
}

/** What the call body renders. */
export type VoiceCallBodyProps = {
    /** Height of the middle (the stage and the card), as last measured; `null` before the first layout. */
    MiddleHeight: number | null;
    /** Called when the middle is laid out, with its height. */
    OnMiddleLayout: (height: number) => void;
    /** The phone's text size (`useWindowDimensions().fontScale`). */
    FontScale: number;
    /** The orb's motion. */
    Motion: VoiceOrbMotion;
    /** The live audio level that scales the waveform's bars, or `null` when silent/unmetered. */
    LiveLevel: number | null;
    /** The card's label, e.g. "YOU · LIVE". */
    TranscriptLabel: string;
    /** The caption shown in the card (or the current state's hint before the first word). */
    TranscriptText: string;
    /** The caption's scroll view, which is kept at its end as the caption grows. */
    TranscriptScrollRef: RefObject<ScrollView | null>;
    /** Whether the local microphone is currently muted. */
    IsMuted: boolean;
    /** Called when the user taps Mute / Unmute. */
    OnToggleMute: () => void;
    /** Active audio output route (`'speaker'` or `'earpiece'`). */
    AudioRoute: MobileAudioRoute;
    /** Called when the user toggles speaker vs. earpiece audio route. */
    OnToggleAudioRoute: () => void;
    /** Called when the user taps the red button ("End call" to a screen reader). */
    OnStop: () => void;
    /** Whether spoken agent audio output (`pref.voiceResponses`) is currently enabled. */
    VoiceResponsesEnabled?: boolean;
    /** Called when the user toggles spoken agent voice responses. */
    OnToggleVoiceResponses?: () => void;
    /** Optional model & voice summary displayed above the controls. */
    ModelVoiceLabel?: string | null;
    /** Whether to render the camera toggle pill (for MJ Meet rooms). */
    ShowCameraControl?: boolean;
    /** Whether the local camera is enabled. */
    IsCameraEnabled?: boolean;
    /** Called when the user toggles the local camera in a Meet room. */
    OnToggleCamera?: () => void;
    /** Optional participant chips rendered for multi-person Meet rooms. */
    Participants?: readonly VoiceParticipantChip[];
    /** Optional rendered video grid; replaces the breathing orb when video tracks are active. */
    VideoSlot?: ReactNode;
};

/**
 * Renders the stage (or optional Meet video grid), the transcript card, and the wired call
 * controls as one column that fills the space under the notice.
 */
export function VoiceCallBody({
    MiddleHeight,
    OnMiddleLayout,
    FontScale,
    Motion,
    LiveLevel,
    TranscriptLabel,
    TranscriptText,
    TranscriptScrollRef,
    IsMuted,
    OnToggleMute,
    AudioRoute,
    OnToggleAudioRoute,
    OnStop,
    VoiceResponsesEnabled = true,
    OnToggleVoiceResponses,
    ModelVoiceLabel,
    ShowCameraControl = false,
    IsCameraEnabled = false,
    OnToggleCamera,
    Participants,
    VideoSlot,
}: VoiceCallBodyProps) {
    const muteLabel = IsMuted ? 'Unmute microphone' : 'Mute microphone';
    const routeLabel = AudioRoute === 'speaker' ? 'Switch to earpiece' : 'Switch to speaker';
    const voiceOutLabel = VoiceResponsesEnabled ? 'Mute agent voice' : 'Unmute agent voice';
    const cameraLabel = IsCameraEnabled ? 'Turn camera off' : 'Turn camera on';
    const showQuickRow = Boolean(OnToggleVoiceResponses || (ShowCameraControl && OnToggleCamera) || ModelVoiceLabel);

    return (
        <View style={styles.body}>
            <View style={styles.middle} onLayout={(e) => OnMiddleLayout(e.nativeEvent.layout.height)}>
                {Participants && Participants.length > 0 ? (
                    <ParticipantStrip Participants={Participants} />
                ) : null}

                {VideoSlot ? (
                    VideoSlot
                ) : (
                    <VoiceStage Metrics={VoiceStageLayout(MiddleHeight, FontScale)} Motion={Motion} LiveLevel={LiveLevel} />
                )}

                <View style={styles.transcriptCard}>
                    <Text style={styles.transcriptLabel}>{TranscriptLabel}</Text>
                    <ScrollView
                        ref={TranscriptScrollRef}
                        style={styles.transcriptScroll}
                        onContentSizeChange={() => TranscriptScrollRef.current?.scrollToEnd({ animated: true })}
                    >
                        <Text style={styles.transcript}>{TranscriptText}</Text>
                    </ScrollView>
                </View>
            </View>

            <View style={styles.controlsBlock}>
                {showQuickRow ? (
                    <View style={styles.quickRow}>
                        {ModelVoiceLabel ? (
                            <View style={styles.metaPill}>
                                <Text style={styles.metaPillText} numberOfLines={1}>{ModelVoiceLabel}</Text>
                            </View>
                        ) : null}
                        {OnToggleVoiceResponses ? (
                            <Pressable
                                style={[styles.quickPill, !VoiceResponsesEnabled && styles.quickPillMuted]}
                                onPress={OnToggleVoiceResponses}
                                accessibilityRole="button"
                                accessibilityLabel={voiceOutLabel}
                                accessibilityState={{ selected: VoiceResponsesEnabled }}
                            >
                                {VoiceResponsesEnabled ? (
                                    <Icons.Volume2 size={14} color="#c7d0ff" strokeWidth={2.2} />
                                ) : (
                                    <Icons.VolumeX size={14} color="#f5a3a6" strokeWidth={2.2} />
                                )}
                                <Text style={[styles.quickPillText, !VoiceResponsesEnabled && styles.quickPillTextMuted]}>
                                    {VoiceResponsesEnabled ? 'Voice on' : 'Captions only'}
                                </Text>
                            </Pressable>
                        ) : null}
                        {ShowCameraControl && OnToggleCamera ? (
                            <Pressable
                                style={[styles.quickPill, IsCameraEnabled && styles.quickPillActive]}
                                onPress={OnToggleCamera}
                                accessibilityRole="button"
                                accessibilityLabel={cameraLabel}
                                accessibilityState={{ selected: IsCameraEnabled }}
                            >
                                {IsCameraEnabled ? (
                                    <Icons.Video size={14} color="#6ce0c0" strokeWidth={2.2} />
                                ) : (
                                    <Icons.VideoOff size={14} color="#b9b9c4" strokeWidth={2.2} />
                                )}
                                <Text style={[styles.quickPillText, IsCameraEnabled && styles.quickPillTextActive]}>
                                    {IsCameraEnabled ? 'Camera on' : 'Camera'}
                                </Text>
                            </Pressable>
                        ) : null}
                    </View>
                ) : null}

                <View style={styles.controls}>
                    <Pressable
                        style={[styles.ctrlBtn, IsMuted && styles.ctrlBtnMuted]}
                        onPress={OnToggleMute}
                        accessibilityRole="button"
                        accessibilityLabel={muteLabel}
                        accessibilityState={{ selected: IsMuted }}
                    >
                        {IsMuted ? (
                            <Icons.MicOff size={22} color="#ffb4b7" strokeWidth={2.2} />
                        ) : (
                            <Icons.Mic size={22} color="#f6f6f8" strokeWidth={2.2} />
                        )}
                    </Pressable>

                    <Pressable
                        style={styles.ctrlBtnPrimary}
                        onPress={OnStop}
                        accessibilityRole="button"
                        accessibilityLabel="End call"
                    >
                        <View style={styles.ctrlSquare} />
                    </Pressable>

                    <Pressable
                        style={[styles.ctrlBtn, AudioRoute === 'speaker' && styles.ctrlBtnActive]}
                        onPress={OnToggleAudioRoute}
                        accessibilityRole="button"
                        accessibilityLabel={routeLabel}
                        accessibilityState={{ selected: AudioRoute === 'speaker' }}
                    >
                        {AudioRoute === 'speaker' ? (
                            <Icons.Volume2 size={22} color="#aab6ff" strokeWidth={2.2} />
                        ) : (
                            <Icons.Phone size={22} color="#f6f6f8" strokeWidth={2.2} />
                        )}
                    </Pressable>
                </View>

                <Text style={styles.ctrlLabel}>
                    {IsMuted ? 'Microphone muted' : AudioRoute === 'speaker' ? 'Speaker · tap red button to end' : 'Earpiece · tap red button to end'}
                </Text>
            </View>
        </View>
    );
}

/** Compact participant presence row for MJ Meet rooms. */
function ParticipantStrip({ Participants }: { Participants: readonly VoiceParticipantChip[] }) {
    return (
        <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.participantScroll}
            contentContainerStyle={styles.participantRow}
        >
            {Participants.map((p) => (
                <View
                    key={p.Identity}
                    style={[styles.participantChip, p.IsSpeaking && styles.participantChipSpeaking]}
                >
                    <View style={[styles.participantDot, p.Role === 'agent' ? styles.agentDot : styles.humanDot]} />
                    <Text style={styles.participantName} numberOfLines={1}>
                        {p.IsLocal ? `${p.DisplayName} (You)` : p.DisplayName}
                    </Text>
                </View>
            ))}
        </ScrollView>
    );
}

/**
 * The orb, its two ripple rings and the waveform, at the sizes {@link VoiceStageLayout} gives.
 */
function VoiceStage({ Metrics, Motion, LiveLevel }: { Metrics: VoiceStageMetrics; Motion: VoiceOrbMotion; LiveLevel: number | null }) {
    const frame = { width: Metrics.Frame, height: Metrics.Frame, borderRadius: Metrics.Frame / 2 };
    const orb = { width: Metrics.Orb, height: Metrics.Orb, borderRadius: Metrics.Orb / 2 };
    return (
        <View style={[styles.stage, { height: Metrics.Height, paddingTop: Metrics.TopGap }]}>
            <View style={[styles.orbFrame, frame]}>
                {Motion.Ripples.map((r, i) => (
                    <Animated.View key={i} style={[styles.ripple, frame, { transform: [{ scale: r.Scale }], opacity: r.Opacity }]} />
                ))}
                <Animated.View style={[styles.orb, orb, { shadowRadius: Metrics.Glow, transform: [{ scale: Motion.OrbScale }] }]} />
            </View>
            <View style={[styles.waveform, { marginTop: Metrics.WaveGap, height: Metrics.Wave }]}>
                {WAVE_HEIGHTS.map((h, i) => (
                    <View key={i} style={[styles.bar, { height: barHeight(h * Metrics.Scale, LiveLevel) }]} />
                ))}
            </View>
        </View>
    );
}

/** Mix the static bar profile with the live audio level when available. */
function barHeight(base: number, level: number | null): number {
    if (level == null) return base;
    const clamped = Math.max(0.08, Math.min(1, level * 1.4));
    return Math.round(base * (0.35 + clamped * 0.85));
}

const WAVE_HEIGHTS = [18, 32, 52, 42, 28, 48, 36, 22, 40, 30, 50, 24, 38];

const styles = StyleSheet.create({
    body: { flex: 1 },
    middle: { flex: 1 },

    participantScroll: { flexGrow: 0, maxHeight: 40, marginBottom: 6 },
    participantRow: { paddingHorizontal: 18, gap: 8, alignItems: 'center' },
    participantChip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        backgroundColor: 'rgba(255,255,255,0.08)',
        borderWidth: 1,
        borderColor: 'rgba(255,255,255,0.10)',
    },
    participantChipSpeaking: {
        borderColor: '#6ce0c0',
        backgroundColor: 'rgba(108,224,192,0.14)',
    },
    participantDot: { width: 7, height: 7, borderRadius: 3.5 },
    agentDot: { backgroundColor: '#6688f0' },
    humanDot: { backgroundColor: '#6ce0c0' },
    participantName: { fontSize: 12, fontWeight: Type.medium, color: '#f6f6f8', maxWidth: 120 },

    stage: { alignItems: 'center' },
    orbFrame: { alignItems: 'center', justifyContent: 'center' },
    ripple: { position: 'absolute', borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.18)' },
    orb: { backgroundColor: '#233b9b', shadowColor: '#4860dc', shadowOpacity: 0.55, shadowRadius: 40, shadowOffset: { width: 0, height: 0 }, elevation: 20 },

    waveform: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    bar: { width: 4, borderRadius: 2, backgroundColor: '#6688f0' },

    transcriptCard: {
        flexShrink: 1,
        marginHorizontal: 24,
        padding: TRANSCRIPT_CARD.Padding,
        borderRadius: 20,
        backgroundColor: 'rgba(255,255,255,0.07)',
        borderWidth: TRANSCRIPT_CARD.Border,
        borderColor: 'rgba(255,255,255,0.10)',
    },
    transcriptLabel: { fontSize: 10, fontWeight: '700', letterSpacing: 1.6, lineHeight: TRANSCRIPT_CARD.LabelLineHeight, color: '#8e8e9c', marginBottom: TRANSCRIPT_CARD.LabelGap },
    transcriptScroll: { flexGrow: 0, flexShrink: 1 },
    transcript: { fontSize: 19, lineHeight: TRANSCRIPT_CARD.CaptionLineHeight, color: '#f6f6f8', fontWeight: Type.medium, letterSpacing: -0.2 },

    controlsBlock: { paddingTop: 14, paddingBottom: 12 },
    quickRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingHorizontal: 18,
        marginBottom: 14,
    },
    metaPill: {
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 999,
        backgroundColor: 'rgba(255,255,255,0.06)',
        borderWidth: 1,
        borderColor: 'rgba(255,255,255,0.10)',
        maxWidth: 200,
    },
    metaPillText: { fontSize: 11.5, fontWeight: Type.medium, color: '#b9b9c4' },
    quickPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 11,
        paddingVertical: 6,
        borderRadius: 999,
        backgroundColor: 'rgba(120,140,255,0.12)',
        borderWidth: 1,
        borderColor: 'rgba(120,140,255,0.28)',
    },
    quickPillMuted: {
        backgroundColor: 'rgba(214,58,63,0.16)',
        borderColor: 'rgba(245,163,166,0.34)',
    },
    quickPillActive: {
        backgroundColor: 'rgba(46,196,163,0.14)',
        borderColor: 'rgba(108,224,192,0.34)',
    },
    quickPillText: { fontSize: 12, fontWeight: Type.semibold, color: '#c7d0ff' },
    quickPillTextMuted: { color: '#f5a3a6' },
    quickPillTextActive: { color: '#6ce0c0' },

    controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 32 },
    ctrlBtn: { width: 64, height: 64, borderRadius: 32, backgroundColor: 'rgba(255,255,255,0.10)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center' },
    ctrlBtnMuted: { backgroundColor: 'rgba(214,58,63,0.22)', borderColor: 'rgba(255,130,135,0.40)' },
    ctrlBtnActive: { backgroundColor: 'rgba(102,136,240,0.20)', borderColor: 'rgba(170,182,255,0.38)' },
    ctrlBtnPrimary: { width: 84, height: 84, borderRadius: 42, backgroundColor: '#d63a3f', shadowColor: '#ff5a5f', shadowOpacity: 0.45, shadowRadius: 30, shadowOffset: { width: 0, height: 12 }, elevation: 12, alignItems: 'center', justifyContent: 'center' },
    ctrlSquare: { width: 28, height: 28, borderRadius: 4, backgroundColor: '#ffffff' },
    ctrlLabel: { marginTop: 16, textAlign: 'center', fontSize: 12, color: '#8e8e9c', letterSpacing: 0.3 },
});
