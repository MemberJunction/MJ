import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY, of } from 'rxjs';
import { Participant } from 'livekit-client';
import { ChangeDetectorRef } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { clearOverlayContainers, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { GraphQLLiveKitClient, type LiveKitAgentRoomSessionResult } from '@memberjunction/graphql-dataprovider';
import { LIVEKIT_ROOM_CONTROLLER_FACTORY } from '@memberjunction/ng-livekit-room';
import { LiveKitRoomEventBus, type ILiveKitRoomController, type LiveKitParticipantView, type LiveKitRoomState } from '@memberjunction/livekit-room-core';
import type { MeetAgentCatalog } from './meetings/meet-agent-catalog';

const loadCatalog = vi.hoisted(() => vi.fn<() => Promise<MeetAgentCatalog>>());
vi.mock('./meetings/meet-agent-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./meetings/meet-agent-catalog')>();
  return { ...actual, LoadMeetAgentCatalog: loadCatalog };
});

import { By } from '@angular/platform-browser';
import { LiveKitRoomComponent } from '@memberjunction/ng-livekit-room';
import { MJLiveKitRoomComponent, MergeAgentsInRoom, type AgentInRoom } from './mj-livekit-room.component';

type TestInputValue = string | number | boolean | object | null | undefined;

function person(identity: string, local = false): LiveKitParticipantView {
  return {
    Identity: identity,
    DisplayName: identity,
    IsLocal: local,
    Role: 'participant',
    IsSpeaking: false,
    AudioLevel: 0,
    HasAudio: true,
    HasVideo: false,
    IsScreenSharing: false,
    ConnectionQuality: 'good',
    Raw: new Participant(identity, identity, identity),
  };
}

/** A connected room whose controller does nothing. */
function fakeController(): ILiveKitRoomController {
  const state: LiveKitRoomState = {
    Status: 'connected',
    RoomName: 'mj-mtg-7df4bd1f-e6fa-42fc-95cc-648254574a36',
    Local: person('you', true),
    Remote: [person('ada')],
    ActiveSpeakerIdentities: [],
    LocalMedia: { MicrophoneEnabled: false, CameraEnabled: false, ScreenShareEnabled: false },
    AudioPlaybackBlocked: false,
    NoiseFilterEnabled: false,
    BackgroundEffect: { Kind: 'none' },
    E2EEEnabled: false,
  };
  const done = () => Promise.resolve(true);
  return {
    Events: new LiveKitRoomEventBus(),
    State$: of(state),
    TextStreams$: EMPTY,
    ByteStreams$: EMPTY,
    State: state,
    Status: state.Status,
    ToggleMicrophone: vi.fn(done),
    ToggleCamera: vi.fn(done),
    ToggleScreenShare: vi.fn(done),
    SetMicrophoneEnabled: vi.fn(() => Promise.resolve()),
    SetCameraEnabled: vi.fn(() => Promise.resolve()),
    SetScreenShareEnabled: vi.fn(() => Promise.resolve()),
    ChangeScreenShare: vi.fn(() => Promise.resolve()),
    Connect: vi.fn(() => Promise.resolve()),
    Disconnect: vi.fn(done),
    Dispose: vi.fn(),
    StartAudio: vi.fn(() => Promise.resolve()),
    SwitchDevice: vi.fn(() => Promise.resolve()),
    SetNoiseFilterEnabled: vi.fn(done),
    SetBackgroundEffect: vi.fn(done),
    SendData: vi.fn(done),
    SendText: vi.fn(done),
    StreamText: vi.fn(() => Promise.resolve(null)),
    SendFile: vi.fn(done),
    RegisterRpcMethod: vi.fn(() => () => undefined),
    UnregisterRpcMethod: vi.fn(),
    PerformRpc: vi.fn(() => Promise.resolve('')),
    GetTelemetrySnapshot: vi.fn(() => ({ CapturedAt: 0, ConnectedCount: 0, DisconnectedCount: 0, ReconnectCount: 0, Topics: {}, RpcMethods: {} })),
    GetConnectionStats: vi.fn(async () => ({
      CapturedAt: 0,
      RttMs: null,
      PacketLossPercent: 0,
      JitterMs: null,
      InboundBitrateKbps: 0,
      OutboundBitrateKbps: 0,
      TotalBitrateKbps: 0,
      AudioCodec: null,
      VideoCodec: null,
      CodecSummary: '—',
      TransportMode: 'unknown' as const,
      ConnectionQuality: 'unknown' as const,
    })),
    ListDevices: vi.fn(() => Promise.resolve([])),
    GetActiveDeviceId: vi.fn(() => null),
  };
}

