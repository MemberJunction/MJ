/**
 * @fileoverview GraphQL resolvers for the CLIENT-DIRECT realtime voice topology (P5b-ii).
 *
 * These resolvers are **thin**: they wire two already-built pieces together —
 * {@link RealtimeClientSessionService} (in `@memberjunction/ai-agents`, the server-side half of the
 * client-direct contract) and {@link SessionManager} (the durable `AIAgentSession` record manager) —
 * over a request's `contextUser` + request-scoped `IMetadataProvider`.
 *
 * In the client-direct topology the browser opens its OWN provider socket (e.g. WebRTC) using a
 * server-minted ephemeral token, but the server retains authority over the system prompt + tool set
 * and **executes** every tool call the browser relays back. The three mutations here cover the MVP:
 *
 * 1. {@link RealtimeClientSessionResolver.StartRealtimeClientSession} — authorize, create the
 *    session (storing the target agent id on it), mint the ephemeral config.
 * 2. {@link RealtimeClientSessionResolver.ExecuteRealtimeSessionTool} — execute a relayed tool call
 *    for the target agent stored on the session, re-authorized for the caller on every call.
 * 3. {@link RealtimeClientSessionResolver.RelayRealtimeTranscript} — persist a transcript turn as a
 *    `Conversation Detail`.
 *
 * Authorization model:
 * - **Start**: the caller must have `CanRun` on the *target* agent (the Realtime Co-Agent is an internal
 *   orchestration agent, so the meaningful gate is the agent doing the real work).
 * - **Execute / Relay**: inbound ownership — the session's `UserID` must equal `contextUser.ID`.
 * - **Session `Config`**: the owner can edit it through the generic entity API, so nothing in it is
 *   trusted. Execute re-checks `CanRun` on its target, direct actions never come from it, and its
 *   run ids are used only when {@link SessionRunIDVerifier} finds them to be records of the session.
 *   A credential refresh re-checks `CanRun` on the target recorded in the server-protected mint
 *   snapshot instead, because it re-mints what was built for that agent.
 * - **Scope-limited callers** (anonymous and resource-scoped magic-link sessions, including public
 *   web-widget guests): no direct actions. Their scope exists only as row-level filters, which an
 *   action can read around, and a scoped anonymous caller's relay runs as the system user. They
 *   reach the target agent only through `invoke-target-agent`.
 *
 * @module @memberjunction/server
 */
import { Resolver, Query, Mutation, Arg, Ctx, Int, Float, ObjectType, InputType, Field, PubSub, PubSubEngine } from 'type-graphql';
import { AppContext, UserPayload } from '../types.js';
import { AuthorizationEvaluator, UserInfo, IMetadataProvider, DatabaseProviderBase, LogError, LogErrorEx, LogStatus, RunView, BaseEntity } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual, IsValidUUID, NormalizeUUID, MJLruCache, GetGlobalObjectStore } from '@memberjunction/global';
import {
    ArtifactPermissionEngine,
    MJAIAgentEntity,
    MJAIAgentSessionEntity,
    MJAIAgentSessionChannelEntity,
    MJArtifactEntity,
    MJArtifactVersionEntity,
    MJConversationDetailArtifactEntity,
    MJConversationDetailEntity,
    ConversationEngine,
    MJConversationDetailEntityExtended,
    MJConversationEntity,
} from '@memberjunction/core-entities';
import { AIAgentPermissionHelper, AIEngineBase, HasRealtimeUsage, ParseRealtimeUsageRecord, type RealtimeUsageRecord } from '@memberjunction/ai-engine-base';
import {
    RealtimeClientSessionService,
    RealtimeMintSnapshotRegistry,
    type ConversationArtifactSummary,
    type PersistedRealtimeMintSnapshot,
    DelegatedRunArtifact,
    RealtimeChannelServerHost,
    ValidateRealtimeCardEntityLinks,
    IsNotetakerEnabledByOrg,
    IsNotetakerLiveCallAgentEnabledByOrg,
    IsNotetakerLiveCallAgentMintTarget,
    RealtimeCoAgentConfig,
    EvaluateRuntimeOverrideAuthorization,
    FindIgnoredRealtimeConfigKeys,
    ParseRealtimeTypeConfiguration,
    ResolveEffectiveRealtimeConfig,
    ResolveRealtimeCoAgentID,
    FilterAllowedAgentsByCanRun,
    INVOKE_TARGET_AGENT_TOOL_NAME,
    RealtimeAllowedAgent,
    RealtimeDirectActionsConfig,
    REALTIME_ADVANCED_SESSION_CONTROLS_AUTHORIZATION,
    SqlRealtimeRecordingLedger,
    resolveRecordingStorageAccountID,
    storeRealtimeRecording,
    writeRealtimeRecordingSegment,
    deleteRealtimeRecordingSegments,
} from '@memberjunction/ai-agents';
import {
    AgentExecutionProgressCallback,
    AppContextSnapshot,
    IsRealtimeToolPolicy,
    IsValidRealtimeToolDefinition,
    MinRealtimeToolPolicy,
    NarrowRealtimeHostNarrowing,
    NormalizeChannelKey,
    NormalizeRealtimeHostNarrowing,
    ParseRealtimeChannelCandidates,
    ParseRealtimeHostNarrowing,
    type RealtimeChannelCandidate,
    type RealtimeHostNarrowing,
    type RealtimeSessionClientPolicy,
    type RealtimeToolPolicy,
} from '@memberjunction/ai-core-plus';
import {
    ChatMessage,
    ExtractRealtimeTimingConfig,
    IsRealtimeOutputMode,
    MinRealtimeOutputMode,
    REALTIME_MAX_SOFT_WINDOW_DURATION_SHARE,
    RealtimeToolDefinition,
    type RealtimeOutputMode,
} from '@memberjunction/ai';
import { ResolverBase } from '../generic/ResolverBase.js';
import { PUSH_STATUS_UPDATES_TOPIC } from '../generic/PushStatusResolver.js';
import { GetReadWriteProvider } from '../util.js';
import { SessionManager } from '../agentSessions/index.js';
import { SessionRunIDVerifier } from '../agentSessions/SessionRunIDVerifier.js';
import { IsMaxSessionDeadlineElapsed, RemainingSessionSeconds } from '../agentSessions/sessionDeadline.js';
import { IsScopeLimitedPrincipal } from '../auth/scopeLimitedPrincipal.js';
import { ResolveWidgetGuestRunContext, ResolveScopedAnonymousRunUser, ResolveRecordingStoreUser } from '../realtimeWidget/widgetGuestElevation.js';
import { RunWithTrustedSessionConfigWrites } from '@memberjunction/core-entities-server';
import { BuildMintConfigStamps, LoadInheritedVerifiedIdentity } from '../realtimeSessions/sessionConfigStamps.js';
import { ParseConfigObject } from '../realtimeSessions/verificationCore.js';
import { LoadOwnedRealtimeSession } from '../realtimeSessions/ownedRealtimeSession.js';
import { AuthorizeSessionAccess, LoadSessionForAccess } from '../realtimeSessions/sessionAccess.js';

/**
 * Progress steps worth narrating to the realtime model — mirrors the normal agent-run path's filter
 * in {@link import('./RunAIAgentResolver.js').RunAIAgentResolver}. Initialization/validation/finalization
 * noise is dropped so the model only narrates meaningful work.
 */
const SIGNIFICANT_PROGRESS_STEPS = ['prompt_execution', 'action_execution', 'subagent_execution', 'decision_processing'];

/**
 * The longest `usageDetailsJson` a usage relay may carry. Every field of both detail blocks fits in a few hundred
 * characters, so anything longer is not a relay the browser runtime sends.
 */
const MAX_USAGE_DETAILS_JSON_LENGTH = 4096;

/**
 * Sessions already logged as having no co-agent prompt run. Usage, transcript and tool-turn relays all read
 * the id, many times per call, so the gap is logged once per session instead of once per relay. Bounded:
 * past {@link MAX_LOGGED_MISSING_PROMPT_RUN_SESSIONS} entries the oldest is dropped (a Set keeps insertion order).
 */
interface RealtimeResolverSharedState {
    SessionsLoggedWithoutPromptRun: Set<string>;
    RefreshRateLimitBuckets: MJLruCache<string, RefreshRateLimitBucket>;
}
const REALTIME_RESOLVER_STATE_STORE_KEY = '___SINGLETON__MJ_REALTIME_RESOLVER_STATE';
const MAX_LOGGED_MISSING_PROMPT_RUN_SESSIONS = 5000;
const MAX_RECORDING_UPLOAD_BYTES = 100 * 1024 * 1024;
const MAX_RECORDING_SEGMENT_BYTES = 10 * 1024 * 1024;
const MAX_RECORDING_SEGMENT_INDEX = 10_000;
const ALLOWED_RECORDING_MIME_TYPES = new Set<string>([
    'audio/webm',
    'audio/ogg',
    'audio/mp4',
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'audio/x-wav',
    'audio/wave',
    'audio/pcm',
    'audio/l16',
    'audio/aac',
    'audio/flac',
    'video/webm',
    'video/mp4',
]);

function normalizeAndValidateRecordingMimeType(rawMimeType: string): string | null {
    const trimmed = rawMimeType.trim();
    if (!trimmed) {
        return null;
    }
    const baseMime = trimmed.split(';')[0]?.trim().toLowerCase() ?? '';
    return ALLOWED_RECORDING_MIME_TYPES.has(baseMime) ? trimmed : null;
}

function getRealtimeResolverSharedState(): RealtimeResolverSharedState {
    const store = GetGlobalObjectStore();
    if (!store) {
        throw new Error('RealtimeClientSessionResolver: GlobalObjectStore unavailable');
    }
    const existing = store[REALTIME_RESOLVER_STATE_STORE_KEY] as RealtimeResolverSharedState | undefined;
    if (existing) {
        return existing;
    }
    const created: RealtimeResolverSharedState = {
        SessionsLoggedWithoutPromptRun: new Set<string>(),
        RefreshRateLimitBuckets: new MJLruCache<string, RefreshRateLimitBucket>({
            maxSize: 5000,
            ttlMs: REFRESH_RATE_LIMIT_WINDOW_MS,
        }),
    };
    store[REALTIME_RESOLVER_STATE_STORE_KEY] = created;
    return created;
}

/** Entity name — centralised so the `MJ:`-prefix convention is applied in exactly one place. */
const CO_AGENT_ENTITY = 'MJ: AI Agent Co Agents';
const CONVERSATION_DETAIL_ENTITY = 'MJ: Conversation Details';
const CHANNEL_ENTITY = 'MJ: AI Agent Channels';
const SESSION_CHANNEL_ENTITY = 'MJ: AI Agent Session Channels';
const ARTIFACT_ENTITY = 'MJ: Artifacts';
const ARTIFACT_VERSION_ENTITY = 'MJ: Artifact Versions';
const ARTIFACT_TYPE_ENTITY = 'MJ: Artifact Types';
const CONVERSATION_DETAIL_ARTIFACT_ENTITY = 'MJ: Conversation Detail Artifacts';

/**
 * The seeded name of the artifact type that {@link RealtimeClientSessionResolver.SaveSessionChannelArtifact}
 * stamps onto saved channel-state artifacts (e.g. the live whiteboard's board JSON). Seeded in
 * `metadata/artifact-types/` — its absence is a graceful structured failure, never a throw.
 */
const WHITEBOARD_ARTIFACT_TYPE_NAME = 'Whiteboard';

/**
 * Maximum number of client-declared UI tools accepted at session mint. Sized to comfortably fit
 * MULTIPLE interactive channels at once plus headroom: the Whiteboard channel alone declares 17 tools
 * and the Remote Browser channel 10, so a session with both is ~27 — the old cap of 16 silently rejected
 * the ENTIRE set (parseClientTools is all-or-nothing), leaving the co-agent with only invoke-target-agent
 * and forcing it to delegate every channel request. This is an abuse ceiling, not a working limit.
 */
const MAX_CLIENT_TOOLS = 64;
/** Maximum accepted size (chars) of the serialized client tool declarations. Raised in step with
 *  {@link MAX_CLIENT_TOOLS} — multi-channel tool sets with verbose descriptions + JSON schemas run large.
 *  Also the largest serialized app-context snapshot stored on the session config. */
const MAX_CLIENT_TOOLS_JSON_CHARS = 256_000;
/** Maximum accepted size (chars) of a persisted channel state blob. */
const MAX_CHANNEL_STATE_CHARS = 2_000_000;

/** Maximum prior-leg transcript TURNS hydrated into a resumed session's system prompt (newest kept). */
const MAX_PRIOR_TRANSCRIPT_TURNS = 30;
/** Maximum prior-leg transcript CHARS hydrated into a resumed session's system prompt (oldest dropped). */
const MAX_PRIOR_TRANSCRIPT_CHARS = 8_000;
/** Maximum prior-session chain legs walked when hydrating a resumed session's transcript. */
const MAX_PRIOR_TRANSCRIPT_LEGS = 5;

/** Maximum TEXT-conversation turns hydrated into a voice session's companion prompt (newest kept). */
const MAX_CONVERSATION_HISTORY_TURNS = 30;
/** Maximum TEXT-conversation CHARS hydrated into a voice session's companion prompt (oldest dropped). */
const MAX_CONVERSATION_HISTORY_CHARS = 8_000;

/**
 * Shape persisted in `AIAgentSession.Config_` for a client-direct voice session. The server writes
 * it, but the session owner can also edit it through the generic entity API, so relays re-check
 * what they read from it (see the authorization model above).
 */
interface RealtimeSessionConfig {
    /** The top-level target agent the co-agent voices on behalf of. */
    targetAgentID: string;
    /**
     * ID of the server-side co-agent observability `AIAgentRun` for this session. Used as the
     * `ParentRunID` for delegated target-agent runs and finalized on session close. Optional —
     * absent when observability run creation was skipped/failed (best-effort).
     */
    coAgentRunID?: string;
    /** ID of the co-agent `AIPromptRun` linked to {@link RealtimeSessionConfig.coAgentRunID}. Optional. */
    promptRunID?: string;
    /**
     * ID of the co-agent run's single system-prompt `MJ: AI Agent Run Steps` row (the one Timeline
     * entry of {@link RealtimeSessionConfig.coAgentRunID}); finalized on session close. Optional.
     */
    coAgentRunStepID?: string;
    /**
     * ID of a delegated target-agent run that paused awaiting user feedback (Status `AwaitingFeedback`,
     * e.g. an interactive agent like Query Builder). Set when a relayed tool call left a run paused;
     * consumed (and cleared) on the NEXT relayed tool call so that the user's answer RESUMES that run
     * rather than starting fresh. Re-stored if the resumed run pauses again.
     */
    pendingFeedbackRunID?: string;
    /**
     * Absolute server-authoritative deadline (ISO 8601) past which this session is hard-closed by the
     * {@link SessionJanitor}, independent of idle activity. Stamped at session start for abuse-sensitive
     * deployments (a public web-widget voice guest's `VoiceMaxSessionMinutes`); absent for uncapped
     * sessions. Preserved across config rewrites so the cap survives run-id / feedback updates.
     */
    maxSessionDeadlineIso?: string;
    /**
     * The application the session runs in (sourced the app cascade layer + RelevantAgents). Persisted
     * for observability / continuity; absent when the session carries no app context.
     */
    applicationID?: string;
    /**
     * The app-context snapshot the browser sent at session start. Passed into each delegated
     * target-agent run so its prompt sees the surface context and tools. Absent when the start carried
     * none, or when its JSON is longer than {@link MAX_CLIENT_TOOLS_JSON_CHARS}.
     */
    appContext?: AppContextSnapshot;
    /**
     * The session's effective allowed delegation targets (union from the config cascade, incl. the app's
     * `RelevantAgents`). Persisted at start so each relayed `invoke-target-agent` call can validate a
     * model-named colleague against it without re-resolving the cascade. Absent ⇒ single-target behavior.
     */
    allowedAgents?: RealtimeAllowedAgent[];
    /**
     * The session's effective direct actions configuration (derived from the full config cascade at start).
     * Persisted so each relayed direct action call enforces against the exact same config used for projection.
     */
    directActions?: RealtimeDirectActionsConfig;
    /**
     * Per-session override for the agent's media kit — a `MJ: Collections` id that takes precedence
     * over the agent's `DefaultMediaCollectionID` when the server-side `MediaChannelServer` resolves
     * the media manifest at session start. Validated as a UUID at the mutation boundary; absent ⇒ the
     * agent default kit is used (the common case).
     */
    mediaCollectionID?: string;
    /**
     * The fork (`MJ: Conversation Branches.ID`) the session was started on, fixed at start; absent means
     * Main. Every transcript, direct-action and anchor row the session writes carries it.
     */
    conversationBranchID?: string;
    /**
     * Server-authoritative identity-verification state (policy snapshot taken at mint, pending/verified
     * state written by `RealtimeSessionVerificationService`). Protected from owner writes by
     * `MJAIAgentSessionEntityServer`; opaque to this resolver beyond preserving it across config rewrites.
     */
    identityVerification?: Record<string, unknown>;
    /**
     * The keys of the interactive channels the session's resolved scope put IN the session (registry
     * kill switch, agent and app configuration applied). Persisted at start so a later server-side
     * call naming a channel — a state or artifact save — can check it is actually in scope. Absent
     * (an unscoped session: a client that reported no channel candidates) ⇒ no channel check.
     */
    channels?: string[];
    /**
     * Server-authoritative mint snapshot persisted at session start for cross-instance credential
     * refresh (`RefreshRealtimeClientSessionToken`), and the target agent a refresh re-authorizes.
     * Protected from owner writes by `MJAIAgentSessionEntityServer` (`PROTECTED_SESSION_CONFIG_KEYS`),
     * but readable by the owner, so it is the owner-safe copy (see `PersistedRealtimeMintSnapshot`).
     */
    realtimeMintSnapshot?: PersistedRealtimeMintSnapshot;
    /** Server-protected output modality (`'audio-and-text'` or `'listen-only'`). */
    outputMode?: RealtimeOutputMode;
    /** Server-protected tool-policy ceiling (`'full'` or `'read-only'`). */
    toolPolicy?: RealtimeToolPolicy;
    /** Server-protected host narrowing constraints re-applied on token refresh. */
    hostNarrowing?: RealtimeHostNarrowing;
}

/**
 * Result of {@link RealtimeClientSessionResolver.StartRealtimeClientSession} — everything the
 * browser needs to open its own provider socket plus the durable session linkage.
 */
@ObjectType()
export class StartRealtimeClientSessionResult {
    /** ID of the newly created `AIAgentSession` record. */
    @Field(() => String)
    AgentSessionId: string;

    /** ID of the conversation the session is attached to (supplied or freshly created). */
    @Field(() => String)
    ConversationId: string;

    /** The provider that minted the credential (e.g. `'openai'`). */
    @Field(() => String)
    Provider: string;

    /** The provider realtime model id the session is scoped to (e.g. `gpt-realtime`). */
    @Field(() => String)
    Model: string;

    /**
     * The short-lived client secret the browser presents to the provider to authenticate. Empty on a relay session
     * ({@link StartRealtimeClientSessionResult.Transport} `relay`), whose {@link StartRealtimeClientSessionResult.RelayUrl}
     * carries the relay's ticket instead.
     */
    @Field(() => String)
    EphemeralToken: string;

    /** ISO-8601 timestamp at which {@link StartRealtimeClientSessionResult.EphemeralToken} (or a relay session's ticket) expires. */
    @Field(() => String)
    ExpiresAt: string;

    /**
     * How the browser reaches the provider: `direct` (with the ephemeral token) or `relay` (through MJAPI's realtime
     * relay at {@link StartRealtimeClientSessionResult.RelayUrl}). Null means direct.
     */
    @Field(() => String, { nullable: true })
    Transport?: string;

    /**
     * Where a relay session's browser connects (MJAPI's realtime relay). Null on a direct session. The URL carries the
     * session's ticket, so it is a credential and is never logged.
     */
    @Field(() => String, { nullable: true })
    RelayUrl?: string;

    /** JSON string of the provider-native session config the browser applies verbatim. */
    @Field(() => String)
    SessionConfigJson: string;

    /** Display name of the realtime model the session uses (e.g. `GPT Realtime 2`). Null when unknown. */
    @Field(() => String, { nullable: true })
    ModelName?: string;

    /**
     * `DriverClass` of the vendor that actually runs the session (e.g. `OpenAIRealtime`,
     * `ElevenLabsRealtime`). Null when unknown.
     *
     * Surfaced to the BROWSER because on the default-model path the framework picks the vendor itself:
     * without this the caller cannot tell which vendor spoke, and so cannot diagnose a voice that did
     * not land (issue #3530). `ModelName` alone is not enough — one model can resolve to different
     * vendors depending on which API keys a deployment configures.
     */
    @Field(() => String, { nullable: true })
    DriverClass?: string;

    /**
     * DB-driven progress-narration instruction template (contains a `{{ progressMessage }}`
     * placeholder). Null when the narration prompt is not present in this deployment's metadata —
     * the browser falls back to its built-in narration text.
     */
    @Field(() => String, { nullable: true })
    NarrationInstructionsTemplate?: string;

    /**
     * DB-driven desktop-control context note (`Realtime Co-Agent - Desktop Control Note`).
     * Null when that prompt is not present in this deployment's metadata — Electron desktop clients
     * fall back to their concise built-in note.
     */
    @Field(() => String, { nullable: true })
    DesktopControlNoteTemplate?: string;

    /**
     * JSON object string keyed by channel NAME mapping to that channel's persisted state JSON from
     * the caller's PRIOR session (`lastSessionId`) — e.g. `{"Whiteboard":"{...board scene...}"}`.
     * Null when no `lastSessionId` was supplied, the prior session has no persisted channel state,
     * the prior session is not owned by the caller, or the restore failed for any reason (restore
     * is strictly best-effort — a session start NEVER fails because of it).
     */
    @Field(() => String, { nullable: true })
    PriorChannelStatesJson?: string;

    /**
     * The effective narration pace (`realtime.narration.paceMs` from the co-agent's effective
     * configuration) — minimum gap in ms between spoken progress updates. Null when not
     * configured (the browser uses its built-in pacing default). In the client-direct topology
     * narration pacing is enforced CLIENT-side, so the server surfaces the configured value here.
     */
    @Field(() => Int, { nullable: true })
    NarrationPaceMs?: number;

    /**
     * JSON of the RESOLVED effective realtime configuration for this session (type
     * `DefaultConfiguration` ← agent `TypeConfiguration` ← authorized runtime overrides,
     * deep-merged + normalized server-side). The browser uses it to apply client-side concerns
     * (e.g. per-provider voice settings consumed by client drivers, narration pacing). Null only
     * when the prepare service did not resolve a config (back-compat).
     */
    @Field(() => String, { nullable: true })
    EffectiveConfigJson?: string;

    /** Server-resolved effective output modality (`'audio-and-text'` or `'listen-only'`). */
    @Field(() => String, { nullable: true })
    OutputMode?: string;

    /** Server-resolved effective tool policy ceiling (`'full'` or `'read-only'`). */
    @Field(() => String, { nullable: true })
    ToolPolicy?: string;

    /**
     * JSON of the server's resolved channel policy for this session (`RealtimeSessionClientPolicy`):
     * which of the channel candidates the browser reported are in the session (registry kill switch,
     * agent and app `channels` configuration applied), with each one's resolved display and config,
     * plus the app/static client-tool tiers. Null when the caller reported no channel candidates (a
     * client that predates channel scoping) — the browser then resolves the scope locally.
     */
    @Field(() => String, { nullable: true })
    ClientPolicyJson?: string;

