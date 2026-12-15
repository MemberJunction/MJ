import { Resolver, Mutation, Query, Arg, Ctx, ObjectType, InputType, Field } from 'type-graphql';
import { randomUUID } from 'crypto';
import { LogError, LogStatusEx, UserInfo, IMetadataProvider, RunView } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import type { TurnAddressingMode } from '@memberjunction/ai-bridge-base';
import {
  LiveKitTokenService,
  LiveKitAgentRoomCoordinator,
  LiveKitEgressService,
  LiveKitParticipantService,
  LiveKitRoomRegistryService,
  LiveKitUserIdentity,
  RoomHandoffEngine,
  type AgentRoomHostOptions,
  type AgentRoomSession,
  type ParticipantUpdateResult,
  type StartAgentRoomSessionParams,
} from '@memberjunction/livekit-room-server';
import { AppContext } from '../types.js';
import { ResolverBase } from '../generic/ResolverBase.js';
import { RefuseScopeLimitedPrincipals } from '../auth/scopeLimitedAccess.js';
import { GetReadWriteProvider } from '../util.js';
import { CreateBridgeRealtimeSession, FinalizeBridgeCoAgentRuns, GetRealtimeModelVoices, CreateBridgeRoomTranscriptSink, RealtimeTurnModeratorDecision, GetBridgeRealtimeRuntime } from '@memberjunction/ai-agents';
import { AIBridgeEngine } from '@memberjunction/ai-bridge-server';
import { SessionManager } from '../agentSessions/SessionManager.js';
import { NotificationEngine } from '@memberjunction/notifications';
import { RegisterMeetingRecordingFile } from './meetingRecordingRegistration.js';
import { StartMeetingRoomRecording } from './meetingRecordingStorage.js';
import { WriteAgentVisionConsentAudit } from './agentVisionConsentAudit.js';
import { RoomAuthorizationService, type RoomAuthorizationResult } from '@memberjunction/livekit-room-server';

import { MJAIAgentSessionBridgeEntity } from '@memberjunction/core-entities';

/**
 * Binds the agent realtime-session factory onto the LiveKit room coordinator's model-session creation seam.
 * Module-load side effect — it runs when MJServer builds its GraphQL schema (which imports this resolver),
 * so `StartLiveKitAgentRoomSession` can open a real model session. `@memberjunction/server` is the natural
 * home for the binding: it is the one package that depends on BOTH `@memberjunction/ai-agents` (the factory)
 * and `@memberjunction/livekit-room-server` (the coordinator), keeping each of those decoupled from the
 * other. Idempotent (latest-wins).
 */
LiveKitAgentRoomCoordinator.Instance.SetSessionFactory(CreateBridgeRealtimeSession);

/**
 * Binds the turn-taking tool handler seam (same module-load rationale as the factory above). A full-duplex model
 * in a shared room calls `i_am_addressed` / `yield_turn`; the bridge engine owns what those mean, and this installs
 * the engine's handler as the model session runtime's local tool handler (`@memberjunction/ai-agents`).
 */
