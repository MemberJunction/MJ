// type-graphql decorators on the resolver call Reflect.getMetadata, which only exists when this polyfill
// is loaded first. Vitest does not bring it in automatically — this MUST precede the resolver import.
import 'reflect-metadata';

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { ArtifactPermissionEngine, ConversationEngine, type MJAIAgentSessionEntity } from '@memberjunction/core-entities';
import type { BridgeDisconnectReason } from '@memberjunction/ai-bridge-base';
import type { AgentRoomSession, StartAgentRoomSessionParams } from '@memberjunction/livekit-room-server';

// Mock the server-side LiveKit services so the thin resolver is tested in isolation (no LiveKit creds).
const h = vi.hoisted(() => ({
  mintClientToken: vi.fn(async (room: string, identity: string) => ({
    ServerUrl: 'wss://x.livekit.cloud',
    Token: `jwt-${identity}`,
    Identity: identity,
    RoomName: room,
  })),
  startAgentRoomSession: vi.fn(
    async (_params: StartAgentRoomSessionParams): Promise<AgentRoomSession> => ({ SessionBridgeID: 'bridge-std', RoomName: 'room-std', ServerUrl: 'wss://x.livekit.cloud' }),
  ),
  handoffDeps: { AgentStarter: undefined as undefined | ((req: Record<string, unknown>) => Promise<{ SessionBridgeID: string }>) },
  startRecording: vi.fn(async () => ({ EgressID: 'eg-1', RoomName: 'room-1', Status: 'EGRESS_ACTIVE' })),
  getRoomTurnState: vi.fn((room: string): unknown => (room === 'busy-room' ? { RoomId: room, Agents: [] } : null)),
  setTurnToolBinder: vi.fn(),
  setAgentVisionResolver: vi.fn(),
  setFailedStartRecorder: vi.fn(),
  getBridgeRuntime: vi.fn(),
  stopRecording: vi.fn(async () => ({ EgressID: 'eg-1', RoomName: 'room-1', Status: 'EGRESS_COMPLETE', OutputLocation: 'room-1/seg-1.mp4', OutputDurationMs: 32_000 })),
  pauseMeetingRecording: vi.fn(async (roomName: string, egressID?: string) => ({
    EgressID: egressID ?? 'eg-1',
    RoomName: roomName,
    Status: 'EGRESS_COMPLETE',
    OutputLocation: `${roomName}/seg-1.mp4`,
    OutputSizeBytes: 2048,
    OutputDurationMs: 28_000,
    SegmentID: 'seg-1',
    SegmentIndex: 1,
    RecordingMode: 'Composite',
    Paused: true,
  })),
  setRoomE2EE: vi.fn(async () => null),
  updateRoomE2EEState: vi.fn(async () => ({ Success: true })),
  setAgentVision: vi.fn(async (): Promise<{ Success: boolean; NotInRoom?: boolean; ErrorMessage?: string }> => ({ Success: true })),
  writeConsentAudit: vi.fn(async () => undefined),
  getRoomForEgress: vi.fn(async (_id: string): Promise<string | undefined> => 'room-1'),
  stopAgentRoomSession: vi.fn(async (_sessionBridgeID: string, _reason?: BridgeDisconnectReason): Promise<boolean> => true),
  stopAllAgentsInRoom: vi.fn(async (_roomName: string, _reason?: BridgeDisconnectReason): Promise<number> => 1),
  getRoomForBridge: vi.fn((_id: string): string | undefined => 'room-1'),
  sessionClosedHook: vi.fn(async () => undefined),
  broadcastModerationEvent: vi.fn(async () => ({ Success: true })),
  broadcastCallControlEvent: vi.fn(async (): Promise<{ Success: boolean; ErrorMessage?: string }> => ({ Success: true })),
  getAgentsInRoom: vi.fn((_roomName: string): Array<Record<string, unknown>> => []),
}));

// These two are instantiated with `new` by the resolver, so they must be constructible. They were
// `vi.fn(() => ({...}))`, which vitest 3 tolerated as a constructor but vitest 4 rejects with
// "is not a constructor" — classes express the intent and work under both.
vi.mock('@memberjunction/livekit-room-server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/livekit-room-server')>();
  return {
  ...actual,
  LiveKitTokenService: class {
    MintClientToken = h.mintClientToken;
  },
  // SetSessionFactory is exercised by the resolver's module-load binding of the realtime-session factory.
  LiveKitAgentRoomCoordinator: {
    Instance: {
      StartAgentRoomSession: h.startAgentRoomSession,
      SetSessionFactory: vi.fn(),
      SetTurnToolBinder: h.setTurnToolBinder,
      SetAgentVisionResolver: h.setAgentVisionResolver,
      SetFailedStartRecorder: h.setFailedStartRecorder,
      GetRoomTurnState: h.getRoomTurnState,
      StopAgentRoomSession: h.stopAgentRoomSession,
      StopAllAgentsInRoom: h.stopAllAgentsInRoom,
      GetRoomForBridge: h.getRoomForBridge,
      GetAgentsInRoom: h.getAgentsInRoom,
    },
  },
  LiveKitUserIdentity: (id: string) => `user-${id}`.toLowerCase(),
  RoomHandoffEngine: { Instance: { Deps: h.handoffDeps } },
  LiveKitEgressService: class {
    StartRoomRecording = h.startRecording;
    StopRecording = h.stopRecording;
    GetRoomForEgress = h.getRoomForEgress;
  },
  RoomAuthorizationService: (() => {
    let testAuthorizer: ((roomName: string, user: unknown, provider?: unknown) => Promise<{ Authorized: boolean; Reason?: string }>) | undefined = undefined;
    return {
      Instance: {
        AuthorizeRoomAccess: vi.fn(async (roomName: string, user: unknown, provider?: unknown) => {
          if (testAuthorizer) {
            return await testAuthorizer(roomName, user, provider);
          }
          return { Authorized: true };
        }),
        SetAuthorizerForTesting: vi.fn((fn?: (roomName: string, user: unknown, provider?: unknown) => Promise<{ Authorized: boolean; Reason?: string }>) => {
          testAuthorizer = fn;
        }),
      },
    };
  })(),
  LiveKitParticipantService: class {
    SetAgentVision = h.setAgentVision;
    RemoveParticipant = vi.fn(async () => ({ Success: true }));
    BroadcastModerationEvent = h.broadcastModerationEvent;
    BroadcastCallControlEvent = h.broadcastCallControlEvent;
    UpdateRoomE2EEState = h.updateRoomE2EEState;
    IsConfigured = true;
  },
  LiveKitRoomRegistryService: {
    Instance: {
      GetTurnState: vi.fn(async () => null),
      AdjustSessionBridgeCount: vi.fn(async () => null),
      SetRoomE2EE: h.setRoomE2EE,
    },
  },
  };
});

// Mock the consent audit writer so the thin resolver is tested in isolation. Its own behavior is covered by
// agentVisionConsentAudit.test.ts.
vi.mock('../resolvers/agentVisionConsentAudit', () => ({
  WriteAgentVisionConsentAudit: h.writeConsentAudit,
}));

// Mock the agent factory so importing the resolver doesn't pull the heavy @memberjunction/ai-agents graph
// into this thin resolver test (the binding only needs the symbol to exist).
vi.mock('@memberjunction/ai-agents', () => ({
  CreateBridgeRealtimeSession: vi.fn(),
  CreateBridgeSessionTranscriptSink: vi.fn((opts: unknown) => ({ _sinkOpts: opts })),
  FinalizeBridgeCoAgentRuns: vi.fn(),
  GetRealtimeModelVoices: vi.fn(),
  CreateBridgeRoomTranscriptSink: vi.fn(),
  GetBridgeRealtimeRuntime: h.getBridgeRuntime,
  // SessionManager's constructor defaults to `new RealtimeClientSessionService()` when this resolver
  // doesn't inject one (it never finalizes client-direct co-agent runs itself) — the mock must still
  // export the class so that default construction doesn't throw.
  RealtimeClientSessionService: class {
    FinalizeCoAgentRun = vi.fn(async () => undefined);
  },
  // SessionManager.CloseSession tells the channel-plugin host a session closed and evicts its mint snapshot.
  RealtimeChannelServerHost: { Instance: { OnSessionClosed: h.sessionClosedHook } },
  RealtimeMintSnapshotRegistry: { Instance: { Delete: vi.fn() } },
}));

// Mock the meeting-recording registration so the thin resolver is tested in isolation (no MJStorage /
// core-entities graph). Its own behavior is covered by meetingRecordingRegistration.test.ts.
vi.mock('../resolvers/meetingRecordingRegistration', () => ({
  RegisterMeetingRecordingFile: vi.fn(async () => ({ Success: true, RecordingFileID: 'file-1', ConversationID: 'conv-1' })),
    get registerMeetingRecordingFile() { return this.RegisterMeetingRecordingFile; },
  CorrelateRecordingStart: vi.fn(async () => true),
    get correlateRecordingStart() { return this.CorrelateRecordingStart; },
}));

