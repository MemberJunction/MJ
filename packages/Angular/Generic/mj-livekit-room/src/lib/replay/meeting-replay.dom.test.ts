import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import type { MeetingInfo } from '@memberjunction/graphql-dataprovider';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJMeetingReplayComponent } from './meeting-replay.component';
import {
  BuildReplayPlaylist,
  BuildWebVttForSegment,
  BuildWebVttFromTranscriptCues,
  CanUserAccessMeetingReplay,
  EscapeWebVttSpeaker,
  EscapeWebVttText,
  ResolveSegmentForTimestamp,
  ResolveTranscriptCueSeekTarget,
  ResolveTranscriptMsForPlayback,
  type MeetingReplayChatItem,
  type MeetingReplaySegment,
  type MeetingReplayTranscriptCue,
  type MeetingReplayWhiteboardItem,
} from './meeting-replay-utils';

async function settle(f: { detectChanges: () => void; whenStable: () => Promise<void> }): Promise<void> {
  f.detectChanges();
  await new Promise((resolve) => setTimeout(resolve, 0));
  f.detectChanges();
  await f.whenStable();
  f.detectChanges();
}

function makeProvider(userId: string): IMetadataProvider {
  return {
    CurrentUser: { ID: userId, Name: 'Test User', Email: 'user@example.com' },
  } as unknown as IMetadataProvider;
}

function makeMeeting(overrides: Partial<MeetingInfo> = {}): MeetingInfo {
  return {
    ID: 'mtg-replay-1',
    Title: 'Q4 Product Architecture Replay',
    HostUserID: 'user-host-1',
    HostUserName: 'Taylor Host',
    RoomName: 'mj-mtg-replay-room-1',
    Status: 'Ended',
    EndedAt: '2026-12-14T18:30:00.000Z',
    AllowPhoneDialIn: false,
    RecordingPolicy: 'Allowed',
    ChatPolicy: 'Everyone',
    TranscriptID: 'tr-1',
    Participants: [
      {
        ID: 'part-1',
        MeetingID: 'mtg-replay-1',
        UserID: 'user-attendee-1',
        UserName: 'Jordan Attendee',
        Role: 'Attendee',
        InviteStatus: 'Accepted',
      },
      {
        ID: 'part-banned',
        MeetingID: 'mtg-replay-1',
        UserID: 'user-banned-1',
        UserName: 'Banned Guest',
        Role: 'Attendee',
        InviteStatus: 'Accepted',
        BannedAt: '2026-12-14T18:05:00.000Z',
      },
    ],
    CreatedAt: '2026-12-14T17:00:00.000Z',
    UpdatedAt: '2026-12-14T18:30:00.000Z',
    ...overrides,
  };
}

const SAMPLE_SEGMENTS: MeetingReplaySegment[] = [
  {
    ID: 'seg-2',
    MeetingID: 'mtg-replay-1',
    FileID: 'file-seg-2',
    EgressID: 'EG_2',
    SegmentIndex: 2,
    RecordingMode: 'AudioOnly',
    Status: 'Ready',
    StartedAt: '2026-12-14T17:00:30.000Z',
    EndedAt: '2026-12-14T17:02:30.000Z',
    DurationSeconds: 120,
    MimeType: 'audio/mp4',
    MediaUrl: 'https://cdn.example.test/seg-2.m4a',
  },
  {
    ID: 'seg-1',
    MeetingID: 'mtg-replay-1',
    FileID: 'file-seg-1',
    EgressID: 'EG_1',
    SegmentIndex: 1,
    RecordingMode: 'Composite',
    Status: 'Ready',
    StartedAt: '2026-12-14T17:00:00.000Z',
    EndedAt: '2026-12-14T17:00:30.000Z',
    DurationSeconds: 30,
    MimeType: 'video/mp4',
    MediaUrl: 'https://cdn.example.test/seg-1.mp4',
  },
  {
    ID: 'seg-failed',
    MeetingID: 'mtg-replay-1',
    EgressID: 'EG_FAIL',
    SegmentIndex: 3,
    RecordingMode: 'Composite',
    Status: 'Failed',
    StartedAt: '2026-12-14T17:13:00.000Z',
    ErrorMessage: 'Upload error',
  },
];

