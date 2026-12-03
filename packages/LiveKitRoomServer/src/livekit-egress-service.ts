/**
 * @fileoverview {@link LiveKitEgressService} — starts/stops room recording (composite egress) via the
 * LiveKit `EgressClient` (`livekit-server-sdk`). Recording is a server-authorized action, so it lives in
 * the server package and is invoked through the GraphQL surface — never directly from the browser.
 *
 * Every recording names the storage sink it writes to ({@link EgressStorageSink}). LiveKit resolves egress
 * storage from the request first and from the egress server's own config last, and LiveKit Cloud has no server
 * config to fall back on: a request without a sink is refused there ("request has missing or invalid field:
 * output"). The caller must therefore choose a sink, or say explicitly that a self-hosted egress server has its
 * own (`Kind: 'ServerConfigured'`).
 *
 * @module @memberjunction/livekit-room-server
 */

import { AzureBlobUpload, EgressClient, EncodedFileOutput, EncodedFileType, GCPUpload, S3Upload, type EgressInfo } from 'livekit-server-sdk';
import { LiveKitTokenService, type LiveKitServerConfig } from './livekit-token-service';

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

/** Parameters for starting a room recording. */
export interface StartRecordingParams {
  /** The room to record. */
  RoomName: string;
  /** Where the egress writes the recording. */
  Storage: EgressStorageSink;
  /** The composite layout (e.g. `'speaker'`, `'grid'`). Default: `'speaker-dark'`. */
  Layout?: string;
  /** The object key / path the file is written to in the sink. Default: `<room>/<timestamp>.mp4`. */
  Filepath?: string;
}

/** The subset of {@link EgressClient} the service drives — an injectable seam for unit testing. */
export type EgressClientLike = Pick<EgressClient, 'startRoomCompositeEgress' | 'stopEgress' | 'listEgress'>;

/** Converts a `ws(s)://` server URL to its `http(s)://` form for the egress client. */
export function WsToHttpUrl(url: string): string {
  return url.replace(/^ws/i, 'http');
}

/** @deprecated Use {@link WsToHttpUrl}. */
export function wsToHttpUrl(url: string): string {
  return WsToHttpUrl(url);
}

/** A normalized recording (egress) status. */
export interface RecordingInfo {
  /** The egress id (pass to {@link LiveKitEgressService.StopRecording}). */
  EgressID: string;
  /** The room being recorded. */
  RoomName: string;
  /** The raw egress status string. */
  Status: string;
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

/** Starts/stops/lists LiveKit room recordings (composite egress). */
export class LiveKitEgressService {
  private readonly client: EgressClientLike;

  /**
   * @param config Explicit credentials; omitted fields fall back to environment variables (via
   *   {@link LiveKitTokenService}). The egress client uses the HTTP(S) form of the server URL.
   * @param client An injectable egress client (primarily for unit testing); defaults to a real
   *   `EgressClient` built from the resolved credentials.
   */
  constructor(config?: Partial<LiveKitServerConfig>, client?: EgressClientLike) {
    const token = new LiveKitTokenService(config);
    const httpUrl = WsToHttpUrl(token.ServerUrl);
    this.client = client ?? new EgressClient(httpUrl, config?.ApiKey ?? process.env.LIVEKIT_API_KEY, config?.ApiSecret ?? process.env.LIVEKIT_API_SECRET);
  }

  /**
   * Starts a composite recording of a room.
   *
   * @param params The recording parameters.
   * @returns The started recording info.
   */
  public async StartRoomRecording(params: StartRecordingParams): Promise<RecordingInfo> {
    const filepath = params.Filepath ?? `${params.RoomName}/${Date.now()}.mp4`;
    const output = new EncodedFileOutput({ fileType: EncodedFileType.MP4, filepath, output: BuildEgressUpload(params.Storage) });
    const info = await this.client.startRoomCompositeEgress(params.RoomName, { file: output }, { layout: params.Layout ?? 'speaker-dark' });
    return this.toRecordingInfo(info, params.RoomName);
  }

  /**
   * Stops a recording.
   *
   * @param egressId The egress id returned by {@link StartRoomRecording}.
   * @returns The final recording info.
   */
  public async StopRecording(egressId: string): Promise<RecordingInfo> {
    const info = await this.client.stopEgress(egressId);
    return this.toRecordingInfo(info, info.roomName);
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

  /** Maps an SDK `EgressInfo` to the normalized {@link RecordingInfo}. */
  private toRecordingInfo(info: EgressInfo, roomName: string): RecordingInfo {
    const result: RecordingInfo = {
      EgressID: info.egressId,
      RoomName: info.roomName || roomName,
      Status: String(info.status ?? 'unknown'),
    };
    // Once the egress has produced its file (on stop/complete), surface the output path + size +
    // duration so a caller can copy the MP4 into MJStorage and record it on the Conversation.
    const fileResult = info.fileResults?.[0];
    if (fileResult) {
      if (fileResult.filename) {
        result.OutputLocation = fileResult.filename;
      }
      if (fileResult.size != null) {
        result.OutputSizeBytes = Number(fileResult.size);
      }
      if (fileResult.duration != null) {
        // EncodedFileResult.duration is reported in nanoseconds — normalize to milliseconds.
        result.OutputDurationMs = Math.round(Number(fileResult.duration) / 1_000_000);
      }
    }
    return result;
  }
}
