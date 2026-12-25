/**
 * @fileoverview Pure-TS L0 binding between LiveKit rooms and MemberJunction's RealtimeBridge
 * GraphQL surface (`GraphQLLiveKitClient` + `GraphQLMeetingClient` + `LoadMeetAgentCatalog`).
 *
 * Handles scoped client token minting (`join`), Realtime co-agent resolution & agent room
 * session startup (`agent`), multi-agent roster management, meeting/room teardown, cloud
 * recording egress controls, and turn-taking polling — with zero `@angular/*` and zero DOM.
 */

import { Metadata, type IMetadataProvider } from '@memberjunction/core';
import { UUIDMap, UUIDSet } from '@memberjunction/global';
import {
  GraphQLDataProvider,
  GraphQLLiveKitClient,
  GraphQLMeetingClient,
  type LiveKitAgentRoomSessionResult,
  type LiveKitAgentVisionResult,
  type LiveKitClientTokenResult,
  type LiveKitRecordingOptions,
  type LiveKitRecordingResult,
  type LiveKitRecordingStorageStatus,
  type LiveKitRoomAgentInfo,
  type LiveKitRoomTurnStateResult,
  type MintLiveKitClientTokenInput,
  type RealtimeModelVoices,
  type StartLiveKitAgentRoomSessionInput,
} from '@memberjunction/graphql-dataprovider';
import {
  DEFAULT_MEET_AGENT_BEHAVIOR_MODE,
  MapMeetAgentBehaviorToTurnSettings,
  type MeetAgentBehaviorMode,
} from '@memberjunction/livekit-room-core';
import { LoadMeetAgentCatalog, type MeetAgentCatalog } from './meet-agent-catalog.js';
import { TURN_POLL_DEFAULT_INTERVAL_MS, TurnStatePoller } from './turn-state-poller.js';
import type { TurnAddressingChoice, TurnModeChoice } from './turn-taking-options.js';

/** `MJ: User Settings` keys for meeting room layout preferences. */
export const LIVEKIT_PLACEMENT_PREF_KEY = 'mj.livekit.placement.v1';
export const LIVEKIT_PIP_PREF_KEY = 'mj.livekit.pip.v1';
export const LIVEKIT_SELF_VIEW_HIDDEN_PREF_KEY = 'mj.livekit.selfView.hidden.v1';

/** Separate `MJ: User Settings` keys for preview room layout preferences. */
export const LIVEKIT_PREVIEW_PLACEMENT_PREF_KEY = 'mj.livekit.preview.placement.v1';
export const LIVEKIT_PREVIEW_PIP_PREF_KEY = 'mj.livekit.preview.pip.v1';
export const LIVEKIT_PREVIEW_SELF_VIEW_HIDDEN_PREF_KEY = 'mj.livekit.preview.selfView.hidden.v1';

/** Connection mode for an MJ LiveKit room session. */
export type MJLiveKitConnectionMode = 'agent' | 'join' | 'preview';

/** Error surfaced when no active Realtime co-agent exists to voice a room agent. */
export const MJ_LIVEKIT_NO_CO_AGENT_MESSAGE =
  'No active Realtime agent is configured, so no AI agent can join the room. Create a Realtime-type AI Agent (e.g. "Realtime Co-Agent") and try again.';

/** Placeholder coordinates used when opening a server-free local preview room. */
export const MJ_LIVEKIT_PREVIEW_SERVER_URL = 'preview://local';
export const MJ_LIVEKIT_PREVIEW_TOKEN = 'preview';

/** Default client-side timeout for RealtimeBridge token mint / agent start requests (25s). */
export const MJ_LIVEKIT_DEFAULT_CONNECT_TIMEOUT_MS = 25_000; // 25s ceiling so hung bridge starts surface a retryable error

/** Default timeout error message when `ConnectTimeoutMs` expires. */
export const MJ_LIVEKIT_CONNECT_TIMEOUT_MESSAGE =
  'The connection is taking too long — the agent could not join the room. ' +
  'Check that the LiveKit server is running and reachable, then try again.';

/** Emitted when an agent room session has been started server-side. */
export interface MJLiveKitSessionStartedEvent {
  SessionBridgeID: string;
  RoomName: string;
}

