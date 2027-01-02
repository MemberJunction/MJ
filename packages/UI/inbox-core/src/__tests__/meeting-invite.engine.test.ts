import { describe, it, expect } from 'vitest';
import {
  ApplyOptimisticMeetingRsvp,
  ComputeInboxMessageFingerprint,
  ComputeInboxThreadRowFingerprint,
  DetectMeetingJoinProvider,
  ExtractMeetingJoinUrlFromText,
  FormatCompactMeetingPreview,
  FormatMeetingJoinButtonLabel,
  FormatMeetingScheduleLine,
  FormatMeetingStatusPill,
  InferMeetingResponseVerbFromSubject,
  NormalizeMeetingInvite,
  ResolveEffectiveMeetingMessageType,
  ResolveMeetingOrganizer,
  ResolveMeetingResponder,
  ResolveMeetingResponseVerb,
  ShouldCheckMeetingInviteConflicts,
  SummarizeMeetingAttendees,
  ValidateSafeMeetingJoinUrl,
  type InboxMeetingInviteModel,
  type InboxMessageModel,
  type InboxThreadModel,
} from '../index.js';

function makeSampleInvite(overrides: Partial<InboxMeetingInviteModel> = {}): InboxMeetingInviteModel {
  return {
    EventID: 'evt-icf-100',
    UID: 'uid-icf-100@cheese-federation.org',
    Title: 'Q1 Alpine Tasting Committee Review',
    StartISO: '2026-12-29T20:00:00.000Z',
    EndISO: '2026-12-29T20:30:00.000Z',
    TimeZone: 'America/Chicago',
    RecurrenceSummary: 'Every Tuesday',
    Location: 'Zurich Tasting Hall · Room B',
    JoinUrl: 'https://teams.microsoft.com/l/meetup-join/icf-q1-review',
    JoinProvider: 'Teams',
    Organizer: { Name: 'Marco Bellini', Email: 'marco@cheese-federation.org' },
    Attendees: [
      { Name: 'Claire Dubois', Email: 'claire@cheese-federation.org', Type: 'Required', ResponseStatus: 'NotResponded' },
      { Name: 'Henrik Lindqvist', Email: 'henrik@nordic-dairy.example', Type: 'Required', ResponseStatus: 'Accepted' },
      { Name: 'Sofia Rossi', Email: 'sofia@parma-guild.example', Type: 'Optional', ResponseStatus: 'Tentative' },
      { Name: 'Lucas Meyer', Email: 'lucas@alpine-coop.example', Type: 'Required', ResponseStatus: 'Declined' },
    ],
    MyResponseStatus: 'NotResponded',
    MeetingMessageType: 'Request',
    CanRespond: true,
    ...overrides,
  };
}

