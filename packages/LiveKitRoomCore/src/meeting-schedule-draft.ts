/**
 * Pure TypeScript scheduling draft, validation, slot/timezone helpers, and invite text
 * formatters for MJ Meet (L0 — zero Angular and zero MemberJunction Core dependencies).
 */

import { FormatDialInDisplay, FormatDialInTelUri } from './meeting-dial-in';

/** Allowed meeting access policies matching `MJ: Meetings.AccessPolicy`. */
export type MeetingScheduleAccessPolicy =
  | 'AuthenticatedOnly'
  | 'InvitedOnly'
  | 'Passcode'
  | 'MagicLink'
  | 'Open';

/** Allowed meeting recording policies matching `MJ: Meetings.RecordingPolicy`. */
export type MeetingScheduleRecordingPolicy = 'Off' | 'Allowed' | 'Automatic';

/** Allowed in-meeting chat policies matching `MJ: Meetings.ChatPolicy`. */
export type MeetingScheduleChatPolicy = 'Everyone' | 'HostOnly' | 'Disabled';

/** Allowed screen-share policies matching `MJ: Meetings.ScreenSharePolicy`. */
export type MeetingScheduleScreenSharePolicy = 'Everyone' | 'HostOnly' | 'Disabled';

/** Role assigned to an invited meeting participant in a scheduling draft. */
export type MeetingScheduleInviteeRole = 'Host' | 'CoHost' | 'Attendee' | 'Guest';

/** One invited attendee in a {@link MeetingScheduleDraft}. */
export interface MeetingScheduleInvitee {
  Email: string;
  DisplayName?: string | null;
  Role?: MeetingScheduleInviteeRole;
}

/** Pure L0 draft payload edited by scheduling widgets and validated before persistence. */
export interface MeetingScheduleDraft {
  Title: string;
  Description?: string | null;
  /** ISO-8601 or `YYYY-MM-DDTHH:mm` timestamp representing the planned meeting start. */
  StartAt: string;
  /** Planned duration in minutes (used when `EndAt` is omitted). */
  DurationMinutes: number;
  /** Optional explicit end timestamp overriding `StartAt + DurationMinutes`. */
  EndAt?: string | null;
  /** IANA timezone identifier (e.g. `'UTC'`, `'America/New_York'`). */
  TimeZone: string;
  AccessPolicy: MeetingScheduleAccessPolicy;
  Passcode?: string | null;
  WaitingRoomEnabled: boolean;
  RecordingPolicy: MeetingScheduleRecordingPolicy;
  ChatPolicy?: MeetingScheduleChatPolicy;
  ScreenSharePolicy?: MeetingScheduleScreenSharePolicy;
  AllowPhoneDialIn?: boolean;
  DialInPhoneNumber?: string | null;
  DialInCode?: string | null;
  Invitees: MeetingScheduleInvitee[];
}

/** Single field-level validation error produced by {@link ValidateMeetingScheduleDraft}. */
export interface MeetingScheduleValidationError {
  Field: string;
  Message: string;
}

/** Outcome of {@link ValidateMeetingScheduleDraft}. */
export interface MeetingScheduleValidationResult {
  Valid: boolean;
  Errors: MeetingScheduleValidationError[];
  ResolvedStartUtc: Date | null;
  ResolvedEndUtc: Date | null;
}

/** Input accepted by {@link FormatMeetingInviteText} to render plain-text invite details. */
export interface MeetingInviteTextInput {
  Title: string;
  StartsAt: Date | string;
  EndsAt: Date | string;
  TimeZone?: string | null;
  JoinCode?: string | null;
  JoinUrl?: string | null;
  BaseUrl?: string | null;
  Description?: string | null;
  DialInPhoneNumber?: string | null;
  DialInCode?: string | null;
  Passcode?: string | null;
  HasPasscode?: boolean;
}

