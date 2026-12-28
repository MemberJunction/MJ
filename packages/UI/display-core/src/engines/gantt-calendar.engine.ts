/**
 * Pure L0 Gantt working calendar & holiday engine.
 * Supports configurable working weekdays (0=Sun..6=Sat), holiday date lists (`YYYY-MM-DD`),
 * and deterministic DST-safe working-day arithmetic. Zero external deps.
 */

import { AddDays, FormatIsoDateLocal, StartOfDay, ToCalendarDate } from '../utils/date-utils.js';

/** Default Monday–Friday working week (`[1, 2, 3, 4, 5]`). */
export const DEFAULT_WORKING_DAYS: readonly number[] = [1, 2, 3, 4, 5];

/** Working calendar configuration shared by CPM scheduling and Gantt UI shading. */
export interface GanttWorkingCalendar {
  /** Allowed JS weekday numbers (`0` = Sunday .. `6` = Saturday). Defaults to Mon–Fri. */
  WorkingDays?: readonly number[];
  /** Holiday dates formatted as `YYYY-MM-DD` (excluded from working days). */
  Holidays?: readonly string[];
}

/** Normalized lookup representation of a working calendar. */
interface NormalizedCalendar {
  WorkingDays: ReadonlySet<number>;
  Holidays: ReadonlySet<string>;
}

/** Guard ceiling preventing infinite loops if a calendar defines zero working days. */
const MAX_CALENDAR_SEARCH_DAYS = 3_660; // ~10 years safety bound

function normalizeCalendar(calendar?: GanttWorkingCalendar | null): NormalizedCalendar {
  const days = new Set<number>(
    calendar?.WorkingDays && calendar.WorkingDays.length > 0 ? calendar.WorkingDays : DEFAULT_WORKING_DAYS,
  );
  const holidays = new Set<string>(
    (calendar?.Holidays ?? []).map((h) => h.trim()).filter(Boolean),
  );
  return { WorkingDays: days, Holidays: holidays };
}

/** Returns true when `date` is a working day under `calendar`. */
export function IsWorkingDay(date: Date, calendar?: GanttWorkingCalendar | null): boolean {
  const norm = normalizeCalendar(calendar);
  if (norm.WorkingDays.size === 0) return false;
  if (!norm.WorkingDays.has(date.getDay())) return false;
  return !norm.Holidays.has(FormatIsoDateLocal(date));
}

/** Advances `date` forward until it lands on a working day (returns itself if already working). */
export function NextWorkingDay(date: Date, calendar?: GanttWorkingCalendar | null): Date {
  let cursor = StartOfDay(date);
  for (let i = 0; i < MAX_CALENDAR_SEARCH_DAYS; i++) {
    if (IsWorkingDay(cursor, calendar)) return cursor;
    cursor = AddDays(cursor, 1);
  }
  return StartOfDay(date);
}

/** Moves `date` backward until it lands on a working day (returns itself if already working). */
export function PreviousWorkingDay(date: Date, calendar?: GanttWorkingCalendar | null): Date {
  let cursor = StartOfDay(date);
  for (let i = 0; i < MAX_CALENDAR_SEARCH_DAYS; i++) {
    if (IsWorkingDay(cursor, calendar)) return cursor;
    cursor = AddDays(cursor, -1);
  }
  return StartOfDay(date);
}

/**
 * Adds (or subtracts when negative) `workingDays` working days to `date`.
 * When `workingDays === 0`, snaps forward to the nearest working day on/after `date`.
 */
export function AddWorkingDays(
  date: Date,
  workingDays: number,
  calendar?: GanttWorkingCalendar | null,
): Date {
  const norm = normalizeCalendar(calendar);
  if (norm.WorkingDays.size === 0) return StartOfDay(date);

  const steps = Math.round(workingDays);
  let cursor = StartOfDay(date);
  if (steps === 0) return cursor;

  const direction: 1 | -1 = steps > 0 ? 1 : -1;
  let remaining = Math.abs(steps);
  for (let guard = 0; guard < MAX_CALENDAR_SEARCH_DAYS * 4 && remaining > 0; guard++) {
    cursor = AddDays(cursor, direction);
    if (norm.WorkingDays.has(cursor.getDay()) && !norm.Holidays.has(FormatIsoDateLocal(cursor))) {
      remaining--;
    }
  }
  return cursor;
}

/**
 * Counts working days in the half-open interval `[startDate, endDate)` (signed when `endDate < startDate`).
 */
export function CountWorkingDays(
  startDate: Date,
  endDate: Date,
  calendar?: GanttWorkingCalendar | null,
): number {
  const start = StartOfDay(startDate);
  const end = StartOfDay(endDate);
  if (start.getTime() === end.getTime()) return 0;

  const norm = normalizeCalendar(calendar);
  if (norm.WorkingDays.size === 0) return 0;

  const forward = end.getTime() > start.getTime();
  let cursor = forward ? start : end;
  const limit = forward ? end : start;
  let count = 0;
  for (let guard = 0; guard < MAX_CALENDAR_SEARCH_DAYS * 4 && cursor.getTime() < limit.getTime(); guard++) {
    if (norm.WorkingDays.has(cursor.getDay()) && !norm.Holidays.has(FormatIsoDateLocal(cursor))) {
      count++;
    }
    cursor = AddDays(cursor, 1);
  }
  return forward ? count : -count;
}

/** Helper converting an ISO string or Date to local midnight before working-day operations. */
export function ParseGanttDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : StartOfDay(value);
  return ToCalendarDate(value, true);
}
