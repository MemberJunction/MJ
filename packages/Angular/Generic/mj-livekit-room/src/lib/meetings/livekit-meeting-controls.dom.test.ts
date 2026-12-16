import { BehaviorSubject, EMPTY } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import type { Participant } from 'livekit-client';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import {
  LIVEKIT_CANONICAL_TOPICS,
  LiveKitRoomEventBus,
  type ILiveKitRoomController,
  type LiveKitParticipantView,
  type LiveKitRoomState,
} from '@memberjunction/livekit-room-core';
import { LiveKitMeetingControlsComponent } from './livekit-meeting-controls';

function makeParticipant(identity: string, hasAudio = true): LiveKitParticipantView {
  return {
    Identity: identity,
    DisplayName: identity,
    IsLocal: identity === 'local-user',
    Role: 'participant',
    IsSpeaking: false,
    AudioLevel: 0,
    HasAudio: hasAudio,
    HasVideo: false,
    IsScreenSharing: false,
    ConnectionQuality: 'good',
    Raw: {} as Participant,
  };
}

function makeFakeController(remote: LiveKitParticipantView[] = [makeParticipant('alice', true)]): {
  controller: ILiveKitRoomController;
  events: LiveKitRoomEventBus;
  sendData: ReturnType<typeof vi.fn>;
} {
  const events = new LiveKitRoomEventBus();
  const stateSubject = new BehaviorSubject<LiveKitRoomState>({
    Status: 'connected',
    RoomName: 'team-standup',
    Local: makeParticipant('local-user', true),
    Remote: remote,
    ActiveSpeakerIdentities: [],
    LocalMedia: { MicrophoneEnabled: true, CameraEnabled: false, ScreenShareEnabled: false },
    AudioPlaybackBlocked: false,
    NoiseFilterEnabled: false,
    BackgroundEffect: { Kind: 'none' },
    E2EEEnabled: false,
  });
  const sendData = vi.fn(async () => true);

  const controller: ILiveKitRoomController = {
    Events: events,
    State$: stateSubject.asObservable(),
    TextStreams$: EMPTY,
    ByteStreams$: EMPTY,
    get State() {
      return stateSubject.value;
    },
    get Status() {
      return stateSubject.value.Status;
    },
    Connect: vi.fn(async () => undefined),
    Disconnect: vi.fn(async () => true),
    Dispose: vi.fn(),
    SetMicrophoneEnabled: vi.fn(async () => undefined),
    SetCameraEnabled: vi.fn(async () => undefined),
    SetScreenShareEnabled: vi.fn(async () => undefined),
    ToggleMicrophone: vi.fn(async () => true),
    ToggleCamera: vi.fn(async () => true),
    ToggleScreenShare: vi.fn(async () => true),
    ChangeScreenShare: vi.fn(async () => undefined),
    SendData: sendData,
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
    StartAudio: vi.fn(async () => undefined),
    SetNoiseFilterEnabled: vi.fn(async () => false),
    SetBackgroundEffect: vi.fn(async () => false),
    ListDevices: vi.fn(async () => []),
    GetActiveDeviceId: vi.fn(() => null),
    SwitchDevice: vi.fn(async () => undefined),
  };

  return { controller, events, sendData };
}

