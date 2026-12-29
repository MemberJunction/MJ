/**
 * @fileoverview {@link LiveKitEgressService} — starts, pauses, resumes, and stops room recordings
 * via the LiveKit `EgressClient` (`livekit-server-sdk`). Recording is a server-authorized action,
 * so it lives in the server package and is invoked through the GraphQL surface — never directly
 * from the browser.
 *
 * Features:
 * - Multi-segment Pause / Resume recording: pausing stops the active egress cleanly while keeping
 *   the LiveKit room alive; resuming allocates the next `SegmentIndex` and starts a new egress run.
 * - RecordingMode support: `'Composite'` (audio + video), `'AudioOnly'` (`audioOnly: true`), or `'PerTrack'`.
 * - E2EE Egress Refusal: server-side cloud egress is explicitly refused (`E2EE_RECORDING_UNSUPPORTED`)
 *   whenever end-to-end encryption is enabled on the meeting/room so unreadable encrypted streams are
 *   never recorded.
 * - Storage Account Config Check: {@link LiveKitEgressService.GetRecordingStorageStatus} inspects
 *   `MJ_MEETING_RECORDING_STORAGE_PROVIDER` and configured `MJ: File Storage Providers` accounts so
 *   callers can surface a clear warning before attempting cloud recording.
 *
 * @module @memberjunction/livekit-room-server
 */

import {
  AzureBlobUpload,
  DirectFileOutput,
  EgressClient,
  EncodedFileOutput,
  EncodedFileType,
  GCPUpload,
  S3Upload,
  type EgressInfo,
  type RoomCompositeOptions,
} from 'livekit-server-sdk';
import { LiveKitTokenService, type LiveKitServerConfig } from './livekit-token-service';
import { LiveKitParticipantService } from './livekit-participant-service';

/** Canonical error code returned when cloud recording is requested on an E2EE-enabled room. */
export const E2EE_RECORDING_UNSUPPORTED = 'E2EE_RECORDING_UNSUPPORTED';

/** Environment variable naming the MJ File Storage Provider ID configured for meeting recordings. */
export const RECORDING_STORAGE_PROVIDER_ENV = 'MJ_MEETING_RECORDING_STORAGE_PROVIDER';

/** MJStorage `ServerDriverKey` values supported as direct LiveKit egress upload sinks. */
export const LIVEKIT_SUPPORTED_STORAGE_DRIVERS: readonly string[] = Object.freeze([
  'AWS S3 Storage',
  'Google Cloud Storage',
  'Azure Blob Storage',
]);

/** Divisor converting LiveKit protobuf nanosecond durations into integer milliseconds. */
const NANOSECONDS_PER_MILLISECOND = 1_000_000; // Protocol constant: 1ms = 1,000,000ns

/** Supported capture modes for LiveKit meeting recording segments. */
export type MeetingRecordingMode = 'Composite' | 'AudioOnly' | 'PerTrack';

/** Error thrown when cloud recording is attempted on an E2EE-enabled meeting or room. */
export class E2EERecordingUnsupportedError extends Error {
  public readonly Code = E2EE_RECORDING_UNSUPPORTED;

  constructor(
    message = 'Cloud recording is unavailable while End-to-End Encryption (E2EE) is enabled for this meeting. Server-side LiveKit egress cannot decrypt E2EE media.',
  ) {
    super(message);
    this.name = 'E2EERecordingUnsupportedError';
  }
}

/** An S3 (or S3-compatible) bucket the egress uploads the recording to. */
export interface EgressS3Sink {
  Kind: 'S3';
  Bucket: string;
  Region: string;
  AccessKey: string;
  Secret: string;
  /** A custom endpoint for an S3-compatible store (MinIO, LocalStack, R2). Omit for AWS. */
  Endpoint?: string;
  /** Use path-style addressing (`endpoint/bucket/key`), which most S3-compatible stores need. */
  ForcePathStyle?: boolean;
}

/** A Google Cloud Storage bucket the egress uploads the recording to. */
export interface EgressGCPSink {
  Kind: 'GCP';
  Bucket: string;
  /** The service-account key JSON. */
  CredentialsJSON: string;
}

/** An Azure Blob Storage container the egress uploads the recording to. */
export interface EgressAzureSink {
  Kind: 'Azure';
  AccountName: string;
  AccountKey: string;
  ContainerName: string;
}

