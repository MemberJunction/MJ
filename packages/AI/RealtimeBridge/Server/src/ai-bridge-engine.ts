import {
    IMetadataProvider,
    IStartupSink,
    UserInfo,
    LogError,
    LogStatus,
    LogStatusEx,
    RunView,
    RegisterForStartup,
    EntitySaveOptions,
} from '@memberjunction/core';
import { performance } from 'node:perf_hooks';
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { BaseSingleton, MJGlobal, EscapeSQLString } from '@memberjunction/global';
import {
    Fmp4AudioSeconds,
    InboundVideoRateOf,
    InboundVideoStreamsOf,
    IRealtimeSession,
    IsAgentParticipantIdentity,
    ReadFmp4Init,
    RealtimeMediaKind,
    RealtimeTranscript,
    UnnamedVideoSourceLabel,
    VideoSourceEndedNote,
    VideoSourceSeenNote,
    type Fmp4Init,
    type RealtimeInputFrame,
    type RealtimeVideoFrame,
} from '@memberjunction/ai';
import {
    MJAIBridgeProviderEntity,
    MJAIBridgeAgentIdentityEntity,
    MJAIBridgeProviderChannelEntity,
    MJAIAgentSessionBridgeEntity,
    MJAIAgentSessionBridgeParticipantEntity,
    MJAIAgentSessionEntity,
} from '@memberjunction/core-entities';
import {
    AIBridgeEngineBase,
    BaseRealtimeBridge,
    BaseTelephonyBridge,
    BridgeAvatarFailure,
    type BridgeConfiguration,
    BridgeMediaFrame,
    BridgeMediaTrackKind,
    BridgeParticipantInfo,
    BridgeDisconnectReason,
    BridgeVideoSourceEnd,
    RealtimeBridgeContext,
    TurnTakingPolicy,
    TurnTakingPolicyConfig,
    TurnTranscriptSegment,
    BridgeTurnMode,
    IAddressedMatcher,
    IWorthSayingScorer,
    IBridgeChannelHost,
    BridgeChannelToolDefinition,
    BridgeChannelToolResult,
    BridgeNativeSdkRegistry,
    BridgeNativeSdkBinding,
    BuildAddressedMatcher,
    ModelSideAddressedMatcher,
    ParseTurnTakingToolCall,
    IsTurnTakingTool,
    TURN_TAKING_TOOL_DEFINITIONS,
    MODEL_SIDE_TURN_TAKING_FRAMING,
    ResolvedTurnAddressingMode,
    TurnAddressingMode,
} from '@memberjunction/ai-bridge-base';
import { MultiAgentRoomCoordinator, RoomCoordinatorLimits, RoomFloorState } from './multi-agent-room-coordinator';
import { FullDuplexTurnGate, HumanSpeechDetector, OutputGateResult, OutputVerdict } from './full-duplex-turn-gate';
import { DtmfCoalescer } from './dtmf-coalescer';
import { AppendTranscriptTurn, BridgeTranscriptTurn, BuildPriorTranscript } from './bridge-prior-transcript';
import { BuildRoomRosterContextNote, DedupeRoomHumans, RoomRosterHuman } from './room-roster-context';

/**
 * Entity names — centralised so the `MJ:`-prefix convention is applied in exactly one place.
 */
const SESSION_BRIDGE_ENTITY = 'MJ: AI Agent Session Bridges';
const SESSION_BRIDGE_PARTICIPANT_ENTITY = 'MJ: AI Agent Session Bridge Participants';
/** {@link ActiveBridgeSession.LastRosterSignature} once a session has been told everyone else left. */
const ROOM_EMPTY_SIGNATURE = '[room:empty]';

/**
 * Grace window after the last human leaves a room before the bot auto-leaves. Long enough that a page
 * refresh (participant briefly drops + rejoins) does NOT kill the agent, short enough that an abandoned
 * room frees its model session + finalizes its run promptly. See {@link AIBridgeEngine.evaluateRoomOccupancy}.
 */
const ROOM_EMPTY_GRACE_MS = 15000;

/**
 * Max time a meeting agent may hold the speaking floor before the engine force-releases it — a safety
 * valve so a missed end-of-speech signal can't wedge a multi-agent room's floor closed. The normal release
 * (the agent's own final transcript) fires well within this. See {@link AIBridgeEngine.releaseRoomFloor}.
 */
const FLOOR_MAX_HOLD_MS = 20000;

/**
 * Window for collapsing duplicate transcriptions of the SAME user utterance across a room's agents. When
 * several agents transcribe the user (slightly apart), only the first dispatch within this window drives the
 * room's addressing gate; later identical-text dispatches are dropped. See {@link AIBridgeEngine.dispatchUserTurn}.
 */
const ROOM_TURN_DEDUP_MS = 2500;

/** Upper bound on the per-room diarized lookback the engine retains in memory (the moderator narrows this further). */
const ROOM_LOOKBACK_MAX_TURNS = 50;

/** Hard cap on chars stored per lookback turn (memory bound; the moderator clips again to its configured budget). */
const ROOM_LOOKBACK_MAX_CHARS = 600;

/**
 * Runaway breaker: max consecutive agent-only turns (no human between) before the engine pauses agent↔agent
 * continuation regardless of the configurable {@link RealtimeModeratorConfig.maxConsecutiveAgentOnlyTurns}
 * (which defaults to no cap). Set high — real discussions don't approach it — purely to stop a pathological loop.
 */
const ROOM_AGENT_TURN_HARD_CEILING = 30;

/**
 * Stale-session sweep thresholds (the SAME-process complement to {@link AIBridgeEngine.ReconcileOrphans},
 * which handles prior-boot orphans). A live session is reaped when it has been **idle** (no inbound
 * transcript) for longer than the idle TTL, OR has simply run past the absolute max duration — covering a
 * missed leave event, a rosterless transport with no occupancy signal, and "the bot joined a scheduled
 * meeting but nobody ever came." The reap routes through the normal stop, so the co-agent run finalizes.
 */
const SESSION_IDLE_TTL_MS = 10 * 60 * 1000; // 10 min with no transcript activity
const SESSION_MAX_DURATION_MS = 4 * 60 * 60 * 1000; // 4 h absolute cap
const STALE_SWEEP_INTERVAL_MS = 60 * 1000; // sweep cadence when self-scheduled

/**
 * How often a live session's `MJ: AI Agent Sessions.LastActiveAt` is refreshed. The host session janitor closes any
 * session idle past its threshold (15 min by default); a phone call that never touches the row would be closed
 * mid-call, finalizing its run while the caller is still talking. Well under that threshold.
 */
const SESSION_HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000;

/** How often prior-boot orphans are reconciled after the one-off pass at startup. */
const ORPHAN_RECONCILE_INTERVAL_MS = 10 * 60 * 1000;

/** How many times a dropped model session is re-opened before the call is ended. Never a loop. */
export const MAX_MODEL_RECOVERY_ATTEMPTS = 1;

/**
 * Hard-max failsafe timeout (ms) for inbound audio suppression during an initial greeting when
 * `MaxDurationMs` is omitted — bounds suppression so a stalled or dropped greeting never leaves
 * inbound audio muted indefinitely.
 */
export const DEFAULT_GREETING_SUPPRESSION_MAX_MS = 15_000;

/**
 * Default timeout (ms) spent waiting on `IRealtimeSession.WaitForReady` before triggering or
 * re-triggering the initial greeting.
 */
export const DEFAULT_GREETING_READY_TIMEOUT_MS = 10_000;

/**
 * Default upper bound on queued inbound audio frames when `SuppressInboundAudioDuringGreeting`
 * runs in `'buffer'` mode — protects memory against prolonged greeting stalls via FIFO eviction.
 */
export const DEFAULT_GREETING_BUFFER_MAX_FRAMES = 500;

/** Said to the caller, at the carrier, when the model session is lost and cannot be recovered. */
const MODEL_LOSS_CALLER_MESSAGE =
    'We are sorry, we are having technical difficulties and cannot continue this call. Please try again later. Goodbye.';

const AGENT_SESSION_ENTITY = 'MJ: AI Agent Sessions';

/** Context note injected into a re-gated agent so it knows it's now in a meeting (its prompt predates it). */
const MEETING_REGATE_CONTEXT_NOTE =
    'You are now in a multi-party meeting with other people and agents. Stop responding to everything you ' +
    'hear — listen, and speak only when you are addressed by name or the conversation clearly needs your ' +
    'expertise. Never talk over others, and keep your replies brief.';

/**
 * Finalizes the co-agent observability run(s) for an agent session when a bridge is torn down WITHOUT a
 * live in-memory session — a prior-boot orphan or a cross-host reap, where the agent layer's `Close()`-wrapped
 * finalizer can't run, so the co-agent `AIAgentRun` would otherwise dangle in `Running` forever. The agent
 * layer registers it via {@link AIBridgeEngine.SetSessionRunFinalizer} at startup (it lives in
 * `@memberjunction/ai-agents`, not reachable from this package). **Idempotent**: for a clean same-process
 * teardown the run is already `Completed`, so this is a harmless no-op.
 */
export type BridgeSessionRunFinalizer = (
    agentSessionID: string,
    success: boolean,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
) => Promise<void>;

/**
 * One final transcript line from a room's **scribe** session (the single elected per-room writer). The
 * engine knows the room topology + owns the transcript tap; the SINK owns *where* it persists (e.g. an
 * `MJ: Conversations` "Meeting Room" + `MJ: Conversation Details`). Keeping the Conversations/app specifics
 * out of the engine — the engine only emits these neutral lines. See `plans/realtime/...followups.md` §5.
 */
export interface BridgeTranscriptLine {
    /** The room grouping (driver `ExternalConnectionId`) — one room = one unified transcript. */
    RoomKey: string;
    /** The scribe's agent-session id (stamped on the scribe's OWN speech lines). */
    AgentSessionID: string;
    /** The scribe's agent id, when known (attribution for its own speech). */
    AgentID?: string;
    /** `true` for the scribe's OWN speech (`assistant`), `false` for anything it heard (`user`). */
    IsAgentSpeech: boolean;
    /** The speaker's participant id — the scribe's own bot id for its speech; absent for heard speech. */
    SpeakerParticipantID?: string;
    /** The final transcript text for the turn. */
    Text: string;
    /** When true, this final line refines/replaces the previous persisted row for this speaker role. */
    ReplacesPrevious?: boolean;
    /** When true, this represents model-authored internal thought and MUST NOT be persisted. */
    IsThought?: boolean;
    /** `'normal'` conversation speech or `'narration'` progress updates. */
    Kind?: 'normal' | 'narration';
    /** Epoch-ms start timestamp of the utterance. */
    UtteranceStartMs?: number;
    /** Epoch-ms end timestamp of the utterance. */
    UtteranceEndMs?: number;
}

/**
 * Registered by the app layer to persist the unified room transcript. The engine calls it for each FINAL
 * transcript line from a room's scribe, passing the scribe session's `contextUser` + `provider` so the sink
 * can write entities under the right identity. Bound once at startup (see `AIBridgeEngine.SetTranscriptSink`).
 */
export type BridgeTranscriptSink = (
    line: BridgeTranscriptLine,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
) => void | Promise<void>;

/** One diarized turn in the moderator's lookback window (oldest→newest). */
export interface ModeratorLookbackTurn {
    /** Display name of who spoke (agent name or participant label). */
    Speaker: string;
    /** Whether the speaker was an agent (vs a human participant). */
    IsAgent: boolean;
    /** The agent's id when {@link ModeratorLookbackTurn.IsAgent}. */
    AgentID?: string;
    /** What was said (engine stores a memory-bounded copy; the moderator clips further per its config). */
    Text: string;
}

/** One agent eligible to speak in a room, as the turn moderator sees it. */
export interface ModeratorRosterAgent {
    /** The bridge's `AIAgentSession` id — the stable identifier the moderator returns to route a turn. */
    AgentSessionID: string;
    /** The co-agent's `MJ: AI Agents` id (the generic Realtime voice agent). */
    AgentID?: string;
    /** The TARGET agent this co-agent voices (the role/identity the user hears), when distinct from {@link ModeratorRosterAgent.AgentID}. */
    TargetAgentID?: string;
    /** Names/aliases the agent answers to. */
    Names: string[];
    /** Short role/description for relevance judgement (the moderator plugin resolves the live value from the agent). */
    Role?: string;
    /** Participation style — `'addressed-only'` agents are routed only on a direct address (resolved live by the plugin). */
    Mode: 'proactive' | 'addressed-only';
}

/**
 * The context handed to the room {@link TurnModerator} for ONE decision: the roster, the recent diarized
 * lookback (incl. the triggering turn), and the bookkeeping the moderator needs to honor progress/observability.
 */
export interface TurnModeratorContext {
    /** The external room key. */
    RoomKey: string;
    /** Every agent currently in the room. */
    Roster: ModeratorRosterAgent[];
    /** Recent diarized turns oldest→newest (the engine's bounded buffer; the moderator narrows per its config). */
    Lookback: ModeratorLookbackTurn[];
    /** The turn that triggered this decision (also the last element of {@link TurnModeratorContext.Lookback}). */
    LatestTurn: ModeratorLookbackTurn;
    /** Consecutive agent-only turns since the last human turn (for the optional ping-pong backstop). */
    ConsecutiveAgentOnlyTurns: number;
    /** A representative co-agent run id to tie the moderator prompt run to (observability). */
    AgentRunID?: string;
    /** The representative (scribe) bridge's `AIAgentSession` id — the plugin uses it to resolve the co-agent run id for observability when {@link TurnModeratorContext.AgentRunID} is absent. */
    RepAgentSessionID?: string;
    /** The context user + provider for the moderator's own metadata/prompt operations. */
    ContextUser?: UserInfo;
    Provider?: IMetadataProvider;
}

/**
 * The room turn **moderator** — injected (like the transcript sink / run finalizer) so the engine stays
 * framework-agnostic. Given one turn's context, it returns the **ordered** `AgentSessionID`s that should
 * speak next (empty = nobody; the room goes quiet / hands back to the human). The engine triggers them
 * **serially** via the floor. The agent-layer implementation is a fast LLM prompt run; see
 * `@memberjunction/ai-agents` `RealtimeTurnModerator`. When no moderator is set the engine falls back to the
 * per-agent addressed matchers.
 */
export type TurnModerator = (ctx: TurnModeratorContext) => Promise<string[]>;

/** What follows an instance's prefix in a `HostInstanceID`: a process id, then a boot id. */
const PID_AND_BOOT_ID = /^\d+:[^:]+$/;

/**
 * The identity of the server instance that hosts this engine, and of its current boot. The engine stamps
 * {@link IHostInstanceIdentity.GetHostInstanceID} into the `HostInstanceID` of every `MJ: AI Agent Session Bridges`
 * row it creates, and its orphan reconcile ({@link AIBridgeEngine.ReconcileOrphans}) closes the rows that
 * {@link IHostInstanceIdentity.IsPriorBoot} says an earlier boot of this instance left.
 *
 * An instance must be something only one live process can be at a time, so that a row stamped by another boot of it
 * was left by a process that has ended. MJServer's instance is a host and the port it serves on; it injects the
 * identity its `MJ: AI Agent Sessions` rows carry (`hostname:port:pid:bootId`). The identity is **injected**
 * ({@link AIBridgeEngine.SetHostInstanceIdentity}) so this server-tier engine has no dependency on MJServer (a
 * layering inversion) and tests can supply a fixed one; a {@link DefaultHostInstanceIdentity} applies until then.
 *
 * @see `/plans/realtime/realtime-bridges-architecture.md` §10 (host affinity + janitor).
 */
export interface IHostInstanceIdentity {
    /** This boot's id, stamped into the `HostInstanceID` of the bridge rows it creates. */
    GetHostInstanceID(): string;

    /**
     * The prefix every boot of this instance stamps and no other instance's id starts with. The reconcile reads the
     * open bridge rows under it (a SQL `LIKE`), then asks {@link IHostInstanceIdentity.IsPriorBoot} about each one.
     */
    GetInstancePrefix(): string;

    /**
     * Whether a `HostInstanceID` was stamped by another boot of this instance, a process that has ended. False for
     * this boot's id, for any other instance's, and for null. The reconcile closes a row only when this is true, so
     * the check must be exact: a SQL `LIKE` reads a `_` in a host name as any character.
     *
     * @param hostInstanceID A bridge row's `HostInstanceID`.
     */
    IsPriorBoot(hostInstanceID: string | null | undefined): boolean;
}

/**
 * The {@link IHostInstanceIdentity} the engine uses until the host injects one: this process alone, on this host.
 * Its id is `hostname:pid-<pid>:<pid>:<bootId>`, the shape MJServer gives a process that serves no port, so
 * {@link DefaultHostInstanceIdentity.IsPriorBoot} matches only an earlier process that had this pid on this host,
 * which has ended. It never matches another live process's bridges. A host whose instance outlives a restart (MJServer:
 * a host and a port) injects its own identity, so that its reconcile closes what an earlier boot left.
 */
export class DefaultHostInstanceIdentity implements IHostInstanceIdentity {
    private readonly instancePrefix: string;
    private readonly instanceId: string;

    constructor() {
        this.instancePrefix = `${hostname()}:pid-${process.pid}:`;
        this.instanceId = `${this.instancePrefix}${process.pid}:${randomUUID()}`;
    }

    /** @inheritdoc */
    public GetHostInstanceID(): string {
        return this.instanceId;
    }

    /** @inheritdoc */
    public GetInstancePrefix(): string {
        return this.instancePrefix;
    }

    /** @inheritdoc */
    public IsPriorBoot(hostInstanceID: string | null | undefined): boolean {
        if (!hostInstanceID || hostInstanceID === this.instanceId) {
            return false;
        }
        const prefix = this.instancePrefix;
        return hostInstanceID.startsWith(prefix) && PID_AND_BOOT_ID.test(hostInstanceID.slice(prefix.length));
    }
}

/**
 * Parameters for {@link AIBridgeEngine.StartBridgeSession}.
 *
 * The engine does NOT construct the realtime model — the caller injects the already-open
 * {@link IRealtimeSession} (or a session factory) so the engine stays testable without a real
 * provider and so the realtime model's lifecycle stays owned by the agent/session layer above.
 */
export interface StartBridgeSessionParams {
    /** The `MJ: AI Agent Sessions` row this bridge attaches to (the session IS the existing session). */
    AgentSessionID: string;

    /** The voicing agent's `MJ: AI Agents` id — used only to attribute this agent's transcript lines. */
    AgentID?: string;

    /** The bridge provider to transport through (resolved to its `DriverClass` for ClassFactory). */
    Provider: MJAIBridgeProviderEntity;

    /**
     * The live realtime session the bridge media plane wires to. Injected (not constructed here) so
     * the engine never depends on a concrete realtime provider — the transport seam is the only
     * coupling, and it is to the {@link IRealtimeSession} interface.
     */
    RealtimeSession: IRealtimeSession;

    /**
     * The endpoint address — a meeting join URL/ID (meetings) or a phone number (telephony).
     */
    Address: string;

    /** Connection direction. Defaults to `'Outbound'`. */
    Direction?: 'Inbound' | 'Outbound';

    /** How the agent connected. Defaults to `'OnDemand'`. */
    JoinMethod?: 'InMeetingCommand' | 'InboundRoute' | 'Invite' | 'NativeInvite' | 'OnDemand' | 'Scheduled';

    /**
     * Turn-taking mode for the session. Defaults to `'Passive'` (speak only when addressed). The
     * engine builds a {@link TurnTakingPolicy} from this and {@link StartBridgeSessionParams.TurnMatcher}/
     * {@link StartBridgeSessionParams.TurnScorer}.
     */
    TurnMode?: BridgeTurnMode;

    /**
     * The addressed-matcher for Passive/Hybrid turn-taking (e.g. a {@link RegexAddressedMatcher}
     * built from the agent's name + aliases). Required for Passive/Hybrid to ever speak.
     */
    TurnMatcher?: IAddressedMatcher;

    /** The "worth saying" scorer for Active/Hybrid turn-taking. */
    TurnScorer?: IWorthSayingScorer;

    /** Optional extra turn-taking tuning (silence window, throttle, score threshold, clock). */
    TurnTuning?: Partial<Omit<TurnTakingPolicyConfig, 'Mode' | 'Matcher' | 'Scorer'>>;

    /**
     * How this session decides it was addressed. `'Auto'` (the default when set) uses the MODEL's own
     * judgement when its session reports full-duplex capability and falls back to name matching otherwise;
     * `'ModelSide'` / `'Regex'` force one. When omitted the engine keeps the legacy behaviour and uses
     * {@link StartBridgeSessionParams.TurnMatcher} as given. An explicit `TurnMatcher` is still honoured as
     * the `Regex`-side matcher (e.g. a 1:1 call's always-addressed matcher).
     */
    TurnAddressing?: TurnAddressingMode;

    /**
     * Whether this session is full-duplex. When omitted, defaults to
     * `RealtimeSession.Capabilities?.FullDuplex === true`.
     */
    FullDuplex?: boolean;

    /**
     * Whether a full-duplex model's outbound audio runs through the room floor gate in a MULTI-agent room
     * (the safety net behind the model's own turn-taking). Defaults to `true`; sessions whose model is not
     * full-duplex are never gated. Set `false` to let a full-duplex agent speak freely (debugging).
     */
    FullDuplexTurnGate?: boolean;

    /**
     * **Multi-agent meeting mode.** When `true`, the realtime model's blind auto-response was disabled at
     * session start (the agent layer set `disableAutoResponse` on the model session), so the BRIDGE is the
     * sole speech trigger: on a `Speak` turn decision the engine issues exactly one `RequestSpokenUpdate`.
     * When `false`/absent the model auto-responds and the engine must NOT also trigger (it would double-fire).
     * Must agree with what the session was opened with. See `plans/realtime/multi-agent-meeting-turn-taking.md`.
     */
    DisableAutoResponse?: boolean;

    /** Per-session bridge configuration (resolved credential refs, region, …) passed to the driver. */
    Configuration?: BridgeConfiguration;

    /**
     * Optional server-side channel-plane host (Part A — the generic channel wiring). When supplied,
     * the engine starts the session's channels through it at connect, constructs a Meeting Controls
     * channel from the driver's {@link BaseRealtimeBridge.GetMeetingControlsEventSource} (when the
     * driver contributes one), feeds the realtime session's `SendContextNote` perception sink into the
     * channel context, and surfaces the contributed server tools + executor onto the returned
     * {@link ActiveBridgeSession} so the runner-constructing layer binds them to
     * `RealtimeSessionRunner.ServerChannelTools` / `ExecuteServerChannelTool`.
     *
     * Additive and optional: `IRealtimeSession`-only callers (no channel plane) keep working untouched.
     * In production this is an adapter (in `@memberjunction/ai-agents`, which owns `RealtimeChannelServerHost`)
     * over the channel host; here the engine depends only on the {@link IBridgeChannelHost} interface so
     * it takes no heavy dependency on the agents package.
     */
    ChannelHost?: IBridgeChannelHost;

    /** The MJ user the bridge session runs as; every session is owned + audited by a user. */
    ContextUser?: UserInfo;

    /** The request-scoped metadata provider for all entity operations (multi-provider safe). */
    MetadataProvider?: IMetadataProvider;

    /**
     * Optional per-session override for binding the driver's SDK factory, applied to the resolved driver
     * just before `Connect`. When supplied it takes precedence over the {@link BridgeNativeSdkRegistry}
     * default — use it to choose a non-default binding for a provider that has more than one (e.g. Zoom's
     * RTMS receive-only binding instead of the native two-way default) or to inject a fake in a test.
     * When omitted, the engine applies the provider's registered native binding (if any).
     */
    BindSdk?: BridgeNativeSdkBinding;

    /**
     * This agent's participation style in a MULTI-agent room, surfaced to the room turn moderator:
     * `'proactive'` (default) may jump in unaddressed when judged relevant; `'addressed-only'` speaks only
     * when directly addressed. Ignored in single-agent rooms.
     */
    ParticipationMode?: 'proactive' | 'addressed-only';

    /** The names/aliases this agent answers to — the moderator's roster entry + the addressed-only fallback. */
    AgentNames?: string[];

    /** A short role/description of the voiced agent — context the moderator uses to judge relevance. */
    AgentRole?: string;

    /** The voiced agent's `MJ: AI Agent Runs` id — tied to each moderator prompt run for observability. */
    AgentRunID?: string;