/** One AI agent bot bridged into a LiveKit room. */
export interface AgentInRoom {
  SessionBridgeID: string;
  TargetAgentID: string | null;
  Name: string;
  BotIdentity?: string | null;
  Removing?: boolean;
  BehaviorMode?: MeetAgentBehaviorMode;
}

/** Structural subset of `GraphQLLiveKitClient` for testability without network transport. */
export interface MJLiveKitClientLike {
  MintClientToken(input: MintLiveKitClientTokenInput): Promise<LiveKitClientTokenResult>;
  StartAgentRoomSession(input: StartLiveKitAgentRoomSessionInput): Promise<LiveKitAgentRoomSessionResult>;
  StopAgentRoomSession(sessionBridgeID: string): Promise<boolean>;
  EndRoom(roomName: string): Promise<boolean>;
  GetRoomAgents(roomName: string): Promise<LiveKitRoomAgentInfo[]>;
  GetRoomTurnState(roomName: string): Promise<LiveKitRoomTurnStateResult>;
  GetRealtimeModelVoices(): Promise<RealtimeModelVoices[]>;
  GetRecordingStorageStatus(): Promise<LiveKitRecordingStorageStatus>;
  StartRecording(roomName: string, layout?: string, options?: LiveKitRecordingOptions): Promise<LiveKitRecordingResult>;
  PauseRecording(roomName: string, egressID?: string): Promise<LiveKitRecordingResult>;
  ResumeRecording(roomName: string, layout?: string, options?: LiveKitRecordingOptions): Promise<LiveKitRecordingResult>;
  StopRecording(egressID: string): Promise<LiveKitRecordingResult>;
  SetAgentVision(roomName: string, allow: boolean): Promise<LiveKitAgentVisionResult>;
}

/** Structural subset of `GraphQLMeetingClient` used by meeting teardown & active recording lookup. */
export interface MJMeetingClientLike {
  EndMeeting(meetingID: string): Promise<{ Success: boolean; ErrorMessage?: string }>;
  MeetingRecordingSegments(meetingID: string): Promise<Array<{ Status?: string | null; EgressID?: string | null }>>;
}

/** Options configuring {@link MJLiveKitSessionBinding}. */
export interface MJLiveKitSessionBindingOptions {
  /** Provider used to construct default GraphQL clients and load the agent catalog. */
  Provider?: IMetadataProvider | null;
  /** Optional explicit `GraphQLLiveKitClient` (or fake in unit tests). */
  LiveKitClient?: MJLiveKitClientLike;
  /** Optional explicit `GraphQLMeetingClient` (or fake in unit tests). */
  MeetingClient?: MJMeetingClientLike;
  /** Optional override for resolving the Realtime co-agent ID when `AgentID` is omitted. */
  CoAgentResolver?: () => Promise<string | null>;
  /** Optional override for loading the active Meet agent catalog for a provider. */
  CatalogLoader?: (provider: IMetadataProvider | null) => Promise<MeetAgentCatalog>;
}

/** Input for {@link MJLiveKitSessionBinding.ResolveConnection}. */
export interface MJLiveKitStartSessionRequest {
  Mode: MJLiveKitConnectionMode;
  RoomName?: string | null;
  DisplayName?: string | null;
  PreMintedServerUrl?: string | null;
  PreMintedToken?: string | null;
  E2EEEnabled?: boolean;
  /** Explicit Realtime co-agent ID; resolved via `LoadMeetAgentCatalog` when omitted in `'agent'` mode. */
  AgentID?: string | null;
  AgentName?: string | null;
  TargetAgentID?: string | null;
  RealtimeModelID?: string | null;
  RealtimeVoice?: string | null;
  PreferredAvatarId?: string | null;
  TurnMode?: TurnModeChoice | null;
  TurnAddressing?: TurnAddressingChoice | null;
  BehaviorMode?: MeetAgentBehaviorMode;
  EnableHandoff?: boolean;
  ConnectTimeoutMs?: number;
  /** Optional existing `MJ: Conversations` ID to bind context and persist finalized bridge transcripts into. */
  ConversationID?: string | null;
  /** Opt-in flag indicating this client handles server-originated `mj.callControl` data packets. */
  EnableCallControl?: boolean;
}