/**
 * The egress server writes to storage set in its own config. Valid only for a self-hosted egress server that has
 * such config; LiveKit Cloud refuses it.
 */
export interface EgressServerConfiguredSink {
  Kind: 'ServerConfigured';
}

/** Where a recording is written. Required on every recording, so no request can leave the storage unresolved. */
export type EgressStorageSink = EgressS3Sink | EgressGCPSink | EgressAzureSink | EgressServerConfiguredSink;

/** Supported encoded container formats for room composite egress recordings. */
export type RecordingFileType = 'MP4' | 'OGG';

/** Parameters for starting a room recording. */
export interface StartRecordingParams {
  /** The room to record. */
  RoomName: string;
  /** Where the egress writes the recording. */
  Storage: EgressStorageSink;
  /** The composite layout (e.g. `'speaker'`, `'grid'`). Default: `'speaker-dark'` when not audio-only. */
  Layout?: string;
  /** The object key / path the file is written to in the sink. Default: `<room>/<timestamp>.<mp4|ogg>`. */
  Filepath?: string;
  /** Capture mode (`'Composite'` default, `'AudioOnly'` sets LiveKit `audioOnly: true`, `'PerTrack'`). */
  RecordingMode?: MeetingRecordingMode;
  /** Optional encoded container format (`'MP4'` or `'OGG'`). Defaults to `'MP4'`. */
  FileType?: RecordingFileType;
  /** When `true`, refuses cloud egress with {@link E2EERecordingUnsupportedError}. */
  E2EEEnabled?: boolean;
  /** Optional 1-based recording segment ordinal stamped onto default filenames and returned metadata. */
  SegmentIndex?: number;
}

/** Parameters for pausing an active room recording without ending the live call. */
export interface PauseRecordingParams {
  /** The room whose active recording should be paused. */
  RoomName: string;
  /** Optional explicit egress ID; if omitted, the service stops the active egress returned by `listEgress`. */
  EgressID?: string;
  /** Current segment index being paused (used to seed next resume ordinal when DB count is unavailable). */
  CurrentSegmentIndex?: number;
  /** Recording mode of the paused segment. */
  RecordingMode?: MeetingRecordingMode;
}

/** Result returned by {@link LiveKitEgressService.PauseRecording}. */
export interface PausedRecordingInfo extends RecordingInfo {
  /** Whether the room's recording session is now in paused state ready for {@link LiveKitEgressService.ResumeRecording}. */
  Paused: boolean;
  /** The segment index that was paused/closed. */
  SegmentIndex: number;
  /** The next 1-based segment index that will be allocated on resume. */
  NextSegmentIndex: number;
}

/** Parameters for resuming a paused recording by launching a new ordered segment egress. */
export interface ResumeRecordingParams extends Omit<StartRecordingParams, 'SegmentIndex'> {
  /** Explicit next 1-based segment index (preferred when computed from durable DB rows). */
  NextSegmentIndex?: number;
}

/** Tracked paused recording session metadata per room for single-process pause/resume ergonomics. */
export interface PausedRecordingSessionState {
  RoomName: string;
  LastEgressID: string;
  LastSegmentIndex: number;
  RecordingMode: MeetingRecordingMode;
  PausedAt: string;
}

/** Optional provider/account inspection callback used by {@link LiveKitEgressService.GetRecordingStorageStatus}. */
export interface RecordingStorageAccountSummary {
  ProviderID: string;
  ProviderName: string;
  DriverKey: string;
  AccountID: string;
  AccountName: string;
}

/** Options for {@link LiveKitEgressService.GetRecordingStorageStatus}. */
export interface RecordingStorageStatusOptions {
  /** Override environment map (defaults to `process.env`). */
  Env?: Record<string, string | undefined>;
  /** Optional resolver returning active MJ Storage account info for a configured provider ID. */
  ResolveProviderAccount?: (
    providerID: string,
  ) => Promise<RecordingStorageAccountSummary | null> | RecordingStorageAccountSummary | null;
}

