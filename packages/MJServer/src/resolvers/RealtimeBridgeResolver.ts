import { Resolver, Mutation, Query, Arg, Ctx, ObjectType, InputType, Field } from 'type-graphql';
import { randomUUID } from 'crypto';
import { LogError, LogStatusEx, UserInfo, IMetadataProvider, RunView } from '@memberjunction/core';
import { EscapeSQLString, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { AgentParticipantIdentity, type ChatMessage, type RealtimeToolDefinition } from '@memberjunction/ai';
import {
  IsValidCallControlAction,
  LIVEKIT_CALL_CONTROL_TOPIC,
  type LiveKitCallControlAction,
} from '@memberjunction/livekit-room-core';
import { UserCache } from '@memberjunction/generic-database-provider';
import type { TurnAddressingMode } from '@memberjunction/ai-bridge-base';
import {
  E2EERecordingUnsupportedError,
  E2EE_RECORDING_UNSUPPORTED,
  LiveKitTokenService,
  LiveKitAgentRoomCoordinator,
  LiveKitEgressService,
  LiveKitParticipantService,
  LiveKitRoomRegistryService,
  LiveKitUserIdentity,
  NormalizeRecordingMode,
  RoomHandoffEngine,
  type AgentRoomHostOptions,
  type AgentRoomSession,
  type MeetingRecordingMode,
  type ParticipantUpdateResult,
  type StartAgentRoomSessionParams,
} from '@memberjunction/livekit-room-server';
import { AppContext } from '../types.js';
import { ResolverBase } from '../generic/ResolverBase.js';
import { RefuseScopeLimitedPrincipals } from '../auth/scopeLimitedAccess.js';
import { GetReadWriteProvider } from '../util.js';
import { CreateBridgeRealtimeSession, CreateBridgeSessionTranscriptSink, FinalizeBridgeCoAgentRuns, GetRealtimeModelVoices, CreateBridgeRoomTranscriptSink, RealtimeTurnModeratorDecision, GetBridgeRealtimeRuntime, type ConversationArtifactSummary } from '@memberjunction/ai-agents';
import { AIBridgeEngine } from '@memberjunction/ai-bridge-server';
import { SessionManager } from '../agentSessions/SessionManager.js';
import { NotificationEngine } from '@memberjunction/notifications';
import { RegisterMeetingRecordingFile } from './meetingRecordingRegistration.js';
import {
  GetMeetingRecordingStorageStatus,
  PauseMeetingRoomRecording,
  ResumeMeetingRoomRecording,
  StartMeetingRoomRecording,
} from './meetingRecordingStorage.js';
import { WriteAgentVisionConsentAudit } from './agentVisionConsentAudit.js';
import { RoomAuthorizationService, type RoomAuthorizationResult } from '@memberjunction/livekit-room-server';
import { IsUserHostOrCoHost, LoadMeetingEntity } from './meetings/meetingHelpers.js';
import { LoadRealtimeConversationHistoryAndArtifacts } from './realtimeConversationContext.js';

import { MJAIAgentSessionBridgeEntity, MJConversationEntity } from '@memberjunction/core-entities';

/**
 * Binds the agent realtime-session factory onto the LiveKit room coordinator's model-session creation seam.
 * Module-load side effect — it runs when MJServer builds its GraphQL schema (which imports this resolver),
 * so `StartLiveKitAgentRoomSession` can open a real model session. `@memberjunction/server` is the natural
 * home for the binding: it is the one package that depends on BOTH `@memberjunction/ai-agents` (the factory)
 * and `@memberjunction/livekit-room-server` (the coordinator), keeping each of those decoupled from the
 * other. Idempotent (latest-wins).
 */
LiveKitAgentRoomCoordinator.Instance.SetSessionFactory(CreateBridgeRealtimeSession);

/** L0 session-lifecycle tool definitions exposed to opt-in bridged voice sessions. */
const BRIDGED_CALL_CONTROL_TOOLS: RealtimeToolDefinition[] = [
  {
    Name: 'EndVoiceCall',
    Description:
      'End and hang up the active voice call cleanly. Call EndVoiceCall first, then say a brief goodbye — ' +
      'the call will disconnect automatically once you finish speaking. ' +
      'Only invoke when the user explicitly asks to end or hang up the audio call.',
    ParametersSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    Name: 'StopScreenShare',
    Description: 'Stop sharing the user’s screen when the user asks or the screen-sharing task is finished.',
    ParametersSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    Name: 'StopCamera',
    Description: 'Turn off the user’s camera when the user asks or the camera task is finished.',
    ParametersSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

/**
 * Fallback delay (ms) before server-side bridge teardown after sending an EndVoiceCall control signal.
 * Exceeds the client's bounded goodbye playout wait (4,500 ms + 350 ms audio tail) so a connected client
 * finishes playing the goodbye and disconnects first, while guaranteeing cleanup if the client drops.
 */
const BRIDGED_END_CALL_DRAIN_MS = 5_000;

/**
 * WeakMap tracking per-model-session local tool handlers so installing turn-taking tools
 * (`SetTurnToolBinder`) composes with host call-control tools instead of clobbering them.
 */
const composedLocalToolHandlers = new WeakMap<
  object,
  {
    CallControl?: { Handles(name: string): boolean; Execute(call: { ToolName: string; Arguments: string }): Promise<string> };
    TurnTaking?: { Handles(name: string): boolean; Execute(call: { ToolName: string; Arguments: string }): Promise<string> };
  }
>();

function installComposedLocalToolHandler(session: object, runtime: ReturnType<typeof GetBridgeRealtimeRuntime>): void {
  if (!runtime) {
    return;
  }
  const entry = composedLocalToolHandlers.get(session);
  if (!entry) {
    return;
  }
  const { CallControl, TurnTaking } = entry;
  if (CallControl && !TurnTaking) {
    runtime.SetLocalToolHandler(CallControl);
    return;
  }
  if (TurnTaking && !CallControl) {
    runtime.SetLocalToolHandler(TurnTaking);
    return;
  }
  runtime.SetLocalToolHandler({
    Handles: (toolName: string) => Boolean(CallControl?.Handles(toolName) || TurnTaking?.Handles(toolName)),
    Execute: async (call) => {
      if (CallControl?.Handles(call.ToolName)) {
        return CallControl.Execute(call);
      }
      if (TurnTaking?.Handles(call.ToolName)) {
        return TurnTaking.Execute(call);
      }
      return JSON.stringify({ success: false, error: `Unknown local tool '${call.ToolName}'.` });
    },
  });
}

/**
 * Binds the turn-taking tool handler seam (same module-load rationale as the factory above). A full-duplex model
 * in a shared room calls `i_am_addressed` / `yield_turn`; the bridge engine owns what those mean, and this installs
 * the engine's handler as the model session runtime's local tool handler (`@memberjunction/ai-agents`),
 * composing with any host call-control handler already bound on the same session.
 */
LiveKitAgentRoomCoordinator.Instance.SetTurnToolBinder((session, handler) => {
  const runtime = GetBridgeRealtimeRuntime(session);
  if (!runtime) {
    LogError('[RealtimeBridge] the model session has no bridge runtime; i_am_addressed / yield_turn will not execute for it.');
    return;
  }
  const existing = composedLocalToolHandlers.get(session) ?? {};
  existing.TurnTaking = handler;
  composedLocalToolHandlers.set(session, existing);
  installComposedLocalToolHandler(session, runtime);
});

/**
 * Binds whether an agent watches meetings (same module-load rationale as the factory above). The coordinator asks per
 * model session; the answer is the agent's `realtime.video.watchMeetings` setting, which the session runtime read from
 * its effective configuration (`@memberjunction/ai-agents`). The coordinator also requires a model that takes video.
 */
LiveKitAgentRoomCoordinator.Instance.SetAgentVisionResolver((session) => GetBridgeRealtimeRuntime(session)?.WatchesMeetingVideo === true);

/**
 * Binds how a failed agent start is recorded on the agent's co-agent run (same module-load rationale as the factory
 * above). The coordinator closes the model session of a start that fails before the bridge engine takes it; that close
 * alone finalizes the run as Completed, so the coordinator first has the session's runtime finalize it as Failed, with the
 * start's error.
 */
LiveKitAgentRoomCoordinator.Instance.SetFailedStartRecorder(async (session, error) => {
  await GetBridgeRealtimeRuntime(session)?.Finalize(false, error);
});

/**
 * Binds the co-agent run finalizer onto the bridge engine (same module-load rationale as the factory above).
 * Lets the engine finalize a session's dangling co-agent observability run when it reaps a bridge WITHOUT a
 * live in-memory session (a prior-boot orphan / cross-host reap) — the one teardown path the agent layer's
 * `Close()`-wrapped finalizer can't reach. Idempotent for clean same-process teardowns.
 */
AIBridgeEngine.Instance.SetSessionRunFinalizer(FinalizeBridgeCoAgentRuns);

/**
 * Binds the unified room-transcript sink onto the bridge engine (same module-load rationale). The engine
 * elects one scribe per LiveKit room and feeds its final transcript lines here; the sink persists them as a
 * single `MJ: Conversations` of `Type='Meeting Room'`, scoped `Application` so it stays OUT of the normal
 * chat list (it surfaces in the Meet app's own view), with one `MJ: Conversation Detail` per utterance. The
 * "Meeting Room"/scope choices live HERE (the Meet composition layer), keeping the engine generic.
 */
AIBridgeEngine.Instance.SetTranscriptSink(
  CreateBridgeRoomTranscriptSink({ ConversationType: 'Meeting Room', ApplicationScope: 'Application', ApplicationName: 'Meet' }),
);

/**
 * Binds the room **turn moderator** onto the bridge engine — **OPT-IN, off by default**. When
 * `MJ_REALTIME_MODERATOR_MODE=on`, a multi-agent room routes each turn through a fast LLM prompt that decides
 * who speaks (see `RealtimeTurnModerator` in `@memberjunction/ai-agents`). By default it's OFF: agents run in
 * plain auto-response, hear everything, and self-moderate (no STT-driven router in the loop) — the
 * coordinator likewise skips meeting mode when the flag is off, so the two stay consistent. We keep the
 * moderator wired-but-toggleable for controlled scenarios (webinars, large rooms, weaker models).
 */
if (process.env.MJ_REALTIME_MODERATOR_MODE === 'on') {
  AIBridgeEngine.Instance.SetTurnModerator(RealtimeTurnModeratorDecision);
  console.log('[RealtimeBridge] turn MODERATOR mode is ON (MJ_REALTIME_MODERATOR_MODE=on) — multi-agent rooms use the LLM router.');
} else {
  // Default mode — only surface this at startup when verbose (MJ_VERBOSE) is on; it's the expected state and otherwise just noise.
  LogStatusEx({ message: '[RealtimeBridge] turn moderator mode is OFF (default) — multi-agent rooms run free-for-all: all agents auto-respond + hear everything.', verboseOnly: true });
}

/**
 * GraphQL surface for the MJ-native LiveKit room: mints scoped client access tokens and starts an
 * agent's presence in a room. The thin resolver delegates to `@memberjunction/livekit-room-server`
 * (token service + session-start coordinator) per the Transport-Layer Architecture — no LiveKit logic
 * lives here.
 *
 * `MintLiveKitClientToken` is fully functional given LiveKit credentials. `StartLiveKitAgentRoomSession`
 * opens a real agent model session via the realtime-session factory bound above (the agent must have an
 * Active `Realtime` model + a vendor with a resolvable API key), then bridges it into the room through the
 * coordinator. The native room media client (`@memberjunction/ai-bridge-livekit-native` /
 * `@livekit/rtc-node`) must be installed on the agent host for the bot's audio to flow.
 */

@InputType()
export class MintLiveKitClientTokenInput {
  @Field(() => String)
  RoomName: string;

  @Field(() => String, { nullable: true })
  DisplayName?: string;

  /** When `true`, records server-authoritative E2EE state on the room so cloud egress is refused. */
  @Field(() => Boolean, { nullable: true })
  E2EEEnabled?: boolean;
}

@ObjectType()
export class LiveKitClientTokenResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;

  @Field(() => String)
  ServerUrl: string;

  @Field(() => String)
  Token: string;

  @Field(() => String)
  Identity: string;

  @Field(() => String)
  RoomName: string;
}

@InputType()
export class StartLiveKitAgentRoomSessionInput {
  @Field(() => String, { nullable: true })
  AgentID?: string;

  @Field(() => String, { nullable: true })
  AgentName?: string;

  /** The TARGET agent the co-agent voices (the one being "called") — the Realtime Co-Agent delegates to it. */
  @Field(() => String, { nullable: true })
  TargetAgentID?: string;

  /** Optional per-session Realtime MODEL override (Name or ID) — a dev choosing the model for this agent. */
  @Field(() => String, { nullable: true })
  RealtimeModelID?: string;

  /** Optional per-session VOICE override (provider-native voice id) — gives this agent a distinct voice. */
  @Field(() => String, { nullable: true })
  RealtimeVoice?: string;

  @Field(() => String, { nullable: true })
  RoomName?: string;

  @Field(() => String, { nullable: true })
  AgentSessionID?: string;

  @Field(() => String, { nullable: true })
  TurnMode?: string;

  /**
   * Start the agent able to bring someone into this room: a person (who is offered the conversation and may accept), a
   * phone number, or another agent. Opt-in, and honoured only when this server has the handoff collaborators configured
   * (the LiveKit SIP extension); otherwise the agent starts as it always did.
   */
  @Field(() => Boolean, { nullable: true })
  EnableHandoff?: boolean;

  /**
   * How this agent decides it was addressed: `Auto` (default — the model's own judgement when it is full-duplex,
   * name matching otherwise), `ModelSide`, or `Regex`.
   */
  @Field(() => String, { nullable: true })
  TurnAddressing?: string;

  /** The avatar the caller picked for this agent (overrides the agent's configured avatar). Absent: the agent's own. */
  @Field(() => String, { nullable: true })
  PreferredAvatarId?: string;

  /**
   * Optional existing `MJ: Conversations` ID owned by the caller. When supplied, the server verifies
   * ownership, forwards it as conversation context, and persists finalized bridge transcripts into
   * that conversation instead of creating a separate Meet room conversation.
   */
  @Field(() => String, { nullable: true })
  ConversationID?: string;

  /**
   * Opt-in client capability flag indicating the caller handles server-originated `mj.callControl`
   * data packets (`EndVoiceCall`, `StopScreenShare`, `StopCamera`). Defaults to `false` so clients
   * without a `mj.callControl` handler (such as web Explorer rooms) never expose unhonored call tools.
   */
  @Field(() => Boolean, { nullable: true })
  EnableCallControl?: boolean;
}

/**
 * One AI agent currently present in a LiveKit room — what a client that joins mid-meeting needs to hydrate its agent list
 * (and stop an agent it did not start).
 */
@ObjectType()
export class LiveKitRoomAgentInfo {
  /** The `MJ: AI Agent Session Bridges` row id (what stops the agent). */
  @Field(() => String)
  SessionBridgeID: string;

  /** The agent's `MJ: AI Agent Sessions` id. */
  @Field(() => String)
  AgentSessionID: string;

  /** The agent's display name. */
  @Field(() => String)
  Name: string;

  /** The agent bot's LiveKit participant identity. */
  @Field(() => String)
  BotIdentity: string;

  /** The TARGET agent the co-agent voices, when known (only from this instance's live roster). */
  @Field(() => String, { nullable: true })
  TargetAgentID?: string;
}

/** The live turn-taking state of a room (floor holder, human speaking, hand-off, loop cap, recent events, seated agents). */
@ObjectType()
export class LiveKitRoomTurnStateResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;

  /** JSON of the room's `RoomTurnSnapshot`; `null` when the room holds no agents. Parsed by the typed client. */
  @Field(() => String, { nullable: true })
  StateJSON?: string;
}

@ObjectType()
export class LiveKitAgentRoomSessionResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;

  @Field(() => String)
  SessionBridgeID: string;

  @Field(() => String)
  RoomName: string;

  @Field(() => String)
  ServerUrl: string;

  @Field(() => String)
  ClientToken: string;

  @Field(() => String)
  Identity: string;

  /**
   * The started agent bot's LiveKit participant identity (`agent-<session id>`), so the client can apply per-agent
   * settings (e.g. a Silent Scribe's local voice mute) the moment the agent joins, before any roster refresh.
   */
  @Field(() => String, { nullable: true })
  AgentIdentity?: string;
}

