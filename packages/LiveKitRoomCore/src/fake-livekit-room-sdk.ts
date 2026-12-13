/**
 * @fileoverview {@link FakeLiveKitRoomSdk} — an in-memory implementation of {@link ILiveKitRoomSdk}
 * for deterministic unit and DOM testing without WebRTC or a LiveKit server.
 *
 * @module @memberjunction/livekit-room-core
 */

import {
  ConnectionState,
  DisconnectReason,
  Encryption_Type,
  RemoteParticipant,
  Room,
  RoomEvent,
  Track,
  TrackPublication,
  type ByteStreamHandler,
  type DataPublishOptions,
  type LocalParticipant,
  type LocalTrack,
  type LocalTrackPublication,
  type PerformRpcParams,
  type RoomConnectOptions,
  type RoomEventCallbacks,
  type RpcInvocationData,
  type SendTextOptions,
  type TextStreamHandler,
  type TextStreamInfo,
  type TextStreamWriter,
  type TrackPublishOptions,
} from 'livekit-client';
import type { ILiveKitRoomSdk } from './livekit-room-controller';

type LiveKitStreamTextOptionsParam = Parameters<LocalParticipant['streamText']>[0];
type LiveKitSendFileOptionsParam = Parameters<LocalParticipant['sendFile']>[1];

/** Recorded `sendText` invocation on {@link FakeLiveKitRoomSdk}. */
export interface FakeSentTextCall {
  Text: string;
  Options?: SendTextOptions;
}

/** Recorded `sendFile` invocation on {@link FakeLiveKitRoomSdk}. */
export interface FakeSentFileCall {
  File: File;
  Options?: LiveKitSendFileOptionsParam;
}

/** Recorded `publishData` invocation on {@link FakeLiveKitRoomSdk}. */
export interface FakePublishedDataCall {
  Payload: Uint8Array;
  Options?: DataPublishOptions;
}

class FakeRoomTrack extends Track {
  constructor(mediaTrack: MediaStreamTrack, kind: Track.Kind) {
    super(mediaTrack, kind);
  }
  public override get isLocal(): boolean {
    return true;
  }
  public override startMonitor(): void {
    // In-memory fake room does not poll WebRTC sender stats.
  }
}

class FakeRoomTrackPublication extends TrackPublication {
  public override track: FakeRoomTrack;

  constructor(mediaTrack: MediaStreamTrack, source?: Track.Source) {
    const kind = mediaTrack.kind === 'audio' ? Track.Kind.Audio : Track.Kind.Video;
    super(kind, mediaTrack.id || 'fake-track-id', mediaTrack.label || 'fake-track');
    this.source = source ?? Track.Source.Unknown;
    const roomTrack = new FakeRoomTrack(mediaTrack, kind);
    this.track = roomTrack;
    this.setTrack(roomTrack);
  }

  public override get isLocal(): boolean {
    return true;
  }
}

/**
 * In-memory implementation of {@link ILiveKitRoomSdk} backed by `livekit-client` participant classes
 * so unit and DOM tests run deterministically with no network or WebRTC.
 */
export class FakeLiveKitRoomSdk extends Room implements ILiveKitRoomSdk {
  public readonly TextHandlers = new Map<string, TextStreamHandler>();
  public readonly ByteHandlers = new Map<string, ByteStreamHandler>();
  public readonly RpcHandlers = new Map<string, (data: RpcInvocationData) => Promise<string>>();

  public readonly SentTextCalls: FakeSentTextCall[] = [];
  public readonly SentFileCalls: FakeSentFileCall[] = [];
  public readonly PublishedDataCalls: FakePublishedDataCall[] = [];
  public readonly PublishedTracks = new Map<Track.Source, FakeRoomTrackPublication>();
  public readonly StreamWrites: string[] = [];
  public StreamClosed = false;

  public PerformRpcImpl: (params: PerformRpcParams) => Promise<string> = async (params) =>
    `ack:${params.method}:${params.payload}`;

  public override state: ConnectionState = ConnectionState.Disconnected;

  private fakeName = 'fake-livekit-room';
  private fakeCanPlaybackAudio = true;
  private handlers?: Map<keyof RoomEventCallbacks, Array<RoomEventCallbacks[keyof RoomEventCallbacks]>>;
  private e2eeEnabled = false;
  private activeDevices = new Map<MediaDeviceKind, string>();

  constructor(name = 'fake-livekit-room', localIdentity = 'user-local', localDisplayName = 'Local User') {
    super();
    this.fakeName = name;
    this.localParticipant.identity = localIdentity;
    this.localParticipant.name = localDisplayName;
    this.wireLocalParticipantStubs();
  }

  public override get name(): string {
    return this.fakeName;
  }

  public override get canPlaybackAudio(): boolean {
    return this.fakeCanPlaybackAudio;
  }

  /** Adds a remote participant to the fake room roster. */
  public AddRemoteParticipant(
    identity: string,
    options: { name?: string; metadata?: string; attributes?: Record<string, string> } = {},
  ): RemoteParticipant {
    const participant = new RemoteParticipant(
      this.engine.client,
      `sid-${identity}`,
      identity,
      options.name,
      options.metadata,
      options.attributes,
    );
    this.remoteParticipants.set(identity, participant);
    return participant;
  }

  public override connect = async (_url: string, _token: string, _opts?: RoomConnectOptions): Promise<void> => {
    this.state = ConnectionState.Connected;
    this.Emit(RoomEvent.ConnectionStateChanged, this.state);
    this.Emit(RoomEvent.Connected);
  };

