import { BehaviorSubject } from 'rxjs';
import { describe, expect, it } from 'vitest';
import type { ILocalMediaController, LocalMediaState } from '@memberjunction/ai-realtime-client/media';
import { FakeLiveKitRoomSdk } from '../fake-livekit-room-sdk';
import { LiveKitRoomController, type ILiveKitRoomSdk } from '../livekit-room-controller';
import { LiveKitPreviewRoomController } from '../livekit-preview-room-controller';
import type { LiveKitByteStreamEvent, LiveKitTextStreamEvent } from '../types';

function makeConnectedFakeRoom(): FakeLiveKitRoomSdk {
  const fakeRoom = new FakeLiveKitRoomSdk('rpc-stream-room', 'user-local', 'Local User');
  fakeRoom.AddRemoteParticipant('bot-1', {
    name: 'Agent Sage',
    metadata: JSON.stringify({ mjRole: 'agent' }),
    attributes: { 'lk.agent.state': 'listening' },
  });
  return fakeRoom;
}

describe('LiveKitRoomController RPC, TextStreams$, ByteStreams$, Before* hooks & telemetry', () => {
  it('supports SendText, StreamText, SendFile with cancelable beforeSendText / beforeSendFile hooks via ILiveKitRoomSdk and FakeLiveKitRoomSdk', async () => {
    const fakeRoom = makeConnectedFakeRoom();
    const roomSdk: ILiveKitRoomSdk = fakeRoom;
    const controller = new LiveKitRoomController({ RoomFactory: () => roomSdk });
    await controller.Connect('wss://lk.example.com', 'tok');

    // Mutation + send on beforeSendText
    const unsubTransform = controller.Events.On('beforeSendText', (ev) => {
      ev.Text = `${ev.Text}!`;
      ev.Topic = ev.Topic ?? 'mj.chat';
    });
    expect(await controller.SendText('hello world', { Topic: 'mj.chat', DestinationIdentities: ['bot-1'] })).toBe(true);
    expect(fakeRoom.SentTextCalls).toHaveLength(1);
    expect(fakeRoom.SentTextCalls[0].Text).toBe('hello world!');
    unsubTransform();

    // Cancelation on beforeSendText prevents both SendText and StreamText
    const unsubCancelText = controller.Events.On('beforeSendText', (ev) => {
      ev.Cancel = true;
    });
    expect(await controller.SendText('blocked', { Topic: 'mj.chat' })).toBe(false);
    expect(await controller.StreamText({ Topic: 'mj.chat' })).toBeNull();
    unsubCancelText();

    // Incremental StreamText write + close
    const writer = await controller.StreamText({ Topic: 'mj.chat', StreamId: 's-42' });
    expect(writer).not.toBeNull();
    await writer!.Write('part 1 ');
    await writer!.Write('part 2');
    await writer!.Close();
    expect(fakeRoom.StreamWrites).toEqual(['part 1 ', 'part 2']);
    expect(fakeRoom.StreamClosed).toBe(true);

    // SendFile + cancelable beforeSendFile
    const bytes = new Uint8Array([1, 2, 3, 4]);
    expect(await controller.SendFile(bytes, { Topic: 'mj.whiteboard', FileName: 'board.png', MimeType: 'image/png' })).toBe(true);
    expect(fakeRoom.SentFileCalls).toHaveLength(1);

    controller.Events.On('beforeSendFile', (ev) => {
      ev.Cancel = true;
    });
    expect(await controller.SendFile(bytes, { Topic: 'mj.whiteboard', FileName: 'blocked.png' })).toBe(false);
    expect(fakeRoom.SentFileCalls).toHaveLength(1);

    const snapshot = controller.GetTelemetrySnapshot();
    expect(snapshot.ConnectedCount).toBe(1);
    expect(snapshot.Topics['mj.chat'].TextSentCount).toBe(2);
    expect(snapshot.Topics['mj.whiteboard'].FileSentCount).toBe(1);
    controller.Dispose();
  });

  it('delivers inbound TextStreams$ and ByteStreams$ for canonical and custom topics and records telemetry', async () => {
    const fakeRoom = makeConnectedFakeRoom();
    const controller = new LiveKitRoomController({ RoomFactory: () => fakeRoom });

    const receivedTexts: LiveKitTextStreamEvent[] = [];
    const receivedBytes: LiveKitByteStreamEvent[] = [];
    controller.TextStreams$.subscribe((e) => receivedTexts.push(e));
    controller.ByteStreams$.subscribe((e) => receivedBytes.push(e));

    await controller.Connect('wss://lk.example.com', 'tok');
    controller.RegisterTextStreamTopic('mj.custom');
    controller.RegisterByteStreamTopic('mj.files');

    const textCb = fakeRoom.TextHandlers.get('mj.custom');
    expect(textCb).toBeDefined();
    await textCb!(
      {
        info: { id: 'ts-9', mimeType: 'text/plain', timestamp: Date.now(), topic: 'mj.custom', size: 14, attributes: { lang: 'en' } },
        readAll: async () => 'streamed reply',
      } as Parameters<NonNullable<typeof textCb>>[0],
      { identity: 'bot-1' },
    );

    const byteCb = fakeRoom.ByteHandlers.get('mj.files');
    expect(byteCb).toBeDefined();
    await byteCb!(
      {
        info: {
          id: 'bs-7',
          mimeType: 'application/octet-stream',
          timestamp: Date.now(),
          topic: 'mj.files',
          name: 'notes.bin',
          size: 3,
        },
        readAll: async () => [new Uint8Array([10, 20]), new Uint8Array([30])],
      } as Parameters<NonNullable<typeof byteCb>>[0],
      { identity: 'bot-1' },
    );

    expect(receivedTexts).toHaveLength(1);
    expect(receivedTexts[0].FromDisplayName).toBe('Agent Sage');
    expect(receivedTexts[0].Text).toBe('streamed reply');

    expect(receivedBytes).toHaveLength(1);
    expect(Array.from(receivedBytes[0].Bytes)).toEqual([10, 20, 30]);
    expect(receivedBytes[0].Name).toBe('notes.bin');

    const snapshot = controller.GetTelemetrySnapshot();
    expect(snapshot.Topics['mj.custom'].TextStreamReceivedCount).toBe(1);
    expect(snapshot.Topics['mj.files'].ByteStreamReceivedCount).toBe(1);
    controller.Dispose();
  });

  it('supports RegisterRpcMethod, UnregisterRpcMethod, PerformRpc, beforePerformRpc cancelation, and timeout telemetry', async () => {
    const fakeRoom = makeConnectedFakeRoom();
    const controller = new LiveKitRoomController({ RoomFactory: () => fakeRoom });

    const unregister = controller.RegisterRpcMethod('client.ping', async (inv) => `pong:${inv.CallerIdentity}:${inv.Payload}`);
    await controller.Connect('wss://lk.example.com', 'tok');

    const handler = fakeRoom.RpcHandlers.get('client.ping');
    expect(handler).toBeDefined();
    const incomingResult = await handler!({
      requestId: 'req-1',
      callerIdentity: 'bot-1',
      payload: 'hi',
      responseTimeout: 9000,
    });
    expect(incomingResult).toBe('pong:bot-1:hi');

    const rpcReply = await controller.PerformRpc({
      DestinationIdentity: 'bot-1',
      Method: 'agent.tool',
      Payload: '{"x":1}',
      ResponseTimeoutMs: 9500,
    });
    expect(rpcReply).toBe('ack:agent.tool:{"x":1}');

    // Simulate timeout error telemetry classification
    fakeRoom.PerformRpcImpl = async () => {
      const timeoutErr = Object.assign(new Error('Response timeout'), { code: 1502 });
      throw timeoutErr;
    };
    await expect(
      controller.PerformRpc({ DestinationIdentity: 'bot-1', Method: 'agent.tool', Payload: '{}' }),
    ).rejects.toThrow('Response timeout');

    // Cancelable beforePerformRpc blocks call
    controller.Events.On('beforePerformRpc', (ev) => {
      ev.Cancel = true;
    });
    await expect(
      controller.PerformRpc({ DestinationIdentity: 'bot-1', Method: 'agent.tool', Payload: '{}' }),
    ).rejects.toThrow(/canceled/i);

    unregister();
    expect(fakeRoom.RpcHandlers.has('client.ping')).toBe(false);

    const snapshot = controller.GetTelemetrySnapshot();
    expect(snapshot.RpcMethods['client.ping'].SuccessCount).toBe(1);
    expect(snapshot.RpcMethods['agent.tool'].SuccessCount).toBe(1);
    expect(snapshot.RpcMethods['agent.tool'].TimeoutCount).toBe(1);
    controller.Dispose();
  });

  it('provides preview no-ops honoring before* hooks on LiveKitPreviewRoomController', async () => {
    const mediaSubject = new BehaviorSubject<LocalMediaState>({
      Camera: { Status: 'off' },
      Microphone: { Status: 'off' },
      Devices: [],
    });
    const fakeMedia: ILocalMediaController = {
      get State() {
        return mediaSubject.value;
      },
      State$: mediaSubject.asObservable(),
      GetStream: () => null,
      RefreshDevices: async () => [],
      Start: async () => ({ Status: 'denied', Message: 'unused' }),
      SwitchDevice: async () => ({ Status: 'denied', Message: 'unused' }),
      Stop: () => undefined,
      Dispose: () => undefined,
    };
    const preview = new LiveKitPreviewRoomController({
      LocalMedia: () => fakeMedia,
    });

    // Outside room
    expect(await preview.SendText('offline')).toBe(false);
    expect(await preview.StreamText()).toBeNull();
    expect(await preview.SendFile(new Uint8Array([1]))).toBe(false);
    await expect(preview.PerformRpc({ DestinationIdentity: 'bot', Method: 'm', Payload: '{}' })).rejects.toThrow();

    await preview.Connect('preview://local', 'preview-tok');
    expect(await preview.SendText('hello', { Topic: 'mj.chat' })).toBe(true);
    const writer = await preview.StreamText({ Topic: 'mj.chat' });
    expect(writer).not.toBeNull();
    await writer!.Write('chunk');
    await writer!.Close();
    expect(await preview.SendFile(new Uint8Array([1, 2]), { Topic: 'mj.whiteboard' })).toBe(true);

    const unsub = preview.RegisterRpcMethod('ui.test', () => 'ok');
    expect(await preview.PerformRpc({ DestinationIdentity: 'ada', Method: 'ui.test', Payload: '{}' })).toBe('');
    unsub();

    preview.Events.On('beforeSendText', (ev) => {
      ev.Cancel = true;
    });
    expect(await preview.SendText('vetoed', { Topic: 'mj.chat' })).toBe(false);
    expect(preview.GetTelemetrySnapshot().Topics['mj.chat'].TextSentCount).toBe(2);
    preview.Dispose();
  });
});
