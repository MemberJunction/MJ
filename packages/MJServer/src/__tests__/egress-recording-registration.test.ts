import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { StartRecordingParams, StartTrackRecordingParams } from '@memberjunction/livekit-room-server';

// ── Mocks ──────────────────────────────────────────────────────────────────

const h = vi.hoisted(() => ({
  runView: vi.fn(),
  engineConfig: vi.fn(async () => undefined),
  getAccountWithProvider: vi.fn(),
  getDriver: vi.fn(),
  resolveAccountStorageConfig: vi.fn(),
  uploadFile: vi.fn(async () => ({ FileID: 'copied-file', StoragePath: 'meeting-recordings/2026/copied.ogg' })),
  getObject: vi.fn(async () => Buffer.from('egress-bytes')),
  startRoomRecording: vi.fn(async (params: StartRecordingParams) => ({
    EgressID: 'eg-room-1',
    RoomName: params.RoomName,
    Status: 'EGRESS_ACTIVE',
  })),
  startTrackRecording: vi.fn(async (params: StartTrackRecordingParams) => ({
    EgressID: 'eg-track-1',
    RoomName: params.RoomName,
    TrackID: params.TrackID,
    Status: 'EGRESS_ACTIVE',
  })),
  stopRecording: vi.fn(async (egressId: string) => ({
    EgressID: egressId,
    RoomName: 'call-room-1',
    Status: 'EGRESS_COMPLETE',
    OutputLocation: 'tenant-1/call-room-1/tracks/TR_1.ogg',
    OutputSizeBytes: 8192,
  })),
  pauseRecording: vi.fn(async (params: { RoomName: string; EgressID?: string; RecordingMode?: string }) => ({
    EgressID: params.EgressID ?? 'eg-room-1',
    RoomName: params.RoomName,
    Status: 'EGRESS_COMPLETE',
    OutputLocation: `tenant-1/${params.RoomName}/seg-1.mp4`,
    OutputSizeBytes: 4096,
    RecordingMode: params.RecordingMode ?? 'Composite',
  })),
  getRoomForEgress: vi.fn(async () => null as string | null),
  accountsByProvider: new Map<string, Array<{ ID: string }>>(),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();
  class RunView {
    static FromMetadataProvider() {
      return { RunView: h.runView };
    }
    RunView = h.runView;
  }
  return { ...actual, RunView, LogError: vi.fn(), LogStatus: vi.fn() };
});

vi.mock('@memberjunction/storage', () => ({
  FileStorageEngine: {
    Instance: {
      Config: h.engineConfig,
      GetAccountsByProviderID: (id: string) => h.accountsByProvider.get(id) ?? [],
      GetAccountWithProvider: h.getAccountWithProvider,
      GetDriver: h.getDriver,
      UploadFile: h.uploadFile,
    },
  },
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
  };
});

import {
  RegisterEgressRecordingFile,
  RegisterMeetingRecordingFile,
  ResolveRecordingContentType,
  type EgressRecordingResult,
} from '../resolvers/meetingRecordingRegistration';
import {
  MEETING_RECORDING_STORAGE_PROVIDER_ENV,
  PauseMeetingRoomRecording,
  ResumeMeetingRoomRecording,
  StartAudioOnlyRoomRecording,
  StartMeetingRoomRecording,
  StartTrackEgressRecording,
  StopAndRegisterEgressRecording,
} from '../resolvers/meetingRecordingStorage';
import { WireLiveKitWebhookEgressHandler } from '../rest/LiveKitWebhookHandler';
import {
  E2EERecordingUnsupportedError,
  LiveKitWebhookDispatcher,
  LiveKitWebhookParser,
} from '@memberjunction/livekit-room-server';

// ── Fakes ──────────────────────────────────────────────────────────────────

const user = { ID: 'U-1', Name: 'Supervisor', Email: 'supervisor@example.com' } as UserInfo;

interface FakeEntityFields {
  UserID?: string;
  Name?: string;
  TypeID?: string;
  ExternalID?: string;
  ApplicationScope?: string;
  RecordingFileID?: string;
  EgressID?: string;
  ContentType?: string;
  ProviderID?: string;
  ProviderKey?: string;
  Status?: string;
  MeetingID?: string;
  FileID?: string | null;
  SegmentIndex?: number;
  RecordingMode?: string;
}

class FakeEntity {
  public fields: FakeEntityFields = {};
  public ID = 'new-id';
  public saved = false;
  public loadedID: string | null = null;

  constructor(
    public readonly kind: 'conversation' | 'file' | 'segment' | string,
    private readonly saveResult = true,
    private readonly loadResult = true,
  ) {}

  NewRecord(): void {}

  async Load(id: string): Promise<boolean> {
    this.loadedID = id;
    return this.loadResult;
  }

  async Save(): Promise<boolean> {
    this.saved = this.saveResult;
    return this.saveResult;
  }

  get LatestResult(): { CompleteMessage: string } {
    return { CompleteMessage: 'mock save failure' };
  }

  // Conversation properties
  set UserID(v: string) {
    this.fields.UserID = v;
  }
  set Name(v: string) {
    this.fields.Name = v;
  }
  set TypeID(v: string) {
    this.fields.TypeID = v;
  }
  set ExternalID(v: string) {
    this.fields.ExternalID = v;
  }
  set ApplicationScope(v: string) {
    this.fields.ApplicationScope = v;
  }
  set RecordingFileID(v: string) {
    this.fields.RecordingFileID = v;
  }
  get RecordingFileID(): string {
    return this.fields.RecordingFileID as string;
  }
  set EgressID(v: string) {
    this.fields.EgressID = v;
  }
  get EgressID(): string {
    return this.fields.EgressID as string;
  }

  // File properties
  set ContentType(v: string) {
    this.fields.ContentType = v;
  }
  set ProviderID(v: string) {
    this.fields.ProviderID = v;
  }
  set ProviderKey(v: string) {
    this.fields.ProviderKey = v;
  }
  set Status(v: string) {
    this.fields.Status = v;
  }
  get Status(): string | undefined {
    return this.fields.Status;
  }
  set MeetingID(v: string) {
    this.fields.MeetingID = v;
  }
  get MeetingID(): string | undefined {
    return this.fields.MeetingID;
  }
  set FileID(v: string | null) {
    this.fields.FileID = v;
  }
  get FileID(): string | null | undefined {
    return this.fields.FileID;
  }
  set SegmentIndex(v: number) {
    this.fields.SegmentIndex = v;
  }
  get SegmentIndex(): number | undefined {
    return this.fields.SegmentIndex;
  }
  set RecordingMode(v: string) {
    this.fields.RecordingMode = v;
  }
  get RecordingMode(): string | undefined {
    return this.fields.RecordingMode;
  }
}

function makeProvider(opts?: { fileSaveOk?: boolean; conversationLoadOk?: boolean; conversationSaveOk?: boolean }) {
  const created: { conversation: FakeEntity[]; file: FakeEntity[] } = { conversation: [], file: [] };
  let fileSeq = 0;

  const provider = {
    GetEntityObject: vi.fn(async (entityName: string) => {
      if (entityName === 'MJ: Files') {
        const f = new FakeEntity('file', opts?.fileSaveOk ?? true, true);
        f.ID = `file-rec-${++fileSeq}`;
        created.file.push(f);
        return f;
      }
      const c = new FakeEntity('conversation', opts?.conversationSaveOk ?? true, opts?.conversationLoadOk ?? true);
      c.ID = 'conv-created-1';
      created.conversation.push(c);
      return c;
    }),
  } as IMetadataProvider;

  return { provider, created };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.runView.mockResolvedValue({ Success: true, Results: [] });
  h.accountsByProvider = new Map([
    ['aaaa1111-1111-1111-1111-111111111111', [{ ID: 'acct-sink' }]],
    ['bbbb2222-2222-2222-2222-222222222222', [{ ID: 'acct-canonical' }]],
  ]);
  h.getAccountWithProvider.mockReturnValue({
    account: { ID: 'acct-sink', Name: 'S3 Recordings' },
    provider: { ServerDriverKey: 'AWS S3 Storage' },
  });
  h.resolveAccountStorageConfig.mockResolvedValue({
    Source: 'Credential',
    Values: { defaultBucket: 'recordings', region: 'us-east-1', accessKeyID: 'AKIA', secretAccessKey: 'shh' },
  });
  h.getDriver.mockResolvedValue({
    GetStorageKey: (name: string) => `tenant-1/${name}`,
    GetObject: h.getObject,
  });
  process.env[MEETING_RECORDING_STORAGE_PROVIDER_ENV] = 'aaaa1111-1111-1111-1111-111111111111';
  delete process.env.MJ_MEETING_RECORDING_CANONICAL_STORAGE_PROVIDER;
});

