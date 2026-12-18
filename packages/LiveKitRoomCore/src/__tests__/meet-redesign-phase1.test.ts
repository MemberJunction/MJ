import { afterEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_BADGE_LABELS, ResolveMeetingArtifactReadiness } from '../meeting-embed-card';
import {
  FormatMeetingElapsed,
  FormatMeetingRange,
  FormatMeetingTimestamp,
  GetLocalTimeZone,
  ParseMeetingDate,
  ResolveMeetingDisplayTimeZone,
} from '../meeting-timestamp-format';
import {
  ResolveMeetingArtifactReadiness,
  ResolveMeetingEmbedCardViewModel,
  type MeetingEmbedCardInput,
} from '../meeting-embed-card';
import {
  DEFAULT_MEET_AGENT_BEHAVIOR_MODE,
  GetMeetAgentBehaviorPreset,
  InferMeetAgentBehaviorMode,
  IsMeetAgentBehaviorMode,
  MapMeetAgentBehaviorToTurnSettings,
  MEET_AGENT_BEHAVIOR_PRESETS,
  ResolveMeetAgentPresenceStatus,
} from '../meet-agent-behavior';
import {
  CreateMeetOverlayState,
  HasOpenMeetOverlay,
  INITIAL_MEET_OVERLAY_STATE,
  NormalizeMeetOverlayState,
  ReduceMeetOverlayState,
  type MeetOverlayCoordinatorState,
} from '../meet-overlay-coordinator';
import {
  BuildWhiteboardArtifactAssociation,
  BuildWhiteboardArtifactDescription,
  BuildWhiteboardArtifactMeetingMarker,
  IsWhiteboardArtifactForMeeting,
  MJ_WHITEBOARD_ARTIFACT_TYPE_ID,
  ParseWhiteboardArtifactMeetingMarker,
} from '../meeting-whiteboard-association';

/** Mocks the runtime's local zone so "local" behaviour is deterministic on any CI host. */
function mockLocalTimeZone(timeZone: string): void {
  const RealDateTimeFormat = Intl.DateTimeFormat;
  // A `function` (not an arrow) so the mock also works when invoked with `new`.
  vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (
    locales?: string | string[],
    options?: Intl.DateTimeFormatOptions,
  ): Intl.DateTimeFormat {
    return new RealDateTimeFormat(locales, { ...options, timeZone: options?.timeZone ?? timeZone });
  });
}

