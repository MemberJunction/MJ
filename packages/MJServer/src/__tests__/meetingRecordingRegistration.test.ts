import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';

// ── Mocks ──────────────────────────────────────────────────────────────────
// The helper uses `RunView.FromMetadataProvider(provider).RunView(...)` for conversation lookups and
// `FileStorageEngine.Instance` for storage-account/driver/upload. We stub both so the test is pure
// (no DB, no network, no LiveKit/storage SDK).

const runViewMock = vi.fn();

vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  class RunView {
    static FromMetadataProvider() {
      return { RunView: runViewMock };
    }
    RunView = runViewMock;
  }
  return { ...actual, RunView, LogError: vi.fn(), LogStatus: vi.fn() };
});

// FileStorageEngine — a configurable fake. Tests reset its behavior in beforeEach.
const storage = {
  accountsByProvider: new Map<string, Array<{ ID: string }>>(),
  getObject: vi.fn(async () => Buffer.from('mp4-bytes')),
  uploadFile: vi.fn(async () => ({ FileID: 'copied-file', StoragePath: 'meeting-recordings/2026/x.mp4' })),
};

vi.mock('@memberjunction/storage', () => ({
  FileStorageEngine: {
    Instance: {
      Config: vi.fn(async () => undefined),
      GetAccountsByProviderID: (id: string) => storage.accountsByProvider.get(id) ?? [],
      GetDriver: vi.fn(async () => ({ GetObject: storage.getObject })),
      UploadFile: (...args: unknown[]) => storage.uploadFile(...args),
    },
  },
}));

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual };
});

import {
  CorrelateRecordingStart,
  RegisterMeetingRecordingFile,
  ResolveMeetingConversation,
  type MeetingRecordingEgressResult,
} from '../resolvers/meetingRecordingRegistration';

// ── Fakes ──────────────────────────────────────────────────────────────────

const user = { ID: 'U1', Name: 'Amith', Email: 'amith@x.com' } as unknown as UserInfo;

/** A fake BaseEntity for Conversations / Files — records the values set on it. */
class FakeEntity {
  public fields: Record<string, unknown> = {};
  public ID = 'new-id';
  public saved = false;
  public loadedID: string | null = null;
  constructor(public kind: 'conversation' | 'file' | 'segment', private saveResult = true) {}
  NewRecord() {}
  async Load(id: string) { this.loadedID = id; return true; }
  async Save() { this.saved = this.saveResult; return this.saveResult; }
  get LatestResult() { return { CompleteMessage: 'save failed' }; }
  // Conversation fields
  set UserID(v: string) { this.fields.UserID = v; }
  set Name(v: string) { this.fields.Name = v; }
  set TypeID(v: string) { this.fields.TypeID = v; }
  set ExternalID(v: string) { this.fields.ExternalID = v; }
  set ApplicationScope(v: string) { this.fields.ApplicationScope = v; }
  set RecordingFileID(v: string | null) { this.fields.RecordingFileID = v; }
  get RecordingFileID() { return this.fields.RecordingFileID as string | null; }
  set EgressID(v: string) { this.fields.EgressID = v; }
  get EgressID() { return this.fields.EgressID as string; }
  // File fields
  set ContentType(v: string) { this.fields.ContentType = v; }
  set ProviderID(v: string) { this.fields.ProviderID = v; }
  set ProviderKey(v: string) { this.fields.ProviderKey = v; }
  set Status(v: string) { this.fields.Status = v; }
  get Status() { return this.fields.Status as string; }
  // Segment fields
  set MeetingID(v: string) { this.fields.MeetingID = v; }
  set FileID(v: string | null) { this.fields.FileID = v; }
  get FileID() { return this.fields.FileID as string | null; }
  set SegmentIndex(v: number) { this.fields.SegmentIndex = v; }
  get SegmentIndex() { return (this.fields.SegmentIndex as number) ?? 1; }
  set RecordingMode(v: string) { this.fields.RecordingMode = v; }
  set StartedAt(v: Date) { this.fields.StartedAt = v; }
  set EndedAt(v: Date | null) { this.fields.EndedAt = v; }
  get EndedAt() { return (this.fields.EndedAt as Date | null) ?? null; }
  set DurationSeconds(v: number | null) { this.fields.DurationSeconds = v; }
  get DurationSeconds() { return (this.fields.DurationSeconds as number | null) ?? null; }
  set FileSizeBytes(v: number | null) { this.fields.FileSizeBytes = v; }
  get FileSizeBytes() { return (this.fields.FileSizeBytes as number | null) ?? null; }
  set MimeType(v: string | null) { this.fields.MimeType = v; }
  get MimeType() { return (this.fields.MimeType as string | null) ?? null; }
  set ErrorMessage(v: string | null) { this.fields.ErrorMessage = v; }
}