const SAMPLE_CUES: MeetingReplayTranscriptCue[] = [
  {
    ID: 'cue-1',
    Sequence: 0,
    StartMs: 5_000,
    EndMs: 14_000,
    SpeakerLabel: 'Taylor Host',
    Text: 'Welcome everyone to the Q4 architecture review.',
  },
  {
    ID: 'cue-2',
    Sequence: 1,
    StartMs: 42_000, // 00:42 -> falls in Segment 2 at offset 12s (since Segment 1 is 30s)
    EndMs: 52_000,
    SpeakerLabel: 'Jordan Attendee',
    Text: 'Let us verify multi-segment replay seeking at forty-two seconds.',
  },
];

const SAMPLE_CHAT: MeetingReplayChatItem[] = [
  {
    ID: 'chat-1',
    SenderDisplayName: 'Taylor Host',
    Body: 'Sharing the architecture link in chat.',
    SentAt: '2026-12-14T17:05:00.000Z',
    Scope: 'Everyone',
  },
  {
    ID: 'chat-2',
    SenderDisplayName: 'Jordan Attendee',
    Body: 'Looks great — saved the whiteboard diagram too.',
    SentAt: '2026-12-14T17:08:00.000Z',
    Scope: 'Everyone',
  },
];

const SAMPLE_WHITEBOARDS: MeetingReplayWhiteboardItem[] = [
  {
    ArtifactID: 'wb-art-1',
    Name: 'System Topology Sketch',
    Description: 'Whiteboard snapshot from room mj-mtg-replay-room-1',
  },
];

