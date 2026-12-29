import {
    OpenAILiveEventProcessor,
    type OpenAILiveUsage,
} from '@memberjunction/ai-openai-live-protocol';
import { RegisterClass } from '@memberjunction/global';
import {
    ClientRealtimeSessionConfig,
    JSONObject,
    RealtimeTranscript,
    RealtimeContextNoteOptions,
    RealtimeToolBatchBarrier,
    RenderLateToolResultNote,
    RenderRealtimeMemorySeedAsContextNote,
} from '@memberjunction/ai';
import { RealtimeAudioMeter } from '../audio/audioMeter';
import {
    BaseRealtimeClient,
    RealtimeClientReconnectContext,
    RealtimeClientState,
} from '../generic/baseRealtimeClient';
import {
    IRealtimeAudioSink,
    IRealtimeDataChannel,
    IRealtimePeerConnection,
    IRealtimeRtpSender,
} from '../generic/realtimeWebRTC';

/** Minimal subset of `RTCRtpTransceiver` used for sendonly video and pre-negotiated Instant Connect audio. */
export interface IRealtimeRtpTransceiver {
    readonly sender: IRealtimeRtpSender; // case-violation-ok-legacy-back-compat: platform RTCRtpTransceiver property name
    readonly currentDirection?: RTCRtpTransceiverDirection | null; // case-violation-ok-legacy-back-compat: platform RTCRtpTransceiver property name
    setCodecPreferences?(codecs: RTCRtpCodec[]): void; // case-violation-ok-legacy-back-compat: platform RTCRtpTransceiver method name
}

/**
 * Extended peer connection interface for OpenAILiveClient to support non-trickle ICE gathering
 * and WebRTC transceivers (sendonly video and Instant Connect audio-without-mic).
 */
export interface IRealtimeLivePeerConnection extends IRealtimePeerConnection {
    iceGatheringState?: RTCIceGatheringState;
    readonly localDescription?: RTCSessionDescriptionInit | null;
    addEventListener?(type: string, listener: (event: Event) => void): void;
    removeEventListener?(type: string, listener: (event: Event) => void): void;
    addTransceiver?(kind: 'audio' | 'video', init?: RTCRtpTransceiverInit): IRealtimeRtpTransceiver;
}

/** Controls which context-sync event(s) are emitted when video sharing starts, swaps, or stops. */
export type OpenAILiveVideoSyncMode = 'thinking' | 'instructions' | 'both';

/** Options for {@link OpenAILiveClient.SetVideoTrack} / {@link OpenAILiveClient.ReplaceVideoStream}. */
export interface OpenAILiveVideoOptions {
    /** Human-readable source label for context-sync events (e.g. `'camera'`, `'screen'`, `'canvas'`). */
    SourceLabel?: string;
    /** Whether to stop the previously attached video track when replacing/clearing it. Defaults to `true`. */
    StopPrevious?: boolean;
    /** Context-sync event(s) to emit over the data channel. Defaults to `'both'`. */
    SyncMode?: OpenAILiveVideoSyncMode;
}

/** Options for {@link OpenAILiveClient.PrepareInstantConnect}. */
export interface OpenAILiveInstantConnectOptions {
    /** When `true`, fall back to standard `POST /v1/live/sessions` if Instant Connect ticket creation fails. */
    FallbackToSessions?: boolean;
    /** Optional webhook metadata (`app`) sent with the connection ticket request. */
    AppMetadata?: Record<string, unknown>;
    /** Override whether to negotiate a sendonly video transceiver in the ticket offer. */
    Video?: boolean;
}

/** Result returned by {@link OpenAILiveClient.PrepareInstantConnect}. */
export interface OpenAILivePreparedTicket {
    AnswerSdp: string;
    TicketId?: string;
    ExpiresAt?: number;
    FallbackUsed: boolean;
}

/** Result returned by {@link OpenAILiveClient.RefreshInstantConnect}. */
export interface OpenAILiveTicketRefreshOutcome {
    Status: 'kept' | 'replaced';
    TicketId?: string;
    ExpiresAt?: number;
    AnswerSdp?: string;
}

/** Non-overlapping breakdown of live session billing seconds. */
export interface OpenAILiveDurationBreakdown {
    TotalSeconds: number;
    ActiveAudioOnlySeconds: number;
    ActiveVideoSeconds: number;
    StandbySeconds: number;
}

/** Per-minute rates for OpenAI GPT-Live 1.2 duration billing. */
export interface OpenAILiveDurationRates {
    ActiveAudioPerMinute: number;
    VideoSurchargePerMinute: number;
    StandbyPerMinute: number;
}

const DEFAULT_LIVE_DURATION_RATES: OpenAILiveDurationRates = {
    ActiveAudioPerMinute: 0.05,
    VideoSurchargePerMinute: 0.02,
    StandbyPerMinute: 0.02,
};

const SECONDS_PER_MINUTE = 60; // 60 seconds per billed minute

/**
 * Reorders RTP video codecs so `video/H264` entries appear first while preserving relative order
 * for all H.264 and fallback codecs. Used with `RTCRtpTransceiver.setCodecPreferences`.
 */
export function PreferH264VideoCodecs(codecs: readonly RTCRtpCodec[]): RTCRtpCodec[] {
    const h264: RTCRtpCodec[] = [];
    const others: RTCRtpCodec[] = [];
    for (const codec of codecs) {
        if (codec.mimeType.toLowerCase() === 'video/h264') {
            h264.push(codec);
        } else {
            others.push(codec);
        }
    }
    return [...h264, ...others];
}

/** Returns `true` when an SDP contains an `m=video` media section advertising H.264. */
export function SdpHasH264Video(sdp: string): boolean {
    const lines = sdp.split(/\r?\n/);
    let inVideo = false;
    for (const line of lines) {
        if (line.startsWith('m=')) {
            inVideo = line.startsWith('m=video ');
            continue;
        }
        if (inVideo && /^a=rtpmap:\d+\s+H264\/\d+/i.test(line)) {
            return true;
        }
    }
    return false;
}

/**
 * Computes exact per-second cost for an OpenAI GPT-Live 1.2 session across active audio-only
 * (`$0.05/min`), active audio+video (`+$0.02/min` surcharge = `$0.07/min`), and standby (`$0.02/min`).
 */
export function CalculateOpenAILiveCost(
    breakdown: OpenAILiveDurationBreakdown,
    rates: Partial<OpenAILiveDurationRates> = {}
): number {
    const activeAudioRate = rates.ActiveAudioPerMinute ?? DEFAULT_LIVE_DURATION_RATES.ActiveAudioPerMinute;
    const videoSurchargeRate = rates.VideoSurchargePerMinute ?? DEFAULT_LIVE_DURATION_RATES.VideoSurchargePerMinute;
    const standbyRate = rates.StandbyPerMinute ?? DEFAULT_LIVE_DURATION_RATES.StandbyPerMinute;
    const activeSeconds = breakdown.ActiveAudioOnlySeconds + breakdown.ActiveVideoSeconds;
    const raw =
        (activeSeconds / SECONDS_PER_MINUTE) * activeAudioRate +
        (breakdown.ActiveVideoSeconds / SECONDS_PER_MINUTE) * videoSurchargeRate +
        (breakdown.StandbySeconds / SECONDS_PER_MINUTE) * standbyRate;
    return Math.round(raw * 1e8) / 1e8;
}

/**
 * Browser WebRTC client driver for the OpenAI Live Realtime API (`gpt-live-1`).
 *
 * Implements the browser-direct WebRTC topology specified in Section 5 of the OpenAI Live plan:
 * 1. Exchanges SDP offer for answer with an application server SDP broker (`POST /v1/live/sessions`),
 *    keeping the project API key and session configuration on the trusted server.
 * 2. Creates the `'oai-events'` data channel **before** `createOffer()`.
 * 3. Waits for non-trickle ICE (`iceGatheringState === 'complete'`).
 * 4. The HTTP SDP exchange starts the session — never sends `session.start` on the data channel.
 * 5. Media rides WebRTC tracks: `session.input_audio.append` and `session.output_audio.delta` are forbidden on the data channel.
 * 6. Omits `audio.format` entirely (SDP negotiates codecs).
 * 7. Accounts for OpenAI Live's 15-second WebRTC session pre-bill.
 *
 * Registered under `'openai-live'` and `'OpenAILiveRealtime'`.
 */
