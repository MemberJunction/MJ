import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, UserInfo, type IMetadataProvider, type RunViewResult } from '@memberjunction/core';
import { UUIDMap } from '@memberjunction/global';
import type { MeetingInfo } from '@memberjunction/graphql-dataprovider';
import {
  BuildMeetAgendaRows,
  BuildMeetAiAgentStatus,
  BuildMeetJoinLink,
  BuildMeetMemoryRows,
  BuildMeetScheduleConfirmation,
  FilterMeetMemoryRows,
  LoadMeetRecordingFlags,
  MEET_MEMORY_FILTERS,
  ResolveMeetMemoryBadge,
  type MeetHomeRowSource,
  type MeetRecordingFlags,
} from '../lib/widgets/meet-home-rows';

function meeting(overrides: Partial<MeetingInfo>): MeetingInfo {
  return {
    ID: 'mtg-1',
    Title: 'Acme Corp sync',
    HostUserID: 'user-1',
    HostUserName: 'Elena Vance',
    RoomName: 'mj-mtg-1',
    Status: 'Scheduled',
    AllowPhoneDialIn: false,
    RecordingPolicy: 'Allowed',
    ChatPolicy: 'Everyone',
    CreatedAt: '2026-12-01T00:00:00Z',
    UpdatedAt: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

function source(m: MeetingInfo): MeetHomeRowSource {
  return {
    Key: m.ID,
    Title: m.Title,
    Status: m.Status,
    StartAt: m.ScheduledStartAt ?? m.StartedAt ?? null,
    EndAt: m.ScheduledEndAt ?? m.EndedAt ?? null,
    Meeting: m,
  };
}

const NOW = new Date('2026-12-16T15:00:00Z');

describe('Meet Home rows', () => {
  afterEach(() => vi.restoreAllMocks());

  describe('BuildMeetAgendaRows', () => {
    it('puts the live meeting first, then upcoming by start time, and leaves past meetings out', () => {
      const rows = BuildMeetAgendaRows(
        [
          source(meeting({ ID: 'later', Title: 'Later', ScheduledStartAt: '2026-12-16T20:00:00Z', ScheduledEndAt: '2026-12-16T20:30:00Z' })),
          source(meeting({ ID: 'live', Title: 'Live now', Status: 'Live', StartedAt: '2026-12-16T14:50:00Z' })),
          source(meeting({ ID: 'soon', Title: 'Soon', ScheduledStartAt: '2026-12-16T16:00:00Z', ScheduledEndAt: '2026-12-16T16:45:00Z' })),
          source(meeting({ ID: 'past', Title: 'Past', Status: 'Ended', StartedAt: '2026-12-15T10:00:00Z' })),
        ],
        NOW,
        'UTC',
      );
      expect(rows.map((r) => r.Key)).toEqual(['live', 'soon', 'later']);
      expect(rows[0]).toMatchObject({ IsLive: true, TimeLabel: 'Now', CanJoin: true });
      expect(rows[1].TimeLabel).toBe('4:00 PM');
      expect(rows[1].TimeDetail).toBe('45 min');
      expect(rows[1].DayLabel).toBe('');
    });

    it('leaves an MJ meeting still Scheduled after its scheduled end out of the agenda, as the embed card does (M4-R2)', () => {
      const expired = source(meeting({ ID: 'expired', ScheduledStartAt: '2026-12-16T09:00:00Z', ScheduledEndAt: '2026-12-16T09:30:00Z' }));
      const running = source(meeting({ ID: 'running', ScheduledStartAt: '2026-12-16T14:30:00Z', ScheduledEndAt: '2026-12-16T15:30:00Z' }));
      expect(BuildMeetAgendaRows([expired, running], NOW, 'UTC').map((r) => r.Key)).toEqual(['running']);
      expect(BuildMeetMemoryRows([expired], new UUIDMap<MeetRecordingFlags>(), NOW).map((r) => r.Key)).toEqual(['expired']);
    });

    it('labels a meeting on another day with its date', () => {
      const [row] = BuildMeetAgendaRows([source(meeting({ ScheduledStartAt: '2026-12-18T15:00:00Z' }))], NOW, 'UTC');
      expect(row.DayLabel).toBe('Dec 18, 2026');
    });

    it('offers no Join for a business meeting with no MJ Meet room', () => {
      const [row] = BuildMeetAgendaRows(
        [{ Key: 'biz-1', Title: 'Vendor call', Status: 'Planned', StartAt: '2026-12-17T15:00:00Z', EndAt: null, Meeting: null }],
        NOW,
        'UTC',
      );
      expect(row.CanJoin).toBe(false);
    });
  });

  describe('honest memory badges', () => {
    const flags = new UUIDMap<MeetRecordingFlags>();
    flags.Set('rec', { HasRecording: true, RecordingProcessing: false });
    flags.Set('proc', { HasRecording: false, RecordingProcessing: true });
    const past = [
      meeting({ ID: 'rec', Title: 'Northstar kickoff', Status: 'Ended', StartedAt: '2026-12-15T15:40:00Z', EndedAt: '2026-12-15T16:22:00Z' }),
      meeting({ ID: 'notes', Title: 'Pricing huddle', Status: 'Ended', StartedAt: '2026-12-14T11:15:00Z', TranscriptID: 'tr-1' }),
      meeting({ ID: 'none', Title: 'Vendor intro', Status: 'Ended', StartedAt: '2026-12-13T14:00:00Z' }),
      meeting({ ID: 'proc', Title: 'Board prep', Status: 'Ended', StartedAt: '2026-12-12T14:00:00Z' }),
    ];

    it('shows Video + Recap only with playable media, Notes only with notes, and opens every MJ meeting (H9)', () => {
      const rows = BuildMeetMemoryRows(past.map(source), flags, NOW, 'UTC');
      const byKey = new Map(rows.map((r) => [r.Key, r]));
      expect(byKey.get('rec')?.Badge.Label).toBe('Video + Recap');
      expect(byKey.get('rec')?.ActionLabel).toBe('Open Recap');
      expect(byKey.get('rec')?.WhenLabel).toContain('42 min');
      expect(byKey.get('notes')?.Badge.Label).toBe('Notes only');
      expect(byKey.get('notes')?.ActionLabel).toBe('Read Notes');
      expect(byKey.get('none')?.Badge.Label).toBe('No recording');
      // No video/notes still opens the recap (saved whiteboards / chat, or a plain "nothing captured") — never a replay.
      expect(byKey.get('none')?.ActionLabel).toBe('View details');
      expect(byKey.get('proc')?.Badge.Kind).toBe('processing');
      expect(byKey.get('proc')?.ActionLabel).toBe('View details');
      expect(rows.map((r) => r.Key)).toEqual(['rec', 'notes', 'none', 'proc']);
    });

    it('filters by badge and title', () => {
      const rows = BuildMeetMemoryRows(past.map(source), flags, NOW, 'UTC');
      expect(FilterMeetMemoryRows(rows, 'video_recap', '').map((r) => r.Key)).toEqual(['rec']);
      expect(FilterMeetMemoryRows(rows, 'notes_only', '').map((r) => r.Key)).toEqual(['notes']);
      expect(FilterMeetMemoryRows(rows, 'no_recording', '').map((r) => r.Key)).toEqual(['none']);
      expect(FilterMeetMemoryRows(rows, 'all', 'VENDOR').map((r) => r.Key)).toEqual(['none']);
      expect(MEET_MEMORY_FILTERS.map((f) => f.Label)).toEqual(['All', 'Video + Recap', 'Audio + Recap', 'Notes only', 'No recording']);
    });

    it('treats a meeting with no recording flags as no recording', () => {
      expect(ResolveMeetMemoryBadge(meeting({ Status: 'Ended' }), undefined).Kind).toBe('no_recording');
    });

    it('treats a whiteboard-only or chat-only meeting as Notes only, not No recording (H9)', () => {
      const ended = meeting({ Status: 'Ended' });
      expect(ResolveMeetMemoryBadge(ended, { HasRecording: false, RecordingProcessing: false, HasWhiteboard: true }).Kind).toBe('notes_only');
      expect(ResolveMeetMemoryBadge(ended, { HasRecording: false, RecordingProcessing: false, HasChat: true }).Kind).toBe('notes_only');
    });
  });

  describe('LoadMeetRecordingFlags', () => {
    const provider = { CurrentUser: new UserInfo(undefined, { ID: 'user-1', Name: 'Elena Vance', Email: 'elena@example.test' }) };

    it('reads every meeting in ONE batched round trip and folds segments, chat and whiteboards into flags', async () => {
      type Row = { MeetingID?: string; Status?: string; FileID?: string | null; Description?: string | null };
      const result = (rows: Row[]): RunViewResult<Row> => ({
        Success: true,
        Results: rows,
        UserViewRunID: '',
        RowCount: rows.length,
        TotalRowCount: rows.length,
        ExecutionTime: 0,
        ErrorMessage: '',
      });
      const runViews = vi.fn(async (): Promise<RunViewResult<Row>[]> => [
        result([
          { MeetingID: 'MTG-A', Status: 'Ready', FileID: 'file-1' },
          { MeetingID: 'mtg-a', Status: 'Processing', FileID: null },
          { MeetingID: 'mtg-b', Status: 'Recording', FileID: null },
          { MeetingID: 'mtg-c', Status: 'Ready', FileID: null },
        ]),
        result([{ MeetingID: 'MTG-D' }]),
        result([
          { Description: 'Whiteboard snapshot from room r-e (meet-meeting-id:abcd-0005)' },
          { Description: 'Whiteboard snapshot from room r-x (meet-meeting-id:not-asked)' },
        ]),
      ]);
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunViews: runViews } as Pick<RunView, 'RunViews'> as RunView);
      const flags = await LoadMeetRecordingFlags(provider as IMetadataProvider, ['mtg-a', 'mtg-b', 'mtg-c', 'mtg-d', 'ABCD-0005', ' ']);
      expect(runViews).toHaveBeenCalledOnce();
      expect(flags.Get('mtg-a')).toEqual({ HasRecording: true, HasVideo: true, RecordingProcessing: false });
      expect(flags.Get('mtg-b')).toEqual({ HasRecording: false, RecordingProcessing: true });
      expect(flags.Get('mtg-c')).toEqual({ HasRecording: false, RecordingProcessing: false });
      expect(flags.Get('mtg-d')).toEqual({ HasRecording: false, RecordingProcessing: false, HasChat: true });
      expect(flags.Get('abcd-0005')).toEqual({ HasRecording: false, RecordingProcessing: false, HasWhiteboard: true });
      expect(flags.Get('not-asked')).toBeUndefined();
    });

    it('classifies sound-only and unplayable segments honestly (M1-R2)', async () => {
      type Row = { MeetingID?: string; Status?: string; FileID?: string | null; RecordingMode?: string; MimeType?: string | null };
      const result = (rows: Row[]): RunViewResult<Row> => ({
        Success: true,
        Results: rows,
        UserViewRunID: '',
        RowCount: rows.length,
        TotalRowCount: rows.length,
        ExecutionTime: 0,
        ErrorMessage: '',
      });
      const runViews = vi.fn(async (): Promise<RunViewResult<Row>[]> => [
        result([
          { MeetingID: 'mtg-audio', Status: 'Ready', FileID: 'f-1', RecordingMode: 'AudioOnly', MimeType: null },
          { MeetingID: 'mtg-ogg', Status: 'Ready', FileID: 'f-2', RecordingMode: 'Composite', MimeType: 'audio/ogg' },
          { MeetingID: 'mtg-tracks', Status: 'Ready', FileID: 'f-3', RecordingMode: 'PerTrack', MimeType: null },
          { MeetingID: 'mtg-video', Status: 'Ready', FileID: 'f-4', RecordingMode: 'Composite', MimeType: 'video/mp4' },
        ]),
        result([]),
        result([]),
      ]);
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunViews: runViews } as Pick<RunView, 'RunViews'> as RunView);
      const flags = await LoadMeetRecordingFlags(provider as IMetadataProvider, ['mtg-audio', 'mtg-ogg', 'mtg-tracks', 'mtg-video']);
      expect(ResolveMeetMemoryBadge(meeting({ ID: 'mtg-audio' }), flags.Get('mtg-audio')).Label).toBe('Audio + Recap');
      expect(ResolveMeetMemoryBadge(meeting({ ID: 'mtg-ogg' }), flags.Get('mtg-ogg')).Label).toBe('Audio + Recap');
      expect(ResolveMeetMemoryBadge(meeting({ ID: 'mtg-tracks' }), flags.Get('mtg-tracks')).Label).toBe('No recording');
      expect(ResolveMeetMemoryBadge(meeting({ ID: 'mtg-video' }), flags.Get('mtg-video')).Label).toBe('Video + Recap');
    });

    it('skips the query when there are no meetings', async () => {
      const spy = vi.spyOn(RunView, 'FromMetadataProvider');
      const flags = await LoadMeetRecordingFlags(provider as IMetadataProvider, []);
      expect(spy).not.toHaveBeenCalled();
      expect(flags.Get('anything')).toBeUndefined();
    });
  });

  describe('schedule confirmation & status lines', () => {
    it('shows the local-time range, invite delivery, the join link and keeps the .ics', () => {
      const confirmation = BuildMeetScheduleConfirmation(
        meeting({ JoinCode: 'Q4-RENEW', ScheduledStartAt: '2026-12-18T15:00:00Z', ScheduledEndAt: '2026-12-18T15:45:00Z' }),
        { InviteSent: false, IcsContent: 'BEGIN:VCALENDAR', IsEdit: false },
        'https://explorer.example.test',
        'UTC',
      );
      expect(confirmation.WhenLabel).toBe('Dec 18, 3:00 PM – 3:45 PM');
      expect(confirmation.InviteStatus).toContain('not emailed');
      expect(confirmation.JoinUrl).toBe('https://explorer.example.test/meet/Q4-RENEW');
      expect(confirmation.IcsContent).toBe('BEGIN:VCALENDAR');
    });

    it('says invites were emailed when they were', () => {
      const confirmation = BuildMeetScheduleConfirmation(meeting({}), { InviteSent: true, IcsContent: null, IsEdit: false });
      expect(confirmation.InviteStatus).toContain('emailed to your guests');
      expect(confirmation.WhenLabel).toBe('No start time set');
    });

    it('builds the join link only with a code, and the PiP AI status from the behavior', () => {
      expect(BuildMeetJoinLink(meeting({}), null)).toBeNull();
      expect(BuildMeetAiAgentStatus('Sage', 'silent_scribe')).toBe('Sage · Silent Scribe');
      expect(BuildMeetAiAgentStatus(null, 'co_host')).toBeNull();
    });
  });
});
