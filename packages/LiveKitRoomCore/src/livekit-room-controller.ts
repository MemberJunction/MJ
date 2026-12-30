/**
 * @fileoverview {@link LiveKitRoomController} — the framework-agnostic controller for ONE LiveKit room
 * connection. Wraps the livekit-client `Room` behind an injectable factory seam so the controller (and
 * every UI built on it) unit-tests with an in-memory fake `Room` — no WebRTC, no network, no browser.
 *
 * It normalizes LiveKit's event-rich, mutable `Room`/`Participant` surface into:
 *   - a single observable {@link LiveKitRoomState} snapshot ({@link State$}) the UI renders from, and
 *   - narrow event streams for transient things ({@link Data$}, {@link Errors$}).
 *
 * Media DOM-attach (`track.attach(element)`) stays in the UI layer via {@link LiveKitParticipantView.Raw};
 * the controller never touches the DOM, which is what keeps it framework-agnostic.
 *
 * @module @memberjunction/livekit-room-core
 */

import {
  AudioPresets,
  ConnectionQuality,
  ConnectionState,
  DataPacket_Kind,
  DisconnectReason,
  ExternalE2EEKeyProvider,
  Participant,
  RemoteParticipant,
  Room,
  RoomEvent,
  Track,
  VideoPresets,
  type ByteStreamHandler,
  type LocalAudioTrack,
  type LocalParticipant,
  type LocalTrackPublication,
  type LocalVideoTrack,
  type RoomEventCallbacks,
  type RoomOptions,
  type RpcInvocationData,
  type TextStreamHandler,
  type TrackPublication,
} from 'livekit-client';
import { BehaviorSubject, Observable, Subject } from 'rxjs';
import { AllowsAgentVision, IsAgentWatching } from '@memberjunction/ai';
import {
  CapturedSurfaceOf,
  RequestDisplayCapture,
  type DisplayCaptureContentHint,
  type DisplayCaptureOptions,
  type DisplayCaptureResult,
  type DisplayCaptureSurface,
} from '@memberjunction/ai-realtime-client/media';
import { ReadAvatarAudioOnly } from './agent-avatar';
import { ParseAnnotateMessage, SerializeAnnotateMessage, type LiveKitAnnotateMessage } from './annotation-sync';
import { CreateEmptyConnectionStats, ParseRtcStatsReports, type LiveKitStatsSampleCursor, type RtcStatsReportLike } from './connection-stats';
import { LiveKitDeviceHotSwapMonitor, type MediaDevicesHotSwapSource } from './device-hotswap';
import { LiveKitRoomEventBus } from './events';
import { ApplyBackgroundEffect, ApplyNoiseFilterWithFallback, type LiveKitNoiseFilterApplyOptions } from './livekit-effects';
import { LiveKitScreenShare } from './livekit-screen-share';
import { ToMediaDeviceKind } from './media-adapters';
import { MutedSpeechDetector } from './muted-speech-detector';
import { LiveKitRoomTelemetryTracker, type LiveKitRoomTelemetrySnapshot } from './room-telemetry';
import { CanParticipantShareScreen, ParseRoomStateMessage, SerializeRoomStateMessage, type LiveKitSharePolicy } from './room-state-sync';
import {
  ApplyHandRaiseAction,
  ParseHandRaiseMessage,
  SerializeHandRaiseMessage,
  type LiveKitRaisedHandEntry,
} from './raise-hand-queue';
import { ParseReactionMessage, SerializeReactionMessage, type LiveKitReactionMessage } from './reaction-sync';
import { ParseTranscriptionTextStream, type LiveKitCaptionSegment } from './captions';
import {
  IsAnnotateTopic,
  IsHandRaisedTopic,
  IsReactionTopic,
  IsRoomStateTopic,
  IsTranscriptionTopic,
  LIVEKIT_ANNOTATE_TOPIC,
  LIVEKIT_CANONICAL_TOPICS,
  LIVEKIT_LEGACY_TOPICS,
  LIVEKIT_REACTION_TOPIC,
  LIVEKIT_ROOM_STATE_TOPIC,
  LIVEKIT_TRANSCRIPTION_TOPIC,
  LIVEKIT_VISION_ATTACHMENT_TOPIC,
  LIVEKIT_WHITEBOARD_SYNC_REQ_TOPIC,
} from './topic-registry';
import {
  LiveKitBackgroundEffect,
  LiveKitByteStreamEvent,
  LiveKitConnectionStats,
  LiveKitConnectionStatus,
  LiveKitDevice,
  LiveKitDisconnectReason,
  LiveKitErrorDevice,
  LiveKitLocalMediaState,
  LiveKitNoiseFilterBackend,
  LiveKitParticipantRole,
  LiveKitParticipantView,
  LiveKitPerformRpcOptions,
  LiveKitRoomConnectOptions,
  LiveKitRoomError,
  LiveKitRoomState,
  LiveKitRpcHandler,
  LiveKitSendFileOptions,
  LiveKitSendTextOptions,
  LiveKitStreamTextOptions,
  LiveKitTextStreamEvent,
  LiveKitTextStreamHandle,
} from './types';

/** Structural local track publication surface read by {@link LiveKitRoomController}. */
export type ILiveKitLocalTrackPublication = TrackPublication;

/** Structural local participant surface on {@link ILiveKitRoomSdk}. */
export interface ILiveKitLocalParticipant extends Participant {
  publishData: LocalParticipant['publishData'];
  sendText: LocalParticipant['sendText'];
  streamText: LocalParticipant['streamText'];
  sendFile: LocalParticipant['sendFile'];
  performRpc: LocalParticipant['performRpc'];
  setName: LocalParticipant['setName'];
  setMicrophoneEnabled: LocalParticipant['setMicrophoneEnabled'];
  setCameraEnabled: LocalParticipant['setCameraEnabled'];
  publishTrack: LocalParticipant['publishTrack'];
  unpublishTrack: LocalParticipant['unpublishTrack'];
}

/**
 * Structural SDK seam for `livekit-client` `Room` used by {@link LiveKitRoomController}.
 * Real `Room` instances satisfy this interface directly; tests may supply {@link FakeLiveKitRoomSdk}.
 */
export interface ILiveKitRoomSdk
  extends Pick<
    Room,
    | 'name'
    | 'state'
    | 'canPlaybackAudio'
    | 'remoteParticipants'
    | 'connect'
    | 'disconnect'
    | 'startAudio'
    | 'getActiveDevice'
    | 'switchActiveDevice'
    | 'setE2EEEnabled'
    | 'registerTextStreamHandler'
    | 'unregisterTextStreamHandler'
    | 'registerByteStreamHandler'
    | 'unregisterByteStreamHandler'
    | 'registerRpcMethod'
    | 'unregisterRpcMethod'
  > {
  readonly localParticipant: ILiveKitLocalParticipant;
  readonly engine?: {
    pcManager?: {
      publisher?: { getStats?: () => Promise<RtcStatsReportLike> };
      subscriber?: { getStats?: () => Promise<RtcStatsReportLike> };
    };
  };
  on<E extends keyof RoomEventCallbacks>(event: E, listener: RoomEventCallbacks[E]): ILiveKitRoomSdk;
}

/**
 * Factory seam that constructs an {@link ILiveKitRoomSdk} (typically a `livekit-client` `Room`).
 * Production uses {@link DefaultRoomFactory}; tests inject {@link FakeLiveKitRoomSdk}.
 */
export type LiveKitRoomFactory = (options?: RoomOptions) => ILiveKitRoomSdk;

/** The default factory — constructs a real livekit-client `Room`. */
export const DefaultRoomFactory: LiveKitRoomFactory = (options) => new Room(options);

/** @deprecated Use {@link DefaultRoomFactory}. */
export const defaultRoomFactory: LiveKitRoomFactory = DefaultRoomFactory;

/** Resolves a participant's {@link LiveKitParticipantRole} from its LiveKit metadata / flags. */
export type LiveKitRoleResolver = (participant: Participant) => LiveKitParticipantRole;

/**
 * Default role resolver: reads a JSON `metadata` string for `{ "mjRole": "agent" | "host" }`, falling
 * back to `'participant'`. The MJ bridge stamps the agent bot's metadata so its tile renders as the agent.
 */
export const DefaultRoleResolver: LiveKitRoleResolver = (participant) => {
  const raw = participant.metadata;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { mjRole?: string; role?: string };
      const role = (parsed.mjRole ?? parsed.role ?? '').toLowerCase();
      if (role === 'agent' || role === 'host' || role === 'participant') {
        return role;
      }
    } catch {
      // metadata is not JSON — fall through to default
    }
  }
  return 'participant';
};

/** @deprecated Use {@link DefaultRoleResolver}. */
export const defaultRoleResolver: LiveKitRoleResolver = DefaultRoleResolver;

/** Construction options for the controller (all optional — sensible defaults applied). */
export interface LiveKitRoomControllerOptions {
  /** Override the `Room` factory (tests inject a fake). */
  RoomFactory?: LiveKitRoomFactory;
  /** Override how a participant's role is derived. */
  RoleResolver?: LiveKitRoleResolver;
  /** Supply a shared event bus (e.g. so a host can subscribe before the controller connects). */
  EventBus?: LiveKitRoomEventBus;
  /**
   * Opens the browser's share picker for a screen share. Defaults to `/media`'s `RequestDisplayCapture`, as in the
   * preview room; a test passes its own.
   */
  RequestScreenShare?: (options: DisplayCaptureOptions) => Promise<DisplayCaptureResult>;
  /** Override `navigator.mediaDevices` for hot-swap device monitoring (useful in tests). */
  MediaDevices?: MediaDevicesHotSwapSource | null;
  /** Override the OSS RNNoise AudioWorklet factory used during noise-filter fallback (useful in tests). */
  RnnoiseWorkletFactory?: LiveKitNoiseFilterApplyOptions['RnnoiseWorkletFactory'];
}

/**
 * What a meeting room UI drives: the connection, the local microphone, camera and screen share, the data channel,
 * effects, devices, and the room's state and events. {@link LiveKitRoomController} is the LiveKit implementation;
 * another implementation (a test fake, a simulated room) runs the same UI without a LiveKit server.
 */
