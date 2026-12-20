// type-graphql decorators on the resolver call Reflect.getMetadata, which only exists when this polyfill
// is loaded first. Vitest does not bring it in automatically — this MUST precede the resolver import.
import 'reflect-metadata';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { UserInfo } from '@memberjunction/core';

// Mock the server-side LiveKit services so the thin resolver is tested in isolation (no LiveKit creds).
const h = vi.hoisted(() => ({
  mintClientToken: vi.fn(async (room: string, identity: string) => ({
    ServerUrl: 'wss://x.livekit.cloud',
    Token: `jwt-${identity}`,
    Identity: identity,
    RoomName: room,
  })),
  startRecording: vi.fn(async () => ({ EgressID: 'eg-1', RoomName: 'room-1', Status: 'EGRESS_ACTIVE' })),
  stopRecording: vi.fn(async () => ({ EgressID: 'eg-1', RoomName: 'room-1', Status: 'EGRESS_COMPLETE' })),
  authorizeRoomAccess: vi.fn(async (): Promise<{ Authorized: boolean; Reason?: string }> => ({ Authorized: true })),
  getRoomForEgress: vi.fn(async (): Promise<string | null> => 'room-1'),
  roomForBridge: vi.fn(async (): Promise<string | null> => 'room-1'),
  stopAgent: vi.fn(async () => true),
  stopAll: vi.fn(async () => 1),
  sendNotification: vi.fn(async () => ({ success: true })),
}));

// These two are instantiated with `new` by the resolver, so they must be constructible. They were
// `vi.fn(() => ({...}))`, which vitest 3 tolerated as a constructor but vitest 4 rejects with
// "is not a constructor" — classes express the intent and work under both.
vi.mock('@memberjunction/livekit-room-server', () => ({
  LiveKitTokenService: class {
    MintClientToken = h.mintClientToken;
  },
  // SetSessionFactory is exercised by the resolver's module-load binding of the realtime-session factory.
  LiveKitAgentRoomCoordinator: {
    Instance: { StartAgentRoomSession: vi.fn(), SetSessionFactory: vi.fn(), StopAgentRoomSession: h.stopAgent, StopAllAgentsInRoom: h.stopAll },
  },
  LiveKitEgressService: class {
    StartRoomRecording = h.startRecording;
    StopRecording = h.stopRecording;
    GetRoomForEgress = h.getRoomForEgress;
  },
}));

// Mock the agent factory so importing the resolver doesn't pull the heavy @memberjunction/ai-agents graph
// into this thin resolver test (the binding only needs the symbol to exist).
vi.mock('@memberjunction/ai-agents', () => ({
  CreateBridgeRealtimeSession: vi.fn(),
  FinalizeBridgeCoAgentRuns: vi.fn(),
  GetRealtimeModelVoices: vi.fn(),
  CreateBridgeRoomTranscriptSink: vi.fn(),
  // SessionManager's constructor defaults to `new RealtimeClientSessionService()` when this resolver
  // doesn't inject one (it never finalizes client-direct co-agent runs itself) — the mock must still
  // export the class so that default construction doesn't throw.
  RealtimeClientSessionService: class {
    FinalizeCoAgentRun = vi.fn(async () => undefined);
  },
}));

// Mock the meeting-recording registration so the thin resolver is tested in isolation (no MJStorage /
// core-entities graph). Its own behavior is covered by meetingRecordingRegistration.test.ts.
// The room check has its own suite (roomAccess.test.ts); here it is a seam the resolver must honour.
vi.mock('../resolvers/roomAccess', () => ({
  AuthorizeRoomAccess: h.authorizeRoomAccess,
  RoomForBridge: h.roomForBridge,
  RoomInviteSecret: () => 'test-secret',
  SignRoomInvite: (room: string, userId: string) => `sig:${room}:${userId}`,
}));

vi.mock('@memberjunction/notifications', () => ({
  NotificationEngine: { Instance: { Config: vi.fn(async () => undefined), SendNotification: h.sendNotification } },
}));

