import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataPacket_Kind, RoomEvent } from 'livekit-client';
import { firstValueFrom, take } from 'rxjs';
import {
  ApplyHandRaiseAction,
  FakeLiveKitRoomSdk,
  IsReactionTopic,
  IsTranscriptionTopic,
  IsVisionAttachmentTopic,
  IsWhiteboardSyncReqTopic,
  LIVEKIT_CANONICAL_ATTRIBUTES,
  LIVEKIT_CANONICAL_TOPICS,
  LIVEKIT_LEGACY_TOPICS,
  LIVEKIT_REACTION_TOPIC,
  LIVEKIT_TRANSCRIPTION_TOPIC,
  LIVEKIT_VISION_ATTACHMENT_TOPIC,
  LIVEKIT_WHITEBOARD_SYNC_REQ_TOPIC,
  LiveKitRoomController,
  ParseHandRaiseMessage,
  ParseReactionMessage,
  ParseTranscriptionTextStream,
  PruneExpiredReactions,
  SerializeHandRaiseMessage,
  SortRaisedHandsFIFO,
  UpsertCaptionSegment,
  type LiveKitCaptionSegment,
  type LiveKitReactionMessage,
  type LiveKitRoomState,
} from '../index';

describe('LiveKitRoomCore — FIFO Raise-Hand Queue, Reactions, Captions & Chunk-Free Whiteboard', () => {
  const controllers: LiveKitRoomController[] = [];
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  afterEach(() => {
    for (const c of controllers.splice(0)) {
      c.Dispose();
    }
    vi.restoreAllMocks();
  });

  function createConnectedPair(options: { localIdentity: string; localName: string; role?: 'host' | 'participant' }) {
    const fakeRoom = new FakeLiveKitRoomSdk('collab-room', options.localIdentity, options.localName);
    const controller = new LiveKitRoomController({
      RoomFactory: () => fakeRoom,
      RoleResolver: (p) => {
        if (p.identity === 'host-1') {
          return 'host';
        }
        return p.identity === options.localIdentity && options.role ? options.role : 'participant';
      },
    });
    controllers.push(controller);
    return { fakeRoom, controller };
  }

  it('orders raised hands strictly chronologically FIFO and enforces host moderation for lower / lower-all', async () => {
    const { fakeRoom, controller } = createConnectedPair({
      localIdentity: 'host-1',
      localName: 'Alice Host',
      role: 'host',
    });
    await controller.Connect('wss://lk.example.test', 'tok', { EnableMicrophone: false });

    const bob = fakeRoom.AddRemoteParticipant('user-bob', { name: 'Bob' });
    const carol = fakeRoom.AddRemoteParticipant('user-carol', { name: 'Carol' });

    // Bob raises second chronologically (t=2000), Carol raises first chronologically (t=1000)
    fakeRoom.Emit(
      RoomEvent.DataReceived,
      encoder.encode(SerializeHandRaiseMessage({ Action: 'raise', TargetIdentity: 'user-bob', RaisedAt: 2000, DisplayName: 'Bob' })),
      bob,
      DataPacket_Kind.RELIABLE,
      LIVEKIT_CANONICAL_TOPICS.HandRaised,
    );
    fakeRoom.Emit(
      RoomEvent.DataReceived,
      encoder.encode(SerializeHandRaiseMessage({ Action: 'raise', TargetIdentity: 'user-carol', RaisedAt: 1000, DisplayName: 'Carol' })),
      carol,
      DataPacket_Kind.RELIABLE,
      LIVEKIT_CANONICAL_TOPICS.HandRaised,
    );

    // Non-host attempt to lower-all is ignored
    fakeRoom.Emit(
      RoomEvent.DataReceived,
      encoder.encode(SerializeHandRaiseMessage({ Action: 'lower-all' })),
      bob,
      DataPacket_Kind.RELIABLE,
      LIVEKIT_CANONICAL_TOPICS.HandRaised,
    );

    let state: LiveKitRoomState | undefined;
    controller.State$.pipe(take(1)).subscribe((s) => (state = s));
    expect(state?.RaisedHands?.map((h) => h.Identity)).toEqual(['user-carol', 'user-bob']);

    // Carol trying to re-raise at t=5000 does NOT lose or reset her FIFO slot (stays t=1000)
    const afterReRaise = ApplyHandRaiseAction(
      state?.RaisedHands ?? [],
      { Kind: 'mj.handRaised', Action: 'raise', TargetIdentity: 'user-carol', RaisedAt: 5000 },
      'user-carol',
      'Carol',
      false,
    );
    expect(afterReRaise[0]?.RaisedAt).toBe(1000);

    // Host lowers Carol specifically
    await controller.LowerHand('user-carol');
    controller.State$.pipe(take(1)).subscribe((s) => (state = s));
    expect(state?.RaisedHands?.map((h) => h.Identity)).toEqual(['user-bob']);

    // Host lowers all
    await controller.LowerAllHands();
    controller.State$.pipe(take(1)).subscribe((s) => (state = s));
    expect(state?.RaisedHands).toEqual([]);

    // Tie-break sort coverage
    const sorted = SortRaisedHandsFIFO([
      { Identity: 'zoe', RaisedAt: 50 },
      { Identity: 'amy', RaisedAt: 50 },
    ]);
    expect(sorted.map((s) => s.Identity)).toEqual(['amy', 'zoe']);
    expect(ParseHandRaiseMessage('invalid')).toBeNull();
  });

  it('publishes and receives mj.reaction bursts and prunes expired reactions', async () => {
    const { fakeRoom, controller } = createConnectedPair({
      localIdentity: 'user-1',
      localName: 'Alice',
    });
    await controller.Connect('wss://lk.example.test', 'tok', { EnableMicrophone: false });

    const received: LiveKitReactionMessage[] = [];
    controller.Reactions$.subscribe((r) => received.push(r));

    const sent = await controller.SendReaction('🎉', 'msg-42');
    expect(sent).toBe(true);
    expect(
      fakeRoom.PublishedDataCalls.some(
        (d) => d.Options?.topic === LIVEKIT_REACTION_TOPIC && decoder.decode(d.Payload).includes('🎉'),
      ),
    ).toBe(true);

    const bob = fakeRoom.AddRemoteParticipant('user-bob', { name: 'Bob' });
    fakeRoom.Emit(
      RoomEvent.DataReceived,
      encoder.encode(JSON.stringify({ Kind: 'mj.reaction', Emoji: '👏', EventId: 'ev-2', SentAt: 5000 })),
      bob,
      DataPacket_Kind.RELIABLE,
      LIVEKIT_REACTION_TOPIC,
    );

    expect(received.length).toBe(2);
    expect(received[1]).toMatchObject({
      Emoji: '👏',
      SenderIdentity: 'user-bob',
      SenderDisplayName: 'Bob',
    });

    expect(PruneExpiredReactions(received, 9000, 4500).some((r) => r.EventId === 'ev-2')).toBe(true);
    expect(PruneExpiredReactions(received, 12000, 4500).some((r) => r.EventId === 'ev-2')).toBe(false);
    expect(ParseReactionMessage('{"Kind":"mj.reaction","Emoji":""}')).toBeNull();
  });

  it('parses lk.transcription TextStreams onto Captions$ for both attribute-tagged and structured captions', async () => {
    const { fakeRoom, controller } = createConnectedPair({
      localIdentity: 'user-1',
      localName: 'Alice',
    });
    await controller.Connect('wss://lk.example.test', 'tok', { EnableMicrophone: false });
    fakeRoom.AddRemoteParticipant('user-bob', { name: 'Bob' });

    const segments: LiveKitCaptionSegment[] = [];
    controller.Captions$.subscribe((seg) => segments.push(seg));

    const textHandler = fakeRoom.TextHandlers.get(LIVEKIT_TRANSCRIPTION_TOPIC);
    expect(textHandler).toBeDefined();

    // Standard LiveKit lk.transcription attribute-tagged text stream (interim -> final)
    await textHandler!(
      {
        info: {
          id: 'stream-1',
          topic: LIVEKIT_TRANSCRIPTION_TOPIC,
          mimeType: 'text/plain',
          timestamp: Date.now(),
          attributes: {
            [LIVEKIT_CANONICAL_ATTRIBUTES.SegmentId]: 'seg-100',
            [LIVEKIT_CANONICAL_ATTRIBUTES.TranscribedTrackId]: 'TR_1',
            [LIVEKIT_CANONICAL_ATTRIBUTES.TranscriptionFinal]: 'false',
          },
        },
        readAll: async () => 'Hello world',
      } as Parameters<NonNullable<typeof textHandler>>[0],
      { identity: 'user-bob' },
    );

    // Server scribe JSON envelope on lk.transcription
    await textHandler!(
      {
        info: {
          id: 'stream-2',
          topic: LIVEKIT_TRANSCRIPTION_TOPIC,
          mimeType: 'application/json',
          timestamp: Date.now(),
        },
        readAll: async () =>
          JSON.stringify({
            Kind: 'lk.transcription',
            SegmentId: 'seg-100',
            SpeakerIdentity: 'user-bob',
            SpeakerName: 'Bob Ross',
            Text: 'Hello world finalized.',
            Language: 'en-US',
            IsFinal: true,
            StartTimeMs: 1200,
            EndTimeMs: 3400,
          }),
      } as Parameters<NonNullable<typeof textHandler>>[0],
      { identity: 'mj-scribe' },
    );

    expect(segments.length).toBe(2);
    expect(segments[0]).toMatchObject({ SegmentId: 'seg-100', IsFinal: false, Text: 'Hello world' });
    expect(segments[1]).toMatchObject({ SegmentId: 'seg-100', IsFinal: true, SpeakerName: 'Bob Ross', Text: 'Hello world finalized.' });

    const merged = UpsertCaptionSegment([segments[0]], segments[1]);
    expect(merged.length).toBe(1);
    expect(merged[0].IsFinal).toBe(true);
    expect(ParseTranscriptionTextStream({ Text: '  ', StreamId: 's', ReceivedAt: 1 })).toBeNull();
  });

  it('publishes chunk-free whiteboard snapshots over mj.whiteboard Text Streams, syncReq, lk-* fallback, and mj.vision.attachment', async () => {
    const { fakeRoom, controller } = createConnectedPair({
      localIdentity: 'user-1',
      localName: 'Alice',
    });
    await controller.Connect('wss://lk.example.test', 'tok', { EnableMicrophone: false });

    const largeSnapshot = JSON.stringify({
      elements: Array.from({ length: 120 }, (_, i) => ({ id: `el-${i}`, type: 'rectangle', x: i * 10, y: i * 5 })),
      appState: { viewBackgroundColor: '#ffffff' },
    });

    const sentWb = await controller.SendWhiteboardSnapshot(largeSnapshot);
    expect(sentWb).toBe(true);
    expect(fakeRoom.SentTextCalls.length).toBe(1);
    expect(fakeRoom.SentTextCalls[0].Options?.topic).toBe(LIVEKIT_CANONICAL_TOPICS.Whiteboard);
    expect(fakeRoom.SentTextCalls[0].Text).toBe(largeSnapshot);

    const streamPromise = firstValueFrom(controller.TextStreams$);
    await controller.RequestWhiteboardSync();
    expect(fakeRoom.SentTextCalls[1].Options?.topic).toBe(LIVEKIT_WHITEBOARD_SYNC_REQ_TOPIC);

    // Inbound legacy lk-whiteboard topic arrives cleanly on TextStreams$
    const legacyWbHandler = fakeRoom.TextHandlers.get(LIVEKIT_LEGACY_TOPICS.Whiteboard);
    expect(legacyWbHandler).toBeDefined();
    await legacyWbHandler!(
      {
        info: {
          id: 'wb-legacy-1',
          topic: LIVEKIT_LEGACY_TOPICS.Whiteboard,
          mimeType: 'text/plain',
          timestamp: Date.now(),
        },
        readAll: async () => '{"elements":[{"id":"legacy"}]}',
      } as Parameters<NonNullable<typeof legacyWbHandler>>[0],
      { identity: 'user-bob' },
    );
    const legacyEvent = await streamPromise;
    expect(legacyEvent.Topic).toBe(LIVEKIT_LEGACY_TOPICS.Whiteboard);

    // Ephemeral mj.vision.attachment byte stream upload
    const uploaded = await controller.SendVisionAttachment(new Uint8Array([1, 2, 3, 4]), {
      FileName: 'diagram.png',
      MimeType: 'image/png',
    });
    expect(uploaded).toBe(true);
    expect(fakeRoom.SentFileCalls.some((f) => f.Options?.topic === LIVEKIT_VISION_ATTACHMENT_TOPIC && f.File.name === 'diagram.png')).toBe(
      true,
    );

    // Topic predicates
    expect(IsReactionTopic(LIVEKIT_REACTION_TOPIC)).toBe(true);
    expect(IsWhiteboardSyncReqTopic(LIVEKIT_WHITEBOARD_SYNC_REQ_TOPIC)).toBe(true);
    expect(IsVisionAttachmentTopic(LIVEKIT_VISION_ATTACHMENT_TOPIC)).toBe(true);
    expect(IsTranscriptionTopic(LIVEKIT_TRANSCRIPTION_TOPIC)).toBe(true);
  });
});
