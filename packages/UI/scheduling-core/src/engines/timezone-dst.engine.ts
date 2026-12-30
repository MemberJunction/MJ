import type { SchedulingDstAnchor } from '../types/scheduling-models.js';

export interface LocalWallParts {
  Year: number;
  Month: number;
  Day: number;
  Hour: number;
  Minute: number;
  Second: number;
  /** 0 = Sunday .. 6 = Saturday */
  Weekday: number;
}

const MS_PER_MINUTE = 60_000; // Standard 60,000 ms per minute for offset conversions
const MS_PER_HOUR = 60 * MS_PER_MINUTE; // Standard 3,600,000 ms per hour
const MAX_CACHED_FORMATTERS = 256; // Bounds Intl.DateTimeFormat cache against arbitrary IANA inputs (Opus 5.6 C5)
const MAX_DST_GAP_SCAN_MINUTES = 180; // Maximum 3-hour scan to resolve any real-world spring-forward gap

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const wallFormatterCache = new Map<string, Intl.DateTimeFormat>();
const viewerTimeFormatterCache = new Map<string, Intl.DateTimeFormat>();
const viewerDateFormatterCache = new Map<string, Intl.DateTimeFormat>();
const viewerTzNameFormatterCache = new Map<string, Intl.DateTimeFormat>();
const validTzCache = new Map<string, boolean>();

function getOrCreateCachedFormatter(
  cache: Map<string, Intl.DateTimeFormat>,
  timeZone: string,
  factory: () => Intl.DateTimeFormat,
): Intl.DateTimeFormat {
  const existing = cache.get(timeZone);
  if (existing) {
    return existing;
  }
  if (cache.size >= MAX_CACHED_FORMATTERS) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  const created = factory();
  cache.set(timeZone, created);
  return created;
}

function getWallFormatter(timeZone: string): Intl.DateTimeFormat {
  return getOrCreateCachedFormatter(
    wallFormatterCache,
    timeZone,
    () =>
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        weekday: 'short',
        hourCycle: 'h23',
      }),
  );
}

/** Validates an IANA timezone identifier without throwing (cached). */
export function IsValidIanaTimeZone(timeZone: string): boolean {
  if (!timeZone || typeof timeZone !== 'string' || timeZone.length > 100) {
    return false;
  }
  const cached = validTzCache.get(timeZone);
  if (cached !== undefined) {
    return cached;
  }
  let valid = false;
  try {
    getWallFormatter(timeZone);
    valid = true;
  } catch {
    valid = false;
  }
  if (validTzCache.size >= MAX_CACHED_FORMATTERS) {
    const oldestKey = validTzCache.keys().next().value;
    if (oldestKey !== undefined) {
      validTzCache.delete(oldestKey);
    }
  }
  validTzCache.set(timeZone, valid);
  return valid;
}

/** Extracts local wall-clock parts for a UTC timestamp in an IANA timezone (using cached formatter). */
export function GetLocalWallParts(utcMs: number, timeZone: string): LocalWallParts {
  const formatter = getWallFormatter(timeZone);
  const parts = formatter.formatToParts(new Date(utcMs));
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let weekday = 0;
  for (const p of parts) {
    switch (p.type) {
      case 'year':
        year = Number(p.value);
        break;
      case 'month':
        month = Number(p.value);
        break;
      case 'day':
        day = Number(p.value);
        break;
      case 'hour':
        hour = Number(p.value) === 24 ? 0 : Number(p.value);
        break;
      case 'minute':
        minute = Number(p.value);
        break;
      case 'second':
        second = Number(p.value);
        break;
      case 'weekday':
        weekday = WEEKDAY_MAP[p.value] ?? 0;
        break;
    }
  }
  return { Year: year, Month: month, Day: day, Hour: hour, Minute: minute, Second: second, Weekday: weekday };
}

/**
 * Returns the timezone offset in minutes relative to UTC at `utcMs` (e.g. America/Chicago CST = -360, CDT = -300).
 * Positive values are east of UTC; negative values are west of UTC.
 */
