import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { StartRecordingParams } from '@memberjunction/livekit-room-server';

const h = vi.hoisted(() => ({
  engineConfig: vi.fn(async () => undefined),
  getAccountWithProvider: vi.fn(),
  resolveAccountStorageConfig: vi.fn(),
  resolveAccount: vi.fn((): string | null => 'acct-1'),
  correlate: vi.fn(async () => true),
  startRoomRecording: vi.fn(async (params: StartRecordingParams) => ({ EgressID: 'eg-1', RoomName: params.RoomName, Status: 'EGRESS_STARTING' })),
}));

vi.mock('@memberjunction/storage', () => ({
  FileStorageEngine: { Instance: { Config: h.engineConfig, GetAccountWithProvider: h.getAccountWithProvider } },
  ResolveAccountStorageConfig: h.resolveAccountStorageConfig,
}));

vi.mock('@memberjunction/livekit-room-server', () => ({
  LiveKitEgressService: class {
    StartRoomRecording = h.startRoomRecording;
  },
}));

vi.mock('../resolvers/meetingRecordingRegistration.js', () => ({
  CorrelateRecordingStart: h.correlate,
  ResolveStorageAccountForProvider: h.resolveAccount,
}));

import { BuildMeetingRecordingStorage, StartMeetingRoomRecording, RecordingKeySegment, MEETING_RECORDING_STORAGE_PROVIDER_ENV } from '../resolvers/meetingRecordingStorage.js';

const user = { ID: 'user-1', Name: 'Host' } as UserInfo;
const provider = {} as IMetadataProvider;

const S3_VALUES = { defaultBucket: 'recordings', region: 'us-east-1', accessKeyID: 'AKIA', secretAccessKey: 'shh' };

describe('BuildMeetingRecordingStorage', () => {
  it('maps an AWS S3 account to an S3 sink under the driver default key prefix', () => {
    const storage = BuildMeetingRecordingStorage('AWS S3 Storage', S3_VALUES, 'Recordings');
    expect(storage.Sink).toEqual({ Kind: 'S3', Bucket: 'recordings', Region: 'us-east-1', AccessKey: 'AKIA', Secret: 'shh' });
    // AWSFileStorage reads keys as `keyPrefix + name` with a default prefix of '/'.
    expect(storage.ObjectKeyPrefix).toBe('/');
  });

  it("keeps the account's own key prefix, ending it with '/' as the driver does", () => {
    expect(BuildMeetingRecordingStorage('AWS S3 Storage', { ...S3_VALUES, keyPrefix: 'mj/meet' }, 'Recordings').ObjectKeyPrefix).toBe('mj/meet/');
  });

  it('maps a Google Cloud Storage account, accepting the key as an object', () => {
    const storage = BuildMeetingRecordingStorage('Google Cloud Storage', { defaultBucket: 'gcs', keyJSON: { type: 'service_account' } }, 'GCS');
    expect(storage.Sink).toEqual({ Kind: 'GCP', Bucket: 'gcs', CredentialsJSON: '{"type":"service_account"}' });
    expect(storage.ObjectKeyPrefix).toBe('');
  });

  it('maps an Azure Blob Storage account', () => {
    const storage = BuildMeetingRecordingStorage('Azure Blob Storage', { accountName: 'acct', accountKey: 'key', defaultContainer: 'recs' }, 'Azure');
    expect(storage.Sink).toEqual({ Kind: 'Azure', AccountName: 'acct', AccountKey: 'key', ContainerName: 'recs' });
  });

  it('names the account and the missing field', () => {
    expect(() => BuildMeetingRecordingStorage('AWS S3 Storage', { ...S3_VALUES, defaultBucket: '' }, 'Recordings')).toThrow(
      /'Recordings' has no 'defaultBucket'/,
    );
  });

  it('refuses a provider LiveKit cannot upload to', () => {
    expect(() => BuildMeetingRecordingStorage('Box.com Storage', {}, 'Box')).toThrow(/'Box.com Storage' storage provider, which LiveKit cannot write/);
  });
});

describe('StartMeetingRoomRecording', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env[MEETING_RECORDING_STORAGE_PROVIDER_ENV] = 'prov-s3';
    h.resolveAccount.mockReturnValue('acct-1');
    h.getAccountWithProvider.mockReturnValue({ account: { ID: 'acct-1', Name: 'Recordings' }, provider: { ServerDriverKey: 'AWS S3 Storage' } });
    h.resolveAccountStorageConfig.mockResolvedValue({ Source: 'Credential', Values: S3_VALUES });
  });

  afterEach(() => {
    delete process.env[MEETING_RECORDING_STORAGE_PROVIDER_ENV];
  });

  it('writes to the recording account and under the key the storage driver reads, then correlates the start', async () => {
    const info = await StartMeetingRoomRecording('room-1', user, provider, 'grid');

    expect(info.EgressID).toBe('eg-1');
    expect(h.resolveAccount).toHaveBeenCalledWith('prov-s3');
    const params = h.startRoomRecording.mock.calls[0][0];
    expect(params.RoomName).toBe('room-1');
    expect(params.Layout).toBe('grid');
    expect(params.Storage).toEqual({ Kind: 'S3', Bucket: 'recordings', Region: 'us-east-1', AccessKey: 'AKIA', Secret: 'shh' });
    expect(params.Filepath).toMatch(/^\/room-1\/\d+\.mp4$/);
    expect(h.correlate).toHaveBeenCalledWith('room-1', 'eg-1', user, provider);
  });

  it('keeps a client-supplied room name to one object-key segment', async () => {
    await StartMeetingRoomRecording('../other-room/{time}', user, provider);
    expect(h.startRoomRecording.mock.calls[0][0].Filepath).toMatch(/^\/___other-room__time_\/\d+\.mp4$/);
    expect(RecordingKeySegment('mj-mtg-4f2c9a1e-0b7d-4c1e-9a55-1234567890ab')).toBe('mj-mtg-4f2c9a1e-0b7d-4c1e-9a55-1234567890ab');
  });

  it('refuses before calling LiveKit when no recording provider is configured', async () => {
    delete process.env[MEETING_RECORDING_STORAGE_PROVIDER_ENV];
    await expect(StartMeetingRoomRecording('room-1', user, provider)).rejects.toThrow(/MJ_MEETING_RECORDING_STORAGE_PROVIDER/);
    expect(h.startRoomRecording).not.toHaveBeenCalled();
  });

  it('refuses before calling LiveKit when the provider has no account', async () => {
    h.resolveAccount.mockReturnValue(null);
    await expect(StartMeetingRoomRecording('room-1', user, provider)).rejects.toThrow(/No MJStorage account is linked/);
    expect(h.startRoomRecording).not.toHaveBeenCalled();
  });
});