describe('LiveKitMeetingControlsComponent (DOM)', () => {
  it('publishes canonical mj.handRaised packet when toggling raise hand and updates raised state from inbound packets', async () => {
    const { controller, events, sendData } = makeFakeController();
    const f = renderComponentFixture(LiveKitMeetingControlsComponent, {
      inputs: { Controller: controller, IsHost: true },
    });

    const toggleBtn = f.nativeElement.querySelector('[data-testid="toggle-hand-raise"]') as HTMLButtonElement;
    expect(toggleBtn.textContent).toContain('Raise hand');
    toggleBtn.click();
    await f.whenStable();
    f.detectChanges();

    expect(sendData).toHaveBeenCalledTimes(1);
    const [payload, topic] = sendData.mock.calls[0];
    expect(topic).toBe(LIVEKIT_CANONICAL_TOPICS.HandRaised);
    expect(topic).toBe('mj.handRaised');
    expect(JSON.parse(payload as string)).toEqual({
      participantId: 'local-user',
      displayName: 'local-user',
      raised: true,
    });
    expect(toggleBtn.textContent).toContain('Lower hand');

    // Inbound remote hand-raise renders badge on Alice
    events.Emit('dataReceived', {
      Text: JSON.stringify({ participantId: 'alice', raised: true }),
      Bytes: new Uint8Array(),
      Topic: 'mj.handRaised',
      FromIdentity: 'alice',
      ReceivedAt: Date.now(),
    });
    f.detectChanges();

    const aliceRow = f.nativeElement.querySelector('[data-participant="alice"]') as HTMLElement;
    expect(aliceRow.querySelector('.mj-lk-controls__hand-badge')?.textContent).toContain('Raised');
  });

  it('actuates host mute via server MuteParticipantHandler and never sends __mj_mute data messages', async () => {
    const { controller, sendData } = makeFakeController();
    const muteHandler = vi.fn(async () => undefined);
    const f = renderComponentFixture(LiveKitMeetingControlsComponent, {
      inputs: {
        Controller: controller,
        IsHost: true,
        MuteParticipantHandler: muteHandler,
      },
    });

    const muteBtn = f.nativeElement.querySelector('[data-testid="mute-participant-alice"]') as HTMLButtonElement;
    expect(muteBtn).not.toBeNull();
    muteBtn.click();
    await f.whenStable();
    f.detectChanges();

    expect(muteHandler).toHaveBeenCalledExactlyOnceWith('alice');
    expect(sendData).not.toHaveBeenCalled();

    // Missing server mute handler surfaces an explicit error instead of falling back to __mj_mute
    const noHandlerFixture = renderComponentFixture(LiveKitMeetingControlsComponent, {
      inputs: { Controller: controller, IsHost: true },
    });
    const muteBtnNoHandler = noHandlerFixture.nativeElement.querySelector('[data-testid="mute-participant-alice"]') as HTMLButtonElement;
    muteBtnNoHandler.click();
    await noHandlerFixture.whenStable();
    noHandlerFixture.detectChanges();

    expect(noHandlerFixture.nativeElement.querySelector('[data-testid="controls-error"]')?.textContent).toContain('Server mute handler');
    expect(sendData).not.toHaveBeenCalled();
  });

  it('rebinds subscriptions cleanly when Controller input changes and tears down on clear', async () => {
    const first = makeFakeController([makeParticipant('alice', true)]);
    const second = makeFakeController([makeParticipant('bob', true)]);
    const f = renderComponentFixture(LiveKitMeetingControlsComponent, {
      inputs: { Controller: first.controller, IsHost: true },
    });

    expect(f.nativeElement.querySelector('[data-participant="alice"]')).not.toBeNull();

    f.componentInstance.Controller = second.controller;
    f.detectChanges();
    expect(f.nativeElement.querySelector('[data-participant="alice"]')).toBeNull();
    expect(f.nativeElement.querySelector('[data-participant="bob"]')).not.toBeNull();

    // Events emitted on the detached controller must no longer mutate the view
    first.events.Emit('dataReceived', {
      Text: JSON.stringify({ participantId: 'bob', raised: true }),
      Bytes: new Uint8Array(),
      Topic: 'mj.handRaised',
      FromIdentity: 'bob',
      ReceivedAt: Date.now(),
    });
    f.detectChanges();
    const bobRow = f.nativeElement.querySelector('[data-participant="bob"]') as HTMLElement;
    expect(bobRow.querySelector('.mj-lk-controls__hand-badge')).toBeNull();

    f.componentInstance.Controller = null;
    f.detectChanges();
    const toggleBtn = f.nativeElement.querySelector('[data-testid="toggle-hand-raise"]') as HTMLButtonElement;
    expect(toggleBtn.disabled).toBe(true);
  });

  it('IngestHandRaise updates participant and local raised-hand state directly and emits HandRaiseChanged', () => {
    const { controller } = makeFakeController([makeParticipant('alice', true)]);
    const f = renderComponentFixture(LiveKitMeetingControlsComponent, {
      inputs: { Controller: controller, IsHost: false },
    });
    const events: Array<{ ParticipantId: string; Raised: boolean }> = [];
    f.componentInstance.HandRaiseChanged.subscribe((e) => events.push(e));

    f.componentInstance.IngestHandRaise('alice', true);
    f.detectChanges();
    expect(f.componentInstance.IsParticipantHandRaised('alice')).toBe(true);
    expect(f.nativeElement.querySelector('[data-participant="alice"] .mj-lk-controls__hand-badge')).not.toBeNull();

    f.componentInstance.IngestHandRaise('local-user', true);
    f.detectChanges();
    expect(f.componentInstance.LocalHandRaised).toBe(true);

    f.componentInstance.IngestHandRaise('alice', false);
    f.detectChanges();
    expect(f.componentInstance.IsParticipantHandRaised('alice')).toBe(false);
    expect(events).toEqual([
      { ParticipantId: 'alice', Raised: true },
      { ParticipantId: 'local-user', Raised: true },
      { ParticipantId: 'alice', Raised: false },
    ]);
  });

  it('B-P1-4: hides Co-Host for guest-* identities, hides Remove & Ban for host and fellow Co-Hosts, wires Reclaim Host & per-participant share toggle', async () => {
    const hostP = { ...makeParticipant('user-host', true), Role: 'host' as const };
    const coHostP = makeParticipant('user-cohost-2', true);
    const guestP = makeParticipant('guest-wr-99', true);
    const { controller } = makeFakeController([hostP, coHostP, guestP]);
    const shareSpy = vi.fn(async () => undefined);
    const reclaimSpy = vi.fn(async () => undefined);

    // As Host: Co-Host button is hidden for guest-*, shown for user-cohost-2; per-participant share toggle works
    const hostFixture = renderComponentFixture(LiveKitMeetingControlsComponent, {
      inputs: {
        Controller: controller,
        IsHost: true,
        CoHostIdentities: ['user-cohost-2'],
        PromoteCoHostHandler: vi.fn(async () => undefined),
        RemoveAndBanHandler: vi.fn(async () => undefined),
        ParticipantSharePermissionHandler: shareSpy,
        ParticipantCanShareMap: { 'guest-wr-99': true },
      },
    });
    expect(hostFixture.nativeElement.querySelector('[data-testid="promote-cohost-guest-wr-99"]')).toBeNull();
    expect(hostFixture.nativeElement.querySelector('[data-testid="promote-cohost-user-cohost-2"]')).not.toBeNull();
    expect(hostFixture.nativeElement.querySelector('[data-testid="ban-participant-user-host"]')).toBeNull();
    const shareBtn = hostFixture.nativeElement.querySelector('[data-testid="toggle-share-guest-wr-99"]') as HTMLButtonElement;
    expect(shareBtn).not.toBeNull();
    shareBtn.click();
    await Promise.resolve();
    expect(shareSpy).toHaveBeenCalledWith('guest-wr-99', false);

    // As Co-Host with CanReclaimHost: cannot Remove & Ban Host OR fellow Co-Host; Reclaim Host button fires handler
    const coHostFixture = renderComponentFixture(LiveKitMeetingControlsComponent, {
      inputs: {
        Controller: controller,
        IsHost: false,
        IsCoHost: true,
        CanReclaimHost: true,
        CoHostIdentities: ['user-cohost-2'],
        RemoveAndBanHandler: vi.fn(async () => undefined),
        ReclaimHostHandler: reclaimSpy,
      },
    });
    expect(coHostFixture.nativeElement.querySelector('[data-testid="ban-participant-user-host"]')).toBeNull();
    expect(coHostFixture.nativeElement.querySelector('[data-testid="ban-participant-user-cohost-2"]')).toBeNull();
    expect(coHostFixture.nativeElement.querySelector('[data-testid="ban-participant-guest-wr-99"]')).not.toBeNull();
    const reclaimBtn = coHostFixture.nativeElement.querySelector('[data-testid="reclaim-host-btn"]') as HTMLButtonElement;
    expect(reclaimBtn).not.toBeNull();
    reclaimBtn.click();
    await Promise.resolve();
    expect(reclaimSpy).toHaveBeenCalledTimes(1);
  });
  it('shows only "Remove Agent" on AI agent rows (no Allow Share / Co-Host / Remove & Ban) and calls RemoveAgentHandler', async () => {
    const agentByRole: LiveKitParticipantView = { ...makeParticipant('bot-sage', true), DisplayName: 'Sage', Role: 'agent' };
    const agentByPrefix: LiveKitParticipantView = { ...makeParticipant('agent-coach', true), DisplayName: 'Coach' };
    const human = makeParticipant('user-ada', true);
    const { controller } = makeFakeController([agentByRole, agentByPrefix, human]);
    let release: () => void = () => undefined;
    const removeAgent = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
    const f = renderComponentFixture(LiveKitMeetingControlsComponent, {
      inputs: {
        Controller: controller,
        IsHost: true,
        PromoteCoHostHandler: vi.fn(async () => undefined),
        RemoveAndBanHandler: vi.fn(async () => undefined),
        ParticipantSharePermissionHandler: vi.fn(async () => undefined),
        RemoveAgentHandler: removeAgent,
      },
    });
    const q = (sel: string) => f.nativeElement.querySelector(sel) as HTMLButtonElement | null;
    for (const id of ['bot-sage', 'agent-coach']) {
      expect(q(`[data-testid="toggle-share-${id}"]`)).toBeNull();
      expect(q(`[data-testid="promote-cohost-${id}"]`)).toBeNull();
      expect(q(`[data-testid="ban-participant-${id}"]`)).toBeNull();
      expect(q(`[data-testid="remove-agent-${id}"]`)).not.toBeNull();
    }
    expect(q('[data-testid="remove-agent-user-ada"]')).toBeNull();
    expect(q('[data-testid="ban-participant-user-ada"]')).not.toBeNull();

    const btn = q('[data-testid="remove-agent-bot-sage"]')!;
    expect(btn.textContent).toContain('Remove Agent');
    btn.click();
    f.detectChanges();
    expect(removeAgent).toHaveBeenCalledExactlyOnceWith('bot-sage');
    expect(f.componentInstance.RemovingAgentIdentity).toBe('bot-sage');
    expect(q('[data-testid="remove-agent-bot-sage"]')!.disabled).toBe(true);
    release();
    await f.whenStable();
    f.detectChanges();
    expect(f.componentInstance.RemovingAgentIdentity).toBeNull();
    expect(f.componentInstance.ErrorMessage).toBeNull();
  });

  it('surfaces a failed agent removal through ErrorMessage / ErrorOccurred', async () => {
    const agent: LiveKitParticipantView = { ...makeParticipant('agent-sage', true), Role: 'agent' };
    const { controller } = makeFakeController([agent]);
    const f = renderComponentFixture(LiveKitMeetingControlsComponent, {
      inputs: { Controller: controller, IsHost: true, RemoveAgentHandler: vi.fn(async () => Promise.reject(new Error('Could not remove Sage from the meeting.'))) },
    });
    const errors: string[] = [];
    f.componentInstance.ErrorOccurred.subscribe((m: string) => errors.push(m));
    await f.componentInstance.RemoveAgentParticipant('agent-sage');
    expect(errors).toEqual(['Could not remove Sage from the meeting.']);
    expect(f.componentInstance.ErrorMessage).toBe('Could not remove Sage from the meeting.');
    expect(f.componentInstance.RemovingAgentIdentity).toBeNull();
  });

  it('hides "Remove Agent" when no RemoveAgentHandler is wired', () => {
    const agent: LiveKitParticipantView = { ...makeParticipant('agent-sage', true), Role: 'agent' };
    const { controller } = makeFakeController([agent]);
    const f = renderComponentFixture(LiveKitMeetingControlsComponent, { inputs: { Controller: controller, IsHost: true } });
    expect(f.nativeElement.querySelector('[data-testid="remove-agent-agent-sage"]')).toBeNull();
  });
});