@InputType()
export class LiveKitRecordingInput {
  @Field(() => String)
  RoomName: string;

  @Field(() => String, { nullable: true })
  Layout?: string;

  @Field(() => String, { nullable: true })
  RecordingMode?: string;

  @Field(() => Boolean, { nullable: true })
  E2EEEnabled?: boolean;
}

@InputType()
export class PauseLiveKitRecordingInput {
  @Field(() => String)
  RoomName: string;

  @Field(() => String, { nullable: true })
  EgressID?: string;
}

@InputType()
export class ResumeLiveKitRecordingInput {
  @Field(() => String)
  RoomName: string;

  @Field(() => String, { nullable: true })
  Layout?: string;

  @Field(() => String, { nullable: true })
  RecordingMode?: string;

  @Field(() => Boolean, { nullable: true })
  E2EEEnabled?: boolean;
}

@ObjectType()
export class LiveKitRecordingStorageStatusResult {
  @Field(() => Boolean)
  Configured: boolean;

  @Field(() => String, { nullable: true })
  ProviderID?: string;

  @Field(() => String, { nullable: true })
  ProviderName?: string;

  @Field(() => String, { nullable: true })
  AccountName?: string;

  @Field(() => String, { nullable: true })
  DriverKey?: string;

  @Field(() => Boolean)
  SupportedForLiveKitEgress: boolean;