    /**
     * JSON of the session's live-avatar status (`RealtimeAvatarStatus` from `@memberjunction/ai`): whether the voiced
     * agent asked for an avatar, whether the model renders it, and why not. The browser reads it after connecting and
     * tells the user once when the call is audio only. Null when the agent asked for no avatar (its video setting is
     * off).
     */
    @Field(() => String, { nullable: true })
    AvatarStatusJson?: string;

    /**
     * Seconds one provider connection lasts before the browser must reconnect: the catalog value
     * (`ModelConfiguration.Realtime` on the model / model-vendor rows) narrowed to the driver's provider ceiling.
     * Carried as its own field because the server keeps framework timing out of `SessionConfigJson` (that bag goes
     * to the provider verbatim). Null when neither the catalog nor the driver knows one.
     */
    @Field(() => Int, { nullable: true })
    ConnectionMaxSeconds?: number;

    /** Credential / relay-ticket lifetime in seconds that the browser schedules its refresh by. Null when not configured. */
    @Field(() => Int, { nullable: true })
    SessionMaxSeconds?: number;

    /** Seconds before {@link StartRealtimeClientSessionResult.ConnectionMaxSeconds} at which the browser reconnects. */
    @Field(() => Int, { nullable: true })
    ReconnectBufferSeconds?: number;

    /**
     * Whether the browser may resume with the provider's native resumption handle. Always `false` for a zero data
     * retention session, whatever the driver's default.
     */
    @Field(() => Boolean, { nullable: true })
    TrustNativeResumption?: boolean;
}

/**
 * Result of {@link RealtimeClientSessionResolver.SaveSessionChannelArtifact} — a structured
 * success/failure envelope (graceful failures like a missing artifact type must not throw).
 */
@ObjectType()
export class SaveSessionChannelArtifactResult {
    /** True when the artifact + first version were both persisted. */
    @Field(() => Boolean)
    Success: boolean;

    /** Human-readable failure reason. Null on success. */
    @Field(() => String, { nullable: true })
    ErrorMessage?: string;

    /** ID of the created `MJ: Artifacts` row. Null when creation failed before the header saved. */
    @Field(() => String, { nullable: true })
    ArtifactID?: string;

    /** ID of the created `MJ: Artifact Versions` row (version 1). Null on failure. */
    @Field(() => String, { nullable: true })
    ArtifactVersionID?: string;

    /**
     * True when the version was also linked into conversation history via a
     * `MJ: Conversation Detail Artifacts` junction row. False when the session has no
     * conversation, no conversation detail was stamped with this session id yet, or the
     * (best-effort) junction save failed — none of which fail the overall save.
     */
    @Field(() => Boolean)
    ConversationDetailLinked: boolean;
}

/**
 * Result of {@link RealtimeClientSessionResolver.CancelRealtimeSessionTool} — a structured
 * success/failure envelope, mirroring {@link SaveSessionChannelArtifactResult}: tolerated
 * problems (an unexpected registry error) come back as `Success: false`, never a throw, while
 * authn/ownership violations still throw like the sibling mutations.
 */
@ObjectType()
export class CancelRealtimeSessionToolResult {
    /**
     * How many in-flight delegations were aborted. `0` is a legitimate SUCCESS outcome — the
     * work the user wanted dead may simply have finished (or never started) already.
     */
    @Field(() => Int)
    AbortedCount: number;

    /** True when the cancel request was processed (even when nothing was in flight). */
    @Field(() => Boolean)
    Success: boolean;

    /** Human-readable failure reason. Null on success. */
    @Field(() => String, { nullable: true })
    ErrorMessage?: string;
}

/**
 * Result of {@link RealtimeClientSessionResolver.UploadRealtimeRecording} — a structured
 * success/failure envelope. A recording-storage failure must never throw to the browser (the
 * session it belongs to has already ended), so problems come back as `Success: false` with a
 * human-readable reason; only ownership/authn violations (from `LoadOwnedRealtimeSession`) still throw.
 */
@ObjectType()
export class UploadRealtimeRecordingResult {
    /** True when the audio was stored and the session was stamped with the recording file. */
    @Field(() => Boolean)
    Success: boolean;

    /** Human-readable failure reason. Null on success. */
    @Field(() => String, { nullable: true })
    ErrorMessage?: string;

    /** ID of the created `MJ: Files` row holding the uploaded recording. Null on failure. */
    @Field(() => String, { nullable: true })
    FileID?: string;
}

/**
 * Result of {@link RealtimeClientSessionResolver.RefreshRealtimeClientSessionToken} — a structured
 * success/failure envelope returning freshly minted ephemeral credentials or an extended relay grant
 * for an active client-direct session.
 */
@ObjectType()
export class RefreshRealtimeClientSessionTokenResult {
    @Field(() => Boolean)
    Success: boolean;

    /** Discriminator for the refreshed credential: `'token'` or `'relay'`. */
    @Field(() => String, { nullable: true })
    Kind?: 'token' | 'relay';

    @Field(() => String, { nullable: true })
    EphemeralToken?: string;

    @Field(() => String, { nullable: true })
    ExpiresAt?: string;

    @Field(() => String, { nullable: true })
    RelayUrl?: string;

    @Field(() => String, { nullable: true })
    SessionConfigJson?: string;

    /** The re-stamped catalog timing (see {@link StartRealtimeClientSessionResult.ConnectionMaxSeconds}); null on an in-place relay extension. */
    @Field(() => Int, { nullable: true })
    ConnectionMaxSeconds?: number;

    @Field(() => Int, { nullable: true })
    SessionMaxSeconds?: number;

    @Field(() => Int, { nullable: true })
    ReconnectBufferSeconds?: number;

    @Field(() => Boolean, { nullable: true })
    TrustNativeResumption?: boolean;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;
}

/** Input link pair for {@link RealtimeClientSessionResolver.ValidateRealtimeCardLinks}. */
@InputType()
export class RealtimeCardLinkInput {
    @Field(() => String)
    EntityName: string;

    @Field(() => String)
    RecordID: string;
}

/** Per-link server verification result for {@link RealtimeClientSessionResolver.ValidateRealtimeCardLinks}. */
@ObjectType()
export class RealtimeCardLinkVerificationOutput {
    @Field(() => String)
    EntityName: string;

    @Field(() => String)
    RecordID: string;

    @Field(() => Boolean)
    Verified: boolean;

    @Field(() => String, { nullable: true })
    Reason?: string;
}

const REFRESH_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
/**
 * Mints per window allowed on top of the planned connection moves: reconnects after a lost connection (OpenAI and xAI
 * mint a fresh token on each), the proactive refresh before a credential expires, and slack. It covers one burst the
 * client's rapid-reconnect breaker lets through (5) plus a few more drops, and still stops a client minting in a loop.
 * It is also the whole limit when the session's connection length is unknown.
 */
const REFRESH_RATE_LIMIT_DROP_ALLOWANCE = 8;
/**
 * The shortest connection the mint limit is sized for. The limit grows as the connection shortens (a planned move per
 * soft window), so without a floor a mis-entered catalog length (1 s) would allow over a thousand mints per window. The
 * floor caps the limit at 40 planned moves plus {@link REFRESH_RATE_LIMIT_DROP_ALLOWANCE}; the shortest real provider
 * connection is minutes long, and the 45 s test override stays above the floor.
 */
const REFRESH_RATE_LIMIT_MIN_CONNECTION_SECONDS = 30;
/**
 * Refresh calls per window allowed beyond the mint limit, so failed refreshes stay bounded too. A reconnect cycle can
 * retry a failing refresh on every attempt: a planned move's recovery (about 85 s at one attempt per 5 s) makes about
 * 17. This covers two such cycles plus slack. It is the server's own budget, kept apart from the client's per-cycle
 * attempt cap so a client-side tuning change cannot widen what the server lets through.
 */
const REFRESH_RATE_LIMIT_FAILED_CALL_ALLOWANCE = 40;

/** The refresh history of one session within the rate-limit window. */
interface RefreshRateLimitBucket {
    /** Every refresh call admitted, failed or not. */
    Calls: number[];
    /** Refreshes that minted a credential, plus those still in flight (released if they fail). */
    Mints: number[];
}



/**
 * Resolver for the client-direct realtime voice topology. A single {@link SessionManager} and a
 * single {@link RealtimeClientSessionService} are shared across requests — neither holds per-user or
 * per-provider state; every method is passed the request `contextUser` + provider explicitly.
 */
@Resolver()
export class RealtimeClientSessionResolver extends ResolverBase {
    // Declaration order matters: `clientSessionService` must be initialized before `sessionManager`
    // reads it, so `SessionManager.CloseSession` finalizes co-agent observability runs (see
    // `finalizeObservabilityRuns`) through the SAME `RealtimeClientSessionService` instance that
    // `AppendPromptRunMessage`/`AccumulatePromptRunUsage` (below) accumulated per-run write-chain
    // state on — otherwise that cleanup silently no-ops on a freshly-constructed instance.
    private readonly clientSessionService = new RealtimeClientSessionService();
    private readonly sessionManager = new SessionManager(this.clientSessionService);
    private readonly runIDVerifier = new SessionRunIDVerifier();

    /**
     * The reason a `Save()`/`Delete()` returned false, for a log line. `CompleteMessage` renders
     * `Message`, `Error` and every `Errors[]` entry (validation errors included, since `Save()`
     * runs `Validate()` and records its errors there), so there is no separate `Validate()` call.
     * When a subclass refused the write without recording anything, say so explicitly instead of
     * "unknown error", which is what hid MJ#4791.
     *
     * Only a NULL `LatestResult` proves the refusal happened before the provider (nothing was
     * registered at all). A SUCCESS `LatestResult` is an earlier save on the same instance — the
     * refusal registered nothing — so its text must never be reported as this failure's reason.
     */
    private describeSaveFailure(entity: BaseEntity): string {
        const latest = entity.LatestResult;
        if (!latest) {
            return `no failure detail recorded (LatestResult null; ResultHistory length ${entity.ResultHistory.length}) ` +
                '— the write was refused before reaching the provider';
        }
        if (latest.Success) {
            return 'no failure detail recorded (latest result entry is a prior success; ' +
                `ResultHistory length ${entity.ResultHistory.length})`;
        }
        const detail = latest.CompleteMessage?.trim();
        return detail || `no failure detail recorded (LatestResult empty; ResultHistory length ${entity.ResultHistory.length})`;
    }

    /**
     * Start a client-direct realtime voice session targeting `targetAgentId`.
     *
     * Flow:
     * 1. Authorize — the caller must have `CanRun` on the **target** agent; denial throws and no
     *    session is created.
     * 2. Resolve the co-agent id via the metadata-driven resolution chain (runtime `coAgentId` →
     *    agent's `DefaultCoAgentID` → type-level `AIAgentCoAgent` default row → global Realtime Co-Agent) —
     *    see {@link ResolveRealtimeCoAgentID} for the full contract.
     * 3. Create the durable `AIAgentSession` (run by the co-agent), storing `targetAgentID` in its
     *    config — the target later relays use, re-authorized for the caller on each relay.
     * 4. Mint the {@link import('@memberjunction/ai').ClientRealtimeSessionConfig} via the service.
     *    On failure the just-created session is closed so no half-open session leaks.
     *
     * **SECURITY NOTE — `clientToolsJson`:** these are CLIENT-EXECUTED UI tools (e.g. the live
     * whiteboard's `Whiteboard.*` surface). The server only *declares* them to the realtime model
     * so it can call them — the server NEVER executes them, and a relayed call for one of these
     * names falls into the standard "not available" path on the server side. They grant no
     * server-side capability whatsoever; server-executed tools remain exclusively server-declared
     * (`invoke-target-agent` + future action wiring). The declarations are still validated
     * (count cap, size cap, per-tool shape) so a hostile client can't bloat the session config.
     *
     * @param targetAgentId The agent the co-agent voices. OPTIONAL when the resolved co-agent
     *   has pairing rows with an `IsDefault` target (`MJ: AI Agent Co Agents`) — the default
     *   pairing stands in. Required for a universal co-agent (zero pairing rows). When the
     *   co-agent HAS pairing rows, a supplied target must be in that list (clear error otherwise).
     * @param coAgentId Optional EXPLICIT co-agent choice (`MJ: AI Agents.ID` of an Active,
     *   Realtime-type agent). When set, the server uses exactly that co-agent and FAILS with a
     *   clear reason if it can't (no silent fallback — mirroring `preferredModelId`'s contract).
     *   Omit to let metadata drive the choice: the target agent's `DefaultCoAgentID`, then the
     *   type-level `AIAgentCoAgent` default row for its agent type, then the global Realtime Co-Agent.
     * @param configOverridesJson Optional RUNTIME configuration-override layer (the most-specific
     *   layer of the effective-config merge: type `DefaultConfiguration` ← agent
     *   `TypeConfiguration` ← this). **Authorization-gated**: requires the
     *   `Realtime: Advanced Session Controls` authorization — unauthorized callers receive a
     *   structured rejection (never a silent ignore). Must be a JSON object.
     * @param showsAgentVideo `false` from an app that shows no agent video (no channel of it shows it: the embeddable
     *   widgets, the mobile app): the session asks the model for no avatar, and `AvatarStatusJson` says `host`. Absent or
     *   `true`: the app may show it. It only ever turns video off, so it needs no authorization.
     * @param conversationBranchId Optional fork (`MJ: Conversation Branches.ID`) the session starts on;
     *   omitted is Main. It must be a fork of `conversationId`, else the start fails and no session is
     *   created. The session's history is read from that fork's path and its transcript is written there.
     *
     * @returns The ephemeral config + session linkage the browser needs to open its socket.
     */
    @Mutation(() => StartRealtimeClientSessionResult)
    async StartRealtimeClientSession(
        @Arg('targetAgentId', () => String, { nullable: true }) targetAgentId: string | undefined,
        @Ctx() { userPayload, providers }: AppContext,
        @Arg('conversationId', () => String, { nullable: true }) conversationId?: string,
        @Arg('lastSessionId', () => String, { nullable: true }) lastSessionId?: string,
        @Arg('preferredModelId', () => String, { nullable: true }) preferredModelId?: string,
        @Arg('clientToolsJson', () => String, { nullable: true }) clientToolsJson?: string,
        @Arg('coAgentId', () => String, { nullable: true }) coAgentId?: string,
        @Arg('configOverridesJson', () => String, { nullable: true }) configOverridesJson?: string,
        @Arg('recordingStartedAt', () => String, { nullable: true }) recordingStartedAt?: string,
        @Arg('recordingConsent', () => Boolean, { nullable: true }) recordingConsent?: boolean,
        @Arg('mediaCollectionId', () => String, { nullable: true }) mediaCollectionId?: string,
        @Arg('applicationId', () => String, { nullable: true }) applicationId?: string,
        @Arg('appContextJson', () => String, { nullable: true }) appContextJson?: string,
        @Arg('channelCandidatesJson', () => String, { nullable: true }) channelCandidatesJson?: string,
        @Arg('showsAgentVideo', () => Boolean, { nullable: true }) showsAgentVideo?: boolean,
        @Arg('conversationBranchId', () => String, { nullable: true }) conversationBranchId?: string,
        @Arg('hostNarrowingJson', () => String, { nullable: true }) hostNarrowingJson?: string,
    ): Promise<StartRealtimeClientSessionResult> {
        const { contextUser, provider } = this.requireUserAndProvider(userPayload, providers);
        if (IsNotetakerLiveCallAgentMintTarget(applicationId)) {
            if (!(await IsNotetakerEnabledByOrg(provider, contextUser))) {
                throw new Error('Notetaker is disabled for this organization.');
            }
            if (!(await IsNotetakerLiveCallAgentEnabledByOrg(provider, contextUser))) {
                throw new Error('Live Call Agent is disabled for this organization.');
            }
        }

        const coAgentID = await ResolveRealtimeCoAgentID(targetAgentId, coAgentId, contextUser, provider);
        // PAIRING CONSTRAINTS: a co-agent with pairing rows is restricted to that target list
        // (with the IsDefault row standing in when no runtime target was supplied); zero rows =
        // universal, today's behavior untouched. Resolves the AUTHORITATIVE target id.
        const effectiveTargetId = await this.resolveConstrainedTargetAgentID(coAgentID, targetAgentId, contextUser, provider);
        await this.CheckAPIKeyScopeAuthorization('agent:execute', effectiveTargetId, userPayload);
        await this.assertCanRunTarget(effectiveTargetId, contextUser, provider);
        // RUNTIME-OVERRIDE GATE: configOverridesJson and a DEVIATING explicit model both require
        // the 'Realtime: Advanced Session Controls' authorization (structured rejection, never a
        // silent ignore). Plain starts and within-pairing target selection are never gated here.
        await this.assertRuntimeOverridesAuthorized(coAgentID, configOverridesJson, preferredModelId, contextUser, provider);

        // PUBLIC WEB-WIDGET VOICE CAP (public-web-widget.md W4): when the caller is a widget guest,
        // resolve the deployment's hard duration ceiling and stamp an absolute deadline on the session.
        // The SessionJanitor force-closes (finalizing runs) past the deadline — a server-authoritative
        // bound that does not depend on the client honoring its own abuse guard or the ephemeral token TTL.
        const maxSessionSeconds = await this.resolveWidgetVoiceCapSeconds(userPayload, providers);
        const config: RealtimeSessionConfig = { targetAgentID: effectiveTargetId };
        if (maxSessionSeconds) {
            config.maxSessionDeadlineIso = new Date(Date.now() + maxSessionSeconds * 1000).toISOString();
        }
        // Per-session media-kit override: stored on the session config so the server-side MediaChannelServer
        // resolves it (over the agent default) at start. Validate the id here — a malformed value is
        // dropped (logged), never interpolated; the session still starts and falls back to the agent kit.
        const mediaOverride = mediaCollectionId?.trim();
        if (mediaOverride) {
            if (IsValidUUID(mediaOverride)) {
                config.mediaCollectionID = mediaOverride;
            } else {
                LogStatus(
                    `StartRealtimeClientSession: ignoring malformed mediaCollectionId '${mediaCollectionId}' — ` +
                        'using the agent default media kit.',
                );
            }
        }
        const verifiedConversationId = await this.assertConversationOwnershipForStart(
            conversationId,
            contextUser,
            provider,
        );
        const sessionBranchId = await this.resolveSessionBranch(verifiedConversationId, conversationBranchId, contextUser, provider);
        if (sessionBranchId) {
            config.conversationBranchID = sessionBranchId;
        }
        // The initial Config carries `maxSessionDeadlineIso` for capped sessions — a server-authoritative key
        // that `MJAIAgentSessionEntityServer` refuses to let the session OWNER write, so this write (and only
        // this one, built entirely from server-decided values) runs in the trusted scope.
        const session = await RunWithTrustedSessionConfigWrites(() =>
            this.sessionManager.CreateSession(
                {
                    agentID: coAgentID,
                    userID: contextUser.ID,
                    conversationID: verifiedConversationId,
                    lastSessionID: lastSessionId,
                    config: JSON.stringify(config),
                },
                contextUser,
                provider,
            ),
        );

        // Best-effort: stamp recording-start metadata when the browser captured (with consent) at start.
        await this.stampRecordingStart(session, recordingConsent, recordingStartedAt, contextUser, provider);

        const clientTools = this.parseClientTools(clientToolsJson);
        const channelCandidates = this.parseChannelCandidates(channelCandidatesJson);
        // Best-effort model-context hydration: the PRIOR session chain's transcript (ownership-
        // checked, capped) is framed into the system prompt so the model REMEMBERS the last leg.
        // Strictly tolerant — any problem yields no hydration, never a failed start.
        const prior = await this.loadPriorTranscript(lastSessionId, contextUser, provider);
        // ...and the TEXT conversation the call is being started from, so a voice session opened
        // mid-thread knows what was already typed. The legs above are excluded: they are already
        // framed as the resumed transcript, and injecting the same turns twice puts two accounts of
        // the same exchange in one prompt.
        const { Messages: conversationMessages, Artifacts: conversationArtifacts } =
            await this.loadConversationHistoryAndArtifacts(
                verifiedConversationId, prior?.LegIDs ?? [], contextUser, provider, sessionBranchId,
            );
        const hostNarrowing = ParseRealtimeHostNarrowing(hostNarrowingJson);
        const result = await this.prepareClientSessionOrClose(
            session, coAgentID, effectiveTargetId, contextUser, provider, preferredModelId, clientTools, prior?.Text,
            configOverridesJson, maxSessionSeconds, applicationId, this.parseAppContext(appContextJson), conversationMessages,
            channelCandidates, showsAgentVideo, conversationArtifacts, hostNarrowing,
        );
        await this.stampVerificationPolicy(session, result.EffectiveConfigJson, lastSessionId, contextUser, provider);
        // Best-effort restore of the PRIOR session's persisted channel states (e.g. the whiteboard
        // board). Strictly tolerant — any problem yields a null field, never a failed start.
        result.PriorChannelStatesJson = (await this.loadPriorChannelStatesJson(lastSessionId, contextUser, provider)) ?? undefined;
        return result;
    }