/** Builds a provider whose GetEntityObject hands back fresh fakes and records the created Files/Segments/Conversations rows. */
function makeProvider(opts: { fileSaveOk?: boolean; fileIds?: string[] } = {}) {
  const created: { conversation: FakeEntity[]; file: FakeEntity[]; segment: FakeEntity[] } = {
    conversation: [],
    file: [],
    segment: [],
  };
  let fileSeq = 0;
  const provider = {
    GetEntityObject: vi.fn(async (entityName: string) => {
      if (entityName === 'MJ: Files') {
        const f = new FakeEntity('file', opts.fileSaveOk ?? true);
        f.ID = opts.fileIds?.[fileSeq] ?? (fileSeq === 0 ? 'file-123' : `file-${fileSeq + 1}`);
        fileSeq += 1;
        created.file.push(f);
        return f;
      }
      if (entityName === 'MJ: Meeting Recording Segments') {
        const s = new FakeEntity('segment');
        s.ID = `seg-${created.segment.length + 1}`;
        created.segment.push(s);
        return s;
      }
      const c = new FakeEntity('conversation');
      c.ID = 'conv-new';
      created.conversation.push(c);
      return c;
    }),
  } as unknown as IMetadataProvider;
  return { provider, created };
}

const egress: MeetingRecordingEgressResult = {
  EgressID: 'eg-1',
  RoomName: 'room-1',
  OutputLocation: 'room-1/2026.mp4',
  OutputSizeBytes: 1234,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  runViewMock.mockResolvedValue({ Success: true, Results: [] });
  storage.accountsByProvider = new Map([['prov-sink', [{ ID: 'acct-sink' }]]]);
  process.env.MJ_MEETING_RECORDING_STORAGE_PROVIDER = 'prov-sink';
  delete process.env.MJ_MEETING_RECORDING_CANONICAL_STORAGE_PROVIDER;
});

