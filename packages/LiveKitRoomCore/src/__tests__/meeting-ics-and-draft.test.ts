import { describe, expect, it } from 'vitest';
import {
  BuildMeetingIcs,
  ComputeMeetingEndDate,
  ComputeNextMeetingSlot,
  CreateDefaultMeetingScheduleDraft,
  EscapeIcsText,
  FoldIcsLine,
  FormatDialInDisplay,
  FormatDialInTelUri,
  FormatIcsUtcTimestamp,
  FormatMeetingInviteText,
  FormatMeetingJoinUrl,
  ICS_MAX_LINE_OCTETS,
  IsValidIanaTimeZone,
  ResolveMeetingEmbedCardViewModel,
  ValidateMeetingScheduleDraft,
  type MeetingEmbedCardInput,
} from '../index';

describe('Meeting Dial-In Formatters (L0)', () => {
  it('formats tel:+1...,,PIN# URIs and strips formatting punctuation', () => {
    expect(FormatDialInTelUri('+1 (555) 234-5678', '123456')).toBe('tel:+15552345678,,123456#');
    expect(FormatDialInTelUri(' +1-800-555-0199 ', '98-76-54')).toBe('tel:+18005550199,,987654#');
    expect(FormatDialInTelUri('+44 20 7946 0958')).toBe('tel:+442079460958');
    expect(FormatDialInTelUri('555.111.2222', '')).toBe('tel:5551112222');
    expect(FormatDialInTelUri('   ')).toBeNull();
    expect(FormatDialInTelUri(null, '123456')).toBeNull();
  });

  it('formats human-readable dial-in display strings', () => {
    expect(FormatDialInDisplay('+15552345678', '123456')).toBe('+1 (555) 234-5678 · PIN 123456#');
    expect(FormatDialInDisplay('5552345678')).toBe('(555) 234-5678');
    expect(FormatDialInDisplay('+442079460958', '778899')).toBe('+442079460958 · PIN 778899#');
    expect(FormatDialInDisplay('')).toBeNull();
  });
});

describe('MeetingScheduleDraft & Validation (L0)', () => {
  it('creates default drafts rounded to next 30-minute boundary and validates cleanly', () => {
    const now = new Date('2026-12-15T14:12:00.000Z');
    const slot = ComputeNextMeetingSlot(now, 30);
    expect(slot.toISOString()).toBe('2026-12-15T14:30:00.000Z');

    const draft = CreateDefaultMeetingScheduleDraft(now, 'America/New_York');
    draft.Title = 'Architecture Sync';
    draft.Invitees = [{ Email: 'alice@example.com', DisplayName: 'Alice' }];

    const result = ValidateMeetingScheduleDraft(draft);
    expect(result.Valid).toBe(true);
    expect(result.Errors).toHaveLength(0);
    expect(result.ResolvedStartUtc?.toISOString()).toBe('2026-12-15T14:30:00.000Z');
    expect(result.ResolvedEndUtc?.toISOString()).toBe(
      ComputeMeetingEndDate(slot, 30).toISOString(),
    );
  });

  it('rejects missing title, invalid timezone, short passcode, bad duration, and duplicate/invalid invitees', () => {
    const draft = CreateDefaultMeetingScheduleDraft(new Date('2026-12-15T14:00:00.000Z'), 'UTC');
    draft.Title = '   ';
    draft.TimeZone = 'Mars/Olympus_Mons';
    draft.DurationMinutes = 2;
    draft.EndAt = null;
    draft.AccessPolicy = 'Passcode';
    draft.Passcode = '12';
    draft.Invitees = [
      { Email: 'not-an-email' },
      { Email: 'dup@example.com' },
      { Email: 'DUP@example.com' },
    ];

    const result = ValidateMeetingScheduleDraft(draft);
    expect(result.Valid).toBe(false);
    const fields = result.Errors.map((e) => e.Field);
    expect(fields).toContain('Title');
    expect(fields).toContain('TimeZone');
    expect(fields).toContain('DurationMinutes');
    expect(fields).toContain('Passcode');
    expect(fields).toContain('Invitees[0].Email');
    expect(fields).toContain('Invitees[2].Email');
  });

  it('validates IANA timezones and formats join URLs and invite text', () => {
    expect(IsValidIanaTimeZone('UTC')).toBe(true);
    expect(IsValidIanaTimeZone('America/Chicago')).toBe(true);
    expect(IsValidIanaTimeZone('Invalid/Zone')).toBe(false);

    expect(FormatMeetingJoinUrl('ABCD234567')).toBe('/meet/ABCD234567');
    expect(FormatMeetingJoinUrl('ABCD234567', 'https://meet.example.com/')).toBe(
      'https://meet.example.com/meet/ABCD234567',
    );

    const text = FormatMeetingInviteText({
      Title: 'Weekly Product Review',
      StartsAt: '2026-12-16T16:00:00.000Z',
      EndsAt: '2026-12-16T16:45:00.000Z',
      TimeZone: 'UTC',
      JoinCode: 'ABCD234567',
      BaseUrl: 'https://app.mj.dev',
      DialInPhoneNumber: '+1 (555) 234-5678',
      DialInCode: '654321',
      Passcode: '90210',
      Description: 'Review roadmap priorities.',
    });
    expect(text).toContain('Weekly Product Review');
    expect(text).toContain('https://app.mj.dev/meet/ABCD234567');
    expect(text).toContain('tel:+15552345678,,654321#');
    expect(text).toContain('Passcode: 90210');
  });
});

