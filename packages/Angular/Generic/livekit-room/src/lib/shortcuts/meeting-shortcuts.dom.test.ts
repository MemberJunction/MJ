import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Participant } from 'livekit-client';
import { BehaviorSubject, EMPTY } from 'rxjs';
import {
  LiveKitRoomEventBus,
  type ILiveKitRoomController,
  type LiveKitRoomState,
} from '@memberjunction/livekit-room-core';
import { renderComponentFixture, query, clearOverlayContainers } from '@memberjunction/ng-test-utils';
import { LiveKitRoomComponent, LIVEKIT_ROOM_CONTROLLER_FACTORY } from '../livekit-room.component';
import { LiveKitShortcutsOverlayComponent } from './livekit-shortcuts-overlay.component';
import { IsEditableFocusTarget, MEETING_SHORTCUT_DEFINITIONS, ResolveMeetingShortcut } from './meeting-shortcuts';

afterEach(() => {
  clearOverlayContainers();
});

function makeState(over: Partial<LiveKitRoomState> = {}): LiveKitRoomState {
  return {
    Status: 'connected',
    RoomName: 'shortcuts-room',
    Local: {
      Identity: 'user-1',
      DisplayName: 'Alex',
      IsLocal: true,
      Role: 'participant',
      IsSpeaking: false,
      AudioLevel: 0,
      HasAudio: false,
      HasVideo: false,
      IsScreenSharing: false,
      ConnectionQuality: 'good',
      Raw: new Participant('user-1', 'user-1', 'Alex'),
    },
    Remote: [],
    ActiveSpeakerIdentities: [],
    LocalMedia: { MicrophoneEnabled: false, CameraEnabled: false, ScreenShareEnabled: false },
    AudioPlaybackBlocked: false,
    NoiseFilterEnabled: true,
    NoiseFilterBackend: 'rnnoise-worklet',
    MutedSpeechDetected: false,
    BackgroundEffect: { Kind: 'none' },
    E2EEEnabled: false,
    ...over,
  };
}

function makeFakeRoomController(initial: LiveKitRoomState) {
  const state = new BehaviorSubject(initial);
  const events = new LiveKitRoomEventBus();
  const toggleMicrophone = vi.fn(() => Promise.resolve(true));
  const toggleCamera = vi.fn(() => Promise.resolve(true));
  const toggleScreenShare = vi.fn(() => Promise.resolve(true));
  const setMicrophoneEnabled = vi.fn(async (enabled: boolean) => {
    const next: LiveKitRoomState = {
      ...state.value,
      LocalMedia: { ...state.value.LocalMedia, MicrophoneEnabled: enabled },
    };
    state.next(next);
    events.Emit('stateChanged', next);
  });
  const sendData = vi.fn(() => Promise.resolve(true));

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
    Connect: vi.fn(() => Promise.resolve()),
    Disconnect: vi.fn(() => Promise.resolve(true)),
    Dispose: vi.fn(),
    SetMicrophoneEnabled: setMicrophoneEnabled,
    SetCameraEnabled: vi.fn(() => Promise.resolve()),
    SetScreenShareEnabled: vi.fn(() => Promise.resolve()),
    ToggleMicrophone: toggleMicrophone,
    ToggleCamera: toggleCamera,
    ToggleScreenShare: toggleScreenShare,
    ChangeScreenShare: vi.fn(() => Promise.resolve()),
    SendData: sendData,
    SendText: vi.fn(() => Promise.resolve(true)),
    StreamText: vi.fn(() => Promise.resolve(null)),
    SendFile: vi.fn(() => Promise.resolve(true)),
    RegisterRpcMethod: vi.fn(() => () => undefined),
    UnregisterRpcMethod: vi.fn(),
    PerformRpc: vi.fn(() => Promise.resolve('')),
    GetTelemetrySnapshot: vi.fn(() => ({
      CapturedAt: 0,
      ConnectedCount: 1,
      DisconnectedCount: 0,
      ReconnectCount: 0,
      Topics: {},
      RpcMethods: {},
    })),
    GetConnectionStats: vi.fn(async () => ({
      CapturedAt: 0,
      RttMs: 20,
      PacketLossPercent: 0,
      JitterMs: 1.5,
      InboundBitrateKbps: 200,
      OutboundBitrateKbps: 100,
      TotalBitrateKbps: 300,
      AudioCodec: 'opus',
      VideoCodec: 'vp8',
      CodecSummary: 'opus / vp8',
      TransportMode: 'direct' as const,
      ConnectionQuality: 'good' as const,
    })),
    StartAudio: vi.fn(() => Promise.resolve()),
    SetNoiseFilterEnabled: vi.fn(() => Promise.resolve(true)),
    SetBackgroundEffect: vi.fn(() => Promise.resolve(true)),
    ListDevices: vi.fn(() => Promise.resolve([])),
    GetActiveDeviceId: vi.fn(() => null),
    SwitchDevice: vi.fn(() => Promise.resolve()),
  };

  return {
    controller,
    toggleMicrophone,
    toggleCamera,
    toggleScreenShare,
    setMicrophoneEnabled,
    sendData,
  };
}

