import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi } from 'vitest';
import { DirectFileOutput, EgressStatus, EncodedFileOutput, EncodedFileType, EgressInfo, TrackEgressRequest, type FileInfo, type RoomCompositeOptions } from 'livekit-server-sdk';
import {
  BuildEgressUpload,
  LiveKitEgressService,
  type EgressClientLike,
  type EgressStorageSink,
  type RecordingFileType,
  type StartRecordingParams,
  type TrackRecordingInfo,
} from '../index';

const CONFIG = {
  ServerUrl: 'wss://test.livekit.cloud',
  ApiKey: 'devkey',
  ApiSecret: 'devsecretdevsecretdevsecret123456',
};

const S3_SINK: EgressStorageSink = {
  Kind: 'S3',
  Bucket: 'contact-center-recordings',
  Region: 'us-east-1',
  AccessKey: 'AKIA-TEST',
  Secret: 'secret-test',
};

interface CompositeCall {
  roomName: string;
  output: { file?: EncodedFileOutput };
  opts: RoomCompositeOptions;
}

interface TrackCall {
  roomName: string;
  output: DirectFileOutput | string;
  trackId: string;
}

function makeTrackCapableClient(options?: { compositeInfo?: Partial<EgressInfo>; trackInfo?: Partial<EgressInfo>; stopInfo?: Partial<EgressInfo> }) {
  const compositeCalls: CompositeCall[] = [];
  const trackCalls: TrackCall[] = [];

  const client: EgressClientLike = {
    startRoomCompositeEgress: vi.fn(async (roomName: string, output: { file?: EncodedFileOutput }, opts?: RoomCompositeOptions) => {
      compositeCalls.push({ roomName, output, opts: opts ?? {} });
      return new EgressInfo({
        egressId: options?.compositeInfo?.egressId ?? 'eg-comp-1',
        roomName: options?.compositeInfo?.roomName ?? roomName,
        status: options?.compositeInfo?.status ?? EgressStatus.EGRESS_ACTIVE,
        fileResults: options?.compositeInfo?.fileResults ?? [],
      });
    }),
    startTrackEgress: vi.fn(async (roomName: string, output: DirectFileOutput | string, trackId: string) => {
      trackCalls.push({ roomName, output, trackId });
      return new EgressInfo({
        egressId: options?.trackInfo?.egressId ?? 'eg-track-1',
        roomName: options?.trackInfo?.roomName ?? roomName,
        status: options?.trackInfo?.status ?? EgressStatus.EGRESS_ACTIVE,
        request:
          options?.trackInfo?.request ??
          ({
            case: 'track',
            value: new TrackEgressRequest({ roomName, trackId }),
          } as EgressInfo['request']),
        fileResults: options?.trackInfo?.fileResults ?? [],
        result: options?.trackInfo?.result ?? { case: undefined },
      });
    }),
    stopEgress: vi.fn(async (egressId: string) => {
      return new EgressInfo({
        egressId,
        roomName: options?.stopInfo?.roomName ?? 'room-track-1',
        status: options?.stopInfo?.status ?? EgressStatus.EGRESS_COMPLETE,
        fileResults: options?.stopInfo?.fileResults ?? [],
        result: options?.stopInfo?.result ?? { case: undefined },
      });
    }),
    listEgress: vi.fn(async () => []),
  };

  return { client, compositeCalls, trackCalls };
}