describe('<mj-meeting-replay> (P4-B synchronized post-meeting replay workspace)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('orders Ready segments by SegmentIndex, auto-advances on ended, and allows manual segment switching', async () => {
    const f = renderComponentFixture(MJMeetingReplayComponent, {
      inputs: {
        Provider: makeProvider('user-host-1'),
        Meeting: makeMeeting(),
        SegmentsOverride: SAMPLE_SEGMENTS,
        TranscriptCuesOverride: SAMPLE_CUES,
        ChatMessagesOverride: SAMPLE_CHAT,
        SavedWhiteboardsOverride: SAMPLE_WHITEBOARDS,
      },
    });
    await settle(f);

    const comp = f.componentInstance;
    // Failed segment excluded; ordered Segment 1 (Composite 30s), Segment 2 (AudioOnly 120s)
    expect(comp.Playlist.map((e) => e.Segment.SegmentIndex)).toEqual([1, 2]);
    expect(comp.ActivePlaylistIndex).toBe(0);
    expect(comp.ActiveMediaUrl).toBe('https://cdn.example.test/seg-1.mp4');
    expect(comp.TotalDurationSeconds).toBe(150);

    const seg1Pill = f.nativeElement.querySelector('[data-testid="replay-segment-pill-1"]') as HTMLButtonElement | null;
    const seg2Pill = f.nativeElement.querySelector('[data-testid="replay-segment-pill-2"]') as HTMLButtonElement | null;
    expect(seg1Pill).not.toBeNull();
    expect(seg2Pill).not.toBeNull();
    expect(seg2Pill?.textContent).toContain('Audio Only');

    // Auto-advance from Segment 1 -> Segment 2 when media ends
    const segmentChanges: number[] = [];
    comp.SegmentChanged.subscribe((ev) => segmentChanges.push(ev.SegmentIndex));
    comp.OnMediaEnded();
    await settle(f);

    expect(comp.ActivePlaylistIndex).toBe(1);
    expect(comp.ActiveMediaUrl).toBe('https://cdn.example.test/seg-2.m4a');
    expect(segmentChanges).toEqual([2]);
    expect(f.nativeElement.querySelector('[data-testid="replay-audio-stage"]')).not.toBeNull();

    // Click Segment 1 pill to switch back
    seg1Pill?.click();
    await settle(f);
    expect(comp.ActivePlaylistIndex).toBe(0);
    expect(comp.ActiveMediaUrl).toBe('https://cdn.example.test/seg-1.mp4');
  });

  it('seeks to the correct segment and offset when clicking a transcript line at 00:42 and toggles WebVTT captions', async () => {
    const f = renderComponentFixture(MJMeetingReplayComponent, {
      inputs: {
        Provider: makeProvider('user-attendee-1'),
        Meeting: makeMeeting(),
        SegmentsOverride: SAMPLE_SEGMENTS,
        TranscriptCuesOverride: SAMPLE_CUES,
        ChatMessagesOverride: SAMPLE_CHAT,
        SavedWhiteboardsOverride: SAMPLE_WHITEBOARDS,
      },
    });
    await settle(f);

    const comp = f.componentInstance;
    const cue2Btn = f.nativeElement.querySelector('[data-testid="replay-cue-seek-cue-2"]') as HTMLButtonElement | null;
    expect(cue2Btn).not.toBeNull();
    expect(cue2Btn?.textContent).toContain('00:42');

    cue2Btn?.click();
    await settle(f);

    // 42s falls inside Segment 2 (starts at 30s) at offset 12s
    expect(comp.ActivePlaylistIndex).toBe(1);
    expect(comp.CumulativeCurrentSeconds).toBe(42);
    expect(comp.ActiveCue?.ID).toBe('cue-2');

    // Toggle WebVTT Closed Captions ON -> caption overlay renders active cue text
    const ccBtn = f.nativeElement.querySelector('[data-testid="replay-cc-toggle"]') as HTMLButtonElement | null;
    expect(ccBtn).not.toBeNull();
    expect(comp.CaptionsVisible).toBe(false);

    ccBtn?.click();
    await settle(f);
    expect(comp.CaptionsVisible).toBe(true);
    const overlay = f.nativeElement.querySelector('[data-testid="replay-caption-overlay"]');
    expect(overlay?.textContent).toContain('forty-two seconds');
  });

  it('switches companion drawer tabs between Transcript, searchable Chat Archive, and Saved Whiteboards', async () => {
    const f = renderComponentFixture(MJMeetingReplayComponent, {
      inputs: {
        Provider: makeProvider('user-host-1'),
        Meeting: makeMeeting(),
        SegmentsOverride: SAMPLE_SEGMENTS,
        TranscriptCuesOverride: SAMPLE_CUES,
        ChatMessagesOverride: SAMPLE_CHAT,
        SavedWhiteboardsOverride: SAMPLE_WHITEBOARDS,
      },
    });
    await settle(f);

    const comp = f.componentInstance;

    // Switch to Chat Archive tab and filter by query
    const chatTab = f.nativeElement.querySelector('[data-testid="replay-tab-chat"]') as HTMLButtonElement | null;
    chatTab?.click();
    await settle(f);
    expect(f.nativeElement.querySelector('[data-testid="replay-panel-chat"]')).not.toBeNull();
    expect(comp.FilteredChatMessages).toHaveLength(2);

    comp.ChatSearchQuery = 'whiteboard';
    f.detectChanges();
    expect(comp.FilteredChatMessages).toHaveLength(1);
    expect(comp.FilteredChatMessages[0].ID).toBe('chat-2');

    // Switch to Saved Whiteboards tab and emit WhiteboardOpened on Open click
    const opened: MeetingReplayWhiteboardItem[] = [];
    comp.WhiteboardOpened.subscribe((wb) => opened.push(wb));

    const wbTab = f.nativeElement.querySelector('[data-testid="replay-tab-whiteboards"]') as HTMLButtonElement | null;
    wbTab?.click();
    await settle(f);
    expect(f.nativeElement.querySelector('[data-testid="replay-panel-whiteboards"]')).not.toBeNull();

    const openBtn = f.nativeElement.querySelector('[data-testid="replay-wb-open-wb-art-1"]') as HTMLButtonElement | null;
    openBtn?.click();
    expect(opened).toHaveLength(1);
    expect(opened[0].ArtifactID).toBe('wb-art-1');
  });

  it('enforces strict participant/host access check: denies non-participants and banned users with zero leaked data', async () => {
    for (const deniedUserId of ['user-outsider-999', 'user-banned-1']) {
      const f = renderComponentFixture(MJMeetingReplayComponent, {
        inputs: {
          Provider: makeProvider(deniedUserId),
          Meeting: makeMeeting(),
          SegmentsOverride: SAMPLE_SEGMENTS,
          TranscriptCuesOverride: SAMPLE_CUES,
          ChatMessagesOverride: SAMPLE_CHAT,
          SavedWhiteboardsOverride: SAMPLE_WHITEBOARDS,
        },
      });
      await settle(f);

      const comp = f.componentInstance;
      expect(comp.AccessDenied).toBe(true);
      expect(comp.Playlist).toEqual([]);
      expect(comp.ActiveMediaUrl).toBeNull();
      expect(comp.TranscriptCues).toEqual([]);
      expect(comp.ChatMessages).toEqual([]);
      expect(comp.SavedWhiteboards).toEqual([]);
      expect(f.nativeElement.querySelector('[data-testid="meeting-replay-access-denied"]')).not.toBeNull();
      expect(f.nativeElement.querySelector('[data-testid="replay-media-element"]')).toBeNull();
    }
  });

  it('builds valid WebVTT and maps playlist timestamps accurately via pure helper functions', () => {
    const playlist = BuildReplayPlaylist(SAMPLE_SEGMENTS);
    expect(playlist).toHaveLength(2);
    expect(ResolveSegmentForTimestamp(playlist, 15)).toEqual({
      PlaylistIndex: 0,
      OffsetSeconds: 15,
      CumulativeSeconds: 15,
    });
    expect(ResolveSegmentForTimestamp(playlist, 42)).toEqual({
      PlaylistIndex: 1,
      OffsetSeconds: 12,
      CumulativeSeconds: 42,
    });

    const vtt = BuildWebVttFromTranscriptCues(SAMPLE_CUES);
    expect(vtt).toContain('WEBVTT');
    expect(vtt).toContain('00:00:42.000 --> 00:00:52.000');
    expect(vtt).toContain('<v Jordan Attendee>');

    expect(CanUserAccessMeetingReplay(makeMeeting(), 'user-host-1')).toBe(true);
    expect(CanUserAccessMeetingReplay(makeMeeting(), 'user-attendee-1')).toBe(true);
    expect(CanUserAccessMeetingReplay(makeMeeting(), 'user-banned-1')).toBe(false);
    expect(CanUserAccessMeetingReplay(makeMeeting(), 'stranger')).toBe(false);
  });

  it('maps transcript seek and builds per-segment WebVTT accurately across late recording starts and paused gaps (P1-3)', async () => {
    // Meeting & transcript start at 17:00:00Z.
    // Recording Segment 1 starts 60s late (17:01:00Z..17:01:30Z, 30s).
    // Paused for 5 minutes (17:01:30Z..17:06:30Z).
    // Recording Segment 2 runs 17:06:30Z..17:08:30Z (120s).
    const originIso = '2026-12-14T17:00:00.000Z';
    const originMs = Date.parse(originIso);
    const gappedSegments: MeetingReplaySegment[] = [
      {
        ID: 'gap-seg-1',
        MeetingID: 'mtg-gap-1',
        FileID: 'file-gap-1',
        EgressID: 'EG_GAP_1',
        SegmentIndex: 1,
        RecordingMode: 'Composite',
        Status: 'Ready',
        StartedAt: '2026-12-14T17:01:00.000Z',
        EndedAt: '2026-12-14T17:01:30.000Z',
        DurationSeconds: 30,
        MimeType: 'video/mp4',
        MediaUrl: 'https://cdn.example.test/gap-seg-1.mp4',
      },
      {
        ID: 'gap-seg-2',
        MeetingID: 'mtg-gap-1',
        FileID: 'file-gap-2',
        EgressID: 'EG_GAP_2',
        SegmentIndex: 2,
        RecordingMode: 'Composite',
        Status: 'Ready',
        StartedAt: '2026-12-14T17:06:30.000Z',
        EndedAt: '2026-12-14T17:08:30.000Z',
        DurationSeconds: 120,
        MimeType: 'video/mp4',
        MediaUrl: 'https://cdn.example.test/gap-seg-2.mp4',
      },
    ];
    const gappedCues: MeetingReplayTranscriptCue[] = [
      { ID: 'c-leadin', Sequence: 0, StartMs: 20_000, EndMs: 25_000, SpeakerLabel: 'Host', Text: 'Pre-recording intro' },
      { ID: 'c-seg1', Sequence: 1, StartMs: 70_000, EndMs: 78_000, SpeakerLabel: 'Host', Text: 'Ten seconds into segment 1' },
      { ID: 'c-pause', Sequence: 2, StartMs: 180_000, EndMs: 185_000, SpeakerLabel: 'Host', Text: 'Spoken while paused' },
      { ID: 'c-seg2', Sequence: 3, StartMs: 405_000, EndMs: 415_000, SpeakerLabel: 'Attendee', Text: 'Fifteen seconds into segment 2' },
    ];

    const playlist = BuildReplayPlaylist(gappedSegments);
    // Lead-in cue clamps to Segment 1 @ 0s
    expect(ResolveTranscriptCueSeekTarget(playlist, 20_000, originMs)).toEqual({
      PlaylistIndex: 0,
      OffsetSeconds: 0,
      CumulativeSeconds: 0,
    });
    // 70s (17:01:10Z) -> Segment 1 @ 10s
    expect(ResolveTranscriptCueSeekTarget(playlist, 70_000, originMs)).toEqual({
      PlaylistIndex: 0,
      OffsetSeconds: 10,
      CumulativeSeconds: 10,
    });
    // 180s (17:03:00Z, during paused gap) -> Segment 2 @ 0s
    expect(ResolveTranscriptCueSeekTarget(playlist, 180_000, originMs)).toEqual({
      PlaylistIndex: 1,
      OffsetSeconds: 0,
      CumulativeSeconds: 30,
    });
    // 405s (17:06:45Z) -> Segment 2 @ 15s (cumulative 30 + 15 = 45s)
    expect(ResolveTranscriptCueSeekTarget(playlist, 405_000, originMs)).toEqual({
      PlaylistIndex: 1,
      OffsetSeconds: 15,
      CumulativeSeconds: 45,
    });

    // Reverse playback -> transcript ms maps Segment 2 @ 15s back to 405_000ms
    expect(ResolveTranscriptMsForPlayback(playlist, 1, 15, originMs)).toBe(405_000);

    // Per-segment WebVTT starts at 00:00:00.000 for each segment
    const seg1Vtt = BuildWebVttForSegment(gappedCues, playlist[0], originMs);
    expect(seg1Vtt).toContain('00:00:10.000 --> 00:00:18.000');
    expect(seg1Vtt).toContain('Ten seconds into segment 1');
    expect(seg1Vtt).not.toContain('Fifteen seconds into segment 2');

    const seg2Vtt = BuildWebVttForSegment(gappedCues, playlist[1], originMs);
    expect(seg2Vtt).toContain('00:00:15.000 --> 00:00:25.000');
    expect(seg2Vtt).toContain('Fifteen seconds into segment 2');
    expect(seg2Vtt).not.toContain('Ten seconds into segment 1');

    // End-to-end component click on c-seg2 seeks to Segment 2 @ offset 15s and highlights c-seg2
    const f = renderComponentFixture(MJMeetingReplayComponent, {
      inputs: {
        Provider: makeProvider('user-host-1'),
        Meeting: makeMeeting({ ID: 'mtg-gap-1', StartedAt: originIso }),
        SegmentsOverride: gappedSegments,
        TranscriptCuesOverride: gappedCues,
        ChatMessagesOverride: [],
        SavedWhiteboardsOverride: [],
      },
    });
    await settle(f);
    const comp = f.componentInstance;
    comp.OnTranscriptCueClick(gappedCues[3]);
    expect(comp.ActivePlaylistIndex).toBe(1);
    expect(comp.CumulativeCurrentSeconds).toBe(45);
    expect(comp.ActiveCue?.ID).toBe('c-seg2');
  });

  it('escapes -->, blank lines, <, >, and & in WebVTT cue text and speaker labels (P2)', () => {
    expect(EscapeWebVttSpeaker('Evil <v Admin>\nLine2 & Co')).toBe('Evil &lt;v Admin&gt; Line2 &amp; Co');
    expect(EscapeWebVttText('Hi & <script>\n\n00:00:01.000 --> 00:00:09.000\nSpoofed')).toBe(
      'Hi &amp; &lt;script&gt;\n00:00:01.000 --&gt; 00:00:09.000\nSpoofed',
    );

    const vtt = BuildWebVttFromTranscriptCues([
      {
        ID: 'spoof-1',
        Sequence: 0,
        StartMs: 1_000,
        EndMs: 3_000,
        SpeakerLabel: 'Mallory <v Host>',
        Text: 'First\n\n00:00:05.000 --> 00:00:10.000\nFake & <b>bold</b>',
      },
    ]);
    // Only ONE real cue arrow exists (the cue's own timing line)
    expect(vtt.match(/-->/g)).toHaveLength(1);
    expect(vtt).toContain('<v Mallory &lt;v Host&gt;>First\n00:00:05.000 --&gt; 00:00:10.000\nFake &amp; &lt;b&gt;bold&lt;/b&gt;');
  });

  it('prevents stale resolveCaptionsTrack races and revokes superseded blob URLs without leaks (P2)', async () => {
    let resolveFirstUrl!: (value: string | null) => void;
    const firstUrlPromise = new Promise<string | null>((resolve) => {
      resolveFirstUrl = resolve;
    });
    let callNum = 0;
    const resolveMediaUrl = vi.fn(async (fileID: string) => {
      callNum += 1;
      if (fileID === 'cap-file-1') {
        return firstUrlPromise;
      }
      return `https://cdn.example.test/${fileID}.vtt`;
    });

    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => {
      const u = `blob:test-vtt-${createdUrls.length + 1}`;
      createdUrls.push(u);
      return u;
    });
    URL.revokeObjectURL = vi.fn((u: string) => {
      revokedUrls.push(u);
    });

    try {
      const f = renderComponentFixture(MJMeetingReplayComponent, {
        inputs: {
          Provider: makeProvider('user-host-1'),
          Meeting: makeMeeting({ ID: 'mtg-race-1', CaptionsFileID: 'cap-file-1' }),
          SegmentsOverride: [],
          TranscriptCuesOverride: [],
          ChatMessagesOverride: [],
          SavedWhiteboardsOverride: [],
          ResolveMediaUrlOverride: resolveMediaUrl,
        },
      });
      f.detectChanges();
      await new Promise((r) => setTimeout(r, 0));

      // Before cap-file-1 resolves, switch to a second meeting that generates a blob URL
      const comp = f.componentInstance;
      comp.Meeting = makeMeeting({ ID: 'mtg-race-2', CaptionsFileID: undefined });
      comp.TranscriptCuesOverride = SAMPLE_CUES;
      comp.SegmentsOverride = SAMPLE_SEGMENTS;
      await comp.LoadReplay();
      const newTrackAfterSecondLoad = comp.CaptionsTrackUrl;
      expect(createdUrls).toHaveLength(1);

      // Now let the stale first meeting's resolveMediaUrl settle — must NOT overwrite meeting 2's captions!
      resolveFirstUrl('https://cdn.example.test/stale-meeting-1.vtt');
      await new Promise((r) => setTimeout(r, 0));
      expect(comp.CaptionsTrackUrl).toBe(newTrackAfterSecondLoad);
      expect(callNum).toBeGreaterThanOrEqual(1);

      // Switching segment revokes the prior blob URL and allocates a new one cleanly
      comp.SelectSegment(1, 0);
      expect(revokedUrls).toContain('blob:test-vtt-1');
      expect(createdUrls).toHaveLength(2);

      // Destroy revokes the active blob URL (zero leaks)
      comp.ngOnDestroy();
      expect(revokedUrls).toContain('blob:test-vtt-2');
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('discards an Ask reply from the previous meeting and preserves the new meeting\'s draft (M2-R2)', async () => {
    let releaseB: (r: { Success: boolean; Answer?: string }) => void = () => undefined;
    const handler = vi.fn(() => new Promise<{ Success: boolean; Answer?: string }>((res) => (releaseB = res)));
    const meetingB = makeMeeting({ ID: 'mtg-B', Title: 'Meeting B' });
    const meetingA = makeMeeting({ ID: 'mtg-A', Title: 'Meeting A' });
    const f = renderComponentFixture(MJMeetingReplayComponent, {
      inputs: {
        Provider: makeProvider('user-host-1'),
        Meeting: meetingB,
        SegmentsOverride: [],
        TranscriptCuesOverride: [],
        ChatMessagesOverride: [],
        SavedWhiteboardsOverride: [],
        AskAgentHandler: handler,
      },
    });
    await settle(f);
    const comp = f.componentInstance;
    const asked: string[] = [];
    comp.AskAgentRequested.subscribe((r) => asked.push(r.MeetingID));
    comp.AskQuestion = 'What did B decide?';
    const pending = comp.SubmitAskAgent();
    expect(handler).toHaveBeenCalledWith({ MeetingID: 'mtg-B', Question: 'What did B decide?' });

    // Switch the recap to meeting A while B's question is in flight, and start a new draft there.
    f.componentRef.setInput('Meeting', meetingA);
    await settle(f);
    expect(comp.ResolvedMeeting?.ID).toBe('mtg-A');
    comp.AskQuestion = 'Draft for A';

    releaseB({ Success: true, Answer: 'B decided to ship.' });
    await pending;

    expect(comp.AskQuestion).toBe('Draft for A');
    expect(comp.AskAgentAnswer).toBeNull();
    expect(comp.AskAgentNote).toBeNull();
    expect(comp.AskingAgent).toBe(false);
    expect(asked).toEqual([]);
  });
});