    /**
     * The TARGET agent this co-agent voices (the role/identity the user hears — e.g. Sage), when distinct from
     * {@link StartBridgeSessionParams.AgentID} (the generic co-agent). The moderator resolves the agent's role
     * + per-agent `turnTaking.mode` from this agent's config.
     */
    TargetAgentID?: string;

    /**
     * Where THIS session's final transcript lines go. When set, every final line (both roles) is written through
     * it directly — no room scribe is elected and the process-wide transcript sink is bypassed. A phone call uses
     * it to write into the call's own conversation instead of a shared "Meeting Room" one.
     */
    TranscriptSink?: BridgeTranscriptSink;

    /**
     * Called when the caller/participant talks over the agent (a true barge-in). The telephony host uses it to drop
     * queued spoken progress, which is now stale. It must NOT abort delegated work: the host policy (mirroring the
     * browser runtime, `RealtimeSessionRuntime.ts` ~L1956-1963) is that the user keeps talking while delegated work
     * runs, and cancelling on speech would kill exactly the jobs they asked for. Explicit cancellation is a separate
     * act (the phone's `cancel_pending_work` tool). Must not throw; a throw is logged and swallowed.
     */
    OnBargeIn?: () => void;

    /**
     * Re-opens the model session after it drops mid-call, seeded with the conversation so far. When absent a
     * dropped model session ends the call. Called at most {@link MAX_MODEL_RECOVERY_ATTEMPTS} time(s) per session;
     * the returned session MUST use the same audio sample rates as the one it replaces.
     */
    RecoverRealtimeSession?: BridgeRealtimeSessionRecovery;

    /**
     * Re-opens the model session WITHOUT its avatar, seeded with the conversation so far, when the bridge reports it can
     * no longer show the avatar ({@link BaseRealtimeBridge.OnAvatarUnavailable}: its decoders kept failing, or the room
     * refused the video track). The replacement renders audio only, so the model stops generating video nobody sees.
     * Called at most once per session, apart from {@link RecoverRealtimeSession}'s attempts. When absent, the session goes
     * on as it is (audio still plays; the avatar's video is generated and not shown).
     */
    RecoverRealtimeSessionWithoutAvatar?: BridgeRealtimeSessionRecovery;

    /**
     * Told every time the bridge reports it can no longer show the avatar (including again after its room client
     * rejoins), so the host can mark the agent audio-only in the room on the server's authority. The bot's own token
     * cannot change its attributes. Errors are logged, never thrown into the bridge.
     */
    OnAvatarUnavailable?: (reason: BridgeAvatarFailure) => void | Promise<void>;

    /**
     * Called once at the end of {@link AIBridgeEngine.StopBridgeSession} for this session, after the bridge row is
     * terminal — the place for the host to close the rest of the session's bookkeeping (the agent session row, a
     * capacity lease). Must not throw; a throw is logged and swallowed.
     */
    OnSessionEnded?: (reason: BridgeDisconnectReason) => void | Promise<void>;

    /**
     * Domain-neutral configuration for suppressing inbound audio while the session's initial greeting
     * plays. Accepts `true` (shorthand for `{ Mode: 'drop' }` with {@link DEFAULT_GREETING_SUPPRESSION_MAX_MS})
     * or a {@link GreetingInboundSuppressionOptions} object specifying explicit `'drop'` vs `'buffer'`
     * semantics, hard-max failsafe duration, and optional greeting trigger / mid-window recovery re-trigger.
     */
    SuppressInboundAudioDuringGreeting?: boolean | GreetingInboundSuppressionOptions;

    /** Existing `AIAgentSessionBridge` row to transition in place instead of creating a new row. */
    ExistingBridgeRow?: MJAIAgentSessionBridgeEntity;

    /** Existing `AIAgentSessionBridge` row ID to load and transition in place instead of creating a new row. */
    ExistingBridgeRowID?: string;
}

/** How inbound audio frames are handled while the initial greeting suppression window is active. */
export type GreetingInboundAudioMode = 'drop' | 'buffer';

/** Reason a greeting inbound audio suppression window ended. */
export type GreetingSuppressionReleaseReason =
    | 'greeting-completed'
    | 'explicit'
    | 'failsafe'
    | 'ready-failed'
    | 'teardown';

/**
 * Context passed to {@link GreetingInboundSuppressionOptions.OnTriggerGreeting} when the engine
 * triggers the initial greeting or re-triggers it after a mid-window model recovery.
 */
export interface GreetingTriggerContext {
    /** `true` when triggered after recovering a dropped model session mid-window; `false` at initial start. */
    IsRecovery: boolean;
    /** `0` at initial start, or the 1-based recovery attempt number (`<= MAX_MODEL_RECOVERY_ATTEMPTS`). */
    Attempt: number;
}

/**
 * Domain-neutral configuration for suppressing inbound audio while a session's initial greeting
 * plays. Protects the greeting from premature VAD interruption or background noise, enforces an
 * explicit `'drop'` vs `'buffer'` policy, bounds the window with a hard-max failsafe timer, and
 * supports re-triggering the greeting on mid-window model recovery.
 */
export interface GreetingInboundSuppressionOptions {
    /**
     * Explicit inbound audio policy while the greeting suppression window is active:
     * - `'drop'` (default): discard inbound `audio-in` frames until the window releases.
     * - `'buffer'`: queue inbound `audio-in` frames (bounded by {@link MaxBufferedFrames}) and
     *   flush them in FIFO order to `IRealtimeSession.SendInput` when the window releases.
     */
    Mode?: GreetingInboundAudioMode;

    /**
     * Hard-max failsafe timeout (ms) after which suppression releases unconditionally even if no
     * greeting completion signal arrives. Defaults to {@link DEFAULT_GREETING_SUPPRESSION_MAX_MS}.
     */
    MaxDurationMs?: number;

    /**
     * Optional domain-neutral instructions used to trigger the greeting via
     * `IRealtimeSession.RequestSpokenTurn` (falling back to `RequestSpokenUpdate` when absent),
     * and to re-trigger it if the model session drops and recovers mid-window.
     */
    GreetingInstructions?: string;

    /**
     * Optional domain-neutral callback invoked once the `IRealtimeSession` is ready (`WaitForReady?`)
     * to trigger the greeting at session start and on mid-window model recovery. Takes precedence
     * over {@link GreetingInstructions} when both are provided.
     */
    OnTriggerGreeting?: (session: IRealtimeSession, context: GreetingTriggerContext) => void | Promise<void>;

    /**
     * Maximum time (ms) to await `IRealtimeSession.WaitForReady?` before triggering or re-triggering
     * the greeting. Defaults to {@link DEFAULT_GREETING_READY_TIMEOUT_MS}.
     */
    ReadyTimeoutMs?: number;

    /**
     * Maximum number of inbound audio frames retained when `Mode === 'buffer'` before evicting the
     * oldest buffered frame FIFO. Defaults to {@link DEFAULT_GREETING_BUFFER_MAX_FRAMES}.
     */
    MaxBufferedFrames?: number;
}

/** Live runtime state for {@link StartBridgeSessionParams.SuppressInboundAudioDuringGreeting}. */
export interface GreetingSuppressionState {
    /** `true` while inbound audio suppression is currently active. */
    Active: boolean;
    /** `true` once the greeting window has completed or timed out (prevents post-greeting recovery re-triggers). */
    Completed: boolean;
    /** Effective inbound audio policy (`'drop'` or `'buffer'`). */
    Mode: GreetingInboundAudioMode;
    /** Configured hard-max failsafe timeout in milliseconds. */
    MaxDurationMs: number;
    /** Configured readiness wait timeout in milliseconds. */
    ReadyTimeoutMs: number;
    /** Configured FIFO buffer cap when `Mode === 'buffer'`. */
    MaxBufferedFrames: number;
    /** Optional instructions used to trigger/re-trigger the greeting. */
    GreetingInstructions?: string;
    /** Optional callback used to trigger/re-trigger the greeting. */
    OnTriggerGreeting?: (session: IRealtimeSession, context: GreetingTriggerContext) => void | Promise<void>;
    /** Buffered inbound audio frames awaiting release (only populated when `Mode === 'buffer'`). */
    BufferedFrames: RealtimeInputFrame[];
    /** Failsafe timer handle; always cleared on release or teardown. */
    FailsafeTimer?: ReturnType<typeof setTimeout>;
    /** Cancels any pending `WaitForReady` greeting wait on release, recovery replacement, or teardown. */
    ReadyAbortController?: AbortController;
    /** Why the window was released, once {@link Active} transitions to `false`. */
    ReleaseReason?: GreetingSuppressionReleaseReason;
}

/** What {@link StartBridgeSessionParams.RecoverRealtimeSession} is told about the loss it is recovering from. */
export interface BridgeRealtimeSessionRecoveryRequest {
    /** Role-tagged transcript of the conversation so far, ready to frame into the new session's prompt. */
    PriorTranscript: string;
    /** 1-based attempt number. */
    Attempt: number;
    /** Why the previous session was considered lost. */
    Reason: string;
}

/** Opens a replacement realtime model session after the current one was lost. */
export type BridgeRealtimeSessionRecovery = (request: BridgeRealtimeSessionRecoveryRequest) => Promise<IRealtimeSession>;

/**
 * Executes the turn-taking host tools for one session. Structurally the agents layer's
 * `BridgeLocalToolHandler` (declared here so the engine takes no dependency on `@memberjunction/ai-agents`):
 * the layer that owns the model session passes it to its runtime's `SetLocalToolHandler`.
 */
export interface BridgeTurnTakingToolHandler {
    /** Whether this handler owns `toolName` (`i_am_addressed`, `yield_turn`). */
    Handles(toolName: string): boolean;
    /** Runs one call; the returned JSON string is handed back to the model. Never throws. */
    Execute(call: { ToolName: string; Arguments: string }): Promise<string>;
}

/** One agent seated in a room, as the turn-taking observability surface describes it. */
export interface RoomTurnAgentInfo {
    /** The agent's `MJ: AI Agent Sessions` id (matches the coordinator's ids in {@link RoomFloorState}). */
    AgentSessionID: string;
    /** The bridge row id (what stops/removes the agent). */
    SessionBridgeID: string;
    /** The names the agent answers to; the first is its display name. */
    Names: string[];
    /** The configured turn-taking mode. */
    TurnMode: BridgeTurnMode;
    /** How it decides it was addressed (after capability resolution). */
    Addressing: ResolvedTurnAddressingMode;
    /** Whether its model is full-duplex (its outbound audio runs through the floor gate). */
    FullDuplex: boolean;
}

/** What {@link AIBridgeEngine} builds for a session's turn-taking at connect. */
interface BuiltTurnPolicy {
    Policy: TurnTakingPolicy;
    Mode: ResolvedTurnAddressingMode;
    ModelSide?: ModelSideAddressedMatcher;
}

/** A room's live turn-taking state: the coordinator's floor state plus who is seated. See {@link AIBridgeEngine.GetRoomTurnSnapshot}. */
export interface RoomTurnSnapshot extends RoomFloorState {
    /** The agents seated in the room. */
    Agents: RoomTurnAgentInfo[];
}

/**
 * The live, in-memory handle for one running bridged session held by the engine. Carries the driver,
 * the wired realtime session, the per-session turn-taking policy, and the persisted bridge row id so
 * teardown can reach all of them.
 */
export interface ActiveBridgeSession {
    /** The `AIAgentSessionBridge` row id (the durable record). */
    SessionBridgeID: string;

    /** The `MJ: AI Agent Sessions` row id the bridge is attached to. */
    AgentSessionID: string;

    /** The voicing agent's `MJ: AI Agents` id — stamped on this agent's transcript lines for attribution. */
    AgentID?: string;

    /** The concrete driver instance transporting media. */
    Bridge: BaseRealtimeBridge;

    /** The realtime session the driver's media plane is wired to. */
    RealtimeSession: IRealtimeSession;

    /** The per-session turn-taking policy gating generation. */
    TurnPolicy: TurnTakingPolicy;

    /** How this session decides it was addressed (the mode actually in effect after capability resolution). */
    AddressingMode?: ResolvedTurnAddressingMode;

    /** The model-side addressing latch the model's `i_am_addressed` signal feeds — present only in `ModelSide` mode. */
    ModelSideMatcher?: ModelSideAddressedMatcher;

    /** Whether this session operates in full-duplex conversational mode. */
    FullDuplex: boolean;

    /** The floor gate over this full-duplex model's outbound audio (see {@link FullDuplexTurnGate}); absent for turn-based models. */
    TurnGate?: FullDuplexTurnGate;

    /** Detects human speech in inbound room audio so the room's agents yield to it; present with {@link ActiveBridgeSession.TurnGate}. */
    HumanSpeech?: HumanSpeechDetector;

    /**
     * Executes the turn-taking host tools (`i_am_addressed`, `yield_turn`) for this session. Present for
     * full-duplex / model-side sessions in a room; the layer that owns the model session binds it as its
     * local tool handler (the tool DEFINITIONS are {@link TURN_TAKING_TOOL_DEFINITIONS}).
     */
    TurnTakingToolHandler?: BridgeTurnTakingToolHandler;

    /** Whether this session has been told how to take turns in a shared room (the framing note is sent once, when the room becomes multi-agent). */
    TurnTakingAnnounced?: boolean;

    /**
     * The last room-roster context note sent to this session (model-native mode). A roster broadcast skips a session
     * whose note would be identical, so a roster event that changes nothing this agent can see sends nothing.
     */
    LastRosterSignature?: string;

    /**
     * The humans this session's driver last reported in the room (from its participant roster). Feeds the room-roster
     * context note; absent when the provider reports no roster.
     */
    KnownHumanParticipants?: Array<{ Identity: string; DisplayName: string }>;

    /**
     * Whether the model's blind auto-response is OFF for this session (multi-agent meeting). When `true`
     * the bridge is the sole speech trigger — a `Speak` decision issues one `RequestSpokenUpdate`. When
     * `false` the model auto-responds and the engine stays hands-off (forcing would double-fire).
     */
    DisableAutoResponse: boolean;

    /**
     * Whether at least one HUMAN participant has been seen in the room. Auto-leave only fires after a human
     * was present and then all humans left — so a bot that joins ahead of anyone (or a momentarily bot-only
     * roster at startup) is never reaped prematurely. Set by the occupancy check off the driver roster.
     */
    HasSeenHuman: boolean;

    /**
     * Pending grace timer started when the last human leaves. If a human rejoins within the grace window
     * (e.g. a page refresh) it is cleared; otherwise it fires {@link AIBridgeEngine.StopBridgeSession} so the
     * bot leaves the empty room and its co-agent run finalizes. Cleared on any teardown.
     */
    LeaveGraceTimer?: ReturnType<typeof setTimeout>;

    /** The room key (driver `ExternalConnectionId`) this session is in — the unified-transcript room grouping. */
    RoomKey?: string;

    /** This session's own bot participant id on the endpoint — the speaker label on its own transcript lines. */
    BotParticipantID?: string;

    /**
     * Whether THIS session is the room's transcript **scribe**. Exactly one session per room writes the
     * unified meeting transcript (its own speech + everything it hears), so a multi-agent room records one
     * copy, not N. Elected at connect (first session in the room); re-elected if the scribe leaves.
     */
    IsTranscriptScribe: boolean;

    /** Most recent advertised agent state (`initializing` | `listening` | `thinking` | `speaking` | `idle`). */
    CurrentAgentState?: 'idle' | 'initializing' | 'listening' | 'thinking' | 'speaking';

    /** Epoch timestamp captured on the first partial transcript fragment of an active utterance. */
    PendingUtteranceStartMs?: number;

    /**
     * Whether this session currently holds the room's speaking floor (multi-agent floor control). Set when
     * the engine claims the floor before triggering speech in meeting mode, cleared when the agent's own
     * final transcript lands (it finished) or on teardown. Single-agent rooms always hold trivially.
     */
    HoldsFloor: boolean;

    /**
     * Safety timer that force-releases a held floor after {@link FLOOR_MAX_HOLD_MS} in case the agent's
     * final transcript never arrives — so one agent can't wedge the room's floor closed. Cleared on a
     * normal release.
     */
    FloorReleaseTimer?: ReturnType<typeof setTimeout>;

    /** Epoch-ms when this session connected — drives the max-session-duration cap of the stale sweep. */
    ConnectedAtMs: number;

    /** Epoch-ms of the last inbound activity (transcript) — drives the idle cap of the stale sweep. */
    LastActivityMs: number;

    /**
     * The participant identity of the most-recent inbound AUDIO frame (when the provider diarizes). Used to
     * attribute a 'user' transcript to the speaker who produced it — since the model transcript itself has
     * no speaker label. Approximate (single-speaker-at-a-time); `undefined` until the first diarized frame.
     */
    LastInboundSpeaker?: string;

    /**
     * The camera and screen sources whose frames reached the current model session (`SourceID` → the label the model was
     * given). A source not in it is new to the model, which is told what it can now see before its first frame; when one
     * in it ends, the model is told, by that label, that it can no longer see it (and only about sources it actually saw).
     * Cleared when a recovered session replaces the model.
     */
    SeenVideoSources: Map<string, string>;

    /** This agent's participation style for the room moderator (`'proactive'` | `'addressed-only'`). */
    ParticipationMode: 'proactive' | 'addressed-only';

    /** The names/aliases this agent answers to (moderator roster + addressed-only fallback). */
    AgentNames: string[];

    /** A short role/description of the voiced agent (moderator relevance context). */
    AgentRole?: string;

    /** The voiced agent's `MJ: AI Agent Runs` id — tied to each moderator prompt run for observability. */
    AgentRunID?: string;

    /** The TARGET agent this co-agent voices (role/identity source for the moderator), when distinct from {@link ActiveBridgeSession.AgentID}. */
    TargetAgentID?: string;

    /** The provider row backing this session. */
    Provider: MJAIBridgeProviderEntity;

    /** The context user the session runs as (for participant upserts / teardown writes). */
    ContextUser?: UserInfo;

    /** The metadata provider bound to this session's entity operations. */
    MetadataProvider?: IMetadataProvider;

    /**
     * The server-side channel host wired for this session (Part A), or `undefined` when the caller
     * supplied none. Held so teardown can close the session's channels.
     */
    ChannelHost?: IBridgeChannelHost;

    /**
     * The server-executed tool definitions the session's channels contributed at connect (e.g. the
     * Meeting Controls facilitator tools). Empty when no channel host / no contributing channels. The
     * runner-constructing layer registers these as `RealtimeSessionRunner.ServerChannelTools`.
     */
    ServerChannelTools: BridgeChannelToolDefinition[];

    /**
     * Executes ONE server-channel tool call for this session, routed through the channel host. Bound by
     * the runner-constructing layer to `RealtimeSessionRunner.ExecuteServerChannelTool`. `undefined`
     * when no channel host was supplied. Never throws — resolves to a structured failure.
     */
    ExecuteServerChannelTool?: (toolName: string, argsJson: string) => Promise<BridgeChannelToolResult>;

    /** This session's own transcript sink (see {@link StartBridgeSessionParams.TranscriptSink}), when supplied. */
    TranscriptSink?: BridgeTranscriptSink;

    /** Barge-in hook (see {@link StartBridgeSessionParams.OnBargeIn}). */
    OnBargeIn?: () => void;

    /** Model-session recovery factory (see {@link StartBridgeSessionParams.RecoverRealtimeSession}). */
    RecoverRealtimeSession?: BridgeRealtimeSessionRecovery;

    /** The audio-only replacement factory (see {@link StartBridgeSessionParams.RecoverRealtimeSessionWithoutAvatar}). */
    RecoverRealtimeSessionWithoutAvatar?: BridgeRealtimeSessionRecovery;

    /** The host's avatar take-down listener (see {@link StartBridgeSessionParams.OnAvatarUnavailable}). */
    OnAvatarUnavailable?: (reason: BridgeAvatarFailure) => void | Promise<void>;

    /** Whether the model session was already replaced because its avatar could not be shown (once per session). */
    AvatarReplaced?: boolean;

    /**
     * The avatar stream's latest init segment, read: its audio track's timescale lets the floor gate count an avatar
     * piece's speaking time. Every stream (a turn, a resumed or replaced model session) opens with its own init.
     */
    AvatarInit?: Fmp4Init | null;

    /** End-of-session hook (see {@link StartBridgeSessionParams.OnSessionEnded}). */
    OnSessionEnded?: (reason: BridgeDisconnectReason) => void | Promise<void>;

    /** The last final transcript turns, kept so a re-opened model session can be told what was said. */
    TranscriptTail: BridgeTranscriptTurn[];

    /** How many times the model session has been re-opened (capped by {@link MAX_MODEL_RECOVERY_ATTEMPTS}). */
    ModelRecoveryAttempts: number;

    /** High-resolution timestamp (ms) when the most recent user turn completed, for transcript-to-next-audio latency telemetry. */
    LastUserSpeechEndMs?: number;

    /** Whether a model-session recovery is in flight; inbound audio is dropped meanwhile. */
    ModelRecovering: boolean;

    /** Set once the session is being torn down, so a model-loss signal during teardown is ignored. */
    Ending: boolean;

    /** Coalesces the caller's keypad presses into one note for the model (telephony only). */
    DtmfCoalescer?: DtmfCoalescer;

    /** Epoch-ms of the last write of the agent session row's `LastActiveAt`. */
    LastSessionHeartbeatMs: number;

    /** Live inbound-audio greeting suppression state when configured via {@link StartBridgeSessionParams.SuppressInboundAudioDuringGreeting}. */
    GreetingSuppression?: GreetingSuppressionState;
}

/**
 * Server-tier engine for the Realtime Bridge plane — **coordination + execution**.
 *
 * `AIBridgeEngine` **composes** {@link AIBridgeEngineBase} (the metadata-only cache of providers /
 * identities / provider-channels) rather than extending it — exactly mirroring how the server
 * `AIEngine` builds on `AIEngineBase` via containment. The base is itself a `BaseEngine` singleton
 * keyed by class name, so *inheriting* from it would make the startup manager instantiate **two**
 * separate engines (the base AND this subclass), each loading and event-subscribing its own copy of
 * the same caches. Composition keeps exactly **one** `BaseEngine` cache — {@link AIBridgeEngineBase.Instance}
 * — which this engine warms once via {@link HandleStartup} and reads through the delegating accessors
 * below. This server engine then adds everything that actually *runs* a bridged session:
 *
 * - **The transport seam** (Phase 0, the deferred unification): {@link wireTransportSeam} connects
 *   the driver's media plane to the realtime session — inbound `OnMedia` → `SendInput`, outbound
 *   `OnOutput` → `SendMedia`. This is the "no client-facing pipe" gap the realtime guide flagged;
 *   the bridge IS that pipe.
 * - **Bot-session lifecycle** — {@link StartBridgeSession} / {@link StopBridgeSession} drive the
 *   `AIAgentSessionBridge` status state machine (Pending → Connecting → Connected → Disconnected),
 *   stamp `HostInstanceID` for node affinity, and resolve the driver via the `ClassFactory`.
 * - **Participant tracking** — subscribes the driver's roster events (when supported) and upserts
 *   `AIAgentSessionBridgeParticipant` rows.
 * - **Turn-taking integration** — holds a {@link TurnTakingPolicy} per session and feeds diarized
 *   transcript segments through it, acting on the decision (Speak / PostToChat / Silent).
 * - **Janitor scaffold** — {@link ReconcileOrphans} force-closes Connected bridges left by an earlier
 *   boot of this instance (see {@link IHostInstanceIdentity}), following the `SessionJanitor` shape.
 *
 * The engine never constructs the realtime model: the {@link IRealtimeSession} is injected via
 * {@link StartBridgeSessionParams}, keeping the only coupling the transport seam itself and making
 * the whole engine unit-testable with a mock session + the {@link LoopbackBridge}.
 *
 * @see `/plans/realtime/realtime-bridges-architecture.md` §2 (layer cake), §7 (lifecycle), §10 (security/janitor).
 */
@RegisterForStartup({
    deferred: true,
    deferredDelay: 15000,
    description: 'Server-side AI Bridge Engine (realtime bridge coordination + transport seam)',
})
export class AIBridgeEngine extends BaseSingleton<AIBridgeEngine> implements IStartupSink {
    /** Registered by the agent layer; finalizes dangling co-agent runs on orphan/cross-host teardown. */
    private runFinalizer?: BridgeSessionRunFinalizer;

    /** Interval handle for the self-scheduled stale-session sweep (started via {@link StartStaleSessionSweep}). */
    private staleSweepTimer?: ReturnType<typeof setInterval>;

