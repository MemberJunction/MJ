// Google Gemini Live API imports
import {
    GoogleGenAI,
    Modality,
    Behavior,
    FunctionResponseScheduling,
    type AuthToken,
    type CreateAuthTokenParameters,
    type LiveCallbacks,
    type LiveServerMessage,
    type LiveServerContent,
    type LiveConnectConfig,
    type ContextWindowCompressionConfig,
    type SpeechConfig,
    type FunctionDeclaration,
    type FunctionCall,
    type FunctionResponse,
    type Content,
    type Part,
    type Blob as GeminiBlob,
    type ActivityStart,
    type ActivityEnd,
    TurnCoverage,
    ThinkingLevel,
} from '@google/genai';

// MemberJunction AI core contract
import {
    BaseRealtimeModel,
    BaseRealtimeSession,
    AsConfigRecord,
    ResolveRealtimeTiming,
    RenderRealtimeMemorySeed,
    RenderRealtimeMemorySeedAsContextNote,
    type RealtimeMemorySeed,
    RenderLateToolResultNote,
    type RealtimeClientTransport,
    type RealtimeReconnectContext,
    type RealtimeReconnectFailureCode,
    type RealtimeContextNoteOptions,
    RealtimeDiagLog,
    NormalizeTurnDetectionSettings,
    type RealtimeTurnDetectionSettings,
    RealtimeDroppedInputReporter,
    type ClientRealtimeSessionConfig,
    type IRealtimeSession,
    type RealtimeSessionParams,
    type RealtimeToolDefinition,
    type RealtimeTranscript,
    type RealtimeToolCall,
    type RealtimeUsage,
    type RealtimeSessionError,
    type JSONObject,
    type JSONValue,
    type RealtimeSessionCapabilities,
    type RealtimeVoiceOption,
    type RealtimeTrackDescriptor,
    type RealtimeUsageModalityDetail,
    REALTIME_SHARED_CONFIG_KEYS,
    ExtractToolSchedulingHint,
    ParseDurationToMs,
    IsPcmAudioMimeType,
    RealtimeConnectionSetup,
    type RealtimeInputFrame,
    type RealtimeAvatarSettings,
    type RealtimeAvatarStatus,
    type RealtimeAvatarUnavailableReason,
    type RealtimeVideoFrame,
    type RealtimeTurnCoverage,
    RealtimeDriverFactsOf,
    IsRealtimeOutputMode,
    type RealtimeDriverFacts,
    type RealtimeListenOnlyOptions,
    type RealtimeOutputMode,
} from '@memberjunction/ai';
import {
    ResolveGeminiLiveProfile,
    ResolveGeminiMaxInboundVideoStreams,
    ResolveGeminiThinkingLevel,
    ResolveGeminiTurnCoverage,
    GEMINI_LIVE_FALLBACK_PROFILE,
    type GeminiThinkingLevel,
    type GeminiLiveModelProfile,
    type GeminiLiveEndpoint,
    type GeminiLiveResolvedProfile,
} from './geminiLiveProfiles';
import { GeminiDuplexSession, MintGeminiDuplexSession } from './geminiDuplexSession';
import { GeminiBridgedAvatarOutput } from './geminiBridgedAvatar';
import { ResolveGeminiAvatarVideoBitrateBps } from './geminiAvatarVideoBitrate';
import { MapGeminiActivityDetection } from './geminiActivityDetection';
import { RegisterClass } from '@memberjunction/global';

/**
 * MIME type Gemini Live expects for client-streamed audio: 16-bit signed PCM at 16 kHz, mono.
 * Output audio from the model is 24 kHz PCM; the driver passes output frames through untouched as
 * raw `ArrayBuffer` and leaves resampling/playback to the consumer.
 */
const GEMINI_INPUT_AUDIO_MIME_TYPE = 'audio/pcm;rate=16000';

/** Image types Gemini Live accepts as video input frames. */
const GEMINI_VIDEO_INPUT_MIME_TYPES: ReadonlySet<string> = new Set(['image/jpeg', 'image/png']);

/** The endpoints' names in log lines. */
const GEMINI_ENDPOINT_NAMES: Readonly<Record<GeminiLiveEndpoint, string>> = { developer: 'the Gemini Developer API', enterprise: 'Gemini Enterprise' };

/** The value the driver reads from a shared config key it applies after the merge: an object, or a named effort (a string). */
type GeminiSharedKeyShape = 'object' | 'named effort';

/**
 * The keys in `REALTIME_SHARED_CONFIG_KEYS` that this driver applies after the config-bag merge, reading them from the
 * original bag in `applyModelLegality`, with the value each must hold: `turnDetection` (its `Coverage` sets the turn
 * coverage; `SilenceDurationMs`, `Eagerness` and `Threshold` map onto `automaticActivityDetection`, where `Threshold` is
 * lossy: below 0.5 is START_SENSITIVITY_HIGH, 0.5 or more is START_SENSITIVITY_LOW; `Mode` has no Gemini field), `reasoning` (the thinking level and thought summaries), and `effortLevel` or `reasoningEffort` (a named
 * thinking level). The scrub in `BuildConnectConfig` keeps them out of the merge without calling them non-Gemini
 * (#5334). The other shared keys the driver applies (`voice`, `disableAutoResponse`, `tooling`, `toolBehavior`) are
 * consumed before the scrub.
 */
const GEMINI_SHARED_KEYS_APPLIED_AFTER_MERGE: ReadonlyMap<string, GeminiSharedKeyShape> = new Map<string, GeminiSharedKeyShape>([
    ['turnDetection', 'object'],
    ['reasoning', 'object'],
    ['effortLevel', 'named effort'],
    ['reasoningEffort', 'named effort'],
]);

/** Meeting-mode watchdog: how long to wait for a turn after `activityEnd` before clearing a latched `responseActive` (shorter than the bridge's floor safety timer). */
const GEMINI_MEETING_RESPONSE_WATCHDOG_MS = 5000;

/**
 * How long a server-bridged session holds a turn that ended in `turnComplete` + `interactionStatus: IN_PROGRESS` for
 * the true `IDLE` before it ends the turn anyway, re-armed by each `serverContent` or tool-call frame while it waits.
 * The same 15 s as the browser client's `ASSISTANT_SAFETY_BACKSTOP_MS`, so both paths give up on a missing IDLE at
 * one point.
 */
export const GEMINI_INTERACTION_IDLE_BACKSTOP_MS = 15000;

/** The most input audio held while a session moves to a new connection: 2 s of 16-bit mono PCM at the 16 kHz input rate. */
const MAX_HELD_INPUT_AUDIO_BYTES = 16000 * 2 * 2;

/**
 * How long Gemini keeps one Live connection open (about 10 minutes, observed live). The browser then resumes on the
 * SAME token, which Gemini counts as a new session: a single-use token is refused "Token has been used too many times".
 */
const GEMINI_LIVE_CONNECTION_SECONDS = 600;

/**
 * Connection duration cap (seconds) when inbound video is streamed WITHOUT `contextWindowCompression`.
 * Google's Live API session-management docs specify ~2 minutes for uncompressed audio+video.
 */
const GEMINI_LIVE_UNCOMPRESSED_VIDEO_CONNECTION_SECONDS = 120;

/** Extra connections a token allows beyond one per {@link GEMINI_LIVE_CONNECTION_SECONDS}: resumes after a dropped network or a `goAway`. */
const GEMINI_CLIENT_TOKEN_RESUME_MARGIN = 3;

/** Slack past the session cap before the token dies, so the browser's own deadline alarm ends the call first. */
const GEMINI_CLIENT_TOKEN_CAP_SKEW_SECONDS = 60;

/**
 * Total lifetime (ms) of a minted client-direct ephemeral token: messages on a Live session
 * authenticated with the token are rejected after this point.
 */
const GEMINI_CLIENT_TOKEN_EXPIRY_MS = 30 * 60 * 1000;

/**
 * The minimal subset of `@google/genai`'s `Session` that the realtime driver depends on. Declaring
 * the seam as an interface (rather than the concrete SDK `Session`) lets unit tests inject a fully
 * in-memory fake that drives the registered callbacks with Gemini-shaped messages and captures
 * outbound calls — no websocket, no network.
 */
export interface GeminiLiveSession {
    /**
     * Streams realtime user input to the model — media frames (audio now) AND mid-session
     * text. Realtime text is the Live API's "respond now" path for in-conversation messages:
     * native-audio models treat {@link sendClientContent} as history seeding only and will
     * NOT generate from it mid-call, while realtime text triggers immediately.
     */
    sendRealtimeInput(params: {
        audio?: GeminiBlob;
        /** One video frame: an encoded image (JPEG or PNG). */
        video?: GeminiBlob;
        media?: GeminiBlob;
        text?: string;
        /** Manual activity markers — used in MEETING mode (automatic activity detection disabled). */
        activityStart?: ActivityStart;
        activityEnd?: ActivityEnd;
    }): void;
    /**
     * Appends client content to the conversation: the initial context and context notes (`turnComplete: false`), or a
     * bare `turnComplete: true` that closes the turn a note left open.
     */
    sendClientContent(params: { turns?: Content[]; turnComplete?: boolean }): void;
    /** Replies to a server tool call with one or more function responses. */
    sendToolResponse(params: { functionResponses: FunctionResponse[] | FunctionResponse }): void;
    /** Terminates the underlying connection. */
    close(): void;
}

/**
 * Concrete arguments handed to {@link GeminiRealtime.connectLiveSession}. Bundles the resolved
 * connect config (system instruction, tools, modalities, transcription) and the message callback so
 * the seam owns the entire `ai.live.connect` call and tests can substitute it wholesale.
 */
export interface GeminiConnectArgs {
    /** The Gemini Live model id to open the session against. */
    Model: string;
    /** The fully-built connect config (system instruction, tools, modalities, transcription, plus the open config bag). */
    Config: LiveConnectConfig;
    /** Invoked for every {@link LiveServerMessage} the server emits over the session. */
    OnMessage: (message: LiveServerMessage) => void;
    /** Invoked on a websocket-level error (fatal — the session is unusable). Optional. */
    OnError?: (event: ErrorEvent) => void;
    /** Invoked when the websocket closes. Optional. */
    OnClose?: (event: CloseEvent) => void;
}

/** The callbacks a {@link GeminiRealtimeSession} hands its connector for one connection. */
type GeminiConnectionCallbacks = Pick<GeminiConnectArgs, 'OnMessage' | 'OnError' | 'OnClose'>;

/** A usage report's per-modality token counts (`promptTokensDetails`, `responseTokensDetails`). */
type GeminiModalityTokenCounts = NonNullable<LiveServerMessage['usageMetadata']>['promptTokensDetails'];

/**
 * The detail field each Gemini usage modality's token count goes into (the browser client keeps the same table); other
 * modalities are not kept.
 */
const GEMINI_MODALITY_TOKEN_FIELDS: Partial<Record<string, 'TextTokens' | 'AudioTokens' | 'ImageTokens' | 'VideoTokens'>> = {
    TEXT: 'TextTokens',
    AUDIO: 'AudioTokens',
    IMAGE: 'ImageTokens',
    VIDEO: 'VideoTokens',
};

/**
 * Opens one Live connection for a session, resuming an earlier one when `handle` is given. Built by
 * {@link GeminiRealtime.StartSession} around {@link GeminiRealtime.connectLiveSession}.
 */
type GeminiSessionConnector = (handle: string | undefined, callbacks: GeminiConnectionCallbacks) => Promise<GeminiLiveSession>;

/** A connection a {@link GeminiRealtimeSession} opened, with the number that marks it as current. */
interface GeminiOpenedConnection {
    Live: GeminiLiveSession;
    ConnectionNumber: number;
    /** Google's confirmation of the connection's setup (`setupComplete`); the connection is put to use only after it. */
    Setup: RealtimeConnectionSetup;
}

/**
 * Real-time, full-duplex driver for Google's **Gemini Live API**, implementing the Core
 * {@link BaseRealtimeModel} primitive.
 *
 * The driver opens a bidirectional Gemini Live session, streams client audio in, and translates the
 * provider's {@link LiveServerMessage} frames into the modality-agnostic Core events
 * ({@link RealtimeTranscript}, {@link RealtimeToolCall}, {@link RealtimeUsage}, output media, and
 * interruption). It registers via the MemberJunction class factory as `GeminiRealtime` and is
 * resolved for `MJ: AI Models` typed `Realtime`.
 *
 * **Testability:** the live-session creation is isolated behind the overridable
 * {@link connectLiveSession} seam, so unit tests inject a fake {@link GeminiLiveSession} and exercise
 * the full message→event translation with no network.
 */
@RegisterClass(BaseRealtimeModel, 'GeminiRealtime')
export class GeminiRealtime extends BaseRealtimeModel {
    /** The ephemeral token MJ mints lives 30 minutes (GEMINI_CLIENT_TOKEN_EXPIRY_MS) and may open one connection per ~10 minutes of the cap plus a resume margin, so session resumption continues a conversation past Gemini's ~10-minute connection, and the token bounds the session. */
    public static override readonly DriverFacts: Readonly<RealtimeDriverFacts> = {
        ProviderMaxSessionSeconds: 1800,
        SupportedTurnSettings: { Eagerness: 'approximate', SilenceDurationMs: 'exact', Threshold: 'approximate', Coverage: 'exact' },
        SupportsTrueTextOnlyOutput: false,
    };

    /** Gemini Live caps each WebSocket connection at ~10 minutes (600 s). */
    public override get DefaultCallDurationSeconds(): number | undefined {
        return GEMINI_LIVE_CONNECTION_SECONDS;
    }

    /** Server-side Gemini Live sessions trust Google's native sessionResumption handles (with Attempt 2 fallback to seed). */
    public override get TrustsNativeResumption(): boolean {
        return true;
    }

    /**
     * Resolves whether a client-direct session minted by this driver trusts native resumption handles.
     * On the Developer API (`transport === 'direct'`), browser sessions authenticate with `v1alpha`
     * ephemeral tokens, where resuming with a handle connects and restores an empty session; those
     * sessions use `RealtimeConversationMemory` seeding (`false`). Relay sessions on Gemini Enterprise
     * (`transport === 'relay'`) use server-side OAuth/API-key credentials on `v1`, where native
     * `sessionResumption` handles preserve full audio context (`true`).
     */
    public override ClientSessionTrustsNativeResumption(transport: RealtimeClientTransport = 'direct'): boolean {
        return transport === 'relay' || this.Endpoint === 'enterprise';
    }

    /** Keep both Gemini protocols on the same MJ credential without sending it to the browser. */
    private async mintDuplex(params: RealtimeSessionParams): Promise<ClientRealtimeSessionConfig> {
        if (this.Endpoint !== 'developer') throw new Error('Gemini Live Duplex requires the Gemini Developer API');
        const config = await MintGeminiDuplexSession(this.apiKey, params);
        const avatar = this.AvatarStatusFor(params, {});
        if (avatar) config.AvatarStatus = avatar;
        return config;
    }

    private geminiClient: GoogleGenAI | null = null;
    private geminiTokenClient: GoogleGenAI | null = null;

    constructor(apiKey: string) {
        super(apiKey);
        // Client is created lazily in connectLiveSession so subclasses (and tests overriding the
        // seam) never trigger an unused live client construction.
    }

    /**
     * The voices Gemini Live can speak with — used to populate the voice picker.
     * Includes all 30 built-in Gemini voices supported in prebuiltVoiceConfig.
     */
    public override get SupportedVoices(): RealtimeVoiceOption[] {
        return [
            { ID: 'Puck', Name: 'Puck' },
            { ID: 'Charon', Name: 'Charon' },
            { ID: 'Kore', Name: 'Kore' },
            { ID: 'Fenrir', Name: 'Fenrir' },
            { ID: 'Aoede', Name: 'Aoede' },
            { ID: 'Zephyr', Name: 'Zephyr' },
            { ID: 'Leda', Name: 'Leda' },
            { ID: 'Orus', Name: 'Orus' },
            { ID: 'Callirrhoe', Name: 'Callirrhoe' },
            { ID: 'Autonoe', Name: 'Autonoe' },
            { ID: 'Enceladus', Name: 'Enceladus' },
            { ID: 'Iapetus', Name: 'Iapetus' },
            { ID: 'Umbriel', Name: 'Umbriel' },
            { ID: 'Algieba', Name: 'Algieba' },
            { ID: 'Despina', Name: 'Despina' },
            { ID: 'Erinome', Name: 'Erinome' },
            { ID: 'Algenib', Name: 'Algenib' },
            { ID: 'Rasalgethi', Name: 'Rasalgethi' },
            { ID: 'Laomedeia', Name: 'Laomedeia' },
            { ID: 'Achernar', Name: 'Achernar' },
            { ID: 'Alnilam', Name: 'Alnilam' },
            { ID: 'Schedar', Name: 'Schedar' },
            { ID: 'Gacrux', Name: 'Gacrux' },
            { ID: 'Pulcherrima', Name: 'Pulcherrima' },
            { ID: 'Achird', Name: 'Achird' },
            { ID: 'Zubenelgenubi', Name: 'Zubenelgenubi' },
            { ID: 'Vindemiatrix', Name: 'Vindemiatrix' },
            { ID: 'Sadachbia', Name: 'Sadachbia' },
            { ID: 'Sadaltager', Name: 'Sadaltager' },
            { ID: 'Sulafat', Name: 'Sulafat' },
        ];
    }

