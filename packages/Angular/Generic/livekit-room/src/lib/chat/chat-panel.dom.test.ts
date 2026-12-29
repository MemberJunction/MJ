import { describe, it, expect, vi } from 'vitest';
import { Subject } from 'rxjs';
import { By } from '@angular/platform-browser';
import { Participant } from 'livekit-client';
import {
  renderComponentFixture,
  query,
  queryAll,
  text,
} from '@memberjunction/ng-test-utils';
import {
  LiveKitRoomEventBus,
  type ILiveKitRoomController,
  type LiveKitCaptionSegment,
  type LiveKitParticipantView,
  type LiveKitReactionMessage,
  type LiveKitRoomState,
  type LiveKitTextStreamEvent,
} from '@memberjunction/livekit-room-core';
import { LiveKitChatPanelComponent } from '../components/livekit-chat-panel.component';
import { LiveKitParticipantsPanelComponent } from '../components/livekit-participants-panel.component';
import { LiveKitRoomComponent, LIVEKIT_ROOM_CONTROLLER_FACTORY } from '../livekit-room.component';
import type { LiveKitChatComposeRequest, LiveKitChatMessage } from '../models';

function participant(identity: string, name: string, isLocal = false): LiveKitParticipantView {
  const raw = new Participant(identity, identity, name);
  return {
    Identity: identity,
    DisplayName: name,
    IsLocal: isLocal,
    Role: 'participant',
    IsSpeaking: false,
    AudioLevel: 0,
    HasAudio: true,
    HasVideo: false,
    IsScreenSharing: false,
    ConnectionQuality: 'good',
    Raw: raw,
  };
}