// Mock the recording start so the resolver is tested without MJStorage; the storage resolution itself is covered by
// meetingRecordingStorage.test.ts.
vi.mock('../resolvers/meetingRecordingStorage', () => ({
  StartMeetingRoomRecording: vi.fn(async (roomName: string, _user: unknown, _provider: unknown, layout?: string) => h.startRecording({ RoomName: roomName, Layout: layout })),
  PauseMeetingRoomRecording: vi.fn(async (roomName: string, egressID?: string) => h.pauseMeetingRecording(roomName, egressID)),
  ResumeMeetingRoomRecording: vi.fn(async (roomName: string, _user: unknown, _provider: unknown, opts?: unknown) => h.startRecording({ RoomName: roomName, Options: opts })),
}));

import { buildSchema, Query, Resolver } from 'type-graphql';
import type { GraphQLObjectType } from 'graphql';
import { GetRealtimeModelVoices } from '@memberjunction/ai-agents';
import { RegisterMeetingRecordingFile } from '../resolvers/meetingRecordingRegistration';
import { StartMeetingRoomRecording } from '../resolvers/meetingRecordingStorage';
import { RealtimeBridgeResolver, LiveKitRoomAgentInfo, MintLiveKitClientTokenInput, LiveKitRecordingInput, PauseLiveKitRecordingInput, SetLiveKitAgentVisionInput, StartLiveKitAgentRoomSessionInput, RealtimeModelVoicesResult } from '../resolvers/RealtimeBridgeResolver';
import { RoomAuthorizationService } from '@memberjunction/livekit-room-server';
import type { AppContext } from '../types.js';
import type { SessionManager } from '../agentSessions/SessionManager.js';

/** A resolver subclass that supplies a fake authenticated user (GetUserFromPayload is protected). */
class TestableResolver extends RealtimeBridgeResolver {
  public user: UserInfo | undefined = { ID: 'U1', Name: 'Amith', Email: 'amith@x.com' } as unknown as UserInfo;
  protected override GetUserFromPayload(): UserInfo | undefined {
    return this.user;
  }
}

/** The resolver's own session manager (a private field), so a test can stand in for or watch the writes it makes. */
const sessionManagerOf = (resolver: RealtimeBridgeResolver): SessionManager =>
  (resolver as unknown as { sessionManager: SessionManager }).sessionManager;

const ctx = {} as AppContext;

// The resolver module installs the binder once, as it loads. `restoreMocks` clears call history before each test,
// so take it now rather than reading `mock.calls` inside a test.
type TurnToolBinderFn = (session: object, handler: object) => void;
const installedTurnToolBinder = h.setTurnToolBinder.mock.calls[0]?.[0] as TurnToolBinderFn | undefined;
type AgentVisionResolverFn = (session: object) => boolean;
const installedAgentVisionResolver = h.setAgentVisionResolver.mock.calls[0]?.[0] as AgentVisionResolverFn | undefined;
type FailedStartRecorderFn = (session: object, error: string) => Promise<void>;
const installedFailedStartRecorder = h.setFailedStartRecorder.mock.calls[0]?.[0] as FailedStartRecorderFn | undefined;