/** Standard duration presets surfaced in the scheduler widget UI. */
export const MEETING_DURATION_PRESET_MINUTES: readonly number[] = [15, 30, 45, 60, 90, 120];
/** Default scheduled meeting duration (30 minutes). */
export const DEFAULT_MEETING_DURATION_MINUTES = 30; // Standard half-hour default meeting slot
/** Default slot-rounding interval (30 minutes) for next-available start time suggestions. */
export const DEFAULT_MEETING_SLOT_INTERVAL_MINUTES = 30; // Rounds suggested start times to :00 or :30
/** Minimum permitted meeting duration in minutes. */
export const MIN_MEETING_DURATION_MINUTES = 5; // Shortest practical meeting slot
/** Maximum permitted single meeting duration (24 hours in minutes). */
export const MAX_MEETING_DURATION_MINUTES = 1440; // Caps single scheduled meeting to 24 hours
/** Minimum passcode length required when AccessPolicy is Passcode. */
export const MIN_MEETING_PASSCODE_LENGTH = 4; // Matches MJServer meeting passcode minimum length
/** Maximum meeting title length matching SQL `Meeting.Title nvarchar(255)`. */
export const MAX_MEETING_TITLE_LENGTH = 255; // Matches Meeting.Title column width
/** Milliseconds in one minute for duration arithmetic. */
const MS_PER_MINUTE = 60_000; // Standard 60 * 1000 ms/min conversion

/** Curated IANA timezones offered in scheduling selectors. */
export const COMMON_MEETING_TIMEZONES: readonly string[] = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
];

/** Matches ISO-8601 wall-clock date/time strings without a trailing timezone designator. */
const WALL_CLOCK_DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;
/** Detects an explicit timezone offset suffix (`Z`, `z`, `+HH:MM`, `-HH:MM`, `+HHMM`, `-HHMM`). */
const EXPLICIT_TZ_SUFFIX_PATTERN = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * Checks whether `timeZone` is a valid IANA timezone identifier supported by `Intl.DateTimeFormat`.
 */
