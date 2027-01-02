import { describe, it, expect } from 'vitest';
import {
  ExtractGmailMimeContent,
  FormatIcsRruleSummary,
  ParseIcsCalendarInvite,
  ResolveWindowsOrIanaTimeZone,
} from '../index.js';

describe('RFC 5545 Generic ICS Calendar Parser (ics-parser.ts)', () => {
  it('parses folded Outlook/Teams .ics invites with Windows TZID, RRULE, organizer, attendees, and VALARM isolation', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//International Cheese Federation//Calendar//EN',
      'METHOD:REQUEST',
      'BEGIN:VTIMEZONE',
      'TZID:Central Standard Time',
      'BEGIN:STANDARD',
      'DTSTART:16011104T020000',
      'TZOFFSETFROM:-0500',
      'TZOFFSETTO:-0600',
      'END:STANDARD',
      'END:VTIMEZONE',
      'BEGIN:VEVENT',
      'UID:icf-tasting-2026-001@cheese-federation.org',
      'SEQUENCE:0',
      'SUMMARY:Q1 Alpine Tasting \\, Review &',
      '  Certification Sync',
      'DTSTART;TZID="Central Standard Time":20261229T140000',
      'DTEND;TZID="Central Standard Time":20261229T143000',
      'LOCATION:Zurich Cellar Room B\\; Microsoft Teams',
      'X-MICROSOFT-SKYPETEAMSMEETINGURL:https://teams.microsoft.com/l/meetup-join/icf-room-b',
      'RRULE:FREQ=WEEKLY;BYDAY=MO',
      'ORGANIZER;CN="Bellini, Marco":mailto:marco@cheese-federation.org',
      'ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;CN="Claire Dubois":mailto:claire@cheese-federation.org',
      'ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;CN="Henrik Lindqvist":mailto:henrik@nordic-dairy.example',
      'ATTENDEE;ROLE=OPT-PARTICIPANT;PARTSTAT=TENTATIVE;CN="Sofia Rossi":mailto:sofia@parma-guild.example',
      'ATTENDEE;CUTYPE=ROOM;PARTSTAT=ACCEPTED;CN="Zurich Cellar Room B":mailto:room-b@cheese-federation.org',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'SUMMARY:15 min reminder',
      'DESCRIPTION:Do not overwrite VEVENT summary or description',
      'TRIGGER:-PT15M',
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const invite = ParseIcsCalendarInvite(ics, { SelfEmail: 'claire@cheese-federation.org' });
    expect(invite).not.toBeNull();
    expect(invite?.UID).toBe('icf-tasting-2026-001@cheese-federation.org');
    expect(invite?.Title).toBe('Q1 Alpine Tasting , Review & Certification Sync');
    // 2:00 PM CST (UTC-6) -> 20:00:00.000Z
    expect(invite?.StartISO).toBe('2026-12-29T20:00:00.000Z');
    expect(invite?.EndISO).toBe('2026-12-29T20:30:00.000Z');
    expect(invite?.TimeZone).toBe('America/Chicago');
    expect(invite?.Location).toBe('Zurich Cellar Room B; Microsoft Teams');
    expect(invite?.JoinUrl).toBe('https://teams.microsoft.com/l/meetup-join/icf-room-b');
    expect(invite?.JoinProvider).toBe('Teams');
    expect(invite?.RecurrenceSummary).toBe('Every Monday');
    expect(invite?.Organizer).toEqual({ Name: 'Bellini, Marco', Email: 'marco@cheese-federation.org' });
    expect(invite?.Attendees).toHaveLength(4);
    expect(invite?.Attendees[2]).toEqual({
      Name: 'Sofia Rossi',
      Email: 'sofia@parma-guild.example',
      Type: 'Optional',
      ResponseStatus: 'Tentative',
    });
    expect(invite?.Attendees[3]?.Type).toBe('Resource');
    expect(invite?.MyResponseStatus).toBe('NotResponded');
    expect(invite?.MeetingMessageType).toBe('Request');
    expect(invite?.CanRespond).toBe(false); // pure .ics without provider EventID
  });

  it('parses Google Calendar invites with X-GOOGLE-CONFERENCE, all-day VALUE=DATE, DURATION, and Zoom descriptions', () => {
    const googleIcs = [
      'BEGIN:VCALENDAR',
      'METHOD:REQUEST',
      'BEGIN:VEVENT',
      'UID:gcal-icf-42@google.com',
      'SEQUENCE:2',
      'SUMMARY:Nordic Dairy Partnership Kickoff',
      'DTSTART:20261230T150000Z',
      'DURATION:PT45M',
      'X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij',
      'ORGANIZER;CN=Henrik Lindqvist:mailto:henrik@nordic-dairy.example',
      'ATTENDEE;PARTSTAT=ACCEPTED;CN=Claire Dubois:mailto:claire@cheese-federation.org',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n');

    const gInvite = ParseIcsCalendarInvite(googleIcs, { SelfEmail: 'claire@cheese-federation.org' });
    expect(gInvite?.StartISO).toBe('2026-12-30T15:00:00.000Z');
    expect(gInvite?.EndISO).toBe('2026-12-30T15:45:00.000Z');
    expect(gInvite?.JoinUrl).toBe('https://meet.google.com/abc-defg-hij');
    expect(gInvite?.JoinProvider).toBe('GoogleMeet');
    expect(gInvite?.MeetingMessageType).toBe('Update');
    expect(gInvite?.MyResponseStatus).toBe('Accepted');

    const allDayZoomIcs = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:icf-expo-2026',
      'SUMMARY:Geneva Cheese Guild Expo',
      'DTSTART;VALUE=DATE:20261229',
      'DTEND;VALUE=DATE:20261231',
      'DESCRIPTION:Virtual keynote via https://us02web.zoom.us/j/888999000',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const allDay = ParseIcsCalendarInvite(allDayZoomIcs);
    expect(allDay?.IsAllDay).toBe(true);
    expect(allDay?.StartISO).toBe('2026-12-29');
    expect(allDay?.EndISO).toBe('2026-12-31');
    expect(allDay?.JoinUrl).toBe('https://us02web.zoom.us/j/888999000');
    expect(allDay?.JoinProvider).toBe('Zoom');
  });

  it('handles cancellations, replies, RRULE formatting, and rejects javascript: join URLs', () => {
    const cancelIcs = [
      'BEGIN:VCALENDAR',
      'METHOD:CANCEL',
      'BEGIN:VEVENT',
      'UID:icf-cancel-1',
      'SUMMARY:Cancelled Tasting',
      'DTSTART:20261229T180000Z',
      'DTEND:20261229T190000Z',
      'X-MICROSOFT-SKYPETEAMSMEETINGURL:javascript:alert(1)',
      'STATUS:CANCELLED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n');

    const cancelled = ParseIcsCalendarInvite(cancelIcs, { EventID: 'evt-1', CanRespond: true });
    expect(cancelled?.MeetingMessageType).toBe('Cancellation');
    expect(cancelled?.CanRespond).toBe(false);
    expect(cancelled?.JoinUrl).toBeUndefined();

    expect(FormatIcsRruleSummary('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR')).toBe('Every weekday');
    expect(FormatIcsRruleSummary('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH')).toBe('Every 2 weeks on Tuesday, Thursday');
    expect(FormatIcsRruleSummary('FREQ=MONTHLY')).toBe('Monthly');
    expect(FormatIcsRruleSummary('FREQ=DAILY')).toBe('Daily');
    expect(ResolveWindowsOrIanaTimeZone('Pacific Standard Time')).toBe('America/Los_Angeles');
    expect(ResolveWindowsOrIanaTimeZone('Not/A_Real_Zone')).toBeUndefined();
  });

  it('extracts inline text/calendar MIME parts and .ics attachments from Gmail payloads', () => {
    const icsRaw = [
      'BEGIN:VCALENDAR',
      'METHOD:REQUEST',
      'BEGIN:VEVENT',
      'UID:gmail-ics-1',
      'SUMMARY:Parma Supplier Sync',
      'DTSTART:20261229T160000Z',
      'DTEND:20261229T163000Z',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const b64url = Buffer.from(icsRaw, 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    const extracted = ExtractGmailMimeContent({
      mimeType: 'multipart/alternative',
      parts: [
        { mimeType: 'text/plain', body: { data: Buffer.from('Join us Tuesday', 'utf8').toString('base64url') } },
        { mimeType: 'text/calendar', body: { data: b64url } },
        {
          mimeType: 'application/ics',
          filename: 'invite.ics',
          body: { attachmentId: 'att-ics-1', size: 512 },
        },
      ],
    });

    expect(extracted.InlineCalendarParts).toHaveLength(1);
    expect(extracted.CalendarAttachments).toEqual([
      { AttachmentID: 'att-ics-1', FileName: 'invite.ics', SizeBytes: 512 },
    ]);
    const parsed = ParseIcsCalendarInvite(extracted.InlineCalendarParts[0]);
    expect(parsed?.Title).toBe('Parma Supplier Sync');
  });

  it('resolves CLDR Windows TZIDs, custom VTIMEZONE TZOFFSETTO fallbacks, and floating-time duration without server TZ drift', () => {
    expect(ResolveWindowsOrIanaTimeZone('South Africa Standard Time')).toBe('Africa/Johannesburg');
    expect(ResolveWindowsOrIanaTimeZone('SE Asia Standard Time')).toBe('Asia/Bangkok');
    expect(ResolveWindowsOrIanaTimeZone('Cen. Australia Standard Time')).toBe('Australia/Adelaide');
    expect(ResolveWindowsOrIanaTimeZone('Turkey Standard Time')).toBe('Europe/Istanbul');

    const customVtzIcs = [
      'BEGIN:VCALENDAR',
      'METHOD:REQUEST',
      'BEGIN:VTIMEZONE',
      'TZID:Customized Time Zone',
      'BEGIN:STANDARD',
      'DTSTART:16010101T000000',
      'TZOFFSETFROM:+0200',
      'TZOFFSETTO:+0200',
      'END:STANDARD',
      'END:VTIMEZONE',
      'BEGIN:VEVENT',
      'UID:icf-custom-vtz-1',
      'SUMMARY:Cape Town Cheese Export Sync',
      'DTSTART;TZID="Customized Time Zone":20261229T090000',
      'DTEND;TZID="Customized Time Zone":20261229T100000',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const customParsed = ParseIcsCalendarInvite(customVtzIcs);
    expect(customParsed).not.toBeNull();
    expect(customParsed?.StartISO).toBe('2026-12-29T07:00:00.000Z');
    expect(customParsed?.EndISO).toBe('2026-12-29T08:00:00.000Z');

    const floatingIcs = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:icf-floating-1',
      'SUMMARY:Local Cellar Inspection',
      'DTSTART:20261229T090000',
      'DURATION:PT45M',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n');

    const floatingParsed = ParseIcsCalendarInvite(floatingIcs);
    expect(floatingParsed?.StartISO).toBe('2026-12-29T09:00:00');
    expect(floatingParsed?.EndISO).toBe('2026-12-29T09:45:00');
  });

  it('does not duplicate unnamed text/calendar attachmentId parts in Gmail visible Attachments', () => {
    const extracted = ExtractGmailMimeContent({
      mimeType: 'multipart/mixed',
      parts: [
        {
          mimeType: 'text/calendar',
          body: { attachmentId: 'att-unnamed-cal', size: 420 },
        },
        {
          mimeType: 'application/ics',
          filename: 'invite.ics',
          body: { attachmentId: 'att-named-ics', size: 430 },
        },
      ],
    });

    expect(extracted.CalendarAttachments).toHaveLength(2);
    expect(extracted.Attachments).toHaveLength(1);
    expect(extracted.Attachments[0]?.ID).toBe('att-named-ics');
  });

  it('parses RFC 5545 METHOD:REPLY responses with distinct Organizer, Responder, and ResponseVerb', () => {
    const replyIcs = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'METHOD:REPLY',
      'BEGIN:VEVENT',
      'UID:setup-call-2026@example.com',
      'SUMMARY:Chief of Staff and MJ Inbox - First Testing Group - Setup Call',
      'DTSTART:20261229T180000Z',
      'DTEND:20261229T183000Z',
      'ORGANIZER;CN="Amith Nagarajan":mailto:amith@example.com',
      'ATTENDEE;PARTSTAT=ACCEPTED;CN="Shankar Sundarajan":mailto:shankar@example.com',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const parsed = ParseIcsCalendarInvite(replyIcs, {
      SelfEmail: 'amith@example.com',
      SenderEmail: 'shankar@example.com',
      SenderName: 'Shankar Sundarajan',
      FallbackSubject: 'Accepted: Chief of Staff and MJ Inbox - First Testing Group - Setup Call',
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.MeetingMessageType).toBe('Response');
    expect(parsed?.ResponseVerb).toBe('Accepted');
    expect(parsed?.Organizer).toEqual({ Name: 'Amith Nagarajan', Email: 'amith@example.com' });
    expect(parsed?.Responder).toEqual({ Name: 'Shankar Sundarajan', Email: 'shankar@example.com' });
    expect(parsed?.CanRespond).toBe(false);
  });
});