/** Diagnostic status describing whether cloud meeting recording storage is properly configured. */
export interface RecordingStorageStatus {
  /** True when `MJ_MEETING_RECORDING_STORAGE_PROVIDER` is configured and backed by a supported active storage account. */
  Configured: boolean;
  /** The configured `MJ: File Storage Providers` ID, when set. */
  ProviderID?: string;
  /** Human-readable storage provider name, when resolved. */
  ProviderName?: string;
  /** Human-readable storage account name, when resolved. */
  AccountName?: string;
  /** MJStorage driver key (e.g. `'AWS S3 Storage'`). */
  DriverKey?: string;
  /** Whether the configured provider's driver is directly supported by LiveKit Egress. */
  SupportedForLiveKitEgress: boolean;
  /** Actionable warning message explaining why cloud recording storage is not ready. */
  WarningMessage?: string;
}

/** Parameters for starting a single-track direct file recording (track egress). */
export interface StartTrackRecordingParams {
  /** The room containing the published track to record. */
  RoomName: string;
  /** The LiveKit track SID (`TR_...`) to record. */
  TrackID: string;
  /** Where the egress writes the raw track recording. */
  Storage: EgressStorageSink;
  /** The object key / path the file is written to in the sink. Default: `<room>/<trackId>-<timestamp>.ogg`. */
  Filepath?: string;
  /** When true, omits LiveKit's JSON manifest sidecar alongside the recorded track file. */
  DisableManifest?: boolean;
  /** When `true`, refuses cloud egress with {@link E2EERecordingUnsupportedError}. */
  E2EEEnabled?: boolean;
}

/**
 * The subset of {@link EgressClient} the service drives — an injectable seam for unit testing.
 * `startTrackEgress` is optional on the seam so legacy composite-only test stubs remain compatible.
 */
export type EgressClientLike = Pick<EgressClient, 'startRoomCompositeEgress' | 'stopEgress' | 'listEgress'> & Partial<Pick<EgressClient, 'startTrackEgress'>>;

/** Converts a `ws(s)://` server URL to its `http(s)://` form for the egress client. */
export function WsToHttpUrl(url: string): string {
  return url.replace(/^ws/i, 'http');
}

/** @deprecated Use {@link WsToHttpUrl}. */
export function wsToHttpUrl(url: string): string {
  return WsToHttpUrl(url);
}

/** Normalizes arbitrary recording mode input strings into a canonical {@link MeetingRecordingMode}. */
export function NormalizeRecordingMode(mode?: string | null): MeetingRecordingMode {
  const normalized = (mode ?? '').trim().toLowerCase();
  if (normalized === 'audioonly' || normalized === 'audio_only' || normalized === 'audio-only') {
    return 'AudioOnly';
  }
  if (normalized === 'pertrack' || normalized === 'per_track' || normalized === 'per-track') {
    return 'PerTrack';
  }
  return 'Composite';
}

/** Returns the default MIME type for a given {@link MeetingRecordingMode}. */
export function RecordingMimeTypeForMode(mode: MeetingRecordingMode): string {
  return mode === 'AudioOnly' ? 'audio/mp4' : 'video/mp4';
}

/** A normalized recording (egress) status. */
export interface RecordingInfo {
  /** The egress id (pass to {@link LiveKitEgressService.StopRecording}). */
  EgressID: string;
  /** The room being recorded. */
  RoomName: string;
  /** The raw egress status string. */
  Status: string;
  /** Capture mode used for this recording segment. */
  RecordingMode?: MeetingRecordingMode;
  /** 1-based recording segment ordinal within the meeting. */
  SegmentIndex?: number;
  /** Expected MIME type for the egress output media. */
  MimeType?: string;
  /**
   * The output file's path/key in the egress storage sink, once the egress has produced a result
   * (populated on stop/complete). This is what a caller copies into MJStorage + records as the
   * Conversation's recording. `undefined` while the recording is still in progress.
   */
  OutputLocation?: string;
  /** The output file size in bytes, when the egress result reports it. */
  OutputSizeBytes?: number;
  /** The recording duration in milliseconds, when the egress result reports it. */
  OutputDurationMs?: number;
}

/** A normalized single-track recording (track egress) status. */
export interface TrackRecordingInfo extends RecordingInfo {
  /** The LiveKit track SID (`TR_...`) being recorded. */
  TrackID: string;
}

/** The upload oneof of a LiveKit `EncodedFileOutput`. */
type EgressUpload = EncodedFileOutput['output'];

/**
 * Builds the LiveKit upload for a sink. Throws, naming the field, when a required value is blank, so a misconfigured
 * sink fails here with a clear message rather than at LiveKit with "missing or invalid field".
 */