/** Outcome of {@link MJLiveKitSessionBinding.ResolveConnection}. */
export interface MJLiveKitResolvedConnection {
  Success: boolean;
  ErrorMessage?: string;
  Mode: MJLiveKitConnectionMode;
  ServerUrl: string;
  Token: string;
  RoomName: string | null;
  DisplayName: string | null;
  Identity?: string;
  SessionStarted?: MJLiveKitSessionStartedEvent;
  InitialAgent?: AgentInRoom;
  UsedPreMinted?: boolean;
}

/** Input for {@link MJLiveKitSessionBinding.AddAgentToRoom}. */
export interface MJLiveKitAddAgentRequest {
  RoomName: string;
  AgentID?: string | null;
  TargetAgentID?: string | null;
  TargetAgentName?: string | null;
  RealtimeModelID?: string | null;
  RealtimeVoice?: string | null;
  PreferredAvatarId?: string | null;
  BehaviorMode?: MeetAgentBehaviorMode;
  TurnMode?: TurnModeChoice | null;
  TurnAddressing?: TurnAddressingChoice | null;
}

/** Outcome of {@link MJLiveKitSessionBinding.AddAgentToRoom}. */
export interface MJLiveKitAddAgentResult {
  Success: boolean;
  ErrorMessage?: string;
  Agent?: AgentInRoom;
  SessionBridgeID?: string;
}

/** Input for {@link MJLiveKitSessionBinding.EndMeetingOrRoom}. */
export interface MJLiveKitEndMeetingRequest {
  MeetingID?: string | null;
  RoomName?: string | null;
}

/** Outcome of {@link MJLiveKitSessionBinding.ResolveActiveRecordingEgressId}. */
export interface ActiveRecordingEgressLookup {
  Resolved: boolean;
  EgressID: string | null;
  ErrorMessage?: string;
}

/** Whether a LiveKit participant identity is an AI agent bot's (`agent-…`). */
export function IsAgentParticipantIdentity(identity: string | null | undefined): boolean {
  return (identity ?? '').trim().toLowerCase().startsWith('agent-');
}

/**
 * Merges the server's list of agents in a room ({@link GraphQLLiveKitClient.GetRoomAgents}) into the local roster.
 * Server rows add agents this client did not start and fill in bot identities; local rows preserve in-flight
 * `Removing` state, known target IDs, and real names.
 */
export function MergeAgentsInRoom(local: readonly AgentInRoom[], listed: readonly LiveKitRoomAgentInfo[]): AgentInRoom[] {
  const merged: AgentInRoom[] = local.map((a) => ({ ...a }));
  const byBridge = new UUIDMap<AgentInRoom>();
  for (const a of merged) {
    byBridge.Set(a.SessionBridgeID, a);
  }
  for (const row of listed) {
    const existing = byBridge.Get(row.SessionBridgeID);
    if (existing) {
      existing.BotIdentity = row.BotIdentity || existing.BotIdentity || null;
      existing.TargetAgentID = existing.TargetAgentID ?? row.TargetAgentID ?? null;
      if (!existing.Name || existing.Name === 'Agent') {
        existing.Name = row.Name || existing.Name;
      }
    } else {
      const added: AgentInRoom = {
        SessionBridgeID: row.SessionBridgeID,
        TargetAgentID: row.TargetAgentID ?? null,
        Name: row.Name || 'Agent',
        BotIdentity: row.BotIdentity || null,
      };
      merged.push(added);
      byBridge.Set(added.SessionBridgeID, added);
    }
  }
  return merged;
}

/**
 * Races `op` against a timeout in milliseconds; a non-positive `timeoutMs` disables the timeout.
 */