export function IsValidIanaTimeZone(timeZone: string | null | undefined): boolean {
  const trimmed = (timeZone ?? '').trim();
  if (!trimmed) {
    return false;
  }
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

/**
 * Rounds `now` up to the next clean slot boundary (default 30-minute boundary).
 */
export function ComputeNextMeetingSlot(
  now: Date = new Date(),
  intervalMinutes: number = DEFAULT_MEETING_SLOT_INTERVAL_MINUTES,
): Date {
  const safeInterval = Math.max(1, Math.floor(intervalMinutes));
  const intervalMs = safeInterval * MS_PER_MINUTE;
  const roundedMs = Math.ceil(now.getTime() / intervalMs) * intervalMs;
  return new Date(roundedMs);
}

/**
 * Computes the end `Date` from `startAt` and `durationMinutes`.
 */
export function ComputeMeetingEndDate(startAt: Date, durationMinutes: number): Date {
  return new Date(startAt.getTime() + durationMinutes * MS_PER_MINUTE);
}

/**
 * Converts a wall-clock date/time string (`YYYY-MM-DDTHH:mm[:ss[.SSS]]`) interpreted in the given
 * IANA `timeZone` into its exact UTC `Date`, using pure `Intl.DateTimeFormat` offset math with
 * two-pass DST transition refinement (zero external dependencies).
 *
 * If `localDateTimeStr` already carries an explicit timezone designator (`Z` or `±HH:MM`), it is
 * parsed directly as that anchored UTC instant. Returns `null` for invalid dates or timezones.
 */
export function LocalDateTimeInTimeZoneToUtc(
  localDateTimeStr: string | null | undefined,
  timeZone: string | null | undefined,
): Date | null {
  const raw = (localDateTimeStr ?? '').trim();
  if (!raw) {
    return null;
  }
  if (EXPLICIT_TZ_SUFFIX_PATTERN.test(raw)) {
    const anchored = new Date(raw);
    return Number.isFinite(anchored.getTime()) ? anchored : null;
  }

  const tz = (timeZone ?? '').trim();
  if (!IsValidIanaTimeZone(tz)) {
    return null;
  }

  const match = raw.match(WALL_CLOCK_DATE_TIME_PATTERN);
  if (!match) {
    const fallback = new Date(raw);
    return Number.isFinite(fallback.getTime()) ? fallback : null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  const millisecond = match[7] ? Number(match[7].padEnd(3, '0')) : 0;

  if (!isValidCalendarComponents(year, month, day, hour, minute, second)) {
    return null;
  }

  const targetWallMs = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  const pass1Offset = computeTimeZoneOffsetMs(targetWallMs, tz);
  if (pass1Offset === null) {
    return null;
  }
  const candidate1 = targetWallMs - pass1Offset;
  const pass2Offset = computeTimeZoneOffsetMs(candidate1, tz);
  const finalUtcMs = targetWallMs - (pass2Offset ?? pass1Offset);
  return new Date(finalUtcMs);
}

/** How a wall-clock time maps onto real instants in a time zone. */
export type MeetingWallClockKind = 'valid' | 'nonexistent' | 'ambiguous' | 'invalid';

/** Result of {@link CheckWallClockInTimeZone}. */
export interface MeetingWallClockCheck {
  /**
   * `valid` = exactly one instant; `nonexistent` = skipped by a spring-forward DST change (e.g. 2:30 AM on the
   * US spring-forward day); `ambiguous` = repeated by a fall-back change (resolved to the EARLIER instant);
   * `invalid` = not a parseable wall-clock time / zone.
   */
  Kind: MeetingWallClockKind;
  /** The UTC instant the wall-clock time resolves to (`null` when `nonexistent` or `invalid`). */
  Utc: Date | null;
  /** What `Utc` reads as in the zone (`YYYY-MM-DDTHH:mm`); differs from the input when `nonexistent`. */
  ResolvedWallClock: string | null;
}

/** One hour in ms: the largest real-world DST shift, the upper bound when probing for a repeated (fall-back) time. */
const DST_PROBE_MS = 60 * MS_PER_MINUTE;
/** 15 minutes in ms: the probe step, fine enough for sub-hour DST shifts such as Lord Howe Island's 30 minutes. */
const DST_PROBE_STEP_MS = 15 * MS_PER_MINUTE;

/**
 * Validates the local → UTC → local round trip of a `YYYY-MM-DDTHH:mm` wall-clock time in an IANA zone, so a form
 * never silently schedules a different wall-clock time than the one picked. A spring-forward gap time is reported as
 * `nonexistent` (no instant); a fall-back overlap time as `ambiguous`, resolved to the earlier occurrence.
 */
export function CheckWallClockInTimeZone(
  localDateTimeStr: string | null | undefined,
  timeZone: string | null | undefined,
): MeetingWallClockCheck {
  const wall = (localDateTimeStr ?? '').trim().slice(0, 16);
  const tz = (timeZone ?? '').trim();
  const utc = LocalDateTimeInTimeZoneToUtc(wall, tz);
  if (!utc || !IsValidIanaTimeZone(tz) || !WALL_CLOCK_DATE_TIME_PATTERN.test(wall)) {
    return { Kind: 'invalid', Utc: null, ResolvedWallClock: null };
  }
  const resolved = FormatDateTimeInTimeZone(utc, tz);
  if (resolved !== wall) {
    return { Kind: 'nonexistent', Utc: null, ResolvedWallClock: resolved };
  }
  return classifyOverlap(utc, wall, tz);
}

/**
 * Detects a fall-back overlap around `utc` by probing every DST step size up to {@link DST_PROBE_MS} in
 * {@link DST_PROBE_STEP_MS} increments — so sub-hour transitions (e.g. `Australia/Lord_Howe`'s 30-minute shift) are
 * caught, not only whole-hour ones. An overlap always resolves deterministically to the EARLIER occurrence.
 */
function classifyOverlap(utc: Date, wall: string, tz: string): MeetingWallClockCheck {
  for (let delta = DST_PROBE_MS; delta >= DST_PROBE_STEP_MS; delta -= DST_PROBE_STEP_MS) {
    const earlier = new Date(utc.getTime() - delta);
    if (FormatDateTimeInTimeZone(earlier, tz) === wall) {
      return { Kind: 'ambiguous', Utc: earlier, ResolvedWallClock: wall };
    }
  }
  for (let delta = DST_PROBE_STEP_MS; delta <= DST_PROBE_MS; delta += DST_PROBE_STEP_MS) {
    const later = new Date(utc.getTime() + delta);
    if (FormatDateTimeInTimeZone(later, tz) === wall) {
      return { Kind: 'ambiguous', Utc: utc, ResolvedWallClock: wall };
    }
  }
  return { Kind: 'valid', Utc: utc, ResolvedWallClock: wall };
}

/** The message shown when a picked start time falls in a spring-forward daylight-saving gap. */
export function DescribeNonexistentWallClock(timeZone: string | null | undefined): string {
  const tz = (timeZone ?? '').trim() || 'this time zone';
  return `That start time does not exist in ${tz} (the clocks skip it for daylight saving). Pick another time.`;
}

function trimEdgeSlashes(value: string, trimLeading: boolean, trimTrailing: boolean): string {
  let start = 0;
  let end = value.length;
  if (trimLeading) {
    while (start < end && value[start] === '/') start++;
  }
  if (trimTrailing) {
    while (end > start && value[end - 1] === '/') end--;
  }
  return value.slice(start, end);
}

/**
 * Resolves the absolute public base URL shared links (`/meet/<code>` join links, `.ics` content, copied links) are
 * built on. A relative deployment base path (`/explorer/`, or none) is anchored to `origin`, so a copied link always
 * works outside the application; an absolute base is used as-is. Returns `null` only when neither is known.
 */
export function ResolveMeetPublicBaseUrl(
  baseUrl: string | null | undefined,
  origin: string | null | undefined,
): string | null {
  const base = (baseUrl ?? '').trim();
  const lower = base.toLowerCase();
  if (lower.startsWith('http://') || lower.startsWith('https://')) {
    return trimEdgeSlashes(base, false, true);
  }
  const cleanOrigin = trimEdgeSlashes((origin ?? '').trim(), false, true);
  const path = trimEdgeSlashes(base, true, true);
  if (!cleanOrigin) {
    return path ? `/${path}` : null;
  }
  return path ? `${cleanOrigin}/${path}` : cleanOrigin;
}

/**
 * Formats an instant `Date` into `YYYY-MM-DDTHH:mm` in the specified IANA `timeZone`
 * for `<input type="datetime-local">`. Falls back to local formatting when `timeZone` is invalid.
 */
export function FormatDateTimeInTimeZone(
  date: Date,
  timeZone: string | null | undefined,
): string {
  if (!Number.isFinite(date.getTime())) {
    return '';
  }
  const tz = (timeZone ?? '').trim();
  if (!IsValidIanaTimeZone(tz)) {
    return FormatDateTimeLocalValue(date, false);
  }
  const parts = extractZonedParts(date, tz);
  if (!parts) {
    return FormatDateTimeLocalValue(date, false);
  }
  const year = String(parts.year).padStart(4, '0');
  const month = String(parts.month).padStart(2, '0');
  const day = String(parts.day).padStart(2, '0');
  const hour = String(parts.hour).padStart(2, '0');
  const minute = String(parts.minute).padStart(2, '0');
  return `${year}-${month}-${day}T${hour}:${minute}`;
}

/**
 * Formats a `Date` into `YYYY-MM-DDTHH:mm` suitable for `<input type="datetime-local">` using UTC
 * when `useUtc` is true or local time otherwise.
 */
export function FormatDateTimeLocalValue(date: Date, useUtc = false): string {
  const year = useUtc ? date.getUTCFullYear() : date.getFullYear();
  const month = String((useUtc ? date.getUTCMonth() : date.getMonth()) + 1).padStart(2, '0');
  const day = String(useUtc ? date.getUTCDate() : date.getDate()).padStart(2, '0');
  const hours = String(useUtc ? date.getUTCHours() : date.getHours()).padStart(2, '0');
  const minutes = String(useUtc ? date.getUTCMinutes() : date.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

/**
 * Creates a sensible default {@link MeetingScheduleDraft} starting at the next 30-minute slot.
 */
export function CreateDefaultMeetingScheduleDraft(
  now: Date = new Date(),
  timeZone?: string,
): MeetingScheduleDraft {
  const slot = ComputeNextMeetingSlot(now, DEFAULT_MEETING_SLOT_INTERVAL_MINUTES);
  const detectedZone =
    timeZone && IsValidIanaTimeZone(timeZone)
      ? timeZone
      : detectRuntimeTimeZone();
  return {
    Title: '',
    Description: '',
    StartAt: slot.toISOString(),
    DurationMinutes: DEFAULT_MEETING_DURATION_MINUTES,
    EndAt: ComputeMeetingEndDate(slot, DEFAULT_MEETING_DURATION_MINUTES).toISOString(),
    TimeZone: detectedZone,
    AccessPolicy: 'AuthenticatedOnly',
    Passcode: '',
    WaitingRoomEnabled: false,
    RecordingPolicy: 'Allowed',
    ChatPolicy: 'Everyone',
    ScreenSharePolicy: 'Everyone',
    AllowPhoneDialIn: false,
    Invitees: [],
  };
}

/**
 * Formats the canonical `/meet/<JoinCode>` URL, optionally prefixed with `baseUrl`.
 */
export function FormatMeetingJoinUrl(
  joinCode: string,
  baseUrl?: string | null,
): string {
  const cleanCode = joinCode.trim();
  const path = `/meet/${encodeURIComponent(cleanCode)}`;
  let cleanBase = (baseUrl ?? '').trim();
  while (cleanBase.endsWith('/')) {
    cleanBase = cleanBase.slice(0, -1);
  }
  return cleanBase ? `${cleanBase}${path}` : path;
}

/**
 * Validates a {@link MeetingScheduleDraft} and resolves its UTC start and end timestamps.
 */
export function ValidateMeetingScheduleDraft(
  draft: MeetingScheduleDraft,
): MeetingScheduleValidationResult {
  const errors: MeetingScheduleValidationError[] = [];
  validateTitle(draft.Title, errors);
  validateTimeZone(draft.TimeZone, errors);
  const { startDate, endDate } = validateScheduleWindow(draft, errors);
  validatePasscode(draft, errors);
  validateInvitees(draft.Invitees, errors);

  return {
    Valid: errors.length === 0,
    Errors: errors,
    ResolvedStartUtc: startDate,
    ResolvedEndUtc: endDate,
  };
}

/**
 * Builds a clean, shareable plain-text meeting invitation block containing the join link,
 * optional one-tap `tel:` dial-in details, and passcode guidance.
 */
export function FormatMeetingInviteText(input: MeetingInviteTextInput): string {
  const lines: string[] = [];
  const title = input.Title.trim() || 'MJ Meet';
  lines.push(title);

  const startDate = parseDateInput(input.StartsAt);
  const endDate = parseDateInput(input.EndsAt);
  const tz = IsValidIanaTimeZone(input.TimeZone) ? input.TimeZone!.trim() : 'UTC';
  if (startDate && endDate) {
    lines.push(`When: ${formatWindowLabel(startDate, endDate, tz)} (${tz})`);
  }

  const resolvedJoinUrl =
    input.JoinUrl?.trim() ||
    (input.JoinCode?.trim() ? FormatMeetingJoinUrl(input.JoinCode.trim(), input.BaseUrl) : null);
  if (resolvedJoinUrl) {
    lines.push(`Join: ${resolvedJoinUrl}`);
  }
  if (input.JoinCode?.trim()) {
    lines.push(`Meeting Code: ${input.JoinCode.trim()}`);
  }

  if (input.Passcode?.trim()) {
    lines.push(`Passcode: ${input.Passcode.trim()}`);
  } else if (input.HasPasscode) {
    lines.push('Passcode: Required (provided separately by host)');
  }

  const dialInDisplay = FormatDialInDisplay(input.DialInPhoneNumber, input.DialInCode);
  const dialInUri = FormatDialInTelUri(input.DialInPhoneNumber, input.DialInCode);
  if (dialInDisplay) {
    lines.push(`Dial-In: ${dialInDisplay}`);
  }
  if (dialInUri) {
    lines.push(`One-Tap Mobile: ${dialInUri}`);
  }

  const description = input.Description?.trim();
  if (description) {
    lines.push('');
    lines.push(description);
  }

  return lines.join('\n');
}

function detectRuntimeTimeZone(): string {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return IsValidIanaTimeZone(resolved) ? resolved : 'UTC';
  } catch {
    return 'UTC';
  }
}

function parseDateInput(
  value: Date | string | null | undefined,
  timeZone?: string | null,
): Date | null {
  if (!value) {
    return null;
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value : null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (!EXPLICIT_TZ_SUFFIX_PATTERN.test(trimmed) && timeZone && IsValidIanaTimeZone(timeZone)) {
    return LocalDateTimeInTimeZoneToUtc(trimmed, timeZone);
  }
  const parsed = new Date(trimmed);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function isValidCalendarComponents(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return false;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function extractZonedParts(
  date: Date,
  timeZone: string,
): { year: number; month: number; day: number; hour: number; minute: number; second: number } | null {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    const partMap = new Map<string, string>();
    for (const part of formatter.formatToParts(date)) {
      if (part.type !== 'literal') {
        partMap.set(part.type, part.value);
      }
    }
    const year = Number(partMap.get('year'));
    const month = Number(partMap.get('month'));
    const day = Number(partMap.get('day'));
    const rawHour = Number(partMap.get('hour'));
    const hour = rawHour === 24 ? 0 : rawHour;
    const minute = Number(partMap.get('minute'));
    const second = Number(partMap.get('second'));
    if (
      !Number.isFinite(year) ||
      !Number.isFinite(month) ||
      !Number.isFinite(day) ||
      !Number.isFinite(hour) ||
      !Number.isFinite(minute) ||
      !Number.isFinite(second)
    ) {
      return null;
    }
    return { year, month, day, hour, minute, second };
  } catch {
    return null;
  }
}

function computeTimeZoneOffsetMs(utcMs: number, timeZone: string): number | null {
  const probe = new Date(utcMs);
  const parts = extractZonedParts(probe, timeZone);
  if (!parts) {
    return null;
  }
  const zonedAsUtcMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
    probe.getUTCMilliseconds(),
  );
  return zonedAsUtcMs - utcMs;
}

function validateTitle(title: string | undefined, errors: MeetingScheduleValidationError[]): void {
  const trimmed = (title ?? '').trim();
  if (!trimmed) {
    errors.push({ Field: 'Title', Message: 'Meeting title is required.' });
  } else if (trimmed.length > MAX_MEETING_TITLE_LENGTH) {
    errors.push({
      Field: 'Title',
      Message: `Meeting title must be ${MAX_MEETING_TITLE_LENGTH} characters or fewer.`,
    });
  }
}

function validateTimeZone(timeZone: string | undefined, errors: MeetingScheduleValidationError[]): void {
  if (!IsValidIanaTimeZone(timeZone)) {
    errors.push({
      Field: 'TimeZone',
      Message: `Invalid IANA timezone '${timeZone ?? ''}'.`,
    });
  }
}

function validateScheduleWindow(
  draft: MeetingScheduleDraft,
  errors: MeetingScheduleValidationError[],
): { startDate: Date | null; endDate: Date | null } {
  const startDate = parseDateInput(draft.StartAt, draft.TimeZone);
  if (!startDate) {
    errors.push({ Field: 'StartAt', Message: 'A valid start date and time is required.' });
    return { startDate: null, endDate: null };
  }
  const startWall = typeof draft.StartAt === 'string' ? draft.StartAt.trim() : '';
  if (startWall && WALL_CLOCK_DATE_TIME_PATTERN.test(startWall)) {
    const check = CheckWallClockInTimeZone(startWall, draft.TimeZone);
    if (check.Kind === 'nonexistent') {
      errors.push({ Field: 'StartAt', Message: DescribeNonexistentWallClock(draft.TimeZone) });
      return { startDate: null, endDate: null };
    }
  }

  let endDate: Date | null = null;
  if (draft.EndAt && draft.EndAt.trim().length > 0) {
    endDate = parseDateInput(draft.EndAt, draft.TimeZone);
    if (!endDate) {
      errors.push({ Field: 'EndAt', Message: 'End time must be a valid date and time.' });
      return { startDate, endDate: null };
    }
  } else {
    const duration = draft.DurationMinutes;
    if (!Number.isFinite(duration) || duration < MIN_MEETING_DURATION_MINUTES || duration > MAX_MEETING_DURATION_MINUTES) {
      errors.push({
        Field: 'DurationMinutes',
        Message: `Duration must be between ${MIN_MEETING_DURATION_MINUTES} and ${MAX_MEETING_DURATION_MINUTES} minutes.`,
      });
      return { startDate, endDate: null };
    }
    endDate = ComputeMeetingEndDate(startDate, duration);
  }

  const actualDurationMinutes = (endDate.getTime() - startDate.getTime()) / MS_PER_MINUTE;
  if (actualDurationMinutes <= 0) {
    errors.push({ Field: 'EndAt', Message: 'End time must be after start time.' });
  } else if (actualDurationMinutes > MAX_MEETING_DURATION_MINUTES) {
    errors.push({
      Field: 'EndAt',
      Message: `Meeting duration cannot exceed ${MAX_MEETING_DURATION_MINUTES} minutes.`,
    });
  }

  return { startDate, endDate };
}

function validatePasscode(draft: MeetingScheduleDraft, errors: MeetingScheduleValidationError[]): void {
  const trimmedPasscode = (draft.Passcode ?? '').trim();
  if (draft.AccessPolicy === 'Passcode' && trimmedPasscode.length < MIN_MEETING_PASSCODE_LENGTH) {
    errors.push({
      Field: 'Passcode',
      Message: `Passcode must be at least ${MIN_MEETING_PASSCODE_LENGTH} characters when Access Policy is Passcode.`,
    });
  } else if (trimmedPasscode.length > 0 && trimmedPasscode.length < MIN_MEETING_PASSCODE_LENGTH) {
    errors.push({
      Field: 'Passcode',
      Message: `Passcode must be at least ${MIN_MEETING_PASSCODE_LENGTH} characters.`,
    });
  }
}

function isValidEmailAddress(email: string): boolean {
  if (!email) {
    return false;
  }
  for (let i = 0; i < email.length; i++) {
    if (email[i].trim().length === 0) {
      return false;
    }
  }
  const atIndex = email.indexOf('@');
  if (atIndex <= 0 || atIndex !== email.lastIndexOf('@') || atIndex === email.length - 1) {
    return false;
  }
  const domain = email.slice(atIndex + 1);
  const labels = domain.split('.');
  return labels.length >= 2 && labels.every((label) => label.length > 0);
}

function validateInvitees(
  invitees: readonly MeetingScheduleInvitee[] | undefined,
  errors: MeetingScheduleValidationError[],
): void {
  if (!invitees) {
    return;
  }
  const seen = new Set<string>();
  for (let i = 0; i < invitees.length; i++) {
    const email = (invitees[i]?.Email ?? '').trim();
    if (!isValidEmailAddress(email)) {
      errors.push({
        Field: `Invitees[${i}].Email`,
        Message: `Invitee email '${email}' is not a valid email address.`,
      });
      continue;
    }
    const lower = email.toLowerCase();
    if (seen.has(lower)) {
      errors.push({
        Field: `Invitees[${i}].Email`,
        Message: `Duplicate invitee email '${email}'.`,
      });
    }
    seen.add(lower);
  }
}

function formatWindowLabel(start: Date, end: Date, timeZone: string): string {
  try {
    const dateFmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
    const timeFmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: 'numeric',
      minute: '2-digit',
    });
    return `${dateFmt.format(start)} – ${timeFmt.format(end)}`;
  } catch {
    return `${start.toISOString()} – ${end.toISOString()}`;
  }
}
