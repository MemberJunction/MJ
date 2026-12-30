/**
 * Pure DST-safe date arithmetic and ISO calendar formatting utilities.
 * Zero framework, zero DOM, zero MJ runtime dependencies.
 */

import type { CalendarFieldValue } from '../types/calendar-models.js';

/** Milliseconds in a standard 24-hour calendar day. */
export const CALENDAR_MS_PER_DAY = 86_400_000; // Time invariant: 24 * 60 * 60 * 1000 ms
/** Days in a standard calendar week. */
export const CALENDAR_DAYS_IN_WEEK = 7; // Calendar invariant: 7 days per week
/** Pattern matching bare ISO calendar date strings without time (`YYYY-MM-DD`). */
export const CALENDAR_BARE_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Local midnight of `date`'s calendar day. */
export function StartOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Moves `date`'s local calendar day by `days`, returning local midnight (DST-safe). */
export function AddDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** Computes exact integer calendar-day delta (`toDay - fromDay`) independent of DST transitions. */
export function CalendarDayDelta(fromDay: Date, toDay: Date): number {
  const fromUtc = Date.UTC(fromDay.getFullYear(), fromDay.getMonth(), fromDay.getDate());
  const toUtc = Date.UTC(toDay.getFullYear(), toDay.getMonth(), toDay.getDate());
  return Math.round((toUtc - fromUtc) / CALENDAR_MS_PER_DAY);
}

/** Formats a `Date` as bare ISO calendar date `YYYY-MM-DD` (local calendar components). */
export function FormatIsoDateLocal(date: Date): string {
  const y = String(date.getFullYear()).padStart(4, '0');
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Formats a `Date` as bare ISO calendar date `YYYY-MM-DD` (UTC calendar components). */
export function FormatIsoDateUtc(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Returns local midnight of the Monday starting `date`'s ISO week. */
export function StartOfWeek(date: Date): Date {
  return AddDays(date, -((date.getDay() + (CALENDAR_DAYS_IN_WEEK - 1)) % CALENDAR_DAYS_IN_WEEK));
}

/** Numeric key unique to a local calendar day (`YYYYMMDD`). */
export function DayKey(date: Date): number {
  return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
}

/**
 * Parses a record field value into a `Date`. Date-only values use UTC calendar components
 * converted to local midnight so the calendar day never shifts across timezones.
 */
export function ToCalendarDate(value: CalendarFieldValue, dateOnly: boolean): Date | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (dateOnly && CALENDAR_BARE_DATE_PATTERN.test(trimmed)) {
      const parts = trimmed.split('-');
      const y = Number(parts[0]);
      const m = Number(parts[1]);
      const d = Number(parts[2]);
      const parsed = new Date(y, m - 1, d);
      if (parsed.getFullYear() === y && parsed.getMonth() === m - 1 && parsed.getDate() === d) {
        return parsed;
      }
      return null;
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) return null;
    return dateOnly ? new Date(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()) : parsed;
  }
  const date = value instanceof Date ? value : typeof value === 'number' ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  return dateOnly ? new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) : new Date(date.getTime());
}

/** Shifts `date` by `deltaDays`, preserving wall-clock time-of-day across DST transitions. */
export function ShiftDatePreservingTime(
  date: Date,
  deltaDays: number,
  dateOnly: boolean,
): Date {
  const steps = Math.round(deltaDays);
  if (dateOnly) return AddDays(date, steps);
  if (steps === 0) return new Date(date.getTime());
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + steps,
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
    date.getMilliseconds(),
  );
}

/** Ensures a shifted interval end never precedes its shifted start across spring-forward DST gaps. */
export function ClampShiftedIntervalEnd(
  origStart: Date,
  origEnd: Date,
  nextStart: Date,
  shiftedEnd: Date,
  dateOnly: boolean,
): Date {
  if (dateOnly) {
    return shiftedEnd.getTime() < nextStart.getTime() ? new Date(nextStart.getTime()) : shiftedEnd;
  }
  const origDuration = origEnd.getTime() - origStart.getTime();
  if (origDuration > 0 && shiftedEnd.getTime() <= nextStart.getTime()) {
    return new Date(nextStart.getTime() + origDuration);
  }
  return shiftedEnd;
}

/** Formats a rescheduled `Date` for persistence back to an entity/display record. */
export function FormatRescheduledDateValue(date: Date, dateOnly: boolean): string {
  return dateOnly ? FormatIsoDateLocal(date) : date.toISOString();
}
