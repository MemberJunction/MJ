import { describe, it, expect, vi } from 'vitest';
import { Metadata, type IMetadataProvider } from '@memberjunction/core';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { UUIDSet } from '@memberjunction/global';
import {
  IsAgentParticipantIdentity,
  MJ_LIVEKIT_NO_CO_AGENT_MESSAGE,
  MJ_LIVEKIT_PREVIEW_SERVER_URL,
  MJ_LIVEKIT_PREVIEW_TOKEN,
  MJLiveKitSessionBinding,
  MergeAgentsInRoom,
  RaceWithTimeout,
  type MJLiveKitClientLike,
  type MJMeetingClientLike,
} from '../index.js';

function createFakeLiveKitClient(overrides: Partial<MJLiveKitClientLike> = {}): MJLiveKitClientLike {
  return {
    MintClientToken: vi.fn(async (input) => ({
      Success: true,
      ServerUrl: 'wss://livekit.northstar-demo.example',
      Token: 'signed-jwt-join',
      Identity: 'user-alex',
      RoomName: input.RoomName,
    })),
    StartAgentRoomSession: vi.fn(async (input) => ({
      Success: true,
      SessionBridgeID: 'bridge-1',
      RoomName: input.RoomName ?? 'room-generated-1',
      ServerUrl: 'wss://livekit.northstar-demo.example',
      ClientToken: 'signed-jwt-agent',
      Identity: 'user-alex',
      AgentIdentity: 'agent-session-1',
    })),
    StopAgentRoomSession: vi.fn(async () => true),
    EndRoom: vi.fn(async () => true),
    GetRoomAgents: vi.fn(async () => []),
    GetRoomTurnState: vi.fn(async () => ({ Success: true, State: null })),
    GetRealtimeModelVoices: vi.fn(async () => []),
    GetRecordingStorageStatus: vi.fn(async () => ({ Configured: true, SupportedForLiveKitEgress: true })),
    StartRecording: vi.fn(async () => ({ Success: true, EgressID: 'eg-1', Status: 'Recording' })),
    PauseRecording: vi.fn(async () => ({ Success: true, EgressID: 'eg-1', Status: 'Paused', Paused: true })),
    ResumeRecording: vi.fn(async () => ({ Success: true, EgressID: 'eg-2', Status: 'Recording' })),
    StopRecording: vi.fn(async () => ({ Success: true, EgressID: 'eg-1', Status: 'Complete', RecordingFileID: 'file-1' })),
    SetAgentVision: vi.fn(async () => ({ Success: true })),
    ...overrides,
  };
}

function createFakeMeetingClient(overrides: Partial<MJMeetingClientLike> = {}): MJMeetingClientLike {
  return {
    EndMeeting: vi.fn(async () => ({ Success: true })),
    MeetingRecordingSegments: vi.fn(async () => []),
    ...overrides,
  };
}