export interface ILiveKitRoomController {
  /** The room's cancelable event bus (Before-events + notifications). */
  readonly Events: LiveKitRoomEventBus;
  /** The room-state snapshot: the current value on subscribe, then every change. */
  readonly State$: Observable<LiveKitRoomState>;
  /** The current room-state snapshot. */
  readonly State: LiveKitRoomState;
  /** The current connection status. */
  readonly Status: LiveKitConnectionStatus;
  /**
   * Joins the room and brings the local participant online with the requested media. Only a failed connection fails
   * the join; a microphone or camera that fails to start is left off and reported as a `device` error.
   */
  Connect(serverUrl: string, token: string, options?: LiveKitRoomConnectOptions): Promise<void>;
  /** Leaves the room. Resolves `false` when a `beforeDisconnect` handler canceled it. */
  Disconnect(userInitiated?: boolean): Promise<boolean>;
  /** Leaves the room and releases everything; the controller is not used again. */
  Dispose(): void;
  /** Turns the local microphone on or off. */
  SetMicrophoneEnabled(enabled: boolean): Promise<void>;
  /** Turns the local camera on or off. */
  SetCameraEnabled(enabled: boolean): Promise<void>;
  /**
   * Starts or stops sharing. `request` is the kind of surface the browser's picker offers first, or the share's
   * `/media` options: a surface preference, or one panel of the page to share alone (`Panel`) with its name
   * (`PanelLabel`).
   */
  SetScreenShareEnabled(enabled: boolean, request?: DisplayCaptureSurface | DisplayCaptureOptions): Promise<void>;
  /** Toggles the microphone and resolves the new state. */
  ToggleMicrophone(): Promise<boolean>;
  /** Toggles the camera and resolves the new state. */
  ToggleCamera(): Promise<boolean>;
  /** Toggles screen sharing and resolves the new state. */
  ToggleScreenShare(): Promise<boolean>;
  /** Shares something else: stops the current share, then asks the browser's picker again, with `request` as above. */
  ChangeScreenShare(request?: DisplayCaptureSurface | DisplayCaptureOptions): Promise<void>;
  /** Stream of inbound completed text streams on registered topics. */
  readonly TextStreams$: Observable<LiveKitTextStreamEvent>;
  /** Stream of inbound completed byte streams on registered topics. */
  readonly ByteStreams$: Observable<LiveKitByteStreamEvent>;
  /** Stream of live speech-to-text caption segments received over `lk.transcription`. */
  readonly Captions$?: Observable<LiveKitCaptionSegment>;
  /** Stream of live floating emoji reactions received over `mj.reaction`. */
  readonly Reactions$?: Observable<LiveKitReactionMessage>;
  /**
   * Sends a text message to the room on the data channel. Resolves `true` when the message went out, and `false` when it
   * did not: no room, a `beforeSendData` handler canceled it, or the send failed (also raised as an `error` of kind
   * `data`).
   */
  SendData(text: string, topic?: string): Promise<boolean>;
  /** Publishes a one-shot text stream (`livekit-client` `sendText`). Honor cancelable `beforeSendText` hook. */
  SendText(text: string, options?: LiveKitSendTextOptions): Promise<boolean>;
  /** Opens an incremental text stream writer (`livekit-client` `streamText`). Honor cancelable `beforeSendText` hook. */
  StreamText(options?: LiveKitStreamTextOptions): Promise<LiveKitTextStreamHandle | null>;
  /** Uploads a file/binary stream (`livekit-client` `sendFile`). Honor cancelable `beforeSendFile` hook. */
  SendFile(file: File | Blob | Uint8Array, options?: LiveKitSendFileOptions): Promise<boolean>;
  /** Registers an incoming LiveKit RPC method handler and returns an unregister callback. */
  RegisterRpcMethod(method: string, handler: LiveKitRpcHandler): () => void;
  /** Unregisters a previously registered RPC method handler. */
  UnregisterRpcMethod(method: string): void;
  /** Invokes an RPC method on a remote participant (`beforePerformRpc` cancelable). */
  PerformRpc(options: LiveKitPerformRpcOptions): Promise<string>;
  /** Returns a point-in-time snapshot of per-topic and per-RPC protocol counters. */
  GetTelemetrySnapshot(): LiveKitRoomTelemetrySnapshot;
  /** Samples real-time WebRTC connection stats (RTT, packet loss, jitter, bitrate, codecs, Direct vs Relay). */
  GetConnectionStats(): Promise<LiveKitConnectionStats>;
  /** Dismisses any active local muted-speech alert if supported by the controller. */
  DismissMutedSpeechAlert?(): void;
  /** Resumes audio playback after a browser autoplay block (call from a user gesture). */
  StartAudio(): Promise<void>;
  /** Turns the noise filter on or off; resolves `false` when it cannot be applied. */
  SetNoiseFilterEnabled(enabled: boolean): Promise<boolean>;
  /** Applies a camera background effect; resolves `false` when it cannot be applied. */
  SetBackgroundEffect(effect: LiveKitBackgroundEffect): Promise<boolean>;
  /** Lists the devices of a kind. */
  ListDevices(kind: LiveKitDevice['Kind']): Promise<LiveKitDevice[]>;
  /** The device in use for a kind, or `null` when unknown or not connected. */
  GetActiveDeviceId(kind: LiveKitDevice['Kind']): string | null;
  /** Moves a kind to another device. */
  SwitchDevice(kind: LiveKitDevice['Kind'], deviceId: string): Promise<void>;
  /** Sets or clears the Host Spotlight participant and broadcasts via `mj.roomState`. */
  SetHostSpotlight?(identity: string | null): Promise<boolean>;
  /** Sets and broadcasts the screen-share permission policy (`Everyone` | `HostOnly`) via `mj.roomState`. */
  SetSharePolicy?(policy: LiveKitSharePolicy): Promise<boolean>;
  /** Sets and broadcasts whether participants may annotate over shared screens via `mj.roomState` / `mj.annotate`. */
  SetAllowAnnotations?(allow: boolean): Promise<boolean>;
  /** Publishes a normalized `mj.annotate` stroke, laser pointer, undo, clear, or lock packet. */
  SendAnnotation?(message: LiveKitAnnotateMessage): Promise<boolean>;
  /** Raises the local participant's hand with a chronological FIFO timestamp over `mj.handRaised`. */
  RaiseHand?(): Promise<boolean>;
  /** Lowers the local participant's hand or (host-only) lowers a specific participant's hand. */
  LowerHand?(targetIdentity?: string): Promise<boolean>;
  /** Host-only action clearing all raised hands in the chronological FIFO queue. */
  LowerAllHands?(): Promise<boolean>;
  /** Broadcasts an ephemeral emoji reaction burst over `mj.reaction`. */
  SendReaction?(emoji: string, targetMessageId?: string): Promise<boolean>;
  /** Publishes a chunk-free whiteboard snapshot over canonical `mj.whiteboard` Text Streams. */
  SendWhiteboardSnapshot?(snapshotJson: string): Promise<boolean>;
  /** Requests the latest whiteboard snapshot for late joiners over `mj.whiteboard.syncReq`. */
  RequestWhiteboardSync?(): Promise<boolean>;
  /** Uploads an ephemeral image/document binary over `mj.vision.attachment` byte streams. */
  SendVisionAttachment?(file: File | Blob | Uint8Array, options?: LiveKitSendFileOptions): Promise<boolean>;
}

/**
 * Adaptive, speech-tuned room options for LiveKit connections in MJ Meet and agent interactions.
 * Enables adaptive stream + dynacast bandwidth optimization, 720p30 capture defaults, dual-layer
 * simulcast (`h180` + `h360`), 1080p screen-share encoding, backup codecs, natural audio
 * interruptions (`dtx: false`), RED packet-loss resilience, and persistent mic capture while muted
 * (`stopMicTrackOnMute: false`) for Bluetooth profile stability and muted-speech detection.
 */
export const DEFAULT_SPEECH_ROOM_OPTIONS: RoomOptions = {
  adaptiveStream: true,
  dynacast: true,
  videoCaptureDefaults: {
    resolution: VideoPresets.h720.resolution,
  },
  publishDefaults: {
    dtx: false,
    red: true,
    audioPreset: AudioPresets.speech,
    simulcast: true,
    videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360],
    screenShareEncoding: VideoPresets.h1080.encoding,
    backupCodec: true,
    stopMicTrackOnMute: false,
  },
  audioCaptureDefaults: {
    voiceIsolation: false,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  },
};

/**
 * Controls a single LiveKit room: connect/disconnect, local-media toggles, data messages, device
 * switching, and a normalized observable state snapshot. One controller == one room connection.
 */
export class LiveKitRoomController implements ILiveKitRoomController {
  private room: ILiveKitRoomSdk | null = null;
  private connectingRoom: ILiveKitRoomSdk | null = null;
  private disconnectingRoom: ILiveKitRoomSdk | null = null;
  private readonly roomFactory: LiveKitRoomFactory;
  private readonly roleResolver: LiveKitRoleResolver;
  private noiseFilterEnabled = false;
  private noiseFilterBackend: LiveKitNoiseFilterBackend = 'none';
  private mutedSpeechDetected = false;
  private backgroundEffect: LiveKitBackgroundEffect = { Kind: 'none' };
  private e2eeEnabled = false;
  private e2eeKeyProvider: ExternalE2EEKeyProvider | null = null;
  private connectedServerUrl: string | undefined;
  private hasKrispLicenseOverride: boolean | undefined;
  private hostSpotlightIdentity: string | null = null;
  private sharePolicy: LiveKitSharePolicy = 'Everyone';
  private allowAnnotations = true;
  private raisedHands: LiveKitRaisedHandEntry[] = [];
  private readonly lastSpokeAtByIdentity = new Map<string, number>();
  private readonly rnnoiseWorkletFactory?: LiveKitNoiseFilterApplyOptions['RnnoiseWorkletFactory'];
  private readonly mediaDevicesOverride?: MediaDevicesHotSwapSource | null;
  private hotSwapMonitor: LiveKitDeviceHotSwapMonitor | null = null;
  private readonly mutedSpeechDetector: MutedSpeechDetector;
  private lastStatsCursor: LiveKitStatsSampleCursor | undefined;
  /** The local screen share, through `/media` display capture. */
  private readonly screenShare: LiveKitScreenShare;

  private readonly stateSubject: BehaviorSubject<LiveKitRoomState>;
  private readonly textStreamsSubject = new Subject<LiveKitTextStreamEvent>();
  private readonly byteStreamsSubject = new Subject<LiveKitByteStreamEvent>();
  private readonly captionsSubject = new Subject<LiveKitCaptionSegment>();
  private readonly reactionsSubject = new Subject<LiveKitReactionMessage>();
  private readonly rpcHandlers = new Map<string, LiveKitRpcHandler>();
  private readonly registeredTextTopics = new Set<string>([
    LIVEKIT_CANONICAL_TOPICS.Chat,
    LIVEKIT_LEGACY_TOPICS.Chat,
    LIVEKIT_CANONICAL_TOPICS.Whiteboard,
    LIVEKIT_LEGACY_TOPICS.Whiteboard,
    LIVEKIT_CANONICAL_TOPICS.HandRaised,
    LIVEKIT_REACTION_TOPIC,
    LIVEKIT_WHITEBOARD_SYNC_REQ_TOPIC,
    LIVEKIT_TRANSCRIPTION_TOPIC,
  ]);
  private readonly registeredByteTopics = new Set<string>([
    LIVEKIT_CANONICAL_TOPICS.Chat,
    LIVEKIT_CANONICAL_TOPICS.Whiteboard,
    LIVEKIT_VISION_ATTACHMENT_TOPIC,
  ]);
  /** Per-topic and per-RPC protocol telemetry tracker for this room controller. */
  public readonly Telemetry = new LiveKitRoomTelemetryTracker();
  private readonly textDecoder = new TextDecoder();
  private readonly textEncoder = new TextEncoder();

  /**
   * Per-identity epoch-ms of the last moment a participant's raw `isSpeaking` was true. Used to DEBOUNCE the
   * speaking indicator: `livekit-client`'s `isSpeaking` flickers off during the natural micro-pauses of speech,
   * which made the tile ring + active-speaker name flash on/off mid-sentence. We HOLD the "speaking" state for
   * {@link LiveKitRoomController.SPEAKING_HOLD_MS} after the flag drops so it reads as one continuous turn.
   */
  private readonly speakingLastTrueMs = new Map<string, number>();

  /** Pending timer that re-evaluates state when a speaking-hold window expires (so the ring clears cleanly). */
  private speakingHoldTimer: ReturnType<typeof setTimeout> | null = null;

  /** How long the "speaking" indicator persists after `isSpeaking` goes false — long enough to bridge a breath/pause mid-turn. */
  private static readonly SPEAKING_HOLD_MS = 1500;

  /**
   * The room's cancelable event bus (Before-events + notifications). Subscribe with `Events.On(...)`;
   * the Angular layer re-surfaces these as `@Output()` emitters. See {@link LiveKitRoomEventBus}.
   */
  public readonly Events: LiveKitRoomEventBus;

  constructor(options: LiveKitRoomControllerOptions = {}) {
    this.roomFactory = options.RoomFactory ?? DefaultRoomFactory;
    this.roleResolver = options.RoleResolver ?? DefaultRoleResolver;
    this.Events = options.EventBus ?? new LiveKitRoomEventBus();
    this.rnnoiseWorkletFactory = options.RnnoiseWorkletFactory;
    this.mediaDevicesOverride = options.MediaDevices;
    this.screenShare = new LiveKitScreenShare(options.RequestScreenShare ?? RequestDisplayCapture, () => this.onScreenShareEnded());
    this.mutedSpeechDetector = new MutedSpeechDetector({
      OnMutedSpeechChange: (speaking, rms) => {
        this.mutedSpeechDetected = speaking;
        this.patchState({ MutedSpeechDetected: speaking });
        this.Events.Emit('mutedSpeechDetected', { Speaking: speaking, Rms: rms });
      },
    });
    this.stateSubject = new BehaviorSubject<LiveKitRoomState>(this.initialState());
  }