export function RaceWithTimeout<T>(
  op: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string = MJ_LIVEKIT_CONNECT_TIMEOUT_MESSAGE,
): Promise<T> {
  if (!timeoutMs || timeoutMs <= 0) {
    return op;
  }
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
    op.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Pure-TS L0 session & GraphQL binding between LiveKit rooms and MemberJunction's `RealtimeBridge`.
 * Consumable from Angular (`@memberjunction/ng-mj-livekit-room`), React Native (`MobileApp`),
 * Electron (`DesktopApp`), and Node/Vitest without DOM or Angular dependencies.
 */
export class MJLiveKitSessionBinding {
  private readonly provider: IMetadataProvider | null;
  private readonly explicitLiveKitClient?: MJLiveKitClientLike;
  private readonly explicitMeetingClient?: MJMeetingClientLike;
  private readonly explicitCoAgentResolver?: () => Promise<string | null>;
  private readonly explicitCatalogLoader?: (provider: IMetadataProvider | null) => Promise<MeetAgentCatalog>;
  private cachedCatalog: MeetAgentCatalog | null = null;
  private catalogLoadInFlight: Promise<MeetAgentCatalog> | null = null;
  private catalogGeneration = 0;

  constructor(options: MJLiveKitSessionBindingOptions = {}) {
    this.provider = options.Provider ?? null;
    this.explicitLiveKitClient = options.LiveKitClient;
    this.explicitMeetingClient = options.MeetingClient;
    this.explicitCoAgentResolver = options.CoAgentResolver;
    this.explicitCatalogLoader = options.CatalogLoader;
  }

  /** Lazily loads and caches the active Realtime co-agent & callable target catalog for the provider. */
  public EnsureAgentCatalog(): Promise<MeetAgentCatalog> {
    if (this.cachedCatalog) {
      return Promise.resolve(this.cachedCatalog);
    }
    if (this.catalogLoadInFlight) {
      return this.catalogLoadInFlight;
    }
    const effectiveProvider = this.resolveMetadataProvider();
    if (!this.explicitCatalogLoader && !effectiveProvider) {
      return Promise.resolve({ CoAgentID: null, Targets: [] });
    }
    const generation = this.catalogGeneration;
    let settled = false;
    let inFlight: Promise<MeetAgentCatalog> | null = null;
    inFlight = this.runCatalogLoad(effectiveProvider, generation, () => {
      settled = true;
      if (this.catalogLoadInFlight === inFlight) {
        this.catalogLoadInFlight = null;
      }
    });
    if (!settled) {
      this.catalogLoadInFlight = inFlight;
    }
    return inFlight;
  }

  private async runCatalogLoad(
    effectiveProvider: IMetadataProvider | null,
    generation: number,
    onSettled: () => void,
  ): Promise<MeetAgentCatalog> {
    try {
      const catalog = this.explicitCatalogLoader
        ? await this.explicitCatalogLoader(effectiveProvider)
        : effectiveProvider
          ? await LoadMeetAgentCatalog(effectiveProvider)
          : { CoAgentID: null, Targets: [] };
      if (this.catalogGeneration === generation) {
        this.cachedCatalog = catalog;
      }
      return catalog;
    } finally {
      onSettled();
    }
  }

  /** Clears the cached agent catalog so the next lookup refreshes from `AIEngineBase`. */
  public ResetAgentCatalogCache(): void {
    this.catalogGeneration++;
    this.cachedCatalog = null;
    this.catalogLoadInFlight = null;
  }

  /** Resolves the Realtime co-agent ID (explicit override first, else `EnsureAgentCatalog().CoAgentID`). */
  public async ResolveCoAgentID(explicitAgentID?: string | null): Promise<string | null> {
    if (explicitAgentID && explicitAgentID.trim()) {
      return explicitAgentID.trim();
    }
    if (this.explicitCoAgentResolver) {
      return this.explicitCoAgentResolver();
    }
    return (await this.EnsureAgentCatalog()).CoAgentID;
  }

  /**
   * Resolves connection coordinates for `'preview'`, `'join'`, or `'agent'` mode (or pre-minted credentials),
   * minting a scoped LiveKit token or starting an agent room session via `RealtimeBridge` with timeout protection.
   */
  public async ResolveConnection(request: MJLiveKitStartSessionRequest): Promise<MJLiveKitResolvedConnection> {
    if (request.Mode === 'preview') {
      return {
        Success: true,
        Mode: 'preview',
        ServerUrl: MJ_LIVEKIT_PREVIEW_SERVER_URL,
        Token: MJ_LIVEKIT_PREVIEW_TOKEN,
        RoomName: request.RoomName ?? null,
        DisplayName: request.DisplayName ?? this.resolveMetadataProvider()?.CurrentUser?.Name ?? null,
      };
    }

    if (request.PreMintedServerUrl && request.PreMintedToken) {
      return {
        Success: true,
        Mode: request.Mode,
        ServerUrl: request.PreMintedServerUrl,
        Token: request.PreMintedToken,
        RoomName: request.RoomName ?? null,
        DisplayName: request.DisplayName ?? null,
        UsedPreMinted: true,
      };
    }

    const timeoutMs = request.ConnectTimeoutMs ?? MJ_LIVEKIT_DEFAULT_CONNECT_TIMEOUT_MS;
    const op = request.Mode === 'agent'
      ? this.startAgentSessionInternal(request)
      : this.joinRoomInternal(request);

    try {
      return await RaceWithTimeout(op, timeoutMs);
    } catch (err) {
      return {
        Success: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
        Mode: request.Mode,
        ServerUrl: '',
        Token: '',
        RoomName: request.RoomName ?? null,
        DisplayName: request.DisplayName ?? null,
      };
    }
  }

  /** Mints a scoped client LiveKit token directly via `RealtimeBridge`. */
  public MintClientToken(input: MintLiveKitClientTokenInput): Promise<LiveKitClientTokenResult> {
    return this.getLiveKitClient().MintClientToken(input);
  }

  /** Starts an additional AI agent in an existing room and returns the resulting {@link AgentInRoom} entry. */
  public async AddAgentToRoom(request: MJLiveKitAddAgentRequest): Promise<MJLiveKitAddAgentResult> {
    const coAgentID = await this.ResolveCoAgentID(request.AgentID);
    if (!coAgentID) {
      return { Success: false, ErrorMessage: MJ_LIVEKIT_NO_CO_AGENT_MESSAGE };
    }

    const behaviorMode = request.BehaviorMode ?? DEFAULT_MEET_AGENT_BEHAVIOR_MODE;
    const behavior = MapMeetAgentBehaviorToTurnSettings(behaviorMode);
    const result = await this.getLiveKitClient().StartAgentRoomSession({
      AgentID: coAgentID,
      AgentName: request.TargetAgentName ?? undefined,
      TargetAgentID: request.TargetAgentID ?? undefined,
      RealtimeModelID: request.RealtimeModelID ?? undefined,
      RealtimeVoice: request.RealtimeVoice ?? undefined,
      PreferredAvatarId: request.PreferredAvatarId ?? undefined,
      RoomName: request.RoomName,
      TurnMode: request.TurnMode ?? behavior.TurnMode,
      TurnAddressing: request.TurnAddressing ?? behavior.TurnAddressing,
    });

    if (!result.Success) {
      return { Success: false, ErrorMessage: result.ErrorMessage ?? 'Failed to add the agent.' };
    }

    return {
      Success: true,
      SessionBridgeID: result.SessionBridgeID,
      Agent: {
        SessionBridgeID: result.SessionBridgeID,
        TargetAgentID: request.TargetAgentID ?? null,
        Name: request.TargetAgentName ?? 'Agent',
        BotIdentity: result.AgentIdentity?.trim() || null,
        BehaviorMode: behaviorMode,
      },
    };
  }

  /** Stops one agent bot bridged into a room by its `SessionBridgeID`. */
  public StopAgentSession(sessionBridgeID: string): Promise<boolean> {
    return this.getLiveKitClient().StopAgentRoomSession(sessionBridgeID);
  }

  /** Lists AI agents currently in `roomName`, optionally excluding locally-removed bridge IDs. */
  public async GetRoomAgents(roomName: string, excludedBridgeIds?: UUIDSet): Promise<LiveKitRoomAgentInfo[]> {
    const listed = await this.getLiveKitClient().GetRoomAgents(roomName);
    if (!excludedBridgeIds) {
      return listed;
    }
    return listed.filter((row) => !excludedBridgeIds.Has(row.SessionBridgeID));
  }

  /**
   * Ends a scheduled meeting (`EndMeeting`) or bare room (`EndRoom`) on the server.
   * When `EndMeeting` refuses, still stops room agents via `EndRoom` before throwing so agents never strand.
   */
  public async EndMeetingOrRoom(request: MJLiveKitEndMeetingRequest): Promise<void> {
    if (request.MeetingID) {
      const result = await this.getMeetingClient().EndMeeting(request.MeetingID);
      if (result.Success) {
        return;
      }
      if (request.RoomName) {
        await this.getLiveKitClient().EndRoom(request.RoomName);
      }
      throw new Error(result.ErrorMessage || 'the server did not say why');
    }
    if (request.RoomName && !(await this.getLiveKitClient().EndRoom(request.RoomName))) {
      throw new Error('the server could not stop the agents in the room');
    }
  }

  /** Fetches active Realtime models and supported voices for model/voice pickers. */
  public GetRealtimeModelVoices(): Promise<RealtimeModelVoices[]> {
    return this.getLiveKitClient().GetRealtimeModelVoices();
  }

  /** Queries cloud recording storage readiness from the server. */
  public GetRecordingStorageStatus(): Promise<LiveKitRecordingStorageStatus> {
    return this.getLiveKitClient().GetRecordingStorageStatus();
  }

  /** Starts room egress recording. */
  public StartRecording(
    roomName: string,
    layout?: string,
    options?: LiveKitRecordingOptions,
  ): Promise<LiveKitRecordingResult> {
    return this.getLiveKitClient().StartRecording(roomName, layout, options);
  }

  /** Pauses active room recording. */
  public PauseRecording(roomName: string, egressID?: string): Promise<LiveKitRecordingResult> {
    return this.getLiveKitClient().PauseRecording(roomName, egressID);
  }

  /** Resumes paused room recording. */
  public ResumeRecording(
    roomName: string,
    layout?: string,
    options?: LiveKitRecordingOptions,
  ): Promise<LiveKitRecordingResult> {
    return this.getLiveKitClient().ResumeRecording(roomName, layout, options);
  }

  /** Stops an active room recording egress by ID. */
  public StopRecording(egressID: string): Promise<LiveKitRecordingResult> {
    return this.getLiveKitClient().StopRecording(egressID);
  }

  /** Resolves the currently-recording egress ID for `meetingID`, if any. */
  public async ResolveActiveRecordingEgressId(meetingID: string | null | undefined): Promise<ActiveRecordingEgressLookup> {
    if (!meetingID) {
      return { Resolved: false, EgressID: null };
    }
    try {
      const segments = await this.getMeetingClient().MeetingRecordingSegments(meetingID);
      const active = segments.filter((seg) => seg.Status === 'Recording' && seg.EgressID);
      return { Resolved: true, EgressID: active.length ? (active[active.length - 1].EgressID ?? null) : null };
    } catch (err) {
      return {
        Resolved: false,
        EgressID: null,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Updates whether agents in `roomName` may see the local user's camera/shared screen. */
  public SetAgentVision(roomName: string, allow: boolean): Promise<LiveKitAgentVisionResult> {
    return this.getLiveKitClient().SetAgentVision(roomName, allow);
  }

  /** Creates a {@link TurnStatePoller} bound to this session's `GetRoomTurnState` query. */
  public CreateTurnStatePoller(intervalMs: number = TURN_POLL_DEFAULT_INTERVAL_MS): TurnStatePoller {
    const client = this.getLiveKitClient();
    return new TurnStatePoller((room) => client.GetRoomTurnState(room), intervalMs);
  }

  private async startAgentSessionInternal(request: MJLiveKitStartSessionRequest): Promise<MJLiveKitResolvedConnection> {
    const coAgentID = await this.ResolveCoAgentID(request.AgentID);
    if (!coAgentID) {
      return {
        Success: false,
        ErrorMessage: MJ_LIVEKIT_NO_CO_AGENT_MESSAGE,
        Mode: 'agent',
        ServerUrl: '',
        Token: '',
        RoomName: request.RoomName ?? null,
        DisplayName: request.DisplayName ?? null,
      };
    }

    const result = await this.getLiveKitClient().StartAgentRoomSession({
      AgentID: coAgentID,
      AgentName: request.AgentName ?? undefined,
      TargetAgentID: request.TargetAgentID ?? undefined,
      RealtimeModelID: request.RealtimeModelID ?? undefined,
      RealtimeVoice: request.RealtimeVoice ?? undefined,
      PreferredAvatarId: request.PreferredAvatarId ?? undefined,
      RoomName: request.RoomName ?? undefined,
      TurnMode: request.TurnMode ?? undefined,
      TurnAddressing: request.TurnAddressing ?? undefined,
      EnableHandoff: request.EnableHandoff || undefined,
      ConversationID: request.ConversationID?.trim() || undefined,
      EnableCallControl: request.EnableCallControl || undefined,
    });

    if (!result.Success) {
      return {
        Success: false,
        ErrorMessage: result.ErrorMessage ?? 'Failed to start the agent session.',
        Mode: 'agent',
        ServerUrl: '',
        Token: '',
        RoomName: request.RoomName ?? null,
        DisplayName: request.DisplayName ?? null,
      };
    }

    const initialAgent: AgentInRoom = {
      SessionBridgeID: result.SessionBridgeID,
      TargetAgentID: request.TargetAgentID ?? null,
      Name: request.AgentName ?? 'Agent',
      BotIdentity: result.AgentIdentity?.trim() || null,
      BehaviorMode: request.BehaviorMode,
    };

    return {
      Success: true,
      Mode: 'agent',
      ServerUrl: result.ServerUrl,
      Token: result.ClientToken,
      RoomName: result.RoomName,
      DisplayName: request.DisplayName ?? null,
      Identity: result.Identity,
      SessionStarted: { SessionBridgeID: result.SessionBridgeID, RoomName: result.RoomName },
      InitialAgent: initialAgent,
    };
  }

  private async joinRoomInternal(request: MJLiveKitStartSessionRequest): Promise<MJLiveKitResolvedConnection> {
    if (!request.RoomName) {
      return {
        Success: false,
        ErrorMessage: 'RoomName is required when Mode is "join".',
        Mode: 'join',
        ServerUrl: '',
        Token: '',
        RoomName: null,
        DisplayName: request.DisplayName ?? null,
      };
    }

    const result = await this.getLiveKitClient().MintClientToken({
      RoomName: request.RoomName,
      DisplayName: request.DisplayName ?? undefined,
      ...(request.E2EEEnabled ? { E2EEEnabled: true } : {}),
    });

    if (!result.Success) {
      return {
        Success: false,
        ErrorMessage: result.ErrorMessage ?? 'Failed to obtain a room token.',
        Mode: 'join',
        ServerUrl: '',
        Token: '',
        RoomName: request.RoomName,
        DisplayName: request.DisplayName ?? null,
      };
    }

    return {
      Success: true,
      Mode: 'join',
      ServerUrl: result.ServerUrl,
      Token: result.Token,
      RoomName: request.RoomName,
      DisplayName: request.DisplayName ?? null,
      Identity: result.Identity,
    };
  }

  private getLiveKitClient(): MJLiveKitClientLike {
    if (this.explicitLiveKitClient) {
      return this.explicitLiveKitClient;
    }
    return new GraphQLLiveKitClient(this.requireGraphQLProvider());
  }

  private getMeetingClient(): MJMeetingClientLike {
    if (this.explicitMeetingClient) {
      return this.explicitMeetingClient;
    }
    return new GraphQLMeetingClient(this.requireGraphQLProvider());
  }

  private resolveMetadataProvider(): IMetadataProvider | null {
    return this.provider ?? Metadata.Provider ?? null;
  }

  private requireGraphQLProvider(): GraphQLDataProvider {
    const effectiveProvider = this.resolveMetadataProvider();
    if (effectiveProvider instanceof GraphQLDataProvider) {
      return effectiveProvider;
    }
    if (effectiveProvider && 'ExecuteGQL' in effectiveProvider) {
      return effectiveProvider as unknown as GraphQLDataProvider;
    }
    return GraphQLDataProvider.Instance;
  }
}
