import { RegisterClass } from '@memberjunction/global';
import {
    ClientRealtimeSessionConfig,
    JSONObject,
    JSONValue,
    RealtimeDiagLog,
    RealtimeIdleSignal,
    IsPcmAudioMimeType,
    ParseDurationToMs,
    RealtimeConnectionSetup,
    RealtimeToolBatchBarrier,
    RealtimeTrackDescriptor,
    ExtractToolSchedulingHint,
    REALTIME_RELAY_TIME_LIMIT_CLOSE_CODE,
    RenderLateToolResultNote,
    RenderRealtimeMemorySeed,
    RenderRealtimeMemorySeedAsContextNote,
    type RealtimeAvatarUnavailableReason,
    type RealtimeClientTransport,
    type RealtimeContextNoteOptions,
    type RealtimeReconnectFailureCode,
    type RealtimeReconnectReason,
} from '@memberjunction/ai';
import {
    GoogleGenAI,
    FunctionResponseScheduling,
    Modality,
    type Blob as GeminiBlob,
    type Content,
    type FunctionCall,
    type FunctionResponse,
    type LiveCallbacks,
    type LiveConnectConfig,
    type LiveServerContent,
    type LiveServerMessage,
    type ModalityTokenCount,
    type Part,
    type Transcription,
} from '@google/genai';
import {
    BaseRealtimeClient,
    REALTIME_CLIENT_TIME_LIMIT_ERROR_CODE,
    RealtimeClientState,
    REQUESTED_TRACKS_SESSION_KEY,
    type RealtimeClientReconnectContext,
    type RefreshedRealtimeClientCredential,
} from '../generic/baseRealtimeClient';
import { Base64ToArrayBuffer, BytesToBase64 } from '../audio/pcmUtils';
import { IRealtimePcmPlayback, RealtimePcmPlayback } from '../audio/pcmPlayback';
import { RealtimeAudioMeter } from '../audio/audioMeter';
import { CreatePcmMicCapture, IPcmMicCapture } from '../audio/micCapture';
import { MinVideoFrameSpacingMs } from '../media/videoPacing';
import { LoadGeminiDuplexClient } from './geminiDuplexClient';
import { ReadGeminiRequestedTracks, StartGeminiCamera } from './geminiVideoInput';
import { GEMINI_AVATAR_MP4_TYPE, VideoPlayout, type IAvatarVideoPlayout, type VideoPlayoutOptions } from '../media/videoPlayout';
import { GeminiAvatarOutput, type GeminiAvatarGrant } from './geminiAvatarOutput';
import type { RealtimeUsageModalityDetail } from '@memberjunction/ai';

// ── Audio constants (Gemini Live wire formats) ─────────────────────────────────

/** Gemini Live expects client audio as 16-bit signed PCM, 16 kHz, mono. */
const GEMINI_INPUT_SAMPLE_RATE = 16000;
/** MIME type stamped on every streamed mic chunk. */
const GEMINI_INPUT_AUDIO_MIME_TYPE = 'audio/pcm;rate=16000';
/** Gemini Live emits model audio as 16-bit signed PCM, 24 kHz, mono. */
const GEMINI_OUTPUT_SAMPLE_RATE = 24000;

/** How much microphone audio is held while the session moves to a new connection; older audio is dropped first. */
const HELD_MIC_AUDIO_SECONDS = 2;
/** {@link HELD_MIC_AUDIO_SECONDS} of 16 kHz, 16-bit mono PCM, as the base64 characters the chunks travel in. */
const MAX_HELD_MIC_AUDIO_BASE64_CHARS = Math.ceil((GEMINI_INPUT_SAMPLE_RATE * 2 * HELD_MIC_AUDIO_SECONDS * 4) / 3);
/**
 * How long, after the user's last audible mic chunk, words the connection has not answered yet hold a timed move. Google
 * sends nothing for an utterance (not even its transcription) until its answer starts, about a second after the user
 * stops; a move in that gap closes the only connection that heard the words. The hold ends early when a turn opens
 * (that turn then holds the move), and is a safety net for speech Google never answers (a cough, background noise).
 */
export const GEMINI_UNANSWERED_UTTERANCE_HOLD_MS = 5_000;

/** The detail field each Gemini `usageMetadata` modality's token count goes into; other modalities are not kept. */
const GEMINI_MODALITY_TOKEN_FIELDS: Partial<Record<string, 'TextTokens' | 'AudioTokens' | 'ImageTokens' | 'VideoTokens'>> = {
    TEXT: 'TextTokens',
    AUDIO: 'AudioTokens',
    IMAGE: 'ImageTokens',
    VIDEO: 'VideoTokens',
};

// ── Legacy video-capability fallback ───────────────────────────────────────────
//
// Video capability and its rate ceiling are per-model data, minted from the provider's profile
// table into the session config. A mint from a server that predates those fields sends neither,
// and this client must still negotiate video for the models that had it — so these two values
// reproduce the behaviour that shipped before the fields existed, and NOTHING ELSE should read
// them. They are reachable only against an older server; delete both once no supported server
// mints a session config without `supportsInboundVideo`.

/** Model-id prefix that identified a video-capable Live model before the profile carried the flag. */
const LEGACY_VIDEO_MODEL_PREFIX = 'gemini-3.8-live';
/** The frame-rate ceiling this client hardcoded before `MaxInboundVideoRate` was minted. */
const LEGACY_VIDEO_MODEL_RATE = 1;

// ── Structural transport seams (typed subsets — fakes in tests, SDK in prod) ──

/**
 * The minimal subset of `@google/genai`'s `Session` this client depends on. Declaring the seam
 * as an interface (rather than the concrete SDK `Session`) lets unit tests inject a fully
 * in-memory fake that captures outbound sends and drives the registered message callback with
 * Gemini-shaped frames — no websocket, no network. (Mirrors the server driver's
 * `GeminiLiveSession` seam.)
 */
export interface GeminiLiveClientSession {
    /**
     * Streams realtime user input to the model — mic audio frames, inbound video frames,
     * and mid-session text.
     */
    sendRealtimeInput(params: { audio?: GeminiBlob; text?: string; media?: GeminiBlob; video?: GeminiBlob }): void;
    /** Appends client content WITHOUT triggering generation (context notes, history seeding). */
    sendClientContent(params: { turns?: Content[]; turnComplete?: boolean }): void;
    /** Replies to a server tool call with one or more function responses. */
    sendToolResponse(params: { functionResponses: FunctionResponse[] }): void;
    /** Terminates the underlying connection. */
    close(): void;
}

/**
 * Arguments handed to {@link GeminiRealtimeClient.connectLiveSession}. Bundles the resolved
 * model + connect config (from the server-minted `SessionConfig`), the ephemeral token (or a relay
 * session's transport and relay URL), and the lifecycle callbacks so the seam owns the entire
 * `live.connect` call and tests can substitute it wholesale.
 */
export interface GeminiClientConnectArgs {
    /** The Gemini Live model id to open the session against. */
    Model: string;
    /** The server-built connect config (system instruction, tools, modalities, transcription). */
    Config: LiveConnectConfig;
    /** The server-minted ephemeral auth token (used as the API key on a `v1alpha` client). Empty on a relay session. */
    EphemeralToken: string;
    /** How the browser reaches the provider, as minted (`ClientRealtimeSessionConfig.Transport`); absent means direct. */
    Transport?: RealtimeClientTransport;
    /**
     * A relay session's relay URL, as minted (`ClientRealtimeSessionConfig.RelayUrl`). It carries the relay's ticket:
     * never log it or put it in an error message.
     */
    RelayUrl?: string;
    /** Invoked for every {@link LiveServerMessage} the server emits over the session. */
    OnMessage: (message: LiveServerMessage) => void;
    /** Invoked on a websocket-level error (fatal). */
    OnError: (event: ErrorEvent) => void;
    /** Invoked when the websocket closes. */
    OnClose: (event: CloseEvent) => void;
}

/** What a connection is opened against; a resume reuses it with the new handle in `Config`. */
type GeminiConnectTarget = Pick<GeminiClientConnectArgs, 'Model' | 'Config' | 'EphemeralToken' | 'Transport' | 'RelayUrl'>;

/** What {@link GeminiRealtimeClient} reads from the server-minted `SessionConfig`. */
interface GeminiParsedSessionConfig {
    model: string;
    liveConfig: LiveConnectConfig;
    idleSignal: RealtimeIdleSignal;
    supportsScheduling: boolean;
    supportsBlocking: boolean;
    toolsNonBlocking?: boolean;
    userOnlyHistory: boolean;
    supportsInboundVideo?: boolean;
    maxInboundVideoRate?: number;
    maxInboundVideoStreams?: number;
    contextWindowCompression?: boolean;
    uncompressedVideoConnectionMaxSeconds?: number;
    requestedTracks?: readonly RealtimeTrackDescriptor[];
    /** The avatar the server granted this session, or `null` when it granted none. */
    avatar: GeminiAvatarGrant | null;
}

/** A microphone chunk held while the session moves to a new connection. */
interface GeminiHeldMicChunk {
    /** The base64 PCM16 audio. */
    readonly Pcm: string;
    /** Whether the mic meter heard the user when the chunk was captured (as a live chunk is judged when sent). */
    readonly Speech: boolean;
}

/** A send deferred while a turn is in flight or the session moves to a new connection. */
interface GeminiQueuedSend {
    /** Sends it. */
    readonly Run: () => void;
    /** The call a tool-result send answers, so a blocking batch's results can be found in the queue. */
    readonly ToolCallID?: string;
}

/** A connection {@link GeminiRealtimeClient} opened, with the number that marks it as current. */
interface GeminiOpenedConnection {
    Session: GeminiLiveClientSession;
    ConnectionNumber: number;
    /** Google's confirmation of the connection's setup (`setupComplete`); the connection is put to use only after it. */
    Setup: RealtimeConnectionSetup;
    /** Resolves when the underlying session's `OnClose` callback fires. */
    Closed: Promise<void>;
}

/**
 * Handle returned by the mic-capture seam: the only operation the driver needs is teardown.
 * Production wraps an `AudioContext` + `AudioWorkletNode` pipeline; tests return a no-op fake.
 *
 * Back-compat alias for the shared {@link IPcmMicCapture} (the capture pipeline now lives in
 * `src/audio/micCapture.ts`, shared with the ElevenLabs driver).
 */
export type IGeminiMicCapture = IPcmMicCapture;

/**
 * The playback seam: schedules raw PCM16 chunks for gapless playout and reports whether audio
 * is AUDIBLY playing. Production is {@link GeminiPcmPlayback} (Web Audio, playhead-clock
 * scheduling); tests inject a fake with a controllable `IsPlaying`.
 *
 * Back-compat alias for the shared {@link IRealtimePcmPlayback} (the playout engine now lives
 * in `src/audio/pcmPlayback.ts`, shared with the ElevenLabs driver).
 */
export type IGeminiAudioPlayback = IRealtimePcmPlayback;

// ── Production playback engine ─────────────────────────────────────────────────

/**
 * Web Audio playout scheduler for Gemini's 24 kHz PCM16 model audio.
 *
 * A thin specialization of the shared {@link RealtimePcmPlayback} (playhead-clock scheduling,
 * gapless playout, honest `IsPlaying`) fixed at Gemini Live's 24 kHz output rate. Kept as a
 * named export for back-compat with existing consumers.
 */
export class GeminiPcmPlayback extends RealtimePcmPlayback {
    constructor() {
        super(GEMINI_OUTPUT_SAMPLE_RATE);
    }
}

// ── The driver ─────────────────────────────────────────────────────────────────

/**
 * Google Gemini implementation of {@link BaseRealtimeClient}: a **browser-direct** Gemini Live
 * websocket session authenticated with the server-minted ephemeral auth token (`v1alpha`
 * `auth_tokens` mechanism — the token is passed as the SDK `apiKey`).
 *
 * Registered with the ClassFactory under the key `'gemini'` — the `Provider` string the
 * server's `GeminiRealtime` driver stamps on its `ClientRealtimeSessionConfig` — so hosts
 * resolve it without referencing this class directly.
 *
 * Owns ALL Gemini wire concerns (the behavioral twin of {@link OpenAIRealtimeClient}, adapted
 * to Gemini's client-owned audio plane — there is no WebRTC here):
 * - **Audio in**: mic PCM16 @ 16 kHz captured via an inline-Blob `AudioWorklet`
 *   ({@link createMicCapture} seam) and streamed with `sendRealtimeInput`.
 * - **Audio out**: model PCM16 @ 24 kHz chunks scheduled through {@link GeminiPcmPlayback}
 *   ({@link createPlayback} seam); {@link IsAudioPlaying} is computed from the playout clock.
 * - **Avatar out**: when the minted config grants an avatar and the host shows it (the outbound
 *   video track is live), fragmented MP4 parts play through a {@link VideoPlayout}
 *   ({@link CreateVideoPlayout} seam) handed to the host at connect, whose audio routes into the
 *   PCM playback's graph; PCM follows the avatar's voice rule (see `GeminiAvatarOutput`). A host
 *   that shows no avatar gets an audio-only session.
 * - **Event translation** (Gemini → contract): `inputTranscription` → User deltas/finals,
 *   `outputTranscription` → Assistant deltas/finals (accumulated like the OpenAI driver),
 *   `toolCall.functionCalls` → {@link OnToolCall} (callID→name cached for
 *   {@link SendToolResult}), `interrupted` → playback flush + `'listening'`,
 *   `turnComplete` → busy cleared + queued sends flushed, `usageMetadata` → {@link OnUsage}
 *   (per-turn prompt/response token deltas with their modality split — see {@link handleUsageMetadata}).
 *   An avatar's generated video seconds go to {@link OnUsage} in updates of their own
 *   (`OutputTokenDetails.VideoSeconds`) at each turn boundary.
 * - **Busy mapping**: Gemini has no `response.created` frame, so `IsBusy` is set EAGERLY when
 *   this client triggers a response (text / narration / tool result) and on the first model
 *   output of a turn (audio part or output-transcription delta); cleared on `turnComplete`,
 *   and on a `toolCall` frame (the model has yielded the floor pending the tool result — so a
 *   slow `turnComplete` can never deadlock the queued result). In an avatar session, video sets
 *   it only while the model's answer is under way: Vertex AI streams the avatar's video between
 *   answers too, and that idle video plays without marking the agent speaking or busy.
 * - **Collision safety**: ANY `sendClientContent` interrupts in-flight Gemini generation (per
 *   the Live API contract), so text / narration / context-note / tool-result sends issued
 *   while a turn is in flight are queued and flushed in order on `turnComplete` (the flush
 *   stops at the first send that starts a new response).
 * - **Moving to a new connection**: Google ends a connection after about 10 minutes, announcing
 *   it with `goAway`, and the session resumes on a new one with Google's handle
 *   ({@link RealtimeReconnectController}). A planned move waits until no turn is in progress
 *   ({@link IsTurnOpen}). A connection is put to use only once Google confirms its setup
 *   (`setupComplete`): input that reaches it earlier is dropped. During a move, sends queue and
 *   the latest 2 s of mic audio are held; both go out on the new connection once it is ready.
 * - **Open-turn commit**: context notes ride as `turnComplete: false` client content, which
 *   tells the Live API MORE INPUT IS COMING — the server holds ALL generation (including the
 *   normally-automatic continuation after a tool response) until a `turnComplete: true`
 *   commit. {@link SendToolResult} therefore follows `sendToolResponse` with an empty-turn
 *   commit whenever a note left the turn open, so the model speaks the result immediately
 *   (the behavioral equivalent of the OpenAI driver's explicit `response.create`).
 * - **Blocking tool-call batch** (`turnComplete` idle signal, blocking tooling): a BLOCKING Gemini
 *   answers only once it has EVERY result of a `toolCall` frame. The first result marks the client
 *   busy (the reply is next), so the batch's other results skip that wait and go out in order;
 *   context notes and narrations still wait for the reply. The open-turn commit goes out after
 *   the batch's last result. When the tool-batch barrier gives up, the batch expires: its queued
 *   results go out first, then the held commit (once, last). Once the last result is out, a no-output
 *   backstop ({@link BLOCKING_TOOL_REPLY_BACKSTOP_MS}) releases the turn if the model never answers.
 *   The backstop covers a single blocking call too (a batch of one). A commit still held when the
 *   session moves to a new connection goes out once the move completes and nothing is owed.
 *   Known limit: a user turn that takes the floor before the batch's first result keeps it, so the
 *   batch's results wait for that turn's reply, or for the tool-batch barrier (15 s) when a blocking
 *   Gemini does not answer text while calls are pending.
 * - **Triggering turns ride realtime text**: typed text ({@link SendText}) and narration
 *   triggers ({@link RequestSpokenUpdate}) are sent via `sendRealtimeInput({ text })` — the
 *   Live API's documented in-conversation text path. Native-audio Live models treat
 *   `sendClientContent` as initial-history seeding only: a mid-call `turnComplete: true`
 *   client turn appends to history WITHOUT starting generation (the model stays silent until
 *   the user's next spoken turn), while realtime text triggers an immediate response on every
 *   model generation. Context notes stay on `sendClientContent` (`turnComplete: false`) — the
 *   silent history-append is exactly the contract they want.
 * - **Narration tagging**: {@link RequestSpokenUpdate} has no per-response-instructions
 *   equivalent on Gemini, so it is emulated as a realtime-text user turn carrying the
 *   instructions; the response kind is stamped `'narration'` at send time (sends ARE
 *   the turn triggers on Gemini, unlike OpenAI where `response.created` confirms) and reset to
 *   `'normal'` when the turn completes.
 */