  @Field(() => String, { nullable: true })
  WarningMessage?: string;
}

@ObjectType()
export class LiveKitRecordingResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;

  /** Machine-readable failure code (e.g. `E2EE_RECORDING_UNSUPPORTED`). */
  @Field(() => String, { nullable: true })
  ErrorCode?: string;

  @Field(() => String)
  EgressID: string;

  @Field(() => String)
  Status: string;

  /** The `MJ: Files` row id of the registered recording (set on stop/pause, once the egress media is registered). */
  @Field(() => String, { nullable: true })
  RecordingFileID?: string;

  /** The `MJ: Meeting Recording Segments` row id created or updated by this operation. */
  @Field(() => String, { nullable: true })
  SegmentID?: string;

  /** 1-based chronological segment ordinal for this recording run. */
  @Field(() => Number, { nullable: true })
  SegmentIndex?: number;

  /** Capture mode (`Composite`, `AudioOnly`, or `PerTrack`). */
  @Field(() => String, { nullable: true })
  RecordingMode?: string;

  /** True when the recording was cleanly paused while keeping the session alive. */
  @Field(() => Boolean, { nullable: true })
  Paused?: boolean;
}

/** A person's choice of whether agents may see their camera and shared screen in a room. */
@InputType()
export class SetLiveKitAgentVisionInput {
  @Field(() => String)
  RoomName: string;

  /** `true` to let agents see, `false` to stop. */
  @Field(() => Boolean)
  Allow: boolean;
}

@ObjectType()
export class LiveKitAgentVisionResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;
}

/**
 * A selectable provider-native voice for the dev voice picker: one per persona, or one per voice only the driver declares.
 * Two personas can share an `ID` (a voice, and the same voice with a face); `PersonaID` tells them apart.
 */
@ObjectType()
export class RealtimeVoiceOptionResult {
  @Field(() => String)
  ID: string;

  @Field(() => String)
  Name: string;

  /** The persona this voice belongs to (`MJ: AI Personas.ID`). Null for a voice only the driver declares. */
  @Field(() => String, { nullable: true })
  PersonaID?: string;

  /**
   * The avatar that comes with this voice: the `APIName` of its persona's preset Video binding on the model's vendor,
   * which is what `realtime.video.avatarId` takes. Null for a voice without one, and for every voice only the driver
   * declares.
   */
  @Field(() => String, { nullable: true })
  AvatarID?: string;

  /** The persona's preview image URL, or null when it has none. */
  @Field(() => String, { nullable: true })
  PreviewImageURL?: string;
}

/** An active Realtime model with the voices its driver supports — feeds the dev model/voice picker. */
@ObjectType()
export class RealtimeModelVoicesResult {
  @Field(() => String)
  ModelID: string;

  @Field(() => String)
  ModelName: string;

  @Field(() => [RealtimeVoiceOptionResult])
  Voices: RealtimeVoiceOptionResult[];
}

@Resolver()
export class RealtimeBridgeResolver extends ResolverBase {
  /** Durable `AIAgentSession` record manager — creates the session row the bridge FK-references. */
  private readonly sessionManager = new SessionManager();

