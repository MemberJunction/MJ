import { describe, expect, it } from 'vitest';
import {
  BuildMeetingIcs,
  ComputeMeetingEndDate,
  ComputeNextMeetingSlot,
  CreateDefaultMeetingScheduleDraft,
  EscapeIcsText,
  FoldIcsLine,
  FormatDateTimeInTimeZone,
  FormatDialInDisplay,
  FormatDialInTelUri,
  FormatIcsUtcTimestamp,
  FormatMeetingInviteText,
  FormatMeetingJoinUrl,
  ICS_MAX_LINE_OCTETS,
  IsValidIanaTimeZone,
  LocalDateTimeInTimeZoneToUtc,
  ResolveMeetingEmbedCardViewModel,
  ValidateMeetingScheduleDraft,
  type MeetingEmbedCardInput,
  CheckWallClockInTimeZone as checkWallClockDst,
  ResolveMeetPublicBaseUrl as resolveMeetPublicBaseUrl,
  ValidateMeetingScheduleDraft as validateDraftDst,
  CreateDefaultMeetingScheduleDraft as createDraftDst,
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
    expect(draft.AccessPolicy).toBe('AuthenticatedOnly');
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

  it('converts wall-clock times accurately across timezones and DST boundaries (P1-5)', () => {
    // Winter (standard time): 10:00 in Chicago (UTC-6) = 16:00Z; London (UTC+0) = 10:00Z; UTC = 10:00Z
    expect(LocalDateTimeInTimeZoneToUtc('2026-12-15T10:00', 'America/Chicago')?.toISOString()).toBe(
      '2026-12-15T16:00:00.000Z',
    );
    expect(LocalDateTimeInTimeZoneToUtc('2026-12-15T10:00', 'Europe/London')?.toISOString()).toBe(
      '2026-12-15T10:00:00.000Z',
    );
    expect(LocalDateTimeInTimeZoneToUtc('2026-12-15T10:00', 'UTC')?.toISOString()).toBe(
      '2026-12-15T10:00:00.000Z',
    );

    // Summer (DST): 10:00 in Chicago (CDT, UTC-5) = 15:00Z; London (BST, UTC+1) = 09:00Z
    expect(LocalDateTimeInTimeZoneToUtc('2026-07-15T10:00', 'America/Chicago')?.toISOString()).toBe(
      '2026-07-15T15:00:00.000Z',
    );
    expect(LocalDateTimeInTimeZoneToUtc('2026-07-15T10:00', 'Europe/London')?.toISOString()).toBe(
      '2026-07-15T09:00:00.000Z',
    );

    // Half-hour offset: Asia/Kolkata (UTC+5:30)
    expect(LocalDateTimeInTimeZoneToUtc('2026-12-15T10:00', 'Asia/Kolkata')?.toISOString()).toBe(
      '2026-12-15T04:30:00.000Z',
    );

    // DST spring-forward day in America/Chicago (2026-03-08 switches CST -6 -> CDT -5 at 02:00 local)
    expect(LocalDateTimeInTimeZoneToUtc('2026-03-08T03:30', 'America/Chicago')?.toISOString()).toBe(
      '2026-03-08T08:30:00.000Z',
    );

    // Round-trip formatting in a specific IANA zone
    expect(FormatDateTimeInTimeZone(new Date('2026-12-15T16:00:00.000Z'), 'America/Chicago')).toBe(
      '2026-12-15T10:00',
    );
    expect(FormatDateTimeInTimeZone(new Date('2026-12-15T16:00:00.000Z'), 'Europe/London')).toBe(
      '2026-12-15T16:00',
    );

    // ValidateMeetingScheduleDraft applies Draft.TimeZone to wall-clock StartAt strings
    const chicagoDraft = CreateDefaultMeetingScheduleDraft(new Date('2026-12-15T00:00:00.000Z'), 'America/Chicago');
    chicagoDraft.Title = 'Chicago Morning Standup';
    chicagoDraft.StartAt = '2026-12-15T10:00';
    chicagoDraft.EndAt = null;
    chicagoDraft.DurationMinutes = 30;
    const chicagoResult = ValidateMeetingScheduleDraft(chicagoDraft);
    expect(chicagoResult.Valid).toBe(true);
    expect(chicagoResult.ResolvedStartUtc?.toISOString()).toBe('2026-12-15T16:00:00.000Z');
    expect(chicagoResult.ResolvedEndUtc?.toISOString()).toBe('2026-12-15T16:30:00.000Z');

    const londonDraft = { ...chicagoDraft, TimeZone: 'Europe/London' };
    const londonResult = ValidateMeetingScheduleDraft(londonDraft);
    expect(londonResult.Valid).toBe(true);
    expect(londonResult.ResolvedStartUtc?.toISOString()).toBe('2026-12-15T10:00:00.000Z');
    expect(londonResult.ResolvedEndUtc?.toISOString()).toBe('2026-12-15T10:30:00.000Z');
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
      Organizer: { Email: 'host@mj.dev', DisplayName: 'Host User' },
      Method: 'CANCEL',
      Sequence: 2,
    });
    expect(cancelIcs).toContain('METHOD:CANCEL\r\n');
    expect(cancelIcs).toContain('ORGANIZER;CN="Host User":mailto:host@mj.dev\r\n');
    expect(cancelIcs).toContain('STATUS:CANCELLED\r\n');
    expect(cancelIcs).toContain('SEQUENCE:2\r\n');
  });

  it('sanitizes PRODID against CRLF injection, guards NaN Sequence, TEXT-escapes UID, and omits METHOD when ORGANIZER is absent (P2)', () => {
    const ics = BuildMeetingIcs({
      Uid: 'mtg,1;2\\3@mj-meet',
      Title: 'Security Hardening Check',
      StartsAt: '2026-12-20T15:00:00.000Z',
      EndsAt: '2026-12-20T15:30:00.000Z',
      ProdId: '-//MJ//Test//EN\r\nX-INJECTED:EVIL',
      Sequence: Number.NaN,
      Method: 'REQUEST',
    });

    const unfolded = ics.replace(/\r\n /g, '');
    // CRLF stripped so X-INJECTED cannot start a new property line
    expect(unfolded).not.toContain('\r\nX-INJECTED:');
    expect(unfolded).toContain('PRODID:-//MJ//Test//ENX-INJECTED:EVIL\r\n');
    // NaN sequence clamped to 0
    expect(unfolded).toContain('SEQUENCE:0\r\n');
    expect(unfolded).not.toContain('SEQUENCE:NaN');
    // UID TEXT-escaped
    expect(unfolded).toContain('UID:mtg\\,1\\;2\\\\3@mj-meet\r\n');
    // RFC-5546: METHOD omitted when no ORGANIZER is provided
    expect(unfolded).not.toContain('METHOD:');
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

  it('resolves the lifecycle states: Scheduled, StartingSoon, Live, Ended, RecordingReady', () => {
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

  it('treats past-end Scheduled meetings as Ended (or RecordingReady) with CanJoin false (P1-7)', () => {
    const pastNoRecording = ResolveMeetingEmbedCardViewModel(
      baseInput,
      new Date('2026-12-15T18:00:00.000Z'), // 2 hours after ScheduledEndAt (16:00Z)
    );
    expect(pastNoRecording.State).toBe('Ended');
    expect(pastNoRecording.StatusBadgeLabel).toBe('Ended');
    expect(pastNoRecording.CanJoin).toBe(false);
    expect(pastNoRecording.CanOpenReplay).toBe(false);
    expect(pastNoRecording.CountdownLabel).toBeNull();

    const pastWithRecording = ResolveMeetingEmbedCardViewModel(
      { ...baseInput, HasRecording: true },
      new Date('2026-12-15T18:00:00.000Z'),
    );
    expect(pastWithRecording.State).toBe('RecordingReady');
    expect(pastWithRecording.CanJoin).toBe(false);
    expect(pastWithRecording.CanOpenReplay).toBe(true);
  });
});

describe('DST-safe local ↔ UTC round trip (M6)', () => {
  it('reports a spring-forward gap time as nonexistent instead of silently shifting it', () => {
    const check = checkWallClockDst('2027-03-14T02:30', 'America/Chicago');
    expect(check.Kind).toBe('nonexistent');
    expect(check.Utc).toBeNull();
    expect(check.ResolvedWallClock).not.toBe('2027-03-14T02:30');
  });

  it('resolves a fall-back repeated time to the earlier instant and flags it ambiguous', () => {
    const check = checkWallClockDst('2027-11-07T01:30', 'America/Chicago');
    expect(check.Kind).toBe('ambiguous');
    // 01:30 CDT (UTC-5) = 06:30Z is the earlier occurrence.
    expect(check.Utc?.toISOString()).toBe('2027-11-07T06:30:00.000Z');
  });

  it('detects a 30-minute fall-back overlap (Australia/Lord_Howe) and resolves it to the earlier instant (M4-R2)', () => {
    // 2027-04-04: Lord Howe returns from LHDT (UTC+11) to LHST (UTC+10:30) at 02:00, so 01:30-01:59 happens twice.
    const check = checkWallClockDst('2027-04-04T01:45', 'Australia/Lord_Howe');
    expect(check.Kind).toBe('ambiguous');
    // 01:45 LHDT (UTC+11) = 14:45Z the previous day is the earlier occurrence (the later is 15:15Z).
    expect(check.Utc?.toISOString()).toBe('2027-04-03T14:45:00.000Z');
    expect(check.ResolvedWallClock).toBe('2027-04-04T01:45');
  });

  it('keeps a Lord Howe time just outside the 30-minute overlap valid', () => {
    const check = checkWallClockDst('2027-04-04T02:15', 'Australia/Lord_Howe');
    expect(check.Kind).toBe('valid');
    expect(check.Utc?.toISOString()).toBe('2027-04-03T15:45:00.000Z');
  });

  it('round-trips an ordinary time exactly', () => {
    const check = checkWallClockDst('2027-06-01T09:15', 'America/Chicago');
    expect(check.Kind).toBe('valid');
    expect(check.Utc?.toISOString()).toBe('2027-06-01T14:15:00.000Z');
    expect(checkWallClockDst('not-a-date', 'America/Chicago').Kind).toBe('invalid');
  });

  it('refuses a draft whose start falls in the DST gap', () => {
    const draft = { ...createDraftDst(new Date('2027-01-01T00:00:00Z'), 'America/Chicago'), Title: 'Gap', StartAt: '2027-03-14T02:30', EndAt: '' };
    const result = validateDraftDst(draft);
    expect(result.Valid).toBe(false);
    expect(result.Errors.some((e) => e.Field === 'StartAt' && /daylight saving/.test(e.Message))).toBe(true);
  });
});

describe('ResolveMeetPublicBaseUrl (M5)', () => {
  it('anchors a relative base path to the origin so shared links are absolute', () => {
    expect(resolveMeetPublicBaseUrl('/explorer/', 'https://mj.example.com')).toBe('https://mj.example.com/explorer');
    expect(resolveMeetPublicBaseUrl(null, 'https://mj.example.com/')).toBe('https://mj.example.com');
    expect(resolveMeetPublicBaseUrl('/', 'https://mj.example.com')).toBe('https://mj.example.com');
  });

  it('keeps an absolute base as-is and degrades without an origin', () => {
    expect(resolveMeetPublicBaseUrl('https://cdn.example.com/app/', 'https://mj.example.com')).toBe('https://cdn.example.com/app');
    expect(resolveMeetPublicBaseUrl('/explorer', null)).toBe('/explorer');
    expect(resolveMeetPublicBaseUrl(null, null)).toBeNull();
  });
});
