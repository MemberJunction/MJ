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
  registerEgress: vi.fn(async () => ({ Success: true, RecordingFileID: 'file-1' })),
  startRoomRecording: vi.fn(async (params: StartRecordingParams) => ({ EgressID: 'eg-1', RoomName: params.RoomName, Status: 'EGRESS_STARTING' })),
  pauseRecording: vi.fn(async (params: { RoomName: string; EgressID?: string }) => ({
    EgressID: params.EgressID ?? 'eg-1',
    RoomName: params.RoomName,
    Status: 'EGRESS_COMPLETE',
    Paused: true,
    SegmentIndex: 1,
    NextSegmentIndex: 2,
  })),
  getRoomForEgress: vi.fn(async (): Promise<string | undefined> => undefined),
  isRoomE2EERegistry: vi.fn(async (): Promise<boolean> => false),
  isRoomE2EEParticipant: vi.fn(async (): Promise<boolean> => false),
  runView: vi.fn(async () => ({ Success: true, Results: [] })),
  startTrackRecording: vi.fn(async (params: { RoomName: string; TrackID: string }) => ({
    EgressID: 'eg-trk-1',
    RoomName: params.RoomName,
    TrackID: params.TrackID,
    RecordingMode: 'PerTrack' as const,
    Status: 'EGRESS_STARTING',
  })),
  stopRecording: vi.fn(async (egressId: string) => ({
    EgressID: egressId,
    RoomName: 'room-1',
    Status: 'EGRESS_COMPLETE',
    OutputLocation: 'room-1/out.ogg',
  })),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();
  class RunView {
    static FromMetadataProvider() {
      return { RunView: h.runView };
    }
    RunView = h.runView;
  }
  return { ...actual, RunView };
});

vi.mock('@memberjunction/storage', () => ({
  FileStorageEngine: { Instance: { Config: h.engineConfig, GetAccountWithProvider: h.getAccountWithProvider, GetDriver: h.getDriver } },
  ResolveAccountStorageConfig: h.resolveAccountStorageConfig,
}));

vi.mock('@memberjunction/livekit-room-server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/livekit-room-server')>();
  return {
    ...actual,
    LiveKitEgressService: class extends actual.LiveKitEgressService {
      override StartRoomRecording = h.startRoomRecording as never;
      override StartTrackRecording = h.startTrackRecording as never;
      override StopRecording = h.stopRecording as never;
      override PauseRecording = h.pauseRecording as never;
      override GetRoomForEgress = h.getRoomForEgress as never;
    },
    LiveKitParticipantService: class {
      IsRoomE2EE = h.isRoomE2EEParticipant;
    },
    LiveKitRoomRegistryService: {
      Instance: {
        IsRoomE2EE: h.isRoomE2EERegistry,
      },
    },
  };
});

vi.mock('../resolvers/meetingRecordingRegistration.js', () => ({
  CorrelateRecordingStart: h.correlate,
  RegisterEgressRecordingFile: h.registerEgress,
  ResolveStorageAccountForProvider: h.resolveAccount,
}));

import {
  BuildEgressSink,
  GetMeetingRecordingStorageStatus,
  PauseMeetingRoomRecording,
  ResumeMeetingRoomRecording,
  StartMeetingRoomRecording,
  RecordingKeySegment,
  MEETING_RECORDING_STORAGE_PROVIDER_ENV,
} from '../resolvers/meetingRecordingStorage.js';
import { E2EE_RECORDING_UNSUPPORTED } from '@memberjunction/livekit-room-server';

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

  it('refuses Start and Resume with E2EE_RECORDING_UNSUPPORTED when server room state is E2EE even if caller passes E2EEEnabled: false (P1-4)', async () => {
    h.isRoomE2EERegistry.mockResolvedValueOnce(true);
    await expect(
      StartMeetingRoomRecording('room-e2ee-1', user, provider, { E2EEEnabled: false }),
    ).rejects.toMatchObject({ Code: E2EE_RECORDING_UNSUPPORTED });
    expect(h.startRoomRecording).not.toHaveBeenCalled();

    h.isRoomE2EERegistry.mockResolvedValueOnce(false);
    h.isRoomE2EEParticipant.mockResolvedValueOnce(true);
    await expect(
      ResumeMeetingRoomRecording('room-e2ee-2', user, provider, { E2EEEnabled: false }),
    ).rejects.toMatchObject({ Code: E2EE_RECORDING_UNSUPPORTED });
    expect(h.startRoomRecording).not.toHaveBeenCalled();
  });
});

