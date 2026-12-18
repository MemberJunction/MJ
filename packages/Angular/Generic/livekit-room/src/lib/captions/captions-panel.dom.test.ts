import { describe, it, expect, vi } from 'vitest';
import { Subject } from 'rxjs';
import { Participant } from 'livekit-client';
import {
  renderComponentFixture,
  query,
  text,
} from '@memberjunction/ng-test-utils';
import {
  LIVEKIT_WHITEBOARD_SYNC_REQ_TOPIC,
  LiveKitRoomEventBus,
  type ILiveKitRoomController,
  type LiveKitCaptionSegment,
  type LiveKitReactionMessage,
  type LiveKitRoomState,
  type LiveKitTextStreamEvent,
} from '@memberjunction/livekit-room-core';
import { LiveKitCaptionsPanelComponent } from '../components/livekit-captions-panel.component';
import { LiveKitRoomComponent, LIVEKIT_ROOM_CONTROLLER_FACTORY } from '../livekit-room.component';

function createCaptionsAndWhiteboardController(): {
  controller: ILiveKitRoomController;
  textStreams$: Subject<LiveKitTextStreamEvent>;
  captions$: Subject<LiveKitCaptionSegment>;
} {
  const events = new LiveKitRoomEventBus();
  const textStreams$ = new Subject<LiveKitTextStreamEvent>();
  const captions$ = new Subject<LiveKitCaptionSegment>();
  const reactions$ = new Subject<LiveKitReactionMessage>();
  const rawLocal = new Participant('user-alice', 'user-alice', 'Alice');

  const state: LiveKitRoomState = {
    Status: 'connected',
    RoomName: 'mj-captions-wb-room',
    Local: {
      Identity: 'user-alice',
      DisplayName: 'Alice',
      IsLocal: true,
      Role: 'host',
      IsSpeaking: false,
      AudioLevel: 0,
      HasAudio: true,
      HasVideo: false,
      IsScreenSharing: false,
      ConnectionQuality: 'good',
      Raw: rawLocal,
    },
    Remote: [],
    LocalMedia: { MicrophoneEnabled: true, CameraEnabled: false, ScreenShareEnabled: false },
    ActiveSpeakerIdentities: [],
    LastSpokeAtByIdentity: {},
    RaisedHands: [],
  };

  const controller: ILiveKitRoomController = {
    State: state,
    Events: events,
    State$: new Subject<LiveKitRoomState>().asObservable(),
    TextStreams$: textStreams$.asObservable(),
    Captions$: captions$.asObservable(),
    Reactions$: reactions$.asObservable(),
    Connect: vi.fn(async () => true),
    Disconnect: vi.fn(async () => undefined),
    SetMicrophoneEnabled: vi.fn(async () => true),
    SetCameraEnabled: vi.fn(async () => true),
    SetScreenShareEnabled: vi.fn(async () => true),
    SwitchDevice: vi.fn(async () => undefined),
    ListDevices: vi.fn(async () => []),
    GetActiveDeviceId: vi.fn(() => null),
    SendData: vi.fn(async () => true),
    SendText: vi.fn(async () => true),
    SendFile: vi.fn(async () => true),
    RaiseHand: vi.fn(async () => true),
    LowerHand: vi.fn(async () => true),
    LowerAllHands: vi.fn(async () => true),
    SendReaction: vi.fn(async () => true),
    SendWhiteboardSnapshot: vi.fn(async () => true),
    RequestWhiteboardSync: vi.fn(async () => true),
    SendVisionAttachment: vi.fn(async () => true),
    RegisterRpcMethod: vi.fn(() => () => undefined),
    UnregisterRpcMethod: vi.fn(),
    PerformRpc: vi.fn(async () => ''),
    StartAudio: vi.fn(async () => undefined),
    SetNoiseFilterEnabled: vi.fn(async () => true),
    SetBackgroundEffect: vi.fn(async () => true),
    Dispose: vi.fn(),
  };

  return { controller, textStreams$, captions$ };
}