    /** Interval handle for the periodic prior-boot orphan reconciliation (see {@link StartOrphanReconciliation}). */
    private orphanReconcileTimer?: ReturnType<typeof setInterval>;

    // Session timing thresholds (defaults from the module consts; overridable via {@link ConfigureSessionTimings}).
    private idleTtlMs = SESSION_IDLE_TTL_MS;
    private maxDurationMs = SESSION_MAX_DURATION_MS;
    private emptyGraceMs = ROOM_EMPTY_GRACE_MS;
    private floorMaxHoldMs = FLOOR_MAX_HOLD_MS;

    /** Registered by the app layer; persists the unified per-room transcript from the elected scribe. */
    private transcriptSink?: BridgeTranscriptSink;

    /** roomKey (lowercased) → the bridge id of that room's current transcript scribe. Election dedup. */
    private readonly roomScribes = new Map<string, string>();
    /**
     * Diagnostic: the bridges (by `SessionBridgeID`) that have logged their first inbound media frame. An ending bridge
     * adds no id, and {@link StopBridgeSession} drops its id, so a long-running host keeps only its live bridges.
     */
    private readonly diagInbound = new Set<string>();
    /** Diagnostic: the bridges that have logged the agent's first outbound audio, kept the same way as {@link diagInbound}. */
    private readonly diagOutbound = new Set<string>();
    /** In-memory registry of bridged sessions this process currently hosts, keyed by bridge id (lowercased). */
    private activeSessions = new Map<string, ActiveBridgeSession>();

    /** In-flight teardown promises keyed by bridge id (lowercased) so concurrent stops deduplicate cleanly. */
    private stoppingSessions = new Map<string, Promise<boolean>>();

    /** Per-room, per-utterance-text last-dispatch timestamps — collapses duplicate transcriptions (see {@link ROOM_TURN_DEDUP_MS}). */
    private recentRoomTurnDispatch = new Map<string, number>();

    /** Optional injected room turn moderator (LLM router). When set, multi-agent rooms use it instead of per-agent matchers. */
    private turnModerator?: TurnModerator;

    /** Per-room rolling diarized lookback the moderator reads. Bounded to {@link ROOM_LOOKBACK_MAX_TURNS}. */
    private roomLookback = new Map<string, ModeratorLookbackTurn[]>();

    /** Per-room ordered queue of `AgentSessionID`s the moderator decided should speak, drained serially via the floor. */
    private roomSpeakerQueue = new Map<string, string[]>();

    /** Per-room count of consecutive agent-only turns since the last human turn (optional ping-pong backstop). */
    private roomConsecutiveAgentTurns = new Map<string, number>();

    /** Per-room active moderator call token — ensures exclusive moderator execution and owner-only unlock. */
    private roomModeratorBusy = new Map<string, number>();

    /** Monotonic counter generating unique per-call tokens for {@link roomModeratorBusy}. */
    private nextModeratorToken = 0;

    /** Per-room monotonic epoch incremented on barge-in and teardown to invalidate in-flight moderator calls. */
    private roomModeratorEpoch = new Map<string, number>();

    /** Per-room latest turn that arrived while the moderator was busy — run once the in-flight call finishes (no turn lost). */
    private roomPendingTurn = new Map<string, ModeratorLookbackTurn>();

    /** Host-instance identity provider; injected by the host application or defaulted for standalone use. */
    private hostIdentity: IHostInstanceIdentity = new DefaultHostInstanceIdentity();

    /**
     * Coordinates speaking discipline when MULTIPLE agent bridge sessions share one room (§4c —
     * "1+ agents in a shared room"). Single-agent sessions never touch it; it is engaged only via the
     * additive {@link RegisterRoomParticipant} / {@link UnregisterRoomParticipant} hooks, so the default
     * single-agent path is wholly unaffected.
     */
    private readonly roomCoordinator = new MultiAgentRoomCoordinator();

    /**
     * The singleton accessor. Keyed by THIS class's name in the Global Object Store (via
     * {@link BaseSingleton}), distinct from {@link AIBridgeEngineBase.Instance} — which this engine
     * composes rather than inherits.
     */
    public static get Instance(): AIBridgeEngine {
        return super.getInstance<AIBridgeEngine>();
    }

    // ──────────────────────────────────────────────────────────────────────────────
    // Composed base — the ONE BaseEngine cache. All metadata is read through this.
    // ──────────────────────────────────────────────────────────────────────────────

    /**
     * The single underlying {@link AIBridgeEngineBase} instance whose `BaseEngine` cache holds the
     * bridge registry (providers / identities / provider-channels). Composed (not inherited) so the
     * startup manager warms exactly one cache. All metadata reads on this engine delegate here.
     */
    protected get Base(): AIBridgeEngineBase {
        return AIBridgeEngineBase.Instance;
    }

    /**
     * Deferred-startup entry point (per {@link IStartupSink}). Warms the ONE composed base cache by
     * delegating to {@link AIBridgeEngineBase.Config}; mirrors `AIEngine.HandleStartup`. No double
     * load — there is only the base's cache to warm. Then starts the same-process stale-session sweep.
     *
     * It does not start the orphan reconcile. The host starts that ({@link StartOrphanReconciliation}) once it owns
     * its instance: the deferred startup can run before MJServer listens on its port, while another live MJAPI may
     * still hold that port, and a reconcile then would close that MJAPI's bridges as this instance's orphans.
     *
     * @param contextUser The boot/system user context.
     * @param provider Optional metadata provider override (multi-provider scenarios).
     */
    public async HandleStartup(contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        await this.Config(false, contextUser, provider);
        // Begin reaping stale live sessions (idle / over-duration) — the same-process backstop to the
        // occupancy auto-leave + the prior-boot orphan reconcile. Idempotent.
        this.StartStaleSessionSweep();
    }

