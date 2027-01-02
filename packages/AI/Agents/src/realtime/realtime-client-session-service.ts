import { ConversationHasCapabilityEnvelope, IsRealtimeRelayBlockedByCapabilityEnvelope } from '../helpers/AgentCapabilityEnvelopeHelper';
import { VerifyPriorConversationOwnershipForRecap } from '../helpers/ElevatedGuestPrincipal';
/**
 * @fileoverview Server-agnostic preparer + tool relay for a CLIENT-DIRECT realtime session
 * (the Realtime Co-Agent dual-topology design).
 *
 * In the client-direct topology the browser opens its OWN provider socket (e.g. WebRTC) using a
 * server-minted ephemeral token, but the **server** still owns the system prompt and tool set and
 * **executes** every tool call the browser relays back. This service is the server-side half of
 * that contract. It does two things:
 *
 * 1. {@link RealtimeClientSessionService.PrepareClientSession} — resolves the Realtime model,
 *    assembles the companion system prompt (co-agent prompt + target identity + history + memory),
 *    builds the realtime tool set (always including `invoke-target-agent`, plus allowed direct actions on dynamic-toolset drivers), and
 *    asks the model to mint a {@link ClientRealtimeSessionConfig} (ephemeral token + provider
 *    session config) the browser applies verbatim.
 * 2. {@link RealtimeClientSessionService.ExecuteRelayedTool} — executes a single tool call the
 *    browser relayed, routing it through the shared {@link RealtimeToolBroker} so the result is
 *    byte-for-byte identical to the server-bridged path. `invoke-target-agent` delegates to the
 *    target agent via {@link AgentRunner.RunAgent}; allowed direct actions execute via
 *    {@link ActionEngineServer.Instance.RunAction}; other tools return a structured "not available" result.
 *
 * **Why this duplicates BaseAgent.** The private helpers in `BaseAgent.executeRealtimeSession`
 * (model resolution, companion-prompt assembly, target-agent resolution, delegation) are the
 * server-bridged equivalents of the logic here, but they are `private` to `BaseAgent` and bound to
 * an in-flight `AIAgentRun`/`StartSession` lifecycle. This service mirrors that logic for the
 * client-direct topology, which has no server-side session loop. **A future refactor should extract
 * a shared `RealtimeSessionPreparer`** that both `BaseAgent` and this service consume, eliminating
 * the duplication. Until then, keep the two in sync intentionally.
 *
 * @module @memberjunction/ai-agents
 * @author MemberJunction.com
 */

import { UserInfo, IMetadataProvider, LogError, LogStatus, RunView, DatabaseProviderBase } from '@memberjunction/core';
import { ArtifactMetadataEngine, MJAIAgentRunStepEntity, MJAIAgentSessionEntity, MJArtifactEntity, MJApplicationEntity, MJConversationEntity, MJActionParamEntity } from '@memberjunction/core-entities';
import { BaseSingleton, MJGlobal, MJLruCache, UUIDsEqual, EscapeSQLString, NormalizeUUID } from '@memberjunction/global';
import { ActionEngineServer } from '@memberjunction/actions';
import {
    ActionParam,
    IsReadOnlyAction,
    MJActionEntityExtended,
    ResolveActionSideEffectLevel,
    RunActionParams,
    type ActionRunScope,
} from '@memberjunction/actions-base';
import {
    BaseRealtimeModel,
    BuildRealtimeRelayUrl,
    ChatMessage,
    ClientRealtimeCredentialRefreshResult,
    ClientRealtimeSessionConfig,
    GetAIAPIKey,
    AIAPIKey,
    AIAPIKeyResolver,
    AICredentialScope,
    CredentialScopeAllows,
    IRealtimeSession,
    IsZeroDataRetention,
    JSONObject,
    MinRealtimeOutputMode,
    REALTIME_RELAY_MAX_CONNECTIONS,
    REALTIME_RELAY_PATH,
    REALTIME_RELAY_SESSION_LIFETIME_SECONDS,
    RealtimeAvatarStatus,
    RealtimeProxyRegistry,
    RealtimeSessionParams,
    RealtimeToolCall,
    RealtimeToolDefinition,
    ResolveRealtimeProxyBaseWsUrl,
    ResolveRealtimeTiming,
    type RealtimeListenOnlyOptions,
    type RealtimeOutputMode,
} from '@memberjunction/ai';
import {
    AgentUserPolicyEngine,
    MJAIAgentEntityExtended,
    MJAIModelEntityExtended,
    MJAIAgentRunEntityExtended,
    MJAIPromptRunEntityExtended,
    AgentExecutionProgressCallback,
    ExecuteAgentResult,
    type ExecuteAgentParams,
    type InputArtifact,
    AppContextSnapshot,
    FormatAppContextNote,
    ResolvePromptRunUserID,
    GetPromptRunLogEntityObject,
    ClientToolMetadataFromDefinition,
    ParseAgentSettings,
    ResolveAppClientToolMetadata,
    ResolveClientTools,
    MinRealtimeToolPolicy,
    NormalizeRealtimeHostNarrowing,
    type ClientToolMetadata,
    type IAgentSettings,
    type RealtimeChannelCandidate,
    type RealtimeHostNarrowing,
    type RealtimeSessionClientPolicy,
    type RealtimeSessionClientTools,
    type RealtimeToolPolicy,
} from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import {
    RealtimeSessionCanShowAvatar,
    ResolveBridgedAvatarStatus,
    ResolveRealtimeAvatar,
    ResolveRealtimeAvatarStatus,
    WithoutUnseenAvatar,
    type RealtimeAvatarResolution,
} from './realtime-avatar-resolution';
import { ChooseRealtimeVendorForAvatar, ReadRealtimeVideoOutputRow, RealtimeModelShowsAvatar } from './realtime-video-output-gate';

import { AgentMemoryContextBuilder } from '../agent-memory-context-builder';
import { AgentRunner } from '../AgentRunner';
import { GovernedArtifactService } from '../GovernedArtifactService';
import { AgentRunWatchdog } from '../agent-run-watchdog';
import { DelegationNarrator } from './realtime-delegation-narrator';
import { FilterAllowedAgentsByCanRun } from './realtime-coagent-resolution';
import { BridgeRealtimeUsageRecorder } from './bridge-realtime-usage-recorder';
import { RealtimeSessionProvenanceRegistry } from './realtime-session-provenance';
import { ApplyRealtimePrivacyAuditFields, AssertRealtimePrivacyCompliance, CreatePrivacyAuthorizedRealtimeDriverSync, type RealtimePrivacyAuditFields } from './realtime-privacy-guard';
import { CollectDelegatedRunArtifacts, ExtractDirectActionArtifacts } from './realtime-artifact-helpers';
import {
    ExtractRelayTicketId,
    InstanceBoundMintSnapshotKind,
    RealtimeMintSnapshotRegistry,
    ToPersistedMintSnapshot,
    type InMemoryRealtimeMintSnapshot,
    type PersistedRealtimeMintSnapshot,
    type RefreshClientSessionCredentialInput,
    type RefreshClientSessionCredentialResult,
} from './realtime-mint-snapshot';
export {
    RealtimeMintSnapshotRegistry,
    type InMemoryRealtimeMintSnapshot,
    type PersistedRealtimeMintSnapshot,
    type RefreshClientSessionCredentialInput,
    type RefreshClientSessionCredentialResult,
};
import {
    RealtimeToolBroker,
    RealtimeToolBrokerDeps,
    INVOKE_TARGET_AGENT_TOOL_NAME,
    INVOKE_TARGET_AGENT_DESCRIPTION,
    BuildInteractiveSurfaceFraming,
    BuildRealtimeAgentFraming,
    RealtimeColleague,
    DelegateToTargetRequest,
    DelegatedResult,
    DelegatedRunArtifact,
    ToolExecutionResult
} from './realtime-tool-broker';
import {
    NARRATION_PROMPT_NAME,
    LEGACY_NARRATION_PROMPT_NAME,
    ResolveNarrationInstructionsTemplate
} from './realtime-narration';
import {
    RenderConversationArtifactsFramingFromMetadata,
    RenderMeetingFramingFromMetadata,
    ResolveDesktopControlNoteTemplate,
} from './realtime-prompts';
import {
    CombineRealtimeAbortSignals,
    MintSessionWithParallelObservability,
    ParseRealtimeDelegateRequestText,
    RenderCoAgentPromptText,
    SessionIncludesWhiteboard,
} from './realtime-session-startup-helpers';
import {
    BuildVoiceMannerSection,
    BuildAppRealtimeOverridesJson,
    DeepMergeConfigs,
    FindDeprecatedRealtimeVideoKeys,
    GetModelCatalogSessionSettings,
    GetDisclosureForTarget,
    GetNarrationPaceMs,
    GetProviderVoiceSettings,
    GetSessionTuningSettings,
    GetWatchesMeetingVideo,
    JSONObjectLike,
    RealtimeAllowedAgent,
    RealtimeCoAgentConfig,
    RealtimeDirectActionsConfig,
    ResolveEffectiveRealtimeConfig,
    MatchProviderVoiceSettings,
    GetDirectActionsConfig,
    IsActionAllowedForDirectInvocation
} from './realtime-coagent-config';
import {
    ListRealtimeVendorsForModel,
    RankRealtimeModelsForOutputMode,
    SelectRealtimeVendorForModel,
    RealtimeVendorSelection,
    RealtimeKeyFixHint,
} from './realtime-vendor-resolution';
import { RealtimePlatformCredentials, ResolveRealtimePlatformCredentials } from './realtime-platform-credentials';
import { AIEngineBase, MergeRealtimeUsageRecord, type RealtimeUsageMergeResult, type RealtimeUsageRecord } from '@memberjunction/ai-engine-base';
import { BuildSessionChannelPolicy, type RealtimeChannelRegistryRow } from './realtime-channel-policy';
import {
    IsNotetakerEnabledByOrg,
    IsNotetakerLiveCallAgentEnabledByOrg,
    IsNotetakerLiveCallAgentMintTarget,
} from '../notetaker/notetaker-org-governance';

/**
 * How many seconds of avatar video a run may store beyond its elapsed time: usage is client-reported, so the stored
 * output video seconds are capped at the run's elapsed time plus this grace (relays land a few seconds late).
 */
const VIDEO_SECONDS_GRACE = 30;

/**
 * How long closing a bridged (server-held) session waits for its model session to close before the session's runs are
 * finalized anyway, in milliseconds. A model session reports its last usage while it closes (a Gemini avatar session,
 * the seconds of video it has not reported yet), and the runs are priced from what was stored when they are finalized.
 */
export const BRIDGE_SESSION_CLOSE_WAIT_MS = 5_000;

/**
 * The co-agent and target pairs already named in the deprecated `realtime.video` keys line, so the line is logged once
 * per pair per process rather than on every session.
 */
const deprecatedVideoKeysLogged = new Set<string>();

/**
 * How many output video tokens one second of avatar video counts: Gemini counts 258 tokens a frame at 24 frames a
 * second, the rate the per-minute avatar price is derived from. The stored output video tokens are capped at the
 * seconds cap at this rate, because pricing uses them: they leave the cost row's output bucket, and a per-token avatar
 * price prices them. Raise it for a model that counts more.
 */
const VIDEO_TOKENS_PER_SECOND = 6192;

/**
 * Context passed to {@link PrepareClientSessionInput.ResolveHostTools} describing the
 * model, vendor, and driver resolved for the realtime session.
 */
export interface RealtimeHostToolsResolutionContext {
    /** The resolved model entity ID. */
    ModelID?: string;
    /** The resolved model vendor ID, if known. */
    ModelVendorID?: string;
    /** The resolved realtime driver class name (e.g. 'OpenAILiveRealtime'). */
    DriverClass?: string;
}

/**
 * Resolver callback signature for dynamically resolving host tools prior to session start.
 */
export type RealtimeHostToolsResolver = (resolved: RealtimeHostToolsResolutionContext) => RealtimeToolDefinition[] | undefined;

/** Recursive JSON value type used inside realtime config/payload parsing (avoids `any`/`unknown`). */
type RealtimeJsonScalar = string | number | boolean | null | undefined;
type RealtimeJsonValue = RealtimeJsonScalar | RealtimeJsonValue[] | { [key: string]: RealtimeJsonValue };
type RealtimeJsonObject = Record<string, RealtimeJsonValue>;

interface RunActionParamsWithProvider extends RunActionParams {
    Provider?: IMetadataProvider;
}

/**
 * Compact descriptor of an artifact already created or referenced in the conversation,
 * injected into the co-agent's system prompt so a voice call started mid-thread can
 * open or revise existing Docs, Sheets, Slides, or Components by ID instead of recreating them.
 */
export interface ConversationArtifactSummary {
    /** Canonical `MJ: Artifacts.ID` UUID. */
    ArtifactID: string;
    /** Display name of the artifact. */
    Name: string;
    /** Canonical artifact type name (e.g. `Markdown Document`, `Excel Spreadsheet`, `Presentation`). */
    Type?: string;
    /** Latest saved `MJ: Artifact Versions.ID` on the conversation branch, if known. */
    LatestVersionID?: string;
    /** Latest saved version number on the conversation branch, if known. */
    LatestVersionNumber?: number;
}

/**
 * Input for {@link RealtimeClientSessionService.PrepareClientSession}.
 *
 * The co-agent may be supplied either as a fully-loaded entity (`CoAgent`) or by id (`CoAgentID`),
 * which is resolved from {@link AIEngine}'s cached agents. The target agent is always supplied by
 * id — it is a runtime choice made when the voice session starts.
 */
export interface PrepareClientSessionInput {
    /**
     * The run's runtime API keys, when the session is prepared from an agent run that carries them
     * (`ExecuteAgentParams.apiKeys`, set by `BaseAgent.StartBridgeRealtimeSession`). Vendor selection
     * and the minted session resolve a key per vendor in the order a prompt does: the platform's MJ
     * Credentials first (`AICredentialBinding`s on the model-vendor row, then the vendor, then the
     * vendor's default credential), then these keys, per driver class, then this service's
     * {@link RealtimeClientSessionService.getAPIKeyForDriver} seam (by default the
     * `AI_VENDOR_API_KEY__<driver>` environment key). A caller whose own keys must win sets
     * {@link PrepareClientSessionInput.CredentialScope} to `'RuntimeOnly'`. Absent ⇒ platform
     * credentials, then the seam.
     */
    APIKeys?: AIAPIKey[];
    /**
     * The run's credential scope (`ExecuteAgentParams.CredentialScope`). `'RuntimeOnly'` makes
     * {@link PrepareClientSessionInput.APIKeys} the whole key chain: a vendor they do not key is not
     * selected, and neither the platform's MJ Credentials nor the
     * {@link RealtimeClientSessionService.getAPIKeyForDriver} seam (by default the platform's
     * environment key) is consulted. Absent ⇒ `'Any'`.
     */
    CredentialScope?: AICredentialScope;
    /**
     * The scope of the agent run that prepares the session (`BaseAgent.StartBridgeRealtimeSession` passes the run's
     * validated scope, as every action call in that run is handed it). Direct tool calls and delegated target-agent
     * runs carry it (#5624). Set only by server code from a run's validated scope, never from the session's
     * owner-editable `Config`. Absent ⇒ the session is an unscoped run: direct tool calls still carry a `RunScope`,
     * with every field null, so an action that scopes by tenant refuses one the model names.
     */
    RunScope?: ActionRunScope;
    /** The skills active in the run that prepares the session, carried with {@link RunScope}. Absent ⇒ none. */
    ActiveSkillIDs?: string[];
    /** The Realtime Co-Agent entity. Provide this OR {@link PrepareClientSessionInput.CoAgentID}. */
    CoAgent?: MJAIAgentEntityExtended;
    /** The Realtime Co-Agent id (resolved from cached metadata). Provide this OR {@link PrepareClientSessionInput.CoAgent}. */
    CoAgentID?: string;
    /** The top-level target agent the co-agent voices on behalf of (a runtime parameter). */
    TargetAgentID: string;
    /** The shared session id grouping this voice session's runs. */
    AgentSessionID: string;
    /** Optional conversation id the session is attached to — stamped on the co-agent observability run. */
    ConversationID?: string;
    /**
     * Optional application id the realtime session runs in. Sources the **app cascade layer** of the
     * effective config: `Application.AgentSettings.Realtime` (persona/disclosure/model overrides) +
     * `RelevantAgents` (union-accumulated into the co-agent's allowed delegation set). Absent ⇒ no
     * app layer (the cascade rests on type/co-agent/target/override only).
     */
    ApplicationID?: string;
    /**
     * The interactive channels the BROWSER reports it could mount in this session (key, code defaults,
     * native tools, host-declared?). When present the service scopes them — registry kill switch, agent
     * and app configuration (`realtime.channels`) — narrows/completes {@link ExtraTools} to match, and
     * returns the resolved {@link RealtimeClientSessionPrepResult.ClientPolicy} for the browser to
     * activate. Absent ⇒ no scoping (a client that predates channel scoping, or a host that mints
     * through its own proxy): {@link ExtraTools} is used exactly as declared.
     */
    ChannelCandidates?: RealtimeChannelCandidate[];
    /**
     * Optional app-context snapshot — where the user is, what they see, and the live capability
     * manifest — injected into the companion system prompt at mint (the session-start half of the
     * client-context delivery; the {@link import('@memberjunction/ai-core-plus').AppContextSnapshot}
     * shape). The streaming half rides the ClientContextChannel. Absent ⇒ no app-context section.
     */
    AppContext?: AppContextSnapshot;
    /** Prior conversation history to seed the model's context. Optional. */
    ConversationMessages?: ChatMessage[];
    /**
     * Artifacts already created or attached in the conversation before this call started,
     * surfaced so the co-agent can open or update existing artifacts by ID without recreating them.
     */
    ConversationArtifacts?: ConversationArtifactSummary[];
    /**
     * Tools the HOST (not the co-agent runtime) declares AND executes — e.g. a phone call's `transfer_call`,
     * `send_dtmf` and `end_call`. They are added to the session's tool set but, unlike {@link ExtraTools}, are
     * NOT described as interactive-surface tools in the prompt. The host executes them through the runtime's
     * local tool handler ({@link BridgeRealtimeRuntime.SetLocalToolHandler}).
     */
    HostTools?: RealtimeToolDefinition[];
    /**
     * Optional callback that allows the host to resolve host tools dynamically based on
     * the model, vendor, and driver actually resolved for the session, before session opening.
     */
    ResolveHostTools?: RealtimeHostToolsResolver;
    /**
     * Host-authored instructions appended to the system prompt (e.g. "this is an audio-only phone call …",
     * the caller's number and verification status). Empty/absent adds nothing.
     */
    HostFraming?: string;
    /**
     * Pre-formatted, role-tagged transcript lines (`User: …` / `Assistant: …`, newline-separated)
     * from the caller's PRIOR session leg(s) when this session RESUMES one (`lastSessionId`).
     * The transport layer (the MJServer resolver) loads, ownership-checks, and caps this
     * (~30 turns / ~8k chars, oldest dropped) before threading it here; the service only
     * FRAMES it into the system prompt as a clearly-labeled prior-conversation section so the
     * model remembers the previous leg. Optional — absent for fresh sessions, and any
     * upstream load failure simply omits it (hydration never blocks a start).
     */
    PriorTranscript?: string;
    /** Optional user-scope id for memory/context retrieval (falls back to the context user). */
    UserID?: string;
    /** Optional company-scope id for memory/context retrieval. */
    CompanyID?: string;
    /** Optional provider-specific session config bag (voice, language, turn detection, etc.). */
    Config?: JSONObject;
    /** Optional extra tools to expose in addition to `invoke-target-agent`. */
    ExtraTools?: RealtimeToolDefinition[];
    /**
     * Optional EXPLICIT realtime model choice (`MJ: AI Models.ID`). When set, that exact model is
     * used — it must be Active, of AIModelType `Realtime`, and have an active vendor whose
     * `DriverClass` resolves an API key. If the preferred model cannot be satisfied the prepare
     * FAILS with a clear reason (no silent fallback — the user explicitly chose). When omitted,
     * the default highest-PowerRank resolution applies.
     */
    PreferredModelID?: string;
    /**
     * Optional RUNTIME configuration-override layer (the most-specific layer of the effective
     * configuration merge: type `DefaultConfiguration` ← agent `TypeConfiguration` ← this).
     * **Pre-authorized by the transport layer** — the MJServer resolver gates it behind the
     * `Realtime: Advanced Session Controls` authorization BEFORE threading it here; the service
     * trusts the input. Malformed JSON is tolerated (it simply contributes nothing to the merge).
     */
    ConfigOverridesJson?: string;
    /**
     * **Multi-agent meeting mode.** When `true`, the agent joins as one of several voices in a shared
     * room: its model's **blind auto-response is disabled** (the session Config carries
     * `disableAutoResponse`, which providers translate to e.g. OpenAI `turn_detection.create_response=false`)
     * and a meeting-aware clause is added to the prompt so it **hears everything but speaks only when
     * addressed**. The bridge becomes the sole speech trigger (gated by its turn policy). Absent/`false`
     * = a 1:1 call with the model's normal auto-response. See
     * `plans/realtime/multi-agent-meeting-turn-taking.md`.
     */
    DisableAutoResponse?: boolean;
    /**
     * The names the meeting-aware prompt tells the agent it answers to (its own display name + aliases).
     * Used ONLY to phrase the "you are addressed when someone says one of these" guidance; the actual
     * addressing GATE is the bridge's `RegexAddressedMatcher`. Ignored unless {@link DisableAutoResponse}.
     */
    SelfNames?: string[];
    /**
     * `'room'` for a server-side (bridged) session whose host publishes the agent's avatar into a meeting room: the
     * avatar request resolved for the voiced agent carries it (`RealtimeAvatarSettings.Delivery`), so a driver may
     * render it there. Absent: a server-side session asks for no video (the driver logs `bridged`), and its avatar
     * status says `bridged` also when the prep asked the driver for none, or the driver reported nothing. Ignored on a
     * {@link PhoneCall}.
     */
    AvatarDelivery?: 'room';
    /**
     * `true` for a server-side session (a bridged meeting or a phone call), which can show the agent's avatar only when its
     * host publishes it into a room ({@link AvatarDelivery} `'room'`). Without that, the default model walk's video
     * preference skips the session: no model would bring it an avatar. Absent: a browser (client-direct) session.
     */
    ServerSide?: boolean;
    /**
     * `true` when the session is a phone call: a carrier call (Twilio, Vonage, RingCentral), or a call that reaches a
     * LiveKit room through SIP. The caller hears the agent and sees nothing, so the session asks the driver for no avatar,
     * even in a room that could show one, and reports why (`phone`); the avatar persona's voice is kept, and the default
     * model walk prefers no avatar model. Absent: not a phone call.
     */
    PhoneCall?: boolean;
    /**
     * `false` when the app showing a browser session shows no agent video: none of its channels shows it (the embeddable
     * widgets and the mobile app today; the mint's `showsAgentVideo` argument). The session then asks the driver for no
     * avatar and reports why (`host`), the avatar persona's voice is kept, and the default model walk prefers no avatar
     * model. Absent or `true`: the app may show it, and the browser decides at connect (`host` or `browser` then).
     */
    ShowsAgentVideo?: boolean;
    /**
     * Optional server-authoritative hard ceiling on the session's wall-clock duration, in seconds.
     * Threaded into {@link RealtimeSessionParams.MaxSessionSeconds} so a driver can bound the
     * provider session/token, and surfaced so the transport layer (the MJServer resolver) can stamp
     * the absolute deadline on the session for the janitor to enforce. Set for abuse-sensitive
     * deployments (a public web-widget guest's `VoiceMaxSessionMinutes`); omitted otherwise.
     */
    MaxSessionSeconds?: number;
    /**
     * When `true`, no direct actions are projected for the session, so the model gets none and the
     * session's relays run none. Set for callers that may not run actions directly.
     */
    ExcludeDirectActions?: boolean;
    /** Optional output modality override (`'listen-only'` disables audio synthesis & playback). Monotonic. */
    OutputMode?: RealtimeOutputMode;
    /** Optional listen-only turn cadence options when `OutputMode === 'listen-only'`. */
    ListenOnly?: RealtimeListenOnlyOptions;
    /** Optional server-enforced tool-policy ceiling (`'read-only'` blocks all mutations). Monotonic. */
    ToolPolicy?: RealtimeToolPolicy;
    /** Optional host surface narrowing constraints (`Channels`, `OutputMode`, `ToolPolicy`). Monotonic. */
    HostNarrowing?: RealtimeHostNarrowing;
    /** `true` only when the host explicitly supports opt-in OS desktop control (default `false`). */
    SupportsDesktopControl?: boolean;
}

/**
 * Result of {@link RealtimeClientSessionService.PrepareClientSession}.
 *
 * On success, {@link RealtimeClientSessionPrepResult.ClientConfig} is the server-minted config the
 * browser applies, and {@link RealtimeClientSessionPrepResult.SessionParams} is the params the
 * server used to mint it (handy for the resolver to echo/persist). On failure, `Success` is `false`
 * and `ErrorMessage` explains why — this method never throws for an unresolvable model/key.
 */
export interface RealtimeClientSessionPrepResult {
    /** Whether the client session config was minted successfully. */
    Success: boolean;
    /**
     * The minted client-direct session config (token + provider session config). Present on success.
     * Returned whole, exactly as the driver minted it: `ClientConfig.MaxSessionSeconds` (the effective, clamped
     * session cap) is passed through unchanged and stays `undefined` when the driver did not set it.
     */
    ClientConfig?: ClientRealtimeSessionConfig;
    /** The session params the server built (system prompt, model, tools). Present on success. */
    SessionParams?: RealtimeSessionParams;
    /**
     * ID of the server-side co-agent observability `AIAgentRun` created for this session. Present
     * when the run was created successfully; absent when run creation was skipped or failed
     * (observability is best-effort and never fails the prepare). Delegated target-agent runs nest
     * under this run via `ParentRunID`, and {@link RealtimeClientSessionService.FinalizeCoAgentRun}
     * closes it when the session ends.
     */
    CoAgentRunID?: string;
    /**
     * ID of the server-side co-agent `AIPromptRun` linked to {@link RealtimeClientSessionPrepResult.CoAgentRunID}.
     * Present only when the co-agent's system prompt resolved (so a prompt run could be created).
     */
    PromptRunID?: string;
    /**
     * ID of the single `MJ: AI Agent Run Steps` row created under {@link RealtimeClientSessionPrepResult.CoAgentRunID}
     * for the realtime session's system prompt (StepType `Prompt`, TargetID = the system prompt,
     * TargetLogID = {@link RealtimeClientSessionPrepResult.PromptRunID}). It makes the co-agent run's
     * Timeline non-empty. Present only when the co-agent's system prompt resolved AND the step saved
     * (step creation is best-effort, like the runs themselves). Finalized alongside the runs by
     * {@link RealtimeClientSessionService.FinalizeCoAgentRun}.
     */
    CoAgentRunStepID?: string;
    /** A human-readable failure reason. Present on failure. */
    ErrorMessage?: string;
    /** The `MJ: AI Models` row id of the realtime model the session was minted with. Present on success. */
    ModelID?: string;
    /** The display name of the realtime model the session was minted with. Present on success. */
    ModelName?: string;
    /**
     * The `DriverClass` of the vendor that actually ran the session (e.g. `OpenAIRealtime`,
     * `ElevenLabsRealtime`). Present on success.
     *
     * Disclosed for OBSERVABILITY — on the default-model path the framework picks the vendor itself, so
     * without this a caller cannot tell which one spoke, and cannot diagnose a voice that did not land
     * (issue #3530). Plumbed all the way to the browser as `StartRealtimeClientSessionResult.DriverClass`
     * (`RealtimeClientSessionResolver`), because on the client-direct path the caller IS the browser — a
     * disclosure that stopped at this service boundary would deliver no observability to anyone.
     *
     * It is deliberately NOT a pre-prepare resolution API: a caller does not need to know the vendor in
     * advance, because {@link RealtimeVoicePersona.voice} carries a voice to whichever vendor is chosen.
     * Re-deriving the vendor in order to pre-file provider-keyed settings duplicates a decision the
     * framework owns.
     */
    DriverClass?: string;
    /**
     * The DB-driven progress-narration instruction template (the `Realtime Co-Agent - Progress
     * Narration` prompt's `TemplateText`, containing a `{{ progressMessage }}` placeholder).
     * `undefined` when that prompt is not present in metadata — clients fall back to their
     * built-in narration instruction text.
     */
    NarrationInstructionsTemplate?: string;
    /**
     * The DB-driven desktop-control session note (`Realtime Co-Agent - Desktop Control Note`
     * prompt's `TemplateText`). `undefined` when that prompt is not present in metadata —
     * Electron desktop clients fall back to their concise built-in note.
     */
    DesktopControlNoteTemplate?: string;
    /**
     * The RESOLVED effective realtime configuration for this session (type defaults ← agent
     * config ← runtime overrides, deep-merged + normalized). Present on success — `{}` when no
     * layer configured anything. Surfaced so the transport layer can echo it to the client
     * (client drivers apply provider voice settings client-side in the client-direct topology).
     */
    EffectiveConfig?: RealtimeCoAgentConfig;
    /**
     * The resolved channel scope and client-tool tiers for the browser to activate — present only when
     * the input carried {@link PrepareClientSessionInput.ChannelCandidates}. The transport layer returns
     * it in the mint result and persists the in-session channel keys on the session.
     */
    ClientPolicy?: RealtimeSessionClientPolicy;
    /**
     * The effective narration pace (`realtime.narration.paceMs`) — minimum gap in ms between
     * spoken progress updates. `undefined` when not configured (clients/runners use their
     * built-in default). In the CLIENT-DIRECT topology narration pacing is enforced client-side,
     * so this is surfaced for the browser; the server-bridged runner consumes it directly via
     * `RealtimeSessionRunnerDeps.NarrationPaceMs`.
     */
    NarrationPaceMs?: number;
    /**
     * The live avatar the session asked for and whether it shows: granted, or audio only and why
     * ({@link ResolveRealtimeAvatarStatus}). Absent when the voiced agent asked for no avatar (its video setting is
     * off). The transport layer returns it in the mint result, so the call can say why it shows no avatar.
     */
    AvatarStatus?: RealtimeAvatarStatus;
    /**
     * The mint snapshot to persist for a credential refresh on another instance (`RefreshRealtimeClientSessionToken`).
     * The transport layer persists this under the server-protected `realtimeMintSnapshot` key on
     * `MJ: AI Agent Sessions.Config_` inside `RunWithTrustedSessionConfigWrites`. The session owner can read that row,
     * so this is the owner-safe copy ({@link PersistedRealtimeMintSnapshot}), not the full one this instance keeps.
     */
    MintSnapshot?: PersistedRealtimeMintSnapshot;
    /** Server-resolved effective output modality (`'audio-and-text'` or `'listen-only'`). */
    OutputMode?: RealtimeOutputMode;
    /** Server-resolved effective tool policy ceiling (`'full'` or `'read-only'`). */
    ToolPolicy?: RealtimeToolPolicy;
    /** Server-normalized host narrowing persisted for refresh parity. */
    HostNarrowing?: RealtimeHostNarrowing;
}

/**
 * The resolved co-agent system prompt text plus the id of the prompt it came from, returned by
 * {@link RealtimeClientSessionService.resolveCoAgentSystemPrompt}.
 */