describe('meeting-invite.engine (L0)', () => {
  describe('ValidateSafeMeetingJoinUrl & DetectMeetingJoinProvider', () => {
    it('accepts valid HTTPS conferencing URLs and rejects unsafe schemes or credentials', () => {
      expect(ValidateSafeMeetingJoinUrl('https://teams.microsoft.com/l/meetup-join/123')).toBe(
        'https://teams.microsoft.com/l/meetup-join/123',
      );
      expect(ValidateSafeMeetingJoinUrl('https://us02web.zoom.us/j/9876543210.')).toBe(
        'https://us02web.zoom.us/j/9876543210',
      );
      expect(ValidateSafeMeetingJoinUrl('javascript:alert(1)')).toBeUndefined();
      expect(ValidateSafeMeetingJoinUrl('JAVASCRIPT:void(0)')).toBeUndefined();
      expect(ValidateSafeMeetingJoinUrl('data:text/html,<script>alert(1)</script>')).toBeUndefined();
      expect(ValidateSafeMeetingJoinUrl('http://teams.microsoft.com/l/meetup-join/123')).toBeUndefined();
      expect(ValidateSafeMeetingJoinUrl('https://user:pass@teams.microsoft.com/l/meetup-join/123')).toBeUndefined();
      expect(ValidateSafeMeetingJoinUrl('https://teams.microsoft.com/a\nb')).toBeUndefined();
    });

    it('detects provider strictly by hostname rather than URL substring', () => {
      expect(DetectMeetingJoinProvider('https://teams.microsoft.com/l/meetup-join/abc')).toBe('Teams');
      expect(DetectMeetingJoinProvider('https://teams.live.com/meet/abc')).toBe('Teams');
      expect(DetectMeetingJoinProvider('https://icf.zoom.us/j/123456')).toBe('Zoom');
      expect(DetectMeetingJoinProvider('https://meet.google.com/abc-defg-hij')).toBe('GoogleMeet');
      expect(DetectMeetingJoinProvider('https://icf.webex.com/icf/j.php?MTID=123')).toBe('Webex');
      expect(DetectMeetingJoinProvider('https://evil.example/https://teams.microsoft.com/l/meetup')).toBe('Other');
      expect(DetectMeetingJoinProvider('https://evil-zoom.us.attacker.example/j/123')).toBe('Other');
    });

    it('extracts known conferencing links linearly from free text and ignores non-meeting URLs', () => {
      const found = ExtractMeetingJoinUrlFromText(
        'Agenda at https://cheese-federation.org/docs/q1 — Join on Zoom: <https://us02web.zoom.us/j/5551234?pwd=abc>.',
      );
      expect(found).toEqual({
        JoinUrl: 'https://us02web.zoom.us/j/5551234?pwd=abc',
        JoinProvider: 'Zoom',
      });
      expect(ExtractMeetingJoinUrlFromText('Visit https://cheese-federation.org/events for info')).toBeNull();
    });
  });

  describe('NormalizeMeetingInvite', () => {
    it('strips unsafe JoinUrl and enforces CanRespond=false on cancelled or organizer invites', () => {
      const sanitized = NormalizeMeetingInvite({
        Title: 'Tasting Sync',
        StartISO: '2026-12-29T20:00:00.000Z',
        EndISO: '2026-12-29T20:30:00.000Z',
        JoinUrl: 'javascript:alert(1)',
        MeetingMessageType: 'Cancellation',
        MyResponseStatus: 'NotResponded',
        CanRespond: true,
        Attendees: [],
      });
      expect(sanitized).not.toBeNull();
      expect(sanitized?.JoinUrl).toBeUndefined();
      expect(sanitized?.JoinProvider).toBeUndefined();
      expect(sanitized?.CanRespond).toBe(false);

      const orgInvite = NormalizeMeetingInvite({
        ...makeSampleInvite({ MyResponseStatus: 'Organizer', CanRespond: true }),
      });
      expect(orgInvite?.CanRespond).toBe(false);
    });
  });

  describe('Formatting & attendee summarization', () => {
    it('formats same-day timed windows with local timezone and duration', () => {
      const line = FormatMeetingScheduleLine(makeSampleInvite(), {
        TimeZone: 'America/Chicago',
        Locale: 'en-US',
      });
      expect(line).toContain('Tue, Dec 29');
      expect(line).toContain('2:00');
      expect(line).toContain('2:30 PM');
      expect(line).toContain('CST');
      expect(line).toContain('(30 min)');
    });

    it('formats single-day and multi-day all-day events without off-by-one drift', () => {
      const singleDay = FormatMeetingScheduleLine(
        makeSampleInvite({
          IsAllDay: true,
          StartISO: '2026-12-29',
          EndISO: '2026-12-30',
        }),
        { Locale: 'en-US' },
      );
      expect(singleDay).toBe('Tue, Dec 29 · All day');

      const multiDay = FormatMeetingScheduleLine(
        makeSampleInvite({
          IsAllDay: true,
          StartISO: '2026-12-29',
          EndISO: '2026-12-31',
        }),
        { Locale: 'en-US' },
      );
      expect(multiDay).toBe('Tue, Dec 29 – Wed, Dec 30 · All day');
    });

    it('formats compact thread list scheduling previews and status pills', () => {
      const invite = makeSampleInvite();
      expect(
        FormatCompactMeetingPreview(invite, { TimeZone: 'America/Chicago', Locale: 'en-US' }),
      ).toBe('Tue, Dec 29 · 2:00 PM');
      expect(FormatMeetingStatusPill(invite)).toEqual({
        Label: 'Meeting Invite',
        CompactLabel: 'Invite',
        Tone: 'invite',
      });
      expect(FormatMeetingStatusPill(makeSampleInvite({ MyResponseStatus: 'Accepted' })).Tone).toBe('accepted');
      expect(FormatMeetingStatusPill(makeSampleInvite({ MeetingMessageType: 'Cancellation' })).Label).toBe('Cancelled');
      expect(FormatMeetingJoinButtonLabel('Teams')).toBe('Join Teams Meeting');
      expect(FormatMeetingJoinButtonLabel('Zoom')).toBe('Join Zoom');
      expect(FormatMeetingJoinButtonLabel('GoogleMeet')).toBe('Join Google Meet');
    });

    it('summarizes organizer + attendees and applies optimistic RSVP updates to both status and attendee row', () => {
      const invite = makeSampleInvite();
      const summary = SummarizeMeetingAttendees(invite);
      expect(summary.TotalCount).toBe(5);
      expect(summary.SummaryText).toBe(
        'Organizer + 4 attendees · 1 accepted, 1 tentative, 1 declined, 1 awaiting reply',
      );

      const accepted = ApplyOptimisticMeetingRsvp(invite, 'Accept', 'claire@cheese-federation.org');
      expect(accepted.MyResponseStatus).toBe('Accepted');
      expect(
        accepted.Attendees.find((a) => a.Email === 'claire@cheese-federation.org')?.ResponseStatus,
      ).toBe('Accepted');
      expect(SummarizeMeetingAttendees(accepted).SummaryText).toBe(
        'Organizer + 4 attendees · 2 accepted, 1 tentative, 1 declined',
      );
    });

    it('invalidates message and thread row fingerprints when MeetingInvite RSVP changes', () => {
      const invite = makeSampleInvite();
      const msg: InboxMessageModel = {
        ID: 'msg-1',
        ThreadID: 'thr-1',
        MessageKind: 'Original',
        Direction: 'Inbound',
        SenderName: 'Marco Bellini',
        SenderAddress: 'marco@cheese-federation.org',
        Recipients: [],
        Subject: invite.Title,
        BodyPlainText: 'See you there.',
        SentOrReceivedAt: '2026-12-28T16:00:00.000Z',
        IsExternalAudience: false,
        MeetingInvite: invite,
      };
      const updatedMsg: InboxMessageModel = {
        ...msg,
        MeetingInvite: ApplyOptimisticMeetingRsvp(invite, 'Accept', 'claire@cheese-federation.org'),
      };
      expect(ComputeInboxMessageFingerprint(msg)).not.toBe(ComputeInboxMessageFingerprint(updatedMsg));

      const thread: InboxThreadModel = {
        ID: 'thr-1',
        AccountID: 'acct-1',
        ChannelTypeID: 'ct-1',
        ChannelDisplayName: 'Outlook',
        ChannelDriverClass: 'OutlookGraph',
        ChannelCategory: 'FirstParty',
        ChannelShape: 'Mail',
        Subject: invite.Title,
        Snippet: 'See you there.',
        SenderName: 'Marco Bellini',
        SenderAddress: 'marco@cheese-federation.org',
        Participants: [],
        LastActivityAt: '2026-12-28T16:00:00.000Z',
        Status: 'Open',
        IsRead: false,
        IsStarred: false,
        NeedsReply: false,
        IsExternalAudience: false,
        HasSentMessage: false,
        MessageCount: 1,
        MessagesPerHour: 1,
        MentionsCurrentUser: false,
        Tags: [],
        EntityLinks: [],
        Messages: [msg],
        MeetingInvite: invite,
      };
      const updatedThread: InboxThreadModel = {
        ...thread,
        Messages: [updatedMsg],
        MeetingInvite: updatedMsg.MeetingInvite,
      };
      expect(ComputeInboxThreadRowFingerprint(thread)).not.toBe(
        ComputeInboxThreadRowFingerprint(updatedThread),
      );
    });

    it('classifies conflict eligibility, response verbs, responder attribution, and guards against responder-as-organizer pollution', () => {
      expect(ShouldCheckMeetingInviteConflicts({ MeetingMessageType: 'Request' })).toBe(true);
      expect(ShouldCheckMeetingInviteConflicts({ MeetingMessageType: 'Update' })).toBe(true);
      expect(ShouldCheckMeetingInviteConflicts({ MeetingMessageType: 'Response' })).toBe(false);
      expect(ShouldCheckMeetingInviteConflicts({ MeetingMessageType: 'Cancellation' })).toBe(false);
      expect(ShouldCheckMeetingInviteConflicts(null)).toBe(false);

      expect(InferMeetingResponseVerbFromSubject('Accepted: Setup Call')).toBe('Accepted');
      expect(InferMeetingResponseVerbFromSubject('Tentatively Accepted: Setup Call')).toBe('Tentative');
      expect(InferMeetingResponseVerbFromSubject('Tentative: Setup Call')).toBe('Tentative');
      expect(InferMeetingResponseVerbFromSubject('Declined: Setup Call')).toBe('Declined');
      expect(InferMeetingResponseVerbFromSubject('Setup Call')).toBeUndefined();

      // Legacy persisted response row where Shankar (responder) was mistakenly saved as Organizer
      const legacyPollutedResponse = makeSampleInvite({
        Title: 'Accepted: Chief of Staff and MJ Inbox - First Testing Group - Setup Call',
        Organizer: { Name: 'Shankar Sundarajan', Email: 'shankar@example.com' },
        Attendees: [],
        MyResponseStatus: 'Organizer',
        MeetingMessageType: 'Response',
        CanRespond: false,
      });
      const legacyCtx = {
        Subject: 'Accepted: Chief of Staff and MJ Inbox - First Testing Group - Setup Call',
        SenderName: 'Shankar Sundarajan',
        SenderAddress: 'shankar@example.com',
      };
      expect(ResolveMeetingOrganizer(legacyPollutedResponse, legacyCtx)).toBeUndefined();
      expect(ResolveMeetingResponder(legacyPollutedResponse, legacyCtx)).toEqual({
        Name: 'Shankar Sundarajan',
        Email: 'shankar@example.com',
      });
      expect(ResolveMeetingResponseVerb(legacyPollutedResponse, legacyCtx)).toBe('Accepted');
      expect(FormatMeetingStatusPill(legacyPollutedResponse, legacyCtx)).toEqual({
        Label: 'Accepted by Shankar Sundarajan',
        CompactLabel: 'Accepted',
        Tone: 'accepted',
      });

      // Properly parsed Declined response with distinct actual Organizer + Responder (even if MyResponseStatus is Accepted)
      const declinedResponse = makeSampleInvite({
        Title: 'Setup Call',
        Organizer: { Name: 'Amith Nagarajan', Email: 'amith@example.com' },
        Responder: { Name: 'Shankar Sundarajan', Email: 'shankar@example.com' },
        ResponseVerb: 'Declined',
        MyResponseStatus: 'Accepted',
        MeetingMessageType: 'Response',
        CanRespond: false,
      });
      expect(ResolveMeetingOrganizer(declinedResponse)).toEqual({
        Name: 'Amith Nagarajan',
        Email: 'amith@example.com',
      });
      expect(FormatMeetingStatusPill(declinedResponse)).toEqual({
        Label: 'Declined by Shankar Sundarajan',
        CompactLabel: 'Declined',
        Tone: 'declined',
      });

      // NormalizeMeetingInvite strips responder-as-organizer pollution and preserves ResponseVerb/Responder
      const normalized = NormalizeMeetingInvite({
        ...legacyPollutedResponse,
        Responder: { Name: 'Shankar Sundarajan', Email: 'shankar@example.com' },
        ResponseVerb: 'Tentative',
        CanRespond: true,
      });
      expect(normalized?.Organizer).toBeUndefined();
      expect(normalized?.Responder).toEqual({ Name: 'Shankar Sundarajan', Email: 'shankar@example.com' });
      expect(normalized?.ResponseVerb).toBe('Tentative');
      expect(normalized?.CanRespond).toBe(false);

      // Legacy DB row synced under Graph's `meetingTenativelyAccepted` typo: stored as Request + CanRespond=false + Tentative: subject
      const legacyMisclassifiedTentative = makeSampleInvite({
        Title: 'Tentative: Chief of Staff Setup Call',
        Organizer: { Name: 'Shankar Sundarajan', Email: 'shankar@example.com' },
        Attendees: [],
        MyResponseStatus: 'Organizer',
        MeetingMessageType: 'Request',
        CanRespond: false,
      });
      const tentCtx = {
        Subject: 'Tentative: Chief of Staff Setup Call',
        SenderName: 'Shankar Sundarajan',
        SenderAddress: 'shankar@example.com',
      };
      expect(ResolveEffectiveMeetingMessageType(legacyMisclassifiedTentative, tentCtx)).toBe('Response');
      expect(ShouldCheckMeetingInviteConflicts(legacyMisclassifiedTentative, tentCtx)).toBe(false);
      expect(ResolveMeetingOrganizer(legacyMisclassifiedTentative, tentCtx)).toBeUndefined();
      expect(FormatMeetingStatusPill(legacyMisclassifiedTentative, tentCtx)).toEqual({
        Label: 'Tentative by Shankar Sundarajan',
        CompactLabel: 'Tentative',
        Tone: 'tentative',
      });
    });
  });
});