  // ── Observable surface ────────────────────────────────────────────────────────────

  /** The normalized room-state snapshot. Emits the current value on subscribe, then on every change. */
  public get State$(): Observable<LiveKitRoomState> {
    return this.stateSubject.asObservable();
  }

  /** The current room-state snapshot (synchronous). */
  public get State(): LiveKitRoomState {
    return this.stateSubject.value;
  }

  /** Stream of inbound completed text streams across registered topics. */
  public get TextStreams$(): Observable<LiveKitTextStreamEvent> {
    return this.textStreamsSubject.asObservable();
  }

  /** Stream of inbound completed byte streams across registered topics. */
  public get ByteStreams$(): Observable<LiveKitByteStreamEvent> {
    return this.byteStreamsSubject.asObservable();
  }

  /** Stream of live speech-to-text caption segments emitted on `lk.transcription`. */
  public get Captions$(): Observable<LiveKitCaptionSegment> {
    return this.captionsSubject.asObservable();
  }

  /** Stream of floating emoji reaction bursts received on `mj.reaction`. */
  public get Reactions$(): Observable<LiveKitReactionMessage> {
    return this.reactionsSubject.asObservable();
  }

  /** Returns a cloned snapshot of accumulated per-topic data/stream/error and RPC counters. */
  public GetTelemetrySnapshot(): LiveKitRoomTelemetrySnapshot {
    return this.Telemetry.GetSnapshot();
  }

  /**
   * Samples live WebRTC peer-connection and track statistics to compute RTT, packet loss %,
   * jitter, inbound/outbound bitrates, negotiated codecs, and Direct vs. Relay ICE transport mode.
   */
  public async GetConnectionStats(): Promise<LiveKitConnectionStats> {
    if (!this.room) {
      return CreateEmptyConnectionStats('unknown');
    }
    const reports = await collectRoomRtcStatsReports(this.room);
    const localQuality = this.stateSubject.value.Local?.ConnectionQuality ?? 'unknown';
    const parsed = ParseRtcStatsReports(reports, this.lastStatsCursor, localQuality);
    this.lastStatsCursor = parsed.Cursor;
    return parsed.Stats;
  }

  /** Evaluates a local microphone RMS energy reading (`0..1`) for muted-speech alerting. */
  public EvaluateMutedSpeechRms(rms: number): boolean {
    return this.mutedSpeechDetector.EvaluateRms(rms);
  }

  /** Clears the active muted-speech alert banner if currently displayed. */
  public DismissMutedSpeechAlert(): void {
    this.mutedSpeechDetector.ResetAlert();
  }

  /** Triggers an immediate device hot-swap check against available media devices. */
  public async HandleDeviceChange(): Promise<void> {
    if (this.hotSwapMonitor) {
      await this.hotSwapMonitor.HandleDeviceChange();
    }
  }