export interface CoAgentSystemPromptResolution {
    /** The co-agent's system prompt template text (empty string when none is configured). */
    Text: string;
    /** The `MJ: AI Prompts` row id, or `null` when the co-agent has no active prompt. */
    PromptID: string | null;
}

/**
 * Input for {@link RealtimeClientSessionService.ExecuteRelayedTool}.
 *
 * Carries the single tool call the browser relayed plus the linkage needed to run a delegated
 * target-agent run under the same session.
 */
export interface ExecuteRelayedToolInput {
    /** The shared session id grouping this voice session's runs. */
    AgentSessionID: string;
    /**
     * The id of the (co-agent) run that owns this session, used as the delegated run's parent. Optional.
     * The caller passes it only when it is a run of this session.
     */
    ParentRunID?: string;
    /**
     * The top-level (lead) target agent id for `invoke-target-agent` delegation. The caller must have
     * checked that the acting user may run this agent.
     */
    TargetAgentID: string;
    /**
     * The session's effective allowed delegation targets (the union-accumulated set from the config
     * cascade; Move 4). When the model names a colleague in the call arguments (`agent`), it must
     * resolve to one of these (or the lead); an unknown name yields a structured "not available"
     * result. Absent/empty ⇒ classic single-target behavior (every call routes to {@link TargetAgentID}).
     */
    AllowedAgents?: RealtimeAllowedAgent[];
    /**
     * Optional direct actions configuration for this session, derived once during session prep
     * (cascade: co-agent + runtime overrides + target + app settings). When present, direct action
     * enforcement checks this configuration instead of recomputing from target alone. Pass it only
     * from server-side state, never from a client-writable source such as a session's `Config`.
     */
    DirectActions?: RealtimeDirectActionsConfig;
    /**
     * The session's run scope ({@link PrepareClientSessionInput.RunScope}), passed to direct tool calls as
     * `RunActionParams.RunScope` and to delegated target-agent runs as their scope (#5624). Pass it only from
     * server-side state, never from a client-writable source such as a session's `Config`. Absent ⇒ an unscoped
     * run: direct tool calls carry a `RunScope` with every field null.
     */
    RunScope?: ActionRunScope;
    /** The session's active skills, passed with {@link RunScope}. Absent ⇒ none. */
    ActiveSkillIDs?: string[];
    /** The tool call the browser relayed from the provider. */
    Call: RealtimeToolCall;
    /**
     * Optional abort signal so a barge-in on the browser can cancel an in-flight delegated run.
     * Threaded into the delegated agent run's `cancellationToken`.
     */
    AbortSignal?: AbortSignal;
    /**
     * Optional progress callback invoked with each delegated-run progress event (mirrors the normal
     * agent-run path's `onProgress`). The transport layer (the MJServer resolver) publishes these so
     * the realtime model can narrate the target agent's progress while it runs. When omitted, the
     * delegated run streams nothing and the model only receives the final tool result.
     */
    OnProgress?: AgentExecutionProgressCallback;
    /**
     * Optional id of a previously-paused delegated run (Status `AwaitingFeedback`) to RESUME instead
     * of starting a fresh run. When set, {@link delegateToTarget} passes it as `lastRunId` (with
     * `autoPopulateLastRunPayload`) to {@link AgentRunner.RunAgent}, so the user's answer continues
     * the SAME interactive run (e.g. confirming a Query Builder task graph). The caller passes it only
     * when it is a run of this session.
     */
    ResumeRunID?: string;
    /**
     * Server-enforced tool policy ceiling read from protected session config (`'read-only'` blocks
     * non-read direct actions and stamps `ToolPolicy: 'read-only'` onto every delegated agent run).
     */
    ToolPolicy?: RealtimeToolPolicy;
    /** When `true` (e.g. multi-party call audio), stamps `UntrustedExternalSender: true` onto delegated runs. */
    UntrustedExternalSender?: boolean;
    /**
     * The browser's GraphQL session id. Lets the delegated run execute client tools the surface
     * registered, because the client-tool request channel is keyed on this id.
     */
    BrowserSessionID?: string;
    /**
     * The app-context snapshot the browser sent at session start, so the delegated run's prompt sees
     * surface context and tools. It does not follow later navigation in the browser.
     */
    AppContext?: AppContextSnapshot;
    /**
     * The id of the human this delegation is FOR, threaded into the delegated run's `userId`.
     *
     * The relayed-tool path may execute under an ELEVATED principal (a scoped anonymous magic-link
     * caller's role deliberately cannot write the AI run entities — issue #3371), so `contextUser`
     * is not always the person. `userId` is what stamps `MJ: AI Agent Runs.UserID` and scopes
     * context memory, both of which must stay the visitor's. Absent ⇒ falls back to `contextUser.ID`,
     * which is correct for every non-elevated caller.
     */
    AttributionUserID?: string;
    /** Server-only pre-elevation principal owning client-tool sessions/requests (never elevated system user). */
    ClientToolOwnerUser?: UserInfo;
    /** Optional conversation id associated with this voice session so delegated agents can access conversation artifacts. */
    ConversationID?: string;
    /** Optional artifact ledger passed by the host (merged with the live session ledger) for delegated target-agent runs. */
    ConversationArtifacts?: ConversationArtifactSummary[];
}

/**
 * The resolved Realtime model plus its identifiers, returned by the model-resolution seam.
 */
export interface RealtimeModelResolution {
    /** The instantiated realtime driver. */
    Model: BaseRealtimeModel;
    /** The `MJ: AI Models` row id. */
    ModelID: string;
    /** The chosen vendor id. */
    VendorID: string;
    /**
     * The chosen `MJ: AI Model Vendors` ROW id (not the vendor id) — the most-specific layer of
     * the model-catalog `ModelConfiguration` cascade. Optional for back-compat with test seams.
     */
    ModelVendorID?: string;
    /** The vendor API name passed to the provider as the model id. */
    APIName: string;
    /** The model's display name (`MJ: AI Models.Name`). Optional for back-compat with test seams. */
    ModelName?: string;
    /**
     * The chosen vendor's `DriverClass` (e.g. `OpenAIRealtime`). Used to match the effective
     * config's per-provider voice settings (`realtime.voice.providers`) onto the driver's open
     * `Config` bag. Optional for back-compat with test seams.
     */
    DriverClass?: string;
}

/**
 * Output of {@link RealtimeClientSessionService.PrepareRealtimeSessionParams} — the host-agnostic prep that
 * every realtime surface consumes before opening a session its own way. Carries the assembled
 * {@link RealtimeSessionParams} plus the resolved co-agent / model / effective config the openers need.
 */
export interface RealtimeSessionParamsPrep {
    /** Whether prep succeeded. When false, only {@link ErrorMessage} is set. */
    Success: boolean;
    /** Failure reason (present only when {@link Success} is false). */
    ErrorMessage?: string;
    /** The resolved co-agent (the Realtime-type agent that does the voicing). */
    CoAgent?: MJAIAgentEntityExtended;
    /** The resolved realtime model + identifiers. */
    Resolution?: RealtimeModelResolution;
    /** The effective config from the full precedence cascade (type-default < co-agent < target < override). */
    EffectiveConfig?: RealtimeCoAgentConfig;
    /** The assembled session params (TARGET-identity prompt, stable tools incl. invoke-target, voice, memory). */
    SessionParams?: RealtimeSessionParams;
    /** The resolved channel scope + client-tool tiers, when the input carried channel candidates. */
    ClientPolicy?: RealtimeSessionClientPolicy;
    /**
     * The avatar the session asks for, or why there is none; empty when the voiced agent asked for none. The session
     * params carry the request itself (`SessionParams.Avatar`); this keeps the reason for the call's avatar status.
     */
    AvatarResolution?: RealtimeAvatarResolution;
    /** Server-resolved effective output modality (`'audio-and-text'` or `'listen-only'`). */
    OutputMode?: RealtimeOutputMode;
    /** Server-resolved effective tool policy ceiling (`'full'` or `'read-only'`). */
    ToolPolicy?: RealtimeToolPolicy;
    /** Server-normalized host narrowing constraints. */
    HostNarrowing?: RealtimeHostNarrowing;
}

/**
 * The runtime handle returned by {@link RealtimeClientSessionService.WireBridgeRealtimeSession} — the
 * server long-lived (bridged) counterpart to what `PrepareClientSession` returns for the browser. The
 * bridge holds this for the life of the session: the observability run ids (for nesting + correlation)
 * and an **idempotent** {@link Finalize} that keeps the co-agent run + prompt run from dangling in
 * `Running`. It runs when the session's `Close()` is invoked, once the model session has closed, and when
 * the connection drops; whichever comes first runs it, and a later call waits for that run.
 */
export interface BridgeRealtimeRuntime {
    /** The `MJ: AI Agent Runs` row id created for this voice session (delegated runs nest under it). */
    CoAgentRunID?: string;
    /** The `MJ: AI Prompt Runs` row id for the session's system prompt. */
    PromptRunID?: string;
    /**
     * Writes the session's last usage, then finalizes the co-agent + prompt run; usage reported afterwards is not
     * stored. Closing the session runs it after the model session closed, so what the session reports while closing
     * is kept; calling it before `Close()` would drop that report. Idempotent, so every teardown path may call it: it
     * runs once, and every call returns the first call's promise and resolves only once the runs are finalized. The
     * first call decides the outcome: its `success` and `errorMessage` stand.
     *
     * The session's `Close()` finalizes with `success` true, so a host whose bridge start failed calls
     * `Finalize(false, error)` BEFORE it closes the session: the run, its prompt run and its step then read `Failed`
     * with the start's error, and the close finalizes nothing more.
     *
     * @param success `true` → `Completed`, `false` → `Failed`.
     * @param errorMessage Why the session failed, stamped on the failed run, prompt run and step. Ignored on success.
     */
    Finalize: (success: boolean, errorMessage?: string) => Promise<void>;
    /**
     * Aborts every delegated run currently in flight for this session (and drops pending narration). This is the
     * EXPLICIT cancel — on a phone it backs the `cancel_pending_work` tool — and is deliberately NOT what a
     * barge-in does (see {@link CancelPendingNarration}). Returns how many were aborted (0 when nothing was
     * running; never throws).
     */
    CancelInFlightDelegations: () => number;
    /**
     * Drops any queued spoken progress update without touching the delegated work — what a barge-in does. The
     * caller took the floor, so a pending "still working on it" is stale, but the jobs they asked for keep
     * running. Never throws.
     */
    CancelPendingNarration: () => void;
    /**
     * Installs (or clears, with `undefined`) the host's local tool handler. A tool call whose name the handler
     * {@link BridgeLocalToolHandler.Handles} is executed by the host instead of the shared delegation path.
     */
    SetLocalToolHandler: (handler: BridgeLocalToolHandler | undefined) => void;
    /**
     * Whether the agent watches LiveKit meetings (`realtime.video.watchMeetings` in its effective configuration, which
     * includes the voiced agent's own). The room coordinator reads it, with whether the session takes video, to decide
     * whether the bot reads the cameras and screens people allow.
     */
    WatchesMeetingVideo: boolean;
}

/**
 * Executes tools the host declared through {@link PrepareClientSessionInput.HostTools}. Bound after the session
 * is wired because the object that can act on them (a phone call's bridge) does not exist until the bridge
 * engine has started.
 */
export interface BridgeLocalToolHandler {
    /** Whether this handler owns `toolName`. */
    Handles(toolName: string): boolean;
    /** Runs one call; the returned string is the JSON handed back to the model. Never needs to catch — errors are reported to the model. */
    Execute(call: RealtimeToolCall): Promise<string>;
}

/** Runtime handles by their realtime session, so the layer that only holds the session can reach its runtime. */
const bridgeRuntimes = new WeakMap<IRealtimeSession, BridgeRealtimeRuntime>();

/** The ids of a voice session's co-agent observability rows (see `createCoAgentObservabilityRun`). */
interface CoAgentObservabilityRunIds {
    CoAgentRunID: string;
    PromptRunID?: string;
    CoAgentRunStepID?: string;
}

/** What `wireBridgeToolCalls` needs from a bridged session's wiring. */
interface BridgeToolCallWiring {
    Input: PrepareClientSessionInput;
    Prep: RealtimeSessionParamsPrep;
    /** The co-agent run delegated runs nest under. */
    ParentRunID?: string;
    AllowedAgents: ExecuteRelayedToolInput['AllowedAgents'];
    Narrator: DelegationNarrator;
    /** Reads the host's local tool handler at call time (it is installed after wiring). */
    LocalToolHandler: () => BridgeLocalToolHandler | undefined;
    ContextUser: UserInfo;
    Provider: IMetadataProvider;
}

/**
 * Returns the runtime wired onto a bridged realtime session by
 * {@link RealtimeClientSessionService.WireBridgeRealtimeSession}, or `undefined` for a session that was never
 * wired. Lets a host that only holds the {@link IRealtimeSession} (the telephony services) cancel delegations on
 * barge-in and install its local tool handler.
 */
export function GetBridgeRealtimeRuntime(session: IRealtimeSession): BridgeRealtimeRuntime | undefined {
    return bridgeRuntimes.get(session);
}

/**
 * Closes a bridged model session, waiting for it up to `waitMs`. Resolves when the close finishes or the wait runs out;
 * rejects when the close fails within the wait. A close still running when the wait runs out is logged (what the
 * session reports from then on is not stored), and so is its failure, should it fail later.
 *
 * @param close The session's own `Close()`.
 * @param waitMs How long to wait for it.
 * @param label Names the session in the log lines (its co-agent prompt run).
 */
async function closeBridgedSessionWithin(close: () => Promise<void>, waitMs: number, label: string): Promise<void> {
    const closing = Promise.resolve(close());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waitRanOut = new Promise<true>((resolve) => {
        timer = setTimeout(() => resolve(true), waitMs);
        timer.unref?.();
    });
    try {
        const ranOut = await Promise.race([closing.then(() => false), waitRanOut]);
        if (ranOut) {
            LogError(
                `[Bridged usage] ${label}: the model session took more than ${waitMs} ms to close; its runs are finalized ` +
                    `without waiting, so usage it reports while closing is not stored.`,
            );
            closing.catch((error: Error | string | number | boolean | object | null | undefined) =>
                LogError(`[Bridged usage] ${label}: closing the model session failed: ${error instanceof Error ? error.message : String(error)}`),
            );
        }
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Outcome of resolving the realtime model for a session: either a usable {@link RealtimeModelResolution}
 * or a specific, human-readable failure reason (used for explicit preferred-model failures, where the
 * generic "no model" message would hide WHY the user's chosen model couldn't be used).
 */
export interface RealtimeModelResolutionOutcome {
    /** The resolved model. Present on success. */
    Resolution?: RealtimeModelResolution;
    /** Why resolution failed. Present on failure. */
    ErrorMessage?: string;
}

/**
 * Logs when a configuration authored per-provider voice settings but NONE matched the vendor that
 * actually ran — those settings are dropped, and pre-#3530 that happened with no trace at all: the
 * value stayed visible in the config and simply never reached a driver. Names the authored keys and
 * the resolved driver so the fix is readable straight off the log line.
 *
 * The session still proceeds — an unmatched provider bag is a MISCONFIGURATION, not a fault: the
 * agnostic voice (or the driver's own default) still applies. It is logged at error level anyway,
 * matching how this module already reports tolerant-degradation config problems (see
 * {@link RealtimeClientSessionService.resolveConfiguredModelPreference}), because a silently ignored
 * setting is exactly what nobody noticed for long enough to file the issue.
 *
 * Shared by BOTH realtime surfaces — the client-direct prepare and `BaseAgent`'s server-bridged
 * session — so neither path can drift back into silence.
 *
 * WHY IT LIVES HERE rather than beside {@link MatchProviderVoiceSettings}, which it wraps: this
 * function LOGS, and `realtime-coagent-config.ts` declares itself deliberately framework-free — no DB,
 * no metadata provider, no logging imports. Moving it there would breach that constraint; keeping it
 * here costs `BaseAgent` an import of this module. The placement is the constraint's consequence, not
 * an accident. (The alternative — returning a diagnostic string for callers to log — was rejected as
 * it lets one surface silently choose not to log, which is the failure mode being fixed.)
 *
 * @param effectiveConfig The resolved effective configuration.
 * @param driverClass The resolved vendor's `DriverClass`.
 * @param surface The calling surface, for log attribution (e.g. `RealtimeClientSessionService`).
 */
export function WarnOnUnmatchedProviderVoice(
    effectiveConfig: RealtimeCoAgentConfig | undefined,
    driverClass: string | undefined,
    surface: string
): void {
    const authored = Object.keys(effectiveConfig?.realtime?.voice?.providers ?? {});
    // MatchProviderVoiceSettings, NOT GetProviderVoiceSettings — the latter is truthy for every
    // driver once an agnostic voice is set, which would silence this on the exact path that emits one.
    if (authored.length === 0 || MatchProviderVoiceSettings(effectiveConfig, driverClass ?? null)) {
        return;
    }
    LogError(
        `${surface}: realtime.voice.providers authored [${authored.join(', ')}] but the session resolved ` +
        `driver '${driverClass ?? 'unknown'}' — none matched, so those settings were dropped. Author ` +
        'realtime.voice.default.voice to carry a voice to whichever vendor runs.'
    );
}

/**
 * Sanitizes an action or tool name to conform to provider wire constraints
 * (e.g. OpenAI function naming: ^[a-zA-Z0-9_-]{1,64}$).
 *
 * Replaces non-alphanumeric/hyphen/underscore characters with underscores,
 * collapses consecutive runs of underscores into a single underscore, and
 * truncates to 64 characters.
 *
 * @param name The original action or tool name.
 * @returns The sanitized wire-safe name.
 */
export function SanitizeWireToolName(name: string): string {
    return name
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .replace(/_+/g, '_')
        .slice(0, 64);
}

/**
 * Sentinel error thrown when action tool arguments are present but cannot be parsed or are not a JSON object.
 */
export class ToolArgumentsError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ToolArgumentsError';
    }
}

/**
 * Server-agnostic service that prepares a client-direct realtime session and executes the tool
 * calls the browser relays back. Constructed per-request (a normal injectable service — NOT a
 * singleton) so the {@link UserInfo} and {@link IMetadataProvider} are always request-scoped.
 *
 * Every public method takes the `contextUser` and `provider` explicitly — this service never
 * reaches for the global default provider, so it is safe in multi-provider/multi-tenant servers.
 */
export class RealtimeClientSessionService {
    /**
     * Maps session id -> (wireName -> MJActionEntityExtended) built during tool projection.
     * Bounded with `MJLruCache` (rather than a plain `Map`): the resolver holds ONE shared service
     * instance for the process lifetime (see class doc above), and there is no "session ended" hook
     * this service can key eviction off — every voice session ever prepared would otherwise leave an
     * entry here forever. Same TTL/maxSize rationale as {@link promptRunWriteChains} below.
     */
    protected readonly sessionWireActionMaps = new MJLruCache<string, Map<string, MJActionEntityExtended>>({
        maxSize: 5_000,
        ttlMs: 4 * 60 * 60 * 1000, // 4h — generous vs. any realistic voice-session duration
    });

    /** Maps targetAgentID -> (wireName -> MJActionEntityExtended) fallback built during tool projection. Bounded for the same reason as {@link sessionWireActionMaps}. */
    protected readonly targetWireActionMaps = new MJLruCache<string, Map<string, MJActionEntityExtended>>({
        maxSize: 5_000,
        ttlMs: 4 * 60 * 60 * 1000,
    });

    /** Maps session id -> direct actions config resolved during session prep. Bounded for the same reason as {@link sessionWireActionMaps}. */
    protected readonly sessionDirectConfigs = new MJLruCache<string, RealtimeDirectActionsConfig>({
        maxSize: 5_000,
        ttlMs: 4 * 60 * 60 * 1000,
    });

    /** Maps session id -> live accumulated artifacts touched, created, or seeded during the voice session. */
    protected readonly sessionArtifacts = new MJLruCache<string, ConversationArtifactSummary[]>({
        maxSize: 5_000,
        ttlMs: 4 * 60 * 60 * 1000,
    });

    /** Maps session id -> associated ConversationID recorded during session prep. */
    protected readonly sessionConversationIds = new MJLruCache<string, string>({
        maxSize: 5_000,
        ttlMs: 4 * 60 * 60 * 1000,
    });

    /** Records/merges artifacts into the live session ledger, deduplicating by normalized ArtifactID. */
    public RecordSessionArtifacts(
        agentSessionID: string | undefined,
        items?: ReadonlyArray<ConversationArtifactSummary | DelegatedRunArtifact>,
    ): ConversationArtifactSummary[] {
        const key = agentSessionID?.trim();
        if (!key) {
            return [];
        }
        const existing = this.sessionArtifacts.Get(key) ?? [];
        const byNormId = new Map<string, ConversationArtifactSummary>();
        for (const item of existing) {
            const norm = NormalizeUUID((item.ArtifactID ?? '').trim());
            if (norm) {
                byNormId.set(norm, item);
            }
        }
        for (const item of items ?? []) {
            const rawId = (item.ArtifactID ?? '').trim();
            const norm = NormalizeUUID(rawId);
            if (!norm) {
                continue;
            }
            const prior = byNormId.get(norm);
            const isSummary = 'LatestVersionID' in item || 'LatestVersionNumber' in item || 'Type' in item;
            const summaryItem = isSummary ? (item as ConversationArtifactSummary) : undefined;
            const delegatedItem = !isSummary ? (item as DelegatedRunArtifact) : undefined;
            const hasNewerPriorVersion =
                prior?.LatestVersionNumber !== undefined &&
                (summaryItem?.LatestVersionNumber === undefined
                    ? isSummary
                    : summaryItem.LatestVersionNumber < prior.LatestVersionNumber);
            const merged: ConversationArtifactSummary = {
                ArtifactID: rawId,
                Name: item.Name?.trim() || prior?.Name || 'Untitled Artifact',
                Type: summaryItem?.Type ?? delegatedItem?.ArtifactTypeName ?? prior?.Type,
                LatestVersionID: hasNewerPriorVersion
                    ? prior?.LatestVersionID
                    : summaryItem?.LatestVersionID ?? (delegatedItem?.ArtifactVersionID || undefined) ?? prior?.LatestVersionID,
                LatestVersionNumber: hasNewerPriorVersion
                    ? prior?.LatestVersionNumber
                    : summaryItem?.LatestVersionNumber ?? prior?.LatestVersionNumber,
            };
            byNormId.set(norm, merged);
        }
        const mergedList = Array.from(byNormId.values());
        this.sessionArtifacts.Set(key, mergedList);
        return mergedList;
    }

    /** Returns the live deduplicated artifact ledger for the given voice session. */
    public GetSessionArtifacts(agentSessionID: string | undefined): ConversationArtifactSummary[] {
        const key = agentSessionID?.trim();
        if (!key) {
            return [];
        }
        return [...(this.sessionArtifacts.Get(key) ?? [])];
    }

    /**
     * Builds a wire-name to action map from candidate actions, sanitizing each
     * action's name and deduplicating collisions (first action wins).
     *
     * @param actions The action entities to index by wire name.
     * @returns Map of wire-name to action entity.
     */
    public BuildWireActionMap(actions: MJActionEntityExtended[]): Map<string, MJActionEntityExtended> {
        const map = new Map<string, MJActionEntityExtended>();
        const seen = new Map<string, MJActionEntityExtended>();
        for (const action of actions) {
            if (!action.Name) {
                continue;
            }
            const wireName = SanitizeWireToolName(action.Name);
            const lower = wireName.toLowerCase();
            const existing = seen.get(lower);
            if (existing) {
                // Colliding action name after sanitization — first action wins, log collision
                LogError(
                    `RealtimeClientSessionService.buildWireActionMap: wire name collision for '${wireName}' between action '${existing.Name}' and action '${action.Name}'. Keeping '${existing.Name}' (first wins).`
                );
                continue;
            }
            seen.set(lower, action);
            map.set(wireName, action);
        }
        return map;
    }

    /** @deprecated Use {@link BuildWireActionMap}. */
    public buildWireActionMap(actions: MJActionEntityExtended[]): Map<string, MJActionEntityExtended> {
        return this.BuildWireActionMap(actions);
    }
    /**
     * The seeded name of the `MJ: AI Prompts` row whose `TemplateText` carries the first-person
     * progress-narration instructions (with a `{{ progressMessage }}` placeholder). Resolved at
     * session prepare time so the browser narrates with DB-driven, product-tunable wording.
     * Canonical value lives in `realtime-narration.ts` (shared with the server-bridged runner path).
     */
    public static readonly NarrationPromptName = NARRATION_PROMPT_NAME;

    /**
     * DEPRECATED legacy name of the narration prompt, from before the co-agent's rename from
     * "Voice Co-Agent" to "Realtime Co-Agent". Deployments that have not re-synced the prompt seed
     * still carry this name, so {@link resolveNarrationInstructionsTemplate} falls back to it
     * (with a deprecation log) when {@link RealtimeClientSessionService.NarrationPromptName} is absent.
     */
    public static readonly LegacyNarrationPromptName = LEGACY_NARRATION_PROMPT_NAME;

    /**
     * IN-FLIGHT DELEGATION REGISTRY — the server half of the client-direct CANCEL channel.
     *
     * Every relayed tool call registers an {@link AbortController} under
     * `(agentSessionID, callID)` for the duration of {@link ExecuteRelayedTool}; the
     * `CancelRealtimeSessionTool` mutation aborts entries via
     * {@link CancelInFlightDelegations} so an explicit user cancel (the overlay's per-card ✕)
     * kills the delegated target-agent run mid-flight. Entries are removed on completion
     * (success, failure, or abort), so the registry only ever holds truly in-flight calls.
     *
     * Keys are normalized (trimmed, lowercased) so SQL Server's uppercase UUIDs and
     * PostgreSQL's lowercase UUIDs address the same entry.
     *
     * NOTE: this registry is per-service-instance state (the resolver holds ONE shared service
     * per server process), not per-request state — it deliberately spans requests so the cancel
     * mutation can reach the execute mutation's in-flight controller.
     */
    private readonly inFlightDelegations = new Map<string, Map<string, AbortController>>();

    /**
     * Per-`AIPromptRun` write serialization. Both the high-frequency usage checkpoint
     * ({@link AccumulatePromptRunUsage}) and the per-turn message append ({@link AppendPromptRunMessage})
     * do load-modify-save on the SAME run row. Run concurrently, the frequent usage save would rewrite the
     * whole row — including the STALE `Messages` it loaded — and perpetually clobber freshly-appended turns
     * back to an empty snapshot (the "transcript never persists" bug). Funnelling every write for a given
     * run through a single promise chain makes each load happen AFTER the prior save committed, so no writer
     * overwrites another's field. Keyed by promptRunID; the entry is normally dropped on
     * {@link finalizePromptRun}. Bounded with `MJLruCache` (rather than a plain `Map`) as a backstop: a
     * session can be closed through a DIFFERENT `RealtimeClientSessionService` instance than the one that
     * accumulated its write chain (e.g. `SessionManager`'s default construction, background janitor sweeps),
     * in which case `finalizePromptRun`'s delete lands on the wrong object and this map's entry is
     * never explicitly removed — the TTL/maxSize eviction here is what keeps that scenario bounded
     * instead of an unbounded per-process leak.
     */
    private readonly promptRunWriteChains = new MJLruCache<string, Promise<void>>({
        maxSize: 5_000,
        ttlMs: 4 * 60 * 60 * 1000, // 4h backstop — generous vs. any realistic session duration
    });

    /**
     * Serializes `task` against all other writes to the same `AIPromptRun` (see {@link promptRunWriteChains}).
     * Tasks run in call order; a failing task never breaks the chain for the next one. Returns the task's result.
     */
    private serializePromptRunWrite<T>(promptRunID: string, task: () => Promise<T>): Promise<T> {
        const prior = this.promptRunWriteChains.Get(promptRunID) ?? Promise.resolve();
        const run = prior.then(task, task);
        // Store an error-swallowing tail so one failed write doesn't reject every queued write behind it.
        this.promptRunWriteChains.Set(promptRunID, run.then(() => undefined, () => undefined));
        return run;
    }

