import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import type { MeetingInfo } from '@memberjunction/graphql-dataprovider';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJMeetingReplayComponent } from './meeting-replay.component';
import {
  BuildReplayPlaylist,
  BuildWebVttFromTranscriptCues,
  CanUserAccessMeetingReplay,
  ResolveSegmentForTimestamp,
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
    StartedAt: '2026-12-14T17:10:00.000Z',
    EndedAt: '2026-12-14T17:12:00.000Z',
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
});
