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
});