LiveKitAgentRoomCoordinator.Instance.SetTurnToolBinder((session, handler) => {
  const runtime = GetBridgeRealtimeRuntime(session);
  if (!runtime) {
    LogError('[RealtimeBridge] the model session has no bridge runtime; i_am_addressed / yield_turn will not execute for it.');
    return;
  }
  runtime.SetLocalToolHandler(handler);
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
}

@InputType()
export class LiveKitRecordingInput {
  @Field(() => String)
  RoomName: string;

  @Field(() => String, { nullable: true })
  Layout?: string;
}

@ObjectType()
export class LiveKitRecordingResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;

  @Field(() => String)
  EgressID: string;

  @Field(() => String)
  Status: string;

  /** The `MJ: Files` row id of the registered recording (set on stop, once the egress MP4 is registered). */
  @Field(() => String, { nullable: true })
  RecordingFileID?: string;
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
          { agentID: input.AgentID.trim(), userID: user.ID },
          user,
          provider,
        );
        agentSessionID = createdSession.ID;
        createdSessionID = createdSession.ID;
      }

      const session = await this.startAgentInRoom(createdSessionID, user, provider, {
        AgentSessionID: agentSessionID,
        RoomName: roomName,
        AgentID: input.AgentID,
        AgentName: input.AgentName,
        TargetAgentID: input.TargetAgentID,
        RealtimeModelID: input.RealtimeModelID,
        RealtimeVoice: input.RealtimeVoice,
        TurnMode: this.normalizeTurnMode(input.TurnMode),
        TurnAddressing: this.normalizeTurnAddressing(input.TurnAddressing),
        ContextUser: user,
        MetadataProvider: provider,
      });

      return {
        Success: true,
        SessionBridgeID: session.SessionBridgeID,
        RoomName: session.RoomName,
        ServerUrl: session.ServerUrl,
        ClientToken: clientToken.Token,
        Identity: clientToken.Identity,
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
   * Starts recording (composite egress) of a room. Server-authorized — the browser never holds egress
   * credentials.
   */
  @Mutation(() => LiveKitRecordingResult)
  async StartLiveKitRecording(
    @Arg('input', () => LiveKitRecordingInput) input: LiveKitRecordingInput,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<LiveKitRecordingResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'Unable to determine current user.', EgressID: '', Status: '' };
      }
      const provider = GetReadWriteProvider(context.providers) as IMetadataProvider;
      const auth = await RoomAuthorizationService.Instance.AuthorizeRoomAccess(input.RoomName, user, provider);
      if (!auth.Authorized) {
        return { Success: false, ErrorMessage: auth.Reason ?? 'Unauthorized room access.', EgressID: '', Status: '' };
      }
      const info = await StartMeetingRoomRecording(input.RoomName, user, provider, input.Layout);
      const participantService = new LiveKitParticipantService();
      if (participantService.IsConfigured && typeof participantService.BroadcastModerationEvent === 'function') {
        void participantService
          .BroadcastModerationEvent(input.RoomName, {
            Action: 'RecordingStarted',
            RequestedBy: user.Name ?? user.Email ?? 'The host',
          })
          .catch(() => undefined);
      }

      return { Success: true, EgressID: info.EgressID, Status: info.Status };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`StartLiveKitRecording failed: ${msg}`);
      return { Success: false, ErrorMessage: msg, EgressID: '', Status: '' };
    }
  }

  /**
   * Stops a recording by egress id, then REGISTERS the completed egress MP4 into MJStorage as an
   * `MJ: Files` row linked to the room's Meeting-Room Conversation (`Conversation.RecordingFileID`).
   * Registration is best-effort: a missing storage config or any failure returns the stop result with no
   * `RecordingFileID` (the recording still stopped) — it never throws.
   */
  @Mutation(() => LiveKitRecordingResult)
  async StopLiveKitRecording(@Arg('egressID', () => String) egressID: string, @Ctx() context: AppContext = {} as AppContext): Promise<LiveKitRecordingResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'Unable to determine current user.', EgressID: egressID, Status: '' };
      }
      const provider = GetReadWriteProvider(context.providers) as IMetadataProvider;

      // Map egress ID to room name: check LiveKit egress service first, fallback to Conversation if available.
      const egressService = new LiveKitEgressService();
      let roomName = await egressService.GetRoomForEgress(egressID);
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
            user,
          );
          if (convResult.Success && convResult.Results.length > 0 && convResult.Results[0].ExternalID) {
            roomName = convResult.Results[0].ExternalID;
          }
        } catch (err) {
          LogError(`StopLiveKitRecording: error looking up Conversation for egress ID '${egressID}'`, undefined, err);
        }
      }

      if (roomName) {
        const auth = await RoomAuthorizationService.Instance.AuthorizeRoomAccess(roomName, user, provider);
        if (!auth.Authorized) {
          return { Success: false, ErrorMessage: auth.Reason ?? 'Unauthorized room access.', EgressID: egressID, Status: '' };
        }
      } else {
        return { Success: false, ErrorMessage: `Unable to determine room for egress ID '${egressID}'.`, EgressID: egressID, Status: '' };
      }

      const info = await egressService.StopRecording(egressID);
      const participantService = new LiveKitParticipantService();
      if (participantService.IsConfigured && typeof participantService.BroadcastModerationEvent === 'function') {
        void participantService
          .BroadcastModerationEvent(roomName, {
            Action: 'RecordingStopped',
            RequestedBy: user.Name ?? user.Email ?? 'The host',
          })
          .catch(() => undefined);
      }

      // Register the completed egress MP4 as a Files row on the Meeting-Room Conversation. Best-effort:
      // any failure (e.g. storage provider not configured) leaves RecordingFileID unset but still
      // returns the successful stop result.
      const registration = await RegisterMeetingRecordingFile(
        { EgressID: info.EgressID, RoomName: info.RoomName, OutputLocation: info.OutputLocation, OutputSizeBytes: info.OutputSizeBytes },
        user,
        provider,
      );
      if (!registration.Success) {
        LogError(`StopLiveKitRecording: recording stopped but registration did not complete: ${registration.ErrorMessage ?? 'unknown'}`);
      }

      return { Success: true, EgressID: info.EgressID, Status: info.Status, RecordingFileID: registration.RecordingFileID };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`StopLiveKitRecording failed: ${msg}`);
      return { Success: false, ErrorMessage: msg, EgressID: egressID, Status: '' };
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
  ): Promise<AgentRoomSession> {
    const coordinator = LiveKitAgentRoomCoordinator.Instance;
    if (!createdSessionID) {
      return coordinator.StartAgentRoomSession(params);
    }
    try {
      return await coordinator.StartAgentRoomSession({ ...params, Host: this.closeSessionWhenAgentLeaves(createdSessionID, user, provider) });
    } catch (error) {
      await this.sessionManager.CloseSessionForFailedStart(createdSessionID, user, provider);
      throw error;
    }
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
