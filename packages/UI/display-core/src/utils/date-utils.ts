/**
 * Pure DST-safe date arithmetic, ISO calendar helpers, and date-bucketing utilities.
 * Zero MJ runtime, zero framework, zero DOM dependencies.
 */

import type { DisplayFieldValue } from '../types/dataset-schema.js';
import type { ChartDateBucket } from '../types/display-config.js';

/** Milliseconds in a standard 24-hour calendar day. */
export const MS_PER_DAY = 86_400_000; // Time invariant: 24 * 60 * 60 * 1000 ms
/** Days in a standard calendar week. */
export const DAYS_IN_WEEK = 7; // Calendar invariant: 7 days per week
/** Months per calendar quarter. */
const MONTHS_PER_QUARTER = 3; // Calendar invariant: 3 months per quarter
/** Pattern matching bare ISO calendar date strings without time (`YYYY-MM-DD`). */
export const BARE_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_YEAR_PATTERN = /^(\d{4})$/;
const ISO_QUARTER_PATTERN = /^(\d{4})-Q([1-4])$/i;
const ISO_MONTH_PATTERN = /^(\d{4})-(\d{2})$/;
const ISO_WEEK_PATTERN = /^(\d{4})-W(\d{2})$/i;

/** Half-open date or ISO-8601 instant range `[StartDate, EndExclusiveDate)`. */
export interface DateBucketRange {
  StartDate: string;
  EndExclusiveDate: string;
}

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
  return Math.round((toUtc - fromUtc) / MS_PER_DAY);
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
  return AddDays(date, -((date.getDay() + (DAYS_IN_WEEK - 1)) % DAYS_IN_WEEK));
}

/** Numeric key unique to a local calendar day (`YYYYMMDD`). */
export function DayKey(date: Date): number {
  return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
}

/**
 * Parses a field value into a `Date`. Date-only values use UTC calendar components
 * converted to local midnight so the calendar day never shifts across timezones.
 */
export function ToCalendarDate(value: DisplayFieldValue, dateOnly: boolean): Date | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (dateOnly && BARE_DATE_PATTERN.test(trimmed)) {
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
  const shifted = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + steps,
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
    date.getMilliseconds(),
  );
  if (date.getFullYear() >= 0 && date.getFullYear() < 100) {
    shifted.setFullYear(date.getFullYear());
  }
  return shifted;
}

/** Guards shifted `[start, end]` intervals against DST spring-forward gap inversions. */
export function ClampShiftedIntervalEnd(
  origStart: Date,
  origEnd: Date,
  newStart: Date,
  newEnd: Date,
  endDateOnly: boolean,
): Date {
  const origDurationMs = origEnd.getTime() - origStart.getTime();
  if (origDurationMs <= 0) return newEnd;
  if (endDateOnly) {
    return newEnd.getTime() < newStart.getTime()
      ? StartOfDay(new Date(newStart.getTime() + origDurationMs))
      : newEnd;
  }
  return newEnd.getTime() <= newStart.getTime()
    ? new Date(newStart.getTime() + origDurationMs)
    : newEnd;
}

/** Formats a rescheduled `Date` as `YYYY-MM-DD` (date-only) or ISO-8601 UTC (timestamp). */
export function FormatRescheduledDateValue(date: Date, dateOnly: boolean): string {
  return dateOnly ? FormatIsoDateLocal(date) : date.toISOString();
}