function createFakeRoomController(): {
  controller: ILiveKitRoomController;
  textStreams$: Subject<LiveKitTextStreamEvent>;
  captions$: Subject<LiveKitCaptionSegment>;
  reactions$: Subject<LiveKitReactionMessage>;
} {
  const events = new LiveKitRoomEventBus();
  const textStreams$ = new Subject<LiveKitTextStreamEvent>();
  const captions$ = new Subject<LiveKitCaptionSegment>();
  const reactions$ = new Subject<LiveKitReactionMessage>();

  const state: LiveKitRoomState = {
    Status: 'connected',
    RoomName: 'mj-collab-room',
    Local: participant('user-alice', 'Alice', true),
    Remote: [participant('user-bob', 'Bob', false), participant('user-carol', 'Carol', false)],
    LocalMedia: { MicrophoneEnabled: true, CameraEnabled: false, ScreenShareEnabled: false },
    ActiveSpeakerIdentities: [],
    LastSpokeAtByIdentity: {},
    RaisedHands: [
      { Identity: 'user-carol', DisplayName: 'Carol', RaisedAt: 1_700_000_002_000 },
      { Identity: 'user-bob', DisplayName: 'Bob', RaisedAt: 1_700_000_001_000 },
    ],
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

  return { controller, textStreams$, captions$, reactions$ };
}

describe('Chat Panel, Raise-Hand Queue & Floating Reactions (DOM)', () => {
  it('supports DM targeting, threaded replies, attachments, emoji reactions, and ChatPolicy gating', async () => {
    const bob = participant('user-bob', 'Bob');
    const alice = participant('user-alice', 'Alice', true);
    const parentMsg: LiveKitChatMessage = {
      ID: 'msg-parent-1',
      Sender: 'Bob',
      SenderIdentity: 'user-bob',
      Text: 'Can you review the Q4 sheet?',
      Timestamp: 1_700_000_000_000,
      IsLocal: false,
      Scope: 'Everyone',
      Attachments: [{ FileID: 'file-1', FileName: 'q4.pdf', MimeType: 'application/pdf', SizeBytes: 2048 }],
      Reactions: [{ Emoji: '👍', UserID: 'user-carol', UserName: 'Carol' }],
    };

    const f = renderComponentFixture(LiveKitChatPanelComponent, {
      inputs: {
        Messages: [parentMsg],
        Participants: [alice, bob],
        ChatPolicy: 'Everyone',
        CanSendChat: true,
        EnableFileUploads: true,
        ShowVisionUpload: true,
      },
    });

    expect(text(f, '.lk-chat__attachment-chip')).toContain('q4.pdf');
    expect(text(f, '.lk-chat__reaction-pill')).toContain('👍');

    const reactSpy = vi.fn();
    f.componentInstance.React.subscribe(reactSpy);
    const reactBtn = query(f, '.lk-chat__emoji-btn[aria-label="React 👍"]') as HTMLButtonElement;
    reactBtn.click();
    expect(reactSpy).toHaveBeenCalledWith({ Message: parentMsg, Emoji: '👍' });

    // Select DM recipient and reply to parent message
    f.componentInstance.OnRecipientSelected('user-bob');
    f.componentInstance.SetReplyTarget(parentMsg);
    f.detectChanges();
    expect(text(f, '.lk-chat__reply-banner')).toContain('Replying to Bob');

    const composedSpy = vi.fn<(req: LiveKitChatComposeRequest) => void>();
    f.componentInstance.SendComposed.subscribe(composedSpy);
    f.componentInstance.Draft = 'Reviewed privately!';
    f.componentInstance.send(new Event('submit'));
    expect(composedSpy).toHaveBeenCalledWith({
      Text: 'Reviewed privately!',
      Scope: 'DM',
      RecipientIdentity: 'user-bob',
      RecipientDisplayName: 'Bob',
      ParentMessageID: 'msg-parent-1',
    });

    // Enforce HostOnly / Disabled policy notice and locked composer
    f.componentRef.setInput('ChatPolicy', 'HostOnly');
    f.componentRef.setInput('CanSendChat', false);
    f.detectChanges();
    await Promise.resolve();
    f.detectChanges();
    expect(text(f, '[data-testid="chat-policy-banner"]')).toContain('Only the host');
    expect((query(f, '.lk-chat__send') as HTMLButtonElement).disabled).toBe(true);
    expect((query(f, '.lk-chat__input') as HTMLInputElement).disabled).toBe(true);
  });

  it('orders raise-hand-queue chronologically FIFO and triggers Lower / Lower All actions', () => {
    const f = renderComponentFixture(LiveKitParticipantsPanelComponent, {
      inputs: {
        Participants: [participant('user-alice', 'Alice', true), participant('user-bob', 'Bob'), participant('user-carol', 'Carol')],
        LocalIdentity: 'user-alice',
        IsHost: true,
        RaisedHands: [
          { Identity: 'user-carol', DisplayName: 'Carol', RaisedAt: 1_700_000_002_000 },
          { Identity: 'user-bob', DisplayName: 'Bob', RaisedAt: 1_700_000_001_000 },
        ],
      },
    });

    const rows = queryAll(f, '[data-testid="raise-hand-queue"] li');
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain('#1');
    expect(rows[0].textContent).toContain('Bob');
    expect(rows[1].textContent).toContain('#2');
    expect(rows[1].textContent).toContain('Carol');

    const lowerSpy = vi.fn();
    const lowerAllSpy = vi.fn();
    f.componentInstance.LowerHand.subscribe(lowerSpy);
    f.componentInstance.LowerAllHands.subscribe(lowerAllSpy);

    (rows[0].querySelector('[data-testid="lower-hand-btn"]') as HTMLButtonElement).click();
    expect(lowerSpy).toHaveBeenCalledExactlyOnceWith('user-bob');

    (query(f, '[data-testid="lower-all-hands"]') as HTMLButtonElement).click();
    expect(lowerAllSpy).toHaveBeenCalledTimes(1);
  });

  it('renders mj.reaction floating emoji bursts and streams mj.chat / lk-chat fallback in LiveKitRoomComponent', () => {
    const { controller, textStreams$, reactions$ } = createFakeRoomController();
    const f = renderComponentFixture(LiveKitRoomComponent, {
      providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => controller }],
      inputs: {
        AutoConnect: false,
        ShowPreJoin: false,
        ShowChat: true,
        ChatOpenByDefault: true,
        ShowReactions: true,
        ShowHandRaiseControl: true,
      },
    });
    f.detectChanges();

    // Send emoji burst from control bar / method
    f.componentInstance.OnSendReaction('🎉');
    f.detectChanges();
    expect(text(f, '[data-testid="floating-reactions"]')).toContain('🎉');

    // Receive remote mj.reaction from controller stream
    reactions$.next({
      Kind: 'mj.reaction',
      EventId: 'rx-remote-1',
      Emoji: '👏',
      SenderIdentity: 'user-bob',
      SenderDisplayName: 'Bob',
      SentAt: Date.now(),
    });
    f.detectChanges();
    expect(text(f, '[data-testid="floating-reactions"]')).toContain('👏');

    // Receive both canonical mj.chat and 1-release lk-chat fallback text streams
    textStreams$.next({
      Topic: 'mj.chat',
      FromIdentity: 'user-bob',
      StreamId: 's-1',
      Text: 'Streamed via mj.chat',
      ReceivedAt: Date.now(),
    });
    textStreams$.next({
      Topic: 'lk-chat',
      FromIdentity: 'user-carol',
      StreamId: 's-2',
      Text: 'Legacy lk-chat fallback',
      ReceivedAt: Date.now(),
    });
    f.detectChanges();

    const chatPanel = f.debugElement.query(By.directive(LiveKitChatPanelComponent)).componentInstance as LiveKitChatPanelComponent;
    expect(chatPanel.Messages.map((m) => m.Text)).toEqual(['Streamed via mj.chat', 'Legacy lk-chat fallback']);
  });
});
