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
  StartAudioOnlyRoomRecording,
  StartMeetingRoomRecording,
  StartTrackEgressRecording,
  StopAndRegisterEgressRecording,
} from '../resolvers/meetingRecordingStorage';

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
}

class FakeEntity {
  public fields: FakeEntityFields = {};
  public ID = 'new-id';
  public saved = false;
  public loadedID: string | null = null;

  constructor(
    public readonly kind: 'conversation' | 'file',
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

    it('registers a per-track recording into MJ: Files with TrackID metadata and optional ConversationID stamping', async () => {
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
      expect(result.ConversationID).toBe('conv-explicit-9');
      expect(result.ContentType).toBe('audio/ogg');

      expect(created.file[0].fields.Name).toMatch(/^Track Recording \(TR_caller\) — call-room-30 — /);
      expect(created.conversation[0].loadedID).toBe('conv-explicit-9');
      expect(created.conversation[0].fields.RecordingFileID).toBe('file-rec-1');
      expect(created.conversation[0].fields.EgressID).toBe('eg-trk-1');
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
          Filepath: 'tenant-1/call-room-2/voice.mp4',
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
  });
});