export function BuildEgressUpload(sink: EgressStorageSink): EgressUpload {
  switch (sink.Kind) {
    case 'S3':
      assertSinkFields(sink, ['Bucket', 'Region', 'AccessKey', 'Secret']);
      return {
        case: 's3',
        value: new S3Upload({
          bucket: sink.Bucket,
          region: sink.Region,
          accessKey: sink.AccessKey,
          secret: sink.Secret,
          endpoint: sink.Endpoint ?? '',
          forcePathStyle: sink.ForcePathStyle ?? false,
        }),
      };
    case 'GCP':
      assertSinkFields(sink, ['Bucket', 'CredentialsJSON']);
      return { case: 'gcp', value: new GCPUpload({ bucket: sink.Bucket, credentials: sink.CredentialsJSON }) };
    case 'Azure':
      assertSinkFields(sink, ['AccountName', 'AccountKey', 'ContainerName']);
      return {
        case: 'azure',
        value: new AzureBlobUpload({ accountName: sink.AccountName, accountKey: sink.AccountKey, containerName: sink.ContainerName }),
      };
    case 'ServerConfigured':
      return { case: undefined };
  }
}

/** Throws when any of the named string fields of a sink is blank. */
function assertSinkFields<S extends EgressStorageSink>(sink: S, fields: (keyof S & string)[]): void {
  const missing = fields.filter((f) => {
    const value = sink[f];
    return typeof value !== 'string' || value.trim() === '';
  });
  if (missing.length > 0) {
    throw new Error(`The ${sink.Kind} recording storage sink is missing ${missing.join(', ')}.`);
  }
}

/** Optional server-side E2EE room-state predicate injected into {@link LiveKitEgressService}. */
export type RoomE2EEStateResolver = (roomName: string) => Promise<boolean>;

/** Starts, pauses, resumes, stops, and lists LiveKit room recordings (composite / audio-only egress). */
export class LiveKitEgressService {
  private readonly client: EgressClientLike;
  private readonly roomE2EEChecker: RoomE2EEStateResolver | null;
  private readonly pausedRooms = new Map<string, PausedRecordingSessionState>();
  private readonly activeSegmentIndexByRoom = new Map<string, number>();
  private readonly activeModeByRoom = new Map<string, MeetingRecordingMode>();

  /**
   * @param config Explicit credentials; omitted fields fall back to environment variables (via
   *   {@link LiveKitTokenService}). The egress client uses the HTTP(S) form of the server URL.
   * @param client An injectable egress client (primarily for unit testing); defaults to a real
   *   `EgressClient` built from the resolved credentials.
   * @param isRoomE2EE Optional server-side room E2EE checker; defaults to inspecting LiveKit room
   *   metadata via {@link LiveKitParticipantService.IsRoomE2EE} when LiveKit is configured.
   */
  constructor(
    config?: Partial<LiveKitServerConfig>,
    client?: EgressClientLike,
    isRoomE2EE?: RoomE2EEStateResolver,
  ) {
    const token = new LiveKitTokenService(config);
    const httpUrl = WsToHttpUrl(token.ServerUrl);
    this.client = client ?? new EgressClient(httpUrl, config?.ApiKey ?? process.env.LIVEKIT_API_KEY, config?.ApiSecret ?? process.env.LIVEKIT_API_SECRET);
    if (isRoomE2EE) {
      this.roomE2EEChecker = isRoomE2EE;
    } else if (!client && token.IsConfigured) {
      const participantService = new LiveKitParticipantService(config);
      this.roomE2EEChecker = (roomName: string) => participantService.IsRoomE2EE(roomName);
    } else {
      this.roomE2EEChecker = null;
    }
  }

