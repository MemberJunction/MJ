/**
 * Pure L0 Calendar placement, continuous multi-day span-bar lane packing,
 * Agenda grouping, and DST-safe drag-to-reschedule patch engine.
 */

import type { DisplayRecord, IDatasetSchema } from '../types/dataset-schema.js';
import type { CalendarMode } from '../types/display-config.js';
import {
  AddDays,
  CalendarDayDelta,
  ClampShiftedIntervalEnd,
  DAYS_IN_WEEK,
  DayKey,
  FormatRescheduledDateValue,
  ShiftDatePreservingTime,
  StartOfDay,
  StartOfWeek,
  ToCalendarDate,
} from '../utils/date-utils.js';

const MAX_MONTH_WEEKS = 6; // Calendar invariant: at most 6 week rows span any month
const DEFAULT_MAX_VISIBLE_LANES = 3; // UX density: fits standard month-cell height
const DEFAULT_AGENDA_WINDOW_DAYS = 30; // UX balance: one-month forward agenda horizon

/** Resolved calendar date field descriptor. */
export interface CalendarField {
  Name: string;
  DateOnly: boolean;
}

/** Single placed calendar item. */
export interface CalendarItem {
  Record: DisplayRecord;
  Start: Date;
  FirstDay: Date;
  LastDay: Date;
  AllDay: boolean;
}

/** Continuous horizontal span bar inside a 7-day calendar week row. */
export interface CalendarWeekSpanSegment {
  Item: CalendarItem;
  StartCol: number;
  SpanCols: number;
  LaneIndex: number;
  ContinuesBefore: boolean;
  ContinuesAfter: boolean;
}

/** Output of {@link CalendarPlacementEngine.PackWeekSpanLanes}. */
export interface CalendarWeekSpanLayout {
  VisibleSegments: CalendarWeekSpanSegment[];
  OverflowByDay: Map<number, CalendarItem[]>;
}

/** Day group inside Agenda mode. */
export interface CalendarAgendaDayGroup {
  Day: Date;
  DayKey: number;
  Items: CalendarItem[];
}

/** Monday-first day-of-week labels. */
export const CALENDAR_WEEK_DAYS: readonly string[] = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

/** Pure L0 Calendar placement engine. */
export class CalendarPlacementEngine {
  /** Resolves start/end calendar fields from an {@link IDatasetSchema}. */
  public static ResolveFields(
    schema: IDatasetSchema | null | undefined,
    startFieldName?: string,
    endFieldName?: string,
  ): { Start: CalendarField | null; End: CalendarField | null } {
    const dateFields = (schema?.Fields ?? []).filter(
      (f) => (f.DataType === 'date' || f.DataType === 'datetime') && !f.Name.startsWith('__mj_'),
    );
    const find = (name?: string) => (name ? dateFields.find((f) => f.Name.toLowerCase() === name.toLowerCase()) : undefined);
    const start = find(startFieldName) ?? dateFields[0];
    const end = find(endFieldName);
    return {
      Start: start ? { Name: start.Name, DateOnly: Boolean(start.IsDateOnly || start.DataType === 'date') } : null,
      End: end && end !== start ? { Name: end.Name, DateOnly: Boolean(end.IsDateOnly || end.DataType === 'date') } : null,
    };
  }

  /** Places all records with a valid start date. */
  public static BuildItems(
    records: readonly DisplayRecord[],
    start: CalendarField | null,
    end: CalendarField | null,
  ): CalendarItem[] {
    if (!start) return [];
    const items: CalendarItem[] = [];
    for (const rec of records) {
      const s = ToCalendarDate(rec[start.Name], start.DateOnly);
      if (!s) continue;
      const firstDay = StartOfDay(s);
      const e = end ? ToCalendarDate(rec[end.Name], end.DateOnly) : null;
      let lastDay = firstDay;
      if (end && e && e.getTime() > s.getTime()) {
        lastDay = end.DateOnly ? StartOfDay(e) : StartOfDay(new Date(e.getTime() - 1));
      }
      items.push({ Record: rec, Start: s, FirstDay: firstDay, LastDay: lastDay, AllDay: start.DateOnly });
    }
    return items;
  }

  /** Returns Monday-first week rows covering `anchor`'s month. */
  public static GetMonthWeeks(anchor: Date): Date[][] {
    const year = anchor.getFullYear();
    const month = anchor.getMonth();
    const start = StartOfWeek(new Date(year, month, 1));
    const weeks: Date[][] = [];
    let current = start;
    for (let w = 0; w < MAX_MONTH_WEEKS; w++) {
      const week: Date[] = [];
      for (let d = 0; d < DAYS_IN_WEEK; d++) {
        week.push(StartOfDay(current));
        current = AddDays(current, 1);
      }
      weeks.push(week);
      if (current.getMonth() !== month && current.getDay() === 1) break;
    }
    return weeks;
  }

  /** Returns the visible days for the requested calendar mode. */
  public static GetVisibleDays(mode: CalendarMode, anchor: Date): Date[] {
    if (mode === 'day') return [StartOfDay(anchor)];
    if (mode === 'week') {
      const monday = StartOfWeek(anchor);
      return Array.from({ length: DAYS_IN_WEEK }, (_, i) => AddDays(monday, i));
    }
    if (mode === 'agenda') {
      const start = StartOfDay(anchor);
      return Array.from({ length: DEFAULT_AGENDA_WINDOW_DAYS }, (_, i) => AddDays(start, i));
    }
    return this.GetMonthWeeks(anchor).flat();
  }

