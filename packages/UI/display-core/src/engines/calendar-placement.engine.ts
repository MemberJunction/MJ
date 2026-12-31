/**
 * Delegating facade over `@memberjunction/calendar-core` {@link CoreCalendarPlacementEngine}.
 * Zero duplicated calendar span-lane, month-grid, or DST-reschedule math.
 */

import {
  CALENDAR_WEEK_DAYS as CORE_CALENDAR_WEEK_DAYS,
  CalendarPlacementEngine as CoreCalendarPlacementEngine,
  type CalendarField as CoreCalendarField,
  type CalendarItem as CoreCalendarItem,
  type CalendarRecordAgendaDayGroup,
  type CalendarWeekSpanLayout as CoreCalendarWeekSpanLayout,
  type CalendarWeekSpanSegment as CoreCalendarWeekSpanSegment,
} from '@memberjunction/calendar-core';
import type { DisplayRecord, IDatasetSchema } from '../types/dataset-schema.js';
import type { CalendarMode } from '../types/display-config.js';

/** Resolved calendar date field descriptor. */
export type CalendarField = CoreCalendarField;

/** Single placed calendar item. */
export type CalendarItem = CoreCalendarItem<DisplayRecord>;

/** Continuous horizontal span bar inside a 7-day calendar week row. */
export type CalendarWeekSpanSegment = CoreCalendarWeekSpanSegment<DisplayRecord>;

/** Output of {@link CalendarPlacementEngine.PackWeekSpanLanes}. */
export type CalendarWeekSpanLayout = CoreCalendarWeekSpanLayout<DisplayRecord>;

/** Day group inside Agenda mode. */
export type CalendarAgendaDayGroup = CalendarRecordAgendaDayGroup<DisplayRecord>;

/** Monday-first day-of-week labels. */
export const CALENDAR_WEEK_DAYS: readonly string[] = CORE_CALENDAR_WEEK_DAYS;

/** Pure L0 Calendar placement engine delegating 100% of math to `@memberjunction/calendar-core`. */
export class CalendarPlacementEngine {
  public static ResolveFields(
    schema: IDatasetSchema | null | undefined,
    startFieldName?: string,
    endFieldName?: string,
  ): { Start: CalendarField | null; End: CalendarField | null } {
    return CoreCalendarPlacementEngine.ResolveFields(schema, startFieldName, endFieldName);
  }

  public static BuildItems(
    records: readonly DisplayRecord[],
    start: CalendarField | null,
    end: CalendarField | null,
  ): CalendarItem[] {
    return CoreCalendarPlacementEngine.BuildItems<DisplayRecord>(records, start, end);
  }

  public static GetMonthWeeks(anchor: Date): Date[][] {
    return CoreCalendarPlacementEngine.GetMonthWeeks(anchor);
  }

  public static GetVisibleDays(mode: CalendarMode, anchor: Date): Date[] {
    return CoreCalendarPlacementEngine.GetVisibleDays(mode, anchor);
  }

  public static PackWeekSpanLanes(
    items: readonly CalendarItem[],
    weekDays: readonly Date[],
    maxVisibleLanes?: number,
  ): CalendarWeekSpanLayout {
    return CoreCalendarPlacementEngine.PackWeekSpanLanes<DisplayRecord>(items, weekDays, maxVisibleLanes);
  }

  public static GroupItemsForAgenda(items: readonly CalendarItem[], days: readonly Date[]): CalendarAgendaDayGroup[] {
    return CoreCalendarPlacementEngine.GroupItemsForAgenda<DisplayRecord>(items, days);
  }

  public static ComputeRescheduledDatePatch(
    item: CalendarItem,
    targetDay: Date,
    startField: CalendarField,
    endField: CalendarField | null,
  ): Record<string, string> {
    return CoreCalendarPlacementEngine.ComputeRescheduledDatePatch<DisplayRecord>(item, targetDay, startField, endField);
  }

  public static ShiftAnchor(mode: CalendarMode, anchor: Date, step: -1 | 1): Date {
    return CoreCalendarPlacementEngine.ShiftAnchor(mode, anchor, step);
  }
}