  /**
   * Starts a composite or audio-only recording of a room. Refuses cloud egress with
   * {@link E2EERecordingUnsupportedError} (`E2EE_RECORDING_UNSUPPORTED`) whenever E2EE is enabled
   * either via the explicit parameter or server-side room metadata.
   *
   * @param params The recording parameters.
   * @returns The started recording info.
   */
  public async StartRoomRecording(params: StartRecordingParams): Promise<RecordingInfo> {
    if (params.E2EEEnabled || (await this.isRoomE2EE(params.RoomName))) {
      throw new E2EERecordingUnsupportedError();
    }

    const mode = NormalizeRecordingMode(params.RecordingMode);
    const { encodedFileType, extension } = resolveEncodedFileFormat(params.FileType, mode);
    const segmentIndex = params.SegmentIndex && params.SegmentIndex >= 1 ? Math.floor(params.SegmentIndex) : 1;
    const filepath = params.Filepath ?? `${params.RoomName}/seg-${segmentIndex}-${Date.now()}.${extension}`;
    const output = new EncodedFileOutput({
      fileType: encodedFileType,
      filepath,
      output: BuildEgressUpload(params.Storage),
    });

    const compositeOpts = buildRoomCompositeOptions(params, mode);

    const info = await this.client.startRoomCompositeEgress(params.RoomName, { file: output }, compositeOpts);
    this.pausedRooms.delete(params.RoomName);
    this.activeSegmentIndexByRoom.set(params.RoomName, segmentIndex);
    this.activeModeByRoom.set(params.RoomName, mode);

    return {
      ...this.toRecordingInfo(info, params.RoomName),
      RecordingMode: mode,
      SegmentIndex: segmentIndex,
      MimeType: params.FileType === 'OGG' ? 'audio/ogg' : RecordingMimeTypeForMode(mode),
    };
  }

  /**
   * Pauses an active recording by cleanly stopping the current LiveKit egress run while keeping the
   * room alive, and records paused state so {@link ResumeRecording} starts the next ordered segment.
   */
  public async PauseRecording(params: PauseRecordingParams): Promise<PausedRecordingInfo> {
    const egressID = await this.resolveActiveEgressId(params.RoomName, params.EgressID);
    if (!egressID) {
      throw new Error(`No active recording found to pause for room '${params.RoomName}'.`);
    }

    // Defense-in-depth: if an explicit egressID was provided and LiveKit reports a different owning room,
    // refuse BEFORE stopping the egress so a caller can never stop another room's recording.
    if (params.EgressID?.trim()) {
      const actualRoom = await this.GetRoomForEgress(egressID);
      if (actualRoom && actualRoom !== params.RoomName) {
        throw new Error(`FORBIDDEN: Egress '${egressID}' does not belong to room '${params.RoomName}'.`);
      }
    }

    const stopped = await this.StopRecording(egressID);
    const currentIndex =
      params.CurrentSegmentIndex && params.CurrentSegmentIndex >= 1
        ? Math.floor(params.CurrentSegmentIndex)
        : (this.activeSegmentIndexByRoom.get(params.RoomName) ?? 1);
    const mode = NormalizeRecordingMode(params.RecordingMode ?? this.activeModeByRoom.get(params.RoomName));

    this.pausedRooms.set(params.RoomName, {
      RoomName: params.RoomName,
      LastEgressID: stopped.EgressID,
      LastSegmentIndex: currentIndex,
      RecordingMode: mode,
      PausedAt: new Date().toISOString(),
    });

    return {
      ...stopped,
      RecordingMode: mode,
      SegmentIndex: currentIndex,
      MimeType: RecordingMimeTypeForMode(mode),
      Paused: true,
      NextSegmentIndex: currentIndex + 1,
    };
  }

  /**
   * Resumes a paused recording by allocating the next sequential `SegmentIndex` and launching a new
   * LiveKit egress run. Refuses cloud egress whenever `E2EEEnabled` is `true`.
   */
  public async ResumeRecording(params: ResumeRecordingParams): Promise<RecordingInfo> {
    if (params.E2EEEnabled || (await this.isRoomE2EE(params.RoomName))) {
      throw new E2EERecordingUnsupportedError();
    }

    const paused = this.pausedRooms.get(params.RoomName);
    const nextSegmentIndex =
      params.NextSegmentIndex && params.NextSegmentIndex >= 1
        ? Math.floor(params.NextSegmentIndex)
        : (paused ? paused.LastSegmentIndex + 1 : (this.activeSegmentIndexByRoom.get(params.RoomName) ?? 1) + 1);
    const mode = params.RecordingMode ?? paused?.RecordingMode ?? this.activeModeByRoom.get(params.RoomName) ?? 'Composite';

    return this.StartRoomRecording({
      ...params,
      RecordingMode: mode,
      SegmentIndex: nextSegmentIndex,
    });
  }

