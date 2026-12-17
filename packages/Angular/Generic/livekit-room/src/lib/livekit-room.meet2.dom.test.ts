import { describe, it, expect, vi, afterEach } from 'vitest';
import { Component, ChangeDetectorRef } from '@angular/core';
import { By } from '@angular/platform-browser';
import { BehaviorSubject, EMPTY } from 'rxjs';
import { Participant } from 'livekit-client';
import { renderComponentFixture, query, queryAll, text, clearOverlayContainers } from '@memberjunction/ng-test-utils';
import {
  LiveKitRoomEventBus,
  type ILiveKitRoomController,
  type LiveKitParticipantView,
  type LiveKitRoomState,
  type MeetDrawerTab,
  type MeetPopover,
  type MeetModal,
  type MeetStageMode,
} from '@memberjunction/livekit-room-core';
import { LiveKitRoomComponent, LIVEKIT_ROOM_CONTROLLER_FACTORY } from './livekit-room.component';
import { LiveKitDrawerMemoryDirective } from './livekit-room-slots';
import { LiveKitWhiteboardSurfaceComponent } from './components/livekit-whiteboard-surface.component';

type RoomInputValue = string | number | boolean | object | null | undefined;

/**
 * MJ Meet 2.0 chrome on `<mj-livekit-room>`: the minimal top bar, the single floating dock with ONE Share button, the
 * coordinated overlay manager (one drawer, one popover, one modal, Escape closes the top-most), the organic AI
 * presence tile, small-room viewport rules, and Studio whiteboard mode. Driven by a fake controller (no media).
 */