@RegisterClass(BaseRealtimeClient, 'gemini')
export class GeminiRealtimeClient extends BaseRealtimeClient {
    public static readonly ASSISTANT_SAFETY_BACKSTOP_MS = 15000;
    /**
     * Blocking tooling on the `turnComplete` idle signal: with no model output, `turnComplete`, new
     * tool call or new user turn this long after the last tool result of a batch went out, the turn
     * is released (see {@link handleIdleTerminal}) so later sends are not held until the connection moves.
     * A single blocking call is a batch of one, so it gets this backstop too (#6753 point 3).
     *
     * Basis for 10 s: a downstream eval on Gemini 3.8 Live (blocking) measured the time from the last
     * tool result to the model's next output at p50 1.17 s, p95 3.78 s and max 4.76 s over 85 waits,
     * none at or over 10 s. A reply that takes longer than this to start is released early: a queued
     * note or narration then goes out and interrupts it.
     */
    public static readonly BLOCKING_TOOL_REPLY_BACKSTOP_MS = 10000;
    public static readonly GEMINI_LIVE_CONNECTION_SECONDS = 600;
    public static readonly GEMINI_LIVE_UNCOMPRESSED_VIDEO_CONNECTION_SECONDS = 120;

    private uncompressedVideoConnectionSeconds: number | undefined =
        GeminiRealtimeClient.GEMINI_LIVE_UNCOMPRESSED_VIDEO_CONNECTION_SECONDS;
    private videoCapActive = false;
    private hasResumedOnce = false;
    private currentClosedPromise: Promise<void> | null = null;

    protected override get DefaultCallDurationSeconds(): number | undefined {
        return GeminiRealtimeClient.GEMINI_LIVE_CONNECTION_SECONDS;
    }

    /**
     * Applies the 120 s uncompressed-video connection cap only when inbound video is active,
     * at least one frame has been sent on the current connection/stream (`videoCapActive`), AND
     * `this.uncompressedVideoConnectionSeconds` is defined (`undefined` when sliding-window
     * compression is enabled in the session pact or connect config).
     */
    protected override get RuntimeCallDurationSeconds(): number | undefined {
        if (
            this.uncompressedVideoConnectionSeconds !== undefined &&
            this.IsTrackEstablished('video', 'inbound') &&
            this.videoCapActive
        ) {
            return this.uncompressedVideoConnectionSeconds;
        }
        return undefined;
    }

    /**
     * Google Gemini Developer API (`GeminiRealtimeClient`, key `'gemini'`) defaults to `false`
     * because `BidiGenerateContent` does not reliably honor `sessionResumption.handle` across
     * connections; `GeminiEnterpriseRealtimeClient` (Vertex AI Live) overrides this to `true`.
     */
    protected override get DefaultTrustsNativeResumption(): boolean {
        return false;
    }

    /** Gemini / Vertex AI Live emits a fresh resumable handle shortly after each `turnComplete`. */
    protected override get RequiresPostTurnResumptionHandle(): boolean {
        return true;
    }

    /**
     * Gemini ephemeral tokens open several connections (`SessionConfig.tokenUses`) until `ExpiresAt`, and relay
     * tickets allow multiple opens until `ExpiresAt`, so refreshes are driven by `ExpiresAt` and the spent uses
     * ({@link CredentialConnectionLimit}) rather than minting a new token on every reconnect attempt.
     */
    protected override get RequiresFreshTokenPerReconnect(): boolean {
        return false;
    }

    /**
     * The connections a minted ephemeral token opens (`tokenUses`, which the server sizes from the effective connection
     * length). Each resume is a new session to Gemini and spends one; one past the count is refused
     * "Token has been used too many times". A relay ticket, or a mint that predates the field, has no limit here.
     */
    protected override CredentialConnectionLimit(credential: RefreshedRealtimeClientCredential): number | undefined {
        if (credential.Kind === 'relay') {
            return undefined;
        }
        const uses = credential.SessionConfig?.['tokenUses'];
        return typeof uses === 'number' && Number.isInteger(uses) && uses > 0 ? uses : undefined;
    }

    /**
     * Google closes a connection opened on an ephemeral token when that token's `expireTime` passes ("1011 auth token has
     * expired"), even after the client holds a refreshed one: the token bounds the sessions it opened, not only their
     * setup. A relay connection runs on the server's key, and its ticket only gates opening the tunnel.
     */
    protected override ConnectionClosesAtCredentialExpiry(credential: RefreshedRealtimeClientCredential): boolean {
        return credential.Kind !== 'relay';
    }

    public override RemoveTrack(descriptor: Pick<RealtimeTrackDescriptor, 'Modality' | 'Direction' | 'SourceID'>): boolean {
        const removed = super.RemoveTrack(descriptor);
        if (removed && !this.IsTrackEstablished('video', 'inbound') && this.videoCapActive) {
            this.videoCapActive = false;
            if (this.connectionReady && !this.IsReconnecting) {
                this.ArmConnectionDurationTimer();
            }
        }
        return removed;
    }

    // ── Transport / audio resources ────────────────────────────────────────────
    private session: GeminiLiveClientSession | null = null;
    private micStream: MediaStream | null = null;
    private cameraStream: MediaStream | null = null;
    private micCapture: IGeminiMicCapture | null = null;
    private stopCamera: (() => void) | null = null;
    private playback: IGeminiAudioPlayback | null = null;
    /**
     * The avatar half of the session: created at connect when the server granted an avatar and the host shows it (the
     * outbound video track is live). `null` otherwise, and the session then plays model output as it always has.
     */
    private avatarOutput: GeminiAvatarOutput | null = null;
    private firstVideoSendTimestamp = 0;
    private lastVideoSendTimestamp = 0;
    protected videoFramesSent = 0;
    /**
     * Whether input can go out: the connection in use has confirmed its setup (`setupComplete`) and
     * no move to a new connection is in progress. Google drops input that reaches a connection
     * before its setup completes, and a connection being replaced resumes from a handle issued
     * before the move, so what it receives never reaches the new one. While `false`, sends wait in
     * {@link queuedSends} and microphone audio in {@link heldMicAudio}.
     */
    private connectionReady = false;
    /** Microphone audio captured during a move, sent on the new connection once it is ready. */
    private heldMicAudio: GeminiHeldMicChunk[] = [];
    /** Base64 characters in {@link heldMicAudio}, kept under {@link MAX_HELD_MIC_AUDIO_BASE64_CHARS}. */
    private heldMicAudioChars = 0;
    /** See {@link IsTurnOpen}. */
    private turnOpen = false;
    /**
     * When the mic last carried the user's voice to the connection in use, while no turn holds a move for it; `null` once
     * a turn opens, the hold times out, or the connection is left. See {@link GEMINI_UNANSWERED_UTTERANCE_HOLD_MS}.
     */
    private unansweredSpeechAtMs: number | null = null;
    /** Ends the {@link unansweredSpeechAtMs} hold once the user has been quiet for the hold time. */
    private unansweredSpeechTimer: ReturnType<typeof setTimeout> | null = null;
    /** A turn's `turnComplete` came while a tool call was pending: the turn ends once the last pending call's result goes out. */
    private turnEndAwaitsToolResults = false;
    /** Model, config and token of the current connection; a resume reuses them with the new handle. */
    private connectTarget: GeminiConnectTarget | null = null;
    /** Last connection number handed out by {@link openConnection}. */
    private issuedConnections = 0;
    /**
     * Number of the connection in use. Callbacks from any other connection (one that was
     * replaced, closed, or is still opening) are ignored, so a replaced socket's close can't end
     * the session that replaced it. `0` while no connection is in use.
     */
    private currentConnection = 0;

    /**
     * Whether a turn is in progress. A turn opens at its first sign: the user's first transcribed words, a turn this
     * client sends (typed text, a spoken update), or the model's output (a transcription delta, a thought, a tool call,
     * an audio part, which in an avatar session must play as the voice, or, on an `interactionStatus` model, the
     * `IN_PROGRESS` status; the video an avatar streams between turns never opens one). It closes at the turn's
     * `turnComplete` (the true idle signal on an `interactionStatus` model) once no tool call is pending, or when the last
     * pending call's result goes out after that; and at a resume. The session moves to a new connection only between
     * turns.
     */
    public get IsTurnOpen(): boolean {
        return this.turnOpen;
    }

    /** Returns the count of video frames successfully sent over the established video track. */
    public get VideoFramesSent(): number {
        return this.videoFramesSent;
    }

    /**
     * Returns the cumulative active video duration in seconds across sent video frames.
     * Represents the wall-clock span between first and last sent frames (span-not-sum) for stream telemetry.
     * Provider-reported ImageTokens remains the authoritative financial billing basis.
     */
    public get VideoSeconds(): number {
        if (this.firstVideoSendTimestamp === 0 || this.lastVideoSendTimestamp === 0) {
            return 0;
        }
        return Math.max(1, Math.round((this.lastVideoSendTimestamp - this.firstVideoSendTimestamp) / 1000) + 1);
    }

    // ── Model capability & profile state ───────────────────────────────────────
    private idleSignal: RealtimeIdleSignal = 'turnComplete';
    private supportsScheduling = true;
    private supportsBlocking = true;
    private toolsNonBlocking: boolean | undefined = undefined;
    private userOnlyHistory = false;
    private interactionInProgress = false;
    private toolBatchBarrier = new RealtimeToolBatchBarrier();
    private assistantSafetyBackstopTimer: ReturnType<typeof setTimeout> | null = null;
    private playbackDrainTimer: ReturnType<typeof setTimeout> | null = null;
    private static readonly PLAYBACK_DRAIN_POLL_MS = 50; // Poll interval while deferring queued sends until buffered playout finishes

    /**
     * Whether the active model session runs tools asynchronously (`Behavior.NON_BLOCKING`).
     * Honors the server-minted `toolsNonBlocking` wire flag when present (e.g. `gemini-live-1` at
     * minimal thinking allows blocking in its profile yet declares tools `NON_BLOCKING` on the wire),
     * falling back to `!this.supportsBlocking` for older server mints.
     */
    private get isNonBlocking(): boolean {
        return this.toolsNonBlocking ?? !this.supportsBlocking;
    }

    /**
     * Whether tool-call frames are tracked as blocking batches: blocking tooling on the `turnComplete`
     * idle signal. Gemini waits for every result of a frame before it answers, while one result marks
     * the client busy for the reply.
     */
    private get tracksBlockingBatch(): boolean {
        return !this.isNonBlocking && this.idleSignal === 'turnComplete';
    }

    // ── Blocking tool-call batch (see tracksBlockingBatch) ─────────────────────
    /** Calls of the open batch whose results have not gone out. A second frame while results are owed joins the batch. */
    private blockingBatchOwed = new Set<string>();
    /** Calls of a batch the tool-batch barrier expired: a late result still skips the turn wait. */
    private blockingBatchExpired = new Set<string>();
    /** A result of the open batch went out, so the client waits for the reply and the batch's other results skip that wait. */
    private blockingBatchStarted = false;
    /** The commit of an open client turn was held for the batch's last result and has not gone out. */
    private blockingBatchCommitHeld = false;

    // ── Response state machine ─────────────────────────────────────────────────
    /** Accumulates the in-flight assistant transcript across delta frames. */
    private pendingAssistantText = '';
    /** Accumulates the in-flight user transcription across delta frames. */
    private pendingUserText = '';
    /** Accumulates in-flight thought text deltas until finalized on turn completion. */
    private pendingThoughtText = '';
    /** MIME types of model output this session dropped, so each is reported once. */
    private droppedOutputTypes = new Set<string>();
    /** True while a model turn is in flight; gates (queues) client-triggered sends. */
    private responseActive = false;
    /** The kind of the turn currently in flight; stamped at send time, reset on turnComplete. */
    private activeResponseKind: 'normal' | 'narration' = 'normal';
    /** Sends deferred while a turn is in flight; drained in order on turnComplete. */
    private queuedSends: GeminiQueuedSend[] = [];
    /**
     * Maps each pending tool call's `CallID` to its function name: Gemini's `sendToolResponse`
     * requires the function name, which the {@link SendToolResult} contract does not carry.
     */
    private pendingToolCallNames = new Map<string, string>();
    /**
     * True while client content sent with `turnComplete: false` (context notes) has not yet
     * been committed. Per the Live API, an open client turn tells the server MORE INPUT IS
     * COMING — clientContent-driven generation (notably the normally-automatic continuation
     * after a tool response) holds until a `turnComplete: true` arrives. Set by
     * {@link SendContextNote}; cleared by the empty-turn commit in
     * {@link sendToolResponseTurn} and on a model `turnComplete` (the generation consumed the
     * open content). Realtime-text triggers ({@link sendTriggeringUserTurn}) do NOT commit
     * client content and leave this flag untouched. Under `interactionStatus`, true IDLE ends the
     * interaction instead: it commits the turn only when a non-blocking tool response is waiting on
     * it ({@link toolResponseAwaitsCommit}), and otherwise treats the open content as consumed.
     */
    private openClientTurn = false;
    /**
     * True when a NON_BLOCKING tool response went out while {@link openClientTurn} was open: the
     * commit that releases its continuation was deferred to true IDLE so it would not cut off the
     * generation in progress. Only this deferred commit is owed at IDLE; committing an open context
     * note the finished generation already consumed would start a second, unsolicited reply.
     */
    private toolResponseAwaitsCommit = false;
    /**
     * The client's own view of the session state — mirrors what was last emitted, EXCEPT after
     * a tool call: the host typically shows its own busy indicator then, so the client silently
     * leaves `'speaking'` (no emission) until the result reply's first output re-asserts it.
     */
    private currentState: RealtimeClientState = 'closed';