  /** The current connection status (synchronous convenience). */
  public get Status(): LiveKitConnectionStatus {
    return this.stateSubject.value.Status;
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────────────

  /**
   * Connects to a LiveKit room and brings the local participant online with the requested media.
   *
   * Only the connection can fail the join: then it rejects, the status is `'error'` and a `connect` error is emitted.
   * The microphone and camera are turned on once connected, each on its own; one that fails (the browser refused it,
   * or it is in use) is left off and reported as a `device` error, and the join goes on, so the user is in the room
   * and can turn it on again. If the user leaves while a device starts (the browser's permission prompt can stay open
   * a while), no other device starts and no `connected` is emitted.
   *
   * @param serverUrl The LiveKit server URL (e.g. `wss://livekit.myorg.com`).
   * @param token The signed access token authorizing this participant to join a specific room.
   * @param options Initial media + display-name options.
   */
  public async Connect(serverUrl: string, token: string, options: LiveKitRoomConnectOptions = {}): Promise<void> {
    const before = this.Events.Emit('beforeConnect', { ServerUrl: serverUrl, Options: options, Cancel: false });
    if (before.Cancel) {
      return;
    }
    if (this.room) {
      await this.Disconnect(false);
    }
    const room = this.roomFactory(this.buildRoomOptions(before.Options));
    this.room = room;
    this.connectingRoom = room;
    this.connectedServerUrl = before.ServerUrl;
    this.hasKrispLicenseOverride = before.Options.HasKrispLicense;
    this.lastStatsCursor = undefined;
    this.e2eeEnabled = before.Options.E2EE != null;
    this.wireRoomEvents(room);
    this.patchState({ Status: 'connecting', DisconnectReason: undefined, E2EEEnabled: this.e2eeEnabled });

    try {
      await this.enableE2EEIfRequested(room, before.Options);
      if (this.room !== room) {
        return;
      }
      await room.connect(serverUrl, token, { autoSubscribe: true });
      if (this.connectingRoom === room) {
        this.connectingRoom = null;
      }
      if (this.room !== room) {
        await room.disconnect().catch(() => undefined);
        return;
      }
      if (before.Options.DisplayName) {
        await room.localParticipant.setName(before.Options.DisplayName);
        if (this.room !== room) {
          return;
        }
      }
    } catch (err) {
      const isCurrent = this.room === room;
      if (this.connectingRoom === room) {
        this.connectingRoom = null;
      }
      if (isCurrent) {
        this.room = null;
        this.emitError('connect', 'Failed to connect to the room.', toErrorCause(err));
        this.patchState({ Status: 'error' });
      }
      throw err;
    }
    await this.applyInitialMedia(room, before.Options);
    if (this.room !== room) {
      return;
    }
    if (before.Options.SpeakerDeviceId) {
      await this.SwitchDevice('audiooutput', before.Options.SpeakerDeviceId);
      if (this.room !== room) {
        return;
      }
    }
    await this.applyInitialEffects(before.Options);
    if (this.room !== room) {
      return;
    }
    await this.startDeviceHotSwapMonitor(room);
    if (this.room !== room) {
      return;
    }
    this.syncMutedSpeechMonitor();
    this.rebuildState();
    this.Telemetry.RecordConnected();
    this.Events.Emit('connected', { State: this.stateSubject.value });
  }

  /**
   * Disconnects from the room and releases all resources. Safe to call when not connected.
   *
   * @param userInitiated Whether the user requested the leave (raises a cancelable `beforeDisconnect`).
   *   Internal reconnect cycles pass `false` to skip the veto hook. Defaults to `true`.
   * @returns `true` if the disconnect proceeded, `false` if a `beforeDisconnect` handler canceled it.
   */
  public async Disconnect(userInitiated = true): Promise<boolean> {
    if (userInitiated) {
      const before = this.Events.Emit('beforeDisconnect', { UserInitiated: true, Cancel: false });
      if (before.Cancel) {
        return false;
      }
    }
    const room = this.room;
    const wasConnecting = this.connectingRoom === room;
    this.connectingRoom = null;
    this.room = null;
    if (room) {
      this.disconnectingRoom = wasConnecting && !userInitiated ? null : room;
    }
    this.stopDeviceHotSwapMonitor();
    this.mutedSpeechDetector.Dispose();
    this.lastStatsCursor = undefined;
    this.resetEffectState();
    await this.screenShare.Stop(null);
    if (room) {
      try {
        await room.disconnect();
      } catch (err) {
        this.emitError('disconnect', 'Error while disconnecting.', toErrorCause(err));
      } finally {
        this.finishDisconnecting(room, userInitiated);
      }
    }
    if (this.room === null) {
      this.patchState({ ...this.initialState(), Status: 'disconnected' });
    }
    return true;
  }

  /** Ends the wait for `room`'s own disconnect event, and raises `disconnected` for a user's leave it did not report. */
  private finishDisconnecting(room: ILiveKitRoomSdk, userInitiated: boolean): void {
    if (this.disconnectingRoom !== room) {
      return;
    }
    if (userInitiated && this.room === null) {
      this.handleDisconnected(DisconnectReason.CLIENT_INITIATED, room);
    }
    this.disconnectingRoom = null;
  }

  /** Resets per-room effect, moderation, and E2EE tracking fields to defaults. */
  private resetEffectState(): void {
    this.noiseFilterEnabled = false;
    this.noiseFilterBackend = 'none';
    this.mutedSpeechDetected = false;
    this.backgroundEffect = { Kind: 'none' };
    this.e2eeEnabled = false;
    this.connectedServerUrl = undefined;
    this.hasKrispLicenseOverride = undefined;
    this.hostSpotlightIdentity = null;
    this.sharePolicy = 'Everyone';
    this.allowAnnotations = true;
    this.raisedHands = [];
    this.lastSpokeAtByIdentity.clear();
  }

  /** Disposes the controller, tears down the connection, and clears all subscribers. */
  public Dispose(): void {
    void this.Disconnect(false);
    if (this.speakingHoldTimer) {
      clearTimeout(this.speakingHoldTimer);
      this.speakingHoldTimer = null;
    }
    this.speakingLastTrueMs.clear();
    this.rpcHandlers.clear();
    this.stateSubject.complete();
    this.textStreamsSubject.complete();
    this.byteStreamsSubject.complete();
    this.captionsSubject.complete();
    this.reactionsSubject.complete();
    this.Events.Clear();
  }

  // ── Local media controls ──────────────────────────────────────────────────────────

  /** Enables or disables the local microphone. */
  public async SetMicrophoneEnabled(enabled: boolean): Promise<void> {
    await this.toggleLocalMedia('microphone', enabled);
  }

  /** Enables or disables the local camera. */
  public async SetCameraEnabled(enabled: boolean): Promise<void> {
    await this.toggleLocalMedia('camera', enabled);
  }

  /**
   * Starts or stops local screen sharing, through `/media` display capture published as this participant's screen
   * share (capped at 1080p and 30 fps, as LiveKit's own capture is). `request` is the kind of surface the browser's
   * picker offers first (Chromium reads it; the user can still pick another kind), or the share's options: one panel
   * of the page to share alone (`Panel`, Chrome and Edge), with its name (`PanelLabel`). A picker the user closes
   * shares nothing and is no error; a share the browser refuses is a `device` error.
   */
  public async SetScreenShareEnabled(enabled: boolean, request?: DisplayCaptureSurface | DisplayCaptureOptions): Promise<void> {
    await this.toggleLocalMedia('screen', enabled, request);
  }

  /** Toggles the microphone and returns the new state. */
  public async ToggleMicrophone(): Promise<boolean> {
    const next = !this.stateSubject.value.LocalMedia.MicrophoneEnabled;
    await this.SetMicrophoneEnabled(next);
    return next;
  }

  /** Toggles the camera and returns the new state. */
  public async ToggleCamera(): Promise<boolean> {
    const next = !this.stateSubject.value.LocalMedia.CameraEnabled;
    await this.SetCameraEnabled(next);
    return next;
  }

  /** Toggles screen sharing and returns the new state. */
  public async ToggleScreenShare(): Promise<boolean> {
    const next = !this.stateSubject.value.LocalMedia.ScreenShareEnabled;
    await this.SetScreenShareEnabled(next);
    return next;
  }

  /**
   * Shares something else: stops the current share, then asks the browser's picker again, with `request` as for
   * {@link SetScreenShareEnabled}. Others see the share end and start again; a user who cancels the picker is left not
   * sharing. With no share running, it just starts one.
   */
  public async ChangeScreenShare(request?: DisplayCaptureSurface | DisplayCaptureOptions): Promise<void> {
    if (this.stateSubject.value.LocalMedia.ScreenShareEnabled) {
      await this.SetScreenShareEnabled(false);
    }
    await this.SetScreenShareEnabled(true, request);
  }

  // ── Data channel ────────────────────────────────────────────────────────────────

  /**
   * Broadcasts a Host Spotlight update over canonical `mj.roomState` and updates local state immediately.
   * Pass `null` to clear Host Spotlight.
   */
  public async SetHostSpotlight(identity: string | null): Promise<boolean> {
    const normalized = typeof identity === 'string' && identity.trim().length > 0 ? identity.trim() : null;
    this.hostSpotlightIdentity = normalized;
    this.patchState({ HostSpotlightIdentity: normalized });
    return this.broadcastRoomState();
  }

  /**
   * Sets the room's screen-share policy (`'Everyone'`, `'HostOnly'`, or `'Disabled'`), revokes any
   * disallowed local share, and broadcasts over `mj.roomState`.
   */
  public async SetSharePolicy(policy: LiveKitSharePolicy): Promise<boolean> {
    this.sharePolicy = policy;
    this.patchState({ SharePolicy: policy });
    await this.revokeDisallowedScreenShare();
    return this.broadcastRoomState();
  }

  /**
   * Sets whether participants may draw annotations on screen shares and broadcasts over `mj.roomState` and `mj.annotate`.
   */
  public async SetAllowAnnotations(allow: boolean): Promise<boolean> {
    this.allowAnnotations = allow;
    this.patchState({ AllowAnnotations: allow });
    const stateSent = await this.broadcastRoomState();
    const annotateSent = await this.SendAnnotation({
      Version: 1,
      Action: 'lock',
      SenderIdentity: this.room?.localParticipant?.identity,
      AllowAnnotations: allow,
      UpdatedAt: Date.now(),
    });
    return stateSent || annotateSent;
  }

  /**
   * Publishes a canonical `mj.annotate` packet over the room data channel.
   */
  public async SendAnnotation(message: LiveKitAnnotateMessage): Promise<boolean> {
    if (!this.room) {
      return false;
    }
    if (!this.allowAnnotations && message.Action !== 'lock' && message.Action !== 'clear-all') {
      const localRole = this.room.localParticipant ? this.roleResolver(this.room.localParticipant) : 'participant';
      if (localRole !== 'host') {
        return false;
      }
    }
    const payload = SerializeAnnotateMessage({
      ...message,
      SenderIdentity: message.SenderIdentity ?? this.room.localParticipant?.identity,
    });
    return this.SendData(payload, LIVEKIT_ANNOTATE_TOPIC);
  }

  /** Raises the local participant's hand with an explicit FIFO timestamp on `mj.handRaised`. */
  public async RaiseHand(): Promise<boolean> {
    if (!this.room?.localParticipant) {
      return false;
    }
    const localIdentity = this.room.localParticipant.identity;
    const localName = this.room.localParticipant.name ?? localIdentity;
    const now = Date.now();
    const msg = SerializeHandRaiseMessage({
      Action: 'raise',
      TargetIdentity: localIdentity,
      RaisedAt: now,
      DisplayName: localName,
    });
    this.applyInboundHandRaise(msg, localIdentity, localName, false);
    return this.SendData(msg, LIVEKIT_CANONICAL_TOPICS.HandRaised);
  }

  /** Lowers the local hand or, when called by a host, lowers `targetIdentity`. */
  public async LowerHand(targetIdentity?: string): Promise<boolean> {
    if (!this.room?.localParticipant) {
      return false;
    }
    const localIdentity = this.room.localParticipant.identity;
    const localName = this.room.localParticipant.name ?? localIdentity;
    const localIsHost = this.roleResolver(this.room.localParticipant) === 'host';
    const target = targetIdentity?.trim() || localIdentity;
    if (target !== localIdentity && !localIsHost) {
      return false;
    }
    const msg = SerializeHandRaiseMessage({
      Action: 'lower',
      TargetIdentity: target,
    });
    this.applyInboundHandRaise(msg, localIdentity, localName, localIsHost);
    return this.SendData(msg, LIVEKIT_CANONICAL_TOPICS.HandRaised);
  }

  /** Host-only action clearing all raised hands in the FIFO queue. */
  public async LowerAllHands(): Promise<boolean> {
    if (!this.room?.localParticipant) {
      return false;
    }
    const localIdentity = this.room.localParticipant.identity;
    const localName = this.room.localParticipant.name ?? localIdentity;
    if (this.roleResolver(this.room.localParticipant) !== 'host') {
      return false;
    }
    const msg = SerializeHandRaiseMessage({ Action: 'lower-all' });
    this.applyInboundHandRaise(msg, localIdentity, localName, true);
    return this.SendData(msg, LIVEKIT_CANONICAL_TOPICS.HandRaised);
  }

  /** Broadcasts an emoji reaction burst on `mj.reaction` and surfaces it locally immediately. */
  public async SendReaction(emoji: string, targetMessageId?: string): Promise<boolean> {
    const trimmed = emoji.trim();
    if (!this.room?.localParticipant || !trimmed) {
      return false;
    }
    const localIdentity = this.room.localParticipant.identity;
    const localName = this.room.localParticipant.name ?? localIdentity;
    const now = Date.now();
    const eventId = `${localIdentity}-${now}-${Math.random().toString(36).slice(2, 8)}`;
    const reaction: LiveKitReactionMessage = {
      Kind: 'mj.reaction',
      Emoji: trimmed,
      EventId: eventId,
      SenderIdentity: localIdentity,
      SenderDisplayName: localName,
      ...(targetMessageId?.trim() ? { TargetMessageId: targetMessageId.trim() } : {}),
      SentAt: now,
    };
    this.reactionsSubject.next(reaction);
    this.Events.Emit('reactionReceived', reaction);
    return this.SendData(SerializeReactionMessage(reaction), LIVEKIT_REACTION_TOPIC);
  }

  /** Publishes a full chunk-free whiteboard snapshot over canonical `mj.whiteboard` Text Streams. */
  public async SendWhiteboardSnapshot(snapshotJson: string): Promise<boolean> {
    return this.SendText(snapshotJson, {
      Topic: LIVEKIT_CANONICAL_TOPICS.Whiteboard,
    });
  }

  /** Requests the latest whiteboard snapshot over `mj.whiteboard.syncReq` for late joiners. */
  public async RequestWhiteboardSync(): Promise<boolean> {
    if (!this.room?.localParticipant) {
      return false;
    }
    const payload = JSON.stringify({
      Kind: LIVEKIT_WHITEBOARD_SYNC_REQ_TOPIC,
      RequesterIdentity: this.room.localParticipant.identity,
      RequestedAt: Date.now(),
    });
    return this.SendText(payload, {
      Topic: LIVEKIT_WHITEBOARD_SYNC_REQ_TOPIC,
    });
  }

  /** Sends an ephemeral image/document attachment over `mj.vision.attachment` byte streams. */
  public async SendVisionAttachment(file: File | Blob | Uint8Array, options: LiveKitSendFileOptions = {}): Promise<boolean> {
    return this.SendFile(file, {
      ...options,
      Topic: LIVEKIT_VISION_ATTACHMENT_TOPIC,
    });
  }

  private async broadcastRoomState(): Promise<boolean> {
    if (!this.room) {
      return false;
    }
    const payload = SerializeRoomStateMessage({
      Version: 1,
      SpotlightIdentity: this.hostSpotlightIdentity,
      SharePolicy: this.sharePolicy,
      AllowAnnotations: this.allowAnnotations,
      UpdatedByIdentity: this.room.localParticipant?.identity,
      UpdatedAt: Date.now(),
    });
    return this.SendData(payload, LIVEKIT_ROOM_STATE_TOPIC);
  }

  /**
   * Sends a text message on the LiveKit data channel (reliable publish to all participants).
   *
   * @param text The message text.
   * @param topic Optional topic to publish under (for routing on the receiving side).
   * @returns `true` once LiveKit sent the message (while LiveKit reconnects, it holds the message and sends it when the
   *   session resumes); `false` when it was not sent: no room, a `beforeSendData` handler canceled it, or the publish
   *   failed, which is also raised as an `error` of kind `data`.
   */
  public async SendData(text: string, topic?: string): Promise<boolean> {
    if (!this.room) {
      return false;
    }
    const before = this.Events.Emit('beforeSendData', { Text: text, Topic: topic, Cancel: false });
    if (before.Cancel) {
      return false;
    }
    try {
      const payload = this.textEncoder.encode(before.Text);
      await this.room.localParticipant.publishData(payload, { reliable: true, topic: before.Topic });
      this.Telemetry.RecordDataSent(before.Topic, payload.byteLength);
      return true;
    } catch (err) {
      this.Telemetry.RecordSendError(before.Topic);
      this.emitError('data', 'Failed to send data message.', toErrorCause(err));
      return false;
    }
  }

  /**
   * Publishes a one-shot text stream via LiveKit `sendText`. Resolves `false` when disconnected,
   * canceled by `beforeSendText`, or when sending throws.
   */
  public async SendText(text: string, options: LiveKitSendTextOptions = {}): Promise<boolean> {
    if (!this.room) {
      return false;
    }
    const before = this.Events.Emit('beforeSendText', {
      Text: text,
      Topic: options.Topic,
      DestinationIdentities: options.DestinationIdentities,
      Cancel: false,
    });
    if (before.Cancel) {
      return false;
    }
    try {
      const bytes = this.textEncoder.encode(before.Text).byteLength;
      await this.room.localParticipant.sendText(before.Text, {
        topic: before.Topic,
        destinationIdentities: before.DestinationIdentities,
        attributes: options.Attributes,
      });
      this.Telemetry.RecordTextSent(before.Topic, bytes);
      return true;
    } catch (err) {
      this.Telemetry.RecordSendError(before.Topic);
      this.emitError('data', 'Failed to send text stream.', toErrorCause(err));
      return false;
    }
  }

  /**
   * Opens an incremental text stream writer via LiveKit `streamText`. Returns `null` when disconnected,
   * canceled by `beforeSendText`, or when opening the stream fails.
   */
  public async StreamText(options: LiveKitStreamTextOptions = {}): Promise<LiveKitTextStreamHandle | null> {
    if (!this.room) {
      return null;
    }
    const before = this.Events.Emit('beforeSendText', {
      Text: '',
      Topic: options.Topic,
      DestinationIdentities: options.DestinationIdentities,
      Cancel: false,
    });
    if (before.Cancel) {
      return null;
    }
    try {
      const writer = await this.room.localParticipant.streamText({
        topic: before.Topic,
        destinationIdentities: before.DestinationIdentities,
        attributes: options.Attributes,
        streamId: options.StreamId,
        totalSize: options.TotalSize,
      });
      const resolvedTopic = writer.info?.topic ?? before.Topic ?? '';
      const streamId = writer.info?.id ?? options.StreamId ?? '';
      let streamedBytes = 0;
      return {
        StreamId: streamId,
        Topic: resolvedTopic,
        Write: async (chunk: string): Promise<void> => {
          streamedBytes += this.textEncoder.encode(chunk).byteLength;
          await writer.write(chunk);
        },
        Close: async (): Promise<void> => {
          await writer.close();
          this.Telemetry.RecordTextSent(resolvedTopic || undefined, streamedBytes);
        },
      };
    } catch (err) {
      this.Telemetry.RecordSendError(before.Topic);
      this.emitError('data', 'Failed to open text stream.', toErrorCause(err));
      return null;
    }
  }

  /**
   * Uploads a file or binary payload over LiveKit's byte stream API (`sendFile`). Resolves `false` when
   * disconnected, canceled by `beforeSendFile`, or when the upload fails.
   */
  public async SendFile(file: File | Blob | Uint8Array, options: LiveKitSendFileOptions = {}): Promise<boolean> {
    if (!this.room) {
      return false;
    }
    const fileName = readUploadFileName(file, options.FileName);
    const mimeType = readUploadMimeType(file, options.MimeType);
    const size = file instanceof Uint8Array ? file.byteLength : file.size;
    const before = this.Events.Emit('beforeSendFile', {
      FileName: fileName,
      MimeType: mimeType,
      Size: size,
      Topic: options.Topic,
      DestinationIdentities: options.DestinationIdentities,
      Cancel: false,
    });
    if (before.Cancel) {
      return false;
    }
    try {
      const upload = coerceUploadFile(file, before.FileName, before.MimeType);
      await this.room.localParticipant.sendFile(upload, {
        topic: before.Topic,
        mimeType: before.MimeType,
        destinationIdentities: before.DestinationIdentities,
        onProgress: options.OnProgress,
      });
      this.Telemetry.RecordFileSent(before.Topic, size);
      return true;
    } catch (err) {
      this.Telemetry.RecordSendError(before.Topic);
      this.emitError('data', 'Failed to send file.', toErrorCause(err));
      return false;
    }
  }

  /**
   * Registers an RPC method handler on the room. When connected, binds immediately to `room.registerRpcMethod`;
   * handlers registered before `Connect` are automatically wired once the room is created.
   */
  public RegisterRpcMethod(method: string, handler: LiveKitRpcHandler): () => void {
    this.rpcHandlers.set(method, handler);
    if (this.room && typeof this.room.registerRpcMethod === 'function') {
      this.bindRpcMethod(this.room, method, handler);
    }
    return () => {
      if (this.rpcHandlers.get(method) === handler) {
        this.UnregisterRpcMethod(method);
      }
    };
  }

  /** Unregisters a previously registered RPC method handler from both the controller and live room. */
  public UnregisterRpcMethod(method: string): void {
    this.rpcHandlers.delete(method);
    if (this.room && typeof this.room.unregisterRpcMethod === 'function') {
      try {
        this.room.unregisterRpcMethod(method);
      } catch {
        // Ignore duplicate/missing unregister calls on room teardown.
      }
    }
  }

  /**
   * Invokes a remote participant's RPC method through `room.localParticipant.performRpc`.
   * Throws when disconnected, canceled by `beforePerformRpc`, or when the remote handler errors/times out.
   */
  public async PerformRpc(options: LiveKitPerformRpcOptions): Promise<string> {
    if (!this.room) {
      throw new Error('Cannot perform RPC when not connected to a room.');
    }
    const before = this.Events.Emit('beforePerformRpc', {
      DestinationIdentity: options.DestinationIdentity,
      Method: options.Method,
      Payload: options.Payload,
      ResponseTimeoutMs: options.ResponseTimeoutMs,
      Cancel: false,
    });
    if (before.Cancel) {
      throw new Error(`RPC invocation for method "${before.Method}" canceled by beforePerformRpc hook.`);
    }
    const startedAt = Date.now();
    try {
      const response = await this.room.localParticipant.performRpc({
        destinationIdentity: before.DestinationIdentity,
        method: before.Method,
        payload: before.Payload,
        responseTimeout: before.ResponseTimeoutMs,
      });
      this.Telemetry.RecordRpcCall(before.Method, 'success', Date.now() - startedAt);
      return response;
    } catch (err) {
      const outcome = isRpcTimeoutError(toErrorObject(err)) ? 'timeout' : 'error';
      this.Telemetry.RecordRpcCall(before.Method, outcome, Date.now() - startedAt);
      throw err;
    }
  }

  /** Ensures incoming text streams on `topic` are observed on {@link TextStreams$} and `textStreamReceived`. */
  public RegisterTextStreamTopic(topic: string): void {
    const trimmed = topic.trim();
    if (!trimmed || this.registeredTextTopics.has(trimmed)) {
      return;
    }
    this.registeredTextTopics.add(trimmed);
    if (this.room) {
      this.bindTextStreamTopic(this.room, trimmed);
    }
  }

  /** Ensures incoming byte streams on `topic` are observed on {@link ByteStreams$} and `byteStreamReceived`. */
  public RegisterByteStreamTopic(topic: string): void {
    const trimmed = topic.trim();
    if (!trimmed || this.registeredByteTopics.has(trimmed)) {
      return;
    }
    this.registeredByteTopics.add(trimmed);
    if (this.room) {
      this.bindByteStreamTopic(this.room, trimmed);
    }
  }

  // ── Audio playback / cloud effects ────────────────────────────────────────────────

  /**
   * Resumes audio playback after a browser autoplay block (must be called from a user-gesture handler).
   * Clears {@link LiveKitRoomState.AudioPlaybackBlocked} on success.
   */
  public async StartAudio(): Promise<void> {
    if (!this.room) {
      return;
    }
    try {
      await this.room.startAudio();
      this.patchState({ AudioPlaybackBlocked: !this.room.canPlaybackAudio });
    } catch (err) {
      this.emitError('device', 'Failed to start audio playback.', toErrorCause(err), { Media: 'speaker', Change: 'on' });
    }
  }

  /**
   * Enables/disables microphone noise cancellation with automatic Krisp-to-OSS RNNoise AudioWorklet
   * + WebRTC `noiseSuppression: true` fallback on self-hosted LiveKit deployments.
   *
   * @param enabled Whether the filter should be on.
   * @returns `true` if applied; `false` if no local microphone track exists or application failed.
   */
  public async SetNoiseFilterEnabled(enabled: boolean): Promise<boolean> {
    const track = this.getLocalAudioTrack();
    if (!track) {
      return false;
    }
    const result = await ApplyNoiseFilterWithFallback(track, enabled, {
      ServerUrl: this.connectedServerUrl,
      HasKrispLicense: this.hasKrispLicenseOverride,
      RnnoiseWorkletFactory: this.rnnoiseWorkletFactory,
    });
    if (result.Applied) {
      this.noiseFilterEnabled = enabled;
      this.noiseFilterBackend = result.Backend;
      this.patchState({ NoiseFilterEnabled: enabled, NoiseFilterBackend: result.Backend });
      this.Events.Emit('noiseFilterChanged', {
        Enabled: enabled,
        Backend: result.Backend,
        FallbackReason: result.FallbackReason,
      });
    }
    return result.Applied;
  }

  /**
   * Applies a camera background effect (blur / virtual background), or clears it with `{ Kind: 'none' }`.
   *
   * @param effect The effect to apply.
   * @returns `true` if applied; `false` if the SDK is unavailable or no camera track exists.
   */
  public async SetBackgroundEffect(effect: LiveKitBackgroundEffect): Promise<boolean> {
    const track = this.getLocalVideoTrack();
    if (!track) {
      return false;
    }
    const ok = await ApplyBackgroundEffect(track, effect);
    if (ok) {
      this.backgroundEffect = effect;
      this.patchState({ BackgroundEffect: effect });
      this.Events.Emit('backgroundEffectChanged', { Effect: effect });
    }
    return ok;
  }

  // ── Devices ─────────────────────────────────────────────────────────────────────

  /**
   * Enumerates available media devices of a given kind.
   *
   * @param kind The device kind to enumerate.
   * @returns The available devices.
   */
  public async ListDevices(kind: LiveKitDevice['Kind']): Promise<LiveKitDevice[]> {
    try {
      const devices = await Room.getLocalDevices(kind);
      return devices.map((d) => ({ DeviceId: d.deviceId, Label: d.label, Kind: kind }));
    } catch (err) {
      this.emitError('device', `Failed to enumerate ${kind} devices.`, toErrorCause(err));
      return [];
    }
  }

  /**
   * Returns the `deviceId` of the currently-active device for a given kind, or `null`
   * when no room is connected or the active device is unknown. Used by hosts to
   * pre-select the active device in a device-picker UI.
   *
   * @param kind The device kind to query.
   * @returns The active `deviceId`, or `null` if unavailable.
   */
  public GetActiveDeviceId(kind: LiveKitDevice['Kind']): string | null {
    if (!this.room || typeof this.room.getActiveDevice !== 'function') {
      return null;
    }
    return this.room.getActiveDevice(kind) ?? null;
  }

  /**
   * Switches the active device for a given kind.
   *
   * @param kind The device kind to switch.
   * @param deviceId The `deviceId` to switch to.
   */
  public async SwitchDevice(kind: LiveKitDevice['Kind'], deviceId: string): Promise<void> {
    if (!this.room) {
      return;
    }
    const before = this.Events.Emit('beforeDeviceSwitch', { Kind: kind, DeviceId: deviceId, Cancel: false });
    if (before.Cancel) {
      return;
    }
    try {
      await this.room.switchActiveDevice(kind, before.DeviceId);
    } catch (err) {
      const device: LiveKitErrorDevice = { Media: ToMediaDeviceKind(kind), Change: 'switch' };
      this.emitError('device', `Failed to switch ${kind} device.`, toErrorCause(err), device);
    }
  }

  // ── internals: event wiring ───────────────────────────────────────────────────────

  /** Wires the room's event stream to state rebuilds + transient streams, guarded by room ownership. */
  private wireRoomEvents(room: ILiveKitRoomSdk): void {
    const ifCurrent =
      <Args extends unknown[]>(fn: (...args: Args) => void) =>
      (...args: Args): void => {
        if (this.room !== room) {
          return;
        }
        fn(...args);
      };
    const rebuild = ifCurrent(() => this.rebuildState());
    room
      .on(RoomEvent.Connected, rebuild)
      .on(RoomEvent.ParticipantConnected, ifCurrent((p: RemoteParticipant) => this.handleParticipantJoined(p)))
      .on(RoomEvent.ParticipantDisconnected, ifCurrent((p: RemoteParticipant) => this.handleParticipantLeft(p)))
      .on(RoomEvent.TrackSubscribed, rebuild)
      .on(RoomEvent.TrackUnsubscribed, rebuild)
      .on(RoomEvent.LocalTrackPublished, rebuild)
      .on(RoomEvent.LocalTrackUnpublished, rebuild)
      .on(RoomEvent.TrackMuted, rebuild)
      .on(RoomEvent.TrackUnmuted, rebuild)
      .on(RoomEvent.ConnectionQualityChanged, rebuild)
      .on(RoomEvent.ParticipantAttributesChanged, rebuild)
      .on(RoomEvent.ActiveSpeakersChanged, ifCurrent((speakers: Participant[]) => this.handleActiveSpeakers(speakers)))
      .on(RoomEvent.ConnectionStateChanged, ifCurrent((state: ConnectionState) => this.handleConnectionState(state)))
      .on(
        RoomEvent.Reconnecting,
        ifCurrent(() => {
          this.Telemetry.RecordReconnecting();
          this.patchState({ Status: 'reconnecting' });
          this.Events.Emit('reconnecting', {});
        }),
      )
      .on(
        RoomEvent.Reconnected,
        ifCurrent(() => {
          this.Telemetry.RecordConnected();
          this.rebuildState();
          this.Events.Emit('reconnected', { State: this.stateSubject.value });
        }),
      )
      .on(
        RoomEvent.DataReceived,
        ifCurrent((payload: Uint8Array, participant?: RemoteParticipant, _kind?: DataPacket_Kind, topic?: string) =>
          this.handleData(payload, participant, topic),
        ),
      )
      .on(RoomEvent.Disconnected, (reason?: DisconnectReason) => this.handleDisconnected(reason, room))
      .on(
        RoomEvent.MediaDevicesError,
        ifCurrent((err: Error, kind?: LiveKitDevice['Kind']) =>
          this.emitError('device', err.message, err, kind ? { Media: ToMediaDeviceKind(kind) } : undefined),
        ),
      )
      .on(RoomEvent.AudioPlaybackStatusChanged, ifCurrent(() => this.handleAudioPlayback()));

    for (const topic of this.registeredTextTopics) {
      this.bindTextStreamTopic(room, topic);
    }
    for (const topic of this.registeredByteTopics) {
      this.bindByteStreamTopic(room, topic);
    }
    for (const [method, handler] of this.rpcHandlers) {
      this.bindRpcMethod(room, method, handler);
    }
  }

  private bindTextStreamTopic(room: ILiveKitRoomSdk, topic: string): void {
    if (typeof room.registerTextStreamHandler !== 'function') {
      return;
    }
    if (typeof room.unregisterTextStreamHandler === 'function') {
      try {
        room.unregisterTextStreamHandler(topic);
      } catch {
        // Handler may not yet exist on this Room instance.
      }
    }
    const callback: TextStreamHandler = async (reader, participantInfo) => {
      try {
        const text = await reader.readAll();
        const byteLength = this.textEncoder.encode(text).byteLength;
        const resolvedTopic = reader.info?.topic ?? topic;
        this.Telemetry.RecordTextStreamReceived(resolvedTopic, byteLength);
        const event: LiveKitTextStreamEvent = {
          Topic: resolvedTopic,
          StreamId: reader.info?.id ?? '',
          FromIdentity: participantInfo?.identity,
          FromDisplayName: this.resolveDisplayName(room, participantInfo?.identity),
          Text: text,
          Size: reader.info?.size,
          Attributes: reader.info?.attributes,
          ReceivedAt: Date.now(),
        };
        this.textStreamsSubject.next(event);
        this.Events.Emit('textStreamReceived', event);
        this.processCollaborationTextStream(event);
      } catch (err) {
        this.Telemetry.RecordSendError(topic);
        this.emitError('data', `Failed to read incoming text stream on "${topic}".`, toErrorCause(err));
      }
    };
    room.registerTextStreamHandler(topic, callback);
  }

  private bindByteStreamTopic(room: ILiveKitRoomSdk, topic: string): void {
    if (typeof room.registerByteStreamHandler !== 'function') {
      return;
    }
    if (typeof room.unregisterByteStreamHandler === 'function') {
      try {
        room.unregisterByteStreamHandler(topic);
      } catch {
        // Handler may not yet exist on this Room instance.
      }
    }
    const callback: ByteStreamHandler = async (reader, participantInfo) => {
      try {
        const chunks = await reader.readAll();
        const bytes = concatUint8Arrays(chunks);
        const resolvedTopic = reader.info?.topic ?? topic;
        this.Telemetry.RecordByteStreamReceived(resolvedTopic, bytes.byteLength);
        const event: LiveKitByteStreamEvent = {
          Topic: resolvedTopic,
          StreamId: reader.info?.id ?? '',
          Name: reader.info?.name,
          MimeType: reader.info?.mimeType,
          FromIdentity: participantInfo?.identity,
          FromDisplayName: this.resolveDisplayName(room, participantInfo?.identity),
          Bytes: bytes,
          Size: reader.info?.size,
          Attributes: reader.info?.attributes,
          ReceivedAt: Date.now(),
        };
        this.byteStreamsSubject.next(event);
        this.Events.Emit('byteStreamReceived', event);
      } catch (err) {
        this.Telemetry.RecordSendError(topic);
        this.emitError('data', `Failed to read incoming byte stream on "${topic}".`, toErrorCause(err));
      }
    };
    room.registerByteStreamHandler(topic, callback);
  }

  private bindRpcMethod(room: ILiveKitRoomSdk, method: string, handler: LiveKitRpcHandler): void {
    if (typeof room.registerRpcMethod !== 'function') {
      return;
    }
    if (typeof room.unregisterRpcMethod === 'function') {
      try {
        room.unregisterRpcMethod(method);
      } catch {
        // Handler may not yet exist on this Room instance.
      }
    }
    room.registerRpcMethod(method, async (data: RpcInvocationData): Promise<string> => {
      const startedAt = Date.now();
      try {
        const result = await handler({
          RequestId: data.requestId,
          CallerIdentity: data.callerIdentity,
          Method: method,
          Payload: data.payload,
          ResponseTimeoutMs: data.responseTimeout,
        });
        this.Telemetry.RecordRpcCall(method, 'success', Date.now() - startedAt);
        return result;
      } catch (err) {
        this.Telemetry.RecordRpcCall(method, isRpcTimeoutError(toErrorObject(err)) ? 'timeout' : 'error', Date.now() - startedAt);
        throw err;
      }
    });
  }

  private resolveDisplayName(room: ILiveKitRoomSdk, identity: string | undefined): string | undefined {
    if (!identity) {
      return undefined;
    }
    const remote = room.remoteParticipants?.get?.(identity);
    if (remote) {
      return remote.name ?? remote.identity;
    }
    if (room.localParticipant?.identity === identity) {
      return room.localParticipant.name ?? room.localParticipant.identity;
    }
    return identity;
  }

  /** Reflects browser autoplay-policy changes into state + the `audioPlaybackChanged` event. */
  private handleAudioPlayback(): void {
    const canPlayback = this.room?.canPlaybackAudio ?? true;
    this.patchState({ AudioPlaybackBlocked: !canPlayback });
    this.Events.Emit('audioPlaybackChanged', { CanPlayback: canPlayback });
  }

  /** Returns the local microphone track (for processors), or null. */
  private getLocalAudioTrack(): LocalAudioTrack | null {
    const pub = this.room?.localParticipant.getTrackPublication(Track.Source.Microphone);
    return (pub?.audioTrack as LocalAudioTrack | undefined) ?? null;
  }

  /** Returns the local camera track (for processors), or null. */
  private getLocalVideoTrack(): LocalVideoTrack | null {
    const pub = this.room?.localParticipant.getTrackPublication(Track.Source.Camera);
    return (pub?.videoTrack as LocalVideoTrack | undefined) ?? null;
  }

  /** Handles a participant joining — emits `participantJoined` then rebuilds. */
  private handleParticipantJoined(participant: RemoteParticipant): void {
    this.Events.Emit('participantJoined', { Participant: this.buildView(participant) });
    this.rebuildState();
  }

  /** Handles a participant leaving — emits `participantLeft` then rebuilds. */
  private handleParticipantLeft(participant: RemoteParticipant): void {
    this.Events.Emit('participantLeft', { Identity: participant.identity, Participant: this.buildView(participant) });
    this.rebuildState();
  }

  /** Handles the `ActiveSpeakersChanged` event — updates the active-speaker identity list. */
  private handleActiveSpeakers(speakers: Participant[]): void {
    const now = Date.now();
    const identities = speakers.map((s) => s.identity);
    for (const id of identities) {
      this.lastSpokeAtByIdentity.set(id, now);
    }
    const views = speakers.map((s) => this.buildView(s));
    this.patchState({
      ActiveSpeakerIdentities: identities,
      LastSpokeAtByIdentity: Object.fromEntries(this.lastSpokeAtByIdentity),
    });
    this.rebuildState();
    this.Events.Emit('activeSpeakersChanged', { Identities: identities, Speakers: views });
  }

  /** Handles connection-state transitions, mapping to the normalized status. */
  private handleConnectionState(state: ConnectionState): void {
    if (this.connectingRoom && this.connectingRoom === this.room && state === ConnectionState.Disconnected) {
      return;
    }
    this.patchState({ Status: this.mapConnectionStatus(state) });
  }

  /** Handles an inbound data-channel message. */
  private handleData(payload: Uint8Array, participant: RemoteParticipant | undefined, topic: string | undefined): void {
    let text = '';
    try {
      text = this.textDecoder.decode(payload);
    } catch {
      text = '';
    }
    this.Telemetry.RecordDataReceived(topic, payload.byteLength);
    if (IsRoomStateTopic(topic)) {
      const parsed = ParseRoomStateMessage(text);
      if (parsed) {
        this.applyInboundRoomState(parsed);
      }
    } else if (IsAnnotateTopic(topic)) {
      const parsed = ParseAnnotateMessage(text);
      if (parsed?.Action === 'lock' && parsed.AllowAnnotations !== undefined) {
        const senderIsHost = participant ? this.roleResolver(participant) === 'host' : false;
        if (senderIsHost) {
          this.allowAnnotations = parsed.AllowAnnotations;
          this.patchState({ AllowAnnotations: parsed.AllowAnnotations });
        }
      }
    } else if (IsHandRaisedTopic(topic) && participant) {
      const senderIsHost = this.roleResolver(participant) === 'host';
      this.applyInboundHandRaise(text, participant.identity, participant.name ?? participant.identity, senderIsHost);
    } else if (IsReactionTopic(topic)) {
      const parsed = ParseReactionMessage(text, participant?.identity, participant?.name ?? participant?.identity);
      if (parsed) {
        this.reactionsSubject.next(parsed);
        this.Events.Emit('reactionReceived', parsed);
      }
    } else if (IsTranscriptionTopic(topic)) {
      const caption = ParseTranscriptionTextStream({
        Text: text,
        FromIdentity: participant?.identity,
        FromDisplayName: participant?.name ?? participant?.identity,
        StreamId: '',
        ReceivedAt: Date.now(),
      });
      if (caption) {
        this.captionsSubject.next(caption);
        this.Events.Emit('captionReceived', caption);
      }
    }
    this.Events.Emit('dataReceived', {
      Text: text,
      Bytes: payload,
      Topic: topic,
      FromIdentity: participant?.identity,
      FromDisplayName: participant?.name ?? participant?.identity,
      ReceivedAt: Date.now(),
    });
  }

  /** Handles a room disconnect — records the reason and resets to disconnected state. */
  private handleDisconnected(reason: DisconnectReason | undefined, room: ILiveKitRoomSdk): void {
    if (this.connectingRoom === room) {
      return;
    }
    const isCurrentRoom = this.room === room;
    const isActiveDisconnect = this.room === null && this.disconnectingRoom === room;
    if (!isCurrentRoom && !isActiveDisconnect) {
      return;
    }
    if (this.disconnectingRoom === room) {
      this.disconnectingRoom = null;
    }
    this.Telemetry.RecordDisconnected();
    if (isCurrentRoom) {
      this.room = null;
    }
    this.stopDeviceHotSwapMonitor();
    this.mutedSpeechDetector.Dispose();
    this.lastStatsCursor = undefined;
    this.resetEffectState();
    const mapped = this.mapDisconnectReason(reason);
    this.patchState({
      ...this.initialState(),
      Status: 'disconnected',
      DisconnectReason: mapped,
    });
    this.Events.Emit('disconnected', { Reason: mapped });
  }

  // ── internals: state building ─────────────────────────────────────────────────────

  /** Rebuilds the full state snapshot from the live room and emits it. */
  private rebuildState(): void {
    const room = this.room;
    if (!room) {
      return;
    }
    const local = room.localParticipant ? this.buildView(room.localParticipant) : undefined;
    const remote = Array.from(room.remoteParticipants.values()).map((p) => this.buildView(p));
    this.syncMutedSpeechMonitor();
    this.patchState({
      Status: this.mapConnectionStatus(room.state),
      RoomName: room.name,
      Local: local,
      Remote: remote,
      LocalMedia: this.readLocalMedia(room),
      AudioPlaybackBlocked: !room.canPlaybackAudio,
      NoiseFilterEnabled: this.noiseFilterEnabled,
      NoiseFilterBackend: this.noiseFilterBackend,
      MutedSpeechDetected: this.mutedSpeechDetected,
      BackgroundEffect: this.backgroundEffect,
      E2EEEnabled: this.e2eeEnabled,
      AgentWatching: agentWatchesIn(room),
      HostSpotlightIdentity: this.hostSpotlightIdentity,
      SharePolicy: this.sharePolicy,
      AllowAnnotations: this.allowAnnotations,
      LastSpokeAtByIdentity: Object.fromEntries(this.lastSpokeAtByIdentity),
      RaisedHands: this.raisedHands,
    });
  }

  private applyInboundHandRaise(
    rawText: string,
    senderIdentity: string,
    senderDisplayName: string | undefined,
    allowHostModeration: boolean,
  ): void {
    const parsed = ParseHandRaiseMessage(rawText);
    if (!parsed) {
      return;
    }
    const next = ApplyHandRaiseAction(this.raisedHands, parsed, senderIdentity, senderDisplayName, allowHostModeration);
    this.raisedHands = next;
    this.patchState({ RaisedHands: next });
    this.Events.Emit('raisedHandsChanged', { RaisedHands: next });
  }

  private processCollaborationTextStream(event: LiveKitTextStreamEvent): void {
    if (IsTranscriptionTopic(event.Topic)) {
      const caption = ParseTranscriptionTextStream(event);
      if (caption) {
        this.captionsSubject.next(caption);
        this.Events.Emit('captionReceived', caption);
      }
      return;
    }
    if (IsHandRaisedTopic(event.Topic) && event.FromIdentity) {
      const sender = this.room?.remoteParticipants?.get?.(event.FromIdentity);
      const isHost = sender ? this.roleResolver(sender) === 'host' : false;
      this.applyInboundHandRaise(event.Text, event.FromIdentity, event.FromDisplayName, isHost);
      return;
    }
    if (IsReactionTopic(event.Topic)) {
      const parsed = ParseReactionMessage(event.Text, event.FromIdentity, event.FromDisplayName);
      if (parsed) {
        this.reactionsSubject.next(parsed);
        this.Events.Emit('reactionReceived', parsed);
      }
    }
  }

  /**
   * Maps a livekit-client participant onto the normalized {@link LiveKitParticipantView}. An agent whose bot says the
   * meeting can't show its avatar carries why ({@link LiveKitParticipantView.AvatarAudioOnly}).
   */
  private buildView(participant: Participant): LiveKitParticipantView {
    const role = this.roleResolver(participant);
    const avatarAudioOnly = role === 'agent' ? ReadAvatarAudioOnly(participant.attributes) : undefined;
    return {
      Identity: participant.identity,
      DisplayName: participant.name && participant.name.length > 0 ? participant.name : participant.identity,
      IsLocal: this.room?.localParticipant === participant,
      Role: role,
      IsSpeaking: this.computeIsSpeaking(participant),
      AudioLevel: participant.audioLevel ?? 0,
      HasAudio: this.hasLiveTrack(participant, Track.Source.Microphone),
      HasVideo: this.hasLiveTrack(participant, Track.Source.Camera),
      IsScreenSharing: this.hasLiveTrack(participant, Track.Source.ScreenShare),
      ConnectionQuality: this.mapConnectionQuality(participant.connectionQuality),
      AgentCanSee: AllowsAgentVision(participant.attributes) && this.room !== null && agentWatchesIn(this.room),
      ...(avatarAudioOnly ? { AvatarAudioOnly: avatarAudioOnly } : {}),
      ...(participant.attributes && Object.keys(participant.attributes).length > 0 ? { Attributes: { ...participant.attributes } } : {}),
      Raw: participant,
    };
  }

  /**
   * Debounced "is speaking": true while the raw flag is set OR within {@link LiveKitRoomController.SPEAKING_HOLD_MS}
   * of the last time it was set. Bridges the micro-pauses that make `livekit-client`'s `isSpeaking` flicker, so
   * the tile ring + active-speaker name stay steady for a whole turn instead of flashing. Schedules a state
   * refresh at the end of the hold so the indicator clears on its own when the participant truly stops.
   */
  private computeIsSpeaking(participant: Participant): boolean {
    const now = Date.now();
    if (participant.isSpeaking) {
      this.speakingLastTrueMs.set(participant.identity, now);
      return true;
    }
    const last = this.speakingLastTrueMs.get(participant.identity);
    if (last != null && now - last < LiveKitRoomController.SPEAKING_HOLD_MS) {
      this.scheduleSpeakingHoldRefresh(last + LiveKitRoomController.SPEAKING_HOLD_MS - now);
      return true;
    }
    return false;
  }

  /** Ensures one pending state rebuild fires when the active speaking-hold window expires (clears a stuck ring). */
  private scheduleSpeakingHoldRefresh(delayMs: number): void {
    if (this.speakingHoldTimer) {
      return; // a refresh is already pending — one is enough
    }
    this.speakingHoldTimer = setTimeout(() => {
      this.speakingHoldTimer = null;
      if (this.room) {
        this.rebuildState();
      }
    }, Math.max(50, delayMs));
  }

  /** Whether the participant has a published, unmuted track for the given source. */
  private hasLiveTrack(participant: Participant, source: Track.Source): boolean {
    const pub = participant.getTrackPublication(source);
    return pub != null && !pub.isMuted;
  }

  /**
   * Reads the local-media toggle state from the room's local participant, with what is shared while sharing: the kind
   * of surface, and a shared panel's name while the published screen track is that panel's.
   */
  private readLocalMedia(room: ILiveKitRoomSdk): LiveKitLocalMediaState {
    const lp = room.localParticipant;
    const screen = lp?.getTrackPublication(Track.Source.ScreenShare)?.track?.mediaStreamTrack;
    const screenAudioPub = lp?.getTrackPublication(Track.Source.ScreenShareAudio);
    const screenAudioEnabled = Boolean(screenAudioPub && !screenAudioPub.isMuted);
    const capture = this.screenShare.Capture;
    const panelLabel = capture && capture.Track === screen ? capture.PanelLabel : undefined;
    const rawHint = screen?.contentHint;
    const contentHint: DisplayCaptureContentHint | undefined =
      rawHint === 'detail' || rawHint === 'motion'
        ? rawHint
        : capture && capture.Track === screen
          ? capture.ContentHint
          : undefined;
    return {
      MicrophoneEnabled: lp ? lp.isMicrophoneEnabled : false,
      CameraEnabled: lp ? lp.isCameraEnabled : false,
      ScreenShareEnabled: lp ? lp.isScreenShareEnabled : false,
      ...(screen ? { ScreenShareSurface: CapturedSurfaceOf(screen) } : {}),
      ...(panelLabel ? { ScreenSharePanelLabel: panelLabel } : {}),
      ...(screenAudioEnabled ? { ScreenShareAudioEnabled: true } : {}),
      ...(contentHint ? { ScreenShareContentHint: contentHint } : {}),
      AgentVisionOn: lp ? AllowsAgentVision(lp.attributes) : false,
    };
  }

  /**
   * Toggles a local-media kind via the local participant, surfacing failures as device errors that name the kind and
   * whether it was being turned on or off. `screenRequest` is what a screen share that starts asks the browser's picker
   * for.
   */
  private async toggleLocalMedia(
    kind: 'microphone' | 'camera' | 'screen',
    enabled: boolean,
    screenRequest?: DisplayCaptureSurface | DisplayCaptureOptions,
  ): Promise<void> {
    if (!this.room) {
      return;
    }
    const before = this.Events.Emit('beforeMediaToggle', { Kind: kind, Enabled: enabled, Cancel: false });
    if (before.Cancel) {
      return;
    }
    const lp = this.room.localParticipant;
    try {
      if (kind === 'microphone') {
        await lp.setMicrophoneEnabled(enabled);
      } else if (kind === 'camera') {
        await lp.setCameraEnabled(enabled);
      } else {
        await this.setScreenShare(lp, enabled, screenRequest);
      }
      this.rebuildState();
      this.Events.Emit('localMediaChanged', this.stateSubject.value.LocalMedia);
    } catch (err) {
      const device: LiveKitErrorDevice = { Media: kind, Change: enabled ? 'on' : 'off' };
      this.emitError('device', `Failed to ${enabled ? 'enable' : 'disable'} ${kind}.`, toErrorCause(err), device);
    }
  }

  /** Starts sharing through `/media` display capture, or stops. A share the browser refuses throws, with its reason. */
  private async setScreenShare(
    lp: ILiveKitLocalParticipant,
    enabled: boolean,
    request?: DisplayCaptureSurface | DisplayCaptureOptions,
  ): Promise<void> {
    if (!enabled) {
      await this.screenShare.Stop(lp);
      return;
    }
    const isHost = this.roleResolver(lp) === 'host';
    if (!CanParticipantShareScreen(this.sharePolicy, isHost)) {
      throw new Error(
        this.sharePolicy === 'Disabled'
          ? 'Screen sharing is disabled in this room.'
          : 'Only the host can share their screen in this room.',
      );
    }
    const outcome = await this.screenShare.Start(lp, request);
    if (outcome.Status === 'failed') {
      throw new Error(outcome.Message);
    }
  }

  /** Revokes an active or in-flight local screen share when the current policy forbids sharing. */
  private async revokeDisallowedScreenShare(): Promise<void> {
    const lp = this.room?.localParticipant;
    if (!lp) {
      return;
    }
    const isHost = this.roleResolver(lp) === 'host';
    if (!CanParticipantShareScreen(this.sharePolicy, isHost) && this.screenShare.IsActiveOrStarting) {
      await this.SetScreenShareEnabled(false);
    }
  }

  /** Applies parsed `mj.roomState` updates and revokes disallowed active or in-flight local shares. */
  private applyInboundRoomState(parsed: ReturnType<typeof ParseRoomStateMessage>): void {
    if (!parsed) {
      return;
    }
    this.hostSpotlightIdentity = parsed.SpotlightIdentity;
    if (parsed.SharePolicy !== undefined) {
      this.sharePolicy = parsed.SharePolicy;
    }
    if (parsed.AllowAnnotations !== undefined) {
      this.allowAnnotations = parsed.AllowAnnotations;
    }
    this.patchState({
      HostSpotlightIdentity: this.hostSpotlightIdentity,
      SharePolicy: this.sharePolicy,
      AllowAnnotations: this.allowAnnotations,
    });
    void this.revokeDisallowedScreenShare();
  }

  /** The browser ended the local share ("Stop sharing", or the shared surface closed): the room stops showing it. */
  private onScreenShareEnded(): void {
    if (!this.room) {
      return;
    }
    this.rebuildState();
    this.Events.Emit('localMediaChanged', this.stateSubject.value.LocalMedia);
  }

  /**
   * Turns on the requested initial media (mic on by default, camera off — voice-first), honoring device ids. Each
   * device is turned on by itself: one that fails is left off and reported, and the other still starts. Neither device
   * starts once the room is no longer active.
   */
  private async applyInitialMedia(room: ILiveKitRoomSdk, options: LiveKitRoomConnectOptions): Promise<void> {
    const lp = room.localParticipant;
    if ((options.EnableMicrophone ?? true) && this.room === room) {
      const device = options.MicrophoneDeviceId ? { deviceId: options.MicrophoneDeviceId } : undefined;
      await this.startInitialDevice('microphone', () => lp.setMicrophoneEnabled(true, device));
    }
    if ((options.EnableCamera ?? false) && this.room === room) {
      const device = options.CameraDeviceId ? { deviceId: options.CameraDeviceId } : undefined;
      await this.startInitialDevice('camera', () => lp.setCameraEnabled(true, device));
    }
  }

  /**
   * Turns on one device while joining. A failure is a `device` error that names the device being turned on, as when
   * the user turns it on later (LiveKit reports it first, as its own `MediaDevicesError`); the device stays off.
   */
  private async startInitialDevice(kind: 'microphone' | 'camera', start: () => Promise<LocalTrackPublication | undefined>): Promise<void> {
    try {
      await start();
    } catch (err) {
      this.emitError('device', `Failed to enable ${kind}.`, toErrorCause(err), { Media: kind, Change: 'on' });
    }
  }

  /** Applies the requested initial cloud effects (noise filter, background) after media is published. */
  private async applyInitialEffects(options: LiveKitRoomConnectOptions): Promise<void> {
    if (options.NoiseFilterEnabled) {
      await this.SetNoiseFilterEnabled(true);
    }
    if (options.BackgroundEffect && options.BackgroundEffect.Kind !== 'none') {
      await this.SetBackgroundEffect(options.BackgroundEffect);
    }
  }

  /** Merges speech defaults and E2EE into the livekit-client room options. */
  private buildRoomOptions(options: LiveKitRoomConnectOptions): RoomOptions {
    const merged: RoomOptions = {
      ...DEFAULT_SPEECH_ROOM_OPTIONS,
      ...options.RoomOptions,
      videoCaptureDefaults: {
        ...(typeof DEFAULT_SPEECH_ROOM_OPTIONS.videoCaptureDefaults === 'object' ? DEFAULT_SPEECH_ROOM_OPTIONS.videoCaptureDefaults : {}),
        ...(typeof options.RoomOptions?.videoCaptureDefaults === 'object' ? options.RoomOptions?.videoCaptureDefaults : {}),
      },
      publishDefaults: {
        ...DEFAULT_SPEECH_ROOM_OPTIONS.publishDefaults,
        ...options.RoomOptions?.publishDefaults,
      },
      audioCaptureDefaults: {
        ...(typeof DEFAULT_SPEECH_ROOM_OPTIONS.audioCaptureDefaults === 'object' ? DEFAULT_SPEECH_ROOM_OPTIONS.audioCaptureDefaults : {}),
        ...(typeof options.RoomOptions?.audioCaptureDefaults === 'object' ? options.RoomOptions?.audioCaptureDefaults : {}),
      },
    };
    this.e2eeKeyProvider = null;
    if (!options.E2EE) {
      return merged;
    }
    this.e2eeKeyProvider = new ExternalE2EEKeyProvider();
    return {
      ...merged,
      e2ee: { keyProvider: this.e2eeKeyProvider, worker: options.E2EE.Worker },
    };
  }

  /** Sets the E2EE key from the passphrase and enables encryption (no-op when not requested). */
  private async enableE2EEIfRequested(room: ILiveKitRoomSdk, options: LiveKitRoomConnectOptions): Promise<void> {
    if (!options.E2EE || !this.e2eeKeyProvider) {
      return;
    }
    await this.e2eeKeyProvider.setKey(options.E2EE.Passphrase);
    await room.setE2EEEnabled(true);
  }

  // ── internals: mapping + emit helpers ──────────────────────────────────────────────

  /** Maps livekit-client `ConnectionState` to the normalized {@link LiveKitConnectionStatus}. */
  private mapConnectionStatus(state: ConnectionState): LiveKitConnectionStatus {
    switch (state) {
      case ConnectionState.Connecting:
        return 'connecting';
      case ConnectionState.Connected:
        return 'connected';
      case ConnectionState.Reconnecting:
      case ConnectionState.SignalReconnecting:
        return 'reconnecting';
      case ConnectionState.Disconnected:
        return 'disconnected';
      default:
        return 'idle';
    }
  }

  /** Maps livekit-client `ConnectionQuality` to the normalized bucket. */
  private mapConnectionQuality(quality: ConnectionQuality): LiveKitParticipantView['ConnectionQuality'] {
    switch (quality) {
      case ConnectionQuality.Excellent:
        return 'excellent';
      case ConnectionQuality.Good:
        return 'good';
      case ConnectionQuality.Poor:
        return 'poor';
      case ConnectionQuality.Lost:
        return 'lost';
      default:
        return 'unknown';
    }
  }

  /** Maps livekit-client `DisconnectReason` to the normalized {@link LiveKitDisconnectReason}. */
  private mapDisconnectReason(reason: DisconnectReason | undefined): LiveKitDisconnectReason {
    switch (reason) {
      case DisconnectReason.CLIENT_INITIATED:
        return 'client-initiated';
      case DisconnectReason.SERVER_SHUTDOWN:
        return 'server-shutdown';
      case DisconnectReason.PARTICIPANT_REMOVED:
        return 'participant-removed';
      case DisconnectReason.ROOM_DELETED:
        return 'room-deleted';
      case DisconnectReason.DUPLICATE_IDENTITY:
        return 'duplicate-identity';
      case DisconnectReason.CONNECTION_TIMEOUT:
        return 'connection-lost';
      default:
        return reason == null ? 'connection-lost' : 'unknown';
    }
  }

  /** Pushes a partial update onto the current state snapshot, emits it, and fires `stateChanged`. */
  private patchState(patch: Partial<LiveKitRoomState>): void {
    const next = { ...this.stateSubject.value, ...patch };
    this.stateSubject.next(next);
    this.Events.Emit('stateChanged', next);
  }

  /** Emits a normalized error via the `error` event; a device error about one device names it (`Device`). */
  private emitError(kind: LiveKitRoomError['Kind'], message: string, cause?: Error | string | object, device?: LiveKitErrorDevice): void {
    this.Events.Emit('error', { Kind: kind, Message: message, Cause: cause, ...(device ? { Device: device } : {}) });
  }

  /**
   * The room state before joining, which a leave or a disconnect merges back over the current state: nobody in the
   * room, the user included, and no room name. It sets every field ({@link LiveKitRoomResetState}), since a field left
   * out would keep its value through the merge.
   */
  private initialState(): LiveKitRoomResetState {
    return {
      Status: 'idle',
      RoomName: undefined,
      Local: undefined,
      Remote: [],
      ActiveSpeakerIdentities: [],
      LocalMedia: { MicrophoneEnabled: false, CameraEnabled: false, ScreenShareEnabled: false },
      AudioPlaybackBlocked: false,
      NoiseFilterEnabled: false,
      NoiseFilterBackend: 'none',
      MutedSpeechDetected: false,
      BackgroundEffect: { Kind: 'none' },
      E2EEEnabled: false,
      AgentWatching: false,
      HostSpotlightIdentity: null,
      SharePolicy: 'Everyone',
      AllowAnnotations: true,
      LastSpokeAtByIdentity: undefined,
      RaisedHands: [],
    };
  }

  private async startDeviceHotSwapMonitor(room: ILiveKitRoomSdk): Promise<void> {
    this.stopDeviceHotSwapMonitor();
    if (this.room !== room) {
      return;
    }
    const monitor = new LiveKitDeviceHotSwapMonitor({
      MediaDevices: this.mediaDevicesOverride,
      GetActiveDeviceId: (kind) => this.GetActiveDeviceId(kind),
      ListDevices: (kind) => this.ListDevices(kind),
      SwitchDevice: (kind, deviceId) => this.SwitchDevice(kind, deviceId),
      OnHotSwap: (event) => {
        this.Events.Emit('deviceHotSwap', event);
      },
      OnError: (message, cause) => {
        this.emitError('device', message, cause);
      },
    });
    this.hotSwapMonitor = monitor;
    await monitor.Start();
    if (this.room !== room || this.hotSwapMonitor !== monitor) {
      monitor.Dispose();
      if (this.hotSwapMonitor === monitor) {
        this.hotSwapMonitor = null;
      }
    }
  }

  private stopDeviceHotSwapMonitor(): void {
    this.hotSwapMonitor?.Dispose();
    this.hotSwapMonitor = null;
  }

  private syncMutedSpeechMonitor(): void {
    const lp = this.room?.localParticipant;
    if (!lp) {
      this.mutedSpeechDetector.SetMuted(false);
      this.mutedSpeechDetector.Detach();
      return;
    }
    const micEnabled = lp.isMicrophoneEnabled;
    this.mutedSpeechDetector.SetMuted(!micEnabled);
    const localAudio = this.getLocalAudioTrack();
    if (localAudio?.mediaStreamTrack) {
      this.mutedSpeechDetector.AttachTrack(localAudio.mediaStreamTrack);
    }
  }
}

/**
 * The state the controller's reset merges over the current one. Every field of {@link LiveKitRoomState} is required
 * here, the optional ones too (`undefined` clears one), so the compiler catches a field the reset leaves out; mapping
 * over the key union rather than `keyof` keeps `undefined` in an optional field's type. `DisconnectReason` is the
 * exception: it must outlast the reset, since during `Disconnect` LiveKit reports the disconnect and its reason first
 * (`handleDisconnected` resets with the reason), and `Disconnect` resets again after it.
 */
type LiveKitRoomResetState = { [K in Exclude<keyof LiveKitRoomState, 'DisconnectReason'>]: LiveKitRoomState[K] };

/** Whether an agent in the room watches the cameras and screens people let it see (its bot's attributes say so). */
function agentWatchesIn(room: ILiveKitRoomSdk): boolean {
  return Array.from(room.remoteParticipants.values()).some((p) => IsAgentWatching(p.attributes));
}

function readUploadFileName(file: File | Blob | Uint8Array, overrideName?: string): string {
  if (overrideName && overrideName.trim().length > 0) {
    return overrideName.trim();
  }
  if (!(file instanceof Uint8Array) && 'name' in file && typeof file.name === 'string' && file.name.trim().length > 0) {
    return file.name;
  }
  return 'attachment.bin';
}

function readUploadMimeType(file: File | Blob | Uint8Array, overrideMime?: string): string {
  if (overrideMime && overrideMime.trim().length > 0) {
    return overrideMime.trim();
  }
  if (!(file instanceof Uint8Array) && file.type && file.type.trim().length > 0) {
    return file.type;
  }
  return 'application/octet-stream';
}

function coerceUploadFile(file: File | Blob | Uint8Array, fileName: string, mimeType: string): File {
  if (typeof File === 'function' && file instanceof File) {
    return file;
  }
  const blobPart: BlobPart = file instanceof Uint8Array ? new Uint8Array(file) : file;
  if (typeof File === 'function') {
    return new File([blobPart], fileName, { type: mimeType });
  }
  // Environments without global File (e.g. bare Node without DOM globals) still pass the underlying object through.
  return file as File;
}

function concatUint8Arrays(chunks: readonly Uint8Array[]): Uint8Array {
  let totalLength = 0;
  for (const chunk of chunks) {
    totalLength += chunk.byteLength;
  }
  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

interface RpcErrorShape {
  code?: string | number;
  message?: string;
}

function toErrorCause(err: Error | string | object | number | boolean | null | undefined | {}): Error | string | object {
  if (err instanceof Error || typeof err === 'object') {
    return err ?? 'Unknown error';
  }
  return String(err);
}

function toErrorObject(err: Error | RpcErrorShape | string | number | boolean | null | undefined | {}): Error | RpcErrorShape | string | null | undefined {
  if (err instanceof Error || typeof err === 'string' || err == null) {
    return err;
  }
  if (typeof err === 'object') {
    return err as RpcErrorShape;
  }
  return String(err);
}

interface StatsCapableTrack {
  getRTCStatsReport?: () => Promise<RtcStatsReportLike | undefined>;
}

async function collectRoomRtcStatsReports(room: ILiveKitRoomSdk): Promise<RtcStatsReportLike[]> {
  const reports: RtcStatsReportLike[] = [];
  const pubStatsFn = room.engine?.pcManager?.publisher?.getStats;
  const subStatsFn = room.engine?.pcManager?.subscriber?.getStats;

  if (typeof pubStatsFn === 'function') {
    try {
      const report = await pubStatsFn.call(room.engine?.pcManager?.publisher);
      if (report) {
        reports.push(report);
      }
    } catch {
      // Ignore transient stats read failures during ICE transitions.
    }
  }
  if (typeof subStatsFn === 'function') {
    try {
      const report = await subStatsFn.call(room.engine?.pcManager?.subscriber);
      if (report) {
        reports.push(report);
      }
    } catch {
      // Ignore transient stats read failures during ICE transitions.
    }
  }

  if (reports.length > 0) {
    return reports;
  }

  // Fallback to per-track getRTCStatsReport() when pcManager stats are unavailable (e.g. test fakes).
  const tracks: StatsCapableTrack[] = [];
  const localPubs = room.localParticipant?.getTrackPublications?.() ?? [];
  for (const pub of localPubs) {
    if (pub.track) {
      tracks.push(pub.track as StatsCapableTrack);
    }
  }
  for (const remote of room.remoteParticipants.values()) {
    const remotePubs = remote.getTrackPublications?.() ?? [];
    for (const pub of remotePubs) {
      if (pub.track) {
        tracks.push(pub.track as StatsCapableTrack);
      }
    }
  }
  for (const track of tracks) {
    if (typeof track.getRTCStatsReport === 'function') {
      try {
        const report = await track.getRTCStatsReport();
        if (report) {
          reports.push(report);
        }
      } catch {
        // Ignore individual track stats errors.
      }
    }
  }
  return reports;
}

function isRpcTimeoutError(err: Error | RpcErrorShape | string | null | undefined): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const record = err as RpcErrorShape;
  if (record.code === 1502 || record.code === 'RESPONSE_TIMEOUT') {
    return true;
  }
  return typeof record.message === 'string' && /timeout|timed out/i.test(record.message);
}