/** Formats a raw temporal value into its canonical date-bucket label. */
export function FormatDateBucket(
  raw: DisplayFieldValue,
  bucket: ChartDateBucket,
  dateOnly: boolean = true,
  blankLabel: string = '(Blank)',
): string {
  if (raw === null || raw === undefined || raw === '') return blankLabel;
  if (typeof raw === 'string' && raw.trim().length === 0) return blankLabel;
  const date = raw instanceof Date ? raw : new Date(String(raw));
  if (Number.isNaN(date.getTime())) return String(raw).trim() || blankLabel;

  const year = dateOnly ? date.getUTCFullYear() : date.getFullYear();
  const monthIndex = dateOnly ? date.getUTCMonth() : date.getMonth();
  const day = dateOnly ? date.getUTCDate() : date.getDate();

  switch (bucket) {
    case 'year':
      return String(year);
    case 'quarter':
      return `${year}-Q${Math.floor(monthIndex / MONTHS_PER_QUARTER) + 1}`;
    case 'month':
      return `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
    case 'week': {
      const utcDate = new Date(Date.UTC(year, monthIndex, day));
      const dayOffset = (utcDate.getUTCDay() + 6) % DAYS_IN_WEEK;
      utcDate.setUTCDate(utcDate.getUTCDate() - dayOffset);
      return FormatIsoDateUtc(utcDate);
    }
    case 'day':
      return `${String(year).padStart(4, '0')}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
}

/** Parses a date-bucket label into a half-open `[StartDate, EndExclusiveDate)` range. */
export function BuildDateBucketRange(
  bucketLabel: string,
  bucket: ChartDateBucket,
  dateOnly: boolean = true,
): DateBucketRange | null {
  const trimmed = bucketLabel.trim();
  if (!trimmed || trimmed === '(Blank)') return null;
  const range = parseCalendarBucket(trimmed, bucket);
  if (!range) return null;
  if (!dateOnly) {
    return {
      StartDate: toLocalMidnightIso(range.StartDate),
      EndExclusiveDate: toLocalMidnightIso(range.EndExclusiveDate),
    };
  }
  return range;
}

function makeStrictUtcDate(year: number, month1: number, day: number): Date | null {
  if (!Number.isInteger(year) || month1 < 1 || month1 > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month1 - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month1 - 1 && d.getUTCDate() === day ? d : null;
}

function toLocalMidnightIso(isoDate: string): string {
  const parts = isoDate.split('-');
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  return new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();
}

function parseCalendarBucket(trimmed: string, bucket: ChartDateBucket): DateBucketRange | null {
  if (bucket === 'year') {
    const m = ISO_YEAR_PATTERN.exec(trimmed);
    if (!m) return null;
    const y = Number(m[1]);
    return { StartDate: `${String(y).padStart(4, '0')}-01-01`, EndExclusiveDate: `${String(y + 1).padStart(4, '0')}-01-01` };
  }
  if (bucket === 'quarter') {
    const m = ISO_QUARTER_PATTERN.exec(trimmed);
    if (!m) return null;
    const y = Number(m[1]);
    const q = Number(m[2]);
    const startMonth = (q - 1) * MONTHS_PER_QUARTER + 1;
    const endYear = q === 4 ? y + 1 : y;
    const endMonth = q === 4 ? 1 : startMonth + MONTHS_PER_QUARTER;
    return {
      StartDate: `${String(y).padStart(4, '0')}-${String(startMonth).padStart(2, '0')}-01`,
      EndExclusiveDate: `${String(endYear).padStart(4, '0')}-${String(endMonth).padStart(2, '0')}-01`,
    };
  }
  if (bucket === 'month') {
    const m = ISO_MONTH_PATTERN.exec(trimmed);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    if (mo < 1 || mo > 12) return null;
    const endYear = mo === 12 ? y + 1 : y;
    const endMonth = mo === 12 ? 1 : mo + 1;
    return {
      StartDate: `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-01`,
      EndExclusiveDate: `${String(endYear).padStart(4, '0')}-${String(endMonth).padStart(2, '0')}-01`,
    };
  }
  if (bucket === 'day') {
    if (!BARE_DATE_PATTERN.test(trimmed)) return null;
    const parts = trimmed.split('-');
    const start = makeStrictUtcDate(Number(parts[0]), Number(parts[1]), Number(parts[2]));
    if (!start) return null;
    const end = new Date(start.getTime());
    end.setUTCDate(end.getUTCDate() + 1);
    return { StartDate: FormatIsoDateUtc(start), EndExclusiveDate: FormatIsoDateUtc(end) };
  }
  // week
  if (BARE_DATE_PATTERN.test(trimmed)) {
    const parts = trimmed.split('-');
    const start = makeStrictUtcDate(Number(parts[0]), Number(parts[1]), Number(parts[2]));
    if (!start) return null;
    const end = new Date(start.getTime());
    end.setUTCDate(end.getUTCDate() + DAYS_IN_WEEK);
    return { StartDate: FormatIsoDateUtc(start), EndExclusiveDate: FormatIsoDateUtc(end) };
  }
  const wm = ISO_WEEK_PATTERN.exec(trimmed);
  if (!wm) return null;
  const isoYear = Number(wm[1]);
  const isoWeek = Number(wm[2]);
  if (isoWeek < 1 || isoWeek > 53) return null;
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const offset = (jan4.getUTCDay() + 6) % DAYS_IN_WEEK;
  const start = new Date(Date.UTC(isoYear, 0, 4 - offset + (isoWeek - 1) * DAYS_IN_WEEK));
  const thu = new Date(start.getTime());
  thu.setUTCDate(thu.getUTCDate() + 3);
  if (thu.getUTCFullYear() !== isoYear) return null;
  const end = new Date(start.getTime());
  end.setUTCDate(end.getUTCDate() + DAYS_IN_WEEK);
  return { StartDate: FormatIsoDateUtc(start), EndExclusiveDate: FormatIsoDateUtc(end) };
}
