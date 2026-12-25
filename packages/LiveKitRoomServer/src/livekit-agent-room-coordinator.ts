/**
 * @fileoverview {@link LiveKitAgentRoomCoordinator} — the server-side **session-start harness** for the
 * MJ-native LiveKit room (§1 of the realtime-bridge buildout plan). Given an agent + a room, it:
 *   1. opens the realtime model session via an injectable {@link RealtimeSessionFactory} seam,
 *   2. mints the agent bot's scoped LiveKit token ({@link LiveKitTokenService}), whose attributes depend on the session, and
 *   3. bridges that session into the room through {@link AIBridgeEngine.StartBridgeSession} (which wires
 *      the transport seam + turn-taking automatically).
 * A start that fails after step 1 closes the model session before the error propagates, recording the failure on the
 * agent's co-agent run first ({@link FailedStartRecorder}).
 *
 * The realtime-session factory is a seam (mirroring `LiveKitBridge.SetSdkFactory`): production binds it to
 * the real model-resolution path (`@memberjunction/ai-agents`), and tests/de-risk inject a stub session.
 * This keeps the coordinator free of heavy agent-runtime coupling while still owning the orchestration.
 *
 * @module @memberjunction/livekit-room-server
 */

import os from 'node:os';
import { BaseSingleton, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { LogError, LogStatus, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
  AgentAvatarAttributes,
  AgentParticipantIdentity,
  AgentWatchesAttributes,
  InboundVideoStreamsOf,
  ResolveIsModelFullDuplex,
  type ChatMessage,
  type IRealtimeSession,
  type RealtimeAvatarStatus,
  type RealtimeAvatarUnavailableReason,
  type RealtimeToolDefinition,
} from '@memberjunction/ai';
import { DefaultNativeLoader, type NativeAvatarVideoSupport } from '@memberjunction/ai-bridge-livekit';
import { AIEngine } from '@memberjunction/aiengine';
import {
  AlwaysAddressedMatcher,
  RegexAddressedMatcher,
  TURN_TAKING_TOOL_DEFINITIONS,
  type BridgeDisconnectReason,
  type BridgeTurnMode,
  type TurnAddressingMode,
} from '@memberjunction/ai-bridge-base';
import {
  AIBridgeEngine,
  BuildInitialRoomAwarenessFraming,
  type RoomRosterAgent,
  type ActiveBridgeSession,
  type BridgeTranscriptSink,
  type BridgeTurnTakingToolHandler,
  type RoomTurnSnapshot,
  type StartBridgeSessionParams,
} from '@memberjunction/ai-bridge-server';
import { LiveKitTokenService, type MintedToken } from './livekit-token-service';
import {
  BuildCompactTurnSnapshot,
  LiveKitParticipantService,
} from './livekit-participant-service';
import { LiveKitRoomRegistryService } from './livekit-room-registry';
import { ResolveLiveKitNativeModuleSpecifier } from './livekit-native-module';

/**
 * Static capability map for known realtime drivers when resolving full-duplex capability before session connect.
 * Avoids class-name substring heuristics.
 */
const DRIVER_STATIC_CAPABILITIES: Record<string, { FullDuplex?: boolean }> = {
  OpenAILiveRealtime: { FullDuplex: true },
};

function GetDriverStaticCapabilities(driverClass?: string | null): { FullDuplex?: boolean } | null {
  if (!driverClass) {
    return null;
  }
  const key = driverClass.trim().toLowerCase();
  for (const [cls, caps] of Object.entries(DRIVER_STATIC_CAPABILITIES)) {
    if (cls.toLowerCase() === key) {
      return caps;
    }
  }
  return null;
}

/** The subset of {@link AIBridgeEngine} the coordinator drives — an injectable seam for unit testing. */
export type BridgeOps = Pick<AIBridgeEngine, 'Config' | 'ProviderByDriverClass' | 'StartBridgeSession' | 'StopBridgeSession' | 'ReconfigureSessionToMeeting'>;

/** The `DriverClass` the LiveKit bridge registers under (must match the `MJ: AI Bridge Providers` row). */
export const LIVEKIT_BRIDGE_DRIVER_CLASS = 'LiveKitBridge';

/**
 * Whether an agent's avatar can be shown in the room: the native module's answer, or, on a phone call, no without asking
 * (`phone`: the caller sees no video).
 */
type RoomAvatarVideo = NativeAvatarVideoSupport | { Supported: false; Reason: 'phone'; Detail?: string };

/** The answer for a phone call: the module is not asked. */
const PHONE_CALL_AVATAR_VIDEO: RoomAvatarVideo = { Supported: false, Reason: 'phone' };

/**
 * Lightweight summary of an artifact already attached to a conversation, structurally compatible
 * with `ConversationArtifactSummary` in `@memberjunction/ai-agents`.
 */
export interface RoomConversationArtifactSummary {
  ArtifactID: string;
  Name: string;
  Type?: string;
  LatestVersionID?: string;
  LatestVersionNumber?: number;
}

/** Context passed to the realtime-session factory when starting an agent room session. */
export interface RealtimeSessionStartContext {
  /** The agent to voice in the room, when known. */
  AgentID?: string;
  /** The agent's display name (used for the bot name + turn-taking matcher). */
  AgentName?: string;
  /** The TARGET agent the co-agent voices via `invoke-target-agent` (the one being "called"). */
  TargetAgentID?: string;
  /** Optional per-session Realtime MODEL override (Name or ID). */
  RealtimeModelID?: string;
  /** Optional per-session VOICE override (provider-native voice id). */
  RealtimeVoice?: string;
  /** The room being joined. */
  RoomName: string;
  /** Explicitly marks the target LiveKit room as using E2EE; server refuses agent joins in E2EE rooms. */
  E2EEEnabled?: boolean;
  /** The user the session runs as. */
  ContextUser?: UserInfo;
  /** The metadata provider for the session. */
  MetadataProvider?: IMetadataProvider;
  /** The MJ agent-session id — threaded into the co-agent observability run for session grouping. */
  AgentSessionID?: string;
  /**
   * Multi-agent meeting mode — set when the agent joins a room that already has agents. Flows to the
   * realtime session so its model's auto-response is disabled (speaks only when addressed).
   */
  MeetingMode?: boolean;
  /** The names the agent answers to (display name + aliases) — phrasing for the meeting prompt. */
  SelfNames?: string[];
  /** Tools the host declares and executes itself (call control, handoff). Added to the model's tool set. */
  HostTools?: RealtimeToolDefinition[];
  /**
   * Optional callback allowing the coordinator to resolve host tools dynamically based on
   * the model and driver class context actually resolved for the session, before session opening.
   */
  ResolveHostTools?: (resolved: { ModelID?: string; ModelVendorID?: string; DriverClass?: string }) => RealtimeToolDefinition[] | undefined;
  /**
   * Host-authored instructions appended to the system prompt (for example the phone framing). In model-native mode
   * (the default, `MJ_REALTIME_MODERATOR_MODE` not `'on'`) the coordinator appends its room-awareness framing here.
   */
  HostFraming?: string;
  /** Role-tagged transcript so far, framed into the prompt when a lost model session is re-opened mid-call. */
  PriorTranscript?: string;
  /** The `MJ: Conversations` row the session writes to — stamped on the co-agent observability run. */
  ConversationID?: string;
  /** Earlier conversation turns to seed the model's context when a call starts from an existing chat. */
  ConversationMessages?: ChatMessage[];
  /** Artifacts already created or attached in the conversation before this call started. */
  ConversationArtifacts?: RoomConversationArtifactSummary[];
  /**
   * `'room'` when this host's bot can publish the agent's avatar into the room (the native module answered
   * `describeAvatarVideo` with support): the session may then ask the model to render it. Absent: audio only, as before.
   */
  AvatarDelivery?: 'room';
  /**
   * `true` when the agent is answering a phone call in the room ({@link AgentRoomHostOptions.Channel} `'phone'`): the
   * caller sees no video, so the session asks the model for no avatar and reports `phone`. Never set with
   * {@link AvatarDelivery}.
   */
  PhoneCall?: boolean;
  /** The avatar the caller picked for this session; overrides the agent's configured avatar. Absent: the agent's own. */
  PreferredAvatarId?: string;
}

/**
 * What a HOST that owns the call (a phone call arriving in a room, a web room with handoff tools) adds to an agent's
 * room session beyond the plain "join the room" the coordinator does for the Meet UI. All optional: a session started
 * without it behaves exactly as before. A start that created the agent session for this agent alone (a Meet room, a
 * scheduled meeting) passes only {@link AgentRoomHostOptions.OnSessionEnded}, to close that session when the agent leaves.
 */
export interface AgentRoomHostOptions {
  /** Tools the host executes itself. */
  HostTools?: RealtimeToolDefinition[];
  /** Instructions appended to the agent's system prompt. */
  HostFraming?: string;
  /** The conversation the session's transcript belongs to. */
  ConversationID?: string;
  /** Earlier conversation turns to seed the model's context when a call starts from an existing chat. */
  ConversationMessages?: ChatMessage[];
  /** Artifacts already created or attached in the conversation before this call started. */
  ConversationArtifacts?: RoomConversationArtifactSummary[];
  /**
   * Called with every model session opened for this agent (the first one, and any re-opened after a drop) so the host
   * can attach its tool handler to each.
   */
  OnModelSession?: (session: IRealtimeSession) => void;
  /** Where this session's final transcript lines go (instead of the shared room transcript). */
  TranscriptSink?: BridgeTranscriptSink;
  /** The participant talked over the agent (a true barge-in). */
  OnBargeIn?: () => void;
  /** Re-open the model session once, with the conversation so far, if it drops mid-call. */
  RecoverModelSession?: boolean;
  /**
   * Called once when the session has fully ended, for whatever reason (a stop, an emptied room, a lost model session),
   * for the host's own bookkeeping: closing the agent session it created, freeing a capacity slot.
   */
  OnSessionEnded?: (reason: BridgeDisconnectReason) => void | Promise<void>;
  /** How the agent got into the room. Default `'OnDemand'`. */
  JoinMethod?: 'InboundRoute' | 'OnDemand' | 'Invite';
  /** Whether the agent was called into the room or placed the call. Default: not stated. */
  Direction?: 'Inbound' | 'Outbound';
  /**
   * How the person the agent serves reached the room: `'phone'`, a phone call through SIP (they hear the agent and see
   * nothing), or `'web'`, a browser. On a phone call the coordinator never asks for the avatar: no room delivery, and the
   * session asks the model for none (`phone`), even when people in the room could see it. Default: not stated, which
   * is treated like `'web'`.
   */
  Channel?: 'phone' | 'web';
  /**
   * Domain-neutral inbound audio suppression policy while the agent delivers an initial greeting
   * (forwarded to {@link StartBridgeSessionParams.SuppressInboundAudioDuringGreeting}).
   */
  SuppressInboundAudioDuringGreeting?: StartBridgeSessionParams['SuppressInboundAudioDuringGreeting'];
}

/**
 * Installs the engine's turn-taking tool handler on a model session — the seam that lets this package stay free
 * of the agent runtime. Production binds it to `GetBridgeRealtimeRuntime(session)?.SetLocalToolHandler(handler)`
 * (`@memberjunction/ai-agents`); a test binds a spy.
 */
export type TurnToolBinder = (session: IRealtimeSession, handler: BridgeTurnTakingToolHandler) => void;

/**
 * Says whether the agent behind a model session watches meetings (its `realtime.video.watchMeetings` setting) — the
 * seam that keeps this package free of the agent runtime, like {@link TurnToolBinder}. Production binds it to the
 * session's bridged runtime (`@memberjunction/ai-agents`); unbound, no agent watches.
 */
export type AgentVisionResolver = (session: IRealtimeSession) => boolean;

/**
 * Records a failed start on the co-agent run of the model session the start opened, with the start's error — the seam
 * that keeps this package free of the agent runtime, like {@link TurnToolBinder}. Production binds it to the session's
 * bridged runtime (`Finalize(false, error)`, `@memberjunction/ai-agents`). The coordinator calls it before it closes that
 * session, because the close alone finalizes the run as completed, which is what happens when nothing is bound.
 */
export type FailedStartRecorder = (session: IRealtimeSession, error: string) => Promise<void>;

/**
 * Opens a realtime model session for the agent. Production binds this to the real model-resolution path;
 * tests inject a stub. Defaults to a clear "not bound" error so misconfiguration fails loudly.
 */
export type RealtimeSessionFactory = (ctx: RealtimeSessionStartContext) => Promise<IRealtimeSession>;

/** Parameters for {@link LiveKitAgentRoomCoordinator.StartAgentRoomSession}. */
export interface StartAgentRoomSessionParams {
  /** The MJ agent-session id this bridge belongs to. */
  AgentSessionID: string;
  /** The LiveKit room the agent should join. */
  RoomName: string;
  /** The agent to voice, when known. */
  AgentID?: string;
  /** The agent's display name (bot name + addressing). */
  AgentName?: string;
  /**
   * The TARGET agent the co-agent voices (the one being "called"). Passed through to the realtime
   * session factory so the Realtime Co-Agent has someone to delegate to via `invoke-target-agent`.
   */
  TargetAgentID?: string;
  /** Optional per-session Realtime MODEL override (Name or ID) — wins over the co-agent config preference. */
  RealtimeModelID?: string;
  /** Optional per-session VOICE override (provider-native voice id) — gives this agent a distinct voice. */
  RealtimeVoice?: string;
  /** The avatar the caller picked for this session (overrides the agent's configured avatar). */
  PreferredAvatarId?: string;
  /** Explicit override for whether the model is full-duplex. When omitted, resolved from model metadata or driver capabilities. */
  FullDuplex?: boolean;
  /** Extra aliases the agent answers to (for Passive turn-taking). */
  AgentAliases?: string[];
  /** Turn-taking mode. Default: `'Passive'` (speak only when addressed). */
  TurnMode?: BridgeTurnMode;
  /**
   * How the agent decides it was addressed. `'Auto'` (the default) uses the MODEL's own judgement when its model is
   * full-duplex and falls back to name matching otherwise; `'ModelSide'` / `'Regex'` force one. A room in moderator
   * mode (gated meeting) always uses `'Regex'`.
   */
  TurnAddressing?: TurnAddressingMode;
  /** Explicitly marks the target LiveKit room as using E2EE; server refuses agent joins in E2EE rooms. */
  E2EEEnabled?: boolean;
  /** The user the session runs as. */
  ContextUser?: UserInfo;
  /** The metadata provider for the session. */
  MetadataProvider?: IMetadataProvider;
  /**
   * What a host that owns the call adds (tools, framing, transcript, recovery). A plain Meet room passes at most its
   * end-of-session hook, to close the agent session it created.
   */
  Host?: AgentRoomHostOptions;
  /**
   * Domain-neutral inbound audio suppression policy while the agent delivers an initial greeting
   * (propagated to {@link AIBridgeEngine.StartBridgeSession}; overrides {@link AgentRoomHostOptions.SuppressInboundAudioDuringGreeting} when both are set).
   */
  SuppressInboundAudioDuringGreeting?: StartBridgeSessionParams['SuppressInboundAudioDuringGreeting'];
}

/** Coordinator-held metadata for a live bridge handle so room-close teardown can stop it cleanly. */
interface TrackedRoomSession {
  RoomKey: string;
  RoomName: string;
  SessionBridgeID: string;
  ContextUser?: UserInfo;
  MetadataProvider?: IMetadataProvider;
}

/** Tracks an in-flight `StartAgentRoomSession` call so an intervening room close aborts cleanly. */
interface InFlightRoomStart {
  Cancelled: boolean;
  DisconnectReason?: BridgeDisconnectReason;
}

/** One agent's membership in a room's roster (for multi-agent meeting detection). */
export interface RoomAgentEntry {
  /** The MJ agent-session id of this agent in the room. */
  AgentSessionID: string;
  /** The durable bridge row id — the key {@link LiveKitAgentRoomCoordinator.StopAgentRoomSession} removes by. */
  SessionBridgeID: string;
  /** The names this agent answers to (display name + aliases) — used to build its addressing matcher. */
  Names: string[];
  /** LiveKit bot participant identity used to publish compact `mj.turn` attribute updates. */
  BotIdentity?: string;
  /** Original (non-lowercased) LiveKit room name. */
  RoomName?: string;
  /** The TARGET agent this co-agent voices, when known (the agent people think of as "in the room"). */
  TargetAgentID?: string;
  /** A short role / specialty of the voiced agent (its description), when known — used in room-awareness framing. */
  AgentRole?: string;
}

/** The result of starting an agent room session. */
export interface AgentRoomSession {
  /** The durable `MJ: AI Agent Session Bridges` row id. */
  SessionBridgeID: string;
  /** The room the agent joined. */
  RoomName: string;
  /** The LiveKit server URL. */
  ServerUrl: string;
}

/**
 * Coordinates starting (and stopping) an agent's presence in a LiveKit room. A process-wide singleton
 * (per MJ convention) so deployment code can bind the realtime-session factory once at startup and the
 * GraphQL resolver can use the same bound instance.
 */
export class LiveKitAgentRoomCoordinator extends BaseSingleton<LiveKitAgentRoomCoordinator> {
  private tokenService: LiveKitTokenService = new LiveKitTokenService();

  /**
   * Per-room roster of the agents currently bridged in (keyed by lowercased room name). Drives
   * **multi-agent meeting detection**: when an agent joins a room that ALREADY holds an agent, the new
   * agent starts in meeting mode (auto-response off + addressed-only) so several agents can share a room
   * without all answering every utterance. The first agent stays a normal 1:1 voice (it isn't
   * retroactively re-gated — that needs a live session re-config, a follow-up). See
   * `plans/realtime/multi-agent-meeting-turn-taking.md`.
   */
  private roomRosters = new Map<string, RoomAgentEntry[]>();
  private trackedSessions = new Map<string, TrackedRoomSession>();
  private inFlightStarts = new Map<string, Set<InFlightRoomStart>>();
  private stoppingBridges = new Map<string, Promise<boolean>>();
  private bridgeOps: BridgeOps = AIBridgeEngine.Instance;
  /** Sets a bot's attributes on the server's authority; created on first use (see {@link SetParticipantService}). */
  private participantService?: LiveKitParticipantService;
  private turnToolBinder?: TurnToolBinder;
  private agentVisionResolver?: AgentVisionResolver;
  private failedStartRecorder?: FailedStartRecorder;
  private turnStateSource: (roomKey: string) => RoomTurnSnapshot | null = (roomKey) => AIBridgeEngine.Instance.GetRoomTurnSnapshot(roomKey);
  private sessionFactory: RealtimeSessionFactory = () => {
    throw new Error(
      'LiveKitAgentRoomCoordinator has no realtime-session factory bound. Call SetSessionFactory(...) ' +
        'with a factory that resolves a BaseRealtimeModel and returns an IRealtimeSession (see @memberjunction/ai-agents), ' +
        'or inject a stub session in tests/de-risk runs.',
    );
  };

  /** BaseSingleton requires a protected constructor. */
  protected constructor() {
    super();
  }

  /** The process-wide coordinator instance. */
  public static get Instance(): LiveKitAgentRoomCoordinator {
    return super.getInstance<LiveKitAgentRoomCoordinator>();
  }

  /**
   * Binds the realtime-session factory (the model-session creation seam).
   *
   * @param factory The factory that opens an {@link IRealtimeSession} for an agent.
   */
  public SetSessionFactory(factory: RealtimeSessionFactory): void {
    this.sessionFactory = factory;
  }

  /**
   * Binds the seam that installs the engine's turn-taking tool handler on a model session. Without it a
   * full-duplex model's `i_am_addressed` / `yield_turn` calls cannot be executed (the room's floor gate still
   * protects against overlap; the model just cannot reserve the floor or hand it to a named agent).
   *
   * @param binder The binder, or `undefined` to clear it.
   */
  public SetTurnToolBinder(binder: TurnToolBinder | undefined): void {
    this.turnToolBinder = binder;
  }

  /**
   * Binds the seam that says whether the agent behind a model session watches meetings. Without it no agent watches:
   * the bot reads nobody's camera or screen and the room never offers people the choice.
   *
   * @param resolver The resolver, or `undefined` to clear it.
   */
  public SetAgentVisionResolver(resolver: AgentVisionResolver | undefined): void {
    this.agentVisionResolver = resolver;
  }

  /**
   * Binds the seam that records a failed start on the agent's co-agent run. Without it, the run of an agent whose start
   * failed reads as completed: closing its model session finalizes the run that way.
   *
   * @param recorder The recorder, or `undefined` to clear it.
   */
  public SetFailedStartRecorder(recorder: FailedStartRecorder | undefined): void {
    this.failedStartRecorder = recorder;
  }

  /**
   * Overrides where a room's turn-taking snapshot comes from (an injectable seam for unit testing; production
   * reads the process-wide {@link AIBridgeEngine}).
   *
   * @param source Returns the snapshot for a room key, or `null` when the room holds no agents.
   */
  public SetTurnStateSource(source: (roomKey: string) => RoomTurnSnapshot | null): void {
    this.turnStateSource = source;
  }

  /**
   * A room's live turn-taking state — floor holder, whether a person is speaking, any pending hand-off, the
   * agent-to-agent loop-cap progress, the most recent floor events, and who is seated. Read-only.
   *
   * @param roomName The LiveKit room name (the bridge's room key).
   * @returns The snapshot, or `null` when the room holds no agents.
   */
  public GetRoomTurnState(roomName: string): RoomTurnSnapshot | null {
    return this.turnStateSource(roomName.trim());
  }

  /**
   * Pushes a compact `mj.turn` participant attribute snapshot for `roomName` to connected viewers
   * (eliminating 1s client polling of `GetLiveKitRoomTurnState`) and persists the snapshot into
   * `LiveKitRoomRegistry` for cross-instance fallback reads.
   */
  public async PublishRoomTurnSnapshot(
    roomName: string,
    botIdentity?: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
    options?: { PushWhenEmpty?: boolean },
  ): Promise<void> {
    const trimmedRoom = roomName.trim();
    if (!trimmedRoom) {
      return;
    }
    const rawSnapshot = this.GetRoomTurnState(trimmedRoom);
    const floorHolderId = rawSnapshot?.FloorHolderAgentSessionId ?? null;
    const holderName =
      (floorHolderId && rawSnapshot?.Agents?.find((agent) => agent.AgentSessionID === floorHolderId)?.Names[0]) ||
      floorHolderId ||
      null;
    const compact = BuildCompactTurnSnapshot({
      RoomName: trimmedRoom,
      FloorHolderName: holderName,
      FloorHolderAgentID: floorHolderId,
      HumanSpeaking: rawSnapshot?.HumanSpeaking ?? false,
    });

    const targetIdentity = botIdentity ?? this.GetAgentsInRoom(trimmedRoom).find((entry) => entry.BotIdentity)?.BotIdentity;
    if (targetIdentity && (rawSnapshot !== null || options?.PushWhenEmpty)) {
      try {
        this.participantService ??= new LiveKitParticipantService();
        if (this.participantService.IsConfigured) {
          await this.participantService.SetParticipantTurnSnapshot(trimmedRoom, targetIdentity, compact);
        }
      } catch (err) {
        LogStatus(`[LiveKitAgentRoomCoordinator] Failed to push mj.turn attribute on "${trimmedRoom}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (rawSnapshot !== null || options?.PushWhenEmpty) {
      try {
        await LiveKitRoomRegistryService.Instance.SetTurnState(
          trimmedRoom,
          this.getHostInstanceID(),
          rawSnapshot ?? compact,
          contextUser,
          provider,
        );
      } catch (err) {
        LogStatus(`[LiveKitAgentRoomCoordinator] Failed to persist TurnStateJSON for "${trimmedRoom}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /**
   * Overrides the token service used to mint the bot token (e.g. to inject explicit credentials).
   *
   * @param service The token service to use.
   */
  public SetTokenService(service: LiveKitTokenService): void {
    this.tokenService = service;
  }

  /**
   * Overrides the participant service used to mark a bot audio-only when its avatar is taken down (an injectable seam,
   * primarily for unit testing; production uses one built from the environment's LiveKit credentials).
   *
   * @param service The participant service to use.
   */
  public SetParticipantService(service: LiveKitParticipantService): void {
    this.participantService = service;
  }

  /**
   * Overrides the bridge operations used to resolve the provider + start/stop the bridge session (the
   * injectable {@link AIBridgeEngine} seam — primarily for unit testing).
   *
   * @param ops The bridge operations to use.
   */
  public SetBridgeOps(ops: BridgeOps): void {
    this.bridgeOps = ops;
  }

  /**
   * Starts the agent's presence in a LiveKit room: opens the realtime session, mints the bot token, and
   * bridges the session into the room.
   *
   * A start that fails once the model session is open (the bot token can't be minted, the bridge doesn't start) closes
   * that session before the error propagates, after recording the failure, with the start's error, on the session's
   * co-agent run ({@link SetFailedStartRecorder}), which would otherwise read as completed. The agent session it runs under
   * (`AgentSessionID`) is the caller's: a caller that created one for this start closes it.
   *
   * @param params The session parameters.
   * @returns The active session handles.
   * @throws {Error} when the LiveKit provider is not configured/registered, the session factory is unbound or fails,
   *   the bot token can't be minted, or the bridge doesn't start.
   */
  public async StartAgentRoomSession(params: StartAgentRoomSessionParams): Promise<AgentRoomSession> {
    const roomKey = params.RoomName.trim().toLowerCase();
    const startToken = this.registerInFlightStart(roomKey);
    try {
      return await this.startAgentRoomSessionInternal(params, roomKey, startToken);
    } finally {
      this.unregisterInFlightStart(roomKey, startToken);
    }
  }

  /** Internal implementation of {@link StartAgentRoomSession} guarded by {@link InFlightRoomStart}. */
  private async startAgentRoomSessionInternal(
    params: StartAgentRoomSessionParams,
    roomKey: string,
    startToken: InFlightRoomStart,
  ): Promise<AgentRoomSession> {
    await this.bridgeOps.Config(false, params.ContextUser, params.MetadataProvider);
    const provider = this.bridgeOps.ProviderByDriverClass(LIVEKIT_BRIDGE_DRIVER_CLASS);
    if (!provider) {
      throw new Error(
        `No active 'MJ: AI Bridge Providers' row with DriverClass='${LIVEKIT_BRIDGE_DRIVER_CLASS}' was found. ` +
          'Seed/activate the LiveKit provider row before starting a room session.',
      );
    }

    const botName = params.AgentName ?? 'Agent';
    // `agent-<agent session id>`: the identity the bridge, the engine and other agents' bots read as an agent's.
    const botIdentity = AgentParticipantIdentity(params.AgentSessionID);
    // Fail before opening a model session when LiveKit isn't configured or when the room uses E2EE.
    this.tokenService.AssertConfigured();
    if (params.E2EEEnabled === true || (await this.isRoomE2EE(params.RoomName))) {
      throw new Error(
        `Refusing to join agent '${botName}' into E2EE room '${params.RoomName}': server/worker has no E2EE key material.`,
      );
    }

    // Multi-agent MEETING detection: if the room already holds an agent, THIS agent joins as a meeting
    // participant — auto-response OFF, speaks only when addressed by name. When a room becomes multi-agent
    // the agents ALREADY in it are retroactively re-gated too (capability-permitting — see below). The names
    // the agent answers to drive both its addressing matcher (the GATE) and the meeting prompt phrasing.
    const selfNames = [botName, ...(params.AgentAliases ?? [])].map(n => n.trim()).filter(n => n.length > 0);
    const existingAgents = this.roomRosters.get(roomKey) ?? [];
    // MODERATOR MODE is OPT-IN (off by default). When OFF (the default / "free-for-all" mode), a multi-agent
    // room is NOT a gated "meeting": every agent stays in plain auto-response, hears all room audio (humans +
    // agents), and decides for itself when to speak — the model's own judgment + barge-in do the turn-taking,
    // with no STT-driven moderator in the loop. Flip MJ_REALTIME_MODERATOR_MODE=on to re-enable the moderator
    // (gated meeting mode + LLM router) for controlled scenarios (webinars, large rooms, weaker models).
    const moderatorMode = process.env.MJ_REALTIME_MODERATOR_MODE === 'on';
    const isMeeting = moderatorMode && existingAgents.length > 0;
    const addressing: TurnAddressingMode = isMeeting ? 'Regex' : params.TurnAddressing ?? 'Auto';
    const agentRole = this.resolveAgentRole(params.TargetAgentID ?? params.AgentID);
    // Model-native mode (the default): no moderator and no turn-taking tools — the model knows who is in the room and
    // takes turns conversationally. It gets its room awareness at join here, and live roster updates from the engine.
    const hostFraming = moderatorMode
      ? params.Host?.HostFraming
      : this.appendRoomAwareness(params.Host?.HostFraming, { Name: botName, Role: agentRole }, existingAgents);

    let resolvedFullDuplex: boolean | undefined = params.FullDuplex;
    if (resolvedFullDuplex === undefined && params.RealtimeModelID) {
      resolvedFullDuplex = this.resolveIsModelFullDuplexFromId(params.RealtimeModelID);
    }

    const host = params.Host;
    // Turn-taking tools (`i_am_addressed` / `yield_turn`) are only for a turn-based model that takes turns by tool:
    // in moderator mode (unless name matching is forced), or on an explicit 'ModelSide' request. Never in the default
    // model-native mode otherwise, and never for a full-duplex model.
    const wantsTurnTools = (isFd: boolean): boolean =>
      !isFd && addressing !== 'Regex' && (moderatorMode || params.TurnAddressing === 'ModelSide');
    const suppressInboundAudioDuringGreeting =
      params.SuppressInboundAudioDuringGreeting ?? host?.SuppressInboundAudioDuringGreeting;
    const buildToolsForFullDuplex = (isFd: boolean): RealtimeToolDefinition[] | undefined => {
      const turnTakingTools = wantsTurnTools(isFd) ? [...TURN_TAKING_TOOL_DEFINITIONS] : [];
      return (host?.HostTools?.length ?? 0) > 0 || turnTakingTools.length > 0
        ? [...(host?.HostTools ?? []), ...turnTakingTools]
        : undefined;
    };

    // Whether this host's bot can publish the agent's avatar is asked BEFORE the model session opens, so a host that
    // can't never asks the model for it (and is never billed for video nobody sees). Cleared if the avatar is taken down.
    // A phone call is never asked about: the caller sees no video, so the session asks for no avatar at all.
    const phoneCall = host?.Channel === 'phone';
    const avatarVideo: RoomAvatarVideo = phoneCall ? PHONE_CALL_AVATAR_VIDEO : await this.DescribeAvatarVideo();
    let avatarDelivery: 'room' | undefined = avatarVideo.Supported === true ? 'room' : undefined;

    let activeTurnHandler: BridgeTurnTakingToolHandler | undefined = undefined;
    const openModelSession = async (priorTranscript?: string): Promise<IRealtimeSession> => {
      const initialTools = buildToolsForFullDuplex(resolvedFullDuplex ?? false);
      const opened = await this.sessionFactory({
        AvatarDelivery: avatarDelivery,
        PhoneCall: phoneCall || undefined,
        AgentID: params.AgentID,
        AgentName: params.AgentName,
        TargetAgentID: params.TargetAgentID,
        RealtimeModelID: params.RealtimeModelID,
        RealtimeVoice: params.RealtimeVoice,
        PreferredAvatarId: params.PreferredAvatarId,
        RoomName: params.RoomName,
        ContextUser: params.ContextUser,
        MetadataProvider: params.MetadataProvider,
        // So the co-agent observability run groups under THIS agent session (parity with native chat).
        AgentSessionID: params.AgentSessionID,
        MeetingMode: isMeeting || undefined,
        SelfNames: isMeeting ? selfNames : undefined,
        HostTools: initialTools,
        HostFraming: hostFraming,
        ConversationID: host?.ConversationID,
        ConversationMessages: host?.ConversationMessages,
        ConversationArtifacts: host?.ConversationArtifacts,
        PriorTranscript: priorTranscript,
        ResolveHostTools: (resolved) => {
          if (resolvedFullDuplex === undefined) {
            if (resolved.ModelID) {
              const effective = AIEngine.Instance.GetEffectiveModelConfiguration(resolved.ModelID, resolved.ModelVendorID);
              const model = (AIEngine.Instance.Models ?? []).find(m => UUIDsEqual(m.ID, resolved.ModelID!));
              const staticCaps = GetDriverStaticCapabilities(resolved.DriverClass);
              resolvedFullDuplex = ResolveIsModelFullDuplex(effective ?? model?.ModelConfigurationObject, staticCaps);
            } else if (resolved.DriverClass) {
              const staticCaps = GetDriverStaticCapabilities(resolved.DriverClass);
              resolvedFullDuplex = staticCaps?.FullDuplex === true;
            }
          }
          return buildToolsForFullDuplex(resolvedFullDuplex ?? false);
        },
      });
      const declaredTurnToolsInitially = wantsTurnTools(resolvedFullDuplex ?? false);
      if (resolvedFullDuplex === undefined) {
        resolvedFullDuplex = opened.Capabilities?.FullDuplex === true;
      } else if (opened.Capabilities?.FullDuplex !== undefined && opened.Capabilities.FullDuplex !== resolvedFullDuplex) {
        LogStatus(
          `[LiveKitAgentRoomCoordinator] WARNING: Session factory opened with Capabilities.FullDuplex=${opened.Capabilities.FullDuplex}, ` +
          `which disagrees with pre-open resolved FullDuplex=${resolvedFullDuplex}. Initial tools may mismatch.`
        );
      }

      // If full duplex is active, but turn-taking tools were declared to the session initially
      // (e.g. because full-duplex was only discovered after open, or custom factory ignored ResolveHostTools):
      if (resolvedFullDuplex && declaredTurnToolsInitially) {
        const desiredTools = buildToolsForFullDuplex(true);
        try {
          await opened.RegisterTools(desiredTools ?? []);
        } catch (err) {
          LogError(
            `[LiveKitAgentRoomCoordinator] Failed to reconfigure tools after discovering FullDuplex: ${err instanceof Error ? err.message : String(err)}`
          );
        }
        // Explicitly bind a no-op handler so any in-flight or model-cached turn-taking tool calls return a clear "not available" result
        if (this.turnToolBinder) {
          const noopTurnHandler: BridgeTurnTakingToolHandler = {
            Handles(toolName: string): boolean {
              return TURN_TAKING_TOOL_DEFINITIONS.some(t => t.Name === toolName);
            },
            async Execute(call: { ToolName: string; Arguments: string }): Promise<string> {
              return JSON.stringify({
                success: false,
                error: `Tool '${call.ToolName}' is not available: session is running in full-duplex mode.`,
              });
            },
          };
          this.turnToolBinder(opened, noopTurnHandler);
        }
      }

      host?.OnModelSession?.(opened);
      if (activeTurnHandler) {
        this.bindTurnTools(opened, activeTurnHandler, botName, resolvedFullDuplex);
      }
      return opened;
    };
    const session = await openModelSession();
    const finalFullDuplex = resolvedFullDuplex ?? false;

    // The bridge id is known only after the engine starts the session, but the end-of-session hook is registered at start,
    // so it reaches the id through this holder.
    const started: { SessionBridgeID?: string; EndedDuringStart: boolean } = { EndedDuringStart: false };
    // Until the bridge engine holds the model session (StartBridgeSession resolves), the session is this start's to close:
    // when the bot's token can't be minted or the bridge doesn't start, it is closed before the error propagates, so a
    // failed start leaves no model connection open (#5308), and its co-agent run reads as failed, with the start's error.
    // From then on the engine closes it when the bridge ends.
    let botToken: MintedToken;
    let active: ActiveBridgeSession;
    try {
      if (startToken.Cancelled) {
        throw new Error(`LiveKit room '${params.RoomName}' closed before agent session could start.`);
      }
      const watches = this.agentWatches(session);
      const avatar = this.avatarStatusFor(session, avatarVideo, botName);
      const botAttributes = { ...(watches ? AgentWatchesAttributes(true) : {}), ...AgentAvatarAttributes(avatar) };
      botToken = await this.mintBotToken(params.RoomName, botIdentity, botName, botAttributes);
      if (startToken.Cancelled) {
        throw new Error(`LiveKit room '${params.RoomName}' closed before bridge session could start.`);
      }

      active = await this.bridgeOps.StartBridgeSession({
        AgentSessionID: params.AgentSessionID,
        AgentID: params.AgentID,
        Provider: provider,
        RealtimeSession: session,
        FullDuplex: finalFullDuplex,
        Address: botToken.ServerUrl,
        JoinMethod: host?.JoinMethod ?? 'OnDemand',
        Direction: host?.Direction,
        TurnMode: params.TurnMode ?? 'Passive',
        TurnAddressing: addressing,
        // Meeting: gate speech to ADDRESSED turns (RegexAddressedMatcher on the agent's names) AND tell the
        // engine the model's auto-response is off so the bridge becomes the sole trigger. Solo 1:1: respond to
        // ALL the user's speech (AlwaysAddressedMatcher) with the model's own auto-response — Passive's
        // name-match would otherwise leave a single agent silent unless you said its name each turn.
        TurnMatcher: isMeeting ? new RegexAddressedMatcher(selfNames) : new AlwaysAddressedMatcher(),
        DisableAutoResponse: isMeeting || undefined,
        // Roster info for the room turn moderator (the LLM router, when one is wired via SetTurnModerator):
        // the names it answers to + its participation style. `'proactive'` (default) lets the moderator bring
        // it in unaddressed when relevant; per-agent `'addressed-only'` resolution from config is a follow-up.
        AgentNames: selfNames,
        ParticipationMode: 'proactive',
        // The voiced TARGET agent (e.g. Sage) — the moderator resolves its role + per-agent turnTaking.mode.
        TargetAgentID: params.TargetAgentID,
        AgentRole: agentRole,
        // NativeModuleSpecifier tells LiveKitNativeMeetingSdk which native room-client wrapper to load — the
        // @livekit/rtc-node-backed @memberjunction/ai-bridge-livekit-native by default, overridable via env
        // (e.g. a one-line module setting Gemini's 16 kHz inbound rate). AccessToken is the pre-signed bot
        // join token; the room ws URL arrives as `Address`.
        Configuration: {
          AccessToken: botToken.Token,
          BotDisplayName: botName,
          RoomName: params.RoomName,
          NativeModuleSpecifier: this.resolveNativeModuleSpecifier(),
          // The bot reads the cameras and screens of people who allow it, only when this agent watches.
          AgentVision: watches,
          // Server-backed room-admin audio mute via RoomServiceClient.mutePublishedTrack.
          MuteParticipant: (participantId: string) => this.muteRoomParticipant(params.RoomName, participantId),
        },
        ContextUser: params.ContextUser,
        MetadataProvider: params.MetadataProvider,
        ...(suppressInboundAudioDuringGreeting !== undefined
          ? { SuppressInboundAudioDuringGreeting: suppressInboundAudioDuringGreeting }
          : {}),
        // Host-owned call: its own transcript, barge-in policy, model recovery and end-of-session bookkeeping.
        TranscriptSink: host?.TranscriptSink,
        OnBargeIn: host?.OnBargeIn,
        RecoverRealtimeSession: host?.RecoverModelSession ? (request) => openModelSession(request.PriorTranscript) : undefined,
        // The bot took the avatar down mid-meeting: the model session is replaced by one that renders none (and re-opened
        // without it from then on), so the model stops generating video nobody sees.
        RecoverRealtimeSessionWithoutAvatar: avatar?.Granted
          ? (request) => {
              avatarDelivery = undefined;
              return openModelSession(request.PriorTranscript);
            }
          : undefined,
        // The bot's token cannot change its own attributes, so the server marks it audio-only when the bridge reports the
        // avatar taken down (and again after its room client rejoins with the original token).
        OnAvatarUnavailable: (reason) => this.markBotAudioOnly(params.RoomName, botIdentity, botName, reason),
        OnSessionEnded: async (reason) => {
          started.EndedDuringStart = true;
          // An agent that leaves on its own (every human gone, room closed, the model lost, a handoff) must drop off the room's roster too.
          if (started.SessionBridgeID) {
            this.cleanupSessionHandle(started.SessionBridgeID);
            void this.syncRegistrySessionDelta(params.RoomName, -1, params.ContextUser?.ID ?? null, botIdentity, params.ContextUser, params.MetadataProvider);
          }
          await host?.OnSessionEnded?.(reason);
        },
      });
    } catch (err) {
      const startErrorMessage = err instanceof Error ? err.message : String(err);
      await this.closeModelSessionOfFailedStart(session, startErrorMessage);
      throw err;
    }
    started.SessionBridgeID = active.SessionBridgeID;

    if (startToken.Cancelled) {
      await this.StopAgentRoomSession(
        active.SessionBridgeID,
        startToken.DisconnectReason ?? 'HostEnded',
        params.ContextUser,
        params.MetadataProvider,
      );
      throw new Error(`LiveKit room '${params.RoomName}' closed while agent session was starting.`);
    }
    if (started.EndedDuringStart) {
      this.cleanupSessionHandle(active.SessionBridgeID);
      return { SessionBridgeID: active.SessionBridgeID, RoomName: params.RoomName, ServerUrl: botToken.ServerUrl };
    }

    this.trackedSessions.set(active.SessionBridgeID, {
      RoomKey: roomKey,
      RoomName: params.RoomName,
      SessionBridgeID: active.SessionBridgeID,
      ContextUser: params.ContextUser,
      MetadataProvider: params.MetadataProvider,
    });
    this.addToRoster(roomKey, {
      AgentSessionID: params.AgentSessionID,
      SessionBridgeID: active.SessionBridgeID,
      Names: selfNames,
      BotIdentity: botIdentity,
      RoomName: params.RoomName,
      TargetAgentID: params.TargetAgentID,
      AgentRole: agentRole,
    });
    activeTurnHandler = active.TurnTakingToolHandler;
    this.bindTurnTools(session, active.TurnTakingToolHandler, botName, finalFullDuplex);
    void this.syncRegistrySessionDelta(params.RoomName, 1, params.ContextUser?.ID ?? null, botIdentity, params.ContextUser, params.MetadataProvider);

    // The room just became (or stayed) multi-agent → retroactively re-gate the agents already in it into
    // meeting mode so the whole room takes turns, not just the newcomers. Capability-gated in the engine:
    // a provider that can't reconfigure a live session (e.g. Gemini) is left conversational, no dead call.
    // Idempotent — agents already in meeting mode are no-ops.
    if (isMeeting) {
      for (const agent of existingAgents) {
        this.bridgeOps.ReconfigureSessionToMeeting(agent.SessionBridgeID, new RegexAddressedMatcher(agent.Names));
      }
    }

    LogStatus(
      `[LiveKitAgentRoomCoordinator] Agent ${botName} bridged into LiveKit room ${params.RoomName} ` +
        `(bridge ${active.SessionBridgeID}, ${isMeeting ? 'MEETING — addressed-only' : 'solo 1:1'})`,
    );
    return { SessionBridgeID: active.SessionBridgeID, RoomName: params.RoomName, ServerUrl: botToken.ServerUrl };
  }

  /**
   * Whether the agent behind this model session watches the meeting: its setting is on (through the bound
   * {@link AgentVisionResolver}) AND its session takes inbound video. Watching on an audio-only model would offer people
   * a choice no frame could honour, so it is logged and treated as off.
   */
  private agentWatches(session: IRealtimeSession): boolean {
    const settingOn = this.agentVisionResolver?.(session) === true;
    if (settingOn && InboundVideoStreamsOf(session.Capabilities) === 0) {
      LogStatus('[LiveKitAgentRoomCoordinator] The agent is set to watch meetings, but its realtime model takes no video; it will not watch.');
      return false;
    }
    return settingOn;
  }

  /**
   * Whether this host's bots can publish an agent's avatar, from the native room module the bots join with (`ffmpeg`
   * with the H.264 and AAC decoders, and a room SDK that publishes video). Asked before every agent's model session
   * opens; the module probes once and remembers. A module that cannot be loaded, or that predates avatars, means no.
   */
  public async DescribeAvatarVideo(): Promise<NativeAvatarVideoSupport> {
    try {
      const nativeModule = await DefaultNativeLoader(this.resolveNativeModuleSpecifier());
      if (!nativeModule.describeAvatarVideo) {
        return { Supported: false, Reason: 'bridged', Detail: 'the native room module publishes no avatars' };
      }
      return await nativeModule.describeAvatarVideo();
    } catch (err) {
      return { Supported: false, Reason: 'bridged', Detail: `the native room module could not be asked: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /**
   * What became of the agent's avatar request: the session's own status, except that a session which asked for an
   * avatar and stayed audio only because this host could not publish it carries the host's reason (`decoder-missing`
   * when there is no usable ffmpeg, `phone` on a phone call whose session factory still asked). Logged once per join when
   * an avatar was asked for.
   */
  private avatarStatusFor(session: IRealtimeSession, avatarVideo: RoomAvatarVideo, botName: string): RealtimeAvatarStatus | undefined {
    const status = session.AvatarStatus;
    if (!status?.Requested) {
      return status;
    }
    const resolved: RealtimeAvatarStatus =
      !status.Granted && status.Reason === 'bridged' && avatarVideo.Supported === false ? { ...status, Reason: avatarVideo.Reason } : status;
    const detail = avatarVideo.Supported === false && avatarVideo.Detail ? ` (${avatarVideo.Detail})` : '';
    LogStatus(`[LiveKitAgentRoomCoordinator] ${botName}'s avatar: ${resolved.Granted ? 'on' : `audio only, ${resolved.Reason ?? 'bridged'}${detail}`}`);
    return resolved;
  }

  /** Sets the bot's `mj.agentAvatar` attribute to audio-only through LiveKit's room service; logs a failure. */
  private async markBotAudioOnly(roomName: string, botIdentity: string, botName: string, reason: RealtimeAvatarUnavailableReason): Promise<void> {
    this.participantService ??= new LiveKitParticipantService();
    const result = await this.participantService.SetAgentAvatarAudioOnly(roomName, botIdentity, reason);
    if (!result.Success) {
      LogError(`[LiveKitAgentRoomCoordinator] could not mark ${botName} audio-only in room ${roomName}: ${result.ErrorMessage ?? 'unknown error'}`);
    }
  }

  /** Checks whether the LiveKit room advertises E2EE metadata so agents do not join encrypted rooms. */
  private async isRoomE2EE(roomName: string): Promise<boolean> {
    if (!this.participantService) {
      return false;
    }
    return this.participantService.IsRoomE2EE(roomName);
  }

  /** Mutes a participant's published audio track server-side via `RoomServiceClient.mutePublishedTrack`. */
  private async muteRoomParticipant(roomName: string, identity: string): Promise<void> {
    this.participantService ??= new LiveKitParticipantService();
    const result = await this.participantService.MuteParticipantAudio(roomName, identity, true);
    if (!result.Success) {
      throw new Error(
        `LiveKitAgentRoomCoordinator: could not mute participant "${identity}" in room "${roomName}": ${result.ErrorMessage ?? 'unknown error'}`,
      );
    }
  }

  /**
   * Mints the bot's join token with its attributes: `mj.agentWatches` when the agent watches, so the room offers people
   * the choice from the moment the bot joins, and `mj.agentAvatar` when the agent asked for an avatar. Minted once the
   * model session is open; when it fails, the start closes that session (see {@link StartAgentRoomSession}).
   */
  private async mintBotToken(roomName: string, botIdentity: string, botName: string, attributes: Record<string, string>): Promise<MintedToken> {
    return this.tokenService.MintBotToken(roomName, botIdentity, botName, Object.keys(attributes).length > 0 ? attributes : undefined);
  }

  /**
   * Closes the model session of a start that failed before the bridge engine took it: the bot's token could not be minted,
   * or the bridge did not start (its row could not be saved, the driver could not connect). The failure is recorded on the
   * session's co-agent run first ({@link FailedStartRecorder}), since the close alone would finalize that run as completed.
   * Neither step throws: a failure is logged, so the caller sees why the start failed and the session is still closed.
   */
  private async closeModelSessionOfFailedStart(session: IRealtimeSession, startErrorMessage: string): Promise<void> {
    try {
      await this.failedStartRecorder?.(session, startErrorMessage);
    } catch (err) {
      LogError(`[LiveKitAgentRoomCoordinator] recording a failed start on the agent's run failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      await session.Close();
    } catch (err) {
      LogError(`[LiveKitAgentRoomCoordinator] closing the model session of a failed start failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Installs the engine's turn-taking tool handler on the model session, when the session has one (a turn-based model in a room). */
  private bindTurnTools(
    session: IRealtimeSession,
    handler: BridgeTurnTakingToolHandler | undefined,
    botName: string,
    isFullDuplex: boolean,
  ): void {
    if (!handler) {
      return;
    }
    // Full-duplex models never get turn-taking tools; do not bind turn-taking handlers to them — least of all in
    // model-native mode (moderator off), where turn-taking is the model's own conversational judgment.
    if (isFullDuplex) {
      return;
    }
    if (!this.turnToolBinder) {
      LogError(
        `[LiveKitAgentRoomCoordinator] ${botName} has turn-taking tools but no turn-tool binder is set (SetTurnToolBinder); ` +
          'its i_am_addressed / yield_turn calls will not execute.',
      );
      return;
    }
    this.turnToolBinder(session, handler);
  }

  /**
   * The voiced agent's description (its role / specialty), for room-awareness framing. Safe when the AI engine is not
   * loaded or the caller cannot read agents: no role.
   */
  private resolveAgentRole(agentID: string | undefined): string | undefined {
    if (!agentID) {
      return undefined;
    }
    try {
      const agents = AIEngine.Instance.Agents ?? [];
      const description = agents.find((a) => UUIDsEqual(a.ID, agentID))?.Description?.trim();
      return description && description.length > 0 ? description : undefined;
    } catch {
      return undefined;
    }
  }

  /** Appends the model-native room-awareness framing (self + agents already present + norms) to the host's framing. */
  private appendRoomAwareness(hostFraming: string | undefined, self: RoomRosterAgent, existingAgents: RoomAgentEntry[]): string {
    const others: RoomRosterAgent[] = existingAgents.map((e) => ({ Name: e.Names[0] ?? 'Agent', Role: e.AgentRole }));
    const awareness = BuildInitialRoomAwarenessFraming(self, others);
    const base = hostFraming?.trim();
    return base ? `${base}\n\n${awareness}` : awareness;
  }

  /**
   * Resolves whether the model with the given ID is full duplex from model metadata and static driver capabilities.
   */
  private resolveIsModelFullDuplexFromId(modelId: string): boolean | undefined {
    try {
      const model = (AIEngine.Instance.Models ?? []).find(m => UUIDsEqual(m.ID, modelId));
      if (!model) {
        return undefined;
      }
      const vendors = (AIEngine.Instance.ModelVendorsByModelID?.get(NormalizeUUID(model.ID)) ??
        (AIEngine.Instance.ModelVendors ?? []).filter(mv => UUIDsEqual(mv.ModelID, model.ID)))
        .filter(v => v.DriverClass != null && (v.Status === undefined || v.Status === 'Active'))
        .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0));
      const primaryVendor = vendors[0];
      const effective = AIEngine.Instance.GetEffectiveModelConfiguration(model.ID, primaryVendor?.ID);
      const staticCaps = GetDriverStaticCapabilities(primaryVendor?.DriverClass);
      return ResolveIsModelFullDuplex(effective ?? model.ModelConfigurationObject, staticCaps);
    } catch (err) {
      LogError(`[LiveKitAgentRoomCoordinator] resolveIsModelFullDuplexFromId failed: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
  }

  /** Appends an agent to a room's roster (creating the room's list on first join). */
  private addToRoster(roomKey: string, entry: RoomAgentEntry): void {
    const roster = this.roomRosters.get(roomKey);
    if (roster) {
      roster.push(entry);
    } else {
      this.roomRosters.set(roomKey, [entry]);
    }
  }

  /** Removes an agent from whatever room roster holds its bridge id; prunes the room when it empties. */
  private removeFromRoster(sessionBridgeID: string): void {
    for (const [roomKey, roster] of this.roomRosters) {
      const next = roster.filter(e => e.SessionBridgeID !== sessionBridgeID);
      if (next.length === roster.length) {
        continue;
      }
      if (next.length === 0) {
        this.roomRosters.delete(roomKey);
      } else {
        this.roomRosters.set(roomKey, next);
      }
      return;
    }
  }

  /**
   * Resolves the native LiveKit room-client module specifier for the bridge session (see
   * {@link ResolveLiveKitNativeModuleSpecifier}: the test override, else `LIVEKIT_NATIVE_MODULE`, else the default
   * `@memberjunction/ai-bridge-livekit-native`). Overridable in tests via {@link SetNativeModuleSpecifier}.
   */
  private resolveNativeModuleSpecifier(): string {
    return ResolveLiveKitNativeModuleSpecifier(this.nativeModuleSpecifierOverride);
  }

  /**
   * Overrides the native room-client module specifier (primarily for unit testing — production resolves it
   * from env / the default).
   *
   * @param specifier The module specifier to use, or `undefined` to clear the override.
   */
  public SetNativeModuleSpecifier(specifier: string | undefined): void {
    this.nativeModuleSpecifierOverride = specifier;
  }

  /** Test/deployment override for the native module specifier (see {@link resolveNativeModuleSpecifier}). */
  private nativeModuleSpecifierOverride?: string;

  /** Registers an in-flight start token so a concurrent room close cancels it cleanly. */
  private registerInFlightStart(roomKey: string): InFlightRoomStart {
    const token: InFlightRoomStart = { Cancelled: false };
    let set = this.inFlightStarts.get(roomKey);
    if (!set) {
      set = new Set<InFlightRoomStart>();
      this.inFlightStarts.set(roomKey, set);
    }
    set.add(token);
    return token;
  }

  /** Deregisters an in-flight start token once the start completes or fails. */
  private unregisterInFlightStart(roomKey: string, token: InFlightRoomStart): void {
    const set = this.inFlightStarts.get(roomKey);
    if (!set) {
      return;
    }
    set.delete(token);
    if (set.size === 0) {
      this.inFlightStarts.delete(roomKey);
    }
  }

  /** Marks all currently starting agent sessions for a room as cancelled when the room closes. */
  private cancelInFlightStarts(roomKey: string, reason: BridgeDisconnectReason): void {
    const set = this.inFlightStarts.get(roomKey);
    if (!set) {
      return;
    }
    for (const token of set) {
      token.Cancelled = true;
      token.DisconnectReason = reason;
    }
  }

  /** Removes all coordinator-tracked handles for a bridge session idempotently. */
  private cleanupSessionHandle(sessionBridgeID: string): void {
    this.trackedSessions.delete(sessionBridgeID);
    this.removeFromRoster(sessionBridgeID);
  }

  /**
   * Stops an agent room session (the bot leaves the room). Deduplicates concurrent stop calls for the
   * same `sessionBridgeID` and guarantees roster + handle cleanup even when `StopBridgeSession` fails.
   *
   * @param sessionBridgeID The bridge row id returned from {@link StartAgentRoomSession}.
   * @param reason Why the session is stopping. Default: `'Explicit'`.
   * @param contextUser The acting user (falls back to the session's stored `ContextUser` when omitted).
   * @param provider The metadata provider (falls back to the session's stored `MetadataProvider` when omitted).
   */
  public async StopAgentRoomSession(
    sessionBridgeID: string,
    reason: BridgeDisconnectReason = 'Explicit',
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<boolean> {
    const existing = this.stoppingBridges.get(sessionBridgeID);
    if (existing) {
      return existing;
    }
    const matchedRoom = this.findEntryForBridge(sessionBridgeID);
    const tracked = this.trackedSessions.get(sessionBridgeID);
    const effectiveUser = contextUser ?? tracked?.ContextUser;
    const effectiveProvider = provider ?? tracked?.MetadataProvider;
    const stopPromise = (async (): Promise<boolean> => {
      try {
        return await this.bridgeOps.StopBridgeSession(sessionBridgeID, reason, effectiveUser, effectiveProvider);
      } catch (err) {
        LogError(`[LiveKitAgentRoomCoordinator] StopAgentRoomSession failed: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      } finally {
        // Drop this agent from its room roster and tracked handle map so no dead handles linger.
        this.cleanupSessionHandle(sessionBridgeID);
        this.stoppingBridges.delete(sessionBridgeID);
        if (matchedRoom) {
          void this.syncRegistrySessionDelta(matchedRoom.RoomName, -1, effectiveUser?.ID ?? null, undefined, effectiveUser, effectiveProvider);
        }
      }
    })();
    this.stoppingBridges.set(sessionBridgeID, stopPromise);
    return stopPromise;
  }

  /**
   * Self-terminates every active (and in-flight) agent session in a LiveKit room when the room closes
   * (for example, on a LiveKit `room_finished` webhook or host room-close notification). Routes through
   * {@link StopAllAgentsInRoom} using existing {@link BridgeDisconnectReason} paths (`'HostEnded'` by default)
   * without leaking active timers or bridge handles. Never throws.
   *
   * @param roomName The LiveKit room that closed.
   * @param reason Disconnect reason stamped on each bridge session. Default: `'HostEnded'`.
   * @param contextUser Optional acting user (falls back to each session's stored `ContextUser`).
   * @param provider Optional metadata provider (falls back to each session's stored `MetadataProvider`).
   * @returns The number of active agent sessions terminated.
   */
  public async HandleRoomClosed(
    roomName: string,
    reason: BridgeDisconnectReason = 'HostEnded',
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<number> {
    try {
      return await this.StopAllAgentsInRoom(roomName, reason, contextUser, provider);
    } catch (err) {
      LogError(`[LiveKitAgentRoomCoordinator] HandleRoomClosed failed for ${roomName}: ${err instanceof Error ? err.message : String(err)}`);
      return 0;
    }
  }

  private getHostInstanceID(): string {
    return `${os.hostname()}:${process.pid}`;
  }

  private findEntryForBridge(sessionBridgeID: string): { RoomName: string; BotIdentity?: string } | undefined {
    for (const [roomKey, roster] of this.roomRosters) {
      const entry = roster.find((e) => e.SessionBridgeID === sessionBridgeID);
      if (entry) {
        return { RoomName: entry.RoomName ?? roomKey, BotIdentity: entry.BotIdentity };
      }
    }
    return undefined;
  }

  private async syncRegistrySessionDelta(
    roomName: string,
    delta: number,
    ownerUserID: string | null,
    botIdentity?: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<void> {
    try {
      await LiveKitRoomRegistryService.Instance.AdjustSessionBridgeCount(
        roomName,
        this.getHostInstanceID(),
        delta,
        ownerUserID,
        contextUser,
        provider,
      );
      await this.PublishRoomTurnSnapshot(roomName, botIdentity, contextUser, provider);
    } catch {
      // Registry sync is best-effort inside coordinator unit tests running without a live database provider.
    }
  }

  /**
   * Ends the meeting for EVERYONE: stops every agent bot currently bridged into a room. This backs the Meet
   * UI's "End meeting for everyone" control, which ANY participant can trigger — including one who only
   * *joined* the room and therefore never tracked the bridge ids locally. The per-room roster is the
   * server-side source of truth, so the teardown works regardless of who originally started the agents.
   *
   * @param roomName The LiveKit room to tear down.
   * @param reason Why the sessions are stopping. Default: `'Explicit'`.
   * @param contextUser The acting user.
   * @param provider The metadata provider.
   * @returns The number of agent sessions asked to stop (0 when the room held no agents).
   */
  public async StopAllAgentsInRoom(
    roomName: string,
    reason: BridgeDisconnectReason = 'Explicit',
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<number> {
    const roomKey = roomName.trim().toLowerCase();
    this.cancelInFlightStarts(roomKey, reason);
    // Snapshot the bridge ids first — StopAgentRoomSession mutates the roster (removeFromRoster) as it runs.
    const bridgeIDs = (this.roomRosters.get(roomKey) ?? []).map((e) => e.SessionBridgeID);
    await Promise.all(bridgeIDs.map((id) => this.StopAgentRoomSession(id, reason, contextUser, provider)));
    if (this.roomTeardownHook) {
      try {
        await this.roomTeardownHook(roomName, contextUser, provider);
      } catch (err) {
        LogError(`[LiveKitAgentRoomCoordinator] roomTeardownHook failed for ${roomName}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return bridgeIDs.length;
  }

  private roomTeardownHook?: (roomName: string, contextUser?: UserInfo, provider?: IMetadataProvider) => Promise<void>;

  /** Registers an optional room teardown hook (e.g., for LiveKit SIP to hang up phone legs when a room is ended for everyone). */
  public SetRoomTeardownHook(hook: ((roomName: string, contextUser?: UserInfo, provider?: IMetadataProvider) => Promise<void>) | undefined): void {
    this.roomTeardownHook = hook;
  }

  /**
   * Looks up the room name associated with a session bridge ID if present in the coordinator's active rosters.
   *
   * @param sessionBridgeID The `MJ: AI Agent Session Bridges` row id.
   * @returns The room name, or `undefined` if not tracked in the active rosters.
   */
  public GetRoomForBridge(sessionBridgeID: string): string | undefined {
    for (const [roomKey, roster] of this.roomRosters) {
      if (roster.some((e) => e.SessionBridgeID === sessionBridgeID)) {
        return roomKey;
      }
    }
    return undefined;
  }

  /**
   * Returns the agent sessions currently active in the given room.
   */
  public GetAgentsInRoom(roomName: string): ReadonlyArray<RoomAgentEntry> {
    const roomKey = roomName.trim().toLowerCase();
    return this.roomRosters.get(roomKey) ?? [];
  }
}