  /**
   * Mints a scoped LiveKit access token for the current user to join the given room. The participant
   * identity is derived server-side from the authenticated user (never trusted from the client).
   */
  @RefuseScopeLimitedPrincipals()
  @Mutation(() => LiveKitClientTokenResult)
  async MintLiveKitClientToken(
    @Arg('input', () => MintLiveKitClientTokenInput) input: MintLiveKitClientTokenInput,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<LiveKitClientTokenResult> {
    const failure = (msg: string): LiveKitClientTokenResult => ({
      Success: false,
      ErrorMessage: msg,
      ServerUrl: '',
      Token: '',
      Identity: '',
      RoomName: input.RoomName,
    });
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return failure('Unable to determine current user.');
      }
      const provider = GetReadWriteProvider(context.providers) as IMetadataProvider;
      const auth = await RoomAuthorizationService.Instance.AuthorizeRoomAccess(input.RoomName, user, provider);
      if (!auth.Authorized) {
        return failure(auth.Reason ?? 'Unauthorized room access.');
      }
      const tokenService = new LiveKitTokenService();
      const identity = this.participantIdentity(user);
      const displayName = input.DisplayName ?? user.Name ?? user.Email;
      const minted = auth.IsMeetingHost
        ? typeof tokenService.MintToken === 'function'
          ? await tokenService.MintToken({
              RoomName: input.RoomName,
              Identity: identity,
              DisplayName: displayName,
              Role: 'host',
            })
          : await tokenService.MintClientToken(input.RoomName, identity, displayName, undefined, 'host')
        : await tokenService.MintClientToken(input.RoomName, identity, displayName);
      if (input.E2EEEnabled === true) {
        const systemUser = UserCache.Instance.GetSystemUser() ?? user;
        await this.recordRoomE2EEState(input.RoomName, true, systemUser, provider);
      }
      return { Success: true, ...minted };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`MintLiveKitClientToken failed: ${msg}`);
      return failure(msg);
    }
  }

  /**
   * Starts (or reuses) an agent's presence in a LiveKit room and returns a client token so the calling
   * user can immediately join the same room. The token is minted before anything starts, so a start that can't give the
   * user one fails with nothing started. When no `AgentSessionID` is passed, an agent session is created for the
   * agent; if the agent then fails to start, that session is closed (`Error`) before the failure is returned.
   */
  @RefuseScopeLimitedPrincipals()
  @Mutation(() => LiveKitAgentRoomSessionResult)
  async StartLiveKitAgentRoomSession(
    @Arg('input', () => StartLiveKitAgentRoomSessionInput) input: StartLiveKitAgentRoomSessionInput,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<LiveKitAgentRoomSessionResult> {
    const failure = (msg: string, roomName = ''): LiveKitAgentRoomSessionResult => ({
      Success: false,
      ErrorMessage: msg,
      SessionBridgeID: '',
      RoomName: roomName,
      ServerUrl: '',
      ClientToken: '',
      Identity: '',
    });
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return failure('Unable to determine current user.');
      }
      const provider = GetReadWriteProvider(context.providers) as IMetadataProvider;
      const roomName = input.RoomName?.trim() || `mj-${randomUUID()}`;

      if (input.RoomName?.trim()) {
        const auth = await RoomAuthorizationService.Instance.AuthorizeRoomAccess(roomName, user, provider);
        if (!auth.Authorized) {
          return failure(auth.Reason ?? 'Unauthorized room access.', roomName);
        }
      }

      const requestedConversationID = input.ConversationID?.trim() || undefined;
      if (requestedConversationID) {
        const conversation = await provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', user);
        const loaded = await conversation.Load(requestedConversationID);
        if (!loaded || !UUIDsEqual(conversation.UserID, user.ID)) {
          return failure('Unauthorized or invalid ConversationID.', roomName);
        }
      }

      // The user's token first: a start that can't let the user into the room fails before anything starts there. Minted
      // after the agent joined, a failure left the agent in a room the user couldn't enter and gave the UI no bridge id to
      // stop it by.
      const clientToken = await new LiveKitTokenService().MintClientToken(roomName, this.participantIdentity(user), user.Name ?? user.Email);

      // Opt-in: an agent that can bring a person, a number or another agent into this room (the same room, so a visitor
      // is escalated without leaving it). Falls through to the standard start when the server cannot do handoffs.
      const handoffSessionBridgeID = await this.startWithHandoff(input, roomName, user, provider);
      if (handoffSessionBridgeID) {
        return {
          Success: true,
          SessionBridgeID: handoffSessionBridgeID,
          RoomName: roomName,
          ServerUrl: clientToken.ServerUrl,
          ClientToken: clientToken.Token,
          Identity: clientToken.Identity,
        };
      }

      // Resolve the AIAgentSession the bridge will reference. The bridge row FK-references
      // AIAgentSession(ID), so we must use an EXISTING session — either one the caller supplied, or a
      // freshly-created one. Previously this minted a bare random UUID with no backing row, so the
      // bridge INSERT failed the FK_AIAgentSessionBridge_Session constraint.
      let agentSessionID = input.AgentSessionID?.trim();
      // A session created here exists for this agent's time in the room alone, so it closes when the agent leaves, however
      // it leaves, or at once if the agent fails to start (see startAgentInRoom). A session the caller supplied is the
      // caller's to close.
      let createdSessionID: string | undefined;
      if (!agentSessionID) {
        if (!input.AgentID?.trim()) {
          return failure('An AgentID is required to start an agent room session.', roomName);
        }
        const createdSession = await this.sessionManager.CreateSession(
          {
            agentID: input.AgentID.trim(),
            userID: user.ID,
            ...(requestedConversationID
              ? { conversationID: requestedConversationID, conversationOwnershipVerified: true }
              : {}),
          },
          user,
          provider,
        );
        agentSessionID = createdSession.ID;
        createdSessionID = createdSession.ID;
      }

      const conversationContext = requestedConversationID
        ? await LoadRealtimeConversationHistoryAndArtifacts(
            requestedConversationID,
            [],
            user,
            provider,
            null,
            'StartLiveKitAgentRoomSession',
          )
        : undefined;

      const sessionRef: { BridgeID?: string } = {};
      const hostOptions = this.buildClientAgentHostOptions({
        CreatedSessionID: createdSessionID,
        AgentSessionID: agentSessionID,
        AgentID: input.TargetAgentID?.trim() || input.AgentID?.trim(),
        ConversationID: requestedConversationID,
        ConversationMessages: conversationContext?.Messages,
        ConversationArtifacts: conversationContext?.Artifacts,
        RoomName: roomName,
        ClientIdentity: clientToken.Identity,
        User: user,
        Provider: provider,
        SessionRef: sessionRef,
        EnableCallControl: input.EnableCallControl === true,
      });

      const session = await this.startAgentInRoom(createdSessionID, user, provider, {
        AgentSessionID: agentSessionID,
        RoomName: roomName,
        AgentID: input.AgentID,
        AgentName: input.AgentName,
        TargetAgentID: input.TargetAgentID,
        RealtimeModelID: input.RealtimeModelID,
        RealtimeVoice: input.RealtimeVoice,
        PreferredAvatarId: input.PreferredAvatarId,
        TurnMode: this.normalizeTurnMode(input.TurnMode),
        TurnAddressing: this.normalizeTurnAddressing(input.TurnAddressing),
        ContextUser: user,
        MetadataProvider: provider,
      }, hostOptions);
      sessionRef.BridgeID = session.SessionBridgeID;

      return {
        Success: true,
        SessionBridgeID: session.SessionBridgeID,
        RoomName: session.RoomName,
        ServerUrl: session.ServerUrl,
        ClientToken: clientToken.Token,
        Identity: clientToken.Identity,
        AgentIdentity: AgentParticipantIdentity(agentSessionID),
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`StartLiveKitAgentRoomSession failed: ${msg}`);
      return failure(msg, input.RoomName ?? '');
    }
  }

  /**
   * Stops one agent's presence in a room (the bot leaves) — the remove half of in-room agent management.
   * Identified by the `SessionBridgeID` returned from {@link StartLiveKitAgentRoomSession}. Returns `true`
   * when the bridge was stopped. Best-effort: a missing/already-stopped bridge or any error resolves `false`.
   * The agent session the start created for the agent is closed (`Explicit`) before this returns.
   *
   * @param sessionBridgeID The `MJ: AI Agent Session Bridges` row id of the agent to remove.
   */
  @Mutation(() => Boolean)
  async StopLiveKitAgentRoomSession(
    @Arg('sessionBridgeID', () => String) sessionBridgeID: string,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<boolean> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return false;
      }
      const provider = GetReadWriteProvider(context.providers) as IMetadataProvider;
      const localRoomName = LiveKitAgentRoomCoordinator.Instance.GetRoomForBridge(sessionBridgeID);
      if (localRoomName) {
        const auth = await RoomAuthorizationService.Instance.AuthorizeRoomAccess(localRoomName, user, provider);
        if (!auth.Authorized) {
          LogError(`StopLiveKitAgentRoomSession unauthorized: user ${user.ID} cannot access room ${localRoomName} (${auth.Reason})`);
          return false;
        }
        return await LiveKitAgentRoomCoordinator.Instance.StopAgentRoomSession(sessionBridgeID, 'Explicit', user, provider);
      }

      // Cross-instance fallback: look up the durable bridge row so Instance B NEVER skips AuthorizeRoomAccess
      // and always evicts the participant + updates registry/DB state even when Instance A started the bridge.
      if (!provider) {
        LogError(`StopLiveKitAgentRoomSession fail-closed: cannot resolve bridge ${sessionBridgeID} without database provider.`);
        return false;
      }
      const bridgeRow = await this.loadBridgeEntity(sessionBridgeID, user, provider);
      const roomName = bridgeRow?.ExternalConnectionID?.trim();
      if (!bridgeRow || !roomName) {
        LogError(`StopLiveKitAgentRoomSession fail-closed: bridge ${sessionBridgeID} or room name not found for authorization.`);
        return false;
      }

      const auth = await RoomAuthorizationService.Instance.AuthorizeRoomAccess(roomName, user, provider);
      if (!auth.Authorized) {
        LogError(`StopLiveKitAgentRoomSession unauthorized: user ${user.ID} cannot access room ${roomName} (${auth.Reason})`);
        return false;
      }

      const botIdentity = bridgeRow.BotParticipantID?.trim();
      if (botIdentity) {
        const participantSvc = RealtimeBridgeResolver.getCrossInstanceParticipantService();
        if (participantSvc.IsConfigured) {
          await participantSvc.RemoveParticipant(roomName, botIdentity);
        }
      }

      const wasActive = bridgeRow.Status !== 'Disconnected';
      bridgeRow.Status = 'Disconnected';
      bridgeRow.CloseReason = 'Explicit';
      bridgeRow.DisconnectedAt = new Date();
      const saved = await bridgeRow.Save();
      if (!saved) {
        LogError(`StopLiveKitAgentRoomSession failed to save Disconnected state on bridge ${sessionBridgeID}: ${bridgeRow.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        return false;
      }

      if (wasActive) {
        try {
          await LiveKitRoomRegistryService.Instance.AdjustSessionBridgeCount(
            roomName,
            bridgeRow.HostInstanceID ?? 'cross-instance',
            -1,
            null,
            user,
            provider,
          );
        } catch (registryErr) {
          LogError(`StopLiveKitAgentRoomSession: failed to decrement registry bridge count for room ${roomName}: ${registryErr instanceof Error ? registryErr.message : String(registryErr)}`);
        }
      }
      return true;
    } catch (error) {
      LogError(`StopLiveKitAgentRoomSession failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  private static crossInstanceParticipantServiceOverride?: LiveKitParticipantService;

  /** Overrides the {@link LiveKitParticipantService} used for cross-instance `RemoveParticipant` eviction (tests). */
  public static SetCrossInstanceParticipantService(service: LiveKitParticipantService | undefined): void {
    RealtimeBridgeResolver.crossInstanceParticipantServiceOverride = service;
  }

  private static getCrossInstanceParticipantService(): LiveKitParticipantService {
    return RealtimeBridgeResolver.crossInstanceParticipantServiceOverride ?? new LiveKitParticipantService();
  }

  private async loadBridgeEntity(
    sessionBridgeID: string,
    user: UserInfo,
    provider: IMetadataProvider,
  ): Promise<MJAIAgentSessionBridgeEntity | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const result = await rv.RunView<MJAIAgentSessionBridgeEntity>(
      {
        EntityName: 'MJ: AI Agent Session Bridges',
        ExtraFilter: `ID='${EscapeSQLString(sessionBridgeID)}'`,
        ResultType: 'entity_object',
        BypassCache: true,
        MaxRows: 1,
      },
      user,
    );
    if (!result.Success || result.Results.length === 0) {
      return null;
    }
    return result.Results[0];
  }

  /**
   * **Ends the meeting for everyone**: stops EVERY agent bot bridged into a room (by room name, via the
   * coordinator's server-side roster). This is the "End meeting" half of the Zoom-style leave control —
   * usable by any participant, including one who only *joined* the room and never tracked the bridge ids.
   * Returns `true` when the teardown ran (even if the room held zero agents). Best-effort: any error → `false`.
   * The agent sessions the starts created for the agents are closed (`Explicit`) as each agent leaves.
   *
   * @param roomName The LiveKit room to end.
   */
  @Mutation(() => Boolean)
  async EndLiveKitRoom(
    @Arg('roomName', () => String) roomName: string,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<boolean> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return false;
      }
      const provider = GetReadWriteProvider(context.providers) as IMetadataProvider;
      const auth = await RoomAuthorizationService.Instance.AuthorizeRoomAccess(roomName, user, provider);
      if (!auth.Authorized) {
        LogError(`EndLiveKitRoom unauthorized: user ${user.ID} cannot access room ${roomName} (${auth.Reason})`);
        return false;
      }
      await LiveKitAgentRoomCoordinator.Instance.StopAllAgentsInRoom(roomName, 'Explicit', user, provider);
      return true;
    } catch (error) {
      LogError(`EndLiveKitRoom failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /**
   * @deprecated For in-room viewers, subscribe to the compact `mj.turn` participant attribute pushed by
   *   `LiveKitAgentRoomCoordinator.PublishRoomTurnSnapshot` instead of polling this query every second.
   *   Retained as a cross-instance fallback that consults both the local coordinator and `LiveKitRoomRegistry`.
   *
   * @param roomName The LiveKit room.
   */
  @Query(() => LiveKitRoomTurnStateResult, {
    description:
      'DEPRECATED for in-room viewers: prefer reading the pushed mj.turn participant attribute. Cross-instance fallback returning live or persisted turn-taking JSON.',
  })
  async GetLiveKitRoomTurnState(
    @Arg('roomName', () => String) roomName: string,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<LiveKitRoomTurnStateResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'Unable to determine current user.' };
      }
      const provider = GetReadWriteProvider(context.providers) as IMetadataProvider;
      const auth = await RoomAuthorizationService.Instance.AuthorizeRoomAccess(roomName, user, provider);
      if (!auth.Authorized) {
        return { Success: false, ErrorMessage: auth.Reason ?? 'Unauthorized room access.' };
      }
      const localSnapshot = LiveKitAgentRoomCoordinator.Instance.GetRoomTurnState(roomName);
      if (localSnapshot) {
        return { Success: true, StateJSON: JSON.stringify(localSnapshot) };
      }
      const persistedSnapshot = await LiveKitRoomRegistryService.Instance.GetTurnState(roomName, user, provider);
      return { Success: true, StateJSON: persistedSnapshot ? JSON.stringify(persistedSnapshot) : undefined };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GetLiveKitRoomTurnState failed: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /**
   * Lists the AI agents currently in a LiveKit room, so a client that joins mid-meeting (or reloads) can show — and stop —
   * agents it did not start. Merges this instance's live roster (coordinator + bridge engine) with the durable
   * `MJ: AI Agent Session Bridges` rows still `Connected`/`Connecting` for the room (agents hosted by another instance),
   * deduplicated by bridge id. Returns `[]` for an unauthenticated or unauthorized caller, and on any error.
   *
   * @param roomName The LiveKit room.
   */
  @Query(() => [LiveKitRoomAgentInfo])
  async GetLiveKitRoomAgents(
    @Arg('roomName', () => String) roomName: string,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<LiveKitRoomAgentInfo[]> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return [];
      }
      const provider = GetReadWriteProvider(context.providers) as IMetadataProvider;
      const auth = await RoomAuthorizationService.Instance.AuthorizeRoomAccess(roomName, user, provider);
      if (!auth.Authorized) {
        return [];
      }
      const merged = new UUIDMap<LiveKitRoomAgentInfo>();
      this.addLocalRoomAgents(roomName, merged);
      const systemUser = UserCache.Instance.GetSystemUser() ?? user;
      for (const agent of await this.loadPersistedRoomAgents(roomName, systemUser, provider)) {
        if (!merged.Has(agent.SessionBridgeID)) {
          merged.Set(agent.SessionBridgeID, agent);
        }
      }
      return [...merged.Values()];
    } catch (error) {
      LogError(`GetLiveKitRoomAgents failed: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  /** Adds the agents this instance hosts in the room: the coordinator's roster first, then any the engine knows besides. */
  private addLocalRoomAgents(roomName: string, merged: UUIDMap<LiveKitRoomAgentInfo>): void {
    for (const entry of LiveKitAgentRoomCoordinator.Instance.GetAgentsInRoom(roomName)) {
      merged.Set(entry.SessionBridgeID, {
        SessionBridgeID: entry.SessionBridgeID,
        AgentSessionID: entry.AgentSessionID,
        Name: entry.Names[0] ?? 'Agent',
        BotIdentity: entry.BotIdentity ?? AgentParticipantIdentity(entry.AgentSessionID),
        TargetAgentID: entry.TargetAgentID,
      });
    }
    const snapshot = AIBridgeEngine.Instance.GetRoomTurnSnapshot(roomName);
    for (const agent of snapshot?.Agents ?? []) {
      if (!merged.Has(agent.SessionBridgeID)) {
        merged.Set(agent.SessionBridgeID, {
          SessionBridgeID: agent.SessionBridgeID,
          AgentSessionID: agent.AgentSessionID,
          Name: agent.Names[0] ?? 'Agent',
          BotIdentity: AgentParticipantIdentity(agent.AgentSessionID),
        });
      }
    }
  }

  /**
   * The agents the durable bridge rows say are in the room (any instance), named from their agent sessions. Read as the
   * system user: the caller is already authorized for the room, and bridge rows are server bookkeeping.
   */
  private async loadPersistedRoomAgents(roomName: string, systemUser: UserInfo, provider: IMetadataProvider): Promise<LiveKitRoomAgentInfo[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const bridges = await rv.RunView<{ ID: string; AgentSessionID: string; BotParticipantID: string | null }>(
      {
        EntityName: 'MJ: AI Agent Session Bridges',
        ExtraFilter: `ExternalConnectionID = '${EscapeSQLString(roomName)}' AND Status IN ('Connected','Connecting')`,
        Fields: ['ID', 'AgentSessionID', 'BotParticipantID'],
        ResultType: 'simple',
        BypassCache: true,
      },
      systemUser,
    );
    if (!bridges.Success || bridges.Results.length === 0) {
      return [];
    }
    const names = await this.loadAgentSessionNames(bridges.Results.map((b) => b.AgentSessionID), systemUser, provider);
    return bridges.Results.map((b) => ({
      SessionBridgeID: b.ID,
      AgentSessionID: b.AgentSessionID,
      Name: names.Get(b.AgentSessionID) ?? 'Agent',
      BotIdentity: b.BotParticipantID?.trim() || AgentParticipantIdentity(b.AgentSessionID),
    }));
  }

  /** The agent name behind each agent session id (`MJ: AI Agent Sessions.Agent`). Missing ones are simply absent. */
  private async loadAgentSessionNames(agentSessionIDs: string[], systemUser: UserInfo, provider: IMetadataProvider): Promise<UUIDMap<string>> {
    const names = new UUIDMap<string>();
    const ids = agentSessionIDs.filter((id) => id && id.trim().length > 0);
    if (ids.length === 0) {
      return names;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const sessions = await rv.RunView<{ ID: string; Agent: string | null }>(
      {
        EntityName: 'MJ: AI Agent Sessions',
        ExtraFilter: `ID IN (${ids.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
        Fields: ['ID', 'Agent'],
        ResultType: 'simple',
      },
      systemUser,
    );
    for (const row of sessions.Success ? sessions.Results : []) {
      if (row.Agent) {
        names.Set(row.ID, row.Agent);
      }
    }
    return names;
  }

  /**
   * Lists active Realtime models with the voices each driver supports — the source for the dev model/voice
   * picker (gated client-side by the `Realtime: Advanced Session Controls` authorization). Read-only; returns
   * an empty list on any error so the picker degrades gracefully to "no overrides".
   */
  @Query(() => [RealtimeModelVoicesResult])
  async GetRealtimeModelVoices(
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<RealtimeModelVoicesResult[]> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return [];
      }
      const provider = GetReadWriteProvider(context.providers) as IMetadataProvider;
      return await GetRealtimeModelVoices(user, provider);
    } catch (error) {
      LogError(`GetRealtimeModelVoices failed: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  /**
   * Invites MJ users to a live room: for each user, sends a **"Live Room Invite"** notification via the
   * unified {@link NotificationEngine} — which writes the in-app notification (clickable → joins the room
   * via the `meet-room` ResourceConfiguration) and ALSO delivers over MJ Comms (email/SMS) when the type's
   * channels + a provider are configured. Best-effort: Comms not being set up never blocks the in-app
   * notification, and a missing "Live Room Invite" type (seed not yet pushed) is caught and returns false.
   *
   * @param roomName The LiveKit room the invitees should join.
   * @param userIDs The `MJ: Users` ids to invite.
   * @returns `true` when at least one invite was delivered.
   */
  @Mutation(() => Boolean)
  async InviteUsersToLiveKitRoom(
    @Arg('roomName', () => String) roomName: string,
    @Arg('userIDs', () => [String]) userIDs: string[],
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<boolean> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return false;
      }
      const provider = GetReadWriteProvider(context.providers) as IMetadataProvider;
      const auth = await RoomAuthorizationService.Instance.AuthorizeRoomAccess(roomName, user, provider);
      if (!auth.Authorized) {
        LogError(`InviteUsersToLiveKitRoom unauthorized: user ${user.ID} cannot access room ${roomName} (${auth.Reason})`);
        return false;
      }
      await NotificationEngine.Instance.Config(false, user, provider);

      const inviter = user.Name?.trim() || user.Email || 'Someone';
      let anyDelivered = false;
      for (const userId of userIDs ?? []) {
        if (!userId?.trim()) {
          continue;
        }
        const result = await NotificationEngine.Instance.SendNotification(
          {
            userId,
            typeNameOrId: 'Live Room Invite',
            title: `${inviter} invited you to a live room`,
            message: `${inviter} is inviting you to join a live Meet room. Open this notification to join.`,
            resourceConfiguration: { type: 'meet-room', room: roomName },
          },
          user,
        );
        anyDelivered = anyDelivered || result.success;
      }
      return anyDelivered;
    } catch (error) {
      LogError(`InviteUsersToLiveKitRoom failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /**
   * Returns whether cloud meeting recording storage (`MJ_MEETING_RECORDING_STORAGE_PROVIDER`)
   * is configured with a LiveKit-egress-compatible MJStorage account.
   */
  @Query(() => LiveKitRecordingStorageStatusResult)
  async RecordingStorageStatus(@Ctx() context: AppContext = {} as AppContext): Promise<LiveKitRecordingStorageStatusResult> {
    const user = this.GetUserFromPayload(context.userPayload);
    if (!user) {
      return {
        Configured: false,
        SupportedForLiveKitEgress: false,
        WarningMessage: 'Unable to determine current user.',
      };
    }
    const provider = GetReadWriteProvider(context.providers) as IMetadataProvider;
    return GetMeetingRecordingStorageStatus(user, provider);
  }

  /**
   * Starts recording (composite or audio-only egress) of a room. Server-authorized — the browser never
   * holds egress credentials. Refuses cloud egress when E2EE is enabled (`E2EE_RECORDING_UNSUPPORTED`).
   */
  @RefuseScopeLimitedPrincipals()
  @Mutation(() => LiveKitRecordingResult)
  async StartLiveKitRecording(
    @Arg('input', () => LiveKitRecordingInput) input: LiveKitRecordingInput,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<LiveKitRecordingResult> {
    return this.executeStartOrResumeRecording(input, context, 'RecordingStarted');
  }

  /**
   * Alias for {@link StartLiveKitRecording} supporting explicit room-recording naming.
   */
  @RefuseScopeLimitedPrincipals()
  @Mutation(() => LiveKitRecordingResult)
  async StartLiveKitRoomRecording(
    @Arg('input', () => LiveKitRecordingInput) input: LiveKitRecordingInput,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<LiveKitRecordingResult> {
    return this.executeStartOrResumeRecording(input, context, 'RecordingStarted');
  }

  /**
   * Pauses an active room recording by stopping its active egress segment cleanly while keeping
   * the meeting session alive. Broadcasts `RecordingPaused` on `mj.moderation`.
   */
  @RefuseScopeLimitedPrincipals()
  @Mutation(() => LiveKitRecordingResult)
  async PauseLiveKitRoomRecording(
    @Arg('input', () => PauseLiveKitRecordingInput) input: PauseLiveKitRecordingInput,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<LiveKitRecordingResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'Unable to determine current user.', EgressID: input.EgressID ?? '', Status: '' };
      }
      const provider = GetReadWriteProvider(context.providers) as IMetadataProvider;
      const authError = await this.authorizeHostRecordingMutation(input.RoomName, user, provider);
      if (authError) {
        return { Success: false, ErrorMessage: authError, EgressID: input.EgressID ?? '', Status: '' };
      }

      const info = await PauseMeetingRoomRecording(input.RoomName, input.EgressID, user, provider);
      if (info.RoomName && info.RoomName !== input.RoomName) {
        return {
          Success: false,
          ErrorMessage: `FORBIDDEN: Recording egress '${info.EgressID}' does not belong to room '${input.RoomName}'.`,
          EgressID: input.EgressID ?? '',
          Status: '',
        };
      }
      this.broadcastRecordingModerationEvent(input.RoomName, 'RecordingPaused', user);

      let recordingFileID: string | undefined;
      if (info.OutputLocation) {
        const registration = await RegisterMeetingRecordingFile(
          {
            EgressID: info.EgressID,
            RoomName: input.RoomName,
            OutputLocation: info.OutputLocation,
            OutputSizeBytes: info.OutputSizeBytes,
            OutputDurationMs: info.OutputDurationMs,
            RecordingMode: info.RecordingMode,
          },
          user,
          provider,
        );
        recordingFileID = registration.RecordingFileID;
      }

      return {
        Success: true,
        EgressID: info.EgressID,
        Status: info.Status,
        RecordingFileID: recordingFileID,
        SegmentID: info.SegmentID,
        SegmentIndex: info.SegmentIndex,
        RecordingMode: info.RecordingMode,
        Paused: true,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`PauseLiveKitRoomRecording failed: ${msg}`);
      return { Success: false, ErrorMessage: msg, EgressID: input.EgressID ?? '', Status: '' };
    }
  }

  /**
   * Resumes a paused room recording by allocating the next sequential `MeetingRecordingSegment`
   * and starting a new LiveKit egress run. Broadcasts `RecordingResumed` on `mj.moderation`.
   */
  @RefuseScopeLimitedPrincipals()
  @Mutation(() => LiveKitRecordingResult)
  async ResumeLiveKitRoomRecording(
    @Arg('input', () => ResumeLiveKitRecordingInput) input: ResumeLiveKitRecordingInput,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<LiveKitRecordingResult> {
    return this.executeStartOrResumeRecording(input, context, 'RecordingResumed');
  }

  /**
   * Stops a recording by egress id, then REGISTERS the completed egress media into MJStorage as an
   * `MJ: Files` row linked to the room's Meeting-Room Conversation (`Conversation.RecordingFileID`)
   * and `MJ: Meeting Recording Segments`. Registration is best-effort — it never throws.
   */
  @RefuseScopeLimitedPrincipals()
  @Mutation(() => LiveKitRecordingResult)
  async StopLiveKitRecording(@Arg('egressID', () => String) egressID: string, @Ctx() context: AppContext = {} as AppContext): Promise<LiveKitRecordingResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'Unable to determine current user.', EgressID: egressID, Status: '' };
      }
      const provider = GetReadWriteProvider(context.providers) as IMetadataProvider;

      // Map egress ID to room name: check LiveKit egress service AND MeetingRecordingSegment (via Meeting.RoomName)
      // so cross-room spoofing is refused before stopping or registering anything.
      const egressService = new LiveKitEgressService();
      const systemUser = UserCache.Instance.GetSystemUser() ?? user;
      const liveKitRoomName = await egressService.GetRoomForEgress(egressID);
      const segmentRoomName = await this.resolveRoomNameFromRecordingSegment(egressID, systemUser, provider);
      if (liveKitRoomName && segmentRoomName && liveKitRoomName !== segmentRoomName) {
        return {
          Success: false,
          ErrorMessage: `FORBIDDEN: Recording egress '${egressID}' room mismatch.`,
          EgressID: egressID,
          Status: '',
        };
      }
      let roomName = liveKitRoomName || segmentRoomName;
      if (!roomName && provider) {
        try {
          const rv = RunView.FromMetadataProvider(provider);
          const convResult = await rv.RunView<{ ExternalID: string }>(
            {
              EntityName: 'MJ: Conversations',
              ExtraFilter: `EgressID='${EscapeSQLString(egressID)}' AND (IsArchived IS NULL OR IsArchived=0)`,
              Fields: ['ExternalID'],
              OrderBy: '__mj_CreatedAt DESC',
              MaxRows: 1,
              SkipTotalRowCount: true,
              ResultType: 'simple',
            },
            systemUser,
          );
          if (convResult.Success && convResult.Results.length > 0 && convResult.Results[0].ExternalID) {
            roomName = convResult.Results[0].ExternalID;
          }
        } catch (err) {
          LogError(`StopLiveKitRecording: error looking up Conversation for egress ID '${egressID}'`, undefined, err);
        }
      }

      if (roomName) {
        const authError = await this.authorizeHostRecordingMutation(roomName, user, provider);
        if (authError) {
          return { Success: false, ErrorMessage: authError, EgressID: egressID, Status: '' };
        }
      } else {
        return { Success: false, ErrorMessage: `Unable to determine room for egress ID '${egressID}'.`, EgressID: egressID, Status: '' };
      }

      const info = await egressService.StopRecording(egressID);
      this.broadcastRecordingModerationEvent(roomName, 'RecordingStopped', user);

      // Register the completed egress media as a Files row + MeetingRecordingSegment update. Best-effort:
      // any failure (e.g. storage provider not configured) leaves RecordingFileID unset but still
      // returns the successful stop result.
      const registration = await RegisterMeetingRecordingFile(
        {
          EgressID: info.EgressID,
          RoomName: info.RoomName || roomName,
          OutputLocation: info.OutputLocation,
          OutputSizeBytes: info.OutputSizeBytes,
          OutputDurationMs: info.OutputDurationMs,
          RecordingMode: info.RecordingMode,
        },
        user,
        provider,
      );
      if (!registration.Success) {
        LogError(`StopLiveKitRecording: recording stopped but registration did not complete: ${registration.ErrorMessage ?? 'unknown'}`);
      }

      return {
        Success: true,
        EgressID: info.EgressID,
        Status: info.Status,
        RecordingFileID: registration.RecordingFileID,
        SegmentID: registration.SegmentID,
        SegmentIndex: registration.SegmentIndex,
        RecordingMode: info.RecordingMode,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`StopLiveKitRecording failed: ${msg}`);
      return { Success: false, ErrorMessage: msg, EgressID: egressID, Status: '' };
    }
  }

  /** Shared helper for StartLiveKitRecording, StartLiveKitRoomRecording, and ResumeLiveKitRoomRecording. */
  private async executeStartOrResumeRecording(
    input: LiveKitRecordingInput | ResumeLiveKitRecordingInput,
    context: AppContext,
    eventAction: 'RecordingStarted' | 'RecordingResumed',
  ): Promise<LiveKitRecordingResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'Unable to determine current user.', EgressID: '', Status: '' };
      }
      const provider = GetReadWriteProvider(context.providers) as IMetadataProvider;
      const authError = await this.authorizeHostRecordingMutation(input.RoomName, user, provider);
      if (authError) {
        return { Success: false, ErrorMessage: authError, EgressID: '', Status: '' };
      }

      const mode: MeetingRecordingMode = NormalizeRecordingMode(input.RecordingMode);
      const startFn = eventAction === 'RecordingResumed' ? ResumeMeetingRoomRecording : StartMeetingRoomRecording;
      const info = await startFn(input.RoomName, user, provider, {
        Layout: input.Layout,
        RecordingMode: mode,
        E2EEEnabled: input.E2EEEnabled,
      });

      this.broadcastRecordingModerationEvent(input.RoomName, eventAction, user);

      return {
        Success: true,
        EgressID: info.EgressID,
        Status: info.Status,
        SegmentID: info.SegmentID,
        SegmentIndex: info.SegmentIndex,
        RecordingMode: info.RecordingMode,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const isE2EE =
        error instanceof E2EERecordingUnsupportedError ||
        (error instanceof Error && 'Code' in error && (error as { Code?: string }).Code === E2EE_RECORDING_UNSUPPORTED);
      LogError(`${eventAction} recording mutation failed: ${msg}`);
      return {
        Success: false,
        ErrorMessage: msg,
        ErrorCode: isE2EE ? E2EE_RECORDING_UNSUPPORTED : undefined,
        EgressID: '',
        Status: '',
      };
    }
  }

  /**
   * Enforces room authorization plus Host/CoHost check when the room belongs to an `MJ: Meetings` row.
   * Uses the system user for meeting lookup and FAILS CLOSED if the meeting lookup or load fails so
   * database/RLS errors can never bypass Host/CoHost authorization.
   */
  private async authorizeHostRecordingMutation(
    roomName: string,
    user: UserInfo,
    provider: IMetadataProvider,
  ): Promise<string | null> {
    const auth = await RoomAuthorizationService.Instance.AuthorizeRoomAccess(roomName, user, provider);
    if (!auth.Authorized) {
      return auth.Reason ?? 'Unauthorized room access.';
    }
    if (!roomName?.trim()) {
      return 'Room name is required to control cloud recording.';
    }
    if (!provider) {
      if (roomName.startsWith('mj-mtg-') && !auth.IsMeetingHost) {
        return 'FORBIDDEN: Unable to verify meeting host permissions.';
      }
      return null;
    }

    const systemUser = UserCache.Instance.GetSystemUser() ?? user;
    const rv = RunView.FromMetadataProvider(provider);
    const meetingRes = await rv.RunView<{ ID: string }>(
      {
        EntityName: 'MJ: Meetings',
        ExtraFilter: `RoomName='${EscapeSQLString(roomName)}'`,
        Fields: ['ID'],
        MaxRows: 1,
        SkipTotalRowCount: true,
        BypassCache: true,
        ResultType: 'simple',
      },
      systemUser,
    );
    if (!meetingRes.Success) {
      return 'FORBIDDEN: Unable to verify meeting host permissions.';
    }
    if (meetingRes.Results.length > 0) {
      const meeting = await LoadMeetingEntity(meetingRes.Results[0].ID, systemUser, provider);
      if (!meeting) {
        return 'FORBIDDEN: Unable to load meeting to verify host permissions.';
      }
      const isHostOrCoHost = await IsUserHostOrCoHost(meeting, user, provider);
      if (!isHostOrCoHost) {
        return 'Only the meeting host or co-host can control cloud recording.';
      }
    }
    return null;
  }

  /** Resolves the authoritative `Meeting.RoomName` for a `MeetingRecordingSegment` by `EgressID`. */
  private async resolveRoomNameFromRecordingSegment(
    egressID: string,
    systemUser: UserInfo,
    provider: IMetadataProvider,
  ): Promise<string | undefined> {
    if (!egressID || !provider) {
      return undefined;
    }
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const segRes = await rv.RunView<{ MeetingID: string }>(
        {
          EntityName: 'MJ: Meeting Recording Segments',
          ExtraFilter: `EgressID='${EscapeSQLString(egressID)}'`,
          Fields: ['MeetingID'],
          MaxRows: 1,
          SkipTotalRowCount: true,
          BypassCache: true,
          ResultType: 'simple',
        },
        systemUser,
      );
      if (!segRes.Success || segRes.Results.length === 0 || !segRes.Results[0].MeetingID) {
        return undefined;
      }
      const meetingRes = await rv.RunView<{ RoomName: string }>(
        {
          EntityName: 'MJ: Meetings',
          ExtraFilter: `ID='${EscapeSQLString(segRes.Results[0].MeetingID)}'`,
          Fields: ['RoomName'],
          MaxRows: 1,
          SkipTotalRowCount: true,
          BypassCache: true,
          ResultType: 'simple',
        },
        systemUser,
      );
      return meetingRes.Success && meetingRes.Results.length > 0 ? meetingRes.Results[0].RoomName || undefined : undefined;
    } catch (err) {
      LogError(`resolveRoomNameFromRecordingSegment failed for egress '${egressID}'`, undefined, err);
      return undefined;
    }
  }

  /** Persists server-authoritative E2EE state into `LiveKitRoomRegistry` and LiveKit room metadata. */
  private async recordRoomE2EEState(
    roomName: string,
    enabled: boolean,
    systemUser: UserInfo,
    provider: IMetadataProvider,
  ): Promise<void> {
    try {
      if (typeof LiveKitRoomRegistryService?.Instance?.SetRoomE2EE === 'function') {
        await LiveKitRoomRegistryService.Instance.SetRoomE2EE(roomName, enabled, systemUser, provider);
      }
    } catch (err) {
      LogError(`recordRoomE2EEState: failed to persist E2EE state in registry for room '${roomName}'`, undefined, err);
    }
    try {
      const participantService = new LiveKitParticipantService();
      if (participantService.IsConfigured && typeof participantService.UpdateRoomE2EEState === 'function') {
        await participantService.UpdateRoomE2EEState(roomName, enabled);
      }
    } catch {
      // Best-effort LiveKit room metadata update (room may not exist on LiveKit server yet until first participant connects).
    }
  }

  /** Broadcasts a server-originated recording lifecycle event on `mj.moderation`. */
  private broadcastRecordingModerationEvent(
    roomName: string,
    action: 'RecordingStarted' | 'RecordingStopped' | 'RecordingPaused' | 'RecordingResumed',
    user: UserInfo,
  ): void {
    const participantService = new LiveKitParticipantService();
    if (participantService.IsConfigured && typeof participantService.BroadcastModerationEvent === 'function') {
      void participantService
        .BroadcastModerationEvent(roomName, {
          Action: action,
          RequestedBy: user.Name ?? user.Email ?? 'The host',
        })
        .catch(() => undefined);
    }
  }

  /**
   * Records whether the current user lets agents see their camera and shared screen in a room. The participant is
   * worked out from the authenticated user, never sent by the client, so a person can only answer for themselves. To
   * allow, the room must be one they may enter ({@link RoomAuthorizationService}, as for every room mutation). A
   * withdrawal skips that check: a cancelled meeting or a failed lookup must not keep an agent watching someone who is
   * still in the room, and the identity is always the caller's own. LiveKit refuses either way when they are not in it. The choice is set as their `mj.agentCanSee` attribute through LiveKit's server SDK (a
   * participant's token can't change its own attributes) and audited, applied or not.
   */
  @Mutation(() => LiveKitAgentVisionResult)
  async SetLiveKitAgentVision(
    @Arg('input', () => SetLiveKitAgentVisionInput) input: SetLiveKitAgentVisionInput,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<LiveKitAgentVisionResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'Unable to determine current user.' };
      }
      const provider = GetReadWriteProvider(context.providers) as unknown as IMetadataProvider;
      const auth: RoomAuthorizationResult = input.Allow
        ? await RoomAuthorizationService.Instance.AuthorizeRoomAccess(input.RoomName, user, provider)
        : { Authorized: true };
      const result: ParticipantUpdateResult = auth.Authorized
        ? await new LiveKitParticipantService().SetAgentVision(input.RoomName, this.participantIdentity(user), input.Allow)
        : { Success: false, ErrorMessage: auth.Reason ?? 'Unauthorized room access.' };
      await WriteAgentVisionConsentAudit(
        { User: user, RoomName: input.RoomName, Allow: input.Allow, Applied: result.Success, ErrorMessage: result.ErrorMessage },
        provider,
      );
      if (result.Success) {
        return { Success: true };
      }
      return { Success: false, ErrorMessage: result.NotInRoom ? 'You are not in this room.' : result.ErrorMessage };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`SetLiveKitAgentVision failed: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /**
   * Starts the agent through the handoff-capable room starter when the caller asked for it and the server can do it.
   * Returns the bridge id, or `undefined` to mean "use the standard start" (not requested, no starter, no agent named).
   */
  private async startWithHandoff(
    input: StartLiveKitAgentRoomSessionInput,
    roomName: string,
    user: UserInfo,
    provider: IMetadataProvider,
  ): Promise<string | undefined> {
    if (!input.EnableHandoff) {
      return undefined;
    }
    const starter = RoomHandoffEngine.Instance.Deps.AgentStarter;
    const agentID = input.TargetAgentID?.trim() || input.AgentID?.trim();
    if (!starter || !agentID) {
      LogError('StartLiveKitAgentRoomSession: handoff was requested but this server has no handoff-capable agent starter; starting the agent without it.');
      return undefined;
    }
    const started = await starter({
      RoomName: roomName,
      AgentID: agentID,
      AgentName: input.AgentName?.trim() ?? '',
      CallerLabel: user.Name?.trim() || user.Email || 'Web visitor',
      ContextUser: user,
      Provider: provider,
      RealtimeModelID: input.RealtimeModelID,
      RealtimeVoice: input.RealtimeVoice,
      PreferredAvatarId: input.PreferredAvatarId,
    });
    return started.SessionBridgeID;
  }

  /**
   * Starts the agent in the room through the coordinator. An agent session created for this agent's time in the room
   * (`createdSessionID`) is this start's to close: once the agent has joined, through the end-of-session hook from
   * {@link closeSessionWhenAgentLeaves}; when the start fails, at once, as `Error`, through
   * {@link SessionManager.CloseSessionForFailedStart}, before the error propagates, since the agent never joined and that
   * hook never runs (#5308). By then the coordinator has closed any model session the start opened, its co-agent run
   * finalized as failed. A session the caller supplied gets neither: it is the caller's.
   */
  private async startAgentInRoom(
    createdSessionID: string | undefined,
    user: UserInfo,
    provider: IMetadataProvider,
    params: Omit<StartAgentRoomSessionParams, 'Host'>,
    hostOptions?: AgentRoomHostOptions,
  ): Promise<AgentRoomSession> {
    const coordinator = LiveKitAgentRoomCoordinator.Instance;
    if (!createdSessionID && !hostOptions) {
      return coordinator.StartAgentRoomSession(params);
    }
    try {
      const host: AgentRoomHostOptions = createdSessionID
        ? { ...hostOptions, OnSessionEnded: this.closeSessionWhenAgentLeaves(createdSessionID, user, provider).OnSessionEnded }
        : { ...hostOptions };
      return await coordinator.StartAgentRoomSession({ ...params, Host: host });
    } catch (error) {
      if (createdSessionID) {
        await this.sessionManager.CloseSessionForFailedStart(createdSessionID, user, provider);
      }
      throw error;
    }
  }

  /**
   * Builds per-session {@link AgentRoomHostOptions} for client-started LiveKit agent sessions:
   * - When `ConversationID` is supplied (ownership already verified), binds conversation context
   *   and persists finalized bridge turns into that conversation via `CreateBridgeSessionTranscriptSink`.
   * - When `EnableCallControl` is true (solo 1:1 voice sessions), exposes L0 `EndVoiceCall`,
   *   `StopScreenShare`, and `StopCamera` tools that dispatch server-originated `mj.callControl`
   *   data packets to the caller (and stop the agent bridge on `EndVoiceCall`).
   */
  private buildClientAgentHostOptions(args: {
    CreatedSessionID?: string;
    AgentSessionID: string;
    AgentID?: string;
    ConversationID?: string;
    ConversationMessages?: ChatMessage[];
    ConversationArtifacts?: ConversationArtifactSummary[];
    RoomName: string;
    ClientIdentity: string;
    User: UserInfo;
    Provider: IMetadataProvider;
    SessionRef: { BridgeID?: string };
    EnableCallControl: boolean;
  }): AgentRoomHostOptions | undefined {
    if (!args.ConversationID && !args.EnableCallControl) {
      return undefined;
    }
    const host: AgentRoomHostOptions = {};
    if (args.ConversationID) {
      host.ConversationID = args.ConversationID;
      if (args.ConversationMessages && args.ConversationMessages.length > 0) {
        host.ConversationMessages = args.ConversationMessages;
      }
      if (args.ConversationArtifacts && args.ConversationArtifacts.length > 0) {
        host.ConversationArtifacts = args.ConversationArtifacts;
      }
      host.TranscriptSink = CreateBridgeSessionTranscriptSink({
        ConversationID: args.ConversationID,
        AgentSessionID: args.AgentSessionID,
        AgentID: args.AgentID,
      });
    }
    if (args.EnableCallControl) {
      host.HostTools = BRIDGED_CALL_CONTROL_TOOLS;
      host.HostFraming =
        'When the user explicitly asks to end or hang up the voice call, call EndVoiceCall first and then say a brief goodbye — ' +
        'the call will disconnect automatically once you finish speaking. ' +
        'When the user asks to stop screen sharing or turn off their camera, call StopScreenShare or StopCamera.';
      host.OnModelSession = (modelSession) => {
        const runtime = GetBridgeRealtimeRuntime(modelSession);
        if (!runtime) {
          LogError(`[RealtimeBridge] model session has no bridge runtime; ${LIVEKIT_CALL_CONTROL_TOPIC} tools will not execute.`);
          return;
        }
        const entry = composedLocalToolHandlers.get(modelSession) ?? {};
        entry.CallControl = {
          Handles: (toolName: string) => IsValidCallControlAction(toolName),
          Execute: async (call) => {
            if (!IsValidCallControlAction(call.ToolName)) {
              return JSON.stringify({ success: false, error: `Unsupported call-control action '${call.ToolName}'.` });
            }
            const action: LiveKitCallControlAction = call.ToolName;
            const participantService = new LiveKitParticipantService();
            const sendResult = await participantService.BroadcastCallControlEvent(
              args.RoomName,
              { Action: action, Reason: action === 'EndVoiceCall' ? 'Agent ended the call' : undefined },
              [args.ClientIdentity],
            );
            if (!sendResult.Success) {
              LogError(`[RealtimeBridge] failed to dispatch ${action} on ${LIVEKIT_CALL_CONTROL_TOPIC}: ${sendResult.ErrorMessage ?? 'unknown error'}`);
            }
            if (action === 'EndVoiceCall') {
              const bridgeID = args.SessionRef.BridgeID;
              if (bridgeID) {
                const timer = setTimeout(() => {
                  void LiveKitAgentRoomCoordinator.Instance.StopAgentRoomSession(bridgeID, 'Explicit', args.User, args.Provider);
                }, BRIDGED_END_CALL_DRAIN_MS);
                if (typeof timer.unref === 'function') {
                  timer.unref();
                }
              }
              return JSON.stringify({
                success: sendResult.Success,
                action: 'EndVoiceCall',
                dispatched: sendResult.Success,
                message: 'Say a brief goodbye; the call will end as soon as you finish speaking.',
              });
            }
            return JSON.stringify({ success: sendResult.Success, action, dispatched: sendResult.Success });
          },
        };
        composedLocalToolHandlers.set(modelSession, entry);
        installComposedLocalToolHandler(modelSession, runtime);
      };
    }
    return host;
  }

  /**
   * What the coordinator is given for an agent session created for one agent's time in a room: its end-of-session hook
   * closes the session once the agent's bridge has ended, whatever ended it (the agent stopped, the meeting ended, everyone
   * left, the model session lost), through {@link SessionManager.CloseSessionForEndedBridge}. The close runs as the user
   * who started the agent, whoever stops it: the session is theirs.
   */
  private closeSessionWhenAgentLeaves(agentSessionID: string, user: UserInfo, provider: IMetadataProvider): AgentRoomHostOptions {
    return {
      OnSessionEnded: async (reason) => {
        await this.sessionManager.CloseSessionForEndedBridge(agentSessionID, reason, user, provider);
      },
    };
  }

  /** Builds a stable, lowercased participant identity from the authenticated user (shared with the handoff engine, which watches for it). */
  private participantIdentity(user: UserInfo): string {
    return LiveKitUserIdentity(user.ID);
  }

  /** Normalizes an addressing-mode string; unknown/absent leaves the coordinator's default (`Auto`). */
  private normalizeTurnAddressing(mode?: string): TurnAddressingMode | undefined {
    switch ((mode ?? '').trim().toLowerCase()) {
      case 'auto':
        return 'Auto';
      case 'modelside':
        return 'ModelSide';
      case 'regex':
        return 'Regex';
      default:
        return undefined;
    }
  }

  /** Normalizes a turn-mode string to the bridge's accepted values. */
  private normalizeTurnMode(mode?: string): 'Passive' | 'Active' | 'Hybrid' | undefined {
    switch ((mode ?? '').toLowerCase()) {
      case 'active':
        return 'Active';
      case 'hybrid':
        return 'Hybrid';
      case 'passive':
        return 'Passive';
      default:
        return undefined;
    }
  }
}