describe('@memberjunction/mj-livekit-core: MJLiveKitSessionBinding', () => {
  it('runs cleanly in pure Node with zero DOM globals', () => {
    expect(typeof globalThis.document).toBe('undefined');
    expect(IsAgentParticipantIdentity('agent-123')).toBe(true);
    expect(IsAgentParticipantIdentity('AGENT-ABC')).toBe(true);
    expect(IsAgentParticipantIdentity('user-123')).toBe(false);
  });

  it('resolves preview mode without calling any GraphQL client', async () => {
    const lkClient = createFakeLiveKitClient();
    const binding = new MJLiveKitSessionBinding({ LiveKitClient: lkClient });

    const res = await binding.ResolveConnection({ Mode: 'preview', DisplayName: 'Alex Rivera' });
    expect(res.Success).toBe(true);
    expect(res.ServerUrl).toBe(MJ_LIVEKIT_PREVIEW_SERVER_URL);
    expect(res.Token).toBe(MJ_LIVEKIT_PREVIEW_TOKEN);
    expect(res.DisplayName).toBe('Alex Rivera');
    expect(lkClient.MintClientToken).not.toHaveBeenCalled();
  });

  it('honors pre-minted credentials without calling GraphQL', async () => {
    const lkClient = createFakeLiveKitClient();
    const binding = new MJLiveKitSessionBinding({ LiveKitClient: lkClient });

    const res = await binding.ResolveConnection({
      Mode: 'join',
      RoomName: 'room-42',
      PreMintedServerUrl: 'wss://pre.northstar-demo.example',
      PreMintedToken: 'pre-token',
    });
    expect(res.Success).toBe(true);
    expect(res.UsedPreMinted).toBe(true);
    expect(res.ServerUrl).toBe('wss://pre.northstar-demo.example');
    expect(res.Token).toBe('pre-token');
    expect(lkClient.MintClientToken).not.toHaveBeenCalled();
  });

  it('mints a scoped token in join mode and validates required RoomName', async () => {
    const lkClient = createFakeLiveKitClient();
    const binding = new MJLiveKitSessionBinding({ LiveKitClient: lkClient });

    const missingRoom = await binding.ResolveConnection({ Mode: 'join' });
    expect(missingRoom.Success).toBe(false);
    expect(missingRoom.ErrorMessage).toMatch(/RoomName is required/i);

    const joined = await binding.ResolveConnection({
      Mode: 'join',
      RoomName: 'acme-room-1',
      DisplayName: 'Alex Rivera',
      E2EEEnabled: true,
    });
    expect(joined.Success).toBe(true);
    expect(joined.Token).toBe('signed-jwt-join');
    expect(lkClient.MintClientToken).toHaveBeenCalledWith({
      RoomName: 'acme-room-1',
      DisplayName: 'Alex Rivera',
      E2EEEnabled: true,
    });
  });

  it('starts an agent room session using resolved co-agent ID and fails cleanly when none configured', async () => {
    const lkClient = createFakeLiveKitClient();
    const noCoAgentBinding = new MJLiveKitSessionBinding({
      LiveKitClient: lkClient,
      CoAgentResolver: async () => null,
    });
    const failed = await noCoAgentBinding.ResolveConnection({ Mode: 'agent', TargetAgentID: 'target-1' });
    expect(failed.Success).toBe(false);
    expect(failed.ErrorMessage).toBe(MJ_LIVEKIT_NO_CO_AGENT_MESSAGE);

    const binding = new MJLiveKitSessionBinding({
      LiveKitClient: lkClient,
      CoAgentResolver: async () => 'co-agent-99',
    });
    const started = await binding.ResolveConnection({
      Mode: 'agent',
      TargetAgentID: 'target-1',
      AgentName: 'Contoso Assist',
      TurnMode: 'Passive',
      TurnAddressing: 'Auto',
      BehaviorMode: 'on_cue',
    });
    expect(started.Success).toBe(true);
    expect(started.SessionStarted).toEqual({ SessionBridgeID: 'bridge-1', RoomName: 'room-generated-1' });
    expect(started.InitialAgent).toEqual({
      SessionBridgeID: 'bridge-1',
      TargetAgentID: 'target-1',
      Name: 'Contoso Assist',
      BotIdentity: 'agent-session-1',
      BehaviorMode: 'on_cue',
    });
    expect(lkClient.StartAgentRoomSession).toHaveBeenCalledWith(
      expect.objectContaining({
        AgentID: 'co-agent-99',
        TargetAgentID: 'target-1',
        AgentName: 'Contoso Assist',
      }),
    );

    await binding.ResolveConnection({
      Mode: 'agent',
      TargetAgentID: 'target-1',
      AgentName: 'Contoso Assist',
      ConversationID: 'conv-chat-77',
    });
    expect(lkClient.StartAgentRoomSession).toHaveBeenLastCalledWith(
      expect.objectContaining({
        ConversationID: 'conv-chat-77',
        EnableCallControl: undefined,
      }),
    );

    await binding.ResolveConnection({
      Mode: 'agent',
      TargetAgentID: 'target-1',
      AgentName: 'Contoso Assist',
      ConversationID: 'conv-chat-77',
      EnableCallControl: true,
    });
    expect(lkClient.StartAgentRoomSession).toHaveBeenLastCalledWith(
      expect.objectContaining({
        ConversationID: 'conv-chat-77',
        EnableCallControl: true,
      }),
    );
  });

  it('surfaces timeout errors cleanly when ConnectTimeoutMs expires', async () => {
    const neverResolves = new Promise<never>(() => undefined);
    await expect(RaceWithTimeout(neverResolves, 15, 'Timed out')).rejects.toThrow('Timed out');

    const lkClient = createFakeLiveKitClient({
      MintClientToken: () => new Promise(() => undefined),
    });
    const binding = new MJLiveKitSessionBinding({ LiveKitClient: lkClient });
    const res = await binding.ResolveConnection({
      Mode: 'join',
      RoomName: 'slow-room',
      ConnectTimeoutMs: 15,
    });
    expect(res.Success).toBe(false);
    expect(res.ErrorMessage).toContain('taking too long');
  });

  it('adds, stops, lists, and merges agents in a room', async () => {
    const lkClient = createFakeLiveKitClient({
      GetRoomAgents: vi.fn(async () => [
        { SessionBridgeID: 'AAAA', AgentSessionID: 's1', TargetAgentID: 't1', Name: 'Server Name', BotIdentity: 'agent-s1' },
        { SessionBridgeID: 'BBBB', AgentSessionID: 's2', TargetAgentID: 't2', Name: 'Second Bot', BotIdentity: 'agent-s2' },
      ]),
    });
    const binding = new MJLiveKitSessionBinding({
      LiveKitClient: lkClient,
      CoAgentResolver: async () => 'co-1',
    });

    const added = await binding.AddAgentToRoom({
      RoomName: 'room-1',
      TargetAgentID: 'target-2',
      TargetAgentName: 'Northstar Ops',
      BehaviorMode: 'co_host',
    });
    expect(added.Success).toBe(true);
    expect(added.Agent?.BehaviorMode).toBe('co_host');

    const excluded = new UUIDSet(['bbbb']);
    const listed = await binding.GetRoomAgents('room-1', excluded);
    expect(listed).toHaveLength(1);
    expect(listed[0].SessionBridgeID).toBe('AAAA');

    const merged = MergeAgentsInRoom(
      [{ SessionBridgeID: 'aaaa', TargetAgentID: null, Name: 'Agent', Removing: true }],
      listed,
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].Name).toBe('Server Name');
    expect(merged[0].BotIdentity).toBe('agent-s1');
    expect(merged[0].Removing).toBe(true);

    expect(await binding.StopAgentSession('AAAA')).toBe(true);
  });

  it('falls back to EndRoom when EndMeeting refuses so agents are never stranded', async () => {
    const lkClient = createFakeLiveKitClient();
    const meetingClient = createFakeMeetingClient({
      EndMeeting: vi.fn(async () => ({ Success: false, ErrorMessage: 'Not authorized' })),
      MeetingRecordingSegments: vi.fn(async () => [
        { Status: 'Complete', EgressID: 'eg-old' },
        { Status: 'Recording', EgressID: 'eg-active' },
      ]),
    });
    const binding = new MJLiveKitSessionBinding({
      LiveKitClient: lkClient,
      MeetingClient: meetingClient,
    });

    await expect(
      binding.EndMeetingOrRoom({ MeetingID: 'm-1', RoomName: 'room-1' }),
    ).rejects.toThrow('Not authorized');
    expect(lkClient.EndRoom).toHaveBeenCalledWith('room-1');

    const active = await binding.ResolveActiveRecordingEgressId('m-1');
    expect(active).toEqual({ Resolved: true, EgressID: 'eg-active' });
  });

  it('recovers after a transient CatalogLoader rejection and does not cache stale pre-reset loads', async () => {
    let attempts = 0;
    const binding = new MJLiveKitSessionBinding({
      LiveKitClient: createFakeLiveKitClient(),
      CatalogLoader: async () => {
        attempts++;
        if (attempts === 1) throw new Error('Transient network failure');
        return { CoAgentID: 'co-agent-recovered', Targets: [] };
      },
    });

    await expect(binding.EnsureAgentCatalog()).rejects.toThrow('Transient network failure');
    // Second call must retry rather than returning the poisoned rejected promise
    const catalog = await binding.EnsureAgentCatalog();
    expect(catalog.CoAgentID).toBe('co-agent-recovered');

    // Resetting while a load is in flight must prevent the stale resolution from populating cache
    let resolveStale!: (value: { CoAgentID: string | null; Targets: [] }) => void;
    let loadCalls = 0;
    const resetBinding = new MJLiveKitSessionBinding({
      LiveKitClient: createFakeLiveKitClient(),
      CatalogLoader: () => {
        loadCalls++;
        if (loadCalls === 1) {
          return new Promise((resolve) => {
            resolveStale = resolve;
          });
        }
        return Promise.resolve({ CoAgentID: 'co-agent-fresh', Targets: [] });
      },
    });

    const stalePromise = resetBinding.EnsureAgentCatalog();
    resetBinding.ResetAgentCatalogCache();
    resolveStale({ CoAgentID: 'co-agent-stale', Targets: [] });
    await stalePromise;

    const freshCatalog = await resetBinding.EnsureAgentCatalog();
    expect(freshCatalog.CoAgentID).toBe('co-agent-fresh');
  });

  it('falls back to global Metadata.Provider for catalog lookup, agent mode, AddAgentToRoom, and preview DisplayName', async () => {
    const previousProvider = Metadata.Provider;
    const fakeGlobalProvider = {
      CurrentUser: { Name: 'Morgan Chen' },
    } as unknown as IMetadataProvider;

    const fakeEngine = {
      EnsureLoaded: vi.fn(async () => undefined),
      Agents: [
        {
          ID: 'co-global-1',
          Name: 'Realtime Co-Agent',
          Description: 'Global voice bridge',
          Status: 'Active',
          TypeID: 'rt-type-1',
        },
      ],
      AgentTypes: [
        {
          ID: 'rt-type-1',
          Name: 'Realtime',
        },
      ],
    } as unknown as AIEngineBase;

    const engineSpy = vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue(fakeEngine);

    try {
      Metadata.Provider = fakeGlobalProvider;
      const lkClient = createFakeLiveKitClient();
      const binding = new MJLiveKitSessionBinding({ LiveKitClient: lkClient });

      const preview = await binding.ResolveConnection({ Mode: 'preview' });
      expect(preview.Success).toBe(true);
      expect(preview.DisplayName).toBe('Morgan Chen');

      const started = await binding.ResolveConnection({ Mode: 'agent', TargetAgentID: 'target-global' });
      expect(started.Success).toBe(true);
      expect(lkClient.StartAgentRoomSession).toHaveBeenCalledWith(
        expect.objectContaining({ AgentID: 'co-global-1', TargetAgentID: 'target-global' }),
      );

      const added = await binding.AddAgentToRoom({ RoomName: 'room-global', TargetAgentID: 'target-2' });
      expect(added.Success).toBe(true);
      expect(engineSpy).toHaveBeenCalledWith(fakeGlobalProvider, AIEngineBase);
    } finally {
      engineSpy.mockRestore();
      Metadata.Provider = previousProvider;
    }
  });
});