    // ── BaseRealtimeClient: connection lifecycle ───────────────────────────────

    /**
     * Opens the client-direct Gemini Live session: creates the playout engine, connects with
     * the ephemeral token + the server-built `SessionConfig` (`{ model, config }` — the same
     * values the server LOCKED into the token, so tampering is ignored by the API), negotiates
     * tracks, then wires the mic-capture worklet and optional video capture.
     * Reports `'connected'` once Google confirms the session's setup (`setupComplete`): input
     * sent before that is dropped, so nothing goes out on the connection, and the microphone
     * does not start, until then. Reports `'listening'` once audio is flowing.
     *
     * When the server granted an avatar (the minted `avatar` block) and the host shows it (the
     * outbound video track is live), the avatar's video goes to the host once the connection is
     * open. When the host doesn't show it, the session connects audio only.
     *
     * @throws When the connection closes or fails before Google confirms its setup, or no
     *   confirmation comes in time (see `RealtimeConnectionSetup`).
     */
    public async Connect(config: ClientRealtimeSessionConfig, micStream: MediaStream, cameraStream?: MediaStream): Promise<void> {
        this.AssertTransportSupported(config);
        this.resetForConnect(micStream, cameraStream);
        this.ApplySessionConfigTiming(config);
        this.setState('connecting');
        const session = this.parseSessionConfig(config);
        this.idleSignal = session.idleSignal;
        this.supportsScheduling = session.supportsScheduling;
        this.supportsBlocking = session.supportsBlocking;
        this.toolsNonBlocking = session.toolsNonBlocking;
        this.userOnlyHistory = session.userOnlyHistory;
        const hasContextCompression =
            session.contextWindowCompression ??
            (session.uncompressedVideoConnectionMaxSeconds === 0
                ? true
                : Boolean(session.liveConfig.contextWindowCompression));
        const rawUncompressedVideoSec = session.uncompressedVideoConnectionMaxSeconds;
        this.uncompressedVideoConnectionSeconds = hasContextCompression
            ? undefined
            : rawUncompressedVideoSec !== undefined && rawUncompressedVideoSec > 0
              ? rawUncompressedVideoSec
              : GeminiRealtimeClient.GEMINI_LIVE_UNCOMPRESSED_VIDEO_CONNECTION_SECONDS;
        this.negotiateSessionTracks(session);
        const playback = this.IsListenOnly ? null : this.createPlayback();
        this.playback = playback;
        // The agent voice plays through Web Audio only; publish it so a host recorder can mix
        // it in (issue #5153). Null for playbacks with no output stream (fakes, no WebAudio, listen-only).
        this.publishRemoteMediaStream(playback?.GetOutputStream?.() ?? null);
        const liveConfig = playback ? this.prepareAvatar(session, playback) : session.liveConfig;
        const target: GeminiConnectTarget = {
            Model: session.model,
            Config: liveConfig,
            EphemeralToken: config.EphemeralToken,
            Transport: config.Transport,
            RelayUrl: config.RelayUrl,
        };
        this.connectTarget = target;
        if (!(await this.openFirstConnection(target))) {
            return;
        }
        this.setState('connected');
        // Handed over now rather than at the first part, so the avatar's tile is up before the agent speaks.
        if (this.avatarOutput) {
            this.emitRemoteVideo(this.avatarOutput.Source);
        }
        if (!(await this.startLocalCapture(micStream, target))) {
            return;
        }
        this.setState('listening');
    }

    /** Takes the streams for a new connect and clears what an earlier one left behind. */
    private resetForConnect(micStream: MediaStream, cameraStream?: MediaStream): void {
        this.micStream = micStream;
        this.cameraStream = cameraStream ?? null;
        this.clearSafetyBackstop();
        this.toolBatchBarrier.Clear();
        this.closeBlockingBatch();
        this.firstVideoSendTimestamp = 0;
        this.lastVideoSendTimestamp = 0;
        this.videoFramesSent = 0;
        this.videoCapActive = false;
        this.hasResumedOnce = false;
        this.currentClosedPromise = null;
        this.resetConnectionState();
        this.disposeAvatarOutput();
    }

    /** No connection ready, no audio held, no turn open: the state of a session before its first connection. */
    private resetConnectionState(): void {
        this.connectionReady = false;
        this.heldMicAudio = [];
        this.heldMicAudioChars = 0;
        this.turnOpen = false;
        this.turnEndAwaitsToolResults = false;
    }

    /**
     * Opens the session's first connection and puts it to use once Google confirms its setup.
     *
     * @returns `false` when the consumer disconnected while the setup was in flight; the connection is then closed, and a
     *   setup failure after the disconnect is not reported.
     */
    private async openFirstConnection(target: GeminiConnectTarget): Promise<boolean> {
        const opened = await this.openConnection(target);
        try {
            await GeminiRealtimeClient.awaitSetup(opened);
        } catch (error) {
            if (this.connectTarget !== target) {
                return false;
            }
            throw error;
        }
        if (this.connectTarget !== target) {
            GeminiRealtimeClient.closeQuietly(opened.Session);
            return false;
        }
        this.useConnection(opened);
        this.connectionReady = true;
        return true;
    }

    /**
     * Negotiates tracks. Video capability and its frame-rate ceiling are PER-MODEL DATA, minted
     * from the provider's profile table (GeminiLiveModelProfile.SupportsInboundVideo /
     * .MaxInboundVideoRate) and carried in the session config. Deriving either from the model
     * id would put a second answer to the same question in a second place: the two agreed only
     * because the model names happened to line up, and the next model to break that pattern
     * would diverge silently. A granted avatar adds an outbound video track when this browser
     * can play it.
     */
    private negotiateSessionTracks(session: GeminiParsedSessionConfig): void {
        const isVideoModel = session.supportsInboundVideo ?? session.model.toLowerCase().startsWith(LEGACY_VIDEO_MODEL_PREFIX);
        const supportedTracks: RealtimeTrackDescriptor[] = [
            { Modality: 'audio', Direction: 'inbound' },
            { Modality: 'audio', Direction: 'outbound' },
        ];
        if (isVideoModel) {
            supportedTracks.push({
                Modality: 'video',
                Direction: 'inbound',
                Encoding: 'image/jpeg',
                // The model's own ceiling. ResolveRequestedTracks takes the more restrictive of
                // this and what the session requested, so this is what bounds the live track.
                Rate: session.maxInboundVideoRate ?? LEGACY_VIDEO_MODEL_RATE,
                UsageBasis: ['tokens', 'frames'] as const,
                RequiresConsent: true,
            });
        }
        const avatarTrack = session.avatar ? GeminiRealtimeClient.avatarTrackFor(session.avatar) : null;
        if (avatarTrack) {
            supportedTracks.push(avatarTrack);
        }
        // How many inbound video streams the model takes, minted from the profile like the rate. A mint
        // that predates the field falls back to one stream for a video model (every model that had video
        // took exactly one) and none otherwise.
        this.negotiateTracks(session.requestedTracks, supportedTracks, isVideoModel ? (session.maxInboundVideoStreams ?? 1) : 0);
    }

    /** The outbound video track a granted avatar offers, or `null` when this browser can't play its type through MSE. */
    private static avatarTrackFor(grant: GeminiAvatarGrant): RealtimeTrackDescriptor | null {
        const encoding = grant.Encoding ?? GEMINI_AVATAR_MP4_TYPE;
        if (!VideoPlayout.IsSupported(encoding)) {
            return null;
        }
        return { Modality: 'video', Direction: 'outbound', Encoding: encoding, UsageBasis: ['seconds'] as const };
    }

    /**
     * Sets up the avatar the server granted, when the host shows it (the outbound video track is
     * live). Otherwise the session runs audio only: the config sent at connect asks for audio and
     * no avatar, and one line says why. Returns the config to connect with.
     */
    private prepareAvatar(session: GeminiParsedSessionConfig, playback: IGeminiAudioPlayback): LiveConnectConfig {
        const grant = session.avatar;
        if (!grant) {
            return session.liveConfig;
        }
        if (!this.IsTrackEstablished('video', 'outbound')) {
            console.warn(this.avatarDowngradeMessage(session.liveConfig, grant));
            return GeminiRealtimeClient.withoutAvatar(session.liveConfig);
        }
        const playout = this.CreateVideoPlayout({
            MimeType: grant.Encoding ?? GEMINI_AVATAR_MP4_TYPE,
            CarriesVoice: grant.AudioMuxed,
            // The avatar's voice plays through the PCM engine's graph, so the meter and the recording carry it.
            OnElementAttached: (element) => playback.ConnectMediaElement?.(element),
        });
        this.avatarOutput = new GeminiAvatarOutput(playout, playback, grant);
        return session.liveConfig;
    }

    /**
     * The one line for a granted avatar this session won't show, in the server driver's format: `browser` when the host
     * asked for the agent's video and this browser can't play it, `host` when the host asked for none.
     */
    private avatarDowngradeMessage(config: LiveConnectConfig, grant: GeminiAvatarGrant): string {
        const requested = this.AllTracks.some(
            (t) => t.Descriptor.Direction === 'outbound' && String(t.Descriptor.Modality).trim().toLowerCase() === 'video'
        );
        const why = requested ? `this browser cannot play ${grant.Encoding ?? GEMINI_AVATAR_MP4_TYPE}` : 'the host shows no agent video';
        const reason: RealtimeAvatarUnavailableReason = requested ? 'browser' : 'host';
        return `[GeminiRealtimeClient] Avatar "${config.avatarConfig?.avatarName ?? ''}" not used: ${why}. The call is audio only. Reason: ${reason}.`;
    }

    /** The connect config of a session whose avatar won't show: audio out, and no avatar. */
    private static withoutAvatar(config: LiveConnectConfig): LiveConnectConfig {
        const { avatarConfig: _avatar, ...rest } = config;
        return { ...rest, responseModalities: [Modality.AUDIO] };
    }

    /** Starts the microphone capture, the camera passed to `Connect` when inbound video is live, and both audio meters. */
    private async startLocalCapture(micStream: MediaStream, target: GeminiConnectTarget): Promise<boolean> {
        if (!this.externalAudioFeedActive) {
            const capture = await this.createMicCapture(micStream, (base64Pcm16) => this.sendMicChunk(base64Pcm16));
            if (this.connectTarget !== target) {
                capture.Stop();
                return false;
            }
            this.micCapture = capture;
        }
        if (this.connectTarget !== target) {
            return false;
        }
        if (this.cameraStream && this.IsTrackEstablished('video', 'inbound')) {
            this.stopCamera = StartGeminiCamera(this, this.cameraStream);
        }
        if (!this.IsListenOnly) {
            this.attachOutputAudioMeter(this.playback?.CreateMeter?.() ?? null);
        }
        if (!this.externalAudioFeedActive) {
            this.attachInputAudioMeter(RealtimeAudioMeter.ForMicStream(micStream));
        }
        return true;
    }