describe('RealtimeBridgeResolver', () => {
  let resolver: TestableResolver;

  beforeEach(() => {
    resolver = new TestableResolver();
    h.setAgentVision.mockClear();
    h.writeConsentAudit.mockClear();
    RoomAuthorizationService.Instance.SetAuthorizerForTesting(async () => ({ Authorized: true }));
  });

  describe('MintLiveKitClientToken', () => {
    it('derives the participant identity from the user and returns the token', async () => {
      const input = Object.assign(new MintLiveKitClientTokenInput(), { RoomName: 'room-1', DisplayName: 'Amith' });
      const result = await resolver.MintLiveKitClientToken(input, ctx);
      expect(result.Success).toBe(true);
      expect(result.Identity).toBe('user-u1'); // lowercased user-${ID}
      expect(result.Token).toBe('jwt-user-u1');
      expect(result.RoomName).toBe('room-1');
      expect(h.mintClientToken).toHaveBeenCalledWith('room-1', 'user-u1', 'Amith');
    });

    it('fails cleanly when there is no authenticated user', async () => {
      resolver.user = undefined;
      const input = Object.assign(new MintLiveKitClientTokenInput(), { RoomName: 'room-1' });
      const result = await resolver.MintLiveKitClientToken(input, ctx);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/current user/i);
      expect(result.RoomName).toBe('room-1');
    });
  });

  describe('GetLiveKitRoomTurnState', () => {
    it('serves a room\'s snapshot as JSON for the typed client to parse', async () => {
      const result = await resolver.GetLiveKitRoomTurnState('busy-room', ctx);
      expect(result.Success).toBe(true);
      expect(JSON.parse(result.StateJSON as string)).toEqual({ RoomId: 'busy-room', Agents: [] });
    });

    it('reports success with no state when the room holds no agents', async () => {
      const result = await resolver.GetLiveKitRoomTurnState('empty-room', ctx);
      expect(result).toEqual({ Success: true, StateJSON: undefined });
    });

    it('requires an authenticated user', async () => {
      resolver.user = undefined;
      const result = await resolver.GetLiveKitRoomTurnState('busy-room', ctx);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/current user/i);
    });

    it('turns a failure into a structured error instead of throwing', async () => {
      h.getRoomTurnState.mockImplementationOnce(() => {
        throw new Error('boom');
      });
      const result = await resolver.GetLiveKitRoomTurnState('busy-room', ctx);
      expect(result).toMatchObject({ Success: false, ErrorMessage: 'boom' });
    });
  });

  describe('turn-taking tool binding', () => {
    it('installs the engine\'s tool handler as the model session runtime\'s local tool handler', () => {
      const binder = installedTurnToolBinder!;
      const setLocalToolHandler = vi.fn();
      h.getBridgeRuntime.mockReturnValueOnce({ SetLocalToolHandler: setLocalToolHandler });
      const session = {};
      const handler = {};
      binder(session, handler);
      expect(h.getBridgeRuntime).toHaveBeenCalledWith(session);
      expect(setLocalToolHandler).toHaveBeenCalledWith(handler);
    });

    it('does not throw when the session has no bridge runtime', () => {
      const binder = installedTurnToolBinder!;
      h.getBridgeRuntime.mockReturnValueOnce(undefined);
      expect(() => binder({}, {})).not.toThrow();
    });
  });

  describe('agent vision binding', () => {
    it("says an agent watches meetings exactly when its session runtime says so", () => {
      const resolve = installedAgentVisionResolver!;
      const session = {};
      h.getBridgeRuntime.mockReturnValueOnce({ WatchesMeetingVideo: true });
      expect(resolve(session)).toBe(true);
      expect(h.getBridgeRuntime).toHaveBeenCalledWith(session);
      h.getBridgeRuntime.mockReturnValueOnce({ WatchesMeetingVideo: false });
      expect(resolve(session)).toBe(false);
    });

    it('says no for a session with no bridge runtime', () => {
      h.getBridgeRuntime.mockReturnValueOnce(undefined);
      expect(installedAgentVisionResolver!({})).toBe(false);
    });
  });

  describe('failed start binding', () => {
    it("finalizes the model session's co-agent run as failed, with the start's error", async () => {
      const finalize = vi.fn(async () => undefined);
      h.getBridgeRuntime.mockReturnValueOnce({ Finalize: finalize });
      const session = {};

      await installedFailedStartRecorder!(session, 'Failed to create AIAgentSessionBridge: denied');

      expect(h.getBridgeRuntime).toHaveBeenCalledWith(session);
      expect(finalize).toHaveBeenCalledWith(false, 'Failed to create AIAgentSessionBridge: denied');
    });

    it('does nothing for a session with no bridge runtime', async () => {
      h.getBridgeRuntime.mockReturnValueOnce(undefined);
      await expect(installedFailedStartRecorder!({}, 'mint failed')).resolves.toBeUndefined();
    });
  });

  describe('recording', () => {
    it('starts a recording and maps the result', async () => {
      const input = Object.assign(new LiveKitRecordingInput(), { RoomName: 'room-1', Layout: 'grid' });
      const result = await resolver.StartLiveKitRecording(input, ctx);
      expect(result.Success).toBe(true);
      expect(result.EgressID).toBe('eg-1');
      expect(result.Status).toBe('EGRESS_ACTIVE');
      expect(StartMeetingRoomRecording).toHaveBeenCalledWith('room-1', resolver.user, null, {
        Layout: 'grid',
        RecordingMode: 'Composite',
        E2EEEnabled: undefined,
      }); // this suite's context has no provider
    });

    it('stops a recording, registers the MP4, and returns the RecordingFileID', async () => {
      const result = await resolver.StopLiveKitRecording('eg-1', ctx);
      expect(result.Success).toBe(true);
      expect(result.Status).toBe('EGRESS_COMPLETE');
      // The registration mock returns a file id, which the resolver surfaces on the result.
      expect(result.RecordingFileID).toBe('file-1');
    });

    it('refuses to stop a recording when user is unauthorized for the room', async () => {
      RoomAuthorizationService.Instance.SetAuthorizerForTesting(async () => ({
        Authorized: false,
        Reason: 'Not allowed to access this room',
      }));
      const result = await resolver.StopLiveKitRecording('eg-1', ctx);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/Not allowed to access this room/);
    });

    it('refuses to stop a recording when room cannot be determined for egress ID', async () => {
      h.getRoomForEgress.mockResolvedValueOnce(undefined);
      const result = await resolver.StopLiveKitRecording('unknown-egress', ctx);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/Unable to determine room/);
    });

    it('requires an authenticated user to record', async () => {
      resolver.user = undefined;
      const input = Object.assign(new LiveKitRecordingInput(), { RoomName: 'room-1' });
      const result = await resolver.StartLiveKitRecording(input, ctx);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/current user/i);
    });

    it('P0-1: refuses cross-room PauseLiveKitRoomRecording with FORBIDDEN and never registers victim file', async () => {
      vi.mocked(RegisterMeetingRecordingFile).mockClear();
      h.pauseMeetingRecording.mockRejectedValueOnce(new Error("FORBIDDEN: Recording egress 'eg-victim' does not belong to room 'room-attacker'."));

      const input = Object.assign(new PauseLiveKitRecordingInput(), { RoomName: 'room-attacker', EgressID: 'eg-victim' });
      const result = await resolver.PauseLiveKitRoomRecording(input, ctx);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/FORBIDDEN/);
      expect(RegisterMeetingRecordingFile).not.toHaveBeenCalled();
    });

    it('P0-1: refuses StopLiveKitRecording with FORBIDDEN when LiveKit egress room disagrees with MeetingRecordingSegment room', async () => {
      h.getRoomForEgress.mockResolvedValueOnce('room-livekit-a');
      h.stopRecording.mockClear();
      const mismatchProvider = {
        RunView: vi.fn(async (params: { EntityName: string }) => {
          if (params.EntityName === 'MJ: Meeting Recording Segments') {
            return { Success: true, Results: [{ MeetingID: 'mtg-b' }] };
          }
          if (params.EntityName === 'MJ: Meetings') {
            return { Success: true, Results: [{ RoomName: 'room-segment-b' }] };
          }
          return { Success: true, Results: [] };
        }),
      } as unknown as IMetadataProvider;
      const providerCtx = { providers: [{ type: 'Read-Write', provider: mismatchProvider }] } as unknown as AppContext;

      const res = await resolver.StopLiveKitRecording('eg-mismatch', providerCtx);
      expect(res.Success).toBe(false);
      expect(res.ErrorMessage).toMatch(/FORBIDDEN/);
      expect(h.stopRecording).not.toHaveBeenCalled();
    });

    it('P2: authorizeHostRecordingMutation fails closed when meeting lookup fails or meeting load returns null', async () => {
      const failingProvider = {
        RunView: vi.fn(async () => ({ Success: false, Results: [], ErrorMessage: 'DB timeout' })),
      } as unknown as IMetadataProvider;
      const failCtx = { providers: [{ type: 'Read-Write', provider: failingProvider }] } as unknown as AppContext;

      const input = Object.assign(new LiveKitRecordingInput(), { RoomName: 'mj-mtg-fail-closed' });
      const res = await resolver.StartLiveKitRecording(input, failCtx);
      expect(res.Success).toBe(false);
      expect(res.ErrorMessage).toMatch(/FORBIDDEN|Unable to verify/i);
    });

    it('P1-3: forwards OutputDurationMs from PauseLiveKitRoomRecording and StopLiveKitRecording into RegisterMeetingRecordingFile', async () => {
      vi.mocked(RegisterMeetingRecordingFile).mockClear();
      const pauseInput = Object.assign(new PauseLiveKitRecordingInput(), { RoomName: 'room-1', EgressID: 'eg-1' });
      const pauseRes = await resolver.PauseLiveKitRoomRecording(pauseInput, ctx);
      expect(pauseRes.Success).toBe(true);
      expect(RegisterMeetingRecordingFile).toHaveBeenCalledWith(
        expect.objectContaining({ EgressID: 'eg-1', OutputDurationMs: 28_000, OutputSizeBytes: 2048 }),
        resolver.user,
        null,
      );

      vi.mocked(RegisterMeetingRecordingFile).mockClear();
      const stopRes = await resolver.StopLiveKitRecording('eg-1', ctx);
      expect(stopRes.Success).toBe(true);
      expect(RegisterMeetingRecordingFile).toHaveBeenCalledWith(
        expect.objectContaining({ EgressID: 'eg-1', OutputDurationMs: 32_000 }),
        resolver.user,
        null,
      );
    });

    it('P1-4: persists server-authoritative E2EE state when MintLiveKitClientToken receives E2EEEnabled: true', async () => {
      h.setRoomE2EE.mockClear();
      const mintInput = Object.assign(new MintLiveKitClientTokenInput(), { RoomName: 'room-e2ee-mint', E2EEEnabled: true });
      const mintRes = await resolver.MintLiveKitClientToken(mintInput, ctx);
      expect(mintRes.Success).toBe(true);
      expect(h.setRoomE2EE).toHaveBeenCalledWith('room-e2ee-mint', true, expect.anything(), null);
      expect(h.updateRoomE2EEState).toHaveBeenCalledWith('room-e2ee-mint', true);
    });
  });

  describe('SetLiveKitAgentVision', () => {
    const choose = (allow: boolean) => Object.assign(new SetLiveKitAgentVisionInput(), { RoomName: 'room-1', Allow: allow });

    it("records the signed-in user's own choice, as their participant identity, and audits it", async () => {
      const result = await resolver.SetLiveKitAgentVision(choose(true), ctx);
      expect(result).toEqual({ Success: true });
      expect(h.setAgentVision).toHaveBeenCalledWith('room-1', 'user-u1', true);
      expect(h.writeConsentAudit).toHaveBeenCalledWith(
        { User: resolver.user, RoomName: 'room-1', Allow: true, Applied: true, ErrorMessage: undefined },
        null,
      );
    });

    it('passes a withdrawal through as it is', async () => {
      await resolver.SetLiveKitAgentVision(choose(false), ctx);
      expect(h.setAgentVision).toHaveBeenCalledWith('room-1', 'user-u1', false);
    });

    it('says when the user is not in the room, and audits the refusal', async () => {
      h.setAgentVision.mockResolvedValueOnce({ Success: false, NotInRoom: true, ErrorMessage: 'user-u1 is not in room room-1.' });
      const result = await resolver.SetLiveKitAgentVision(choose(true), ctx);
      expect(result).toEqual({ Success: false, ErrorMessage: 'You are not in this room.' });
      expect(h.writeConsentAudit).toHaveBeenCalledWith(expect.objectContaining({ Applied: false, ErrorMessage: 'user-u1 is not in room room-1.' }), null);
    });

    it("passes LiveKit's other refusals on", async () => {
      h.setAgentVision.mockResolvedValueOnce({ Success: false, ErrorMessage: 'LiveKit is not configured on this server.' });
      const result = await resolver.SetLiveKitAgentVision(choose(true), ctx);
      expect(result).toEqual({ Success: false, ErrorMessage: 'LiveKit is not configured on this server.' });
    });

    it('does nothing without an authenticated user', async () => {
      resolver.user = undefined;
      const result = await resolver.SetLiveKitAgentVision(choose(true), ctx);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/current user/i);
      expect(h.setAgentVision).not.toHaveBeenCalled();
      expect(h.writeConsentAudit).not.toHaveBeenCalled();
    });

    it('refuses, and audits the refusal, when the user may not enter the room', async () => {
      RoomAuthorizationService.Instance.SetAuthorizerForTesting(async () => ({ Authorized: false, Reason: 'User is not authorized for this room.' }));
      const result = await resolver.SetLiveKitAgentVision(choose(true), ctx);
      expect(result).toEqual({ Success: false, ErrorMessage: 'User is not authorized for this room.' });
      expect(h.setAgentVision).not.toHaveBeenCalled();
      expect(h.writeConsentAudit).toHaveBeenCalledWith(
        expect.objectContaining({ Allow: true, Applied: false, ErrorMessage: 'User is not authorized for this room.' }),
        null,
      );
    });

    it('applies a withdrawal without the room check, so a cancelled meeting cannot keep an agent watching', async () => {
      const authorizer = vi.fn(async () => ({ Authorized: false, Reason: 'Meeting is cancelled.' }));
      RoomAuthorizationService.Instance.SetAuthorizerForTesting(authorizer);
      const result = await resolver.SetLiveKitAgentVision(choose(false), ctx);
      expect(result).toEqual({ Success: true });
      expect(authorizer).not.toHaveBeenCalled();
      expect(h.setAgentVision).toHaveBeenCalledWith('room-1', 'user-u1', false);
      expect(h.writeConsentAudit).toHaveBeenCalledWith(expect.objectContaining({ Allow: false, Applied: true }), null);
    });
  });

  describe('StartLiveKitAgentRoomSession with handoff', () => {
    const input = (over: Partial<StartLiveKitAgentRoomSessionInput> = {}) =>
      Object.assign(new StartLiveKitAgentRoomSessionInput(), { RoomName: 'room-h', AgentID: 'co-agent', TargetAgentID: 'target-agent', AgentName: 'Sage', AgentSessionID: 'AS1', ...over });

    beforeEach(() => {
      h.startAgentRoomSession.mockClear();
      h.mintClientToken.mockClear();
      h.handoffDeps.AgentStarter = undefined;
    });

    it('starts the agent through the handoff-capable starter when asked, naming the signed-in user as the caller, and returns a token for the same room', async () => {
      const starter = vi.fn(async () => ({ SessionBridgeID: 'bridge-h' }));
      h.handoffDeps.AgentStarter = starter;
      const result = await resolver.StartLiveKitAgentRoomSession(input({ EnableHandoff: true, RealtimeVoice: 'echo' }), ctx);
      expect(result).toMatchObject({ Success: true, SessionBridgeID: 'bridge-h', RoomName: 'room-h', ClientToken: 'jwt-user-u1', Identity: 'user-u1' });
      expect(starter).toHaveBeenCalledWith(
        expect.objectContaining({ RoomName: 'room-h', AgentID: 'target-agent', AgentName: 'Sage', CallerLabel: 'Amith', RealtimeVoice: 'echo' }),
      );
      expect(h.startAgentRoomSession).not.toHaveBeenCalled();
    });

    it('forwards the caller-picked PreferredAvatarId to the handoff-capable starter', async () => {
      const starter = vi.fn(async () => ({ SessionBridgeID: 'bridge-h' }));
      h.handoffDeps.AgentStarter = starter;
      await resolver.StartLiveKitAgentRoomSession(input({ EnableHandoff: true, PreferredAvatarId: 'Avery' }), ctx);
      expect(starter).toHaveBeenCalledWith(expect.objectContaining({ PreferredAvatarId: 'Avery' }));
    });

    it('forwards the caller-picked PreferredAvatarId to the standard coordinator start', async () => {
      await resolver.StartLiveKitAgentRoomSession(input({ PreferredAvatarId: 'Avery' }), ctx);
      expect(h.startAgentRoomSession).toHaveBeenCalledWith(expect.objectContaining({ PreferredAvatarId: 'Avery' }));
    });

    it('leaves PreferredAvatarId unset when the caller picked none (the agent keeps its own avatar)', async () => {
      await resolver.StartLiveKitAgentRoomSession(input(), ctx);
      expect(h.startAgentRoomSession.mock.calls[0][0].PreferredAvatarId).toBeUndefined();
    });

    it('falls back to the standard room start when handoff is requested but the server cannot do it', async () => {
      const result = await resolver.StartLiveKitAgentRoomSession(input({ EnableHandoff: true }), ctx);
      expect(result).toMatchObject({ Success: true, SessionBridgeID: 'bridge-std' });
      expect(h.startAgentRoomSession).toHaveBeenCalledTimes(1);
    });

    it('does not touch the handoff starter unless asked', async () => {
      const starter = vi.fn(async () => ({ SessionBridgeID: 'bridge-h' }));
      h.handoffDeps.AgentStarter = starter;
      await resolver.StartLiveKitAgentRoomSession(input(), ctx);
      expect(starter).not.toHaveBeenCalled();
      expect(h.startAgentRoomSession).toHaveBeenCalledTimes(1);
    });

    it('reports a failure to start the handoff-capable agent instead of silently starting a plain one', async () => {
      h.handoffDeps.AgentStarter = vi.fn(async () => {
        throw new Error('All agent lines are busy right now.');
      });
      const result = await resolver.StartLiveKitAgentRoomSession(input({ EnableHandoff: true }), ctx);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toContain('busy');
      expect(h.startAgentRoomSession).not.toHaveBeenCalled();
    });

    it("fails before the handoff-capable agent joins when the user's token can't be minted", async () => {
      const starter = vi.fn(async () => ({ SessionBridgeID: 'bridge-h' }));
      h.handoffDeps.AgentStarter = starter;
      h.mintClientToken.mockRejectedValueOnce(new Error('LiveKitTokenService is not configured.'));

      const result = await resolver.StartLiveKitAgentRoomSession(input({ EnableHandoff: true }), ctx);

      expect(result).toMatchObject({ Success: false, ErrorMessage: 'LiveKitTokenService is not configured.', SessionBridgeID: '' });
      expect(starter).not.toHaveBeenCalled();
    });

    it('requires an authenticated user', async () => {
      resolver.user = undefined;
      const result = await resolver.StartLiveKitAgentRoomSession(input({ EnableHandoff: true }), ctx);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/current user/i);
    });
  });

  describe('the agent session it created closes when the agent leaves the room (#5356) or fails to start (#5308)', () => {
    /** One `MJ: AI Agent Sessions` row in the fake database. */
    interface SessionRow {
      ID: string;
      Status: string;
      ClosedAt: Date | null;
      CloseReason: string | null;
      ConversationID: string | null;
      Config_: string | null;
    }

    /** An `MJ: AI Agent Sessions` entity over the fake database: `Load` reads a row, `Save` writes it back. */
    class FakeSessionEntity implements SessionRow {
      public ID = '';
      public Status = '';
      public ClosedAt: Date | null = null;
      public CloseReason: string | null = null;
      public ConversationID: string | null = null;
      public Config_: string | null = null;

      constructor(private readonly rows: Map<string, SessionRow>) {}

      public async Load(id: string): Promise<boolean> {
        const row = this.rows.get(id);
        if (!row) {
          return false;
        }
        Object.assign(this, row);
        return true;
      }

      public async Save(): Promise<boolean> {
        const { ID, Status, ClosedAt, CloseReason, ConversationID, Config_ } = this;
        this.rows.set(ID, { ID, Status, ClosedAt, CloseReason, ConversationID, Config_ });
        return true;
      }
    }

    /**
     * Stands in for the room coordinator and the bridge engine: a stop runs the stopped agent's end-of-session hook before
     * it resolves, as the engine does once the bridge row is terminal.
     */
    class FakeRooms {
      private readonly agents = new Map<string, StartAgentRoomSessionParams>();
      private seq = 0;

      public readonly Start = async (params: StartAgentRoomSessionParams): Promise<AgentRoomSession> => {
        const id = `bridge-${++this.seq}`;
        this.agents.set(id, params);
        return { SessionBridgeID: id, RoomName: params.RoomName, ServerUrl: 'wss://x.livekit.cloud' };
      };

      public readonly Stop = async (sessionBridgeID: string, reason: BridgeDisconnectReason = 'Explicit'): Promise<boolean> =>
        this.End(sessionBridgeID, reason);

      public readonly StopAll = async (roomName: string, reason: BridgeDisconnectReason = 'Explicit'): Promise<number> => {
        const ids = [...this.agents].filter(([, params]) => params.RoomName === roomName).map(([id]) => id);
        for (const id of ids) {
          await this.End(id, reason);
        }
        return ids.length;
      };

      /** The agent's bridge ends: stopped, or on its own (everyone left, the model session was lost). */
      public async End(sessionBridgeID: string, reason: BridgeDisconnectReason): Promise<boolean> {
        const params = this.agents.get(sessionBridgeID);
        if (!params) {
          return false;
        }
        this.agents.delete(sessionBridgeID);
        await params.Host?.OnSessionEnded?.(reason);
        return true;
      }

      /** How many agents are in the room now. */
      public AgentsIn(roomName: string): number {
        return [...this.agents.values()].filter((params) => params.RoomName === roomName).length;
      }
    }

    const sessions = new Map<string, SessionRow>();
    const db = {
      GetEntityObject: async (entityName: string) => {
        if (entityName !== 'MJ: AI Agent Sessions') {
          throw new Error(`Unexpected entity ${entityName}`);
        }
        return new FakeSessionEntity(sessions);
      },
      RunView: async () => ({ Success: true, Results: [] }), // the sessions have no channel rows to disconnect
    } as unknown as IMetadataProvider;
    const dbCtx = { providers: [{ type: 'Read-Write', provider: db }] } as unknown as AppContext;
    let rooms: FakeRooms;

    const addSession = (id: string): void => {
      sessions.set(id, { ID: id, Status: 'Active', ClosedAt: null, CloseReason: null, ConversationID: null, Config_: null });
    };
    const start = (over: Partial<StartLiveKitAgentRoomSessionInput> = {}) =>
      resolver.StartLiveKitAgentRoomSession(
        Object.assign(new StartLiveKitAgentRoomSessionInput(), { RoomName: 'meet-room', AgentID: 'co-agent', TargetAgentID: 'target-agent', AgentName: 'Sage', ...over }),
        dbCtx,
      );

    beforeEach(() => {
      sessions.clear();
      rooms = new FakeRooms();
      h.startAgentRoomSession.mockImplementation(rooms.Start);
      h.stopAgentRoomSession.mockImplementation(rooms.Stop);
      h.stopAllAgentsInRoom.mockImplementation(rooms.StopAll);
      let created = 0;
      vi.spyOn(sessionManagerOf(resolver), 'CreateSession').mockImplementation(async () => {
        const id = `AS-${++created}`;
        addSession(id);
        return { ID: id } as unknown as MJAIAgentSessionEntity;
      });
    });

    afterEach(() => {
      // Back to the file's defaults for the blocks that follow.
      h.startAgentRoomSession.mockReset();
      h.stopAgentRoomSession.mockReset();
      h.stopAllAgentsInRoom.mockReset();
    });

    it('closes it at once when the agent is stopped, as Explicit', async () => {
      const started = await start();
      expect(started.Success).toBe(true);
      expect(sessions.get('AS-1')?.Status).toBe('Active');

      expect(await resolver.StopLiveKitAgentRoomSession(started.SessionBridgeID, dbCtx)).toBe(true);

      expect(sessions.get('AS-1')).toMatchObject({ Status: 'Closed', CloseReason: 'Explicit', ClosedAt: expect.any(Date) });
    });

    it("closes every agent's session when the meeting is ended", async () => {
      await start({ AgentName: 'Sage' });
      await start({ AgentName: 'Analyst', TargetAgentID: 'other-target' });

      expect(await resolver.EndLiveKitRoom('meet-room', dbCtx)).toBe(true);

      expect(sessions.get('AS-1')).toMatchObject({ Status: 'Closed', CloseReason: 'Explicit' });
      expect(sessions.get('AS-2')).toMatchObject({ Status: 'Closed', CloseReason: 'Explicit' });
    });

    it('closes it when the agent leaves on its own: everyone gone as Explicit, the model session lost as Error', async () => {
      const first = await start();
      const second = await start();

      await rooms.End(first.SessionBridgeID, 'HostEnded');
      await rooms.End(second.SessionBridgeID, 'Error');

      expect(sessions.get('AS-1')).toMatchObject({ Status: 'Closed', CloseReason: 'Explicit' });
      expect(sessions.get('AS-2')).toMatchObject({ Status: 'Closed', CloseReason: 'Error' });
    });

    it('closes it as the user who started the agent, whoever stops it', async () => {
      const starter = resolver.user;
      const started = await start();
      const close = vi.spyOn(sessionManagerOf(resolver), 'CloseSession');
      resolver.user = { ID: 'U2', Name: 'Second Participant', Email: 'second@example.com' } as unknown as UserInfo;

      await resolver.StopLiveKitAgentRoomSession(started.SessionBridgeID, dbCtx);

      expect(close).toHaveBeenCalledWith('AS-1', starter, db, 'Explicit');
    });

    it("leaves open a session the caller supplied: it is the caller's to close", async () => {
      addSession('AS-supplied');
      const started = await start({ AgentSessionID: 'AS-supplied' });

      await resolver.StopLiveKitAgentRoomSession(started.SessionBridgeID, dbCtx);

      expect(sessions.get('AS-supplied')?.Status).toBe('Active');
      expect(sessionManagerOf(resolver).CreateSession).not.toHaveBeenCalled();
    });

    // The coordinator's start throws once it has closed any model session it opened; the agent never joined, so no
    // end-of-session hook runs for it.
    it.each([
      ["the bot's token can't be minted", 'mint failed'],
      ["the bridge doesn't start", 'Failed to create AIAgentSessionBridge: the user may not create MJ: AI Agent Session Bridges'],
    ])('closes it at once, as Error, when the agent fails to start because %s', async (_why, startError) => {
      h.startAgentRoomSession.mockRejectedValueOnce(new Error(startError));
      const close = vi.spyOn(sessionManagerOf(resolver), 'CloseSession');

      const started = await start();

      expect(started).toMatchObject({ Success: false, ErrorMessage: startError });
      expect(sessions.get('AS-1')).toMatchObject({ Status: 'Closed', CloseReason: 'Error', ClosedAt: expect.any(Date) });
      expect(close).toHaveBeenCalledWith('AS-1', resolver.user, db, 'Error');
    });

    it('leaves a session the caller supplied as it was when the agent fails to start', async () => {
      addSession('AS-supplied');
      h.startAgentRoomSession.mockRejectedValueOnce(new Error('mint failed'));

      const started = await start({ AgentSessionID: 'AS-supplied' });

      expect(started.Success).toBe(false);
      expect(sessions.get('AS-supplied')?.Status).toBe('Active');
    });

    it("returns the start's own error when closing the session fails too, leaving the session to the janitor", async () => {
      h.startAgentRoomSession.mockRejectedValueOnce(new Error('mint failed'));
      vi.spyOn(sessionManagerOf(resolver), 'CloseSession').mockRejectedValue(new Error('database unreachable'));

      const started = await start();

      expect(started).toMatchObject({ Success: false, ErrorMessage: 'mint failed' });
      expect(sessions.get('AS-1')?.Status).toBe('Active');
    });

    // Minted after the agent joined, a token that couldn't be minted failed the start with the agent left in the room and
    // its session Active, and the UI got no bridge id to stop it by.
    it("starts nothing when the user's token can't be minted: no agent joins, no session is left Active", async () => {
      h.mintClientToken.mockRejectedValueOnce(new Error('LiveKitTokenService is not configured.'));

      const started = await start();

      expect(started).toMatchObject({ Success: false, ErrorMessage: 'LiveKitTokenService is not configured.' });
      expect(rooms.AgentsIn('meet-room')).toBe(0);
      expect([...sessions.values()].filter((row) => row.Status === 'Active')).toEqual([]);
    });
  });

  describe('Per-room authorization enforcement', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      RoomAuthorizationService.Instance.SetAuthorizerForTesting(async () => ({
        Authorized: false,
        Reason: 'User is not authorized for this room.',
      }));
    });

    it('MintLiveKitClientToken rejects unauthorized room access', async () => {
      const input = Object.assign(new MintLiveKitClientTokenInput(), { RoomName: 'private-room' });
      const result = await resolver.MintLiveKitClientToken(input, ctx);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toBe('User is not authorized for this room.');
      expect(h.mintClientToken).not.toHaveBeenCalled();
    });

    it('StartLiveKitAgentRoomSession rejects unauthorized room access', async () => {
      const input = Object.assign(new StartLiveKitAgentRoomSessionInput(), {
        RoomName: 'private-room',
        AgentID: 'agent-1',
      });
      const result = await resolver.StartLiveKitAgentRoomSession(input, ctx);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toBe('User is not authorized for this room.');
      expect(h.startAgentRoomSession).not.toHaveBeenCalled();
    });

    it('StopLiveKitAgentRoomSession rejects unauthorized room access', async () => {
      h.getRoomForBridge.mockReturnValueOnce('private-room');
      const result = await resolver.StopLiveKitAgentRoomSession('bridge-1', ctx);
      expect(result).toBe(false);
      expect(h.stopAgentRoomSession).not.toHaveBeenCalled();
    });

    it('StopLiveKitAgentRoomSession proceeds when room access is authorized', async () => {
      RoomAuthorizationService.Instance.SetAuthorizerForTesting(async () => ({ Authorized: true }));
      h.getRoomForBridge.mockReturnValueOnce('private-room');
      const result = await resolver.StopLiveKitAgentRoomSession('bridge-1', ctx);
      expect(result).toBe(true);
      expect(h.stopAgentRoomSession).toHaveBeenCalledWith('bridge-1', 'Explicit', resolver.user, null);
    });

    it('EndLiveKitRoom rejects unauthorized room access', async () => {
      const result = await resolver.EndLiveKitRoom('private-room', ctx);
      expect(result).toBe(false);
      expect(h.stopAllAgentsInRoom).not.toHaveBeenCalled();
    });

    it('EndLiveKitRoom proceeds when room access is authorized', async () => {
      RoomAuthorizationService.Instance.SetAuthorizerForTesting(async () => ({ Authorized: true }));
      const result = await resolver.EndLiveKitRoom('private-room', ctx);
      expect(result).toBe(true);
      expect(h.stopAllAgentsInRoom).toHaveBeenCalledWith('private-room', 'Explicit', resolver.user, null);
    });

    it('GetLiveKitRoomTurnState rejects unauthorized room access', async () => {
      const result = await resolver.GetLiveKitRoomTurnState('private-room', ctx);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toBe('User is not authorized for this room.');
    });

    it('InviteUsersToLiveKitRoom rejects unauthorized room access', async () => {
      const result = await resolver.InviteUsersToLiveKitRoom('private-room', ['user-2'], ctx);
      expect(result).toBe(false);
    });

    it('StartLiveKitRecording rejects unauthorized room access', async () => {
      const input = Object.assign(new LiveKitRecordingInput(), { RoomName: 'private-room' });
      const result = await resolver.StartLiveKitRecording(input, ctx);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toBe('User is not authorized for this room.');
      expect(h.startRecording).not.toHaveBeenCalled();
    });

    it('A-P0-1: applies @RefuseScopeLimitedPrincipals() middleware to MintLiveKitClientToken and StartLiveKitAgentRoomSession', async () => {
      const { IsRefusedToScopeLimitedPrincipals } = await import('../auth/scopeLimitedAccess.js');
      expect(IsRefusedToScopeLimitedPrincipals(RealtimeBridgeResolver, 'MintLiveKitClientToken')).toBe(true);
      expect(IsRefusedToScopeLimitedPrincipals(RealtimeBridgeResolver, 'StartLiveKitAgentRoomSession')).toBe(true);
    });

    it('B-P1-4 & B-P0-1: stamps host role on MintLiveKitClientToken when IsMeetingHost is true and broadcasts RecordingStopped on StopLiveKitRecording', async () => {
      RoomAuthorizationService.Instance.SetAuthorizerForTesting(async () => ({
        Authorized: true,
        IsMeetingHost: true,
      }));
      const mintInput = Object.assign(new MintLiveKitClientTokenInput(), { RoomName: 'host-room' });
      const mintRes = await resolver.MintLiveKitClientToken(mintInput, ctx);
      expect(mintRes.Success).toBe(true);
      expect(h.mintClientToken).toHaveBeenCalledWith('host-room', expect.any(String), expect.any(String), undefined, 'host');

      h.broadcastModerationEvent.mockClear();
      const stopRes = await resolver.StopLiveKitRecording('eg-1', ctx);
      expect(stopRes.Success).toBe(true);
      expect(h.broadcastModerationEvent).toHaveBeenCalledWith(
        'room-1',
        expect.objectContaining({ Action: 'RecordingStopped' }),
      );
    });
  });

  describe('GetLiveKitRoomAgents', () => {
    type BridgeRow = { ID: string; AgentSessionID: string; BotParticipantID: string | null };
    type SessionRow = { ID: string; Agent: string | null };
    const providerCtx = (bridges: BridgeRow[], sessions: SessionRow[], bridgeSuccess = true) => {
      const runView = vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
        if (params.EntityName === 'MJ: AI Agent Session Bridges') {
          return { Success: bridgeSuccess, Results: bridgeSuccess ? bridges : [], ErrorMessage: bridgeSuccess ? undefined : 'DB down' };
        }
        if (params.EntityName === 'MJ: AI Agent Sessions') {
          return { Success: true, Results: sessions };
        }
        return { Success: true, Results: [] };
      });
      const provider = { RunView: runView } as unknown as IMetadataProvider;
      return { runView, context: { providers: [{ type: 'Read-Write', provider }] } as unknown as AppContext };
    };

    beforeEach(() => {
      h.getAgentsInRoom.mockReset();
      h.getAgentsInRoom.mockReturnValue([]);
    });

    it('types TargetAgentID as a nullable string and the rest as required strings', async () => {
      const schema = await buildSchema({ resolvers: [RoomAgentsProbeResolver], validate: false });
      const fields = (schema.getType('LiveKitRoomAgentInfo') as GraphQLObjectType).getFields();
      expect(String(fields['SessionBridgeID'].type)).toBe('String!');
      expect(String(fields['AgentSessionID'].type)).toBe('String!');
      expect(String(fields['Name'].type)).toBe('String!');
      expect(String(fields['BotIdentity'].type)).toBe('String!');
      expect(String(fields['TargetAgentID'].type)).toBe('String');
    });

    it("returns this instance's live roster with the voiced target agent", async () => {
      h.getAgentsInRoom.mockReturnValue([
        { SessionBridgeID: 'b1', AgentSessionID: 's1', Names: ['Sage', 'sage'], BotIdentity: 'bot-s1', TargetAgentID: 't1' },
      ]);
      const { context } = providerCtx([], []);
      const result = await resolver.GetLiveKitRoomAgents('room-1', context);
      expect(h.getAgentsInRoom).toHaveBeenCalledWith('room-1');
      expect(result).toEqual([{ SessionBridgeID: 'b1', AgentSessionID: 's1', Name: 'Sage', BotIdentity: 'bot-s1', TargetAgentID: 't1' }]);
    });

    it('adds agents hosted by another instance from the durable bridge rows, named from their sessions, without duplicating local ones', async () => {
      h.getAgentsInRoom.mockReturnValue([{ SessionBridgeID: 'B1', AgentSessionID: 's1', Names: ['Sage'], BotIdentity: 'bot-s1', TargetAgentID: 't1' }]);
      const { context, runView } = providerCtx(
        [
          { ID: 'b1', AgentSessionID: 's1', BotParticipantID: 'bot-s1' }, // same bridge as the local one, different case
          { ID: 'b2', AgentSessionID: 's2', BotParticipantID: 'bot-s2' },
          { ID: 'b3', AgentSessionID: 's3', BotParticipantID: null },
        ],
        [{ ID: 's2', Agent: 'Demo' }],
      );
      const result = await resolver.GetLiveKitRoomAgents("room-'1", context);

      expect(result.map((a) => a.SessionBridgeID)).toEqual(['B1', 'b2', 'b3']);
      expect(result[1]).toEqual({ SessionBridgeID: 'b2', AgentSessionID: 's2', Name: 'Demo', BotIdentity: 'bot-s2' });
      expect(result[2].Name).toBe('Agent');
      expect(result[2].BotIdentity.length).toBeGreaterThan(0);
      const bridgeQuery = runView.mock.calls.find((c) => c[0].EntityName === 'MJ: AI Agent Session Bridges')?.[0];
      expect(bridgeQuery?.ExtraFilter).toContain("ExternalConnectionID = 'room-''1'");
      expect(bridgeQuery?.ExtraFilter).toContain("Status IN ('Connected','Connecting')");
    });

    it('still returns the local roster when the durable bridge lookup fails', async () => {
      h.getAgentsInRoom.mockReturnValue([{ SessionBridgeID: 'b1', AgentSessionID: 's1', Names: ['Sage'], BotIdentity: 'bot-s1' }]);
      const { context } = providerCtx([], [], false);
      const result = await resolver.GetLiveKitRoomAgents('room-1', context);
      expect(result.map((a) => a.SessionBridgeID)).toEqual(['b1']);
    });

    it('returns [] for an unauthenticated caller', async () => {
      resolver.user = undefined;
      const { context, runView } = providerCtx([{ ID: 'b2', AgentSessionID: 's2', BotParticipantID: null }], []);
      expect(await resolver.GetLiveKitRoomAgents('room-1', context)).toEqual([]);
      expect(runView).not.toHaveBeenCalled();
    });

    it('returns [] for a caller not authorized for the room, without reading the roster', async () => {
      RoomAuthorizationService.Instance.SetAuthorizerForTesting(async () => ({ Authorized: false, Reason: 'nope' }));
      h.getAgentsInRoom.mockReturnValue([{ SessionBridgeID: 'b1', AgentSessionID: 's1', Names: ['Sage'] }]);
      const { context, runView } = providerCtx([{ ID: 'b2', AgentSessionID: 's2', BotParticipantID: null }], []);
      expect(await resolver.GetLiveKitRoomAgents('private-room', context)).toEqual([]);
      expect(h.getAgentsInRoom).not.toHaveBeenCalled();
      expect(runView).not.toHaveBeenCalled();
    });

    it('returns [] instead of throwing when the lookup errors', async () => {
      h.getAgentsInRoom.mockImplementation(() => {
        throw new Error('boom');
      });
      const { context } = providerCtx([], []);
      expect(await resolver.GetLiveKitRoomAgents('room-1', context)).toEqual([]);
    });
  });

  describe('GetRealtimeModelVoices', () => {
    it("types each voice's persona, avatar and preview image as nullable strings", async () => {
      const schema = await buildSchema({ resolvers: [VoiceProbeResolver], validate: false });
      // Read the built type rather than printing the schema (printSchema's instanceOf checks fail when type-graphql
      // and the test resolve separate copies of `graphql`).
      const fields = (schema.getType('RealtimeVoiceOptionResult') as GraphQLObjectType).getFields();
      expect(String(fields['ID'].type)).toBe('String!');
      expect(String(fields['Name'].type)).toBe('String!');
      expect(String(fields['PersonaID'].type)).toBe('String');
      expect(String(fields['AvatarID'].type)).toBe('String');
      expect(String(fields['PreviewImageURL'].type)).toBe('String');
    });

    it('returns the marks the agents package resolved, unchanged', async () => {
      const models = [
        {
          ModelID: 'm1',
          ModelName: 'Live Voice Model',
          Voices: [
            { ID: 'Puck', Name: 'Puck', PersonaID: 'p-puck' },
            { ID: 'Puck', Name: 'Avery', PersonaID: 'p-avery', AvatarID: 'Avery', PreviewImageURL: 'https://img.example.test/avery.png' },
            { ID: 'Kore', Name: 'Kore' },
          ],
        },
      ];
      vi.mocked(GetRealtimeModelVoices).mockResolvedValueOnce(models);
      expect(await resolver.GetRealtimeModelVoices(ctx)).toEqual(models);
    });
  });

  describe('ConversationID context/ownership and opt-in bridged L0 call-control tools (F-4..F-8 / F-10)', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('rejects a ConversationID owned by a different user without starting the agent', async () => {
      const convProvider = {
        GetEntityObject: async (entityName: string) => {
          if (entityName === 'MJ: Conversations') {
            return {
              UserID: 'someone-else',
              Load: async () => true,
            };
          }
          throw new Error(`Unexpected entity ${entityName}`);
        },
      } as unknown as IMetadataProvider;
      const convCtx = { providers: [{ type: 'Read-Write', provider: convProvider }] } as unknown as AppContext;
      const createSessionSpy = vi.spyOn(sessionManagerOf(resolver), 'CreateSession');
      h.startAgentRoomSession.mockClear();

      const res = await resolver.StartLiveKitAgentRoomSession(
        Object.assign(new StartLiveKitAgentRoomSessionInput(), {
          AgentID: 'co-agent',
          TargetAgentID: 'target-agent',
          ConversationID: 'conv-foreign-1',
        }),
        convCtx,
      );

      expect(res.Success).toBe(false);
      expect(res.ErrorMessage).toMatch(/unauthorized or invalid conversationid/i);
      expect(createSessionSpy).not.toHaveBeenCalled();
      expect(h.startAgentRoomSession).not.toHaveBeenCalled();
    });

    it('does not expose L0 call-control tools when EnableCallControl is absent or false (F-5)', async () => {
      vi.spyOn(sessionManagerOf(resolver), 'CreateSession').mockResolvedValueOnce({ ID: 'AS-web-1' } as unknown as MJAIAgentSessionEntity);
      h.startAgentRoomSession.mockResolvedValueOnce({
        SessionBridgeID: 'bridge-web-1',
        RoomName: 'mj-web-room',
        ServerUrl: 'wss://lk.example',
      });

      const res = await resolver.StartLiveKitAgentRoomSession(
        Object.assign(new StartLiveKitAgentRoomSessionInput(), {
          AgentID: 'co-agent',
          TargetAgentID: 'target-agent',
          // RoomName omitted (as web Explorer does) and EnableCallControl omitted
        }),
        ctx,
      );

      expect(res.Success).toBe(true);
      const passedParams = h.startAgentRoomSession.mock.calls.at(-1)?.[0] as {
        Host?: {
          HostTools?: Array<{ Name: string }>;
          HostFraming?: string;
          OnModelSession?: (session: object) => void;
        };
      };
      expect(passedParams.Host?.HostTools).toBeUndefined();
      expect(passedParams.Host?.HostFraming).toBeUndefined();
      expect(passedParams.Host?.OnModelSession).toBeUndefined();
    });

    it('passes verified ConversationID to CreateSession and hydrates prior history + artifacts into Host (F-4 / F-6)', async () => {
      vi.spyOn(ConversationEngine, 'BranchPathFilterFresh').mockResolvedValueOnce("ConversationID='conv-owned-1'");
      vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValueOnce({
        CanRead: true,
        CanEdit: false,
        CanShare: false,
        CanDelete: false,
      } as never);

      const convProvider = {
        GetEntityObject: async (entityName: string) => {
          if (entityName === 'MJ: Conversations') {
            return {
              UserID: 'u1', // lowercase to verify UUIDsEqual case-insensitivity against 'U1'
              Load: async (id: string) => id === 'conv-owned-1',
            };
          }
          throw new Error(`Unexpected entity ${entityName}`);
        },
        RunView: vi.fn(async (params: { EntityName: string }) => {
          if (params.EntityName === 'MJ: Conversation Details') {
            return {
              Success: true,
              Results: [
                { ID: 'd1', Role: 'User', Message: 'Review Q4 revenue', HiddenToUser: false, AgentSessionID: null },
                { ID: 'd2', Role: 'AI', Message: 'Internal scratchpad', HiddenToUser: true, AgentSessionID: null },
                { ID: 'd3', Role: 'AI', Message: 'Q4 revenue is up 18%.', HiddenToUser: false, AgentSessionID: null },
              ],
            };
          }
          if (params.EntityName === 'MJ: Conversation Detail Artifacts') {
            return {
              Success: true,
              Results: [{ ConversationDetailID: 'd3', ArtifactVersionID: 'ver-1' }],
            };
          }
          if (params.EntityName === 'MJ: Artifact Versions') {
            return {
              Success: true,
              Results: [{ ID: 'ver-1', ArtifactID: 'art-1', VersionNumber: 2, Name: 'Q4 Deck v2' }],
            };
          }
          if (params.EntityName === 'MJ: Artifacts') {
            return {
              Success: true,
              Results: [{ ID: 'art-1', Name: 'Q4 Revenue Deck', Type: 'Slides' }],
            };
          }
          return { Success: true, Results: [] };
        }),
      } as unknown as IMetadataProvider;
      const convCtx = { providers: [{ type: 'Read-Write', provider: convProvider }] } as unknown as AppContext;
      const createSessionSpy = vi
        .spyOn(sessionManagerOf(resolver), 'CreateSession')
        .mockResolvedValueOnce({ ID: 'AS-owned-1' } as unknown as MJAIAgentSessionEntity);
      h.startAgentRoomSession.mockResolvedValueOnce({
        SessionBridgeID: 'bridge-owned-1',
        RoomName: 'mj-generated',
        ServerUrl: 'wss://lk.example',
      });

      const res = await resolver.StartLiveKitAgentRoomSession(
        Object.assign(new StartLiveKitAgentRoomSessionInput(), {
          AgentID: 'co-agent',
          TargetAgentID: 'target-agent',
          ConversationID: 'conv-owned-1',
          EnableCallControl: true,
        }),
        convCtx,
      );

      expect(res.Success).toBe(true);
      expect(createSessionSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          agentID: 'co-agent',
          userID: 'U1',
          conversationID: 'conv-owned-1',
          conversationOwnershipVerified: true,
        }),
        expect.anything(),
        convProvider,
      );

      const passedParams = h.startAgentRoomSession.mock.calls.at(-1)?.[0] as {
        Host?: {
          ConversationID?: string;
          ConversationMessages?: Array<{ role: string; content: string }>;
          ConversationArtifacts?: Array<{ ArtifactID: string; Name: string; Type?: string; LatestVersionID?: string; LatestVersionNumber?: number }>;
          TranscriptSink?: unknown;
          HostTools?: Array<{ Name: string; Description: string }>;
          HostFraming?: string;
        };
      };
      expect(passedParams.Host?.ConversationID).toBe('conv-owned-1');
      expect(passedParams.Host?.ConversationMessages).toEqual([
        { role: 'user', content: 'Review Q4 revenue' },
        { role: 'assistant', content: 'Q4 revenue is up 18%.' },
      ]);
      expect(passedParams.Host?.ConversationArtifacts).toEqual([
        {
          ArtifactID: 'art-1',
          Name: 'Q4 Revenue Deck',
          Type: 'Slides',
          LatestVersionID: 'ver-1',
          LatestVersionNumber: 2,
        },
      ]);
      expect(passedParams.Host?.TranscriptSink).toEqual({
        _sinkOpts: {
          ConversationID: 'conv-owned-1',
          AgentSessionID: 'AS-owned-1',
          AgentID: 'target-agent',
        },
      });
      expect(passedParams.Host?.HostTools?.map((t) => t.Name)).toEqual(['EndVoiceCall', 'StopScreenShare', 'StopCamera']);
      // Tool description and HostFraming agree on calling EndVoiceCall first, then saying goodbye (F-7).
      const endTool = passedParams.Host?.HostTools?.find((t) => t.Name === 'EndVoiceCall');
      expect(endTool?.Description).toMatch(/call EndVoiceCall first, then say a brief goodbye/i);
      expect(passedParams.Host?.HostFraming).toMatch(/call EndVoiceCall first and then say a brief goodbye/i);
    });

    it('executes bound OnModelSession handler for EndVoiceCall, StopCamera, StopScreenShare, handles failures, and schedules delayed StopAgentRoomSession (F-7 / F-8)', async () => {
      vi.useFakeTimers();
      h.broadcastCallControlEvent.mockClear();
      h.stopAgentRoomSession.mockClear();

      vi.spyOn(sessionManagerOf(resolver), 'CreateSession').mockResolvedValueOnce({ ID: 'AS-cc-1' } as unknown as MJAIAgentSessionEntity);
      h.startAgentRoomSession.mockResolvedValueOnce({
        SessionBridgeID: 'bridge-cc-1',
        RoomName: 'room-cc-1',
        ServerUrl: 'wss://lk.example',
      });

      const res = await resolver.StartLiveKitAgentRoomSession(
        Object.assign(new StartLiveKitAgentRoomSessionInput(), {
          AgentID: 'co-agent',
          TargetAgentID: 'target-agent',
          RoomName: 'room-cc-1',
          EnableCallControl: true,
        }),
        ctx,
      );
      expect(res.Success).toBe(true);

      const passedParams = h.startAgentRoomSession.mock.calls.at(-1)?.[0] as {
        Host?: { OnModelSession?: (session: object) => void };
      };
      expect(passedParams.Host?.OnModelSession).toBeTypeOf('function');

      let installedHandler: { Handles(name: string): boolean; Execute(call: { ToolName: string; Arguments: string }): Promise<string> } | undefined;
      const modelSession = { id: 'ms-cc-1' };
      h.getBridgeRuntime.mockReturnValue({
        SetLocalToolHandler: (handler: typeof installedHandler) => {
          installedHandler = handler;
        },
      });

      passedParams.Host!.OnModelSession!(modelSession);
      expect(installedHandler).toBeDefined();
      expect(installedHandler!.Handles('EndVoiceCall')).toBe(true);
      expect(installedHandler!.Handles('StopCamera')).toBe(true);
      expect(installedHandler!.Handles('StopScreenShare')).toBe(true);
      expect(installedHandler!.Handles('NotACallControlTool')).toBe(false);

      // StopCamera success
      h.broadcastCallControlEvent.mockResolvedValueOnce({ Success: true });
      const camRes = JSON.parse(await installedHandler!.Execute({ ToolName: 'StopCamera', Arguments: '{}' })) as Record<string, unknown>;
      expect(camRes).toEqual({ success: true, action: 'StopCamera', dispatched: true });
      expect(h.broadcastCallControlEvent).toHaveBeenLastCalledWith(
        'room-cc-1',
        { Action: 'StopCamera', Reason: undefined },
        ['user-u1'],
      );
      expect(h.stopAgentRoomSession).not.toHaveBeenCalled();

      // StopScreenShare failure propagation
      h.broadcastCallControlEvent.mockResolvedValueOnce({ Success: false, ErrorMessage: 'room not found' });
      const screenRes = JSON.parse(await installedHandler!.Execute({ ToolName: 'StopScreenShare', Arguments: '{}' })) as Record<string, unknown>;
      expect(screenRes).toEqual({ success: false, action: 'StopScreenShare', dispatched: false });
      expect(h.broadcastCallControlEvent).toHaveBeenLastCalledWith(
        'room-cc-1',
        { Action: 'StopScreenShare', Reason: undefined },
        ['user-u1'],
      );

      // EndVoiceCall broadcasts targeted packet and schedules StopAgentRoomSession after drain window (5000ms)
      h.broadcastCallControlEvent.mockResolvedValueOnce({ Success: true });
      const endRes = JSON.parse(await installedHandler!.Execute({ ToolName: 'EndVoiceCall', Arguments: '{}' })) as Record<string, unknown>;
      expect(endRes).toMatchObject({ success: true, action: 'EndVoiceCall', dispatched: true });
      expect(h.broadcastCallControlEvent).toHaveBeenLastCalledWith(
        'room-cc-1',
        { Action: 'EndVoiceCall', Reason: 'Agent ended the call' },
        ['user-u1'],
      );

      // Not stopped yet before the 5000ms drain window elapses
      await vi.advanceTimersByTimeAsync(4_900);
      expect(h.stopAgentRoomSession).not.toHaveBeenCalled();

      // Stopped once the 5000ms drain window elapses
      await vi.advanceTimersByTimeAsync(200);
      expect(h.stopAgentRoomSession).toHaveBeenCalledWith('bridge-cc-1', 'Explicit', expect.objectContaining({ ID: 'U1' }), null);
    });

    it('composes CallControl and TurnTaking local tool handlers in both binding orders (F-8)', async () => {
      expect(installedTurnToolBinder).toBeTypeOf('function');
      h.broadcastCallControlEvent.mockResolvedValue({ Success: true });

      const startWithCallControl = async (roomName: string) => {
        vi.spyOn(sessionManagerOf(resolver), 'CreateSession').mockResolvedValueOnce({ ID: `AS-${roomName}` } as unknown as MJAIAgentSessionEntity);
        h.startAgentRoomSession.mockResolvedValueOnce({
          SessionBridgeID: `bridge-${roomName}`,
          RoomName: roomName,
          ServerUrl: 'wss://lk.example',
        });
        await resolver.StartLiveKitAgentRoomSession(
          Object.assign(new StartLiveKitAgentRoomSessionInput(), {
            AgentID: 'co-agent',
            RoomName: roomName,
            EnableCallControl: true,
          }),
          ctx,
        );
        const passedParams = h.startAgentRoomSession.mock.calls.at(-1)?.[0] as {
          Host?: { OnModelSession?: (session: object) => void };
        };
        return passedParams.Host!.OnModelSession!;
      };

      type LocalHandler = { Handles(name: string): boolean; Execute(call: { ToolName: string; Arguments: string }): Promise<string> };

      // Order A: OnModelSession (CallControl) first, then TurnToolBinder (TurnTaking) second
      {
        const onModelSession = await startWithCallControl('room-order-a');
        const sessionA = { id: 'order-a' };
        let activeA: LocalHandler | undefined;
        h.getBridgeRuntime.mockReturnValue({
          SetLocalToolHandler: (handler: LocalHandler) => {
            activeA = handler;
          },
        });
        const turnExecA = vi.fn(async () => JSON.stringify({ floor: 'granted' }));
        onModelSession(sessionA);
        installedTurnToolBinder!(sessionA, {
          Handles: (name: string) => name === 'i_am_addressed',
          Execute: turnExecA,
        });

        expect(activeA!.Handles('StopCamera')).toBe(true);
        expect(activeA!.Handles('i_am_addressed')).toBe(true);
        expect(activeA!.Handles('unknown_tool')).toBe(false);
        const camOut = JSON.parse(await activeA!.Execute({ ToolName: 'StopCamera', Arguments: '{}' })) as Record<string, unknown>;
        expect(camOut).toMatchObject({ success: true, action: 'StopCamera' });
        const turnOut = JSON.parse(await activeA!.Execute({ ToolName: 'i_am_addressed', Arguments: '{}' })) as Record<string, unknown>;
        expect(turnOut).toEqual({ floor: 'granted' });
        expect(turnExecA).toHaveBeenCalledTimes(1);
      }

      // Order B: TurnToolBinder (TurnTaking) first, then OnModelSession (CallControl) second
      {
        const onModelSession = await startWithCallControl('room-order-b');
        const sessionB = { id: 'order-b' };
        let activeB: LocalHandler | undefined;
        h.getBridgeRuntime.mockReturnValue({
          SetLocalToolHandler: (handler: LocalHandler) => {
            activeB = handler;
          },
        });
        const turnExecB = vi.fn(async () => JSON.stringify({ floor: 'yielded' }));
        installedTurnToolBinder!(sessionB, {
          Handles: (name: string) => name === 'yield_turn',
          Execute: turnExecB,
        });
        onModelSession(sessionB);

        expect(activeB!.Handles('StopScreenShare')).toBe(true);
        expect(activeB!.Handles('yield_turn')).toBe(true);
        const screenOut = JSON.parse(await activeB!.Execute({ ToolName: 'StopScreenShare', Arguments: '{}' })) as Record<string, unknown>;
        expect(screenOut).toMatchObject({ success: true, action: 'StopScreenShare' });
        const turnOut = JSON.parse(await activeB!.Execute({ ToolName: 'yield_turn', Arguments: '{}' })) as Record<string, unknown>;
        expect(turnOut).toEqual({ floor: 'yielded' });
        expect(turnExecB).toHaveBeenCalledTimes(1);
      }
    });
  });
});

/** Exposes the voice-picker result type in a schema of its own, so the test reads the type the client queries. */
@Resolver()
class VoiceProbeResolver {
  @Query(() => [RealtimeModelVoicesResult])
  RealtimeVoices(): RealtimeModelVoicesResult[] {
    return [];
  }
}

/** Exposes the room-roster result type in a schema of its own, so the test reads the type the client queries. */
@Resolver()
class RoomAgentsProbeResolver {
  @Query(() => [LiveKitRoomAgentInfo])
  RoomAgents(): LiveKitRoomAgentInfo[] {
    return [];
  }
}
