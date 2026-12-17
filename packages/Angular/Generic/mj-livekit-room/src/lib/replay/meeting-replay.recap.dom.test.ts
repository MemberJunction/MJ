import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, UserInfo, type IMetadataProvider, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import type { GraphQLMeetingClient, MeetingInfo } from '@memberjunction/graphql-dataprovider';
import { BuildWhiteboardArtifactMeetingMarker, FormatMeetingRange, FormatMeetingTimestamp } from '@memberjunction/livekit-room-core';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJMeetingReplayComponent, type MeetingRecapAskAgentRequest, type MeetingRecapAskAgentResult } from './meeting-replay.component';
import {
  BuildRecapChapterLabel,
  DeriveMeetingRecapChapters,
  FindActiveChapterIndex,
  MAX_DERIVED_RECAP_CHAPTERS,
  type MeetingRecapDecisionItem,
  type MeetingReplaySegment,
  type MeetingReplayTranscriptCue,
} from './meeting-replay-utils';

async function settle(f: { detectChanges: () => void; whenStable: () => Promise<void> }): Promise<void> {
  f.detectChanges();
  await new Promise((r) => setTimeout(r, 0));
  f.detectChanges();
  await f.whenStable();
  f.detectChanges();
}

/** Typed test double: the recap reads only `CurrentUser`. */
const PROVIDER_DOUBLE: Pick<IMetadataProvider, 'CurrentUser'> = {
  CurrentUser: new UserInfo(undefined, { ID: 'user-host', Name: 'Elena Vance', Email: 'elena@example.org' }),
};
const PROVIDER = PROVIDER_DOUBLE as IMetadataProvider;
/** A RunView double exposing the two calls the recap makes. */
const runViewDouble = (runViews: Pick<RunView, 'RunViews'>['RunViews']): RunView =>
  ({ RunViews: runViews, RunView: vi.fn() }) as Pick<RunView, 'RunViews' | 'RunView'> as RunView;

function makeMeeting(overrides: Partial<MeetingInfo> = {}): MeetingInfo {
  return {
    ID: 'A1B2C3D4-0000-4000-8000-00000000AB12',
    Title: 'Acme Corp — Q4 Enterprise Renewal',
    HostUserID: 'user-host',
    HostUserName: 'Elena Vance',
    RoomName: 'mj_mtg_room_1',
    Status: 'Ended',
    StartedAt: '2026-12-16T16:00:00.000Z',
    EndedAt: '2026-12-16T16:42:00.000Z',
    AllowPhoneDialIn: false,
    RecordingPolicy: 'Allowed',
    ChatPolicy: 'Everyone',
    TranscriptID: 'tr-1',
    Participants: [],
    CreatedAt: '2026-12-16T15:00:00.000Z',
    UpdatedAt: '2026-12-16T16:42:00.000Z',
    ...overrides,
  };
}

const SEGMENTS: MeetingReplaySegment[] = [
  {
    ID: 'seg-1',
    MeetingID: 'm',
    FileID: 'file-1',
    EgressID: 'EG_1',
    SegmentIndex: 1,
    RecordingMode: 'Composite',
    Status: 'Ready',
    StartedAt: '2026-12-16T16:00:00.000Z',
    EndedAt: '2026-12-16T16:10:00.000Z',
    DurationSeconds: 600,
    MediaUrl: 'https://cdn.example.test/seg-1.mp4',
  },
];

/** 8 minutes of transcript: derived chapters land at the cues opening each window. */
const CUES: MeetingReplayTranscriptCue[] = [
  { ID: 'c1', Sequence: 0, StartMs: 0, EndMs: 50_000, SpeakerLabel: 'Elena Vance', Text: 'Intro and seat count for the renewal today.' },
  { ID: 'c2', Sequence: 1, StartMs: 130_000, EndMs: 170_000, SpeakerLabel: 'Marcus Chen', Text: 'The 120-seat tier with SSO works for us.' },
  { ID: 'c3', Sequence: 2, StartMs: 250_000, EndMs: 300_000, SpeakerLabel: 'Priya Nair', Text: 'Whiteboard rollout plan.' },
  { ID: 'c4', Sequence: 3, StartMs: 400_000, EndMs: 480_000, SpeakerLabel: 'Elena Vance', Text: 'MSA timeline and next steps.' },
];

