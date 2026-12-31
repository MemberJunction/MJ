import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY, of } from 'rxjs';
import { Participant } from 'livekit-client';
import { ChangeDetectorRef } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { clearOverlayContainers, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import {
  GraphQLLiveKitClient,
  GraphQLMeetingClient,
  type LiveKitAgentRoomSessionResult,
  type LiveKitRecordingStorageStatus,
} from '@memberjunction/graphql-dataprovider';
import { LIVEKIT_ROOM_CONTROLLER_FACTORY, LiveKitRoomComponent } from '@memberjunction/ng-livekit-room';
import {
  LiveKitRoomEventBus,
  WHITEBOARD_ARTIFACT_MEETING_MARKER_PREFIX,
  type ILiveKitRoomController,
  type LiveKitParticipantView,
  type LiveKitRoomState,
} from '@memberjunction/livekit-room-core';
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
  SessionBridgeID: 'bridge-9',
  RoomName: 'room-1',
  ServerUrl: 'wss://example.test',
  ClientToken: 'token-9',
  Identity: 'user-1',
};

/**
 * DOM spec for the MJ Meet 2.0 L2 room wiring: ONE coordinated overlay (drawer tabs, popovers, the Invite modal never
 * stack), the real Invite People dialog, the AI Memory drawer projected into the room's drawer slot, agent behavior
 * modes, the recording availability explanation, and the whiteboard's direct meeting association.
 */