describe('PauseMeetingRoomRecording cross-meeting authorization (P0-1)', () => {
  const providerWithRunView = { RunView: h.runView, GetEntityObject: vi.fn() } as unknown as IMetadataProvider;

  beforeEach(() => {
    vi.clearAllMocks();
    h.runView.mockResolvedValue({ Success: true, Results: [] });
    h.getRoomForEgress.mockResolvedValue(undefined);
  });

  it('refuses with FORBIDDEN when supplied EgressID belongs to a different meeting segment without calling LiveKit', async () => {
    // 1. resolveMeetingIdByRoomName('room-attacker') -> mtg-attacker
    // 2. MeetingRecordingSegment lookup by EgressID='eg-victim' -> belongs to mtg-victim!
    h.runView
      .mockResolvedValueOnce({ Success: true, Results: [{ ID: 'mtg-attacker' }] })
      .mockResolvedValueOnce({
        Success: true,
        Results: [{ ID: 'seg-victim', MeetingID: 'mtg-victim', EgressID: 'eg-victim', SegmentIndex: 1, RecordingMode: 'Composite' }],
      });

    await expect(
      PauseMeetingRoomRecording('room-attacker', 'eg-victim', user, providerWithRunView),
    ).rejects.toThrow(/FORBIDDEN/);
    expect(h.pauseRecording).not.toHaveBeenCalled();
  });

  it('refuses with FORBIDDEN when LiveKit reports the EgressID belongs to another room', async () => {
    h.runView
      .mockResolvedValueOnce({ Success: true, Results: [{ ID: 'mtg-attacker' }] })
      .mockResolvedValueOnce({ Success: true, Results: [] });
    h.getRoomForEgress.mockResolvedValueOnce('room-victim');

    await expect(
      PauseMeetingRoomRecording('room-attacker', 'eg-victim-live', user, providerWithRunView),
    ).rejects.toThrow(/FORBIDDEN/);
    expect(h.pauseRecording).not.toHaveBeenCalled();
  });

  it('allows pausing when segment MeetingID and LiveKit room both match the authorized room', async () => {
    h.runView
      .mockResolvedValueOnce({ Success: true, Results: [{ ID: 'mtg-owner' }] })
      .mockResolvedValueOnce({
        Success: true,
        Results: [{ ID: 'seg-1', MeetingID: 'mtg-owner', EgressID: 'eg-owner-1', SegmentIndex: 1, RecordingMode: 'Composite' }],
      });
    h.getRoomForEgress.mockResolvedValueOnce('room-owner');

    const res = await PauseMeetingRoomRecording('room-owner', 'eg-owner-1', user, providerWithRunView);
    expect(res.EgressID).toBe('eg-owner-1');
    expect(res.RoomName).toBe('room-owner');
    expect(h.pauseRecording).toHaveBeenCalledTimes(1);
  });
});

describe('GetMeetingRecordingStorageStatus redaction (P2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env[MEETING_RECORDING_STORAGE_PROVIDER_ENV] = 'prov-s3-secret';
    h.resolveAccount.mockReturnValue('acct-1');
    h.getAccountWithProvider.mockReturnValue({
      account: { ID: 'acct-1', Name: 'Prod-Internal-Bucket' },
      provider: { Name: 'Internal AWS S3', ServerDriverKey: 'AWS S3 Storage' },
    });
  });

  afterEach(() => {
    delete process.env[MEETING_RECORDING_STORAGE_PROVIDER_ENV];
  });

  it('redacts internal provider/account names, driver key, and raw exceptions for non-admin users', async () => {
    const regularUser = { ID: 'u-regular', Name: 'Regular', Type: 'User', UserRoles: [{ Role: 'UI' }] } as unknown as UserInfo;
    const status = await GetMeetingRecordingStorageStatus(regularUser, provider);
    expect(status.Configured).toBe(true);
    expect(status.SupportedForLiveKitEgress).toBe(true);
    expect(status.ProviderID).toBeUndefined();
    expect(status.ProviderName).toBeUndefined();
    expect(status.AccountName).toBeUndefined();
    expect(status.DriverKey).toBeUndefined();

    // Exception path must never leak raw error text to non-admin callers
    h.engineConfig.mockRejectedValueOnce(new Error('SQL credential decrypt failed at vault://secret'));
    const errStatus = await GetMeetingRecordingStorageStatus(regularUser, provider);
    expect(errStatus.Configured).toBe(false);
    expect(errStatus.WarningMessage).not.toContain('vault://secret');
    expect(errStatus.ProviderID).toBeUndefined();
  });

  it('returns full provider/account diagnostics to Owner/Admin users', async () => {
    const adminUser = { ID: 'u-admin', Name: 'Admin', Type: 'Owner', UserRoles: [{ Role: 'Administrator' }] } as unknown as UserInfo;
    const status = await GetMeetingRecordingStorageStatus(adminUser, provider);
    expect(status.Configured).toBe(true);
    expect(status.ProviderName).toBe('Internal AWS S3');
    expect(status.AccountName).toBe('Prod-Internal-Bucket');
    expect(status.DriverKey).toBe('AWS S3 Storage');
  });
});