export function GetTimeZoneOffsetMinutes(utcMs: number, timeZone: string): number {
  const p = GetLocalWallParts(utcMs, timeZone);
  const asUtcMs = Date.UTC(p.Year, p.Month - 1, p.Day, p.Hour, p.Minute, p.Second);
  return Math.round((asUtcMs - Math.floor(utcMs / 1000) * 1000) / MS_PER_MINUTE);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Formats a UTC timestamp into YYYY-MM-DD in the given IANA timezone. */
export function FormatHostLocalDate(utcMs: number, timeZone: string): string {
  const p = GetLocalWallParts(utcMs, timeZone);
  return `${p.Year}-${pad2(p.Month)}-${pad2(p.Day)}`;
}

/** Formats a UTC timestamp into YYYY-MM-DDTHH:mm:ss local wall-clock ISO string in the given IANA timezone. */
export function FormatLocalWallStart(utcMs: number, timeZone: string): string {
  const p = GetLocalWallParts(utcMs, timeZone);
  return `${p.Year}-${pad2(p.Month)}-${pad2(p.Day)}T${pad2(p.Hour)}:${pad2(p.Minute)}:${pad2(p.Second)}`;
}

function parseYmd(localDate: string): [number, number, number] {
  const segs = localDate.split('-');
  return [Number(segs[0] ?? 1970), Number(segs[1] ?? 1), Number(segs[2] ?? 1)];
}

function parseHm(timeHHMM: string): [number, number] {
  const segs = timeHHMM.split(':');
  return [Number(segs[0] ?? 0), Number(segs[1] ?? 0)];
}

function wallMatches(parts: LocalWallParts, year: number, month: number, day: number, hour: number, minute: number): boolean {
  return (
    parts.Year === year &&
    parts.Month === month &&
    parts.Day === day &&
    parts.Hour === hour &&
    parts.Minute === minute
  );
}

/**
 * Resolves a local wall-clock date + HH:mm in an IANA timezone to UTC milliseconds in O(1) (~3 probes).
 * - Normal times: exact single UTC instant.
 * - Fall-back ambiguous hour (e.g. 1:30 AM occurs twice): picks `'earlier'` or `'later'` deterministically.
 * - Spring-forward non-existent gap (e.g. 2:30 AM skipped): returns the first valid instant after the gap.
 */
export function ResolveLocalWallTimeToUtcMs(
  localDate: string,
  timeHHMM: string,
  timeZone: string,
  ambiguity: 'earlier' | 'later' = 'earlier',
): number {
  const [year, month, day] = parseYmd(localDate);
  const [hour, minute] = parseHm(timeHHMM);
  const wallAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0);

  // Sample offsets 12h before, at approximate target, and 12h after (covers all real-world DST transitions in 3 probes)
  const offBefore = GetTimeZoneOffsetMinutes(wallAsUtcMs - 12 * MS_PER_HOUR, timeZone);
  const offAfter = GetTimeZoneOffsetMinutes(wallAsUtcMs + 12 * MS_PER_HOUR, timeZone);
  const offMid = GetTimeZoneOffsetMinutes(wallAsUtcMs - offBefore * MS_PER_MINUTE, timeZone);

  const uniqueOffsets = Array.from(new Set([offBefore, offMid, offAfter])).sort((a, b) => b - a);
  const exactMatches: number[] = [];
  for (const offsetMin of uniqueOffsets) {
    const candidateUtc = wallAsUtcMs - offsetMin * MS_PER_MINUTE;
    const check = GetLocalWallParts(candidateUtc, timeZone);
    if (wallMatches(check, year, month, day, hour, minute) && !exactMatches.includes(candidateUtc)) {
      exactMatches.push(candidateUtc);
    }
  }

  if (exactMatches.length > 0) {
    exactMatches.sort((a, b) => a - b);
    return ambiguity === 'later' ? exactMatches[exactMatches.length - 1]! : exactMatches[0]!;
  }

  // Spring-forward gap: wall time does not exist in this zone.
  // Advance to the first valid instant after the gap.
  const preGapOffset = Math.min(offBefore, offAfter);
  const gapCandidateUtc = wallAsUtcMs - preGapOffset * MS_PER_MINUTE;
  const checkAfter = GetLocalWallParts(gapCandidateUtc, timeZone);
  const isAtOrAfterTarget = (p: LocalWallParts) =>
    p.Year > year ||
    (p.Year === year && p.Month > month) ||
    (p.Year === year && p.Month === month && p.Day > day) ||
    (p.Year === year && p.Month === month && p.Day === day && (p.Hour > hour || (p.Hour === hour && p.Minute >= minute)));

  if (isAtOrAfterTarget(checkAfter)) {
    let probe = gapCandidateUtc;
    const floor = wallAsUtcMs - Math.max(offBefore, offAfter) * MS_PER_MINUTE;
    while (probe - MS_PER_MINUTE >= floor) {
      const prev = GetLocalWallParts(probe - MS_PER_MINUTE, timeZone);
      if (!isAtOrAfterTarget(prev)) {
        break;
      }
      probe -= MS_PER_MINUTE;
    }
    return probe;
  }

  const startScan = wallAsUtcMs - Math.max(offBefore, offAfter) * MS_PER_MINUTE;
  for (let deltaMin = 0; deltaMin <= MAX_DST_GAP_SCAN_MINUTES; deltaMin++) {
    const probe = startScan + deltaMin * MS_PER_MINUTE;
    if (isAtOrAfterTarget(GetLocalWallParts(probe, timeZone))) {
      return probe;
    }
  }
  return gapCandidateUtc;
}