describe('meeting timestamp formatting (local-timezone aware)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('formats in an explicit valid IANA zone', () => {
    const label = FormatMeetingTimestamp('2026-12-15T15:00:00.000Z', { TimeZone: 'America/Chicago' });
    expect(label).toBe('Dec 15, 9:00 AM');
  });

  it("falls back to the viewer's local zone (not UTC) when the zone is omitted", () => {
    mockLocalTimeZone('America/Chicago');
    expect(GetLocalTimeZone()).toBe('America/Chicago');
    expect(FormatMeetingTimestamp('2026-12-15T15:00:00.000Z')).toBe('Dec 15, 9:00 AM');
  });

  it("falls back to the viewer's local zone (not UTC) when the zone is invalid", () => {
    mockLocalTimeZone('America/Chicago');
    expect(ResolveMeetingDisplayTimeZone('Not/AZone')).toBe('America/Chicago');
    expect(FormatMeetingTimestamp('2026-12-15T15:00:00.000Z', { TimeZone: 'Not/AZone' })).toBe('Dec 15, 9:00 AM');
  });

  it('supports time / date / full styles and the short zone name', () => {
    const iso = '2026-12-15T15:00:00.000Z';
    expect(FormatMeetingTimestamp(iso, { TimeZone: 'UTC', Style: 'time' })).toBe('3:00 PM');
    expect(FormatMeetingTimestamp(iso, { TimeZone: 'UTC', Style: 'date' })).toBe('Dec 15, 2026');
    expect(FormatMeetingTimestamp(iso, { TimeZone: 'UTC', Style: 'full' })).toBe('Tue, Dec 15, 2026, 3:00 PM');
    expect(FormatMeetingTimestamp(iso, { TimeZone: 'America/Chicago', Style: 'time', IncludeZoneName: true })).toBe('9:00 AM CST');
  });

  it('returns an empty string for missing or invalid dates', () => {
    expect(FormatMeetingTimestamp(null)).toBe('');
    expect(FormatMeetingTimestamp('not a date')).toBe('');
    expect(ParseMeetingDate(undefined)).toBeNull();
    expect(ParseMeetingDate('2026-12-15T15:00:00.000Z')?.toISOString()).toBe('2026-12-15T15:00:00.000Z');
  });

  it('formats a same-day range with a time-only end and a cross-day range with a full end', () => {
    expect(FormatMeetingRange('2026-12-15T15:00:00.000Z', '2026-12-15T16:00:00.000Z', 'America/Chicago')).toBe(
      'Dec 15, 9:00 AM – 10:00 AM',
    );
    expect(FormatMeetingRange('2026-12-16T03:00:00.000Z', '2026-12-16T07:00:00.000Z', 'America/Chicago')).toBe(
      'Dec 15, 9:00 PM – Dec 16, 1:00 AM',
    );
    expect(FormatMeetingRange('2026-12-15T15:00:00.000Z', null, 'UTC')).toBe('Dec 15, 3:00 PM');
    expect(FormatMeetingRange(null, '2026-12-15T15:00:00.000Z')).toBe('');
  });

  it('formats elapsed durations as MM:SS and H:MM:SS', () => {
    expect(FormatMeetingElapsed(0)).toBe('00:00');
    expect(FormatMeetingElapsed(-5000)).toBe('00:00');
    expect(FormatMeetingElapsed(Number.NaN)).toBe('00:00');
    expect(FormatMeetingElapsed(65_000)).toBe('01:05');
    expect(FormatMeetingElapsed(3_725_000)).toBe('1:02:05');
  });

  it('embed card schedule label uses the local zone when TimeZone is omitted (no 6-hour UTC drift)', () => {
    mockLocalTimeZone('America/Chicago');
    const vm = ResolveMeetingEmbedCardViewModel(
      {
        MeetingID: 'm-1',
        Title: 'Acme Corp sync',
        Status: 'Scheduled',
        ScheduledStartAt: '2026-12-15T15:00:00.000Z',
        ScheduledEndAt: '2026-12-15T16:00:00.000Z',
      },
      new Date('2026-12-14T15:00:00.000Z'),
    );
    expect(vm.ScheduleLabel).toBe('Dec 15, 9:00 AM – 10:00 AM');
  });
});

