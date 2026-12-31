import { describe, expect, it } from 'vitest';
import {
  ParseInboxViewKey,
} from '../index.js';
import {
  AddCalendarDays,
  AnnotateEventsWithConflicts,
  BuildAgendaDayGroups,
  BuildInviteConflictSummaryLabel,
  ComputeCurrentTimePercent,
  ComputeMiniMonthGrid,
  ComputeMyDaySummary,
  GetZonedDayBoundsMs,
  ComputeSuggestedTimeSlots,
  ComputeWeekDateKeys,
  CreateIcfCalendarFixtureEvents,
  CreateIcfCalendarFixtureSources,
  DetectEventConflicts,
  ExtractAllDayEventsForDay,
  FormatJoinMeetingButtonLabel,
  FormatOnlineMeetingProviderLabel,
  IntersectCalendarCapabilities,
  IntervalsOverlapHalfOpen,
  LayoutTimedEventsForDay,
  ResolveCalendarFeatureVisibility,
  type CalendarEventModel,
} from '@memberjunction/calendar-core';

describe('L0 Calendar Engines (shared by Web and Mobile)', () => {
  it('ParseInboxViewKey accepts calendar view key', () => {
    expect(ParseInboxViewKey('calendar')).toBe('calendar');
  });

  it('IntervalsOverlapHalfOpen treats adjacent meetings touching at exact boundary as non-overlapping', () => {
    const aStart = new Date('2026-10-15T13:00:00Z').getTime();
    const aEnd = new Date('2026-10-15T14:00:00Z').getTime();
    const bStart = new Date('2026-10-15T14:00:00Z').getTime();
    const bEnd = new Date('2026-10-15T14:45:00Z').getTime();
    expect(IntervalsOverlapHalfOpen(aStart, aEnd, bStart, bEnd)).toBe(false);
    expect(IntervalsOverlapHalfOpen(aStart, aEnd + 60_000, bStart, bEnd)).toBe(true);
  });

  it('DetectEventConflicts flags busy overlaps, warns tentative, excludes self-invite and declined', () => {
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const pavilion = events.find((e) => e.ExternalEventID === 'icf-evt-pavilion-signoff')!;
    const evalResult = DetectEventConflicts(
      {
        StartIso: pavilion.StartIso,
        EndIso: pavilion.EndIso,
        ExcludeExternalEventID: pavilion.ExternalEventID,
        ExcludeICalUID: pavilion.ICalUID,
      },
      events,
    );
    expect(evalResult.HasBlockingConflict).toBe(true);
    expect(evalResult.Conflicts.map((c) => c.Subject)).toEqual(['Alpine Tasting Review']);
  });

  it('AnnotateEventsWithConflicts marks simultaneous events while ignoring same-ICalUID duplicates across accounts', () => {
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const pavilion = events.find((e) => e.ExternalEventID === 'icf-evt-pavilion-signoff')!;
    const alpine = events.find((e) => e.ExternalEventID === 'icf-evt-alpine-overlap')!;
    expect(pavilion.ConflictEventIDs).toContain(alpine.ID);
    expect(alpine.ConflictEventIDs).toContain(pavilion.ID);

    // Same ICalUID across two accounts must not be flagged as conflict
    const mirrorCopy: CalendarEventModel = {
      ...pavilion,
      ID: 'icf-google::primary::mirror-pavilion',
      SourceID: 'icf-google::primary',
      ExternalEventID: 'mirror-pavilion',
    };
    const annotated = AnnotateEventsWithConflicts([pavilion, mirrorCopy]);
    expect(annotated[0]!.ConflictEventIDs).toEqual([]);
    expect(annotated[1]!.ConflictEventIDs).toEqual([]);
  });

  it('BuildInviteConflictSummaryLabel NEVER claims No conflicts when coverage is incomplete', () => {
    const incomplete = BuildInviteConflictSummaryLabel(
      {
        CheckedAtIso: '2026-10-15T12:00:00Z',
        IsComplete: false,
        UncheckedSources: ['Google — Board & Advisory'],
        Conflicts: [],
        TentativeWarnings: [],
        TimelineBlocks: [],
        SuggestedSlots: [],
      },
      2,
    );
    expect(incomplete.Tone).toBe('incomplete');
    expect(incomplete.Text).toContain('1 calendar unchecked');
    expect(incomplete.Text).not.toBe('No conflicts across 2 calendars');

    const clear = BuildInviteConflictSummaryLabel(
      {
        CheckedAtIso: '2026-10-15T12:00:00Z',
        IsComplete: true,
        UncheckedSources: [],
        Conflicts: [],
        TentativeWarnings: [],
        TimelineBlocks: [],
        SuggestedSlots: [],
      },
      2,
    );
    expect(clear.Tone).toBe('clear');
    expect(clear.Text).toBe('No conflicts across 2 calendars');
  });

  it('ComputeSuggestedTimeSlots skips busy and tentative intervals across multiple calendars', () => {
    const dayStart = new Date(2026, 9, 15, 9, 0, 0, 0); // Thu Oct 15 09:00 local
    const dayEnd = new Date(2026, 9, 15, 13, 0, 0, 0);
    const busyStart = new Date(2026, 9, 15, 9, 0, 0, 0);
    const busyEnd = new Date(2026, 9, 15, 10, 30, 0, 0);
    const tentativeStart = new Date(2026, 9, 15, 11, 0, 0, 0);
    const tentativeEnd = new Date(2026, 9, 15, 11, 30, 0, 0);

    const slots = ComputeSuggestedTimeSlots({
      WindowStartIso: dayStart.toISOString(),
      WindowEndIso: dayEnd.toISOString(),
      BusyIntervals: [
        { SourceID: 'outlook', SourceLabel: 'Outlook', StartIso: busyStart.toISOString(), EndIso: busyEnd.toISOString(), Status: 'busy' },
        { SourceID: 'google', SourceLabel: 'Google', StartIso: tentativeStart.toISOString(), EndIso: tentativeEnd.toISOString(), Status: 'tentative' },
      ],
      DurationMinutes: 30,
      StepMinutes: 30,
      MaxSlots: 4,
    });
    expect(slots.length).toBeGreaterThanOrEqual(2);
    // First open slot must be 10:30-11:00 (clears 9:00-10:30 busy), second must be 11:30-12:00 (clears 11:00-11:30 tentative)
    expect(new Date(slots[0]!.StartIso).getHours()).toBe(10);
    expect(new Date(slots[0]!.StartIso).getMinutes()).toBe(30);
    expect(new Date(slots[1]!.StartIso).getHours()).toBe(11);
    expect(new Date(slots[1]!.StartIso).getMinutes()).toBe(30);
  });

  it('LayoutTimedEventsForDay packs overlapping 2:00 PM ICF events into 2 side-by-side columns and extracts all-day banner', () => {
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const allDay = ExtractAllDayEventsForDay(events, '2026-10-15');
    expect(allDay.length).toBe(1);
    expect(allDay[0]!.Subject).toContain('ORDER-44821');
    // Exclusive end 2026-10-16 must NOT bleed into Oct 16!
    expect(ExtractAllDayEventsForDay(events, '2026-10-16').length).toBe(0);

    const laidOut = LayoutTimedEventsForDay(events, '2026-10-15', 7, 19);
    const alpine = laidOut.find((p) => p.Event.ExternalEventID === 'icf-evt-alpine-overlap')!;
    const pavilion = laidOut.find((p) => p.Event.ExternalEventID === 'icf-evt-pavilion-signoff')!;
    const finance = laidOut.find((p) => p.Event.ExternalEventID === 'icf-evt-finance')!;

    expect(alpine.ColumnCount).toBe(2);
    expect(pavilion.ColumnCount).toBe(2);
    expect(alpine.ColumnIndex).not.toBe(pavilion.ColumnIndex);
    // Board Finance 1:00-1:45 does NOT overlap 2:00 PM cluster -> full single column
    expect(finance.ColumnCount).toBe(1);
    expect(finance.ColumnIndex).toBe(0);
  });

  it('ComputeWeekDateKeys, ComputeMiniMonthGrid, BuildAgendaDayGroups, and ComputeMyDaySummary work deterministically', () => {
    const week = ComputeWeekDateKeys('2026-10-15', 1); // Thu Oct 15 -> Mon Oct 12..Sun Oct 18
    expect(week[0]).toBe('2026-10-12');
    expect(week[6]).toBe('2026-10-18');
    expect(AddCalendarDays('2026-10-15', 1)).toBe('2026-10-16');

    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const grid = ComputeMiniMonthGrid('2026-10-15', '2026-10-15', '2026-10-15', events, 1);
    expect(grid.length).toBe(42);
    const oct15 = grid.find((c) => c.DateKey === '2026-10-15')!;
    expect(oct15.IsToday).toBe(true);
    expect(oct15.IsSelected).toBe(true);
    expect(oct15.EventCount).toBeGreaterThanOrEqual(6);

    const groups = BuildAgendaDayGroups(events, '2026-10-15', 3, '2026-10-15');
    expect(groups.length).toBe(3);
    expect(groups[0]!.IsToday).toBe(true);
    expect(groups[0]!.AllDayEvents.length).toBe(1);
    expect(groups[0]!.TimedEvents.length).toBeGreaterThanOrEqual(5);

    const now = new Date(2026, 9, 15, 12, 42, 0, 0);
    const myDay = ComputeMyDaySummary(events, '2026-10-15', now);
    expect(myDay.UpNextEvent?.Subject).toBe('Board Finance Check-in');
    expect(myDay.MinutesUntilUpNext).toBe(18);
    expect(myDay.LaterTodayEvents.length).toBeGreaterThanOrEqual(3);
    expect(ComputeCurrentTimePercent('2026-10-15', now, 7, 19)).toBeCloseTo(((12 * 60 + 42 - 420) / 720) * 100, 1);
  });

  it('ResolveCalendarFeatureVisibility gracefully gates Teams/Meet, RSVP, Rooms, and Writeback', () => {
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const outlook = sources[0]!;
    const google = sources[1]!;
    const pavilion = events.find((e) => e.ExternalEventID === 'icf-evt-pavilion-signoff')!;

    // Outlook supports rooms + Teams + RSVP on non-organizer invite
    const outlookVis = ResolveCalendarFeatureVisibility(outlook, pavilion);
    expect(outlookVis.ShowRoomSelector).toBe(true);
    expect(outlookVis.ShowOnlineMeetingToggle).toBe(true);
    expect(outlookVis.OnlineMeetingToggleLabel).toBe('Add Microsoft Teams link');
    expect(outlookVis.CanRespondRSVP).toBe(true);
    expect(outlookVis.CanEditEvent).toBe(false); // attendee, not organizer

    // Google hides room selector and uses Google Meet label
    const googleVis = ResolveCalendarFeatureVisibility(google, null);
    expect(googleVis.ShowRoomSelector).toBe(false);
    expect(googleVis.OnlineMeetingToggleLabel).toBe('Add Google Meet link');

    // Governance writeback disabled disables create/edit/RSVP/online meeting creation
    const readOnlyCaps = IntersectCalendarCapabilities(outlook.Capabilities, false, true);
    expect(readOnlyCaps.SupportsCalendarWrite).toBe(false);
    expect(readOnlyCaps.SupportsRSVP).toBe(false);
    expect(readOnlyCaps.SupportsOnlineMeetingCreation).toBe(false);
    expect(FormatOnlineMeetingProviderLabel('teams')).toBe('Microsoft Teams');
    expect(FormatJoinMeetingButtonLabel('google_meet')).toBe('Join Meet');
  });

  it('M1 & L2: respects BlockingSourceIDs, blocks all-day oof, warns tentative, and ignores declined events', () => {
    const base = CreateIcfCalendarFixtureEvents('2026-10-15')[0]!;
    const allDayOof = {
      ...base,
      ID: 'evt-oof',
      SourceID: 'src-primary',
      ExternalEventID: 'ext-oof',
      Subject: 'Paris Summit Travel (OOF)',
      StartIso: '2026-10-15T00:00:00.000Z',
      EndIso: '2026-10-16T00:00:00.000Z',
      IsAllDay: true,
      ShowAs: 'oof' as const,
      ResponseStatus: 'Accepted' as const,
    };
    const tentativeEvt = {
      ...base,
      ID: 'evt-tent',
      SourceID: 'src-primary',
      ExternalEventID: 'ext-tent',
      Subject: 'Tentative Sponsor Call',
      StartIso: '2026-10-15T15:00:00.000Z',
      EndIso: '2026-10-15T16:00:00.000Z',
      IsAllDay: false,
      ShowAs: 'tentative' as const,
      ResponseStatus: 'Tentative' as const,
    };
    const declinedEvt = {
      ...base,
      ID: 'evt-decl',
      SourceID: 'src-primary',
      ExternalEventID: 'ext-decl',
      Subject: 'Declined Sync',
      StartIso: '2026-10-15T15:00:00.000Z',
      EndIso: '2026-10-15T16:00:00.000Z',
      IsAllDay: false,
      ShowAs: 'busy' as const,
      ResponseStatus: 'Declined' as const,
    };
    const nonBlockingShared = {
      ...base,
      ID: 'evt-shared',
      SourceID: 'src-shared-nonblocking',
      ExternalEventID: 'ext-shared',
      Subject: 'Shared Team Event',
      StartIso: '2026-10-15T15:00:00.000Z',
      EndIso: '2026-10-15T16:00:00.000Z',
      IsAllDay: false,
      ShowAs: 'busy' as const,
      ResponseStatus: 'Accepted' as const,
    };

    const evalRes = DetectEventConflicts(
      {
        StartIso: '2026-10-15T15:15:00.000Z',
        EndIso: '2026-10-15T15:45:00.000Z',
        BlockingSourceIDs: new Set(['src-primary']),
      },
      [allDayOof, tentativeEvt, declinedEvt, nonBlockingShared],
    );
    expect(evalRes.HasBlockingConflict).toBe(true);
    expect(evalRes.Conflicts.map((c) => c.Subject)).toEqual(['Paris Summit Travel (OOF)']);
    expect(evalRes.TentativeWarnings.map((t) => t.Subject)).toEqual(['Tentative Sponsor Call']);
  });

  it('M2: self-invite exclusion scopes ExternalEventID by account/source and never suppresses colliding IDs with different ICalUIDs', () => {
    const base = CreateIcfCalendarFixtureEvents('2026-10-15')[0]!;
    const otherAcctEvt = {
      ...base,
      ID: 'evt-other-acct',
      AccountID: 'acct-google',
      SourceID: 'acct-google::primary',
      ExternalEventID: 'shared-provider-id-42',
      ICalUID: 'distinct-event-uid@google.example',
      Subject: 'Real Conflict on Google',
      StartIso: '2026-10-15T15:00:00.000Z',
      EndIso: '2026-10-15T16:00:00.000Z',
      IsAllDay: false,
      ShowAs: 'busy' as const,
      ResponseStatus: 'Accepted' as const,
    };
    const evalRes = DetectEventConflicts(
      {
        StartIso: '2026-10-15T15:00:00.000Z',
        EndIso: '2026-10-15T16:00:00.000Z',
        ExcludeAccountID: 'acct-outlook',
        ExcludeExternalEventID: 'shared-provider-id-42',
        ExcludeICalUID: 'outlook-invite-uid@icf.org',
      },
      [otherAcctEvt],
    );
    expect(evalRes.HasBlockingConflict).toBe(true);
    expect(evalRes.Conflicts).toHaveLength(1);
    expect(evalRes.Conflicts[0]?.Subject).toBe('Real Conflict on Google');
  });

  it('M3 & M5: DST transitions preserve 9:00 AM wall-clock placement & midnight membership, and adjacent 15-min cards get separate visual columns', () => {
    const base = CreateIcfCalendarFixtureEvents('2026-10-15')[0]!;
    // Construct local 9:00 AM on Spring Forward (Mar 8, 2026) and Fall Back (Nov 1, 2026)
    const mar8Start = new Date(2026, 2, 8, 9, 0, 0, 0);
    const mar8End = new Date(2026, 2, 8, 10, 0, 0, 0);
    const mar9Midnight = new Date(2026, 2, 9, 0, 0, 0, 0);
    const mar9End = new Date(2026, 2, 9, 1, 0, 0, 0);
    const nov1Start = new Date(2026, 10, 1, 9, 0, 0, 0);
    const nov1End = new Date(2026, 10, 1, 10, 0, 0, 0);

    const mar8Pos = LayoutTimedEventsForDay(
      [{ ...base, ID: 'mar8', StartIso: mar8Start.toISOString(), EndIso: mar8End.toISOString(), IsAllDay: false }],
      '2026-03-08',
    );
    expect(mar8Pos[0]?.StartMinuteOfDay).toBe(540); // exactly 9:00 AM!

    const nov1Pos = LayoutTimedEventsForDay(
      [{ ...base, ID: 'nov1', StartIso: nov1Start.toISOString(), EndIso: nov1End.toISOString(), IsAllDay: false }],
      '2026-11-01',
    );
    expect(nov1Pos[0]?.StartMinuteOfDay).toBe(540); // exactly 9:00 AM!

    const agenda = BuildAgendaDayGroups(
      [{ ...base, ID: 'mar9', StartIso: mar9Midnight.toISOString(), EndIso: mar9End.toISOString(), IsAllDay: false }],
      '2026-03-08',
      2,
      '2026-03-08',
    );
    expect(agenda[0]?.TimedEvents).toHaveLength(0); // Mar 9 midnight must NOT appear on Mar 8!
    expect(agenda[1]?.TimedEvents).toHaveLength(1);

    // M5: consecutive 15-minute cards (9:00-9:15 & 9:15-9:30) visually pack into 2 side-by-side columns
    const s1 = new Date(2026, 9, 15, 9, 0, 0, 0);
    const e1 = new Date(2026, 9, 15, 9, 15, 0, 0);
    const e2 = new Date(2026, 9, 15, 9, 30, 0, 0);
    const shortPos = LayoutTimedEventsForDay(
      [
        { ...base, ID: 'short-1', StartIso: s1.toISOString(), EndIso: e1.toISOString(), IsAllDay: false },
        { ...base, ID: 'short-2', StartIso: e1.toISOString(), EndIso: e2.toISOString(), IsAllDay: false },
      ],
      '2026-10-15',
    );
    expect(shortPos).toHaveLength(2);
    expect(shortPos[0]?.ColumnCount).toBe(2);
    expect(shortPos[0]?.ColumnIndex).not.toBe(shortPos[1]?.ColumnIndex);
  });

  it('M4: ComputeSuggestedTimeSlots evaluates working hours and formats labels in caller IANA TimeZone', () => {
    // 14:00Z = 9:00 AM America/Chicago (CDT) and 10:00 AM America/New_York (EDT)
    const slotsChicago = ComputeSuggestedTimeSlots({
      WindowStartIso: '2026-10-15T13:00:00.000Z',
      WindowEndIso: '2026-10-15T16:00:00.000Z',
      BusyIntervals: [],
      DurationMinutes: 30,
      WorkStartHour: 9,
      WorkEndHour: 17,
      MaxSlots: 1,
      TimeZone: 'America/Chicago',
    });
    expect(slotsChicago).toHaveLength(1);
    expect(slotsChicago[0]?.StartIso).toBe('2026-10-15T14:00:00.000Z');
    expect(slotsChicago[0]?.Label).toContain('9:00 AM');
  });

  it('H6: resolves all-day OOF bounds in caller IANA timezone (America/Los_Angeles) even on a UTC server', () => {
    const laBounds = GetZonedDayBoundsMs('2027-01-12', 'America/Los_Angeles');
    expect(new Date(laBounds.StartMs).toISOString()).toBe('2027-01-12T08:00:00.000Z');
    expect(new Date(laBounds.EndMs).toISOString()).toBe('2027-01-13T08:00:00.000Z');

    const oofEvent: CalendarEventModel = {
      ID: 'acct-1::primary::oof-la',
      SourceID: 'acct-1::primary',
      AccountID: 'acct-1',
      CalendarID: 'primary',
      ExternalEventID: 'oof-la',
      Subject: 'Out of Office (Los Angeles)',
      StartIso: '2027-01-12T00:00:00.000Z',
      EndIso: '2027-01-13T00:00:00.000Z',
      IsAllDay: true,
      IsOrganizer: true,
      Attendees: [],
      IsCancelled: false,
      ShowAs: 'oof',
      ResponseStatus: 'Accepted',
      ColorSlot: 'brand',
      ProviderLabel: 'Outlook',
    };

    // Jan 12 5:00 PM America/Los_Angeles = 2027-01-13T01:00:00Z
    const eval5pm = DetectEventConflicts(
      {
        StartIso: '2027-01-13T01:00:00.000Z',
        EndIso: '2027-01-13T01:30:00.000Z',
        TimeZone: 'America/Los_Angeles',
      },
      [oofEvent],
    );
    expect(eval5pm.HasBlockingConflict).toBe(true);
    expect(eval5pm.Conflicts).toHaveLength(1);

    // Jan 13 9:00 AM America/Los_Angeles = 2027-01-13T17:00:00Z (after OOF ends at 08:00Z)
    const evalNextMorning = DetectEventConflicts(
      {
        StartIso: '2027-01-13T17:00:00.000Z',
        EndIso: '2027-01-13T17:30:00.000Z',
        TimeZone: 'America/Los_Angeles',
      },
      [oofEvent],
    );
    expect(evalNextMorning.HasBlockingConflict).toBe(false);
  });

  it('HIGH 3 & HIGH 4: handles nonexistent midnight DST (America/Santiago 2026-09-06) and annotates 250 all-day events in < 150ms', () => {
    // America/Santiago springs forward from 2026-09-05 23:59:59 (-04) directly to 2026-09-06 01:00:00 (-03) at 2026-09-06T04:00:00Z!
    const sep5Bounds = GetZonedDayBoundsMs('2026-09-05', 'America/Santiago');
    const sep6Bounds = GetZonedDayBoundsMs('2026-09-06', 'America/Santiago');
    expect(new Date(sep5Bounds.EndMs).toISOString()).toBe('2026-09-06T04:00:00.000Z');
    expect(new Date(sep6Bounds.StartMs).toISOString()).toBe('2026-09-06T04:00:00.000Z');

    // A Sept 5 11:15 PM Santiago meeting (2026-09-06T03:15:00Z) MUST be blocked by a Sept 5 all-day OOF!
    const sep5Oof: CalendarEventModel = {
      ID: 'acct-1::primary::santiago-oof',
      SourceID: 'acct-1::primary',
      AccountID: 'acct-1',
      CalendarID: 'primary',
      ExternalEventID: 'santiago-oof',
      Subject: 'Santiago OOF',
      StartIso: '2026-09-05T00:00:00.000Z',
      EndIso: '2026-09-06T00:00:00.000Z',
      IsAllDay: true,
      IsOrganizer: true,
      Attendees: [],
      IsCancelled: false,
      ShowAs: 'oof',
      ResponseStatus: 'Accepted',
      ColorSlot: 'brand',
      ProviderLabel: 'Outlook',
    };
    const lateEval = DetectEventConflicts(
      {
        StartIso: '2026-09-06T03:15:00.000Z',
        EndIso: '2026-09-06T03:45:00.000Z',
        TimeZone: 'America/Santiago',
      },
      [sep5Oof],
    );
    expect(lateEval.HasBlockingConflict).toBe(true);

    // HIGH 4 perf check: 250 all-day events annotated with IANA TimeZone must finish in well under 150ms (was ~5800ms before precompute+cache!)
    const bulk: CalendarEventModel[] = Array.from({ length: 250 }, (_, idx) => {
      const day = String((idx % 28) + 1).padStart(2, '0');
      const nextDay = String(((idx % 28) + 2)).padStart(2, '0');
      return {
        ...sep5Oof,
        ID: `acct-1::primary::bulk-${idx}`,
        ExternalEventID: `bulk-${idx}`,
        StartIso: `2027-01-${day}T00:00:00.000Z`,
        EndIso: `2027-01-${nextDay}T00:00:00.000Z`,
      };
    });
    const t0 = performance.now();
    const annotated = AnnotateEventsWithConflicts(bulk, undefined, 'America/Los_Angeles');
    const elapsedMs = performance.now() - t0;
    expect(annotated).toHaveLength(250);
    expect(elapsedMs).toBeLessThan(150);
  });
});
