import { EventEmitter } from 'node:events';
import { BehaviorSubject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import type { Room } from 'livekit-client';
import type { ILocalMediaController, LocalMediaState } from '@memberjunction/ai-realtime-client/media';
import { LiveKitRoomController } from '../livekit-room-controller';
import { LiveKitPreviewRoomController } from '../livekit-preview-room-controller';
import type { LiveKitByteStreamEvent, LiveKitTextStreamEvent } from '../types';

interface RecordedTextStreamInfo {
  id: string;
  topic?: string;
  size?: number;
  attributes?: Record<string, string>;
}

interface FakeRpcInvocation {
  requestId: string;
  callerIdentity: string;
  payload: string;
  responseTimeout: number;
}

class FakeV2Room extends EventEmitter {
  public name = 'rpc-stream-room';
  public state = 'connected';
  public canPlaybackAudio = true;
  public readonly textHandlers = new Map<string, (reader: { info: RecordedTextStreamInfo; readAll(): Promise<string> }, p: { identity: string }) => Promise<void> | void>();
  public readonly byteHandlers = new Map<string, (reader: { info: RecordedTextStreamInfo & { name?: string; mimeType?: string }; readAll(): Promise<Uint8Array[]> }, p: { identity: string }) => Promise<void> | void>();
  public readonly rpcHandlers = new Map<string, (data: FakeRpcInvocation) => Promise<string>>();

  public readonly sentTextCalls: Array<{ text: string; options?: Record<string, unknown> }> = [];
  public readonly sentFileCalls: Array<{ file: unknown; options?: Record<string, unknown> }> = [];
  public readonly streamWrites: string[] = [];
  public streamClosed = false;
  public performRpcImpl: (params: { destinationIdentity: string; method: string; payload: string; responseTimeout?: number }) => Promise<string> = async (
    params,
  ) => `ack:${params.method}:${params.payload}`;

  public localParticipant = {
    identity: 'user-local',
    name: 'Local User',
    metadata: '{}',
    attributes: {},
    isSpeaking: false,
    connectionQuality: 'excellent',
    audioTrackPublications: new Map(),
    videoTrackPublications: new Map(),
    getTrackPublication: () => undefined,
    setMicrophoneEnabled: vi.fn(async () => undefined),
    setCameraEnabled: vi.fn(async () => undefined),
    setName: vi.fn(async () => undefined),
    publishData: vi.fn(async () => undefined),
    sendText: vi.fn(async (text: string, options?: Record<string, unknown>) => {
      this.sentTextCalls.push({ text, options });
      return { id: 'txt-1', topic: String(options?.topic ?? ''), size: text.length };
    }),
    streamText: vi.fn(async (options?: Record<string, unknown>) => ({
      info: { id: String(options?.streamId ?? 'stream-1'), topic: String(options?.topic ?? 'mj.chat') },
      write: async (chunk: string) => {
        this.streamWrites.push(chunk);
      },
      close: async () => {
        this.streamClosed = true;
      },
    })),
    sendFile: vi.fn(async (file: unknown, options?: Record<string, unknown>) => {
      this.sentFileCalls.push({ file, options });
      return { id: 'file-1' };
    }),
    performRpc: vi.fn(async (params: { destinationIdentity: string; method: string; payload: string; responseTimeout?: number }) =>
      this.performRpcImpl(params),
    ),
  };

  public remoteParticipants = new Map<
    string,
    {
      identity: string;
      name?: string;
      metadata?: string;
      attributes?: Record<string, string>;
      isSpeaking?: boolean;
      connectionQuality?: string;
      audioTrackPublications: Map<string, unknown>;
      videoTrackPublications: Map<string, unknown>;
      getTrackPublication: () => undefined;
    }
  >();

  public async connect(): Promise<void> {
    this.remoteParticipants.set('bot-1', {
      identity: 'bot-1',
      name: 'Agent Sage',
      metadata: JSON.stringify({ mjRole: 'agent' }),
      attributes: { 'lk.agent.state': 'listening' },
      isSpeaking: false,
      connectionQuality: 'excellent',
      audioTrackPublications: new Map(),
      videoTrackPublications: new Map(),
      getTrackPublication: () => undefined,
    });
  }

  public async disconnect(): Promise<void> {
    return;
  }

  public registerTextStreamHandler(
    topic: string,
    cb: (reader: { info: RecordedTextStreamInfo; readAll(): Promise<string> }, p: { identity: string }) => Promise<void> | void,
  ): void {
    this.textHandlers.set(topic, cb);
  }

  public unregisterTextStreamHandler(topic: string): void {
    this.textHandlers.delete(topic);
  }

  public registerByteStreamHandler(
    topic: string,
    cb: (reader: { info: RecordedTextStreamInfo & { name?: string; mimeType?: string }; readAll(): Promise<Uint8Array[]> }, p: { identity: string }) => Promise<void> | void,
  ): void {
    this.byteHandlers.set(topic, cb);
  }

  public unregisterByteStreamHandler(topic: string): void {
    this.byteHandlers.delete(topic);
  }

  public registerRpcMethod(method: string, handler: (data: FakeRpcInvocation) => Promise<string>): void {
    this.rpcHandlers.set(method, handler);
  }

  public unregisterRpcMethod(method: string): void {
    this.rpcHandlers.delete(method);
  }
}

describe('LiveKitRoomController RPC, TextStreams$, ByteStreams$, Before* hooks & telemetry', () => {
  it('supports SendText, StreamText, SendFile with cancelable beforeSendText / beforeSendFile hooks', async () => {
    const fakeRoom = new FakeV2Room();
    const controller = new LiveKitRoomController({ RoomFactory: () => fakeRoom as unknown as Room });
    await controller.Connect('wss://lk.example.com', 'tok');

    // Mutation + send on beforeSendText
    const unsubTransform = controller.Events.On('beforeSendText', (ev) => {
      ev.Text = `${ev.Text}!`;
      ev.Topic = ev.Topic ?? 'mj.chat';
    });
    expect(await controller.SendText('hello world', { Topic: 'mj.chat', DestinationIdentities: ['bot-1'] })).toBe(true);
    expect(fakeRoom.sentTextCalls).toHaveLength(1);
    expect(fakeRoom.sentTextCalls[0].text).toBe('hello world!');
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
    expect(fakeRoom.streamWrites).toEqual(['part 1 ', 'part 2']);
    expect(fakeRoom.streamClosed).toBe(true);

    // SendFile + cancelable beforeSendFile
    const bytes = new Uint8Array([1, 2, 3, 4]);
    expect(await controller.SendFile(bytes, { Topic: 'mj.whiteboard', FileName: 'board.png', MimeType: 'image/png' })).toBe(true);
    expect(fakeRoom.sentFileCalls).toHaveLength(1);

    controller.Events.On('beforeSendFile', (ev) => {
      ev.Cancel = true;
    });
    expect(await controller.SendFile(bytes, { Topic: 'mj.whiteboard', FileName: 'blocked.png' })).toBe(false);
    expect(fakeRoom.sentFileCalls).toHaveLength(1);

    const snapshot = controller.GetTelemetrySnapshot();
    expect(snapshot.ConnectedCount).toBe(1);
    expect(snapshot.Topics['mj.chat'].TextSentCount).toBe(2);
    expect(snapshot.Topics['mj.whiteboard'].FileSentCount).toBe(1);
    controller.Dispose();
  });

  it('delivers inbound TextStreams$ and ByteStreams$ for canonical and custom topics and records telemetry', async () => {
    const fakeRoom = new FakeV2Room();
    const controller = new LiveKitRoomController({ RoomFactory: () => fakeRoom as unknown as Room });

    const receivedTexts: LiveKitTextStreamEvent[] = [];
    const receivedBytes: LiveKitByteStreamEvent[] = [];
    controller.TextStreams$.subscribe((e) => receivedTexts.push(e));
    controller.ByteStreams$.subscribe((e) => receivedBytes.push(e));

    await controller.Connect('wss://lk.example.com', 'tok');
    controller.RegisterTextStreamTopic('mj.custom');
    controller.RegisterByteStreamTopic('mj.files');

    const textCb = fakeRoom.textHandlers.get('mj.custom');
    expect(textCb).toBeDefined();
    await textCb!(
      {
        info: { id: 'ts-9', topic: 'mj.custom', attributes: { lang: 'en' } },
        readAll: async () => 'streamed reply',
      },
      { identity: 'bot-1' },
    );

    const byteCb = fakeRoom.byteHandlers.get('mj.files');
    expect(byteCb).toBeDefined();
    await byteCb!(
      {
        info: { id: 'bs-7', topic: 'mj.files', name: 'notes.bin', mimeType: 'application/octet-stream' },
        readAll: async () => [new Uint8Array([10, 20]), new Uint8Array([30])],
      },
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
    const fakeRoom = new FakeV2Room();
    const controller = new LiveKitRoomController({ RoomFactory: () => fakeRoom as unknown as Room });

    const unregister = controller.RegisterRpcMethod('client.ping', async (inv) => `pong:${inv.CallerIdentity}:${inv.Payload}`);
    await controller.Connect('wss://lk.example.com', 'tok');

    const handler = fakeRoom.rpcHandlers.get('client.ping');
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
    fakeRoom.performRpcImpl = async () => {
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
    expect(fakeRoom.rpcHandlers.has('client.ping')).toBe(false);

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
      EnsureActive: async () => ({ Ok: true }),
      Start: async () => ({ Ok: true }),
      Stop: async () => undefined,
      SetDevice: async () => ({ Ok: true }),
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