    /**
     * Refresh the short-lived ephemeral credential (or extend the MJAPI relay ticket) for an
     * already-running client-direct voice session without creating a new `AIAgentSession` row.
     */
    @Mutation(() => RefreshRealtimeClientSessionTokenResult)
    async RefreshRealtimeClientSessionToken(
        @Arg('agentSessionId', () => String) agentSessionId: string,
        @Ctx() { userPayload, providers }: AppContext,
        @Arg('allowFreshReopen', () => Boolean, { nullable: true }) allowFreshReopen?: boolean,
    ): Promise<RefreshRealtimeClientSessionTokenResult> {
        const { contextUser, provider } = this.requireUserAndProvider(userPayload, providers);
        const session = await this.loadOwnedActiveSession(agentSessionId, contextUser, provider);

        if (IsMaxSessionDeadlineElapsed(session.Config_)) {
            await this.sessionManager.CloseSession(session.ID, contextUser, provider, 'TimeLimit');
            return {
                Success: false,
                ErrorMessage: 'Session time limit reached.',
            };
        }

        const config = this.readSessionConfig(session);
        if (IsNotetakerLiveCallAgentMintTarget(config.applicationID)) {
            if (!(await IsNotetakerEnabledByOrg(provider, contextUser))) {
                return { Success: false, ErrorMessage: 'Notetaker is disabled for this organization.' };
            }
            if (!(await IsNotetakerLiveCallAgentEnabledByOrg(provider, contextUser))) {
                return { Success: false, ErrorMessage: 'Live Call Agent is disabled for this organization.' };
            }
        }
        await this.CheckAPIKeyScopeAuthorization('agent:execute', this.mintedTargetAgentID(session.ID, config), userPayload);
        const maxMints = this.resolveRefreshRateLimit(session.ID, config);
        const reservedAtMs = this.reserveRefreshUnderRateLimit(session.ID, maxMints);
        if (reservedAtMs === null) {
            return {
                Success: false,
                ErrorMessage: 'Rate limit exceeded: too many token refreshes for this session.',
            };
        }

        // A refresh that mints nothing gives its mint slot back: a reconnect retries a failing refresh on each attempt,
        // and those failures must not use up the budget the call needs once the provider recovers.
        let minted = false;
        let refreshed: Awaited<ReturnType<RealtimeClientSessionService['RefreshClientSessionCredential']>>;
        try {
            await this.assertCanRunTarget(this.mintedTargetAgentID(session.ID, config), contextUser, provider);

            const runUser = ResolveScopedAnonymousRunUser(contextUser);
            const remainingSeconds = RemainingSessionSeconds(session.Config_);
            const persistedSnapshot = config.realtimeMintSnapshot
                ? {
                      ...config.realtimeMintSnapshot,
                      ...(config.outputMode ? { outputMode: MinRealtimeOutputMode(config.realtimeMintSnapshot.outputMode, config.outputMode) } : {}),
                      ...(config.toolPolicy ? { toolPolicy: MinRealtimeToolPolicy(config.realtimeMintSnapshot.toolPolicy, config.toolPolicy) } : {}),
                      ...(config.hostNarrowing
                          ? { hostNarrowing: NarrowRealtimeHostNarrowing(config.realtimeMintSnapshot.hostNarrowing, config.hostNarrowing) }
                          : {}),
                  }
                : undefined;
            refreshed = await this.clientSessionService.RefreshClientSessionCredential(
                {
                    AgentSessionID: session.ID,
                    CoAgentID: session.AgentID,
                    ...(persistedSnapshot ? { PersistedMintSnapshot: persistedSnapshot } : {}),
                    RemainingSessionSeconds: remainingSeconds,
                    ...(allowFreshReopen === true ? { AllowFreshReopen: true } : {}),
                },
                runUser,
                provider,
            );
            minted = refreshed.Success;
        } finally {
            if (!minted) {
                this.releaseRefreshMint(session.ID, reservedAtMs);
            }
        }

        if (refreshed.Success) {
            await this.sessionManager.Heartbeat(agentSessionId, contextUser, provider);
        }

        return {
            Success: refreshed.Success,
            ...(refreshed.Kind ? { Kind: refreshed.Kind } : {}),
            ...(refreshed.EphemeralToken !== undefined ? { EphemeralToken: refreshed.EphemeralToken } : {}),
            ...(refreshed.ExpiresAt !== undefined ? { ExpiresAt: refreshed.ExpiresAt } : {}),
            ...(refreshed.RelayUrl !== undefined ? { RelayUrl: refreshed.RelayUrl } : {}),
            ...(refreshed.SessionConfigJson !== undefined ? { SessionConfigJson: refreshed.SessionConfigJson } : {}),
            ...(refreshed.ConnectionMaxSeconds !== undefined ? { ConnectionMaxSeconds: refreshed.ConnectionMaxSeconds } : {}),
            ...(refreshed.SessionMaxSeconds !== undefined ? { SessionMaxSeconds: refreshed.SessionMaxSeconds } : {}),
            ...(refreshed.ReconnectBufferSeconds !== undefined ? { ReconnectBufferSeconds: refreshed.ReconnectBufferSeconds } : {}),
            ...(refreshed.TrustNativeResumption !== undefined ? { TrustNativeResumption: refreshed.TrustNativeResumption } : {}),
            ...(refreshed.ErrorMessage !== undefined ? { ErrorMessage: refreshed.ErrorMessage } : {}),
        };
    }

    /**
     * The agent the session was minted to voice, from the server-written mint snapshot: this instance's copy, else the
     * protected `realtimeMintSnapshot` on the session row. Never `Config.targetAgentID`: the owner can rewrite it, and a
     * refresh re-mints the snapshot built for the original agent, so pointing it at another agent the owner can run would
     * keep the call minting after the owner lost `CanRun` on the original. Throws when neither copy names one, so the
     * refresh is refused.
     */
    private mintedTargetAgentID(sessionID: string, config: RealtimeSessionConfig): string {
        const target = RealtimeMintSnapshotRegistry.Instance.Get(sessionID)?.targetAgentID ?? config.realtimeMintSnapshot?.targetAgentID;
        if (typeof target !== 'string' || target.length === 0) {
            throw new Error(`Realtime session ${sessionID} has no server-recorded target agent, so its credential cannot be refreshed`);
        }
        return target;
    }

    /**
     * The credential mints one session may make per rate-limit window. A connection with a known length is moved before
     * it ends: at the earliest, once its soft window opens, which the client never lets start before
     * `REALTIME_MAX_SOFT_WINDOW_DURATION_SHARE` of the connection has passed. So the planned moves per window are sized
     * from that shortest cadence (a 45 s connection moves about every 29 s, not every 45 s), and
     * {@link REFRESH_RATE_LIMIT_DROP_ALLOWANCE} is added for drops and proactive refreshes. A length below
     * {@link REFRESH_RATE_LIMIT_MIN_CONNECTION_SECONDS} is sized as that floor, which caps the limit.
     */
    private resolveRefreshRateLimit(sessionID: string, config: RealtimeSessionConfig): number {
        const snapshot = RealtimeMintSnapshotRegistry.Instance.Get(sessionID) ?? config.realtimeMintSnapshot;
        const connectionMaxSeconds =
            snapshot?.connectionMaxSeconds ??
            ExtractRealtimeTimingConfig(snapshot?.sessionParams?.Config).ConnectionMaxSeconds;
        if (!connectionMaxSeconds || connectionMaxSeconds <= 0) {
            return REFRESH_RATE_LIMIT_DROP_ALLOWANCE;
        }
        const sizedConnectionSeconds = Math.max(connectionMaxSeconds, REFRESH_RATE_LIMIT_MIN_CONNECTION_SECONDS);
        const shortestMoveSeconds = sizedConnectionSeconds * (1 - REALTIME_MAX_SOFT_WINDOW_DURATION_SHARE);
        const plannedMoves = Math.ceil(REFRESH_RATE_LIMIT_WINDOW_MS / 1000 / shortestMoveSeconds);
        return plannedMoves + REFRESH_RATE_LIMIT_DROP_ALLOWANCE;
    }

    /**
     * Admits one refresh under the session's rolling-window limits and reserves a mint slot for it: at most `maxMints`
     * mints (counting refreshes in flight), and at most `maxMints + REFRESH_RATE_LIMIT_FAILED_CALL_ALLOWANCE` calls in
     * all, so a client whose refreshes keep failing is stopped too.
     *
     * @returns The reservation's timestamp, to pass to {@link releaseRefreshMint} if the refresh mints nothing; or
     *   `null` when the refresh is refused.
     */
    private reserveRefreshUnderRateLimit(sessionID: string, maxMints: number, nowMs: number = Date.now()): number | null {
        const key = NormalizeUUID(sessionID);
        const cutoff = nowMs - REFRESH_RATE_LIMIT_WINDOW_MS;
        const buckets = getRealtimeResolverSharedState().RefreshRateLimitBuckets;
        const existing = buckets.Get(key);
        const bucket: RefreshRateLimitBucket = {
            Calls: (existing?.Calls ?? []).filter((ts) => ts > cutoff),
            Mints: (existing?.Mints ?? []).filter((ts) => ts > cutoff),
        };
        const refused =
            bucket.Mints.length >= maxMints || bucket.Calls.length >= maxMints + REFRESH_RATE_LIMIT_FAILED_CALL_ALLOWANCE;
        if (!refused) {
            bucket.Calls.push(nowMs);
            bucket.Mints.push(nowMs);
        }
        buckets.Set(key, bucket);
        return refused ? null : nowMs;
    }

    /** Gives back the mint slot {@link reserveRefreshUnderRateLimit} reserved for a refresh that minted nothing. */
    private releaseRefreshMint(sessionID: string, reservedAtMs: number): void {
        const bucket = getRealtimeResolverSharedState().RefreshRateLimitBuckets.Get(NormalizeUUID(sessionID));
        const index = bucket?.Mints.indexOf(reservedAtMs) ?? -1;
        if (bucket && index >= 0) {
            bucket.Mints.splice(index, 1);
        }
    }