describe('RFC-5545 BuildMeetingIcs (L0)', () => {
  it('emits CRLF endings, UTC timestamps, escaped text, organizer/attendees, and 75-octet UTF-8 line folding', () => {
    const ics = BuildMeetingIcs({
      Uid: 'mtg-12345@mj-meet',
      Title: 'Q4 Planning, Budget; & Architecture\\Review',
      StartsAt: new Date('2026-12-20T15:00:00.000Z'),
      EndsAt: new Date('2026-12-20T16:00:00.000Z'),
      DtStamp: new Date('2026-12-15T12:00:00.000Z'),
      Description:
        'Line one with, commas; and \\slashes.\nLong multibyte line 日本語テスト 🚀 '.repeat(4),
      JoinUrl: 'https://app.memberjunction.org/meet/ABCD234567',
      DialInPhoneNumber: '+1 (555) 234-5678',
      DialInCode: '445566',
      PasscodeHint: '4242',
      Organizer: { Email: 'host@mj.dev', DisplayName: 'Host User' },
      Attendees: [
        { Email: 'alice@mj.dev', DisplayName: 'Alice Smith', Role: 'REQ-PARTICIPANT', Rsvp: true },
        { Email: 'bob@mj.dev', DisplayName: 'Bob Jones', Role: 'OPT-PARTICIPANT', Rsvp: false },
      ],
      Method: 'REQUEST',
      Sequence: 1,
    });

    // Must end with CRLF and contain zero bare LF characters
    expect(ics.endsWith('\r\n')).toBe(true);
    const withoutCrlf = ics.replace(/\r\n/g, '');
    expect(withoutCrlf.includes('\n')).toBe(false);
    expect(withoutCrlf.includes('\r')).toBe(false);

    // Every physical line MUST be <= 75 UTF-8 octets
    const encoder = new TextEncoder();
    const physicalLines = ics.split('\r\n');
    physicalLines.pop(); // trailing empty element after final CRLF
    for (const line of physicalLines) {
      expect(encoder.encode(line).length).toBeLessThanOrEqual(ICS_MAX_LINE_OCTETS);
    }

    // Unfold lines per RFC-5545 §3.1 and assert canonical properties
    const unfolded = ics.replace(/\r\n /g, '');
    expect(unfolded).toContain('BEGIN:VCALENDAR\r\n');
    expect(unfolded).toContain('METHOD:REQUEST\r\n');
    expect(unfolded).toContain('BEGIN:VEVENT\r\n');
    expect(unfolded).toContain('UID:mtg-12345@mj-meet\r\n');
    expect(unfolded).toContain('DTSTAMP:20261215T120000Z\r\n');
    expect(unfolded).toContain('DTSTART:20261220T150000Z\r\n');
    expect(unfolded).toContain('DTEND:20261220T160000Z\r\n');
    expect(unfolded).toContain('SUMMARY:Q4 Planning\\, Budget\\; & Architecture\\\\Review\r\n');
    expect(unfolded).toContain('LOCATION:https://app.memberjunction.org/meet/ABCD234567\r\n');
    expect(unfolded).toContain('ORGANIZER;CN="Host User":mailto:host@mj.dev\r\n');
    expect(unfolded).toContain('ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN="Alice Smith":mailto:alice@mj.dev\r\n');
    expect(unfolded).toContain('tel:+15552345678\\,\\,445566#');
    expect(unfolded).toContain('Passcode: 4242');
    expect(unfolded).toContain('SEQUENCE:1\r\n');
    expect(unfolded).toContain('STATUS:CONFIRMED\r\n');
    expect(unfolded).toContain('END:VEVENT\r\n');
    expect(unfolded).toContain('END:VCALENDAR\r\n');
  });

  it('supports METHOD:CANCEL with STATUS:CANCELLED and helper functions', () => {
    expect(FormatIcsUtcTimestamp(new Date('2026-01-05T08:09:07.000Z'))).toBe('20260105T080907Z');
    expect(EscapeIcsText('a,b;c\\d\ne')).toBe('a\\,b\\;c\\\\d\\ne');

    const folded = FoldIcsLine(`SUMMARY:${'X'.repeat(120)}`);
    expect(folded).toContain('\r\n ');

    const cancelIcs = BuildMeetingIcs({
      Uid: 'mtg-cancel-1@mj-meet',
      Title: 'Cancelled Sync',
      StartsAt: '2026-12-20T15:00:00.000Z',
      EndsAt: '2026-12-20T15:30:00.000Z',
      Method: 'CANCEL',
      Sequence: 2,
    });
    expect(cancelIcs).toContain('METHOD:CANCEL\r\n');
    expect(cancelIcs).toContain('STATUS:CANCELLED\r\n');
    expect(cancelIcs).toContain('SEQUENCE:2\r\n');
  });
});