const DECISIONS: MeetingRecapDecisionItem[] = [
  { ID: 'd1', Title: 'Task Created: Send revised 120-seat MSA', Detail: 'Assigned to Elena Vance', Kind: 'task', EntityName: 'MJ: Tasks', RecordID: 'task-9' },
  { ID: 'd2', Title: 'Decision: SSO included in the annual tier', Kind: 'decision' },
];

describe('<mj-meeting-replay> post-call Recap (MJ Meet 2.0)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('notes-only recap: no media element or empty black box when there is no recording, with an honest badge', async () => {
    const f = renderComponentFixture(MJMeetingReplayComponent, {
      inputs: {
        Provider: PROVIDER,
        Meeting: makeMeeting(),
        SegmentsOverride: [],
        TranscriptCuesOverride: CUES,
        ChatMessagesOverride: [],
        SavedWhiteboardsOverride: [{ ArtifactID: 'wb-1', Name: 'Q4 Rollout Diagram', CreatedAt: '2026-12-16T16:30:00.000Z' }],
        ExecutiveSummary: 'Acme agreed to the 120-seat annual tier including SSO.',
        Decisions: DECISIONS,
      },
    });
    await settle(f);
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="replay-media-element"]')).toBeNull();
    expect(el.querySelector('video, audio')).toBeNull();
    expect(el.querySelector('[data-testid="replay-video-layout"]')).toBeNull();
    expect(el.querySelector('[data-testid="replay-notes-layout"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="replay-artifact-badge"]')?.textContent).toContain('Notes only');
    expect(el.querySelector('[data-testid="recap-summary-text"]')?.textContent).toContain('120-seat annual tier');
    expect(el.querySelector('[data-testid="recap-decision-d1"]')?.textContent).toContain('Send revised 120-seat MSA');
    expect(el.querySelector('[data-testid="recap-notes-transcript"]')?.textContent).toContain('MSA timeline');
    expect(el.querySelector('[data-testid="recap-wb-inspect-wb-1"]')?.textContent).toContain('Inspect Board');
    expect(el.querySelector('[data-testid="recap-ask-agent"]')?.textContent).toContain('Ask Sage about this meeting');
    expect(el.querySelector('[data-testid="replay-cc-toggle"]')).toBeNull();
  });

  it('archived chat without media is "Notes only" with an honest banner and a summary empty state that never points "below"', async () => {
    // Chat ONLY: no decisions, no transcript, no executive summary, no whiteboards, no recording — so archived chat alone
    // must be what earns the "Notes only" badge and banner.
    const f = renderComponentFixture(MJMeetingReplayComponent, {
      inputs: {
        Provider: PROVIDER,
        Meeting: makeMeeting({ TranscriptID: null }),
        SegmentsOverride: [],
        TranscriptCuesOverride: [],
        ChatMessagesOverride: [
          { ID: 'chat-1', SenderDisplayName: 'Elena Vance', Body: 'Sending the MSA tonight.', SentAt: '2026-12-16T16:05:00.000Z', Scope: 'Everyone' },
        ],
        SavedWhiteboardsOverride: [],
        ExecutiveSummary: null,
        Decisions: [],
      },
    });
    await settle(f);
    const comp = f.componentInstance;
    const el = f.nativeElement as HTMLElement;
    // The fixture really is chat-only.
    expect(comp.DecisionItems).toEqual([]);
    expect(comp.TranscriptCues).toEqual([]);
    expect(comp.SavedWhiteboards).toEqual([]);
    expect(comp.ExecutiveSummary).toBeNull();
    expect(comp.HasRecording).toBe(false);
    expect(comp.CapturedArtifactLabels).toEqual(['archived chat']);
    expect(el.querySelector('[data-testid="recap-notes-transcript"]')).toBeNull();
    // ...and archived chat alone yields "Notes only", never "No recording".
    expect(el.querySelector('[data-testid="replay-artifact-badge"]')?.textContent).toContain('Notes only');
    expect(el.querySelector('[data-testid="replay-artifact-badge"]')?.textContent).not.toContain('No recording');
    const banner = el.querySelector('[data-testid="replay-notes-only"]')?.textContent ?? '';
    expect(banner).toContain('No audio or video recording — archived chat is available below.');
    expect(banner).not.toContain('nothing was captured');
    const summary = el.querySelector('[data-testid="recap-summary-empty"]')?.textContent?.trim() ?? '';
    expect(summary).toBe('No executive summary was captured yet. Ask Sage to summarize this meeting.');
    expect(summary).not.toContain('below');
  });

  describe('notes-only banner never contradicts a recording notice', () => {
    const NOTES_INPUTS = { TranscriptCuesOverride: CUES, ChatMessagesOverride: [], SavedWhiteboardsOverride: [], Decisions: [] };

    it('saved-but-unplayable segments: the banner lists the notes without claiming there is no recording', async () => {
      const f = renderComponentFixture(MJMeetingReplayComponent, {
        inputs: {
          Provider: PROVIDER,
          Meeting: makeMeeting(),
          // Ready, but no media URL and no file to resolve one from: saved, not playable here.
          SegmentsOverride: [{ ...SEGMENTS[0], FileID: null, MediaUrl: null }],
          ...NOTES_INPUTS,
        },
      });
      await settle(f);
      const el = f.nativeElement as HTMLElement;
      expect(f.componentInstance.UnplayableSegmentCount).toBe(1);
      expect(el.querySelector('[data-testid="replay-recording-unplayable"]')?.textContent).toContain('1 recording segment is saved but not playable here.');
      const banner = el.querySelector('[data-testid="replay-notes-only"]')?.textContent ?? '';
      expect(banner).toContain('The transcript is available below.');
      expect(banner).not.toContain('No audio or video recording');
      expect(banner).not.toContain('No recording');
    });

    it('a failed recording lookup: the banner lists the notes without claiming there is no recording', async () => {
      const failingClient = {
        MeetingRecordingSegments: vi.fn().mockRejectedValue(new Error('gateway timeout')),
      } as Pick<GraphQLMeetingClient, 'MeetingRecordingSegments'> as GraphQLMeetingClient;
      const f = renderComponentFixture(MJMeetingReplayComponent, {
        inputs: { Provider: PROVIDER, Meeting: makeMeeting(), MeetingClientOverride: failingClient, ...NOTES_INPUTS },
      });
      await settle(f);
      const el = f.nativeElement as HTMLElement;
      expect(el.querySelector('[data-testid="replay-recording-lookup-error"]')?.textContent).toContain('gateway timeout');
      const banner = el.querySelector('[data-testid="replay-notes-only"]')?.textContent ?? '';
      expect(banner).toContain('The transcript is available below.');
      expect(banner).not.toContain('No audio or video recording');
    });

    it('a failed recording lookup with nothing captured never says "No recording" either', async () => {
      const failingClient = {
        MeetingRecordingSegments: vi.fn().mockRejectedValue(new Error('gateway timeout')),
      } as Pick<GraphQLMeetingClient, 'MeetingRecordingSegments'> as GraphQLMeetingClient;
      const f = renderComponentFixture(MJMeetingReplayComponent, {
        inputs: {
          Provider: PROVIDER,
          Meeting: makeMeeting(),
          MeetingClientOverride: failingClient,
          TranscriptCuesOverride: [],
          ChatMessagesOverride: [],
          SavedWhiteboardsOverride: [],
          Decisions: [],
        },
      });
      await settle(f);
      expect(f.componentInstance.NotesOnlyExplanation).toBe('No transcript, chat or notes were captured for this meeting.');
    });
  });

  it('names a lone transcript in the singular in the notes-only banner', async () => {
    const f = renderComponentFixture(MJMeetingReplayComponent, {
      inputs: { Provider: PROVIDER, Meeting: makeMeeting(), SegmentsOverride: [], TranscriptCuesOverride: CUES, ChatMessagesOverride: [], SavedWhiteboardsOverride: [] },
    });
    await settle(f);
    expect(f.componentInstance.NotesOnlyExplanation).toBe('No audio or video recording — the transcript is available below.');
  });

  it('shows "No recording" with clean empty states when nothing was captured, and "Processing" while media renders', async () => {
    const empty = renderComponentFixture(MJMeetingReplayComponent, {
      inputs: { Provider: PROVIDER, Meeting: makeMeeting(), SegmentsOverride: [], TranscriptCuesOverride: [], ChatMessagesOverride: [], SavedWhiteboardsOverride: [] },
    });
    await settle(empty);
    const el = empty.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="replay-artifact-badge"]')?.textContent).toContain('No recording');
    expect(el.querySelector('[data-testid="recap-summary-empty"]')?.textContent?.trim()).toBe(
      'No executive summary or transcript was captured for this meeting.',
    );
    expect(el.querySelector('[data-testid="recap-decisions-empty"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="recap-whiteboards-empty"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="recap-notes-transcript"]')).toBeNull();

    const processing = renderComponentFixture(MJMeetingReplayComponent, {
      inputs: {
        Provider: PROVIDER,
        Meeting: makeMeeting(),
        SegmentsOverride: [{ ...SEGMENTS[0], Status: 'Processing', MediaUrl: null }],
        TranscriptCuesOverride: [],
        ChatMessagesOverride: [],
        SavedWhiteboardsOverride: [],
      },
    });
    await settle(processing);
    expect((processing.nativeElement as HTMLElement).querySelector('[data-testid="replay-artifact-badge"]')?.textContent).toContain('Processing');
    expect((processing.nativeElement as HTMLElement).querySelector('[data-testid="replay-media-element"]')).toBeNull();
  });

  it('video recap: AI chapter pills derived from the transcript, synced to playback, and clicking seeks', async () => {
    const f = renderComponentFixture(MJMeetingReplayComponent, {
      inputs: {
        Provider: PROVIDER,
        Meeting: makeMeeting(),
        SegmentsOverride: SEGMENTS,
        TranscriptCuesOverride: CUES,
        TranscriptOriginOverride: '2026-12-16T16:00:00.000Z',
        ChatMessagesOverride: [],
        SavedWhiteboardsOverride: [],
      },
    });
    await settle(f);
    const comp = f.componentInstance;
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="replay-media-element"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="replay-artifact-badge"]')?.textContent).toContain('Video + Recap');
    expect(comp.Chapters.map((c) => c.StartMs)).toEqual([0, 130_000, 250_000, 400_000]);
    expect(el.querySelectorAll('[data-testid^="replay-chapter-"]').length).toBe(4);
    expect(comp.ActiveChapterIndex).toBe(0);

    (el.querySelector('[data-testid="replay-chapter-2"]') as HTMLButtonElement).click();
    await settle(f);
    expect(comp.CumulativeCurrentSeconds).toBe(250);
    expect(comp.ActiveChapterIndex).toBe(2);
    expect(el.querySelector('[data-testid="replay-chapter-2"]')?.getAttribute('aria-selected')).toBe('true');
  });

  it('prefers explicit chapters over derived ones', async () => {
    const f = renderComponentFixture(MJMeetingReplayComponent, {
      inputs: {
        Provider: PROVIDER,
        Meeting: makeMeeting(),
        SegmentsOverride: SEGMENTS,
        TranscriptCuesOverride: CUES,
        ChatMessagesOverride: [],
        SavedWhiteboardsOverride: [],
        ChaptersOverride: [
          { ID: 'x2', Label: '120-Seat Tier + SSO Decision', StartMs: 120_000 },
          { ID: 'x1', Label: 'Intro & Seat Count', StartMs: 0 },
        ],
      },
    });
    await settle(f);
    expect(f.componentInstance.Chapters.map((c) => c.Label)).toEqual(['Intro & Seat Count', '120-Seat Tier + SSO Decision']);
  });

  it('Ask Sage waits for an acknowledged answer, keeps the draft on failure, and decisions open their MJ record (H10)', async () => {
    const handler = vi
      .fn<(r: MeetingRecapAskAgentRequest) => Promise<MeetingRecapAskAgentResult>>()
      .mockResolvedValueOnce({ Success: false, ErrorMessage: 'Sage is offline' })
      .mockResolvedValueOnce({ Success: true, Answer: 'Marcus owes the revised MSA by Friday.' });
    const f = renderComponentFixture(MJMeetingReplayComponent, {
      inputs: {
        Provider: PROVIDER,
        Meeting: makeMeeting(),
        SegmentsOverride: [],
        TranscriptCuesOverride: [],
        ChatMessagesOverride: [],
        SavedWhiteboardsOverride: [],
        Decisions: DECISIONS,
        AskAgentHandler: handler,
      },
    });
    await settle(f);
    const comp = f.componentInstance;
    const asks: MeetingRecapAskAgentRequest[] = [];
    comp.AskAgentRequested.subscribe((a) => asks.push(a));
    comp.AskQuestion = '   ';
    await comp.SubmitAskAgent();
    expect(handler).not.toHaveBeenCalled();

    comp.AskQuestion = 'What does Marcus owe us?';
    await comp.SubmitAskAgent();
    expect(comp.AskQuestion).toBe('What does Marcus owe us?');
    expect(comp.AskAgentNote).toBe('Sage is offline');
    expect(asks).toHaveLength(0);

    await comp.SubmitAskAgent();
    expect(handler).toHaveBeenLastCalledWith({ MeetingID: 'A1B2C3D4-0000-4000-8000-00000000AB12', Question: 'What does Marcus owe us?' });
    expect(comp.AskQuestion).toBe('');
    expect(asks).toHaveLength(1);

    const opened: MeetingRecapDecisionItem[] = [];
    comp.RecordOpened.subscribe((d) => opened.push(d));
    await settle(f);
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="recap-ask-answer"]')?.textContent).toContain('revised MSA');
    expect(el.querySelector('[data-testid="recap-decision-open-d2"]')).toBeNull();
    (el.querySelector('[data-testid="recap-decision-open-d1"]') as HTMLButtonElement).click();
    expect(opened.map((d) => d.ID)).toEqual(['d1']);
  });

  it('without a handler the Ask box is unavailable and never pretends a question was sent', async () => {
    const f = renderComponentFixture(MJMeetingReplayComponent, {
      inputs: { Provider: PROVIDER, Meeting: makeMeeting(), SegmentsOverride: [], TranscriptCuesOverride: [], ChatMessagesOverride: [], SavedWhiteboardsOverride: [] },
    });
    await settle(f);
    const comp = f.componentInstance;
    comp.AskQuestion = 'Summarize';
    await comp.SubmitAskAgent();
    expect(comp.AskQuestion).toBe('Summarize');
    await settle(f);
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="recap-ask-unavailable"]')?.textContent).toContain("isn't available here");
    expect(el.textContent).not.toContain('Sent to');
  });

  it('renders timestamps in the viewer local zone (no un-timezoned date pipes)', async () => {
    const f = renderComponentFixture(MJMeetingReplayComponent, {
      inputs: {
        Provider: PROVIDER,
        Meeting: makeMeeting(),
        SegmentsOverride: SEGMENTS,
        TranscriptCuesOverride: [],
        ChatMessagesOverride: [{ ID: 'chat-1', SenderDisplayName: 'Marcus Chen', Body: 'Thanks all', SentAt: '2026-12-16T16:05:00.000Z', Scope: 'Everyone' }],
        SavedWhiteboardsOverride: [],
      },
    });
    await settle(f);
    const comp = f.componentInstance;
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="replay-meeting-time"]')?.textContent).toContain(
      FormatMeetingRange('2026-12-16T16:00:00.000Z', '2026-12-16T16:42:00.000Z'),
    );
    comp.SelectTab('chat');
    await settle(f);
    expect(el.querySelector('[data-testid="replay-chat-msg-chat-1"]')?.textContent).toContain(
      FormatMeetingTimestamp('2026-12-16T16:05:00.000Z', { Style: 'time' }),
    );
    const source = readFileSync(resolve(__dirname, 'meeting-replay.component.ts'), 'utf8');
    expect(source).not.toMatch(/\|\s*date\s*:/);
  });

  it('loads saved whiteboards by the meeting marker plus the EXACT legacy room phrase, deduped by ID, never leaking other boards (H6)', async () => {
    const marker = BuildWhiteboardArtifactMeetingMarker('A1B2C3D4-0000-4000-8000-00000000AB12');
    const otherMarker = BuildWhiteboardArtifactMeetingMarker('FFFFFFFF-0000-4000-8000-000000000000');
    const runViews = vi.fn(async (_params: RunViewParams[]) => [
      {
        Success: true,
        Results: [{ ID: 'ART-NEW', Name: 'Q4 Rollout Diagram', Description: `Whiteboard snapshot from room mj_mtg_room_1 (${marker})`, __mj_CreatedAt: '2026-12-16T16:30:00Z' }],
      },
      {
        Success: true,
        Results: [
          { ID: 'art-new', Name: 'Q4 Rollout Diagram', Description: `Whiteboard snapshot from room mj_mtg_room_1 (${marker})`, __mj_CreatedAt: '2026-12-16T16:30:00Z' },
          { ID: 'ART-OLD', Name: 'Legacy board', Description: 'Whiteboard snapshot from room mj_mtg_room_1', __mj_CreatedAt: '2026-12-16T16:10:00Z' },
          { ID: 'ART-OTHER', Name: 'Other meeting', Description: `Whiteboard snapshot from room mj_mtg_room_1 (${otherMarker})`, __mj_CreatedAt: '2026-12-16T16:05:00Z' },
        ],
      },
    ] as RunViewResult[]);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(runViewDouble(runViews));

    const f = renderComponentFixture(MJMeetingReplayComponent, {
      inputs: { Provider: PROVIDER, Meeting: makeMeeting({ TranscriptID: undefined }), SegmentsOverride: [], ChatMessagesOverride: [] },
    });
    await settle(f);
    const params = runViews.mock.calls[0][0];
    expect(params).toHaveLength(2);
    expect(params[0].EntityName).toBe('MJ: Artifacts');
    // ONE canonical Whiteboard artifact type (metadata/artifact-types) for both save and lookup.
    expect(params[0].ExtraFilter).toContain("TypeID='D37C0785-C5FD-42B4-9442-D48B076E2BA4'");
    expect(params[0].ExtraFilter).toContain(`Description LIKE '%meet-meeting-id:a1b2c3d4-0000-4000-8000-00000000ab12%'`);
    // Legacy fallback: the exact legacy phrase only (no contains match that pulls in other rooms).
    expect(params[1].ExtraFilter).toContain("Description = 'Whiteboard snapshot from room mj_mtg_room_1'");
    expect(f.componentInstance.SavedWhiteboards.map((w) => w.ArtifactID)).toEqual(['ART-NEW', 'ART-OLD']);
  });

  it('still finds legacy-only boards when the marker query returns nothing', async () => {
    const runViews = vi.fn(async () => [
      { Success: true, Results: [] },
      { Success: true, Results: [{ ID: 'ART-OLD', Name: 'Legacy board', Description: 'Whiteboard snapshot from room mj_mtg_room_1' }] },
    ] as RunViewResult[]);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(runViewDouble(runViews));
    const f = renderComponentFixture(MJMeetingReplayComponent, {
      inputs: { Provider: PROVIDER, Meeting: makeMeeting({ TranscriptID: undefined }), SegmentsOverride: [], ChatMessagesOverride: [] },
    });
    await settle(f);
    expect(f.componentInstance.SavedWhiteboards.map((w) => w.ArtifactID)).toEqual(['ART-OLD']);
    expect((f.nativeElement as HTMLElement).querySelector('[data-testid="replay-artifact-badge"]')?.textContent).toContain('Notes only');
  });

  it('pure chapter helpers: labels, caps, and active-chapter lookup', () => {
    expect(BuildRecapChapterLabel('Intro and seat count for the renewal today.')).toBe('Intro and seat count for the…');
    expect(BuildRecapChapterLabel('Wrap-up.')).toBe('Wrap-up');
    expect(BuildRecapChapterLabel('')).toBe('Discussion');
    expect(DeriveMeetingRecapChapters([])).toEqual([]);
    const short = DeriveMeetingRecapChapters([{ ID: 'a', Sequence: 0, StartMs: 5_000, EndMs: 20_000, SpeakerLabel: 'S', Text: 'Hello there' }]);
    expect(short).toEqual([{ ID: 'chapter-a', Label: 'Hello there', StartMs: 5_000 }]);
    const many: MeetingReplayTranscriptCue[] = Array.from({ length: 60 }, (_, i) => ({
      ID: `k${i}`,
      Sequence: i,
      StartMs: i * 60_000,
      EndMs: i * 60_000 + 30_000,
      SpeakerLabel: 'S',
      Text: `Topic ${i}`,
    }));
    expect(DeriveMeetingRecapChapters(many)).toHaveLength(MAX_DERIVED_RECAP_CHAPTERS);
    const chapters = DeriveMeetingRecapChapters(CUES);
    expect(FindActiveChapterIndex(chapters, null)).toBe(-1);
    expect(FindActiveChapterIndex(chapters, 140_000)).toBe(1);
    expect(FindActiveChapterIndex(chapters, 999_999)).toBe(3);
  });
});
