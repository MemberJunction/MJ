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

import { MJLiveKitRoomComponent } from './mj-livekit-room.component';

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
    expect(f.componentInstance.AgentsInRoom).toEqual([{ SessionBridgeID: 'bridge-2', TargetAgentID: 'agent-coach', Name: 'Writing Coach' }]);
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
    expect(f.componentInstance.AgentsInRoom).toEqual([{ SessionBridgeID: 'bridge-1', TargetAgentID: 'agent-sage', Name: 'Sage' }]);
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
    const f = render({ Title: "Amith Nagarajan's Instant Meeting" });
    const title = f.nativeElement.querySelector('.lk-room__title') as HTMLElement;
    expect(title.textContent?.trim()).toBe("Amith Nagarajan's Instant Meeting");
    expect(title.textContent).not.toContain('mj-mtg-');
  });

  it('falls back to the room name when no title is given', () => {
    const title = render().nativeElement.querySelector('.lk-room__title') as HTMLElement;
    expect(title.textContent?.trim()).toBe('mj-mtg-7df4bd1f-e6fa-42fc-95cc-648254574a36');
  });
});