@RegisterClass(BaseRealtimeClient, 'openai-live')
@RegisterClass(BaseRealtimeClient, 'OpenAILiveRealtime')
export class OpenAILiveClient extends BaseRealtimeClient {
    public static readonly PREBILL_DURATION_SECONDS = 15; // OpenAI Live WebRTC initialization pre-bill (credited toward session duration)
    public static readonly PLAYBACK_DRAIN_SILENCE_MS = 200; // silence window before closing out an assistant transcript
    public static readonly PLAYBACK_DRAIN_TRANSCRIPT_GAP_MS = 300; // minimum gap after last delta before silence drain triggers
    public static readonly PLAYBACK_DRAIN_SILENCE_THRESHOLD = 0.01; // RMS threshold considered silent on output meter
    public static readonly ASSISTANT_SAFETY_BACKSTOP_MS = 3000; // fallback timer to finalize assistant transcript when meter is absent
    public static readonly MAX_OUTBOUND_QUEUE_SIZE = 100; // bounded pre-open data channel frame queue
    public static readonly ACTIVE_AUDIO_RATE_PER_MINUTE = DEFAULT_LIVE_DURATION_RATES.ActiveAudioPerMinute; // GPT-Live 1.2 active audio-only list rate ($0.05/min)
    public static readonly VIDEO_SURCHARGE_PER_MINUTE = DEFAULT_LIVE_DURATION_RATES.VideoSurchargePerMinute; // GPT-Live 1.2 active video surcharge ($0.02/min, $0.07/min total)
    public static readonly STANDBY_RATE_PER_MINUTE = DEFAULT_LIVE_DURATION_RATES.StandbyPerMinute; // GPT-Live 1.2 WebRTC standby list rate ($0.02/min)

    // ── Transport ──────────────────────────────────────────────────────────────
    private peerConnection: IRealtimeLivePeerConnection | null = null;
    protected dataChannel: IRealtimeDataChannel | null = null;
    private remoteAudioEl: IRealtimeAudioSink | null = null;
    private micStream: MediaStream | null = null;
    /** The senders carrying the mic tracks, kept so {@link ReplaceMicrophone} can move them to a new track. */
    private micSenders: IRealtimeRtpSender[] = [];
    private audioTransceiver: IRealtimeRtpTransceiver | null = null;
    private videoTransceiver: IRealtimeRtpTransceiver | null = null;
    private activeVideoTrack: MediaStreamTrack | null = null;
    private pendingVideoTrack: MediaStreamTrack | null = null;
    private activeVideoEndedListener: (() => void) | null = null;
    private videoSourceLabel = 'camera';
    private videoSyncMode: OpenAILiveVideoSyncMode = 'both';
    private videoNegotiated = false;
    private videoSharingActive = false;
    private pendingStandbyVideoSync = false;
    private isStandby = false;
    private sessionId: string | undefined;
    private preparedAnswerSdp: string | null = null;
    private instantConnectTicketId: string | undefined;
    private instantConnectExpiresAt: number | undefined;
    private instantConnectAttemptId = 0;
    private accumulatedActiveVideoMs = 0;
    private activeVideoSegmentStartMs: number | null = null;
    private accumulatedStandbyMs = 0;
    private standbySegmentStartMs: number | null = null;
    protected sessionConfig: JSONObject | null = null;
    private activeConfig: ClientRealtimeSessionConfig | null = null;

    protected override get DefaultCallDurationSeconds(): number | undefined {
        return 3600;
    }

    // ── State Machine ──────────────────────────────────────────────────────────
    private currentState: RealtimeClientState = 'closed';
    private responseActive = false;
    private audioPlaying = false;
    private pendingNarration = false;
    private totalDurationSeconds = OpenAILiveClient.PREBILL_DURATION_SECONDS;
    private lastOutputTranscriptTime = 0;
    private drainSilenceStartTime: number | null = null;
    private playbackDrainInterval: ReturnType<typeof setInterval> | null = null;
    private assistantSafetyBackstopTimer: ReturnType<typeof setTimeout> | null = null;
    private clientDelegationCallIds = new Set<string>();
    private readonly events = new OpenAILiveEventProcessor({
        OnStarted: id => {
            if (id) this.sessionId = id;
            this.setState('listening');
            if (this.pendingVideoTrack) {
                const track = this.pendingVideoTrack;
                this.pendingVideoTrack = null;
                void this.SetVideoTrack(track, { SourceLabel: this.videoSourceLabel, SyncMode: this.videoSyncMode });
            }
        },
        OnPaused: () => this.enterStandby(),
        OnResumed: () => this.exitStandby(),
        OnClosed: () => {
            this.setState('closed');
            void this.Disconnect();
        },
        OnTranscript: transcript => this.receiveTranscript(transcript),
        OnToolCall: call => this.handleToolCallItem(call.CallID, call.ToolName, call.Arguments),
        OnDelegation: call => {
            this.events.Flush();
            this.finishPlayback();
            // On the remote reasoning plane this only announces that reasoning has begun.
            if (call && !this.isResponsesDelegation()) {
                this.clientDelegationCallIds.add(call.CallID);
                this.emitToolCall({ CallID: call.CallID, ToolName: call.ToolName, ArgumentsJson: call.Arguments });
            }
        },
        OnResponseCompleted: () => {
            if (this.toolBatchBarrier.IsEmpty) this.events.EndToolBatch();
            this.finishPlayback();
        },
        OnUsage: usage => this.receiveUsage(usage),
        OnError: (message, code) => this.receiveProviderError(message, code),
    });
    private toolBatchBarrier = new RealtimeToolBatchBarrier();
    private outboundQueue: Array<Record<string, unknown>> = [];

    // ── BaseRealtimeClient implementation ──────────────────────────────────────

    public get IsBusy(): boolean {
        return this.responseActive;
    }

    public get IsAudioPlaying(): boolean {
        return this.audioPlaying;
    }

    public get PrebillSeconds(): number {
        return OpenAILiveClient.PREBILL_DURATION_SECONDS;
    }

    public get State(): RealtimeClientState {
        return this.currentState;
    }

    /** Whether a `sendonly` video transceiver was negotiated on the current peer connection. */
    public get IsVideoNegotiated(): boolean {
        return this.videoNegotiated;
    }

    /** Whether a live video track is currently attached to the sendonly video sender. */
    public get IsVideoSharing(): boolean {
        return this.videoSharingActive;
    }

    /** Whether the session is currently in WebRTC standby (`session.paused`). */
    public get IsInStandby(): boolean {
        return this.isStandby;
    }

    /** Session ID reported by `session.started` (important for Instant Connect tickets, which omit it at prep time). */
    public get SessionId(): string | undefined {
        return this.sessionId;
    }