const STARTED: LiveKitAgentRoomSessionResult = {
  Success: true,
  SessionBridgeID: 'bridge-2',
  RoomName: 'room-1',
  ServerUrl: 'wss://example.test',
  ClientToken: 'token-2',
  Identity: 'user-1',
};

const AGENTS = [
  { ID: 'agent-sage', Name: 'Sage', Description: 'General assistant' },
  { ID: 'agent-coach', Name: 'Writing Coach', Description: 'Helps with prose' },
];

/**
 * DOM spec for the in-room "AI Agents" control: offered in every live room (a meeting the user joined as well as an
 * agent room), it adds an agent mid-call through `StartAgentRoomSession` with the Realtime co-agent as `AgentID` (the
 * server refuses a start without one), and the room header shows the meeting's title rather than its room name.
 */
describe('MJLiveKitRoomComponent: AI agents in a live meeting (DOM)', () => {
  beforeEach(() => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    loadCatalog.mockResolvedValue({ CoAgentID: 'co-agent-1', Targets: AGENTS });
    vi.spyOn(GraphQLLiveKitClient.prototype, 'GetRoomAgents').mockResolvedValue([]);
    vi.spyOn(GraphQLLiveKitClient.prototype, 'GetRealtimeModelVoices').mockResolvedValue([]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    loadCatalog.mockReset();
    clearOverlayContainers();
  });

  const refresh = (f: ComponentFixture<MJLiveKitRoomComponent>) => {
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    f.detectChanges();
  };

  /** A joined, connected room (the resolved name set, as `Start()` leaves it). */
  const render = (inputs: Record<string, TestInputValue> = {}) => {
    const f = renderComponentFixture(MJLiveKitRoomComponent, {
      providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fakeController() }],
      inputs: { AutoStart: false, Mode: 'join', ShowPreJoin: false, ...inputs },
    });
    f.componentInstance.ServerUrl = 'wss://example.test';
    f.componentInstance.Token = 'token';
    f.componentInstance.ResolvedRoomName = 'room-1';
    refresh(f);
    return f;
  };
  const q = (f: ComponentFixture<MJLiveKitRoomComponent>, testId: string) =>
    f.nativeElement.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
  const settle = async (f: ComponentFixture<MJLiveKitRoomComponent>) => {
    for (let i = 0; i < 3; i++) {
      await Promise.resolve();
    }
    refresh(f);
  };

  it('offers the AI Agents control in a meeting the user joined, not only in an agent room', () => {
    const f = render();
    const toggle = q(f, 'mj-agents-toggle');
    expect(toggle).not.toBeNull();
    expect(toggle?.textContent).toContain('AI Agents (0)');
    expect(f.componentInstance.ShowAgentManagement).toBe(true);
  });

  it('offers it in an agent room too', () => {
    expect(q(render({ Mode: 'agent' }), 'mj-agents-toggle')).not.toBeNull();
  });

  it('offers nothing when the host turns agent management off', () => {
    expect(q(render({ EnableAgentManagement: false }), 'mj-agents-toggle')).toBeNull();
  });

  it('opens a panel with a searchable add picker over the host-supplied agents', () => {
    const f = render({ AvailableAgents: AGENTS });
    (q(f, 'mj-agents-toggle') as HTMLButtonElement).click();
    refresh(f);
    expect(q(f, 'mj-agents-panel')).not.toBeNull();
    expect(q(f, 'mj-agents-empty')?.textContent).toContain('No AI agents in this room yet.');
    expect(q(f, 'mj-agents-add-picker')).not.toBeNull();
    expect(f.componentInstance.AvailableToAdd.map((a) => a.Name)).toEqual(['Sage', 'Writing Coach']);
    // The host supplied the agents, so the room loads none itself.
    expect(loadCatalog).not.toHaveBeenCalled();
  });

  it('loads the agents itself when the host supplied none', async () => {
    const f = render();
    f.componentInstance.ToggleAgentsPanel();
    await settle(f);
    expect(loadCatalog).toHaveBeenCalledTimes(1);
    expect(f.componentInstance.AvailableToAdd.map((a) => a.ID)).toEqual(['agent-sage', 'agent-coach']);
  });

  it("adds an agent mid-meeting with the host's co-agent as AgentID and the chosen agent as the target", async () => {
    const start = vi.spyOn(GraphQLLiveKitClient.prototype, 'StartAgentRoomSession').mockResolvedValue(STARTED);
    const f = render({ AgentID: 'co-agent-host', AvailableAgents: AGENTS });
    f.componentInstance.ToggleAgentsPanel();
    f.componentInstance.OnAddTargetSelected('agent-coach');
    refresh(f);
    expect((q(f, 'mj-agents-add-btn') as HTMLButtonElement).disabled).toBe(false);

    await f.componentInstance.AddAgent();
    refresh(f);

    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ AgentID: 'co-agent-host', TargetAgentID: 'agent-coach', AgentName: 'Writing Coach', RoomName: 'room-1' }),
    );
    expect(f.componentInstance.AgentsInRoom).toEqual([
      // The start response carried no agent identity here (it fills in from the roster later).
      { SessionBridgeID: 'bridge-2', TargetAgentID: 'agent-coach', Name: 'Writing Coach', BotIdentity: null, BehaviorMode: 'on_cue' },
    ]);
    expect(q(f, 'mj-agents-toggle')?.textContent).toContain('AI Agents (1)');
    // An agent already in the room is not offered again.
    expect(f.componentInstance.AvailableToAdd.map((a) => a.ID)).toEqual(['agent-sage']);
  });

  it('resolves the Realtime co-agent itself when the host gave no AgentID', async () => {
    const start = vi.spyOn(GraphQLLiveKitClient.prototype, 'StartAgentRoomSession').mockResolvedValue(STARTED);
    const f = render({ AvailableAgents: AGENTS });
    f.componentInstance.OnAddTargetSelected('agent-sage');
    await f.componentInstance.AddAgent();
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ AgentID: 'co-agent-1', TargetAgentID: 'agent-sage' }));
  });

  it('says why, without calling the server, when no Realtime co-agent is configured', async () => {
    loadCatalog.mockResolvedValue({ CoAgentID: null, Targets: AGENTS });
    const start = vi.spyOn(GraphQLLiveKitClient.prototype, 'StartAgentRoomSession');
    const f = render({ AvailableAgents: AGENTS });
    f.componentInstance.OnAddTargetSelected('agent-sage');
    await f.componentInstance.AddAgent();
    expect(start).not.toHaveBeenCalled();
    expect(f.componentInstance.AddError).toContain('No active Realtime agent is configured');
    expect(f.componentInstance.AddingAgent).toBe(false);
  });

  it('starts an agent room with both the co-agent (AgentID) and the chosen agent (TargetAgentID)', async () => {
    const start = vi.spyOn(GraphQLLiveKitClient.prototype, 'StartAgentRoomSession').mockResolvedValue({ ...STARTED, SessionBridgeID: 'bridge-1' });
    const f = render({ Mode: 'agent', AgentID: 'co-agent-host', TargetAgentID: 'agent-sage', AgentName: 'Sage', RoomName: 'mj-mtg-1', ConnectTimeoutMs: 0 });
    await f.componentInstance.Start();
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ AgentID: 'co-agent-host', TargetAgentID: 'agent-sage', RoomName: 'mj-mtg-1' }));
    expect(f.componentInstance.AgentsInRoom).toEqual([
      { SessionBridgeID: 'bridge-1', TargetAgentID: 'agent-sage', Name: 'Sage', BotIdentity: null, BehaviorMode: 'on_cue' },
    ]);
  });

  it('fails an agent room with a clear reason, instead of the server error, when no co-agent exists', async () => {
    loadCatalog.mockResolvedValue({ CoAgentID: null, Targets: [] });
    const start = vi.spyOn(GraphQLLiveKitClient.prototype, 'StartAgentRoomSession');
    const f = render({ Mode: 'agent', TargetAgentID: 'agent-sage', RoomName: 'mj-mtg-1', ConnectTimeoutMs: 0 });
    await f.componentInstance.Start();
    expect(start).not.toHaveBeenCalled();
    expect(f.componentInstance.errorMessage).toContain('No active Realtime agent is configured');
  });

  it("shows the meeting's title in the room header instead of the raw room name", () => {
    const f = render({ Title: "Elena Vance's Instant Meeting" });
    const title = f.nativeElement.querySelector('.lk-room__title') as HTMLElement;
    expect(title.textContent?.trim()).toBe("Elena Vance's Instant Meeting");
    expect(title.textContent).not.toContain('mj-mtg-');
  });

  it('falls back to the room name when no title is given', () => {
    const title = render().nativeElement.querySelector('.lk-room__title') as HTMLElement;
    expect(title.textContent?.trim()).toBe('mj-mtg-7df4bd1f-e6fa-42fc-95cc-648254574a36');
  });
  describe('removing agents', () => {
    const SAGE: AgentInRoom = { SessionBridgeID: 'bridge-1', TargetAgentID: 'agent-sage', Name: 'Sage', BotIdentity: 'agent-sess-1' };
    const withRoster = (roster: AgentInRoom[], inputs: Record<string, TestInputValue> = {}) => {
      const f = render(inputs);
      f.componentInstance.AgentsInRoom = roster.map((a) => ({ ...a }));
      refresh(f);
      return f;
    };

    it('shows a clear, labelled Remove control on each agent row', () => {
      const f = withRoster([SAGE]);
      f.componentInstance.ShowAgentsPanel = true;
      refresh(f);
      const btn = q(f, 'mj-agents-remove-bridge-1') as HTMLButtonElement;
      expect(btn).not.toBeNull();
      expect(btn.getAttribute('aria-label')).toBe('Remove Sage');
      expect(btn.getAttribute('title')).toBe('Remove Sage from meeting');
      expect(btn.textContent).toContain('Remove');
      expect(btn.querySelector('i.fa-solid')).not.toBeNull();
    });

    it('drops the agent when the server stops it', async () => {
      const stop = vi.spyOn(GraphQLLiveKitClient.prototype, 'StopAgentRoomSession').mockResolvedValue(true);
      const f = withRoster([SAGE]);
      await f.componentInstance.RemoveAgent(f.componentInstance.AgentsInRoom[0]);
      expect(stop).toHaveBeenCalledWith('bridge-1');
      expect(f.componentInstance.AgentsInRoom).toEqual([]);
      expect(f.componentInstance.AddError).toBeNull();
    });

    it('restores the row and says why when the server refuses, over the room when the panel is closed', async () => {
      vi.spyOn(GraphQLLiveKitClient.prototype, 'StopAgentRoomSession').mockResolvedValue(false);
      const f = withRoster([SAGE]);
      const agent = f.componentInstance.AgentsInRoom[0];
      await f.componentInstance.RemoveAgent(agent);
      expect(agent.Removing).toBe(false);
      expect(f.componentInstance.AgentsInRoom).toHaveLength(1);
      expect(f.componentInstance.AddError).toBe('Could not remove Sage from the meeting. Please try again.');
      expect(f.componentInstance.DeviceNotice).toBe('Could not remove Sage from the meeting. Please try again.');
    });

    it('shows a thrown error under the open panel (not over the room)', async () => {
      vi.spyOn(GraphQLLiveKitClient.prototype, 'StopAgentRoomSession').mockRejectedValue(new Error('Network down'));
      const f = withRoster([SAGE]);
      f.componentInstance.ShowAgentsPanel = true;
      const agent = f.componentInstance.AgentsInRoom[0];
      await f.componentInstance.RemoveAgent(agent);
      refresh(f);
      expect(agent.Removing).toBe(false);
      expect(f.componentInstance.AddError).toBe('Network down');
      expect(f.componentInstance.DeviceNotice).toBeNull();
      expect(f.nativeElement.querySelector('.mj-lk-agents__error')?.textContent).toContain('Network down');
    });

    it('lists agents it did not start when the panel opens (GetRoomAgents), keeping in-flight state', async () => {
      const list = vi.spyOn(GraphQLLiveKitClient.prototype, 'GetRoomAgents').mockResolvedValue([
        { SessionBridgeID: 'BRIDGE-1', AgentSessionID: 's1', Name: 'Agent', BotIdentity: 'agent-s1' },
        { SessionBridgeID: 'bridge-7', AgentSessionID: 's7', Name: 'Writing Coach', BotIdentity: 'agent-s7', TargetAgentID: 'agent-coach' },
      ]);
      const f = withRoster([{ SessionBridgeID: 'bridge-1', TargetAgentID: 'agent-sage', Name: 'Sage', Removing: true }]);
      f.componentInstance.ToggleAgentsPanel();
      await settle(f);
      expect(list).toHaveBeenCalledWith('room-1');
      expect(f.componentInstance.AgentsInRoom).toEqual([
        { SessionBridgeID: 'bridge-1', TargetAgentID: 'agent-sage', Name: 'Sage', Removing: true, BotIdentity: 'agent-s1' },
        { SessionBridgeID: 'bridge-7', TargetAgentID: 'agent-coach', Name: 'Writing Coach', BotIdentity: 'agent-s7' },
      ]);
      expect(q(f, 'mj-agents-toggle')?.textContent).toContain('AI Agents (2)');
    });

    it('loads Realtime models itself when the panel opens and the host supplied none', async () => {
      const voices = vi
        .spyOn(GraphQLLiveKitClient.prototype, 'GetRealtimeModelVoices')
        .mockResolvedValue([{ ModelID: 'm1', ModelName: 'Live', Voices: [{ ID: 'Puck', Name: 'Puck' }] }]);
      const f = render({ AvailableAgents: AGENTS });
      f.componentInstance.ToggleAgentsPanel();
      await settle(f);
      expect(voices).toHaveBeenCalledTimes(1);
      expect(f.componentInstance.AddVoices.map((v) => v.ID)).toEqual(['Puck']);
      expect(q(f, 'mj-agents-add-voice')?.querySelector('.mj-dropdown')).not.toBeNull();
      // Once per component.
      f.componentInstance.ToggleAgentsPanel();
      f.componentInstance.ToggleAgentsPanel();
      await settle(f);
      expect(voices).toHaveBeenCalledTimes(1);
    });

    it('refreshes the roster when an agent bot joins, and drops it when it leaves', async () => {
      const list = vi
        .spyOn(GraphQLLiveKitClient.prototype, 'GetRoomAgents')
        .mockResolvedValue([{ SessionBridgeID: 'bridge-7', AgentSessionID: 's7', Name: 'Coach', BotIdentity: 'agent-s7' }]);
      const f = render();
      const joined = vi.fn();
      f.componentInstance.ParticipantJoined.subscribe(joined);
      f.componentInstance.OnParticipantJoined({ Participant: person('ada') });
      expect(list).not.toHaveBeenCalled();
      f.componentInstance.OnParticipantJoined({ Participant: person('agent-s7') });
      await settle(f);
      expect(joined).toHaveBeenCalledTimes(2);
      expect(f.componentInstance.AgentsInRoom.map((a) => a.SessionBridgeID)).toEqual(['bridge-7']);

      list.mockResolvedValue([]);
      const left = vi.fn();
      f.componentInstance.ParticipantLeft.subscribe(left);
      f.componentInstance.OnParticipantLeft({ Identity: 'AGENT-S7' });
      await settle(f);
      expect(left).toHaveBeenCalledTimes(1);
      expect(f.componentInstance.AgentsInRoom).toEqual([]);
    });

    it('never brings back an agent it removed, even if a racing listing still names it', async () => {
      vi.spyOn(GraphQLLiveKitClient.prototype, 'StopAgentRoomSession').mockResolvedValue(true);
      vi.spyOn(GraphQLLiveKitClient.prototype, 'GetRoomAgents').mockResolvedValue([
        { SessionBridgeID: 'bridge-1', AgentSessionID: 's1', Name: 'Sage', BotIdentity: 'agent-sess-1' },
      ]);
      const f = withRoster([SAGE]);
      await f.componentInstance.RemoveAgent(f.componentInstance.AgentsInRoom[0]);
      f.componentInstance.ToggleAgentsPanel();
      await settle(f);
      expect(f.componentInstance.AgentsInRoom).toEqual([]);
    });

    describe('RemoveAgentByIdentityHandler (Host Controls / participants panel)', () => {
      it('removes the roster agent whose bot identity matches', async () => {
        const stop = vi.spyOn(GraphQLLiveKitClient.prototype, 'StopAgentRoomSession').mockResolvedValue(true);
        const f = withRoster([SAGE]);
        await f.componentInstance.RemoveAgentByIdentityHandler('Agent-Sess-1');
        expect(stop).toHaveBeenCalledWith('bridge-1');
        expect(f.componentInstance.AgentsInRoom).toEqual([]);
      });

      it('hydrates the roster first when the agent is not in it yet', async () => {
        const stop = vi.spyOn(GraphQLLiveKitClient.prototype, 'StopAgentRoomSession').mockResolvedValue(true);
        vi.spyOn(GraphQLLiveKitClient.prototype, 'GetRoomAgents').mockResolvedValue([
          { SessionBridgeID: 'bridge-9', AgentSessionID: 's9', Name: 'Coach', BotIdentity: 'agent-s9' },
        ]);
        const f = render();
        await f.componentInstance.RemoveAgentByIdentityHandler('agent-s9');
        expect(stop).toHaveBeenCalledWith('bridge-9');
      });

      it('throws when no agent matches, and throws the real error when the removal fails', async () => {
        vi.spyOn(GraphQLLiveKitClient.prototype, 'StopAgentRoomSession').mockResolvedValue(false);
        const f = withRoster([SAGE]);
        await expect(f.componentInstance.RemoveAgentByIdentityHandler('agent-unknown')).rejects.toThrow('Could not find that agent');
        await expect(f.componentInstance.RemoveAgentByIdentityHandler('agent-sess-1')).rejects.toThrow(
          'Could not remove Sage from the meeting. Please try again.',
        );
        expect(f.componentInstance.AgentsInRoom).toHaveLength(1);
      });

      it('lets the participants panel remove agents, and shows a failure over the room', async () => {
        const stop = vi.spyOn(GraphQLLiveKitClient.prototype, 'StopAgentRoomSession').mockResolvedValue(true);
        const f = withRoster([SAGE]);
        const room = f.debugElement.query(By.directive(LiveKitRoomComponent))?.componentInstance as LiveKitRoomComponent | undefined;
        expect(room?.CanRemoveAgent).toBe(true);
        await f.componentInstance.OnRemoveAgentFromParticipants(person('agent-sess-1'));
        expect(stop).toHaveBeenCalledWith('bridge-1');

        await f.componentInstance.OnRemoveAgentFromParticipants(person('agent-gone'));
        expect(f.componentInstance.DeviceNotice).toContain('Could not find that agent');
      });
    });
  });

  it('hides the legacy turn-taking pickers by default', () => {
    const f = render({ AvailableAgents: AGENTS });
    f.componentInstance.ShowAgentsPanel = true;
    refresh(f);
    expect(f.componentInstance.EnableTurnTaking).toBe(false);
    expect(f.nativeElement.querySelector('select[title="Turn-taking mode"]')).toBeNull();
    expect(f.nativeElement.querySelector('select[title="How the agent decides it was addressed"]')).toBeNull();
  });

  it('shows the legacy turn-taking pickers when a host opts in', () => {
    const optedIn = render({ AvailableAgents: AGENTS, EnableTurnTaking: true });
    optedIn.componentInstance.ShowAgentsPanel = true;
    // MJ Meet 2.0: the per-agent turn pickers live in the add form's collapsible Model & voice tuning section.
    optedIn.componentInstance.ToggleModelVoiceTuning();
    refresh(optedIn);
    expect(optedIn.nativeElement.querySelector('select[title="Turn-taking mode"]')).not.toBeNull();
  });
});

describe('MergeAgentsInRoom', () => {
  it('adds server agents, fills bot identities and generic names, and keeps local-only rows', () => {
    const merged = MergeAgentsInRoom(
      [
        { SessionBridgeID: 'b1', TargetAgentID: null, Name: 'Agent', Removing: true },
        { SessionBridgeID: 'b2', TargetAgentID: 't2', Name: 'Local only' },
      ],
      [
        { SessionBridgeID: 'B1', AgentSessionID: 's1', Name: 'Sage', BotIdentity: 'agent-s1', TargetAgentID: 't1' },
        { SessionBridgeID: 'b3', AgentSessionID: 's3', Name: '', BotIdentity: 'agent-s3' },
      ],
    );
    expect(merged).toEqual([
      { SessionBridgeID: 'b1', TargetAgentID: 't1', Name: 'Sage', Removing: true, BotIdentity: 'agent-s1' },
      { SessionBridgeID: 'b2', TargetAgentID: 't2', Name: 'Local only' },
      { SessionBridgeID: 'b3', TargetAgentID: null, Name: 'Agent', BotIdentity: 'agent-s3' },
    ]);
  });
});