describe('registerMeetingRecordingFile', () => {
  it('resolves the conversation, creates the Files row pointing at the sink, and stamps the Conversation', async () => {
    // Segment lookup by EgressID -> none; Conversation by EgressID -> none; Conversation by RoomName -> existing.
    runViewMock
      .mockResolvedValueOnce({ Success: true, Results: [] })
      .mockResolvedValueOnce({ Success: true, Results: [] })
      .mockResolvedValueOnce({ Success: true, Results: [{ ID: 'conv-existing' }] });

    const { provider, created } = makeProvider();
    const result = await RegisterMeetingRecordingFile(egress, user, provider);

    expect(result.Success).toBe(true);
    expect(result.RecordingFileID).toBe('file-123');
    expect(result.ConversationID).toBe('conv-existing');

    // Files row: correct provider/key/content-type/status, pointing directly at the egress output.
    const file = created.file[0];
    expect(file.fields.ProviderID).toBe('prov-sink');
    expect(file.fields.ProviderKey).toBe('room-1/2026.mp4');
    expect(file.fields.ContentType).toBe('video/mp4');
    expect(file.fields.Status).toBe('Uploaded');
    expect(file.saved).toBe(true);

    // Conversation stamped with the file id (loaded by id, then saved).
    const conv = created.conversation[0];
    expect(conv.loadedID).toBe('conv-existing');
    expect(conv.fields.RecordingFileID).toBe('file-123');
    expect(conv.fields.EgressID).toBe('eg-1');
    expect(conv.saved).toBe(true);

    // No byte copy in the default v1 path.
    expect(storage.getObject).not.toHaveBeenCalled();
    expect(storage.uploadFile).not.toHaveBeenCalled();
  });

  it('prefers matching the conversation by EgressID when present', async () => {
    runViewMock
      .mockResolvedValueOnce({ Success: true, Results: [] }) // MeetingRecordingSegment by EgressID
      .mockResolvedValueOnce({ Success: true, Results: [{ ID: 'conv-by-egress' }] }); // Conversation by EgressID
    const { provider } = makeProvider();
    const result = await RegisterMeetingRecordingFile(egress, user, provider);
    expect(result.ConversationID).toBe('conv-by-egress');
    // Conversation lookup stopped at EgressID (no fall-through to room-name lookup).
    const convCalls = runViewMock.mock.calls.filter(
      (call) => (call[0] as { EntityName?: string })?.EntityName === 'MJ: Conversations',
    );
    expect(convCalls).toHaveLength(1);
  });

  it('returns existing RecordingFileID idempotently when the matched Conversation already recorded the same EgressID', async () => {
    runViewMock
      .mockResolvedValueOnce({ Success: true, Results: [] }) // MeetingRecordingSegment by EgressID
      .mockResolvedValueOnce({
        Success: true,
        Results: [{ ID: 'conv-by-egress', RecordingFileID: 'existing-file-777', EgressID: 'eg-1' }],
      });
    const { provider, created } = makeProvider();
    const result = await RegisterMeetingRecordingFile(egress, user, provider);
    expect(result).toEqual({
      Success: true,
      RecordingFileID: 'existing-file-777',
      ConversationID: 'conv-by-egress',
    });
    expect(created.file).toHaveLength(0);
    expect(created.conversation).toHaveLength(0);
  });

  it('creates a Meeting-Room Conversation when none exists', async () => {
    runViewMock.mockResolvedValue({ Success: true, Results: [] }); // neither lookup matches
    const { provider, created } = makeProvider();
    const result = await RegisterMeetingRecordingFile(egress, user, provider);
    expect(result.Success).toBe(true);
    const conv = created.conversation[0];
    expect(conv.fields.TypeID).toBe('2E9EF85D-D18A-4B8E-B6AB-F65C7F91A926');
    expect(conv.fields.ExternalID).toBe('room-1');
    expect(conv.fields.ApplicationScope).toBe('Application');
  });

  it('returns a graceful failure when the storage provider is not configured', async () => {
    delete process.env.MJ_MEETING_RECORDING_STORAGE_PROVIDER;
    const { provider } = makeProvider();
    const result = await RegisterMeetingRecordingFile(egress, user, provider);
    expect(result.Success).toBe(false);
    expect(result.ErrorMessage).toMatch(/MJ_MEETING_RECORDING_STORAGE_PROVIDER/);
    expect(result.RecordingFileID).toBeUndefined();
  });

  it('returns a graceful failure when no account is linked to the configured provider', async () => {
    storage.accountsByProvider = new Map(); // no accounts for prov-sink
    const { provider } = makeProvider();
    const result = await RegisterMeetingRecordingFile(egress, user, provider);
    expect(result.Success).toBe(false);
    expect(result.ErrorMessage).toMatch(/No active MJStorage account/i);
  });

  it('returns a graceful failure when the egress has no output yet', async () => {
    const { provider } = makeProvider();
    const result = await RegisterMeetingRecordingFile({ ...egress, OutputLocation: undefined }, user, provider);
    expect(result.Success).toBe(false);
    expect(result.ErrorMessage).toMatch(/no output/i);
  });

  describe('copy-to-canonical (the "copy into Box" option)', () => {
    it('copies the MP4 into a differing canonical provider and points the Files row there', async () => {
      storage.accountsByProvider = new Map([
        ['prov-sink', [{ ID: 'acct-sink' }]],
        ['prov-canonical', [{ ID: 'acct-canonical' }]],
      ]);
      process.env.MJ_MEETING_RECORDING_CANONICAL_STORAGE_PROVIDER = 'prov-canonical';
      runViewMock.mockResolvedValueOnce({ Success: true, Results: [{ ID: 'conv-1' }] });

      const { provider, created } = makeProvider();
      const result = await RegisterMeetingRecordingFile(egress, user, provider);

      expect(result.Success).toBe(true);
      // Bytes were read from the sink and uploaded into the canonical provider.
      expect(storage.getObject).toHaveBeenCalledWith({ fullPath: 'room-1/2026.mp4' });
      expect(storage.uploadFile).toHaveBeenCalledOnce();

      // The Files row points at the canonical provider + its uploaded key.
      const file = created.file[0];
      expect(file.fields.ProviderID).toBe('prov-canonical');
      expect(file.fields.ProviderKey).toBe('meeting-recordings/2026/x.mp4');
    });

    it('does NOT copy when the canonical provider equals the sink provider', async () => {
      process.env.MJ_MEETING_RECORDING_CANONICAL_STORAGE_PROVIDER = 'prov-sink'; // same as sink
      runViewMock.mockResolvedValueOnce({ Success: true, Results: [{ ID: 'conv-1' }] });
      const { provider, created } = makeProvider();
      const result = await RegisterMeetingRecordingFile(egress, user, provider);
      expect(result.Success).toBe(true);
      expect(storage.getObject).not.toHaveBeenCalled();
      expect(created.file[0].fields.ProviderID).toBe('prov-sink');
    });
  });

  it('fails gracefully (no throw) when the Files row save fails', async () => {
    runViewMock.mockResolvedValueOnce({ Success: true, Results: [{ ID: 'conv-1' }] });
    const { provider } = makeProvider({ fileSaveOk: false });
    const result = await RegisterMeetingRecordingFile(egress, user, provider);
    expect(result.Success).toBe(false);
    expect(result.ErrorMessage).toMatch(/Files row/i);
  });

  it('Start -> Pause -> Resume -> Stop registers TWO distinct MJ: Files rows (file-1 on segment 1, file-2 on segment 2) without reusing segment 1 file (P1-1)', async () => {
    const { provider, created } = makeProvider({ fileIds: ['file-1', 'file-2'] });

    // Segment 1 completes (Pause/Stop): segment 1 exists in Processing status, Conversation has EgressID='eg-seg-1'
    runViewMock.mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
      if (params.EntityName === 'MJ: Meeting Recording Segments') {
        if (params.ExtraFilter?.includes('eg-seg-1')) {
          return {
            Success: true,
            Results: [{ ID: 'seg-row-1', MeetingID: 'mtg-1', FileID: null, SegmentIndex: 1, RecordingMode: 'Composite', Status: 'Processing' }],
          };
        }
        if (params.ExtraFilter?.includes('eg-seg-2')) {
          return {
            Success: true,
            Results: [{ ID: 'seg-row-2', MeetingID: 'mtg-1', FileID: null, SegmentIndex: 2, RecordingMode: 'Composite', Status: 'Processing' }],
          };
        }
      }
      if (params.EntityName === 'MJ: Conversations') {
        // Simulate even the worst-case stale state where Conversation still holds RecordingFileID='file-1' alongside EgressID='eg-seg-2'!
        if (params.ExtraFilter?.includes('eg-seg-2')) {
          return { Success: true, Results: [{ ID: 'conv-mtg-1', RecordingFileID: 'file-1', EgressID: 'eg-seg-2' }] };
        }
        return { Success: true, Results: [{ ID: 'conv-mtg-1', RecordingFileID: null, EgressID: 'eg-seg-1' }] };
      }
      return { Success: true, Results: [] };
    });

    const reg1 = await RegisterMeetingRecordingFile(
      { EgressID: 'eg-seg-1', RoomName: 'mj-mtg-1', OutputLocation: 'mj-mtg-1/seg-1.mp4', OutputDurationMs: 30_000, OutputSizeBytes: 1000 },
      user,
      provider,
    );
    expect(reg1.Success).toBe(true);
    expect(reg1.RecordingFileID).toBe('file-1');

    // Resume calls CorrelateRecordingStart for eg-seg-2 -> clears stale RecordingFileID on Conversation
    const correlated = await CorrelateRecordingStart('mj-mtg-1', 'eg-seg-2', user, provider);
    expect(correlated).toBe(true);
    const correlatedConv = created.conversation[created.conversation.length - 1];
    expect(correlatedConv.fields.EgressID).toBe('eg-seg-2');
    expect(correlatedConv.fields.RecordingFileID).toBeNull();

    // Segment 2 completes -> MUST create a distinct file-2 (NEVER reusing file-1!)
    const reg2 = await RegisterMeetingRecordingFile(
      { EgressID: 'eg-seg-2', RoomName: 'mj-mtg-1', OutputLocation: 'mj-mtg-1/seg-2.mp4', OutputDurationMs: 45_000, OutputSizeBytes: 2000 },
      user,
      provider,
    );
    expect(reg2.Success).toBe(true);
    expect(reg2.RecordingFileID).toBe('file-2');
    expect(reg2.RecordingFileID).not.toBe(reg1.RecordingFileID);
    expect(created.file.map((f) => f.ID)).toEqual(['file-1', 'file-2']);
    expect(created.file[0].fields.ProviderKey).toBe('mj-mtg-1/seg-1.mp4');
    expect(created.file[1].fields.ProviderKey).toBe('mj-mtg-1/seg-2.mp4');
    expect(created.segment[0].fields.FileID).toBe('file-1');
    expect(created.segment[1].fields.FileID).toBe('file-2');
  });

  it('backfills missing/0 DurationSeconds, FileSizeBytes, EndedAt, and MimeType on an already-Ready segment without creating duplicate files (P1-3)', async () => {
    runViewMock
      .mockResolvedValueOnce({
        Success: true,
        Results: [
          {
            ID: 'seg-ready-1',
            MeetingID: 'mtg-1',
            FileID: 'file-already-1',
            SegmentIndex: 1,
            RecordingMode: 'Composite',
            Status: 'Ready',
            DurationSeconds: 0,
            FileSizeBytes: null,
            EndedAt: null,
            MimeType: null,
          },
        ],
      })
      .mockResolvedValueOnce({
        Success: true,
        Results: [{ ID: 'conv-1', RecordingFileID: 'file-already-1', EgressID: 'eg-backfill-1' }],
      });

    const { provider, created } = makeProvider();
    const res = await RegisterMeetingRecordingFile(
      {
        EgressID: 'eg-backfill-1',
        RoomName: 'mj-mtg-1',
        OutputLocation: 'mj-mtg-1/seg-1.mp4',
        OutputDurationMs: 64_000,
        OutputSizeBytes: 987_654,
      },
      user,
      provider,
    );

    expect(res.Success).toBe(true);
    expect(res.RecordingFileID).toBe('file-already-1');
    expect(created.file).toHaveLength(0); // Idempotent: ZERO duplicate MJ: Files rows!
    expect(created.segment).toHaveLength(1);
    expect(created.segment[0].loadedID).toBe('seg-ready-1');
    expect(created.segment[0].fields.DurationSeconds).toBe(64);
    expect(created.segment[0].fields.FileSizeBytes).toBe(987_654);
    expect(created.segment[0].fields.EndedAt).toBeInstanceOf(Date);
    expect(created.segment[0].fields.MimeType).toBe('video/mp4');
    expect(created.segment[0].saved).toBe(true);
  });
});

describe('resolveMeetingConversation', () => {
  it('falls back to creating a conversation when neither lookup matches', async () => {
    runViewMock.mockResolvedValue({ Success: true, Results: [] });
    const { provider, created } = makeProvider();
    const id = await ResolveMeetingConversation(egress, user, provider);
    expect(id).toBe('conv-new');
    expect(created.conversation).toHaveLength(1);
  });
});