describe('honest artifact & replay readiness', () => {
  const ended: MeetingEmbedCardInput = {
    MeetingID: 'm-2',
    Title: 'Quarterly review with Elena Vance',
    Status: 'Ended',
    ScheduledStartAt: '2026-12-15T15:00:00.000Z',
    ScheduledEndAt: '2026-12-15T16:00:00.000Z',
    TimeZone: 'UTC',
  };
  const after = new Date('2026-12-15T17:00:00.000Z');

  it('classifies artifacts: video_recap > processing > notes_only > no_recording', () => {
    expect(ResolveMeetingArtifactReadiness({ HasRecording: true }).Kind).toBe('video_recap');
    expect(ResolveMeetingArtifactReadiness({ RecordingUrl: 'https://media.example/r.mp4' }).Kind).toBe('video_recap');
    expect(ResolveMeetingArtifactReadiness({ HasRecording: true, RecordingProcessing: true }).Kind).toBe('processing');
    expect(ResolveMeetingArtifactReadiness({ TranscriptID: 'tr-1' }).Kind).toBe('notes_only');
    expect(ResolveMeetingArtifactReadiness({ HasSummary: true }).Kind).toBe('notes_only');
    expect(ResolveMeetingArtifactReadiness({ HasWhiteboard: true }).Kind).toBe('notes_only');
    expect(ResolveMeetingArtifactReadiness({}).Kind).toBe('no_recording');
  });

  it('never offers Open Replay for a notes-only meeting', () => {
    const vm = ResolveMeetingEmbedCardViewModel({ ...ended, TranscriptID: 'tr-1', HasNotes: true }, after);
    expect(vm.State).toBe('NotesReady');
    expect(vm.StatusBadgeLabel).toBe('Notes Ready');
    expect(vm.CanOpenReplay).toBe(false);
    expect(vm.CanOpenRecap).toBe(true);
    expect(vm.PrimaryActionLabel).toBe('View Recap');
    expect(vm.ArtifactBadgeKind).toBe('notes_only');
    expect(vm.ArtifactBadgeLabel).toBe('Notes only');
    expect(vm.HasNotes).toBe(true);
    expect(vm.HasRecording).toBe(false);
  });

  it('offers Open Replay only with playable recording media', () => {
    const vm = ResolveMeetingEmbedCardViewModel({ ...ended, HasRecording: true, HasSummary: true }, after);
    expect(vm.State).toBe('RecordingReady');
    expect(vm.CanOpenReplay).toBe(true);
    expect(vm.CanOpenRecap).toBe(true);
    expect(vm.PrimaryActionLabel).toBe('Open Replay');
    expect(vm.ArtifactBadgeKind).toBe('video_recap');
    expect(vm.HasSummary).toBe(true);
  });

  it('reports processing recordings honestly without a replay CTA', () => {
    const vm = ResolveMeetingEmbedCardViewModel({ ...ended, HasRecording: true, RecordingProcessing: true }, after);
    expect(vm.State).toBe('Ended');
    expect(vm.CanOpenReplay).toBe(false);
    expect(vm.ArtifactBadgeKind).toBe('processing');
    expect(vm.ArtifactBadgeLabel).toBe('Processing');
  });

  it('reports no_recording for an ended meeting with nothing captured', () => {
    const vm = ResolveMeetingEmbedCardViewModel(ended, after);
    expect(vm.State).toBe('Ended');
    expect(vm.CanOpenRecap).toBe(false);
    expect(vm.ArtifactBadgeKind).toBe('no_recording');
    expect(vm.ArtifactBadgeLabel).toBe('No recording');
  });

  it('has no artifact badge for upcoming, live, or cancelled meetings', () => {
    expect(ResolveMeetingEmbedCardViewModel({ ...ended, Status: 'Scheduled' }, new Date('2026-12-15T10:00:00.000Z')).ArtifactBadgeKind).toBeNull();
    expect(ResolveMeetingEmbedCardViewModel({ ...ended, Status: 'Live', HasRecording: true }, after).ArtifactBadgeKind).toBeNull();
    expect(ResolveMeetingEmbedCardViewModel({ ...ended, Status: 'Cancelled' }, after).ArtifactBadgeKind).toBeNull();
  });

  it('treats a past-end scheduled meeting with notes as NotesReady', () => {
    const vm = ResolveMeetingEmbedCardViewModel({ ...ended, Status: 'Scheduled', HasWhiteboard: true }, after);
    expect(vm.State).toBe('NotesReady');
    expect(vm.CanJoin).toBe(false);
    expect(vm.CanOpenReplay).toBe(false);
    expect(vm.HasWhiteboard).toBe(true);
  });
});

describe('intent-first AI co-host behavior presets', () => {
  it('exposes On Cue / Silent Scribe / Co-Host in chip order with On Cue as default', () => {
    expect(MEET_AGENT_BEHAVIOR_PRESETS.map(p => p.Label)).toEqual(['On Cue', 'Silent Scribe', 'Co-Host']);
    expect(MEET_AGENT_BEHAVIOR_PRESETS.map(p => p.Hint)).toEqual(['Speaks when named', 'Notes & tasks; voice muted for you', 'Proactive partner']);
    expect(DEFAULT_MEET_AGENT_BEHAVIOR_MODE).toBe('on_cue');
  });

  it('maps each behavior onto bridge turn-taking settings', () => {
    expect(MapMeetAgentBehaviorToTurnSettings('on_cue')).toEqual({ TurnMode: 'Passive', TurnAddressing: 'Auto', MuteVoiceOutput: false });
    expect(MapMeetAgentBehaviorToTurnSettings('silent_scribe')).toEqual({ TurnMode: 'Passive', TurnAddressing: 'Regex', MuteVoiceOutput: true });
    expect(MapMeetAgentBehaviorToTurnSettings('co_host')).toEqual({ TurnMode: 'Hybrid', TurnAddressing: 'Auto', MuteVoiceOutput: false });
  });

  it('falls back to On Cue for unknown or missing modes', () => {
    expect(GetMeetAgentBehaviorPreset('loud_mode').Mode).toBe('on_cue');
    expect(GetMeetAgentBehaviorPreset(null).Mode).toBe('on_cue');
    expect(IsMeetAgentBehaviorMode('co_host')).toBe(true);
    expect(IsMeetAgentBehaviorMode('Co-Host')).toBe(false);
  });

  it('infers a behavior back from bridge settings', () => {
    expect(InferMeetAgentBehaviorMode('Passive')).toBe('on_cue');
    expect(InferMeetAgentBehaviorMode('Hybrid')).toBe('co_host');
    expect(InferMeetAgentBehaviorMode('Active')).toBe('co_host');
    expect(InferMeetAgentBehaviorMode('Hybrid', true)).toBe('silent_scribe');
    expect(InferMeetAgentBehaviorMode(null)).toBe('on_cue');
  });

  it('resolves presence status labels', () => {
    expect(ResolveMeetAgentPresenceStatus('co_host', true, 'speaking')).toBe('Voice muted');
    expect(ResolveMeetAgentPresenceStatus('on_cue', false, 'speaking')).toBe('Speaking');
    expect(ResolveMeetAgentPresenceStatus('on_cue', false, 'thinking')).toBe('Thinking');
    expect(ResolveMeetAgentPresenceStatus('silent_scribe', false, 'listening')).toBe('Scribing');
    expect(ResolveMeetAgentPresenceStatus('on_cue', false, 'listening')).toBe('Listening');
    expect(ResolveMeetAgentPresenceStatus('on_cue', false, 'idle')).toBe('On Cue');
    expect(ResolveMeetAgentPresenceStatus('co_host', false, null)).toBe('Listening');
  });
});