describe('MJLiveKitRoomComponent: MJ Meet 2.0 room wiring (DOM)', () => {
  beforeEach(() => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    loadCatalog.mockResolvedValue({ CoAgentID: 'co-agent-1', Targets: [{ ID: 'agent-coach', Name: 'Writing Coach' }] });
    vi.spyOn(GraphQLLiveKitClient.prototype, 'GetRoomAgents').mockResolvedValue([]);
    vi.spyOn(GraphQLLiveKitClient.prototype, 'GetRealtimeModelVoices').mockResolvedValue([]);
    const ready: LiveKitRecordingStorageStatus = { Configured: true, SupportedForLiveKitEgress: true };
    vi.spyOn(GraphQLLiveKitClient.prototype, 'GetRecordingStorageStatus').mockResolvedValue(ready);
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
  const innerRoom = (f: ComponentFixture<MJLiveKitRoomComponent>) =>
    f.debugElement.query(By.directive(LiveKitRoomComponent)).componentInstance as LiveKitRoomComponent;

  describe('one coordinated overlay', () => {
    it('drives the inner room: People & AI, Chat and AI Memory swap one drawer instead of stacking', () => {
      const f = render();
      const room = innerRoom(f);
      f.componentInstance.DispatchOverlay({ Type: 'OpenDrawer', Tab: 'people' });
      refresh(f);
      expect(room.ActiveDrawer).toBe('people');
      expect(f.componentInstance.ShowAgentsPanel).toBe(true);

      f.componentInstance.DispatchOverlay({ Type: 'OpenDrawer', Tab: 'chat' });
      refresh(f);
      expect(room.ActiveDrawer).toBe('chat');
      expect(f.componentInstance.ActiveDrawer).toBe('chat');
      expect(f.componentInstance.ShowAgentsPanel).toBe(false);

      f.componentInstance.DispatchOverlay({ Type: 'OpenDrawer', Tab: 'memory' });
      refresh(f);
      expect(room.ActiveDrawer).toBe('memory');
      expect(f.componentInstance.ActiveDrawer).toBe('memory');
    });

    it('mirrors drawer changes the inner room makes with its own controls', () => {
      const f = render();
      innerRoom(f).DispatchOverlay({ Type: 'OpenDrawer', Tab: 'people' });
      refresh(f);
      expect(f.componentInstance.ActiveDrawer).toBe('people');
      innerRoom(f).DispatchOverlay({ Type: 'Escape' });
      refresh(f);
      expect(f.componentInstance.ActiveDrawer).toBe('none');
    });

    it('closes the Devices popover when the Invite modal opens, so the two never stack', () => {
      const f = render({ MeetingID: 'mtg-1' });
      const room = innerRoom(f);
      f.componentInstance.DispatchOverlay({ Type: 'OpenPopover', Popover: 'devices' });
      refresh(f);
      expect(room.ActivePopover).toBe('devices');
      f.componentInstance.OpenInviteDialog();
      refresh(f);
      expect(room.ActivePopover).toBe('none');
      expect(room.ActiveModal).toBe('invite');
      expect(f.componentInstance.ActiveModal).toBe('invite');
    });

    it('reduces locally before the inner room exists', () => {
      const f = renderComponentFixture(MJLiveKitRoomComponent, {
        providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fakeController() }],
        inputs: { AutoStart: false, Mode: 'join' },
      });
      f.componentInstance.DispatchOverlay({ Type: 'ToggleDrawer', Tab: 'memory' });
      expect(f.componentInstance.ActiveDrawer).toBe('memory');
      f.componentInstance.DispatchOverlay({ Type: 'ToggleDrawer', Tab: 'memory' });
      expect(f.componentInstance.ActiveDrawer).toBe('none');
    });
  });

  describe('Invite People dialog', () => {
    it('renders the real invite dialog for the invite modal state and closes it again', () => {
      const requested = vi.fn();
      const f = render({ MeetingID: 'mtg-1', Title: 'Acme Corp sync' });
      f.componentInstance.InvitePeopleRequested.subscribe(requested);
      expect(f.componentInstance.ShowInvitePill).toBe(true);
      f.componentInstance.OpenInviteDialog();
      refresh(f);
      expect(q(f, 'mj-invite-dialog')).not.toBeNull();
      expect(f.componentInstance.ActiveModal).toBe('invite');
      expect(requested).toHaveBeenCalledWith('room-1');
      f.componentInstance.CloseInviteDialog();
      refresh(f);
      expect(f.componentInstance.ActiveModal).toBe('none');
    });

    it("opens the dialog from the room's own Invite pill", () => {
      const f = render({ MeetingID: 'mtg-1' });
      f.componentInstance.OnRoomInviteRequested();
      refresh(f);
      expect(f.componentInstance.ActiveModal).toBe('invite');
    });

    it('delivers through the host InviteSender when one is bound', () => {
      const sender = vi.fn(async () => ({ Success: true }));
      const f = render({ MeetingID: 'mtg-1', InviteSender: sender });
      expect(f.componentInstance.InviteDispatcher).toBe(sender);
    });

    it('without a meeting, leaves the invite to the host (no room dialog, modal state closed)', () => {
      const requested = vi.fn();
      const f = render();
      f.componentInstance.InvitePeopleRequested.subscribe(requested);
      expect(f.componentInstance.ShowInvitePill).toBe(true);
      expect(f.componentInstance.ShowInviteDialog).toBe(false);
      innerRoom(f).DispatchOverlay({ Type: 'OpenModal', Modal: 'invite' });
      f.componentInstance.OnRoomInviteRequested();
      refresh(f);
      expect(f.componentInstance.ActiveModal).toBe('none');
      expect(q(f, 'mj-invite-dialog')).toBeNull();
      expect(requested).toHaveBeenCalledWith('room-1');
    });

    it('offers no invite in the preview room', () => {
      const f = render({ Mode: 'preview' });
      expect(f.componentInstance.ShowInvitePill).toBe(false);
      expect(f.componentInstance.ShowInviteDialog).toBe(false);
    });
  });

  describe('Explorer back pill', () => {
    it('forwards ShowExplorerBack to the room and re-emits ExplorerBackRequested', () => {
      const back = vi.fn();
      const f = render({ ShowExplorerBack: true, ExplorerBackLabel: 'Explorer' });
      f.componentInstance.ExplorerBackRequested.subscribe(back);
      const room = innerRoom(f);
      expect(room.ShowExplorerBack).toBe(true);
      room.ExplorerBackRequested.emit();
      expect(back).toHaveBeenCalledOnce();
    });
  });

  describe('AI Memory drawer', () => {
    it('projects the memory drawer into the room and shows linked records, proposals and agent notes', () => {
      const f = render({
        LinkedRecords: [{ EntityName: 'Accounts', RecordID: 'acc-1', Label: 'Acme Corp' }],
        ProposedActions: [{ ID: 'p-1', Title: 'Create Task: Send revised MSA', ProposedBy: 'Sage' }],
      });
      f.componentInstance.OnRoomChatMessage({
        ID: 'm-1',
        Sender: 'Sage',
        SenderIdentity: 'agent-sage',
        Text: 'Decision: ship Friday',
        Timestamp: Date.now(),
        IsLocal: false,
      });
      f.componentInstance.OnRoomChatMessage({ ID: 'm-2', Sender: 'Priya Nair', SenderIdentity: 'user_priya', Text: 'hi', Timestamp: Date.now(), IsLocal: false });
      f.componentInstance.DispatchOverlay({ Type: 'OpenDrawer', Tab: 'memory' });
      refresh(f);
      expect(f.nativeElement.querySelector('mj-meet-memory-drawer')).not.toBeNull();
      expect(f.componentInstance.MemoryTimeline.map((n) => n.Text)).toEqual(['Decision: ship Friday']);
      expect(f.componentInstance.PendingProposalCount).toBe(1);
      expect(f.componentInstance.EffectiveLinkedRecords.map((r) => r.Label)).toEqual(['Acme Corp']);
    });

    it('approves through the executor, and a failure stays visible with its reason', async () => {
      const executor = vi.fn().mockResolvedValueOnce({ Success: false, ErrorMessage: 'No permission' }).mockResolvedValueOnce({ Success: true });
      const approved = vi.fn();
      const f = render({ ProposedActions: [{ ID: 'p-1', Title: 'Create Task' }], ProposedActionExecutor: executor });
      f.componentInstance.ProposedActionApproved.subscribe(approved);
      const view = f.componentInstance.ProposedActionViews[0];
      await f.componentInstance.ApproveProposedAction(view);
      expect(f.componentInstance.ProposedActionViews[0]).toMatchObject({ Status: 'Failed', Error: 'No permission' });
      expect(approved).not.toHaveBeenCalled();
      await f.componentInstance.ApproveProposedAction(view);
      expect(f.componentInstance.ProposedActionViews[0].Status).toBe('Approved');
      expect(approved).toHaveBeenCalledOnce();
      expect(f.componentInstance.PendingProposalCount).toBe(0);
    });

    it('never reports an action saved without an executor: Approve is unavailable and nothing is approved (H5)', async () => {
      const approved = vi.fn();
      const f = render({ ProposedActions: [{ ID: 'p-1', Title: 'Create Task' }] });
      f.componentInstance.ProposedActionApproved.subscribe(approved);
      f.componentInstance.DispatchOverlay({ Type: 'OpenDrawer', Tab: 'memory' });
      refresh(f);
      expect(q(f, 'mj-memory-proposal-unavailable')?.textContent).toContain('Action execution unavailable');
      expect((q(f, 'mj-memory-proposal-approve') as HTMLButtonElement | null)?.disabled).toBe(true);
      await f.componentInstance.ApproveProposedAction(f.componentInstance.ProposedActionViews[0]);
      expect(f.componentInstance.ProposedActionViews[0].Status).toBe('Failed');
      expect(approved).not.toHaveBeenCalled();
      refresh(f);
      expect(q(f, 'mj-memory-proposal-approved')).toBeNull();
    });

    it('dismisses a proposal out of the drawer', () => {
      const dismissed = vi.fn();
      const f = render({ ProposedActions: [{ ID: 'p-1', Title: 'Create Task' }] });
      f.componentInstance.ProposedActionDismissed.subscribe(dismissed);
      f.componentInstance.DismissProposedAction(f.componentInstance.ProposedActionViews[0]);
      expect(f.componentInstance.ProposedActionViews).toEqual([]);
      expect(dismissed).toHaveBeenCalledOnce();
    });

    it("uses the meeting's StartedAt for the call timer when the host gives no CallStartedAt", () => {
      const f = render({
        Meeting: { StartedAt: '2026-12-16T15:00:00Z', AccessPolicy: 'Open', WaitingRoomEnabled: true, SourceEntityID: null, SourceRecordID: null },
      });
      expect(f.componentInstance.EffectiveCallStartedAt).toBe('2026-12-16T15:00:00Z');
      expect(f.componentInstance.EffectiveAccessPolicy).toBe('Open');
      expect(f.componentInstance.EffectiveWaitingRoomEnabled).toBe(true);
    });
  });

  describe('agent behavior modes', () => {
    it('maps the initial BehaviorMode onto turn-taking settings when starting the agent', async () => {
      const start = vi.spyOn(GraphQLLiveKitClient.prototype, 'StartAgentRoomSession').mockResolvedValue(STARTED);
      const f = render({ Mode: 'agent', AgentID: 'co-agent-1', TargetAgentID: 'agent-coach', BehaviorMode: 'co_host', ConnectTimeoutMs: 0 });
      await f.componentInstance.Start();
      expect(start).toHaveBeenCalledWith(expect.objectContaining({ TurnMode: 'Hybrid', TurnAddressing: 'Auto' }));
      expect(f.componentInstance.AgentsInRoom[0].BehaviorMode).toBe('co_host');
    });

    it('lets explicit TurnMode win over the BehaviorMode mapping', async () => {
      const start = vi.spyOn(GraphQLLiveKitClient.prototype, 'StartAgentRoomSession').mockResolvedValue(STARTED);
      const f = render({ Mode: 'agent', AgentID: 'co-agent-1', BehaviorMode: 'co_host', TurnMode: 'Passive', ConnectTimeoutMs: 0 });
      await f.componentInstance.Start();
      expect(start).toHaveBeenCalledWith(expect.objectContaining({ TurnMode: 'Passive', TurnAddressing: 'Auto' }));
    });

    it('adds a Silent Scribe agent with the scribe turn settings and labels its row', async () => {
      const start = vi.spyOn(GraphQLLiveKitClient.prototype, 'StartAgentRoomSession').mockResolvedValue(STARTED);
      const f = render({ AgentID: 'co-agent-1', AvailableAgents: [{ ID: 'agent-coach', Name: 'Writing Coach' }] });
      f.componentInstance.OnAddTargetSelected('agent-coach');
      f.componentInstance.OnAddBehaviorSelected('silent_scribe');
      await f.componentInstance.AddAgent();
      expect(start).toHaveBeenCalledWith(expect.objectContaining({ TurnMode: 'Passive', TurnAddressing: 'Regex' }));
      const agent = f.componentInstance.AgentsInRoom[0];
      expect(agent.BehaviorMode).toBe('silent_scribe');
      expect(f.componentInstance.AgentRowMeta(agent)).toBe('Silent Scribe');
      expect(f.componentInstance.AddBehaviorMode).toBe('on_cue');
    });

    it('pauses and resumes an agent by identity and keys behavior modes by bot identity', () => {
      const paused = vi.fn();
      const f = render();
      f.componentInstance.AgentPauseChanged.subscribe(paused);
      f.componentInstance.AgentsInRoom = [{ SessionBridgeID: 'b-1', TargetAgentID: null, Name: 'Sage', BotIdentity: 'agent-sage', BehaviorMode: 'co_host' }];
      expect(f.componentInstance.AgentBehaviorModes).toEqual({ 'agent-sage': 'co_host' });
      f.componentInstance.ToggleAgentPause(f.componentInstance.AgentsInRoom[0]);
      expect(f.componentInstance.IsAgentPaused('agent-sage')).toBe(true);
      expect(f.componentInstance.AgentRowMeta(f.componentInstance.AgentsInRoom[0])).toBe('Co-Host · Voice muted for you');
      expect(paused).toHaveBeenCalledWith({ Identity: 'agent-sage', Paused: true, SessionBridgeID: 'b-1' });
      f.componentInstance.OnAgentPauseToggled({ Identity: 'agent-sage', Paused: false });
      expect(f.componentInstance.IsAgentPaused('agent-sage')).toBe(false);
    });

    it('Tune opens People & AI on an inline tuning panel seeded with the agent behavior', () => {
      const f = render();
      f.componentInstance.AgentsInRoom = [{ SessionBridgeID: 'b-1', TargetAgentID: null, Name: 'Sage', BotIdentity: 'agent-sage', BehaviorMode: 'co_host' }];
      f.componentInstance.OnAgentTuneRequested({ Identity: 'agent-sage' });
      refresh(f);
      expect(f.componentInstance.ActiveDrawer).toBe('people');
      expect(f.componentInstance.IsAgentFocused(f.componentInstance.AgentsInRoom[0])).toBe(true);
      expect(q(f, 'mj-agents-tune-panel-b-1')).not.toBeNull();
      expect(q(f, 'mj-agents-tune-apply-b-1')).not.toBeNull();
      expect(f.componentInstance.TuneBehaviorMode).toBe('co_host');
    });

    it('Apply restarts the agent with the tuned behavior, replacing its roster row only after the server confirms (H4)', async () => {
      const stop = vi.spyOn(GraphQLLiveKitClient.prototype, 'StopAgentRoomSession').mockResolvedValue(true);
      const start = vi.spyOn(GraphQLLiveKitClient.prototype, 'StartAgentRoomSession').mockResolvedValue({ ...STARTED, SessionBridgeID: 'b-2' });
      const f = render({ AgentID: 'co-agent-1' });
      const sage = { SessionBridgeID: 'b-1', TargetAgentID: 'agent-sage', Name: 'Sage', BotIdentity: 'agent-sage', BehaviorMode: 'co_host' as const };
      f.componentInstance.AgentsInRoom = [sage];
      f.componentInstance.TuneAgent(sage);
      f.componentInstance.OnTuneBehaviorSelected('silent_scribe');
      await f.componentInstance.ApplyAgentTuning(sage);
      expect(stop).toHaveBeenCalledWith('b-1');
      expect(start).toHaveBeenCalledWith(expect.objectContaining({ TargetAgentID: 'agent-sage', TurnMode: 'Passive', TurnAddressing: 'Regex', RoomName: 'room-1' }));
      expect(f.componentInstance.AgentsInRoom).toEqual([expect.objectContaining({ SessionBridgeID: 'b-2', BehaviorMode: 'silent_scribe' })]);
      expect(f.componentInstance.TuneError).toBeNull();
    });

    it('Apply keeps the agent and says so when the server will not stop it', async () => {
      vi.spyOn(GraphQLLiveKitClient.prototype, 'StopAgentRoomSession').mockResolvedValue(false);
      const start = vi.spyOn(GraphQLLiveKitClient.prototype, 'StartAgentRoomSession');
      const f = render({ AgentID: 'co-agent-1' });
      const sage = { SessionBridgeID: 'b-1', TargetAgentID: 'agent-sage', Name: 'Sage', BotIdentity: 'agent-sage' };
      f.componentInstance.AgentsInRoom = [sage];
      f.componentInstance.TuneAgent(sage);
      await f.componentInstance.ApplyAgentTuning(sage);
      expect(start).not.toHaveBeenCalled();
      expect(f.componentInstance.AgentsInRoom).toHaveLength(1);
      expect(f.componentInstance.TuneError).toContain('current settings are unchanged');
    });
  });

  describe('Silent Scribe identity and Tune recovery (H4-R2)', () => {
    it('seats a newly started agent with its bot identity from the start response, so Silent Scribe mutes at once', async () => {
      vi.spyOn(GraphQLLiveKitClient.prototype, 'StartAgentRoomSession').mockResolvedValue({ ...STARTED, AgentIdentity: 'agent-session-9' });
      const f = render({ AgentID: 'co-agent-1', AvailableAgents: [{ ID: 'agent-coach', Name: 'Writing Coach' }] });
      f.componentInstance.OnAddTargetSelected('agent-coach');
      f.componentInstance.OnAddBehaviorSelected('silent_scribe');
      await f.componentInstance.AddAgent();
      expect(f.componentInstance.AgentsInRoom[0].BotIdentity).toBe('agent-session-9');
      expect(f.componentInstance.AgentBehaviorModes).toEqual({ 'agent-session-9': 'silent_scribe' });
    });

    it('keeps a durable recovery card with Retry when Tune stopped the agent but it could not rejoin', async () => {
      vi.spyOn(GraphQLLiveKitClient.prototype, 'StopAgentRoomSession').mockResolvedValue(true);
      const start = vi
        .spyOn(GraphQLLiveKitClient.prototype, 'StartAgentRoomSession')
        .mockResolvedValueOnce({ ...STARTED, Success: false, ErrorMessage: 'Model unavailable' })
        .mockResolvedValueOnce({ ...STARTED, SessionBridgeID: 'b-3', AgentIdentity: 'agent-b3' });
      const f = render({ AgentID: 'co-agent-1' });
      const sage = { SessionBridgeID: 'b-1', TargetAgentID: 'agent-sage', Name: 'Sage', BotIdentity: 'agent-sage', BehaviorMode: 'co_host' as const };
      f.componentInstance.AgentsInRoom = [sage];
      f.componentInstance.TuneAgent(sage);
      f.componentInstance.OnTuneBehaviorSelected('silent_scribe');
      await f.componentInstance.ApplyAgentTuning(sage);
      refresh(f);
      expect(f.componentInstance.AgentsInRoom).toEqual([]);
      expect(q(f, 'mj-agents-tune-recovery')).not.toBeNull();
      expect(q(f, 'mj-agents-tune-recovery-message')?.textContent).toContain('Model unavailable');

      await f.componentInstance.RetryTuneRecovery();
      refresh(f);
      expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ TargetAgentID: 'agent-sage', TurnMode: 'Passive', TurnAddressing: 'Regex' }));
      expect(f.componentInstance.TuneRecovery).toBeNull();
      expect(q(f, 'mj-agents-tune-recovery')).toBeNull();
      expect(f.componentInstance.AgentsInRoom).toEqual([
        expect.objectContaining({ SessionBridgeID: 'b-3', BotIdentity: 'agent-b3', BehaviorMode: 'silent_scribe' }),
      ]);
    });
  });

  describe('AI Memory proposals (H5-R2)', () => {
    it('approving the same proposal twice runs the executor once', async () => {
      const executor = vi.fn(async () => ({ Success: true }));
      const f = render({ ProposedActions: [{ ID: 'p-1', Title: 'Create Task' }], ProposedActionExecutor: executor });
      const view = f.componentInstance.ProposedActionViews[0];
      await Promise.all([f.componentInstance.ApproveProposedAction(view), f.componentInstance.ApproveProposedAction(view)]);
      await f.componentInstance.ApproveProposedAction(f.componentInstance.ProposedActionViews[0]);
      expect(executor).toHaveBeenCalledTimes(1);
      expect(f.componentInstance.ProposedActionViews[0].Status).toBe('Approved');
    });

    it('seeds persisted decisions: an executed proposal shows Approved and never re-runs; a dismissed one stays hidden', async () => {
      const executor = vi.fn(async () => ({ Success: true }));
      const f = render({
        ProposedActions: [{ ID: 'p-1', Title: 'Create Task' }, { ID: 'p-2', Title: 'Send recap' }],
        ProposedActionExecutor: executor,
        ProposalDecisions: { Approved: ['P-1'], Dismissed: ['p-2'] },
      });
      expect(f.componentInstance.ProposedActionViews.map((v) => [v.ID, v.Status])).toEqual([['p-1', 'Approved']]);
      await f.componentInstance.ApproveProposedAction(f.componentInstance.ProposedActionViews[0]);
      expect(executor).not.toHaveBeenCalled();
    });

    it('takes live proposals and notes from an agent on the AI Memory topic, ignoring people and malformed data', () => {
      const f = render();
      const updates: string[] = [];
      f.componentInstance.MemoryUpdateReceived.subscribe((u) => updates.push(u.Kind));
      const send = (text: string, from?: string) =>
        f.componentInstance.OnRoomDataReceived({ Text: text, Bytes: new Uint8Array(), Topic: 'mj.meet.memory', FromIdentity: from });
      send(JSON.stringify({ Version: 1, Kind: 'proposed-action', ID: 'live-1', Title: 'Create Task: Follow up' }), 'agent-sage');
      send(JSON.stringify({ Version: 1, Kind: 'decision', ID: 'd-1', Text: 'Ship the 120-seat tier' }), 'agent-sage');
      send(JSON.stringify({ Version: 1, Kind: 'proposed-action', ID: 'spoof', Title: 'Delete everything' }), 'person-1');
      send('not json', 'agent-sage');
      send(JSON.stringify({ Version: 1, Kind: 'proposed-action', ID: 'live-1', Title: 'Duplicate' }), 'agent-sage');
      expect(f.componentInstance.ProposedActionViews.map((v) => v.ID)).toEqual(['live-1']);
      expect(f.componentInstance.MemoryTimeline.map((n) => n.ID)).toEqual(['d-1']);
      expect(updates).toEqual(['proposed-action', 'note', 'proposed-action']);
    });
  });

  describe('recording availability', () => {
    it('hides recording for non-moderators', () => {
      expect(render({ IsHost: false }).componentInstance.RecordingAvailability.State).toBe('Hidden');
    });

    it('hides recording in the preview room', () => {
      expect(render({ Mode: 'preview', IsHost: true }).componentInstance.RecordingAvailability.State).toBe('Hidden');
    });

    it('explains a recording policy of Off to the host instead of hiding the control silently', () => {
      const f = render({ IsHost: true, MeetingID: 'mtg-1', RecordingPolicy: 'Off' });
      expect(f.componentInstance.RecordingAvailability).toMatchObject({ State: 'Prohibited', ShowDockControl: false, ShowSection: true });
      expect(f.componentInstance.RecordingAvailability.Message).toContain('turned off');
    });

    it('explains unconfigured recording storage', () => {
      const f = render({ IsHost: true, RecordingPolicy: 'Allowed' });
      const missing: LiveKitRecordingStorageStatus = { Configured: false, SupportedForLiveKitEgress: false };
      f.componentInstance.RecordingStorageStatus = missing;
      expect(f.componentInstance.RecordingAvailability.State).toBe('Unavailable');
      expect(f.componentInstance.ShowActionStrip).toBe(true);
    });

    it('shows the dock record control to a host when storage is ready', () => {
      const f = render({ IsHost: true, RecordingPolicy: 'Allowed' });
      expect(f.componentInstance.RecordingAvailability).toMatchObject({ State: 'Available', ShowDockControl: true });
      expect(innerRoom(f).ShowRecordingControl).toBe(true);
    });

    it('never offers recording when the host turns EnableRecording off', () => {
      const f = render({ IsHost: true, EnableRecording: false });
      expect(f.componentInstance.RecordingAvailability.State).toBe('Hidden');
      expect(innerRoom(f).ShowRecordingControl).toBe(false);
    });
  });

  describe('whiteboard → meeting association', () => {
    it('saves the snapshot with the meeting marker and the structured meeting id', async () => {
      interface FakeRecord {
        ID: string;
        Description?: string;
        Configuration?: string | null;
        NewRecord: () => boolean;
        Save: () => Promise<boolean>;
      }
      const artifact: FakeRecord = { ID: 'art-1', NewRecord: () => true, Save: async () => true };
      const version: FakeRecord = { ID: 'ver-1', Configuration: null, NewRecord: () => true, Save: async () => true };
      const user = new UserInfo(undefined, { ID: '22222222-2222-4222-8222-222222222222', Name: 'Elena Vance', Email: 'elena@example.test' });
      const provider: Pick<IMetadataProvider, 'CurrentUser' | 'GetEntityObject'> = {
        CurrentUser: user,
        GetEntityObject: (async (entityName: string) => (entityName === 'MJ: Artifacts' ? artifact : version)) as IMetadataProvider['GetEntityObject'],
      };
      const f = render({ MeetingID: 'ABCD-1234', Title: 'Acme Corp sync', Provider: provider as IMetadataProvider });
      const saved = await f.componentInstance.OnSaveWhiteboardArtifact({ Title: 'Board', SnapshotJson: '{}' });
      expect(saved).toEqual({ ArtifactID: 'art-1', VersionID: 'ver-1' });
      expect(artifact.Description).toContain(`${WHITEBOARD_ARTIFACT_MEETING_MARKER_PREFIX}abcd-1234`);
      expect(JSON.parse(version.Configuration ?? '{}')).toEqual({ meetMeetingID: 'ABCD-1234', meetRoomName: 'room-1' });
      expect(f.componentInstance.WhiteboardSaveStatusLabel).toContain('Saved to Meeting Memory');
    });

    it('drawing during a slow manual save keeps the newer revision dirty (H6-R2)', async () => {
      interface FakeRecord {
        ID: string;
        NewRecord: () => boolean;
        Save: () => Promise<boolean>;
      }
      let releaseSave: (ok: boolean) => void = () => undefined;
      const artifact: FakeRecord = { ID: 'art-1', NewRecord: () => true, Save: () => new Promise<boolean>((res) => (releaseSave = res)) };
      const version: FakeRecord = { ID: 'ver-1', NewRecord: () => true, Save: async () => true };
      const user = new UserInfo(undefined, { ID: '22222222-2222-4222-8222-222222222222', Name: 'Elena Vance', Email: 'elena@example.test' });
      const provider: Pick<IMetadataProvider, 'CurrentUser' | 'GetEntityObject'> = {
        CurrentUser: user,
        GetEntityObject: (async (entityName: string) => (entityName === 'MJ: Artifacts' ? artifact : version)) as IMetadataProvider['GetEntityObject'],
      };
      const f = render({ MeetingID: 'ABCD-1234', Title: 'Acme Corp sync', Provider: provider as IMetadataProvider });
      const room = f.componentInstance;
      room.OnWhiteboardDirty('{"v":1}');
      const saving = room.OnSaveWhiteboardArtifact({ Title: 'Board', SnapshotJson: '{"v":1}' });
      await Promise.resolve();
      room.OnWhiteboardDirty('{"v":2}'); // drawn while the manual save is in flight
      releaseSave(true);
      await saving;
      expect(room.WhiteboardDirty).toBe(true);
    });

    it('the BeforeRoomLeave hook persists the last dirty revision before the core room disconnects (H6-R2)', async () => {
      const f = render({ MeetingID: 'ABCD-1234', Title: 'Acme Corp sync' });
      const flush = vi.spyOn(f.componentInstance, 'FlushWhiteboardAutosave').mockResolvedValue(true);
      await f.componentInstance.BeforeRoomLeave();
      expect(flush).toHaveBeenCalledOnce();
      const source = f.debugElement.query(By.css('mj-livekit-room'));
      expect(source).not.toBeNull();
    });

    it('auto-saves a dirty meeting board into ONE artifact (new versions) and flushes before leaving (H6)', async () => {
      interface FakeRecord {
        ID: string;
        ArtifactID?: string;
        VersionNumber?: number;
        Content?: string;
        NewRecord: () => boolean;
        Save: () => Promise<boolean>;
      }
      const artifacts: FakeRecord[] = [];
      const versions: FakeRecord[] = [];
      const user = new UserInfo(undefined, { ID: '22222222-2222-4222-8222-222222222222', Name: 'Elena Vance', Email: 'elena@example.test' });
      const provider: Pick<IMetadataProvider, 'CurrentUser' | 'GetEntityObject'> = {
        CurrentUser: user,
        GetEntityObject: (async (entityName: string) => {
          const list = entityName === 'MJ: Artifacts' ? artifacts : versions;
          const record: FakeRecord = { ID: `${entityName === 'MJ: Artifacts' ? 'art' : 'ver'}-${list.length + 1}`, NewRecord: () => true, Save: async () => true };
          list.push(record);
          return record;
        }) as IMetadataProvider['GetEntityObject'],
      };
      vi.useFakeTimers();
      try {
        const f = render({ MeetingID: 'ABCD-1234', Title: 'Acme Corp sync', Provider: provider as IMetadataProvider });
        f.componentInstance.OnWhiteboardDirty('{"v":1}');
        expect(f.componentInstance.WhiteboardDirty).toBe(true);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(artifacts).toHaveLength(1);
        expect(versions.map((v) => v.VersionNumber)).toEqual([1]);
        f.componentInstance.OnWhiteboardDirty('{"v":2}');
        await f.componentInstance.LeaveRoom();
        expect(artifacts).toHaveLength(1);
        expect(versions.map((v) => [v.ArtifactID, v.VersionNumber, v.Content])).toEqual([
          ['art-1', 1, '{"v":1}'],
          ['art-1', 2, '{"v":2}'],
        ]);
        expect(f.componentInstance.WhiteboardDirty).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('recording stop without a local egress id (H7)', () => {
    it('resolves the active egress from the server and stops it; a failure is a notice, never a disconnect', async () => {
      const segments = vi.spyOn(GraphQLMeetingClient.prototype, 'MeetingRecordingSegments').mockResolvedValue([
        { ID: 's-1', MeetingID: 'm-1', EgressID: 'eg-old', SegmentIndex: 1, RecordingMode: 'Composite', Status: 'Ready', StartedAt: '2026-12-16T15:00:00Z' },
        { ID: 's-2', MeetingID: 'm-1', EgressID: 'eg-live', SegmentIndex: 2, RecordingMode: 'Composite', Status: 'Recording', StartedAt: '2026-12-16T15:10:00Z' },
      ]);
      const stop = vi
        .spyOn(GraphQLLiveKitClient.prototype, 'StopRecording')
        .mockResolvedValueOnce({ Success: false, ErrorMessage: 'Egress busy' })
        .mockResolvedValueOnce({ Success: true });
      const errors: string[] = [];
      const f = render({ MeetingID: 'm-1', IsHost: true, IsRecording: true });
      f.componentInstance.ErrorOccurred.subscribe((e) => errors.push(e.Kind));
      await f.componentInstance.OnToggleRecording();
      expect(segments).toHaveBeenCalledWith('m-1');
      expect(stop).toHaveBeenLastCalledWith('eg-live');
      expect(f.componentInstance.IsRecording).toBe(true);
      expect(f.componentInstance.DeviceNotice).toBe('Egress busy');
      expect(f.componentInstance.errorMessage).toBeNull();
      expect(errors).toEqual(['recording']);
      await f.componentInstance.OnToggleRecording();
      expect(f.componentInstance.IsRecording).toBe(false);
    });

    it('after another moderator stops egress A and starts B, Stop targets B — never the cached A (H7-R2)', async () => {
      vi.spyOn(GraphQLLiveKitClient.prototype, 'StartRecording').mockResolvedValue({ Success: true, EgressID: 'eg-A', SegmentIndex: 1 });
      const stop = vi.spyOn(GraphQLLiveKitClient.prototype, 'StopRecording').mockResolvedValue({ Success: true });
      const segments = vi.spyOn(GraphQLMeetingClient.prototype, 'MeetingRecordingSegments');
      const f = render({ MeetingID: 'm-1', IsHost: true });
      const room = f.componentInstance;
      Reflect.set(room, 'RecordingConsentAcceptedForRoom', true);
      // 1. The local host starts egress A (cached locally).
      Reflect.apply(Reflect.get(room, 'startRecordingAfterConsent') as () => Promise<void>, room, []);
      await Promise.resolve();
      await Promise.resolve();
      expect(room.IsRecording).toBe(true);
      // 2-3. Another moderator stops A, then starts B (server-originated moderation packets).
      const moderation = (action: string) =>
        room.OnRoomDataReceived({ Text: JSON.stringify({ Version: 1, Action: action }), Bytes: new Uint8Array(), Topic: 'mj.moderation' });
      moderation('RecordingStopped');
      moderation('RecordingStarted');
      room.RecordingConsentVisible = false;
      segments.mockResolvedValue([
        { ID: 's-1', MeetingID: 'm-1', EgressID: 'eg-A', SegmentIndex: 1, RecordingMode: 'Composite', Status: 'Ready', StartedAt: '2026-12-16T15:00:00Z' },
        { ID: 's-2', MeetingID: 'm-1', EgressID: 'eg-B', SegmentIndex: 2, RecordingMode: 'Composite', Status: 'Recording', StartedAt: '2026-12-16T15:10:00Z' },
      ]);
      // 4. The local host clicks Stop.
      await room.OnToggleRecording();
      expect(stop).toHaveBeenCalledTimes(1);
      expect(stop).toHaveBeenCalledWith('eg-B');
    });

    it('prefers the server over a cached egress even with no remote event in between (H7-R2)', async () => {
      const stop = vi.spyOn(GraphQLLiveKitClient.prototype, 'StopRecording').mockResolvedValue({ Success: true });
      vi.spyOn(GraphQLMeetingClient.prototype, 'MeetingRecordingSegments').mockResolvedValue([
        { ID: 's-2', MeetingID: 'm-1', EgressID: 'eg-current', SegmentIndex: 2, RecordingMode: 'Composite', Status: 'Recording', StartedAt: '2026-12-16T15:10:00Z' },
      ]);
      const f = render({ MeetingID: 'm-1', IsHost: true, IsRecording: true });
      Reflect.set(f.componentInstance, 'currentEgressId', 'eg-stale');
      await f.componentInstance.OnToggleRecording();
      expect(stop).toHaveBeenCalledWith('eg-current');
    });

    it('falls back to the cached egress only when the server lookup fails (H7-R2)', async () => {
      const stop = vi.spyOn(GraphQLLiveKitClient.prototype, 'StopRecording').mockResolvedValue({ Success: true });
      vi.spyOn(GraphQLMeetingClient.prototype, 'MeetingRecordingSegments').mockRejectedValue(new Error('offline'));
      const f = render({ MeetingID: 'm-1', IsHost: true, IsRecording: true });
      Reflect.set(f.componentInstance, 'currentEgressId', 'eg-cached');
      await f.componentInstance.OnToggleRecording();
      expect(stop).toHaveBeenCalledWith('eg-cached');
    });
  });
});