  public override disconnect = async (_stopTracks?: boolean): Promise<void> => {
    this.state = ConnectionState.Disconnected;
    this.Emit(RoomEvent.Disconnected, DisconnectReason.CLIENT_INITIATED);
  };

  public override startAudio = async (): Promise<void> => {
    this.fakeCanPlaybackAudio = true;
  };

  public override getActiveDevice(kind: MediaDeviceKind): string | undefined {
    return this.activeDevices.get(kind);
  }

  public override async switchActiveDevice(kind: MediaDeviceKind, deviceId: string): Promise<boolean> {
    this.activeDevices.set(kind, deviceId);
    return true;
  }

  public override async setE2EEEnabled(enabled: boolean): Promise<void> {
    this.e2eeEnabled = enabled;
  }

  public get IsE2EEEnabled(): boolean {
    return this.e2eeEnabled;
  }

  public override on<E extends keyof RoomEventCallbacks>(event: E, listener: RoomEventCallbacks[E]): this {
    const handlersMap = (this.handlers ??= new Map());
    const list = handlersMap.get(event) ?? [];
    list.push(listener as RoomEventCallbacks[keyof RoomEventCallbacks]);
    handlersMap.set(event, list);
    return this;
  }

  /** Emits a typed room event to registered listeners. */
  public Emit<E extends keyof RoomEventCallbacks>(event: E, ...args: Parameters<RoomEventCallbacks[E]>): void {
    const list = this.handlers?.get(event) ?? [];
    for (const listener of list) {
      (listener as (...cbArgs: Parameters<RoomEventCallbacks[E]>) => void)(...args);
    }
  }

  public override registerTextStreamHandler(topic: string, callback: TextStreamHandler): void {
    this.TextHandlers.set(topic, callback);
  }

  public override unregisterTextStreamHandler(topic: string): void {
    this.TextHandlers.delete(topic);
  }

  public override registerByteStreamHandler(topic: string, callback: ByteStreamHandler): void {
    this.ByteHandlers.set(topic, callback);
  }

  public override unregisterByteStreamHandler(topic: string): void {
    this.ByteHandlers.delete(topic);
  }

  public override registerRpcMethod(method: string, handler: (data: RpcInvocationData) => Promise<string>): void {
    this.RpcHandlers.set(method, handler);
  }

  public override unregisterRpcMethod(method: string): void {
    this.RpcHandlers.delete(method);
  }

  private wireLocalParticipantStubs(): void {
    this.localParticipant.setMicrophoneEnabled = async () => undefined;
    this.localParticipant.setCameraEnabled = async () => undefined;
    this.localParticipant.getTrackPublication = ((source: Track.Source) =>
      this.PublishedTracks.get(source)) as typeof this.localParticipant.getTrackPublication;
    Object.defineProperty(this.localParticipant, 'isScreenShareEnabled', {
      configurable: true,
      get: () => this.PublishedTracks.has(Track.Source.ScreenShare),
    });
    this.localParticipant.publishTrack = (async (track: MediaStreamTrack, options?: TrackPublishOptions) => {
      const pub = new FakeRoomTrackPublication(track, options?.source);
      if (options?.source) {
        this.PublishedTracks.set(options.source, pub);
      }
      return pub as LocalTrackPublication;
    }) as typeof this.localParticipant.publishTrack;
    this.localParticipant.unpublishTrack = (async (track: MediaStreamTrack) => {
      for (const [src, pub] of this.PublishedTracks.entries()) {
        if (pub.track.mediaStreamTrack === track) {
          this.PublishedTracks.delete(src);
        }
      }
      return undefined;
    }) as typeof this.localParticipant.unpublishTrack;
    this.localParticipant.setName = async (displayName: string) => {
      this.localParticipant.name = displayName;
    };
    this.localParticipant.publishData = async (payload: Uint8Array, options?: DataPublishOptions) => {
      this.PublishedDataCalls.push({ Payload: payload, Options: options });
    };
    this.localParticipant.sendText = async (text: string, options?: SendTextOptions): Promise<TextStreamInfo> => {
      this.SentTextCalls.push({ Text: text, Options: options });
      return {
        id: 'txt-1',
        mimeType: 'text/plain',
        timestamp: Date.now(),
        topic: String(options?.topic ?? ''),
        size: text.length,
        attributes: options?.attributes,
        encryptionType: Encryption_Type.NONE,
      };
    };
    this.localParticipant.streamText = async (options?: LiveKitStreamTextOptionsParam): Promise<TextStreamWriter> => {
      const info: TextStreamInfo = {
        id: String(options?.streamId ?? 'stream-1'),
        mimeType: 'text/plain',
        timestamp: Date.now(),
        topic: String(options?.topic ?? 'mj.chat'),
        size: options?.totalSize ?? 0,
        attributes: options?.attributes,
        encryptionType: Encryption_Type.NONE,
      };
      return {
        info,
        write: async (chunk: string) => {
          this.StreamWrites.push(chunk);
        },
        close: async () => {
          this.StreamClosed = true;
        },
      } as TextStreamWriter;
    };
    this.localParticipant.sendFile = async (file: File, options?: LiveKitSendFileOptionsParam) => {
      this.SentFileCalls.push({ File: file, Options: options });
      return { id: 'file-1' };
    };
    this.localParticipant.performRpc = (params: PerformRpcParams) =>
      this.PerformRpcImpl(params) as ReturnType<LocalParticipant['performRpc']>;
  }
}