    /**
     * Connects to the OpenAI Live WebRTC endpoint via the application server SDP broker (`POST /v1/live/sessions`).
     * For `gpt-live-1.2` (or when `cameraStream` is provided), negotiates a `sendonly` H.264 video transceiver
     * before `createOffer()` without opening the camera unless a track is passed.
     */
    public async Connect(
        config: ClientRealtimeSessionConfig,
        micStream: MediaStream,
        cameraStream?: MediaStream
    ): Promise<void> {
        this.AssertTransportSupported(config);
        this.ApplySessionConfigTiming(config);
        this.activeConfig = config;
        this.sessionConfig = config.SessionConfig;
        this.micStream = micStream;
        this.resetDurationTracking();
        this.setState('connecting');

        const pc = this.createPeerConnection();
        this.peerConnection = pc;
        this.attachMicrophone(pc, micStream);
        this.attachVideoTransceiverIfSupported(pc, config, cameraStream);
        this.attachRemoteAudio(pc);

        // Capability obligation #9: input mic audio meter
        this.attachInputAudioMeter(RealtimeAudioMeter.ForMicStream(micStream));

        // Mechanics rule 2: create data channel BEFORE createOffer()
        const channel = pc.createDataChannel('oai-events');
        this.adoptDataChannel(channel);

        // Create local offer
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        // Mechanics rule 3: Non-trickle ICE (wait for iceGatheringState === 'complete')
        await this.waitForIceGatheringComplete(pc);

        // Mechanics rule 1: Exchange offer SDP for answer SDP via trusted server broker
        const offerSdp = pc.localDescription?.sdp ?? offer.sdp ?? '';
        const answerSdp = await this.postSdpOffer(offerSdp, config);
        await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });

        this.ArmConnectionDurationTimer();
        this.setState('connected');

        // Mechanics rule 7: account for 15s session pre-bill
        this.totalDurationSeconds = OpenAILiveClient.PREBILL_DURATION_SECONDS;
        this.emitUsage({
            DurationSeconds: OpenAILiveClient.PREBILL_DURATION_SECONDS,
            InputTokens: 0,
            OutputTokens: 0,
        });
    }

    /**
     * Prepares a pre-negotiated WebRTC Instant Connect ticket via `POST /v1/live/connections` (or broker)
     * without opening the microphone or incurring pre-bill charges.
     *
     * Call {@link ActivateInstantConnect} when the user starts the conversation, or
     * {@link RefreshInstantConnect} if the ticket approaches expiry.
     */
    public async PrepareInstantConnect(
        config: ClientRealtimeSessionConfig,
        options: OpenAILiveInstantConnectOptions = {}
    ): Promise<OpenAILivePreparedTicket> {
        this.AssertTransportSupported(config);
        this.ApplySessionConfigTiming(config);
        this.activeConfig = config;
        this.sessionConfig = config.SessionConfig;
        this.resetDurationTracking();
        this.instantConnectAttemptId += 1;
        this.setState('connecting');

        const pc = this.createPeerConnection();
        this.peerConnection = pc;
        this.attachAudioTransceiverForInstantConnect(pc);
        const negotiateVideo = options.Video ?? this.shouldNegotiateVideo(config);
        if (negotiateVideo) {
            this.configureVideoTransceiver(pc);
        }
        this.attachRemoteAudio(pc);

        const channel = pc.createDataChannel('oai-events');
        this.adoptDataChannel(channel);

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await this.waitForIceGatheringComplete(pc);
        const offerSdp = pc.localDescription?.sdp ?? offer.sdp ?? '';

        try {
            const ticket = await this.postInstantConnectOffer(offerSdp, config, options.AppMetadata);
            this.preparedAnswerSdp = ticket.AnswerSdp;
            this.instantConnectTicketId = ticket.TicketId;
            this.instantConnectExpiresAt = ticket.ExpiresAt;
            return { ...ticket, FallbackUsed: false };
        } catch (err) {
            if (!options.FallbackToSessions) {
                this.teardownPeerResources();
                this.setState('error');
                throw err;
            }
            const answerSdp = await this.postSdpOffer(offerSdp, config);
            this.preparedAnswerSdp = answerSdp;
            this.instantConnectTicketId = undefined;
            this.instantConnectExpiresAt = undefined;
            return { AnswerSdp: answerSdp, FallbackUsed: true };
        }
    }

    /**
     * Refreshes a prepared Instant Connect ticket via `POST /v1/live/connections/{id}`.
     *
     * - `Status: 'kept'` (`200 OK`): original peer connection, ticket ID, and answer SDP stay intact.
     * - `Status: 'replaced'` (`201 Created`): saved answer SDP, ticket ID, and expiry are updated.
     */
    public async RefreshInstantConnect(
        config: ClientRealtimeSessionConfig,
        appMetadata?: Record<string, unknown>
    ): Promise<OpenAILiveTicketRefreshOutcome> {
        if (!this.peerConnection || !this.instantConnectTicketId) {
            throw new Error('OpenAILiveClient: no prepared Instant Connect ticket to refresh');
        }
        const offer = await this.peerConnection.createOffer();
        await this.peerConnection.setLocalDescription(offer);
        await this.waitForIceGatheringComplete(this.peerConnection);
        const offerSdp = this.peerConnection.localDescription?.sdp ?? offer.sdp ?? '';

        const refreshed = await this.postInstantConnectRefresh(
            this.instantConnectTicketId,
            offerSdp,
            config,
            appMetadata
        );
        this.instantConnectExpiresAt = refreshed.ExpiresAt;
        if (refreshed.Status === 'replaced' && refreshed.AnswerSdp) {
            this.instantConnectTicketId = refreshed.TicketId;
            this.preparedAnswerSdp = refreshed.AnswerSdp;
        }
        return refreshed;
    }

    /**
     * Activates a prepared Instant Connect ticket by applying the saved SDP answer to the original
     * peer connection and attaching microphone tracks via `sender.replaceTrack`. Stops newly supplied
     * tracks if the attempt was cancelled or `replaceTrack` fails.
     */
    public async ActivateInstantConnect(micStream: MediaStream, cameraStream?: MediaStream): Promise<void> {
        const pc = this.peerConnection;
        const answerSdp = this.preparedAnswerSdp;
        if (!pc || !answerSdp) {
            micStream.getTracks().forEach((t) => t.stop());
            throw new Error('OpenAILiveClient: PrepareInstantConnect must complete before ActivateInstantConnect');
        }

        const attemptId = this.instantConnectAttemptId;
        this.micStream = micStream;
        const pendingCamTrack = cameraStream?.getVideoTracks()[0] ?? null;
        if (pendingCamTrack) {
            this.pendingVideoTrack = pendingCamTrack;
        }

        await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
        this.preparedAnswerSdp = null;

        const audioTracks = micStream.getAudioTracks();
        if (this.audioTransceiver) {
            try {
                if (this.instantConnectAttemptId !== attemptId || this.peerConnection !== pc) {
                    audioTracks.forEach((t) => t.stop());
                    throw new Error('OpenAILiveClient: Instant Connect attempt cancelled before attaching microphone');
                }
                await this.audioTransceiver.sender.replaceTrack(audioTracks[0] ?? null);
                this.micSenders = [this.audioTransceiver.sender];
            } catch (err) {
                audioTracks.forEach((t) => t.stop());
                throw err;
            }
        } else {
            this.attachMicrophone(pc, micStream);
        }

        this.attachInputAudioMeter(RealtimeAudioMeter.ForMicStream(micStream));
        this.ArmConnectionDurationTimer();
        this.setState('connected');

        this.totalDurationSeconds = OpenAILiveClient.PREBILL_DURATION_SECONDS;
        this.emitUsage({
            DurationSeconds: OpenAILiveClient.PREBILL_DURATION_SECONDS,
            InputTokens: 0,
            OutputTokens: 0,
        });
    }

    /**
     * Attaches, swaps, or removes an inbound video track (camera, screen, or canvas) mid-call
     * via `sender.replaceTrack` without tearing down the audio tracks or renegotiating SDP.
     * Emits OpenAI Live context-sync events (`session.thinking.append` / `session.instructions.append`).
     */
    public async SetVideoTrack(
        track: MediaStreamTrack | null,
        options: OpenAILiveVideoOptions = {}
    ): Promise<boolean> {
        const transceiver = this.videoTransceiver;
        if (!transceiver) {
            return false;
        }
        const sourceLabel = options.SourceLabel ?? this.videoSourceLabel;
        const syncMode = options.SyncMode ?? this.videoSyncMode;
        const stopPrevious = options.StopPrevious ?? true;
        this.videoSourceLabel = sourceLabel;
        this.videoSyncMode = syncMode;

        const prevTrack = this.activeVideoTrack;
        this.detachActiveVideoEndedListener();
        if (prevTrack && prevTrack !== track && stopPrevious) {
            prevTrack.stop();
        }

        await transceiver.sender.replaceTrack(track);
        this.activeVideoTrack = track;

        if (track) {
            const onEnded = () => {
                if (this.activeVideoTrack === track) {
                    void this.SetVideoTrack(null, { SourceLabel: sourceLabel, SyncMode: syncMode, StopPrevious: false });
                }
            };
            this.activeVideoEndedListener = onEnded;
            track.addEventListener('ended', onEnded);
            this.videoSharingActive = true;
            this.startActiveVideoSegment();
            this.syncVideoContext(true, sourceLabel, syncMode);
        } else {
            this.videoSharingActive = false;
            this.endActiveVideoSegment();
            this.syncVideoContext(false, sourceLabel, syncMode);
        }
        return true;
    }

    /** Convenience wrapper for {@link SetVideoTrack} that extracts the first video track from a stream. */
    public async ReplaceVideoStream(
        stream: MediaStream | null,
        options: OpenAILiveVideoOptions = {}
    ): Promise<boolean> {
        const track = stream?.getVideoTracks()[0] ?? null;
        return this.SetVideoTrack(track, options);
    }

    /** Stops sharing the current video track and notifies the model silently. */
    public async StopVideoSharing(options: OpenAILiveVideoOptions = {}): Promise<boolean> {
        return this.SetVideoTrack(null, options);
    }

    /**
     * Returns the current non-overlapping duration breakdown across active audio-only,
     * active audio+video (billed with `+$0.02/min` surcharge), and standby (`$0.02/min`).
     */
    public GetLiveDurationBreakdown(): OpenAILiveDurationBreakdown {
        const now = this.now();
        const standbyMs =
            this.accumulatedStandbyMs + (this.standbySegmentStartMs !== null ? Math.max(0, now - this.standbySegmentStartMs) : 0);
        const videoMs =
            this.accumulatedActiveVideoMs +
            (this.activeVideoSegmentStartMs !== null ? Math.max(0, now - this.activeVideoSegmentStartMs) : 0);
        const totalSeconds = Math.max(this.totalDurationSeconds, Math.round(((standbyMs + videoMs) / 1000) * 1000) / 1000);
        const standbySeconds = Math.min(totalSeconds, Math.round((standbyMs / 1000) * 1000) / 1000);
        const activeSeconds = Math.max(0, totalSeconds - standbySeconds);
        const activeVideoSeconds = Math.min(activeSeconds, Math.round((videoMs / 1000) * 1000) / 1000);
        const activeAudioOnlySeconds = Math.max(0, Math.round((activeSeconds - activeVideoSeconds) * 1000) / 1000);
        return {
            TotalSeconds: Math.round(totalSeconds * 1000) / 1000,
            ActiveAudioOnlySeconds: activeAudioOnlySeconds,
            ActiveVideoSeconds: activeVideoSeconds,
            StandbySeconds: standbySeconds,
        };
    }

    /**
     * Tears down the connection, data channel, audio tracks, and audio sink.
     */
    public async Disconnect(): Promise<void> {
        this.DisposeReconnectTimers();
        this.events.Flush();
        this.finishPlayback();
        this.instantConnectAttemptId += 1;

        this.closeAudioMeters();
        this.detachActiveVideoEndedListener();
        this.activeVideoTrack?.stop();
        this.activeVideoTrack = null;
        this.pendingVideoTrack?.stop();
        this.pendingVideoTrack = null;
        this.endActiveVideoSegment();
        this.endStandbySegment();
        this.videoTransceiver = null;
        this.audioTransceiver = null;
        this.videoNegotiated = false;
        this.videoSharingActive = false;
        this.pendingStandbyVideoSync = false;
        this.isStandby = false;
        this.preparedAnswerSdp = null;
        this.instantConnectTicketId = undefined;
        this.instantConnectExpiresAt = undefined;
        this.sessionId = undefined;

        this.micStream?.getTracks().forEach((t) => t.stop());
        this.micStream = null;
        this.micSenders = [];

        this.teardownPeerResources();

        this.clearRemoteMediaStream();
        this.sessionConfig = null;
        this.activeConfig = null;
        this.responseActive = false;
        this.audioPlaying = false;
        this.pendingNarration = false;
        this.stopPlaybackDrainMonitoring();
        this.events.Reset();
        this.clientDelegationCallIds.clear();
        this.toolBatchBarrier.Clear();
        this.outboundQueue = [];

        if (this.currentState !== 'error') {
            this.setState('closed');
        }
    }

    protected override async Reconnect(context: RealtimeClientReconnectContext): Promise<void> {
        if (!this.activeConfig || !this.micStream) {
            throw new Error('OpenAILiveClient: cannot reconnect before Connect');
        }
        if (context.Abandoned) {
            throw new Error('OpenAILiveClient: reconnect attempt abandoned');
        }
        const refreshedConfig: ClientRealtimeSessionConfig = {
            ...this.activeConfig,
            EphemeralToken: context.Credential.EphemeralToken || this.activeConfig.EphemeralToken,
            ExpiresAt: context.Credential.ExpiresAt || this.activeConfig.ExpiresAt,
            ...(context.Credential.RelayUrl !== undefined ? { RelayUrl: context.Credential.RelayUrl } : {}),
            ...(context.Credential.SessionConfig !== undefined ? { SessionConfig: context.Credential.SessionConfig } : {}),
        };
        this.activeConfig = refreshedConfig;
        this.sessionConfig = refreshedConfig.SessionConfig;

        const prevPc = this.peerConnection;
        const prevDc = this.dataChannel;

        const nextPc = this.createPeerConnection();
        const nextSenders = this.micStream.getAudioTracks().map((track) => nextPc.addTrack(track, this.micStream!));
        const nextVideoTransceiver =
            this.videoNegotiated || this.shouldNegotiateVideo(refreshedConfig)
                ? this.configureVideoTransceiver(nextPc)
                : null;
        if (nextVideoTransceiver && this.activeVideoTrack) {
            await nextVideoTransceiver.sender.replaceTrack(this.activeVideoTrack);
        }
        if (!this.IsListenOnly && !this.remoteAudioEl) {
            this.remoteAudioEl = this.createAudioSink();
        }
        let pendingRemoteStream: MediaStream | null = null;
        nextPc.ontrack = (e: RTCTrackEvent) => {
            if (this.IsListenOnly || context.Abandoned || !e.streams[0]) {
                return;
            }
            if (this.peerConnection === nextPc && this.remoteAudioEl) {
                this.remoteAudioEl.srcObject = e.streams[0];
                this.publishRemoteMediaStream(e.streams[0]);
                this.attachOutputAudioMeter(RealtimeAudioMeter.ForStream(e.streams[0]));
            } else {
                pendingRemoteStream = e.streams[0];
            }
        };

        const nextDc = nextPc.createDataChannel('oai-events');
        let openDc: (() => void) | null = null;
        let failDc: ((error: Error) => void) | null = null;
        const dcOpened = new Promise<void>((resolve, reject) => {
            openDc = resolve;
            failDc = reject;
        });
        dcOpened.catch(() => undefined);

        const onAbort = () => {
            failDc?.(new Error('OpenAILiveClient: reconnect attempt aborted'));
            try { nextDc.close(); } catch { /* ignore */ }
            try { nextPc.close(); } catch { /* ignore */ }
        };
        if (context.Signal.aborted) {
            onAbort();
            throw new Error('OpenAILiveClient: reconnect attempt aborted');
        }
        context.Signal.addEventListener('abort', onAbort, { once: true });

        nextDc.onopen = () => {
            openDc?.();
            if (this.dataChannel === nextDc) {
                this.flushOutboundQueue();
            }
        };
        nextDc.onmessage = (e: MessageEvent) => {
            if (this.dataChannel === nextDc) {
                this.events.Receive(String(e.data));
            }
        };
        nextDc.onerror = (e: Event) => {
            failDc?.(new Error(`OpenAI Live data channel error: ${String(e)}`));
            this.handleChannelError(nextDc, e);
        };
        nextDc.onclose = () => {
            failDc?.(new Error('OpenAI Live data channel closed during reconnect'));
            this.handleChannelClose(nextDc);
        };

        try {
            const offer = await nextPc.createOffer();
            await nextPc.setLocalDescription(offer);
            await this.waitForIceGatheringComplete(nextPc);
            if (context.Abandoned) {
                throw new Error('OpenAILiveClient: reconnect attempt abandoned before SDP exchange');
            }
            const answerSdp = await this.postSdpOffer(offer.sdp ?? '', refreshedConfig);
            await nextPc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
            if (nextDc.readyState !== 'open') {
                await dcOpened;
            }
            if (context.Abandoned) {
                throw new Error('OpenAILiveClient: reconnect attempt abandoned after open');
            }
        } catch (err) {
            nextDc.onopen = null;
            nextDc.onmessage = null;
            nextDc.onerror = null;
            nextDc.onclose = null;
            nextPc.ontrack = null;
            try { nextDc.close(); } catch { /* ignore */ }
            try { nextPc.close(); } catch { /* ignore */ }
            throw err;
        } finally {
            context.Signal.removeEventListener('abort', onAbort);
        }

        if (prevDc) {
            prevDc.onopen = null;
            prevDc.onmessage = null;
            prevDc.onerror = null;
            prevDc.onclose = null;
        }
        if (prevPc) {
            prevPc.ontrack = null;
        }

        this.peerConnection = nextPc;
        this.dataChannel = nextDc;
        this.micSenders = nextSenders;
        this.videoTransceiver = nextVideoTransceiver;
        this.videoNegotiated = nextVideoTransceiver !== null;
        if (pendingRemoteStream && this.remoteAudioEl) {
            this.remoteAudioEl.srcObject = pendingRemoteStream;
            this.publishRemoteMediaStream(pendingRemoteStream);
            this.attachOutputAudioMeter(RealtimeAudioMeter.ForStream(pendingRemoteStream));
            pendingRemoteStream = null;
        }
        this.responseActive = false;
        this.audioPlaying = false;

        try { prevDc?.close(); } catch { /* already closed */ }
        try { prevPc?.close(); } catch { /* already closed */ }

        if (context.ConversationSeed && context.ConversationSeed.Entries.length > 0) {
            const note = RenderRealtimeMemorySeedAsContextNote(context.ConversationSeed);
            if (note) {
                this.sendDataChannelFrame({
                    type: 'session.thinking.append',
                    content: note,
                    delegation_id: null,
                });
            }
        }
        this.flushOutboundQueue();
        this.reportListeningAfterMove();
    }

    /**
     * Injects user text into the live session and requests a model response.
     * SendText implies barge-in and must NOT synthesize a user transcript (obligation #4).
     */
    public SendText(text: string): void {
        this.CancelActiveResponse();
        this.sendDataChannelFrame({
            type: 'session.commentary.append',
            content: text,
            delegation_id: null,
        });
        // The typed text is NOT dropped when a tool batch is in flight: the commentary is appended
        // to the session above, and when the tool batch barrier drains, the batch's own response.create
        // triggers generation which incorporates the appended commentary into the model turn.
        // Gating here prevents sending response.create while tools are still pending execution, which
        // would cause OpenAI Realtime to reject with 'function_call_outputs_required'.
        if (this.toolBatchBarrier.IsEmpty) {
            this.sendDataChannelFrame({
                type: 'response.create',
            });
        }
    }

    /**
     * Cancels an active model response and flushes local playback.
     */
    public CancelActiveResponse(): void {
        this.stopPlaybackDrainMonitoring();
        this.events.CancelAssistant();
        // Keep the open batch's tool IDs.
        // GPT-Live has no wire response.cancel event, so the server may continue
        // delivering output_item.done / function_call_arguments.done for this turn.
        // toolBatchBarrier also deliberately survives a cancel so pending tool outputs
        // can be submitted without triggering 'function_call_outputs_required'.
        if (this.responseActive || this.audioPlaying) {
            // Mechanics rule: GPT-Live has no wire response.cancel event on WebRTC;
            // cancellation is local playback drain and state flush only.
            this.responseActive = false;
            this.audioPlaying = false;
            this.pendingNarration = false;
            if (this.currentState === 'speaking') {
                this.setState('listening');
            }
        }
    }

    /**
     * Injects background context without triggering model speech.
     * Uses `session.thinking.append` with `content` parameter and `delegation_id: null`.
     */
    public SendContextNote(text: string, options?: RealtimeContextNoteOptions): void {
        this.ConversationMemory.Record({ Kind: 'note', Text: text, ...options });
        this.sendDataChannelFrame({
            type: 'session.thinking.append',
            content: text,
            delegation_id: null,
        });
    }

    /**
     * Requests a brief interim narration utterance during delegated background work.
     */
    public RequestSpokenUpdate(instructions: string): void {
        this.requestInstructedResponse(instructions, 'narration');
    }

    /** A spoken TURN: the same commentary trigger as the update, with the reply kept `normal` (MJ#4591). */
    public RequestSpokenTurn(instructions: string): void {
        this.requestInstructedResponse(instructions, 'normal');
    }

    /**
     * The one trigger behind both spoken requests, so the two cannot drift: the instructions ride a
     * commentary frame and a `response.create` follows unless a tool batch holds it. Skipped while a
     * response is in flight (the collision rule); `kind` decides only how the reply is tagged.
     */
    private requestInstructedResponse(instructions: string, kind: 'normal' | 'narration'): void {
        if (this.responseActive || this.audioPlaying) {
            return;
        }
        this.pendingNarration = kind === 'narration';
        this.sendDataChannelFrame({
            type: 'session.commentary.append',
            content: instructions,
            delegation_id: null,
        });
        if (this.toolBatchBarrier.IsEmpty) {
            this.sendDataChannelFrame({
                type: 'response.create',
            });
        }
    }

    /**
     * Delivers a completed tool execution result back to the model.
     * OpenAI Live remote reasoning plane requires response.item.create followed by response.create.
     * Client delegation plane uses session.commentary.append with the delegation_id.
     */
    protected override doSendToolResult(callID: string, outputJson: string): boolean | void {
        const name = this.resolveToolName(callID);
        if (this.clientDelegationCallIds.has(callID)) {
            this.clientDelegationCallIds.delete(callID);
            this.sendDataChannelFrame({
                type: 'session.commentary.append',
                content: outputJson,
                delegation_id: callID,
            });
            return;
        }

        if (this.callsFromBeforeReseed.delete(callID)) {
            this.sendDataChannelFrame({
                type: 'session.commentary.append',
                content: RenderLateToolResultNote(name, outputJson),
                delegation_id: null,
            });
            if (this.toolBatchBarrier.RecordResult(callID)) {
                this.events.EndToolBatch();
                this.sendDataChannelFrame({ type: 'response.create' });
            }
            return;
        }

        this.sendDataChannelFrame({
            type: 'response.item.create',
            item: {
                type: 'function_call_output',
                call_id: callID,
                output: outputJson,
            },
        });

        const isBatchComplete = this.toolBatchBarrier.RecordResult(callID);
        if (isBatchComplete) {
            this.events.EndToolBatch();
            this.sendDataChannelFrame({
                type: 'response.create',
            });
        }
    }

    /**
     * Mutes or unmutes the microphone capture tracks.
     */
    public SetMuted(muted: boolean): void {
        for (const track of this.micStream?.getAudioTracks() ?? []) {
            track.enabled = !muted;
        }
    }

    /**
     * Moves the mic senders and the input meter to the stream's current tracks (obligation #10).
     * `replaceTrack` needs no renegotiation, so the call carries on.
     */
    public async ReplaceMicrophone(micStream: MediaStream): Promise<void> {
        if (this.micSenders.length === 0) {
            return;
        }
        const tracks = micStream.getAudioTracks();
        if (tracks.length === 0) {
            throw new Error('The microphone stream has no audio track.');
        }
        await Promise.all(this.micSenders.map((sender, index) => sender.replaceTrack(tracks[index] ?? null)));
        this.micStream = micStream;
        this.attachInputAudioMeter(RealtimeAudioMeter.ForMicStream(micStream));
    }

    // ── Overridable Factory / Network Seams (Tests inject fakes) ───────────────

    /** Creates the peer connection. Production returns a real `RTCPeerConnection`. */
    protected createPeerConnection(): IRealtimeLivePeerConnection {
        return new RTCPeerConnection();
    }

    /** Creates a hidden `<audio>` element to sink the model's audio output. */
    protected createAudioSink(): IRealtimeAudioSink {
        const el = document.createElement('audio');
        el.autoplay = true;
        el.style.display = 'none';
        document.body.appendChild(el);
        return el;
    }

    /**
     * Exchanges local SDP offer for remote answer SDP.
     * Posts to application server broker or direct endpoint.
     */
    protected async postSdpOffer(offerSdp: string, config: ClientRealtimeSessionConfig): Promise<string> {
        const endpoint =
            config.EphemeralToken &&
            (config.EphemeralToken.startsWith('http://') ||
                config.EphemeralToken.startsWith('https://') ||
                config.EphemeralToken.startsWith('/'))
                ? config.EphemeralToken
                : 'https://api.openai.com/v1/live/sessions';

        const isBroker = endpoint !== 'https://api.openai.com/v1/live/sessions';
        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
        };

        if (!isBroker && config.EphemeralToken) {
            headers['Authorization'] = `Bearer ${config.EphemeralToken}`;
        }

        const body = isBroker
            ? JSON.stringify({ sdp: offerSdp, session: config.SessionConfig })
            : JSON.stringify({
                  session: config.SessionConfig ?? { model: config.Model || 'gpt-live-1' },
                  transport: {
                      type: 'webrtc',
                      sdp: offerSdp,
                  },
              });

        const response = await fetch(endpoint, {
            method: 'POST',
            headers,
            body,
        });

        if (!response.ok) {
            const detail = await response.text().catch(() => '');
            throw new Error(`OpenAI Live WebRTC handshake failed (${response.status}): ${detail}`);
        }

        const contentType = response.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
            const data = (await response.json()) as {
                transport?: { sdp?: string };
                answerSdp?: string;
                sdp?: string;
            };
            if (data.transport?.sdp) return data.transport.sdp;
            if (data.answerSdp) return data.answerSdp;
            if (data.sdp) return data.sdp;
            throw new Error('Invalid JSON response from WebRTC SDP broker: missing sdp');
        }

        return response.text();
    }

    /**
     * Exchanges an Instant Connect offer SDP via `POST /v1/live/connections` (direct) or MJAPI's
     * SDP broker (`{ sdp, instantConnect: true, session, appMetadata }`).
     */
    protected async postInstantConnectOffer(
        offerSdp: string,
        config: ClientRealtimeSessionConfig,
        appMetadata?: Record<string, unknown>
    ): Promise<{ AnswerSdp: string; TicketId?: string; ExpiresAt?: number }> {
        const isBroker = this.isBrokerEndpoint(config.EphemeralToken);
        const endpoint = isBroker ? config.EphemeralToken! : 'https://api.openai.com/v1/live/connections';
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (!isBroker && config.EphemeralToken) {
            headers['Authorization'] = `Bearer ${config.EphemeralToken}`;
        }
        const body = isBroker
            ? JSON.stringify({
                  sdp: offerSdp,
                  instantConnect: true,
                  session: config.SessionConfig,
                  ...(appMetadata !== undefined ? { appMetadata } : {}),
              })
            : JSON.stringify({
                  transport: { type: 'webrtc', sdp: offerSdp },
                  session: config.SessionConfig ?? { model: config.Model || 'gpt-live-1.2' },
                  ...(appMetadata !== undefined ? { app: appMetadata } : {}),
              });

        const response = await fetch(endpoint, { method: 'POST', headers, body });
        if (!response.ok) {
            const detail = await response.text().catch(() => '');
            throw new Error(`OpenAI Live Instant Connect failed (${response.status}): ${detail}`);
        }
        const data = (await response.json()) as {
            id?: string;
            expires_at?: number;
            transport?: { sdp?: string };
            answerSdp?: string;
            sdp?: string;
        };
        const answerSdp = data.transport?.sdp ?? data.answerSdp ?? data.sdp;
        if (!answerSdp) {
            throw new Error('Invalid JSON response from Instant Connect endpoint: missing sdp');
        }
        return { AnswerSdp: answerSdp, TicketId: data.id, ExpiresAt: data.expires_at };
    }

    /**
     * Refreshes an Instant Connect ticket via `POST /v1/live/connections/{id}` (direct) or MJAPI's
     * SDP broker (`{ sdp, refreshTicketId, session, appMetadata }`).
     */
    protected async postInstantConnectRefresh(
        ticketId: string,
        offerSdp: string,
        config: ClientRealtimeSessionConfig,
        appMetadata?: Record<string, unknown>
    ): Promise<OpenAILiveTicketRefreshOutcome> {
        const isBroker = this.isBrokerEndpoint(config.EphemeralToken);
        const endpoint = isBroker
            ? config.EphemeralToken!
            : `https://api.openai.com/v1/live/connections/${encodeURIComponent(ticketId)}`;
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (!isBroker && config.EphemeralToken) {
            headers['Authorization'] = `Bearer ${config.EphemeralToken}`;
        }
        const body = isBroker
            ? JSON.stringify({
                  sdp: offerSdp,
                  refreshTicketId: ticketId,
                  session: config.SessionConfig,
                  ...(appMetadata !== undefined ? { appMetadata } : {}),
              })
            : JSON.stringify({
                  transport: { type: 'webrtc', sdp: offerSdp },
                  session: config.SessionConfig ?? { model: config.Model || 'gpt-live-1.2' },
                  ...(appMetadata !== undefined ? { app: appMetadata } : {}),
              });

        const response = await fetch(endpoint, { method: 'POST', headers, body });
        if (!response.ok) {
            const detail = await response.text().catch(() => '');
            throw new Error(`OpenAI Live Instant Connect refresh failed (${response.status}): ${detail}`);
        }
        const data = (await response.json()) as {
            id?: string;
            expires_at?: number;
            transport?: { sdp?: string };
        };
        if (response.status === 201 && data.transport?.sdp) {
            return {
                Status: 'replaced',
                TicketId: data.id,
                ExpiresAt: data.expires_at,
                AnswerSdp: data.transport.sdp,
            };
        }
        return {
            Status: 'kept',
            TicketId: data.id ?? ticketId,
            ExpiresAt: data.expires_at,
        };
    }

    // ── Internals ──────────────────────────────────────────────────────────────

    private isBrokerEndpoint(token: string | undefined): boolean {
        return !!(
            token &&
            (token.startsWith('http://') || token.startsWith('https://') || token.startsWith('/')) &&
            !token.startsWith('https://api.openai.com/')
        );
    }

    private shouldNegotiateVideo(config: ClientRealtimeSessionConfig, cameraStream?: MediaStream): boolean {
        if (cameraStream && cameraStream.getVideoTracks().length > 0) {
            return true;
        }
        const model =
            config.Model || (typeof config.SessionConfig?.['model'] === 'string' ? config.SessionConfig['model'] : '');
        return model.toLowerCase().startsWith('gpt-live-1.2');
    }

    private attachVideoTransceiverIfSupported(
        pc: IRealtimeLivePeerConnection,
        config: ClientRealtimeSessionConfig,
        cameraStream?: MediaStream
    ): void {
        if (!this.shouldNegotiateVideo(config, cameraStream)) {
            this.videoTransceiver = null;
            this.videoNegotiated = false;
            return;
        }
        this.configureVideoTransceiver(pc);
        const initialTrack = cameraStream?.getVideoTracks()[0] ?? null;
        if (initialTrack) {
            this.pendingVideoTrack = initialTrack;
        }
    }

    private configureVideoTransceiver(pc: IRealtimeLivePeerConnection): IRealtimeRtpTransceiver | null {
        if (typeof pc.addTransceiver !== 'function') {
            this.videoTransceiver = null;
            this.videoNegotiated = false;
            return null;
        }
        const transceiver = pc.addTransceiver('video', { direction: 'sendonly' });
        this.applyH264Preference(transceiver);
        this.videoTransceiver = transceiver;
        this.videoNegotiated = true;
        return transceiver;
    }

    private attachAudioTransceiverForInstantConnect(pc: IRealtimeLivePeerConnection): void {
        if (typeof pc.addTransceiver === 'function') {
            this.audioTransceiver = pc.addTransceiver('audio');
        } else {
            this.audioTransceiver = null;
        }
    }

    private applyH264Preference(transceiver: IRealtimeRtpTransceiver): void {
        if (typeof transceiver.setCodecPreferences !== 'function') {
            return;
        }
        if (typeof RTCRtpSender === 'undefined' || typeof RTCRtpSender.getCapabilities !== 'function') {
            return;
        }
        const capabilities = RTCRtpSender.getCapabilities('video');
        if (!capabilities?.codecs?.length) {
            return;
        }
        transceiver.setCodecPreferences(PreferH264VideoCodecs(capabilities.codecs));
    }

    private detachActiveVideoEndedListener(): void {
        if (this.activeVideoTrack && this.activeVideoEndedListener) {
            this.activeVideoTrack.removeEventListener('ended', this.activeVideoEndedListener);
        }
        this.activeVideoEndedListener = null;
    }

    private syncVideoContext(sharing: boolean, sourceLabel: string, syncMode: OpenAILiveVideoSyncMode): void {
        if (this.isStandby) {
            this.pendingStandbyVideoSync = true;
            return;
        }
        const thinkingContent = sharing
            ? `The caller is sharing the ${sourceLabel}.`
            : `The caller stopped sharing the ${sourceLabel}. The last view may be out of date.`;
        const instructionContent = sharing
            ? `Sharing has resumed (${sourceLabel}). Use new frames to describe the current view. Don't announce this change.`
            : `The ${sourceLabel} is off. Treat earlier images as history. If asked what's visible now, say you have no live view. Don't announce this change.`;

        if (syncMode === 'thinking' || syncMode === 'both') {
            this.sendDataChannelFrame({
                type: 'session.thinking.append',
                event_id: this.nextEventId(),
                delegation_id: null,
                content: thinkingContent,
            });
        }
        if (syncMode === 'instructions' || syncMode === 'both') {
            this.sendDataChannelFrame({
                type: 'session.instructions.append',
                event_id: this.nextEventId(),
                delegation_id: null,
                content: instructionContent,
            });
        }
    }

    private nextEventId(): string {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            return crypto.randomUUID();
        }
        return `evt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    }

    private enterStandby(): void {
        if (this.isStandby) {
            return;
        }
        this.isStandby = true;
        this.endActiveVideoSegment();
        this.standbySegmentStartMs = this.now();
    }

    private exitStandby(): void {
        if (!this.isStandby) {
            return;
        }
        this.isStandby = false;
        this.endStandbySegment();
        if (this.videoSharingActive) {
            this.startActiveVideoSegment();
        }
        if (this.pendingStandbyVideoSync) {
            this.pendingStandbyVideoSync = false;
            this.syncVideoContext(this.videoSharingActive, this.videoSourceLabel, this.videoSyncMode);
        }
    }

    private startActiveVideoSegment(): void {
        if (this.isStandby || this.activeVideoSegmentStartMs !== null) {
            return;
        }
        this.activeVideoSegmentStartMs = this.now();
    }

    private endActiveVideoSegment(): void {
        if (this.activeVideoSegmentStartMs === null) {
            return;
        }
        this.accumulatedActiveVideoMs += Math.max(0, this.now() - this.activeVideoSegmentStartMs);
        this.activeVideoSegmentStartMs = null;
    }

    private endStandbySegment(): void {
        if (this.standbySegmentStartMs === null) {
            return;
        }
        this.accumulatedStandbyMs += Math.max(0, this.now() - this.standbySegmentStartMs);
        this.standbySegmentStartMs = null;
    }

    private resetDurationTracking(): void {
        this.accumulatedActiveVideoMs = 0;
        this.activeVideoSegmentStartMs = null;
        this.accumulatedStandbyMs = 0;
        this.standbySegmentStartMs = null;
        this.pendingStandbyVideoSync = false;
        this.isStandby = false;
    }

    private teardownPeerResources(): void {
        if (this.dataChannel) {
            try {
                this.dataChannel.close();
            } catch {
                /* already closed */
            }
            this.dataChannel = null;
        }
        if (this.peerConnection) {
            try {
                this.peerConnection.close();
            } catch {
                /* already closed */
            }
            this.peerConnection = null;
        }
        if (this.remoteAudioEl) {
            this.remoteAudioEl.srcObject = null;
            this.remoteAudioEl.remove();
            this.remoteAudioEl = null;
        }
    }

    private now(): number {
        return Date.now();
    }

    private setState(state: RealtimeClientState): void {
        if (this.currentState !== state) {
            this.currentState = state;
            this.emitStateChange(state);
        }
    }

    /**
     * Reports the call live on the new connection. The host was told `'connecting'` when the move started, but this
     * driver's own state was left as it was (an `error` frame during the move must not read the call as inactive), so
     * {@link setState} would skip `'listening'` when the move started from it.
     */
    private reportListeningAfterMove(): void {
        this.currentState = 'listening';
        this.emitStateChange('listening');
    }

    private attachMicrophone(pc: IRealtimePeerConnection, micStream: MediaStream): void {
        this.micSenders = micStream.getAudioTracks().map((track) => pc.addTrack(track, micStream));
    }

    private attachRemoteAudio(pc: IRealtimePeerConnection): void {
        if (this.IsListenOnly) {
            this.remoteAudioEl = null;
            return;
        }
        this.remoteAudioEl = this.createAudioSink();
        pc.ontrack = (e: RTCTrackEvent) => {
            if (this.remoteAudioEl && e.streams[0]) {
                this.remoteAudioEl.srcObject = e.streams[0];
                this.publishRemoteMediaStream(e.streams[0]);
                // Capability obligation #9: agent-side audio meter
                this.attachOutputAudioMeter(RealtimeAudioMeter.ForStream(e.streams[0]));
            }
        };
    }

    private async waitForIceGatheringComplete(pc: IRealtimeLivePeerConnection): Promise<void> {
        if (!pc.iceGatheringState || pc.iceGatheringState === 'complete') {
            return;
        }

        await new Promise<void>((resolve) => {
            const onIce = () => {
                if (pc.iceGatheringState === 'complete') {
                    pc.removeEventListener?.('icegatheringstatechange', onIce);
                    resolve();
                }
            };
            pc.addEventListener?.('icegatheringstatechange', onIce);
            if (pc.iceGatheringState === 'complete') {
                resolve();
            }
        });
    }

    protected adoptDataChannel(channel: IRealtimeDataChannel): void {
        this.dataChannel = channel;
        channel.onopen = () => {
            // Mechanics rule 4: never send session.start on the data channel
            this.setState('listening');
            this.flushOutboundQueue();
        };

        channel.onmessage = (e: MessageEvent) => {
            this.events.Receive(String(e.data));
        };

        channel.onerror = (e: Event) => this.handleChannelError(channel, e);
        channel.onclose = () => this.handleChannelClose(channel);
    }

    /**
     * A data-channel error, shared by the first connection's channel and each reconnect's. Ignored for a channel that
     * is no longer current, and while a move is in flight: the move owns the outcome then (it either swaps to the new
     * channel or fails through the base reconnect path), so the old channel dying must not end the call. Otherwise
     * it is fatal.
     */
    private handleChannelError(channel: IRealtimeDataChannel, e: Event): void {
        if (this.dataChannel !== channel || this.IsReconnecting) {
            return;
        }
        this.emitError({ Message: `OpenAI Live data channel error: ${String(e)}`, Fatal: true });
        this.setState('error');
    }

    /**
     * A data-channel close the consumer did not ask for. Disconnect and the swap drop the channel before closing it,
     * so the identity check filters both; a close during a move is the move's to handle (see
     * {@link handleChannelError}). Otherwise the session ends as `'closed'`.
     */
    private handleChannelClose(channel: IRealtimeDataChannel): void {
        if (this.dataChannel !== channel || this.IsReconnecting || this.currentState === 'error') {
            return;
        }
        this.setState('closed');
    }

    private receiveTranscript(transcript: RealtimeTranscript): void {
        const assistant = transcript.Role === 'assistant';
        if (assistant && !transcript.IsFinal) {
            this.responseActive = true;
            if (!this.IsListenOnly) {
                this.audioPlaying = true;
                if (this.currentState !== 'speaking') this.setState('speaking');
            }
        }
        this.emitTranscript({
            Role: assistant ? 'Assistant' : 'User',
            Text: transcript.Text,
            IsFinal: transcript.IsFinal,
            Kind: assistant && this.pendingNarration ? 'narration' : 'normal',
        });
        if (!assistant) return;
        if (transcript.IsFinal) {
            this.finishPlayback();
        } else {
            this.lastOutputTranscriptTime = Date.now();
            this.drainSilenceStartTime = null;
            this.startPlaybackDrainMonitoring();
            this.scheduleAssistantSafetyBackstop();
        }
    }

    private finalizeAssistantTranscript(): void {
        this.events.FinishAssistant();
        this.finishPlayback();
    }

    private finishPlayback(): void {
        this.stopPlaybackDrainMonitoring();
        this.pendingNarration = false;
        this.responseActive = false;
        this.audioPlaying = false;
        if (this.currentState === 'speaking') this.setState('listening');
    }

    private startPlaybackDrainMonitoring(): void {
        if (this.playbackDrainInterval) {
            return;
        }
        this.playbackDrainInterval = setInterval(() => {
            this.checkPlaybackDrain();
        }, 50);
    }

    private stopPlaybackDrainMonitoring(): void {
        if (this.playbackDrainInterval) {
            clearInterval(this.playbackDrainInterval);
            this.playbackDrainInterval = null;
        }
        if (this.assistantSafetyBackstopTimer) {
            clearTimeout(this.assistantSafetyBackstopTimer);
            this.assistantSafetyBackstopTimer = null;
        }
        this.drainSilenceStartTime = null;
    }

    private scheduleAssistantSafetyBackstop(delayMs = OpenAILiveClient.ASSISTANT_SAFETY_BACKSTOP_MS): void {
        if (this.assistantSafetyBackstopTimer) {
            clearTimeout(this.assistantSafetyBackstopTimer);
        }
        this.assistantSafetyBackstopTimer = setTimeout(() => {
            this.assistantSafetyBackstopTimer = null;
            this.finalizeAssistantTranscript();
        }, delayMs);
    }

    private checkPlaybackDrain(): void {
        if (!this.events.HasAssistantText && !this.audioPlaying) {
            this.stopPlaybackDrainMonitoring();
            return;
        }

        const now = Date.now();
        if (now - this.lastOutputTranscriptTime < OpenAILiveClient.PLAYBACK_DRAIN_TRANSCRIPT_GAP_MS) {
            this.drainSilenceStartTime = null;
            return;
        }

        if (this.outputAudioMeter) {
            const level = this.outputAudioMeter.Level();
            if (level <= OpenAILiveClient.PLAYBACK_DRAIN_SILENCE_THRESHOLD) {
                if (this.drainSilenceStartTime === null) {
                    this.drainSilenceStartTime = now;
                } else if (now - this.drainSilenceStartTime >= OpenAILiveClient.PLAYBACK_DRAIN_SILENCE_MS) {
                    this.finalizeAssistantTranscript();
                }
            } else {
                this.drainSilenceStartTime = null;
            }
        }
    }

    private handleToolCallItem(callId: string, name: string, argsJson: string): void {
        this.finishPlayback();
        this.toolBatchBarrier.TrackPendingCall(callId, () => {
            this.events.EndToolBatch();
            this.sendDataChannelFrame({
                type: 'response.create',
            });
        });
        this.emitToolCall({ CallID: callId, ToolName: name, ArgumentsJson: argsJson });
    }

    private receiveUsage({ Source, DurationSeconds, ...usage }: OpenAILiveUsage): void {
        if (DurationSeconds !== undefined) {
            this.totalDurationSeconds = Math.max(OpenAILiveClient.PREBILL_DURATION_SECONDS, DurationSeconds);
        }
        const breakdown = this.GetLiveDurationBreakdown();
        this.emitUsage({
            ...usage,
            DurationSeconds: this.totalDurationSeconds,
            ...(breakdown.ActiveVideoSeconds > 0 ? { ActiveVideoSeconds: breakdown.ActiveVideoSeconds } : {}),
            ...(breakdown.StandbySeconds > 0 ? { StandbySeconds: breakdown.StandbySeconds } : {}),
        });
    }

    private isResponsesDelegation(): boolean {
        const delegation = this.sessionConfig?.['delegation'];
        if (delegation && typeof delegation === 'object' && !Array.isArray(delegation)) {
            return (delegation as Record<string, unknown>)['type'] === 'responses';
        }
        return false;
    }

    private receiveProviderError(message: string, code?: string): void {
        const fatal = !this.isActive() || code === 'session_expired' || code === 'unauthorized';
        if (this.responseActive || this.audioPlaying) {
            this.emitInterruption();
            this.CancelActiveResponse();
        }
        this.emitError({ Message: message, Code: code, Fatal: fatal });
        if (fatal) this.setState('error');
    }

    private isActive(): boolean {
        return this.currentState === 'connected' || this.currentState === 'listening' || this.currentState === 'speaking';
    }

    private sendDataChannelFrame(payload: Record<string, unknown>): void {
        const frameType = typeof payload.type === 'string' ? payload.type : 'unknown';
        if (this.dataChannel && this.dataChannel.readyState === 'open') {
            try {
                this.dataChannel.send(JSON.stringify(payload));
            } catch (err) {
                console.warn('[OpenAILiveClient] Failed to send data channel frame:', err);
            }
        } else if (!this.dataChannel || this.dataChannel.readyState === 'connecting') {
            if (this.outboundQueue.length >= OpenAILiveClient.MAX_OUTBOUND_QUEUE_SIZE) {
                const dropped = this.outboundQueue.shift();
                const droppedType = typeof dropped?.type === 'string' ? dropped.type : 'unknown';
                console.warn(`[OpenAILiveClient] outboundQueue reached max capacity (${OpenAILiveClient.MAX_OUTBOUND_QUEUE_SIZE}), dropped oldest frame (${droppedType})`);
            }
            this.outboundQueue.push(payload);
        } else {
            console.warn(`[OpenAILiveClient] Dropping frame (${frameType}) because data channel is ${this.dataChannel.readyState}`);
        }
    }

    private flushOutboundQueue(): void {
        while (this.outboundQueue.length > 0 && this.dataChannel && this.dataChannel.readyState === 'open') {
            const frame = this.outboundQueue.shift();
            if (frame) {
                this.sendDataChannelFrame(frame);
            }
        }
    }
}

/**
 * Tree-shaking prevention function for OpenAILiveClient.
 */
export function LoadOpenAILiveClient(): void {
    // Intentional no-op — ensures ClassFactory registration executes
}