  /** Packs multi-day and single-day items into non-overlapping horizontal lanes for a week row. */
  public static PackWeekSpanLanes(
    items: readonly CalendarItem[],
    weekDays: readonly Date[],
    maxVisibleLanes: number = DEFAULT_MAX_VISIBLE_LANES,
  ): CalendarWeekSpanLayout {
    const overflow = new Map<number, CalendarItem[]>();
    for (const d of weekDays) overflow.set(DayKey(d), []);
    if (weekDays.length === 0) return { VisibleSegments: [], OverflowByDay: overflow };

    const firstDay = weekDays[0]!;
    const lastDay = weekDays[weekDays.length - 1]!;
    const weekStart = StartOfDay(firstDay);
    const weekEnd = StartOfDay(lastDay);
    const colMap = new Map<number, number>();
    weekDays.forEach((d, idx) => colMap.set(DayKey(d), idx));

    const candidates = items
      .filter((it) => it.LastDay >= weekStart && it.FirstDay <= weekEnd)
      .map((it) => {
        const cs = it.FirstDay < weekStart ? weekStart : it.FirstDay;
        const ce = it.LastDay > weekEnd ? weekEnd : it.LastDay;
        const startCol = colMap.get(DayKey(cs)) ?? 0;
        const endCol = colMap.get(DayKey(ce)) ?? weekDays.length - 1;
        return { Item: it, StartCol: startCol, EndCol: endCol, SpanCols: endCol - startCol + 1, ContinuesBefore: it.FirstDay < weekStart, ContinuesAfter: it.LastDay > weekEnd };
      })
      .sort((a, b) => a.StartCol - b.StartCol || b.SpanCols - a.SpanCols || a.Item.Start.getTime() - b.Item.Start.getTime());

    const lanes: boolean[][] = [];
    const visible: CalendarWeekSpanSegment[] = [];
    for (const seg of candidates) {
      let laneIdx = -1;
      for (let l = 0; l < maxVisibleLanes; l++) {
        let row = lanes[l];
        if (!row) { row = Array<boolean>(weekDays.length).fill(false); lanes[l] = row; }
        let free = true;
        for (let c = seg.StartCol; c <= seg.EndCol; c++) if (row[c]) { free = false; break; }
        if (free) {
          for (let c = seg.StartCol; c <= seg.EndCol; c++) row[c] = true;
          laneIdx = l;
          break;
        }
      }
      if (laneIdx >= 0) {
        visible.push({ Item: seg.Item, StartCol: seg.StartCol, SpanCols: seg.SpanCols, LaneIndex: laneIdx, ContinuesBefore: seg.ContinuesBefore, ContinuesAfter: seg.ContinuesAfter });
      } else {
        for (let c = seg.StartCol; c <= seg.EndCol; c++) {
          const day = weekDays[c];
          if (day) overflow.get(DayKey(day))?.push(seg.Item);
        }
      }
    }
    return { VisibleSegments: visible, OverflowByDay: overflow };
  }

  /** Groups items chronologically by day for Agenda mode, omitting empty days. */
  public static GroupItemsForAgenda(items: readonly CalendarItem[], days: readonly Date[]): CalendarAgendaDayGroup[] {
    const byDay = new Map<number, CalendarItem[]>(days.map((d) => [DayKey(d), []]));
    if (days.length > 0) {
      const rangeFirst = days[0]!;
      const rangeLast = days[days.length - 1]!;
      for (const it of items) {
        if (it.LastDay < rangeFirst || it.FirstDay > rangeLast) continue;
        const end = it.LastDay < rangeLast ? it.LastDay : rangeLast;
        for (let d = it.FirstDay > rangeFirst ? it.FirstDay : rangeFirst; d <= end; d = AddDays(d, 1)) {
          byDay.get(DayKey(d))?.push(it);
        }
      }
    }
    const groups: CalendarAgendaDayGroup[] = [];
    for (const day of days) {
      const key = DayKey(day);
      const list = byDay.get(key) ?? [];
      if (list.length > 0) {
        list.sort((a, b) => a.Start.getTime() - b.Start.getTime());
        groups.push({ Day: day, DayKey: key, Items: list });
      }
    }
    return groups;
  }

  /** Computes DST-safe field patches when rescheduling a calendar item to `targetDay`. */
  public static ComputeRescheduledDatePatch(
    item: CalendarItem,
    targetDay: Date,
    startField: CalendarField,
    endField: CalendarField | null,
  ): Record<string, string> {
    const delta = CalendarDayDelta(item.FirstDay, StartOfDay(targetDay));
    if (delta === 0) return {};
    const nextStart = ShiftDatePreservingTime(item.Start, delta, startField.DateOnly);
    const patch: Record<string, string> = {
      [startField.Name]: FormatRescheduledDateValue(nextStart, startField.DateOnly),
    };
    if (endField) {
      const origEnd = ToCalendarDate(item.Record[endField.Name], endField.DateOnly);
      if (origEnd) {
        const shiftedEnd = ShiftDatePreservingTime(origEnd, delta, endField.DateOnly);
        const clampedEnd = ClampShiftedIntervalEnd(item.Start, origEnd, nextStart, shiftedEnd, endField.DateOnly);
        patch[endField.Name] = FormatRescheduledDateValue(clampedEnd, endField.DateOnly);
      }
    }
    return patch;
  }

  /** Shifts `anchor` one step back or forward for the given calendar mode. */
  public static ShiftAnchor(mode: CalendarMode, anchor: Date, step: -1 | 1): Date {
    if (mode === 'month') return new Date(anchor.getFullYear(), anchor.getMonth() + step, 1);
    if (mode === 'agenda') return AddDays(anchor, DEFAULT_AGENDA_WINDOW_DAYS * step);
    return AddDays(anchor, mode === 'week' ? DAYS_IN_WEEK * step : step);
  }
}
