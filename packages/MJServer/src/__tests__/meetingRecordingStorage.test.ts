import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { StartRecordingParams } from '@memberjunction/livekit-room-server';

const h = vi.hoisted(() => ({
  engineConfig: vi.fn(async () => undefined),
  getAccountWithProvider: vi.fn(),
  getDriver: vi.fn(),
  resolveAccountStorageConfig: vi.fn(),
  resolveAccount: vi.fn((): string | null => 'acct-1'),
  correlate: vi.fn(async () => true),
  startRoomRecording: vi.fn(async (params: StartRecordingParams) => ({ EgressID: 'eg-1', RoomName: params.RoomName, Status: 'EGRESS_STARTING' })),
}));

vi.mock('@memberjunction/storage', () => ({
  FileStorageEngine: { Instance: { Config: h.engineConfig, GetAccountWithProvider: h.getAccountWithProvider, GetDriver: h.getDriver } },
  ResolveAccountStorageConfig: h.resolveAccountStorageConfig,
}));

vi.mock('@memberjunction/livekit-room-server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/livekit-room-server')>();
  return {
    ...actual,
    LiveKitEgressService: class {
      StartRoomRecording = h.startRoomRecording;
    },
  };
});

vi.mock('../resolvers/meetingRecordingRegistration.js', () => ({
  CorrelateRecordingStart: h.correlate,
  ResolveStorageAccountForProvider: h.resolveAccount,
}));

import { BuildEgressSink, StartMeetingRoomRecording, RecordingKeySegment, MEETING_RECORDING_STORAGE_PROVIDER_ENV } from '../resolvers/meetingRecordingStorage.js';

const user = { ID: 'user-1', Name: 'Host' } as UserInfo;
const provider = {} as IMetadataProvider;

const S3_VALUES = { defaultBucket: 'recordings', region: 'us-east-1', accessKeyID: 'AKIA', secretAccessKey: 'shh' };

describe('BuildEgressSink', () => {
  it('maps an AWS S3 account to an S3 sink', () => {
    expect(BuildEgressSink('AWS S3 Storage', S3_VALUES, 'Recordings')).toEqual({ Kind: 'S3', Bucket: 'recordings', Region: 'us-east-1', AccessKey: 'AKIA', Secret: 'shh' });
  });

  it('maps a Google Cloud Storage account, accepting the key as an object', () => {
    const sink = BuildEgressSink('Google Cloud Storage', { defaultBucket: 'gcs', keyJSON: { type: 'service_account' } }, 'GCS');
    expect(sink).toEqual({ Kind: 'GCP', Bucket: 'gcs', CredentialsJSON: '{"type":"service_account"}' });
  });

  it('maps an Azure Blob Storage account', () => {
    const sink = BuildEgressSink('Azure Blob Storage', { accountName: 'acct', accountKey: 'key', defaultContainer: 'recs' }, 'Azure');
    expect(sink).toEqual({ Kind: 'Azure', AccountName: 'acct', AccountKey: 'key', ContainerName: 'recs' });
  });

  it('names the account and the missing field', () => {
    expect(() => BuildEgressSink('AWS S3 Storage', { ...S3_VALUES, defaultBucket: '' }, 'Recordings')).toThrow(/'Recordings' has no 'defaultBucket'/);
  });

  it('refuses a provider LiveKit cannot upload to', () => {
    expect(() => BuildEgressSink('Box.com Storage', {}, 'Box')).toThrow(/'Box.com Storage' storage provider, which LiveKit cannot write/);
  });
});

describe('StartMeetingRoomRecording', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env[MEETING_RECORDING_STORAGE_PROVIDER_ENV] = 'prov-s3';
    h.resolveAccount.mockReturnValue('acct-1');
    h.getAccountWithProvider.mockReturnValue({ account: { ID: 'acct-1', Name: 'Recordings' }, provider: { ServerDriverKey: 'AWS S3 Storage' } });
    h.resolveAccountStorageConfig.mockResolvedValue({ Source: 'Credential', Values: S3_VALUES });
    // The account's driver, with a key prefix it took from its environment rather than the credential.
    h.getDriver.mockResolvedValue({ GetStorageKey: (name: string) => `tenant1/${name}` });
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
    // The key comes from the account's driver, so registration later reads the same object (prefix included).
    expect(h.getDriver).toHaveBeenCalledWith('acct-1', user);
    expect(params.Filepath).toMatch(/^tenant1\/room-1\/seg-1-\d+\.mp4$/);
    expect(h.correlate).toHaveBeenCalledWith('room-1', 'eg-1', user, provider);
  });

  it('keeps a client-supplied room name to one object-key segment', async () => {
    await StartMeetingRoomRecording('../other-room/{time}', user, provider);
    expect(h.startRoomRecording.mock.calls[0][0].Filepath).toMatch(/^tenant1\/___other-room__time_\/seg-1-\d+\.mp4$/);
    expect(RecordingKeySegment('mj-mtg-4f2c9a1e-0b7d-4c1e-9a55-1234567890ab')).toBe('mj-mtg-4f2c9a1e-0b7d-4c1e-9a55-1234567890ab');
  });

  it("records to the egress server's own storage when no recording provider is configured, as before", async () => {
    delete process.env[MEETING_RECORDING_STORAGE_PROVIDER_ENV];
    await StartMeetingRoomRecording('room-1', user, provider);
    const params = h.startRoomRecording.mock.calls[0][0];
    expect(params.Storage).toEqual({ Kind: 'ServerConfigured' });
    expect(params.Filepath).toMatch(/^room-1\/seg-1-\d+\.mp4$/);
    expect(h.getDriver).not.toHaveBeenCalled();
  });

  it('refuses before calling LiveKit when the provider has no account', async () => {
    h.resolveAccount.mockReturnValue(null);
    await expect(StartMeetingRoomRecording('room-1', user, provider)).rejects.toThrow(/No MJStorage account is linked/);
    expect(h.startRoomRecording).not.toHaveBeenCalled();
  });
});