describe('Focus-guarded meeting keyboard shortcuts & push-to-talk (DOM)', () => {
  describe('IsEditableFocusTarget & ResolveMeetingShortcut', () => {
    it('blocks shortcuts when focus is in input, textarea, select, or contenteditable elements', () => {
      const input = document.createElement('input');
      const textarea = document.createElement('textarea');
      const select = document.createElement('select');
      const editable = document.createElement('div');
      editable.setAttribute('contenteditable', 'true');
      const nested = document.createElement('span');
      editable.appendChild(nested);
      document.body.append(input, textarea, select, editable);

      try {
        expect(IsEditableFocusTarget(input)).toBe(true);
        expect(IsEditableFocusTarget(textarea)).toBe(true);
        expect(IsEditableFocusTarget(select)).toBe(true);
        expect(IsEditableFocusTarget(editable)).toBe(true);
        expect(IsEditableFocusTarget(nested)).toBe(true);

        const eventOnInput = new KeyboardEvent('keydown', { key: 'm' });
        Object.defineProperty(eventOnInput, 'target', { value: input });
        expect(ResolveMeetingShortcut(eventOnInput)).toBeNull();

        const eventWithCtrl = new KeyboardEvent('keydown', { key: 'm', ctrlKey: true });
        expect(ResolveMeetingShortcut(eventWithCtrl)).toBeNull();
      } finally {
        input.remove();
        textarea.remove();
        select.remove();
        editable.remove();
      }
    });

    it('maps M, V, Space, H, S, C, and ? when focus is outside editable elements', () => {
      const div = document.createElement('div');
      const makeKey = (key: string, code = '') => {
        const evt = new KeyboardEvent('keydown', { key, code });
        Object.defineProperty(evt, 'target', { value: div });
        return evt;
      };
      expect(ResolveMeetingShortcut(makeKey('m'))).toBe('toggle-mic');
      expect(ResolveMeetingShortcut(makeKey('V'))).toBe('toggle-camera');
      expect(ResolveMeetingShortcut(makeKey(' ', 'Space'))).toBe('push-to-talk');
      expect(ResolveMeetingShortcut(makeKey('h'))).toBe('toggle-hand');
      expect(ResolveMeetingShortcut(makeKey('s'))).toBe('toggle-screen-share');
      expect(ResolveMeetingShortcut(makeKey('c'))).toBe('toggle-chat');
      expect(ResolveMeetingShortcut(makeKey('?'))).toBe('toggle-help');
    });
  });

  describe('LiveKitShortcutsOverlayComponent', () => {
    it('renders all 7 keyboard shortcuts and closes cleanly with semantic --mj-* styling', () => {
      const f = renderComponentFixture(LiveKitShortcutsOverlayComponent, {
        inputs: { Open: true },
      });
      const closeSpy = vi.fn();
      f.componentInstance.Close.subscribe(closeSpy);

      const dialog = query(f, '[data-testid="shortcuts-overlay"]');
      expect(dialog).not.toBeNull();
      for (const item of MEETING_SHORTCUT_DEFINITIONS) {
        expect(dialog?.textContent).toContain(item.Key);
        expect(dialog?.textContent).toContain(item.Label);
      }

      (query(f, '[data-testid="shortcuts-close"]') as HTMLButtonElement).click();
      expect(closeSpy).toHaveBeenCalledOnce();

      const src = readFileSync(resolve(__dirname, './livekit-shortcuts-overlay.component.ts'), 'utf8');
      expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(src).toContain('var(--mj-');
    });
  });

  describe('LiveKitRoomComponent keyboard-shortcuts + push-to-talk + focus-guard', () => {
    it('executes M, V, H, S, C, ? shortcuts and hold-Space PTT outside inputs, and never hijacks chat input typing', () => {
      const fc = makeFakeRoomController(makeState());
      const f = renderComponentFixture(LiveKitRoomComponent, {
        providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fc.controller }],
        inputs: { AutoConnect: false, ShowChat: true },
      });
      const handEvents: boolean[] = [];
      f.componentInstance.HandRaiseToggled.subscribe((v: boolean) => handEvents.push(v));

      // M -> toggle mic
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
      expect(fc.toggleMicrophone).toHaveBeenCalledTimes(1);

      // V -> toggle camera
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', bubbles: true }));
      expect(fc.toggleCamera).toHaveBeenCalledTimes(1);

      // H -> raise hand & broadcast mj.handRaised
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }));
      expect(handEvents).toEqual([true]);
      expect(fc.sendData).toHaveBeenCalledWith(expect.stringContaining('"raised":true'), 'mj.handRaised');

      // S -> toggle screen share
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true }));
      expect(fc.toggleScreenShare).toHaveBeenCalledTimes(1);

      // C -> open chat panel
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }));
      f.detectChanges();
      expect(query(f, 'mj-livekit-chat-panel')).not.toBeNull();

      // Focus inside chat input -> typing M, V, Space, H, S, C, ? MUST be ignored!
      const chatInput = query(f, 'mj-livekit-chat-panel input') as HTMLInputElement;
      chatInput.focus();
      for (const key of ['m', 'v', ' ', 'h', 's', 'c', '?']) {
        chatInput.dispatchEvent(new KeyboardEvent('keydown', { key, code: key === ' ' ? 'Space' : '', bubbles: true }));
      }
      f.detectChanges();
      expect(fc.toggleMicrophone).toHaveBeenCalledTimes(1);
      expect(fc.toggleCamera).toHaveBeenCalledTimes(1);
      expect(fc.toggleScreenShare).toHaveBeenCalledTimes(1);
      expect(query(f, 'mj-livekit-chat-panel')).not.toBeNull();
      expect(query(f, '[data-testid="shortcuts-overlay"]')).toBeNull();

      // Blur input -> ? opens shortcuts overlay, Escape closes it
      chatInput.blur();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
      f.detectChanges();
      expect(query(f, '[data-testid="shortcuts-overlay"]')).not.toBeNull();

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      f.detectChanges();
      expect(query(f, '[data-testid="shortcuts-overlay"]')).toBeNull();

      // Hold Space -> push-to-talk unmutes while held and re-mutes on release
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
      f.detectChanges();
      expect(fc.setMicrophoneEnabled).toHaveBeenCalledWith(true);
      expect(query(f, '[data-testid="ptt-active-badge"]')).not.toBeNull();

      window.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true }));
      f.detectChanges();
      expect(fc.setMicrophoneEnabled).toHaveBeenLastCalledWith(false);
      expect(query(f, '[data-testid="ptt-active-badge"]')).toBeNull();
    });
  });
});