    /**
     * Opens a Gemini Live session and returns the Core session handle that translates between the
     * provider's frames and the MemberJunction realtime contract.
     */
    public async StartSession(params: RealtimeSessionParams): Promise<IRealtimeSession> {
        if (ResolveGeminiLiveProfile(params.Model, this.Endpoint).UsesDuplexInteractions) {
            const credentials = await this.mintDuplex(params);
            return GeminiDuplexSession.Open(credentials, params.Tools ?? []);
        }
        const config = this.BuildConnectConfig(this.withoutAvatarOnServer(params));
        // Resolved from the built config: on a model with deep-thinking facts, the thinking level it sends decides tool
        // legality and the idle signal.
        const profile = ResolveGeminiLiveProfile(params.Model, this.Endpoint, GeminiRealtime.ThinkingLevelOf(config));
        const session = new GeminiRealtimeSession(profile, RealtimeDriverFactsOf(this), this);
        session.SetConnectTimeTools(params.Tools ?? []);
        session.SetZeroDataRetention(params.ZeroDataRetention === true);
        session.ApplySessionTimingConfig(AsConfigRecord(params.Config));
        session.SetContextWindowCompressionEnabled(GeminiRealtime.hasContextWindowCompression(config));
        session.SetAvatar(this.serverAvatarStatus(params, config), profile.AvatarOutputEncoding);
        // Meeting mode (auto activity detection disabled) → the session must drive turns manually.
        session.SetMeetingMode(config.realtimeInputConfig?.automaticActivityDetection?.disabled === true);
        // The session opens its own connections through this seam, so it can resume on a new one
        // with Google's handle when a connection ends (goAway) or drops.
        session.SetConnector((handle, callbacks) =>
            this.connectLiveSession({
                Model: params.Model,
                Config: handle ? { ...config, sessionResumption: { ...config.sessionResumption, handle } } : config,
                ...callbacks,
            })
        );
        await session.Open();
        session.ArmConnectionDurationTimer();
        // If the caller provided initial context, seed it as client content (without completing the
        // turn) so the model starts with the same history a loop agent would assemble.
        if (params.InitialContext && params.InitialContext.trim().length > 0) {
            session.SeedInitialContext(params.InitialContext);
        }
        return session;
    }

    /**
     * Gemini Live supports the client-direct topology: the server mints a short-lived ephemeral
     * auth token (`v1alpha` `auth_tokens` API) that the browser uses to open its OWN Live
     * websocket, while the server keeps prompt/tool authority by LOCKING the connect config into
     * the token via `liveConnectConstraints`.
     */
    public override get SupportsClientDirect(): boolean {
        return true;
    }

    /**
     * The Gemini endpoint this driver talks to. The Developer API here; the Gemini Enterprise driver (Vertex AI)
     * overrides it. Every profile lookup passes it, because what a model renders depends on the endpoint (live avatars
     * are Enterprise only).
     */
    protected get Endpoint(): GeminiLiveEndpoint {
        return 'developer';
    }

    /**
     * Whether the model renders a live avatar on this driver's endpoint, from its Live profile: never on the Developer
     * API; on Gemini Enterprise for the models whose profile says so.
     *
     * @param model The model's API name.
     */
    public override SupportsAvatarOutput(model: string): boolean {
        return ResolveGeminiLiveProfile(model, this.Endpoint).SupportsAvatarOutput;
    }

    /**
     * Gemini Live sessions accept dynamically-defined tools at connect/mint time.
     */
    public static override readonly SupportsDynamicToolSet = true;

    /**
     * Mints an ephemeral, server-scoped Live credential for a **client-direct** session.
     *
     * The connect config is built EXACTLY as {@link StartSession} builds it (same
     * {@link BuildConnectConfig}: audio modality, input+output transcription, system instruction,
     * mapped tools) and is **locked into the token** via `liveConnectConstraints` +
     * `lockAdditionalFields: []` — so the API ignores any attempt by the browser to change the
     * locked fields. The same config is ALSO carried in `SessionConfig` (as `{ model, config }`)
     * because the SDK still expects the client to pass a model/config at `live.connect` time; the
     * token-side lock is what makes the server's prompt and tool set authoritative.
     *
     * Expiry: the token opens connections (the first, and each resume, which Gemini counts as a new
     * session) until the session cap plus {@link GEMINI_CLIENT_TOKEN_CAP_SKEW_SECONDS} (at most
     * {@link GEMINI_CLIENT_TOKEN_EXPIRY_MS}), one per effective connection length (`ConnectionMaxSeconds`, at most
     * {@link GEMINI_LIVE_CONNECTION_SECONDS}) of the cap plus {@link GEMINI_CLIENT_TOKEN_RESUME_MARGIN}; the session's
     * ability to send messages dies with it. The count rides `SessionConfig.tokenUses` so the browser refreshes before
     * it spends the last use.
     *
     * @param params Session configuration (model, system prompt, tools, config bag).
     * @returns The minted {@link ClientRealtimeSessionConfig} the browser authenticates + applies.
     */
    public override async CreateClientSession(params: RealtimeSessionParams): Promise<ClientRealtimeSessionConfig> {
        if (ResolveGeminiLiveProfile(params.Model, this.Endpoint).UsesDuplexInteractions) {
            return this.mintDuplex(params);
        }
        const resolvedTiming = ResolveRealtimeTiming({
            Config: params.Config,
            DriverDefaultConnectionSeconds: this.DefaultCallDurationSeconds,
            DriverDefaultBufferSeconds: this.ReconnectBufferSeconds,
            DefaultTrustNativeResumption: this.ClientSessionTrustsNativeResumption('direct'),
            ZeroDataRetention: params.ZeroDataRetention,
        });
        const config = this.BuildConnectConfig(params);
        const maxSessionSeconds = this.ClampSessionSeconds(RealtimeDriverFactsOf(this).ProviderMaxSessionSeconds, params.MaxSessionSeconds);
        // The token is a credential the browser holds, so it lives no longer than the session cap (plus a little slack)
        // and opens only enough connections for that cap: a leaked token cannot outlast the host's deadline.
        const capSeconds = maxSessionSeconds ?? GEMINI_CLIENT_TOKEN_EXPIRY_MS / 1000;
        const lifetimeMs = Math.min(GEMINI_CLIENT_TOKEN_EXPIRY_MS, (capSeconds + GEMINI_CLIENT_TOKEN_CAP_SKEW_SECONDS) * 1000);
        // One use per connection the browser opens, and it opens one per EFFECTIVE connection length (the catalog cap
        // narrowed to Gemini's ceiling), not per 10-minute ceiling: a 45 s cap needs 40 opens for a 30-minute call.
        const connectionSeconds = resolvedTiming.ConnectionMaxSeconds ?? GEMINI_LIVE_CONNECTION_SECONDS;
        const uses = Math.ceil(capSeconds / connectionSeconds) + GEMINI_CLIENT_TOKEN_RESUME_MARGIN;
        const now = Date.now();
        const expireTime = new Date(now + lifetimeMs).toISOString();
        const token = await this.mintAuthToken({
            config: {
                uses,
                expireTime,
                // Each resume is a new session to Gemini, so the window to open one lasts as long as the token.
                newSessionExpireTime: expireTime,
                // Lock the model + the MASK-SAFE config subset into the token
                // (lockAdditionalFields: [] means "lock exactly the fields set in
                // liveConnectConstraints.config"). The token API only accepts a SUBSET of
                // LiveConnectConfig as constraints — systemInstruction / tools /
                // transcription keys make the generated field_mask invalid
                // ("field_mask is invalid for BidiGenerateContentSetup", 400), so those
                // travel ONLY via SessionConfig below. They remain server-authored: the
                // browser applies the server-built config verbatim at live.connect; the
                // token simply can't cryptographically pin them on Gemini today.
                liveConnectConstraints: { model: params.Model, config: GeminiRealtime.BuildConstraintConfig(config) },
                lockAdditionalFields: [],
            },
        });
        if (!token.name) {
            throw new Error('Gemini auth-token mint returned no token name');
        }
        const avatarStatus = this.AvatarStatusFor(params, config);
        const effectiveOutputMode = GeminiRealtime.resolveEffectiveOutputMode(params);
        const effectiveListenOnly = GeminiRealtime.resolveEffectiveListenOnly(params);
        return {
            Provider: 'gemini',
            Model: params.Model,
            EphemeralToken: token.name,
            ExpiresAt: expireTime,
            // The browser passes the full config to live.connect; the token lock above makes its
            // values authoritative even if a client tampers.
            // `tokenUses`: the connections this token opens. Drops and the 120 s uncompressed-video cap spend uses no
            // mint-time count can bound, so the browser counts its opens and re-mints before it would open one too many.
            SessionConfig: { ...this.SessionPactFor(params.Model, config), tokenUses: uses },
            ...(avatarStatus ? { AvatarStatus: avatarStatus } : {}),
            MaxSessionSeconds: maxSessionSeconds,
            ConnectionMaxSeconds: resolvedTiming.ConnectionMaxSeconds,
            ReconnectBufferSeconds: resolvedTiming.ReconnectBufferSeconds,
            TrustNativeResumption: resolvedTiming.TrustNativeResumption,
            ...(effectiveOutputMode ? { OutputMode: effectiveOutputMode } : {}),
            ...(effectiveListenOnly ? { ListenOnly: effectiveListenOnly } : {}),
        };
    }

    /**
     * The minted session config, the private pact with the browser driver: a plain-JSON copy of the model and the config
     * the browser passes to `live.connect`, plus the model's facts on this driver's endpoint (idle signal, tooling, inbound
     * video limits, and the `avatar` block when the session renders one).
     *
     * @param model The model id.
     * @param config The session's connect config, as {@link BuildConnectConfig} built it. It decides the avatar block.
     * @param browserConfig The config the browser passes to `live.connect`: the full config here; a driver whose sessions
     *   go through MJAPI's relay, which writes the setup, passes a smaller one.
     */
    protected SessionPactFor(model: string, config: LiveConnectConfig, browserConfig: LiveConnectConfig = config): JSONObject {
        // The idle signal and tool facts follow the thinking level the session sends (deep thinking on gemini-4-live).
        const profile = ResolveGeminiLiveProfile(model, this.Endpoint, GeminiRealtime.ThinkingLevelOf(config));
        const toolsNonBlocking = GeminiRealtime.resolveToolsNonBlocking(config);
        return JSON.parse(
            JSON.stringify({
                model,
                config: browserConfig,
                idleSignal: profile.IdleSignal,
                supportsScheduling: profile.Tooling.SupportsScheduling,
                supportsBlocking: profile.Tooling.SupportsBlockingExecution,
                ...(toolsNonBlocking !== undefined ? { toolsNonBlocking } : {}),
                ...(profile.UserOnlyHistory ? { userOnlyHistory: true } : {}),
                // Per-model video legality travels with the mint so the browser driver never
                // has to infer it from the model id. The client cannot import this profile
                // table (@memberjunction/ai-realtime-client does not depend on the provider
                // package, by design), so the mint is the seam that carries it.
                supportsInboundVideo: profile.SupportsInboundVideo,
                maxInboundVideoRate: profile.MaxInboundVideoRate,
                // How many concurrent inbound video streams the model accepts (0 without video support).
                // The browser's source arbiter maps live sources onto this many streams.
                maxInboundVideoStreams: ResolveGeminiMaxInboundVideoStreams(profile),
                ...(GeminiRealtime.hasContextWindowCompression(config)
                    ? { contextWindowCompression: true }
                    : {
                          contextWindowCompression: false,
                          uncompressedVideoConnectionMaxSeconds: GEMINI_LIVE_UNCOMPRESSED_VIDEO_CONNECTION_SECONDS,
                      }),
                ...this.AvatarPactFor(config, profile),
            })
        ) as JSONObject;
    }

    /**
     * Reports whether the session's built function declarations run asynchronously (`Behavior.NON_BLOCKING`).
     * On models that allow both modes (e.g. `gemini-live-1` / `gemini-4-live` at minimal thinking),
     * `supportsBlocking` reflects model legality (`true`), whereas the wire declarations default to
     * `Behavior.NON_BLOCKING`. Stamping `toolsNonBlocking` on the session pact lets the browser driver
     * align its response scheduling (`WHEN_IDLE`), queueing, and backstop behavior with the actual wire mode.
     *
     * @returns `true` when all declared functions carry `NON_BLOCKING`, `false` when any carries `BLOCKING`,
     *   or `undefined` when `config.tools` declares no functions.
     */
    private static resolveToolsNonBlocking(config: LiveConnectConfig): boolean | undefined {
        if (!config.tools || config.tools.length === 0) {
            return undefined;
        }
        let sawDeclaration = false;
        for (const toolGroup of config.tools) {
            if ('functionDeclarations' in toolGroup && toolGroup.functionDeclarations) {
                for (const fn of toolGroup.functionDeclarations) {
                    sawDeclaration = true;
                    const behavior = fn.behavior ? String(fn.behavior).trim().toUpperCase() : '';
                    if (behavior !== Behavior.NON_BLOCKING) {
                        return false;
                    }
                }
            }
        }
        return sawDeclaration ? true : undefined;
    }

    /**
     * Mint seam for the ephemeral auth token. Production routes through the SDK's
     * `authTokens.create` on a `v1alpha` client (ephemeral tokens are v1alpha-only); unit tests
     * override this to return a fake token with no network.
     *
     * @param params The auth-token create parameters (expiry, uses, live-connect constraints).
     * @returns The created {@link AuthToken} (its `name` is the credential the browser presents).
     */
    protected async mintAuthToken(params: CreateAuthTokenParameters): Promise<AuthToken> {
        return this.ensureTokenClient().authTokens.create(params);
    }

    /**
     * Lazily constructs the `v1alpha` `GoogleGenAI` client used ONLY for auth-token minting
     * (the ephemeral-token API is exposed on `v1alpha`; the regular live client stays default).
     */
    private ensureTokenClient(): GoogleGenAI {
        if (!this.geminiTokenClient) {
            this.geminiTokenClient = new GoogleGenAI({ apiKey: this.apiKey, httpOptions: { apiVersion: 'v1alpha' } });
        }
        return this.geminiTokenClient;
    }

    /**
     * Creation seam for the underlying Gemini Live session.
     *
     * Production code routes through `ai.live.connect`; unit tests override this method to inject a
     * fake {@link GeminiLiveSession}. Kept as a thin, single-responsibility method so the network
     * boundary is the *only* thing tests need to replace.
     *
     * @param args Resolved model, connect config, and the server-message callback.
     * @returns A promise resolving to the live session handle; it rejects if the socket errors or
     *          closes before Gemini acknowledges the setup.
     */
    protected async connectLiveSession(args: GeminiConnectArgs): Promise<GeminiLiveSession> {
        const client = this.ensureClient();
        return this.connectUntilSetup(args, (callbacks) => client.live.connect({ model: args.Model, config: args.Config, callbacks }));
    }

    /**
     * Opens a Live connection with `connect`, which passes the given callbacks to `live.connect`, and rejects if the
     * socket errors or closes before Gemini acknowledges the setup. `live.connect` (@google/genai 2.11+) resolves only on
     * the server's setupComplete frame and never rejects when the socket errors or closes first (a rejected key, model or
     * setup field), so without this the connect waits forever. A promise settles once, so callbacks after a successful
     * connect only reach the handlers. Every {@link connectLiveSession} override should open through this.
     */
    protected connectUntilSetup(
        args: GeminiConnectArgs,
        connect: (callbacks: LiveCallbacks) => Promise<GeminiLiveSession>
    ): Promise<GeminiLiveSession> {
        return new Promise<GeminiLiveSession>((resolve, reject) => {
            connect({
                onmessage: args.OnMessage,
                onerror: (event) => {
                    reject(new Error(`Gemini Live connection failed: ${event?.message ?? 'websocket error'}`));
                    args.OnError?.(event);
                },
                onclose: (event) => {
                    reject(new Error(`Gemini Live closed during setup (code ${event?.code ?? 'unknown'}${event?.reason ? `: ${event.reason}` : ''})`));
                    args.OnClose?.(event);
                },
            }).then(resolve, reject);
        });
    }

    /**
     * Lazily constructs the `GoogleGenAI` client from the driver's API key.
     */
    private ensureClient(): GoogleGenAI {
        if (!this.geminiClient) {
            this.geminiClient = new GoogleGenAI({ apiKey: this.apiKey });
        }
        return this.geminiClient;
    }