  /** Returns the in-process paused recording state for a room, if currently paused. */
  public GetPausedState(roomName: string): PausedRecordingSessionState | undefined {
    return this.pausedRooms.get(roomName);
  }

  /**
   * Starts a raw single-track recording (LiveKit track egress) using `DirectFileOutput`.
   * Refuses cloud egress with {@link E2EERecordingUnsupportedError} when E2EE is enabled.
   *
   * @param params Track recording parameters (`RoomName`, `TrackID`, `Storage`, optional `Filepath` and `DisableManifest`).
   * @returns Normalized track recording info including `EgressID`, `TrackID`, and `RecordingMode: 'PerTrack'`.
   */
  public async StartTrackRecording(params: StartTrackRecordingParams): Promise<TrackRecordingInfo> {
    assertNonEmptyField(params.RoomName, 'RoomName');
    assertNonEmptyField(params.TrackID, 'TrackID');
    if (params.E2EEEnabled || (await this.isRoomE2EE(params.RoomName))) {
      throw new E2EERecordingUnsupportedError();
    }
    if (typeof this.client.startTrackEgress !== 'function') {
      throw new Error('The configured LiveKit egress client does not implement startTrackEgress.');
    }

    const filepath = params.Filepath ?? `${params.RoomName}/${params.TrackID}-${Date.now()}.ogg`;
    const output = new DirectFileOutput({
      filepath,
      disableManifest: params.DisableManifest ?? false,
      output: BuildEgressUpload(params.Storage),
    });
    const info = await this.client.startTrackEgress(params.RoomName, output, params.TrackID);
    const resolvedTrackId = info.request?.case === 'track' && info.request.value.trackId ? info.request.value.trackId : params.TrackID;
    return {
      ...this.toRecordingInfo(info, params.RoomName),
      TrackID: resolvedTrackId,
      RecordingMode: 'PerTrack',
    };
  }

  /**
   * Stops a recording.
   *
   * @param egressId The egress id returned by {@link StartRoomRecording}.
   * @returns The final recording info.
   */
  public async StopRecording(egressId: string): Promise<RecordingInfo> {
    const info = await this.client.stopEgress(egressId);
    const roomName = info.roomName || '';
    if (roomName) {
      this.pausedRooms.delete(roomName);
    }
    return this.toRecordingInfo(info, roomName);
  }

  /**
   * Lists active recordings for a room.
   *
   * @param roomName The room to query.
   * @returns The active recordings.
   */
  public async ListActiveRecordings(roomName: string): Promise<RecordingInfo[]> {
    const list = await this.client.listEgress({ roomName, active: true });
    return list.map((info) => this.toRecordingInfo(info, roomName));
  }

  /**
   * Looks up the room name for an egress id.
   *
   * @param egressId The egress id to query.
   * @returns The room name, or `undefined` if not found.
   */
  public async GetRoomForEgress(egressId: string): Promise<string | undefined> {
    const list = await this.client.listEgress({ egressId });
    const info = list?.[0];
    return info?.roomName || undefined;
  }

  /**
   * Inspects `MJ_MEETING_RECORDING_STORAGE_PROVIDER` and (optionally) the configured `MJ: File Storage Providers`
   * account to determine whether cloud meeting recording storage is ready before recording begins.
   */
  public static async GetRecordingStorageStatus(
    options: RecordingStorageStatusOptions = {},
  ): Promise<RecordingStorageStatus> {
    const env = options.Env ?? process.env;
    const providerID = env[RECORDING_STORAGE_PROVIDER_ENV]?.trim();
    if (!providerID) {
      return {
        Configured: false,
        SupportedForLiveKitEgress: false,
        WarningMessage:
          `Cloud recording storage is not configured. Set ${RECORDING_STORAGE_PROVIDER_ENV} to an active AWS S3, Google Cloud Storage, or Azure Blob Storage provider ID in MJ: File Storage Providers.`,
      };
    }

    if (!options.ResolveProviderAccount) {
      return {
        Configured: true,
        ProviderID: providerID,
        SupportedForLiveKitEgress: true,
      };
    }

    const account = await options.ResolveProviderAccount(providerID);
    if (!account) {
      return {
        Configured: false,
        ProviderID: providerID,
        SupportedForLiveKitEgress: false,
        WarningMessage:
          `No active MJ: File Storage Account is linked to configured recording provider '${providerID}'. Configure an active S3, GCS, or Azure Blob Storage account before recording.`,
      };
    }

    const supported = LIVEKIT_SUPPORTED_STORAGE_DRIVERS.includes(account.DriverKey);
    if (!supported) {
      return {
        Configured: false,
        ProviderID: account.ProviderID,
        ProviderName: account.ProviderName,
        AccountName: account.AccountName,
        DriverKey: account.DriverKey,
        SupportedForLiveKitEgress: false,
        WarningMessage:
          `Storage account '${account.AccountName}' uses '${account.DriverKey}', which LiveKit Egress cannot upload to. Use ${LIVEKIT_SUPPORTED_STORAGE_DRIVERS.join(', ')}.`,
      };
    }

    return {
      Configured: true,
      ProviderID: account.ProviderID,
      ProviderName: account.ProviderName,
      AccountName: account.AccountName,
      DriverKey: account.DriverKey,
      SupportedForLiveKitEgress: true,
    };
  }