    /**
     * Loads (or refreshes) the composed base's bridge metadata cache. Delegates to
     * {@link AIBridgeEngineBase.Config} so the warming path matches `AIEngine`'s shape and there is
     * never a second cache to load. Idempotent — a no-op when already loaded unless `forceRefresh`.
     *
     * @param forceRefresh When `true`, reloads even if already loaded.
     * @param contextUser Required server-side for proper data isolation.
     * @param provider Optional explicit metadata provider (multi-provider scenarios).
     */
    public async Config(
        forceRefresh?: boolean,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<void> {
        await this.Base.Config(forceRefresh, contextUser, provider);
    }

    /** Returns `true` once the composed base cache is loaded. */
    public get Loaded(): boolean {
        return this.Base.Loaded;
    }

    // ── Delegated metadata surface (reads the ONE base cache) ──────────────────────

    /** All cached `MJ: AI Bridge Providers` rows. @see AIBridgeEngineBase.Providers */
    public get Providers(): MJAIBridgeProviderEntity[] {
        return this.Base.Providers;
    }

    /** All cached `MJ: AI Bridge Agent Identities` rows. @see AIBridgeEngineBase.AgentIdentities */
    public get AgentIdentities(): MJAIBridgeAgentIdentityEntity[] {
        return this.Base.AgentIdentities;
    }

    /** All cached `MJ: AI Bridge Provider Channels` rows. @see AIBridgeEngineBase.ProviderChannels */
    public get ProviderChannels(): MJAIBridgeProviderChannelEntity[] {
        return this.Base.ProviderChannels;
    }

    /** Resolves a provider by display name. @see AIBridgeEngineBase.ProviderByName */
    public ProviderByName(name: string): MJAIBridgeProviderEntity | undefined {
        return this.Base.ProviderByName(name);
    }

    /** Resolves a provider by `DriverClass`. @see AIBridgeEngineBase.ProviderByDriverClass */
    public ProviderByDriverClass(driverClass: string): MJAIBridgeProviderEntity | undefined {
        return this.Base.ProviderByDriverClass(driverClass);
    }

    /** Resolves an agent identity by its address value. @see AIBridgeEngineBase.IdentityByValue */
    public IdentityByValue(identityValue: string, providerId?: string): MJAIBridgeAgentIdentityEntity | undefined {
        return this.Base.IdentityByValue(identityValue, providerId);
    }

    /**
     * Registers the {@link BridgeSessionRunFinalizer} this engine calls when a bridge is marked disconnected
     * without a live in-memory session (orphan/cross-host reap) — so the co-agent run finalizes there too,
     * not only on the same-process `Close()` path. Bound once at startup by the agent layer. Idempotent.
     *
     * @param finalizer The finalizer (from `@memberjunction/ai-agents`).
     */
    public SetSessionRunFinalizer(finalizer: BridgeSessionRunFinalizer): void {
        this.runFinalizer = finalizer;
    }

    /**
     * Overrides the session timing thresholds (the idle/max-duration sweep caps, the empty-room auto-leave
     * grace, and the floor max-hold). Any omitted value keeps its default. Call once at startup to tune for a
     * deployment (e.g. shorter idle TTL for a high-churn telephony host).
     *
     * @param timings The thresholds to override (ms).
     */
    public ConfigureSessionTimings(timings: { IdleTtlMs?: number; MaxDurationMs?: number; EmptyGraceMs?: number; FloorMaxHoldMs?: number }): void {
        if (timings.IdleTtlMs != null) { this.idleTtlMs = timings.IdleTtlMs; }
        if (timings.MaxDurationMs != null) { this.maxDurationMs = timings.MaxDurationMs; }
        if (timings.EmptyGraceMs != null) { this.emptyGraceMs = timings.EmptyGraceMs; }
        if (timings.FloorMaxHoldMs != null) { this.floorMaxHoldMs = timings.FloorMaxHoldMs; }
    }

    /**
     * Registers the {@link BridgeTranscriptSink} that persists the unified per-room transcript. The engine
     * elects one scribe per room and feeds its final transcript lines here; the sink owns *where* they land
     * (e.g. an `MJ: Conversations` "Meeting Room"). Bound once at startup by the app layer. Without it, no
     * transcript is persisted (the engine still elects a scribe but emits nothing).
     *
     * @param sink The transcript sink (from the app layer).
     */
    public SetTranscriptSink(sink: BridgeTranscriptSink): void {
        this.transcriptSink = sink;
    }

    /**
     * Injects the room turn {@link TurnModerator} (the LLM router). When set, a MULTI-agent room routes each
     * turn through it (who speaks next, serialized via the floor) instead of evaluating per-agent matchers.
     * Single-agent rooms and the no-moderator case are unaffected (they keep using the matcher path).
     *
     * @param moderator The moderator function, or `undefined` to clear it.
     */
    public SetTurnModerator(moderator: TurnModerator | undefined): void {
        this.turnModerator = moderator;
    }

    /** Returns the active identities for an agent. @see AIBridgeEngineBase.IdentitiesForAgent */
    public IdentitiesForAgent(agentId: string, providerId?: string): MJAIBridgeAgentIdentityEntity[] {
        return this.Base.IdentitiesForAgent(agentId, providerId);
    }

    /** Returns a provider's channels ordered by sequence. @see AIBridgeEngineBase.ChannelsForProvider */
    public ChannelsForProvider(providerId: string): MJAIBridgeProviderChannelEntity[] {
        return this.Base.ChannelsForProvider(providerId);
    }

    /** Returns a provider's auto-attach (default) channels. @see AIBridgeEngineBase.DefaultChannelsForProvider */
    public DefaultChannelsForProvider(providerId: string): MJAIBridgeProviderChannelEntity[] {
        return this.Base.DefaultChannelsForProvider(providerId);
    }

    /**
     * Injects the identity of the server instance hosting this engine ({@link IHostInstanceIdentity}): the engine
     * stamps it into every bridge row it creates and reconciles orphans by it. Call it once at boot, before anything
     * can start a bridge. MJServer's `Serve` passes the identity its agent-session rows carry, right after it sets its
     * port. Until then the engine uses a {@link DefaultHostInstanceIdentity}.
     *
     * @param identity The identity to use.
     */
    public SetHostInstanceIdentity(identity: IHostInstanceIdentity): void {
        this.hostIdentity = identity;
    }

    /**
     * The bridged sessions this process currently hosts (read-only snapshot).
     */
    public get ActiveSessions(): ReadonlyArray<ActiveBridgeSession> {
        return Array.from(this.activeSessions.values());
    }

    // ──────────────────────────────────────────────────────────────────────────────
    // Multi-party — shared-room coordination (§4c). Additive; single-agent unaffected.
    // ──────────────────────────────────────────────────────────────────────────────

    /**
     * The {@link MultiAgentRoomCoordinator} this engine uses for inter-agent floor arbitration when
     * multiple agent bridge sessions share one room. Exposed so the runner-constructing layer can run
     * `CanTakeFloor` / `TakeFloor` / `ReleaseFloor` around an agent's generation in a multi-agent room.
     */
    public get RoomCoordinator(): MultiAgentRoomCoordinator {
        return this.roomCoordinator;
    }

    /**
     * Ties a bridge session into the multi-agent room coordinator when it joins a SHARED room (§4c). Call
     * this for an agent session whose bridge connects into a room that other agent sessions may also
     * inhabit — keyed by the shared external room id (the driver's `ExternalConnectionID` / the
     * ConversationID). Once 2+ agents are registered on the same room, floor arbitration keeps exactly one
     * agent speaking at a time across agents; combined with passive turn-taking, two agents are loop-safe.
     *
     * **Additive and opt-in.** A normal single-agent bridge never calls this and is wholly unaffected —
     * the coordinator only matters once two sessions name the same room. Designating `isFacilitator`
     * marks the agent (typically the one running the Meeting Controls channel) as the room's arbiter,
     * which may override the floor to call on a specific agent.
     *
     * @param roomId The shared external room id all co-located agents key on.
     * @param agentSessionId The agent session joining the room.
     * @param isFacilitator Whether this agent is the room's facilitator (may override the floor).
     */
    public RegisterRoomParticipant(roomId: string, agentSessionId: string, isFacilitator = false): void {
        this.roomCoordinator.RegisterRoomParticipant(roomId, agentSessionId, isFacilitator);
        LogStatus(
            `[AIBridgeEngine] Agent session ${agentSessionId} registered in shared room ${roomId}` +
                `${isFacilitator ? ' (facilitator)' : ''}; multi-agent=${this.roomCoordinator.IsMultiAgentRoom(roomId)}.`,
        );
    }

    /**
     * Removes a bridge session from the multi-agent room coordinator (its bridge stopped / it left the
     * room). Releases the floor if the leaving agent held it and clears the facilitator slot if it was
     * the facilitator. Safe to call unconditionally on teardown — a no-op for sessions that were never
     * registered as room participants.
     *
     * @param roomId The shared room the agent is leaving.
     * @param agentSessionId The agent session leaving.
     */
    public UnregisterRoomParticipant(roomId: string, agentSessionId: string): void {
        this.roomCoordinator.UnregisterRoomParticipant(roomId, agentSessionId);
    }

    // ──────────────────────────────────────────────────────────────────────────────
    // Lifecycle — start / stop a bridged session.
    // ──────────────────────────────────────────────────────────────────────────────

    /**
     * Starts a bridged session: resolves + connects the driver, drives the bridge row through its
     * status state machine, and **wires the transport seam** between the driver and the injected
     * realtime session.
     *
     * Flow (mirrors the §7 state machine):
     * 1. Create the `AIAgentSessionBridge` row as `Pending`, stamped with this host.
     * 2. Resolve the driver via `ClassFactory.CreateInstance(BaseRealtimeBridge, provider.DriverClass)`.
     * 3. Transition to `Connecting`, build the {@link RealtimeBridgeContext}, call `driver.Connect`.
     * 4. On success: persist the platform handles, transition to `Connected`, wire the transport seam,
     *    wire participant tracking + turn-taking, register the live session.
     * 5. On failure: disconnect a connected driver, transition to `Failed` and rethrow. The caller closes the
     *    {@link IRealtimeSession} of a failed start.
     *
     * @param params The session parameters (including the injected {@link IRealtimeSession}).
     * @returns The live {@link ActiveBridgeSession} handle.
     * @throws When the driver cannot be resolved or `Connect` fails (the row is stamped `Failed`).
     */
    public async StartBridgeSession(params: StartBridgeSessionParams): Promise<ActiveBridgeSession> {
        const greetingConfig = this.normalizeGreetingSuppressionOptions(params.SuppressInboundAudioDuringGreeting);
        const fullDuplex = params.FullDuplex ?? params.RealtimeSession.Capabilities?.FullDuplex === true;
        const turn = this.buildTurnPolicy(params, fullDuplex);
        const bridgeRow = await this.resolveOrCreateBridgeRow(params, turn.Mode);
        const sessionKey = bridgeRow.ID.toLowerCase();
        let active: ActiveBridgeSession | undefined;
        let connectedDriver: BaseRealtimeBridge | undefined;

        try {
            const driver = this.resolveDriver(params.Provider);
            this.bindDriverSdk(params, driver);
            await this.transitionStatus(bridgeRow, 'Connecting', params);
            const ctx = this.buildBridgeContext(params);
            const result = await driver.Connect(ctx);
            connectedDriver = driver;

            bridgeRow.ExternalConnectionID = result.ExternalConnectionId;
            bridgeRow.BotParticipantID = result.BotParticipantId;
            bridgeRow.ConnectedAt = new Date();
            await this.transitionStatus(bridgeRow, 'Connected', params);

            active = {
                SessionBridgeID: bridgeRow.ID,
                AgentSessionID: params.AgentSessionID,
                AgentID: params.AgentID,
                Bridge: driver,
                RealtimeSession: params.RealtimeSession,
                TurnPolicy: turn.Policy,
                AddressingMode: turn.Mode,
                ModelSideMatcher: turn.ModelSide,
                FullDuplex: fullDuplex,
                DisableAutoResponse: params.DisableAutoResponse === true,
                HasSeenHuman: false,
                RoomKey: result.ExternalConnectionId,
                BotParticipantID: result.BotParticipantId,
                IsTranscriptScribe: false,
                HoldsFloor: false,
                ConnectedAtMs: Date.now(),
                LastActivityMs: Date.now(),
                ParticipationMode: params.ParticipationMode ?? 'proactive',
                AgentNames: params.AgentNames ?? [],
                AgentRole: params.AgentRole,
                AgentRunID: params.AgentRunID,
                TargetAgentID: params.TargetAgentID,
                Provider: params.Provider,
                ContextUser: params.ContextUser,
                MetadataProvider: params.MetadataProvider,
                ChannelHost: params.ChannelHost,
                ServerChannelTools: [],
                TranscriptSink: params.TranscriptSink,
                OnBargeIn: params.OnBargeIn,
                RecoverRealtimeSession: params.RecoverRealtimeSession,
                RecoverRealtimeSessionWithoutAvatar: params.RecoverRealtimeSessionWithoutAvatar,
                OnAvatarUnavailable: params.OnAvatarUnavailable,
                OnSessionEnded: params.OnSessionEnded,
                TranscriptTail: [],
                ModelRecoveryAttempts: 0,
                ModelRecovering: false,
                Ending: false,
                LastSessionHeartbeatMs: Date.now(),
                SeenVideoSources: new Map<string, string>(),
                GreetingSuppression: greetingConfig ? this.createGreetingSuppressionState(greetingConfig) : undefined,
            };

            this.activeSessions.set(sessionKey, active);
            this.electTranscriptScribe(active);
            if (active.RoomKey) {
                this.roomCoordinator.RegisterRoomParticipant(active.RoomKey, active.AgentSessionID);
            }
            this.wireTransportSeam(active);
            this.wireParticipantTracking(active);
            this.wireTelephonyLifecycle(active);
            this.wireTurnTaking(active);
            this.wireFullDuplexTurnGate(active, params);
            await this.wireChannelPlane(active);

            if (active.Ending || !this.activeSessions.has(sessionKey)) {
                return active;
            }

            this.wireTurnTakingTools(active);
            this.announceTurnTaking(active.RoomKey);
            this.broadcastRoomRosterContext(active.RoomKey);
            if (active.GreetingSuppression?.Active) {
                this.armGreetingFailsafeTimer(active);
                await this.kickoffInitialGreeting(active);
            }
            LogStatus(`[AIBridgeEngine] Bridge session ${bridgeRow.ID} connected via ${params.Provider.Name}`);
            return active;
        } catch (err) {
            if (active && !active.Ending) {
                active.Ending = true;
                this.activeSessions.delete(sessionKey);
                await this.releaseBridge(active, 'Error');
            } else if (!active && connectedDriver) {
                await this.disconnectBridge(connectedDriver, bridgeRow.ID, 'Error');
            }
            // A row another host claimed is that host's to update.
            if (!bridgeRow.LatestResult?.ConcurrencyConflict) {
                await this.failBridgeRow(bridgeRow, params, err instanceof Error ? err.message : String(err));
            }
            throw err;
        }
    }

    /**
     * Stops a bridged session: disconnects the driver, tears down the wired listeners, and transitions
     * the bridge row to `Disconnected` with the supplied `CloseReason`. Idempotent — concurrent calls
     * share the in-flight teardown promise, and stopping a session this process no longer holds still
     * reconciles the durable row.
     *
     * @param sessionBridgeID The `AIAgentSessionBridge` row id to stop.
     * @param reason Why the bridge is closing (mirrors `CloseReason`).
     * @param contextUser Required server-side for the durable-row write when the live session is gone.
     * @param provider Required metadata provider when the live session is gone.
     * @returns `true` when the durable row reached a `Disconnected` state.
     */
    public async StopBridgeSession(
        sessionBridgeID: string,
        reason: BridgeDisconnectReason,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<boolean> {
        const key = sessionBridgeID.toLowerCase();
        const inFlight = this.stoppingSessions.get(key);
        if (inFlight) {
            return inFlight;
        }

        const active = this.activeSessions.get(key);
        if (active) {
            active.Ending = true;
            this.activeSessions.delete(key);
            this.releaseTranscriptScribe(active);
            const stopPromise = this.finishStopActiveSession(active, sessionBridgeID, reason, contextUser, provider)
                .finally(() => {
                    this.stoppingSessions.delete(key);
                });
            this.stoppingSessions.set(key, stopPromise);
            return stopPromise;
        }

        return this.markBridgeDisconnected(sessionBridgeID, reason, contextUser, provider);
    }

    /** Completes async teardown for a session already removed from {@link activeSessions}. */
    private async finishStopActiveSession(
        active: ActiveBridgeSession,
        sessionBridgeID: string,
        reason: BridgeDisconnectReason,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<boolean> {
        await Promise.resolve();
        await this.disconnectDriver(active, reason);
        this.releaseTranscriptScribe(active);
        this.broadcastRoomRosterContext(active.RoomKey);
        this.diagInbound.delete(active.SessionBridgeID);
        this.diagOutbound.delete(active.SessionBridgeID);
        const done = await this.markBridgeDisconnected(
            sessionBridgeID,
            reason,
            active.ContextUser ?? contextUser,
            active.MetadataProvider ?? provider,
        );
        await this.runSessionEndedHook(active, reason);
        return done;
    }

    /**
     * Releases an active greeting inbound-audio suppression window early (for example, when a host
     * confirms greeting playout completed via an out-of-band signal). Clears the hard-max failsafe
     * timer and flushes any buffered frames in `'buffer'` mode. Idempotent.
     *
     * @param sessionBridgeID The live bridge session ID.
     * @returns `true` if suppression was active and released; `false` otherwise.
     */
    public CompleteGreetingSuppression(sessionBridgeID: string): boolean {
        const active = this.activeSessions.get(sessionBridgeID.toLowerCase());
        if (!active?.GreetingSuppression?.Active) {
            return false;
        }
        this.releaseGreetingSuppression(active, 'explicit');
        return true;
    }

    /** Runs the host's end-of-session hook. A failure is logged — teardown bookkeeping must not be blocked by it. */
    private async runSessionEndedHook(active: ActiveBridgeSession, reason: BridgeDisconnectReason): Promise<void> {
        try {
            await active.OnSessionEnded?.(reason);
        } catch (err) {
            LogError(`[AIBridgeEngine] session-ended hook failed for bridge ${active.SessionBridgeID}: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    // ──────────────────────────────────────────────────────────────────────────────
    // THE TRANSPORT SEAM — the deferred "unified-transport track" completed here.
    // ──────────────────────────────────────────────────────────────────────────────

    /**
     * Wires the bidirectional media transport seam between a bridge driver and a realtime session —
     * the single piece of code that completes the realtime engine's deferred server-bridged media
     * transport (the guide's "`SendInput`/`OnOutput` have no client-facing pipe" gap). The bridge IS
     * that pipe.
     *
     * Two hooks, one per direction:
     * - **Inbound** (`bridge.OnMedia` → `session.SendInput`): what the agent HEARS (and, for a video model, SEES).
     *   Each inbound {@link BridgeMediaFrame} from the endpoint is unwrapped to its raw `ArrayBuffer` payload and
     *   streamed straight to the model. Camera and screen frames go only to a session that declares inbound video; the
     *   first frame of a source new to the model session is preceded by a note naming it, and the end of a source the
     *   model saw is followed by one (see {@link VideoSourceSeenNote}, {@link VideoSourceEndedNote}).
     * - **Outbound** (`session.OnOutput` → `bridge.SendMedia`): what the agent SAYS. Each model
     *   output `ArrayBuffer` is wrapped in an outbound audio {@link BridgeMediaFrame} and sent into
     *   the meeting/call.
     *
     * Audio is the first track lit up, so the outbound direction is wired as `audio-out`; video/screen
     * tracks ride the same `SendMedia` method once the model emits them.
     *
     * @param active The live bridged session whose driver and realtime session are wired together.
     */
    private wireTransportSeam(active: ActiveBridgeSession): void {
        const { Bridge } = active;
        this.wireModelSession(active);
        if (Bridge.Features.DetachedMediaPlane) {
            // Detached media plane (e.g. OpenAISipBridge): the carrier/platform terminates the media leg
            // directly with the AI provider. MJ is NOT in the media relay path.
            return;
        }

        // Inbound: endpoint media → the agent hears (and, for a video model, SEES) it. The frame's Track tags the
        // plane: a camera (`video-in`) or a shared screen (`screen-in`) reaches the model as a `video` frame. Only a
        // session that declares inbound video gets one; any other driver would read the image as audio. Always read
        // `active.RealtimeSession` — a recovered session replaces it mid-call.
        let videoDropNoted = false;
        Bridge.OnMedia((frame: BridgeMediaFrame) => {
            active.LastActivityMs = Date.now();
            // DIARIZATION: the inbound frame carries the speaking participant's identity (when the provider
            // supports it). The realtime model's transcript has no speaker label, so we remember the
            // most-recent inbound audio speaker here and attribute the next 'user' transcript to them — a
            // single-speaker-at-a-time approximation that's right for the common case. See emitTranscriptLine.
            if (frame.Track === 'audio-in' && frame.SpeakerLabel) {
                active.LastInboundSpeaker = frame.SpeakerLabel;
            }
            const kind = mediaKindOf(frame.Track);
            if (kind === 'video' && InboundVideoStreamsOf(active.RealtimeSession.Capabilities) === 0) {
                if (!videoDropNoted) {
                    videoDropNoted = true;
                    LogStatusEx({ message: `[AIBridgeEngine] ${frame.Track} frames are not sent to bridge ${active.SessionBridgeID}: its realtime session does not take inbound video.`, verboseOnly: true });
                }
                return;
            }
            const chunk = this.frameToArrayBuffer(frame);
            if (kind === 'audio' && this.handleSuppressedInboundAudio(active, frame, chunk)) {
                return;
            }
            this.observeInboundHumanSpeech(active, frame, chunk);
            if (chunk && !active.ModelRecovering) {
                if (!active.Ending && !this.diagInbound.has(active.SessionBridgeID)) {
                    this.diagInbound.add(active.SessionBridgeID);
                    LogStatusEx({ message: `[AIBridgeEngine][diag] FIRST inbound media frame reached the agent (bridge ${active.SessionBridgeID}, track=${frame.Track}). ${firstInboundFrameMeaning(frame.Track)}`, verboseOnly: true });
                }
                if (kind === 'video') {
                    this.tellModelVideoSourceSeen(active, frame);
                }
                active.RealtimeSession.SendInput({
                    Data: chunk,
                    Kind: kind,
                    MimeType: frame.MimeType,
                    TimestampMs: frame.TimestampMs,
                });
            }
        });
        Bridge.OnVideoSourceEnded((source: BridgeVideoSourceEnd) => this.tellModelVideoSourceEnded(active, source));
        Bridge.OnAvatarUnavailable((reason: BridgeAvatarFailure) => {
            void this.notifyHostAvatarUnavailable(active, reason);
            void this.replaceModelSessionWithoutAvatar(active, reason);
        });
    }

    /**
     * Tells the model what it can now see, right before the first frame of a camera or screen new to the current model
     * session: the first source, the next one after a switch, a source seen again after it ended, or a replacement
     * session's first frame. Records the source, so its end is reported. A frame without a `SourceID` is not tracked.
     * Reads `active.RealtimeSession` each time: a recovered session replaces it.
     *
     * @param active The live bridged session.
     * @param frame The camera or screen frame about to be sent.
     */
    private tellModelVideoSourceSeen(active: ActiveBridgeSession, frame: BridgeMediaFrame): void {
        if (!frame.SourceID || active.SeenVideoSources.has(frame.SourceID)) {
            return;
        }
        const label = frame.SourceLabel ?? fallbackVideoSourceLabel(frame.Track);
        active.SeenVideoSources.set(frame.SourceID, label);
        active.RealtimeSession.SendContextNote?.(VideoSourceSeenNote(label));
    }

    /**
     * Tells the model it can no longer see a camera or screen whose frames reached it (the person stopped letting agents
     * see them, left, stopped sharing or turned the camera off, or the view moved to another source), so it stops
     * describing the last frame as current. The note names the source as the model was told with its first frame, not by
     * the label the driver reports at the end: the two differ when the person was renamed in between, or had no name when
     * that first frame was read. A source the model never saw is ignored. Reads `active.RealtimeSession` each time: a
     * recovered session replaces it.
     *
     * @param active The live bridged session.
     * @param source The source that ended, as the driver reported it.
     */
    private tellModelVideoSourceEnded(active: ActiveBridgeSession, source: BridgeVideoSourceEnd): void {
        const seenLabel = active.SeenVideoSources.get(source.SourceID);
        if (seenLabel === undefined) {
            return;
        }
        active.SeenVideoSources.delete(source.SourceID);
        if (active.SeenVideoSources.size === 0) {
            active.RealtimeSession.ClearVideoLimit?.();
        }
        active.RealtimeSession.SendContextNote?.(VideoSourceEndedNote(seenLabel));
    }

    /**
     * Wires everything that hangs off the MODEL session: barge-in, the lifecycle (drop) signals, and — unless the
     * media plane is detached — the agent's outbound audio/video. Called at connect AND again for a replacement
     * session after a recovery, so every handler checks it still belongs to the active session.
     *
     * @param active The live bridged session.
     */
    private wireModelSession(active: ActiveBridgeSession): void {
        const { Bridge } = active;
        const session = active.RealtimeSession;
        // A replacement model session has seen no frames yet; the sources it sees are recorded afresh as they arrive.
        active.SeenVideoSources.clear();

        // Barge-in: on a TRUE interruption (the user speaks over the agent), the model stops generating —
        // but the driver may still hold queued outbound audio that would keep playing. Flush it so the
        // agent goes quiet immediately. Without this, interruption "doesn't work" on the bridge surface.
        session.OnInterruption(() => this.handleBargeIn(active));
        this.wireModelLifecycle(active, session);

        if (Bridge.Features.DetachedMediaPlane) {
            return;
        }

        // Outbound: the agent speaks → into the meeting/call.
        session.OnOutput((chunk: ArrayBuffer) => {
            if (active.RealtimeSession !== session) {
                return; // a stale (replaced) session
            }
            active.LastActivityMs = Date.now();
            if (active.LastUserSpeechEndMs !== undefined) {
                const latencyMs = Math.round(performance.now() - active.LastUserSpeechEndMs);
                active.LastUserSpeechEndMs = undefined;
                LogStatusEx({
                    message: `[AIBridgeEngine][telemetry] transcript-to-next-audio latency: ${latencyMs}ms (bridge ${active.SessionBridgeID})`,
                    verboseOnly: true,
                });
            }
            if (!active.Ending && !this.diagOutbound.has(active.SessionBridgeID)) {
                this.diagOutbound.add(active.SessionBridgeID);
                LogStatusEx({ message: `[AIBridgeEngine][diag] FIRST outbound audio from the agent (bridge ${active.SessionBridgeID}). The agent is SPEAKING into the room.`, verboseOnly: true });
            }
            const verdict = this.gateOutput(active, chunk.byteLength);
            if (verdict !== 'Forward') {
                if (verdict === 'Cut') {
                    Bridge.FlushOutboundMedia(); // the burst was just refused — drop audio already queued for it too
                }
                return;
            }
            const track: BridgeMediaTrackKind = 'audio-out';
            this.transitionAgentState(active, 'speaking');
            Bridge.SendMedia(track, this.arrayBufferToFrame(chunk, track));
        });

        // Outbound VIDEO: a video-capable session also emits typed frames (a live avatar's fragmented MP4, encoded
        // chunks, images). Optional: audio-only sessions don't implement OnVideoFrame, so call it null-safely. The
        // bridge driver gates the actual publish on its `VideoOut` capability.
        session.OnVideoFrame?.((frame: RealtimeVideoFrame) => this.forwardVideoFrame(active, session, frame));

        // The deprecated untyped video output, still forwarded as it was (bytes without a MIME type).
        session.OnVideoOutput?.((chunk: ArrayBuffer) => {
            if (active.RealtimeSession !== session) {
                return;
            }
            active.LastActivityMs = Date.now();
            const track: BridgeMediaTrackKind = 'video-out';
            Bridge.SendMedia(track, this.arrayBufferToFrame(chunk, track));
        });
    }

    /**
     * Sends one frame of the agent's video to the bridge on `video-out`, with its MIME type so the driver can publish it
     * (a fragmented MP4 piece as an avatar), and what the frame says about its video (see {@link frameVideoFacts}). In a
     * full-duplex multi-agent room the frame passes the floor gate first.
     */
    private forwardVideoFrame(active: ActiveBridgeSession, session: IRealtimeSession, frame: RealtimeVideoFrame): void {
        if (active.RealtimeSession !== session) {
            return; // a stale (replaced) session
        }
        active.LastActivityMs = Date.now();
        const verdict = this.gateVideoFrame(active, frame);
        if (verdict !== 'Forward') {
            if (verdict === 'Cut') {
                active.Bridge.FlushOutboundMedia(); // the burst was just refused — drop what is queued for it, voice and face
            }
            return;
        }
        active.Bridge.SendMedia('video-out', {
            Track: 'video-out',
            Bytes: frame.Data,
            MimeType: frame.MimeType,
            TimestampMs: Date.now(),
            ...frameVideoFacts(frame, active.AvatarInit),
        });
    }

    /**
     * The floor gate's verdict on one video frame. An fMP4 piece carries the voice on its audio track, so a fragment is
     * counted by its audio's duration: that is how long the agent speaks. A fragment its driver marks `Idle` (the face an
     * avatar shows between answers) counts as no speech, whatever its audio track holds; so does one with video only.
     * Neither starts a burst or takes the floor (see {@link FullDuplexTurnGate.OnOutputDuration}). An init segment
     * carries no speech: it is remembered (its audio track's timescale times the fragments) and passes. An encoded chunk
     * or an image carries no voice (that comes through `OnOutput`, which is gated) and passes.
     */
    private gateVideoFrame(active: ActiveBridgeSession, frame: RealtimeVideoFrame): OutputVerdict {
        if (frame.Kind !== 'fmp4') {
            return 'Forward';
        }
        if (frame.Piece === 'init') {
            active.AvatarInit = ReadFmp4Init(frame.Data) ?? active.AvatarInit;
            return 'Forward';
        }
        const speechSeconds = frame.Idle || !active.AvatarInit ? 0 : (Fmp4AudioSeconds(frame.Data, active.AvatarInit) ?? 0);
        return this.gateOutputDuration(active, speechSeconds * 1000);
    }

    /** A true barge-in: flush queued audio, drop stale room moderator state, free the floor, tell the host. */
    private handleBargeIn(active: ActiveBridgeSession): void {
        active.LastUserSpeechEndMs = undefined;
        if (this.diagOutbound.has(active.SessionBridgeID)) {
            LogStatusEx({ message: `[AIBridgeEngine][diag] barge-in — flushing the agent's queued audio (bridge ${active.SessionBridgeID}).`, verboseOnly: true });
        }
        active.Bridge.FlushOutboundMedia();
        // A human cut in → any moderator decision staged for the prior turn is now stale. Drop the queued
        // speakers (the human's new turn will drive a fresh decision); also free the floor this agent held.
        if (active.RoomKey) {
            if (this.isHumanSpeaker(active.LastInboundSpeaker)) {
                this.preemptForHuman(active.RoomKey); // a person cut in — every agent yields, not just this one
            }
            this.clearRoomModeratorState(active.RoomKey, false);
            if (active.HoldsFloor) {
                this.releaseRoomFloor(active);
            }
        }
        this.transitionAgentState(active, 'listening');
        this.notifyBargeIn(active);
    }

    /** Tells the host about a barge-in so it can drop now-stale narration (never delegated work). A hook failure is logged, never fatal. */
    private notifyBargeIn(active: ActiveBridgeSession): void {
        try {
            active.OnBargeIn?.();
        } catch (err) {
            LogError(`[AIBridgeEngine] barge-in hook failed for bridge ${active.SessionBridgeID}: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    /**
     * Unwraps a {@link BridgeMediaFrame} to the raw `ArrayBuffer` the realtime session consumes,
     * preferring the binary `Bytes` payload and decoding `Base64` when only that is present. Returns
     * `undefined` when the frame carries no payload (defensive — never forwards an empty frame).
     *
     * @param frame The inbound media frame.
     * @returns The raw frame bytes, or `undefined` when the frame has no payload.
     */
    private frameToArrayBuffer(frame: BridgeMediaFrame): ArrayBuffer | undefined {
        if (frame.Bytes) {
            return frame.Bytes;
        }
        if (frame.Base64) {
            return this.decodeBase64(frame.Base64);
        }
        return undefined;
    }

    /**
     * Wraps a raw model-output `ArrayBuffer` in an outbound {@link BridgeMediaFrame} on the given
     * track, using the fast binary payload path.
     *
     * @param chunk The raw output frame from the model.
     * @param track The outbound track to stamp on the frame.
     * @returns The outbound media frame.
     */
    private arrayBufferToFrame(chunk: ArrayBuffer, track: BridgeMediaTrackKind): BridgeMediaFrame {
        return { Track: track, Bytes: chunk, TimestampMs: Date.now() };
    }

    /**
     * Decodes a base64 string into an `ArrayBuffer`. Uses Node's `Buffer` when available (the
     * server tier) and falls back to `atob` otherwise so the seam stays environment-agnostic.
     *
     * @param base64 The base64-encoded payload.
     * @returns The decoded `ArrayBuffer`.
     */
    private decodeBase64(base64: string): ArrayBuffer {
        if (typeof Buffer !== 'undefined') {
            const buf = Buffer.from(base64, 'base64');
            // Copy into a fresh ArrayBuffer (Buffer.buffer is ArrayBufferLike under newer @types/node).
            const out = new Uint8Array(buf.byteLength);
            out.set(buf);
            return out.buffer;
        }
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes.buffer;
    }

    // ──────────────────────────────────────────────────────────────────────────────
    // Participant tracking.
    // ──────────────────────────────────────────────────────────────────────────────

    /**
     * Subscribes the driver's roster-change stream (when the provider supports diarization/roster)
     * and upserts `AIAgentSessionBridgeParticipant` rows on each change. Capability-gated: a driver
     * without roster support throws from `OnParticipantChange`, which is caught and treated as
     * "no participant tracking for this provider" rather than failing the session.
     *
     * @param active The live bridged session to track participants for.
     */
    private wireParticipantTracking(active: ActiveBridgeSession): void {
        if (active.Provider.SupportedFeaturesObject?.SpeakerDiarization !== true) {
            return; // provider metadata says no roster — never call the driver (defense-in-depth gate).
        }
        try {
            active.Bridge.OnParticipantChange((participants: BridgeParticipantInfo[]) => {
                void this.upsertParticipants(active, participants);
                this.onRosterParticipantsChanged(active, participants);
                // Auto-leave an emptied room: the dominant teardown path (the user just closes the tab never
                // calls StopBridgeSession), so without this the bot lingers Connected and its co-agent run
                // dangles in Running forever. Routed through the normal stop, so the run finalizes cleanly.
                this.evaluateRoomOccupancy(active, participants);
            });
        } catch (err) {
            // The driver did not actually implement roster despite the flag — log and continue.
            LogError(
                `[AIBridgeEngine] Participant tracking unavailable for bridge ${active.SessionBridgeID}: ` +
                    `${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }

    private wireTelephonyLifecycle(active: ActiveBridgeSession): void {
        if (active.Bridge instanceof BaseTelephonyBridge) {
            active.Bridge.OnCallEnded(() => {
                if (active.Ending) {
                    return;
                }
                LogStatus(`[AIBridgeEngine] Telephony call ended for bridge ${active.SessionBridgeID} — stopping bridge session.`);
                void this.StopBridgeSession(active.SessionBridgeID, 'HostEnded', active.ContextUser, active.MetadataProvider);
            });
            this.wireInboundDtmf(active, active.Bridge);
        }
    }

    /**
     * Routes the caller's keypad presses to the model as one short context note per burst ("the caller pressed
     * 1234"). Capability-gated: a provider with DTMF off throws from `OnDTMF`, which just means no keypad input.
     */
    private wireInboundDtmf(active: ActiveBridgeSession, bridge: BaseTelephonyBridge): void {
        const coalescer = new DtmfCoalescer((digits) => {
            if (!active.Ending) {
                active.RealtimeSession.SendContextNote?.(`[caller keypad] The caller pressed: ${digits}`);
            }
        });
        try {
            bridge.OnDTMF((digits) => coalescer.Push(digits));
            active.DtmfCoalescer = coalescer;
        } catch (err) {
            coalescer.Dispose();
            LogStatusEx({ message: `[AIBridgeEngine] inbound DTMF not routed for bridge ${active.SessionBridgeID}: ${err instanceof Error ? err.message : String(err)}`, verboseOnly: true });
        }
    }

    /**
     * Subscribes to the model session's fatal-error and unexpected-close signals. Either means the caller is now
     * talking to a dead line, so it starts {@link handleModelLoss}. Both can fire for one drop; the handler
     * de-duplicates.
     */
    private wireModelLifecycle(active: ActiveBridgeSession, session: IRealtimeSession): void {
        session.OnError((error) => {
            if (error.Fatal) {
                void this.handleModelLoss(active, session, `fatal session error${error.Code ? ` [${error.Code}]` : ''}: ${error.Message}`);
            }
        });
        session.OnClose?.(() => {
            void this.handleModelLoss(active, session, 'the provider closed the connection');
        });
    }

    /**
     * The model session dropped mid-call. Re-open it ONCE, seeded with what was said, and carry on; if that is not
     * possible (no recovery factory, attempts spent, the factory fails, or the replacement uses different audio
     * rates) end the call cleanly instead of leaving the caller in silence.
     */
    private async handleModelLoss(active: ActiveBridgeSession, lost: IRealtimeSession, why: string): Promise<void> {
        if (active.Ending || active.ModelRecovering || active.RealtimeSession !== lost) {
            return; // already tearing down, already recovering, or a signal from a session we replaced
        }
        LogError(`[AIBridgeEngine] model session lost for bridge ${active.SessionBridgeID}: ${why}`);
        if (!active.RecoverRealtimeSession || active.ModelRecoveryAttempts >= MAX_MODEL_RECOVERY_ATTEMPTS) {
            await this.endCallAfterModelLoss(active);
            return;
        }
        active.ModelRecovering = true;
        active.ModelRecoveryAttempts++;
        try {
            const fresh = await active.RecoverRealtimeSession({
                PriorTranscript: BuildPriorTranscript(active.TranscriptTail),
                Attempt: active.ModelRecoveryAttempts,
                Reason: why,
            });
            await this.adoptRecoveredSession(active, lost, fresh);
            if (active.GreetingSuppression?.Active && !active.Ending && active.ModelRecoveryAttempts <= MAX_MODEL_RECOVERY_ATTEMPTS) {
                void this.triggerGreetingWhenReady(active, fresh, {
                    IsRecovery: true,
                    Attempt: active.ModelRecoveryAttempts,
                });
            }
        } catch (err) {
            LogError(`[AIBridgeEngine] model session recovery failed for bridge ${active.SessionBridgeID}: ${err instanceof Error ? err.message : String(err)}`);
            active.ModelRecovering = false;
            await this.endCallAfterModelLoss(active);
        }
    }

    /** Swaps a recovered model session in for the lost one, or refuses it when it cannot carry the call's audio. */
    private async adoptRecoveredSession(active: ActiveBridgeSession, lost: IRealtimeSession, fresh: IRealtimeSession, note = `attempt ${active.ModelRecoveryAttempts}`): Promise<void> {
        const sameRates = (fresh.InputSampleRate ?? 24000) === (lost.InputSampleRate ?? 24000) && (fresh.OutputSampleRate ?? 24000) === (lost.OutputSampleRate ?? 24000);
        if (active.Ending || !sameRates) {
            await this.closeQuietly(fresh);
            throw new Error(active.Ending ? 'the call ended during recovery' : 'the replacement session uses different audio sample rates');
        }
        active.RealtimeSession = fresh;
        this.wireModelSession(active);
        this.wireTurnTaking(active);
        active.ModelRecovering = false;
        this.flushPendingGreetingBuffer(active);
        LogStatus(`[AIBridgeEngine] model session re-opened for bridge ${active.SessionBridgeID} (${note}).`);
        await this.closeQuietly(lost); // releases the dead socket and finalizes its observability run
    }

    /** Tells the host the avatar is down (see {@link StartBridgeSessionParams.OnAvatarUnavailable}); logs, never throws. */
    private async notifyHostAvatarUnavailable(active: ActiveBridgeSession, reason: BridgeAvatarFailure): Promise<void> {
        try {
            await active.OnAvatarUnavailable?.(reason);
        } catch (err) {
            LogError(`[AIBridgeEngine] the host's avatar take-down handler failed for bridge ${active.SessionBridgeID}: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    /**
     * The bridge can no longer show the agent's avatar: replace the model session, once, with one that renders no avatar
     * (through the host's {@link StartBridgeSessionParams.RecoverRealtimeSessionWithoutAvatar}), seeded with what was said,
     * so the model stops generating video nobody sees and, if the voice decoder was the one that failed, the voice comes
     * back as PCM. Inbound audio is held back while the replacement opens, as in a recovery. If it fails, the session goes
     * on as it was.
     */
    private async replaceModelSessionWithoutAvatar(active: ActiveBridgeSession, reason: BridgeAvatarFailure): Promise<void> {
        const replace = active.RecoverRealtimeSessionWithoutAvatar;
        if (active.Ending || active.ModelRecovering || active.AvatarReplaced || !replace) {
            LogStatus(`[AIBridgeEngine] bridge ${active.SessionBridgeID} lost its avatar (${reason}); its model session is not replaced${replace ? ' (busy, ending or already replaced)' : ' (the host gave no audio-only replacement)'}.`);
            return;
        }
        active.AvatarReplaced = true;
        active.ModelRecovering = true;
        const lost = active.RealtimeSession;
        LogStatus(`[AIBridgeEngine] bridge ${active.SessionBridgeID} lost its avatar (${reason}); replacing its model session with an audio-only one.`);
        try {
            const fresh = await replace({ PriorTranscript: BuildPriorTranscript(active.TranscriptTail), Attempt: 1, Reason: `the avatar could not be shown (${reason})` });
            await this.adoptRecoveredSession(active, lost, fresh, `audio only, after the avatar's ${reason}`);
        } catch (err) {
            LogError(`[AIBridgeEngine] the audio-only replacement for bridge ${active.SessionBridgeID} failed; the session goes on as it was: ${err instanceof Error ? err.message : String(err)}`);
            active.ModelRecovering = false;
        }
    }

    /** Ends a call whose model session cannot be recovered: a spoken goodbye at the carrier (telephony), then a clean stop. */
    private async endCallAfterModelLoss(active: ActiveBridgeSession): Promise<void> {
        if (active.Ending) {
            return;
        }
        active.Ending = true; // a signal that races this one must not start a second teardown
        if (active.Bridge instanceof BaseTelephonyBridge) {
            try {
                await active.Bridge.AnnounceAndEndCall(MODEL_LOSS_CALLER_MESSAGE);
            } catch (err) {
                LogError(`[AIBridgeEngine] could not announce the failure to the caller on bridge ${active.SessionBridgeID}: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        await this.StopBridgeSession(active.SessionBridgeID, 'Error', active.ContextUser, active.MetadataProvider);
    }

    /** Closes a realtime session, logging (never throwing) a provider error. */
    private async closeQuietly(session: IRealtimeSession): Promise<void> {
        try {
            await session.Close();
        } catch (err) {
            LogError(`[AIBridgeEngine] closing a realtime session failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    /**
     * Decides whether an emptied room should auto-leave. Marks {@link ActiveBridgeSession.HasSeenHuman}
     * once any human is present; when a human WAS present and the roster drops to agents-only, it arms a
     * grace timer ({@link ROOM_EMPTY_GRACE_MS}) that stops the session (so a page-refresh re-join cancels
     * it). The stop routes through {@link StopBridgeSession} → driver disconnect → realtime `Close()`, which
     * finalizes the co-agent run — so a closed tab no longer leaves a `Connected` bridge + `Running` run.
     *
     * Only providers with a roster (diarization) reach here; rosterless transports rely on the host janitor.
     *
     * @param active The live bridged session.
     * @param participants The current roster from the driver.
     */
    private evaluateRoomOccupancy(active: ActiveBridgeSession, participants: BridgeParticipantInfo[]): void {
        if (participants.length === 0 && active.Bridge.ReadinessState === 'failed') {
            if (active.LeaveGraceTimer) {
                clearTimeout(active.LeaveGraceTimer);
                active.LeaveGraceTimer = undefined;
            }
            if (!active.Ending && this.activeSessions.has(active.SessionBridgeID.toLowerCase())) {
                LogStatus(`[AIBridgeEngine] Bridge ${active.SessionBridgeID} disconnected from room; stopping session immediately.`);
                void this.StopBridgeSession(active.SessionBridgeID, 'HostEnded', active.ContextUser, active.MetadataProvider);
            }
            return;
        }
        const humanPresent = participants.some(p => !p.IsAgent);
        if (humanPresent) {
            active.HasSeenHuman = true;
            if (active.LeaveGraceTimer) {
                clearTimeout(active.LeaveGraceTimer);
                active.LeaveGraceTimer = undefined;
            }
            return;
        }
        // Agents-only roster. Never reaped unless a human was actually here first (so a bot that joins ahead
        // of anyone isn't killed), and only one countdown at a time.
        if (!active.HasSeenHuman || active.LeaveGraceTimer) {
            return;
        }
        active.LeaveGraceTimer = setTimeout(() => {
            active.LeaveGraceTimer = undefined;
            if (!active.Ending && this.activeSessions.has(active.SessionBridgeID.toLowerCase())) {
                LogStatus(`[AIBridgeEngine] All humans left bridge ${active.SessionBridgeID}; auto-leaving (grace elapsed).`);
                void this.StopBridgeSession(active.SessionBridgeID, 'HostEnded', active.ContextUser, active.MetadataProvider);
            }
        }, this.emptyGraceMs);
    }

    /**
     * Upserts the supplied participants onto the bridge as `AIAgentSessionBridgeParticipant` rows,
     * matching existing rows by `ExternalParticipantID`. Best-effort: a failed write is logged and
     * never propagates to the live media plane.
     *
     * @param active The live bridged session the participants belong to.
     * @param participants The current roster from the driver.
     */
    private async upsertParticipants(
        active: ActiveBridgeSession,
        participants: BridgeParticipantInfo[],
    ): Promise<void> {
        const provider = active.MetadataProvider;
        if (!provider) {
            return;
        }
        try {
            const existing = await this.loadParticipants(active, provider);
            for (const p of participants) {
                await this.upsertOneParticipant(active, p, existing, provider);
            }
        } catch (err) {
            LogError(
                `[AIBridgeEngine] upsertParticipants failed for bridge ${active.SessionBridgeID}: ` +
                    `${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }

    /** Loads the existing participant rows for a bridge, keyed (lowercased) by `ExternalParticipantID`. */
    private async loadParticipants(
        active: ActiveBridgeSession,
        provider: IMetadataProvider,
    ): Promise<Map<string, MJAIAgentSessionBridgeParticipantEntity>> {
        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<MJAIAgentSessionBridgeParticipantEntity>(
            {
                EntityName: SESSION_BRIDGE_PARTICIPANT_ENTITY,
                ExtraFilter: `SessionBridgeID='${active.SessionBridgeID}'`,
                ResultType: 'entity_object',
            },
            active.ContextUser,
        );
        const map = new Map<string, MJAIAgentSessionBridgeParticipantEntity>();
        if (result.Success) {
            for (const row of result.Results) {
                if (row.ExternalParticipantID) {
                    map.set(row.ExternalParticipantID.toLowerCase(), row);
                }
            }
        }
        return map;
    }

    /** Inserts a new participant row or updates the matched existing one in place. */
    private async upsertOneParticipant(
        active: ActiveBridgeSession,
        p: BridgeParticipantInfo,
        existing: Map<string, MJAIAgentSessionBridgeParticipantEntity>,
        provider: IMetadataProvider,
    ): Promise<void> {
        const key = p.ExternalId.toLowerCase();
        let row = existing.get(key);
        if (!row) {
            row = await provider.GetEntityObject<MJAIAgentSessionBridgeParticipantEntity>(
                SESSION_BRIDGE_PARTICIPANT_ENTITY,
                active.ContextUser,
            );
            row.NewRecord();
            row.SessionBridgeID = active.SessionBridgeID;
            row.ExternalParticipantID = p.ExternalId;
            row.JoinedAt = new Date();
            existing.set(key, row);
        }
        row.DisplayName = p.DisplayName ?? null;
        row.Role = p.Role;
        // Persist IsAgent ONLY for THIS bridge's own bot — the row-level invariant is "one bot per bridge".
        // In a multi-agent room the live roster (driver-side `p.IsAgent`) flags OTHER agents too (turn-taking
        // + occupancy need that), but on THIS bridge's persisted roster they are remote participants, not its
        // bot. Diarization still resolves them: each agent's OWN bridge marks itself, and the transcript
        // viewer OR-reduces IsAgent per identity across all of the room's bridges.
        row.IsAgent =
            active.BotParticipantID != null && p.ExternalId.toLowerCase() === active.BotParticipantID.toLowerCase();
        const saved = await row.Save();
        if (!saved) {
            LogError(
                `[AIBridgeEngine] participant upsert save failed: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
    }

    // ──────────────────────────────────────────────────────────────────────────────
    // Turn-taking integration.
    // ──────────────────────────────────────────────────────────────────────────────

    /**
     * Wires the session's turn-taking policy to its inbound transcript stream. Each diarized
     * transcript segment is fed to {@link TurnTakingPolicy.EvaluateTurn} and the decision is acted
     * on: `Speak` lets the realtime session take the floor (via {@link IRealtimeSession.RequestSpokenUpdate}
     * when available, else a context note), `PostToChat` is delegated to the bridge chat path
     * (currently a documented hook), and `Silent` does nothing.
     *
     * Only the realtime session's *user* transcripts drive turn-taking — assistant transcripts are
     * the agent's own speech and would otherwise self-trigger.
     *
     * @param active The live bridged session.
     */
    private wireTurnTaking(active: ActiveBridgeSession): void {
        const session = active.RealtimeSession;
        session.OnTranscript((t: RealtimeTranscript) => {
            if (active.RealtimeSession !== session) {
                return; // a stale (replaced) session
            }
            active.LastActivityMs = Date.now(); // any transcript = the session is alive (drives the idle sweep)
            if (!t.IsFinal) {
                if (active.PendingUtteranceStartMs === undefined) {
                    active.PendingUtteranceStartMs = Date.now();
                }
                return; // partials fire per-word — act only on a completed turn (and don't flood the log)
            }
            const utteranceEndMs = Date.now();
            const utteranceStartMs = active.PendingUtteranceStartMs ?? utteranceEndMs;
            active.PendingUtteranceStartMs = undefined;
            if (t.IsThought === true) {
                return; // F12: internal model thoughts are never persisted or broadcast into room conversation
            }
            LogStatusEx({ message: `[AIBridgeEngine][diag] transcript(final): role=${t.Role} text="${(t.Text ?? '').slice(0, 80)}" (bridge ${active.SessionBridgeID})`, verboseOnly: true });
            if (t.Role === 'user') {
                active.LastUserSpeechEndMs = performance.now();
            }
            if ((t.Role === 'user' || t.Role === 'assistant') && t.Kind !== 'narration') {
                AppendTranscriptTurn(active.TranscriptTail, { Role: t.Role, Text: t.Text ?? '' });
            }
            // Persist the transcript: this session's own sink, or the unified room transcript (scribe only).
            this.emitTranscriptLine(active, t, utteranceStartMs, utteranceEndMs);
            if (t.Kind !== 'narration') {
                // Record into the room's diarized lookback so the moderator (and observability) see the full thread.
                this.recordRoomTurn(active, t);
            }

            if (t.Role === 'assistant') {
                // Full-duplex gate: settle the turn first so a short acknowledgement is reclassified as a backchannel.
                active.TurnGate?.EndTurn({ Text: t.Text });
                // The agent finished its own turn → release the room floor so the next can speak. Then advance:
                // run the moderator for "who responds to this agent?" (the agent↔agent + pre-stage path) — this
                // executes while the agent's audio is still playing out, hiding the moderator latency.
                if (active.HoldsFloor) {
                    this.releaseRoomFloor(active);
                }
                this.transitionAgentState(active, 'listening');
                if (active.GreetingSuppression?.Active) {
                    this.releaseGreetingSuppression(active, 'greeting-completed');
                }
                this.onAgentTurnCompleted(active, t.Text ?? '');
                return;
            }
            if (t.Role === 'user') {
                this.dispatchUserTurn(active, t.Text ?? '');
            }
        });
    }

    /**
     * Routes a completed human turn to the addressing gate(s). In a **single-agent** room (or 1:1) only the
     * source agent evaluates. In a **multi-agent** room the user's utterance is the SAME for everyone, so we
     * broadcast it to EVERY agent's `TurnPolicy` — each independently decides "was I addressed?". This is the
     * fix for agents whose own model can't transcribe in meeting mode (e.g. Gemini with automatic activity
     * detection disabled): whichever agent CAN transcribe the room (e.g. the GPT agent, or the scribe) drives
     * the addressing decision for all of them. The audio plane is untouched — every agent already hears the
     * raw audio; this only decides WHEN each is triggered to commit + speak.
     *
     * Dedup: the same utterance may be transcribed by several agents (slightly apart). A per-room, per-text
     * time window collapses those re-transcriptions so each real utterance dispatches to the room once.
     *
     * @param source The bridge whose session produced the transcript.
     * @param text The final user-turn text.
     */
    private dispatchUserTurn(source: ActiveBridgeSession, text: string): void {
        const peers = source.RoomKey ? this.roomAgents(source.RoomKey) : [source];
        // Only a REAL human turn counts as presence. In a multi-agent room every agent transcribes its peers'
        // speech as a 'user' turn (it has no other role to assign overheard audio); if those counted as a human,
        // an agents-only room would keep cancelling its own auto-leave and babble forever after the humans left —
        // burning realtime tokens at full cost. The diarized inbound speaker tells us: an agent's identity
        // (`agent-…`, IsAgentParticipantIdentity) is a peer agent, NOT a human, so it must NOT keep the room alive.
        const overheardAgent = IsAgentParticipantIdentity(source.LastInboundSpeaker);
        if (!overheardAgent) {
            // A real human just spoke → definitive presence for EVERY agent in the room. Cancel any pending
            // empty-room auto-leave + reset the consecutive-agent-only counter.
            for (const peer of peers) {
                this.noteHumanPresence(peer);
            }
            if (source.RoomKey) {
                this.roomCoordinator.NoteHumanTurn(source.RoomKey); // a human spoke: agents may take turns again
            }
        }
        if (source.RoomKey) {
            this.roomConsecutiveAgentTurns.set(source.RoomKey.toLowerCase(), 0);
        }

        if (peers.length <= 1) {
            this.evaluateUserTurnForAgent(source, text); // 1:1 / solo room — no broadcast, no dedup
            return;
        }
        const now = Date.now();
        const dedupKey = `${source.RoomKey!.toLowerCase()}\n${text.trim().toLowerCase()}`;
        if (now - (this.recentRoomTurnDispatch.get(dedupKey) ?? 0) < ROOM_TURN_DEDUP_MS) {
            return; // a peer already dispatched this same utterance to the room
        }
        this.recentRoomTurnDispatch.set(dedupKey, now);
        if (this.recentRoomTurnDispatch.size > 512) {
            this.recentRoomTurnDispatch.clear(); // bounded — dedup only needs the last few seconds
        }

        // MODERATOR PATH: one LLM decision routes the turn to 0+ agents (serialized via the floor). FALLBACK
        // (no moderator configured): each agent independently evaluates its own addressed-matcher (broadcast).
        if (this.turnModerator) {
            void this.runRoomModerator(source.RoomKey!, { Speaker: this.speakerLabel(source, false), IsAgent: false, Text: text });
            return;
        }
        LogStatusEx({ message: `[AIBridgeEngine][diag] broadcasting user turn "${text.slice(0, 60)}" to ${peers.length} room agents for addressing (source bridge ${source.SessionBridgeID})`, verboseOnly: true });
        for (const peer of peers) {
            this.evaluateUserTurnForAgent(peer, text);
        }
    }

    /** Marks a human as present on a session: remembers it + cancels any pending empty-room auto-leave. */
    private noteHumanPresence(active: ActiveBridgeSession): void {
        active.HasSeenHuman = true;
        if (active.LeaveGraceTimer) {
            clearTimeout(active.LeaveGraceTimer);
            active.LeaveGraceTimer = undefined;
            LogStatusEx({ message: `[AIBridgeEngine][diag] cancelled pending auto-leave for bridge ${active.SessionBridgeID} — a human is actively speaking`, verboseOnly: true });
        }
    }

    /** Evaluates ONE agent's addressed-matcher against a user utterance and acts on the decision (fallback path). */
    private evaluateUserTurnForAgent(active: ActiveBridgeSession, text: string): void {
        const segment: TurnTranscriptSegment = { Text: text, IsAgent: false, EndMs: Date.now() };
        const decision = active.TurnPolicy.EvaluateTurn({
            Segment: segment,
            ChatAvailable: this.isChatAvailable(active),
        });
        LogStatusEx({ message: `[AIBridgeEngine][diag] turn decision=${decision.Action} for user turn "${(text ?? '').slice(0, 60)}" (bridge ${active.SessionBridgeID})`, verboseOnly: true });
        this.applyTurnDecision(active, decision.Action, text, decision.Reason);
    }

    /** All active bridged sessions sharing a room (by external room key), case-insensitive. */
    private roomAgents(roomKey: string): ActiveBridgeSession[] {
        const key = roomKey.toLowerCase();
        const out: ActiveBridgeSession[] = [];
        for (const s of this.activeSessions.values()) {
            if (s.RoomKey && s.RoomKey.toLowerCase() === key) {
                out.push(s);
            }
        }
        return out;
    }

    // ── Model-native room awareness (default, MJ_REALTIME_MODERATOR_MODE !== 'on') ─────────────────────────

    /**
     * Records the humans a session's driver now reports and, when that changes who is in the room, re-broadcasts the
     * room roster to its agents.
     */
    private onRosterParticipantsChanged(active: ActiveBridgeSession, participants: BridgeParticipantInfo[]): void {
        const humans = DedupeRoomHumans(
            participants
                .filter((p) => !p.IsAgent && !IsAgentParticipantIdentity(p.ExternalId))
                .map((p) => ({ Identity: p.ExternalId, DisplayName: p.DisplayName?.trim() || p.ExternalId })),
        );
        const before = (active.KnownHumanParticipants ?? []).map((h) => h.Identity.toLowerCase()).sort().join('|');
        const after = humans.map((h) => h.Identity.toLowerCase()).sort().join('|');
        active.KnownHumanParticipants = humans;
        if (before !== after) {
            this.broadcastRoomRosterContext(active.RoomKey);
        }
    }

    /**
     * Tells every agent in a room who is in it right now — its own name and specialty, the people present, the other
     * AI agents with their specialties — plus natural conversational norms when the room is shared. This is how
     * model-native turn-taking works: no moderator and no turn-taking tools, just a model that knows the room.
     * Deduplicated per session ({@link ActiveBridgeSession.LastRosterSignature}). A no-op in moderator mode, whose
     * agents are framed by the moderator path instead.
     *
     * @param roomKey The room to broadcast in (no-op when `undefined`).
     */
    private broadcastRoomRosterContext(roomKey: string | undefined): void {
        if (!roomKey || process.env.MJ_REALTIME_MODERATOR_MODE === 'on') {
            return;
        }
        const agents = this.roomAgents(roomKey).filter((a) => !a.Ending);
        const humans = DedupeRoomHumans(agents.flatMap((a) => a.KnownHumanParticipants ?? []));
        for (const agent of agents) {
            this.sendRosterNote(agent, agents, humans);
        }
    }

    /** Sends one session its roster note when it differs from the last one it got. */
    private sendRosterNote(agent: ActiveBridgeSession, roomAgents: ActiveBridgeSession[], humans: RoomRosterHuman[]): void {
        const others = roomAgents
            .filter((a) => a.SessionBridgeID !== agent.SessionBridgeID)
            .map((a) => ({ Name: this.speakerLabel(a, true), Role: a.AgentRole }));
        const note = BuildRoomRosterContextNote({ Self: { Name: this.speakerLabel(agent, true), Role: agent.AgentRole }, OtherAgents: others, Humans: humans });
        if (note === null) {
            // Alone now: say so once, if this session was ever told about others.
            if (agent.LastRosterSignature !== undefined && agent.LastRosterSignature !== ROOM_EMPTY_SIGNATURE) {
                agent.RealtimeSession.SendContextNote?.('[room] Everyone else has left the room; you are now on your own.');
                agent.LastRosterSignature = ROOM_EMPTY_SIGNATURE;
            }
            return;
        }
        if (note === agent.LastRosterSignature) {
            return;
        }
        agent.RealtimeSession.SendContextNote?.(note);
        agent.LastRosterSignature = note;
    }

    // ── Room turn moderator (LLM router) — the multi-agent path used when SetTurnModerator is wired ─────────

    /** A diarized speaker label for a session (the agent's first name, or a generic human label). */
    private speakerLabel(active: ActiveBridgeSession, isAgent: boolean): string {
        if (isAgent) {
            return active.AgentNames[0] ?? 'Agent';
        }
        return active.LastInboundSpeaker ?? 'Participant';
    }

    /**
     * Appends one final turn to the room's bounded, clipped diarized lookback (oldest→newest). Sourcing rules
     * keep the thread clean in a multi-agent room (where EVERY agent's session independently transcribes what
     * it hears):
     * - **Agent (assistant) turns** are recorded from the speaking agent's OWN bridge (correct, no duplication).
     * - **Human (user) turns** are recorded ONLY by the room **scribe** (one canonical hearer → no N-fold
     *   duplication), and ONLY when the diarized inbound speaker is a human — a `user` transcript whose speaker
     *   is another AGENT (the scribe overhearing a peer agent) is dropped here, since that agent's own bridge
     *   already recorded it as its assistant turn.
     */
    private recordRoomTurn(active: ActiveBridgeSession, t: RealtimeTranscript): void {
        if (!active.RoomKey) {
            return;
        }
        const isAgent = t.Role === 'assistant';
        if (!isAgent) {
            if (!active.IsTranscriptScribe) {
                return; // only the scribe records human turns (avoids one copy per transcribing agent)
            }
            if (IsAgentParticipantIdentity(active.LastInboundSpeaker)) {
                return; // the scribe is overhearing another agent — that agent's own bridge records it
            }
        }
        const key = active.RoomKey.toLowerCase();
        const buf = this.roomLookback.get(key) ?? [];
        buf.push({
            Speaker: this.speakerLabel(active, isAgent),
            IsAgent: isAgent,
            AgentID: isAgent ? active.AgentID : undefined,
            Text: (t.Text ?? '').slice(0, ROOM_LOOKBACK_MAX_CHARS),
        });
        while (buf.length > ROOM_LOOKBACK_MAX_TURNS) {
            buf.shift();
        }
        this.roomLookback.set(key, buf);
    }

    /**
     * Called when an agent finishes a turn. Advances a multi-agent room: increments the consecutive-agent-only
     * counter and — if a moderator is wired and the room's speaker queue is empty — runs the moderator to decide
     * whether (and who) continues the discussion. Because this fires on the agent's FINAL TEXT (its audio is
     * still playing out), the moderator's latency is hidden behind playback. No-op for single-agent rooms.
     */
    private onAgentTurnCompleted(active: ActiveBridgeSession, text: string): void {
        if (!active.RoomKey || !this.turnModerator || this.roomAgents(active.RoomKey).length <= 1) {
            return;
        }
        const key = active.RoomKey.toLowerCase();
        const consecutive = (this.roomConsecutiveAgentTurns.get(key) ?? 0) + 1;
        this.roomConsecutiveAgentTurns.set(key, consecutive);
        // Runaway breaker: even with the configurable cap left null (the user wants free-flowing agent↔agent
        // discussion), a hard ceiling stops a pathological loop from burning tokens forever with no human. Real
        // discussions don't run this many agent turns without a human; a human turn resets the counter.
        if (consecutive >= ROOM_AGENT_TURN_HARD_CEILING) {
            LogStatus(`[AIBridgeEngine] room ${active.RoomKey} hit the agent-turn hard ceiling (${ROOM_AGENT_TURN_HARD_CEILING}) — pausing agent↔agent continuation until a human speaks`);
            return;
        }
        // Run the continuation ONLY when the room is fully idle: no more queued speakers AND nobody currently
        // holds the floor. This handler fires AFTER `releaseRoomFloor` has already drained the next queued
        // speaker (which now holds the floor), so without the floor check we'd re-route to an agent that's
        // mid-response — double-speaking. The continuation then fires once, when the last speaker finishes.
        if ((this.roomSpeakerQueue.get(key)?.length ?? 0) > 0 || this.roomAgents(active.RoomKey).some((a) => a.HoldsFloor)) {
            return;
        }
        void this.runRoomModerator(active.RoomKey, { Speaker: this.speakerLabel(active, true), IsAgent: true, AgentID: active.AgentID, Text: text }, true);
    }

    /**
     * Runs the room turn moderator for one decision: builds the context, calls the injected moderator, sets the
     * room's ordered speaker queue to its result, and drains it (serialized via the floor). Guards against
     * overlapping calls per room and against an unproductive agent-only loop via the optional consecutive cap.
     *
     * @param roomKey The external room key.
     * @param latest The turn that triggered this decision.
     * @param isContinuation True when triggered by an agent turn (vs a fresh human turn).
     */
    private async runRoomModerator(roomKey: string, latest: ModeratorLookbackTurn, isContinuation = false): Promise<void> {
        const key = roomKey.toLowerCase();
        if (!this.turnModerator) {
            return;
        }
        if (this.roomModeratorBusy.has(key)) {
            this.roomPendingTurn.set(key, latest);
            return;
        }
        const ctx = this.buildModeratorContext(roomKey, latest);
        if (ctx.Roster.length <= 1) {
            return;
        }
        const token = ++this.nextModeratorToken;
        const epoch = this.roomModeratorEpoch.get(key) ?? 0;
        this.roomModeratorBusy.set(key, token);
        try {
            const sessionIds = await this.turnModerator(ctx);
            const currentEpoch = this.roomModeratorEpoch.get(key) ?? 0;
            const liveAgents = this.roomAgents(roomKey).filter((a) => !a.Ending);
            if (currentEpoch !== epoch || liveAgents.length <= 1) {
                LogStatusEx({
                    message: `[AIBridgeEngine][diag] discarding stale moderator decision for room ${roomKey} (epoch ${epoch}→${currentEpoch}, agents=${liveAgents.length})`,
                    verboseOnly: true,
                });
                return;
            }
            const liveIds = new Set(liveAgents.map((a) => a.AgentSessionID.toLowerCase()));
            const valid = sessionIds.filter((id) => liveIds.has(id.toLowerCase()));
            LogStatusEx({ message: `[AIBridgeEngine][diag] moderator${isContinuation ? '(continuation)' : ''} routed turn "${latest.Text.slice(0, 50)}" → [${valid.map((id) => this.agentSessionLabel(id)).join(', ') || 'nobody'}]`, verboseOnly: true });
            if (valid.length === 0) {
                this.roomConsecutiveAgentTurns.set(key, 0);
            }
            this.roomSpeakerQueue.set(key, valid);
            this.drainSpeakerQueue(roomKey);
        } catch (err) {
            LogError(`[AIBridgeEngine] turn moderator failed for room ${roomKey}: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            if (this.roomModeratorBusy.get(key) === token) {
                this.roomModeratorBusy.delete(key);
                if (!this.roomAgents(roomKey).some((a) => !a.Ending)) {
                    this.roomModeratorEpoch.delete(key);
                }
            }
            const pending = this.roomPendingTurn.get(key);
            if (pending) {
                this.roomPendingTurn.delete(key);
                void this.runRoomModerator(roomKey, pending, pending.IsAgent);
            }
        }
    }

    /** Builds the {@link TurnModeratorContext} for a room from the live roster + diarized lookback. */
    private buildModeratorContext(roomKey: string, latest: ModeratorLookbackTurn): TurnModeratorContext {
        const key = roomKey.toLowerCase();
        const agents = this.roomAgents(roomKey).filter((a) => !a.Ending);
        const roster: ModeratorRosterAgent[] = agents.map((a) => ({
            AgentSessionID: a.AgentSessionID,
            AgentID: a.AgentID,
            TargetAgentID: a.TargetAgentID,
            Names: a.AgentNames,
            Role: a.AgentRole,
            Mode: a.ParticipationMode,
        }));
        const rep = agents.find((a) => a.IsTranscriptScribe) ?? agents[0];
        return {
            RoomKey: roomKey,
            Roster: roster,
            Lookback: this.roomLookback.get(key) ?? [latest],
            LatestTurn: latest,
            ConsecutiveAgentOnlyTurns: this.roomConsecutiveAgentTurns.get(key) ?? 0,
            AgentRunID: rep?.AgentRunID,
            RepAgentSessionID: rep?.AgentSessionID,
            ContextUser: rep?.ContextUser,
            Provider: rep?.MetadataProvider,
        };
    }

    /** Triggers the next queued speaker for a room (serialized — only when the floor is free). */
    private drainSpeakerQueue(roomKey: string): void {
        const key = roomKey.toLowerCase();
        const queue = this.roomSpeakerQueue.get(key);
        if (!queue || queue.length === 0) {
            return;
        }
        const liveAgents = this.roomAgents(roomKey).filter((a) => !a.Ending);
        if (liveAgents.some((a) => a.HoldsFloor)) {
            return;
        }
        const nextSessionId = queue.shift()!;
        this.roomSpeakerQueue.set(key, queue);
        const next = liveAgents.find((a) => a.AgentSessionID.toLowerCase() === nextSessionId.toLowerCase());
        if (!next) {
            this.drainSpeakerQueue(roomKey);
            return;
        }
        if (!this.triggerMeetingSpeak(next)) {
            this.drainSpeakerQueue(roomKey);
        }
    }

    /**
     * Claims the room floor and triggers the model to speak exactly one turn (meeting mode). Returns `false`
     * (stays silent) when another agent holds the floor. Shared by the matcher path and the moderator drainer.
     */
    private triggerMeetingSpeak(active: ActiveBridgeSession): boolean {
        if (active.RoomKey) {
            const floor = this.roomCoordinator.TakeFloor(active.RoomKey, active.AgentSessionID);
            if (!floor.Granted) {
                LogStatus(`[AIBridgeEngine] floor denied (${floor.Reason}) for bridge ${active.SessionBridgeID} — staying silent`);
                return false;
            }
            LogStatusEx({ message: `[AIBridgeEngine][diag] floor GRANTED to bridge ${active.SessionBridgeID} — triggering the model to speak`, verboseOnly: true });
            this.armFloorHold(active);
        }
        LogStatusEx({ message: `[AIBridgeEngine][diag] meeting trigger → RequestSpokenUpdate for bridge ${active.SessionBridgeID}`, verboseOnly: true });
        // The trigger can be SKIPPED by the driver (a response already in flight) or commit nothing — in which
        // case no assistant transcript will ever arrive to release the floor. If the driver reports "not sent"
        // (explicit `false`), release the floor immediately so the room doesn't wedge until the safety timer,
        // and advance the queue. `undefined`/`true` ⇒ a turn was triggered, so hold the floor as normal.
        const sent = active.RealtimeSession.RequestSpokenUpdate?.('');
        if (sent === false) {
            LogStatusEx({ message: `[AIBridgeEngine][diag] trigger NOT sent (driver skipped) for bridge ${active.SessionBridgeID} — releasing floor + advancing`, verboseOnly: true });
            this.releaseRoomFloor(active, /*skipDrain*/ true); // the drainSpeakerQueue caller advances the queue
            return false;
        }
        return true;
    }

    /** A short label for an `AgentSessionID` (the agent's first name) for diagnostics. */
    private agentSessionLabel(sessionId: string): string {
        for (const s of this.activeSessions.values()) {
            if (s.AgentSessionID.toLowerCase() === sessionId.toLowerCase()) {
                return s.AgentNames[0] ?? s.AgentSessionID.slice(0, 8);
            }
        }
        return sessionId.slice(0, 8);
    }

    /**
     * Clears a room's moderator state and advances its epoch to invalidate in-flight decisions. A full clear
     * (the room is empty) also drops the epoch, unless a call in flight still has to compare against it.
     */
    private clearRoomModeratorState(roomKey: string, full: boolean): void {
        const key = roomKey.toLowerCase();
        this.roomModeratorEpoch.set(key, (this.roomModeratorEpoch.get(key) ?? 0) + 1);
        this.roomSpeakerQueue.delete(key);
        this.roomPendingTurn.delete(key);
        if (full) {
            this.roomLookback.delete(key);
            this.roomConsecutiveAgentTurns.delete(key);
            if (!this.roomModeratorBusy.has(key)) {
                this.roomModeratorEpoch.delete(key);
            }
        }
    }

    /**
     * Acts on a turn-taking decision. Kept behind the injected {@link IRealtimeSession} interface so
     * the actual model trigger stays the session's concern and the engine remains testable.
     *
     * @param active The live bridged session.
     * @param action The decided action (`Speak` / `PostToChat` / `Silent`).
     */
    private applyTurnDecision(
        active: ActiveBridgeSession,
        action: 'Speak' | 'PostToChat' | 'Silent',
        triggerText?: string,
        reason?: string,
    ): void {
        switch (action) {
            case 'Speak':
                this.transitionAgentState(active, 'thinking');
                if (active.DisableAutoResponse) {
                    this.triggerMeetingSpeak(active);
                } else {
                    // 1:1 CALL: the model has server-VAD auto-response on (same as the browser client-direct
                    // path), so it ALREADY answered this turn — one clean stream. Forcing a second
                    // `RequestSpokenUpdate` here would race the auto-response (double-answer + overlap/chop).
                    // Rely on auto-response.
                }
                break;
            case 'PostToChat': {
                const chatText = buildPostToChatMessage(triggerText, reason);
                if (chatText.length > 0) {
                    void active.Bridge.SendChatMessage(chatText).catch((err) => {
                        LogError(
                            `[AIBridgeEngine] PostToChat SendChatMessage failed for bridge ${active.SessionBridgeID}: ${err instanceof Error ? err.message : String(err)}`,
                        );
                    });
                }
                LogStatus(`[AIBridgeEngine] Turn decision PostToChat published for bridge ${active.SessionBridgeID}.`);
                break;
            }
            case 'Silent':
            default:
                break;
        }
    }

    private isChatAvailable(active: ActiveBridgeSession): boolean {
        return active.Bridge.SendChatMessage !== BaseRealtimeBridge.prototype.SendChatMessage;
    }

    private transitionAgentState(
        active: ActiveBridgeSession,
        next: 'idle' | 'initializing' | 'listening' | 'thinking' | 'speaking',
    ): void {
        if (active.CurrentAgentState === next) {
            return;
        }
        active.CurrentAgentState = next;
        void active.Bridge.SetAgentState(next).catch((err) => {
            LogError(
                `[AIBridgeEngine] SetAgentState('${next}') failed for bridge ${active.SessionBridgeID}: ${err instanceof Error ? err.message : String(err)}`,
            );
        });
    }

    // ──────────────────────────────────────────────────────────────────────────────
    // Full-duplex turn-taking — the room floor as a safety net behind the model's own judgement.
    // ──────────────────────────────────────────────────────────────────────────────

    /**
     * Gives a FULL-DUPLEX model the floor gate + human-speech detector (see {@link FullDuplexTurnGate})
     * ONLY when moderator mode (`MJ_REALTIME_MODERATOR_MODE=on`) is explicitly enabled (or explicitly opted into).
     * In normal operation (solo and multi-agent rooms alike), full-duplex models are never gated:
     * native full-duplex models are better at turn-taking and ignoring background noise.
     *
     * @param active The freshly connected session.
     * @param params The start parameters (`FullDuplexTurnGate: false` opts out).
     */
    private wireFullDuplexTurnGate(active: ActiveBridgeSession, params: StartBridgeSessionParams): void {
        if (!active.RoomKey || params.FullDuplexTurnGate === false) {
            return;
        }
        if (!active.FullDuplex) {
            return;
        }
        const moderatorMode = process.env.MJ_REALTIME_MODERATOR_MODE === 'on';
        if (!moderatorMode && params.FullDuplexTurnGate !== true) {
            return;
        }
        active.TurnGate = new FullDuplexTurnGate({
            Coordinator: this.roomCoordinator,
            RoomId: active.RoomKey,
            AgentSessionId: active.AgentSessionID,
            SampleRateHz: active.RealtimeSession.OutputSampleRate,
        });
        active.HumanSpeech = new HumanSpeechDetector();
    }

    /**
     * Runs one chunk of a full-duplex model's outbound audio through its floor gate. Sessions without a gate,
     * and rooms with a single agent, are never gated.
     *
     * @param active The speaking session.
     * @param byteLength The chunk size (PCM16).
     * @returns Whether to forward the chunk, drop it, or cut the burst (drop + flush queued audio).
     */
    private gateOutput(active: ActiveBridgeSession, byteLength: number): OutputVerdict {
        return this.applyTurnGate(active, (gate) => gate.OnOutputAudio(byteLength));
    }

    /**
     * Runs one chunk of a full-duplex model's outbound speech through its floor gate by how long it plays (an avatar
     * piece). Sessions without a gate, and rooms with a single agent, are never gated.
     *
     * @param active The speaking session.
     * @param durationMs How long the chunk's speech plays.
     */
    private gateOutputDuration(active: ActiveBridgeSession, durationMs: number): OutputVerdict {
        return this.applyTurnGate(active, (gate) => gate.OnOutputDuration(durationMs));
    }

    /** Asks the session's floor gate about one chunk (when it is gated at all) and acts on the floor it took or lost. */
    private applyTurnGate(active: ActiveBridgeSession, decide: (gate: FullDuplexTurnGate) => OutputGateResult): OutputVerdict {
        const gate = active.TurnGate;
        if (!gate || !active.RoomKey || !this.roomCoordinator.IsMultiAgentRoom(active.RoomKey)) {
            return 'Forward';
        }
        const result = decide(gate);
        if (result.TookFloor) {
            this.armFloorHold(active);
        }
        if (result.Verdict === 'Cut') {
            LogStatusEx({ message: `[AIBridgeEngine][diag] full-duplex gate CUT bridge ${active.SessionBridgeID} — it spoke without the floor`, verboseOnly: true });
        }
        return result.Verdict;
    }

    /** Whether an inbound speaker label belongs to a human (diarized, and not a peer `agent-…` bot). */
    private isHumanSpeaker(label: string | undefined): boolean {
        return label !== undefined && label.length > 0 && !IsAgentParticipantIdentity(label);
    }

    /**
     * Watches inbound room audio for a human speaking and, on the first activity, makes every agent yield.
     * Only a DIARIZED human counts — without a speaker label the audio could be a peer agent, and a peer must
     * never preempt another agent's turn.
     */
    private observeInboundHumanSpeech(active: ActiveBridgeSession, frame: BridgeMediaFrame, chunk: ArrayBuffer | undefined): void {
        const detector = active.HumanSpeech;
        if (!detector || !chunk || !active.RoomKey || frame.Track !== 'audio-in' || !this.isHumanSpeaker(frame.SpeakerLabel)) {
            return;
        }
        if (this.roomCoordinator.IsMultiAgentRoom(active.RoomKey) && detector.ShouldReportSpeech(chunk)) {
            this.preemptForHuman(active.RoomKey);
        }
    }

    /**
     * A human started talking: tell the coordinator (humans win), and for the agent that was holding the floor
     * flush its queued audio, mute the rest of its burst, free its floor, and fire the barge-in hook so the host
     * drops now-stale narration. Delegated work keeps running — the same policy as a direct barge-in.
     *
     * @param roomKey The room the human spoke in.
     */
    private preemptForHuman(roomKey: string): void {
        const { PreemptedAgentSessionId } = this.roomCoordinator.NoteHumanSpeech(roomKey);
        if (!PreemptedAgentSessionId) {
            return;
        }
        const target = this.roomAgents(roomKey).find((a) => a.AgentSessionID.toLowerCase() === PreemptedAgentSessionId.toLowerCase());
        if (!target) {
            return;
        }
        LogStatusEx({ message: `[AIBridgeEngine][diag] human speech preempted bridge ${target.SessionBridgeID} — flushing its output`, verboseOnly: true });
        target.TurnGate?.Cut();
        target.Bridge.FlushOutboundMedia();
        this.clearRoomModeratorState(roomKey, false);
        this.releaseRoomFloor(target, /*skipDrain*/ true);
        this.notifyBargeIn(target);
    }

    /**
     * Binds the turn-taking host tools (`i_am_addressed`, `yield_turn`) to a session that needs them: a
     * full-duplex model in a room, or any model using model-side addressing. The tool DEFINITIONS are
     * {@link TURN_TAKING_TOOL_DEFINITIONS}; the layer that owns the model session registers them at connect and
     * installs {@link ActiveBridgeSession.TurnTakingToolHandler} as its local tool handler.
     *
     * @param active The live bridged session.
     */
    private wireTurnTakingTools(active: ActiveBridgeSession): void {
        const moderatorMode = process.env.MJ_REALTIME_MODERATOR_MODE === 'on';
        const isFullDuplex = active.FullDuplex;
        // Model-native mode (the default): no turn-taking tools, except for an explicit model-side opt-in on a
        // turn-based model. The room roster note ({@link broadcastRoomRosterContext}) carries the turn-taking norms.
        if (!moderatorMode && !(active.AddressingMode === 'ModelSide' && !isFullDuplex)) {
            return;
        }
        if (!active.RoomKey || !(active.AddressingMode === 'ModelSide' || active.TurnGate)) {
            return;
        }
        active.TurnTakingToolHandler = {
            Handles: (toolName: string) => IsTurnTakingTool(toolName),
            Execute: async (call) => this.executeTurnTakingTool(active, call.ToolName, call.Arguments),
        };
    }

    /**
     * Once a room holds 2+ agents, tells each tool-equipped (full-duplex / model-side) agent in it — once — how to
     * take turns: speak when addressed, stop for a person, only acknowledge briefly over someone, hand over by name.
     * It is a context note rather than part of the system prompt on purpose: the FIRST agent joins before anyone
     * else, and a solo agent in a one-on-one call must keep answering everything it hears.
     *
     * @param roomKey The room to announce in (no-op when `undefined`, or while the room has a single agent).
     */
    private announceTurnTaking(roomKey: string | undefined): void {
        if (!roomKey || !this.roomCoordinator.IsMultiAgentRoom(roomKey)) {
            return;
        }
        const moderatorMode = process.env.MJ_REALTIME_MODERATOR_MODE === 'on';
        for (const agent of this.roomAgents(roomKey)) {
            const isFullDuplex = agent.FullDuplex;
            if (isFullDuplex && !moderatorMode) {
                continue;
            }
            if (agent.TurnTakingToolHandler && !agent.TurnTakingAnnounced) {
                agent.RealtimeSession.SendContextNote?.(MODEL_SIDE_TURN_TAKING_FRAMING);
                agent.TurnTakingAnnounced = true;
            }
        }
    }

    /** Runs one turn-taking tool call and returns the JSON the model is handed back. Never throws. */
    private executeTurnTakingTool(active: ActiveBridgeSession, toolName: string, argsJson: string): string {
        try {
            const parsed = ParseTurnTakingToolCall(toolName, argsJson);
            if (!parsed) {
                return JSON.stringify({ ok: false, error: `Unknown turn-taking tool '${toolName}'.` });
            }
            switch (parsed.Kind) {
                case 'Addressed':
                    return this.onModelAddressed(active);
                case 'Yield':
                    return this.onModelYield(active, parsed.To);
                default:
                    return JSON.stringify({ ok: false, error: parsed.Reason });
            }
        } catch (err) {
            LogError(`[AIBridgeEngine] turn-taking tool ${toolName} failed for bridge ${active.SessionBridgeID}: ${err instanceof Error ? err.message : String(err)}`);
            return JSON.stringify({ ok: false, error: 'The turn-taking action failed.' });
        }
    }

    /**
     * The model said it is addressed: latch the model-side matcher and — in a multi-agent room — reserve the
     * floor NOW, before any audio, so a peer cannot start in the gap. A denial tells the model to stay silent,
     * which is how a cooperative model learns it lost the race.
     */
    private onModelAddressed(active: ActiveBridgeSession): string {
        active.ModelSideMatcher?.NoteModelAddressed();
        if (!active.RoomKey || !this.roomCoordinator.IsMultiAgentRoom(active.RoomKey)) {
            return JSON.stringify({ ok: true, floor: 'granted' });
        }
        const floor = this.roomCoordinator.TakeFloor(active.RoomKey, active.AgentSessionID);
        if (!floor.Granted) {
            return JSON.stringify({ ok: false, floor: 'denied', reason: floor.Reason, instruction: 'Do not speak now; stay silent.' });
        }
        this.armFloorHold(active);
        return JSON.stringify({ ok: true, floor: 'granted' });
    }

    /**
     * The model hands the floor over, optionally to a named agent: release it, reserve it for the target, and
     * nudge the target to speak. A name that matches nobody degrades to a plain release.
     */
    private onModelYield(active: ActiveBridgeSession, toName: string | undefined): string {
        if (!active.RoomKey) {
            return JSON.stringify({ ok: true, floor: 'released' });
        }
        const target = toName ? this.findRoomAgentByName(active.RoomKey, toName, active) : undefined;
        const result = this.roomCoordinator.YieldFloor(active.RoomKey, active.AgentSessionID, target?.AgentSessionID);
        active.TurnGate?.Reset();
        this.releaseRoomFloor(active, /*skipDrain*/ true);
        if (target && result.HandoffToAgentSessionId) {
            this.handOffFloor(active, target);
        }
        const note = toName && !target ? `No agent named '${toName}' is in the room; the floor went back to the room.` : undefined;
        const handedTo = result.HandoffToAgentSessionId ? target?.AgentNames[0] ?? null : null;
        return JSON.stringify({ ok: true, floor: 'released', handedTo, reason: result.Reason, note });
    }

    /** Finds another agent in the room by any of its names (case-insensitive), excluding the asker. */
    private findRoomAgentByName(roomKey: string, name: string, asker: ActiveBridgeSession): ActiveBridgeSession | undefined {
        const wanted = name.trim().toLowerCase();
        return this.roomAgents(roomKey).find((a) => a !== asker && a.AgentNames.some((n) => n.trim().toLowerCase() === wanted));
    }

    /** Tells a hand-off target it was given the floor and triggers it to speak (when its driver can be triggered). */
    private handOffFloor(from: ActiveBridgeSession, target: ActiveBridgeSession): void {
        const fromName = from.AgentNames[0] ?? 'Another agent';
        target.RealtimeSession.SendContextNote?.(`[turn] ${fromName} handed the floor to you. Continue the conversation now.`);
        if (typeof target.RealtimeSession.RequestSpokenUpdate === 'function') {
            this.triggerMeetingSpeak(target);
        }
    }

    /**
     * Adjusts the turn-taking limits every room uses (the agent-to-agent loop cap, hand-off TTL, human-speech
     * hold). Omitted values keep their current setting. Call once at startup to tune.
     *
     * @param limits The limits to change.
     */
    public ConfigureTurnLimits(limits: RoomCoordinatorLimits): void {
        this.roomCoordinator.ConfigureLimits(limits);
    }

    /**
     * A room's live turn-taking state: who holds the floor, whether a human is speaking, any pending hand-off,
     * the loop-cap progress, recent floor/backchannel/yield events, and who is seated. Read-only; the test bed
     * polls it. `null` when the room is unknown (no agent in it).
     *
     * @param roomKey The room (external connection id — a LiveKit room's name).
     * @returns The snapshot, or `null`.
     */
    public GetRoomTurnSnapshot(roomKey: string): RoomTurnSnapshot | null {
        const state = this.roomCoordinator.GetRoomState(roomKey);
        if (!state) {
            return null;
        }
        const agents: RoomTurnAgentInfo[] = this.roomAgents(roomKey).map((a) => ({
            AgentSessionID: a.AgentSessionID,
            SessionBridgeID: a.SessionBridgeID,
            Names: a.AgentNames,
            TurnMode: a.TurnPolicy.Mode,
            Addressing: a.AddressingMode ?? 'Regex',
            FullDuplex: a.FullDuplex,
        }));
        return { ...state, Agents: agents };
    }

    /**
     * Builds the per-session {@link TurnTakingPolicy} from the start params.
     *
     * @param params The session parameters.
     * @param fullDuplex Whether the session's model reports full-duplex capability (enables model-side addressing).
     * @returns The configured policy plus the addressing mode in effect and the model-side latch, when any.
     */
    private buildTurnPolicy(params: StartBridgeSessionParams, fullDuplex: boolean): BuiltTurnPolicy {
        const moderatorMode = process.env.MJ_REALTIME_MODERATOR_MODE === 'on';
        let matcher = params.TurnMatcher;
        let mode: ResolvedTurnAddressingMode = 'Regex';
        let modelSide: ModelSideAddressedMatcher | undefined;
        if (params.TurnAddressing !== undefined) {
            // Full-duplex models only use ModelSide addressing automatically when moderator mode is enabled.
            // Outside moderator mode, Auto falls back to name/regex matching (keeping AlwaysAddressedMatcher for 1:1 / solo),
            // while explicit 'ModelSide' is still honoured.
            const enableModelSide = params.TurnAddressing === 'ModelSide' || (fullDuplex && moderatorMode);
            const built = BuildAddressedMatcher(params.AgentNames ?? [], params.TurnAddressing, enableModelSide);
            mode = built.Mode;
            modelSide = built.ModelSide;
            matcher = built.Mode === 'ModelSide' ? built.Matcher : (params.TurnMatcher ?? built.Matcher);
        }
        const config: TurnTakingPolicyConfig = {
            Mode: params.TurnMode ?? 'Passive',
            Matcher: matcher,
            Scorer: params.TurnScorer,
            ...(params.TurnTuning ?? {}),
        };
        return { Policy: new TurnTakingPolicy(config), Mode: mode, ModelSide: modelSide };
    }

    /**
     * Retroactively switches an already-running session into **meeting mode** (auto-response off +
     * addressed-only) — used when a room becomes multi-agent and the first (1:1) agent must stop
     * auto-responding. **Capability-gated**: only sessions whose provider reports
     * {@link RealtimeSessionCapabilities.CanReconfigureTurnMode} can change turn mode on a live socket;
     * others (e.g. Gemini, fixed at connect) are left in their start mode — no dead-method call. Idempotent.
     *
     * @param sessionBridgeID The bridge to re-gate.
     * @param matcher The addressed-matcher (the agent's names) the re-gated session should speak on.
     * @returns `true` if now in meeting mode (or already was); `false` if the session is unknown or the
     *   provider can't reconfigure mid-session.
     */
    public ReconfigureSessionToMeeting(sessionBridgeID: string, matcher: IAddressedMatcher): boolean {
        const active = this.activeSessions.get(sessionBridgeID.toLowerCase());
        if (!active) {
            return false;
        }
        if (active.DisableAutoResponse) {
            return true; // already meeting mode — nothing to do
        }
        if (active.RealtimeSession.Capabilities?.CanReconfigureTurnMode !== true) {
            // LOUD: this agent was the FIRST in the room (1:1 auto-response) and its provider can't switch a
            // live socket to meeting mode (e.g. Gemini). It will keep auto-responding to ALL room audio,
            // bypassing the turn moderator and likely talking over the other agents. The robust fix is to
            // reconnect it in meeting mode; until then, prefer a re-configurable provider (OpenAI) as the FIRST
            // agent in a room that will become multi-agent. See the Bridges guide §9.
            LogError(
                `[AIBridgeEngine] ⚠️ bridge ${sessionBridgeID} CANNOT re-gate to meeting mode mid-session ` +
                    `(provider config fixed at connect, e.g. Gemini). It stays in 1:1 auto-response and will ` +
                    `respond to ALL room audio, bypassing the moderator — use an OpenAI-realtime agent as the ` +
                    `first agent in multi-agent rooms.`,
            );
            return false;
        }
        active.RealtimeSession.Reconfigure?.({ DisableAutoResponse: true });
        active.DisableAutoResponse = true;
        active.TurnPolicy = new TurnTakingPolicy({ Mode: 'Passive', Matcher: matcher });
        // The agent started 1:1, so its system prompt has no meeting-discipline clause. The Reconfigure flips
        // the ENFORCEMENT (auto-response off + addressed gate), but tell the agent too so its replies are
        // meeting-appropriate. A context note is additive (doesn't clobber the prompt) — no-op if unsupported.
        active.RealtimeSession.SendContextNote?.(MEETING_REGATE_CONTEXT_NOTE);
        LogStatus(`[AIBridgeEngine] re-gated bridge ${sessionBridgeID} to meeting mode (room became multi-agent)`);
        return true;
    }

    /**
     * Marks the session as holding the room floor and arms the safety release timer (so a missed
     * end-of-speech can't wedge the floor closed). Called right after a granted {@link TakeFloor}.
     *
     * @param active The session that just claimed the floor.
     */
    private armFloorHold(active: ActiveBridgeSession): void {
        active.HoldsFloor = true;
        if (active.FloorReleaseTimer) {
            clearTimeout(active.FloorReleaseTimer);
        }
        LogStatusEx({ message: `[AIBridgeEngine][diag] floor HELD by bridge ${active.SessionBridgeID} (agentSession ${active.AgentSessionID}) — safety release in ${this.floorMaxHoldMs}ms if no assistant transcript`, verboseOnly: true });
        active.FloorReleaseTimer = setTimeout(() => {
            LogStatusEx({ message: `[AIBridgeEngine][diag] floor SAFETY-RELEASE fired for bridge ${active.SessionBridgeID} — it held the floor for ${this.floorMaxHoldMs}ms without producing a reply (the triggered turn never yielded audio)`, verboseOnly: true });
            this.releaseRoomFloor(active);
        }, this.floorMaxHoldMs);
    }

    /**
     * Releases the room floor this session holds (if any) and clears the safety timer. Idempotent and safe
     * for non-room / single-agent sessions (a no-op when the session never held the floor). Called on the
     * agent's own final transcript, the safety timeout, and teardown.
     *
     * @param active The session to release the floor for.
     */
    private releaseRoomFloor(active: ActiveBridgeSession, skipDrain = false): void {
        if (active.FloorReleaseTimer) {
            clearTimeout(active.FloorReleaseTimer);
            active.FloorReleaseTimer = undefined;
        }
        const held = active.HoldsFloor;
        if (active.RoomKey && held) {
            this.roomCoordinator.ReleaseFloor(active.RoomKey, active.AgentSessionID);
            LogStatusEx({ message: `[AIBridgeEngine][diag] floor RELEASED by bridge ${active.SessionBridgeID} (agentSession ${active.AgentSessionID}) — next addressed agent can now take it`, verboseOnly: true });
        }
        active.HoldsFloor = false;
        // Floor freed → trigger the next agent the moderator queued for this turn (serialized speaking). Skipped
        // when the caller (a skipped trigger inside drainSpeakerQueue) will itself advance the queue — avoids a
        // double drain.
        if (active.RoomKey && held && !skipDrain) {
            this.drainSpeakerQueue(active.RoomKey);
        }
    }

    /**
     * Elects this session as its room's transcript **scribe** iff a transcript sink is registered, the
     * session has a room key, and no scribe exists for that room yet. Exactly one scribe per room writes the
     * unified transcript, so a multi-agent room records one copy (the scribe hears everyone), not N.
     *
     * @param active The freshly connected session.
     */
    private electTranscriptScribe(active: ActiveBridgeSession): void {
        if (active.TranscriptSink || !this.transcriptSink || !active.RoomKey) {
            return; // a session with its own sink never takes part in the room's scribe election
        }
        const roomKey = active.RoomKey.toLowerCase();
        if (!this.roomScribes.has(roomKey)) {
            this.roomScribes.set(roomKey, active.SessionBridgeID);
            active.IsTranscriptScribe = true;
            LogStatus(`[AIBridgeEngine] Bridge ${active.SessionBridgeID} is the transcript scribe for its room.`);
        }
    }

    /**
     * Releases this session's scribe role on teardown and HANDS OFF to another live session in the same
     * room (so the transcript continues when the original scribe leaves a still-occupied room). No-op when
     * the session wasn't the scribe. Called during disconnect while the session is still in the active map.
     *
     * @param active The session being torn down.
     */
    private releaseTranscriptScribe(active: ActiveBridgeSession): void {
        if (!active.RoomKey) {
            return;
        }
        const roomKey = active.RoomKey.toLowerCase();
        if (this.roomScribes.get(roomKey) !== active.SessionBridgeID) {
            return; // not the scribe
        }
        this.roomScribes.delete(roomKey);
        active.IsTranscriptScribe = false;
        for (const other of this.activeSessions.values()) {
            if (other !== active && !other.Ending && !other.TranscriptSink && other.RoomKey?.toLowerCase() === roomKey) {
                this.roomScribes.set(roomKey, other.SessionBridgeID);
                other.IsTranscriptScribe = true;
                LogStatus(`[AIBridgeEngine] Transcript scribe handed to bridge ${other.SessionBridgeID} (prior scribe left).`);
                return;
            }
        }
    }

    /**
     * Emits one FINAL transcript line to the registered sink — only from the room's scribe, so the room
     * gets a single unified transcript. The scribe's OWN speech (`assistant`) is attributed to it; everything
     * it hears (`user`) is recorded as heard. Best-effort: a sink failure is logged, never fatal to media.
     *
     * @param active The scribe session.
     * @param t The final transcript line.
     */
    private emitTranscriptLine(
        active: ActiveBridgeSession,
        t: RealtimeTranscript,
        utteranceStartMs: number,
        utteranceEndMs: number,
    ): void {
        if (t.IsThought === true) {
            return;
        }
        const sink = active.TranscriptSink ?? (active.IsTranscriptScribe ? this.transcriptSink : undefined);
        if (!sink || !active.RoomKey) {
            return;
        }
        const text = (t.Text ?? '').trim();
        if (!text) {
            return;
        }
        const isAgentSpeech = t.Role === 'assistant';
        void Promise.resolve(
            sink(
                {
                    RoomKey: active.RoomKey,
                    AgentSessionID: active.AgentSessionID,
                    AgentID: active.AgentID,
                    IsAgentSpeech: isAgentSpeech,
                    // The bot's own speech is labeled with its participant id; a 'user' line is attributed to
                    // the last inbound speaker (diarization) so the transcript records WHO said it, not just
                    // "a user". Falls back to undefined when the provider doesn't diarize.
                    SpeakerParticipantID: isAgentSpeech ? active.BotParticipantID : active.LastInboundSpeaker,
                    Text: text,
                    ReplacesPrevious: t.ReplacesPrevious,
                    IsThought: t.IsThought,
                    Kind: t.Kind,
                    UtteranceStartMs: utteranceStartMs,
                    UtteranceEndMs: utteranceEndMs,
                },
                active.ContextUser,
                active.MetadataProvider,
            ),
        ).catch((err) =>
            LogError(
                `[AIBridgeEngine] transcript sink failed for bridge ${active.SessionBridgeID}: ` +
                    `${err instanceof Error ? err.message : String(err)}`,
            ),
        );
    }

    // ──────────────────────────────────────────────────────────────────────────────
    // THE CHANNEL PLANE — Part A: generic wiring of the Phase 2 server-side channels.
    // ──────────────────────────────────────────────────────────────────────────────

    /**
     * Wires the session's server-side channel plane (Phase 2's `RealtimeChannelServerHost` +
     * `MeetingControlsChannelServer`) to this bridged session — the generic, platform-agnostic
     * integration the Phase 2 agent flagged as the bridge-server follow-up.
     *
     * When a {@link IBridgeChannelHost} was supplied, this:
     * 1. Resolves the driver's optional Meeting Controls event source
     *    ({@link BaseRealtimeBridge.GetMeetingControlsEventSource}) — non-null only for drivers that
     *    contribute a facilitator surface.
     * 2. Captures the realtime session's `SendContextNote` perception sink (when the provider supports
     *    mid-session context injection) so channel perception reaches the model.
     * 3. Calls {@link IBridgeChannelHost.StartSessionChannels} to register the session's channels and
     *    construct + bind the Meeting Controls channel to the event source.
     * 4. Reads the contributed server-channel tools and binds the per-session executor onto the
     *    {@link ActiveBridgeSession}, so the runner-constructing layer registers them as
     *    `RealtimeSessionRunner.ServerChannelTools` and routes `ExecuteServerChannelTool` here.
     *
     * Failure posture mirrors the channel plane itself: a channel-host error is logged and never
     * propagates — the live media plane (the call/meeting) must not break because a channel failed.
     *
     * @param active The live bridged session to wire channels for.
     */
    private async wireChannelPlane(active: ActiveBridgeSession): Promise<void> {
        const host = active.ChannelHost;
        if (!host) {
            return; // IRealtimeSession-only caller — no channel plane to wire (back-compat).
        }
        try {
            const meetingControls = active.Bridge.GetMeetingControlsEventSource();
            // The model perceives channel events via SendContextNote when the provider supports it.
            const sink = active.RealtimeSession.SendContextNote
                ? (text: string) => active.RealtimeSession.SendContextNote?.(text)
                : undefined;

            await host.StartSessionChannels(active.AgentSessionID, meetingControls, sink);

            if (active.Ending) {
                await this.closeChannelPlane(active);
                return;
            }

            active.ServerChannelTools = host.GetSessionServerTools(active.AgentSessionID) ?? [];
            active.ExecuteServerChannelTool = (toolName: string, argsJson: string) =>
                host.ExecuteSessionServerTool(active.AgentSessionID, toolName, argsJson);

            LogStatus(
                `[AIBridgeEngine] Channel plane wired for bridge ${active.SessionBridgeID}: ` +
                    `${active.ServerChannelTools.length} server-channel tool(s)` +
                    `${meetingControls ? ' (incl. Meeting Controls)' : ''}.`,
            );
        } catch (err) {
            LogError(
                `[AIBridgeEngine] Channel-plane wiring failed for bridge ${active.SessionBridgeID} ` +
                    `(media plane unaffected): ${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }

    /**
     * Closes the session's server-side channels through the channel host (best-effort; teardown must
     * never throw). Invoked from {@link disconnectDriver} so every stop path — explicit, janitor,
     * shutdown — releases the channel plane.
     *
     * @param active The live bridged session whose channels to close.
     */
    private async closeChannelPlane(active: ActiveBridgeSession): Promise<void> {
        if (!active.ChannelHost) {
            return;
        }
        try {
            await active.ChannelHost.CloseSessionChannels(active.AgentSessionID);
        } catch (err) {
            LogError(
                `[AIBridgeEngine] Channel-plane close failed for bridge ${active.SessionBridgeID}: ` +
                    `${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }

    // ──────────────────────────────────────────────────────────────────────────────
    // Janitor — orphan reconciliation + stale-session sweep.
    // ──────────────────────────────────────────────────────────────────────────────

    /**
     * Reaps **live, same-process** sessions that have gone stale — idle past {@link SESSION_IDLE_TTL_MS}
     * (no inbound transcript) or running past {@link SESSION_MAX_DURATION_MS}. This is the same-process
     * complement to {@link ReconcileOrphans} (prior-boot orphans): it covers a missed leave event, a
     * rosterless transport with no occupancy signal, and "the bot joined but nobody came." Each reap routes
     * through {@link StopBridgeSession} using the session's own user/provider, so the co-agent run finalizes.
     *
     * Tolerant: a single failed stop is logged and the sweep continues. Safe to call on any cadence.
     *
     * @param nowMs Current epoch-ms (injectable for tests; defaults to `Date.now()`).
     * @returns The number of stale sessions reaped.
     */
    public async SweepStaleSessions(nowMs: number = Date.now()): Promise<number> {
        const stale = [...this.activeSessions.values()].filter(
            (s) => nowMs - s.LastActivityMs > this.idleTtlMs || nowMs - s.ConnectedAtMs > this.maxDurationMs,
        );
        let reaped = 0;
        for (const active of stale) {
            const idle = nowMs - active.LastActivityMs > this.idleTtlMs;
            LogStatus(
                `[AIBridgeEngine] Stale sweep reaping bridge ${active.SessionBridgeID} ` +
                    `(${idle ? 'idle' : 'max-duration'}) — auto-leaving.`,
            );
            try {
                await this.StopBridgeSession(active.SessionBridgeID, 'HostEnded', active.ContextUser, active.MetadataProvider);
                reaped++;
            } catch (err) {
                LogError(
                    `[AIBridgeEngine] stale sweep stop failed for ${active.SessionBridgeID}: ` +
                        `${err instanceof Error ? err.message : String(err)}`,
                );
            }
        }
        return reaped;
    }

    /**
     * Starts the self-scheduled stale-session sweep ({@link SweepStaleSessions} every
     * {@link STALE_SWEEP_INTERVAL_MS}). Idempotent — calling again is a no-op while a sweep is scheduled.
     * The host opts in once at startup; {@link StopStaleSessionSweep} cancels it (e.g. for tests/shutdown).
     */
    public StartStaleSessionSweep(intervalMs: number = STALE_SWEEP_INTERVAL_MS): void {
        if (this.staleSweepTimer) {
            return;
        }
        this.staleSweepTimer = setInterval(() => {
            void this.SweepStaleSessions()
                .then(() => this.HeartbeatLiveSessions())
                .catch((err) => LogError(`[AIBridgeEngine] stale sweep tick failed: ${err instanceof Error ? err.message : String(err)}`));
        }, intervalMs);
        // Don't keep the process alive solely for the sweep (Node-only; guarded for non-Node hosts).
        (this.staleSweepTimer as { unref?: () => void })?.unref?.();
    }

    /**
     * Refreshes `LastActiveAt` on the agent-session row of every live bridge that has not been touched for
     * {@link SESSION_HEARTBEAT_INTERVAL_MS}. The host session janitor closes sessions idle past its threshold; a
     * long phone call writes nothing else to the row, so without this it would be closed (and its run finalized)
     * mid-call. Tolerant: a failed write is logged and the rest are still touched.
     *
     * @param nowMs Current epoch-ms (injectable for tests).
     * @returns The number of rows refreshed.
     */
    public async HeartbeatLiveSessions(nowMs: number = Date.now()): Promise<number> {
        let touched = 0;
        for (const active of this.activeSessions.values()) {
            if (nowMs - active.LastSessionHeartbeatMs < SESSION_HEARTBEAT_INTERVAL_MS) {
                continue;
            }
            active.LastSessionHeartbeatMs = nowMs;
            if (await this.touchAgentSession(active)) {
                touched++;
            }
        }
        return touched;
    }

    /** Writes `LastActiveAt = now` on the session's agent-session row. Returns whether it saved. */
    private async touchAgentSession(active: ActiveBridgeSession): Promise<boolean> {
        const provider = active.MetadataProvider;
        if (!provider || !active.AgentSessionID) {
            return false;
        }
        try {
            const row = await provider.GetEntityObject<MJAIAgentSessionEntity>(AGENT_SESSION_ENTITY, active.ContextUser);
            if (!(await row.Load(active.AgentSessionID))) {
                return false;
            }
            row.LastActiveAt = new Date();
            if (await row.Save()) {
                return true;
            }
            LogError(`[AIBridgeEngine] session heartbeat save failed for ${active.AgentSessionID}: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        } catch (err) {
            LogError(`[AIBridgeEngine] session heartbeat failed for ${active.AgentSessionID}: ${err instanceof Error ? err.message : String(err)}`);
        }
        return false;
    }

    /**
     * Reconciles prior-boot orphans ({@link ReconcileOrphans}) once now and then every
     * {@link ORPHAN_RECONCILE_INTERVAL_MS}. Idempotent — a no-op while already scheduled. The timer is `unref`'d.
     *
     * The host calls it once it owns its instance, so that no other live process can be that instance: MJServer calls
     * it after the server listens on its port. {@link HandleStartup} does not start it.
     *
     * @param contextUser The user the reconciliation writes run as.
     * @param provider The metadata provider for the reads/writes.
     * @param intervalMs How often to reconcile after the first pass.
     */
    public StartOrphanReconciliation(contextUser: UserInfo, provider: IMetadataProvider, intervalMs: number = ORPHAN_RECONCILE_INTERVAL_MS): void {
        if (this.orphanReconcileTimer) {
            return;
        }
        const tick = (): void => {
            void this.ReconcileOrphans(contextUser, provider).catch((err) =>
                LogError(`[AIBridgeEngine] orphan reconciliation failed: ${err instanceof Error ? err.message : String(err)}`),
            );
        };
        tick();
        this.orphanReconcileTimer = setInterval(tick, intervalMs);
        (this.orphanReconcileTimer as { unref?: () => void })?.unref?.();
    }

    /** Cancels the periodic orphan reconciliation, if running. */
    public StopOrphanReconciliation(): void {
        if (this.orphanReconcileTimer) {
            clearInterval(this.orphanReconcileTimer);
            this.orphanReconcileTimer = undefined;
        }
    }

    /** Cancels the self-scheduled stale-session sweep, if running. */
    public StopStaleSessionSweep(): void {
        if (this.staleSweepTimer) {
            clearInterval(this.staleSweepTimer);
            this.staleSweepTimer = undefined;
        }
    }

    /**
     * Force-closes the `Connected`/`Connecting` bridges an **earlier boot of this instance** left, stamping
     * `CloseReason = 'Janitor'` and finalizing each one's co-agent run. Mirrors `SessionJanitor.RunStartupRecovery`:
     * a crash/redeploy vaporizes the in-memory driver sockets but leaves the durable rows reading `Connected`
     * forever; this reconciles them.
     *
     * Ownership comes from the injected {@link IHostInstanceIdentity}: the read is narrowed to the rows under its
     * instance prefix other than this boot's, and a row is closed only when
     * {@link IHostInstanceIdentity.IsPriorBoot} says another boot of this instance stamped it. Another instance's
     * bridges (another MJAPI on this host, or on another host) are never touched, live or not.
     *
     * Run it only once this process owns its instance; {@link StartOrphanReconciliation} schedules it.
     *
     * @param contextUser The system user the reconciliation writes run as.
     * @param provider The metadata provider for the reconciliation reads/writes.
     * @returns The number of orphaned bridges closed.
     */
    public async ReconcileOrphans(contextUser: UserInfo, provider: IMetadataProvider): Promise<number> {
        const identity = this.hostIdentity;
        const prefix = EscapeSQLString(identity.GetInstancePrefix());
        const current = EscapeSQLString(identity.GetHostInstanceID());
        const filter =
            `Status IN ('Connecting','Connected') ` +
            `AND HostInstanceID LIKE '${prefix}%' ` +
            `AND HostInstanceID <> '${current}'`;

        const rows = await this.loadOrphanRows(filter, contextUser, provider);
        let closed = 0;
        for (const row of rows) {
            // The LIKE narrows the read; the identity decides, since LIKE reads a `_` in a host name as any character.
            if (!identity.IsPriorBoot(row.HostInstanceID)) {
                continue;
            }
            const ok = await this.markBridgeDisconnected(row.ID, 'Janitor', contextUser, provider);
            if (ok) {
                closed++;
            }
        }
        if (closed > 0) {
            LogStatus(
                `[AIBridgeEngine] Janitor reconciled ${closed} orphaned bridge(s) from an earlier boot of this instance ` +
                    `(${identity.GetInstancePrefix()})`,
            );
        }
        return closed;
    }

    /** Loads the bridge rows the janitor filter matches: the candidates {@link ReconcileOrphans} checks one by one. */
    private async loadOrphanRows(
        filter: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJAIAgentSessionBridgeEntity[]> {
        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<MJAIAgentSessionBridgeEntity>(
            {
                EntityName: SESSION_BRIDGE_ENTITY,
                ExtraFilter: filter,
                ResultType: 'entity_object',
            },
            contextUser,
        );
        if (!result.Success) {
            LogError(`[AIBridgeEngine] ReconcileOrphans load failed: ${result.ErrorMessage}`);
            return [];
        }
        return result.Results;
    }

    // ──────────────────────────────────────────────────────────────────────────────
    // Driver resolution + bridge-row persistence.
    // ──────────────────────────────────────────────────────────────────────────────

    /**
     * Binds the SDK factory onto a resolved driver before `Connect`. Precedence: a per-session
     * {@link StartBridgeSessionParams.BindSdk} override wins; otherwise the provider's registered native
     * binding from the {@link BridgeNativeSdkRegistry} is applied. When neither exists the driver keeps its
     * default factory (which fails loudly at connect if it actually needs an SDK — e.g. LoopbackBridge has
     * no SDK and needs no binding, so this is a harmless no-op for it).
     *
     * @param params The start params (its `BindSdk` is the override).
     * @param driver The resolved driver to bind onto.
     */
    private bindDriverSdk(params: StartBridgeSessionParams, driver: BaseRealtimeBridge): void {
        const override: BridgeNativeSdkBinding | undefined = params.BindSdk;
        if (override) {
            override(driver);
            return;
        }
        BridgeNativeSdkRegistry.Instance.Apply(params.Provider.DriverClass, driver);
    }

    /**
     * Resolves the concrete bridge driver for a provider via the MJ `ClassFactory`, keyed by the
     * provider's `DriverClass`.
     *
     * @param provider The provider whose `DriverClass` selects the driver.
     * @returns The instantiated driver.
     * @throws When no driver is registered under the provider's `DriverClass`.
     */
    private resolveDriver(provider: MJAIBridgeProviderEntity): BaseRealtimeBridge {
        const driverClass = provider.DriverClass;
        // ClassFactory.CreateInstance FALLS BACK to the (abstract) base class when no driver is
        // registered under the key — it never returns null for a non-null base. So we must verify a
        // concrete registration exists first, otherwise we'd return an unusable abstract instance and
        // fail later with an opaque "Connect is not a function".
        const registration = MJGlobal.Instance.ClassFactory.GetRegistration(BaseRealtimeBridge, driverClass);
        if (!registration) {
            throw new Error(
                `No bridge driver registered for DriverClass '${driverClass}' (provider '${provider.Name}').`,
            );
        }
        const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseRealtimeBridge>(
            BaseRealtimeBridge,
            driverClass,
        );
        if (!driver) {
            throw new Error(
                `Failed to instantiate bridge driver '${driverClass}' (provider '${provider.Name}').`,
            );
        }
        return driver;
    }

    /**
     * Builds the {@link RealtimeBridgeContext} handed to the driver's `Connect` from the start params
     * and the provider's typed `SupportedFeatures`.
     *
     * @param params The session parameters.
     * @returns The bridge context.
     */
    private buildBridgeContext(params: StartBridgeSessionParams): RealtimeBridgeContext {
        // Carry the realtime model's audio format down to the media-transport driver so it resamples to the
        // rate the model actually consumes/emits (OpenAI 24 kHz; Gemini Live 16 kHz IN). Without this a
        // bridge feeds e.g. Gemini 24 kHz audio it can't parse and the agent never responds. Defaults keep
        // every existing driver/model on 24 kHz. See plans/realtime/realtime-core-host-convergence.md.
        return {
            Features: params.Provider.SupportedFeaturesObject ?? {},
            ProviderName: params.Provider.Name,
            Address: params.Address,
            Configuration: {
                ...params.Configuration,
                InboundSampleRate: params.RealtimeSession.InputSampleRate ?? 24000,
                OutboundSampleRate: params.RealtimeSession.OutputSampleRate ?? 24000,
                // The model's video facts, for a driver that sends camera or screen frames: how many sources it may send
                // at once and how often. Read from the session, so the rate always comes from the model.
                InboundVideoStreams: InboundVideoStreamsOf(params.RealtimeSession.Capabilities),
                InboundVideoRate: InboundVideoRateOf(params.RealtimeSession.Capabilities),
            },
            ContextUser: params.ContextUser,
        };
    }

    /**
     * Resolves an existing `Scheduled`/`Pending` bridge row when supplied in `params`, or creates a
     * new `Pending` `AIAgentSessionBridge` row stamped with this host instance.
     */
    private async resolveOrCreateBridgeRow(
        params: StartBridgeSessionParams,
        addressingMode?: ResolvedTurnAddressingMode,
    ): Promise<MJAIAgentSessionBridgeEntity> {
        if (params.ExistingBridgeRow || params.ExistingBridgeRowID) {
            let row = params.ExistingBridgeRow;
            if (!row) {
                const provider = params.MetadataProvider;
                if (!provider) {
                    throw new Error('AIBridgeEngine.StartBridgeSession requires a MetadataProvider.');
                }
                row = await provider.GetEntityObject<MJAIAgentSessionBridgeEntity>(
                    SESSION_BRIDGE_ENTITY,
                    params.ContextUser,
                );
                const loaded = await row.Load(params.ExistingBridgeRowID!);
                if (!loaded) {
                    throw new Error(`AIAgentSessionBridge ${params.ExistingBridgeRowID} not found.`);
                }
            }
            if (row.Status !== 'Scheduled' && row.Status !== 'Pending') {
                throw new Error(
                    `AIAgentSessionBridge ${row.ID} cannot be started from status '${row.Status}'.`,
                );
            }
            row.HostInstanceID = this.hostIdentity.GetHostInstanceID();
            if (params.TurnMode) {
                row.TurnMode = params.TurnMode;
            }
            if (addressingMode) {
                row.TurnAddressing = addressingMode;
            }
            if (params.Address) {
                row.Address = params.Address;
            }
            return row;
        }
        return this.createBridgeRow(params, addressingMode);
    }

    /**
     * Creates the `AIAgentSessionBridge` row as `Pending`, stamped with the host instance for affinity.
     *
     * @param params The session parameters.
     * @returns The saved bridge row.
     * @throws When the row cannot be created (no metadata provider, or save failure).
     */
    private async createBridgeRow(
        params: StartBridgeSessionParams,
        addressingMode?: ResolvedTurnAddressingMode,
    ): Promise<MJAIAgentSessionBridgeEntity> {
        const provider = params.MetadataProvider;
        if (!provider) {
            throw new Error('AIBridgeEngine.StartBridgeSession requires a MetadataProvider.');
        }
        const row = await provider.GetEntityObject<MJAIAgentSessionBridgeEntity>(
            SESSION_BRIDGE_ENTITY,
            params.ContextUser,
        );
        row.NewRecord();
        row.AgentSessionID = params.AgentSessionID;
        row.ProviderID = params.Provider.ID;
        row.Direction = params.Direction ?? 'Outbound';
        row.JoinMethod = params.JoinMethod ?? 'OnDemand';
        row.TurnMode = params.TurnMode ?? 'Passive';
        row.TurnAddressing = addressingMode ?? 'Regex';
        row.Address = params.Address;
        row.Status = 'Pending';
        row.HostInstanceID = this.hostIdentity.GetHostInstanceID();

        const saved = await row.Save();
        if (!saved) {
            throw new Error(
                `Failed to create AIAgentSessionBridge: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        return row;
    }

    /**
     * Transitions a bridge row to a new `Status` and persists it. The move to `Connecting` is the claim on the
     * row: it is saved with an enforced concurrency check, so when two hosts start one row, the second host's
     * `HostInstanceID` conflicts with the stored one and its save fails.
     *
     * @param row The bridge row to transition.
     * @param status The target status.
     * @param params The session parameters (carry the context user for the save).
     */
    private async transitionStatus(
        row: MJAIAgentSessionBridgeEntity,
        status: MJAIAgentSessionBridgeEntity['Status'],
        params: StartBridgeSessionParams,
    ): Promise<void> {
        row.Status = status;
        const options = new EntitySaveOptions();
        if (status === 'Connecting') {
            options.ConcurrencyCheck = 'enforce';
        }
        const saved = await row.Save(options);
        if (!saved) {
            throw new Error(
                `Failed to transition bridge ${row.ID} to '${status}': ` +
                    `${row.LatestResult?.CompleteMessage ?? 'unknown error'} (user ${params.ContextUser?.Email ?? 'n/a'})`,
            );
        }
    }

    /** Stamps a bridge row `Failed` (best-effort) after a connect failure, logging the cause. */
    private async failBridgeRow(
        row: MJAIAgentSessionBridgeEntity,
        params: StartBridgeSessionParams,
        causeMessage: string,
    ): Promise<void> {
        LogError(
            `[AIBridgeEngine] Bridge ${row.ID} failed to connect via ${params.Provider.Name}: ${causeMessage}`,
        );
        try {
            row.Status = 'Failed';
            row.CloseReason = 'Error';
            row.DisconnectedAt = new Date();
            await row.Save();
        } catch (err) {
            LogError(`[AIBridgeEngine] failed to stamp bridge ${row.ID} as Failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    /** Releases a live session's bridge and closes its model session, tolerant of teardown errors. */
    private async disconnectDriver(active: ActiveBridgeSession, reason: BridgeDisconnectReason): Promise<void> {
        await this.releaseBridge(active, reason);
        // Close the realtime model session too — releases the provider connection AND triggers the
        // co-agent run/prompt-run finalizer the agent layer wrapped onto Close() (otherwise the run dangles
        // in `Running` and the model socket leaks). Tolerant: a provider Close error must not block teardown.
        try {
            await active.RealtimeSession.Close();
        } catch (err) {
            LogError(
                `[AIBridgeEngine] realtime session Close failed for bridge ${active.SessionBridgeID}: ` +
                    `${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }

    /** Takes a session out of its room, closes its channels and disconnects its driver. Leaves the model session open. */
    private async releaseBridge(active: ActiveBridgeSession, reason: BridgeDisconnectReason): Promise<void> {
        // Cancel any pending auto-leave timer or greeting suppression window so neither fires after teardown.
        this.disposeGreetingSuppression(active);
        if (active.LeaveGraceTimer) {
            clearTimeout(active.LeaveGraceTimer);
            active.LeaveGraceTimer = undefined;
        }
        active.DtmfCoalescer?.Dispose();
        // Hand the transcript scribe role to another live session in the room (if this was the scribe), so a
        // multi-agent room keeps recording after the first agent leaves. Done before the active map removal.
        this.releaseTranscriptScribe(active);
        // Drop out of the floor-control roster: release the floor if held (so a remaining agent isn't
        // blocked) and unregister so the room's membership count stays accurate.
        this.releaseRoomFloor(active);
        if (active.RoomKey) {
            this.roomCoordinator.UnregisterRoomParticipant(active.RoomKey, active.AgentSessionID);
            // Last agent out → drop the room's moderator state (lookback/queue/counter). A still-occupied room
            // keeps its lookback so the conversation thread survives one agent leaving.
            if (this.roomAgents(active.RoomKey).filter((a) => a.SessionBridgeID !== active.SessionBridgeID && !a.Ending).length === 0) {
                this.clearRoomModeratorState(active.RoomKey, true);
            }
        }
        // Close the channel plane first so its post-close hooks see the session still mid-teardown,
        // then release the driver's media plane.
        await this.closeChannelPlane(active);
        await this.disconnectBridge(active.Bridge, active.SessionBridgeID, reason);
    }

    /** Disconnects a driver; a driver error is logged. */
    private async disconnectBridge(bridge: BaseRealtimeBridge, bridgeID: string, reason: BridgeDisconnectReason): Promise<void> {
        try {
            await bridge.Disconnect(reason);
        } catch (err) {
            LogError(
                `[AIBridgeEngine] driver Disconnect failed for bridge ${bridgeID}: ` +
                    `${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }

    /**
     * Loads a bridge row and transitions it to `Disconnected` with the supplied `CloseReason`,
     * stamping `DisconnectedAt`. Idempotent — an already-`Disconnected`/`Failed` row is left untouched
     * and reported as success.
     *
     * @param sessionBridgeID The bridge row id.
     * @param reason The close reason to stamp.
     * @param contextUser The user the write runs as.
     * @param provider The metadata provider for the load/save.
     * @returns `true` when the row is (or already was) in a terminal disconnected state.
     */
    private async markBridgeDisconnected(
        sessionBridgeID: string,
        reason: BridgeDisconnectReason,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<boolean> {
        if (!provider) {
            LogError(`[AIBridgeEngine] markBridgeDisconnected requires a metadata provider (bridge ${sessionBridgeID}).`);
            return false;
        }
        const row = await provider.GetEntityObject<MJAIAgentSessionBridgeEntity>(SESSION_BRIDGE_ENTITY, contextUser);
        const loaded = await row.Load(sessionBridgeID);
        if (!loaded) {
            return false;
        }
        if (row.Status === 'Disconnected' || row.Status === 'Failed') {
            return true; // idempotent — already terminal, keep the original reason.
        }
        const agentSessionID = row.AgentSessionID;
        row.Status = 'Disconnected';
        row.CloseReason = reason;
        row.DisconnectedAt = new Date();
        const saved = await row.Save();
        if (!saved) {
            LogError(
                `[AIBridgeEngine] markBridgeDisconnected save failed for ${sessionBridgeID}: ` +
                    `${row.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        // Finalize the co-agent run(s) for this session on EVERY teardown path. The same-process `Close()`
        // already finalized them (so this is a no-op there), but the orphan/cross-host reaps reach here
        // WITHOUT a live session — this is the only place their dangling `Running` co-agent run gets closed.
        // Tolerant: a finalizer failure must never block the disconnect bookkeeping.
        if (saved && this.runFinalizer && agentSessionID) {
            try {
                await this.runFinalizer(agentSessionID, reason !== 'Error', contextUser, provider);
            } catch (err) {
                LogError(
                    `[AIBridgeEngine] session run finalizer failed for ${sessionBridgeID}: ` +
                        `${err instanceof Error ? err.message : String(err)}`,
                );
            }
        }
        return saved;
    }

    // ──────────────────────────────────────────────────────────────────────────────
    // Greeting inbound-audio suppression & bounded mid-window recovery re-trigger.
    // ──────────────────────────────────────────────────────────────────────────────

    /** Validates and normalizes {@link StartBridgeSessionParams.SuppressInboundAudioDuringGreeting}. */
    private normalizeGreetingSuppressionOptions(
        option: StartBridgeSessionParams['SuppressInboundAudioDuringGreeting'],
    ): Required<Pick<GreetingInboundSuppressionOptions, 'Mode' | 'MaxDurationMs' | 'ReadyTimeoutMs' | 'MaxBufferedFrames'>> &
        Pick<GreetingInboundSuppressionOptions, 'GreetingInstructions' | 'OnTriggerGreeting'> |
        null {
        if (!option) {
            return null;
        }
        const raw: GreetingInboundSuppressionOptions = option === true ? {} : option;
        const maxDurationMs = raw.MaxDurationMs ?? DEFAULT_GREETING_SUPPRESSION_MAX_MS;
        if (typeof maxDurationMs !== 'number' || !Number.isFinite(maxDurationMs) || maxDurationMs < 0) {
            throw new RangeError('SuppressInboundAudioDuringGreeting.MaxDurationMs must be a finite non-negative number');
        }
        const readyTimeoutMs = raw.ReadyTimeoutMs ?? DEFAULT_GREETING_READY_TIMEOUT_MS;
        if (typeof readyTimeoutMs !== 'number' || !Number.isFinite(readyTimeoutMs) || readyTimeoutMs <= 0) {
            throw new RangeError('SuppressInboundAudioDuringGreeting.ReadyTimeoutMs must be a finite positive number');
        }
        const maxBufferedFrames = raw.MaxBufferedFrames ?? DEFAULT_GREETING_BUFFER_MAX_FRAMES;
        if (typeof maxBufferedFrames !== 'number' || !Number.isFinite(maxBufferedFrames)) {
            throw new RangeError('SuppressInboundAudioDuringGreeting.MaxBufferedFrames must be a finite integer >= 1');
        }
        const flooredMaxBufferedFrames = Math.floor(maxBufferedFrames);
        if (flooredMaxBufferedFrames < 1) {
            throw new RangeError('SuppressInboundAudioDuringGreeting.MaxBufferedFrames must be a finite integer >= 1');
        }
        return {
            Mode: raw.Mode ?? 'drop',
            MaxDurationMs: maxDurationMs,
            ReadyTimeoutMs: readyTimeoutMs,
            MaxBufferedFrames: flooredMaxBufferedFrames,
            GreetingInstructions: raw.GreetingInstructions,
            OnTriggerGreeting: raw.OnTriggerGreeting,
        };
    }

    /** Creates the per-session runtime state for inbound-audio greeting suppression. */
    private createGreetingSuppressionState(
        config: NonNullable<ReturnType<AIBridgeEngine['normalizeGreetingSuppressionOptions']>>,
    ): GreetingSuppressionState {
        const active = config.MaxDurationMs > 0;
        return {
            Active: active,
            Completed: !active,
            Mode: config.Mode,
            MaxDurationMs: config.MaxDurationMs,
            ReadyTimeoutMs: config.ReadyTimeoutMs,
            MaxBufferedFrames: config.MaxBufferedFrames,
            GreetingInstructions: config.GreetingInstructions,
            OnTriggerGreeting: config.OnTriggerGreeting,
            BufferedFrames: [],
            ReleaseReason: active ? undefined : 'failsafe',
        };
    }

    /** Arms the hard-max failsafe timer so suppression always releases even if the greeting stalls. */
    private armGreetingFailsafeTimer(active: ActiveBridgeSession): void {
        const state = active.GreetingSuppression;
        if (!state || !state.Active || state.FailsafeTimer) {
            return;
        }
        state.FailsafeTimer = setTimeout(() => {
            state.FailsafeTimer = undefined;
            if (!active.Ending && state.Active) {
                LogStatus(`[AIBridgeEngine] greeting suppression failsafe (${state.MaxDurationMs}ms) expired for bridge ${active.SessionBridgeID}; releasing inbound audio.`);
                this.releaseGreetingSuppression(active, 'failsafe');
            }
        }, state.MaxDurationMs);
        (state.FailsafeTimer as { unref?: () => void })?.unref?.();
    }

    /**
     * Intercepts inbound audio frames while greeting suppression is active, applying explicit
     * `'drop'` vs `'buffer'` handling. Returns `true` when the frame was consumed by suppression.
     */
    private handleSuppressedInboundAudio(
        active: ActiveBridgeSession,
        frame: BridgeMediaFrame,
        chunk: ArrayBuffer | undefined,
    ): boolean {
        const state = active.GreetingSuppression;
        if (!state?.Active) {
            return false;
        }
        if (!chunk || active.Ending) {
            return true;
        }
        if (state.Mode === 'buffer') {
            while (state.BufferedFrames.length >= state.MaxBufferedFrames) {
                state.BufferedFrames.shift();
            }
            state.BufferedFrames.push({
                Data: chunk,
                Kind: 'audio',
                MimeType: frame.MimeType,
                TimestampMs: frame.TimestampMs,
            });
        }
        return true;
    }

    /** Triggers initial greeting on start, letting an already-ready `WaitForReady` fire before returning. */
    private async kickoffInitialGreeting(active: ActiveBridgeSession): Promise<void> {
        const promise = this.triggerGreetingWhenReady(active, active.RealtimeSession, { IsRecovery: false, Attempt: 0 });
        if (typeof active.RealtimeSession.WaitForReady === 'function') {
            await Promise.race([promise, Promise.resolve()]);
        } else {
            await promise;
        }
    }

    /** Awaits optional `IRealtimeSession.WaitForReady` and invokes the greeting trigger if still valid. */
    private async triggerGreetingWhenReady(
        active: ActiveBridgeSession,
        session: IRealtimeSession,
        context: GreetingTriggerContext,
    ): Promise<void> {
        const state = active.GreetingSuppression;
        if (!state || !state.Active) {
            return;
        }
        if (!state.OnTriggerGreeting && state.GreetingInstructions === undefined) {
            return;
        }
        state.ReadyAbortController?.abort('superseded by newer greeting trigger');
        const controller = new AbortController();
        state.ReadyAbortController = controller;
        try {
            if (typeof session.WaitForReady === 'function') {
                await session.WaitForReady(state.ReadyTimeoutMs, controller.signal);
            }
        } catch (err) {
            if (state.ReadyAbortController === controller) {
                state.ReadyAbortController = undefined;
            }
            if (active.Ending || active.RealtimeSession !== session || !state.Active || controller.signal.aborted) {
                return;
            }
            LogError(`[AIBridgeEngine] WaitForReady failed before greeting on bridge ${active.SessionBridgeID}: ${err instanceof Error ? err.message : String(err)}`);
            this.releaseGreetingSuppression(active, 'ready-failed');
            return;
        }
        if (state.ReadyAbortController === controller) {
            state.ReadyAbortController = undefined;
        }
        if (active.Ending || active.RealtimeSession !== session || !state.Active || controller.signal.aborted) {
            return;
        }
        await this.invokeGreetingTrigger(active, session, state, context);
    }

    /** Invokes the caller-supplied greeting hook or sends `GreetingInstructions` via `RequestSpokenTurn` / `RequestSpokenUpdate`. */
    private async invokeGreetingTrigger(
        active: ActiveBridgeSession,
        session: IRealtimeSession,
        state: GreetingSuppressionState,
        context: GreetingTriggerContext,
    ): Promise<void> {
        try {
            if (state.OnTriggerGreeting) {
                await state.OnTriggerGreeting(session, context);
            } else if (state.GreetingInstructions !== undefined) {
                if (typeof session.RequestSpokenTurn === 'function') {
                    session.RequestSpokenTurn(state.GreetingInstructions);
                } else if (typeof session.RequestSpokenUpdate === 'function') {
                    session.RequestSpokenUpdate(state.GreetingInstructions);
                }
            }
        } catch (err) {
            LogError(`[AIBridgeEngine] greeting trigger failed on bridge ${active.SessionBridgeID}: ${err instanceof Error ? err.message : String(err)}`);
            if (!active.Ending && active.RealtimeSession === session && state.Active) {
                this.releaseGreetingSuppression(active, 'ready-failed');
            }
        }
    }

    /** Releases greeting suppression, cancels timers/waits, and flushes buffered frames unless tearing down. */
    private releaseGreetingSuppression(active: ActiveBridgeSession, reason: GreetingSuppressionReleaseReason): void {
        const state = active.GreetingSuppression;
        if (!state || !state.Active) {
            return;
        }
        state.Active = false;
        state.Completed = true;
        state.ReleaseReason = reason;
        if (state.FailsafeTimer) {
            clearTimeout(state.FailsafeTimer);
            state.FailsafeTimer = undefined;
        }
        if (state.ReadyAbortController) {
            state.ReadyAbortController.abort(`greeting suppression released (${reason})`);
            state.ReadyAbortController = undefined;
        }
        if (reason === 'teardown' || active.Ending || state.Mode !== 'buffer') {
            state.BufferedFrames.length = 0;
            return;
        }
        if (active.ModelRecovering) {
            return;
        }
        this.flushPendingGreetingBuffer(active);
    }

    /** Flushes any buffered inbound audio frames to the active realtime session in FIFO order. */
    private flushPendingGreetingBuffer(active: ActiveBridgeSession): void {
        const state = active.GreetingSuppression;
        if (!state || state.Active || active.Ending || active.ModelRecovering || state.Mode !== 'buffer' || state.BufferedFrames.length === 0) {
            return;
        }
        const frames = state.BufferedFrames.splice(0, state.BufferedFrames.length);
        for (const frame of frames) {
            if (!active.Ending && !this.diagInbound.has(active.SessionBridgeID)) {
                this.diagInbound.add(active.SessionBridgeID);
                LogStatusEx({
                    message: `[AIBridgeEngine][diag] FIRST inbound media frame reached the agent (bridge ${active.SessionBridgeID}, track=audio-in). ${firstInboundFrameMeaning('audio-in')}`,
                    verboseOnly: true,
                });
            }
            try {
                active.RealtimeSession.SendInput(frame);
            } catch (err) {
                LogError(
                    `[AIBridgeEngine] Failed to flush buffered inbound audio frame on bridge ${active.SessionBridgeID}: ` +
                        `${err instanceof Error ? err.message : String(err)}`,
                );
                break;
            }
        }
    }

    /** Deterministically cleans up all greeting suppression timers, waits, and buffers during teardown. */
    private disposeGreetingSuppression(active: ActiveBridgeSession): void {
        const state = active.GreetingSuppression;
        if (!state) {
            return;
        }
        if (state.Active) {
            this.releaseGreetingSuppression(active, 'teardown');
            return;
        }
        if (state.FailsafeTimer) {
            clearTimeout(state.FailsafeTimer);
            state.FailsafeTimer = undefined;
        }
        if (state.ReadyAbortController) {
            state.ReadyAbortController.abort('bridge session disposed');
            state.ReadyAbortController = undefined;
        }
        state.BufferedFrames.length = 0;
    }
}

/** The realtime media plane a bridge track feeds: cameras and shared screens are both video to the model. */
function mediaKindOf(track: BridgeMediaTrackKind): RealtimeMediaKind {
    return track === 'video-in' || track === 'screen-in' ? 'video' : 'audio';
}

/**
 * The name a camera or screen gets in a note when its driver gave none, never its `SourceID`: the name for an unnamed
 * source in `@memberjunction/ai` ({@link UnnamedVideoSourceLabel}), which the LiveKit bridge also gives a person with no
 * display name.
 */
function fallbackVideoSourceLabel(track: BridgeMediaTrackKind): string {
    return UnnamedVideoSourceLabel(track === 'screen-in' ? 'screen' : 'camera');
}

/**
 * What a bridge's first inbound frame tells the diagnostic log: a camera or screen frame means the agent can see it, and
 * any other frame means the agent hears the room.
 */
function firstInboundFrameMeaning(track: BridgeMediaTrackKind): string {
    switch (track) {
        case 'video-in':
            return 'The agent can SEE your camera.';
        case 'screen-in':
            return 'The agent can SEE your screen.';
        default:
            return 'The agent is HEARING you.';
    }
}

/**
 * What a frame of the agent's video says about its video, for the bridge frame that carries it (`Width`, `Height`,
 * `KeyFrame`; absent means unknown), copied from the frame. An image always stands alone: a key frame. A chunk says
 * whether it is a key frame. An fMP4 init segment carries its own size (read from the piece itself, never from an earlier
 * stream) and no key frame: it holds no frame. An fMP4 fragment with video carries whether its first video frame is a key
 * frame and the size the stream's init segment gives the video track; an audio-only fragment, a fragment before any init,
 * or one the driver couldn't read carries nothing.
 *
 * @param frame The frame.
 * @param streamInit The init segment of the stream an fMP4 fragment belongs to, read.
 */
function frameVideoFacts(frame: RealtimeVideoFrame, streamInit: Fmp4Init | null | undefined): Pick<BridgeMediaFrame, 'Width' | 'Height' | 'KeyFrame'> {
    const ownSize = frame.Width && frame.Height ? { Width: frame.Width, Height: frame.Height } : {};
    if (frame.Kind === 'image') {
        return { ...ownSize, KeyFrame: true };
    }
    if (frame.Kind === 'chunk') {
        return { ...ownSize, KeyFrame: frame.KeyFrame };
    }
    if (frame.Piece === 'init') {
        return ownSize;
    }
    if (frame.KeyFrame === undefined) {
        return {};
    }
    const video = streamInit?.Tracks.find((track) => track.Handler === 'vide');
    const streamSize = video?.Width && video.Height ? { Width: video.Width, Height: video.Height } : {};
    return { ...streamSize, KeyFrame: frame.KeyFrame };
}

function buildPostToChatMessage(triggerText?: string, reason?: string): string {
    const cleanedReason = reason?.trim() ?? '';
    const cleanedTrigger = triggerText?.trim() ?? '';
    if (cleanedReason.length > 0 && cleanedTrigger.length > 0) {
        return `${cleanedReason} ("${cleanedTrigger.slice(0, 120)}")`;
    }
    return cleanedReason || cleanedTrigger;
}