afterEach(() => {
  delete process.env[MEETING_RECORDING_STORAGE_PROVIDER_ENV];
  delete process.env.MJ_MEETING_RECORDING_CANONICAL_STORAGE_PROVIDER;
});

describe('Canonical Egress Recording Registration', () => {
  describe('ResolveRecordingContentType', () => {
    it('resolves MIME types across composite, audio-only, and per-track outputs', () => {
      expect(ResolveRecordingContentType({ EgressID: 'e1', RoomName: 'r1', OutputLocation: 'r1/video.mp4' })).toBe('video/mp4');
      expect(ResolveRecordingContentType({ EgressID: 'e2', RoomName: 'r1', OutputLocation: 'r1/audio.ogg', RecordingMode: 'AudioOnly' })).toBe('audio/ogg');
      expect(ResolveRecordingContentType({ EgressID: 'e3', RoomName: 'r1', OutputLocation: 'r1/audio.mp4', RecordingMode: 'AudioOnly' })).toBe('audio/mp4');
      expect(ResolveRecordingContentType({ EgressID: 'e4', RoomName: 'r1', OutputLocation: 'r1/track.ogg', RecordingMode: 'PerTrack' })).toBe('audio/ogg');
      expect(
        ResolveRecordingContentType({
          EgressID: 'e5',
          RoomName: 'r1',
          OutputLocation: 'r1/track.bin',
          RecordingMode: 'PerTrack',
          ContentType: 'audio/opus',
        }),
      ).toBe('audio/opus');
    });
  });

  describe('RegisterEgressRecordingFile', () => {
    it('registers a composite MP4 recording into MJ: Files without creating a Conversation when none is requested', async () => {
      const { provider, created } = makeProvider();
      const result = await RegisterEgressRecordingFile(
        {
          EgressID: 'eg-comp-1',
          RoomName: 'call-room-10',
          OutputLocation: 'tenant-1/call-room-10/composite.mp4',
          OutputSizeBytes: 102400,
          RecordingMode: 'Composite',
        },
        user,
        provider,
      );

      expect(result).toEqual({
        Success: true,
        RecordingFileID: 'file-rec-1',
        ProviderID: 'aaaa1111-1111-1111-1111-111111111111',
        ProviderKey: 'tenant-1/call-room-10/composite.mp4',
        ContentType: 'video/mp4',
      });
      expect(created.file).toHaveLength(1);
      expect(created.file[0].fields.ContentType).toBe('video/mp4');
      expect(created.file[0].fields.Status).toBe('Uploaded');
      expect(created.file[0].fields.Name).toMatch(/^Meeting Recording — call-room-10 — \d{4}-\d{2}-\d{2}$/);
      expect(created.conversation).toHaveLength(0);
    });

    it('registers an audio-only OGG recording into MJ: Files and returns RecordingFileID', async () => {
      const { provider, created } = makeProvider();
      const result = await RegisterEgressRecordingFile(
        {
          EgressID: 'eg-audio-1',
          RoomName: 'call-room-20',
          OutputLocation: 'tenant-1/call-room-20/audio.ogg',
          RecordingMode: 'AudioOnly',
        },
        user,
        provider,
      );

      expect(result.Success).toBe(true);
      expect(result.RecordingFileID).toBe('file-rec-1');
      expect(result.ContentType).toBe('audio/ogg');
      expect(created.file[0].fields.ContentType).toBe('audio/ogg');
      expect(created.file[0].fields.Name).toMatch(/^Audio Recording — call-room-20 — /);
    });

    it('registers a per-track recording into MJ: Files with TrackID metadata and never stamps Conversations', async () => {
      const { provider, created } = makeProvider();
      const result = await RegisterEgressRecordingFile(
        {
          EgressID: 'eg-trk-1',
          RoomName: 'call-room-30',
          OutputLocation: 'tenant-1/call-room-30/tracks/TR_caller.ogg',
          RecordingMode: 'PerTrack',
          TrackID: 'TR_caller',
        },
        user,
        provider,
        { ConversationID: 'conv-explicit-9' },
      );

      expect(result.Success).toBe(true);
      expect(result.RecordingFileID).toBe('file-rec-1');
      expect(result.ConversationID).toBeUndefined();
      expect(result.ContentType).toBe('audio/ogg');

      expect(created.file[0].fields.Name).toMatch(/^Track Recording \(TR_caller\) — call-room-30 — /);
      expect(created.conversation).toHaveLength(0);
    });

    it('treats case-differing canonical and sink UUIDs as identical (no copy across SQL Server/PG casing)', async () => {
      process.env.MJ_MEETING_RECORDING_CANONICAL_STORAGE_PROVIDER = 'AAAA1111-1111-1111-1111-111111111111';
      const { provider } = makeProvider();

      const result = await RegisterEgressRecordingFile(
        {
          EgressID: 'eg-uuid-case',
          RoomName: 'call-room-uuid',
          OutputLocation: 'tenant-1/call-room-uuid/audio.ogg',
          RecordingMode: 'AudioOnly',
        },
        user,
        provider,
      );

      expect(result.Success).toBe(true);
      expect(h.getObject).not.toHaveBeenCalled();
      expect(h.uploadFile).not.toHaveBeenCalled();
    });

    it('copies audio-only OGG bytes into a differing canonical provider preserving audio/ogg mimeType', async () => {
      process.env.MJ_MEETING_RECORDING_CANONICAL_STORAGE_PROVIDER = 'bbbb2222-2222-2222-2222-222222222222';
      const { provider, created } = makeProvider();

      const result = await RegisterEgressRecordingFile(
        {
          EgressID: 'eg-copy-ogg',
          RoomName: 'call-room-box',
          OutputLocation: 'tenant-1/call-room-box/audio.ogg',
          RecordingMode: 'AudioOnly',
        },
        user,
        provider,
      );

      expect(result.Success).toBe(true);
      expect(h.getObject).toHaveBeenCalledWith({ fullPath: 'tenant-1/call-room-box/audio.ogg' });
      expect(h.uploadFile).toHaveBeenCalledWith(
        expect.objectContaining({
          fileName: 'audio.ogg',
          mimeType: 'audio/ogg',
          storageAccountId: 'acct-canonical',
        }),
      );
      expect(created.file[0].fields.ProviderID).toBe('bbbb2222-2222-2222-2222-222222222222');
      expect(created.file[0].fields.ProviderKey).toBe('meeting-recordings/2026/copied.ogg');
    });

    it('returns non-throwing failure when OutputLocation is blank or missing', async () => {
      const { provider } = makeProvider();
      const res = await RegisterEgressRecordingFile({ EgressID: 'eg-empty', RoomName: 'r1', OutputLocation: '   ' }, user, provider);
      expect(res.Success).toBe(false);
      expect(res.ErrorMessage).toMatch(/no output/i);
    });
  });

  describe('RegisterMeetingRecordingFile delegation to RegisterEgressRecordingFile', () => {
    it('delegates composite, audio-only, and per-track meeting recordings with Meeting-Room Conversation resolution', async () => {
      h.runView.mockResolvedValue({ Success: true, Results: [] });
      const { provider, created } = makeProvider();

      const audioEgress: EgressRecordingResult = {
        EgressID: 'eg-mtg-audio',
        RoomName: 'mj-mtg-1',
        OutputLocation: 'tenant-1/mj-mtg-1/audio.ogg',
        RecordingMode: 'AudioOnly',
      };
      const audioRes = await RegisterMeetingRecordingFile(audioEgress, user, provider);
      expect(audioRes.Success).toBe(true);
      expect(audioRes.RecordingFileID).toBe('file-rec-1');
      expect(audioRes.ConversationID).toBe('conv-created-1');
      expect(created.file[0].fields.ContentType).toBe('audio/ogg');

      const trackRes = await RegisterMeetingRecordingFile(
        {
          EgressID: 'eg-mtg-trk',
          RoomName: 'mj-mtg-1',
          OutputLocation: 'tenant-1/mj-mtg-1/tracks/TR_agent.ogg',
          RecordingMode: 'PerTrack',
          TrackID: 'TR_agent',
        },
        user,
        provider,
      );
      expect(trackRes.Success).toBe(true);
      expect(trackRes.RecordingFileID).toBe('file-rec-2');
      expect(created.file[1].fields.Name).toMatch(/^Track Recording \(TR_agent\) — mj-mtg-1 — /);
    });
  });

  describe('meetingRecordingStorage composite, audio-only, per-track, and stop-and-register flows', () => {
    it('starts composite, audio-only, and per-track recordings with canonical storage sink and keys', async () => {
      await StartMeetingRoomRecording('call-room-1', user, {} as IMetadataProvider, undefined, {
        RecordingMode: 'AudioOnly',
        FileType: 'OGG',
      });
      expect(h.startRoomRecording).toHaveBeenCalledWith(
        expect.objectContaining({
          RoomName: 'call-room-1',
          RecordingMode: 'AudioOnly',
          FileType: 'OGG',
          Filepath: expect.stringMatching(/^tenant-1\/call-room-1\/seg-1-\d+\.ogg$/),
        }),
      );

      await StartAudioOnlyRoomRecording({ RoomName: 'call-room-2', FileType: 'MP4', FileName: 'voice.mp4' }, user, {} as IMetadataProvider);
      expect(h.startRoomRecording).toHaveBeenLastCalledWith(
        expect.objectContaining({
          RoomName: 'call-room-2',
          RecordingMode: 'AudioOnly',
          FileType: 'MP4',
          Filepath: expect.stringMatching(/^tenant-1\/call-room-2\/voice-\d+-\d+\.mp4$/),
        }),
      );

      const trkInfo = await StartTrackEgressRecording(
        { RoomName: 'call-room-3', TrackID: 'TR_caller_99', DisableManifest: true },
        user,
        {} as IMetadataProvider,
      );
      expect(trkInfo.TrackID).toBe('TR_caller_99');
      expect(h.startTrackRecording).toHaveBeenCalledWith(
        expect.objectContaining({
          RoomName: 'call-room-3',
          TrackID: 'TR_caller_99',
          DisableManifest: true,
          Filepath: expect.stringMatching(/^tenant-1\/call-room-3\/tracks\/TR_caller_99-\d+\.ogg$/),
        }),
      );
    });

    it('stops an active egress and registers it via RegisterEgressRecordingFile returning RecordingFileID', async () => {
      const { provider, created } = makeProvider();
      const result = await StopAndRegisterEgressRecording(
        {
          EgressID: 'eg-stop-1',
          RecordingMode: 'PerTrack',
          TrackID: 'TR_1',
        },
        user,
        provider,
      );

      expect(h.stopRecording).toHaveBeenCalledWith('eg-stop-1');
      expect(result.Success).toBe(true);
      expect(result.RecordingFileID).toBe('file-rec-1');
      expect(result.ContentType).toBe('audio/ogg');
      expect(created.file[0].fields.ProviderKey).toBe('tenant-1/call-room-1/tracks/TR_1.ogg');
    });

    it('generates distinct storage keys when StartAudioOnlyRoomRecording is called twice with the same FileName', async () => {
      await StartAudioOnlyRoomRecording({ RoomName: 'call-room-dup', FileType: 'OGG', FileName: 'call-audio.ogg' }, user, {} as IMetadataProvider);
      const firstPath = h.startRoomRecording.mock.calls.at(-1)?.[0]?.Filepath;
      await StartAudioOnlyRoomRecording({ RoomName: 'call-room-dup', FileType: 'OGG', FileName: 'call-audio.ogg' }, user, {} as IMetadataProvider);
      const secondPath = h.startRoomRecording.mock.calls.at(-1)?.[0]?.Filepath;

      expect(firstPath).toMatch(/^tenant-1\/call-room-dup\/call-audio-\d+-\d+\.ogg$/);
      expect(secondPath).toMatch(/^tenant-1\/call-room-dup\/call-audio-\d+-\d+\.ogg$/);
      expect(secondPath).not.toBe(firstPath);
    });

    it('refuses E2EE rooms and sanitizes traversal/template paths across all three recording starters', async () => {
      await expect(
        StartMeetingRoomRecording('room-e2ee', user, {} as IMetadataProvider, undefined, { E2EEEnabled: true }),
      ).rejects.toBeInstanceOf(E2EERecordingUnsupportedError);
      await expect(
        StartAudioOnlyRoomRecording({ RoomName: 'room-e2ee', E2EEEnabled: true }, user, {} as IMetadataProvider),
      ).rejects.toBeInstanceOf(E2EERecordingUnsupportedError);
      await expect(
        StartTrackEgressRecording({ RoomName: 'room-e2ee', TrackID: 'TR_1', E2EEEnabled: true }, user, {} as IMetadataProvider),
      ).rejects.toBeInstanceOf(E2EERecordingUnsupportedError);
      expect(h.startRoomRecording).not.toHaveBeenCalled();
      expect(h.startTrackRecording).not.toHaveBeenCalled();

      await StartMeetingRoomRecording('../evil/{room_name}', user, {} as IMetadataProvider);
      const meetingPath = h.startRoomRecording.mock.calls.at(-1)?.[0]?.Filepath ?? '';
      expect(meetingPath).not.toContain('..');
      expect(meetingPath).not.toContain('{');
      expect(meetingPath).not.toContain('}');

      await StartAudioOnlyRoomRecording(
        { RoomName: '../evil/{room}', FileName: '../../{time}..audio.ogg', FileType: 'OGG' },
        user,
        {} as IMetadataProvider,
      );
      const audioPath = h.startRoomRecording.mock.calls.at(-1)?.[0]?.Filepath ?? '';
      expect(audioPath).not.toContain('..');
      expect(audioPath).not.toContain('{');
      expect(audioPath).not.toContain('}');

      await StartTrackEgressRecording(
        { RoomName: '../evil/{room}', TrackID: '../{track_id}', FileExtension: '../ogg' },
        user,
        {} as IMetadataProvider,
      );
      const trackPath = h.startTrackRecording.mock.calls.at(-1)?.[0]?.Filepath ?? '';
      expect(trackPath).not.toContain('..');
      expect(trackPath).not.toContain('{');
      expect(trackPath).not.toContain('}');
    });

    it('is safe to retry RegisterEgressRecordingFile without a meeting conversation and rejects invalid ConversationID before creating an orphan file', async () => {
      const filesByKey = new Map<string, { ID: string; ProviderID: string; ProviderKey: string }>();
      let seq = 0;
      const createdFiles: FakeEntity[] = [];

      h.runView.mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
        if (params.EntityName === 'MJ: Files') {
          const match = /ProviderKey='([^']+)'/.exec(params.ExtraFilter ?? '');
          const hit = match ? filesByKey.get(match[1]) : undefined;
          return { Success: true, Results: hit ? [{ ID: hit.ID }] : [] };
        }
        return { Success: true, Results: [] };
      });

      const retryProvider = {
        RunView: h.runView,
        GetEntityObject: vi.fn(async (entityName: string) => {
          if (entityName === 'MJ: Files') {
            const f = new FakeEntity('file', true, true);
            f.ID = `file-retry-${++seq}`;
            const origSave = f.Save.bind(f);
            f.Save = async () => {
              const ok = await origSave();
              if (ok && f.fields.ProviderKey && f.fields.ProviderID) {
                filesByKey.set(f.fields.ProviderKey, {
                  ID: f.ID,
                  ProviderID: f.fields.ProviderID,
                  ProviderKey: f.fields.ProviderKey,
                });
              }
              return ok;
            };
            createdFiles.push(f);
            return f;
          }
          // Non-existent conversation for the bad-ID check
          return new FakeEntity('conversation', true, false);
        }),
      } as unknown as IMetadataProvider;

      // Retry without meeting conversation reuses existing MJ: Files row
      const first = await RegisterEgressRecordingFile(
        { EgressID: 'eg-r1', RoomName: 'room-r1', OutputLocation: 'tenant-1/room-r1/clip.ogg', RecordingMode: 'AudioOnly' },
        user,
        retryProvider,
      );
      const second = await RegisterEgressRecordingFile(
        { EgressID: 'eg-r1', RoomName: 'room-r1', OutputLocation: 'tenant-1/room-r1/clip.ogg', RecordingMode: 'AudioOnly' },
        user,
        retryProvider,
      );
      expect(first.Success).toBe(true);
      expect(second.Success).toBe(true);
      expect(second.RecordingFileID).toBe(first.RecordingFileID);
      expect(createdFiles).toHaveLength(1);

      // Invalid explicit ConversationID fails BEFORE creating any MJ: Files row
      const badConv = await RegisterEgressRecordingFile(
        { EgressID: 'eg-r2', RoomName: 'room-r2', OutputLocation: 'tenant-1/room-r2/clip2.ogg', RecordingMode: 'AudioOnly' },
        user,
        retryProvider,
        { ConversationID: 'missing-conv-id' },
      );
      expect(badConv.Success).toBe(false);
      expect(createdFiles).toHaveLength(1);
    });

    it('keeps composite room recording intact when a track egress starts, ends via webhook, and stops in the same room', async () => {
      interface InMemoryConv {
        ID: string;
        ExternalID: string;
        Type: string;
        RecordingFileID: string | null;
        EgressID: string | null;
      }
      interface InMemorySeg {
        ID: string;
        MeetingID: string;
        EgressID: string;
        FileID: string | null;
        SegmentIndex: number;
        RecordingMode: string;
        Status: string;
      }
      interface InMemoryFile {
        ID: string;
        ProviderID: string;
        ProviderKey: string;
        ContentType: string;
      }

      const conv: InMemoryConv = {
        ID: 'conv-room-combo',
        ExternalID: 'room-combo-1',
        Type: 'Meeting Room',
        RecordingFileID: null,
        EgressID: null,
      };
      const segments: InMemorySeg[] = [];
      const files: InMemoryFile[] = [];
      let fileSeq = 0;
      let segSeq = 0;

      h.runView.mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
        const filter = params.ExtraFilter ?? '';
        if (params.EntityName === 'MJ: Meetings') {
          return { Success: true, Results: filter.includes('room-combo-1') ? [{ ID: 'mtg-combo-1' }] : [] };
        }
        if (params.EntityName === 'MJ: Meeting Recording Segments') {
          const egMatch = /EgressID='([^']+)'/.exec(filter);
          if (egMatch) {
            const seg = segments.find((s) => s.EgressID === egMatch[1]);
            return { Success: true, Results: seg ? [seg] : [] };
          }
          return { Success: true, Results: segments.slice().sort((a, b) => b.SegmentIndex - a.SegmentIndex).slice(0, 1) };
        }
        if (params.EntityName === 'MJ: Conversations') {
          if (filter.includes("EgressID='")) {
            const m = /EgressID='([^']+)'/.exec(filter);
            return { Success: true, Results: m && conv.EgressID === m[1] ? [conv] : [] };
          }
          return { Success: true, Results: filter.includes('room-combo-1') ? [conv] : [] };
        }
        if (params.EntityName === 'MJ: Files') {
          const keyMatch = /ProviderKey='([^']+)'/.exec(filter);
          const hit = keyMatch ? files.find((f) => f.ProviderKey === keyMatch[1]) : undefined;
          return { Success: true, Results: hit ? [{ ID: hit.ID }] : [] };
        }
        return { Success: true, Results: [] };
      });

      const comboProvider = {
        RunView: h.runView,
        GetEntityObject: vi.fn(async (entityName: string) => {
          if (entityName === 'MJ: Files') {
            const row: InMemoryFile = { ID: `file-combo-${++fileSeq}`, ProviderID: '', ProviderKey: '', ContentType: '' };
            return {
              get ID() { return row.ID; },
              NewRecord() {},
              set Name(_v: string) {},
              set ContentType(v: string) { row.ContentType = v; },
              set ProviderID(v: string) { row.ProviderID = v; },
              set ProviderKey(v: string) { row.ProviderKey = v; },
              set Status(_v: string) {},
              async Save() {
                files.push(row);
                return true;
              },
            };
          }
          if (entityName === 'MJ: Meeting Recording Segments') {
            const seg: InMemorySeg = {
              ID: `seg-combo-${++segSeq}`,
              MeetingID: '',
              EgressID: '',
              FileID: null,
              SegmentIndex: 1,
              RecordingMode: 'Composite',
              Status: 'Recording',
            };
            let existingRef: InMemorySeg | null = null;
            return {
              get ID() { return existingRef ? existingRef.ID : seg.ID; },
              get SegmentIndex() { return existingRef ? existingRef.SegmentIndex : seg.SegmentIndex; },
              set SegmentIndex(v: number) { (existingRef ?? seg).SegmentIndex = v; },
              set MeetingID(v: string) { (existingRef ?? seg).MeetingID = v; },
              set EgressID(v: string) { (existingRef ?? seg).EgressID = v; },
              set RecordingMode(v: string) { (existingRef ?? seg).RecordingMode = v; },
              set Status(v: string) { (existingRef ?? seg).Status = v; },
              set FileID(v: string | null) { (existingRef ?? seg).FileID = v; },
              set StartedAt(_v: Date) {},
              set EndedAt(_v: Date) {},
              set DurationSeconds(_v: number | null) {},
              set FileSizeBytes(_v: number | null) {},
              set MimeType(_v: string) {},
              set ErrorMessage(_v: string | null) {},
              NewRecord() { existingRef = null; },
              async Load(id: string) {
                existingRef = segments.find((s) => s.ID === id) ?? null;
                return existingRef !== null;
              },
              async Save() {
                if (!existingRef) {
                  segments.push(seg);
                }
                return true;
              },
            };
          }
          // MJ: Conversations
          return {
            get ID() { return conv.ID; },
            get RecordingFileID() { return conv.RecordingFileID; },
            set RecordingFileID(v: string | null) { conv.RecordingFileID = v; },
            get EgressID() { return conv.EgressID; },
            set EgressID(v: string | null) { conv.EgressID = v; },
            async Load(id: string) { return id === conv.ID; },
            async Save() { return true; },
          };
        }),
      } as unknown as IMetadataProvider;

      // Wire real webhook handler over in-memory store
      WireLiveKitWebhookEgressHandler({
        GetSystemUser: () => user,
        GetProvider: () => comboProvider,
      });

      const parserComposite = new LiveKitWebhookParser(undefined, {
        receive: async () => ({
          id: 'evt-comp-end',
          event: 'egress_ended',
          room: { name: 'room-combo-1' },
          egressInfo: {
            egressId: 'EG_COMP_MAIN',
            roomName: 'room-combo-1',
            status: 3,
            request: { case: 'roomComposite', value: { audioOnly: false } },
            fileResults: [{ location: 'tenant-1/room-combo-1/seg-1.mp4', size: 100000 }],
          } as unknown as NonNullable<Awaited<ReturnType<LiveKitWebhookParser['Parse']>>['Egress']>,
        }),
      });
      const compositeEvent = await parserComposite.Parse('{}');
      const compDispatch = await LiveKitWebhookDispatcher.Instance.Dispatch(compositeEvent);
      expect(compDispatch.DispatchedTargets).toContain('egress_ended');
      const compositeFileId = conv.RecordingFileID;
      expect(compositeFileId).toBeTruthy();
      expect(conv.EgressID).toBe('EG_COMP_MAIN');
      expect(segments).toHaveLength(1);
      expect(segments[0].RecordingMode).toBe('Composite');

      // Starting a track egress (even with CorrelateConversation: true) must NOT clear Conversation.RecordingFileID
      await StartTrackEgressRecording(
        { RoomName: 'room-combo-1', TrackID: 'TR_agent_1', CorrelateConversation: true },
        user,
        comboProvider,
      );
      expect(conv.RecordingFileID).toBe(compositeFileId);
      expect(conv.EgressID).toBe('EG_COMP_MAIN');

      // Track egress ends via webhook -> must NOT overwrite Conversation or create a MeetingRecordingSegment
      const parserTrack = new LiveKitWebhookParser(undefined, {
        receive: async () => ({
          id: 'evt-track-end',
          event: 'egress_ended',
          room: { name: 'room-combo-1' },
          egressInfo: {
            egressId: 'EG_TRACK_AGENT',
            roomName: 'room-combo-1',
            status: 3,
            request: { case: 'track', value: { trackId: 'TR_agent_1' } },
            fileResults: [{ location: 'tenant-1/room-combo-1/tracks/TR_agent_1.ogg', size: 12000 }],
          } as unknown as NonNullable<Awaited<ReturnType<LiveKitWebhookParser['Parse']>>['Egress']>,
        }),
      });
      const trackEvent = await parserTrack.Parse('{}');
      const trackDispatch = await LiveKitWebhookDispatcher.Instance.Dispatch(trackEvent);
      expect(trackDispatch.DispatchedTargets).toContain('egress_ended');
      expect(conv.RecordingFileID).toBe(compositeFileId);
      expect(conv.EgressID).toBe('EG_COMP_MAIN');
      expect(segments).toHaveLength(1);
      const trackFileFromWebhook = files.find((f) => f.ProviderKey === 'tenant-1/room-combo-1/tracks/TR_agent_1.ogg');
      expect(trackFileFromWebhook).toBeDefined();

      // Calling StopAndRegisterEgressRecording for the same track output must reuse the same MJ: Files row
      h.stopRecording.mockResolvedValueOnce({
        EgressID: 'EG_TRACK_AGENT',
        RoomName: 'room-combo-1',
        Status: 'EGRESS_COMPLETE',
        OutputLocation: 'tenant-1/room-combo-1/tracks/TR_agent_1.ogg',
        OutputSizeBytes: 12000,
      });
      const stopResult = await StopAndRegisterEgressRecording(
        { EgressID: 'EG_TRACK_AGENT', RecordingMode: 'PerTrack', TrackID: 'TR_agent_1' },
        user,
        comboProvider,
      );
      expect(stopResult.Success).toBe(true);
      expect(stopResult.RecordingFileID).toBe(trackFileFromWebhook?.ID);
      expect(files.filter((f) => f.ProviderKey === 'tenant-1/room-combo-1/tracks/TR_agent_1.ogg')).toHaveLength(1);
    });

    it('preserves Meet PerTrack room-composite multi-segment recording and conversation stamping across start, pause, resume, and stop', async () => {
      interface InMemoryConv {
        ID: string;
        ExternalID: string;
        Type: string;
        RecordingFileID: string | null;
        EgressID: string | null;
      }
      interface InMemorySeg {
        ID: string;
        MeetingID: string;
        EgressID: string;
        FileID: string | null;
        SegmentIndex: number;
        RecordingMode: string;
        Status: string;
      }
      interface InMemoryFile {
        ID: string;
        ProviderID: string;
        ProviderKey: string;
        ContentType: string;
      }

      const conv: InMemoryConv = {
        ID: 'conv-meet-pertrack',
        ExternalID: 'room-meet-pertrack',
        Type: 'Meeting Room',
        RecordingFileID: null,
        EgressID: null,
      };
      const segments: InMemorySeg[] = [];
      const files: InMemoryFile[] = [];
      let fileSeq = 0;
      let segSeq = 0;

      h.runView.mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
        const filter = params.ExtraFilter ?? '';
        if (params.EntityName === 'MJ: Meetings') {
          return { Success: true, Results: filter.includes('room-meet-pertrack') ? [{ ID: 'mtg-pertrack-1' }] : [] };
        }
        if (params.EntityName === 'MJ: Meeting Recording Segments') {
          const egMatch = /EgressID='([^']+)'/.exec(filter);
          if (egMatch) {
            const seg = segments.find((s) => s.EgressID === egMatch[1]);
            return { Success: true, Results: seg ? [seg] : [] };
          }
          if (filter.includes("Status='Recording'")) {
            const active = segments
              .filter((s) => s.Status === 'Recording')
              .sort((a, b) => b.SegmentIndex - a.SegmentIndex);
            return { Success: true, Results: active.slice(0, 1) };
          }
          return {
            Success: true,
            Results: segments.slice().sort((a, b) => b.SegmentIndex - a.SegmentIndex).slice(0, 1),
          };
        }
        if (params.EntityName === 'MJ: Conversations') {
          if (filter.includes("EgressID='")) {
            const m = /EgressID='([^']+)'/.exec(filter);
            return { Success: true, Results: m && conv.EgressID === m[1] ? [conv] : [] };
          }
          return { Success: true, Results: filter.includes('room-meet-pertrack') ? [conv] : [] };
        }
        if (params.EntityName === 'MJ: Files') {
          const keyMatch = /ProviderKey='([^']+)'/.exec(filter);
          const hit = keyMatch ? files.find((f) => f.ProviderKey === keyMatch[1]) : undefined;
          return { Success: true, Results: hit ? [hit] : [] };
        }
        return { Success: true, Results: [] };
      });

      const meetProvider = {
        RunView: h.runView,
        GetEntityObject: vi.fn(async (entityName: string) => {
          if (entityName === 'MJ: Files') {
            const f = new FakeEntity('file', true, true);
            f.ID = `file-meet-pt-${++fileSeq}`;
            const origSave = f.Save.bind(f);
            f.Save = async () => {
              const ok = await origSave();
              if (ok) {
                files.push({
                  ID: f.ID,
                  ProviderID: f.fields.ProviderID ?? 'prov-sink',
                  ProviderKey: f.fields.ProviderKey ?? '',
                  ContentType: f.fields.ContentType ?? '',
                });
              }
              return ok;
            };
            return f;
          }
          if (entityName === 'MJ: Conversations') {
            const c = new FakeEntity('conversation', true, true);
            c.ID = conv.ID;
            c.Load = async (id: string) => {
              if (id !== conv.ID) return false;
              c.ID = conv.ID;
              c.fields.RecordingFileID = conv.RecordingFileID;
              c.fields.EgressID = conv.EgressID;
              return true;
            };
            c.Save = async () => {
              conv.RecordingFileID = (c.fields.RecordingFileID as string | null) ?? null;
              conv.EgressID = (c.fields.EgressID as string | null) ?? null;
              return true;
            };
            return c;
          }
          if (entityName === 'MJ: Meeting Recording Segments') {
            const s = new FakeEntity('segment', true, true);
            s.ID = `seg-meet-pt-${++segSeq}`;
            s.Load = async (id: string) => {
              const found = segments.find((seg) => seg.ID === id);
              if (!found) return false;
              s.ID = found.ID;
              s.fields.MeetingID = found.MeetingID;
              s.fields.EgressID = found.EgressID;
              s.fields.FileID = found.FileID;
              s.fields.SegmentIndex = found.SegmentIndex;
              s.fields.RecordingMode = found.RecordingMode;
              s.fields.Status = found.Status;
              return true;
            };
            s.Save = async () => {
              const existingIdx = segments.findIndex((seg) => seg.ID === s.ID);
              const row: InMemorySeg = {
                ID: s.ID,
                MeetingID: String(s.fields.MeetingID ?? 'mtg-pertrack-1'),
                EgressID: String(s.fields.EgressID ?? ''),
                FileID: (s.fields.FileID as string | null) ?? null,
                SegmentIndex: Number(s.fields.SegmentIndex ?? segments.length + 1),
                RecordingMode: String(s.fields.RecordingMode ?? 'Composite'),
                Status: String(s.fields.Status ?? 'Recording'),
              };
              if (existingIdx >= 0) segments[existingIdx] = row;
              else segments.push(row);
              return true;
            };
            return s;
          }
          return new FakeEntity(entityName, true, true);
        }),
      } as unknown as IMetadataProvider;

      // 1. Start meeting recording in Meet's PerTrack mode (room-composite egress, no TrackID)
      h.startRoomRecording.mockResolvedValueOnce({
        EgressID: 'EG_MEET_PT_1',
        RoomName: 'room-meet-pertrack',
        Status: 'EGRESS_ACTIVE',
        RecordingMode: 'PerTrack',
      });
      const started = await StartMeetingRoomRecording('room-meet-pertrack', user, meetProvider, {
        RecordingMode: 'PerTrack',
      });
      expect(started.EgressID).toBe('EG_MEET_PT_1');
      expect(started.RecordingMode).toBe('PerTrack');
      expect(segments).toHaveLength(1);
      expect(segments[0].Status).toBe('Recording');

      // 2. Pause + register segment 1 (matches RealtimeBridgeResolver.PauseLiveKitRoomRecording)
      h.pauseRecording.mockResolvedValueOnce({
        EgressID: 'EG_MEET_PT_1',
        RoomName: 'room-meet-pertrack',
        Status: 'EGRESS_COMPLETE',
        OutputLocation: 'tenant-1/room-meet-pertrack/seg-1.mp4',
        OutputSizeBytes: 50000,
        RecordingMode: 'PerTrack',
      });
      const paused = await PauseMeetingRoomRecording('room-meet-pertrack', 'EG_MEET_PT_1', user, meetProvider);
      expect(paused.RecordingMode).toBe('PerTrack');

      const regSeg1 = await RegisterMeetingRecordingFile(
        {
          EgressID: paused.EgressID,
          RoomName: 'room-meet-pertrack',
          OutputLocation: paused.OutputLocation,
          OutputSizeBytes: paused.OutputSizeBytes,
          RecordingMode: paused.RecordingMode,
        },
        user,
        meetProvider,
      );
      expect(regSeg1.Success).toBe(true);
      expect(regSeg1.SegmentID).toBe(segments[0].ID);
      expect(segments[0].Status).toBe('Ready');
      expect(segments[0].FileID).toBe(regSeg1.RecordingFileID);
      expect(conv.RecordingFileID).toBe(regSeg1.RecordingFileID);
      expect(conv.EgressID).toBe('EG_MEET_PT_1');

      // 3. Resume in PerTrack mode + stop + register segment 2 (matches StopLiveKitRecording)
      h.startRoomRecording.mockResolvedValueOnce({
        EgressID: 'EG_MEET_PT_2',
        RoomName: 'room-meet-pertrack',
        Status: 'EGRESS_ACTIVE',
        RecordingMode: 'PerTrack',
      });
      const resumed = await ResumeMeetingRoomRecording('room-meet-pertrack', user, meetProvider, {
        RecordingMode: 'PerTrack',
      });
      expect(resumed.EgressID).toBe('EG_MEET_PT_2');
      expect(segments).toHaveLength(2);
      expect(segments[1].SegmentIndex).toBe(2);

      const regSeg2 = await RegisterMeetingRecordingFile(
        {
          EgressID: 'EG_MEET_PT_2',
          RoomName: 'room-meet-pertrack',
          OutputLocation: 'tenant-1/room-meet-pertrack/seg-2.mp4',
          OutputSizeBytes: 60000,
          RecordingMode: 'PerTrack',
        },
        user,
        meetProvider,
      );
      expect(regSeg2.Success).toBe(true);
      expect(regSeg2.SegmentID).toBe(segments[1].ID);
      expect(segments[1].Status).toBe('Ready');
      expect(segments[1].FileID).toBe(regSeg2.RecordingFileID);
      expect(segments[1].FileID).not.toBe(segments[0].FileID);
      expect(conv.RecordingFileID).toBe(regSeg2.RecordingFileID);
      expect(conv.EgressID).toBe('EG_MEET_PT_2');
    });

    it('verifies egress room ownership in StopAndRegisterEgressRecording when RoomName is supplied', async () => {
      const { provider } = makeProvider();

      // Cross-room mismatch: LiveKit reports egress belongs to another room -> refused before StopRecording
      h.getRoomForEgress.mockResolvedValueOnce('other-room-99');
      const refused = await StopAndRegisterEgressRecording(
        { EgressID: 'eg-other-1', RoomName: 'expected-room-1', RecordingMode: 'AudioOnly' },
        user,
        provider,
      );
      expect(refused.Success).toBe(false);
      expect(refused.ErrorMessage).toMatch(/FORBIDDEN/i);
      expect(h.stopRecording).not.toHaveBeenCalled();

      // Matching room: permitted and proceeds to stop & register
      h.getRoomForEgress.mockResolvedValueOnce('expected-room-1');
      h.stopRecording.mockResolvedValueOnce({
        EgressID: 'eg-own-1',
        RoomName: 'expected-room-1',
        Status: 'EGRESS_COMPLETE',
        OutputLocation: 'tenant-1/expected-room-1/audio.ogg',
        OutputSizeBytes: 4096,
      });
      const allowed = await StopAndRegisterEgressRecording(
        { EgressID: 'eg-own-1', RoomName: 'expected-room-1', RecordingMode: 'AudioOnly' },
        user,
        provider,
      );
      expect(allowed.Success).toBe(true);
      expect(h.stopRecording).toHaveBeenCalledWith('eg-own-1');
    });

    it('rejects blank RoomName in StopAndRegisterEgressRecording instead of skipping room verification', async () => {
      const { provider } = makeProvider();

      for (const blankRoom of ['', '   ']) {
        const res = await StopAndRegisterEgressRecording(
          { EgressID: 'eg-blank-room', RoomName: blankRoom, RecordingMode: 'AudioOnly' },
          user,
          provider,
        );
        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toMatch(/RoomName/i);
      }
      expect(h.stopRecording).not.toHaveBeenCalled();
    });
  });
});
