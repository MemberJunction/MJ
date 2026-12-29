import { BehaviorSubject, Observable, Subject, Subscription } from 'rxjs';
import { Metadata, IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine, type MJAIAgentChannelEntity, type MJAIAgentChannelEntity_IChannelUIConfig } from '@memberjunction/core-entities';
import { AddRealtimeUsageRecord, AIEngineBase, HasRealtimeUsage, type RealtimeUsageRecord } from '@memberjunction/ai-engine-base';
import { GraphQLDataProvider, GraphQLRealtimeSessionClient } from '@memberjunction/graphql-dataprovider';
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';
import {
  ClientRealtimeSessionConfig,
  DEFAULT_REALTIME_AUDIO_TRACKS,
  IsRealtimeOutputMode,
  JSONObject,
  JSONValue,
  MinRealtimeOutputMode,
  ParseRealtimeAvatarStatus,
  ParseRealtimeClientTransport,
  RealtimeToolDefinition,
  RealtimeTrackDescriptor,
  RealtimeTrackDirection,
  type RealtimeContextNoteOptions,
  type RealtimeListenOnlyOptions,
  type RealtimeOutputMode,
} from '@memberjunction/ai';
import {
  AppContextSnapshot,
  CompareExposure,
  DeclaresNativeTools,
  IsIdentityVerifiedEventPayload,
  IsRealtimeToolPolicy,
  MinRealtimeToolPolicy,
  NormalizeChannelKey,
  NormalizeRealtimeHostNarrowing,
  ParseRealtimeSessionClientPolicy,
  RECORDING_TERMINAL_MAX_BYTES,
  ResolveClientTools,
  SelectNativeChannelTools,
  UserExposureReason,
  type ClientToolMetadata,
  type IdentityVerifiedEventPayload,
  type RealtimeChannelExposure,
  type RealtimeChannelScopeResult,
  type RealtimeChannelVerb,
  type RealtimeHostChannelNarrowing,
  type RealtimeHostNarrowing,
  type RealtimeSessionClientTools,
  type RealtimeToolPolicy,
  type ResolvedRealtimeChannel
} from '@memberjunction/ai-core-plus';
import {
  BaseRealtimeClient,
  type ILocalMediaController,
  type LocalMediaFailure,
  type LocalMediaState,
  LoadAssemblyAIRealtimeClient,
  LoadAssemblyAIVoiceRealtimeClient,
  LoadElevenLabsRealtimeClient,
  LoadElevenRealtimeClient,
  LoadGeminiEnterpriseRealtimeClient,
  LoadGeminiRealtimeClient,
  LoadHuggingFaceRealtimeClient,
  LoadOpenAIRealtimeClient,
  LoadxAIRealtimeClient,
  RealtimeAudioActivity,
  RealtimeClientError,
  RealtimeClientState,
  RealtimeClientToolCall,
  RealtimeClientTranscript,
  RealtimeClientUsage,
  type RealtimeClientTokenRefreshOptions,
  type RefreshedRealtimeClientCredential,
  type RealtimeClientTimingFields,
  VideoSourceArbiter,
  type DisplayCaptureOptions,
  type MediaVideoSource,
  REQUESTED_TRACKS_SESSION_KEY
} from '@memberjunction/ai-realtime-client';
import { DefaultRealtimeSessionLauncher, HasClientCredential, IsUnsupportedGraphQLExtension, type IRealtimeSessionLauncher } from './session-launcher';
import { RequestsAgentVideo, ResolveAvatarNotice, type RealtimeAvatarNotice } from './avatar-notice';
import { ClientSessionDeadline, type SessionDeadlineOptions } from './client-session-deadline';
import {
  RealtimeCaptures,
  REALTIME_CAPTURES_OFF,
  REALTIME_CAPTURE_OFFERS_NONE,
  type RealtimeCaptureAdmission,
  type RealtimeCaptureOffers,
  type RealtimeCaptureKind,
  type RealtimeCaptureState,
  type RealtimeCaptureStates,
  type RealtimeFrameSamplerFactory,
} from './realtime-captures';
import { SessionCaptureCapabilities, type SessionVideoSource } from './capture-capabilities';
import { REALTIME_MICROPHONE_NONE, ReadMicrophoneState, SameMicrophoneState, type RealtimeMicrophoneState } from './realtime-microphone';
import { RealtimeSessionEventHub, type IRealtimeSessionEventSource, type RealtimeSessionStreamEvent } from './session-event-hub';
import { BuildNarrationInstructions } from '../narration/narration-template';
import { ParseDelegationResultJson, ParsedDelegationArtifact, FormatToolName } from './delegation-result-parser';
import { BaseRealtimeChannelClient, ChannelVideoSourceID, RealtimeChannelContext } from '../channels/base-realtime-channel-client';
import { DEFAULT_CHANNEL_SURFACE_PLACEMENT, ReadChannelSurfacePlacement, type ChannelSurfacePlacement } from '../channels/channel-surface-placement';
import { IRealtimeMediaHost, IRealtimeSessionRecorder } from '../hosts/IRealtimeMediaHost';
import { CHANNEL_OPEN_ACTION, ChannelActionDispatcher, type DispatchableChannel } from '../channels/channel-action-dispatcher';
import { BuildChannelCatalogNote, type ChannelCatalogEntry, type UnavailableChannelEntry } from '../channels/channel-catalog-note';
import type { RealtimeContextActionRequest, RealtimeContextActionResult } from '../channels/channel-contract-types';
import { AppClientToolRegistry, DEFAULT_APP_TOOL_OWNER, type AppClientToolRegistration } from './app-client-tool-registry';
import { UserSettingsExposurePreferences, type IChannelExposurePreferences } from './channel-exposure-preferences';
import {
  BuildChannelCandidate,
  FindPreparedChannel,
  MergeToolMetadata,
  PreparedChannelsShowAgentVideo,
  ReconcileChannelsWithPolicy,
  ResolveLocalChannelScope,
  ToolsByChannelKey,
  type PreparedChannel,
  type RealtimeHostChannelDeclaration,
  type RealtimeSessionStartOptions
} from './channel-session-scope';
import { RecordingShardQueue } from './RecordingShardQueue';
import { RecordingShardWindow, type RecordingShard } from './RecordingShardWindow';
import { CreateRecordingShardStore, type IRecordingShardStore } from './RecordingShardStore';
import type { IRecordingTransport } from './RecordingTransport';
import { CreateSessionCloseBeaconForProvider, type ISessionCloseBeacon } from './SessionCloseBeacon';
import { CreateRecordingTransportForProvider, DeleteStoredRecordingShard, DrainStoredRecordingShardsOnce, MAX_DRAINED_SHARDS_PER_LOAD, type RecordingShardDrainPass } from './RecordingShardDrain';
import { ListenOnlyTurnCoordinator, type ListenOnlyTurnTriggerReason } from './listen-only-turn-coordinator';
import {
  CreateSilentFallbackMediaStream,
  type INotetakerAudioTap,
  type NotetakerActiveSpeaker,
  type NotetakerSpeakerActivityEvent,
  type NotetakerSpeakerRole,
} from './notetaker-audio-tap';

/** 400 ms debounce prevents flooding `[speaker-turn]` context notes during rapid call crosstalk. */
const SPEAKER_TURN_NOTE_DEBOUNCE_MS = 400;

/** Owner key for L0 session-lifecycle tools built into {@link RealtimeSessionRuntime}. */
const RUNTIME_SESSION_TOOLS_OWNER = 'realtime.session-runtime';
const END_VOICE_CALL_TOOL = 'EndVoiceCall';
const STOP_SCREEN_SHARE_TOOL = 'StopScreenShare';
const STOP_CAMERA_TOOL = 'StopCamera';
/** Brief audio tail after speaking transitions back to listening before hanging up. */
const END_CALL_DRAIN_GRACE_MS = 350;
/** Bounded fallback timeout so EndVoiceCall never hangs if no speech event arrives. */
const END_CALL_MAX_WAIT_MS = 4_500;
/** Poll interval while waiting for local audio playout buffer to finish draining before hang-up. */
const END_CALL_AUDIO_POLL_MS = 100;

/**
 * How long teardown waits for the server to acknowledge the recording's terminal request, measured
 * from after `CloseAgentSession`. The terminal is `keepalive`, so it completes even if the page goes
 * away; the wait only keeps `SavingRecording$` (and so a host's "don't close yet" guard) up while the
 * server has not confirmed. Bounded so a dead server can never hold the End of a call hostage —
 * unacknowledged shards stay in the local store and the server janitor assembles what arrived.
 */
export const RECORDING_TERMINAL_ACK_TIMEOUT_MS = 3000;

/**
 * How long teardown waits for the recorder to stop and flush its encoder. `Stop()` runs BEFORE
 * `CloseAgentSession`, so a wedged encoder must not be able to hold the End of a call (and the
 * server session) open; past this the recording ends at the packets already encoded.
 */
export const RECORDER_STOP_TIMEOUT_MS = 2000;


function describeRecordingFailure(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

/**
 * The shard pipeline of ONE recording. Created when recording starts and captured by value by every
 * async step, so a flush or upload still running when the next session starts keeps using its own
 * session id, window and queue instead of reading the runtime's current ones.
 */
interface RecordingShardPipeline {
  SessionID: string;
  /** The signed-in user who started the call; every stored shard carries it (see `PendingRecordingShard.UserID`). */
  UserID: string | null;
  Window: RecordingShardWindow;
  Queue: RecordingShardQueue;
  /** Null when the provider has no REST configuration: shards are then only kept in the store. */
  Transport: IRecordingTransport | null;
  /** Shards sealed by a periodic flush while their IndexedDB store write is still in flight. */
  PendingStore: Map<number, { Shard: RecordingShard; Stored: Promise<void> }>;
  /** Most recent in-flight or acknowledged `final: true` terminal request and the `LastSealedIndex` it covered. */
  FinalTerminal?: { LastSealedIndex: number; Acked: Promise<boolean> };
}

/** Options of {@link RealtimeSessionRuntime.SendPageHideSignals}. */
export interface PageHideSignalOptions {
  /** The `pagehide` event's `persisted` flag: true when the page enters the back/forward cache and may come back. */
  Persisted: boolean;
}

/** Options of {@link RealtimeSessionRuntime.SendRecordingTerminal}. */
export interface RecordingTerminalOptions {
  /**
   * False when the call may continue — the host's `visibilitychange → hidden` handler. The server then
   * stamps the counts but assembles only after its grace period, so switching tabs does not rewrite the
   * recording each time. Defaults to true (`pagehide`: the page is going away).
   */
  Final?: boolean;
}

/** A terminal request that teardown started before closing the session and awaits after it. */
interface PendingRecordingTerminal {
  Pipeline: RecordingShardPipeline;
  /** Resolves true on a server ack; never rejects. */
  Acked: Promise<boolean>;
}

/**
 * `MJ: User Settings` key for the per-user "record this voice call" consent toggle. Stored as
 * the literal string `'true'`/`'false'` (read with `=== 'true'`), cross-device via
 * {@link UserInfoEngine}. The pre-call picker writes it; the session service reads it as the
 * default when the caller doesn't pass an explicit consent value.
 */
export const REALTIME_RECORDING_CONSENT_KEY = 'mj.realtimeVoice.recordingConsent.v1';

/**
 * Relays usage onto the co-agent prompt run: token deltas, and the per-modality detail blocks as a
 * JSON record (sent only when there are any; see `RelayRealtimeUsage` in MJServer).
 */
const RELAY_REALTIME_USAGE_MUTATION = `
  mutation RelayRealtimeUsage($agentSessionId: String!, $inputTokens: Int!, $outputTokens: Int!, $usageDetailsJson: String) {
    RelayRealtimeUsage(agentSessionId: $agentSessionId, inputTokens: $inputTokens, outputTokens: $outputTokens, usageDetailsJson: $usageDetailsJson)
  }
`;

// Tree-shaking prevention: the OpenAI client is resolved dynamically through the
// ClassFactory (by the server-reported Provider key), so this static call is what keeps
// its @RegisterClass side effect from being eliminated by the bundler.
// NOTE: the interactive-channel plugins (resolved dynamically from the `MJ: AI Agent
// Channels` registry by ClientPluginClass key) get the same treatment, but their Load
// calls live in `conversations.module.ts` — plugins carry Angular surface COMPONENTS,
// and this service stays component-free (it must stay importable in plain-node tests).
LoadOpenAIRealtimeClient();
LoadGeminiRealtimeClient();
LoadGeminiEnterpriseRealtimeClient();
LoadElevenLabsRealtimeClient();
LoadAssemblyAIRealtimeClient();
LoadAssemblyAIVoiceRealtimeClient();
LoadxAIRealtimeClient();
LoadElevenRealtimeClient();
LoadHuggingFaceRealtimeClient();

/**
 * Connection / turn state for a real-time voice session, surfaced to the UI overlay.
 * - `connecting`  — negotiating the session + provider handshake
 * - `listening`   — connected, mic open, waiting for / hearing the user
 * - `speaking`    — the agent is producing audio
 * - `thinking`    — the agent delegated work (tool call) and is waiting on a result
 * - `error`       — a fatal error occurred; the session is no longer usable
 * - `closed`      — the session has been torn down
 */
export type RealtimeConnectionState =
  | 'connecting'
  | 'listening'
  | 'speaking'
  | 'thinking'
  | 'error'
  | 'closed';

/** A single caption line (one side of the conversation) shown in the live-captions list. */
export interface RealtimeCaption {
  Role: 'User' | 'Assistant';
  Text: string;
}

/**
 * A delegated-run progress update surfaced to the UI, emitted on {@link RealtimeSessionRuntime.DelegationProgress$}.
 * These originate server-side during an `invoke-target-agent` delegation (e.g. while Sage works) and let a
 * future overlay render a "working" card while the realtime model narrates the same progress aloud.
 */
export interface RealtimeDelegationProgress {
  /** The tool/agent call this progress belongs to. */
  CallID: string;
  /** The raw tool name when this progress represents a direct action (e.g. `File_Storage_List_Objects`). */
  ToolName?: string;
  /** The delegation phase: `prompt_execution` | `action_execution` | `subagent_execution` | `decision_processing` | `direct_action`. */
  Step: string;
  /** Human-readable progress message. */
  Message: string;
  /** Optional completion percentage (0–100) when the server can estimate it. */
  Percentage?: number;
}

/**
 * The terminal result of a delegated tool call, emitted on {@link RealtimeSessionRuntime.DelegationResult$}
 * when the delegation finishes so the overlay can flip the "working" card into a result card with real
 * content + provenance.
 */
export interface RealtimeDelegationResult {
  /** The tool/agent call this result belongs to. */
  CallID: string;
  /** The raw tool name when this result represents a direct action. */
  ToolName?: string;
  /** Whether the delegated work succeeded. */
  Success: boolean;
  /** The result text — the agent's output, or an error message on failure. */
  Output: string;
  /**
   * ID of the delegated agent run (`MJ: AI Agent Runs`) when the server reported one
   * (`runId` in the tool ResultJson). Powers the overlay's gear-gated "Open run" dev link.
   */
  RunID?: string;
  /**
   * Artifacts the delegated run produced, when the server reported any (`artifacts` in the
   * tool ResultJson). The overlay's tabbed surface panel auto-opens one artifact tab per
   * entry and focuses the newest on arrival.
   */
  Artifacts?: ParsedDelegationArtifact[];
}

/**
 * Handler for a CLIENT-EXECUTED UI tool (e.g. the live whiteboard's `Whiteboard_*` surface),
 * registered via {@link RealtimeSessionRuntime.RegisterClientToolHandler}. Receives the tool name +
 * raw arguments JSON from the realtime model and returns the result JSON string fed back as the
 * `tool_response`. May be sync or async; thrown errors are wrapped into a
 * `{ success: false, error }` payload by the service so the model can narrate the failure.
 */
export type RealtimeClientToolHandler = (toolName: string, argsJson: string) => string | Promise<string>;

/**
 * A channel's request to enter / leave the FOCUS layout, emitted on
 * {@link RealtimeSessionRuntime.ChannelFocus$} when a plugin calls its context's
 * `SetFocusMode`. The overlay shell subscribes: it collapses/restores the main call column
 * and remembers which channel holds focus (so the floating pill's "exit" can be routed
 * back via {@link BaseRealtimeChannelClient.RequestFocusExit}).
 */
export interface RealtimeChannelFocusEvent {
  /** The channel plugin requesting the layout change. */
  Channel: BaseRealtimeChannelClient;
  /** `true` to enter focus mode (surface owns the screen), `false` to leave it. */
  Focused: boolean;
}

/**
 * The narrow projection of an `MJ: AI Agent Channels` registry row the service reads at session
 * start from {@link AIEngineBase}'s cached `AgentChannels`. Inactive rows are kept: `IsActive = false`
 * is the master kill switch, and the scope decision has to see it to honor it.
 */
interface RealtimeChannelDefinitionRow {
  ID: string;
  Name: string;
  ClientPluginClass: string;
  IsActive: boolean;
  /** Where the channel's surface shows and may move, from the row's `UIConfig`. */
  SurfacePlacement: ChannelSurfacePlacement;
}

/**
 * A registry row's surface placement. A row whose `UIConfig` is not valid JSON places its surface as a row without one
 * does, so one bad row never costs the session its other channels.
 */
function readRowSurfacePlacement(row: MJAIAgentChannelEntity): ChannelSurfacePlacement {
  try {
    return ReadChannelSurfacePlacement(row.UIConfigObject);
  } catch {
    console.warn(`[RealtimeSession] Channel '${row.Name}' has a UIConfig that is not valid JSON; its surface starts on its tab.`);
    return DEFAULT_CHANNEL_SURFACE_PLACEMENT;
  }
}

/** The same, for a row read over GraphQL, whose `UIConfig` arrives as the column's JSON text. */
function readUIConfigTextSurfacePlacement(name: string, uiConfig: string | null | undefined): ChannelSurfacePlacement {
  if (!uiConfig) {
    return ReadChannelSurfacePlacement(null);
  }
  try {
    return ReadChannelSurfacePlacement(JSON.parse(uiConfig) as MJAIAgentChannelEntity_IChannelUIConfig);
  } catch {
    console.warn(`[RealtimeSession] Channel '${name}' has a UIConfig that is not valid JSON; its surface starts on its tab.`);
    return DEFAULT_CHANNEL_SURFACE_PLACEMENT;
  }
}

/** A registry row as the connect-only path's dynamic view returns it. */
type ChannelRegistryViewRow = Pick<RealtimeChannelDefinitionRow, 'ID' | 'Name' | 'ClientPluginClass'> & { IsActive?: boolean; UIConfig?: string | null };

/**
 * One EPHEMERAL spoken narration of delegated-run progress, emitted on
 * {@link RealtimeSessionRuntime.DelegationNarration$}. These are the interim "here's what's
 * happening" utterances the realtime model speaks while a delegation runs. By product
 * decision they are NOT captions and NOT persisted as ConversationDetails — they exist
 * only as a live note in the overlay, replaced by each newer narration.
 */
export interface RealtimeDelegationNarration {
  /** The narration transcript text. */
  Text: string;
}

/**
 * Converts a {@link RealtimeTrackDescriptor} to its JSON form for the session-config bag.
 *
 * Every field's VALUE is already JSON-safe; the interface simply is not assignable to `JSONValue`
 * because it declares no index signature and `UsageBasis` is `readonly`. Written out field by field
 * rather than asserted, so adding a descriptor field is a compile error here instead of a field that
 * silently stops reaching the driver.
 */
function trackDescriptorToJSON(track: RealtimeTrackDescriptor): JSONObject {
  const json: JSONObject = { Modality: track.Modality, Direction: track.Direction };
  if (track.Encoding !== undefined) {
    json['Encoding'] = track.Encoding;
  }
  if (track.Rate !== undefined) {
    json['Rate'] = track.Rate;
  }
  if (track.UsageBasis !== undefined) {
    json['UsageBasis'] = [...track.UsageBasis];
  }
  if (track.RequiresConsent !== undefined) {
    json['RequiresConsent'] = track.RequiresConsent;
  }
  return json;
}

/**
 * Reads the `Direction:Modality` dedupe key off an already-JSON track entry, or `null` when the
 * entry is not a track-shaped object. Used for tracks the mint supplied, which arrive as raw JSON.
 */
function trackKeyFromJSON(raw: JSONValue): string | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const direction = raw['Direction'];
  const modality = raw['Modality'];
  if (typeof direction !== 'string' || typeof modality !== 'string') {
    return null;
  }
  return `${direction}:${modality}`;
}

/** A surface client tool handler's result that reports its own failure. */
interface FailedClientToolHandlerResult {
  Success: false;
  ErrorMessage?: unknown;
  Error?: unknown;
}

/** Whether a surface client tool handler's result is an object whose `Success` is `false`. */
function reportsFailure(result: unknown): result is FailedClientToolHandlerResult {
  return typeof result === 'object' && result !== null && 'Success' in result && result.Success === false;
}

/** The failed result's `ErrorMessage` (or `Error`) when it is non-blank text, else `'Tool failed'`. */
function failureMessage(result: FailedClientToolHandlerResult): string {
  const primary = result.ErrorMessage;
  if (typeof primary === 'string' && primary.trim()) {
    return primary;
  }
  const fallback = result.Error;
  return typeof fallback === 'string' && fallback.trim() ? fallback : 'Tool failed';
}

/**
 * The `DOMException` name for each way the controller can fail to start the microphone, so a host that
 * tells a denied microphone apart (`error.name === 'NotAllowedError'`) works the same with or without one.
 */
const MICROPHONE_ERROR_NAMES: Record<LocalMediaFailure, string> = {
  denied: 'NotAllowedError',
  'not-found': 'NotFoundError',
  'in-use': 'NotReadableError',
  unsupported: 'NotSupportedError',
  error: 'Error',
};

/** What the user is told when the call's policy refuses a capture. */
const CAPTURE_WORDING: Record<RealtimeCaptureKind, { NotInCall: string; NotAllowed: string }> = {
  camera: { NotInCall: 'The camera is not part of this call.', NotAllowed: 'This call cannot show the agent your camera' },
  screen: { NotInCall: 'Screen sharing is not part of this call.', NotAllowed: 'This call cannot show the agent your screen' },
};

/** The error a failed microphone start reports, named as `getUserMedia` would have named it. */
function microphoneStartError(reason: LocalMediaFailure, message: string): Error {
  const error = new Error(message);
  error.name = MICROPHONE_ERROR_NAMES[reason];
  return error;
}

/** Per-start local media controller binding. */
interface LocalMediaBinding {
  Controller: ILocalMediaController;
  Subscription: Subscription | null;
  CurrentStream: MediaStream | null;
  Disposed: boolean;
}

/** Per-start external audio tap binding. */
interface ExternalAudioTapBinding {
  Tap: INotetakerAudioTap;
  Unsubscribers: Array<() => void>;
  Disposed: boolean;
}

/** Resources owned by a single session start attempt. */
interface StartOwnedResources {
  LocalMedia: LocalMediaBinding | null;
  LocalStream: MediaStream | null;
  ExternalAudioTap: ExternalAudioTapBinding | null;
}

/** The microphone a session start opened, or why it could not. */
type OpenedMicrophone =
  | { Stream: MediaStream; Error: null; LocalMedia: LocalMediaBinding | null }
  | { Stream: null; Error: Error; LocalMedia: LocalMediaBinding | null };

/**
 * One start's opening of the host's microphone, from asking for it until {@link IRealtimeMediaHost.ReleaseMicrophone}
 * hands it back. `Opening` stays true until the opening returns, whether it opened the microphone or failed.
 */
interface MicrophoneLease {
  Opening: boolean;
  Released: boolean;
  UsesExternalTap: boolean;
}

/** A microphone opening started ahead of the session's mint, with the lease its start holds. */
interface PreopenedMicrophone {
  Lease: MicrophoneLease;
  Promise: Promise<OpenedMicrophone>;
}

/**
 * One thought/reasoning narration emitted on {@link RealtimeSessionRuntime.ThoughtNarration$}.
 * Distinct from spoken progress narrations: thought summaries are authored by reasoning models
 * (e.g. Gemini 3.8 Live Extended Thinking) and are NOT spoken aloud.
 */
export interface RealtimeThoughtNarration {
  /** Correlating call ID if associated with a delegation/turn; otherwise generated or empty. */
  CallID?: string;
  /** The model's thought / reasoning text. */
  Text: string;
  /** Whether this emission represents the complete finalized thought turn. */
  IsFinal?: boolean;
}

/**
 * Raw shape of the JSON `message` the server publishes on the push-status topic during a delegated run.
 * We filter on `resolver` + `type` before correlating by `agentSessionID`; normal agent runs publish
 * other shapes on the same topic and are ignored.
 */
interface RealtimeDelegationProgressPayload {
  resolver: string;
  type: string;
  agentSessionID: string;
  callID: string;
  step: string;
  message: string;
  percentage?: number;
}

/**
 * Raw shape of the JSON `message` the server publishes on the push-status topic for each live Remote
 * Browser screencast frame (mirrors {@link RealtimeDelegationProgressPayload}, distinguished by
 * `resolver` + `type`). Routed to the active Remote Browser channel plugin — never narrated.
 */
interface RemoteBrowserScreencastPayload {
  type: 'RemoteBrowserScreencastFrame';
  agentSessionID: string;
  dataBase64: string;
  width: number;
  height: number;
  seq: number;
  /**
   * The browser's URL when the frame was captured (#3496). Optional: a server older than that change
   * omits it, and the channel then behaves exactly as it did before rather than reading `undefined`
   * as "the page has no URL".
   */
  currentUrl?: string | null;
}

/**
 * Raw shape of the JSON `message` the server publishes on the push-status topic for each live Remote
 * Browser tab-audio chunk (mirrors {@link RemoteBrowserScreencastPayload}, distinguished by `type`).
 * Routed to the active Remote Browser channel plugin's audio player — never narrated.
 */
interface RemoteBrowserAudioChunkPayload {
  type: 'RemoteBrowserAudioChunk';
  agentSessionID: string;
  dataBase64: string;
  codec: string;
  sampleRate: number;
  channels: number;
  seq: number;
}

/**
 * One initial background context note emitted by a server-side channel plugin during session start
 * (e.g. `MediaChannelServer`'s `[media-library]` kit manifest), carrying its emitting channel and
 * reconnect-memory retention options across the wire.
 */
export interface RealtimeInitialContextNote {
  /** The server channel that emitted this startup note (e.g. `'Media'`). */
  ChannelName: string;
  /** The formatted context note text to deliver via {@link RealtimeSessionRuntime.SendContextNote}. */
  Text: string;
  /**
   * `true` when the emitting channel is server-only (no `ClientPluginClass` on its registry row);
   * `false`/absent when it pairs with a browser plugin and requires that channel to be active or
   * advertised in this session before delivery.
   */
  IsServerOnly?: boolean | null;
  /** Optional replaceable reconnect-memory bucket key (`RealtimeContextNoteOptions.StateKey`). */
  StateKey?: string | null;
  /** Optional transient live-wire flag (`RealtimeContextNoteOptions.Ephemeral`). */
  Ephemeral?: boolean | null;
  /** Optional full-state reconnect-memory text (`RealtimeContextNoteOptions.MemoryText`). */
  MemoryText?: string | null;
}

/**
 * Result shape returned by the `StartRealtimeClientSession` server mutation.
 * The browser uses these values to open a client-direct realtime session.
 *
 * Exported because a host may mint the session ITSELF (its own mutation, carrying
 * server-side context the stock mutation cannot express) and then hand the result to
 * {@link RealtimeSessionRuntime.StartRealtimeSessionFromResult} to run it — this is the
 * contract that path is written against.
 */
export interface StartRealtimeClientSessionResult {
  AgentSessionId: string;
  ConversationId: string | null;
  Provider: string;
  Model: string;
  /** The provider credential the client driver presents. Empty on a relay session, which has {@link RelayUrl} instead. */
  EphemeralToken: string;
  ExpiresAt: string;
  /** JSON.stringify of the provider session config (instructions + tools) to apply at connect. */
  SessionConfigJson: string;
  /** Display name of the realtime model the session uses (e.g. "GPT Realtime 2"). Null when unknown. */
  ModelName: string | null;
  /**
   * DB-driven progress-narration instruction template (contains a `{{ progressMessage }}`
   * placeholder). Null when the deployment hasn't synced the narration prompt — the client
   * falls back to its built-in wording.
   */
  NarrationInstructionsTemplate: string | null;
  /**
   * OPTIONAL — DB-driven desktop-control session note (`Realtime Co-Agent - Desktop Control Note`).
   * Absent or null when talking to an older server or an unsynced deployment — Electron desktop
   * clients fall back to their concise built-in note.
   */
  DesktopControlNoteTemplate?: string | null;
  /**
   * JSON map of the PRIOR session's saved channel states keyed by channel name (present only
   * when the start carried `lastSessionId` and the prior session — owned by the same user —
   * had saved states). Applied to the matching channel plugins via
   * {@link BaseRealtimeChannelClient.RestoreState} so e.g. the whiteboard resumes where the
   * last session left off.
   */
  PriorChannelStatesJson: string | null;
  /**
   * OPTIONAL — the server's resolved `RealtimeSessionClientPolicy` (from `@memberjunction/ai-core-plus`) as JSON: which of the channel
   * candidates the client reported at mint are in this session (agent/app scoping and the registry's
   * kill switch already applied), their resolved display and config, and the app/static client-tool
   * tiers. Absent from a server that predates channel scoping and from a host that mints through its
   * own proxy; the runtime then resolves the scope locally from code defaults and host declarations.
   */
  ClientPolicyJson?: string | null;
  /**
   * OPTIONAL — the session's live-avatar status (`RealtimeAvatarStatus` from `@memberjunction/ai`) as JSON: whether the
   * voiced agent asked for an avatar, whether the model renders it, and why not. The runtime reads it after connecting
   * to publish {@link RealtimeSessionRuntime.AvatarNotice$}. Absent from a server that predates it, when the agent asked
   * for no avatar, and from a host that mints for itself and does not pass it on; the call then shows no notice.
   */
  AvatarStatusJson?: string | null;
  /**
   * OPTIONAL — how the browser reaches the provider: `'direct'` or `'relay'` (`RealtimeClientTransport` from
   * `@memberjunction/ai`). Absent, null or unknown means direct: a direct session, or a server that predates it.
   */
  Transport?: string | null;
  /**
   * OPTIONAL — where a relay session's client driver connects (MJAPI's realtime relay). It carries the session's ticket,
   * so it is a credential: never log it. A host that mints for itself must pass it on for a relay session.
   */
  RelayUrl?: string | null;
  /**
   * OPTIONAL — the catalog timing the server resolved for this session (`ModelConfiguration.Realtime` on the model and
   * model-vendor rows, narrowed to the driver's provider ceiling; `TrustNativeResumption` forced `false` for zero data
   * retention). The runtime hands them to the client driver on the typed `ClientRealtimeSessionConfig` fields, because
   * the server deliberately keeps them out of `SessionConfigJson`. Absent or null from a server that predates them and
   * from a host that mints for itself and does not pass them on; the driver then uses its own defaults.
   */
  ConnectionMaxSeconds?: number | null;
  SessionMaxSeconds?: number | null;
  ReconnectBufferSeconds?: number | null;
  TrustNativeResumption?: boolean | null;
  /** OPTIONAL — server-resolved output modality (`'audio-and-text'` or `'listen-only'`). */
  OutputMode?: string | null;
  /** OPTIONAL — server-resolved tool policy ceiling (`'full'` or `'read-only'`). */
  ToolPolicy?: string | null;
  /**
   * OPTIONAL — initial background context notes emitted by server-side channel plugins during
   * session start (e.g. `MediaChannelServer`'s `[media-library]` kit manifest), preserving each
   * note's emitting channel and retention options (`StateKey`, `Ephemeral`, `MemoryText`). Delivered
   * via {@link RealtimeSessionRuntime.SendContextNote} once the live control channel opens.
   */
  InitialContextNotes?: RealtimeInitialContextNote[] | null;
}

/** The fields of a mint or refresh result that carry the session's catalog timing (see {@link StartRealtimeClientSessionResult}). */
type RealtimeTimingResultFields = Pick<
  StartRealtimeClientSessionResult,
  'ConnectionMaxSeconds' | 'SessionMaxSeconds' | 'ReconnectBufferSeconds' | 'TrustNativeResumption'
>;

/**
 * The timing fields a mint or refresh result carries, as `ClientRealtimeSessionConfig` fields. GraphQL answers an unset
 * nullable field with `null`; those are left out so the client driver keeps its own value.
 */
function timingFieldsOf(result: RealtimeTimingResultFields): RealtimeClientTimingFields {
  return {
    ...(result.ConnectionMaxSeconds != null ? { ConnectionMaxSeconds: result.ConnectionMaxSeconds } : {}),
    ...(result.SessionMaxSeconds != null ? { SessionMaxSeconds: result.SessionMaxSeconds } : {}),
    ...(result.ReconnectBufferSeconds != null ? { ReconnectBufferSeconds: result.ReconnectBufferSeconds } : {}),
    ...(result.TrustNativeResumption != null ? { TrustNativeResumption: result.TrustNativeResumption } : {}),
  };
}

/**
 * Host-supplied inputs that accompany an already-minted session on
 * {@link RealtimeSessionRuntime.StartRealtimeSessionFromResult} — the values the RUN half needs
 * that a {@link StartRealtimeClientSessionResult} cannot carry. Every field is optional and
 * mirrors the same-named {@link RealtimeSessionRuntime.StartRealtimeSession} parameter, defaults
 * included: omit one and the session behaves exactly as the all-in-one entry point does when that
 * parameter is omitted.
 */
export interface RealtimeSessionRunOptions {
  /**
   * The conversation the host asked its OWN mint for, or null/omitted when it asked the server to
   * create one. Only the ORIGINAL request tells the two apart: a null here plus a
   * `ConversationId` on the result means the server created that conversation for this session,
   * which the host is told about via {@link RealtimeSessionRuntime.SessionCreatedConversationId}.
   */
  readonly conversationId?: string | null;
  /**
   * Display name of the target agent, surfaced on {@link RealtimeSessionRuntime.AgentName$} so any
   * host can render it without re-resolving. Omitted ⇒ the previous name stands.
   */
  readonly agentName?: string | null;
  /**
   * EXPLICIT "record this call" consent for THIS session. Omitted/`null` ⇒ the per-user persisted
   * preference (`mj.realtimeVoice.recordingConsent.v1`) is read as the default; `false` never
   * records. The host is responsible for reporting its own choice to its own mint.
   */
  readonly recordingConsent?: boolean | null;
  /**
   * The application the session runs in. Stored so the live ClientContextChannel can stream
   * subsequent context deltas under it. Omitted ⇒ no app layer (the pre-app behavior).
   */
  readonly applicationId?: string | null;
  /**
   * Live app-context snapshot. Omitted/`null` ⇒ the snapshot the host has already pushed via
   * {@link RealtimeSessionRuntime.UpdateAppContext} stands (never clobber a good value with null).
   */
  readonly appContext?: AppContextSnapshot | null;
  /** Optional external audio tap; when supplied, skips acquiring the local microphone. */
  readonly externalAudioTap?: INotetakerAudioTap | null;
  /** Desired output modality (`'audio-and-text'` or `'listen-only'`). */
  readonly outputMode?: RealtimeOutputMode;
  /** Listen-only turn-cadence options when running in `'listen-only'` mode. */
  readonly listenOnly?: RealtimeListenOnlyOptions;
  /** Optional host narrowing constraints applied monotonically on the client side as well. */
  readonly hostNarrowing?: RealtimeHostNarrowing;
}

/**
 * Why a call ended, as the runtime reports it on `SessionEnded$`: `'explicit'` when the host or user ended it,
 * `'error'` when the runtime ended it over a failure, `'deadline'` when it ended because the session deadline was
 * reached (the runtime's own auto-end, or a host's `EndRealtimeSession('deadline')`).
 */
export type SessionEndReason = 'explicit' | 'error' | 'deadline';

/**
 * The `CloseReason` values a client may stamp on its own session row; the others belong to the server. `TimeLimit`
 * is a claim the server verifies against the session's stored deadline (and downgrades to `Explicit` when it does
 * not hold).
 */
export type ClientCloseReason = 'Explicit' | 'Error' | 'TimeLimit';

/** The one mapping from how a call ended to the `CloseReason` the client claims for its row; a new end reason is a compile error here. */
const CLOSE_REASON_BY_END: Readonly<Record<SessionEndReason, ClientCloseReason>> = {
  explicit: 'Explicit',
  error: 'Error',
  deadline: 'TimeLimit',
};

/** Thrown by a start while a call is live: the runtime holds one driver, and never replaces a live one. */
export class RealtimeSessionAlreadyActiveError extends Error {
  constructor(public readonly ActiveAgentSessionId: string | null) {
    super(`A realtime session is already active${ActiveAgentSessionId ? ` (${ActiveAgentSessionId})` : ''}; end it before starting another.`);
    this.name = 'RealtimeSessionAlreadyActiveError';
  }
}

/**
 * Drives a **client-direct** real-time voice session: the browser mints an ephemeral
 * token from the MJ server, then connects DIRECTLY to the realtime provider. Audio
 * frames never transit the MJ server (low latency); only tool calls and final
 * transcripts are relayed back to MJ over GraphQL.
 *
 * This service is PROVIDER-AGNOSTIC policy/orchestration. All provider wire concerns
 * (transport, event translation, the response state machine, narration-kind tagging,
 * playback tracking) live in a {@link BaseRealtimeClient} driver resolved through the
 * MJ ClassFactory by the server-reported `Provider` key (e.g. `'openai'` →
 * `OpenAIRealtimeClient`). Future providers (Gemini Live, …) snap in by registering a
 * new driver — this service does not change.
 *
 * The Realtime Co-Agent (server-side) fronts the conversation's current agent — the server
 * bakes the companion instructions + tool set into `SessionConfigJson`, which the client
 * driver applies verbatim.
 *
 * Lifecycle: {@link StartRealtimeSession} → live duplex → {@link EndRealtimeSession}. A start is
 * two halves — MINT (the `StartRealtimeClientSession` mutation) and RUN (everything above) — and a
 * host that must mint through its own server surface enters at the second half via
 * {@link StartRealtimeSessionFromResult}; there is one implementation of the run half either way.
 */
export class RealtimeSessionRuntime {
  /**
   * @param mediaHost the platform's media capabilities. The runtime never touches `navigator`,
   *                  `Blob` or `FileReader` itself — microphone acquisition and audio capture/encoding
   *                  are the host's, because both are platform-specific (permission UX, which
   *                  encoder the platform offers).
   */
  constructor(protected readonly mediaHost: IRealtimeMediaHost) {
    this.wireSessionDeadline();
    // Re-upload shards a previous, interrupted call left in the local store. Deferred a tick so a
    // host can assign `Provider` right after construction; when it still has no transport the drain
    // defers itself and session start tries again. Unref'd so it never holds a Node process open.
    const drainTimer: unknown = setTimeout(() => {
      void this.DrainPendingRecordingShards();
    }, 0);
    // Node returns a Timeout object with unref(); browsers return a number.
    if (typeof drainTimer === 'object' && drainTimer !== null && 'unref' in drainTimer && typeof drainTimer.unref === 'function') {
      drainTimer.unref();
    }
  }

  // ── Reactive UI state ──────────────────────────────────────────────────────
  private _connectionState$ = new BehaviorSubject<RealtimeConnectionState>('closed');
  private readonly _resuming$ = new BehaviorSubject<boolean>(false);
  private _captions$ = new BehaviorSubject<RealtimeCaption[]>([]);
  private _active$ = new BehaviorSubject<boolean>(false);
  private _delegationProgress$ = new Subject<RealtimeDelegationProgress>();
  private _delegationResult$ = new Subject<RealtimeDelegationResult>();
  private _delegationNarration$ = new Subject<RealtimeDelegationNarration>();
  private _thoughtNarration$ = new Subject<RealtimeThoughtNarration>();
  private _agentName$ = new BehaviorSubject<string>('Sage');
  private _modelName$ = new BehaviorSubject<string | null>(null);
  private _minimized$ = new BehaviorSubject<boolean>(false);
  private _savingRecording$ = new BehaviorSubject<boolean>(false);
  private _activeChannels$ = new BehaviorSubject<BaseRealtimeChannelClient[]>([]);
  private _channelFocus$ = new Subject<RealtimeChannelFocusEvent>();
  // ─── Generic session-lifecycle events (consumed by RealtimeSessionsAdapter to
  // bridge into @memberjunction/conversations-runtime's framework-agnostic
  // SessionsObserver). Why not derive from Active$ + agentSessionId? Because
  // Active$ flips true before mintSession resolves and sets agentSessionId —
  // a naive Active$ subscription would emit session-started with sessionId === null.
  // Emitting explicitly avoids the race entirely. ───
  private _sessionStarted$ = new Subject<{ sessionId: string; channelNames: string[] }>();
  private _sessionEnded$ = new Subject<{ sessionId: string; reason: SessionEndReason }>();
  private _channelActivity$ = new Subject<BaseRealtimeChannelClient>();

  /** Current connection / turn state. */
  public readonly ConnectionState$: Observable<RealtimeConnectionState> = this._connectionState$.asObservable();
  /**
   * Whether the call is resuming: moving to a new connection with its provider mid-call. `true` from a `'connecting'` the
   * driver reports while the call is live, until the call is live again (`'listening'`, `'speaking'` or `'thinking'`),
   * fails (`'error'`) or ends (`'closed'`). A call's first connect is not a resume, so it is `false` until the call has
   * been live, and outside a call. Gemini Live resumes when Google ends a connection (`goAway`) and after a dropped
   * socket, and the agent's video can stop for a few seconds meanwhile: a host can show that as a pause rather than as
   * the agent leaving. It changes before {@link ConnectionState$} does, so a resume's `'connecting'` arrives with it
   * already `true`.
   */
  public readonly Resuming$: Observable<boolean> = this._resuming$.asObservable();
  /** Live captions for both sides of the conversation. */
  public readonly Captions$: Observable<RealtimeCaption[]> = this._captions$.asObservable();
  /** True while a session is open (mic button active, overlay shown). */
  public readonly Active$: Observable<boolean> = this._active$.asObservable();
  /**
   * Progress updates from a delegated agent run (e.g. Sage) while the realtime model waits on it.
   * The future overlay subscribes to render a "working" card; the model also narrates these aloud.
   */
  public readonly DelegationProgress$: Observable<RealtimeDelegationProgress> = this._delegationProgress$.asObservable();
  /** Terminal result of a delegation, so the overlay can complete the working card with real content. */
  public readonly DelegationResult$: Observable<RealtimeDelegationResult> = this._delegationResult$.asObservable();
  /**
   * EPHEMERAL spoken progress narrations (see {@link RealtimeDelegationNarration}). These are
   * deliberately kept OUT of {@link Captions$} and never relayed/persisted — the overlay
   * renders them as a transient "live note" near the active working card.
   */
  public readonly DelegationNarration$: Observable<RealtimeDelegationNarration> = this._delegationNarration$.asObservable();
  /**
   * Model-authored thought / reasoning narrations (see {@link RealtimeThoughtNarration}). These are
   * reasoning summaries author-emitted during extended thinking, separate from spoken progress updates.
   */
  public readonly ThoughtNarration$: Observable<RealtimeThoughtNarration> = this._thoughtNarration$.asObservable();
  /** Display name of the agent the active session fronts (set at session start). */
  public readonly AgentName$: Observable<string> = this._agentName$.asObservable();
  /**
   * Display name of the realtime MODEL the active session runs on (server-reported at session
   * start, e.g. "GPT Realtime 2"). `null` before a session starts / when the server didn't report
   * one. The overlay banner shows it subtly next to the agent identity.
   */
  public readonly ModelName$: Observable<string | null> = this._modelName$.asObservable();

  /**
   * True while the active call overlay is MINIMIZED to the host's floating "on call" pill
   * (e.g. after a dev link navigated away). The mic and session stay fully live — this is
   * pure presentation state, reset to `false` at session start and teardown.
   */
  public readonly Minimized$: Observable<boolean> = this._minimized$.asObservable();

  /**
   * True while the end-of-call recording is being saved: from the first statement of a teardown
   * that holds a recorder until that teardown settles — which includes waiting (at most
   * {@link RECORDING_TERMINAL_ACK_TIMEOUT_MS}) for the server to acknowledge the recording's terminal
   * request. False at construction and for unrecorded sessions. Exists for #5195; the runtime is
   * platform-free, so hosts own the reaction (a "saving" indicator, a disabled navigation button,
   * etc.).
   */
  public readonly SavingRecording$: Observable<boolean> = this._savingRecording$.asObservable();

  /** Synchronous read of {@link SavingRecording$}. */
  public get IsSavingRecording(): boolean {
    return this._savingRecording$.value;
  }

  /**
   * The session's ACTIVE interactive-channel plugins, resolved from the `MJ: AI Agent
   * Channels` registry at session start (one instance per session, per channel). Emits
   * `[]` before a session starts and after teardown. The overlay subscribes to register
   * one surface tab per plugin — it never knows any concrete channel type.
   */
  public readonly ActiveChannels$: Observable<BaseRealtimeChannelClient[]> = this._activeChannels$.asObservable();

  private readonly captureCapabilities = new SessionCaptureCapabilities(
    this.mediaHost, () => !!this.localMedia, kind => this.admitCapture(kind), () => this.refreshCaptureOffers()
  );
  public get SupportsTextInput(): boolean {
    // Older clients predate the capability flag and implement the original SendText contract.
    return typeof this.client?.SendText === 'function' && this.client.SupportsTextInput !== false;
  }

  public readonly CaptureCapabilities$ = this.captureCapabilities.State.asObservable();

  private readonly _videoSources$ = new BehaviorSubject<readonly SessionVideoSource[]>([]);
  /**
   * The video sources the agent is perceiving or could perceive right now (a whiteboard, a remote browser, a
   * shared screen), with whether each is on and whether its frames are reaching the model. Empty when no
   * session is live or nothing has offered a frame source. This is what the "agent can see" control renders;
   * toggle one with {@link SetVideoSourceEnabled}.
   */
  public readonly VideoSources$: Observable<readonly SessionVideoSource[]> = this._videoSources$.asObservable();

  private readonly _captures$ = new BehaviorSubject<RealtimeCaptureStates>(REALTIME_CAPTURES_OFF);
  /**
   * The user's camera and screen share: off, starting, on (with the stream to show the user) or failed (with the
   * reason). Both off outside a session. Start and stop them with {@link StartCamera}, {@link StartScreenShare},
   * {@link StopCamera} and {@link StopScreenShare}; while one is on, it is also a source on {@link VideoSources$}.
   */
  public readonly Captures$: Observable<RealtimeCaptureStates> = this._captures$.asObservable();

  private readonly _captureOffers$ = new BehaviorSubject<RealtimeCaptureOffers>(REALTIME_CAPTURE_OFFERS_NONE);

  /**
   * Which captures the call offers, now and on every change. A capture is offered while the call is connected, the model
   * takes inbound video, the host can open it (a camera controller; screen sharing) and the call's policy admits it (its
   * channel is in the call and may show the agent pixels). A host shows its Camera and Share controls from this. Neither
   * is offered outside a call.
   */
  public readonly CaptureOffers$: Observable<RealtimeCaptureOffers> = this._captureOffers$.asObservable();

  private readonly _microphone$ = new BehaviorSubject<RealtimeMicrophoneState>(REALTIME_MICROPHONE_NONE);
  /**
   * The call's microphone, now and on every change: the one in use and the ones the user can move it to with
   * {@link SwitchMicrophone}, as the host's camera-and-microphone controller lists them. Offered from the moment the call
   * connects until it ends, and kept current as devices come and go. When the call loses its microphone (the one in use
   * fails and so does the fallback to the default, or the last one goes away), its `Failure` says why: the agent hears
   * nothing until the user picks a microphone, which opens it again. {@link REALTIME_MICROPHONE_NONE} outside a call and
   * on a host without a controller, which opens the microphone itself (`IRealtimeMediaHost.AcquireMicrophone`).
   */
  public readonly Microphone$: Observable<RealtimeMicrophoneState> = this._microphone$.asObservable();

  private readonly _agentVideo$ = new BehaviorSubject<MediaVideoSource | null>(null);
  /**
   * The agent's video (an avatar) while the model sends it: a live stream, or a player that owns the `<video>` element.
   * `null` until the video arrives, for a model that sends none, and outside a call. The driver hands it over once it is
   * live, and a newer one replaces it. A host shows it with `AttachVideoSource`; a channel that sinks outbound video
   * follows it through its context, and counts as used once it arrives, so the host shows that channel's surface.
   */
  public readonly AgentVideo$: Observable<MediaVideoSource | null> = this._agentVideo$.asObservable();

  private readonly _avatarNotice$ = new BehaviorSubject<RealtimeAvatarNotice | null>(null);
  /**
   * Why the call shows no avatar the agent asked for: set once per call, after it connects, when the model renders none,
   * the persona has no face for it, the app shows no agent video (`host`) or the browser can't play it (`browser`); with
   * no `Reason` when the mint gave one this version doesn't know, such as a newer server's. `null` when there is nothing
   * to say (no avatar asked for, the avatar shows, or the mint reported no status) and after the call ends. A provider
   * resume inside the call does not set it again. A host turns the reason into words once, for example "Audio only: this
   * voice model can't show an avatar".
   */
  public readonly AvatarNotice$: Observable<RealtimeAvatarNotice | null> = this._avatarNotice$.asObservable();

  /** Synchronous access to {@link AvatarNotice$}'s current value. */
  public get CurrentAvatarNotice(): RealtimeAvatarNotice | null {
    return this._avatarNotice$.value;
  }

  /**
   * Channel requests to enter / leave the FOCUS layout (see
   * {@link RealtimeChannelFocusEvent}). Fired when a plugin calls its host context's
   * `SetFocusMode` — e.g. the whiteboard's "Focus board" toggle.
   */
  public readonly ChannelFocus$: Observable<RealtimeChannelFocusEvent> = this._channelFocus$.asObservable();

  /**
   * Fired EXACTLY ONCE per session after both `agentSessionId` is set AND the
   * realtime client is connected. Carries the server-issued `sessionId` and the
   * `ChannelName` of each plugin resolved at session mint. Consumed by
   * `RealtimeSessionsAdapter` (in this package) to feed
   * `@memberjunction/conversations-runtime`'s `SessionsObserver`.
   *
   * **Why this exists separately from `Active$`:** `Active$` flips `true` BEFORE
   * `mintSession` resolves, so `agentSessionId` is still `null` at that moment.
   * Subscribers correlating `(Active$, agentSessionId)` would race; this event
   * removes the race.
   */
  public readonly SessionStarted$: Observable<{ sessionId: string; channelNames: string[] }> =
    this._sessionStarted$.asObservable();

  /**
   * Fired EXACTLY ONCE per session as teardown begins, with the prior
   * `agentSessionId` (so subscribers can correlate against `SessionStarted$`'s
   * sessionId) and the client-distinguishable reason — `'explicit'` when the
   * user called `EndRealtimeSession`, `'error'` when the runtime ended the call over a failure: a
   * failed start, or a fatal error from the provider mid-call; `'deadline'` when the session deadline ended it
   * (the runtime's auto-end, or `EndRealtimeSession('deadline')`). Server-side close paths (janitor, shutdown) do NOT propagate here —
   * they happen out-of-process and have no client push channel today.
   */
  public readonly SessionEnded$: Observable<{ sessionId: string; reason: SessionEndReason }> =
    this._sessionEnded$.asObservable();

  /**
   * Fires with the channel PLUGIN every time the agent ACTS on that channel (a tool call
   * was routed to its local executor — e.g. the agent drew on the whiteboard). The overlay
   * uses the FIRST emission per channel to auto-reveal + focus the channel's surface tab,
   * so the user discovers the surface the moment the agent starts using it. Finer-grained
   * than {@link SessionStarted$}/{@link SessionEnded$} (per tool call, not per session).
   */
  public readonly ChannelActivity$: Observable<BaseRealtimeChannelClient> = this._channelActivity$.asObservable();

  private readonly _inFlightClientTools$ = new BehaviorSubject<readonly string[]>([]);
  private readonly inFlightClientTools = new Map<string, string>();
  private clientResponseActive = false;

  /**
   * Active local client-side tool names currently executing (e.g. `['Cards_ShowCard']`).
   * Replays the current snapshot on subscribe so surfaces can show immediate working feedback
   * even for fast local channel tool calls.
   */
  public readonly InFlightClientTools$: Observable<readonly string[]> = this._inFlightClientTools$.asObservable();

  /** Synchronous access to the session's active interactive-channel plugins. */
  public get ActiveChannels(): readonly BaseRealtimeChannelClient[] {
    return this._activeChannels$.value;
  }

  /**
   * The `ChannelName`s the agent has used (acted on) at least once this session. The overlay
   * uses this to register a channel's surface tab only after it has come into play. A fresh
   * Set snapshot so callers can't mutate the service's tracking.
   */
  public get UsedChannelNames(): ReadonlySet<string> {
    return new Set(this.usedChannelNames);
  }

  /** Whether the agent has used (acted on) the named channel at least once this session. */
  public HasChannelBeenUsed(channelName: string): boolean {
    return this.usedChannelNames.has(channelName);
  }

  /** Synchronous access to the display name of the agent the active session fronts. */
  public get CurrentAgentName(): string {
    return this._agentName$.value;
  }

  /**
   * ID of the active server-side agent session (`MJ: AI Agent Sessions`), or `null` when no
   * session is open / the session hasn't been minted yet. Powers the overlay's gear-gated
   * "Open session" dev link.
   */
  /** Conversation id the SERVER created for this session (null when the host supplied one). */
  private createdConversationId: string | null = null;
  /**
   * The session's conversation id (supplied or server-created). While a start's mint runs, the
   * conversation the start asked for; null when it asked the server to create one. Null after
   * teardown.
   */
  private sessionConversationId: string | null = null;
  /** First final user utterance of the live session (the naming seed). */
  private firstUserTranscript: string | null = null;
  /** Buffer accumulating streaming user interim deltas into a single in-progress bubble. */
  private pendingUserCaption = '';
  /** Whether an in-place interim user caption is currently placed in `_captions$`. */
  private hasActiveInterimUserCaption = false;

  /**
   * When the active/last session CREATED its conversation (started without one), the new
   * conversation's id — the host uses it to refresh the cached list, conditionally select
   * it on close, and auto-name it. Null when the session joined an existing conversation.
   */
  public get SessionCreatedConversationId(): string | null {
    return this.createdConversationId;
  }

  /** The first final user utterance of the session (naming seed); null before the user speaks. */
  public get FirstUserTranscript(): string | null {
    return this.firstUserTranscript;
  }

  public get CurrentAgentSessionId(): string | null {
    return this.agentSessionId;
  }

  /** Synchronous access to the minimized presentation state. */
  public get IsMinimized(): boolean {
    return this._minimized$.value;
  }

  /**
   * Minimizes / restores the active call overlay (host renders the floating pill while
   * minimized). Presentation-only — the live audio session is untouched.
   */
  public SetMinimized(minimized: boolean): void {
    if (this._minimized$.value !== minimized) {
      this._minimized$.next(minimized);
    }
  }

  // ── Session internals ──────────────────────────────────────────────────────
  /** The provider-direct realtime client driving the live session (ClassFactory-resolved). */
  private client: BaseRealtimeClient | null = null;
  /**
   * The mic capture stream — acquired here (permission UX) and handed to the client. A microphone the controller opens
   * again after the call lost one replaces it.
   */
  private localStream: MediaStream | null = null;
  /**
   * Whether the user muted the call's microphone, as {@link ToggleMute} last reported it. While the call has no microphone
   * track there is nothing to mute, and a microphone opened again after the call lost one starts this way.
   */
  private readonly _microphoneMuted$ = new BehaviorSubject(false);
  /** The user's microphone mute, replayed when a call control is mounted or restored. */
  public readonly MicrophoneMuted$: Observable<boolean> = this._microphoneMuted$.asObservable();

  /** A call can be active before capture starts, while changing devices, or without a local mic. */
  public get CanMuteMicrophone(): boolean {
    return !!this.localStream?.getAudioTracks().some(track => track.readyState !== 'ended');
  }

  private setMicrophoneMuted(muted: boolean): void {
    if (this._microphoneMuted$.value !== muted) this._microphoneMuted$.next(muted);
  }

  /** The host's camera-and-microphone controller for this session, when the host offers one. */
  private localMedia: ILocalMediaController | null = null;
  /** Ownership binding for {@link localMedia}. */
  private localMediaBinding: LocalMediaBinding | null = null;
  /** Follows the controller's microphone, so a swapped-in track or a reopened microphone reaches the driver and the recorder. */
  private localMediaSubscription: Subscription | null = null;
  /**
   * Whether the call offers its microphone for switching ({@link Microphone$}, {@link SwitchMicrophone}): from the moment
   * the client is connected until the call ends. Not before: a driver still connecting may have bound the old track.
   */
  private microphoneOffered = false;
  /** The live session's camera and screen share; created once the client is connected. */
  private captures: RealtimeCaptures | null = null;
  private capturesSubscription: Subscription | null = null;
  private activeOutputMode: RealtimeOutputMode = 'audio-and-text';
  private activeToolPolicy: RealtimeToolPolicy = 'full';
  private activeListenOnlyOptions: RealtimeListenOnlyOptions | null = null;
  private activeHostNarrowing: RealtimeHostNarrowing | null = null;
  private usingExternalAudioTap = false;
  private externalAudioTap: INotetakerAudioTap | null = null;
  private externalAudioTapBinding: ExternalAudioTapBinding | null = null;
  private activeSpeaker: NotetakerActiveSpeaker | null = null;
  private speakerTurnNoteTimer: ReturnType<typeof setTimeout> | null = null;
  private listenOnlyCoordinator: ListenOnlyTurnCoordinator | null = null;
  private agentSessionId: string | null = null;

  /** Effective output modality for the active session (`'audio-and-text'` or `'listen-only'`). */
  public get ActiveOutputMode(): RealtimeOutputMode {
    return this.activeOutputMode;
  }

  /** Effective tool policy ceiling for the active session (`'full'` or `'read-only'`). */
  public get ActiveToolPolicy(): RealtimeToolPolicy {
    return this.activeToolPolicy;
  }

  /** Latest active speaker reported by an attached {@link INotetakerAudioTap}, or `null`. */
  public get ActiveSpeaker(): NotetakerActiveSpeaker | null {
    return this.activeSpeaker;
  }

  /**
   * Explicitly triggers a silent model turn in `'listen-only'` mode (primary trigger for
   * `'manual'` cadence, or an on-demand evaluation in `'transcript-cadence'` mode).
   */
  public TriggerListenOnlyTurnNow(): boolean {
    return this.listenOnlyCoordinator?.TriggerNow() ?? false;
  }
  /**
   * The application the active session runs in (sources the server-side app config cascade +
   * RelevantAgents → allowed-agent union, and the default-agent chain). `null` when no app context
   * was supplied. Set at {@link StartRealtimeSession}; sent to the mint mutation.
   */
  private applicationId: string | null = null;
  /**
   * The live app-context snapshot (where the user is, what they see, the capability manifest),
   * pushed by the host (Explorer) at session start and on subsequent changes via
   * {@link UpdateAppContext}. The headless {@link import('../components/realtime/channels/client-context-channel').ClientContextChannel}
   * subscribes to {@link AppContext$} and streams deltas to the model via `SendContextNote`.
   */
  private readonly _appContext$ = new BehaviorSubject<AppContextSnapshot | null>(null);
  /** Observable of the live app-context snapshot (see {@link _appContext$}). */
  public readonly AppContext$: Observable<AppContextSnapshot | null> = this._appContext$.asObservable();

  /**
   * Push an updated app-context snapshot mid-session (the continuous-streaming half of client-context
   * delivery). The host (Explorer) calls this when the user navigates / the active surface's state or
   * capability manifest changes; the ClientContextChannel turns the delta into a `SendContextNote`.
   * No-op semantics when no session is live — the channel simply re-reads on next start.
   *
   * @param snapshot The latest app-context snapshot (or null to clear).
   */
  public UpdateAppContext(snapshot: AppContextSnapshot | null): void {
    this._appContext$.next(snapshot);
  }

  /**
   * The DB-driven narration instruction template (server-resolved at session start, containing a
   * `{{ progressMessage }}` placeholder). `null` when the deployment hasn't synced the narration
   * prompt — {@link buildNarrationInstructions} then falls back to the built-in wording.
   */
  private narrationTemplate: string | null = null;
  /**
   * The DB-driven desktop-control session note (`Realtime Co-Agent - Desktop Control Note`),
   * server-resolved at session start. `null` when absent or unsupported by the server.
   */
  private desktopControlNoteTemplate: string | null = null;
  private desktopControlNoteFoldedAtMint = false;
  private endCallPending = false;
  private endCallDrainTimer: ReturnType<typeof setTimeout> | null = null;
  private endCallMaxTimer: ReturnType<typeof setTimeout> | null = null;
  private endCallStateSub: Subscription | null = null;

  /** Server-resolved desktop-control session note for the active call, or `null` when absent. */
  public get DesktopControlNoteTemplate(): string | null {
    return this.desktopControlNoteTemplate;
  }

  /**
   * True when the server-minted system prompt already folded the desktop-control session note
   * (because `ControlDesktop` was registered at mint and the server returned `DesktopControlNoteTemplate`),
   * so the host does not need to emit a redundant post-connect `SendContextNote`.
   */
  public get DesktopControlNoteFoldedAtMint(): boolean {
    return this.desktopControlNoteFoldedAtMint;
  }

  // ── Browser-side call recording ────────────────────────────────────────────
  /**
   * The active session's audio recorder (mic + agent mix), or `null` when the user didn't
   * consent or the browser can't record. Created after the client connects; its packets are
   * shipped as 5 s shards during the call, and it is stopped at teardown.
   */
  private recorder: IRealtimeSessionRecorder | null = null;
  /** ISO timestamp of when recording started — sent to the server on session start. */
  private recordingStartedAtIso: string | null = null;
  /** Interval that cuts and uploads a shard every {@link recordingShardFlushMs} during a recording. */
  private shardFlushTimer: ReturnType<typeof setInterval> | null = null;
  /**
   * The current recording's shard pipeline (window → store → queue → transport), or null when not
   * recording. A fresh pipeline per recording keeps a flush still in flight from a previous session
   * off this session's indexes. Its queue is closed when the recording ends; anything it had not
   * delivered stays in the local store for the next-load drain.
   */
  private recordingShards: RecordingShardPipeline | null = null;
  /** How often packets are cut into shards: the 5 s shard window, so each tick seals about one window. */
  private static readonly recordingShardFlushMs = 5000;
  /**
   * Bytes of `keepalive` request bodies one terminal may use, the tail included. Browsers share about
   * 64 KiB of in-flight keepalive bodies per page; the brief reserves 48 KiB of it for the recording,
   * leaving room for a host's own close beacon (Caliber sends one from `pagehide` too).
   */
  private static readonly recordingKeepaliveBudgetBytes = RECORDING_TERMINAL_MAX_BYTES;
  /**
   * Bytes of this page's recording `keepalive` requests still in flight. The browser's keepalive budget
   * is per page, and closing a tab fires `visibilitychange` and `pagehide` back to back, so each dispatch
   * budgets against what the previous one has not finished sending.
   */
  private keepaliveBytesInFlight = 0;
  /** `sessionId/index` of shards whose `keepalive` copy is still in flight; never sent twice at once. */
  private readonly keepaliveShardsInFlight = new Set<string>();
  /**
   * Most runs one drain call makes (each run is itself bounded): it runs again when it was re-armed while
   * running, or when a run deleted shards the server refused for good, which frees the page for the
   * shards behind them.
   */
  private static readonly maxDrainRunsPerCall = 3;
  /** The durable local shard store, created on first use and shared by every recording of this runtime. */
  private shardStore: IRecordingShardStore | null = null;
  /**
   * True once a drain ran with a transport; the drain then does nothing until a recording ends and
   * re-arms it ({@link rearmPendingShardDrain}).
   */
  private pendingShardsDrained = false;
  /** Bumped by every re-arm, so a drain already in flight cannot mark itself done over a re-arm. */
  private drainGeneration = 0;
  /** The drain in flight, so overlapping callers share it instead of uploading the same shards twice. */
  private drainInFlight: Promise<number> | null = null;

  // ── Server-side liveness ───────────────────────────────────────────────────
  /**
   * Interval that tells the server this session is still in use, or `null` when no session is
   * running. See {@link startLivenessPulse} for why the server cannot work this out itself.
   */
  private livenessTimer: ReturnType<typeof setInterval> | null = null;
  /**
   * How often the client asserts liveness. Comfortably under `SessionJanitor`'s
   * `closeThresholdMinutes` (15 by default) so several pulses must be missed in a row before a
   * live session is reaped, and well above `SessionManager`'s heartbeat write-coalescing window
   * so the DB sees at most a trickle of writes per session.
   */
  private static readonly livenessPulseMs = 60000;
  /**
   * Recording-relative ms offset at which the IN-FLIGHT (not-yet-finalized) turn's audio
   * actually BEGAN — captured the moment that turn's audio/text starts flowing (its first
   * interim transcript), NOT inherited from the previous turn's end. `null` before the first
   * turn / between turns (until the next turn's audio starts), and it stays `null` for a turn
   * whose start was never measured. Sent as `utteranceStartMs` on the turn's final transcript
   * AS-IS — `null` is relayed as `null`, never replaced with 0 — so per-turn timing lines up
   * with the recording even when a tool-call / silence gap sits between turns (the
   * inherit-previous-end model mis-stamped the post-gap turn at the pre-gap offset). See
   * {@link markTurnAudioStart}. A user speech onset signalled by the client does NOT land here;
   * it has its own slot, {@link userSpeechStartMs}.
   */
  private currentTurnStartMs: number | null = null;
  /**
   * Recording-relative ms offset of the first user speech onset the client signalled
   * (`OnUserSpeechStart`) since the last final user transcript, or `null` when none was signalled.
   * It has its own slot, apart from {@link currentTurnStartMs}, so a user onset never claims the
   * assistant turn's start: OpenAI user transcripts arrive asynchronously, often after the
   * assistant's interims (or its final) for the reply have already flowed. See
   * {@link markUserSpeechStart}.
   */
  private userSpeechStartMs: number | null = null;
  /**
   * `true` once an assistant turn has finalized after {@link userSpeechStartMs} was stamped BEFORE
   * that turn began. The held onset may still be claimed by a late user transcript (OpenAI
   * transcribes asynchronously), but the NEXT onset replaces it: an onset no transcript ever claimed
   * (a VAD false positive, a failed transcription) must not become the start of the next real user
   * turn. A barge-in onset (stamped during the assistant turn) is not superseded by that turn's
   * final. An EMPTY user transcript releases the onset outright (see onClientTranscript).
   */
  private userSpeechStartSuperseded = false;
  /**
   * Recording-relative ms offsets of user speech onsets keyed by the provider's conversation item id
   * (`input_audio_buffer.speech_started.item_id`), paired with the matching final user transcript
   * (`RealtimeClientTranscript.ItemId`) so a late user transcript never claims a later turn's onset
   * (MJ#5902). Unkeyed drivers continue to use {@link userSpeechStartMs}.
   */
  private readonly userSpeechStartByItemId = new Map<string, number>();
  /**
   * Wall-anchor of the SESSION clock (#3832): `performance.now()` at the moment the call went
   * live, or `null` before any call has. Read only through {@link nowTurnOffsetMs}.
   */
  private sessionClockStartMs: number | null = null;

  /**
   * Per-turn guard for {@link markTurnAudioStart}: `true` once the in-flight turn's audio-start
   * offset has been captured, so mid-turn interim deltas don't overwrite it. Reset to `false`
   * at each finalization so the NEXT turn re-stamps from where ITS audio begins.
   */
  private turnAudioStartCaptured = false;

  // ── Delegated-run progress streaming ───────────────────────────────────────
  /** First spoken update fires no earlier than this long after delegated work starts when the model already spoke pre-tool audio. */
  private static readonly firstNarrationDelayMs = 5000;
  /** Short delay for the first spoken update when a slow server tool fires with zero preceding assistant speech (eliminates 5s dead air). */
  private static readonly silentToolFirstNarrationDelayMs = 400;
  /** Minimum gap between SUBSEQUENT spoken updates (the 7–10s band; floods aggregate). */
  private static readonly narrationIntervalMs = 8000;
  /** Retry delay when the fire moment finds the model busy / audio still playing. */
  private static readonly narrationBusyRetryMs = 1500;
  /** Max progress messages aggregated into one spoken digest. */
  private static readonly maxDigestMessages = 4;
  /** Max prior spoken narrations chained into the instructions (anti-repetition). */
  private static readonly maxPriorNarrations = 3;
  /**
   * Aggregation buffer: distinct progress messages since the last spoken update (oldest
   * first, capped at {@link RealtimeSessionRuntime.MaxDigestMessages}). A flood of small
   * updates becomes ONE digest; the buffer is discarded when the result lands first.
   */
  private pendingNarrationMessages: string[] = [];
  /**
   * Tool calls currently executing on the server. Progress events ride PubSub and can
   * lag the (fast) mutation result — any progress for a call NOT in this set is stale
   * (already completed) and is dropped, so we never narrate "starting up" after the
   * answer was already spoken.
   */
  private inFlightCallIds = new Set<string>();
  /** Timer for the deferred narration; cancelled when the delegation result lands first. */
  private narrationTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Call ids the USER explicitly cancelled via {@link CancelDelegation} /
   * {@link CancelInFlightDelegations}. Their cards were already flipped to the
   * "Cancelled by user" failed result, so when the original tool mutation later resolves
   * with the aborted run's outcome, {@link emitDelegationResult} skips the duplicate card
   * emission (the model still receives the tool result). Cleared at teardown.
   */
  private cancelledCallIds = new Set<string>();

  // ── Usage telemetry relay (B7) ─────────────────────────────────────────────
  /** Debounce window for relaying accumulated usage deltas to the server. */
  private static readonly usageFlushDebounceMs = 10000;
  /** Accumulated input-token delta since the last flush. */
  private pendingUsageInput = 0;
  /** Accumulated output-token delta since the last flush. */
  private pendingUsageOutput = 0;
  /**
   * Accumulated per-modality usage since the last flush (input and output detail blocks, avatar
   * video seconds included), relayed in full; `null` when no update carried any.
   */
  private pendingUsageDetails: RealtimeUsageRecord | null = null;
  /** Pending debounced usage flush; also force-flushed at teardown. */
  private usageFlushTimer: ReturnType<typeof setTimeout> | null = null;
  /** Active push-status subscription that feeds delegation progress; cleared on teardown. */
  private delegationProgressSub: Subscription | null = null;
  /** Timestamp (ms) of the last narration we triggered; 0 = never. */
  private lastDelegationNarrationAt = 0;
  /** When the current delegation burst began (first in-flight call); anchors the first update delay. */
  private delegationBurstStartedAt = 0;
  /**
   * True after a user utterance starts/finalizes until the assistant emits speech (audio or
   * transcript) in response. When a slow server tool (`invoke-target-agent`) fires while this is
   * still `true` and no audio is playing, the first narration delay drops from 5,000ms to 400ms so
   * the user never sits in 5 seconds of dead air waiting for an unacknowledged tool call.
   */
  private userTurnPendingAssistantSpeech = false;
  /** Snapshot of whether the active delegation burst was preceded by assistant speech (or not tied to an unacknowledged user turn). */
  private delegationBurstHadPreSpeech = true;
  /** Spoken updates so far in this burst (1-based numbering for the instructions). */
  private narrationCount = 0;
  /** What the model actually SAID for prior updates this burst — chained in so it never repeats itself. */
  private spokenNarrations: string[] = [];
  /** Tail message of the last digest, so an identical trailing progress event isn't re-buffered. */
  private lastNarratedTail = '';

  /**
   * Registry of CLIENT-EXECUTED UI tool handlers, keyed by tool-name prefix (e.g.
   * `'Whiteboard_'`). Tool calls whose name matches a registered prefix run LOCALLY through the
   * handler (never relayed to the server); everything else takes the standard server-relay path.
   * Cleared at teardown.
   */
  private clientToolHandlers = new Map<string, RealtimeClientToolHandler>();

  /**
   * Monotonic id for the current start attempt, bumped by every {@link teardown}.
   *
   * A session start is a multi-await sequence — mint, acquire the microphone, connect — and a host
   * can end the session part-way through it (the user taps back while the mint is still in flight).
   * Teardown at that moment has nothing to tear down: the stream and the client do not exist yet.
   * Without this, the in-flight start then proceeds to open a microphone and a provider connection
   * nobody is watching. Each start captures the generation it began under and abandons itself the
   * moment it no longer matches.
   */
  private startGeneration = 0;

  /**
   * The teardown currently running, so a second call awaits it rather than racing it.
   *
   * Ending a session commonly fires twice — an explicit stop followed by the host unmounting — and
   * `teardown` flips `_active$` only at the end, so the second call passes the `IsActive` guard and
   * runs concurrently with the first: two `Disconnect()` calls, two `CloseAgentSession` mutations,
   * two `SessionEnded$` emissions for one session.
   */
  private teardownInFlight: Promise<void> | null = null;

  /**
   * True from the moment a start finishes (connected, liveness pulse running) until the slot is
   * released. A driver's Fatal ends the call only while this is set: during a start, drivers emit
   * Fatal from their socket handlers while Connect is still pending, and the start's own failure path
   * ({@link failSessionStart}) is what reports that error, whether Connect then rejects or resolves
   * (runMintedSession checks {@link lastSessionError} after Connect). Not {@link isSessionLive}: drivers move the
   * state to 'listening' from inside Connect, and a live call that is resuming reads 'connecting'.
   */
  private callWentLive = false;

  /**
   * The latest start's opening of the host's microphone, until {@link IRealtimeMediaHost.ReleaseMicrophone} hands it
   * back; `null` when no opening is owed a release, so a session that ends before asking for the microphone releases
   * nothing.
   *
   * The host gets one release per opening, after the opening returns. A release while the microphone is still
   * opening undoes nothing: the React Native host puts iOS into the call audio category inside `AcquireMicrophone`,
   * after the permission prompt. So {@link runTeardown} releases an opening that has returned and leaves one still
   * opening to its start, which releases it once it returns ({@link unwindAbandonedStart}), unless a newer start has
   * opened the microphone since; that start's own end releases it. Whoever releases clears this first, so no
   * opening is released twice.
   */
  private microphoneLease: MicrophoneLease | null = null;
  /** All hardware microphone leases currently opening or active; `ReleaseMicrophone` runs when the last one releases. */
  private readonly activeMicLeases = new Set<MicrophoneLease>();
  /**
   * The microphone the current start opened ahead of its mint and has not taken yet ({@link startPreopenedMicrophone}).
   * Teardown releases it, so a call that ends or fails before then leaves no live microphone behind.
   */
  private preopenedMicrophone: PreopenedMicrophone | null = null;

  /**
   * Why the latest session start failed, or `null` when it has not. Each start clears it ({@link beginSessionStart}).
   *
   * The runtime reports failure as `'error'` on {@link ConnectionState$}, which is enough to show
   * *that* something went wrong but not *what* — and the difference matters at exactly one point:
   * microphone permission. A host that cannot tell "you denied the mic" from "the provider is
   * down" has to show the same unhelpful copy for both. `AcquireMicrophone` rejects inside the
   * runtime's own try/catch, so the host never sees that rejection itself.
   */
  private lastStartError: Error | null = null;

  /**
   * The fatal error the call's client reported, or `null` when it has reported none. Each start clears it
   * ({@link beginSessionStart}). See {@link LastSessionError}.
   */
  private lastSessionError: RealtimeClientError | null = null;

  // ── Interactive channels (registry-resolved plugins) ───────────────────────
  /** Debounce window for persisting a channel's state of record after a change burst. */
  private static readonly channelSaveDebounceMs = 3000;
  /**
   * Pending DEBOUNCED channel-state saves, keyed by channel name. Each entry keeps the
   * LATEST serialized state plus the session id captured while the session was live —
   * the teardown flush runs as the live id is being torn down, so the capture guarantees
   * the final save still lands on the just-closed session.
   */
  private pendingChannelSaves = new Map<string, {
    Timer: ReturnType<typeof setTimeout>;
    StateJson: string;
    SessionID: string | null;
  }>();

  /**
   * `ChannelName`s the agent has ACTED ON at least once this session (the channel's first
   * tool call routed to its local executor). The overlay reads this to decide which channel
   * surface tabs to register: a channel earns its tab only once it's been used (the
   * whiteboard is the sole exception — it tabs immediately, since a user may draw first).
   * Reset at session start via {@link resetState}.
   */
  private usedChannelNames = new Set<string>();

  private _provider: IMetadataProvider | null = null;

  /**
   * Metadata provider used for the GraphQL relay mutations. Falls back to the
   * global default when unset (single-provider apps see no change).
   */
  public get Provider(): IMetadataProvider {
    return this._provider ?? Metadata.Provider;
  }
  public set Provider(value: IMetadataProvider | null) {
    this._provider = value;
  }

  private _launcher: IRealtimeSessionLauncher = new DefaultRealtimeSessionLauncher();

  /**
   * How this runtime mints a session — the stock `StartRealtimeClientSession` mutation unless a host
   * installs its own {@link IRealtimeSessionLauncher} (a guest-session exchange, a deployment-specific
   * mutation). Everything after the mint — channel scoping, the driver, transcripts, teardown — is
   * unchanged. Assign `null` to restore the default.
   */
  public get Launcher(): IRealtimeSessionLauncher {
    return this._launcher;
  }
  public set Launcher(value: IRealtimeSessionLauncher | null) {
    this._launcher = value ?? new DefaultRealtimeSessionLauncher();
  }

  /**
   * Loads channel code on demand. Called, with the `ClientPluginClass` keys of every channel about to be
   * resolved (the registry's rows plus the host's declarations), after the registry is read and before any
   * plugin is built — so a host can register a heavy channel's class only when the session could use it.
   * It must resolve once the classes it knows are registered; a rejection is logged, never fatal.
   */
  public ChannelClassLoader: ((clientPluginClasses: readonly string[]) => Promise<void>) | null = null;

  // ── Session events (server → this session's client) ────────────────────────

  private readonly _sessionEvents$ = new Subject<RealtimeSessionStreamEvent>();

  /**
   * Every event the server publishes to THIS session, for the session's life (identity verification
   * today; apps add their own types). Hot, with no replay — subscribe before the session starts, once,
   * and it keeps working across sessions. The runtime has already acted on the events it understands
   * (see {@link handleIdentityVerified}) by the time one reaches here; this stream is for the host UI.
   *
   * Silent when the session's provider has no subscription transport (see {@link createSessionEventSource}).
   */
  public readonly SessionEvents$: Observable<RealtimeSessionStreamEvent> = this._sessionEvents$.asObservable();

  /** Keeps the live session's event stream open; null between sessions. */
  private sessionEventHub: RealtimeSessionEventHub | null = null;

  /** Per-type handlers the runtime runs (before publishing on {@link SessionEvents$}) for events it understands. */
  private readonly sessionEventHandlers = new Map<string, (event: RealtimeSessionStreamEvent) => void>([
    ['identity.verified', (event) => this.handleIdentityVerified(event)]
  ]);

  /**
   * What the agent should SAY the moment the user's identity is verified, or `null` (the default) to
   * say nothing — the agent is still told, silently, through a context note. A string is used as the
   * instruction verbatim; a function receives the verified payload (e.g. to greet by name) and returns
   * the instruction, or `null` to stay silent for this verification.
   */
  public IdentityVerifiedSpokenResponse: string | ((payload: IdentityVerifiedEventPayload) => string | null) | null = null;

  private readonly clientDeadline = new ClientSessionDeadline();
  /**
   * The deadline the clock reached while no session id existed yet (the host set a deadline that passed, or one nearer
   * than the mint takes), or `null`. The mint path consumes it as soon as the session id is adopted, so the call still
   * ends at its deadline; Set, Extend and session teardown drop it, since each replaces or forgets that deadline.
   */
  private pendingDeadlineReached: Date | null = null;
  private readonly _sessionDeadlineWarning$ = new Subject<{ sessionId: string; deadline: Date; remainingMs: number }>();
  private readonly _sessionDeadlineReached$ = new Subject<{ sessionId: string; deadline: Date }>();

  /**
   * Fires once per offset the host passed in `warnBeforeMs` to {@link SetSessionDeadline}, as that moment arrives, with
   * the live session's id. `remainingMs` is the offset. Emits only while a session is live.
   */
  public readonly SessionDeadlineWarning$: Observable<{ sessionId: string; deadline: Date; remainingMs: number }> =
    this._sessionDeadlineWarning$.asObservable();

  /**
   * Fires once when the session deadline is reached, with the live session's id — BEFORE the runtime's own auto-end, so
   * a host that ends the call here (`autoEnd: false`, or a goodbye of its own) is the end that counts; a second end is
   * coalesced onto the first. Emits only while a session is live; a deadline reached while the session is still being
   * minted fires (and auto-ends) as soon as the mint adopts the session id.
   */
  public readonly SessionDeadlineReached$: Observable<{ sessionId: string; deadline: Date }> = this._sessionDeadlineReached$.asObservable();

  /**
   * The client's copy of the session's absolute deadline (`null` when none is known). A host that
   * knows the session's cap at start sets it with {@link SetSessionDeadline}; verification extends it
   * from the server's `identity.verified` payload. The SERVER enforces the real deadline — this exists
   * so the host can end the call gracefully first and show a countdown. It only ever moves later by
   * the server's word, so nothing a client does can extend the real one.
   */
  public get SessionDeadline$(): Observable<Date | null> {
    return this.clientDeadline.Deadline$;
  }

  /** Synchronous access to {@link SessionDeadline$}. */
  public get SessionDeadline(): Date | null {
    return this.clientDeadline.Value;
  }

  /**
   * Sets the baseline deadline a host knows at session start (`null` clears) and arms the alarm. See
   * {@link SessionDeadline$}. By default the runtime ends the call with reason `'deadline'` when it is reached; pass
   * `{ autoEnd: false }` to own the hang-up (then end with `EndRealtimeSession('deadline')`, which claims `TimeLimit`: the
   * server keeps it only against the session's stored deadline, so a deadline set here alone records `Explicit`), and
   * `warnBeforeMs` for {@link SessionDeadlineWarning$}. The server's verified deadline (`identity.verified`) also arms the
   * alarm with the current options (default `autoEnd: true`); a host that owns the hang-up calls `SetSessionDeadline(d, { autoEnd: false })`.
   * The runtime never arms this by itself.
   */
  public SetSessionDeadline(deadline: Date | null, options?: SessionDeadlineOptions): void {
    this.pendingDeadlineReached = null;
    this.clientDeadline.Set(deadline, options);
  }

  /**
   * Re-publishes the deadline clock's warnings and reach with the live session id, and runs the auto-end. Subscribed
   * once, from the constructor; the clock is owned by this runtime and shares its lifetime, and the runtime has no
   * dispose step, so the subscriptions are never torn down separately. Session teardown clears the clock, which
   * cancels every pending timer.
   */
  private wireSessionDeadline(): void {
    this.clientDeadline.Warning$.subscribe((warning) => {
      const sessionId = this.liveDeadlineSessionId();
      if (sessionId) {
        this._sessionDeadlineWarning$.next({ sessionId, deadline: warning.deadline, remainingMs: warning.remainingMs });
      }
    });
    this.clientDeadline.Reached$.subscribe((reached) => this.onSessionDeadlineReached(reached.deadline));
  }

  /**
   * Tells the host first, then auto-ends unless the host opted out, already ended the call, or moved the deadline from
   * inside the event. Reached before the call went live (before the mint, or while the microphone and connect are still
   * in flight) and with no teardown running, the reach is kept in {@link pendingDeadlineReached} for the start to
   * replay once `SessionStarted$` has fired, so a host never hears of a deadline for a call it was not told started.
   */
  private onSessionDeadlineReached(deadline: Date): void {
    const sessionId = this.liveDeadlineSessionId();
    if (!sessionId) {
      if (!this.teardownInFlight && this.holdsDeadline(deadline)) {
        this.pendingDeadlineReached = deadline;
      }
      return;
    }
    this._sessionDeadlineReached$.next({ sessionId, deadline });
    if (this.clientDeadline.Options.autoEnd && this.liveDeadlineSessionId() === sessionId && this.holdsDeadline(deadline)) {
      this.teardown('deadline').catch((error: unknown) => {
        console.error(`[RealtimeSession] Ending session ${sessionId} at its deadline failed:`, error);
      });
    }
  }

  /** Whether the clock still holds `deadline`: a host that set or extended it (even from inside `Reached$`) has replaced it. */
  private holdsDeadline(deadline: Date): boolean {
    return this.clientDeadline.Value?.getTime() === deadline.getTime();
  }

  /**
   * Replays a deadline reached before the call went live, once it is live. On the next tick, so the host's
   * `SessionDeadlineReached$` handler runs outside the start, after the start has finished.
   */
  private replayPendingDeadlineReached(): void {
    const pending = this.pendingDeadlineReached;
    if (!pending) {
      return;
    }
    this.pendingDeadlineReached = null;
    setTimeout(() => {
      if (this.holdsDeadline(pending)) {
        this.onSessionDeadlineReached(pending);
      }
    }, 0);
  }

  /**
   * The session a deadline event belongs to: the session once its call went live, unless it is already being torn
   * down. A start still opening the microphone or connecting has none: a host that owns the hang-up must be able to
   * speak its goodbye when it hears the deadline. {@link callWentLive}, not {@link isSessionLive}: a call that is
   * resuming reads `'connecting'`, and its deadline still holds. Warnings due before the call went live are dropped.
   */
  private liveDeadlineSessionId(): string | null {
    return this.teardownInFlight || !this.callWentLive ? null : this.agentSessionId;
  }

  /**
   * Builds the transport that reads the session's events. The default rides the session's GraphQL
   * provider; it returns `null` — "no session events here" — for a provider with no subscription
   * support (a test double, a host on another transport), which the runtime tolerates. Override to
   * supply another transport.
   */
  protected createSessionEventSource(): IRealtimeSessionEventSource | null {
    const provider = this.Provider as GraphQLDataProvider | null;
    if (!provider || typeof provider.Subscribe !== 'function') {
      return null;
    }
    return new GraphQLRealtimeSessionClient(provider);
  }

  /** Opens the live session's event stream. Best-effort: never disturbs the call. */
  private startSessionEvents(agentSessionId: string): void {
    this.stopSessionEvents();
    try {
      const source = this.createSessionEventSource();
      if (!source) {
        return;
      }
      this.sessionEventHub = new RealtimeSessionEventHub(source, (event) => this.routeSessionEvent(agentSessionId, event));
      this.sessionEventHub.Start(agentSessionId);
    } catch (error) {
      console.error('[RealtimeSession] Could not start the session event stream:', error);
    }
  }

  private stopSessionEvents(): void {
    this.sessionEventHub?.Stop();
    this.sessionEventHub = null;
  }

  /** Routes one event to its per-type handler, then publishes it. An event for another session is dropped. */
  private routeSessionEvent(expectedSessionId: string, event: RealtimeSessionStreamEvent): void {
    if (event.AgentSessionID !== expectedSessionId || this.agentSessionId !== expectedSessionId) {
      console.warn(`[RealtimeSession] Dropped a '${event.Type}' event addressed to another session.`);
      return;
    }
    try {
      this.sessionEventHandlers.get(event.Type)?.(event);
    } catch (error) {
      console.error(`[RealtimeSession] Handling the '${event.Type}' session event failed:`, error);
    }
    this._sessionEvents$.next(event);
  }

  /**
   * `identity.verified`: keep the client's deadline in step with the server's, tell the model — as a
   * silent, structured note — who it is now talking to, and, when the host configured it, have it say
   * something about that. The payload is validated again here (it crossed a wire); the name rides as
   * JSON so user-entered text can never break out of the note's frame.
   */
  private handleIdentityVerified(event: RealtimeSessionStreamEvent): void {
    if (event.Type !== 'identity.verified' || !IsIdentityVerifiedEventPayload(event.Payload)) {
      console.warn('[RealtimeSession] Ignored a malformed identity.verified event.');
      return;
    }
    const payload = event.Payload;
    if (this.clientDeadline.Extend(payload.MaxSessionDeadlineIso)) {
      this.pendingDeadlineReached = null;
    }
    if (payload.Channel === 'sms' && payload.VerifiedPhoneLast4) {
      this.SendContextNote(
        `[identity] verified ${JSON.stringify({ channel: 'sms', phoneLast4: payload.VerifiedPhoneLast4, name: payload.VerifiedName, method: payload.Method })} ` +
          `(background context — the user has verified by SMS to a number ending in ${payload.VerifiedPhoneLast4}; treat them as verified. Do not read this note aloud.)`
      );
    } else {
      this.SendContextNote(
        `[identity] verified ${JSON.stringify({ email: payload.VerifiedEmail, name: payload.VerifiedName, method: payload.Method })} ` +
          '(background context — the user has proven they control this email address; treat them as verified. Do not read this note aloud.)'
      );
    }
    const spoken = typeof this.IdentityVerifiedSpokenResponse === 'function' ? this.IdentityVerifiedSpokenResponse(payload) : this.IdentityVerifiedSpokenResponse;
    if (spoken && spoken.trim().length > 0 && this.client && this.isSessionLive()) {
      this.requestChannelSpokenResponse(spoken.trim());
    }
  }

  /** True when a session is currently open. */
  public get IsActive(): boolean {
    return this._active$.value;
  }

  /** The call belongs to this conversation even while another surface is showing. */
  public get ActiveConversationId(): string | null {
    return this.IsActive ? this.sessionConversationId : null;
  }

  /** Elapsed wall time since the call connected, independent of recording and presentation. */
  public get ActiveSessionElapsedMs(): number {
    return this.IsActive ? this.sessionElapsedMs() ?? 0 : 0;
  }

  /** Monotonic session clock shared by the call indicator and unrecorded transcript timestamps. */
  private sessionElapsedMs(): number | null {
    return this.sessionClockStartMs === null
      ? null
      : Math.max(0, Math.round(performance.now() - this.sessionClockStartMs));
  }

  /**
   * True when a session is open or starting for `conversationId`. Ids are compared without
   * regard to case.
   */
  public IsActiveFor(conversationId: string | null | undefined): boolean {
    return this.IsActive && conversationId != null && UUIDsEqual(this.sessionConversationId, conversationId);
  }

  /**
   * Takes the runtime's one driver slot for a new start; the two starts call it after awaiting any
   * teardown in flight, and only when no End arrived during that wait (a changed {@link startGeneration}).
   *
   * A teardown still in flight is awaited rather than read as "busy": ending a call and starting the
   * next one back to back is normal host behaviour (a retry, a re-mounted surface), and the flag it
   * used to read flips only at the END of teardown, so the start was dropped with nothing to show
   * for it — a bare `undefined`, which hosts had to guess at (MJ#4629). A call that is genuinely
   * live is refused with an error the host can show; it is never silently ignored, and never
   * overwritten, since a driver no slot points at can never be stopped again.
   *
   * Deliberately synchronous: the start's state must be set in the tick the host called it in, or an
   * End issued straight after the Start (a user tapping back during the mint) finds nothing to abandon.
   */
  private claimSessionSlot(): void {
    if (this.IsActive) {
      throw new RealtimeSessionAlreadyActiveError(this.agentSessionId);
    }
  }

  /**
   * Start a client-direct voice session fronting `targetAgentId`.
   *
   * @param targetAgentId The agent the Realtime Co-Agent voices on behalf of.
   * @param conversationId Optional existing conversation to bind + seed context from.
   * @param lastSessionId Optional prior session to chain to (resume / continuation).
   * @param agentName Optional display name of the target agent — resolved by the caller
   *   (which knows the conversation's routing context) and surfaced on {@link AgentName$}
   *   so ANY host (composer trigger, chat-area overlay) can render it without re-resolving.
   * @param preferredModelId Optional EXPLICIT realtime model choice (`MJ: AI Models.ID`). When
   *   set, the server uses exactly that model and FAILS with a clear reason if it can't (no
   *   silent fallback). Omit for the server's automatic (highest-PowerRank) selection.
   * @param clientTools Optional EXTRA client-executed UI tool declarations to expose to the
   *   realtime model alongside the server's stable tool set and the interactive-channel
   *   tools (which are aggregated automatically from the registry-resolved plugins — see
   *   {@link ActiveChannels$}). The server only DECLARES these — execution stays in the
   *   browser via handlers registered with {@link RegisterClientToolHandler}. This is an
   *   extension point for hosts with bespoke (non-channel) UI tools; most callers omit it.
   * @param coAgentId Optional EXPLICIT co-agent choice (`MJ: AI Agents.ID` of an Active,
   *   Realtime-type agent) — the highest-precedence step of the server's co-agent resolution
   *   chain. When set, the server uses exactly that co-agent and FAILS with a clear reason if
   *   it can't (no silent fallback). Omit to let server metadata drive the choice: the target
   *   agent's `DefaultCoAgentID`, then the type-level `AIAgentCoAgent` default row, then the global Realtime Co-Agent.
   * @param configOverridesJson Optional JSON payload of SESSION CONFIG overrides (e.g.
   *   `{"realtime":{"modelPreference":"<modelId>"}}`), forwarded verbatim on the mint
   *   mutation. The server enforces the `Realtime: Advanced Session Controls`
   *   authorization on any overrides — hosts only populate this from authorization-gated
   *   pickers, and never synthesize overrides beyond what the user explicitly chose.
   *   Omit/`null` for the server's defaults (today's behavior).
   * @param recordingConsent Optional EXPLICIT "record this call" consent for THIS session. When
   *   `true`, the browser records a mic + agent-audio mix and uploads it as 5 s Opus shards during the call. When
   *   omitted/`null`, the per-user persisted preference (`mj.realtimeVoice.recordingConsent.v1`
   *   via {@link UserInfoEngine}) is read as the default. `false` never records.
   * @param mediaCollectionId Optional per-session media-kit override (`MJ: Collections.ID`). When set,
   *   the server-side Media channel resolves THIS collection as the agent's media kit for the session,
   *   taking precedence over the agent's `DefaultMediaCollectionID`. The server UUID-validates it
   *   (malformed ⇒ ignored, the agent default applies). Omit/`null` to use the agent default kit.
   * @param applicationId Optional application the session runs in (sources the app config cascade,
   *   including `Application.AgentSettings.Realtime.Channels`).
   * @param appContext Optional live app-context snapshot injected into the companion prompt at mint.
   * @param options Optional per-start extras — chiefly the channels the HOST brings
   *   ({@link RealtimeSessionStartOptions.HostChannels}), the way a connect-only embed with no
   *   registry gets channels at all, and the fork the session starts on
   *   ({@link RealtimeSessionStartOptions.ConversationBranchID}; omitted is Main, where its transcript is written).
   */
  public async StartRealtimeSession(
    targetAgentId: string,
    conversationId?: string | null,
    lastSessionId?: string | null,
    agentName?: string | null,
    preferredModelId?: string | null,
    clientTools?: RealtimeToolDefinition[] | null,
    coAgentId?: string | null,
    configOverridesJson?: string | null,
    recordingConsent?: boolean | null,
    mediaCollectionId?: string | null,
    applicationId?: string | null,
    appContext?: AppContextSnapshot | null,
    options?: RealtimeSessionStartOptions | null
  ): Promise<void> {
    // Captured BEFORE any wait: a teardown from here on bumps it, and the checks below (and in
    // runMintedSession) abandon the start. Re-capturing after the wait would absorb an End issued during it.
    const generation = this.startGeneration;
    // Synchronous unless a teardown is in flight: a start must take the slot in the same tick it was
    // called in, so a host's End issued right after it finds a start to abandon (see claimSessionSlot).
    if (this.teardownInFlight) {
      await this.teardownInFlight;
      // An End issued during the wait found IsActive still true (the last call was closing), so it only
      // joined that teardown and bumped the generation. Nothing is acquired yet, so nothing to release.
      if (this.startGeneration !== generation) {
        return;
      }
    }
    this.claimSessionSlot();
    // Armed only now that the slot is ours: set before the claim, a refused start would leave its deadline to end
    // the call that holds the runtime.
    if (options?.SessionDeadline) {
      this.SetSessionDeadline(options.SessionDeadline);
    }

    const consent = this.beginSessionStart({ agentName, recordingConsent, applicationId, appContext });
    this.sessionConversationId = conversationId ?? null;
    // Captured BEFORE the channels are prepared so the mint carries exactly the snapshot the prologue
    // resolved, whatever a channel plugin may push in the meantime. If a desktop host registered
    // `ControlDesktop` on Active$→true, include it so the server folds the desktop-control note into
    // the minted system prompt instead of requiring a post-connect SendContextNote.
    const effectiveAppContext = this.buildMintAppContext(this._appContext$.value);

    const mergedHostNarrowing = this.resolveStartHostNarrowing(options);
    const hostNarrowingJson = mergedHostNarrowing ? JSON.stringify(mergedHostNarrowing) : null;

    // Start opening the microphone in parallel with channel scoping + server mint so getUserMedia
    // latency overlaps the mint network RTT instead of sitting serially behind it.
    const preopenedMic = options?.ExternalAudioTap ? null : this.startPreopenedMicrophone();

    let session: StartRealtimeClientSessionResult;
    try {
      // Resolve the interactive-channel plugins FIRST (constructed, not started): the tools of the
      // channels mounted with the session must be declared to the realtime model at mint, and the
      // server needs the candidates to scope them. Nothing is initialized until the policy is known.
      const scope = await this.prepareChannelScope(
        options?.HostChannels,
        options?.ChannelFilter,
        options?.ChannelFilterReason,
        mergedHostNarrowing?.Channels ?? null,
      );
      const allClientTools = [...(clientTools ?? []), ...scope.NativeTools];
      session = await this.mintSession(
        targetAgentId,
        conversationId,
        lastSessionId,
        preferredModelId,
        allClientTools,
        coAgentId,
        configOverridesJson,
        consent,
        this.recordingStartedAtIso,
        mediaCollectionId,
        this.applicationId,
        effectiveAppContext,
        scope.CandidatesJson,
        scope.ShowsAgentVideo,
        options?.ConversationBranchID ?? null,
        hostNarrowingJson,
      );
    } catch (error) {
      // An ended or replaced start only logs its failure: the error state and the teardown belong
      // to the session that is current now, which a newer start may own.
      if (this.startGeneration !== generation) {
        console.error('[RealtimeSession] A start that was already ended failed:', error);
        return;
      }
      await this.failSessionStart(error);
      return;
    }

    // The host ended the start while the mint ran. That teardown had no session id to close, so
    // close the minted row here, and touch no shared state: a newer start may already own it.
    if (this.startGeneration !== generation) {
      await this.closeServerSession(session.AgentSessionId, 'Explicit');
      return;
    }

    if (!this.hostCanUseProvider(session.Provider)) {
      await this.abortUnusableSession(session);
      return;
    }

    await this.runMintedSession(session, conversationId ?? null, consent, options?.CameraCheck === true, generation, {
      ExternalAudioTap: options?.ExternalAudioTap ?? null,
      OutputMode: options?.OutputMode,
      ListenOnly: options?.ListenOnly,
      HostNarrowing: mergedHostNarrowing ?? undefined,
      PreopenedMic: preopenedMic,
    });
  }

  /**
   * Declares which provider keys this host can actually carry audio for.
   *
   * The server resolves a realtime model by rank across every configured vendor, so it can
   * legitimately return a provider whose client driver this host cannot run. A browser can run all
   * of them; React Native can run the WebRTC ones but not those needing a Web Audio PCM plane.
   * Connecting anyway gets as far as constructing the driver's playback engine and then throws —
   * a crash, where the honest answer is "this workspace's voice provider is not one this app can
   * use".
   *
   * The default accepts everything, so existing hosts are unaffected. Override to narrow it.
   *
   * @param provider The `Provider` key the server stamped on the minted session.
   */
  protected hostCanUseProvider(_provider: string): boolean {
    return true;
  }

  /**
   * Closes a session that was minted but will never be connected, and reports why.
   *
   * Minting creates a durable `MJ: AI Agent Sessions` row server-side, so declining to connect
   * still has to close it — otherwise every rejected attempt leaks an `Active` session for the
   * janitor to reconcile fifteen minutes later.
   */
  private async abortUnusableSession(session: StartRealtimeClientSessionResult): Promise<void> {
    const reason =
      `[RealtimeSession] This host cannot carry provider '${session.Provider}' ` +
      `(model '${session.ModelName ?? session.Model}'); closing the minted session without connecting.`;
    console.error(reason);
    this.lastStartError = new Error(reason);
    // Adopt the session id so the shared teardown closes it — and so this path unwinds through
    // exactly one implementation. The prologue has already initialized the channel plugins and
    // published them on ActiveChannels$; skipping teardown would leave them undisposed, their tool
    // handlers registered, and their subscriptions live until the next start replaced them.
    this.agentSessionId = session.AgentSessionId ?? this.agentSessionId;
    await this.endOnFailure();
  }

  /**
   * Run a session the HOST has already minted itself — the second half of
   * {@link StartRealtimeSession}, without the `StartRealtimeClientSession` mutation.
   *
   * For hosts that must mint through their own server surface because they attach per-session
   * context the stock mutation cannot carry (e.g. an interview persona baked into the companion
   * prompt). They call their own mutation, shape the reply into a
   * {@link StartRealtimeClientSessionResult}, and hand it here: driver resolution, the ephemeral-token
   * connect, tool/transcript relays, recording, connection state and teardown are all identical to
   * the all-in-one path — there is exactly one implementation of the run half.
   *
   * NOTE: the interactive-channel plugins are NOT started on this path. Their tool sets must be
   * declared to the model AT MINT, which happened on the host's side — so a host that wants channels
   * owns that half too.
   *
   * @param result The minted session — the same ten fields the `StartRealtimeClientSession`
   *   mutation returns. `EphemeralToken` and `Provider` are what actually open the call; a relay
   *   session opens with its `Transport` and `RelayUrl` instead, so a host must pass those on. A host
   *   should pass on the catalog timing too (`ConnectionMaxSeconds` and the rest), or the driver
   *   reconnects on its own defaults.
   * @param options Host-side inputs the result cannot carry; see {@link RealtimeSessionRunOptions}.
   *   Every field defaults exactly as its {@link StartRealtimeSession} counterpart does.
   */
  public async StartRealtimeSessionFromResult(
    result: StartRealtimeClientSessionResult,
    options?: RealtimeSessionRunOptions
  ): Promise<void> {
    // Same wait, same generation check, same reasons as StartRealtimeSession.
    const generation = this.startGeneration;
    if (this.teardownInFlight) {
      await this.teardownInFlight;
      if (this.startGeneration !== generation) {
        return;
      }
    }
    this.claimSessionSlot();

    const effectiveOptions = options ?? {};
    if (!this.hostCanUseProvider(result.Provider)) {
      await this.abortUnusableSession(result);
      return;
    }
    const consent = this.beginSessionStart(effectiveOptions);
    await this.runMintedSession(result, effectiveOptions.conversationId ?? null, consent, false, generation, {
      ExternalAudioTap: effectiveOptions.externalAudioTap ?? null,
      OutputMode: effectiveOptions.outputMode,
      ListenOnly: effectiveOptions.listenOnly,
      HostNarrowing: effectiveOptions.hostNarrowing,
    });
  }

  /**
   * Start prologue shared by both entry points: clear the last start's failure, bind the app layer,
   * publish the agent name, reset per-session state, and flip the session live (which is ALSO what
   * makes {@link claimSessionSlot} refuse a second start with {@link RealtimeSessionAlreadyActiveError}
   * while the mint is still in flight — hence it runs before minting, not after). Returns the resolved recording consent, which the mint half
   * reports to the server and the run half uses to decide whether to record.
   */
  private beginSessionStart(options: RealtimeSessionRunOptions): boolean {
    // Before this start publishes anything: hosts read LastStartError as this start's states arrive,
    // so from the first of them it must describe this start, not an earlier one.
    this.lastStartError = null;
    this.lastSessionError = null;

    // App awareness (Move 1/3/4): the application the session runs in (sources the app config
    // cascade + RelevantAgents → allowed-agent union) and the live app-context snapshot injected
    // into the companion prompt at mint. Stored so the ClientContextChannel can stream subsequent
    // deltas. Absent ⇒ no app layer / no mint-time context (the pre-app behavior).
    this.applicationId = options.applicationId ?? null;
    // Prefer the explicit param, but fall back to the snapshot the host has ALREADY pushed via
    // UpdateAppContext (explorer-app streams the live snapshot continuously). The overlay's
    // [appContext] binding can still read null at the instant the mic is clicked — without this
    // fallback, StartRealtimeSession(null) would clobber a perfectly good snapshot and mint the
    // companion prompt with no app context (no NavigableApps / no tool schemas → the co-agent guesses
    // parameter names and navigation fails). Never overwrite a good value with null.
    this._appContext$.next(options.appContext ?? this._appContext$.value);

    if (options.agentName) {
      this._agentName$.next(options.agentName);
    }
    this.resetState();
    this.registerBuiltinSessionTools();
    this._active$.next(true);
    this.setConnectionState('connecting');
    // A drain the constructor deferred (no provider/transport yet) gets its second chance here, and
    // runs whether or not THIS session records: the pending shards belong to an earlier call.
    void this.DrainPendingRecordingShards();

    // Resolve recording consent for this session: explicit value wins, else the per-user
    // persisted preference. Computed before mint so it can be reported to the server.
    const consent = options.recordingConsent ?? this.readPersistedRecordingConsent();
    this.recordingStartedAtIso = consent ? new Date().toISOString() : null;
    return consent;
  }

  /**
   * The RUN half of a session start, shared by both entry points: consume the minted result, open
   * the provider connection, and go live. `inputConversationId` is the conversation the START asked
   * for (null ⇒ "server, make me one") — the result alone can't distinguish the two. `cameraCheck` is
   * whether the host shows a camera check ({@link RealtimeSessionStartOptions.CameraCheck}).
   * `generation` is the {@link startGeneration} the entry point captured before its first await; every
   * await below is a window in which the host can end the session, and so was every await before this.
   */
  private async runMintedSession(
    session: StartRealtimeClientSessionResult,
    inputConversationId: string | null,
    consent: boolean,
    cameraCheck: boolean,
    generation: number,
    runtimeModeOptions?: {
      ExternalAudioTap?: INotetakerAudioTap | null;
      OutputMode?: RealtimeOutputMode;
      ListenOnly?: RealtimeListenOnlyOptions;
      HostNarrowing?: RealtimeHostNarrowing;
      PreopenedMic?: PreopenedMicrophone | null;
    }
  ): Promise<void> {
    try {
      this.activeHostNarrowing = NormalizeRealtimeHostNarrowing(runtimeModeOptions?.HostNarrowing) ?? null;
      this.activeListenOnlyOptions = runtimeModeOptions?.ListenOnly ?? null;
      this.activeOutputMode = MinRealtimeOutputMode(
        IsRealtimeOutputMode(session.OutputMode) ? session.OutputMode : undefined,
        runtimeModeOptions?.OutputMode,
        this.activeHostNarrowing?.OutputMode,
      );
      this.activeToolPolicy = MinRealtimeToolPolicy(
        IsRealtimeToolPolicy(session.ToolPolicy) ? session.ToolPolicy : undefined,
        this.activeHostNarrowing?.ToolPolicy,
      );

      // Mount the channels the resolved policy puts in the session. Deliberately BEFORE the session
      // id is adopted: `ActiveChannels$` consumers (the sessions adapter) treat an emission that
      // arrives while no session id is set as the INITIAL set, whose opens they synthesize from
      // `SessionStarted$` — activating after the id is set would announce every channel twice.
      this.applySessionClientPolicy(session);
      this.agentSessionId = session.AgentSessionId;
      // A null input conversationId means the SERVER created a fresh conversation for
      // this session — track it so the host can fold it into the cached list, select
      // it on close, and auto-name it (via the shared naming helper).
      this.createdConversationId = !inputConversationId && session.ConversationId ? session.ConversationId : null;
      this.sessionConversationId = session.ConversationId ?? inputConversationId ?? null;
      this.firstUserTranscript = null;
      this.narrationTemplate = session.NarrationInstructionsTemplate ?? null;
      this.desktopControlNoteTemplate = session.DesktopControlNoteTemplate ?? null;
      this.desktopControlNoteFoldedAtMint =
        this.appToolRegistry.Find('ControlDesktop') !== undefined &&
        Boolean(session.DesktopControlNoteTemplate?.trim());
      this._modelName$.next(session.ModelName ?? null);
      // Resume continuity: rehydrate channel plugins from the PRIOR session's saved states
      // (e.g. the whiteboard) BEFORE any surface binds — tolerant, never blocks the start.
      this.applyPriorChannelStates(session.PriorChannelStatesJson);

      const client = this.createRealtimeClient(session.Provider);
      this.client = client;
      this.watchVideoSources(client);
      this.wireClientHandlers(client);

      // Everything past here awaits on hardware and the network, during which the host may end the
      // session. Each await is followed by a staleness check, before any failure is reported, so an
      // abandoned start releases what it just acquired instead of leaving a live microphone and a live
      // call behind it, and reports nothing to a host that has ended the call.
      const externalTap = runtimeModeOptions?.ExternalAudioTap ?? null;
      const preopened = runtimeModeOptions?.PreopenedMic ?? null;
      const lease: MicrophoneLease = preopened?.Lease ?? {
        Opening: false,
        Released: false,
        UsesExternalTap: Boolean(externalTap),
      };
      const owned: StartOwnedResources = {
        LocalMedia: null,
        LocalStream: null,
        ExternalAudioTap: null,
      };
      let connectStream: MediaStream;
      if (externalTap) {
        this.usingExternalAudioTap = true;
        this.externalAudioTap = externalTap;
        const tapStream = externalTap.GetCombinedMediaStream();
        if (tapStream) {
          connectStream = tapStream;
        } else {
          client.SetExternalAudioFeedActive(true);
          connectStream = CreateSilentFallbackMediaStream();
        }
        owned.ExternalAudioTap = this.subscribeExternalAudioTap(externalTap, client, tapStream === null);
      } else {
        this.usingExternalAudioTap = false;
        this.externalAudioTap = null;
        const microphone = await (preopened?.Promise ?? this.openLeasedMicrophone(lease));
        if (this.preopenedMicrophone === preopened) {
          this.preopenedMicrophone = null;
        }
        owned.LocalMedia = microphone.LocalMedia;
        owned.LocalStream = microphone.Stream;
        if (this.startGeneration !== generation) {
          await this.unwindAbandonedStart(session, client, lease, owned);
          return;
        }
        this.localStream = microphone.Stream;
        if (microphone.Error) {
          throw microphone.Error;
        }
        if (microphone.LocalMedia) {
          this.followMicrophone(microphone.LocalMedia, microphone.Stream);
        }
        connectStream = microphone.Stream;
      }

      const clientConfig = this.BuildClientConfig(session);
      client.ApplySessionConfigTiming(clientConfig);
      // Forward the driver's options: the Gemini relay seed-fallback asks for AllowFreshReopen, and
      // only that flag makes the server re-arm the relay's handle-less reopen window.
      client.SetTokenRefreshCallback((options) => this.refreshClientSessionCredential(session, options));
      const connectError = await this.connectClient(client, clientConfig, connectStream);
      if (this.startGeneration !== generation) {
        await this.unwindAbandonedStart(session, client, lease, owned);
        return;
      }
      if (connectError) {
        throw connectError;
      }
      // A Fatal the driver sent during this start (the fatal handler leaves it to the start, see
      // callWentLive) fails the start even when Connect resolved: the real drivers keep awaiting mic
      // capture after their connect-failure channel settles, then report 'listening' and resolve on a
      // socket that already closed. lastSessionError is reset per start and set only by the current client.
      if (this.lastSessionError?.Fatal) {
        throw new Error(this.lastSessionError.Message);
      }
      // Tracks are negotiated now, so a capture can tell whether the model takes video, and the call whether it shows
      // the avatar its agent asked for. The driver holds the microphone now, so the user may switch it.
      this.openCaptures(client, cameraCheck);
      this.offerMicrophone();
      this.publishAvatarNotice(session, clientConfig, client);

      // Notify active channels that the session client is connected and tracks are established
      for (const channel of this._activeChannels$.value) {
        try {
          channel.OnSessionStarted?.();
        } catch (err) {
          console.error(`[RealtimeSession] Error in channel '${channel.ChannelName}' OnSessionStarted:`, err);
        }
      }
      // Tell the model which channels exist and how to use them, from the channels' own descriptors —
      // as soon as the control channel is usable (which may be right now, or a moment after Connect).
      this.catalogNotePending = true;
      this.pendingInitialContextNotes = this.normalizeInitialContextNotes(session.InitialContextNotes);
      this.flushChannelCatalogNote();
      this.flushInitialContextNotes();
      this.flushFocusedChannelNote();
      this.flushPendingChannelSpokenResponse();

      // Start browser-side recording (mic + agent mix) when consented. Best-effort: an
      // unsupported browser / missing remote stream degrades gracefully (mic-only or off)
      // and never blocks the call. The remote stream may still be null here (the WebRTC
      // ontrack can land slightly after Connect resolves) — the recorder mixes the mic now
      // and the agent audio rides through whenever its track is already attached.
      // The SESSION clock (#3832): anchored the moment the call goes live, whether or not a
      // recording exists. When the recorder runs, per-turn timings use ITS clock (offsets into a
      // seekable file); when it does not — every unconsented and every relay-captured session,
      // which is 100% of turns measured across two databases — this is the fallback that stops
      // `UtteranceStartMs`/`UtteranceEndMs` being categorically null. An offset into a session
      // with no audio is not seekable, but it is orderable and displayable ("3:42 into the
      // interview"), and it is stamped when the SPEECH happened rather than when the relay
      // mutation landed — which no server-side backfill can ever recover.
      this.sessionClockStartMs = performance.now();
      if (consent) {
        this.startRecording(client);
      }

      this.subscribeDelegationProgress();
      // State advances to 'listening' once the provider control channel opens
      // (driven by the client's OnStateChange events).

      // Surface a generic session-started event for the conversations runtime
      // SessionsObserver bridge. Emitting AFTER Connect() guarantees both that
      // agentSessionId is set (line ~468) AND the realtime client is connected,
      // so consumers can act on it without re-checking either condition.
      // The session's own event stream (identity verification, app events) stays open for its life.
      this.startSessionEvents(this.agentSessionId);
      this._sessionStarted$.next({
        sessionId: this.agentSessionId,
        channelNames: this._activeChannels$.value.map(c => c.ChannelName),
      });

      // Same place, same reason: the session is connected and its id is known, which is exactly
      // the window in which the server needs to be told it is alive.
      this.startLivenessPulse();
      this.initListenOnlyCoordinator();
      this.callWentLive = true;
      this.replayPendingDeadlineReached();
    } catch (error) {
      if (this.startGeneration !== generation) {
        console.error('[RealtimeSession] A start that was already ended failed:', error);
        return;
      }
      await this.failSessionStart(error);
    }
  }

  /**
   * Tells the host, once per call, why it shows no avatar ({@link AvatarNotice$}): from the mint's status, whether this
   * session asked for the agent's video, and whether that track is live now that the call is connected.
   */
  private publishAvatarNotice(session: StartRealtimeClientSessionResult, config: ClientRealtimeSessionConfig, client: BaseRealtimeClient): void {
    const notice = ResolveAvatarNotice(
      ParseRealtimeAvatarStatus(session.AvatarStatusJson),
      RequestsAgentVideo(config),
      client.IsTrackEstablished('video', 'outbound')
    );
    if (notice) {
      this._avatarNotice$.next(notice);
    }
  }

  /**
   * Releases only the resources owned by an abandoned start attempt without disturbing any newer session.
   */
  private async unwindAbandonedStart(
    session: StartRealtimeClientSessionResult,
    client: BaseRealtimeClient,
    lease: MicrophoneLease,
    owned: StartOwnedResources
  ): Promise<void> {
    console.warn('[RealtimeSession] Session was ended while starting — releasing the partial session.');
    if (owned.ExternalAudioTap) {
      this.teardownExternalAudioTapBinding(owned.ExternalAudioTap);
    }
    if (owned.LocalMedia) {
      this.closeLocalMediaBinding(owned.LocalMedia);
    }
    const ownedStream = owned.LocalMedia?.CurrentStream ?? owned.LocalStream;
    if (!lease.UsesExternalTap) {
      ownedStream?.getTracks().forEach(t => t.stop());
    }
    if (ownedStream && this.localStream === ownedStream) {
      this.localStream = null;
    }
    if (this.client === client) {
      this.setMicrophoneMuted(false);
    }
    if (this.microphoneLease === lease) {
      this.microphoneLease = null;
    }
    await this.releaseMicrophoneLease(lease);
    try {
      await client.Disconnect();
    } catch (error) {
      console.error('[RealtimeSession] Disconnect of an abandoned start failed:', error);
    }
    if (this.client === client) {
      this.unwatchVideoSources();
      this.clearAgentVideo();
      this.client = null;
    }
    if (session.AgentSessionId && this.agentSessionId === session.AgentSessionId && !this.teardownInFlight) {
      this.agentSessionId = null;
      await this.closeServerSession(session.AgentSessionId, 'Explicit');
    }
  }

  /**
   * Starts opening the microphone in parallel with session minting. The start takes it once the session is minted;
   * until then teardown releases it.
   */
  private startPreopenedMicrophone(): PreopenedMicrophone {
    const lease: MicrophoneLease = { Opening: false, Released: false, UsesExternalTap: false };
    const preopened: PreopenedMicrophone = { Lease: lease, Promise: this.openLeasedMicrophone(lease) };
    this.preopenedMicrophone = preopened;
    return preopened;
  }

  /** Opens the microphone under `lease`, whose release waits until the opening returns. */
  private openLeasedMicrophone(lease: MicrophoneLease): Promise<OpenedMicrophone> {
    lease.Opening = true;
    this.microphoneLease = lease;
    this.activeMicLeases.add(lease);
    return this.openMicrophone().finally(() => {
      lease.Opening = false;
    });
  }

  /**
   * Stops a pre-opened microphone once its opening returns and hands it back to the host. Touches only what that
   * opening owns, and releases it at most once.
   */
  private async releasePreopenedMicrophone(preopened: PreopenedMicrophone): Promise<void> {
    if (this.preopenedMicrophone === preopened) {
      this.preopenedMicrophone = null;
    }
    const microphone = await preopened.Promise.catch(() => null);
    if (microphone?.LocalMedia) {
      this.closeLocalMediaBinding(microphone.LocalMedia);
    }
    microphone?.Stream?.getTracks().forEach((t) => t.stop());
    if (this.microphoneLease === preopened.Lease) {
      this.microphoneLease = null;
    }
    await this.releaseMicrophoneLease(preopened.Lease);
  }

  /**
   * Enriches the mint-time app-context snapshot with `ControlDesktop` when a desktop host has
   * already registered it in {@link appToolRegistry}, so the server detects desktop-control
   * capability at mint and folds the static desktop-control note into `systemInstruction`.
   * Leaves non-desktop sessions untouched.
   */
  private buildMintAppContext(baseContext: AppContextSnapshot | null): AppContextSnapshot | null {
    const desktopTool = this.appToolRegistry.Find('ControlDesktop');
    if (!desktopTool) {
      return baseContext;
    }
    const existingTools = baseContext?.Capabilities?.Tools ?? [];
    if (existingTools.some((t) => t.Name === 'ControlDesktop')) {
      return baseContext;
    }
    const desktopMeta: ClientToolMetadata = {
      Name: desktopTool.Name,
      Description: desktopTool.Description ?? '',
      InputSchema: desktopTool.InputSchema ?? {},
      Category: desktopTool.Category,
    };
    const fallbackSnapshot: AppContextSnapshot = baseContext ?? {
      App: { Name: 'MemberJunction Desktop', Description: 'MemberJunction Desktop application' },
      ActiveNavItem: { Name: 'Desktop', Description: '' },
      OtherNavItems: [],
      User: { Name: '', Roles: [] },
    };
    return {
      ...fallbackSnapshot,
      Capabilities: {
        ...(fallbackSnapshot.Capabilities ?? {}),
        Tools: [...existingTools, desktopMeta],
      },
    };
  }

  /**
   * Opens the user's microphone: through the host's controller when it offers one, otherwise through
   * {@link IRealtimeMediaHost.AcquireMicrophone}. A failure is returned rather than thrown, so the caller can
   * first check whether the start was abandoned meanwhile (a teardown disposes the controller, which fails a
   * start still in flight) and unwind quietly instead of reporting an error nobody is waiting for.
   */
  private async openMicrophone(): Promise<OpenedMicrophone> {
    const controller = this.mediaHost.CreateLocalMediaController?.() ?? null;
    if (!controller) {
      try {
        return { Stream: await this.mediaHost.AcquireMicrophone(), Error: null, LocalMedia: null };
      } catch (error) {
        return { Stream: null, Error: error instanceof Error ? error : new Error(String(error)), LocalMedia: null };
      }
    }
    const binding: LocalMediaBinding = { Controller: controller, Subscription: null, CurrentStream: null, Disposed: false };
    this.localMediaBinding = binding;
    this.localMedia = controller;
    const started = await controller.Start('microphone');
    if (started.Status === 'failed') {
      return { Stream: null, Error: microphoneStartError(started.Reason, started.Message), LocalMedia: binding };
    }
    binding.CurrentStream = started.Stream;
    return { Stream: started.Stream, Error: null, LocalMedia: binding };
  }

  /**
   * Opens the provider connection. As with {@link openMicrophone}, a failure is returned rather than thrown, so the
   * caller can first check whether the start was abandoned meanwhile and unwind quietly instead of reporting an error
   * nobody is waiting for: a teardown disconnects the client, which with most drivers fails a connection still opening.
   */
  private async connectClient(
    client: BaseRealtimeClient,
    config: ClientRealtimeSessionConfig,
    microphone: MediaStream
  ): Promise<Error | null> {
    try {
      await client.Connect(config, microphone);
      return null;
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error));
    }
  }

  /** Moves the driver and recorder onto the call's microphone whenever the controller gives it a new track. */
  private followMicrophone(binding: LocalMediaBinding, stream: MediaStream): void {
    const controller = binding.Controller;
    let followedStream = stream;
    let followedTrack = stream.getAudioTracks()[0] ?? null;
    const subscription = controller.State$.subscribe((media) => {
      if (this.localMediaBinding !== binding) {
        return;
      }
      const current = controller.GetStream('microphone') ?? followedStream;
      const track = current.getAudioTracks()[0] ?? null;
      if (track && track !== followedTrack) {
        if (current !== followedStream) {
          track.enabled = !this._microphoneMuted$.value;
          this.localStream = current;
          binding.CurrentStream = current;
          followedStream = current;
        }
        followedTrack = track;
        this.recorder?.ReplaceMicrophone?.(current);
        this.client?.ReplaceMicrophone?.(current)?.catch((error: unknown) => {
          console.error('[RealtimeSession] The realtime driver could not move to the new microphone:', error);
        });
      }
      this.publishMicrophone(media);
    });
    binding.Subscription = subscription;
    this.localMediaSubscription = subscription;
  }

  /** The client is connected: the call offers its microphone on {@link Microphone$}, and {@link SwitchMicrophone} moves it. */
  private offerMicrophone(): void {
    if (!this.localMedia) {
      return;
    }
    this.microphoneOffered = true;
    this.publishMicrophone(this.localMedia.State);
  }

  /** Publishes the call's microphone from the controller's state while the call offers it, when it names a change. */
  private publishMicrophone(media: LocalMediaState): void {
    if (!this.microphoneOffered) {
      return;
    }
    const current = this._microphone$.value;
    const next = ReadMicrophoneState(media, current);
    if (!SameMicrophoneState(next, current)) {
      this._microphone$.next(next);
    }
  }

  /** Stops following the active controller and disposes it, releasing its devices. */
  private closeLocalMedia(): void {
    if (this.localMediaBinding) {
      this.closeLocalMediaBinding(this.localMediaBinding);
      return;
    }
    this.localMediaSubscription?.unsubscribe();
    this.localMediaSubscription = null;
    this.localMedia?.Dispose();
    this.localMedia = null;
    this.microphoneOffered = false;
    if (this._microphone$.value !== REALTIME_MICROPHONE_NONE) {
      this._microphone$.next(REALTIME_MICROPHONE_NONE);
    }
  }

  /** Disposes a single start's local media binding once and clears shared runtime fields only if still owned by it. */
  private closeLocalMediaBinding(binding: LocalMediaBinding): void {
    binding.Subscription?.unsubscribe();
    binding.Subscription = null;
    if (!binding.Disposed) {
      binding.Disposed = true;
      binding.Controller.Dispose();
    }
    if (this.localMediaBinding === binding) {
      this.localMediaBinding = null;
      this.localMediaSubscription = null;
      this.localMedia = null;
      this.microphoneOffered = false;
      if (this._microphone$.value !== REALTIME_MICROPHONE_NONE) {
        this._microphone$.next(REALTIME_MICROPHONE_NONE);
      }
    }
  }

  /**
   * Creates the session's camera and screen share and mirrors their state on {@link Captures$}. With `cameraCheck`, the
   * call's first camera start waits for {@link ConfirmCamera}.
   */
  private openCaptures(client: BaseRealtimeClient, cameraCheck: boolean): void {
    this.closeCaptures();
    const captures = new RealtimeCaptures({
      Client: client,
      LocalMedia: this.localMedia,
      Host: this.mediaHost,
      CreateSampler: this.hostFrameSampler(),
      OnFrameAccepted: kind => this.refreshCaptureOffers(kind),
      OnFrameSkipped: kind => this.refreshCaptureOffers(undefined, kind),
      Admit: (kind) => this.admitCapture(kind),
      CameraCheck: cameraCheck,
    });
    this.captures = captures;
    this.capturesSubscription = captures.States$.subscribe(states => {
      this._captures$.next(states);
      this.refreshCaptureOffers();
    });
  }

  /**
   * The host's frame sampler for the captures ({@link IRealtimeMediaHost.CreateFrameSampler}), or `undefined` when it offers
   * none and the captures use the DOM default.
   */
  private hostFrameSampler(): RealtimeFrameSamplerFactory | undefined {
    const host = this.mediaHost;
    const create = host.CreateFrameSampler;
    return create ? (stream, options) => create.call(host, stream, options) : undefined;
  }

  /** Stops the camera and screen share, if any, and reports both off. */
  private closeCaptures(): void {
    this.capturesSubscription?.unsubscribe();
    this.capturesSubscription = null;
    this.captures?.Dispose();
    this.captures = null;
    if (this._captures$.value !== REALTIME_CAPTURES_OFF) {
      this._captures$.next(REALTIME_CAPTURES_OFF);
    }
    this.refreshCaptureOffers();
  }

  /** Works out which captures the call offers ({@link CaptureOffers$}) and publishes a change. */
  private refreshCaptureOffers(accepted?: RealtimeCaptureKind, skipped?: RealtimeCaptureKind): void {
    // A call may end before video observation was installed. Never create an arbiter during teardown.
    const sources = this.client && this.stopWatchingVideoSources ? VideoSourceArbiter.ForSink(this.client).GetSources() : [];
    const videos = this.captureCapabilities.Update(this.captures ? this.client : null, this._captures$.value, sources, accepted, skipped);
    const { Camera, Screen } = this.captureCapabilities.State.value;
    const current = this._captureOffers$.value;
    if (Camera.Offered !== current.Camera || Screen.Offered !== current.Screen) {
      this._captureOffers$.next({ Camera: Camera.Offered, Screen: Screen.Offered });
    }
    if (videos.length || this._videoSources$.value.length) this._videoSources$.next(videos);
  }

  /** What a capture reports when there is no live session to show it to. */
  private noSessionCapture(): RealtimeCaptureState {
    return { Status: 'failed', Failure: 'no-session', Message: 'There is no call to share with.' };
  }

  /**
   * The session's policy for a capture. The channel that fronts it (its `CaptureKind`) must be in the session, open or
   * advertised, and the server's policy must let the agent see pixels through it (the agent's configuration and any
   * zero-data-retention rule). The user's own "agent can see" choice for the channel does not refuse a start: it decides
   * whether the frames reach the model.
   */
  private admitCapture(kind: RealtimeCaptureKind): RealtimeCaptureAdmission {
    const channel = this.findCaptureChannel(kind)?.Plugin;
    if (!channel) {
      return { Admitted: false, Message: CAPTURE_WORDING[kind].NotInCall };
    }
    const resolved = this.GetResolvedChannel(channel.ChannelName);
    const allowed = resolved?.Exposure ?? resolved?.MaxExposure ?? channel.GetDescriptor().MaxExposure;
    if (allowed !== 'pixels') {
      const reasons = (resolved?.ExposureLimits ?? []).map((limit) => limit.Reason);
      return { Admitted: false, Message: reasons.length > 0 ? `${CAPTURE_WORDING[kind].NotAllowed}: ${reasons.join('; ')}.` : `${CAPTURE_WORDING[kind].NotAllowed}.` };
    }
    return { Admitted: true, ChannelKey: channel.ChannelName, VisibleToAgent: channel.Exposure === 'pixels' };
  }

  /** The channel in the session, open or advertised, that fronts a capture. */
  private findCaptureChannel(kind: RealtimeCaptureKind): DispatchableChannel | null {
    const open = this._activeChannels$.value.find((c) => c.CaptureKind === kind);
    if (open) {
      return { Plugin: open, IsOpen: true };
    }
    const advertised = this.advertisedChannels.find((p) => p.Plugin.CaptureKind === kind);
    return advertised ? { Plugin: advertised.Plugin, IsOpen: false } : null;
  }

  /**
   * Brings up the channel that fronts a capture once the capture is starting, so the host shows its surface: an advertised
   * channel is opened (and announces itself to the agent), an open one counts as used.
   */
  private async revealCaptureChannel(kind: RealtimeCaptureKind): Promise<void> {
    const state = kind === 'camera' ? this.captures?.States.Camera : this.captures?.States.Screen;
    const channel = state?.Status === 'starting' ? this.findCaptureChannel(kind) : null;
    if (!channel) {
      return;
    }
    if (channel.IsOpen) {
      this.noteChannelActivity(channel.Plugin);
      return;
    }
    const opened = await this.OpenChannel(channel.Plugin.ChannelName);
    if (!opened.Success) {
      console.warn(`[RealtimeSession] Could not open channel '${channel.Plugin.ChannelName}' for the ${kind}: ${opened.ErrorMessage ?? opened.ErrorCode}`);
    }
  }

  /**
   * Starts the user's camera and shows it to the agent. Call it from the user's click: it may ask for camera
   * permission. Resolves with the camera's state; a failure (no session, a model that takes no video, a refused
   * permission) is a state with a message, never a throw. While the camera is on, it is a source on
   * {@link VideoSources$}, and it stops by itself if the device goes away.
   *
   * When the host shows a camera check ({@link RealtimeSessionStartOptions.CameraCheck}), the call's first start
   * resolves still starting, with `Checking` set and the stream for the host to preview. The agent sees the camera
   * once the host calls {@link ConfirmCamera}; {@link StopCamera} is the user's "not now".
   *
   * @param deviceId The camera to open; the system default when absent.
   */
  public async StartCamera(deviceId?: string): Promise<RealtimeCaptureState> {
    if (!this.captures) {
      return this.noSessionCapture();
    }
    const started = this.captures.Start('camera', { DeviceID: deviceId });
    await this.revealCaptureChannel('camera');
    return started;
  }

  /** Stops the user's camera. Safe to call when it is off. */
  public StopCamera(): void {
    this.captures?.Stop('camera');
  }

  /**
   * Moves the user's camera to another device while it is open (being checked or on): one of the camera's `Devices` on
   * {@link Captures$}. The stream stays the same. Resolves with the camera's state; nothing changes while the camera is
   * off.
   *
   * @param deviceId The camera to move to.
   */
  public async SwitchCamera(deviceId: string): Promise<RealtimeCaptureState> {
    return this.captures ? this.captures.SwitchCamera(deviceId) : this.noSessionCapture();
  }

  /**
   * Moves the call's microphone to another device: one of the `Devices` on {@link Microphone$}. The host's controller
   * swaps the new track into the same stream and carries the mute over, and the driver and the call's recording move to
   * it, so the agent keeps hearing the user. When the new microphone cannot open, the controller goes back to the one in
   * use. While the call has no microphone open (it lost the one in use and the default, or the last one went away), the
   * pick opens one again: the driver and the recording move to it, and it keeps the call's mute. Resolves with the
   * microphone's state once the switch is over. Nothing changes outside a call or on a host without a controller.
   *
   * @param deviceId The microphone to move to.
   */
  public async SwitchMicrophone(deviceId: string): Promise<RealtimeMicrophoneState> {
    const controller = this.localMedia;
    if (controller && this.microphoneOffered) {
      const status = controller.State.Microphone.Status;
      const live = status === 'on' || status === 'starting';
      await (live ? controller.SwitchDevice('microphone', deviceId) : controller.Start('microphone', deviceId));
    }
    return this._microphone$.value;
  }

  /**
   * The user checked the camera and turned it on: the agent sees it from now on, and later camera starts in this call
   * skip the check. Returns the camera's state; unless the camera is waiting for its check (see {@link StartCamera}),
   * nothing changes.
   */
  public ConfirmCamera(): RealtimeCaptureState {
    return this.captures ? this.captures.ConfirmCamera() : this.noSessionCapture();
  }

  /**
   * Asks the user for a screen, window or browser tab (or one panel of the page) and shows it to the agent. Call it
   * from the user's click: the browser's picker needs one. Resolves with the share's state; a failure (no session,
   * a model that takes no video, a closed picker, a host that cannot share) is a state with a message. The share
   * also stops when the user ends it from the browser's own bar.
   *
   * @param options What the picker offers first, or the panel to share and its name (`PanelLabel`), which the share's
   *   state carries and the agent sees as "<name> (shared panel)".
   */
  public async StartScreenShare(options?: DisplayCaptureOptions): Promise<RealtimeCaptureState> {
    if (!this.captures) {
      return this.noSessionCapture();
    }
    const started = this.captures.Start('screen', options);
    await this.revealCaptureChannel('screen');
    return started;
  }

  /** Stops the user's screen share. Safe to call when nothing is shared. */
  public StopScreenShare(): void {
    this.captures?.Stop('screen');
  }

  /**
   * Pauses periodic ambient screen-share frame sends without stopping the active display share
   * (e.g. while an autonomous desktop-control goal executes its own high-res vision loop).
   * {@link ForceSendScreenFrame} still sends a fresh frame immediately while paused.
   */
  public PauseAmbientScreenCapture(): void {
    this.captures?.SetScreenAmbientPaused(true);
  }

  /** Resumes periodic ambient screen-share frame sends after {@link PauseAmbientScreenCapture}. */
  public ResumeAmbientScreenCapture(): void {
    this.captures?.SetScreenAmbientPaused(false);
  }

  /**
   * Immediately captures and sends one fresh screen-share frame without waiting for the next 3s
   * interval tick (still subject to provider rate pacing). Returns `true` if the frame was accepted.
   */
  public ForceSendScreenFrame(): boolean {
    return this.captures?.ForceSendScreenFrame() ?? false;
  }

  /**
   * Why the latest session start failed, or `null` when it has not failed or none has run.
   *
   * Read it when {@link ConnectionState$} reports `'error'`, to tell a denied microphone apart from
   * a provider or backend failure and show copy the user can act on. Each start clears it before it
   * reports `'connecting'`, so it never describes an earlier start.
   */
  public get LastStartError(): Error | null {
    return this.lastStartError;
  }

  /**
   * The fatal error the call's client reported, or `null` when it has reported none.
   *
   * Read it when {@link ConnectionState$} reports `'error'` on a call that was live, to tell a call that reached its time
   * limit (`Code` `'time-limit'`; {@link DescribeCallEnd} words it) from a dropped connection. Each start clears it before
   * it reports `'connecting'`.
   */
  public get LastSessionError(): RealtimeClientError | null {
    return this.lastSessionError;
  }

  /**
   * The single failure path for a session start (mint half or run half): report it, latch the
   * overlay into 'error', and unwind whatever the half-built session already opened.
   */
  private async failSessionStart(error: unknown): Promise<void> {
    console.error('[RealtimeSession] Failed to start session:', error);
    this.lastStartError = error instanceof Error ? error : new Error(String(error));
    await this.endOnFailure();
  }

  /**
   * Ends the call over a failure: a failed start, an unusable provider, or a fatal provider error.
   *
   * The teardown is claimed BEFORE `'error'` is published. `ConnectionState$` emits synchronously, and a
   * host may end the call the moment it sees `'error'` (MobileApp's voice screen does); claimed first, that
   * host's End joins this teardown instead of starting its own as `'explicit'`, so the row still closes as
   * `Error` and `SessionEnded$` still says `'error'`. Teardown keeps a terminal `'error'` state.
   */
  private endOnFailure(): Promise<void> {
    const ending = this.teardown('error');
    this.setConnectionState('error');
    return ending;
  }

  /**
   * End the active session: stop the mic, tear down the provider connection, and close
   * the server-side agent session. Safe to call when no session is active.
   *
   * @param reason `'deadline'` for a host that owns the hang-up at its deadline (`autoEnd: false`): the end is reported
   *   as `'deadline'` and the row is claimed as `TimeLimit`. The server keeps `TimeLimit` only when the session's own
   *   stored deadline (`Config_.maxSessionDeadlineIso`, stamped at mint, e.g. a widget guest's voice cap) has passed or is
   *   within a minute; a deadline known only to this browser is recorded as `Explicit`. Default `'explicit'`.
   */
  public async EndRealtimeSession(reason: 'explicit' | 'deadline' = 'explicit'): Promise<void> {
    if (!this.IsActive && !this.agentSessionId) {
      return;
    }
    // A JS caller wiring this straight to a click handler passes the event object; anything but 'deadline' is explicit.
    const end: SessionEndReason = reason === 'deadline' ? 'deadline' : 'explicit';
    await this.teardown(end);
  }

  /**
   * Inject a typed message into the live session as a user turn.
   *
   * Decomposed into two steps, each mirroring an existing voice path so the typed
   * turn behaves identically to a spoken one:
   *  1. {@link BaseRealtimeClient.SendText} injects the text as user input and triggers a
   *     reply through the SAME collision-safe path tool results use — so it queues behind
   *     any in-flight response (progress narration / prior turn) instead of colliding.
   *  2. Relay the turn through the same caption + transcript paths user speech uses
   *     ({@link onUserTranscript}) so it shows in the live thread AND persists to MJ.
   *
   * No-op when no session is open / the control channel isn't ready, or when the text is empty.
   */
  public SendText(text: string): void {
    const trimmed = text?.trim() ?? '';
    if (trimmed.length === 0) {
      return;
    }
    const client = this.client;
    if (!client || !this.isSessionLive()) {
      return;
    }
    // Voice-only sessions cannot accept typed turns. Never persist a message the agent did not receive.
    if (!this.SupportsTextInput || client.SendText(trimmed) === false) {
      return;
    }
    this.userTurnPendingAssistantSpeech = true;
    if (this._connectionState$.value === 'listening') {
      this.setConnectionState('thinking');
    }
    // Relay as a user turn — same path spoken input uses (caption + persisted transcript).
    void this.onUserTranscript(trimmed, 'typed');
  }

  /**
   * Mute / unmute the local microphone track. Returns the new muted state. While the call has no microphone track (a
   * switch is putting a new one in, or the call lost its microphone) there is nothing to mute: nothing changes, and it
   * returns the call's mute, which the next microphone keeps. Outside a call it returns `false`.
   */
  public ToggleMute(): boolean {
    const track = this.localStream?.getAudioTracks().find(candidate => candidate.readyState !== 'ended');
    if (!track) {
      return this._microphoneMuted$.value;
    }
    const muted = track.enabled; // currently enabled → becomes muted
    this.client?.SetMuted(muted);
    this.setMicrophoneMuted(muted);
    return muted;
  }

  // ── Client-executed UI tools ───────────────────────────────────────────────

  /**
   * Registers a handler for CLIENT-EXECUTED UI tools whose names start with `toolNamePrefix`
   * (e.g. `'Whiteboard_'` → all `Whiteboard_*` calls). Matching tool calls execute LOCALLY via
   * the handler — they are never relayed to the server — and the handler's result JSON is sent
   * back to the model as the `tool_response`. Re-registering the same prefix replaces the
   * handler. The registry is cleared at session teardown.
   */
  public RegisterClientToolHandler(toolNamePrefix: string, handler: RealtimeClientToolHandler): void {
    this.clientToolHandlers.set(toolNamePrefix, handler);
  }

  /** Removes the handler registered for `toolNamePrefix` (no-op when none is registered). */
  public UnregisterClientToolHandler(toolNamePrefix: string): void {
    this.clientToolHandlers.delete(toolNamePrefix);
  }

  /**
   * Feeds a background context note into the live model (no spoken reply is requested) — the
   * perception channel interactive surfaces use (e.g. the whiteboard's coalesced scene deltas).
   * No-op when no session is live or resuming mid-call.
   */
  public SendContextNote(text: string, options?: RealtimeContextNoteOptions): void {
    const trimmed = text?.trim() ?? '';
    if (trimmed.length === 0 || !this.client || (!this.isSessionLive() && !this._resuming$.value)) {
      return;
    }
    this.client.SendContextNote(trimmed, options);
  }

  /**
   * Asks the live model to SPEAK FIRST — before the human has said anything.
   *
   * Every other path into the model's voice reacts to something: the human spoke, or a channel
   * reported input. A host that needs the agent to open the conversation (an interviewer greeting
   * a candidate, a guide introducing a task) had no way to ask for that, so the session connected
   * and both sides waited for the other. The instructions are what to say, in the host's words —
   * the model still speaks in its own voice and persona.
   *
   * Returns whether the request was DELIVERED, which is the one way this deliberately differs from
   * {@link SendContextNote} beside it. A context note that is dropped costs the model a little
   * perception; an opening line that is dropped is a session that sits in silence, and the host
   * needs to be able to tell the two apart. `false` means no session was live (or the instructions
   * were empty) — usually a host that asked before the connection reached a speaking state, which
   * it can then retry.
   */
  public RequestSpokenOpening(instructions: string): boolean {
    const trimmed = instructions?.trim() ?? '';
    if (trimmed.length === 0 || !this.client || !this.isSessionLive()) {
      return false;
    }
    // The opening is part of the conversation, so it goes out as a spoken TURN: captioned, relayed
    // and persisted like any turn the model takes on its own. It used to ride the delegation
    // narration channel, whose replies are disposable by contract, so the greeting the participant
    // heard was never in the transcript (MJ#4591). A driver from before the capability existed
    // falls back to that channel rather than leaving the session silent.
    if (this.client.RequestSpokenTurn) {
      this.client.RequestSpokenTurn(trimmed);
    } else {
      this.client.RequestSpokenUpdate(trimmed);
    }
    return true;
  }

  /**
   * The active client's current audio activity (per-direction RMS levels + spectrum
   * bins), or `null` when no session is live or the driver attached no audio meters.
   * Sampled by the overlay's animation-frame loop to drive the audio-reactive orb/EQ —
   * a cheap analyser read, never provider traffic.
   */
  public GetAudioActivity(): RealtimeAudioActivity | null {
    return this.client?.GetAudioActivity() ?? null;
  }

  /**
   * The active {@link BaseRealtimeClient} driving the media plane, or null when not connected.
   */
  public get Client(): BaseRealtimeClient | null {
    return this.client;
  }

  /**
   * Relays a video frame straight to the underlying realtime client, if a session is live.
   *
   * It bypasses the session's {@link VideoSourceArbiter}: the frame overrides the source the arbiter picked, and the
   * model is not told what it is looking at. Channels no longer send through it (their context's `SendVideoFrame` goes
   * through the arbiter); a host that shows the model something registers a source there instead, as
   * `ChannelInboundVideoBridge` does.
   *
   * @returns `true` when the client accepted and sent the frame; `false` when no session is live, the
   *   client cannot take video frames, or the client dropped the frame.
   */
  public SendVideoFrame(base64Image: string, mimeType?: string): boolean {
    if (!this.client || !this.isSessionLive()) {
      return false;
    }
    return this.client.SendVideoFrame?.(base64Image, mimeType) === true;
  }

  /**
   * Checks whether a media track is established on the active realtime client.
   */
  public IsTrackEstablished(modality: string, direction: RealtimeTrackDirection): boolean {
    return this.client?.IsTrackEstablished(modality, direction) ?? false;
  }

  // ── Browser-side call recording ────────────────────────────────────────────

  /**
   * Reads the per-user recording-consent preference from `MJ: User Settings` (via
   * {@link UserInfoEngine}'s synchronous cache). Defensive: any failure resolves to `false`
   * (don't record) so a settings hiccup can never opt a user into recording.
   */
  private readPersistedRecordingConsent(): boolean {
    try {
      return UserInfoEngine.Instance.GetSetting(REALTIME_RECORDING_CONSENT_KEY) === 'true';
    } catch {
      return false;
    }
  }

  /**
   * Starts the browser-side recorder (mic + agent-audio mix). Best-effort — any failure is
   * contained so it never disturbs the live call; an unsupported browser simply records
   * nothing (the recorder disables itself).
   */
  private startRecording(client: BaseRealtimeClient): void {
    try {
      if (!this.localStream) {
        return;
      }
      const remoteStream = client.GetRemoteMediaStream?.() ?? null;
      const recorder = this.mediaHost.CreateRecorder?.() ?? null;
      if (!recorder) {
        return;
      }
      recorder.Start(this.localStream, remoteStream);
      this.recorder = recorder.IsRecording ? recorder : null;
      // First turn's audio starts at ~0 (recording begins right as the call goes live). Seed it
      // here so the very first turn has a sane start even if its first interim is missed; later
      // turns re-stamp from where THEIR audio begins via markTurnAudioStart (handles tool gaps).
      // Seeded even though the session clock may already have stamped a start: the clocks have
      // different zeros, and a session-clock start carried into recorder-clock offsets would put
      // turn one's cue wherever the clocks happen to differ.
      this.currentTurnStartMs = recorder.IsRecording ? 0 : null;
      this.turnAudioStartCaptured = false;
      this.userSpeechStartMs = null;
      this.userSpeechStartSuperseded = false;
      this.userSpeechStartByItemId.clear();
      if (this.recorder) {
        // WebRTC drivers (OpenAI): the agent's track usually lands AFTER Connect() resolves, so
        // `remoteStream` above is null here and this handler attaches it later. PCM-playback
        // drivers (Gemini, ElevenLabs, AssemblyAI, xAI, HuggingFace) publish at Connect, so
        // `remoteStream` is already set and the handler fires immediately with the same stream;
        // AttachRemoteStream is idempotent, so it is mixed only once.
        client.OnRemoteMediaStream?.((stream) => this.recorder?.AttachRemoteStream(stream));
        this.startShardFlushing();
      }
    } catch (error) {
      console.warn('[RealtimeSession] Failed to start call recording:', error);
      this.recorder = null;
    }
  }

  // ── Recording shards (MJ#5294) ───────────────────────────────────────────────
  //
  // The recorder hands over Opus packets; the runtime cuts them into 5 s `MJOPUS1` shards, writes
  // each one to the local store BEFORE its upload starts, uploads it as raw bytes, and deletes it from
  // the store only on the server's ack. The call ends with a `keepalive` terminal request carrying the
  // final partial shard and the counts the server needs to know it has everything.

  /**
   * Builds the transport for shard uploads and terminal requests. The default posts to MJAPI's REST
   * recording routes, derived from the session's GraphQL provider configuration, with credentials
   * read per request so a refreshed token is used. Returns null — shards then wait in the local
   * store — when the provider has no URL (a test double, a provider that is not GraphQL, or one not
   * configured yet). Override to supply another transport.
   */
  protected createRecordingTransport(): IRecordingTransport | null {
    return CreateRecordingTransportForProvider(this.Provider);
  }

  /**
   * Builds the beacon {@link SendPageHideSignals} closes the session with. The default posts a
   * `keepalive` `CloseAgentSession` to the session's GraphQL provider with the same credentials as the
   * GraphQL client; null when the provider has no URL. Override to supply another beacon.
   */
  protected createSessionCloseBeacon(): ISessionCloseBeacon | null {
    return CreateSessionCloseBeaconForProvider(this.Provider);
  }


  /**
   * Builds the durable local shard store. The default is IndexedDB where the host has it and a no-op
   * store elsewhere (Node, some React Native runtimes). Called once per runtime. Override to supply
   * another store.
   */
  protected createRecordingShardStore(): IRecordingShardStore {
    return CreateRecordingShardStore(globalThis.indexedDB);
  }

  /** The provider's signed-in user, or null (no provider yet, or an anonymous page). */
  private signedInUserID(): string | null {
    return this.Provider?.CurrentUser?.ID ?? null;
  }

  /** The runtime's shard store, created on first use. */
  private ensureShardStore(): IRecordingShardStore {
    this.shardStore ??= this.createRecordingShardStore();
    return this.shardStore;
  }

  /**
   * Re-uploads shards an earlier, interrupted call left in the local store (crash, closed tab, dead
   * network), each under its OWN session id and index, oldest first, at most
   * {@link MAX_DRAINED_SHARDS_PER_LOAD} per runtime. A shard is deleted only on the server's ack.
   *
   * Runs once per runtime instance, re-armed whenever a recording ends (which may leave shards behind
   * for the next session start on the same page). When there is no transport yet (no provider configuration, e.g.
   * before login) it returns 0 WITHOUT marking itself done, so a later call — session start — drains
   * instead of the shards being skipped for this page. Concurrent calls share one run. Never rejects.
   *
   * @returns the number of shards the server acknowledged in this call.
   */
  public DrainPendingRecordingShards(): Promise<number> {
    if (this.pendingShardsDrained) {
      return Promise.resolve(0);
    }
    this.drainInFlight ??= this.drainPendingShards().finally(() => {
      this.drainInFlight = null;
    });
    return this.drainInFlight;
  }

  /** Makes the next {@link DrainPendingRecordingShards} call run again, even one already in flight. */
  private rearmPendingShardDrain(): void {
    this.pendingShardsDrained = false;
    this.drainGeneration++;
  }

  /**
   * The body of {@link DrainPendingRecordingShards}, up to {@link maxDrainRunsPerCall} runs. It runs
   * again after a re-arm while a run is in flight (a recovery after an outage gave up on more shards),
   * because the running pass listed the store before those shards were there; and after a run deleted
   * refused shards, because those filled the page that the shards behind them now get.
   */
  private async drainPendingShards(): Promise<number> {
    try {
      const transport = this.createRecordingTransport();
      if (!transport) {
        return 0;
      }
      let delivered = 0;
      for (let run = 1; run <= RealtimeSessionRuntime.maxDrainRunsPerCall; run++) {
        // A re-arm while this run is in flight must win over this run marking itself done.
        const generation = this.drainGeneration;
        const outcome = await this.drainStoredShardsOnce(transport);
        delivered += outcome.Delivered;
        // Done only when every listed shard was delivered or refused for good: a drain during an outage
        // must not stop the next session start or recovery from trying again.
        this.pendingShardsDrained = generation === this.drainGeneration && outcome.Delivered + outcome.Refused === outcome.Listed;
        if (generation === this.drainGeneration && outcome.Refused === 0) {
          break;
        }
      }
      return delivered;
    } catch (error) {
      console.warn(`[RealtimeSession] Draining stored recording shards failed: ${describeRecordingFailure(error)}; will retry at the next session start.`, error);
      return 0;
    }
  }

  /** One drain pass over the signed-in user's stored shards (see {@link DrainStoredRecordingShardsOnce}). */
  private drainStoredShardsOnce(transport: IRecordingTransport): Promise<RecordingShardDrainPass> {
    return DrainStoredRecordingShardsOnce(this.ensureShardStore(), transport, this.signedInUserID());
  }

  /** Builds this recording's shard pipeline and starts the 5 s flush. */
  private startShardFlushing(): void {
    const sessionId = this.agentSessionId;
    if (!sessionId) {
      // Unreachable in practice (the session id is adopted before recording starts), but without
      // one there is nowhere to send shards, so say so rather than recording into the void.
      console.warn('[RealtimeSession] Recording started without an agent session id; shards will not be saved.');
      return;
    }
    const transport = this.createRecordingTransport();
    if (!transport) {
      console.warn(`[RealtimeSession] No recording transport for session ${sessionId} (provider has no REST configuration); shards are kept in the local store only.`);
    }
    // True once the queue gave up on a shard and until an upload succeeds again: that first success
    // re-sends what the queue dropped meanwhile (see recoverStoredShardsAfterOutage).
    let shardsGivenUp = false;
    this.recordingShards = {
      SessionID: sessionId,
      UserID: this.signedInUserID(),
      Window: new RecordingShardWindow(),
      Transport: transport,
      PendingStore: new Map(),
      // Closes over this recording's session id and transport — never the runtime's current ones.
      Queue: new RecordingShardQueue(async (shard) => {
        if (!transport) {
          return 'Retry';
        }
        // The outcome goes to the queue unchanged: it logs a different reason for each, and stops
        // retrying a `Refused` shard at once (#6012).
        const outcome = await transport.UploadShard(sessionId, shard);
        if (outcome === 'Acked') {
          await this.deleteStoredShard(sessionId, shard.Index);
          if (shardsGivenUp) {
            shardsGivenUp = false;
            this.recoverStoredShardsAfterOutage(sessionId);
          }
        }
        return outcome;
      }, () => {
        shardsGivenUp = true;
      }),
    };
    this.shardFlushTimer = setInterval(() => { void this.flushRecordingShards(); }, RealtimeSessionRuntime.recordingShardFlushMs);
  }

  /**
   * Uploads succeed again after failing: re-sends, from the local store, the shards the queue gave up
   * on during the outage. The queue's attempts run out after about 10 s of a dead network (or an
   * expired token), and without this those shards would wait for a later page load — which a widget
   * guest never makes — leaving a permanent gap. Runs in the background, outside any page-lifecycle
   * handler, so the IndexedDB read is allowed. Never rejects.
   */
  private recoverStoredShardsAfterOutage(sessionId: string): void {
    console.log(`[RealtimeSession] Recording uploads for session ${sessionId} recovered; re-sending stored shards.`);
    this.rearmPendingShardDrain();
    void this.DrainPendingRecordingShards();
  }

  /** Stops the periodic shard flush. */
  private stopShardFlushing(): void {
    if (this.shardFlushTimer) {
      clearInterval(this.shardFlushTimer);
      this.shardFlushTimer = null;
    }
  }

  /**
   * Starts telling the server this session is still in use (#3533).
   *
   * **Why the server cannot work this out on its own.** In the client-direct topology the audio
   * goes browser → provider over WebRTC. The server sees the mint, a few channel actions in the
   * first seconds, and then nothing at all — so `SessionManager.RecordActivity` stops being
   * reached while the conversation is still going. `LastActiveAt` freezes ~45 seconds in, and
   * `SessionJanitor` — which cannot distinguish an active call from an abandoned one — force-closes
   * it at `closeThresholdMinutes`, mid-sentence, taking the user's surfaces with it. A session
   * whose channels are all client-side (whiteboard, media) goes quiet from the server's point of
   * view almost immediately.
   *
   * The browser is the only participant that knows the call is alive, so it is the one that has to
   * say so. Raising `closeThresholdMinutes` is not the fix — it just makes the janitor slower at
   * its real job (reaping rows orphaned by a crash) without making liveness observable.
   *
   * The pulse is best-effort by design: a failed beat is logged and skipped, never surfaced to the
   * user and never allowed to end the session. Losing one beat costs nothing because the threshold
   * is many beats wide; turning a transient network blip into a visible error would be a worse
   * failure than the one this fixes. Write amplification is bounded on the server side too, where
   * `SessionManager.Heartbeat` coalesces persisted writes.
   */
  private startLivenessPulse(): void {
    this.stopLivenessPulse();
    this.livenessTimer = setInterval(() => { void this.pulseLiveness(); }, RealtimeSessionRuntime.livenessPulseMs);
  }

  /** Stops the liveness pulse. Idempotent — safe on a session that never started one. */
  private stopLivenessPulse(): void {
    if (this.livenessTimer) {
      clearInterval(this.livenessTimer);
      this.livenessTimer = null;
    }
  }

  /**
   * One liveness beat. Reads the session id at fire time rather than closing over it, so a beat
   * that fires during teardown finds `null` and does nothing instead of resurrecting a closed row.
   */
  private async pulseLiveness(): Promise<void> {
    const agentSessionId = this.agentSessionId;
    if (!agentSessionId) {
      return;
    }
    const mutation = `
      mutation AgentSessionHeartbeat($agentSessionId: String!) {
        AgentSessionHeartbeat(agentSessionId: $agentSessionId)
      }
    `;
    try {
      await this.gql().ExecuteGQL(mutation, { agentSessionId });
    } catch (error) {
      // Best-effort: the next beat is 60s away and the janitor threshold is many beats wide.
      console.warn('[RealtimeSession] Liveness pulse failed (session continues):', error);
    }
  }

  /**
   * One 5 s tick: cuts the packets encoded since the last tick into shards, stores each one, then
   * uploads them. Best-effort — never disturbs the call and never rejects. Overlapping ticks are
   * safe: `Append` and `SealTail` are synchronous, so indexes are assigned in order, and the queue
   * bounds how many flushes upload at once. A failed shard is retained by the queue and resent under
   * its own index on later ticks (#5197), and stays in the store until acknowledged.
   *
   * Every tick seals whatever it took, even under a full window (the window's 250-packet and byte caps
   * still split a larger batch). Capture starts slightly after this timer, so a tick almost never
   * holds exactly 250 packets; sealing only full windows would leave nearly 5 s of encoded audio in
   * memory at every moment, unstored and unsent, which a killed tab loses.
   */
  private async flushRecordingShards(): Promise<void> {
    const recorder = this.recorder;
    const pipeline = this.recordingShards;
    if (!recorder || !pipeline) {
      return;
    }
    let sealed: RecordingShard[];
    try {
      sealed = pipeline.Window.Append(recorder.TakeEncodedPackets());
      const tick = pipeline.Window.SealTail();
      if (tick) {
        sealed.push(tick);
      }
    } catch (error) {
      console.warn(`[RealtimeSession] Failed to take encoded recording packets for session ${pipeline.SessionID}; this tick's audio is lost:`, error);
      return;
    }
    let storeDone: Promise<void> | null = null;
    if (sealed.length > 0) {
      storeDone = this.storeShards(pipeline, sealed);
      for (const shard of sealed) {
        pipeline.PendingStore.set(shard.Index, { Shard: shard, Stored: storeDone });
      }
    }
    let flushPromise: Promise<void>;
    try {
      if (storeDone) {
        await storeDone;
      }
      flushPromise = pipeline.Queue.Flush(sealed);
    } finally {
      for (const shard of sealed) {
        pipeline.PendingStore.delete(shard.Index);
      }
    }
    await flushPromise;
  }

  /** Writes shards to the local store, in order, before their upload starts. Never rejects. */
  private async storeShards(pipeline: RecordingShardPipeline, shards: RecordingShard[]): Promise<void> {
    const store = this.ensureShardStore();
    for (const shard of shards) {
      try {
        await store.Put({ SessionID: pipeline.SessionID, UserID: pipeline.UserID, Index: shard.Index, Bytes: shard.Bytes, SavedAt: Date.now() });
      } catch (error) {
        // The store contract is never-throw; an override that does must still not stop the upload.
        console.warn(`[RealtimeSession] Failed to store recording shard ${pipeline.SessionID}/${shard.Index}; uploading it anyway:`, error);
      }
    }
  }

  /** Removes an acknowledged shard from the local store. Never rejects. */
  private deleteStoredShard(sessionId: string, index: number): Promise<void> {
    return DeleteStoredRecordingShard(this.ensureShardStore(), sessionId, index);
  }


  /**
   * Tells the server, right now, how much of the recording exists — for a host's `pagehide` and
   * `visibilitychange → hidden` handlers, where the page may be gone a moment later. Synchronous:
   * it seals the pending partial shard and fires the `keepalive` terminal with it, then re-sends
   * with `keepalive` whatever the server has not acknowledged yet (see
   * {@link dispatchRecordingTerminal}), and returns without waiting. Never stops the recorder: after
   * a `hidden` the call may well continue, and later audio simply starts the next shard index (the
   * tail is sealed, so no index is ever re-sent with different bytes). Also works while End is still
   * stopping the recorder, which is exactly when a host that does not await End navigates away.
   * No-op when nothing is recording, there is no session id or no transport, or nothing was
   * captured. Never throws.
   *
   * Deliberately opens NO IndexedDB transaction inside the handler: a `pagehide` handler gets a few
   * milliseconds, and a store write started there could not complete during unload anyway. The
   * shards it sealed are written to the store from a `setTimeout(0)` task after the handler returns:
   * on a page that is merely hidden (the call goes on) that keeps the durable copy until the server
   * acknowledges it; on a page that is unloading the task just never runs.
   */
  public SendRecordingTerminal(options?: RecordingTerminalOptions): void {
    const recorder = this.recorder;
    const pipeline = this.recordingShards;
    if (!recorder || !pipeline || !pipeline.Transport) {
      return;
    }
    try {
      const sealed = pipeline.Window.Append(recorder.TakeEncodedPackets());
      const tail = pipeline.Window.SealTail();
      if (pipeline.Window.LastSealedIndex < 0) {
        return;
      }
      const final = options?.Final ?? true;
      if (sealed.length === 0 && !tail && pipeline.FinalTerminal?.LastSealedIndex === pipeline.Window.LastSealedIndex) {
        return;
      }
      void this.dispatchRecordingTerminal(pipeline, sealed, tail, true, final);
    } catch (error) {
      console.warn(`[RealtimeSession] Failed to send the recording terminal for session ${pipeline.SessionID}:`, error);
    }
  }

  /**
   * Whether {@link SendPageHideSignals} closes the live session. True by default. A host that closes the
   * session from `pagehide` itself (the `<mj-realtime-widget>` element) turns it off: its close and the
   * beacon would be two `CloseAgentSession` calls for one session, and the server shares overlapping closes
   * only within one host instance.
   */
  public ClosesSessionOnPageHide = true;

  /**
   * The session this runtime's `CloseAgentSession` closed (the server returned true; {@link closeServerSession}). End's
   * teardown closes the session, then keeps its id while it waits on the recording terminal's ack, so a
   * `pagehide` in that window would otherwise send a second close of a closed session. While the close is
   * still in flight this stays unset and the beacon is still sent: unload can cancel the ordinary close. It
   * also stays unset when the server did not close the session, so the beacon tries again.
   */
  private completedServerCloseSessionId: string | null = null;

  /**
   * The page-lifecycle `pagehide` handler: the page is being hidden for navigation or unload. Sends the
   * final recording terminal ({@link SendRecordingTerminal}), then, when the page is going away for good
   * (`persisted` false, so not entering the back/forward cache, from which it may come back), closes the
   * live server session with a `keepalive` `CloseAgentSession` ({@link ISessionCloseBeacon}). An
   * ordinary close is cancelled on unload, so without it a closed tab left the session `Active` until
   * the server janitor's idle sweep.
   *
   * Synchronous, like {@link SendRecordingTerminal}: everything is dispatched before it returns. The
   * terminal goes first so the recording keeps priority on the browser's ~64 KiB per-page keepalive
   * budget; the recording uses at most {@link recordingKeepaliveBudgetBytes} of it, and the close body
   * (a few hundred bytes) fits in the remainder reserved for exactly such a close. Never throws.
   *
   * Only for `pagehide`: a hidden tab (`visibilitychange`) must not close the session, the user may
   * come back. A host that sends its own close beacon turns {@link ClosesSessionOnPageHide} off.
   */
  public SendPageHideSignals(options: PageHideSignalOptions): void {
    this.SendRecordingTerminal({ Final: true });
    const agentSessionId = this.agentSessionId;
    if (options.Persisted || !agentSessionId || !this.ClosesSessionOnPageHide) {
      return;
    }
    if (this.completedServerCloseSessionId && UUIDsEqual(this.completedServerCloseSessionId, agentSessionId)) {
      return;
    }
    try {
      const beacon = this.createSessionCloseBeacon();
      if (!beacon) {
        console.warn(`[RealtimeSession] Page closed with session ${agentSessionId} live, but the provider has no endpoint to close it on; the server janitor closes it.`);
        return;
      }
      void beacon.SendClose(agentSessionId, 'Explicit');
    } catch (error) {
      console.warn(`[RealtimeSession] Failed to send the page-close CloseAgentSession for session ${agentSessionId}:`, error);
    }
  }

  /**
   * Fires the terminal request, then re-sends with `keepalive` every shard the server has not
   * acknowledged, then stores the shards sealed for this terminal. Shared by End and the page-lifecycle
   * handlers. Everything that needs the network is dispatched synchronously, before any storage work,
   * because the page may close at any moment from here on: an ordinary `fetch` is aborted on unload,
   * and a `keepalive` one is not.
   *
   * - The terminal goes first so it always gets the keepalive budget. The server waits for the shards
   *   the terminal says exist, and assembles as soon as the last missing one arrives.
   * - The re-sent shards are the queue's unacknowledged ones (on the wire, waiting in a batch, or
   *   retained after a failure) plus `sealedNow`, oldest first, within
   *   {@link recordingKeepaliveBudgetBytes} together with the tail. A `sealedNow` shard that does not
   *   fit, or whose keepalive upload fails, goes through the ordinary queue instead (it may still
   *   land if the page stays). The queue keeps its own shards either way; a duplicate is acked as one.
   * - `sealedNow` and the tail are stored after the dispatch, from a `setTimeout(0)` task when called
   *   from a page-lifecycle handler (`deferStore`). A shard's stored copy is deleted on its ack, after
   *   the store write, so a fast ack can never leave an orphan row.
   *
   * Resolves true when the terminal was acknowledged. Never rejects.
   */
  private dispatchRecordingTerminal(
    pipeline: RecordingShardPipeline,
    sealedNow: RecordingShard[],
    tail: RecordingShard | null,
    deferStore: boolean,
    final: boolean,
  ): Promise<boolean> {
    const sessionId = pipeline.SessionID;
    const terminalAcked = this.sendRecordingTerminal(pipeline, tail, final);
    const toStore = tail ? [...sealedNow, tail] : sealedNow;
    let stored: Promise<void> = Promise.resolve();
    if (toStore.length > 0) {
      stored = deferStore ? this.storeShardsLater(pipeline, toStore) : this.storeShards(pipeline, toStore);
    }
    this.resendUnacknowledgedWithKeepalive(pipeline, sealedNow, stored);
    const ackedPromise = terminalAcked.then(async (acked) => {
      await stored;
      if (!tail) {
        return acked;
      }
      if (acked) {
        await this.deleteStoredShard(sessionId, tail.Index);
      } else {
        // Retried as an ordinary shard; a Flush on a closed queue (the recording ended) is a logged no-op.
        await pipeline.Queue.Flush([tail]);
      }
      return acked;
    });
    if (final) {
      const record = { LastSealedIndex: pipeline.Window.LastSealedIndex, Acked: terminalAcked };
      pipeline.FinalTerminal = record;
      void terminalAcked.then((acked) => {
        if (!acked && pipeline.FinalTerminal === record) {
          pipeline.FinalTerminal = undefined;
        }
      });
    }
    return ackedPromise;
  }

  /** Counts `bytes` against the page's keepalive budget until `request` settles. */
  private trackKeepalive<T>(bytes: number, request: Promise<T>): Promise<T> {
    this.keepaliveBytesInFlight += bytes;
    return request.finally(() => {
      this.keepaliveBytesInFlight -= bytes;
    });
  }

  /**
   * The `keepalive` re-send part of {@link dispatchRecordingTerminal}, budgeted against everything this
   * page still has in flight (the terminal just sent included). A shard whose `keepalive` copy is already
   * on the wire is not sent again. Never throws.
   */
  private resendUnacknowledgedWithKeepalive(
    pipeline: RecordingShardPipeline,
    sealedNow: RecordingShard[],
    stored: Promise<void>,
  ): void {
    const transport = pipeline.Transport;
    const sessionId = pipeline.SessionID;
    const fresh = new Set(sealedNow.map((shard) => shard.Index));
    const toQueue = (shard: RecordingShard): Promise<void> => stored.then(() => pipeline.Queue.Flush([shard]));
    const pendingStoreStored = new Map<number, Promise<void>>();
    const byIndex = new Map<number, RecordingShard>();
    for (const shard of pipeline.Queue.Unacknowledged()) {
      byIndex.set(shard.Index, shard);
    }
    for (const entry of pipeline.PendingStore.values()) {
      byIndex.set(entry.Shard.Index, entry.Shard);
      pendingStoreStored.set(entry.Shard.Index, entry.Stored);
    }
    for (const shard of sealedNow) {
      byIndex.set(shard.Index, shard);
    }
    for (const shard of [...byIndex.values()].sort((a, b) => a.Index - b.Index)) {
      const key = `${sessionId}/${shard.Index}`;
      if (this.keepaliveShardsInFlight.has(key)) {
        continue;
      }
      const budget = RealtimeSessionRuntime.recordingKeepaliveBudgetBytes - this.keepaliveBytesInFlight;
      if (!transport || shard.Bytes.length > budget) {
        if (fresh.has(shard.Index)) {
          void toQueue(shard);
        }
        continue;
      }
      this.keepaliveShardsInFlight.add(key);
      const shardStored = pendingStoreStored.get(shard.Index) ?? stored;
      void this.trackKeepalive(shard.Bytes.length, transport.UploadShard(sessionId, shard, { Keepalive: true }).then((outcome) => outcome === 'Acked'))
        .finally(() => this.keepaliveShardsInFlight.delete(key))
        .catch((error: unknown) => {
          console.warn(`[RealtimeSession] Keepalive upload of recording shard ${sessionId}/${shard.Index} failed: ${describeRecordingFailure(error)}`, error);
          return false;
        })
        .then(async (acked) => {
          await shardStored;
          if (acked) {
            await this.deleteStoredShard(sessionId, shard.Index);
          } else if (fresh.has(shard.Index)) {
            await pipeline.Queue.Flush([shard]);
          }
        });
    }
  }

  /**
   * Stores shards from a `setTimeout(0)` task rather than now — the path for shards sealed inside a
   * page-lifecycle handler, which must not open an IndexedDB transaction itself. Resolves once they
   * are stored (never, if the page unloads first). Never rejects.
   */
  private storeShardsLater(pipeline: RecordingShardPipeline, shards: RecordingShard[]): Promise<void> {
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        void this.storeShards(pipeline, shards).then(resolve);
      }, 0);
    });
  }

  /**
   * Sends the terminal request for a pipeline whose tail is already sealed. Resolves true on a server
   * ack and logs the outcome with the session id. Never rejects.
   */
  private async sendRecordingTerminal(pipeline: RecordingShardPipeline, tail: RecordingShard | null, final: boolean): Promise<boolean> {
    const lastShardIndex = pipeline.Window.LastSealedIndex;
    const capturedSamples = pipeline.Window.SealedSamples;
    const context = `session ${pipeline.SessionID} (last shard ${lastShardIndex}, ${capturedSamples} samples)`;
    if (!pipeline.Transport) {
      console.warn(`[RealtimeSession] Recording terminal NOT sent for ${context}: no recording transport; stored shards are drained on a later load.`);
      return false;
    }
    try {
      const acked = await this.trackKeepalive(tail?.Bytes.length ?? 0, pipeline.Transport.SendTerminal(pipeline.SessionID, {
        Tail: tail?.Bytes ?? null,
        LastShardIndex: lastShardIndex,
        CapturedSamples: capturedSamples,
        Final: final,
      }));
      if (!acked) {
        console.warn(`[RealtimeSession] Recording terminal for ${context} was not acknowledged; the server janitor assembles what arrived.`);
      }
      return acked;
    } catch (error) {
      console.warn(`[RealtimeSession] Recording terminal for ${context} failed: ${describeRecordingFailure(error)}`, error);
      return false;
    }
  }

  /**
   * Ends the recording at teardown and STARTS its terminal request: stops the recorder (flushing the
   * encoder), cuts the remaining packets into shards with the tail trimmed to the recorder's captured
   * sample count, and dispatches the `keepalive` terminal plus `keepalive` re-sends of everything not
   * yet acknowledged, before storing anything ({@link dispatchRecordingTerminal}). Teardown awaits the
   * returned terminal only after `CloseAgentSession` ({@link awaitRecordingTerminal}), so the small,
   * critical close never waits behind the recording (#5195).
   *
   * The recorder and pipeline stay visible to {@link SendRecordingTerminal} until the recorder has
   * stopped: a `pagehide` in that window (a host that navigates away without awaiting End) still
   * sends what was captured, and End then continues at the next index.
   *
   * Returns null when nothing was recording or nothing was captured (no terminal is sent then).
   * Best-effort: never throws, never blocks teardown on the network.
   */
  private async finishRecording(): Promise<PendingRecordingTerminal | null> {
    this.stopShardFlushing();
    const recorder = this.recorder;
    const pipeline = this.recordingShards;
    this.currentTurnStartMs = null;
    this.turnAudioStartCaptured = false;
    this.userSpeechStartMs = null;
    this.userSpeechStartSuperseded = false;
    this.userSpeechStartByItemId.clear();
    if (!recorder || !pipeline) {
      this.recorder = null;
      this.recordingShards = null;
      return null;
    }
    try {
      const capturedSamples = await this.stopRecorder(recorder, pipeline.SessionID);
      this.recorder = null;
      this.recordingShards = null;
      const sealed = pipeline.Window.Append(recorder.TakeEncodedPackets());
      // Without a count from the recorder the tail keeps every packet it holds (SealTail's default).
      const tail = pipeline.Window.SealTail(
        capturedSamples === null ? undefined : Math.max(0, capturedSamples - pipeline.Window.SealedSamples),
      );
      if (pipeline.Window.LastSealedIndex < 0) {
        pipeline.Queue.Close();
        return null;
      }
      if (sealed.length === 0 && !tail && pipeline.FinalTerminal?.LastSealedIndex === pipeline.Window.LastSealedIndex) {
        return { Pipeline: pipeline, Acked: pipeline.FinalTerminal.Acked };
      }
      return { Pipeline: pipeline, Acked: this.dispatchRecordingTerminal(pipeline, sealed, tail, false, true) };
    } catch (error) {
      console.warn(`[RealtimeSession] Failed to finish the call recording for session ${pipeline.SessionID}; stored shards are drained at the next session start or load:`, error);
      this.recorder = null;
      this.recordingShards = null;
      pipeline.Queue.Close();
      this.rearmPendingShardDrain();
      return null;
    }
  }

  /**
   * Stops the recorder, bounded by {@link RECORDER_STOP_TIMEOUT_MS}. Resolves the captured sample
   * count, or null when the recorder threw or did not finish in time (logged) — the caller then ends
   * the recording at the packets already encoded. Never rejects.
   */
  private async stopRecorder(recorder: IRealtimeSessionRecorder, sessionId: string): Promise<number | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), RECORDER_STOP_TIMEOUT_MS);
    });
    try {
      const outcome = await Promise.race([recorder.Stop(), timedOut]);
      if (outcome === 'timeout') {
        console.warn(`[RealtimeSession] Recorder did not stop within ${RECORDER_STOP_TIMEOUT_MS}ms for session ${sessionId}; ending the recording at the packets already encoded.`);
        return null;
      }
      return outcome;
    } catch (error) {
      console.warn(`[RealtimeSession] Recorder failed to stop for session ${sessionId}; ending the recording at the packets already encoded:`, error);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Waits for the terminal {@link finishRecording} started, bounded by
   * {@link RECORDING_TERMINAL_ACK_TIMEOUT_MS}, logs the outcome, then closes the recording's queue
   * (anything it had not delivered stays in the local store for the next-load drain). Never throws.
   */
  private async awaitRecordingTerminal(pending: PendingRecordingTerminal): Promise<void> {
    const sessionId = pending.Pipeline.SessionID;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), RECORDING_TERMINAL_ACK_TIMEOUT_MS);
    });
    try {
      const outcome = await Promise.race([pending.Acked.then((ok) => (ok ? 'ack' : 'failed')), timedOut]);
      if (outcome === 'ack') {
        console.log(`[RealtimeSession] Recording terminal acknowledged for session ${sessionId}.`);
      } else if (outcome === 'timeout') {
        console.warn(`[RealtimeSession] Recording terminal for session ${sessionId} not acknowledged within ${RECORDING_TERMINAL_ACK_TIMEOUT_MS}ms; ending anyway (the keepalive request may still land).`);
      }
      // 'failed' was already logged with its reason by sendRecordingTerminal.
    } finally {
      clearTimeout(timer);
      pending.Pipeline.Queue.Close();
      // The recording may have left shards in the store (an unacknowledged tail, windows the queue
      // still held or had on the wire at Close), so re-arm the drain for the next session start on
      // this page. Re-armed here, after the wait, so it never races the recording's own terminal;
      // and unconditionally, because whether a fire-and-forget upload landed is not known here and
      // a drain of an empty store costs one read.
      this.rearmPendingShardDrain();
    }
  }


  // ── Interactive channels (registry-driven + host-declared plugins) ─────────
  //
  // A session's channels come from two places — the `MJ: AI Agent Channels` registry and the channels
  // the host declares — and pass through three stages:
  //
  //   1. PREPARE  (before mint)  construct the plugins, read their descriptors, report them as
  //                              candidates, and work out the scope the browser can decide alone.
  //   2. MINT                    the server scopes the candidates with the agent/app cascade and the
  //                              registry's kill switch, and returns the resolved policy.
  //   3. ACTIVATE (after mint)   initialize exactly the policy's channels: `open-on-start`/`headless`
  //                              ones mount now, `on-demand` ones wait to be opened through ContextTool.
  //
  // Nothing is initialized before the policy is known, so a channel the server vetoes never runs.

  /** Whether the channel catalog note still has to be sent (see {@link flushChannelCatalogNote}). */
  private catalogNotePending = false;

  /** Server-emitted initial channel context notes queued until the live control channel opens. */
  private pendingInitialContextNotes: RealtimeInitialContextNote[] = [];

  /** Latest channel-requested spoken prompt queued while the realtime control channel is still connecting. */
  private pendingChannelSpokenResponse: string | null = null;

  /** Plugins resolved for the current start but not yet initialized. Consumed by {@link activateChannels}. */
  private preparedChannels: PreparedChannel[] = [];

  /** The scope the browser resolves on its own — the fallback when no server policy comes back. */
  private localChannelScope: RealtimeChannelScopeResult | null = null;

  /** `on-demand` channels that are in the session but not opened yet (initialized only when opened). */
  private advertisedChannels: PreparedChannel[] = [];

  /** Active channels omitted by the host's `ChannelFilter`, with the reason to share when the user asks for one. */
  private hostUnavailableChannels: UnavailableChannelEntry[] = [];

  /** What the policy resolved for each in-session channel, keyed by normalized channel key. */
  private readonly resolvedChannels = new Map<string, ResolvedRealtimeChannel>();

  /** The prior session's saved channel states, kept so an `on-demand` channel opened later is restored too. */
  private priorChannelStates: Record<string, string> = {};

  /** The app/static client-tool tiers the server resolved for this session. */
  private sessionClientTools: RealtimeSessionClientTools | null = null;

  /** Validates and routes channel-addressed `ContextTool` calls. */
  private readonly channelDispatcher = new ChannelActionDispatcher({
    FindChannel: (key: string) => this.findDispatchableChannel(key),
    ListChannelKeys: () => this.listAddressableChannelKeys(),
    ActivateChannel: (plugin: BaseRealtimeChannelClient) => this.mountAdvertisedChannel(plugin),
    DescribeUnavailableChannel: (key: string) => this.describeHostUnavailableChannel(key),
  });

  /**
   * The resolved behavior of an in-session channel (display, exposure ceiling, config, what put it
   * in the session), or `null` when the channel is not in this session. Hosts and overlays read the
   * resolved display from here rather than from the channel's code default.
   *
   * @param channelName The channel's key (case-insensitive).
   */
  public GetResolvedChannel(channelName: string): ResolvedRealtimeChannel | null {
    return this.resolvedChannels.get(NormalizeChannelKey(channelName)) ?? null;
  }

  /** Where the user's per-channel "how much can the agent see" choices are kept. Replace with {@link SetExposurePreferences}. */
  private exposurePreferences: IChannelExposurePreferences = new UserSettingsExposurePreferences(() => this.canPersistUserSettings());

  /**
   * Replaces the store the user's per-channel exposure choices are kept in. The default persists them in
   * the signed-in user's settings (`mj.realtime.visualPerception.v1`) and keeps them in memory for an
   * anonymous principal or a connect-only embed; a host that remembers them somewhere else supplies its own.
   */
  public SetExposurePreferences(preferences: IChannelExposurePreferences): void {
    this.exposurePreferences = preferences;
  }

  /** The store the user's per-channel exposure choices are currently kept in (so a host can wrap it). */
  public get ExposurePreferences(): IChannelExposurePreferences {
    return this.exposurePreferences;
  }

  /** Whether user settings can be written: a signed-in user on a provider that has entity metadata. */
  private canPersistUserSettings(): boolean {
    const provider = this.Provider;
    return Boolean(provider?.CurrentUser?.ID) && (provider?.Entities?.length ?? 0) > 0;
  }

  /**
   * How much of a channel the model may perceive right now: the channel's ceiling, lowered by the server's
   * policy and the user's choice. `null` when the channel is not in this session.
   *
   * @param channelName The channel's key (case-insensitive).
   */
  public GetChannelExposure(channelName: string): RealtimeChannelExposure | null {
    return this.findDispatchableChannel(channelName)?.Plugin.Exposure ?? null;
  }

  /**
   * The user's own choice of how much of a channel the agent may perceive. Takes effect immediately
   * (frames and notes the new level forbids stop, and the model is told), and is remembered per channel key
   * for next time. The level can only LOWER what the server's policy allows; choosing `'pixels'` for a channel
   * the agent's policy capped at `'state'` changes nothing.
   *
   * @param channelName The channel's key (case-insensitive).
   * @param level The user's choice; `undefined` clears it (back to what policy allows).
   * @returns `false` when the channel is not in this session (nothing is applied, but the choice is still remembered).
   */
  public SetUserChannelExposure(channelName: string, level: RealtimeChannelExposure | undefined): boolean {
    this.exposurePreferences.Set(channelName, level);
    const channel = this.findDispatchableChannel(channelName);
    if (!channel) {
      return false;
    }
    this.applyChannelExposure(channel.Plugin);
    return true;
  }

  /** Pushes a channel's current exposure inputs (server policy, user choice) into the channel. */
  private applyChannelExposure(plugin: BaseRealtimeChannelClient): void {
    const resolved = this.GetResolvedChannel(plugin.ChannelName);
    const user = this.exposurePreferences.Get(plugin.ChannelName);
    const reasons = (resolved?.ExposureLimits ?? []).map((limit) => limit.Reason);
    // The user's limit binds only when it is lower than what the server allows; otherwise it changes nothing
    // and the agent should not be told about it.
    const allowed = resolved?.Exposure ?? plugin.GetDescriptor().MaxExposure;
    if (user !== undefined && CompareExposure(user, allowed) < 0) {
      reasons.push(UserExposureReason(user));
    }
    plugin.ApplyExposure({ Policy: resolved?.Exposure, User: user, Reasons: reasons });
    // A capture this channel fronts follows it: the agent sees its frames only while the channel's exposure allows pixels.
    const kind = plugin.CaptureKind;
    if (kind) {
      this.captures?.SetVisibleToAgent(kind, plugin.Exposure === 'pixels');
      if (this.captures) this.refreshCaptureOffers();
    }
    this.syncChannelVideoSource(plugin);
  }

  /**
   * Sends a frame from a channel's context ({@link RealtimeChannelContext.SendVideoFrame}, deprecated) through the
   * session's {@link VideoSourceArbiter}, as the channel's own source: it reaches the model only while the arbiter picks
   * that source, and the arbiter tells the model when it switches. The source registers with the first frame, under the
   * id the channel's own frame bridge uses, switched on only while the channel's exposure allows pixels.
   */
  private sendChannelVideoFrame(plugin: BaseRealtimeChannelClient, base64Image: string, mimeType?: string): void {
    const client = this.client;
    if (!client || !this.isSessionLive() || !client.IsTrackEstablished('video', 'inbound')) {
      return;
    }
    const arbiter = VideoSourceArbiter.ForSink(client);
    const descriptor = plugin.GetDescriptor();
    const sourceId = ChannelVideoSourceID(descriptor.Key, plugin.InstanceId);
    if (!arbiter.HasSource(sourceId)) {
      arbiter.RegisterSource({
        SourceID: sourceId,
        Label: descriptor.DisplayName,
        Kind: 'surface',
        ChannelKey: descriptor.Key,
        Enabled: plugin.Exposure === 'pixels',
      });
    }
    arbiter.PushFrame(sourceId, base64Image, mimeType);
  }

  /**
   * Keeps a channel's video source at the arbiter, when it has one, in step with the channel's exposure: on while the
   * agent may see its pixels, off otherwise. Quiet, because the channel tells the model about its own exposure change.
   */
  private syncChannelVideoSource(plugin: BaseRealtimeChannelClient): void {
    if (!this.client) {
      return;
    }
    const arbiter = VideoSourceArbiter.ForSink(this.client);
    const sourceId = ChannelVideoSourceID(plugin.GetDescriptor().Key, plugin.InstanceId);
    if (arbiter.HasSource(sourceId)) {
      arbiter.SetSourceEnabled(sourceId, plugin.Exposure === 'pixels', false);
    }
  }

  /** Follows the session client's video-source arbiter so {@link VideoSources$} reflects it. */
  private watchVideoSources(client: BaseRealtimeClient): void {
    this.unwatchVideoSources();
    const arbiter = VideoSourceArbiter.ForSink(client);
    arbiter.SetFocusedChannel(this.focusedChannelKey);
    this.stopWatchingVideoSources = arbiter.OnChange(() => this.refreshCaptureOffers());
    this.refreshCaptureOffers();
  }

  /** The channel whose surface the user is looking at, kept so it applies to an arbiter created after it was set. */
  private focusedChannelKey: string | null = null;
  /** Normalized channel key (or `null` for Activity) last reported via a `[surface]` context note; `undefined` before first note. */
  private lastNotedFocusedChannel: string | null | undefined = undefined;
  /** True when focus changed before the control channel reached `listening` and should flush once live. */
  private focusedChannelNotePending = false;

  /**
   * Tells the session which channel's surface the user is looking at (`null` for none, e.g. the activity tab).
   * When the model can see only one video source and several are live, the one the user is looking at is the one
   * it sees (after an explicit pick, and after a camera or screen share the user started). Also emits a compact
   * `[surface]` context note so the live model stays aware of what the user is looking at. Safe to call before
   * the session is live: it applies and flushes when the connection comes up.
   *
   * @param channelKey The focused channel's key, as it appears on {@link VideoSources$} entries' `ChannelKey`.
   */
  public SetFocusedChannel(channelKey: string | null): void {
    const normalizedInput = channelKey && channelKey.trim().length > 0 ? channelKey.trim() : null;
    this.focusedChannelKey = normalizedInput;
    if (this.client) {
      VideoSourceArbiter.ForSink(this.client).SetFocusedChannel(normalizedInput);
    }
    const normalizedCompare = normalizedInput ? NormalizeChannelKey(normalizedInput) : null;
    if (normalizedCompare === this.lastNotedFocusedChannel) {
      return;
    }
    if (!this.isSessionLive()) {
      if (normalizedInput !== null || this.lastNotedFocusedChannel !== undefined) {
        this.focusedChannelNotePending = true;
      }
      return;
    }
    this.emitFocusedChannelNote(normalizedInput, normalizedCompare);
  }

  /** Flushes a deferred focused-surface note once the realtime control channel is live. */
  private flushFocusedChannelNote(): void {
    if (!this.focusedChannelNotePending || !this.isSessionLive()) {
      return;
    }
    const normalizedCompare = this.focusedChannelKey ? NormalizeChannelKey(this.focusedChannelKey) : null;
    if (normalizedCompare === this.lastNotedFocusedChannel) {
      this.focusedChannelNotePending = false;
      return;
    }
    this.emitFocusedChannelNote(this.focusedChannelKey, normalizedCompare);
  }

  /** Sends a compact `[surface]` context note describing the surface the user just focused. */
  private emitFocusedChannelNote(channelKey: string | null, normalizedCompare: string | null): void {
    const verb = this.lastNotedFocusedChannel === undefined ? 'is viewing' : 'switched view to';
    this.lastNotedFocusedChannel = normalizedCompare;
    this.focusedChannelNotePending = false;
    if (normalizedCompare === null) {
      this.SendContextNote(`[surface] user ${verb} Activity (transcript/activity view)`, {
        StateKey: 'focused-surface',
      });
      return;
    }
    const channel = this._activeChannels$.value.find((c) => NormalizeChannelKey(c.ChannelName) === normalizedCompare);
    if (!channel) {
      this.SendContextNote(`[surface] user ${verb} ${channelKey}`, { StateKey: 'focused-surface' });
      return;
    }
    const title = channel.TabTitle ?? channel.ChannelName;
    if (channel.Exposure === 'none') {
      this.SendContextNote(
        `[surface] user ${verb} ${title} (${channel.ChannelName}) {"exposure":"none"}`,
        { StateKey: 'focused-surface' },
      );
      return;
    }
    let stateSuffix = '';
    try {
      const state = channel.GetState();
      if (state && Object.keys(state).length > 0) {
        const serialized = JSON.stringify(state);
        stateSuffix = serialized.length > 1200 ? ` ${serialized.slice(0, 1197)}...` : ` ${serialized}`;
      }
    } catch {
      stateSuffix = '';
    }
    this.SendContextNote(
      `[surface] user ${verb} ${title} (${channel.ChannelName})${stateSuffix}`,
      { StateKey: 'focused-surface' },
    );
  }

  /**
   * Returns a read-only JSON snapshot of the user's currently focused surface and every active
   * channel's title, exposure, and state (omitting state when `Exposure === 'none'`).
   */
  public GetSurfaceSnapshot(): JSONObject {
    const focusedNormalized = this.focusedChannelKey ? NormalizeChannelKey(this.focusedChannelKey) : null;
    const channels: JSONObject[] = [];
    for (const plugin of this._activeChannels$.value) {
      const isFocused =
        focusedNormalized !== null && NormalizeChannelKey(plugin.ChannelName) === focusedNormalized;
      const entry: JSONObject = {
        ChannelKey: plugin.ChannelName,
        Title: plugin.TabTitle ?? plugin.ChannelName,
        Exposure: plugin.Exposure,
        IsFocused: isFocused,
      };
      if (plugin.Exposure !== 'none') {
        try {
          entry.State = plugin.GetState();
        } catch {
          entry.StateError = 'Unable to read channel state';
        }
      }
      channels.push(entry);
    }
    const focusedEntry = channels.find((c) => c.IsFocused === true);
    const activeSurface =
      focusedNormalized !== null
        ? (typeof focusedEntry?.ChannelKey === 'string' ? focusedEntry.ChannelKey : this.focusedChannelKey)
        : 'activity';
    const snapshot: JSONObject = {
      ActiveSurface: activeSurface,
      ActiveChannels: channels,
    };
    const sessionActions: JSONObject[] = [];
    for (const name of this.appToolRegistry.Names()) {
      const tool = this.appToolRegistry.Find(name);
      if (tool?.IncludeInSurfaceSnapshot) sessionActions.push({ Name: tool.Name, Description: tool.Description ?? '' });
    }
    if (sessionActions.length) snapshot.SessionActions = sessionActions;
    const screen = this.findCaptureChannel('screen');
    const { Camera, Screen } = this.captureCapabilities.State.value;
    if (this.client && this.captures) {
      snapshot.Media = {
        TextInput: this.SupportsTextInput,
        OutputMode: this.client.OutputMode,
        AgentVideo: this.client.IsTrackEstablished('video', 'outbound'),
        InboundVideo: this.client.SupportsInboundVideo,
        ActiveVideoLimit: this.client.SupportsInboundVideo ? this.client.MaxInboundVideoStreams : 0,
        Camera: Camera.VisibleToAgent ? Camera.Delivery : 'unavailable',
        Screen: Screen.VisibleToAgent ? Screen.Delivery : 'unavailable',
      };
    }
    if (screen && Screen.VisibleToAgent) {
      // An on-demand channel stays open after the user declines or stops. Don't invite a
      // second request or interrupt a camera the user is already sharing. Only the user
      // can start capture. An open channel alone doesn't mean its frames reach the model.
      snapshot.ScreenShare = {
        ChannelKey: screen.Plugin.ChannelName,
        CanRequest: !screen.IsOpen && this._captures$.value.Camera.Status === 'off' && this._captures$.value.Screen.Status === 'off',
        IsSending: Screen.Delivery === 'transmitting',
      };
    }
    if (this.hostUnavailableChannels.length > 0) {
      snapshot.UnavailableChannels = this.hostUnavailableChannels.map<JSONObject>((u) => ({
        ChannelKey: u.Key,
        Title: u.DisplayName,
        Reason: u.Reason,
      }));
    }
    return snapshot;
  }

  /** Stops following the arbiter and clears {@link VideoSources$}. Safe to call when nothing is watched. */
  private unwatchVideoSources(): void {
    this.stopWatchingVideoSources?.();
    this.stopWatchingVideoSources = null;
    if (this._videoSources$.value.length > 0) {
      this._videoSources$.next([]);
    }
  }

  private stopWatchingVideoSources: (() => void) | null = null;

  /**
   * Turns the agent's view of one video source on or off — what the "agent can see" control calls.
   *
   * A source that belongs to a channel goes through {@link SetUserChannelExposure}, so the choice is
   * remembered per channel and the channel itself tells the model. Any other source (a camera or screen
   * share that is not a channel) is switched at the arbiter, which tells the model.
   *
   * @param sourceId The source's id (from {@link VideoSources$}).
   * @param enabled Whether the agent may see it.
   * @returns `false` when there is no such source.
   */
  public SetVideoSourceEnabled(sourceId: string, enabled: boolean): boolean {
    const client = this.client;
    if (!client) {
      return false;
    }
    const arbiter = VideoSourceArbiter.ForSink(client);
    const source = arbiter.GetSources().find((s) => s.SourceID === sourceId);
    if (!source) {
      return false;
    }
    if (source.ChannelKey && this.findDispatchableChannel(source.ChannelKey)) {
      return this.SetUserChannelExposure(source.ChannelKey, enabled ? undefined : 'state');
    }
    return arbiter.SetSourceEnabled(sourceId, enabled);
  }

  /**
   * Picks the video source the agent sees: what the "agent can see" control calls when more sources are on than the
   * model takes. The pick beats every other rule (a camera or screen share the user started, the surface the user is
   * looking at) until it is cleared, or its source is turned off or leaves. The pick shows on {@link VideoSources$}
   * (`Picked`), and the model is told when what it sees changes.
   *
   * @param sourceId The source's id (from {@link VideoSources$}), or `null` to let the call decide again.
   * @returns `false` with no live session, or for a source that is not there or is turned off.
   */
  public SelectVideoSource(sourceId: string | null): boolean {
    return this.client ? VideoSourceArbiter.ForSink(this.client).SelectSource(sourceId) : false;
  }

  /**
   * The `on-demand` channels that are in the session but not open yet — what the agent can open
   * through `ContextTool`. A fresh array; empty before a session starts and after teardown.
   */
  public get AdvertisedChannels(): readonly BaseRealtimeChannelClient[] {
    return this.advertisedChannels.map((p) => p.Plugin);
  }

  /**
   * Resolves, initializes and mounts the session's channels in one step using the scope the browser
   * can decide alone (code defaults + host declarations), and returns the native tools to declare at
   * mint. This is the single-step composition of {@link prepareChannelScope} + {@link activateChannels}
   * that a session start spreads across the mint; it is kept as a unit because it is the cleanest seam
   * for exercising the plugin plumbing without a mint.
   */
  private async startChannels(hostChannels?: RealtimeHostChannelDeclaration[]): Promise<RealtimeToolDefinition[]> {
    const scope = await this.prepareChannelScope(hostChannels);
    this.activateChannels(this.localChannelScope?.Channels ?? []);
    return scope.NativeTools;
  }

  /**
   * Stage 1: constructs the channel plugins (registry rows and host declarations), reads their
   * descriptors, resolves the scope the browser can decide alone, and builds what the mint needs —
   * the native tools to declare and the candidates to report. Starts nothing.
   *
   * @param hostChannels Channels the host brings to this session.
   * @returns The native tools to declare at mint, the candidates as JSON (`null` when there are none,
   *   so a channel-less session sends exactly the mint it always did), and whether the host could show the agent's
   *   video ({@link PreparedChannelsShowAgentVideo}).
   */
  private async prepareChannelScope(
    hostChannels?: RealtimeHostChannelDeclaration[],
    channelFilter?: (plugin: BaseRealtimeChannelClient) => boolean,
    channelFilterReason?: string,
    hostChannelNarrowing?: RealtimeHostChannelNarrowing | null
  ): Promise<{ NativeTools: RealtimeToolDefinition[]; CandidatesJson: string | null; ShowsAgentVideo: boolean }> {
    this.discardUnmountedChannels();
    const prepared = await this.prepareChannels(hostChannels, channelFilter, channelFilterReason);
    this.preparedChannels = prepared;
    const candidates = prepared.map((p) => BuildChannelCandidate(p, p.Plugin.GetDescriptor()));
    const local = ResolveLocalChannelScope(candidates, hostChannelNarrowing);
    this.localChannelScope = local;
    for (const excluded of local.Excluded) {
      console.warn(`[RealtimeSession] Channel '${excluded.Key}' is not in this session (${excluded.Reason}).`);
    }
    const nativeTools = SelectNativeChannelTools(local.Channels, ToolsByChannelKey(candidates));
    // `Registry` is the browser's own view and never goes over the wire: the server reads the registry itself.
    const wire = candidates.map(({ Registry: _registry, ...candidate }) => candidate);
    return { NativeTools: nativeTools, CandidatesJson: wire.length > 0 ? JSON.stringify(wire) : null, ShowsAgentVideo: PreparedChannelsShowAgentVideo(prepared) };
  }

  /**
   * Constructs a plugin for every active-or-inactive registry row and every host declaration. An
   * INACTIVE row is constructed too — only to learn its key so the kill switch can name it — and is
   * never initialized. A plugin whose descriptor cannot be read is skipped (logged), never fatal.
   */
  private async prepareChannels(
    hostChannels?: RealtimeHostChannelDeclaration[],
    channelFilter?: (plugin: BaseRealtimeChannelClient) => boolean,
    channelFilterReason?: string
  ): Promise<PreparedChannel[]> {
    const rows = await this.fetchChannelDefinitions();
    await this.loadChannelClasses([...rows.map((r) => r.ClientPluginClass), ...(hostChannels ?? []).map((d) => d.ClientPluginClass)]);
    const prepared: PreparedChannel[] = [];
    for (const row of rows) {
      const plugin = this.resolveChannelPlugin(row);
      if (plugin) {
        plugin.ApplySurfacePlacement(row.SurfacePlacement);
        prepared.push({ Plugin: plugin, Key: plugin.ChannelName, Registry: row.IsActive ? 'active' : 'inactive' });
      }
    }
    for (const declaration of hostChannels ?? []) {
      const plugin = this.createHostChannelPlugin(declaration);
      if (!plugin) {
        continue;
      }
      const existing = FindPreparedChannel(prepared, plugin.ChannelName);
      if (existing) {
        // The host's instance replaces the registry's (it may carry the host's collaborators); the
        // registry row's state — notably the kill switch, and where its surface shows — still applies.
        plugin.ApplySurfacePlacement(existing.Plugin.SurfacePlacement);
        existing.Plugin = plugin;
        existing.HostDeclaration = declaration;
      } else {
        prepared.push({ Plugin: plugin, Key: plugin.ChannelName, Registry: 'none', HostDeclaration: declaration });
      }
    }
    const reason = channelFilterReason?.trim() ?? '';
    const kept: PreparedChannel[] = [];
    for (const p of prepared) {
      if (!this.canDescribe(p)) {
        continue;
      }
      if (!channelFilter || channelFilter(p.Plugin)) {
        kept.push(p);
      } else if (p.Registry !== 'inactive' && reason.length > 0) {
        const descriptor = p.Plugin.GetDescriptor();
        this.hostUnavailableChannels.push({
          Key: p.Key,
          DisplayName: descriptor.DisplayName || p.Key,
          Reason: reason,
        });
      }
    }
    return kept;
  }

  /**
   * Gives a host that loads channel code on demand (a widget that keeps a heavy channel in its own download)
   * the chance to load it before the plugins are built. Never fatal: a loader that throws is logged and the
   * channel simply is not available, exactly as if its class had never been registered.
   *
   * @param keys The `ClientPluginClass` keys of every channel about to be resolved (blank/absent ones included).
   */
  private async loadChannelClasses(keys: ReadonlyArray<string | null | undefined>): Promise<void> {
    const loader = this.ChannelClassLoader;
    if (!loader) {
      return;
    }
    const wanted = [...new Set(keys.map((k) => k?.trim() ?? '').filter((k) => k.length > 0))];
    if (wanted.length === 0) {
      return;
    }
    try {
      await loader(wanted);
    } catch (error) {
      console.error('[RealtimeSession] The channel class loader failed — channels that needed it are left out:', error);
    }
  }

  /** Whether a prepared plugin's descriptor can be read; logs and rejects one that throws. */
  private canDescribe(prepared: PreparedChannel): boolean {
    try {
      prepared.Plugin.GetDescriptor();
      return true;
    } catch (error) {
      console.error(`[RealtimeSession] Channel '${prepared.Key}' has an unreadable descriptor — leaving it out:`, error);
      return false;
    }
  }

  /** Builds a plugin from a host declaration; `null` (logged) when it names nothing buildable. */
  private createHostChannelPlugin(declaration: RealtimeHostChannelDeclaration): BaseRealtimeChannelClient | null {
    if (declaration.Create) {
      try {
        return declaration.Create();
      } catch (error) {
        console.error('[RealtimeSession] A host-declared channel factory threw — leaving the channel out:', error);
        return null;
      }
    }
    const key = declaration.ClientPluginClass?.trim();
    if (!key) {
      console.warn('[RealtimeSession] A host-declared channel names neither ClientPluginClass nor Create — ignoring it.');
      return null;
    }
    return this.resolveChannelPlugin({ Name: key, ClientPluginClass: key, IsActive: true });
  }

  /**
   * Stage 3: initializes the channels the resolved policy puts in the session. `open-on-start` and
   * `headless` channels are mounted and published on {@link ActiveChannels$}; `on-demand` channels
   * are held until opened. Prepared plugins the policy left out are dropped without ever having run.
   */
  private activateChannels(channels: ReadonlyArray<ResolvedRealtimeChannel>): void {
    const reconciled = ReconcileChannelsWithPolicy(this.preparedChannels, channels);
    for (const key of reconciled.Unknown) {
      console.warn(`[RealtimeSession] The session policy names channel '${key}' but this host has no plugin for it — ignoring it.`);
    }
    this.resolvedChannels.clear();
    this.advertisedChannels = [];
    const mounted: BaseRealtimeChannelClient[] = [];
    for (const { Prepared, Resolved } of reconciled.InSession) {
      this.resolvedChannels.set(NormalizeChannelKey(Resolved.Key), Resolved);
      // Exposure is applied BEFORE the channel initializes, so what it requests of the model (a video
      // track, in particular) already reflects what policy allows.
      this.applyChannelExposure(Prepared.Plugin);
      if (Resolved.DisplayPolicy === 'on-demand') {
        this.advertisedChannels.push(Prepared);
      } else {
        this.mountChannel(Prepared, Resolved);
        mounted.push(Prepared.Plugin);
      }
    }
    this.preparedChannels = [];
    this._activeChannels$.next(mounted);
  }

  /**
   * Applies the mint's outcome to the channel set: the server's policy when it sent a usable one,
   * else the scope the browser resolved on its own. A policy can only SELECT among the plugins this
   * host prepared — it cannot add one.
   */
  private applySessionClientPolicy(session: StartRealtimeClientSessionResult): void {
    const policy = ParseRealtimeSessionClientPolicy(session.ClientPolicyJson);
    if (session.ClientPolicyJson && !policy) {
      console.warn('[RealtimeSession] The mint returned a client policy this runtime cannot read — resolving channels locally.');
    }
    this.sessionClientTools = policy?.ClientTools ?? null;
    if (this.preparedChannels.length === 0) {
      this.resolvedChannels.clear();
      return; // nothing was prepared (a host that mints and runs the session itself) — no channel set to apply
    }
    this.activateChannels(policy?.Channels ?? this.localChannelScope?.Channels ?? []);
  }

  /** Drops plugins that were prepared for a start that never mounted them. They were never initialized, so there is nothing to release. */
  private discardUnmountedChannels(): void {
    this.preparedChannels = [];
    this.advertisedChannels = [];
    this.hostUnavailableChannels = [];
    this.localChannelScope = null;
  }

  /** Returns the host's unavailability explanation for a filtered-out channel key (case-insensitive), or `null`. */
  private describeHostUnavailableChannel(key: string): string | null {
    const normalized = NormalizeChannelKey(key);
    if (!normalized) {
      return null;
    }
    const match = this.hostUnavailableChannels.find((u) => NormalizeChannelKey(u.Key) === normalized);
    return match ? match.Reason : null;
  }

  /**
   * Loads the `MJ: AI Agent Channels` registry rows (ACTIVE AND INACTIVE — an inactive row is the master
   * kill switch, so the scope decision has to see it). With entity metadata: from {@link AIEngineBase}'s
   * cached `AgentChannels` (provider-scoped engine instance, lazy `Config` — no RunView round-trip; the
   * engine's BaseEntity-event reactivity keeps the registry fresh). On a connect-only provider: one
   * `RunDynamicView` query ({@link fetchChannelDefinitionsOverGraphQL}). Failures are logged and degrade to an
   * empty list — channel availability must never block the voice session.
   */
  private async fetchChannelDefinitions(): Promise<RealtimeChannelDefinitionRow[]> {
    // A connect-only provider (ConnectGraphQLClient — anonymous embeds) has no entity metadata,
    // so AIEngineBase cannot load; asking it would only fail with "Entity … not found in
    // metadata". The registry is still the authority, so read it over GraphQL instead — answering
    // "no channels" here cost an embed every channel tool (Whiteboard, Media) at mint.
    if ((this.Provider?.Entities?.length ?? 0) === 0) {
      return this.fetchChannelDefinitionsOverGraphQL();
    }
    try {
      const engine = AIEngineBase.GetProviderInstance<AIEngineBase>(this.Provider, AIEngineBase) as AIEngineBase;
      await engine.Config(false, undefined, this.Provider);
      return (engine.AgentChannels ?? []).map<RealtimeChannelDefinitionRow>((c) => ({
        ID: c.ID,
        Name: c.Name,
        ClientPluginClass: c.ClientPluginClass,
        IsActive: c.IsActive,
        SurfacePlacement: readRowSurfacePlacement(c),
      }));
    } catch (error) {
      console.warn('[RealtimeSession] Channel registry unavailable — starting with no channels:', error);
      return [];
    }
  }

  /**
   * The connect-only path of {@link fetchChannelDefinitions}: the same `MJ: AI Agent Channels` rows, active
   * and inactive (an inactive row is the kill switch), read with a dynamic view because a connect-only client
   * has no entity metadata to build a typed RunView from. Same tolerance as the engine path — a failure is
   * logged and means "no channels", never a blocked session.
   */
  private async fetchChannelDefinitionsOverGraphQL(): Promise<RealtimeChannelDefinitionRow[]> {
    const query = `query RealtimeChannelRegistry($input: RunDynamicViewInput!) {
      RunDynamicView(input: $input) { Success ErrorMessage Results { Data } }
    }`;
    try {
      const result = (await this.gql().ExecuteGQL(query, {
        input: { EntityName: 'MJ: AI Agent Channels', Fields: ['ID', 'Name', 'ClientPluginClass', 'IsActive', 'UIConfig'] },
      })) as { RunDynamicView?: { Success: boolean; ErrorMessage?: string; Results?: { Data: string }[] } } | null;
      const view = result?.RunDynamicView;
      if (!view?.Success) {
        console.warn('[RealtimeSession] Channel registry unavailable — starting with no channels:', view?.ErrorMessage ?? 'no result');
        return [];
      }
      return (view.Results ?? [])
        .map((r) => JSON.parse(r.Data) as ChannelRegistryViewRow)
        .map<RealtimeChannelDefinitionRow>((row) => ({
          ID: row.ID,
          Name: row.Name,
          ClientPluginClass: row.ClientPluginClass,
          IsActive: row.IsActive === true,
          SurfacePlacement: readUIConfigTextSurfacePlacement(row.Name, row.UIConfig),
        }));
    } catch (error) {
      console.warn('[RealtimeSession] Channel registry unavailable — starting with no channels:', error instanceof Error ? error.message : String(error));
      return [];
    }
  }

  /**
   * Resolves one registry row's `ClientPluginClass` via the ClassFactory (registration
   * checked first, exactly like the realtime-client drivers) and instantiates a fresh
   * per-session plugin. Returns `null` (logged) when no plugin is registered for the key
   * — e.g. its Load function was never called or the package isn't included client-side.
   * An inactive row is resolved quietly: it only needs to be named, and a missing plugin for a
   * channel nobody wants is not worth a warning.
   */
  private resolveChannelPlugin(row: Pick<RealtimeChannelDefinitionRow, 'Name' | 'ClientPluginClass' | 'IsActive'>): BaseRealtimeChannelClient | null {
    const key = row.ClientPluginClass?.trim();
    const quiet = !row.IsActive;
    if (!key) {
      if (!quiet) {
        console.warn(`[RealtimeSession] Channel '${row.Name}' has no ClientPluginClass — skipping.`);
      }
      return null;
    }
    const registration = MJGlobal.Instance.ClassFactory.GetRegistration(BaseRealtimeChannelClient, key);
    if (!registration) {
      if (!quiet) {
        console.warn(`[RealtimeSession] No client plugin registered for channel '${row.Name}' (key '${key}') — skipping.`);
      }
      return null;
    }
    const plugin = MJGlobal.Instance.ClassFactory.CreateInstance<BaseRealtimeChannelClient>(BaseRealtimeChannelClient, key);
    if (!plugin) {
      console.warn(`[RealtimeSession] Failed to instantiate client plugin for channel '${row.Name}' (key '${key}').`);
      return null;
    }
    return plugin;
  }

  /**
   * Wires one plugin into the session: hands it its host context (carrying its resolved config) and,
   * when it has native tools, registers its prefix-routed local tool executor (so `<ToolNamePrefix>*`
   * calls run in the browser through {@link BaseRealtimeChannelClient.ApplyAgentTool}, never the
   * server relay). A channel with no tool prefix has no native route — it is reached through
   * `ContextTool` — and registering an empty prefix would match EVERY tool name.
   */
  private mountChannel(prepared: PreparedChannel, resolved: ResolvedRealtimeChannel | undefined): void {
    const plugin = prepared.Plugin;
    plugin.Initialize(this.buildChannelContext(plugin, resolved?.Config));
    if (plugin.ToolNamePrefix.length === 0) {
      return;
    }
    this.RegisterClientToolHandler(plugin.ToolNamePrefix, (toolName, argsJson) => {
      // A native tool whose result would show the agent what exposure policy withholds is refused here, as it is on the
      // ContextTool route; the legacy tool-result shape carries the reason. Run this BEFORE noting channel activity so a
      // refused call never pops open the surface panel or marks the channel used.
      const verb = plugin.FindVerbForNativeTool(toolName);
      const refusal = verb ? plugin.RefuseVerbForExposure(verb) : null;
      if (refusal) {
        return JSON.stringify({ success: false, errorCode: 'exposure_restricted', error: refusal });
      }
      // Only mutating / visual-output tools trigger surface-discovery activity (auto-revealing + focusing the channel tab).
      // Read-only inspection tools (ReadsOnly: true) peek at state without popping open the panel or marking the channel used.
      if (!this.isReadOnlyChannelTool(plugin, toolName, verb)) {
        this.noteChannelActivity(plugin);
      }
      return plugin.ApplyAgentTool(toolName, argsJson);
    });
  }

  /** Whether a native channel tool is read-only (declared via `ReadsOnly: true` on the tool or `IsReadOnlyTool`/`IsReadOnlyVerb`). */
  private isReadOnlyChannelTool(
    plugin: BaseRealtimeChannelClient,
    toolName: string,
    verb: RealtimeChannelVerb | undefined,
  ): boolean {
    if (plugin.IsReadOnlyTool(toolName)) {
      return true;
    }
    return verb ? plugin.IsReadOnlyVerb(verb.Name) : false;
  }

  /** Whether a channel-addressed ContextTool action is read-only (explicit `open` is never read-only). */
  private isReadOnlyChannelAction(
    plugin: BaseRealtimeChannelClient,
    action: string,
    instanceId?: string,
  ): boolean {
    const wanted = action.trim().toLowerCase();
    if (wanted === CHANNEL_OPEN_ACTION) {
      return false;
    }
    return plugin.IsReadOnlyVerb(action, instanceId);
  }

  /** Records that the agent acted on a channel (the overlay's first-use reveal signal). */
  private noteChannelActivity(plugin: BaseRealtimeChannelClient): void {
    this.usedChannelNames.add(plugin.ChannelName);
    this._channelActivity$.next(plugin);
  }

  /**
   * Mounts an advertised `on-demand` channel when the agent opens it: initializes it, restores its
   * prior-session state, publishes it on {@link ActiveChannels$} (so the overlay can give it a tab)
   * and, if the call is already connected, tells it so. If initialization throws the channel goes
   * back to being advertised, so the agent can retry or move on.
   */
  private async mountAdvertisedChannel(plugin: BaseRealtimeChannelClient): Promise<void> {
    const index = this.advertisedChannels.findIndex((p) => p.Plugin === plugin);
    if (index < 0) {
      return; // already mounted (or never advertised) — the dispatcher opens it regardless
    }
    const [prepared] = this.advertisedChannels.splice(index, 1);
    try {
      this.mountChannel(prepared, this.GetResolvedChannel(prepared.Key) ?? undefined);
    } catch (error) {
      this.advertisedChannels.splice(index, 0, prepared);
      throw error;
    }
    this.restorePriorChannelState(plugin);
    this._activeChannels$.next([...this._activeChannels$.value, plugin]);
    if (this.isSessionLive()) {
      this.notifyChannelSessionStarted(plugin);
    }
  }

  /** Tells a channel the session is connected, containing anything it throws. */
  private notifyChannelSessionStarted(channel: BaseRealtimeChannelClient): void {
    try {
      channel.OnSessionStarted?.();
    } catch (err) {
      console.error(`[RealtimeSession] Error in channel '${channel.ChannelName}' OnSessionStarted:`, err);
    }
  }

  /** Finds a session channel (open or merely advertised) for the dispatcher. */
  private findDispatchableChannel(key: string): DispatchableChannel | null {
    const id = NormalizeChannelKey(key);
    const open = this._activeChannels$.value.find((c) => NormalizeChannelKey(c.ChannelName) === id);
    if (open) {
      return { Plugin: open, IsOpen: true };
    }
    const advertised = this.advertisedChannels.find((p) => NormalizeChannelKey(p.Key) === id);
    return advertised ? { Plugin: advertised.Plugin, IsOpen: false } : null;
  }

  /** The keys the agent can address, for "unknown channel" messages — channels with nothing to address are left out. */
  private listAddressableChannelKeys(): string[] {
    const addressable = (plugin: BaseRealtimeChannelClient): boolean => {
      const descriptor = plugin.GetDescriptor();
      return descriptor.Verbs.length > 0 || descriptor.Inputs !== undefined;
    };
    return [
      ...this._activeChannels$.value.filter(addressable).map((c) => c.ChannelName),
      ...this.advertisedChannels.filter((p) => addressable(p.Plugin)).map((p) => p.Key),
    ];
  }

  /**
   * Runs a channel-addressed `ContextTool` call (the {@link RealtimeChannelContext.DispatchContextAction}
   * implementation): validates it, opens an `on-demand` channel when asked, runs the verb, and on
   * success records the channel as used so the overlay reveals its tab. Never throws.
   */
  private async dispatchContextAction(request: RealtimeContextActionRequest): Promise<RealtimeContextActionResult> {
    const result = await this.channelDispatcher.Dispatch(request);
    if (result.Success) {
      const channel = this.findDispatchableChannel(request.Target.Channel);
      if (channel && !this.isReadOnlyChannelAction(channel.Plugin, request.Action, request.Target.Instance)) {
        this.noteChannelActivity(channel.Plugin);
      }
    }
    return result;
  }

  /**
   * Opens (and seeds) a channel from the HOST — the same path the agent's `open` action takes: the channel
   * is mounted if it was only advertised, its `Inputs` schema validates `inputs`, and it announces itself to
   * the model. A channel that is already open is re-seeded. Never throws; a refusal is a structured result.
   *
   * @param channelKey The channel to open (case-insensitive).
   * @param inputs Seed inputs, validated against the channel's descriptor.
   */
  public OpenChannel(channelKey: string, inputs: JSONObject = {}): Promise<RealtimeContextActionResult> {
    return this.dispatchContextAction({ Target: { Channel: channelKey }, Action: 'open', Params: inputs });
  }

  /**
   * Tells the model which channels exist and how to use them — rendered from the channels' own
   * descriptors, so a new channel needs no prompt change. Sent ONCE, the first moment the control
   * channel is usable — a context note sent before then is dropped, and `Connect` can resolve before the
   * provider reports `listening`, so this runs at start and again on each state change until it has gone.
   * A session whose only channels describe themselves through native tools sends nothing.
   */
  private flushChannelCatalogNote(): void {
    if (!this.catalogNotePending || !this.isSessionLive()) {
      return;
    }
    this.catalogNotePending = false;
    const entries: ChannelCatalogEntry[] = [
      ...this._activeChannels$.value.map((plugin) => this.catalogEntry(plugin, true)),
      ...this.advertisedChannels.map((p) => this.catalogEntry(p.Plugin, false)),
    ];
    const note = BuildChannelCatalogNote(entries, this.hostUnavailableChannels);
    if (note) {
      this.SendContextNote(note, { StateKey: 'channel-catalog' });
    }
    for (const channel of this._activeChannels$.value) {
      try {
        channel.OnControlChannelLive?.();
      } catch (err) {
        console.error(`[RealtimeSession] Error in channel '${channel.ChannelName}' OnControlChannelLive:`, err);
      }
    }
  }

  /**
   * Delivers initial background context notes collected by server-side channel plugins at session
   * mint (e.g. `MediaChannelServer`'s `[media-library]` manifest) once the live control channel is
   * usable. Preserves each note's retention options (`StateKey`, `Ephemeral`, `MemoryText`) verbatim.
   *
   * Defense in depth for client-surface channels (`!note.IsServerOnly`): notes whose emitting channel
   * is neither active nor advertised on this runtime are dropped so the model is never told to use a
   * surface or tool the client did not mount. Server-only channels (`note.IsServerOnly === true`)
   * have no browser plugin and are always delivered.
   *
   * Sent once per session; cleared on flush and teardown.
   */
  private flushInitialContextNotes(): void {
    if (this.pendingInitialContextNotes.length === 0 || !this.isSessionLive()) {
      return;
    }
    const notes = this.pendingInitialContextNotes;
    this.pendingInitialContextNotes = [];
    for (const note of notes) {
      if (!this.shouldDeliverInitialContextNote(note)) {
        continue;
      }
      this.SendContextNote(note.Text, this.initialContextNoteOptions(note));
    }
  }

  /** Normalizes wire initial context notes, discarding blank or malformed entries. */
  private normalizeInitialContextNotes(
    notes: ReadonlyArray<RealtimeInitialContextNote> | null | undefined,
  ): RealtimeInitialContextNote[] {
    if (!notes || notes.length === 0) {
      return [];
    }
    const normalized: RealtimeInitialContextNote[] = [];
    for (const note of notes) {
      const text = note?.Text?.trim() ?? '';
      const channelName = note?.ChannelName?.trim() ?? '';
      if (text.length === 0) {
        continue;
      }
      normalized.push({
        ChannelName: channelName,
        Text: text,
        IsServerOnly: note.IsServerOnly === true,
        ...(note.StateKey != null ? { StateKey: note.StateKey } : {}),
        ...(typeof note.Ephemeral === 'boolean' ? { Ephemeral: note.Ephemeral } : {}),
        ...(note.MemoryText != null ? { MemoryText: note.MemoryText } : {}),
      });
    }
    return normalized;
  }

  /**
   * Server-only channel notes are always eligible for delivery; client-surface channel notes require
   * the emitting channel to be active or advertised on this runtime.
   */
  private shouldDeliverInitialContextNote(note: RealtimeInitialContextNote): boolean {
    if (note.IsServerOnly === true) {
      return true;
    }
    const channelKey = note.ChannelName.trim();
    if (channelKey.length === 0) {
      return false;
    }
    return this.findDispatchableChannel(channelKey) !== null;
  }

  /** Rebuilds {@link RealtimeContextNoteOptions} verbatim from a wire {@link RealtimeInitialContextNote}. */
  private initialContextNoteOptions(note: RealtimeInitialContextNote): RealtimeContextNoteOptions | undefined {
    const stateKey = note.StateKey?.trim() || undefined;
    const ephemeral = typeof note.Ephemeral === 'boolean' ? note.Ephemeral : undefined;
    const memoryText = note.MemoryText?.trim() || undefined;
    if (stateKey === undefined && ephemeral === undefined && memoryText === undefined) {
      return undefined;
    }
    return {
      ...(stateKey !== undefined ? { StateKey: stateKey } : {}),
      ...(ephemeral !== undefined ? { Ephemeral: ephemeral } : {}),
      ...(memoryText !== undefined ? { MemoryText: memoryText } : {}),
    };
  }

  /** One catalog entry: a channel's descriptor, whether it is open, and whether its tools were declared natively. */
  private catalogEntry(plugin: BaseRealtimeChannelClient, isOpen: boolean): ChannelCatalogEntry {
    const display = this.GetResolvedChannel(plugin.ChannelName)?.DisplayPolicy;
    const descriptor = plugin.GetDescriptor();
    const entry: ChannelCatalogEntry = {
      Descriptor: descriptor,
      IsOpen: isOpen,
      HasNativeTools: isOpen && display !== undefined && DeclaresNativeTools(display) && plugin.GetToolDefinitions().length > 0,
    };
    if (CompareExposure(plugin.Exposure, descriptor.MaxExposure) < 0) {
      entry.ExposureLimit = { Effective: plugin.Exposure, Ceiling: descriptor.MaxExposure, Reasons: [...plugin.ExposureReasons] };
    }
    return entry;
  }

  /** Builds the host-services context one channel plugin sees (its only line to the session). */
  private buildChannelContext(plugin: BaseRealtimeChannelClient, channelConfig?: JSONObject): RealtimeChannelContext {
    // Capture the service in a local so the AgentSessionID getter reads the SERVICE's live
    // field (not the object literal's `this`) every time it's accessed.
    const service = this;
    return {
      AgentName: this.CurrentAgentName,
      // The live session's provider — threaded by channels into MJ-backed surfaces (e.g. the Media
      // channel's mj-storage-media-player / CreateMediaAccessToken). `get` so it stays current.
      get Provider(): IMetadataProvider {
        return service.Provider;
      },
      SendContextNote: (text: string, options?: RealtimeContextNoteOptions) => this.SendContextNote(text, options),
      GetSurfaceSnapshot: () => this.GetSurfaceSnapshot(),
      RequestSpokenResponse: (instructions: string) => this.requestChannelSpokenResponse(instructions),
      CancelActiveResponse: () => this.cancelChannelActiveResponse(),
      RequestSave: (stateJson: string) => this.scheduleChannelSave(plugin.ChannelName, stateJson),
      SaveAsArtifact: (name: string, contentJson: string) => this.saveChannelArtifact(plugin.ChannelName, name, contentJson),
      SetFocusMode: (on: boolean) => this._channelFocus$.next({ Channel: plugin, Focused: on }),
      // Live session id + GraphQL escape hatch for SERVER-BACKED channels (e.g. Remote
      // Browser). `get` so a channel always reads the CURRENT id — it's null at Initialize
      // (the plugin is built before mintSession resolves) and set once the session is live.
      get AgentSessionID(): string | null {
        return service.agentSessionId;
      },
      ExecuteServerAction: <TResult>(query: string, variables: Record<string, JSONValue>) =>
        this.executeChannelServerAction<TResult>(query, variables),
      // App-context stream + client-tool execution for the headless ClientContextChannel. The host
      // (Explorer) feeds both; absent on hosts that supply no app context / register no client tools.
      AppContext$: this.AppContext$,
      ExecuteClientTool: (name: string, params: Record<string, unknown>) =>
        this.executeAppClientTool(name, params),
      // The session's server events (identity verification, app events), for a channel that reacts to them.
      SessionEvents$: this.SessionEvents$,
      // Channel-addressed ContextTool calls: validated against the verb's schema, open `on-demand` channels.
      DispatchContextAction: (request: RealtimeContextActionRequest) => this.dispatchContextAction(request),
      // This channel's resolved configuration (host defaults beneath agent/app config).
      ChannelConfig: channelConfig ?? {},
      get Client(): BaseRealtimeClient | null {
        return service.client;
      },
      // Through the arbiter, as this channel's source (deprecated: channels use a ChannelInboundVideoBridge).
      SendVideoFrame: (base64Image: string, mimeType?: string) => this.sendChannelVideoFrame(plugin, base64Image, mimeType),
      IsTrackEstablished: (modality: string, direction: RealtimeTrackDirection) => this.IsTrackEstablished(modality, direction),
      // The camera and screen share, for a channel that fronts one: their state, and the user's clicks on its surface.
      Captures$: this.Captures$,
      StartCapture: (kind: RealtimeCaptureKind) => (kind === 'camera' ? this.StartCamera() : this.StartScreenShare()),
      StopCapture: (kind: RealtimeCaptureKind) => (kind === 'camera' ? this.StopCamera() : this.StopScreenShare()),
      // The video sources and which of them the model is sent, so a capture's channel says the agent sees it only then.
      VideoSources$: this.VideoSources$,
      // The agent's video, the call's state and its resumes, for a channel that shows the agent.
      AgentVideo$: this.AgentVideo$,
      ConnectionState$: this.ConnectionState$,
      Resuming$: this.Resuming$
    };
  }

  /**
   * Host registry of surface CLIENT TOOLS (Name → handler), fed by the host (Explorer) from the
   * active surface's `SetAgentClientTools` and from its always-on globals. The headless
   * ClientContextChannel's `ContextTool` proxy executes against this via {@link executeAppClientTool}.
   * Owner-keyed — see {@link AppClientToolRegistry}.
   */
  private readonly appToolRegistry = new AppClientToolRegistry();

  /**
   * Registers the tools ONE source of the host can run for the realtime `ContextTool`, replacing only
   * that source's previous set — other owners' tools are untouched. A host with two sources (Explorer's
   * always-available globals and the active surface's tools) registers each under its own owner key, so
   * refreshing the surface's tools can neither drop the globals nor leave the previous surface's tools
   * behind. Passing `[]` clears just that owner. When two owners register the same tool name, the
   * later-registered owner wins.
   *
   * Calling it with one argument (the original form) registers under {@link DEFAULT_APP_TOOL_OWNER}, so
   * a host with a single source behaves exactly as before.
   *
   * @param tools The owner's complete current set (name + handler; description/schema optional).
   * @param owner A stable key naming the source (e.g. `'explorer.surface'`). Defaults to a shared owner.
   */
  public RegisterAppClientTools(tools: ReadonlyArray<AppClientToolRegistration>, owner: string = DEFAULT_APP_TOOL_OWNER): void {
    this.appToolRegistry.Register(owner, tools);
  }

  /** Removes one owner's tools (and its place in the collision order). No-op when it has none. */
  public UnregisterAppClientTools(owner: string): void {
    this.appToolRegistry.Unregister(owner);
  }

  /** Removes every owner's tools. */
  public ClearAppClientTools(): void {
    this.appToolRegistry.Clear();
  }

  /**
   * Registers built-in L0 session-lifecycle actions (`EndVoiceCall`, `StopScreenShare`, `StopCamera`)
   * so every realtime host (Web, Desktop, Mobile, Extension, RealtimeWidget) gets voice hang-up and
   * capture-stop automatically without duplicating L2 host shims.
   */
  private registerBuiltinSessionTools(): void {
    this.RegisterAppClientTools(
      [
        {
          Name: END_VOICE_CALL_TOOL,
          Description:
            'End and hang up the active voice call cleanly after saying a brief goodbye. ' +
            'Only invoke ContextTool with { action: "EndVoiceCall" } (no target field) when the user explicitly asks to end or hang up the audio call.',
          InputSchema: { type: 'object', properties: {}, additionalProperties: false },
          IncludeInSurfaceSnapshot: true,
          Handler: (_params?: Record<string, unknown>) => this.requestEndVoiceCall(),
        },
        {
          Name: STOP_SCREEN_SHARE_TOOL,
          Description:
            'Stop sharing the user’s screen when the user asks or the screen-sharing task is finished. ' +
            'Invoke ContextTool with { action: "StopScreenShare" } (no target field).',
          InputSchema: { type: 'object', properties: {}, additionalProperties: false },
          IncludeInSurfaceSnapshot: true,
          Handler: (_params?: Record<string, unknown>) => this.handleStopCaptureTool('screen'),
        },
        {
          Name: STOP_CAMERA_TOOL,
          Description:
            'Turn off the user’s camera when the user asks or the camera task is finished. ' +
            'Invoke ContextTool with { action: "StopCamera" } (no target field).',
          InputSchema: { type: 'object', properties: {}, additionalProperties: false },
          IncludeInSurfaceSnapshot: true,
          Handler: (_params?: Record<string, unknown>) => this.handleStopCaptureTool('camera'),
        },
      ],
      RUNTIME_SESSION_TOOLS_OWNER
    );
  }

  /** Unregisters the built-in L0 session-lifecycle actions when the session ends. */
  private unregisterBuiltinSessionTools(): void {
    this.UnregisterAppClientTools(RUNTIME_SESSION_TOOLS_OWNER);
  }

  /** Stops the requested capture kind from an L0 voice session tool call. */
  private handleStopCaptureTool(kind: RealtimeCaptureKind): Record<string, unknown> {
    if (kind === 'screen') {
      const wasActive = this._captures$.value.Screen.Status !== 'off';
      this.StopScreenShare();
      return {
        Success: true,
        ScreenShareActive: false,
        Message: wasActive ? 'Stopped screen sharing.' : 'Screen sharing was already off.',
      };
    }
    const wasActive = this._captures$.value.Camera.Status !== 'off';
    this.StopCamera();
    return {
      Success: true,
      CameraActive: false,
      Message: wasActive ? 'Stopped camera.' : 'Camera was already off.',
    };
  }

  /**
   * Schedules a graceful voice hang-up after the agent finishes speaking its goodbye.
   * Waits for `speaking → listening` plus {@link END_CALL_DRAIN_GRACE_MS} and confirms
   * `!this.client?.IsAudioPlaying`, bounded by {@link END_CALL_MAX_WAIT_MS}.
   */
  private requestEndVoiceCall(): Record<string, unknown> {
    if (!this.endCallPending) {
      this.endCallPending = true;
      let sawSpeaking = this._connectionState$.value === 'speaking';
      const finish = (): void => {
        if (!this.endCallPending) {
          return;
        }
        this.clearPendingEndCall();
        void this.EndRealtimeSession('explicit');
      };
      const waitForAudioDrain = (): void => {
        if (!this.endCallPending) {
          return;
        }
        if (this.client?.IsAudioPlaying) {
          this.endCallDrainTimer = setTimeout(waitForAudioDrain, END_CALL_AUDIO_POLL_MS);
          return;
        }
        finish();
      };
      this.endCallStateSub = this._connectionState$.subscribe((state) => {
        if (state === 'speaking') {
          sawSpeaking = true;
          if (this.endCallDrainTimer) {
            clearTimeout(this.endCallDrainTimer);
            this.endCallDrainTimer = null;
          }
        } else if (sawSpeaking && state === 'listening') {
          if (this.endCallDrainTimer) {
            clearTimeout(this.endCallDrainTimer);
          }
          this.endCallDrainTimer = setTimeout(waitForAudioDrain, END_CALL_DRAIN_GRACE_MS);
        }
      });
      this.endCallMaxTimer = setTimeout(finish, END_CALL_MAX_WAIT_MS);
    }
    return {
      Success: true,
      EndingCall: true,
      Message: 'Say a brief goodbye; the call will end as soon as you finish speaking.',
    };
  }

  /** Clears any pending graceful hang-up timers and state subscriptions. */
  private clearPendingEndCall(): void {
    this.endCallPending = false;
    if (this.endCallDrainTimer) {
      clearTimeout(this.endCallDrainTimer);
      this.endCallDrainTimer = null;
    }
    if (this.endCallMaxTimer) {
      clearTimeout(this.endCallMaxTimer);
      this.endCallMaxTimer = null;
    }
    this.endCallStateSub?.unsubscribe();
    this.endCallStateSub = null;
  }

  /**
   * The client tools in effect right now, resolved through the same unified resolver the server uses
   * (`override → session → app → static`, first match wins): the host's registered tools (described
   * by the manifest the host streams when it did not describe them itself) first, then the app and
   * agent tiers the server resolved at mint. Only the host-registered tools can RUN here; the
   * other tiers describe what the app declares.
   */
  private resolveAppClientTools(): ClientToolMetadata[] {
    const manifest = this._appContext$.value?.Capabilities?.Tools ?? [];
    return ResolveClientTools({
      agentId: '',
      sessionTools: MergeToolMetadata(this.appToolRegistry.ToMetadata(), manifest),
      appTools: this.sessionClientTools?.App,
      staticTools: this.sessionClientTools?.Static,
    });
  }

  /**
   * Executes a host-registered surface client tool by name (the {@link RealtimeChannelContext.ExecuteClientTool}
   * implementation). Tolerant: an unknown tool or a thrown handler resolves to a structured
   * `Success: false` result the channel narrates — never throws. A tool the app declares but the host has
   * not registered a handler for says so, instead of reading like a typo. A handler that returns an object with
   * `Success: false` also gives `Success: false`, with the handler's `ErrorMessage` and its object as `Result`.
   *
   * @param name The tool name (the model's `action`).
   * @param params The tool parameters.
   * @returns A structured result for the channel to serialize back to the model.
   */
  private async executeAppClientTool(
    name: string,
    params: Record<string, unknown>
  ): Promise<{ Success: boolean; Result?: unknown; ErrorMessage?: string }> {
    const handler = this.appToolRegistry.Find(name)?.Handler;
    if (!handler) {
      return { Success: false, ErrorMessage: this.describeMissingClientTool(name) };
    }
    try {
      const result = await handler(params ?? {});
      return reportsFailure(result)
        ? { Success: false, ErrorMessage: failureMessage(result), Result: result }
        : { Success: true, Result: result };
    } catch (error) {
      return { Success: false, ErrorMessage: error instanceof Error ? error.message : String(error) };
    }
  }

  /** The model-readable reason a client tool could not run. */
  private describeMissingClientTool(name: string): string {
    const available = this.appToolRegistry.Names().join(', ');
    const wanted = (name ?? '').trim().toLowerCase();
    const declared = this.resolveAppClientTools().find((t) => t.Name.trim().toLowerCase() === wanted);
    if (declared) {
      return `The client tool "${name}" is declared for this app but this surface has not registered it, so it cannot run right now. Available: ${available || '(none)'}.`;
    }
    return `No client tool named "${name}" is available on this surface. Available: ${available || '(none)'}.`;
  }

  /**
   * Runs a channel-specific GraphQL operation through the live session's provider (the
   * {@link RealtimeChannelContext.ExecuteServerAction} implementation). Best-effort: any
   * transport/server error is logged and resolves to `null` so the calling channel can map
   * the failure to a model-readable result string without `try/catch`.
   */
  private async executeChannelServerAction<TResult>(query: string, variables: Record<string, JSONValue>): Promise<TResult | null> {
    try {
      const result = await this.gql().ExecuteGQL(query, variables);
      return (result as TResult) ?? null;
    } catch (error) {
      console.error('[RealtimeSession] Channel server action failed:', error);
      return null;
    }
  }

  /**
   * A channel asked the live model to SPEAK in reaction to channel input (e.g. a widget
   * submission or initial tour step) — routed through the client's spoken-update channel.
   * When called before the session reaches `listening`/`isSessionLive()` (for example during
   * channel `OnInitialize()` or `OnSessionStarted()`), queues the latest prompt and flushes it
   * once live right after the channel catalog note; empty instructions are dropped.
   */
  private requestChannelSpokenResponse(instructions: string): void {
    const trimmed = instructions?.trim() ?? '';
    if (trimmed.length === 0) {
      return;
    }
    if (!this.client || !this.isSessionLive()) {
      this.pendingChannelSpokenResponse = trimmed;
      return;
    }
    this.pendingChannelSpokenResponse = null;
    this.client.RequestSpokenUpdate(trimmed);
  }

  /** Flushes a channel spoken response queued while the session was still connecting. */
  private flushPendingChannelSpokenResponse(): void {
    if (!this.pendingChannelSpokenResponse || !this.client || !this.isSessionLive()) {
      return;
    }
    const instructions = this.pendingChannelSpokenResponse;
    this.pendingChannelSpokenResponse = null;
    this.client.RequestSpokenUpdate(instructions);
  }

  /** Cancels any active provider speech and clears a pre-live queued channel spoken prompt. */
  private cancelChannelActiveResponse(): void {
    this.pendingChannelSpokenResponse = null;
    this.client?.CancelActiveResponse();
  }

  /**
   * Applies the PRIOR session's saved channel states (resume continuity): parses the
   * server-supplied map and offers each entry to the matching active plugin via
   * {@link BaseRealtimeChannelClient.RestoreState}. Fully tolerant — malformed payloads,
   * unknown channels, and plugin rejections are logged and skipped; the session start is
   * never affected.
   */
  private applyPriorChannelStates(statesJson: string | null | undefined): void {
    this.priorChannelStates = {};
    if (!statesJson) {
      return;
    }
    try {
      const parsed: unknown = JSON.parse(statesJson);
      if (parsed === null || typeof parsed !== 'object') {
        return;
      }
      this.priorChannelStates = parsed as Record<string, string>;
    } catch {
      console.warn('[RealtimeSession] PriorChannelStatesJson was malformed — starting channels fresh');
      return;
    }
    let restoredAnyActive = false;
    for (const plugin of this._activeChannels$.value) {
      if (this.restorePriorChannelState(plugin)) {
        restoredAnyActive = true;
      }
    }
    // Mount any advertised ('on-demand') channels that carry saved prior-session state so
    // Workspace / Browser / etc. resume visibly right where the prior session left off.
    let mountedAdvertised = false;
    for (const prepared of [...this.advertisedChannels]) {
      const state = this.priorChannelStates[prepared.Plugin.ChannelName];
      if (typeof state !== 'string' || state.length === 0) {
        continue;
      }
      mountedAdvertised = true;
      this.mountAdvertisedChannel(prepared.Plugin).catch((error) => {
        console.warn(`[RealtimeSession] Failed to mount advertised channel '${prepared.Plugin.ChannelName}' on resume:`, error);
      });
    }
    // Re-publish ActiveChannels$ when already-mounted channels restored prior state without
    // an advertised mount emitting afterward, so listeners see updated HasChannelBeenUsed().
    if (restoredAnyActive && !mountedAdvertised) {
      this._activeChannels$.next([...this._activeChannels$.value]);
    }
  }

  /** Offers one plugin its prior-session state, if there is one. Rejections and throws are logged, never fatal. */
  private restorePriorChannelState(plugin: BaseRealtimeChannelClient): boolean {
    const state = this.priorChannelStates[plugin.ChannelName];
    if (typeof state !== 'string' || state.length === 0) {
      return false;
    }
    try {
      if (plugin.RestoreState(state)) {
        this.usedChannelNames.add(plugin.ChannelName);
        return true;
      }
      console.warn(`[RealtimeSession] Channel '${plugin.ChannelName}' declined its prior-session state — starting fresh`);
      return false;
    } catch (error) {
      console.warn(`[RealtimeSession] Channel '${plugin.ChannelName}' restore threw — starting fresh`, error);
      return false;
    }
  }

  /**
   * Persists a channel's state as a first-class versioned artifact (`MJ: Artifacts`) via the
   * `SaveSessionChannelArtifact` mutation — the channel-context capability behind e.g. the
   * whiteboard's "Save to artifacts". Best-effort: returns the created Artifact ID, or null
   * on any failure (logged, never thrown). Uses the live session id, falling back to the
   * teardown-captured one so "save my board" works right after the call ends.
   */
  private async saveChannelArtifact(channelName: string, name: string, contentJson: string): Promise<string | null> {
    const sessionId = this.agentSessionId ?? this.lastKnownSessionIdForSaves();
    if (!sessionId || !name.trim() || !contentJson) {
      return null;
    }
    try {
      const result = await this.gql().ExecuteGQL(
        `mutation SaveSessionChannelArtifact($agentSessionId: String!, $channelName: String!, $name: String!, $contentJson: String!) {
          SaveSessionChannelArtifact(agentSessionId: $agentSessionId, channelName: $channelName, name: $name, contentJson: $contentJson) {
            Success
            ErrorMessage
            ArtifactID
            ArtifactVersionID
          }
        }`,
        { agentSessionId: sessionId, channelName, name: name.trim(), contentJson }
      ) as { SaveSessionChannelArtifact?: { Success: boolean; ErrorMessage?: string; ArtifactID?: string } };
      const payload = result?.SaveSessionChannelArtifact;
      if (!payload?.Success) {
        console.warn(`[RealtimeSession] Save-as-artifact failed for '${channelName}': ${payload?.ErrorMessage ?? 'unknown error'}`);
        return null;
      }
      return payload.ArtifactID ?? null;
    } catch (error) {
      console.warn(`[RealtimeSession] Save-as-artifact errored for '${channelName}':`, error);
      return null;
    }
  }

  /** Most recent session id captured by the save pipeline (post-teardown saves). */
  private lastKnownSessionIdForSaves(): string | null {
    for (const pending of this.pendingChannelSaves.values()) {
      if (pending.SessionID) {
        return pending.SessionID;
      }
    }
    return null;
  }

  /**
   * Schedules the DEBOUNCED state-of-record save for a channel: each request replaces the
   * pending payload (latest state wins) and re-arms the timer; the session id is captured
   * while live so the teardown flush can persist onto the just-closed session.
   */
  private scheduleChannelSave(channelName: string, stateJson: string): void {
    const pending = this.pendingChannelSaves.get(channelName);
    if (pending) {
      clearTimeout(pending.Timer);
    }
    this.pendingChannelSaves.set(channelName, {
      Timer: setTimeout(() => this.flushChannelSave(channelName), RealtimeSessionRuntime.channelSaveDebounceMs),
      StateJson: stateJson,
      SessionID: this.agentSessionId ?? pending?.SessionID ?? null
    });
  }

  /** Fires one pending channel save (best-effort; {@link SaveChannelState} logs failures). */
  private flushChannelSave(channelName: string): void {
    const pending = this.pendingChannelSaves.get(channelName);
    if (!pending) {
      return;
    }
    this.pendingChannelSaves.delete(channelName);
    clearTimeout(pending.Timer);
    void this.SaveChannelState(channelName, pending.StateJson, pending.SessionID);
  }

  /** Final teardown flush: persist every channel's unsaved state immediately. */
  private flushAllChannelSaves(): void {
    for (const channelName of [...this.pendingChannelSaves.keys()]) {
      this.flushChannelSave(channelName);
    }
  }

  /** Disposes all channel plugins (errors contained per plugin) and clears the live set. */
  private disposeChannels(): void {
    for (const plugin of this._activeChannels$.value) {
      try {
        plugin.Dispose();
      } catch (error) {
        console.error(`[RealtimeSession] Channel '${plugin.ChannelName}' Dispose failed:`, error);
      }
    }
    if (this._activeChannels$.value.length > 0) {
      this._activeChannels$.next([]);
    }
    this.usedChannelNames.clear();
    // Channels that were prepared or advertised but never mounted were never initialized, so there is
    // nothing to dispose — only the bookkeeping to forget.
    this.discardUnmountedChannels();
    this.catalogNotePending = false;
    this.pendingInitialContextNotes = [];
    this.pendingChannelSpokenResponse = null;
    this.focusedChannelKey = null;
    this.lastNotedFocusedChannel = undefined;
    this.focusedChannelNotePending = false;
    this.resolvedChannels.clear();
    this.priorChannelStates = {};
    this.sessionClientTools = null;
  }

  // ── Realtime client resolution + wiring ────────────────────────────────────

  /**
   * Resolves the provider-direct realtime client for `provider` through the MJ
   * ClassFactory — the client-side mirror of how server drivers are resolved from
   * `BaseRealtimeModel`. Throws a clear error when no driver is registered for the
   * provider (e.g. its Load function was never called).
   */
  private createRealtimeClient(provider: string): BaseRealtimeClient {
    const registration = MJGlobal.Instance.ClassFactory.GetRegistration(BaseRealtimeClient, provider);
    if (!registration) {
      throw new Error(
        `No realtime client registered for provider '${provider}'. ` +
          `Ensure the provider's client driver package is imported and its Load function called.`
      );
    }
    const client = MJGlobal.Instance.ClassFactory.CreateInstance<BaseRealtimeClient>(BaseRealtimeClient, provider);
    if (!client) {
      throw new Error(`Failed to instantiate the realtime client for provider '${provider}'`);
    }
    return client;
  }

  /**
   * Builds the client-direct session config the realtime client connects with.
   * Aggregates the tracks active channels source and sink under {@link REQUESTED_TRACKS_SESSION_KEY} so the
   * driver can negotiate them (e.g., inbound video for Whiteboard / RemoteBrowser, outbound video for a
   * channel that shows the agent's video). A track the model does not support resolves to `'unsupported'`.
   * The session's transport and relay URL go to the driver as minted (an unknown transport is left out: direct), and so
   * does the catalog timing, on the typed fields.
   */
  public BuildClientConfig(session: StartRealtimeClientSessionResult): ClientRealtimeSessionConfig {
    const sessionConfig = this.parseSessionConfig(session.SessionConfigJson);
    const channelTracks = this._activeChannels$.value.flatMap((c) => [...c.GetSourcedTracks(), ...c.GetSunkTracks()]);
    if (channelTracks.length > 0) {
      // The requested tracks cross a JSON boundary — the driver reads them back out of the session
      // config bag (`GeminiRealtimeClient.parseSessionConfig`). A `RealtimeTrackDescriptor` is NOT
      // structurally a `JSONValue`: it has no index signature and `UsageBasis` is readonly, so the
      // conversion is written out rather than asserted. Dedupe key and precedence are unchanged —
      // audio floor first, then anything the mint supplied, then the channels' own tracks.
      const existing: readonly JSONValue[] = Array.isArray(sessionConfig[REQUESTED_TRACKS_SESSION_KEY])
        ? sessionConfig[REQUESTED_TRACKS_SESSION_KEY]
        : [];
      const trackMap = new Map<string, JSONValue>();
      for (const t of DEFAULT_REALTIME_AUDIO_TRACKS) {
        trackMap.set(`${t.Direction}:${t.Modality}`, trackDescriptorToJSON(t));
      }
      for (const raw of existing) {
        const key = trackKeyFromJSON(raw);
        if (key) {
          trackMap.set(key, raw);
        }
      }
      for (const t of channelTracks) {
        trackMap.set(`${t.Direction}:${t.Modality}`, trackDescriptorToJSON(t));
      }
      sessionConfig[REQUESTED_TRACKS_SESSION_KEY] = Array.from(trackMap.values());
    }
    const transport = ParseRealtimeClientTransport(session.Transport);
    const effectiveOutputMode = MinRealtimeOutputMode(
      IsRealtimeOutputMode(session.OutputMode) ? session.OutputMode : undefined,
      this.activeOutputMode,
      this.activeHostNarrowing?.OutputMode,
    );
    return {
      Provider: session.Provider,
      Model: session.Model,
      EphemeralToken: session.EphemeralToken,
      ExpiresAt: session.ExpiresAt,
      ...(transport ? { Transport: transport } : {}),
      ...(session.RelayUrl ? { RelayUrl: session.RelayUrl } : {}),
      ...(effectiveOutputMode === 'listen-only' ? { OutputMode: 'listen-only' as const } : {}),
      ...(this.activeListenOnlyOptions ? { ListenOnly: this.activeListenOnlyOptions } : {}),
      ...timingFieldsOf(session),
      SessionConfig: sessionConfig
    };
  }

  /** @deprecated Use {@link BuildClientConfig}. */
  public buildClientConfig(session: StartRealtimeClientSessionResult): ClientRealtimeSessionConfig {
    return this.BuildClientConfig(session);
  }

  /**
   * Parses the server-built session config JSON. On failure, logs and returns an empty
   * object — the client treats an empty config as "nothing to apply", so the session
   * still opens (mirroring the prior behavior of skipping the config update).
   */
  private parseSessionConfig(sessionConfigJson: string | null): JSONObject {
    if (!sessionConfigJson) {
      return {};
    }
    try {
      return JSON.parse(sessionConfigJson) as JSONObject;
    } catch (error) {
      console.error('[RealtimeSession] Failed to parse/apply SessionConfigJson:', error);
      return {};
    }
  }

  /**
   * Mints a fresh single-use ephemeral credential (or extends the relay grant) for an active
   * browser realtime session via `RefreshRealtimeClientSessionToken(agentSessionId, allowFreshReopen)`.
   * During rolling upgrades where an older MJServer does not expose `RefreshRealtimeClientSessionToken`
   * yet, falls back once to the initial credential if its `ExpiresAt` is still in the future.
   */
  private async refreshClientSessionCredential(
    initialSession: StartRealtimeClientSessionResult,
    options?: RealtimeClientTokenRefreshOptions
  ): Promise<RefreshedRealtimeClientCredential> {
    const agentSessionId = this.agentSessionId ?? initialSession.AgentSessionId;
    if (!agentSessionId) {
      throw new Error('Cannot refresh realtime session credential: no active agentSessionId');
    }
    const allowFreshReopen = options?.AllowFreshReopen === true;
    const buildMutation = (includeKindAndReopen: boolean): string =>
      includeKindAndReopen && allowFreshReopen
        ? `
      mutation RefreshRealtimeClientSessionToken($agentSessionId: String!, $allowFreshReopen: Boolean) {
        RefreshRealtimeClientSessionToken(agentSessionId: $agentSessionId, allowFreshReopen: $allowFreshReopen) {
          Success
          ErrorMessage
          Kind
          EphemeralToken
          ExpiresAt
          RelayUrl
          SessionConfigJson
          ConnectionMaxSeconds
          SessionMaxSeconds
          ReconnectBufferSeconds
          TrustNativeResumption
        }
      }
    `
        : `
      mutation RefreshRealtimeClientSessionToken($agentSessionId: String!) {
        RefreshRealtimeClientSessionToken(agentSessionId: $agentSessionId) {
          Success
          ErrorMessage
          EphemeralToken
          ExpiresAt
          RelayUrl
          SessionConfigJson
          ConnectionMaxSeconds
          SessionMaxSeconds
          ReconnectBufferSeconds
          TrustNativeResumption
        }
      }
    `;
    try {
      type RefreshGraphQLPayload = {
        RefreshRealtimeClientSessionToken?: {
          Success: boolean;
          ErrorMessage?: string;
          Kind?: string | null;
          EphemeralToken?: string;
          ExpiresAt?: string;
          RelayUrl?: string | null;
          SessionConfigJson?: string | null;
        } & RealtimeTimingResultFields;
      };
      let response: RefreshGraphQLPayload;
      if (allowFreshReopen) {
        try {
          response = (await this.gql().ExecuteGQL(buildMutation(true), {
            agentSessionId,
            allowFreshReopen: true,
          })) as RefreshGraphQLPayload;
        } catch (err) {
          if (
            IsUnsupportedGraphQLExtension(err, 'allowFreshReopen') ||
            IsUnsupportedGraphQLExtension(err, 'Kind')
          ) {
            response = (await this.gql().ExecuteGQL(buildMutation(false), {
              agentSessionId,
            })) as RefreshGraphQLPayload;
          } else {
            throw err;
          }
        }
      } else {
        response = (await this.gql().ExecuteGQL(buildMutation(false), {
          agentSessionId,
        })) as RefreshGraphQLPayload;
      }
      const result = response?.RefreshRealtimeClientSessionToken;
      if (!result?.Success) {
        throw new Error(result?.ErrorMessage ?? 'RefreshRealtimeClientSessionToken failed');
      }
      const effectiveRelayUrl = result.RelayUrl || initialSession.RelayUrl;
      const isRelayRefresh =
        result.Kind === 'relay' ||
        initialSession.Transport === 'relay' ||
        (!result.EphemeralToken && Boolean(effectiveRelayUrl));
      if (!isRelayRefresh && !result.EphemeralToken) {
        throw new Error(result?.ErrorMessage ?? 'RefreshRealtimeClientSessionToken returned no token');
      }
      return {
        Kind: isRelayRefresh ? 'relay' : 'token',
        EphemeralToken: result.EphemeralToken ?? '',
        ExpiresAt: result.ExpiresAt ?? initialSession.ExpiresAt,
        ...(effectiveRelayUrl ? { RelayUrl: effectiveRelayUrl } : {}),
        ...timingFieldsOf(result),
        SessionConfig: this.parseSessionConfig(result.SessionConfigJson ?? initialSession.SessionConfigJson),
      };
    } catch (error) {
      const initialExpiryMs = Date.parse(initialSession.ExpiresAt);
      if (
        IsUnsupportedGraphQLExtension(error, 'RefreshRealtimeClientSessionToken') &&
        Number.isFinite(initialExpiryMs) &&
        initialExpiryMs > Date.now()
      ) {
        const isRelay = initialSession.Transport === 'relay' || (!initialSession.EphemeralToken && Boolean(initialSession.RelayUrl));
        return {
          Kind: isRelay ? 'relay' : 'token',
          EphemeralToken: initialSession.EphemeralToken,
          ExpiresAt: initialSession.ExpiresAt,
          ...(initialSession.RelayUrl ? { RelayUrl: initialSession.RelayUrl } : {}),
          SessionConfig: this.parseSessionConfig(initialSession.SessionConfigJson),
        };
      }
      throw error;
    }
  }

  /** Subscribes this service's policy handlers to the realtime client's events. */
  private wireClientHandlers(client: BaseRealtimeClient): void {
    client.OnStateChange((state: RealtimeClientState) => {
      if (this.client !== client) return;
      this.onClientStateChange(state);
    });
    client.OnResponseActivity?.((active: boolean) => {
      if (this.client !== client) return;
      this.onClientResponseActivity(active);
    });
    client.OnTranscript((transcript: RealtimeClientTranscript) => {
      if (this.client !== client) return;
      void this.onClientTranscript(transcript);
    });
    client.OnToolCall((call: RealtimeClientToolCall) => {
      if (this.client !== client) return;
      void this.handleToolCall(call);
    });
    client.OnError((error: RealtimeClientError) => {
      console.error('[RealtimeSession] Provider error event:', JSON.stringify(error), error);
      if (error.Fatal && this.client === client) {
        this.lastSessionError = error;
        // While the start is still running, its own failure path reports the error and ends the call
        // (runMintedSession throws on this recorded Fatal after Connect, even if Connect resolves):
        // ending it here would bump startGeneration, so the start would read as ended by the host and
        // never set LastStartError.
        if (!this.callWentLive) {
          return;
        }
        // An explicit teardown is already ending the call and the client stays current until its
        // finally: a driver reporting its own close as Fatal from inside Disconnect() is part of that
        // clean End, and must not flip it to 'error' or start a second teardown.
        if (this.teardownInFlight) {
          return;
        }
        // The driver is dead on the wire; nothing resumes after it says Fatal. End the call the way a
        // failed start ends: the row closes as Error, the microphone is released, the host is told
        // through SessionEnded$ (MJ#4629). A host's own End afterwards finds nothing to do.
        // Captured now: teardown nulls agentSessionId, and the failure it reports must name the session.
        const failedSessionId = this.agentSessionId;
        void this.endOnFailure().catch((teardownError: unknown) => {
          console.error(`[RealtimeSession] Teardown after a fatal provider error failed for session ${failedSessionId}:`, teardownError);
        });
      }
    });
    client.OnUsage((usage: RealtimeClientUsage) => {
      if (this.client !== client) return;
      this.onUsageDelta(usage);
    });
    client.OnInterruption(() => {
      if (this.client !== client) return;
      this.cancelPendingNarration();
    });
    client.OnUserSpeechStart((itemId?: string) => {
      if (this.client !== client) return;
      this.markUserSpeechStart(itemId);
    });
    client.OnRemoteVideo((video: MediaVideoSource) => this.onAgentVideo(client, video));
  }

  /**
   * The model's video arrived: publish it on {@link AgentVideo$}, and mark each channel that shows it (one that sinks
   * outbound video) as used, so the host shows its surface. A client the session has already let go of is ignored, so a
   * late frame cannot bring the video back after the call.
   */
  private onAgentVideo(client: BaseRealtimeClient, video: MediaVideoSource): void {
    if (this.client !== client) {
      return;
    }
    this._agentVideo$.next(video);
    for (const channel of this._activeChannels$.value) {
      if (channel.ShowsAgentVideo) {
        this.noteChannelActivity(channel);
      }
    }
  }

  /** Clears {@link AgentVideo$} when the call's client goes. */
  private clearAgentVideo(): void {
    if (this._agentVideo$.value !== null) {
      this._agentVideo$.next(null);
    }
  }

  /** Tracks internal provider response turns (`response.created` / `response.done`) for silent thinking feedback. */
  private onClientResponseActivity(active: boolean): void {
    this.clientResponseActive = active;
    if (active) {
      if (this._connectionState$.value === 'listening') {
        this.setConnectionState('thinking');
      }
      return;
    }
    if (
      this._connectionState$.value === 'thinking' &&
      this.inFlightCallIds.size === 0 &&
      this.inFlightClientTools.size === 0
    ) {
      this.setConnectionState('listening');
    }
  }

  /** Maps a client state event onto the UI connection state. */
  private onClientStateChange(state: RealtimeClientState): void {
    const mapped = this.mapClientState(state);
    if (mapped) {
      if (mapped === 'speaking') {
        this.userTurnPendingAssistantSpeech = false;
      }
      this.setConnectionState(mapped);
      this.flushChannelCatalogNote();
      this.flushInitialContextNotes();
      this.flushFocusedChannelNote();
      this.flushPendingChannelSpokenResponse();
    }
  }

  /**
   * Translates {@link RealtimeClientState} into {@link RealtimeConnectionState}. `'connected'`
   * is suppressed (the UI stays 'connecting' until the control channel opens → 'listening'),
   * and `'closed'` never overwrites a terminal 'error' the service itself recorded.
   */
  private mapClientState(state: RealtimeClientState): RealtimeConnectionState | null {
    switch (state) {
      case 'connecting':
        return 'connecting';
      case 'connected':
        return null;
      case 'listening':
        return 'listening';
      case 'speaking':
        return 'speaking';
      case 'error':
        return 'error';
      case 'closed':
        return this._connectionState$.value === 'error' ? null : 'closed';
    }
  }

  /** True when the live control channel is usable (open and not torn down / failed). */
  private isSessionLive(): boolean {
    const state = this._connectionState$.value;
    return state === 'listening' || state === 'speaking' || state === 'thinking';
  }

  /**
   * Moves {@link ConnectionState$} to `state`, and {@link Resuming$} first: a `'connecting'` while the call is live, or
   * already resuming, is a resume; any other state ends one. Every state change goes through here.
   */
  private setConnectionState(state: RealtimeConnectionState): void {
    const resuming = state === 'connecting' && (this._resuming$.value || this.isSessionLive());
    if (resuming !== this._resuming$.value) {
      this._resuming$.next(resuming);
    }
    this._connectionState$.next(state);
  }

  // ── Transcript policy ──────────────────────────────────────────────────────

  /**
   * Applies transcript policy to client transcript events. Interim deltas don't become
   * captions/turns (the client already drives the speaking state) but DO mark this turn's
   * audio-start offset against the recording (the first interim fires as the audio/text
   * starts flowing — see {@link markTurnAudioStart}). Final NORMAL assistant turns become
   * captions + persisted transcripts; final NARRATION turns are EPHEMERAL by product
   * decision — emitted on {@link DelegationNarration$} only, never a caption, never
   * relayed/persisted. User turns ride the caption + relay path.
   */
  private async onClientTranscript(transcript: RealtimeClientTranscript): Promise<void> {
    if (!transcript.IsFinal) {
      // First interim of a NEW turn = that turn's audio is starting NOW. Stamp the
      // recording-relative start here so a turn whose audio begins AFTER a tool-call /
      // silence gap is timed where its audio really is — not inherited from the prior
      // turn's end. Narration interims are ephemeral and excluded (Kind guard inside).
      this.markTurnAudioStart(transcript.Kind);
      if (transcript.Role === 'Assistant') {
        this.userTurnPendingAssistantSpeech = false;
      }
      if (transcript.Role === 'User') {
        if (!this.hasActiveInterimUserCaption) {
          if (transcript.Text.trim().length === 0) {
            return;
          }
          this.userTurnPendingAssistantSpeech = true;
          this.hasActiveInterimUserCaption = true;
          this.pendingUserCaption = transcript.Text;
          this.appendCaption({ Role: 'User', Text: this.pendingUserCaption });
        } else {
          this.pendingUserCaption += transcript.Text;
          this.replaceLastCaption('User', this.pendingUserCaption);
        }
      }
      return;
    }
    if (transcript.Role === 'User' && transcript.Text.trim().length === 0) {
      // An empty final user transcript (a VAD false positive, an empty transcription) never reaches
      // relayTranscript, so release its onset here: it must not become the next real turn's start.
      this.releaseUserSpeechStart(transcript.ItemId);
    }
    if (transcript.Role === 'Assistant') {
      this.userTurnPendingAssistantSpeech = false;
      this.hasActiveInterimUserCaption = false;
      this.pendingUserCaption = '';
      if (transcript.Kind === 'narration') {
        if (transcript.IsThought) {
          this._thoughtNarration$.next({
            CallID: 'thought-session',
            Text: transcript.Text,
            IsFinal: transcript.IsFinal ?? true,
          });
        } else {
          this._delegationNarration$.next({ Text: transcript.Text });
          // Remember what was actually SAID so later updates build on it instead of repeating.
          this.spokenNarrations.push(transcript.Text);
          if (this.spokenNarrations.length > RealtimeSessionRuntime.maxPriorNarrations) {
            this.spokenNarrations.shift();
          }
        }
      } else if (transcript.ReplacesPrevious) {
        // CORRECTION (e.g. ElevenLabs post-barge-in re-finalization): this final
        // SUPERSEDES the previous final assistant turn — replace the caption in place
        // and tell the server to update the persisted turn instead of appending.
        this.replaceLastCaption('Assistant', transcript.Text);
        await this.relayTranscript('assistant', transcript.Text, true);
      } else {
        this.appendCaption({ Role: 'Assistant', Text: transcript.Text });
        await this.relayTranscript('assistant', transcript.Text);
      }
    } else if (this.hasActiveInterimUserCaption) {
      this.hasActiveInterimUserCaption = false;
      this.pendingUserCaption = '';
      if (transcript.Text.trim().length === 0) {
        return;
      }
      this.replaceLastCaption('User', transcript.Text);
      if (this.firstUserTranscript === null) {
        this.firstUserTranscript = transcript.Text;
      }
      await this.relayTranscript('user', transcript.Text, false, 'speech', transcript.ItemId);
      this.listenOnlyCoordinator?.OnTranscriptFinal(transcript.Text, this.activeSpeaker?.Role);
    } else if (transcript.ReplacesPrevious) {
      // STREAMING user transcription: providers like Grok and OpenAI Live emit the growing utterance as repeated
      // events (each the full text so far), flagging all but the first ReplacesPrevious. Update the
      // in-place User caption + persisted turn instead of stacking a new bubble per increment — the
      // same correction semantics the assistant branch uses. (Classic OpenAI Realtime sends one final → the else path.)
      if (transcript.Text.trim().length === 0) {
        return;
      }
      this.replaceLastCaption('User', transcript.Text);
      await this.relayTranscript('user', transcript.Text, true, 'speech', transcript.ItemId);
      this.listenOnlyCoordinator?.OnTranscriptFinal(transcript.Text, this.activeSpeaker?.Role);
    } else {
      await this.onUserTranscript(transcript.Text, 'speech', transcript.ItemId);
    }
  }

  /**
   * Stamps the recording-relative offset at which the IN-FLIGHT turn's audio actually began,
   * the moment that turn's audio/text first starts flowing (its FIRST interim transcript).
   *
   * This is the fix for transcript cues drifting out of sync with the audio when a tool-call /
   * silence gap sits between turns: the old model inherited the next turn's start from the
   * PREVIOUS turn's end (assumes contiguous turns), so a post-gap turn's cue pointed ~gap-length
   * too early. Capturing the start where the audio truly begins keeps the cue aligned.
   *
   * Guards:
   * - only when recording ({@link recorder} present),
   * - only ONCE per turn ({@link turnAudioStartCaptured}) so mid-turn interim deltas don't move it,
   * - NORMAL turns only — NARRATION interims are ephemeral and never persisted, so they must not
   *   claim the next real turn's start slot.
   *
   * Stamped on a turn's first interim transcript (all drivers for the assistant — the post-tool-gap
   * assistant answer — and user-interim drivers like Gemini/AssemblyAI). Final-only user turns
   * (OpenAI-protocol drivers) take their start from {@link markUserSpeechStart}'s own slot
   * instead; one with no speech-start signal either (ElevenLabs) relays `null` as-is.
   */
  private markTurnAudioStart(kind: 'normal' | 'narration'): void {
    if (this.turnAudioStartCaptured || kind === 'narration') {
      return;
    }
    const offset = this.nowTurnOffsetMs();
    if (offset === null) {
      return;
    }
    this.currentTurnStartMs = offset;
    this.turnAudioStartCaptured = true;
  }

  /**
   * Stamps the user speech onset when the client signals that the user began to speak. When the
   * driver supplies a conversation `itemId`, records the FIRST onset for that item in
   * {@link userSpeechStartByItemId} so a mid-sentence pause that re-fires with the same id keeps the
   * original start. When no `itemId` is supplied, stamps the single-slot {@link userSpeechStartMs}
   * fallback (keeping the first onset unless {@link userSpeechStartSuperseded} is set).
   */
  private markUserSpeechStart(itemId?: string): void {
    this.userTurnPendingAssistantSpeech = true;
    if (itemId !== undefined && itemId.length > 0) {
      if (this.userSpeechStartByItemId.has(itemId)) {
        return;
      }
      const offset = this.nowTurnOffsetMs();
      if (offset === null) {
        return;
      }
      this.userSpeechStartByItemId.set(itemId, offset);
      return;
    }
    if (this.userSpeechStartMs !== null && !this.userSpeechStartSuperseded) {
      return;
    }
    const offset = this.nowTurnOffsetMs();
    if (offset === null) {
      return;
    }
    this.userSpeechStartMs = offset;
    this.userSpeechStartSuperseded = false;
  }

  /**
   * Ends the held user onset: a final user transcript (empty or not) closed the utterance it began.
   * When `itemId` is supplied, deletes only that item's entry in {@link userSpeechStartByItemId};
   * otherwise clears the unkeyed single slot.
   */
  private releaseUserSpeechStart(itemId?: string): void {
    if (itemId !== undefined && itemId.length > 0) {
      this.userSpeechStartByItemId.delete(itemId);
      return;
    }
    this.userSpeechStartMs = null;
    this.userSpeechStartSuperseded = false;
  }

  /**
   * Consumes and deletes the onset recorded for `itemId` in {@link userSpeechStartByItemId}. When a
   * matching onset is found, also deletes any remaining map entry with an earlier offset so a VAD
   * false positive whose transcription never arrived cannot accumulate in the map.
   */
  private takeKeyedUserSpeechStart(itemId: string): number | null {
    const onset = this.userSpeechStartByItemId.get(itemId) ?? null;
    this.userSpeechStartByItemId.delete(itemId);
    if (onset !== null) {
      for (const [otherId, otherOnset] of this.userSpeechStartByItemId) {
        if (otherOnset < onset) {
          this.userSpeechStartByItemId.delete(otherId);
        }
      }
    }
    return onset;
  }

  /**
   * The current per-turn offset in ms — the RECORDER's clock when one runs (an offset into a
   * seekable file), else the SESSION clock (#3832: orderable and displayable, not seekable),
   * else `null` before any call is live. One function so the two stamp sites cannot disagree
   * about which clock a session is on. Always whole milliseconds: the offsets travel as GraphQL
   * `Int`, which refuses a fraction, and a 48 kHz sample clock rarely lands on a whole millisecond.
   */
  private nowTurnOffsetMs(): number | null {
    if (this.recorder) {
      return Math.round(this.recorder.NowOffsetMs());
    }
    return this.sessionElapsedMs();
  }

  /**
   * Replaces the LAST caption of `role` in place (correction semantics); falls back to a
   * plain append when no such caption exists yet (e.g. the superseded turn predates this
   * client's caption window).
   */
  private replaceLastCaption(role: 'User' | 'Assistant', text: string): void {
    const captions = this._captions$.value;
    for (let i = captions.length - 1; i >= 0; i--) {
      if (captions[i].Role === role) {
        const next = [...captions];
        next[i] = { Role: role, Text: text };
        this._captions$.next(next);
        return;
      }
    }
    this.appendCaption({ Role: role, Text: text });
  }

  /**
   * Finalizes the user turn: push a caption + relay the final transcript.
   *
   * @param source `'typed'` for a {@link SendText} turn: it has no speech onset, so it neither takes
   *   nor clears the held one (a spoken transcript may still be pending for it).
   * @param itemId Provider conversation item id (`RealtimeClientTranscript.ItemId`) when present.
   */
  private async onUserTranscript(
    transcript: string,
    source: 'speech' | 'typed' = 'speech',
    itemId?: string,
  ): Promise<void> {
    if (transcript.trim().length === 0) {
      return;
    }
    this.userTurnPendingAssistantSpeech = true;
    if (this.firstUserTranscript === null) {
      // First spoken user utterance — the naming seed for a session-created conversation.
      this.firstUserTranscript = transcript;
    }
    this.appendCaption({ Role: 'User', Text: transcript });
    await this.relayTranscript('user', transcript, false, source, itemId);
    this.listenOnlyCoordinator?.OnTranscriptFinal(transcript, this.activeSpeaker?.Role);
  }

  // ── Tool calling ───────────────────────────────────────────────────────────

  /**
   * Routes a provider tool call: names matching a registered client-tool prefix execute
   * LOCALLY (UI tools — see {@link RegisterClientToolHandler}); everything else executes on
   * the MJ server. Either way the result feeds back to the model via
   * {@link BaseRealtimeClient.SendToolResult} so it speaks the outcome.
   */
  private async handleToolCall(call: RealtimeClientToolCall): Promise<void> {
    const clientHandler = this.findClientToolHandler(call.ToolName);
    if (clientHandler) {
      // Local UI tool: no server relay or thread delegation card, but track in-flight execution
      // so silent Cards surfaces can reflect live thinking/updating feedback immediately.
      this.inFlightClientTools.set(call.CallID, call.ToolName);
      this._inFlightClientTools$.next([...this.inFlightClientTools.values()]);
      if (this._connectionState$.value === 'listening') {
        this.setConnectionState('thinking');
      }
      let resultJson: string;
      try {
        resultJson = await this.executeClientTool(clientHandler, call);
      } finally {
        this.inFlightClientTools.delete(call.CallID);
        this._inFlightClientTools$.next([...this.inFlightClientTools.values()]);
        if (
          this.inFlightClientTools.size === 0 &&
          !this.clientResponseActive &&
          this.inFlightCallIds.size === 0 &&
          this._connectionState$.value === 'thinking'
        ) {
          this.setConnectionState('listening');
        }
      }
      this.client?.SendToolResult(call.CallID, resultJson);
      // Observability: record the channel tool call on the co-agent's run (run-only — NOT a chat
      // turn). Without this the run shows speech but never the browser_/Whiteboard_ actions the
      // co-agent took. Fire-and-forget; never disturbs the live surface mutation.
      void this.relayToolTurn(call.ToolName, call.ArgumentsJson, resultJson);
      return;
    }
    this.setConnectionState('thinking');
    if (this.inFlightCallIds.size === 0) {
      // A fresh delegation burst: anchor the first-update delay and clear the digest
      // buffer. Deliberately NOT reset: lastDelegationNarrationAt (the 8s spacing floor
      // is SESSION-global — sequential tool calls seconds apart must not re-arm the
      // faster first-update path, which read as "no debounce") and spokenNarrations
      // (so the story never repeats across closely-spaced calls).
      this.delegationBurstStartedAt = Date.now();
      this.delegationBurstHadPreSpeech = !this.userTurnPendingAssistantSpeech || (this.client?.IsAudioPlaying ?? false);
      this.userTurnPendingAssistantSpeech = false;
      this.narrationCount = 0;
      this.pendingNarrationMessages = [];
      this.lastNarratedTail = '';
    }
    this.inFlightCallIds.add(call.CallID);

    if (call.ToolName !== 'invoke-target-agent') {
      // Direct action: emit synthetic progress immediately so the conversation thread
      // and activity rail render an active "working" action card while the tool executes.
      this._delegationProgress$.next({
        CallID: call.CallID,
        ToolName: call.ToolName,
        Step: 'direct_action',
        Message: `Executing ${FormatToolName(call.ToolName)}`
      });
    }

    try {
      const resultJson = await this.executeSessionTool(call.CallID, call.ToolName, call.ArgumentsJson);
      this.emitDelegationResult(call.CallID, resultJson, call.ToolName);
      this.client?.SendToolResult(call.CallID, resultJson);
    } catch (error) {
      console.error('[RealtimeSession] Tool execution failed:', error);
      // Feed the error back so the model can narrate it rather than going silent.
      // success:false matters: ParseDelegationResultJson treats anything else as
      // success, which would flip the overlay's working card to a SUCCESS card
      // carrying the error text (matches the server broker's failure shape).
      const errorJson = JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : String(error)
      });
      this.emitDelegationResult(call.CallID, errorJson, call.ToolName);
      this.client?.SendToolResult(call.CallID, errorJson);
    }
  }

  /** Finds the registered client-tool handler whose prefix matches `toolName`, or `null`. */
  private findClientToolHandler(toolName: string): RealtimeClientToolHandler | null {
    for (const [prefix, handler] of this.clientToolHandlers) {
      if (toolName.startsWith(prefix)) {
        return handler;
      }
    }
    return null;
  }

  /**
   * Executes one client-tool call through its handler, wrapping any thrown error into a
   * `{ success: false, error }` JSON payload so the model can narrate the failure instead of
   * the call going silent.
   */
  private async executeClientTool(handler: RealtimeClientToolHandler, call: RealtimeClientToolCall): Promise<string> {
    try {
      return await handler(call.ToolName, call.ArgumentsJson);
    } catch (error) {
      console.error('[RealtimeSession] Client tool execution failed:', error);
      return JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  /**
   * Emits a delegation result so the overlay's "working" card flips to a result card with real
   * content. Parses the broker's `{success, output, runId}` | `{success:false, error}` shape via
   * {@link ParseDelegationResultJson}; if it isn't JSON, surfaces the raw string. The `runId`
   * (the delegated `MJ: AI Agent Runs` record) rides along as {@link RealtimeDelegationResult.RunID}
   * for the overlay's dev links, and any `artifacts` ride along as {@link RealtimeDelegationResult.Artifacts}
   * for the surface panel's artifact tabs.
   */
  private emitDelegationResult(callId: string, resultJson: string, toolName?: string): void {
    // The result will be spoken next — a deferred interim update is now pointless
    // (this is what keeps fast agents like Sage from narrating over their own answer),
    // and any progress still in the PubSub pipe for this call is stale.
    this.inFlightCallIds.delete(callId);
    this.cancelPendingNarration();
    if (this.cancelledCallIds.delete(callId)) {
      // The user explicitly cancelled this call: its card already flipped to the
      // "Cancelled by user" failed result, so the aborted run's late outcome must not
      // overwrite it. (The tool result still flows back to the model via the caller.)
      return;
    }
    const parsed = ParseDelegationResultJson(resultJson);
    this._delegationResult$.next({
      CallID: callId,
      ToolName: toolName,
      Success: parsed.Success,
      Output: parsed.Output,
      RunID: parsed.RunID,
      Artifacts: parsed.Artifacts
    });
    if (parsed.Success && parsed.Artifacts && parsed.Artifacts.length > 0) {
      void this.offerDelegationArtifacts(parsed.Artifacts);
    }
  }

  /**
   * Offers a delegated run's artifacts to the channels that host artifacts (an Interactive Component channel
   * shows a component artifact, or swaps in a newer version of one it already shows). Each channel is asked
   * first whether it wants them; an advertised, unopened channel that does is mounted before it is handed
   * them. One channel failing never stops the others, and nothing here can fail the delegation result,
   * which has already been emitted.
   */
  private async offerDelegationArtifacts(artifacts: readonly ParsedDelegationArtifact[]): Promise<void> {
    const candidates: Array<{ Plugin: BaseRealtimeChannelClient; IsOpen: boolean }> = [
      ...this._activeChannels$.value.map((plugin) => ({ Plugin: plugin, IsOpen: true })),
      ...this.advertisedChannels.map((prepared) => ({ Plugin: prepared.Plugin, IsOpen: false }))
    ];
    for (const { Plugin: plugin, IsOpen: isOpen } of candidates) {
      try {
        const config = this.GetResolvedChannel(plugin.ChannelName)?.Config ?? {};
        if (!plugin.AcceptsDelegationArtifacts(artifacts, config)) {
          continue;
        }
        if (!isOpen) {
          await this.mountAdvertisedChannel(plugin);
        }
        await plugin.OnDelegationArtifacts(artifacts);
        // Always reveal/mark the channel active when it took delegated artifacts, even for `open-on-start` channels
        // (e.g. ArtifactWorkspace) whose surface tab stays hidden until first activity.
        this.noteChannelActivity(plugin);
      } catch (error) {
        console.error(`[RealtimeSession] Channel '${plugin.ChannelName}' failed to take a delegated run's artifacts:`, error);
      }
    }
  }

  // ── Explicit delegation cancellation (server cancel channel) ───────────────

  /**
   * Cancels ONE in-flight delegated tool call — the overlay's per-card ✕ affordance.
   *
   * EXPLICIT USER INTENT ONLY (deliberate host policy): true barge-in never aborts
   * delegations — the narration design expects the user to talk while delegated work runs.
   * Calls the `CancelRealtimeSessionTool` mutation (ownership-gated server-side); when the
   * server reports it aborted the run, the card is flipped immediately to a FAILED
   * "Cancelled by user" result and the eventual late result from the aborted run is
   * suppressed (see {@link emitDelegationResult}).
   *
   * @returns `true` when the server aborted the in-flight run; `false` when there was
   *   nothing to cancel (the work finished first — its real result is already racing in)
   *   or the mutation failed (logged, never thrown).
   */
  public async CancelDelegation(callId: string): Promise<boolean> {
    if (!this.agentSessionId || !this.inFlightCallIds.has(callId)) {
      return false;
    }
    const aborted = await this.cancelSessionTool(callId);
    if (aborted <= 0) {
      return false; // finished first / nothing in flight server-side — let the real result land
    }
    this.surfaceUserCancellation(callId);
    return true;
  }

  /**
   * Cancels EVERY in-flight delegated tool call for the active session (callId-less form of
   * the `CancelRealtimeSessionTool` mutation). Exposed for host policies that need a
   * sweep-cancel (e.g. an explicit "stop everything" affordance) — NOT wired to barge-in,
   * by the same deliberate policy as {@link CancelDelegation}.
   *
   * @returns The number of in-flight runs the server aborted (0 when nothing was tracked
   *   in flight client-side, nothing was in flight server-side, or the mutation failed).
   */
  public async CancelInFlightDelegations(): Promise<number> {
    if (!this.agentSessionId || this.inFlightCallIds.size === 0) {
      return 0;
    }
    const aborted = await this.cancelSessionTool(null);
    if (aborted <= 0) {
      return 0;
    }
    for (const callId of [...this.inFlightCallIds]) {
      this.surfaceUserCancellation(callId);
    }
    return aborted;
  }

  /** Flips a cancelled call's card to the failed "Cancelled by user" result and suppresses the late real result. */
  private surfaceUserCancellation(callId: string): void {
    this.inFlightCallIds.delete(callId);
    this.cancelledCallIds.add(callId);
    this.cancelPendingNarration();
    this._delegationResult$.next({
      CallID: callId,
      Success: false,
      Output: 'Cancelled by user'
    });
  }

  /**
   * Calls the `CancelRealtimeSessionTool` mutation and unwraps its structured
   * `{ AbortedCount, Success, ErrorMessage }` result. Returns the aborted count —
   * 0 on a structured failure or a thrown transport error (both logged, never thrown).
   */
  private async cancelSessionTool(callId: string | null): Promise<number> {
    try {
      const mutation = `
        mutation CancelRealtimeSessionTool($agentSessionId: String!, $callId: String) {
          CancelRealtimeSessionTool(agentSessionId: $agentSessionId, callId: $callId) {
            AbortedCount
            Success
            ErrorMessage
          }
        }
      `;
      const result = await this.gql().ExecuteGQL(mutation, { agentSessionId: this.agentSessionId, callId });
      const payload = result?.CancelRealtimeSessionTool as
        | { AbortedCount?: number; Success?: boolean; ErrorMessage?: string }
        | undefined;
      if (!payload?.Success) {
        console.warn(`[RealtimeSession] Cancel reported failure: ${payload?.ErrorMessage ?? 'unknown error'}`);
        return 0;
      }
      return typeof payload.AbortedCount === 'number' ? payload.AbortedCount : 0;
    } catch (error) {
      console.error('[RealtimeSession] Failed to cancel in-flight delegation(s):', error);
      return 0;
    }
  }

  // ── Session minting (GraphQL) ──────────────────────────────────────────────

  /**
   * Mints a session through the installed {@link Launcher} — by default the stock
   * `StartRealtimeClientSession` mutation (see {@link DefaultRealtimeSessionLauncher}). `showsAgentVideo` is whether
   * one of the session's channels could show the agent's video; without one the server asks the model for no avatar.
   * `conversationBranchId` is the fork the session starts on; `null` is Main.
   */
  private async mintSession(
    targetAgentId: string,
    conversationId?: string | null,
    lastSessionId?: string | null,
    preferredModelId?: string | null,
    clientTools?: RealtimeToolDefinition[] | null,
    coAgentId?: string | null,
    configOverridesJson?: string | null,
    recordingConsent?: boolean | null,
    recordingStartedAt?: string | null,
    mediaCollectionId?: string | null,
    applicationId?: string | null,
    appContext?: AppContextSnapshot | null,
    channelCandidatesJson?: string | null,
    showsAgentVideo?: boolean,
    conversationBranchId?: string | null,
    hostNarrowingJson?: string | null
  ): Promise<StartRealtimeClientSessionResult> {
    const result = await this._launcher.Launch(
      {
        TargetAgentId: targetAgentId,
        ConversationId: conversationId ?? null,
        LastSessionId: lastSessionId ?? null,
        PreferredModelId: preferredModelId ?? null,
        ClientTools: clientTools ?? [],
        CoAgentId: coAgentId ?? null,
        ConfigOverridesJson: configOverridesJson ?? null,
        RecordingConsent: recordingConsent ?? false,
        RecordingStartedAt: recordingStartedAt ?? null,
        MediaCollectionId: mediaCollectionId ?? null,
        ApplicationId: applicationId ?? null,
        AppContext: appContext ?? null,
        ChannelCandidatesJson: channelCandidatesJson ?? null,
        ConversationBranchId: conversationBranchId ?? null,
        ...(showsAgentVideo === undefined ? {} : { ShowsAgentVideo: showsAgentVideo }),
        ...(hostNarrowingJson ? { HostNarrowingJson: hostNarrowingJson } : {})
      },
      { Provider: this.Provider }
    );
    if (!HasClientCredential(result)) {
      throw new Error('The session launcher returned no ephemeral token (or, for a relay session, no relay URL)');
    }
    return result;
  }

  /** Calls the `ExecuteRealtimeSessionTool` mutation; returns the ResultJson string. */
  private async executeSessionTool(callId: string, toolName: string, argsJson: string): Promise<string> {
    if (!this.agentSessionId) {
      throw new Error('No active agent session for tool execution');
    }
    const mutation = `
      mutation ExecuteRealtimeSessionTool($agentSessionId: String!, $callId: String!, $toolName: String!, $argsJson: String!) {
        ExecuteRealtimeSessionTool(agentSessionId: $agentSessionId, callId: $callId, toolName: $toolName, argsJson: $argsJson)
      }
    `;
    const result = await this.gql().ExecuteGQL(mutation, {
      agentSessionId: this.agentSessionId,
      callId,
      toolName,
      argsJson
    });
    return (result?.ExecuteRealtimeSessionTool as string) ?? '{}';
  }

  /**
   * Persists an interactive channel's state of record (e.g. the whiteboard's serialized scene)
   * onto the session's `MJ: AI Agent Session Channels` row via `SaveSessionChannelState`.
   *
   * @param channelName The channel definition name (e.g. `'Whiteboard'`).
   * @param stateJson The serialized channel state.
   * @param agentSessionId Optional EXPLICIT session id. The debounced channel-save pipeline
   *   captures the id while the session is live and passes it here, so the final teardown
   *   flush still lands on the just-closed session. Falls back to the active session's id;
   *   returns `false` when neither is available.
   * @returns Whether the server persisted the state. Failures are logged, never thrown — channel
   *   persistence is best-effort and must not disturb the live call.
   */
  public async SaveChannelState(channelName: string, stateJson: string, agentSessionId?: string | null): Promise<boolean> {
    const sessionId = agentSessionId ?? this.agentSessionId;
    if (!sessionId) {
      return false;
    }
    try {
      const mutation = `
        mutation SaveSessionChannelState($agentSessionId: String!, $channelName: String!, $stateJson: String!) {
          SaveSessionChannelState(agentSessionId: $agentSessionId, channelName: $channelName, stateJson: $stateJson)
        }
      `;
      const result = await this.gql().ExecuteGQL(mutation, { agentSessionId: sessionId, channelName, stateJson });
      return (result?.SaveSessionChannelState as boolean) ?? false;
    } catch (error) {
      console.error('[RealtimeSession] Failed to save channel state:', error);
      return false;
    }
  }

  // ── Transcript relay (GraphQL) ─────────────────────────────────────────────

  /**
   * Relays a final transcript turn to MJ via `RelayRealtimeTranscript`.
   *
   * When the session is being recorded, per-turn timing rides along: `utteranceEndMs` is the
   * recording-relative offset at finalization, and `utteranceStartMs` is where THIS turn's audio
   * actually began — NOT inherited from the previous turn's end. For a user turn whose onset the
   * client signalled, that is {@link userSpeechStartMs}; otherwise it is the offset captured by
   * {@link markTurnAudioStart} on the turn's first interim. That distinction is the timing fix:
   * when a tool-call / silence gap sits between turns, the post-gap turn's audio starts much
   * later, so inheriting the prior turn's end stamped the cue ~gap-length too early. Both are
   * omitted (left `null`) when the session isn't being recorded. `utteranceStartMs` is also
   * `null` when no start was measured for this turn; it is never replaced with a placeholder 0.
   *
   * A correction (`replacesPrevious`) doesn't open a new turn, so it carries no start and doesn't
   * reset the per-turn start guard. After a normal finalization the guard is cleared so the NEXT
   * turn re-stamps its start from where ITS audio begins — except for a user turn that used its
   * own speech-start slot, which leaves the shared slot alone (it may hold the in-flight
   * assistant turn's start). Every final user transcript, corrections included, clears the
   * speech-start slot.
   *
   * @param replacesPrevious CORRECTION semantics: the server updates the session's most
   *   recent persisted turn of this role IN PLACE instead of appending (e.g. ElevenLabs'
   *   post-barge-in `agent_response_correction`).
   * @param source `'typed'` for a user turn sent with {@link SendText}: it does not read or clear
   *   {@link userSpeechStartMs} or {@link userSpeechStartByItemId}, which belong to the user's speech.
   * @param itemId Provider conversation item id (`RealtimeClientTranscript.ItemId`) when present.
   */
  private async relayTranscript(
    role: 'user' | 'assistant',
    text: string,
    replacesPrevious: boolean = false,
    source: 'speech' | 'typed' = 'speech',
    itemId?: string,
  ): Promise<void> {
    if (!this.agentSessionId) {
      return;
    }
    // Every final user transcript closes the signalled onset — a correction too, since it ends the
    // same utterance — so a later onset (an xAI mid-sentence resume) can't leak into the next turn.
    // When the transcript carries a provider itemId, consume its keyed onset from the map without
    // touching the unkeyed single slot or falling back to currentTurnStartMs.
    const hasItemId = role === 'user' && source === 'speech' && itemId !== undefined && itemId.length > 0;
    let userSpeechStartMs: number | null = null;
    if (hasItemId) {
      userSpeechStartMs = this.takeKeyedUserSpeechStart(itemId);
    } else if (role === 'user' && source === 'speech') {
      userSpeechStartMs = this.userSpeechStartMs;
      this.releaseUserSpeechStart();
    }
    // Per-turn timing against whichever clock the session is on (#3832): the recorder's when one
    // runs, else the session clock. `utteranceStartMs` is where this turn's audio actually began.
    // It is null when no start was measured for this turn (a final-only driver with no speech-start
    // signal), so the server stores NULL rather than a placeholder 0.
    const utteranceEndMs = this.nowTurnOffsetMs();
    const opensTurn = utteranceEndMs !== null && !replacesPrevious;
    let utteranceStartMs: number | null = null;
    if (opensTurn && (hasItemId || userSpeechStartMs !== null)) {
      // A user turn with a signalled onset (or a keyed user turn whose itemId was not in the map,
      // which relays null). Leave the shared slot alone: the user transcript arrives asynchronously,
      // so it may already hold the in-flight assistant reply's start.
      utteranceStartMs = userSpeechStartMs;
      if (!this.turnAudioStartCaptured) {
        // No turn has captured a start, so the slot holds only the recording-start seed (0). This
        // user turn was the first turn; drop the seed so a later unmeasured turn relays null, not 0.
        this.currentTurnStartMs = null;
      }
    } else if (opensTurn) {
      utteranceStartMs = this.currentTurnStartMs;
      // This turn is finalized — arm the NEXT turn to re-stamp its start from its own first
      // interim (handles a tool-call gap before the next turn). Stop inheriting this end as the
      // next start. `null` means "not yet captured" and is relayed as-is if nothing stamps it.
      this.currentTurnStartMs = null;
      this.turnAudioStartCaptured = false;
      if (role === 'assistant' && this.userSpeechStartMs !== null && (utteranceStartMs === null || this.userSpeechStartMs < utteranceStartMs)) {
        // The floor moved on past an onset that began BEFORE this assistant turn: a late user
        // transcript may still claim it, but the next onset replaces it (see userSpeechStartSuperseded).
        // An onset that began DURING this turn is a barge-in; it belongs to the user speech still
        // pending, so it stays the first onset. With no measured assistant start we cannot tell, and
        // treat the onset as earlier.
        this.userSpeechStartSuperseded = true;
      }
    }
    try {
      const mutation = `
        mutation RelayRealtimeTranscript($agentSessionId: String!, $role: String!, $text: String!, $replacesPrevious: Boolean, $utteranceStartMs: Int, $utteranceEndMs: Int) {
          RelayRealtimeTranscript(agentSessionId: $agentSessionId, role: $role, text: $text, replacesPrevious: $replacesPrevious, utteranceStartMs: $utteranceStartMs, utteranceEndMs: $utteranceEndMs)
        }
      `;
      await this.gql().ExecuteGQL(mutation, {
        agentSessionId: this.agentSessionId,
        role,
        text,
        replacesPrevious,
        utteranceStartMs,
        utteranceEndMs
      });
    } catch (error) {
      console.error('[RealtimeSession] Failed to relay transcript:', error);
    }
  }

  /**
   * Relays a co-agent CHANNEL tool-call turn (browser_ / Whiteboard_ etc.) to the session's run for
   * observability via `RelayRealtimeToolTurn` — so the co-agent's AIPromptRun shows what it DID, not
   * just what it said. Run-only by design: deliberately NOT a `ConversationDetail` turn, so the chat
   * thread stays speech-only. Best-effort — a failed relay never disturbs the live call.
   */
  private async relayToolTurn(toolName: string, argsJson: string, resultJson: string): Promise<void> {
    if (!this.agentSessionId) {
      return;
    }
    try {
      const mutation = `
        mutation RelayRealtimeToolTurn($agentSessionId: String!, $toolName: String!, $argsJson: String, $resultJson: String) {
          RelayRealtimeToolTurn(agentSessionId: $agentSessionId, toolName: $toolName, argsJson: $argsJson, resultJson: $resultJson)
        }
      `;
      await this.gql().ExecuteGQL(mutation, {
        agentSessionId: this.agentSessionId,
        toolName,
        argsJson,
        resultJson
      });
    } catch (error) {
      console.error('[RealtimeSession] Failed to relay tool turn:', error);
    }
  }

  // ── Usage telemetry relay (B7) ─────────────────────────────────────────────

  /**
   * Accumulates one usage DELTA from the realtime client (per-response token counts —
   * the `OnUsage` contract shape) and schedules the debounced relay. Negative / non-finite
   * values are clamped to 0; an all-zero delta is dropped without arming the timer. The
   * update's input and output detail blocks add into the pending details by the record's
   * rules (amounts add up, inbound video running totals keep the larger value), so an update
   * that carries only avatar video seconds still counts.
   */
  private onUsageDelta(usage: RealtimeClientUsage): void {
    const input = this.clampUsageDelta(usage.InputTokens);
    const output = this.clampUsageDelta(usage.OutputTokens);
    const details = AddRealtimeUsageRecord(null, { Input: usage.InputTokenDetails, Output: usage.OutputTokenDetails });
    const hasDetails = HasRealtimeUsage(details);
    if (input === 0 && output === 0 && !hasDetails) {
      return;
    }
    this.pendingUsageInput += input;
    this.pendingUsageOutput += output;
    if (hasDetails) {
      this.pendingUsageDetails = AddRealtimeUsageRecord(this.pendingUsageDetails, details);
    }
    this.armUsageFlush();
  }

  /** Schedules the debounced usage relay unless one is already pending. */
  private armUsageFlush(): void {
    if (!this.usageFlushTimer) {
      this.usageFlushTimer = setTimeout(() => {
        this.usageFlushTimer = null;
        void this.flushPendingUsage();
      }, RealtimeSessionRuntime.usageFlushDebounceMs);
    }
  }

  /** Clamps a driver-reported token delta: undefined / negative / non-finite become 0. */
  private clampUsageDelta(value: number | undefined): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  }

  /**
   * Relays the accumulated usage deltas to the server via `RelayRealtimeUsage` (which
   * accumulates them onto the co-agent `AIPromptRun`). Best-effort: a failed relay
   * re-accumulates the captured deltas so the next debounce / teardown flush retries —
   * usage telemetry must never disturb the live call.
   *
   * @param agentSessionId Optional EXPLICIT session id (the teardown flush runs while the
   *   live id is still set, but accepts it as a parameter for symmetry with channel saves).
   */
  private async flushPendingUsage(agentSessionId?: string | null): Promise<void> {
    const sessionId = agentSessionId ?? this.agentSessionId;
    const input = this.pendingUsageInput;
    const output = this.pendingUsageOutput;
    const details = this.pendingUsageDetails;
    if (!sessionId || (input === 0 && output === 0 && !details)) {
      return;
    }
    this.pendingUsageInput = 0;
    this.pendingUsageOutput = 0;
    this.pendingUsageDetails = null;
    try {
      // The details argument is sent only when there are details, so a token-only relay is unchanged.
      const variables = { agentSessionId: sessionId, inputTokens: input, outputTokens: output, ...(details ? { usageDetailsJson: JSON.stringify(details) } : {}) };
      await this.gql().ExecuteGQL(RELAY_REALTIME_USAGE_MUTATION, variables);
    } catch (error) {
      console.error('[RealtimeSession] Failed to relay usage telemetry:', error);
      // Re-accumulate so a later debounce / the teardown flush retries the same deltas.
      this.pendingUsageInput += input;
      this.pendingUsageOutput += output;
      if (details) {
        this.pendingUsageDetails = AddRealtimeUsageRecord(this.pendingUsageDetails, details);
      }
    }
  }

  /** Cancels the pending debounced usage flush and zeroes the accumulators (teardown tail). */
  private resetUsageRelay(): void {
    if (this.usageFlushTimer) {
      clearTimeout(this.usageFlushTimer);
      this.usageFlushTimer = null;
    }
    this.pendingUsageInput = 0;
    this.pendingUsageOutput = 0;
    this.pendingUsageDetails = null;
  }

  // ── Delegated-run progress streaming ───────────────────────────────────────

  /**
   * Subscribes to the server's push-status topic (scoped by the GraphQL transport
   * sessionId) to receive delegated-run progress for the active voice session.
   * Each matching event is surfaced on {@link DelegationProgress$} and narrated.
   */
  private subscribeDelegationProgress(): void {
    if (this.delegationProgressSub) {
      return; // already subscribed for this session
    }
    const transportSessionId = this.gql().sessionId;
    this.lastDelegationNarrationAt = 0;
    this.delegationProgressSub = this.gql()
      .PushStatusUpdates(transportSessionId)
      .subscribe({
        next: (raw: string) => this.onDelegationStatusMessage(raw),
        error: (err: unknown) => console.error('[RealtimeSession] Delegation progress stream error:', err)
      });
  }

  /**
   * Parses one push-status message and routes it: a Remote Browser screencast frame goes to the active
   * Remote Browser channel's canvas; a delegation-progress event is dispatched + narrated. Other shapes
   * (normal agent-run streams) are ignored. Screencast frames are checked FIRST and short-circuit, so the
   * delegation path is untouched.
   */
  private onDelegationStatusMessage(raw: string): void {
    let parsed: Partial<RemoteBrowserScreencastPayload & RemoteBrowserAudioChunkPayload & RealtimeDelegationProgressPayload>;
    try {
      parsed = JSON.parse(raw) as Partial<RemoteBrowserScreencastPayload & RemoteBrowserAudioChunkPayload & RealtimeDelegationProgressPayload>;
    } catch {
      return;
    }
    const frame = this.parseScreencastFrame(parsed);
    if (frame) {
      this.routeScreencastFrame(frame);
      return;
    }
    const audio = this.parseAudioChunk(parsed);
    if (audio) {
      this.routeAudioChunk(audio);
      return;
    }
    const progress = this.parseProgress(parsed);
    if (progress) {
      this.dispatchProgress(progress);
    }
  }

  /**
   * Matches a parsed push-status payload and returns it only when it's a Remote Browser screencast frame for the
   * active session — otherwise `null` (ignored, so delegation progress falls through). Matched by
   * `resolver` + `type`, then scoped to THIS session by `agentSessionID`.
   */
  private parseScreencastFrame(payload: { resolver?: string } & Partial<RemoteBrowserScreencastPayload>): RemoteBrowserScreencastPayload | null {
    const matches =
      payload?.resolver === 'RemoteBrowserActionResolver' &&
      payload?.type === 'RemoteBrowserScreencastFrame' &&
      payload?.agentSessionID === this.agentSessionId &&
      typeof payload?.dataBase64 === 'string';
    return matches ? (payload as RemoteBrowserScreencastPayload) : null;
  }

  /**
   * Forwards a screencast frame to the active Remote Browser channel plugin so it paints the frame on its
   * surface canvas. The plugin is found among the session's active channels by its `ChannelName`; located
   * via a structural guard so the service stays decoupled from the concrete channel class.
   */
  private routeScreencastFrame(frame: RemoteBrowserScreencastPayload): void {
    for (const channel of this._activeChannels$.value) {
      if (channel.ChannelName === 'Remote Browser' && this.hasOnScreencastFrame(channel)) {
        // The URL rides along so the channel can notice a page change nobody on this side caused —
        // under streaming the snapshot poll is stopped, and frames were pure pixels (#3496).
        channel.OnScreencastFrame(frame.dataBase64, frame.currentUrl ?? null);
        return;
      }
    }
  }

  /** Structural guard: true when the channel exposes an `OnScreencastFrame(dataBase64)` method. */
  private hasOnScreencastFrame(
    channel: BaseRealtimeChannelClient,
  ): channel is BaseRealtimeChannelClient & { OnScreencastFrame(dataBase64: string, currentUrl?: string | null): void } {
    return typeof (channel as { OnScreencastFrame?: unknown }).OnScreencastFrame === 'function';
  }

  /**
   * Matches a parsed push-status payload and returns it only when it's a Remote Browser audio chunk for the active
   * session — otherwise `null` (ignored). Matched by `resolver` + `type`, then scoped to THIS session by
   * `agentSessionID`.
   */
  private parseAudioChunk(payload: { resolver?: string } & Partial<RemoteBrowserAudioChunkPayload>): RemoteBrowserAudioChunkPayload | null {
    const matches =
      payload?.resolver === 'RemoteBrowserActionResolver' &&
      payload?.type === 'RemoteBrowserAudioChunk' &&
      payload?.agentSessionID === this.agentSessionId &&
      typeof payload?.dataBase64 === 'string';
    return matches ? (payload as RemoteBrowserAudioChunkPayload) : null;
  }

  /**
   * Forwards an audio chunk to the active Remote Browser channel plugin so it plays the chunk through its
   * client-side audio player. The plugin is found among the session's active channels by its `ChannelName`;
   * located via a structural guard so the service stays decoupled from the concrete channel class.
   */
  private routeAudioChunk(chunk: RemoteBrowserAudioChunkPayload): void {
    for (const channel of this._activeChannels$.value) {
      if (channel.ChannelName === 'Remote Browser' && this.hasOnAudioChunk(channel)) {
        channel.OnAudioChunk({
          dataBase64: chunk.dataBase64,
          codec: chunk.codec,
          sampleRate: chunk.sampleRate,
          channels: chunk.channels,
          seq: chunk.seq,
        });
        return;
      }
    }
  }

  /** Structural guard: true when the channel exposes an `OnAudioChunk(chunk)` method. */
  private hasOnAudioChunk(
    channel: BaseRealtimeChannelClient,
  ): channel is BaseRealtimeChannelClient & { OnAudioChunk(chunk: { dataBase64: string; codec: string; sampleRate: number; channels: number; seq: number }): void } {
    return typeof (channel as { OnAudioChunk?: unknown }).OnAudioChunk === 'function';
  }

  /**
   * Matches a parsed push-status payload and returns it only when it's a delegation
   * progress event for the active voice session — otherwise `null` (ignored).
   */
  private parseProgress(payload: Partial<RealtimeDelegationProgressPayload>): RealtimeDelegationProgress | null {
    const matches =
      payload?.resolver === 'RealtimeClientSessionResolver' &&
      payload?.type === 'RealtimeDelegationProgress' &&
      payload?.agentSessionID === this.agentSessionId;
    if (!matches) {
      return null;
    }
    return {
      CallID: payload.callID as string,
      Step: payload.step as RealtimeDelegationProgress['Step'],
      Message: payload.message as string,
      Percentage: payload.percentage
    };
  }

  /** Emits the progress to the UI observable and feeds it to the realtime model. */
  private dispatchProgress(progress: RealtimeDelegationProgress): void {
    // Drop stale progress: PubSub delivery can lag the mutation result, so events for a
    // call that already completed (or was never seen) must not update cards or narrate.
    if (!this.inFlightCallIds.has(progress.CallID)) {
      return;
    }
    this._delegationProgress$.next(progress);
    this.narrateProgress(progress);
  }

  /**
   * Injects the progress into the model's context as a background note every time,
   * then (throttled) asks the model to briefly voice a reassuring update so the
   * background work doesn't sit in silence — without chattering or interrupting.
   */
  private narrateProgress(progress: RealtimeDelegationProgress): void {
    const client = this.client;
    if (!client) {
      return;
    }
    client.SendContextNote(`[delegated-agent progress] ${progress.Message}`, { Ephemeral: true });
    // Floods of small updates AGGREGATE: each distinct message joins the digest buffer,
    // and ONE spoken update fires per window (first at ~5s into the burst, then every
    // ~8s). The buffer is discarded if the final result lands first.
    this.bufferNarrationMessage(progress.Message);
    if (this.pendingNarrationMessages.length > 0 && !this.narrationTimer) {
      this.narrationTimer = setTimeout(() => this.fireDeferredNarration(), this.nextNarrationDelayMs());
    }
  }

  /** Adds a progress message to the digest buffer (deduped, capped, oldest-first). */
  private bufferNarrationMessage(message: string): void {
    if (message === this.lastNarratedTail || this.pendingNarrationMessages.includes(message)) {
      return;
    }
    this.pendingNarrationMessages.push(message);
    if (this.pendingNarrationMessages.length > RealtimeSessionRuntime.maxDigestMessages) {
      this.pendingNarrationMessages.shift();
    }
  }

  /**
   * ms until the next spoken update is allowed. Two constraints, BOTH enforced:
   * - first update of a burst: ~5s when the model already spoke pre-tool audio, or ~400ms when a
   *   slow server tool fired silently with zero preceding assistant speech (prevents 5s dead air);
   * - ~8s since the last spoken update, SESSION-global — so sequential tool calls
   *   that reset the burst can never narrate faster than the interval.
   */
  private nextNarrationDelayMs(): number {
    const now = Date.now();
    const firstDelay = this.delegationBurstHadPreSpeech
      ? RealtimeSessionRuntime.firstNarrationDelayMs
      : RealtimeSessionRuntime.silentToolFirstNarrationDelayMs;
    const firstAnchor = this.narrationCount === 0
      ? this.delegationBurstStartedAt + firstDelay
      : 0;
    const spacingFloor = this.lastDelegationNarrationAt > 0
      ? this.lastDelegationNarrationAt + RealtimeSessionRuntime.narrationIntervalMs
      : 0;
    return Math.max(250, Math.max(firstAnchor, spacingFloor) - now);
  }

  /**
   * Speaks the aggregated progress digest — unless the work already finished (buffer
   * cancelled) or the model is busy / audio is still playing, in which case it retries
   * shortly with the buffer intact (work is still running, so the update stays relevant).
   */
  private fireDeferredNarration(): void {
    this.narrationTimer = null;
    const client = this.client;
    if (this.pendingNarrationMessages.length === 0 || !client || this.inFlightCallIds.size === 0) {
      this.pendingNarrationMessages = [];
      return;
    }
    if (client.IsBusy || client.IsAudioPlaying) {
      this.narrationTimer = setTimeout(() => this.fireDeferredNarration(), RealtimeSessionRuntime.narrationBusyRetryMs);
      return;
    }
    const digest = this.pendingNarrationMessages.join(' → ');
    this.lastNarratedTail = this.pendingNarrationMessages[this.pendingNarrationMessages.length - 1];
    this.pendingNarrationMessages = [];
    this.narrationCount++;
    this.lastDelegationNarrationAt = Date.now();
    client.RequestSpokenUpdate(this.buildNarrationInstructions(digest));
  }

  /** Cancels any deferred narration — the result is about to be spoken, so it's moot. */
  private cancelPendingNarration(): void {
    if (this.narrationTimer) {
      clearTimeout(this.narrationTimer);
      this.narrationTimer = null;
    }
    this.pendingNarrationMessages = [];
  }

  /**
   * Builds the one-off instructions for a short spoken update that conveys THIS specific
   * progress message naturally — strictly first person, since the co-agent owns the work.
   * The wording is DB-driven: the server-resolved `Realtime Co-Agent - Progress Narration`
   * template (substituting `{{ progressMessage }}`) when present, otherwise the built-in
   * fallback so deployments that haven't synced the prompt behave exactly as before.
   * The client tags the resulting turn as narration, keeping it EPHEMERAL — surfaced on
   * {@link DelegationNarration$} instead of becoming a caption / persisted ConversationDetail.
   */
  private buildNarrationInstructions(digest: string): string {
    return BuildNarrationInstructions(this.narrationTemplate, digest, {
      PriorNarrations: this.spokenNarrations.slice(-RealtimeSessionRuntime.maxPriorNarrations),
      UpdateNumber: this.narrationCount
    });
  }

  /** Tears down the delegation progress subscription and resets the narration throttle. */
  private teardownDelegationProgress(): void {
    if (this.delegationProgressSub) {
      this.delegationProgressSub.unsubscribe();
      this.delegationProgressSub = null;
    }
    this.cancelPendingNarration();
    this.inFlightCallIds.clear();
    this.cancelledCallIds.clear();
    this.lastDelegationNarrationAt = 0;
    this.delegationBurstStartedAt = 0;
    this.narrationCount = 0;
    this.spokenNarrations = [];
    this.lastNarratedTail = '';
  }

  // ── Teardown ───────────────────────────────────────────────────────────────

  /**
   * Tears down all client resources and closes the server session when one was minted.
   *
   * The server row is closed whichever way the call ended: a start that failed after the mint used to
   * leave its row `Active` until the janitor's staleness sweep, 15 minutes later, so every host that
   * counts live sessions saw a phantom call (MJ#6013). The janitor remains the fallback for a client
   * that dies before it can say anything; it is never the plan.
   *
   * @param end why the call ended — `'explicit'` when the host or user ended it, `'error'` when the
   *   runtime ended it because the start or the call failed, `'deadline'` when the session deadline ended it.
   *   Reported on `SessionEnded$` and stamped on the server row as its `CloseReason` through
   *   {@link CLOSE_REASON_BY_END} (`Explicit` / `Error` / `TimeLimit`).
   */
  private async teardown(end: SessionEndReason): Promise<void> {
    // Invalidate any start still in flight BEFORE anything else, so it abandons itself at its next
    // await rather than opening a microphone behind a session that is being ended.
    this.startGeneration++;

    // Coalesce concurrent teardowns onto one run. Callers still get a promise that resolves when
    // teardown is actually complete.
    if (this.teardownInFlight) {
      await this.teardownInFlight;
      return;
    }
    this.teardownInFlight = this.runTeardown(end).finally(() => {
      if (this._savingRecording$.value) {
        this._savingRecording$.next(false);
      }
      this.teardownInFlight = null;
    });
    await this.teardownInFlight;
  }

  /** The body of {@link teardown}; never called concurrently with itself. */
  private async runTeardown(end: SessionEndReason): Promise<void> {
    // Arm BEFORE any await so a tab closed in the first milliseconds of teardown is still guarded.
    if (this.recorder) {
      this._savingRecording$.next(true);
    }
    // Whatever a step below does, the slot is released: a teardown that threw halfway used to leave
    // `IsActive` set for good, so every later start was refused (MJ#4629).
    try {
      await this.releaseCallResources(end);
    } finally {
      this.releaseSessionSlot(end);
    }
  }

  /** The teardown's work: stop the call, hand back what it held, and close the server session. */
  private async releaseCallResources(end: SessionEndReason): Promise<void> {
    // First: stop asserting liveness. A pulse racing the close would re-stamp LastActiveAt on a
    // session we are deliberately ending, leaving an Idle row the janitor then has to age out.
    this.clearPendingEndCall();
    this.stopLivenessPulse();
    this.teardownDelegationProgress();
    this.stopSessionEvents();
    this.clientDeadline.Clear();
    this.pendingDeadlineReached = null;

    // Channels first: flush any unsaved channel state WHILE the live session id is still
    // set (the captured per-save id covers the race anyway), then dispose the plugins.
    this.flushAllChannelSaves();
    this.disposeChannels();

    // End the recording and START its keepalive terminal request now: stop the recorder (which flushes
    // the encoder) before anything else that awaits. A tab closed right after End gets only the pagehide
    // terminal, which carries packets already encoded; releasing the mic and disconnecting the driver can
    // take long enough for the page to die first, and the audio still inside the encoder would be lost.
    // It also goes out before the usage flush and the close, so it is on the wire if the page dies during
    // either. Best-effort — finishRecording never throws. Null when nothing was recorded.
    const recordingTerminal = await this.finishRecording();
    this.recordingStartedAtIso = null;

    // The camera and screen share go first: the camera runs on the controller closed next.
    this.closeCaptures();
    this.teardownExternalAudioTap();
    this.disposeListenOnlyCoordinator();
    // Defensive: stop the mic even when Connect never ran (the client also stops the
    // tracks it was handed — track.stop() is idempotent). Never stop external tap tracks!
    this.closeLocalMedia();
    if (!this.usingExternalAudioTap) {
      this.localStream?.getTracks().forEach(t => t.stop());
    }
    this.localStream = null;
    this.setMicrophoneMuted(false);

    // Hand the platform back whatever opening the microphone changed. Stopping the tracks is not
    // the same thing: iOS, for instance, is put into a record-and-play audio category for the call,
    // and leaving it there changes the route and volume behaviour of every sound the app makes
    // afterwards. A microphone still opening is released once the opening returns: by this teardown
    // when the start has not taken it yet, otherwise by its start ({@link microphoneLease}).
    const preopened = this.preopenedMicrophone;
    if (preopened) {
      const released = this.releasePreopenedMicrophone(preopened);
      if (!preopened.Lease.Opening) {
        await released;
      }
    }
    const lease = this.microphoneLease;
    if (lease) {
      this.microphoneLease = null;
      if (!lease.Opening) {
        await this.releaseMicrophoneLease(lease);
      }
    }

    if (this.client) {
      // A stranded Active session is worse than a noisy socket: a driver that throws on Disconnect
      // (socket already gone) must not stop the server session from being closed below.
      try {
        await this.client.Disconnect();
      } catch (error) {
        console.error(`[RealtimeSession] Driver failed to disconnect (session ${this.agentSessionId}); continuing teardown:`, error);
      } finally {
        this.unwatchVideoSources();
        this.clearAgentVideo();
        this.client = null;
      }
    }

    // Final usage flush WHILE the live session id is still set (the relay mutation also
    // accepts a Closed session, so ordering vs. CloseAgentSession is belt-and-braces).
    if (this.usageFlushTimer) {
      clearTimeout(this.usageFlushTimer);
      this.usageFlushTimer = null;
    }
    await this.flushPendingUsage(this.agentSessionId);
    this.resetUsageRelay();

    if (this.agentSessionId) {
      await this.closeServerSession(this.agentSessionId, CLOSE_REASON_BY_END[end]);
    }

    // Wait for the terminal's ack only AFTER the close: nothing after an aborted await ever runs, so
    // the small, critical close must never queue behind the recording (#5195). Bounded by
    // RECORDING_TERMINAL_ACK_TIMEOUT_MS; SavingRecording$ stays up until it settles.
    if (recordingTerminal) {
      await this.awaitRecordingTerminal(recordingTerminal);
    }
  }

  /** Clears the slot and tells the host the call ended; runs even when {@link releaseCallResources} threw. */
  private releaseSessionSlot(end: SessionEndReason): void {
    // Capture the session id BEFORE we null it so the lifecycle emit carries it.
    // Skip emitting when there was no live session (defensive — teardown is safe
    // to call without an active session).
    const closedSessionId = this.agentSessionId;
    this.agentSessionId = null;
    this.callWentLive = false;
    this.sessionConversationId = null;
    this.sessionClockStartMs = null;
    this.narrationTemplate = null;
    this.desktopControlNoteTemplate = null;
    this.desktopControlNoteFoldedAtMint = false;
    this.unregisterBuiltinSessionTools();
    this.clientResponseActive = false;
    this.inFlightClientTools.clear();
    this._inFlightClientTools$.next([]);
    this.clientToolHandlers.clear();
    this._modelName$.next(null);
    if (this._avatarNotice$.value !== null) {
      this._avatarNotice$.next(null);
    }
    this.SetMinimized(false);
    this._active$.next(false);
    if (this._connectionState$.value !== 'error') {
      this.setConnectionState('closed');
    }

    // Surface generic session-ended for the conversations runtime bridge, with why it ended.
    if (closedSessionId) {
      this._sessionEnded$.next({ sessionId: closedSessionId, reason: end });
    }
  }

  /** Marks one microphone lease released and calls {@link releaseMicrophone} once no hardware microphone leases remain. */
  private async releaseMicrophoneLease(lease: MicrophoneLease): Promise<void> {
    if (lease.UsesExternalTap || lease.Released) {
      return;
    }
    lease.Released = true;
    this.activeMicLeases.delete(lease);
    if (this.activeMicLeases.size === 0) {
      await this.releaseMicrophone();
    }
  }

  /**
   * Calls the host's {@link IRealtimeMediaHost.ReleaseMicrophone}. Best-effort by contract: a failure
   * is logged and never thrown, because it must never block ending a call.
   */
  private async releaseMicrophone(): Promise<void> {
    try {
      await this.mediaHost.ReleaseMicrophone?.();
    } catch (error) {
      console.error('[RealtimeSession] Media host failed to release the microphone:', error);
    }
  }

  /**
   * Calls the `CloseAgentSession` mutation (provisioned in P4b) with why the client ended the call, which
   * the server stamps as the row's `CloseReason`. Requires a server that accepts the `closeReason`
   * argument (MJ#6013); the runtime and the server ship together.
   */
  private async closeServerSession(agentSessionId: string, closeReason: ClientCloseReason): Promise<void> {
    try {
      const mutation = `
        mutation CloseAgentSession($agentSessionId: String!, $closeReason: String) {
          CloseAgentSession(agentSessionId: $agentSessionId, closeReason: $closeReason)
        }
      `;
      const result = await this.gql().ExecuteGQL(mutation, { agentSessionId, closeReason });
      // Only a close the server reports done stops the page-close beacon; `false` means the session did not close.
      if (result?.CloseAgentSession === true) {
        this.completedServerCloseSessionId = agentSessionId;
      } else {
        console.warn(`[RealtimeSession] The server did not close session ${agentSessionId} (closeReason ${closeReason}).`);
      }
    } catch (error) {
      console.error(`[RealtimeSession] Failed to close server session ${agentSessionId} (closeReason ${closeReason}):`, error);
    }
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  /** Pushes a caption onto the live list (immutable update for change detection). */
  private appendCaption(caption: RealtimeCaption): void {
    this._captions$.next([...this._captions$.value, caption]);
  }

  /** Resets reactive + internal state at the start of a session. */
  private resetState(): void {
    this.clearPendingEndCall();
    this.desktopControlNoteFoldedAtMint = false;
    this.userTurnPendingAssistantSpeech = false;
    this.delegationBurstHadPreSpeech = true;
    this._captions$.next([]);
    this.pendingUserCaption = '';
    this.hasActiveInterimUserCaption = false;
    this.SetMinimized(false);
    this.stopShardFlushing();
    // Defensive: teardown already ended any previous recording; a stray pipeline must not keep sending.
    this.recordingShards?.Queue.Close();
    this.recordingShards = null;
    this.recorder = null;
    this.recordingStartedAtIso = null;
    this.currentTurnStartMs = null;
    this.turnAudioStartCaptured = false;
    this.userSpeechStartMs = null;
    this.userSpeechStartSuperseded = false;
    this.userSpeechStartByItemId.clear();
    this.usedChannelNames.clear();
    this.setMicrophoneMuted(false);
    this.activeOutputMode = 'audio-and-text';
    this.activeToolPolicy = 'full';
    this.activeListenOnlyOptions = null;
    this.activeHostNarrowing = null;
    this.usingExternalAudioTap = false;
    this.externalAudioTap = null;
    this.externalAudioTapBinding = null;
    this.activeSpeaker = null;
  }

  /** Merges `options.HostNarrowing` with top-level `options.OutputMode` into one normalized host narrowing payload. */
  private resolveStartHostNarrowing(options?: RealtimeSessionStartOptions | null): RealtimeHostNarrowing | null {
    if (!options?.HostNarrowing && !options?.OutputMode) {
      return null;
    }
    const merged: RealtimeHostNarrowing = {
      ...(options.HostNarrowing ?? {}),
      ...(options.OutputMode
        ? { OutputMode: MinRealtimeOutputMode(options.HostNarrowing?.OutputMode, options.OutputMode) }
        : {}),
    };
    return NormalizeRealtimeHostNarrowing(merged) ?? null;
  }

  /** Subscribes PCM frame delivery (when no MediaStream is available) and speaker-activity telemetry on an external audio tap. */
  private subscribeExternalAudioTap(
    tap: INotetakerAudioTap,
    client: BaseRealtimeClient,
    forwardPcmFrames: boolean,
  ): ExternalAudioTapBinding {
    this.teardownExternalAudioTap();
    const binding: ExternalAudioTapBinding = {
      Tap: tap,
      Unsubscribers: [],
      Disposed: false,
    };
    this.externalAudioTapBinding = binding;
    this.externalAudioTap = tap;
    this.activeSpeaker = tap.GetActiveSpeaker();
    if (forwardPcmFrames) {
      const unsubPcm = tap.SubscribePcmFrames((frame) => {
        if (this.client !== client) return;
        client.SendExternalAudioPcm?.(frame.Pcm16, frame.SampleRate);
      });
      binding.Unsubscribers.push(unsubPcm);
    }
    const unsubSpeaker = tap.SubscribeSpeakerActivity((event) => {
      if (this.client !== client) return;
      this.handleExternalSpeakerActivity(event);
    });
    binding.Unsubscribers.push(unsubSpeaker);
    return binding;
  }

  /** Handles external speaker-activity transitions with debounced `[speaker-turn]` context notes. */
  private handleExternalSpeakerActivity(event: NotetakerSpeakerActivityEvent): void {
    if (!event.Active) {
      return;
    }
    const previousRole: NotetakerSpeakerRole | null = this.activeSpeaker?.Role ?? null;
    this.activeSpeaker = {
      Role: event.SpeakerRole,
      ...(event.SpeakerLabel ? { Label: event.SpeakerLabel } : {}),
    };
    this.listenOnlyCoordinator?.OnSpeakerSwitch(event.SpeakerRole);
    if (previousRole === event.SpeakerRole && !event.SpeakerLabel) {
      return;
    }
    if (this.speakerTurnNoteTimer) {
      clearTimeout(this.speakerTurnNoteTimer);
    }
    const label = event.SpeakerLabel?.trim() || (event.SpeakerRole === 'user' ? 'You' : event.SpeakerRole === 'remote' ? 'Remote Participant' : 'Unknown');
    this.speakerTurnNoteTimer = setTimeout(() => {
      this.speakerTurnNoteTimer = null;
      if (!this.client) {
        return;
      }
      this.client.SendContextNote(
        `[speaker-turn] Active speaker: ${label} (role=${event.SpeakerRole}).`,
        { StateKey: 'active_speaker' },
      );
    }, SPEAKER_TURN_NOTE_DEBOUNCE_MS);
  }

  /** Unsubscribes all listeners from the active external audio tap without stopping tap-owned tracks. */
  private teardownExternalAudioTap(): void {
    if (this.externalAudioTapBinding) {
      this.teardownExternalAudioTapBinding(this.externalAudioTapBinding);
      return;
    }
    if (this.speakerTurnNoteTimer) {
      clearTimeout(this.speakerTurnNoteTimer);
      this.speakerTurnNoteTimer = null;
    }
    this.externalAudioTap = null;
    this.activeSpeaker = null;
  }

  /** Unsubscribes a single start's tap binding once and clears shared runtime fields only if still owned by it. */
  private teardownExternalAudioTapBinding(binding: ExternalAudioTapBinding): void {
    if (!binding.Disposed) {
      binding.Disposed = true;
      for (const unsubscribe of binding.Unsubscribers) {
        try {
          unsubscribe();
        } catch (error) {
          console.error('[RealtimeSession] External audio tap unsubscribe threw:', error);
        }
      }
      binding.Unsubscribers = [];
    }
    if (this.externalAudioTapBinding === binding) {
      if (this.speakerTurnNoteTimer) {
        clearTimeout(this.speakerTurnNoteTimer);
        this.speakerTurnNoteTimer = null;
      }
      this.externalAudioTapBinding = null;
      this.externalAudioTap = null;
      this.activeSpeaker = null;
    }
  }

  /** Starts the listen-only turn coordinator when the active session runs in `'listen-only'` mode. */
  private initListenOnlyCoordinator(): void {
    this.disposeListenOnlyCoordinator();
    if (this.activeOutputMode !== 'listen-only') {
      return;
    }
    this.listenOnlyCoordinator = ListenOnlyTurnCoordinator.FromListenOnlyOptions(
      this.activeListenOnlyOptions,
      (reason) => this.triggerSilentCoordinatorTurn(reason),
      () => this.client?.IsBusy ?? false,
    );
  }

  /** Fires a silent listen-only turn on the active realtime client. */
  private triggerSilentCoordinatorTurn(reason: ListenOnlyTurnTriggerReason): void {
    if (!this.client || this.activeOutputMode !== 'listen-only') {
      return;
    }
    const instruction =
      `[listen-only:${reason}] Review the recent call transcript silently. Invoke read-only lookup tools or surface helpful cards if relevant; do not produce spoken audio.`;
    if (typeof this.client.RequestSpokenTurn === 'function') {
      this.client.RequestSpokenTurn(instruction);
    } else {
      this.client.RequestSpokenUpdate(instruction);
    }
  }

  /** Disposes any active listen-only turn coordinator. */
  private disposeListenOnlyCoordinator(): void {
    this.listenOnlyCoordinator?.Dispose();
    this.listenOnlyCoordinator = null;
  }

  /** The GraphQL provider used for relay mutations. */
  private gql(): GraphQLDataProvider {
    return this.Provider as GraphQLDataProvider;
  }
}