describe('Live Captions Panel & Chunk-Free Whiteboard Streams (DOM)', () => {
  it('renders standalone <mj-livekit-captions-panel>, toggles scribe, and surfaces WebVTT sidecar badge', () => {
    const f = renderComponentFixture(LiveKitCaptionsPanelComponent, {
      inputs: {
        Enabled: true,
        Captions: [
          {
            SegmentId: 'seg-1',
            SpeakerName: 'Alice',
            Text: 'Let us review the milestone plan.',
            Language: 'en-US',
            StartTimeMs: 1000,
            EndTimeMs: 3200,
            IsFinal: true,
            ReceivedAt: 1_700_000_000_000,
          },
        ],
        TranscriptID: 'tr-123',
        CaptionsFileID: 'file-vtt-456',
      },
    });

    expect(text(f, '[data-testid="captions-panel"]')).toContain('Alice');
    expect(text(f, '[data-testid="captions-panel"]')).toContain('Let us review the milestone plan.');
    expect(text(f, '[data-testid="captions-persistence-meta"]')).toContain('Transcript linked');
    expect(text(f, '[data-testid="captions-webvtt-badge"]')).toContain('WebVTT saved');

    const toggleSpy = vi.fn();
    f.componentInstance.ToggleCaptions.subscribe(toggleSpy);
    (query(f, '[data-testid="toggle-captions-scribe"]') as HTMLButtonElement).click();
    expect(toggleSpy).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('feeds Captions$ into <mj-livekit-captions-panel> inside LiveKitRoomComponent', () => {
    const { controller, captions$ } = createCaptionsAndWhiteboardController();
    const f = renderComponentFixture(LiveKitRoomComponent, {
      providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => controller }],
      inputs: {
        AutoConnect: false,
        ShowPreJoin: false,
        ShowCaptions: true,
      },
    });
    f.detectChanges();

    captions$.next({
      SegmentId: 'seg-live-1',
      SpeakerName: 'Host Alice',
      Text: 'Captions arrive over lk.transcription',
      Language: 'en-US',
      StartTimeMs: 500,
      EndTimeMs: 2500,
      IsFinal: false,
      ReceivedAt: 1_700_000_000_500,
    });
    f.detectChanges();

    expect(f.componentInstance.CaptionsOpen).toBe(true);
    expect(text(f, '[data-testid="captions-panel"]')).toContain('Captions arrive over lk.transcription');
  });

  it('transfers chunk-free mj.whiteboard text-stream, serves syncReq late joiners, and emits Save to MJ Artifact', () => {
    const { controller, textStreams$ } = createCaptionsAndWhiteboardController();
    const f = renderComponentFixture(LiveKitRoomComponent, {
      providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => controller }],
      inputs: {
        AutoConnect: false,
        ShowPreJoin: false,
        ShowWhiteboard: true,
      },
    });
    f.detectChanges();

    // Opening whiteboard issues mj.whiteboard.syncReq
    f.componentInstance.OnToggleWhiteboard();
    f.detectChanges();
    expect(controller.RequestWhiteboardSync).toHaveBeenCalledTimes(1);

    // Local whiteboard snapshot goes over chunk-free SendWhiteboardSnapshot (mj.whiteboard Text Stream)
    const snapshot = JSON.stringify({ elements: [{ id: 'rect-1', type: 'rect', x: 10, y: 20 }] });
    f.componentInstance.OnWhiteboardChanged(snapshot);
    expect(controller.SendWhiteboardSnapshot).toHaveBeenCalledExactlyOnceWith(snapshot);

    // Late joiner syncReq triggers immediate snapshot re-send
    textStreams$.next({
      Topic: LIVEKIT_WHITEBOARD_SYNC_REQ_TOPIC,
      FromIdentity: 'user-late-joiner',
      StreamId: 'sync-1',
      Text: JSON.stringify({ requesterIdentity: 'user-late-joiner' }),
      ReceivedAt: Date.now(),
    });
    expect(controller.SendWhiteboardSnapshot).toHaveBeenCalledTimes(2);

    // Legacy 1-release lk-whiteboard fallback activates whiteboard surface cleanly
    textStreams$.next({
      Topic: 'lk-whiteboard',
      FromIdentity: 'user-legacy',
      StreamId: 'wb-legacy-1',
      Text: JSON.stringify({ elements: [{ id: 'line-1' }] }),
      ReceivedAt: Date.now(),
    });
    f.detectChanges();

    // Clicking "Save to MJ Artifact" emits structured artifact request
    const saveSpy = vi.fn();
    f.componentInstance.SaveWhiteboardArtifact.subscribe(saveSpy);
    const saveBtn = query(f, '[data-testid="save-whiteboard-artifact-btn"]') as HTMLButtonElement;
    expect(saveBtn.textContent).toContain('Save to MJ Artifact');
    saveBtn.click();
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(saveSpy.mock.calls[0][0]).toMatchObject({
      Title: 'Whiteboard',
      SnapshotJson: expect.any(String),
    });
  });
});