    /**
     * Prepares a client-direct realtime session: resolves the model, assembles the companion
     * system prompt + stable tool set, and mints the {@link ClientRealtimeSessionConfig}.
     *
     * Returns a failure result (never throws) when no Realtime model/key resolves or the provider
     * cannot mint a client-direct session.
     *
     * @param input The co-agent/target/session inputs.
     * @param contextUser The calling user (threaded to metadata + memory retrieval).
     * @param provider The request-scoped metadata provider.
     * @returns The prep result (Success + ClientConfig/SessionParams, or Success: false + ErrorMessage).
     */
    public async PrepareClientSession(
        input: PrepareClientSessionInput,
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<RealtimeClientSessionPrepResult> {
        if (IsNotetakerLiveCallAgentMintTarget(input.ApplicationID)) {
            if (!(await IsNotetakerEnabledByOrg(provider, contextUser))) {
                return { Success: false, ErrorMessage: 'Notetaker is disabled for this organization.' };
            }
            if (!(await IsNotetakerLiveCallAgentEnabledByOrg(provider, contextUser))) {
                return { Success: false, ErrorMessage: 'Live Call Agent is disabled for this organization.' };
            }
        }
        // Build the canonical session params via the ONE shared producer (identity + cascade + tools +
        // voice + memory) — then do the client-direct-specific bits: SupportsClientDirect gate, mint, obs.
        const prep = await this.PrepareRealtimeSessionParams(input, contextUser, provider);
        if (!prep.Success || !prep.CoAgent || !prep.Resolution || !prep.SessionParams || !prep.EffectiveConfig) {
            return { Success: false, ErrorMessage: prep.ErrorMessage };
        }
        const { CoAgent: coAgent, Resolution: resolution, SessionParams: sessionParams, EffectiveConfig: effectiveConfig, ClientPolicy: clientPolicy } = prep;

        if (!resolution.Model.SupportsClientDirect) {
            return {
                Success: false,
                ErrorMessage: `The resolved realtime model '${resolution.APIName}' does not support client-direct sessions.`
            };
        }

        const promptID = this.resolveCoAgentSystemPrompt(coAgent).PromptID;
        const privacyAudit = await AssertRealtimePrivacyCompliance(coAgent, resolution, sessionParams, undefined, contextUser, 'RealtimeClientSessionService.PrepareClientSession', input.APIKeys, input.CredentialScope);
        const mintResult = await MintSessionWithParallelObservability({
            Mint: () => resolution.Model.CreateClientSession(sessionParams),
            CreateObservability: () => this.createCoAgentObservabilityRun(
                coAgent, promptID, resolution.ModelID, resolution.VendorID,
                input.UserID || contextUser?.ID, input.AgentSessionID,
                contextUser, provider, input.ConversationID, privacyAudit,
            ),
            OnMintFailedWithObs: (failedObs, errorMessage) => this.FinalizeCoAgentRun(
                failedObs.CoAgentRunID!, failedObs.PromptRunID ?? null,
                contextUser, provider, false, failedObs.CoAgentRunStepID ?? null, errorMessage,
            ).then(() => undefined),
        });
        if (!mintResult.Ok || !mintResult.ClientConfig) {
            return { Success: false, ErrorMessage: mintResult.ErrorMessage ?? 'Failed to mint client realtime session.' };
        }
        const clientConfig = mintResult.ClientConfig;
        const obs = mintResult.Obs ?? null;
        this.stampClientConfigTiming(clientConfig, sessionParams, resolution.Model);
        const avatarStatus = this.resolveMintedAvatarStatus(prep, clientConfig);

        const mintSnapshot = this.buildMintSnapshot(input, coAgent.ID, resolution, sessionParams, clientConfig);
        if (input.AgentSessionID?.trim()) {
            RealtimeMintSnapshotRegistry.Instance.Set(input.AgentSessionID, mintSnapshot);
        }

        // Best-effort observability log when no prompt run was created (ran in parallel with CreateClientSession above).
        this.logMissingCoAgentObservability(coAgent, promptID, obs, input.AgentSessionID, 'PrepareClientSession');

        return {
            Success: true,
            ClientConfig: clientConfig,
            SessionParams: sessionParams,
            CoAgentRunID: obs?.CoAgentRunID,
            PromptRunID: obs?.PromptRunID,
            CoAgentRunStepID: obs?.CoAgentRunStepID,
            ModelID: resolution.ModelID,
            ModelName: resolution.ModelName,
            DriverClass: resolution.DriverClass,
            NarrationInstructionsTemplate: this.resolveNarrationInstructionsTemplate() ?? undefined,
            DesktopControlNoteTemplate: this.resolveDesktopControlNoteTemplate() ?? undefined,
            EffectiveConfig: effectiveConfig,
            ClientPolicy: clientPolicy,
            NarrationPaceMs: GetNarrationPaceMs(effectiveConfig) ?? undefined,
            ...(avatarStatus ? { AvatarStatus: avatarStatus } : {}),
            MintSnapshot: ToPersistedMintSnapshot(mintSnapshot, resolution.Model),
            OutputMode: prep.OutputMode,
            ToolPolicy: prep.ToolPolicy,
            ...(prep.HostNarrowing ? { HostNarrowing: prep.HostNarrowing } : {}),
        };
    }

    /** The full mint snapshot this instance keeps for a session: what a refresh needs to re-mint it or extend its relay. */
    private buildMintSnapshot(
        input: PrepareClientSessionInput,
        coAgentID: string,
        resolution: RealtimeModelResolution,
        sessionParams: RealtimeSessionParams,
        clientConfig: ClientRealtimeSessionConfig,
    ): InMemoryRealtimeMintSnapshot {
        const sessionConfig = clientConfig.SessionConfig;
        const relayTicketId = ExtractRelayTicketId(clientConfig.RelayUrl);
        return {
            coAgentID,
            targetAgentID: input.TargetAgentID,
            modelID: resolution.ModelID,
            vendorID: resolution.VendorID,
            modelVendorID: resolution.ModelVendorID,
            driverClass: resolution.DriverClass ?? resolution.Model.constructor.name,
            credentialScope: input.CredentialScope ?? 'Any',
            ...(clientConfig.ConnectionMaxSeconds !== undefined ? { connectionMaxSeconds: clientConfig.ConnectionMaxSeconds } : {}),
            ...(clientConfig.Transport === 'relay' ? { transport: 'relay' as const } : {}),
            ...(clientConfig.ServerHeldConfig === true ? { serverHeld: true as const } : {}),
            ...(sessionParams.OutputMode === 'listen-only' ? { outputMode: 'listen-only' as const } : {}),
            ...(MinRealtimeToolPolicy(input.ToolPolicy, input.HostNarrowing?.ToolPolicy) === 'read-only'
                ? { toolPolicy: 'read-only' as const }
                : {}),
            ...(input.HostNarrowing ? { hostNarrowing: NormalizeRealtimeHostNarrowing(input.HostNarrowing) } : {}),
            sessionParams,
            ...(sessionConfig && typeof sessionConfig === 'object' && !Array.isArray(sessionConfig)
                ? { existingSessionConfig: { ...sessionConfig } }
                : {}),
            ...(relayTicketId ? { relayTicketId } : {}),
            ...(clientConfig.RelayUrl ? { relayUrl: clientConfig.RelayUrl } : {}),
        };
    }

    /**
     * Stamps `ConnectionMaxSeconds`, `SessionMaxSeconds`, `ReconnectBufferSeconds`, and
     * `TrustNativeResumption` onto the typed `ClientRealtimeSessionConfig` fields using
     * {@link ResolveRealtimeTiming} and {@link BaseRealtimeModel.ClientSessionTrustsNativeResumption}.
     * Never writes framework keys into `clientConfig.SessionConfig`, so provider payloads remain clean.
     */
    private stampClientConfigTiming(
        clientConfig: ClientRealtimeSessionConfig,
        sessionParams: RealtimeSessionParams,
        model: BaseRealtimeModel,
    ): void {
        const timing = ResolveRealtimeTiming({
            Config: sessionParams.Config,
            DriverDefaultConnectionSeconds: clientConfig.ConnectionMaxSeconds ?? model.DefaultCallDurationSeconds,
            DefaultTrustNativeResumption:
                clientConfig.TrustNativeResumption ??
                model.ClientSessionTrustsNativeResumption(clientConfig.Transport ?? 'direct'),
        });

        if (timing.ConnectionMaxSeconds !== undefined) {
            clientConfig.ConnectionMaxSeconds =
                clientConfig.ConnectionMaxSeconds !== undefined
                    ? Math.min(clientConfig.ConnectionMaxSeconds, timing.ConnectionMaxSeconds)
                    : timing.ConnectionMaxSeconds;
        }
        if (timing.SessionMaxSeconds !== undefined && clientConfig.SessionMaxSeconds === undefined) {
            clientConfig.SessionMaxSeconds = timing.SessionMaxSeconds;
        }
        if (clientConfig.ReconnectBufferSeconds === undefined) {
            clientConfig.ReconnectBufferSeconds = timing.ReconnectBufferSeconds;
        }
        if (sessionParams.ZeroDataRetention === true) {
            clientConfig.TrustNativeResumption = false;
        } else if (clientConfig.TrustNativeResumption === undefined) {
            clientConfig.TrustNativeResumption = timing.TrustNativeResumption;
        }
    }

    /**
     * Refreshes the browser-facing credential for an active client-direct realtime session without
     * re-running the companion prompt / memory / tool cascade.
     *
     * - If the session is a relay session whose ticket is still live in `RealtimeProxyRegistry`,
     *   extends the relay session in place (`ExtendRelaySession`) so existing forwarded resumption
     *   handles remain valid, and returns `Kind: 'relay'`.
     * - Otherwise re-mints via `Model.RefreshClientSessionCredential(clampedParams, snapshot.existingSessionConfig)`
     *   using the mint snapshot from `RealtimeMintSnapshotRegistry` (falling back to the server-protected
     *   `realtimeMintSnapshot` on `MJ: AI Agent Sessions.Config_` for cross-instance failover of a direct session).
     */
    public async RefreshClientSessionCredential(
        input: RefreshClientSessionCredentialInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<RefreshClientSessionCredentialResult> {
        await this.configureEngine(contextUser, provider);
        const sessionID = input.AgentSessionID?.trim();
        if (!sessionID) {
            return { Success: false, ErrorMessage: 'AgentSessionID is required to refresh a client realtime session credential.' };
        }

        const found = await this.findMintSnapshot(sessionID, input, contextUser, provider);
        if (!found.Snapshot) {
            return { Success: false, ErrorMessage: found.ErrorMessage };
        }
        const snapshot = found.Snapshot;

        const lockedOutputMode = MinRealtimeOutputMode(
            snapshot.outputMode,
            snapshot.hostNarrowing?.OutputMode,
            snapshot.sessionParams.OutputMode,
        );
        const clampedParams: RealtimeSessionParams = {
            ...snapshot.sessionParams,
            ...(lockedOutputMode === 'listen-only' ? { OutputMode: 'listen-only' as const } : {}),
            ...(input.RemainingSessionSeconds !== undefined
                ? {
                      MaxSessionSeconds:
                          snapshot.sessionParams.MaxSessionSeconds !== undefined
                              ? Math.min(snapshot.sessionParams.MaxSessionSeconds, input.RemainingSessionSeconds)
                              : input.RemainingSessionSeconds,
                  }
                : {}),
        };

        if (snapshot.relayTicketId) {
            const additionalSeconds = clampedParams.MaxSessionSeconds ?? REALTIME_RELAY_SESSION_LIFETIME_SECONDS;
            const extended = RealtimeProxyRegistry.Instance.ExtendRelaySession(
                snapshot.relayTicketId,
                additionalSeconds,
                REALTIME_RELAY_MAX_CONNECTIONS,
                { AllowFreshReopen: input.AllowFreshReopen === true },
            );
            if (extended) {
                // Stored again so the registry's TTL counts from this refresh: a relay session lives only here.
                RealtimeMintSnapshotRegistry.Instance.Set(sessionID, snapshot);
                const baseWs = ResolveRealtimeProxyBaseWsUrl(clampedParams);
                const relayUrl = snapshot.relayUrl ?? BuildRealtimeRelayUrl(baseWs, snapshot.relayTicketId);
                return {
                    Success: true,
                    Kind: 'relay',
                    Credential: {
                        Kind: 'relay',
                        ExpiresAt: extended.ExpiresAt,
                        RelayUrl: relayUrl,
                    },
                    ExpiresAt: extended.ExpiresAt,
                    RelayUrl: relayUrl,
                };
            }
        }

        const coAgent = this.resolveCoAgent({
            CoAgent: input.CoAgent,
            CoAgentID: input.CoAgentID ?? snapshot.coAgentID,
            TargetAgentID: '',
            AgentSessionID: sessionID,
        });
        if (!coAgent) {
            return {
                Success: false,
                ErrorMessage: `Co-agent '${input.CoAgentID ?? snapshot.coAgentID ?? 'unknown'}' could not be resolved for credential refresh.`,
            };
        }

        const resolution = await this.resolveModelFromSnapshot(snapshot, coAgent, input.APIKeys, contextUser);
        if (!resolution) {
            return {
                Success: false,
                ErrorMessage: `Could not resolve realtime model '${snapshot.modelID}' (${snapshot.driverClass}) for credential refresh.`,
            };
        }

        try {
            await AssertRealtimePrivacyCompliance(coAgent, resolution, clampedParams, undefined, contextUser, 'RealtimeClientSessionService.RefreshClientSessionCredential', input.APIKeys, snapshot.credentialScope);
            const clientConfig = await resolution.Model.RefreshClientSessionCredential(clampedParams, snapshot.existingSessionConfig);
            this.stampClientConfigTiming(clientConfig, clampedParams, resolution.Model);
            const newRelayTicketId = ExtractRelayTicketId(clientConfig.RelayUrl);
            if (newRelayTicketId) {
                snapshot.relayTicketId = newRelayTicketId;
                snapshot.relayUrl = clientConfig.RelayUrl;
            }
            RealtimeMintSnapshotRegistry.Instance.Set(sessionID, snapshot);
            const isRelay = clientConfig.Transport === 'relay' || Boolean(clientConfig.RelayUrl && !clientConfig.EphemeralToken);
            const credential: ClientRealtimeCredentialRefreshResult = isRelay
                ? {
                      Kind: 'relay',
                      ExpiresAt: clientConfig.ExpiresAt,
                      RelayUrl: clientConfig.RelayUrl,
                  }
                : {
                      Kind: 'token',
                      EphemeralToken: clientConfig.EphemeralToken,
                      ExpiresAt: clientConfig.ExpiresAt,
                  };
            return {
                Success: true,
                Kind: credential.Kind,
                Credential: credential,
                EphemeralToken: clientConfig.EphemeralToken,
                ExpiresAt: clientConfig.ExpiresAt,
                RelayUrl: clientConfig.RelayUrl,
                SessionConfigJson: JSON.stringify(clientConfig.SessionConfig),
                ConnectionMaxSeconds: clientConfig.ConnectionMaxSeconds,
                SessionMaxSeconds: clientConfig.SessionMaxSeconds,
                ReconnectBufferSeconds: clientConfig.ReconnectBufferSeconds,
                TrustNativeResumption: clientConfig.TrustNativeResumption,
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { Success: false, ErrorMessage: `Failed to refresh client realtime session credential: ${message}` };
        }
    }

    private async resolveModelFromSnapshot(
        snapshot: InMemoryRealtimeMintSnapshot,
        coAgent: MJAIAgentEntityExtended,
        apiKeys: AIAPIKey[] | undefined,
        contextUser: UserInfo,
    ): Promise<RealtimeModelResolution | null> {
        if (snapshot.credentialScope !== 'Any' && snapshot.credentialScope !== 'RuntimeOnly') {
            LogError(`RealtimeClientSessionService.resolveModelFromSnapshot refused invalid credentialScope '${String(snapshot.credentialScope)}'.`);
            return null;
        }
        const scope: AICredentialScope = snapshot.credentialScope;
        const resolveRunKey = this.buildRunKeyResolver(apiKeys);
        const platform = await this.resolvePlatformCredentials(scope, coAgent, snapshot.modelID, contextUser);
        const resolveKey = this.buildKeyChain(resolveRunKey, scope, platform, snapshot.modelID);

        const cachedModels = AIEngine.Instance.Models ?? [];
        if (cachedModels.length > 0) {
            const model = this.findModelByID(snapshot.modelID);
            if (!model || !model.IsActive || !this.isRealtimeModel(model)) {
                LogError(`RealtimeClientSessionService.resolveModelFromSnapshot refused inactive or non-realtime model '${snapshot.modelID}'.`);
                return null;
            }
            const vendors = ListRealtimeVendorsForModel(model.ID);
            if (vendors.length > 0) {
                const matchedVendor = vendors.find(
                    (v) =>
                        v.DriverClass === snapshot.driverClass &&
                        (!snapshot.modelVendorID || UUIDsEqual(v.ModelVendorID, snapshot.modelVendorID)),
                );
                if (!matchedVendor) {
                    LogError(
                        `RealtimeClientSessionService.resolveModelFromSnapshot refused driver '${snapshot.driverClass}' not bound to model '${model.Name}'.`,
                    );
                    return null;
                }
                return this.instantiateRealtimeVendor(model, matchedVendor, resolveKey, scope, platform, coAgent.ID);
            }
            const apiKey = resolveKey(snapshot.driverClass);
            if (apiKey) {
                const instance = CreatePrivacyAuthorizedRealtimeDriverSync({ ModelID: model.ID, VendorID: snapshot.vendorID, ModelVendorID: snapshot.modelVendorID, DriverClass: snapshot.driverClass, AgentId: coAgent.ID, ApiKeys: apiKeys, CredentialScope: scope }, () => this.createModelInstance(snapshot.driverClass, apiKey));
                if (instance) {
                    return {
                        Model: instance,
                        ModelID: model.ID,
                        VendorID: snapshot.vendorID ?? '',
                        ModelVendorID: snapshot.modelVendorID,
                        APIName: snapshot.sessionParams.Model,
                        ModelName: model.Name,
                        DriverClass: snapshot.driverClass,
                    };
                }
            }
            return null;
        }

        const apiKey = resolveKey(snapshot.driverClass);
        if (apiKey) {
            const instance = CreatePrivacyAuthorizedRealtimeDriverSync({ ModelID: snapshot.modelID, VendorID: snapshot.vendorID, ModelVendorID: snapshot.modelVendorID, DriverClass: snapshot.driverClass, AgentId: coAgent.ID, ApiKeys: apiKeys, CredentialScope: scope }, () => this.createModelInstance(snapshot.driverClass, apiKey));
            if (instance) {
                return {
                    Model: instance,
                    ModelID: snapshot.modelID,
                    VendorID: snapshot.vendorID ?? '',
                    ModelVendorID: snapshot.modelVendorID,
                    APIName: snapshot.sessionParams.Model,
                    DriverClass: snapshot.driverClass,
                };
            }
        }
        const fallback = await this.resolveRealtimeModel(coAgent, resolveRunKey, scope, false, platform);
        if (fallback && (UUIDsEqual(fallback.ModelID, snapshot.modelID) || !fallback.DriverClass || fallback.DriverClass === snapshot.driverClass)) {
            return fallback;
        }
        return null;
    }

    private validatePersistedMintSnapshot(
        candidate: PersistedRealtimeMintSnapshot | RealtimeJsonValue | object | undefined,
        expectedCoAgentID?: string,
    ): InMemoryRealtimeMintSnapshot | null {
        if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
            return null;
        }
        const parsed = candidate as Partial<PersistedRealtimeMintSnapshot>;
        if (
            typeof parsed.modelID !== 'string' ||
            parsed.modelID.trim().length === 0 ||
            typeof parsed.driverClass !== 'string' ||
            parsed.driverClass.trim().length === 0 ||
            (parsed.credentialScope !== 'Any' && parsed.credentialScope !== 'RuntimeOnly') ||
            !parsed.sessionParams ||
            typeof parsed.sessionParams !== 'object' ||
            Array.isArray(parsed.sessionParams) ||
            typeof parsed.sessionParams.Model !== 'string'
        ) {
            return null;
        }
        if (
            expectedCoAgentID &&
            typeof parsed.coAgentID === 'string' &&
            parsed.coAgentID.trim().length > 0 &&
            !UUIDsEqual(parsed.coAgentID, expectedCoAgentID)
        ) {
            LogError(
                `RealtimeClientSessionService.validatePersistedMintSnapshot refused snapshot whose coAgentID '${parsed.coAgentID}' does not match session coAgentID '${expectedCoAgentID}'.`,
            );
            return null;
        }
        return {
            coAgentID: typeof parsed.coAgentID === 'string' ? parsed.coAgentID : expectedCoAgentID,
            ...(typeof parsed.targetAgentID === 'string' ? { targetAgentID: parsed.targetAgentID } : {}),
            modelID: parsed.modelID,
            vendorID: typeof parsed.vendorID === 'string' ? parsed.vendorID : undefined,
            modelVendorID: typeof parsed.modelVendorID === 'string' ? parsed.modelVendorID : undefined,
            driverClass: parsed.driverClass,
            credentialScope: parsed.credentialScope,
            ...(typeof parsed.connectionMaxSeconds === 'number' ? { connectionMaxSeconds: parsed.connectionMaxSeconds } : {}),
            sessionParams: parsed.sessionParams,
            ...(parsed.existingSessionConfig && typeof parsed.existingSessionConfig === 'object' && !Array.isArray(parsed.existingSessionConfig)
                ? { existingSessionConfig: parsed.existingSessionConfig }
                : {}),
        };
    }

    /**
     * The session's mint snapshot: this instance's copy, else the persisted copy (the one the caller passed, else the one
     * read from the session row), validated and then kept here. A relay session's persisted copy holds no session params,
     * so on any instance but the one that minted it the lookup fails with a reason the caller can show.
     */
    private async findMintSnapshot(
        sessionID: string,
        input: RefreshClientSessionCredentialInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<{ Snapshot?: InMemoryRealtimeMintSnapshot; ErrorMessage?: string }> {
        const cached = RealtimeMintSnapshotRegistry.Instance.Get(sessionID);
        if (cached) {
            return { Snapshot: cached };
        }
        let snapshot = this.validatePersistedMintSnapshot(input.PersistedMintSnapshot, input.CoAgentID);
        let boundKind = InstanceBoundMintSnapshotKind(input.PersistedMintSnapshot);
        if (!snapshot && !boundKind) {
            const stored = await this.loadPersistedMintSnapshot(sessionID, contextUser, provider);
            boundKind = InstanceBoundMintSnapshotKind(stored?.Snapshot);
            snapshot = stored ? this.validatePersistedMintSnapshot(stored.Snapshot, input.CoAgentID ?? stored.AgentID) : null;
        }
        if (!snapshot) {
            return {
                ErrorMessage: boundKind
                    ? `Realtime session '${sessionID}' is a ${boundKind} session: only the MJAPI instance that minted it can refresh its credential.`
                    : `No valid mint snapshot found for realtime session '${sessionID}'.`,
            };
        }
        RealtimeMintSnapshotRegistry.Instance.Set(sessionID, snapshot);
        return { Snapshot: snapshot };
    }

    /** The `realtimeMintSnapshot` stored on the session row, not yet validated, with the row's co-agent; null when absent. */
    private async loadPersistedMintSnapshot(
        agentSessionID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<{ Snapshot: PersistedRealtimeMintSnapshot | RealtimeJsonValue; AgentID: string } | null> {
        try {
            const session = await provider.GetEntityObject<MJAIAgentSessionEntity>('MJ: AI Agent Sessions', contextUser);
            if (!(await session.Load(agentSessionID)) || !session.Config_) {
                return null;
            }
            const configObj = JSON.parse(session.Config_) as { realtimeMintSnapshot?: PersistedRealtimeMintSnapshot | RealtimeJsonValue };
            return { Snapshot: configObj.realtimeMintSnapshot, AgentID: session.AgentID };
        } catch (error) {
            LogError(`RealtimeClientSessionService.loadPersistedMintSnapshot failed: ${error instanceof Error ? error.message : String(error)}`);
            return null;
        }
    }

    /**
     * The call's avatar status once the driver has minted the session (see {@link ResolveRealtimeAvatarStatus}), with one
     * log line saying whether the avatar shows. `undefined`, and no line, when the session asked for no avatar.
     */
    private resolveMintedAvatarStatus(prep: RealtimeSessionParamsPrep, clientConfig: ClientRealtimeSessionConfig): RealtimeAvatarStatus | undefined {
        const resolution = prep.Resolution;
        const apiName = resolution?.APIName ?? clientConfig.Model;
        const status = ResolveRealtimeAvatarStatus({
            Resolution: prep.AvatarResolution ?? {},
            ModelSupportsAvatarOutput: resolution
                ? RealtimeModelShowsAvatar({ ModelID: resolution.ModelID, APIName: apiName, Model: resolution.Model }, AIEngine.Instance)
                : false,
            DriverStatus: clientConfig.AvatarStatus,
        });
        if (status) {
            console.log(`[RealtimeCoAgent] mint avatar model=${apiName} shown=${status.Granted} reason=${status.Reason ?? 'none'}`);
        }
        return status;
    }

    /**
     * Wires a **server long-lived (bridged)** realtime session onto the SAME core machinery the
     * client-direct path uses — so a LiveKit (or future Zoom/Teams) agent does real work and is tracked
     * identically, with **zero host-local re-implementation**. This is the Phase 2 counterpart to
     * {@link PrepareClientSession}: the browser relays tool calls back over GraphQL to `ExecuteRelayedTool`,
     * whereas here the server holds the live {@link IRealtimeSession} and we wire its `OnToolCall` directly to
     * the SAME {@link ExecuteRelayedTool} (so `invoke-target-agent` runs the target via `AgentRunner`, nests
     * under the co-agent run, supports barge-in cancel + paused-run resume — all of it, for free).
     *
     * Responsibilities, in order:
     * 0. Report the avatar status the driver had nothing to say about: a prep that asked the driver for no avatar (a
     *    phone call, no face for the model's vendor, an unknown avatar, a Video/Output row that turns video off) leaves
     *    the driver nothing to report, and a driver that renders no avatar ignores a request, so the session's
     *    `AvatarStatus` says why instead of saying nothing ({@link ResolveBridgedAvatarStatus}).
     * 1. Create the co-agent observability run (+ prompt run + step) so the voice session shows up in the
     *    agent-run timeline and delegated runs nest under it (best-effort; a failure just omits the ids).
     * 2. Record the session's usage on the co-agent prompt run, as client-direct calls do: `session.OnUsage` →
     *    {@link BridgeRealtimeUsageRecorder} → {@link AccumulatePromptRunUsage}, every 10 s and once more at finalize.
     * 3. Wire `session.OnToolCall` → `ExecuteRelayedTool` → `session.SendToolResult`.
     * 4. Guarantee finalize-once: wrap `session.Close()` and listen for an unexpected drop (`OnClose`), both
     *    routed through one idempotent finalizer. The bridge teardown calls `Close()`, so the run finalizes
     *    on graceful end; a dropped socket finalizes via `OnClose`, and a `Close()` after it waits for that
     *    finalize. The wrapped `Close()` closes the model session first (waiting up to
     *    {@link BRIDGE_SESSION_CLOSE_WAIT_MS}), so the usage it reports while closing is recorded; the
     *    finalizer then writes the session's last usage before it finalizes the runs, so the prompt run is
     *    priced from its final counts.
     *
     * @param session The live realtime session the bridge owns (from `model.StartSession`).
     * @param input The same prep input used to build the session (carries AgentSessionID, TargetAgentID, …).
     * @param prep The successful {@link PrepareRealtimeSessionParams} result (CoAgent + Resolution).
     * @param contextUser The calling user (threaded into observability + delegated runs).
     * @param provider The request-scoped metadata provider.
     * @returns A {@link BridgeRealtimeRuntime} the bridge holds for the session lifetime.
     */
    public async WireBridgeRealtimeSession(
        session: IRealtimeSession,
        input: PrepareClientSessionInput,
        prep: RealtimeSessionParamsPrep,
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<BridgeRealtimeRuntime> {
        this.reportBridgedAvatarStatus(session, input, prep);
        const coAgent = prep.CoAgent;
        const resolution = prep.Resolution;
        if (!coAgent || !resolution) {
            // Prep must have succeeded before wiring; degrade to a tool-error fallback rather than throw.
            return this.wireBridgeFallbackRuntime(session);
        }

        // The delegation set the model may reach, narrowed to what THIS run-as user may run (the browser path
        // applies the same filter; without it a bridged call would reach colleagues the caller cannot).
        const allowedAgents = await FilterAllowedAgentsByCanRun(prep.EffectiveConfig?.realtime?.allowedAgents, contextUser);
        // Spoken progress while delegated work runs — the same pacing/wording the generic session runner uses.
        const narrator = new DelegationNarrator({
            GetSession: () => session,
            NarrationInstructionsTemplate: this.resolveNarrationInstructionsTemplate(),
            NarrationPaceMs: GetNarrationPaceMs(prep.EffectiveConfig) ?? undefined,
        });
        let localToolHandler: BridgeLocalToolHandler | undefined;

        const promptID = this.resolveCoAgentSystemPrompt(coAgent).PromptID;
        const privacyAudit = await AssertRealtimePrivacyCompliance(coAgent, resolution, prep.SessionParams, undefined, contextUser, 'RealtimeClientSessionService.WireBridgeRealtimeSession', input.APIKeys, input.CredentialScope);
        const obs = await this.createCoAgentObservabilityRun(
            coAgent, promptID, resolution.ModelID, resolution.VendorID,
            input.UserID || contextUser?.ID, input.AgentSessionID,
            contextUser, provider, input.ConversationID, privacyAudit,
        );
        this.logMissingCoAgentObservability(coAgent, promptID, obs, input.AgentSessionID, 'WireBridgeRealtimeSession');
        const usage = this.wireBridgeUsage(session, obs?.PromptRunID, contextUser, provider);
        const finalize = this.createBridgeFinalizer(obs, usage, contextUser, provider);

        this.wireBridgeToolCalls(session, {
            Input: input,
            Prep: prep,
            ParentRunID: obs?.CoAgentRunID,
            AllowedAgents: allowedAgents,
            Narrator: narrator,
            LocalToolHandler: () => localToolHandler,
            ContextUser: contextUser,
            Provider: provider,
        });
        this.finalizeOnBridgeClose(session, narrator, finalize, obs?.PromptRunID);

        const runtime: BridgeRealtimeRuntime = {
            CoAgentRunID: obs?.CoAgentRunID,
            PromptRunID: obs?.PromptRunID,
            Finalize: finalize,
            CancelInFlightDelegations: () => {
                narrator.Cancel(); // a stale "still working on it" line must not be spoken over the caller
                return this.CancelInFlightDelegations(input.AgentSessionID);
            },
            CancelPendingNarration: () => narrator.Cancel(),
            SetLocalToolHandler: (handler) => { localToolHandler = handler; },
            WatchesMeetingVideo: GetWatchesMeetingVideo(prep.EffectiveConfig),
        };
        bridgeRuntimes.set(session, runtime);
        return runtime;
    }

    /**
     * Gives a bridged session the avatar status its driver had nothing to say about ({@link ResolveBridgedAvatarStatus}),
     * with one log line: a prep that asked the driver for no avatar (a phone call, no face for the model's vendor, an
     * unknown avatar, a Video/Output row that turns video off) leaves the driver nothing to report, and a driver that
     * renders no avatar ignores a request and reports nothing. A host reads it like any driver's status (the LiveKit room
     * puts it on the agent's bot, so the room shows its notice). A status the driver reported stands.
     */
    private reportBridgedAvatarStatus(session: IRealtimeSession, input: PrepareClientSessionInput, prep: RealtimeSessionParamsPrep): void {
        const model = prep.Resolution;
        const status = ResolveBridgedAvatarStatus({
            Resolution: prep.AvatarResolution,
            RoomDelivery: input.AvatarDelivery === 'room',
            ModelShowsAvatar: () => (model ? RealtimeModelShowsAvatar(model, AIEngine.Instance) : false),
            DriverStatus: session.AvatarStatus,
        });
        if (!status || status === session.AvatarStatus) {
            return;
        }
        session.AvatarStatus = status;
        const asked = prep.AvatarResolution?.Reason ? 'the driver was asked for none' : 'the driver was asked for one and reported nothing';
        LogStatus(`[RealtimeCoAgent] bridged session avatar: audio only (${status.Reason}); ${asked}.`);
    }

    /**
     * Records a bridged session's usage on its co-agent prompt run. The recorder is the session's only `OnUsage`
     * subscriber: drivers keep one usage handler. Without a prompt run there is nowhere to record, so nothing subscribes
     * and one line is logged, as the client-direct relay logs a dropped delta.
     */
    private wireBridgeUsage(
        session: IRealtimeSession,
        promptRunID: string | undefined,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): BridgeRealtimeUsageRecorder | undefined {
        if (!promptRunID) {
            LogStatus('WireBridgeRealtimeSession: the session has no co-agent prompt run, so its usage is not recorded.');
            return undefined;
        }
        const recorder = new BridgeRealtimeUsageRecorder(
            (write) => this.AccumulatePromptRunUsage(promptRunID, write.InputTokens, write.OutputTokens, contextUser, provider, write.Details),
            `prompt run ${promptRunID}`,
        );
        session.OnUsage((usage) => recorder.Add(usage));
        return recorder;
    }

    /**
     * The bridged session's finalizer. It closes the usage recorder first (no more updates; the unwritten usage is
     * written), so the prompt run's cost, computed when finalize stamps `CompletedAt`, covers the whole session. On a
     * graceful close it runs after the model session closed (see `finalizeOnBridgeClose`).
     *
     * It runs once, and every call returns the first call's promise: whichever path calls second (a `Close()` after a
     * dropped connection's `OnClose` started the finalize) resolves only once the runs are finalized and priced. The
     * first call decides the outcome (see {@link BridgeRealtimeRuntime.Finalize}).
     */
    private createBridgeFinalizer(
        obs: CoAgentObservabilityRunIds | null,
        usage: BridgeRealtimeUsageRecorder | undefined,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): (success: boolean, errorMessage?: string) => Promise<void> {
        let finalizing: Promise<void> | undefined;
        const finalizeRuns = async (success: boolean, errorMessage?: string): Promise<void> => {
            await usage?.Close();
            await this.FinalizeCoAgentRun(
                obs?.CoAgentRunID ?? null, obs?.PromptRunID ?? null,
                contextUser, provider, success, obs?.CoAgentRunStepID ?? null, errorMessage,
            );
        };
        return (success: boolean, errorMessage?: string): Promise<void> => {
            finalizing ??= finalizeRuns(success, errorMessage);
            return finalizing;
        };
    }

    /** Tool calls → the host's local handler or the shared delegation entry point, then the result back to the model. */
    private wireBridgeToolCalls(session: IRealtimeSession, wiring: BridgeToolCallWiring): void {
        session.OnToolCall(async (call) => {
            try {
                const localHandler = wiring.LocalToolHandler();
                const resultJson = localHandler?.Handles(call.ToolName)
                    ? await localHandler.Execute(call)
                    : (await wiring.Narrator.Track(() => this.ExecuteRelayedTool(
                        {
                            AgentSessionID: wiring.Input.AgentSessionID,
                            ParentRunID: wiring.ParentRunID,
                            TargetAgentID: wiring.Input.TargetAgentID,
                            AllowedAgents: wiring.AllowedAgents,
                            DirectActions: wiring.Prep.EffectiveConfig?.realtime?.directActions,
                            // The preparing run's scope and skills, from the server-built prep input.
                            RunScope: wiring.Input.RunScope,
                            ActiveSkillIDs: wiring.Input.ActiveSkillIDs,
                            OnProgress: (progress) => wiring.Narrator.HandleProgress(progress),
                            Call: call,
                        },
                        wiring.ContextUser, wiring.Provider,
                    ))).ResultJson;
                await session.SendToolResult(call.CallID, resultJson);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                LogError(`WireBridgeRealtimeSession: tool '${call.ToolName}' failed: ${message}`);
                await session.SendToolResult(call.CallID, JSON.stringify({ success: false, error: message }));
            }
        });
    }

    /**
     * Finalizes on graceful teardown (the bridge calls `Close()`) and on an unexpected drop. Both go through the one
     * finalizer, which runs once: a double fire finalizes once, and a `Close()` after a drop waits for the finalize the
     * drop started, so it resolves only once the runs are finalized. Both finalize as completed: a host whose bridge
     * start failed calls {@link BridgeRealtimeRuntime.Finalize} with `false` and the start's error before it closes the
     * session.
     *
     * `Close()` closes the model session before it finalizes: a session reports its last usage while it closes (a
     * Gemini avatar session, the seconds of video not reported yet), and the finalizer stores only what was reported
     * before it ran. The close is waited for up to {@link BRIDGE_SESSION_CLOSE_WAIT_MS}. The runs are finalized whether
     * the close finished, failed or is still running; a failed close still rejects, after the finalize.
     *
     * @param promptRunID The session's co-agent prompt run, which names the session in a log line.
     */
    private finalizeOnBridgeClose(
        session: IRealtimeSession,
        narrator: DelegationNarrator,
        finalize: (success: boolean) => Promise<void>,
        promptRunID: string | undefined,
    ): void {
        const originalClose = session.Close.bind(session);
        const label = promptRunID ? `prompt run ${promptRunID}` : 'a session with no co-agent prompt run';
        session.Close = async (): Promise<void> => {
            narrator.Cancel(); // nothing more is spoken on a session that is closing
            try {
                await closeBridgedSessionWithin(originalClose, BRIDGE_SESSION_CLOSE_WAIT_MS, label);
            } finally {
                await finalize(true);
            }
        };
        session.OnClose?.(() => { void finalize(true); });
    }

    /**
     * Degenerate {@link BridgeRealtimeRuntime} for the rare case wiring is attempted without a resolved
     * co-agent: answer every tool call with a clear "not available" error and a no-op finalize. Keeps the
     * bridge from hanging on a tool call when prep was incomplete.
     */
    private wireBridgeFallbackRuntime(session: IRealtimeSession): BridgeRealtimeRuntime {
        session.OnToolCall((call) => {
            void session.SendToolResult(
                call.CallID,
                JSON.stringify({ success: false, error: 'Tool execution is unavailable — the co-agent did not resolve. Let the user know.' }),
            );
        });
        const runtime: BridgeRealtimeRuntime = {
            Finalize: async () => { /* nothing to finalize */ },
            CancelInFlightDelegations: () => 0,
            CancelPendingNarration: () => { /* nothing is narrated */ },
            SetLocalToolHandler: () => { /* no tool path to extend */ },
            WatchesMeetingVideo: false,
        };
        bridgeRuntimes.set(session, runtime);
        return runtime;
    }

    /**
     * **The single source of truth for realtime session prep.** Builds the {@link RealtimeSessionParams}
     * for a co-agent voicing a target: resolves the co-agent, the effective config via the full precedence
     * cascade (type-default < co-agent < **target** < runtime override), the realtime model, then assembles
     * the companion system prompt (**first-person as the TARGET** — this is what gives every host the right
     * identity), the stable tool set (**always including `invoke-target-agent`**), voice, and memory.
     *
     * EVERY realtime host consumes this — native chat via {@link PrepareClientSession} → `CreateClientSession`,
     * and the server-bridged hosts (LiveKit, future Zoom/Teams) via `StartSession`. Hosts differ ONLY in how
     * they OPEN the session and their media transport; identity/precedence/prompt/tools live here, once. Do
     * NOT re-implement this in a host. See `plans/realtime/realtime-core-host-convergence.md`.
     *
     * Pure-ish and side-effect-free (no session opened, no observability run created) — those are the
     * opener's concern. Never throws — returns `Success: false` on failure.
     *
     * @param input The co-agent/target/session inputs (the runtime override rides `ConfigOverridesJson`).
     * @param contextUser The calling user (threaded to metadata + memory retrieval).
     * @param provider The request-scoped metadata provider.
     * @returns The prep result: `Success` + co-agent/resolution/effective-config/session-params, or `Success: false`.
     */
    public async PrepareRealtimeSessionParams(
        input: PrepareClientSessionInput,
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<RealtimeSessionParamsPrep> {
        await this.configureEngine(contextUser, provider);

        const sessionKey = input.AgentSessionID?.trim();
        if (sessionKey) {
            if (input.ConversationID?.trim()) {
                this.sessionConversationIds.Set(sessionKey, input.ConversationID.trim());
            }
            if (input.ConversationArtifacts?.length) {
                this.RecordSessionArtifacts(sessionKey, input.ConversationArtifacts);
            }
            RealtimeSessionProvenanceRegistry.Instance.RecordSessionOpenProvenance(sessionKey, input.ConversationArtifacts, input.AppContext);
        }

        const coAgent = this.resolveCoAgent(input);
        if (!coAgent) {
            return { Success: false, ErrorMessage: 'The Realtime Co-Agent could not be resolved from the supplied id or entity.' };
        }

        // Effective config via the surface-agnostic cascade: type DefaultConfiguration < co-agent
        // TypeConfiguration < TARGET agent TypeConfiguration < APP (Application.AgentSettings.Realtime) <
        // runtime overrides (authorization-gated upstream). This is the identical precedence on every host.
        // Memoize `loadAppAgentSettings` across this prepare call so `resolveAppRealtimeOverrides` and
        // `resolveSessionClientToolTiers` share a single `MJ: Applications` read, and start memory
        // assembly in parallel with model resolution + channel scoping.
        const appSettingsCache = new Map<string, Promise<IAgentSettings | null>>();
        const targetAgent = this.resolveTargetAgent(input.TargetAgentID);
        const memoryPromise = this.assembleMemoryContext(input, coAgent, contextUser, provider).catch(() => '');
        const appSettingsJson = await this.resolveAppRealtimeOverrides(input.ApplicationID, contextUser, provider, appSettingsCache);
        const effectiveConfig = this.resolveEffectiveConfig(coAgent, input.ConfigOverridesJson, targetAgent, appSettingsJson);
        this.logDeprecatedVideoKeys(effectiveConfig, coAgent, targetAgent);

        const normalizedNarrowing = NormalizeRealtimeHostNarrowing(input.HostNarrowing);
        const effectiveOutputMode = MinRealtimeOutputMode(input.OutputMode, normalizedNarrowing?.OutputMode);
        const effectiveToolPolicy = MinRealtimeToolPolicy(input.ToolPolicy, normalizedNarrowing?.ToolPolicy);
        const policyNormalizedInput: PrepareClientSessionInput = {
            ...input, OutputMode: effectiveOutputMode, ToolPolicy: effectiveToolPolicy,
            ...(await ConversationHasCapabilityEnvelope(input.ConversationID, contextUser, provider) ? { ExcludeDirectActions: true } : {}),
            ...(normalizedNarrowing ? { HostNarrowing: normalizedNarrowing } : {}),
        };

        const outcome = await this.resolveModelForSession(policyNormalizedInput, coAgent, effectiveConfig, contextUser);
        if (!outcome.Resolution) {
            return { Success: false, ErrorMessage: outcome.ErrorMessage ?? this.noModelMessage(input.CredentialScope) };
        }
        const resolution = outcome.Resolution;

        let hostTools = policyNormalizedInput.HostTools;
        if (policyNormalizedInput.ResolveHostTools) {
            const dynamicHostTools = policyNormalizedInput.ResolveHostTools({
                ModelID: resolution.ModelID,
                ModelVendorID: resolution.ModelVendorID,
                DriverClass: resolution.DriverClass,
            });
            if (dynamicHostTools !== undefined) {
                hostTools = dynamicHostTools;
            }
        }

        const effectiveInput = hostTools !== policyNormalizedInput.HostTools ? { ...policyNormalizedInput, HostTools: hostTools } : policyNormalizedInput;
        // One answer for the whole session: it lowers channel exposure here and keeps the driver from
        // turning on provider features that store session data (Gemini session resumption).
        const zeroDataRetention = this.modelHasZeroDataRetention(resolution.ModelID, resolution.ModelVendorID);
        // Channel scoping + client-tool tiers: narrows the declared tools to the scope's decision and
        // folds the app tier into the capability manifest the prompt renders. The scoped input is what
        // the prompt/tool builders see, so a vetoed channel is absent from the framing as well as the tools.
        const [scoped, preloadedMemory] = await Promise.all([
            this.scopeSessionInput(effectiveInput, effectiveConfig, contextUser, provider, zeroDataRetention, appSettingsCache),
            memoryPromise,
        ]);
        // A session nobody would see an avatar in (a phone call, an app without agent video, or listen-only) asks the driver for none
        // and keeps the persona's voice.
        const avatar =
            effectiveOutputMode === 'listen-only'
                ? {}
                : WithoutUnseenAvatar(
                      this.ResolveSessionAvatar(scoped.Input, coAgent, effectiveConfig, resolution.ModelID, resolution.ModelVendorID),
                      scoped.Input,
                  );
        const sessionParams: RealtimeSessionParams = {
            ...(await this.buildSessionParams(
                scoped.Input, coAgent, resolution.APIName, contextUser, provider, effectiveConfig, resolution.DriverClass,
                resolution.ModelID, resolution.ModelVendorID, avatar, preloadedMemory, scoped.ClientPolicy,
            )),
            ZeroDataRetention: zeroDataRetention,
            OutputMode: effectiveOutputMode,
            ...(scoped.Input.ListenOnly ? { ListenOnly: scoped.Input.ListenOnly } : {}),
        };

        return {
            Success: true, CoAgent: coAgent, Resolution: resolution, EffectiveConfig: effectiveConfig, SessionParams: sessionParams,
            ClientPolicy: scoped.ClientPolicy, AvatarResolution: avatar,
            OutputMode: effectiveOutputMode,
            ToolPolicy: effectiveToolPolicy,
            ...(normalizedNarrowing ? { HostNarrowing: normalizedNarrowing } : {}),
        };
    }

    /**
     * Applies channel scoping and the client-tool tiers to a prepare input.
     *
     * - **App tier into the prompt.** `Application.AgentSettings.ClientTools` is resolved to metadata
     *   and layered, through the unified {@link ResolveClientTools}, beneath the live surface's own
     *   manifest in the app-context snapshot — so the co-agent is told about tools the app declares
     *   even when the active surface did not republish them. (Only the HOST can run them; the browser
     *   reports "declared but not registered" for one it has no handler for.) The agent's static
     *   junction tools are deliberately NOT added to the voice prompt — voice prompts are
     *   token-sensitive and a tool with no browser handler is noise — but they ride the returned policy
     *   so the browser can describe them.
     * - **Channel scoping.** When the browser reported candidates, they are scoped against the
     *   registry and the cascade's `channels` section, and the declared tools narrowed to match
     *   ({@link BuildSessionChannelPolicy}).
     *
     * @returns The (possibly adjusted) input, and the policy to hand back when candidates were reported.
     */
    protected async scopeSessionInput(
        input: PrepareClientSessionInput,
        effectiveConfig: RealtimeCoAgentConfig,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        modelHasZeroDataRetention = false,
        appSettingsCache?: Map<string, Promise<IAgentSettings | null>>
    ): Promise<{ Input: PrepareClientSessionInput; ClientPolicy?: RealtimeSessionClientPolicy }> {
        const isReadOnly = MinRealtimeToolPolicy(input.ToolPolicy, input.HostNarrowing?.ToolPolicy) === 'read-only';
        const rawTiers = await this.resolveSessionClientToolTiers(input.ApplicationID, input.TargetAgentID, contextUser, appSettingsCache);
        const tiers: RealtimeSessionClientTools = isReadOnly
            ? {
                  ...(rawTiers.App ? { App: rawTiers.App.filter(t => t.ReadOnly === true) } : {}),
                  ...(rawTiers.Static ? { Static: rawTiers.Static.filter(t => t.ReadOnly === true) } : {}),
              }
            : rawTiers;
        const baseAppContext = isReadOnly && input.AppContext?.Capabilities?.Tools
            ? {
                  ...input.AppContext,
                  Capabilities: {
                      ...input.AppContext.Capabilities,
                      Tools: input.AppContext.Capabilities.Tools.filter(t => t.ReadOnly === true),
                  },
              }
            : input.AppContext;
        const appContext = this.withAppToolTier(baseAppContext, tiers.App, input.TargetAgentID);
        const candidates = input.ChannelCandidates ?? [];
        if (candidates.length === 0) {
            return { Input: appContext === input.AppContext ? input : { ...input, AppContext: appContext } };
        }
        const outcome = BuildSessionChannelPolicy({
            Candidates: candidates,
            ChannelsConfig: effectiveConfig.realtime?.channels ?? null,
            Registry: this.readChannelRegistry(provider),
            ClientTools: input.ExtraTools,
            ClientToolTiers: tiers,
            ModelHasZeroDataRetention: modelHasZeroDataRetention,
            HostNarrowing: input.HostNarrowing?.Channels ?? null,
        });
        return {
            Input: { ...input, ExtraTools: outcome.ClientTools, AppContext: appContext },
            ClientPolicy: outcome.Policy,
        };
    }

    /**
     * Whether the session model's effective catalog configuration (type < model < vendor < model-vendor)
     * declares `Privacy.ZeroDataRetention: true`. Fails closed: a model or vendor row that cannot be
     * resolved, or a catalog lookup that throws, reads as "not declared", so an agent that REQUIRES zero
     * data retention loses exposure rather than gaining it. Overridable seam.
     *
     * @param modelID The resolved `MJ: AI Models` id.
     * @param modelVendorID The resolved model-vendor row id (the cascade's most specific layer).
     */
    protected modelHasZeroDataRetention(modelID: string | undefined, modelVendorID: string | undefined): boolean {
        if (!modelID) {
            return false;
        }
        try {
            return IsZeroDataRetention(AIEngine.Instance.GetEffectiveModelConfiguration(modelID, modelVendorID));
        } catch (error) {
            LogError(`RealtimeClientSessionService.modelHasZeroDataRetention failed for model '${modelID}': ${error instanceof Error ? error.message : String(error)}`);
            return false;
        }
    }

    /**
     * Layers the app's client tools beneath the surface's manifest in the app-context snapshot, through
     * the unified resolver (`session > app`, first match by name wins). Returns the SAME snapshot object
     * when nothing changes, so callers can detect "no change" by identity.
     */
    private withAppToolTier(
        appContext: AppContextSnapshot | undefined,
        appTools: ReadonlyArray<ClientToolMetadata> | undefined,
        targetAgentId: string
    ): AppContextSnapshot | undefined {
        if (!appContext || !appTools || appTools.length === 0) {
            return appContext;
        }
        const surfaceTools = appContext.Capabilities?.Tools;
        const tools = ResolveClientTools({ agentId: targetAgentId, sessionTools: surfaceTools, appTools: [...appTools] });
        if (surfaceTools && tools.length === surfaceTools.length) {
            return appContext; // the surface already covered every app tool
        }
        return { ...appContext, Capabilities: { ...appContext.Capabilities, Tools: tools } };
    }

    /**
     * The server's view of the channel registry (`MJ: AI Agent Channels`), read from the request
     * provider's cached {@link AIEngineBase} rows (already configured by the prepare). Overridable seam.
     * Tolerant: an unloaded cache yields an empty registry (every candidate then reads as having no
     * row), never a throw.
     */
    protected readChannelRegistry(provider: IMetadataProvider): RealtimeChannelRegistryRow[] {
        try {
            const engine = AIEngineBase.GetProviderInstance<AIEngineBase>(provider, AIEngineBase) as AIEngineBase;
            return (engine.AgentChannels ?? []).map(c => ({ Name: c.Name, IsActive: c.IsActive }));
        } catch (error) {
            LogError(`RealtimeClientSessionService.readChannelRegistry failed: ${error instanceof Error ? error.message : String(error)}`);
            return [];
        }
    }

    /**
     * Resolves the client-tool tiers the browser is told about at mint: the APP tier
     * (`Application.AgentSettings.ClientTools` resolved against the tool-definition catalog) and the
     * STATIC tier (the target agent's `MJ: AI Agent Client Tools` junction). Overridable seam; tolerant —
     * any failure yields empty tiers and never fails the mint.
     */
    protected async resolveSessionClientToolTiers(
        applicationId: string | undefined,
        targetAgentId: string,
        contextUser: UserInfo,
        appSettingsCache?: Map<string, Promise<IAgentSettings | null>>
    ): Promise<RealtimeSessionClientTools> {
        const tiers: RealtimeSessionClientTools = {};
        try {
            const settings = await this.loadAppAgentSettingsCached(applicationId, contextUser, appSettingsCache);
            const definitions = AIEngine.Instance.ClientToolDefinitions ?? [];
            const app = ResolveAppClientToolMetadata(settings?.ClientTools, definitions, ref =>
                LogStatus(`RealtimeClientSessionService: the app's client tool '${ref.Name ?? ref.ClientToolDefinitionID}' matches no tool definition — skipping it.`));
            if (app.length > 0) {
                tiers.App = app;
            }
            const stat = targetAgentId ? AIEngine.Instance.GetClientToolsForAgent(targetAgentId).map(ClientToolMetadataFromDefinition) : [];
            if (stat.length > 0) {
                tiers.Static = stat;
            }
        } catch (error) {
            LogError(`RealtimeClientSessionService.resolveSessionClientToolTiers failed: ${error instanceof Error ? error.message : String(error)}`);
        }
        return tiers;
    }

    /**
     * Resolves the EFFECTIVE realtime configuration via the surface-agnostic precedence cascade:
     * agent-TYPE `DefaultConfiguration` (base) < **co-agent** `TypeConfiguration` < **target agent**
     * `TypeConfiguration` < (pre-authorized) runtime override — deep-merged per key and normalized.
     * The target layer is what makes a voiced agent (Sage, Marketing Agent, …) carry its own voice/model
     * regardless of host. Tolerant end-to-end: malformed layers contribute nothing and an unloaded metadata
     * cache yields no type defaults. See `plans/realtime/realtime-core-host-convergence.md`.
     *
     * @param coAgent The resolved co-agent.
     * @param overridesJson The pre-authorized runtime override layer, when present.
     * @param targetAgent The TARGET agent being voiced, when distinct from the co-agent — contributes the
     *   per-voiced-agent layer (above the co-agent, below the runtime override). Omit when there is none.
     * @returns The normalized effective configuration (possibly empty, never `null`).
     */
    protected resolveEffectiveConfig(
        coAgent: MJAIAgentEntityExtended,
        overridesJson?: string,
        targetAgent?: MJAIAgentEntityExtended | null,
        appSettingsJson?: string | null
    ): RealtimeCoAgentConfig {
        return ResolveEffectiveRealtimeConfig(
            this.getAgentTypeDefaultConfiguration(coAgent),
            coAgent.TypeConfiguration ?? null,
            overridesJson ?? null,
            targetAgent?.TypeConfiguration ?? null,
            appSettingsJson ?? null
        );
    }

    /**
     * Logs one line, once per co-agent and target pair per process, when the effective configuration sets
     * `realtime.video.provider` or `realtime.video.providers`. Both are deprecated and nothing reads them, so an author
     * who set them would otherwise get nothing and no word of it.
     *
     * @param config The effective configuration.
     * @param coAgent The co-agent.
     * @param targetAgent The voiced agent, when there is one.
     */
    private logDeprecatedVideoKeys(config: RealtimeCoAgentConfig, coAgent: MJAIAgentEntityExtended, targetAgent: MJAIAgentEntityExtended | null): void {
        const keys = FindDeprecatedRealtimeVideoKeys(config);
        const pair = `${NormalizeUUID(coAgent.ID)}|${NormalizeUUID(targetAgent?.ID)}`;
        if (keys.length === 0 || deprecatedVideoKeysLogged.has(pair)) {
            return;
        }
        deprecatedVideoKeysLogged.add(pair);
        const voiced = targetAgent && !UUIDsEqual(targetAgent.ID, coAgent.ID) ? `'${targetAgent.Name}' (co-agent '${coAgent.Name}')` : `'${coAgent.Name}'`;
        const what = keys.length === 1 ? `${keys[0]}, which is deprecated and does nothing` : `${keys.join(' and ')}, which are deprecated and do nothing`;
        LogStatus(
            `[RealtimeCoAgent] The realtime configuration for ${voiced} sets ${what}. Choose the model with ` +
                "realtime.modelPreference, and set an avatar's settings on its persona's Video binding (VendorSettings.Avatar).",
        );
    }

    /**
     * Resolves the APP cascade layer JSON from `Application.AgentSettings`: the `Realtime` overrides
     * (persona/disclosure/model) plus `RelevantAgents` mapped to the union-accumulated allowed-agent
     * set, all translated into the canonical `{"realtime":{…}}` shape via {@link BuildAppRealtimeOverridesJson}.
     *
     * One tiny by-ID read (served from the provider's RunView cache on repeat). Tolerant — any failure,
     * a missing app, or an app with no `AgentSettings` returns `null` (no app layer), never throws.
     *
     * @param applicationId The app the session runs in, or absent/blank for no app layer.
     * @param contextUser The calling user (RunView scope).
     * @param provider The request-scoped metadata provider (reserved; RunView uses the default).
     * @returns The canonical app-layer JSON string, or `null`.
     */
    protected async resolveAppRealtimeOverrides(
        applicationId: string | undefined,
        contextUser: UserInfo,
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        provider: IMetadataProvider,
        appSettingsCache?: Map<string, Promise<IAgentSettings | null>>
    ): Promise<string | null> {
        const settings = await this.loadAppAgentSettingsCached(applicationId, contextUser, appSettingsCache);
        if (!settings) {
            return null;
        }
        const relevantAgents: RealtimeAllowedAgent[] = (settings.RelevantAgents ?? []).map(r => {
            const entry: RealtimeAllowedAgent = { agentId: r.AgentID };
            if (r.Label) {
                entry.label = r.Label;
            }
            if (r.Disclosure === 'silent' || r.Disclosure === 'mention' || r.Disclosure === 'hand-voice') {
                entry.disclosure = r.Disclosure;
            }
            return entry;
        });
        return BuildAppRealtimeOverridesJson(settings.Realtime ?? null, relevantAgents);
    }

    /** Per-prepare memoization around {@link loadAppAgentSettings} so one session mint hits `MJ: Applications` at most once. */
    private loadAppAgentSettingsCached(
        applicationId: string | undefined,
        contextUser: UserInfo,
        cache?: Map<string, Promise<IAgentSettings | null>>
    ): Promise<IAgentSettings | null> {
        const key = applicationId?.trim() ?? '';
        if (!cache || !key) {
            return this.loadAppAgentSettings(applicationId, contextUser);
        }
        const existing = cache.get(key);
        if (existing) {
            return existing;
        }
        const pending = this.loadAppAgentSettings(applicationId, contextUser);
        cache.set(key, pending);
        return pending;
    }

    /**
     * Reads and parses an application's `AgentSettings` (one tiny by-ID read, served from the provider's
     * RunView cache on repeat). The RAW column is parsed with {@link ParseAgentSettings} rather than read
     * through the CodeGen-generated `AgentSettingsObject` accessor, so a field added to the settings
     * interface works the moment the code reading it ships, before CodeGen next refreshes the copy.
     * Tolerant — a blank id, a failed read, a missing app, or an app with no usable settings returns `null`.
     */
    protected async loadAppAgentSettings(applicationId: string | undefined, contextUser: UserInfo): Promise<IAgentSettings | null> {
        const appId = applicationId?.trim();
        if (!appId) {
            return null;
        }
        try {
            const rv = new RunView();
            const result = await rv.RunView<MJApplicationEntity>({
                EntityName: 'MJ: Applications',
                ExtraFilter: `ID='${EscapeSQLString(appId)}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'entity_object',
            }, contextUser);
            if (!result.Success || !result.Results || result.Results.length === 0) {
                return null;
            }
            return ParseAgentSettings(result.Results[0].AgentSettings);
        } catch (error) {
            LogError(`RealtimeClientSessionService.loadAppAgentSettings failed for app '${appId}': ${error instanceof Error ? error.message : String(error)}`);
            return null;
        }
    }

    /**
     * Reads the co-agent's TYPE-level `DefaultConfiguration` from {@link AIEngine}'s cached agent
     * types. **Overridable seam**; tolerant — an absent type or unloaded cache returns `null`.
     */
    protected getAgentTypeDefaultConfiguration(coAgent: MJAIAgentEntityExtended): string | null {
        try {
            if (!coAgent.TypeID) {
                return null;
            }
            const type = (AIEngine.Instance.AgentTypes ?? []).find(t => UUIDsEqual(t.ID, coAgent.TypeID!));
            return type?.DefaultConfiguration ?? null;
        } catch {
            return null;
        }
    }

    /**
     * Creates the server-side co-agent observability runs for a voice session: an `AIAgentRun`
     * (Status `Running`), and — when a co-agent system prompt resolved — a linked `AIPromptRun`
     * (Status `Running`, `AgentRunID` = the co-agent run, `AgentID` = the co-agent) plus a single
     * `MJ: AI Agent Run Steps` row (StepType `Prompt`) so the co-agent run's Timeline is non-empty.
     * Delegated target-agent runs nest under the returned `CoAgentRunID` via `ParentRunID`.
     *
     * Best-effort: returns `null` (and logs) when the co-agent run cannot be saved, so callers can
     * continue without observability rather than failing the whole prepare. A failed prompt-run or
     * run-step save just omits that id.
     *
     * @param coAgent The resolved co-agent (its id stamps `AgentID` on both runs).
     * @param promptID The co-agent system prompt id, or `null` to skip the prompt run + run step.
     * @param modelID The resolved realtime model id (stamps the prompt run's `ModelID`).
     * @param userID Optional owning user id for the agent run.
     * @param agentSessionID The session id grouping this voice session's runs.
     * @param contextUser The calling user.
     * @param provider The request-scoped metadata provider.
     * @returns The `{ CoAgentRunID, PromptRunID, CoAgentRunStepID }` ids, or `null` when the agent run failed.
     */
    protected async createCoAgentObservabilityRun(
        coAgent: MJAIAgentEntityExtended,
        promptID: string | null,
        modelID: string,
        vendorID: string,
        userID: string | undefined,
        agentSessionID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        conversationID?: string,
        privacyAudit?: RealtimePrivacyAuditFields,
    ): Promise<{ CoAgentRunID: string; PromptRunID?: string; CoAgentRunStepID?: string } | null> {
        const coAgentRunID = await this.createCoAgentRun(coAgent, userID, agentSessionID, conversationID, contextUser, provider);
        if (!coAgentRunID) return null;
        const promptRunID = await this.createCoAgentPromptRun(coAgent, promptID, modelID, vendorID, coAgentRunID, contextUser, provider, userID, privacyAudit);
        const runStepID = await this.createCoAgentRunStep(coAgentRunID, promptID, promptRunID, contextUser, provider);
        return { CoAgentRunID: coAgentRunID, PromptRunID: promptRunID ?? undefined, CoAgentRunStepID: runStepID ?? undefined };
    }

    /**
     * Logs once, when a session is prepared, why it has no co-agent prompt run: without one, the session's usage
     * and cost are not recorded. Two causes: the co-agent has no Active `MJ: AI Agent Prompts` row (so no prompt run
     * is created), or a run save failed (its own error was logged just before this line). Silent when both ids exist.
     *
     * @param coAgent The resolved co-agent.
     * @param promptID The co-agent's system prompt id, or `null` when it has none.
     * @param obs The observability ids, or `null` when the co-agent run save failed.
     * @param agentSessionID The session the ids belong to.
     * @param caller The prepare path, for the log prefix.
     */
    private logMissingCoAgentObservability(
        coAgent: MJAIAgentEntityExtended,
        promptID: string | null,
        obs: { CoAgentRunID: string; PromptRunID?: string } | null,
        agentSessionID: string,
        caller: 'PrepareClientSession' | 'WireBridgeRealtimeSession',
    ): void {
        if (obs?.PromptRunID) {
            return;
        }
        const agent = `co-agent '${coAgent.Name}' (${coAgent.ID})`;
        const consequence = `session ${agentSessionID || '(none)'} has no co-agent prompt run, so its usage and cost are not recorded`;
        if (!obs) {
            LogError(`${caller}: the co-agent run for ${agent} could not be saved (see the error above) — ${consequence}.`);
        } else if (!promptID) {
            LogError(
                `${caller}: ${agent} has no Active 'MJ: AI Agent Prompts' row, so no prompt run was created — ${consequence}. ` +
                    'Give the co-agent an active system prompt to record usage.',
            );
        } else {
            LogError(`${caller}: the prompt run for ${agent} (prompt ${promptID}) could not be saved (see the error above) — ${consequence}.`);
        }
    }

    /**
     * Creates the co-agent `AIAgentRun` row (Status `Running`). Returns its id, or `null` (logging
     * `CompleteMessage`) when the save fails.
     */
    private async createCoAgentRun(
        coAgent: MJAIAgentEntityExtended,
        userID: string | undefined,
        agentSessionID: string,
        conversationID: string | undefined,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string | null> {
        const run = await provider.GetEntityObject<MJAIAgentRunEntityExtended>('MJ: AI Agent Runs', contextUser);
        run.NewRecord();
        run.AgentID = coAgent.ID;
        run.Status = 'Running';
        run.StartedAt = new Date();
        // Only stamp AgentSessionID when we actually have one — `AgentSessionID` is a `uniqueidentifier` FK,
        // so assigning '' (a surface that didn't thread a session id) makes the WHOLE run save fail and the
        // co-agent observability silently vanishes. Degrade gracefully: log the run without session grouping
        // rather than not at all. This keeps the core logging identical across surfaces regardless of input.
        const sessionID = agentSessionID?.trim();
        if (sessionID) {
            run.AgentSessionID = sessionID;
        }
        if (conversationID) {
            run.ConversationID = conversationID;
        }
        if (userID) {
            run.UserID = userID;
        }
        if (await run.Save()) {
            this.KeepCoAgentRunAlive(run.ID, provider, contextUser);
            return run.ID;
        }
        LogError(`RealtimeClientSessionService.createCoAgentRun save failed: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        return null;
    }

    /**
     * Keeps a voice session's co-agent run alive as far as the {@link AgentRunWatchdog} is concerned. The
     * run spans the whole call, but no agent loop owns it, so nothing stamped its heartbeat: the watchdog
     * force-failed every call that ran past ~5 minutes ("no liveness heartbeat … owning process presumed
     * dead") while the call carried on. Called when the run is created and again on each persisted
     * session heartbeat (`SessionManager`), so whichever server instance the session is talking to keeps
     * it fresh; the watchdog drops it once it is finalized. Only a database provider can stamp heartbeats —
     * any other provider is a no-op, as for every agent run.
     *
     * @param coAgentRunID The session's co-agent run id (from its `Config`), or nothing.
     * @param provider The request-scoped metadata provider.
     * @param contextUser The user the heartbeat writes run as.
     */
    public KeepCoAgentRunAlive(coAgentRunID: string | null | undefined, provider: IMetadataProvider, contextUser: UserInfo): void {
        if (coAgentRunID && provider instanceof DatabaseProviderBase) {
            AgentRunWatchdog.Instance.Track(coAgentRunID, provider, contextUser);
        }
    }

    /**
     * Creates the co-agent `AIPromptRun` row (Status `Running`) via {@link GetPromptRunLogEntityObject} so
     * INSERT + read-back succeed under sensitive RLS before `createCoAgentRunStep` links `TargetLogID`,
     * while preserving `UserID` attribution via {@link ResolvePromptRunUserID}. Returns `null` on skip/error.
     */
    private async createCoAgentPromptRun(
        coAgent: MJAIAgentEntityExtended,
        promptID: string | null,
        modelID: string,
        vendorID: string,
        _coAgentRunID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        userID?: string,
        privacyAudit?: RealtimePrivacyAuditFields,
    ): Promise<string | null> {
        if (!promptID) {
            return null;
        }
        try {
            const promptRun = await GetPromptRunLogEntityObject(provider, contextUser);
            promptRun.NewRecord();
            promptRun.PromptID = promptID;
            promptRun.ModelID = modelID;
            if (vendorID) promptRun.VendorID = vendorID; // Required on AIPromptRun
            promptRun.AgentID = coAgent.ID;
            promptRun.UserID = ResolvePromptRunUserID({ UserID: userID, ContextUser: contextUser });
            promptRun.RunAt = new Date();
            promptRun.RunType = 'Single';
            promptRun.Status = 'Running';
            ApplyRealtimePrivacyAuditFields(promptRun, privacyAudit);
            if (await promptRun.Save()) {
                return promptRun.ID;
            }
            LogError(`RealtimeClientSessionService.createCoAgentPromptRun save failed: ${promptRun.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            return null;
        } catch (error) {
            LogError(`RealtimeClientSessionService.createCoAgentPromptRun failed: ${error instanceof Error ? error.message : String(error)}`);
            return null;
        }
    }

    /**
     * Creates the single `MJ: AI Agent Run Steps` row for the co-agent observability run — the
     * realtime session has no iterative loop, so its Timeline carries exactly one step
     * representing the session's system prompt (StepNumber 1, StepType `Prompt`, Status `Running`,
     * `TargetID` = the system `AIPrompt`, `TargetLogID` = the linked `AIPromptRun` when one was
     * created). Skipped (returns `null`) when no system prompt resolved. Best-effort: a save
     * failure is logged and returns `null` — it never breaks the session.
     */
    private async createCoAgentRunStep(
        coAgentRunID: string,
        promptID: string | null,
        promptRunID: string | null,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string | null> {
        if (!promptID) {
            return null;
        }
        try {
            const step = await provider.GetEntityObject<MJAIAgentRunStepEntity>('MJ: AI Agent Run Steps', contextUser);
            step.NewRecord();
            step.AgentRunID = coAgentRunID;
            step.StepNumber = 1;
            step.StepType = 'Prompt';
            step.StepName = 'Realtime session system prompt';
            step.TargetID = promptID;
            step.TargetLogID = promptRunID;
            step.Status = 'Running';
            step.StartedAt = new Date();
            if (await step.Save()) {
                return step.ID;
            }
            LogError(`RealtimeClientSessionService.createCoAgentRunStep save failed: ${step.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            return null;
        } catch (error) {
            LogError(`RealtimeClientSessionService.createCoAgentRunStep failed: ${error instanceof Error ? error.message : String(error)}`);
            return null;
        }
    }

    /**
     * Finalizes the server-side co-agent observability records when a voice session ends. Loads
     * each (when its id is supplied) and, **only if it is still `Running`**, sets it to `Completed`
     * (or `Failed` when `success` is false) with a `CompletedAt` + `Success` stamp. Idempotent and
     * tolerant: a missing/already-finalized record is a no-op; a load/save failure is logged,
     * never thrown.
     *
     * @param coAgentRunID The co-agent run id, or `null` to skip.
     * @param promptRunID The co-agent prompt run id, or `null` to skip.
     * @param contextUser The calling user.
     * @param provider The request-scoped metadata provider.
     * @param success Whether the session ended successfully (controls Completed vs Failed).
     * @param coAgentRunStepID The co-agent run's single `MJ: AI Agent Run Steps` row id, or `null` to skip.
     * @param errorMessage Why the session failed (for example the bridge start's error), stamped as `ErrorMessage` on each
     *   record it fails. Ignored when `success` is true. Without it the step gets a generic line and the runs none.
     */
    public async FinalizeCoAgentRun(
        coAgentRunID: string | null,
        promptRunID: string | null,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        success: boolean = true,
        coAgentRunStepID: string | null = null,
        errorMessage?: string,
    ): Promise<void> {
        const failure = success ? undefined : errorMessage?.trim() || undefined;
        try {
            await this.finalizeAgentRun(coAgentRunID, contextUser, provider, success, failure);
            await this.finalizePromptRun(promptRunID, contextUser, provider, success, failure);
            await this.finalizeRunStep(coAgentRunStepID, contextUser, provider, success, failure);
        } finally {
            // Even when a finalize step throws, the run still owes its cost, and the watchdog must stop
            // treating it as alive — or a run stuck at Running would be kept fresh indefinitely.
            await this.rollUpCoAgentRunUsage(coAgentRunID, promptRunID, contextUser, provider);
            if (coAgentRunID) {
                AgentRunWatchdog.Instance.Untrack(coAgentRunID);
            }
        }
    }

    /**
     * Copies the co-agent prompt run's tokens and cost onto the co-agent run. The realtime model's usage
     * accumulates on the prompt run ({@link AccumulatePromptRunUsage}), which prices itself; the run's
     * own `TotalCost` / `Total*TokensUsed` stayed 0, so everything that sums agent runs — the realtime
     * analytics dashboard's per-session cost among them — left out the voice model entirely and showed
     * only the delegated runs. Mirrors how an agent loop derives its run totals from its prompt runs.
     *
     * Applied whatever the run's status: a run the watchdog already failed, or one a shutdown cancelled,
     * still owes its cost. Runs after {@link finalizePromptRun}, which waits for in-flight usage writes,
     * so the copy sees the final counts. Tolerant: logs, never throws.
     */
    private async rollUpCoAgentRunUsage(
        coAgentRunID: string | null,
        promptRunID: string | null,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        if (!coAgentRunID || !promptRunID) {
            return;
        }
        try {
            // Only the creator writes as System; this run is already linked to the caller's agent run, so its filter admits it.
            // prompt-run-writer-ok: a caller-supplied ID keeps the caller's identity, so RLS refuses runs it does not own (IT68 SA5).
            const promptRun = await provider.GetEntityObject<MJAIPromptRunEntityExtended>('MJ: AI Prompt Runs', contextUser);
            const run = await provider.GetEntityObject<MJAIAgentRunEntityExtended>('MJ: AI Agent Runs', contextUser);
            if (!(await promptRun.Load(promptRunID)) || !(await run.Load(coAgentRunID))) {
                return;
            }
            const promptTokens = promptRun.TokensPrompt ?? 0;
            const completionTokens = promptRun.TokensCompletion ?? 0;
            run.TotalPromptTokensUsed = promptTokens;
            run.TotalCompletionTokensUsed = completionTokens;
            run.TotalTokensUsed = promptRun.TokensUsed ?? promptTokens + completionTokens;
            run.TotalCost = promptRun.TotalCost ?? promptRun.Cost ?? 0;
            if (run.Dirty && !(await run.Save())) {
                LogError(`RealtimeClientSessionService.rollUpCoAgentRunUsage save failed: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
        } catch (error) {
            LogError(`RealtimeClientSessionService.rollUpCoAgentRunUsage failed: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /**
     * Finalizes the **co-agent observability run(s)** for an agent session that were left `Running` because
     * the session was reaped WITHOUT a live in-memory handle — a prior-boot orphan or a cross-host teardown,
     * where the `Close()`-wrapped finalizer never ran. This is the by-`AgentSessionID` analogue of
     * {@link FinalizeCoAgentRun}: the same-process path already knows its run ids (no query), but here that
     * state died with the prior process, so we locate the session's TOP-LEVEL co-agent run (delegated target
     * runs nest under it and finalize on their own runner) and finalize it + its prompt run + step via the
     * same idempotent helpers. A clean teardown already marked them `Completed`, so this finds nothing.
     *
     * `MJ: AI Agent Runs` is a high-volume transactional table no engine caches, so a narrow ids-only query
     * is the right tool (not a cache reuse). Tolerant — never throws.
     *
     * @param agentSessionID The agent session whose dangling co-agent runs to finalize.
     * @param success Mark them `Completed` (true) or `Failed` (false).
     * @param contextUser The user the writes run as.
     * @param provider The request-scoped metadata provider.
     * @returns The number of co-agent runs finalized (0 when none were dangling).
     */
    public async FinalizeCoAgentRunsBySession(
        agentSessionID: string,
        success: boolean,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<number> {
        const sessionID = agentSessionID?.trim();
        if (!sessionID) {
            return 0;
        }
        const rv = new RunView();
        const found = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: AI Agent Runs',
            ExtraFilter: `AgentSessionID='${EscapeSQLString(sessionID)}' AND Status='Running' AND ParentRunID IS NULL`,
            Fields: ['ID'],
            ResultType: 'simple',
        }, contextUser);
        if (!found.Success) {
            LogError(`RealtimeClientSessionService.FinalizeCoAgentRunsBySession RunView failed: ${found.ErrorMessage}`);
            return 0;
        }
        let finalized = 0;
        for (const row of found.Results) {
            const child = await this.findCoAgentChildLogIds(row.ID, contextUser);
            await this.FinalizeCoAgentRun(row.ID, child.PromptRunID, contextUser, provider, success, child.StepID);
            finalized++;
        }
        if (finalized > 0) {
            LogStatus(`RealtimeClientSessionService: finalized ${finalized} orphaned co-agent run(s) for session ${sessionID}.`);
        }
        return finalized;
    }

    /**
     * Finds the still-`Running` prompt-run + run-step ids for a co-agent run (orphan finalize path).
     *
     * `AIPromptRun.AgentRunID` was dropped in v5.50 (Break_CodeGen_Cycle_Remove_PromptRun_AgentRunID);
     * filtering prompt runs on it now fails outright and yields no rows. The relationship is derived
     * through the run's Prompt-type steps instead — `AIAgentRunStep.TargetLogID` points at the prompt
     * run — which is the replacement path that migration's design notes prescribe.
     */
    private async findCoAgentChildLogIds(
        coAgentRunID: string,
        contextUser: UserInfo,
    ): Promise<{ PromptRunID: string | null; StepID: string | null }> {
        const rv = new RunView();
        const steps = await rv.RunView<{ ID: string; StepType: string; TargetLogID: string | null }>({
            EntityName: 'MJ: AI Agent Run Steps',
            ExtraFilter: `AgentRunID='${EscapeSQLString(coAgentRunID)}' AND Status='Running'`,
            Fields: ['ID', 'StepType', 'TargetLogID'],
            ResultType: 'simple',
        }, contextUser);
        if (!steps.Success) {
            LogError(`RealtimeClientSessionService.findCoAgentChildLogIds: step lookup failed for co-agent run ${coAgentRunID}: ${steps.ErrorMessage}`);
            return { PromptRunID: null, StepID: null };
        }

        const stepID = steps.Results[0]?.ID ?? null;
        const promptLogIDs = steps.Results.filter(s => s.StepType === 'Prompt' && s.TargetLogID).map(s => s.TargetLogID!);
        if (promptLogIDs.length === 0) {
            return { PromptRunID: null, StepID: stepID };
        }

        // Re-check Status on the prompt runs themselves: a Prompt step can still be Running while its
        // underlying prompt run has already landed, and this path only finalizes what is still open.
        const inList = promptLogIDs.map(id => `'${EscapeSQLString(id)}'`).join(',');
        const promptRuns = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: AI Prompt Runs',
            ExtraFilter: `ID IN (${inList}) AND Status='Running'`,
            Fields: ['ID'],
            ResultType: 'simple',
        }, contextUser);
        if (!promptRuns.Success) {
            LogError(`RealtimeClientSessionService.findCoAgentChildLogIds: prompt-run lookup failed for co-agent run ${coAgentRunID}: ${promptRuns.ErrorMessage}`);
            return { PromptRunID: null, StepID: stepID };
        }
        return { PromptRunID: promptRuns.Results[0]?.ID ?? null, StepID: stepID };
    }

    /**
     * Loads + finalizes the co-agent `AIAgentRun` if still `Running`, with `failure` as its `ErrorMessage` when it fails.
     * Tolerant: logs, never throws.
     */
    private async finalizeAgentRun(
        coAgentRunID: string | null,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        success: boolean,
        failure?: string,
    ): Promise<void> {
        if (!coAgentRunID) {
            return;
        }
        const run = await provider.GetEntityObject<MJAIAgentRunEntityExtended>('MJ: AI Agent Runs', contextUser);
        if (!(await run.Load(coAgentRunID)) || run.Status !== 'Running') {
            return;
        }
        run.Status = success ? 'Completed' : 'Failed';
        run.CompletedAt = new Date();
        run.Success = success;
        if (failure) {
            run.ErrorMessage = failure;
        }
        if (!(await run.Save())) {
            LogError(`RealtimeClientSessionService.finalizeAgentRun save failed: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
    }

    /**
     * Loads + finalizes the co-agent run's single system-prompt `MJ: AI Agent Run Steps` row if
     * still `Running` (Status `Completed`/`Failed`, `CompletedAt`, `Success`; a failed step's `ErrorMessage` is
     * `failure`, or a generic line without one). Tolerant: a missing/already-finalized step is a no-op; a
     * load/save failure is logged, never thrown.
     */
    private async finalizeRunStep(
        coAgentRunStepID: string | null,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        success: boolean,
        failure?: string,
    ): Promise<void> {
        if (!coAgentRunStepID) {
            return;
        }
        try {
            const step = await provider.GetEntityObject<MJAIAgentRunStepEntity>('MJ: AI Agent Run Steps', contextUser);
            if (!(await step.Load(coAgentRunStepID)) || step.Status !== 'Running') {
                return;
            }
            step.Status = success ? 'Completed' : 'Failed';
            step.CompletedAt = new Date();
            step.Success = success;
            if (!success) {
                step.ErrorMessage = failure ?? 'The realtime session ended in an error state.';
            }
            if (!(await step.Save())) {
                LogError(`RealtimeClientSessionService.finalizeRunStep save failed: ${step.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
        } catch (error) {
            LogError(`RealtimeClientSessionService.finalizeRunStep failed: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /**
     * Loads + finalizes the co-agent `AIPromptRun` if still `Running`, with `failure` as its `ErrorMessage` when it fails.
     * Tolerant: logs, never throws.
     */
    private async finalizePromptRun(
        promptRunID: string | null,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        success: boolean,
        failure?: string,
    ): Promise<void> {
        if (!promptRunID) {
            return;
        }
        // Serialize the finalize against any in-flight message/usage writes so it can't race them — and so a
        // late usage flush queued behind it sees the run already Completed.
        await this.serializePromptRunWrite(promptRunID, async () => {
            // Only the creator writes as System; this run is already linked to the caller's agent run, so its filter admits it.
            // prompt-run-writer-ok: a caller-supplied ID keeps the caller's identity, so RLS refuses runs it does not own (IT68 SA5).
            const run = await provider.GetEntityObject<MJAIPromptRunEntityExtended>('MJ: AI Prompt Runs', contextUser);
            if (!(await run.Load(promptRunID)) || run.Status !== 'Running') {
                return false;
            }
            run.Status = success ? 'Completed' : 'Failed';
            run.CompletedAt = new Date();
            run.Success = success;
            if (failure) {
                run.ErrorMessage = failure;
            }
            if (!(await run.Save())) {
                LogError(`RealtimeClientSessionService.finalizePromptRun save failed: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            return true;
        });
        // Drop the per-run lock chain — no further writes are expected after finalize.
        this.promptRunWriteChains.Delete(promptRunID);
    }

    /**
     * Appends (or replaces) one transcript turn onto the co-agent's long-lived `AIPromptRun.Messages`,
     * so the realtime co-agent's conversation is captured on its run exactly like every other MJ agent
     * run — closing the observability gap where the run held only token totals, never the turns. The
     * run viewer can then show what the co-agent heard and said. Mirrors {@link accumulatePromptRunUsage}'s
     * load/append/save pattern; best-effort and tolerant (logs, never throws).
     *
     * `replacePrevious` swaps the last same-role message instead of appending — the streaming-correction
     * case (an interim assistant turn finalized into its full text). The stored shape is the standard
     * chat-message array (`[{ role, content }, …]`) the rest of MJ already reads from `Messages`.
     *
     * NOTE: load-append-save carries the same benign race as usage accumulation; realtime turns are
     * sequential per session so collisions are rare. A dedicated child turn-row entity would remove the
     * race (and the blob rewrite) entirely — a future increment. Tool-call turns (the browser_ and
     * Whiteboard_ channel tools) are a separate increment that requires the client to relay them.
     *
     * @returns `true` when the turn was persisted onto the prompt run.
     */
    public async AppendPromptRunMessage(
        promptRunID: string,
        role: 'user' | 'assistant' | 'system',
        content: string,
        replacePrevious: boolean,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        // Serialized against usage checkpoints on the same run so a concurrent usage save can't clobber
        // the Messages we write here (and vice-versa). See promptRunWriteChains.
        return this.serializePromptRunWrite(promptRunID, async () => {
            try {
                // Only the creator writes as System; this run is already linked to the caller's agent run, so its filter admits it.
                // prompt-run-writer-ok: a caller-supplied ID keeps the caller's identity, so RLS refuses runs it does not own (IT68 SA5).
                const promptRun = await provider.GetEntityObject<MJAIPromptRunEntityExtended>('MJ: AI Prompt Runs', contextUser);
                if (!(await promptRun.Load(promptRunID))) {
                    LogError(`AppendPromptRunMessage: co-agent prompt run ${promptRunID} not found — transcript turn dropped.`);
                    return false;
                }
                const messages = this.parsePromptRunMessages(promptRun.Messages);
                const last = messages[messages.length - 1];
                if (replacePrevious && last && last.role === role) {
                    last.content = content;
                } else {
                    messages.push({ role, content });
                }
                promptRun.Messages = JSON.stringify(messages);
                if (!(await promptRun.Save())) {
                    LogError(`AppendPromptRunMessage: prompt run ${promptRunID} save failed: ${promptRun.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                    return false;
                }
                return true;
            } catch (error) {
                LogError(`AppendPromptRunMessage: append failed for prompt run ${promptRunID}: ${(error as Error).message}`);
                return false;
            }
        });
    }

    /**
     * Accumulates relayed usage DELTAS onto the co-agent `AIPromptRun`'s `TokensPrompt` / `TokensCompletion`
     * (recomputing `TokensUsed`). Serialized against {@link AppendPromptRunMessage} on the same run so the
     * high-frequency usage checkpoint never overwrites freshly-appended transcript turns (and vice-versa).
     * Best-effort: load/save failures log and return `false`, never throw.
     *
     * The per-modality details add into the usage record the run keeps in `ModelSpecificResponseDetails`
     * (`RealtimeUsage.Input` / `.Output`, which pricing reads at finalize); every other key there is kept. The
     * stored output video seconds never exceed the run's elapsed time plus 30 seconds, and the stored output video
     * tokens never exceed 6,192 a second of that: usage is client-reported, and avatar video carries a price, per
     * minute or per token.
     *
     * @param promptRunID The co-agent observability prompt run.
     * @param inputDelta Input-token delta to add (caller clamps to >= 0).
     * @param outputDelta Output-token delta to add (caller clamps to >= 0).
     * @param details Per-modality usage to add (input and output blocks, avatar video seconds included).
     * @returns `true` when the accumulated usage was persisted.
     */
    public async AccumulatePromptRunUsage(
        promptRunID: string,
        inputDelta: number,
        outputDelta: number,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        details?: RealtimeUsageRecord,
    ): Promise<boolean> {
        return this.serializePromptRunWrite(promptRunID, async () => {
            try {
                // Only the creator writes as System; this run is already linked to the caller's agent run, so its filter admits it.
                // prompt-run-writer-ok: a caller-supplied ID keeps the caller's identity, so RLS refuses runs it does not own (IT68 SA5).
                const promptRun = await provider.GetEntityObject<MJAIPromptRunEntityExtended>('MJ: AI Prompt Runs', contextUser);
                if (!(await promptRun.Load(promptRunID))) {
                    LogError(`AccumulatePromptRunUsage: co-agent prompt run ${promptRunID} not found — usage delta dropped.`);
                    return false;
                }
                promptRun.TokensPrompt = (promptRun.TokensPrompt ?? 0) + inputDelta;
                promptRun.TokensCompletion = (promptRun.TokensCompletion ?? 0) + outputDelta;
                promptRun.TokensUsed = (promptRun.TokensPrompt ?? 0) + (promptRun.TokensCompletion ?? 0);
                if (details) {
                    this.mergeUsageDetails(promptRun, details);
                }
                if (!(await promptRun.Save())) {
                    LogError(`AccumulatePromptRunUsage: prompt run ${promptRunID} save failed: ${promptRun.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                    return false;
                }
                return true;
            } catch (error) {
                LogError(`AccumulatePromptRunUsage: usage accumulation failed for prompt run ${promptRunID}: ${(error as Error).message}`);
                return false;
            }
        });
    }

    /**
     * Adds relayed per-modality usage into the run's usage record, with the output video seconds capped at the run's
     * elapsed time plus {@link VIDEO_SECONDS_GRACE}, and the output video tokens at that many seconds of
     * {@link VIDEO_TOKENS_PER_SECOND}. Details that are not a JSON object are left alone (logged).
     */
    private mergeUsageDetails(promptRun: MJAIPromptRunEntityExtended, details: RealtimeUsageRecord): void {
        const runAt = promptRun.RunAt ? new Date(promptRun.RunAt).getTime() : Number.NaN;
        const elapsedSeconds = Math.max(0, (Date.now() - runAt) / 1000);
        const maxVideoSeconds = Number.isFinite(elapsedSeconds) ? elapsedSeconds + VIDEO_SECONDS_GRACE : undefined;
        const merged = MergeRealtimeUsageRecord(promptRun.ModelSpecificResponseDetails, details, {
            MaxOutputVideoSeconds: maxVideoSeconds,
            MaxOutputVideoTokens: maxVideoSeconds === undefined ? undefined : maxVideoSeconds * VIDEO_TOKENS_PER_SECOND,
        });
        if (!merged) {
            LogError(`AccumulatePromptRunUsage: prompt run ${promptRun.ID} has details that are not a JSON object — usage details dropped.`);
            return;
        }
        this.logClampedVideo(promptRun.ID, merged);
        promptRun.ModelSpecificResponseDetails = merged.Details;
    }

    /** One log line for each output video quantity the merge capped. */
    private logClampedVideo(promptRunID: string, merged: RealtimeUsageMergeResult): void {
        if (merged.ClampedVideoSeconds > 0) {
            LogStatus(
                `AccumulatePromptRunUsage: prompt run ${promptRunID} reported ${merged.ClampedVideoSeconds} s more avatar video than ` +
                    `the run's elapsed time plus ${VIDEO_SECONDS_GRACE} s allows; the stored seconds are capped.`,
            );
        }
        if (merged.ClampedVideoTokens > 0) {
            LogStatus(
                `AccumulatePromptRunUsage: prompt run ${promptRunID} reported ${merged.ClampedVideoTokens} more avatar video tokens than ` +
                    `${VIDEO_TOKENS_PER_SECOND} a second of the run's elapsed time plus ${VIDEO_SECONDS_GRACE} s allows; the stored tokens are capped.`,
            );
        }
    }

    /** Parses the prompt run's `Messages` JSON into a mutable chat-message array (tolerant: `[]` on empty/malformed). */
    private parsePromptRunMessages(raw: string | null | undefined): Array<{ role: string; content: string }> {
        if (!raw || !raw.trim()) {
            return [];
        }
        try {
            const parsed = JSON.parse(raw) as RealtimeJsonValue;
            return Array.isArray(parsed) ? (parsed as Array<{ role: string; content: string }>) : [];
        } catch {
            return [];
        }
    }

    /**
     * Executes a single tool call relayed from the browser and returns its serialized result.
     *
     * Builds a {@link RealtimeToolBroker} whose `DelegateToTarget` runs the target agent (threading
     * the abort signal, parent run, and session id) and whose `ExecuteTool` returns a structured
     * "not available" result for non-target tools (action wiring is a later phase). The broker
     * routes the call and always resolves with structured JSON — failures become `tool_response`
     * errors the model can narrate rather than thrown exceptions.
     *
     * @param input The relayed tool call plus delegation linkage.
     * @param contextUser The calling user (threaded into the delegated agent run).
     * @param provider The request-scoped metadata provider (threaded into the delegated agent run).
     * @returns `{ ResultJson, Success, PausedRunID?, Artifacts? }` — the serialized tool result for
     *   the browser to relay back, the paused run id when the delegated target agent paused awaiting
     *   feedback (so the resolver can persist it and resume that run on the next answer), and the
     *   artifacts the delegated run produced (so the resolver can junction-link them into the
     *   session's conversation history — the same info is embedded in `ResultJson` for the client).
     */
    public async ExecuteRelayedTool(
        input: ExecuteRelayedToolInput,
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<{ ResultJson: string; Success: boolean; PausedRunID?: string; Artifacts?: DelegatedRunArtifact[] }> {
        // Register this call in the in-flight registry so CancelInFlightDelegations (the
        // CancelRealtimeSessionTool mutation) can abort it mid-flight. The registry controller's
        // signal is combined with any caller-supplied signal — either source cancels the run.
        const controller = this.registerInFlightDelegation(input.AgentSessionID, input.Call.CallID);
        const combined = this.combineSignals(controller.signal, input.AbortSignal);
        const effectiveInput: ExecuteRelayedToolInput = {
            ...input,
            AbortSignal: combined.Signal
        };
        try {
            const broker = this.buildToolBroker(effectiveInput, contextUser, provider);
            const result = await broker.ExecuteToolCall(effectiveInput.Call);
            return { ResultJson: result.ResultJson, Success: result.Success, PausedRunID: result.PausedRunID, Artifacts: result.Artifacts };
        } finally {
            combined.Dispose();
            this.unregisterInFlightDelegation(input.AgentSessionID, input.Call.CallID, controller);
        }
    }

    /**
     * Aborts in-flight relayed delegations for a session — the server half of the client-direct
     * CANCEL channel (see the registry note on {@link inFlightDelegations}).
     *
     * @param agentSessionID The session whose in-flight delegations to abort.
     * @param callID When supplied, only the delegation for this specific call is aborted; when
     *   omitted, EVERY in-flight delegation for the session is aborted.
     * @returns The number of in-flight delegations aborted. **Tolerant by design**: an unknown
     *   session, an unknown call id, or a session with nothing in flight returns `0` — never throws
     *   (the call the user wanted dead may simply have finished already, which is a fine outcome).
     */
    public CancelInFlightDelegations(agentSessionID: string, callID?: string): number {
        const sessionKey = this.registryKey(agentSessionID);
        const sessionMap = this.inFlightDelegations.get(sessionKey);
        if (!sessionMap || sessionMap.size === 0) {
            return 0;
        }
        let aborted = 0;
        if (callID != null && callID.trim().length > 0) {
            const callKey = this.registryKey(callID);
            const controller = sessionMap.get(callKey);
            if (controller) {
                controller.abort();
                sessionMap.delete(callKey);
                aborted = 1;
            }
        } else {
            for (const controller of sessionMap.values()) {
                controller.abort();
                aborted++;
            }
            sessionMap.clear();
        }
        if (sessionMap.size === 0) {
            this.inFlightDelegations.delete(sessionKey);
        }
        if (aborted > 0) {
            LogStatus(`RealtimeClientSessionService: aborted ${aborted} in-flight delegation(s) for session ${agentSessionID}.`);
        }
        return aborted;
    }

    /** Normalized (trim + lowercase) registry key so UUID casing differences can't split entries. */
    private registryKey(id: string): string {
        return id.trim().toLowerCase();
    }

    /** Creates + registers the abort controller for one in-flight relayed call. */
    private registerInFlightDelegation(agentSessionID: string, callID: string): AbortController {
        const sessionKey = this.registryKey(agentSessionID);
        let sessionMap = this.inFlightDelegations.get(sessionKey);
        if (!sessionMap) {
            sessionMap = new Map<string, AbortController>();
            this.inFlightDelegations.set(sessionKey, sessionMap);
        }
        const controller = new AbortController();
        sessionMap.set(this.registryKey(callID), controller);
        return controller;
    }

    /**
     * Removes one call's registry entry on completion — but only when the stored controller is
     * STILL the one this execution registered (a cancel may already have removed it, and a
     * same-callID retry may have replaced it).
     */
    private unregisterInFlightDelegation(agentSessionID: string, callID: string, controller: AbortController): void {
        const sessionKey = this.registryKey(agentSessionID);
        const sessionMap = this.inFlightDelegations.get(sessionKey);
        if (!sessionMap) {
            return;
        }
        const callKey = this.registryKey(callID);
        if (sessionMap.get(callKey) === controller) {
            sessionMap.delete(callKey);
        }
        if (sessionMap.size === 0) {
            this.inFlightDelegations.delete(sessionKey);
        }
    }

    /**
     * Ensures {@link AIEngine} metadata is loaded before resolution. **Overridable seam** so tests
     * can skip the DB-backed config load.
     *
     * @param contextUser The calling user.
     * @param provider The request-scoped metadata provider.
     */
    protected async configureEngine(contextUser: UserInfo, provider: IMetadataProvider): Promise<void> {
        await AIEngine.Instance.Config(false, contextUser, provider);
        await ActionEngineServer.Instance.Config(false, contextUser);
    }

    /**
     * Resolves the co-agent from either the supplied entity or its id (from cached metadata).
     *
     * @param input The prepare-session input.
     * @returns The co-agent entity, or `null` when neither form resolves.
     */
    protected resolveCoAgent(input: PrepareClientSessionInput): MJAIAgentEntityExtended | null {
        if (input.CoAgent) {
            return input.CoAgent;
        }
        if (input.CoAgentID) {
            return (AIEngine.Instance.Agents ?? []).find(a => UUIDsEqual(a.ID, input.CoAgentID!)) ?? null;
        }
        return null;
    }

    /**
     * Resolves the realtime model for a session, honoring an explicit user choice when present.
     *
     * - With {@link PrepareClientSessionInput.PreferredModelID}: resolve THAT model strictly via
     *   {@link resolvePreferredRealtimeModel} — failures return a specific reason and never fall
     *   back to another model (the user explicitly chose). (The transport layer has already
     *   authorization-gated a deviating explicit choice.)
     * - Else, with an effective-config `realtime.modelPreference` (name or id): resolve it via
     *   {@link resolveConfiguredModelPreference}. METADATA preferences degrade gracefully — an
     *   unsatisfiable preference logs and FALLS THROUGH to the default (mirroring the co-agent
     *   resolution chain's tolerant metadata steps), it never breaks calls.
     * - Without either: the default walk ({@link resolveDefaultRealtimeModel}): for a co-agent with video on, in a session
     *   that could show an avatar (a browser session, or a server-side one with {@link PrepareClientSessionInput.AvatarDelivery}
     *   `'room'`), the first candidate that shows one ({@link ResolveAvatarRealtimeModel}); else the existing default via
     *   {@link resolveRealtimeModel} (highest-PowerRank active Realtime model), with the generic
     *   {@link noModelMessage} on failure. The two explicit choices above win over the video preference.
     *
     * On every path the chosen model's vendor follows whether the session will show an avatar (the video setting is on
     * and the session could show one): among the model's keyed vendors, one that renders avatars (Vertex AI for Gemini
     * 3.8 Live) only when it will, else one that renders none; see {@link resolveVendorAndInstantiate}.
     *
     * @param input The prepare-session input (carries the optional preferred model id).
     * @param coAgent The resolved co-agent (threaded to the default-resolution seam).
     * @param effectiveConfig The resolved effective configuration (carries `modelPreference` and the video setting).
     * @param contextUser The calling user, as whom the platform's MJ Credentials are read.
     * @returns The resolution outcome (resolution or failure reason).
     */
    protected async resolveModelForSession(
        input: PrepareClientSessionInput,
        coAgent: MJAIAgentEntityExtended,
        effectiveConfig?: RealtimeCoAgentConfig,
        contextUser?: UserInfo,
    ): Promise<RealtimeModelResolutionOutcome> {
        // One resolver for every branch below, built here rather than per branch so the requested-model,
        // configured-preference and default paths cannot disagree about which credentials the session
        // may use. It answers with the session's RUN keys only: resolveVendorAndInstantiate layers the
        // platform's MJ Credentials over it and this service's getAPIKeyForDriver seam under it, giving
        // platform credential → run key → seam → (the seam's default) env. A resolver that fell back to
        // the environment itself would answer before the seam, so a subclass that overrides the seam
        // would lose to AI_VENDOR_API_KEY__<driver>.
        const resolveRunKey = this.buildRunKeyResolver(input.APIKeys);
        const scope = input.CredentialScope ?? 'Any';
        // MJ Credential resolution is async and vendor selection is not, so every candidate vendor's
        // credential is resolved here, once, before any branch selects.
        const platform = await this.resolvePlatformCredentials(input.CredentialScope, coAgent, input.PreferredModelID, contextUser);
        const preferAvatar =
            input.OutputMode !== 'listen-only' &&
            effectiveConfig?.realtime?.video?.enabled === true &&
            RealtimeSessionCanShowAvatar(input);
        const preferTextOnly = input.OutputMode === 'listen-only';
        if (input.PreferredModelID) {
            return this.resolvePreferredRealtimeModel(input.PreferredModelID, resolveRunKey, scope, preferAvatar, platform);
        }
        const fromConfig = this.resolveConfiguredModelPreference(effectiveConfig, resolveRunKey, scope, preferAvatar, platform);
        if (fromConfig) {
            return { Resolution: fromConfig };
        }
        const resolution = await this.resolveDefaultRealtimeModel(coAgent, preferAvatar, resolveRunKey, scope, platform, preferTextOnly);
        return resolution ? { Resolution: resolution } : { ErrorMessage: this.noModelMessage(scope) };
    }

    /**
     * The platform MJ Credentials of every vendor this session might select: the Active Realtime
     * models' vendors, plus an explicitly requested model's. **Overridable seam** (tests substitute
     * credentials without a credential store). `'RuntimeOnly'` resolves none.
     *
     * @param credentialScope The session's credential scope.
     * @param coAgent The co-agent (its candidate models are the default walk's).
     * @param preferredModelID An explicitly requested model, which may sit outside the default walk.
     * @param contextUser The user the credentials are read as.
     * @returns The resolved credentials.
     */
    protected async resolvePlatformCredentials(
        credentialScope: AICredentialScope | undefined,
        coAgent: MJAIAgentEntityExtended,
        preferredModelID?: string,
        contextUser?: UserInfo,
    ): Promise<RealtimePlatformCredentials> {
        if (!CredentialScopeAllows(credentialScope, 'PlatformCredential')) {
            return RealtimePlatformCredentials.None;
        }
        const modelIDs = this.selectRealtimeModelCandidates(coAgent).map(m => m.ID);
        if (preferredModelID && !modelIDs.some(id => UUIDsEqual(id, preferredModelID))) {
            modelIDs.unshift(preferredModelID);
        }
        return ResolveRealtimePlatformCredentials(modelIDs, contextUser, credentialScope);
    }

    /**
     * The default walk. With `preferAvatar` (the co-agent's video setting is on and the session could show an avatar),
     * it takes the first candidate that shows one ({@link ResolveAvatarRealtimeModel}). When none does, or without it, it
     * takes {@link resolveRealtimeModel}'s choice; when one was preferred, one log line says the call stays audio only.
     */
    private async resolveDefaultRealtimeModel(
        coAgent: MJAIAgentEntityExtended,
        preferAvatar: boolean,
        resolve: AIAPIKeyResolver,
        credentialScope: AICredentialScope,
        platform: RealtimePlatformCredentials,
        preferTextOnly = false,
    ): Promise<RealtimeModelResolution | null> {
        const withAvatar = preferAvatar ? this.ResolveAvatarRealtimeModel(coAgent, resolve, credentialScope, platform) : null;
        if (withAvatar) {
            return withAvatar;
        }
        const resolution = await this.resolveRealtimeModel(coAgent, resolve, credentialScope, preferAvatar, platform, preferTextOnly);
        if (preferAvatar && resolution) {
            LogStatus(
                '[RealtimeCoAgent] Video is on, but no realtime model with a usable key shows an avatar (its Video/Output row ' +
                    `and its endpoint): using '${resolution.ModelName ?? resolution.APIName}' on ${resolution.DriverClass ?? 'its driver'}, audio only.`,
            );
        }
        return resolution;
    }

    /**
     * For a co-agent with video on: the first candidate that shows an avatar and supports client-direct sessions, in the
     * default walk's order (highest PowerRank first; a model's Active vendor rows by Priority, each with a usable key).
     * A candidate shows an avatar when its model's Video/Output row allows video or it has none, and its driver renders
     * avatars for the vendor's API name on its endpoint ({@link RealtimeModelShowsAvatar}). Every keyed vendor of a model
     * is tried, not only the first. **Overridable seam.**
     *
     * @param coAgent The co-agent (reserved for future per-agent model preference).
     * @param resolve The session's run-scoped key resolver (run keys only; see {@link resolveVendorAndInstantiate}).
     * @param credentialScope The session's credential scope; see {@link resolveVendorAndInstantiate}.
     * @param platform The platform MJ Credentials resolved for the session; see {@link resolveVendorAndInstantiate}.
     * @returns The resolution, or `null` when no candidate shows an avatar.
     */
    protected ResolveAvatarRealtimeModel(
        coAgent: MJAIAgentEntityExtended,
        resolve?: AIAPIKeyResolver,
        credentialScope: AICredentialScope = 'Any',
        platform: RealtimePlatformCredentials = RealtimePlatformCredentials.None,
    ): RealtimeModelResolution | null {
        for (const model of this.selectRealtimeModelCandidates(coAgent)) {
            if (ReadRealtimeVideoOutputRow(model.ID, AIEngine.Instance) === 'unsupported') {
                continue;
            }
            const resolveKey = this.buildKeyChain(resolve, credentialScope, platform, model.ID);
            for (const vendor of ListRealtimeVendorsForModel(model.ID)) {
                const resolution = this.instantiateRealtimeVendor(model, vendor, resolveKey, credentialScope, platform, coAgent.ID);
                if (resolution?.Model.SupportsClientDirect && RealtimeModelShowsAvatar(resolution, AIEngine.Instance)) {
                    return resolution;
                }
            }
        }
        return null;
    }

    /**
     * The session's run-scoped keys as a resolver: the key for a driver class when the run carries
     * one, else `undefined` — no platform fallback. The fallback belongs to
     * {@link getAPIKeyForDriver}, which {@link resolveVendorAndInstantiate} consults for any class
     * this does not key.
     *
     * @param apiKeys The session's run keys ({@link PrepareClientSessionInput.APIKeys}), if any.
     * @returns A resolver over those keys only.
     */
    private buildRunKeyResolver(apiKeys: AIAPIKey[] | undefined): AIAPIKeyResolver {
        return (driverClass) => apiKeys?.find(k => k.driverClass === driverClass)?.apiKey || undefined;
    }

    /**
     * Resolves the effective config's `realtime.modelPreference` (an `MJ: AI Models` Name OR ID)
     * into a usable realtime model. TOLERANT by design — this is a METADATA preference, so any
     * failure (unknown model, inactive, wrong type, no vendor/key) logs a warning and returns
     * `null`, falling through to the default highest-PowerRank resolution. Contrast with the
     * explicit runtime choice ({@link resolvePreferredRealtimeModel}), which fails loud.
     *
     * @param effectiveConfig The resolved effective configuration.
     * @param resolve The session's run-scoped key resolver (run keys only; see {@link resolveVendorAndInstantiate}).
     * @param credentialScope The session's credential scope; see {@link resolveVendorAndInstantiate}.
     * @param showsAvatar Whether the session will show an avatar; see {@link resolveVendorAndInstantiate}.
     * @param platform The platform MJ Credentials resolved for the session; see {@link resolveVendorAndInstantiate}.
     * @returns The resolution, or `null` when no preference is configured or it can't be satisfied.
     */
    protected resolveConfiguredModelPreference(
        effectiveConfig?: RealtimeCoAgentConfig,
        resolve?: AIAPIKeyResolver,
        credentialScope: AICredentialScope = 'Any',
        showsAvatar = false,
        platform: RealtimePlatformCredentials = RealtimePlatformCredentials.None,
    ): RealtimeModelResolution | null {
        const preference = effectiveConfig?.realtime?.modelPreference;
        if (!preference) {
            return null;
        }
        const model = this.findModelByIDOrName(preference);
        if (!model) {
            LogError(
                `RealtimeClientSessionService: configured realtime model preference '${preference}' matches no model in ` +
                'AI model metadata — falling through to default realtime model resolution.'
            );
            return null;
        }
        if (!model.IsActive || !this.isRealtimeModel(model)) {
            LogError(
                `RealtimeClientSessionService: configured realtime model preference '${preference}' resolved to ` +
                `'${model.Name}' but it is not an Active Realtime model — falling through to default resolution.`
            );
            return null;
        }
        const resolution = this.resolveVendorAndInstantiate(model, resolve, credentialScope, showsAvatar, platform);
        if (!resolution) {
            LogError(
                `RealtimeClientSessionService: configured realtime model preference '${model.Name}' has no usable ` +
                'vendor DriverClass/API key — falling through to default resolution.'
            );
        }
        return resolution;
    }

    /**
     * Looks up a model by ID (UUID-insensitive) or, failing that, by case/whitespace-insensitive
     * Name in {@link AIEngine}'s cached models. **Overridable seam**; tolerant of an unloaded cache.
     *
     * @param preference The `MJ: AI Models` ID or Name.
     * @returns The model entity, or `null`.
     */
    protected findModelByIDOrName(preference: string): MJAIModelEntityExtended | null {
        try {
            const models = AIEngine.Instance.Models ?? [];
            const wanted = preference.trim().toLowerCase();
            return (
                models.find(m => UUIDsEqual(m.ID, preference)) ??
                models.find(m => m.Name?.trim().toLowerCase() === wanted) ??
                null
            );
        } catch {
            return null;
        }
    }

    /**
     * Strictly resolves an EXPLICITLY requested realtime model. Each precondition failure returns
     * a clear, user-facing reason naming the model — there is NO fallback to another model, because
     * the caller's user explicitly chose this one.
     *
     * @param preferredModelID The `MJ: AI Models.ID` the user chose.
     * @param resolve The session's run-scoped key resolver (run keys only; see {@link resolveVendorAndInstantiate}).
     * @param credentialScope The session's credential scope; see {@link resolveVendorAndInstantiate}.
     * @param showsAvatar Whether the session will show an avatar; see {@link resolveVendorAndInstantiate}.
     * @param platform The platform MJ Credentials resolved for the session; see {@link resolveVendorAndInstantiate}.
     * @returns The resolution outcome (resolution or a specific failure reason).
     */
    protected resolvePreferredRealtimeModel(
        preferredModelID: string,
        resolve?: AIAPIKeyResolver,
        credentialScope: AICredentialScope = 'Any',
        showsAvatar = false,
        platform: RealtimePlatformCredentials = RealtimePlatformCredentials.None,
    ): RealtimeModelResolutionOutcome {
        const model = this.findModelByID(preferredModelID);
        if (!model) {
            return { ErrorMessage: `The requested realtime model (id '${preferredModelID}') was not found in AI model metadata.` };
        }
        if (!model.IsActive) {
            return { ErrorMessage: `The requested model '${model.Name}' is not active and cannot be used for a voice session.` };
        }
        if (!this.isRealtimeModel(model)) {
            return { ErrorMessage: `The requested model '${model.Name}' is not a Realtime model (its type is '${model.AIModelType}').` };
        }
        const resolution = this.resolveVendorAndInstantiate(model, resolve, credentialScope, showsAvatar, platform);
        if (!resolution) {
            return {
                ErrorMessage:
                    `The requested model '${model.Name}' has no active vendor with a usable DriverClass/API key, so the ` +
                    `voice session could not be started with it. ${RealtimeKeyFixHint(credentialScope)}`
            };
        }
        return { Resolution: resolution };
    }

    /**
     * Looks up a model by id in {@link AIEngine}'s cached models. **Overridable seam** for tests.
     *
     * @param modelID The `MJ: AI Models.ID` to find.
     * @returns The model entity, or `null` when not present.
     */
    protected findModelByID(modelID: string): MJAIModelEntityExtended | null {
        return (AIEngine.Instance.Models ?? []).find(m => UUIDsEqual(m.ID, modelID)) ?? null;
    }

    /** True when the model's denormalized `AIModelType` name is `Realtime` (case/whitespace-insensitive). */
    private isRealtimeModel(model: MJAIModelEntityExtended): boolean {
        return typeof model.AIModelType === 'string' && model.AIModelType.trim().toLowerCase() === 'realtime';
    }

    /**
     * Resolves the Realtime model + vendor driver + API key, mirroring `BaseAgent`'s server-bridged
     * resolution: highest-power active model of AIModelType `Realtime`; highest-priority active
     * vendor whose `DriverClass` has a resolvable API key; instantiated via the `ClassFactory`.
     *
     * **Overridable seam.** Test subclasses override this to return a mock model so the service can
     * be exercised without provider SDKs or DB metadata. Returns `null` (never throws) when any
     * step can't be satisfied.
     *
     * @param coAgent The co-agent being voiced (reserved for future per-agent model preference).
     * @param resolve The session's run-scoped key resolver (run keys only; see {@link resolveVendorAndInstantiate}).
     * @param credentialScope The session's credential scope; see {@link resolveVendorAndInstantiate}.
     * @param showsAvatar Whether the session will show an avatar; see {@link resolveVendorAndInstantiate}.
     * @param platform The platform MJ Credentials resolved for the session; see {@link resolveVendorAndInstantiate}.
     * @returns The resolved model + identifiers, or `null`.
     */
    protected async resolveRealtimeModel(
        coAgent: MJAIAgentEntityExtended,
        resolve?: AIAPIKeyResolver,
        credentialScope: AICredentialScope = 'Any',
        showsAvatar = false,
        platform: RealtimePlatformCredentials = RealtimePlatformCredentials.None,
        preferTextOnly = false,
    ): Promise<RealtimeModelResolution | null> {
        // Walk candidates in descending PowerRank, returning the FIRST that fully resolves to a usable
        // client-direct driver (active vendor + API key + ClassFactory driver + SupportsClientDirect).
        // When `preferTextOnly` is true (`OutputMode === 'listen-only'`), stably rank models whose keyed
        // vendor declares `SupportsTrueTextOnlyOutput: true` ahead of audio-forced models.
        const rawCandidates = this.selectRealtimeModelCandidates(coAgent);
        const candidates = preferTextOnly
            ? RankRealtimeModelsForOutputMode(rawCandidates, 'listen-only', (driverClass) => {
                  const chain = this.buildKeyChain(resolve, credentialScope, platform);
                  return chain(driverClass);
              })
            : rawCandidates;
        for (const model of candidates) {
            const resolution = this.resolveVendorAndInstantiate(model, resolve, credentialScope, showsAvatar, platform);
            if (resolution && resolution.Model.SupportsClientDirect) {
                return resolution;
            }
        }
        return null;
    }

    /**
     * Shared tail of model resolution: picks the vendor (with a usable API key) for an
     * already-chosen model entity and instantiates its realtime driver.
     *
     * Key precedence, per driver class: the platform's MJ Credential for the model's vendor
     * (`platform`), then `resolve` (the session's run keys), then this service's
     * {@link getAPIKeyForDriver} seam, whose default is the environment key — the order a prompt
     * resolves its key in. Vendor selection and the mint use that one chain, so a session is never
     * routed to a vendor it cannot then be minted on, nor minted on a different key than selection saw.
     *
     * @param model The chosen model entity.
     * @param resolve The session's run-scoped key resolver. Expected to answer with run keys only:
     *   one that falls back to the environment itself answers before {@link getAPIKeyForDriver} and
     *   so bypasses an override of it.
     * @param credentialScope A scope that rules out the `'Environment'` source (`'RuntimeOnly'`) drops the
     *   {@link getAPIKeyForDriver} seam: the run's keys are the whole chain, so a vendor they do not key
     *   is never selected on the platform's key.
     * @param showsAvatar Whether the session will show an avatar. The highest-Priority keyed vendor stands when it
     *   renders avatars ({@link RealtimeModelShowsAvatar}) exactly when the session will show one; otherwise the first
     *   other keyed vendor that does is taken, when there is one. So a vendor that renders avatars (Vertex AI for Gemini
     *   3.8 Live, with its own billing and limits) takes a session only when it will show an avatar, or when it is the
     *   only keyed vendor; and a session that will show one goes to such a vendor whatever the Priority order.
     * @param platform The platform MJ Credentials resolved for the session before selection
     *   ({@link resolvePlatformCredentials}); `None` leaves the run keys and the seam.
     * @returns The full resolution, or `null` when no vendor/key/driver can be satisfied.
     */
    protected resolveVendorAndInstantiate(
        model: MJAIModelEntityExtended,
        resolve?: AIAPIKeyResolver,
        credentialScope: AICredentialScope = 'Any',
        showsAvatar = false,
        platform: RealtimePlatformCredentials = RealtimePlatformCredentials.None,
    ): RealtimeModelResolution | null {
        const resolveKey = this.buildKeyChain(resolve, credentialScope, platform, model.ID);
        const vendor = this.selectRealtimeVendor(model.ID, resolveKey, credentialScope);
        const first = vendor ? this.instantiateRealtimeVendor(model, vendor, resolveKey, credentialScope, platform) : null;
        if (!vendor || !first) {
            return first;
        }
        return ChooseRealtimeVendorForAvatar(vendor, first, ListRealtimeVendorsForModel(model.ID), showsAvatar, {
            Instantiate: (other) => this.instantiateRealtimeVendor(model, other, resolveKey, credentialScope, platform),
            RendersAvatar: (resolution) => RealtimeModelShowsAvatar(resolution, AIEngine.Instance),
            // A stand-in does client-direct sessions when the first one does.
            Accepts: (resolution) => resolution.Model.SupportsClientDirect || !first.Model.SupportsClientDirect,
        });
    }

    /**
     * The session's complete key chain for one model's vendor selection and mint (see
     * {@link resolveVendorAndInstantiate}): the platform's MJ Credential for the model's vendor, then the run's keys, then
     * this service's own seam (which subclasses and tests override). A scope that rules out the platform's credentials
     * has no first step, and one that rules out the environment has no last: the seam's default is the platform key.
     */
    private buildKeyChain(
        resolve: AIAPIKeyResolver | undefined,
        credentialScope: AICredentialScope,
        platform: RealtimePlatformCredentials = RealtimePlatformCredentials.None,
        modelID?: string,
    ): AIAPIKeyResolver {
        const runThenSeam: AIAPIKeyResolver = CredentialScopeAllows(credentialScope, 'Environment')
            ? (driverClass) => resolve?.(driverClass) ?? this.getAPIKeyForDriver(driverClass)
            : (driverClass) => resolve?.(driverClass);
        return modelID && CredentialScopeAllows(credentialScope, 'PlatformCredential')
            ? platform.ResolverFor(modelID, runThenSeam)
            : runThenSeam;
    }

    /** Instantiates a vendor's realtime driver with its key from the chain; `null` when the key or the driver is missing. */
    private instantiateRealtimeVendor(model: MJAIModelEntityExtended, vendor: RealtimeVendorSelection, resolveKey: AIAPIKeyResolver, credentialScope: AICredentialScope = 'Any', platform: RealtimePlatformCredentials = RealtimePlatformCredentials.None, agentId?: string): RealtimeModelResolution | null {
        const apiKey = resolveKey(vendor.DriverClass);
        if (!apiKey) {
            return null;
        }

        const platformCred = platform.CredentialForModelVendor(vendor.ModelVendorID);
        const instance = CreatePrivacyAuthorizedRealtimeDriverSync({ ModelID: model.ID, VendorID: vendor.VendorID, ModelVendorID: vendor.ModelVendorID, DriverClass: vendor.DriverClass, AgentId: agentId, CredentialScope: credentialScope, PlatformCredential: platformCred ? { CredentialID: platformCred.CredentialID, Source: platformCred.Source } : undefined }, () => this.createModelInstance(vendor.DriverClass, apiKey));
        if (!instance) {
            return null;
        }

        return {
            Model: instance,
            ModelID: model.ID,
            VendorID: vendor.VendorID,
            ModelVendorID: vendor.ModelVendorID,
            APIName: vendor.APIName,
            ModelName: model.Name,
            DriverClass: vendor.DriverClass
        };
    }

    /**
     * Resolves the API key for a vendor driver class. **Overridable seam** (wraps the module-level
     * {@link GetAIAPIKey}) so tests can simulate present/absent keys without environment setup.
     * Consulted for every driver class the session's run keys do not cover, so an override (a vault,
     * a different key, or `undefined` to disable a vendor) applies whether or not the environment
     * also holds a key.
     *
     * @param driverClass The vendor's `DriverClass`.
     * @returns The API key, or a falsy value when none is configured.
     */
    protected getAPIKeyForDriver(driverClass: string): string | undefined {
        return GetAIAPIKey(driverClass) || undefined;
    }

    /**
     * Instantiates the realtime driver for a vendor driver class via the ClassFactory.
     * **Overridable seam** so tests can return a mock driver.
     *
     * @param driverClass The vendor's `DriverClass` (the ClassFactory key).
     * @param apiKey The resolved API key (constructor argument).
     * @returns The driver instance, or `null` when the factory cannot create one.
     */
    protected createModelInstance(driverClass: string, apiKey: string): BaseRealtimeModel | null {
        return MJGlobal.Instance.ClassFactory.CreateInstance<BaseRealtimeModel>(BaseRealtimeModel, driverClass, apiKey) ?? null;
    }

    /**
     * The active models of AIModelType `Realtime`, sorted highest-PowerRank first — the candidate
     * list {@link resolveRealtimeModel} walks until one yields a usable client-direct driver, and
     * {@link ResolveAvatarRealtimeModel} walks first for a co-agent with video on. Equal PowerRanks
     * keep the engine's cached order (a stable sort).
     * Returns ALL candidates (not just the top pick) so a keyless or non-client-direct top model
     * falls through to the next usable one instead of dead-ending the whole resolution.
     *
     * @param coAgent The co-agent (reserved for future per-agent model preference).
     * @returns The candidate models in resolution order (empty array when none are active).
     */
    private selectRealtimeModelCandidates(coAgent: MJAIAgentEntityExtended): MJAIModelEntityExtended[] {
        return AIEngine.Instance.Models
            .filter(m => m.IsActive && this.isRealtimeModel(m))
            .sort((a, b) => (b.PowerRank ?? 0) - (a.PowerRank ?? 0));
    }

    /**
     * Selects the highest-priority active vendor for a model whose `DriverClass` has a resolvable
     * API key. Delegates to {@link SelectRealtimeVendorForModel} (the one copy of the rule), threading
     * THIS service's {@link getAPIKeyForDriver} so subclasses and tests keep their key-resolution seam.
     *
     * @param modelID The chosen model's id.
     * @param resolve The complete key chain to select against; defaults to {@link getAPIKeyForDriver}.
     * @param credentialScope The session's credential scope (words the log line when no vendor qualifies).
     * @returns The vendor driver/api identifiers, or `null` when none has a usable key.
     */
    protected selectRealtimeVendor(modelID: string, resolve?: AIAPIKeyResolver, credentialScope?: AICredentialScope): RealtimeVendorSelection | null {
        return SelectRealtimeVendorForModel(modelID, resolve ?? ((driverClass) => this.getAPIKeyForDriver(driverClass)), credentialScope);
    }

    /**
     * Resolves the DB-driven progress-narration instruction template: the Active `MJ: AI Prompts`
     * row named {@link RealtimeClientSessionService.NarrationPromptName}, read from
     * {@link AIEngine}'s cached prompts. When the current name is absent, falls back to the
     * DEPRECATED {@link RealtimeClientSessionService.LegacyNarrationPromptName} (pre-rename seed)
     * with a deprecation log. **Tolerant**: returns `null` (never throws) when neither prompt is
     * present, the text is empty, or the engine cache is unavailable — clients fall back to their
     * built-in narration instruction text.
     *
     * @returns The template text (containing a `{{ progressMessage }}` placeholder), or `null`.
     */
    protected resolveNarrationInstructionsTemplate(): string | null {
        return ResolveNarrationInstructionsTemplate();
    }

    /**
     * Resolves the DB-driven desktop-control context note (`Realtime Co-Agent - Desktop Control
     * Note`) from cached metadata. Overridable test seam mirroring {@link resolveNarrationInstructionsTemplate}.
     */
    protected resolveDesktopControlNoteTemplate(): string | null {
        return ResolveDesktopControlNoteTemplate();
    }

    /**
     * Builds the {@link RealtimeSessionParams} for the client-direct session: the companion system
     * prompt plus the registered realtime tool set.
     *
     * @param input The prepare-session input.
     * @param coAgent The resolved co-agent.
     * @param modelApiName The vendor API name of the resolved realtime model.
     * @param contextUser The calling user.
     * @param provider The request-scoped metadata provider.
     * @param effectiveConfig The resolved effective configuration (voice persona + provider settings).
     * @param driverClass The resolved vendor's DriverClass — matches per-provider voice settings.
     * @param modelID The resolved `MJ: AI Models` id — keys the model-catalog `ModelConfiguration` cascade.
     * @param modelVendorID The resolved `MJ: AI Model Vendors` ROW id — the cascade's most-specific layer.
     * @param resolvedAvatar The session's avatar resolution, when the caller already made it; resolved here otherwise.
     * @returns The assembled session params.
     */
    protected async buildSessionParams(
        input: PrepareClientSessionInput,
        coAgent: MJAIAgentEntityExtended,
        modelApiName: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        effectiveConfig?: RealtimeCoAgentConfig,
        driverClass?: string,
        modelID?: string,
        modelVendorID?: string,
        resolvedAvatar?: RealtimeAvatarResolution,
        preloadedMemoryContext?: string,
        clientPolicy?: RealtimeSessionClientPolicy
    ): Promise<RealtimeSessionParams> {
        const directTools = this.projectDirectActions(input, effectiveConfig, driverClass);
        const hasDirectTools = directTools.length > 0 || (input.ExtraTools != null && input.ExtraTools.length > 0);
        const memoryContext = preloadedMemoryContext ?? await this.assembleMemoryContext(input, coAgent, contextUser, provider);
        const systemPrompt = await this.buildCompanionSystemPrompt(
            input, coAgent, contextUser, provider, effectiveConfig, hasDirectTools, memoryContext, clientPolicy,
        );
        const combinedExtra = directTools.length > 0
            ? [...(input.ExtraTools ?? []), ...directTools]
            : input.ExtraTools;
        const tools = this.appendHostTools(this.buildStableToolSet(combinedExtra), input.HostTools);
        // Hoisted (rather than built inline at the return) so the mint log below can report the voice
        // that ACTUALLY reached the driver — see the `voice=` field. Same bag, built once. A phone call, or
        // an app without agent video, carries no avatar request whoever resolved it (WithoutUnseenAvatar is
        // idempotent).
        const avatar = WithoutUnseenAvatar(resolvedAvatar ?? this.ResolveSessionAvatar(input, coAgent, effectiveConfig, modelID, modelVendorID), input);
        const configBag = this.withAvatarVoice(this.buildSessionConfigBag(input, effectiveConfig, driverClass, modelID, modelVendorID), avatar, input);
        WarnOnUnmatchedProviderVoice(effectiveConfig, driverClass, 'RealtimeClientSessionService');

        // One line per mint: confirms which tools + whether the channel-direct framing actually reach
        // the model — settles "why does the co-agent delegate instead of calling browser_*" without
        // runtime guesswork (channelExceptionInPrompt=false ⇒ stale build; browser_* missing from
        // tools ⇒ the channel's tools never reached the mint). `driver`/`voice` make the voice that
        // actually reached the driver legible — the whole failure mode in #3530 was that it was not.
        console.log(
            `[RealtimeCoAgent] mint model=${modelApiName} driver=${driverClass ?? 'unknown'} ` +
            `voice=${typeof configBag?.['voice'] === 'string' ? configBag['voice'] : 'none'} ` +
            `avatar=${avatar.Avatar ? avatar.Avatar.AvatarID : avatar.Reason ? `none(${avatar.Reason})` : 'none'} ` +
            `tools=[${tools.map(t => t.Name).join(', ')}] ` +
            `channelExceptionInPrompt=${systemPrompt.includes('interactive-surface')}`,
        );

        return {
            Model: modelApiName,
            SystemPrompt: systemPrompt,
            Tools: tools,
            InitialContext: memoryContext || undefined,
            Config: configBag,
            // Server-authoritative duration ceiling (public web-widget voice cap). Drivers that can
            // bound the provider session/token apply min(default, this); the janitor enforces it
            // regardless of driver support via the session deadline stamped by the transport layer.
            MaxSessionSeconds: input.MaxSessionSeconds,
            UserID: contextUser?.ID,
            HasToolFraming: true,
            ...(avatar.Avatar ? { Avatar: input.AvatarDelivery ? { ...avatar.Avatar, Delivery: input.AvatarDelivery } : avatar.Avatar } : {}),
        };
    }

    /**
     * The live avatar this session asks for, if any: from the voiced agent's persona, or `realtime.video.avatarId`,
     * when the agent's video setting is on (see `ResolveRealtimeAvatar`). A call that picked an avatar (its runtime
     * override names `realtime.video.avatarId`) while that setting is off asks for none, with reason `video-off`. A model
     * whose `MJ: AI Model Modalities`
     * Video/Output row turns video off asks for none (reason `endpoint`, one log line); otherwise whether the session can
     * render it is the driver's call. A seam so tests can supply a resolution without the engine's persona metadata.
     *
     * @param input The prepare-session input (the voiced agent).
     * @param coAgent The co-agent.
     * @param effectiveConfig The effective configuration.
     * @param modelID The resolved model.
     * @param modelVendorID The resolved model-vendor row; its vendor scopes the persona bindings.
     */
    protected ResolveSessionAvatar(
        input: PrepareClientSessionInput,
        coAgent: MJAIAgentEntityExtended,
        effectiveConfig: RealtimeCoAgentConfig | undefined,
        modelID: string | undefined,
        modelVendorID: string | undefined,
    ): RealtimeAvatarResolution {
        const videoOn = effectiveConfig?.realtime?.video?.enabled === true;
        const avatarPicked = !!ResolveEffectiveRealtimeConfig(null, null, input.ConfigOverridesJson).realtime?.video?.avatarId;
        if (!modelID || (!videoOn && !avatarPicked)) {
            return {};
        }
        const vendorID = modelVendorID ? AIEngine.Instance.ModelVendors.find((mv) => UUIDsEqual(mv.ID, modelVendorID))?.VendorID : undefined;
        const videoOutputRow = ReadRealtimeVideoOutputRow(modelID, AIEngine.Instance);
        if (videoOn && videoOutputRow === 'unsupported') {
            LogStatus(
                `[RealtimeCoAgent] No avatar asked for: the Video/Output modality row of '${this.findModelByID(modelID)?.Name ?? modelID}' ` +
                    'turns video off (IsSupported false). The call is audio only. Reason: endpoint.',
            );
        }
        return ResolveRealtimeAvatar(
            {
                EffectiveConfig: effectiveConfig,
                TargetAgentID: input.TargetAgentID,
                CoAgentID: coAgent.ID,
                ModelID: modelID,
                VendorID: vendorID,
                VideoOutputRow: videoOutputRow,
                AvatarPicked: avatarPicked,
            },
            AIEngine.Instance,
        );
    }

    /**
     * The config bag with the avatar persona's voice, so the face and the voice match, unless a voice was picked in this
     * call (a runtime override's `realtime.voice.default.voice`), which wins. A session nobody would see the avatar in (a
     * phone call, an app without agent video) keeps the voice without the face, so the agent sounds the same as in a call
     * that shows it.
     */
    private withAvatarVoice(bag: JSONObject | undefined, avatar: RealtimeAvatarResolution, input: PrepareClientSessionInput): JSONObject | undefined {
        if (!avatar.Voice) {
            return bag;
        }
        const picked = ResolveEffectiveRealtimeConfig(null, null, input.ConfigOverridesJson).realtime?.voice?.default?.voice;
        return picked ? bag : { ...(bag ?? {}), voice: avatar.Voice };
    }

    /**
     * Builds the provider-pact `Config` bag for the session: the effective config's resolved voice
     * settings (per {@link GetProviderVoiceSettings} — the persona's agnostic wire-level slots
     * under `realtime.voice.default`
     * and/or a matching `realtime.voice.providers.<provider>` bag) merged UNDER any caller-supplied
     * {@link PrepareClientSessionInput.Config} (the runtime bag wins per key). The settings objects
     * are OPAQUE driver pacts — each server driver consumes its own keys exactly as it consumes any
     * other entry of the open config bag (OpenAI spreads it into `session.update`, AssemblyAI reads
     * `voice`, Gemini merges it last). Returns the original `input.Config` (possibly `undefined`)
     * when the config contributes no voice and no session tuning.
     *
     * @param input The prepare-session input (carries the runtime config bag).
     * @param effectiveConfig The resolved effective configuration.
     * @param driverClass The resolved vendor's DriverClass.
     * @param modelID The resolved model id — keys the model-catalog `ModelConfiguration` cascade.
     * @param modelVendorID The resolved model-vendor ROW id — the cascade's most-specific layer.
     * @returns The merged config bag, or `undefined` when nothing contributes.
     */
    protected buildSessionConfigBag(
        input: PrepareClientSessionInput,
        effectiveConfig?: RealtimeCoAgentConfig,
        driverClass?: string,
        modelID?: string,
        modelVendorID?: string
    ): JSONObject | undefined {
        const providerVoice = GetProviderVoiceSettings(effectiveConfig, driverClass ?? null);
        // Model-catalog defaults (AIModelType < AIModel < AIModelVendor ModelConfiguration cascade,
        // resolved by AIEngine) are the BASE layer: the catalog declares what the model supports
        // (e.g. Realtime.TurnDetection), and every layer above may refine it.
        const catalogSettings = modelID
            ? GetModelCatalogSessionSettings(AIEngine.Instance.GetEffectiveModelConfiguration(modelID, modelVendorID))
            : null;
        // Session-tuning knobs (realtime.session: effortLevel / parallelToolCalls / mcpTools /
        // inputTranscriptionModel / turnDetection) merge UNDER the provider voice UNDER the runtime
        // bag — the exact cascade precedence every other config entry follows (runtime wins per key).
        const sessionTuning = GetSessionTuningSettings(effectiveConfig);
        let bag: JSONObject | undefined = (catalogSettings || sessionTuning || providerVoice)
            ? (DeepMergeConfigs(catalogSettings, sessionTuning, providerVoice, input.Config as JSONObjectLike | undefined) as JSONObject)
            : input.Config;
        // Multi-agent meeting: carry the host-NEUTRAL disable-auto-response flag in the open config bag so
        // each provider translates it its own way (OpenAI → turn_detection.create_response=false) — the
        // bridge becomes the sole speech trigger. Absent ⇒ byte-for-byte the prior 1:1 behavior.
        if (input.DisableAutoResponse) {
            bag = { ...(bag ?? {}), disableAutoResponse: true } as JSONObject;
        }
        return bag;
    }

    /**
     * Assembles the companion system prompt: the framing ("you are the voice for the target"), the
     * co-agent's own system prompt text, the TARGET agent's identity/capabilities (Name +
     * Description), the conversation history, and the same memory/context a loop agent assembles.
     *
     * When the effective configuration carries a voice persona (`realtime.voice.default`), a
     * short "Voice & manner" section (tone / speaking style) is appended after the co-agent's
     * own prompt so the model speaks in the configured manner.
     *
     * @param input The prepare-session input.
     * @param coAgent The resolved co-agent.
     * @param contextUser The calling user.
     * @param provider The request-scoped metadata provider.
     * @param effectiveConfig The resolved effective configuration (voice persona source).
     * @param hasDirectTools Whether direct action/channel tools are projected onto the session.
     * @param memoryContext The memory/context block when the caller already assembled it (as
     *   {@link buildSessionParams} does); omitted, it is assembled here. Last and optional so overrides
     *   written against the earlier signature (bizapps-caliber's persona seam) keep working.
     * @returns The concatenated system prompt (never empty — the framing is always present).
     */
    protected async buildCompanionSystemPrompt(
        input: PrepareClientSessionInput,
        coAgent: MJAIAgentEntityExtended,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        effectiveConfig?: RealtimeCoAgentConfig,
        hasDirectTools = false,
        memoryContext?: string,
        clientPolicy?: RealtimeSessionClientPolicy
    ): Promise<string> {
        const target = this.resolveTargetAgent(input.TargetAgentID);
        const targetName = target?.Name ?? 'the configured target agent';

        // Identity framing comes from BuildRealtimeAgentFraming; interactive-surface clause is host-specific.
        const colleagues = this.buildColleaguesFromConfig(effectiveConfig, input.TargetAgentID);
        const hasActiveTour = Boolean(input.AppContext?.ActiveTour);
        const framing = BuildRealtimeAgentFraming(
            targetName,
            this.buildInteractiveSurfaceFraming(input.ExtraTools, input.SupportsDesktopControl === true),
            colleagues,
            hasDirectTools,
            hasActiveTour
        );

        const meetingFraming = this.buildMeetingFraming(input);
        const hostFraming = input.HostFraming?.trim() ?? '';
        const desktopControlNote = input.SupportsDesktopControl === true
            ? (this.resolveDesktopControlNoteTemplate()?.trim() ?? '')
            : '';
        const hasWhiteboard = SessionIncludesWhiteboard(input.ExtraTools, clientPolicy, input.ChannelCandidates);
        const coAgentPrompt = RenderCoAgentPromptText(this.getCoAgentSystemPromptText(coAgent), hasWhiteboard);
        const voiceManner = BuildVoiceMannerSection(effectiveConfig);
        const targetIdentity = this.formatTargetIdentity(target);
        const appContextSection = this.buildAppContextSection(input.AppContext);
        const priorTranscript = this.formatPriorTranscript(input.PriorTranscript);
        const history = this.formatConversationHistory(input.ConversationMessages);
        const artifacts = this.formatConversationArtifacts(input.ConversationArtifacts);
        const memory = memoryContext ?? await this.assembleMemoryContext(input, coAgent, contextUser, provider);

        return [framing, meetingFraming, hostFraming, desktopControlNote, coAgentPrompt, voiceManner, targetIdentity, appContextSection, priorTranscript, history, artifacts, memory]
            .filter(part => part && part.trim().length > 0)
            .join('\n\n');
    }

    /**
     * Maps the effective config's union-accumulated `allowedAgents` into {@link RealtimeColleague}
     * entries for the framing — resolving each target's display name + description from the agent cache
     * and its effective per-target disclosure ({@link GetDisclosureForTarget}). The LEAD (the voiced
     * target) is excluded so the co-agent never lists itself as a colleague. Empty when none configured.
     *
     * @param effectiveConfig The resolved effective configuration.
     * @param excludeAgentId The lead/target agent id to exclude from the colleague list.
     * @returns The colleague set (possibly empty).
     */
    protected buildColleaguesFromConfig(
        effectiveConfig: RealtimeCoAgentConfig | undefined,
        excludeAgentId?: string
    ): RealtimeColleague[] {
        const allowed = effectiveConfig?.realtime?.allowedAgents ?? [];
        if (allowed.length === 0) {
            return [];
        }
        const colleagues: RealtimeColleague[] = [];
        for (const entry of allowed) {
            if (excludeAgentId && UUIDsEqual(entry.agentId, excludeAgentId)) {
                continue;
            }
            const agent = (AIEngine.Instance.Agents ?? []).find(a => UUIDsEqual(a.ID, entry.agentId));
            const colleague: RealtimeColleague = {
                name: entry.label ?? agent?.Name ?? entry.agentId,
                disclosure: GetDisclosureForTarget(effectiveConfig, entry.agentId),
            };
            if (agent?.Description) {
                colleague.description = agent.Description;
            }
            colleagues.push(colleague);
        }
        return colleagues;
    }

    /**
     * Builds the session-start app-context section from the {@link AppContextSnapshot}: where the user
     * is, what they see, and the live capability manifest, rendered via the shared
     * {@link FormatAppContextNote} (one wording for mint-time and streaming notes) under a clear heading.
     * Returns `''` when no snapshot was supplied or nothing salient survives.
     *
     * @param appContext The app-context snapshot, or undefined.
     * @returns The prompt section, or `''`.
     */
    protected buildAppContextSection(appContext?: AppContextSnapshot): string {
        if (!appContext) {
            return '';
        }
        const note = FormatAppContextNote(appContext);
        if (!note) {
            return '';
        }
        return (
            `CURRENT APP CONTEXT — the user's live situation in the application. THIS IS YOUR SOURCE OF TRUTH for ` +
            `where the user is and what they see — use it directly to answer "where am I" and to act in context; do ` +
            `NOT ask the user to capture a snapshot just to learn their location. When it lists available actions, ` +
            `those are the actions you can run here via 'ContextTool':\n${note}`
        );
    }

    /**
     * Builds the **meeting-mode** discipline clause — present only for a multi-agent meeting session
     * ({@link PrepareClientSessionInput.DisableAutoResponse}). It tells the agent to hear the whole
     * conversation but speak only when addressed (named) or clearly called on, and never to talk over
     * others. This is the *prompt* half of "hear always, speak selectively"; the enforcement half is the
     * model's disabled auto-response + the bridge's addressing gate. Empty for a 1:1 call (prompt unchanged).
     * See `plans/realtime/multi-agent-meeting-turn-taking.md`.
     *
     * @param input The prepare-session input (carries the meeting flag + self names).
     * @returns The meeting clause, or `''` for a non-meeting session.
     */
    protected buildMeetingFraming(input: PrepareClientSessionInput): string {
        if (!input.DisableAutoResponse) {
            return '';
        }
        const names = (input.SelfNames ?? []).map(n => n.trim()).filter(n => n.length > 0);
        const rendered = RenderMeetingFramingFromMetadata(names);
        if (rendered) {
            return rendered;
        }
        const addressed = names.length > 0
            ? `You are addressed when someone says your name (${names.join(', ')}) or clearly directs a question at you.`
            : `You are addressed when someone clearly directs a question at you.`;
        return (
            `MEETING MODE: You are one of several participants (people and other agents) in a live meeting. ` +
            `LISTEN to the whole conversation, but do NOT respond to every utterance — speak only when it is your turn. ` +
            `${addressed} When you are not addressed, stay silent and keep listening; never talk over others or answer ` +
            `a question meant for someone else. Let people finish before you respond, and keep your replies brief.`
        );
    }

    /** Appends interactive-surface tool guidance (omits empty clause for pure-voice sessions). */
    protected buildInteractiveSurfaceFraming(extraTools?: RealtimeToolDefinition[], supportsDesktopControl = false): string {
        return BuildInteractiveSurfaceFraming(extraTools, supportsDesktopControl);
    }

    /**
     * Frames the prior-leg transcript (when a session resumes via `lastSessionId`) as a clearly
     * labeled PRIOR-CONVERSATION section of the system prompt, so the model REMEMBERS the last
     * live session rather than greeting the user cold. The transport layer supplies the
     * already-capped, role-tagged lines (see {@link PrepareClientSessionInput.PriorTranscript});
     * this method only adds the framing. Empty/whitespace input yields an empty section.
     *
     * @param priorTranscript The role-tagged transcript lines, or undefined.
     * @returns The framed section, or empty string when there is nothing to frame.
     */
    private formatPriorTranscript(priorTranscript?: string): string {
        const text = priorTranscript?.trim() ?? '';
        if (text.length === 0) {
            return '';
        }
        return (
            'Earlier in this conversation (a previous live session that you are now resuming), ' +
            'you and the user discussed the following. Treat it as shared context you both remember — ' +
            'pick up naturally mid-conversation without giving a fresh cold introduction or asking the ' +
            'user to repeat what was already covered, and refer to restored Workspace/Whiteboard/Browser/Media ' +
            'surfaces when helpful:\n' +
            text
        );
    }

    /**
     * Resolves the target agent entity from cached metadata.
     *
     * @param targetAgentID The target agent id.
     * @returns The target agent entity, or `null` when not found.
     */
    protected resolveTargetAgent(targetAgentID: string): MJAIAgentEntityExtended | null {
        if (!targetAgentID) {
            return null;
        }
        return (AIEngine.Instance.Agents ?? []).find(a => UUIDsEqual(a.ID, targetAgentID)) ?? null;
    }

    /**
     * Reads the co-agent's own system prompt text from its highest-priority active agent prompt,
     * mirroring `BaseAgent.loadAgentConfiguration`'s child-prompt resolution.
     *
     * @param coAgent The resolved co-agent.
     * @returns The co-agent's system prompt template text, or empty string when none is configured.
     */
    protected getCoAgentSystemPromptText(coAgent: MJAIAgentEntityExtended): string {
        return this.resolveCoAgentSystemPrompt(coAgent).Text;
    }

    /**
     * Resolves the co-agent's highest-priority active system prompt, returning both its template
     * text and its prompt id. The id is surfaced so {@link PrepareClientSession} can create a linked
     * co-agent `AIPromptRun` for observability. Mirrors `BaseAgent.loadAgentConfiguration`'s
     * child-prompt resolution.
     *
     * @param coAgent The resolved co-agent.
     * @returns The prompt text + id, or `{ Text: '', PromptID: null }` when none is configured.
     */
    protected resolveCoAgentSystemPrompt(coAgent: MJAIAgentEntityExtended): CoAgentSystemPromptResolution {
        const engine = AIEngine.Instance;
        const effectivePrompts =
            typeof engine.GetEffectiveAgentPrompts === 'function'
                ? engine.GetEffectiveAgentPrompts(coAgent.ID, 'Active')
                : (engine.AgentPrompts ?? [])
                      .filter(ap => UUIDsEqual(ap.AgentID, coAgent.ID) && ap.Status === 'Active')
                      .sort((a, b) => a.ExecutionOrder - b.ExecutionOrder);
        const agentPrompt = effectivePrompts[0];
        if (!agentPrompt) {
            return { Text: '', PromptID: null };
        }
        const prompt = (engine.Prompts ?? []).find(p => UUIDsEqual(p.ID, agentPrompt.PromptID));
        return { Text: prompt?.TemplateText ?? '', PromptID: prompt?.ID ?? null };
    }

    /**
     * Formats the target agent's identity + capabilities block for the system prompt.
     *
     * @param target The target agent, or `null`.
     * @returns The formatted block, or empty string when no target resolved.
     */
    private formatTargetIdentity(target: MJAIAgentEntityExtended | null): string {
        if (!target) {
            return '';
        }
        const description = target.Description?.trim() ? target.Description.trim() : 'No description provided.';
        return `Target agent you are voicing for:\nName: ${target.Name}\nCapabilities: ${description}`;
    }

    /**
     * Formats prior conversation history as a plain-text block for the system prompt.
     *
     * @param messages The conversation messages, or undefined.
     * @returns The formatted history block, or empty string when there is none.
     */
    private formatConversationHistory(messages?: ChatMessage[]): string {
        if (!messages || messages.length === 0) {
            return '';
        }
        const lines = messages
            .map(m => {
                const text = typeof m.content === 'string' ? m.content : '';
                return text.trim().length > 0 ? `${m.role}: ${text}` : '';
            })
            .filter(line => line.length > 0);
        return lines.length > 0 ? `Conversation so far:\n${lines.join('\n')}` : '';
    }

    /**
     * Formats artifacts already created or attached in the conversation before this call started
     * so the co-agent can open or revise them by ID rather than duplicating them.
     *
     * @param artifacts The deduplicated conversation artifact summaries, or undefined.
     * @returns The formatted section, or empty string when none exist.
     */
    private formatConversationArtifacts(artifacts?: ConversationArtifactSummary[]): string {
        if (!artifacts || artifacts.length === 0) {
            return '';
        }
        const lines = artifacts
            .filter(a => a.ArtifactID && a.Name)
            .map(a => {
                const typePart = a.Type ? `, Type: ${a.Type}` : '';
                const verPart = typeof a.LatestVersionNumber === 'number' ? `, LatestVersion: v${a.LatestVersionNumber}` : '';
                return `- "${a.Name}" (ArtifactID: ${a.ArtifactID}${typePart}${verPart})`;
            });
        if (lines.length === 0) {
            return '';
        }
        const artifactLines = lines.join('\n');
        const rendered = RenderConversationArtifactsFramingFromMetadata(artifactLines);
        if (rendered) {
            return rendered;
        }
        return (
            'Artifacts already in this conversation (to display a Doc, Spreadsheet, Presentation, Diagram, Workflow, or Whiteboard in the workspace use ContextTool with ' +
            'target={ "channel": "ArtifactWorkspace" }, action="open", params={ "artifactId": "<ArtifactID>" }; ' +
            'to jump the viewer to a specific section, cell range, slide, or diagram page/element use action="navigate_to_anchor" with ' +
            'params={ "artifactId"?: "<ArtifactID>", "sheet"?: "<sheet>", "range"?: "<A1:D10>", "heading"?: "<heading>", "blockId"?: "<id>", "slideNumber"?: <1-based n>, "pageId"?: "<pageId>", "elementKind"?: "node" | "edge" | "group" | "annotation" | "canvas", "elementId"?: "<id>", "point"?: { "x": <n>, "y": <n> }, "highlightMs"?: <ms> }; ' +
            'to change mode use action="set_view_mode" with params={ "artifactId"?: "<ArtifactID>", "mode": "edit" | "suggest" | "diff" | "present" }; ' +
            'to revise an existing artifact via invoke-target-agent, include its ArtifactID so the agent updates it instead of creating a duplicate):\n' +
            artifactLines
        );
    }

    /**
     * Assembles the same memory/context block a loop agent injects, reusing
     * {@link AgentMemoryContextBuilder} so there is no duplicated retrieval logic. The builder
     * unshifts a system message onto a throwaway array, which we pull back out as plain text.
     *
     * @param input The prepare-session input.
     * @param coAgent The resolved co-agent.
     * @param contextUser The calling user.
     * @returns The concatenated context text (empty string when nothing was injected).
     */
    protected async assembleMemoryContext(
        input: PrepareClientSessionInput,
        coAgent: MJAIAgentEntityExtended,
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<string> {
        const lastUserMessage = (input.ConversationMessages ?? []).filter(m => m.role === 'user').pop();
        const inputText = typeof lastUserMessage?.content === 'string' ? lastUserMessage.content : '';
        const scratch: ChatMessage[] = [];

        // RV3 — returning-visitor memory: resolve this conversation's identity scope so the existing
        // note-injection path pulls in the recap a prior session left for this returning visitor. A
        // brand-new visitor (no resolved identity, no linked prior conversation) resolves to undefined
        // and gets no scoped memory — exactly the loop-agent behavior before returning-visitor memory.
        const scope = await this.resolveConversationMemoryScope(input.ConversationID, provider, contextUser);

        const builder = new AgentMemoryContextBuilder();
        await builder.InjectContextMemory(
            inputText,
            coAgent,
            input.UserID || contextUser?.ID,
            input.CompanyID,
            contextUser,
            scratch,
            scope?.entityId,
            scope?.recordId,
            undefined,
            null,
            undefined,
            undefined,
            undefined,
            provider
        );

        return scratch
            .map(m => (typeof m.content === 'string' ? m.content : ''))
            .filter(c => c.length > 0)
            .join('\n\n');
    }

    /**
     * Resolves the primary-scope pair a returning visitor's memory is filed under, mirroring the
     * recap side ({@link writeReturningVisitorRecap}'s `resolveRecapScope`):
     *
     *   - linked visitor    → `(Conversation.LinkedEntityID, Conversation.LinkedRecordID)`
     *   - linked anonymous  → `(the "MJ: Conversations" entity, Conversation.LastConversationID)`
     *   - brand-new visitor → `undefined` (no scoped memory)
     *
     * Best-effort: any failure (no conversation id, load failure, entity not found) resolves to
     * `undefined` so memory injection silently falls back to unscoped behavior.
     *
     * @param conversationId the current session's conversation id, if any.
     * @param provider the request/session metadata provider (multi-provider-safe — never global Metadata).
     * @param contextUser the calling user.
     * @returns the scope pair, or undefined when this isn't a returning visitor.
     */
    protected async resolveConversationMemoryScope(
        conversationId: string | undefined,
        provider: IMetadataProvider,
        contextUser: UserInfo
    ): Promise<{ entityId: string; recordId: string } | undefined> {
        try {
            if (!conversationId) {
                return undefined;
            }
            const conversation = await provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', contextUser);
            if (!conversation || !(await conversation.Load(conversationId))) {
                return undefined;
            }
            if (conversation.LinkedEntityID && conversation.LinkedRecordID) {
                return { entityId: conversation.LinkedEntityID, recordId: conversation.LinkedRecordID };
            }
            if (conversation.LastConversationID && await VerifyPriorConversationOwnershipForRecap(conversation, provider, contextUser)) {
                const conversationsEntityId = provider.EntityByName('MJ: Conversations')?.ID;
                if (conversationsEntityId) {
                    return { entityId: conversationsEntityId, recordId: conversation.LastConversationID };
                }
            }
            return undefined;
        } catch (e) {
            LogError(`[RealtimeCoAgent] resolveConversationMemoryScope failed for conversation ${conversationId}: ${e instanceof Error ? e.message : String(e)}`);
            return undefined;
        }
    }

    /**
     * Builds the tool set every voice session exposes: the core `invoke-target-agent` tool plus
     * any caller-supplied extra tools or projected direct actions. The target is a runtime
     * argument *inside* the delegation call, keeping the provider delegation contract identical.
     *
     * @param extraTools Optional additional tools to register.
     * @returns The tools to register at session start.
     */
    protected buildStableToolSet(extraTools?: RealtimeToolDefinition[]): RealtimeToolDefinition[] {
        const invokeTarget: RealtimeToolDefinition = {
            Name: INVOKE_TARGET_AGENT_TOOL_NAME,
            Description: INVOKE_TARGET_AGENT_DESCRIPTION,
            ParametersSchema: {
                type: 'object',
                properties: {
                    request: {
                        type: 'string',
                        description: 'The natural-language request to hand to the target agent.'
                    },
                    agent: {
                        type: 'string',
                        description:
                            'Optional: the name of a specific colleague to hand this to (one of the colleagues ' +
                            'named in your instructions). Omit to use your own/the lead agent.'
                    }
                },
                required: ['request']
            }
        };

        const result: RealtimeToolDefinition[] = [invokeTarget];
        const seenNames = new Set<string>([INVOKE_TARGET_AGENT_TOOL_NAME.toLowerCase()]);

        if (extraTools && extraTools.length > 0) {
            for (const tool of extraTools) {
                const key = tool.Name.toLowerCase();
                if (!seenNames.has(key)) {
                    seenNames.add(key);
                    result.push(tool);
                }
            }
        }

        return result;
    }

    /** Appends the host-declared tools to a stable tool set, dropping any whose name is already taken. */
    protected appendHostTools(tools: RealtimeToolDefinition[], hostTools?: RealtimeToolDefinition[]): RealtimeToolDefinition[] {
        if (!hostTools || hostTools.length === 0) {
            return tools;
        }
        const taken = new Set(tools.map((t) => t.Name.toLowerCase()));
        const merged = [...tools];
        for (const tool of hostTools) {
            if (!taken.has(tool.Name.toLowerCase())) {
                taken.add(tool.Name.toLowerCase());
                merged.push(tool);
            }
        }
        return merged;
    }

    /**
     * Builds the {@link RealtimeToolBroker} for a relayed tool call, wiring `DelegateToTarget` to a
     * target-agent run and `ExecuteTool` to direct-action execution or a structured "not available" placeholder.
     *
     * @param input The relayed tool input.
     * @param contextUser The calling user.
     * @param provider The request-scoped metadata provider.
     * @returns The constructed broker.
     */
    protected buildToolBroker(
        input: ExecuteRelayedToolInput,
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): RealtimeToolBroker {
        const deps: RealtimeToolBrokerDeps = {
            DelegateToTarget: (request) => this.delegateToTarget(input, request, contextUser, provider),
            ExecuteTool: (call) => this.executeNonTargetTool(call, input, contextUser, provider),
            ...(input.ToolPolicy ? { ToolPolicy: input.ToolPolicy } : {}),
            ...(input.UntrustedExternalSender === true ? { UntrustedExternalSender: true } : {}),
        };
        return new RealtimeToolBroker(deps);
    }

    /**
     * Delegates an `invoke-target-agent` call to the target agent via {@link AgentRunner.RunAgent}.
     *
     * Threads the broker-owned abort signal (combined with any caller signal) into the child run's
     * `cancellationToken`, links the child run to the co-agent run via `parentRunID`, and propagates
     * `agentSessionID` so both runs group under the same session. Mirrors
     * `BaseAgent.delegateRealtimeToTarget`.
     *
     * @param input The relayed tool input (target id + linkage).
     * @param request The broker's delegation request (call id + arguments + abort signal).
     * @param contextUser The calling user.
     * @param provider The request-scoped metadata provider.
     * @returns The delegated result for the model's tool_response.
     */
    protected async delegateToTarget(
        input: ExecuteRelayedToolInput,
        request: DelegateToTargetRequest,
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<DelegatedResult> {
        // Multi-target (Move 4): the model may name a specific colleague in the call arguments. Resolve
        // it against the session's allowed union; an unknown name yields a structured "not available"
        // result the model narrates. No name ⇒ route to the lead TargetAgentID (classic behavior).
        const requestedAgent = this.parseDelegateAgentName(request.Arguments);
        const resolution = this.resolveDelegationTarget(requestedAgent, input);
        if (!resolution.Agent) {
            return { CallID: request.CallID, Success: false, Output: resolution.Error };
        }

        try {
            if (input.AgentSessionID?.trim() && input.AppContext) {
                RealtimeSessionProvenanceRegistry.Instance.RecordFromAppContext(input.AgentSessionID, input.AppContext);
            }
            const result = await this.runDelegatedAgent(input, request, resolution.Agent, contextUser, provider);
            const artifacts = await this.createDelegatedRunArtifacts(result, contextUser, provider);
            if (artifacts?.length && input.AgentSessionID?.trim()) {
                this.RecordSessionArtifacts(input.AgentSessionID, artifacts);
            }
            RealtimeSessionProvenanceRegistry.Instance.RecordDelegationOutcomeProvenance(
                input.AgentSessionID,
                artifacts,
                [result.payload, result.agentRun?.FinalPayload, result.agentRun?.Message],
            );
            return this.buildDelegatedResult(request.CallID, result, artifacts);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { CallID: request.CallID, Success: false, Output: `Delegation failed: ${message}` };
        }
    }

    /**
     * Resolves which agent a delegation should run, given an optional colleague name the model passed.
     *
     * - **No name** → the lead {@link ExecuteRelayedToolInput.TargetAgentID} (classic single-target).
     * - **A name matching an allowed colleague** (by label, resolved agent Name, or id — case/whitespace
     *   insensitive) OR the lead's own name → that agent.
     * - **A name matching nothing in the union/lead** → an error result naming the available colleagues,
     *   so the model self-corrects conversationally rather than silently delegating to the wrong agent.
     *
     * The allowed union is an affordance/UX filter; `CanRun` on the resolved agent (inside the agent run)
     * remains the security boundary — both apply.
     *
     * @param requestedAgent The colleague name the model named, or undefined.
     * @param input The relayed tool input (lead id + allowed union).
     * @returns `{ Agent }` on success, or `{ Error }` describing why no agent resolved.
     */
    protected resolveDelegationTarget(
        requestedAgent: string | undefined,
        input: ExecuteRelayedToolInput
    ): { Agent?: MJAIAgentEntityExtended; Error: string } {
        const lead = this.resolveTargetAgent(input.TargetAgentID);
        const name = requestedAgent?.trim().toLowerCase();

        if (!name) {
            return lead
                ? { Agent: lead, Error: '' }
                : { Error: 'No target agent is configured for this voice session, so the request could not be performed.' };
        }

        // Allow naming the lead itself.
        if (lead && (lead.Name ?? '').trim().toLowerCase() === name) {
            return { Agent: lead, Error: '' };
        }

        const allowed = input.AllowedAgents ?? [];
        const match = allowed.find(a => {
            if ((a.label ?? '').trim().toLowerCase() === name) {
                return true;
            }
            if (a.agentId.trim().toLowerCase() === name) {
                return true;
            }
            const resolvedName = this.resolveTargetAgent(a.agentId)?.Name ?? '';
            return resolvedName.trim().toLowerCase() === name;
        });
        if (match) {
            const agent = this.resolveTargetAgent(match.agentId);
            if (agent) {
                return { Agent: agent, Error: '' };
            }
        }

        return {
            Error:
                `"${requestedAgent}" isn't a colleague available in this session. ` +
                `Available: ${this.describeAvailableColleagues(input) || '(none — handle it yourself or via the lead agent)'}.`,
        };
    }

    /** Comma-joined display names of the session's allowed colleagues (labels preferred), for error guidance. */
    protected describeAvailableColleagues(input: ExecuteRelayedToolInput): string {
        return (input.AllowedAgents ?? [])
            .map(a => a.label ?? this.resolveTargetAgent(a.agentId)?.Name ?? a.agentId)
            .join(', ');
    }

    /** Parses the optional `agent` (colleague name) from an `invoke-target-agent` call's arguments JSON. */
    private parseDelegateAgentName(argumentsJson: string): string | undefined {
        try {
            const parsed = JSON.parse(argumentsJson) as { agent?: RealtimeJsonValue };
            if (typeof parsed.agent === 'string' && parsed.agent.trim().length > 0) {
                return parsed.agent.trim();
            }
        } catch {
            /* not JSON — no named agent */
        }
        return undefined;
    }

    /**
     * Creates artifact(s) from a completed delegated run's payload — the voice-path equivalent of
     * the chat path's artifact step in `AgentRunner.RunAgentInConversation`. Delegated voice runs
     * execute via `AgentRunner.RunAgent` directly (no conversation detail), so without this step
     * they would never produce artifacts at all.
     *
     * Eligibility guards (all must hold, mirroring the chat path's `processArtifacts`):
     *  - the run succeeded and did NOT pause awaiting feedback (a paused run has no deliverable yet);
     *  - the run returned a non-empty payload.
     *
     * The DB work is delegated to {@link processRunArtifacts} (an overridable seam), which reuses
     * `AgentRunner.ProcessAgentArtifacts` — so ArtifactCreationMode, DefaultArtifactTypeID,
     * name extraction, and duplicate-version dedup all behave exactly as in chat. **Best-effort:**
     * any failure is logged and returns `undefined`; artifact surfacing never fails the delegation.
     *
     * @param result The delegated agent execution result.
     * @param contextUser The calling user.
     * @param provider The request-scoped metadata provider.
     * @returns The produced artifact descriptor(s), or `undefined` when none were created.
     */
    protected async createDelegatedRunArtifacts(
        result: ExecuteAgentResult,
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<DelegatedRunArtifact[] | undefined> {
        const paused = result.agentRun?.Status === 'AwaitingFeedback';
        const payload = result.payload;
        const hasPayload = payload != null && typeof payload === 'object' && Object.keys(payload).length > 0;
        const hasTouched = (result.touchedArtifacts?.length ?? 0) > 0;
        if (!hasTouched && (!result.success || paused || !hasPayload)) {
            return undefined;
        }
        try {
            return await this.processRunArtifacts(result, contextUser, provider);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`RealtimeClientSessionService.createDelegatedRunArtifacts failed (delegation continues): ${message}`);
            return undefined;
        }
    }

    /**
     * The DB-backed artifact-creation seam: surfaces collaborative artifacts touched during the run
     * (`result.touchedArtifacts`) plus any payload artifact created by `AgentRunner.ProcessAgentArtifacts`
     * (without a conversation detail on voice paths). Payload artifacts are created only on completed,
     * successful runs (paused/failed runs still surface touched governed artifacts).
     */
    protected async processRunArtifacts(
        result: ExecuteAgentResult,
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<DelegatedRunArtifact[] | undefined> {
        const paused = result.agentRun?.Status === 'AwaitingFeedback';
        const canProcessPayload = result.success && !paused;
        const runner = new AgentRunner(provider);
        return CollectDelegatedRunArtifacts({
            Result: result,
            ContextUser: contextUser,
            Provider: provider,
            ...(canProcessPayload
                ? {
                    ProcessPayloadArtifacts: (r) =>
                        runner.ProcessAgentArtifacts(r, undefined, undefined, contextUser, provider),
                }
                : {}),
        });
    }

    /**
     * Runs (or resumes) the target agent for a delegation. Threads the combined abort signal, parent
     * run linkage, session id, and the `OnProgress` callback so the resolver can stream progress.
     * The browser session id becomes the run's `sessionID` (client-tool channel) and the app-context
     * snapshot rides `data.appContext` (prompt context and surface tools); both are optional.
     * When {@link ExecuteRelayedToolInput.ResumeRunID} is set, resumes that paused run via
     * `lastRunId` + `autoPopulateLastRunPayload` (the user's answer continues the same interactive
     * run) instead of starting fresh.
     *
     * @param input The relayed tool input (linkage, progress callback, optional resume id, browser session, app context).
     * @param request The broker's delegation request (call id + arguments + abort signal).
     * @param target The resolved target agent.
     * @param contextUser The calling user.
     * @param provider The request-scoped metadata provider.
     * @returns The agent execution result.
     */
    private async runDelegatedAgent(
        input: ExecuteRelayedToolInput,
        request: DelegateToTargetRequest,
        target: MJAIAgentEntityExtended,
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<ExecuteAgentResult> {
        const requestText = this.parseDelegateRequestText(request.Arguments);
        const parentRun = await this.loadParentRun(input.ParentRunID, contextUser, provider);
        const runner = new AgentRunner(provider);
        const combined = this.combineSignals(request.AbortSignal, input.AbortSignal);

        const sessionKey = input.AgentSessionID?.trim();
        const sessionSummaries = sessionKey
            ? this.RecordSessionArtifacts(sessionKey, input.ConversationArtifacts)
            : (input.ConversationArtifacts ?? []);
        const effectiveConversationId =
            input.ConversationID?.trim() || (sessionKey ? this.sessionConversationIds.Get(sessionKey) : undefined);

        const resolvedInputArtifacts: InputArtifact[] = [];
        for (const summary of sessionSummaries) {
            try {
                const loaded = await GovernedArtifactService.Instance.LoadReadableArtifactState(
                    provider,
                    contextUser,
                    summary.ArtifactID,
                );
                if (loaded.state) {
                    const st = loaded.state;
                    resolvedInputArtifacts.push({
                        name: st.name,
                        typeName: st.typeName,
                        content: st.content,
                        artifactId: st.artifactId,
                        ...(st.versionId ? { versionId: st.versionId } : {}),
                        versionNumber: st.versionNumber,
                        ...(st.description ? { description: st.description } : {}),
                        ...(st.mimeType ? { mimeType: st.mimeType } : {}),
                        ...(st.toolLibraryClass ? { toolLibraryClass: st.toolLibraryClass } : {}),
                    });
                }
            } catch {
                // Non-fatal: individual unreadable/evicted artifact does not abort delegated run
            }
        }

        const runData: Record<string, RealtimeJsonValue | AppContextSnapshot | ConversationArtifactSummary[]> = {};
        if (input.AppContext) {
            runData.appContext = input.AppContext;
        }
        if (sessionSummaries.length > 0) {
            runData.conversationArtifacts = sessionSummaries;
        }

        try {
            return await runner.RunAgent({
                agent: target,
                conversationMessages: [{ role: 'user', content: requestText }],
                contextUser,
                // Attribution and context-memory scope follow the PERSON, not the executing principal —
                // see `ExecuteRelayedToolInput.AttributionUserID`. Undefined ⇒ base-agent falls back to
                // `contextUser.ID`, preserving today's behavior for every non-elevated caller.
                userId: input.AttributionUserID,
                ...(input.ClientToolOwnerUser ? { clientToolOwnerUser: input.ClientToolOwnerUser } : {}),
                provider,
                cancellationToken: combined.Signal,
                parentRun: parentRun ?? undefined,
                agentSessionID: input.AgentSessionID,
                sessionID: input.BrowserSessionID,
                ...(effectiveConversationId ? { conversationId: effectiveConversationId } : {}),
                ...(resolvedInputArtifacts.length > 0 ? { inputArtifacts: resolvedInputArtifacts } : {}),
                data: Object.keys(runData).length > 0 ? runData : undefined,
                onProgress: input.OnProgress,
                lastRunId: input.ResumeRunID,
                autoPopulateLastRunPayload: input.ResumeRunID ? true : undefined,
                ...(input.ToolPolicy === 'read-only' || request.ToolPolicy === 'read-only'
                    ? { ToolPolicy: 'read-only' as const }
                    : {}),
                ...(input.UntrustedExternalSender === true || request.UntrustedExternalSender === true
                    ? { UntrustedExternalSender: true }
                    : {}),
                // The session's run scope and active skills (#5624), as BaseAgent hands a sub-agent its own.
                ...this.delegatedRunScope(input)
            });
        } finally {
            combined.Dispose();
        }
    }

    /**
     * The scope a delegated target-agent run starts with: the session's ({@link ExecuteRelayedToolInput.RunScope}) and
     * its active skills, in the `ExecuteAgentParams` fields BaseAgent propagates to a sub-agent. Nothing for a session
     * with no scope, so the delegated run is unscoped, as before.
     */
    private delegatedRunScope(input: ExecuteRelayedToolInput): Pick<
        ExecuteAgentParams,
        'PrimaryScopeEntityName' | 'PrimaryScopeRecordID' | 'SecondaryScopes' | 'SearchScopeIDs' | 'parentActivatedSkillIDs'
    > {
        const scope = input.RunScope;
        return {
            ...(scope?.PrimaryScopeEntityName ? { PrimaryScopeEntityName: scope.PrimaryScopeEntityName } : {}),
            ...(scope?.PrimaryScopeRecordID ? { PrimaryScopeRecordID: scope.PrimaryScopeRecordID } : {}),
            ...(scope?.SecondaryScopes ? { SecondaryScopes: { ...scope.SecondaryScopes } } : {}),
            ...(scope?.SearchScopeIDs?.length ? { SearchScopeIDs: [...scope.SearchScopeIDs] } : {}),
            ...(input.ActiveSkillIDs?.length ? { parentActivatedSkillIDs: [...input.ActiveSkillIDs] } : {}),
        };
    }

    /**
     * Maps an {@link ExecuteAgentResult} onto the broker's {@link DelegatedResult}, special-casing a
     * run that paused awaiting feedback. An `AwaitingFeedback` run is a valid intermediate outcome,
     * not an error: we return its clarifying QUESTION (the run's `Message`) as the tool Output —
     * phrased so the realtime model relays it as a question to the user — set `Success: true`, and
     * surface the paused run id so the resolver can resume that run on the user's next answer.
     *
     * @param callID The provider call id this result corresponds to.
     * @param result The agent execution result.
     * @param artifacts Artifacts the run produced (from {@link createDelegatedRunArtifacts}),
     *   threaded into the result so the broker serializes them for the call overlay.
     * @returns The delegated result for the model's tool_response.
     */
    private buildDelegatedResult(callID: string, result: ExecuteAgentResult, artifacts?: DelegatedRunArtifact[]): DelegatedResult {
        if (result.agentRun?.Status === 'AwaitingFeedback') {
            const question = result.agentRun.Message?.trim()
                || 'The target agent needs more information to continue.';
            return {
                CallID: callID,
                Success: true,
                Output: `You need an answer from the user before you can continue this work. Ask them, in your own first-person voice: ${question}`,
                PausedRunID: result.agentRun.ID,
                RunID: result.agentRun.ID,
                ...(artifacts ? { Artifacts: artifacts } : {}),
            };
        }
        return {
            CallID: callID,
            Success: result.success,
            Output: result.success
                ? (result.agentRun?.Message || 'The delegated work is complete. Share the outcome with the user in your own first-person voice.')
                : (result.agentRun?.ErrorMessage || result.errorMessage || 'The work could not be completed. Tell the user, in first person, that you hit a problem and offer a next step.'),
            RunID: result.agentRun?.ID,
            Artifacts: artifacts
        };
    }

    /**
     * Loads the co-agent run entity behind {@link ExecuteRelayedToolInput.ParentRunID} so the
     * delegated run can link to it via `parentRun` (→ `ParentRunID`). Returns `null` when no id was
     * supplied or the run cannot be loaded (delegation proceeds without parent linkage rather than
     * failing the whole call).
     *
     * @param parentRunID The co-agent run id, or undefined.
     * @param contextUser The calling user.
     * @param provider The request-scoped metadata provider.
     * @returns The loaded parent run entity, or `null`.
     */
    protected async loadParentRun(
        parentRunID: string | undefined,
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<MJAIAgentRunEntityExtended | null> {
        if (!parentRunID) {
            return null;
        }
        const run = await provider.GetEntityObject<MJAIAgentRunEntityExtended>('MJ: AI Agent Runs', contextUser);
        return (await run.Load(parentRunID)) ? run : null;
    }

    /**
     * Inspects whether the resolved realtime driver class supports dynamic tool registration.
     * Dynamic tool sets (e.g. per-agent direct action projection) are registered on the provider
     * socket only when the driver explicitly declares `SupportsDynamicToolSet === true`.
     *
     * @param driverClass The vendor's DriverClass (the ClassFactory key).
     * @returns True if the driver supports dynamic tool sets, false otherwise.
     */
    protected driverSupportsDynamicToolSet(driverClass?: string): boolean {
        if (!driverClass) {
            return false;
        }
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseRealtimeModel, driverClass);
        const subClass = reg?.SubClass as typeof BaseRealtimeModel | undefined;
        return subClass?.SupportsDynamicToolSet === true;
    }

    /**
     * Resolves the active database actions assigned to the target agent.
     * **Overridable seam** for tests to provide mock action sets without an engine cache.
     *
     * @param targetAgentID The target agent ID.
     * @returns The active action entities assigned to the agent.
     */
    protected getTargetAgentActions(targetAgentID: string): MJActionEntityExtended[] {
        const activeActionIds = new Set<string>();
        const effectiveAgentActions =
            typeof AIEngine.Instance.GetEffectiveAgentActions === 'function'
                ? AIEngine.Instance.GetEffectiveAgentActions(targetAgentID)
                : (AIEngine.Instance.AgentActions ?? []).filter(
                      aa => aa.Status === 'Active' && UUIDsEqual(aa.AgentID, targetAgentID)
                  );
        for (const aa of effectiveAgentActions) {
            if (aa.Status === 'Active' && aa.ActionID) {
                activeActionIds.add(NormalizeUUID(aa.ActionID));
            }
        }
        if (activeActionIds.size === 0) {
            return [];
        }
        return (ActionEngineServer.Instance.Actions ?? []).filter(
            a => a.Status === 'Active' && activeActionIds.has(NormalizeUUID(a.ID))
        );
    }

    /**
     * The session's direct-action tools. When the input excludes direct actions, none, and the empty
     * projection is recorded so the session's relays run none.
     */
    private projectDirectActions(
        input: PrepareClientSessionInput,
        effectiveConfig: RealtimeCoAgentConfig | undefined,
        driverClass: string | undefined
    ): RealtimeToolDefinition[] {
        if (input.ExcludeDirectActions) {
            this.recordEmptyProjection(input.AgentSessionID);
            return [];
        }
        const effectiveToolPolicy = MinRealtimeToolPolicy(input.ToolPolicy, input.HostNarrowing?.ToolPolicy);
        return this.BuildDirectActionTools(input.TargetAgentID, effectiveConfig, driverClass, input.AgentSessionID, effectiveToolPolicy);
    }

    /**
     * Builds the projected direct action tool definitions for a target agent if supported by the driver.
     * Gated by driver capability (`SupportsDynamicToolSet`) and explicit configuration opt-in
     * (`Configuration.realtime.directActions.enabled = true`).
     *
     * With `agentSessionID`, the projection is recorded for the session, even when it is empty: relayed
     * direct-action calls for the session may run only the projected actions.
     *
     * @param targetAgentID The target agent ID being voiced.
     * @param effectiveConfig The resolved effective configuration.
     * @param driverClass The resolved vendor's DriverClass.
     * @param agentSessionID Optional session ID to record the wire projection under.
     * @param toolPolicy Optional tool policy ceiling (`'read-only'` admits only `sideEffectLevel === 'read'` actions).
     * @returns The array of projected direct action tools (empty if unsupported or disabled).
     */
    public BuildDirectActionTools(
        targetAgentID: string | undefined,
        effectiveConfig?: RealtimeCoAgentConfig,
        driverClass?: string,
        agentSessionID?: string,
        toolPolicy?: RealtimeToolPolicy
    ): RealtimeToolDefinition[] {
        if (!targetAgentID || !this.driverSupportsDynamicToolSet(driverClass)) {
            this.recordEmptyProjection(agentSessionID);
            return [];
        }

        const directConfig = GetDirectActionsConfig(effectiveConfig);
        if (!directConfig || !directConfig.enabled) {
            this.recordEmptyProjection(agentSessionID);
            return [];
        }

        const candidateActions = this.getTargetAgentActions(targetAgentID);
        const allowedActions = candidateActions.filter(action =>
            IsActionAllowedForDirectInvocation(action.Name, directConfig) &&
            (toolPolicy !== 'read-only' || IsReadOnlyAction(action))
        );

        const wireMap = this.BuildWireActionMap(allowedActions);
        if (agentSessionID) {
            this.sessionWireActionMaps.Set(agentSessionID, wireMap);
            if (directConfig) {
                this.sessionDirectConfigs.Set(agentSessionID, directConfig);
            }
        }
        this.targetWireActionMaps.Set(targetAgentID, wireMap);

        const tools: RealtimeToolDefinition[] = [];
        for (const [wireName, action] of wireMap.entries()) {
            tools.push(this.mapActionToToolDefinition(action, wireName));
        }
        return tools;
    }

    /** Records that a session projected no direct actions, so its relays run none. */
    private recordEmptyProjection(agentSessionID: string | undefined): void {
        if (agentSessionID) {
            this.sessionWireActionMaps.Set(agentSessionID, new Map<string, MJActionEntityExtended>());
        }
    }

    /** @deprecated Use {@link BuildDirectActionTools}. */
    public buildDirectActionTools(
        targetAgentID: string | undefined,
        effectiveConfig?: RealtimeCoAgentConfig,
        driverClass?: string,
        agentSessionID?: string
    ): RealtimeToolDefinition[] {
        return this.BuildDirectActionTools(targetAgentID, effectiveConfig, driverClass, agentSessionID);
    }

    /**
     * Maps an action entity and its metadata parameters to a RealtimeToolDefinition.
     *
     * @param action The action entity to map.
     * @param wireName Optional pre-sanitized wire name. If omitted, derives via {@link SanitizeWireToolName}.
     * @returns The constructed tool definition.
     */
    protected mapActionToToolDefinition(action: MJActionEntityExtended, wireName?: string): RealtimeToolDefinition {
        const rawParams: readonly MJActionParamEntity[] = (action.Params?.Items && action.Params.Items.length > 0)
            ? action.Params.Items
            : (ActionEngineServer.Instance.ActionParams ?? []).filter(p => UUIDsEqual(p.ActionID, action.ID));

        const inputParams = rawParams.filter(p => {
            const dir = (p.Type ?? 'Input').trim().toLowerCase();
            return dir === 'input' || dir === 'both';
        });

        const properties: Record<string, JSONObject> = {};
        const required: string[] = [];

        for (const p of inputParams) {
            let schemaType: string = 'string';
            if (p.IsArray) {
                schemaType = 'array';
            } else if (p.ValueType === 'Simple Object' || p.ValueType === 'BaseEntity Sub-Class') {
                schemaType = 'object';
            }
            const propSchema: JSONObject = {
                type: schemaType,
                ...(p.Description?.trim() ? { description: p.Description.trim() } : {})
            };
            if (p.IsArray) {
                const lowerName = p.Name.trim().toLowerCase();
                if (lowerName === 'operations' || lowerName === 'initialoperations') {
                    propSchema.items = {
                        type: 'object',
                        description: 'Single governed artifact tool invocation inside the array.',
                        properties: {
                            tool: {
                                type: 'string',
                                description: 'Exact artifact tool name, e.g. "write_cells", "insert_block_after", "add_slide".'
                            },
                            input: {
                                type: 'object',
                                description: 'JSON arguments object matching the selected tool\'s inputSchema.'
                            }
                        },
                        required: ['tool']
                    };
                } else if (p.ValueType === 'Simple Object' || p.ValueType === 'BaseEntity Sub-Class') {
                    propSchema.items = { type: 'object' };
                } else {
                    propSchema.items = { type: 'string' };
                }
            }
            properties[p.Name] = propSchema;
            if (p.IsRequired) {
                required.push(p.Name);
            }
        }

        const parametersSchema: JSONObject = {
            type: 'object',
            properties: properties as JSONObject,
            ...(required.length > 0 ? { required } : {})
        };

        return {
            Name: wireName ?? SanitizeWireToolName(action.Name),
            Description: action.Description || `Execute the ${action.Name} action.`,
            ParametersSchema: parametersSchema
        };
    }

    /**
     * Routes a non-target tool call by resolving the action through the wire map, checking the
     * direct-actions allowlist, and executing via `ActionEngineServer.Instance.RunAction` under a
     * configured timeout. If the tool is unrecognized, disallowed, or target resolution fails,
     * returns a structured "not available" result.
     *
     * When this service holds the session's start-time projection, only the projected actions may
     * run, whatever target the input names. When it holds none, the target agent's own metadata
     * decides: another process prepared the session, the entry was evicted or lost on a restart, or
     * the session was never started through this service (for example a row created through the
     * entity API). That fallback skips the driver-capability gate but is still limited to the
     * target's own direct-actions allowlist.
     *
     * @param call The non-target tool call.
     * @param input The optional relayed tool input context.
     * @param contextUser The calling user context.
     * @returns A {@link ToolExecutionResult} for the model's tool_response.
     */
    protected async executeNonTargetTool(
        call: RealtimeToolCall,
        input?: ExecuteRelayedToolInput,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<ToolExecutionResult> {
        if (!input?.TargetAgentID) {
            return { CallID: call.CallID, Success: false, Output: `Tool '${call.ToolName}' is not available in this voice session.` };
        }

        const relayGate = await IsRealtimeRelayBlockedByCapabilityEnvelope(input.AgentSessionID ? this.sessionConversationIds.Get(input.AgentSessionID) : undefined, input.ConversationID, contextUser, provider);
        if (relayGate.Blocked) {
            return { CallID: call.CallID, Success: false, Output: `Tool '${call.ToolName}' is restricted by ${relayGate.Reason}.` };
        }
        const target = this.resolveTargetAgent(input.TargetAgentID);
        if (!target) {
            return {
                CallID: call.CallID,
                Success: false,
                Output: `Target agent is not available to execute '${call.ToolName}'.`
            };
        }

        const projection = input?.AgentSessionID ? this.sessionWireActionMaps.Get(input.AgentSessionID) : undefined;
        const action = this.findWireAction(projection, call.ToolName)
            ?? this.findWireAction(this.BuildWireActionMap(this.getTargetAgentActions(target.ID)), call.ToolName);

        if (!action) {
            return {
                CallID: call.CallID,
                Success: false,
                Output: `Tool '${call.ToolName}' is not available to this agent.`
            };
        }

        const directConfig = input?.DirectActions
            ?? (input?.AgentSessionID ? this.sessionDirectConfigs.Get(input.AgentSessionID) : undefined)
            ?? GetDirectActionsConfig(this.resolveEffectiveConfig(target, undefined, target));

        if (!this.isInProjection(projection, action) || !IsActionAllowedForDirectInvocation(action.Name, directConfig)) {
            return {
                CallID: call.CallID,
                Success: false,
                Output: `Action '${action.Name}' is not enabled for direct voice invocation.`
            };
        }

        if (input?.ToolPolicy === 'read-only' && !IsReadOnlyAction(action)) {
            const sideEffect = ResolveActionSideEffectLevel(action);
            return {
                CallID: call.CallID,
                Success: false,
                Output: `Action '${action.Name}' is blocked (sideEffectLevel='${sideEffect}'): this realtime session is restricted to ToolPolicy 'read-only'.`,
            };
        }

        if (!contextUser) {
            return {
                CallID: call.CallID,
                Success: false,
                Output: `Execution of action '${action.Name}' refused: authenticated user context is required.`
            };
        }

        const timeoutMs = directConfig?.timeoutMs ?? 10_000;
        const executingUser = contextUser;

        try {
            const rawParams = this.parseActionParams(call.Arguments);
            const actionParams: ActionParam[] = Object.entries(rawParams).map(([name, value]) => ({
                Name: name,
                Value: value,
                Type: 'Input'
            }));

            const runParams: RunActionParamsWithProvider = new RunActionParams();
            runParams.Action = action;
            runParams.ContextUser = executingUser;
            runParams.Params = actionParams;
            runParams.Filters = [];
            runParams.Provider = provider;
            // The session's run scope and active skills, as BaseAgent stamps them on every action call in a run
            // (#5624). The arguments are model-written, so without them a Scoped Search here runs as a direct call
            // and searches whatever tenant and skill the model names.
            runParams.RunScope = this.directToolRunScope(input);
            runParams.Context = {
                AgentID: target.ID,
                AgentName: target.Name,
                ...(input.ParentRunID ? { AgentRunID: input.ParentRunID } : {}),
                ActiveSkillIDs: [...(input.ActiveSkillIDs ?? [])]
            };

            const controller = new AbortController();
            runParams.AbortSignal = controller.signal;
            let timerHandle: ReturnType<typeof setTimeout> | undefined;
            const timeoutPromise = new Promise<never>((_, reject) => {
                timerHandle = setTimeout(() => {
                    controller.abort();
                    reject(new Error(`Action '${action.Name}' execution timed out after ${timeoutMs}ms`));
                }, timeoutMs);
                timerHandle.unref?.();
            });

            const result = await Promise.race([
                AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(target.ID, () =>
                    ActionEngineServer.Instance.RunAgentAction(runParams, target.ID)
                ),
                timeoutPromise
            ]).finally(() => {
                if (timerHandle) {
                    clearTimeout(timerHandle);
                }
            });

            const outputText = result.Message || (result.Success ? 'Action completed successfully.' : 'Action failed.');
            const actionArtifacts = ExtractDirectActionArtifacts(action.Name, result.Success, result.Params);
            if (actionArtifacts?.length && input.AgentSessionID?.trim()) {
                this.RecordSessionArtifacts(input.AgentSessionID, actionArtifacts);
            }
            RealtimeSessionProvenanceRegistry.Instance.RecordDirectActionOutcomeProvenance(
                input.AgentSessionID,
                actionArtifacts,
                result.Success,
                rawParams,
                outputText,
                result.Params,
            );

            return {
                CallID: call.CallID,
                Success: result.Success,
                Output: outputText,
                ...(actionArtifacts ? { Artifacts: actionArtifacts } : {})
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
                CallID: call.CallID,
                Success: false,
                Output: `Action '${action.Name}' failed: ${message}`
            };
        }
    }

    /**
     * The `RunScope` a direct tool call carries: the session's ({@link ExecuteRelayedToolInput.RunScope}), copied so
     * an action cannot change what the next call sees, or an unscoped run's (every field null) when the session has
     * none. Never absent: an absent `RunScope` tells an action it is called outside any run.
     */
    private directToolRunScope(input: ExecuteRelayedToolInput): ActionRunScope {
        const scope = input.RunScope;
        if (!scope) {
            return { PrimaryScopeEntityName: null, PrimaryScopeRecordID: null, SecondaryScopes: null };
        }
        const secondary = scope.SecondaryScopes
            ? Object.fromEntries(Object.entries(scope.SecondaryScopes).map(([key, value]) => [key, Array.isArray(value) ? [...value] : value]))
            : null;
        return { ...scope, SecondaryScopes: secondary, ...(scope.SearchScopeIDs ? { SearchScopeIDs: [...scope.SearchScopeIDs] } : {}) };
    }

    /**
     * Finds the action a relayed tool name refers to: the exact wire name first, then a
     * case-insensitive match.
     */
    private findWireAction(
        wireMap: Map<string, MJActionEntityExtended> | undefined,
        toolName: string
    ): MJActionEntityExtended | undefined {
        if (!wireMap) {
            return undefined;
        }
        const exact = wireMap.get(toolName);
        if (exact) {
            return exact;
        }
        const wanted = toolName.trim().toLowerCase();
        for (const [wireName, action] of wireMap.entries()) {
            if (wireName.toLowerCase() === wanted) {
                return action;
            }
        }
        return undefined;
    }

    /**
     * True when the action is in the session's start-time projection, or when this service holds no
     * projection for the session (see {@link executeNonTargetTool} for when that happens).
     */
    private isInProjection(
        projection: Map<string, MJActionEntityExtended> | undefined,
        action: MJActionEntityExtended
    ): boolean {
        if (!projection) {
            return true;
        }
        for (const projected of projection.values()) {
            if (UUIDsEqual(projected.ID, action.ID)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Parses JSON arguments string into a key-value record of parameters.
     * Distinguishes "no arguments" (valid for zero-param action) from "unparseable JSON".
     *
     * @param argumentsJson The raw arguments string emitted by the model.
     * @returns The parsed arguments record.
     * @throws ToolArgumentsError with actionable message when arguments are present but unparseable.
     */
    protected parseActionParams(argumentsJson?: string): RealtimeJsonObject {
        if (!argumentsJson || argumentsJson.trim() === '') {
            return {};
        }
        let parsed: RealtimeJsonValue;
        try {
            parsed = JSON.parse(argumentsJson) as RealtimeJsonValue;
        } catch (err) {
            const syntaxMsg = err instanceof Error ? err.message : String(err);
            throw new ToolArgumentsError(`Unparseable JSON arguments: ${syntaxMsg}. Please provide valid JSON formatted arguments.`);
        }
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as RealtimeJsonObject;
        }
        throw new ToolArgumentsError(`Tool arguments must be a JSON object, but received ${Array.isArray(parsed) ? 'an array' : typeof parsed}. Please format arguments as a JSON object.`);
    }

    private parseDelegateRequestText(argumentsJson: string): string {
        return ParseRealtimeDelegateRequestText(argumentsJson);
    }

    private combineSignals(
        brokerSignal: AbortSignal,
        callerSignal?: AbortSignal
    ): { Signal: AbortSignal; Dispose: () => void } {
        return CombineRealtimeAbortSignals(brokerSignal, callerSignal);
    }

    /**
     * The message returned when no usable Realtime model can be resolved: what is missing and how to
     * supply it. The server log carries a line per skipped model naming each vendor and what it needed.
     *
     * @param credentialScope The session's credential scope (which key sources could have answered).
     * @returns The failure message.
     */
    private noModelMessage(credentialScope?: AICredentialScope): string {
        return (
            'No usable Realtime model could be resolved for the Realtime Co-Agent: no active vendor of an active ' +
            `model of AIModelType 'Realtime' has a usable key. ${RealtimeKeyFixHint(credentialScope)}`
        );
    }
}
