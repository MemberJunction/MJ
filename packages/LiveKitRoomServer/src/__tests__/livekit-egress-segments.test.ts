import { describe, expect, it, vi } from 'vitest';
import type { EgressInfo } from 'livekit-server-sdk';
import {
  E2EE_RECORDING_UNSUPPORTED,
  E2EERecordingUnsupportedError,
  InMemoryLiveKitRoomRegistryStore,
  LiveKitEgressService,
  LiveKitRoomRegistryService,
  LiveKitWebhookDispatcher,
  NormalizeRecordingMode,
  RecordingMimeTypeForMode,
  type EgressClientLike,
  type EgressS3Sink,
  type LiveKitRoomWebhookEvent,
} from '../index';

const TEST_S3_SINK: EgressS3Sink = {
  Kind: 'S3',
  Bucket: 'mj-meet-recordings',
  Region: 'us-east-1',
  AccessKey: 'AKIA-TEST',
  Secret: 'SECRET-TEST',
};

function makeEgressInfo(overrides: Partial<EgressInfo> = {}): EgressInfo {
  return {
    egressId: 'EG_DEFAULT',
    roomName: 'mj-mtg-room-1',
    status: 1,
    fileResults: [],
    ...overrides,
  } as unknown as EgressInfo;
}

describe('LiveKitEgressService — multi-segment pause/resume, AudioOnly, E2EE refusal & storage config', () => {
  it('supports Start -> Pause -> Resume -> Stop creating 2 ordered segments cleanly', async () => {
    let callCount = 0;
    const startMock = vi.fn(async (roomName: string, _output: unknown, _opts: unknown) => {
      callCount++;
      return makeEgressInfo({ egressId: `EG_SEG_${callCount}`, roomName, status: 1 });
    });
    const stopMock = vi.fn(async (egressId: string) =>
      makeEgressInfo({
        egressId,
        roomName: 'mj-mtg-room-1',
        status: 3,
        fileResults: [
          {
            filename: `mj-mtg-room-1/${egressId}.mp4`,
            size: BigInt(1024 * 500),
            duration: BigInt(45_000_000_000),
          },
        ] as unknown as EgressInfo['fileResults'],
      }),
    );
    const listMock = vi.fn(async () => [makeEgressInfo({ egressId: 'EG_SEG_1', roomName: 'mj-mtg-room-1', status: 1 })]);

    const client: EgressClientLike = {
      startRoomCompositeEgress: startMock as unknown as EgressClientLike['startRoomCompositeEgress'],
      stopEgress: stopMock as unknown as EgressClientLike['stopEgress'],
      listEgress: listMock as unknown as EgressClientLike['listEgress'],
    };

    const service = new LiveKitEgressService(
      { ServerUrl: 'wss://lk.example.com', ApiKey: 'k', ApiSecret: 's' },
      client,
    );

    const seg1 = await service.StartRoomRecording({
      RoomName: 'mj-mtg-room-1',
      Storage: TEST_S3_SINK,
      RecordingMode: 'Composite',
    });
    expect(seg1.EgressID).toBe('EG_SEG_1');
    expect(seg1.SegmentIndex).toBe(1);
    expect(seg1.RecordingMode).toBe('Composite');
    expect(seg1.MimeType).toBe('video/mp4');

    const paused = await service.PauseRecording({
      RoomName: 'mj-mtg-room-1',
      EgressID: seg1.EgressID,
    });
    expect(paused.Paused).toBe(true);
    expect(paused.SegmentIndex).toBe(1);
    expect(paused.NextSegmentIndex).toBe(2);
    expect(paused.OutputDurationMs).toBe(45_000);
    expect(paused.OutputSizeBytes).toBe(512_000);
    expect(service.GetPausedState('mj-mtg-room-1')?.LastSegmentIndex).toBe(1);

    const seg2 = await service.ResumeRecording({
      RoomName: 'mj-mtg-room-1',
      Storage: TEST_S3_SINK,
    });
    expect(seg2.EgressID).toBe('EG_SEG_2');
    expect(seg2.SegmentIndex).toBe(2);
    expect(seg2.RecordingMode).toBe('Composite');
    expect(service.GetPausedState('mj-mtg-room-1')).toBeUndefined();

    const stopped = await service.StopRecording(seg2.EgressID);
    expect(stopped.EgressID).toBe('EG_SEG_2');
    expect(stopped.OutputLocation).toBe('mj-mtg-room-1/EG_SEG_2.mp4');
    expect(startMock).toHaveBeenCalledTimes(2);
    expect(stopMock).toHaveBeenCalledTimes(2);
  });

  it('passes audioOnly: true to LiveKit startRoomCompositeEgress when RecordingMode is AudioOnly', async () => {
    const startMock = vi.fn(async (roomName: string, _output: unknown, _opts: unknown) =>
      makeEgressInfo({ egressId: 'EG_AUDIO_1', roomName }),
    );
    const client: EgressClientLike = {
      startRoomCompositeEgress: startMock as unknown as EgressClientLike['startRoomCompositeEgress'],
      stopEgress: vi.fn() as unknown as EgressClientLike['stopEgress'],
      listEgress: vi.fn() as unknown as EgressClientLike['listEgress'],
    };

    const service = new LiveKitEgressService(
      { ServerUrl: 'wss://lk.example.com', ApiKey: 'k', ApiSecret: 's' },
      client,
    );

    const started = await service.StartRoomRecording({
      RoomName: 'mj-mtg-audio',
      Storage: TEST_S3_SINK,
      RecordingMode: 'AudioOnly',
    });

    expect(started.RecordingMode).toBe('AudioOnly');
    expect(started.MimeType).toBe('audio/mp4');
    expect(startMock).toHaveBeenCalledTimes(1);
    const callOpts = startMock.mock.calls[0][2] as { layout?: string; audioOnly?: boolean };
    expect(callOpts.audioOnly).toBe(true);
  });

  it('refuses starting or resuming cloud recording with E2EE_RECORDING_UNSUPPORTED when E2EE is enabled', async () => {
    const startMock = vi.fn();
    const client: EgressClientLike = {
      startRoomCompositeEgress: startMock as unknown as EgressClientLike['startRoomCompositeEgress'],
      stopEgress: vi.fn() as unknown as EgressClientLike['stopEgress'],
      listEgress: vi.fn() as unknown as EgressClientLike['listEgress'],
    };

    const service = new LiveKitEgressService(
      { ServerUrl: 'wss://lk.example.com', ApiKey: 'k', ApiSecret: 's' },
      client,
    );

    await expect(
      service.StartRoomRecording({
        RoomName: 'mj-mtg-e2ee',
        Storage: TEST_S3_SINK,
        E2EEEnabled: true,
      }),
    ).rejects.toMatchObject({
      name: 'E2EERecordingUnsupportedError',
      Code: E2EE_RECORDING_UNSUPPORTED,
    });

    await expect(
      service.ResumeRecording({
        RoomName: 'mj-mtg-e2ee',
        Storage: TEST_S3_SINK,
        E2EEEnabled: true,
      }),
    ).rejects.toBeInstanceOf(E2EERecordingUnsupportedError);

    expect(startMock).not.toHaveBeenCalled();
  });

  it('reports recording storage config status accurately for missing, unsupported, and valid providers', async () => {
    const unconfigured = await LiveKitEgressService.GetRecordingStorageStatus({ Env: {} });
    expect(unconfigured.Configured).toBe(false);
    expect(unconfigured.SupportedForLiveKitEgress).toBe(false);
    expect(unconfigured.WarningMessage).toContain('MJ_MEETING_RECORDING_STORAGE_PROVIDER');

    const unsupported = await LiveKitEgressService.GetRecordingStorageStatus({
      Env: { MJ_MEETING_RECORDING_STORAGE_PROVIDER: 'prov-box' },
      ResolveProviderAccount: async () => ({
        ProviderID: 'prov-box',
        ProviderName: 'Box',
        DriverKey: 'Box Storage',
        AccountID: 'acct-1',
        AccountName: 'Corp Box',
      }),
    });
    expect(unsupported.Configured).toBe(false);
    expect(unsupported.SupportedForLiveKitEgress).toBe(false);
    expect(unsupported.WarningMessage).toContain('Box Storage');

    const valid = await LiveKitEgressService.GetRecordingStorageStatus({
      Env: { MJ_MEETING_RECORDING_STORAGE_PROVIDER: 'prov-s3' },
      ResolveProviderAccount: async () => ({
        ProviderID: 'prov-s3',
        ProviderName: 'AWS S3',
        DriverKey: 'AWS S3 Storage',
        AccountID: 'acct-s3',
        AccountName: 'Meet Recordings S3',
      }),
    });
    expect(valid.Configured).toBe(true);
    expect(valid.SupportedForLiveKitEgress).toBe(true);
    expect(valid.AccountName).toBe('Meet Recordings S3');
    expect(valid.WarningMessage).toBeUndefined();
  });

  it('handles duplicate egress_ended webhook delivery idempotently without double-invoking handler', async () => {
    const dispatcher = LiveKitWebhookDispatcher.Instance;
    dispatcher.ResetForTesting();

    const egressHandler = vi.fn(async () => ({
      Success: true,
      RecordingFileID: 'file-seg-1',
      SegmentID: 'seg-1',
      SegmentIndex: 1,
    }));
    dispatcher.SetEgressEndedHandler(egressHandler);

    const event1: LiveKitRoomWebhookEvent = {
      EventID: 'EV_1',
      Event: 'egress_ended',
      RoomName: 'mj-mtg-idempotent',
      ParticipantIdentity: '',
      IsSipParticipant: false,
      Egress: {
        EgressID: 'EG_DUP_1',
        RoomName: 'mj-mtg-idempotent',
        Status: 3,
        IsCompleted: true,
        IsFailed: false,
        OutputLocation: 'mj-mtg-idempotent/seg-1.mp4',
        OutputSizeBytes: 2048,
        OutputDurationMs: 12000,
      },
    };
    const event2: LiveKitRoomWebhookEvent = {
      ...event1,
      EventID: 'EV_2', // Different webhook delivery ID for the SAME EgressID
    };

    await dispatcher.Dispatch(event1);
    await dispatcher.Dispatch(event2);

    expect(egressHandler).toHaveBeenCalledTimes(1);
    dispatcher.ResetForTesting();
  });

  it('normalizes recording mode strings and maps MIME types cleanly', () => {
    expect(NormalizeRecordingMode('audio_only')).toBe('AudioOnly');
    expect(NormalizeRecordingMode('PerTrack')).toBe('PerTrack');
    expect(NormalizeRecordingMode(undefined)).toBe('Composite');
    expect(RecordingMimeTypeForMode('AudioOnly')).toBe('audio/mp4');
    expect(RecordingMimeTypeForMode('Composite')).toBe('video/mp4');
  });

  it('refuses StartRoomRecording and ResumeRecording via server-side E2EE state even when caller passes E2EEEnabled: false (P1-4)', async () => {
    const startMock = vi.fn();
    const client: EgressClientLike = {
      startRoomCompositeEgress: startMock as unknown as EgressClientLike['startRoomCompositeEgress'],
      stopEgress: vi.fn() as unknown as EgressClientLike['stopEgress'],
      listEgress: vi.fn() as unknown as EgressClientLike['listEgress'],
    };

    const serverE2EEChecker = vi.fn(async (roomName: string) => roomName === 'mj-mtg-e2ee-server');
    const service = new LiveKitEgressService(
      { ServerUrl: 'wss://lk.example.com', ApiKey: 'k', ApiSecret: 's' },
      client,
      serverE2EEChecker,
    );

    await expect(
      service.StartRoomRecording({
        RoomName: 'mj-mtg-e2ee-server',
        Storage: TEST_S3_SINK,
        E2EEEnabled: false,
      }),
    ).rejects.toMatchObject({ Code: E2EE_RECORDING_UNSUPPORTED });

    await expect(
      service.ResumeRecording({
        RoomName: 'mj-mtg-e2ee-server',
        Storage: TEST_S3_SINK,
      }),
    ).rejects.toBeInstanceOf(E2EERecordingUnsupportedError);

    expect(startMock).not.toHaveBeenCalled();
    expect(serverE2EEChecker).toHaveBeenCalledTimes(2);
  });

  it('refuses PauseRecording with FORBIDDEN when explicit EgressID belongs to a different room (P0-1)', async () => {
    const stopMock = vi.fn();
    const listMock = vi.fn(async () => [makeEgressInfo({ egressId: 'EG_VICTIM', roomName: 'mj-mtg-victim-room', status: 1 })]);
    const client: EgressClientLike = {
      startRoomCompositeEgress: vi.fn() as unknown as EgressClientLike['startRoomCompositeEgress'],
      stopEgress: stopMock as unknown as EgressClientLike['stopEgress'],
      listEgress: listMock as unknown as EgressClientLike['listEgress'],
    };

    const service = new LiveKitEgressService(
      { ServerUrl: 'wss://lk.example.com', ApiKey: 'k', ApiSecret: 's' },
      client,
    );

    await expect(
      service.PauseRecording({ RoomName: 'mj-mtg-attacker-room', EgressID: 'EG_VICTIM' }),
    ).rejects.toThrow(/FORBIDDEN/);
    expect(stopMock).not.toHaveBeenCalled();
  });

  it('persists and reads server-authoritative room E2EE state via LiveKitRoomRegistryService (P1-4)', async () => {
    const store = new InMemoryLiveKitRoomRegistryStore();
    const prevStore = LiveKitRoomRegistryService.Instance.GetStore();
    LiveKitRoomRegistryService.Instance.SetStore(store);
    try {
      expect(await LiveKitRoomRegistryService.Instance.IsRoomE2EE('mj-mtg-reg-e2ee')).toBe(false);
      await LiveKitRoomRegistryService.Instance.SetRoomE2EE('mj-mtg-reg-e2ee', true);
      expect(await LiveKitRoomRegistryService.Instance.IsRoomE2EE('mj-mtg-reg-e2ee')).toBe(true);
      await LiveKitRoomRegistryService.Instance.SetRoomE2EE('mj-mtg-reg-e2ee', false);
      expect(await LiveKitRoomRegistryService.Instance.IsRoomE2EE('mj-mtg-reg-e2ee')).toBe(false);
    } finally {
      LiveKitRoomRegistryService.Instance.SetStore(prevStore);
    }
  });
});