describe('ResolveMeetingEmbedCardViewModel (L0)', () => {
  const baseInput: MeetingEmbedCardInput = {
    MeetingID: 'mtg-1',
    Title: 'Customer Onboarding',
    Status: 'Scheduled',
    ScheduledStartAt: '2026-12-15T15:00:00.000Z',
    ScheduledEndAt: '2026-12-15T16:00:00.000Z',
    HostName: 'Jane Host',
    JoinCode: 'ABCD234567',
    BaseUrl: 'https://app.mj.dev',
    AllowPhoneDialIn: true,
    DialInPhoneNumber: '+15552345678',
    DialInCode: '123456',
    WaitingRoomEnabled: true,
    HasPasscode: true,
    TimeZone: 'UTC',
  };

  it('resolves all 5 states: Scheduled, StartingSoon, Live, Ended, RecordingReady', () => {
    // 1. Scheduled (> 15m before start)
    const scheduled = ResolveMeetingEmbedCardViewModel(
      baseInput,
      new Date('2026-12-15T13:30:00.000Z'),
    );
    expect(scheduled.State).toBe('Scheduled');
    expect(scheduled.StatusBadgeLabel).toBe('Scheduled');
    expect(scheduled.CountdownLabel).toBe('Starts in 1h 30m');
    expect(scheduled.CanJoin).toBe(true);
    expect(scheduled.CanCopyGuestLink).toBe(true);
    expect(scheduled.CanDownloadIcs).toBe(true);
    expect(scheduled.CanOpenReplay).toBe(false);
    expect(scheduled.DialInTelUri).toBe('tel:+15552345678,,123456#');
    expect(scheduled.JoinUrl).toBe('https://app.mj.dev/meet/ABCD234567');

    // 2. StartingSoon (within 15m before start)
    const soon = ResolveMeetingEmbedCardViewModel(
      baseInput,
      new Date('2026-12-15T14:52:00.000Z'),
    );
    expect(soon.State).toBe('StartingSoon');
    expect(soon.StatusBadgeLabel).toBe('Starting Soon');
    expect(soon.StatusBadgeTone).toBe('warning');
    expect(soon.CountdownLabel).toBe('Starts in 8m');
    expect(soon.CanJoin).toBe(true);
    expect(soon.PrimaryActionLabel).toBe('Join Now');

    // 3. Live
    const live = ResolveMeetingEmbedCardViewModel(
      { ...baseInput, Status: 'Live', IsRecording: true },
      new Date('2026-12-15T15:10:00.000Z'),
    );
    expect(live.State).toBe('Live');
    expect(live.StatusBadgeLabel).toBe('Live Now');
    expect(live.StatusBadgeTone).toBe('success');
    expect(live.CanJoin).toBe(true);
    expect(live.PrimaryActionLabel).toBe('Join Live');
    expect(live.IsRecording).toBe(true);

    // 4. Ended (no recording/transcript)
    const ended = ResolveMeetingEmbedCardViewModel(
      { ...baseInput, Status: 'Ended' },
      new Date('2026-12-15T17:00:00.000Z'),
    );
    expect(ended.State).toBe('Ended');
    expect(ended.StatusBadgeLabel).toBe('Ended');
    expect(ended.CanJoin).toBe(false);
    expect(ended.CanOpenReplay).toBe(false);

    // 5. RecordingReady
    const replay = ResolveMeetingEmbedCardViewModel(
      { ...baseInput, Status: 'Ended', TranscriptID: 'tr-101', HasRecording: true },
      new Date('2026-12-15T17:00:00.000Z'),
    );
    expect(replay.State).toBe('RecordingReady');
    expect(replay.StatusBadgeLabel).toBe('Recording Ready');
    expect(replay.CanJoin).toBe(false);
    expect(replay.CanOpenReplay).toBe(true);
    expect(replay.PrimaryActionLabel).toBe('Open Replay');
  });

  it('marks cancelled meetings as Ended with Cancelled badge and disables join/copy/ics', () => {
    const cancelled = ResolveMeetingEmbedCardViewModel({ ...baseInput, Status: 'Cancelled' });
    expect(cancelled.State).toBe('Ended');
    expect(cancelled.IsCancelled).toBe(true);
    expect(cancelled.StatusBadgeLabel).toBe('Cancelled');
    expect(cancelled.CanJoin).toBe(false);
    expect(cancelled.CanCopyGuestLink).toBe(false);
    expect(cancelled.CanDownloadIcs).toBe(false);
  });
});