/** Builds a DST-safe booking anchor capturing UTC instants + anchor timezone + local wall time + offset. */
export function BuildDstAnchor(
  startUtcMs: number,
  endUtcMs: number,
  anchorTimeZone: string,
): SchedulingDstAnchor {
  return {
    StartAtIso: new Date(startUtcMs).toISOString(),
    EndAtIso: new Date(endUtcMs).toISOString(),
    AnchorTimeZone: anchorTimeZone,
    LocalStart: FormatLocalWallStart(startUtcMs, anchorTimeZone),
    BookingOffsetMinutes: GetTimeZoneOffsetMinutes(startUtcMs, anchorTimeZone),
    HostLocalDate: FormatHostLocalDate(startUtcMs, anchorTimeZone),
  };
}

/** Detects whether a future IANA tzdata change shifted the offset for an already-anchored booking. */
export function DetectDstAnchorDrift(anchor: SchedulingDstAnchor): {
  HasDrifted: boolean;
  CurrentOffsetMinutes: number;
  DriftMinutes: number;
} {
  const startUtcMs = Date.parse(anchor.StartAtIso);
  const currentOffset = GetTimeZoneOffsetMinutes(startUtcMs, anchor.AnchorTimeZone);
  const delta = currentOffset - anchor.BookingOffsetMinutes;
  return {
    HasDrifted: delta !== 0,
    CurrentOffsetMinutes: currentOffset,
    DriftMinutes: delta,
  };
}

/** Formats a UTC timestamp into a concise viewer-local time string (e.g. "10:30 AM"), cached per TZ. */
export function FormatViewerTime(utcMs: number | string, timeZone: string): string {
  const fmt = getOrCreateCachedFormatter(
    viewerTimeFormatterCache,
    timeZone,
    () =>
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      }),
  );
  return fmt.format(new Date(utcMs));
}

/** Formats a UTC timestamp into a short viewer-local date string (e.g. "Thu, Jan 14"), cached per TZ. */
export function FormatViewerDateShort(utcMs: number | string, timeZone: string): string {
  const fmt = getOrCreateCachedFormatter(
    viewerDateFormatterCache,
    timeZone,
    () =>
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        weekday: 'short',
        month: 'short',
        day: 'numeric',
      }),
  );
  return fmt.format(new Date(utcMs));
}

/** Extracts short timezone abbreviation (e.g. "CST", "EST", "GMT") for display, cached per TZ. */
export function GetViewerTimeZoneAbbr(utcMs: number | string, timeZone: string): string {
  const fmt = getOrCreateCachedFormatter(
    viewerTzNameFormatterCache,
    timeZone,
    () =>
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        timeZoneName: 'short',
      }),
  );
  const parts = fmt.formatToParts(new Date(utcMs));
  return parts.find((p) => p.type === 'timeZoneName')?.value ?? timeZone;
}