    /**
     * Verifies that a client-supplied `conversationId` is both readable by and owned by `contextUser`
     * before binding a new session or hydrating conversation turns/artifacts (`P1-5` IDOR defense).
     */
    private async assertConversationOwnershipForStart(
        conversationId: string | undefined,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string | undefined> {
        const trimmed = conversationId?.trim();
        if (!trimmed) {
            return undefined;
        }
        const conversation = await provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', contextUser);
        const loaded = await conversation.Load(trimmed);
        if (!loaded) {
            throw new Error('Not authorized to start a session on this conversation.');
        }
        const access = AuthorizeSessionAccess(
            {
                SessionUserID: conversation.UserID ?? '',
                ConversationExternalID: conversation.ExternalID ?? null,
                ConversationReadable: true,
            },
            contextUser,
        );
        if (!access.Allowed) {
            throw new Error('Access denied: you do not have access to the requested conversation');
        }
        return trimmed;
    }

    /**
     * The fork a session starts on: null (Main) when none is named; else the named fork, which must
     * belong to the session's conversation. Returns the fork's stored id.
     * @throws when a fork is named without a conversation, or is not a fork of it, or the fork rows cannot be read
     */
    private async resolveSessionBranch(
        conversationId: string | undefined,
        branchId: string | undefined,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string | null> {
        const named = branchId?.trim();
        if (!named) {
            return null;
        }
        if (!conversationId) {
            throw new Error(`StartRealtimeClientSession: fork ${named} needs a conversation`);
        }
        try {
            const scope = await ConversationEngine.LoadScope(conversationId, named, contextUser, provider);
            return scope.BranchID;
        } catch (error) {
            throw new Error(`StartRealtimeClientSession: fork ${named} is not a readable fork of conversation ${conversationId}: ${(error as Error).message}`);
        }
    }

    /**
     * Stamps the identity-verification policy snapshot, the configured unverified duration cap and any
     * verified identity inherited from the resumed session onto the new session's `Config`.
     *
     * The effective config (config cascade) is only known after prepare, so this is a second, narrowly
     * scoped write: it runs only when there is something to stamp. It **fails closed** — a cap that could
     * not be applied would leave the session uncapped, so on a save failure the session is closed and the
     * start fails rather than proceeding without its limits.
     */
    private async stampVerificationPolicy(
        session: MJAIAgentSessionEntity,
        effectiveConfigJson: string | undefined,
        lastSessionId: string | undefined,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        let inheritedVerified: Awaited<ReturnType<typeof LoadInheritedVerifiedIdentity>> = undefined;
        try {
            inheritedVerified = await LoadInheritedVerifiedIdentity(lastSessionId, contextUser, provider);
        } catch (error) {
            LogError(
                `StartRealtimeClientSession: failed to load inherited verified identity for prior session ${lastSessionId}: ${(error as Error).message}`,
            );
        }
        const plan = BuildMintConfigStamps({
            EffectiveRealtime: this.readEffectiveRealtime(effectiveConfigJson),
            ExistingConfigRaw: session.Config_,
            InheritedVerified: inheritedVerified,
            NowMs: Date.now(),
        });
        if (!plan) {
            return;
        }
        session.Config_ = plan.NextConfigRaw;
        const saved = await RunWithTrustedSessionConfigWrites(() => session.Save());
        if (!saved) {
            LogError(
                `RealtimeClientSessionResolver.stampVerificationPolicy save failed for session ${session.ID}: ${this.describeSaveFailure(session)}`,
            );
            await this.sessionManager.CloseSession(session.ID, contextUser, provider, 'Error');
            throw new Error('Failed to apply the session limits; the realtime session was not started.');
        }
    }

    /** The `realtime` section of the resolved effective config JSON, or undefined when absent/unparseable. */
    private readEffectiveRealtime(effectiveConfigJson: string | undefined): unknown {
        if (!effectiveConfigJson) {
            return undefined;
        }
        try {
            return (JSON.parse(effectiveConfigJson) as { realtime?: unknown }).realtime;
        } catch (error) {
            LogError(`RealtimeClientSessionResolver: effective config JSON was unparseable while stamping verification policy: ${(error as Error).message}`);
            return undefined;
        }
    }

    /**
     * Execute a single tool call the browser relayed from its provider socket and return the
     * serialized result for the browser to relay back to the model.
     *
     * Ownership-gated. The target agent id is read from the session config and `CanRun` on it is
     * checked for the caller on every call, because the owner can edit the config. A direct-action
     * call from a scope-limited caller is refused before any elevation. Heartbeats the session on
     * success.
     *
     * @returns The serialized tool result JSON.
     */
    @Mutation(() => String)
    async ExecuteRealtimeSessionTool(
        @Arg('agentSessionId', () => String) agentSessionId: string,
        @Arg('callId', () => String) callId: string,
        @Arg('toolName', () => String) toolName: string,
        @Arg('argsJson', () => String) argsJson: string,
        @Ctx() { userPayload, providers }: AppContext,
        @PubSub() pubSub: PubSubEngine,
    ): Promise<string> {
        const { contextUser, provider } = this.requireUserAndProvider(userPayload, providers);
        const session = await this.loadOwnedActiveSession(agentSessionId, contextUser, provider);
        const config = this.readSessionConfig(session);
        await this.CheckAPIKeyScopeAuthorization('agent:execute', config.targetAgentID, userPayload);
        await this.assertCanRunTarget(config.targetAgentID, contextUser, provider);
        if (toolName !== INVOKE_TARGET_AGENT_TOOL_NAME && IsScopeLimitedPrincipal(contextUser)) {
            return this.refuseDirectAction(agentSessionId, toolName);
        }

        // SCOPED-ANONYMOUS ELEVATION (issue #3371): once ownership is proven above, the delegated
        // run + its AI-run-entity writes execute as the system user for a scoped anonymous caller
        // (the caller's role deliberately holds no grants on the run entities). The lead
        // targetAgentID is CanRun-gated against the CALLER just above, and the colleague union
        // just below, so elevation never widens agent authority.
        const runUser = ResolveScopedAnonymousRunUser(contextUser);
        const runIDs = await this.runIDVerifier.Verify(
            session.ID,
            { CoAgentRunID: config.coAgentRunID, PendingFeedbackRunID: config.pendingFeedbackRunID },
            runUser,
            provider,
        );
        if (runUser !== contextUser) {
            LogStatus(
                `ExecuteRealtimeSessionTool: dispatching relayed tool '${toolName}' for session ${agentSessionId} ` +
                    'under the system user (scoped-anonymous caller).',
            );
        }
        LogStatus(
            `ExecuteRealtimeSessionTool: dispatching relayed tool '${toolName}' (callId: ${callId}) for session ${agentSessionId}...`,
        );
        const startTime = Date.now();
        const { ResultJson, PausedRunID, Artifacts } = await this.clientSessionService.ExecuteRelayedTool(
            {
                AgentSessionID: agentSessionId,
                TargetAgentID: config.targetAgentID,
                // Multi-target (Move 4): the session's persisted allowed-agent union — a model-named
                // colleague in the call is validated against this; absent ⇒ single-target behavior.
                AllowedAgents: await FilterAllowedAgentsByCanRun(config.allowedAgents, contextUser),
                // No DirectActions: the service takes them from the session's start-time projection
                // or the target agent's metadata, never from the owner-editable config.
                // Attribution follows the VISITOR even when `runUser` is elevated: the delegated run
                // row and its context-memory scope must stay the person's, not the system user's.
                AttributionUserID: contextUser.ID,
                // Nest the delegated target-agent run under the co-agent observability run (when present).
                ParentRunID: runIDs.CoAgentRunID,
                // The client-tool channel is keyed on the browser session id, so the delegated run can call
                // the surface's tools; the session-start app context gives its prompt the surface context.
                BrowserSessionID: userPayload.sessionId,
                // The app context is a snapshot the browser sent, so a run elevated to the system user
                // does not get it in its prompt.
                AppContext: runUser === contextUser ? config.appContext : undefined,
                Call: { CallID: callId, ToolName: toolName, Arguments: argsJson },
                OnProgress: this.buildDelegationProgressCallback(pubSub, userPayload, agentSessionId, callId),
                // Resume a previously-paused delegated run (if any) with the user's answer.
                ResumeRunID: runIDs.PendingFeedbackRunID,
                // Server-protected ToolPolicy ceiling read from protected session config / mint snapshot.
                ToolPolicy: MinRealtimeToolPolicy(
                    config.toolPolicy,
                    config.hostNarrowing?.ToolPolicy,
                    config.realtimeMintSnapshot?.toolPolicy,
                ),
            },
            runUser,
            provider,
        );
        const durationMs = Date.now() - startTime;
        LogStatus(
            `ExecuteRealtimeSessionTool: completed relayed tool '${toolName}' (callId: ${callId}) in ${durationMs}ms`,
        );

        if (toolName !== INVOKE_TARGET_AGENT_TOOL_NAME) {
            await this.persistDirectActionTurn(
                session,
                callId,
                toolName,
                argsJson,
                ResultJson,
                durationMs,
                contextUser,
                provider,
            );
        }

        // Roll the paused-run id forward in the session config: clear the one we just consumed, and
        // store a new one only if the (resumed or fresh) run paused again awaiting feedback.
        await this.updatePendingFeedbackRunID(session, config, PausedRunID);

        // Junction-link any artifacts the delegated run produced into the session's conversation
        // history (best-effort) — so chat, session review, and resume carryover can all see them.
        // Runs as `runUser`: the junction entity is not among an anonymous caller's relay grants.
        // The hidden anchor detail it may need to create, though, is written by the CALLER (#4791)
        // — same reason `persistDirectActionTurn` is: the System user is not the conversation owner.
        await this.linkDelegatedArtifactsToConversation(session, Artifacts, runUser, contextUser, provider);

        await this.sessionManager.Heartbeat(agentSessionId, contextUser, provider);
        return ResultJson;
    }

    /**
     * Builds the `OnProgress` callback threaded into the delegated target-agent run. Each significant
     * progress event (see {@link SIGNIFICANT_PROGRESS_STEPS}) is published to
     * {@link PUSH_STATUS_UPDATES_TOPIC} on this user's `sessionId` so the browser can correlate it to
     * THIS voice session (via `agentSessionID` + `callID`) and feed it to the realtime model to
     * narrate — distinct from a normal `RunAIAgentResolver` agent-run stream by `resolver`/`type`.
     */
    private buildDelegationProgressCallback(
        pubSub: PubSubEngine,
        userPayload: UserPayload,
        agentSessionID: string,
        callID: string,
    ): AgentExecutionProgressCallback {
        return (progress) => {
            if (!SIGNIFICANT_PROGRESS_STEPS.includes(progress.step)) {
                return;
            }
            this.PublishStatusUpdate(pubSub, userPayload.sessionId, JSON.stringify({
                resolver: 'RealtimeClientSessionResolver',
                type: 'RealtimeDelegationProgress',
                agentSessionID,
                callID,
                step: progress.step,
                message: progress.message,
                percentage: progress.percentage,
            }), userPayload);
        };
    }

    /**
     * The tool result for a direct-action call from a scope-limited caller (see the authorization
     * model above). It has the broker's result shape, so the model hears that the tool is not
     * available and can ask the target agent through `invoke-target-agent` instead.
     */
    private refuseDirectAction(agentSessionId: string, toolName: string): string {
        LogStatus(`ExecuteRealtimeSessionTool: refused direct action '${toolName}' for a scope-limited caller on session ${agentSessionId}.`);
        return JSON.stringify({
            success: false,
            output: `The tool '${toolName}' is not available in this session. Ask the agent to do it with ${INVOKE_TARGET_AGENT_TOOL_NAME}.`,
        });
    }

    /**
     * Rolls the session's `pendingFeedbackRunID` forward after a relayed tool call. The id we just
     * consumed (resumed or none) is dropped; a new paused run id is stored only when the run paused
     * again awaiting feedback. When neither the old nor new value is set, this is a no-op (no save).
     * Best-effort: a save failure is logged, not thrown.
     */
    private async updatePendingFeedbackRunID(
        session: MJAIAgentSessionEntity,
        config: RealtimeSessionConfig,
        pausedRunID: string | undefined,
    ): Promise<void> {
        const previous = config.pendingFeedbackRunID;
        if (!previous && !pausedRunID) {
            return;
        }
        // Start from the RAW stored config so every key survives the rewrite — including the
        // server-authoritative `maxSessionDeadlineIso` and `identityVerification` (dropping either would be
        // refused by `MJAIAgentSessionEntityServer`, and silently losing a verification would be worse).
        const next = { ...ParseConfigObject(session.Config_), targetAgentID: config.targetAgentID, pendingFeedbackRunID: pausedRunID };
        session.Config_ = JSON.stringify(next);
        if (!(await session.Save())) {
            LogError(
                `RealtimeClientSessionResolver.updatePendingFeedbackRunID save failed for session ${session.ID}: ${this.describeSaveFailure(session)}`,
            );
        }
    }

    /**
     * Persist a transcript turn (user or assistant) as a `Conversation Detail` on the session's
     * conversation. Ownership-gated; heartbeats the session on success.
     *
     * The co-agent observability `AIAgentRun`/`AIPromptRun` are created at session start (see
     * {@link RealtimeClientSessionResolver.StartRealtimeClientSession}) and finalized on close;
     * incremental usage telemetry lands on the `AIPromptRun` via
     * {@link RealtimeClientSessionResolver.RelayRealtimeUsage}. Each persisted turn is ALSO appended
     * to the co-agent `AIPromptRun.Messages` (best-effort), so the run captures the full conversation
     * — observability parity with every other MJ agent run, not just token totals.
     *
     * @returns `true` when the transcript turn was persisted.
     */
    @Mutation(() => Boolean)
    async RelayRealtimeTranscript(
        @Arg('agentSessionId', () => String) agentSessionId: string,
        @Arg('role', () => String) role: string,
        @Arg('text', () => String) text: string,
        @Ctx() { userPayload, providers }: AppContext,
        @Arg('replacesPrevious', () => Boolean, { nullable: true }) replacesPrevious?: boolean,
        @Arg('utteranceStartMs', () => Int, { nullable: true }) utteranceStartMs?: number,
        @Arg('utteranceEndMs', () => Int, { nullable: true }) utteranceEndMs?: number,
    ): Promise<boolean> {
        const { contextUser, provider } = this.requireUserAndProvider(userPayload, providers);
        const session = await this.loadOwnedActiveSession(agentSessionId, contextUser, provider);
        await this.CheckAPIKeyScopeAuthorization('agent:execute', session.AgentID, userPayload);
        const persistDetail =
            this.mapTranscriptRole(role) === 'User' || (await this.callerOwnsConversation(session, contextUser, provider));
        if (persistDetail) {
            const saved = replacesPrevious
                ? await this.replacePreviousTranscriptTurn(session, role, text, contextUser, provider, utteranceStartMs, utteranceEndMs)
                : await this.persistTranscriptTurn(session, role, text, contextUser, provider, utteranceStartMs, utteranceEndMs);
            if (!saved) {
                return false;
            }
        }
        // Mirror the turn onto the co-agent's long-lived prompt run so its Messages capture the full
        // conversation (run-viewer observability parity). Best-effort — never fails the transcript relay.
        // The prompt-run write runs as the scoped-anonymous elevated user (issue #3371) — the visible
        // Conversation Detail above deliberately stays on the caller.
        const runUser = ResolveScopedAnonymousRunUser(contextUser);
        const promptRunID = await this.readPromptRunID(session, runUser, provider);
        if (promptRunID) {
            await this.clientSessionService.AppendPromptRunMessage(
                promptRunID,
                this.mapTranscriptRoleToChatRole(role),
                text,
                replacesPrevious ?? false,
                runUser,
                provider,
            );
        }
        await this.sessionManager.Heartbeat(agentSessionId, contextUser, provider);
        return persistDetail;
    }

    /**
     * Maps the relayed transcript role (`'User'`/`'AI'`/`'Assistant'`, case-insensitive) to the
     * standard chat-message role stored in `AIPromptRun.Messages`. Anything that isn't an explicit
     * user turn is treated as the assistant (the co-agent's own speech).
     */
    private mapTranscriptRoleToChatRole(role: string): 'user' | 'assistant' {
        return role.trim().toLowerCase() === 'user' ? 'user' : 'assistant';
    }

    /**
     * Upload a CLIENT-DIRECT session audio recording, store it in MJStorage, link it to the owning
     * `AIAgentSession`, and stamp the session's recording fields. The browser records locally during
     * the call and uploads the assembled blob (base64) once the session ends.
     *
     * Hard gates (in order):
     * 1. Ownership — `LoadOwnedRealtimeSession` enforces `UserID === contextUser.ID` (throws on violation).
     * 2. Consent — `consent !== true` is a hard refusal: no audio is ever stored without it.
     * 3. Storage configuration — the session's agent must resolve a recording storage account (the
     *    agent's `RecordingStorageProviderID`, else `AttachmentStorageProviderID`).
     *
     * Storage failures (and any unexpected throw) come back as `Success: false` with a reason — they
     * NEVER throw to the browser, mirroring the shared {@link storeRealtimeRecording} contract.
     *
     * @param agentSessionId The session the recording belongs to (ownership-gated).
     * @param audioBase64 The base64-encoded recording bytes (client-direct: seekable WAV/PCM).
     * @param mimeType The audio MIME type (`audio/wav` for client-direct; legacy `audio/webm`/`ogg`/`mp4`).
     * @param durationMs Optional client-measured recording duration (ms) — informational.
     * @param consent Whether the user consented to recording. MUST be `true` or the upload is refused.
     * @param peaks Optional capture-time waveform peaks (max-abs per bucket, normalized 0..1). When
     *   present, persisted as a `peaks.json` sidecar beside the recording for fast waveform rendering
     *   without re-decoding the audio.
     * @returns A structured {@link UploadRealtimeRecordingResult} with the created `MJ: Files` id.
     */
    @Mutation(() => UploadRealtimeRecordingResult)
    async UploadRealtimeRecording(
        @Arg('agentSessionId', () => String) agentSessionId: string,
        @Arg('audioBase64', () => String) audioBase64: string,
        @Arg('mimeType', () => String) mimeType: string,
        @Ctx() ctx: AppContext,
        @Arg('durationMs', () => Int, { nullable: true }) durationMs?: number,
        @Arg('consent', () => Boolean, { nullable: true }) consent?: boolean,
        @Arg('peaks', () => [Float], { nullable: true }) peaks?: number[],
    ): Promise<UploadRealtimeRecordingResult> {
        const { contextUser, provider } = this.requireUserAndProvider(ctx.userPayload, ctx.providers);
        const session = await LoadOwnedRealtimeSession(agentSessionId, contextUser, provider);
        await this.CheckAPIKeyScopeAuthorization('agent:execute', session.AgentID, ctx.userPayload);

        // HARD consent gate — no audio is ever stored without an explicit grant.
        if (consent !== true) {
            return { Success: false, ErrorMessage: 'Recording consent was not granted.' };
        }
        if (!session.RecordingStartedAt) {
            return { Success: false, ErrorMessage: 'Recording has not been started for this session.' };
        }
        const validatedMimeType = normalizeAndValidateRecordingMimeType(mimeType);
        if (!validatedMimeType) {
            return { Success: false, ErrorMessage: `Unsupported recording MIME type '${mimeType}'.` };
        }
        const maxBase64Chars = Math.ceil((MAX_RECORDING_UPLOAD_BYTES * 4) / 3) + Math.ceil(MAX_RECORDING_UPLOAD_BYTES * 0.05) + 16;
        if (audioBase64.length > maxBase64Chars) {
            return { Success: false, ErrorMessage: `Recording payload exceeds maximum allowed size (${MAX_RECORDING_UPLOAD_BYTES} bytes).` };
        }

        // ELEVATION (issue #3371, #5195): past the ownership + consent gates, the store is server-side
        // plumbing over entities (MJ: AI Agents read, MJ: Files, the file-session link, the session's
        // recording stamp) that neither a scoped-anonymous relay role nor the stock UI role holds.
        // Attribution flows through the session link, so nothing here depends on the caller's identity.
        const runUser = ResolveRecordingStoreUser(contextUser);
        try {
            const agent = await provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', runUser);
            if (!(await agent.Load(session.AgentID))) {
                return { Success: false, ErrorMessage: `Co-agent ${session.AgentID} for the session could not be loaded.` };
            }

            const accountID = await resolveRecordingStorageAccountID(agent, runUser, provider);
            if (!accountID) {
                return { Success: false, ErrorMessage: 'No recording storage account is configured for this agent.' };
            }

            const buffer = Buffer.from(audioBase64, 'base64');
            if (buffer.length === 0) {
                return { Success: false, ErrorMessage: 'The uploaded recording was empty.' };
            }
            if (buffer.length > MAX_RECORDING_UPLOAD_BYTES) {
                return { Success: false, ErrorMessage: `Recording size (${buffer.length} bytes) exceeds maximum allowed (${MAX_RECORDING_UPLOAD_BYTES} bytes).` };
            }

            const stored = await storeRealtimeRecording({
                Audio: buffer,
                MimeType: validatedMimeType,
                Media: 'Audio',
                StartedAt: session.RecordingStartedAt,
                StorageAccountID: accountID,
                SessionID: agentSessionId,
                ContextUser: runUser,
                Provider: provider,
                // Sanitized capture-time waveform peaks → persisted as a peaks.json sidecar.
                Peaks: this.sanitizePeaks(peaks),
            });

            // Canonical consolidated file written — drop the crash-recovery shards (best-effort).
            // A FileID with an ErrorMessage is an uploaded file the session was not stamped with: the
            // shards are then the only recording the janitor could still recover, so keep them.
            const storedAndStamped = !!stored.FileID && !stored.ErrorMessage;
            if (storedAndStamped) {
                await deleteRealtimeRecordingSegments(agentSessionId, accountID, runUser);
            } else if (stored.FileID) {
                LogError(`RealtimeClientSessionResolver.UploadRealtimeRecording: session ${agentSessionId} has file ${stored.FileID} but it is not stamped (${stored.ErrorMessage}); shards kept`);
            }

            return {
                Success: storedAndStamped,
                FileID: stored.FileID ?? undefined,
                // Report the reason the storage layer knew (e.g. Drive's "Service Accounts do not have
                // storage quota"); the generic sentence is only for when no layer supplied one.
                ErrorMessage: storedAndStamped ? undefined : (stored.ErrorMessage ?? 'Storage upload failed.'),
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`RealtimeClientSessionResolver.UploadRealtimeRecording failed for session ${agentSessionId}: ${message}`);
            return { Success: false, ErrorMessage: message };
        }
    }

    /**
     * Uploads ONE crash-recovery audio shard (~15s) for an IN-PROGRESS recording into the session's
     * folder (`realtime-recordings/<sessionId>/seg-NNNN.r<rate>.pcm` for PCM with a rate in its MIME type,
     * else the legacy `seg-NNNN.<ext>`) as a raw storage object. Durability insurance during a live call
     * so a browser/tab death loses at most the last window; the shards are deleted once the canonical
     * consolidated file lands via {@link UploadRealtimeRecording}, or by the session janitor once it has
     * recovered a recording from them when that upload never arrives. Ownership-
     * gated; consent was already established at session start. Refused (`false`) once the session has
     * its consolidated recording, since nothing would delete a shard written after that. Best-effort —
     * returns `false` (never throws) on any problem so a failed shard never disrupts the live call.
     *
     * @param agentSessionId The in-progress session (ownership-gated).
     * @param segmentIndex 0-based shard index within the session.
     * @param audioBase64 The base64-encoded shard bytes.
     * @param mimeType The audio MIME type.
     * @returns `true` when the shard was stored.
     */
    @Mutation(() => Boolean)
    async UploadRealtimeRecordingSegment(
        @Arg('agentSessionId', () => String) agentSessionId: string,
        @Arg('segmentIndex', () => Int) segmentIndex: number,
        @Arg('audioBase64', () => String) audioBase64: string,
        @Arg('mimeType', () => String) mimeType: string,
        @Ctx() ctx: AppContext,
    ): Promise<boolean> {
        const { contextUser, provider } = this.requireUserAndProvider(ctx.userPayload, ctx.providers);
        const session = await LoadOwnedRealtimeSession(agentSessionId, contextUser, provider);
        await this.CheckAPIKeyScopeAuthorization('agent:execute', session.AgentID, ctx.userPayload);
        try {
            if (!session.RecordingStartedAt) {
                LogStatus(`RealtimeClientSessionResolver.UploadRealtimeRecordingSegment: shard ${segmentIndex} for session ${agentSessionId} refused — recording has not started`);
                return false;
            }
            if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex > MAX_RECORDING_SEGMENT_INDEX) {
                LogStatus(`RealtimeClientSessionResolver.UploadRealtimeRecordingSegment: shard ${segmentIndex} for session ${agentSessionId} refused — invalid segmentIndex`);
                return false;
            }
            const validatedMimeType = normalizeAndValidateRecordingMimeType(mimeType);
            if (!validatedMimeType) {
                LogStatus(`RealtimeClientSessionResolver.UploadRealtimeRecordingSegment: shard ${segmentIndex} for session ${agentSessionId} refused — unsupported MIME type '${mimeType}'`);
                return false;
            }
            const maxBase64Chars = Math.ceil((MAX_RECORDING_SEGMENT_BYTES * 4) / 3) + Math.ceil(MAX_RECORDING_SEGMENT_BYTES * 0.05) + 16;
            if (audioBase64.length > maxBase64Chars) {
                LogStatus(`RealtimeClientSessionResolver.UploadRealtimeRecordingSegment: shard ${segmentIndex} for session ${agentSessionId} refused — payload exceeds byte cap`);
                return false;
            }
            // The consolidated recording already landed and its upload deleted the shards; a shard
            // arriving now (one still on the wire at hang-up) would be an orphan nothing deletes.
            if (session.RecordingFileID) {
                LogStatus(`RealtimeClientSessionResolver.UploadRealtimeRecordingSegment: shard ${segmentIndex} for session ${agentSessionId} refused — the session already has its consolidated recording`);
                return false;
            }
            // Scoped-anonymous elevation (issue #3371) — same rationale as UploadRealtimeRecording.
            const runUser = ResolveScopedAnonymousRunUser(contextUser);
            const agent = await provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', runUser);
            if (!(await agent.Load(session.AgentID))) {
                return false;
            }
            const accountID = await resolveRecordingStorageAccountID(agent, runUser, provider);
            if (!accountID) {
                return false;
            }
            const buffer = Buffer.from(audioBase64, 'base64');
            if (buffer.length === 0 || buffer.length > MAX_RECORDING_SEGMENT_BYTES) {
                return false;
            }
            return await writeRealtimeRecordingSegment({
                SessionID: agentSessionId,
                SegmentIndex: segmentIndex,
                Audio: buffer,
                MimeType: validatedMimeType,
                StorageAccountID: accountID,
                ContextUser: runUser,
            });
        } catch (error) {
            LogError(`RealtimeClientSessionResolver.UploadRealtimeRecordingSegment failed for session ${agentSessionId}: ${error instanceof Error ? error.message : String(error)}`);
            return false;
        }
    }

    /**
     * Relays a co-agent CHANNEL tool-call (browser_ / Whiteboard_ etc.) onto the session's co-agent
     * AIPromptRun.Messages and records the tool execution facts as a hidden ConversationDetail turn.
     * HiddenToUser=true ensures chat components stay speech-only while allowing session review to
     * reconstruct action cards dynamically on load (Option 1).
     * Ownership-gated; best-effort (a missing prompt run / save failure simply returns false).
     *
     * @returns `true` when the tool turn was recorded on the run.
     */
    @Mutation(() => Boolean)
    async RelayRealtimeToolTurn(
        @Arg('agentSessionId', () => String) agentSessionId: string,
        @Arg('toolName', () => String) toolName: string,
        @Ctx() { userPayload, providers }: AppContext,
        @Arg('argsJson', () => String, { nullable: true }) argsJson?: string,
        @Arg('resultJson', () => String, { nullable: true }) resultJson?: string,
    ): Promise<boolean> {
        const { contextUser, provider } = this.requireUserAndProvider(userPayload, providers);
        const session = await this.loadOwnedActiveSession(agentSessionId, contextUser, provider);
        await this.CheckAPIKeyScopeAuthorization('agent:execute', session.AgentID, userPayload);

        // Persist the tool turn facts into a hidden ConversationDetail turn so session review
        // can reconstruct the tool card dynamically on load (Option 1). Best-effort.
        await this.persistDirectActionTurn(
            session,
            undefined,
            toolName,
            argsJson,
            resultJson,
            undefined,
            contextUser,
            provider,
        );

        const runUser = ResolveScopedAnonymousRunUser(contextUser);
        const promptRunID = await this.readPromptRunID(session, runUser, provider);
        if (!promptRunID) {
            return false;
        }
        return this.clientSessionService.AppendPromptRunMessage(
            promptRunID,
            'assistant',
            this.formatToolTurn(toolName, argsJson, resultJson),
            false,
            runUser,
            provider,
        );
    }

    /**
     * Formats a co-agent tool call into a compact, human-readable run line: `🔧 <tool> <args> → <result>`,
     * clipping args/result so a verbose payload never bloats the Messages blob.
     */
    private formatToolTurn(toolName: string, argsJson?: string, resultJson?: string): string {
        const clip = (raw: string | undefined, max: number): string => {
            const t = (raw ?? '').trim();
            return t.length > max ? `${t.slice(0, max)}…` : t;
        };
        const args = clip(argsJson, 200);
        const result = clip(resultJson, 300);
        return `🔧 ${toolName}${args ? ` ${args}` : ''}${result ? ` → ${result}` : ''}`;
    }

    /**
     * Cancel in-flight relayed tool delegations for a session — the CLIENT-DIRECT cancel channel.
     *
     * The browser calls this on an EXPLICIT user cancel (the call overlay's per-card ✕ — a
     * deliberate host policy: true barge-in alone never aborts delegations, since the narration
     * design expects the user to keep talking while delegated work runs). The service-side
     * in-flight registry aborts the matching `AbortController`(s), which fires the delegated
     * run's `cancellationToken`; the original `ExecuteRealtimeSessionTool` mutation then resolves
     * with the run's cancelled/failed result through its normal path.
     *
     * Ownership-gated like the sibling mutations. A **Closed** session is accepted — a cancel can
     * legitimately race teardown, and aborting stragglers is exactly what the caller wants then.
     *
     * @param callId When supplied, only the delegation for that provider call id is aborted;
     *   omit to abort ALL in-flight delegations for the session.
     * @returns A structured {@link CancelRealtimeSessionToolResult}. Tolerant: an unknown call id
     *   or a session with nothing in flight is `Success: true, AbortedCount: 0` (the work may
     *   simply have finished already); an unexpected registry error is a structured failure.
     */
    @Mutation(() => CancelRealtimeSessionToolResult)
    async CancelRealtimeSessionTool(
        @Arg('agentSessionId', () => String) agentSessionId: string,
        @Ctx() { userPayload, providers }: AppContext,
        @Arg('callId', () => String, { nullable: true }) callId?: string,
    ): Promise<CancelRealtimeSessionToolResult> {
        const { contextUser, provider } = this.requireUserAndProvider(userPayload, providers);
        const session = await LoadOwnedRealtimeSession(agentSessionId, contextUser, provider);
        await this.CheckAPIKeyScopeAuthorization('agent:execute', session.AgentID, userPayload);
        try {
            const aborted = this.clientSessionService.CancelInFlightDelegations(agentSessionId, callId);
            return { AbortedCount: aborted, Success: true };
        } catch (error) {
            const message = `CancelRealtimeSessionTool failed for session ${agentSessionId}: ${(error as Error).message}`;
            LogError(message);
            return { AbortedCount: 0, Success: false, ErrorMessage: message };
        }
    }

    /**
     * Relay incremental usage telemetry from the browser's provider socket onto the co-agent's
     * observability `AIPromptRun` (the run created at session start).
     *
     * The browser accumulates the realtime client's `OnUsage` token DELTAS and flushes them here
     * debounced (~10s) plus once at teardown; this mutation ACCUMULATES the deltas onto the
     * prompt run's `TokensPrompt` / `TokensCompletion` (and recomputes `TokensUsed`). Status is
     * deliberately untouched — `FinalizeCoAgentRun` keeps stamping Success/Completed at close,
     * and a post-close flush still lands (accumulation has no Status gate).
     *
     * Ownership-gated like the sibling mutations; a **Closed** session is accepted (the final
     * teardown flush can land after `CloseAgentSession`). Everything PAST the ownership gate is
     * best-effort and tolerant: a missing/malformed session config, an absent `promptRunID`
     * (observability creation was skipped), a failed load, or a failed save all log and return
     * `false` — usage relay must never break a live call.
     *
     * The optional details are the per-modality usage since the last relay: input and output
     * blocks shaped like Core's `RealtimeUsageModalityDetail`, avatar video seconds included. They
     * add into the usage record on the run's `ModelSpecificResponseDetails`, which prices the avatar
     * video at finalize. Only the fields a block defines, with values that are finite numbers of at
     * least 0, are kept; a relay that carries only details (avatar seconds, no tokens) is stored.
     *
     * @param inputTokens Input-token DELTA to add (negative/non-finite values are clamped to 0).
     * @param outputTokens Output-token DELTA to add (negative/non-finite values are clamped to 0).
     * @param usageDetailsJson The per-modality usage since the last relay, as JSON (`{ Input, Output }`).
     * @returns `true` when the accumulated usage was persisted; `false` on any tolerated failure.
     */
    @Mutation(() => Boolean)
    async RelayRealtimeUsage(
        @Arg('agentSessionId', () => String) agentSessionId: string,
        @Arg('inputTokens', () => Int) inputTokens: number,
        @Arg('outputTokens', () => Int) outputTokens: number,
        @Ctx() { userPayload, providers }: AppContext,
        @Arg('usageDetailsJson', () => String, { nullable: true }) usageDetailsJson?: string,
    ): Promise<boolean> {
        const { contextUser, provider } = this.requireUserAndProvider(userPayload, providers);
        const session = await LoadOwnedRealtimeSession(agentSessionId, contextUser, provider);
        await this.CheckAPIKeyScopeAuthorization('agent:execute', session.AgentID, userPayload);

        const inputDelta = this.clampTokenDelta(inputTokens);
        const outputDelta = this.clampTokenDelta(outputTokens);
        const details = this.readUsageDetails(usageDetailsJson);
        if (inputDelta === 0 && outputDelta === 0 && !details) {
            return true; // nothing to add — a no-op flush is a success, not a failure
        }

        // Runs as the scoped-anonymous elevated user (issue #3371) — the caller's role holds no prompt-run grants.
        const runUser = ResolveScopedAnonymousRunUser(contextUser);
        const promptRunID = await this.readPromptRunID(session, runUser, provider);
        if (!promptRunID) {
            return false; // no observability prompt run for this session — logged in the helper
        }
        // Delegate to the service so usage writes share the per-run serialization with transcript-message
        // appends — otherwise the frequent usage save clobbers freshly-appended Messages (and vice-versa).
        return this.clientSessionService.AccumulatePromptRunUsage(
            promptRunID, inputDelta, outputDelta, runUser, provider, details ?? undefined,
        );
    }

    /** Clamps a relayed token delta: negative / non-finite values become 0. */
    private clampTokenDelta(value: number): number {
        return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
    }

    /**
     * Reads the relayed per-modality usage, or `null` when there is none worth storing: absent,
     * malformed, longer than a relay ever needs (a client cannot make the server parse an
     * arbitrarily large string), or holding no amount above 0.
     */
    private readUsageDetails(usageDetailsJson: string | undefined): RealtimeUsageRecord | null {
        if (typeof usageDetailsJson !== 'string') {
            return null;
        }
        if (usageDetailsJson.length > MAX_USAGE_DETAILS_JSON_LENGTH) {
            LogError(`RelayRealtimeUsage: usage details of ${usageDetailsJson.length} characters exceed ${MAX_USAGE_DETAILS_JSON_LENGTH} — details dropped.`);
            return null;
        }
        const details = ParseRealtimeUsageRecord(usageDetailsJson);
        return HasRealtimeUsage(details) ? details : null;
    }

    /**
     * Sanitizes client-supplied waveform peaks before they're persisted: drops anything that isn't a
     * finite number, clamps each to `[0, 1]`, and caps the array length so a hostile client can't bloat
     * the sidecar. Returns `undefined` for a missing/empty array (no sidecar written).
     */
    private sanitizePeaks(peaks: number[] | undefined): number[] | undefined {
        if (!Array.isArray(peaks) || peaks.length === 0) {
            return undefined;
        }
        const MAX_PEAKS = 4096; // generous ceiling above the client's ~600-bucket target
        const cleaned = peaks
            .slice(0, MAX_PEAKS)
            .filter((v) => Number.isFinite(v))
            .map((v) => (v < 0 ? 0 : v > 1 ? 1 : v));
        return cleaned.length > 0 ? cleaned : undefined;
    }

    /**
     * Reads the co-agent `AIPromptRun` id from the session config WITHOUT the relay path's
     * throw-on-missing-target semantics, and keeps it only when it is the prompt run of the
     * session's co-agent run (the owner can edit the config). Usage relay is best-effort, so a
     * missing/malformed config, an absent id, or an id of another session just logs and returns `null`.
     *
     * @param runUser The user the prompt-run write runs as; the check runs as the same user.
     */
    private async readPromptRunID(
        session: MJAIAgentSessionEntity,
        runUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string | null> {
        const config = this.tryReadSessionConfig(session);
        if (!config) {
            LogError(`RelayRealtimeUsage: session ${session.ID} has no parseable config — usage delta dropped.`);
            return null;
        }
        if (!config.promptRunID) {
            this.logMissingPromptRunOnce(session.ID);
            return null;
        }
        const verified = await this.runIDVerifier.Verify(
            session.ID,
            { CoAgentRunID: config.coAgentRunID, PromptRunID: config.promptRunID },
            runUser,
            provider,
        );
        if (!verified.PromptRunID) {
            LogError(`RelayRealtimeUsage: session ${session.ID} names a promptRunID that is not its co-agent prompt run — ignored.`);
            return null;
        }
        return verified.PromptRunID;
    }

    /**
     * Logs, once per session, that the session has no co-agent prompt run, so its usage, cost, transcript and
     * tool turns are not recorded on one. The reason (no active co-agent prompt, or a failed run save) was
     * logged when the session was prepared.
     */
    private logMissingPromptRunOnce(sessionID: string): void {
        const logged = getRealtimeResolverSharedState().SessionsLoggedWithoutPromptRun;
        if (logged.has(sessionID)) {
            return;
        }
        logged.add(sessionID);
        if (logged.size > MAX_LOGGED_MISSING_PROMPT_RUN_SESSIONS) {
            const oldest = logged.values().next().value;
            if (oldest !== undefined) {
                logged.delete(oldest);
            }
        }
        LogError(
            `RealtimeClientSessionResolver: session ${sessionID} has no co-agent promptRunID, so its usage, cost, ` +
                'transcript and tool turns are not recorded on a prompt run (the reason was logged when the session ' +
                'was prepared). Logged once per session.',
        );
    }

    /**
     * Persist an interactive channel's state of record (e.g. the live whiteboard's serialized
     * scene) onto the session's `MJ: AI Agent Session Channels` row.
     *
     * Flow:
     * 1. Ownership gate — like the sibling mutations, the session's `UserID` must equal the
     *    caller's. Unlike Execute/Relay, a **Closed** session is accepted: the client's final
     *    on-end flush legitimately lands after `CloseAgentSession` has run.
     * 2. Resolve the channel definition (`MJ: AI Agent Channels`) by `channelName`. When no
     *    active definition row exists (the deployment hasn't synced the channel seed yet),
     *    return `false` gracefully and log — never throw for a missing definition.
     * 3. Offer the payload to the session's SERVER-SIDE channel plugin (the registry row's
     *    `ServerPluginClass`, held per-session by {@link RealtimeChannelServerHost}) for
     *    validation/normalization — strictly best-effort: no plugin, a plugin failure, or an
     *    oversized replacement all fall back to persisting the original payload.
     * 4. Upsert the session-channel row: create it (Status `Connected`) when missing, store
     *    the (possibly normalized) state in its `Config` field, and stamp `LastActiveAt`.
     *
     * @returns `true` when the state was persisted; `false` on any tolerated failure (missing
     *   channel definition, oversized state, save failure) — all logged.
     */
    @Mutation(() => Boolean)
    async SaveSessionChannelState(
        @Arg('agentSessionId', () => String) agentSessionId: string,
        @Arg('channelName', () => String) channelName: string,
        @Arg('stateJson', () => String) stateJson: string,
        @Ctx() { userPayload, providers }: AppContext,
    ): Promise<boolean> {
        const { contextUser, provider } = this.requireUserAndProvider(userPayload, providers);
        const session = await LoadOwnedRealtimeSession(agentSessionId, contextUser, provider);
        await this.CheckAPIKeyScopeAuthorization('agent:execute', session.AgentID, userPayload);

        if (!this.isChannelInSessionScope(session, channelName)) {
            LogError(`SaveSessionChannelState: channel '${channelName}' is not in session ${agentSessionId}'s resolved scope — state not saved.`);
            return false;
        }
        if (stateJson.length > MAX_CHANNEL_STATE_CHARS) {
            LogError(
                `SaveSessionChannelState: rejected oversized state for session ${agentSessionId} / channel '${channelName}' ` +
                    `(${stateJson.length} chars > ${MAX_CHANNEL_STATE_CHARS}).`,
            );
            return false;
        }

        const channelID = await this.resolveChannelID(channelName, contextUser, provider);
        if (!channelID) {
            return false; // missing/inactive channel definition — logged in resolveChannelID
        }

        const stateToPersist = await this.applyChannelServerPlugin(session.ID, channelName, stateJson);
        return this.upsertSessionChannelState(session.ID, channelID, stateToPersist, contextUser, provider);
    }

    /**
     * Live server-side verification for `Cards` channel entity links: checks `EntityByName`,
     * `CanRead`, session provenance, and live RLS `RunView` as the authenticated session owner
     * so hallucinated or unauthorized UUIDs never render as verified one-click links.
     */
    @Query(() => [RealtimeCardLinkVerificationOutput])
    async ValidateRealtimeCardLinks(
        @Arg('agentSessionId', () => String) agentSessionId: string,
        @Arg('links', () => [RealtimeCardLinkInput]) links: RealtimeCardLinkInput[],
        @Ctx() { userPayload, providers }: AppContext,
    ): Promise<RealtimeCardLinkVerificationOutput[]> {
        const { contextUser, provider } = this.requireUserAndProvider(userPayload, providers);
        const session = await LoadOwnedRealtimeSession(agentSessionId, contextUser, provider);
        await this.CheckAPIKeyScopeAuthorization('agent:execute', session.AgentID, userPayload);

        const outcomes = await ValidateRealtimeCardEntityLinks(links, session.ID, contextUser, provider);
        return outcomes.map((o) => ({
            EntityName: o.EntityName,
            RecordID: o.RecordID,
            Verified: o.Verified,
            ...(o.Reason ? { Reason: o.Reason } : {}),
        }));
    }

    /**
     * Routes a landed channel-state save through the session's server-side channel plugin (when
     * one resolved at session start) so it can validate/normalize the payload PRE-persistence.
     * Strictly best-effort: any host/plugin problem — including a replacement that exceeds the
     * channel-state size cap — falls back to the client's original payload, which already passed
     * the cap. A plugin can transform a save; it can never lose or block one.
     */
    private async applyChannelServerPlugin(agentSessionID: string, channelName: string, stateJson: string): Promise<string> {
        try {
            const processed = await RealtimeChannelServerHost.Instance.OnChannelStateSave(agentSessionID, channelName, stateJson);
            if (processed.length > MAX_CHANNEL_STATE_CHARS) {
                LogError(
                    `SaveSessionChannelState: server plugin for channel '${channelName}' returned an oversized replacement ` +
                        `(${processed.length} chars > ${MAX_CHANNEL_STATE_CHARS}) — persisting the original state.`,
                );
                return stateJson;
            }
            return processed;
        } catch (error) {
            LogError(
                `SaveSessionChannelState: channel server plugin hook failed for session ${agentSessionID} / ` +
                    `channel '${channelName}' — persisting the original state: ${(error as Error).message}`,
            );
            return stateJson;
        }
    }

    /**
     * Persist an interactive channel's current state (e.g. the live whiteboard's board JSON) as a
     * durable, user-owned **artifact** — distinct from {@link SaveSessionChannelState}, which only
     * stores the session-scoped state of record. The artifact survives the session and shows up in
     * the user's artifact library (and, when possible, in the conversation's history).
     *
     * Flow:
     * 1. Ownership gate — like the sibling mutations (`UserID === contextUser.ID`). A **Closed**
     *    session is accepted: "save my board" legitimately arrives as/after the call ends.
     * 2. Size cap — `contentJson` beyond {@link MAX_CHANNEL_STATE_CHARS} is a structured failure.
     * 3. Resolve the {@link WHITEBOARD_ARTIFACT_TYPE_NAME} artifact type by name; when the seed is
     *    absent/disabled in this deployment, return a structured failure (never throw).
     * 4. Create the `MJ: Artifacts` header (user-owned, Visibility `Always`) + its
     *    `MJ: Artifact Versions` v1 row carrying `contentJson`.
     * 5. Best-effort extras that never fail the save:
     *    - when the session has a conversation AND a `Conversation Detail` stamped with this
     *      session id exists (the transcript relay stamps `AgentSessionID`), link the version into
     *      history via a `MJ: Conversation Detail Artifacts` junction row (Direction `Output`);
     *    - stamp `LastActiveAt` on the session-channel row when one exists.
     *
     * @returns A structured {@link SaveSessionChannelArtifactResult} — graceful failures (missing
     *   type seed, oversized content, save failure) come back as `Success: false`, while
     *   authn/ownership violations throw like the sibling mutations.
     */
    @Mutation(() => SaveSessionChannelArtifactResult)
    async SaveSessionChannelArtifact(
        @Arg('agentSessionId', () => String) agentSessionId: string,
        @Arg('channelName', () => String) channelName: string,
        @Arg('name', () => String) name: string,
        @Arg('contentJson', () => String) contentJson: string,
        @Ctx() { userPayload, providers }: AppContext,
        @Arg('artifactTypeName', () => String, { nullable: true }) artifactTypeName?: string,
    ): Promise<SaveSessionChannelArtifactResult> {
        const { contextUser, provider } = this.requireUserAndProvider(userPayload, providers);
        const session = await LoadOwnedRealtimeSession(agentSessionId, contextUser, provider);
        await this.CheckAPIKeyScopeAuthorization('agent:execute', session.AgentID, userPayload);
        await this.CheckAPIKeyScopeAuthorization('artifact:create', '*', userPayload);

        if (!this.isChannelInSessionScope(session, channelName)) {
            const message = `SaveSessionChannelArtifact: channel '${channelName}' is not in session ${agentSessionId}'s resolved scope — nothing saved.`;
            LogError(message);
            return { Success: false, ErrorMessage: message, ConversationDetailLinked: false };
        }
        if (contentJson.length > MAX_CHANNEL_STATE_CHARS) {
            const message =
                `SaveSessionChannelArtifact: rejected oversized content for session ${agentSessionId} / channel '${channelName}' ` +
                `(${contentJson.length} chars > ${MAX_CHANNEL_STATE_CHARS}).`;
            LogError(message);
            return { Success: false, ErrorMessage: message, ConversationDetailLinked: false };
        }

        const resolvedTypeName = artifactTypeName?.trim() || WHITEBOARD_ARTIFACT_TYPE_NAME;
        const typeID = await this.resolveArtifactTypeID(resolvedTypeName, contextUser, provider);
        if (!typeID) {
            return {
                Success: false,
                ErrorMessage:
                    `The '${resolvedTypeName}' artifact type is not configured in this deployment — ` +
                    'sync the artifact-type seed metadata to enable saving channel artifacts.',
                ConversationDetailLinked: false,
            };
        }

        return this.createChannelArtifact(session, channelName, name, contentJson, typeID, contextUser, provider);
    }

    // ----- internals -------------------------------------------------------------------------

    /** Resolve the request user + read-write provider, throwing a clear error if unauthenticated. */
    private requireUserAndProvider(
        userPayload: AppContext['userPayload'],
        providers: AppContext['providers'],
    ): { contextUser: UserInfo; provider: DatabaseProviderBase } {
        const contextUser = this.GetUserFromPayload(userPayload);
        if (!contextUser) {
            throw new Error('Not authenticated: no user context for realtime session operation');
        }
        return { contextUser, provider: GetReadWriteProvider(providers) };
    }

    /**
     * Authorization gate for the **target** agent: the caller must be able to run it. Denial throws.
     * {@link RealtimeClientSessionResolver.StartRealtimeClientSession} runs it before any session is
     * created, and {@link RealtimeClientSessionResolver.ExecuteRealtimeSessionTool} runs it on every
     * relayed call, because the owner can edit the target in the session config.
     */
    private async assertCanRunTarget(
        targetAgentId: string,
        contextUser: UserInfo,
        _provider: IMetadataProvider,
    ): Promise<void> {
        const canRun = await AIAgentPermissionHelper.HasPermission(targetAgentId, contextUser, 'run');
        if (!canRun) {
            throw new Error(
                `Not authorized: you are not permitted to run the target agent ${targetAgentId}`,
            );
        }
    }

    /**
     * Resolves the AUTHORITATIVE target agent id under the co-agent's PAIRING CONSTRAINTS
     * (`MJ: AI Agent Co Agents`, ordered by `Sequence`):
     *
     * - **Zero pairing rows (universal co-agent)** — today's behavior untouched: the runtime
     *   `targetAgentId` is required (clear error when absent) and used as-is. Pairings are NEVER
     *   mandated; zero-config deployments keep working with zero metadata.
     * - **Rows + runtime target** — the supplied target must be IN the paired list; a target
     *   outside the list is a clear structured error (the UX builds its picker from the same rows).
     * - **Rows + no runtime target** — the `IsDefault` row stands in; when no default row exists,
     *   a clear error asks for an explicit target.
     *
     * Pairing rows are a TARGETING constraint layered on top of — never a replacement for — the
     * `CanRun` security gate, which the caller applies to the resolved target id immediately
     * after. A failed/erroring pairing query therefore degrades to the universal behavior
     * (logged), it never breaks session starts.
     *
     * @param coAgentID The resolved co-agent id.
     * @param requestedTargetId The runtime `targetAgentId` argument, when supplied.
     * @returns The effective target agent id (canonical casing from the pairing row when matched).
     */
    private async resolveConstrainedTargetAgentID(
        coAgentID: string,
        requestedTargetId: string | undefined,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string> {
        const rows = await this.loadPairingRows(coAgentID, contextUser, provider);

        if (rows.length === 0) {
            if (!requestedTargetId) {
                throw new Error(
                    'targetAgentId is required: this co-agent has no paired targets ' +
                        '(it is universal), so there is no default target to fall back to.',
                );
            }
            return requestedTargetId;
        }

        if (requestedTargetId) {
            const match = rows.find((r) => UUIDsEqual(r.TargetAgentID, requestedTargetId));
            if (!match) {
                throw new Error(
                    `Invalid targetAgentId '${requestedTargetId}': this co-agent is paired to a specific ` +
                        'target list and the requested agent is not in it. Pick one of the paired targets ' +
                        'or use a co-agent without pairings.',
                );
            }
            return match.TargetAgentID;
        }

        const defaultRow = rows.find((r) => r.IsDefault);
        if (!defaultRow) {
            throw new Error(
                'targetAgentId is required: this co-agent is paired to a target list but no pairing is ' +
                    'marked IsDefault, so there is no default target to fall back to.',
            );
        }
        return defaultRow.TargetAgentID;
    }

    /**
     * Loads the co-agent's pairing rows from {@link AIEngineBase}'s cached
     * `MJ: AI Agent Co Agents` metadata (provider-scoped engine instance, lazy `Config`),
     * ordered by `Sequence`. Only **Active** rows of relationship **Type `'CoAgent'`** with a
     * SPECIFIC agent target participate — type-level rows (`TargetAgentTypeID`) express the
     * type-default in the resolution chain, not a target restriction, and reserved relationship
     * types are ignored until their features ship. Tolerant — a failed cache load logs and
     * returns `[]` (degrading to the universal behavior; pairing is a targeting constraint,
     * `CanRun` remains the security gate), never throws.
     */
    private async loadPairingRows(
        coAgentID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<Array<{ TargetAgentID: string; IsDefault: boolean; Sequence: number }>> {
        try {
            const engine = await this.configuredAIEngineBase(contextUser, provider);
            return (engine.AgentCoAgents ?? [])
                .filter((r) =>
                    r.Type === 'CoAgent' &&
                    r.Status === 'Active' &&
                    r.TargetAgentID != null &&
                    UUIDsEqual(r.CoAgentID, coAgentID))
                .sort((a, b) => (a.Sequence ?? 0) - (b.Sequence ?? 0))
                .map((r) => ({ TargetAgentID: r.TargetAgentID!, IsDefault: r.IsDefault, Sequence: r.Sequence }));
        } catch (error) {
            LogError(
                `StartRealtimeClientSession: ${CO_AGENT_ENTITY} cache read failed for co-agent ${coAgentID} ` +
                    `(${(error as Error).message}) — treating the co-agent as universal.`,
            );
            return [];
        }
    }

    /**
     * The provider-scoped {@link AIEngineBase} instance for this request's connection, lazily
     * configured (`Config(false, ...)` is a no-op when the cache is already loaded). Pairing rows
     * and channel definitions are small metadata tables the engine caches — reading them here
     * replaces per-call RunViews.
     */
    private async configuredAIEngineBase(contextUser: UserInfo, provider: IMetadataProvider): Promise<AIEngineBase> {
        const engine = AIEngineBase.GetProviderInstance<AIEngineBase>(provider, AIEngineBase) as AIEngineBase;
        await engine.Config(false, contextUser, provider);
        return engine;
    }

    /**
     * The RUNTIME-OVERRIDE AUTHORIZATION GATE: `configOverridesJson` and a DEVIATING explicit
     * `preferredModelId` both require the `Realtime: Advanced Session Controls` authorization
     * (evaluated hierarchy-aware over the caller's roles); a deviating model is additionally
     * subject to the effective `realtime.allowUserModelOverride` policy (which blocks even
     * authorized callers when `false`). Denial THROWS a structured reason — never a silent
     * ignore. Plain starts (no overrides, no explicit model) pass through untouched; an explicit
     * model EQUAL to the co-agent's metadata-configured preference is not a deviation.
     *
     * Judgment calls baked in (per the approved product rules): co-agent selection (`coAgentId`)
     * and target selection within a pairing list / for a universal co-agent are NORMAL user flow
     * — they stay behind the existing `CanRun` gate only and are not touched here.
     *
     * Also the one place that reports what an ACCEPTED override payload still loses to
     * normalization (see {@link FindIgnoredRealtimeConfigKeys}) — a gated field implies the payload
     * matters, so an ignored key is worth a log line rather than silence.
     */
    private async assertRuntimeOverridesAuthorized(
        coAgentID: string,
        configOverridesJson: string | undefined,
        preferredModelId: string | undefined,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        if (!configOverridesJson && !preferredModelId) {
            return;
        }
        if (configOverridesJson && !ParseRealtimeTypeConfiguration(configOverridesJson)) {
            throw new Error('Invalid configOverridesJson: expected a JSON object.');
        }

        const baseline = await this.resolveBaselineEffectiveConfig(coAgentID, contextUser, provider);
        const decision = EvaluateRuntimeOverrideAuthorization({
            HasConfigOverrides: !!configOverridesJson,
            RequestedModelID: preferredModelId ?? null,
            MetadataPreferredModelID: await this.resolveMetadataPreferredModelID(baseline, contextUser, provider),
            AllowUserModelOverride: baseline.realtime?.allowUserModelOverride,
            CallerHasAdvancedControls: this.userHasAdvancedSessionControls(contextUser, provider),
        });
        if (!decision.Allowed) {
            throw new Error(`Not authorized: ${decision.DenialReason}`);
        }

        // The overrides are ACCEPTED — so say what the cascade will nevertheless throw away. The
        // effective-config layer keeps only known, correctly-typed keys under `realtime`; every
        // other key vanishes, and neither side of the wire can observe that (MJ #3854: a downstream
        // app shipped a whole ignored section for months). Rejecting unknown keys was considered
        // and deliberately NOT chosen: MJ is a framework with unknown callers, and turning a
        // previously-accepted payload into a hard error in a patch release would break them — so a
        // named, greppable warning is what ships.
        const ignored = FindIgnoredRealtimeConfigKeys(configOverridesJson);
        if (ignored.length > 0) {
            LogStatus(
                `StartRealtimeClientSession: configOverridesJson keys IGNORED by the realtime effective-config layer ` +
                    `(co-agent ${coAgentID}, user ${contextUser.Email ?? contextUser.ID}): ` +
                    ignored.map((k) => `${k.path} [${k.reason}]`).join(', ') +
                    '. Only known, correctly-typed keys under the top-level "realtime" section are applied.',
            );
        }
    }

    /**
     * The co-agent's BASELINE effective configuration — type `DefaultConfiguration` ← agent
     * `TypeConfiguration`, WITHOUT the runtime layer (this feeds the gate that decides whether
     * the runtime layer is even allowed). Tolerant of an unloaded metadata cache.
     */
    private async resolveBaselineEffectiveConfig(
        coAgentID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<RealtimeCoAgentConfig> {
        try {
            const engine = await this.configuredAIEngineBase(contextUser, provider);
            const agent = (engine.Agents ?? []).find((a) => UUIDsEqual(a.ID, coAgentID));
            let typeDefault: string | null = null;
            if (agent?.TypeID) {
                const type = (engine.AgentTypes ?? []).find((t) => UUIDsEqual(t.ID, agent.TypeID!));
                typeDefault = type?.DefaultConfiguration ?? null;
            }
            return ResolveEffectiveRealtimeConfig(typeDefault, agent?.TypeConfiguration ?? null, null);
        } catch {
            return {};
        }
    }

    /**
     * Resolves the baseline config's `realtime.modelPreference` (Name or ID) to an
     * `MJ: AI Models.ID`, so a `preferredModelId` equal to it is recognized as a NON-deviation.
     * When the preference matches no cached model (or the cache is unavailable), the RAW
     * preference string is returned — an ID-style preference then still compares equal to the
     * matching `preferredModelId` (case-insensitive), while a name-style preference simply won't
     * match an id (and the gate treats the request as a deviation — the fail-safe direction).
     * `null` only when no preference is configured at all.
     */
    private async resolveMetadataPreferredModelID(
        baseline: RealtimeCoAgentConfig,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string | null> {
        const preference = baseline.realtime?.modelPreference;
        if (!preference) {
            return null;
        }
        try {
            const engine = await this.configuredAIEngineBase(contextUser, provider);
            const models = engine.Models ?? [];
            const wanted = preference.trim().toLowerCase();
            const matched =
                models.find((m) => UUIDsEqual(m.ID, preference)) ??
                models.find((m) => m.Name?.trim().toLowerCase() === wanted);
            return matched?.ID ?? preference;
        } catch {
            return preference;
        }
    }

    /**
     * Hierarchy-aware check for the `Realtime: Advanced Session Controls` authorization against
     * the request provider's cached Authorizations + the caller's roles. FAIL-CLOSED: an absent
     * authorization row (un-synced seed) or an evaluation error denies — runtime overrides are a
     * privileged path, and unauthorized callers still get a fully working session without them.
     */
    private userHasAdvancedSessionControls(contextUser: UserInfo, provider: IMetadataProvider): boolean {
        try {
            const auths = provider.Authorizations ?? [];
            const wanted = REALTIME_ADVANCED_SESSION_CONTROLS_AUTHORIZATION.trim().toLowerCase();
            const auth = auths.find((a) => a.Name?.trim().toLowerCase() === wanted);
            if (!auth) {
                LogError(
                    `StartRealtimeClientSession: the '${REALTIME_ADVANCED_SESSION_CONTROLS_AUTHORIZATION}' ` +
                        'authorization is not present in metadata — runtime overrides are denied (fail closed). ' +
                        'Sync the authorization seed metadata to enable them.',
                );
                return false;
            }
            return new AuthorizationEvaluator().UserCanExecuteWithAncestors(auth, contextUser, auths);
        } catch (error) {
            LogError(
                `StartRealtimeClientSession: authorization evaluation failed (${(error as Error).message}) — ` +
                    'runtime overrides are denied (fail closed).',
            );
            return false;
        }
    }

    /**
     * Mints the client session config for a just-created session. On failure, closes the session so
     * no half-open record leaks, then throws the service's error message.
     *
     * @param preferredModelId Optional explicit realtime model choice — threaded to the service,
     *   which FAILS (no silent fallback) when the chosen model cannot be satisfied.
     * @param priorTranscript Optional capped, role-tagged transcript of the PRIOR session chain
     *   (from {@link loadPriorTranscript}) — the service frames it into the system prompt so a
     *   resumed session remembers the previous leg(s).
     * @param conversationMessages Optional capped history of the TEXT conversation this session is
     *   starting from (from {@link loadConversationHistory}) — framed as "Conversation so far".
     * @param showsAgentVideo `false` when the app shows no agent video: the session asks for no avatar (`host`).
     */
    private async prepareClientSessionOrClose(
        session: MJAIAgentSessionEntity,
        coAgentID: string,
        targetAgentId: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        preferredModelId?: string,
        clientTools?: RealtimeToolDefinition[],
        priorTranscript?: string,
        configOverridesJson?: string,
        maxSessionSeconds?: number,
        applicationId?: string,
        appContext?: AppContextSnapshot,
        conversationMessages?: ChatMessage[],
        channelCandidates?: RealtimeChannelCandidate[],
        showsAgentVideo?: boolean,
        conversationArtifacts?: ConversationArtifactSummary[],
        hostNarrowing?: RealtimeHostNarrowing,
    ): Promise<StartRealtimeClientSessionResult> {
        const prep = await this.clientSessionService.PrepareClientSession(
            {
                CoAgentID: coAgentID,
                TargetAgentID: targetAgentId,
                AgentSessionID: session.ID,
                ConversationID: session.ConversationID ?? undefined,
                // Server-authoritative voice duration cap (widget guests) — bounds the driver session
                // where supported; the janitor enforces the session deadline regardless.
                MaxSessionSeconds: maxSessionSeconds,
                // The TEXT conversation this call was started from, so the co-agent opens knowing
                // what the user already typed rather than asking them to say it again. Hydrated by
                // `loadConversationHistoryAndArtifacts`; empty when there is no conversation or the read failed.
                ConversationMessages: conversationMessages ?? [],
                ConversationArtifacts: conversationArtifacts ?? [],
                UserID: contextUser.ID,
                PreferredModelID: preferredModelId,
                // Client-declared, CLIENT-EXECUTED UI tools (see the mutation's SECURITY NOTE) —
                // merged after invoke-target-agent into the declared tool set.
                ExtraTools: clientTools,
                // Resume continuity: the prior leg(s)' transcript, framed into the system prompt.
                PriorTranscript: priorTranscript,
                // Pre-authorized runtime override layer (assertRuntimeOverridesAuthorized gated it).
                ConfigOverridesJson: configOverridesJson,
                // App awareness (Move 1/3/4): the app sources the app cascade layer + RelevantAgents
                // (allowed-agent union); the snapshot is injected into the system prompt at mint.
                ApplicationID: applicationId,
                AppContext: appContext,
                // Scope-limited callers get no direct actions (see the authorization model above), so
                // the model is not given tools that the relay refuses.
                ExcludeDirectActions: IsScopeLimitedPrincipal(contextUser),
                // The channels the browser could mount: scoped here (registry + cascade) and handed back
                // as the resolved policy; the declared tools are narrowed to match.
                ChannelCandidates: channelCandidates,
                // An app with no channel that shows the agent's video: no avatar is asked for (reason `host`).
                ShowsAgentVideo: showsAgentVideo ?? undefined,
                // Monotonic host narrowing (channels, outputMode, toolPolicy) enforced server-side & persisted.
                ...(hostNarrowing ? { HostNarrowing: hostNarrowing } : {}),
            },
            // SCOPED-ANONYMOUS ELEVATION (issue #3371): the prepare creates the co-agent
            // observability AIAgentRun/AIPromptRun/run-step, which a scoped anonymous caller's role
            // deliberately cannot write. `UserID` above stays the CALLER's id, so run attribution
            // and memory scope remain the visitor's. Authorization (CanRun, runtime overrides)
            // already ran on the caller in StartRealtimeClientSession.
            ResolveScopedAnonymousRunUser(contextUser),
            provider,
        );

        if (!prep.Success || !prep.ClientConfig) {
            // Prep failure is an ERROR close, not an explicit user hang-up — stamp it as such.
            await this.sessionManager.CloseSession(session.ID, contextUser, provider, 'Error');
            throw new Error(prep.ErrorMessage ?? 'Failed to prepare the client realtime session.');
        }

        await this.persistObservabilityRunIDs(
            session, targetAgentId, prep.CoAgentRunID, prep.PromptRunID, prep.CoAgentRunStepID,
            applicationId, prep.EffectiveConfig?.realtime?.allowedAgents,
            prep.EffectiveConfig?.realtime?.directActions,
            prep.ClientPolicy?.Channels.map((c) => c.Key),
            appContext,
            prep.MintSnapshot,
            prep.OutputMode,
            prep.ToolPolicy,
            prep.HostNarrowing,
        );
        this.pruneExcludedServerChannels(session.ID, prep.ClientPolicy);

        const cfg = prep.ClientConfig;
        return {
            AgentSessionId: session.ID,
            ConversationId: session.ConversationID ?? '',
            Provider: cfg.Provider,
            Model: cfg.Model,
            EphemeralToken: cfg.EphemeralToken,
            ExpiresAt: cfg.ExpiresAt,
            Transport: cfg.Transport,
            RelayUrl: cfg.RelayUrl,
            SessionConfigJson: JSON.stringify(cfg.SessionConfig),
            ModelName: prep.ModelName,
            DriverClass: prep.DriverClass,
            NarrationInstructionsTemplate: prep.NarrationInstructionsTemplate,
            DesktopControlNoteTemplate: prep.DesktopControlNoteTemplate,
            NarrationPaceMs: prep.NarrationPaceMs,
            EffectiveConfigJson: prep.EffectiveConfig ? JSON.stringify(prep.EffectiveConfig) : undefined,
            ClientPolicyJson: prep.ClientPolicy ? JSON.stringify(prep.ClientPolicy) : undefined,
            AvatarStatusJson: prep.AvatarStatus ? JSON.stringify(prep.AvatarStatus) : undefined,
            ConnectionMaxSeconds: cfg.ConnectionMaxSeconds,
            SessionMaxSeconds: cfg.SessionMaxSeconds,
            ReconnectBufferSeconds: cfg.ReconnectBufferSeconds,
            TrustNativeResumption: cfg.TrustNativeResumption,
            OutputMode: prep.OutputMode,
            ToolPolicy: prep.ToolPolicy,
        };
    }

    /**
     * Drops the server-side channel plugins of channels the resolved scope left out. Server plugins
     * start when the session row is created — before the scope is known — so an excluded channel's
     * server half would otherwise keep running. A no-op when the caller reported no candidates.
     */
    private pruneExcludedServerChannels(agentSessionID: string, policy: RealtimeSessionClientPolicy | undefined): void {
        const excluded = (policy?.ExcludedChannels ?? []).map((e) => e.Key);
        if (excluded.length === 0) {
            return;
        }
        const dropped = RealtimeChannelServerHost.Instance.PruneSessionChannels(agentSessionID, excluded);
        if (dropped.length > 0) {
            LogStatus(`StartRealtimeClientSession: dropped the server plugins of out-of-scope channel(s) [${dropped.join(', ')}] for session ${agentSessionID}.`);
        }
    }

    /**
     * Writes the co-agent observability run ids into the session's `Config_` alongside the
     * `targetAgentID`, then saves the session. These ids are read back on close to
     * finalize the runs (and on relay to nest delegated runs). The app awareness (application id,
     * allowed agents, direct actions, app-context snapshot) is written with them; relays read the
     * allowed agents and the app context, never the direct actions.
     * Best-effort: a save failure is logged, not thrown — the voice session still proceeds, it just
     * won't carry the run ids.
     */
    private async persistObservabilityRunIDs(
        session: MJAIAgentSessionEntity,
        targetAgentID: string,
        coAgentRunID?: string,
        promptRunID?: string,
        coAgentRunStepID?: string,
        applicationID?: string,
        allowedAgents?: RealtimeAllowedAgent[],
        directActions?: RealtimeDirectActionsConfig,
        channels?: string[],
        appContext?: AppContextSnapshot,
        realtimeMintSnapshot?: PersistedRealtimeMintSnapshot,
        outputMode?: RealtimeOutputMode,
        toolPolicy?: RealtimeToolPolicy,
        hostNarrowing?: RealtimeHostNarrowing,
    ): Promise<void> {
        // Start from the RAW stored config so every key set at session start survives — the
        // server-authoritative voice deadline (`maxSessionDeadlineIso`) and the per-session media-kit
        // override among them — rather than rebuilding from a whitelist that silently drops the rest.
        const config = {
            ...ParseConfigObject(session.Config_),
            targetAgentID,
            coAgentRunID,
            promptRunID,
            coAgentRunStepID,
            applicationID,
            appContext: this.appContextToStore(appContext, session.ID),
            allowedAgents: allowedAgents && allowedAgents.length > 0 ? allowedAgents : undefined,
            directActions,
            channels,
            ...(realtimeMintSnapshot ? { realtimeMintSnapshot } : {}),
            ...(outputMode ? { outputMode } : {}),
            ...(toolPolicy ? { toolPolicy } : {}),
            ...(hostNarrowing ? { hostNarrowing } : {}),
        };
        session.Config_ = JSON.stringify(config);
        // Every value written here is server-decided (run ids, the resolved target, the in-scope channel
        // set), and `channels` is a server-authoritative key the owner may not write — so this save runs in
        // the trusted scope. Protected keys already in the stored config are carried forward unchanged.
        const saved = await RunWithTrustedSessionConfigWrites(() => session.Save());
        if (!saved) {
            LogError(
                `RealtimeClientSessionResolver.persistObservabilityRunIDs save failed for session ${session.ID}: ${this.describeSaveFailure(session)}`,
            );
        }
    }

    /**
     * Returns the app-context snapshot to store on the session config. A snapshot whose JSON is longer
     * than {@link MAX_CLIENT_TOOLS_JSON_CHARS} is not stored: a warning is logged and `undefined` is
     * returned, so the session still starts and its delegated runs get no app context.
     *
     * @param appContext The snapshot the browser sent at session start, or undefined.
     * @param sessionID The session the snapshot belongs to (for the warning).
     * @returns The snapshot to store, or `undefined`.
     */
    private appContextToStore(appContext: AppContextSnapshot | undefined, sessionID: string): AppContextSnapshot | undefined {
        if (!appContext) {
            return undefined;
        }
        const chars = JSON.stringify(appContext).length;
        if (chars > MAX_CLIENT_TOOLS_JSON_CHARS) {
            LogErrorEx({
                message:
                    `RealtimeClientSessionResolver: app context for session ${sessionID} not stored — ${chars} chars ` +
                    `exceeds the ${MAX_CLIENT_TOOLS_JSON_CHARS} cap; delegated runs get no app context.`,
                severity: 'warning',
            });
            return undefined;
        }
        return appContext;
    }

    /**
     * Loads a session, enforcing inbound ownership (`UserID === contextUser.ID`) and that it is not
     * `Closed`. Throws on any violation. Returns the loaded session for the caller to read from.
     */
    private async loadOwnedActiveSession(
        agentSessionId: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJAIAgentSessionEntity> {
        const session = await LoadOwnedRealtimeSession(agentSessionId, contextUser, provider);
        if (session.Status === 'Closed') {
            throw new Error(`Realtime session ${agentSessionId} is closed`);
        }
        return session;
    }

    /**
     * Resolves an ACTIVE channel definition (`MJ: AI Agent Channels`) by name from
     * {@link AIEngineBase}'s cached `AgentChannels` (provider-scoped engine instance, lazy
     * `Config` — no per-call RunView; name matching is trim + case-insensitive, parity with the
     * previous SQL-collation lookup). Returns its id, or `null` (logged) when no active
     * definition exists — the channel seed is deployed separately, so its absence is tolerated,
     * never thrown.
     */
    private async resolveChannelID(
        channelName: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string | null> {
        const wanted = channelName.trim().toLowerCase();
        let row: { ID: string; IsActive: boolean } | undefined;
        try {
            const engine = await this.configuredAIEngineBase(contextUser, provider);
            row = (engine.AgentChannels ?? []).find((c) => c.Name?.trim().toLowerCase() === wanted);
        } catch (error) {
            LogError(
                `RealtimeClientSessionResolver: ${CHANNEL_ENTITY} cache read failed while resolving channel ` +
                    `'${channelName}' (${(error as Error).message}) — channel operation skipped.`,
            );
            return null;
        }
        if (!row || !row.IsActive) {
            LogError(
                `RealtimeClientSessionResolver: no active '${channelName}' channel definition found in ${CHANNEL_ENTITY} — ` +
                    'channel operation skipped (sync the channel seed metadata to enable it).',
            );
            return null;
        }
        return row.ID;
    }

    /**
     * Upserts the session-channel row for `(agentSessionID, channelID)`: creates it with Status
     * `Connected` when missing, stores `stateJson` in `Config`, and stamps `LastActiveAt`.
     * Returns the boolean save result (logged on failure).
     */
    private async upsertSessionChannelState(
        agentSessionID: string,
        channelID: string,
        stateJson: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        const rv = RunView.FromMetadataProvider(provider);
        const existing = await rv.RunView<MJAIAgentSessionChannelEntity>(
            {
                EntityName: SESSION_CHANNEL_ENTITY,
                ExtraFilter: `AgentSessionID='${EscapeSQLString(agentSessionID)}' AND ChannelID='${EscapeSQLString(channelID)}'`,
                ResultType: 'entity_object',
                MaxRows: 1,
                SkipTotalRowCount: true,
            },
            contextUser,
        );

        let row = existing.Success ? existing.Results?.[0] : undefined;
        if (!row) {
            row = await provider.GetEntityObject<MJAIAgentSessionChannelEntity>(SESSION_CHANNEL_ENTITY, contextUser);
            row.NewRecord();
            row.AgentSessionID = agentSessionID;
            row.ChannelID = channelID;
            row.Status = 'Connected';
        }
        row.Config_ = stateJson;
        row.LastActiveAt = new Date();

        const saved = await row.Save();
        if (!saved) {
            LogError(
                `SaveSessionChannelState: save failed for session ${agentSessionID} / channel ${channelID}: ` +
                    `${this.describeSaveFailure(row)}`,
            );
        }
        return saved;
    }

    /**
     * Loads the PRIOR session's persisted channel states and serializes them as a JSON object
     * string keyed by channel NAME (the session-channel view denormalizes the channel name as the
     * `Channel` virtual field). Strictly best-effort — every failure path logs and returns `null`,
     * a session start NEVER fails because of restore:
     *  - no `lastSessionId` → `null` (silently — restore simply wasn't requested);
     *  - prior session missing OR owned by a different user → `null` (logged — never leak another
     *    user's channel state);
     *  - rows with an empty `Config` are skipped;
     *  - an individual state larger than {@link MAX_CHANNEL_STATE_CHARS} is dropped (logged), and
     *    states that would push the accumulated payload past that same cap are dropped too (logged)
     *    — the surviving states still restore;
     *  - no surviving states → `null`.
     */
    private async loadPriorChannelStatesJson(
        lastSessionId: string | undefined,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string | null> {
        if (!lastSessionId) {
            return null;
        }
        try {
            const legIDs = await this.collectOwnedPriorLegIDs(lastSessionId, contextUser, provider);
            if (legIDs.length === 0) {
                return null;
            }

            const rv = RunView.FromMetadataProvider(provider);
            const filter =
                legIDs.length === 1
                    ? `AgentSessionID='${EscapeSQLString(legIDs[0])}'`
                    : `AgentSessionID IN (${legIDs.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`;
            const result = await rv.RunView<{ AgentSessionID?: string; Channel: string; Config: string | null }>(
                {
                    EntityName: SESSION_CHANNEL_ENTITY,
                    ExtraFilter: filter,
                    Fields: ['AgentSessionID', 'Channel', 'Config'],
                    ResultType: 'simple',
                },
                contextUser,
            );
            if (!result.Success) {
                LogError(`StartRealtimeClientSession: channel-state restore query failed for prior session ${lastSessionId}: ${result.ErrorMessage}`);
                return null;
            }

            // Sort rows newest-leg-first using legIDs order (legIDs[0] is lastSessionId). Rows
            // lacking AgentSessionID (e.g. minimal single-leg mocks) default to rank 0 (newest).
            const legRank = new Map(legIDs.map((id, index) => [id.trim().toLowerCase(), index]));
            const sortedRows = [...(result.Results ?? [])].sort((a, b) => {
                const rankA = a.AgentSessionID ? (legRank.get(a.AgentSessionID.trim().toLowerCase()) ?? legIDs.length) : 0;
                const rankB = b.AgentSessionID ? (legRank.get(b.AgentSessionID.trim().toLowerCase()) ?? legIDs.length) : 0;
                return rankA - rankB;
            });

            const states = this.collectChannelStates(sortedRows, lastSessionId);
            const hasWorkspaceState = Object.keys(states).some((k) => k.trim().toLowerCase() === 'artifactworkspace');
            if (!hasWorkspaceState) {
                const fallbackWorkspace = await this.loadPriorArtifactWorkspaceFallback(legIDs, contextUser, provider);
                if (fallbackWorkspace) {
                    const currentTotal = Object.values(states).reduce((sum, v) => sum + v.length, 0);
                    if (currentTotal + fallbackWorkspace.length <= MAX_CHANNEL_STATE_CHARS) {
                        states['ArtifactWorkspace'] = fallbackWorkspace;
                    }
                }
            }
            return Object.keys(states).length > 0 ? JSON.stringify(states) : null;
        } catch (error) {
            LogError(`StartRealtimeClientSession: channel-state restore failed for prior session ${lastSessionId}: ${(error as Error).message}`);
            return null;
        }
    }

    /**
     * Backstop for sessions that created/edited collaborative artifacts via delegated runs
     * (linked in `MJ: Conversation Detail Artifacts`) without a saved `ArtifactWorkspace`
     * channel-state row — synthesizes `ArtifactWorkspace` restore JSON so resuming opens those
     * workspace tabs immediately alongside the rest of the session's restored channels.
     */
    private async loadPriorArtifactWorkspaceFallback(
        legIDs: string[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string | null> {
        if (legIDs.length === 0) {
            return null;
        }
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const idList = legIDs.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const detailRes = await rv.RunView<{ ID: string }>(
                {
                    EntityName: CONVERSATION_DETAIL_ENTITY,
                    ExtraFilter: `AgentSessionID IN (${idList})`,
                    Fields: ['ID'],
                    OrderBy: '__mj_CreatedAt ASC',
                    MaxRows: 200,
                    ResultType: 'simple',
                },
                contextUser,
            );
            const detailIDs = (detailRes.Success ? (detailRes.Results ?? []) : [])
                .map((r) => r.ID)
                .filter((id) => typeof id === 'string' && id.length > 0);
            if (detailIDs.length === 0) {
                return null;
            }
            const artifacts = await this.loadConversationArtifacts(rv, detailIDs, contextUser, provider);
            const collaborative = artifacts.filter(
                (a) => (a.Type ?? '').trim().toLowerCase() !== 'component',
            );
            if (collaborative.length === 0) {
                return null;
            }
            const instances = collaborative.map((a) => ({
                ArtifactID: a.ArtifactID,
                ...(a.LatestVersionID ? { ArtifactVersionID: a.LatestVersionID } : {}),
                ...(typeof a.LatestVersionNumber === 'number' ? { VersionNumber: a.LatestVersionNumber } : {}),
                Name: a.Name,
                ...(a.Type ? { ArtifactTypeName: a.Type } : {}),
            }));
            return JSON.stringify({
                activeArtifactId: instances[instances.length - 1].ArtifactID,
                instances,
            });
        } catch {
            return null;
        }
    }

    /**
     * Loads the PRIOR session chain's transcript for model-context hydration: when a new session
     * carries `lastSessionId`, the chain's persisted, session-stamped `Conversation Details` are
     * folded into capped, role-tagged lines (`User: …` / `Assistant: …`) the prepare service
     * frames into the system prompt — so the model REMEMBERS the previous live leg(s).
     *
     * Chain walk + caps:
     *  - follows `LastSessionID` BACKWARDS from `lastSessionId`, at most
     *    {@link MAX_PRIOR_TRANSCRIPT_LEGS} legs, with a visited-set cycle guard (A→B→A stops);
     *  - EVERY leg is ownership-checked like the channel-state restore — the FIRST leg failing
     *    the check aborts hydration entirely (first leg) or ends the walk (deeper legs), so
     *    another user's transcript can never leak;
     *  - one details query covers all collected legs, chronological;
     *  - hidden/error/empty rows are skipped, then the NEWEST {@link MAX_PRIOR_TRANSCRIPT_TURNS}
     *    turns are kept and the total is capped at {@link MAX_PRIOR_TRANSCRIPT_CHARS} chars
     *    (oldest dropped first).
     *
     * Strictly best-effort: every failure path logs and returns `undefined` — hydration NEVER
     * blocks a session start.
     */
    private async loadPriorTranscript(
        lastSessionId: string | undefined,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<{ Text: string; LegIDs: string[] } | undefined> {
        if (!lastSessionId) {
            return undefined;
        }
        try {
            const legIDs = await this.collectOwnedPriorLegIDs(lastSessionId, contextUser, provider);
            if (legIDs.length === 0) {
                return undefined;
            }
            const turns = await this.loadChainTranscriptTurns(legIDs, contextUser, provider);
            const lines = this.capTranscriptLines(turns);
            // The leg ids travel with the text because the CONVERSATION history hydrated alongside
            // this would otherwise re-inject the same turns: a voice turn is persisted as an
            // ordinary Conversation Detail, so these legs are part of the conversation too.
            return lines.length > 0 ? { Text: lines.join('\n'), LegIDs: legIDs } : undefined;
        } catch (error) {
            LogError(
                `StartRealtimeClientSession: prior-transcript hydration failed for session ${lastSessionId}: ${(error as Error).message}`,
            );
            return undefined;
        }
    }

    /**
     * Loads the conversation this voice session is starting from, as `ChatMessage[]` for the
     * co-agent's companion prompt.
     *
     * This is the half of the context flow that was missing. Voice turns have always been
     * persisted as `MJ: Conversation Details`, so anything SAID reaches a later text turn — but
     * nothing TYPED reached a voice session, which opened with no idea what the thread was about.
     * The symptom is not an error; it is the agent asking the user to repeat something they just
     * wrote, which is exactly when voice is least forgivable.
     *
     * Caps mirror the resume path (newest {@link MAX_CONVERSATION_HISTORY_TURNS} turns, then a
     * {@link MAX_CONVERSATION_HISTORY_CHARS} budget with the oldest dropped first) so the freshest
     * context always survives.
     *
     * Session-stamped rows are KEPT unless `coveredSessionIDs` names them: a call the user had last
     * week is part of this conversation and the model should know it. Only the legs already framed
     * as the resumed transcript are removed, so the prompt never carries two accounts of one
     * exchange.
     *
     * Only the rows on the session's path that no rerun replaced are read: the fork it started on,
     * or Main, in `Sequence` order. When that path cannot be built — its branch rows are missing or invalid — the session
     * starts with no history, never with every branch's rows.
     *
     * Strictly tolerant — no conversation, a failed read, or any throw yields `[]`, never a failed
     * session start. The call still works; it just starts cold.
     *
     * @param conversationId The conversation the session is bound to, when there is one.
     * @param coveredSessionIDs Session ids already framed via `PriorTranscript`.
     * @param contextUser The calling user (RunView scope — the read is row-level-secured).
     * @param provider The request-scoped metadata provider.
     * @param branchId The fork the session started on; null is Main.
     * @returns The capped history, oldest first.
     */
    private async loadConversationHistory(
        conversationId: string | undefined,
        coveredSessionIDs: string[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
        branchId: string | null,
    ): Promise<ChatMessage[]> {
        const { Messages } = await this.loadConversationHistoryAndArtifacts(
            conversationId,
            coveredSessionIDs,
            contextUser,
            provider,
            branchId,
        );
        return Messages;
    }

    /**
     * Loads both the branch-scoped conversation turn history AND deduplicated artifact summaries
     * linked to details on that branch path (`MJ: Conversation Detail Artifacts`), so a voice call
     * started mid-thread knows what messages were typed and what Docs/Sheets/Slides/Components already exist.
     */
    private async loadConversationHistoryAndArtifacts(
        conversationId: string | undefined,
        coveredSessionIDs: string[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
        branchId: string | null,
    ): Promise<{ Messages: ChatMessage[]; Artifacts: ConversationArtifactSummary[] }> {
        if (!conversationId) {
            return { Messages: [], Artifacts: [] };
        }
        const rv = RunView.FromMetadataProvider(provider);
        let pathFilter: string;
        try {
            pathFilter = await ConversationEngine.BranchPathFilterFresh(conversationId, branchId, contextUser, provider);
        } catch (error) {
            LogError(
                `StartRealtimeClientSession: could not build the path of the session's view for conversation ${conversationId}: ${(error as Error).message}`,
            );
            return { Messages: [], Artifacts: [] };
        }
        try {
            const result = await rv.RunView<{
                ID: string;
                Role: string;
                Message: string | null;
                HiddenToUser: boolean;
                AgentSessionID: string | null;
            }>(
                {
                    EntityName: CONVERSATION_DETAIL_ENTITY,
                    ExtraFilter: ConversationEngine.LiveRowsFilter(pathFilter),
                    Fields: ['ID', 'Role', 'Message', 'HiddenToUser', 'AgentSessionID', '__mj_CreatedAt'],
                    OrderBy: 'Sequence ASC',
                    ResultType: 'simple',
                },
                contextUser,
            );
            if (!result.Success) {
                LogError(`StartRealtimeClientSession: conversation-history query failed: ${result.ErrorMessage}`);
                return { Messages: [], Artifacts: [] };
            }
            const visibleRows = (result.Results ?? []).filter((row) => !row.HiddenToUser);
            const covered = new Set(coveredSessionIDs.map((id) => id.trim().toLowerCase()));
            const turns = visibleRows.filter(
                (row) =>
                    (row.Role === 'User' || row.Role === 'AI') &&
                    typeof row.Message === 'string' &&
                    row.Message.trim().length > 0 &&
                    !covered.has((row.AgentSessionID ?? '').trim().toLowerCase()),
            );
            const visibleDetailIDs = visibleRows.map((row) => row.ID).filter((id) => typeof id === 'string' && id.length > 0);
            const artifacts = await this.loadConversationArtifacts(rv, visibleDetailIDs, contextUser, provider);
            return { Messages: this.capConversationHistory(turns), Artifacts: artifacts };
        } catch (error) {
            LogError(
                `StartRealtimeClientSession: conversation-history hydration failed for conversation ${conversationId}: ${(error as Error).message}`,
            );
            return { Messages: [], Artifacts: [] };
        }
    }

    /**
     * Loads deduplicated, permission-respecting artifact summaries attached to the conversation's
     * visible detail rows, ordered most recently referenced first and capped at 15 entries.
     */
    private async loadConversationArtifacts(
        rv: RunView,
        detailIDs: string[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<ConversationArtifactSummary[]> {
        if (detailIDs.length === 0) {
            return [];
        }
        try {
            const recentDetailIDs = detailIDs.slice(-200);
            const detailIdList = recentDetailIDs.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const junctionRes = await rv.RunView<{
                ConversationDetailID: string;
                ArtifactVersionID: string;
            }>(
                {
                    EntityName: CONVERSATION_DETAIL_ARTIFACT_ENTITY,
                    ExtraFilter: `ConversationDetailID IN (${detailIdList})`,
                    Fields: ['ConversationDetailID', 'ArtifactVersionID', '__mj_CreatedAt'],
                    OrderBy: '__mj_CreatedAt ASC',
                    ResultType: 'simple',
                },
                contextUser,
            );
            const junctionRows = junctionRes.Success ? (junctionRes.Results ?? []) : [];
            const versionIDs = Array.from(
                new Set(junctionRows.map((r) => r.ArtifactVersionID).filter((id) => typeof id === 'string' && id.length > 0)),
            );
            if (versionIDs.length === 0) {
                return [];
            }

            const versionIdList = versionIDs.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const verRes = await rv.RunView<{
                ID: string;
                ArtifactID: string;
                VersionNumber: number;
                Name: string | null;
            }>(
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: `ID IN (${versionIdList})`,
                    Fields: ['ID', 'ArtifactID', 'VersionNumber', 'Name'],
                    ResultType: 'simple',
                },
                contextUser,
            );
            const versionMap = new Map<string, { ID: string; ArtifactID: string; VersionNumber: number; Name: string | null }>();
            for (const ver of verRes.Success ? (verRes.Results ?? []) : []) {
                versionMap.set(ver.ID.toLowerCase(), ver);
            }

            const artifactIDs = Array.from(
                new Set(Array.from(versionMap.values()).map((v) => v.ArtifactID).filter((id) => typeof id === 'string' && id.length > 0)),
            );
            if (artifactIDs.length === 0) {
                return [];
            }

            const permChecks = await Promise.all(
                artifactIDs.map(async (id) => {
                    try {
                        const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(provider, id, contextUser);
                        return { id, canRead: perms.CanRead };
                    } catch {
                        return { id, canRead: false };
                    }
                }),
            );
            const readableArtifactIDs = permChecks.filter((p) => p.canRead).map((p) => p.id);
            if (readableArtifactIDs.length === 0) {
                return [];
            }

            const artifactIdList = readableArtifactIDs.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const artRes = await rv.RunView<{
                ID: string;
                Name: string;
                Type: string | null;
            }>(
                {
                    EntityName: 'MJ: Artifacts',
                    ExtraFilter: `ID IN (${artifactIdList})`,
                    Fields: ['ID', 'Name', 'Type'],
                    ResultType: 'simple',
                },
                contextUser,
            );
            const artifactMap = new Map<string, { ID: string; Name: string; Type: string | null }>();
            for (const art of artRes.Success ? (artRes.Results ?? []) : []) {
                artifactMap.set(art.ID.toLowerCase(), art);
            }

            const byArtifact = new Map<string, ConversationArtifactSummary>();
            for (const row of junctionRows) {
                const ver = versionMap.get(row.ArtifactVersionID.toLowerCase());
                if (!ver) {
                    continue;
                }
                const art = artifactMap.get(ver.ArtifactID.toLowerCase());
                if (!art) {
                    continue;
                }
                const key = art.ID.toLowerCase();
                const existing = byArtifact.get(key);
                if (!existing || (existing.LatestVersionNumber ?? 0) <= ver.VersionNumber) {
                    // Delete and re-insert so iteration order reflects the most recently touched artifacts.
                    byArtifact.delete(key);
                    byArtifact.set(key, {
                        ArtifactID: art.ID,
                        Name: art.Name || ver.Name || 'Artifact',
                        Type: art.Type || undefined,
                        LatestVersionID: ver.ID,
                        LatestVersionNumber: ver.VersionNumber,
                    });
                }
            }
            return Array.from(byArtifact.values()).slice(-15);
        } catch (error) {
            LogError(
                `StartRealtimeClientSession: conversation-artifact hydration failed: ${(error as Error).message}`,
            );
            return [];
        }
    }

    /**
     * Applies the history caps and maps to `ChatMessage[]`: the newest
     * {@link MAX_CONVERSATION_HISTORY_TURNS} turns, then a total budget of
     * {@link MAX_CONVERSATION_HISTORY_CHARS} characters with the oldest dropped first.
     */
    private capConversationHistory(turns: Array<{ Role: string; Message: string | null }>): ChatMessage[] {
        const newest = turns.slice(-MAX_CONVERSATION_HISTORY_TURNS);
        const messages: ChatMessage[] = newest.map((t) => ({
            role: t.Role === 'AI' ? 'assistant' : 'user',
            content: (t.Message ?? '').trim(),
        }));
        let total = messages.reduce((sum, m) => sum + String(m.content).length + 1, 0);
        while (messages.length > 0 && total > MAX_CONVERSATION_HISTORY_CHARS) {
            const dropped = messages.shift() as ChatMessage;
            total -= String(dropped.content).length + 1;
        }
        return messages;
    }

    /**
     * Walks the prior-session chain backwards from `lastSessionId`, returning the OWNED leg ids
     * (newest first). The first leg must exist and be owned by the caller, else `[]` (logged);
     * deeper-leg problems (missing, unowned, cycle) just end the walk.
     */
    private async collectOwnedPriorLegIDs(
        lastSessionId: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string[]> {
        const legIDs: string[] = [];
        const visited = new Set<string>();
        let cursor: string | null = lastSessionId;
        while (cursor && legIDs.length < MAX_PRIOR_TRANSCRIPT_LEGS) {
            const key = cursor.trim().toLowerCase();
            if (visited.has(key)) {
                LogError(`StartRealtimeClientSession: prior-session chain cycle detected at ${cursor} — stopping the transcript walk.`);
                break;
            }
            visited.add(key);
            const loaded = await LoadSessionForAccess(cursor, contextUser, provider);
            if (!loaded) {
                if (legIDs.length === 0) {
                    LogError(`StartRealtimeClientSession: prior session ${cursor} not found — skipping transcript hydration.`);
                }
                break;
            }
            const access = AuthorizeSessionAccess(
                { SessionUserID: loaded.Session.UserID, ConversationExternalID: loaded.ConversationExternalID, ConversationReadable: loaded.ConversationReadable },
                contextUser,
            );
            if (!access.Allowed) {
                if (legIDs.length === 0) {
                    LogError(
                        `StartRealtimeClientSession: prior session ${cursor} is not owned by user ${contextUser.ID} (${access.Reason}) — ` +
                            'skipping transcript hydration.',
                    );
                }
                break;
            }
            legIDs.push(loaded.Session.ID);
            cursor = loaded.Session.LastSessionID ?? null;
        }
        return legIDs;
    }

    /**
     * Loads the chain legs' visible transcript turns (session-stamped `Conversation Details`,
     * `Role` User/AI, not hidden, non-empty) in ONE chronological query across all legs.
     */
    private async loadChainTranscriptTurns(
        legIDs: string[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<Array<{ Role: string; Message: string }>> {
        const inList = legIDs.map((id) => `'${id.replace(/'/g, "''")}'`).join(',');
        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<{ Role: string; Message: string | null; HiddenToUser: boolean }>(
            {
                EntityName: CONVERSATION_DETAIL_ENTITY,
                ExtraFilter: `AgentSessionID IN (${inList})`,
                Fields: ['ID', 'Role', 'Message', 'HiddenToUser', '__mj_CreatedAt'],
                OrderBy: '__mj_CreatedAt ASC',
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!result.Success) {
            LogError(`StartRealtimeClientSession: prior-transcript query failed: ${result.ErrorMessage}`);
            return [];
        }
        return (result.Results ?? []).filter(
            (row) =>
                !row.HiddenToUser &&
                (row.Role === 'User' || row.Role === 'AI') &&
                typeof row.Message === 'string' &&
                row.Message.trim().length > 0,
        ) as Array<{ Role: string; Message: string }>;
    }

    /**
     * Maps visible turns to role-tagged lines and applies the hydration caps: the NEWEST
     * {@link MAX_PRIOR_TRANSCRIPT_TURNS} turns, then a total budget of
     * {@link MAX_PRIOR_TRANSCRIPT_CHARS} chars — oldest lines dropped first in both passes,
     * so the model always keeps the freshest context.
     */
    private capTranscriptLines(turns: Array<{ Role: string; Message: string }>): string[] {
        const newest = turns.slice(-MAX_PRIOR_TRANSCRIPT_TURNS);
        const lines = newest.map((t) => `${t.Role === 'User' ? 'User' : 'Assistant'}: ${t.Message.trim()}`);
        let total = lines.reduce((sum, line) => sum + line.length + 1, 0);
        while (lines.length > 0 && total > MAX_PRIOR_TRANSCRIPT_CHARS) {
            const dropped = lines.shift() as string;
            total -= dropped.length + 1;
        }
        return lines;
    }

    /**
     * Folds prior session-channel rows into a `{ channelName: stateJson }` map, skipping empty
     * states and enforcing the {@link MAX_CHANNEL_STATE_CHARS} cap both per-state and on the
     * accumulated total (oversized states are dropped with a log note; the rest survive).
     */
    private collectChannelStates(
        rows: Array<{ Channel: string; Config: string | null }>,
        lastSessionId: string,
    ): Record<string, string> {
        const states: Record<string, string> = {};
        const seenChannels = new Set<string>();
        let totalChars = 0;
        for (const row of rows) {
            if (!row.Channel || !row.Config) {
                continue;
            }
            // Rows arrive newest-leg-first; once a newer leg supplies valid non-empty state for a
            // channel, older legs' entries for that channel are superseded.
            const normalizedChannel = row.Channel.trim().toLowerCase();
            if (seenChannels.has(normalizedChannel)) {
                continue;
            }
            if (row.Config.length > MAX_CHANNEL_STATE_CHARS || totalChars + row.Config.length > MAX_CHANNEL_STATE_CHARS) {
                LogError(
                    `StartRealtimeClientSession: dropped oversized '${row.Channel}' channel state from prior session ${lastSessionId} ` +
                        `(${row.Config.length} chars; restore payload is capped at ${MAX_CHANNEL_STATE_CHARS}).`,
                );
                continue;
            }
            states[row.Channel] = row.Config;
            seenChannels.add(normalizedChannel);
            totalChars += row.Config.length;
        }
        return states;
    }

    /**
     * Resolves the ENABLED {@link WHITEBOARD_ARTIFACT_TYPE_NAME} artifact type's id. Returns `null`
     * (logged) when the type seed is absent or disabled — the artifact-type seed is deployed
     * separately, so its absence is a graceful structured failure, never a throw.
     */
    private async resolveArtifactTypeID(
        artifactTypeName: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<{ ID: string; IsEnabled: boolean }>(
            {
                EntityName: ARTIFACT_TYPE_ENTITY,
                ExtraFilter: `Name='${EscapeSQLString(artifactTypeName)}'`,
                Fields: ['ID', 'IsEnabled'],
                ResultType: 'simple',
                MaxRows: 1,
                SkipTotalRowCount: true,
            },
            contextUser,
        );
        const row = result.Success ? result.Results?.[0] : undefined;
        if (!row || !row.IsEnabled) {
            LogError(
                `SaveSessionChannelArtifact: no enabled '${artifactTypeName}' artifact type found in ${ARTIFACT_TYPE_ENTITY} — ` +
                    'artifact not created (sync the artifact-type seed metadata to enable this).',
            );
            return null;
        }
        return row.ID;
    }

    /**
     * Creates the user-owned artifact header + its v1 version for a channel-state save, then runs
     * the best-effort extras (conversation-history junction + session-channel `LastActiveAt`
     * stamp). Header/version save failures come back as structured failures; the extras NEVER
     * fail the save.
     */
    private async createChannelArtifact(
        session: MJAIAgentSessionEntity,
        channelName: string,
        name: string,
        contentJson: string,
        typeID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<SaveSessionChannelArtifactResult> {
        const artifact = await provider.GetEntityObject<MJArtifactEntity>(ARTIFACT_ENTITY, contextUser);
        artifact.NewRecord();
        artifact.Name = name;
        artifact.Description = `Saved from realtime agent session ${session.ID} ('${channelName}' channel).`;
        artifact.TypeID = typeID;
        artifact.UserID = contextUser.ID;
        artifact.Visibility = 'Always';
        if (!(await artifact.Save())) {
            const message = `SaveSessionChannelArtifact: artifact save failed for session ${session.ID}: ${this.describeSaveFailure(artifact)}`;
            LogError(message);
            return { Success: false, ErrorMessage: message, ConversationDetailLinked: false };
        }

        const version = await provider.GetEntityObject<MJArtifactVersionEntity>(ARTIFACT_VERSION_ENTITY, contextUser);
        version.NewRecord();
        version.ArtifactID = artifact.ID;
        version.VersionNumber = 1;
        version.Content = contentJson;
        version.UserID = contextUser.ID;
        if (!(await version.Save())) {
            const message = `SaveSessionChannelArtifact: artifact version save failed for session ${session.ID} (artifact ${artifact.ID}): ${this.describeSaveFailure(version)}`;
            LogError(message);
            let rolledBack = false;
            try {
                rolledBack = await artifact.Delete();
            } catch (deleteError) {
                LogError(
                    `SaveSessionChannelArtifact: failed to delete orphaned artifact ${artifact.ID}: ${deleteError instanceof Error ? deleteError.message : String(deleteError)}`,
                );
            }
            return {
                Success: false,
                ErrorMessage: message,
                ...(rolledBack ? {} : { ArtifactID: artifact.ID }),
                ConversationDetailLinked: false,
            };
        }

        const linked = await this.linkVersionToLatestSessionDetail(session, version.ID, contextUser, provider);
        await this.stampSessionChannelLastActive(session.ID, channelName, contextUser, provider);

        return { Success: true, ArtifactID: artifact.ID, ArtifactVersionID: version.ID, ConversationDetailLinked: linked };
    }

    /**
     * Best-effort: links an artifact version into conversation history the way chat does — via a
     * `MJ: Conversation Detail Artifacts` junction row (Direction `Output`) against the LATEST
     * `Conversation Detail` stamped with this session's id (the transcript relay stamps
     * `AgentSessionID` on every persisted turn). Skips silently (returns `false`) when the session
     * has no conversation or no stamped detail exists yet; logs (and returns `false`) when the
     * lookup or junction save fails. Never throws.
     */
    private async linkVersionToLatestSessionDetail(
        session: MJAIAgentSessionEntity,
        artifactVersionID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        if (!session.ConversationID) {
            return false;
        }
        try {
            const detailID = await this.findLatestSessionDetailID(session, contextUser, provider);
            if (!detailID) {
                return false; // no transcript turn persisted yet — nothing to anchor the artifact to
            }
            return await this.saveDetailArtifactJunction(detailID, artifactVersionID, contextUser, provider);
        } catch (error) {
            LogError(`SaveSessionChannelArtifact: conversation-history link failed: ${(error as Error).message}`);
            return false;
        }
    }

    /**
     * Best-effort: junction-links the artifacts a DELEGATED target-agent run produced into the
     * session's conversation history — closing the gap where voice-path artifacts were created
     * (`RealtimeClientSessionService.createDelegatedRunArtifacts`) but never reached
     * `MJ: Conversation Detail Artifacts`, leaving chat, session review, and resume carryover
     * blind to them.
     *
     * ANCHOR CHOICE: the junction needs a `Conversation Detail`. We anchor to the MOST RECENT
     * detail stamped with this session's id (the transcript relay stamps `AgentSessionID` on every
     * persisted turn) — the turn closest to the tool call that produced the artifact. When NO
     * stamped detail exists yet (the delegated run finished before the browser relayed any
     * transcript — the relay is asynchronous), we create a minimal HIDDEN anchor detail
     * (`Role: 'AI'`, `HiddenToUser: true`, stamped with the session id + conversation + user)
     * rather than dropping the link: `HiddenToUser` keeps it out of the visible chat thread and
     * out of review-mode captions (both filter hidden rows), while conversation-level artifact
     * queries (which scan junctions across ALL details) still surface the artifact. This is the
     * least-invasive correct anchor — no fake visible message, no orphaned artifact.
     *
     * TWO PRINCIPALS, deliberately: the lookup (`findLatestSessionDetailID`) and the junction row
     * itself (`saveDetailArtifactJunction`, `MJ: Conversation Detail Artifacts`) run as `runUser`
     * (elevated for a scoped-anonymous caller) — that junction entity is outside an anonymous
     * caller's relay grants. The hidden ANCHOR `Conversation Detail` this may need to create runs as
     * `callerUser` instead: like every other `MJ: Conversation Details` write, the System user is
     * refused because it is not the conversation's owner (see {@link persistDirectActionTurn},
     * issue #4791) — only the actual caller can create it.
     *
     * Strictly best-effort: every failure path logs and returns; a relayed tool call NEVER fails
     * because history linking did.
     */
    private async linkDelegatedArtifactsToConversation(
        session: MJAIAgentSessionEntity,
        artifacts: DelegatedRunArtifact[] | undefined,
        runUser: UserInfo,
        callerUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        if (!artifacts || artifacts.length === 0 || !session.ConversationID) {
            return;
        }
        try {
            const detailID =
                (await this.findLatestSessionDetailID(session, runUser, provider)) ??
                (await this.createHiddenSessionAnchorDetail(session, callerUser, provider));
            if (!detailID) {
                return; // anchor unavailable — logged in the helpers
            }
            for (const artifact of artifacts) {
                await this.saveDetailArtifactJunction(detailID, artifact.ArtifactVersionID, runUser, provider);
            }
        } catch (error) {
            LogError(`ExecuteRealtimeSessionTool: delegated-artifact history link failed: ${(error as Error).message}`);
        }
    }

    /**
     * Finds the LATEST `Conversation Detail` stamped with this session's id (the transcript relay
     * stamps `AgentSessionID` on every persisted turn). Returns its id, or `null` when none exists.
     */
    private async findLatestSessionDetailID(
        session: MJAIAgentSessionEntity,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string | null> {
        const safeID = session.ID.replace(/'/g, "''");
        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<{ ID: string }>(
            {
                EntityName: CONVERSATION_DETAIL_ENTITY,
                ExtraFilter: `AgentSessionID='${safeID}'`,
                Fields: ['ID'],
                OrderBy: '__mj_CreatedAt DESC',
                ResultType: 'simple',
                MaxRows: 1,
                SkipTotalRowCount: true,
            },
            contextUser,
        );
        const detail = result.Success ? result.Results?.[0] : undefined;
        return detail?.ID ?? null;
    }

    /**
     * Creates the minimal HIDDEN anchor `Conversation Detail` for artifact junction rows when no
     * session-stamped transcript turn exists yet (see the anchor-choice rationale on
     * {@link linkDelegatedArtifactsToConversation}). Returns the new detail's id, or `null`
     * (logged) when the save fails.
     */
    private async createHiddenSessionAnchorDetail(
        session: MJAIAgentSessionEntity,
        callerUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string | null> {
        const detail = await provider.GetEntityObject<MJConversationDetailEntityExtended>(CONVERSATION_DETAIL_ENTITY, callerUser);
        detail.NewRecord();
        detail.MarkServerAuthoredReply(); // a server-written system anchor, not the caller's words
        detail.ConversationID = session.ConversationID;
        detail.BranchID = this.sessionBranchIdOf(session);
        detail.Role = 'AI';
        detail.HiddenToUser = true;
        detail.Message = 'Artifacts produced during a realtime session (system anchor).';
        detail.AgentSessionID = session.ID;
        // Attribute to the SESSION owner — the caller writing this row, whose ownership
        // `loadOwnedActiveSession` already proved.
        detail.UserID = session.UserID;
        if (await detail.Save()) {
            return detail.ID;
        }
        LogError(
            `ExecuteRealtimeSessionTool: hidden anchor detail save failed for session ${session.ID}: ` +
                `${this.describeSaveFailure(detail)}`,
        );
        return null;
    }

    /**
     * Saves one `MJ: Conversation Detail Artifacts` junction row (Direction `Output`) linking an
     * artifact version to a conversation detail. Returns the boolean save result (logged on failure).
     */
    private async saveDetailArtifactJunction(
        conversationDetailID: string,
        artifactVersionID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        const junction = await provider.GetEntityObject<MJConversationDetailArtifactEntity>(
            CONVERSATION_DETAIL_ARTIFACT_ENTITY,
            contextUser,
        );
        junction.NewRecord();
        junction.ConversationDetailID = conversationDetailID;
        junction.ArtifactVersionID = artifactVersionID;
        junction.Direction = 'Output';
        const saved = await junction.Save();
        if (!saved) {
            LogError(
                `RealtimeClientSessionResolver: artifact junction save failed for detail ${conversationDetailID} / version ${artifactVersionID}: ` +
                    `${this.describeSaveFailure(junction)}`,
            );
        }
        return saved;
    }

    /**
     * Best-effort: stamps `LastActiveAt` on the session-channel row for `(session, channelName)`
     * when one exists — saving an artifact IS channel activity. Missing channel definition or
     * session-channel row is a silent no-op; failures log and never throw.
     */
    private async stampSessionChannelLastActive(
        agentSessionID: string,
        channelName: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        try {
            const channelID = await this.resolveChannelID(channelName, contextUser, provider);
            if (!channelID) {
                return;
            }
            const rv = RunView.FromMetadataProvider(provider);
            const existing = await rv.RunView<MJAIAgentSessionChannelEntity>(
                {
                    EntityName: SESSION_CHANNEL_ENTITY,
                    ExtraFilter: `AgentSessionID='${EscapeSQLString(agentSessionID)}' AND ChannelID='${EscapeSQLString(channelID)}'`,
                    ResultType: 'entity_object',
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                },
                contextUser,
            );
            const row = existing.Success ? existing.Results?.[0] : undefined;
            if (!row) {
                return;
            }
            row.LastActiveAt = new Date();
            if (!(await row.Save())) {
                LogError(
                    `SaveSessionChannelArtifact: LastActiveAt stamp failed for session ${agentSessionID} / channel ${channelID}: ` +
                        `${this.describeSaveFailure(row)}`,
                );
            }
        } catch (error) {
            LogError(`SaveSessionChannelArtifact: LastActiveAt stamp failed: ${(error as Error).message}`);
        }
    }

    /**
     * Tolerantly parses the `appContextJson` mutation arg into an {@link AppContextSnapshot}. Returns
     * `undefined` for absent/blank/malformed/non-object payloads — app context is best-effort enrichment
     * and must never fail a session start.
     *
     * @param appContextJson The raw JSON string the browser sent, or undefined.
     * @returns The parsed snapshot, or `undefined`.
     */
    private parseAppContext(appContextJson?: string): AppContextSnapshot | undefined {
        if (!appContextJson || !appContextJson.trim()) {
            return undefined;
        }
        try {
            const parsed: unknown = JSON.parse(appContextJson);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
                ? (parsed as AppContextSnapshot)
                : undefined;
        } catch {
            return undefined;
        }
    }

    /**
     * Tolerantly parses + validates client-declared UI tool definitions (see the SECURITY NOTE on
     * {@link StartRealtimeClientSession}). Never throws — any rejection logs and returns
     * `undefined` (the session simply minted without client tools):
     *  - non-JSON / non-array payloads are rejected wholesale;
     *  - payloads larger than {@link MAX_CLIENT_TOOLS_JSON_CHARS} are rejected wholesale;
     *  - more than {@link MAX_CLIENT_TOOLS} declarations are rejected wholesale (a legitimate
     *    client never sends that many — a flood is a misbehaving caller, not a trim candidate);
     *  - individual entries failing the shape check (`Name`/`Description` non-empty strings,
     *    `ParametersSchema` a plain object) are skipped, the rest survive.
     */
    private parseClientTools(clientToolsJson?: string): RealtimeToolDefinition[] | undefined {
        if (!clientToolsJson) {
            return undefined;
        }
        if (clientToolsJson.length > MAX_CLIENT_TOOLS_JSON_CHARS) {
            LogError(`StartRealtimeClientSession: clientToolsJson rejected — ${clientToolsJson.length} chars exceeds the ${MAX_CLIENT_TOOLS_JSON_CHARS} cap.`);
            return undefined;
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(clientToolsJson);
        } catch {
            LogError('StartRealtimeClientSession: clientToolsJson rejected — not valid JSON.');
            return undefined;
        }
        if (!Array.isArray(parsed)) {
            LogError('StartRealtimeClientSession: clientToolsJson rejected — expected a JSON array of tool definitions.');
            return undefined;
        }
        if (parsed.length > MAX_CLIENT_TOOLS) {
            LogError(`StartRealtimeClientSession: clientToolsJson rejected — ${parsed.length} tools exceeds the ${MAX_CLIENT_TOOLS} cap.`);
            return undefined;
        }
        const valid = parsed.filter((t): t is RealtimeToolDefinition => this.isValidClientTool(t));
        if (valid.length < parsed.length) {
            LogError(`StartRealtimeClientSession: skipped ${parsed.length - valid.length} malformed client tool definition(s).`);
        }
        return valid.length > 0 ? valid : undefined;
    }

    /** Shape check for one client tool declaration: Name/Description non-empty strings, ParametersSchema a plain object. */
    private isValidClientTool(candidate: unknown): boolean {
        return IsValidRealtimeToolDefinition(candidate);
    }

    /**
     * Tolerantly parses the channel candidates the browser reported at mint (the same caps and
     * tolerance as {@link parseClientTools}: capped, never throws, anything wrong is dropped and
     * logged). A caller that sent none yields `undefined` — an unscoped session, exactly as before.
     */
    private parseChannelCandidates(channelCandidatesJson?: string): RealtimeChannelCandidate[] | undefined {
        const parsed = ParseRealtimeChannelCandidates(channelCandidatesJson);
        for (const reason of parsed.Rejected) {
            LogError(`StartRealtimeClientSession: ${reason}.`);
        }
        return parsed.Candidates.length > 0 ? parsed.Candidates : undefined;
    }

    /**
     * Whether a session's persisted scope allows a server-side call to name `channelName`. A session
     * with no persisted scope (it reported no candidates) is unscoped and allows everything; a scoped
     * one allows only the channels its policy put in the session.
     */
    private isChannelInSessionScope(session: MJAIAgentSessionEntity, channelName: string): boolean {
        // Read the RAW config: an absent `channels` key means an unscoped session, but anything present
        // and malformed fails CLOSED — a scope that cannot be read must not widen to "everything".
        // (`channels` is a server-authoritative key, so the owner cannot delete it to unscope a session.)
        const channels = ParseConfigObject(session.Config_)['channels'];
        if (channels === undefined) {
            return true;
        }
        if (!Array.isArray(channels)) {
            LogError(`RealtimeClientSessionResolver: session ${session.ID} has a malformed channel scope; refusing channel '${channelName}'.`);
            return false;
        }
        const wanted = NormalizeChannelKey(channelName);
        return channels.some((key) => typeof key === 'string' && NormalizeChannelKey(key) === wanted);
    }

    /** The fork the session was started on (its config's `conversationBranchID`); null is Main. */
    private sessionBranchIdOf(session: MJAIAgentSessionEntity): string | null {
        const branchId = ParseConfigObject(session.Config_)['conversationBranchID'];
        return typeof branchId === 'string' && branchId.length > 0 ? branchId : null;
    }

    /**
     * Parses the session's persisted config, returning its `targetAgentID` plus any observability run
     * ids (`coAgentRunID`/`promptRunID`). Throws when the config is missing/malformed or carries no
     * target — a relay cannot proceed without a target. The owner can edit the config, so callers
     * re-check what they act on.
     */
    private readSessionConfig(session: MJAIAgentSessionEntity): RealtimeSessionConfig {
        const raw = session.Config_;
        if (raw) {
            try {
                const parsed = JSON.parse(raw) as Partial<RealtimeSessionConfig>;
                if (typeof parsed.targetAgentID === 'string' && parsed.targetAgentID.length > 0) {
                    return {
                        targetAgentID: parsed.targetAgentID,
                        coAgentRunID: typeof parsed.coAgentRunID === 'string' ? parsed.coAgentRunID : undefined,
                        promptRunID: typeof parsed.promptRunID === 'string' ? parsed.promptRunID : undefined,
                        coAgentRunStepID: typeof parsed.coAgentRunStepID === 'string' ? parsed.coAgentRunStepID : undefined,
                        pendingFeedbackRunID:
                            typeof parsed.pendingFeedbackRunID === 'string' ? parsed.pendingFeedbackRunID : undefined,
                        maxSessionDeadlineIso:
                            typeof parsed.maxSessionDeadlineIso === 'string' ? parsed.maxSessionDeadlineIso : undefined,
                        applicationID: typeof parsed.applicationID === 'string' ? parsed.applicationID : undefined,
                        appContext:
                            parsed.appContext && typeof parsed.appContext === 'object' && !Array.isArray(parsed.appContext)
                                ? parsed.appContext
                                : undefined,
                        allowedAgents: Array.isArray(parsed.allowedAgents) ? parsed.allowedAgents : undefined,
                        directActions:
                            parsed.directActions && typeof parsed.directActions === 'object' && typeof parsed.directActions.enabled === 'boolean'
                                ? (parsed.directActions as RealtimeDirectActionsConfig)
                                : undefined,
                        conversationBranchID: typeof parsed.conversationBranchID === 'string' ? parsed.conversationBranchID : undefined,
                        mediaCollectionID: typeof parsed.mediaCollectionID === 'string' ? parsed.mediaCollectionID : undefined,
                        channels: Array.isArray(parsed.channels) ? parsed.channels.filter((k): k is string => typeof k === 'string') : undefined,
                        realtimeMintSnapshot:
                            parsed.realtimeMintSnapshot &&
                            typeof parsed.realtimeMintSnapshot === 'object' &&
                            !Array.isArray(parsed.realtimeMintSnapshot)
                                ? parsed.realtimeMintSnapshot
                                : undefined,
                        outputMode: IsRealtimeOutputMode(parsed.outputMode) ? parsed.outputMode : undefined,
                        toolPolicy: IsRealtimeToolPolicy(parsed.toolPolicy) ? parsed.toolPolicy : undefined,
                        hostNarrowing: NormalizeRealtimeHostNarrowing(parsed.hostNarrowing),
                    };
                }
            } catch {
                /* fall through to the error below */
            }
        }
        throw new Error(`Realtime session ${session.ID} has no target agent configured`);
    }

    /** Like {@link readSessionConfig} but returns `undefined` instead of throwing (for best-effort reads). */
    private tryReadSessionConfig(session: MJAIAgentSessionEntity): RealtimeSessionConfig | undefined {
        try {
            return this.readSessionConfig(session);
        } catch {
            return undefined;
        }
    }

    /**
     * Resolves the server-authoritative voice duration cap (seconds) for a session start, or `undefined`
     * when no cap applies (the common, uncapped case). A cap applies only when the caller is a public
     * web-widget guest with a configured `VoiceMaxSessionMinutes` on its widget instance (the same value
     * surfaced to the client guard at mint). Never throws — a resolution failure yields no cap rather
     * than blocking the start.
     */
    private async resolveWidgetVoiceCapSeconds(
        userPayload: UserPayload,
        providers: AppContext['providers'],
    ): Promise<number | undefined> {
        const elevation = await ResolveWidgetGuestRunContext(userPayload, GetReadWriteProvider(providers));
        const minutes = elevation?.Widget.VoiceMaxSessionMinutes;
        return minutes && minutes > 0 ? minutes * 60 : undefined;
    }

    /**
     * Stamps `RecordingStartedAt` (the recording `t0` alignment origin) + `RecordingMedia` on a
     * just-started session when the browser captured WITH consent. `RecordingStartedAt` goes through
     * the entity save (and stays set on the in-memory session, so a later save of it cannot clear it);
     * `RecordingMedia` is a recording-ledger column that an entity save cannot write (#6010), so it goes
     * through the ledger's `spStampAIAgentSessionRecordingFile` proc. The proc stamps `t0` as well, so it
     * lands even when the entity save fails: the janitor recovers only sessions that carry a
     * `RecordingStartedAt`. Best-effort: a parse/save/stamp failure is logged and swallowed — a
     * recording-metadata problem must never fail the session start.
     *
     * @param session The freshly created/loaded session.
     * @param recordingConsent Whether the user consented to recording — only `true` stamps anything.
     * @param recordingStartedAt ISO-8601 recording start timestamp from the browser.
     * @param contextUser The caller, on whose behalf the proc runs.
     * @param provider The server-side database provider the proc runs through.
     */
    private async stampRecordingStart(
        session: MJAIAgentSessionEntity,
        recordingConsent: boolean | undefined,
        recordingStartedAt: string | undefined,
        contextUser: UserInfo,
        provider: DatabaseProviderBase,
    ): Promise<void> {
        if (recordingConsent !== true || !recordingStartedAt) {
            return;
        }
        const startedAt = new Date(recordingStartedAt);
        if (Number.isNaN(startedAt.getTime())) {
            LogError(`RealtimeClientSessionResolver.stampRecordingStart: invalid recordingStartedAt '${recordingStartedAt}' for session ${session.ID}`);
            return;
        }
        session.RecordingStartedAt = startedAt;
        if (!(await session.Save())) {
            LogError(
                `RealtimeClientSessionResolver.stampRecordingStart save failed for session ${session.ID}: ${this.describeSaveFailure(session)}`,
            );
        }
        try {
            await new SqlRealtimeRecordingLedger(provider, contextUser).StampFile(session.ID, { media: 'Audio', startedAt });
        } catch (error) {
            LogError(
                `RealtimeClientSessionResolver.stampRecordingStart media stamp failed for session ${session.ID}: ` +
                    `${error instanceof Error ? error.message : String(error)}`,
            );
        }
    }

    /**
     * Persists a single transcript turn as a `Conversation Detail` stamped with the session's
     * conversation, the mapped role, the turn text, the session id, and the owning user.
     *
     * @returns The boolean save result. On failure it logs the session, the write user and the
     * reason from {@link describeSaveFailure}.
     */
    private async persistTranscriptTurn(
        session: MJAIAgentSessionEntity,
        role: string,
        text: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        utteranceStartMs?: number,
        utteranceEndMs?: number,
    ): Promise<boolean> {
        const detail = await provider.GetEntityObject<MJConversationDetailEntityExtended>(
            CONVERSATION_DETAIL_ENTITY,
            contextUser,
        );
        detail.NewRecord();
        // The agent's side of the session's transcript is written here, on the server, for the session's owner
        // (the user's side is theirs and the marker does not touch it).
        detail.MarkServerAuthoredReply();
        detail.ConversationID = session.ConversationID;
        detail.BranchID = this.sessionBranchIdOf(session);
        detail.Role = this.mapTranscriptRole(role);
        detail.Message = text;
        detail.AgentSessionID = session.ID;
        detail.UserID = contextUser.ID;
        if (typeof utteranceStartMs === 'number' && utteranceStartMs >= 0) {
            detail.UtteranceStartMs = utteranceStartMs;
        }
        if (typeof utteranceEndMs === 'number' && utteranceEndMs >= 0) {
            detail.UtteranceEndMs = utteranceEndMs;
        }

        const saved = await detail.Save();
        if (!saved) {
            LogError(
                `RealtimeClientSessionResolver.persistTranscriptTurn save failed for session ${session.ID} (write user ${contextUser.ID}): ${this.describeSaveFailure(detail)}`,
            );
        }
        return saved;
    }

    /**
     * CORRECTION persistence (the client transcript's `ReplacesPrevious` marker — e.g.
     * ElevenLabs' post-barge-in `agent_response_correction`): UPDATES the session's most
     * recently persisted turn of the same role IN PLACE with the corrected text, instead of
     * appending a near-duplicate. Falls back to a plain insert when no prior turn exists
     * (the superseded turn may have failed to persist) — a correction is never dropped.
     */
    private async replacePreviousTranscriptTurn(
        session: MJAIAgentSessionEntity,
        role: string,
        text: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        utteranceStartMs?: number,
        utteranceEndMs?: number,
    ): Promise<boolean> {
        const mappedRole = this.mapTranscriptRole(role);
        // ── WHY THE CORRECTION IS A SEPARATE CONCERN FROM THE INSERT ──
        //
        // Streaming-transcription providers (Grok) deliver ONE spoken utterance as a growing series
        // of CORRECTIONS, each replacing the last. A refused update therefore truncates a
        // candidate's answer to its opening words: measured live, a 28-second answer persisted as
        // `I` and a 114-second answer as `So I think`. The MODEL had the full audio and replied
        // coherently, so nothing looked wrong during the interview — but the evaluator scores the
        // TRANSCRIPT, and correctly refused to credit words it could not see. A real candidate was
        // scored 0.0 and Rejected for a permissions gap.
        //
        // The correction runs as the CALLER. They own the row, and the anonymous widget role now
        // carries UPDATE on `MJ: Conversation Details`; `loadOwnedActiveSession` has already proved
        // the caller owns THIS session and the filter below is pinned to its id, so the only row
        // reachable is a turn they just spoke.
        //
        // ⚠️ ELEVATING INSTEAD WAS TRIED AND IS A TRAP. `ResolveScopedAnonymousRunUser` returns
        // `UserCache.GetSystemUser()`, which on this deployment resolves to the unconfigured
        // placeholder `not.set@nowhere.com` ("Configured provisioning user not found; falling back
        // to an Owner"). That user EXISTS — it is not a missing/invalid principal — and even carries
        // full CRUD on `MJ: Conversation Details`. It is refused anyway:
        // `MJConversationDetailEntityExtended`'s owner gate accepts only the conversation's OWNER or
        // an Edit/Owner Resource Permission grantee, and the System user is neither. Measured on
        // MJ#4791 (before the core-entities fix that now records the denial): `Save()` → `false`,
        // `LatestResult` null — indistinguishable from a permission denial, and just as silent. The
        // denial itself still happens; that fix only made it stop being silent.
        const writeUser = contextUser;
        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<MJConversationDetailEntity>(
            {
                EntityName: CONVERSATION_DETAIL_ENTITY,
                ExtraFilter: `AgentSessionID='${session.ID}' AND Role='${mappedRole}'`,
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'entity_object',
            },
            writeUser,
        );
        const found = result.Success ? (result.Results?.[0] ?? null) : null;
        if (!found) {
            return this.persistTranscriptTurn(session, role, text, contextUser, provider, utteranceStartMs, utteranceEndMs);
        }
        // RE-LOAD through the provider rather than saving the RunView's object.
        //
        // `ResultType: 'entity_object'` hands back hydrated entities, but they do not carry the
        // context user the way `GetEntityObject(entity, user)` does — so `Save()` ran with no
        // principal and failed with an EMPTY message ("unknown error"), which is what an empty-message
        // failure here looked like before the re-load. The insert path beside this one has
        // always used `GetEntityObject`; this now matches it, which is also why they now succeed
        // and fail for the same reasons.
        const previous = await provider.GetEntityObject<MJConversationDetailEntityExtended>(
            CONVERSATION_DETAIL_ENTITY,
            writeUser,
        );
        previous.MarkServerAuthoredReply(); // as persistTranscriptTurn: the session's own transcript turn
        if (!(await previous.Load(found.ID))) {
            LogError(
                `RealtimeClientSessionResolver.replacePreviousTranscriptTurn could not re-load turn `
                + `${found.ID} for session ${session.ID}; the transcript keeps its shorter text.`,
            );
            return false;
        }
        previous.Message = text;
        // The correction extends the existing turn: always refresh the end boundary when provided,
        // but only set the start when it wasn't already captured on the superseded turn.
        if (typeof utteranceEndMs === 'number' && utteranceEndMs >= 0) {
            previous.UtteranceEndMs = utteranceEndMs;
        }
        if (typeof utteranceStartMs === 'number' && utteranceStartMs >= 0 && previous.UtteranceStartMs == null) {
            previous.UtteranceStartMs = utteranceStartMs;
        }
        const saved = await previous.Save();
        if (!saved) {
            // Name the CONSEQUENCE, not just the failure: a refused correction silently truncates a
            // candidate's answer to its opening words, and whoever reads this log is the only person
            // who can connect a 0.0 score to it.
            LogError(
                `RealtimeClientSessionResolver.replacePreviousTranscriptTurn save failed for session `
                + `${session.ID} — the ${mappedRole} turn keeps its PREVIOUS, shorter text and the `
                + `transcript now understates what was said: `
                + `${this.describeSaveFailure(previous)}`,
            );
        }
        return saved;
    }

    /**
     * Maps a transport-level transcript role (`'user'` / `'assistant'`) onto the
     * `Conversation Detail` entity's `Role` union (`'User'` / `'AI'`). Anything not the user is
     * treated as the assistant/AI side.
     */
    private mapTranscriptRole(role: string): 'AI' | 'Error' | 'User' {
        return role.trim().toLowerCase() === 'user' ? 'User' : 'AI';
    }

    /**
     * True when the session's conversation belongs to the caller. In client-direct mode the agent's
     * words and tool facts reach the server only from the browser, so the server can't vouch for them:
     * they are stored as the agent's reply only in the caller's own conversation (A19). In a
     * conversation shared with the caller, only the caller's own side of the session is kept.
     */
    private async callerOwnsConversation(
        session: MJAIAgentSessionEntity,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        if (!session.ConversationID) {
            return false;
        }
        const conversation = await provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', contextUser);
        const owned = (await conversation.Load(session.ConversationID)) && UUIDsEqual(conversation.UserID, contextUser.ID);
        if (!owned) {
            LogStatus(`RealtimeClientSessionResolver: session ${session.ID} relays the agent's side only into the caller's own conversation; conversation ${session.ConversationID} is not the caller's, so the agent's turn is not stored.`);
        }
        return owned;
    }

    /**
     * Persists a direct action or channel tool execution as a hidden ConversationDetail turn.
     * Stored as stable facts (Role: 'AI', HiddenToUser: true, ExternalID: callId, CompletionTime: durationMs,
     * Message: JSON-serialized tool facts) so that session review can reconstruct the action card dynamically
     * on load (Option 1) without polluting user-facing speech chat bubbles.
     *
     * Writes as the CALLER, never the elevated run user (issue #4791). Owning the session
     * (`loadOwnedActiveSession`'s gate has already run on every path here) does NOT imply owning
     * the conversation: the conversation id was client-supplied at session start. What authorizes
     * this write is the save itself, evaluated for the caller — the conversation owner gate in
     * `MJConversationDetailEntityExtended`, plus the caller's own entity permission and Create RLS
     * on `MJ: Conversation Details` (for the magic-link role that RLS scopes by the invite's
     * `ScopeResourceID`, and the role belongs to a downstream app, not MJ core). That is why
     * writing as the caller is safe even though the conversation id originated client-side.
     * Elevating to the System user would bypass RLS entirely, and the owner gate refuses it anyway
     * because the System user is not the conversation owner. Measured on MJ#4791 (before the
     * core-entities fix that now records the denial): `Save()` returned `false` with a NULL `LatestResult` and an empty
     * `ResultHistory` — indistinguishable from any other silent failure. Elevating this write is
     * what silently dropped both hidden tool-execution turns of a real magic-link session; the
     * denial itself still happens today, only its silence was fixed separately.
     * `ResolveScopedAnonymousRunUser` elevates AI-**run**-entity writes only (prompt runs, agent
     * runs, the relayed dispatch itself) — never this one.
     */
    private async persistDirectActionTurn(
        session: MJAIAgentSessionEntity,
        callId: string | undefined,
        toolName: string,
        argsJson: string | undefined | null,
        resultJson: string | undefined | null,
        durationMs: number | undefined,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        if (!(await this.callerOwnsConversation(session, contextUser, provider))) {
            return false;
        }
        try {
            const detail = await provider.GetEntityObject<MJConversationDetailEntityExtended>(
                CONVERSATION_DETAIL_ENTITY,
                contextUser,
            );
            detail.NewRecord();
            detail.MarkServerAuthoredReply(); // the tool's facts are recorded by the server, as the session's owner
            detail.ConversationID = session.ConversationID;
            detail.BranchID = this.sessionBranchIdOf(session);
            detail.Role = 'AI';
            detail.HiddenToUser = true;
            detail.AgentSessionID = session.ID;
            detail.UserID = contextUser.ID;
            if (callId) {
                detail.ExternalID = callId;
            }
            if (typeof durationMs === 'number' && durationMs >= 0) {
                detail.CompletionTime = durationMs;
            }

            let success = true;
            if (resultJson) {
                try {
                    const parsed = JSON.parse(resultJson) as { success?: boolean; error?: string };
                    if (parsed.success === false) {
                        success = false;
                    }
                } catch {
                    // Plain-text output treated as success
                }
            }
            detail.Status = success ? 'Complete' : 'Error';

            const factPayload = {
                type: 'realtime_tool_execution',
                callId: callId ?? null,
                toolName,
                argsJson: argsJson ?? null,
                resultJson: resultJson ?? null,
                success,
                durationMs: durationMs ?? 0,
            };
            detail.Message = JSON.stringify(factPayload);

            const saved = await detail.Save();
            if (!saved) {
                LogError(
                    `RealtimeClientSessionResolver.persistDirectActionTurn save failed for session ${session.ID} (tool '${toolName}', call ${callId ?? 'n/a'}, write user ${contextUser.ID}): ${this.describeSaveFailure(detail)}`,
                );
            }
            return saved;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`RealtimeClientSessionResolver.persistDirectActionTurn unexpected error for session ${session.ID}: ${message}`);
            return false;
        }
    }
}