describe('LiveKitEgressService RecordingMode, FileType, and StartTrackRecording', () => {
  describe('MeetingRecordingMode and FileType mapping on StartRoomRecording', () => {
    it('preserves default MP4 composite behavior when RecordingMode and FileType are omitted', async () => {
      const { client, compositeCalls } = makeTrackCapableClient();
      const service = new LiveKitEgressService(CONFIG, client);

      const params: StartRecordingParams = { RoomName: 'room-comp', Storage: S3_SINK };
      const started = await service.StartRoomRecording(params);

      expect(started.RecordingMode).toBe('Composite');
      expect(started.SegmentIndex).toBe(1);
      expect(compositeCalls).toHaveLength(1);
      const file = compositeCalls[0].output.file!;
      expect(file).toBeInstanceOf(EncodedFileOutput);
      expect(file.fileType).toBe(EncodedFileType.MP4);
      expect(file.filepath).toMatch(/^room-comp\/seg-1-\d+\.mp4$/);
      expect(compositeCalls[0].opts).toEqual({ layout: 'speaker-dark' });
    });

    it('maps RecordingMode=AudioOnly and FileType=OGG to audioOnly composite options and EncodedFileType.OGG', async () => {
      const { client, compositeCalls } = makeTrackCapableClient();
      const service = new LiveKitEgressService(CONFIG, client);

      const started = await service.StartRoomRecording({
        RoomName: 'call-room-42',
        Storage: S3_SINK,
        RecordingMode: 'AudioOnly',
        FileType: 'OGG',
      });

      expect(started.RecordingMode).toBe('AudioOnly');
      expect(started.MimeType).toBe('audio/ogg');
      expect(compositeCalls).toHaveLength(1);
      const file = compositeCalls[0].output.file!;
      expect(file.fileType).toBe(EncodedFileType.OGG);
      expect(file.filepath).toMatch(/^call-room-42\/seg-1-\d+\.ogg$/);
      expect(file.output.case).toBe('s3');
      expect(compositeCalls[0].opts).toEqual({ audioOnly: true });
    });

    it('maps RecordingMode=AudioOnly and FileType=MP4 while honoring explicit Layout and Filepath', async () => {
      const { client, compositeCalls } = makeTrackCapableClient();
      const service = new LiveKitEgressService(CONFIG, client);

      await service.StartRoomRecording({
        RoomName: 'call-room-43',
        Storage: S3_SINK,
        RecordingMode: 'AudioOnly',
        FileType: 'MP4',
        Layout: 'speaker',
        Filepath: 'tenant-a/call-room-43/audio.mp4',
      });

      const file = compositeCalls[0].output.file!;
      expect(file.fileType).toBe(EncodedFileType.MP4);
      expect(file.filepath).toBe('tenant-a/call-room-43/audio.mp4');
      expect(compositeCalls[0].opts).toEqual({ layout: 'speaker', audioOnly: true });
    });

    it('rejects unsupported FileType values before calling LiveKit', async () => {
      const { client, compositeCalls } = makeTrackCapableClient();
      const service = new LiveKitEgressService(CONFIG, client);

      const badType = 'WAV' as RecordingFileType;
      await expect(service.StartRoomRecording({ RoomName: 'room-bad', Storage: S3_SINK, FileType: badType })).rejects.toThrow(
        /Unsupported recording FileType 'WAV'/,
      );
      expect(compositeCalls).toHaveLength(0);
    });
  });

  describe('StartTrackRecording', () => {
    it('invokes startTrackEgress with DirectFileOutput + BuildEgressUpload and returns TrackRecordingInfo', async () => {
      const { client, trackCalls } = makeTrackCapableClient({
        trackInfo: {
          egressId: 'eg-trk-100',
          roomName: 'call-room-99',
          status: EgressStatus.EGRESS_ACTIVE,
        },
      });
      const service = new LiveKitEgressService(CONFIG, client);

      const info: TrackRecordingInfo = await service.StartTrackRecording({
        RoomName: 'call-room-99',
        TrackID: 'TR_AM_caller_1',
        Storage: { ...S3_SINK, Endpoint: 'http://localhost:4566', ForcePathStyle: true },
        Filepath: 'tenant-a/call-room-99/tracks/caller.ogg',
        DisableManifest: true,
      });

      expect(trackCalls).toHaveLength(1);
      expect(trackCalls[0].roomName).toBe('call-room-99');
      expect(trackCalls[0].trackId).toBe('TR_AM_caller_1');

      const directOutput = trackCalls[0].output as DirectFileOutput;
      expect(directOutput).toBeInstanceOf(DirectFileOutput);
      expect(directOutput.filepath).toBe('tenant-a/call-room-99/tracks/caller.ogg');
      expect(directOutput.disableManifest).toBe(true);
      expect(directOutput.output).toEqual(BuildEgressUpload({ ...S3_SINK, Endpoint: 'http://localhost:4566', ForcePathStyle: true }));

      expect(info).toEqual({
        EgressID: 'eg-trk-100',
        RoomName: 'call-room-99',
        TrackID: 'TR_AM_caller_1',
        RecordingMode: 'PerTrack',
        Status: String(EgressStatus.EGRESS_ACTIVE),
      });
    });

    it('generates a default filepath and surfaces fileResults metadata when present', async () => {
      const { client, trackCalls } = makeTrackCapableClient({
        trackInfo: {
          egressId: 'eg-trk-101',
          roomName: 'call-room-101',
          status: EgressStatus.EGRESS_COMPLETE,
          fileResults: [{ filename: 'call-room-101/TR_1-done.ogg', size: BigInt(4096), duration: BigInt(12_345_000_000) } as FileInfo],
        },
      });
      const service = new LiveKitEgressService(CONFIG, client);

      const info = await service.StartTrackRecording({
        RoomName: 'call-room-101',
        TrackID: 'TR_1',
        Storage: { Kind: 'GCP', Bucket: 'gcs-rec', CredentialsJSON: '{"type":"service_account"}' },
      });

      const directOutput = trackCalls[0].output as DirectFileOutput;
      expect(directOutput.filepath).toMatch(/^call-room-101\/TR_1-\d+\.ogg$/);
      expect(directOutput.disableManifest).toBe(false);
      expect(directOutput.output.case).toBe('gcp');

      expect(info.TrackID).toBe('TR_1');
      expect(info.OutputLocation).toBe('call-room-101/TR_1-done.ogg');
      expect(info.OutputSizeBytes).toBe(4096);
      expect(info.OutputDurationMs).toBe(12345);
    });

    it('falls back to legacy EgressInfo.result.file when fileResults is empty', async () => {
      const { client } = makeTrackCapableClient({
        stopInfo: {
          roomName: 'call-room-legacy',
          status: EgressStatus.EGRESS_COMPLETE,
          fileResults: [],
          result: {
            case: 'file',
            value: { filename: 'call-room-legacy/track.ogg', size: BigInt(2048), duration: BigInt(5_000_000_000) } as FileInfo,
          },
        },
      });
      const service = new LiveKitEgressService(CONFIG, client);

      const info = await service.StopRecording('eg-legacy');
      expect(info.OutputLocation).toBe('call-room-legacy/track.ogg');
      expect(info.OutputSizeBytes).toBe(2048);
      expect(info.OutputDurationMs).toBe(5000);
    });

    it('validates RoomName, TrackID, Storage sink, and client capability before calling LiveKit', async () => {
      const { client, trackCalls } = makeTrackCapableClient();
      const service = new LiveKitEgressService(CONFIG, client);

      await expect(service.StartTrackRecording({ RoomName: ' ', TrackID: 'TR_1', Storage: S3_SINK })).rejects.toThrow(/RoomName/);
      await expect(service.StartTrackRecording({ RoomName: 'room-1', TrackID: '', Storage: S3_SINK })).rejects.toThrow(/TrackID/);
      await expect(service.StartTrackRecording({ RoomName: 'room-1', TrackID: 'TR_1', Storage: { ...S3_SINK, AccessKey: '' } })).rejects.toThrow(/AccessKey/);
      expect(trackCalls).toHaveLength(0);

      const legacyClient: EgressClientLike = {
        startRoomCompositeEgress: client.startRoomCompositeEgress,
        stopEgress: client.stopEgress,
        listEgress: client.listEgress,
      };
      const legacyService = new LiveKitEgressService(CONFIG, legacyClient);
      await expect(legacyService.StartTrackRecording({ RoomName: 'room-1', TrackID: 'TR_1', Storage: S3_SINK })).rejects.toThrow(/startTrackEgress/);
    });
  });

  describe('Pure LiveKit SDK architectural boundary (zero MJStorage coupling)', () => {
    it('livekit-egress-service.ts does not import @memberjunction/storage or reference MJStorage', () => {
      const currentDir = dirname(fileURLToPath(import.meta.url));
      const serviceSource = readFileSync(resolve(currentDir, '../livekit-egress-service.ts'), 'utf8');

      expect(serviceSource).not.toMatch(/@memberjunction\/storage/);
      expect(serviceSource).not.toMatch(/FileStorageEngine|ResolveAccountStorageConfig|FileStorageBase/);
      expect(serviceSource).not.toMatch(/from\s+['"][^'"]*storage[^'"]*['"]/i);
    });
  });
});