    /**
     * Projects the full connect config down to the fields Gemini's ephemeral-token API accepts
     * as `liveConnectConstraints.config`. The token mint converts the provided keys into a
     * field mask over `BidiGenerateContentSetup`, and only generation-level fields are valid
     * there — `systemInstruction`, `tools`, and the transcription configs are NOT, and their
     * presence 400s the entire mint. Only defined fields are copied (an absent key must stay
     * absent so it doesn't enter the mask).
     *
     * `contextWindowCompression` is left out on purpose. No test or doc shows the mask accepts
     * it, and a rejected mask would fail every client-direct session. The browser applies it from
     * `SessionConfig`, like the other server-built keys the token cannot lock.
     *
     * `sessionResumption: {}` is locked as in Google's ephemeral-token example. The browser adds
     * the handle when it resumes, and Google accepts the same token for that until `expireTime`.
     */
    public static BuildConstraintConfig(config: LiveConnectConfig): LiveConnectConfig {
        const constraint: LiveConnectConfig = {};
        if (config.responseModalities) {
            constraint.responseModalities = config.responseModalities;
        }
        if (config.speechConfig) {
            constraint.speechConfig = config.speechConfig;
        }
        if (config.temperature != null) {
            constraint.temperature = config.temperature;
        }
        if (config.topP != null) {
            constraint.topP = config.topP;
        }
        if (config.maxOutputTokens != null) {
            constraint.maxOutputTokens = config.maxOutputTokens;
        }
        if (config.thinkingConfig) {
            constraint.thinkingConfig = config.thinkingConfig;
        }
        if (config.sessionResumption) {
            constraint.sessionResumption = config.sessionResumption;
        }
        return constraint;
    }

    /**
     * Translates the driver-NEUTRAL `voice` config-bag key into Gemini's nested speech shape
     * (`speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName`).
     *
     * Every realtime driver in the family reads the same neutral `voice` key, which is what makes a
     * voice authorable without knowing which vendor will run the session (issue #3530). Gemini is the
     * one vendor whose SDK has no `voice` field, so the key has to be mapped here or it is dropped
     * before the wire (issue #3721).
     *
     * Precedence is per-key at the LEAF, not per-block: a caller-supplied raw `speechConfig` is the
     * more specific value and keeps whatever it says, but a raw block that only sets e.g.
     * `languageCode` still receives the authored voice. Block-level winner-takes-all would re-create
     * the same silent drop in a narrower case.
     *
     * @param voice The neutral voice id, already trimmed; `undefined` when none is authored.
     * @param existing Any raw `speechConfig` the caller merged in via the config bag.
     * @returns The speech config to apply (absent when there is nothing to say), plus the voice that
     *          was discarded because the raw block already decided it — the caller logs it, keeping
     *          this a pure calculation.
     */
    private static buildSpeechConfig(voice: string | undefined, existing: SpeechConfig | undefined): { SpeechConfig?: SpeechConfig; DroppedVoice?: string; MalformedExisting?: boolean } {
        // `existing` is DECLARED as SpeechConfig, but it reaches us from the open JSON config bag
        // through the `as Partial<LiveConnectConfig>` cast — the very cast that hid #3721 — so the
        // type is unenforced at runtime. Spreading a string below would emit `{0:'K',1:'o',…}` onto
        // the wire, so a non-object is discarded rather than trusted.
        const usableExisting = GeminiRealtime.isPlainObject(existing) ? existing : undefined;
        const malformedExisting = existing !== undefined && usableExisting === undefined;
        if (!voice) {
            return { SpeechConfig: usableExisting, MalformedExisting: malformedExisting };
        }
        // Does the raw block already decide the voice? Any of three shapes counts: a named prebuilt
        // voice, a cloned/replicated voice, or a multi-speaker config — the last is documented as
        // mutually exclusive with `voiceConfig`, so fabricating one beside it would be inventing a
        // shape the SDK rejects. Note the multi-speaker session is doomed either way: the SDK throws
        // on that key for ANY live session, on both topologies, whether or not `voiceConfig` is
        // present — so this branch neither causes nor avoids that, it just declines to add to it.
        // (The caller warns about the key separately, since the throw is what the author needs told.)
        const rawAlreadyDecidesVoice =
            usableExisting?.voiceConfig?.prebuiltVoiceConfig?.voiceName != null ||
            usableExisting?.voiceConfig?.replicatedVoiceConfig != null ||
            usableExisting?.multiSpeakerVoiceConfig != null;
        if (rawAlreadyDecidesVoice) {
            return { SpeechConfig: usableExisting, DroppedVoice: voice, MalformedExisting: malformedExisting };
        }
        return {
            SpeechConfig: {
                ...usableExisting,
                voiceConfig: { ...usableExisting?.voiceConfig, prebuiltVoiceConfig: { voiceName: voice } },
            },
            MalformedExisting: malformedExisting,
        };
    }

