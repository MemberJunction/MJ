import { describe, expect, it } from 'vitest';
import {
  AnnotateEventsWithConflicts,
  BuildAgendaDayGroups,
  CalendarIdsEqual,
  CalendarPlacementEngine,
  ComputeCurrentTimePercent,
  ComputeMiniMonthGrid,
  ComputeMyDaySummary,
  ComputeSuggestedTimeSlots,
  CreateIcfCalendarFixtureEvents,
  CreateIcfCalendarFixtureSources,
  DetectEventConflicts,
  FormatCalendarDateKey,
  LayoutTimedEventsForDay,
  NormalizeCalendarSubjectForSelfMatch,
  RecordItemToCalendarEventModel,
  ResolveCalendarEventCardDensity,
  ResolveCalendarFeatureVisibility,
  ValidateSafeMeetingJoinUrl,
  type CalendarDatasetSchemaLike,
} from '../index.js';

describe('@memberjunction/calendar-core L0 engines', () => {
  it('CalendarPlacementEngine resolves fields, packs multi-day span lanes, and computes DST-safe reschedule patches', () => {
    const schema: CalendarDatasetSchemaLike = {
      Name: 'Events',
      TitleField: 'Title',
      Fields: [
        { Name: 'ID', DataType: 'uuid', IsKey: true },
        { Name: 'Title', DataType: 'string' },
        { Name: 'StartDate', DataType: 'date', IsDateOnly: true },
        { Name: 'EndDate', DataType: 'date', IsDateOnly: true },
      ],
    };
    const fields = CalendarPlacementEngine.ResolveFields(schema, 'StartDate', 'EndDate');
    expect(fields.Start).toEqual({ Name: 'StartDate', DateOnly: true });
    expect(fields.End).toEqual({ Name: 'EndDate', DateOnly: true });

    const records = [
      { ID: '1', Title: 'Board Retreat', StartDate: '2026-03-02', EndDate: '2026-03-04' },
      { ID: '2', Title: 'Launch', StartDate: '2026-03-02', EndDate: '2026-03-02' },
      { ID: '3', Title: 'Overflow A', StartDate: '2026-03-02', EndDate: '2026-03-02' },
    ];
    const items = CalendarPlacementEngine.BuildItems(records, fields.Start, fields.End);
    expect(items).toHaveLength(3);

    const week = CalendarPlacementEngine.GetVisibleDays('week', new Date(2026, 2, 2));
    const packed = CalendarPlacementEngine.PackWeekSpanLanes(items, week, 2);
    expect(packed.VisibleSegments).toHaveLength(2);
    expect(packed.VisibleSegments[0]?.SpanCols).toBe(3);

    const patch = CalendarPlacementEngine.ComputeRescheduledDatePatch(items[0]!, new Date(2026, 2, 5), fields.Start!, fields.End);
    expect(patch['StartDate']).toBe('2026-03-05');
    expect(patch['EndDate']).toBe('2026-03-07');

    const adapted = RecordItemToCalendarEventModel(items[0]!, { EventKey: '1', Title: 'Board Retreat', Category: 'Exec' });
    expect(adapted.IsAllDay).toBe(true);
    expect(adapted.Subject).toBe('Board Retreat');
    expect(adapted.StartIso).toBe('2026-03-02T00:00:00.000Z');
  });

  it('computes side-by-side overlap layout, conflicts, free-slot suggestions, capabilities, and My Day summary', () => {
    const anchor = new Date(2026, 11, 15, 10, 15, 0);
    const sources = CreateIcfCalendarFixtureSources();
    const todayKey = FormatCalendarDateKey(anchor);
    const events = AnnotateEventsWithConflicts(CreateIcfCalendarFixtureEvents(todayKey));

    const positioned = LayoutTimedEventsForDay(events, todayKey, 7, 19);
    expect(positioned.length).toBeGreaterThan(0);

    const nowPct = ComputeCurrentTimePercent(todayKey, anchor, 7, 19);
    expect(nowPct).not.toBeNull();
    expect(nowPct!).toBeGreaterThan(20);

    const mini = ComputeMiniMonthGrid(todayKey, todayKey, todayKey, events);
    expect(mini).toHaveLength(42);

    const agenda = BuildAgendaDayGroups(events, todayKey, 7, todayKey);
    expect(agenda.length).toBeGreaterThan(0);

    const myDay = ComputeMyDaySummary(events, todayKey, anchor);
    expect(myDay.TotalTodayCount).toBeGreaterThan(0);

    const evalRes = DetectEventConflicts(
      { StartIso: events[0]!.StartIso, EndIso: events[0]!.EndIso },
      events,
    );
    expect(evalRes.HasBlockingConflict).toBe(true);

    const windowStart = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate(), 8, 0, 0);
    const windowEnd = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate(), 18, 0, 0);
    const slots = ComputeSuggestedTimeSlots({
      WindowStartIso: windowStart.toISOString(),
      WindowEndIso: windowEnd.toISOString(),
      DurationMinutes: 30,
      BusyIntervals: events.map((e) => ({
        StartIso: e.StartIso,
        EndIso: e.EndIso,
        Status: e.ShowAs,
        SourceID: e.SourceID,
        SourceLabel: e.ProviderLabel,
        Subject: e.Subject,
        EventID: e.ID,
      })),
    });
    expect(Array.isArray(slots)).toBe(true);
    expect(slots.length).toBeGreaterThan(0);

    const vis = ResolveCalendarFeatureVisibility(sources[0], events[0]);
    expect(vis.CanCreateEvent).toBe(true);
    expect(CalendarIdsEqual('ABC-123', 'abc-123')).toBe(true);
    expect(ValidateSafeMeetingJoinUrl('https://teams.microsoft.com/l/meetup-join/123')).toBeDefined();
    expect(ValidateSafeMeetingJoinUrl('javascript:alert(1)')).toBeUndefined();
  });

  it('resolves adaptive calendar card density for <=40m short, 41-59m compact, >=60m standard, and grid-clamped events', () => {
    expect(ResolveCalendarEventCardDensity(15)).toBe('short');
    expect(ResolveCalendarEventCardDensity(30)).toBe('short');
    expect(ResolveCalendarEventCardDensity(40)).toBe('short');
    expect(ResolveCalendarEventCardDensity(41)).toBe('compact');
    expect(ResolveCalendarEventCardDensity(45)).toBe('compact');
    expect(ResolveCalendarEventCardDensity(59)).toBe('compact');
    expect(ResolveCalendarEventCardDensity(60)).toBe('standard');
    expect(ResolveCalendarEventCardDensity(90)).toBe('standard');

    const baseDate = new Date(2026, 9, 15, 0, 0, 0, 0);
    const dayKey = FormatCalendarDateKey(baseDate);
    const mkIso = (h: number, m: number) => new Date(2026, 9, 15, h, m, 0, 0).toISOString();
    const baseEvent = { ...CreateIcfCalendarFixtureEvents(dayKey)[0]!, IsAllDay: false, IsCancelled: false };
    const events = [
      { ...baseEvent, ID: 'ev-30', ExternalEventID: 'ev-30', Subject: 'Quick 30m Standup', StartIso: mkIso(9, 0), EndIso: mkIso(9, 30) },
      { ...baseEvent, ID: 'ev-45', ExternalEventID: 'ev-45', Subject: '45m Product Review', StartIso: mkIso(10, 0), EndIso: mkIso(10, 45) },
      { ...baseEvent, ID: 'ev-60', ExternalEventID: 'ev-60', Subject: '60m Architecture Sync', StartIso: mkIso(11, 0), EndIso: mkIso(12, 0) },
      { ...baseEvent, ID: 'ev-clamped', ExternalEventID: 'ev-clamped', Subject: 'Late 60m Clamped to 30m', StartIso: mkIso(18, 30), EndIso: mkIso(19, 30) },
    ];
    const laidOut = LayoutTimedEventsForDay(events, dayKey, 7, 19);
    const byId = new Map(laidOut.map((item) => [item.Event.ID, item]));
    expect(byId.get('ev-30')?.CardDensity).toBe('short');
    expect(byId.get('ev-45')?.CardDensity).toBe('compact');
    expect(byId.get('ev-60')?.CardDensity).toBe('standard');
    expect(byId.get('ev-clamped')?.CardDensity).toBe('short');
  });

  it('deduplicates self-conflict by iCalUId (including rescheduled non-recurring update), ExternalEventID, and normalized subject + start/end', () => {
    const base = CreateIcfCalendarFixtureEvents('2026-10-15')[0]!;
    const setupCall: CalendarEventModel = {
      ...base,
      ID: 'acct-outlook::primary::evt-setup-1',
      AccountID: 'acct-outlook',
      SourceID: 'acct-outlook::primary',
      ExternalEventID: 'evt-setup-1',
      SeriesID: null,
      ICalUID: 'uid-setup-call@company.example',
      Subject: 'Chief of Staff and MJ Inbox - First Testing Group - Setup Call',
      StartIso: '2026-10-15T14:00:00.000Z',
      EndIso: '2026-10-15T15:00:00.000Z',
      IsAllDay: false,
      IsPrivate: false,
      ShowAs: 'busy',
      ResponseStatus: 'Accepted',
    };
    const otherMeeting: CalendarEventModel = {
      ...setupCall,
      ID: 'acct-outlook::primary::evt-other-2',
      ExternalEventID: 'evt-other-2',
      ICalUID: 'uid-other@company.example',
      Subject: 'Customer Advisory Sync',
      StartIso: '2026-10-15T14:30:00.000Z',
      EndIso: '2026-10-15T15:30:00.000Z',
    };
    const privateMasked: CalendarEventModel = {
      ...setupCall,
      ID: 'acct-outlook::primary::evt-priv-3',
      ExternalEventID: 'evt-priv-3',
      ICalUID: null,
      Subject: 'Private',
      IsPrivate: true,
    };

    // 1. Subject normalization strips prefixes cleanly and ignores masked placeholders
    expect(
      NormalizeCalendarSubjectForSelfMatch('Updated invitation: Accepted:  Chief of Staff  Setup Call '),
    ).toBe('chief of staff setup call');
    expect(NormalizeCalendarSubjectForSelfMatch('Busy')).toBe('');
    expect(NormalizeCalendarSubjectForSelfMatch('Private')).toBe('');
    expect(NormalizeCalendarSubjectForSelfMatch('(No Subject)')).toBe('');

    // 2. Rescheduled non-recurring invite update with same ICalUID (14:00-15:00 -> 14:30-15:30) does NOT self-conflict
    const updateEval = DetectEventConflicts(
      {
        StartIso: '2026-10-15T14:30:00.000Z',
        EndIso: '2026-10-15T15:30:00.000Z',
        ExcludeICalUID: 'UID-SETUP-CALL@company.example',
      },
      [setupCall, otherMeeting],
    );
    expect(updateEval.Conflicts.map((c) => c.Subject)).toEqual(['Customer Advisory Sync']);

    // 3. Distinct occurrences of a recurring series (SeriesID set) sharing ICalUID do NOT suppress each other when start differs
    const seriesOccurrence: CalendarEventModel = {
      ...setupCall,
      SeriesID: 'series-master-1',
    };
    const seriesEval = DetectEventConflicts(
      {
        StartIso: '2026-10-15T14:30:00.000Z',
        EndIso: '2026-10-15T15:30:00.000Z',
        ExcludeICalUID: 'uid-setup-call@company.example',
        ExcludeOccurrenceStartIso: '2026-10-15T14:30:00.000Z',
      },
      [seriesOccurrence],
    );
    expect(seriesEval.HasBlockingConflict).toBe(true);

    // 4. Fallback subject + exact start/end exclusion when provider IDs and ICalUID are absent or mismatched across calendars
    const subjectFallbackEval = DetectEventConflicts(
      {
        StartIso: '2026-10-15T14:00:00.000Z',
        EndIso: '2026-10-15T15:00:00.000Z',
        ExcludeSubject: 'Updated invitation: Chief of Staff and MJ Inbox - First Testing Group - Setup Call',
      },
      [setupCall, otherMeeting, privateMasked],
    );
    expect(subjectFallbackEval.Conflicts.map((c) => c.EventID)).toEqual([
      'acct-outlook::primary::evt-other-2',
      'acct-outlook::primary::evt-priv-3',
    ]);

    // 5. Same subject at a DIFFERENT window (partial overlap) is NOT falsely excluded by subject fallback
    const shiftedWindowEval = DetectEventConflicts(
      {
        StartIso: '2026-10-15T14:30:00.000Z',
        EndIso: '2026-10-15T15:30:00.000Z',
        ExcludeSubject: 'Chief of Staff and MJ Inbox - First Testing Group - Setup Call',
      },
      [setupCall],
    );
    expect(shiftedWindowEval.HasBlockingConflict).toBe(true);

    // 6. Two provably distinct meetings on the same account with identical subject+time but different non-empty ICalUIDs DO conflict
    const existingInterview: CalendarEventModel = {
      ...setupCall,
      ID: 'acct-outlook::primary::evt-interview-a',
      ExternalEventID: 'evt-interview-a',
      ICalUID: 'uid-interview-candidate-a@company.example',
      Subject: 'Interview',
      StartIso: '2026-10-15T10:00:00.000Z',
      EndIso: '2026-10-15T10:30:00.000Z',
    };
    const distinctInterviewEval = DetectEventConflicts(
      {
        StartIso: '2026-10-15T10:00:00.000Z',
        EndIso: '2026-10-15T10:30:00.000Z',
        ExcludeAccountID: 'acct-outlook',
        ExcludeICalUID: 'uid-interview-candidate-b@company.example',
        ExcludeSubject: 'Interview',
      },
      [existingInterview],
    );
    expect(distinctInterviewEval.HasBlockingConflict).toBe(true);
    expect(distinctInterviewEval.Conflicts.map((c) => c.Subject)).toEqual(['Interview']);
  });
});