describe('meet overlay coordinator reducer', () => {
  const base = (): MeetOverlayCoordinatorState => CreateMeetOverlayState();

  it('starts fully closed on the video stage', () => {
    expect(base()).toEqual(INITIAL_MEET_OVERLAY_STATE);
    expect(HasOpenMeetOverlay(base())).toBe(false);
  });

  it('switches drawer tabs inside the single drawer without stacking', () => {
    let s = ReduceMeetOverlayState(base(), { Type: 'OpenDrawer', Tab: 'chat' });
    expect(s.ActiveDrawer).toBe('chat');
    s = ReduceMeetOverlayState(s, { Type: 'OpenDrawer', Tab: 'people' });
    expect(s.ActiveDrawer).toBe('people');
    s = ReduceMeetOverlayState(s, { Type: 'ToggleDrawer', Tab: 'memory' });
    expect(s.ActiveDrawer).toBe('memory');
    s = ReduceMeetOverlayState(s, { Type: 'ToggleDrawer', Tab: 'memory' });
    expect(s.ActiveDrawer).toBe('none');
  });

  it('opening a popover closes other popovers and any modal', () => {
    let s = ReduceMeetOverlayState(base(), { Type: 'OpenModal', Modal: 'invite' });
    s = ReduceMeetOverlayState(s, { Type: 'OpenPopover', Popover: 'devices' });
    expect(s.ActivePopover).toBe('devices');
    expect(s.ActiveModal).toBe('none');
    s = ReduceMeetOverlayState(s, { Type: 'OpenPopover', Popover: 'share' });
    expect(s.ActivePopover).toBe('share');
    s = ReduceMeetOverlayState(s, { Type: 'TogglePopover', Popover: 'share' });
    expect(s.ActivePopover).toBe('none');
  });

  it('keeps exactly one active surface: a modal or popover hides the drawer, and closing it brings the drawer back (M1)', () => {
    let s = ReduceMeetOverlayState(base(), { Type: 'OpenDrawer', Tab: 'chat' });
    s = ReduceMeetOverlayState(s, { Type: 'OpenPopover', Popover: 'more' });
    expect(s.ActiveDrawer).toBe('none');
    s = ReduceMeetOverlayState(s, { Type: 'OpenModal', Modal: 'invite' });
    expect(s).toEqual({ ActiveDrawer: 'none', ActivePopover: 'none', ActiveModal: 'invite', StageMode: 'video', ReturnDrawer: 'chat' });
    s = ReduceMeetOverlayState(s, { Type: 'CloseModal' });
    expect(s).toEqual({ ActiveDrawer: 'chat', ActivePopover: 'none', ActiveModal: 'none', StageMode: 'video', ReturnDrawer: 'none' });
  });

  it('never stacks AI Memory + Devices or People & AI + Invite', () => {
    const visible = (st: MeetOverlayCoordinatorState) =>
      [st.ActiveDrawer !== 'none', st.ActivePopover !== 'none', st.ActiveModal !== 'none'].filter(Boolean).length;
    let s = ReduceMeetOverlayState(base(), { Type: 'OpenDrawer', Tab: 'memory' });
    s = ReduceMeetOverlayState(s, { Type: 'TogglePopover', Popover: 'devices' });
    expect(visible(s)).toBe(1);
    expect(s.ActivePopover).toBe('devices');
    s = ReduceMeetOverlayState(s, { Type: 'OpenDrawer', Tab: 'people' });
    expect(visible(s)).toBe(1);
    expect(s.ActivePopover).toBe('none');
    s = ReduceMeetOverlayState(s, { Type: 'OpenModal', Modal: 'invite' });
    expect(visible(s)).toBe(1);
    expect(s.ActiveModal).toBe('invite');
    // Opening a drawer tab while a modal is up closes the modal (one surface) and forgets the old return tab.
    s = ReduceMeetOverlayState(s, { Type: 'OpenDrawer', Tab: 'chat' });
    expect(visible(s)).toBe(1);
    expect(s.ActiveModal).toBe('none');
    expect(s.ReturnDrawer).toBe('none');
  });

  it('opening a drawer closes an open popover', () => {
    let s = ReduceMeetOverlayState(base(), { Type: 'OpenPopover', Popover: 'devices' });
    s = ReduceMeetOverlayState(s, { Type: 'OpenDrawer', Tab: 'memory' });
    expect(s.ActivePopover).toBe('none');
    expect(s.ActiveDrawer).toBe('memory');
  });

  it('Escape closes the top-most layer only: modal → popover → drawer', () => {
    let s = CreateMeetOverlayState({ ActiveDrawer: 'people', ActiveModal: 'schedule' });
    s = ReduceMeetOverlayState(s, { Type: 'Escape' });
    expect(s.ActiveModal).toBe('none');
    expect(s.ActiveDrawer).toBe('people');
    s = ReduceMeetOverlayState(s, { Type: 'OpenPopover', Popover: 'layout' });
    s = ReduceMeetOverlayState(s, { Type: 'Escape' });
    expect(s.ActivePopover).toBe('none');
    expect(s.ActiveDrawer).toBe('people');
    s = ReduceMeetOverlayState(s, { Type: 'Escape' });
    expect(s.ActiveDrawer).toBe('none');
    const closed = ReduceMeetOverlayState(s, { Type: 'Escape' });
    expect(closed).toBe(s);
  });

  it('switches stage mode and closes popovers; CloseAll keeps the stage mode', () => {
    let s = ReduceMeetOverlayState(base(), { Type: 'OpenPopover', Popover: 'more' });
    s = ReduceMeetOverlayState(s, { Type: 'SetStageMode', Mode: 'whiteboard' });
    expect(s.StageMode).toBe('whiteboard');
    expect(s.ActivePopover).toBe('none');
    s = ReduceMeetOverlayState(s, { Type: 'OpenDrawer', Tab: 'chat' });
    s = ReduceMeetOverlayState(s, { Type: 'CloseAll' });
    expect(s).toEqual({ ActiveDrawer: 'none', ActivePopover: 'none', ActiveModal: 'none', StageMode: 'whiteboard', ReturnDrawer: 'none' });
  });

  it('returns the same reference for no-op actions', () => {
    const s = base();
    expect(ReduceMeetOverlayState(s, { Type: 'CloseDrawer' })).toBe(s);
    expect(ReduceMeetOverlayState(s, { Type: 'ClosePopover' })).toBe(s);
    expect(ReduceMeetOverlayState(s, { Type: 'CloseModal' })).toBe(s);
    expect(ReduceMeetOverlayState(s, { Type: 'SetStageMode', Mode: 'video' })).toBe(s);
  });

  it('normalizes an input-assembled state so a modal wins over a popover', () => {
    const s = NormalizeMeetOverlayState({ ActiveDrawer: 'none', ActivePopover: 'devices', ActiveModal: 'invite', StageMode: 'video' });
    expect(s.ActivePopover).toBe('none');
    expect(CreateMeetOverlayState({ ActivePopover: 'share', ActiveModal: 'schedule' }).ActivePopover).toBe('none');
    const withDrawer = CreateMeetOverlayState({ ActiveDrawer: 'memory', ActivePopover: 'devices' });
    expect(withDrawer.ActiveDrawer).toBe('none');
    expect(withDrawer.ReturnDrawer).toBe('memory');
  });
});

