/**
 * Pure, local-timezone-aware timestamp formatting shared by every MJ Meet surface (embed card,
 * Meet Home, post-call recap). One formatter means one answer: a meeting never shows `9:00 AM` on
 * one card and `3:00 PM` on another because one surface silently fell back to UTC.
 *
 * Resolution order for the display zone:
 * 1. An explicit, valid IANA zone passed by the caller (e.g. the meeting's own `TimeZone`).
 * 2. The viewer's local zone (`Intl.DateTimeFormat().resolvedOptions().timeZone`).
 *
 * Never falls back to `'UTC'` unless the runtime itself reports UTC as the local zone.
 */

import { IsValidIanaTimeZone } from './meeting-schedule-draft';

/** Granularity presets for {@link FormatMeetingTimestamp}. */
export type MeetingTimestampStyle =
  /** `Dec 15, 9:00 AM` */
  | 'date-time'
  /** `Mon, Dec 15, 2026, 9:00 AM` */
  | 'full'
  /** `Dec 15, 2026` */
  | 'date'
  /** `9:00 AM` */
  | 'time';

/** Options for {@link FormatMeetingTimestamp}. */
export interface MeetingTimestampFormatOptions {
  /** IANA zone to render in. Omitted / blank / invalid → the viewer's local zone. */
  TimeZone?: string | null;
  /** Output granularity (default `'date-time'`). */
  Style?: MeetingTimestampStyle;
  /** BCP-47 locale (default `'en-US'` so output is deterministic across test hosts). */
  Locale?: string;
  /** Append the short zone name (e.g. `CST`) — useful when the zone is not the viewer's own. */
  IncludeZoneName?: boolean;
}

/** Default locale for meeting timestamps — keeps output stable across hosts and test runners. */
const DEFAULT_MEETING_LOCALE = 'en-US';

/**
 * Resolves the zone a meeting timestamp should be displayed in: the requested zone when it is a
 * valid IANA identifier, otherwise the viewer's local zone. Returns `undefined` only when the
 * runtime cannot report a local zone, in which case `Intl` itself uses the host default.
 */
export function ResolveMeetingDisplayTimeZone(timeZone?: string | null): string | undefined {
  const trimmed = (timeZone ?? '').trim();
  if (trimmed && IsValidIanaTimeZone(trimmed)) {
    return trimmed;
  }
  return GetLocalTimeZone();
}

/** The viewer's local IANA zone, or `undefined` when the runtime cannot report one. */
export function GetLocalTimeZone(): string | undefined {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return resolved && resolved.trim() ? resolved : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Parses a `Date | string | null` into a valid `Date`, or `null` for missing / unparseable input.
 */
export function ParseMeetingDate(value: Date | string | null | undefined): Date | null {
  if (!value) {
    return null;
  }
  const d = value instanceof Date ? value : new Date(value);
  return Number.isFinite(d.getTime()) ? d : null;
}

/**
 * Formats one meeting timestamp in the resolved display zone.
 *
 * @returns The formatted label, or `''` for a missing / invalid date.
 */
export function FormatMeetingTimestamp(
  date: Date | string | null | undefined,
  options: MeetingTimestampFormatOptions = {},
): string {
  const parsed = ParseMeetingDate(date);
  if (!parsed) {
    return '';
  }
  const formatOptions = buildFormatOptions(options.Style ?? 'date-time', options.IncludeZoneName === true);
  return safeFormat(parsed, options.Locale, ResolveMeetingDisplayTimeZone(options.TimeZone), formatOptions);
}

/**
 * Formats a meeting window: `Dec 15, 9:00 AM – 10:00 AM` when both ends fall on the same calendar
 * day in the display zone, `Dec 15, 9:00 PM – Dec 16, 1:00 AM` otherwise. A missing end renders the
 * start alone.
 *
 * @returns The formatted range, or `''` when the start is missing / invalid.
 */
export function FormatMeetingRange(
  start: Date | string | null | undefined,
  end: Date | string | null | undefined,
  timeZone?: string | null,
  locale?: string,
): string {
  const startDate = ParseMeetingDate(start);
  if (!startDate) {
    return '';
  }
  const tz = ResolveMeetingDisplayTimeZone(timeZone);
  const startLabel = safeFormat(startDate, locale, tz, buildFormatOptions('date-time', false));
  const endDate = ParseMeetingDate(end);
  if (!endDate) {
    return startLabel;
  }
  const sameDay = calendarDayKey(startDate, tz, locale) === calendarDayKey(endDate, tz, locale);
  const endLabel = safeFormat(endDate, locale, tz, buildFormatOptions(sameDay ? 'time' : 'date-time', false));
  return `${startLabel} – ${endLabel}`;
}

/**
 * Formats an elapsed duration as `MM:SS` (or `H:MM:SS` past one hour) for live call timers and
 * recap chapter offsets. Negative / non-finite input renders `00:00`.
 */
export function FormatMeetingElapsed(totalMs: number): string {
  const safeSeconds = Number.isFinite(totalMs) && totalMs > 0 ? Math.floor(totalMs / MS_PER_SECOND) : 0;
  const hours = Math.floor(safeSeconds / SECONDS_PER_HOUR);
  const minutes = Math.floor((safeSeconds % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
  const seconds = safeSeconds % SECONDS_PER_MINUTE;
  const mmss = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return hours > 0 ? `${hours}:${mmss}` : mmss;
}

/** Milliseconds per second (unit conversion). */
const MS_PER_SECOND = 1000;
/** Seconds per minute (unit conversion). */
const SECONDS_PER_MINUTE = 60;
/** Seconds per hour (unit conversion). */
const SECONDS_PER_HOUR = 3600;

function buildFormatOptions(style: MeetingTimestampStyle, includeZoneName: boolean): Intl.DateTimeFormatOptions {
  const zone: Intl.DateTimeFormatOptions = includeZoneName ? { timeZoneName: 'short' } : {};
  switch (style) {
    case 'full':
      return { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', ...zone };
    case 'date':
      return { month: 'short', day: 'numeric', year: 'numeric' };
    case 'time':
      return { hour: 'numeric', minute: '2-digit', ...zone };
    case 'date-time':
    default:
      return { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...zone };
  }
}

function safeFormat(
  date: Date,
  locale: string | undefined,
  timeZone: string | undefined,
  options: Intl.DateTimeFormatOptions,
): string {
  try {
    return new Intl.DateTimeFormat(locale ?? DEFAULT_MEETING_LOCALE, { ...options, timeZone }).format(date);
  } catch {
    return date.toISOString();
  }
}

function calendarDayKey(date: Date, timeZone: string | undefined, locale: string | undefined): string {
  return safeFormat(date, locale, timeZone, { year: 'numeric', month: '2-digit', day: '2-digit' });
}