  /** Checks server-side E2EE room metadata via the configured checker (never throws). */
  private async isRoomE2EE(roomName: string): Promise<boolean> {
    if (!this.roomE2EEChecker || !roomName?.trim()) {
      return false;
    }
    try {
      return (await this.roomE2EEChecker(roomName)) === true;
    } catch {
      return false;
    }
  }

  /** Resolves the active egress ID for a room from an explicit ID or `listEgress({ roomName, active: true })`. */
  private async resolveActiveEgressId(roomName: string, explicitEgressID?: string): Promise<string | undefined> {
    if (explicitEgressID?.trim()) {
      return explicitEgressID.trim();
    }
    const active = await this.ListActiveRecordings(roomName);
    return active[0]?.EgressID || undefined;
  }

  /** Maps an SDK `EgressInfo` to the normalized {@link RecordingInfo}. */
  private toRecordingInfo(info: EgressInfo, roomName: string): RecordingInfo {
    const result: RecordingInfo = {
      EgressID: info.egressId,
      RoomName: info.roomName || roomName,
      Status: String(info.status ?? 'unknown'),
    };
    // Once the egress has produced its file (on stop/complete), surface the output path + size +
    // duration so a caller can copy the recording into MJStorage and record it on the Conversation.
    const fileResult = info.fileResults?.[0] ?? (info.result?.case === 'file' ? info.result.value : undefined);
    if (fileResult) {
      if (fileResult.filename) {
        result.OutputLocation = fileResult.filename;
      }
      if (fileResult.size != null) {
        result.OutputSizeBytes = Number(fileResult.size);
      }
      if (fileResult.duration != null) {
        result.OutputDurationMs = Math.round(Number(fileResult.duration) / NANOSECONDS_PER_MILLISECOND);
      }
    }
    return result;
  }
}

/** Maps a requested {@link RecordingFileType} and {@link MeetingRecordingMode} to LiveKit's `EncodedFileType` enum and default file extension. */
function resolveEncodedFileFormat(
  fileType: RecordingFileType | undefined,
  mode: MeetingRecordingMode,
): { encodedFileType: EncodedFileType; extension: 'mp4' | 'm4a' | 'ogg' } {
  switch (fileType) {
    case undefined:
      return { encodedFileType: EncodedFileType.MP4, extension: mode === 'AudioOnly' ? 'm4a' : 'mp4' };
    case 'MP4':
      return { encodedFileType: EncodedFileType.MP4, extension: 'mp4' };
    case 'OGG':
      return { encodedFileType: EncodedFileType.OGG, extension: 'ogg' };
    default:
      throw new Error(`Unsupported recording FileType '${String(fileType)}'. Expected 'MP4' or 'OGG'.`);
  }
}

/** Builds `RoomCompositeOptions` honoring canonical {@link MeetingRecordingMode}. */
function buildRoomCompositeOptions(params: StartRecordingParams, mode: MeetingRecordingMode): RoomCompositeOptions {
  if (mode === 'AudioOnly') {
    return params.Layout ? { layout: params.Layout, audioOnly: true } : { audioOnly: true };
  }
  return { layout: params.Layout ?? 'speaker-dark' };
}

/** Throws a descriptive error when a required string parameter is missing or blank. */
function assertNonEmptyField(value: string, fieldName: string): void {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`LiveKitEgressService: ${fieldName} must be a non-empty string.`);
  }
}