    /** Streams a 16 kHz PCM16 frame from an external audio tap (e.g. `INotetakerAudioTap`) directly onto the socket. */
    public override SendExternalAudioPcm(pcm16: Int16Array, _sampleRate: number): void {
        if (pcm16.length === 0) {
            return;
        }
        const bytes = new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength);
        this.sendMicChunk(BytesToBase64(bytes));
    }

    /**
     * Stops the avatar's video and releases its element; the session then has no avatar. The video it generated and
     * did not yet report is emitted first.
     */
    private disposeAvatarOutput(): void {
        this.emitAvatarVideoSeconds();
        this.avatarOutput?.Dispose();
        this.avatarOutput = null;
    }

    /**
     * Tears down the session, mic capture, mic tracks, camera capture, and playout engine,
     * resets the response state machine, and emits a final `'closed'` (unless already `'error'`).
     * Safe to call more than once.
     */
    public async Disconnect(): Promise<void> {
        this.DisposeReconnectTimers();
        this.closeAudioMeters();
        this.clearSafetyBackstop();
        this.toolBatchBarrier.Clear();
        this.micStream?.getTracks().forEach((track) => track.stop());
        this.micStream = null;
        this.stopCamera?.();
        this.stopCamera = null;
        this.cameraStream?.getTracks().forEach((track) => track.stop());
        this.cameraStream = null;
        this.micCapture?.Stop();
        this.micCapture = null;
        this.disposeAvatarOutput();
        this.playback?.Close();
        this.playback = null;
        this.connectTarget = null;
        this.currentConnection = 0;
        this.currentClosedPromise = null;
        this.resetConnectionState();
        this.clearRemoteMediaStream();
        this.firstVideoSendTimestamp = 0;
        this.lastVideoSendTimestamp = 0;
        this.videoFramesSent = 0;
        this.videoCapActive = false;
        this.hasResumedOnce = false;
        if (this.session) {
            try {
                this.session.close();
            } catch {
                /* already closing */
            }
            this.session = null;
        }
        this.resetResponseState();
        if (this.currentState !== 'error') {
            this.setState('closed');
        }
    }

    // ── BaseRealtimeClient: outbound actions ──────────────────────────────────

    /**
     * Injects typed text as a realtime-text user turn (`sendRealtimeInput({ text })` —
     * Gemini's "respond now" trigger on every Live model generation, including native-audio
     * models that ignore mid-call `sendClientContent`). No-op when the session is not open.
     *
     * **SendText implies barge-in** (base-contract rule): an active spoken response is
     * cancelled via {@link CancelActiveResponse} first — playback flushed, turn marked
     * inactive, queued sends drained — so the typed turn takes the floor immediately. If a
     * drained queued send (e.g. a pending tool result) starts a new turn, the text queues
     * behind it, preserving the tool-result delivery invariant. On the wire, sending the
     * user turn itself interrupts any residual server-side generation (Gemini Live's
     * any-client-content-interrupts contract), so no explicit cancel frame exists or is
     * needed.
     */
    public SendText(text: string): void {
        if (!this.session && !this.IsReconnecting) {
            return;
        }
        this.CancelActiveResponse();
        this.enqueueOrRun(() => this.sendTriggeringUserTurn(text, 'normal', true));
    }

    /**
     * Streams one base64 image frame over the established inbound video track.
     *
     * Enforces a minimum inter-frame spacing as a backstop with deliberate jitter headroom for the
     * upstream pacers (the source arbiter, `ChannelInboundVideoBridge`, `frameCapture`, channel-level
     * gates such as `OnScreencastFrame`). The spacing is derived from the rate the track NEGOTIATED
     * ({@link MinVideoFrameSpacingMs} of {@link BaseRealtimeClient.InboundVideoRate}), so it follows the
     * model's profile rather than a constant: at the 1 fps every Live model accepts today it is the
     * 750 ms gate this driver has always applied, and a faster model needs no change here. Upstream
     * generators are the primary enforcers of the nominal rate; this gate absorbs event-loop and async
     * dispatch jitter without dropping intended frames, while preventing an unpaced caller from bursting.
     *
     * Gemini accepts ONE inbound video stream, so `sourceId` is ignored: choosing which source feeds that
     * stream is the arbiter's job, and by the time a frame arrives here the choice is made.
     *
     * If inbound video is not established, returns `false` without error or frame sends (fallback).
     * A frame that comes while no connection is ready (before Google confirms the setup, or while
     * the session moves to a new connection) is dropped too: the source sends the next one at the track's rate.
     *
     * @returns `true` if the frame was dispatched to the session; `false` if dropped (throttled,
     *   track unestablished, or no connection ready).
     */
    public override SendVideoFrame(base64Image: string, mimeType: string = 'image/jpeg', _sourceId?: string): boolean {
        if (!this.IsTrackEstablished('video', 'inbound') || !this.connectionReady) {
            return false;
        }
        const now = Date.now();
        if (this.lastVideoSendTimestamp > 0 && now - this.lastVideoSendTimestamp < MinVideoFrameSpacingMs(this.InboundVideoRate)) {
            return false; // Throttled: jitter-headroom backstop for upstream pacers (Reviewer Items 25, 30, 33)
        }
        this.lastVideoSendTimestamp = now;
        if (this.firstVideoSendTimestamp === 0) {
            this.firstVideoSendTimestamp = now;
        }
        const wasVideoCapInactive = !this.videoCapActive;
        this.videoCapActive = true;
        this.videoFramesSent++;
        if (wasVideoCapInactive && this.uncompressedVideoConnectionSeconds !== undefined) {
            // Re-arm connection duration timer under the 120s uncompressed video cap.
            this.ArmConnectionDurationTimer();
        }
        // Reviewer Item 31: Send `video` alone — do not populate sibling `media` slot to avoid duplicate bytes & billing
        this.session?.sendRealtimeInput({
            video: { data: base64Image, mimeType },
        });
        return true;
    }

    /**
     * @inheritdoc
     *
     * Gemini has no explicit cancel frame — the client OWNS the audio plane, so cancelling
     * means: flush the local playout queue ({@link GeminiPcmPlayback}) so speech stops
     * immediately, mark the in-flight turn inactive, and drain queued sends (a queued tool
     * result or context note takes the floor next — tool-result delivery is never dropped
     * by a cancel). Server-side, the next client content sent naturally interrupts any
     * residual generation per the Live API contract. The interrupted turn's accumulated
     * transcript is kept — the provider's trailing frames finalize what WAS spoken. No-op
     * when nothing is active. An avatar's video stops with the voice.
     */
    public CancelActiveResponse(): void {
        if (!this.session && !this.IsReconnecting) {
            return;
        }
        if (!this.responseActive && !this.IsAudioPlaying && !this.interactionInProgress) {
            return; // nothing active — no-op by contract
        }
        this.clearSafetyBackstop();
        this.playback?.Flush();
        this.avatarOutput?.Cancel();
        this.responseActive = false;
        this.interactionInProgress = false;
        this.activeResponseKind = 'normal';
        this.flushQueuedSends();
        if (this.currentState === 'speaking') {
            this.setState('listening');
        }
    }

    /**
     * Injects background context as a user turn with `turnComplete: false` — appended to the
     * conversation WITHOUT starting generation, so the model draws on it the next time it
     * speaks. Gemini Live turns have no system role, so the user role carries it (the host owns
     * prefixing policy). Queued while a turn is in flight because ANY client content interrupts
     * in-flight generation on Gemini (a divergence from the OpenAI driver, which can inject
     * items mid-response safely).
     *
     * SIDE EFFECT: `turnComplete: false` leaves the client content turn OPEN — the server
     * holds generation until a `turnComplete: true` commit arrives. {@link openClientTurn}
     * tracks this so {@link SendToolResult} can commit the turn and unblock the spoken reply.
     */
    public SendContextNote(text: string, options?: RealtimeContextNoteOptions): void {
        if (!this.session && !this.IsReconnecting) {
            return;
        }
        this.conversationMemory.Record({
            Kind: 'note',
            Text: text,
            ...options,
        });
        this.enqueueOrRun(() => {
            this.session?.sendClientContent({ turns: [{ role: 'user', parts: [{ text }] }], turnComplete: false });
            this.openClientTurn = true;
        });
    }

    /**
     * Triggers ONE short spoken update. Gemini has no per-response instructions (OpenAI's
     * `response.create.instructions`), so this is EMULATED: the instructions ride as a
     * realtime-text user turn (`sendRealtimeInput({ text })` — the path that triggers
     * generation on native-audio models, where mid-call `sendClientContent` is inert), and
     * the resulting turn is stamped `Kind: 'narration'` at send time (reset on
     * `turnComplete`) — mirroring the OpenAI driver's narration semantics. Queued behind any
     * in-flight turn so it can never interrupt a pending reply.
     */
    public RequestSpokenUpdate(instructions: string): void {
        if (!this.session && !this.IsReconnecting) {
            return;
        }
        this.enqueueOrRun(() => this.sendTriggeringUserTurn(instructions, 'narration', false));
    }

    /** A spoken TURN: the same realtime-text trigger as the update, with the reply kept `normal` (MJ#4591). */
    public RequestSpokenTurn(instructions: string): void {
        if (!this.session && !this.IsReconnecting) {
            return;
        }
        this.enqueueOrRun(() => this.sendTriggeringUserTurn(instructions, 'normal', false));
    }

    /**
     * Feeds an executed tool's result back via `sendToolResponse`, supplying the function name
     * cached from the originating tool call (Gemini requires it; the contract only carries the
     * callID). Sent immediately when idle — Gemini speaks the result as its next turn —
     * otherwise queued until the in-flight turn (e.g. a progress narration) completes.
     *
     * If context notes left a client content turn OPEN (`turnComplete: false`), the tool
     * response is followed by an empty-turn commit (`sendClientContent({ turnComplete: true })`)
     * — without it the server keeps waiting for more client input and NEVER starts the spoken
     * reply (observed live as the model staying silent after a delegated agent's result).
     */
    protected override doSendToolResult(callID: string, outputJson: string): boolean | void {
        if (!this.session && !this.IsReconnecting) {
            return false;
        }
        const name = this.pendingToolCallNames.get(callID) ?? '';
        // Non-blocking results with scheduling support go out immediately (defaulted to WHEN_IDLE in sendToolResponseTurn).
        // Non-blocking results WITHOUT scheduling support (DeepThinking) wait behind active generation/playout unless the
        // tool explicitly requested 'interrupt'. Blocking results wait for the turn in flight, except the later results
        // of a blocking batch (see tracksBlockingBatch). All wait while the session moves to a new connection.
        const waitsForTurn = this.isNonBlocking
            ? !this.supportsScheduling && !this.isExplicitInterruptHint(outputJson)
            : !this.skipsTurnWaitInBatch(callID);
        this.enqueueOrRun(() => this.sendToolResponseTurn(callID, name, outputJson), waitsForTurn, callID);
    }

    /**
     * Mutes / unmutes by toggling the mic tracks' `enabled` flag: the capture pipeline stays
     * up and streams SILENCE while muted (chosen over gating the worklet send so the provider's
     * VAD sees a continuous stream and the un-mute is glitch-free — same policy as the OpenAI
     * client driver).
     */
    public SetMuted(muted: boolean): void {
        const tracks = this.micStream?.getAudioTracks() ?? [];
        for (const track of tracks) {
            track.enabled = !muted;
        }
    }

    /** Rebinds the PCM capture and the input meter to the stream's current track (obligation #10); the socket stays open. */
    public async ReplaceMicrophone(micStream: MediaStream): Promise<void> {
        if (!this.micCapture) {
            return;
        }
        this.micCapture.Rebind(micStream);
        this.micStream = micStream;
        this.attachInputAudioMeter(RealtimeAudioMeter.ForMicStream(micStream));
    }

    /** @inheritdoc */
    public get IsBusy(): boolean {
        if (this.isNonBlocking) {
            return (
                this.responseActive ||
                this.interactionInProgress ||
                !this.toolBatchBarrier.IsEmpty
            );
        }
        return this.responseActive || this.interactionInProgress;
    }

    /**
     * @inheritdoc
     *
     * Computed directly from the playout engine's playhead clock — this client OWNS the output
     * buffer (no WebRTC playback events exist on Gemini), so "audibly playing" is precisely
     * "scheduled audio extends beyond the audio context's current time". In an avatar session
     * the avatar's video counts too, while some of an answer's media is still ahead of its
     * playhead: its MP4 usually carries the voice. The idle video that follows an answer does
     * not count.
     */
    public get IsAudioPlaying(): boolean {
        return (this.playback?.IsPlaying ?? false) || (this.avatarOutput?.IsPlaying ?? false);
    }

    // ── Overridable creation seams (tests inject fakes — no network / audio) ──

    /**
     * Creation seam for the Gemini Live session. Production constructs a `GoogleGenAI` client
     * with the **ephemeral token as the API key** on the `v1alpha` API version (the only
     * version that accepts `auth_tokens`), then opens `live.connect` with the server-built
     * model + config. Rejects if the socket errors or closes before Gemini acknowledges the setup.
     * Unit tests override this to return an in-memory fake.
     */
    protected async connectLiveSession(args: GeminiClientConnectArgs): Promise<GeminiLiveClientSession> {
        const ai = new GoogleGenAI({ apiKey: args.EphemeralToken, httpOptions: { apiVersion: 'v1alpha' } });
        return this.connectUntilSetup(args, (callbacks) => ai.live.connect({ model: args.Model, config: args.Config, callbacks }));
    }

    /**
     * Opens a Live connection with `connect`, which passes the given callbacks to `live.connect`, and rejects if the
     * socket errors or closes before Gemini acknowledges the setup. `live.connect` (@google/genai 2.11+) resolves only on
     * the server's setupComplete frame and never rejects when the socket errors or closes first (a rejected token, model
     * or setup field), so without this the connect waits forever. A promise settles once, so callbacks after a successful
     * connect only reach the handlers. Every {@link connectLiveSession} override should open through this.
     */
    protected connectUntilSetup(
        args: GeminiClientConnectArgs,
        connect: (callbacks: LiveCallbacks) => Promise<GeminiLiveClientSession>
    ): Promise<GeminiLiveClientSession> {
        return new Promise<GeminiLiveClientSession>((resolve, reject) => {
            connect({
                onmessage: args.OnMessage,
                onerror: (event) => {
                    reject(new Error(`Gemini Live connection failed: ${event?.message ?? 'websocket error'}`));
                    args.OnError(event);
                },
                onclose: (event) => {
                    reject(new Error(`Gemini Live closed during setup (code ${event?.code ?? 'unknown'}${event?.reason ? `: ${event.reason}` : ''})`));
                    args.OnClose(event);
                },
            }).then(resolve, reject);
        });
    }

    /**
     * Creation seam for the mic-capture pipeline. Production delegates to the shared
     * {@link createPcmMicCapture} (a 16 kHz `AudioContext`, inline-Blob capture worklet, and a
     * zero-gain tail; each worklet block is PCM16-encoded and handed to `onPcmChunk` as base64).
     * Unit tests override this with a no-op fake (and may capture `onPcmChunk` to simulate mic
     * frames).
     */
    protected async createMicCapture(
        micStream: MediaStream,
        onPcmChunk: (base64Pcm16: string) => void
    ): Promise<IGeminiMicCapture> {
        return CreatePcmMicCapture(micStream, GEMINI_INPUT_SAMPLE_RATE, onPcmChunk);
    }

    /** Creation seam for the playout engine. Production returns {@link GeminiPcmPlayback}. */
    protected createPlayback(): IGeminiAudioPlayback {
        return new GeminiPcmPlayback();
    }

    /**
     * Creation seam for the avatar's video player, called at connect when the server granted an
     * avatar and the host shows it. Production returns {@link VideoPlayout} (Media Source
     * Extensions); unit tests return a fake.
     *
     * @param options The type the grant names, whether the video carries the voice, and the hook
     *   that routes the element's audio into the PCM playback's Web Audio graph.
     */
    protected CreateVideoPlayout(options: VideoPlayoutOptions): IAvatarVideoPlayout {
        return new VideoPlayout(options);
    }

    // ── Connection internals ───────────────────────────────────────────────────

    /**
     * Extracts the model + Live connect config from the server-minted `SessionConfig`
     * (shaped `{ model, config }` by the server's `GeminiRealtime.CreateClientSession`).
     * Falls back to the top-level `Model` / an empty config if a field is missing — the
     * server locked the real config into the token, so the session still behaves correctly.
     */
    private parseSessionConfig(config: ClientRealtimeSessionConfig): GeminiParsedSessionConfig {
        const sessionConfig: JSONObject = config.SessionConfig ?? {};
        const model = typeof sessionConfig['model'] === 'string' ? sessionConfig['model'] : config.Model;
        const raw = sessionConfig['config'];
        const liveConfig =
            raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as LiveConnectConfig) : {};
        const rawIdle = sessionConfig['idleSignal'];
        const idleSignal: RealtimeIdleSignal =
            rawIdle === 'interactionStatus' ? 'interactionStatus' : 'turnComplete';
        const supportsScheduling = sessionConfig['supportsScheduling'] !== false;
        const supportsBlocking = sessionConfig['supportsBlocking'] !== false;
        const toolsNonBlocking =
            typeof sessionConfig['toolsNonBlocking'] === 'boolean' ? sessionConfig['toolsNonBlocking'] : undefined;
        // Per-model video legality, minted from the provider's profile table. Left undefined by a
        // mint that predates these fields — see LEGACY_VIDEO_MODEL_PREFIX at the call site.
        const supportsInboundVideo =
            typeof sessionConfig['supportsInboundVideo'] === 'boolean' ? sessionConfig['supportsInboundVideo'] : undefined;
        const rawMaxVideoRate = sessionConfig['maxInboundVideoRate'];
        const maxInboundVideoRate =
            typeof rawMaxVideoRate === 'number' && rawMaxVideoRate > 0 ? rawMaxVideoRate : undefined;
        const rawMaxStreams = sessionConfig['maxInboundVideoStreams'];
        const maxInboundVideoStreams =
            typeof rawMaxStreams === 'number' && Number.isInteger(rawMaxStreams) && rawMaxStreams >= 0 ? rawMaxStreams : undefined;
        const rawUncompressedVideoSec = sessionConfig['uncompressedVideoConnectionMaxSeconds'];
        const uncompressedVideoConnectionMaxSeconds =
            typeof rawUncompressedVideoSec === 'number' && Number.isInteger(rawUncompressedVideoSec) && rawUncompressedVideoSec >= 0
                ? rawUncompressedVideoSec
                : undefined;
        const contextWindowCompression =
            typeof sessionConfig['contextWindowCompression'] === 'boolean'
                ? sessionConfig['contextWindowCompression']
                : undefined;
        return {
            model, liveConfig, idleSignal, supportsScheduling, supportsBlocking, toolsNonBlocking, supportsInboundVideo, maxInboundVideoRate,
            userOnlyHistory: sessionConfig['userOnlyHistory'] === true,
            maxInboundVideoStreams,
            uncompressedVideoConnectionMaxSeconds,
            contextWindowCompression,
            requestedTracks: ReadGeminiRequestedTracks(sessionConfig[REQUESTED_TRACKS_SESSION_KEY]),
            avatar: GeminiRealtimeClient.readAvatarGrant(sessionConfig['avatar']),
        };
    }

    /**
     * The avatar the server granted: the minted `avatar` block (`{ output: true, encoding, audioMuxed }`), which the
     * server writes only when the session renders one. `audioMuxed` defaults to true, as the server's profile does.
     */
    private static readAvatarGrant(raw: JSONValue | undefined): GeminiAvatarGrant | null {
        const block = GeminiRealtimeClient.readObject(raw);
        if (block?.['output'] !== true) {
            return null;
        }
        return { Encoding: GeminiRealtimeClient.readString(block['encoding']) ?? null, AudioMuxed: block['audioMuxed'] !== false };
    }

    /**
     * Streams one base64 PCM16 mic chunk to the model (no-op once the session is gone, closed, or in error). During a
     * move to a new connection the chunk is held instead, and goes out on the new connection once it is ready.
     */
    private sendMicChunk(base64Pcm16: string): void {
        if (!this.session || this.currentState === 'closed' || this.currentState === 'error') {
            return;
        }
        if (!this.connectionReady) {
            if (this.IsReconnecting) {
                this.holdMicChunk(base64Pcm16);
            }
            return;
        }
        if (this.isUserSpeaking()) {
            this.noteUnansweredSpeech();
        }
        this.sendAudio(this.session, base64Pcm16);
    }

    /** The user's voice went to the connection in use: a timed move waits for its answer (bounded). */
    private noteUnansweredSpeech(): void {
        this.unansweredSpeechAtMs = Date.now();
        if (this.unansweredSpeechTimer === null) {
            this.armUnansweredSpeechTimer(GEMINI_UNANSWERED_UTTERANCE_HOLD_MS);
        }
    }

    /** One timer per hold, re-armed for the rest of the hold time when the user spoke since it was set. */
    private armUnansweredSpeechTimer(delayMs: number): void {
        this.unansweredSpeechTimer = setTimeout(() => {
            this.unansweredSpeechTimer = null;
            if (this.unansweredSpeechAtMs === null) {
                return;
            }
            const quietMs = Date.now() - this.unansweredSpeechAtMs;
            if (quietMs < GEMINI_UNANSWERED_UTTERANCE_HOLD_MS) {
                this.armUnansweredSpeechTimer(GEMINI_UNANSWERED_UTTERANCE_HOLD_MS - quietMs);
                return;
            }
            RealtimeDiagLog(
                `[GeminiRealtimeClient] no answer ${GEMINI_UNANSWERED_UTTERANCE_HOLD_MS} ms after the user stopped speaking; a timed move may go ahead`
            );
            this.clearUnansweredSpeech();
            this.reconnectController.NotifyIdleStateChanged();
        }, delayMs);
    }

    /** Ends the hold without re-checking a move: a turn now holds it, or the connection it belongs to is left. */
    private clearUnansweredSpeech(): void {
        if (this.unansweredSpeechTimer !== null) {
            clearTimeout(this.unansweredSpeechTimer);
            this.unansweredSpeechTimer = null;
        }
        this.unansweredSpeechAtMs = null;
    }

    /** @inheritdoc Here: the user's words wait for their answer, which is the first sign of them Google sends. */
    protected override holdsHardReconnectPoint(): boolean {
        return this.unansweredSpeechAtMs !== null;
    }

    /**
     * @inheritdoc
     *
     * Adds the unanswered words: the meter reads the user only at the instant it is read, not in the second after they
     * stop and before Google answers.
     */
    protected override isTurnActiveForReconnect(): boolean {
        return this.unansweredSpeechAtMs !== null || super.isTurnActiveForReconnect();
    }

    /** Sends one base64 PCM16 mic chunk on `session`; a failed send is logged, not thrown. */
    private sendAudio(session: GeminiLiveClientSession, base64Pcm16: string): void {
        try {
            session.sendRealtimeInput({
                audio: { data: base64Pcm16, mimeType: GEMINI_INPUT_AUDIO_MIME_TYPE },
            });
        } catch (err) {
            RealtimeDiagLog(`[GeminiRealtimeClient] sendMicChunk failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    /** Holds a mic chunk during a move, keeping the latest {@link HELD_MIC_AUDIO_SECONDS} seconds; older audio goes first. */
    private holdMicChunk(base64Pcm16: string): void {
        // The meter is read now, as for a live chunk: it hears the user only at the instant it is read.
        this.heldMicAudio.push({ Pcm: base64Pcm16, Speech: this.isUserSpeaking() });
        this.heldMicAudioChars += base64Pcm16.length;
        while (this.heldMicAudioChars > MAX_HELD_MIC_AUDIO_BASE64_CHARS && this.heldMicAudio.length > 1) {
            this.heldMicAudioChars -= this.heldMicAudio.shift()?.Pcm.length ?? 0;
        }
    }

    /**
     * Sends the mic audio held during a move on the connection now in use, oldest first.
     *
     * @returns Whether the audio sent carried the user's voice.
     */
    private sendHeldMicAudio(): boolean {
        const held = this.heldMicAudio;
        this.heldMicAudio = [];
        this.heldMicAudioChars = 0;
        if (!this.session) {
            return false;
        }
        for (const chunk of held) {
            this.sendAudio(this.session, chunk.Pcm);
        }
        return held.some((chunk) => chunk.Speech);
    }

    /**
     * Whether an unexpected close or `goAway` can be recovered via `TriggerReconnect` / `NotifyConnectionEnding`:
     * a reconnect cycle is running, native resumption has a recorded handle, or history seeding is active
     * (`TrustsNativeResumption === false` or `hasResumedOnce === true`). A running cycle takes the loss of the
     * connection it may go back to whatever handle is left: after a failed native attempt it has dropped the handle
     * and seeds, though this session has never resumed.
     */
    private canRecoverConnection(allowEmptySeed = false): boolean {
        if (this.IsReconnectCycleActive || this.ResumptionHandle !== null) {
            return true;
        }
        if (this.TrustsNativeResumption && !this.hasResumedOnce) {
            return false;
        }
        return allowEmptySeed || this.hasResumedOnce || this.conversationMemory.Seed().Entries.length > 0;
    }

    /**
     * Surfaces a fatal websocket error and marks the session unusable. When the session can be
     * resumed, the error is only logged: a websocket `error` is always followed by a `close`,
     * and {@link handleTransportClose} resumes from there.
     */
    private handleTransportError(event: ErrorEvent): void {
        const detail = GeminiRealtimeClient.transportErrorDetail(event);
        RealtimeDiagLog(`[GeminiRealtimeClient] Transport error: ${detail}`);
        if (this.canRecoverConnection()) {
            return;
        }
        this.emitError({ Message: `Gemini Live transport error: ${detail}`, Fatal: true });
        this.setState('error');
    }

    /**
     * Handles a close of the current connection that the consumer did not ask for. MJAPI's relay
     * closing at the session's time limit ends the call with a `time-limit` error. Otherwise, when
     * Google issued a resumption handle (or history seeding is active), the session reconnects;
     * else the close ends the session, as an error when it was abnormal.
     */
    private handleTransportClose(event?: CloseEvent): void {
        const code = event?.code;
        const reason = event?.reason;
        const wasClean = event?.wasClean;
        RealtimeDiagLog(`[GeminiRealtimeClient] Transport closed: code=${code} reason=${reason} wasClean=${wasClean}`);
        if (this.currentState === 'error' || this.currentState === 'closed') {
            return;
        }
        if (code === REALTIME_RELAY_TIME_LIMIT_CLOSE_CODE) {
            // The relay session reached its time limit: it is gone, so a resume could only fail. End with its own code.
            this.emitError({
                Message: `Gemini Live session reached its time limit (${code}): ${reason || 'no reason given'}`,
                Code: REALTIME_CLIENT_TIME_LIMIT_ERROR_CODE,
                Fatal: true,
            });
            this.setState('error');
            return;
        }
        if (this.canRecoverConnection()) {
            void this.TriggerReconnect('connection-lost');
            return;
        }
        const isAbnormal = (code !== undefined && code !== 0 && code !== 1000 && code !== 1005) || (wasClean === false && code !== 1000 && code !== 0 && code !== 1005 && code !== undefined);
        if (isAbnormal) {
            this.emitError({
                Message: `Gemini Live connection closed (${code}): ${reason || 'unexpected disconnect'}`,
                Fatal: true,
            });
            this.setState('error');
            return;
        }
        this.setState('closed');
    }

    // ── Inbound message translation ────────────────────────────────────────────

    /**
     * Entry point for every inbound {@link LiveServerMessage}; fans out to per-concern
     * handlers, including `usageMetadata` → {@link emitUsage}.
     */
    private handleServerMessage(message: LiveServerMessage): void {
        this.checkInteractionStatus(message);

        // Session continuity (F7). `resumable: false` (mid-turn, mid-tool-call) arrives with no
        // handle; an update without the flag is treated as resumable.
        if (message.sessionResumptionUpdate) {
            const update = message.sessionResumptionUpdate;
            this.RecordResumptionHandle(update.newHandle, update.resumable !== false);
        }
        if (message.goAway) {
            const timeLeftMs = ParseDurationToMs(message.goAway.timeLeft);
            if (this.canRecoverConnection(true)) {
                this.NotifyConnectionEnding(timeLeftMs);
            }
        }

        if (message.serverContent) {
            this.handleServerContent(message.serverContent);
        }
        if (message.toolCall) {
            this.handleToolCallFrame(message.toolCall.functionCalls);
        }
        if (message.usageMetadata) {
            this.handleUsageMetadata(message.usageMetadata);
        }
    }

    protected override onReconnecting(reason: RealtimeReconnectReason): void {
        RealtimeDiagLog(`[GeminiRealtimeClient] Resuming the session on a new connection (${reason})`);
        this.connectionReady = false;
        this.currentState = 'connecting';
        // The hold belongs to the connection being left. The user's words transcribed so far go into conversation memory
        // now, before the controller builds the seed: their turn never completes on the new connection.
        this.clearUnansweredSpeech();
        this.finalizeUserTranscript();
        super.onReconnecting(reason);
    }

    /**
     * A planned move's attempt failed and the old connection is still the one in use: the call goes on there until the
     * next attempt. Input flows again (the mic audio held during the attempt goes out first, then queued sends), and
     * the state the move replaced is reported again. Held audio that carried the user's voice holds the next attempt
     * as live speech does ({@link noteUnansweredSpeech}): the old connection has not answered those words yet. `false`
     * when the attempt tore the old connection down (a relay session closes its tunnel before a seeded reopen) or the
     * session has ended.
     */
    protected override ResumeOnOldConnection(): boolean {
        if (!this.session || this.currentConnection === 0 || this.currentState === 'closed' || this.currentState === 'error') {
            return false;
        }
        this.connectionReady = true;
        const restore = this.StateToRestoreOnOldConnection;
        if (restore) {
            this.setState(restore);
        }
        if (this.sendHeldMicAudio()) {
            this.noteUnansweredSpeech();
        }
        this.releaseHeldBatchCommitAfterMove();
        this.flushQueuedSends();
        return true;
    }

    /**
     * Re-establishes the underlying Gemini Live WebSocket mid-call via `BaseRealtimeClient.reconnectController`
     * (proactive connection-duration timer, `goAway`, unexpected close, or Attempt 2 seed fallback).
     *
     * - Preserves `sessionResumption` only when present on the initial connect config or when `handle` is set
     *   (never adding `sessionResumption: {}` on ZDR sessions that omitted it).
     * - On a relay session falling back to history seeding (`!handle && target.Transport === 'relay'`), closes the
     *   old tunnel first, awaits its close callback, requests `context.RefreshCredential({ AllowFreshReopen: true })`
     *   so the relay resets `FreshOpened` once `ExpiresAtListeners.size === 0`, and seeds via
     *   `RenderRealtimeMemorySeedAsContextNote`.
     */
    protected override async Reconnect(context: RealtimeClientReconnectContext): Promise<void> {
        const target = this.connectTarget;
        if (!target) {
            throw new Error('there is no Gemini Live session to reconnect');
        }
        this.connectionReady = false;
        const handle = context.UseNativeResumption && context.ResumptionHandle ? context.ResumptionHandle : undefined;

        let refreshedRelayUrl = context.Credential.RelayUrl || target.RelayUrl;
        if (!handle && target.Transport === 'relay') {
            const prevClosed = this.currentClosedPromise;
            this.currentClosedPromise = null;
            this.currentConnection = 0;
            if (this.session) {
                GeminiRealtimeClient.closeQuietly(this.session);
                this.session = null;
            }
            if (prevClosed) {
                await prevClosed;
            }
            const freshRelayCred = await context.RefreshCredential({ AllowFreshReopen: true });
            if (freshRelayCred.RelayUrl) {
                refreshedRelayUrl = freshRelayCred.RelayUrl;
            }
        }

        const refreshedToken = context.Credential.EphemeralToken || target.EphemeralToken;
        const existingResumption = target.Config.sessionResumption;
        let nextConfig: LiveConnectConfig;
        if (handle) {
            nextConfig = {
                ...target.Config,
                sessionResumption: { ...existingResumption, handle },
            };
        } else if (existingResumption !== undefined) {
            const { handle: _omitted, ...withoutHandle } = existingResumption;
            nextConfig = {
                ...target.Config,
                sessionResumption: withoutHandle,
            };
        } else {
            nextConfig = { ...target.Config };
        }

        const reconnectTarget: GeminiConnectTarget = {
            ...target,
            EphemeralToken: refreshedToken,
            ...(refreshedRelayUrl ? { RelayUrl: refreshedRelayUrl } : {}),
            Config: nextConfig,
        };
        const opened = await this.openConnection(reconnectTarget);
        const onAbort = () => {
            GeminiRealtimeClient.closeQuietly(opened.Session);
        };
        if (context.Signal.aborted) {
            onAbort();
            throw new Error('GeminiRealtimeClient: reconnect attempt aborted');
        }
        context.Signal.addEventListener('abort', onAbort, { once: true });
        try {
            await GeminiRealtimeClient.awaitSetup(opened);
        } finally {
            context.Signal.removeEventListener('abort', onAbort);
        }
        if (context.Abandoned || this.connectTarget !== target) {
            GeminiRealtimeClient.closeQuietly(opened.Session);
            throw new Error('GeminiRealtimeClient: reconnect attempt abandoned');
        }
        const previous = this.session;
        this.useConnection(opened);
        this.connectTarget = reconnectTarget;
        if (previous) {
            GeminiRealtimeClient.closeQuietly(previous);
        }
        if (!handle) {
            // Marked only once the seeded connection is in use: after a failed attempt the call can go back to the old
            // connection (ResumeOnOldConnection), where these calls still take a normal function response.
            for (const callID of this.pendingToolCallNames.keys()) {
                this.callsFromBeforeReseed.add(callID);
            }
            // The new connection never asked for these calls: their late results each start a reply, so none skips the wait.
            this.closeBlockingBatch();
        }
        if (!handle && context.ConversationSeed && context.ConversationSeed.Entries.length > 0) {
            // Gemini Live 1 and the relay accept only user turns. Preserve both speakers in a single labeled note.
            if (target.Transport === 'relay' || this.userOnlyHistory) {
                const note = RenderRealtimeMemorySeedAsContextNote(context.ConversationSeed);
                if (note) {
                    this.session?.sendClientContent({
                        turns: [{ role: 'user', parts: [{ text: note }] }],
                        turnComplete: false,
                    });
                    this.openClientTurn = true;
                }
            } else {
                const seedTurns = RenderRealtimeMemorySeed(context.ConversationSeed);
                if (seedTurns.length > 0) {
                    const turns: Content[] = seedTurns.map((t) => ({
                        role: t.Role,
                        parts: t.Texts.map((text) => ({ text })),
                    }));
                    this.session?.sendClientContent({ turns, turnComplete: false });
                    this.openClientTurn = true;
                }
            }
        }
        this.handleResumed();
    }

    /**
     * Opens a connection through {@link connectLiveSession}. Its callbacks act only while it is the
     * connection in use, so events from one that was replaced, closed, or is still opening are
     * dropped; its `setupComplete`, and a close or error before it, settle its {@link GeminiOpenedConnection.Setup}
     * whether or not it is in use yet. It becomes the connection in use through {@link useConnection},
     * which lets the old connection keep delivering events while a planned move is in progress.
     */
    private async openConnection(target: GeminiConnectTarget): Promise<GeminiOpenedConnection> {
        const number = ++this.issuedConnections;
        const isCurrent = (): boolean => number === this.currentConnection;
        const setup = new RealtimeConnectionSetup();
        let markClosed!: () => void;
        const closed = new Promise<void>((resolve) => {
            markClosed = resolve;
        });
        const session = await this.connectLiveSession({
            ...target,
            OnMessage: (message) => {
                if (message.setupComplete) {
                    setup.Confirm();
                }
                if (isCurrent()) {
                    this.handleServerMessage(message);
                }
            },
            OnError: (event) => {
                setup.Fail(new Error(`Gemini Live connection failed before confirming its setup: ${GeminiRealtimeClient.transportErrorDetail(event)}`));
                if (isCurrent()) {
                    this.handleTransportError(event);
                }
            },
            OnClose: (event) => {
                markClosed();
                setup.Fail(new Error(`Gemini Live closed the connection before confirming its setup (${event?.code}): ${event?.reason || 'no reason given'}`));
                if (isCurrent()) {
                    this.handleTransportClose(event);
                }
            },
        });
        return { Session: session, ConnectionNumber: number, Setup: setup, Closed: closed };
    }

    /** Waits for Google to confirm a new connection's setup. On failure the connection is closed and the error rethrown. */
    private static async awaitSetup(opened: GeminiOpenedConnection): Promise<void> {
        try {
            await opened.Setup.Wait();
        } catch (error) {
            GeminiRealtimeClient.closeQuietly(opened.Session);
            throw error;
        }
    }

    /** What a websocket error event says went wrong. */
    private static transportErrorDetail(event: ErrorEvent): string {
        return event.message || (event.error instanceof Error ? event.error.message : String(event.error ?? 'unknown'));
    }

    /** Makes an opened connection the one in use. */
    private useConnection(opened: GeminiOpenedConnection): void {
        this.session = opened.Session;
        this.currentConnection = opened.ConnectionNumber;
        this.currentClosedPromise = opened.Closed;
    }

    /**
     * The session continues on a new connection, whose setup Google has confirmed. A turn cut off
     * by a drop or the deadline never completes there, so the turn state is reset (its partial
     * transcripts are emitted as final). The mic audio held during the move goes out, then the
     * sends queued behind it. An avatar's video plays out what arrived of that turn and holds its
     * last frame.
     */
    private handleResumed(): void {
        this.hasResumedOnce = true;
        this.videoCapActive = false;
        this.avatarOutput?.Resumed();
        this.emitAvatarVideoSeconds();
        this.finalizeUserTranscript();
        this.finalizeAssistantTranscript();
        this.responseActive = false;
        this.interactionInProgress = false;
        this.activeResponseKind = 'normal';
        this.clearSafetyBackstop();
        this.endTurn();
        this.connectionReady = true;
        this.setState('listening');
        this.sendHeldMicAudio();
        this.releaseHeldBatchCommitAfterMove();
        this.flushQueuedSends();
    }

    /** Every resume attempt failed: the session ends with a fatal error. */
    protected override onReconnectFailed(error: Error, code?: RealtimeReconnectFailureCode): void {
        if (this.currentState === 'closed' || this.currentState === 'error') {
            return;
        }
        this.emitError({
            Message: `Gemini Live connection was lost and could not be resumed: ${error.message}`,
            ...(code ? { Code: code } : {}),
            Fatal: true,
        });
        this.setState('error');
    }

    /** Closes a socket the session no longer uses; it may already be closed. */
    private static closeQuietly(session: GeminiLiveClientSession): void {
        try {
            session.close();
        } catch (err) {
            RealtimeDiagLog(`[GeminiRealtimeClient] Closing a replaced connection failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }


    /**
     * Inspects inbound frames for the untyped `interaction_status` / `interactionStatus` wire field
     * documented for Gemini Live Extended Thinking (V3). Narrowed via null-safe object/string helpers.
     */
    private checkInteractionStatus(message: LiveServerMessage): void {
        const msgObj = GeminiRealtimeClient.readObject(message);
        const contentObj = GeminiRealtimeClient.readObject(message.serverContent);
        const rawStatus =
            GeminiRealtimeClient.readString(msgObj?.['interaction_status']) ??
            GeminiRealtimeClient.readString(msgObj?.['interactionStatus']) ??
            GeminiRealtimeClient.readString(contentObj?.['interaction_status']) ??
            GeminiRealtimeClient.readString(contentObj?.['interactionStatus']);

        if (!rawStatus) {
            return;
        }

        const status = rawStatus.toUpperCase();
        if (status === 'IN_PROGRESS') {
            this.interactionInProgress = true;
            this.responseActive = true;
            if (this.idleSignal === 'interactionStatus') {
                // The turn ends at the true IDLE (handleIdleTerminal), so the status that opens it counts only here.
                this.markTurnOpen();
                this.scheduleSafetyBackstop();
            }
        } else if (status === 'IDLE') {
            if (this.idleSignal === 'interactionStatus') {
                this.clearSafetyBackstop();
                this.handleIdleTerminal();
            } else {
                this.interactionInProgress = false;
            }
        }
    }

    /**
     * Emits a usage update from a server message's `usageMetadata`.
     *
     * **Delta-vs-cumulative (verified against the `@google/genai` SDK types):** `UsageMetadata`
     * documents `promptTokenCount` as "Number of tokens in the prompt" and `responseTokenCount`
     * as "Total number of tokens across all the generated response candidates" — i.e. PER-RESPONSE
     * counts for the turn this message reports, NOT a session-cumulative running total. Each
     * emission is therefore already a delta, matching the `OnUsage` contract — and matching how
     * the server-bridged `GeminiRealtime` driver forwards the same payload to `IRealtimeSession.OnUsage`.
     */
    private handleUsageMetadata(usageMetadata: NonNullable<LiveServerMessage['usageMetadata']>): void {
        let inputDetails = GeminiRealtimeClient.modalityTokens(usageMetadata.promptTokensDetails);
        // Cache hits are already included in the prompt count, including any cached audio.
        const cachedAudio = GeminiRealtimeClient.modalityTokens(usageMetadata.cacheTokensDetails)?.AudioTokens;
        if (typeof usageMetadata.cachedContentTokenCount === 'number') {
            inputDetails = { ...inputDetails, CachedTokens: usageMetadata.cachedContentTokenCount };
        }
        if (cachedAudio !== undefined) {
            inputDetails = { ...inputDetails, CachedAudioTokens: cachedAudio };
        }
        // The response side: TEXT and AUDIO, and VIDEO for a generated avatar (when Google reports it).
        const outputDetails = GeminiRealtimeClient.modalityTokens(usageMetadata.responseTokensDetails);
        /**
         * Cost Attribution Note (F6 & Reviewer Item 29):
         * Inbound video frames are sent as individual JPEG images (V5) and billed on the video pricing tier
         * ($0.002 / min, or $1.00 / 1M tokens). The Gemini Live API reports token consumption via
         * usageMetadata.promptTokensDetails partitioned into AUDIO, TEXT, and IMAGE (where video frame tokens
         * are accounted under IMAGE).
         *
         * We expose two candidate cost and telemetry signals:
         * 1. Authoritative Vendor Signal: InputTokenDetails.ImageTokens from promptTokensDetails represents
         *    the actual token consumption billed by the Google inference provider.
         * 2. Track-Level Video Telemetry: VideoFrames (cumulative frames sent) and VideoSeconds (cumulative
         *    active video duration) client-side counters provide fine-grained telemetry and rate attribution.
         *
         * Logging both signals enables operational drift detection: divergence between client-sent VideoFrames
         * and provider-received ImageTokens immediately surfaces frame drops or network throttling in production.
         */
        if (this.videoFramesSent > 0) {
            inputDetails = { ...inputDetails, VideoFrames: this.videoFramesSent, VideoSeconds: this.VideoSeconds };
        }
        this.emitUsage({
            InputTokens: typeof usageMetadata.promptTokenCount === 'number' ? usageMetadata.promptTokenCount : undefined,
            OutputTokens: typeof usageMetadata.responseTokenCount === 'number' ? usageMetadata.responseTokenCount : undefined,
            ...(inputDetails ? { InputTokenDetails: inputDetails } : {}),
            ...(outputDetails ? { OutputTokenDetails: outputDetails } : {}),
            ...(this.videoFramesSent > 0 ? {
                VideoFrames: this.videoFramesSent,
                VideoSeconds: this.VideoSeconds,
            } : {}),
            Raw: usageMetadata,
        });
    }

    /**
     * Gemini's per-modality token counts (`promptTokensDetails` or `responseTokensDetails`) as a detail block: TEXT,
     * AUDIO, IMAGE and VIDEO. `undefined` when Gemini sent no count for a modality it names.
     */
    private static modalityTokens(details: ModalityTokenCount[] | undefined): RealtimeUsageModalityDetail | undefined {
        if (!Array.isArray(details)) {
            return undefined;
        }
        let block: RealtimeUsageModalityDetail | undefined;
        for (const detail of details) {
            const field = GEMINI_MODALITY_TOKEN_FIELDS[String(detail.modality ?? '').toUpperCase()];
            if (field && typeof detail.tokenCount === 'number') {
                block = block ?? {};
                block[field] = (block[field] ?? 0) + detail.tokenCount;
            }
        }
        return block;
    }

    /**
     * Emits the avatar video generated since the last emission as an update of its own
     * (`OutputTokenDetails.VideoSeconds`, an amount): called where a turn's counting ends (generation complete,
     * turn complete, resumed; an interrupted turn ends at its turn complete) and before the avatar output is
     * disposed, so every second is emitted once, whenever Google's `usageMetadata` arrives.
     */
    private emitAvatarVideoSeconds(): void {
        const seconds = this.avatarOutput?.TakeVideoSeconds() ?? 0;
        if (seconds > 0) {
            this.emitUsage({ OutputTokenDetails: { VideoSeconds: seconds } });
        }
    }

    /**
     * Translates one {@link LiveServerContent} frame in provider-documented signal order. What the frame carries opens
     * the turn before its `turnComplete` ends it.
     */
    private handleServerContent(content: LiveServerContent): void {
        if (this.contentOpensTurn(content)) {
            this.markTurnOpen();
        }
        if (this.avatarOutput && GeminiRealtimeClient.hasText(content.outputTranscription)) {
            // The model speaks: the avatar's video is its answer's from here, this message's parts included.
            this.avatarOutput.AnswerStarted();
        }
        if (content.interrupted) {
            this.handleInterruption();
        }
        if (content.modelTurn) {
            this.handleModelMedia(content.modelTurn);
            this.handleModelThoughts(content.modelTurn);
        }
        if (content.inputTranscription) {
            this.handleUserTranscription(content.inputTranscription);
        }
        if (content.outputTranscription) {
            this.handleAssistantTranscription(content.outputTranscription);
        }
        if (content.generationComplete) {
            this.handleGenerationComplete();
        }
        if (content.turnComplete) {
            this.handleTurnComplete();
        }
    }

    /**
     * generationComplete: indicates the model has finished generating all tokens for the turn.
     * Playout may still be active (the delay between generationComplete and turnComplete).
     *
     * Per Reviewer Item 20: Draining the queue happens on turnComplete or true IDLE, not prematurely
     * on generationComplete. We set responseActive = false so busy state reflects token completion.
     * An avatar's video gets its end of turn here: playback runs to the true end and holds the
     * last frame.
     */
    private handleGenerationComplete(): void {
        this.avatarOutput?.GenerationComplete();
        this.emitAvatarVideoSeconds();
        if (this.idleSignal === 'turnComplete') {
            this.responseActive = false;
        }
    }

    /**
     * Barge-in: the provider stopped generating because the user spoke. Flush every scheduled
     * playout source (per the Live API contract, `interrupted` is the signal to empty the
     * client's audio queue), surface the TRUE barge-in to the host (Gemini only emits
     * `interrupted` when user input actually cut off in-flight generation — no extra gating
     * needed), and give the floor back. The interrupted turn's accumulated transcript is
     * kept — the following `turnComplete` finalizes what WAS spoken. In an avatar session the
     * video stops too, and the turn's late parts are dropped until its `turnComplete`.
     */
    private handleInterruption(): void {
        this.playback?.Flush();
        this.avatarOutput?.Interrupted();
        this.finalizeThoughtTranscript();
        this.emitInterruption();
        this.setState('listening');
    }

    /**
     * Plays inline model parts. In an avatar session the avatar output routes each part to the
     * video, to the PCM playback or nowhere; only the answer's parts mark generation started
     * (and the turn open): the idle video between answers plays without making the agent
     * speaking or busy. Otherwise base64 PCM16 @ 24 kHz parts go to the playout queue.
     */
    private handleModelMedia(modelTurn: Content): void {
        if (!modelTurn.parts) {
            return;
        }
        for (const part of modelTurn.parts) {
            if (part.thought) {
                continue; // Thoughts are reasoning summaries, never spoken audio
            }
            if (this.IsListenOnly && typeof part.text === 'string' && part.text.length > 0) {
                this.markGenerationStarted();
                this.pendingAssistantText += part.text;
                this.emitTranscript({
                    Role: 'Assistant',
                    Text: part.text,
                    IsFinal: false,
                    Kind: this.activeResponseKind,
                });
                continue;
            }
            const inline = part.inlineData;
            if (!inline?.data) {
                continue;
            }
            if (this.IsListenOnly) {
                // Listen-only sessions discard audio output frames silently (no playback, no speaking state).
                this.markGenerationStarted();
                continue;
            }
            if (this.avatarOutput) {
                if (this.avatarOutput.Accept(inline.mimeType, Base64ToArrayBuffer(inline.data)) === 'answer') {
                    this.markTurnOpen();
                    this.markGenerationStarted();
                }
                continue;
            }
            // A part that names a non-PCM type (e.g. video/mp4 avatar frames) must never reach PCM
            // playback, where it would play as noise. A part with no type plays, as it always has.
            if (inline.mimeType && !IsPcmAudioMimeType(inline.mimeType)) {
                this.reportDroppedOutput(inline.mimeType);
                continue;
            }
            this.markGenerationStarted();
            this.playback?.Enqueue(Base64ToArrayBuffer(inline.data));
        }
    }

    /** Reports each MIME type of dropped model output once per session, not once per part. */
    private reportDroppedOutput(mimeType: string): void {
        if (this.droppedOutputTypes.has(mimeType)) {
            return;
        }
        this.droppedOutputTypes.add(mimeType);
        console.warn(`[GeminiRealtimeClient] Dropped model output of type ${mimeType}: only PCM audio is played on this session.`);
    }

    /**
     * Extracts thought parts (`part.thought === true`) from model turns and emits them
     * as narration transcript deltas (`Kind: 'narration'`). Thought summaries are reasoning
     * notes, never synthesized as assistant speech.
     */
    private handleModelThoughts(modelTurn: Content): void {
        if (!modelTurn.parts) {
            return;
        }
        for (const part of modelTurn.parts) {
            if (part.thought && part.text) {
                if (this.tracksBlockingBatch && this.assistantSafetyBackstopTimer) {
                    // The model is working on the reply, not silent: the no-output backstop starts again.
                    this.scheduleSafetyBackstop(GeminiRealtimeClient.BLOCKING_TOOL_REPLY_BACKSTOP_MS);
                }
                this.pendingThoughtText += part.text;
                this.emitTranscript({
                    Role: 'Assistant',
                    Text: part.text,
                    IsFinal: false,
                    Kind: 'narration',
                    IsThought: true,
                });
            }
        }
    }

    /**
     * User transcription: each frame's `text` is an incremental DELTA (emitted with
     * `IsFinal: false`); the accumulated turn text is finalized on the `finished` flag — or,
     * because the user's turn is over once the model starts answering, by
     * {@link markGenerationStarted} or {@link handleToolCallFrame}.
     */
    private handleUserTranscription(transcription: Transcription): void {
        if (transcription.text) {
            this.pendingUserText += transcription.text;
            this.emitTranscript({ Role: 'User', Text: transcription.text, IsFinal: false, Kind: 'normal' });
        }
        if (transcription.finished) {
            this.finalizeUserTranscript();
        }
    }

    /**
     * Assistant transcription: deltas accumulate (like the OpenAI driver) and are emitted with
     * the ACTIVE response kind so narration turns are tagged correctly; the turn finalizes on
     * the `finished` flag, with {@link handleTurnComplete} as the fallback.
     */
    private handleAssistantTranscription(transcription: Transcription): void {
        this.markGenerationStarted();
        if (transcription.text) {
            this.pendingAssistantText += transcription.text;
            this.emitTranscript({
                Role: 'Assistant',
                Text: transcription.text,
                IsFinal: false,
                Kind: this.activeResponseKind,
            });
        }
        if (transcription.finished) {
            this.finalizeAssistantTranscript();
        }
    }

    /**
     * Surfaces the model's tool calls to the host and caches each callID→name for
     * {@link SendToolResult}.
     *
     * In synchronous BLOCKING mode (e.g. 3.1 preview), the model yields the floor pending
     * the tool result: `responseActive` is cleared so the tool response can take the floor,
     * and the client silently leaves 'speaking'.
     *
     * In asynchronous NON_BLOCKING mode (Extended Thinking and 3.8 default), the model keeps
     * generating and reasoning in the background. We must NOT set `responseActive = false`,
     * as the model is not idle and still generating. The tool batch barrier tracks the call.
     */
    private handleToolCallFrame(functionCalls: FunctionCall[] | undefined): void {
        if (!functionCalls || functionCalls.length === 0) {
            return;
        }
        // Finalize any pending user transcript before emitting tool calls, since the model's
        // reply has started with a tool call (without calling markGenerationStarted(), which
        // would flip responseActive and break blocking-mode floor release).
        this.finalizeUserTranscript();
        // The answer stops at the call: the avatar's video until the model speaks again is idle.
        this.avatarOutput?.ToolCalled();
        if (!this.isNonBlocking) {
            if (this.currentState === 'speaking') {
                this.currentState = 'connected';
            }
            // A frame that joins a started batch leaves the client busy: the reply is still next once the batch is
            // complete, so a note must not go out between the batch's results.
            if (!this.blockingBatchInProgress) {
                this.responseActive = false;
            }
        }
        if (this.tracksBlockingBatch) {
            // Before any call is emitted: a host that answers synchronously finds the whole batch owed.
            this.openBlockingBatch(functionCalls.map((call) => call.id ?? ''));
        }
        for (const call of functionCalls) {
            const callID = call.id ?? '';
            const toolName = call.name ?? '';
            this.pendingToolCallNames.set(callID, toolName);
            this.toolBatchBarrier.TrackPendingCall(callID, () => {
                this.handleToolBatchTimeout();
            });
            // A pending call keeps its turn open until its result goes out (see IsTurnOpen).
            this.markTurnOpen();
            this.emitToolCall({ CallID: callID, ToolName: toolName, ArgumentsJson: JSON.stringify(call.args ?? {}) });
        }
    }

    /**
     * Turn boundary: finalize any un-finished assistant transcript.
     * Under 'turnComplete' idle signal, end the turn (see {@link IsTurnOpen}), release the busy
     * lock, reset response kind, drain queued sends, and return the floor to the user.
     * Under 'interactionStatus' (Extended Thinking), turnComplete does NOT indicate idle:
     * background reasoning or async tool calls may still be in flight, so the turn, the busy lock
     * and queued sends remain held until the true IDLE signal lands.
     */
    private handleTurnComplete(): void {
        this.avatarOutput?.TurnComplete();
        this.emitAvatarVideoSeconds();
        this.finalizeAssistantTranscript();
        this.finalizeThoughtTranscript();
        if (this.idleSignal === 'turnComplete') {
            this.clearSafetyBackstop();
            // Before the drain: a queued send that starts a new turn opens it again.
            this.endTurnUnlessToolCallPending();
            this.responseActive = false;
            this.activeResponseKind = 'normal';
            if (this.openClientTurn && this.toolResponseAwaitsCommit) {
                this.session?.sendClientContent({ turnComplete: true });
            }
            this.openClientTurn = false; // the completed generation consumed any open client content
            this.toolResponseAwaitsCommit = false;
            this.blockingBatchCommitHeld = false;
            this.flushQueuedSends();
            if (this.currentState === 'speaking') {
                this.setState('listening');
            }
        } else {
            // Extended Thinking: turn complete within active interaction — re-arm liveness guard
            this.scheduleSafetyBackstop();
        }
    }

    /**
     * Reached when the server emits true IDLE (interactionStatus) or the safety backstop fires.
     * Ends the turn (see {@link IsTurnOpen}), releases busy state, commits any deferred open client
     * turns without cutting off generation, drains queued sends, and returns the floor.
     */
    private handleIdleTerminal(): void {
        this.clearSafetyBackstop();
        this.endTurnUnlessToolCallPending();
        this.interactionInProgress = false;
        this.responseActive = false;
        // The interaction is over, so its reply is final now, under the kind it was requested with:
        // IDLE can arrive in the same frame as `turnComplete`, and is handled first, so resetting the
        // kind before finalizing would turn a narration reply into a normal, persisted turn.
        this.finalizeAssistantTranscript();
        this.activeResponseKind = 'normal';
        this.finalizeThoughtTranscript();
        // While the session moves to a new connection a held batch commit stays held, and the move's completion sends
        // it (releaseHeldBatchCommitAfterMove). The NON_BLOCKING commit (toolResponseAwaitsCommit) keeps its behaviour.
        const keepBatchCommitForMove = this.blockingBatchCommitHeld && this.openClientTurn && !this.connectionReady;
        if (!keepBatchCommitForMove) {
            if (this.openClientTurn && (this.toolResponseAwaitsCommit || this.blockingBatchCommitHeld)) {
                this.session?.sendClientContent({ turnComplete: true });
            }
            this.openClientTurn = false;
            this.toolResponseAwaitsCommit = false;
            this.blockingBatchCommitHeld = false;
        }
        this.flushQueuedSends();
        if (this.currentState === 'speaking' && !this.IsAudioPlaying) {
            this.setState('listening');
        }
    }

    /**
     * First model output of a turn (audio part, transcription delta, or a part of an avatar's
     * answer): the user's turn is over (finalize their pending transcript), the model is busy,
     * and the client is audibly / imminently `'speaking'`.
     */
    private markGenerationStarted(): void {
        this.finalizeUserTranscript();
        this.responseActive = true;
        if (this.idleSignal === 'interactionStatus') {
            this.interactionInProgress = true;
            this.scheduleSafetyBackstop();
        } else {
            this.clearSafetyBackstop(); // the reply to a blocking batch has started
        }
        if (!this.IsListenOnly && this.currentState !== 'speaking') {
            this.setState('speaking');
        }
    }

    /** Emits the accumulated user turn as final (if non-empty) and clears the accumulator. */
    private finalizeUserTranscript(): void {
        const text = this.pendingUserText;
        this.pendingUserText = '';
        if (text.trim().length > 0) {
            this.emitTranscript({ Role: 'User', Text: text, IsFinal: true, Kind: 'normal' });
        }
    }

    /** Emits the accumulated assistant turn as final (if non-empty), tagged with its kind. */
    private finalizeAssistantTranscript(): void {
        const text = this.pendingAssistantText;
        this.pendingAssistantText = '';
        if (text.trim().length > 0) {
            this.emitTranscript({ Role: 'Assistant', Text: text, IsFinal: true, Kind: this.activeResponseKind });
        }
    }

    /** Emits the accumulated thought turn as final (if non-empty) with Kind: 'narration' and IsThought: true. */
    private finalizeThoughtTranscript(): void {
        const text = this.pendingThoughtText;
        this.pendingThoughtText = '';
        if (text.trim().length > 0) {
            this.emitTranscript({ Role: 'Assistant', Text: text, IsFinal: true, Kind: 'narration', IsThought: true });
        }
    }

    // ── Turn tracking (see IsTurnOpen) ─────────────────────────────────────────

    /**
     * Whether a server content message is a sign of a turn: the user's or the model's transcribed
     * words, a thought, or (in a session without an avatar) the model's audio. An avatar's video
     * never is: Vertex AI streams it between turns too.
     */
    private contentOpensTurn(content: LiveServerContent): boolean {
        if (GeminiRealtimeClient.hasText(content.inputTranscription) || GeminiRealtimeClient.hasText(content.outputTranscription)) {
            return true;
        }
        return (content.modelTurn?.parts ?? []).some((part) => this.partOpensTurn(part));
    }

    /**
     * Whether a model part is a sign of a turn: a thought, or audio (as this client plays it) in a session without an
     * avatar. In an avatar session, a voice part opens the turn once it plays ({@link handleModelMedia}).
     */
    private partOpensTurn(part: Part): boolean {
        if (part.thought) {
            return !!part.text;
        }
        const inline = part.inlineData;
        return !this.avatarOutput && !!inline?.data && (!inline.mimeType || IsPcmAudioMimeType(inline.mimeType));
    }

    /** Whether a transcription frame carries words (whitespace alone does not count). */
    private static hasText(transcription: Transcription | undefined): boolean {
        return (transcription?.text?.trim().length ?? 0) > 0;
    }

    /** A turn started or continued: a planned move waits until it ends. */
    private markTurnOpen(): void {
        this.turnOpen = true;
        this.turnEndAwaitsToolResults = false;
        this.reconnectController.TurnStarted();
        // The open turn holds a move from here; speech after this starts a hold of its own.
        this.clearUnansweredSpeech();
    }

    /** The turn's `turnComplete` (or true idle): it ends now, or once the results of the tool calls still pending go out. */
    private endTurnUnlessToolCallPending(): void {
        if (this.pendingToolCallNames.size > 0) {
            this.turnEndAwaitsToolResults = this.turnOpen;
            return;
        }
        this.endTurn();
    }

    /** A tool result went out: a turn whose `turnComplete` waited on the pending calls ends once none is left. */
    private endTurnIfToolResultsIn(expectsReply = true): void {
        if (this.turnEndAwaitsToolResults && this.pendingToolCallNames.size === 0) {
            this.endTurn(expectsReply);
        }
    }

    /** The turn is over: a planned move happens at the next resumable handle Google issues. */
    private endTurn(keepPostToolTurnWait = false): void {
        this.turnOpen = false;
        this.turnEndAwaitsToolResults = false;
        this.reconnectController.TurnEnded(keepPostToolTurnWait);
    }

    protected override isToolResultSilent(outputJson: string): boolean {
        return this.supportsScheduling && super.isToolResultSilent(outputJson);
    }

    // ── Collision-safe send machinery ──────────────────────────────────────────

    /**
     * Runs a send immediately when no turn is in flight; otherwise queues it for the next
     * `turnComplete`. This is Gemini's equivalent of the OpenAI driver's
     * queue-behind-active-response rule — stricter here because ANY client content interrupts
     * in-flight generation on the Live API. Every send also waits while no connection is ready
     * ({@link connectionReady}): during a move it goes out on the new connection.
     *
     * @param send The send.
     * @param waitsForTurn Whether the send waits for a turn in flight (`false` for a non-blocking
     *   tool result, which goes out while the model talks, and for a blocking batch's later results).
     * @param toolCallID The call a tool-result send answers, so {@link drainBlockingBatchResults} can find it.
     */
    private enqueueOrRun(send: () => void, waitsForTurn = true, toolCallID?: string): void {
        if (!this.connectionReady || (waitsForTurn && (this.responseActive || this.IsAudioPlaying))) {
            this.queuedSends.push({ Run: send, ToolCallID: toolCallID });
            if (waitsForTurn && !this.responseActive && this.IsAudioPlaying) {
                this.schedulePlaybackDrainCheck();
            }
            return;
        }
        send();
    }

    /**
     * Drains queued sends in order on a turn boundary, stopping as soon as one starts a new
     * turn (sets {@link responseActive}) or while buffered audio playout is still audible —
     * sending client content mid-playout interrupts Gemini Live. Nothing drains while no
     * connection is ready: {@link handleResumed} drains onto the new one.
     */
    private flushQueuedSends(): void {
        if (!this.connectionReady || this.queuedSends.length === 0) {
            this.clearPlaybackDrainTimer();
            return;
        }
        if (this.responseActive) {
            return;
        }
        if (this.IsAudioPlaying) {
            this.schedulePlaybackDrainCheck();
            return;
        }
        this.clearPlaybackDrainTimer();
        while (!this.responseActive && !this.IsAudioPlaying && this.connectionReady && this.queuedSends.length > 0) {
            const send = this.queuedSends.shift();
            send?.Run();
        }
    }

    private schedulePlaybackDrainCheck(): void {
        if (this.playbackDrainTimer || this.queuedSends.length === 0 || !this.connectionReady) {
            return;
        }
        this.playbackDrainTimer = setTimeout(() => {
            this.playbackDrainTimer = null;
            this.flushQueuedSends();
        }, GeminiRealtimeClient.PLAYBACK_DRAIN_POLL_MS);
    }

    private clearPlaybackDrainTimer(): void {
        if (this.playbackDrainTimer) {
            clearTimeout(this.playbackDrainTimer);
            this.playbackDrainTimer = null;
        }
    }

    private isExplicitInterruptHint(outputJson: string): boolean {
        const parsed = this.parseToolOutput(outputJson);
        const raw = parsed['__mj_scheduling'] ?? parsed['scheduling'];
        if (typeof raw !== 'string') {
            return false;
        }
        const normalized = raw.trim().toUpperCase();
        return normalized === 'INTERRUPT' || normalized === 'INTERRUPTED';
    }

    // ── Blocking tool-call batch (see tracksBlockingBatch) ─────────────────────

    /** A `toolCall` frame: open a batch, or join the open one while its results are still owed. */
    private openBlockingBatch(callIDs: string[]): void {
        this.clearSafetyBackstop();
        this.blockingBatchExpired.clear();
        if (this.blockingBatchOwed.size === 0) {
            this.blockingBatchStarted = false;
        }
        for (const callID of callIDs) {
            this.blockingBatchOwed.add(callID);
        }
    }

    /**
     * Whether a blocking result goes out without waiting for the turn in flight: once the batch's first result
     * went out (and marked the client busy for the reply), the batch's other results do; so does a late result of
     * a batch the barrier expired. Before the first result nothing skips, so a user turn that took the floor first
     * keeps it. A call from before a re-seed never skips: its late result starts a reply of its own.
     */
    private skipsTurnWaitInBatch(callID: string): boolean {
        if (!this.tracksBlockingBatch || this.callsFromBeforeReseed.has(callID)) {
            return false;
        }
        return (this.blockingBatchStarted && this.blockingBatchOwed.has(callID)) || this.blockingBatchExpired.has(callID);
    }

    /**
     * Whether the open batch still owes results other than this call's, so the reply is not next yet. Only OTHER
     * owed calls count: a result the batch does not owe (a duplicate, or a stale result of an expired batch) does not
     * complete it.
     */
    private batchOwesOtherResults(callID: string): boolean {
        return this.blockingBatchOwed.size - (this.blockingBatchOwed.has(callID) ? 1 : 0) > 0;
    }

    /** A started batch still owes results: the reply comes after them, so the client stays busy for it. */
    private get blockingBatchInProgress(): boolean {
        return this.tracksBlockingBatch && this.blockingBatchStarted && this.blockingBatchOwed.size > 0;
    }

    /** A queued send is a batch result that skips the turn wait (see {@link drainBlockingBatchResults}). */
    private isQueuedBatchResult(send: GeminiQueuedSend): boolean {
        return send.ToolCallID !== undefined && this.skipsTurnWaitInBatch(send.ToolCallID);
    }

    /**
     * Whether a batch result other than this call's is still queued and about to be drained (the barrier expired the
     * batch, or results were queued while the session moved): the commit waits for the last of them.
     */
    private batchResultQueuedAfter(callID: string): boolean {
        return this.queuedSends.some((send) => send.ToolCallID !== callID && this.isQueuedBatchResult(send));
    }

    /**
     * A blocking result went out: when the batch still owes results, send the ones already queued (only those,
     * in queue order); when it is complete, arm the no-output backstop for the reply.
     */
    private afterBlockingResult(callID: string): void {
        if (!this.tracksBlockingBatch) {
            return;
        }
        this.blockingBatchExpired.delete(callID);
        if (this.blockingBatchOwed.delete(callID) && this.blockingBatchOwed.size > 0) {
            this.blockingBatchStarted = true;
        }
        this.drainBlockingBatchResults();
        if (this.blockingBatchOwed.size === 0 && this.responseActive) {
            this.scheduleSafetyBackstop(GeminiRealtimeClient.BLOCKING_TOOL_REPLY_BACKSTOP_MS);
        }
    }

    /** Sends the batch's queued results in queue order; every other queued send stays where it is. Re-entrant. */
    private drainBlockingBatchResults(): void {
        while (this.connectionReady) {
            const index = this.queuedSends.findIndex((send) => this.isQueuedBatchResult(send));
            if (index < 0) {
                return;
            }
            const [send] = this.queuedSends.splice(index, 1);
            send.Run();
        }
    }

    /** No batch any more (connect, disconnect, re-seed). */
    private closeBlockingBatch(): void {
        this.blockingBatchOwed.clear();
        this.blockingBatchExpired.clear();
        this.blockingBatchStarted = false;
        this.blockingBatchCommitHeld = false;
    }

    /**
     * Sends a user turn that TRIGGERS generation (`turnComplete: true`), stamping the upcoming
     * turn's kind at send time and eagerly marking the model busy. `emitSpeaking` mirrors the
     * OpenAI driver: typed-text / tool-result replies reflect `'speaking'` immediately;
     * narration waits for the first model output.
     */
    private sendTriggeringUserTurn(text: string, kind: 'normal' | 'narration', emitSpeaking: boolean): void {
        const session = this.session;
        if (!session) {
            return;
        }
        // REALTIME text, not clientContent: native-audio Live models only honor clientContent
        // for history seeding — a mid-call `turnComplete: true` user turn lands in history but
        // does NOT start generation (the model stays silent until the user's next spoken turn
        // commits via VAD). `sendRealtimeInput({ text })` is the documented in-conversation
        // text path and triggers an immediate response on every Live model generation.
        // NOTE: realtime text does NOT commit an open clientContent turn (context notes), so
        // `openClientTurn` is left as-is — the model `turnComplete` that follows clears it.
        session.sendRealtimeInput({ text });
        this.responseActive = true;
        this.markTurnOpen();
        if (this.idleSignal === 'interactionStatus') {
            this.interactionInProgress = true;
            this.scheduleSafetyBackstop();
        } else {
            this.clearSafetyBackstop(); // a new user turn: its own turnComplete releases it
        }
        this.activeResponseKind = kind;
        if (emitSpeaking) {
            this.setState('speaking');
        }
    }

    /**
     * Sends the tool response (Gemini continues the turn with it) and marks the model busy.
     *
     * In BLOCKING mode (legacy 3.1), if context notes have left a client content turn open
     * ({@link openClientTurn}), the tool response alone does NOT start generation — the Live API
     * holds for more client input until the turn is committed. The empty-turn commit
     * (`sendClientContent({ turnComplete: true })`) releases generation.
     *
     * In NON_BLOCKING mode (Extended Thinking and 3.8 default), setting `turnComplete: true`
     * unconditionally interrupts active model generation mid-sentence. We must NOT commit
     * openClientTurn here; it is deferred until true IDLE (or a subsequent user turn commit).
     */
    /**
     * Extracts scheduling hints (`__mj_scheduling` or legacy `scheduling`) from the tool output,
     * strips both keys so they do not leak into the model's response payload, resolves the scheduling
     * directive accepting both 'INTERRUPT' and 'INTERRUPTED', and warns on unrecognized values or
     * unsupported models (delegates normalization to Core `ExtractToolSchedulingHint`).
     */
    private resolveFunctionScheduling(
        parsed: Record<string, unknown>,
        toolName: string
    ): FunctionResponseScheduling | undefined {
        const hint = ExtractToolSchedulingHint(parsed, toolName, 'GeminiRealtimeClient');
        if (!hint) {
            return undefined;
        }

        const schedStr = hint === 'silent' ? 'SILENT' : hint === 'whenIdle' ? 'WHEN_IDLE' : 'INTERRUPT';
        if (!this.supportsScheduling) {
            console.warn(
                `[GeminiRealtimeClient] Dropping scheduling hint "${schedStr}" for tool "${toolName}": ` +
                `function response scheduling is not supported by this session's model at its thinking level.`
            );
            return undefined;
        }

        switch (hint) {
            case 'silent':
                return FunctionResponseScheduling.SILENT;
            case 'whenIdle':
                return FunctionResponseScheduling.WHEN_IDLE;
            case 'interrupt':
                return FunctionResponseScheduling.INTERRUPT;
        }
    }

    private sendToolResponseTurn(callID: string, name: string, outputJson: string): void {
        const session = this.session;
        if (!session) {
            return;
        }
        this.toolBatchBarrier.RecordResult(callID);
        if (this.callsFromBeforeReseed.delete(callID)) {
            session.sendRealtimeInput({
                text: RenderLateToolResultNote(name || callID, outputJson),
            });
            if (!this.isNonBlocking) {
                this.responseActive = true;
                this.activeResponseKind = 'normal';
                this.setState('speaking');
            }
            this.pendingToolCallNames.delete(callID);
            this.endTurnIfToolResultsIn(true);
            return;
        }
        const parsed = this.parseToolOutput(outputJson);
        const resolvedSched = this.resolveFunctionScheduling(parsed as Record<string, unknown>, name);
        // Gemini Live defaults omitted scheduling on non-blocking tool responses to INTERRUPT, which
        // cuts off active speech mid-sentence. Default to WHEN_IDLE unless the tool explicitly opts into interrupt.
        const sched =
            resolvedSched ??
            (this.isNonBlocking && this.supportsScheduling ? FunctionResponseScheduling.WHEN_IDLE : undefined);
        const functionResponse: FunctionResponse = {
            id: callID,
            name,
            response: parsed,
            ...(sched ? { scheduling: sched } : {}),
        };

        session.sendToolResponse({
            functionResponses: [functionResponse],
        });

        if (this.isNonBlocking) {
            // If an open clientContent turn is holding generation and nothing is currently speaking/generating,
            // commit it now so Gemini replies to the tool response immediately; otherwise defer until IDLE / turnComplete
            // so we never cut off in-flight speech.
            if (this.openClientTurn) {
                if (!this.responseActive && !this.interactionInProgress) {
                    session.sendClientContent({ turnComplete: true });
                    this.openClientTurn = false;
                    this.toolResponseAwaitsCommit = false;
                } else {
                    this.toolResponseAwaitsCommit = true;
                }
            }
        } else {
            // Committing while the batch still owes results, or before its queued results go out, would tell Gemini to
            // answer early: commit after the last one.
            const othersOwed = this.tracksBlockingBatch && this.batchOwesOtherResults(callID);
            const batchResultsFollow = othersOwed || (this.tracksBlockingBatch && this.batchResultQueuedAfter(callID));
            const holdCommit = this.openClientTurn && batchResultsFollow;
            if (this.openClientTurn && !holdCommit) {
                session.sendClientContent({ turnComplete: true });
                this.openClientTurn = false;
            }
            this.blockingBatchCommitHeld = holdCommit;
            // A result the open batch does not owe, while it owes others, is not what Gemini answers: the client is not
            // busy for a reply until the batch's own results are in.
            if (!(othersOwed && !this.blockingBatchOwed.has(callID))) {
                this.responseActive = true;
                this.activeResponseKind = 'normal';
                this.setState('speaking');
            }
        }

        this.pendingToolCallNames.delete(callID);
        this.endTurnIfToolResultsIn(sched !== FunctionResponseScheduling.SILENT);
        this.afterBlockingResult(callID);
    }

    /**
     * Parses a JSON-stringified tool result into the structured object Gemini's
     * function-response slot expects, wrapping non-object output as `{ result: <value> }` so a
     * free-text result still round-trips (same fallback as the server driver).
     */
    private parseToolOutput(output: string): JSONObject {
        try {
            const parsed: unknown = JSON.parse(output);
            if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as JSONObject;
            }
            return { result: parsed as JSONValue };
        } catch {
            return { result: output };
        }
    }

    // ── Helpers ────────────────────────────────────────────────────────────────

    private scheduleSafetyBackstop(delayMs = GeminiRealtimeClient.ASSISTANT_SAFETY_BACKSTOP_MS): void {
        this.clearSafetyBackstop();
        this.assistantSafetyBackstopTimer = setTimeout(() => {
            this.assistantSafetyBackstopTimer = null;
            this.handleSafetyBackstopTrigger();
        }, delayMs);
    }

    private clearSafetyBackstop(): void {
        if (this.assistantSafetyBackstopTimer) {
            clearTimeout(this.assistantSafetyBackstopTimer);
            this.assistantSafetyBackstopTimer = null;
        }
    }

    private handleSafetyBackstopTrigger(): void {
        this.handleIdleTerminal();
    }

    /**
     * The tool-batch barrier stopped waiting for a result. It records a result at SEND time, so the missing ones may
     * be slow, never coming (a cancelled call), or queued behind another turn. A blocking batch expires: its queued
     * results go out whatever {@link responseActive} is (a late one still skips the turn wait), a held commit goes
     * out, and the backstop guards the reply.
     */
    private handleToolBatchTimeout(): void {
        if (this.tracksBlockingBatch) {
            for (const callID of this.blockingBatchOwed) {
                this.blockingBatchExpired.add(callID);
            }
            this.blockingBatchOwed.clear();
            this.blockingBatchStarted = false;
            this.drainBlockingBatchResults();
            this.releaseHeldBatchCommit();
        }
        if (this.idleSignal === 'turnComplete') {
            this.flushQueuedSends();
        }
        if (this.tracksBlockingBatch && this.responseActive) {
            this.scheduleSafetyBackstop(GeminiRealtimeClient.BLOCKING_TOOL_REPLY_BACKSTOP_MS);
        }
    }

    /**
     * Sends a commit held for a batch that will not reach its last result; a turn that already ended needs none. The
     * commit asks for the reply, so the client is busy for it and the no-output backstop guards it.
     */
    private releaseHeldBatchCommit(): void {
        if (!this.blockingBatchCommitHeld) {
            return;
        }
        if (!this.openClientTurn) {
            this.blockingBatchCommitHeld = false;
            return;
        }
        if (!this.connectionReady) {
            return; // still held: the move's completion sends it (releaseHeldBatchCommitAfterMove), or the next result does
        }
        this.session?.sendClientContent({ turnComplete: true });
        this.openClientTurn = false;
        this.blockingBatchCommitHeld = false;
        this.responseActive = true;
        this.activeResponseKind = 'normal';
        this.scheduleSafetyBackstop(GeminiRealtimeClient.BLOCKING_TOOL_REPLY_BACKSTOP_MS);
    }

    /**
     * The session continues on a connection (a completed move, or the old one after a failed attempt). Batch results
     * queued during the move go out first; a commit still held while the batch owes nothing then goes out, so it is
     * not stranded. A re-seed closed the batch already, so this does nothing there.
     */
    private releaseHeldBatchCommitAfterMove(): void {
        if (!this.tracksBlockingBatch) {
            return;
        }
        this.drainBlockingBatchResults();
        if (this.blockingBatchOwed.size === 0) {
            this.releaseHeldBatchCommit();
        }
    }

    /** Resets the per-session response state machine (used on Disconnect). */
    private resetResponseState(): void {
        this.clearUnansweredSpeech();
        this.pendingAssistantText = '';
        this.pendingUserText = '';
        this.pendingThoughtText = '';
        this.responseActive = false;
        this.interactionInProgress = false;
        this.activeResponseKind = 'normal';
        this.openClientTurn = false;
        this.toolResponseAwaitsCommit = false;
        this.queuedSends = [];
        this.pendingToolCallNames.clear();
        this.toolBatchBarrier.Clear();
        this.closeBlockingBatch();
        this.clearSafetyBackstop();
        this.clearPlaybackDrainTimer();
    }

    /** Updates the client's own state view and emits the change to the host. */
    private setState(state: RealtimeClientState): void {
        this.currentState = state;
        this.emitStateChange(state);
    }

    private static readObject(value: unknown): Record<string, unknown> | undefined {
        return value !== null && typeof value === 'object' && !Array.isArray(value)
            ? (value as Record<string, unknown>)
            : undefined;
    }

    private static readString(value: unknown): string | undefined {
        if (typeof value !== 'string') {
            return undefined;
        }
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : undefined;
    }
}

/**
 * Tree-shaking prevention: bundlers cannot see that {@link GeminiRealtimeClient} is
 * instantiated dynamically through the ClassFactory, so a consumer must call this no-op
 * to create a static code path that keeps the `@RegisterClass` side effect alive.
 */
export function LoadGeminiRealtimeClient(): void {
    LoadGeminiDuplexClient();
}