vi.mock('../resolvers/meetingRecordingRegistration', () => ({
  registerMeetingRecordingFile: vi.fn(async () => ({ Success: true, RecordingFileID: 'file-1', ConversationID: 'conv-1' })),
  correlateRecordingStart: vi.fn(async () => true),
  FindRoomRecordingFileID: vi.fn(async () => 'file-9'),
}));

import { RealtimeBridgeResolver, MintLiveKitClientTokenInput, LiveKitRecordingInput, StartLiveKitAgentRoomSessionInput } from '../resolvers/RealtimeBridgeResolver';
import type { AppContext } from '../types.js';

/** A resolver subclass that supplies a fake authenticated user (GetUserFromPayload is protected). */
class TestableResolver extends RealtimeBridgeResolver {
  public user: UserInfo | undefined = { ID: 'U1', Name: 'Amith', Email: 'amith@x.com' } as unknown as UserInfo;
  protected override GetUserFromPayload(): UserInfo | undefined {
    return this.user;
  }
}

const ctx = {} as AppContext;

describe('RealtimeBridgeResolver', () => {
  let resolver: TestableResolver;

  beforeEach(() => {
    resolver = new TestableResolver();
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

    it('mints no token when the room check refuses the caller', async () => {
      h.authorizeRoomAccess.mockResolvedValueOnce({ Authorized: false, Reason: 'You are not a participant in this room.' });
      h.mintClientToken.mockClear();
      const input = Object.assign(new MintLiveKitClientTokenInput(), { RoomName: 'room-1' });
      const result = await resolver.MintLiveKitClientToken(input, ctx);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toBe('You are not a participant in this room.');
      expect(result.Token).toBe('');
      expect(h.mintClientToken).not.toHaveBeenCalled();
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

  describe('room access gates', () => {
    const refuse = () => h.authorizeRoomAccess.mockResolvedValueOnce({ Authorized: false, Reason: 'You are not a participant in this room.' });
    beforeEach(() => {
      for (const fn of [h.startRecording, h.stopRecording, h.stopAgent, h.stopAll, h.sendNotification, h.authorizeRoomAccess]) fn.mockClear();
    });

    it('checks a generated room too, so a refused caller starts no agent', async () => {
      refuse();
      const result = await resolver.StartLiveKitAgentRoomSession(Object.assign(new StartLiveKitAgentRoomSessionInput(), { AgentID: 'agent-1' }), ctx);
      expect(result.Success).toBe(false);
      expect(h.authorizeRoomAccess).toHaveBeenCalledWith(expect.stringMatching(/^mj-/), expect.anything(), null);
    });

    it('records the trimmed room name', async () => {
      await resolver.StartLiveKitRecording(Object.assign(new LiveKitRecordingInput(), { RoomName: ' room-1 ' }), ctx);
      expect(h.authorizeRoomAccess).toHaveBeenLastCalledWith('room-1', expect.anything(), null);
      expect(h.startRecording).toHaveBeenCalledWith(expect.objectContaining({ RoomName: 'room-1' }));
    });

    it('starts no recording when the room check refuses', async () => {
      refuse();
      const result = await resolver.StartLiveKitRecording(Object.assign(new LiveKitRecordingInput(), { RoomName: 'room-1' }), ctx);
      expect(result.Success).toBe(false);
      expect(h.startRecording).not.toHaveBeenCalled();
    });

    it('stops no recording when the room check refuses or the egress has no known room', async () => {
      refuse();
      expect((await resolver.StopLiveKitRecording('eg-1', ctx)).Success).toBe(false);
      h.getRoomForEgress.mockResolvedValueOnce(null);
      expect((await resolver.StopLiveKitRecording('eg-unknown', ctx)).Success).toBe(false);
      expect(h.stopRecording).not.toHaveBeenCalled();
    });

    it('registers a stopped recording only against the room the caller was checked for', async () => {
      const { registerMeetingRecordingFile } = await import('../resolvers/meetingRecordingRegistration');
      h.stopRecording.mockResolvedValueOnce({ EgressID: 'eg-1', RoomName: 'room-2', Status: 'EGRESS_COMPLETE' });

      const result = await resolver.StopLiveKitRecording('eg-1', ctx);

      expect(result.Success).toBe(true);
      expect(result.RecordingFileID).toBeUndefined();
      expect(registerMeetingRecordingFile).not.toHaveBeenCalled();
    });

    it("reads a room's recording only for a caller the room check admits", async () => {
      refuse();
      expect(await resolver.GetLiveKitRoomRecording('room-1', ctx)).toMatchObject({ Success: false });
      expect(await resolver.GetLiveKitRoomRecording(' room-1 ', ctx)).toEqual({ Success: true, RecordingFileID: 'file-9' });
      expect(h.authorizeRoomAccess).toHaveBeenLastCalledWith('room-1', expect.anything(), null);
    });

    it('ends a room only for a caller the room check admits', async () => {
      refuse();
      expect(await resolver.EndLiveKitRoom('room-1', ctx)).toBe(false);
      expect(h.stopAll).not.toHaveBeenCalled();
      expect(await resolver.EndLiveKitRoom('room-1', ctx)).toBe(true);
      expect(h.stopAll).toHaveBeenCalledTimes(1);
    });

    it('stops an agent only when its room is known and the caller is admitted', async () => {
      h.roomForBridge.mockResolvedValueOnce(null);
      expect(await resolver.StopLiveKitAgentRoomSession('bridge-x', ctx)).toBe(false);
      refuse();
      expect(await resolver.StopLiveKitAgentRoomSession('bridge-1', ctx)).toBe(false);
      expect(h.stopAgent).not.toHaveBeenCalled();
      expect(await resolver.StopLiveKitAgentRoomSession('bridge-1', ctx)).toBe(true);
      expect(h.authorizeRoomAccess).toHaveBeenLastCalledWith('room-1', expect.anything(), null);
    });

    it('sends no invites when the inviter is refused, and signs each invite for its invitee', async () => {
      refuse();
      expect(await resolver.InviteUsersToLiveKitRoom('room-1', ['u2'], ctx)).toBe(false);
      expect(h.sendNotification).not.toHaveBeenCalled();
      expect(await resolver.InviteUsersToLiveKitRoom(' room-1 ', ['u2', 'u3'], ctx)).toBe(true);
      const configs = h.sendNotification.mock.calls.map((c) => (c as unknown as [{ resourceConfiguration: unknown }])[0].resourceConfiguration);
      expect(configs).toEqual([
        { type: 'meet-room', room: 'room-1', sig: 'sig:room-1:u2' },
        { type: 'meet-room', room: 'room-1', sig: 'sig:room-1:u3' },
      ]);
    });
  });

  describe('recording', () => {
    it('starts a recording and maps the result', async () => {
      const input = Object.assign(new LiveKitRecordingInput(), { RoomName: 'room-1', Layout: 'grid' });
      const result = await resolver.StartLiveKitRecording(input, ctx);
      expect(result.Success).toBe(true);
      expect(result.EgressID).toBe('eg-1');
      expect(result.Status).toBe('EGRESS_ACTIVE');
    });

    it('stops a recording, registers the MP4, and returns the RecordingFileID', async () => {
      const result = await resolver.StopLiveKitRecording('eg-1', ctx);
      expect(result.Success).toBe(true);
      expect(result.Status).toBe('EGRESS_COMPLETE');
      // The registration mock returns a file id, which the resolver surfaces on the result.
      expect(result.RecordingFileID).toBe('file-1');
    });

    it('requires an authenticated user to record', async () => {
      resolver.user = undefined;
      const input = Object.assign(new LiveKitRecordingInput(), { RoomName: 'room-1' });
      const result = await resolver.StartLiveKitRecording(input, ctx);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/current user/i);
    });
  });
});