    /**
     * Consumes the driver-NEUTRAL `transcriptionLanguages` bag key (BCP-47 codes) into `languageCodes`
     * hints on both caption streams. Without a hint Gemini auto-detects each utterance's language for
     * the captions, and can caption English speech in another script.
     *
     * @param cfg The open config bag; the key is always deleted from it.
     * @param config The connect config receiving the hints.
     */
    private static applyTranscriptionLanguages(cfg: Record<string, unknown>, config: LiveConnectConfig): void {
        const raw = cfg.transcriptionLanguages;
        delete cfg.transcriptionLanguages;
        const languageCodes = Array.isArray(raw)
            ? raw.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).map((c) => c.trim())
            : [];
        if (languageCodes.length > 0) {
            config.inputAudioTranscription = { languageCodes };
            config.outputAudioTranscription = { languageCodes };
        } else if (raw !== undefined) {
            console.warn(
                '[GeminiRealtime] Ignored the session config bag\'s `transcriptionLanguages` because it holds no language codes '
                + '— expected an array of BCP-47 codes such as ["en-US"].'
            );
        }
    }

    /**
     * Deletes every key in {@link REALTIME_SHARED_CONFIG_KEYS} from the copy of the config bag that is merged into the
     * connect config, so none reaches the Live SDK raw, and logs what the session will not apply:
     *
     * - the keys Gemini Live has no use for, in one line;
     * - a key the driver applies after the merge ({@link GEMINI_SHARED_KEYS_APPLIED_AFTER_MERGE}) whose value is of a
     *   type it cannot read, one line each. `null` reads as unset, the way a config layer clears an inherited value.
     *
     * A key the driver applies, with a value it can read, gets no line here: `applyModelLegality` applies it and logs a
     * value the model or endpoint doesn't accept (a turn coverage, a thinking level).
     *
     * @param cfg The copy of the session config bag that is merged into the connect config. The keys are deleted from it.
     */
    private static readonly CONSUMED_CONTINUITY_KEYS: ReadonlySet<string> = new Set<string>([
        'connectionMaxSeconds',
        'ConnectionMaxSeconds',
        'sessionMaxSeconds',
        'SessionMaxSeconds',
        'maxSessionSeconds',
        'MaxSessionSeconds',
        'reconnectBufferSeconds',
        'ReconnectBufferSeconds',
        'trustNativeResumption',
        'TrustNativeResumption',
        'zeroDataRetention',
        'ZeroDataRetention',
    ]);

    private static scrubSharedKeys(cfg: Record<string, unknown>): void {
        const notApplied: string[] = [];
        for (const key of REALTIME_SHARED_CONFIG_KEYS) {
            if (!(key in cfg)) {
                continue;
            }
            const value = cfg[key];
            delete cfg[key];
            if (GeminiRealtime.CONSUMED_CONTINUITY_KEYS.has(key)) {
                continue;
            }
            const shape = GEMINI_SHARED_KEYS_APPLIED_AFTER_MERGE.get(key);
            if (shape === undefined) {
                notApplied.push(key);
                continue;
            }
            const unset = value === null || value === undefined;
            const readable = shape === 'object' ? GeminiRealtime.readObject(value) !== undefined : typeof value === 'string';
            if (!unset && !readable) {
                const expected = shape === 'object' ? 'an object' : 'a named effort such as "medium"';
                console.warn(`[GeminiRealtime] Ignored the session config bag's \`${key}\` because it is not ${expected} (got ${Array.isArray(value) ? 'array' : typeof value}).`);
            }
        }
        if (notApplied.length > 0) {
            console.warn(`[GeminiRealtime] Scrubbed non-Gemini config key(s) from the session bag: ${notApplied.join(', ')} — other realtime drivers use these; Gemini Live does not apply them.`);
        }
    }

    /**
     * Keeps a config-bag `contextWindowCompression` only when it is an object, or `null` / `false`
     * when the caller explicitly disables compression. The bag is untyped JSON, so a string or array
     * would otherwise reach the wire and fail the session at connect. A malformed value is replaced
     * by the default and reported; a well-formed object wins over the default, and `null`/`false`
     * deletes `contextWindowCompression` so uncompressed video uses the 120s limit.
     */
    private static ensureContextWindowCompression(config: LiveConnectConfig, rawBagCompression?: unknown): void {
        if (rawBagCompression === false) {
            delete config.contextWindowCompression;
            return;
        }
        const compression: unknown = config.contextWindowCompression;
        if (GeminiRealtime.readObject(compression)) {
            return;
        }
        const got = compression === null ? 'null' : Array.isArray(compression) ? 'array' : typeof compression;
        console.warn(`[GeminiRealtime] Ignored the session config bag's \`contextWindowCompression\` because it is not an object (got ${got}); using the default sliding window.`);
        config.contextWindowCompression = GeminiRealtime.DefaultContextWindowCompression();
    }

    /** Returns true when `contextWindowCompression` is enabled on the resolved connect config. */
    private static hasContextWindowCompression(config: LiveConnectConfig): boolean {
        return GeminiRealtime.readObject(config.contextWindowCompression) !== undefined;
    }

    /** Narrows an unenforced config-bag value to a real object — not a string, array, or null. */
    private static isPlainObject(value: unknown): value is SpeechConfig {
        return typeof value === 'object' && value !== null && !Array.isArray(value);
    }

    /**
     * The context-window compression every Gemini Live session gets unless the config bag sets
     * its own: a server-side sliding window with Google's default trigger and target sizes.
     *
     * Without compression, Google ends a session when its context fills: about 15 minutes for
     * audio only and about 2 minutes for audio plus video (Google's Live API session-management
     * docs). With compression the server drops the oldest turns and the session continues.
     * Session resumption handles a different limit (a single connection lasts about 10 minutes)
     * and does not lift this one.
     *
     * Returns a new object on each call so no session shares mutable config with another.
     */
    public static DefaultContextWindowCompression(): ContextWindowCompressionConfig {
        return { slidingWindow: {} };
    }

    /**
     * Builds the {@link LiveConnectConfig} from the Core session params: audio response modality,
     * input/output transcription, system instruction, sliding-window context compression
     * ({@link GeminiRealtime.DefaultContextWindowCompression}), session resumption (unless the
     * session is zero-data-retention), mapped tools, the neutral `voice` key mapped via
     * {@link GeminiRealtime.buildSpeechConfig}, plus any provider-specific overrides from the open
     * config bag.
     */
    protected BuildConnectConfig(params: RealtimeSessionParams): LiveConnectConfig {
        const config: LiveConnectConfig = {
            responseModalities: [Modality.AUDIO],
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            systemInstruction: params.SystemPrompt,
            contextWindowCompression: GeminiRealtime.DefaultContextWindowCompression(),
        };
        // Resumption handles let a session continue across Gemini's ~10-minute connection limit.
        // Zero-data-retention sessions never get them; see applyZeroDataRetention.
        if (!params.ZeroDataRetention) {
            config.sessionResumption = {};
        }
        if (params.Tools && params.Tools.length > 0) {
            const bag: Record<string, unknown> = AsConfigRecord(params.Config) ?? {};
            const tooling = GeminiRealtime.readObject(bag['tooling']);
            const requestedBehavior =
                GeminiRealtime.readString(tooling?.['Behavior']) ??
                GeminiRealtime.readString(bag['toolBehavior']) ??
                GeminiRealtime.readString(bag['functionCallingBehavior']);
            config.tools = [{ functionDeclarations: GeminiRealtime.MapToolsToFunctionDeclarations(params.Tools, params.Model, requestedBehavior) }];
        }
        // The open config bag is merged last so per-conversation overrides (generation parameters,
        // language, turn-taking) win over the defaults above. Cast through the shared JSON object
        // shape. Keys with a Gemini-native translation are consumed BEFORE the merge, never spread.
        if (params.Config) {
            // Pull the host-NEUTRAL meeting flag out before merging — it is NOT a Gemini config key, and a
            // blind copy would send it raw. In meeting mode we disable Gemini's AUTOMATIC activity detection
            // so the model stops auto-responding to room audio; the bridge then drives turns manually
            // (activityStart on input, activityEnd on RequestSpokenUpdate). This is the Gemini-native
            // equivalent of OpenAI's `turn_detection.create_response=false`, kept entirely in this subclass.
            // See plans/realtime/multi-agent-meeting-turn-taking.md §4.
            const cfg = { ...(AsConfigRecord(params.Config) ?? {}) };
            const rawBagCompression = cfg.contextWindowCompression;
            const disableAutoResponse = cfg.disableAutoResponse === true;
            delete cfg.disableAutoResponse;
            delete cfg.outputMode;
            delete cfg.listenOnly;
            delete cfg.tooling;
            delete cfg.toolBehavior;
            delete cfg.functionCallingBehavior;
            if (ResolveGeminiLiveProfile(params.Model, this.Endpoint).UserOnlyHistory) {
                // Live 1 refuses setup.history_config, even when supplied through a provider override.
                delete cfg.historyConfig;
                delete cfg.history_config;
            }
            // Consume the driver-NEUTRAL `voice` key the same way: it is not a Gemini config field
            // (LiveConnectConfig has no `voice`), so spreading it raw sends nothing — the SDK's
            // config converter is a path allowlist and drops unknown keys silently. Gemini takes an
            // output voice at speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName instead.
            const rawVoice = cfg.voice;
            delete cfg.voice;
            const voice = typeof rawVoice === 'string' && rawVoice.trim().length > 0 ? rawVoice.trim() : undefined;
            if (rawVoice !== undefined && voice === undefined) {
                // Reported separately from the shared-key scrub below: `voice` IS meaningful to
                // Gemini, so describing it as a foreign OpenAI-protocol key would misdiagnose what is
                // simply a malformed value. BLANK counts as malformed for reporting even though it is
                // treated as absent — a cleared-but-not-removed metadata field is the likeliest way
                // this goes wrong, so it must not be the one case that disappears in silence.
                const reason = typeof rawVoice === 'string' ? 'blank' : `not a string (got ${typeof rawVoice})`;
                console.warn(`[GeminiRealtime] Ignored the session config bag's \`voice\` because it is ${reason} — expected a Gemini prebuilt voice name.`);
            }
            // Consumed before the merge below, so a provider-native transcription config in the bag still wins.
            GeminiRealtime.applyTranscriptionLanguages(cfg, config);
            // Scrub the MJ-side keys shared across the realtime driver family. None is a Live config
            // field — a co-agent config carrying e.g. `effortLevel` or `mcpTools` must not break a
            // Gemini session by being spread raw into the Live SDK, where strictness varies by version.
            // The keys this driver applies after the merge (`turnDetection`, `reasoning`,
            // `effortLevel`, `reasoningEffort`) are read from params.Config by applyModelLegality, so
            // the scrub reports one only when its value is of a type the driver cannot read; the
            // rest are diag-logged so config typos and cross-provider keys stop being silent. The
            // keys consumed above (`disableAutoResponse`, `voice`, `tooling`, `toolBehavior`,
            // `transcriptionLanguages`) never reach it.
            //
            // This scrub NARROWS the silent-drop class of #3721; it does not close it. The list is an
            // allowlist of MJ-SHARED keys, not of non-Gemini keys, so anything outside it still rides
            // the `Object.assign` below and is dropped by the SDK's path allowlist exactly as `voice`
            // was. One live instance remains: `realtime.voice.providers.gemini.voiceId`, which #3530
            // deprecated but deliberately kept authorable in the agent-type ConfigSchema. Closing the
            // class means inverting this check to warn on any key that is not a known
            // `LiveConnectConfig` field — tracked separately rather than widened here.
            GeminiRealtime.scrubSharedKeys(cfg);
            Object.assign(config, cfg as Partial<LiveConnectConfig>);
            GeminiRealtime.ensureContextWindowCompression(config, rawBagCompression);
            // Captured BEFORE the mapping below replaces or deletes it, so the warning can report the
            // type that was actually rejected rather than the type that replaced it.
            const rawSpeechConfig: unknown = config.speechConfig;
            const speech = GeminiRealtime.buildSpeechConfig(voice, config.speechConfig);
            if (speech.SpeechConfig) {
                config.speechConfig = speech.SpeechConfig;
            } else if (speech.MalformedExisting) {
                // Nothing usable to put back, and the raw value must not survive the merge.
                delete config.speechConfig;
            }
            if (speech.MalformedExisting) {
                console.warn(`[GeminiRealtime] Ignored the session config bag's \`speechConfig\` because it is not an object (got ${Array.isArray(rawSpeechConfig) ? 'array' : typeof rawSpeechConfig}) — expected a Gemini SpeechConfig.`);
            }
            // Independent of any voice mapping: the SDK rejects this key on EVERY live session, so a
            // config carrying it is already doomed on both topologies. Forwarding it in silence hands
            // the caller a dead session with no hint which key caused it.
            if (config.speechConfig?.multiSpeakerVoiceConfig != null) {
                console.warn('[GeminiRealtime] The session config bag sets `speechConfig.multiSpeakerVoiceConfig`, which the Gemini Live API does not support — the SDK throws on it for both server-bridged and client-direct sessions. Use `speechConfig.voiceConfig` (or the neutral `voice` key) instead.');
            }
            if (speech.DroppedVoice) {
                console.warn(`[GeminiRealtime] Ignored the neutral voice "${speech.DroppedVoice}" — the session config bag supplies its own speechConfig, which already names a voice. Author one or the other, not both.`);
            }
            if (disableAutoResponse) {
                config.realtimeInputConfig = {
                    ...(config.realtimeInputConfig ?? {}),
                    automaticActivityDetection: { ...(config.realtimeInputConfig?.automaticActivityDetection ?? {}), disabled: true },
                };
            }
        }
        // Applied LAST, deliberately: these are legality rules rather than preferences, so the open
        // config bag must not be able to reintroduce a key the target model has retired. Anything the
        // merge above put back is removed here.
        this.applyModelLegality(config, params);
        GeminiRealtime.applyZeroDataRetention(config, params);
        this.applyAvatarOutput(config, params);
        this.applyListenOnlyMode(config, params);
        return config;
    }

    /** Resolves effective output modality from `params.OutputMode` and `params.Config.outputMode` (monotonic). */
    private static resolveEffectiveOutputMode(params: RealtimeSessionParams): RealtimeOutputMode | undefined {
        const bag = AsConfigRecord(params.Config);
        const bagMode = IsRealtimeOutputMode(bag?.['outputMode']) ? bag['outputMode'] : undefined;
        if (params.OutputMode === 'listen-only' || bagMode === 'listen-only') {
            return 'listen-only';
        }
        return params.OutputMode ?? bagMode;
    }

    /** Resolves listen-only turn cadence options from `params.ListenOnly` or `params.Config.listenOnly`. */
    private static resolveEffectiveListenOnly(params: RealtimeSessionParams): RealtimeListenOnlyOptions | undefined {
        if (params.ListenOnly) {
            return params.ListenOnly;
        }
        const bag = AsConfigRecord(params.Config);
        const raw = GeminiRealtime.readObject(bag?.['listenOnly']);
        return raw ? (raw as RealtimeListenOnlyOptions) : undefined;
    }

    /**
     * Applies `'listen-only'` modality legality on top of the built `LiveConnectConfig`:
     * - Sets `responseModalities: [Modality.TEXT]` ONLY when the resolved model profile declares
     *   `SupportsTextOnlyResponseModality === true`.
     * - On native-audio models (`SupportsTextOnlyResponseModality === false`), keeps `[Modality.AUDIO]`
     *   with `outputAudioTranscription` so Google never closes the WebSocket with error `1007`, while
     *   `ClientConfig.OutputMode = 'listen-only'` silences playback locally.
     * - Disables automatic activity detection unless `ListenOnly.TurnCadence === 'vad-silent'`.
     */
    private applyListenOnlyMode(config: LiveConnectConfig, params: RealtimeSessionParams): void {
        const profile = ResolveGeminiLiveProfile(params.Model, this.Endpoint);
        const outputMode = GeminiRealtime.resolveEffectiveOutputMode(params);

        // Guard against raw config-bag `[Modality.TEXT]` on native-audio profiles (prevents WS 1007).
        if (!profile.SupportsTextOnlyResponseModality && Array.isArray(config.responseModalities)) {
            const hasTextOnly =
                config.responseModalities.length === 1 &&
                String(config.responseModalities[0]).toUpperCase() === String(Modality.TEXT).toUpperCase();
            if (hasTextOnly) {
                config.responseModalities = [Modality.AUDIO];
                config.outputAudioTranscription = config.outputAudioTranscription ?? {};
            }
        }

        if (outputMode !== 'listen-only') {
            return;
        }

        // Listen-only never renders an avatar video track.
        GeminiRealtime.removeVideoOutput(config, params.Model);

        if (profile.SupportsTextOnlyResponseModality) {
            config.responseModalities = [Modality.TEXT];
            delete config.speechConfig;
            delete config.outputAudioTranscription;
        } else {
            config.responseModalities = [Modality.AUDIO];
            config.outputAudioTranscription = config.outputAudioTranscription ?? {};
        }

        const listenOnly = GeminiRealtime.resolveEffectiveListenOnly(params);
        if (listenOnly?.TurnCadence !== 'vad-silent') {
            config.realtimeInputConfig = {
                ...(config.realtimeInputConfig ?? {}),
                automaticActivityDetection: { disabled: true },
            };
        }
    }

    /**
     * Renders the requested avatar when the model can on this endpoint: video output and the avatar's name, at the
     * bitrate the deployment asks for (`MJ_GEMINI_AVATAR_VIDEO_BITRATE_BPS`, 2 Mbps by default; `0` leaves the field out).
     * Otherwise the session stays audio-only and one line says why. Either way a VIDEO modality or an `avatarConfig` from
     * the config bag is removed: an avatar comes only from the session's avatar request. Applied last, like the legality
     * rules. Every session's setup comes from here: the browser mint, the relay's setup and server-side sessions.
     */
    private applyAvatarOutput(config: LiveConnectConfig, params: RealtimeSessionParams): void {
        const request = params.Avatar;
        const reason = request ? this.avatarUnavailableReason(request, params.Model) : undefined;
        if (request && !reason) {
            const videoBitrateBps = ResolveGeminiAvatarVideoBitrateBps();
            config.responseModalities = [Modality.VIDEO];
            config.avatarConfig = videoBitrateBps === null ? { avatarName: request.AvatarID.trim() } : { avatarName: request.AvatarID.trim(), videoBitrateBps };
            return;
        }
        GeminiRealtime.removeVideoOutput(config, params.Model);
        if (request && reason) {
            console.warn(this.avatarUnavailableMessage(request, params.Model, reason));
        }
    }

    /** Why this session can't render the requested avatar, or `undefined` when it can. */
    private avatarUnavailableReason(request: RealtimeAvatarSettings, model: string): RealtimeAvatarUnavailableReason | undefined {
        if ((request.Kind ?? 'preset') === 'custom') {
            return 'custom-disabled';
        }
        if (!ResolveGeminiLiveProfile(model, this.Endpoint).SupportsAvatarOutput) {
            return 'endpoint';
        }
        return request.AvatarID?.trim() ? undefined : 'unknown-avatar';
    }

    /** The one log line for an avatar the session asked for and won't render. */
    private avatarUnavailableMessage(request: RealtimeAvatarSettings, model: string, reason: RealtimeAvatarUnavailableReason): string {
        const why: Record<RealtimeAvatarUnavailableReason, string> = {
            endpoint: `${model} on ${GEMINI_ENDPOINT_NAMES[this.Endpoint]} renders no avatar`,
            bridged: "a session on the server whose host can't publish video into a room",
            phone: 'a phone caller sees no video',
            'custom-disabled': 'custom avatars are not enabled',
            'unknown-avatar': 'the request names no avatar',
            'no-binding': 'the persona has no avatar on this vendor',
            host: 'the app showing the call asks for no agent video',
            browser: 'the browser cannot play the avatar',
            'decoder-missing': 'the meeting host has no usable video decoder',
            'decoder-failed': "the meeting bot's decoders kept failing",
            'publish-failed': 'the meeting room refused the video track',
            'video-off': "the agent's video setting is off",
        };
        const persona = request.PersonaName ? ` (persona ${request.PersonaName})` : '';
        return `[GeminiRealtime] Avatar "${request.AvatarID}"${persona} not used: ${why[reason]}. The call is audio only. Reason: ${reason}.`;
    }

    /** Removes a VIDEO response modality and any `avatarConfig` that came from somewhere other than an avatar request. */
    private static removeVideoOutput(config: LiveConnectConfig, model: string): void {
        if (config.avatarConfig !== undefined) {
            delete config.avatarConfig;
            console.warn(`[GeminiRealtime] Dropped \`avatarConfig\` from the session config for ${model}: an avatar comes only from the session's avatar request.`);
        }
        const modalities = config.responseModalities ?? [];
        if (modalities.includes(Modality.VIDEO)) {
            const rest = modalities.filter((m) => m !== Modality.VIDEO);
            config.responseModalities = rest.length > 0 ? rest : [Modality.AUDIO];
            console.warn(`[GeminiRealtime] Dropped the VIDEO response modality for ${model}: video output comes only from an avatar request the model can render.`);
        }
    }

    /**
     * A server-side session (a meeting bot) asks for an avatar only when its host publishes the video into a room
     * (`Delivery: 'room'`, a bot that decodes it). Anywhere else nothing on the server can show it: returns the params
     * without the request, logging the reason once. A phone call never gets here with a request: its session prep asks
     * for none (`'phone'`).
     */
    private withoutAvatarOnServer(params: RealtimeSessionParams): RealtimeSessionParams {
        if (!params.Avatar || params.Avatar.Delivery === 'room') {
            return params;
        }
        console.warn(this.avatarUnavailableMessage(params.Avatar, params.Model, 'bridged'));
        return { ...params, Avatar: undefined };
    }

    /**
     * What the mint tells the call about the avatar the session asked for: granted, or audio only and why. `undefined` when
     * it asked for none. Read from the connect config {@link BuildConnectConfig} built, so it says what the session does:
     * an `avatarConfig` there is the grant. Every Gemini driver returns it on its minted config.
     *
     * @param params The session parameters (the avatar request).
     * @param config The connect config the session was built with.
     */
    protected AvatarStatusFor(params: RealtimeSessionParams, config: LiveConnectConfig): RealtimeAvatarStatus | undefined {
        const request = params.Avatar;
        if (!request) {
            return undefined;
        }
        if (config.avatarConfig) {
            return { Requested: true, Granted: true };
        }
        const reason = this.avatarUnavailableReason(request, params.Model);
        return reason ? { Requested: true, Granted: false, Reason: reason } : { Requested: true, Granted: false };
    }

    /**
     * What became of a server-side session's avatar request: {@link AvatarStatusFor}, except that a session whose host
     * can't publish the avatar (no `Delivery: 'room'`) is audio only as `bridged`. `undefined` without a request.
     *
     * @param params The session parameters as the host passed them (the avatar request included).
     * @param config The connect config the session was built with.
     */
    private serverAvatarStatus(params: RealtimeSessionParams, config: LiveConnectConfig): RealtimeAvatarStatus | undefined {
        const status = this.AvatarStatusFor(params, config);
        if (!status || status.Granted || params.Avatar?.Delivery === 'room') {
            return status;
        }
        return { ...status, Reason: 'bridged' };
    }

    /**
     * The minted session config's avatar block: present only when this session renders an avatar, so the browser driver
     * knows to expect video parts, their encoding, and whether they carry the voice.
     *
     * @param config The connect config the session was built with.
     * @param profile The model's profile on this driver's endpoint.
     */
    protected AvatarPactFor(config: LiveConnectConfig, profile: GeminiLiveResolvedProfile): JSONObject {
        if (!config.avatarConfig) {
            return {};
        }
        return { avatar: { output: true, encoding: profile.AvatarOutputEncoding ?? null, audioMuxed: profile.AvatarAudioMuxed ?? true } };
    }

    /**
     * Keeps session resumption off a zero-data-retention session, even when the config bag asks
     * for it: Google stores resumable session state, which such a model promises not to do.
     * Applied after the bag merge, like the legality rules, so the bag cannot turn it back on.
     */
    private static applyZeroDataRetention(config: LiveConnectConfig, params: RealtimeSessionParams): void {
        if (!params.ZeroDataRetention || config.sessionResumption === undefined) {
            return;
        }
        delete config.sessionResumption;
        console.warn(`[GeminiRealtime] Dropped \`sessionResumption\` for ${params.Model}: the model is served under zero data retention, and resumption stores session data on Google's side.`);
    }

    /**
     * Enforces what the TARGET model, on the session's endpoint, actually accepts, and states what MJ
     * wants rather than inheriting a provider default.
     *
     * Every rule here fails at SESSION MINT if broken — upstream of all UI code, the same failure
     * class as an illegal tool name — so none of it can be left to discover at connect time. Facts
     * come from the resolved {@link ResolveGeminiLiveProfile} table; see
     * `plans/realtime/gemini-3-8-live.md` §3 for their sourcing.
     */
    private applyModelLegality(config: LiveConnectConfig, params: RealtimeSessionParams): void {
        const profile = ResolveGeminiLiveProfile(params.Model, this.Endpoint);
        // The catalog's ModelConfiguration.Realtime reaches a driver folded into the session Config
        // BAG as neutral keys (the same route `turnDetection` already travels), not as a field on
        // RealtimeSessionParams — so read it from there. A shared key read here belongs in
        // GEMINI_SHARED_KEYS_APPLIED_AFTER_MERGE; otherwise the scrub logs it as a key Gemini Live
        // does not apply.
        const bag: Record<string, unknown> = AsConfigRecord(params.Config) ?? {};
        const reasoning = GeminiRealtime.readObject(bag['reasoning']);
        const turnDetection = GeminiRealtime.readObject(bag['turnDetection']);
        // Structured `reasoning.Remote.Effort` first; fall back to `reasoning.Level` / `reasoning.Effort`
        // (e.g. from model catalog metadata) or flat legacy bag keys so every source resolves.
        const effort =
            GeminiRealtime.readString(GeminiRealtime.readObject(reasoning?.['Remote'])?.['Effort']) ??
            GeminiRealtime.readString(reasoning?.['Level']) ??
            GeminiRealtime.readString(reasoning?.['level']) ??
            GeminiRealtime.readString(reasoning?.['Effort']) ??
            GeminiRealtime.readString(reasoning?.['effort']) ??
            GeminiRealtime.readString(bag['effortLevel']) ??
            GeminiRealtime.readString(bag['reasoningEffort']);
        const includeThoughts =
            reasoning?.['IncludeThoughtSummaries'] === true ||
            reasoning?.['includeThoughtSummaries'] === true ||
            reasoning?.['IncludeThoughts'] === true ||
            reasoning?.['includeThoughts'] === true ||
            bag['includeThoughts'] === true ||
            bag['includeThoughtSummaries'] === true;
        const coverageSetting = GeminiRealtime.readString(turnDetection?.['Coverage']);
        const turnSettings = NormalizeTurnDetectionSettings(turnDetection);

        // C1 — affective dialogue is REMOVED from the API on the 3.8 family; sending it errors. The
        // SDK still declares `enableAffectiveDialog` (it remains valid for 3.1), so it will not stop
        // us and the guard has to be ours.
        if (profile.AffectiveDialogRemoved && config.enableAffectiveDialog !== undefined) {
            delete config.enableAffectiveDialog;
            console.warn(
                `[GeminiRealtime] Dropped \`enableAffectiveDialog\` for ${params.Model}: affective dialogue is removed from the API on this model and sending it returns an error.`
            );
        }

        // C2 — `proactiveAudio: false` is never sent. Where proactive audio is opt-in (the 3.1 preview) false is already
        // the default, and where it is permanently on (3.8 and later) Google closes the setup with 1007, so it changes
        // nothing on any model and a model this table does not know is safe too.
        if (config.proactivity?.proactiveAudio === false) {
            const rest = { ...config.proactivity };
            delete rest.proactiveAudio;
            if (Object.keys(rest).length > 0) {
                config.proactivity = rest;
            } else {
                delete config.proactivity;
            }
            console.warn(
                `[GeminiRealtime] Dropped \`proactivity.proactiveAudio: false\` for ${params.Model}: proactive audio is off by default where it is optional, and disabling it returns an error where it is always on.`
            );
        }

        // C3 — thinking level, per model. `gemini-3.8-live` documents that thinkingConfig must be
        // omitted ENTIRELY; Extended Thinking takes low/medium/high and rejects minimal.
        const thinking = ResolveGeminiThinkingLevel(effort, profile);
        if (thinking.Warning) {
            console.warn(`[GeminiRealtime] ${thinking.Warning}`);
        }
        const effectiveLevel = thinking.Level ?? profile.DefaultThinkingLevel;
        const wantSummaries = profile.SupportsThoughtSummaries && includeThoughts;
        if (!profile.SupportsThinkingLevel && !wantSummaries) {
            // Omit the whole block, as the model page instructs — not merely the level.
            delete config.thinkingConfig;
        } else if (effectiveLevel || wantSummaries) {
            config.thinkingConfig = {
                ...(effectiveLevel ? { thinkingLevel: GeminiRealtime.MapThinkingLevel(effectiveLevel) } : {}),
                ...(wantSummaries ? { includeThoughts: true } : {}),
            };
        } else {
            delete config.thinkingConfig;
        }

        GeminiRealtime.applyTurnCoverage(config, coverageSetting, profile, params.Model);
        GeminiRealtime.applyActivityDetection(config, turnSettings, params.Model);

        // C5 / C5a / C5b — state behavior on every declaration, whatever its origin, at the thinking level the
        // session sends: gemini-4-live refuses BLOCKING above minimal thinking (1007) and accepts it at minimal.
        const toolProfile = ResolveGeminiLiveProfile(params.Model, this.Endpoint, GeminiRealtime.ThinkingLevelOf(config));
        if (config.tools) {
            for (const toolGroup of config.tools) {
                if ('functionDeclarations' in toolGroup && toolGroup.functionDeclarations) {
                    for (const fn of toolGroup.functionDeclarations) {
                        const rawBehavior = fn.behavior ? String(fn.behavior).trim().toUpperCase() : undefined;
                        if (!toolProfile.Tooling.SupportsBlockingExecution) {
                            if (rawBehavior === Behavior.BLOCKING || rawBehavior === 'BLOCKING') {
                                console.warn(
                                    `[GeminiRealtime] Forcing \`behavior: NON_BLOCKING\` for tool "${fn.name}" on ${params.Model}: ` +
                                    `blocking tool execution is not supported on this model and returns a hard error.`
                                );
                                fn.behavior = Behavior.NON_BLOCKING;
                            } else if (!rawBehavior || rawBehavior === Behavior.NON_BLOCKING || rawBehavior === 'NON_BLOCKING') {
                                fn.behavior = Behavior.NON_BLOCKING;
                            } else {
                                console.warn(
                                    `[GeminiRealtime] Unrecognized behavior value "${fn.behavior}" for tool "${fn.name}". Forcing NON_BLOCKING.`
                                );
                                fn.behavior = Behavior.NON_BLOCKING;
                            }
                        } else {
                            if (!rawBehavior) {
                                fn.behavior = Behavior.NON_BLOCKING;
                            } else if (rawBehavior === Behavior.BLOCKING || rawBehavior === 'BLOCKING') {
                                fn.behavior = Behavior.BLOCKING;
                            } else if (rawBehavior === Behavior.NON_BLOCKING || rawBehavior === 'NON_BLOCKING') {
                                fn.behavior = Behavior.NON_BLOCKING;
                            } else {
                                console.warn(
                                    `[GeminiRealtime] Unrecognized behavior value "${fn.behavior}" for tool "${fn.name}". Defaulting to NON_BLOCKING.`
                                );
                                fn.behavior = Behavior.NON_BLOCKING;
                            }
                        }
                    }
                }
            }
        }
    }

    /**
     * C4 — turn coverage is STATED, never inherited. The SDK's enum doc says coverage defaults to
     * TURN_INCLUDES_ONLY_ACTIVITY while the 3.8 model page says the default includes all video; sending it explicitly
     * makes that contradiction irrelevant. Absent config means audio only, because video frames are billed and consume
     * context, so the expensive option must be asked for rather than inherited. Only a coverage the session's endpoint
     * accepts is sent ({@link ResolveGeminiTurnCoverage}): Gemini Enterprise closes the setup on
     * TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO, so a session there that asks for it gets audio only, and one line names
     * what was asked for and what was sent. The setup the relay writes and a bridged session's both come from here.
     *
     * @param config The connect config being built.
     * @param requested The bag's `turnDetection.Coverage`, if any.
     * @param profile The model's profile on the session's endpoint.
     * @param model The model id, for the log line.
     */
    private static applyTurnCoverage(config: LiveConnectConfig, requested: string | undefined, profile: GeminiLiveResolvedProfile, model: string): void {
        const coverage = ResolveGeminiTurnCoverage(requested, profile);
        const wire = GeminiRealtime.mapTurnCoverage(coverage.Coverage);
        if (coverage.Refused !== undefined) {
            console.warn(
                `[GeminiRealtime] Turn coverage ${JSON.stringify(coverage.Refused)} is not one ${GEMINI_ENDPOINT_NAMES[profile.Endpoint]} ` +
                    `accepts for ${model} (it accepts ${profile.AcceptedTurnCoverages.join(', ')}); sent "${coverage.Coverage}" (${wire}) instead.`
            );
        }
        config.realtimeInputConfig = { ...(config.realtimeInputConfig ?? {}), turnCoverage: wire };
    }

    /**
     * Merges the mapped silence, eagerness and threshold into `automaticActivityDetection`. Gemini has no field for
     * `Mode`; a `serverVad` or `semanticVad` request gets one line and the mapped fields still apply.
     *
     * In meeting mode (`disabled: true`) nothing is merged: Gemini Live refuses a setup that sets any of these fields
     * next to `disabled: true` (close 1007), and with activity detection off they would change nothing.
     */
    private static applyActivityDetection(config: LiveConnectConfig, settings: RealtimeTurnDetectionSettings | undefined, model: string): void {
        if (settings?.Mode === 'serverVad' || settings?.Mode === 'semanticVad') {
            console.warn(`[GeminiRealtime] Turn-detection Mode "${settings.Mode}" has no Gemini Live equivalent for ${model}; Gemini ignores Mode; its own activity detection decides turns. SilenceDurationMs, Eagerness and Threshold still apply.`);
        }
        const mapped = MapGeminiActivityDetection(settings);
        if (Object.keys(mapped).length === 0) {
            return;
        }
        const existing = config.realtimeInputConfig ?? {};
        if (existing.automaticActivityDetection?.disabled === true) {
            console.warn(`[GeminiRealtime] Activity detection is disabled (meeting mode) for ${model}; SilenceDurationMs, Eagerness and Threshold are not sent, because Gemini refuses them next to disabled.`);
            return;
        }
        config.realtimeInputConfig = { ...existing, automaticActivityDetection: { ...existing.automaticActivityDetection, ...mapped } };
    }

    /** Maps MJ's turn coverage onto the SDK's {@link TurnCoverage} wire value. */
    private static mapTurnCoverage(coverage: RealtimeTurnCoverage): TurnCoverage {
        switch (coverage) {
            case 'audioActivityOnly':
                return TurnCoverage.TURN_INCLUDES_ONLY_ACTIVITY;
            case 'audioActivityAndAllVideo':
                return TurnCoverage.TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO;
        }
    }

    /**
     * Narrows a bag value to a plain object, or `undefined`.
     *
     * The session Config bag is `JSONObject`, so every nested read needs narrowing. Returning
     * `undefined` rather than throwing is deliberate: a malformed catalog value must degrade to "that
     * setting is absent" and never cost the user their voice session.
     */
    private static readObject(value: unknown): Record<string, unknown> | undefined {
        return value !== null && typeof value === 'object' && !Array.isArray(value)
            ? (value as Record<string, unknown>)
            : undefined;
    }

    /** Narrows a bag value to a non-blank trimmed string, or `undefined`. */
    private static readString(value: unknown): string | undefined {
        if (typeof value !== 'string') {
            return undefined;
        }
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : undefined;
    }

    /**
     * The thinking level a connect config sends, in MJ's lowercase form, or `undefined` when it sends none (Google's
     * default, minimal). A wire value MJ has no name for reads as none.
     */
    public static ThinkingLevelOf(config: LiveConnectConfig): GeminiThinkingLevel | undefined {
        switch (config.thinkingConfig?.thinkingLevel) {
            case ThinkingLevel.MINIMAL:
                return 'minimal';
            case ThinkingLevel.LOW:
                return 'low';
            case ThinkingLevel.MEDIUM:
                return 'medium';
            case ThinkingLevel.HIGH:
                return 'high';
            default:
                return undefined;
        }
    }

    /** Maps MJ's lowercase thinking level onto the SDK's uppercase {@link ThinkingLevel} enum. */
    public static MapThinkingLevel(level: GeminiThinkingLevel): ThinkingLevel {
        switch (level) {
            case 'minimal':
                return ThinkingLevel.MINIMAL;
            case 'low':
                return ThinkingLevel.LOW;
            case 'medium':
                return ThinkingLevel.MEDIUM;
            case 'high':
                return ThinkingLevel.HIGH;
        }
    }

    /**
     * Maps Core {@link RealtimeToolDefinition}s up to Gemini {@link FunctionDeclaration}s.
     *
     * The Core `ParametersSchema` is a JSON-schema object, so it rides in `parametersJsonSchema`
     * (the SDK's JSON-schema slot) rather than the OpenAPI-style `parameters` slot.
     *
     * In Gemini Live, function calling defaults to asynchronous execution (`Behavior.NON_BLOCKING`).
     * On models that forbid synchronous blocking execution (e.g. `gemini-3.8-live-extended-thinking`, or
     * `gemini-4-live` above minimal thinking), `Behavior.BLOCKING` is refused locally and forced to
     * `Behavior.NON_BLOCKING` with a warning, preventing a hard error from the Live API server. Pass the
     * thinking level the session sends: on a model with deep-thinking facts it decides the rule.
     *
     * Inside {@link BuildConnectConfig} this is not the final word: the thinking level is settled only at the end of
     * the build, so `applyModelLegality` states every declaration's behavior again at that level. That second pass is
     * the authority; this one serves callers that map tools on their own.
     */
    public static MapToolsToFunctionDeclarations(
        tools: RealtimeToolDefinition[],
        model?: string,
        requestedBehavior?: Behavior | string,
        thinkingLevel?: GeminiThinkingLevel
    ): FunctionDeclaration[] {
        const profile = ResolveGeminiLiveProfile(model, 'developer', thinkingLevel);
        const normalized = typeof requestedBehavior === 'string' ? requestedBehavior.trim().toUpperCase() : requestedBehavior;
        let behavior: Behavior;

        if (normalized === Behavior.BLOCKING || normalized === 'BLOCKING') {
            if (!profile.Tooling.SupportsBlockingExecution) {
                console.warn(
                    `[GeminiRealtime] Forcing \`behavior: NON_BLOCKING\` for tools on ${model ?? 'model'}: ` +
                    `blocking tool execution is not supported on this model and returns a hard error.`
                );
                behavior = Behavior.NON_BLOCKING;
            } else {
                behavior = Behavior.BLOCKING;
            }
        } else if (normalized === Behavior.NON_BLOCKING || normalized === 'NON_BLOCKING') {
            behavior = Behavior.NON_BLOCKING;
        } else if (normalized) {
            console.warn(
                `[GeminiRealtime] Unrecognized behavior value "${requestedBehavior}". Defaulting to NON_BLOCKING.`
            );
            behavior = Behavior.NON_BLOCKING;
        } else {
            behavior = Behavior.NON_BLOCKING;
        }

        return tools.map((tool) => ({
            name: tool.Name,
            description: tool.Description,
            parametersJsonSchema: tool.ParametersSchema,
            behavior,
        }));
    }

    /**
     * Extracts scheduling hints (`__mj_scheduling` or legacy `scheduling`) from the tool output,
     * strips both keys so they do not leak into the model's response payload, resolves the scheduling
     * directive accepting both 'INTERRUPT' and 'INTERRUPTED', and warns on unrecognized values or
     * unsupported models (delegates normalization to Core `ExtractToolSchedulingHint`).
     */
    public static ExtractAndResolveScheduling(
        parsed: Record<string, unknown>,
        supportsScheduling: boolean,
        toolName: string
    ): FunctionResponseScheduling | undefined {
        const hint = ExtractToolSchedulingHint(parsed, toolName, 'GeminiRealtime');
        if (!hint) {
            return undefined;
        }

        const schedStr = hint === 'silent' ? 'SILENT' : hint === 'whenIdle' ? 'WHEN_IDLE' : 'INTERRUPT';
        if (!supportsScheduling) {
            console.warn(
                `[GeminiRealtime] Dropping scheduling hint "${schedStr}" for tool "${toolName}": ` +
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
}

/**
 * Concrete {@link IRealtimeSession} backed by a Gemini Live {@link GeminiLiveSession}.
 *
 * Owns the inbound translation (Gemini {@link LiveServerMessage} → Core events) and the outbound
 * translation (Core calls → Gemini send methods). It is created by {@link GeminiRealtime.StartSession}
 * and never instantiated directly by consumers.
 */
class GeminiRealtimeSession extends BaseRealtimeSession {
    /**
     * Gemini Live consumes **16 kHz** PCM input ({@link GEMINI_INPUT_AUDIO_MIME_TYPE}) and emits 24 kHz. A
     * server-bridged host reads these to resample room audio correctly — without it the bridge feeds Gemini
     * 24 kHz audio it can't parse, so the agent never responds (while client-direct works, as the browser
     * negotiates the rate). See `plans/realtime/realtime-core-host-convergence.md`.
     */
    public readonly InputSampleRate = 16000;
    public readonly OutputSampleRate = 24000;

    private live: GeminiLiveSession | null = null;
    private profile: GeminiLiveModelProfile;
    private zeroDataRetention = false;
    private contextWindowCompressionEnabled = true;
    private videoStreamActive = false;

    private readonly driverFacts: Readonly<RealtimeDriverFacts>;

    /**
     * @param driverFacts The creating driver's static facts, passed in so a subclass driver's own
     * ceiling wins; direct construction defaults to Gemini's.
     */
    constructor(
        profile?: GeminiLiveModelProfile,
        driverFacts: Readonly<RealtimeDriverFacts> = GeminiRealtime.DriverFacts,
        model?: BaseRealtimeModel
    ) {
        super(model);
        this.profile = profile ?? GEMINI_LIVE_FALLBACK_PROFILE;
        this.driverFacts = driverFacts;
    }

    public SetZeroDataRetention(on: boolean): void {
        this.zeroDataRetention = on;
    }

    /** Records whether `contextWindowCompression` is enabled in the effective connect config. */
    public SetContextWindowCompressionEnabled(enabled: boolean): void {
        this.contextWindowCompressionEnabled = enabled;
    }

    /** Clears the uncompressed video stream cap when inbound video stops. */
    public ClearVideoLimit(): void {
        if (!this.videoStreamActive) {
            return;
        }
        this.videoStreamActive = false;
        this.ArmConnectionDurationTimer();
    }

    protected override get DefaultCallDurationSeconds(): number | undefined {
        return GEMINI_LIVE_CONNECTION_SECONDS;
    }

    protected override get RuntimeCallDurationSeconds(): number | undefined {
        return this.videoStreamActive && !this.contextWindowCompressionEnabled
            ? GEMINI_LIVE_UNCOMPRESSED_VIDEO_CONNECTION_SECONDS
            : undefined;
    }

    protected override get DefaultTrustsNativeResumption(): boolean {
        return !this.zeroDataRetention;
    }

    protected override get RequiresPostTurnResumptionHandle(): boolean {
        return true;
    }

    public override get TrustsNativeResumption(): boolean {
        return !this.zeroDataRetention && super.TrustsNativeResumption;
    }

    private outputHandler: ((chunk: ArrayBuffer) => void) | null = null;
    private videoFrameHandler: ((frame: RealtimeVideoFrame) => void) | null = null;
    private transcriptHandler: ((t: RealtimeTranscript) => void) | null = null;
    private toolCallHandler: ((call: RealtimeToolCall) => void) | null = null;
    private interruptionHandler: (() => void) | null = null;
    private usageHandler: ((u: RealtimeUsage) => void) | null = null;
    private errorHandler: ((error: RealtimeSessionError) => void) | null = null;

    /** Accumulates in-flight thought text deltas until finalized on turn completion. */
    private pendingThoughtText = '';
    private readonly pendingTranscripts: Record<RealtimeTranscript['Role'], string> = { user: '', assistant: '' };

    /** MIME types of model output this session dropped, so each is reported once. */
    private droppedOutputTypes = new Set<string>();

    /** Reports the input frames {@link SendInput} drops, once per kind and type. */
    private readonly droppedInput = new RealtimeDroppedInputReporter('GeminiRealtime', 'Gemini Live takes PCM audio and JPEG or PNG video frames');

    /**
     * Fingerprint of the tool set bound at connect time (set via {@link SetConnectTimeTools});
     * {@link RegisterTools} compares against it to no-op identical re-registrations.
     * Defaults to the empty set's fingerprint for sessions started without tools.
     */
    private connectTimeToolsFingerprint = GeminiRealtimeSession.toolSetFingerprint([]);

    /**
     * Whether a model turn is currently being generated. Minimal turn tracking mirroring the
     * client driver: set when model output arrives (Gemini has no `response.created`-style frame,
     * so the first `modelTurn` content is the signal; an avatar's video sets it only while the
     * model's answer is under way, since Vertex AI streams it between answers too) and eagerly
     * when this session itself sends a turn-triggering client content; cleared on `turnComplete`,
     * `interrupted`, and a tool-call frame (the model yields the floor pending the result).
     * Consumed by {@link enqueueOrRun}: on Gemini Live ANY client content sent mid-turn
     * INTERRUPTS the in-flight generation, so interim-update sends are deferred rather than sent
     * into an active turn.
     */
    private responseActive = false;

    /**
     * Client-content sends deferred while a turn is in flight; drained in order when the turn
     * completes (the drain stops at the first send that itself starts a new turn). Cleared on
     * {@link Close} so a closed session never replays stale sends.
     */
    private queuedSends: Array<() => void> = [];

    /**
     * Whether a context note left the client turn open. {@link SendContextNote} sends `turnComplete: false`, which tells
     * Gemini more input is coming, and Gemini then holds all generation, the continuation after a tool result included,
     * until a `turnComplete: true` arrives. Set when a note goes out; cleared when {@link SendToolResult} closes the
     * turn, at the model's `turnComplete` (its generation took the note in), and on {@link Close}.
     */
    private openClientTurn = false;

    /**
     * Whether this session runs in MEETING mode — Gemini's automatic activity detection is disabled, so the
     * model never auto-responds to room audio. The bridge drives turns manually instead: an `activityStart`
     * opens an input window on the first audio, and `RequestSpokenUpdate` sends `activityEnd` to commit the
     * turn and elicit one response. Set by the driver from the connect config. See the §4 design.
     */
    private meetingMode = false;

    /** In meeting mode, whether a manual input window (`activityStart` … pending `activityEnd`) is open. */
    private manualActivityOpen = false;

    /** Meeting-mode watchdog: clears a latched {@link responseActive} if an `activityEnd` elicits no turn. */
    private meetingResponseWatchdog?: ReturnType<typeof setTimeout>;

    /**
     * Set while a turn that ended in `turnComplete` waits for `interactionStatus: IDLE` (a profile whose idle signal is
     * `interactionStatus`): Google is still working, so the turn stays open and sends stay queued. Cleared at the turn
     * boundary, and by {@link GEMINI_INTERACTION_IDLE_BACKSTOP_MS} when IDLE never comes.
     */
    private interactionIdleBackstop?: ReturnType<typeof setTimeout>;

    /** Opens this session's Live connections; set by the driver before {@link Open}. */
    private connector: GeminiSessionConnector | null = null;

    /**
     * Routes model parts, turn boundaries and avatar usage when the driver granted an avatar to a host that publishes it
     * into a room; null on every other session, whose output is PCM only.
     */
    private avatarOutput: GeminiBridgedAvatarOutput | null = null;

    /** The MSE type of a granted avatar's pieces, from the model's profile; declared on the outbound video track. */
    private avatarEncoding?: string;

    /** What became of the session's avatar request (see {@link IRealtimeSession.AvatarStatus}); set by the driver. */
    public AvatarStatus?: RealtimeAvatarStatus;

    /**
     * Whether the session is moving to a new connection: from the start of a move until Google
     * confirms the new connection's setup (`setupComplete`). Input waits meanwhile, in
     * {@link queuedSends} and {@link heldAudio}: the connection being replaced resumes from a handle
     * issued before the move, so what it receives never reaches the new one, and Google drops input
     * that reaches the new one before its setup completes. The first connection needs no flag:
     * {@link Open} returns only once its setup is confirmed.
     */
    private moving = false;

    /** Input audio that came during a move, sent on the new connection once it is ready. */
    private heldAudio: RealtimeInputFrame[] = [];

    /** Bytes in {@link heldAudio}, kept under {@link MAX_HELD_INPUT_AUDIO_BYTES}. */
    private heldAudioBytes = 0;

    /** A turn's `turnComplete` came while a tool call was pending: the turn ends once the last pending call's result goes out. */
    private turnEndAwaitsToolResults = false;

    /** Last connection number handed out by {@link openConnection}. */
    private issuedConnections = 0;

    /**
     * Number of the connection in use. Callbacks from any other connection (one that was replaced,
     * closed, or is still opening) are ignored, so a replaced socket's close can't end the session
     * that replaced it. `0` while no connection is in use.
     */
    private currentConnection = 0;

    /** Sets how this session opens its Live connections. Called by the driver before {@link Open}. */
    public SetConnector(connector: GeminiSessionConnector): void {
        this.connector = connector;
    }

    /**
     * Records what became of the session's avatar request. A granted one (a server-side session whose host publishes the
     * avatar into a room) sends the model's MP4 pieces as frames to {@link OnVideoFrame} (marked `Idle` outside an
     * answer), keeps PCM to turns without video, marks the model generating for its answer's media only, and reports the
     * avatar's video seconds through {@link OnUsage}. Called by the driver before {@link Open}.
     *
     * @param status The avatar status, or `undefined` when the session asked for no avatar.
     * @param encoding The avatar's MSE type from the model's profile.
     */
    public SetAvatar(status: RealtimeAvatarStatus | undefined, encoding: string | undefined): void {
        this.AvatarStatus = status;
        this.avatarEncoding = encoding;
        this.avatarOutput = status?.Granted
            ? new GeminiBridgedAvatarOutput({
                  OnVideoFrame: (frame) => this.videoFrameHandler?.(frame),
                  OnPcm: (pcm) => this.outputHandler?.(pcm),
                  OnVideoSeconds: (seconds) => this.usageHandler?.({ InputTokens: 0, OutputTokens: 0, OutputTokenDetails: { VideoSeconds: seconds } }),
                  OnAnswer: () => this.markAnswering(),
                  Report: (message) => console.warn(message),
              })
            : null;
    }

    /**
     * Opens the first connection and puts it to use once Google confirms its setup (`setupComplete`): input sent before
     * that is dropped, so nothing (the initial context, the first audio) goes out until then. Called by the driver once
     * the session is configured.
     *
     * @throws When the connection closes or fails before Google confirms its setup, or no confirmation comes in time.
     */
    public async Open(): Promise<void> {
        const opened = await this.openConnection(undefined);
        await GeminiRealtimeSession.awaitSetup(opened);
        this.useConnection(opened);
    }

    /**
     * Whether a turn is in progress. A turn opens at its first sign: the user's first transcribed words (outside meeting
     * mode, where room speech is no turn until the bridge commits one), a spoken update this session sends, or the
     * model's output (a transcription delta, a thought, a tool call, or an audio part, which in an avatar session must
     * play as the voice; the video an avatar streams between turns never opens one). It closes at the turn's
     * `turnComplete` once no tool call is pending, or when the last pending call's result goes out after that; at a
     * meeting-mode commit that produced no turn; and at a resume. The session moves to a new connection only between
     * turns.
     */
    public get IsTurnOpen(): boolean {
        return this.turnOpen;
    }

    /** Sets MEETING mode (manual turn-taking). Called by the driver from the connect config at start. */
    public SetMeetingMode(on: boolean): void {
        this.meetingMode = on;
    }

    /**
     * @inheritdoc — Gemini Live's activity detection is fixed at **connect** time, so the turn mode can't be
     * changed on a live socket (it would need a reconnect). Reported `false` so the container leaves a
     * Gemini agent in its start mode rather than calling an unsupported reconfigure. {@link Reconfigure} is
     * intentionally omitted.
     */
    public get Capabilities(): RealtimeSessionCapabilities {
        const inbound: RealtimeTrackDescriptor[] = [{ Modality: 'audio', Direction: 'inbound' }];
        if (this.profile.SupportsInboundVideo) {
            inbound.push({
                Modality: 'video',
                Direction: 'inbound',
                Encoding: 'image/jpeg',
                // The model's own ceiling from the profile table; a bridged host paces frames to it.
                Rate: this.profile.MaxInboundVideoRate,
                UsageBasis: ['tokens', 'frames'] as const,
                RequiresConsent: true,
            });
        }
        const outbound: RealtimeTrackDescriptor[] = [{ Modality: 'audio', Direction: 'outbound' }];
        if (this.avatarOutput) {
            // A granted avatar: its MP4 pieces reach the host as frames through OnVideoFrame.
            outbound.push({ Modality: 'video', Direction: 'outbound', ...(this.avatarEncoding ? { Encoding: this.avatarEncoding } : {}) });
        }
        return {
            ...this.driverFacts,
            CanReconfigureTurnMode: false,
            // Live 1 still takes turns with proactive audio. Meeting mode always lets the host drive turns.
            FullDuplex: (this.profile.FullDuplex ?? this.profile.ProactiveAudioAlwaysOn) && !this.meetingMode,
            SupportsDynamicToolSet: GeminiRealtime.SupportsDynamicToolSet,
            SupportedInboundTracks: inbound,
            MaxInboundVideoStreams: ResolveGeminiMaxInboundVideoStreams(this.profile),
            SupportedOutboundTracks: outbound,
            ProvidesThoughtSummaries: this.profile.SupportsThoughtSummaries,
            SupportsAsynchronousReasoning: !this.profile.Tooling.SupportsBlockingExecution,
            SupportsTextOnlyOutput: this.profile.SupportsTextOnlyResponseModality,
            SupportsSilentAudioMode: true,
            UsageBases: this.profile.SupportsInboundVideo ? ['tokens', 'seconds', 'frames'] : ['tokens', 'seconds'],
        };
    }

    /**
     * Seeds the conversation with prior context as a client-content turn (not turn-complete), so the
     * model has the same starting history a loop agent would assemble.
     */
    public SeedInitialContext(context: string): void {
        const turns: Content[] = [{ role: 'user', parts: [{ text: context }] }];
        this.requireLive().sendClientContent({ turns, turnComplete: false });
    }

    /**
     * @inheritdoc
     *
     * Audio goes out as `audio` in the frame's PCM format (16 kHz PCM when the frame names none).
     * Video goes out as `video` when the frame is a JPEG or PNG image, the types Gemini Live accepts.
     * Anything else is dropped and reported once per type, never sent as the wrong kind.
     *
     * While the session moves to a new connection, audio is held (the latest 2 s) and goes out on
     * the new connection once it is ready; a video frame is dropped, as the next one follows.
     */
    public SendInput(frame: RealtimeInputFrame): void {
        if (frame.Kind === 'video') {
            if (!this.moving) {
                this.sendVideoInput(frame);
            }
            return;
        }
        if (this.moving) {
            this.holdAudio(frame);
            return;
        }
        this.sendAudioInput(frame);
    }

    /**
     * Holds an audio frame during a move, keeping the latest {@link MAX_HELD_INPUT_AUDIO_BYTES}; older audio goes first.
     * The bytes are copied, so a host that reuses its buffers can't change what is held.
     */
    private holdAudio(frame: RealtimeInputFrame): void {
        this.heldAudio.push({ ...frame, Data: frame.Data.slice(0) });
        this.heldAudioBytes += frame.Data.byteLength;
        while (this.heldAudioBytes > MAX_HELD_INPUT_AUDIO_BYTES && this.heldAudio.length > 1) {
            this.heldAudioBytes -= this.heldAudio.shift()?.Data.byteLength ?? 0;
        }
    }

    /** Sends the audio held during a move on the connection now in use, oldest first. */
    private sendHeldAudio(): void {
        const held = this.heldAudio;
        this.heldAudio = [];
        this.heldAudioBytes = 0;
        for (const frame of held) {
            this.sendAudioInput(frame);
        }
    }

    private sendAudioInput(frame: RealtimeInputFrame): void {
        const mimeType = frame.MimeType ?? GEMINI_INPUT_AUDIO_MIME_TYPE;
        if (!IsPcmAudioMimeType(mimeType)) {
            this.droppedInput.Report(frame);
            return;
        }
        const live = this.requireLive();
        // Meeting mode: automatic activity detection is OFF, so audio is only processed inside an explicit
        // activity window. Open one lazily on the first audio after the last turn was committed — the window
        // stays open (accumulating what the agent hears) until RequestSpokenUpdate sends `activityEnd`.
        // Only audio opens it: a video frame is not speech.
        if (this.meetingMode && !this.manualActivityOpen) {
            live.sendRealtimeInput({ activityStart: {} });
            this.manualActivityOpen = true;
            RealtimeDiagLog('[GeminiRealtime][diag] meeting: activityStart — opened input window on first audio (now accumulating room audio)');
        }
        live.sendRealtimeInput({ audio: { data: GeminiRealtimeSession.arrayBufferToBase64(frame.Data), mimeType } });
    }

    private sendVideoInput(frame: RealtimeInputFrame): void {
        const mimeType = frame.MimeType?.trim().toLowerCase();
        if (!mimeType || !GEMINI_VIDEO_INPUT_MIME_TYPES.has(mimeType)) {
            this.droppedInput.Report(frame);
            return;
        }
        const wasInactive = !this.videoStreamActive;
        this.videoStreamActive = true;
        if (wasInactive && !this.contextWindowCompressionEnabled) {
            // Re-arm connection duration timer under the 120s uncompressed video cap.
            this.ArmConnectionDurationTimer();
        }
        this.requireLive().sendRealtimeInput({ video: { data: GeminiRealtimeSession.arrayBufferToBase64(frame.Data), mimeType } });
    }

    /**
     * @inheritdoc
     *
     * Gemini Live binds its tool set at connect time via {@link LiveConnectConfig.tools}; the
     * provider does not support re-declaring tool schemas on an already-open session. Per the
     * contract's idempotency rule:
     * - A post-start set IDENTICAL to the connect-time set (`params.Tools` at `StartSession`,
     *   compared order-insensitively) is a **silent no-op**.
     * - A DIFFERENT set is unsupported: it logs a clear warning and does **nothing** — it is
     *   never injected into the conversation as content (that would degrade the conversation
     *   without making the tools callable).
     */
    public async RegisterTools(tools: RealtimeToolDefinition[]): Promise<void> {
        if (GeminiRealtimeSession.toolSetFingerprint(tools) === this.connectTimeToolsFingerprint) {
            return; // identical to the connect-time set — silent no-op
        }
        console.warn(
            'GeminiRealtimeSession.RegisterTools: Gemini Live binds its tool set at connect time and cannot ' +
            're-declare schemas on an open session. The requested set differs from the connect-time set and is ' +
            'IGNORED — pass the full tool set via RealtimeSessionParams.Tools at StartSession.'
        );
    }

    /**
     * Records the tool set the driver bound at connect time so {@link RegisterTools} can
     * apply the contract's idempotency rule. Called by {@link GeminiRealtime.StartSession}.
     */
    public SetConnectTimeTools(tools: RealtimeToolDefinition[]): void {
        this.connectTimeToolsFingerprint = GeminiRealtimeSession.toolSetFingerprint(tools);
    }

    /** Canonical, order-insensitive fingerprint of a tool set for identity comparison. */
    private static toolSetFingerprint(tools: RealtimeToolDefinition[]): string {
        return JSON.stringify(
            [...tools]
                .sort((a, b) => a.Name.localeCompare(b.Name))
                .map((t) => ({ Name: t.Name, Description: t.Description, ParametersSchema: t.ParametersSchema }))
        );
    }

    /** @inheritdoc */
    public OnOutput(handler: (chunk: ArrayBuffer) => void): void {
        this.outputHandler = handler;
    }

    /** @inheritdoc */
    public OnVideoFrame(handler: (frame: RealtimeVideoFrame) => void): void {
        this.videoFrameHandler = handler;
    }

    /** @inheritdoc */
    public OnTranscript(handler: (t: RealtimeTranscript) => void): void {
        this.transcriptHandler = handler;
    }

    /** @inheritdoc */
    public OnToolCall(handler: (call: RealtimeToolCall) => void): void {
        this.toolCallHandler = handler;
    }

    /** @inheritdoc */
    public OnInterruption(handler: () => void): void {
        this.interruptionHandler = handler;
    }

    /** @inheritdoc */
    public OnUsage(handler: (u: RealtimeUsage) => void): void {
        this.usageHandler = handler;
    }

    /** @inheritdoc */
    public OnError(handler: (error: RealtimeSessionError) => void): void {
        this.errorHandler = handler;
    }

    private hasResumedOnce = false;

    private get canAttemptReconnect(): boolean {
        return (
            !this.TrustsNativeResumption ||
            this.ResumptionHandle !== null ||
            this.hasResumedOnce ||
            this.conversationMemory.Seed().Entries.length > 0 ||
            this.IsReconnecting
        );
    }

    protected override onReconnecting(reason: string): void {
        RealtimeDiagLog(`[GeminiRealtime] Resuming the session on a new connection (${reason})`);
        this.moving = true;
    }

    protected override onReconnectFailed(error: Error, code: RealtimeReconnectFailureCode = 'reconnect-failed'): void {
        this.moving = false;
        this.heldAudio = [];
        this.heldAudioBytes = 0;
        if (this.closedByConsumer) {
            return;
        }
        super.onReconnectFailed(error, code);
    }

    protected override formatReconnectFailureMessage(error: Error, _code: RealtimeReconnectFailureCode): string {
        return `Gemini Live connection was lost and could not be resumed: ${error.message}`;
    }

    protected override emitSessionError(error: RealtimeSessionError): void {
        this.errorHandler?.(error);
    }

    /**
     * Surfaces a websocket-level failure as a FATAL session error — the transport is gone,
     * so the consumer (e.g. the session runner) should finalize cleanly instead of idling.
     * When the session can be resumed, the error is only logged: a websocket `error` is always
     * followed by a `close`, and {@link HandleTransportClose} resumes from there.
     */
    public HandleTransportError(message: string): void {
        if (this.canAttemptReconnect) {
            RealtimeDiagLog(`[GeminiRealtime] Transport error, resuming on close: ${message}`);
            return;
        }
        this.errorHandler?.({ Message: message, Fatal: true });
    }

    /**
     * Handles a close of the current connection that the consumer did not ask for. When Google
     * issued a resumption handle (or when native resumption is disabled/untrusted and the session
     * reseeds from conversation memory, including under ZeroDataRetention), the session reconnects;
     * otherwise the close surfaces as a fatal error, as before (expected closes, after {@link Close},
     * stay silent).
     */
    public HandleTransportClose(code?: number, reason?: string): void {
        if (this.closedByConsumer) {
            return;
        }
        if (this.canAttemptReconnect) {
            void this.TriggerReconnect('connection-lost');
            return;
        }
        const detail = [code != null ? `code ${code}` : null, reason || null].filter(Boolean).join(' — ');
        this.errorHandler?.({ Message: `Gemini Live session closed unexpectedly${detail ? ` (${detail})` : ''}`, Fatal: true });
    }

    /**
     * Opens a connection through the driver's connector. Its callbacks act only while it is the
     * connection in use, so events from one that was replaced, closed, or is still opening are
     * dropped; its `setupComplete`, and a close or error before it, settle its
     * {@link GeminiOpenedConnection.Setup} whether or not it is in use yet. It becomes the
     * connection in use through {@link useConnection}, which lets the old connection keep
     * delivering events while a planned move is in progress.
     */
    private async openConnection(handle: string | undefined): Promise<GeminiOpenedConnection> {
        if (!this.connector) {
            throw new Error('Gemini realtime session has no connector; the driver must call SetConnector before Open.');
        }
        const number = ++this.issuedConnections;
        const isCurrent = (): boolean => number === this.currentConnection;
        const setup = new RealtimeConnectionSetup();
        const live = await this.connector(handle, {
            OnMessage: (message) => {
                if (message.setupComplete) {
                    setup.Confirm();
                }
                if (isCurrent()) {
                    this.HandleServerMessage(message);
                }
            },
            OnError: (event) => {
                setup.Fail(new Error(`Gemini Live connection failed before confirming its setup: ${event?.message ?? 'websocket error'}`));
                if (isCurrent()) {
                    this.HandleTransportError(event?.message ?? 'Gemini Live websocket error');
                }
            },
            OnClose: (event) => {
                setup.Fail(new Error(`Gemini Live closed the connection before confirming its setup (${event?.code}): ${event?.reason || 'no reason given'}`));
                if (isCurrent()) {
                    this.HandleTransportClose(event?.code, event?.reason);
                }
            },
        });
        return { Live: live, ConnectionNumber: number, Setup: setup };
    }

    /** Waits for Google to confirm a new connection's setup. On failure the connection is closed and the error rethrown. */
    private static async awaitSetup(opened: GeminiOpenedConnection): Promise<void> {
        try {
            await opened.Setup.Wait();
        } catch (error) {
            GeminiRealtimeSession.closeQuietly(opened.Live);
            throw error;
        }
    }

    /** Makes an opened connection the one in use. */
    private useConnection(opened: GeminiOpenedConnection): void {
        this.live = opened.Live;
        this.currentConnection = opened.ConnectionNumber;
    }

    /**
     * Reconnects the Gemini Live session via `BaseRealtimeSession.TriggerReconnect` (proactive
     * duration timer, `goAway`, unexpected close, or Attempt 2 seed fallback after a native
     * resumption failure).
     */
    public override async Reconnect(context: RealtimeReconnectContext): Promise<void> {
        this.moving = true;
        try {
            const handle = context.UseNativeResumption && context.ResumptionHandle ? context.ResumptionHandle : undefined;
            if (!handle) {
                for (const callID of this.pendingToolCallNames.keys()) {
                    this.callsFromBeforeReseed.add(callID);
                }
            }
            const opened = await this.openConnection(handle);
            await GeminiRealtimeSession.awaitSetup(opened);
            if (context.Abandoned || this.closedByConsumer) {
                GeminiRealtimeSession.closeQuietly(opened.Live);
                throw new Error('Gemini realtime reconnect attempt was abandoned.');
            }
            const previous = this.live;
            this.useConnection(opened);
            if (previous) {
                GeminiRealtimeSession.closeQuietly(previous);
            }
            if (!handle && context.ConversationSeed && context.ConversationSeed.Entries.length > 0) {
                this.seedReconnectHistory(context.ConversationSeed);
            }
            this.handleResumed();
        } catch (error) {
            throw error;
        }
    }

    /** Keep the speaker labels in one user note on Bidi models that reject model-role turns. */
    private seedReconnectHistory(seed: RealtimeMemorySeed): void {
        if (this.profile.UserOnlyHistory) {
            const note = RenderRealtimeMemorySeedAsContextNote(seed);
            if (!note) {
                return;
            }
            this.SeedInitialContext(note);
        } else {
            const turns: Content[] = RenderRealtimeMemorySeed(seed).map((turn) => ({
                role: turn.Role,
                parts: turn.Texts.map((text) => ({ text })),
            }));
            this.requireLive().sendClientContent({ turns, turnComplete: false });
        }
        this.openClientTurn = true;
    }

    /**
     * The session continues on a new connection, whose setup Google has confirmed. It has no open
     * meeting-mode activity window, and a turn cut off by a drop or the deadline never completes
     * there, so the turn is ended the way `turnComplete` ends one: thought text emitted, the busy
     * flag cleared. The audio held during the move goes out, then the queued sends.
     */
    private handleResumed(): void {
        this.hasResumedOnce = true;
        this.videoStreamActive = false;
        this.manualActivityOpen = false;
        this.avatarOutput?.Resumed();
        this.endTurn();
        this.moving = false;
        this.ArmConnectionDurationTimer();
        this.sendHeldAudio();
        this.completeTurn();
    }

    /** Closes a connection the session no longer uses; it may already be closed. */
    private static closeQuietly(live: GeminiLiveSession): void {
        try {
            live.close();
        } catch (err) {
            RealtimeDiagLog(`[GeminiRealtime] Closing a replaced connection failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    /**
     * @inheritdoc
     *
     * Completes the tool-call loop for Gemini. Gemini's `sendToolResponse` requires the function
     * *name*, which the Core contract does not pass — so the name is looked up from the
     * {@link pendingToolCallNames} cache populated when the originating tool call arrived. The
     * `output` JSON string is parsed into the structured response object Gemini expects, and the
     * cache entry is cleared once the response is sent. While the session moves to a new
     * connection, the result waits and goes out on the new one.
     *
     * When a context note left the client turn open, the result is followed by a bare
     * `turnComplete: true` that closes it (see {@link closeOpenClientTurn}): Gemini holds the
     * continuation after a tool result while that turn is open, and the model stays silent.
     *
     * @param callID The originating tool call's id.
     * @param output The tool's result as a JSON-stringified string.
     */
    public async SendToolResult(callID: string, output: string): Promise<void> {
        const name = this.pendingToolCallNames.get(callID) ?? '';
        this.conversationMemory.Record({
            Kind: 'toolResult',
            Name: name || callID,
            OutputJson: output,
        });
        const parsed = this.parseToolOutput(output);
        const sched = GeminiRealtime.ExtractAndResolveScheduling(
            parsed,
            this.profile.Tooling.SupportsScheduling ?? false,
            name
        );
        const expectsReply = sched !== FunctionResponseScheduling.SILENT;
        const functionResponse: FunctionResponse = {
            id: callID,
            name,
            response: parsed,
            ...(sched ? { scheduling: sched } : {}),
        };

        const send = (): void => {
            const live = this.requireLive();
            if (this.callsFromBeforeReseed.delete(callID)) {
                const noteText = RenderLateToolResultNote(name || callID, output);
                if (this.meetingMode && !this.manualActivityOpen) {
                    live.sendRealtimeInput({ activityStart: {} });
                }
                live.sendRealtimeInput({ text: noteText });
                if (this.meetingMode) {
                    live.sendRealtimeInput({ activityEnd: {} });
                    this.manualActivityOpen = false;
                }
                this.openClientTurn = false;
            } else {
                live.sendToolResponse({ functionResponses: [functionResponse] });
                this.closeOpenClientTurn(live);
            }
            this.pendingToolCallNames.delete(callID);
            this.endTurnIfToolResultsIn(expectsReply);
        };
        if (this.moving) {
            this.queuedSends.push(send);
            return;
        }
        send();
    }

    /**
     * Closes the client turn a context note left open, right after a tool result, so the model speaks the result. Not
     * while an answer is being generated: a `turnComplete: true` would cut it off, and that turn takes the note in at its
     * own `turnComplete`. Not on a model whose tools never block (Extended Thinking): it may still be reasoning when the
     * result arrives, which this session can't see, and the close would cut that off too.
     */
    private closeOpenClientTurn(live: GeminiLiveSession): void {
        if (!this.openClientTurn || !this.profile.Tooling.SupportsBlockingExecution || this.responseActive) {
            return;
        }
        live.sendClientContent({ turnComplete: true });
        this.openClientTurn = false;
    }

    /**
     * Parses a JSON-stringified tool result into the structured object Gemini's function-response
     * slot expects. Falls back to wrapping non-JSON output as `{ result: <text> }` so a free-text
     * result still round-trips without throwing.
     *
     * @param output The tool's result as a JSON-stringified string.
     * @returns The parsed response object.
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

    /**
     * @inheritdoc
     *
     * Injects background context as a **user turn with `turnComplete: false`** — appended to the
     * conversation WITHOUT starting generation, so the model draws on it the next time it speaks.
     * Gemini Live turns have no system role, so the user role carries it (the same mapping the
     * client-direct Gemini driver uses; the caller owns any prefixing policy).
     *
     * **Collision behavior: queue.** Any client content sent mid-turn interrupts in-flight
     * generation on Gemini Live, so the send is deferred until the active turn completes.
     *
     * `turnComplete: false` leaves the client turn open: Gemini holds the continuation after a
     * tool result until the turn is closed, which {@link SendToolResult} does.
     *
     * @param text The context note to append to the conversation.
     */
    public SendContextNote(text: string, options?: RealtimeContextNoteOptions): void {
        this.conversationMemory.Record({
            Kind: 'note',
            Text: text,
            ...options,
        });
        this.enqueueOrRun(() => {
            this.requireLive().sendClientContent({ turns: [{ role: 'user', parts: [{ text }] }], turnComplete: false });
            this.openClientTurn = true;
        });
    }

    /**
     * @inheritdoc
     *
     * Triggers ONE short spoken update. Gemini Live has no per-response-instructions slot
     * (OpenAI's `response.create.instructions`), so this is **emulated**: the instructions ride
     * as a realtime-text user turn (`sendRealtimeInput({ text })`) — the path that triggers
     * generation on every Live model generation, exactly as the client-direct Gemini driver
     * emulates it. (A mid-call `sendClientContent` with `turnComplete: true` lands in history
     * WITHOUT starting generation on native-audio models — the model would stay silent until
     * the user next speaks.)
     *
     * **Collision behavior: queue.** Deferred behind any in-flight turn (sending it mid-turn would
     * interrupt the pending reply); when it does send, the turn it triggers is marked active so
     * later queued sends wait for its completion.
     *
     * @param instructions Instructions for the single spoken update.
     */
    public RequestSpokenUpdate(instructions: string): boolean {
        RealtimeDiagLog(`[GeminiRealtime][diag] RequestSpokenUpdate called (meetingMode=${this.meetingMode}, responseActive=${this.responseActive}, manualActivityOpen=${this.manualActivityOpen})`);
        // MEETING mode: the bridge is the sole speech trigger and a single addressed turn = one reply. A
        // duplicate trigger while a reply is already active (e.g. two agents re-transcribed the same address)
        // is dropped, NOT queued — queuing would make the agent answer the same address twice. Mirrors the
        // OpenAI driver's disposable-interim-update contract. Returns false so the bridge releases the floor.
        if (this.meetingMode && this.responseActive) {
            RealtimeDiagLog('[GeminiRealtime][diag] meeting: RequestSpokenUpdate SKIPPED — a response is already active (duplicate addressed trigger dropped)');
            return false;
        }
        let committed = false;
        // During a move the update waits for the new connection and commits there, so it counts as committed.
        const waitsForConnection = this.moving;
        this.enqueueOrRun(() => {
            this.responseActive = true;
            this.markTurnOpen();
            const live = this.requireLive();
            if (this.meetingMode) {
                // MEETING mode: the agent has been heard accumulating audio inside the open activity window
                // (no auto-response). Commit the turn with `activityEnd` to elicit exactly ONE response — the
                // bridge is the sole trigger. Any instructions ride as a realtime-text nudge first so the
                // model has the "respond now" framing, then the window is closed (reopened on next audio).
                if (instructions && instructions.trim().length > 0) {
                    live.sendRealtimeInput({ text: instructions });
                }
                // If no activity window is open (no fresh room audio since the last commit — e.g. a back-to-back
                // continuation right after this agent spoke), OPEN one first. Otherwise the `activityEnd` closes
                // nothing, Gemini never forms a turn → no `turnComplete`, and the bridge's floor would wedge.
                if (!this.manualActivityOpen) {
                    live.sendRealtimeInput({ activityStart: {} });
                }
                live.sendRealtimeInput({ activityEnd: {} });
                this.manualActivityOpen = false;
                this.armMeetingResponseWatchdog();
                committed = true;
                RealtimeDiagLog('[GeminiRealtime][diag] meeting: activityEnd SENT — committed the turn, expecting ONE model response now');
                return;
            }
            live.sendRealtimeInput({ text: instructions });
        });
        // Meeting mode: report whether we actually committed a turn (so the bridge can release the floor if
        // not). Non-meeting (narration) always reports sent — it queues rather than wedges a floor.
        return this.meetingMode ? committed || waitsForConnection : true;
    }

    /**
     * Watchdog for the manual-activity meeting trigger: if Gemini produces NO turn after an `activityEnd`
     * (no `turnComplete` clears {@link responseActive}), force-clear it after a bounded wait so the agent can
     * be triggered again instead of going permanently silent. Shorter than the bridge's floor safety timer so
     * the model recovers before the floor does. Cleared by {@link completeTurn} on a real turn boundary.
     */
    private armMeetingResponseWatchdog(): void {
        if (this.meetingResponseWatchdog) {
            clearTimeout(this.meetingResponseWatchdog);
        }
        this.meetingResponseWatchdog = setTimeout(() => {
            this.meetingResponseWatchdog = undefined;
            if (this.responseActive) {
                RealtimeDiagLog('[GeminiRealtime][diag] meeting WATCHDOG fired — no turn produced after activityEnd; clearing responseActive so the agent isn’t stuck silent');
                this.endTurnUnlessToolCallPending();
                this.completeTurn();
            }
        }, GEMINI_MEETING_RESPONSE_WATCHDOG_MS);
    }

    /**
     * Runs a client-content send immediately when no turn is in flight; otherwise queues it for
     * the next turn boundary. Gemini-specific collision rule: ANY client content interrupts
     * in-flight generation on the Live API, so deferral (not skipping) is the safe default.
     * A send also waits while the session moves to a new connection, and goes out on the new one.
     */
    private enqueueOrRun(send: () => void): void {
        if (this.responseActive || this.moving) {
            this.queuedSends.push(send);
            RealtimeDiagLog(`[GeminiRealtime][diag] send QUEUED (responseActive=${this.responseActive}, moving=${this.moving}, queueLen=${this.queuedSends.length}) — will not fire until a turn boundary clears the flag or the new connection is ready`);
            return;
        }
        send();
    }

    /**
     * Turn boundary (`turnComplete` or `interrupted`): releases the busy flag and drains queued
     * sends in order, stopping at the first send that itself starts a new turn (a queued
     * {@link RequestSpokenUpdate} re-sets {@link responseActive}). Nothing drains during a move:
     * {@link handleResumed} drains onto the new connection.
     */
    private completeTurn(): void {
        if (this.meetingResponseWatchdog) {
            clearTimeout(this.meetingResponseWatchdog);
            this.meetingResponseWatchdog = undefined;
        }
        this.clearInteractionIdleBackstop();
        if (this.pendingThoughtText.trim().length > 0) {
            const text = this.pendingThoughtText;
            this.pendingThoughtText = '';
            this.transcriptHandler?.({
                Role: 'assistant',
                Text: text,
                IsFinal: true,
                Kind: 'narration',
                IsThought: true,
            });
        }
        this.flushPendingMemoryTranscripts();
        RealtimeDiagLog(`[GeminiRealtime][diag] turn boundary — clearing responseActive (was ${this.responseActive}), draining ${this.queuedSends.length} queued send(s)`);
        this.responseActive = false;
        while (!this.responseActive && !this.moving && this.queuedSends.length > 0) {
            const send = this.queuedSends.shift();
            send?.();
        }
    }

    private flushPendingMemoryTranscripts(): void {
        this.flushTranscript('user');
        this.flushTranscript('assistant');
    }

    /** Clear before notifying the host so a tool, turn end and close can all flush the same utterance safely. */
    private flushTranscript(role: RealtimeTranscript['Role']): void {
        const text = this.pendingTranscripts[role];
        this.pendingTranscripts[role] = '';
        if (!text.trim()) {
            return;
        }
        this.conversationMemory.Record({ Kind: role, Text: text });
        if (this.profile.FinalizeTranscriptsAtBoundary) {
            this.transcriptHandler?.({ Role: role, Text: text, IsFinal: true });
        }
    }

    // ── Turn tracking (see IsTurnOpen) ─────────────────────────────────────────

    /**
     * Whether a server content frame is a sign of a turn: the user's transcribed words (outside
     * meeting mode), the model's transcribed words, a thought, or (in a session without an avatar)
     * the model's audio. An avatar's video never is: Vertex AI streams it between turns too.
     */
    private contentOpensTurn(content: LiveServerContent): boolean {
        if (!this.meetingMode && GeminiRealtimeSession.hasText(content.inputTranscription?.text)) {
            return true;
        }
        if (GeminiRealtimeSession.hasText(content.outputTranscription?.text)) {
            return true;
        }
        return (content.modelTurn?.parts ?? []).some((part) => this.partOpensTurn(part));
    }

    /**
     * Whether a model part is a sign of a turn: a thought, or audio (as this session plays it) in a session without an
     * avatar. In an avatar session, a voice part opens the turn once it plays (the avatar output's `OnAnswer`).
     */
    private partOpensTurn(part: Part): boolean {
        if (part.thought) {
            return GeminiRealtimeSession.hasText(part.text);
        }
        const inline = part.inlineData;
        return !this.avatarOutput && !!inline?.data && (!inline.mimeType || IsPcmAudioMimeType(inline.mimeType));
    }

    /** Whether a transcription or thought carries words (whitespace alone does not count). */
    private static hasText(text: string | undefined): boolean {
        return (text?.trim().length ?? 0) > 0;
    }

    /** A turn started or continued: a planned move waits until it ends. */
    private markTurnOpen(): void {
        this.NotifyTurnStarted();
        this.turnEndAwaitsToolResults = false;
    }

    /** The turn's `turnComplete`: it ends now, or once the results of the tool calls still pending go out. */
    private endTurnUnlessToolCallPending(): void {
        if (this.pendingToolCallNames.size > 0) {
            this.turnEndAwaitsToolResults = this.turnOpen;
            return;
        }
        this.endTurn();
    }

    /** A tool result went out: a turn whose `turnComplete` waited on the pending calls ends once none is left. */
    private endTurnIfToolResultsIn(expectsReply = true): void {
        if (this.pendingToolCallNames.size > 0) {
            return;
        }
        this.NotifyToolCallsDrained(expectsReply);
        if (this.turnEndAwaitsToolResults || (!expectsReply && !this.responseActive)) {
            this.endTurn(expectsReply);
        }
    }

    /** The turn is over: a planned move happens at the next resumable handle Google issues. */
    private endTurn(keepPostToolTurnWait = false): void {
        this.flushPendingMemoryTranscripts();
        this.turnEndAwaitsToolResults = false;
        this.NotifyTurnEnded(keepPostToolTurnWait);
    }

    /** @inheritdoc */
    public async Close(): Promise<void> {
        this.DisposeReconnectTimers();
        this.clearInteractionIdleBackstop();
        this.currentConnection = 0;
        // A closed session's sends fail as before (no live connection), rather than wait for a move.
        this.moving = false;
        this.heldAudio = [];
        this.heldAudioBytes = 0;
        this.turnOpen = false;
        this.turnEndAwaitsToolResults = false;
        this.live?.close();
        this.live = null;
        this.avatarOutput?.Close(); // reports the avatar seconds generated and not yet reported, while the handler is set
        if (this.profile.FinalizeTranscriptsAtBoundary) {
            this.flushPendingMemoryTranscripts();
        }
        this.clearHandlers();
    }

    /**
     * Entry point for an inbound {@link LiveServerMessage}. Fans the message out to the focused
     * per-concern handlers so each translation unit stays small and testable.
     */
    public HandleServerMessage(message: LiveServerMessage): void {
        // Session continuity. `resumable: false` (mid-turn, mid-tool-call) arrives with no handle;
        // an update without the flag is treated as resumable.
        if (message.sessionResumptionUpdate) {
            const update = message.sessionResumptionUpdate;
            this.RecordResumptionHandle(update.newHandle, update.resumable !== false);
        }
        if (message.goAway) {
            const timeLeftMs = ParseDurationToMs(message.goAway.timeLeft);
            this.NotifyConnectionEnding(timeLeftMs);
        }
        if (message.serverContent) {
            this.handleServerContent(message.serverContent);
        }
        if (message.toolCall) {
            if (this.interactionIdleBackstop) {
                this.armInteractionIdleBackstop(); // a held turn's tool call: the model is still working
            }
            this.handleToolCall(message.toolCall.functionCalls);
        }
        if (message.usageMetadata) {
            this.handleUsage(message.usageMetadata);
        }
    }

    /**
     * Translates a {@link LiveServerContent} frame: model audio output, input/output transcription,
     * and interruption. What the frame carries opens the turn before its `turnComplete` ends it.
     */
    private handleServerContent(content: LiveServerContent): void {
        if (this.contentOpensTurn(content)) {
            this.markTurnOpen();
        }
        if (this.avatarOutput && GeminiRealtimeSession.hasText(content.outputTranscription?.text)) {
            // The model speaks: the avatar's video is its answer's from here, this message's parts included.
            this.avatarOutput.AnswerStarted();
        }
        if (content.interrupted) {
            this.avatarOutput?.Interrupted(); // before the parts of this message: the turn's late media is dropped
            this.interruptionHandler?.();
            this.completeTurn();
        }
        if (content.modelTurn) {
            // First model output of a turn marks generation in flight (Gemini emits no explicit
            // "response started" frame), so interim-update sends defer instead of interrupting. In an
            // avatar session the avatar output marks it for the answer's media (OnAnswer): the video
            // Vertex AI streams between answers is not generation.
            if (!this.avatarOutput || GeminiRealtimeSession.carriesMoreThanMedia(content.modelTurn)) {
                this.markGenerating();
            }
            this.emitModelMedia(content.modelTurn);
            this.emitThoughtOutput(content.modelTurn);
        }
        if (content.generationComplete) {
            this.avatarOutput?.GenerationComplete();
        }
        if (content.inputTranscription) {
            this.emitTranscript('user', content.inputTranscription.text, content.inputTranscription.finished);
        }
        if (content.outputTranscription) {
            this.emitTranscript('assistant', content.outputTranscription.text, content.outputTranscription.finished);
        }
        const interactionStatus = GeminiRealtimeSession.interactionStatusOf(content);
        if (content.turnComplete) {
            this.avatarOutput?.TurnComplete();
            // Each spoken segment is complete even when deeper reasoning keeps the interaction open.
            if (this.profile.FinalizeTranscriptsAtBoundary) {
                this.flushPendingMemoryTranscripts();
            }
        }
        if (this.profile.IdleSignal === 'interactionStatus') {
            // turnComplete is not idle here: above minimal thinking it comes with IN_PROGRESS while Google still works,
            // and a send now would interrupt it. The turn ends at IDLE, with or without its own turnComplete.
            if (interactionStatus === 'IDLE' && (content.turnComplete || this.interactionIdleBackstop)) {
                this.endModelTurn();
            } else if (content.turnComplete || this.interactionIdleBackstop) {
                this.armInteractionIdleBackstop();
            }
        } else if (content.turnComplete) {
            this.endModelTurn();
        }
    }

    /** The model's turn is over: ends it and releases the queued sends. */
    private endModelTurn(): void {
        // Before the drain: a queued send that starts a new turn opens it again, and a queued note opens a client turn.
        this.endTurnUnlessToolCallPending();
        this.openClientTurn = false; // the model's turn took in any note that left the client turn open
        this.completeTurn();
    }

    /** (Re)starts the wait for IDLE on a held turn; when it runs out the turn ends as if IDLE had come. */
    private armInteractionIdleBackstop(): void {
        if (this.interactionIdleBackstop) {
            clearTimeout(this.interactionIdleBackstop);
        }
        this.interactionIdleBackstop = setTimeout(() => {
            this.interactionIdleBackstop = undefined;
            console.warn(
                `[GeminiRealtime] No interactionStatus IDLE ${GEMINI_INTERACTION_IDLE_BACKSTOP_MS} ms after the turn's last frame; ending the turn so queued sends are not held forever.`
            );
            this.endModelTurn();
        }, GEMINI_INTERACTION_IDLE_BACKSTOP_MS);
    }

    /**
     * The frame's `interactionStatus`, which the SDK's `LiveServerContent` type does not declare: the Developer API
     * sends it in `serverContent` (camelCase, observed 2026-12-02), and the SDK copies the raw frame through.
     */
    private static interactionStatusOf(content: LiveServerContent): 'IN_PROGRESS' | 'IDLE' | undefined {
        const raw: unknown = Reflect.get(content, 'interactionStatus') ?? Reflect.get(content, 'interaction_status');
        const status = typeof raw === 'string' ? raw.trim().toUpperCase() : undefined;
        return status === 'IN_PROGRESS' || status === 'IDLE' ? status : undefined;
    }

    private clearInteractionIdleBackstop(): void {
        if (this.interactionIdleBackstop) {
            clearTimeout(this.interactionIdleBackstop);
            this.interactionIdleBackstop = undefined;
        }
    }

    /** The model is generating: sends wait for the turn's boundary instead of interrupting it. */
    private markGenerating(): void {
        if (!this.responseActive) {
            RealtimeDiagLog('[GeminiRealtime][diag] modelTurn — model is GENERATING output (the activityEnd worked)');
        }
        this.responseActive = true;
    }

    /** A part of the avatar session's answer is about to reach the host: the turn is open and the model generating. */
    private markAnswering(): void {
        this.markTurnOpen();
        this.markGenerating();
    }

    /**
     * Whether a model turn carries something besides media parts (a thought, a part without inline data) or nothing at
     * all: generation in an avatar session, whatever its media turn out to be.
     */
    private static carriesMoreThanMedia(modelTurn: Content): boolean {
        const parts = modelTurn.parts ?? [];
        return parts.length === 0 || parts.some((part) => part.thought || !part.inlineData?.data);
    }

    /**
     * Forwards the model turn's inline media parts. Thought parts (`part.thought === true`) are skipped — thoughts are
     * reasoning summaries, not synthesized media. A session with a granted avatar routes each part through its avatar
     * output (MP4 pieces to the host, PCM only before the turn's video; the answer's parts mark the model generating);
     * every other session plays PCM only.
     */
    private emitModelMedia(modelTurn: Content): void {
        for (const part of modelTurn.parts ?? []) {
            const inline = part.inlineData;
            if (part.thought || !inline?.data) {
                continue;
            }
            if (this.avatarOutput) {
                this.avatarOutput.Accept(inline.mimeType, GeminiRealtimeSession.base64ToArrayBuffer(inline.data));
            } else {
                this.emitAudioOutput(inline.mimeType, inline.data);
            }
        }
    }

    /**
     * Forwards one inline part as raw PCM. A part that names a non-PCM type (e.g. video/mp4 avatar frames) must never
     * reach the audio output, where it would play as noise. A part with no type plays, as it always has.
     */
    private emitAudioOutput(mimeType: string | undefined, data: string): void {
        if (!this.outputHandler) {
            return;
        }
        if (mimeType && !IsPcmAudioMimeType(mimeType)) {
            this.reportDroppedOutput(mimeType);
            return;
        }
        this.outputHandler(GeminiRealtimeSession.base64ToArrayBuffer(data));
    }

    /** Reports each MIME type of dropped model output once per session, not once per part. */
    private reportDroppedOutput(mimeType: string): void {
        if (this.droppedOutputTypes.has(mimeType)) {
            return;
        }
        this.droppedOutputTypes.add(mimeType);
        console.warn(`[GeminiRealtime] Dropped model output of type ${mimeType}: only PCM audio is played on this session.`);
    }

    /**
     * Extracts thought parts (`part.thought === true`) from the model turn and emits each
     * as an interim narration transcript (`Kind: 'narration'`).
     */
    private emitThoughtOutput(modelTurn: Content): void {
        if (!this.transcriptHandler || !modelTurn.parts) {
            return;
        }
        for (const part of modelTurn.parts) {
            if (part.thought && part.text) {
                this.pendingThoughtText += part.text;
                this.transcriptHandler({
                    Role: 'assistant',
                    Text: part.text,
                    IsFinal: false,
                    Kind: 'narration',
                    IsThought: true,
                });
            }
        }
    }

    /** Live 1 and reconnect memory share the same transcript accumulator and finalization boundaries. */
    private emitTranscript(
        role: RealtimeTranscript['Role'],
        text: string | undefined,
        finished: boolean | undefined,
    ): void {
        const fragment = text ?? '';
        if (role === 'assistant' && fragment.length > 0) {
            this.flushTranscript('user');
        }
        const pending = this.pendingTranscripts[role];
        // A provider finish may contain the complete utterance, a final delta, or only a marker.
        this.pendingTranscripts[role] = finished && fragment.startsWith(pending) ? fragment : pending + fragment;
        if (finished) {
            this.flushTranscript(role);
            if (this.profile.FinalizeTranscriptsAtBoundary) {
                return;
            }
        }
        this.transcriptHandler?.({ Role: role, Text: fragment, IsFinal: finished ?? false });
    }

    /**
     * Translates Gemini {@link FunctionCall}s into Core {@link RealtimeToolCall}s, serializing the
     * arguments object to the JSON-string form the contract specifies.
     */
    private handleToolCall(functionCalls: FunctionCall[] | undefined): void {
        if (!functionCalls) {
            return;
        }
        this.flushPendingMemoryTranscripts();
        // The model has yielded the floor pending the tool result — clear the busy flag (without
        // draining the queue; queued sends flush at the next real turn boundary) so the eventual
        // SendToolResult and any fresh context note are not deferred behind a turn that will not
        // complete until after the result is sent. Mirrors the client driver's deadlock guard.
        // The answer stops at the call: the avatar's video until the model speaks again is idle.
        this.responseActive = false;
        this.avatarOutput?.ToolCalled();
        for (const call of functionCalls) {
            const callID = call.id ?? '';
            const toolName = call.name ?? '';
            const argsJson = JSON.stringify(call.args ?? {});
            // Cache the call's name (regardless of whether a tool-call handler is registered) so
            // SendToolResult can supply it to Gemini's sendToolResponse, which requires the function
            // name the Core contract does not carry.
            this.pendingToolCallNames.set(callID, toolName);
            this.conversationMemory.Record({
                Kind: 'toolCall',
                Name: toolName,
                ArgumentsJson: argsJson,
            });
            // A pending call keeps its turn open until its result goes out (see IsTurnOpen).
            this.markTurnOpen();
            this.toolCallHandler?.({
                CallID: callID,
                ToolName: toolName,
                Arguments: argsJson,
            });
        }
    }

    /**
     * Emits an incremental usage update, defaulting missing token counts to zero, with the per-modality breakdown
     * (text, audio, image, video) of the prompt and of the response when Google reports one. A generated avatar's tokens
     * arrive as the response's VIDEO.
     */
    private handleUsage(usageMetadata: LiveServerMessage['usageMetadata']): void {
        if (!usageMetadata) {
            return;
        }
        let inputDetails = this.modalityTokenDetails(usageMetadata.promptTokensDetails);
        // Implicit cache hits are a subset of prompt tokens, including the cached audio subset.
        const cachedAudio = this.modalityTokenDetails(usageMetadata.cacheTokensDetails)?.AudioTokens;
        if (typeof usageMetadata.cachedContentTokenCount === 'number') {
            inputDetails = { ...inputDetails, CachedTokens: usageMetadata.cachedContentTokenCount };
        }
        if (cachedAudio !== undefined) {
            inputDetails = { ...inputDetails, CachedAudioTokens: cachedAudio };
        }
        const outputDetails = this.modalityTokenDetails(usageMetadata.responseTokensDetails);
        this.usageHandler?.({
            InputTokens: usageMetadata.promptTokenCount ?? 0,
            OutputTokens: usageMetadata.responseTokenCount ?? 0,
            ...(inputDetails ? { InputTokenDetails: inputDetails } : {}),
            ...(outputDetails ? { OutputTokenDetails: outputDetails } : {}),
        });
    }

    /**
     * Sums a usage report's per-modality token counts into the fields {@link GEMINI_MODALITY_TOKEN_FIELDS} names.
     * `undefined` when the report has no count for a modality the table names.
     */
    private modalityTokenDetails(counts: GeminiModalityTokenCounts): RealtimeUsageModalityDetail | undefined {
        if (!Array.isArray(counts)) {
            return undefined;
        }
        let details: RealtimeUsageModalityDetail | undefined;
        for (const count of counts) {
            const field = GEMINI_MODALITY_TOKEN_FIELDS[String(count.modality ?? '').toUpperCase()];
            if (field && typeof count.tokenCount === 'number') {
                details = details ?? {};
                details[field] = (details[field] ?? 0) + count.tokenCount;
            }
        }
        return details;
    }

    /** Drops all registered handlers so a closed session can't fire stale callbacks. */
    private clearHandlers(): void {
        this.outputHandler = null;
        this.videoFrameHandler = null;
        this.transcriptHandler = null;
        this.toolCallHandler = null;
        this.interruptionHandler = null;
        this.usageHandler = null;
        this.errorHandler = null;
        this.pendingToolCallNames.clear();
        this.callsFromBeforeReseed.clear();
        this.queuedSends = [];
        this.responseActive = false;
        this.openClientTurn = false;
        this.pendingThoughtText = '';
        this.pendingTranscripts.user = '';
        this.pendingTranscripts.assistant = '';
    }

    /** Returns the bound live session or throws if it was never attached / already closed. */
    private requireLive(): GeminiLiveSession {
        if (!this.live) {
            throw new Error('Gemini realtime session is not open (no live session attached or it was closed).');
        }
        return this.live;
    }

    /** Encodes an `ArrayBuffer` of raw bytes to a base64 string for Gemini's `Blob.data`. */
    private static arrayBufferToBase64(buffer: ArrayBuffer): string {
        return Buffer.from(new Uint8Array(buffer)).toString('base64');
    }

    /** Decodes a base64 `Blob.data` string from Gemini into a raw `ArrayBuffer`. */
    private static base64ToArrayBuffer(base64: string): ArrayBuffer {
        const bytes = Buffer.from(base64, 'base64');
        // Copy into a freshly-allocated ArrayBuffer so we never leak the surrounding Node pool buffer
        // (and so the result is a plain ArrayBuffer, not ArrayBufferLike).
        const out = new ArrayBuffer(bytes.byteLength);
        new Uint8Array(out).set(bytes);
        return out;
    }
}