describe('LiveKitRoomComponent — MJ Meet 2.0 chrome (DOM, fake controller)', () => {
  afterEach(() => {
    clearOverlayContainers();
    vi.restoreAllMocks();
  });

  const person = (identity: string, over: Partial<LiveKitParticipantView> = {}): LiveKitParticipantView => {
    const raw = new Participant(identity, identity, identity);
    vi.spyOn(raw, 'getTrackPublication').mockImplementation(() => undefined);
    return {
      Identity: identity,
      DisplayName: identity,
      IsLocal: false,
      Role: 'participant',
      IsSpeaking: false,
      AudioLevel: 0,
      HasAudio: true,
      HasVideo: false,
      IsScreenSharing: false,
      ConnectionQuality: 'good',
      Raw: raw,
      ...over,
    };
  };
  const agent = (identity: string, over: Partial<LiveKitParticipantView> = {}) => person(identity, { Role: 'agent', ...over });

  const makeController = (initial: LiveKitRoomState) => {
    const state = new BehaviorSubject<LiveKitRoomState>(initial);
    const events = new LiveKitRoomEventBus();
    const listDevices = vi.fn(async () => []);
    const requestWhiteboardSync = vi.fn(async () => true);
    const controller: ILiveKitRoomController = {
      Events: events,
      State$: state.asObservable(),
      TextStreams$: EMPTY,
      ByteStreams$: EMPTY,
      get State() {
        return state.value;
      },
      get Status() {
        return state.value.Status;
      },
      Connect: vi.fn(async () => undefined),
      Disconnect: vi.fn(async () => true),
      Dispose: vi.fn(),
      SetMicrophoneEnabled: vi.fn(async () => undefined),
      SetCameraEnabled: vi.fn(async () => undefined),
      SetScreenShareEnabled: vi.fn(async () => undefined),
      ChangeScreenShare: vi.fn(async () => undefined),
      ToggleMicrophone: vi.fn(async () => true),
      ToggleCamera: vi.fn(async () => true),
      ToggleScreenShare: vi.fn(async () => true),
      StartAudio: vi.fn(async () => undefined),
      SwitchDevice: vi.fn(async () => undefined),
      SetNoiseFilterEnabled: vi.fn(async () => true),
      SetBackgroundEffect: vi.fn(async () => true),
      SendData: vi.fn(async () => true),
      SendText: vi.fn(async () => true),
      StreamText: vi.fn(async () => null),
      SendFile: vi.fn(async () => true),
      RegisterRpcMethod: vi.fn(() => () => undefined),
      UnregisterRpcMethod: vi.fn(),
      PerformRpc: vi.fn(async () => ''),
      GetTelemetrySnapshot: vi.fn(() => ({
        CapturedAt: 0,
        ConnectedCount: 0,
        DisconnectedCount: 0,
        ReconnectCount: 0,
        Topics: {},
        RpcMethods: {},
      })),
      GetConnectionStats: vi.fn(async () => ({
        CapturedAt: 0,
        RttMs: 12,
        PacketLossPercent: 0,
        JitterMs: 1,
        InboundBitrateKbps: 300,
        OutboundBitrateKbps: 150,
        TotalBitrateKbps: 450,
        AudioCodec: 'opus',
        VideoCodec: 'vp8',
        CodecSummary: 'opus / vp8',
        TransportMode: 'direct' as const,
        ConnectionQuality: 'good' as const,
      })),
      ListDevices: listDevices,
      GetActiveDeviceId: vi.fn(() => null),
      RequestWhiteboardSync: requestWhiteboardSync,
    };
    return { controller, listDevices, requestWhiteboardSync };
  };

  const roomState = (remote: LiveKitParticipantView[], over: Partial<LiveKitRoomState> = {}): LiveKitRoomState => ({
    Status: 'connected',
    RoomName: 'Acme Corp — Q4 Renewal',
    Local: person('Elena Vance', { IsLocal: true }),
    Remote: remote,
    ActiveSpeakerIdentities: [],
    LocalMedia: { MicrophoneEnabled: true, CameraEnabled: false, ScreenShareEnabled: false },
    AudioPlaybackBlocked: false,
    NoiseFilterEnabled: false,
    BackgroundEffect: { Kind: 'none' },
    E2EEEnabled: false,
    ...over,
  });

  const render = (remote: LiveKitParticipantView[], inputs: Record<string, RoomInputValue> = {}, over: Partial<LiveKitRoomState> = {}) => {
    const fake = makeController(roomState(remote, over));
    const f = renderComponentFixture(LiveKitRoomComponent, {
      providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fake.controller }],
      inputs: { AutoConnect: false, Layout: 'grid', ...inputs },
    });
    f.detectChanges();
    return { f, room: f.componentInstance, fake };
  };

  /** Anything `query` accepts: a rendered fixture, of the room or of a test host around it. */
  type AnyFixture = Parameters<typeof query>[0];

  const click = (f: AnyFixture, selector: string) => {
    const el = query(f, selector) as HTMLElement | null;
    expect(el, selector).not.toBeNull();
    el?.click();
    f.detectChanges();
  };

  const escape = (f: ReturnType<typeof render>['f']) => {
    f.componentInstance.OnWindowKeyDown(new KeyboardEvent('keydown', { key: 'Escape' }));
    f.detectChanges();
  };

  /** Records every overlay `*Change` the room emits. */
  const recordChanges = (room: LiveKitRoomComponent) => {
    const drawers: MeetDrawerTab[] = [];
    const popovers: MeetPopover[] = [];
    const modals: MeetModal[] = [];
    const modes: MeetStageMode[] = [];
    room.ActiveDrawerChange.subscribe((v: MeetDrawerTab) => drawers.push(v));
    room.ActivePopoverChange.subscribe((v: MeetPopover) => popovers.push(v));
    room.ActiveModalChange.subscribe((v: MeetModal) => modals.push(v));
    room.StageModeChange.subscribe((v: MeetStageMode) => modes.push(v));
    return { drawers, popovers, modals, modes };
  };

  describe('the single dock', () => {
    it('renders exactly ONE Share button in the whole room', () => {
      const { f } = render([person('Marcus Chen'), agent('Sage')], { ShowWhiteboard: true });
      const shares = queryAll(f, 'button').filter((b) => /^(Share|Share screen)$/.test((b.getAttribute('title') ?? '').trim()));
      expect(shares).toHaveLength(1);
      expect(queryAll(f, 'mj-livekit-control-bar')).toHaveLength(1);
      expect(queryAll(f, '[data-testid="lk-dock"]')).toHaveLength(1);
    });

    it('renders the legacy action strip inside the More popover, not as a second toolbar row', () => {
      @Component({
        standalone: true,
        imports: [LiveKitRoomComponent],
        template: `
          <mj-livekit-room [AutoConnect]="false">
            <div mjLiveKitRoomActionStrip data-testid="host-strip"><button type="button">Host control</button></div>
          </mj-livekit-room>
        `,
      })
      class StripHostComponent {}
      const fake = makeController(roomState([person('Marcus Chen')]));
      const f = renderComponentFixture(StripHostComponent, {
        providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fake.controller }],
      });
      f.detectChanges();
      const strip = query(f, '[data-testid="host-strip"]');
      expect(strip?.closest('[data-testid="lk-more-popover"]')).not.toBeNull();
      expect((query(f, '[data-testid="lk-more-popover"]') as HTMLElement).hidden).toBe(true);

      click(f, '[data-testid="dock-more-btn"]');
      expect((query(f, '[data-testid="lk-more-popover"]') as HTMLElement).hidden).toBe(false);
    });
  });

  describe('the coordinated overlay manager', () => {
    it('opening Devices closes the other popovers and any modal, and loads the device lists', async () => {
      const { f, room, fake } = render([person('Marcus Chen')]);
      click(f, '[data-testid="dock-layout-btn"]');
      expect(room.ActivePopover).toBe('layout');
      expect(query(f, '[data-testid="lk-layout-popover"]')).not.toBeNull();

      room.DispatchOverlay({ Type: 'OpenModal', Modal: 'invite' });
      expect(room.ActivePopover).toBe('none');
      click(f, '[data-testid="dock-devices-btn"]');
      await Promise.resolve();
      f.detectChanges();

      expect(room.OverlayState).toMatchObject({ ActivePopover: 'devices', ActiveModal: 'none' });
      expect(query(f, '[data-testid="lk-layout-popover"]')).toBeNull();
      expect(query(f, '.lk-room__device-popover')).not.toBeNull();
      expect(fake.listDevices).toHaveBeenCalled();
      expect(room.DeviceMenuOpen).toBe(true);
      expect(room.LayoutMenuOpen).toBe(false);
    });

    it('switches the one right drawer between AI Memory, People & AI and Chat, never stacking panels', () => {
      const { f, room } = render([person('Marcus Chen'), agent('Sage')]);
      const changes = recordChanges(room);

      click(f, '[data-testid="dock-memory-btn"]');
      expect(query(f, '[data-testid="lk-drawer"]')?.getAttribute('data-tab')).toBe('memory');
      expect(query(f, '[data-testid="lk-memory-empty"]')).not.toBeNull();

      click(f, '[data-testid="lk-drawer-tab-people"]');
      expect(queryAll(f, '[data-testid="lk-drawer"]')).toHaveLength(1);
      expect(query(f, 'mj-livekit-participants-panel')).not.toBeNull();
      expect(query(f, '[data-testid="roster-group-agents"]')).not.toBeNull();
      expect(room.SidePanel).toBe('participants');

      click(f, 'mj-livekit-control-bar button[title="Chat"]');
      expect(queryAll(f, '[data-testid="lk-drawer"]')).toHaveLength(1);
      expect(query(f, 'mj-livekit-chat-panel')).not.toBeNull();
      expect(query(f, 'mj-livekit-participants-panel')).toBeNull();
      expect(room.SidePanel).toBe('chat');

      click(f, '[data-testid="lk-drawer-close"]');
      expect(query(f, '[data-testid="lk-drawer"]')).toBeNull();
      expect(changes.drawers).toEqual(['memory', 'people', 'chat', 'none']);
    });

    it('keeps ONE active surface: a drawer closes a popover, a popover hides the drawer until it closes (M1)', () => {
      const { f, room } = render([person('Marcus Chen')]);
      click(f, '[data-testid="dock-more-btn"]');
      expect(room.ActivePopover).toBe('more');
      click(f, 'mj-livekit-control-bar button[title="Participants"]');
      expect(room.OverlayState).toMatchObject({ ActiveDrawer: 'people', ActivePopover: 'none' });
      click(f, '[data-testid="dock-layout-btn"]');
      expect(room.OverlayState).toMatchObject({ ActiveDrawer: 'none', ActivePopover: 'layout', ReturnDrawer: 'people' });
      expect(query(f, '[data-testid="lk-drawer"]')).toBeNull();
      room.DispatchOverlay({ Type: 'ClosePopover' });
      f.detectChanges();
      expect(room.OverlayState).toMatchObject({ ActiveDrawer: 'people', ActivePopover: 'none' });
    });

    it('the shortcuts overlay and the Share menu are coordinated surfaces: one at a time (M3-R2)', () => {
      const { f, room } = render([]);
      room.DispatchOverlay({ Type: 'OpenDrawer', Tab: 'people' });
      room.OnToggleShortcutsHelp();
      f.detectChanges();
      expect(room.ShortcutHelpOpen).toBe(true);
      expect(room.ActiveDrawer).toBe('none');
      // Opening a drawer closes the shortcuts overlay.
      room.DispatchOverlay({ Type: 'OpenDrawer', Tab: 'chat' });
      expect(room.ShortcutHelpOpen).toBe(false);
      expect(room.ActiveDrawer).toBe('chat');
      // The Share menu opening is the active popover: the drawer and the shortcuts overlay give way.
      room.OnToggleShortcutsHelp();
      room.OnShareMenuOpened();
      expect(room.ShortcutHelpOpen).toBe(false);
      expect(room.ActivePopover).toBe('share');
      expect(room.ActiveDrawer).toBe('none');
      // Another popover replaces it; the Share menu closing afterwards changes nothing.
      room.DispatchOverlay({ Type: 'OpenPopover', Popover: 'devices' });
      room.OnShareMenuClosed();
      expect(room.ActivePopover).toBe('devices');
    });

    it('Invite opens the invite modal state, closes popovers, and tells the host', () => {
      const { f, room } = render([person('Marcus Chen')], { ShowInvite: true });
      const invites: number[] = [];
      room.InvitePeopleRequested.subscribe(() => invites.push(1));
      const changes = recordChanges(room);
      click(f, '[data-testid="dock-more-btn"]');
      click(f, '[data-testid="lk-invite-pill"]');
      expect(room.OverlayState).toMatchObject({ ActiveModal: 'invite', ActivePopover: 'none' });
      expect(invites).toHaveLength(1);
      expect(changes.modals).toEqual(['invite']);
      expect(changes.popovers).toEqual(['more', 'none']);
    });

    it('Escape closes the top-most layer only: modal, then popover, then drawer', () => {
      const { f, room } = render([person('Marcus Chen')]);
      room.DispatchOverlay({ Type: 'OpenDrawer', Tab: 'chat' });
      room.DispatchOverlay({ Type: 'OpenPopover', Popover: 'more' });
      room.ActiveModal = 'schedule';
      f.detectChanges();
      expect(room.OverlayState).toMatchObject({ ActiveDrawer: 'none', ActivePopover: 'none', ActiveModal: 'schedule', ReturnDrawer: 'chat' });

      room.DispatchOverlay({ Type: 'OpenPopover', Popover: 'layout' });
      expect(room.OverlayState).toMatchObject({ ActivePopover: 'layout', ActiveModal: 'none' });
      room.DispatchOverlay({ Type: 'OpenModal', Modal: 'invite' });

      escape(f);
      expect(room.OverlayState).toMatchObject({ ActiveDrawer: 'chat', ActivePopover: 'none', ActiveModal: 'none' });
      room.DispatchOverlay({ Type: 'OpenPopover', Popover: 'devices' });
      escape(f);
      expect(room.OverlayState).toMatchObject({ ActiveDrawer: 'chat', ActivePopover: 'none' });
      escape(f);
      expect(room.OverlayState.ActiveDrawer).toBe('none');
      expect(query(f, '[data-testid="lk-drawer"]')).toBeNull();
    });

    it('applies host-set overlay inputs without echoing them back (one surface: the popover wins, the drawer returns later)', () => {
      const { f, room } = render([person('Marcus Chen')]);
      const changes = recordChanges(room);
      room.ActiveDrawer = 'memory';
      room.ActivePopover = 'more';
      f.detectChanges();
      expect(room.OverlayState).toMatchObject({ ActiveDrawer: 'none', ActivePopover: 'more', ReturnDrawer: 'memory' });
      expect(changes.drawers).toEqual([]);
      expect(changes.popovers).toEqual([]);
    });

    it('keeps the legacy toggles working as wrappers over the coordinator', () => {
      const { f, room } = render([person('Marcus Chen')]);
      room.OnToggleParticipants();
      expect(room.ActiveDrawer).toBe('people');
      room.OnToggleChat();
      expect(room.ActiveDrawer).toBe('chat');
      room.OnToggleChat();
      expect(room.ActiveDrawer).toBe('none');
      room.SidePanel = 'participants';
      expect(room.ActiveDrawer).toBe('people');
      room.OnToggleLayoutMenu();
      expect(room.LayoutMenuOpen).toBe(true);
      room.OnSelectLayout('spotlight');
      f.detectChanges();
      expect(room.ActivePopover).toBe('none');
    });
  });

  describe('the top bar', () => {
    it('shows the title, an elapsed timer with a rec dot while recording, and the AI presence pill', () => {
      const started = new Date(Date.now() - (18 * 60 + 42) * 1000);
      const { f, room } = render([person('Marcus Chen'), agent('Sage')], {
        CallStartedAt: started,
        IsRecording: true,
        MemoryProposalCount: 2,
        AgentBehaviorModes: { Sage: 'on_cue' },
      });
      // A state change starts the timer, as the real controller's first `stateChanged` does.
      room.Controller.Events.Emit('stateChanged', room.State);
      f.detectChanges();
      expect(text(f, '.lk-room__title')).toContain('Acme Corp');
      expect(text(f, '[data-testid="lk-elapsed-timer"]')).toMatch(/^18:4\d$/);
      expect(query(f, '[data-testid="lk-rec-dot"]')).not.toBeNull();
      expect(text(f, '[data-testid="lk-ai-presence-pill"]')).toBe('Sage · On Cue · 2 proposals');

      click(f, '[data-testid="lk-ai-presence-pill"]');
      expect(room.ActiveDrawer).toBe('memory');
    });

    it('shows ONE AI presence indicator: no agent-state orb beside the pill, which carries the live state dot', () => {
      const { f } = render([person('Marcus Chen'), agent('Betty')], { ShowAgentState: true });
      expect(queryAll(f, '[data-testid="lk-ai-presence-pill"]')).toHaveLength(1);
      expect(query(f, '.lk-room__top-right mj-agent-state')).toBeNull();
      expect(query(f, 'mj-agent-state')).toBeNull();
      const pill = query(f, '[data-testid="lk-ai-presence-pill"]') as HTMLElement;
      expect(pill.getAttribute('data-agent-state')).toBe('idle');
      expect(query(f, '[data-testid="lk-ai-presence-state"]')?.classList.contains('lk-room__pill-state--idle')).toBe(true);
      expect(text(f, '[data-testid="lk-ai-presence-pill"]')).toContain('Betty');
    });

    it('omits the pill state dot without ShowAgentState (still one pill, still no orb)', () => {
      const { f } = render([agent('Betty')], { ShowAgentState: false });
      expect(queryAll(f, '[data-testid="lk-ai-presence-pill"]')).toHaveLength(1);
      expect(query(f, 'mj-agent-state')).toBeNull();
      expect(query(f, '[data-testid="lk-ai-presence-state"]')).toBeNull();
      expect((query(f, '[data-testid="lk-ai-presence-pill"]') as HTMLElement).hasAttribute('data-agent-state')).toBe(false);
    });

    it('puts the dock in its own band below the stage, never inside the stage box', () => {
      const { f } = render([person('Marcus Chen'), agent('Betty')]);
      const dock = query(f, '[data-testid="lk-dock"]') as HTMLElement | null;
      expect(dock).not.toBeNull();
      // The dock is outside the stage (so the inset: 0 media stage and its PiP boxes can never reach it) ...
      expect(dock?.closest('.lk-room__stage')).toBeNull();
      const footer = dock?.closest('.lk-room__footer') as HTMLElement | null;
      const stage = query(f, '.lk-room__stage') as HTMLElement | null;
      // ... and its footer band follows the stage inside the same stage column.
      expect(footer?.parentElement?.classList.contains('lk-room__stage-col')).toBe(true);
      expect(stage?.parentElement).toBe(footer?.parentElement);
      expect(stage!.compareDocumentPosition(footer!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // The picture-in-picture layer stays inside the dock-free stage.
      expect(query(f, 'mj-media-stage.lk-room__pips')?.closest('.lk-room__stage')).toBe(stage);
    });

    it('renders no dock band when the host hides the control bar', () => {
      const { f } = render([person('Marcus Chen')], { ShowControlBar: false });
      expect(query(f, '.lk-room__footer')).toBeNull();
      expect(query(f, '[data-testid="lk-dock"]')).toBeNull();
    });

    it('has no Explorer pill, mode switcher or AI pill unless asked for (and an agent is present)', () => {
      const plain = render([person('Marcus Chen')]);
      expect(query(plain.f, '[data-testid="lk-explorer-back"]')).toBeNull();
      expect(query(plain.f, '[data-testid="lk-stage-mode-switch"]')).toBeNull();
      expect(query(plain.f, '[data-testid="lk-ai-presence-pill"]')).toBeNull();
    });

    it('offers the Explorer back pill when asked, and the Stage | Whiteboard switcher with the whiteboard', () => {
      const { f, room } = render([person('Marcus Chen')], { ShowExplorerBack: true, ShowWhiteboard: true });
      const backs: number[] = [];
      room.ExplorerBackRequested.subscribe(() => backs.push(1));
      click(f, '[data-testid="lk-explorer-back"]');
      expect(backs).toHaveLength(1);
      click(f, '[data-testid="lk-mode-whiteboard"]');
      expect(room.StageMode).toBe('whiteboard');
    });
  });

  describe('small rooms keep the viewport', () => {
    it('hides the permanent gallery toolbar for 4 or fewer people and moves its options into the layout popover', () => {
      const { f, room } = render([person('Marcus Chen'), person('Priya Nair'), agent('Sage')], { EnableGalleryToolbar: true });
      expect(query(f, '[data-testid="lk-gallery-toolbar"]')).toBeNull();
      click(f, '[data-testid="dock-layout-btn"]');
      expect(query(f, '[data-testid="lk-layout-page-size"]')).not.toBeNull();
      click(f, '[data-testid="lk-layout-hide-non-video"]');
      expect(room.HideNonVideo).toBe(true);
    });

    it('keeps the gallery toolbar in a larger room', () => {
      const remote = ['Marcus Chen', 'Priya Nair', 'Ava', 'Ben', 'Cy'].map((name) => person(name));
      const { f } = render(remote, { EnableGalleryToolbar: true });
      expect(query(f, '[data-testid="lk-gallery-toolbar"]')).not.toBeNull();
      expect(query(f, '[data-testid="lk-gallery-pagination"]')).toBeNull();
    });
  });

  describe('the AI presence tile', () => {
    it('renders an agent as an AI tile with an orb, its status, and Pause / Tune quick actions', () => {
      const { f, room } = render([person('Marcus Chen'), agent('Sage')], { AgentBehaviorModes: { Sage: 'silent_scribe' } });
      const tile = query(f, '[data-testid="lk-ai-tile"]');
      expect(tile?.getAttribute('data-identity')).toBe('Sage');
      expect(tile?.querySelector('.lk-ai-tile__orb')).not.toBeNull();
      expect(tile?.querySelector('.tile__name')?.textContent).toContain('Sage');
      expect(text(f, '[data-testid="lk-ai-tile-status"]')).toBe('Scribing');
      expect(queryAll(f, '[data-testid="lk-ai-tile"]')).toHaveLength(1);

      const pauses: Array<{ Identity: string; Paused: boolean }> = [];
      const tunes: Array<{ Identity: string }> = [];
      room.AgentPauseToggled.subscribe((e: { Identity: string; Paused: boolean }) => pauses.push(e));
      room.AgentTuneRequested.subscribe((e: { Identity: string }) => tunes.push(e));
      click(f, '[data-testid="lk-ai-pause-btn"]');
      click(f, '[data-testid="lk-ai-tune-btn"]');
      expect(pauses).toEqual([{ Identity: 'Sage', Paused: true }]);
      expect(tunes).toEqual([{ Identity: 'Sage' }]);
      expect(room.ActiveDrawer).toBe('people');
    });

    it('shows Voice muted and offers Unmute voice for an agent the user muted (an honest LOCAL mute)', () => {
      const { f, room } = render([agent('Sage')], { PausedAgentIdentities: ['Sage'] });
      expect(text(f, '[data-testid="lk-ai-tile-status"]')).toBe('Voice muted');
      expect(text(f, '[data-testid="lk-ai-pause-btn"]')).toBe('Unmute voice');
      const pauses: Array<{ Identity: string; Paused: boolean }> = [];
      room.AgentPauseToggled.subscribe((e: { Identity: string; Paused: boolean }) => pauses.push(e));
      click(f, '[data-testid="lk-ai-pause-btn"]');
      expect(pauses).toEqual([{ Identity: 'Sage', Paused: false }]);
    });
  });

  describe('Studio whiteboard mode', () => {
    const surfaceOf = (f: ReturnType<typeof render>['f']) =>
      f.debugElement.query(By.directive(LiveKitWhiteboardSurfaceComponent))?.componentInstance as LiveKitWhiteboardSurfaceComponent | undefined;

    it('renders a compact filmstrip above the board, with AgentActive on while an agent is in the room', () => {
      const { f, room, fake } = render([person('Marcus Chen'), agent('Sage')], { ShowWhiteboard: true });
      room.DispatchOverlay({ Type: 'SetStageMode', Mode: 'whiteboard' });
      f.detectChanges();
      expect(query(f, '[data-testid="lk-studio"]')).not.toBeNull();
      expect(queryAll(f, '[data-testid="lk-studio-strip-tile"]')).toHaveLength(3);
      expect(query(f, '.lk-room__grid')).toBeNull();
      expect(surfaceOf(f)?.AgentActive).toBe(true);
      expect(fake.requestWhiteboardSync).toHaveBeenCalledTimes(1);
      // No duplicate whiteboard headers: one Studio header, one Save, an auto-save badge.
      expect(queryAll(f, '[data-testid="save-whiteboard-artifact-btn"]')).toHaveLength(1);
      expect(queryAll(f, '[data-testid="whiteboard-studio-header"]')).toHaveLength(1);
      expect(text(f, '[data-testid="whiteboard-autosave-badge"]')).toContain('Auto-saved to Meeting Memory');
    });

    it('binds AgentActive off when no agent is in the room', () => {
      const { f, room } = render([person('Marcus Chen')], { ShowWhiteboard: true });
      room.WhiteboardActive = true;
      f.detectChanges();
      expect(surfaceOf(f)?.AgentActive).toBe(false);
    });

    it('keeps the drawing when switching Stage -> Whiteboard -> Stage -> Whiteboard (H6: the room owns the board)', () => {
      const { f, room } = render([person('Marcus Chen')], { ShowWhiteboard: true });
      room.WhiteboardActive = true;
      f.detectChanges();
      const first = surfaceOf(f);
      expect(first?.State).toBe(room.WhiteboardState);
      first?.State.AddItem({ Kind: 'sticky', X: 0, Y: 0, Text: 'Ship SSO in Q4' }, 'user');
      room.WhiteboardActive = false;
      f.detectChanges();
      expect(surfaceOf(f)).toBeUndefined();
      room.WhiteboardActive = true;
      f.detectChanges();
      const second = surfaceOf(f);
      expect(second).not.toBe(first);
      expect(second?.State).toBe(room.WhiteboardState);
      expect(second?.State.AllItems.some((i) => 'Text' in i && i.Text === 'Ship SSO in Q4')).toBe(true);
    });
  });

  describe('agent voice muting and the single People & AI roster (H4, M3)', () => {
    it('mutes a Silent Scribe agent and a user-muted agent locally, never a person', () => {
      const { f } = render([person('Marcus Chen'), agent('Sage'), agent('Scribe')], {
        AgentBehaviorModes: { Scribe: 'silent_scribe', Sage: 'co_host' },
        PausedAgentIdentities: [],
      });
      const audios = queryAll(f, 'mj-livekit-participant-audio audio') as HTMLAudioElement[];
      expect(audios).toHaveLength(3);
      expect(audios.map((a) => a.muted)).toEqual([false, false, true]);
      f.componentRef.setInput('PausedAgentIdentities', ['Sage']);
      f.detectChanges();
      expect((queryAll(f, 'mj-livekit-participant-audio audio') as HTMLAudioElement[]).map((a) => a.muted)).toEqual([false, true, true]);
    });

    it('labels the quick action honestly: Mute voice, not Pause', () => {
      const { f } = render([agent('Sage')]);
      expect(text(f, '[data-testid="lk-ai-pause-btn"]')).toBe('Mute voice');
    });

    it('lists each AI participant once: agents the host roster projects are left out of the built-in panel', () => {
      const { f, room } = render([person('Marcus Chen'), agent('Sage'), agent('Scribe')], { ProjectedAgentKeys: ['sage'] });
      room.DispatchOverlay({ Type: 'OpenDrawer', Tab: 'people' });
      f.detectChanges();
      expect(text(f, '[data-testid="roster-group-agents"]')).toContain('(1)');
      expect(text(f, 'mj-livekit-participants-panel')).not.toContain('Sage');
      expect(text(f, 'mj-livekit-participants-panel')).toContain('Scribe');
    });
  });

  describe('Leave saves the board before the call is torn down (H6-R2)', () => {
    it('flushes the board sync, awaits BeforeLeave, and only then disconnects', async () => {
      const order: string[] = [];
      let release: () => void = () => undefined;
      const beforeLeave = vi.fn(() => new Promise<void>((res) => {
        order.push('before-leave');
        release = res;
      }));
      const { room, fake } = render([], { BeforeLeave: beforeLeave });
      vi.mocked(fake.controller.Disconnect).mockImplementation(async () => {
        order.push('disconnect');
        return true;
      });
      const flush = vi.spyOn(room, 'FlushWhiteboardSync').mockImplementation(() => {
        order.push('flush');
        return null;
      });
      const leaving = room.Leave();
      await Promise.resolve();
      expect(order).toEqual(['flush', 'before-leave']); // still saving: not disconnected yet
      release();
      await leaving;
      expect(order).toEqual(['flush', 'before-leave', 'disconnect']);
      expect(flush).toHaveBeenCalledOnce();
    });

    it('a failing BeforeLeave never blocks leaving', async () => {
      const { room, fake } = render([], { BeforeLeave: () => Promise.reject(new Error('save failed')) });
      const errors: string[] = [];
      room.ErrorOccurred.subscribe((e) => errors.push(e.Message));
      await room.Leave();
      expect(fake.controller.Disconnect).toHaveBeenCalled();
      expect(errors.join(' ')).toContain('save failed');
    });
  });

  describe('background privacy: shortcuts only act on the foreground room (C2)', () => {
    const muted = { LocalMedia: { MicrophoneEnabled: false, CameraEnabled: false, ScreenShareEnabled: false } };
    const press = (type: 'keydown' | 'keyup', key: string, code: string) =>
      document.body.dispatchEvent(new KeyboardEvent(type, { key, code, bubbles: true }));

    it('ignores Space while the room is minimized', () => {
      const { f, fake } = render([], {}, muted);
      (f.nativeElement as HTMLElement).style.display = 'none';
      press('keydown', ' ', 'Space');
      expect(fake.controller.SetMicrophoneEnabled).not.toHaveBeenCalledWith(true);
    });

    it('ignores Space, M and V when the host marks the room inactive (ShortcutsActive=false)', () => {
      const { fake } = render([], { ShortcutsActive: false }, muted);
      press('keydown', ' ', 'Space');
      press('keydown', 'm', 'KeyM');
      press('keydown', 'v', 'KeyV');
      expect(fake.controller.SetMicrophoneEnabled).not.toHaveBeenCalled();
      expect(fake.controller.ToggleMicrophone).not.toHaveBeenCalled();
      expect(fake.controller.ToggleCamera).not.toHaveBeenCalled();
    });

    it('does not transmit when Space activates a button', () => {
      const { f, fake } = render([], {}, muted);
      const button = f.nativeElement.querySelector('button') as HTMLButtonElement;
      button.focus();
      button.dispatchEvent(new KeyboardEvent('keydown', {
        key: ' ', code: 'Space', bubbles: true, cancelable: true,
      }));
      expect(fake.controller.SetMicrophoneEnabled)
        .not.toHaveBeenCalledWith(true);
    });

    it('ignores Space on ARIA widgets, links and focusable controls inside the room (C2-R2)', () => {
      const { f, fake } = render([], {}, muted);
      const host = f.nativeElement as HTMLElement;
      const stage = host.querySelector('.lk-room') as HTMLElement;
      for (const markup of ['<div role="menuitem" tabindex="0">Item</div>', '<a href="#x">Link</a>', '<div tabindex="0">Card</div>', '<span role="switch">On</span>']) {
        const holder = document.createElement('div');
        holder.innerHTML = markup;
        stage.appendChild(holder);
        const control = holder.firstElementChild as HTMLElement;
        control.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
        holder.remove();
      }
      expect(fake.controller.SetMicrophoneEnabled).not.toHaveBeenCalledWith(true);
    });

    it('ignores Space already handled (defaultPrevented) and Space typed outside the room surface (C2-R2)', () => {
      const { fake } = render([], {}, muted);
      const handled = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
      handled.preventDefault();
      document.body.dispatchEvent(handled);
      const elsewhere = document.createElement('div');
      document.body.appendChild(elsewhere);
      elsewhere.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
      elsewhere.remove();
      expect(fake.controller.SetMicrophoneEnabled).not.toHaveBeenCalledWith(true);
    });

    it('honors push-to-talk on the room surface itself (non-interactive stage content)', () => {
      const { f, room, fake } = render([], {}, muted);
      const stage = (f.nativeElement as HTMLElement).querySelector('.lk-room') as HTMLElement;
      stage.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
      expect(fake.controller.SetMicrophoneEnabled).toHaveBeenCalledWith(true);
      expect(room.PushToTalkActive).toBe(true);
    });

    it('still honors push-to-talk in the foreground', () => {
      const { room, fake } = render([], {}, muted);
      press('keydown', ' ', 'Space');
      expect(fake.controller.SetMicrophoneEnabled).toHaveBeenCalledWith(true);
      expect(room.PushToTalkActive).toBe(true);
    });

    it('releases an in-flight push-to-talk the moment the room goes inactive', () => {
      const { f, room, fake } = render([], {}, muted);
      press('keydown', ' ', 'Space');
      expect(room.PushToTalkActive).toBe(true);
      f.componentRef.setInput('ShortcutsActive', false);
      f.detectChanges();
      expect(room.PushToTalkActive).toBe(false);
      expect(fake.controller.SetMicrophoneEnabled).toHaveBeenLastCalledWith(false);
    });

    it('releases push-to-talk on window blur', () => {
      const { room, fake } = render([], {}, muted);
      press('keydown', ' ', 'Space');
      window.dispatchEvent(new Event('blur'));
      expect(room.PushToTalkActive).toBe(false);
      expect(fake.controller.SetMicrophoneEnabled).toHaveBeenLastCalledWith(false);
    });

    it('releases push-to-talk when the room is destroyed', () => {
      const { f, room, fake } = render([], {}, muted);
      press('keydown', ' ', 'Space');
      expect(room.PushToTalkActive).toBe(true);
      f.destroy();
      expect(fake.controller.SetMicrophoneEnabled).toHaveBeenLastCalledWith(false);
    });
  });

  describe('AI Memory content slot', () => {
    it('renders projected memory content in the AI Memory tab instead of the empty state', () => {
      @Component({
        standalone: true,
        imports: [LiveKitRoomComponent, LiveKitDrawerMemoryDirective],
        template: `
          <mj-livekit-room [AutoConnect]="false" ActiveDrawer="memory">
            <section lkDrawerMemory data-testid="host-memory">Decision: include SSO in the annual tier.</section>
          </mj-livekit-room>
        `,
      })
      class MemoryHostComponent {}
      const fake = makeController(roomState([person('Marcus Chen'), agent('Sage')]));
      const f = renderComponentFixture(MemoryHostComponent, {
        providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fake.controller }],
      });
      f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
      f.detectChanges();
      expect(query(f, '[data-testid="lk-drawer-memory"] [data-testid="host-memory"]')).not.toBeNull();
      expect(query(f, '[data-testid="lk-memory-empty"]')).toBeNull();
    });
  });
});