describe('whiteboard ↔ meeting association', () => {
  const meetingId = 'A1B2C3D4-0000-4000-8000-00000000ABCD';

  it('builds a lower-case LIKE-safe marker', () => {
    const marker = BuildWhiteboardArtifactMeetingMarker(meetingId);
    expect(marker).toBe('meet-meeting-id:a1b2c3d4-0000-4000-8000-00000000abcd');
    expect(marker).not.toMatch(/[[\]%_]/);
    expect(BuildWhiteboardArtifactMeetingMarker('  ')).toBeNull();
  });

  it('keeps the legacy room phrase and appends the marker in the description', () => {
    const description = BuildWhiteboardArtifactDescription('acme-weekly', meetingId);
    expect(description).toContain('Whiteboard snapshot from room acme-weekly');
    expect(ParseWhiteboardArtifactMeetingMarker(description)).toBe(meetingId.toLowerCase());
    expect(BuildWhiteboardArtifactDescription(null, null)).toBe('Meeting whiteboard snapshot');
    expect(ParseWhiteboardArtifactMeetingMarker('Whiteboard snapshot from room acme-weekly')).toBeNull();
  });

  it('builds the structured Configuration association and omits blanks', () => {
    expect(BuildWhiteboardArtifactAssociation(meetingId, 'acme-weekly')).toEqual({ meetMeetingID: meetingId, meetRoomName: 'acme-weekly' });
    expect(BuildWhiteboardArtifactAssociation(null, '')).toEqual({});
  });

  it('uses the canonical Whiteboard artifact type from metadata (H6)', () => {
    expect(MJ_WHITEBOARD_ARTIFACT_TYPE_ID).toBe('D37C0785-C5FD-42B4-9442-D48B076E2BA4');
  });

  it('matches a marked board only to its own meeting, and an unmarked board only on the exact legacy phrase (H6)', () => {
    const marked = BuildWhiteboardArtifactDescription('acme-weekly', meetingId);
    expect(IsWhiteboardArtifactForMeeting(marked, meetingId, 'acme-weekly')).toBe(true);
    // A board already associated with ANOTHER meeting never leaks in, even from the same room.
    const other = BuildWhiteboardArtifactDescription('acme-weekly', 'FFFFFFFF-0000-4000-8000-000000000000');
    expect(IsWhiteboardArtifactForMeeting(other, meetingId, 'acme-weekly')).toBe(false);
    // Legacy (unmarked) boards: exact phrase only — a room whose name merely CONTAINS this room's name is excluded.
    expect(IsWhiteboardArtifactForMeeting('Whiteboard snapshot from room acme-weekly', meetingId, 'acme-weekly')).toBe(true);
    expect(IsWhiteboardArtifactForMeeting('Whiteboard snapshot from room acme-weekly-2', meetingId, 'acme-weekly')).toBe(false);
    expect(IsWhiteboardArtifactForMeeting('Notes about acme-weekly', meetingId, 'acme-weekly')).toBe(false);
    expect(IsWhiteboardArtifactForMeeting('Whiteboard snapshot from room acme-weekly', meetingId, null)).toBe(false);
  });
});

describe('honest recording media badges (M1-R2)', () => {
  it('classifies a sound-only recording as Audio + Recap and a video one as Video + Recap', () => {
    expect(ResolveMeetingArtifactReadiness({ HasRecording: true, RecordingMediaKind: 'audio' }).Kind).toBe('audio_recap');
    expect(ResolveMeetingArtifactReadiness({ HasRecording: true, RecordingMediaKind: 'video' }).Kind).toBe('video_recap');
    expect(ResolveMeetingArtifactReadiness({ HasRecording: true }).Kind).toBe('video_recap');
    expect(ResolveMeetingArtifactReadiness({ HasRecording: false, TranscriptID: 'tr-1' }).Kind).toBe('notes_only');
    expect(ResolveMeetingArtifactReadiness({}).Kind).toBe('no_recording');
    expect(ARTIFACT_BADGE_LABELS.audio_recap).toBe('Audio + Recap');
  });
});
